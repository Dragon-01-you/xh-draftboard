import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BlueprintPreview, MarkdownView } from "./MarkdownView.jsx";
import { titleOf } from "./canvas-model.js";
import { extractBlueprintSvg } from "../core/blueprint.js";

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
  const [mode, setMode] = useState("preview");
  const [pdfUrl, setPdfUrl] = useState("");
  const [pdfState, setPdfState] = useState("idle");
  const [pdfNote, setPdfNote] = useState("");
  const [mediaSrc, setMediaSrc] = useState("");
  const [mediaNote, setMediaNote] = useState("");
  const [mediaLoading, setMediaLoading] = useState(false);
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
  const blobRef = useRef("");
  const closedRef = useRef(false);
  const proposal = node?.data?.proposal || null;

  draftRef.current = draft;

  // 换节点就换草稿与文件状态：右侧栏永远对着当前这张卡，不把上一张的改动带过去。
  useEffect(() => {
    setDraft(original);
    draftRef.current = original;
    setMode(isBlueprint ? "split" : "preview");
    setFilePage({
      offset: 0, end: 0, text: "", totalChars: 0, truncated: false,
      hasMore: false, nextOffset: null, loading: false, error: "",
    });
    setMediaSrc("");
    setMediaNote("");
    setMediaLoading(false);
    setPdfUrl("");
    setPdfState("idle");
    setPdfNote("");
    setHistoryOpen(false);
    closedRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id]);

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

  function commitText() {
    if (!canEdit) return;
    const next = String(draftRef.current || "").replace(/\s+$/, "");
    if (next !== original) onSaveText(node.id, next);
  }

  function finish() {
    if (closedRef.current) return;
    closedRef.current = true;
    commitText();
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
              title={full ? "还原到可调宽的右侧栏（默认 44%）" : "撑满整个画布宽度"}
              aria-pressed={full}
              onClick={() => setFull((value) => !value)}
            >
              {full ? "还原" : "撑满"}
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
              onClick={() => setMode("preview")}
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
              {pdfState === "ready" && pdfUrl ? (
                <object className="sheet-pdf-object" data={pdfUrl} type="application/pdf" aria-label={file}>
                  <p className="sheet-pdf-fallback">
                    这个环境不内嵌 PDF：点顶栏「用系统默认阅读器打开」。
                  </p>
                </object>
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
                    <img src={mediaSrc} alt={title} draggable={false} />
                  </div>
                ) : (
                  <img src={mediaSrc} alt={title} draggable={false} />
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
                <video src={mediaSrc} controls preload="metadata" />
              ) : (
                <p className="sheet-pdf-fallback">
                  {mediaLoading ? "正在读取素材……" : mediaNote || "暂时读不到这个短视频：点下方『系统打开原文件』。"}
                </p>
              )}
            </div>
          ) : isBlueprint ? (
            <div className="sheet-split" data-mode={mode === "preview" ? "preview" : "split"}>
              <textarea
                className="sheet-source shot-mono"
                value={draft}
                spellCheck={false}
                readOnly={!canEdit}
                onChange={(event) => setDraft(event.target.value)}
                aria-label="蓝图 SVG 源码"
              />
              <div className="sheet-blueprint">
                <BlueprintPreview text={draft} />
              </div>
            </div>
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
              <textarea
                className="sheet-source shot-mono"
                value={draft}
                spellCheck={false}
                readOnly={!canEdit}
                onChange={(event) => setDraft(event.target.value)}
                aria-label="卡片正文（Markdown）"
              />
              <div className="sheet-preview">
                <MarkdownView text={draft} />
              </div>
            </div>
          )}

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