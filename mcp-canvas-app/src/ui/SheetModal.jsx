import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MarkdownView } from "./MarkdownView.jsx";
import { titleOf } from "./canvas-model.js";
import {
  advanceBlueprintPreview,
  getBlueprintSample,
  listBlueprintSamples,
  planBlueprintPreview,
} from "../core/blueprint.js";
import { cardCaptionOf, cardTitleOf } from "../core/canvas-store.js";
import { REPLACE_ACCEPT, formatListText } from "../core/file-formats.js";
import {
  toggleBoldInSelection,
  toggleHeadingInSelection,
  toggleListInSelection,
} from "../core/markdown-format.js";

/** T20 PDF 缩放档位：默认适宽（fit），其余按百分比缩放。 */
const PDF_ZOOM_STEPS = [75, 100, 125, 150];

/** 右侧读写栏能读的代码与日志后缀：双击这类文件卡直接滑出右侧栏。 */
const TEXT_RE = /\.(md|markdown|txt|sql|json|csv|py|js|mjs|jsx|ts|tsx|html|css|log|ya?ml)$/i;
const PDF_RE = /\.pdf$/i;
const IMAGE_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const VIDEO_RE = /\.(mp4|webm|mov)$/i;

/** 右侧栏宽度：默认 44%，可拖左边分隔条在 32%–78% 之间连续调宽；< 720px 自动铺满。 */
const DRAWER_MIN = 32;
const DRAWER_MAX = 78;
const DRAWER_DEFAULT = 44;
const DRAWER_NARROW = 720;
const WIDTH_KEY = "cmv-drawer-width";
/** 可编辑正文安全阈值与分段大小：超过 10 万字标为大文件只读分段浏览。 */
const EDITABLE_LIMIT = 100000;
const PAGE_CHARS = 50000;

function readSavedWidth() {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= DRAWER_MIN && raw <= DRAWER_MAX) return raw;
  } catch (err) {
    // 无本地存储时静默回落到默认宽度。
  }
  return DRAWER_DEFAULT;
}

function isNarrowNow() {
  return typeof window !== "undefined" && window.innerWidth < DRAWER_NARROW;
}

/** base64 数据地址 → 内存 Blob URL；调用方负责在收起时释放。 */
function blobUrlOf(dataUri) {
  const raw = String(dataUri || "");
  const comma = raw.indexOf(",");
  if (comma < 0) return "";
  const head = raw.slice(0, comma);
  const body = raw.slice(comma + 1);
  const isBase64 = /;base64/i.test(head);
  const binary = isBase64 ? atob(body) : decodeURIComponent(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
}

/** V08：媒体摘要里的 7 色参考色板兜底色（低饱和纸灰，绝不含纯白）。 */
const PALETTE_FALLBACK = Object.freeze([
  "#F2F0E5", "#E0DED3", "#C4C2B8", "#8F8D86", "#5E5C57", "#2B2A28", "#BC5215",
]);

function safeHexColor(value) {
  const raw = String(value || "").trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(raw) ? raw : "";
}

function ensureSevenPalette(colors) {
  const out = [];
  const list = Array.isArray(colors) ? colors : [];
  for (const item of list) {
    const hex = safeHexColor(item);
    if (hex && !out.includes(hex)) out.push(hex);
    if (out.length >= 7) break;
  }
  let cursor = 0;
  while (out.length < 7 && cursor < PALETTE_FALLBACK.length) {
    if (!out.includes(PALETTE_FALLBACK[cursor])) out.push(PALETTE_FALLBACK[cursor]);
    cursor += 1;
  }
  while (out.length < 7) out.push(PALETTE_FALLBACK[out.length % PALETTE_FALLBACK.length]);
  return out.slice(0, 7);
}

function formatAssetDate(iso) {
  const date = new Date(String(iso || ""));
  if (!iso || Number.isNaN(date.getTime())) return "—";
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatAssetBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${Math.round(n)} B`;
}

/** 从已加载的 img 上取真实像素，量化出最多 7 个代表色；失败时返回空表。 */
function paletteFromImageElement(img) {
  try {
    if (typeof document === "undefined" || !img) return [];
    const size = 48;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return [];
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    const buckets = new Map();
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 24) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const cur = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
      cur.count += 1;
      cur.r += r;
      cur.g += g;
      cur.b += b;
      buckets.set(key, cur);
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
    return picked.map((item) => `#${[item.r, item.g, item.b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`);
  } catch {
    return [];
  }
}

/** 提案差异：按行对齐，旧文划掉、新文加下划线，不做任何字符级炫技。 */
function ProposalDiff({ proposal, text }) {
  const before = String(text || "").split("\n");
  const after = String(proposal.afterText || "").split("\n");
  const max = Math.max(before.length, after.length);
  const rows = [];
  for (let i = 0; i < max; i += 1) {
    const oldLine = before[i];
    const newLine = after[i];
    if (oldLine === newLine) {
      if (oldLine !== undefined) rows.push({ kind: "same", line: oldLine, index: i });
      continue;
    }
    if (oldLine !== undefined) rows.push({ kind: "old", line: oldLine, index: i });
    if (newLine !== undefined) rows.push({ kind: "new", line: newLine, index: i });
  }
  return (
    <div className="sheet-diff" role="group" aria-label="待审修订">
      <div className="sheet-diff-head">
        <span className="sheet-diff-kicker">硫酸纸上的修订</span>
        <span className="sheet-diff-note">只有你点「印入」才落盘</span>
      </div>
      <pre className="sheet-diff-body">
        {rows.map((row) => (
          <span key={`${row.kind}-${row.index}`} className={`sheet-diff-line is-${row.kind}`}>
            {row.kind === "old" ? "− " : row.kind === "new" ? "+ " : "  "}
            {row.line || " "}
            {"\n"}
          </span>
        ))}
      </pre>
    </div>
  );
}

/**
 * 右侧滑入读写栏：实色纸面 + 1px 细描边，绝不铺全局黑幕、也不新增磨砂层。
 * 打开时左半边画布照常平移、缩放、看邻近卡片；合上只提交正文，视野一概不动。
 */
export function SheetModal({
  node,
  meta,
  pairedCard,
  onSaveText,
  onFitHeight,
  onResolveProposal,
  onRollback,
  onOpenVaultFile,
  onReadAsset,
  onDescribeAsset,
  onSaveMediaMeta,
  onReplaceMediaFile,
  onClose,
  theme,
}) {
  const isNode = Boolean(node);
  const metaEntry = (meta && meta.nodesMeta ? meta.nodesMeta[node?.id] : null) || {};
  const file = String(node?.data?.file || "");
  const isFileNode = isNode && (node.type === "media" || node.type === "file");
  const isPdf = isFileNode && PDF_RE.test(file);
  const isImageDoc = isFileNode && IMAGE_RE.test(file) && !isPdf;
  const isSvgDoc = isImageDoc && /\.svg$/i.test(file);
  const isVideoDoc = isFileNode && VIDEO_RE.test(file);
  const isCodeDoc = isFileNode && TEXT_RE.test(file) && !isPdf;
  const isBlueprint = isNode && !isFileNode && (
    node.type === "blueprint"
    || metaEntry.display === "frameless-media"
    || metaEntry.role === "frameless-media"
    || /<svg[\s>]/i.test(String(node.data?.text || ""))
  );
  const canEdit = isNode && !isFileNode && metaEntry.locked !== true;
  const original = String(node?.data?.text || "");
  const title = String(node?.data?.title || "").trim()
    || titleOf(original || file, 62)
    || (isPdf ? "纸面文档" : "未命名卡");

  const [draft, setDraft] = useState(original);
  const [bpPreview, setBpPreview] = useState(() => {
    const plan = isBlueprint ? planBlueprintPreview(original) : { ok: false, svg: "", error: "" };
    return { svg: plan.ok ? plan.svg : "", error: plan.ok ? "" : plan.error, seq: 0 };
  });
  const mediaBaseTitle = cardTitleOf(metaEntry.title || node?.data?.title || "");
  const mediaBaseCaption = cardCaptionOf(metaEntry.caption || node?.data?.caption || "");
  const [mediaTitle, setMediaTitle] = useState(mediaBaseTitle);
  const [mediaCaption, setMediaCaption] = useState(mediaBaseCaption);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [mode, setMode] = useState("preview");
  const [pdfUrl, setPdfUrl] = useState("");
  const [pdfState, setPdfState] = useState("idle");
  const [pdfNote, setPdfNote] = useState("");
  const [pdfZoom, setPdfZoom] = useState("fit");
  const [sourceSelection, setSourceSelection] = useState({ start: 0, end: 0 });
  const [mediaSrc, setMediaSrc] = useState("");
  const [mediaNote, setMediaNote] = useState("");
  const [mediaLoading, setMediaLoading] = useState(false);
  // V08：媒体摘要（仅在选中媒体卡时只读加载）与从图片像素/工具摘要得到的 7 色参考色板。
  const [assetInfo, setAssetInfo] = useState(null);
  const [assetInfoLoading, setAssetInfoLoading] = useState(false);
  const [naturalDims, setNaturalDims] = useState({ width: 0, height: 0 });
  const [imagePalette, setImagePalette] = useState([]);
  const [filePage, setFilePage] = useState({
    offset: 0, end: 0, text: "", totalChars: 0, truncated: false,
    hasMore: false, nextOffset: null, loading: false, error: "",
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [widthPct, setWidthPct] = useState(readSavedWidth);
  const [full, setFull] = useState(false);
  const [narrow, setNarrow] = useState(isNarrowNow);
  const [dragging, setDragging] = useState(false);
  const draftRef = useRef(original);
  const sourceRef = useRef(null);
  const mediaTitleRef = useRef(mediaBaseTitle);
  const mediaCaptionRef = useRef(mediaBaseCaption);
  const mediaBaseRef = useRef({ title: mediaBaseTitle, caption: mediaBaseCaption, locked: metaEntry.locked === true });
  const mediaFileRef = useRef(null);
  const blobRef = useRef("");
  const closedRef = useRef(false);
  const proposal = node?.data?.proposal || null;
  const paletteSource = assetInfo && Array.isArray(assetInfo.palette) && assetInfo.palette.length
    ? assetInfo.palette
    : imagePalette;
  const palette7 = ensureSevenPalette(paletteSource);
  const realWidth = naturalDims.width || Number(assetInfo?.width) || 0;
  const realHeight = naturalDims.height || Number(assetInfo?.height) || 0;
  const assetFileName = String(assetInfo?.name || file.split("/").pop() || "未命名素材");
  const assetDimText = realWidth > 0 && realHeight > 0
    ? `${realWidth} × ${realHeight} px`
    : (assetInfoLoading ? "读取中…" : "尺寸未知");
  const assetDateText = assetInfo?.modifiedAt
    ? formatAssetDate(assetInfo.modifiedAt)
    : (assetInfoLoading ? "读取中…" : "—");
  const assetBytesText = assetInfo
    ? formatAssetBytes(assetInfo.sizeBytes)
    : (assetInfoLoading ? "读取中…" : "—");

  draftRef.current = draft;
  mediaTitleRef.current = mediaTitle;
  mediaCaptionRef.current = mediaCaption;
  mediaBaseRef.current = { title: mediaBaseTitle, caption: mediaBaseCaption, locked: metaEntry.locked === true };

  // 换节点就换草稿与文件状态：右侧栏永远对着当前这张卡，不把上一张的改动带过去。
  useEffect(() => {
    setDraft(original);
    draftRef.current = original;
    const initialPlan = isBlueprint ? planBlueprintPreview(original) : { ok: false, svg: "", error: "" };
    setBpPreview({
      svg: initialPlan.ok ? initialPlan.svg : "",
      error: initialPlan.ok ? "" : initialPlan.error,
      seq: 0,
    });
    const resetTitle = cardTitleOf(metaEntry.title || node?.data?.title || "");
    const resetCaption = cardCaptionOf(metaEntry.caption || node?.data?.caption || "");
    setMediaTitle(resetTitle);
    setMediaCaption(resetCaption);
    mediaTitleRef.current = resetTitle;
    mediaCaptionRef.current = resetCaption;
    setMediaBusy(false);
    setMediaError("");
    setMode(isBlueprint ? "split" : "preview");
    setFilePage({
      offset: 0, end: 0, text: "", totalChars: 0, truncated: false,
      hasMore: false, nextOffset: null, loading: false, error: "",
    });
    setMediaSrc("");
    setMediaNote("");
    setMediaLoading(false);
    setAssetInfo(null);
    setAssetInfoLoading(false);
    setNaturalDims({ width: 0, height: 0 });
    setImagePalette([]);
    setPdfUrl("");
    setPdfState("idle");
    setPdfNote("");
    setPdfZoom("fit");
    setSourceSelection({ start: 0, end: 0 });
    setHistoryOpen(false);
    closedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id]);

  // 蓝图源码每次变化都过一遍检查：合法才换画面并递增 seq 触发淡切；非法保留上次合法画面并给中文报错。
  useEffect(() => {
    if (!isBlueprint) return;
    setBpPreview((prev) => advanceBlueprintPreview(prev, draft));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, isBlueprint, node?.id]);

  // 窄视口（< 720px）自动铺满全宽；窗口拉宽后回到可调宽度的右侧栏。
  useEffect(() => {
    const onResize = () => setNarrow(isNarrowNow());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 拖动左边分隔条连续调宽，松手后把宽度记进本地存储。
  useEffect(() => {
    if (!dragging) return undefined;
    const onMove = (event) => {
      if (isNarrowNow()) return;
      const pct = ((window.innerWidth - event.clientX) / window.innerWidth) * 100;
      const next = Math.min(DRAWER_MAX, Math.max(DRAWER_MIN, Math.round(pct * 10) / 10));
      setFull(false);
      setWidthPct(next);
    };
    const onUp = () => setDragging(false);
    const prevSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragging]);

  useEffect(() => {
    if (dragging) return;
    try {
      localStorage.setItem(WIDTH_KEY, String(widthPct));
    } catch (err) {
      // 无本地存储时不记宽度。
    }
  }, [dragging, widthPct]);

  // 文本 / 代码 / 数据 / 日志文件：双击后分段只读，不把 15 万字一次性塞进 DOM。
  useEffect(() => {
    if (!isCodeDoc) return undefined;
    const token = { alive: true };
    loadFilePage(0, token);
    return () => { token.alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCodeDoc, file, node?.id]);

  async function loadFilePage(offset, aliveRef) {
    if (!onReadAsset || !file) {
      setFilePage((prev) => ({
        ...prev, loading: false, error: "当前通道读不到本地文件：请点『系统打开原文件』。",
      }));
      return;
    }
    setFilePage((prev) => ({ ...prev, loading: true, error: "" }));
    try {
      const res = await onReadAsset(file, { offset, maxChars: PAGE_CHARS });
      if (aliveRef && aliveRef.alive === false) return;
      if (!res || res.kind !== "text") {
        setFilePage((prev) => ({
          ...prev, loading: false, error: (res && res.note) || "读不到这段内容：请点『系统打开原文件』。",
        }));
        return;
      }
      const start = Number(res.offset);
      const end = Number(res.end);
      const text = String(res.text || "");
      const usedStart = Number.isFinite(start) ? start : offset;
      const usedEnd = Number.isFinite(end) ? end : usedStart + Array.from(text).length;
      const total = Number(res.totalChars);
      const totalChars = Number.isFinite(total) ? total : usedEnd;
      setFilePage({
        offset: usedStart,
        end: usedEnd,
        text,
        totalChars,
        truncated: res.truncated === true || totalChars > EDITABLE_LIMIT,
        hasMore: res.hasMore === true || (res.nextOffset !== null && res.nextOffset !== undefined),
        nextOffset: res.nextOffset !== null && res.nextOffset !== undefined ? Number(res.nextOffset) : null,
        loading: false,
        error: "",
      });
    } catch (err) {
      if (aliveRef && aliveRef.alive === false) return;
      setFilePage((prev) => ({
        ...prev, loading: false, error: `读取失败：${err && err.message ? err.message : err}`,
      }));
    }
  }

  // PDF 数据按需取一次，转成内存 Blob URL；换文件、合上、卸载三处都释放。
  useEffect(() => {
    if (!isPdf || !file || typeof document === "undefined") return undefined;
    let alive = true;
    setPdfState("loading");
    setPdfNote("");
    (async () => {
      try {
        const res = onReadAsset ? await onReadAsset(file) : null;
        if (!alive) return;
        if (res && res.dataUri) {
          const url = blobUrlOf(res.dataUri);
          blobRef.current = url;
          setPdfUrl(url);
          setPdfState("ready");
        } else {
          setPdfState("fallback");
          setPdfNote(res && res.note ? res.note : "当前环境不内嵌 PDF：用系统默认阅读器打开更稳。");
        }
      } catch (err) {
        if (!alive) return;
        setPdfState("fallback");
        setPdfNote(`读取失败：${err && err.message ? err.message : err}`);
      }
    })();
    return () => {
      alive = false;
      const current = blobRef.current;
      blobRef.current = "";
      if (current) URL.revokeObjectURL(current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPdf, file, node?.id]);

  // 图片 / 短视频素材：按需读回 dataUri 在右侧栏里预览。
  useEffect(() => {
    if (!(isImageDoc || isVideoDoc) || !file) return undefined;
    let alive = true;
    setMediaSrc("");
    setMediaNote("");
    setMediaLoading(true);
    (async () => {
      try {
        const res = onReadAsset ? await onReadAsset(file) : null;
        if (!alive) return;
        if (res && res.dataUri) setMediaSrc(res.dataUri);
        else setMediaNote(res && res.note ? res.note : "暂时读不到这个素材：点下方『系统打开原文件』。");
      } catch (err) {
        if (!alive) return;
        setMediaNote(`读取失败：${err && err.message ? err.message : err}`);
      } finally {
        if (alive) setMediaLoading(false);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isImageDoc, isVideoDoc, file, node?.id]);

  // V08：选中媒体卡时只读调用 describe_asset，拿文件名 / 真实尺寸 / 日期 / 参考色板。
  useEffect(() => {
    if (!isFileNode || !file) return undefined;
    let alive = true;
    setAssetInfo(null);
    setAssetInfoLoading(Boolean(onDescribeAsset));
    (async () => {
      try {
        const res = onDescribeAsset ? await onDescribeAsset(file) : null;
        if (alive && res && typeof res === "object") setAssetInfo(res);
      } catch {
        if (alive) setAssetInfo(null);
      } finally {
        if (alive) setAssetInfoLoading(false);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFileNode, file, node?.id]);

  // Esc 先提交再合上：捕获阶段拦下，不让画布快捷键先吃掉这次按键。
  useEffect(() => {
    if (!isNode) return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNode, node?.id]);

  if (!isNode) return null;

  /**
   * V15：一键切换内置蓝图样张。
   * 写入草稿后会触发 V07 安全预览（advanceBlueprintPreview 淡切）；同时调 onSaveText 落盘，
   * 内部 updateText 自带 pushHistory，点一次错换只需一步撤销就能回到原图。
   */
  function applyBlueprintSample(kind) {
    if (!canEdit) return;
    const sample = getBlueprintSample(kind);
    if (!sample) return;
    const next = sample.markup;
    closedRef.current = false;
    draftRef.current = next;
    setDraft(next);
    setBpPreview((prev) => advanceBlueprintPreview(prev, next));
    if (next !== original) onSaveText(node.id, next);
  }

  function commitText() {
    if (!canEdit) return;
    const next = String(draftRef.current || "").replace(/\s+$/, "");
    if (next !== original) onSaveText(node.id, next);
  }

  function commitMediaMeta() {
    const base = mediaBaseRef.current;
    if (!isFileNode || base.locked) return;
    const title = cardTitleOf(mediaTitleRef.current);
    const caption = cardCaptionOf(mediaCaptionRef.current);
    if (title === base.title && caption === base.caption) return;
    if (typeof onSaveMediaMeta === "function") onSaveMediaMeta(node.id, { title, caption });
  }

  function finish() {
    if (closedRef.current) return;
    closedRef.current = true;
    commitText();
    commitMediaMeta();
    onClose();
  }

  async function rollback(targetVersion) {
    if (!onRollback || busy) return;
    setBusy(true);
    try {
      await onRollback(targetVersion);
      setHistoryOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function decide(decision) {
    if (!proposal || !onResolveProposal || busy) return;
    setBusy(true);
    try {
      await onResolveProposal(proposal.id, decision);
    } finally {
      setBusy(false);
    }
  }

  /** T20：选中文字轻格式（粗体 / 标题 / 列表），只改 Markdown 草稿，不引第三方编辑器。 */
  function applyInlineFormat(kind) {
    if (!canEdit || isBlueprint) return;
    const el = sourceRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    if (!(start < end)) return;
    const current = String(draftRef.current ?? "");
    const result = kind === "bold"
      ? toggleBoldInSelection(current, start, end)
      : kind === "heading"
        ? toggleHeadingInSelection(current, start, end)
        : toggleListInSelection(current, start, end);
    if (result.text === current) return;
    draftRef.current = result.text;
    setDraft(result.text);
    setSourceSelection({ start: result.start, end: result.end });
    requestAnimationFrame(() => {
      const node = sourceRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(result.start, result.end);
    });
  }

  const versions = pairedCard && Array.isArray(pairedCard.versions) ? pairedCard.versions : [];
  const currentVersion = pairedCard ? pairedCard.version : "";
  const kindLabel = isPdf ? "纸面文档"
    : isImageDoc ? "图片素材"
      : isVideoDoc ? "短视频素材"
        : isBlueprint ? "原理蓝图"
          : isCodeDoc ? "代码 / 日志" : "长文卡";
  const kindKey = isPdf ? "pdf"
    : isImageDoc ? "image"
      : isVideoDoc ? "video"
        : isBlueprint ? "blueprint"
          : isCodeDoc ? "code" : "text";
  const isBigFile = isCodeDoc && (filePage.totalChars > EDITABLE_LIMIT || filePage.truncated);
  const paperStyle = narrow || full ? { width: "100%" } : { width: `${widthPct}%` };
  const showFormatBar = canEdit && !isBlueprint && sourceSelection.start < sourceSelection.end;
  const pdfZoomKey = pdfZoom === "fit" ? "fit" : String(pdfZoom);
  const pdfHash = pdfZoom === "fit" ? "view=FitH" : `zoom=${pdfZoom}`;

  return createPortal((
    <div className={`sheet-layer is-drawer${dragging ? " is-dragging" : ""}`} data-theme={theme === "dark" ? "dark" : undefined}>
      <div className="sheet-scrim" role="presentation" />
      <section
        className="sheet-paper"
        role="dialog"
        aria-label={`${title}：右侧读写栏`}
        aria-modal="false"
        data-kind={kindKey}
        data-drawer="right"
        data-full={full ? "true" : undefined}
        data-narrow={narrow ? "true" : undefined}
        data-width={narrow || full ? "100" : String(widthPct)}
        style={paperStyle}
        onClick={(event) => event.stopPropagation()}
      >
        {/* 左边界：细条点一下收回（Esc 同效），分隔条拖动连续调宽，双击还原 44%。 */}
        <button
          type="button"
          className="sheet-dismiss-rail"
          title="点一下合上右侧栏（Esc）"
          aria-label="点左侧边界合上右侧栏"
          onClick={finish}
        >
          <span aria-hidden="true">›</span>
        </button>
        <div
          className="sheet-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调宽右侧读写栏"
          aria-valuemin={DRAWER_MIN}
          aria-valuemax={DRAWER_MAX}
          aria-valuenow={Math.round(widthPct)}
          data-dragging={dragging ? "true" : undefined}
          title="拖动调宽（32%–78%），双击还原 44%"
          onPointerDown={(event) => {
            if (event.button !== undefined && event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            if (!isNarrowNow()) setDragging(true);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            setFull(false);
            setWidthPct(DRAWER_DEFAULT);
          }}
        />

        <header className="sheet-head">
          <div className="sheet-title-block">
            <span className="sheet-kicker">{kindLabel}</span>
            <h2 className="sheet-title" title={title}>{title}</h2>
          </div>
          {pairedCard && pairedCard.cardPath ? (
            <div className="sheet-version">
              <span className="sheet-version-badge" title={pairedCard.cardPath}>{currentVersion || "v1.0"}</span>
              <button
                type="button"
                className="text-btn"
                aria-expanded={historyOpen}
                disabled={!versions.length}
                title={versions.length ? "只读翻看已保存的历史版本" : "这张画布还没有配对知识卡的历史版本"}
                onClick={() => setHistoryOpen((open) => !open)}
              >
                版本历史
              </button>
            </div>
          ) : null}
          {metaEntry.locked ? <span className="sheet-lock">已锁定</span> : null}
          {!narrow ? (
            <button
              type="button"
              className="text-btn sheet-full-toggle"
              title={full ? "还原到可调宽的右侧栏（默认 44%）" : "全屏阅读：撑满整个画布宽度，纯文本自动限宽居中"}
              aria-pressed={full}
              onClick={() => setFull((value) => !value)}
            >
              {full ? "还原" : "全屏"}
            </button>
          ) : null}
          <button type="button" className="icon-btn sheet-close" title="合上（Esc）" aria-label="合上右侧栏" onClick={finish}>
            ×
          </button>
        </header>

        {canEdit ? (
          <div className="sheet-mode-bar">
            <button
              type="button"
              className="text-btn"
              data-on={mode === "preview" ? "true" : undefined}
              onClick={() => {
                setMode("preview");
                setSourceSelection({ start: 0, end: 0 });
              }}
            >
              预览
            </button>
            <button
              type="button"
              className="text-btn"
              data-on={mode === "source" || mode === "split" ? "true" : undefined}
              onClick={() => setMode(isBlueprint ? "split" : "source")}
            >
              {isBlueprint ? "源码 + 预览" : "源码（等宽）"}
            </button>
            <span className="sheet-mode-note">
              {isBlueprint ? "左侧改源码，右侧实时过消毒再渲染" : "手写 Markdown，预览只作对照"}
            </span>
          </div>
        ) : null}

        <div className="sheet-body">
          {isPdf ? (
            <div className="sheet-pdf">
              <div className="sheet-pdf-zoom" role="group" aria-label="PDF 缩放">
                {PDF_ZOOM_STEPS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className="text-btn"
                    data-on={pdfZoom === pct ? "true" : undefined}
                    aria-pressed={pdfZoom === pct}
                    title={`按 ${pct}% 缩放显示`}
                    onClick={() => setPdfZoom(pct)}
                  >
                    {pct}%
                  </button>
                ))}
                <button
                  type="button"
                  className="text-btn"
                  data-on={pdfZoom === "fit" ? "true" : undefined}
                  aria-pressed={pdfZoom === "fit"}
                  title="适宽：页面宽度贴合右侧栏"
                  onClick={() => setPdfZoom("fit")}
                >
                  适宽
                </button>
              </div>
              {pdfState === "ready" && pdfUrl ? (
                <div className="sheet-pdf-viewport">
                  <div className="sheet-pdf-frame" data-zoom={pdfZoomKey}>
                    <object
                      key={`${pdfUrl}-${pdfZoom}`}
                      className="sheet-pdf-object"
                      data={`${pdfUrl}#${pdfHash}`}
                      type="application/pdf"
                      aria-label={file}
                    >
                      <p className="sheet-pdf-fallback">
                        这个环境不内嵌 PDF：点顶栏「用系统默认阅读器打开」。
                      </p>
                    </object>
                  </div>
                </div>
              ) : (
                <p className="sheet-pdf-fallback">
                  {pdfState === "loading" ? "正在把这份 PDF 取回内存……" : pdfNote || "这份 PDF 暂时读不进来：点顶栏「用系统默认阅读器打开」。"}
                </p>
              )}
            </div>
          ) : isImageDoc ? (
            <div className="sheet-media" data-svg={isSvgDoc ? "true" : undefined}>
              {mediaSrc ? (
                isSvgDoc ? (
                  <div className="media-svg-mat sheet-svg-mat">
                    <img
                      src={mediaSrc}
                      alt={title}
                      draggable={false}
                      onLoad={(event) => {
                        const img = event.currentTarget;
                        const w = Number(img.naturalWidth);
                        const h = Number(img.naturalHeight);
                        if (w > 0 && h > 0) setNaturalDims({ width: w, height: h });
                        const extracted = paletteFromImageElement(img);
                        if (extracted.length) setImagePalette(extracted);
                      }}
                    />
                  </div>
                ) : (
                  <img
                    src={mediaSrc}
                    alt={title}
                    draggable={false}
                    onLoad={(event) => {
                      const img = event.currentTarget;
                      const w = Number(img.naturalWidth);
                      const h = Number(img.naturalHeight);
                      if (w > 0 && h > 0) setNaturalDims({ width: w, height: h });
                      const extracted = paletteFromImageElement(img);
                      if (extracted.length) setImagePalette(extracted);
                    }}
                  />
                )
              ) : (
                <p className="sheet-pdf-fallback">
                  {mediaLoading ? "正在读取素材……" : mediaNote || "暂时读不到这个素材：点下方『系统打开原文件』。"}
                </p>
              )}
            </div>
          ) : isVideoDoc ? (
            <div className="sheet-media">
              {mediaSrc ? (
                <video
                  src={mediaSrc}
                  controls
                  preload="metadata"
                  onLoadedMetadata={(event) => {
                    const video = event.currentTarget;
                    const w = Number(video.videoWidth);
                    const h = Number(video.videoHeight);
                    if (w > 0 && h > 0) setNaturalDims({ width: w, height: h });
                  }}
                />
              ) : (
                <p className="sheet-pdf-fallback">
                  {mediaLoading ? "正在读取素材……" : mediaNote || "暂时读不到这个短视频：点下方『系统打开原文件』。"}
                </p>
              )}
            </div>
          ) : isBlueprint ? (
            <>
              {canEdit ? (
                <div className="sheet-blueprint-samples" role="group" aria-label="一键切换内置蓝图样张">
                  <span className="sheet-blueprint-samples-label">内置样张</span>
                  {listBlueprintSamples().map((sample) => (
                    <button
                      key={sample.kind}
                      type="button"
                      className="text-btn sheet-blueprint-sample"
                      data-kind={sample.kind}
                      title={`${sample.title} · ${sample.summary}（可撤销）`}
                      onClick={() => applyBlueprintSample(sample.kind)}
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="sheet-split" data-mode={mode === "preview" ? "preview" : "split"}>
                <textarea
                  className="sheet-source shot-mono"
                  value={draft}
                  spellCheck={false}
                  readOnly={!canEdit}
                  onChange={(event) => setDraft(event.target.value)}
                  aria-label="蓝图 SVG 源码"
                />
                <div className="sheet-blueprint" data-stale={bpPreview.error ? "true" : undefined}>
                  {bpPreview.svg ? (
                    <div
                      key={bpPreview.seq}
                      className="sheet-blueprint-preview"
                      data-fade="true"
                      dangerouslySetInnerHTML={{ __html: bpPreview.svg }}
                    />
                  ) : (
                    <p className="md-empty">
                      {bpPreview.error ? "还没有合法画面：把左侧源码修好，预览会自动出现。" : "（还没有可渲染的蓝图）"}
                    </p>
                  )}
                  {bpPreview.error ? (
                    <p className="sheet-blueprint-error" role="alert">
                      {bpPreview.error}
                      {bpPreview.svg ? " 预览保留上次合法画面。" : ""}
                    </p>
                  ) : null}
                </div>
              </div>
            </>
          ) : isCodeDoc ? (
            <div className="sheet-code-wrap">
              {isBigFile ? (
                <div className="sheet-bigfile-bar" role="status">
                  <span className="sheet-bigfile-text">大文件只读分段浏览 · 完整内容请点『系统打开原文件』</span>
                  <span className="sheet-bigfile-meta">
                    {filePage.totalChars ? `第 ${filePage.offset + 1}–${filePage.end} 字 / 共 ${filePage.totalChars} 字` : ""}
                  </span>
                </div>
              ) : null}
              <pre className="sheet-doc shot-mono" data-offset={filePage.offset}>
                {filePage.loading
                  ? "正在读取文件……"
                  : (filePage.error || filePage.text || "（空文件，或者还没读到正文）")}
              </pre>
              {filePage.totalChars > PAGE_CHARS || filePage.offset > 0 ? (
                <div className="sheet-pager" role="group" aria-label="长文件分段翻页">
                  <button
                    type="button"
                    className="text-btn"
                    disabled={filePage.loading || filePage.offset <= 0}
                    onClick={() => loadFilePage(Math.max(0, filePage.offset - PAGE_CHARS))}
                  >
                    上一段
                  </button>
                  <span className="sheet-pager-info">
                    {`第 ${filePage.offset + 1}–${filePage.end} 字 / 共 ${filePage.totalChars} 字`}
                  </span>
                  <button
                    type="button"
                    className="text-btn"
                    disabled={filePage.loading || !filePage.hasMore}
                    onClick={() => loadFilePage(filePage.nextOffset !== null ? filePage.nextOffset : filePage.end)}
                  >
                    下一段
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="sheet-split" data-mode={mode === "preview" ? "preview" : mode}>
              <div className="sheet-source-wrap">
                {showFormatBar ? (
                  <div
                    className="sheet-format-bar"
                    role="toolbar"
                    aria-label="行内格式"
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <button
                      type="button"
                      className="sheet-format-btn"
                      data-format="bold"
                      title="给选中文字加粗（再点一次取消）"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyInlineFormat("bold")}
                    >
                      粗体
                    </button>
                    <button
                      type="button"
                      className="sheet-format-btn"
                      data-format="heading"
                      title="给选中行首加 / 去二级标题标记 ##"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyInlineFormat("heading")}
                    >
                      标题
                    </button>
                    <button
                      type="button"
                      className="sheet-format-btn"
                      data-format="list"
                      title="给选中每一行行首加 / 去列表标记 -"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyInlineFormat("list")}
                    >
                      列表
                    </button>
                  </div>
                ) : null}
                <textarea
                  ref={sourceRef}
                  className="sheet-source shot-mono"
                  value={draft}
                  spellCheck={false}
                  readOnly={!canEdit}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setSourceSelection({ start: event.target.selectionStart, end: event.target.selectionEnd });
                  }}
                  onSelect={(event) => {
                    const el = event.currentTarget;
                    setSourceSelection({ start: el.selectionStart, end: el.selectionEnd });
                  }}
                  onBlur={() => setSourceSelection({ start: 0, end: 0 })}
                  aria-label="卡片正文（Markdown）"
                />
              </div>
              <div className="sheet-preview">
                <MarkdownView text={draft} />
              </div>
            </div>
          )}

          {isFileNode ? (
            <section className="sheet-media-meta" aria-label="媒体卡标题与说明">
              <div className="sheet-media-meta-head">
                <span className="sheet-kicker">素材信息</span>
                {metaEntry.locked === true ? (
                  <span className="sheet-media-locked">已锁定：先解锁再改标题、说明或换文件</span>
                ) : (
                  <span className="sheet-media-tip">失焦或回车即保存；Esc 合上时也会带走改动</span>
                )}
              </div>
              <section className="sheet-media-facts" aria-label="素材只读摘要">
                <div className="sheet-media-facts-head">
                  <span className="sheet-kicker">只读摘要</span>
                  <span className="sheet-media-facts-tip">来自真实工作区资产与 describe_asset</span>
                </div>
                <dl className="sheet-media-fact-list">
                  <div className="sheet-media-fact">
                    <dt>文件名</dt>
                    <dd title={file}>{assetFileName}</dd>
                  </div>
                  <div className="sheet-media-fact">
                    <dt>真实尺寸</dt>
                    <dd data-asset-dims={realWidth > 0 && realHeight > 0 ? "true" : "false"}>{assetDimText}</dd>
                  </div>
                  <div className="sheet-media-fact">
                    <dt>日期</dt>
                    <dd data-asset-date={assetInfo?.modifiedAt ? "true" : "false"}>{assetDateText}</dd>
                  </div>
                  <div className="sheet-media-fact">
                    <dt>大小</dt>
                    <dd>{assetBytesText}</dd>
                  </div>
                </dl>
                <div className="sheet-media-palette-block">
                  <span className="sheet-media-label">7 色参考色板（只读摘要，不给媒体卡染色）</span>
                  <ul className="sheet-media-palette" aria-label="7 色参考色板">
                    {palette7.map((color, index) => (
                      <li key={`${color}-${index}`} className="sheet-media-palette-item" data-color={color}>
                        <span className="sheet-media-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
                        <code className="sheet-media-hex">{color}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
              <label className="sheet-media-field" htmlFor={`sheet-media-title-${node.id}`}>
                <span className="sheet-media-label">标题</span>
                <input
                  id={`sheet-media-title-${node.id}`}
                  className="sheet-media-input"
                  data-media-field="title"
                  type="text"
                  value={mediaTitle}
                  placeholder={file.split("/").pop() || "未命名素材"}
                  maxLength={80}
                  readOnly={metaEntry.locked === true}
                  disabled={mediaBusy || metaEntry.locked === true}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setMediaTitle(event.target.value);
                    mediaTitleRef.current = event.target.value;
                  }}
                  onBlur={commitMediaMeta}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                />
              </label>
              <label className="sheet-media-field" htmlFor={`sheet-media-caption-${node.id}`}>
                <span className="sheet-media-label">说明</span>
                <input
                  id={`sheet-media-caption-${node.id}`}
                  className="sheet-media-input"
                  data-media-field="caption"
                  type="text"
                  value={mediaCaption}
                  placeholder="一句话说明这份素材讲什么；留空就只显示标题或文件名"
                  maxLength={200}
                  readOnly={metaEntry.locked === true}
                  disabled={mediaBusy || metaEntry.locked === true}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setMediaCaption(event.target.value);
                    mediaCaptionRef.current = event.target.value;
                  }}
                  onBlur={commitMediaMeta}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                />
              </label>
              <div className="sheet-media-actions">
                <input
                  ref={mediaFileRef}
                  className="sheet-media-file-input"
                  type="file"
                  accept={REPLACE_ACCEPT}
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={async (event) => {
                    const picked = event.target.files && event.target.files[0];
                    event.target.value = "";
                    if (!picked || typeof onReplaceMediaFile !== "function") return;
                    setMediaBusy(true);
                    setMediaError("");
                    try {
                      const res = await onReplaceMediaFile(node.id, picked);
                      if (res && res.ok === false) {
                        setMediaError(res.reason === "locked"
                          ? "已锁定：先解锁再换文件"
                          : "替换没有完成：原文件保持不变");
                      }
                    } finally {
                      setMediaBusy(false);
                    }
                  }}
                />
                <button
                  type="button"
                  className="text-btn"
                  disabled={mediaBusy || metaEntry.locked === true}
                  title={metaEntry.locked === true
                    ? "已锁定：先解锁再换文件"
                    : "选一个本地文件，走 app_import_asset 安全导入到 assets/；旧文件保留，可撤销"}
                  onClick={() => {
                    if (mediaFileRef.current && typeof mediaFileRef.current.click === "function") {
                      mediaFileRef.current.click();
                    }
                  }}
                >
                  {mediaBusy ? "正在替换……" : "替换文件"}
                </button>
                {mediaError ? <span className="sheet-media-error" role="alert">{mediaError}</span> : null}
              </div>
              <p className="sheet-media-hint">支持格式：{formatListText()}</p>
            </section>
          ) : null}

          {proposal ? (
            <ProposalDiff proposal={proposal} text={original} />
          ) : null}

          {historyOpen ? (
            <aside className="sheet-history" aria-label="版本历史">
              <div className="sheet-history-head">
                <span>已保存的版本</span>
                <button type="button" className="text-btn" onClick={() => setHistoryOpen(false)}>收起</button>
              </div>
              <ul className="sheet-history-list">
                {versions.map((version) => (
                  <li key={version} data-current={version === currentVersion ? "true" : undefined}>
                    <span className="sheet-history-ver">{version}</span>
                    {version === currentVersion ? (
                      <span className="sheet-history-now">当前</span>
                    ) : (
                      <button
                        type="button"
                        className="text-btn"
                        disabled={busy || !onRollback}
                        title="以新版本号写回这一版的内容，旧版整份留在侧车"
                        onClick={() => rollback(version)}
                      >
                        回退到这版
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <p className="sheet-history-note">回退不覆盖历史：它先归档当前版，再以新版本号写回。</p>
            </aside>
          ) : null}
        </div>

        <footer className="sheet-foot">
          <span className="sheet-foot-note">
            {isPdf
              ? "PDF 只在内存里展开；合上就释放，不把文件挂在页面上。"
              : isFileNode
                ? "文件原文完整保存在 assets/；右侧栏只读浏览，不改写原文件。Esc 或点合上回到原位，视野一分不动。"
                : "Esc 或点合上：改动照常保存，背后画布的缩放与偏移一分不动。"}
          </span>
          {onFitHeight && canEdit && !isBlueprint ? (
            <button
              type="button"
              className="text-btn sheet-fit-height"
              title="按当前正文重新估算卡片高度（只在手动点它时才改，保存不会撑高邻居）"
              onClick={() => onFitHeight(node.id)}
            >
              适配内容高度
            </button>
          ) : null}
          {isPdf ? (
            <button type="button" className="text-btn primary" onClick={() => onOpenVaultFile(file)}>
              用系统默认阅读器打开
            </button>
          ) : null}
          {isFileNode && !isPdf ? (
            <button type="button" className="text-btn primary" onClick={() => onOpenVaultFile(file)}>
              系统打开原文件
            </button>
          ) : null}
          {proposal ? (
            <>
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                title="掀开这张硫酸纸：原卡一字不动"
                onClick={() => decide("reject")}
              >
                掀开
              </button>
              <button
                type="button"
                className="text-btn primary"
                disabled={busy}
                title="把修订印进原卡"
                onClick={() => decide("accept")}
              >
                印入
              </button>
            </>
          ) : null}
          <button type="button" className="text-btn primary" onClick={finish}>合上</button>
        </footer>
      </section>
    </div>
  ), document.body);
}