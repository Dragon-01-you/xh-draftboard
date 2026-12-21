/**
 * V09 导出与备份纯函数模块：零 React、零 DOM、零磁盘依赖，Node 与浏览器共用。
 *
 * 两条出口：
 * 1. Markdown 包（给人和普通编辑器）：镜像文件夹目录、YAML frontmatter、assets/ 与 blueprints/ 相对链接、
 *    harness.md（问题壳扩展含跳过项）、README.md 与缺资源清单；
 * 2. 结构化备份（给画布完整恢复）：官方 JSON Canvas 1.0 + 完整侧车 meta + assets/ + 可选成长日志 + 校验清单。
 *
 * 打包采用纯 JS 实现的标准 ZIP（STORE 零压缩 + CRC32 校验 + UTF-8 文件名标记 bit 11），
 * 不引入任何 npm 依赖；解包同时兼容 STORE 与 DEFLATE（纯 JS 展开），校验失败一律报错，绝不静默吞数据。
 */

import { cleanStandardCanvas, reconcileMeta } from "./canvas-store.js";
import { extractBlueprintSvg, sanitizeBlueprintSvg } from "./blueprint.js";
import {
  HARNESS_KEY,
  HARNESS_MODES,
  evaluateMasteryLevel,
  hasUnclarifiedSkip,
  readHarnessExtension,
  skipLabelForGate,
  skippedStampsOf,
  validateActionGate,
  validateDecisionGate,
  validateEvidenceGate,
} from "./harness-shell.js";

// ---------------------------------------------------------------------------
// 字节与文本小工具
// ---------------------------------------------------------------------------

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8");

function toBytes(input) {
  if (input == null) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === "string") return UTF8_ENCODER.encode(input);
  if (Array.isArray(input)) return Uint8Array.from(input);
  return new Uint8Array(0);
}

function copyBytes(input) {
  const src = toBytes(input);
  const out = new Uint8Array(src.length);
  out.set(src);
  return out;
}

function utf8Bytes(text) {
  return UTF8_ENCODER.encode(String(text == null ? "" : text));
}

function utf8Text(bytes) {
  return UTF8_DECODER.decode(toBytes(bytes));
}

function base64Of(bytes) {
  const src = toBytes(bytes);
  if (typeof Buffer !== "undefined") return Buffer.from(src).toString("base64");
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < src.length; i += chunk) {
    binary += String.fromCharCode.apply(null, src.subarray(i, Math.min(src.length, i + chunk)));
  }
  return btoa(binary);
}

function bytesOfBase64(raw) {
  const text = String(raw || "").replace(/^data:[^;]*(;charset=[^;]+)?;base64,/i, "");
  if (!text) return new Uint8Array(0);
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"));
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------------------
// CRC32（IEEE 802.3 标准多项式 0xEDB88320）
// ---------------------------------------------------------------------------

let CRC32_TABLE = null;

function crc32Table() {
  if (CRC32_TABLE) return CRC32_TABLE;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  CRC32_TABLE = table;
  return table;
}

/** 计算 CRC32，返回无符号 32 位整数。 */
export function crc32(input) {
  const bytes = toBytes(input);
  const table = crc32Table();
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function crc32Hex(input) {
  return crc32(input).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------------------
// 标准 ZIP 编码 / 解码
// ---------------------------------------------------------------------------

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;
const ZIP_DOS_DATE_1980 = 0x0021;
const ZIP_DOS_TIME_ZERO = 0x0000;
const ZIP_MAX_U32 = 0xFFFFFFFF;
const ZIP_MAX_U16 = 0xFFFF;

/** 规范化 ZIP 内路径：统一斜杠、去前导斜杠与 ./，拒绝 ../ 穿越与空路径。 */
export function normalizeZipPath(raw) {
  const source = String(raw == null ? "" : raw).replace(/\\/g, "/").trim();
  if (!source) throw new Error("ZIP 路径不能为空");
  const isDir = source.endsWith("/");
  const parts = source.split("/");
  const safe = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") throw new Error(`ZIP 路径不允许穿越上级目录：${source}`);
    if (part.includes("\0")) throw new Error(`ZIP 路径包含非法空字符：${source}`);
    safe.push(part);
  }
  if (!safe.length) throw new Error("ZIP 路径清洗后为空");
  return `${safe.join("/")}${isDir ? "/" : ""}`;
}

function writeU16(view, offset, value) {
  view.setUint16(offset, value & 0xFFFF, true);
}

function writeU32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

function readU16(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8)) & 0xFFFF;
}

function readU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function concatChunks(chunks, total) {
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

/**
 * 构建标准 ZIP（STORE 无压缩，method 0）：本地文件头 + 中央目录 + EOCD。
 * entries: [{ path, bytes }]，bytes 支持 Uint8Array / ArrayBuffer / 字符串（按 UTF-8）。
 * 文件名一律带 UTF-8 标记 bit 11，中文与空格不乱码；写入前清洗路径并挡住 ../ 穿越。
 */
export function buildZip(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length > ZIP_MAX_U16) throw new Error("ZIP 条目超过 65535 个，标准 ZIP 不支持（未启用 ZIP64）");
  const localChunks = [];
  const centralChunks = [];
  const records = [];
  let offset = 0;

  for (const item of list) {
    const path = normalizeZipPath(item && item.path);
    const nameBytes = utf8Bytes(path);
    if (nameBytes.length > ZIP_MAX_U16) throw new Error(`ZIP 条目路径过长：${path}`);
    const isDir = path.endsWith("/");
    const data = isDir ? new Uint8Array(0) : copyBytes(item && (item.bytes !== undefined ? item.bytes : item.content));
    if (data.length > ZIP_MAX_U32) throw new Error(`ZIP 条目超过 4 GiB 上限：${path}`);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    writeU32(lv, 0, SIG_LOCAL);
    writeU16(lv, 4, 20);
    writeU16(lv, 6, ZIP_FLAG_UTF8);
    writeU16(lv, 8, ZIP_METHOD_STORE);
    writeU16(lv, 10, ZIP_DOS_TIME_ZERO);
    writeU16(lv, 12, ZIP_DOS_DATE_1980);
    writeU32(lv, 14, crc);
    writeU32(lv, 18, data.length);
    writeU32(lv, 22, data.length);
    writeU16(lv, 26, nameBytes.length);
    writeU16(lv, 28, 0);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localChunks.push(local);
    records.push({ path, nameBytes, crc, size: data.length, offset, isDir });
    offset += local.length;
  }

  let centralSize = 0;
  for (const record of records) {
    const central = new Uint8Array(46 + record.nameBytes.length);
    const cv = new DataView(central.buffer);
    writeU32(cv, 0, SIG_CENTRAL);
    writeU16(cv, 4, 20);
    writeU16(cv, 6, 20);
    writeU16(cv, 8, ZIP_FLAG_UTF8);
    writeU16(cv, 10, ZIP_METHOD_STORE);
    writeU16(cv, 12, ZIP_DOS_TIME_ZERO);
    writeU16(cv, 14, ZIP_DOS_DATE_1980);
    writeU32(cv, 16, record.crc);
    writeU32(cv, 20, record.size);
    writeU32(cv, 24, record.size);
    writeU16(cv, 28, record.nameBytes.length);
    writeU16(cv, 30, 0);
    writeU16(cv, 32, 0);
    writeU16(cv, 34, 0);
    writeU16(cv, 36, 0);
    writeU32(cv, 38, record.isDir ? 0x10 : 0);
    writeU32(cv, 42, record.offset);
    central.set(record.nameBytes, 46);
    centralChunks.push(central);
    centralSize += central.length;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  writeU32(ev, 0, SIG_EOCD);
  writeU16(ev, 4, 0);
  writeU16(ev, 6, 0);
  writeU16(ev, 8, records.length);
  writeU16(ev, 10, records.length);
  writeU32(ev, 12, centralSize);
  writeU32(ev, 16, offset);
  writeU16(ev, 20, 0);

  return concatChunks([...localChunks, ...centralChunks, eocd], offset + centralSize + 22);
}

// —— 纯 JS DEFLATE 解压（RFC 1951），供读取系统压缩工具生成的备份包 ——

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildHuffman(lengths) {
  let maxBits = 0;
  for (const len of lengths) if (len > maxBits) maxBits = len;
  if (maxBits === 0) {
    return { counts: new Uint16Array(1), symbols: [], maxBits: 0 };
  }
  const counts = new Uint16Array(maxBits + 1);
  for (const len of lengths) if (len > 0) counts[len] += 1;
  const symbols = [];
  for (let len = 1; len <= maxBits; len += 1) {
    for (let sym = 0; sym < lengths.length; sym += 1) {
      if (lengths[sym] === len) symbols.push(sym);
    }
  }
  return { counts, symbols, maxBits };
}

function inflateRaw(srcInput) {
  const src = toBytes(srcInput);
  let bytePos = 0;
  let bitBuf = 0;
  let bitCnt = 0;
  const out = [];

  const need = (n) => {
    while (bitCnt < n) {
      if (bytePos >= src.length) throw new Error("DEFLATE 数据不完整");
      bitBuf |= src[bytePos] << bitCnt;
      bytePos += 1;
      bitCnt += 8;
    }
  };
  const takeBits = (n) => {
    if (!n) return 0;
    need(n);
    const value = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return value;
  };
  const alignByte = () => {
    bitBuf = 0;
    bitCnt = 0;
  };
  const decodeSym = (tree) => {
    if (!tree.maxBits) throw new Error("DEFLATE 哈夫曼表为空");
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= tree.maxBits; len += 1) {
      code |= takeBits(1);
      const count = tree.counts[len] || 0;
      if (code - count < first) return tree.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("DEFLATE 哈夫曼解码失败");
  };

  let fixedLit = null;
  let fixedDist = null;
  const fixedTables = () => {
    if (!fixedLit) {
      const litLengths = new Array(288);
      for (let i = 0; i < 144; i += 1) litLengths[i] = 8;
      for (let i = 144; i < 256; i += 1) litLengths[i] = 9;
      for (let i = 256; i < 280; i += 1) litLengths[i] = 7;
      for (let i = 280; i < 288; i += 1) litLengths[i] = 8;
      fixedLit = buildHuffman(litLengths);
      fixedDist = buildHuffman(new Array(32).fill(5));
    }
    return { lit: fixedLit, dist: fixedDist };
  };

  const inflateBlock = (litTree, distTree) => {
    for (;;) {
      const sym = decodeSym(litTree);
      if (sym < 256) {
        out.push(sym);
      } else if (sym === 256) {
        return;
      } else {
        const lenIdx = sym - 257;
        if (lenIdx >= LENGTH_BASE.length) throw new Error("DEFLATE 长度符号非法");
        const length = LENGTH_BASE[lenIdx] + takeBits(LENGTH_EXTRA[lenIdx]);
        const distSym = decodeSym(distTree);
        if (distSym >= DIST_BASE.length) throw new Error("DEFLATE 距离符号非法");
        const dist = DIST_BASE[distSym] + takeBits(DIST_EXTRA[distSym]);
        if (dist > out.length) throw new Error("DEFLATE 回溯距离越界");
        for (let i = 0; i < length; i += 1) out.push(out[out.length - dist]);
      }
    }
  };

  let last = 0;
  while (!last) {
    last = takeBits(1);
    const type = takeBits(2);
    if (type === 0) {
      alignByte();
      if (bytePos + 4 > src.length) throw new Error("DEFLATE 存储块头不完整");
      const len = readU16(src, bytePos);
      const nlen = readU16(src, bytePos + 2);
      bytePos += 4;
      if ((len ^ 0xFFFF) !== nlen) throw new Error("DEFLATE 存储块长度校验失败");
      if (bytePos + len > src.length) throw new Error("DEFLATE 存储块数据不完整");
      for (let i = 0; i < len; i += 1) out.push(src[bytePos + i]);
      bytePos += len;
    } else if (type === 1) {
      const tables = fixedTables();
      inflateBlock(tables.lit, tables.dist);
    } else if (type === 2) {
      const hlit = takeBits(5) + 257;
      const hdist = takeBits(5) + 1;
      const hclen = takeBits(4) + 4;
      if (hlit > 286 || hdist > 30) throw new Error("DEFLATE 动态表尺寸非法");
      const codeLengths = new Array(19).fill(0);
      for (let i = 0; i < hclen; i += 1) codeLengths[CODE_LENGTH_ORDER[i]] = takeBits(3);
      const codeTree = buildHuffman(codeLengths);
      const lengths = [];
      const total = hlit + hdist;
      while (lengths.length < total) {
        const sym = decodeSym(codeTree);
        if (sym < 16) {
          lengths.push(sym);
        } else if (sym === 16) {
          if (!lengths.length) throw new Error("DEFLATE 重复码缺少前值");
          const prev = lengths[lengths.length - 1];
          const repeat = 3 + takeBits(2);
          for (let i = 0; i < repeat; i += 1) lengths.push(prev);
        } else if (sym === 17) {
          const repeat = 3 + takeBits(3);
          for (let i = 0; i < repeat; i += 1) lengths.push(0);
        } else if (sym === 18) {
          const repeat = 11 + takeBits(7);
          for (let i = 0; i < repeat; i += 1) lengths.push(0);
        } else {
          throw new Error("DEFLATE 码长符号非法");
        }
      }
      if (lengths.length !== total) throw new Error("DEFLATE 动态表码长数量不符");
      const litLengths = lengths.slice(0, hlit);
      const distLengths = lengths.slice(hlit);
      const litTree = buildHuffman(litLengths);
      const distTree = buildHuffman(distLengths);
      inflateBlock(litTree, distTree);
    } else {
      throw new Error("DEFLATE 块类型非法");
    }
  }
  return Uint8Array.from(out);
}

/**
 * 解析 ZIP，返回 { path, bytes }[]。
 * 校验 EOCD、中央目录、本地文件头、大小与 CRC32；路径含 ../ 或校验失败一律抛错，绝不静默放行。
 */
export function parseZip(input) {
  const bytes = toBytes(input);
  if (bytes.length < 22) throw new Error("不是有效的 ZIP：文件过短");
  const minPos = Math.max(0, bytes.length - 22 - 0xFFFF);
  let eocd = -1;
  for (let pos = bytes.length - 22; pos >= minPos; pos -= 1) {
    if (readU32(bytes, pos) === SIG_EOCD) {
      const commentLen = readU16(bytes, pos + 20);
      if (pos + 22 + commentLen === bytes.length) {
        eocd = pos;
        break;
      }
      if (eocd < 0 && pos + 22 + commentLen <= bytes.length) eocd = pos;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP：找不到结束记录（EOCD）");
  const diskNo = readU16(bytes, eocd + 4);
  const cdDisk = readU16(bytes, eocd + 6);
  if (diskNo !== 0 || cdDisk !== 0) throw new Error("不支持分卷 ZIP");
  const total = readU16(bytes, eocd + 10);
  const cdSize = readU32(bytes, eocd + 12);
  const cdOffset = readU32(bytes, eocd + 16);
  if (cdOffset + cdSize > bytes.length) throw new Error("ZIP 中央目录越界");
  if (total === 0xFFFF || cdSize === ZIP_MAX_U32 || cdOffset === ZIP_MAX_U32) {
    throw new Error("不支持 ZIP64 格式");
  }

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (pos + 46 > cdOffset + cdSize) throw new Error("ZIP 中央目录条目不完整");
    if (readU32(bytes, pos) !== SIG_CENTRAL) throw new Error("ZIP 中央目录签名损坏");
    const flags = readU16(bytes, pos + 8);
    const method = readU16(bytes, pos + 10);
    const crc = readU32(bytes, pos + 16);
    const compSize = readU32(bytes, pos + 20);
    const uncompSize = readU32(bytes, pos + 24);
    const nameLen = readU16(bytes, pos + 28);
    const extraLen = readU16(bytes, pos + 30);
    const commentLen = readU16(bytes, pos + 32);
    const localOffset = readU32(bytes, pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > bytes.length) {
      throw new Error("ZIP 中央目录文件名越界");
    }
    const rawName = utf8Text(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const path = normalizeZipPath(rawName);
    pos += 46 + nameLen + extraLen + commentLen;
    if (path.endsWith("/")) continue;

    if (localOffset + 30 > bytes.length) throw new Error(`ZIP 本地文件头越界：${path}`);
    if (readU32(bytes, localOffset) !== SIG_LOCAL) throw new Error(`ZIP 本地文件头签名损坏：${path}`);
    const localNameLen = readU16(bytes, localOffset + 26);
    const localExtraLen = readU16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) throw new Error(`ZIP 文件数据越界：${path}`);
    const compressed = bytes.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === ZIP_METHOD_STORE) {
      data = copyBytes(compressed);
    } else if (method === ZIP_METHOD_DEFLATE) {
      data = inflateRaw(compressed);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式（${method}）：${path}`);
    }
    if (data.length !== uncompSize) {
      throw new Error(`ZIP 文件大小校验失败：${path}（声明 ${uncompSize}，实际 ${data.length}）`);
    }
    if (crc32(data) !== crc) {
      throw new Error(`ZIP CRC32 校验失败：${path}`);
    }
    entries.push({ path, bytes: data, flags, method });
  }
  return entries;
}

/** 把导出规划里的 files（content 文本或 bytes 二进制）打包成 ZIP。 */
export function buildZipFromPlan(plan) {
  const files = Array.isArray(plan)
    ? plan
    : (plan && Array.isArray(plan.files) ? plan.files : []);
  return buildZip(files.map((file) => ({
    path: file.path,
    bytes: file.bytes !== undefined ? file.bytes : utf8Bytes(file.content || ""),
  })));
}

// ---------------------------------------------------------------------------
// 文件名清洗、防重名与 YAML
// ---------------------------------------------------------------------------

const BANNED_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function trimNameEdges(text) {
  return String(text || "")
    .replace(/^[\s.]+/, "")
    .replace(/[\s.]+$/, "");
}

/**
 * 清洗单个文件名主干（不含目录）：保留中文与空格，替换斜杠、冒号、问号、星号等非法字符；
 * 兜底空标题，限制 48 字，避开 Windows 保留名；绝不产出 ../ 或带目录成分的名字。
 */
export function sanitizeFileStem(input, fallback = "未命名") {
  let text = String(input == null ? "" : input).normalize("NFKC");
  text = text.replace(BANNED_NAME_CHARS, "-");
  text = text.replace(/\s+/g, " ").replace(/-+/g, "-");
  text = trimNameEdges(text);
  // 连续点号（含 ..）收成单个连字符，永远不出现上级目录写法。
  text = text.replace(/\.{2,}/g, "-");
  text = trimNameEdges(text);
  if (!text) text = String(fallback || "未命名").replace(BANNED_NAME_CHARS, "-").replace(/\.{2,}/g, "-");
  text = trimNameEdges(text) || "未命名";
  if (WINDOWS_RESERVED.test(text)) text = `${text}-item`;
  if (text.length > 48) text = trimNameEdges(text.slice(0, 48)) || "未命名";
  return text;
}

function shortIdOf(rawId) {
  const cleaned = String(rawId == null ? "" : rawId).replace(/[^0-9a-zA-Z\u4e00-\u9fa5]/g, "");
  if (!cleaned) return "x";
  return cleaned.length <= 4 ? cleaned : cleaned.slice(-4);
}

function uniqueStem(stem, id, used) {
  const base = sanitizeFileStem(stem, "未命名");
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const suffix = shortIdOf(id);
  let candidate = `${base}-${suffix}`;
  let guard = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}-${guard}`;
    guard += 1;
  }
  used.add(candidate);
  return candidate;
}

function yamlScalar(value) {
  if (value == null) return '""';
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map((item) => yamlScalar(item)).join(", ")}]`;
  const text = String(value);
  if (text === "") return '""';
  const plain = /^[A-Za-z0-9\u4e00-\u9fa5_./-]+$/.test(text)
    && !/^(true|false|null|yes|no|on|off)$/i.test(text)
    && !/^-?\d+(\.\d+)?$/.test(text);
  return plain ? text : JSON.stringify(text);
}

function frontMatter(fields) {
  const lines = ["---"];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    lines.push(`${key}: ${yamlScalar(value)}`);
  }
  lines.push("---");
  return lines.join("\n");
}

function mdLinkTarget(target) {
  // Obsidian 识别的标准 Markdown 相对链接：统一正斜杠，空格与括号转成百分号编码，避免 <...> 在不同编辑器里失效。
  const text = String(target || "").replace(/\\/g, "/");
  return text
    .replace(/ /g, "%20")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E");
}

function oneLine(text, limit = 80) {
  const flat = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function stripMarkdownInline(text) {
  return String(text || "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^>\s?/, "")
    .trim();
}

// ---------------------------------------------------------------------------
// 资源池与引用收集
// ---------------------------------------------------------------------------

function normalizeLookupKey(raw) {
  let text = String(raw == null ? "" : raw).replace(/\\/g, "/").trim();
  text = text.replace(/^\.\/+/, "").replace(/^\/+/, "").replace(/\/+/g, "/");
  return text;
}

function basenameOf(filePath) {
  const parts = normalizeLookupKey(filePath).split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

function assetValueBytes(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return copyBytes(value);
  }
  if (typeof value === "string") return utf8Bytes(value);
  if (typeof value === "object") {
    if (value.missing === true) return null;
    if (value.bytes !== undefined && value.bytes !== null) return copyBytes(value.bytes);
    if (typeof value.base64 === "string") return bytesOfBase64(value.base64);
  }
  return null;
}

/** 把外部传入的 assets（Map / 数组 / 普通对象）整理成统一查找表：key → Uint8Array | null。 */
function buildAssetPool(assets) {
  const pool = new Map();
  const put = (rawPath, value) => {
    const key = normalizeLookupKey(rawPath);
    if (!key) return;
    pool.set(key, assetValueBytes(value));
  };
  if (!assets) {
    // 空池：需要资源的卡片都会进入缺资源清单。
  } else if (assets instanceof Map) {
    for (const [key, value] of assets.entries()) put(key, value);
  } else if (Array.isArray(assets)) {
    for (const item of assets) {
      if (!item || typeof item !== "object") continue;
      const key = item.path || item.filePath || item.file || item.name || "";
      put(key, item);
    }
  } else if (typeof assets === "object") {
    for (const [key, value] of Object.entries(assets)) put(key, value);
  }
  return pool;
}

function lookupAssetBytes(pool, filePath) {
  const key = normalizeLookupKey(filePath);
  if (!key) return { key: "", bytes: null };
  if (pool.has(key)) return { key, bytes: pool.get(key) };
  if (!key.startsWith("assets/") && pool.has(`assets/${key}`)) {
    return { key: `assets/${key}`, bytes: pool.get(`assets/${key}`) };
  }
  const base = basenameOf(key);
  for (const [poolKey, poolBytes] of pool.entries()) {
    if (basenameOf(poolKey) === base) return { key: poolKey, bytes: poolBytes };
  }
  return { key, bytes: null };
}

function isExternalUrl(value) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(String(value || "").trim());
}

/** 收集正文里以 assets/ 开头的本地 Markdown 链接目标。 */
function localAssetRefsInText(text) {
  const out = [];
  const source = String(text || "");
  const re = /!?\[[^\]]*\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/g;
  let match = re.exec(source);
  while (match) {
    const target = String(match[1] || "").trim();
    if (target && !isExternalUrl(target) && !target.startsWith("#")) {
      const clean = target.replace(/^\.\//, "");
      if (clean.startsWith("assets/")) out.push(clean);
    }
    match = re.exec(source);
  }
  return out;
}

function assetRefsOfCanvas(canvasObj, metaObj) {
  const canvas = canvasObj && typeof canvasObj === "object" ? canvasObj : {};
  const nodesMeta = metaObj && metaObj.nodesMeta && typeof metaObj.nodesMeta === "object" ? metaObj.nodesMeta : {};
  const refs = [];
  const seen = new Set();
  const add = (ref) => {
    const key = normalizeLookupKey(ref);
    if (!key || isExternalUrl(key) || key.startsWith("#")) return;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(key);
  };
  for (const node of Array.isArray(canvas.nodes) ? canvas.nodes : []) {
    if (!node || typeof node !== "object") continue;
    if (node.type === "file" && typeof node.file === "string" && node.file.trim()) {
      add(node.file);
    }
    if (node.type === "text") {
      for (const ref of localAssetRefsInText(node.text)) add(ref);
    }
  }
  // 附件型扩展或 meta 里若声明了资源路径，也一并列入（只认 assets/ 或文件节点常见形态）。
  const entryList = Object.values(nodesMeta);
  for (const entry of entryList) {
    if (entry && typeof entry.file === "string" && entry.file.trim()) add(entry.file);
  }
  return refs;
}

/** 服务端用：列出画布引用的全部资源路径（文件节点 + 正文中的 assets/ 链接）。 */
export function collectReferencedAssetPaths(canvasObj, metaObj) {
  return assetRefsOfCanvas(canvasObj, metaObj);
}

// ---------------------------------------------------------------------------
// Markdown 包规划
// ---------------------------------------------------------------------------

function nodeTitleOf(node, entry) {
  const metaTitle = entry && typeof entry.title === "string" ? entry.title.trim() : "";
  if (metaTitle) return metaTitle;
  if (node.type === "group") return String(node.label || "").trim();
  if (node.type === "file") return basenameOf(node.file);
  if (node.type === "link") return String(node.url || "").trim();
  const text = String(node.text || "");
  const heading = text.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m);
  if (heading) return stripMarkdownInline(heading[1]);
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
  return stripMarkdownInline(firstLine);
}

function nodeTagsOf(node, entry, options) {
  const tags = [];
  const push = (tag) => {
    const clean = String(tag || "").trim();
    if (clean && !tags.includes(clean)) tags.push(clean);
  };
  if (entry && Array.isArray(entry.tags)) for (const tag of entry.tags) push(tag);
  if (options.isFolder) push("folder");
  if (options.isBlueprint) push("blueprint");
  if (node.type === "file") push("media");
  if (node.type === "group") push("group");
  if (node.type === "link") push("link");
  if (entry && typeof entry.role === "string" && entry.role) push(entry.role);
  return tags;
}

function buildHarnessMarkdown(canvasObj, metaObj, explicitHarness) {
  const source = explicitHarness !== undefined && explicitHarness !== null
    ? { extensions: { [HARNESS_KEY]: explicitHarness } }
    : metaObj;
  const ext = readHarnessExtension(source) || readHarnessExtension(
    metaObj && metaObj[HARNESS_KEY] ? { extensions: { [HARNESS_KEY]: metaObj[HARNESS_KEY] } } : null,
  );
  if (!ext) return "";
  const nodes = Array.isArray(canvasObj && canvasObj.nodes) ? canvasObj.nodes : [];
  const nodesMeta = metaObj && metaObj.nodesMeta && typeof metaObj.nodesMeta === "object" ? metaObj.nodesMeta : {};
  const problemNode = nodes.find((node) => {
    const entry = nodesMeta[node.id];
    return node && node.type === "text" && entry && entry.role === "problem";
  }) || null;
  const problemTitle = problemNode ? (nodeTitleOf(problemNode, nodesMeta[problemNode.id]) || "问题卡") : "";
  const modeLabel = { light: "轻量", standard: "标准", deep: "深度" }[ext.mode] || ext.mode;
  const stageById = new Map(ext.stages.map((stage) => [stage.id, stage]));
  const currentStage = stageById.get(ext.currentStage) || ext.stages[0] || null;
  const unclarified = hasUnclarifiedSkip(ext);
  const lines = [];
  lines.push(frontMatter({
    type: "harness",
    mode: ext.mode,
    currentStage: ext.currentStage,
    version: ext.version,
    updatedAt: ext.updatedAt || "",
  }));
  lines.push("");
  lines.push("# 问题壳（problem-harness）");
  lines.push("");
  lines.push("## 问题定义");
  lines.push("");
  if (problemNode) {
    lines.push(`- 问题卡：${problemTitle || "（未命名）"}（id：${problemNode.id}）`);
    const body = String(problemNode.text || "").trim();
    lines.push("");
    lines.push("> " + (body ? body.split(/\r?\n/).join("\n> ") : "（问题卡正文为空）"));
  } else {
    lines.push("- 本画布暂未找到问题卡（role: problem）");
  }
  lines.push("");
  lines.push("## 模式与阶段");
  lines.push("");
  lines.push(`- 模式：${ext.mode}（${modeLabel}）`);
  lines.push(`- 当前阶段：${currentStage ? `${currentStage.label}（${currentStage.id}）` : "无"}`);
  lines.push(`- 阶段总数：${ext.stages.length}`);
  lines.push("");
  lines.push("| 阶段 | 名称 | 类型 | 当前 |");
  lines.push("| --- | --- | --- | --- |");
  for (const stage of ext.stages) {
    lines.push(`| ${stage.id} | ${stage.label} | ${stage.kind || "-"} | ${stage.id === ext.currentStage ? "是" : ""} |`);
  }
  lines.push("");
  lines.push("## 关卡状态");
  lines.push("");
  if (!ext.gates.length) {
    lines.push("- 无");
  } else {
    for (const gate of ext.gates) {
      const stage = stageById.get(gate.stageId) || null;
      const answer = ext.clarifyAnswers && typeof ext.clarifyAnswers[gate.id] === "string"
        ? ext.clarifyAnswers[gate.id]
        : "";
      const parts = [
        `- [${gate.status}] ${gate.label}（id：${gate.id}）`,
        `阶段：${stage ? stage.label : gate.stageId || "首阶段"}`,
        `必填：${gate.required === false ? "否" : "是"}`,
      ];
      if (gate.prompt) parts.push(`提示：${oneLine(gate.prompt, 120)}`);
      if (answer) parts.push(`回答：${oneLine(answer, 160)}`);
      lines.push(parts.join(" · "));
    }
  }
  lines.push("");
  lines.push("## 跳过项");
  lines.push("");
  const skippedLines = [];
  for (const item of ext.skipped || []) {
    const stage = stageById.get(item.stageId) || null;
    const gate = ext.gates.find((entry) => entry.id === item.gateId) || null;
    const bits = [];
    if (stage) bits.push(`阶段「${stage.label}」（${stage.id}）`);
    else if (item.stageId) bits.push(`阶段 ${item.stageId}`);
    if (gate) bits.push(`关卡「${gate.label}」（${gate.id}）`);
    else if (item.gateId) bits.push(`关卡 ${item.gateId}`);
    if (item.reason) bits.push(`原因：${oneLine(item.reason, 120)}`);
    if (item.at) bits.push(`时间：${item.at}`);
    const label = item.label || (gate ? skipLabelForGate(ext, gate) : "") || (stage && stage.kind === "clarify" ? "未澄清" : "");
    if (label) bits.push(`印章：${label}`);
    skippedLines.push(`- ${bits.join(" · ")}`);
  }
  for (const gate of ext.gates) {
    if (gate.status !== "skipped") continue;
    const already = (ext.skipped || []).some((item) => item.gateId === gate.id);
    if (already) continue;
    const stage = stageById.get(gate.stageId) || null;
    const label = skipLabelForGate(ext, gate);
    skippedLines.push(`- 关卡「${gate.label}」（${gate.id}）· 状态 skipped${label ? ` · 印章：${label}` : ""}`);
  }
  const stamps = skippedStampsOf(ext);
  const stampLabels = [];
  for (const stamp of stamps) {
    if (stamp.label && !stampLabels.includes(stamp.label)) stampLabels.push(stamp.label);
  }
  if (skippedLines.length) {
    lines.push(...skippedLines);
    lines.push("");
    lines.push(`- 未澄清印章：${unclarified ? "已触发（保留「未澄清」痕迹，供 V12 复用）" : "未触发"}`);
  } else {
    lines.push("- 无（所有关卡均未跳过）");
    lines.push("");
    lines.push(`- 未澄清印章：${unclarified ? "已触发" : "未触发"}`);
  }
  lines.push(`- 跳过印章：${stampLabels.length ? stampLabels.join("、") : "无"}`);
  const answers = Object.entries(ext.clarifyAnswers || {});
  lines.push("");
  lines.push("## 澄清回答");
  lines.push("");
  if (!answers.length) {
    lines.push("- 无");
  } else {
    for (const [gateId, answer] of answers) {
      lines.push(`- ${gateId}：${oneLine(answer, 240)}`);
    }
  }
  lines.push("");
  lines.push("## 证据（事实 / 假设分离）");
  lines.push("");
  const evidenceCheck = validateEvidenceGate(ext);
  if (!ext.evidence.length) {
    lines.push("- 无");
  } else {
    for (const item of ext.evidence) {
      const kindLabel = item.kind === "fact" ? "事实" : (item.kind === "assumption" ? "假设" : "未标注");
      const bits = [
        kindLabel,
        oneLine(item.claim || "（未填写主张）", 200),
        `来源：${item.source ? oneLine(item.source, 140) : "无"}`,
        `来源方：${item.origin === "ai-draft" ? "AI 草稿" : "本人"}`,
      ];
      if (item.origin === "ai-draft") bits.push(item.verified === true ? "已人工核实" : "待确认");
      lines.push(`- ${bits.join(" · ")}`);
    }
  }
  lines.push(`- 证据关：${evidenceCheck.ok ? "通过" : `未通过（${evidenceCheck.missing.join("；")}）`}`);
  lines.push("");
  lines.push("## 方案取舍");
  lines.push("");
  if (!ext.options.length) {
    lines.push("- 无");
  } else {
    if (ext.simple) lines.push("- 简单事实题：是（不强制拆方案）");
    for (const option of ext.options) {
      const selected = ext.selectedOptionId && option.id === ext.selectedOptionId;
      const bits = [
        `方案「${oneLine(option.title || "（未命名）", 80)}」（${option.id}）${selected ? " · 已选" : ""}`,
        `代价：${option.cost ? oneLine(option.cost, 120) : "（缺）"}`,
        `风险：${option.risk ? oneLine(option.risk, 120) : "（缺）"}`,
        `反例：${option.counterexample ? oneLine(option.counterexample, 120) : "（缺）"}`,
        `什么情况下改主意：${option.changeMindWhen ? oneLine(option.changeMindWhen, 120) : "（缺）"}`,
      ];
      lines.push(`- ${bits.join(" · ")}`);
    }
  }
  if (ext.selectedOptionId) lines.push(`- 选中方案：${ext.selectedOptionId}`);
  lines.push(`- 简单事实题：${ext.simple ? "是" : "否"}`);
  const decisionCheck = validateDecisionGate(ext);
  lines.push(`- 取舍关：${decisionCheck.simple ? "简单事实题放行" : (decisionCheck.ok ? "通过" : `未通过（${decisionCheck.missing.join("；")}）`)}`);
  lines.push("");
  lines.push("## 下一步行动");
  lines.push("");
  if (!ext.nextAction) {
    lines.push("- 无");
  } else {
    const action = ext.nextAction;
    lines.push(`- 步骤：${oneLine(action.step || "（缺）", 200)}`);
    lines.push(`- 预计时长：${action.durationMinutes === null || action.durationMinutes === undefined ? "（缺）" : `${action.durationMinutes} 分钟`}`);
    lines.push(`- 完成判据：${oneLine(action.doneCriteria || "（缺）", 200)}`);
    lines.push(`- 已完成：${action.completed === true ? "是" : "否"}`);
    if (action.realResult) lines.push(`- 真实结果：${oneLine(action.realResult, 240)}`);
  }
  const actionCheck = validateActionGate(ext);
  lines.push(`- 行动关：${actionCheck.ok ? "通过" : `未通过（${actionCheck.missing.join("；")}）`}`);
  lines.push("");
  lines.push("## 复盘卡与学会等级");
  lines.push("");
  const mastery = evaluateMasteryLevel(ext);
  if (!ext.reviewCard) {
    lines.push("- 四段可复用卡：无");
  } else {
    const card = ext.reviewCard;
    const authorLabel = card.author === "human"
      ? "本人写"
      : (card.author === "ai-draft" ? "AI 草稿（不算本人写齐）" : (card.confirmedByHuman ? "本人确认" : "未注明作者"));
    lines.push(`- 作者：${authorLabel}`);
    lines.push(`- 问题：${oneLine(card.problem || "（缺）", 240)}`);
    lines.push(`- 机理：${oneLine(card.mechanism || "（缺）", 240)}`);
    lines.push(`- 步骤：${oneLine(card.steps || "（缺）", 240)}`);
    lines.push(`- 边界：${oneLine(card.boundary || "（缺）", 240)}`);
  }
  if (ext.teachBack) {
    const teach = ext.teachBack;
    const bits = [`教别人 / 迁移：${teach.done ? "已完成" : "未完成"}`];
    if (teach.summary) bits.push(`说明：${oneLine(teach.summary, 200)}`);
    if (teach.transferredTo) bits.push(`迁移到：${oneLine(teach.transferredTo, 160)}`);
    if (teach.at) bits.push(`时间：${teach.at}`);
    lines.push(`- ${bits.join(" · ")}`);
  } else {
    lines.push("- 教别人 / 迁移：无");
  }
  lines.push(`- 学会等级：${mastery.label}（${mastery.learned ? "已学会" : "未到 L3，不显示已学会"}）`);
  lines.push(`- 缺项：${mastery.missing.length ? mastery.missing.join("；") : "无"}`);
  lines.push("");
  return lines.join("\n");
}

function folderBodyOf(folderNode, entry, folderTitle, memberLinks) {
  const color = String((entry && entry.color) || folderNode.color || "").trim();
  const icon = String((entry && entry.folderIcon) || "").trim();
  const lines = [];
  lines.push(`# ${folderTitle}`);
  lines.push("");
  lines.push(`- 颜色：${color || "无"}`);
  lines.push(`- 图标：${icon || "标准"}`);
  lines.push(`- 成员：${memberLinks.length} 项`);
  lines.push("");
  lines.push("## 成员清单");
  lines.push("");
  if (!memberLinks.length) {
    lines.push("- 暂无成员（空文件夹）");
  } else {
    memberLinks.forEach((item, index) => {
      lines.push(`${index + 1}. [${item.title}](${mdLinkTarget(item.fileName)}) — ${item.meta}`);
    });
  }
  lines.push("");
  return lines.join("\n");
}

function pushTreeEntries(tree, paths) {
  const root = new Map();
  const ensureDir = (parent, name) => {
    if (!parent.has(name)) parent.set(name, { dir: true, children: new Map() });
    return parent.get(name);
  };
  for (const raw of paths) {
    const path = normalizeZipPath(raw);
    const parts = path.split("/");
    let cursor = root;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const last = i === parts.length - 1;
      if (last) {
        cursor.set(part, { dir: false, children: new Map() });
      } else {
        cursor = ensureDir(cursor, `${part}/`).children;
      }
    }
  }
  const walk = (map, prefix) => {
    const keys = [...map.keys()].sort((a, b) => {
      const dirA = map.get(a).dir ? 0 : 1;
      const dirB = map.get(b).dir ? 0 : 1;
      if (dirA !== dirB) return dirA - dirB;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    for (const key of keys) {
      const node = map.get(key);
      const full = prefix ? `${prefix}${key}` : key;
      tree.push(full);
      if (node.dir) walk(node.children, full);
    }
  };
  walk(root, "");
}

/**
 * 规划 Markdown 导出包（给人和普通编辑器）。
 * options: { scope: "canvas"|"folder"|"selection", folderId, selectedIds, assets, growthLog, harness, canvasName }
 * 返回 { tree, files, missingAssets, summary }。
 */
export function planMarkdownExport(canvasObj, metaObj, options = {}) {
  const clean = cleanStandardCanvas(canvasObj);
  const meta = reconcileMeta(clean, metaObj);
  const opts = options && typeof options === "object" ? options : {};
  const scope = ["canvas", "folder", "selection"].includes(opts.scope) ? opts.scope : "canvas";
  const nodes = clean.nodes;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const nodesMeta = meta.nodesMeta || {};
  const isFolderId = (id) => {
    const entry = nodesMeta[id];
    return Boolean(entry && (entry.container === "folder" || entry.role === "stack"));
  };
  const folderNodes = nodes.filter((node) => isFolderId(node.id));

  // —— 确定导出范围：包含的节点与文件夹 ——
  let includedIds;
  let includedFolderIds;
  let focusFolderId = "";
  if (scope === "folder") {
    const rawFolderId = String(opts.folderId || "").trim();
    if (!rawFolderId || !nodeById.has(rawFolderId) || !isFolderId(rawFolderId)) {
      throw new Error(`找不到要导出的文件夹：${rawFolderId || "（未提供 folderId）"}`);
    }
    focusFolderId = rawFolderId;
    includedFolderIds = new Set([rawFolderId]);
    includedIds = new Set([rawFolderId]);
    const entry = nodesMeta[rawFolderId] || {};
    for (const memberId of Array.isArray(entry.memberIds) ? entry.memberIds : []) {
      if (nodeById.has(memberId) && memberId !== rawFolderId) includedIds.add(memberId);
    }
    for (const node of nodes) {
      const memberOf = nodesMeta[node.id] && nodesMeta[node.id].stackId;
      if (memberOf === rawFolderId && node.id !== rawFolderId) includedIds.add(node.id);
    }
  } else if (scope === "selection") {
    includedIds = new Set();
    includedFolderIds = new Set();
    const selected = Array.isArray(opts.selectedIds) ? opts.selectedIds : [];
    for (const rawId of selected) {
      const id = String(rawId || "").trim();
      if (!id || !nodeById.has(id)) continue;
      includedIds.add(id);
      if (isFolderId(id)) {
        includedFolderIds.add(id);
        const entry = nodesMeta[id] || {};
        for (const memberId of Array.isArray(entry.memberIds) ? entry.memberIds : []) {
          if (nodeById.has(memberId) && memberId !== id) includedIds.add(memberId);
        }
        for (const node of nodes) {
          if (node.id !== id && nodesMeta[node.id] && nodesMeta[node.id].stackId === id) includedIds.add(node.id);
        }
      }
    }
  } else {
    includedIds = new Set(nodes.map((node) => node.id));
    includedFolderIds = new Set(folderNodes.map((node) => node.id));
  }

  // 成员到文件夹的归属：显式 stackId 优先；文件夹成员表兜底。
  const ownerFolderOf = new Map();
  for (const folderId of includedFolderIds) {
    ownerFolderOf.set(folderId, folderId);
    const entry = nodesMeta[folderId] || {};
    for (const memberId of Array.isArray(entry.memberIds) ? entry.memberIds : []) {
      if (includedIds.has(memberId) && memberId !== folderId) ownerFolderOf.set(memberId, folderId);
    }
  }
  for (const id of includedIds) {
    if (ownerFolderOf.has(id)) continue;
    const entry = nodesMeta[id] || {};
    if (entry.stackId && includedFolderIds.has(entry.stackId)) ownerFolderOf.set(id, entry.stackId);
  }

  // —— 文件夹目录名 ——
  const folderDirs = new Map(); // folderId → { slug, node, entry, title }
  const usedFolderSlugs = new Set();
  for (const folderNode of folderNodes) {
    if (!includedFolderIds.has(folderNode.id)) continue;
    const entry = nodesMeta[folderNode.id] || {};
    const rawTitle = oneLine(entry.stackTitle || folderNode.text || folderNode.label || "", 40) || "未命名文件夹";
    const slug = uniqueStem(rawTitle, folderNode.id, usedFolderSlugs);
    folderDirs.set(folderNode.id, { slug, node: folderNode, entry, title: rawTitle });
  }

  // —— 资源池与打包资源路径 ——
  const assetPool = buildAssetPool(opts.assets);
  const packagedAssets = new Map(); // poolKey or ref → { entryPath, bytes }
  const usedAssetNames = new Set();
  const assetPlanFor = (ref) => {
    const key = normalizeLookupKey(ref);
    const found = lookupAssetBytes(assetPool, key);
    if (found.bytes == null) return { entryPath: "", bytes: null, missing: true, ref: key };
    const cacheKey = found.key || key;
    if (packagedAssets.has(cacheKey)) return packagedAssets.get(cacheKey);
    const base = basenameOf(found.key || key) || "asset";
    const dot = base.lastIndexOf(".");
    const rawStem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let name = `${sanitizeFileStem(rawStem, "asset")}${ext.replace(BANNED_NAME_CHARS, "")}`;
    if (usedAssetNames.has(name.toLowerCase())) {
      const stem = name.slice(0, name.length - ext.length);
      let n = 2;
      while (usedAssetNames.has(`${stem}-${n}${ext}`.toLowerCase())) n += 1;
      name = `${stem}-${n}${ext}`;
    }
    usedAssetNames.add(name.toLowerCase());
    const plan = { entryPath: `assets/${name}`, bytes: copyBytes(found.bytes), missing: false, ref: key };
    packagedAssets.set(cacheKey, plan);
    return plan;
  };

  const files = [];
  const missingAssets = [];
  const missingSeen = new Set();
  const addMissing = (ref, owner) => {
    const key = normalizeLookupKey(ref);
    if (!key || missingSeen.has(key)) return;
    missingSeen.add(key);
    missingAssets.push(key);
    if (owner) missingOwner.set(key, owner);
  };
  const missingOwner = new Map();

  const usedBlueprintNames = new Set();
  const usedRootCardNames = new Set(["_folder", "readme", "harness", "growth-log"]);
  const usedFolderCardNames = new Map(); // folderId → Set

  const canvasName = sanitizeFileStem(
    String(opts.canvasName || meta.canvasName || "").replace(/\.canvas$/i, "").trim() || "画布",
    "画布",
  );

  // —— 逐卡生成 .md（先收集文件夹成员清单，再产出文件） ——
  const cards = [];
  for (const node of nodes) {
    if (!includedIds.has(node.id)) continue;
    if (folderDirs.has(node.id)) continue; // 文件夹代表走目录与 _folder.md
    const entry = nodesMeta[node.id] || {};
    const ownerFolder = ownerFolderOf.get(node.id) || "";
    const folderDir = ownerFolder ? folderDirs.get(ownerFolder) : null;
    const rawTitle = nodeTitleOf(node, entry);
    const title = oneLine(rawTitle, 60) || "未命名卡片";
    const text = String(node.text || "");
    const blueprintSvgRaw = node.type === "text" ? extractBlueprintSvg(text) : "";
    const isBlueprint = node.type === "text" && Boolean(blueprintSvgRaw);
    const typeLabel = node.type;
    const role = String(entry.role || (node.type === "group" ? "group" : ""));
    const folderTitle = folderDir ? folderDir.title : "";
    const front = frontMatter({
      id: node.id,
      title: rawTitle || title,
      type: typeLabel,
      role,
      folder: folderTitle,
      folderId: ownerFolder || "",
      color: String(node.color || entry.color || ""),
      tags: nodeTagsOf(node, entry, { isBlueprint }),
      x: Number(node.x) || 0,
      y: Number(node.y) || 0,
      width: Number(node.width) || 0,
      height: Number(node.height) || 0,
      updatedAt: entry.updatedAt || meta.updatedAt || "",
      ...(isBlueprint ? { display: "blueprint" } : {}),
      ...(node.type === "file" ? { file: String(node.file || "") } : {}),
    });

    let body = "";
    if (isBlueprint) {
      const svgSlug = uniqueStem(title || "蓝图", node.id, usedBlueprintNames);
      // V15：导出 .svg 同样过白名单消毒；消毒后为空时写一张安全空图，绝不回退未消毒原文。
      const sanitizedSvg = sanitizeBlueprintSvg(blueprintSvgRaw);
      const safeSvg = sanitizedSvg
        ? (/xmlns=/.test(sanitizedSvg) ? sanitizedSvg : sanitizedSvg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"'))
        : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>';
      files.push({ path: `blueprints/${svgSlug}.svg`, content: `${safeSvg}\n` });
      const rel = `${folderDir ? "../" : ""}blueprints/${svgSlug}.svg`;
      const alt = (rawTitle || title).replace(/[\[\]]/g, "");
      body = [
        `![${alt}](${mdLinkTarget(rel)})`,
        "",
        `> 原理蓝图矢量源文件：${rel}`,
        "",
      ].join("\n");
    } else if (node.type === "file") {
      const rawFile = normalizeLookupKey(node.file);
      const caption = String(entry.caption || "").trim();
      const alt = (rawTitle || title).replace(/[\[\]]/g, "");
      if (!rawFile || isExternalUrl(rawFile)) {
        if (rawFile && isExternalUrl(rawFile)) {
          body = `[${alt || rawFile}](${rawFile})\n`;
        } else {
          body = "> 缺少资源：卡片未填写文件路径\n";
          addMissing(node.id, title);
        }
      } else {
        const asset = assetPlanFor(rawFile);
        if (asset.missing) {
          addMissing(rawFile, title);
          body = `> 缺少资源：${rawFile}（未随包导出，原位置未找到该文件）\n`;
        } else {
          files.push({ path: asset.entryPath, bytes: asset.bytes });
          const rel = `${folderDir ? "../" : ""}${asset.entryPath}`;
          const isImage = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(rawFile);
          body = `${isImage ? "!" : ""}[${alt || basenameOf(rawFile)}](${mdLinkTarget(rel)})\n`;
        }
      }
      for (const ref of localAssetRefsInText(text)) {
        const extra = assetPlanFor(ref);
        if (extra.missing) addMissing(ref, title);
        else if (!files.some((file) => file.path === extra.entryPath)) files.push({ path: extra.entryPath, bytes: extra.bytes });
      }
      if (caption) body += `\n${caption}\n`;
    } else if (node.type === "link") {
      const url = String(node.url || "").trim();
      body = url ? `[${url}](${url})\n` : "";
    } else if (node.type === "group") {
      body = `# ${rawTitle || title}\n`;
    } else {
      body = text ? `${text}\n` : "";
      for (const ref of localAssetRefsInText(text)) {
        const extra = assetPlanFor(ref);
        if (extra.missing) addMissing(ref, title);
        else if (!files.some((file) => file.path === extra.entryPath)) files.push({ path: extra.entryPath, bytes: extra.bytes });
      }
    }

    let targetUsed = usedRootCardNames;
    if (folderDir) {
      if (!usedFolderCardNames.has(ownerFolder)) usedFolderCardNames.set(ownerFolder, new Set(["_folder"]));
      targetUsed = usedFolderCardNames.get(ownerFolder);
    }
    const stem = uniqueStem(rawTitle || title, node.id, targetUsed);
    const fileName = `${stem}.md`;
    const path = folderDir ? `${folderDir.slug}/${fileName}` : `${fileName}`;
    cards.push({
      node,
      entry,
      ownerFolder,
      folderDir,
      title: rawTitle || title,
      fileName,
      path,
      content: `${front}\n\n${body}`,
      isBlueprint,
      isMedia: node.type === "file",
    });
  }

  // —— 文件夹 _folder.md（成员清单引用真实文件名） ——
  const folderFiles = [];
  for (const [folderId, dir] of folderDirs.entries()) {
    const members = cards.filter((card) => card.ownerFolder === folderId);
    const memberLinks = members.map((card) => ({
      title: card.title,
      fileName: card.fileName,
      meta: `${card.entry.role || (card.isBlueprint ? "blueprint" : card.node.type)} · (${Math.round(Number(card.node.x) || 0)}, ${Math.round(Number(card.node.y) || 0)})`,
    }));
    const front = frontMatter({
      id: dir.node.id,
      title: dir.title,
      type: "folder",
      role: "folder",
      folder: "",
      folderId: "",
      color: String(dir.node.color || dir.entry.color || ""),
      tags: nodeTagsOf(dir.node, dir.entry, { isFolder: true }),
      x: Number(dir.node.x) || 0,
      y: Number(dir.node.y) || 0,
      width: Number(dir.node.width) || 0,
      height: Number(dir.node.height) || 0,
      updatedAt: dir.entry.updatedAt || meta.updatedAt || "",
      icon: String(dir.entry.folderIcon || ""),
      members: (Array.isArray(dir.entry.memberIds) ? dir.entry.memberIds : []),
    });
    folderFiles.push({
      path: `${dir.slug}/_folder.md`,
      content: `${front}\n\n${folderBodyOf(dir.node, dir.entry, dir.title, memberLinks)}`,
    });
  }

  // —— 蓝图与媒体以外：正文里所有引用资产统一再落一遍（去重由路径去重兜底） ——
  const dedupFiles = new Map();
  for (const file of files) {
    if (file.path !== file.path.trim() || file.path.includes("..")) {
      throw new Error(`导出文件路径不合法：${file.path}`);
    }
    if (!dedupFiles.has(file.path)) dedupFiles.set(file.path, file);
  }
  const cardFiles = cards.map((card) => ({ path: card.path, content: card.content }));

  // —— harness.md / growth-log.md / README.md ——
  const harnessText = buildHarnessMarkdown(clean, meta, opts.harness);
  if (harnessText) cardFiles.push({ path: "harness.md", content: harnessText });
  const growthText = typeof opts.growthLog === "string"
    ? opts.growthLog
    : (opts.growthLog && typeof opts.growthLog === "object" && typeof opts.growthLog.text === "string"
      ? opts.growthLog.text
      : "");
  if (growthText.trim()) {
    cardFiles.push({ path: "growth-log.md", content: `${growthText.trimEnd()}\n` });
  }

  const scopeLabel = scope === "canvas"
    ? "整个画布"
    : scope === "folder"
      ? `当前文件夹「${folderDirs.get(focusFolderId) ? folderDirs.get(focusFolderId).title : focusFolderId}」`
      : `选中卡片（${cards.length} 张）`;
  const blueprintCount = cards.filter((card) => card.isBlueprint).length;
  const mediaCount = cards.filter((card) => card.isMedia).length;
  const assetEntries = [...dedupFiles.values()].filter((file) => file.path.startsWith("assets/"));
  const folderCount = folderDirs.size;

  const readmeLines = [];
  readmeLines.push(frontMatter({
    type: "markdown-export",
    canvas: canvasName,
    scope,
    cards: cards.length,
    folders: folderCount,
    assets: assetEntries.length,
    missingAssets: missingAssets.length,
  }));
  readmeLines.push("");
  readmeLines.push(`# ${canvasName} · Markdown 导出包`);
  readmeLines.push("");
  readmeLines.push(`- 导出范围：${scopeLabel}`);
  readmeLines.push(`- 卡片：${cards.length} 张（文件夹 ${folderCount} 个 · 蓝图 ${blueprintCount} 张 · 媒体卡 ${mediaCount} 张）`);
  readmeLines.push(`- 资产：${assetEntries.length} 个（assets/）`);
  readmeLines.push(`- 连线：${clean.edges.length} 条（完整连线保存在结构化备份中）`);
  readmeLines.push(`- 缺少资源：${missingAssets.length} 项`);
  if (harnessText) readmeLines.push("- 问题壳扩展：见 [harness.md](harness.md)（含模式、阶段、关卡状态与跳过项）");
  if (growthText.trim()) readmeLines.push("- 成长记录：见 [growth-log.md](growth-log.md)");
  readmeLines.push("");
  readmeLines.push("## 目录");
  readmeLines.push("");
  for (const [folderId, dir] of folderDirs.entries()) {
    const count = cards.filter((card) => card.ownerFolder === folderId).length;
    readmeLines.push(`- 文件夹「${dir.title}」：${dir.slug}/_folder.md（${count} 项成员）`);
  }
  for (const card of cards) {
    if (card.ownerFolder) continue;
    readmeLines.push(`- [${card.title}](${mdLinkTarget(card.path)})`);
  }
  readmeLines.push("");
  readmeLines.push("## 缺资源清单");
  readmeLines.push("");
  if (!missingAssets.length) {
    readmeLines.push("- 无（所有被引用的资源均已随包导出）");
  } else {
    for (const ref of missingAssets) {
      const owner = missingOwner.get(ref);
      readmeLines.push(`- \`${ref}\`${owner ? `（来自「${owner}」）` : ""}`);
    }
  }
  readmeLines.push("");
  readmeLines.push("## 说明");
  readmeLines.push("");
  readmeLines.push("- 每张卡片带 YAML frontmatter（id / title / type / role / folder / color / tags / 坐标 / 尺寸 / updatedAt）。");
  readmeLines.push("- 媒体文件位于 assets/，蓝图矢量文件位于 blueprints/；文件夹内卡片用 ../ 相对链接指回包根目录。");
  readmeLines.push("- 用 Obsidian 打开本文件夹即可按相对路径找到图片：附件统一在 assets/，含空格的路径已转成 %20 编码。");
  readmeLines.push("- 需要完整恢复画布（坐标、连线、锁定、权限、标注与扩展）请使用「结构化备份」出口。");
  readmeLines.push("");

  const allFiles = [
    { path: "README.md", content: readmeLines.join("\n") },
    ...folderFiles,
    ...cardFiles,
    ...dedupFiles.values(),
  ];
  // 生成文件树前做一次路径去重；同路径以先入者为准（确定性顺序）。
  const finalFiles = [];
  const seenPaths = new Set();
  for (const file of allFiles) {
    const path = normalizeZipPath(file.path);
    if (seenPaths.has(path)) continue;
    seenPaths.add(path);
    finalFiles.push(file);
  }
  const tree = [];
  pushTreeEntries(tree, finalFiles.map((file) => file.path));

  const totalBytes = finalFiles.reduce((sum, file) => {
    if (file.bytes !== undefined) return sum + toBytes(file.bytes).length;
    return sum + utf8Bytes(file.content || "").length;
  }, 0);
  const summary = {
    kind: "markdown",
    canvasName,
    scope,
    folderId: focusFolderId,
    folderTitle: focusFolderId && folderDirs.get(focusFolderId) ? folderDirs.get(focusFolderId).title : "",
    cardCount: cards.length,
    folderCount,
    blueprintCount,
    mediaCount,
    assetCount: assetEntries.length,
    missingCount: missingAssets.length,
    fileCount: finalFiles.length,
    totalBytes,
    hasHarness: Boolean(harnessText),
    hasGrowthLog: Boolean(growthText.trim()),
    missingAssets: [...missingAssets],
    text: `Markdown 包：${cards.length} 张卡片 · ${folderCount} 个文件夹 · ${assetEntries.length} 个资产 · 缺资源 ${missingAssets.length}`,
  };
  return { tree, files: finalFiles, missingAssets, summary };
}

// ---------------------------------------------------------------------------
// 结构化备份规划
// ---------------------------------------------------------------------------

/**
 * 规划结构化备份（给画布完整恢复）。
 * options: { canvasName, assets, growthLog, createdAt }
 * 返回 { tree, files, missingAssets, summary, manifest }。
 */
export function planStructuredBackup(canvasObj, metaObj, options = {}) {
  const clean = cleanStandardCanvas(canvasObj);
  const meta = reconcileMeta(clean, metaObj);
  const opts = options && typeof options === "object" ? options : {};
  const rawName = String(opts.canvasName || meta.canvasName || "画布").replace(/\.canvas$/i, "").trim();
  const canvasName = sanitizeFileStem(rawName || "画布", "画布");
  const canvasFile = `${canvasName}.canvas`;
  const metaFile = `${canvasName}.canvas.meta.json`;
  const logFile = `${canvasName}.log.md`;

  const canvasText = `${JSON.stringify(clean, null, 2)}\n`;
  const metaText = `${JSON.stringify(meta, null, 2)}\n`;

  const assetPool = buildAssetPool(opts.assets);
  const referenced = assetRefsOfCanvas(clean, meta);
  const assetsOut = [];
  const missingAssets = [];
  const missingSeen = new Set();
  const assetMap = {};
  const usedAssetPaths = new Set();
  const usedAssetLower = new Set();

  const pushMissing = (ref) => {
    const key = normalizeLookupKey(ref);
    if (!key || missingSeen.has(key)) return;
    missingSeen.add(key);
    missingAssets.push(key);
  };

  const packedByPoolKey = new Map(); // poolKey → entryPath
  const packAsset = (ref, foundKey, bytes) => {
    const baseRef = normalizeLookupKey(ref);
    const poolKey = normalizeLookupKey(foundKey || baseRef);
    if (packedByPoolKey.has(poolKey)) {
      const existing = packedByPoolKey.get(poolKey);
      if (baseRef && !assetMap[baseRef]) assetMap[baseRef] = existing;
      return existing;
    }
    const sourceBase = basenameOf(poolKey || baseRef) || "asset";
    let entryPath;
    if (baseRef.startsWith("assets/") && baseRef.split("/").length === 2 && !usedAssetPaths.has(baseRef)) {
      entryPath = baseRef;
    } else {
      const dot = sourceBase.lastIndexOf(".");
      const rawStem = dot > 0 ? sourceBase.slice(0, dot) : sourceBase;
      const ext = dot > 0 ? sourceBase.slice(dot) : "";
      let name = `${sanitizeFileStem(rawStem, "asset")}${ext.replace(BANNED_NAME_CHARS, "")}`;
      let guard = 2;
      while (usedAssetLower.has(name.toLowerCase())) {
        name = `${sanitizeFileStem(rawStem, "asset")}-${guard}${ext}`;
        guard += 1;
      }
      entryPath = `assets/${name}`;
    }
    usedAssetPaths.add(entryPath);
    usedAssetLower.add(basenameOf(entryPath).toLowerCase());
    assetMap[baseRef] = entryPath;
    packedByPoolKey.set(poolKey, entryPath);
    assetsOut.push({ path: entryPath, bytes: copyBytes(bytes) });
    return entryPath;
  };

  for (const ref of referenced) {
    const found = lookupAssetBytes(assetPool, ref);
    if (found.bytes == null) {
      pushMissing(ref);
      continue;
    }
    const key = normalizeLookupKey(ref);
    packAsset(key, found.key, found.bytes);
  }
  // 传入池里其余可读资产也一并带走（备份不只留被引用的）。
  for (const [poolKey, poolBytes] of assetPool.entries()) {
    if (poolBytes == null) continue;
    const normalized = normalizeLookupKey(poolKey);
    if (packedByPoolKey.has(normalized)) continue;
    packAsset(normalized, normalized, poolBytes);
  }

  const growthText = typeof opts.growthLog === "string"
    ? opts.growthLog
    : (opts.growthLog && typeof opts.growthLog === "object" && typeof opts.growthLog.text === "string"
      ? opts.growthLog.text
      : "");
  const hasLog = Boolean(growthText.trim());

  const manifest = {
    format: "xh-canvas-backup",
    version: 1,
    canvasName,
    createdAt: typeof opts.createdAt === "string" && opts.createdAt ? opts.createdAt : new Date().toISOString(),
    nodeCount: clean.nodes.length,
    edgeCount: clean.edges.length,
    annotationCount: Array.isArray(meta.annotations) ? meta.annotations.length : 0,
    folderCount: Object.values(meta.nodesMeta || {}).filter((entry) => entry && (entry.container === "folder" || entry.role === "stack")).length,
    assets: assetsOut
      .slice()
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((item) => ({ path: item.path, size: item.bytes.length, crc32: crc32(item.bytes) })),
    missingAssets: [...missingAssets],
    assetMap,
    files: { canvas: canvasFile, meta: metaFile, log: hasLog ? logFile : null },
    checksums: {
      canvas: crc32Hex(canvasText),
      meta: crc32Hex(metaText),
    },
  };

  const files = [
    { path: canvasFile, content: canvasText },
    { path: metaFile, content: metaText },
  ];
  if (hasLog) files.push({ path: logFile, content: `${growthText.trimEnd()}\n` });
  for (const item of assetsOut) files.push({ path: item.path, bytes: item.bytes });
  files.push({ path: "backup-manifest.json", content: `${JSON.stringify(manifest, null, 2)}\n` });

  const tree = [];
  pushTreeEntries(tree, files.map((file) => file.path));
  const totalBytes = files.reduce((sum, file) => {
    if (file.bytes !== undefined) return sum + toBytes(file.bytes).length;
    return sum + utf8Bytes(file.content || "").length;
  }, 0);
  const summary = {
    kind: "backup",
    canvasName,
    canvasFile,
    metaFile,
    logFile: hasLog ? logFile : "",
    nodeCount: clean.nodes.length,
    edgeCount: clean.edges.length,
    annotationCount: Array.isArray(meta.annotations) ? meta.annotations.length : 0,
    assetCount: assetsOut.length,
    missingCount: missingAssets.length,
    fileCount: files.length,
    totalBytes,
    hasLog,
    missingAssets: [...missingAssets],
    text: `结构化备份：${clean.nodes.length} 节点 · ${clean.edges.length} 连线 · ${assetsOut.length} 个资产 · 缺资源 ${missingAssets.length}`,
  };
  return { tree, files, missingAssets, summary, manifest };
}

// ---------------------------------------------------------------------------
// 备份恢复校验
// ---------------------------------------------------------------------------

function deepEqualJson(a, b) {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) < 1e-9 : false;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!deepEqualJson(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === "object") {
    const keysA = Object.keys(a).filter((key) => a[key] !== undefined);
    const keysB = Object.keys(b).filter((key) => b[key] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqualJson(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function diffCountArrays(a, b) {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  let diff = Math.abs(listA.length - listB.length);
  const max = Math.max(listA.length, listB.length);
  for (let i = 0; i < max; i += 1) {
    if (i >= listA.length || i >= listB.length) continue;
    if (!deepEqualJson(listA[i], listB[i])) diff += 1;
  }
  return diff;
}

function metaEntryFieldsForCompare(entry) {
  if (!entry || typeof entry !== "object") return {};
  const out = {};
  for (const key of [
    "memberIds", "stackId", "originPos", "memberShelfPos", "stackOrder", "container", "role",
    "color", "folderIcon", "collapsed", "explicitEmpty", "locked", "title", "display",
  ]) {
    if (entry[key] !== undefined) out[key] = entry[key];
  }
  return out;
}

/**
 * 校验并规划恢复一个结构化备份 ZIP。
 * 返回 { ok, errors, warnings, canvasName, canvas, meta, assets, log, manifest, missingAssets, assetMap,
 *        counts, diffs, checks, summary }；校验失败时 ok=false 且 errors 列出原因，调用方据此拒绝落盘。
 */
export function planRestoreBackup(zipBytes) {
  const errors = [];
  const warnings = [];
  const emptyResult = () => ({
    ok: false,
    errors,
    warnings,
    canvasName: "",
    canvas: { nodes: [], edges: [] },
    meta: null,
    assets: [],
    log: "",
    manifest: null,
    missingAssets: [],
    assetMap: {},
    counts: { nodes: 0, edges: 0, annotations: 0, folders: 0, assets: 0, missingAssets: 0 },
    diffs: { coordinates: 0, sizes: 0, colors: 0, membership: 0, edges: 0, annotations: 0, extensions: 0, themeOverrides: 0, meta: 0, total: 0 },
    checks: [],
    summary: "恢复校验失败",
  });

  let entries;
  try {
    entries = parseZip(zipBytes);
  } catch (err) {
    errors.push(`备份包解析失败：${err && err.message ? err.message : err}`);
    return emptyResult();
  }
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));

  const findManifestEntry = entries.find((entry) => entry.path === "backup-manifest.json" || entry.path.endsWith("/backup-manifest.json")) || null;
  let manifest = null;
  if (findManifestEntry) {
    try {
      manifest = JSON.parse(utf8Text(findManifestEntry.bytes));
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("清单不是 JSON 对象");
    } catch (err) {
      errors.push(`backup-manifest.json 损坏：${err && err.message ? err.message : err}`);
      return emptyResult();
    }
    if (manifest.format && manifest.format !== "xh-canvas-backup") {
      errors.push(`无法识别的备份清单格式：${manifest.format}`);
      return emptyResult();
    }
  } else {
    warnings.push("备份包缺少 backup-manifest.json：按文件内容逐项校验");
  }

  const canvasPath = (manifest && manifest.files && typeof manifest.files.canvas === "string" && byPath.has(manifest.files.canvas))
    ? manifest.files.canvas
    : (entries.find((entry) => /\.canvas$/i.test(entry.path) && !/\.meta\.json$/i.test(entry.path)) || {}).path || "";
  if (!canvasPath) {
    errors.push("备份包里找不到 .canvas 文件");
    return emptyResult();
  }
  const canvasEntry = byPath.get(canvasPath);
  const metaPath = (manifest && manifest.files && typeof manifest.files.meta === "string" && byPath.has(manifest.files.meta))
    ? manifest.files.meta
    : `${canvasPath}.meta.json`;
  const metaEntry = byPath.get(metaPath)
    || entries.find((entry) => /\.canvas\.meta\.json$/i.test(entry.path))
    || null;
  if (!metaEntry) {
    errors.push("备份包里缺少 .canvas.meta.json：锁定、权限、成员与扩展会丢失，已拒绝恢复");
    return emptyResult();
  }

  let rawCanvas;
  try {
    rawCanvas = JSON.parse(utf8Text(canvasEntry.bytes));
    if (!rawCanvas || typeof rawCanvas !== "object") throw new Error("不是 JSON 对象");
  } catch (err) {
    errors.push(`画布文件不是合法 JSON：${err && err.message ? err.message : err}`);
    return emptyResult();
  }
  let rawMeta;
  try {
    rawMeta = JSON.parse(utf8Text(metaEntry.bytes));
    if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) throw new Error("不是 JSON 对象");
  } catch (err) {
    errors.push(`扩展元数据损坏（不是合法 JSON）：${err && err.message ? err.message : err}`);
    return emptyResult();
  }

  // —— 校验清单：计数与校验和 ——
  if (manifest) {
    const rawNodeCount = Array.isArray(rawCanvas.nodes) ? rawCanvas.nodes.length : 0;
    const rawEdgeCount = Array.isArray(rawCanvas.edges) ? rawCanvas.edges.length : 0;
    const rawAnnotationCount = Array.isArray(rawMeta.annotations) ? rawMeta.annotations.length : 0;
    if (Number.isFinite(Number(manifest.nodeCount)) && Number(manifest.nodeCount) !== rawNodeCount) {
      errors.push(`清单节点数不符：清单 ${manifest.nodeCount}，实际 ${rawNodeCount}`);
    }
    if (Number.isFinite(Number(manifest.edgeCount)) && Number(manifest.edgeCount) !== rawEdgeCount) {
      errors.push(`清单连线数不符：清单 ${manifest.edgeCount}，实际 ${rawEdgeCount}`);
    }
    if (Number.isFinite(Number(manifest.annotationCount)) && Number(manifest.annotationCount) !== rawAnnotationCount) {
      errors.push(`清单标注数不符：清单 ${manifest.annotationCount}，实际 ${rawAnnotationCount}`);
    }
    const sums = manifest.checksums || {};
    if (typeof sums.canvas === "string" && sums.canvas) {
      if (crc32Hex(canvasEntry.bytes) !== String(sums.canvas).toLowerCase()) {
        errors.push("画布文件校验和不符（文件可能已损坏）");
      }
    }
    if (typeof sums.meta === "string" && sums.meta) {
      if (crc32Hex(metaEntry.bytes) !== String(sums.meta).toLowerCase()) {
        errors.push("扩展元数据校验和不符（文件可能已损坏）");
      }
    }
  }

  // —— 资产清单 ——
  const assetEntries = entries.filter((entry) => entry.path.startsWith("assets/") && !entry.path.endsWith("/"));
  const assetByPath = new Map(assetEntries.map((entry) => [entry.path, entry]));
  if (manifest && Array.isArray(manifest.assets)) {
    for (const item of manifest.assets) {
      if (!item || typeof item !== "object") continue;
      const path = normalizeLookupKey(item.path);
      const entry = assetByPath.get(path);
      if (!entry) {
        errors.push(`清单声明的资产缺失：${path}`);
        continue;
      }
      if (item.crc32 !== undefined && Number(item.crc32) >>> 0 !== crc32(entry.bytes)) {
        errors.push(`资产校验失败：${path}`);
      }
      if (item.size !== undefined && Number(item.size) !== entry.bytes.length) {
        errors.push(`资产大小不符：${path}（清单 ${item.size}，实际 ${entry.bytes.length}）`);
      }
    }
  }

  const assetMap = manifest && manifest.assetMap && typeof manifest.assetMap === "object" ? { ...manifest.assetMap } : {};

  // —— 结构清洗与逐项比对 ——
  const rawNodes = Array.isArray(rawCanvas.nodes) ? rawCanvas.nodes : [];
  const rawEdges = Array.isArray(rawCanvas.edges) ? rawCanvas.edges : [];
  const clean = cleanStandardCanvas(rawCanvas);
  if (clean.nodes.length !== rawNodes.length) {
    errors.push(`画布里有 ${rawNodes.length - clean.nodes.length} 个节点结构不合法，无法无损恢复`);
  }
  if (clean.edges.length !== rawEdges.length) {
    errors.push(`画布里有 ${rawEdges.length - clean.edges.length} 条连线结构不合法（或端点缺失），无法无损恢复`);
  }
  const reconciled = reconcileMeta(clean, rawMeta);

  const diffs = {
    coordinates: 0,
    sizes: 0,
    colors: 0,
    membership: 0,
    edges: 0,
    annotations: 0,
    extensions: 0,
    themeOverrides: 0,
    meta: 0,
    total: 0,
  };

  // 坐标 / 尺寸 / 颜色：原始节点与清洗后节点逐字段比对。
  const cleanNodeById = new Map(clean.nodes.map((node) => [node.id, node]));
  for (const rawNode of rawNodes) {
    if (!rawNode || typeof rawNode !== "object") continue;
    const node = cleanNodeById.get(String(rawNode.id || ""));
    if (!node) continue;
    if (Number(rawNode.x) !== node.x || Number(rawNode.y) !== node.y) diffs.coordinates += 1;
    if (Math.abs(Number(rawNode.width) - node.width) > 1e-9 || Math.abs(Number(rawNode.height) - node.height) > 1e-9) diffs.sizes += 1;
    if (String(rawNode.color || "") !== String(node.color || "")) diffs.colors += 1;
  }
  const rawNodesMeta = rawMeta.nodesMeta && typeof rawMeta.nodesMeta === "object" ? rawMeta.nodesMeta : {};
  const cleanNodesMeta = reconciled.nodesMeta || {};
  for (const id of new Set([...Object.keys(rawNodesMeta), ...Object.keys(cleanNodesMeta)])) {
    const rawEntry = rawNodesMeta[id];
    const nextEntry = cleanNodesMeta[id];
    if (!rawEntry && !nextEntry) continue;
    if (!rawEntry || !nextEntry) {
      diffs.membership += 1;
      continue;
    }
    if (String(rawEntry.color || "") !== String(nextEntry.color || "")) diffs.colors += 1;
    const a = metaEntryFieldsForCompare(rawEntry);
    const b = metaEntryFieldsForCompare(nextEntry);
    if (!deepEqualJson(a.memberIds, b.memberIds)) diffs.membership += 1;
    for (const key of ["stackId", "originPos", "memberShelfPos"]) {
      if (!deepEqualJson(a[key], b[key])) diffs.membership += 1;
    }
    for (const key of Object.keys(a)) {
      if (["memberIds", "stackId", "originPos", "memberShelfPos", "color"].includes(key)) continue;
      if (!deepEqualJson(a[key], b[key])) diffs.membership += 1;
    }
    for (const key of Object.keys(b)) {
      if (key in a) continue;
      if (["memberIds", "stackId", "originPos", "memberShelfPos", "color"].includes(key)) continue;
      diffs.membership += 1;
    }
  }

  // 连线：官方字段与侧车 edgesMeta 一起比对。
  const cleanEdgeById = new Map(clean.edges.map((edge) => [edge.id, edge]));
  for (const rawEdge of rawEdges) {
    if (!rawEdge || typeof rawEdge !== "object") continue;
    const edge = cleanEdgeById.get(String(rawEdge.id || ""));
    if (!edge) continue;
    if (!deepEqualJson(rawEdge, edge)) diffs.edges += 1;
  }
  const rawEdgesMeta = rawMeta.edgesMeta && typeof rawMeta.edgesMeta === "object" ? rawMeta.edgesMeta : {};
  const cleanEdgesMeta = reconciled.edgesMeta || {};
  for (const id of new Set([...Object.keys(rawEdgesMeta), ...Object.keys(cleanEdgesMeta)])) {
    if (!deepEqualJson(rawEdgesMeta[id], cleanEdgesMeta[id])) diffs.edges += 1;
  }

  // 标注 / 扩展 / 外观覆写 / 其余元数据。
  diffs.annotations = diffCountArrays(rawMeta.annotations, reconciled.annotations);
  diffs.extensions = deepEqualJson(rawMeta.extensions || null, reconciled.extensions || null) ? 0 : 1;
  diffs.themeOverrides = deepEqualJson(rawMeta.themeOverrides || null, reconciled.themeOverrides || null) ? 0 : 1;
  for (const key of ["permissionMode", "viewport", "selection", "zoneMap", "verifiedAt", "knowledgeCardPath"]) {
    const rawValue = key === "permissionMode" ? (rawMeta.permissionMode === "open" ? "auto" : rawMeta.permissionMode === "smart_guard" || rawMeta.permissionMode === "step_intercept" ? "confirm" : rawMeta.permissionMode) : rawMeta[key];
    if (!deepEqualJson(rawValue ?? null, reconciled[key] ?? null)) diffs.meta += 1;
  }

  diffs.total = diffs.coordinates + diffs.sizes + diffs.colors + diffs.membership + diffs.edges
    + diffs.annotations + diffs.extensions + diffs.themeOverrides + diffs.meta;

  const checks = [
    { key: "coordinates", label: "坐标 x/y", diff: diffs.coordinates },
    { key: "sizes", label: "尺寸 width/height", diff: diffs.sizes },
    { key: "colors", label: "颜色 color", diff: diffs.colors },
    { key: "membership", label: "成员关系 memberIds / stackId / originPos / memberShelfPos", diff: diffs.membership },
    { key: "edges", label: "连线 edges / edgesMeta", diff: diffs.edges },
    { key: "annotations", label: "手绘标注 annotations", diff: diffs.annotations },
    { key: "extensions", label: "扩展 extensions", diff: diffs.extensions },
    { key: "themeOverrides", label: "外观覆写 themeOverrides", diff: diffs.themeOverrides },
    { key: "meta", label: "权限与视图等侧车字段", diff: diffs.meta },
  ].map((item) => ({ ...item, ok: item.diff === 0 }));

  if (diffs.total > 0) {
    errors.push(`逐项比对存在 ${diffs.total} 处差异（清洗或校对会改动原数据），已拒绝静默恢复`);
  }

  // —— 缺资源清单 ——
  const missingSet = new Set();
  if (manifest && Array.isArray(manifest.missingAssets)) {
    for (const item of manifest.missingAssets) {
      const key = normalizeLookupKey(item);
      if (key) missingSet.add(key);
    }
  }
  for (const ref of assetRefsOfCanvas(clean, reconciled)) {
    const key = normalizeLookupKey(ref);
    if (!key || isExternalUrl(key)) continue;
    const mapped = assetMap[key] && byPath.has(assetMap[key]) ? assetMap[key] : key;
    if (!assetByPath.has(mapped)) {
      if (!missingSet.has(key)) {
        warnings.push(`备份包缺少被引用的资源：${key}`);
        missingSet.add(key);
      }
    }
  }
  const missingAssets = [...missingSet];

  const assets = assetEntries.map((entry) => ({ path: entry.path, bytes: copyBytes(entry.bytes) }));
  const logEntry = (manifest && manifest.files && typeof manifest.files.log === "string" && byPath.has(manifest.files.log))
    ? byPath.get(manifest.files.log)
    : entries.find((entry) => /\.log\.md$/i.test(entry.path) && !entry.path.includes("/"));
  const log = logEntry ? utf8Text(logEntry.bytes) : "";

  const canvasName = sanitizeFileStem(
    String((manifest && manifest.canvasName) || canvasPath.replace(/\.canvas$/i, "")).replace(/\.canvas$/i, "") || "画布",
    "画布",
  );
  const folderCount = Object.values(cleanNodesMeta).filter((entry) => entry && (entry.container === "folder" || entry.role === "stack")).length;
  const counts = {
    nodes: clean.nodes.length,
    edges: clean.edges.length,
    annotations: Array.isArray(reconciled.annotations) ? reconciled.annotations.length : 0,
    folders: folderCount,
    assets: assets.length,
    missingAssets: missingAssets.length,
    files: entries.length,
  };
  const ok = errors.length === 0;
  const summary = ok
    ? `恢复校验通过：${counts.nodes} 节点 · ${counts.edges} 连线 · ${counts.annotations} 标注 · ${counts.assets} 资产 · 缺资源 ${counts.missingAssets}；逐项差值 ${diffs.total}`
    : `恢复校验失败：${errors[0] || "存在校验错误"}`;

  return {
    ok,
    errors,
    warnings,
    canvasName,
    canvasPath,
    metaPath,
    canvas: clean,
    meta: reconciled,
    assets,
    log,
    manifest,
    missingAssets,
    assetMap,
    counts,
    diffs,
    checks,
    summary,
  };
}

/** 服务端与界面共用：把 Uint8Array 编成 base64。 */
export function toBase64(bytes) {
  return base64Of(bytes);
}

/** 服务端与界面共用：把 base64 还原为 Uint8Array。 */
export function fromBase64(text) {
  return bytesOfBase64(text);
}