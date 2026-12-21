import { useEffect, useMemo, useRef, useState } from "react";
import {
  ATOM_FOLLOW_K,
  WHEEL_PRESET_LABEL,
  WHEEL_RESET_HINT,
  WHEEL_RESET_LABEL,
  WHEEL_SIZE,
  buildWheelLayout,
  computeAtomDragTargets,
  computeAtomVelocityStretch,
  computeHoverMagnetTargets,
  stepAtomFollow,
  stepSpringPoint,
  wheelColorOf,
  wheelMotionProfile,
} from "../core/color-wheel.js";
import { prefersReducedMotion } from "./motion.js";

/**
 * T18 统一调色圆盘（204×204 深色盘，18 色低饱和 Flexoki 预设 + 中心「无」+「恢复预设」）。
 * 普通卡、问题卡、文件夹与混合选择共用这一只色轮；只允许 18 色白名单与空串恢复预设。
 *
 * - 外盘固定不动：任何悬停 / 拖拽都不对圆盘本体做位移或缩放；
 * - 悬停磁吸：指针进入 150px 吸引场，内部色点平滑拉向指针（不生球、不预览、不写盘）；
 * - 单击色点：立即落色 + 420ms 墨晕 + 原子球原地出现 180ms 融回 + 收起；
 * - 「恢复预设」按钮：与中心「无」同一条落色路径，清空所选对象颜色回到默认纸色（一步可撤销）；
 * - 按住色点拖出：34px 哑光原子球（k=.24 滞后跟随、速度拉伸 <= 20%、无高光无发光），
 *   液态颈连接被吸色点，进入 23px 实时预览底纸；松手在色点上落色，色点外 / Esc 回退且不写撤销；
 * - 方向键切换焦点（2px 焦点环），Enter / Space 落色，Esc 关盘；
 * - prefers-reduced-motion 判定（T18，由 wheelMotionProfile 驱动）：
 *   色轮不做旋转 / 缩放动效，开合直跳（openClose: "instant"，关闭延迟 0，不渲染融回原子球与墨晕），
 *   悬停磁吸 / 原子球拖拽 / 液态颈 / 墨晕 / 融回 / 速度拉伸全部关闭（shake 恒为 false），
 *   只保留即时落色、即时预览与键盘焦点 / 方向键导航，全程无抖动。
 */

const ATOM_MELT_MS = 180;
const CLOSE_MS = 120;
const CANCEL_MS = 120;
const DRAG_THRESHOLD = 4;
const DRAG_TRANSITION_MS = 120;
const CANCEL_ATOM_COLOR = "#D9DBD4";
const ZERO_TARGETS = {
  points: new Map(),
  center: { dx: 0, dy: 0, scale: 1 },
};

function zeroTargets(layout) {
  return {
    points: new Map(layout.points.map((point) => [point.id, { dx: 0, dy: 0, scale: 1 }])),
    center: { dx: 0, dy: 0, scale: 1 },
  };
}

export function ColorWheel({
  layout,
  currentHex = "",
  mixed = false,
  theme = "light",
  onPreview,
  onPick,
  onClose,
}) {
  const wheelLayout = useMemo(() => layout || buildWheelLayout(), [layout]);
  const points = wheelLayout.points;
  const centerNode = wheelLayout.centerNode;
  const currentEntry = wheelColorOf(currentHex);
  const currentId = mixed ? "" : (currentEntry ? currentEntry.id : "none");

  const [reduced, setReduced] = useState(() => prefersReducedMotion());
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const [hoverId, setHoverId] = useState("");
  const hoverIdRef = useRef("");
  const [focusId, setFocusId] = useState(() => (currentId ? currentId : wheelLayout.points[0].id));
  const focusIdRef = useRef(focusId);
  focusIdRef.current = focusId;
  const hoverActiveRef = useRef(false);
  const [dragUi, setDragUi] = useState(null);
  const [melt, setMelt] = useState(null);
  const [ink, setInk] = useState(null);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const pickLockRef = useRef(false);
  const suppressClickRef = useRef(false);

  const panelRef = useRef(null);
  const diskRef = useRef(null);
  const dotRefs = useRef(new Map());
  const centerRef = useRef(null);
  const atomRef = useRef(null);
  const neckRef = useRef(null);
  const springsRef = useRef({ points: new Map(), center: { x: 0, y: 0, vx: 0, vy: 0 } });
  const targetsRef = useRef(zeroTargets(wheelLayout));
  const rafRef = useRef(null);
  const lastTsRef = useRef(0);
  const dragRef = useRef(null);
  const rafDragRef = useRef(null);
  const timersRef = useRef([]);
  const meltTimerRef = useRef(null);

  const cbRef = useRef({});
  cbRef.current = { onPreview, onPick, onClose, currentHex };

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    let media;
    try {
      media = window.matchMedia("(prefers-reduced-motion: reduce)");
    } catch {
      return undefined;
    }
    const sync = () => {
      const next = prefersReducedMotion();
      setReduced(next);
      reducedRef.current = next;
      if (next) {
        if (rafRef.current != null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        if (rafDragRef.current != null) {
          cancelAnimationFrame(rafDragRef.current);
          rafDragRef.current = null;
        }
        dragRef.current = null;
        setDragUi(null);
        setMelt(null);
        setInk(null);
        targetsRef.current = zeroTargets(wheelLayout);
        resetDotTransforms();
        applyTargetsInstant();
      }
    };
    if (typeof media.addEventListener === "function") media.addEventListener("change", sync);
    else if (typeof media.addListener === "function") media.addListener(sync);
    return () => {
      if (typeof media.removeEventListener === "function") media.removeEventListener("change", sync);
      else if (typeof media.removeListener === "function") media.removeListener(sync);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => {
        const target = focusId === "none" ? centerRef.current : dotRefs.current.get(focusId);
        if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
      })
      : null;
    return () => {
      if (raf != null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setHoverSafe = (nextId) => {
    if (hoverIdRef.current === nextId) return;
    hoverIdRef.current = nextId;
    setHoverId(nextId);
  };

  const diskPointFromClient = (clientX, clientY) => {
    const disk = diskRef.current;
    if (!disk) return null;
    const rect = disk.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * WHEEL_SIZE,
      y: ((clientY - rect.top) / rect.height) * WHEEL_SIZE,
    };
  };

  const writePointTransform = (point, dx, dy, scale) => {
    const el = dotRefs.current.get(point.id);
    if (el) el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scale.toFixed(3)})`;
  };

  const writeCenterTransform = (dx, dy, scale) => {
    const el = centerRef.current;
    if (el) el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scale.toFixed(3)})`;
  };

  const resetDotTransforms = () => {
    hoverActiveRef.current = false;
    springsRef.current = { points: new Map(), center: { x: 0, y: 0, vx: 0, vy: 0 } };
    targetsRef.current = zeroTargets(wheelLayout);
    for (const point of wheelLayout.points) writePointTransform(point, 0, 0, 1);
    writeCenterTransform(0, 0, 1);
  };

  const applyTargetsInstant = () => {
    const targets = targetsRef.current;
    const springs = { points: new Map(), center: { x: 0, y: 0, vx: 0, vy: 0 } };
    for (const point of wheelLayout.points) {
      const target = targets.points.get(point.id) || { dx: 0, dy: 0, scale: 1 };
      springs.points.set(point.id, { x: target.dx, y: target.dy, vx: 0, vy: 0 });
      writePointTransform(point, target.dx, target.dy, target.scale);
    }
    const center = targets.center || { dx: 0, dy: 0, scale: 1 };
    springs.center = { x: center.dx, y: center.dy, vx: 0, vy: 0 };
    writeCenterTransform(center.dx, center.dy, center.scale);
    springsRef.current = springs;
  };

  const hoverFrame = (timestamp) => {
    rafRef.current = null;
    if (dragRef.current && dragRef.current.started) {
      lastTsRef.current = 0;
      return;
    }
    const dt = lastTsRef.current ? Math.min(48, Math.max(1, timestamp - lastTsRef.current)) : 1000 / 60;
    lastTsRef.current = timestamp;
    const targets = targetsRef.current;
    const springs = springsRef.current;
    let moving = false;
    for (const point of wheelLayout.points) {
      const state = springs.points.get(point.id) || { x: 0, y: 0, vx: 0, vy: 0 };
      const target = targets.points.get(point.id) || { dx: 0, dy: 0, scale: 1 };
      const next = stepSpringPoint(state, { x: target.dx, y: target.dy }, dt);
      springs.points.set(point.id, next);
      writePointTransform(point, next.x, next.y, target.scale);
      if (Math.abs(next.x - target.dx) > 0.03 || Math.abs(next.y - target.dy) > 0.03
        || Math.abs(next.vx) > 0.03 || Math.abs(next.vy) > 0.03) {
        moving = true;
      }
    }
    const centerTarget = targets.center || { dx: 0, dy: 0, scale: 1 };
    const centerNext = stepSpringPoint(springs.center, { x: centerTarget.dx, y: centerTarget.dy }, dt);
    springs.center = centerNext;
    writeCenterTransform(centerNext.x, centerNext.y, centerTarget.scale);
    if (Math.abs(centerNext.x - centerTarget.dx) > 0.03 || Math.abs(centerNext.y - centerTarget.dy) > 0.03
      || Math.abs(centerNext.vx) > 0.03 || Math.abs(centerNext.vy) > 0.03) {
      moving = true;
    }
    if (moving) {
      rafRef.current = requestAnimationFrame(hoverFrame);
    } else {
      lastTsRef.current = 0;
      hoverActiveRef.current = false;
    }
  };

  const startHoverLoop = () => {
    if (!wheelMotionProfile(reducedRef.current).hoverMagnet) {
      applyTargetsInstant();
      return;
    }
    if (rafRef.current != null) return;
    lastTsRef.current = 0;
    rafRef.current = requestAnimationFrame(hoverFrame);
  };

  const handleHoverMove = (clientX, clientY) => {
    if (!wheelMotionProfile(reducedRef.current).hoverMagnet || closingRef.current) return;
    const pos = diskPointFromClient(clientX, clientY);
    if (!pos) return;
    const res = computeHoverMagnetTargets(wheelLayout, pos, { diskRadius: wheelLayout.diskRadius });
    if (!res.active && !hoverActiveRef.current) {
      setHoverSafe("");
      return;
    }
    hoverActiveRef.current = res.active;
    const pointMap = new Map();
    for (const item of res.points) pointMap.set(item.id, { dx: item.dx, dy: item.dy, scale: item.scale });
    targetsRef.current = {
      points: pointMap,
      center: { dx: res.center.dx, dy: res.center.dy, scale: res.center.scale },
    };
    setHoverSafe(res.hoverId || "");
    startHoverLoop();
  };

  const handleHoverLeave = () => {
    if (dragRef.current) return;
    targetsRef.current = zeroTargets(wheelLayout);
    setHoverSafe("");
    if (!wheelMotionProfile(reducedRef.current).hoverMagnet) applyTargetsInstant();
    else startHoverLoop();
  };

  const dragFrame = (timestamp) => {
    rafDragRef.current = null;
    const drag = dragRef.current;
    if (!drag || !drag.started) return;
    const motion = wheelMotionProfile(reducedRef.current);
    const dt = drag.lastTs ? Math.min(48, Math.max(1, timestamp - drag.lastTs)) : 1000 / 60;
    drag.lastTs = timestamp;
    const prevX = drag.atomX;
    const prevY = drag.atomY;
    const nextAtom = motion.atomDrag
      ? stepAtomFollow({ x: drag.atomX, y: drag.atomY }, { x: drag.pointerX, y: drag.pointerY }, dt, ATOM_FOLLOW_K)
      : { x: drag.pointerX, y: drag.pointerY };
    drag.atomX = nextAtom.x;
    drag.atomY = nextAtom.y;
    const vx = (drag.atomX - prevX) / (dt / 1000);
    const vy = (drag.atomY - prevY) / (dt / 1000);
    drag.vx = drag.vx * 0.7 + vx * 0.3;
    drag.vy = drag.vy * 0.7 + vy * 0.3;
    const stretch = motion.velocityStretch
      ? computeAtomVelocityStretch(drag.vx, drag.vy)
      : { scaleX: 1, scaleY: 1, angleDeg: 0 };
    const res = computeAtomDragTargets(wheelLayout, { x: drag.atomX, y: drag.atomY }, {
      committedHex: cbRef.current.currentHex,
    });
    for (const point of wheelLayout.points) {
      const moved = res.points.find((item) => item.id === point.id);
      if (moved) writePointTransform(point, moved.dx, moved.dy, moved.scale);
    }
    writeCenterTransform(0, 0, 1);

    const atomEl = atomRef.current;
    if (atomEl) {
      atomEl.style.transform = `translate3d(${drag.atomX.toFixed(2)}px, ${drag.atomY.toFixed(2)}px, 0) rotate(${stretch.angleDeg.toFixed(1)}deg) scale(${stretch.scaleX.toFixed(3)}, ${stretch.scaleY.toFixed(3)})`;
    }
    const pathEl = neckRef.current;
    if (pathEl) {
      const neck = motion.liquidNeck ? res.neck : null;
      if (neck) {
        pathEl.setAttribute("d", neck.d);
        pathEl.setAttribute("stroke-width", String(neck.strokeWidth));
        pathEl.style.stroke = neck.hex;
        pathEl.style.opacity = "0.92";
      } else {
        pathEl.setAttribute("d", "");
        pathEl.style.opacity = "0";
      }
    }
    const nextPreview = res.previewActive ? res.previewHex : null;
    if (nextPreview !== drag.lastPreview) {
      drag.lastPreview = nextPreview;
      if (typeof cbRef.current.onPreview === "function") cbRef.current.onPreview(nextPreview);
    }
    rafDragRef.current = requestAnimationFrame(dragFrame);
  };

  useEffect(() => {
    if (!dragUi) return undefined;
    if (rafDragRef.current != null) cancelAnimationFrame(rafDragRef.current);
    if (dragRef.current) dragRef.current.lastTs = 0;
    rafDragRef.current = requestAnimationFrame(dragFrame);
    return () => {
      if (rafDragRef.current != null) {
        cancelAnimationFrame(rafDragRef.current);
        rafDragRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragUi]);

  const clearTimers = () => {
    for (const id of timersRef.current) clearTimeout(id);
    timersRef.current = [];
    if (meltTimerRef.current) clearTimeout(meltTimerRef.current);
    meltTimerRef.current = null;
  };

  const clearMeltSoon = (ms) => {
    if (meltTimerRef.current) clearTimeout(meltTimerRef.current);
    meltTimerRef.current = setTimeout(() => {
      meltTimerRef.current = null;
      setMelt(null);
    }, ms);
  };

  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    if (typeof cbRef.current.onPreview === "function") cbRef.current.onPreview(null);
    setHoverSafe("");
    if (wheelMotionProfile(reducedRef.current).openClose === "instant") {
      if (typeof cbRef.current.onClose === "function") cbRef.current.onClose();
      return;
    }
    const timer = setTimeout(() => {
      if (typeof cbRef.current.onClose === "function") cbRef.current.onClose();
    }, CLOSE_MS);
    timersRef.current.push(timer);
  };

  const finishPick = (hex, x, y) => {
    if (pickLockRef.current) return;
    pickLockRef.current = true;
    setHoverSafe("");
    if (typeof cbRef.current.onPreview === "function") cbRef.current.onPreview(null);
    if (typeof cbRef.current.onPick === "function") cbRef.current.onPick(hex);
    const motion = wheelMotionProfile(reducedRef.current);
    const washColor = hex || CANCEL_ATOM_COLOR;
    if (motion.atomMelt) {
      setMelt({ key: Date.now(), x, y, hex: washColor, cancel: false });
      clearMeltSoon(ATOM_MELT_MS + 60);
    }
    if (motion.inkWash) setInk({ key: Date.now(), x, y, hex: washColor });
    if (motion.openClose === "instant") {
      requestClose();
      return;
    }
    const timer = setTimeout(requestClose, ATOM_MELT_MS);
    timersRef.current.push(timer);
  };

  const commitColor = (hex, x, y) => {
    if (closingRef.current || pickLockRef.current) return;
    finishPick(hex, x, y);
  };

  const cancelDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (rafDragRef.current != null) {
      cancelAnimationFrame(rafDragRef.current);
      rafDragRef.current = null;
    }
    suppressClickRef.current = true;
    setTimeout(() => { suppressClickRef.current = false; }, DRAG_TRANSITION_MS);
    setDragUi(null);
    resetDotTransforms();
    if (typeof cbRef.current.onPreview === "function") cbRef.current.onPreview(null);
    if (drag.started && wheelMotionProfile(reducedRef.current).atomMelt) {
      setMelt({ key: Date.now(), x: drag.atomX, y: drag.atomY, hex: drag.hex, cancel: true });
      clearMeltSoon(CANCEL_MS + 60);
    }
  };

  const startAtomDrag = () => {
    const drag = dragRef.current;
    if (!drag || drag.started || !wheelMotionProfile(reducedRef.current).atomDrag) return;
    drag.started = true;
    drag.atomX = drag.startX;
    drag.atomY = drag.startY;
    drag.lastPreview = null;
    drag.vx = 0;
    drag.vy = 0;
    drag.lastTs = 0;
    suppressClickRef.current = true;
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastTsRef.current = 0;
    setHoverSafe("");
    setDragUi({ id: drag.id, hex: drag.hex, x: drag.startX, y: drag.startY, key: Date.now() });
  };

  const beginDrag = (point, event) => {
    if (closingRef.current || pickLockRef.current) return;
    if (event.button !== undefined && event.button !== 0) return;
    event.stopPropagation();
    const pos = diskPointFromClient(event.clientX, event.clientY) || { x: point.baseX, y: point.baseY };
    dragRef.current = {
      pointerId: event.pointerId,
      id: point.id,
      hex: point.hex || "",
      startX: pos.x,
      startY: pos.y,
      pointerX: pos.x,
      pointerY: pos.y,
      atomX: point.baseX,
      atomY: point.baseY,
      started: false,
      lastPreview: null,
      vx: 0,
      vy: 0,
      lastTs: 0,
    };
    suppressClickRef.current = false;
  };

  useEffect(() => {
    const onPointerMove = (event) => {
      const drag = dragRef.current;
      if (drag && event.pointerId === drag.pointerId) {
        const pos = diskPointFromClient(event.clientX, event.clientY);
        if (!pos) return;
        drag.pointerX = pos.x;
        drag.pointerY = pos.y;
        if (!drag.started && wheelMotionProfile(reducedRef.current).atomDrag) {
          const moved = Math.hypot(pos.x - drag.startX, pos.y - drag.startY);
          if (moved > DRAG_THRESHOLD) startAtomDrag();
        }
        return;
      }
      if (dragRef.current || closingRef.current) return;
      handleHoverMove(event.clientX, event.clientY);
    };
    const finishPointer = (event) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (event && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
      if (!drag.started) {
        dragRef.current = null;
        return;
      }
      dragRef.current = null;
      if (rafDragRef.current != null) {
        cancelAnimationFrame(rafDragRef.current);
        rafDragRef.current = null;
      }
      suppressClickRef.current = true;
      setTimeout(() => { suppressClickRef.current = false; }, DRAG_TRANSITION_MS);
      const res = computeAtomDragTargets(wheelLayout, { x: drag.atomX, y: drag.atomY }, {
        committedHex: cbRef.current.currentHex,
      });
      setDragUi(null);
      resetDotTransforms();
      if (res.previewActive) {
        finishPick(res.previewHex, drag.atomX, drag.atomY);
      } else {
        if (typeof cbRef.current.onPreview === "function") cbRef.current.onPreview(null);
        if (wheelMotionProfile(reducedRef.current).atomMelt) {
          setMelt({ key: Date.now(), x: drag.atomX, y: drag.atomY, hex: drag.hex, cancel: true });
          clearMeltSoon(CANCEL_MS + 60);
        }
      }
    };
    const onLeave = () => {
      if (dragRef.current) return;
      handleHoverLeave();
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finishPointer);
    window.addEventListener("pointercancel", finishPointer);
    window.addEventListener("blur", onLeave);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishPointer);
      window.removeEventListener("pointercancel", finishPointer);
      window.removeEventListener("blur", onLeave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wheelLayout]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancelDrag();
        requestClose();
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowUp" && event.key !== "ArrowRight" && event.key !== "ArrowDown") return;
      const root = panelRef.current;
      if (!root || !root.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      const order = [...wheelLayout.points.map((point) => point.id), "none"];
      const currentIndex = Math.max(0, order.indexOf(focusIdRef.current));
      const stepSize = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const nextId = order[(currentIndex + stepSize + order.length) % order.length];
      focusIdRef.current = nextId;
      setFocusId(nextId);
      const target = nextId === "none" ? centerRef.current : dotRefs.current.get(nextId);
      if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wheelLayout]);

  useEffect(() => () => {
    clearTimers();
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    if (rafDragRef.current != null) cancelAnimationFrame(rafDragRef.current);
    if (meltTimerRef.current) clearTimeout(meltTimerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDotClick = (event, point) => {
    event.stopPropagation();
    if (closingRef.current || pickLockRef.current) return;
    if (suppressClickRef.current) return;
    if (dragRef.current) return;
    commitColor(point.hex || "", point.baseX, point.baseY);
  };

  const hoverNode = hoverId === "none"
    ? centerNode
    : (hoverId ? points.find((point) => point.id === hoverId) : null);
  const tipLabel = hoverNode ? hoverNode.label : "";
  const showTip = Boolean(tipLabel) && !dragUi && !closing;

  return (
    <div
      className="color-wheel-panel"
      ref={panelRef}
      role="dialog"
      aria-label="统一调色盘：18 色低饱和 Flexoki 预设与恢复预设"
      data-closing={closing ? "true" : undefined}
      data-theme={theme === "dark" ? "dark" : "light"}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="color-wheel-header">
        <span className="color-wheel-preset-label" aria-hidden="true">{WHEEL_PRESET_LABEL}</span>
        <button
          type="button"
          className="color-wheel-reset"
          data-action="reset-preset"
          title={WHEEL_RESET_HINT}
          aria-label={WHEEL_RESET_HINT}
          onClick={(event) => {
            event.stopPropagation();
            commitColor("", centerNode.baseX, centerNode.baseY);
          }}
        >
          {WHEEL_RESET_LABEL}
        </button>
      </div>
      <span className="color-wheel-tip" data-show={showTip ? "true" : "false"} aria-hidden={!showTip}>
        {tipLabel}
      </span>
      <div className="color-wheel-disk" ref={diskRef} data-fixed="true">
        {points.map((point) => (
          <button
            key={point.id}
            type="button"
            ref={(el) => {
              if (el) dotRefs.current.set(point.id, el);
              else dotRefs.current.delete(point.id);
            }}
            className="color-wheel-dot"
            data-ring={point.ring}
            data-dot-id={point.id}
            data-current={currentId === point.id ? "true" : undefined}
            style={{
              left: `${point.baseX - point.diameter / 2}px`,
              top: `${point.baseY - point.diameter / 2}px`,
              "--dot-color": point.hex,
              background: point.hex,
            }}
            title={`${point.label}：单击落色；按住拖出原子球，松手在色点上落色，Esc 取消`}
            aria-label={`${point.label}：单击落色；按住拖出原子球，松手在色点上落色，Esc 取消`}
            aria-pressed={currentId === point.id ? "true" : "false"}
            tabIndex={focusId === point.id ? 0 : -1}
            onFocus={() => setFocusId(point.id)}
            onPointerDown={(event) => beginDrag(point, event)}
            onClick={(event) => onDotClick(event, point)}
          />
        ))}
        <button
          type="button"
          ref={centerRef}
          className="color-wheel-center"
          data-dot-id="none"
          data-current={currentId === "none" ? "true" : undefined}
          title="无：恢复默认纸色；单击落色，按住拖出原子球，Esc 取消"
          aria-label="无：恢复默认纸色；单击落色，按住拖出原子球，松手在色点或中心上落色，Esc 取消"
          aria-pressed={currentId === "none" ? "true" : "false"}
          tabIndex={focusId === "none" ? 0 : -1}
          onFocus={() => setFocusId("none")}
          onPointerDown={(event) => beginDrag(centerNode, event)}
          onClick={(event) => onDotClick(event, centerNode)}
        >
          无
        </button>

        {ink ? (
          <span
            key={`ink-${ink.key}`}
            className="color-wheel-ink"
            aria-hidden="true"
            style={{
              "--ink-x": `${(ink.x / WHEEL_SIZE) * 100}%`,
              "--ink-y": `${(ink.y / WHEEL_SIZE) * 100}%`,
              "--ink-color": ink.hex,
            }}
          />
        ) : null}

        {dragUi ? (
          <>
            <svg
              className="color-wheel-neck"
              viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
              width={WHEEL_SIZE}
              height={WHEEL_SIZE}
              aria-hidden="true"
            >
              <path ref={neckRef} d="" fill="none" strokeLinecap="round" />
            </svg>
            <span
              className="color-wheel-atom"
              ref={atomRef}
              data-mode="drag"
              aria-hidden="true"
              style={{
                "--atom-color": dragUi.hex || CANCEL_ATOM_COLOR,
                transform: `translate3d(${dragUi.x}px, ${dragUi.y}px, 0)`,
              }}
            >
              <span className="color-wheel-atom-core" />
            </span>
          </>
        ) : null}

        {melt ? (
          <span
            key={`melt-${melt.key}`}
            className="color-wheel-atom"
            data-mode={melt.cancel ? "cancel" : "melt"}
            aria-hidden="true"
            style={{
              "--atom-color": melt.hex || CANCEL_ATOM_COLOR,
              transform: `translate3d(${melt.x}px, ${melt.y}px, 0)`,
            }}
          >
            <span className="color-wheel-atom-core" />
          </span>
        ) : null}
      </div>
    </div>
  );
}

export default ColorWheel;