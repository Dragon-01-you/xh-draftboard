/**
 * 全站可视化主题与字体配置（Flexoki 亮 / 暗双模）。
 *
 * 默认值写在这里，也同步写在 styles.css 的 :root[data-theme] 里做首屏兜底；
 * 用户以后想改任意颜色 token 或 --font-ui / --font-mono，只要调用
 * saveThemeOverrides({ "--orange": "#DA702C" }) 再 applyThemeConfig(theme)，
 * 玄关、标本库、思考画布、右侧滑入栏、Skill 文件夹与导览页会同时生效。
 *
 * 纯数据与纯函数：不依赖 window，Node 端可以直接导入做校验。
 */

export const THEME_STORAGE_KEY = "cmv-theme-overrides";

const FONTS = Object.freeze({
  "--font-ui": '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif',
  "--font-mono": '"Cascadia Mono", "SFMono-Regular", Consolas, ui-monospace, monospace',
});

const LIGHT_TOKENS = Object.freeze({
  ...FONTS,
  "--stage": "#F2F0E5",
  "--paper": "#FFFCF0",
  "--paper-muted": "#E6E4D9",
  "--overlay": "#FFFCF0",
  "--hairline": "#E6E4D9",
  "--hover": "#DAD8CE",
  "--hairline-soft": "rgba(16, 15, 15, 0.08)",
  "--ink": "#100F0F",
  "--ink-2": "#6F6E69",
  "--ink-3": "#878580",
  "--rule": "#CECDC3",
  "--orange": "#BC5215",
  "--accent": "#BC5215",
  "--vermilion": "#BC5215",
  "--vermilion-ink": "#BC5215",
  "--on-orange": "#FFFCF0",
  "--danger": "#AF3029",
  "--diff-add": "#24837B",
  "--diff-del": "#AF3029",
  "--sheet": "rgba(255, 252, 240, 0.94)",
  "--edge-glow": "rgba(255, 252, 240, 0.55)",
  "--dot": "rgba(94, 88, 78, 0.16)",
  "--grain-opacity": "0.32",
  "--grain-blend": "multiply",
  "--accent-line": "rgba(188, 82, 21, 0.42)",
  "--accent-soft": "rgba(188, 82, 21, 0.45)",
  "--slab": "#100F0F",
  "--slab-edge": "#100F0F",
  "--slab-ink": "#FFFCF0",
  "--slab-dim": "rgba(255, 252, 240, 0.52)",
  "--slab-faint": "rgba(255, 252, 240, 0.32)",
  "--slab-slip": "#1C1B1A",
  "--slab-slip-edge": "rgba(255, 252, 240, 0.14)",
  "--vermilion-face": "#BC5215",
  "--deck-paper": "#FFFCF0",
  "--deck-base": "#F2F0E5",
  "--wing-bg": "#F2F0E5",
  "--wing-bg-sealed": "#E6E4D9",
  "--cursor-bg": "#100F0F",
  "--cursor-ink": "#FFFCF0",
  "--blind-sheet": "rgba(255, 252, 240, 0.42)",
  "--stack-locked": "#BC5215",
  "--stack-badge": "#BC5215",
  "--stack-badge-ink": "#FFFCF0",
});

const DARK_TOKENS = Object.freeze({
  ...FONTS,
  "--stage": "#100F0F",
  "--paper": "#1C1B1A",
  "--paper-muted": "#282726",
  "--overlay": "#1C1B1A",
  "--hairline": "#282726",
  "--hover": "#343331",
  "--hairline-soft": "rgba(206, 205, 195, 0.08)",
  "--ink": "#CECDC3",
  "--ink-2": "#878580",
  "--ink-3": "#6F6E69",
  "--rule": "rgba(206, 205, 195, 0.24)",
  "--orange": "#DA702C",
  "--accent": "#DA702C",
  "--vermilion": "#DA702C",
  "--vermilion-ink": "#DA702C",
  "--on-orange": "#100F0F",
  "--danger": "#D14D41",
  "--diff-add": "#3AA99F",
  "--diff-del": "#D14D41",
  "--sheet": "rgba(28, 27, 26, 0.92)",
  "--edge-glow": "rgba(206, 205, 195, 0.08)",
  "--dot": "rgba(237, 234, 227, 0.064)",
  "--grain-opacity": "0.18",
  "--grain-blend": "soft-light",
  "--accent-line": "rgba(218, 112, 44, 0.42)",
  "--accent-soft": "rgba(218, 112, 44, 0.45)",
  "--slab": "#1C1B1A",
  "--slab-edge": "#282726",
  "--slab-ink": "#CECDC3",
  "--slab-dim": "rgba(206, 205, 195, 0.55)",
  "--slab-faint": "rgba(206, 205, 195, 0.3)",
  "--slab-slip": "#282726",
  "--slab-slip-edge": "rgba(206, 205, 195, 0.14)",
  "--vermilion-face": "#DA702C",
  "--deck-paper": "#1C1B1A",
  "--deck-base": "#100F0F",
  "--wing-bg": "#100F0F",
  "--wing-bg-sealed": "#1C1B1A",
  "--cursor-bg": "#CECDC3",
  "--cursor-ink": "#100F0F",
  "--blind-sheet": "rgba(16, 15, 15, 0.5)",
  "--stack-locked": "#DA702C",
  "--stack-badge": "#DA702C",
  "--stack-badge-ink": "#100F0F",
});

export const DEFAULT_THEME_CONFIG = Object.freeze({
  fonts: FONTS,
  light: LIGHT_TOKENS,
  dark: DARK_TOKENS,
});

/** 外观面板可覆写的 token 白名单：界面只能改这些固定键，绝不拼接任意 CSS。 */
export const APPEARANCE_FIELDS = Object.freeze([
  Object.freeze({ key: "--stage", label: "画布底色", kind: "color", hint: "画布最外层的纸面底色" }),
  Object.freeze({ key: "--paper", label: "卡片纸面", kind: "color", hint: "卡片与右侧栏的底纸" }),
  Object.freeze({ key: "--overlay", label: "浮层纸面", kind: "color", hint: "菜单、浮岛与输入面底色" }),
  Object.freeze({ key: "--ink", label: "正文墨色", kind: "color", hint: "主要文字颜色" }),
  Object.freeze({ key: "--ink-2", label: "次要墨色", kind: "color", hint: "说明文字颜色" }),
  Object.freeze({ key: "--hairline", label: "细线", kind: "color", hint: "分隔线与描边颜色" }),
  Object.freeze({ key: "--accent", label: "强调色", kind: "color", hint: "单点强调色（默认 Flexoki 橙）" }),
  Object.freeze({ key: "--font-ui", label: "界面字体", kind: "font", hint: "CSS font-family 字体栈" }),
  Object.freeze({ key: "--font-mono", label: "等宽字体", kind: "font", hint: "源码与代码的字体栈" }),
]);

const VAR_KEY_RE = /^--[a-z0-9-]+$/i;
const BAD_VALUE_RE = /[;{}<>\n\r]/;
const INJECTION_VALUE_RE = /url\s*\(|expression\s*\(|javascript:|@import/i;
const COLOR_VALUE_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\([^;{}<>]+\)|[a-z]{3,24})$/i;
const MAX_VALUE_LENGTH = 240;
const THEME_NAMES = ["light", "dark"];

/**
 * 纯白判定：全站禁用纯白（三连 / 六连 f 的十六进制、white、rgb 三通道 255）。
 * 覆写值即使语法合法，也会在这里被拒，避免刺眼白块或破坏昼夜对比。
 */
export function isPureWhiteThemeValue(value) {
  const text = String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return false;
  const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    const body = hex[1];
    const six = body.length <= 4
      ? body.slice(0, 3).split("").map((ch) => ch + ch).join("")
      : body.slice(0, 6);
    return six === "ffffff";
  }
  if (text === "white") return true;
  const rgb = text.match(/^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*[0-9.]+%?)?\s*\)$/);
  if (!rgb) return false;
  const white = (raw) => (String(raw).endsWith("%") ? Number.parseFloat(raw) >= 100 : Number.parseFloat(raw) >= 255);
  return white(rgb[1]) && white(rgb[2]) && white(rgb[3]);
}

/**
 * 单条主题覆写校验：供外观面板即时提示与测试共用。
 * 只认 --token 键、短文本值；拒绝注入片段与纯白。
 */
export function validateThemeOverrideValue(key, value, kind = "") {
  if (typeof key !== "string" || !VAR_KEY_RE.test(key)) {
    return { ok: false, value: "", reason: "只能改 -- 开头的主题变量名。" };
  }
  if (typeof value !== "string") {
    return { ok: false, value: "", reason: "主题值必须是文本。" };
  }
  const text = value.trim();
  if (!text) {
    return { ok: false, value: "", reason: "值不能为空；想回到默认请点「恢复默认」。" };
  }
  if (text.length > MAX_VALUE_LENGTH) {
    return { ok: false, value: "", reason: "太长了：主题值请控制在 240 个字符以内。" };
  }
  if (BAD_VALUE_RE.test(text) || INJECTION_VALUE_RE.test(text)) {
    return { ok: false, value: "", reason: "值里不能带分号、花括号、标签或 url() / expression() 等可注入内容。" };
  }
  if (isPureWhiteThemeValue(text)) {
    return { ok: false, value: "", reason: "全站禁用纯白：请换一个暖纸白或浅灰（默认 #FFFCF0 可以直接用）。" };
  }
  const field = APPEARANCE_FIELDS.find((item) => item.key === key);
  const fieldKind = kind || (field && field.kind) || "";
  if (fieldKind === "color" && !COLOR_VALUE_RE.test(text)) {
    return { ok: false, value: "", reason: "颜色只收 #十六进制、rgb()/rgba()/hsl() 或 CSS 颜色名。" };
  }
  return { ok: true, value: text, reason: "" };
}

function storageOf() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage;
  } catch {
    /* 隐私模式禁用 localStorage 时走内存回退 */
  }
  return null;
}

function cleanValue(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > MAX_VALUE_LENGTH) return null;
  if (BAD_VALUE_RE.test(text)) return null;
  if (INJECTION_VALUE_RE.test(text)) return null;
  if (isPureWhiteThemeValue(text)) return null;
  return text;
}

/** 键名只收 CSS 自定义属性（--token）；值只收短字符串，拒绝分号 / 花括号 / 换行。 */
export function sanitizeThemeOverrides(raw, keepNull = false) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (key === "light" || key === "dark") {
      const nested = sanitizeThemeOverrides(value, keepNull);
      if (Object.keys(nested).length) out[key] = nested;
      continue;
    }
    if (!VAR_KEY_RE.test(key)) continue;
    if (value === null) {
      if (keepNull) out[key] = null;
      continue;
    }
    const cleaned = cleanValue(value);
    if (cleaned !== null) out[key] = cleaned;
  }
  return out;
}

function mergeFlat(base, patch) {
  const out = {};
  for (const [key, value] of Object.entries(base || {})) {
    if (typeof value === "string") out[key] = value;
  }
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === "light" || key === "dark") continue;
    if (value === null) delete out[key];
    else if (typeof value === "string") out[key] = value;
  }
  return out;
}

function mergeOverrides(base, patch) {
  const out = mergeFlat(base, patch);
  for (const themeName of THEME_NAMES) {
    const hasBase = base && base[themeName] && typeof base[themeName] === "object";
    const hasPatch = patch && patch[themeName] && typeof patch[themeName] === "object";
    if (!hasBase && !hasPatch) continue;
    const merged = mergeFlat(hasBase ? base[themeName] : {}, hasPatch ? patch[themeName] : {});
    if (Object.keys(merged).length) out[themeName] = merged;
  }
  return out;
}

/** 读取用户覆写；存储损坏或不可用时回空对象，不影响默认 Flexoki 主题。 */
export function readThemeOverrides() {
  const store = storageOf();
  if (!store) return {};
  try {
    const text = store.getItem(THEME_STORAGE_KEY);
    if (!text) return {};
    const parsed = JSON.parse(text);
    return sanitizeThemeOverrides(parsed, false);
  } catch {
    return {};
  }
}

/** 安全合并并持久化覆写；传 null 或空串可删除某个 token，回写合并后的完整覆写表。 */
export function saveThemeOverrides(overrides) {
  const patch = sanitizeThemeOverrides(overrides, true);
  const merged = mergeOverrides(readThemeOverrides(), patch);
  const store = storageOf();
  if (store) {
    try {
      store.setItem(THEME_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      /* 存储写不进时仍把合并结果回给调用方，界面可用返回值即时生效 */
    }
  }
  return merged;
}

/** 清空用户覆写并移除持久化键。 */
export function clearThemeOverrides() {
  const store = storageOf();
  if (store) {
    try {
      store.removeItem(THEME_STORAGE_KEY);
    } catch {
      /* 删不掉也把内存结果当空覆写 */
    }
  }
  return {};
}

/** 计算某套主题在默认值 + 覆写后的完整 token 表（纯函数，Node 可直接断言）。 */
export function themeTokensOf(theme, overrides) {
  const name = theme === "dark" ? "dark" : "light";
  const defaults = DEFAULT_THEME_CONFIG[name];
  const patch = overrides === undefined ? readThemeOverrides() : sanitizeThemeOverrides(overrides, false);
  const flat = mergeFlat(defaults, patch);
  if (patch && patch[name] && typeof patch[name] === "object" && !Array.isArray(patch[name])) {
    for (const [key, value] of Object.entries(patch[name])) {
      if (typeof value === "string") flat[key] = value;
    }
  }
  return flat;
}

let appliedKeys = new Set();

/**
 * 把默认 Flexoki 变量（再加用户覆写）写到根元素内联样式。
 * 每次全量重写当前主题的 token，并清掉上一次留下、这次已不存在的覆盖键，保证可干净重置。
 */
export function applyThemeConfig(theme, overrides) {
  const name = theme === "dark" ? "dark" : "light";
  const tokens = themeTokensOf(name, overrides);
  if (typeof document === "undefined" || !document.documentElement) return tokens;
  const style = document.documentElement.style;
  if (!style || typeof style.setProperty !== "function") return tokens;
  for (const key of appliedKeys) {
    if (!(key in tokens)) {
      if (typeof style.removeProperty === "function") style.removeProperty(key);
    }
  }
  for (const [key, value] of Object.entries(tokens)) {
    style.setProperty(key, value);
  }
  appliedKeys = new Set(Object.keys(tokens));
  return tokens;
}

/* ------------------------------------------------------------------ */
/* T18 外观面板低饱和 Flexoki 预设                                       */
/* ------------------------------------------------------------------ */

/**
 * 外观面板只保留的低饱和 Flexoki 主题预设：
 * 面板不再提供手填十六进制 / CSS 色值的高门槛输入框，用户只从这几组预先校验过的
 * 固定方案里点选；画布对象（普通卡 / 问题卡 / 文件夹）的单卡颜色统一交给底部色轮。
 * 每组预设只覆写 --stage / --paper / --overlay / --accent 四个白名单 token，昼夜各自隔离。
 */
export const APPEARANCE_PRESETS = Object.freeze([
  Object.freeze({
    id: "flexoki",
    label: "Flexoki 纸本",
    note: "默认暖纸 + 单点橙",
    swatches: Object.freeze(["#FFFCF0", "#F2F0E5", "#BC5215", "#100F0F"]),
    overrides: Object.freeze({}),
  }),
  Object.freeze({
    id: "slate",
    label: "雾蓝静纸",
    note: "低饱和灰蓝强调",
    swatches: Object.freeze(["#F5F7F7", "#E9ECEE", "#6C8294", "#14171A"]),
    overrides: Object.freeze({
      light: Object.freeze({ "--stage": "#E9ECEE", "--paper": "#F5F7F7", "--overlay": "#F5F7F7", "--accent": "#6C8294" }),
      dark: Object.freeze({ "--stage": "#14171A", "--paper": "#1D2125", "--overlay": "#1D2125", "--accent": "#8AA2B5" }),
    }),
  }),
  Object.freeze({
    id: "moss",
    label: "苔绿静纸",
    note: "低饱和苔绿强调",
    swatches: Object.freeze(["#F5F6EF", "#EAECE4", "#6E8C85", "#141815"]),
    overrides: Object.freeze({
      light: Object.freeze({ "--stage": "#EAECE4", "--paper": "#F5F6EF", "--overlay": "#F5F6EF", "--accent": "#6E8C85" }),
      dark: Object.freeze({ "--stage": "#141815", "--paper": "#1C211D", "--overlay": "#1C211D", "--accent": "#8FAFA6" }),
    }),
  }),
  Object.freeze({
    id: "sand",
    label: "暖砂静纸",
    note: "低饱和暖砂强调",
    swatches: Object.freeze(["#F9F4EA", "#EFE9DE", "#A6816F", "#1A1714"]),
    overrides: Object.freeze({
      light: Object.freeze({ "--stage": "#EFE9DE", "--paper": "#F9F4EA", "--overlay": "#F9F4EA", "--accent": "#A6816F" }),
      dark: Object.freeze({ "--stage": "#1A1714", "--paper": "#24201C", "--overlay": "#24201C", "--accent": "#C09B85" }),
    }),
  }),
]);

function canonicalOverrides(raw) {
  const clean = sanitizeThemeOverrides(raw, false);
  const sortObj = (obj) => {
    const out = {};
    for (const key of Object.keys(obj).sort()) {
      const value = obj[key];
      if (value && typeof value === "object" && !Array.isArray(value)) out[key] = sortObj(value);
      else if (typeof value === "string") out[key] = value;
    }
    return out;
  };
  return JSON.stringify(sortObj(clean));
}

/** 当前覆写对应哪一组预设：无覆写或完全一致返回预设 id，自定义残留返回空串。 */
export function appearancePresetIdOf(rawOverrides) {
  const target = canonicalOverrides(rawOverrides);
  for (const preset of APPEARANCE_PRESETS) {
    if (canonicalOverrides(preset.overrides) === target) return preset.id;
  }
  return "";
}