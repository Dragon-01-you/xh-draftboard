/**
 * T19 画布工具手感：画笔色板与粗细、橡皮局部擦除、缩放步进与隐形热区常量。
 * 只放与界面无关的常量与纯函数，App.jsx / Dock.jsx 与冒烟测试共用同一份口径。
 */

/** 主色沿用界面唯一的暖橙强调色；其余取自色轮同源的 Flexoki 低饱和灰调。 */
export const PEN_ACCENT_COLOR = "#BC5215";

export const PEN_COLORS = Object.freeze([
  Object.freeze({ key: "accent", label: "赤陶橙（主色）", value: PEN_ACCENT_COLOR }),
  Object.freeze({ key: "ink", label: "墨黑", value: "var(--ink)" }),
  Object.freeze({ key: "jade", label: "青绿", value: "#24837B" }),
  Object.freeze({ key: "pine", label: "松绿", value: "#7D9276" }),
  Object.freeze({ key: "navy", label: "藏蓝", value: "#5F7488" }),
  Object.freeze({ key: "indigo", label: "靛紫", value: "#6F6880" }),
  Object.freeze({ key: "camel", label: "驼灰", value: "#A6816F" }),
]);

export const DEFAULT_PEN_COLOR = PEN_ACCENT_COLOR;

export function isPenColor(value) {
  return PEN_COLORS.some((item) => item.value === value);
}

/** 认不出的颜色一律回落到主色，避免老数据把非法色值画到画布上。 */
export function normalizePenColor(value) {
  return isPenColor(value) ? value : DEFAULT_PEN_COLOR;
}

/**
 * 画笔粗细三档：细笔与荧光笔各有真实线宽，最大 24 不超过 normalizeAnnotation 的夹紧上限。
 * 默认「细」保持原有细笔 2px / 荧光笔 14px 的观感。
 */
export const PEN_SIZES = Object.freeze([
  Object.freeze({ key: "s", label: "细", pen: 2, highlighter: 14 }),
  Object.freeze({ key: "m", label: "中", pen: 4, highlighter: 18 }),
  Object.freeze({ key: "l", label: "粗", pen: 6, highlighter: 24 }),
]);

export const DEFAULT_PEN_SIZE = "s";

export function penSizeOf(key) {
  return PEN_SIZES.find((item) => item.key === key) || PEN_SIZES[0];
}

/** 当前工具 + 粗细档 → 实际落盘线宽（荧光笔默认更粗）。 */
export function strokeWidthFor(tool, sizeKey) {
  const size = penSizeOf(sizeKey);
  return tool === "highlighter" ? size.highlighter : size.pen;
}

/** 橡皮接触半径（屏幕像素）：进画布前按 1 / zoom 换算成流坐标。 */
export const ERASER_TOLERANCE_PX = 14;

/** 点到线段最短距离：橡皮局部擦除与命中测试共用。 */
export function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 折线是否被接触点扫到（任一线段距离在容差内即算命中）。 */
export function strokeHitTest(points, pt, tolerance) {
  const list = Array.isArray(points) ? points : [];
  if (!list.length || !pt) return false;
  if (list.length === 1) return Math.hypot(pt.x - list[0][0], pt.y - list[0][1]) <= tolerance;
  for (let i = 0; i < list.length - 1; i += 1) {
    const a = list[i];
    const b = list[i + 1];
    if (pointSegmentDistance(pt.x, pt.y, a[0], a[1], b[0], b[1]) <= tolerance) return true;
  }
  return false;
}

/**
 * 橡皮局部擦除的核心：把一条折线在容差内扫到的线段挖掉，剩余连续段各自成为一段新折线。
 * 返回 { hit, pieces }：hit 表示是否发生过擦除；pieces 为空表示整条擦完，多段表示中间被擦断。
 */
export function splitStrokeByErase(points, pt, tolerance = ERASER_TOLERANCE_PX) {
  const list = Array.isArray(points) ? points : [];
  if (list.length < 2 || !pt) return { hit: false, pieces: list.length ? [list.map((p) => [p[0], p[1]])] : [] };
  const tol = Math.max(0, Number(tolerance) || 0);
  const pieces = [];
  let current = [];
  let hit = false;
  for (let i = 0; i < list.length - 1; i += 1) {
    const a = list[i];
    const b = list[i + 1];
    const touched = pointSegmentDistance(pt.x, pt.y, a[0], a[1], b[0], b[1]) <= tol;
    if (touched) {
      hit = true;
      if (current.length >= 2) pieces.push(current);
      current = [];
    } else {
      if (!current.length) current.push([a[0], a[1]]);
      current.push([b[0], b[1]]);
    }
  }
  if (current.length >= 2) pieces.push(current);
  return { hit, pieces };
}

function roundPoint(point) {
  return [Math.round(Number(point[0]) * 10) / 10, Math.round(Number(point[1]) * 10) / 10];
}

/**
 * 对整组标注做一次橡皮接触：只处理不在文件夹里的笔画；命中线段被挖掉，
 * 剩余一段沿用原 id，断成多段时后续片段用 makeId 发新 id；整条擦完则移除。
 * 容差会叠加半个线宽，粗荧光笔碰到边缘也能擦到。
 */
export function eraseAnnotationsAt(annotations, pt, tolerance = ERASER_TOLERANCE_PX, makeId = null) {
  const list = Array.isArray(annotations) ? annotations : [];
  const nextId = typeof makeId === "function"
    ? makeId
    : (() => {
      let seq = 0;
      return () => `erase-${seq += 1}`;
    })();
  const out = [];
  let changed = false;
  let hitCount = 0;
  let removed = 0;
  let split = 0;
  for (const ann of list) {
    if (!ann || ann.stackId || !Array.isArray(ann.points)) {
      out.push(ann);
      continue;
    }
    const widthPad = Math.max(0, Math.min(12, (Number(ann.width) || 2) / 2));
    const result = splitStrokeByErase(ann.points, pt, Math.max(0, Number(tolerance) || 0) + widthPad);
    if (!result.hit) {
      out.push(ann);
      continue;
    }
    changed = true;
    hitCount += 1;
    if (!result.pieces.length) {
      removed += 1;
      continue;
    }
    if (result.pieces.length > 1) split += 1;
    result.pieces.forEach((piece, index) => {
      const points = piece.map(roundPoint);
      out.push(index === 0 ? { ...ann, points } : { ...ann, id: nextId(), points });
    });
  }
  return { annotations: out, changed, hitCount, removed, split };
}

/** 右下角缩放胶囊的统一步进：放大 ×1.25，缩小 ÷1.25，同一枚常量两头共用。 */
export const ZOOM_STEP = 1.25;
export const ZOOM_MIN = 0.2;
export const ZOOM_MIN_NARROW = 0.12;
export const ZOOM_MAX = 2;

export function zoomBoundsFor(narrow = false) {
  return { min: narrow ? ZOOM_MIN_NARROW : ZOOM_MIN, max: ZOOM_MAX };
}

/** direction > 0 放大，< 0 缩小；结果按百分位取整并夹在上下限之间。 */
export function stepZoom(current, direction, bounds = {}) {
  const raw = Number(current);
  const base = Number.isFinite(raw) && raw > 0 ? raw : 1;
  const min = Number.isFinite(Number(bounds.min)) ? Number(bounds.min) : ZOOM_MIN;
  const max = Number.isFinite(Number(bounds.max)) ? Number(bounds.max) : ZOOM_MAX;
  const factor = Number(direction) < 0 ? 1 / ZOOM_STEP : ZOOM_STEP;
  const next = Math.round(base * factor * 100) / 100;
  return Math.min(max, Math.max(min, next));
}

/**
 * 热区常量：只放大隐形命中范围，不改可见视觉块尺寸。
 * 卡片缩放边角可见 6px、命中 24px；连线端点可见 7px、命中 22px；
 * 连线端点重接圆半径 14px（React Flow reconnectRadius）。
 */
export const RESIZE_HANDLE_VISUAL_PX = 6;
export const RESIZE_HIT_PX = 24;
export const HANDLE_VISUAL_PX = 7;
export const HANDLE_HIT_PX = 22;
export const EDGE_RECONNECT_RADIUS = 14;
export const CONNECTION_SNAP_RADIUS = 24;