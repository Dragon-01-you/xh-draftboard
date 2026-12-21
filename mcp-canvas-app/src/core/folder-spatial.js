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

/* ==========================================================================
   Issue 23 · V08：收起态三档自适应尺寸、内部自适应书架与媒体自然比例
   ========================================================================== */

/** 收起态三档尺寸：按成员数 0 / 1–2 / 3+ 取档；任何调用方偏好都不得越过封顶。 */
export const FOLDER_COLLAPSED_TIERS = Object.freeze([
  Object.freeze({ id: "small", minMembers: 0, maxMembers: 0, width: 200, height: 88, peekMax: 0 }),
  Object.freeze({ id: "medium", minMembers: 1, maxMembers: 2, width: 244, height: 104, peekMax: 2 }),
  Object.freeze({ id: "large", minMembers: 3, maxMembers: Infinity, width: 300, height: 136, peekMax: 3 }),
]);

/** 收起态封顶：偏好尺寸再大也压回 320×168。 */
export const FOLDER_COLLAPSED_CAP = Object.freeze({ width: 320, height: 168 });

/** 成员缩略 peek 数量：0 / 1 / 2 / 3+ 统一收成 0–3 张。 */
export function computeFolderPeekCount(memberCount) {
  const count = Math.trunc(Number(memberCount));
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(3, count);
}

/**
 * 收起态自适应尺寸。
 * 0 名成员 → 200×88；1–2 名 → 244×104；3 名及以上 → 300×136。
 * 允许传入 preferredWidth / preferredHeight（或 width / height）做内容偏好，
 * 但结果始终落在封顶 320×168 以内。
 */
export function computeFolderCollapsedSize(memberCount, opts = {}) {
  const count = Number.isFinite(Number(memberCount)) ? Math.max(0, Math.trunc(Number(memberCount))) : 0;
  const tierIndex = count === 0 ? 0 : (count <= 2 ? 1 : 2);
  const tier = FOLDER_COLLAPSED_TIERS[tierIndex];
  const options = opts && typeof opts === "object" ? opts : {};
  const maxWidth = Math.min(
    FOLDER_COLLAPSED_CAP.width,
    positiveFinite(options.maxWidth, FOLDER_COLLAPSED_CAP.width),
  );
  const maxHeight = Math.min(
    FOLDER_COLLAPSED_CAP.height,
    positiveFinite(options.maxHeight, FOLDER_COLLAPSED_CAP.height),
  );
  const preferredWidth = Math.max(
    tier.width,
    positiveFinite(options.preferredWidth ?? options.width, tier.width),
  );
  const preferredHeight = Math.max(
    tier.height,
    positiveFinite(options.preferredHeight ?? options.height, tier.height),
  );
  const width = Math.min(maxWidth, preferredWidth);
  const height = Math.min(maxHeight, preferredHeight);
  const peekCount = computeFolderPeekCount(count);
  return {
    width,
    height,
    w: width,
    h: height,
    tier: tier.id,
    tierIndex,
    memberCount: count,
    peekCount,
    peekOverflow: Math.max(0, count - 3),
    peekLabel: count > 3 ? "3+" : String(peekCount),
    capped: width >= maxWidth || height >= maxHeight,
    maxWidth,
    maxHeight,
    padding: count === 0 ? 10 : 12,
  };
}

/** 兼容不同调用方的命名写法，行为与 computeFolderCollapsedSize 完全一致。 */
export const computeCollapsedFolderSize = computeFolderCollapsedSize;
export const adaptiveFolderSize = computeFolderCollapsedSize;

/** 内部书架：最多 3 行、最多 12 项进入书架，超出或放不下转紧凑网格。 */
export const SHELF_MAX_ROWS = 3;
export const SHELF_MAX_ITEMS = 12;
export const SHELF_CLEARANCE = 24;
export const SHELF_STAGGER_MS = 16;
export const SHELF_STAGGER_TOTAL_CAP = 240;
export const SHELF_STAGGER_INDEX_CAP = Math.floor(SHELF_STAGGER_TOTAL_CAP / SHELF_STAGGER_MS) - 1;

/** 成员进入书架的错峰延迟：按 16ms 递增，偏移总量封顶在 240ms 内。 */
export function shelfStaggerDelay(index) {
  const i = Number.isFinite(Number(index)) ? Math.max(0, Math.trunc(Number(index))) : 0;
  return Math.min(i, SHELF_STAGGER_INDEX_CAP) * SHELF_STAGGER_MS;
}

function positiveFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function nonNegativeFinite(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

function clampNumber(value, lo, hi) {
  if (hi < lo) return lo;
  return Math.min(hi, Math.max(lo, value));
}

/** 等比装进最大盒：只缩不放，找不到合法数值时回退到 320×200。 */
function fitRatioInside(ratio, maxWidth, maxHeight) {
  const safeRatio = positiveFinite(ratio, 1) || 1;
  let width = maxWidth;
  let height = width / safeRatio;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * safeRatio;
  }
  if (!Number.isFinite(width) || width <= 0) width = Math.min(maxWidth, maxHeight);
  if (!Number.isFinite(height) || height <= 0) height = Math.min(maxHeight, width);
  return { width, height };
}

function shelfSpecOf(item, index) {
  const src = item && typeof item === "object" ? item : {};
  const id = String(src.id ?? `shelf-item-${index}`);
  const nw = Number(src.naturalWidth ?? src.intrinsicWidth ?? src.mediaWidth ?? src.width ?? src.w);
  const nh = Number(src.naturalHeight ?? src.intrinsicHeight ?? src.mediaHeight ?? src.height ?? src.h);
  const naturalWidth = Number.isFinite(nw) && nw > 0 ? nw : 320;
  const naturalHeight = Number.isFinite(nh) && nh > 0 ? nh : 200;
  const ratio = naturalWidth / naturalHeight;
  return {
    id,
    index,
    naturalWidth,
    naturalHeight,
    ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 1.6,
    kind: String(src.kind || ""),
    title: String(src.title || ""),
  };
}

function readSavedPos(source, id, item) {
  let found = null;
  if (Array.isArray(source)) {
    found = source.find((entry) => entry && String(entry.id ?? "") === id) || null;
  } else if (source && typeof source === "object") {
    found = source[id] && typeof source[id] === "object" ? source[id] : null;
  }
  if (!found && item && item.savedPosition && typeof item.savedPosition === "object") {
    found = item.savedPosition;
  }
  if (!found) return null;
  const x = Number(found.x);
  const y = Number(found.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const width = positiveFinite(found.width, 0);
  const height = positiveFinite(found.height, 0);
  return {
    x,
    y,
    width: width || null,
    height: height || null,
  };
}

function chooseBalancedCuts(specs, rowCount) {
  const n = specs.length;
  if (rowCount <= 1) return [[0, n]];
  const ratios = specs.map((spec) => spec.ratio);
  const prefix = [0];
  for (const ratio of ratios) prefix.push(prefix[prefix.length - 1] + ratio);
  const total = prefix[n];
  const mean = total / rowCount;

  const evaluate = (cuts) => {
    let cost = 0;
    for (let r = 0; r < cuts.length - 1; r += 1) {
      const a = cuts[r];
      const b = cuts[r + 1];
      const sum = prefix[b] - prefix[a];
      const count = b - a;
      const ratioDiff = (sum - mean) / Math.max(1, total);
      const countDiff = (count - n / rowCount) / Math.max(1, n);
      cost += ratioDiff * ratioDiff * 24 + countDiff * countDiff * 4;
    }
    return cost;
  };

  let bestCuts = [0, n];
  let bestCost = Infinity;
  const search = (start, remainingCuts, picked) => {
    if (remainingCuts === 0) {
      const candidate = [0, ...picked, n];
      const cost = evaluate(candidate);
      if (cost < bestCost) {
        bestCost = cost;
        bestCuts = candidate;
      }
      return;
    }
    for (let cut = start; cut <= n - remainingCuts; cut += 1) {
      search(cut + 1, remainingCuts - 1, [...picked, cut]);
    }
  };
  search(1, rowCount - 1, []);
  const slices = [];
  for (let r = 0; r < bestCuts.length - 1; r += 1) {
    slices.push([bestCuts[r], bestCuts[r + 1]]);
  }
  return slices;
}

function buildShelfCandidate(specs, rowCount, areaWidth, areaHeight, padding, gap, opts) {
  const innerW = Math.max(1, areaWidth - padding * 2);
  const innerH = Math.max(1, areaHeight - padding * 2);
  const maxRowHeight = positiveFinite(opts.maxRowHeight, 240);
  const minCardWidth = positiveFinite(opts.minCardWidth, 48);
  const minCardHeight = positiveFinite(opts.minCardHeight, 44);
  const slices = chooseBalancedCuts(specs, rowCount);
  const rowModels = [];
  for (const [start, end] of slices) {
    const rowSpecs = specs.slice(start, end);
    if (!rowSpecs.length) continue;
    const sumRatio = rowSpecs.reduce((sum, spec) => sum + spec.ratio, 0);
    const availableWidth = innerW - gap * (rowSpecs.length - 1);
    if (availableWidth <= 0 || sumRatio <= 0) return null;
    const height = Math.min(maxRowHeight, availableWidth / sumRatio);
    if (!Number.isFinite(height) || height <= 0) return null;
    rowModels.push({
      specs: rowSpecs,
      height,
      widths: rowSpecs.map((spec) => height * spec.ratio),
    });
  }
  let totalHeight = rowModels.reduce((sum, row) => sum + row.height, 0) + gap * (rowModels.length - 1);
  if (totalHeight > innerH && totalHeight > 0) {
    const gapTotal = gap * (rowModels.length - 1);
    const rowBudget = innerH - gapTotal;
    const oldRowSum = rowModels.reduce((sum, row) => sum + row.height, 0);
    if (rowBudget <= 0 || oldRowSum <= 0) return null;
    const factor = rowBudget / oldRowSum;
    for (const row of rowModels) {
      row.height *= factor;
      row.widths = row.widths.map((width) => width * factor);
    }
    totalHeight = innerH;
  }
  let minWidth = Infinity;
  let minHeight = Infinity;
  for (const row of rowModels) {
    minHeight = Math.min(minHeight, row.height);
    for (const width of row.widths) minWidth = Math.min(minWidth, width);
  }
  if (!rowModels.length || minWidth < minCardWidth || minHeight < minCardHeight) return null;
  const rowWidths = rowModels.map((row) => row.widths.reduce((sum, width) => sum + width, 0) + gap * (row.specs.length - 1));
  if (rowWidths.some((width) => width > innerW + 0.5)) return null;
  let variance = 0;
  for (let a = 0; a < rowModels.length; a += 1) {
    for (let b = a + 1; b < rowModels.length; b += 1) {
      variance += Math.abs(rowModels[a].height - rowModels[b].height);
    }
  }
  return {
    rowCount,
    rowModels,
    totalHeight,
    minHeight,
    score: minHeight,
    variance,
  };
}

function floor2(value) {
  return Math.floor(value * 100 + 1e-6) / 100;
}

function shelfRowsToBoxes(candidate, specs, areaWidth, areaHeight, padding, gap) {
  const boxes = new Map();
  const innerW = Math.max(1, areaWidth - padding * 2);
  const innerH = Math.max(1, areaHeight - padding * 2);
  const rowShapes = candidate.rowModels.map((row) => {
    const widths = row.widths.map((width) => floor2(width));
    const height = floor2(row.height);
    const rowWidth = widths.reduce((sum, width) => sum + width, 0) + gap * (row.specs.length - 1);
    return { row, widths, height, rowWidth };
  });
  const actualTotalHeight = rowShapes.reduce((sum, shape) => sum + shape.height, 0) + gap * (rowShapes.length - 1);
  let yCursor = roundCoord(padding + Math.max(0, (innerH - actualTotalHeight) / 2));
  rowShapes.forEach(({ row, widths, height, rowWidth }, rowIndex) => {
    let xCursor = roundCoord(padding + Math.max(0, (innerW - rowWidth) / 2));
    row.specs.forEach((spec, colIndex) => {
      const width = widths[colIndex];
      const maxX = Math.max(padding, areaWidth - padding - width);
      const maxY = Math.max(padding, areaHeight - padding - height);
      const box = {
        id: spec.id,
        index: spec.index,
        row: rowIndex,
        col: colIndex,
        x: roundCoord(clampNumber(xCursor, padding, maxX)),
        y: roundCoord(clampNumber(yCursor, padding, maxY)),
        width,
        height,
        ratio: roundCoord(spec.ratio),
        naturalWidth: spec.naturalWidth,
        naturalHeight: spec.naturalHeight,
        kind: spec.kind,
        saved: false,
        pinned: false,
      };
      boxes.set(spec.id, box);
      xCursor = roundCoord(xCursor + width + gap);
    });
    yCursor = roundCoord(yCursor + height + gap);
  });
  return boxes;
}

function boxesConflict(a, b, gap) {
  const safeGap = gap + 0.02;
  return (
    a.x < b.x + b.width + safeGap
    && a.x + a.width + safeGap > b.x
    && a.y < b.y + b.height + safeGap
    && a.y + a.height + safeGap > b.y
  );
}

function findFreeBox(box, obstacles, areaWidth, areaHeight, padding, gap, opts = {}) {
  const clampBox = (candidate) => {
    const maxX = Math.max(padding, areaWidth - padding - candidate.width);
    const maxY = Math.max(padding, areaHeight - padding - candidate.height);
    return {
      ...candidate,
      x: roundCoord(clampNumber(candidate.x, padding, maxX)),
      y: roundCoord(clampNumber(candidate.y, padding, maxY)),
    };
  };
  const start = clampBox(box);
  if (!obstacles.some((other) => boxesConflict(start, other, gap))) return start;
  const step = positiveFinite(opts.scanStep, 12);
  const maxX = Math.max(padding, areaWidth - padding - start.width);
  const maxY = Math.max(padding, areaHeight - padding - start.height);
  for (let y = padding; y <= maxY + 0.001; y += step) {
    for (let x = padding; x <= maxX + 0.001; x += step) {
      const candidate = { ...start, x: roundCoord(x), y: roundCoord(y) };
      if (!obstacles.some((other) => boxesConflict(candidate, other, gap))) return candidate;
    }
  }
  return null;
}

function buildCompactBoxes(specs, areaWidth, areaHeight, padding, gap, opts) {
  const n = specs.length;
  if (!n) return new Map();
  const innerW = Math.max(1, areaWidth - padding * 2);
  const innerH = Math.max(1, areaHeight - padding * 2);
  const ratio = innerW / Math.max(1, innerH);
  const wantedCols = Math.trunc(positiveFinite(opts.compactColumns, Math.round(Math.sqrt(n * ratio)) || 2));
  const cols = clampNumber(wantedCols, 1, Math.min(6, n));
  const rowCount = Math.ceil(n / cols);
  const cellW = Math.max(1, (innerW - gap * (cols - 1)) / cols);
  const cellH = Math.max(1, (innerH - gap * (rowCount - 1)) / rowCount);
  const boxes = new Map();
  specs.forEach((spec, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const rawFit = fitRatioInside(spec.ratio, cellW, cellH);
    const fit = { width: Math.max(1, floor2(rawFit.width)), height: Math.max(1, floor2(rawFit.height)) };
    const cellX = padding + col * (cellW + gap);
    const cellY = padding + row * (cellH + gap);
    const x = clampNumber(cellX + (cellW - fit.width) / 2, padding, Math.max(padding, areaWidth - padding - fit.width));
    const y = clampNumber(cellY + (cellH - fit.height) / 2, padding, Math.max(padding, areaHeight - padding - fit.height));
    boxes.set(spec.id, {
      id: spec.id,
      index: spec.index,
      row,
      col,
      x: roundCoord(x),
      y: roundCoord(y),
      width: fit.width,
      height: fit.height,
      ratio: roundCoord(spec.ratio),
      naturalWidth: spec.naturalWidth,
      naturalHeight: spec.naturalHeight,
      kind: spec.kind,
      saved: false,
      pinned: false,
    });
  });
  return boxes;
}

function applySavedPositions(boxes, specs, savedMap, areaWidth, areaHeight, padding, gap) {
  const obstacles = [];
  const order = specs.map((spec) => spec.id);
  let adjusted = false;
  let unresolved = false;
  for (const id of order) {
    const box = boxes.get(id);
    const saved = savedMap.get(id);
    if (!box || !saved) continue;
    let width = saved.width || box.width;
    let height = saved.height || box.height;
    if (!saved.width || !saved.height) {
      const fit = fitRatioInside(box.ratio, width, height);
      width = fit.width;
      height = fit.height;
    }
    const maxFitW = Math.max(1, areaWidth - padding * 2);
    const maxFitH = Math.max(1, areaHeight - padding * 2);
    if (width > maxFitW || height > maxFitH) {
      const fit = fitRatioInside(box.ratio, Math.min(width, maxFitW), Math.min(height, maxFitH));
      width = fit.width;
      height = fit.height;
    }
    const x = clampNumber(saved.x, padding, Math.max(padding, areaWidth - padding - width));
    const y = clampNumber(saved.y, padding, Math.max(padding, areaHeight - padding - height));
    box.x = roundCoord(x);
    box.y = roundCoord(y);
    box.width = roundCoord(width);
    box.height = roundCoord(height);
    box.saved = true;
    box.pinned = true;
    obstacles.push(box);
  }
  for (const id of order) {
    const box = boxes.get(id);
    if (!box || box.pinned) continue;
    const free = findFreeBox(box, obstacles, areaWidth, areaHeight, padding, gap);
    if (!free) {
      unresolved = true;
      continue;
    }
    if (free.x !== box.x || free.y !== box.y) adjusted = true;
    box.x = free.x;
    box.y = free.y;
    obstacles.push(box);
  }
  return { adjusted, unresolved };
}

/**
 * 内部画布的初始书架摆放（纯函数）。
 * - 按成员真实比例做行平衡：最多 3 行、自动换行、四周与成员之间都留 24px；
 * - 手拖过的成员坐标（opts.memberShelfPos / savedPositions）重开保留并优先占位，其余成员绕开 24px；
 * - 超过 12 项或 3 行仍放不下时转紧凑网格，并给出「查看全部 N 项」提示；
 * - 紧凑网格只是查看态，返回的是建议坐标，不限制后续自由拖动。
 */
export function computeAdaptiveShelfLayout(items, areaWidth, areaHeight, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const options = opts && typeof opts === "object" ? opts : {};
  const width = positiveFinite(areaWidth, 1040);
  const height = positiveFinite(areaHeight, 560);
  const gap = nonNegativeFinite(options.gap ?? options.clearance, SHELF_CLEARANCE);
  const rawPadding = nonNegativeFinite(options.padding, SHELF_CLEARANCE);
  const padding = Math.min(rawPadding, Math.max(4, Math.floor(Math.min(width, height) / 6)));
  const maxRows = Math.max(1, Math.min(SHELF_MAX_ROWS, Math.trunc(positiveFinite(options.maxRows, SHELF_MAX_ROWS))));
  const maxItems = Math.max(1, Math.trunc(positiveFinite(options.maxShelfItems, SHELF_MAX_ITEMS)));

  let specs = list.map((item, index) => shelfSpecOf(item, index));
  const orderIds = Array.isArray(options.stackOrder) ? options.stackOrder
    : (Array.isArray(options.orderIds) ? options.orderIds : null);
  if (orderIds && orderIds.length) {
    const rank = new Map(orderIds.map((id, index) => [String(id), index]));
    specs = [...specs].sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.index - b.index;
    });
  }

  const savedSource = options.memberShelfPos ?? options.savedPositions ?? options.savedPos ?? options.positions ?? null;
  const savedMap = new Map();
  for (const spec of specs) {
    const saved = readSavedPos(savedSource, spec.id, list.find((raw) => raw && String(raw.id ?? "") === spec.id));
    if (saved) savedMap.set(spec.id, saved);
  }

  const baseResult = {
    ok: true,
    areaWidth: width,
    areaHeight: height,
    gap,
    padding,
    clearance: gap,
    maxRows,
    maxItems,
    staggerMs: SHELF_STAGGER_MS,
    totalCount: specs.length,
    savedCount: savedMap.size,
  };

  if (!specs.length) {
    return {
      ...baseResult,
      mode: "shelf",
      compactGrid: false,
      compactReason: "",
      rows: 0,
      items: [],
      showAllHint: "",
      hint: "",
    };
  }

  const forceCompact = options.forceCompact === true || options.mode === "compact" || options.compact === true;
  let compactReason = "";
  if (forceCompact) compactReason = "forced";
  else if (specs.length > maxItems) compactReason = "too-many";

  let boxes = null;
  let rowsUsed = 0;
  if (!compactReason) {
    let best = null;
    for (let rowCount = 1; rowCount <= Math.min(maxRows, specs.length); rowCount += 1) {
      const candidate = buildShelfCandidate(specs, rowCount, width, height, padding, gap, options);
      if (!candidate) continue;
      if (
        !best
        || candidate.score > best.score + 0.5
        || (Math.abs(candidate.score - best.score) <= 0.5 && candidate.rowCount < best.rowCount)
        || (Math.abs(candidate.score - best.score) <= 0.5 && candidate.rowCount === best.rowCount && candidate.variance < best.variance)
      ) {
        best = candidate;
      }
    }
    if (best) {
      boxes = shelfRowsToBoxes(best, specs, width, height, padding, gap);
      rowsUsed = best.rowCount;
    } else {
      compactReason = "cannot-fit";
    }
  }

  if (!boxes) {
    boxes = buildCompactBoxes(specs, width, height, padding, gap, options);
    rowsUsed = boxes.size ? Math.max(...[...boxes.values()].map((box) => box.row)) + 1 : 0;
  }

  let adjusted = false;
  let unresolved = false;
  if (savedMap.size) {
    const applied = applySavedPositions(boxes, specs, savedMap, width, height, padding, gap);
    adjusted = applied.adjusted;
    unresolved = applied.unresolved;
  }

  // 书架模式下手拖坐标若把其他成员挤到无处可放，退回紧凑网格，但不丢手拖坐标。
  if (unresolved && !compactReason) {
    compactReason = "cannot-fit";
    boxes = buildCompactBoxes(specs, width, height, padding, gap, options);
    rowsUsed = boxes.size ? Math.max(...[...boxes.values()].map((box) => box.row)) + 1 : 0;
    const retried = applySavedPositions(boxes, specs, savedMap, width, height, padding, gap);
    adjusted = retried.adjusted;
    unresolved = retried.unresolved;
  }

  const compact = Boolean(compactReason);
  const ordered = specs.map((spec) => boxes.get(spec.id)).filter(Boolean);
  const showAllHint = compact ? `查看全部 ${specs.length} 项` : "";
  return {
    ...baseResult,
    mode: compact ? "compact" : "shelf",
    compactGrid: compact,
    compactReason,
    rows: rowsUsed,
    items: ordered,
    showAllHint,
    hint: showAllHint,
    adjusted,
    resolved: !unresolved,
  };
}

/* ==========================================================================
   媒体自然比例：宽高按 220–520 等比夹紧；破图 / 缺尺寸给占位与可读兜底
   ========================================================================== */

export const MEDIA_DIMENSION_MIN = 220;
export const MEDIA_DIMENSION_MAX = 520;
export const MEDIA_PLACEHOLDER_DIMENSIONS = Object.freeze({ width: 320, height: 200 });
export const MEDIA_PLACEHOLDER_LABEL = "图片暂时无法显示";
export const MEDIA_VIDEO_PLACEHOLDER_LABEL = "视频暂时无法显示";

/** 媒体失败占位的文案按类型分开：图片说图片，短视频说视频，绝不互相借用。 */
export function mediaPlaceholderLabel(kind) {
  return kind === "video" ? MEDIA_VIDEO_PLACEHOLDER_LABEL : MEDIA_PLACEHOLDER_LABEL;
}

/**
 * 按 naturalWidth / naturalHeight 的画面比例等比缩放：
 * - 正常横图、竖图、方图：宽高都落在 [min, max]（默认 220–520）；
 * - 极长图：长边封顶 max，短边按比例保留，不拉伸变形、不裁切；
 * - 缺尺寸 / 零值 / 非法值：返回 320×200 占位与 fallback 标记，界面可显示可读占位。
 */
export function clampMediaDimensions(naturalWidth, naturalHeight, opts = {}) {
  const options = opts && typeof opts === "object" ? opts : {};
  const fallbackLabel = mediaPlaceholderLabel(options.kind);
  const rawMin = positiveFinite(options.min, MEDIA_DIMENSION_MIN);
  const rawMax = positiveFinite(options.max, MEDIA_DIMENSION_MAX);
  const min = Math.min(rawMin, rawMax);
  const max = Math.max(rawMin, rawMax);
  const nw = Number(naturalWidth);
  const nh = Number(naturalHeight);
  if (!Number.isFinite(nw) || !Number.isFinite(nh) || nw <= 0 || nh <= 0) {
    const fallbackRatio = MEDIA_PLACEHOLDER_DIMENSIONS.width / MEDIA_PLACEHOLDER_DIMENSIONS.height;
    return {
      width: MEDIA_PLACEHOLDER_DIMENSIONS.width,
      height: MEDIA_PLACEHOLDER_DIMENSIONS.height,
      ratio: roundCoord(fallbackRatio),
      naturalWidth: 0,
      naturalHeight: 0,
      fallback: true,
      fit: "placeholder",
      shortSideBelowMin: false,
      label: fallbackLabel,
    };
  }
  const ratio = nw / nh;
  const maxDim = Math.max(nw, nh);
  const minDim = Math.min(nw, nh);
  const scaleMax = max / maxDim;
  const scaleMin = min / minDim;
  // 常规比例：存在同时满足上下限的缩放区间，取最接近原始尺寸（1）的缩放值。
  // 极长图：上下限不可能同时满足，长边封顶优先，短边按原比例保留，宁小不拉伸。
  const scale = scaleMin <= scaleMax
    ? Math.min(scaleMax, Math.max(scaleMin, 1))
    : scaleMax;
  let width = roundCoord(nw * scale);
  let height = roundCoord(nh * scale);
  if (width > max) {
    width = max;
    height = roundCoord(max / ratio);
  }
  if (height > max) {
    height = max;
    width = roundCoord(max * ratio);
  }
  const shortSideBelowMin = width < min - 0.01 || height < min - 0.01;
  return {
    width,
    height,
    ratio: roundCoord(ratio),
    naturalWidth: nw,
    naturalHeight: nh,
    fallback: false,
    fit: shortSideBelowMin ? "long-edge-cap" : "within-range",
    shortSideBelowMin,
    label: "",
  };
}