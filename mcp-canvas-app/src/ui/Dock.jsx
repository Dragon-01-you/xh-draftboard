function Icon({ children }) {
  return (
    <svg viewBox="0 0 18 18" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

const ICONS = {
  select: <Icon><path d="M4 3.2 14 9l-4.4 1.2L7.4 15z" /></Icon>,
  pan: <Icon><path d="M6 8.2V4.6a1.1 1.1 0 0 1 2.2 0v3M8.2 7.4V3.9a1.1 1.1 0 0 1 2.2 0v3.6M10.4 7.8V5.2a1.1 1.1 0 0 1 2.2 0v5.4c0 2.4-1.6 4-4 4s-3.2-.9-4.4-2.6L3 9.6a1.1 1.1 0 0 1 1.8-1.2l1.2 1.4" /></Icon>,
  pen: <Icon><path d="M3.4 14.6l1-3.8 7.4-7.4a1.4 1.4 0 0 1 2 2l-7.4 7.4z" /><path d="M10.6 4.6l2.8 2.8" /></Icon>,
  highlighter: <Icon><path d="M5.2 12.4l5.6-8 2.6 1.8-5.6 8z" /><path d="M4.2 14.4h5.2" /><path d="M11.6 4.6l1.6-1 1.6 2.4-1.4 1.2" /></Icon>,
  eraser: <Icon><path d="M4.2 11.8l5.5-5.5a1.3 1.3 0 0 1 1.8 0l1.8 1.8a1.3 1.3 0 0 1 0 1.8l-4 4H6z" /><path d="M7.4 8.6l4 4M4.2 14.4h9.4" /></Icon>,
  card: <Icon><rect x="3" y="4" width="12" height="10" rx="1" /><path d="M9 7.2v3.6M7.2 9h3.6" /></Icon>,
  problem: <Icon><rect x="3" y="4" width="12" height="10" rx="1" /><path d="M7.6 7.1a1.5 1.5 0 1 1 2.5 1.1c-.7.6-1.1.9-1.1 1.7" /><path d="M9 11.7h.01" /></Icon>,
  group: <Icon><rect x="3" y="4" width="12" height="10" rx="1" strokeDasharray="3 2.4" /></Icon>,
  folder: <Icon><path d="M2.8 5.2a1 1 0 0 1 1-1h3l1.3 1.5h6.1a1 1 0 0 1 1 1v6.1a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1z" /><path d="M9 8.2v3.2M7.4 9.8h3.2" /></Icon>,
  fit: <Icon><path d="M3.4 6.6V3.6h3M14.6 6.6V3.6h-3M3.4 11.4v3h3M14.6 11.4v3h-3" /></Icon>,
  undo: <Icon><path d="M6.6 6.4H3.4V3.2" /><path d="M3.6 6.2A6 6 0 1 1 4 12.6" /></Icon>,
  redo: <Icon><path d="M11.4 6.4h3.2V3.2" /><path d="M14.4 6.2A6 6 0 1 0 14 12.6" /></Icon>,
  ask: <Icon><path d="M9 3.2v3.4M9 11.4v3.4M3.2 9h3.4M11.4 9h3.4M5.1 5.1l2 2M10.9 10.9l2 2M12.9 5.1l-2 2M7.1 10.9l-2 2" /></Icon>,
};

/** 三色笔色：墨黑取自纸墨变量，强调橙是界面唯一重色，苔青作冷调平衡；绝不用纯白。 */
const PEN_COLORS = [
  { key: "ink", value: "var(--ink)", label: "墨黑" },
  { key: "orange", value: "#BC5215", label: "强调橙" },
  { key: "teal", value: "#24837B", label: "苔青" },
];

export function Dock({
  tool,
  onTool,
  penColor = "#BC5215",
  onPenColor,
  onAddCard,
  onAddProblem,
  onAddGroup,
  onAddFolder,
  onFit,
  zoomPct,
  onResetZoom,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  detectiveOpen,
  onToggleDetective,
  onAskAi,
}) {
  const penActive = tool === "pen" || tool === "highlighter";
  return (
    <div className="dock" role="toolbar" aria-label="画布工具">
      <button type="button" className="dock-btn" data-active={tool === "select"} title="选择（框选与拖卡）" aria-label="选择" onClick={() => onTool("select")}>
        {ICONS.select}
      </button>
      <button type="button" className="dock-btn" data-active={tool === "pan"} title="平移（拖拽空白画布）" aria-label="平移" onClick={() => onTool("pan")}>
        {ICONS.pan}
      </button>
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-btn" data-active={tool === "pen"} title="细笔：按住拖动画线，Esc 回选择" aria-label="细笔" onClick={() => onTool("pen")}>
        {ICONS.pen}
      </button>
      <button type="button" className="dock-btn" data-active={tool === "highlighter"} title="荧光笔：半透明加粗划线，Esc 回选择" aria-label="荧光笔" onClick={() => onTool("highlighter")}>
        {ICONS.highlighter}
      </button>
      <button type="button" className="dock-btn" data-active={tool === "eraser"} title="橡皮：按住划过笔画整笔擦除，Esc 回选择" aria-label="橡皮" onClick={() => onTool("eraser")}>
        {ICONS.eraser}
      </button>
      {penActive ? (
        <div className="pen-palette" role="group" aria-label="画笔颜色">
          {PEN_COLORS.map((color) => (
            <button
              key={color.key}
              type="button"
              className="pen-dot"
              data-active={penColor === color.value}
              style={{ background: color.value }}
              title={color.label}
              aria-label={color.label}
              onClick={() => {
                if (typeof onPenColor === "function") onPenColor(color.value);
              }}
            />
          ))}
          <span className="pen-tip">按住拖动画，Esc 回选择</span>
        </div>
      ) : null}
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-btn" title="新建卡（双击空白也行，原地聚焦标题）" aria-label="新建卡" onClick={onAddCard}>
        {ICONS.card}
      </button>
      <button type="button" className="dock-btn dock-problem" title="新建问题卡（problem，画布起点：受保护不可误进普通文件夹）" aria-label="新建问题卡" onClick={onAddProblem}>
        {ICONS.problem}
      </button>
      <button type="button" className="dock-btn" title="新建分组" aria-label="新建分组" onClick={onAddGroup}>
        {ICONS.group}
      </button>
      <button type="button" className="dock-btn dock-folder" title="新建文件夹（Ctrl/⌘+D）：空夹也能长期留着，F2 改名" aria-label="新建文件夹" onClick={onAddFolder}>
        {ICONS.folder}
      </button>
      <button type="button" className="dock-btn" title="全览适应" aria-label="全览" onClick={onFit}>
        {ICONS.fit}
      </button>
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-btn" title="问 AI：把当前选中的这张卡作为指针发出去" aria-label="问 AI" onClick={onAskAi}>
        {ICONS.ask}
      </button>
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-zoom" title="缩放百分比，点一下回到 100%" onClick={onResetZoom}>
        {zoomPct}%
      </button>
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-btn" title="撤销（Ctrl+Z）" aria-label="撤销" disabled={!canUndo} onClick={onUndo}>
        {ICONS.undo}
      </button>
      <button type="button" className="dock-btn" title="重做（Ctrl+Shift+Z）" aria-label="重做" disabled={!canRedo} onClick={onRedo}>
        {ICONS.redo}
      </button>
      <span className="dock-sep" aria-hidden="true" />
      <button
        type="button"
        className="detective-dot"
        data-on={detectiveOpen ? "true" : "false"}
        title="暗线侦探 · 只读"
        aria-label="暗线侦探"
        onClick={onToggleDetective}
      />
    </div>
  );
}