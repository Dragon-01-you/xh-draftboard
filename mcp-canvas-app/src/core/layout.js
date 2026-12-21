/**
 * 排版与几何层：8px 吸附、六分区母版、等距排齐、折线与轻弧线路由。
 * 只做坐标计算，不碰 DOM 与磁盘。
 */

import {
  canvasBounds,
  nodesInGroup,
  createTextNode,
  createGroupNode,
  createEdge,
  createEmptyMeta,
  makeSummary,
  newId,
  migrateRole,
  normalizeViewport,
} from "./canvas-store.js";

const GRID = 8;
const ZONE_COLOR = "#A49E96";
const ACCENT = "#BC5215";

/** 新建画布的唯一默认起手：偏左上方一张问题卡（problem）。 */
export const ANCHOR_SEED = Object.freeze({ x: 80, y: 80, width: 380, height: 180 });

const SLOT_GAP = 24;
const SLOT_PAD = 16;
const SLOT_TRIES = 80;

/** 8px 网格吸附；按住 Alt 时由调用方传 true 直接放行。 */
export function snap8(val, disabled = false) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  if (disabled) return Math.round(n);
  return Math.round(n / GRID) * GRID;
}

/** 六分区母版的相对坐标（与实战测试画布一致）。 */
const ZONE_LAYOUT = [
  { zone: "g0", label: "G0｜导航与边界（Start here）", x: 0, y: 0, width: 3280, height: 150 },
  { zone: "z1", label: "区 1｜问题与事实", x: 0, y: 190, width: 620, height: 1220 },
  { zone: "z2", label: "区 2｜诊断与切口", x: 660, y: 190, width: 620, height: 1220 },
  { zone: "z3", label: "区 3｜推演骨架", x: 1320, y: 190, width: 760, height: 1220 },
  { zone: "z4", label: "区 4｜产出与行动", x: 2120, y: 190, width: 560, height: 1220 },
  { zone: "z5", label: "区 5｜沉淀与批注", x: 2720, y: 190, width: 560, height: 1220 },
];

const STARTER_CARDS = [
  {
    zone: "g0", x: 20, y: 25, width: 360, height: 100, color: ACCENT,
    text: "### Start here\n\n**一句话目标**：把____这件事，推进到能判断、能行动的下一步。\n\n**本期不做**：____。",
  },
  {
    zone: "z1", x: 20, y: 220, width: 580, height: 240,
    text: "### 事实 01\n\n- 谁在什么场景卡住：\n- 他原话怎么说：\n- 现在用什么替代：\n\n来源：",
  },
  {
    zone: "z2", x: 680, y: 220, width: 580, height: 240,
    text: "### 切口 01\n\n- 真正的矛盾：\n- 为什么现在必须解决：\n- 先不做什么：",
  },
  {
    zone: "z3", x: 1340, y: 220, width: 720, height: 260,
    text: "### 第 1 步判断\n\n- 因为：\n- 所以：\n- 反例/边界：\n\n→ 下一步：",
  },
  {
    zone: "z4", x: 2140, y: 220, width: 520, height: 240,
    text: "### 产出 01\n\n- 给谁看/给谁用：\n- 最小可交付：\n- 验收标准：",
  },
  {
    zone: "z5", x: 2740, y: 220, width: 520, height: 260,
    text: "### 候选资产卡 01\n\n- 一句话结论：\n- 适用边界：\n- 反例：\n- 关联：\n\n（由本人改写签署后入库）",
  },
  {
    zone: "z5", x: 2740, y: 520, width: 520, height: 200,
    text: "### 人类批注\n\n- 哪一句不像我会说的话：\n- 下次追问：",
  },
];

const STARTER_LINKS = [
  ["开始", "事实", "定义问题"],
  ["事实", "切口", "收束切口"],
  ["切口", "判断", "推出假设"],
  ["判断", "产出", "形成产出"],
  ["产出", "候选", "沉淀候选"],
  ["候选", "批注", "交给人改"],
];

function starterKey(text) {
  if (text.startsWith("### Start here")) return "开始";
  if (text.startsWith("### 事实")) return "事实";
  if (text.startsWith("### 切口")) return "切口";
  if (text.startsWith("### 第 1 步判断")) return "判断";
  if (text.startsWith("### 产出")) return "产出";
  if (text.startsWith("### 候选资产卡")) return "候选";
  if (text.startsWith("### 人类批注")) return "批注";
  return "";
}

/**
 * 生成六分区母版。
 * 画布已有内容时整体右移避让，绝不压在旧卡上。
 */
export function buildSixZoneTemplate(canvasObj) {
  const existing = canvasObj && Array.isArray(canvasObj.nodes) ? canvasObj.nodes : [];
  const bounds = canvasBounds({ nodes: existing });
  const offsetX = existing.length ? bounds.x + bounds.width + 200 : 0;
  const offsetY = existing.length ? bounds.y : 0;

  const byKey = new Map();
  const nodes = [];
  for (const spec of ZONE_LAYOUT) {
    nodes.push(createGroupNode({
      x: spec.x + offsetX,
      y: spec.y + offsetY,
      width: spec.width,
      height: spec.height,
      label: spec.label,
      color: ZONE_COLOR,
    }));
  }
  for (const card of STARTER_CARDS) {
    const node = createTextNode({
      x: card.x + offsetX,
      y: card.y + offsetY,
      width: card.width,
      height: card.height,
      text: card.text,
      color: card.color,
    });
    byKey.set(starterKey(card.text), node.id);
    nodes.push(node);
  }

  const edges = [];
  for (const [from, to, label] of STARTER_LINKS) {
    const fromNode = byKey.get(from);
    const toNode = byKey.get(to);
    if (!fromNode || !toNode) continue;
    edges.push(createEdge({
      fromNode, toNode,
      fromSide: from === "开始" || from === "候选" ? "bottom" : "right",
      toSide: to === "批注" ? "top" : to === "事实" ? "top" : "left",
      toEnd: "arrow",
      label,
    }));
  }

  const nodesMeta = {};
  for (const node of nodes) {
    if (node.type !== "group") nodesMeta[node.id] = { role: "claim" };
  }
  const edgesMeta = {};
  for (const edge of edges) edgesMeta[edge.id] = { route: "ortho" };

  return {
    nodes,
    edges,
    meta: { ...createEmptyMeta(), nodesMeta, edgesMeta },
    offset: { x: offsetX, y: offsetY },
    summary: makeSummary({ nodes, edges }),
  };
}

function seedTitle(title) {
  const text = String(title ?? "").replace(/\s+/g, " ").trim();
  return text || "这张画布要解决什么问题？";
}

function seedCriteria(criteria) {
  const list = Array.isArray(criteria) ? criteria : criteria ? [criteria] : [];
  return list.map((item) => String(item ?? "").trim()).filter(Boolean);
}

/**
 * 新建画布的单问题卡起手：只出 1 张问题卡（role: problem），绝不默认铺六分区。
 * 六分区母版降级为空白处手动调用的 buildSixZoneTemplate。
 */
export function buildAnchorSeed(title, criteria) {
  const lines = [`### ${seedTitle(title)}`, ""];
  const items = seedCriteria(criteria);
  if (items.length) {
    lines.push("判定通过的条件：");
    for (const item of items) lines.push(`- ${item}`);
  } else {
    lines.push("- 现在卡住的具体现象：");
    lines.push("- 做到什么程度算解决：");
  }
  const node = createTextNode({
    x: ANCHOR_SEED.x,
    y: ANCHOR_SEED.y,
    width: ANCHOR_SEED.width,
    height: ANCHOR_SEED.height,
    text: lines.join("\n"),
    color: ACCENT,
  });
  const meta = createEmptyMeta();
  meta.nodesMeta[node.id] = { role: "problem", locked: false, archiveTier: "open" };
  return {
    nodes: [node],
    edges: [],
    meta,
    summary: makeSummary({ nodes: [node], edges: [] }),
  };
}

function overlapsPlaced(nodes, x, y, width, height) {
  return nodes.some((n) => !(
    x + width + SLOT_PAD <= n.x
    || n.x + n.width + SLOT_PAD <= x
    || y + height + SLOT_PAD <= n.y
    || n.y + n.height + SLOT_PAD <= y
  ));
}

/**
 * 外部无坐标编排的相对槽位：给一张参照卡（anchorId）与方位，算出 8px 网格上不压现有节点的落点。
 * 只读现有坐标，绝不挪动任何已存在的节点。
 * direction：right（右侧同排）/ below（正下方）/ mirror（右下照镜对角）/ drawer（下方留白区）。
 */
export function placeRelativeSlot(canvasObj, slotSpec = {}) {
  const nodes = canvasObj && Array.isArray(canvasObj.nodes) ? canvasObj.nodes : [];
  const width = Math.max(120, Number(slotSpec.width) || 360);
  const height = Math.max(80, Number(slotSpec.height) || 200);
  const direction = ["right", "below", "mirror", "drawer"].includes(slotSpec.direction)
    ? slotSpec.direction
    : "right";

  if (!nodes.length) {
    const seedY = direction === "drawer" ? ANCHOR_SEED.y + ANCHOR_SEED.height + SLOT_GAP * 2 : ANCHOR_SEED.y;
    return { x: snap8(ANCHOR_SEED.x), y: snap8(seedY) };
  }

  const bounds = canvasBounds({ nodes });
  const anchor = slotSpec.anchorId ? nodes.find((n) => n.id === slotSpec.anchorId) : null;
  if (slotSpec.anchorId && !anchor) throw new Error(`找不到参照节点：${slotSpec.anchorId}`);
  const base = anchor || { x: bounds.x, y: bounds.y, width: 0, height: 0 };

  let startX;
  let startY;
  if (direction === "right") {
    startX = base.x + base.width + SLOT_GAP;
    startY = base.y;
  } else if (direction === "below") {
    startX = base.x;
    startY = base.y + base.height + SLOT_GAP;
  } else if (direction === "mirror") {
    startX = base.x + base.width + SLOT_GAP;
    startY = base.y + base.height + SLOT_GAP;
  } else {
    startX = bounds.x;
    startY = bounds.y + bounds.height + SLOT_GAP * 2;
  }

  for (let i = 0; i < SLOT_TRIES; i += 1) {
    const x = snap8(startX);
    const y = snap8(startY + i * (height + SLOT_GAP));
    if (!overlapsPlaced(nodes, x, y, width, height)) return { x, y };
  }
  return { x: snap8(startX), y: snap8(startY) };
}

const NEAR_GAP = 32;

function ceil8(value) {
  return Math.ceil(value / GRID) * GRID;
}

function floor8(value) {
  return Math.floor(value / GRID) * GRID;
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width
    && b.x < a.x + a.width
    && a.y < b.y + b.height
    && b.y < a.y + a.height;
}

/**
 * 视口 { zoom, x, y, w, h } 换算成画布世界坐标的可见矩形。
 * React Flow 的屏幕坐标 = 世界坐标 * zoom + 平移量，所以世界矩形左上角是 (-x/zoom, -y/zoom)。
 * 缺宽高或宽高为 0 时返回 null（没有可夹紧的可见区域）。
 */
export function viewportWorldRect(rawViewport) {
  const vp = normalizeViewport(rawViewport);
  if (!vp || !(vp.w > 0) || !(vp.h > 0)) return null;
  const left = -vp.x / vp.zoom;
  const top = -vp.y / vp.zoom;
  const right = (vp.w - vp.x) / vp.zoom;
  const bottom = (vp.h - vp.y) / vp.zoom;
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    zoom: vp.zoom,
    x: vp.x,
    y: vp.y,
    w: vp.w,
    h: vp.h,
  };
}

/**
 * 视口里是否至少露出一个未隐藏节点：过期 / 损坏的视口可能把全部节点甩在屏幕外，
 * 重载还原前用世界矩形做一次交集判定，一个节点都看不到就回退全览。
 * viewport 可带 w / h，也可用 viewSize 补当前画布容器尺寸。
 */
export function viewportShowsAnyNode(rawViewport, nodes, viewSize) {
  const raw = rawViewport && typeof rawViewport === "object" ? rawViewport : {};
  const w = Number(raw.w) > 0 ? Number(raw.w) : Number(viewSize && viewSize.w) || 0;
  const h = Number(raw.h) > 0 ? Number(raw.h) : Number(viewSize && viewSize.h) || 0;
  const rect = viewportWorldRect({ ...raw, w, h });
  if (!rect) return false;
  const list = Array.isArray(nodes) ? nodes : [];
  for (const node of list) {
    if (!node || node.hidden) continue;
    const box = nodeBoxOf(node);
    if (!box) continue;
    if (
      box.x < rect.right
      && box.x + box.width > rect.left
      && box.y < rect.bottom
      && box.y + box.height > rect.top
    ) return true;
  }
  return false;
}

/**
 * 把新卡中心放到当前视口中心：落 8px 栅格，并夹紧在可见区域内。
 * 没有可用视口时回退到世界中心 (0, 0)。
 */
export function placeAtViewportCenter(spec = {}) {
  const width = Math.max(120, Number(spec.width) || 360);
  const height = Math.max(80, Number(spec.height) || 200);
  const rect = viewportWorldRect(spec.viewport);
  if (!rect) {
    return {
      x: snap8(-width / 2),
      y: snap8(-height / 2),
      viewportCenter: { x: 0, y: 0 },
      usedViewport: false,
    };
  }
  const centerX = (rect.left + rect.right) / 2;
  const centerY = (rect.top + rect.bottom) / 2;
  let x = snap8(centerX - width / 2);
  let y = snap8(centerY - height / 2);
  const minX = ceil8(rect.left);
  const maxX = floor8(rect.right - width);
  const minY = ceil8(rect.top);
  const maxY = floor8(rect.bottom - height);
  if (maxX >= minX) x = Math.min(maxX, Math.max(minX, x));
  else x = minX;
  if (maxY >= minY) y = Math.min(maxY, Math.max(minY, y));
  else y = minY;
  return {
    x,
    y,
    viewportCenter: { x: centerX, y: centerY },
    usedViewport: true,
  };
}

/**
 * 在目标节点旁边找新卡落点：间距 32px、落 8px 栅格、与所有已有节点零重叠。
 * placement 固定 right / left / below 时沿该方向排开；auto 按 right → below → left → above 依次尝试。
 * 有视口时优先选完全落在可见区域内的候选点。
 */
export function placeNearSlot(canvasObj, spec = {}) {
  const nodes = canvasObj && Array.isArray(canvasObj.nodes) ? canvasObj.nodes : [];
  const target = nodes.find((node) => node.id === spec.nearId);
  if (!target) throw new Error(`找不到节点：${spec.nearId}`);
  const width = Math.max(120, Number(spec.width) || 360);
  const height = Math.max(80, Number(spec.height) || 200);
  const placement = ["right", "left", "below", "auto"].includes(spec.placement) ? spec.placement : "auto";
  const dirs = placement === "auto" ? ["right", "below", "left", "above"] : [placement];
  const excluded = spec.excludeId ? new Set([String(spec.excludeId)]) : null;
  const obstacles = nodes.filter((node) => !(excluded && excluded.has(node.id)));
  const rect = viewportWorldRect(spec.viewport);
  const stepX = snap8(width + NEAR_GAP);
  const stepY = snap8(height + NEAR_GAP);

  const baseFor = (dir) => {
    if (dir === "right") return { x: ceil8(target.x + target.width + NEAR_GAP), y: snap8(target.y) };
    if (dir === "left") return { x: floor8(target.x - NEAR_GAP - width), y: snap8(target.y) };
    if (dir === "below") return { x: snap8(target.x), y: ceil8(target.y + target.height + NEAR_GAP) };
    return { x: snap8(target.x), y: floor8(target.y - NEAR_GAP - height) };
  };

  let firstFree = null;
  let firstInside = null;
  for (const dir of dirs) {
    const base = baseFor(dir);
    for (let out = 0; out < 24; out += 1) {
      for (let side = 0; side < 32; side += 1) {
        const offset = side === 0 ? 0 : (side % 2 === 1 ? Math.ceil(side / 2) : -Math.floor(side / 2));
        let x = base.x;
        let y = base.y;
        if (dir === "right") {
          x = base.x + out * stepX;
          y = base.y + offset * stepY;
        } else if (dir === "left") {
          x = base.x - out * stepX;
          y = base.y + offset * stepY;
        } else if (dir === "below") {
          x = base.x + offset * stepX;
          y = base.y + out * stepY;
        } else {
          x = base.x + offset * stepX;
          y = base.y - out * stepY;
        }
        const candidate = { x, y, width, height };
        if (obstacles.some((other) => rectsOverlap(candidate, other))) continue;
        if (!firstFree) firstFree = { x, y, placement: dir };
        if (rect
          && x >= rect.left && y >= rect.top
          && x + width <= rect.right && y + height <= rect.bottom) {
          if (!firstInside) firstInside = { x, y, placement: dir };
        }
      }
    }
  }
  if (firstInside) return firstInside;
  if (firstFree) return firstFree;
  // 极端拥挤时的兜底：沿目标右侧继续向外平移，仍保持 8px 栅格。
  const fallbackBase = baseFor(dirs[0]);
  return { x: snap8(fallbackBase.x + 24 * stepX), y: snap8(fallbackBase.y), placement: dirs[0] };
}

/** 新卡落位安全区（屏幕像素）：底部工具坞约 48px 高 + 16px 底距，再留 40px 呼吸；顶边给浮岛控件留位。 */
export const DOCK_SAFE_INSET = 104;
export const TOP_SAFE_INSET = 72;
export const SLOT_SIDE_INSET = 16;

/** 把画布存储节点或 React Flow 节点统一成 AABB；缺尺寸的节点直接跳过。 */
function nodeBoxOf(node) {
  if (!node || typeof node !== "object") return null;
  const pos = node.position && typeof node.position === "object" ? node.position : node;
  const x = Number(pos.x);
  const y = Number(pos.y);
  const width = Number(node.width ?? node.style?.width ?? node.measured?.width);
  const height = Number(node.height ?? node.style?.height ?? node.measured?.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

/**
 * 在环里按 8px 栅格找空位：从锚点向四周一格格试，bounds 存在时只接受完全落在安全区内的候选。
 * 先近后远，同距离再按先上后下、先左后右排，连续新建时落点自然分散。
 */
function scanOpenSlot(config) {
  const { anchorX, anchorY, stepX, stepY, bounds, obstacles, width, height } = config;
  const spanX = bounds ? Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / stepX) + 1) : 24;
  const spanY = bounds ? Math.max(1, Math.ceil((bounds.maxY - bounds.minY) / stepY) + 1) : 24;
  const offsets = [];
  for (let ky = -spanY; ky <= spanY; ky += 1) {
    for (let kx = -spanX; kx <= spanX; kx += 1) {
      offsets.push([kx, ky, Math.abs(kx) + Math.abs(ky), kx * kx + ky * ky]);
    }
  }
  offsets.sort((a, b) => (
    (a[2] - b[2]) || (a[3] - b[3]) || (a[1] - b[1]) || (a[0] - b[0])
  ));
  for (const [kx, ky] of offsets) {
    const x = anchorX + kx * stepX;
    const y = anchorY + ky * stepY;
    if (bounds && (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY)) continue;
    const candidate = { x, y, width, height };
    if (obstacles.some((other) => rectsOverlap(candidate, other))) continue;
    return { x, y };
  }
  return null;
}

/**
 * 新建卡空位查找：在当前视口可见区里扣除底部 dock 与顶边安全区，避开所有已有节点（AABB + 间距），
 * 返回 8px 栅格上的落点。preferred 是期望的卡片左上角流坐标（双击落点 / 右键落点 / 视口中心）；
 * 没有可用视口时退回以 preferred（或 120, 120）为锚点的无边界查找。
 */
export function findOpenViewportSlot(spec = {}) {
  const opts = spec && typeof spec === "object" ? spec : {};
  const width = Math.max(120, Number(opts.width) || 320);
  const height = Math.max(80, Number(opts.height) || 180);
  const rawGap = opts.gap === undefined ? 16 : Number(opts.gap);
  const gap = Math.max(8, Number.isFinite(rawGap) ? rawGap : 16);
  const topInset = Math.max(0, Number.isFinite(Number(opts.topInset)) ? Number(opts.topInset) : TOP_SAFE_INSET);
  const bottomInset = Math.max(0, Number.isFinite(Number(opts.bottomInset)) ? Number(opts.bottomInset) : DOCK_SAFE_INSET);
  const sideInset = Math.max(0, Number.isFinite(Number(opts.sideInset)) ? Number(opts.sideInset) : SLOT_SIDE_INSET);
  const rawNodes = Array.isArray(opts.nodes) ? opts.nodes : [];
  // 障碍物外扩一个间距：候选卡片只要碰到外扩盒，就说明离已有节点不足 gap。
  const obstacles = rawNodes.map(nodeBoxOf).filter(Boolean).map((box) => ({
    x: box.x - gap,
    y: box.y - gap,
    width: box.width + gap * 2,
    height: box.height + gap * 2,
  }));
  const rawPreferred = opts.preferred || opts.anchor || null;
  const preferred = rawPreferred
    && Number.isFinite(Number(rawPreferred.x))
    && Number.isFinite(Number(rawPreferred.y))
    ? { x: Number(rawPreferred.x), y: Number(rawPreferred.y) }
    : null;
  // 步长取向上 8px 对齐：保证相邻候选至少隔开 gap，绝不因四舍五入压到一起。
  const stepX = ceil8(width + gap);
  const stepY = ceil8(height + gap);
  const rect = viewportWorldRect(opts.viewport);

  if (!rect) {
    const anchorX = snap8(preferred ? preferred.x : 120);
    const anchorY = snap8(preferred ? preferred.y : 120);
    const found = scanOpenSlot({
      anchorX, anchorY, stepX, stepY, bounds: null, obstacles, width, height,
    }) || { x: anchorX, y: anchorY };
    return { x: found.x, y: found.y, usedViewport: false, fitSafe: false, safeRect: null };
  }

  const zoom = rect.zoom || 1;
  const safeRect = {
    left: ceil8(rect.left + sideInset / zoom),
    top: ceil8(rect.top + topInset / zoom),
    right: floor8(rect.right - sideInset / zoom),
    bottom: floor8(rect.bottom - bottomInset / zoom),
  };
  const minX = safeRect.left;
  const maxX = floor8(safeRect.right - width);
  const minY = safeRect.top;
  const maxY = floor8(safeRect.bottom - height);
  const clampPreferred = (lowX, highX, lowY, highY) => {
    const rawX = preferred ? preferred.x : (lowX + highX + width) / 2;
    const rawY = preferred ? preferred.y : (lowY + highY + height) / 2;
    return {
      x: Math.min(highX, Math.max(lowX, snap8(rawX))),
      y: Math.min(highY, Math.max(lowY, snap8(rawY))),
    };
  };

  if (maxX >= minX && maxY >= minY) {
    const anchor = clampPreferred(minX, maxX, minY, maxY);
    const bounds = { minX, maxX, minY, maxY };
    const found = scanOpenSlot({
      anchorX: anchor.x, anchorY: anchor.y, stepX, stepY, bounds, obstacles, width, height,
    });
    if (found) {
      return { x: found.x, y: found.y, usedViewport: true, fitSafe: true, safeRect };
    }
  }

  // 视口里塞不下或安全区已被占满：退回整个可见矩形再找一次，仍不压已有节点。
  const fullMinX = ceil8(rect.left);
  const fullMaxX = floor8(rect.right - width);
  const fullMinY = ceil8(rect.top);
  const fullMaxY = floor8(rect.bottom - height);
  if (fullMaxX >= fullMinX && fullMaxY >= fullMinY) {
    const anchor = clampPreferred(fullMinX, fullMaxX, fullMinY, fullMaxY);
    const bounds = { minX: fullMinX, maxX: fullMaxX, minY: fullMinY, maxY: fullMaxY };
    const found = scanOpenSlot({
      anchorX: anchor.x, anchorY: anchor.y, stepX, stepY, bounds, obstacles, width, height,
    });
    if (found) {
      return { x: found.x, y: found.y, usedViewport: true, fitSafe: false, safeRect };
    }
    const loose = scanOpenSlot({
      anchorX: anchor.x, anchorY: anchor.y, stepX, stepY, bounds: null, obstacles, width, height,
    }) || anchor;
    return { x: loose.x, y: loose.y, usedViewport: true, fitSafe: false, safeRect };
  }

  const anchorX = snap8(preferred ? preferred.x : rect.left + (rect.width - width) / 2);
  const anchorY = snap8(preferred ? preferred.y : rect.top + (rect.height - height) / 2);
  const loose = scanOpenSlot({
    anchorX, anchorY, stepX, stepY, bounds: null, obstacles, width, height,
  }) || { x: anchorX, y: anchorY };
  return { x: loose.x, y: loose.y, usedViewport: true, fitSafe: false, safeRect };
}

/**
 * 一键等距排齐：把分组内的卡片按单列/双列整齐排布，并适度撑开分组高度。
 */
export function alignGroupGrid(canvasObj, groupId) {
  const group = (canvasObj.nodes || []).find((n) => n.id === groupId);
  if (!group || group.type !== "group") throw new Error("找不到该分组画框");
  const children = nodesInGroup(canvasObj, groupId);
  if (!children.length) return { groupId, moved: [], group };

  const pad = 20;
  const gap = 20;
  const columns = children.length > 6 ? 2 : 1;
  const colWidth = Math.floor((group.width - pad * 2 - gap * (columns - 1)) / columns);
  const ordered = [...children].sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const rowHeights = [];
  const moved = [];

  ordered.forEach((node, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const x = snap8(group.x + pad + col * (colWidth + gap));
    let y;
    if (row === 0) y = snap8(group.y + pad + 40);
    else {
      const prevRow = rowHeights[row - 1];
      y = snap8(prevRow.bottom + gap);
    }
    node.x = x;
    node.y = y;
    node.width = colWidth;
    const prevBottom = rowHeights[row] ? rowHeights[row].bottom : 0;
    rowHeights[row] = { bottom: Math.max(prevBottom, y + node.height) };
    moved.push({ id: node.id, x, y, width: node.width });
  });

  const contentBottom = Math.max(...rowHeights.map((r) => r.bottom)) + pad;
  group.height = Math.max(group.height, snap8(contentBottom - group.y));
  return { groupId, moved, group };
}

function portPoint(node, side) {
  switch (side) {
    case "left": return { x: node.x, y: node.y + node.height / 2, dir: { x: -1, y: 0 } };
    case "right": return { x: node.x + node.width, y: node.y + node.height / 2, dir: { x: 1, y: 0 } };
    case "top": return { x: node.x + node.width / 2, y: node.y, dir: { x: 0, y: -1 } };
    default: return { x: node.x + node.width / 2, y: node.y + node.height, dir: { x: 0, y: 1 } };
  }
}

function roundedPath(points, radius = 18) {
  if (points.length < 2) return "";
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    const inLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const outLen = Math.hypot(next.x - cur.x, next.y - cur.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r < 1) {
      d += ` L ${cur.x} ${cur.y}`;
      continue;
    }
    const a = { x: cur.x - ((cur.x - prev.x) / inLen) * r, y: cur.y - ((cur.y - prev.y) / inLen) * r };
    const b = { x: cur.x + ((next.x - cur.x) / outLen) * r, y: cur.y + ((next.y - cur.y) / outLen) * r };
    d += ` L ${a.x} ${a.y} Q ${cur.x} ${cur.y} ${b.x} ${b.y}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function polylineMid(points) {
  const segs = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    segs.push({ a: points[i - 1], b: points[i], len });
    total += len;
  }
  let acc = 0;
  for (const seg of segs) {
    if (acc + seg.len >= total / 2) {
      const t = seg.len === 0 ? 0 : (total / 2 - acc) / seg.len;
      return { x: seg.a.x + (seg.b.x - seg.a.x) * t, y: seg.a.y + (seg.b.y - seg.a.y) * t };
    }
    acc += seg.len;
  }
  return points[0];
}

/**
 * 连线几何。
 * routeMode = "ortho"：圆角直角折线（主干、因果步骤）
 * routeMode = "curve"：低曲率三次贝塞尔（跨区联想、反例、回头修正）
 */
export function computeEdgeGeometry(fromNode, fromSide, toNode, toSide, routeMode = "ortho") {
  const start = portPoint(fromNode, fromSide || "right");
  const end = portPoint(toNode, toSide || "left");
  const horizontalStart = start.dir.x !== 0;
  const horizontalEnd = end.dir.x !== 0;

  if (routeMode === "curve") {
    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    const k = Math.max(48, Math.min(220, dist * 0.42));
    const c1 = { x: start.x + start.dir.x * k, y: start.y + start.dir.y * k };
    const c2 = { x: end.x + end.dir.x * k, y: end.y + end.dir.y * k };
    const path = `M ${start.x} ${start.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}`;
    const t = 0.5;
    const mt = 0.5;
    const labelX = mt ** 3 * start.x + 3 * mt ** 2 * t * c1.x + 3 * mt * t ** 2 * c2.x + t ** 3 * end.x;
    const labelY = mt ** 3 * start.y + 3 * mt ** 2 * t * c1.y + 3 * mt * t ** 2 * c2.y + t ** 3 * end.y;
    return { path, labelX, labelY, start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y }, route: "curve" };
  }

  let points;
  if (horizontalStart && horizontalEnd) {
    const midX = (start.x + end.x) / 2;
    points = [{ x: start.x, y: start.y }, { x: midX, y: start.y }, { x: midX, y: end.y }, { x: end.x, y: end.y }];
  } else if (!horizontalStart && !horizontalEnd) {
    const midY = (start.y + end.y) / 2;
    points = [{ x: start.x, y: start.y }, { x: start.x, y: midY }, { x: end.x, y: midY }, { x: end.x, y: end.y }];
  } else if (horizontalStart) {
    points = [{ x: start.x, y: start.y }, { x: end.x, y: start.y }, { x: end.x, y: end.y }];
  } else {
    points = [{ x: start.x, y: start.y }, { x: start.x, y: end.y }, { x: end.x, y: end.y }];
  }
  const mid = polylineMid(points);
  return {
    path: roundedPath(points, 18),
    labelX: mid.x,
    labelY: mid.y,
    start: { x: start.x, y: start.y },
    end: { x: end.x, y: end.y },
    route: "ortho",
  };
}

/** 依相对位置自动挑出入口边。 */
export function autoSides(fromNode, toNode) {
  const ax = fromNode.x + fromNode.width / 2;
  const ay = fromNode.y + fromNode.height / 2;
  const bx = toNode.x + toNode.width / 2;
  const by = toNode.y + toNode.height / 2;
  if (Math.abs(bx - ax) >= Math.abs(by - ay)) {
    return bx >= ax ? { fromSide: "right", toSide: "left" } : { fromSide: "left", toSide: "right" };
  }
  return by >= ay ? { fromSide: "bottom", toSide: "top" } : { fromSide: "top", toSide: "bottom" };
}

// —— 程序化双布局：横向主干与思维导图 ——

const PLAN_GAP = 64;
const PLAN_MAT_GAP = 40;
const PLAN_UNDERSTANDING_GAP = 120;
const PLAN_PAD = 24;
const PLAN_SHIFT_GAP = 96;
const MIND_H_GAP = 96;
const MIND_V_GAP = 32;

function planTitleOf(value) {
  const clean = String(value ?? "").replace(/\s+/g, " ").trim();
  return clean ? Array.from(clean).slice(0, 120).join("") : "";
}

function planTextOf(item, fallback = "（未命名）") {
  const text = String(item && item.text != null ? item.text : "").trim();
  if (text) return text;
  return planTitleOf(item && item.title) || fallback;
}

function planSizeOf(item, defaultWidth, defaultHeight) {
  const width = Number(item && item.width) > 0 ? Number(item.width) : defaultWidth;
  const height = Number(item && item.height) > 0 ? Number(item.height) : defaultHeight;
  return {
    width: Math.max(120, snap8(width)),
    height: Math.max(80, snap8(height)),
  };
}

function planRectsOverlap(a, b, pad = 0) {
  return !(
    a.x + a.width + pad <= b.x
    || b.x + b.width + pad <= a.x
    || a.y + a.height + pad <= b.y
    || b.y + b.height + pad <= a.y
  );
}

/** 把一组局部坐标整体平移，避开画布上已有的任何节点；返回平移量。 */
function placePlanOffset(localNodes, existing, spec) {
  if (!localNodes.length) return { dx: 0, dy: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of localNodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const bounds = canvasBounds({ nodes: existing });
  let baseX = existing.length ? bounds.x + bounds.width + 200 : 80;
  let baseY = existing.length ? bounds.y : 80;
  if (Number.isFinite(Number(spec && spec.originX))) baseX = Number(spec.originX);
  if (Number.isFinite(Number(spec && spec.originY))) baseY = Number(spec.originY);
  baseX = snap8(baseX);
  baseY = snap8(baseY);
  const collides = (dx, dy) => localNodes.some((node) => existing.some((other) => planRectsOverlap(
    { x: node.x + dx, y: node.y + dy, width: node.width, height: node.height },
    other,
    PLAN_PAD,
  )));
  const dx = snap8(baseX - minX);
  let dy = snap8(baseY - minY);
  let tries = 0;
  while (collides(dx, dy) && tries < 120) {
    dy = snap8(dy + height + PLAN_SHIFT_GAP);
    tries += 1;
  }
  if (collides(dx, dy)) {
    const fallbackY = snap8(baseY - minY);
    const fallbackX = snap8(baseX - minX + width + PLAN_SHIFT_GAP);
    let nextY = fallbackY;
    tries = 0;
    while (collides(fallbackX, nextY) && tries < 120) {
      nextY = snap8(nextY + height + PLAN_SHIFT_GAP);
      tries += 1;
    }
    return { dx: fallbackX, dy: nextY };
  }
  return { dx, dy };
}

function finalizePlanNodes(localNodes, offset) {
  const nodes = [];
  const nodesMeta = {};
  for (const item of localNodes) {
    const node = createTextNode({
      id: item.id,
      x: snap8(item.x + offset.dx),
      y: snap8(item.y + offset.dy),
      width: item.width,
      height: item.height,
      text: item.text,
      color: item.color,
    });
    nodes.push(node);
    const role = migrateRole(item.role).role || "claim";
    const meta = { role, archiveTier: "open" };
    const display = migrateRole(item.role).display;
    if (display) meta.display = display;
    if (item.title) meta.title = item.title;
    nodesMeta[node.id] = meta;
  }
  return { nodes, nodesMeta };
}

/**
 * 横向主干布局：左侧锚定问题卡，向右等距横排主干步骤，材料挂到对应步骤正上方。
 * 主干与材料最底边之下留出个人理解自由区（只返回坐标线，绝不自动生成成品卡）。
 */
export function planSpineLayout(canvasObj, spec = {}) {
  const existing = canvasObj && Array.isArray(canvasObj.nodes) ? canvasObj.nodes : [];
  const opts = spec && typeof spec === "object" ? spec : {};
  const problem = opts.problem && typeof opts.problem === "object" ? opts.problem : null;
  const steps = Array.isArray(opts.steps) ? opts.steps.filter((item) => item && typeof item === "object") : [];
  if (!problem && !steps.length) throw new Error("layoutSpine 至少需要给 problem 或 steps");
  const gap = Number(opts.gap) > 0 ? Math.max(16, snap8(Number(opts.gap))) : PLAN_GAP;
  const usedIds = new Set(existing.map((node) => node.id));
  const localNodes = [];
  const edges = [];
  const reserveId = (rawId, label) => {
    let id = rawId != null ? String(rawId).trim() : "";
    if (id && usedIds.has(id)) throw new Error(`layoutSpine ${label} id 重复：${id}`);
    if (!id) id = newId();
    usedIds.add(id);
    return id;
  };

  let problemNode = null;
  if (problem) {
    const size = planSizeOf(problem, 360, 200);
    problemNode = {
      id: reserveId(problem.id, "问题卡"),
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      text: planTextOf(problem, "待说清的问题"),
      role: "problem",
      color: ACCENT,
      title: planTitleOf(problem.title),
    };
  }

  const stepRects = [];
  let cursorX = problemNode ? problemNode.width + gap : 0;
  for (const step of steps) {
    const size = planSizeOf(step, 360, 200);
    const materials = Array.isArray(step.materials)
      ? step.materials.filter((item) => item && typeof item === "object")
      : [];
    const matSizes = materials.map((item) => planSizeOf(item, 280, 160));
    const colWidth = Math.max(size.width, ...matSizes.map((item) => item.width));
    const id = reserveId(step.id, "步骤卡");
    const role = migrateRole(step.role).role || "claim";
    const stepNode = {
      id,
      x: cursorX,
      y: 0,
      width: size.width,
      height: size.height,
      text: planTextOf(step, "（未命名步骤）"),
      role,
      title: planTitleOf(step.title),
    };
    // 材料自下而上叠在对应步骤正上方，横向收在步骤所在列宽内，不挡主干连线。
    let matBottom = -PLAN_MAT_GAP;
    const matNodes = [];
    materials.forEach((item, index) => {
      const mSize = matSizes[index];
      let matX = snap8(cursorX + (colWidth - mSize.width) / 2);
      if (matX < cursorX) matX = cursorX;
      if (matX + mSize.width > cursorX + colWidth) matX = snap8(cursorX + colWidth - mSize.width);
      const matRawRole = typeof item.role === "string" ? item.role.trim() : "";
      const matNode = {
        id: reserveId(item.id, "材料卡"),
        x: matX,
        y: snap8(matBottom - mSize.height),
        width: mSize.width,
        height: mSize.height,
        text: planTextOf(item, "（未命名材料）"),
        role: matRawRole ? migrateRole(matRawRole).role || "material" : "material",
        title: planTitleOf(item.title),
      };
      matBottom = matNode.y;
      matNodes.push(matNode);
    });
    localNodes.push(...matNodes);
    stepRects.push({ node: stepNode, colX: cursorX, colWidth });
    cursorX += colWidth + gap;
  }

  // 所有步骤共用同一条 y 基线：先按最高材料栈把 y 整体抬到 0 以上，再居中摆放问题卡。
  let minTop = 0;
  for (const item of localNodes) minTop = Math.min(minTop, item.y);
  for (const item of localNodes) item.y = snap8(item.y - minTop);
  const baselineY = snap8(-minTop);
  for (const rect of stepRects) rect.node.y = baselineY;
  localNodes.push(...stepRects.map((rect) => rect.node));

  if (problemNode) {
    const maxStepHeight = Math.max(0, ...stepRects.map((rect) => rect.node.height));
    problemNode.y = snap8(baselineY + (maxStepHeight - problemNode.height) / 2);
    localNodes.push(problemNode);
  }

  // 连线：问题卡 → 第一步 → 第二步 ……；全部 right → left 的直角折线。
  const spineIds = [];
  if (problemNode) spineIds.push(problemNode.id);
  for (const rect of stepRects) spineIds.push(rect.node.id);
  for (let i = 0; i + 1 < spineIds.length; i += 1) {
    edges.push({
      id: newId(),
      fromNode: spineIds[i],
      toNode: spineIds[i + 1],
      fromSide: "right",
      toSide: "left",
      toEnd: "arrow",
    });
  }

  const offset = placePlanOffset(localNodes, existing, opts);
  const finalized = finalizePlanNodes(localNodes, offset);
  const finalEdges = edges.map((edge) => createEdge(edge)).filter(Boolean);
  const edgesMeta = {};
  for (const edge of finalEdges) edgesMeta[edge.id] = { route: "ortho" };
  let maxBottom = -Infinity;
  for (const node of finalized.nodes) maxBottom = Math.max(maxBottom, node.y + node.height);
  const understandingZoneY = snap8((Number.isFinite(maxBottom) ? maxBottom : 0) + PLAN_UNDERSTANDING_GAP);
  return {
    nodes: finalized.nodes,
    edges: finalEdges,
    nodesMeta: finalized.nodesMeta,
    edgesMeta,
    understandingZoneY,
  };
}

/**
 * 思维导图布局：从根节点向右侧逐层展开，自底向上算每棵子树高度，兄弟分支垂直均衡排开。
 * 所有层级的节点坐标落在 8px 栅格且互不重叠。
 */
export function planMindmapLayout(canvasObj, spec = {}) {
  const existing = canvasObj && Array.isArray(canvasObj.nodes) ? canvasObj.nodes : [];
  const opts = spec && typeof spec === "object" ? spec : {};
  const rootSpec = opts.root && typeof opts.root === "object" ? opts.root : null;
  if (!rootSpec) throw new Error("layoutMindmap 缺少 root");
  const branches = Array.isArray(opts.branches) ? opts.branches.filter((item) => item && typeof item === "object") : [];
  const usedIds = new Set(existing.map((node) => node.id));

  const build = (item, depth) => {
    const isRoot = depth === 0;
    const size = planSizeOf(item, isRoot ? 320 : 280, isRoot ? 160 : 120);
    let id = item && item.id != null ? String(item.id).trim() : "";
    if (id && usedIds.has(id)) throw new Error(`layoutMindmap 节点 id 重复：${id}`);
    if (!id) id = newId();
    usedIds.add(id);
    const children = Array.isArray(item && item.children)
      ? item.children.filter((child) => child && typeof child === "object").map((child) => build(child, depth + 1))
      : [];
    const sumH = children.length
      ? children.reduce((sum, child) => sum + child.subtreeH, 0) + MIND_V_GAP * (children.length - 1)
      : 0;
    return {
      id,
      depth,
      width: size.width,
      height: size.height,
      text: planTextOf(item, depth === 0 ? "中心主题" : "（未命名分支）"),
      role: migrateRole(item && item.role).role || "claim",
      title: planTitleOf(item && item.title),
      children,
      subtreeH: Math.max(size.height, sumH),
    };
  };

  const rootTree = build({ ...rootSpec, children: [] }, 0);
  rootTree.children = branches.map((branch) => build(branch, 1));
  const childrenH = rootTree.children.length
    ? rootTree.children.reduce((sum, child) => sum + child.subtreeH, 0) + MIND_V_GAP * (rootTree.children.length - 1)
    : 0;
  rootTree.subtreeH = Math.max(rootTree.height, childrenH);

  const colWidths = [];
  const collectWidths = (node) => {
    colWidths[node.depth] = Math.max(colWidths[node.depth] || 0, node.width);
    for (const child of node.children) collectWidths(child);
  };
  collectWidths(rootTree);
  const colX = [];
  let cursorX = 0;
  for (let depth = 0; depth < colWidths.length; depth += 1) {
    colX[depth] = cursorX;
    cursorX += (colWidths[depth] || 0) + MIND_H_GAP;
  }

  const localNodes = [];
  const edges = [];
  const place = (node, top) => {
    const childBlockH = node.children.length
      ? node.children.reduce((sum, child) => sum + child.subtreeH, 0) + MIND_V_GAP * (node.children.length - 1)
      : 0;
    localNodes.push({
      id: node.id,
      x: snap8(colX[node.depth]),
      y: snap8(top + (node.subtreeH - node.height) / 2),
      width: node.width,
      height: node.height,
      text: node.text,
      role: node.role,
      title: node.title,
    });
    if (!node.children.length) return;
    let cursor = top + (node.subtreeH - childBlockH) / 2;
    for (const child of node.children) {
      place(child, cursor);
      edges.push({
        id: newId(),
        fromNode: node.id,
        toNode: child.id,
        fromSide: "right",
        toSide: "left",
        toEnd: "arrow",
      });
      cursor += child.subtreeH + MIND_V_GAP;
    }
  };
  place(rootTree, 0);

  const offset = placePlanOffset(localNodes, existing, opts);
  const finalized = finalizePlanNodes(localNodes, offset);
  const finalEdges = edges.map((edge) => createEdge(edge)).filter(Boolean);
  const edgesMeta = {};
  for (const edge of finalEdges) edgesMeta[edge.id] = { route: "curve" };
  let maxBottom = -Infinity;
  for (const node of finalized.nodes) maxBottom = Math.max(maxBottom, node.y + node.height);
  const understandingZoneY = snap8((Number.isFinite(maxBottom) ? maxBottom : 0) + PLAN_UNDERSTANDING_GAP);
  return {
    nodes: finalized.nodes,
    edges: finalEdges,
    nodesMeta: finalized.nodesMeta,
    edgesMeta,
    understandingZoneY,
  };
}

/* ============================================================
   T10-3 自动卡高与防叠压：纯坐标计算，不碰 DOM 与磁盘。
   ============================================================ */

const CARD_BODY_FONT = 13.5;
const CARD_BODY_LINE = 23.6;
const CARD_PAD_X = 28;
const CARD_TEXT_GUTTER = 12;
const CARD_CHROME_HEIGHT = 64;
export const CARD_HEIGHT_MIN = 120;
export const CARD_HEIGHT_MAX = 3200;
export const CARD_COLLISION_GAP = 16;
export const GROUP_MAT_PAD = 20;

/** 单个字符的大致排版宽度：中文按整字宽，英文数字按窄半角，空白更窄。 */
function glyphAdvance(ch, fontSize) {
  if (/\s/.test(ch)) return fontSize * 0.34;
  const code = ch.codePointAt(0);
  if (code >= 0x2e80) return fontSize;
  if (/[ilI1.,:;'|!]/.test(ch)) return fontSize * 0.34;
  if (/[A-ZMW@#%&]/.test(ch)) return fontSize * 0.7;
  return fontSize * 0.56;
}

/** 按可用宽度模拟折行，返回一条逻辑行会占几行。 */
export function countWrappedLines(line, usableWidth, fontSize = CARD_BODY_FONT) {
  const text = String(line ?? "").replace(/`/g, "").replace(/\*\*/g, "");
  const limit = Math.max(40, Number(usableWidth) || 200);
  if (!text) return 1;
  let rows = 1;
  let cursor = 0;
  for (const ch of text) {
    const advance = glyphAdvance(ch, fontSize);
    if (cursor > 0 && cursor + advance > limit) {
      rows += 1;
      cursor = advance;
    } else {
      cursor += advance;
    }
  }
  return rows;
}

/**
 * 按卡片宽度与中英混排文本估算安全卡高（8px 向上取整）。
 * 标题行、列表行、空行分别计高，宁可多留一行也不让正文被裁掉。
 */
export function estimateCardHeight(text, width) {
  const rawWidth = Number(width) > 0 ? Number(width) : 360;
  const usable = Math.max(80, rawWidth - CARD_PAD_X - CARD_TEXT_GUTTER);
  const lines = String(text ?? "").split(/\r?\n/);
  let content = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      content += 10;
      continue;
    }
    const heading = /^(#{1,6})\s+/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const fontSize = level <= 1 ? 20 : level === 2 ? 18 : 16.5;
      const rows = countWrappedLines(line.replace(/^#{1,6}\s+/, ""), usable, fontSize);
      content += rows * fontSize * 1.45 + 6;
    } else if (/^([-*+]|\d+\.)\s+/.test(line)) {
      const rows = countWrappedLines(line.replace(/^([-*+]|\d+\.)\s+/, ""), usable - 10, CARD_BODY_FONT);
      content += rows * CARD_BODY_LINE + 4;
    } else {
      const rows = countWrappedLines(line, usable, CARD_BODY_FONT);
      content += rows * CARD_BODY_LINE + 3;
    }
  }
  const needed = CARD_CHROME_HEIGHT + content;
  const snapped = ceil8(needed);
  return Math.min(CARD_HEIGHT_MAX, Math.max(CARD_HEIGHT_MIN, snapped));
}

function rectOfNode(node) {
  if (!node) return null;
  const pos = node.position && typeof node.position === "object" ? node.position : null;
  const x = Number(pos ? pos.x : node.x);
  const y = Number(pos ? pos.y : node.y);
  const width = Number(node.width ?? node.style?.width ?? node.measured?.width);
  const height = Number(node.height ?? node.style?.height ?? node.measured?.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function nodeInsideGroupRect(node, rect) {
  const box = rectOfNode(node);
  if (!box || !rect) return false;
  // 顶角或中心任一落在组内就算组员：长卡刚写进组时底部可能先溢出，也要认回来并撑大餐垫。
  const inside = (px, py) => px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
  return inside(box.x, box.y) || inside(box.x + box.width / 2, box.y + box.height / 2);
}

/** 找出中心点落在某个矩形里的普通卡片（分组框本身不算成员）。 */
export function membersInsideRect(nodes, rect, excludeId) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (!rect) return [];
  return list.filter((node) => node
    && node.id !== excludeId
    && node.type !== "group"
    && node.type !== "frame"
    && nodeInsideGroupRect(node, rect));
}

function parentsOfNode(nodes, node) {
  if (!node) return [];
  return nodes.filter((item) => item
    && item.type === "group"
    && item.id !== node.id
    && nodeInsideGroupRect(node, rectOfNode(item)));
}

function aabbOverlap(a, b) {
  return a.x < b.x + b.width
    && b.x < a.x + a.width
    && a.y < b.y + b.height
    && b.y < a.y + a.height;
}

/**
 * 放置或撑高一张卡之后，做两件收尾：
 * 1. 按 AABB 碰撞把与它相压的下方节点逐层往下推开（锁卡不挪）；
 * 2. 联动撑大所有父分组餐垫，让被推开的卡片仍完整落在餐垫里。
 * 只改内存里的节点坐标与尺寸，返回被推开的节点和被撑大的分组清单。
 */
export function settleCardLayout(canvasObj, meta, anchorId, options = {}) {
  const nodes = canvasObj && Array.isArray(canvasObj.nodes) ? canvasObj.nodes : [];
  const anchor = nodes.find((node) => node && node.id === anchorId);
  const result = { pushed: [], grownGroups: [] };
  if (!anchor || anchor.type === "group") return result;
  const gap = Number.isFinite(Number(options.gap)) && Number(options.gap) >= 0
    ? Number(options.gap)
    : CARD_COLLISION_GAP;
  const nodesMeta = meta && meta.nodesMeta ? meta.nodesMeta : {};
  const parentsByNode = new Map();
  const rememberParents = (node) => {
    if (!parentsByNode.has(node.id)) parentsByNode.set(node.id, parentsOfNode(nodes, node));
  };
  rememberParents(anchor);

  const queue = [anchor];
  let guard = 0;
  while (queue.length && guard < 500) {
    guard += 1;
    const current = queue.shift();
    const cur = rectOfNode(current);
    if (!cur) continue;
    // 纵向多留一道间距：推开后的邻居与当前卡之间保持呼吸缝。
    const padded = { x: cur.x, y: cur.y, width: cur.width, height: cur.height + gap };
    for (const other of nodes) {
      if (!other || other.id === current.id || other.type === "group") continue;
      const entry = nodesMeta[other.id] || {};
      if (entry.locked === true) continue;
      const rect = rectOfNode(other);
      if (!rect) continue;
      if (!aabbOverlap(padded, rect)) continue;
      const nextY = ceil8(cur.y + cur.height + gap);
      if (nextY <= other.y) continue;
      const fromY = other.y;
      rememberParents(other);
      other.y = nextY;
      result.pushed.push({ id: other.id, fromY, toY: nextY });
      queue.push(other);
    }
  }

  const grown = new Map();
  const growForNode = (node, group) => {
    const rect = rectOfNode(node);
    const groupRect = rectOfNode(group);
    if (!rect || !groupRect) return;
    const needWidth = ceil8(rect.x + rect.width + GROUP_MAT_PAD - groupRect.x);
    const needHeight = ceil8(rect.y + rect.height + GROUP_MAT_PAD - groupRect.y);
    let changed = false;
    if (needWidth > groupRect.width) {
      group.width = needWidth;
      changed = true;
    }
    if (needHeight > groupRect.height) {
      group.height = needHeight;
      changed = true;
    }
    if (!changed) return;
    grown.set(group.id, { id: group.id, width: Number(group.width), height: Number(group.height) });
    // 分组处于折叠态时，同步撑大侧车里的折叠前快照，展开后不会缩回去把卡片切掉。
    const groupEntry = nodesMeta[group.id];
    const snapshot = groupEntry && groupEntry.folded === true ? groupEntry.foldedGeometry : null;
    if (snapshot && typeof snapshot === "object") {
      snapshot.width = Math.max(Number(snapshot.width) || 0, Number(group.width) || 0);
      snapshot.height = Math.max(Number(snapshot.height) || 0, Number(group.height) || 0);
    }
  };

  const changedIds = [anchor.id, ...result.pushed.map((item) => item.id)];
  for (const id of changedIds) {
    const node = nodes.find((item) => item && item.id === id);
    if (!node) continue;
    const parents = parentsByNode.get(id) || parentsOfNode(nodes, node);
    for (const group of parents) growForNode(node, group);
  }
  result.grownGroups = [...grown.values()];
  return result;
}
