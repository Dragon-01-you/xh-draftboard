import { useEffect, useMemo, useRef, useState } from "react";
import { ColorWheel } from "./ColorWheel.jsx";
import {
  describeFolderColorSelection,
  readSelectedFolders,
} from "./FolderColorAdapter.js";
import { prefersReducedMotion } from "./motion.js";

/**
 * V13 最小版底部选中上下文胶囊（作为 #28 的挂载层），并挂 V14 文件夹调色圆盘。
 *
 * - 只在画布有选中对象时显示，固定在底部 Dock 工具条上方 74px，不遮工具坞；
 * - 默认 48px 圆点态，选中后以 220ms（--dur-capsule + --ease-viscous）展开成 232px 胶囊，
 *   收起 160ms；展开用 clip-path 揭幕而不是宽过渡，避开 V10 的 left/width 过渡红线；
 * - 调色按钮可见性门槛：仅当选中对象全部为文件夹（单选或多选）时出现，且带当前色圆点；
 *   普通卡、问题卡、混合选择一律隐藏「调色」；
 * - 「弹出」复用已有 Eject All；「更多」只在单选时出现，打开既有右键菜单。
 */

const CAPSULE_CLOSE_MS = 160;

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
  onExport,
}) {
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

  const info = useMemo(() => describeFolderColorSelection(selectedNodes), [selectedNodes]);
  const folders = useMemo(() => readSelectedFolders(selectedNodes).folders, [selectedNodes]);

  if (!mounted) return null;

  const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const folderTitle = folders.length === 1
    ? String(folders[0].data?.stackTitle || "未命名文件夹")
    : "";
  const labelText = info.canColor
    ? (folders.length === 1 ? folderTitle : `已选 ${folders.length} 个文件夹`)
    : `已选 ${selectedNodes.length} 项`;
  const showColor = info.canColor;
  const ejectable = showColor
    ? folders.filter((folder) => Array.isArray(folder.data?.memberIds) && folder.data.memberIds.length > 0)
    : [];
  const showEject = typeof onEject === "function" && ejectable.length > 0;
  const showMore = selectedNodes.length === 1 && Boolean(single) && typeof onMore === "function";
  const swatchHex = info.mixed ? "" : info.currentHex;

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

      <div className="context-capsule" role="toolbar" aria-label="选中对象上下文">
        <span className="context-capsule-rest" aria-hidden="true">
          <span
            className="context-capsule-rest-dot"
            data-empty={!swatchHex ? "true" : undefined}
            style={swatchHex ? { background: swatchHex } : undefined}
          />
        </span>
        <div className="context-capsule-body">
          <span className="context-capsule-label" title={labelText}>{labelText}</span>
          {showColor ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="color"
              aria-haspopup="dialog"
              aria-expanded={colorWheelOpen ? "true" : "false"}
              title="调色：悬停色点磁吸预览，单击落色；按住拖出原子球，松手在色点上落色，Esc 取消"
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
                data-empty={!swatchHex ? "true" : undefined}
                style={swatchHex ? { background: swatchHex } : undefined}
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
          {showMore ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="more"
              title="更多操作（重命名、锁定、删除…）"
              onClick={() => onMore(single.id)}
            >
              更多
            </button>
          ) : null}
          {typeof onExport === "function" ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="export"
              title="导出选中卡片：Markdown 包 / 结构化备份（⌘/Ctrl+E）"
              onClick={() => onExport()}
            >
              导出
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default ContextCapsule;