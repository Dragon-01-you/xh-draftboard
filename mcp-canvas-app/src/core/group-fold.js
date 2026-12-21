/**
 * T10-3 一键折叠整组餐垫：纯函数，Node 与浏览器共用，不碰 DOM 与文件系统。
 * 折叠只改分组自身的矩形（收成带计数的紧凑标题条），内部节点坐标与尺寸原样留在 .canvas；
 * 折叠前的整组几何快照只写进 .canvas.meta.json 的 nodesMeta[groupId].foldedGeometry。
 */

const GRID = 8;
const BAR_HEIGHT = 56;
const BAR_MIN_WIDTH = 240;
const BAR_MAX_WIDTH = 360;

export const GROUP_FOLD_BAR_HEIGHT = BAR_HEIGHT;

function finite(value) {
  return Number.isFinite(Number(value));
}

/** 校对折叠前几何快照：四个字段都必须为有限数且宽高为正。 */
export function sanitizeFoldGeometry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (![x, y, width, height].every(finite)) return null;
  if (width <= 0 || height <= 0) return null;
  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
  };
}

/** 同时吃画布格式（x/y/type: group）与界面流节点格式（position/type: frame）。 */
export function foldNodeRect(node) {
  if (!node) return null;
  const pos = node.position && typeof node.position === "object" ? node.position : null;
  const x = Number(pos ? pos.x : node.x);
  const y = Number(pos ? pos.y : node.y);
  const width = Number(node.width ?? node.style?.width ?? node.measured?.width);
  const height = Number(node.height ?? node.style?.height ?? node.measured?.height);
  if (![x, y, width, height].every(finite) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function nodeInFoldRect(node, rect) {
  const box = foldNodeRect(node);
  if (!box || !rect) return false;
  // 顶角或中心任一落在折叠前矩形里都算组员，避免长卡中心越界时被漏数。
  const inside = (px, py) => px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
  return inside(box.x, box.y) || inside(box.x + box.width / 2, box.y + box.height / 2);
}

/** 中心点落在折叠前矩形里的普通节点（分组框自身不算成员）。 */
export function groupFoldMembers(nodes, rect, excludeId) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (!rect) return [];
  return list.filter((node) => node
    && node.id !== excludeId
    && node.type !== "group"
    && node.type !== "frame"
    && nodeInFoldRect(node, rect));
}

/** 紧凑标题条尺寸：标题字数 + 计数角标撑出宽度，夹在 240–360 之间，高固定 56。 */
export function groupBarSize(label, count) {
  let labelPx = 0;
  for (const ch of String(label || "分组")) {
    const code = ch.codePointAt(0);
    labelPx += code >= 0x2e80 ? 13.5 : 7.5;
  }
  const countPx = 42 + String(Math.max(0, Number(count) || 0)).length * 8;
  const raw = 64 + labelPx + countPx;
  const width = Math.max(BAR_MIN_WIDTH, Math.min(BAR_MAX_WIDTH, Math.ceil(raw / GRID) * GRID));
  return { width, height: BAR_HEIGHT };
}

function dropFoldKeys(entry) {
  const next = { ...(entry || {}) };
  delete next.folded;
  delete next.foldedGeometry;
  delete next.foldedCount;
  return next;
}

/**
 * 切换一个分组的折叠 / 展开。
 * 折叠：把当前分组矩形存进侧车快照，分组自身收缩为紧凑标题条；
 * 展开：从侧车快照原样恢复分组位置与尺寸，并清掉折叠标记。
 * 返回的 nextGroupGeometry 由调用方写回节点，nextMeta 写回侧车，二者都 immutable。
 */
export function planGroupFold(nodes, meta, groupId) {
  const list = Array.isArray(nodes) ? nodes : [];
  const group = list.find((node) => node && node.id === groupId && (node.type === "group" || node.type === "frame"));
  if (!group) return { ok: false, reason: "missing-group" };
  const baseMeta = meta && typeof meta === "object" ? meta : {};
  const nodesMeta = baseMeta.nodesMeta && typeof baseMeta.nodesMeta === "object" ? baseMeta.nodesMeta : {};
  const entry = nodesMeta[groupId] && typeof nodesMeta[groupId] === "object" ? nodesMeta[groupId] : {};
  const rect = foldNodeRect(group);
  if (!rect) return { ok: false, reason: "invalid-geometry" };

  if (entry.folded === true) {
    const snapshot = sanitizeFoldGeometry(entry.foldedGeometry) || rect;
    const members = groupFoldMembers(list, snapshot, groupId);
    return {
      ok: true,
      collapsed: false,
      groupId,
      count: members.length > 0 ? members.length : Math.max(0, Number(entry.foldedCount) || 0),
      memberIds: members.map((node) => node.id),
      nextGroupGeometry: snapshot,
      nextMeta: {
        ...baseMeta,
        nodesMeta: { ...nodesMeta, [groupId]: dropFoldKeys(entry) },
      },
    };
  }

  const members = groupFoldMembers(list, rect, groupId);
  const label = group.data?.label ?? group.label ?? "分组";
  const bar = groupBarSize(label, members.length);
  return {
    ok: true,
    collapsed: true,
    groupId,
    count: members.length,
    memberIds: members.map((node) => node.id),
    nextGroupGeometry: { x: rect.x, y: rect.y, width: bar.width, height: bar.height },
    nextMeta: {
      ...baseMeta,
      nodesMeta: {
        ...nodesMeta,
        [groupId]: {
          ...entry,
          folded: true,
          foldedGeometry: { ...rect },
          foldedCount: members.length,
        },
      },
    },
  };
}

/**
 * 视图层折叠态：按侧车里的折叠前快照找出藏在标题条里的成员节点，
 * 同时给每个分组（不论折叠还是展开）一把计数，供标题条 / 展开角标显示「N 项」。
 */
export function collectFoldedGroupView(nodes, meta) {
  const list = Array.isArray(nodes) ? nodes : [];
  const nodesMeta = (meta && meta.nodesMeta) || {};
  const hiddenIds = new Set();
  const foldedIds = new Set();
  const countById = new Map();
  for (const group of list) {
    if (!group || (group.type !== "group" && group.type !== "frame")) continue;
    const entry = nodesMeta[group.id];
    if (entry && entry.folded === true) {
      const snapshot = sanitizeFoldGeometry(entry.foldedGeometry);
      if (snapshot) {
        const members = groupFoldMembers(list, snapshot, group.id);
        for (const member of members) hiddenIds.add(member.id);
        foldedIds.add(group.id);
        countById.set(group.id, members.length > 0 ? members.length : Math.max(0, Number(entry.foldedCount) || 0));
        continue;
      }
    }
    // 未折叠（或折叠快照失效）时按当前分组矩形现算成员数，避免展开角标落成「▾0 项」。
    const rect = foldNodeRect(group);
    if (!rect) continue;
    countById.set(group.id, groupFoldMembers(list, rect, group.id).length);
  }
  return { hiddenIds, foldedIds, countById };
}