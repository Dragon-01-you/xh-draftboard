/**
 * V10 统一 rAF（requestAnimationFrame，浏览器下一帧回调）跟随原语。
 *
 * 运动模型是一阶指数滞后（临界阻尼的无过冲一阶形式）：
 *   α = 1 - exp(-dt / lagMs)
 *   next = current + (target - current) * α
 *
 * 没有速度项，因此输出单调逼近目标、不会越过目标；步长按真实经过时间
 * 计算，所以 60Hz 与 120Hz 屏幕在同一时刻落在同一点。模块零外部依赖，
 * 纯函数可在 Node 里直接测试；浏览器控制器只回调数值 { x, y }，调用方拿它去写
 * transform / opacity，循环内不读取任何 DOM 布局。
 */

const DEFAULT_LAG_MS = 30;
const DEFAULT_EPSILON = 0.05;
const MIN_LAG_MS = 0.001;

function finiteOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function pointOf(value, fallback) {
  return {
    x: finiteOr(value && value.x, fallback.x),
    y: finiteOr(value && value.y, fallback.y),
  };
}

/** 单步平滑系数；dtMs <= 0 时返回 0，不产生任何移动。 */
export function followAlpha(dtMs, lagMs = DEFAULT_LAG_MS) {
  const dt = Math.max(0, finiteOr(dtMs, 0));
  const lag = Math.max(MIN_LAG_MS, finiteOr(lagMs, DEFAULT_LAG_MS));
  if (dt === 0) return 0;
  return 1 - Math.exp(-dt / lag);
}

/**
 * 纯函数步进：给定当前点、目标点、帧间隔，返回下一帧坐标。
 * reducedMotion 为真时直接吸附到目标，不做插值。
 */
export function stepFollow(state, target, dtMs, opts = {}) {
  const current = pointOf(state, { x: 0, y: 0 });
  const goal = pointOf(target, current);
  if (opts && opts.reducedMotion === true) return { x: goal.x, y: goal.y };

  const lagMs = opts && opts.lagMs !== undefined ? opts.lagMs : DEFAULT_LAG_MS;
  const alpha = followAlpha(dtMs, lagMs);
  if (alpha <= 0) return current;
  if (alpha >= 1) return { x: goal.x, y: goal.y };

  return {
    x: current.x + (goal.x - current.x) * alpha,
    y: current.y + (goal.y - current.y) * alpha,
  };
}

/**
 * 浏览器控制器：只负责调度 rAF 与维护数值状态。
 * 测试可注入 raf / cancelRaf / now，避免真实等待或触碰 DOM。
 */
export function createRafFollower(options = {}) {
  const onUpdate = typeof options.onUpdate === "function" ? options.onUpdate : () => {};
  const lagMs = Math.max(MIN_LAG_MS, finiteOr(options.lagMs, DEFAULT_LAG_MS));
  const epsilon = Math.max(0, finiteOr(options.epsilon, DEFAULT_EPSILON));

  const globalRaf = typeof globalThis !== "undefined" && typeof globalThis.requestAnimationFrame === "function"
    ? globalThis.requestAnimationFrame.bind(globalThis)
    : null;
  const globalCancelRaf = typeof globalThis !== "undefined" && typeof globalThis.cancelAnimationFrame === "function"
    ? globalThis.cancelAnimationFrame.bind(globalThis)
    : null;
  const raf = typeof options.raf === "function" ? options.raf : globalRaf;
  const cancelRaf = typeof options.cancelRaf === "function" ? options.cancelRaf : globalCancelRaf;
  const now = typeof options.now === "function"
    ? options.now
    : () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

  let state = pointOf(options.initial, { x: 0, y: 0 });
  let target = pointOf(options.target, state);
  let reducedMotion = options.reducedMotion === true;
  let rafId = null;
  let lastTimestamp = null;
  let running = false;
  let destroyed = false;

  function emit() {
    onUpdate({ x: state.x, y: state.y });
  }

  function cancelFrame() {
    if (rafId !== null && typeof cancelRaf === "function") cancelRaf(rafId);
    rafId = null;
    lastTimestamp = null;
    running = false;
  }

  function isSettled() {
    return Math.abs(target.x - state.x) <= epsilon && Math.abs(target.y - state.y) <= epsilon;
  }

  function finish() {
    state = { x: target.x, y: target.y };
    cancelFrame();
    emit();
  }

  function tick(timestamp) {
    rafId = null;
    if (destroyed || !running) return;
    const stamp = Number.isFinite(Number(timestamp)) ? Number(timestamp) : now();
    const base = lastTimestamp === null ? stamp : lastTimestamp;
    const dtMs = Math.max(0, stamp - base);
    lastTimestamp = stamp;

    state = stepFollow(state, target, dtMs, { lagMs, reducedMotion });

    if (reducedMotion || isSettled()) {
      finish();
      return;
    }
    emit();
    rafId = raf(tick);
  }

  function start() {
    if (destroyed || running) return;
    if (reducedMotion || typeof raf !== "function") {
      finish();
      return;
    }
    if (isSettled()) {
      state = { x: target.x, y: target.y };
      return;
    }
    running = true;
    lastTimestamp = now();
    rafId = raf(tick);
  }

  function setTarget(nextTarget) {
    if (destroyed) return { x: state.x, y: state.y };
    target = pointOf(nextTarget, target);
    if (reducedMotion || typeof raf !== "function") {
      finish();
      return { x: state.x, y: state.y };
    }
    if (!running) start();
    return { x: state.x, y: state.y };
  }

  function snap(nextPoint) {
    if (destroyed) return { x: state.x, y: state.y };
    cancelFrame();
    state = pointOf(nextPoint, state);
    target = { x: state.x, y: state.y };
    emit();
    return { x: state.x, y: state.y };
  }

  function setReducedMotion(value) {
    reducedMotion = value === true;
    if (reducedMotion && !destroyed) finish();
    return reducedMotion;
  }

  function stop() {
    cancelFrame();
  }

  function destroy() {
    cancelFrame();
    destroyed = true;
  }

  return {
    setTarget,
    snap,
    setReducedMotion,
    stop,
    destroy,
    isActive: () => running,
    getState: () => ({ x: state.x, y: state.y }),
    getTarget: () => ({ x: target.x, y: target.y }),
    getReducedMotion: () => reducedMotion,
  };
}