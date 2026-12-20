/**
 * 文件夹内部吸附画布的纯空间计算（零 React / 零 DOM 依赖，Node 单测可直接 import）。
 * 只做槽位排布、最近槽位判定、槽位吸附与交换、4 类非法拖入判定；
 * 不读写磁盘，不改画布数据，便于后续原样抽进独立 component 仓库。
 */
import { isStackEntry } from "./canvas-store.js";

/** 内部磁吸半径：卡片中心距离槽位中心 54px 以内触发吸附与高亮。 */
export const FOLDER_SNAP_RADIUS = 54;

/** 内部画布至少摆出 4 个对齐槽位，空位也留位，成员不会随数量乱跳。 */
export const FOLDER_MIN_SLOTS = 4;

/** 每行最多 4 个槽位；多出来的成员另起一行并整行居中。 */
export const FOLDER_MAX_COLUMNS = 4;

/** 窄屏阈值与窄屏列数：舞台宽度不足 640px 且未显式指定列数时，自动按 2 列排布。 */
export const FOLDER_NARROW_WIDTH = 640;
export const FOLDER_NARROW_COLUMNS = 2;

/** 4 类非法拖入的统一中文原因（与分类函数一一对应）。 */
export const FOLDER_DROP_ERRORS = Object.freeze({
  group: "分组框不能放进文件夹",
  problem: "问题卡是画布起点，不能放进文件夹",
  locked: "已锁定的卡片不能放进文件夹，请先解锁",
  folder: "文件夹不能再嵌套进另一个文件夹",
});

function positiveNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function nonNegativeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

/**
 * 计算文件夹内部的对齐槽位：至少 4 个，按每行最多 4 个整行居中排布。
 * 宽屏（areaWidth >= 640）默认 4 列一行；窄屏（< 640，如 480×800 右栏）未显式传 columns 时
 * 自动按 2 列排布，保证每张成员卡的标题与「读全文 / 移出文件夹」按钮完整可读、不被挤成细条。
 * 拿到成员真实宽高（opts.sizes）时按各自比例等比缩放塞进单元格，绝不拉伸变形、不旋转乱摆；
 * 槽位只用 x / y / cx / cy / width / height 描述，调用方按这些数值绝对定位即可。
 */
export function computeFolderSlots(count, areaWidth, areaHeight, opts = {}) {
  const wanted = Math.max(Math.ceil(Number(count) || 0), FOLDER_MIN_SLOTS);
  const options = opts && typeof opts === "object" ? opts : {};
  const width = positiveNumber(areaWidth, 960);
  const height = positiveNumber(areaHeight, 520);
  const rawColumns = Number(options.columns);
  const explicitColumns = Number.isFinite(rawColumns) && rawColumns > 0 ? Math.round(rawColumns) : 0;
  const autoColumns = width < FOLDER_NARROW_WIDTH ? FOLDER_NARROW_COLUMNS : FOLDER_MAX_COLUMNS;
  const columns = Math.min(Math.max(explicitColumns || autoColumns, 1), FOLDER_MAX_COLUMNS);
  const gap = nonNegativeNumber(options.gap, 20);
  const padding = nonNegativeNumber(options.padding, 28);
  const sizes = Array.isArray(options.sizes) ? options.sizes : [];
  const defaultAspect = positiveNumber(options.defaultAspect, 1.5);

  const rows = Math.ceil(wanted / columns);
  const usableWidth = Math.max(40, width - padding * 2 - gap * (columns - 1));
  const usableHeight = Math.max(40, height - padding * 2 - gap * (rows - 1));
  const cellWidth = usableWidth / columns;
  const cellHeight = usableHeight / rows;
  const gridHeight = rows * cellHeight + (rows - 1) * gap;
  const gridTop = (height - gridHeight) / 2;

  const slots = [];
  for (let index = 0; index < wanted; index += 1) {
    const row = Math.floor(index / columns);
    const col = index % columns;
    const rowCount = Math.min(columns, wanted - row * columns);
    const rowWidth = rowCount * cellWidth + (rowCount - 1) * gap;
    const rowLeft = (width - rowWidth) / 2;
    const cellX = rowLeft + col * (cellWidth + gap);
    const cellY = gridTop + row * (cellHeight + gap);
    const cx = cellX + cellWidth / 2;
    const cy = cellY + cellHeight / 2;

    const size = sizes[index] || {};
    const rawW = Number(size.width);
    const rawH = Number(size.height);
    const aspect = rawW > 0 && rawH > 0 ? rawW / rawH : defaultAspect;
    let slotW = cellWidth;
    let slotH = slotW / aspect;
    if (slotH > cellHeight) {
      slotH = cellHeight;
      slotW = slotH * aspect;
    }
    slots.push({
      index,
      cx,
      cy,
      x: cx - slotW / 2,
      y: cy - slotH / 2,
      width: slotW,
      height: slotH,
    });
  }
  return slots;
}

/**
 * 找出离 point 最近的槽位：距离 <= snapRadius（默认 54px）返回槽位（附带 distance 与 slot），
 * 超过半径返回 null。point 传 { x, y }（也兼容 { cx, cy }）。
 */
export function findNearestSlot(point, slots, snapRadius = FOLDER_SNAP_RADIUS) {
  if (!point || !Array.isArray(slots) || !slots.length) return null;
  const px = Number(point.x ?? point.cx);
  const py = Number(point.y ?? point.cy);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const radius = Number.isFinite(Number(snapRadius)) ? Number(snapRadius) : FOLDER_SNAP_RADIUS;
  let best = null;
  let bestDistance = Infinity;
  for (const slot of slots) {
    if (!slot || !Number.isFinite(Number(slot.cx)) || !Number.isFinite(Number(slot.cy))) continue;
    const distance = Math.hypot(px - Number(slot.cx), py - Number(slot.cy));
    if (distance < bestDistance) {
      best = slot;
      bestDistance = distance;
    }
  }
  if (!best || bestDistance > radius) return null;
  return { ...best, distance: bestDistance, slot: best };
}

/**
 * 把 activeId 吸附到 targetSlotIndex：
 * - 槽位已有另一张卡：两者交换槽位（swappedWith 记下被换走的那张）；
 * - 槽位空着（null / 越界留白）：卡片落进该槽位，原槽位留空，其余成员原位不动；
 * - 已在目标槽位：顺序不变，只确认 snapped。
 * 返回新的顺序数组（可含 null 空槽位，不改旧数组）与 { orderIds, swappedWith, snapped, fromIndex, toIndex }。
 */
export function applySlotSnapAndSwap(orderIds, activeId, targetSlotIndex) {
  const list = Array.isArray(orderIds) ? [...orderIds] : [];
  const fromIndex = list.indexOf(activeId);
  const rawTarget = Number(targetSlotIndex);
  if (!activeId || fromIndex < 0 || !Number.isFinite(rawTarget)) {
    return { orderIds: list, swappedWith: null, snapped: false };
  }
  const target = Math.trunc(rawTarget);
  if (target < 0) {
    return { orderIds: list, swappedWith: null, snapped: false };
  }
  while (list.length <= target) list.push(null);
  if (target === fromIndex) {
    return { orderIds: list, swappedWith: null, snapped: true };
  }
  const occupant = list[target];
  if (occupant == null || occupant === activeId) {
    list[fromIndex] = null;
    list[target] = activeId;
    return { orderIds: list, swappedWith: null, snapped: true };
  }
  list[fromIndex] = occupant;
  list[target] = activeId;
  return { orderIds: list, swappedWith: occupant, snapped: true };
}

/**
 * 统一判定 4 类非法拖入成员并返回可读中文原因；合法返回 null。
 * 兼容两种入参：官方 .canvas 节点（type: "group"）与界面渲染节点（type: "frame" / "stack"）。
 */
export function classifyFolderDropError(canvasObj, metaObj, options = {}) {
  const nodeId = String(options && options.nodeId != null ? options.nodeId : "").trim();
  const meta = metaObj && typeof metaObj === "object" ? metaObj : {};
  const nodesMeta = meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const nodes = Array.isArray(canvasObj && canvasObj.nodes)
    ? canvasObj.nodes
    : (Array.isArray(canvasObj) ? canvasObj : []);
  const node = nodes.find((item) => item && item.id === nodeId) || null;
  const entry = (nodeId && nodesMeta[nodeId]) || {};
  const data = node && node.data && typeof node.data === "object" ? node.data : {};

  const isGroup = Boolean(node && (node.type === "group" || node.type === "frame" || data.kind === "group"));
  if (isGroup) return FOLDER_DROP_ERRORS.group;

  const isProblem = entry.role === "problem" || data.role === "problem" || Boolean(node && node.role === "problem");
  if (isProblem) return FOLDER_DROP_ERRORS.problem;

  const isLocked = entry.locked === true
    || Boolean(node && (node.locked === true || data.locked === true));
  if (isLocked) return FOLDER_DROP_ERRORS.locked;

  const isFolder = isStackEntry(meta, nodeId)
    || entry.container === "folder"
    || entry.role === "stack"
    || Boolean(node && (node.type === "stack" || node.container === "folder" || data.container === "folder"));
  if (isFolder) return FOLDER_DROP_ERRORS.folder;

  return null;
}