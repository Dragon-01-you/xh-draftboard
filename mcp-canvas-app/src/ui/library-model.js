/**
 * 第 2 页的纯状态计算：不碰 React、不碰 DOM，Node 单测可以直接 import。
 *
 * 一处真源，三处共用：
 * - 上方微笑 U 弧按 visible 的顺序与 activeKey 摆位置；
 * - 顶栏筛选胶囊的计数按 scopeCounts 出数；
 * - 底部 2D 游标琴键轨按同一份 visible 与 activeKey 画刻度、摆滑块。
 * 所以筛选一变，只要旧卡不在新列表里，立即收敛到第一张可见卡。
 */

import { isConflictCopyPath } from "../core/conflict-policy.js";

export const SCOPE_ORDER = ["all", "sealed", "draft"];

function pad2(value) {
  return String(Math.max(0, Number(value) || 0)).padStart(2, "0");
}

/** 文件名去掉 .card.md / .canvas，作为「同名配对」的唯一凭据。 */
export function stemOf(filePath) {
  const base = String(filePath || "").split("/").pop() || "";
  return base.replace(/\.card\.md$/i, "").replace(/\.canvas$/i, "");
}

/** 标题里的编号：「06 · flex 撑不满高」→ { serial: "06", serialNumber: 6, name: "flex 撑不满高" }。 */
export function splitSerial(title) {
  const raw = String(title || "").trim();
  const hit = raw.match(/^(\d{1,3})\s*[·・.、:：-]\s*(.+)$/);
  if (!hit) return { serial: "", serialNumber: null, name: raw };
  return { serial: pad2(hit[1]), serialNumber: Number(hit[1]), name: hit[2].trim() };
}

/**
 * 服务端条目 → 标本列表。
 * 同一 stem 上既有 .card.md 又有 .canvas 时合并成一张标本（卡是正身，画布是它的来处），
 * 只有 .canvas 的那种就是还在想的「待破壁」标本。
 * 草稿卡（status: "draft"）虽然也是 .card.md，但还没收口，照样算待破壁。
 */
export function mergeSpecimens(items) {
  const list = Array.isArray(items) ? items : [];
  const byStem = new Map();
  for (const item of list) {
    if (!item || !item.path) continue;
    // 冲突副本不进标本库：同一张卡只留正身，副本只在磁盘留档。
    if (isConflictCopyPath(item.path) || isConflictCopyPath(item.pairedCanvasPath || "")) continue;
    const stem = stemOf(item.path);
    const box = byStem.get(stem) || { stem, cards: [], canvases: [] };
    if (item.kind === "card") box.cards.push(item);
    else box.canvases.push(item);
    byStem.set(stem, box);
  }

  const specimens = [];
  for (const box of byStem.values()) {
    const card = box.cards[0];
    const canvas = box.canvases[0] || null;
    const source = card || canvas;
    if (!source) continue;
    const { serial, serialNumber, name } = splitSerial(source.title || box.stem);
    // 服务端发过连续流水号就认它；没有才按标题里自带的编号。
    const given = source.serialNumber != null && Number.isFinite(Number(source.serialNumber))
      ? Number(source.serialNumber)
      : serialNumber;
    const isDraftCard = Boolean(card) && card.status === "draft";
    specimens.push({
      key: box.stem,
      path: source.path,
      canvasPath: canvas ? canvas.path : (source.pairedCanvasPath || ""),
      kind: card ? "card" : "canvas",
      sealed: Boolean(card) && !isDraftCard,
      status: card ? (isDraftCard ? "draft" : "sealed") : "draft",
      title: source.title || box.stem,
      serial: String(source.serial || "") || serial,
      serialNumber: given,
      name: name || box.stem,
      whatSolved: (card && card.whatSolved) || "",
      understanding: (card && card.understanding) || "",
      howTo: (card && card.howTo) || "",
      boundary: (card && card.boundary) || "",
      draftSummary: source.draftSummary || (canvas && canvas.draftSummary) || "",
      tags: Array.isArray(source.tags) ? source.tags : [],
      archivedAt: (card && card.archivedAt) || "",
      pairedCanvasPath: canvas ? canvas.path : (source.pairedCanvasPath || ""),
      mtimeMs: Number(source.mtimeMs) || 0,
    });
  }

  specimens.sort((a, b) => {
    const an = a.serialNumber == null ? Number.POSITIVE_INFINITY : a.serialNumber;
    const bn = b.serialNumber == null ? Number.POSITIVE_INFINITY : b.serialNumber;
    if (an !== bn) return an - bn;
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return String(a.title).localeCompare(String(b.title), "zh");
  });

  // 撞号或缺号一律重排：按落位顺序发 01..N，草稿与封存共用同一号段，同一匣里绝不出现两个 01。
  const usedSerials = new Set();
  let cursor = 1;
  return specimens.map((item) => {
    while (usedSerials.has(cursor)) cursor += 1;
    usedSerials.add(cursor);
    const next = cursor;
    cursor += 1;
    return { ...item, serialNumber: next, serial: pad2(next) };
  });
}

function haystackOf(specimen) {
  return [
    specimen.title,
    specimen.name,
    specimen.whatSolved,
    specimen.understanding,
    specimen.howTo,
    specimen.boundary,
    specimen.draftSummary,
    (specimen.tags || []).join(" "),
  ].join(" ").toLowerCase();
}

/** 筛选：范围（全部 / 已封存 / 待破壁）先过，关键词再逐字匹配。 */
export function filterSpecimens(specimens, options = {}) {
  const list = Array.isArray(specimens) ? specimens : [];
  const scope = SCOPE_ORDER.includes(options.scope) ? options.scope : "all";
  const needle = String(options.query || "").trim().toLowerCase();
  return list.filter((item) => {
    if (scope === "sealed" && !item.sealed) return false;
    if (scope === "draft" && item.sealed) return false;
    if (!needle) return true;
    return haystackOf(item).includes(needle);
  });
}

/** 三个范围各有多少张：顶栏胶囊上的数字直接读这里。 */
export function scopeCounts(specimens) {
  const list = Array.isArray(specimens) ? specimens : [];
  return {
    all: list.length,
    sealed: list.filter((item) => item.sealed).length,
    draft: list.filter((item) => !item.sealed).length,
  };
}

export function indexOfKey(specimens, key) {
  const list = Array.isArray(specimens) ? specimens : [];
  return list.findIndex((item) => item.key === key);
}

/** 激活卡纠偏：旧卡不在新列表里，立刻收敛到第一张可见卡；列表空了就返回空串。 */
export function resolveActiveKey(specimens, preferredKey) {
  const list = Array.isArray(specimens) ? specimens : [];
  if (!list.length) return "";
  if (preferredKey && list.some((item) => item.key === preferredKey)) return preferredKey;
  return list[0].key;
}

/** 游标前移 / 后移：到头就停住，不绕回另一端。 */
export function stepKey(specimens, currentKey, delta) {
  const list = Array.isArray(specimens) ? specimens : [];
  if (!list.length) return "";
  const at = Math.max(0, indexOfKey(list, currentKey));
  const next = Math.min(list.length - 1, Math.max(0, at + delta));
  return list[next].key;
}

/** 首屏落点：优先停在匣里最近那张卡，找不到就停第一张。 */
export function initialSpecimenKey(specimens, preferredTitle) {
  const list = Array.isArray(specimens) ? specimens : [];
  if (!list.length) return "";
  const title = String(preferredTitle || "").trim();
  const hit = list.find((item) => title && item.title === title);
  return (hit || list[0]).key;
}

/** 这张标本自己的思考画布路径：卡是 `x.card.md`，画布就是同目录的 `x.canvas`。 */
export function draftCanvasPathOf(specimen) {
  if (!specimen) return "";
  if (specimen.pairedCanvasPath) return specimen.pairedCanvasPath;
  if (specimen.canvasPath) return specimen.canvasPath;
  return String(specimen.path || "").replace(/\.card\.md$/i, ".canvas");
}

/**
 * 双击跳转前先验一遍：只有真配了画布才放行，缺配对时把话说清楚，绝不默默吞掉。
 */
export function resolveJumpTarget(specimen) {
  if (!specimen) {
    return { ok: false, reason: "missing", message: "这张标本还没读出来：先回玄关看一眼主题匣还在不在。" };
  }
  const canvasPath = draftCanvasPathOf(specimen);
  if (specimen.pairedCanvasPath) {
    return { ok: true, reason: "paired", canvasPath, title: specimen.title };
  }
  return {
    ok: false,
    reason: "no-pair",
    canvasPath,
    message: `「${specimen.name}」还没有同名画布：可以按这张卡开一张思考画布，路还是自己走。`,
  };
}

/**
 * U 弧两翼的几何：0° 建筑师纵版展架。
 * 所有卡片一律竖直（rotate 恒为 0），只靠克制的抛物线抬升与阶梯缩小表现开口向上的微笑弧：
 * 相邻翼抬 18px、缩到 0.94；第二对翼抬 42px、缩到 0.88；正中那张 0° 正位落在弧底。
 */
export function arcGeometry(offset) {
  const n = Number(offset) || 0;
  const distance = Math.abs(n);
  const scale = distance === 0
    ? 1
    : Number(Math.max(0.76, 0.94 - (distance - 1) * 0.06).toFixed(2));
  return {
    offset: n,
    distance,
    // `|| 0` 把正中的 -0 收敛成 0：CSS 变量里不该出现 -0px。
    lift: -(distance * 15 + n * n * 3) || 0,
    rotate: 0,
    scale,
  };
}
