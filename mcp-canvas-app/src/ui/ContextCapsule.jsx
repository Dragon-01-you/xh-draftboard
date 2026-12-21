import { useEffect, useMemo, useRef, useState } from "react";
import { ColorWheel } from "./ColorWheel.jsx";
import { ColorDots } from "./CardNode.jsx";
import { tintKeyOf } from "./canvas-model.js";
import { useCanvasApi } from "./api.js";
import { cleanFolderTitle } from "../core/canvas-store.js";
import {
  describeFolderColorSelection,
  readSelectedFolders,
} from "./FolderColorAdapter.js";
import { prefersReducedMotion } from "./motion.js";

/**
 * T16（#48）唯一选中聚焦操作区：固定在底部 Dock 上方 74px 的 48 ↔ 232px 胶囊。
 *
 * - 只在画布有选中对象时显示；选中卡片后不再在卡顶或顶部另起第二套工具条；
 * - 默认 48px 圆点态，选中后以 220ms（--dur-capsule + --ease-viscous）展开成 232px 胶囊，
 *   收起 160ms；展开用 clip-path 揭幕而不是宽过渡，避开 V10 的 left/width 过渡红线；
 * - 单选文件夹：调色（18 色色轮）/ 弹出 / 更多；
 * - 单选普通卡等：改色（6 档纸色）/ 锁定 / 纸面 / 更多；
 * - 多选：收成夹 / 改色 / 更多（对齐与批量删除收进「更多」菜单），全选文件夹时保留 调色 / 弹出；
 * - 每屏最多四枚胶囊按钮，语义与顺序稳定；单卡导出入口已移除，导出与备份统一走右上「更多」菜单或 ⌘/Ctrl+E。
 */

const CAPSULE_CLOSE_MS = 160;
const SHEET_KINDS = new Set(["card", "media", "blueprint"]);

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
  const [tintOpen, setTintOpen] = useState(false);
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

  const selectionKey = useMemo(
    () => selectedNodes.map((node) => (node && node.id ? node.id : "")).join("\u0001"),
    [selectedNodes],
  );
  // 选中集合一换，纸色色点条立即收起：只服务当前这批对象。
  useEffect(() => {
    setTintOpen(false);
  }, [selectionKey]);

  const info = useMemo(() => describeFolderColorSelection(selectedNodes), [selectedNodes]);
  const folders = useMemo(() => readSelectedFolders(selectedNodes).folders, [selectedNodes]);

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
      ? "按住 Shift 或 Ctrl 点选多张卡，也可以在空白处拉框多选"
      : labelText;
  const showColor = info.canColor;
  const ejectable = showColor
    ? folders.filter((folder) => Array.isArray(folder.data?.memberIds) && folder.data.memberIds.length > 0)
    : [];
  const showEject = typeof onEject === "function" && ejectable.length > 0;
  const showMore = selectedNodes.length === 1 && Boolean(single) && typeof onMore === "function";
  const showMoreMulti = multi && typeof onMoreMulti === "function";
  const swatchHex = info.mixed ? "" : info.currentHex;
  const singleCard = Boolean(single && single.type === "card");
  const singleLocked = Boolean(single && single.data?.locked);
  const singleSheet = Boolean(single && SHEET_KINDS.has(single.type));
  const multiCardIds = multi
    ? selectedNodes.filter((node) => node && node.type === "card").map((node) => node.id)
    : [];
  const showMultiTint = multi && !showColor && multiCardIds.length > 0;
  const showMultiStack = multi && !showColor && typeof onStackSelected === "function";
  const showTint = Boolean(singleCard || showMultiTint);
  const tintCurrent = singleCard ? tintKeyOf(single.data?.color) : "none";
  const tintVisible = showTint && tintOpen && !colorWheelOpen;

  return (
    <div
      className="context-capsule-layer"
      data-open={open ? "true" : "false"}
      data-closing={closing ? "true" : "false"}
      data-wheel-open={colorWheelOpen && showColor ? "true" : "false"}
      data-tint-open={tintVisible ? "true" : "false"}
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

      {tintVisible ? (
        <div className="context-capsule-tint">
          <ColorDots
            current={tintCurrent}
            onPick={(value) => {
              setTintOpen(false);
              if (singleCard) {
                const id = single.id;
                api.setNodeColor(id, value);
              } else if (showMultiTint) {
                api.setColorForIds(multiCardIds, value);
              }
            }}
          />
        </div>
      ) : null}

      <div className="context-capsule" role="toolbar" aria-label="选中对象聚焦操作区">
        <span className="context-capsule-rest" aria-hidden="true">
          <span
            className="context-capsule-rest-dot"
            data-empty={!swatchHex ? "true" : undefined}
            style={swatchHex ? { background: swatchHex } : undefined}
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
              title="调色：悬停色点磁吸预览，单击落色；按住拖出原子球，松手在色点上落色，Esc 取消"
              onClick={() => {
                setTintOpen(false);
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
          {showTint ? (
            <button
              type="button"
              className="context-capsule-btn"
              data-action="tint"
              aria-expanded={tintVisible ? "true" : "false"}
              title={singleCard
                ? "改色：给卡面换一层极淡的纸色，6 档可选"
                : "改色：给选中的普通卡统一换一层极淡的纸色（跳过锁卡）"}
              onClick={() => {
                if (colorWheelOpen && typeof onCloseColor === "function") onCloseColor();
                setTintOpen((wasOpen) => !wasOpen);
              }}
            >
              改色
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
              onClick={() => {
                setTintOpen(false);
                onMore(single.id);
              }}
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
              onClick={() => {
                setTintOpen(false);
                onMoreMulti();
              }}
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