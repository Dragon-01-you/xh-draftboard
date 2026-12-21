/**
 * T21：文件格式清单、导入批次规则与 Obsidian 相对路径的唯一事实源。
 * 纯数据 + 纯函数模块，Node 服务端与浏览器界面共用；不碰 DOM 与文件系统。
 */

/** 工作区标准附件目录：Obsidian 用相对路径 assets/<name> 即可识别。 */
export const ASSET_DIR = "assets";

export const IMAGE_LIMIT = 4 * 1024 * 1024;
export const VIDEO_LIMIT = 15 * 1024 * 1024;
export const IMPORT_TEXT_LIMIT = 1 * 1024 * 1024;
export const PDF_LIMIT_MIB = 32;
export const PDF_LIMIT = PDF_LIMIT_MIB * 1024 * 1024;
export const PDF_INLINE_LIMIT_MIB = 16;
export const PDF_INLINE_LIMIT = PDF_INLINE_LIMIT_MIB * 1024 * 1024;

/** 单次拖入 / 粘贴的安全批次上限：超限时整批不写，提示分批导入。 */
export const IMPORT_BATCH_LIMIT = 30;
export const PDF_BATCH_LIMIT = 20;

export const IMAGE_MIME = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
});

export const PDF_MIME = Object.freeze({ ".pdf": "application/pdf" });

export const VIDEO_MIME = Object.freeze({
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
});

export const TEXT_MIME = Object.freeze({
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".sql": "text/plain",
  ".json": "application/json",
  ".csv": "text/csv",
  ".py": "text/x-python",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".jsx": "text/plain",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".html": "text/html",
  ".css": "text/css",
  ".log": "text/plain",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
});

export const FORMAT_GROUPS = Object.freeze([
  Object.freeze({
    id: "image",
    label: "图片",
    extensions: Object.freeze(Object.keys(IMAGE_MIME)),
    limit: "单张 ≤ 4 MiB",
  }),
  Object.freeze({
    id: "pdf",
    label: "PDF",
    extensions: Object.freeze(Object.keys(PDF_MIME)),
    limit: `单份 ≤ ${PDF_LIMIT_MIB} MiB · 单批 ≤ ${PDF_BATCH_LIMIT} 份`,
  }),
  Object.freeze({
    id: "video",
    label: "短视频",
    extensions: Object.freeze(Object.keys(VIDEO_MIME)),
    limit: "单条 ≤ 15 MiB",
  }),
  Object.freeze({
    id: "text",
    label: "文本与代码",
    extensions: Object.freeze(Object.keys(TEXT_MIME)),
    limit: "单份 ≤ 1 MiB",
  }),
]);

const ALL_EXTENSIONS = FORMAT_GROUPS.flatMap((group) => group.extensions);

/** 浏览器用扩展名白名单正则：与 FORMAT_GROUPS 同源。 */
export const IMPORTABLE_RE = new RegExp(
  `(?:${ALL_EXTENSIONS.map((ext) => ext.slice(1)).join("|")})$`,
  "i",
);

/** file input 的 accept 清单：与 FORMAT_GROUPS 同源。 */
export const ACCEPTED_EXTENSIONS = Object.freeze(ALL_EXTENSIONS.slice());
export const REPLACE_ACCEPT = ALL_EXTENSIONS.join(",");

/** 常见但不支持的扩展名对应的中文类别，用来把「为什么不收」说清楚。 */
export const UNSUPPORTED_FORMAT_LABELS = Object.freeze({
  ".epub": "电子书",
  ".mobi": "电子书",
  ".azw": "电子书",
  ".azw3": "电子书",
  ".pdfx": "PDF 变体",
  ".doc": "Word 文档",
  ".docx": "Word 文档",
  ".xls": "Excel 表格",
  ".xlsx": "Excel 表格",
  ".ppt": "PPT 演示文稿",
  ".pptx": "PPT 演示文稿",
  ".zip": "压缩包",
  ".rar": "压缩包",
  ".7z": "压缩包",
  ".mp3": "音频",
  ".wav": "音频",
  ".flac": "音频",
  ".m4a": "音频",
  ".exe": "可执行程序",
});

function str(value) {
  return typeof value === "string" ? value : "";
}

/** 取文件名最后一段并转小写扩展名（含点）。 */
export function extensionOfName(name) {
  const clean = str(name).replace(/\\/g, "/").split("/").pop() || "";
  const dot = clean.lastIndexOf(".");
  return dot > 0 ? clean.slice(dot).toLowerCase() : "";
}

export function baseNameOfPath(name) {
  return str(name).replace(/\\/g, "/").split("/").pop() || "";
}

/** 按扩展名判定资源类别：image / pdf / text / video；不支持返回空串。 */
export function kindOfExtension(ext) {
  const key = str(ext).toLowerCase();
  if (IMAGE_MIME[key]) return "image";
  if (PDF_MIME[key]) return "pdf";
  if (TEXT_MIME[key]) return "text";
  if (VIDEO_MIME[key]) return "video";
  return "";
}

export function mimeOfExtension(ext) {
  const key = str(ext).toLowerCase();
  return IMAGE_MIME[key] || PDF_MIME[key] || TEXT_MIME[key] || VIDEO_MIME[key] || "application/octet-stream";
}

export function isSupportedImportName(name) {
  return Boolean(kindOfExtension(extensionOfName(name)));
}

export function isPdfName(name) {
  return kindOfExtension(extensionOfName(name)) === "pdf";
}

/** 明确的支持格式清单（一行中文，错误提示与帮助面板共用）。 */
export function formatListText() {
  const extLabel = (ext) => ext.replace(/^\./, "").toUpperCase();
  return FORMAT_GROUPS.map((group) => `${group.label}（${group.extensions.map(extLabel).join(" / ")}）`).join("；");
}

/** 带大小 / 批次数值的支持格式清单。 */
export function formatListDetailedText() {
  const extLabel = (ext) => ext.replace(/^\./, "").toUpperCase();
  return FORMAT_GROUPS.map((group) => `${group.label}（${group.extensions.map(extLabel).join(" / ")}；${group.limit}）`).join("；");
}

/** 单个不支持文件的可读描述：book.epub（.epub 电子书）。 */
export function describeUnsupportedFormat(name) {
  const base = baseNameOfPath(name) || "未命名文件";
  const ext = extensionOfName(name);
  if (!ext) return `${base}（无扩展名）`;
  const label = UNSUPPORTED_FORMAT_LABELS[ext];
  return label ? `${base}（${ext} ${label}）` : `${base}（${ext}）`;
}

/** 不支持格式的统一提示：列最多 3 个文件 + 明确的支持格式清单。 */
export function unsupportedFormatMessage(input) {
  const names = (Array.isArray(input) ? input : [input]).map((item) => str(item).trim()).filter(Boolean);
  const shown = names.slice(0, 3).map(describeUnsupportedFormat).join("、");
  const more = names.length > 3 ? ` 等 ${names.length} 份` : "";
  return `不支持的文件格式：${shown}${more}。当前支持：${formatListDetailedText()}`;
}

/**
 * 导入批次规划：区分可导入 / 不支持，并在超安全上限时整批拒绝。
 * 返回 blocking=true 时界面立即提示且不写任何文件。
 */
export function planImportBatch(files) {
  const list = Array.from(files || []).map((file) => ({
    file,
    name: str(file && file.name).trim(),
  }));
  const accepted = [];
  const unsupported = [];
  for (const item of list) {
    if (isSupportedImportName(item.name)) accepted.push(item.file);
    else unsupported.push(item.name || "未命名文件");
  }
  const pdfCount = accepted.filter((file) => isPdfName(file && file.name)).length;
  if (pdfCount > PDF_BATCH_LIMIT) {
    return {
      ok: false,
      blocking: true,
      reason: "pdf-batch-limit",
      accepted: [],
      unsupported,
      pdfCount,
      message: `本批有 ${pdfCount} 份 PDF，超过单次同时导入上限 ${PDF_BATCH_LIMIT} 份 PDF；请分批拖入，这一批没有写入任何文件。`,
    };
  }
  if (accepted.length > IMPORT_BATCH_LIMIT) {
    return {
      ok: false,
      blocking: true,
      reason: "batch-limit",
      accepted: [],
      unsupported,
      pdfCount,
      message: `本批有 ${accepted.length} 份文件，超过单次导入上限 ${IMPORT_BATCH_LIMIT} 份；请分批拖入，这一批没有写入任何文件。`,
    };
  }
  let notice = "";
  if (unsupported.length) {
    notice = `${unsupportedFormatMessage(unsupported)}。${accepted.length ? `已跳过不支持的 ${unsupported.length} 份，其余继续导入。` : "本次没有导入任何文件。"}`;
  }
  return {
    ok: accepted.length > 0,
    blocking: false,
    reason: unsupported.length ? "unsupported" : "",
    accepted,
    unsupported,
    pdfCount,
    message: notice,
  };
}

/**
 * 多文件拖入的可见槽位：按最多 4 列铺开，行列间距都大于临时文件摞的 48px 判定，
 * 避免刚拖进来的文件被自动成摞藏起来（最近 PDF 不可见）。
 */
export function importGridPositions(count, origin = { x: 0, y: 0 }, options = {}) {
  const total = Math.max(0, Math.floor(Number(count) || 0));
  if (!total) return [];
  const maxCols = Math.max(1, Math.min(6, Math.floor(Number(options.maxCols) || 4)));
  const cols = Math.max(1, Math.min(maxCols, Math.ceil(Math.sqrt(total))));
  const stepX = Number.isFinite(Number(options.stepX)) ? Number(options.stepX) : 384;
  const stepY = Number.isFinite(Number(options.stepY)) ? Number(options.stepY) : 284;
  const ox = Number(origin && origin.x) || 0;
  const oy = Number(origin && origin.y) || 0;
  return Array.from({ length: total }, (_, index) => ({
    x: ox + (index % cols) * stepX,
    y: oy + Math.floor(index / cols) * stepY,
  }));
}

/**
 * Obsidian / JSON Canvas 文件节点的相对路径归一：
 * 统一正斜杠、去掉开头的 ./ 与 /，让 assets/<name> 在 Obsidian 仓库里可直接定位。
 * 外部链接（http/https/data/file）原样保留，不强行改写成仓库相对路径。
 */
export function normalizeObsidianFileRef(input) {
  let text = str(input).trim();
  if (!text) return "";
  if (/^(?:https?:|data:|file:)/i.test(text)) return text;
  text = text.replace(/\\/g, "/").replace(/\/+/g, "/");
  while (text.startsWith("./")) text = text.slice(2);
  text = text.replace(/^\/+/, "");
  return text;
}

/** 判断一个 file 引用是否是 Obsidian 可识别的仓库内相对路径。 */
export function isObsidianRelativeFileRef(input) {
  const text = str(input).trim();
  if (!text) return false;
  if (/^(?:https?:|data:|file:)/i.test(text)) return false;
  if (/^[A-Za-z]:/.test(text)) return false;
  if (text.includes("\\")) return false;
  if (text.startsWith("/")) return false;
  if (text.split("/").some((part) => part === ".." || part === ".")) return false;
  return true;
}