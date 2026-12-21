import { useEffect, useRef } from "react";
import { PERMISSION_LABEL, themeToggleLabel } from "./labels.js";
import { ThemeGlyph } from "./ThemeGlyph.jsx";

const SAVE_TEXT = {
  synced: "已同步",
  saving: "保存中",
  loading: "载入中",
  dirty: "未保存",
  conflict: "冲突",
  external: "有外部更新",
  standalone: "独立预览",
};

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.5 5.5 7 10l4.5 4.5" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.9 6.4h5.3l1.5 2h7.4v6.9H2.9z" />
      <path d="M2.9 6.4V5.1h5" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8.8" cy="8.8" r="4.9" />
      <path d="m12.6 12.6 3.8 3.8" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true">
      <circle cx="4.6" cy="10" r="1.35" />
      <circle cx="10" cy="10" r="1.35" />
      <circle cx="15.4" cy="10" r="1.35" />
    </svg>
  );
}

function AppearanceIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="10" cy="10" r="6.6" />
      <path d="M10 3.4a6.6 6.6 0 0 0 0 13.2z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M4.5 10h11" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M10 4.5v11M4.5 10h11" />
    </svg>
  );
}

function FitIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.6 7.4V3.6h3.8M16.4 7.4V3.6h-3.8M3.6 12.6v3.8h3.8M16.4 12.6v3.8h-3.8" />
    </svg>
  );
}

function UndoIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7.4 7.1H3.8V3.5" />
      <path d="M4 6.9a6.6 6.6 0 1 1 .4 7.1" />
    </svg>
  );
}

function RedoIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.6 7.1h3.6V3.5" />
      <path d="M16 6.9a6.6 6.6 0 1 0-.4 7.1" />
    </svg>
  );
}

/**
 * 左上角：返航圆钮 + 轻胶囊（画布名 / 问题卡提示 / 保存状态点）+ 文件目录圆钮。
 * 不再是一条横贯屏幕的顶栏；保留了旧的 aria-label 与「问题卡」文字，旧测试与 V01 入口都不回退。
 */
export function TopLeft({ canvasName, problemQuestion, saveState, onBack, onOpenFiles, onSaveNow }) {
  const state = saveState in SAVE_TEXT ? saveState : "synced";
  return (
    <div className="shell-corner shell-top-left" role="group" aria-label="画布信息与保存">
      <button
        type="button"
        className="shell-round"
        title="返回玄关（第 1 页）"
        aria-label="返回玄关"
        onClick={onBack}
      >
        <BackIcon />
      </button>
      <div className="shell-title-card">
        <div className="title-block">
          <span className="title-main" title={canvasName}>{canvasName}</span>
          <span className="title-sub" title={problemQuestion}>
            <em className="problem-tag" title="问题卡（problem）是画布起点：受保护，不可误进普通文件夹">问题卡</em>
            {problemQuestion}
          </span>
        </div>
        <button
          type="button"
          className="shell-save-dot"
          data-state={state}
          title={`保存状态：${SAVE_TEXT[state]} · 点一下立即写盘`}
          aria-label={`保存状态：${SAVE_TEXT[state]}，点一下立即写盘`}
          onClick={onSaveNow}
        >
          <span className="shell-save-mark" aria-hidden="true" />
          <span className="shell-save-text">{SAVE_TEXT[state]}</span>
        </button>
      </div>
      <button
        type="button"
        className="shell-round"
        title="文件与目录"
        aria-label="文件与目录"
        onClick={onOpenFiles}
      >
        <FolderIcon />
      </button>
    </div>
  );
}

/** 右上角：搜索胶囊 + ⋯ 更多菜单（导出与备份 / 外观 / 权限两档 / 待审 / 键鼠帮助 / 昼夜 / 收口）。 */
export function TopRight({
  permissionMode,
  onPermission,
  pendingCount,
  onLocateProposal,
  theme,
  lang,
  onToggleTheme,
  onOpenAppearance,
  onOpenExport,
  onClose,
  onOpenSearch,
  onOpenHelp,
  moreOpen = false,
  onToggleMore,
  onCloseMore,
}) {
  const modes = ["auto", "confirm"];
  const rootRef = useRef(null);
  const themeToggleText = themeToggleLabel(theme, lang);
  const closeMore = () => {
    if (typeof onCloseMore === "function") onCloseMore();
  };

  useEffect(() => {
    if (!moreOpen) return undefined;
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) closeMore();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreOpen]);

  return (
    <div className="shell-corner shell-top-right" ref={rootRef}>
      <button
        type="button"
        className="shell-pill shell-search"
        title="搜索画布（⌘/Ctrl+K 或 F）"
        aria-label="搜索画布"
        onClick={() => {
          closeMore();
          if (typeof onOpenSearch === "function") onOpenSearch();
        }}
      >
        <SearchIcon />
        <span className="shell-search-label">搜索</span>
        <kbd className="shell-kbd">⌘K</kbd>
      </button>
      <button
        type="button"
        className="shell-round"
        title="更多：导出与备份 / 外观 / 权限 / 待审 / 键鼠帮助 / 昼夜 / 收口"
        aria-label="更多菜单"
        aria-haspopup="menu"
        aria-expanded={moreOpen ? "true" : "false"}
        onClick={() => {
          if (typeof onToggleMore === "function") onToggleMore();
        }}
      >
        <MoreIcon />
      </button>

      {moreOpen ? (
        <div className="shell-more-menu" role="menu" aria-label="更多菜单">
          <div className="shell-menu-row">
            <button
              type="button"
              role="menuitem"
              className="shell-menu-item"
              title="导出与备份（⌘/Ctrl+E）：Markdown 包 / 结构化备份 / 从备份恢复"
              aria-label="导出与备份"
              onClick={() => {
                closeMore();
                if (typeof onOpenExport === "function") onOpenExport();
              }}
            >
              <span>导出与备份</span>
              <kbd className="shell-kbd">⌘E</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="shell-menu-item"
              title="外观：改背景 / 纸面 / 强调色 / 字体，可一键恢复默认"
              aria-label="外观面板"
              onClick={() => {
                closeMore();
                if (typeof onOpenAppearance === "function") onOpenAppearance();
              }}
            >
              <span>外观</span>
            </button>
          </div>

          <div className="shell-perm-group" role="group" aria-label="写入权限两档">
            <span className="shell-menu-label">写入权限</span>
            <span className="shell-perm-switch">
              {modes.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="shell-perm-item"
                  data-active={permissionMode === mode ? "true" : "false"}
                  aria-pressed={permissionMode === mode}
                  title={`切到「${PERMISSION_LABEL[mode]}」`}
                  onClick={() => {
                    if (typeof onPermission === "function") onPermission(mode);
                  }}
                >
                  {PERMISSION_LABEL[mode]}
                </button>
              ))}
            </span>
          </div>

          <div className="shell-menu-row">
            <button
              type="button"
              role="menuitem"
              className="shell-menu-item"
              data-on={pendingCount > 0 ? "true" : "false"}
              title={pendingCount > 0 ? "点一下飞到待审提案卡" : "当前没有待审提案"}
              aria-label="待审提案"
              onClick={pendingCount > 0 ? () => {
                closeMore();
                if (typeof onLocateProposal === "function") onLocateProposal();
              } : undefined}
            >
              <span>待审提案 {pendingCount}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="shell-menu-item"
              title="键鼠帮助（?）：鼠标动作与键盘快捷键"
              aria-label="键鼠帮助"
              onClick={() => {
                closeMore();
                if (typeof onOpenHelp === "function") onOpenHelp();
              }}
            >
              <span>键鼠帮助</span>
              <kbd className="shell-kbd">?</kbd>
            </button>
          </div>

          <div className="shell-menu-row">
            <button
              type="button"
              role="menuitem"
              className="shell-menu-item"
              data-theme={theme}
              title={themeToggleText}
              aria-label={themeToggleText}
              onClick={() => {
                if (typeof onToggleTheme === "function") onToggleTheme();
              }}
            >
              <span className="shell-menu-theme-label">
                <ThemeGlyph theme={theme} />
                <span>{themeToggleText}</span>
              </span>
              <span className="shell-theme-state" aria-hidden="true">
                <span data-on={theme === "light" ? "true" : "false"}>日</span>
                {" / "}
                <span data-on={theme === "dark" ? "true" : "false"}>夜</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="shell-menu-item shell-menu-primary"
              title="收口成知识卡片"
              onClick={() => {
                closeMore();
                if (typeof onClose === "function") onClose();
              }}
            >
              <span>收口</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 左下角：外观 / 键鼠帮助两枚圆钮。 */
export function BottomLeft({ onOpenAppearance, onOpenHelp }) {
  return (
    <div className="shell-corner shell-bottom-left" role="group" aria-label="外观与键鼠帮助">
      <button
        type="button"
        className="shell-round"
        title="外观：改背景 / 纸面 / 强调色 / 字体，可一键恢复默认"
        aria-label="打开外观面板"
        onClick={onOpenAppearance}
      >
        <AppearanceIcon />
      </button>
      <button
        type="button"
        className="shell-round shell-help-btn"
        title="键鼠帮助（?）：鼠标动作、键盘快捷键与 Esc 退出顺序"
        aria-label="键鼠帮助"
        aria-haspopup="dialog"
        onClick={onOpenHelp}
      >
        ?
      </button>
    </div>
  );
}

/** 右下角：缩放 / 适应全览 / 撤销重做胶囊 + 圆形 + 新建入口。 */
export function BottomRight({
  zoomPct,
  onZoomIn,
  onZoomOut,
  onFit,
  onResetZoom,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  newMenuOpen = false,
  onToggleNewMenu,
  onCloseNewMenu,
  onAddCard,
  onAddProblem,
  onAddGroup,
  onAddFolder,
}) {
  const rootRef = useRef(null);
  const closeNewMenu = () => {
    if (typeof onCloseNewMenu === "function") onCloseNewMenu();
  };

  useEffect(() => {
    if (!newMenuOpen) return undefined;
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) closeNewMenu();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newMenuOpen]);

  const runCreate = (handler) => {
    closeNewMenu();
    if (typeof handler === "function") handler();
  };

  return (
    <div className="shell-corner shell-bottom-right" ref={rootRef}>
      {newMenuOpen ? (
        <div className="shell-new-menu" role="menu" aria-label="新建菜单">
          <button type="button" role="menuitem" className="shell-menu-item" onClick={() => runCreate(onAddCard)}>
            <span>新建卡</span>
          </button>
          <button type="button" role="menuitem" className="shell-menu-item" onClick={() => runCreate(onAddProblem)}>
            <span>新建问题卡</span>
          </button>
          <button type="button" role="menuitem" className="shell-menu-item" onClick={() => runCreate(onAddGroup)}>
            <span>新建分组</span>
          </button>
          <button type="button" role="menuitem" className="shell-menu-item" onClick={() => runCreate(onAddFolder)}>
            <span>新建文件夹</span>
            <kbd className="shell-kbd">⌘D</kbd>
          </button>
        </div>
      ) : null}

      <div className="shell-zoom-capsule" role="toolbar" aria-label="缩放与历史">
        <button
          type="button"
          className="shell-cap-btn shell-zoom-step"
          title="缩小（滚轮缩放）"
          aria-label="缩小"
          onClick={onZoomOut}
        >
          <MinusIcon />
        </button>
        <button
          type="button"
          className="shell-cap-btn shell-zoom-value"
          title="缩放百分比，点一下回到 100%"
          aria-label={`当前缩放 ${zoomPct}%，点一下回到 100%`}
          onClick={onResetZoom}
        >
          {zoomPct}%
        </button>
        <button
          type="button"
          className="shell-cap-btn shell-zoom-step"
          title="放大（滚轮缩放）"
          aria-label="放大"
          onClick={onZoomIn}
        >
          <PlusIcon />
        </button>
        <span className="shell-cap-sep" aria-hidden="true" />
        <button
          type="button"
          className="shell-cap-btn"
          title="适应全览"
          aria-label="适应全览"
          onClick={onFit}
        >
          <FitIcon />
        </button>
        <button
          type="button"
          className="shell-cap-btn"
          title="撤销（⌘/Ctrl+Z）"
          aria-label="撤销"
          disabled={!canUndo}
          onClick={onUndo}
        >
          <UndoIcon />
        </button>
        <button
          type="button"
          className="shell-cap-btn"
          title="重做（⌘/Ctrl+Shift+Z）"
          aria-label="重做"
          disabled={!canRedo}
          onClick={onRedo}
        >
          <RedoIcon />
        </button>
      </div>

      <button
        type="button"
        className="shell-fab"
        title="新建入口：卡 / 问题卡 / 分组 / 文件夹"
        aria-label="新建"
        aria-haspopup="menu"
        aria-expanded={newMenuOpen ? "true" : "false"}
        onClick={() => {
          if (typeof onToggleNewMenu === "function") onToggleNewMenu();
        }}
      >
        <PlusIcon />
      </button>
    </div>
  );
}