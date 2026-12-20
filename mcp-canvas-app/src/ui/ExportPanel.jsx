import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * V09 「导出与备份」面板：
 * - 快捷键 ⌘/Ctrl+E 打开（由 App 统一挂载），Esc 关闭，Tab 在面板内循环可达；
 * - 两条出口严格分开：
 *   1) Markdown 包 (.zip)：给人和普通编辑器，先看文件树预览与缺资源提醒，再下载；
 *   2) 结构化备份 (.zip)：给画布完整恢复，含校验清单与「从备份恢复」导入入口；
 * - 范围三选一：整个画布 / 当前文件夹 / 选中卡片；
 * - 动效只用 V10 令牌，减动效时由 CSS 统一即时收尾。
 */

const SCOPE_OPTIONS = [
  { id: "canvas", label: "整个画布", hint: "导出全部卡片、文件夹与资源" },
  { id: "folder", label: "当前文件夹", hint: "只导出所选文件夹、_folder.md 与成员卡" },
  { id: "selection", label: "选中卡片", hint: "只导出画布上当前选中的卡片" },
];

const RESTORE_MODES = [
  { id: "new", label: "恢复为新画布", hint: "遇到同名画布自动加 -restored 后缀，绝不覆盖原文件" },
  { id: "overwrite", label: "受保护覆盖当前画布", hint: "必须通过 mtimeMs 校验；磁盘有外部改动立即拒绝" },
];

function formatBytes(count) {
  const n = Number(count) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(2)} MiB`;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

function treeRowOf(path) {
  const isDir = path.endsWith("/");
  const trimmed = isDir ? path.slice(0, -1) : path;
  const depth = trimmed ? trimmed.split("/").length - 1 : 0;
  const leaf = trimmed.split("/").pop() || path;
  const kind = isDir ? "dir" : path.startsWith("assets/") || path.endsWith(".svg") ? "asset" : "file";
  return { isDir, depth, leaf, kind };
}

export function ExportPanel({
  bridge,
  live = false,
  canvasPath = "",
  canvasName = "画布",
  folders = [],
  folderId = "",
  initialScope = "canvas",
  selectedIds = [],
  expectedMtimeMs = 0,
  onBeforeExport,
  onRestored,
  onClose,
  onNotify,
}) {
  const [tab, setTab] = useState("markdown");
  const [scope, setScope] = useState(() => (SCOPE_OPTIONS.some((item) => item.id === initialScope) ? initialScope : "canvas"));
  const [folderChoice, setFolderChoice] = useState(() => folderId || (folders[0] ? folders[0].id : ""));
  const [preview, setPreview] = useState({ loading: false, error: "", data: null });
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [restoreFile, setRestoreFile] = useState(null);
  const [restoreMode, setRestoreMode] = useState("new");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreResult, setRestoreResult] = useState(null);
  const [restoreError, setRestoreError] = useState("");
  const panelRef = useRef(null);
  const fileInputRef = useRef(null);
  const requestSeq = useRef(0);
  const beforeExportRef = useRef(onBeforeExport);
  beforeExportRef.current = onBeforeExport;

  const selectedKey = useMemo(() => (Array.isArray(selectedIds) ? selectedIds.join("\u0001") : ""), [selectedIds]);
  const selectedList = useMemo(() => (selectedKey ? selectedKey.split("\u0001") : []), [selectedKey]);
  const folderOptions = useMemo(() => (Array.isArray(folders) ? folders : []), [folders]);
  const folderMissing = scope === "folder" && !folderChoice;
  const selectionEmpty = scope === "selection" && selectedList.length === 0;

  // 打开即聚焦面板本体：随后的 Tab 落到第一个控件，再沿 DOM 顺序在面板内循环。
  useEffect(() => {
    if (panelRef.current && typeof panelRef.current.focus === "function") panelRef.current.focus();
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
        if (typeof onClose === "function") onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const root = panelRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ));
      if (!focusables.length) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || active === root || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const canWork = Boolean(live && bridge);

  const loadPreview = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (!canWork) {
      setPreview({ loading: false, error: "", data: null });
      return;
    }
    if (selectionEmpty) {
      setPreview({ loading: false, error: "", data: null });
      return;
    }
    if (folderMissing) {
      setPreview({ loading: false, error: "还没有选择文件夹：先点选一个文件夹，或切换到其他范围", data: null });
      return;
    }
    setPreview({ loading: true, error: "", data: null });
    try {
      if (typeof beforeExportRef.current === "function") await beforeExportRef.current();
      const payload = tab === "markdown"
        ? {
          canvasPath,
          scope,
          folderId: scope === "folder" ? folderChoice : "",
          selectedIds: scope === "selection" ? selectedList : [],
          preview: true,
        }
        : { canvasPath, preview: true };
      const res = tab === "markdown"
        ? await bridge.exportMarkdown(payload)
        : await bridge.exportBackup(payload);
      if (seq !== requestSeq.current) return;
      setPreview({ loading: false, error: "", data: res || null });
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setPreview({ loading: false, error: err && err.message ? err.message : String(err), data: null });
    }
  }, [canWork, bridge, tab, scope, folderChoice, selectedKey, canvasPath, selectionEmpty, folderMissing]);

  useEffect(() => {
    loadPreview();
    return () => {
      requestSeq.current += 1;
    };
  }, [loadPreview]);

  const switchTab = (next) => {
    setTab(next);
    setError("");
    setNotice("");
  };

  const downloadCurrent = async () => {
    if (!canWork || busy) return;
    setError("");
    setNotice("");
    if (selectionEmpty) {
      setError("还没有选中卡片：先在画布上选中卡片，或切换到整个画布 / 当前文件夹");
      return;
    }
    if (folderMissing) {
      setError("请先选择要导出的文件夹");
      return;
    }
    setBusy("download");
    try {
      if (typeof beforeExportRef.current === "function") await beforeExportRef.current();
      const payload = tab === "markdown"
        ? {
          canvasPath,
          scope,
          folderId: scope === "folder" ? folderChoice : "",
          selectedIds: scope === "selection" ? selectedList : [],
          preview: false,
        }
        : { canvasPath, preview: false };
      const res = tab === "markdown"
        ? await bridge.exportMarkdown(payload)
        : await bridge.exportBackup(payload);
      if (!res || !res.base64) throw new Error("导出结果为空：没有拿到 ZIP 内容");
      await bridge.downloadBytes(res.fileName || `${canvasName}-export.zip`, res.base64, res.mimeType || "application/zip");
      const line = `已下载 ${res.fileName || "导出包"}（${formatBytes(res.sizeBytes)}）：${res.summary && res.summary.text ? res.summary.text : ""}`;
      setNotice(line);
      if (preview.data) setPreview((prev) => ({ ...prev, data: res }));
      if (typeof onNotify === "function") onNotify(line);
    } catch (err) {
      setError(err && err.message ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const pickRestoreFile = async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setRestoreError("");
    setRestoreResult(null);
    setNotice("");
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error("备份文件超过 32 MiB 上限");
      const buffer = await file.arrayBuffer();
      const base64 = bytesToBase64(new Uint8Array(buffer));
      setRestoreFile({ name: file.name, size: file.size, base64 });
      setNotice(`已选择备份：${file.name}（${formatBytes(file.size)}）`);
    } catch (err) {
      setRestoreFile(null);
      setRestoreError(err && err.message ? err.message : String(err));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const runRestore = async () => {
    if (!restoreFile || restoreBusy) return;
    setRestoreError("");
    setRestoreResult(null);
    if (!canWork) {
      setRestoreError("当前为只读预览：接上宿主或 standalone 后才能恢复写盘");
      return;
    }
    if (restoreMode === "overwrite" && !(Number(expectedMtimeMs) > 0)) {
      setRestoreError("受保护覆盖写入需要当前画布的 mtimeMs（请先载入真实画布）");
      return;
    }
    setRestoreBusy(true);
    try {
      const payload = { base64: restoreFile.base64 };
      if (restoreMode === "overwrite") {
        payload.mode = "overwrite";
        payload.canvasPath = canvasPath;
        payload.expectedMtimeMs = Number(expectedMtimeMs);
      }
      const res = await bridge.restoreBackup(payload);
      setRestoreResult(res || null);
      const line = `已恢复画布：${res.canvasPath}（${res.counts ? `${res.counts.nodes} 节点 · ${res.counts.edges} 连线` : ""} · 逐项差值 ${res.diffs ? res.diffs.total : 0}）`;
      setNotice(line);
      if (typeof onNotify === "function") onNotify(line);
      if (typeof onRestored === "function") await onRestored(res);
    } catch (err) {
      setRestoreError(err && err.message ? err.message : String(err));
    } finally {
      setRestoreBusy(false);
    }
  };

  const summary = preview.data ? preview.data.summary || {} : null;
  const missingList = preview.data && Array.isArray(preview.data.missingAssets) ? preview.data.missingAssets : [];
  const tree = preview.data && Array.isArray(preview.data.tree) ? preview.data.tree : [];

  return (
    <>
      <div className="export-scrim" aria-hidden="true" onClick={() => { if (typeof onClose === "function") onClose(); }} />
      <aside
        ref={panelRef}
        className="panel export-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        tabIndex={-1}
        data-panel="export"
      >
        <header className="export-head">
          <div>
            <span className="export-kicker">导出与备份 · ⌘/Ctrl+E</span>
            <h3 id="export-title" className="export-title">{canvasName || "当前画布"}</h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭导出与备份面板（Esc）"
            title="关闭（Esc）"
            onClick={() => { if (typeof onClose === "function") onClose(); }}
          >
            ×
          </button>
        </header>

        <div className="export-tabs" role="tablist" aria-label="导出出口">
          <button
            type="button"
            role="tab"
            id="export-tab-markdown"
            aria-selected={tab === "markdown"}
            aria-controls="export-pane-markdown"
            className="export-tab"
            data-on={tab === "markdown" ? "true" : "false"}
            onClick={() => switchTab("markdown")}
          >
            <span className="export-tab-main">Markdown 包 (.zip)</span>
            <span className="export-tab-sub">给人和普通编辑器：每卡一个 .md + assets</span>
          </button>
          <button
            type="button"
            role="tab"
            id="export-tab-backup"
            aria-selected={tab === "backup"}
            aria-controls="export-pane-backup"
            className="export-tab"
            data-on={tab === "backup" ? "true" : "false"}
            onClick={() => switchTab("backup")}
          >
            <span className="export-tab-main">结构化备份 (.zip)</span>
            <span className="export-tab-sub">给画布完整恢复：官方 .canvas + 完整侧车 + 校验清单</span>
          </button>
        </div>

        {!canWork ? (
          <p className="export-readonly" role="status">独立预览：导出与恢复要接上宿主或 npm run standalone 才能落盘。</p>
        ) : null}

        {tab === "markdown" ? (
          <section id="export-pane-markdown" role="tabpanel" aria-labelledby="export-tab-markdown" className="export-pane">
            <div className="export-field">
              <span className="export-label">导出范围</span>
              <div className="export-scopes" role="group" aria-label="导出范围三选一">
                {SCOPE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className="export-scope"
                    data-on={scope === option.id ? "true" : "false"}
                    aria-pressed={scope === option.id}
                    title={option.hint}
                    onClick={() => { setScope(option.id); setError(""); setNotice(""); }}
                  >
                    <span className="export-scope-label">{option.label}</span>
                    {option.id === "selection" ? <span className="export-scope-count">{selectedList.length} 张</span> : null}
                  </button>
                ))}
              </div>
              {scope === "folder" ? (
                <label className="export-folder-pick" htmlFor="export-folder-select">
                  <span>选择文件夹</span>
                  <select
                    id="export-folder-select"
                    className="export-select"
                    value={folderChoice}
                    onChange={(event) => setFolderChoice(event.target.value)}
                  >
                    {!folderOptions.length ? <option value="">当前画布没有文件夹</option> : null}
                    {folderOptions.map((folder) => (
                      <option key={folder.id} value={folder.id}>{folder.title || "未命名文件夹"}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              {scope === "selection" && selectionEmpty ? (
                <p className="export-hint">先在画布上选中卡片，或切换到「整个画布 / 当前文件夹」。</p>
              ) : null}
            </div>
          </section>
        ) : (
          <section id="export-pane-backup" role="tabpanel" aria-labelledby="export-tab-backup" className="export-pane">
            <p className="export-hint">
              结构化备份打包官方 JSON Canvas 1.0（.canvas）、完整 .canvas.meta.json、assets/ 真实字节与可选 .log.md，另附 backup-manifest.json 校验清单。
            </p>
          </section>
        )}

        <div className="export-preview-block">
          <div className="export-preview-head">
            <span className="export-preview-title">文件树预览</span>
            <button
              type="button"
              className="text-btn"
              disabled={!canWork || preview.loading}
              onClick={() => loadPreview()}
            >
              {preview.loading ? "预览中…" : "刷新预览"}
            </button>
          </div>
          {preview.loading ? <p className="export-hint" role="status">正在整理文件树与缺资源清单…</p> : null}
          {preview.error ? <p className="export-error" role="alert">{preview.error}</p> : null}
          {!preview.loading && !preview.error && preview.data ? (
            <>
              {summary && summary.text ? <p className="export-summary">{summary.text}</p> : null}
              <ul className="export-tree" aria-label="导出文件树预览">
                {tree.map((path) => {
                  const row = treeRowOf(path);
                  return (
                    <li
                      key={path}
                      className="export-tree-item"
                      data-kind={row.kind}
                      data-depth={Math.min(row.depth, 3)}
                      style={{ "--export-depth": Math.min(row.depth, 3) }}
                      title={path}
                    >
                      <span className="export-tree-mark" aria-hidden="true">{row.isDir ? "▸" : row.kind === "asset" ? "◆" : "·"}</span>
                      <span className="export-tree-name">{row.isDir ? `${row.leaf}/` : row.leaf}</span>
                    </li>
                  );
                })}
              </ul>
              {missingList.length ? (
                <div className="export-missing" role="alert">
                  <strong>缺少资源 {missingList.length} 项（已写入 missingAssets 与导出摘要）：</strong>
                  <ul>
                    {missingList.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              ) : (
                <p className="export-ok-note">缺少资源：无</p>
              )}
            </>
          ) : null}
        </div>

        <div className="export-actions">
          <button
            type="button"
            className="text-btn primary export-download"
            disabled={!canWork || busy === "download" || selectionEmpty || folderMissing}
            onClick={downloadCurrent}
          >
            {tab === "markdown"
              ? (busy === "download" ? "正在打包 Markdown 包…" : "下载 Markdown 包 (.zip)")
              : (busy === "download" ? "正在打包结构化备份…" : "下载结构化备份 (.zip)")}
          </button>
        </div>

        {tab === "backup" ? (
          <section className="export-restore" aria-labelledby="export-restore-title">
            <h4 id="export-restore-title" className="export-restore-title">从备份恢复</h4>
            <p className="export-hint">
              先校验 ZIP（清单、校验和与逐项差值）。校验不通过时不会写入任何文件；恢复不会删除既有资源，遇到同名不同内容的资产会自动改名并改写卡片引用。
            </p>
            <div className="export-restore-row">
              <input
                ref={fileInputRef}
                id="export-restore-file"
                className="export-file-input"
                type="file"
                accept=".zip,application/zip"
                onChange={pickRestoreFile}
              />
              <label htmlFor="export-restore-file" className="text-btn export-file-label">选择备份 .zip</label>
              <span className="export-file-name" title={restoreFile ? restoreFile.name : ""}>
                {restoreFile ? `${restoreFile.name}（${formatBytes(restoreFile.size)}）` : "还没有选择备份文件"}
              </span>
            </div>
            <div className="export-restore-modes" role="group" aria-label="恢复落盘方式">
              {RESTORE_MODES.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  className="export-scope"
                  data-on={restoreMode === mode.id ? "true" : "false"}
                  aria-pressed={restoreMode === mode.id}
                  title={mode.hint}
                  onClick={() => { setRestoreMode(mode.id); setRestoreError(""); }}
                >
                  <span className="export-scope-label">{mode.label}</span>
                </button>
              ))}
            </div>
            {restoreMode === "overwrite" ? (
              <p className="export-hint">
                当前画布 mtimeMs：{Number(expectedMtimeMs) > 0 ? String(expectedMtimeMs) : "未载入"}。写入前会再次核对；磁盘 mtimeMs 不符即拒绝并保留原文件。
              </p>
            ) : null}
            <div className="export-actions">
              <button
                type="button"
                className="text-btn primary"
                disabled={!restoreFile || restoreBusy}
                onClick={runRestore}
              >
                {restoreBusy ? "正在校验并恢复…" : "校验并恢复"}
              </button>
            </div>
            {restoreError ? <p className="export-error" role="alert">{restoreError}</p> : null}
            {restoreResult ? (
              <div className="export-restore-report" role="status">
                <p className="export-ok-note">
                  已恢复到 {restoreResult.canvasPath}：{restoreResult.counts ? `${restoreResult.counts.nodes} 节点 · ${restoreResult.counts.edges} 连线 · ${restoreResult.counts.annotations} 标注` : ""}；逐项差值 {restoreResult.diffs ? restoreResult.diffs.total : 0}
                </p>
                {Array.isArray(restoreResult.checks) ? (
                  <ul className="export-checks">
                    {restoreResult.checks.map((item) => (
                      <li key={item.key} data-ok={item.ok ? "true" : "false"}>
                        <span>{item.label}</span>
                        <span>差值 {item.diff}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {restoreResult.missingAssets && restoreResult.missingAssets.length ? (
                  <div className="export-missing" role="alert">
                    <strong>恢复后仍缺资源 {restoreResult.missingAssets.length} 项：</strong>
                    <ul>
                      {restoreResult.missingAssets.map((item) => <li key={item}>{item}</li>)}
                    </ul>
                  </div>
                ) : null}
                {restoreResult.assetsRemapped && restoreResult.assetsRemapped.length ? (
                  <p className="export-hint">
                    同名不同内容的资产已改名 {restoreResult.assetsRemapped.length} 项并同步改写引用：
                    {restoreResult.assetsRemapped.map((item) => `${item.from} → ${item.to}`).join("；")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {notice ? <p className="export-notice" role="status">{notice}</p> : null}
        {error ? <p className="export-error" role="alert">{error}</p> : null}
      </aside>
    </>
  );
}

export default ExportPanel;