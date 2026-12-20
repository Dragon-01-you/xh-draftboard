/**
 * 蓝图（原理蓝图）数据与消毒层。
 * 只做纯字符串处理：浏览器渲染前与 Node 测试共用，不碰 DOM、不读磁盘。
 * 白名单口径：只留真正画线、填色、排字的矢量标签；脚本、外框与事件属性一律剥除。
 */

/** 允许保留的 SVG（可缩放矢量图形）标签。 */
export const BLUEPRINT_TAGS = Object.freeze([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "defs", "linearGradient", "radialGradient", "stop", "marker",
  "clipPath", "title", "desc",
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
  "marker-start", "marker-mid", "marker-end",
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

/** 危险取值：脚本协议、HTML 数据地址、外链 http(s) 的 href / url() 引用。 */
function unsafeAttrValue(value, attrName = "") {
  const clean = String(value || "").replace(/[\u0000-\u001F\u007F]/g, "").trim();
  const lower = clean.toLowerCase();
  if (lower.includes("javascript:")) return true;
  if (lower.includes("vbscript:")) return true;
  if (lower.includes("data:text/html")) return true;
  if (lower.includes("data:image/svg")) return true;
  if (/url\(\s*['"]?(?!#)/i.test(clean)) return true;
  if (LINK_ATTRS.has(attrName)) {
    const target = lower.replace(/^['"]+|['"]+$/g, "").trim();
    // 只认图内 # 锚点；外部 http(s)、协议相对 //、javascript: 与 data: 一律丢弃。
    if (!target.startsWith("#")) return true;
    if (/^(?:https?:|javascript:|vbscript:|data:)/.test(target)) return true;
  }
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
    if (unsafeAttrValue(value, lower)) continue;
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

/**
 * V07 编辑态蓝图预览检查：与卡面消毒分开，先把“哪里写坏了”说清楚。
 * 返回 { ok, svg, error }：ok 为 true 时 svg 是可直接渲染的消毒结果；
 * 不合法时 svg 为空串、error 是面向写作者的中文提示。
 */
export function planBlueprintPreview(markup) {
  const raw = String(markup ?? "");
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, svg: "", error: "源码是空的：贴入一段 <svg>…</svg> 后才会出现预览。" };
  }
  if (!/<svg[\s>]/i.test(trimmed)) {
    return { ok: false, svg: "", error: "没找到 <svg> 开头：请贴入完整的 SVG 源码，而不是普通文字。" };
  }
  const segment = extractBlueprintSvg(trimmed);
  if (!segment) {
    return { ok: false, svg: "", error: "SVG 还没闭合：缺少 </svg> 闭合标签，补全后再看预览。" };
  }
  if (/<\s*script[\s>]/i.test(trimmed)) {
    return { ok: false, svg: "", error: "源码里不允许 <script> 脚本标签：请删掉后再看预览。" };
  }
  const bannedTag = trimmed.match(/<\s*(iframe|foreignobject|object|embed)[\s>]/i);
  if (bannedTag) {
    return { ok: false, svg: "", error: `源码里不允许 <${bannedTag[1]}> 标签：请删掉后再看预览。` };
  }
  const eventAttr = trimmed.match(/[\s/](on[a-z]+)\s*=/i);
  if (eventAttr) {
    return { ok: false, svg: "", error: `源码里不允许事件属性（${eventAttr[1]}）：请删掉后再看预览。` };
  }
  if (/javascript:|vbscript:/i.test(trimmed)) {
    return { ok: false, svg: "", error: "源码里不允许 javascript: 协议：请删掉后再看预览。" };
  }
  const externalRef = trimmed.match(/\b(?:xlink:)?href\s*=\s*["']\s*(?:https?:)?\/\//i)
    || trimmed.match(/url\(\s*['"]?\s*(?:https?:)?\/\//i);
  if (externalRef) {
    return { ok: false, svg: "", error: "源码里不允许外部 http(s) 引用：只留图内 # 锚点或删掉后再看预览。" };
  }
  const svg = sanitizeBlueprintSvg(segment);
  if (!svg) {
    return { ok: false, svg: "", error: "这段 SVG 没有通过安全白名单：请检查标签或属性是否写错。" };
  }
  return { ok: true, svg, error: "" };
}

/**
 * 预览状态推进（纯函数）：只有合法源码才替换画面并递增 seq 触发淡切；
 * 非法源码保留上一次合法 svg，仅更新 error，不改变 seq，也不重建整页。
 */
export function advanceBlueprintPreview(previous, markup) {
  const last = previous && typeof previous === "object"
    ? previous
    : { svg: "", error: "", seq: 0 };
  const plan = planBlueprintPreview(markup);
  if (plan.ok) {
    if (last.svg === plan.svg && !last.error) return last;
    return { svg: plan.svg, error: "", seq: Number(last.seq) + 1 };
  }
  if (last.error === plan.error) return last;
  return { ...last, error: plan.error };
}

// —— V15：三张内置原理蓝图样张（透明底、石墨线条、单点暖橙、零外链、零脚本） ——

const FLOWCHART_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" role="img" aria-label="问题拆解流程图">
  <title>把问题拆小，再验证</title>
  <desc>三步流程：拆解问题、小步验证、复盘写回；结果不对时只改一个假设再走一轮。</desc>
  <defs>
    <marker id="bp-flow-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0 0L10 5L0 10Z" fill="currentColor"/>
    </marker>
  </defs>
  <text x="32" y="44" font-size="16" font-weight="600" fill="currentColor">把问题拆小，再验证</text>
  <text x="32" y="64" font-size="11.5" fill="currentColor" opacity="0.62">流程图 · 三步一轮，只改一个假设</text>
  <rect x="36" y="124" width="150" height="86" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="54" y="148" font-size="11" fill="currentColor" opacity="0.55">01</text>
  <text x="111" y="176" text-anchor="middle" font-size="15.5" font-weight="600" fill="currentColor">拆解问题</text>
  <text x="111" y="196" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">写下场景与约束</text>
  <path d="M188 167H222" fill="none" stroke="currentColor" stroke-width="1.4" marker-end="url(#bp-flow-arrow)"/>
  <rect x="226" y="124" width="150" height="86" rx="10" fill="none" stroke="#BC5215" stroke-width="1.8" class="bp-accent"/>
  <circle cx="244" cy="146" r="3.2" fill="#BC5215" stroke="none" class="bp-accent-fill"/>
  <text x="258" y="150" font-size="11" fill="currentColor" opacity="0.72">02</text>
  <text x="301" y="176" text-anchor="middle" font-size="15.5" font-weight="600" fill="currentColor">小步验证</text>
  <text x="301" y="196" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">先跑最小样例</text>
  <path d="M378 167H412" fill="none" stroke="currentColor" stroke-width="1.4" marker-end="url(#bp-flow-arrow)"/>
  <rect x="418" y="124" width="146" height="86" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="436" y="148" font-size="11" fill="currentColor" opacity="0.55">03</text>
  <text x="491" y="176" text-anchor="middle" font-size="15.5" font-weight="600" fill="currentColor">复盘写回</text>
  <text x="491" y="196" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">留下可复用结论</text>
  <path d="M491 212V264H111V214" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="5 4" opacity="0.55" marker-end="url(#bp-flow-arrow)" class="bp-detail"/>
  <circle cx="300" cy="264" r="2.6" fill="none" stroke="currentColor" stroke-width="1.2" opacity="0.45" class="bp-detail"/>
  <text x="301" y="288" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.62" class="bp-detail">只改一个假设，再走一轮</text>
</svg>`;

const MINDMAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" role="img" aria-label="思维导图样张">
  <title>一张蓝图卡，四种看法</title>
  <desc>中心主题是一张蓝图卡，向外延展流程图、思维导图、架构图与连线胶囊四类分支。</desc>
  <defs>
    <marker id="bp-mind-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0 0L10 5L0 10Z" fill="currentColor"/>
    </marker>
  </defs>
  <text x="32" y="44" font-size="16" font-weight="600" fill="currentColor">一张蓝图卡，四种看法</text>
  <text x="32" y="64" font-size="11.5" fill="currentColor" opacity="0.62">思维导图 · 中心主题向外分叉</text>
  <ellipse cx="300" cy="180" rx="96" ry="46" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <circle cx="300" cy="152" r="4" fill="#BC5215" stroke="none" class="bp-accent-fill"/>
  <text x="300" y="182" text-anchor="middle" font-size="17" font-weight="600" fill="currentColor">一张蓝图卡</text>
  <text x="300" y="202" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">透明底矢量</text>
  <path d="M236 146C236 118 232 106 226 94" fill="none" stroke="currentColor" stroke-width="1.3" marker-end="url(#bp-mind-arrow)"/>
  <path d="M364 146C364 118 368 106 374 94" fill="none" stroke="currentColor" stroke-width="1.3" marker-end="url(#bp-mind-arrow)"/>
  <path d="M238 214C232 234 198 240 176 242" fill="none" stroke="currentColor" stroke-width="1.3" marker-end="url(#bp-mind-arrow)"/>
  <path d="M362 214C368 234 402 240 424 242" fill="none" stroke="currentColor" stroke-width="1.3" marker-end="url(#bp-mind-arrow)"/>
  <rect x="54" y="50" width="172" height="66" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="140" y="78" text-anchor="middle" font-size="14.5" font-weight="600" fill="currentColor">流程图</text>
  <text x="140" y="98" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">步骤 · 判断 · 回环</text>
  <rect x="374" y="50" width="172" height="66" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="460" y="78" text-anchor="middle" font-size="14.5" font-weight="600" fill="currentColor">思维导图</text>
  <text x="460" y="98" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">主题 · 分支 · 层级</text>
  <rect x="54" y="242" width="172" height="66" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="140" y="270" text-anchor="middle" font-size="14.5" font-weight="600" fill="currentColor">架构图</text>
  <text x="140" y="290" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">界面 · 服务 · 文件夹</text>
  <rect x="374" y="242" width="172" height="66" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="460" y="270" text-anchor="middle" font-size="14.5" font-weight="600" fill="currentColor">连线胶囊</text>
  <text x="460" y="290" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.66">关系词 · 虚实 · 淡切</text>
</svg>`;

const ARCHITECTURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360" role="img" aria-label="本地优先架构图">
  <title>本地优先的三层结构</title>
  <desc>界面画布、server.mjs 本地服务与本地文件夹自上而下连接，外部 Agent 只通过本地协议接入服务层。</desc>
  <defs>
    <marker id="bp-arch-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0 0L10 5L0 10Z" fill="currentColor"/>
    </marker>
  </defs>
  <text x="32" y="44" font-size="16" font-weight="600" fill="currentColor">本地优先的三层结构</text>
  <text x="32" y="64" font-size="11.5" fill="currentColor" opacity="0.62">架构图 · 界面 / 服务 / 文件夹，外接 Agent 只走本机</text>
  <rect x="36" y="88" width="372" height="70" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="56" y="112" font-size="11" fill="currentColor" opacity="0.58">界面层 · 画布</text>
  <text x="56" y="137" font-size="14" font-weight="600" fill="currentColor">卡片 · 原理蓝图 · 连线胶囊</text>
  <rect x="316" y="102" width="76" height="24" rx="12" fill="none" stroke="currentColor" stroke-width="1" opacity="0.7"/>
  <text x="354" y="118" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.75">React Flow</text>
  <path d="M222 158V182" fill="none" stroke="currentColor" stroke-width="1.4" marker-end="url(#bp-arch-arrow)"/>
  <rect x="36" y="182" width="372" height="70" rx="10" fill="none" stroke="#BC5215" stroke-width="1.8" class="bp-accent"/>
  <circle cx="56" cy="200" r="3.2" fill="#BC5215" stroke="none" class="bp-accent-fill"/>
  <text x="68" y="205" font-size="11" fill="currentColor" opacity="0.72">本地服务 · server.mjs</text>
  <text x="56" y="231" font-size="13.5" font-weight="600" fill="currentColor">读写 JSON Canvas · 白名单消毒 · 导出</text>
  <path d="M222 252V276" fill="none" stroke="currentColor" stroke-width="1.4" marker-end="url(#bp-arch-arrow)"/>
  <rect x="36" y="276" width="372" height="58" rx="10" fill="none" stroke="currentColor" stroke-width="1.4"/>
  <text x="56" y="298" font-size="11" fill="currentColor" opacity="0.58">本地文件夹</text>
  <text x="56" y="320" font-size="13.5" font-weight="600" fill="currentColor">*.canvas · *.meta.json · assets/</text>
  <rect x="452" y="102" width="116" height="58" rx="10" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="5 4"/>
  <text x="510" y="126" text-anchor="middle" font-size="13.5" font-weight="600" fill="currentColor">外部 Agent</text>
  <text x="510" y="145" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.66">MCP 工具接入</text>
  <path d="M408 217C432 217 426 131 452 131" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="5 4" opacity="0.7" marker-end="url(#bp-arch-arrow)"/>
  <text x="510" y="180" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.62">只连本机</text>
  <text x="36" y="352" font-size="11" fill="currentColor" opacity="0.52">透明底 · 不写死纸色，随昼夜自动换墨</text>
</svg>`;

/** 内置三张样张（冻结）：同一张蓝图卡可一键切换，全部零纯白铺底、零外链、零脚本。 */
export const BLUEPRINT_SAMPLES = Object.freeze([
  Object.freeze({
    kind: "flowchart",
    label: "流程图",
    title: "把问题拆小，再验证",
    summary: "拆解 → 验证 → 复盘，只改一个假设",
    markup: FLOWCHART_SVG,
  }),
  Object.freeze({
    kind: "mindmap",
    label: "思维导图",
    title: "一张蓝图卡，四种看法",
    summary: "中心主题 → 四类分支节点",
    markup: MINDMAP_SVG,
  }),
  Object.freeze({
    kind: "architecture",
    label: "架构图",
    title: "本地优先的三层结构",
    summary: "界面 / server.mjs / 本地文件夹",
    markup: ARCHITECTURE_SVG,
  }),
]);

export const BLUEPRINT_SAMPLE_KINDS = Object.freeze(BLUEPRINT_SAMPLES.map((sample) => sample.kind));

/** 按种类取内置样张；未知种类返回 null。 */
export function getBlueprintSample(kind) {
  const key = String(kind ?? "").trim().toLowerCase();
  if (!key) return null;
  return BLUEPRINT_SAMPLES.find((sample) => sample.kind === key) || null;
}

/** 列出内置样张（返回冻结数组本身，可安全用于渲染切换按钮）。 */
export function listBlueprintSamples() {
  return BLUEPRINT_SAMPLES;
}
