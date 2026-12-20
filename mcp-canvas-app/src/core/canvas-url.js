/**
 * 画布地址与外部写入判定的纯函数：不依赖 DOM，方便单测直接验收。
 * 负责三件事：
 *   1. 启动时从 URL 的 canvas 参数与会话存储恢复当前画布；
 *   2. 把当前画布写回地址栏查询参数（page=canvas&canvas=...）；
 *   3. 用磁盘 mtimeMs 判断外部写入，区分「干净态自动同步」与「有改动只提醒」。
 */

export const CANVAS_QUERY_PARAM = "canvas";
export const CANVAS_SESSION_KEY = "cmv-current-canvas";
/** mtime 比较容差：小于等于 2ms 的差异视为同一次写入。 */
export const EXTERNAL_MTIME_TOLERANCE_MS = 2;
/** 独立模式外部写入轮询间隔：每 2.5 秒对比一次磁盘版本。 */
export const EXTERNAL_POLL_MS = 2500;

export function normalizeCanvasPath(value) {
  return String(value == null ? "" : value).trim();
}

/**
 * 启动恢复顺序：URL 的 canvas 参数优先，其次会话存储兜底；
 * 两处都没有有效路径时返回空串，由调用方回退默认画布。
 */
export function parseInitialCanvasPath(search, sessionValue = "") {
  let fromUrl = "";
  const query = String(search || "").replace(/^\?/, "");
  if (query) {
    for (const part of query.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const rawKey = eq >= 0 ? part.slice(0, eq) : part;
      const rawValue = eq >= 0 ? part.slice(eq + 1) : "";
      let key = "";
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      } catch {
        continue;
      }
      if (key !== CANVAS_QUERY_PARAM) continue;
      try {
        fromUrl = normalizeCanvasPath(decodeURIComponent(rawValue.replace(/\+/g, " ")));
      } catch {
        // 编码损坏的 canvas 参数视同无效，回落到会话兜底。
        fromUrl = "";
      }
      break;
    }
  }
  if (fromUrl) return fromUrl;
  return normalizeCanvasPath(sessionValue);
}

/**
 * 生成写回地址栏的查询串：page 固定为 canvas，canvas 用 encodeURIComponent 编码；
 * canvasPath 为空时删除 canvas 参数（清掉无效参数后回退默认画布）。
 */
export function buildCanvasUrl(search, canvasPath, page = "canvas") {
  const params = new URLSearchParams(String(search || ""));
  if (page) params.set("page", String(page));
  else params.delete("page");
  params.delete(CANVAS_QUERY_PARAM);
  const normalized = normalizeCanvasPath(canvasPath);
  let query = params.toString();
  if (normalized) {
    const encoded = encodeURIComponent(normalized);
    query = query ? `${query}&${CANVAS_QUERY_PARAM}=${encoded}` : `${CANVAS_QUERY_PARAM}=${encoded}`;
  }
  return query ? `?${query}` : "";
}

/** 磁盘 mtime 是否比当前画布基线更新，且超出容差。 */
export function isExternalMtimeNewer(currentMtimeMs, diskMtimeMs, toleranceMs = EXTERNAL_MTIME_TOLERANCE_MS) {
  const current = Number(currentMtimeMs);
  const disk = Number(diskMtimeMs);
  if (!Number.isFinite(disk) || disk <= 0) return false;
  if (!Number.isFinite(current) || current < 0) return false;
  const tolerance = Number.isFinite(Number(toleranceMs))
    ? Math.max(0, Number(toleranceMs))
    : EXTERNAL_MTIME_TOLERANCE_MS;
  return disk - current > tolerance;
}

/**
 * /api/canvas-version 回包是否说明磁盘上出现了新的外部写入。
 * 回包不存在、失败、exists=false 或 mtime 未超出容差都返回 false。
 */
export function hasExternalChange(version, currentMtimeMs, toleranceMs = EXTERNAL_MTIME_TOLERANCE_MS) {
  if (!version || typeof version !== "object" || Array.isArray(version)) return false;
  if (version.ok === false) return false;
  if (version.exists === false) return false;
  return isExternalMtimeNewer(currentMtimeMs, version.mtimeMs, toleranceMs);
}

/**
 * 决定轮询命中外部写入后的动作：
 *   "auto"   当前干净（synced），自动重载磁盘最新内容；
 *   "prompt" 当前有未保存改动（dirty），只显示提醒条，绝不静默覆盖；
 *   "skip"   冲突态 / 保存中 / 已在提醒态，跳过本轮；
 *   "none"   没有新变化，或用户已选择先不覆盖同一磁盘版本。
 */
export function planExternalSync(input = {}) {
  const saveState = String(input.saveState || "");
  if (saveState === "conflict" || saveState === "saving" || saveState === "external") return "skip";
  const version = input.version;
  if (version && version.exists === false) return "none";
  if (!hasExternalChange(version, input.currentMtimeMs, input.toleranceMs)) return "none";
  const muted = Number(input.mutedMtimeMs);
  const disk = Number(version && version.mtimeMs);
  if (Number.isFinite(muted) && muted > 0 && !isExternalMtimeNewer(muted, disk, input.toleranceMs)) {
    return "none";
  }
  if (saveState === "synced") return "auto";
  if (saveState === "dirty") return "prompt";
  return "none";
}

/** 指定画布在磁盘上找不到 / 读取失败时的明确提示。 */
export function missingCanvasNotice(canvasPath) {
  const path = normalizeCanvasPath(canvasPath) || "该画布";
  return `找不到画布 ${path}，已回到默认画布`;
}