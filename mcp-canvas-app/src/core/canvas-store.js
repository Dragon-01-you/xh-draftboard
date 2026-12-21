/**
 * 画布数据协议层。
 * 职责：JSON Canvas 1.0 白名单清洗、双轨元数据校对、节点与连线的基础增删改。
 * 纯数据模块，Node 与浏览器共用，不碰 DOM 与文件系统。
 */

import { isWheelColor } from "./color-wheel.js";
import { normalizeFolderIcon } from "./folder-icons.js";
import { normalizePlaceholderFields } from "./placeholder-fields.js";
import { sanitizeFoldGeometry } from "./group-fold.js";
import { normalizeObsidianFileRef } from "./file-formats.js";

/** 官方节点键（JSON Canvas 1.0）。 */
export const STANDARD_NODE_KEYS = Object.freeze([
  "id", "type", "x", "y", "width", "height",
  "color", "text", "file", "subpath", "url", "label",
]);

/** 官方连线键（JSON Canvas 1.0）。 */
export const STANDARD_EDGE_KEYS = Object.freeze([
  "id", "fromNode", "fromSide", "toNode", "toSide",
  "fromEnd", "toEnd", "color", "label",
]);

export const NODE_TYPES = Object.freeze(["text", "file", "link", "group"]);
export const SIDES = Object.freeze(["top", "right", "bottom", "left"]);
export const ENDS = Object.freeze(["none", "arrow"]);
/** 规范语义角色（5 个，每个都有可观察行为）：问题卡 / 材料 / 判断 / 决策 / 行动。 */
export const ROLES = Object.freeze(["problem", "material", "claim", "decision", "action"]);

/** 容器标记：文件夹（旧 stack 代表）从语义角色中剥离，单独记在 container 字段。 */
export const CONTAINER_KINDS = Object.freeze(["folder"]);

/** 无框视觉形态：从旧角色收进 display 字段，保住纯排版样式。 */
export const DISPLAY_FORMS = Object.freeze(["frameless-title", "frameless-media"]);

/** 旧角色 → 规范角色映射表（读入迁移与兼容测试共用）。 */
export const LEGACY_ROLE_MAP = Object.freeze({
  anchor: "problem",
  fact: "material",
  evidence: "material",
  "frameless-media": "material",
  card: "claim",
  draft: "claim",
  spine: "claim",
  "frameless-title": "claim",
});

/**
 * 旧角色迁移（纯函数）：
 * - 旧 stack → container: "folder"（语义角色省去）
 * - frameless-title → role: "claim" + display: "frameless-title"
 * - frameless-media → role: "material" + display: "frameless-media"
 * - 其余旧名 → 5 个规范角色之一；未知或空值归 claim
 */
export function migrateRole(rawRole) {
  const value = typeof rawRole === "string" ? rawRole.trim() : "";
  if (value === "stack") return { container: "folder" };
  if (value === "frameless-title") return { role: "claim", display: "frameless-title" };
  if (value === "frameless-media") return { role: "material", display: "frameless-media" };
  if (ROLES.includes(value)) return { role: value };
  const mapped = LEGACY_ROLE_MAP[value];
  return { role: mapped || "claim" };
}

export const ROUTES = Object.freeze(["ortho", "curve"]);

/** 牌堆摊开时的两档排布：网格铺开 / 单列顺排。 */
export const STACK_FAN_LAYOUTS = Object.freeze(["grid", "list"]);

/** 两档写入权限：自动（机器人可直接写非锁定、非问题卡）/ 需确认（人类卡改动先进提案）。 */
export const PERMISSION_MODES = Object.freeze(["auto", "confirm"]);

/** 旧权限名读入迁移：open → auto；smart_guard / step_intercept → confirm；缺省或非法 → confirm。 */
export function normalizePermissionMode(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "auto" || value === "open") return "auto";
  if (value === "confirm" || value === "smart_guard" || value === "step_intercept") return "confirm";
  return "confirm";
}

/** 前沿决策四态：已拍板锁定 / 当前待定 / 前置未满足受阻 / 已否决。 */
export const FRONTIER_STATUSES = Object.freeze(["locked", "frontier", "blocked", "rejected"]);

/** 折叠强度：新数据用 open；旧画布里的 half 只读兼容。 */
export const ARCHIVE_TIERS = Object.freeze(["open", "half"]);

/** 分区映射允许的取值：只在画布自己声明时才有意义，绝不默认套用。 */
export const ZONE_KEYS = Object.freeze(["g0", "z1", "z2", "z3", "z4", "z5", "other"]);

/** 连线语义：因果、推导、支撑、反驳、待定、来源，以及十字双轴的主线、溯源、下钻与旁注参考。 */
export const EDGE_SEMANTICS = Object.freeze([
  "cause", "derive", "support", "contradict", "pending", "source",
  "spine", "trace", "drill", "note", "ref",
]);

/** 线型强度：实线、虚线、点线。 */
export const EDGE_STRENGTHS = Object.freeze(["solid", "dashed", "dotted"]);

/** 扩展元数据版本号。版本 1 的老文件读进来后一律平滑补成 2。 */
export const META_VERSION = 2;

const HEX = "0123456789abcdef";

/** 生成 16 位十六进制 ID（8 字节随机数）。 */
export function newId() {
  const buf = new Uint8Array(8);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i += 1) buf[i] = Math.floor(Math.random() * 256);
  let out = "";
  for (const b of buf) out += HEX[b >> 4] + HEX[b & 15];
  return out;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function str(value) {
  return typeof value === "string" ? value : "";
}

/** 把任意对象收拢为合法的官方节点；结构不成立时返回 null。 */
export function normalizeNode(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!NODE_TYPES.includes(raw.type)) return null;
  const type = raw.type;
  const node = {
    id: str(raw.id) || newId(),
    type,
    x: num(raw.x, 0),
    y: num(raw.y, 0),
    width: Math.max(1, num(raw.width, type === "group" ? 560 : 360)),
    height: Math.max(1, num(raw.height, type === "group" ? 420 : 200)),
  };
  if (str(raw.color)) node.color = str(raw.color);
  if (type === "text") node.text = str(raw.text);
  if (type === "file") {
    node.file = normalizeObsidianFileRef(raw.file);
    if (str(raw.subpath)) node.subpath = str(raw.subpath);
  }
  if (type === "link") node.url = str(raw.url);
  if (type === "group") node.label = str(raw.label);
  return node;
}

/** 把任意对象收拢为合法的官方连线；端点缺失时返回 null。 */
export function normalizeEdge(raw, nodeIds) {
  if (!raw || typeof raw !== "object") return null;
  const fromNode = str(raw.fromNode);
  const toNode = str(raw.toNode);
  if (!fromNode || !toNode) return null;
  if (nodeIds && (!nodeIds.has(fromNode) || !nodeIds.has(toNode))) return null;
  const edge = { id: str(raw.id) || newId(), fromNode, toNode };
  if (SIDES.includes(raw.fromSide)) edge.fromSide = raw.fromSide;
  if (SIDES.includes(raw.toSide)) edge.toSide = raw.toSide;
  if (ENDS.includes(raw.fromEnd)) edge.fromEnd = raw.fromEnd;
  if (ENDS.includes(raw.toEnd)) edge.toEnd = raw.toEnd;
  if (str(raw.color)) edge.color = str(raw.color);
  if (str(raw.label)) edge.label = str(raw.label);
  return edge;
}

/**
 * 只保留 JSON Canvas 1.0 官方键，剔除一切自定义字段。
 * 保证原生 Obsidian 打开与保存不报警告、不吞样式。
 */
export function cleanStandardCanvas(canvasObj) {
  const src = canvasObj && typeof canvasObj === "object" ? canvasObj : {};
  const nodes = [];
  const ids = new Set();
  for (const raw of Array.isArray(src.nodes) ? src.nodes : []) {
    const node = normalizeNode(raw);
    if (!node || ids.has(node.id)) continue;
    ids.add(node.id);
    nodes.push(node);
  }
  const edges = [];
  const edgeIds = new Set();
  for (const raw of Array.isArray(src.edges) ? src.edges : []) {
    const edge = normalizeEdge(raw, ids);
    if (!edge) continue;
    if (edgeIds.has(edge.id)) edge.id = newId();
    edgeIds.add(edge.id);
    edges.push(edge);
  }
  return { nodes, edges };
}

/** 空的扩展元数据结构（版本 2）。默认「需确认」档；pendingOps 仅保留旧文件里的历史队列。 */
export function createEmptyMeta() {
  return {
    version: META_VERSION,
    permissionMode: "confirm",
    nodesMeta: {},
    edgesMeta: {},
    proposals: [],
    pendingOps: [],
    annotations: [],
  };
}

/** 手绘笔画归一：保留 tool（pen / highlighter）与归属的 stackId（仅非空字符串时）。 */
export function normalizeAnnotation(raw) {
  if (!raw || typeof raw !== "object") return null;
  const points = (Array.isArray(raw.points) ? raw.points : [])
    .filter((p) => Array.isArray(p) && p.length >= 2)
    .map((p) => [num(p[0], 0), num(p[1], 0)]);
  if (points.length < 2) return null;
  const out = {
    id: str(raw.id) || newId(),
    color: str(raw.color) || "#BC5215",
    width: Math.min(24, Math.max(1, num(raw.width, 2))),
    opacity: Math.min(1, Math.max(0.05, num(raw.opacity, 1))),
    tool: raw.tool === "highlighter" ? "highlighter" : "pen",
    points,
  };
  const stackId = str(raw.stackId).trim();
  if (stackId) out.stackId = stackId;
  return out;
}

/** V15：旧 DSL 标注插件遗留的集合键名；读入时全部迁进标准 annotations[]，旧键不再保留。 */
export const LEGACY_ANNOTATION_KEYS = Object.freeze([
  "dslAnnotations",
  "annotationsDsl",
  "legacyAnnotations",
]);

/** 旧单条标注可能用的字段别名：strokes / path / pts 三类写法都折算成标准 points。 */
const LEGACY_POINT_FIELDS = Object.freeze(["strokes", "path", "pts"]);

/** 把旧 path / pts 换算成 [[x, y], ...]：支持点阵数组、{x, y} 对象与 SVG 路径字符串。 */
function legacyPointsOf(rawValue) {
  if (Array.isArray(rawValue)) {
    const out = [];
    for (const item of rawValue) {
      if (Array.isArray(item) && item.length >= 2) {
        const x = Number(item[0]);
        const y = Number(item[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
      } else if (item && typeof item === "object") {
        const x = Number(item.x);
        const y = Number(item.y);
        if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
      }
    }
    return out;
  }
  if (rawValue && typeof rawValue === "object") return legacyPointsOf([rawValue]);
  const text = String(rawValue ?? "").trim();
  if (!text) return [];
  const nums = (text.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(Number).filter(Number.isFinite);
  const out = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i], nums[i + 1]]);
  return out;
}

function pickLegacyField(raw, keys, fallback) {
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== "") return raw[key];
  }
  return fallback;
}

/**
 * 把一条旧格式标注展开成若干标准标注原料（不生成 id）：
 * - { strokes: [...] } 一条拆成多条，子笔画继承外层的颜色 / 粗细 / 透明度 / 归属；
 * - { path: "M0 0 L10 10" } 或 { pts: [...] } 换算成 points；
 * - stroke / strokeWidth / strokeOpacity 等旧别名一并映射到 color / width / opacity。
 */
function expandLegacyAnnotationRaw(raw, base = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const common = {
    id: raw.id !== undefined && raw.id !== null && raw.id !== "" ? raw.id : base.id,
    color: pickLegacyField(raw, ["color", "stroke"], base.color),
    width: pickLegacyField(raw, ["width", "strokeWidth", "lineWidth"], base.width),
    opacity: pickLegacyField(raw, ["opacity", "strokeOpacity", "alpha"], base.opacity),
    tool: pickLegacyField(raw, ["tool"], base.tool),
    stackId: pickLegacyField(raw, ["stackId", "folderId"], base.stackId),
  };
  const strokes = raw.strokes;
  if (strokes !== undefined && strokes !== null) {
    const list = Array.isArray(strokes) ? strokes : [strokes];
    const out = [];
    list.forEach((stroke, idx) => {
      // 子笔画带 id 时用子 id；否则沿用外层 id 加序号，保证同批展开 id 不撞。
      const childBase = {
        ...common,
        id: stroke && typeof stroke === "object" && stroke.id !== undefined && stroke.id !== null && stroke.id !== ""
          ? undefined
          : (common.id ? `${common.id}-s${idx + 1}` : base.id),
      };
      out.push(...expandLegacyAnnotationRaw(stroke, childBase));
    });
    return out;
  }
  let points = null;
  if (raw.points !== undefined) points = legacyPointsOf(raw.points);
  else if (raw.path !== undefined) points = legacyPointsOf(raw.path);
  else if (raw.pts !== undefined) points = legacyPointsOf(raw.pts);
  if (!points || !points.length) return [];
  const item = { ...common, points };
  for (const key of Object.keys(item)) if (item[key] === undefined || item[key] === null) delete item[key];
  return [item];
}

/** 旧集合可能是数组、单条对象、对象映射或 JSON 字符串：统一摊平成条目数组。 */
function collectLegacyAnnotationItems(legacy) {
  if (legacy === undefined || legacy === null) return [];
  if (typeof legacy === "string") {
    const text = legacy.trim();
    if (!text) return [];
    try {
      return collectLegacyAnnotationItems(JSON.parse(text));
    } catch {
      return [];
    }
  }
  if (Array.isArray(legacy)) {
    const out = [];
    for (const item of legacy) {
      if (Array.isArray(item) && item.length && Array.isArray(item[0])) {
        // 纯点阵 [[x, y], ...]：整条当成一条笔画。
        out.push({ points: item });
      } else if (item && typeof item === "object") {
        out.push(item);
      }
    }
    return out;
  }
  if (typeof legacy === "object") {
    const shaped = LEGACY_POINT_FIELDS.some((key) => legacy[key] !== undefined)
      || legacy.points !== undefined;
    if (shaped) return [legacy];
    return Object.values(legacy).filter((value) => value && typeof value === "object");
  }
  return [];
}

/**
 * V15 旧 DSL 标注迁移（纯函数）：
 * 把 dslAnnotations / annotationsDsl / legacyAnnotations（含 { strokes } / { path } / { pts } 旧字段）
 * 无损并入标准 annotations[]，同批重复 id 自动改名去重，并移除全部旧键；
 * 不修改入参对象，重复调用结果稳定（第二次往返零重复、零丢失）。
 */
export function migrateLegacyDslAnnotations(metaObj) {
  const src = metaObj && typeof metaObj === "object" && !Array.isArray(metaObj) ? metaObj : {};
  const out = { ...src };
  const collected = [];
  for (const raw of Array.isArray(src.annotations) ? src.annotations : []) {
    collected.push(...expandLegacyAnnotationRaw(raw));
  }
  let legacySeq = 0;
  const pull = (holder, key) => {
    if (!holder || typeof holder !== "object" || !Object.prototype.hasOwnProperty.call(holder, key)) return;
    const value = holder[key];
    delete holder[key];
    for (const raw of collectLegacyAnnotationItems(value)) {
      legacySeq += 1;
      expandLegacyAnnotationRaw(raw).forEach((item, sub) => {
        if (!item.id) item.id = `legacy-ann-${legacySeq}${sub ? `-${sub + 1}` : ""}`;
        collected.push(item);
      });
    }
  };
  for (const key of LEGACY_ANNOTATION_KEYS) pull(out, key);
  // 老数据把单条旧标注直接挂在元数据顶层时也一并收走。
  for (const key of LEGACY_POINT_FIELDS) pull(out, key);
  const pullDeep = (value, depth) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || depth > 4) return value;
    let copy = null;
    for (const key of LEGACY_ANNOTATION_KEYS) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        if (!copy) copy = { ...value };
        pull(copy, key);
      }
    }
    const base = copy || value;
    let changed = Boolean(copy);
    const next = {};
    for (const [key, child] of Object.entries(base)) {
      if (child && typeof child === "object" && !Array.isArray(child)) {
        const cleaned = pullDeep(child, depth + 1);
        if (cleaned !== child) changed = true;
        next[key] = cleaned;
      } else {
        next[key] = child;
      }
    }
    return changed ? next : value;
  };
  if (out.extensions && typeof out.extensions === "object" && !Array.isArray(out.extensions)) {
    const ext = {};
    for (const [namespace, value] of Object.entries(out.extensions)) {
      const cleaned = pullDeep(value, 0);
      if (cleaned !== value && cleaned && typeof cleaned === "object" && !Array.isArray(cleaned) && !Object.keys(cleaned).length) continue;
      ext[namespace] = cleaned;
    }
    if (Object.keys(ext).length) out.extensions = ext;
    else delete out.extensions;
  }
  const annotations = [];
  const seenIds = new Set();
  for (const raw of collected) {
    const ann = normalizeAnnotation(raw);
    if (!ann) continue;
    let id = ann.id;
    let suffix = 1;
    while (seenIds.has(id)) {
      suffix += 1;
      id = `${ann.id}-m${suffix}`;
    }
    if (id !== ann.id) ann.id = id;
    seenIds.add(id);
    annotations.push(ann);
  }
  out.annotations = annotations;
  return out;
}

function normalizeOrigin(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = str(raw.kind) || "ai";
  return { kind, ref: str(raw.ref) };
}

/**
 * 成员归位参照：一份只含四个干净数字的坐标与尺寸快照。
 * 牌堆收起时拿它当「原来摆在哪」的锚，拆叠后原样回去；有任何一个分量不是有限数就整份丢弃。
 */
function normalizeOriginPos(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = ["x", "y", "width", "height"];
  const out = {};
  for (const key of keys) {
    const n = Number(raw[key]);
    if (!Number.isFinite(n)) return null;
    out[key] = n;
  }
  return out;
}

/** V08：文件夹内部手拖坐标表，只认成员 id 与有限 x/y（宽高可选且必须为正）。 */
function normalizeMemberShelfPos(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!id || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const x = Number(value.x);
    const y = Number(value.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const pos = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    const width = Number(value.width);
    const height = Number(value.height);
    if (Number.isFinite(width) && width > 0) pos.width = Math.round(width * 100) / 100;
    if (Number.isFinite(height) && height > 0) pos.height = Math.round(height * 100) / 100;
    out[id] = pos;
  }
  return Object.keys(out).length ? out : null;
}

/** 新建文件夹的默认标题：就地改名留空时也回落到这里。 */
export const DEFAULT_FOLDER_TITLE = "新建文件夹";

/**
 * 分组快照：分组框一键收成文件夹时记下的原分组结构，用来双向还原。
 * 只认 id 与四个有限数字（宽高必须为正），label / color 可缺省。
 */
function normalizeOriginGroup(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = str(raw.id).trim();
  if (!id) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const out = { id, label: str(raw.label), x, y, width, height };
  const color = str(raw.color).trim();
  if (color) out.color = color;
  return out;
}

/** 牌堆标题：单行、去首尾空白、最长 40 字，空值回退空串。 */
export function stackTitleOf(raw) {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
}

/** Markdown 分隔线（*** / --- / ___ / * * *）与只剩强调符号的残片：都不能当文件夹标题。 */
const MD_RULE_LINE_RE = /^([-*_])(?:\s*\1){2,}$/;
const MD_MARK_ONLY_RE = /^[\s*_~`-]+$/;

/** 剥掉一条 Markdown 行里的标题井号、列表符号、引用符、粗斜体、删除线、链接语法与行内代码标记。 */
function stripMdTitleLine(line) {
  let text = String(line ?? "").trim();
  text = text
    .replace(/^#{1,6}\s*/, "")
    .replace(/^>\s*/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/^[*_]+|[*_]+$/g, "")
    .trim();
  // 强调符号包住的标题（如 **# 标题**）剥完粗体后可能再露出井号或星号，再清理一遍前缀。
  text = text
    .replace(/^#{1,6}\s*/, "")
    .replace(/^>\s*/, "")
    .replace(/^[*_]+|[*_]+$/g, "")
    .trim();
  return text.replace(/\s+/g, " ").trim();
}

/**
 * 文件夹标题派生（收成夹 / 分组收成夹 / 旧数据兜底）：逐行找第一条有效正文，
 * 跳过空行与 Markdown 分隔线，剥掉强调标记后再截断；找不到返回空串，由调用方回退默认名。
 */
export function folderTitleFromText(raw, maxChars = 40) {
  const limit = Number(maxChars);
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || MD_RULE_LINE_RE.test(trimmed)) continue;
    const cleaned = stripMdTitleLine(trimmed);
    if (!cleaned || MD_MARK_ONLY_RE.test(cleaned)) continue;
    if (Number.isFinite(limit) && limit > 0) {
      const chars = Array.from(cleaned);
      return chars.length > limit ? chars.slice(0, limit).join("") : cleaned;
    }
    return cleaned;
  }
  return "";
}

/**
 * 文件夹标题清洗（显式改名 / 新建 / 元数据校对 / 旧画布兼容）：
 * 多行走首条有效行；单行剥掉 Markdown 标记。纯星号等无意义标题按空串处理，交回调用方回退默认名。
 */
export function cleanFolderTitle(raw) {
  const text = String(raw ?? "");
  if (/\r?\n/.test(text)) return folderTitleFromText(text);
  const single = stackTitleOf(text);
  if (!single || MD_RULE_LINE_RE.test(single)) return "";
  const stripped = stripMdTitleLine(single);
  if (!stripped || MD_MARK_ONLY_RE.test(stripped)) return "";
  return stackTitleOf(stripped);
}

/** 卡片标题：单行、去首尾空白、最长 80 字，空值回退空串。 */
export function cardTitleOf(raw) {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** 媒体卡说明：单行、去首尾空白、最长 200 字，空值回退空串。 */
export function cardCaptionOf(raw) {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/**
 * 判断一份元数据里的某个 ID 是不是牌堆代表。
 * .meta.json 的节点表与个别历史文件可能缺 role，所以两处都认。
 */
export function isStackEntry(meta, id) {
  if (!id) return false;
  const entry = meta && meta.nodesMeta ? meta.nodesMeta[id] : null;
  return Boolean(entry && (entry.container === "folder" || entry.role === "stack"));
}

/**
 * 可选分区映射：键可以是分组 ID，也可以是分组标题；值限定在 ZONE_KEYS 内。
 * 没写、写空或全是非法值时返回 null，干净元数据里就不会多出这个字段。
 */
export function normalizeZoneMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = str(key).trim();
    const zone = str(value).trim().toLowerCase();
    if (!name || !ZONE_KEYS.includes(zone)) continue;
    out[name] = zone;
  }
  return Object.keys(out).length ? out : null;
}

/** 单条待审提案：只活在校验后仍存在目标节点的那些条目。 */
function normalizeProposal(raw, nodeIds, usedIds) {
  if (!raw || typeof raw !== "object") return null;
  const targetNodeId = str(raw.targetNodeId);
  if (!targetNodeId || !nodeIds.has(targetNodeId)) return null;
  let id = str(raw.id) || newId();
  while (usedIds.has(id)) id = newId();
  usedIds.add(id);
  const out = {
    id,
    targetNodeId,
    kind: str(raw.kind) || "rewrite",
    summary: str(raw.summary),
    beforeText: str(raw.beforeText),
    afterText: str(raw.afterText),
    createdAt: str(raw.createdAt) || new Date().toISOString(),
    origin: normalizeOrigin(raw.origin) || { kind: "ai", ref: "" },
  };
  // 移动类提案保留目标坐标：人点「印入」时才按坐标移动，拒绝时坐标不动。
  if (raw.toX != null && raw.toY != null && Number.isFinite(Number(raw.toX)) && Number.isFinite(Number(raw.toY))) {
    out.toX = Number(raw.toX);
    out.toY = Number(raw.toY);
  }
  if (raw.fromX != null && raw.fromY != null && Number.isFinite(Number(raw.fromX)) && Number.isFinite(Number(raw.fromY))) {
    out.fromX = Number(raw.fromX);
    out.fromY = Number(raw.fromY);
  }
  return out;
}

/**
 * 单条待确认操作：旧协议遗留的待确认队列条目，新版只读兼容、不再新增。
 * 只保留动作名、摘要与原始载荷，不预先修改画布。
 */
function normalizePendingOp(raw, usedIds) {
  if (!raw || typeof raw !== "object") return null;
  const op = str(raw.op);
  if (!op) return null;
  let id = str(raw.id) || newId();
  while (usedIds.has(id)) id = newId();
  usedIds.add(id);
  const payload = raw.payload && typeof raw.payload === "object" ? raw.payload : {};
  return {
    id,
    op,
    summary: str(raw.summary),
    payload,
    createdAt: str(raw.createdAt) || new Date().toISOString(),
    origin: normalizeOrigin(raw.origin) || { kind: "ai", ref: "" },
  };
}

function nodeMetaEntry(node, raw, idSet) {
  const entry = {};
  const migrated = migrateRole(raw.role);
  const isFolder = migrated.container === "folder" || raw.container === "folder";
  if (isFolder) {
    // 文件夹是容器不是语义角色：role 省去，容器标记独立记在 container。
    entry.container = "folder";
  } else if (node.type !== "group" || (typeof raw.role === "string" && raw.role.trim())) {
    entry.role = migrated.role || "claim";
  }
  // 无框形态从旧角色收进 display，样式与蓝图判定改认 display，角色本身不受影响。
  const display = DISPLAY_FORMS.includes(raw.display)
    ? raw.display
    : (DISPLAY_FORMS.includes(raw.role) ? migrated.display : "");
  if (display && !isFolder) entry.display = display;
  // 标题独立于正文：.canvas 仍是一段纯正文，单行标题只在侧车里记一笔。
  const title = cardTitleOf(raw.title);
  if (title) entry.title = title;
  // 媒体卡说明：单行短句，只活在侧车里，不写进 .canvas 私有键。
  const caption = cardCaptionOf(raw.caption);
  if (caption) entry.caption = caption;
  // T10-2：「待补真图」占位卡标记与三行必填字段只活在侧车；三项不齐不算有效占位卡，直接丢弃。
  const placeholderFields = raw.placeholder === true ? normalizePlaceholderFields(raw.placeholderFields) : null;
  if (placeholderFields) {
    entry.placeholder = true;
    entry.placeholderFields = placeholderFields;
  }
  // T10-2：真图原始宽高（像素）同样只活在侧车，用来在界面重开后保持原图比例。
  const mediaWidth = Number(raw.mediaWidth);
  const mediaHeight = Number(raw.mediaHeight);
  if (Number.isFinite(mediaWidth) && mediaWidth > 0) entry.mediaWidth = Math.round(mediaWidth * 100) / 100;
  if (Number.isFinite(mediaHeight) && mediaHeight > 0) entry.mediaHeight = Math.round(mediaHeight * 100) / 100;
  // 人类编辑标记只认 true；false 或缺省都不落盘，避免被外部伪造洗白。
  if (raw.humanEdited === true) entry.humanEdited = true;
  if (raw.isFocus === true) entry.isFocus = true;
  if (FRONTIER_STATUSES.includes(raw.frontierStatus)) entry.frontierStatus = raw.frontierStatus;
  if (str(raw.frontierId)) entry.frontierId = str(raw.frontierId);
  if (Array.isArray(raw.dependsOn)) {
    const deps = raw.dependsOn.filter((id) => typeof id === "string" && idSet.has(id));
    if (deps.length) entry.dependsOn = deps;
  }
  if (typeof raw.recommended === "boolean") entry.recommended = raw.recommended;
  // 决策代价一句话：跟决策选项一起出现，卡片上直接给人看要付出什么。
  const cost = str(raw.cost).replace(/\s+/g, " ").trim();
  if (cost) entry.cost = cost.length > 120 ? `${cost.slice(0, 120)}…` : cost;
  if (typeof raw.foldedGroupId === "string" && idSet.has(raw.foldedGroupId)) {
    entry.foldedGroupId = raw.foldedGroupId;
  }
  if (ARCHIVE_TIERS.includes(raw.archiveTier)) entry.archiveTier = raw.archiveTier;
  const origin = normalizeOrigin(raw.origin);
  if (origin) entry.origin = origin;
  if (typeof raw.locked === "boolean") entry.locked = raw.locked;
  // T10-3：非焦点降权只活在侧车；静息半透明由界面按 data-muted 渲染。
  if (raw.muted === true) entry.muted = true;
  // T10-3：分组一键折叠标记与折叠前几何快照只写侧车，.canvas 不出现任何私有键。
  if (node.type === "group" && raw.folded === true) {
    const foldGeo = sanitizeFoldGeometry(raw.foldedGeometry);
    if (foldGeo) {
      entry.folded = true;
      entry.foldedGeometry = foldGeo;
      const foldCount = Number(raw.foldedCount);
      if (Number.isFinite(foldCount) && foldCount >= 0) entry.foldedCount = Math.trunc(foldCount);
    }
  }
  // 手拉定过高度的卡记一枚锁高标记：之后改字不再把高度强行缩回去，校对时也不能洗掉。
  if (typeof raw.heightLocked === "boolean") entry.heightLocked = raw.heightLocked;
  if (str(raw.verifiedAt)) entry.verifiedAt = str(raw.verifiedAt);
  if (typeof raw.stale === "boolean") entry.stale = raw.stale;
  // —— 文件夹白名单：代表自己记标题与成员表，成员只记归属与归位参照 ——
  if (isFolder) {
    const title = cleanFolderTitle(raw.stackTitle);
    if (title) entry.stackTitle = title;
    // 收起是文件夹的默认姿态：只有明确写 false 才当摊开。
    entry.collapsed = raw.collapsed !== false;
    entry.memberIds = Array.isArray(raw.memberIds)
      ? [...new Set(raw.memberIds.filter((id) => typeof id === "string" && idSet.has(id)))]
      : [];
    entry.fanLayout = STACK_FAN_LAYOUTS.includes(raw.fanLayout) ? raw.fanLayout : "grid";
    // 分组一键收成的文件夹记一枚来源标记 + 原分组快照，方便双向还原；普通成叠不写。
    if (raw.packedFromGroup === true) {
      entry.packedFromGroup = true;
      const originGroup = normalizeOriginGroup(raw.originGroup);
      if (originGroup) entry.originGroup = originGroup;
    }
    // 用户主动新建 / 清空 / 全部弹出的空文件夹：0 成员也长期留在盘上，不被自净误删。
    if (raw.explicitEmpty === true) entry.explicitEmpty = true;
    // V14：文件夹 18 色调色同步在 meta.color（与代表节点官方 color 字段同值），只认白名单色值。
    const folderColor = str(raw.color).trim();
    if (folderColor && isWheelColor(folderColor)) entry.color = folderColor;
    // V07：文件夹内置图标只认白名单 id，非法值直接清洗不落盘。
    const folderIcon = normalizeFolderIcon(raw.folderIcon);
    if (folderIcon) entry.folderIcon = folderIcon;
    // V08：手拖过的成员坐标重开保留；只认当前成员表里的 id，脏条目清洗掉。
    const memberShelfPos = normalizeMemberShelfPos(raw.memberShelfPos);
    if (memberShelfPos) {
      const clean = {};
      for (const memberId of entry.memberIds) {
        if (memberShelfPos[memberId]) clean[memberId] = memberShelfPos[memberId];
      }
      if (Object.keys(clean).length) entry.memberShelfPos = clean;
    }
  }
  if (typeof raw.stackId === "string" && raw.stackId && idSet.has(raw.stackId)) {
    entry.stackId = raw.stackId;
    // 归属、序位与归位参照是一套：叠 ID 没留下，剩下两个键也不该单独挂着。
    const rawOrder = raw.stackOrder;
    if (typeof rawOrder === "number" && Number.isFinite(rawOrder)) {
      entry.stackOrder = Math.trunc(rawOrder);
    }
    const originPos = normalizeOriginPos(raw.originPos);
    if (originPos) entry.originPos = originPos;
  }
  return entry;
}

function edgeMetaEntry(raw) {
  const entry = { route: ROUTES.includes(raw.route) ? raw.route : "ortho" };
  if (EDGE_SEMANTICS.includes(raw.semantic)) entry.semantic = raw.semantic;
  if (EDGE_STRENGTHS.includes(raw.strength)) entry.strength = raw.strength;
  return entry;
}

/**
 * 就地清掉牌堆的死链：指向不存在的叠的成员标记、成员表全空的叠代表。
 * 只动元数据，不碰画布节点的坐标与尺寸；一层套一层的脏数据靠循环收敛。
 */
export function pruneStackMeta(nodesMeta) {
  if (!nodesMeta || typeof nodesMeta !== "object") return nodesMeta;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, entry] of Object.entries(nodesMeta)) {
      if (!entry || typeof entry !== "object") continue;
      if (isStackEntry({ nodesMeta }, id)) {
        const members = (Array.isArray(entry.memberIds) ? entry.memberIds : [])
          .filter((memberId) => memberId !== id && nodesMeta[memberId]);
        if (members.length !== (entry.memberIds || []).length) {
          entry.memberIds = members;
          changed = true;
        }
        if (!members.length && entry.explicitEmpty !== true) {
          // 只清理旧版「无成员且非用户空建」的孤立代表卡；显式空夹 0 成员也保留。
          delete nodesMeta[id];
          changed = true;
        }
        continue;
      }
      if (!entry.stackId) continue;
      if (!isStackEntry({ nodesMeta }, entry.stackId)) {
        delete entry.stackId;
        delete entry.stackOrder;
        delete entry.originPos;
        changed = true;
      }
    }
  }
  return nodesMeta;
}

/**
 * 空叠的代表卡跟着退场：只剩一张没有成员的叠牌留着，等于在画布上留一块不能用的占位。
 * 判定只读两份元数据（盘上的原文 + 校正后的干净版），不碰任何成员的坐标与尺寸。
 */
export function pruneGhostStackNodes(canvasObj, rawMetaObj, cleanMetaObj) {
  const nodes = Array.isArray(canvasObj?.nodes) ? canvasObj.nodes : [];
  const edges = Array.isArray(canvasObj?.edges) ? canvasObj.edges : [];
  const rawNodes = rawMetaObj && typeof rawMetaObj.nodesMeta === "object" && rawMetaObj.nodesMeta
    ? rawMetaObj.nodesMeta
    : {};
  const cleanNodes = cleanMetaObj && typeof cleanMetaObj.nodesMeta === "object" && cleanMetaObj.nodesMeta
    ? cleanMetaObj.nodesMeta
    : {};
  const ghostIds = new Set(
    nodes
      .filter((node) => {
        const rawEntry = rawNodes[node.id];
        const isFolder = rawEntry && (rawEntry.container === "folder" || rawEntry.role === "stack");
        return isFolder && !cleanNodes[node.id];
      })
      .map((node) => node.id),
  );
  if (!ghostIds.size) return { nodes, edges, removedIds: [] };
  return {
    nodes: nodes.filter((node) => !ghostIds.has(node.id)),
    edges: edges.filter((edge) => !ghostIds.has(edge.fromNode) && !ghostIds.has(edge.toNode)),
    removedIds: [...ghostIds],
  };
}

/**
 * 校对扩展元数据：清掉已不在画布内的孤立节点/连线 ID，补全默认结构。
 * 版本 1 的老文件读进来后原样接住旧字段，再补成版本 2，不丢任何人的手写状态。
 * 每次加载与保存前都跑一次，保证样式与内容始终对齐。
 */
/**
 * 视口归一：只收 { zoom, x, y, w, h } 五个有限数，zoom 必须大于 0。
 * 旧数据只有 { x, y, zoom } 时照样接住，w / h 缺省补 0；不合法返回 null，不写脏字段。
 */
export function normalizeViewport(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const zoom = Number(raw.zoom);
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (![zoom, x, y].every(Number.isFinite) || zoom <= 0) return null;
  const w = Number(raw.w);
  const h = Number(raw.h);
  return {
    zoom,
    x,
    y,
    w: Number.isFinite(w) && w >= 0 ? w : 0,
    h: Number.isFinite(h) && h >= 0 ? h : 0,
  };
}

/** 画布真实可用的缩放上下限：与 ReactFlow 的 minZoom / maxZoom 对齐。 */
export const VIEWPORT_ZOOM_MIN = 0.12;
export const VIEWPORT_ZOOM_MAX = 2;
/** 合法平移量的上限（屏幕像素）：超过这个量级只可能是过期 / 损坏数据，不当作可还原视口。 */
export const VIEWPORT_TRANSLATE_LIMIT = 200000;

/**
 * 视口合法性兜底（重载还原前必过）：在 normalizeViewport 基础上把缩放夹进可用档位，
 * 并把离谱平移判为 null，让调用方回退全览；避免过期 localStorage / 侧车视口把全部节点甩到屏外。
 */
export function sanitizeViewport(raw, options = {}) {
  const vp = normalizeViewport(raw);
  if (!vp) return null;
  const rawMin = Number(options.minZoom);
  const rawMax = Number(options.maxZoom);
  const minZoom = Number.isFinite(rawMin) && rawMin > 0 ? rawMin : VIEWPORT_ZOOM_MIN;
  const maxZoom = Number.isFinite(rawMax) && rawMax >= minZoom ? rawMax : VIEWPORT_ZOOM_MAX;
  if (Math.abs(vp.x) > VIEWPORT_TRANSLATE_LIMIT || Math.abs(vp.y) > VIEWPORT_TRANSLATE_LIMIT) return null;
  return {
    ...vp,
    zoom: Math.min(maxZoom, Math.max(minZoom, vp.zoom)),
  };
}

/** 选中节点 ID 列表归一：去空白、去重，只留字符串；不是数组返回 null。 */
export function normalizeSelection(raw) {
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function isPlainJsonObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 顶层 extensions 命名空间：逐键保留值为纯 JSON 对象的扩展（如后续 L1 的 problem-harness）。
 * 不按节点/连线 ID 清理，不认识的命名空间也原样带着；为空或非法时返回 null，不凭空写字段。
 */
export function normalizeExtensions(raw) {
  if (!isPlainJsonObject(raw)) return null;
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !isPlainJsonObject(value)) continue;
    try {
      out[key] = JSON.parse(JSON.stringify(value));
    } catch {
      // 含循环引用等非纯 JSON 值的扩展单独跳过，不拖垮整张画布。
    }
  }
  return Object.keys(out).length ? out : null;
}

const THEME_VAR_KEY_RE = /^--[a-z0-9-]+$/i;
const THEME_VALUE_BAD_RE = /[;{}<>\n\r]|url\s*\(|expression\s*\(|javascript:|@import/i;
const PURE_WHITE_HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function isPureWhiteMetaText(text) {
  const value = String(text ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const hex = value.match(PURE_WHITE_HEX_RE);
  if (hex) {
    const body = hex[1];
    const six = body.length <= 4
      ? body.slice(0, 3).split("").map((ch) => ch + ch).join("")
      : body.slice(0, 6);
    return six === "ffffff";
  }
  if (value === "white") return true;
  const rgb = value.match(/^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*[0-9.]+%?)?\s*\)$/);
  if (!rgb) return false;
  const white = (raw) => (String(raw).endsWith("%") ? Number.parseFloat(raw) >= 100 : Number.parseFloat(raw) >= 255);
  return white(rgb[1]) && white(rgb[2]) && white(rgb[3]);
}

function cleanThemeOverrideMap(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (key === "light" || key === "dark") {
      const nested = cleanThemeOverrideMap(value);
      if (Object.keys(nested).length) out[key] = nested;
      continue;
    }
    if (!THEME_VAR_KEY_RE.test(key) || typeof value !== "string") continue;
    const text = value.trim();
    if (!text || text.length > 240) continue;
    if (THEME_VALUE_BAD_RE.test(text)) continue;
    if (isPureWhiteMetaText(text)) continue;
    out[key] = text;
  }
  return out;
}

/** 外观覆写随画布侧车 meta.themeOverrides 留存：键与值都走白名单，空表返回 null。 */
export function normalizeThemeOverrides(raw) {
  const clean = cleanThemeOverrideMap(raw);
  return Object.keys(clean).length ? clean : null;
}

/**
 * 文件夹图标切换计划（纯函数）：只产出新的 meta，不改原对象。
 * 合法图标（或空串=恢复标准）才生效；未知 id 视为无效，不写脏值。
 */
export function planFolderIconSet(metaObj, options = {}) {
  const meta = metaObj && typeof metaObj === "object" ? metaObj : {};
  const nodesMeta = meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const stackId = str(options.stackId).trim();
  const rawIcon = options.icon;
  const invalid = typeof rawIcon === "string" && Boolean(rawIcon.trim()) && !normalizeFolderIcon(rawIcon);
  if (!stackId || !isStackEntry({ nodesMeta }, stackId)) {
    return { ok: false, changed: false, invalid: Boolean(invalid), icon: "", meta };
  }
  const entry = nodesMeta[stackId] || {};
  const prev = normalizeFolderIcon(entry.folderIcon);
  if (invalid) {
    return { ok: false, changed: false, invalid: true, icon: prev, meta };
  }
  const next = normalizeFolderIcon(rawIcon);
  if (next === prev) return { ok: true, changed: false, invalid: false, icon: prev, meta };
  const nextEntry = { ...entry };
  if (next) nextEntry.folderIcon = next;
  else delete nextEntry.folderIcon;
  return {
    ok: true,
    changed: true,
    invalid: false,
    icon: next,
    meta: { ...meta, nodesMeta: { ...nodesMeta, [stackId]: nextEntry } },
  };
}

/**
 * 校对扩展元数据：清掉已不在画布内的孤立节点/连线 ID，补全默认结构。
 * 版本 1 的老文件读进来后原样接住旧字段，再补成版本 2，不丢任何人的手写状态。
 * 每次加载与保存前都跑一次，保证样式与内容始终对齐。
 */
export function reconcileMeta(canvasObj, metaObj) {
  const canvas = cleanStandardCanvas(canvasObj);
  // V15：先做旧 DSL 标注迁移，旧键（dslAnnotations / annotationsDsl / legacyAnnotations 等）
  // 在进入白名单校对前就并入 annotations[]，避免校对只留白名单字段时把老标注悄悄丢掉。
  const src = migrateLegacyDslAnnotations(metaObj && typeof metaObj === "object" ? metaObj : {});
  const rawNodes = src.nodesMeta && typeof src.nodesMeta === "object" ? src.nodesMeta : {};
  const rawEdges = src.edgesMeta && typeof src.edgesMeta === "object" ? src.edgesMeta : {};
  const idSet = new Set(canvas.nodes.map((n) => n.id));

  const nodesMeta = {};
  for (const node of canvas.nodes) {
    const raw = rawNodes[node.id];
    if (!raw || typeof raw !== "object") continue;
    nodesMeta[node.id] = nodeMetaEntry(node, raw, idSet);
  }
  // 牌堆自净：成员全没了的叠、指向不存在叠的成员标记，都在校正时一并清掉。
  pruneStackMeta(nodesMeta);

  const edgesMeta = {};
  for (const edge of canvas.edges) {
    const raw = rawEdges[edge.id];
    if (!raw || typeof raw !== "object") continue;
    edgesMeta[edge.id] = edgeMetaEntry(raw);
  }

  const usedProposalIds = new Set();
  const proposals = (Array.isArray(src.proposals) ? src.proposals : [])
    .map((raw) => normalizeProposal(raw, idSet, usedProposalIds))
    .filter(Boolean);

  const usedPendingIds = new Set();
  const pendingOps = (Array.isArray(src.pendingOps) ? src.pendingOps : [])
    .map((raw) => normalizePendingOp(raw, usedPendingIds))
    .filter(Boolean);

  const annotations = (Array.isArray(src.annotations) ? src.annotations : [])
    .map(normalizeAnnotation)
    .filter(Boolean)
    .map((ann) => {
      if (!ann.stackId || isStackEntry({ nodesMeta }, ann.stackId)) return ann;
      // 归属的文件夹已经不在清理后的元数据里：清掉 stackId，让笔画回到画布可见。
      const next = { ...ann };
      delete next.stackId;
      return next;
    });

  const permissionMode = normalizePermissionMode(src.permissionMode);

  const out = {
    version: META_VERSION,
    permissionMode,
    nodesMeta,
    edgesMeta,
    proposals,
    pendingOps,
    annotations,
  };
  // 收口痕迹只在真填过时才带出来：空白画布不凭空多两个字段。
  if (str(src.verifiedAt)) out.verifiedAt = str(src.verifiedAt);
  if (str(src.knowledgeCardPath)) out.knowledgeCardPath = str(src.knowledgeCardPath);
  // 分区映射是可选白名单：画布没自己声明，就不替它写进干净元数据。
  const zoneMap = normalizeZoneMap(src.zoneMap);
  if (zoneMap) out.zoneMap = zoneMap;
  // 扩展命名空间原样保留（未知键也不按孤立节点误删），为空时不写。
  const extensions = normalizeExtensions(src.extensions);
  if (extensions) out.extensions = extensions;
  // V07：外观 token 覆写可随画布侧车留存，导出时一起带走；非法值清洗，空表不落字段。
  const themeOverrides = normalizeThemeOverrides(src.themeOverrides);
  if (themeOverrides) out.themeOverrides = themeOverrides;
  // 视图态只存画布旁的 .canvas.meta.json，绝不写进 .canvas 官方键；
  // 空视口与空选中不落字段，选中 ID 必须仍存在于当前画布。
  const viewport = normalizeViewport(src.viewport);
  if (viewport) out.viewport = viewport;
  const selection = normalizeSelection(src.selection);
  if (selection) {
    const picked = selection.filter((id) => idSet.has(id));
    if (picked.length) out.selection = picked;
  }
  return out;
}

// —— 牌堆收拢 / 拆散：纯函数，服务端与界面共用同一套判定 ——

/** 牌堆操作被拒时抛的错误：措辞直接给人看，不裹技术栈。 */
export class StackOpError extends Error {
  constructor(message) {
    super(message);
    this.name = "StackOpError";
  }
}

/** 取节点；不存在或 ID 为空就抛出可读错误。 */
function requireNode(canvasObj, id, action) {
  const key = str(id).trim();
  if (!key) throw new StackOpError(`（${action}）缺少节点 ID`);
  const node = getNode(canvasObj, key);
  if (!node) throw new StackOpError(`（${action}）找不到节点：${key}`);
  return node;
}

/** 成员校验：必须真实存在、不能是分组框、不能是问题卡、不能是锁定卡、不能是另一叠的代表。 */
function requirePlainMember(canvasObj, meta, id, action) {
  const node = requireNode(canvasObj, id, action);
  if (node.type === "group") {
    throw new StackOpError(`（${action}）分组框不能收进牌堆：${id}`);
  }
  const entry = meta && meta.nodesMeta ? meta.nodesMeta[node.id] : null;
  if (entry && entry.role === "problem") {
    throw new StackOpError(`（${action}）问题卡是画布起点（problem），受保护不能收进普通文件夹：${id}`);
  }
  // 锁定卡物理拒写：不论走成叠还是叠入，锁住的卡都不得被静默收进文件夹。
  if (entry && entry.locked === true) {
    throw new StackOpError(`（${action}）已锁定的卡片不能收进文件夹，请先解锁：${id}`);
  }
  if (isStackEntry(meta, node.id)) {
    throw new StackOpError(`（${action}）牌堆不能再套进另一个牌堆：${id}`);
  }
  return node;
}

/** 成员原本摆在哪：优先用已有归位参照，其次取画布上的真实坐标。 */
function originPosOf(node, entry) {
  if (entry && entry.originPos) return { ...entry.originPos };
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

function withCleanStackId(entry) {
  const next = { ...(entry || {}) };
  delete next.stackId;
  delete next.stackOrder;
  delete next.originPos;
  return next;
}

/**
 * 成叠计划：只产出一张轻量代表卡与一串元数据改动，绝不碰任何成员的原生坐标与尺寸。
 * 代表尺寸沿用首成员，位置取成员外接框的左上角，保证叠卡出现在肉眼能找到的地方。
 * @returns {{
 *   stackId: string, title: string, memberIds: string[], nodes: Array<object>,
 *   nodesMeta: Record<string, object>, addedNodeIds: string[]
 * }}
 */
export function planStack(canvasObj, metaObj, options = {}) {
  const canvas = { nodes: canvasObj.nodes || [], edges: canvasObj.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  if (!meta.nodesMeta) meta.nodesMeta = {};
  const wanted = Array.isArray(options.memberIds) ? options.memberIds.map((id) => str(id).trim()).filter(Boolean) : [];
  const memberIds = [...new Set(wanted)];
  if (memberIds.length < 2) {
    throw new StackOpError("（stack）牌堆至少要收 2 张卡：一张不成为叠");
  }
  const stackId = str(options.stackId).trim() || newId();
  if (getNode(canvas, stackId) || meta.nodesMeta[stackId]) {
    throw new StackOpError(`（stack）这个叠 ID 已被占用：${stackId}`);
  }
  if (memberIds.includes(stackId)) {
    throw new StackOpError("（stack）成员表里不能包含叠自己的 ID");
  }
  const claimed = [];
  for (const id of memberIds) {
    const node = requirePlainMember(canvas, meta, id, "stack");
    const entry = meta.nodesMeta[id] || {};
    if (entry.stackId) {
      throw new StackOpError(`（stack）这张卡已经在叠里：${id}。先在原来的叠里移出，再收进新叠`);
    }
    claimed.push(node);
  }
  const first = claimed[0];
  let minX = Infinity;
  let minY = Infinity;
  for (const node of claimed) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
  }
  const title = cleanFolderTitle(options.stackTitle)
    || folderTitleFromText(first.text || first.label || first.file)
    || "未命名牌堆";
  const rep = createTextNode({
    id: stackId,
    x: Number.isFinite(minX) ? minX : first.x,
    y: Number.isFinite(minY) ? minY : first.y,
    width: first.width,
    height: first.height,
    text: title,
  });
  const nodesMeta = {};
  nodesMeta[stackId] = {
    container: "folder",
    stackTitle: title,
    collapsed: options.collapsed !== false,
    memberIds,
    fanLayout: STACK_FAN_LAYOUTS.includes(options.fanLayout) ? options.fanLayout : "grid",
  };
  memberIds.forEach((id, index) => {
    const node = getNode(canvas, id);
    nodesMeta[id] = {
      ...(meta.nodesMeta[id] || {}),
      stackId,
      stackOrder: index,
      originPos: originPosOf(node, meta.nodesMeta[id]),
    };
  });
  return { stackId, title, memberIds, nodes: [rep], nodesMeta, addedNodeIds: [stackId] };
}

/**
 * 把指定的卡加入已有牌堆：追加到成员表末尾，并记下第一次的归位参照。
 * 已经在别的叠里的卡会先被摘掉，绝不让一张卡同时挂两处。
 */
export function planAddToStack(canvasObj, metaObj, options = {}) {
  const canvas = { nodes: canvasObj.nodes || [], edges: canvasObj.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const nodesMeta = meta.nodesMeta || {};
  const stackId = str(options.stackId).trim();
  if (!isStackEntry({ nodesMeta }, stackId)) {
    throw new StackOpError(`（addToStack）这不是一个牌堆：${stackId || "空"}`);
  }
  if (nodesMeta[stackId].locked === true) {
    throw new StackOpError(`（addToStack）这个文件夹已锁定，请先解锁：${stackId}`);
  }
  const nodeId = str(options.nodeId).trim();
  const node = requirePlainMember(canvas, meta, nodeId, "addToStack");
  if (nodeId === stackId) {
    throw new StackOpError("（addToStack）不能把叠自己收进自己");
  }
  const stackEntry = nodesMeta[stackId];
  const members = Array.isArray(stackEntry.memberIds) ? stackEntry.memberIds.filter((id) => id !== nodeId) : [];
  members.push(nodeId);
  const nextMeta = { ...nodesMeta };
  const prev = nodesMeta[nodeId] || {};
  if (prev.stackId && prev.stackId !== stackId) {
    const old = nodesMeta[prev.stackId];
    if (old && Array.isArray(old.memberIds)) {
      nextMeta[prev.stackId] = {
        ...old,
        memberIds: old.memberIds.filter((id) => id !== nodeId),
      };
    }
  }
  nextMeta[stackId] = { ...stackEntry, memberIds: members };
  nextMeta[nodeId] = {
    ...prev,
    stackId,
    stackOrder: members.length - 1,
    originPos: originPosOf(node, prev),
  };
  return { stackId, memberIds: members, nodesMeta: nextMeta };
}

/** 可选落点：只收两个有限数字，其余一律当没给。 */
function normalizeDropPos(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/** 把一张卡移出牌堆：清掉归属与归位参照，原生坐标与尺寸一个字都不动。 */
export function planRemoveFromStack(canvasObj, metaObj, options = {}) {
  const canvas = { nodes: canvasObj.nodes || [], edges: canvasObj.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const nodesMeta = meta.nodesMeta || {};
  const stackId = str(options.stackId).trim();
  if (!isStackEntry({ nodesMeta }, stackId)) {
    throw new StackOpError(`（removeFromStack）这不是一个牌堆：${stackId || "空"}`);
  }
  const nodeId = str(options.nodeId).trim();
  requireNode(canvas, nodeId, "removeFromStack");
  const stackEntry = nodesMeta[stackId];
  const listed = Array.isArray(stackEntry.memberIds) ? stackEntry.memberIds : [];
  if (!listed.includes(nodeId)) {
    throw new StackOpError(`（removeFromStack）这张卡不在这个叠里：${nodeId}`);
  }
  const remaining = listed.filter((id) => id !== nodeId);
  const nextMeta = { ...nodesMeta };
  if (remaining.length) {
    nextMeta[stackId] = { ...stackEntry, memberIds: remaining };
  } else if (stackEntry.explicitEmpty === true) {
    // 用户亲手建 / 清空过的显式空文件夹：最后一张拖出后空夹仍然留着，计数归 0。
    nextMeta[stackId] = { ...stackEntry, memberIds: [], explicitEmpty: true };
  } else {
    // 普通成叠最后一个成员移出后空文件夹不留在画布上：代表卡与元数据一并退场。
    delete nextMeta[stackId];
  }
  nextMeta[nodeId] = withCleanStackId(nodesMeta[nodeId]);
  const out = { stackId, memberIds: remaining, nodesMeta: nextMeta };
  const dropPos = normalizeDropPos(options.dropPos);
  if (dropPos) out.dropPos = dropPos;
  if (!remaining.length && stackEntry.explicitEmpty !== true && getNode(canvas, stackId)) {
    out.removedNodeIds = [stackId];
  }
  return out;
}

/** 拆叠计划：列出要清掉的成员标记与要删除的代表卡，成员原生坐标不动。 */
export function planUnstack(canvasObj, metaObj, options = {}) {
  const canvas = { nodes: canvasObj.nodes || [], edges: canvasObj.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const nodesMeta = meta.nodesMeta || {};
  const stackId = str(options.stackId).trim();
  if (!isStackEntry({ nodesMeta }, stackId)) {
    throw new StackOpError(`（unstack）这不是一个牌堆：${stackId || "空"}`);
  }
  const stackEntry = nodesMeta[stackId];
  const memberIds = (Array.isArray(stackEntry.memberIds) ? stackEntry.memberIds : [])
    .filter((id) => getNode(canvas, id));
  const nextMeta = { ...nodesMeta };
  delete nextMeta[stackId];
  for (const id of memberIds) nextMeta[id] = withCleanStackId(nodesMeta[id]);
  // 归属这个文件夹的手绘笔画一并松绑：清掉 stackId 即回到画布可见。
  const sourceAnnotations = Array.isArray(meta.annotations) ? meta.annotations : [];
  const annotations = sourceAnnotations.map((ann) => {
    if (!ann || ann.stackId !== stackId) return ann;
    const next = { ...ann };
    delete next.stackId;
    return next;
  });
  return {
    stackId,
    memberIds,
    removedNodeIds: getNode(canvas, stackId) ? [stackId] : [],
    nodesMeta: nextMeta,
    annotations,
  };
}

/** 笔画外接框：用来判断它是否落在分组矩形里。 */
function annotationBounds(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points || []) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * 分组一键收成文件夹：把框内可收纳的卡片、图片、文件与手绘笔画收进一张统一文件夹代表卡。
 * 只改元数据与新增代表卡，绝不改动成员原生坐标与连线；问题卡、锁定卡、分组与既有叠一概跳过。
 * @returns {{
 *   stackId: string, title: string, memberIds: string[], packedAnnotationIds: string[],
 *   removedNodeIds: string[], nodes: Array<object>, nodesMeta: Record<string, object>, annotations: Array<object>
 * }}
 */
export function planPackGroupToFolder(canvasObj, metaObj, options = {}) {
  const canvas = { nodes: canvasObj.nodes || [], edges: canvasObj.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const sourceMeta = meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const groupId = str(options.groupId).trim();
  const groupNode = getNode(canvas, groupId);
  if (!groupNode || groupNode.type !== "group") {
    throw new StackOpError(`（packGroupToFolder）这不是一个分组框：${groupId || "空"}`);
  }
  const stackId = str(options.stackId).trim() || newId();
  if (getNode(canvas, stackId) || sourceMeta[stackId]) {
    throw new StackOpError(`（packGroupToFolder）这个文件夹 ID 已被占用：${stackId}`);
  }
  const title = cleanFolderTitle(options.stackTitle)
    || folderTitleFromText(groupNode.label)
    || "未命名文件夹";

  const members = (canvas.nodes || []).filter((node) => {
    if (!node || node.id === groupId) return false;
    if (node.type === "group") return false;
    if (!centerInside(node, groupNode)) return false;
    const entry = sourceMeta[node.id] || {};
    if (isStackEntry({ nodesMeta: sourceMeta }, node.id)) return false;
    if (entry.stackId) return false;
    if (entry.role === "problem") return false;
    if (entry.locked === true) return false;
    return true;
  });
  if (!members.length) {
    throw new StackOpError("（packGroupToFolder）这个分组里还没有可收纳的卡片、图片或文件：先往分组里放几张再收成文件夹");
  }

  const nodesMeta = {};
  for (const [id, entry] of Object.entries(sourceMeta)) {
    if (id === groupId) continue;
    nodesMeta[id] = { ...(entry || {}) };
  }
  members.forEach((node, index) => {
    const prev = sourceMeta[node.id] || {};
    nodesMeta[node.id] = {
      ...prev,
      stackId,
      stackOrder: index,
      originPos: originPosOf(node, prev),
    };
  });
  const first = members[0];
  const width = Math.max(320, 280, Number(first.width) || 0);
  const height = Math.max(200, 176, Number(first.height) || 0);
  const rep = createTextNode({
    id: stackId,
    x: Number.isFinite(Number(groupNode.x)) ? Number(groupNode.x) : first.x,
    y: Number.isFinite(Number(groupNode.y)) ? Number(groupNode.y) : first.y,
    width,
    height,
    text: title,
  });
  const originGroupSnapshot = {
    id: groupId,
    label: str(groupNode.label),
    x: Number(groupNode.x),
    y: Number(groupNode.y),
    width: Number(groupNode.width),
    height: Number(groupNode.height),
  };
  if (str(groupNode.color)) originGroupSnapshot.color = str(groupNode.color);
  nodesMeta[stackId] = {
    container: "folder",
    stackTitle: title,
    collapsed: options.collapsed !== false,
    memberIds: members.map((node) => node.id),
    fanLayout: STACK_FAN_LAYOUTS.includes(options.fanLayout) ? options.fanLayout : "grid",
    packedFromGroup: true,
    originGroup: originGroupSnapshot,
  };

  const packedAnnotationIds = [];
  const annotations = (Array.isArray(meta.annotations) ? meta.annotations : []).map((raw) => {
    const ann = normalizeAnnotation(raw);
    if (!ann) return null;
    if (ann.stackId) return ann;
    const bounds = annotationBounds(ann.points);
    if (!bounds) return ann;
    const fullInside = bounds.x >= groupNode.x
      && bounds.y >= groupNode.y
      && bounds.x + bounds.width <= groupNode.x + groupNode.width
      && bounds.y + bounds.height <= groupNode.y + groupNode.height;
    if (!fullInside && !centerInside(bounds, groupNode)) return ann;
    packedAnnotationIds.push(ann.id);
    return { ...ann, stackId };
  }).filter(Boolean);

  return {
    stackId,
    title,
    memberIds: members.map((node) => node.id),
    packedAnnotationIds,
    removedNodeIds: [groupId],
    nodes: [rep],
    nodesMeta,
    annotations,
  };
}

// —— 持久容器 · V05：新建空夹、就地改名、三动作分离与分组可逆 ——

/** 文件夹动作共用的成员清单：保留声明顺序、去重、只认画布里真实存在的节点。 */
function folderMembersOf(canvasObj, stackEntry, stackId) {
  const listed = Array.isArray(stackEntry.memberIds) ? stackEntry.memberIds : [];
  const seen = new Set();
  const out = [];
  for (const raw of listed) {
    const id = str(raw).trim();
    if (!id || id === stackId || seen.has(id)) continue;
    const node = getNode(canvasObj, id);
    if (!node) continue;
    seen.add(id);
    out.push(node);
  }
  return out;
}

/** 成员归位清单：回 originPos（没有记过就用当前坐标兜底），供调用方原样套回节点。 */
function memberHomeListOf(canvasObj, nodesMeta, stackEntry, stackId) {
  return folderMembersOf(canvasObj, stackEntry, stackId).map((node) => {
    const home = originPosOf(node, nodesMeta[node.id]);
    return { id: node.id, x: home.x, y: home.y, width: home.width, height: home.height };
  });
}

/** 文件夹被弹出 / 清空 / 删除 / 还原时，归属它的手绘笔画回画布可见（只清 stackId，点列与工具不动）。 */
function releaseFolderAnnotations(meta, stackId) {
  const sourceAnnotations = Array.isArray(meta.annotations) ? meta.annotations : [];
  return sourceAnnotations.map((ann) => {
    if (!ann || ann.stackId !== stackId) return ann;
    const next = { ...ann };
    delete next.stackId;
    return next;
  });
}

function requireFolder(canvasObj, metaObj, stackId, action) {
  const canvas = { nodes: canvasObj?.nodes || [], edges: canvasObj?.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const nodesMeta = meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const id = str(stackId).trim();
  if (!isStackEntry({ nodesMeta }, id)) {
    throw new StackOpError(`（${action}）这不是一个文件夹：${id || "空"}`);
  }
  return { canvas, meta, nodesMeta, stackId: id, entry: nodesMeta[id] };
}

/**
 * 新建文件夹计划：允许 0 成员空文件夹长期存在（explicitEmpty: true），只写官方 text 代表节点与元数据。
 */
export function planCreateFolder(canvasObj, metaObj, options = {}) {
  const canvas = { nodes: canvasObj?.nodes || [], edges: canvasObj?.edges || [] };
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const sourceMeta = meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const folderId = str(options.folderId).trim() || newId();
  if (getNode(canvas, folderId) || sourceMeta[folderId]) {
    throw new StackOpError(`（createFolder）这个文件夹 ID 已被占用：${folderId}`);
  }
  const title = cleanFolderTitle(options.title) || DEFAULT_FOLDER_TITLE;
  const x = Number.isFinite(Number(options.x)) ? Number(options.x) : 120;
  const y = Number.isFinite(Number(options.y)) ? Number(options.y) : 120;
  const width = Math.max(280, Number(options.width) || 320);
  const height = Math.max(176, Number(options.height) || 200);
  const node = createTextNode({ id: folderId, x, y, width, height, text: title });
  return {
    stackId: folderId,
    title,
    node,
    nodesMeta: {
      ...sourceMeta,
      [folderId]: {
        container: "folder",
        stackTitle: title,
        collapsed: options.collapsed !== false,
        memberIds: [],
        fanLayout: "grid",
        explicitEmpty: true,
      },
    },
  };
}

/** 就地改名计划：写入 meta 的 stackTitle；空名自动回落「新建文件夹」，旧标题不影响回落值。 */
export function planRenameStack(metaObj, options = {}) {
  const meta = metaObj && typeof metaObj === "object" ? metaObj : { nodesMeta: {} };
  const nodesMeta = meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const stackId = str(options.stackId).trim();
  if (!isStackEntry({ nodesMeta }, stackId)) {
    throw new StackOpError(`（renameStack）这不是一个文件夹：${stackId || "空"}`);
  }
  const title = cleanFolderTitle(options.title) || DEFAULT_FOLDER_TITLE;
  return {
    stackId,
    title,
    nodesMeta: { ...nodesMeta, [stackId]: { ...nodesMeta[stackId], stackTitle: title } },
  };
}

/**
 * 动作一 · Eject All（全部弹出回原位）：
 * 所有成员回到各自 originPos（精确落位，误差 <= 1px），清掉 stackId / stackOrder / originPos；
 * 文件夹本体留作显式空夹（计数 0，不被自净误删）；归属笔画松绑回画布。一步可撤销。
 */
export function planEjectAll(canvasObj, metaObj, options = {}) {
  const { canvas, meta, nodesMeta, stackId, entry } = requireFolder(canvasObj, metaObj, options.stackId, "ejectAll");
  const members = memberHomeListOf(canvas, nodesMeta, entry, stackId);
  const nextMeta = { ...nodesMeta };
  for (const member of members) nextMeta[member.id] = withCleanStackId(nodesMeta[member.id]);
  nextMeta[stackId] = { ...entry, collapsed: true, memberIds: [], explicitEmpty: true };
  return {
    stackId,
    action: "ejectAll",
    title: cleanFolderTitle(entry.stackTitle),
    memberIds: members.map((member) => member.id),
    members,
    keptFolder: true,
    removedNodeIds: [],
    nodesMeta: nextMeta,
    annotations: releaseFolderAnnotations(meta, stackId),
  };
}

/**
 * 动作二 · 清空文件夹：只移除成员归属关系，成员保持在各自当前画布坐标（不搬动），
 * 文件夹本体作为空夹保留、计数归 0；一步可撤销。
 */
export function planClearFolder(canvasObj, metaObj, options = {}) {
  const { canvas, meta, nodesMeta, stackId, entry } = requireFolder(canvasObj, metaObj, options.stackId, "clearFolder");
  const members = folderMembersOf(canvas, entry, stackId);
  const nextMeta = { ...nodesMeta };
  for (const node of members) nextMeta[node.id] = withCleanStackId(nodesMeta[node.id]);
  nextMeta[stackId] = { ...entry, collapsed: true, memberIds: [], explicitEmpty: true };
  return {
    stackId,
    action: "clear",
    title: cleanFolderTitle(entry.stackTitle),
    memberIds: members.map((node) => node.id),
    keptFolder: true,
    removedNodeIds: [],
    nodesMeta: nextMeta,
    annotations: releaseFolderAnnotations(meta, stackId),
  };
}

/**
 * 动作三 · 删除文件夹：仅移除文件夹本身（代表卡与成员记录退场），成员按 originPos 回到画布原位；
 * 归属笔画松绑回画布。绝不静默调用：界面先确认，确认后入历史栈，一步撤销整体还原。
 */
export function planDeleteFolder(canvasObj, metaObj, options = {}) {
  const { canvas, meta, nodesMeta, stackId, entry } = requireFolder(canvasObj, metaObj, options.stackId, "deleteFolder");
  const members = memberHomeListOf(canvas, nodesMeta, entry, stackId);
  const nextMeta = { ...nodesMeta };
  delete nextMeta[stackId];
  for (const member of members) nextMeta[member.id] = withCleanStackId(nodesMeta[member.id]);
  return {
    stackId,
    action: "delete",
    title: cleanFolderTitle(entry.stackTitle),
    memberIds: members.map((member) => member.id),
    members,
    keptFolder: false,
    removedNodeIds: getNode(canvas, stackId) ? [stackId] : [],
    nodesMeta: nextMeta,
    annotations: releaseFolderAnnotations(meta, stackId),
  };
}

/**
 * 分组 ↔ 文件夹双向可逆：把由分组框收成的文件夹还原成原分组框。
 * 精确恢复原 group 节点（id / label / x / y / width / height / color），成员原生坐标与数量不变；
 * 原文件夹代表卡与元数据彻底退场（无残留空分组、无残留代表卡）；撤销 / 重做由调用方历史栈负责。
 */
export function planUnpackFolderToGroup(canvasObj, metaObj, options = {}) {
  const { canvas, meta, nodesMeta, stackId, entry } = requireFolder(canvasObj, metaObj, options.stackId, "unpackFolderToGroup");
  const originGroup = normalizeOriginGroup(entry.originGroup);
  if (entry.packedFromGroup !== true || !originGroup) {
    throw new StackOpError("（unpackFolderToGroup）这个文件夹不是从分组框收成的，不能还原成分组");
  }
  if (getNode(canvas, originGroup.id) || (nodesMeta[originGroup.id] && originGroup.id !== stackId)) {
    throw new StackOpError(`（unpackFolderToGroup）原分组 ID 已被占用：${originGroup.id}`);
  }
  const members = memberHomeListOf(canvas, nodesMeta, entry, stackId);
  const groupRaw = {
    id: originGroup.id,
    type: "group",
    x: originGroup.x,
    y: originGroup.y,
    width: originGroup.width,
    height: originGroup.height,
    label: originGroup.label,
  };
  if (originGroup.color) groupRaw.color = originGroup.color;
  const group = normalizeNode(groupRaw);
  const nextMeta = { ...nodesMeta };
  delete nextMeta[stackId];
  for (const member of members) nextMeta[member.id] = withCleanStackId(nodesMeta[member.id]);
  nextMeta[group.id] = { archiveTier: "open" };
  return {
    stackId,
    action: "unpackToGroup",
    title: cleanFolderTitle(entry.stackTitle),
    groupId: group.id,
    group,
    memberIds: members.map((member) => member.id),
    members,
    keptFolder: false,
    removedNodeIds: getNode(canvas, stackId) ? [stackId] : [],
    nodesMeta: nextMeta,
    annotations: releaseFolderAnnotations(meta, stackId),
  };
}

/**
 * 纯函数：统一写入守卫的人机判定，不碰磁盘。
 * 三道闸一次查完：锁卡（任何通道都不可碰锁定节点）、问题卡保护（机器人不得改写/移动/删除、
 * 也不得收进文件夹）、需确认档（机器人不能直接改写或删除人类卡，先出提案）。
 * 自动档下机器人可写非锁定、非问题卡；仍需可撤销，不得解锁、切权限、替人拍板或自批提案（由服务端拦截）。
 * 返回被拦下的 id 清单，由调用方决定报错措辞与日志。
 */
export function judgeWrite({
  actor = "ai",
  mode = "confirm",
  targetIds = [],
  existingIds = new Set(),
  nodesMeta = {},
} = {}) {
  const ids = [...new Set((Array.isArray(targetIds) ? targetIds : []).filter(Boolean))];
  const effectiveMode = normalizePermissionMode(mode);
  const metaOf = (id) => (nodesMeta && nodesMeta[id] && typeof nodesMeta[id] === "object" ? nodesMeta[id] : {});
  const lockedIds = ids.filter((id) => metaOf(id).locked === true);
  // 问题卡是画布起点：机器人任何权限档下都不得改写、移动、删除或收进文件夹。
  const problemBlocked = actor !== "human" ? ids.filter((id) => metaOf(id).role === "problem") : [];
  // 机器人自建的未锁、未被人改过的草稿卡：允许增量修订与移动，不按拦截卡处理。
  const robotDraft = (id) => {
    const entry = metaOf(id);
    const kind = entry.origin && typeof entry.origin === "object" ? entry.origin.kind : "";
    return (kind === "robot" || kind === "ai") && entry.locked !== true && entry.humanEdited !== true;
  };
  const confirmBlocked = actor !== "human" && effectiveMode === "confirm"
    ? ids.filter((id) => existingIds && typeof existingIds.has === "function" && existingIds.has(id) && !robotDraft(id))
    : [];
  return {
    ids,
    lockedIds,
    problemBlocked,
    confirmBlocked,
    // 兼容旧调用点的字段名：smartBlocked 与 confirmBlocked 同义，stepBlocked 恒为空数组。
    smartBlocked: confirmBlocked,
    stepBlocked: [],
  };
}

export function getNode(canvasObj, id) {
  return (canvasObj.nodes || []).find((n) => n.id === id) || null;
}

export function getEdge(canvasObj, id) {
  return (canvasObj.edges || []).find((e) => e.id === id) || null;
}

/** 按 ID 合并更新节点；未提供的字段保持原值。 */
export function upsertNode(canvasObj, patch) {
  if (!canvasObj.nodes) canvasObj.nodes = [];
  const id = str(patch && patch.id);
  const index = id ? canvasObj.nodes.findIndex((n) => n.id === id) : -1;
  const merged = { ...(index >= 0 ? canvasObj.nodes[index] : {}), ...(patch || {}) };
  if (!merged.id) merged.id = newId();
  const node = normalizeNode(merged);
  if (!node) throw new Error("节点结构不合法：type 必须是 text/file/link/group");
  if (index >= 0) canvasObj.nodes[index] = node;
  else canvasObj.nodes.push(node);
  return node;
}

export function upsertEdge(canvasObj, patch) {
  if (!canvasObj.edges) canvasObj.edges = [];
  const ids = new Set((canvasObj.nodes || []).map((n) => n.id));
  const id = str(patch && patch.id);
  const index = id ? canvasObj.edges.findIndex((e) => e.id === id) : -1;
  const merged = { ...(index >= 0 ? canvasObj.edges[index] : {}), ...(patch || {}) };
  if (!merged.id) merged.id = newId();
  const edge = normalizeEdge(merged, ids);
  if (!edge) throw new Error("连线结构不合法：两端节点必须存在");
  if (index >= 0) canvasObj.edges[index] = edge;
  else canvasObj.edges.push(edge);
  return edge;
}

/** 删除节点并连带删除挂在它上面的连线。 */
export function removeNodes(canvasObj, ids) {
  const drop = new Set((ids || []).filter(Boolean));
  if (!drop.size) return { removedNodes: [], removedEdges: [] };
  const removedNodes = (canvasObj.nodes || []).filter((n) => drop.has(n.id)).map((n) => n.id);
  canvasObj.nodes = (canvasObj.nodes || []).filter((n) => !drop.has(n.id));
  const removedEdges = [];
  canvasObj.edges = (canvasObj.edges || []).filter((e) => {
    if (drop.has(e.fromNode) || drop.has(e.toNode)) {
      removedEdges.push(e.id);
      return false;
    }
    return true;
  });
  return { removedNodes, removedEdges };
}

export function removeEdges(canvasObj, ids) {
  const drop = new Set((ids || []).filter(Boolean));
  const removedEdges = (canvasObj.edges || []).filter((e) => drop.has(e.id)).map((e) => e.id);
  canvasObj.edges = (canvasObj.edges || []).filter((e) => !drop.has(e.id));
  return { removedEdges };
}

// —— 常用节点工厂 ——

export function createTextNode(opts = {}) {
  return normalizeNode({
    type: "text",
    x: num(opts.x, 0),
    y: num(opts.y, 0),
    width: Math.max(120, num(opts.width, 360)),
    height: Math.max(80, num(opts.height, 200)),
    text: str(opts.text),
    color: opts.color,
    id: opts.id,
  });
}

export function createGroupNode(opts = {}) {
  return normalizeNode({
    type: "group",
    x: num(opts.x, 0),
    y: num(opts.y, 0),
    width: Math.max(200, num(opts.width, 620)),
    height: Math.max(200, num(opts.height, 640)),
    label: str(opts.label),
    color: opts.color,
    id: opts.id,
  });
}

export function createFileNode(opts = {}) {
  return normalizeNode({
    type: "file",
    x: num(opts.x, 0),
    y: num(opts.y, 0),
    width: Math.max(1, num(opts.width, 360)),
    height: Math.max(1, num(opts.height, 260)),
    file: str(opts.file),
    subpath: opts.subpath,
    color: opts.color,
    id: opts.id,
  });
}

export function createEdge(opts = {}) {
  return normalizeEdge({
    id: opts.id,
    fromNode: opts.fromNode,
    toNode: opts.toNode,
    fromSide: opts.fromSide,
    toSide: opts.toSide,
    fromEnd: opts.fromEnd,
    toEnd: opts.toEnd,
    color: opts.color,
    label: str(opts.label),
  });
}

/** 中心点是否落在矩形内。 */
export function centerInside(node, rect) {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  return cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height;
}

/** 取某分组框内的非分组节点。 */
export function nodesInGroup(canvasObj, groupId) {
  const group = getNode(canvasObj, groupId);
  if (!group || group.type !== "group") return [];
  return (canvasObj.nodes || []).filter((n) => n.type !== "group" && centerInside(n, group));
}

/** 矩形框选的节点（按中心点判定），可排除分组。 */
export function nodesInRect(canvasObj, rect, { includeGroups = false } = {}) {
  return (canvasObj.nodes || []).filter((n) => {
    if (!includeGroups && n.type === "group") return false;
    return centerInside(n, rect);
  });
}

/** 全部节点的外接矩形。 */
export function canvasBounds(canvasObj) {
  const nodes = canvasObj.nodes || [];
  if (!nodes.length) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** FNV-1a 32 位哈希，用于侦探比对节点内容是否变过。 */
export function hashText(input) {
  let h = 0x811c9dc5;
  const s = String(input ?? "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** 画布概况，服务端与界面共用。 */
export function makeSummary(canvasObj) {
  const nodes = canvasObj.nodes || [];
  const edges = canvasObj.edges || [];
  const groups = nodes.filter((n) => n.type === "group");
  const texts = nodes.filter((n) => n.type === "text");
  const files = nodes.filter((n) => n.type === "file");
  const chars = texts.reduce((sum, n) => sum + (n.text || "").length, 0);
  return {
    nodeCount: nodes.length,
    edgeCount: edges.length,
    groupCount: groups.length,
    textCount: texts.length,
    fileCount: files.length,
    totalChars: chars,
    cards: nodes.length - groups.length,
  };
}

/** 安全解析 .canvas 文本。 */
export function parseCanvas(text) {
  if (!text || !String(text).trim()) return { nodes: [], edges: [] };
  const data = JSON.parse(String(text));
  return cleanStandardCanvas(data);
}

// —— 收口校验：占位内容与版本号 ——

/** 只写了这些词，等于没写：单独出现即视为占位。 */
const PLACEHOLDER_WORDS = Object.freeze([
  "待补充", "待完善", "待核实", "待补", "待定", "待填", "待写", "占位",
  "todo", "tbd", "fixme", "n/a", "none", "null",
  "测试", "测试一下", "test", "tests", "123", "111",
]);

/**
 * 纯函数：判断一段文字是不是空白或敷衍占位。
 * 返回空串表示可以收下；返回非空字符串就是命中原因，直接给界面与服务端共用。
 */
export function findPlaceholderHit(text) {
  const raw = String(text ?? "");
  const compact = raw.replace(/\s+/gu, "");
  if (!compact) return "空白";
  if (/^[\p{P}\p{S}]+$/u.test(compact)) return "只有标点或符号，没有实际内容";
  const core = compact.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "");
  if (!core) return "只有标点或符号，没有实际内容";
  const lower = core.toLowerCase();
  for (const word of PLACEHOLDER_WORDS) {
    if (lower === word) return `只写了「${core}」这类占位内容`;
  }
  if (/^x{3,}$/.test(lower)) return "只写了连续 x 的占位内容";
  const effective = compact.replace(/[\p{P}\p{S}]/gu, "");
  if (Array.from(effective).length < 2) return "有效内容太短，至少写两个有意义的字";
  return "";
}

/** 解析版本号：v1.0 / 1.0 / 空值（按 v1.0 计），返回整数分量的拆解结果。 */
export function parseCardVersion(version) {
  const text = String(version ?? "").trim();
  const hit = text.match(/^v?(\d+)\.(\d+)$/i);
  if (!hit) return { major: 1, minor: 0, label: "v1.0" };
  const major = Number(hit[1]);
  const minor = Number(hit[2]);
  return { major, minor, label: `v${major}.${minor}` };
}

/** 次版本号严格 +0.1：用整数分量计算，绕开浮点尾数误差。 */
export function nextMinorVersion(version) {
  const parsed = parseCardVersion(version);
  const code = parsed.major * 100 + parsed.minor + 1;
  return `v${Math.floor(code / 100)}.${code % 100}`;
}

/** 表格单元格压成单行：换行变空格，竖线换成全角斜杠，绝不撑破表格。 */
function tableCellOf(value) {
  return String(value ?? "")
    .replace(/\r?\n+/g, " ")
    .replace(/\|/g, "／")
    .replace(/\s+/g, " ")
    .trim();
}

const REVISION_HEADINGS = Object.freeze([
  "版本", "时间", "这圈加了哪一层", "原来怎么做", "被什么纠正", "现在怎么做", "备注",
]);

/**
 * 知识卡 Markdown：三栏内容原样保留，只在外面套 YAML 头与三个手写章节。
 * JSON 双引号字符串本身就是合法 YAML 标量，标题里有引号或冒号也不用另写转义。
 * 有迭代记录时在文末追加一张单行表格，历史版本随主卡一起带走。
 * status 只认 "draft"：草稿态在 YAML 头写一行标记，三栏允许留白逐步补写；正式收口不写这一行。
 */
export function buildKnowledgeCardMarkdown({
  title = "",
  sourceCanvas = "",
  archivedAt = "",
  version = "v1.0",
  rolledBackFrom = "",
  whatSolved = "",
  understanding = "",
  howTo = "",
  boundary = "",
  revisions = [],
  status = "",
} = {}) {
  const head = String(title).replace(/\s+/g, " ").trim();
  const body = (value) => String(value ?? "").trim();
  const ver = parseCardVersion(version).label;
  const lines = [
    "---",
    `title: ${JSON.stringify(head)}`,
    `sourceCanvas: ${JSON.stringify(String(sourceCanvas || ""))}`,
    `archivedAt: ${JSON.stringify(String(archivedAt || ""))}`,
    `version: ${JSON.stringify(ver)}`,
  ];
  if (String(status || "") === "draft") lines.push('status: "draft"');
  const rollbackFrom = String(rolledBackFrom || "").trim();
  if (rollbackFrom) lines.push(`rolledBackFrom: ${JSON.stringify(rollbackFrom)}`);
  lines.push(
    "author: \"human\"",
    "---",
    "",
    `# ${head}`,
    "",
    "## 解决什么",
    "",
    body(whatSolved),
    "",
  );
  const understandingText = body(understanding);
  if (understandingText || String(status || "") !== "draft") {
    lines.push("## 我的理解", "", understandingText, "");
  }
  lines.push(
    "## 怎么做",
    "",
    body(howTo),
    "",
    "## 适用边界",
    "",
    body(boundary),
    "",
  );
  if (Array.isArray(revisions) && revisions.length > 0) {
    lines.push(
      "## 迭代记录",
      "",
      `| ${REVISION_HEADINGS.join(" | ")} |`,
      `| ${REVISION_HEADINGS.map(() => "---").join(" | ")} |`,
    );
    for (const item of revisions) {
      const row = [
        item && item.version,
        item && item.at,
        item && item.thisRoundLayer,
        item && item.beforeDoing,
        item && item.correctedBy,
        item && item.currentDoing,
        item && item.note,
      ].map(tableCellOf);
      lines.push(`| ${row.join(" | ")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
