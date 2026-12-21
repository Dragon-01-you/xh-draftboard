/**
 * V14 文件夹调色圆球 · 纯计算模块（零 React / 零 DOM 依赖）。
 *
 * 只回答四类问题，方便将来整块抽进独立组件仓库：
 * 1. 18 色双圈纸感色表的几何排布（buildWheelLayout）；
 * 2. 文件夹底纸的淡墨洗 + 纸纤维 CSS 与对比度验证（folderInkWashStyle / verifyAllFolderContrasts）；
 * 3. 悬停磁吸与拖出哑光原子球时的色点位移、液态颈、预览色（computeHoverMagnetTargets / computeAtomDragTargets）；
 * 4. 无外部库的速度拉伸与临界阻尼平滑积分（computeAtomVelocityStretch / stepSpringPoint）。
 *
 * 外盘（204×204 圆盘）在任何计算结果里都保持固定：dx=0 / dy=0 / scale=1。
 */

export const WHEEL_SIZE = 204;
export const WHEEL_CENTER = 102;
export const WHEEL_DISK_RADIUS = 102;
export const OUTER_RING_RADIUS = 72;
export const OUTER_DOT_DIAMETER = 32;
export const INNER_RING_RADIUS = 36;
export const INNER_DOT_DIAMETER = 30;
export const CENTER_NODE_DIAMETER = 36;
export const HOVER_FIELD_RADIUS = 150;
export const ATOM_DIAMETER = 34;
export const ATOM_RADIUS = ATOM_DIAMETER / 2;
export const NECK_BREAK_DISTANCE = 40;
export const PREVIEW_DISTANCE = 23;

export const HOVER_MAX_DISPLACEMENT = 7.5;
export const HOVER_MAX_SCALE = 1.16;
export const HOVER_CENTER_MAX_DISPLACEMENT = 5;
export const HOVER_CENTER_MAX_SCALE = 1.07;
export const HOVER_CENTER_RADIUS = 66;
export const ATOM_MAX_DISPLACEMENT = 8.5;
export const ATOM_MAX_SCALE = 1.16;
export const ATOM_NECK_MIN_WIDTH = 1.8;
export const ATOM_NECK_MAX_WIDTH = 8.8;
export const ATOM_NECK_BEND = 4;
export const ATOM_MAX_STRETCH = 0.2;
export const ATOM_FOLLOW_K = 0.24;

export const FOLDER_CONTRAST_MIN = 4.5;
export const LIGHT_BASE = "#FFFCF0";
export const LIGHT_INK = "#100F0F";
export const DARK_BASE = "#1C1B1A";
export const DARK_INK = "#CECDC3";
export const FOLDER_WASH_LIGHT_PRIMARY = 0.18;
export const FOLDER_WASH_LIGHT_SECONDARY = 0.12;
export const FOLDER_WASH_DARK_PRIMARY = 0.3;
export const FOLDER_WASH_DARK_SECONDARY = 0.16;
export const FOLDER_FIBER_OPACITY = 0.04;

/** 外圈 12 色相：从正上方 0° 起，每 30° 一色。 */
const OUTER_COLORS = Object.freeze([
  { id: "cocoa", label: "可可", hex: "#8E6F61" },
  { id: "camel", label: "驼灰", hex: "#A6816F" },
  { id: "apricot", label: "杏灰", hex: "#B8876C" },
  { id: "bean", label: "豆沙", hex: "#C39A9A" },
  { id: "plum", label: "梅灰", hex: "#A67B7F" },
  { id: "purple", label: "紫灰", hex: "#8A8196" },
  { id: "indigo", label: "靛紫", hex: "#6F6880" },
  { id: "blue", label: "蓝灰", hex: "#7C8794" },
  { id: "stone", label: "石蓝", hex: "#6C8294" },
  { id: "navy", label: "藏蓝", hex: "#5F7488" },
  { id: "teal", label: "青灰", hex: "#6E8C85" },
  { id: "pine", label: "松绿", hex: "#7D9276" },
]);

/** 内圈 6 浅纸 / 中性：与外圈起始错开 30°，每 60° 一色。 */
const INNER_COLORS = Object.freeze([
  { id: "charcoal", label: "炭灰", hex: "#63666A" },
  { id: "lime", label: "石灰", hex: "#8E9196" },
  { id: "warm", label: "暖灰", hex: "#B7B9B4" },
  { id: "papergray", label: "纸灰", hex: "#D9DBD4" },
  { id: "rice", label: "米纸", hex: "#F4F2EC" },
  { id: "lotus", label: "藕灰", hex: "#D7C4B7" },
]);

/**
 * 18 色全表（外 12 + 内 6），顺序即键盘方向键的遍历顺序。
 * T18：统一调色盘把这 18 色作为「低饱和 Flexoki 预设」：
 * 全部为收敛后的纸感中低饱和色，不含纯白与高刺激高亮色；普通卡、问题卡、文件夹与混合选择共用同一张表。
 */
export const WHEEL_COLORS = Object.freeze(
  [
    ...OUTER_COLORS.map((color, index) => ({
      ...color,
      ring: "outer",
      angleDeg: index * 30,
    })),
    ...INNER_COLORS.map((color, index) => ({
      ...color,
      ring: "inner",
      angleDeg: 30 + index * 60,
    })),
  ].map((color) => Object.freeze(color)),
);

export const WHEEL_CENTER_NONE = Object.freeze({
  id: "none",
  label: "无",
  hex: "",
  ring: "center",
  angleDeg: 0,
});

/** T18：统一调色盘的两枚固定文案——低饱和 Flexoki 预设与「恢复预设」护栏。 */
export const WHEEL_PRESET_LABEL = "低饱和 Flexoki 预设";
export const WHEEL_RESET_LABEL = "恢复预设";
export const WHEEL_RESET_HINT = "恢复预设：清空所选对象的颜色，回到默认纸色（一步可撤销）";

/**
 * T18 prefers-reduced-motion 判定结果（纯数据，供 ColorWheel 与测试共用）：
 * - 常规：openClose=animated；悬停磁吸、原子球拖拽、液态颈、墨晕、原子球融回、速度拉伸全部启用；始终无抖动。
 * - 减动效：openClose=instant（色轮不做旋转动效与展开缩放，开合直跳，关闭延迟归零，不渲染融回原子球与墨晕）；
 *   hoverMagnet / atomDrag / liquidNeck / inkWash / atomMelt / velocityStretch 全部关闭；
 *   只保留即时落色、即时预览与键盘焦点 / 方向键导航，不产生位移抖动。
 */
export const WHEEL_FULL_MOTION = Object.freeze({
  reduced: false,
  openClose: "animated",
  hoverMagnet: true,
  atomDrag: true,
  liquidNeck: true,
  inkWash: true,
  atomMelt: true,
  velocityStretch: true,
  shake: false,
});

export const WHEEL_REDUCED_MOTION = Object.freeze({
  reduced: true,
  openClose: "instant",
  hoverMagnet: false,
  atomDrag: false,
  liquidNeck: false,
  inkWash: false,
  atomMelt: false,
  velocityStretch: false,
  shake: false,
});

/** 按系统减动效偏好返回色轮动效档案：true → 直跳无抖动，false → 完整动效。 */
export function wheelMotionProfile(reducedMotion = false) {
  return reducedMotion === true ? WHEEL_REDUCED_MOTION : WHEEL_FULL_MOTION;
}

/** 判断是否 18 色之一（大小写不敏感）。 */
export function isWheelColor(hex) {
  return wheelColorOf(hex) !== null;
}

/** 取 18 色条目；空值或非法值返回 null。 */
export function wheelColorOf(hex) {
  const value = String(hex || "").trim().toLowerCase();
  if (!value) return null;
  return WHEEL_COLORS.find((color) => color.hex.toLowerCase() === value) || null;
}

/** 色名：18 色返回中文名，空串返回「无」，未知返回空串。 */
export function colorLabelOf(hex) {
  const value = String(hex || "").trim();
  if (!value) return "无";
  const found = wheelColorOf(value);
  return found ? found.label : "";
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * 双圈 18 色 + 中心「无」的静态几何。
 * 角度 0° 指向正上方，顺时针增大；坐标为 204×204 盘内左上原点的像素值。
 */
export function buildWheelLayout() {
  const points = WHEEL_COLORS.map((color) => {
    const radius = color.ring === "outer" ? OUTER_RING_RADIUS : INNER_RING_RADIUS;
    const diameter = color.ring === "outer" ? OUTER_DOT_DIAMETER : INNER_DOT_DIAMETER;
    const rad = (color.angleDeg * Math.PI) / 180;
    return {
      id: color.id,
      label: color.label,
      hex: color.hex,
      ring: color.ring,
      angleDeg: color.angleDeg,
      baseX: round2(WHEEL_CENTER + radius * Math.sin(rad)),
      baseY: round2(WHEEL_CENTER - radius * Math.cos(rad)),
      diameter,
    };
  });
  const centerNode = {
    ...WHEEL_CENTER_NONE,
    baseX: WHEEL_CENTER,
    baseY: WHEEL_CENTER,
    diameter: CENTER_NODE_DIAMETER,
  };
  return {
    width: WHEEL_SIZE,
    height: WHEEL_SIZE,
    size: WHEEL_SIZE,
    center: { x: WHEEL_CENTER, y: WHEEL_CENTER },
    diskRadius: WHEEL_DISK_RADIUS,
    outerRadius: OUTER_RING_RADIUS,
    innerRadius: INNER_RING_RADIUS,
    points,
    centerNode,
    nodes: [...points, centerNode],
  };
}

/* ------------------------------------------------------------------ */
/* 色值、对比度与文件夹底纸                                             */
/* ------------------------------------------------------------------ */

/** 解析 #rgb / #rrggbb → [r, g, b]；不合法返回 null。 */
export function hexToRgb(hex) {
  const raw = String(hex || "").trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return [
      parseInt(raw[0] + raw[0], 16),
      parseInt(raw[1] + raw[1], 16),
      parseInt(raw[2] + raw[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ];
  }
  return null;
}

function rgbToHex(rgb) {
  return `#${rgb.map((value) => {
    const clamped = Math.max(0, Math.min(255, Math.round(value)));
    return clamped.toString(16).padStart(2, "0");
  }).join("").toUpperCase()}`;
}

function relativeLuminance(rgb) {
  const channels = rgb.map((value) => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG 2.x 对比度：任意两个十六进制颜色，返回 >= 1 的比值。 */
export function contrastRatio(fgHex, bgHex) {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  if (!fg || !bg) return 1;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function mixRgb(base, top, alpha) {
  return base.map((value, index) => value * (1 - alpha) + top[index] * alpha);
}

function softLightChannel(backdrop, source) {
  const cb = backdrop / 255;
  const cs = source / 255;
  if (cs <= 0.5) return (cb - (1 - 2 * cs) * cb * (1 - cb)) * 255;
  const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
  return (cb + (2 * cs - 1) * (d - cb)) * 255;
}

function softLightOver(base, source, alpha) {
  return base.map((value, index) => value * (1 - alpha) + softLightChannel(value, source[index]) * alpha);
}

function washAlphas(theme, scale = 1) {
  return theme === "dark"
    ? { primary: FOLDER_WASH_DARK_PRIMARY * scale, secondary: FOLDER_WASH_DARK_SECONDARY * scale, mode: "soft-light" }
    : { primary: FOLDER_WASH_LIGHT_PRIMARY * scale, secondary: FOLDER_WASH_LIGHT_SECONDARY * scale, mode: "normal" };
}

/** 最坏底色：按两层色洗同时叠满（左上主洗 + 右下副洗）的保守合成。 */
function worstPaperRgb(rgb, theme, scale = 1) {
  const alphas = washAlphas(theme, scale);
  if (theme === "dark") {
    const base = hexToRgb(DARK_BASE);
    return softLightOver(softLightOver(base, rgb, alphas.primary), rgb, alphas.secondary);
  }
  const base = hexToRgb(LIGHT_BASE);
  return mixRgb(mixRgb(base, rgb, alphas.primary), rgb, alphas.secondary);
}

/** 暗色底纸在最大色洗强度下的实际合成色（十六进制）。 */
export function darkPaperTint(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return DARK_BASE;
  return rgbToHex(worstPaperRgb(rgb, "dark", 1));
}

function resolveFolderInk(hex, theme) {
  const rgb = hexToRgb(hex);
  const isDark = theme === "dark";
  const ink = isDark ? DARK_INK : LIGHT_INK;
  if (!rgb) {
    return { ink, scale: 1, ratio: contrastRatio(ink, isDark ? DARK_BASE : LIGHT_BASE), worstBg: isDark ? DARK_BASE : LIGHT_BASE };
  }
  let scale = 1;
  let worst = rgbToHex(worstPaperRgb(rgb, isDark ? "dark" : "light", scale));
  let ratio = contrastRatio(ink, worst);
  // 不达标时收敛色洗强度（每档 5%），保证全部 18 色标题对比度 >= 4.5:1。
  while (ratio < FOLDER_CONTRAST_MIN && scale > 0.2) {
    scale = Math.max(0.2, Math.round((scale - 0.05) * 100) / 100);
    worst = rgbToHex(worstPaperRgb(rgb, isDark ? "dark" : "light", scale));
    ratio = contrastRatio(ink, worst);
  }
  if (ratio < FOLDER_CONTRAST_MIN) {
    // 极端兜底：在安全墨色里挑对比度更高的一枚，而不是放任标题看不清。
    const candidates = isDark ? [DARK_INK, "#F2F0E5", "#100F0F"] : [LIGHT_INK, "#FFFCF0"];
    let safeInk = ink;
    let best = ratio;
    for (const candidate of candidates) {
      const next = contrastRatio(candidate, worst);
      if (next > best) {
        best = next;
        safeInk = candidate;
      }
    }
    return { ink: safeInk, scale, ratio: best, worstBg: worst };
  }
  return { ink, scale, ratio, worstBg: worst };
}

const FIBER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><filter id="fiber"><feTurbulence type="fractalNoise" baseFrequency="0.86" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="120" height="120" filter="url(#fiber)" opacity="${FOLDER_FIBER_OPACITY}"/></svg>`;

const FIBER_URL = `url("data:image/svg+xml,${encodeURIComponent(FIBER_SVG)}")`;

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.round(alpha * 1000) / 1000})`;
}

/**
 * 文件夹底纸样式：只染底纸，不碰成员卡、缩略图、箭头图标与全局令牌。
 * 亮色 = Flexoki 浅纸基色 + 左上 58% 径向色洗 + 右下径向色洗 + 4% 纸纤维；
 * 暗色 = 叠在 #1C1B1A 上，soft-light 色洗 <= .30。返回可直接传给 React style 的对象。
 */
export function folderInkWashStyle(hex, theme = "light") {
  const isDark = theme === "dark";
  const base = isDark ? DARK_BASE : LIGHT_BASE;
  const resolvedTheme = isDark ? "dark" : "light";
  const rgb = hexToRgb(hex);
  if (!rgb) {
    const ink = resolveFolderInk("", resolvedTheme).ink;
    return {
      backgroundColor: base,
      backgroundImage: "none",
      backgroundBlendMode: "normal",
      backgroundSize: "auto",
      color: ink,
      "--folder-ink": ink,
    };
  }
  const resolved = resolveFolderInk(hex, resolvedTheme);
  const alphas = washAlphas(resolvedTheme, resolved.scale);
  const primary = rgba(rgb, alphas.primary);
  const secondary = rgba(rgb, alphas.secondary);
  const clear = rgba(rgb, 0);
  const backgroundImage = [
    `radial-gradient(ellipse 58% 58% at 12% 8%, ${primary} 0%, ${clear} 72%)`,
    `radial-gradient(ellipse 46% 46% at 92% 96%, ${secondary} 0%, ${clear} 74%)`,
    FIBER_URL,
  ].join(", ");
  return {
    backgroundColor: base,
    backgroundImage,
    backgroundBlendMode: isDark ? "soft-light, soft-light, normal" : "normal, normal, multiply",
    backgroundSize: "auto, auto, 120px 120px",
    color: resolved.ink,
    "--folder-ink": resolved.ink,
  };
}

function summarizeTheme(theme) {
  const results = WHEEL_COLORS.map((color) => {
    const resolved = resolveFolderInk(color.hex, theme);
    return {
      id: color.id,
      label: color.label,
      hex: color.hex,
      ink: resolved.ink,
      ratio: resolved.ratio,
      washScale: resolved.scale,
      worstBg: resolved.worstBg,
      pass: resolved.ratio >= FOLDER_CONTRAST_MIN,
    };
  });
  let worst = results[0];
  let best = results[0];
  for (const item of results) {
    if (item.ratio < worst.ratio) worst = item;
    if (item.ratio > best.ratio) best = item;
  }
  return {
    min: worst.ratio,
    max: best.ratio,
    worst,
    best,
    results,
    pass: results.every((item) => item.pass),
  };
}

/**
 * 亮 / 暗两套主题下，18 色最坏底色的文件夹标题对比度全量验证。
 * 阈值 4.5:1；任何一色不达标时该主题 pass=false。
 */
export function verifyAllFolderContrasts() {
  const light = summarizeTheme("light");
  const dark = summarizeTheme("dark");
  return {
    threshold: FOLDER_CONTRAST_MIN,
    light,
    dark,
    allPass: light.pass && dark.pass,
  };
}

/* ------------------------------------------------------------------ */
/* 悬停磁吸                                                             */
/* ------------------------------------------------------------------ */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

const FIXED_DISK = Object.freeze({ dx: 0, dy: 0, scale: 1 });
const HOVER_PULL_RADIUS = 78;
const ZERO_POINT = Object.freeze({ dx: 0, dy: 0, scale: 1 });

function pointDistance(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

function emptyHoverResult(points) {
  return {
    active: false,
    disk: { ...FIXED_DISK },
    points: points.map((point) => ({
      id: point.id,
      dx: 0,
      dy: 0,
      scale: 1,
      x: point.baseX,
      y: point.baseY,
    })),
    center: { dx: 0, dy: 0, scale: 1, x: WHEEL_CENTER, y: WHEEL_CENTER },
    hoverId: "",
    hoverLabel: "",
    atom: null,
    previewHex: null,
    previewActive: false,
    writes: false,
  };
}

/**
 * 悬停磁吸：指针进入 150px 吸引场后，内部色点被拉向指针并轻放大，中心「无」66px 内轻吸。
 * 外盘固定不动；悬停不生球（atom=null）、不预览（previewHex=null）、不写盘（writes=false）。
 */
export function computeHoverMagnetTargets(layout, pointer, options = {}) {
  const safeLayout = layout && Array.isArray(layout.points) ? layout : buildWheelLayout();
  const points = safeLayout.points;
  const diskRadius = Number.isFinite(Number(options.diskRadius)) ? Number(options.diskRadius) : WHEEL_DISK_RADIUS;
  const fieldRadius = Math.max(HOVER_FIELD_RADIUS, diskRadius + 48);
  const px = pointer && Number.isFinite(Number(pointer.x)) ? Number(pointer.x) : NaN;
  const py = pointer && Number.isFinite(Number(pointer.y)) ? Number(pointer.y) : NaN;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return emptyHoverResult(points);

  const fromCenter = pointDistance(px, py, WHEEL_CENTER, WHEEL_CENTER);
  if (fromCenter > fieldRadius) return emptyHoverResult(points);

  // 盘内满场；从盘缘到 150px 吸引场边界平滑衰减到 0。
  const fieldFade = fromCenter <= diskRadius
    ? 1
    : smoothstep(1 - (fromCenter - diskRadius) / Math.max(1, fieldRadius - diskRadius));

  const mapped = points.map((point) => {
    const distance = pointDistance(px, py, point.baseX, point.baseY);
    const pullT = clamp(1 - distance / HOVER_PULL_RADIUS, 0, 1);
    const eased = smoothstep(pullT);
    const drift = HOVER_MAX_DISPLACEMENT * eased * fieldFade;
    const ux = distance > 0.0001 ? (px - point.baseX) / distance : 0;
    const uy = distance > 0.0001 ? (py - point.baseY) / distance : 0;
    const dx = ux * drift;
    const dy = uy * drift;
    const scale = 1 + (HOVER_MAX_SCALE - 1) * eased * fieldFade;
    return {
      id: point.id,
      dx: clamp(dx, -HOVER_MAX_DISPLACEMENT, HOVER_MAX_DISPLACEMENT),
      dy: clamp(dy, -HOVER_MAX_DISPLACEMENT, HOVER_MAX_DISPLACEMENT),
      scale: clamp(scale, 1, HOVER_MAX_SCALE),
      x: point.baseX + dx,
      y: point.baseY + dy,
    };
  });

  const centerDist = fromCenter;
  const centerT = clamp(1 - centerDist / HOVER_CENTER_RADIUS, 0, 1);
  const centerEased = smoothstep(centerT) * fieldFade;
  const centerDrift = HOVER_CENTER_MAX_DISPLACEMENT * centerEased;
  const centerUx = centerDist > 0.0001 ? (px - WHEEL_CENTER) / centerDist : 0;
  const centerUy = centerDist > 0.0001 ? (py - WHEEL_CENTER) / centerDist : 0;
  const center = {
    dx: clamp(centerUx * centerDrift, -HOVER_CENTER_MAX_DISPLACEMENT, HOVER_CENTER_MAX_DISPLACEMENT),
    dy: clamp(centerUy * centerDrift, -HOVER_CENTER_MAX_DISPLACEMENT, HOVER_CENTER_MAX_DISPLACEMENT),
    scale: clamp(1 + (HOVER_CENTER_MAX_SCALE - 1) * centerEased, 1, HOVER_CENTER_MAX_SCALE),
    x: WHEEL_CENTER + centerUx * centerDrift,
    y: WHEEL_CENTER + centerUy * centerDrift,
  };

  // 悬停名称标签：指针贴近某个色点（含中心「无」）时给出它的名字。
  let hoverId = "";
  let hoverLabel = "";
  let nearestPoint = null;
  for (const point of points) {
    const distance = pointDistance(px, py, point.baseX, point.baseY);
    if (!nearestPoint || distance < nearestPoint.distance) nearestPoint = { ...point, distance };
  }
  if (nearestPoint && nearestPoint.distance <= nearestPoint.diameter / 2 + 8) {
    hoverId = nearestPoint.id;
    hoverLabel = nearestPoint.label;
  } else if (centerDist <= CENTER_NODE_DIAMETER / 2 + 6) {
    hoverId = "none";
    hoverLabel = "无";
  }

  return {
    active: true,
    disk: { ...FIXED_DISK },
    points: mapped,
    center,
    hoverId,
    hoverLabel,
    atom: null,
    previewHex: null,
    previewActive: false,
    writes: false,
  };
}

/* ------------------------------------------------------------------ */
/* 原子球拖拽：色点吸附 / 液态颈 / 预览                                 */
/* ------------------------------------------------------------------ */

const ATOM_PULL_RADIUS = 46;
const ATOM_NEIGHBOR_PUSH_PEAK = 62;
const ATOM_NEIGHBOR_PUSH_SPAN = 42;
const ATOM_NEIGHBOR_PUSH_MIN = 38;
const ATOM_NEIGHBOR_PUSH_MAX = 104;
const ATOM_NEIGHBOR_PUSH_FORCE = 3;

/**
 * 拖动 34px 哑光原子球时：
 * - 外盘固定；
 * - 近处色点被吸向球（<= 8.5px、scale <= 1.16），邻近色点（38–104px）被轻推挤开；
 * - 球距最近色点 < 40px 出液态颈（strokeWidth 8.8 → 1.8，随拉开收细；中点沿法线弯 4px，终点跟随色点被吸后的位置），>= 40px 断开；
 * - 球进入任意色点（含中心「无」）23px 内返回 previewHex，否则回落到已提交色（不沿途乱染）。
 */
export function computeAtomDragTargets(layout, atomPos, options = {}) {
  const safeLayout = layout && Array.isArray(layout.points) ? layout : buildWheelLayout();
  const points = safeLayout.points;
  const ax = atomPos && Number.isFinite(Number(atomPos.x)) ? Number(atomPos.x) : WHEEL_CENTER;
  const ay = atomPos && Number.isFinite(Number(atomPos.y)) ? Number(atomPos.y) : WHEEL_CENTER;
  const committedHex = typeof options.committedHex === "string" ? options.committedHex : null;

  let nearest = null;
  const mapped = points.map((point) => {
    const distance = pointDistance(ax, ay, point.baseX, point.baseY);
    if (!nearest || distance < nearest.distance) {
      nearest = { id: point.id, label: point.label, hex: point.hex, distance, diameter: point.diameter };
    }
    const ux = distance > 0.0001 ? (ax - point.baseX) / distance : 0;
    const uy = distance > 0.0001 ? (ay - point.baseY) / distance : 0;
    // 近距强吸：距离 0 → 8.5px；23px → 约 5.1px；44px 外衰减到 0。
    const pullT = clamp(1 - distance / ATOM_PULL_RADIUS, 0, 1);
    const pullEase = Math.pow(pullT, 0.72);
    const pull = ATOM_MAX_DISPLACEMENT * pullEase;
    // 邻近推挤：38–104px 的色点被轻轻推开，峰值在 62px 处，最大 3px。
    let push = 0;
    if (distance > ATOM_NEIGHBOR_PUSH_MIN && distance < ATOM_NEIGHBOR_PUSH_MAX) {
      const bell = smoothstep(1 - Math.abs(distance - ATOM_NEIGHBOR_PUSH_PEAK) / ATOM_NEIGHBOR_PUSH_SPAN);
      push = ATOM_NEIGHBOR_PUSH_FORCE * bell;
    }
    const net = clamp(pull - push, -ATOM_MAX_DISPLACEMENT, ATOM_MAX_DISPLACEMENT);
    const dx = ux * net;
    const dy = uy * net;
    return {
      id: point.id,
      dx,
      dy,
      scale: clamp(1 + (ATOM_MAX_SCALE - 1) * pullEase, 1, ATOM_MAX_SCALE),
      x: point.baseX + dx,
      y: point.baseY + dy,
    };
  });

  // 预览命中判定：18 色点与中心「无」都算落色目标，只看 23px 命中圈，不沿路染色。
  let hit = null;
  for (const [index, point] of points.entries()) {
    const distance = pointDistance(ax, ay, point.baseX, point.baseY);
    if (distance <= PREVIEW_DISTANCE && (!hit || distance < hit.distance)) {
      hit = { id: point.id, label: point.label, hex: point.hex, distance, index };
    }
  }
  const centerDistance = pointDistance(ax, ay, WHEEL_CENTER, WHEEL_CENTER);
  if (centerDistance <= PREVIEW_DISTANCE && (!hit || centerDistance < hit.distance)) {
    hit = { id: "none", label: "无", hex: "", distance: centerDistance, index: -1 };
  }
  const previewActive = Boolean(hit);
  const previewHex = previewActive ? hit.hex : committedHex;

  // 液态颈：只连最近的色点，端点跟随色点被吸后的实际位置。
  let neck = null;
  if (nearest && nearest.distance < NECK_BREAK_DISTANCE) {
    const displaced = mapped.find((item) => item.id === nearest.id);
    const target = { x: displaced.x, y: displaced.y };
    const dx = target.x - ax;
    const dy = target.y - ay;
    const length = Math.hypot(dx, dy);
    const ux = length > 0.0001 ? dx / length : 0;
    const uy = length > 0.0001 ? dy / length : 1;
    const nx = -uy;
    const ny = ux;
    const startInset = Math.min(ATOM_RADIUS - 2, length * 0.35);
    const endInset = Math.min(nearest.diameter / 2 - 2, length * 0.35);
    const start = { x: ax + ux * startInset, y: ay + uy * startInset };
    const end = { x: target.x - ux * endInset, y: target.y - uy * endInset };
    const mid = {
      x: (start.x + end.x) / 2 + nx * ATOM_NECK_BEND,
      y: (start.y + end.y) / 2 + ny * ATOM_NECK_BEND,
    };
    const closeRatio = clamp(1 - nearest.distance / NECK_BREAK_DISTANCE, 0, 1);
    const strokeWidth = ATOM_NECK_MIN_WIDTH + (ATOM_NECK_MAX_WIDTH - ATOM_NECK_MIN_WIDTH) * closeRatio;
    neck = {
      d: `M ${round2(start.x)} ${round2(start.y)} Q ${round2(mid.x)} ${round2(mid.y)} ${round2(end.x)} ${round2(end.y)}`,
      strokeWidth: Math.round(strokeWidth * 100) / 100,
      bend: ATOM_NECK_BEND,
      from: { x: round2(start.x), y: round2(start.y) },
      to: { x: round2(end.x), y: round2(end.y) },
      mid: { x: round2(mid.x), y: round2(mid.y) },
      origin: { x: ax, y: ay },
      target,
      pointId: nearest.id,
      hex: nearest.hex,
    };
  }

  return {
    disk: { ...FIXED_DISK },
    points: mapped,
    center: { dx: 0, dy: 0, scale: 1, x: WHEEL_CENTER, y: WHEEL_CENTER },
    nearest: nearest
      ? {
        id: nearest.id,
        label: nearest.label,
        hex: nearest.hex,
        distance: nearest.distance,
        x: mapped.find((item) => item.id === nearest.id).x,
        y: mapped.find((item) => item.id === nearest.id).y,
      }
      : null,
    neck,
    previewActive,
    previewId: previewActive ? hit.id : null,
    previewHex,
    atom: { x: ax, y: ay, radius: ATOM_RADIUS },
    writes: false,
  };
}

/* ------------------------------------------------------------------ */
/* 速度拉伸与临界阻尼                                                   */
/* ------------------------------------------------------------------ */

export const ATOM_STRETCH_FULL_SPEED = 1600;

/** 快速移动时沿速度方向轻微拉伸：最大 20%，横向略收，去塑料感。 */
export function computeAtomVelocityStretch(vx, vy) {
  const speed = Math.hypot(Number(vx) || 0, Number(vy) || 0);
  const t = clamp(speed / ATOM_STRETCH_FULL_SPEED, 0, 1);
  const eased = smoothstep(t);
  const stretch = ATOM_MAX_STRETCH * eased;
  return {
    speed,
    stretch,
    scaleX: 1 + stretch,
    scaleY: 1 - stretch * 0.45,
    angleDeg: speed > 0.0001 ? (Math.atan2(Number(vy) || 0, Number(vx) || 0) * 180) / Math.PI : 0,
  };
}

/** 原子球 rAF 一阶跟随：每 16.67ms 帧向指针靠拢 k=0.24；按真实帧间隔换算，不随刷新率漂移。 */
export function stepAtomFollow(current, target, dtMs, k = ATOM_FOLLOW_K) {
  const cx = Number(current && current.x) || 0;
  const cy = Number(current && current.y) || 0;
  const tx = Number(target && target.x);
  const ty = Number(target && target.y);
  const goalX = Number.isFinite(tx) ? tx : cx;
  const goalY = Number.isFinite(ty) ? ty : cy;
  const dt = Number(dtMs);
  if (!Number.isFinite(dt) || dt <= 0) return { x: cx, y: cy };
  const safeK = clamp(Number.isFinite(Number(k)) ? Number(k) : ATOM_FOLLOW_K, 0, 1);
  const alpha = 1 - Math.pow(1 - safeK, dt / (1000 / 60));
  return {
    x: cx + (goalX - cx) * alpha,
    y: cy + (goalY - cy) * alpha,
  };
}

/**
 * 零外部库的临界阻尼平滑积分（解析解，无过冲、无瞬跳）。
 * 每轴 x(t) = target + (d + (v0 + ω d) t) e^(-ω t)，d = x0 - target。
 */
export function stepSpringPoint(state, target, dtMs, options = {}) {
  const sx = Number(state && state.x);
  const sy = Number(state && state.y);
  const svx = Number(state && state.vx);
  const svy = Number(state && state.vy);
  const x0 = Number.isFinite(sx) ? sx : 0;
  const y0 = Number.isFinite(sy) ? sy : 0;
  const vx0 = Number.isFinite(svx) ? svx : 0;
  const vy0 = Number.isFinite(svy) ? svy : 0;
  const txRaw = Number(target && target.x);
  const tyRaw = Number(target && target.y);
  const tx = Number.isFinite(txRaw) ? txRaw : x0;
  const ty = Number.isFinite(tyRaw) ? tyRaw : y0;

  if (options && options.reducedMotion === true) {
    return { x: tx, y: ty, vx: 0, vy: 0 };
  }
  const dt = Number(dtMs);
  if (!Number.isFinite(dt) || dt <= 0) {
    return { x: x0, y: y0, vx: vx0, vy: vy0 };
  }
  const omegaRaw = Number(options && options.omega);
  const omega = Number.isFinite(omegaRaw) && omegaRaw > 0 ? omegaRaw : 22;
  const t = Math.min(dt, 1000) / 1000;
  const decay = Math.exp(-omega * t);

  const stepAxis = (pos, vel, goal) => {
    const d = pos - goal;
    const next = goal + (d + (vel + omega * d) * t) * decay;
    let nextVel = (vel - omega * (vel + omega * d) * t) * decay;
    // 临界阻尼配合初速度时可能只穿一次目标：直接收口，保证任何输入都不过冲。
    if (d !== 0 && Math.sign(next - goal) !== Math.sign(d)) {
      return { pos: goal, vel: 0 };
    }
    if (!Number.isFinite(next) || !Number.isFinite(nextVel)) {
      return { pos: goal, vel: 0 };
    }
    if (Math.abs(next - goal) < 1e-4 && Math.abs(nextVel) < 1e-4) {
      nextVel = 0;
    }
    return { pos: next, vel: nextVel };
  };

  const xAxis = stepAxis(x0, vx0, tx);
  const yAxis = stepAxis(y0, vy0, ty);
  return { x: xAxis.pos, y: yAxis.pos, vx: xAxis.vel, vy: yAxis.vel };
}