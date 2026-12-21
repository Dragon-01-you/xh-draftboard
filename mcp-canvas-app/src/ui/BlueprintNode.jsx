import { memo, useMemo } from "react";
import { Handle, Position } from "@xyflow/react";
import { SIDES } from "./canvas-model.js";
import { useCanvasApi } from "./api.js";
import { blueprintTitleOf, extractBlueprintSvg, sanitizeBlueprintSvg } from "../core/blueprint.js";

const POS = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

/** 透明底矢量原理蓝图：无实底外框，纯黑（夜间象牙）线框直接印在微点阵底纸上。 */
export const BlueprintNode = memo(function BlueprintNode({ id, data }) {
  const api = useCanvasApi();
  // 注入前先过白名单消毒：脚本、外框、事件属性与暗夜刺眼白底都在进入 DOM 之前处理好。
  const markup = useMemo(
    () => sanitizeBlueprintSvg(extractBlueprintSvg(data.text) || data.text),
    [data.text],
  );
  const farTitle = useMemo(
    () => blueprintTitleOf(data.text, data.title),
    [data.text, data.title],
  );

  return (
    <div
      className="blueprint-node"
      data-muted={data.muted ? "true" : undefined}
      title="双击在右侧栏展开原理蓝图（源码 + 预览）"
      onDoubleClick={(event) => {
        event.stopPropagation();
        api.openSheet(id);
      }}
    >
      {SIDES.map((side) => (
        <Handle key={`s-${side}`} id={`s-${side}`} type="source" position={POS[side]} isConnectable />
      ))}
      {SIDES.map((side) => (
        <Handle key={`t-${side}`} id={`t-${side}`} type="target" position={POS[side]} isConnectable />
      ))}
      {markup ? (
        <div
          className="blueprint-graphic"
          style={{ width: "100%", height: "100%" }}
          dangerouslySetInnerHTML={{ __html: markup }}
        />
      ) : (
        <div className="media-empty">这段正文里没有可渲染的矢量图</div>
      )}
      {/* 远景（< 55%）隐藏细碎矢量层，只展示放大后依然清晰的标题盖板，与普通卡语义缩放同级。 */}
      <div className="blueprint-far-title" aria-hidden="true">{farTitle}</div>
      {/* 中景（55%–80%）收掉图内小字与装饰细节，用摘要标题压住结构骨架，切换走 var(--dur-blend) 淡切。 */}
      <div className="blueprint-mid-title" aria-hidden="true">{farTitle}</div>
      <span className="blueprint-label">原理蓝图 · 透明底矢量</span>
    </div>
  );
});