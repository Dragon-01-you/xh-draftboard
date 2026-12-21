import { memo } from "react";
import { useCanvasApi } from "./api.js";

/**
 * 分组容器：一层虚线底衬加一枚标题，整框可拖动。
 * 起拖时 App 会认下框内卡片，一起挪；分组不写归属字段，卡片仍各存各的坐标。
 * 标题条右侧一枚紧凑动作按钮：一键把框内可收纳内容收成文件夹。
 */
export const FrameNode = memo(function FrameNode({ id, data }) {
  const api = useCanvasApi();
  const pack = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof api.packGroupToFolder === "function") api.packGroupToFolder(id);
  };
  return (
    <div className="frame-node" data-mat="paper" title="拖动空心处：框内卡片整组一起走">
      <div className="frame-label" title={data.label}>
        <span className="frame-label-text">{data.label}</span>
      </div>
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
    </div>
  );
});