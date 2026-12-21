/**
 * T18 统一调色 · 薄业务适配器（沿用 V14 的 FolderColorAdapter 文件名）。
 *
 * 只做四件事，把业务状态挡在纯色轮（core/color-wheel.js）之外：
 * 1. 读取选中集合里的可调色对象：普通卡、问题卡（type=card）与文件夹（type=stack），
 *    混合选择里至少有一个可调色对象就开放同一底部色轮；文件摞等只读节点自动跳过；
 * 2. 预览态临时更新渲染（返回新数组，不写盘、不入撤销栈）；
 * 3. 提交时写入官方 color 字段：卡片只写 data.color，文件夹写 data.color 并镜像 meta.color；
 *    白名单外的一律拒绝——只认 18 色低饱和 Flexoki 预设与空串「恢复预设」；
 * 4. 一次调色（含整次拖拽按下 → 松手）只压一步撤销。
 */

import {
  WHEEL_COLORS,
  WHEEL_PRESET_LABEL,
  WHEEL_RESET_LABEL,
  colorLabelOf,
  wheelColorOf,
} from "../core/color-wheel.js";

/** 统一归一化颜色：空值 → ""（恢复预设）；18 色之一 → 标准大写 hex；其他任意 CSS / 十六进制 → null（非法）。 */
export function normalizeColor(raw) {
  if (raw == null) return "";
  const value = String(raw).trim();
  if (!value) return "";
  const found = wheelColorOf(value);
  return found ? found.hex : null;
}

/** V14 兼容别名：与 normalizeColor 同一套白名单护栏。 */
export function normalizeFolderColor(raw) {
  return normalizeColor(raw);
}

/** 文件夹代表节点（React Flow type=stack）。 */
export function isFolderNode(node) {
  return Boolean(node && node.type === "stack");
}

/** 问题卡：React Flow 里同样是 type=card，角色为 problem 时由 CardNode 套问题卡壳。 */
export function isProblemCardNode(node) {
  return Boolean(node && node.type === "card" && (node.data?.role === "problem" || node.role === "problem"));
}

/** T18 可调色对象：普通卡（含问题卡）与文件夹；文件摞 / 媒体 / 分组不在此列。 */
export function isColorableNode(node) {
  return Boolean(node && (node.type === "card" || node.type === "stack"));
}

/** 锁卡守卫：锁定对象在提交时跳过，不写入颜色。 */
export function isLockedColorNode(node) {
  return Boolean(node && node.data && node.data.locked === true);
}

/** 拆选中集合：selected 原样、colorables 全部可调色对象，并按卡片 / 问题卡 / 文件夹分桶。 */
export function readSelectedColorables(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const selected = list.filter((node) => node && node.selected === true);
  const colorables = selected.filter(isColorableNode);
  const cards = colorables.filter((node) => node.type === "card");
  const problemCards = cards.filter(isProblemCardNode);
  const folders = colorables.filter(isFolderNode);
  return {
    selected,
    colorables,
    cards,
    problemCards,
    folders,
    hasColorable: colorables.length > 0,
    allColorable: selected.length > 0 && colorables.length === selected.length,
  };
}

/** V14 兼容：selected 原样、folders 仅文件夹、allFolders 表示「全部是文件夹且非空」。 */
export function readSelectedFolders(nodes) {
  const info = readSelectedColorables(nodes);
  return {
    selected: info.selected,
    folders: info.folders,
    allFolders: info.selected.length > 0 && info.folders.length === info.selected.length,
  };
}

/** T18 统一可见性门槛：选中集合里只要有普通卡 / 问题卡 / 文件夹（含混合选择）就显示底部色轮入口。 */
export function canColorSelection(nodes) {
  return readSelectedColorables(nodes).hasColorable;
}

/** 读某个可调色对象的当前官方 color：只认 18 色白名单，历史纸色 / 非法值按「无预设」处理。 */
export function colorOfNode(node) {
  if (!isColorableNode(node)) return "";
  const normalized = normalizeColor(node.data ? node.data.color : "");
  return normalized || "";
}

/** V14 兼容别名。 */
export function folderColorOf(node) {
  if (!isFolderNode(node)) return "";
  return colorOfNode(node);
}

/** 选中可调色对象的当前色：全同则返回该色（可为 ""），混色返回 mixed=true。 */
export function selectedColor(nodes) {
  const { colorables } = readSelectedColorables(nodes);
  if (!colorables.length) return { hex: "", mixed: false, label: "" };
  const colors = colorables.map(colorOfNode);
  const first = colors[0];
  const mixed = colors.some((color) => color !== first);
  return {
    hex: mixed ? "" : first,
    mixed,
    label: mixed ? "混合" : colorLabelOf(first),
  };
}

/** V14 兼容别名：只看选中文件夹的当前色。 */
export function selectedFolderColor(nodes) {
  const { folders } = readSelectedFolders(nodes);
  if (!folders.length) return { hex: "", mixed: false, label: "" };
  const colors = folders.map(colorOfNode);
  const first = colors[0];
  const mixed = colors.some((color) => color !== first);
  return {
    hex: mixed ? "" : first,
    mixed,
    label: mixed ? "混合" : colorLabelOf(first),
  };
}

/**
 * T18 统一预览态：只改变 colorIds 中可调色对象（普通卡 / 问题卡 / 文件夹）的 data.color 用于渲染。
 * 纯函数返回新数组；调用方不得把它写进撤销栈或落盘。非法色（非 18 色且非空串）原样返回。
 */
export function previewSelectionColor(nodes, colorIds, color) {
  const list = Array.isArray(nodes) ? nodes : [];
  const ids = new Set((Array.isArray(colorIds) ? colorIds : []).filter(Boolean));
  const value = normalizeColor(color);
  if (value === null) return list;
  return list.map((node) => {
    if (!node || !ids.has(node.id) || !isColorableNode(node)) return node;
    if (String(node.data?.color || "") === value) return node;
    return { ...node, data: { ...node.data, color: value } };
  });
}

/** V14 兼容别名：预览范围已统一到全部可调色对象。 */
export function previewFolderColor(nodes, folderIds, color) {
  return previewSelectionColor(nodes, folderIds, color);
}

/**
 * T18 统一提交计划：
 * - 普通卡 / 问题卡：只写官方 data.color；
 * - 文件夹：写官方 data.color，并同步 meta.nodesMeta[id].color；
 * - 文件摞 / 媒体 / 分组 / 锁定对象：跳过并计入 skipped；
 * - 空串代表「恢复预设」，同时从文件夹 meta 移除 color 键；
 * - 返回 { ok, changed, nodes, meta, color, label, ids, cardIds, folderIds, skipped, locked, reset }。
 */
export function planColorCommit(nodes, meta, colorIds, color) {
  const list = Array.isArray(nodes) ? nodes : [];
  const metaNow = meta && typeof meta === "object" ? meta : { nodesMeta: {} };
  const ids = new Set((Array.isArray(colorIds) ? colorIds : []).filter(Boolean));
  const value = normalizeColor(color);
  if (value === null) {
    return {
      ok: false,
      changed: false,
      reason: "invalid-color",
      nodes: list,
      meta: metaNow,
      color: "",
      label: "",
      ids: [],
      cardIds: [],
      folderIds: [],
      skipped: 0,
      locked: 0,
      reset: false,
    };
  }

  const nodesMeta = { ...(metaNow.nodesMeta || {}) };
  const touched = [];
  const touchedCards = [];
  const touchedFolders = [];
  let skipped = 0;
  let locked = 0;
  let changed = false;

  const nextNodes = list.map((node) => {
    if (!node || !ids.has(node.id)) return node;
    if (!isColorableNode(node)) {
      skipped += 1;
      return node;
    }
    if (isLockedColorNode(node)) {
      skipped += 1;
      locked += 1;
      return node;
    }
    touched.push(node.id);
    if (isFolderNode(node)) touchedFolders.push(node.id);
    else touchedCards.push(node.id);
    const prev = normalizeColor(node.data ? node.data.color : "") || "";
    if (prev === value) return node;
    changed = true;
    return { ...node, data: { ...node.data, color: value } };
  });

  if (!touched.length) {
    return {
      ok: false,
      changed: false,
      reason: locked > 0 ? "all-locked" : "no-colorable",
      nodes: list,
      meta: metaNow,
      color: value,
      label: colorLabelOf(value),
      ids: [],
      cardIds: [],
      folderIds: [],
      skipped,
      locked,
      reset: value === "",
    };
  }

  for (const node of list) {
    if (!node || !ids.has(node.id) || !isFolderNode(node) || isLockedColorNode(node)) continue;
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
      ids: touched,
      cardIds: touchedCards,
      folderIds: touchedFolders,
      skipped,
      locked,
      reset: value === "",
    };
  }

  return {
    ok: true,
    changed: true,
    nodes: nextNodes,
    meta: { ...metaNow, nodesMeta },
    color: value,
    label: colorLabelOf(value),
    ids: touched,
    cardIds: touchedCards,
    folderIds: touchedFolders,
    skipped,
    locked,
    reset: value === "",
  };
}

/** V14 兼容别名：同一套统一提交计划。 */
export function planFolderColorCommit(nodes, meta, folderIds, color) {
  return planColorCommit(nodes, meta, folderIds, color);
}

/**
 * T18 带撤销栈的统一提交：state = { nodes, edges, meta, past: [] }。
 * 一次调色只往 past 压一份快照（拖拽整次按下 → 松手也只算一步）。
 */
export function commitSelectionColor(state, colorIds, color) {
  const src = state || {};
  const plan = planColorCommit(src.nodes || [], src.meta || { nodesMeta: {} }, colorIds, color);
  if (!plan.ok || !plan.changed) {
    return {
      ...src,
      changed: false,
      ok: plan.ok,
      reason: plan.reason || "",
      color: plan.color,
      label: plan.label,
      ids: plan.ids,
      cardIds: plan.cardIds,
      folderIds: plan.folderIds,
      skipped: plan.skipped,
      locked: plan.locked,
      reset: plan.reset,
    };
  }
  const past = Array.isArray(src.past) ? src.past : [];
  return {
    ...src,
    nodes: plan.nodes,
    edges: src.edges,
    meta: plan.meta,
    past: [...past, { nodes: src.nodes, edges: src.edges, meta: src.meta }],
    changed: true,
    ok: true,
    color: plan.color,
    label: plan.label,
    ids: plan.ids,
    cardIds: plan.cardIds,
    folderIds: plan.folderIds,
    skipped: plan.skipped,
    locked: plan.locked,
    reset: plan.reset,
  };
}

/** V14 兼容别名。 */
export function commitFolderColor(state, folderIds, color) {
  return commitSelectionColor(state, folderIds, color);
}

/** 撤销一步：回到调色前的 nodes / edges / meta；没有再可撤销的就原样返回。 */
export function undoColor(state) {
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

/** V14 兼容别名。 */
export function undoFolderColor(state) {
  return undoColor(state);
}

/**
 * T18 统一调色入口一次性读取：可见性 + 当前色 + 四类对象计数，供 ContextCapsule / 右键菜单共用。
 */
export function describeColorSelection(nodes) {
  const info = readSelectedColorables(nodes);
  const current = selectedColor(nodes);
  return {
    canColor: info.hasColorable,
    allColorable: info.allColorable,
    ids: info.colorables.map((node) => node.id),
    cardIds: info.cards.map((node) => node.id),
    problemCardIds: info.problemCards.map((node) => node.id),
    folderIds: info.folders.map((node) => node.id),
    cardCount: info.cards.length,
    problemCardCount: info.problemCards.length,
    folderCount: info.folders.length,
    currentHex: current.hex,
    mixed: current.mixed,
    label: current.label,
    palette: WHEEL_COLORS.map((color) => color.hex),
    presetLabel: WHEEL_PRESET_LABEL,
    resetLabel: WHEEL_RESET_LABEL,
  };
}

/** V14 兼容别名：调色已统一到普通卡 / 问题卡 / 文件夹 / 混合选择。 */
export function describeFolderColorSelection(nodes) {
  return describeColorSelection(nodes);
}