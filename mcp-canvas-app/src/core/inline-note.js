/**
 * 长文笔记卡原地单一编辑面规则：纯函数，不碰 React、DOM（浏览器文档对象模型）与磁盘。
 * 浏览器界面与 Node（服务端脚本运行时）冒烟测试共用同一套判定，保证行为一致。
 */

/** 锁卡拦截提示：双击锁定卡只给这一句，不进入编辑态。 */
export const INLINE_LOCKED_NOTICE = "已锁定，请先解锁再编辑";
/** 空文本保护提示：清空或只剩空白时回退原文，绝不静默清空卡片。 */
export const INLINE_EMPTY_NOTICE = "正文是空的：已保留原内容，没有覆盖这张卡";
/** 原地编辑面高度上下界：随内容舒展，封顶后交给内部滚动，不撑破整张画布。 */
export const INLINE_EDITOR_MIN_HEIGHT = 150;
export const INLINE_EDITOR_MAX_HEIGHT = 420;

/** 锁卡保护：locked === true 的卡片禁止进入任何编辑态。 */
export function guardInlineEdit(locked) {
  if (locked === true) return { allowed: false, notice: INLINE_LOCKED_NOTICE };
  return { allowed: true, notice: "" };
}

/** 蓝图卡判定：无框媒体标记或正文里带 <svg> 的文本卡仍走右侧读写栏。 */
export function isBlueprintLikeText(text, display) {
  if (display === "frameless-media") return true;
  return /<svg[\s>]/i.test(String(text ?? ""));
}

/**
 * 双击进入时的去向：
 * - blocked：锁定卡拦截，不进入编辑；
 * - title：空白卡先写标题；
 * - sheet：蓝图卡走既有右侧读写栏；
 * - inline：文本卡 / 长文卡原地进入单一编辑面。
 */
export function planInlineEntry({ text, title, display, locked } = {}) {
  const guard = guardInlineEdit(locked === true);
  if (!guard.allowed) return { route: "blocked", notice: guard.notice };
  const body = String(text ?? "");
  const ownTitle = String(title ?? "").replace(/\s+/g, " ").trim();
  if (!ownTitle && !body.trim()) return { route: "title", notice: "" };
  if (isBlueprintLikeText(body, display)) return { route: "sheet", notice: "" };
  return { route: "inline", notice: "" };
}

/** 原地编辑的初始草稿：有独立标题时就是全文，老卡跳过被当作标题念的首行。 */
export function inlineDraftOf(text, hasOwnTitle) {
  const raw = String(text ?? "");
  if (hasOwnTitle) return raw;
  const lines = raw.split("\n");
  const idx = lines.findIndex((line) => line.trim());
  if (idx < 0) return "";
  return lines.slice(idx + 1).join("\n").replace(/^\n+/, "");
}

/** 编辑稿收尾：只去掉末尾空白，正文内部的换行与缩进一个字不动。 */
export function normalizeInlineDraft(draft) {
  return String(draft ?? "").replace(/\s+$/, "");
}

/** 空文本判定：清空或只剩空白都算空稿。 */
export function isBlankInlineDraft(draft) {
  return !String(draft ?? "").trim();
}

/** 编辑面高度夹紧：内容再长也不超过上限，超出部分在编辑面内部滚动。 */
export function clampInlineEditorHeight(scrollHeight) {
  const raw = Number(scrollHeight);
  if (!Number.isFinite(raw) || raw <= 0) return INLINE_EDITOR_MIN_HEIGHT;
  return Math.max(INLINE_EDITOR_MIN_HEIGHT, Math.min(INLINE_EDITOR_MAX_HEIGHT, Math.round(raw)));
}

/** 老卡首行仍是标题：只替换首行之后的正文，首行与原有空行间距原样保留。 */
function mergeLegacyBody(original, draft) {
  const lines = String(original ?? "").split("\n");
  const idx = lines.findIndex((line) => line.trim());
  const body = normalizeInlineDraft(draft);
  if (idx < 0) return body;
  let gap = 0;
  while (idx + 1 + gap < lines.length && !lines[idx + 1 + gap].trim()) gap += 1;
  const prefix = lines.slice(0, idx + 1 + gap).join("\n");
  return (body ? `${prefix}\n${body}` : prefix).replace(/\s+$/, "");
}

/**
 * 退出原地编辑时的提交决策：
 * - unchanged：没改字，不落盘、不压撤销栈；
 * - empty：清空或只剩空白，回退原文并给轻提示；
 * - save：有实质改动，落盘一次；updateText 内部在改动前压入一步快照。
 */
export function planInlineCommit({ originalText, draft, hasOwnTitle } = {}) {
  const original = String(originalText ?? "");
  const before = normalizeInlineDraft(original);
  const next = normalizeInlineDraft(draft);
  if (hasOwnTitle) {
    if (next === before) {
      return { action: "unchanged", changed: false, pushHistory: false, text: original, notice: "" };
    }
    if (isBlankInlineDraft(next)) {
      return { action: "empty", changed: false, pushHistory: false, text: original, notice: INLINE_EMPTY_NOTICE };
    }
    return { action: "save", changed: true, pushHistory: true, text: next, notice: "" };
  }
  // 老卡首行仍是标题：正文只换首行之后的段落，首行一个字不动。
  // 原稿与当前稿用同一套拼法归一后再比：标题与正文之间的空行不被误判成改动。
  const beforeMerged = mergeLegacyBody(original, inlineDraftOf(original, false));
  const merged = mergeLegacyBody(original, next);
  if (merged === beforeMerged) {
    return { action: "unchanged", changed: false, pushHistory: false, text: original, notice: "" };
  }
  if (isBlankInlineDraft(next)) {
    return { action: "empty", changed: false, pushHistory: false, text: original, notice: INLINE_EMPTY_NOTICE };
  }
  return { action: "save", changed: true, pushHistory: true, text: merged, notice: "" };
}