import { useEffect, useMemo, useRef, useState } from "react";
import { cleanFolderTitle } from "../core/canvas-store.js";
import { titleOf } from "./canvas-model.js";
import {
  FOLDER_SNAP_RADIUS,
  applySlotSnapAndSwap,
  computeAdaptiveShelfLayout,
  computeFolderSlots,
  findNearestSlot,
} from "../core/folder-spatial.js";
import { useCanvasApi } from "./api.js";

const IMAGE_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const PDF_RE = /\.pdf$/i;
const TEXT_FILE_RE = /\.(md|markdown|txt|sql|json|csv|py|js|mjs|jsx|ts|tsx|html|css|log|ya?ml)$/i;
/** 松手吸附后的最大允许误差（像素）：槽位坐标直接落位，实际误差为 0。 */
const SNAP_MAX_ERROR_PX = 2;

/** 成员卡摘要：标题之外的首行正文，最多留 40 字。 */
function snippetOf(text) {
  const lines = String(text || "").split("\n");
  const index = lines.findIndex((line) => line.trim());
  const rest = lines.slice(index + 1).map((line) => line.trim()).filter(Boolean).join(" ");
  const clean = rest.replace(/^[-*+]\s*/, "").replace(/^>\s*/, "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
}

/** 成员卡此刻的落点：file 卡认文件名，其余读正文首行。 */
function labelOf(node) {
  const raw = String(node.data?.text || node.data?.label || node.data?.file || "");
  return titleOf(raw, 30) || "空白卡";
}

function extOf(file) {
  const hit = String(file || "").match(/\.([A-Za-z0-9]+)$/);
  return hit ? hit[1].toUpperCase() : "FILE";
}

function fileNameOf(file) {
  return String(file || "").split("/").pop() || "未命名文件";
}

function sizeOfMember(node) {
  const width = Number(node?.width || node?.style?.width) || 320;
  const height = Number(node?.height || node?.style?.height) || 200;
  return { width, height };
}

/** 图片成员：通过只读素材通道取回小缩略图；读不到时退回扩展名徽标，绝不空白。 */
function ImageThumb({ file, caption, onNaturalSize }) {
  const api = useCanvasApi();
  const [src, setSrc] = useState("");
  useEffect(() => {
    let alive = true;
    setSrc("");
    if (!file || typeof api.readAsset !== "function" || api.assetOffline) return () => { alive = false; };
    api.readAsset(file)
      .then((res) => {
        if (!alive) return;
        if (res && res.dataUri) setSrc(res.dataUri);
      })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);
  if (src) {
    return (
      <img
        className="stack-member-thumb"
        src={src}
        alt={caption}
        draggable={false}
        onLoad={(event) => {
          const img = event.currentTarget;
          const width = Number(img.naturalWidth);
          const height = Number(img.naturalHeight);
          if (width > 0 && height > 0 && typeof onNaturalSize === "function") {
            onNaturalSize({ width, height });
          }
        }}
      />
    );
  }
  return (
    <div className="stack-member-thumb is-empty">
      <span className="stack-member-ext">{extOf(file)}</span>
    </div>
  );
}

/** 文本 / 代码成员：展示扩展名徽标与前几行摘录，全文留给右侧纸面窗。 */
function TextFileExcerpt({ file }) {
  const api = useCanvasApi();
  const [excerpt, setExcerpt] = useState("");
  useEffect(() => {
    let alive = true;
    setExcerpt("");
    if (!file || typeof api.readAsset !== "function" || api.assetOffline) return () => { alive = false; };
    api.readAsset(file, { offset: 0, maxChars: 320 })
      .then((res) => {
        if (!alive) return;
        if (res && res.kind === "text") setExcerpt(String(res.text || "").split("\n").slice(0, 4).join("\n"));
      })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);
  return (
    <pre className="stack-member-excerpt">{excerpt || "（双击「读全文」查看这个文件）"}</pre>
  );
}

/** 成员卡正文：图片给缩略图，PDF 给扩展名徽标，文本 / 代码给徽标加摘录，文本卡给标题与摘要。 */
function MemberBody({ node, onNaturalSize }) {
  const file = String(node.data?.file || "");
  if (!file) {
    return <p className="stack-member-snippet">{snippetOf(node.data?.text) || "（没有更多正文）"}</p>;
  }
  const caption = fileNameOf(file);
  if (IMAGE_RE.test(file)) {
    return (
      <div className="stack-member-media">
        <ImageThumb file={file} caption={caption} onNaturalSize={onNaturalSize} />
      </div>
    );
  }
  if (PDF_RE.test(file)) {
    return (
      <div className="stack-member-file">
        <span className="stack-member-ext">{extOf(file)}</span>
        <span className="stack-member-filename">{caption}</span>
      </div>
    );
  }
  if (TEXT_FILE_RE.test(file)) {
    return (
      <div className="stack-member-file">
        <span className="stack-member-ext">{extOf(file)}</span>
        <span className="stack-member-filename">{caption}</span>
        <TextFileExcerpt file={file} />
      </div>
    );
  }
  return (
    <div className="stack-member-file">
      <span className="stack-member-ext">{extOf(file)}</span>
      <span className="stack-member-filename">{caption}</span>
    </div>
  );
}

/**
 * 按每位成员的 stackOrder 排成槽位数组（含 null 空位，至少 4 格）。
 * 顺序只读 meta.nodesMeta，绝不改节点原生坐标与宽高。
 */
function buildSlotOrder(ids, nodesMeta) {
  const orders = ids.map((id, index) => {
    const raw = nodesMeta[id] && nodesMeta[id].stackOrder;
    const value = raw !== null && raw !== undefined && raw !== "" && Number.isFinite(Number(raw))
      ? Number(raw)
      : index;
    return { id, order: Math.max(0, Math.trunc(value)), index };
  });
  const maxOrder = orders.reduce((max, item) => Math.max(max, item.order), 0);
  const length = Math.max(4, ids.length, maxOrder + 1);
  const slots = new Array(length).fill(null);
  const sorted = [...orders].sort((a, b) => a.order - b.order || a.index - b.index);
  for (const item of sorted) {
    let target = item.order;
    if (target >= slots.length || slots[target]) {
      target = slots.findIndex((value) => value === null);
      if (target < 0) {
        slots.push(item.id);
        continue;
      }
    }
    slots[target] = item.id;
  }
  return slots;
}

/**
 * 文件夹内部吸附画布（ff-stage-inside）：
 * - 点文件夹本体后进入，左上角 ↑ 或 Esc 返回外部画布；
 * - 成员按 stackOrder 摆进居中一行（最多 4 槽位、超出换行居中）的对齐槽位，保持真实比例；
 * - Pointer Events 拖动成员：距目标槽位中心 <= 54px 高亮并磁吸拉近；松手吸附到槽位中心并交换占位卡，
 *   顺序写回 stackOrder 持久化，状态文案显示「已吸附对齐」；
 * - 拖出面板松手：仍走 screenToFlowPoint 落回外部画布原位置，成员计数 -1。
 */
export function StackSheet({ stackId, meta, nodes, narrow, highlightedMemberId = "" }) {
  const api = useCanvasApi();
  const entry = (meta && meta.nodesMeta ? meta.nodesMeta[stackId] : null) || {};
  const nodesMeta = (meta && meta.nodesMeta) || {};
  const memberIds = Array.isArray(entry.memberIds) ? entry.memberIds : [];
  const memberKey = memberIds.join("|");
  const orderKey = memberIds
    .map((id) => String((nodesMeta[id] && nodesMeta[id].stackOrder) ?? ""))
    .join("|");
  const savedPosKey = JSON.stringify(entry.memberShelfPos || {});
  const slotOrderSeed = useMemo(
    () => buildSlotOrder(memberIds, nodesMeta),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memberKey, orderKey],
  );
  const sortedKey = slotOrderSeed.map((id) => id || "_").join("|");
  const [order, setOrder] = useState(slotOrderSeed);
  useEffect(() => {
    setOrder(slotOrderSeed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedKey]);

  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const orderedMembers = useMemo(
    () => order.map((id) => nodeById.get(id)).filter(Boolean),
    [order, nodeById],
  );
  const title = cleanFolderTitle(entry.stackTitle) || titleOf(orderedMembers[0]?.data?.text || "") || "未命名文件夹";

  const stageRef = useRef(null);
  const paperRef = useRef(null);
  const memberRefs = useRef({});
  const dragRef = useRef(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const [stage, setStage] = useState({ width: 1040, height: 560 });
  const [drag, setDrag] = useState(null);
  const [dragGhost, setDragGhost] = useState(null);
  const [status, setStatus] = useState("");
  const [naturalSizes, setNaturalSizes] = useState({});
  const [pendingPos, setPendingPos] = useState({});
  const [compactOpen, setCompactOpen] = useState(false);

  // 保留 V05 自适应槽位：480×800 窄屏 2 列修复不回退，同时作为自适应书架空数据时的兜底。
  const classicSlots = useMemo(() => {
    const slotCount = Math.max(order.length, 4);
    const sizes = Array.from({ length: slotCount }, (_, index) => {
      const member = nodeById.get(order[index]);
      return member ? sizeOfMember(member) : null;
    });
    // 不再写死 4 列：舞台宽度不足 640px（如 480×800 窄屏）时由 computeFolderSlots 自动切 2 列，标题与按钮不裁切。
    return computeFolderSlots(order.length, stage.width, stage.height, { sizes, gap: 18, padding: 30 });
  }, [order, nodeById, stage.width, stage.height]);

  // V08：按成员真实比例做内容感知初始书架摆放；手拖坐标从 meta.memberShelfPos 恢复并保留。
  const adaptive = useMemo(() => {
    const items = [];
    for (const id of order) {
      if (!id) continue;
      const member = nodeById.get(id);
      if (!member) continue;
      const size = sizeOfMember(member);
      const natural = naturalSizes[id] || {};
      const file = String(member.data?.file || "");
      const reservedWidth = Number(member.data?.reservedWidth);
      const reservedHeight = Number(member.data?.reservedHeight);
      items.push({
        id,
        kind: IMAGE_RE.test(file) ? "image" : (file ? "file" : "note"),
        title: labelOf(member),
        width: size.width,
        height: size.height,
        naturalWidth: Number(natural.width) > 0 ? natural.width : (reservedWidth > 0 ? reservedWidth : size.width),
        naturalHeight: Number(natural.height) > 0 ? natural.height : (reservedHeight > 0 ? reservedHeight : size.height),
      });
    }
    const saved = {
      ...(entry.memberShelfPos && typeof entry.memberShelfPos === "object" ? entry.memberShelfPos : {}),
      ...pendingPos,
    };
    return computeAdaptiveShelfLayout(items, stage.width, stage.height, {
      gap: 24,
      padding: 24,
      clearance: 24,
      memberShelfPos: saved,
      stackOrder: order.filter(Boolean),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, nodeById, stage.width, stage.height, naturalSizes, pendingPos, savedPosKey]);

  const slots = useMemo(() => {
    if (!adaptive.items.length) return classicSlots;
    return adaptive.items
      .map((item) => ({
        ...item,
        index: order.indexOf(item.id),
        cx: item.x + item.width / 2,
        cy: item.y + item.height / 2,
      }))
      .sort((a, b) => a.index - b.index);
  }, [adaptive, classicSlots, order]);
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const slotByMember = useMemo(
    () => new Map(slots.filter((slot) => slot.id).map((slot) => [slot.id, slot])),
    [slots],
  );
  const shelfIndexById = useMemo(() => {
    const map = new Map();
    order.filter(Boolean).forEach((id, index) => map.set(id, index));
    return map;
  }, [order]);
  const rememberNaturalSize = (id, size) => {
    setNaturalSizes((prev) => {
      const cur = prev[id];
      if (cur && cur.width === size.width && cur.height === size.height) return prev;
      return { ...prev, [id]: size };
    });
  };

  const close = () => {
    if (typeof api.collapseStack === "function") api.collapseStack();
  };

  // 重命名与双击标题共用：先收拢内部画布，再让文件夹本体进入原地改名态。
  const startRename = () => {
    close();
    if (typeof api.beginRenameStack === "function") api.beginRenameStack(stackId);
  };

  // 内部舞台按面板实际宽高重新排槽位：不写盘、不动原生坐标。
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      setStage((prev) => {
        const next = { width: rect.width, height: rect.height };
        return Math.abs(prev.width - next.width) < 0.5 && Math.abs(prev.height - next.height) < 0.5 ? prev : next;
      });
    };
    measure();
    let observer = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // 搜索命中文件夹内部成员时，滚动到对应卡片并亮起柔和橙框。
  useEffect(() => {
    if (!highlightedMemberId) return;
    const el = memberRefs.current[highlightedMemberId];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [highlightedMemberId, orderedMembers.length]);

  // Pointer Events：卡片随身跟手；<= 54px 磁吸高亮预览；松手吸附交换或拖出到外部画布。
  useEffect(() => {
    const stageRectOf = () => {
      const el = stageRef.current;
      return el ? el.getBoundingClientRect() : null;
    };
    const isOutsideStage = (clientX, clientY) => {
      // 拖出面板（整张内部画布纸面）才算回到外部画布：落在页眉页脚里不误移出。
      const rect = paperRef.current ? paperRef.current.getBoundingClientRect() : stageRectOf();
      if (!rect || rect.width <= 0) return false;
      return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
    };
    const onPointerMove = (event) => {
      const state = dragRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      if (!state.moved && dx * dx + dy * dy <= 9) return;
      state.moved = true;
      const rect = stageRectOf();
      if (!rect) return;
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      const rawLeft = pointerX - state.grabDX;
      const rawTop = pointerY - state.grabDY;
      const cx = rawLeft + state.width / 2;
      const cy = rawTop + state.height / 2;
      const nearest = findNearestSlot({ x: cx, y: cy }, slotsRef.current, FOLDER_SNAP_RADIUS);
      let left = rawLeft;
      let top = rawTop;
      if (nearest) {
        // 磁吸拉近预览：卡片中心朝目标槽位中心收拢 32%，松手再精确落到槽位中心。
        left = rawLeft + (nearest.cx - cx) * 0.32;
        top = rawTop + (nearest.cy - cy) * 0.32;
      }
      const outside = isOutsideStage(event.clientX, event.clientY);
      setDrag({
        id: state.id,
        x: left,
        y: top,
        width: state.width,
        height: state.height,
        snapIndex: nearest ? nearest.index : -1,
        outside,
      });
      setDragGhost({
        id: state.id,
        label: state.label,
        x: event.clientX,
        y: event.clientY,
        outside,
      });
    };
    const finishDrag = (event, cancelled) => {
      const state = dragRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      dragRef.current = null;
      setDrag(null);
      setDragGhost(null);
      if (!state.moved || cancelled) return;
      if (isOutsideStage(event.clientX, event.clientY)) {
        // 拖出内部画布：按松手位置换回外部流坐标，成员计数 -1，原生坐标保持合理。
        const flowPos = typeof api.screenToFlowPoint === "function"
          ? api.screenToFlowPoint(event.clientX, event.clientY)
          : null;
        if (flowPos) api.removeFromStack(state.id, stackId, flowPos);
        else api.removeFromStack(state.id, stackId);
        return;
      }
      const rect = stageRectOf();
      if (!rect) return;
      const rawLeft = event.clientX - rect.left - state.grabDX;
      const rawTop = event.clientY - rect.top - state.grabDY;
      const center = { x: rawLeft + state.width / 2, y: rawTop + state.height / 2 };
      const nearest = findNearestSlot(center, slotsRef.current, FOLDER_SNAP_RADIUS);
      if (!nearest) {
        // V08：不再锁死槽位——手拖松手即记为自由坐标，写进 meta.memberShelfPos，重开仍保留。
        const pad = 24;
        const maxLeft = Math.max(pad, rect.width - state.width - pad);
        const maxTop = Math.max(pad, rect.height - state.height - pad);
        const pos = {
          x: Math.round(Math.min(maxLeft, Math.max(pad, rawLeft)) * 100) / 100,
          y: Math.round(Math.min(maxTop, Math.max(pad, rawTop)) * 100) / 100,
          width: state.width,
          height: state.height,
        };
        setPendingPos((prev) => ({ ...prev, [state.id]: pos }));
        if (typeof api.setMemberShelfPos === "function") {
          api.setMemberShelfPos(stackId, state.id, pos, { silentHistory: false });
        }
        setStatus("已记录自由位置，重开仍保留");
        return;
      }
      const result = applySlotSnapAndSwap(orderRef.current, state.id, nearest.index);
      if (!result.snapped) return;
      orderRef.current = result.orderIds;
      setOrder(result.orderIds);
      setPendingPos((prev) => {
        if (!prev[state.id]) return prev;
        const next = { ...prev };
        delete next[state.id];
        return next;
      });
      if (typeof api.setStackOrder === "function") api.setStackOrder(stackId, result.orderIds);
      if (typeof api.setMemberShelfPos === "function") {
        api.setMemberShelfPos(stackId, state.id, null, { silentHistory: true });
      }
      setStatus("已吸附对齐");
    };
    const onPointerUp = (event) => finishDrag(event, false);
    const onPointerCancel = (event) => finishDrag(event, true);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stackId]);

  // Esc 只收这一层：捕获阶段拦下，不让画布快捷键顺手把别的东西也清掉。
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      // 删除确认弹窗在最上层：Esc 先让给它取消，不连内部画布一起收掉。
      if (typeof document !== "undefined" && document.querySelector(".confirm-scrim")) return;
      const tag = String(event.target && event.target.tagName ? event.target.tagName : "").toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="stack-sheet ff-stage-inside"
      data-layout="grid"
      data-layout-mode={adaptive.mode}
      data-compact={adaptive.compactGrid ? "true" : undefined}
      data-narrow={narrow ? "true" : undefined}
    >
      <div
        className="stack-sheet-scrim"
        role="presentation"
        onClick={close}
      />
      <section
        ref={paperRef}
        className="stack-sheet-paper ff-stage-paper"
        role="dialog"
        aria-label={`${title}：文件夹内部吸附画布`}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="ff-exit-btn"
          aria-label="返回外部画布"
          title="返回外部画布（Esc）"
          onClick={close}
        >
          ↑
        </button>

        <header className="stack-sheet-head">
          <div className="stack-sheet-title-block">
            <span className="stack-kicker">文件夹 · 内部吸附画布</span>
            <h3
              className="stack-sheet-title"
              title="双击就地改名"
              onDoubleClick={(event) => {
                event.stopPropagation();
                startRename();
              }}
            >
              {title}
            </h3>
          </div>
          <span className="stack-sheet-count">{orderedMembers.length} 项</span>
          {adaptive.compactGrid ? (
            <button
              type="button"
              className="text-btn ff-compact-hint"
              data-compact-open={compactOpen ? "true" : "false"}
              title="紧凑网格只是可选查看态：点一下在紧凑网格与自由画布之间切换，成员仍可手拖"
              onClick={() => setCompactOpen((open) => !open)}
            >
              {adaptive.showAllHint || `查看全部 ${orderedMembers.length} 项`}
            </button>
          ) : null}
          <button
            type="button"
            className="text-btn ff-stage-rename"
            aria-label="重命名文件夹"
            title="收起内部画布并就地改名：回车或失焦确认，Esc 还原旧名"
            onClick={startRename}
          >
            重命名
          </button>
          <span className="ff-stage-status" role="status" data-snapped={status === "已吸附对齐" ? "true" : undefined}>{status || "拖动卡片靠近槽位中心 54px 会高亮并磁吸"}</span>
        </header>

        <div
          className="ff-stage"
          ref={stageRef}
          data-layout-mode={adaptive.mode}
          data-compact={adaptive.compactGrid ? "true" : undefined}
          data-compact-open={compactOpen ? "true" : "false"}
        >
          {slots.map((slot) => {
            const occupantId = slot.id || order[slot.index];
            const occupied = Boolean(occupantId && nodeById.get(occupantId));
            const hot = Boolean(drag && drag.snapIndex === slot.index && drag.id !== occupantId);
            return (
              <div
                key={`${slot.index}-${slot.id || "empty"}`}
                className="ff-slot"
                data-empty={occupied ? undefined : "true"}
                data-highlight={hot ? "true" : undefined}
                data-slot-index={slot.index}
                style={{ left: `${slot.x}px`, top: `${slot.y}px`, width: `${slot.width}px`, height: `${slot.height}px` }}
              >
                {!occupied ? <span className="ff-slot-label">空位 {slot.index + 1}</span> : null}
              </div>
            );
          })}

          {orderedMembers.map((node) => {
            const slotIndex = order.indexOf(node.id);
            const slot = slotByMember.get(node.id) || slots[slotIndex];
            if (!slot) return null;
            const locked = Boolean(node.data?.locked || entry.locked);
            const highlighted = highlightedMemberId === node.id;
            const isImage = IMAGE_RE.test(String(node.data?.file || ""));
            const active = Boolean(drag && drag.id === node.id);
            const left = active ? drag.x : slot.x;
            const top = active ? drag.y : slot.y;
            const width = active ? drag.width : slot.width;
            const height = active ? drag.height : slot.height;
            const swapTarget = Boolean(drag && drag.snapIndex === slotIndex && drag.id !== node.id);
            const staggerIndex = shelfIndexById.get(node.id) ?? slotIndex;
            return (
              <article
                key={node.id}
                ref={(el) => { memberRefs.current[node.id] = el; }}
                className="stack-member ff-slot-card"
                data-slot-index={slotIndex}
                data-layout-mode={adaptive.mode}
                data-saved={slot.saved ? "true" : undefined}
                data-shelf-row={slot.row}
                data-highlighted={highlighted ? "true" : undefined}
                data-dragging={active ? "true" : undefined}
                data-snapping={active && drag.snapIndex === slotIndex ? "true" : undefined}
                data-swap-target={swapTarget ? "true" : undefined}
                data-media={isImage ? "image" : undefined}
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  width: `${width}px`,
                  height: `${height}px`,
                  "--stagger-i": staggerIndex,
                }}
                onPointerDown={(event) => {
                  if (locked) return;
                  if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
                  if (event.target instanceof Element && event.target.closest("button, a, input, textarea, select")) return;
                  const rect = stageRef.current ? stageRef.current.getBoundingClientRect() : null;
                  if (!rect) return;
                  event.preventDefault();
                  const pointerX = event.clientX - rect.left;
                  const pointerY = event.clientY - rect.top;
                  dragRef.current = {
                    id: node.id,
                    label: labelOf(node),
                    pointerId: event.pointerId,
                    startX: event.clientX,
                    startY: event.clientY,
                    grabDX: pointerX - slot.x,
                    grabDY: pointerY - slot.y,
                    width: slot.width,
                    height: slot.height,
                    moved: false,
                  };
                  setStatus("");
                }}
              >
                <div className="stack-member-head">
                  <span className="stack-member-grip" aria-hidden="true">⋮⋮</span>
                  <span className="stack-member-title" title={labelOf(node)}>{labelOf(node)}</span>
                  {node.data?.locked ? <span className="stack-member-lock">已锁定</span> : null}
                </div>
                <div className="ff-slot-card-body">
                  <MemberBody node={node} onNaturalSize={(size) => rememberNaturalSize(node.id, size)} />
                </div>
                <div className="stack-member-acts">
                  <button
                    type="button"
                    className="text-btn"
                    title="打开右侧纸面，在更大的地方改这篇正文"
                    onClick={() => api.openSheet(node.id)}
                  >
                    读全文
                  </button>
                  <button
                    type="button"
                    className="text-btn"
                    disabled={locked}
                    title={locked ? "这张卡已锁定：先解锁再移出" : "移出文件夹：回到原坐标，原文一字不动"}
                    onClick={() => api.removeFromStack(node.id, stackId)}
                  >
                    移出文件夹
                  </button>
                </div>
              </article>
            );
          })}

          {!orderedMembers.length ? (
            <p className="stack-sheet-empty">这个文件夹暂时没有成员：先拖一张卡或文件进收起态的文件夹里。</p>
          ) : null}
        </div>

        <div className="ff-stage-actions" role="group" aria-label="文件夹操作">
          <button
            type="button"
            className="text-btn"
            disabled={!orderedMembers.length}
            title="Eject All · 全部弹出回原位：所有成员回到各自 originPos（误差 ≤ 1px），文件夹留作空夹 · 一步可撤销"
            onClick={() => api.ejectAllFromStack(stackId)}
          >
            Eject All · 全部弹出回原位
          </button>
          <button
            type="button"
            className="text-btn"
            disabled={!orderedMembers.length}
            title="清空文件夹：只移除成员归属，成员回到画布，文件夹本体保留、计数归 0 · 一步可撤销"
            onClick={() => api.clearFolder(stackId)}
          >
            清空文件夹
          </button>
          {entry.packedFromGroup === true && entry.originGroup ? (
            <button
              type="button"
              className="text-btn"
              title="还原为原分组：原分组框的 id、标题、坐标、尺寸与成员原坐标全部回来 · 一步可撤销"
              onClick={() => api.unpackFolderToGroup(stackId)}
            >
              还原为原分组
            </button>
          ) : null}
          <button
            type="button"
            className="text-btn danger"
            title="删除文件夹：先确认；仅移除文件夹本身，成员回到画布；确认后可撤销还原"
            onClick={() => api.requestDeleteFolder(stackId)}
          >
            删除文件夹…
          </button>
        </div>

        <footer className="stack-sheet-foot">
          <span className="stack-sheet-note">
            按住卡片拖到另一个槽位中心 54px 内松手会吸附对齐并交换位置；松手在槽位半径外则记为自由坐标，重开仍保留；拖出面板松手落回外部画布（吸附误差 ≤ {SNAP_MAX_ERROR_PX}px）。
          </span>
          <button type="button" className="text-btn" onClick={close}>收拢</button>
        </footer>
      </section>

      {dragGhost && dragGhost.outside ? (
        <div
          className="stack-drag-ghost"
          data-outside="true"
          style={{ left: `${dragGhost.x}px`, top: `${dragGhost.y}px` }}
        >
          松手落回外部画布 · {dragGhost.label}
        </div>
      ) : null}
    </div>
  );
}