/**
 * V10 动效偏好统一出口。
 *
 * 相机过渡等 JS 驱动的运动都经过 motionDuration，
 * 系统开启「减少动态效果」时统一退成瞬时态，避免两处节奏不一致。
 */

export function prefersReducedMotion() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

/** 返回经过减动效判定的毫秒时长：正常保留原值，减动效时归零。 */
export function motionDuration(ms) {
  const duration = Number(ms);
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return prefersReducedMotion() ? 0 : duration;
}