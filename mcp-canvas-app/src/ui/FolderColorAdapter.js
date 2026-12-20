/**
 * V14 文件夹调色 · 薄业务适配器。
 *
 * 只做四件事，把业务状态挡在纯色轮（core/color-wheel.js）之外：
 * 1. 读取选中文件夹与当前色（官方 color 字段，18 色校验）；
 * 2. 预览态临时更新渲染（返回新数组，不写盘、不入撤销栈）；
 * 3. 提交时把官方 color 字段写入文件夹代表节点，并同步 meta.color；
 *    堆叠与普通卡一律跳过，绝不写入这 18 色调色；
 * 4. 一次调色（含整次拖拽按下 → 松手）只压一步撤销。
 */

import { WHEEL_COLORS, colorLabelOf, wheelColorOf } from "../core/color-wheel.js";

/** 归一化颜色：空值 → ""；18 色之一 → 标准大写 hex；其他 → null（非法）。 */
export function normalizeFolderColor(raw) {
  if (raw == null) return "";
  const value = String(raw).trim();
  if (!value) return "";
  const found = wheelColorOf(value);
  return found ? found.hex : null;
}

/** 只有 React Flow 的 stack 节点（文件夹代表）才吃这 18 色调色。 */
export function isFolderNode(node) {
  return Boolean(node && node.type === "stack");
}

/** 拆选中集合：selected 原样、folders 仅文件夹、allFolders 表示「全部是文件夹且非空」。 */
export function readSelectedFolders(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const selected = list.filter((node) => node && node.selected === true);
  const folders = selected.filter(isFolderNode);
  return {
    selected,
    folders,
    allFolders: selected.length > 0 && folders.length === selected.length,
  };
}

/** 关键可见性门槛：只有选中对象全部为文件夹（单选或多选）时才允许「调色」。 */
export function canColorSelection(nodes) {
  return readSelectedFolders(nodes).allFolders;
}

/** 读某个文件夹节点的当前官方 color 字段（非法值按「无」处理）。 */
export function folderColorOf(node) {
  if (!isFolderNode(node)) return "";
  const normalized = normalizeFolderColor(node.data ? node.data.color : "");
  return normalized || "";
}

/** 选中文件夹的当前色：全同则返回该色（可为 ""），混色返回 mixed=true。 */
export function selectedFolderColor(nodes) {
  const { folders } = readSelectedFolders(nodes);
  if (!folders.length) return { hex: "", mixed: false, label: "" };
  const colors = folders.map(folderColorOf);
  const first = colors[0];
  const mixed = colors.some((color) => color !== first);
  return {
    hex: mixed ? "" : first,
    mixed,
    label: mixed ? "混合" : colorLabelOf(first),
  };
}

/**
 * 预览态：只改变 folderIds 中文件夹节点的 data.color 用于渲染。
 * 纯函数返回新数组；调用方不得把它写进撤销栈或落盘。
 */
export function previewFolderColor(nodes, folderIds, color) {
  const list = Array.isArray(nodes) ? nodes : [];
  const ids = new Set((Array.isArray(folderIds) ? folderIds : []).filter(Boolean));
  const value = normalizeFolderColor(color);
  if (value === null) return list;
  return list.map((node) => {
    if (!node || !ids.has(node.id) || !isFolderNode(node)) return node;
    if (String(node.data?.color || "") === value) return node;
    return { ...node, data: { ...node.data, color: value } };
  });
}

/**
 * 提交计划：把官方 color 写入文件夹代表节点（data.color），同步 meta.nodesMeta[id].color。
 * - 非文件夹 id 与普通节点一律跳过；
 * - 空串代表「无 / 恢复默认纸色」，同时从 meta 移除 color 键；
 * - 返回 { ok, changed, nodes, meta, color, label, folderIds, skipped }。
 */
export function planFolderColorCommit(nodes, meta, folderIds, color) {
  const list = Array.isArray(nodes) ? nodes : [];
  const metaNow = meta && typeof meta === "object" ? meta : { nodesMeta: {} };
  const ids = new Set((Array.isArray(folderIds) ? folderIds : []).filter(Boolean));
  const value = normalizeFolderColor(color);
  if (value === null) {
    return {
      ok: false,
      changed: false,
      reason: "invalid-color",
      nodes: list,
      meta: metaNow,
      color: "",
      label: "",
      folderIds: [],
      skipped: 0,
    };
  }

  const nodesMeta = { ...(metaNow.nodesMeta || {}) };
  const touched = [];
  let skipped = 0;
  let changed = false;

  const nextNodes = list.map((node) => {
    if (!node || !ids.has(node.id)) return node;
    if (!isFolderNode(node)) {
      skipped += 1;
      return node;
    }
    touched.push(node.id);
    const prev = normalizeFolderColor(node.data ? node.data.color : "") || "";
    if (prev === value) return node;
    changed = true;
    return { ...node, data: { ...node.data, color: value } };
  });

  for (const node of list) {
    if (!node || !ids.has(node.id) || !isFolderNode(node)) continue;
    const prevEntry = nodesMeta[node.id] || {};
    const entry = { ...prevEntry };
    if (value) {
      if (entry.color !== value) {
        entry.color = value;
        changed = true;
      }
    } else if ("color" in entry) {
      delete entry.color;
      changed = true;
    }
    if (entry.color !== prevEntry.color || entry.color) {
      nodesMeta[node.id] = entry;
    }
  }

  if (!changed) {
    return {
      ok: true,
      changed: false,
      nodes: list,
      meta: metaNow,
      color: value,
      label: colorLabelOf(value),
      folderIds: touched,
      skipped,
    };
  }

  return {
    ok: true,
    changed: true,
    nodes: nextNodes,
    meta: { ...metaNow, nodesMeta },
    color: value,
    label: colorLabelOf(value),
    folderIds: touched,
    skipped,
  };
}

/**
 * 带撤销栈的提交：state = { nodes, edges, meta, past: [] }。
 * 一次调色只往 past 压一份快照（拖拽整次按下 → 松手也只算一步）。
 */
export function commitFolderColor(state, folderIds, color) {
  const src = state || {};
  const plan = planFolderColorCommit(src.nodes || [], src.meta || { nodesMeta: {} }, folderIds, color);
  if (!plan.ok || !plan.changed) {
    return { ...src, changed: false, color: plan.color, label: plan.label, folderIds: plan.folderIds };
  }
  const past = Array.isArray(src.past) ? src.past : [];
  return {
    ...src,
    nodes: plan.nodes,
    edges: src.edges,
    meta: plan.meta,
    past: [...past, { nodes: src.nodes, edges: src.edges, meta: src.meta }],
    changed: true,
    color: plan.color,
    label: plan.label,
    folderIds: plan.folderIds,
  };
}

/** 撤销一步：回到调色前的 nodes / edges / meta；没有再可撤销的就原样返回。 */
export function undoFolderColor(state) {
  const src = state || {};
  const past = Array.isArray(src.past) ? src.past : [];
  if (!past.length) return { ...src, changed: false };
  const prev = past[past.length - 1];
  return {
    ...src,
    nodes: prev.nodes,
    edges: prev.edges !== undefined ? prev.edges : src.edges,
    meta: prev.meta,
    past: past.slice(0, -1),
    changed: true,
  };
}

/** 18 色调色入口可见性 + 当前色的一次性读取，供 ContextCapsule / 右键菜单共用。 */
export function describeFolderColorSelection(nodes) {
  const info = readSelectedFolders(nodes);
  const current = selectedFolderColor(nodes);
  return {
    canColor: info.allFolders,
    folderIds: info.folders.map((node) => node.id),
    folderCount: info.folders.length,
    currentHex: current.hex,
    mixed: current.mixed,
    label: current.label,
    palette: WHEEL_COLORS.map((color) => color.hex),
  };
}