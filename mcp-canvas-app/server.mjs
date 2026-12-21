#!/usr/bin/env node
/**
 * 本地 MCP 服务（stdio）：画布唯一写者。
 * 标准轨：xxx.canvas 只写 JSON Canvas 1.0 官方键。
 * 扩展轨：xxx.canvas.meta.json 存无框形态、线路类型、笔迹。
 * 注意：本文件任何运行路径都不得写 stdout（会污染协议），诊断一律走 console.error。
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  cleanStandardCanvas,
  reconcileMeta,
  createEmptyMeta,
  makeSummary,
  upsertNode,
  upsertEdge,
  removeNodes,
  removeEdges,
  getNode,
  newId,
  createTextNode,
  createGroupNode,
  createFileNode,
  createEdge,
  nodesInGroup,
  buildKnowledgeCardMarkdown,
  findPlaceholderHit,
  parseCardVersion,
  nextMinorVersion,
  judgeWrite,
  isStackEntry,
  cleanFolderTitle,
  planStack,
  planAddToStack,
  planRemoveFromStack,
  planUnstack,
  pruneGhostStackNodes,
  SIDES,
  PERMISSION_MODES,
  normalizePermissionMode,
  normalizeViewport,
  normalizeSelection,
  migrateRole,
  DISPLAY_FORMS,
  FRONTIER_STATUSES,
  ARCHIVE_TIERS,
  EDGE_SEMANTICS,
  EDGE_STRENGTHS,
  ROUTES,
} from "./src/core/canvas-store.js";
import {
  buildSixZoneTemplate,
  buildAnchorSeed,
  placeRelativeSlot,
  placeAtViewportCenter,
  placeNearSlot,
  viewportWorldRect,
  autoSides,
  snap8,
  planSpineLayout,
  planMindmapLayout,
  estimateCardHeight,
  settleCardLayout,
} from "./src/core/layout.js";
import { validateLayoutOps, LAYOUT_OP_NAMES } from "./src/core/ops-schema.js";
import {
  fitMediaBox,
  imageSizeOfBuffer,
  isImageFileName,
  normalizePlaceholderFields,
} from "./src/core/media-meta.js";
import { MEDIA_PLACEHOLDER_BOX } from "./src/core/placeholder-fields.js";
import { analyzeCanvas, formatGrowthLogEntry } from "./src/core/detective.js";
import { isConflictCopyPath } from "./src/core/conflict-policy.js";
import {
  buildZipFromPlan,
  collectReferencedAssetPaths,
  fromBase64,
  planMarkdownExport,
  planRestoreBackup,
  planStructuredBackup,
  toBase64,
} from "./src/core/export-bundle.js";
import {
  ASSET_DIR,
  IMAGE_LIMIT,
  VIDEO_LIMIT,
  IMPORT_TEXT_LIMIT,
  PDF_LIMIT,
  PDF_LIMIT_MIB,
  PDF_INLINE_LIMIT,
  PDF_INLINE_LIMIT_MIB,
  IMAGE_MIME,
  TEXT_MIME,
  PDF_MIME,
  VIDEO_MIME,
  kindOfExtension,
  mimeOfExtension,
  formatListDetailedText,
  unsupportedFormatMessage,
  normalizeObsidianFileRef,
  FORMAT_GROUPS,
} from "./src/core/file-formats.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_HTML_PATH = path.join(HERE, "dist", "app.html");
const APP_URI = "ui://canvas-mvp/app.html";
const DEFAULT_CANVAS = "01-实战测试画布.canvas";
const TEXT_LIMIT = 100000;
const INLINE_DATA_LIMIT = 700000;

/** 知识卡历史快照的侧车目录：与主卡同目录，只增不删。 */
const CARD_VERSIONS_DIR = ".card.versions";

/** 算得上「真实人类编辑轨迹」的工具：初始化空匣与素材导入以外的写盘动作。 */
const HUMAN_EDIT_TOOLS = new Set([
  "apply_layout_ops",
  "app_save_canvas",
  "patch_canvas_nodes",
  "patch_canvas_edges",
  "app_import_asset",
]);

/** 成长日志里的人写标记：只有录入编辑动作才算，建匣初始化不算。 */
const HUMAN_EDIT_LOG_MARKERS = Object.freeze([
  "人类·apply_layout_ops",
  "人类·app_save_canvas",
  "人类·patch_canvas_nodes",
  "人类·patch_canvas_edges",
]);

/**
 * 一次性宿主凭证（HOST_APP_TOKEN）：每次启动随机生成 32 字节。
 * 只随界面资源注入，绝不写进任何日志、报错或 stdout。
 */
const HOST_APP_TOKEN = crypto.randomBytes(32).toString("hex");

/** 凭证说明：界面桥接层自动附带，外部通道拿不到。 */
const APP_TOKEN_DESC = "宿主界面一次性凭证，由界面桥接层自动附带；外部通道不提供";

/** 蓝图（矢量原理图）正文的安全上限：豁免单卡 800 字预算，但绝不无限放行。 */
const BLUEPRINT_CHAR_LIMIT = 20000;

/** 机器人不得通过节点补丁改写的字段：锁卡、来源、权限与决策标记都归人。 */
const ROBOT_PROTECTED_META_KEYS = Object.freeze([
  "locked", "origin", "permissionMode", "recommended", "muted",
  "frontierStatus", "archiveTier", "foldedGroupId", "verifiedAt", "humanEdited",
]);

/** 服务端软预算建议：超出只回 alerts 软告警，照常落盘不阻断；蓝图 20000 字符安全上限仍硬拒。 */
const HARD_BUDGET = Object.freeze({ maxCards: 24, maxConclusions: 12, maxCharsPerCard: 800 });
const softBudgetInfo = () => ({ ...HARD_BUDGET, mode: "soft" });

/** 折叠分组收起后的高度。 */
const FOLDED_DRAWER_HEIGHT = 56;

/** 连线语义对应的官方标签（写在 JSON Canvas 官方 label 键里，不写进节点正文）。 */
const SEMANTIC_LABELS = Object.freeze({
  cause: "因为",
  derive: "所以",
  support: "支持",
  contradict: "反例",
  pending: "待定",
  source: "来源",
  spine: "主线",
  trace: "溯源",
  drill: "下钻",
  note: "旁注",
  ref: "参考",
});

/** 每种语义默认的线型，避免出现「实线表示待定」这种自相矛盾的画法。 */
const SEMANTIC_STRENGTH = Object.freeze({
  cause: "solid",
  derive: "solid",
  support: "solid",
  contradict: "dotted",
  pending: "dashed",
  source: "dotted",
  spine: "solid",
  trace: "solid",
  drill: "solid",
  note: "dashed",
  ref: "dashed",
});

function parseArgs(argv) {
  const out = { root: "", log: "" };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) out.root = argv[(i += 1)];
    else if (arg.startsWith("--root=")) out.root = arg.slice(7);
    else if (arg === "--log" && argv[i + 1]) out.log = argv[(i += 1)];
    else if (arg.startsWith("--log=")) out.log = arg.slice(6);
  }
  return out;
}

const argv = parseArgs(process.argv);
const VAULT_ROOT = path.resolve(HERE, argv.root || path.join("..", "test-vault"));
const LOG_PATH = path.resolve(HERE, argv.log || path.join("..", ".scratch", "detective", "watch-log.jsonl"));

// —— 宿主凭证 ——

/** 入参是否带了与本次启动一致的宿主凭证。 */
function hasHostToken(args) {
  return Boolean(args && typeof args.appToken === "string" && args.appToken && args.appToken === HOST_APP_TOKEN);
}

/** 需要凭证的工具：缺失或不匹配一律拒绝执行，人类通道只对宿主界面开放。 */
function assertHostToken(args, tool) {
  if (hasHostToken(args)) return;
  throw new Error(`${tool}：宿主凭证（appToken）缺失或不匹配，人类通道拒绝执行。请从界面里操作。`);
}

/** 公开写工具的 actor 判定：没有宿主凭证时，物理按机器人处理，无视自报。 */
function actorOf(args) {
  return hasHostToken(args) && args && args.actor === "human" ? "human" : "ai";
}

/** 日志与成长记录里的人类/机器人称呼。 */
function actorLabelOf(actor) {
  return actor === "human" ? "人类" : "机器人";
}

// —— 路径与文件 ——

/** 规范化真实路径用于比较：Windows 下补回去掉的长路径前缀与大小写差异。 */
function normalizeRealForCompare(input) {
  let text = String(input || "");
  if (process.platform === "win32") text = text.replace(/^\\\\\?\\/, "");
  const resolved = path.resolve(text);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** child 的真实路径是否严格落在 parent 内部（不含 parent 自己）。 */
function isStrictlyInsideReal(parentReal, childReal) {
  if (!parentReal || !childReal) return false;
  const rel = path.relative(normalizeRealForCompare(parentReal), normalizeRealForCompare(childReal));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** child 的真实路径是否等于或落在 parent 内部。 */
function isSameOrInsideReal(parentReal, childReal) {
  if (!parentReal || !childReal) return false;
  const rel = path.relative(normalizeRealForCompare(parentReal), normalizeRealForCompare(childReal));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function vaultRootRealOf(baseDir = VAULT_ROOT) {
  try {
    return await fs.realpath(baseDir);
  } catch {
    return path.resolve(baseDir);
  }
}

/**
 * 找目标自身或最近存在祖先目录的真实路径：目标尚未创建时向上回溯。
 * 途中遇到悬空符号链接或联结点直接报错，绝不当作「普通不存在」放行。
 */
async function nearestExistingReal(target) {
  let cursor = path.resolve(target);
  const tail = [];
  for (let depth = 0; depth < 96; depth += 1) {
    try {
      const real = await fs.realpath(cursor);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) throw err;
    }
    try {
      const linkStat = await fs.lstat(cursor);
      if (linkStat && linkStat.isSymbolicLink()) {
        throw new Error(`路径包含无法解析真实落点的符号链接：${cursor}`);
      }
    } catch (err) {
      if (err && err.message && err.message.includes("符号链接")) throw err;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return "";
    tail.push(path.basename(cursor));
    cursor = parent;
  }
  return "";
}

/**
 * 异步真实路径校验：先做 path.resolve 前缀拦截，再把目标（或最近存在父目录）
 * 交给 fs.realpath 解析，确认真实落点严格在工作区根目录以内。
 * 指向工作区外部的符号链接与联结点一律拒绝。
 */
async function resolveInsideVaultRealPath(relOrPath, baseDir = VAULT_ROOT) {
  const raw = typeof relOrPath === "string" ? relOrPath.trim() : String(relOrPath ?? "").trim();
  if (!raw) throw new Error("必须给出工作区内的路径");
  const baseAbs = path.resolve(baseDir);
  const target = path.resolve(baseAbs, raw);
  const rel = path.relative(baseAbs, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`路径越出工作区根目录：${raw}`);
  }
  const baseReal = await vaultRootRealOf(baseAbs);
  const vaultReal = await vaultRootRealOf(VAULT_ROOT);
  if (!isSameOrInsideReal(vaultReal, baseReal)) {
    throw new Error(`校验基准目录不在工作区根目录内，已拒绝：${raw}`);
  }
  let real;
  try {
    real = await nearestExistingReal(target);
  } catch (err) {
    throw new Error(`路径真实化校验失败：${raw}（${err && err.message ? err.message : err}）`);
  }
  if (!real) throw new Error(`路径真实化校验失败：${raw}`);
  if (!isSameOrInsideReal(baseReal, real) || !isSameOrInsideReal(vaultReal, real)) {
    throw new Error(`路径经符号链接或联结点解析后越出工作区根目录，已拒绝：${raw}`);
  }
  return target;
}

function resolveCanvasPath(input) {
  const raw = typeof input === "string" && input.trim() ? input.trim() : DEFAULT_CANVAS;
  if (!/\.canvas$/i.test(raw)) {
    throw new Error(`画布路径必须以 .canvas 结尾，这里只收画布文件：${raw}`);
  }
  const target = path.resolve(VAULT_ROOT, raw);
  const rel = path.relative(VAULT_ROOT, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`画布路径越出工作区根目录：${raw}`);
  }
  return target;
}

async function resolveCanvasPathReal(input) {
  const target = resolveCanvasPath(input);
  await resolveInsideVaultRealPath(target);
  return target;
}

function resolveVaultFile(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("必须给出工作区内的文件路径");
  const target = path.resolve(VAULT_ROOT, input);
  const rel = path.relative(VAULT_ROOT, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`文件路径越出工作区根目录：${input}`);
  }
  return target;
}

async function resolveVaultFileReal(input) {
  const target = resolveVaultFile(input);
  await resolveInsideVaultRealPath(target);
  return target;
}

function relOf(target) {
  return path.relative(VAULT_ROOT, target).split(path.sep).join("/");
}

/** 按扩展名判资源类别：image / pdf / text / video，其余返回空串（清单见 file-formats.js）。 */
function kindOfExt(ext) {
  return kindOfExtension(ext);
}

function mimeOf(ext) {
  return mimeOfExtension(ext);
}

function mbLabel(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(0)} MiB`;
}

/** V08：从图片文件头读真实宽高（PNG / JPEG / GIF / WebP / SVG），委托给零依赖纯模块。 */
const imageSizeOf = imageSizeOfBuffer;

/** T10-2：addMedia 只读图片文件头所需的字节上限；SVG 是文本，按整读（超限时读前段找 <svg> 标签）。 */
const ADD_MEDIA_HEADER_BYTES = 256 * 1024;
const ADD_MEDIA_SVG_BYTES = 1024 * 1024;

async function readHeaderBytes(target, maxBytes) {
  const handle = await fs.open(target, "r");
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * 解析单条 addMedia 真图操作：
 * 1. 路径按工作区根目录做 resolve 前缀拦截 + realpath 真实落点校验（拒绝 ../、绝对路径与符号链接/联结点越界）；
 * 2. 只收受支持的图片扩展名，文件必须真实存在；
 * 3. 从文件头读真实宽高，按原图比例算落框（调用方给的 width / height 只当外框上限，不裁切不变形）。
 */
async function resolveAddMediaEntry(op, index) {
  const label = `ops[${index}].file`;
  const raw = typeof op.file === "string" ? op.file.trim() : "";
  if (!raw) throw new Error(`${label}：addMedia 真图模式必须给工作区相对图片路径 file（例如 assets/photo.png）`);
  if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith("\\\\")) {
    throw new Error(`${label}：file 只收工作区相对路径，不收绝对路径 ${raw}`);
  }
  let target;
  try {
    target = resolveVaultFile(raw);
    await resolveInsideVaultRealPath(target);
  } catch (err) {
    throw new Error(`${label}：${err && err.message ? err.message : err}`);
  }
  const stat = await statSafe(target);
  if (!stat) throw new Error(`${label}：找不到图片文件 ${raw}`);
  if (!stat.isFile()) throw new Error(`${label}：目标不是文件 ${raw}`);
  const ext = path.extname(target).toLowerCase();
  if (!isImageFileName(`photo${ext}`)) {
    throw new Error(`${label}：addMedia 只收图片文件（.png / .jpg / .jpeg / .webp / .gif / .svg），收到 ${ext || "无扩展名"}`);
  }
  let buf;
  try {
    buf = ext === ".svg"
      ? await readHeaderBytes(target, Math.min(stat.size, ADD_MEDIA_SVG_BYTES))
      : await readHeaderBytes(target, Math.min(stat.size, ADD_MEDIA_HEADER_BYTES));
  } catch {
    throw new Error(`${label}：读取图片文件失败 ${raw}`);
  }
  const dims = imageSizeOfBuffer(buf, ext);
  if (!dims || !(dims.width > 0) || !(dims.height > 0)) {
    throw new Error(`${label}：读不出图片文件头里的真实宽高（文件损坏或格式不受支持）：${raw}`);
  }
  const box = fitMediaBox(dims.width, dims.height, {
    maxWidth: Number(op.width) > 0 ? Number(op.width) : undefined,
    maxHeight: Number(op.height) > 0 ? Number(op.height) : undefined,
  });
  if (box.fallback) {
    throw new Error(`${label}：图片宽高非法，无法按原图比例落框：${raw}`);
  }
  return {
    file: relOf(target),
    naturalWidth: Math.round(dims.width * 100) / 100,
    naturalHeight: Math.round(dims.height * 100) / 100,
    width: box.width,
    height: box.height,
    box,
    bytes: stat.size,
  };
}

/** 预解析一批 op 里的真图 addMedia：任何一条不合法直接抛错，整批拒绝、不落盘。 */
async function resolveAddMediaMap(ops) {
  const map = new Map();
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (!op || op.op !== "addMedia" || op.placeholder === true) continue;
    map.set(index, await resolveAddMediaEntry(op, index));
  }
  return map;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** V08：PNG / GIF 最多取 7 个代表色（破图或格式不支持时安静缺省）。 */
function paletteOfBuffer(buf, ext) {
  try {
    if (ext === ".gif") {
      if (buf.length < 13 || !/^GIF8[79]a$/.test(buf.toString("ascii", 0, 6))) return undefined;
      const packed = buf[10];
      if (!(packed & 0x80)) return undefined;
      const tableSize = 1 << ((packed & 0x07) + 1);
      const start = 13;
      const colors = [];
      for (let i = 0; i < tableSize && start + i * 3 + 2 < buf.length; i += 1) {
        const r = buf[start + i * 3];
        const g = buf[start + i * 3 + 1];
        const b = buf[start + i * 3 + 2];
        const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
        if (!colors.includes(hex)) colors.push(hex);
        if (colors.length >= 7) break;
      }
      return colors.length ? colors : undefined;
    }
    if (ext !== ".png") return undefined;
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return undefined;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];
    const interlace = buf[28];
    if (bitDepth !== 8 || interlace !== 0 || ![2, 6].includes(colorType)) return undefined;
    if (width <= 0 || height <= 0 || width * height > 16000000) return undefined;
    const chunks = [];
    let pos = 8;
    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString("ascii", pos + 4, pos + 8);
      const dataStart = pos + 8;
      if (dataStart + len > buf.length) break;
      if (type === "IDAT") chunks.push(buf.subarray(dataStart, dataStart + len));
      if (type === "IEND") break;
      pos = dataStart + len + 4;
    }
    if (!chunks.length) return undefined;
    const raw = zlib.inflateSync(Buffer.concat(chunks));
    const channels = colorType === 6 ? 4 : 3;
    const stride = width * channels;
    let prev = Buffer.alloc(stride);
    let offset = 0;
    const buckets = new Map();
    const total = width * height;
    const step = Math.max(1, Math.floor(Math.sqrt(total / 4096)));
    let pixelIndex = 0;
    for (let y = 0; y < height; y += 1) {
      if (offset >= raw.length) break;
      const filter = raw[offset];
      offset += 1;
      const line = Buffer.from(raw.subarray(offset, offset + stride));
      if (line.length < stride) break;
      offset += stride;
      for (let x = 0; x < stride; x += 1) {
        const left = x >= channels ? line[x - channels] : 0;
        const up = prev[x];
        const upLeft = x >= channels ? prev[x - channels] : 0;
        let value = line[x];
        if (filter === 1) value = (value + left) & 255;
        else if (filter === 2) value = (value + up) & 255;
        else if (filter === 3) value = (value + ((left + up) >> 1)) & 255;
        else if (filter === 4) value = (value + paethPredictor(left, up, upLeft)) & 255;
        line[x] = value;
      }
      for (let x = 0; x < width; x += 1) {
        const p = x * channels;
        const r = line[p];
        const g = line[p + 1];
        const b = line[p + 2];
        const a = channels === 4 ? line[p + 3] : 255;
        if (pixelIndex % step === 0 && a >= 24) {
          const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          const cur = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
          cur.count += 1;
          cur.r += r;
          cur.g += g;
          cur.b += b;
          buckets.set(key, cur);
        }
        pixelIndex += 1;
      }
      prev = line;
    }
    const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
    const picked = [];
    for (const bucket of sorted) {
      const r = Math.round(bucket.r / bucket.count);
      const g = Math.round(bucket.g / bucket.count);
      const b = Math.round(bucket.b / bucket.count);
      const tooClose = picked.some((item) => Math.abs(item.r - r) + Math.abs(item.g - g) + Math.abs(item.b - b) < 18);
      if (!tooClose) picked.push({ r, g, b });
      if (picked.length >= 7) break;
    }
    if (picked.length < 7) {
      for (const bucket of sorted) {
        const r = Math.round(bucket.r / bucket.count);
        const g = Math.round(bucket.g / bucket.count);
        const b = Math.round(bucket.b / bucket.count);
        if (picked.some((item) => item.r === r && item.g === g && item.b === b)) continue;
        picked.push({ r, g, b });
        if (picked.length >= 7) break;
      }
    }
    return picked.length
      ? picked.map((item) => `#${[item.r, item.g, item.b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 清洗外部文件名：只留安全字符与中文，去掉任何目录成分，挡住 ../ 穿越。
 * 返回形如 "笔记-2026.md" 的纯文件名，扩展名由调用方单独传回。
 */
function sanitizeAssetName(input, ext) {
  const base = path.basename(String(input || "").replace(/\\/g, "/"));
  const stemRaw = base.slice(0, base.length - path.extname(base).length);
  let stem = stemRaw
    .normalize("NFKC")
    .replace(/[^\w\u4e00-\u9fa5-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!stem) stem = "asset";
  if (stem.length > 60) stem = stem.slice(0, 60);
  return `${stem}${ext}`;
}

async function statSafe(target) {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

/** 同画布内存写锁：以规范化绝对路径为 key 串起 Promise 链，读改写整段串行执行。 */
const fileLockChains = new Map();

function withFileLock(target, fn) {
  const key = path.resolve(target);
  const prev = fileLockChains.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => fn());
  const tail = run.then(() => {}, () => {});
  fileLockChains.set(key, tail);
  tail.then(() => {
    if (fileLockChains.get(key) === tail) fileLockChains.delete(key);
  });
  return run;
}

async function writeFileAtomic(target, content) {
  await resolveInsideVaultRealPath(target);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(tmp, content, "utf8");
  try {
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.writeFile(target, content, "utf8");
    await fs.rm(tmp, { force: true }).catch(() => {});
    console.error(`[canvas-mvp] 原子替换失败，已直接写入：${err && err.message}`);
  }
}

async function readMeta(canvas, target) {
  const metaPath = `${target}.meta.json`;
  await resolveInsideVaultRealPath(metaPath);
  let text;
  try {
    text = await fs.readFile(metaPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return createEmptyMeta();
    throw new Error(`扩展元数据读取失败：${metaPath}（${err && err.message ? err.message : err}）。已拒绝后续写入，避免覆盖丢失锁卡与权限记录。`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`扩展元数据损坏（不是合法 JSON）：${metaPath}。已拒绝后续写入，避免把锁卡与权限记录静默清空；请先备份并修复该文件后重试。`);
  }
  return reconcileMeta(canvas, parsed);
}

async function readCanvas(target) {
  await resolveInsideVaultRealPath(target);
  const stat = await statSafe(target);
  if (!stat) {
    return { canvas: { nodes: [], edges: [] }, meta: createEmptyMeta(), mtimeMs: 0, exists: false };
  }
  const text = await fs.readFile(target, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("画布文件不是合法 JSON，请先在原生 Obsidian 里确认");
  }
  const canvas = cleanStandardCanvas(parsed);
  const meta = await readMeta(canvas, target);
  return { canvas, meta, mtimeMs: stat.mtimeMs, exists: true };
}

/** 成长日志：与 .canvas 同目录同名的第三个文件（<name>.log.md）。 */
function logMdPathOf(target) {
  return `${target.replace(/\.canvas$/i, "")}.log.md`;
}

/** V09：读取成长日志正文（文件不存在返回空串，绝不因日志缺失阻断导出）。 */
async function readGrowthLogText(target) {
  const logPath = logMdPathOf(target);
  await resolveInsideVaultRealPath(logPath);
  const stat = await statSafe(logPath);
  if (!stat || !stat.isFile()) return "";
  if (stat.size > 2 * 1024 * 1024) throw new Error("成长日志超过 2 MiB，请先手动整理后再导出");
  return await fs.readFile(logPath, "utf8");
}

/** V09：按画布引用读取资源真实字节池；越界或缺失的路径记为 null，由导出规划写入缺资源清单。 */
async function loadCanvasAssetPool(canvas, meta) {
  const pool = new Map();
  const refs = collectReferencedAssetPaths(canvas, meta);
  for (const ref of refs) {
    try {
      const target = await resolveVaultFileReal(ref);
      const stat = await statSafe(target);
      if (stat && stat.isFile() && stat.size <= 64 * 1024 * 1024) {
        pool.set(ref, new Uint8Array(await fs.readFile(target)));
      } else {
        pool.set(ref, null);
      }
    } catch {
      pool.set(ref, null);
    }
  }
  return pool;
}

/** V09：为新恢复的画布找一个不覆盖既有文件的落盘路径（<name>-restored-N.canvas）。 */
async function pickFreshCanvasTarget(baseTarget) {
  const firstStat = await statSafe(baseTarget);
  if (!firstStat) return baseTarget;
  const stem = baseTarget.replace(/\.canvas$/i, "");
  let index = 0;
  for (;;) {
    const suffix = index === 0 ? "" : `-${index + 1}`;
    const candidate = await resolveInsideVaultRealPath(`${stem}-restored${suffix}.canvas`);
    const stat = await statSafe(candidate);
    if (!stat) return candidate;
    index += 1;
    if (index > 999) throw new Error("无法为新画布找到可用的文件名，请先整理目录");
  }
}

/**
 * 同目录三文件配对之一：向 <name>.log.md 追加一条确定性成长记录。
 * 首次创建时补一行标题，之后只追加，不改写历史。
 */
async function appendGrowthLog(target, entry) {
  const logPath = logMdPathOf(target);
  try {
    await resolveInsideVaultRealPath(logPath);
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    let exists = true;
    try {
      await fs.access(logPath);
    } catch {
      exists = false;
    }
    const line = formatGrowthLogEntry(entry);
    if (!exists) {
      const name = path.basename(logPath).replace(/\.log\.md$/i, "");
      await fs.appendFile(logPath, `# 成长记录｜${name}\n\n${line}`, "utf8");
    } else {
      await fs.appendFile(logPath, line, "utf8");
    }
  } catch (err) {
    // 日志失败不影响画布本身已落盘的结果，但必须能在 stderr 里查到。
    console.error(`[canvas-mvp] 成长日志追加失败：${err && err.message}`);
  }
}

async function writeCanvas(target, canvas, meta, growth = null) {
  const seeded = cleanStandardCanvas(canvas);
  const cleanMeta = reconcileMeta(seeded, meta);
  // 成员全空的叠代表卡不留在盘上：拆干净之后它已经没有任何可承载的东西。
  const pruned = pruneGhostStackNodes(seeded, meta, cleanMeta);
  const clean = pruned.nodes === seeded.nodes && pruned.edges === seeded.edges
    ? seeded
    : { nodes: pruned.nodes, edges: pruned.edges };
  await writeFileAtomic(target, `${JSON.stringify(clean, null, 2)}\n`);
  await writeFileAtomic(`${target}.meta.json`, `${JSON.stringify(cleanMeta, null, 2)}\n`);
  if (growth) await appendGrowthLog(target, growth);
  const stat = await fs.stat(target);
  return {
    mtimeMs: stat.mtimeMs,
    canvas: clean,
    meta: cleanMeta,
    files: {
      canvas: relOf(target),
      meta: relOf(`${target}.meta.json`),
      log: relOf(logMdPathOf(target)),
    },
  };
}

/** 冲突副本路径：带本地毫秒时间戳，同毫秒已占用时追加 -2、-3 防互盖。 */
async function conflictPathOf(target) {
  const base = target.replace(/\.canvas$/i, "");
  const now = new Date();
  const pad = (value, width = 2) => String(value).padStart(width, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
  let candidate = `${base}.conflict-${stamp}.canvas`;
  let suffix = 2;
  while (await statSafe(candidate)) {
    candidate = `${base}.conflict-${stamp}-${suffix}.canvas`;
    suffix += 1;
  }
  return candidate;
}

/**
 * 时间戳守卫：默认 onConflict: "reject" 只回报冲突，不写主画布也不生成任何副本；
 * 只有界面显式点「另存我的副本」传 onConflict: "saveCopy" 才另存带毫秒时间戳的独立冲突副本，主画布一字不动。
 */
async function guardedWrite(target, canvas, meta, expectedMtimeMs, growth = null, options = {}) {
  const onConflict = options && options.onConflict === "saveCopy" ? "saveCopy" : "reject";
  const stat = await statSafe(target);
  const current = stat ? stat.mtimeMs : 0;
  const stale = typeof expectedMtimeMs === "number" && Number.isFinite(expectedMtimeMs)
    && Math.abs(current - expectedMtimeMs) > 2;
  if (stale || onConflict === "saveCopy") {
    if (onConflict !== "saveCopy") {
      return { saved: false, conflict: true, conflictPath: "", latestMtimeMs: current };
    }
    const conflictPath = await conflictPathOf(target);
    const written = await writeCanvas(conflictPath, canvas, meta, null);
    return { saved: false, conflict: true, conflictPath, latestMtimeMs: current, ...written };
  }
  const written = await writeCanvas(target, canvas, meta, growth);
  // 同毫秒写入也可能让新旧 mtime 落在同一毫秒：强制把新时间戳推后 10ms，
  // 保证拿着旧基线的并发请求哪怕只差一毫秒也会被识别为冲突。
  if (stat && Math.abs(written.mtimeMs - stat.mtimeMs) <= 2) {
    const bumped = new Date(Math.ceil(stat.mtimeMs) + 10);
    await fs.utimes(target, new Date(), bumped);
    const restat = await fs.stat(target);
    written.mtimeMs = restat.mtimeMs;
  }
  return { saved: true, conflict: false, conflictPath: "", latestMtimeMs: written.mtimeMs, ...written };
}

/**
 * 字段级比对两个已归一化的节点：整张保存时只把真正动过内容的卡送去锁卡核验。
 * 不比较 JSON 字符串，避免键序或数值写法差异把没动的卡误判成改动。
 */
function sameNodePayload(a, b) {
  if (!a || !b) return false;
  const keys = ["id", "type", "x", "y", "width", "height", "color", "text", "file", "subpath", "url", "label"];
  return keys.every((key) => (a[key] ?? null) === (b[key] ?? null));
}

/**
 * 统一写入守卫：apply_layout_ops / patch_canvas_nodes / patch_canvas_edges / apply_six_zone_template / app_save_canvas 共用。
 * 判定集中在 judgeWrite 这个纯函数里：锁卡、问题卡保护、需确认档三道闸一次查完。
 * 通过后再走时间戳守卫：默认 onConflict: "reject" 整批不落盘，只有界面显式另存副本才传 onConflict: "saveCopy"。
 */
async function guardWrite({
  actor = "ai",
  mode = "confirm",
  tool = "写盘",
  meta = null,
  targetIds = [],
  existingIds = new Set(),
  lockMeta = null,
  ops = null,
  expectedMtimeMs,
  target,
  canvas,
  nextMeta = null,
  growth = null,
  onConflict = "reject",
}) {
  const lockSource = lockMeta || meta;
  const decision = judgeWrite({
    actor,
    mode,
    targetIds,
    existingIds,
    nodesMeta: (lockSource && lockSource.nodesMeta) || {},
  });
  if (decision.lockedIds.length) {
    throw new Error(`${tool}：节点 ${decision.lockedIds.slice(0, 3).join("、")} 已被本人锁定（locked: true），任何自动通道都不得改写或删除。`);
  }
  if (decision.problemBlocked && decision.problemBlocked.length) {
    throw new Error(`${tool}：节点 ${decision.problemBlocked.slice(0, 3).join("、")} 是问题卡（role: problem），受保护，机器人任何权限档下都不得改写、移动或删除。`);
  }
  if (decision.confirmBlocked && decision.confirmBlocked.length) {
    throw new Error(`${tool}：「需确认」档下机器人不能直接改写或删除人类卡（${decision.confirmBlocked.slice(0, 3).join("、")}）。请改用 proposeEdit 交给本人确认。`);
  }
  if (ops && actor !== "human") assertBlueprintWithinLimit(ops, { meta });
  let softAlerts = [];
  if (ops) softAlerts = checkSoftBudget(ops, { meta });
  const written = await guardedWrite(target, canvas, nextMeta || meta || createEmptyMeta(), expectedMtimeMs, growth, { onConflict });
  return { ...written, softAlerts };
}

async function appendLog(entry) {
  try {
    await fs.mkdir(path.dirname(LOG_PATH), { recursive: true });
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
    await fs.appendFile(LOG_PATH, `${line}\n`, "utf8");
  } catch (err) {
    console.error(`[canvas-mvp] 侦探日志写入失败：${err && err.message}`);
  }
}

function textBlock(text) {
  return { type: "text", text };
}

function fail(message) {
  return { content: [textBlock(message)], isError: true };
}

/** 外部 MCP / 机器人通道收到过期 mtimeMs 时的统一拒绝文案：不写主画布，也不生任何副本。 */
function staleMtimeFail(tool) {
  return fail(`文件已被外部改动，请先重新调用 canvas_state 取最新 mtimeMs 后重试（${tool} 整批拒绝：主画布与 .conflict-*.canvas 副本均未写入，未生成任何文件）。`);
}

function detectiveOf(canvas, meta) {
  const result = analyzeCanvas(canvas, {}, meta || null);
  return { ...result.snapshot, questions: result.questions };
}

/** 卡片首行标题，给状态摘要与提案摘要共用：跳过空行与 *** / --- 这类分隔线。 */
function firstLineOf(node) {
  for (const rawLine of String(node?.text || node?.label || node?.file || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^([-*_])(?:\s*\1){2,}$/.test(line)) continue;
    let text = line
      .replace(/^#{1,6}\s*/, "")
      .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
      .replace(/^>\s*/, "")
      .replace(/`/g, "")
      .replace(/\*\*|__|~~/g, "")
      .replace(/^[*_]+|[*_]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    text = text.replace(/^#{1,6}\s*/, "").replace(/^>\s*/, "").replace(/^[*_]+|[*_]+$/g, "").trim();
    if (!text || /^[\s*_~`-]+$/.test(text)) continue;
    return text.length > 40 ? `${text.slice(0, 40)}…` : text;
  }
  return "";
}

/** 按码位计正文长度：中文一个字算 1，不让半个表情或代理对逃过预算。 */
function charLen(text) {
  return Array.from(String(text ?? "")).length;
}

/** 锁卡红线：任何执行分支碰到 locked: true 的节点都直接抛错，不做任何写入。 */
function assertUnlocked(meta, id) {
  const entry = meta && meta.nodesMeta ? meta.nodesMeta[id] : null;
  if (entry && entry.locked === true) {
    throw new Error(`节点 ${id} 已被本人锁定（locked: true），机器人不得改写或删除。请先由人自己解锁。`);
  }
}

/**
 * 从节点载荷里挑出允许落进扩展元数据的字段（不会写进 .canvas）。
 * 机器人再加一道白名单：锁卡、来源、权限与决策标记一概不许借补丁改写。
 */
function nodeMetaPatchOf(raw, { actor = "ai" } = {}) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  const robot = actor !== "human";
  const blocked = (key) => robot && ROBOT_PROTECTED_META_KEYS.includes(key);
  // 写路径只落 5 个规范角色；旧调用传来的旧名在这里一次性迁到规范名与 display。
  if (raw.role != null && String(raw.role).trim()) {
    const migrated = migrateRole(raw.role);
    if (migrated.container === "folder") out.container = "folder";
    else {
      out.role = migrated.role || "claim";
      if (migrated.display) out.display = migrated.display;
    }
  }
  if (raw.container === "folder") out.container = "folder";
  if (DISPLAY_FORMS.includes(raw.display)) out.display = raw.display;
  if (typeof raw.title === "string") {
    const title = Array.from(raw.title.replace(/\s+/g, " ").trim()).slice(0, 120).join("");
    if (title) out.title = title;
  }
  if (raw.humanEdited === true && !blocked("humanEdited")) out.humanEdited = true;
  if (raw.isFocus === true) out.isFocus = true;
  if (FRONTIER_STATUSES.includes(raw.frontierStatus) && !blocked("frontierStatus")) out.frontierStatus = raw.frontierStatus;
  if (typeof raw.frontierId === "string" && raw.frontierId) out.frontierId = raw.frontierId;
  if (Array.isArray(raw.dependsOn)) out.dependsOn = raw.dependsOn.filter((id) => typeof id === "string" && id);
  if (typeof raw.recommended === "boolean" && !blocked("recommended")) out.recommended = raw.recommended;
  if (typeof raw.cost === "string" && raw.cost.trim()) out.cost = raw.cost.replace(/\s+/g, " ").trim().slice(0, 120);
  if (typeof raw.foldedGroupId === "string" && !blocked("foldedGroupId")) out.foldedGroupId = raw.foldedGroupId;
  if (ARCHIVE_TIERS.includes(raw.archiveTier) && !blocked("archiveTier")) out.archiveTier = raw.archiveTier;
  if (raw.origin && typeof raw.origin === "object" && !blocked("origin")) {
    out.origin = { kind: String(raw.origin.kind || "ai"), ref: String(raw.origin.ref || "") };
  }
  if (typeof raw.locked === "boolean" && !blocked("locked")) out.locked = raw.locked;
  if (typeof raw.muted === "boolean" && !blocked("muted")) out.muted = raw.muted;
  if (typeof raw.verifiedAt === "string" && !blocked("verifiedAt")) out.verifiedAt = raw.verifiedAt;
  if (typeof raw.stale === "boolean") out.stale = raw.stale;
  return out;
}

function summaryLine(canvasPath, data, detective) {
  const s = makeSummary(data.canvas);
  const alertText = detective.alerts.length
    ? `${detective.alerts.length} 条红线 · ${detective.alerts.map((a) => a.code).join("、")}`
    : "未触发红线";
  return `画布 ${canvasPath}｜${s.nodeCount} 节点 · ${s.edgeCount} 连线 · ${s.groupCount} 分组｜侦探：${alertText}`;
}

async function readAppHtml() {
  try {
    return await fs.readFile(APP_HTML_PATH, "utf8");
  } catch {
    return "<!doctype html><meta charset=\"utf-8\"><title>教学工作画布</title><p>尚未构建界面：请先运行 npm run build。</p>";
  }
}

/**
 * 把宿主凭证注入界面 HTML：只写进服务端返回的资源内容，磁盘上的构建产物保持干净。
 * 注入点优先放在首个 </title> 之后，其次 <head> 之后，兜底放文档最前面。
 */
function withHostBoot(html) {
  const boot = `<script>window.__XH_APP_TOKEN__ = ${JSON.stringify(HOST_APP_TOKEN)};</script>`;
  if (/<\/title>/i.test(html)) return html.replace(/<\/title>/i, (m) => `${m}${boot}`);
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${boot}`);
  return boot + html;
}

/** 递归列出工作区里的 .canvas（最多下探两层，跳过隐藏目录与依赖目录）。 */
async function listCanvasFiles(dir, depth = 2) {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      try {
        await resolveInsideVaultRealPath(full);
      } catch {
        continue;
      }
      if (depth > 0) out.push(...(await listCanvasFiles(full, depth - 1)));
      continue;
    }
    if (!/\.canvas$/i.test(entry.name)) continue;
    // 冲突副本（*.conflict-*.canvas 与 *.conflict.canvas）不进画布清单，避免被当成新画布。
    if (isConflictCopyPath(entry.name)) continue;
    try {
      await resolveInsideVaultRealPath(full);
    } catch {
      continue;
    }
    const stat = await statSafe(full);
    out.push({
      path: relOf(full),
      name: entry.name,
      bytes: stat ? stat.size : 0,
      mtimeMs: stat ? stat.mtimeMs : 0,
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// —— 服务 ——

const server = new McpServer({ name: "canvas-mvp", version: "1.2.0" });

registerAppResource(
  server,
  "教学工作画布",
  APP_URI,
  {
    description: "单文件画布界面：光学纸面卡片、六分区骨架、暗线侦探",
    mimeType: RESOURCE_MIME_TYPE,
    _meta: { ui: { prefersBorder: false } },
  },
  async (uri) => ({
    contents: [{
      uri: uri.toString(),
      mimeType: RESOURCE_MIME_TYPE,
      text: withHostBoot(await readAppHtml()),
      _meta: { ui: { prefersBorder: false } },
    }],
  }),
);

// —— 标准只读资源（供外部 MCP 客户端读取项目术语与可替换总控规程） ——

const REPO_ROOT = path.resolve(HERE, "..");

async function readRepoDocSafe(relPaths, fallbackText) {
  for (const rel of relPaths) {
    try {
      const text = await fs.readFile(path.join(REPO_ROOT, rel), "utf8");
      if (text && text.trim()) return text;
    } catch {
      // 跳过不存在的候选文档，继续尝试下一个。
    }
  }
  return fallbackText;
}

server.registerResource(
  "xh-glossary",
  "xh-draftboard://glossary",
  {
    title: "XH-思维稿桌 · 术语、角色与权限说明",
    description: "5 个规范角色（problem/material/claim/decision/action）、两档权限（auto/confirm）与 Folder/Stack/Frame 容器边界。",
    mimeType: "text/markdown",
  },
  async (uri) => ({
    contents: [{
      uri: uri.toString(),
      mimeType: "text/markdown",
      text: await readRepoDocSafe(
        ["docs/v1-glossary-and-roles.md", "GLOSSARY.md"],
        "# xh-draftboard 术语说明\n\n规范角色：problem / material / claim / decision / action；写入权限：auto / confirm。",
      ),
    }],
  }),
);

server.registerResource(
  "xh-playbook",
  "xh-draftboard://playbook",
  {
    title: "XH-思维稿桌 · 默认可替换总控规程",
    description: "画布外挂的极薄总控文档 DEFAULT-AGENT-PLAYBOOK.md，用于约束 Agent 先读画布状态、尊重锁卡与权限边界。",
    mimeType: "text/markdown",
  },
  async (uri) => ({
    contents: [{
      uri: uri.toString(),
      mimeType: "text/markdown",
      text: await readRepoDocSafe(
        ["DEFAULT-AGENT-PLAYBOOK.md"],
        "# 默认总控规程\n\n动手前先调用 canvas_state 读取视口、选中态、问题卡与权限档位；严禁替人类解锁、拍板或审批提案。",
      ),
    }],
  }),
);

// —— 标准 MCP 提示（Prompts）：供任意 MCP 宿主直接调用的协作工作流模板 ——

server.registerPrompt(
  "clarify_problem",
  {
    title: "先澄清再给方案",
    description: "面对模糊问题时，先复述用户真实目标并追问 1–3 个关键问题，确认或显式跳过后再推进方案。",
    argsSchema: {
      question: z.string().describe("用户当前要解决的问题或卡点"),
      canvasPath: z.string().optional().describe("可选：关联的 .canvas 文件相对路径"),
    },
  },
  async ({ question, canvasPath }) => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: [
          `请围绕问题「${question}」协作${canvasPath ? `（画布：${canvasPath}）` : ""}：`,
          "1. 先调用 `canvas_state` 读取当前视口、选中对象、问题卡（`problem`）与 `extensions`；",
          "2. 本轮不要直接给方案答案：先用一句人话复述我真正想解决的问题，再列出 1–3 个最关键的澄清问题；",
          "3. 若信息不足，标明待核项；等我回答确认或显式跳过后，再继续写卡（`at: \"viewport-center\"` 或 `near: \"<nodeId>\"`）。",
        ].join("\n"),
      },
    }],
  }),
);

server.registerPrompt(
  "summarize_canvas",
  {
    title: "总结当前画布与卡点",
    description: "只读检查画布现状、待定前沿、受阻项与软预算告警，给出清晰的下一步建议。",
    argsSchema: {
      canvasPath: z.string().optional().describe("可选：要检查的 .canvas 文件相对路径"),
    },
  },
  async ({ canvasPath }) => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: [
          `请只读调用 \`canvas_state\`${canvasPath ? `（canvasPath: \"${canvasPath}\"）` : ""}，不要修改画布。`,
          "按四点用简短中文汇报：",
          "1. 当前 `problem` 问题卡与已确认结论；",
          "2. 待定前沿卡与受阻项；",
          "3. 待审批提案数、软预算或侦探告警；",
          "4. 给出一个 30 分钟内可启动的最小验证动作。",
        ].join("\n"),
      },
    }],
  }),
);

server.registerPrompt(
  "review_proposals",
  {
    title: "核对需确认提案差异",
    description: "在 confirm 权限档下逐条解释待审提案改动前后的差异与风险，由人类决定是否批准。",
    argsSchema: {
      canvasPath: z.string().optional().describe("可选：包含待审提案的 .canvas 文件相对路径"),
    },
  },
  async ({ canvasPath }) => ({
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: [
          `请只读查看画布${canvasPath ? ` ${canvasPath}` : ""}的待审提案（\`canvas_state\`），严禁替我批准或拒绝提案。`,
          "逐条列出：目标卡片、改动前要点、改动后要点、潜在代价或风险；最后等待我本人确认。",
        ].join("\n"),
      },
    }],
  }),
);

const APP_META = { ui: { resourceUri: APP_URI } };

registerAppTool(
  server,
  "open_canvas",
  {
    title: "教学工作画布",
    description: "在右侧辅助栏打开工作区里的 .canvas 教学工作画布，返回画布摘要与侦探快照。画布文件还不存在时不写盘，只返回 1 张问题卡（role: problem）的单卡起手建议（不再默认铺六分区）。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，可相对工作区根目录；省略则打开默认实战测试画布"),
      title: z.string().optional().describe("仅当画布文件不存在时生效：问题卡（problem）的标题"),
      criteria: z.array(z.string()).optional().describe("仅当画布文件不存在时生效：问题卡上「判定通过的条件」若干条"),
    },
    _meta: {
      ...APP_META,
      "com.google.antigravity/ui": {
        entrypoints: [{ type: "aux_pane", title: "教学工作画布", hideFloatingComposer: true }],
      },
    },
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      const canvasPath = relOf(target);
      const detective = detectiveOf(data.canvas, data.meta);
      const summary = makeSummary(data.canvas);
      const structured = {
        canvasPath,
        mtimeMs: data.mtimeMs,
        nodeCount: summary.nodeCount,
        edgeCount: summary.edgeCount,
        summary,
        pairedCard: await pairedCardOf(target),
        detective,
      };
      const inline = JSON.stringify({ canvas: data.canvas, meta: data.meta });
      if (inline.length < INLINE_DATA_LIMIT) {
        structured.initialData = { canvas: data.canvas, meta: data.meta };
      }
      // 画布文件还不存在时，不偷偷写盘，只交出「单张问题卡起手」的建议稿，由人决定要不要落。
      if (!data.exists) {
        const seed = buildAnchorSeed(args && args.title, args && args.criteria);
        structured.seed = seed;
        structured.initialData = { canvas: { nodes: seed.nodes, edges: seed.edges }, meta: seed.meta };
      }
      await appendLog({
        kind: "open",
        canvasPath,
        nodeCount: summary.nodeCount,
        edgeCount: summary.edgeCount,
        alerts: detective.alerts.map((a) => a.code),
      });
      const head = data.exists
        ? summaryLine(canvasPath, data, detective)
        : `画布 ${canvasPath} 还不存在（未写盘）。已备好单卡起手稿：1 张问题卡（problem），不铺六分区。用 apply_layout_ops 落第一笔。`;
      return {
        content: [textBlock(head)],
        structuredContent: structured,
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "patch_canvas_nodes",
  {
    title: "改画布节点",
    description: "按 ID 增改删画布节点并同步扩展元数据；写盘前校验修改时间戳，过期时整批拒绝并返回 isError（不写主画布，也不生成 .conflict-*.canvas 副本）。已锁定（locked: true）的节点一律物理拒写，删也不行。公开通道没有宿主凭证时一律按机器人处理。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      upsertNodes: z.array(z.record(z.any())).optional().describe("要新增或更新的节点数组，字段同 JSON Canvas 1.0；可另带 role、frontierStatus 等扩展字段，只会落进 meta"),
      deleteNodeIds: z.array(z.string()).optional().describe("要删除的节点 ID（锁卡会被拒绝）"),
      nodesMetaPatch: z.record(z.any()).optional().describe("按节点 ID 合并的扩展元数据，只收白名单字段：role、isFocus、cost、dependsOn、stale 等"),
      expectedMtimeMs: z.number().optional().describe("前端读到的文件时间戳，用于防覆盖"),
      actor: z.enum(["human", "ai"]).optional().describe("谁在写，默认 ai；只有带宿主凭证时 human 才被承认"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_META,
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      return await withFileLock(target, async () => {
        const data = await readCanvas(target);
        const actor = actorOf(args);
        const mode = data.meta.permissionMode;
        const lockMeta = { nodesMeta: { ...data.meta.nodesMeta } };
        const preexistingIds = new Set(data.canvas.nodes.map((node) => node.id));
        const touched = [];
        const guardTargets = [];
        const budgetOps = [];
        const deleteIds = (args && args.deleteNodeIds) || [];
        for (const id of deleteIds) {
          assertUnlocked(data.meta, id);
          guardTargets.push(id);
        }
        for (const raw of (args && args.upsertNodes) || []) {
          const existing = raw && raw.id ? getNode(data.canvas, raw.id) : null;
          const node = upsertNode(data.canvas, raw);
          if (existing) {
            // 改写已存在的锁卡：无论什么权限都拒，锁只由人自己解。
            assertUnlocked(data.meta, existing.id);
            guardTargets.push(node.id);
            budgetOps.push({ op: "updateCard", text: node.text || node.label || "" });
          } else {
            // 新建的节点同样进守卫名单：问题卡保护与需确认档守卫统一核对。
            guardTargets.push(node.id);
            budgetOps.push({ op: "addCard", role: raw && raw.role, text: node.text || node.label || "" });
          }
          const entry = { ...(data.meta.nodesMeta[node.id] || {}) };
          for (const [key, value] of Object.entries(nodeMetaPatchOf(raw, { actor }))) entry[key] = value;
          if (!existing && !entry.origin) entry.origin = { kind: actor, ref: "patch_canvas_nodes" };
          if (actor === "human") entry.humanEdited = true;
          if (Object.keys(entry).length) data.meta.nodesMeta[node.id] = entry;
          touched.push(node.id);
        }
        if (args && args.nodesMetaPatch) {
          for (const [id, patch] of Object.entries(args.nodesMetaPatch)) {
            const clean = nodeMetaPatchOf(patch, { actor });
            if (!Object.keys(clean).length) {
              const sealedKeys = Object.keys(patch || {}).filter((key) => ROBOT_PROTECTED_META_KEYS.includes(key));
              if (actor !== "human" && sealedKeys.length) {
                throw new Error(`patch_canvas_nodes：节点 ${id} 的 ${sealedKeys.join("、")} 归本人管，机器人不得借补丁改写。`);
              }
              continue;
            }
            data.meta.nodesMeta[id] = { ...(data.meta.nodesMeta[id] || {}), ...clean };
            guardTargets.push(id);
          }
        }
        const removed = removeNodes(data.canvas, deleteIds);
        for (const id of removed.removedNodes) delete data.meta.nodesMeta[id];
        for (const id of removed.removedEdges) delete data.meta.edgesMeta[id];

        const expected = typeof (args && args.expectedMtimeMs) === "number" ? args.expectedMtimeMs : data.mtimeMs;
        const result = await guardWrite({
          actor,
          mode,
          tool: "patch_canvas_nodes",
          meta: data.meta,
          lockMeta,
          targetIds: guardTargets,
          existingIds: preexistingIds,
          ops: budgetOps,
          expectedMtimeMs: expected,
          target,
          canvas: data.canvas,
          growth: {
            action: `${actorLabelOf(actor)}·patch_canvas_nodes 改节点`,
            changedNodes: touched.length + removed.removedNodes.length,
            at: new Date().toISOString(),
            note: `更新 ${touched.length} 张 / 删除 ${removed.removedNodes.length} 张`,
          },
        });
        const canvasPath = relOf(target);

        if (result.conflict) {
          // 外部 MCP 通道过期：整批拒绝，主画布与冲突副本都不落盘。
          return staleMtimeFail("patch_canvas_nodes");
        }

        const detective = detectiveOf(result.canvas);
        await appendLog({
          kind: "patch_nodes",
          canvasPath,
          actor,
          tool: "patch_canvas_nodes",
          upserted: touched.length,
          deleted: removed.removedNodes.length,
          metaPatched: Object.keys((args && args.nodesMetaPatch) || {}).length,
          alerts: detective.alerts.map((a) => a.code),
        });
        const summary = makeSummary(result.canvas);
        return {
          content: [textBlock(`节点已写入（${actorLabelOf(actor)}通道）：更新 ${touched.length} 张，删除 ${removed.removedNodes.length} 张。`)],
          structuredContent: {
            canvasPath,
            mtimeMs: result.mtimeMs,
            nodeCount: summary.nodeCount,
            edgeCount: summary.edgeCount,
            aiHighlightIds: touched,
            detective,
          },
        };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "patch_canvas_edges",
  {
    title: "改画布连线",
    description: "按 ID 增改删连线，可把线路切到主线折线或联想轻弧线；同样做时间戳守卫。公开通道没有宿主凭证时一律按机器人处理。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      upsertEdges: z.array(z.record(z.any())).optional().describe("要新增或更新的连线数组，字段同 JSON Canvas 1.0"),
      deleteEdgeIds: z.array(z.string()).optional().describe("要删除的连线 ID"),
      edgesMetaPatch: z.record(z.any()).optional().describe("按连线 ID 合并的扩展元数据，如 route"),
      expectedMtimeMs: z.number().optional().describe("前端读到的文件时间戳，用于防覆盖"),
      actor: z.enum(["human", "ai"]).optional().describe("谁在写，默认 ai；只有带宿主凭证时 human 才被承认"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_META,
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      return await withFileLock(target, async () => {
      const data = await readCanvas(target);
      const actor = actorOf(args);
      const mode = data.meta.permissionMode;
      const preexistingEdgeIds = new Set(data.canvas.edges.map((edge) => edge.id));
      const touched = [];
      const guardTargets = [];
      const deleteIds = (args && args.deleteEdgeIds) || [];
      guardTargets.push(...deleteIds);
      for (const raw of (args && args.upsertEdges) || []) {
        const edge = upsertEdge(data.canvas, raw);
        // 新旧连线一律进守卫名单，统一走写入守卫与预算。
        guardTargets.push(edge.id);
        const entry = { ...(data.meta.edgesMeta[edge.id] || {}) };
        if (raw && (raw.route === "ortho" || raw.route === "curve")) entry.route = raw.route;
        if (Object.keys(entry).length) data.meta.edgesMeta[edge.id] = entry;
        touched.push(edge.id);
      }
      if (args && args.edgesMetaPatch) {
        for (const [id, patch] of Object.entries(args.edgesMetaPatch)) {
          data.meta.edgesMeta[id] = { ...(data.meta.edgesMeta[id] || {}), ...(patch || {}) };
          guardTargets.push(id);
        }
      }
      const removed = removeEdges(data.canvas, deleteIds);
      const expected = typeof (args && args.expectedMtimeMs) === "number" ? args.expectedMtimeMs : data.mtimeMs;
      const result = await guardWrite({
        actor,
        mode,
        tool: "patch_canvas_edges",
        meta: data.meta,
        targetIds: guardTargets,
        existingIds: preexistingEdgeIds,
        expectedMtimeMs: expected,
        target,
        canvas: data.canvas,
        growth: {
          action: `${actorLabelOf(actor)}·patch_canvas_edges 改连线`,
          changedNodes: 0,
          at: new Date().toISOString(),
          note: `连线更新 ${touched.length} 条 / 删除 ${removed.removedEdges.length} 条`,
        },
      });
      const canvasPath = relOf(target);

      if (result.conflict) {
        // 外部 MCP 通道过期：整批拒绝，主画布与冲突副本都不落盘。
        return staleMtimeFail("patch_canvas_edges");
      }

      await appendLog({
        kind: "patch_edges",
        canvasPath,
        actor,
        tool: "patch_canvas_edges",
        upserted: touched.length,
        deleted: removed.removedEdges.length,
      });
      const summary = makeSummary(result.canvas);
      return {
        content: [textBlock(`连线已写入（${actorLabelOf(actor)}通道）：更新 ${touched.length} 条，删除 ${removed.removedEdges.length} 条。`)],
        structuredContent: {
          canvasPath,
          mtimeMs: result.mtimeMs,
          nodeCount: summary.nodeCount,
          edgeCount: summary.edgeCount,
          aiHighlightIds: [],
          detective: detectiveOf(result.canvas, result.meta),
        },
      };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "apply_six_zone_template",
  {
    title: "铺开六分区母版（示例母版 · 兼容工具）",
    description: "示例母版，非默认强制流程：新建画布默认只落单问题卡种子（buildAnchorSeed，即一张 role: problem 的问题卡），绝不自动铺这套教学母版。需要时可在空白处手动追加 G0 导航条与区 1~区 5 骨架；reset 模式会先查锁卡，只要画布里存在 locked: true 的节点，人类通道也一律拒写，绝不静默清空。公开通道没有宿主凭证时一律按机器人处理，清空重铺会被需确认（confirm）档拦下。带 expectedMtimeMs 且文件已被外部改动时整批拒绝，不写主画布也不生成冲突副本。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      mode: z.enum(["append", "reset"]).optional().describe("append 在旁边追加（默认），reset 清空后重铺"),
      expectedMtimeMs: z.number().optional().describe("上次读到的磁盘 mtime；与真实值不符则整批拒绝，不写主画布也不生冲突副本"),
      actor: z.enum(["human", "ai"]).optional().describe("谁在写，默认 ai；只有带宿主凭证时 human 才被承认"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_META,
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      return await withFileLock(target, async () => {
      const data = await readCanvas(target);
      const actor = actorOf(args);
      const layoutMode = (args && args.mode) || "append";
      // reset 等于清空整张画布：锁卡是本人的最终决定，任何通道都不能无提示抹掉。
      if (layoutMode === "reset") {
        const lockedIds = data.canvas.nodes
          .filter((node) => (data.meta.nodesMeta[node.id] || {}).locked === true)
          .map((node) => node.id);
        if (lockedIds.length) {
          throw new Error(`apply_six_zone_template：reset 会清空整张画布，其中 ${lockedIds.slice(0, 3).join("、")} 已锁定（locked: true）。锁卡在人类通道也不清除：请先由本人解锁，或改用 append 在旁边追加。`);
        }
      }
      const targetIds = layoutMode === "reset" ? data.canvas.nodes.map((node) => node.id) : [];
      let canvas = data.canvas;
      let meta = data.meta;
      if (layoutMode === "reset") {
        canvas = { nodes: [], edges: [] };
        meta = createEmptyMeta();
      }
      const tpl = buildSixZoneTemplate(canvas);
      canvas.nodes.push(...tpl.nodes);
      canvas.edges.push(...tpl.edges);
      Object.assign(meta.nodesMeta, tpl.meta.nodesMeta);
      Object.assign(meta.edgesMeta, tpl.meta.edgesMeta);

      // 母版卡与被清空的旧卡一并进守卫名单，统一走问题卡保护与需确认档守卫。
      const guardTargets = [...targetIds, ...tpl.nodes.map((node) => node.id)];
      const budgetOps = tpl.nodes.filter((node) => node.type !== "group").map((node) => ({
        op: "addCard",
        role: (tpl.meta.nodesMeta[node.id] || {}).role,
        text: node.text || "",
      }));

      const result = await guardWrite({
        actor,
        mode: data.meta.permissionMode,
        tool: "apply_six_zone_template",
        meta,
        lockMeta: data.meta,
        targetIds: guardTargets,
        existingIds: new Set(targetIds),
        ops: budgetOps,
        expectedMtimeMs: typeof (args && args.expectedMtimeMs) === "number" ? args.expectedMtimeMs : data.mtimeMs,
        target,
        canvas,
        growth: {
          action: `${actorLabelOf(actor)}·apply_six_zone_template 铺母版`,
          changedNodes: tpl.nodes.length,
          at: new Date().toISOString(),
          note: `模式 ${layoutMode}`,
        },
      });
      const canvasPath = relOf(target);
      if (result.conflict) {
        // 外部 MCP 通道过期：整批拒绝，主画布与冲突副本都不落盘。
        return staleMtimeFail("apply_six_zone_template");
      }

      const summary = makeSummary(result.canvas);
      const detective = detectiveOf(result.canvas, result.meta);
      await appendLog({ kind: "template", canvasPath, actor, tool: "apply_six_zone_template", mode: layoutMode, nodeCount: summary.nodeCount });
      return {
        content: [textBlock(`六分区母版已铺开：${summary.groupCount} 个分区，${summary.cards} 张起始卡。`)],
        structuredContent: {
          canvasPath,
          mtimeMs: result.mtimeMs,
          mode: layoutMode,
          nodeCount: summary.nodeCount,
          edgeCount: summary.edgeCount,
          aiHighlightIds: tpl.nodes.filter((n) => n.type !== "group").map((n) => n.id),
          detective,
        },
      };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "get_detective_report",
  {
    title: "拿侦探报告",
    description: "只读返回结构红线检测快照与最多 3 条带原文的追问，并追加一条观察日志。自由画布只跑通用结构指标（孤立卡、单卡超长、待拍板堆积、收起分组过少）；只有画布元数据里显式写了 zoneMap 时，才额外查左右区偏斜与产出位空置。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
    },
    _meta: APP_META,
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      const result = analyzeCanvas(data.canvas, {}, data.meta);
      const canvasPath = relOf(target);
      const snap = { ...result.snapshot, questions: result.questions };
      const lines = [
        snap.hasZoneMap
          ? `画布 ${canvasPath}｜卡片 ${snap.total} 张｜左 ${snap.left} · 右 ${snap.right}`
          : `画布 ${canvasPath}｜卡片 ${snap.total} 张｜未声明分区映射：只跑通用结构指标`,
        ...(snap.metrics || []).map((m) => `${m.code} ${m.label}：${m.value}`),
        snap.alerts.length ? `红线：${snap.alerts.map((a) => `${a.code}（${a.title}）`).join("；")}` : "红线：未触发",
        ...result.questions.map((q, i) => `追问 ${i + 1}：${q.text}`),
      ];
      await appendLog({ kind: "report", canvasPath, alerts: snap.alerts.map((a) => a.code), questions: result.questions.length });
      return {
        content: [textBlock(lines.join("\n"))],
        structuredContent: { canvasPath, snapshot: snap, alerts: snap.alerts, questions: result.questions },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

// —— 应用专用工具（仅界面可调） ——

const APP_ONLY_META = { ui: { resourceUri: APP_URI, visibility: ["app"] } };

registerAppTool(
  server,
  "app_load_canvas",
  {
    title: "读整张画布",
    description: "返回画布全量节点、扩展元数据、修改时间戳与侦探快照。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      const summary = makeSummary(data.canvas);
      // 配对知识卡只在这里顺手带一次：界面不用多发请求就能知道该显示修订态还是首收态。
      const pairedCard = await pairedCardOf(target);
      return {
        content: [textBlock(`已读取 ${relOf(target)}：${summary.nodeCount} 节点 · ${summary.edgeCount} 连线`)],
        structuredContent: {
          canvasPath: relOf(target),
          canvas: data.canvas,
          meta: data.meta,
          mtimeMs: data.mtimeMs,
          summary,
          pairedCard,
          detective: detectiveOf(data.canvas, data.meta),
        },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_save_canvas",
  {
    title: "存整张画布",
    description: "宿主界面专用：必须带宿主凭证，缺凭证一律拒绝。按时间戳守卫写盘：外部改过时默认整批拒绝（saved: false、conflict: true、conflictPath: 空串），绝不覆盖主画布，也不写任何冲突副本；只有调用方显式传 saveConflictCopy: true（界面点「另存我的副本」）才把当前内容另存为带毫秒时间戳的 .conflict-*.canvas 副本，主画布一字不动，当前画布路径也不切到副本。写盘同时向同目录 .log.md 追加一条成长记录，通道与工具名如实落账。整张保存的返回体带 alerts（侦探告警 + 软预算告警，超出只告警不阻断）。手绘标注（annotations）是唯一规范笔画存储，只存 .canvas.meta.json；uiStateOnly: true 时只把 viewport / selection 写进 .canvas.meta.json，不改 .canvas 正文、不写成长日志。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      canvas: z.record(z.any()).optional().describe("完整画布对象，含 nodes 与 edges；uiStateOnly 时可不传"),
      meta: z.record(z.any()).optional().describe("扩展元数据"),
      expectedMtimeMs: z.number().optional().describe("打开画布时拿到的修改时间戳"),
      viewport: z.record(z.any()).optional().describe("视图状态 { zoom, x, y, w, h }，随整张保存写入 meta.viewport"),
      selection: z.array(z.string()).optional().describe("当前选中节点 ID 数组，随整张保存写入 meta.selection"),
      saveConflictCopy: z.boolean().optional().describe("仅冲突时生效：true 表示显式把当前内容另存为 .conflict-*.canvas 副本；仍不覆盖主画布，当前画布路径不切到副本"),
      uiStateOnly: z.boolean().optional().describe("只持久化 viewport / selection 到 .canvas.meta.json（需宿主凭证），不改 .canvas 正文与成长日志"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      if (args && args.uiStateOnly === true) {
        assertHostToken(args, "app_save_canvas");
        const viewport = normalizeViewport(args.viewport);
        const selection = normalizeSelection(args.selection);
        if (!viewport && !selection) return fail("uiStateOnly 需要合法的 viewport 或 selection");
        const target = await resolveCanvasPathReal(args.canvasPath);
        return await withFileLock(target, async () => {
          const disk = await readCanvas(target);
          if (!disk.exists) return fail(`画布还不存在，无法记录视图状态：${relOf(target)}`);
          const nextMeta = { ...disk.meta };
          if (viewport) nextMeta.viewport = viewport;
          if (selection) nextMeta.selection = selection;
          const cleanMeta = reconcileMeta(disk.canvas, nextMeta);
          await writeFileAtomic(`${target}.meta.json`, `${JSON.stringify(cleanMeta, null, 2)}\n`);
          return {
            content: [textBlock(`已记录视图状态 ${relOf(target)}：缩放 ${viewport ? viewport.zoom : "-"} · 选中 ${(cleanMeta.selection || []).length} 张`)],
            structuredContent: {
              saved: true,
              uiStateOnly: true,
              canvasPath: relOf(target),
              mtimeMs: disk.mtimeMs,
              viewport: cleanMeta.viewport || null,
              selection: normalizeSelection(cleanMeta.selection) || [],
            },
          };
        });
      }
      if (!args || !args.canvas) return fail("缺少 canvas 参数");
      assertHostToken(args, "app_save_canvas");
      const target = await resolveCanvasPathReal(args.canvasPath);
      return await withFileLock(target, async () => {
      const disk = await readCanvas(target);
      const incoming = cleanStandardCanvas(args.canvas);
      // 扩展元数据缺失的字段按磁盘补齐：锁卡、权限档、提案与待确认队列不会因一次残缺的保存被悄悄抹掉。
      const diskMeta = disk.meta;
      const incomingMeta = { ...(args.meta || diskMeta) };
      const incomingNodesMeta = args.meta && args.meta.nodesMeta && typeof args.meta.nodesMeta === "object"
        ? { ...args.meta.nodesMeta }
        : { ...diskMeta.nodesMeta };
      for (const [id, entry] of Object.entries(diskMeta.nodesMeta || {})) {
        if (!(id in incomingNodesMeta)) incomingNodesMeta[id] = { ...entry };
      }
      incomingMeta.nodesMeta = incomingNodesMeta;
      if (args.meta && args.meta.permissionMode != null) {
        // 写路径只认 auto / confirm：UI 若仍传来旧名，在这里按读入规则收口，不写旧值。
        incomingMeta.permissionMode = normalizePermissionMode(args.meta.permissionMode);
      } else if (!PERMISSION_MODES.includes(incomingMeta.permissionMode)) {
        incomingMeta.permissionMode = diskMeta.permissionMode;
      }
      if (!incomingMeta.extensions && diskMeta.extensions) {
        incomingMeta.extensions = JSON.parse(JSON.stringify(diskMeta.extensions));
      }
      if (!Array.isArray(incomingMeta.proposals)) incomingMeta.proposals = diskMeta.proposals;
      if (!Array.isArray(incomingMeta.pendingOps)) incomingMeta.pendingOps = diskMeta.pendingOps;
      if (!Array.isArray(incomingMeta.annotations)) incomingMeta.annotations = diskMeta.annotations;
      // 视图态随整张保存保留：调用方没带就沿用磁盘上已持久化的那一份。
      if (incomingMeta.viewport == null && diskMeta.viewport) incomingMeta.viewport = diskMeta.viewport;
      if (!Array.isArray(incomingMeta.selection) && Array.isArray(diskMeta.selection)) incomingMeta.selection = diskMeta.selection;
      const mode = normalizePermissionMode(incomingMeta.permissionMode);
      // 整张保存只核验「内容真变了」的节点：没动的锁卡照常随整张落盘，动了的锁卡一律拒写。
      const diskById = new Map(disk.canvas.nodes.map((node) => [node.id, node]));
      const incomingIds = new Set(incoming.nodes.map((node) => node.id));
      const changedIds = [];
      for (const node of incoming.nodes) {
        if (!sameNodePayload(node, diskById.get(node.id))) changedIds.push(node.id);
      }
      for (const id of diskById.keys()) if (!incomingIds.has(id)) changedIds.push(id);
      // 人类经界面改过内容或坐标的卡都记上 humanEdited，机器人之后不能再静默覆盖。
      for (const id of changedIds) {
        if (!incomingIds.has(id)) continue;
        const entry = { ...(incomingNodesMeta[id] || {}) };
        if (!entry.origin) entry.origin = { kind: "human", ref: "app_save_canvas" };
        entry.humanEdited = true;
        incomingNodesMeta[id] = entry;
      }
      const stillLocked = (id) => {
        const entry = (incomingMeta.nodesMeta || {})[id];
        return !(entry && entry.locked === false);
      };
      const actor = "human";
      const result = await guardWrite({
        actor,
        mode,
        tool: "app_save_canvas",
        meta: incomingMeta,
        lockMeta: disk.meta,
        targetIds: changedIds.filter(stillLocked),
        expectedMtimeMs: args.expectedMtimeMs,
        target,
        canvas: incoming,
        onConflict: args.saveConflictCopy === true ? "saveCopy" : "reject",
        growth: {
          action: `${actorLabelOf(actor)}·app_save_canvas 存整张画布`,
          changedNodes: changedIds.length,
          at: new Date().toISOString(),
          note: `整张 ${incoming.nodes.length} 节点 / ${incoming.edges.length} 连线`,
        },
      });
      const canvasPath = relOf(target);

      if (result.conflict) {
        const copyPath = result.conflictPath ? relOf(path.resolve(result.conflictPath)) : "";
        await appendLog({ kind: "conflict", canvasPath, actor, tool: "app_save_canvas", conflictPath: copyPath, saveCopy: Boolean(copyPath) });
        const message = copyPath
          ? `检测到外部修改：主画布未被覆盖，当前内容已另存为副本 ${copyPath}（当前画布仍指向主画布 ${canvasPath}）`
          : "检测到外部修改：主画布未被覆盖，默认不生成冲突副本。请选择「保留磁盘新版」或「另存我的副本」。";
        return {
          content: [textBlock(message)],
          structuredContent: {
            saved: false,
            conflict: true,
            canvasPath,
            conflictPath: copyPath,
            latestMtimeMs: result.latestMtimeMs,
          },
        };
      }

      const summary = makeSummary(result.canvas);
      const detective = detectiveOf(result.canvas, result.meta);
      const saveSoftAlerts = softBudgetAlertsForCanvas(result.canvas, result.meta);
      const saveAlerts = mergeAlerts(normalizeDetectiveAlerts(detective.alerts), saveSoftAlerts);
      await appendLog({
        kind: "save",
        canvasPath,
        actor,
        tool: "app_save_canvas",
        nodeCount: summary.nodeCount,
        edgeCount: summary.edgeCount,
        permissionMode: result.meta.permissionMode,
      });
      const saveLines = [
        `已保存 ${canvasPath}（${actorLabelOf(actor)}通道）：${summary.nodeCount} 节点 · ${summary.edgeCount} 连线`,
        ...saveSoftAlerts.map((a) => `软预算提醒（不阻断）：${a.message}`),
      ];
      return {
        content: [textBlock(saveLines.join("\n"))],
        structuredContent: {
          saved: true,
          conflict: false,
          canvasPath,
          mtimeMs: result.mtimeMs,
          nodeCount: summary.nodeCount,
          edgeCount: summary.edgeCount,
          meta: result.meta,
          detective,
          budget: softBudgetInfo(),
          alerts: saveAlerts,
        },
      };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_read_vault_asset",
  {
    title: "读工作区静态资源",
    description: "安全代理读取工作区内图片、短视频、PDF 或文本与代码，严防路径穿越；长文本支持按 offset 与 maxChars 分段只读。",
    inputSchema: {
      filePath: z.string().describe("相对工作区根目录的文件路径"),
      offset: z.number().optional().describe("长文本分段读取的起始字符位置，默认 0"),
      maxChars: z.number().optional().describe("本次最多返回的字符数，默认 100000，单次上限 100000"),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const target = await resolveVaultFileReal(args && args.filePath);
      const stat = await statSafe(target);
      if (!stat) return fail(`文件不存在：${args?.filePath}`);
      const ext = path.extname(target).toLowerCase();

      if (IMAGE_MIME[ext]) {
        if (stat.size > IMAGE_LIMIT) {
          return fail(`图片超过 4 MiB 上限（${(stat.size / 1024 / 1024).toFixed(1)} MiB）`);
        }
        const buf = await fs.readFile(target);
        return {
          content: [textBlock(`已读取图片 ${relOf(target)}`)],
          structuredContent: {
            filePath: relOf(target),
            kind: "image",
            mimeType: IMAGE_MIME[ext],
            bytes: stat.size,
            dataUri: `data:${IMAGE_MIME[ext]};base64,${buf.toString("base64")}`,
          },
        };
      }

      if (VIDEO_MIME[ext]) {
        if (stat.size > VIDEO_LIMIT) {
          return fail(`短视频超过 15 MiB 上限（当前 ${(stat.size / 1024 / 1024).toFixed(1)} MiB），请先压缩或截短再拖入`);
        }
        const buf = await fs.readFile(target);
        return {
          content: [textBlock(`已读取短视频 ${relOf(target)}`)],
          structuredContent: {
            filePath: relOf(target),
            kind: "video",
            mimeType: VIDEO_MIME[ext],
            bytes: stat.size,
            dataUri: `data:${VIDEO_MIME[ext]};base64,${buf.toString("base64")}`,
          },
        };
      }

      if (TEXT_MIME[ext]) {
        if (stat.size > IMPORT_TEXT_LIMIT) {
          return fail(`文本超过 ${mbLabel(IMPORT_TEXT_LIMIT)} 上限（当前 ${(stat.size / 1024 / 1024).toFixed(2)} MiB），请用系统默认程序打开`);
        }
        const raw = await fs.readFile(target, "utf8");
        // 按字符（而不是 UTF-16 码元）分段：中文与表情符号都不会被从中间切开。
        const chars = Array.from(raw);
        const totalChars = chars.length;
        const askedOffset = Number(args && args.offset);
        const offset = Number.isFinite(askedOffset)
          ? Math.max(0, Math.min(totalChars, Math.floor(askedOffset)))
          : 0;
        const askedMax = Number(args && args.maxChars);
        const maxChars = Number.isFinite(askedMax)
          ? Math.max(200, Math.min(TEXT_LIMIT, Math.floor(askedMax)))
          : TEXT_LIMIT;
        const end = Math.min(totalChars, offset + maxChars);
        const slice = chars.slice(offset, end).join("");
        // truncated 只表示「这次回传的片段不是全文」：首段截断或翻到中段都为真。
        const truncated = offset > 0 || end < totalChars;
        const hasMore = end < totalChars;
        const nextOffset = hasMore ? end : null;
        return {
          content: [textBlock(`已读取文本 ${relOf(target)}（${offset}–${end} / 共 ${totalChars} 字${truncated ? "，分段只读" : ""}）`)],
          structuredContent: {
            filePath: relOf(target),
            kind: "text",
            mimeType: TEXT_MIME[ext],
            bytes: stat.size,
            totalBytes: stat.size,
            totalChars,
            offset,
            end,
            returnedChars: end - offset,
            maxChars,
            truncated,
            hasMore,
            nextOffset,
            text: slice,
          },
        };
      }

      if (PDF_MIME[ext]) {
        if (stat.size > PDF_LIMIT) {
          return fail(`PDF 超过 ${PDF_LIMIT_MIB} MiB 上限（当前 ${(stat.size / 1024 / 1024).toFixed(1)} MiB），请直接用系统阅读器打开`);
        }
        // 大 PDF 不往界面里灌 base64：只回元信息，让纸面窗提示改用系统打开。
        if (stat.size > PDF_INLINE_LIMIT) {
          return {
            content: [textBlock(`PDF 较大（${(stat.size / 1024 / 1024).toFixed(1)} MiB），只返回元信息：请用系统阅读器打开`)],
            structuredContent: {
              filePath: relOf(target),
              kind: "pdf",
              mimeType: "application/pdf",
              bytes: stat.size,
              inline: false,
              note: `这份 PDF 超过 ${PDF_INLINE_LIMIT_MIB} MiB，点「用系统打开」交给本机阅读器更稳。`,
            },
          };
        }
        const buf = await fs.readFile(target);
        return {
          content: [textBlock(`已读取 PDF ${relOf(target)}（${(stat.size / 1024).toFixed(0)} KiB）`)],
          structuredContent: {
            filePath: relOf(target),
            kind: "pdf",
            mimeType: "application/pdf",
            bytes: stat.size,
            inline: true,
            dataUri: `data:application/pdf;base64,${buf.toString("base64")}`,
          },
        };
      }

      return fail(`不支持的文件类型：${ext || "无扩展名"}`);
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

server.registerTool(
  "describe_asset",
  {
    title: "只读查看资产元信息",
    description: "只读返回工作区资产的文件名、字节数、修改日期；图片额外返回真实宽高、MIME 类型与最多 7 色参考色板。路径按工作区根目录校验，拒绝 ../ 穿越与符号链接越界。",
    inputSchema: {
      canvasPath: z.string().optional().describe("可选：当前画布路径（同样做工作区内真实路径校验）"),
      file: z.string().describe("相对工作区根目录的资产文件路径，例如 assets/poster.png"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      if (args && args.canvasPath) await resolveCanvasPathReal(args.canvasPath);
      const target = await resolveVaultFileReal(args && args.file);
      const stat = await statSafe(target);
      if (!stat) return fail(`文件不存在：${args?.file}`);
      if (!stat.isFile()) return fail(`目标不是文件：${args?.file}`);
      const ext = path.extname(target).toLowerCase();
      const info = {
        file: relOf(target),
        name: path.basename(target),
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
      const mime = mimeOf(ext);
      if (mime && mime !== "application/octet-stream") info.mimeType = mime;
      if (IMAGE_MIME[ext] && stat.size <= 16 * 1024 * 1024) {
        const buf = await fs.readFile(target);
        const dims = imageSizeOf(buf, ext);
        if (dims && dims.width > 0 && dims.height > 0) {
          info.width = Math.round(dims.width);
          info.height = Math.round(dims.height);
        }
        const palette = paletteOfBuffer(buf, ext);
        if (palette && palette.length) info.palette = palette.slice(0, 7);
      }
      const sizeLine = info.width ? ` · ${info.width}×${info.height}` : "";
      return {
        content: [textBlock(`${info.name}：${info.sizeBytes} 字节 · ${info.modifiedAt}${sizeLine}`)],
        structuredContent: info,
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

server.registerTool(
  "list_supported_formats",
  {
    title: "列出支持的文件格式与上限",
    description: "只读返回当前支持拖入 / 导入的文件格式清单、单份大小上限与单批份数上限；不支持的扩展名会在导入时立即给出提示。",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => ({
    content: [textBlock(`支持格式：${formatListDetailedText()}。单批最多 30 份文件、其中 PDF 最多 20 份；附件统一落在 ${ASSET_DIR}/。`)],
    structuredContent: {
      text: formatListDetailedText(),
      attachmentDir: ASSET_DIR,
      formats: FORMAT_GROUPS.map((group) => ({
        id: group.id,
        label: group.label,
        extensions: [...group.extensions],
        limit: group.limit,
      })),
      batchLimits: { total: 30, pdf: 20 },
      pdfLimitMiB: PDF_LIMIT_MIB,
      pdfInlineLimitMiB: PDF_INLINE_LIMIT_MIB,
    },
  }),
);

registerAppTool(
  server,
  "app_import_asset",
  {
    title: "导入本地素材",
    description: "把界面拖进来的图片、PDF、文本代码或短视频写进工作区 assets/ 目录，文件名经过清洗，杜绝路径穿越。",
    inputSchema: {
      filename: z.string().describe("原始文件名，中间目录成分会被丢弃"),
      mimeType: z.string().optional().describe("浏览器给出的 MIME，仅作参考，最终按扩展名判定"),
      base64: z.string().describe("文件二进制的 base64，可带 data: 前缀"),
      canvasPath: z.string().optional().describe("落点所在画布路径，仅用于观察日志"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_import_asset");
      const filename = String((args && args.filename) || "").trim();
      if (!filename) return fail("缺少文件名");
      const base = path.basename(filename.replace(/\\/g, "/"));
      const ext = path.extname(base).toLowerCase();
      const kind = kindOfExt(ext);
      if (!kind) {
        return fail(unsupportedFormatMessage(base));
      }
      const rawBase64 = typeof (args && args.base64) === "string" ? args.base64 : "";
      if (!rawBase64) return fail("缺少文件内容（base64 为空）");
      const buf = Buffer.from(rawBase64.replace(/^data:[^;]*(;charset=[^;]+)?;base64,/i, ""), "base64");
      if (!buf.length) return fail("文件内容解码后为空，请重试");

      const limitByKind = { video: VIDEO_LIMIT, pdf: PDF_LIMIT, text: IMPORT_TEXT_LIMIT, image: IMAGE_LIMIT };
      const labelByKind = { video: "短视频", pdf: "PDF 文档", text: "文本", image: "图片" };
      const limit = limitByKind[kind] || IMAGE_LIMIT;
      if (buf.length > limit) {
        const label = labelByKind[kind] || "文件";
        const extra = kind === "pdf" ? "；PDF 单批最多同时导入 20 份，请分批拖入" : "";
        return fail(`${label}超过 ${mbLabel(limit)} 上限（当前 ${(buf.length / 1024 / 1024).toFixed(2)} MiB）${extra}，请压缩或换小文件`);
      }

      const dir = path.join(VAULT_ROOT, ASSET_DIR);
      await resolveInsideVaultRealPath(dir);
      await fs.mkdir(dir, { recursive: true });
      const safeName = sanitizeAssetName(base, ext);
      let target = path.join(dir, safeName);
      const inside = path.relative(dir, target);
      if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) {
        return fail("文件名清洗后越出 assets 目录");
      }
      if (await statSafe(target)) {
        const stem = safeName.slice(0, safeName.length - ext.length);
        target = path.join(dir, `${stem}-${Date.now()}${ext}`);
      }
      await resolveInsideVaultRealPath(target);
      await fs.writeFile(target, buf);

      const filePath = normalizeObsidianFileRef(relOf(target));
      const structured = {
        filePath,
        kind,
        bytes: buf.length,
        mimeType: mimeOf(ext),
        attachmentDir: ASSET_DIR,
      };
      // T10-2：图片顺手把真实宽高回给前端，占位卡原地替换时直接按原图比例更新节点尺寸。
      if (kind === "image") {
        const dims = imageSizeOf(buf, ext);
        if (dims && dims.width > 0 && dims.height > 0) {
          structured.width = Math.round(dims.width * 100) / 100;
          structured.height = Math.round(dims.height * 100) / 100;
        }
      }
      await appendLog({
        kind: "import_asset",
        actor: "human",
        tool: "app_import_asset",
        filePath,
        assetKind: kind,
        bytes: buf.length,
        canvasPath: (args && args.canvasPath) || relOf(path.resolve(VAULT_ROOT, DEFAULT_CANVAS)),
      });
      return {
        content: [textBlock(`已导入 ${filePath}（${(buf.length / 1024).toFixed(1)} KiB）`)],
        structuredContent: structured,
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_open_vault_file",
  {
    title: "用系统默认程序打开文件",
    description: "把工作区里的单个文件交给本机默认程序（PDF 用阅读器、代码用编辑器）；非 Windows 只返回路径。",
    inputSchema: {
      filePath: z.string().describe("相对工作区根目录的文件路径"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_open_vault_file");
      const target = await resolveVaultFileReal(args && args.filePath);
      await resolveInsideVaultRealPath(target);
      const stat = await statSafe(target);
      if (!stat || !stat.isFile()) return fail(`文件不存在：${args.filePath}`);
      const filePath = relOf(target);
      // XH_NO_SPAWN=1 时只回路径：自动化测试不真拉起外部程序。
      const canSpawn = process.platform === "win32" && process.env.XH_NO_SPAWN !== "1";
      if (!canSpawn) {
        await appendLog({ kind: "open_file", actor: "human", tool: "app_open_vault_file", filePath, spawned: false });
        return {
          content: [textBlock(`当前环境不自动弹窗，文件在这里：${filePath}`)],
          structuredContent: { opened: false, filePath, note: "非 Windows 或已关闭弹窗，仅返回路径" },
        };
      }
      const child = spawn("explorer.exe", [target], { detached: true, stdio: "ignore" });
      child.unref();
      await appendLog({ kind: "open_file", actor: "human", tool: "app_open_vault_file", filePath, spawned: true });
      return {
        content: [textBlock(`已用系统默认程序打开 ${filePath}`)],
        structuredContent: { opened: true, filePath },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_list_canvases",
  {
    title: "列工作区画布",
    description: "列出工作区里的 .canvas 文件，供界面切换画布与新建空白画布时对照。",
    inputSchema: {
      folder: z.string().optional().describe("相对工作区的子目录，省略则列整个工作区"),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const dir = args && args.folder ? await resolveVaultFileReal(args.folder) : await resolveInsideVaultRealPath(VAULT_ROOT);
      await resolveInsideVaultRealPath(dir);
      const canvases = await listCanvasFiles(dir, 2);
      return {
        content: [textBlock(`工作区共 ${canvases.length} 张画布：${canvases.map((c) => c.path).join("、") || "（空）"}`)],
        structuredContent: { folder: relOf(dir) || ".", canvases, count: canvases.length },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

// —— 第 1 页玄关：工作区主题匣总览、本地技能扫描与建匣 ——

/** 主题匣目录里不放这些：资源库、依赖目录与技能目录本身。 */
const OVERVIEW_SKIP_DIRS = new Set(["assets", "skills", ".skills", "node_modules"]);
const SKILL_DIR_NAMES = ["skills", ".skills"];

async function resolveVaultPathReal(input) {
  let target;
  try {
    target = resolveVaultFile(input);
  } catch {
    throw new Error(`主题匣路径越出工作区根目录：${input}`);
  }
  await resolveInsideVaultRealPath(target);
  return target;
}

async function readTextSafe(target) {
  try {
    return await fs.readFile(target, "utf8");
  } catch {
    return "";
  }
}

/** 知识卡取标题：先认 YAML 头里的 title，再认一级标题，都没有就退回文件名。 */
function headingOf(markdown) {
  const raw = String(markdown || "");
  const headMatch = raw.match(/^---[\s\S]*?\btitle:\s*["']?(.+?)["']?\s*$/m);
  const hashMatch = raw.match(/^#\s+(.+)$/m);
  const line = String((hashMatch && hashMatch[1]) || (headMatch && headMatch[1]) || "")
    .replace(/[#*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return "";
  return line.length > 42 ? `${line.slice(0, 42)}…` : line;
}

/** 知识卡三章节的别名表：中英两套写法都认，key 顺序就是 WHY → HOW → BOUNDARY。 */
const CARD_SECTIONS = {
  whatSolved: ["解决什么", "破局因果", "why"],
  understanding: ["我的理解", "个人理解", "understanding"],
  howTo: ["怎么做", "最小动作", "how"],
  boundary: ["适用边界", "边界", "boundary"],
};

/** 小标题归到哪一栏：认不出就返回空串，不硬塞。 */
function sectionKeyOf(heading) {
  const text = String(heading || "").replace(/[#*`]/g, "").replace(/\s+/g, "").toLowerCase();
  if (!text) return "";
  for (const [key, aliases] of Object.entries(CARD_SECTIONS)) {
    if (aliases.some((alias) => text.includes(alias))) return key;
  }
  return "";
}

/** 知识卡正文按 `## 小标题` 切段；顺带兼容 `- 解决什么：…` 这种单行旧写法。 */
function parseCardSections(markdown) {
  const out = { whatSolved: "", understanding: "", howTo: "", boundary: "" };
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const bucket = { whatSolved: [], understanding: [], howTo: [], boundary: [] };
  let current = "";
  for (const line of lines) {
    const head = line.match(/^##\s+(.+?)\s*$/);
    if (head) {
      current = sectionKeyOf(head[1]);
      continue;
    }
    if (/^#\s+/.test(line)) {
      current = "";
      continue;
    }
    if (!current) continue;
    bucket[current].push(line);
  }
  for (const key of Object.keys(out)) out[key] = bucket[key].join("\n").trim();
  if (!out.whatSolved || !out.understanding || !out.howTo || !out.boundary) {
    for (const line of lines) {
      const bullet = line.match(/^\s*[-*]\s*([^：:]{2,10})[：:]\s*(.+)$/);
      if (!bullet) continue;
      const key = sectionKeyOf(bullet[1]);
      if (key && !out[key]) out[key] = bullet[2].trim();
    }
  }
  return out;
}

/** YAML 头只取用得到的几个键：标题、归档时间与标签。 */
function frontMatterOf(markdown) {
  const raw = String(markdown || "").replace(/\r\n/g, "\n");
  const hit = raw.match(/^---\n([\s\S]*?)\n---/);
  const map = {};
  if (!hit) return map;
  for (const line of hit[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    map[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return map;
}

/** 标签：`["flex", "高度"]` 与 `flex, 高度` 两种写法都吃。 */
function tagsOf(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  return raw
    .replace(/^\[|\]$/g, "")
    .split(/[,，]/)
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean)
    .slice(0, 6);
}

/** 版本号换成可比较的整数：v1.2 记作 102。 */
function versionCodeOf(version) {
  const parsed = parseCardVersion(version);
  return parsed.major * 100 + parsed.minor;
}

/** 版本号去重升序。 */
function sortVersions(list) {
  return [...new Set((Array.isArray(list) ? list : []).filter(Boolean))]
    .sort((a, b) => versionCodeOf(a) - versionCodeOf(b));
}

/** 迭代记录表的列序：与 buildKnowledgeCardMarkdown 的输出保持一致。 */
const REVISION_KEYS = Object.freeze([
  "version", "at", "thisRoundLayer", "beforeDoing", "correctedBy", "currentDoing", "note",
]);

/** 从 `## 迭代记录` 表格提取历史行；跳过表头与分隔线，供后续修订续写。 */
function parseRevisionTable(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^##\s+迭代记录\s*$/.test(line.trim()));
  if (start < 0) return [];
  const rows = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (/^#{1,6}\s+/.test(line)) break;
    if (!line.startsWith("|")) continue;
    const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    if (cells.length < 2) continue;
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    if (cells[0] === "版本") continue;
    const row = {};
    REVISION_KEYS.forEach((key, index) => { row[key] = cells[index] || ""; });
    if (!row.version) continue;
    rows.push(row);
  }
  return rows;
}

/** 侧车历史快照：扫描同目录 `.card.versions/<stem>-v*.md`，按版本号升序。 */
async function listCardVersions(cardAbsPath) {
  const dirAbs = path.join(path.dirname(cardAbsPath), CARD_VERSIONS_DIR);
  await resolveInsideVaultRealPath(dirAbs);
  const stem = path.basename(cardAbsPath).replace(/\.card\.md$/i, "");
  let names = [];
  try {
    names = await fs.readdir(dirAbs);
  } catch {
    return { versions: [], files: [] };
  }
  const seen = new Set();
  const files = [];
  for (const name of names) {
    if (!name.startsWith(`${stem}-`) || !/\.md$/i.test(name)) continue;
    const hit = name.slice(stem.length + 1).match(/^(v\d+\.\d+)(?:-\d+)*\.md$/i);
    if (!hit) continue;
    const abs = path.join(dirAbs, name);
    if (seen.has(abs)) continue;
    try {
      await resolveInsideVaultRealPath(abs);
    } catch {
      continue;
    }
    seen.add(abs);
    files.push({ version: parseCardVersion(hit[1]).label, path: relOf(abs) });
  }
  files.sort((a, b) => versionCodeOf(a.version) - versionCodeOf(b.version) || a.path.localeCompare(b.path));
  const versions = [];
  for (const item of files) if (!versions.includes(item.version)) versions.push(item.version);
  return { versions, files };
}

/** 画布配对知识卡的版本摘要：没有卡就返回 null，供打开与读取两条通道共用。 */
async function pairedCardOf(target) {
  const cardAbs = knowledgeCardPathOf(target);
  if (!(await statSafe(cardAbs))) return null;
  const info = await readCardInfo(cardAbs);
  return { cardPath: relOf(cardAbs), version: info.version, versions: info.versions };
}

/** 一张 .card.md 回读成四栏 + 标签 + 归档时间 + 版本链 + 草稿标记。 */
async function readCardInfo(absPath) {
  await resolveInsideVaultRealPath(absPath);
  const raw = await readTextSafe(absPath);
  const front = frontMatterOf(raw);
  const sections = parseCardSections(raw);
  const ownVersion = parseCardVersion(front.version || "v1.0").label;
  const listed = await listCardVersions(absPath);
  return {
    title: headingOf(raw),
    whatSolved: sections.whatSolved,
    understanding: sections.understanding,
    howTo: sections.howTo,
    boundary: sections.boundary,
    archivedAt: front.archivedAt || front.archived_at || "",
    tags: tagsOf(front.tags),
    sourceCanvas: front.sourceCanvas || "",
    version: ownVersion,
    // YAML 头里写了 status: "draft" 就是还没收口的草稿，其余一律按正式收口读。
    status: front.status === "draft" ? "draft" : "sealed",
    rolledBackFrom: front.rolledBackFrom || "",
    revisions: parseRevisionTable(raw),
    versions: sortVersions([...listed.versions, ownVersion]),
  };
}

function stemOf(filePath) {
  return String(filePath || "")
    .split("/").pop()
    .replace(/\.card\.md$/i, "")
    .replace(/\.canvas$/i, "");
}

/** 文件名自带 `06 ·` 这种编号：编号优先留着，别被问题卡里另写的标题盖掉。 */
function hasSerialPrefix(text) {
  return /^\d{1,3}\s*[·・.、:：-]/.test(String(text || "").trim());
}

/** 画布首张问题卡：按内存里的坐标从左上角取第一张，给思考中的卡兜一句摘要。 */
async function readCanvasDraft(absPath) {
  await resolveInsideVaultRealPath(absPath);
  const raw = await readTextSafe(absPath);
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { title: "", summary: "" };
  }
  const nodes = Array.isArray(parsed && parsed.nodes) ? parsed.nodes : [];
  const texts = nodes
    .filter((node) => node && typeof node.text === "string" && node.text.trim())
    .sort((a, b) => (
      (Number(a.y) || 0) - (Number(b.y) || 0) || (Number(a.x) || 0) - (Number(b.x) || 0)
    ));
  const first = texts[0];
  if (!first) return { title: "", summary: "" };
  const lines = first.text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s*/, "").replace(/^[-*]\s*/, "").trim())
    .filter(Boolean);
  const title = (lines[0] || "").slice(0, 42);
  const summary = lines.slice(1).join(" ").replace(/\s+/g, " ").trim().slice(0, 64);
  return { title, summary };
}

/** 技能文件摘要：跳过标题行与 YAML 头，取第一句能读的话。 */
function summaryOf(raw) {
  const lines = String(raw || "").split("\n");
  let inFront = false;
  for (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    if (text === "---") { inFront = !inFront; continue; }
    if (inFront) continue;
    if (text.startsWith("#")) continue;
    if (/^[-*]\s*$/.test(text)) continue;
    const clean = text.replace(/^[-*]\s*/, "").replace(/[`*]/g, "").trim();
    if (!clean) continue;
    return clean.length > 120 ? `${clean.slice(0, 120)}…` : clean;
  }
  return "";
}

/** 一个目录里（可下探两层）的 .canvas 与 .card.md，扫描时就顺手读回内容。 */
async function collectTopicFiles(dirAbs, depth = 2) {
  const canvases = [];
  const cards = [];
  let entries = [];
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return { canvases, cards };
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      if (depth <= 0) continue;
      try {
        await resolveInsideVaultRealPath(full);
      } catch {
        continue;
      }
      const nested = await collectTopicFiles(full, depth - 1);
      canvases.push(...nested.canvases);
      cards.push(...nested.cards);
      continue;
    }
    try {
      await resolveInsideVaultRealPath(full);
    } catch {
      continue;
    }
    const stat = await statSafe(full);
    const mtimeMs = stat ? stat.mtimeMs : 0;
    if (/\.canvas$/i.test(entry.name)) {
      // 冲突副本只在磁盘留档，玄关清单默认排除，免得用户以为同一张卡重复或丢了。
      if (isConflictCopyPath(entry.name)) continue;
      canvases.push({ path: relOf(full), title: entry.name.replace(/\.canvas$/i, ""), mtimeMs });
    } else if (/\.card\.md$/i.test(entry.name)) {
      const info = await readCardInfo(full);
      cards.push({
        path: relOf(full),
        title: info.title || entry.name.replace(/\.card\.md$/i, ""),
        mtimeMs,
        whatSolved: info.whatSolved,
        understanding: info.understanding,
        howTo: info.howTo,
        boundary: info.boundary,
        archivedAt: info.archivedAt,
        tags: info.tags,
        version: info.version,
        versions: info.versions,
        status: info.status,
      });
    }
  }
  return { canvases, cards };
}

/** 编号统一补两位：01、02……，读起来一列对齐。 */
function padSerial(value) {
  return String(Math.max(0, Number(value) || 0)).padStart(2, "0");
}

/** 标题自带编号：「07 · 网格列宽对不齐」→ 7；没写编号返回 null。 */
function serialNumberOf(title) {
  const hit = String(title || "").trim().match(/^(\d{1,3})\s*[·・.、:：-]/);
  return hit ? Number(hit[1]) : null;
}

/**
 * 主题匣条目：同一个 stem 只出一条 —— 有 .card.md 就以卡为正身，同名画布只当它的来处。
 * 草稿卡（YAML 头 status: "draft"）与没有卡的画布都算「待破壁」，不占封存数。
 * 去重后按「已有编号 → 时间 → 名称」排好，再发一套 01..N 连续流水号：
 * 草稿与已封存共用同一号段、不各自从 01 起算，撞号或缺号一律重排。
 */
async function topicItemsOf(canvases, cards) {
  const canvasByStem = new Map(canvases.map((item) => [stemOf(item.path), item]));
  const cardByStem = new Map(cards.map((item) => [stemOf(item.path), item]));
  const items = [];

  for (const [stem, card] of cardByStem) {
    const paired = canvasByStem.get(stem);
    const draft = paired
      ? await readCanvasDraft(path.resolve(VAULT_ROOT, paired.path))
      : { title: "", summary: "" };
    const isDraft = card.status === "draft";
    items.push({
      kind: "card",
      title: card.title || stem,
      path: card.path,
      mtimeMs: card.mtimeMs,
      whatSolved: card.whatSolved,
      understanding: card.understanding || "",
      howTo: card.howTo,
      boundary: card.boundary,
      archivedAt: card.archivedAt,
      tags: card.tags,
      version: card.version,
      versions: card.versions,
      status: isDraft ? "draft" : "sealed",
      sealed: !isDraft,
      draftSummary: draft.summary,
      pairedCanvasPath: paired ? paired.path : "",
    });
  }

  // 只有 .canvas 没有 .card.md 的才是还在想的条目：有卡的同名画布绝不单独再算一条。
  for (const [stem, canvas] of canvasByStem) {
    if (cardByStem.has(stem)) continue;
    const draft = await readCanvasDraft(path.resolve(VAULT_ROOT, canvas.path));
    const draftTitle = hasSerialPrefix(canvas.title) ? canvas.title : (draft.title || canvas.title);
    items.push({
      kind: "canvas",
      title: draftTitle,
      path: canvas.path,
      mtimeMs: canvas.mtimeMs,
      draftSummary: draft.summary,
      version: "",
      versions: [],
      status: "draft",
      sealed: false,
      pairedCanvasPath: canvas.path,
      archivedCardPath: "",
    });
  }

  // 编号顺序：自带编号的在前（小的在前），没编号的排最后；同级按时间新的在前，再按名称。
  const ordered = [...items].sort((a, b) => {
    const an = serialNumberOf(a.title);
    const bn = serialNumberOf(b.title);
    if (an !== bn) {
      if (an == null) return 1;
      if (bn == null) return -1;
      return an - bn;
    }
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return String(a.title).localeCompare(String(b.title), "zh");
  });

  // 重号或缺号一律重排：按落位顺序发 01..N，同一匣里绝不出现两个 01。
  const usedSerials = new Set();
  let cursor = 1;
  for (const item of ordered) {
    while (usedSerials.has(cursor)) cursor += 1;
    usedSerials.add(cursor);
    item.serialNumber = cursor;
    item.serial = padSerial(cursor);
    cursor += 1;
  }

  // 条目数组仍按时间新的在前：最近一张卡名与匣间排序都读这个顺序。
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 主题匣汇总：封存与待破两笔账分开放，总条数恒等于两者之和，前端直接读。 */
function folderEntryOf(folderId, title, items) {
  return {
    folderId,
    title,
    sealedCount: items.filter((item) => item.sealed === true).length,
    activeCount: items.filter((item) => !item.sealed).length,
    latestCardTitle: items.length ? items[0].title : "",
    items,
  };
}

/** 知识卡片摘要压成单行：只取「解决什么」的第一段，超长截断。 */
function summaryLineOf(text) {
  const line = String(text || "").replace(/\s+/g, " ").trim();
  if (!line) return "";
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}

/** 技能目录扫描：.card.md 知识卡片、.skill.md 技能卡与 .layout.json 布局模板都当可复用方法收进来。 */
async function scanSkillDir(dirAbs, depth = 2) {
  const out = [];
  let entries = [];
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      if (depth <= 0) continue;
      try {
        await resolveInsideVaultRealPath(full);
      } catch {
        continue;
      }
      out.push(...(await scanSkillDir(full, depth - 1)));
      continue;
    }
    const isMethod = /\.card\.md$/i.test(entry.name);
    const isSkill = /\.skill\.md$/i.test(entry.name);
    const isLayout = /\.layout\.json$/i.test(entry.name);
    if (!isMethod && !isSkill && !isLayout) continue;
    try {
      await resolveInsideVaultRealPath(full);
    } catch {
      continue;
    }
    const stat = await statSafe(full);
    const raw = await readTextSafe(full);
    const front = isLayout ? {} : frontMatterOf(raw);
    const name = entry.name
      .replace(/\.card\.md$/i, "")
      .replace(/\.skill\.md$/i, "")
      .replace(/\.layout\.json$/i, "");
    let summary = "";
    let understanding = "";
    if (isMethod) {
      const sections = parseCardSections(raw);
      summary = summaryLineOf(sections.whatSolved) || summaryOf(raw);
      understanding = sections.understanding || "";
    } else if (isSkill) {
      summary = summaryOf(raw);
    } else {
      try {
        const parsed = JSON.parse(raw);
        const nodes = Array.isArray(parsed && parsed.nodes) ? parsed.nodes.length : 0;
        summary = nodes ? `布局模板：${nodes} 个节点，点开可照它起一张新画布` : "布局模板：骨架文件";
      } catch {
        summary = "布局模板：JSON 暂时读不动，点开看原文";
      }
    }
    out.push({
      id: relOf(full),
      name,
      kind: isMethod ? "method" : isSkill ? "skill" : "layout",
      title: isLayout ? name : (front.title || headingOf(raw) || name),
      trigger: isLayout ? "" : (front.trigger || ""),
      version: isLayout ? "" : parseCardVersion(front.version || "v1.0").label,
      tags: isLayout ? [] : tagsOf(front.tags),
      path: relOf(full),
      understanding,
      summary: summary || "（这份文件还没写摘要）",
      mtimeMs: stat ? stat.mtimeMs : 0,
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

registerAppTool(
  server,
  "app_list_workspace_overview",
  {
    title: "总览工作区主题匣",
    description: [
      "扫描工作区一级文件夹与根目录画布，归并成主题匣列表：每匣给出封存数（.card.md）、待破数（.canvas）、最近一张卡名与全部条目概要。",
      "同时扫描工作区 skills/ 或 .skills/ 下的 .card.md 方法知识卡、.skill.md 技能卡与 .layout.json 布局模板，作为「我的方法与技能」的只读清单。",
      "只读：不写盘、不写日志；目录尚空时返回空数组，由界面自己给示范列表。",
    ].join(""),
    inputSchema: {
      includeSkills: z.boolean().optional().describe("是否一并扫描技能目录，默认 true"),
    },
    _meta: APP_ONLY_META,
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const folders = [];

      // 根目录画布自成一只「未归匣」：不硬塞进任何主题目录。
      const rootFiles = await collectTopicFiles(VAULT_ROOT, 0);
      if (rootFiles.canvases.length || rootFiles.cards.length) {
        folders.push(folderEntryOf("", "根目录", await topicItemsOf(rootFiles.canvases, rootFiles.cards)));
      }

      const entries = await fs.readdir(VAULT_ROOT, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith(".") || OVERVIEW_SKIP_DIRS.has(entry.name)) continue;
        const dirAbs = path.join(VAULT_ROOT, entry.name);
        try {
          await resolveInsideVaultRealPath(dirAbs);
        } catch {
          continue;
        }
        const found = await collectTopicFiles(dirAbs);
        if (!found.canvases.length && !found.cards.length) continue;
        folders.push(folderEntryOf(entry.name, entry.name, await topicItemsOf(found.canvases, found.cards)));
      }
      folders.sort((a, b) => {
        const at = a.items.length ? a.items[0].mtimeMs : 0;
        const bt = b.items.length ? b.items[0].mtimeMs : 0;
        if (bt !== at) return bt - at;
        return a.title.localeCompare(b.title, "zh");
      });

      let skills = [];
      if (!args || args.includeSkills !== false) {
        for (const name of SKILL_DIR_NAMES) {
          const dirAbs = path.join(VAULT_ROOT, name);
          const stat = await statSafe(dirAbs);
          if (!stat || !stat.isDirectory()) continue;
          try {
            await resolveInsideVaultRealPath(dirAbs);
          } catch {
            continue;
          }
          skills = skills.concat(await scanSkillDir(dirAbs));
        }
      }

      const sealed = folders.reduce((sum, item) => sum + item.sealedCount, 0);
      const active = folders.reduce((sum, item) => sum + item.activeCount, 0);
      return {
        content: [textBlock(`工作区 ${folders.length} 只主题匣 · 封存 ${sealed} 张 · 待破 ${active} 张 · 知识卡片与技能 ${skills.length} 份`)],
        structuredContent: { folders, skills, vaultDir: VAULT_ROOT },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

/** 知识卡片只认这三种后缀：知识卡片、技能卡与布局模板。 */
const METHOD_FILE_RE = /\.(card\.md|skill\.md|layout\.json)$/i;

/** 软链与大小写差异都算过之后的真实路径；读不到就返回空串。 */
async function realPathOf(target) {
  try {
    return await fs.realpath(target);
  } catch {
    return "";
  }
}

/** 子路径是否真正落在某个目录内部：用真实路径比较，挡住软链逃逸。 */
function isInsideDir(parentReal, childReal) {
  if (!parentReal || !childReal) return false;
  const rel = path.relative(normalizeRealForCompare(parentReal), normalizeRealForCompare(childReal));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * 知识卡片路径守卫：先过工作区根目录，再物理校验真实路径必须落在 skills/ 或 .skills/ 内。
 * 允许省略 `skills/` 前缀，依次到这两个目录下按文件名找；越界、绝对路径与普通画布一律拒绝。
 */
async function resolveMethodCardTarget(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("必须给出知识卡片路径，例如 skills/01-模糊需求澄清.card.md");
  if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    throw new Error(`知识卡片只收工作区内的相对路径，绝对路径直接拒绝：${raw}`);
  }
  if (raw.replace(/\\/g, "/").split("/").includes("..")) {
    throw new Error(`知识卡片路径不能带 ..，只能在 skills/ 或 .skills/ 内取：${raw}`);
  }
  const fromRoot = resolveVaultFile(raw);
  if (!METHOD_FILE_RE.test(raw)) {
    throw new Error(`只收工作区 skills/ 或 .skills/ 内的 .card.md（知识卡片）、.skill.md（技能卡）或 .layout.json（布局模板），这里给的是：${raw}`);
  }
  const candidates = [fromRoot];
  if (!/^(skills|\.skills)[\\/]/i.test(raw)) {
    for (const dirName of SKILL_DIR_NAMES) candidates.push(path.join(VAULT_ROOT, dirName, raw));
  }
  const vaultReal = await vaultRootRealOf(VAULT_ROOT);
  const allowedDirs = [];
  for (const dirName of SKILL_DIR_NAMES) {
    const dirReal = await realPathOf(path.join(VAULT_ROOT, dirName));
    if (dirReal && isStrictlyInsideReal(vaultReal, dirReal)) allowedDirs.push(dirReal);
  }
  for (const candidate of candidates) {
    if (!METHOD_FILE_RE.test(candidate)) continue;
    const stat = await statSafe(candidate);
    if (!stat || !stat.isFile()) continue;
    const real = await realPathOf(candidate);
    if (real && isStrictlyInsideReal(vaultReal, real) && allowedDirs.some((dirReal) => isInsideDir(dirReal, real))) {
      return { abs: real, mtimeMs: stat.mtimeMs };
    }
  }
  throw new Error(`知识卡片路径不在工作区 skills/ 或 .skills/ 目录内部，已拒绝：${raw}`);
}

server.registerTool(
  "list_method_cards",
  {
    title: "列出工作区知识卡片",
    description: [
      "只读扫描工作区 skills/ 与 .skills/ 下的知识卡片（.card.md），返回 id、name、title、trigger（触发场景）、summary、version（版本号）、tags（标签）、path 与 mtimeMs（文件修改时间戳）。",
      "默认只列 .card.md；includeAll（是否一并列出）为 true 时，连 .skill.md 技能卡与 .layout.json 布局模板一起返回，并按 kind（类型）区分。",
      "先看清单按 trigger 匹配，再用 read_method_card 拉取最贴切的 1 张，不把全文一次塞满上下文。",
      "只读：不写盘、不写日志。",
    ].join(""),
    inputSchema: {
      includeAll: z.boolean().optional().describe("是否连同 .skill.md 与 .layout.json 一起列出，默认 false"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const found = [];
      for (const dirName of SKILL_DIR_NAMES) {
        const dirAbs = path.join(VAULT_ROOT, dirName);
        const stat = await statSafe(dirAbs);
        if (!stat || !stat.isDirectory()) continue;
        try {
          await resolveInsideVaultRealPath(dirAbs);
        } catch {
          continue;
        }
        found.push(...(await scanSkillDir(dirAbs)));
      }
      const includeAll = Boolean(args && args.includeAll);
      const cards = found
        .filter((item) => includeAll || item.kind === "method")
        .sort((a, b) => a.path.localeCompare(b.path))
        .map((item) => ({
          id: item.id,
          name: item.name,
          kind: item.kind,
          title: item.title,
          trigger: item.trigger,
          summary: item.summary,
          version: item.version,
          tags: item.tags,
          path: item.path,
          mtimeMs: item.mtimeMs,
        }));
      const label = includeAll ? "知识卡片、技能卡与布局模板" : "知识卡片（.card.md）";
      return {
        content: [textBlock(`工作区${label} 共 ${cards.length} 张`)],
        structuredContent: { cards, count: cards.length, dirs: [...SKILL_DIR_NAMES], includeAll },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

server.registerTool(
  "read_method_card",
  {
    title: "读取一张知识卡片",
    description: [
      "按相对工作区的路径读取一张知识卡片全文，返回 title、trigger（触发场景）、version（版本号）、tags（标签）、whatSolved（解决什么）、understanding（我的理解）、howTo（怎么做）、boundary（适用边界）与原文 content（正文）。",
      "路径可写 skills/01-模糊需求澄清.card.md，也可只写文件名；最终真实路径必须落在工作区 skills/ 或 .skills/ 目录内部，后缀只认 .card.md、.skill.md、.layout.json。",
      "任何 ../、绝对路径或指向普通画布的请求一律拒绝；只读：不写盘、不写日志。",
    ].join(""),
    inputSchema: {
      path: z.string().describe("相对工作区的知识卡片路径，如 skills/01-模糊需求澄清.card.md，也可只写文件名"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const target = await resolveMethodCardTarget(args && args.path);
      const raw = await fs.readFile(target.abs, "utf8");
      const front = frontMatterOf(raw);
      const sections = parseCardSections(raw);
      const isMethod = /\.card\.md$/i.test(target.abs);
      const isSkill = /\.skill\.md$/i.test(target.abs);
      const name = path.basename(target.abs)
        .replace(/\.card\.md$/i, "")
        .replace(/\.skill\.md$/i, "")
        .replace(/\.layout\.json$/i, "");
      const card = {
        path: relOf(target.abs),
        name,
        kind: isMethod ? "method" : isSkill ? "skill" : "layout",
        title: front.title || headingOf(raw) || name,
        trigger: front.trigger || "",
        version: parseCardVersion(front.version || "v1.0").label,
        tags: tagsOf(front.tags),
        whatSolved: sections.whatSolved,
        understanding: sections.understanding,
        howTo: sections.howTo,
        boundary: sections.boundary,
        mtimeMs: target.mtimeMs,
        content: raw,
      };
      const head = [
        `知识卡片 ${card.path}`,
        `标题：${card.title}`,
        `触发：${card.trigger || "未写"}`,
        `版本：${card.version}`,
      ].join("\n");
      return { content: [textBlock(`${head}\n\n${raw}`)], structuredContent: card };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_create_folder_topic",
  {
    title: "新建主题匣",
    description: [
      "按名字在工作区下建一只主题匣目录，并把它初始化成能直接开画的起手包：1 张问题卡（problem）的单卡 <name>.canvas、版本 2 的 .canvas.meta.json 与同目录 .log.md。",
      "名称带路径分隔符或 .. 一律拒收，落点由工作区路径守卫再校一次；同名主题匣已存在时明确拒绝，不覆盖任何已有内容。",
    ].join(""),
    inputSchema: {
      name: z.string().describe("主题匣名称，只用在同一层目录内，不带任何路径成分"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_create_folder_topic");
      const raw = String((args && args.name) || "").trim();
      if (!raw) return fail("主题匣名称是空的：先给它起一个自己能认出来的名字");
      if (raw.includes("..") || /[\\/]/.test(raw)) {
        return fail(`主题匣名称只能留在同一层，不能带路径分隔符或 ..：${raw}`);
      }
      const title = raw.replace(/\s+/g, " ").slice(0, 40);
      if (!title) return fail("主题匣名称清洗后是空的，换一个能读的名字");

      const dirAbs = await resolveVaultPathReal(title);
      const canvasTarget = path.join(dirAbs, `${title}.canvas`);
      // 画布落点再走一次真实路径守卫：主题目录里也不能有软链或路径成分逃出去。
      await resolveInsideVaultRealPath(canvasTarget);
      return await withFileLock(canvasTarget, async () => {
        const dirStat = await statSafe(dirAbs);
        if (dirStat && !dirStat.isDirectory()) {
          return fail(`同名文件已经占着这个名字，建不了主题匣：${title}`);
        }
        if (await statSafe(canvasTarget)) {
          return fail(`同名主题匣已经存在：${title}。直接点开它就行，这次没有覆盖任何内容。`);
        }

        const seed = buildAnchorSeed(title, []);
        const written = await writeCanvas(
          canvasTarget,
          { nodes: seed.nodes, edges: seed.edges },
          seed.meta,
          {
            action: "人类·app_create_folder_topic 新建主题匣",
            changedNodes: seed.nodes.length,
            at: new Date().toISOString(),
            note: "起手 1 张问题卡（problem）",
          },
        );
        const canvasPath = relOf(canvasTarget);
        await appendLog({ kind: "create_folder_topic", canvasPath, actor: "human", tool: "app_create_folder_topic" });

        return {
          content: [textBlock(`已建主题匣 ${title}：${canvasPath}、.canvas.meta.json（version 2）与 .log.md 三件同步落盘`)],
          structuredContent: {
            folderId: title,
            title,
            canvasPath,
            mtimeMs: written.mtimeMs,
            files: written.files,
          },
        };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_open_vault_folder",
  {
    title: "打开工作区文件夹",
    description: "在系统文件管理器里打开工作区目录；非 Windows 系统只返回路径，不强行弹窗。",
    inputSchema: {
      folder: z.string().optional().describe("相对工作区的子目录，省略则打开工作区根目录"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_open_vault_folder");
      const target = args && args.folder
        ? await resolveVaultFileReal(args.folder)
        : await resolveInsideVaultRealPath(VAULT_ROOT);
      await resolveInsideVaultRealPath(target);
      const stat = await statSafe(target);
      if (!stat || !stat.isDirectory()) return fail(`目录不存在：${relOf(target) || target}`);
      if (process.platform === "win32") {
        const child = spawn("explorer.exe", [target], { detached: true, stdio: "ignore" });
        child.unref();
        await appendLog({ kind: "open_folder", folder: target, actor: "human", tool: "app_open_vault_folder" });
        return {
          content: [textBlock(`已在资源管理器打开 ${target}`)],
          structuredContent: { opened: true, folder: target },
        };
      }
      return {
        content: [textBlock(`当前系统不会自动弹窗，请手动打开：${target}`)],
        structuredContent: { opened: false, folder: target, note: "非 Windows 系统仅返回路径" },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_reload_latest_canvas",
  {
    title: "重拉磁盘最新画布",
    description: "冲突发生后重新读取磁盘当前版本，供界面切换回最新态。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      const summary = makeSummary(data.canvas);
      await appendLog({ kind: "reload", canvasPath: relOf(target), nodeCount: summary.nodeCount });
      return {
        content: [textBlock(`已重拉 ${relOf(target)}`)],
        structuredContent: {
          reloaded: true,
          canvasPath: relOf(target),
          canvas: data.canvas,
          meta: data.meta,
          mtimeMs: data.mtimeMs,
          summary,
          detective: detectiveOf(data.canvas, data.meta),
        },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

// —— 手写收口：知识卡与画布同目录配对，一拷就全带走 ——

/** 知识卡落点：与 .canvas 同目录同源的 <stem>.card.md。 */
function knowledgeCardPathOf(target) {
  return `${target.replace(/\.canvas$/i, "")}.card.md`;
}

/** 收口栏位的空白与占位判定：返回空串表示可收，非空串就是给本人看的原因。 */
function closeoutFieldFail(label, value) {
  const hit = findPlaceholderHit(value);
  if (!hit) return "";
  if (hit === "空白") return `${label}是空的：这一栏必须本人手写，不能空白过关`;
  return `${label}像占位内容（${hit}）：换成你自己真走一遍的那句话。`;
}

/** 画布上至少一张真正写下的有效卡：file / link 有路径，text 正文非空且不是占位。 */
function hasEffectiveNode(canvasObj) {
  return ((canvasObj && canvasObj.nodes) || []).some((node) => {
    if (!node) return false;
    if (node.type === "file") return Boolean(String(node.file || "").trim());
    if (node.type === "link") return Boolean(String(node.url || "").trim());
    if (node.type === "text") {
      const text = String(node.text || "").trim();
      return Boolean(text) && !findPlaceholderHit(text);
    }
    return false;
  });
}

/** 真实人类编辑轨迹：同目录 .log.md 的人写标记，或服务端日志里该画布的 human 写入。 */
async function hasVerifiedHumanEdit(canvasTarget) {
  const logMd = logMdPathOf(canvasTarget);
  await resolveInsideVaultRealPath(logMd);
  const logText = await readTextSafe(logMd);
  if (HUMAN_EDIT_LOG_MARKERS.some((marker) => logText.includes(marker))) return true;
  const canvasPath = relOf(canvasTarget);
  const journal = await readTextSafe(LOG_PATH);
  for (const line of journal.split("\n")) {
    if (!line.trim()) continue;
    let entry = null;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || entry.canvasPath !== canvasPath || entry.actor !== "human") continue;
    if (HUMAN_EDIT_TOOLS.has(entry.tool)) return true;
    if (!entry.tool && (entry.kind === "save" || entry.kind === "apply_layout_ops")) return true;
  }
  return false;
}

/**
 * 把当前主卡原文只读归档进同目录 .card.versions/。
 * 同名快照已存在时绝不覆盖，自动补时间戳；返回归档文件绝对路径。
 */
async function archiveCardVersion(cardAbs, version) {
  const dirAbs = path.join(path.dirname(cardAbs), CARD_VERSIONS_DIR);
  const stem = path.basename(cardAbs).replace(/\.card\.md$/i, "");
  const label = parseCardVersion(version).label;
  await resolveInsideVaultRealPath(dirAbs);
  await resolveInsideVaultRealPath(cardAbs);
  await fs.mkdir(dirAbs, { recursive: true });
  let archiveAbs = path.join(dirAbs, `${stem}-${label}.md`);
  await resolveInsideVaultRealPath(archiveAbs);
  let suffix = 0;
  while (await statSafe(archiveAbs)) {
    suffix += 1;
    archiveAbs = path.join(dirAbs, `${stem}-${label}-${Date.now()}${suffix > 1 ? `-${suffix}` : ""}.md`);
    await resolveInsideVaultRealPath(archiveAbs);
  }
  const raw = await fs.readFile(cardAbs, "utf8");
  await fs.writeFile(archiveAbs, raw, "utf8");
  await fs.chmod(archiveAbs, 0o444).catch(() => {});
  return archiveAbs;
}

registerAppTool(
  server,
  "app_save_knowledge_card",
  {
    title: "手写收口成知识卡",
    description: [
      "把本人手写的「解决什么 / 我的理解 / 怎么做 / 适用边界」写进与画布同目录配对的 <stem>.card.md。",
      "标题与三栏逐栏过空白与占位检测：空白、待补、TODO、连续省略号等一律拒收，不提供任何代写通道；「我的理解」可选，写入后随版本完整保留并可回退。",
      "收口前先核查画布上有真实写下的卡片，并在 <name>.log.md 或服务端日志里存在经鉴权的人类编辑轨迹；只靠空白模板或机器人写入不能收口。",
      "首次收口写入 version: \"v1.0\"；再次修订必须写清「这圈加了哪一层」，旧卡原文先只读归档到同目录 .card.versions/，再用递增版本号写回主卡。",
      "同时回写 <name>.canvas.meta.json 的 verifiedAt 与 knowledgeCardPath，并在 <name>.log.md 追加一条只读收口记录。",
      "传 cardPath 时改为原地修订一张已存在的 .card.md（第 2 页单击三栏后落盘用），有同名画布就顺带回写元数据，没有就只改这张卡。",
      "status 传 \"draft\" 时是草稿落盘：免除三槽全满与占位拦截，允许留白逐步补写，写出的卡带 status: \"draft\"，总览里仍算待破壁、不占封存数，也不回写正式 verifiedAt；已经是正式收口的卡严禁降级成草稿。",
    ].join(""),
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布；知识卡落在它同目录"),
      cardPath: z.string().optional().describe("原地修订已存在的 .card.md 时传它的路径，省略则按 canvasPath 同名推导；草稿允许用它第一次建卡"),
      title: z.string().describe("知识卡标题，本人改写后的题目；草稿留空时回退文件名"),
      whatSolved: z.string().describe("解决什么：这轮到底解决了谁的什么问题"),
      understanding: z.string().optional().describe("我的理解：本人对这轮推演独立写下的理解，可留空；写入后随版本完整保留"),
      howTo: z.string().describe("怎么做：本人真实走过的步骤"),
      boundary: z.string().describe("适用边界：什么情况下这套不管用"),
      status: z.enum(["sealed", "draft"]).optional().describe("sealed 正式收口（默认）；draft 草稿落盘，免除三槽校验且允许留白"),
      thisRoundLayer: z.string().optional().describe("这圈加了哪一层：再次修订时必填，写清这一版补上的边界或做法"),
      beforeDoing: z.string().optional().describe("原来怎么做：修订前的旧做法，可留空"),
      correctedBy: z.string().optional().describe("被什么纠正：哪次碰壁或反例让做法改了，可留空"),
      currentDoing: z.string().optional().describe("现在怎么做：这一版改成怎么做，可留空"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_save_knowledge_card");
      const status = args && args.status === "draft" ? "draft" : "sealed";
      const rawCardPath = String((args && args.cardPath) || "").trim();
      let target = null;
      let cardTarget = null;
      if (rawCardPath) {
        cardTarget = await resolveVaultPathReal(rawCardPath);
        if (!/\.card\.md$/i.test(cardTarget)) {
          return fail(`这里只改 .card.md 知识卡：${rawCardPath}`);
        }
        await resolveInsideVaultRealPath(cardTarget);
        // 有同名画布就一起回写元数据；纯独立卡片没有画布，只改这一张卡。
        const paired = cardTarget.replace(/\.card\.md$/i, ".canvas");
        if (await statSafe(paired)) {
          await resolveInsideVaultRealPath(paired);
          target = paired;
        }
      } else {
        target = await resolveCanvasPathReal(args && args.canvasPath);
        cardTarget = knowledgeCardPathOf(target);
        // 再走一次真实路径检查：落点必须在 vault 内，绝不写到外面去。
        await resolveInsideVaultRealPath(cardTarget);
      }

      const lockTarget = target || cardTarget;
      return await withFileLock(lockTarget, async () => {
      const cardExisted = Boolean(await statSafe(cardTarget));
      // 草稿允许第一次建卡：落点仍必须留在工作区内；正式收口只改已经存在的卡。
      if (rawCardPath && !cardExisted && status !== "draft") {
        return fail(`没有这张知识卡：${rawCardPath}。先在画布上收口写一张，再来改它。`);
      }
      const prevInfo = cardExisted ? await readCardInfo(cardTarget) : null;
      const title = String((args && args.title) || "").replace(/\s+/g, " ").trim();
      const whatSolved = String((args && args.whatSolved) || "").trim();
      const howTo = String((args && args.howTo) || "").trim();
      const boundary = String((args && args.boundary) || "").trim();
      const understanding = args && typeof args.understanding === "string"
        ? args.understanding.trim()
        : (prevInfo && prevInfo.understanding ? prevInfo.understanding : "");
      const archivedAt = new Date().toISOString();
      const canvasPath = target ? relOf(target) : "";
      // 纯独立卡片没有配对画布：沿用原来那张卡自己记着的来源，不凭空改写来源。
      const sourceCanvas = canvasPath || (prevInfo ? prevInfo.sourceCanvas || "" : "");

      // —— 草稿落盘：不收口，免除三槽全满与占位拦截，允许留白逐步补写 ——
      if (status === "draft") {
        if (prevInfo && prevInfo.status !== "draft") {
          return fail(`这张卡已经是正式收口版（${prevInfo.version}）：不能降级成草稿，要改请走正式修订。`);
        }
        // 第一次建草稿只落在已经存在的目录里：没有画布就无从起草，绝不凭空造目录。
        if (!cardExisted) {
          const dirAbs = path.dirname(cardTarget);
          const dirStat = await statSafe(dirAbs);
          if (!dirStat || !dirStat.isDirectory()) {
            return fail(`落点目录还不存在：${relOf(dirAbs) || dirAbs}。先建好主题匣再起草。`);
          }
          if (!rawCardPath && !(await statSafe(target))) {
            return fail(`没有这张画布：${canvasPath}。先在稿桌上开一张，再来起草。`);
          }
        }
        const draftTitle = title || path.basename(cardTarget).replace(/\.card\.md$/i, "");
        const draftMarkdown = buildKnowledgeCardMarkdown({
          title: draftTitle,
          sourceCanvas,
          // 草稿不算归档：归档时间留空，等真正收口时再写。
          archivedAt: "",
          version: "v1.0",
          whatSolved,
          understanding,
          howTo,
          boundary,
          status: "draft",
        });
        await writeFileAtomic(cardTarget, draftMarkdown);
        const draftCardPath = relOf(cardTarget);
        await appendLog({
          kind: "knowledge_card_draft",
          canvasPath,
          cardPath: draftCardPath,
          actor: "human",
          tool: "app_save_knowledge_card",
          status: "draft",
        });
        return {
          content: [textBlock(`草稿已落盘 ${draftCardPath}（未封存：三栏可以先留白）`)],
          structuredContent: {
            cardPath: draftCardPath,
            status: "draft",
            sealed: false,
            verifiedAt: "",
            canvasPath,
            pairedCanvasPath: canvasPath,
            version: "v1.0",
            previousVersion: "",
            archivedVersionPath: "",
            versions: ["v1.0"],
          },
        };
      }

      // 拦截 1：标题与三栏逐栏过空白和占位检测，命中就点名是哪一栏。
      const fieldChecks = [
        ["「知识卡标题」", title],
        ["「解决什么」", whatSolved],
        ["「怎么做」", howTo],
        ["「适用边界」", boundary],
      ];
      for (const [label, value] of fieldChecks) {
        const message = closeoutFieldFail(label, value);
        if (message) return fail(message);
      }

      // 拦截 2：有配对画布时，必须有真实写下的卡片与人类编辑轨迹，绝不轻信可伪造的来源字段。
      if (target) {
        const canvasData = await readCanvas(target);
        if (!hasEffectiveNode(canvasData.canvas)) {
          return fail("收口前得先亲手在画布上推进一步：画布上还没有一张真正写下的卡片（空白模板不算）。");
        }
        if (!(await hasVerifiedHumanEdit(target))) {
          return fail("收口前得先亲手在画布上推进一步：当前画布还没有经过真实的人类编辑轨迹（不能只靠空白模板或 AI 写入直接收口）。");
        }
      }

      const thisRoundLayer = String((args && args.thisRoundLayer) || "").trim();
      const beforeDoing = String((args && args.beforeDoing) || "").trim();
      const correctedBy = String((args && args.correctedBy) || "").trim();
      const currentDoing = String((args && args.currentDoing) || "").trim();
      // 草稿第一次正式收口：按首次收口走，写干净的 v1.0，不要求「这圈加了哪一层」，也不把草稿当版本归档。
      const wasDraft = Boolean(prevInfo && prevInfo.status === "draft");
      const isRevision = (Boolean(rawCardPath) || cardExisted) && !wasDraft;
      let prevVersion = "";
      let nextVersion = "v1.0";
      let archivedVersionPath = "";
      let revisions = [];

      // 拦截 3 与版本链：修订先归档旧版，再以递增版本号续写；首次收口只写干净的 v1.0。
      if (isRevision) {
        prevVersion = parseCardVersion(prevInfo.version).label;
        if (closeoutFieldFail("「这圈加了哪一层」", thisRoundLayer)) {
          return fail("再次修订知识卡时，必须写清「这圈加了哪一层」，不能空白或敷衍。");
        }
        archivedVersionPath = relOf(await archiveCardVersion(cardTarget, prevVersion));
        nextVersion = nextMinorVersion(prevVersion);
        revisions = Array.isArray(prevInfo.revisions) ? prevInfo.revisions.slice() : [];
        if (!revisions.length) {
          // 旧卡没有表格（初版）时先把 v1.0 补在表首行，再追加这一版。
          revisions.push({
            version: prevVersion,
            at: prevInfo.archivedAt || "",
            thisRoundLayer: "首次收口定稿",
            beforeDoing: "",
            correctedBy: "",
            currentDoing: "",
            note: "初版",
          });
        }
        revisions.push({
          version: nextVersion,
          at: archivedAt,
          thisRoundLayer,
          beforeDoing,
          correctedBy,
          currentDoing,
          note: "修订",
        });
      }

      const markdown = buildKnowledgeCardMarkdown({
        title,
        sourceCanvas,
        archivedAt,
        version: nextVersion,
        whatSolved,
        understanding,
        howTo,
        boundary,
        revisions,
      });
      await writeFileAtomic(cardTarget, markdown);
      const cardPath = relOf(cardTarget);

      if (target) {
        const data = await readCanvas(target);
        const cleanMeta = reconcileMeta(data.canvas, {
          ...data.meta,
          verifiedAt: archivedAt,
          knowledgeCardPath: cardPath,
        });
        await writeFileAtomic(`${target}.meta.json`, `${JSON.stringify(cleanMeta, null, 2)}\n`);
        await appendGrowthLog(target, {
          action: "人类·app_save_knowledge_card 手写收口",
          changedNodes: 0,
          at: archivedAt,
          note: `知识卡 ${cardPath}（${nextVersion}）`,
        });
      }

      const listed = await listCardVersions(cardTarget);
      const versions = sortVersions([...listed.versions, nextVersion]);
      await appendLog({
        kind: "knowledge_card",
        canvasPath,
        cardPath,
        actor: "human",
        tool: "app_save_knowledge_card",
        version: nextVersion,
        previousVersion: prevVersion,
      });

      return {
        content: [textBlock(`已归档知识卡 ${cardPath}（${nextVersion}）${archivedVersionPath ? `；上一版已只读归档至 ${archivedVersionPath}` : ""}`)],
        structuredContent: {
          cardPath,
          status: "sealed",
          sealed: true,
          verifiedAt: archivedAt,
          canvasPath,
          pairedCanvasPath: canvasPath,
          version: nextVersion,
          previousVersion: prevVersion,
          archivedVersionPath,
          versions,
        },
      };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_rollback_knowledge_card",
  {
    title: "回退知识卡版本",
    description: [
      "把主 .card.md 非破坏性恢复到 .card.versions/ 里的某个历史版本：先把当前主卡按现版本只读归档，再用下一个递增版本号写回目标版内容，并在 YAML 头写明 rolledBackFrom。",
      "全部历史快照只增不删；目标版本文件不存在时明确拒绝，绝不跨目录读取。",
    ].join(""),
    inputSchema: {
      cardPath: z.string().optional().describe("要回退的 .card.md 路径，省略时由 canvasPath 推导"),
      canvasPath: z.string().optional().describe("配对画布路径，省略则用默认画布"),
      targetVersion: z.string().describe("目标历史版本号，如 v1.0"),
      reason: z.string().optional().describe("回退缘由，写进迭代记录的备注"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_rollback_knowledge_card");
      const rawTargetVersion = String((args && args.targetVersion) || "").trim();
      if (!/^v\d+\.\d+$/.test(rawTargetVersion)) {
        return fail(`目标版本号不合法：${rawTargetVersion || "空"}。只收 v1.0 这种格式。`);
      }
      const targetVersion = parseCardVersion(rawTargetVersion).label;
      const rawCardPath = String((args && args.cardPath) || "").trim();
      let target = null;
      let cardTarget = null;
      if (rawCardPath) {
        cardTarget = await resolveVaultPathReal(rawCardPath);
        if (!/\.card\.md$/i.test(cardTarget)) {
          return fail(`这里只回退 .card.md 知识卡：${rawCardPath}`);
        }
        await resolveInsideVaultRealPath(cardTarget);
        const paired = cardTarget.replace(/\.card\.md$/i, ".canvas");
        if (await statSafe(paired)) {
          await resolveInsideVaultRealPath(paired);
          target = paired;
        }
      } else {
        target = await resolveCanvasPathReal(args && args.canvasPath);
        cardTarget = knowledgeCardPathOf(target);
        await resolveInsideVaultRealPath(cardTarget);
      }
      const lockTarget = target || cardTarget;
      return await withFileLock(lockTarget, async () => {
      if (!(await statSafe(cardTarget))) {
        return fail(`没有这张知识卡：${relOf(cardTarget)}`);
      }
      const currentInfo = await readCardInfo(cardTarget);
      const currentVersion = parseCardVersion(currentInfo.version).label;
      const stem = path.basename(cardTarget).replace(/\.card\.md$/i, "");
      const snapshotAbs = path.join(path.dirname(cardTarget), CARD_VERSIONS_DIR, `${stem}-${targetVersion}.md`);
      await resolveInsideVaultRealPath(snapshotAbs);
      if (!(await statSafe(snapshotAbs))) {
        return fail(`没有找到 ${targetVersion} 的历史快照：${relOf(snapshotAbs)}`);
      }
      const snapshotInfo = await readCardInfo(snapshotAbs);
      const archivedVersionPath = relOf(await archiveCardVersion(cardTarget, currentVersion));
      const nextVersion = nextMinorVersion(currentVersion);
      const archivedAt = new Date().toISOString();
      const reason = String((args && args.reason) || "").trim();
      const revisions = Array.isArray(currentInfo.revisions) ? currentInfo.revisions.slice() : [];
      if (!revisions.length) {
        revisions.push({
          version: currentVersion,
          at: currentInfo.archivedAt || "",
          thisRoundLayer: "首次收口定稿",
          beforeDoing: "",
          correctedBy: "",
          currentDoing: "",
          note: "初版",
        });
      }
      revisions.push({
        version: nextVersion,
        at: archivedAt,
        thisRoundLayer: `回退至 ${targetVersion}`,
        beforeDoing: "",
        correctedBy: "",
        currentDoing: "",
        note: reason || `从 ${currentVersion} 非破坏性回退到 ${targetVersion}`,
      });
      const understanding = snapshotInfo.understanding || currentInfo.understanding || "";
      const markdown = buildKnowledgeCardMarkdown({
        title: snapshotInfo.title || currentInfo.title,
        sourceCanvas: target ? relOf(target) : currentInfo.sourceCanvas,
        archivedAt,
        version: nextVersion,
        rolledBackFrom: targetVersion,
        whatSolved: snapshotInfo.whatSolved,
        understanding,
        howTo: snapshotInfo.howTo,
        boundary: snapshotInfo.boundary,
        revisions,
      });
      await writeFileAtomic(cardTarget, markdown);

      if (target) {
        const data = await readCanvas(target);
        const cleanMeta = reconcileMeta(data.canvas, {
          ...data.meta,
          verifiedAt: archivedAt,
          knowledgeCardPath: relOf(cardTarget),
        });
        await writeFileAtomic(`${target}.meta.json`, `${JSON.stringify(cleanMeta, null, 2)}\n`);
        await appendGrowthLog(target, {
          action: "人类·app_rollback_knowledge_card 版本回退",
          changedNodes: 0,
          at: archivedAt,
          note: `知识卡 ${relOf(cardTarget)} → ${targetVersion}`,
        });
      }

      const listed = await listCardVersions(cardTarget);
      const versions = sortVersions([...listed.versions, nextVersion]);
      await appendLog({
        kind: "rollback_knowledge_card",
        canvasPath: target ? relOf(target) : "",
        cardPath: relOf(cardTarget),
        actor: "human",
        tool: "app_rollback_knowledge_card",
        from: currentVersion,
        to: targetVersion,
        version: nextVersion,
      });

      return {
        content: [textBlock(`已回退知识卡 ${relOf(cardTarget)}：主卡现为 ${nextVersion}，三栏恢复自 ${targetVersion}；当前版 ${currentVersion} 已只读归档至 ${archivedVersionPath}`)],
        structuredContent: {
          cardPath: relOf(cardTarget),
          version: nextVersion,
          rolledBackFrom: targetVersion,
          previousVersion: currentVersion,
          archivedVersionPath,
          versions,
        },
      };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

// —— 编排层新接口：只读状态摘要 + 原子批处理 ——

/** 拼出 canvas_state 的返回体：只读，不写盘、不写日志。 */
function buildCanvasState(canvasPath, data) {
  const meta = data.meta;
  const nodes = data.canvas.nodes || [];
  const metaOf = (id) => (meta.nodesMeta[id] && typeof meta.nodesMeta[id] === "object" ? meta.nodesMeta[id] : {});
  // 唯一规范名 problem；anchors 只是旧调用兼容别名，与 problems 同源同值。
  const problems = nodes.filter((n) => metaOf(n.id).role === "problem").map((n) => n.id);
  const anchors = [...problems];
  const frontier = nodes
    .filter((n) => metaOf(n.id).frontierStatus === "frontier")
    .map((n) => ({ id: n.id, question: firstLineOf(n), recommended: metaOf(n.id).recommended === true }));
  const blockedCount = nodes.filter((n) => metaOf(n.id).frontierStatus === "blocked").length;
  // 旧「主干 spine」已并入 claim：claims 是规范字段，spine 只留兼容别名。
  const claims = nodes.filter((n) => metaOf(n.id).role === "claim").map((n) => n.id);
  const spine = [...claims];
  const drawers = nodes
    .filter((n) => n.type === "group" && metaOf(n.id).archiveTier === "half")
    .map((g) => ({
      id: g.id,
      label: String(g.label || ""),
      count: nodes.filter((n) => n.id !== g.id && metaOf(n.id).foldedGroupId === g.id).length,
    }));
  const detectiveAlerts = normalizeDetectiveAlerts(analyzeCanvas(data.canvas, {}, meta).snapshot.alerts);
  const budgetAlerts = softBudgetAlertsForCanvas(data.canvas, meta);
  const alerts = mergeAlerts(detectiveAlerts, budgetAlerts);
  const nodeStates = nodes.map((node) => {
    const entry = metaOf(node.id);
    const item = {
      id: node.id,
      title: (typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : firstLineOf(node)) || String(node.label || node.id),
      x: node.x,
      y: node.y,
      w: node.width,
      h: node.height,
      role: entry.container === "folder" ? "folder" : (entry.role || (node.type === "group" ? "frame" : "claim")),
      locked: entry.locked === true,
    };
    if (typeof entry.stackId === "string" && entry.stackId) item.folderId = entry.stackId;
    if (typeof node.color === "string" && node.color.trim()) item.color = node.color;
    return item;
  });
  const state = {
    canvasPath,
    mtimeMs: data.mtimeMs,
    permissionMode: meta.permissionMode,
    problems,
    anchors,
    frontier,
    blockedCount,
    claims,
    spine,
    drawers,
    pendingProposals: meta.proposals.length,
    pendingOps: Array.isArray(meta.pendingOps) ? meta.pendingOps.length : 0,
    viewport: normalizeViewport(meta.viewport),
    selection: normalizeSelection(meta.selection) || [],
    nodes: nodeStates,
    budget: softBudgetInfo(),
    alerts,
  };
  // extensions 只在非空时携带，空对象不占位。
  if (meta.extensions && typeof meta.extensions === "object" && !Array.isArray(meta.extensions)
    && Object.keys(meta.extensions).length) {
    state.extensions = meta.extensions;
  }
  return state;
}

server.registerTool(
  "canvas_state",
  {
    title: "读画布状态摘要",
    description: [
      "只读返回一张画布的编排状态：问题卡（唯一规范名 problem，旧字段 anchors 为同源兼容别名）、当前待定前沿卡、受阻数、判断卡（claim，旧字段 spine 为同源兼容别名）、折叠分组、待审提案数、待确认操作数、预算与侦探告警。",
      "同时返回实时视图字段：viewport（{ zoom, x, y, w, h }，无记录时为 null）、selection（当前选中节点 ID 数组，缺省 []）、nodes（每项 { id, title, x, y, w, h, role, locked }，属于文件夹时带 folderId，非空时带 color）、extensions（仅 meta.extensions 非空时携带）。",
      "预算已改为软告警：单轮建议最多 24 张新卡、结论卡 12 张、单卡正文 800 字，超出只写进 alerts 数组（含侦探告警与软预算告警，每项都有 code / severity / message），照常落盘不阻断；蓝图 20000 字符安全上限仍硬拒。",
      "手绘标注（annotations）的唯一规范存储是 .canvas.meta.json 的 annotations 数组，.canvas 不写私有键；当前没有并行的 DSL 标注源，旧文件里的笔画读入时统一归并到这里。本工具不写盘、不写日志。",
    ].join(""),
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      const state = buildCanvasState(relOf(target), data);
      const lines = [
        `画布 ${state.canvasPath}｜权限 ${state.permissionMode}｜问题卡 ${state.problems.length} 张｜待定前沿 ${state.frontier.length} 张｜受阻 ${state.blockedCount} 张`,
        `判断卡 ${state.claims.length} 张｜折叠分组 ${state.drawers.length} 个｜待审提案 ${state.pendingProposals} 条｜待确认操作 ${state.pendingOps} 条`,
        `视图：缩放 ${state.viewport ? state.viewport.zoom : "-"} · 平移 (${state.viewport ? state.viewport.x : 0}, ${state.viewport ? state.viewport.y : 0}) · 视口 ${state.viewport ? `${state.viewport.w}×${state.viewport.h}` : "-"} · 选中 ${state.selection.length} 张`,
        `预算（软建议，不阻断）：单轮 ≤${state.budget.maxCards} 张卡 · ≤${state.budget.maxConclusions} 张结论 · 单卡 ≤${state.budget.maxCharsPerCard} 字`,
        state.alerts.length ? `告警：${state.alerts.map((a) => `${a.code}（${a.message}）`).join("；")}` : "告警：未触发",
      ];
      return { content: [textBlock(lines.join("\n"))], structuredContent: state };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

/** 蓝图判定：无框媒体形态（display: frameless-media，兼容旧 role）且正文带矢量图 <svg，与前端同一口径。 */
function isBlueprintPayload(op, meta) {
  const text = String(op && op.text != null ? op.text : "");
  if (!/<svg[\s>]/i.test(text)) return false;
  if (String((op && op.display) || "").trim() === "frameless-media") return true;
  const targetId = op && (op.nodeId || op.id);
  const entry = targetId && meta && meta.nodesMeta && typeof meta.nodesMeta[targetId] === "object"
    ? meta.nodesMeta[targetId]
    : null;
  if (entry && entry.display === "frameless-media") return true;
  if (op && op.role != null && String(op.role).trim()) {
    return migrateRole(op.role).display === "frameless-media";
  }
  return migrateRole(entry && entry.role).display === "frameless-media";
}

/** 软预算检查：只产告警，不 throw、不阻断落盘；蓝图单卡由安全上限单独硬拒。 */
function checkSoftBudget(ops, { meta = null } = {}) {
  const alerts = [];
  let cards = 0;
  let conclusions = 0;
  let longest = 0;
  let longestNote = "";
  (Array.isArray(ops) ? ops : []).forEach((op, index) => {
    const kind = String(op && op.op ? op.op : "");
    if (kind === "addCard" || kind === "addConclusion") {
      cards += 1;
      const rawRole = typeof op.role === "string" ? op.role.trim() : "";
      // 只有明确的结论（addConclusion 或旧调用名 role: spine）才计入结论上限；普通新增卡不误算。
      if (kind === "addConclusion" || rawRole === "spine") conclusions += 1;
    }
    if (kind === "addCard" || kind === "addConclusion" || kind === "updateCard" || kind === "proposeEdit") {
      const len = charLen(op.text);
      if (isBlueprintPayload(op, meta)) return;
      if (len > longest) {
        longest = len;
        longestNote = `第 ${index + 1} 个 ${kind}`;
      }
    }
  });
  if (cards > HARD_BUDGET.maxCards) {
    alerts.push({
      code: "budget_cards",
      severity: "warn",
      source: "budget",
      message: `本轮要新增 ${cards} 张卡，超过单轮软建议 ${HARD_BUDGET.maxCards} 张；已照常写入，拆成多轮更好读。`,
    });
  }
  if (conclusions > HARD_BUDGET.maxConclusions) {
    alerts.push({
      code: "budget_conclusions",
      severity: "warn",
      source: "budget",
      message: `本轮要落 ${conclusions} 张结论卡（addConclusion 或旧调用名 role: spine），超过单轮软建议 ${HARD_BUDGET.maxConclusions} 张；已照常写入。结论一次给太多，人会全部接受或全部拒绝，建议分批给。`,
    });
  }
  if (longest > HARD_BUDGET.maxCharsPerCard) {
    alerts.push({
      code: "budget_chars",
      severity: "warn",
      source: "budget",
      message: `${longestNote} 正文 ${longest} 字，超过单卡软建议 ${HARD_BUDGET.maxCharsPerCard} 字；已照常写入，建议拆成两张卡，或把细节另存成一张材料卡。`,
    });
  }
  return alerts;
}

/** 蓝图安全上限：豁免单卡 800 字软预算，但超过 20000 字符仍整批硬拒。 */
function assertBlueprintWithinLimit(ops, { meta = null } = {}) {
  let longestBlueprint = 0;
  let blueprintNote = "";
  (Array.isArray(ops) ? ops : []).forEach((op, index) => {
    const kind = String(op && op.op ? op.op : "");
    if (kind !== "addCard" && kind !== "addConclusion" && kind !== "updateCard" && kind !== "proposeEdit") return;
    if (!isBlueprintPayload(op, meta)) return;
    const len = charLen(op.text);
    if (len > longestBlueprint) {
      longestBlueprint = len;
      blueprintNote = `第 ${index + 1} 个 ${kind}`;
    }
  });
  if (longestBlueprint > BLUEPRINT_CHAR_LIMIT) {
    throw new Error(`${blueprintNote} 蓝图正文 ${longestBlueprint} 字符，超过 ${BLUEPRINT_CHAR_LIMIT} 字符安全上限，整批拒绝：一张都没写。请拆成多张蓝图，或精简矢量图。`);
  }
}

/** 整张画布层面的软预算检查：给 canvas_state 与 app_save_canvas 的 alerts 用，只提醒不阻断。 */
function softBudgetAlertsForCanvas(canvas, meta) {
  const alerts = [];
  const nodes = Array.isArray(canvas && canvas.nodes) ? canvas.nodes : [];
  const nodesMeta = meta && meta.nodesMeta && typeof meta.nodesMeta === "object" ? meta.nodesMeta : {};
  const entryOf = (id) => (nodesMeta[id] && typeof nodesMeta[id] === "object" ? nodesMeta[id] : {});
  const cards = nodes.filter((node) => node && node.type !== "group");
  if (cards.length > HARD_BUDGET.maxCards) {
    alerts.push({
      code: "budget_cards",
      severity: "warn",
      source: "budget",
      message: `画布现有 ${cards.length} 张卡，超过软建议上限 ${HARD_BUDGET.maxCards} 张（仅告警，不阻断写入）。`,
    });
  }
  const conclusions = cards.filter((node) => entryOf(node.id).role === "decision").length;
  if (conclusions > HARD_BUDGET.maxConclusions) {
    alerts.push({
      code: "budget_conclusions",
      severity: "warn",
      source: "budget",
      message: `画布现有 ${conclusions} 张结论卡（decision），超过软建议上限 ${HARD_BUDGET.maxConclusions} 张（仅告警，不阻断写入）。`,
    });
  }
  let worst = null;
  let worstLen = 0;
  for (const node of cards) {
    if (node.type !== "text") continue;
    const entry = entryOf(node.id);
    if (isBlueprintNodeState(node, entry)) continue;
    const len = charLen(node.text);
    if (len > worstLen) {
      worstLen = len;
      worst = node;
    }
  }
  if (worst && worstLen > HARD_BUDGET.maxCharsPerCard) {
    alerts.push({
      code: "budget_chars",
      severity: "warn",
      source: "budget",
      message: `「${firstLineOf(worst) || worst.id}」正文 ${worstLen} 字，超过单卡软建议 ${HARD_BUDGET.maxCharsPerCard} 字（仅告警，不阻断写入）。`,
    });
  }
  return alerts;
}

/** 已落盘节点是否蓝图：无框媒体形态且正文带 <svg>，与写路径同一口径。 */
function isBlueprintNodeState(node, entry) {
  const text = String(node && node.text != null ? node.text : "");
  if (!/<svg[\s>]/i.test(text)) return false;
  if (entry && entry.display === "frameless-media") return true;
  return migrateRole(entry && entry.role).display === "frameless-media";
}

/** 侦探告警统一成对象结构，与软预算告警同一形状；message 给只读文本的调用方。 */
function normalizeDetectiveAlerts(list) {
  return (Array.isArray(list) ? list : []).map((a) => ({
    code: String((a && a.code) || "detective"),
    severity: "warn",
    source: "detective",
    message: String((a && (a.detail || a.title)) || (a && a.code) || "侦探告警"),
    title: String((a && a.title) || (a && a.code) || "侦探告警"),
    detail: String((a && a.detail) || ""),
    nodeIds: Array.isArray(a && a.nodeIds) ? a.nodeIds : [],
  }));
}

/** 合并多组 alerts，按 code 去重，先出现的保留。 */
function mergeAlerts(...groups) {
  const seen = new Set();
  const out = [];
  for (const group of groups) {
    for (const alert of Array.isArray(group) ? group : []) {
      if (!alert || !alert.code || seen.has(alert.code)) continue;
      seen.add(alert.code);
      out.push(alert);
    }
  }
  return out;
}

function resolveGroupForFold(canvas, into) {
  const nodes = canvas.nodes || [];
  const key = typeof into === "string" ? into.trim() : "";
  if (!key) return null;
  const byId = nodes.find((n) => n.type === "group" && n.id === key);
  if (byId) return byId;
  const byLabel = nodes.find((n) => n.type === "group" && String(n.label || "").trim() === key);
  return byLabel || null;
}

/**
 * 分组框展开后的高度：按真正落在框内的子卡重算。
 * 折叠不动子卡坐标，所以框内没子卡时退回 420 这个干净高度，不做任何推断。
 */
function contentHeightOf(canvas, group) {
  const children = nodesInGroup(canvas, group.id);
  if (!children.length) return 420;
  let bottom = -Infinity;
  for (const child of children) bottom = Math.max(bottom, child.y + child.height);
  return Math.max(200, snap8(bottom - group.y + 20));
}

/** 把一批操作按类型数一遍，只用于成长日志与回复摘要。 */
function summarizeOps(ops) {
  const counts = new Map();
  for (const op of ops) {
    const kind = String(op && op.op ? op.op : "未知");
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  return [...counts.entries()].map(([kind, n]) => `${kind}×${n}`).join("、");
}

function emptyDiff() {
  return {
    addedNodes: [],
    updatedNodes: [],
    addedEdges: [],
    folded: [],
    unfolded: [],
    locked: [],
    unlocked: [],
    rejectedNodes: [],
    decided: "",
    unlockedFrontier: [],
    proposals: [],
    pendingOps: [],
    acceptedProposals: [],
    rejectedProposals: [],
    skipped: [],
    stacked: [],
    unstacked: [],
    stackedInto: [],
    removedFromStack: [],
    layouts: [],
    selfRevised: [],
    pushed: [],
    grownGroups: [],
  };
}

/**
 * 在一份内存画布上按顺序跑完所有操作。
 * 任何一条硬性拒绝都直接抛错，由调用方在写盘之前整体放弃，绝不写半批。
 */
function applyOps(canvas, meta, ops, actor, context = {}) {
  const diff = emptyDiff();
  const mode = normalizePermissionMode(meta.permissionMode);
  const robot = actor !== "human";
  const createdIds = new Set();
  const liveViewport = normalizeViewport(context && context.viewport);
  const viewportFor = (op) => normalizeViewport(op && op.viewport) || liveViewport || normalizeViewport(meta.viewport);
  const skip = (index, op, reason) => diff.skipped.push({ index: index + 1, op, reason });
  const sideFor = (op, sides) => (SIDES.includes(op.fromSide) ? op.fromSide : sides.fromSide);
  const targetSideFor = (op, sides) => (SIDES.includes(op.toSide) ? op.toSide : sides.toSide);
  // 机器人自己新建、未锁定、未经人类编辑过的草稿卡：需确认档下允许增量修订与移动。
  const robotDraftOf = (id) => {
    const entry = meta.nodesMeta[id] && typeof meta.nodesMeta[id] === "object" ? meta.nodesMeta[id] : {};
    const originKind = entry.origin && typeof entry.origin === "object" ? entry.origin.kind : "";
    return (originKind === "robot" || originKind === "ai") && entry.locked !== true && entry.humanEdited !== true;
  };
  // T10-3：写入 / 更新 / 展开卡片后的统一收尾——撞开下方节点并撑大父分组餐垫。
  const settle = (nodeId) => {
    const settled = settleCardLayout(canvas, meta, nodeId);
    for (const item of settled.pushed) diff.pushed.push(item);
    for (const item of settled.grownGroups) diff.grownGroups.push(item);
    return settled;
  };

  ops.forEach((rawOp, index) => {
    const op = rawOp && typeof rawOp === "object" ? rawOp : {};
    const kind = String(op.op || "");
    const at = `第 ${index + 1} 个操作`;

    switch (kind) {
      case "addCard":
      case "addConclusion": {
        const text = String(op.text ?? "").trim();
        if (!text) throw new Error(`${at}（${kind}）缺少 text`);
        if (op.id && getNode(canvas, String(op.id))) {
          throw new Error(`${at}（${kind}）给的 id 与现有节点重复：${op.id}`);
        }
        const width = Number(op.width) > 0 ? Number(op.width) : 360;
        // T10-3：按宽度与中英文字符折行估算安全卡高；宁可比给定值高，也不让正文被裁掉。
        const estimatedHeight = estimateCardHeight(text, width);
        const height = Number(op.height) > 0 ? Math.max(Number(op.height), estimatedHeight) : estimatedHeight;
        const nearId = typeof op.near === "string" ? op.near.trim() : "";
        if (nearId && !getNode(canvas, nearId)) {
          throw new Error(`ops[${index}].near：找不到节点 ${nearId}`);
        }
        let x;
        let y;
        if (typeof op.x === "number" && typeof op.y === "number") {
          x = snap8(op.x);
          y = snap8(op.y);
        } else if (nearId) {
          const slot = placeNearSlot(canvas, {
            nearId,
            placement: op.placement,
            width,
            height,
            viewport: viewportFor(op),
          });
          x = slot.x;
          y = slot.y;
        } else if (op.at === "viewport-center") {
          const slot = placeAtViewportCenter({ viewport: viewportFor(op), width, height });
          x = slot.x;
          y = slot.y;
        } else {
          const slot = placeRelativeSlot(canvas, {
            anchorId: typeof op.anchorId === "string" ? op.anchorId : "",
            direction: op.direction,
            width,
            height,
          });
          x = slot.x;
          y = slot.y;
        }
        const node = createTextNode({
          id: op.id ? String(op.id) : undefined,
          x, y, width, height, text, color: op.color,
        });
        canvas.nodes.push(node);
        // 写路径只落 5 个规范角色；旧调用名在这里迁移，无框形态收进 display。
        const migrated = migrateRole(op.role);
        const entry = {
          role: migrated.container === "folder" ? "claim" : (migrated.role || "claim"),
          archiveTier: ARCHIVE_TIERS.includes(op.archiveTier) ? op.archiveTier : "open",
          origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
        };
        if (migrated.display) entry.display = migrated.display;
        if (typeof op.title === "string") {
          const title = Array.from(op.title.replace(/\s+/g, " ").trim()).slice(0, 120).join("");
          if (title) entry.title = title;
        }
        if (actor === "human") entry.humanEdited = true;
        if (FRONTIER_STATUSES.includes(op.frontierStatus)) entry.frontierStatus = op.frontierStatus;
        if (typeof op.frontierId === "string" && op.frontierId) entry.frontierId = op.frontierId;
        if (Array.isArray(op.dependsOn)) {
          entry.dependsOn = op.dependsOn.filter((id) => typeof id === "string" && id);
        }
        if (typeof op.recommended === "boolean") entry.recommended = op.recommended;
        if (typeof op.cost === "string" && op.cost.trim()) entry.cost = op.cost.replace(/\s+/g, " ").trim().slice(0, 120);
        if (typeof op.locked === "boolean") entry.locked = op.locked;
        if (typeof op.muted === "boolean") entry.muted = op.muted;
        meta.nodesMeta[node.id] = entry;
        createdIds.add(node.id);
        diff.addedNodes.push(node.id);
        settle(node.id);
        return;
      }

      case "addGroup": {
        if (op.id && getNode(canvas, String(op.id))) {
          throw new Error(`${at}（addGroup）给的 id 与现有节点重复：${op.id}`);
        }
        const width = Number(op.width) > 0 ? Number(op.width) : 520;
        const height = Number(op.height) > 0 ? Number(op.height) : 420;
        let x;
        let y;
        if (typeof op.x === "number" && typeof op.y === "number") {
          x = snap8(op.x);
          y = snap8(op.y);
        } else {
          const slot = placeRelativeSlot(canvas, {
            anchorId: typeof op.anchorId === "string" ? op.anchorId : "",
            direction: op.direction || "drawer",
            width,
            height,
          });
          x = slot.x;
          y = slot.y;
        }
        const group = createGroupNode({
          id: op.id ? String(op.id) : undefined,
          x, y, width, height,
          label: String(op.label || "新分组"),
          color: op.color,
        });
        canvas.nodes.push(group);
        meta.nodesMeta[group.id] = {
          archiveTier: ARCHIVE_TIERS.includes(op.archiveTier) ? op.archiveTier : "open",
          origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
        };
        if (actor === "human") meta.nodesMeta[group.id].humanEdited = true;
        createdIds.add(group.id);
        diff.addedNodes.push(group.id);
        return;
      }

      case "addMedia": {
        if (op.id && getNode(canvas, String(op.id))) {
          throw new Error(`${at}（addMedia）给的 id 与现有节点重复：${op.id}`);
        }
        const nearId = typeof op.near === "string" ? op.near.trim() : "";
        if (nearId && !getNode(canvas, nearId)) {
          throw new Error(`ops[${index}].near：找不到节点 ${nearId}`);
        }
        const isPlaceholder = op.placeholder === true;
        let file = "";
        let mediaWidth = 0;
        let mediaHeight = 0;
        let width;
        let height;
        if (isPlaceholder) {
          width = Number(op.width) > 0 ? Math.round(Number(op.width)) : MEDIA_PLACEHOLDER_BOX.width;
          height = Number(op.height) > 0 ? Math.round(Number(op.height)) : MEDIA_PLACEHOLDER_BOX.height;
        } else {
          const mediaInfo = context && context.media instanceof Map ? context.media.get(index) : null;
          if (!mediaInfo) {
            throw new Error(`ops[${index}].file：addMedia 真图文件未解析，请通过 apply_layout_ops 提交`);
          }
          file = mediaInfo.file;
          mediaWidth = mediaInfo.naturalWidth;
          mediaHeight = mediaInfo.naturalHeight;
          width = mediaInfo.width;
          height = mediaInfo.height;
        }
        let x;
        let y;
        if (typeof op.x === "number" && typeof op.y === "number") {
          x = snap8(op.x);
          y = snap8(op.y);
        } else if (nearId) {
          const slot = placeNearSlot(canvas, {
            nearId,
            placement: op.placement,
            width,
            height,
            viewport: viewportFor(op),
          });
          x = slot.x;
          y = slot.y;
        } else if (op.at === "viewport-center") {
          const slot = placeAtViewportCenter({ viewport: viewportFor(op), width, height });
          x = slot.x;
          y = slot.y;
        } else {
          const slot = placeRelativeSlot(canvas, {
            anchorId: typeof op.anchorId === "string" ? op.anchorId : "",
            direction: op.direction,
            width,
            height,
          });
          x = slot.x;
          y = slot.y;
        }
        // 标准 JSON Canvas 1.0 file 节点：.canvas 只写官方键，占位标记与三字段全部落在侧车。
        const node = createFileNode({
          id: op.id ? String(op.id) : undefined,
          x, y, width, height, file, color: op.color,
        });
        canvas.nodes.push(node);
        const migrated = op.role ? migrateRole(op.role) : { role: "material", display: "" };
        const entry = {
          // 媒体与占位卡默认归「材料」，显式给 role 时按白名单迁移，分组容器标记不落在媒体卡上。
          role: migrated.container === "folder" ? "material" : (migrated.role || "material"),
          archiveTier: ARCHIVE_TIERS.includes(op.archiveTier) ? op.archiveTier : "open",
          origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
        };
        if (migrated.display) entry.display = migrated.display;
        if (typeof op.title === "string") {
          const title = Array.from(op.title.replace(/\s+/g, " ").trim()).slice(0, 120).join("");
          if (title) entry.title = title;
        }
        if (typeof op.caption === "string") {
          const caption = Array.from(op.caption.replace(/\s+/g, " ").trim()).slice(0, 200).join("");
          if (caption) entry.caption = caption;
        }
        if (actor === "human") entry.humanEdited = true;
        if (typeof op.locked === "boolean") entry.locked = op.locked;
        if (typeof op.muted === "boolean") entry.muted = op.muted;
        if (isPlaceholder) {
          const fields = normalizePlaceholderFields({ shoot: op.shoot, circle: op.circle, cut: op.cut });
          if (!fields) {
            throw new Error(`${at}（addMedia）占位卡必须完整填写「拍什么」「圈哪」「省掉哪句废话」三行字段`);
          }
          entry.placeholder = true;
          entry.placeholderFields = fields;
        } else {
          entry.mediaWidth = mediaWidth;
          entry.mediaHeight = mediaHeight;
        }
        meta.nodesMeta[node.id] = entry;
        createdIds.add(node.id);
        diff.addedNodes.push(node.id);
        return;
      }

      case "connect": {
        const from = getNode(canvas, String(op.fromNode || ""));
        const to = getNode(canvas, String(op.toNode || ""));
        if (!from || !to) {
          throw new Error(`${at}（connect）端点不存在：${op.fromNode || "空"} → ${op.toNode || "空"}`);
        }
        const semantic = EDGE_SEMANTICS.includes(op.semantic) ? op.semantic : "pending";
        const strength = EDGE_STRENGTHS.includes(op.strength) ? op.strength : SEMANTIC_STRENGTH[semantic];
        if (op.id && (canvas.edges || []).some((e) => e.id === String(op.id))) {
          throw new Error(`${at}（connect）给的 id 与现有连线重复：${op.id}`);
        }
        const sides = autoSides(from, to);
        const edge = createEdge({
          id: op.id ? String(op.id) : undefined,
          fromNode: from.id,
          toNode: to.id,
          fromSide: sideFor(op, sides),
          toSide: targetSideFor(op, sides),
          fromEnd: op.fromEnd,
          toEnd: op.toEnd || "arrow",
          color: op.color,
          label: typeof op.label === "string" && op.label ? op.label : SEMANTIC_LABELS[semantic],
        });
        if (!edge) throw new Error(`${at}（connect）连线结构不合法`);
        canvas.edges.push(edge);
        meta.edgesMeta[edge.id] = {
          route: ROUTES.includes(op.route) ? op.route : (strength === "solid" ? "ortho" : "curve"),
          semantic,
          strength,
        };
        diff.addedEdges.push(edge.id);
        return;
      }

      case "fold": {
        const ids = (Array.isArray(op.nodeIds) ? op.nodeIds : []).filter((id) => typeof id === "string" && id);
        if (!ids.length) throw new Error(`${at}（fold）缺少 nodeIds`);
        const group = resolveGroupForFold(canvas, op.into);
        if (!group) {
          throw new Error(`${at}（fold）找不到折叠容器：${op.into || "未指定"}。先用 addGroup 建分组，再用 into 指向它的 id 或标题。`);
        }
        for (const id of ids) {
          const node = getNode(canvas, id);
          if (!node) throw new Error(`${at}（fold）找不到节点：${id}`);
          if (id === group.id) throw new Error(`${at}（fold）不能把分组折进它自己：${id}`);
          assertUnlocked(meta, id);
          meta.nodesMeta[id] = {
            ...(meta.nodesMeta[id] || {}),
            foldedGroupId: group.id,
            archiveTier: "half",
          };
          diff.folded.push(id);
        }
        // 折叠分组高度收成 56，节点 id 与坐标一概不动：折的是视野，不是内容。
        group.height = FOLDED_DRAWER_HEIGHT;
        meta.nodesMeta[group.id] = { ...(meta.nodesMeta[group.id] || {}), archiveTier: "half" };
        return;
      }

      case "unfold": {
        const ids = (Array.isArray(op.nodeIds) ? op.nodeIds : []).filter((id) => typeof id === "string" && id);
        if (!ids.length) throw new Error(`${at}（unfold）缺少 nodeIds`);
        const touchedGroups = new Set();
        const unfoldedByGroup = new Map();
        for (const id of ids) {
          const node = getNode(canvas, id);
          if (!node) throw new Error(`${at}（unfold）找不到节点：${id}`);
          assertUnlocked(meta, id);
          const entry = { ...(meta.nodesMeta[id] || {}) };
          if (entry.foldedGroupId) {
            touchedGroups.add(entry.foldedGroupId);
            if (!unfoldedByGroup.has(entry.foldedGroupId)) unfoldedByGroup.set(entry.foldedGroupId, []);
            unfoldedByGroup.get(entry.foldedGroupId).push(id);
          }
          delete entry.foldedGroupId;
          entry.archiveTier = "open";
          meta.nodesMeta[id] = entry;
          // T10-3：展开时按当前宽度重新估算安全卡高，并把相压邻居推开。
          if (node.type === "text") {
            const safeHeight = estimateCardHeight(String(node.text ?? ""), node.width);
            if (safeHeight > Number(node.height || 0)) node.height = safeHeight;
          }
          settle(id);
          diff.unfolded.push(id);
        }
        for (const gid of touchedGroups) {
          const group = getNode(canvas, gid);
          if (!group || group.type !== "group") continue;
          const stillFolded = (canvas.nodes || []).some(
            (n) => n.id !== gid && (meta.nodesMeta[n.id] || {}).foldedGroupId === gid,
          );
          if (stillFolded) continue;
          // T10-3：展开后先按组内卡（含刚展开的成员）重算高度与宽度，不能让 56 高的折叠条把组困住。
          const memberIds = new Set(nodesInGroup(canvas, group).map((n) => n.id));
          for (const mid of unfoldedByGroup.get(gid) || []) memberIds.add(mid);
          let bottom = -Infinity;
          let right = -Infinity;
          for (const mid of memberIds) {
            const member = getNode(canvas, mid);
            if (!member) continue;
            bottom = Math.max(bottom, member.y + member.height);
            right = Math.max(right, member.x + member.width);
          }
          if (Number.isFinite(bottom)) {
            group.height = Math.max(200, snap8(bottom - group.y + 20));
            group.width = Math.max(Number(group.width) || 0, snap8(right - group.x + 20));
          } else {
            group.height = contentHeightOf(canvas, group);
          }
          meta.nodesMeta[gid] = { ...(meta.nodesMeta[gid] || {}), archiveTier: "open" };
        }
        return;
      }

      case "lock":
      case "unlock": {
        const id = String(op.nodeId || "");
        if (!getNode(canvas, id)) throw new Error(`${at}（${kind}）找不到节点：${id || "空"}`);
        if (robot) {
          if (kind === "unlock") {
            throw new Error(`${at}（unlock）解锁只能由人发起，机器人不得解锁任何节点。`);
          }
          if (!createdIds.has(id)) {
            throw new Error(`${at}（lock）机器人只能锁定本轮自己新建的节点，人类已有节点不得锁定。`);
          }
        }
        meta.nodesMeta[id] = { ...(meta.nodesMeta[id] || {}), locked: kind === "lock" };
        (kind === "lock" ? diff.locked : diff.unlocked).push(id);
        return;
      }

      case "setPermission": {
        if (!PERMISSION_MODES.includes(op.mode)) {
          throw new Error(`${at}（setPermission）mode 不合法：${op.mode}，只能是 ${PERMISSION_MODES.join(" / ")}`);
        }
        if (robot) {
          throw new Error(`${at}（setPermission）权限档只能由人在顶栏切换，机器人不得改动。`);
        }
        meta.permissionMode = op.mode;
        diff.permissionMode = op.mode;
        return;
      }

      case "decideFrontier": {
        if (robot) {
          throw new Error(`${at}（decideFrontier）拍板只能由人发起，机器人不得代替本人决定前沿。`);
        }
        const id = String(op.nodeId || "");
        const node = getNode(canvas, id);
        if (!node) throw new Error(`${at}（decideFrontier）找不到节点：${id || "空"}`);
        if ((meta.nodesMeta[id] || {}).locked === true) {
          throw new Error(`${at}（decideFrontier）节点 ${id} 已经锁定，不能再拍板。`);
        }
        const entry = {
          ...(meta.nodesMeta[id] || {}),
          frontierStatus: "locked",
          locked: true,
        };
        if (typeof op.frontierId === "string" && op.frontierId) entry.frontierId = op.frontierId;
        meta.nodesMeta[id] = entry;
        diff.locked.push(id);
        diff.decided = id;
        // 拍板后，前置全部已定的受阻卡自动升为当前前沿。
        for (const other of canvas.nodes || []) {
          if (other.id === id) continue;
          const otherMeta = meta.nodesMeta[other.id];
          if (!otherMeta || otherMeta.frontierStatus !== "blocked") continue;
          const deps = Array.isArray(otherMeta.dependsOn) ? otherMeta.dependsOn : [];
          // 没有前置的「受阻」卡数据本身矛盾，不去猜它该不该放开。
          const ready = deps.length > 0 && deps.every((dep) => (meta.nodesMeta[dep] || {}).frontierStatus === "locked");
          if (!ready) continue;
          otherMeta.frontierStatus = "frontier";
          diff.unlockedFrontier.push(other.id);
        }
        return;
      }

      case "rejectBranch": {
        if (robot) {
          throw new Error(`${at}（rejectBranch）否掉分支只能由人发起，机器人不得代替本人废弃前沿。`);
        }
        const id = String(op.nodeId || "");
        if (!getNode(canvas, id)) throw new Error(`${at}（rejectBranch）找不到节点：${id || "空"}`);
        assertUnlocked(meta, id);
        const entry = { ...(meta.nodesMeta[id] || {}), frontierStatus: "rejected" };
        if (op.into) {
          const group = resolveGroupForFold(canvas, op.into);
          if (!group) throw new Error(`${at}（rejectBranch）找不到废案分组：${op.into}`);
          entry.foldedGroupId = group.id;
          entry.archiveTier = "half";
          group.height = FOLDED_DRAWER_HEIGHT;
          meta.nodesMeta[group.id] = { ...(meta.nodesMeta[group.id] || {}), archiveTier: "half" };
          diff.folded.push(id);
        }
        meta.nodesMeta[id] = entry;
        diff.rejectedNodes.push(id);
        return;
      }

      case "proposeEdit": {
        const id = String(op.nodeId || "");
        const node = getNode(canvas, id);
        if (!node) throw new Error(`${at}（proposeEdit）找不到节点：${id || "空"}`);
        assertUnlocked(meta, id);
        const after = String(op.text ?? "").trim();
        if (!after) throw new Error(`${at}（proposeEdit）缺少 text`);
        meta.proposals.push({
          id: newId(),
          targetNodeId: id,
          kind: typeof op.kind === "string" && op.kind ? op.kind : "rewrite",
          summary: String(op.summary || `改写「${firstLineOf(node)}」`),
          beforeText: String(node.text ?? node.label ?? ""),
          afterText: after,
          createdAt: new Date().toISOString(),
          origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
        });
        diff.proposals.push(meta.proposals[meta.proposals.length - 1].id);
        return;
      }

      case "updateCard": {
        const id = String(op.nodeId || "");
        const node = getNode(canvas, id);
        if (!node) throw new Error(`${at}（updateCard）找不到节点：${id || "空"}`);
        assertUnlocked(meta, id);
        if (robot && (meta.nodesMeta[id] || {}).role === "problem") {
          throw new Error(`${at}（updateCard）问题卡（role: problem）受保护，机器人不得改写。`);
        }
        const text = String(op.text ?? "").trim();
        if (!text) throw new Error(`${at}（updateCard）缺少 text`);
        // 旧版放行字段 allow 一律忽略：需确认档下人类卡只能进提案，绝不因自报 allow 直接落盘。
        if (robot && mode === "confirm") {
          if (!robotDraftOf(id)) {
            // 需确认：改人类旧卡不直接覆盖，先出待审提案等人工点「印入」。
            meta.proposals.push({
              id: newId(),
              targetNodeId: id,
              kind: "rewrite",
              summary: `改写「${firstLineOf(node)}」`,
              beforeText: String(node.text ?? node.label ?? ""),
              afterText: text,
              createdAt: new Date().toISOString(),
              origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
            });
            diff.proposals.push(meta.proposals[meta.proposals.length - 1].id);
            return;
          }
          diff.selfRevised.push(id);
        }
        if (node.type === "text") {
          node.text = text;
          // T10-3：更新正文后重算安全卡高，撑高后把相压的邻居推开并联动撑大父分组。
          const safeHeight = estimateCardHeight(text, node.width);
          if (safeHeight > Number(node.height || 0)) node.height = safeHeight;
          settle(id);
        } else if (node.type === "group") node.label = text;
        else throw new Error(`${at}（updateCard）这张节点不是文本卡，改不了正文：${node.type}`);
        if (actor === "human") {
          const nextEntry = { ...(meta.nodesMeta[id] || {}), humanEdited: true };
          // T10-3：非焦点降权（muted）只允许人自己切；机器人随正文一起送来的 muted 忽略。
          if (typeof op.muted === "boolean") nextEntry.muted = op.muted;
          meta.nodesMeta[id] = nextEntry;
        }
        diff.updatedNodes.push(id);
        return;
      }

      case "moveNode": {
        const id = String(op.nodeId || "");
        const node = getNode(canvas, id);
        if (!node) throw new Error(`${at}（moveNode）找不到节点：${id || "空"}`);
        assertUnlocked(meta, id);
        if (robot && (meta.nodesMeta[id] || {}).role === "problem") {
          throw new Error(`${at}（moveNode）问题卡（role: problem）受保护，机器人不得移动。`);
        }
        let nextX = Number(op.x);
        let nextY = Number(op.y);
        if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
          const nearId = typeof op.near === "string" ? op.near.trim() : "";
          if (nearId) {
            if (!getNode(canvas, nearId)) throw new Error(`ops[${index}].near：找不到节点 ${nearId}`);
            const slot = placeNearSlot(canvas, {
              nearId,
              placement: op.placement,
              width: node.width,
              height: node.height,
              viewport: viewportFor(op),
              excludeId: node.id,
            });
            nextX = slot.x;
            nextY = slot.y;
          } else if (op.at === "viewport-center") {
            const slot = placeAtViewportCenter({
              viewport: viewportFor(op),
              width: node.width,
              height: node.height,
            });
            nextX = slot.x;
            nextY = slot.y;
          } else {
            throw new Error(`ops[${index}].x：moveNode 缺少有效的 x / y 坐标`);
          }
        }
        if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
          throw new Error(`ops[${index}].x：moveNode 缺少有效的 x / y 坐标`);
        }
        const x = snap8(nextX);
        const y = snap8(nextY);
        // 旧版放行字段 allow 一律忽略：人类卡移动只能进提案，等本人确认。
        if (robot && mode === "confirm" && !robotDraftOf(id)) {
          meta.proposals.push({
            id: newId(),
            targetNodeId: id,
            kind: "move",
            summary: `移动「${firstLineOf(node)}」到 (${x}, ${y})`,
            beforeText: String(node.text ?? node.label ?? ""),
            afterText: String(node.text ?? node.label ?? ""),
            fromX: node.x,
            fromY: node.y,
            toX: x,
            toY: y,
            createdAt: new Date().toISOString(),
            origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
          });
          diff.proposals.push(meta.proposals[meta.proposals.length - 1].id);
          return;
        }
        if (robot && mode === "confirm") diff.selfRevised.push(id);
        node.x = x;
        node.y = y;
        if (actor === "human") meta.nodesMeta[id] = { ...(meta.nodesMeta[id] || {}), humanEdited: true };
        diff.updatedNodes.push(id);
        return;
      }

      case "layoutSpine":
      case "layoutMindmap": {
        const plan = kind === "layoutSpine" ? planSpineLayout(canvas, op) : planMindmapLayout(canvas, op);
        for (const node of plan.nodes) {
          if (getNode(canvas, node.id)) throw new Error(`${at}（${kind}）节点 id 与现有节点重复：${node.id}`);
        }
        const planNodeIds = plan.nodes.map((node) => node.id);
        const planEdgeIds = plan.edges.map((edge) => edge.id);
        canvas.nodes.push(...plan.nodes);
        canvas.edges.push(...plan.edges);
        for (const [id, entry] of Object.entries(plan.nodesMeta || {})) {
          const merged = {
            ...entry,
            origin: { kind: actor, ref: String(op.originRef || "apply_layout_ops") },
          };
          if (actor === "human") merged.humanEdited = true;
          meta.nodesMeta[id] = { ...(meta.nodesMeta[id] || {}), ...merged };
          createdIds.add(id);
        }
        for (const [id, entry] of Object.entries(plan.edgesMeta || {})) {
          meta.edgesMeta[id] = { ...(meta.edgesMeta[id] || {}), ...entry };
        }
        diff.addedNodes.push(...planNodeIds);
        diff.addedEdges.push(...planEdgeIds);
        diff.layouts.push({
          op: kind,
          nodeIds: planNodeIds,
          edgeIds: planEdgeIds,
          understandingZoneY: plan.understandingZoneY,
        });
        return;
      }

      case "resolveProposal": {
        const pid = String(op.proposalId || "");
        const idx = meta.proposals.findIndex((p) => p.id === pid);
        if (idx < 0) throw new Error(`${at}（resolveProposal）找不到待审提案：${pid || "空"}`);
        const decision = op.decision === "accept" ? "accept" : "reject";
        if (decision === "accept" && robot) {
          throw new Error(`${at}（resolveProposal）提案只能由人点「印入」，任何权限档下机器人都不得自批。`);
        }
        const proposal = meta.proposals[idx];
        if (decision === "reject") {
          meta.proposals.splice(idx, 1);
          diff.rejectedProposals.push(pid);
          return;
        }
        const node = getNode(canvas, proposal.targetNodeId);
        if (!node) {
          meta.proposals.splice(idx, 1);
          skip(index, kind, "目标节点已不存在，提案被清掉");
          return;
        }
        assertUnlocked(meta, node.id);
        const hasMove = proposal.toX != null && proposal.toY != null
          && Number.isFinite(Number(proposal.toX)) && Number.isFinite(Number(proposal.toY));
        if (hasMove) {
          node.x = snap8(Number(proposal.toX));
          node.y = snap8(Number(proposal.toY));
        } else if (node.type === "text") {
          node.text = proposal.afterText;
          // T10-3：印入改写后同样重算安全卡高并推开相压邻居。
          const safeHeight = estimateCardHeight(String(node.text ?? ""), node.width);
          if (safeHeight > Number(node.height || 0)) node.height = safeHeight;
          settle(node.id);
        } else if (node.type === "group") {
          node.label = proposal.afterText;
        } else {
          meta.proposals.splice(idx, 1);
          skip(index, kind, "目标节点不是文本卡，提案未套用");
          return;
        }
        meta.nodesMeta[node.id] = { ...(meta.nodesMeta[node.id] || {}), humanEdited: true };
        meta.proposals.splice(idx, 1);
        diff.acceptedProposals.push(pid);
        diff.updatedNodes.push(node.id);
        return;
      }

      case "stack": {
        // 牌堆成叠只写元数据与一张轻量代表卡：所有成员的原生坐标、尺寸与连线一个字都不动。
        const wanted = Array.isArray(op.memberIds) ? op.memberIds.map((id) => String(id || "").trim()).filter(Boolean) : [];
        const memberIds = [...new Set(wanted)];
        if (memberIds.length < 2) {
          throw new Error(`${at}（stack）牌堆至少要收 2 张卡，当前只给了 ${memberIds.length} 张`);
        }
        if (memberIds.includes(String(op.stackId || ""))) {
          throw new Error(`${at}（stack）成员表里不能包含叠自己的 ID`);
        }
        for (const id of memberIds) {
          const node = getNode(canvas, id);
          if (!node) throw new Error(`${at}（stack）找不到节点：${id}`);
          if (node.type === "group") throw new Error(`${at}（stack）分组框不能收进牌堆：${id}`);
          const entry = meta.nodesMeta && meta.nodesMeta[id];
          if (entry && entry.role === "problem") {
            throw new Error(`${at}（stack）问题卡（role: problem）受保护，不能收进普通文件夹：${id}`);
          }
          if (isStackEntry(meta, id)) throw new Error(`${at}（stack）牌堆不能再套进另一个牌堆：${id}`);
          // 锁卡红线先于其他判定：锁住的卡任何通道都不得被强行合拢。
          assertUnlocked(meta, id);
        }
        const plan = planStack(canvas, meta, {
          memberIds,
          stackId: op.stackId,
          stackTitle: op.stackTitle,
          fanLayout: op.fanLayout,
          collapsed: op.collapsed,
        });
        canvas.nodes.push(...plan.nodes);
        for (const [id, entry] of Object.entries(plan.nodesMeta)) {
          meta.nodesMeta[id] = { ...(meta.nodesMeta[id] || {}), ...entry };
        }
        for (const id of plan.addedNodeIds) {
          createdIds.add(id);
          diff.addedNodes.push(id);
        }
        diff.stacked.push({ stackId: plan.stackId, memberIds: plan.memberIds });
        return;
      }

      case "unstack": {
        const stackId = String(op.stackId || "").trim();
        if (!isStackEntry(meta, stackId)) {
          throw new Error(`${at}（unstack）这不是一个牌堆：${stackId || "空"}`);
        }
        const members = (meta.nodesMeta[stackId].memberIds || []).filter((id) => getNode(canvas, id));
        for (const id of members) assertUnlocked(meta, id);
        assertUnlocked(meta, stackId);
        const plan = planUnstack(canvas, meta, { stackId });
        removeNodes(canvas, plan.removedNodeIds);
        meta.nodesMeta = plan.nodesMeta;
        if (Array.isArray(plan.annotations)) meta.annotations = plan.annotations;
        diff.unstacked.push({ stackId, memberIds: plan.memberIds });
        return;
      }

      case "addToStack": {
        const stackId = String(op.stackId || "").trim();
        const nodeId = String(op.nodeId || "").trim();
        if (!isStackEntry(meta, stackId)) {
          throw new Error(`${at}（addToStack）这不是一个牌堆：${stackId || "空"}`);
        }
        const node = getNode(canvas, nodeId);
        if (!node) throw new Error(`${at}（addToStack）找不到节点：${nodeId || "空"}`);
        if (node.type === "group") throw new Error(`${at}（addToStack）分组框不能收进牌堆：${nodeId}`);
        const nodeEntry = meta.nodesMeta && meta.nodesMeta[nodeId];
        if (nodeEntry && nodeEntry.role === "problem") {
          throw new Error(`${at}（addToStack）问题卡（role: problem）受保护，不能收进普通文件夹：${nodeId}`);
        }
        if (isStackEntry(meta, nodeId)) throw new Error(`${at}（addToStack）牌堆不能再套进另一个牌堆：${nodeId}`);
        // 叠与被收的卡两头都查锁：锁住的卡不得被机器人强行合拢。
        assertUnlocked(meta, nodeId);
        assertUnlocked(meta, stackId);
        const plan = planAddToStack(canvas, meta, { stackId, nodeId });
        meta.nodesMeta = plan.nodesMeta;
        diff.stackedInto.push({ stackId, nodeId });
        return;
      }

      case "removeFromStack": {
        const stackId = String(op.stackId || "").trim();
        const nodeId = String(op.nodeId || "").trim();
        if (!isStackEntry(meta, stackId)) {
          throw new Error(`${at}（removeFromStack）这不是一个牌堆：${stackId || "空"}`);
        }
        if (!getNode(canvas, nodeId)) throw new Error(`${at}（removeFromStack）找不到节点：${nodeId || "空"}`);
        // 拆散同样两头查锁：锁住的卡不得被机器人强行移出。
        assertUnlocked(meta, nodeId);
        assertUnlocked(meta, stackId);
        const plan = planRemoveFromStack(canvas, meta, { stackId, nodeId, dropPos: op.dropPos });
        meta.nodesMeta = plan.nodesMeta;
        if (plan.dropPos) {
          // 附带落点：把移出的卡放到请求的流坐标上（8px 栅格）。
          const moved = getNode(canvas, nodeId);
          if (moved) {
            moved.x = snap8(plan.dropPos.x);
            moved.y = snap8(plan.dropPos.y);
            diff.updatedNodes.push(nodeId);
          }
        }
        if (Array.isArray(plan.removedNodeIds) && plan.removedNodeIds.length) {
          removeNodes(canvas, plan.removedNodeIds);
        }
        diff.removedFromStack.push({ stackId, nodeId });
        return;
      }

      default:
        throw new Error(`${at}类型不认识：${kind || "空"}。支持 addCard / addConclusion / addGroup / addMedia / connect / fold / unfold / lock / unlock / setPermission / decideFrontier / rejectBranch / proposeEdit / updateCard / moveNode / layoutSpine / layoutMindmap / resolveProposal / stack / unstack / addToStack / removeFromStack。`);
    }
  });

  return diff;
}

/**
 * 牌堆操作碰到的既有节点：成叠的成员、拆叠的叠与成员、叠入/移出的叠与卡。
 * 统一并入写入守卫的目标表：锁卡、问题卡保护与需确认三道闸对 stack* 一视同仁。
 */
function stackGuardTargetIds(diff) {
  const ids = [];
  for (const item of diff.stacked || []) ids.push(...(item.memberIds || []));
  for (const item of diff.unstacked || []) ids.push(item.stackId, ...(item.memberIds || []));
  for (const item of diff.stackedInto || []) ids.push(item.stackId, item.nodeId);
  for (const item of diff.removedFromStack || []) ids.push(item.stackId, item.nodeId);
  return ids.filter(Boolean);
}

server.registerTool(
  "apply_layout_ops",
  {
    title: "原子提交编排操作",
    description: [
      "一次提交一组语义操作：服务端一次校验、一次写盘、返回 diff 与最新 mtime。任何一条不合法就整批拒绝，绝不写半批。",
      "软预算（只告警、不阻断）：① 单轮建议最多新增 24 张卡，其中结论卡（addConclusion 或旧调用名 role: spine）建议最多 12 张；② 任意单卡正文建议最多 800 字，蓝图（display: \"frameless-media\" 且正文带 <svg>）豁免这条、改受 20000 字符安全上限约束（超限仍整批硬拒）；③ 超出软预算照常落盘，只在返回结果 structuredContent.alerts 与文本末尾追加 { code: \"budget_cards\" | \"budget_conclusions\" | \"budget_chars\", severity: \"warn\", message } 软告警。",
      "硬保护（服务端强制，不靠提示词）：① 已锁定（locked: true）的节点与问题卡（role: problem）受保护，机器人不得改写、移动或删除；② 写盘前校验 expectedMtimeMs，过期时整批拒绝并返回错误，不写主画布也不生成任何冲突副本；③ 路径防穿越、损坏 JSON 与权限 confirm 拦截仍硬拒。",
      "规范语义角色固定 5 个：problem（问题卡）/ material（材料、证据、事实）/ claim（判断、假设、草稿、主干）/ decision（已确认取舍，带 cost 与 frontierStatus）/ action（下一步与验收动作）；文件夹代表不占角色，记 container: \"folder\"。旧角色名（anchor / fact / evidence / frameless-title / frameless-media / card / draft / spine / stack）只在读入迁移层出现，写盘一律落规范名；无框形态收进 display（frameless-title / frameless-media）。",
      "支持操作：addCard（可用 anchorId + direction 自动算相对槽位，也可给 x/y）、addConclusion、addGroup、addMedia（真图或待补真图占位卡）、connect（带 semantic 与 strength，自动同步官方 label）、fold / unfold（只改 foldedGroupId 与 archiveTier，绝不删除节点 id）、lock / unlock、setPermission、decideFrontier（拍板后自动解锁前置已满足的受阻卡）、rejectBranch、proposeEdit、updateCard、moveNode（移动节点到新坐标）、layoutSpine（横向主干布局，可带问题卡与挂载材料）、layoutMindmap（思维导图分支布局）、resolveProposal、stack / unstack / addToStack / removeFromStack。",
      "程序化布局：layoutSpine 与 layoutMindmap 由服务端算好 8px 栅格坐标并保证零重叠，layoutSpine 还会在主干与材料最底边之下返回 understandingZoneY（个人理解自由区分隔线），只留空白区、不替人自动生成理解区成品卡。",
      "文件夹（旧协议名 stack）：成员表至少 2 张非分组、非文件夹本身的节点；只写元数据 container: \"folder\"、stackTitle、collapsed、memberIds、fanLayout 与成员的 stackId / stackOrder / originPos，并在 .canvas 里落一张轻量代表卡；所有成员的原生 x / y / width / height 与 edges 自始至终一个字都不动。unstack 只删代表卡并清掉成员标记，拆完原位无损复原；addToStack / removeFromStack 同样只改元数据。四个操作都过锁卡与问题卡保护：问题卡不得收进文件夹，锁住的卡不得被强行合拢或拆散。",
      "人机边界：不带宿主凭证的调用一律按机器人处理，自报 actor: \"human\" 无效。机器人不能解锁、切权限档、拍板、否掉分支，也不能把「自己新建的节点」之外的卡上锁；提案的「印入」只能由人点，机器人不得自批。权限只两档：auto（自动）下机器人可写非锁定、非问题卡（改动仍可撤销）；confirm（需确认）下改写或移动人类创建、人类改过（humanEdited: true）或没有 AI 来源标记的卡只写进 proposals 等人工点「印入」，旧版 allow: true 一律忽略；AI 自己创建、未锁定且未经人类编辑过的草稿卡可直接修订与移动并记入成长日志。",
      "手绘标注（annotations）的唯一规范存储是 .canvas.meta.json 的 annotations 数组，.canvas 不写私有键；ops 不直接改写笔画，整张保存时沿用磁盘上的 annotations。",
      "强类型写入（V03）：全部 22 种 op 由 ops-schema 做字段级校验，未知字段、缺必填字段、非法枚举与非法数值会直接返回 ops[i].字段：原因，整批拒绝、一个字都不写。T10-2 新增 addMedia：真图模式传工作区相对图片路径 file，服务端做真实路径防穿越校验并读文件头按原图比例落框；placeholder: true 时创建「待补真图」占位卡，必须填齐 shoot（拍什么）/ circle（圈哪）/ cut（省掉哪句废话），占位标记与三字段只落 .canvas.meta.json，.canvas 仍是标准 JSON Canvas 1.0 file 节点。",
      "落点语义原语：addCard / addConclusion 可给 at: \"viewport-center\"（未显式给 x/y 时，把新卡中心放到实时视口中心并夹紧在可见区域，视口优先取 args.viewport，其次画布 meta 里保存的 viewport，都没有时回退世界中心 (0, 0)），也可给 near: \"<nodeId>\" + placement: right | left | below | auto（在目标节点旁留 32px 间距、落 8px 栅格；自动避让会与已有节点和同一批刚放下的新卡做 AABB 碰撞检测，auto 依次尝试 right → below → left → above，并优先落在视口可见范围内；near 找不到目标时返回 ops[i].near：找不到节点 xxx）。moveNode 同样支持 at / near（未给 x/y 时）。",
      "dryRun: true 时只试算不落盘：软预算告警、权限、锁卡、mtime 全部照常核对，返回同一份 diff 供先看后提交，磁盘与成长日志一律不动。",
    ].join(""),
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      expectedMtimeMs: z.number().optional().describe("上次读到的磁盘 mtime；与真实值不符则整批拒绝，防止覆盖别人刚改的内容"),
      actor: z.enum(["human", "ai"]).optional().describe("谁在写，默认 ai；只有带宿主凭证时 human 才被承认"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
      dryRun: z.boolean().optional().describe("只试算不落盘，默认 false；试算同样会算软预算告警、锁卡与 mtime 冲突"),
      viewport: z.record(z.any()).optional().describe("实时视口 { zoom, x, y, w, h }；at: \"viewport-center\" 与 search_canvas 的 viewport 范围共用。缺省时读画布 meta 里保存的 viewport"),
      ops: z.array(z.record(z.any())).describe(`操作数组，按顺序执行。22 种强类型 op：${LAYOUT_OP_NAMES.join(" / ")}；未知字段与非法枚举会整批拒绝并返回字段级提示`),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      return await withFileLock(target, async () => {
      const stat = await statSafe(target);
      const currentMtime = stat ? stat.mtimeMs : 0;
      const expected = args && args.expectedMtimeMs;
      if (typeof expected === "number" && Number.isFinite(expected)) {
        if (!stat) throw new Error(`画布还不存在，无法用 expectedMtimeMs 校验：${relOf(target)}`);
        if (Math.abs(currentMtime - expected) > 2) {
          throw new Error(`文件已被外部改动，请先重新调用 canvas_state 取最新 mtimeMs 后重试（画布已被外部改动：磁盘 mtime ${currentMtime}，你提交的 expectedMtimeMs ${expected}；整批拒绝，一个字都没写，主画布与 .conflict-*.canvas 副本均未生成）。`);
        }
      }
      const data = await readCanvas(target);
      const actor = actorOf(args);
      const knownIds = new Set(data.canvas.nodes.map((node) => node.id));
      const rawOps = Array.isArray(args && args.ops) ? args.ops : [];
      if (!rawOps.length) throw new Error("ops 为空：至少要给一个操作");
      const validated = validateLayoutOps(rawOps);
      if (!validated.ok) throw new Error(validated.errors.join("\n"));
      const ops = validated.ops;
      if (args && args.viewport != null && !normalizeViewport(args.viewport)) {
        throw new Error("viewport：必须是合法的 { zoom, x, y, w, h }，且 zoom 必须大于 0");
      }
      const liveViewport = normalizeViewport(args && args.viewport);
      // T10-2：先解析并校验全部 addMedia 真图（路径防穿越 + 文件头宽高 + 等比落框），
      // 任何一条不合法都会在这里抛出，整批拒绝、不写主画布也不写侧车。
      const mediaMap = await resolveAddMediaMap(ops);
      const softAlerts = checkSoftBudget(ops, { meta: data.meta });
      if (actor !== "human") assertBlueprintWithinLimit(ops, { meta: data.meta });

      const diff = applyOps(data.canvas, data.meta, ops, actor, { viewport: liveViewport, media: mediaMap });
      const detectiveAlerts = normalizeDetectiveAlerts(analyzeCanvas(data.canvas, {}, data.meta).snapshot.alerts);
      const alerts = mergeAlerts(detectiveAlerts, softAlerts);
      const alertCodes = alerts.map((a) => a.code);

      if (args && args.dryRun === true) {
        const drySoftLines = softAlerts.map((a) => `软预算提醒（不阻断）：${a.message}`);
        return {
          content: [textBlock([
            `试算完成（未写盘）：新增 ${diff.addedNodes.length} 个节点 · 改 ${diff.updatedNodes.length} 个 · 折起 ${diff.folded.length} 个 · 新提案 ${diff.proposals.length} 条 · 待确认 ${diff.pendingOps.length} 条。确认无误后再以 dryRun: false 提交。`,
            ...drySoftLines,
          ].join("\n"))],
          structuredContent: {
            dryRun: true,
            saved: false,
            conflict: false,
            canvasPath: relOf(target),
            mtimeMs: data.mtimeMs,
            permissionMode: data.meta.permissionMode,
            diff,
            budget: softBudgetInfo(),
            alerts,
          },
        };
      }

      const changedNodes = diff.addedNodes.length + diff.updatedNodes.length
        + diff.folded.length + diff.unfolded.length + diff.rejectedNodes.length
        + diff.stacked.length + diff.unstacked.length + diff.stackedInto.length + diff.removedFromStack.length;
      const notes = [];
      if (diff.skipped.length) notes.push(`${diff.skipped.length} 个操作被拦下`);
      if (diff.pendingOps.length) notes.push(`排队 ${diff.pendingOps.length} 个操作`);
      if (diff.acceptedProposals.length) notes.push(`印入提案 ${diff.acceptedProposals.length} 条`);
      if (diff.rejectedProposals.length) notes.push(`掀开提案 ${diff.rejectedProposals.length} 条`);
      if (diff.selfRevised.length) notes.push(`机器人修订自建草稿 ${new Set(diff.selfRevised).size} 张`);
      if (diff.layouts.length) notes.push(`程序化布局 ${diff.layouts.length} 组`);
      const result = await guardWrite({
        actor,
        mode: data.meta.permissionMode,
        tool: "apply_layout_ops",
        meta: data.meta,
        targetIds: [...new Set([...diff.updatedNodes, ...stackGuardTargetIds(diff)])],
        existingIds: knownIds,
        ops,
        expectedMtimeMs: typeof expected === "number" && Number.isFinite(expected) ? expected : data.mtimeMs,
        target,
        canvas: data.canvas,
        growth: {
          action: `${actorLabelOf(actor)}·apply_layout_ops 批量编排`,
          changedNodes,
          alerts: alertCodes,
          at: new Date().toISOString(),
          note: `${summarizeOps(ops)}${notes.length ? `；${notes.join("；")}` : ""}`,
        },
      });
      const canvasPath = relOf(target);

      if (result.conflict) {
        // 写盘瞬间发现外部改动：与前置校验一致，整批拒绝且不落任何文件。
        return staleMtimeFail("apply_layout_ops");
      }

      const summary = makeSummary(result.canvas);
      await appendLog({
        kind: "apply_layout_ops",
        canvasPath,
        actor,
        tool: "apply_layout_ops",
        ops: ops.length,
        added: diff.addedNodes.length,
        updated: diff.updatedNodes.length,
        folded: diff.folded.length,
        proposals: diff.proposals.length,
        pendingOps: diff.pendingOps.length,
        selfRevised: diff.selfRevised.length,
        layouts: diff.layouts.length,
        alerts: alertCodes,
      });
      const lines = [
        `已写入 ${canvasPath}（${actorLabelOf(actor)}通道）：新增 ${diff.addedNodes.length} 个节点 · 改 ${diff.updatedNodes.length} 个 · 折起 ${diff.folded.length} 个 · 展开 ${diff.unfolded.length} 个 · 新连线 ${diff.addedEdges.length} 条`,
        diff.stacked.length || diff.unstacked.length || diff.stackedInto.length || diff.removedFromStack.length
          ? `牌堆：成叠 ${diff.stacked.length} 组 · 拆叠 ${diff.unstacked.length} 组 · 叠入 ${diff.stackedInto.length} 张 · 移出 ${diff.removedFromStack.length} 张（成员坐标与连线原样保留）`
          : "",
        diff.layouts.length
          ? `程序化布局：${diff.layouts.map((item) => `${item.op}（${item.nodeIds.length} 节点，理解区线 y=${item.understandingZoneY}）`).join("、")}`
          : "",
        `权限 ${result.meta.permissionMode}｜待审提案 ${result.meta.proposals.length} 条｜待确认操作 ${result.meta.pendingOps.length} 条｜mtime ${result.mtimeMs}`,
        diff.unlockedFrontier.length ? `拍板后自动升为前沿：${diff.unlockedFrontier.join("、")}` : "",
        diff.pendingOps.length ? `已排队 ${diff.pendingOps.length} 个操作，等人放行` : "",
        diff.selfRevised.length ? `机器人修订自建草稿 ${new Set(diff.selfRevised).size} 张（已记成长日志）` : "",
        diff.skipped.length ? `被拦下 ${diff.skipped.length} 个操作：${diff.skipped.map((s) => `第 ${s.index} 个（${s.reason}）`).join("；")}` : "",
        ...softAlerts.map((a) => `软预算提醒（不阻断）：${a.message}`),
        `三文件：${result.files.canvas} · ${result.files.meta} · ${result.files.log}`,
      ].filter(Boolean);
      return {
        content: [textBlock(lines.join("\n"))],
        structuredContent: {
          saved: true,
          conflict: false,
          canvasPath,
          mtimeMs: result.mtimeMs,
          permissionMode: result.meta.permissionMode,
          nodeCount: summary.nodeCount,
          edgeCount: summary.edgeCount,
          files: result.files,
          diff,
          budget: softBudgetInfo(),
          pendingProposals: result.meta.proposals.length,
          pendingOps: result.meta.pendingOps.length,
          alerts,
        },
      };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

// —— V03：只读搜索与受权限约束的扩展命名空间 ——

const DANGEROUS_EXTENSION_KEYS = Object.freeze(["__proto__", "prototype", "constructor"]);

function firstRawLineOf(node) {
  const lines = String(node && node.text != null ? node.text : "").split(/\r?\n/);
  const line = lines.find((item) => item.trim());
  return String(line || "").trim();
}

function bodyTextOfNode(node) {
  const parts = [];
  if (node.type === "text") {
    const lines = String(node.text ?? "").split(/\r?\n/);
    const firstIndex = lines.findIndex((line) => line.trim());
    if (firstIndex >= 0) parts.push(lines.slice(firstIndex + 1).join("\n"));
  }
  if (node.file) parts.push(String(node.file));
  if (node.subpath) parts.push(String(node.subpath));
  if (node.url) parts.push(String(node.url));
  return parts.filter((item) => item && item.trim()).join("\n");
}

function displayTitleOfNode(node, entry) {
  if (entry && typeof entry.title === "string" && entry.title.trim()) return entry.title.trim();
  const stackTitle = entry ? cleanFolderTitle(entry.stackTitle) : "";
  if (stackTitle) return stackTitle;
  const first = firstLineOf(node);
  if (first) return first;
  if (node.label && String(node.label).trim()) return String(node.label).trim();
  if (node.file) return path.basename(String(node.file));
  if (node.url) return String(node.url);
  return node.id;
}

function roleOfNode(node, entry) {
  if (entry && entry.container === "folder") return "folder";
  if (entry && typeof entry.role === "string" && entry.role) return entry.role;
  return node.type === "group" ? "frame" : "claim";
}

function snippetForHit(node, entry, queryLower) {
  const source = [
    displayTitleOfNode(node, entry),
    node.text != null ? String(node.text) : "",
    node.file ? String(node.file) : "",
    node.url ? String(node.url) : "",
  ].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (!source) return "";
  const lower = source.toLowerCase();
  const index = lower.indexOf(queryLower);
  if (index < 0) return source.length > 96 ? `${source.slice(0, 96)}…` : source;
  const start = Math.max(0, index - 28);
  const end = Math.min(source.length, index + queryLower.length + 48);
  return `${start > 0 ? "…" : ""}${source.slice(start, end)}${end < source.length ? "…" : ""}`;
}

function buildFolderMaps(canvas, meta) {
  const folderByMember = new Map();
  for (const node of canvas.nodes || []) {
    if (!isStackEntry(meta, node.id)) continue;
    const entry = meta.nodesMeta[node.id] || {};
    const members = Array.isArray(entry.memberIds) ? entry.memberIds : [];
    for (const memberId of members) {
      if (typeof memberId === "string" && memberId) folderByMember.set(memberId, node.id);
    }
  }
  const folderIdOf = (node) => {
    const entry = meta.nodesMeta[node.id] || {};
    if (typeof entry.stackId === "string" && entry.stackId) return entry.stackId;
    if (folderByMember.has(node.id)) return folderByMember.get(node.id);
    if (isStackEntry(meta, node.id)) return node.id;
    return undefined;
  };
  return { folderIdOf };
}

function assertSafeExtensionKey(rawKey) {
  if (typeof rawKey !== "string" || !rawKey.trim()) {
    throw new Error("key：必须是非空字符串");
  }
  const key = rawKey.trim();
  if (DANGEROUS_EXTENSION_KEYS.includes(key)) {
    throw new Error(`key：不允许使用危险键名 ${key}（禁止 __proto__ / prototype / constructor）`);
  }
  return key;
}

function assertPlainJsonValue(value, label, seen) {
  if (value === null) return;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return;
  if (kind === "number") {
    if (!Number.isFinite(value)) throw new Error(`${label}：数字必须是有限值`);
    return;
  }
  if (kind !== "object") {
    throw new Error(`${label}：只能是纯 JSON 值（字符串 / 数字 / 布尔 / null / 数组 / 对象）`);
  }
  if (seen.has(value)) throw new Error(`${label}：不能包含循环引用`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertPlainJsonValue(item, `${label}[${index}]`, seen));
    seen.delete(value);
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label}：只能是纯 JSON 对象`);
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_EXTENSION_KEYS.includes(key)) {
      throw new Error(`${label}.${key}：不允许使用危险键名（禁止原型污染键）`);
    }
    assertPlainJsonValue(value[key], `${label}.${key}`, seen);
  }
  seen.delete(value);
}

function assertPlainJsonObject(value, label = "patch") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}：必须是纯 JSON 对象（不能是 null 或数组）`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label}：必须是纯 JSON 对象`);
  }
  assertPlainJsonValue(value, label, new Set());
}

server.registerTool(
  "search_canvas",
  {
    title: "搜索画布节点",
    description: [
      "只读搜索画布：不写盘、不写日志、不做语义或向量检索。",
      "按 query（去首尾空白、大小写不敏感、支持中文）匹配节点标题（meta.title / stackTitle / label / 正文首行）与正文（text / file / url），返回命中节点的 id / title / role / snippet / x / y / w / h / folderId? / locked / matchIn。",
      "scope：canvas（默认，全画布）；folder（只搜指定 folderId 及其成员，不传 folderId 时搜所有文件夹内成员并标出所属 folderId）；viewport（只搜与当前视口世界矩形相交的节点，视口取 args.viewport，其次画布 meta 保存的 viewport，宿主服务转发时会自动合并实时视口）。",
      "空 query 或无命中返回 { query, scope, total: 0, hits: [] }，不报错。",
    ].join(""),
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      query: z.string().describe("搜索词；去首尾空白后大小写不敏感，支持中文"),
      scope: z.enum(["canvas", "folder", "viewport"]).optional().describe("搜索范围，默认 canvas"),
      folderId: z.string().optional().describe("scope 为 folder 时可指定文件夹 id；不传则搜所有文件夹内成员"),
      viewport: z.record(z.any()).optional().describe("视口 { zoom, x, y, w, h }；scope 为 viewport 时使用，缺省读画布 meta 保存的视口"),
      limit: z.number().int().positive().optional().describe("最多返回多少条命中，默认 50"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      const scope = ["canvas", "folder", "viewport"].includes(args && args.scope) ? args.scope : "canvas";
      const query = String(args && args.query != null ? args.query : "").trim();
      const folderFilter = typeof (args && args.folderId) === "string" ? args.folderId.trim() : "";
      const limit = Number.isInteger(args && args.limit) && args.limit > 0 ? Math.min(200, args.limit) : 50;
      if (!query) {
        return {
          content: [textBlock("搜索词为空：没有命中。")],
          structuredContent: { query: "", scope, total: 0, hits: [] },
        };
      }
      const canvas = data.canvas;
      const meta = data.meta;
      const nodes = canvas.nodes || [];
      const needle = query.toLowerCase();
      const { folderIdOf } = buildFolderMaps(canvas, meta);

      let eligible = nodes;
      if (scope === "folder") {
        if (folderFilter) {
          eligible = nodes.filter((node) => node.id === folderFilter || folderIdOf(node) === folderFilter);
        } else {
          eligible = nodes.filter((node) => {
            const fid = folderIdOf(node);
            return Boolean(fid) && fid !== node.id;
          });
        }
      } else if (scope === "viewport") {
        const viewport = normalizeViewport(args && args.viewport) || normalizeViewport(meta.viewport);
        const rect = viewportWorldRect(viewport);
        if (!rect) {
          eligible = [];
        } else {
          eligible = nodes.filter((node) => (
            node.x < rect.right
            && node.x + node.width > rect.left
            && node.y < rect.bottom
            && node.y + node.height > rect.top
          ));
        }
      }

      const hits = [];
      for (const node of eligible) {
        const entry = meta.nodesMeta[node.id] || {};
        const titleParts = [entry.title, entry.stackTitle, node.label, firstRawLineOf(node)]
          .filter((item) => typeof item === "string" && item.trim());
        const titleHit = titleParts.join("\n").toLowerCase().includes(needle);
        const bodyHit = bodyTextOfNode(node).toLowerCase().includes(needle);
        if (!titleHit && !bodyHit) continue;
        const hit = {
          id: node.id,
          title: displayTitleOfNode(node, entry),
          role: roleOfNode(node, entry),
          snippet: snippetForHit(node, entry, needle),
          x: node.x,
          y: node.y,
          w: node.width,
          h: node.height,
          locked: entry.locked === true,
          matchIn: titleHit && bodyHit ? "both" : (titleHit ? "title" : "body"),
        };
        const fid = folderIdOf(node);
        if (fid && (fid !== node.id || (scope === "folder" && folderFilter === node.id))) {
          hit.folderId = fid;
        }
        hits.push(hit);
      }

      const total = hits.length;
      const limited = hits.slice(0, limit);
      const lines = total
        ? [
          `搜索「${query}」：${total} 条命中（范围 ${scope}${folderFilter ? `，文件夹 ${folderFilter}` : ""}）`,
          ...limited.slice(0, 8).map((hit) => `- [${hit.matchIn}] ${hit.id}｜${hit.title}（${hit.x}, ${hit.y}, ${hit.w}×${hit.h}${hit.folderId ? `，文件夹 ${hit.folderId}` : ""}）`),
        ]
        : [`搜索「${query}」：没有命中（范围 ${scope}${folderFilter ? `，文件夹 ${folderFilter}` : ""}）`];
      return {
        content: [textBlock(lines.join("\n"))],
        structuredContent: { query, scope, total, hits: limited },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

server.registerTool(
  "extension_read",
  {
    title: "读取画布扩展数据",
    description: "只读读取 .canvas.meta.json 的 extensions[key]；key 必须是非空字符串且不能是 __proto__ / prototype / constructor。不存在返回 { key, exists: false, data: null }。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      key: z.string().describe("扩展命名空间下的键名；不能是原型污染危险键"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const key = assertSafeExtensionKey(args && args.key);
      const data = await readCanvas(target);
      const extensions = data.meta && data.meta.extensions && typeof data.meta.extensions === "object" && !Array.isArray(data.meta.extensions)
        ? data.meta.extensions
        : {};
      const exists = Object.prototype.hasOwnProperty.call(extensions, key);
      const value = exists ? extensions[key] : null;
      return {
        content: [textBlock(exists ? `扩展 ${key}：已存在。` : `扩展 ${key}：不存在。`)],
        structuredContent: { key, exists, data: exists ? value : null },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

server.registerTool(
  "extension_write",
  {
    title: "写入画布扩展数据",
    description: [
      "写入 .canvas.meta.json 的 extensions[key]，只改这一个扩展键，不碰其他扩展键，也不往 .canvas 写任何私有字段。",
      "权限：人类带宿主凭证（appToken）在 auto / confirm 两档都可写；机器人在 auto 档可写，在 confirm（需确认）档会被明确拦截并保持原文件不动。",
      "merge：shallow（默认）把 patch 与现有对象做顶层合并；replace 直接替换该扩展键。patch 必须是纯 JSON 对象（非 null、非数组），且 key 与 patch 内都禁止 __proto__ / prototype / constructor。",
      "remove：设为 true 时只删除该扩展键（不要求 patch）；删掉最后一个扩展键后 extensions 字段一并省去，画布回到未加载扩展的普通状态。",
      "expectedMtimeMs 与真实画布 mtime 不符时拒绝写入，一个字都不写。",
    ].join(""),
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，省略则用默认画布"),
      key: z.string().describe("扩展命名空间下的键名；不能是原型污染危险键"),
      patch: z.any().describe("要写入的纯 JSON 对象（不能是 null 或数组）；remove 为 true 时可省略"),
      merge: z.string().optional().describe("合并方式：shallow（默认）或 replace"),
      remove: z.boolean().optional().describe("设为 true 时删除该扩展键（清空扩展，不删任何用户卡片）"),
      expectedMtimeMs: z.number().optional().describe("上次读到的画布 mtime；不符则拒绝写入"),
      appToken: z.string().optional().describe(APP_TOKEN_DESC),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async (args) => {
    try {
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const key = assertSafeExtensionKey(args && args.key);
      const merge = args && args.merge != null ? String(args.merge) : "shallow";
      if (merge !== "shallow" && merge !== "replace") {
        throw new Error("merge：只能是 shallow / replace");
      }
      const remove = Boolean(args && args.remove === true);
      let patchClone = null;
      if (!remove) {
        const patch = args ? args.patch : undefined;
        assertPlainJsonObject(patch, "patch");
        patchClone = JSON.parse(JSON.stringify(patch));
      }
      const actor = hasHostToken(args) ? "human" : "ai";
      return await withFileLock(target, async () => {
        const data = await readCanvas(target);
        if (!data.exists) {
          throw new Error(`画布还不存在，无法写入扩展：${relOf(target)}`);
        }
        const expected = args && args.expectedMtimeMs;
        if (typeof expected === "number" && Number.isFinite(expected) && Math.abs(data.mtimeMs - expected) > 2) {
          throw new Error(`画布已被外部改动（磁盘 mtime ${data.mtimeMs}，你提交的 expectedMtimeMs ${expected}），扩展写入被拒绝，一个字都没写。`);
        }
        const mode = normalizePermissionMode(data.meta.permissionMode);
        if (actor !== "human" && mode === "confirm") {
          throw new Error(`extension_write：「需确认」档下机器人不能直接写入扩展数据（${key}）。请由本人带宿主凭证写入，或由本人把画布切到「自动」档。`);
        }
        const prevExtensions = data.meta.extensions && typeof data.meta.extensions === "object" && !Array.isArray(data.meta.extensions)
          ? data.meta.extensions
          : {};
        const prevValue = Object.prototype.hasOwnProperty.call(prevExtensions, key) ? prevExtensions[key] : undefined;
        let nextValue = null;
        if (!remove) {
          if (merge === "shallow" && prevValue && typeof prevValue === "object" && !Array.isArray(prevValue)) {
            nextValue = { ...prevValue, ...patchClone };
          } else {
            nextValue = patchClone;
          }
        }
        const nextExtensions = {};
        for (const [extKey, extValue] of Object.entries(prevExtensions)) {
          if (DANGEROUS_EXTENSION_KEYS.includes(extKey)) continue;
          nextExtensions[extKey] = extValue;
        }
        if (remove) delete nextExtensions[key];
        else nextExtensions[key] = nextValue;
        const nextMeta = { ...data.meta, extensions: nextExtensions };
        if (remove && !Object.keys(nextExtensions).length) delete nextMeta.extensions;
        const cleanMeta = reconcileMeta(data.canvas, nextMeta);
        await writeFileAtomic(`${target}.meta.json`, `${JSON.stringify(cleanMeta, null, 2)}\n`);
        const statAfter = await statSafe(target);
        const savedData = remove
          ? null
          : (cleanMeta.extensions && Object.prototype.hasOwnProperty.call(cleanMeta.extensions, key)
            ? cleanMeta.extensions[key]
            : nextValue);
        return {
          content: [textBlock(remove
            ? `已清除扩展 ${key}（删除该键）；其他扩展键与全部用户卡片原样保留。`
            : `已写入扩展 ${key}（${merge}）到 ${relOf(target)} 的 .meta.json；其他扩展键原样保留。`)],
          structuredContent: {
            saved: true,
            removed: remove,
            conflict: false,
            canvasPath: relOf(target),
            mtimeMs: statAfter ? statAfter.mtimeMs : data.mtimeMs,
            key,
            exists: !remove,
            data: savedData,
            merge: remove ? "remove" : merge,
          },
        };
      });
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

// —— T21：导出 / 备份写入目标本地文件夹（真实落盘 + 可读失败原因） ——

/** 把 Node 文件系统错误翻译成用户能看懂的一句中文原因。 */
function readableFsError(err) {
  const code = err && err.code ? String(err.code) : "";
  if (code === "EACCES" || code === "EPERM") return "没有写入权限（请换一个有权限的文件夹）";
  if (code === "ENOENT") return "路径不存在或盘符不可用";
  if (code === "ENOSPC") return "磁盘空间不足";
  if (code === "EROFS") return "目标位置是只读的";
  if (code === "ENOTDIR") return "路径中有同名文件挡住了文件夹";
  if (code === "EEXIST") return "同名文件夹已存在且无法新建子目录";
  if (code === "EBUSY") return "目标文件夹正被其他程序占用";
  if (code === "EINVAL" || code === "ENAMETOOLONG") return "路径或文件名不合法";
  return (err && err.message) ? String(err.message) : "未知文件系统错误";
}

/**
 * 解析目标本地文件夹：绝对路径直接使用；相对路径按工作区根目录解析且不得越出工作区。
 * 用户主目录简写 ~ 会展开为当前系统用户目录。
 */
function resolveExportTargetDir(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw new Error("目标文件夹路径为空：请填写本地文件夹路径（工作区内相对路径如 exports，或本机绝对路径）");
  if (raw.includes("\0")) throw new Error("目标文件夹路径包含非法空字符");
  const home = process.env.USERPROFILE || process.env.HOME || "";
  let expanded = raw;
  if (home && (raw === "~" || raw.startsWith("~/") || raw.startsWith("~\\"))) {
    expanded = path.join(home, raw === "~" ? "" : raw.slice(2));
  }
  const abs = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(VAULT_ROOT, expanded);
  if (!path.isAbsolute(expanded)) {
    const rel = path.relative(VAULT_ROOT, abs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`相对目标文件夹不能越出工作区：${raw}（要写到别处请填绝对路径）`);
    }
  }
  return { abs, display: raw };
}

function safeExportDirName(name) {
  const cleaned = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/[. ]+$/g, "")
    .trim();
  return cleaned || "export";
}

/** 在目标文件夹内找一个不重名的子目录（xxx、xxx-2、xxx-3…），不覆盖旧导出。 */
async function createFreshExportSubdir(baseAbs, desiredName) {
  const rootName = safeExportDirName(desiredName);
  for (let index = 1; index <= 999; index += 1) {
    const candidateName = index === 1 ? rootName : `${rootName}-${index}`;
    const candidate = path.join(baseAbs, candidateName);
    try {
      await fs.mkdir(candidate);
      return candidate;
    } catch (err) {
      if (err && err.code === "EEXIST") continue;
      throw err;
    }
  }
  throw new Error(`同名导出目录过多，无法创建「${rootName}」的新副本`);
}

/** 把导出计划里的文件逐个写进目标文件夹下的独立子目录，并回传真实落盘清单。 */
async function writePlanFilesToFolder(plan, options = {}) {
  const target = resolveExportTargetDir(options.targetDir);
  let baseStat;
  try {
    baseStat = await statSafe(target.abs);
  } catch (err) {
    throw new Error(`无法访问目标文件夹「${target.display}」：${readableFsError(err)}`);
  }
  if (baseStat && !baseStat.isDirectory()) {
    throw new Error(`无法写入目标文件夹「${target.display}」：目标路径不是文件夹`);
  }
  if (!baseStat) {
    try {
      await fs.mkdir(target.abs, { recursive: true });
    } catch (err) {
      throw new Error(`无法创建目标文件夹「${target.display}」：${readableFsError(err)}`);
    }
  }
  let outputDir = "";
  const writtenFiles = [];
  let totalBytes = 0;
  try {
    outputDir = await createFreshExportSubdir(target.abs, options.folderName || "export");
    for (const file of Array.isArray(plan.files) ? plan.files : []) {
      const rel = String(file && file.path ? file.path : "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (!rel) throw new Error("导出条目缺少相对路径");
      if (rel.split("/").some((part) => part === ".." || part === ".")) {
        throw new Error(`导出条目路径不安全：${rel}`);
      }
      const dest = path.resolve(outputDir, rel);
      const inside = path.relative(outputDir, dest);
      if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) {
        throw new Error(`导出条目越出输出目录：${rel}`);
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      if (file.bytes !== undefined && file.bytes !== null) {
        const buf = Buffer.from(file.bytes);
        await fs.writeFile(dest, buf);
        totalBytes += buf.length;
      } else {
        const text = String(file.content ?? "");
        await fs.writeFile(dest, text, "utf8");
        totalBytes += Buffer.byteLength(text, "utf8");
      }
      writtenFiles.push(rel);
    }
  } catch (err) {
    if (outputDir) await fs.rm(outputDir, { recursive: true, force: true }).catch(() => {});
    if (err && err.message && (err.message.includes("导出条目") || err.message.includes("无法写入目标文件夹"))) throw err;
    throw new Error(`写入目标文件夹「${target.display}」失败：${readableFsError(err)}；已清理未完成的输出目录，原文件未动`);
  }
  let opened = false;
  let openNote = "";
  if (options.openAfter) {
    if (process.platform === "win32" && process.env.XH_NO_SPAWN !== "1") {
      try {
        const child = spawn("explorer.exe", [outputDir], { detached: true, stdio: "ignore" });
        child.unref();
        opened = true;
      } catch {
        openNote = "文件已写入，但自动打开资源管理器失败，请按 outputDir 手动打开";
      }
    } else {
      openNote = "文件已写入；当前环境不自动弹出资源管理器，请按 outputDir 手动打开";
    }
  }
  const relToVault = path.relative(VAULT_ROOT, outputDir);
  const outputRel = relToVault && !relToVault.startsWith("..") && !path.isAbsolute(relToVault)
    ? relToVault.split(path.sep).join("/")
    : "";
  return {
    targetDir: target.abs,
    displayTargetDir: target.display,
    outputDir,
    outputRel,
    writtenFiles,
    fileCount: writtenFiles.length,
    totalBytes,
    opened,
    openNote,
  };
}

registerAppTool(
  server,
  "app_export_markdown",
  {
    title: "导出 Markdown 包（预览 / 下载 / 写本地文件夹）",
    description: "按整个画布 / 当前文件夹 / 选中卡片规划 Markdown 包：先返回文件树预览、摘要与缺资源清单；preview 为 false 时返回标准 ZIP 的 base64（真实资产字节随包）；填写 targetDir 时把同样的文件真实写入该目标本地文件夹下的独立子目录（不覆盖旧导出），失败返回可读原因。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，缺省用当前画布"),
      scope: z.string().optional().describe("canvas（整个画布）/ folder（当前文件夹）/ selection（选中卡片）"),
      folderId: z.string().optional().describe("scope=folder 时的文件夹代表节点 id"),
      selectedIds: z.array(z.string()).optional().describe("scope=selection 时选中的节点 id 列表"),
      preview: z.boolean().optional().describe("true 只返回预览（文件树、摘要、缺资源）；默认 false 同时打包 ZIP"),
      targetDir: z.string().optional().describe("本地目标文件夹：绝对路径，或相对工作区根目录（如 exports）；填写后真实写入该文件夹下的新子目录"),
      openAfter: z.boolean().optional().describe("targetDir 写入成功后是否用系统文件管理器打开输出目录（Windows 生效；自动化环境只回路径）"),
      appToken: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const targetDirRaw = typeof (args && args.targetDir) === "string" ? args.targetDir.trim() : "";
      if (targetDirRaw) assertHostToken(args, "app_export_markdown");
      if (targetDirRaw && args && args.preview) {
        return fail("preview=true 只预览不写盘；要写入目标文件夹请设 preview=false");
      }
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      if (!data.exists) return fail(`画布不存在：${relOf(target)}`);
      const scope = ["canvas", "folder", "selection"].includes(args && args.scope) ? args.scope : "canvas";
      const pool = await loadCanvasAssetPool(data.canvas, data.meta);
      const growthLog = await readGrowthLogText(target);
      const plan = planMarkdownExport(data.canvas, data.meta, {
        scope,
        folderId: args && args.folderId ? String(args.folderId) : "",
        selectedIds: Array.isArray(args && args.selectedIds) ? args.selectedIds : [],
        assets: pool,
        growthLog,
        canvasName: path.basename(target).replace(/\.canvas$/i, ""),
      });
      const preview = Boolean(args && args.preview);
      const zipBytes = preview || targetDirRaw ? null : buildZipFromPlan(plan);
      const filesMeta = plan.files.map((file) => ({
        path: file.path,
        size: file.bytes !== undefined ? file.bytes.length : Buffer.byteLength(String(file.content || ""), "utf8"),
        binary: file.bytes !== undefined,
      }));
      const fileName = `${plan.summary.canvasName}-markdown.zip`;
      const note = plan.missingAssets.length
        ? `；缺少资源 ${plan.missingAssets.length} 项（已写入 missingAssets 与 README）`
        : "";
      if (targetDirRaw) {
        const written = await writePlanFilesToFolder(plan, {
          targetDir: targetDirRaw,
          folderName: `${plan.summary.canvasName}-markdown`,
          openAfter: Boolean(args && args.openAfter),
        });
        return {
          content: [textBlock(`已写入本地文件夹 ${written.outputDir}（${written.fileCount} 个文件，${written.totalBytes} 字节）${written.openNote ? `；${written.openNote}` : ""}；Markdown 包：${plan.summary.text}${note}`)],
          structuredContent: {
            preview: false,
            written: true,
            ...written,
            fileName,
            mimeType: "application/zip",
            tree: plan.tree,
            files: filesMeta,
            missingAssets: plan.missingAssets,
            summary: plan.summary,
            sizeBytes: written.totalBytes,
            base64: "",
          },
        };
      }
      return {
        content: [textBlock(preview
          ? `Markdown 包预览：${plan.summary.text}${note}`
          : `已打包 Markdown 包 ${fileName}（${zipBytes.length} 字节）：${plan.summary.text}${note}`)],
        structuredContent: {
          preview,
          fileName,
          mimeType: "application/zip",
          tree: plan.tree,
          files: filesMeta,
          missingAssets: plan.missingAssets,
          summary: plan.summary,
          sizeBytes: zipBytes ? zipBytes.length : 0,
          base64: zipBytes ? toBase64(zipBytes) : "",
        },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_export_backup",
  {
    title: "导出结构化备份（预览 / 下载 / 写本地文件夹）",
    description: "规划结构化备份包：官方 JSON Canvas 1.0 + 完整 .meta.json + 真实 assets 字节 + 可选成长日志 + backup-manifest.json 校验清单；默认打包 ZIP 返回 base64，preview=true 只看文件树与摘要；填写 targetDir 时把同样的文件真实写入目标本地文件夹下的独立子目录（不覆盖旧导出），失败返回可读原因。",
    inputSchema: {
      canvasPath: z.string().optional().describe("画布路径，缺省用当前画布"),
      preview: z.boolean().optional().describe("true 只返回预览；默认 false 同时打包 ZIP"),
      targetDir: z.string().optional().describe("本地目标文件夹：绝对路径，或相对工作区根目录（如 exports）；填写后真实写入该文件夹下的新子目录"),
      openAfter: z.boolean().optional().describe("targetDir 写入成功后是否用系统文件管理器打开输出目录（Windows 生效；自动化环境只回路径）"),
      appToken: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const targetDirRaw = typeof (args && args.targetDir) === "string" ? args.targetDir.trim() : "";
      if (targetDirRaw) assertHostToken(args, "app_export_backup");
      if (targetDirRaw && args && args.preview) {
        return fail("preview=true 只预览不写盘；要写入目标文件夹请设 preview=false");
      }
      const target = await resolveCanvasPathReal(args && args.canvasPath);
      const data = await readCanvas(target);
      if (!data.exists) return fail(`画布不存在：${relOf(target)}`);
      const pool = await loadCanvasAssetPool(data.canvas, data.meta);
      const growthLog = await readGrowthLogText(target);
      const plan = planStructuredBackup(data.canvas, data.meta, {
        canvasName: path.basename(target).replace(/\.canvas$/i, ""),
        assets: pool,
        growthLog,
      });
      const preview = Boolean(args && args.preview);
      const zipBytes = preview || targetDirRaw ? null : buildZipFromPlan(plan);
      const filesMeta = plan.files.map((file) => ({
        path: file.path,
        size: file.bytes !== undefined ? file.bytes.length : Buffer.byteLength(String(file.content || ""), "utf8"),
        binary: file.bytes !== undefined,
      }));
      const fileName = `${plan.summary.canvasName}-backup.zip`;
      const note = plan.missingAssets.length ? `；缺少资源 ${plan.missingAssets.length} 项` : "";
      if (targetDirRaw) {
        const written = await writePlanFilesToFolder(plan, {
          targetDir: targetDirRaw,
          folderName: `${plan.summary.canvasName}-backup`,
          openAfter: Boolean(args && args.openAfter),
        });
        return {
          content: [textBlock(`已写入本地文件夹 ${written.outputDir}（${written.fileCount} 个文件，${written.totalBytes} 字节）${written.openNote ? `；${written.openNote}` : ""}；结构化备份：${plan.summary.text}${note}`)],
          structuredContent: {
            preview: false,
            written: true,
            ...written,
            fileName,
            mimeType: "application/zip",
            tree: plan.tree,
            files: filesMeta,
            missingAssets: plan.missingAssets,
            summary: plan.summary,
            manifest: plan.manifest,
            sizeBytes: written.totalBytes,
            base64: "",
          },
        };
      }
      return {
        content: [textBlock(preview
          ? `结构化备份预览：${plan.summary.text}${note}`
          : `已打包结构化备份 ${fileName}（${zipBytes.length} 字节）：${plan.summary.text}${note}`)],
        structuredContent: {
          preview,
          fileName,
          mimeType: "application/zip",
          tree: plan.tree,
          files: filesMeta,
          missingAssets: plan.missingAssets,
          summary: plan.summary,
          manifest: plan.manifest,
          sizeBytes: zipBytes ? zipBytes.length : 0,
          base64: zipBytes ? toBase64(zipBytes) : "",
        },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

registerAppTool(
  server,
  "app_restore_backup",
  {
    title: "从结构化备份恢复画布",
    description: "校验备份 ZIP（清单、校验和、坐标/尺寸/颜色/成员/连线/标注/扩展逐项差值）后落盘：默认生成新画布绝不覆盖旧文件；受保护覆盖写入需提供 expectedMtimeMs，mtime 不符立即拒绝且原文件不动。",
    inputSchema: {
      base64: z.string().describe("结构化备份 .zip 的 base64 内容"),
      canvasPath: z.string().optional().describe("目标画布路径（默认按备份名生成新画布；新画布模式遇重名自动加 -restored 后缀）"),
      mode: z.string().optional().describe("new（默认，落盘为新画布）或 overwrite（受保护覆盖写入）"),
      expectedMtimeMs: z.number().optional().describe("overwrite 模式必填：打开画布时看到的 mtimeMs"),
      appToken: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      assertHostToken(args, "app_restore_backup");
      const rawBase64 = String((args && (args.base64 || args.zipBase64)) || "").trim();
      if (!rawBase64) return fail("缺少备份文件内容（base64 为空）");
      let zipBytes;
      try {
        zipBytes = fromBase64(rawBase64);
      } catch {
        return fail("备份内容不是合法的 base64");
      }
      if (!zipBytes.length) return fail("备份内容为空");
      const report = planRestoreBackup(zipBytes);
      if (!report.ok) {
        return fail(`恢复被拒绝（原文件未动）：${report.errors.join("；") || "校验未通过"}`);
      }
      const mode = args && args.mode === "overwrite" ? "overwrite" : "new";
      const requestedRaw = args && args.canvasPath && String(args.canvasPath).trim()
        ? String(args.canvasPath).trim()
        : `${report.canvasName}.canvas`;
      const requested = /\.canvas$/i.test(requestedRaw) ? requestedRaw : `${requestedRaw}.canvas`;
      let target = await resolveCanvasPathReal(requested);
      if (mode === "overwrite") {
        const current = await statSafe(target);
        if (!current) return fail("目标画布不存在，无法受保护覆盖写入；请改用新画布模式");
        const expected = Number(args && args.expectedMtimeMs);
        if (!Number.isFinite(expected)) return fail("受保护覆盖写入必须提供 expectedMtimeMs（打开画布时的 mtimeMs）");
        if (Math.abs(current.mtimeMs - expected) > 2) {
          return fail(`目标画布已被外部改动（磁盘 mtimeMs=${current.mtimeMs}，预期 ${expected}），已拒绝恢复，原文件未动`);
        }
      } else {
        target = await pickFreshCanvasTarget(target);
      }
      const result = await withFileLock(target, async () => {
        if (mode === "overwrite") {
          const current = await statSafe(target);
          if (!current) throw new Error("目标画布在恢复前被移除，已中止且未写入任何文件");
          const expected = Number(args && args.expectedMtimeMs);
          if (Math.abs(current.mtimeMs - expected) > 2) {
            throw new Error(`目标画布已被外部改动（磁盘 mtimeMs=${current.mtimeMs}，预期 ${expected}），已拒绝恢复，原文件未动`);
          }
        } else {
          const existing = await statSafe(target);
          if (existing) throw new Error(`目标路径已存在：${relOf(target)}，已中止以免覆盖原文件`);
        }

        const restoredCanvas = JSON.parse(JSON.stringify(report.canvas));
        const pathMap = { ...report.assetMap };
        const assetsWritten = [];
        const assetsReused = [];
        const assetsRemapped = [];
        await fs.mkdir(path.join(VAULT_ROOT, "assets"), { recursive: true });
        await resolveInsideVaultRealPath(path.join(VAULT_ROOT, "assets"));
        for (const item of report.assets) {
          const itemPath = String(item.path || "");
          if (!itemPath.startsWith("assets/") || itemPath.split("/").includes("..")) {
            throw new Error(`备份包含不安全的资产路径：${itemPath}`);
          }
          const dest = await resolveInsideVaultRealPath(path.join(VAULT_ROOT, itemPath));
          const srcBytes = Buffer.from(item.bytes);
          const existing = await statSafe(dest);
          if (!existing) {
            await fs.writeFile(dest, srcBytes);
            assetsWritten.push(relOf(dest));
            continue;
          }
          const currentBytes = await fs.readFile(dest);
          if (currentBytes.length === srcBytes.length && currentBytes.equals(srcBytes)) {
            assetsReused.push(relOf(dest));
            continue;
          }
          const dir = path.dirname(dest);
          const ext = path.extname(dest);
          const stem = path.basename(dest, ext);
          let index = 1;
          let candidate = "";
          do {
            candidate = await resolveInsideVaultRealPath(path.join(dir, `${stem}-restore-${index}${ext}`));
            index += 1;
          } while (await statSafe(candidate));
          await fs.writeFile(candidate, srcBytes);
          const newRel = relOf(candidate);
          assetsWritten.push(newRel);
          assetsRemapped.push({ from: itemPath, to: newRel });
          pathMap[itemPath] = newRel;
        }
        // 同包资产重定位后同步改写画布里的 file 引用，避免恢复后卡片找不到资源。
        for (const node of restoredCanvas.nodes) {
          if (node && node.type === "file" && typeof node.file === "string" && pathMap[node.file] && pathMap[node.file] !== node.file) {
            node.file = pathMap[node.file];
          }
        }
        const written = await writeCanvas(target, restoredCanvas, report.meta, null);
        let logWritten = false;
        const logPath = logMdPathOf(target);
        if (report.log && report.log.trim()) {
          await resolveInsideVaultRealPath(logPath);
          const logStat = await statSafe(logPath);
          if (!logStat) {
            await writeFileAtomic(logPath, `${report.log.trimEnd()}\n`);
            logWritten = true;
          }
        }
        return { written, assetsWritten, assetsReused, assetsRemapped, logWritten };
      });
      const relTarget = relOf(target);
      const note = report.missingAssets.length ? `；缺资源 ${report.missingAssets.length} 项（详见 missingAssets）` : "";
      return {
        content: [textBlock(`已恢复画布 ${relTarget}：${report.counts.nodes} 节点 · ${report.counts.edges} 连线 · 逐项差值 ${report.diffs.total}${note}`)],
        structuredContent: {
          restored: true,
          mode,
          canvasPath: relTarget,
          metaPath: relOf(`${target}.meta.json`),
          mtimeMs: result.written.mtimeMs,
          counts: report.counts,
          diffs: report.diffs,
          checks: report.checks,
          missingAssets: report.missingAssets,
          warnings: report.warnings,
          assetsWritten: result.assetsWritten,
          assetsReused: result.assetsReused,
          assetsRemapped: result.assetsRemapped,
          logWritten: result.logWritten,
          report: {
            ok: report.ok,
            errors: report.errors,
            warnings: report.warnings,
            diffs: report.diffs,
            counts: report.counts,
            missingAssets: report.missingAssets,
          },
        },
      };
    } catch (err) {
      return fail(err.message || String(err));
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[canvas-mvp] 已启动｜根目录 ${VAULT_ROOT}｜日志 ${LOG_PATH}`);
