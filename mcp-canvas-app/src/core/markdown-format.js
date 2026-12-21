/**
 * T20 轻量 Markdown 选区格式：粗体 / 标题 / 列表。
 * 只做纯字符串与选区换算，不依赖任何第三方编辑器库，底层 100% 仍是标准 Markdown。
 */

function clampRange(source, start, end) {
  const rawStart = Number.isFinite(Number(start)) ? Math.trunc(Number(start)) : 0;
  const rawEnd = Number.isFinite(Number(end)) ? Math.trunc(Number(end)) : rawStart;
  const s = Math.max(0, Math.min(rawStart, source.length));
  const e = Math.max(s, Math.min(rawEnd, source.length));
  return { start: s, end: e };
}

/** 粗体：包裹 **选中文字**；选区本身已包裹或紧贴外层 ** 时去包裹，连点两次回到原样。 */
export function toggleBoldInSelection(text, start, end) {
  const source = String(text ?? "");
  const range = clampRange(source, start, end);
  if (range.start === range.end) return { text: source, ...range };
  const { start: s, end: e } = range;
  const selected = source.slice(s, e);
  if (selected.length > 4 && selected.startsWith("**") && selected.endsWith("**")) {
    const inner = selected.slice(2, -2);
    return {
      text: source.slice(0, s) + inner + source.slice(e),
      start: s,
      end: s + inner.length,
    };
  }
  const wrappedOutside = s >= 2
    && e + 2 <= source.length
    && source.slice(s - 2, s) === "**"
    && source.slice(e, e + 2) === "**";
  if (wrappedOutside) {
    return {
      text: source.slice(0, s - 2) + selected + source.slice(e + 2),
      start: s - 2,
      end: e - 2,
    };
  }
  return {
    text: source.slice(0, s) + "**" + selected + "**" + source.slice(e),
    start: s + 2,
    end: e + 2,
  };
}

function lineBlockOf(source, start, end) {
  const blockStart = start === 0 ? 0 : source.lastIndexOf("\n", start - 1) + 1;
  let blockEnd;
  if (end > start && source[end - 1] === "\n") {
    blockEnd = end - 1;
  } else {
    const nextBreak = source.indexOf("\n", end);
    blockEnd = nextBreak === -1 ? source.length : nextBreak;
  }
  return { blockStart, blockEnd };
}

function toggleLinePrefix(source, start, end, prefix) {
  const clamped = clampRange(source, start, end);
  if (clamped.start === clamped.end) return { text: source, ...clamped };
  const { start: s, end: e } = clamped;
  const { blockStart, blockEnd } = lineBlockOf(source, s, e);
  const block = source.slice(blockStart, blockEnd);
  const lines = block.split("\n");
  const contentLines = lines.filter((line) => line.trim() !== "");
  if (!contentLines.length) return { text: source, start: s, end: e };
  const allPrefixed = contentLines.every((line) => line.startsWith(prefix));
  const nextLines = lines.map((line) => {
    if (line.trim() === "") return line;
    if (allPrefixed) return line.startsWith(prefix) ? line.slice(prefix.length) : line;
    return line.startsWith(prefix) ? line : prefix + line;
  });
  const nextBlock = nextLines.join("\n");
  const nextText = source.slice(0, blockStart) + nextBlock + source.slice(blockEnd);
  return { text: nextText, start: blockStart, end: blockStart + nextBlock.length };
}

/** 标题：给选区覆盖的行首加 / 去二级标题标记「## 」。 */
export function toggleHeadingInSelection(text, start, end) {
  return toggleLinePrefix(String(text ?? ""), start, end, "## ");
}

/** 列表：给选区覆盖的每一行行首加 / 去列表标记「- 」。 */
export function toggleListInSelection(text, start, end) {
  return toggleLinePrefix(String(text ?? ""), start, end, "- ");
}