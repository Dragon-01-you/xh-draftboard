/**
 * 蓝图（原理蓝图）数据与消毒层。
 * 只做纯字符串处理：浏览器渲染前与 Node 测试共用，不碰 DOM、不读磁盘。
 * 白名单口径：只留真正画线、填色、排字的矢量标签；脚本、外框与事件属性一律剥除。
 */

/** 允许保留的 SVG（可缩放矢量图形）标签。 */
export const BLUEPRINT_TAGS = Object.freeze([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "defs", "linearGradient", "radialGradient", "stop", "marker",
  "clipPath", "title",
]);

/** 允许保留的属性：几何、画笔、字体与内部引用。 */
export const BLUEPRINT_ATTRS = Object.freeze([
  "id", "class", "role", "aria-label", "aria-hidden", "focusable",
  "xmlns", "xmlns:xlink", "xml:space", "href", "xlink:href",
  "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
  "width", "height", "d", "points", "viewBox", "preserveAspectRatio",
  "fill", "fill-opacity", "fill-rule", "clip-rule",
  "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "stroke-miterlimit",
  "vector-effect", "paint-order",
  "opacity", "transform", "transform-origin", "color",
  "font-family", "font-size", "font-weight", "font-style", "font-variant",
  "letter-spacing", "word-spacing", "text-anchor", "dominant-baseline",
  "alignment-baseline", "baseline-shift", "text-decoration",
  "dx", "dy", "rotate", "textLength", "lengthAdjust", "pathLength",
  "offset", "stop-color", "stop-opacity",
  "gradientUnits", "gradientTransform", "spreadMethod", "fx", "fy",
  "markerWidth", "markerHeight", "refX", "refY", "orient", "markerUnits",
  "clipPathUnits",
]);

const TAG_SET = new Set(BLUEPRINT_TAGS.map((tag) => tag.toLowerCase()));
const ATTR_SET = new Set(BLUEPRINT_ATTRS.map((name) => name.toLowerCase()));
const LINK_ATTRS = new Set(["href", "xlink:href"]);

/** 写死的白色系填充：暗夜模式下会变成刺眼白块，需要收成纸色变量。 */
const WHITE_FILL_RE = /^(?:#(?:fff|ffffff)|white|rgba?\(\s*255\s*,\s*255\s*,\s*255(?:\s*,\s*1(?:\.0+)?)?\s*\))$/i;

function isWhiteFill(value) {
  return WHITE_FILL_RE.test(String(value || "").trim());
}

const TAG_RE = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:_-]*)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)\s*>/g;
const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** 从正文里取出第一段 <svg>…</svg>；没有就返回空串。 */
export function extractBlueprintSvg(text) {
  const match = String(text || "").match(/<svg[\s>][\s\S]*?<\/svg>/i);
  return match ? match[0] : "";
}

/** 统一判定：无框媒体形态（display: "frameless-media"，兼容旧 role: "frameless-media"），且正文真的带 <svg。 */
export function isBlueprintNode(node, metaEntry) {
  if (!node || node.type !== "text") return false;
  if (!metaEntry) return false;
  if (metaEntry.display !== "frameless-media" && metaEntry.role !== "frameless-media") return false;
  return /<svg[\s>]/i.test(String(node.text || ""));
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 危险取值：脚本协议、HTML 数据地址，以及会外连的 url()。 */
function unsafeAttrValue(value) {
  const clean = String(value || "").replace(/[\u0000-\u001F\u007F]/g, "");
  const lower = clean.toLowerCase();
  if (lower.includes("javascript:")) return true;
  if (lower.includes("data:text/html")) return true;
  if (lower.includes("data:image/svg")) return true;
  if (/url\(\s*['"]?(?!#)/i.test(clean)) return true;
  return false;
}

function normalizeColor(value) {
  return String(value || "").replace(/\s+/g, "").toLowerCase();
}

function attrMapOf(raw) {
  const map = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(String(raw || "")))) {
    const key = m[1].toLowerCase();
    if (key in map) continue;
    map[key] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return map;
}

function parseViewBox(source) {
  const hit = String(source || "").match(/<svg[^>]*\bviewBox\s*=\s*["']([^"']+)["']/i);
  if (!hit) return null;
  const nums = hit[1].trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n)) || !nums[2] || !nums[3]) return null;
  return nums;
}

/** 铺满背景的白色矩形：按 viewBox 面积与起点判断，避免把图例里的白色小标签一并抹掉。 */
function isWhiteBackdropRect(rawAttrs, viewBox) {
  const map = attrMapOf(rawAttrs);
  if (!isWhiteFill(map.fill)) return false;
  const wRaw = String(map.width || "");
  const hRaw = String(map.height || "");
  if (!wRaw || !hRaw) return false;
  if (!viewBox) {
    return /%\s*$/.test(wRaw) || /%\s*$/.test(hRaw)
      || Number.parseFloat(wRaw) >= 200 || Number.parseFloat(hRaw) >= 200;
  }
  const [vx, vy, vw, vh] = viewBox;
  const num = (raw, basis) => {
    if (/%\s*$/.test(raw)) return (Number.parseFloat(raw) / 100) * basis;
    return Number.parseFloat(raw);
  };
  const x = Number.parseFloat(String(map.x || "0")) || 0;
  const y = Number.parseFloat(String(map.y || "0")) || 0;
  const w = num(wRaw, vw);
  const h = num(hRaw, vh);
  if (![x, y, w, h].every(Number.isFinite)) return false;
  return w >= vw * 0.85 && h >= vh * 0.85 && x <= vx + vw * 0.1 && y <= vy + vh * 0.1;
}

/** 只保留白名单属性；带值的一律重新套双引号并转义，避免引号截断。 */
function safeAttrs(raw, bgWhiteRect = false) {
  const out = [];
  const seen = new Set();
  let match;
  ATTR_RE.lastIndex = 0;
  while ((match = ATTR_RE.exec(raw))) {
    const name = match[1];
    const lower = name.toLowerCase();
    if (!ATTR_SET.has(lower) || lower.startsWith("on")) continue;
    if (seen.has(lower)) continue;
    let value = match[2] ?? match[3] ?? match[4] ?? "";
    if (unsafeAttrValue(value)) continue;
    if (LINK_ATTRS.has(lower) && !/^\s*#/.test(value)) continue;
    seen.add(lower);
    // 暗夜治理：铺满背景的白矩形不再写死白色，交给语义纸色变量随昼夜自适应。
    if (bgWhiteRect && lower === "fill" && isWhiteFill(value)) value = "var(--paper)";
    if (bgWhiteRect && lower === "fill-opacity") continue;
    out.push(` ${name}="${escapeAttr(value)}"`);
  }
  return out.join("");
}

/** 给远景标题盖板用的可读标题：侧车标题优先，其次 svg 的 <title> 或第一段 <text>。 */
export function blueprintTitleOf(markup, ownTitle) {
  const own = String(ownTitle || "").replace(/\s+/g, " ").trim();
  if (own) return Array.from(own).slice(0, 26).join("");
  const svg = extractBlueprintSvg(markup) || String(markup || "");
  const titleTag = svg.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const texts = [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi)]
    .map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const raw = String((titleTag && titleTag[1]) || texts[0] || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return "原理蓝图";
  const chars = Array.from(raw);
  return chars.length > 26 ? `${chars.slice(0, 26).join("")}…` : raw;
}

/**
 * 蓝图消毒：输入正文或一段 <svg>，输出只含安全标签与安全属性的矢量图。
 * 不合法或没有成对 <svg> 时返回空串，调用方据此退回空态提示。
 */
export function sanitizeBlueprintSvg(markup) {
  const raw = String(markup || "");
  const source = (extractBlueprintSvg(raw) || raw)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "");
  if (!/<svg[\s>]/i.test(source)) return "";

  let out = "";
  let cursor = 0;
  let dropName = "";
  let dropDepth = 0;
  let seenSvg = false;
  const viewBox = parseViewBox(source);
  const stack = [];
  let match;
  TAG_RE.lastIndex = 0;
  while ((match = TAG_RE.exec(source))) {
    if (!dropName) out += source.slice(cursor, match.index);
    cursor = TAG_RE.lastIndex;
    const closing = match[1] === "/";
    const name = match[2];
    const lower = name.toLowerCase();
    const selfClosing = match[4] === "/";

    if (dropName) {
      if (lower === dropName) {
        if (closing) dropDepth -= 1;
        else if (!selfClosing) dropDepth += 1;
        if (dropDepth <= 0) {
          dropName = "";
          dropDepth = 0;
        }
      }
      continue;
    }

    if (!TAG_SET.has(lower)) {
      // 未知标签连同整段内容一起丢掉；自闭合的只丢标签本身。
      if (!closing && !selfClosing) {
        dropName = lower;
        dropDepth = 1;
      }
      continue;
    }

    if (closing) {
      const index = stack.lastIndexOf(lower);
      if (index >= 0) {
        stack.length = index;
        out += `</${name}>`;
      }
      continue;
    }

    if (lower === "svg" && seenSvg) continue;
    const bgWhiteRect = lower === "rect" && isWhiteBackdropRect(match[3], viewBox);
    out += `<${name}${safeAttrs(match[3], bgWhiteRect)}${selfClosing ? "/>" : ">"}`;
    if (lower === "svg") seenSvg = true;
    if (!selfClosing) stack.push(lower);
  }
  if (!dropName) out += source.slice(cursor);

  return /<svg[\s>]/i.test(out) && /<\/svg>/i.test(out) ? out : "";
}
