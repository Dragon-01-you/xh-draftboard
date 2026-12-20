import { PERMISSION_LABEL } from "./labels.js";

const SAVE_TEXT = {
  synced: "已同步",
  saving: "保存中",
  dirty: "未保存",
  conflict: "冲突",
  standalone: "独立预览",
};

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11.5 5.5 7 10l4.5 4.5" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.9 6.4h5.3l1.5 2h7.4v6.9H2.9z" />
      <path d="M2.9 6.4V5.1h5" />
    </svg>
  );
}

/** 左上浮岛：返航槽位 · 画布名 / 问题卡（problem）· 保存态 · 文件目录。 */
export function TopLeft({ canvasName, problemQuestion, saveState, onBack, onOpenFiles, onSaveNow }) {
  const state = saveState in SAVE_TEXT ? saveState : "synced";
  return (
    <div className="island island-left">
      <button
        type="button"
        className="icon-btn"
        title="返回玄关（第 1 页）"
        aria-label="返回玄关"
        onClick={onBack}
      >
        <BackIcon />
      </button>
      <div className="title-block">
        <span className="title-main" title={canvasName}>{canvasName}</span>
        <span className="title-sub" title={problemQuestion}>
          <em className="problem-tag" title="问题卡（problem）是画布起点：受保护，不可误进普通文件夹">问题卡</em>
          {problemQuestion}
        </span>
      </div>
      <span className="divider" aria-hidden="true" />
      <button type="button" className="save-pill" data-state={state} title="点一下立即写盘" onClick={onSaveNow}>
        {SAVE_TEXT[state]}
      </button>
      <button type="button" className="icon-btn" title="文件与目录" aria-label="文件与目录" onClick={onOpenFiles}>
        <FolderIcon />
      </button>
    </div>
  );
}

/** 右上浮岛：两档权限（自动 / 需确认）· 待审角标 · 昼夜切换 · 收口。 */
export function TopRight({ permissionMode, onPermission, pendingCount, onLocateProposal, theme, onToggleTheme, onClose }) {
  const modes = ["auto", "confirm"];
  return (
    <div className="island island-right">
      <div className="perm-switch" role="group" aria-label="写入权限两档">
        {modes.map((mode) => (
          <button
            key={mode}
            type="button"
            className="perm-item"
            data-active={permissionMode === mode ? "true" : "false"}
            aria-pressed={permissionMode === mode}
            title={`切到「${PERMISSION_LABEL[mode]}」`}
            onClick={() => onPermission(mode)}
          >
            {PERMISSION_LABEL[mode]}
          </button>
        ))}
      </div>
      <span className="divider" aria-hidden="true" />
      <button
        type="button"
        className="badge-pending"
        data-on={pendingCount > 0 ? "true" : "false"}
        title={pendingCount > 0 ? "点一下飞到待审提案卡" : "当前没有待审提案"}
        onClick={pendingCount > 0 ? onLocateProposal : undefined}
      >
        待审 {pendingCount}
      </button>
      <button type="button" className="text-btn" title="切换昼夜" aria-label="切换昼夜" onClick={onToggleTheme}>
        <span style={{ color: theme === "light" ? "var(--ink)" : "var(--ink-3)" }}>日</span>
        {" / "}
        <span style={{ color: theme === "dark" ? "var(--ink)" : "var(--ink-3)" }}>夜</span>
      </button>
      <button type="button" className="text-btn primary" title="收口成知识卡片" onClick={onClose}>
        收口
      </button>
    </div>
  );
}
