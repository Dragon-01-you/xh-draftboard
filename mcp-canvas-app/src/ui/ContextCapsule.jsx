import { useEffect, useMemo, useRef, useState } from "react";
import { ColorWheel } from "./ColorWheel.jsx";
import { useCanvasApi } from "./api.js";
import { cleanFolderTitle } from "../core/canvas-store.js";
import {
  describeColorSelection,
  readSelectedColorables,
} from "./FolderColorAdapter.js";
import { prefersReducedMotion } from "./motion.js";

/**
 * T18 唯一选中聚焦操作区（沿用 T16 的 48 ↔ 232px 底部胶囊）：
 * 固定在底部 Dock 上方 74px；只在画布有选中对象时显示，选中后不再另起第二套工具条。
 *
 * - 默认 48px 圆点态，选中后以 220ms（--dur-capsule + --ease-viscous）展开成 232px 胶囊，
 *   收起 160ms；展开用 clip-path 揭幕而不是宽过渡，避开 V10 的 left/width 过渡红线；
 * - T18 统一调色入口：只要选中集合里有普通卡 / 问题卡 / 文件夹（含混合选择），
 *   就常驻「调色」按钮（带当前色圆点，混色显示多色环），点开同一只底部 ColorWheel；
 *   低饱和 Flexoki 18 色预设与「恢复预设」护栏都在色轮里，不再另设「改色」纸色条；
 * - 单选普通卡 / 问题卡：调色 / 锁定 / 纸面 / 更多；
 * - 单选文件夹：调色 / 弹出 / 锁定 / 更多；
 * - 多选：调色 / 收成夹 / 更多，含可弹出文件夹时再带「弹出」；
 * - 每屏最多四枚胶囊按钮，语义与顺序稳定；单卡导出入口已移除，导出与备份统一走右上「更多」菜单或 ⌘/Ctrl+E。
 */

const CAPSULE_CLOSE_MS = 160;
const SHEET_KINDS = new Set(["card", "media", "blueprint"]);
const MIXED_SWATCH_BG = "conic-gradient(#8E6F61, #A6816F, #7D9276, #6C8294, #8A8196, #A67B7F, #8E6F61)";

export function ContextCapsule({
  selectedNodes = [],
  theme = "light",
  colorWheelOpen = false,
  onOpenColor,
  onCloseColor,
  onPickColor,
  onPreviewColor,
  onEject,
  onMore,
  onMoreMulti,
  onStackSelected,
}) {
  const api = useCanvasApi();
  const hasSelection = selectedNodes.length > 0;
  const [mounted, setMounted] = useState(hasSelection);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const reducedRef = useRef(prefersReducedMotion());
  reducedRef.current = prefersReducedMotion();

  useEffect(() => {
    if (hasSelection) {
      setMounted(true);
      setClosing(false);
      if (reducedRef.current) {
        setOpen(true);
        return undefined;
      }
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setOpen(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }
    if (!mounted) return undefined;
    setOpen(false);
    setClosing(true);
    const timer = setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, reducedRef.current ? 0 : CAPSULE_CLOSE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSelection]);

  const info = useMemo(() => describeColorSelection(selectedNodes), [selectedNodes]);
  const folders = useMemo(() => readSelectedColorables(selectedNodes).folders, [selectedNodes]);

  if (!mounted) return null;

  const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const multi = selectedNodes.length >= 2;
  const folderTitle = folders.length === 1
    ? (cleanFolderTitle(folders[0].data?.stackTitle) || "未命名文件夹")
    : "";
  const labelText = info.canColor
    ? (folders.length === 1 ? folderTitle : `已选 ${selectedNodes.length} 项`)
    : multi
      ? `已选 ${selectedNodes.length} 项`
      : "1 项";
  const singleTitle = single
    ? String(single.data?.title || single.data?.stackTitle || single.data?.name || "").trim()
    : "";
  const labelTitle = single
    ? `已选 1 项${singleTitle ? `：${singleTitle}` : ""}`
    : multi
      ? "按住 Shift 或 Ctrl 点选多张卡或文件夹，也可以在空白处拉框多选"
      : labelText;
  const showColor = info.canColor;
  const ejectable = showColor
    ? folders.filter((folder) => Array.isArray(folder.data?.memberIds) && folder.data.memberIds.length > 0)
    : [];
  const showEject = typeof onEject === "function" && ejectable.length > 0;
  const showMore = selectedNodes.length === 1 && Boolean(single) && typeof onMore === "function";
  const showMoreMulti = multi && typeof onMoreMulti === "function";
  const swatchHex = info.mixed ? "" : info.currentHex;
  const swatchEmpty = !swatchHex && !info.mixed;
  const swatchStyle = swatchHex
    ? { background: swatchHex }
    : (info.mixed ? { background: MIXED_SWATCH_BG } : undefined);
  const singleLocked = Boolean(single && single.data?.locked);
  const singleSheet = Boolean(single && SHEET_KINDS.has(single.type));
  const showMultiStack = multi && typeof onStackSelected === "function";

  return (
    <div
      className="context-capsule-layer"
      data-open={open ? "true" : "false"}
      data-closing={closing ? "true" : "false"}
      data-wheel-open={colorWheelOpen && showColor ? "true" : "false"}
    >
      {showColor && colorWheelOpen ? (
        <ColorWheel
          currentHex={info.currentHex}
          mixed={info.mixed}
          theme={theme}
          onPreview={onPreviewColor}
          onPick={onPickColor}
          onClose={onCloseColor}
        />
      ) : null}

      <div className="context-capsule" role="toolbar" aria-label="选中对象聚焦操作区">
        <span className="context-capsule-rest" aria-hidden="true">
          <span
            className="context-capsule-rest-dot"
            data-empty={swatchEmpty ? "true" : undefined}
            data-mixed={info.mixed ? "true" : undefined}
            style={swatchStyle}
          />
        </span>
        <div className="context-capsule-body">
          <span className="context-capsule-label" title={labelTitle}>{labelText}</span>
          {showColor ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="color"
              aria-haspopup="dialog"
              aria-expanded={colorWheelOpen ? "true" : "false"}
              title={`调色：普通卡 / 问题卡 / 文件夹共用 18 色低饱和 Flexoki 预设与恢复预设；悬停色点磁吸预览，单击落色；按住拖出原子球，松手在色点上落色，Esc 取消${info.mixed ? "（当前为混合色）" : ""}`}
              onClick={() => {
                if (colorWheelOpen) {
                  if (typeof onCloseColor === "function") onCloseColor();
                } else if (typeof onOpenColor === "function") {
                  onOpenColor();
                }
              }}
            >
              <span
                className="context-capsule-swatch"
                data-empty={swatchEmpty ? "true" : undefined}
                data-mixed={info.mixed ? "true" : undefined}
                style={swatchStyle}
                aria-hidden="true"
              />
              调色
            </button>
          ) : null}
          {showEject ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="eject"
              title="弹出：成员全部回到原坐标，文件夹留作空夹 · 一步可撤销"
              onClick={() => onEject(ejectable.map((folder) => folder.id))}
            >
              弹出
            </button>
          ) : null}
          {single ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="lock"
              title={singleLocked ? "解锁：AI 可以重新提案改这张卡" : "锁定：AI 物理改不了这张卡"}
              onClick={() => api.toggleLock(single.id)}
            >
              {singleLocked ? "解锁" : "锁定"}
            </button>
          ) : null}
          {singleSheet ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="sheet"
              title="展开纸面：在右侧滑入读写栏里读与改；Esc 或点合上回到原位，视野一分不动"
              onClick={() => api.openSheet(single.id)}
            >
              纸面
            </button>
          ) : null}
          {showMultiStack ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="stack"
              title="收成文件夹：只记元数据，原坐标与连线一条不动"
              onClick={() => onStackSelected(selectedNodes.map((node) => node.id))}
            >
              收成夹
            </button>
          ) : null}
          {showMore ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="more"
              title="更多操作（问 AI、拍板 / 否决、确认上游、降权、删卡…）"
              onClick={() => onMore(single.id)}
            >
              更多
            </button>
          ) : null}
          {showMoreMulti ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="more-multi"
              title="更多批量操作（左对齐、顶对齐、批量删卡）"
              onClick={() => onMoreMulti()}
            >
              更多
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default ContextCapsule;