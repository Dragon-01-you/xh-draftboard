// 画笔色值统一从 canvas-tools.js 取：主色 #BC5215、青绿 #24837B、墨黑与其他色轮低饱和色都在 PEN_COLORS 里。
import {
  DEFAULT_PEN_COLOR,
  DEFAULT_PEN_SIZE,
  PEN_COLORS,
  PEN_SIZES,
  strokeWidthFor,
} from "../core/canvas-tools.js";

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
  ask: <Icon><path d="M9 3.2v3.4M9 11.4v3.4M3.2 9h3.4M11.4 9h3.4M5.1 5.1l2 2M10.9 10.9l2 2M12.9 5.1l-2 2M7.1 10.9l-2 2" /></Icon>,
};

/**
 * 底部工具坞：只放画布工具（选择 / 平移 / 三种画笔 / 问 AI / 暗线侦探）。
 * T16：新建、缩放、全览、撤销重做已收口到右下角唯一主入口，工具坞不再重复堆一套。
 * T19：画笔浮条支持 Flexoki 低饱和色板 + 主色，以及三档粗细调节。
 */
export function Dock({
  tool,
  onTool,
  penColor = DEFAULT_PEN_COLOR,
  onPenColor,
  penSize = DEFAULT_PEN_SIZE,
  onPenSize,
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
      <button type="button" className="dock-btn" data-active={tool === "eraser"} title="橡皮：按住划过笔画局部擦除，Esc 回选择" aria-label="橡皮" onClick={() => onTool("eraser")}>
        {ICONS.eraser}
      </button>
      {penActive ? (
        <div className="pen-palette" role="group" aria-label="画笔颜色与粗细">
          <span className="pen-swatches" role="group" aria-label="画笔颜色">
            {PEN_COLORS.map((color) => (
              <button
                key={color.key}
                type="button"
                className="pen-dot"
                data-active={penColor === color.value}
                style={{ background: color.value }}
                title={color.label}
                aria-label={color.label}
                aria-pressed={penColor === color.value}
                onClick={() => {
                  if (typeof onPenColor === "function") onPenColor(color.value);
                }}
              />
            ))}
          </span>
          <span className="pen-sep" aria-hidden="true" />
          <span className="pen-sizes" role="group" aria-label="画笔粗细">
            {PEN_SIZES.map((size) => {
              const width = strokeWidthFor(tool, size.key);
              return (
                <button
                  key={size.key}
                  type="button"
                  className="pen-size"
                  data-active={penSize === size.key}
                  title={`${size.label}：${width}px`}
                  aria-label={`画笔粗细：${size.label}`}
                  aria-pressed={penSize === size.key}
                  onClick={() => {
                    if (typeof onPenSize === "function") onPenSize(size.key);
                  }}
                >
                  <span className="pen-size-line" style={{ height: `${Math.min(8, Math.max(2, Math.round(width * (tool === "highlighter" ? 0.34 : 0.9))))}px` }} aria-hidden="true" />
                  {size.label}
                </button>
              );
            })}
          </span>
          <span className="pen-tip">按住拖动画，Esc 回选择</span>
        </div>
      ) : null}
      <span className="dock-sep" aria-hidden="true" />
      <button type="button" className="dock-btn" title="问 AI：把当前选中的这张卡作为指针发出去" aria-label="问 AI" onClick={onAskAi}>
        {ICONS.ask}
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