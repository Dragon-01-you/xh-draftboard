/**
 * 「待补真图」占位卡三行必填字段的纯规则（零依赖，服务端与前端共用）。
 * 字段只落在 .canvas.meta.json 的 nodesMeta[id].placeholderFields，绝不写进 .canvas 官方键。
 */

export const MEDIA_PLACEHOLDER_TITLE = "待补真图";
export const MEDIA_PLACEHOLDER_BOX = Object.freeze({ width: 360, height: 300 });
export const PLACEHOLDER_FIELD_MAX = 120;

/**
 * 三行必填字段：key 落盘，label 只在界面展示；数组顺序就是卡片从上到下的阅读顺序。
 */
export const PLACEHOLDER_FIELD_DEFS = Object.freeze([
  Object.freeze({ key: "shoot", label: "拍什么", hint: "要补拍或补找的画面主体" }),
  Object.freeze({ key: "circle", label: "圈哪", hint: "图里要用框或圈标出的重点" }),
  Object.freeze({ key: "cut", label: "省掉哪句废话", hint: "图上不要出现的那句文案" }),
]);

export const PLACEHOLDER_FIELD_KEYS = Object.freeze(PLACEHOLDER_FIELD_DEFS.map((item) => item.key));

/** 单行压缩：把连续空白压成一个空格、去首尾空白，并按字符数截断。 */
export function tidyPlaceholderLine(value, max = PLACEHOLDER_FIELD_MAX) {
  const clean = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : clean;
}

/**
 * 占位卡三字段归一：三项都要有非空文字才算完整，缺任何一项返回 null。
 * 返回新对象 { shoot, circle, cut }，顺序固定，不携带多余键。
 */
export function normalizePlaceholderFields(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const key of PLACEHOLDER_FIELD_KEYS) {
    const text = tidyPlaceholderLine(raw[key]);
    if (!text) return null;
    out[key] = text;
  }
  return out;
}

/** 三字段是否全部填齐（表单校验与落盘前检查共用）。 */
export function hasCompletePlaceholderFields(raw) {
  return Boolean(normalizePlaceholderFields(raw));
}