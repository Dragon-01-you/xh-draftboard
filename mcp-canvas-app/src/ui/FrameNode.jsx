import { memo } from "react";
import { useCanvasApi } from "./api.js";

/**
 * 分组容器：一层虚线底衬加一枚标题，整框可拖动。
 * 起拖时 App 会认下框内卡片，一起挪；分组不写归属字段，卡片仍各存各的坐标。
 * 右上角两枚紧凑动作：折叠 / 展开整组（带计数角标）、收成文件夹。
 * 折叠态只留一条带计数的紧凑标题条，展开按侧车快照原样恢复位置与尺寸。
 */
export const FrameNode = memo(function FrameNode({ id, data }) {
  const api = useCanvasApi();
  const folded = data.folded === true;
  const count = Math.max(0, Number(data.foldedCount) || 0);
  const pack = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof api.packGroupToFolder === "function") api.packGroupToFolder(id);
  };
  const fold = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof api.toggleGroupFold === "function") api.toggleGroupFold(id);
  };
  return (
    <div
      className="frame-node"
      data-mat="paper"
      data-folded={folded ? "true" : undefined}
      title={folded ? "折叠态：点右上角角标展开整组" : "拖动空心处：框内卡片整组一起走"}
    >
      <div className="frame-label" title={data.label}>
        <span className="frame-label-text">{data.label}</span>
      </div>
      <button
        type="button"
        className="frame-fold nodrag nopan"
        data-folded={folded ? "true" : "false"}
        aria-expanded={!folded}
        aria-label={folded ? `展开分组，内含 ${count} 项` : `折叠整组，内含 ${count} 项`}
        title={folded
          ? "展开整组：位置与尺寸按折叠前快照原样恢复"
          : "折叠整组：收成带计数的紧凑标题条，折叠前几何只存 .meta.json"}
        onClick={fold}
        onMouseDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <span className="frame-fold-mark" aria-hidden="true">{folded ? "▸" : "▾"}</span>
        <span className="frame-fold-count">{count} 项</span>
      </button>
      {folded ? null : (
        <button
          type="button"
          className="frame-pack nodrag nopan"
          title="把框里的卡片、图片、文件与手绘笔画收成一个文件夹"
          onClick={pack}
          onMouseDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          收成文件夹
        </button>
      )}
    </div>
  );
});