import { useCallback, useRef, useState } from "react";

/**
 * 底部 2D 游标琴键轨。
 * 刻度上只画长短线，编号只出现在正中那块黑色游标滑块里 —— 全页唯一一处编号。
 * 与上方 U 弧共用同一份 visible 与 activeIndex：拨轨 / 点左右都只换一个 activeKey。
 */

const RAIL_PAD = 26;

function slotPercent(index, count) {
  if (count <= 1) return 50;
  return (index / (count - 1)) * 100;
}

export function VernierRail({ items, activeIndex, copy, onPick }) {
  const railRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const count = items.length;
  const active = items[activeIndex] || items[0] || null;

  const pickByClientX = useCallback((clientX) => {
    const box = railRef.current;
    if (!box || count === 0) return;
    const rect = box.getBoundingClientRect();
    const usable = Math.max(1, rect.width - RAIL_PAD * 2);
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left - RAIL_PAD) / usable));
    const next = count <= 1 ? 0 : Math.round(ratio * (count - 1));
    const target = items[next];
    if (target) onPick(target.key);
  }, [count, items, onPick]);

  if (!count || !active) return null;

  const ticks = [];
  for (let i = 0; i < count; i += 1) {
    ticks.push({ kind: "key", index: i, left: slotPercent(i, count), item: items[i] });
    if (i < count - 1 && count > 1) {
      const next = slotPercent(i + 1, count);
      const now = slotPercent(i, count);
      // 长 / 中 / 短三级建筑刻度：每格 7 细分，正中一道中线，其余短线，密实但不印数字。
      for (let step = 1; step <= 7; step += 1) {
        ticks.push({
          kind: step === 4 ? "mid" : "minor",
          index: -1,
          left: now + ((next - now) * step) / 8,
          item: null,
        });
      }
    }
  }

  return (
    <div
      className="vernier"
      ref={railRef}
      role="slider"
      tabIndex={0}
      aria-label={copy.libRailLabel}
      aria-valuemin={1}
      aria-valuemax={count}
      aria-valuenow={activeIndex + 1}
      aria-valuetext={`${active.serial} ${active.name}`}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        pickByClientX(event.clientX);
      }}
      onPointerMove={(event) => {
        if (!dragging) return;
        pickByClientX(event.clientX);
      }}
      onPointerUp={(event) => {
        setDragging(false);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onPointerCancel={() => setDragging(false)}
    >
      <div className="vernier-scale" aria-hidden="true">
        <span className="vernier-rail-line" />
        {ticks.map((tick, index) => (
          <span
            key={`${tick.kind}-${tick.kind === "key" ? tick.index : `m${index}`}`}
            className={`vernier-tick${tick.kind === "key" ? " is-key" : tick.kind === "mid" ? " is-mid" : ""}${tick.item && tick.item.sealed ? " is-sealed" : ""}`}
            style={{ left: `calc(${RAIL_PAD}px + (100% - ${RAIL_PAD * 2}px) * ${tick.left / 100})` }}
          >
            {tick.kind === "key" && tick.item && tick.item.sealed
              ? <span className="vernier-bookmark" />
              : null}
          </span>
        ))}
      </div>

      <span
        className="vernier-cursor-track"
        style={{ transform: `translate3d(${slotPercent(activeIndex, count)}%, 0, 0)` }}
      >
        <span className="vernier-cursor">
          <span className="vernier-no">{active.serial}</span>
          <span className="vernier-name">{active.name}</span>
        </span>
      </span>
    </div>
  );
}
