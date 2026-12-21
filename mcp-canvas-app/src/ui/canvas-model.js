/**
 * 视图数据模型：JSON Canvas 1.0 ⇄ @xyflow/react 节点/连线互转，以及卡片排版小工具。
 * 只做纯数据换算，不碰 DOM、不碰磁盘。
 */

import { cleanFolderTitle, cleanStandardCanvas, createEmptyMeta, folderTitleFromText, isStackEntry, migrateRole } from "../core/canvas-store.js";
import { isBlueprintNode } from "../core/blueprint.js";
import { computeFolderCollapsedSize } from "../core/folder-spatial.js";
import { normalizePlaceholderFields } from "../core/placeholder-fields.js";
import { collectFoldedGroupView } from "../core/group-fold.js";

export const SIDES = ["top", "right", "bottom", "left"];

/** JSON Canvas 的方位词直接对应 react-flow 的 Handle 位置。 */
export function sideOfHandle(handleId, fallback) {
  const raw = String(handleId || "");
  const side = raw.slice(raw.indexOf("-") + 1);
  return SIDES.includes(side) ? side : fallback;
}

export function sourceHandleId(side) {
  return `s-${SIDES.includes(side) ? side : "right"}`;
}

export function targetHandleId(side) {
  return `t-${SIDES.includes(side) ? side : "left"}`;
}

/** 正文里塞了 <svg> 代码块，且元数据声明了无框矢量图，才算原理蓝图节点。 */
export function isBlueprint(node, metaEntry) {
  return isBlueprintNode(node, metaEntry);
}

export function roleOf(metaEntry) {
  return migrateRole(metaEntry && metaEntry.role).role || "claim";
}

/** 无框视觉形态：读入时旧角色可能还在，这里统一迁到 display。 */
export function displayOf(metaEntry) {
  if (!metaEntry) return "";
  if (metaEntry.display === "frameless-title" || metaEntry.display === "frameless-media") return metaEntry.display;
  return migrateRole(metaEntry.role).display || "";
}

const ROLE_FLAGS = Object.freeze({
  material: "材料",
  decision: "待定",
  action: "行动",
});

/**
 * 卡片右上角的状态标：前沿状态优先于角色。
 * 已否决必须压过 decision 角色的「待定」，待拍板交给卡片底部决策条表达。
 */
export function cardFlagOf(role, frontierStatus) {
  if (frontierStatus === "rejected") return "已否决";
  if (frontierStatus === "locked" || frontierStatus === "decided") return "已拍板";
  if (frontierStatus === "blocked") return "等前置拍板";
  if (frontierStatus === "frontier") return "";
  return ROLE_FLAGS[role] || "";
}

/**
 * 连线三档视觉分级：主干推进（spine）/ 轻弧溯源与拆解（trace）/ 旁注参考（note）。
 * 只读 edgesMeta 的 route / semantic / strength；扩展样式只留在 .canvas.meta.json。
 */
export const EDGE_TIERS = Object.freeze(["spine", "trace", "note"]);

export function edgeTierOf(entry) {
  const meta = entry && typeof entry === "object" ? entry : {};
  const semantic = String(meta.semantic || "").trim().toLowerCase();
  const strength = String(meta.strength || "").trim().toLowerCase();
  const route = String(meta.route || "").trim().toLowerCase();
  if (
    strength === "dashed"
    || strength === "dotted"
    || route === "dashed"
    || semantic === "note"
    || semantic === "ref"
    || semantic === "dashed"
  ) {
    return "note";
  }
  if (route === "curve" || semantic === "trace" || semantic === "drill" || semantic === "curve") {
    return "trace";
  }
  return "spine";
}

/**
 * 三档语义缩放：近景读全貌，中景只留标题加一句摘要，远景只朗读标题。
 * 0.8 与 0.55 两个边界都归上一档，滚轮停在边界上不来回抖。
 * 卡片、原理蓝图与连线胶囊共用这一套阈值，V15 起把边界显式导出给测试与连线组件。
 */
export const ZOOM_TIER_THRESHOLDS = Object.freeze({ near: 0.8, mid: 0.55 });

export function zoomTierOf(zoom) {
  const raw = Number(zoom);
  const safe = Number.isFinite(raw) ? raw : 1;
  if (safe >= ZOOM_TIER_THRESHOLDS.near) return "near";
  if (safe >= ZOOM_TIER_THRESHOLDS.mid) return "mid";
  return "far";
}

/**
 * 卡面克制色板：写的是官方 JSON Canvas 的 color 字段，界面只映射到极低饱和纸色。
 * 第一档是无色（不写 color），其余五档在昼夜两套里都保住正文对比度 >= 4.5:1。
 */
export const CARD_TINTS = Object.freeze([
  Object.freeze({ key: "none", label: "无色", value: "" }),
  Object.freeze({ key: "paper", label: "暖纸", value: "#F3EDE4" }),
  Object.freeze({ key: "smoke", label: "烟灰", value: "#E9E6E1" }),
  Object.freeze({ key: "ochre", label: "淡赭", value: "#EEDFCB" }),
  Object.freeze({ key: "moss", label: "苔灰", value: "#DFE5D9" }),
  Object.freeze({ key: "mist", label: "雾蓝", value: "#DCE3EA" }),
]);

/** 官方 1–6 预设色号同样收拢到这套克制纸色，绝不把高饱和彩虹色泼上卡面。 */
const PRESET_TINT = Object.freeze({
  1: "ochre",
  2: "moss",
  3: "mist",
  4: "smoke",
  5: "paper",
  6: "ochre",
});

/** 把任意 color 值（预设色号或十六进制）折算成色板里的档位键，认不出就当无色。 */
export function tintKeyOf(color) {
  const raw = String(color || "").trim();
  if (!raw) return "none";
  if (PRESET_TINT[raw]) return PRESET_TINT[raw];
  const hit = CARD_TINTS.find((tint) => tint.value.toLowerCase() === raw.toLowerCase());
  return hit ? hit.key : "none";
}

/**
 * 标题兜底：取首条非空有效行，去掉 Markdown 标记符号，默认截到 26 字。
 * 没有 # 标题的纯正文卡也拿得到标题，远景因此不会出现空白方块。
 * maxChars 传 0 表示不截断，给近景整行显示用。
 */
const CARD_RULE_LINE = /^([-*_])(?:\s*\1){2,}$/;

/** 卡片标题单行清洗：剥掉 Markdown 标记；只剩星号 / 符号的残片不算标题。 */
function markdownLineOf(line) {
  let text = String(line ?? "").trim();
  text = text
    .replace(/^#{1,6}\s*/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/`/g, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/^[*_]+|[*_]+$/g, "")
    .trim();
  text = text
    .replace(/^#{1,6}\s*/, "")
    .replace(/^>\s*/, "")
    .replace(/^[*_]+|[*_]+$/g, "")
    .trim();
  return text.replace(/\s+/g, " ").trim();
}

/**
 * 只读视图去重：侧车已有独立标题，且正文首行去掉 # 与多余空白后与标题全等时，
 * 跳过这行重复标题；只作用于展示文本，绝不回写 .canvas，也不改编辑草稿。
 */
export function stripRepeatedTitleLine(text, ownTitle) {
  const raw = String(text ?? "");
  const title = String(ownTitle ?? "").replace(/\s+/g, " ").trim();
  if (!title) return raw;
  const lines = raw.split(/\r?\n/);
  const firstIndex = lines.findIndex((line) => line.trim());
  if (firstIndex < 0) return raw;
  const first = lines[firstIndex]
    .trim()
    .replace(/^#{1,6}\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (first !== title) return raw;
  return lines.slice(firstIndex + 1).join("\n").replace(/^\s*\r?\n/, "");
}

export function titleOf(text, maxChars = 26) {
  let clean = "";
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || CARD_RULE_LINE.test(trimmed)) continue;
    const candidate = markdownLineOf(trimmed);
    if (!candidate || /^[\s*_~`-]+$/.test(candidate)) continue;
    clean = candidate;
    break;
  }
  if (!clean) return "";
  const limit = Number(maxChars);
  if (!Number.isFinite(limit) || limit <= 0) return clean;
  const chars = Array.from(clean);
  return chars.length > limit ? chars.slice(0, limit).join("") : clean;
}

/** 标题之外的剩余正文行。skipFirst 传 false 表示整段都是正文（标题已单独存在侧车）。 */
export function bodyLinesOf(text, skipFirst = true) {
  const lines = String(text || "").split("\n");
  const idx = lines.findIndex((line) => line.trim());
  if (idx < 0) return [];
  return lines.slice(skipFirst ? idx + 1 : 0).filter((line) => line.trim().length > 0);
}

/** 中景用的那句核心摘要：标题之外的首行有效正文，没有就回退空串。 */
export function firstSummaryLineOf(text, skipFirst = true) {
  const first = bodyLinesOf(text, skipFirst)
    .map((line) => line.trim())
    .find((line) => line && !CARD_RULE_LINE.test(line));
  const cleaned = markdownLineOf(first || "");
  return /^[\s*_~`-]+$/.test(cleaned) ? "" : cleaned;
}

/** 卡面高度的上下界：下界留一行标题，上界一屏能读完，超过就交给卡内滚动。 */
export const CARD_HEIGHT_MIN = 120;
export const CARD_HEIGHT_MAX = 720;

/**
 * 节点标题：侧车里单独存的单行 title 优先，没有就沿用正文 / 标签 / 文件名的首行兜底。
 * 老画布一张都不用改，新改的标题也只落在 .meta.json。
 */
export function nodeTitleOf(node, metaEntry) {
  const own = String((metaEntry && metaEntry.title) || node?.data?.title || "")
    .replace(/\s+/g, " ")
    .trim();
  return own || titleOf(node?.data?.text || node?.data?.label || node?.data?.file || "");
}

/** 卡片按内容自适应高度：只为编辑后的落盘尺寸兜底，不做实时重排。 */
export function estimateHeight(text, width) {
  const cols = Math.max(8, Math.floor((Math.max(160, width) - 40) / 14));
  let rows = 0;
  for (const line of String(text || "").split("\n")) {
    rows += Math.max(1, Math.ceil(line.length / cols));
  }
  rows = Math.max(2, rows);
  return Math.min(CARD_HEIGHT_MAX, Math.max(CARD_HEIGHT_MIN, Math.round(rows * 23 + 46)));
}

/** 极简行级差异：只标出被删掉与被新增的行，够看清改了什么。 */
export function diffLines(before, after) {
  const a = String(before || "").split("\n");
  const b = String(after || "").split("\n");
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ kind: "del", text: a[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: "add", text: b[j] });
    j += 1;
  }
  return out.slice(0, 40);
}

/** 图片与短视频走素材卡，不参与「临时文件摞」的自动叠放。 */
const FILE_STACK_EXCLUDE_RE = /\.(png|jpe?g|webp|gif|svg|bmp|avif|mp4|webm|mov|m4v)$/i;

/** 单个节点是不是可叠成临时文件摞的文件：只认带 file 字段的非图片 / 非视频节点。 */
export function isFileStackMember(node) {
  if (!node || !node.id || node.hidden) return false;
  const data = node.data && typeof node.data === "object" ? node.data : {};
  const file = String(data.file ?? node.file ?? "").trim();
  if (!file) return false;
  if (FILE_STACK_EXCLUDE_RE.test(file)) return false;
  const type = String(node.type || "");
  if (type === "frame" || type === "stack" || type === "group" || type === "blueprint" || type === "fileStack") return false;
  return true;
}

/**
 * 检测临时文件摞（Stack）：几份 PDF / 文件落在几乎同一个位置（斜向错峰或完全重合）时自然成一摞。
 * 纯视图计算：只读节点位置与文件名，不写 folderId、不写文件夹标题 / 染色，也不改 .canvas 任何字段。
 */
export function detectFileStacks(nodes, options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const opts = options && typeof options === "object" ? options : {};
  const threshold = Number.isFinite(Number(opts.threshold)) ? Math.max(0, Number(opts.threshold)) : 48;
  const candidates = list.filter(isFileStackMember).map((node, order) => {
    const pos = node.position || { x: Number(node.x) || 0, y: Number(node.y) || 0 };
    return { node, order, x: Number(pos.x) || 0, y: Number(pos.y) || 0 };
  });
  const parent = candidates.map((_, index) => index);
  const find = (index) => {
    let cur = index;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const dx = Math.abs(candidates[i].x - candidates[j].x);
      const dy = Math.abs(candidates[i].y - candidates[j].y);
      if (dx > threshold || dy > threshold) continue;
      const sameSpot = dx <= 0.5 && dy <= 0.5;
      const diagonal = dx > 0.5 && dy > 0.5 && Math.abs(dx - dy) <= 12;
      if (sameSpot || diagonal) union(i, j);
    }
  }
  const groups = new Map();
  for (let i = 0; i < candidates.length; i += 1) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(candidates[i]);
  }
  const stacks = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort((a, b) => a.order - b.order);
    const cover = members[0].node;
    const files = members.map(({ node }) => {
      const data = node.data && typeof node.data === "object" ? node.data : {};
      const file = String(data.file ?? node.file ?? "");
      return { id: node.id, name: String(file).split("/").pop() || "未命名文件", file };
    });
    stacks.push({
      id: `filestack:${cover.id}`,
      coverId: cover.id,
      memberIds: members.map(({ node }) => node.id),
      count: members.length,
      title: files[0].name,
      files,
    });
  }
  return stacks;
}

/** 画布对象 → react-flow 节点数组。 */
export function toFlowNodes(canvas, meta) {
  const nodesMeta = (meta && meta.nodesMeta) || {};
  const proposals = (meta && Array.isArray(meta.proposals) ? meta.proposals : []);
  const byId = new Map();
  for (const proposal of proposals) {
    if (!byId.has(proposal.targetNodeId)) byId.set(proposal.targetNodeId, proposal);
  }
  // 前置卡标题表：受阻卡要当场说清「在等哪几张」，不在卡片里再翻一遍画布。
  const titleById = new Map();
  const nodeById = new Map();
  for (const node of canvas.nodes || []) {
    titleById.set(node.id, nodeTitleOf({ data: node }, nodesMeta[node.id]));
    nodeById.set(node.id, node);
  }
  // T10-3：折叠分组的成员只在视图层隐身，计数角标从侧车快照现算。
  const foldView = collectFoldedGroupView(canvas.nodes || [], meta);

  // 文件夹收纳共识：收起态成员收进代表卡，代表自己不被收；摊开态反过来，代表退场、成员回到台面。
  const stacks = [];
  for (const node of canvas.nodes || []) {
    const entry = nodesMeta[node.id] || {};
    if (!isStackEntry({ nodesMeta }, node.id)) continue;
    stacks.push({
      id: node.id,
      title: cleanFolderTitle(entry.stackTitle) || folderTitleFromText(node.text || node.label || "") || "未命名文件夹",
      collapsed: entry.collapsed !== false,
      memberIds: (Array.isArray(entry.memberIds) ? entry.memberIds : []).filter((id) => id !== node.id),
      fanLayout: entry.fanLayout === "list" ? "list" : "grid",
    });
  }
  const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/i;
  const peekOfMember = (id) => {
    const member = nodeById.get(id);
    const entry = nodesMeta[id] || {};
    const file = String(member?.file || "");
    const kind = member?.type === "file"
      ? (IMAGE_FILE_RE.test(file) ? "image" : "file")
      : (member?.type === "group" ? "group" : "text");
    return {
      id,
      title: titleById.get(id) || (file ? file.split("/").pop() : "") || "未命名",
      file,
      kind,
    };
  };

  const mapped = (canvas.nodes || []).map((node) => {
    const entry = nodesMeta[node.id] || {};
    const proposal = byId.get(node.id) || null;
    // v12 首帧可见性：把宽高同时写到节点顶层与 style。只写 style 时节点要等首次测量完成才可见，
    // 旧标签页在后台重载、ResizeObserver 回调被浏览器挂起时会停在 visibility: hidden。
    const dim = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : undefined);
    const common = {
      id: node.id,
      position: { x: node.x, y: node.y },
      width: dim(node.width),
      height: dim(node.height),
      style: { width: node.width, height: node.height },
      selected: false,
      hidden: false,
    };
    const color = String(node.color || "");
    if (isStackEntry({ nodesMeta }, node.id)) {
      const stack = stacks.find((item) => item.id === node.id);
      const memberIds = stack ? stack.memberIds : [];
      const size = computeFolderCollapsedSize(memberIds.length);
      return {
        ...common,
        width: dim(size.width),
        height: dim(size.height),
        style: { ...common.style, width: size.width, height: size.height },
        type: "stack",
        draggable: true,
        selectable: true,
        data: {
          stackTitle: stack ? stack.title : "未命名文件夹",
          memberIds,
          memberTitles: memberIds.map((id) => titleById.get(id)).filter(Boolean),
          memberPeek: memberIds.slice(0, 3).map(peekOfMember),
          memberCount: memberIds.length,
          sizeTier: size.tier,
          peekCount: size.peekCount,
          peekOverflow: size.peekOverflow,
          adaptiveWidth: size.width,
          adaptiveHeight: size.height,
          nativeWidth: node.width,
          nativeHeight: node.height,
          memberShelfPos: entry.memberShelfPos && typeof entry.memberShelfPos === "object" ? entry.memberShelfPos : {},
          collapsed: stack ? stack.collapsed : true,
          fanLayout: stack ? stack.fanLayout : "grid",
          locked: entry.locked === true,
          muted: entry.muted === true,
          color,
          folderIcon: String(entry.folderIcon || ""),
        },
      };
    }
    if (node.type === "group") {
      return {
        ...common,
        type: "frame",
        // 分组是可拖动的容器：拖框时框内卡片整组跟着走，归属不写盘。
        draggable: true,
        selectable: true,
        zIndex: 0,
        data: {
          label: String(node.label || "分组"),
          color,
          folded: foldView.foldedIds.has(node.id),
          foldedCount: foldView.countById.get(node.id) || 0,
        },
      };
    }
    if (node.type === "file") {
      // T10-2：「待补真图」占位标记与三行字段只从侧车读进视图，.canvas 里仍是标准 file 节点。
      const placeholderFields = entry.placeholder === true ? normalizePlaceholderFields(entry.placeholderFields) : null;
      return {
        ...common,
        type: "media",
        data: {
          file: String(node.file || ""),
          title: String(entry.title || ""),
          caption: String(entry.caption || ""),
          role: roleOf(entry),
          display: displayOf(entry),
          locked: entry.locked === true,
          muted: entry.muted === true,
          proposal,
          color,
          placeholder: Boolean(placeholderFields),
          placeholderFields: placeholderFields || null,
          reservedWidth: Number(entry.mediaWidth) > 0 ? Number(entry.mediaWidth) : Number(node.width) || 320,
          reservedHeight: Number(entry.mediaHeight) > 0 ? Number(entry.mediaHeight) : Number(node.height) || 200,
        },
      };
    }
    if (isBlueprint(node, entry)) {
      return {
        ...common,
        type: "blueprint",
        data: {
          text: String(node.text || ""),
          title: String(entry.title || ""),
          role: roleOf(entry),
          display: displayOf(entry),
          locked: entry.locked === true,
          muted: entry.muted === true,
          proposal,
          color,
        },
      };
    }
    return {
      ...common,
      type: "card",
      data: {
        text: String(node.text || ""),
        title: String(entry.title || ""),
        role: roleOf(entry),
        display: displayOf(entry),
        locked: entry.locked === true,
        muted: entry.muted === true,
        isFocus: entry.isFocus === true,
        heightLocked: entry.heightLocked === true,
        stale: entry.stale === true,
        frontierStatus: entry.frontierStatus || null,
        recommended: entry.recommended === true,
        cost: String(entry.cost || ""),
        dependsOn: Array.isArray(entry.dependsOn) ? entry.dependsOn : [],
        dependsOnTitles: (Array.isArray(entry.dependsOn) ? entry.dependsOn : [])
          .map((id) => titleById.get(id))
          .filter(Boolean),
        foldedGroupId: entry.foldedGroupId || null,
        verifiedAt: entry.verifiedAt || null,
        proposal,
        color,
      },
    };
  });

  // 分组画框永远垫在卡片下面：先渲染分组，后渲染卡片。
  const ordered = applyStackMeta(mapped, meta).sort(
    (a, b) => (a.type === "frame" ? 0 : 1) - (b.type === "frame" ? 0 : 1),
  );
  if (!foldView.hiddenIds.size) return ordered;
  return ordered.map((node) => (foldView.hiddenIds.has(node.id) ? { ...node, hidden: true } : node));
}

/**
 * 牌堆收纳：按元数据算出「哪些节点被收进哪一叠」，以及哪几张叠代表卡此刻该隐身。
 * 纯函数，只读元数据，绝不改画布上的任何坐标与尺寸。
 * 收起态：成员一律收进最近的收起叠；摊开态：成员回到台面，代表卡退场（除非外面还套着一层收起的叠）。
 * @returns {{collapsed: Set<string>, expanded: Set<string>, hiddenIds: Set<string>, ownerOf: Map<string, string>}}
 */
export function collectStackView(meta) {
  const nodesMeta = (meta && meta.nodesMeta) || {};
  const stackIds = Object.keys(nodesMeta).filter((id) => isStackEntry({ nodesMeta }, id));
  const collapsed = new Set();
  const expanded = new Set();
  for (const id of stackIds) {
    const entry = nodesMeta[id] || {};
    if (entry.collapsed === false) expanded.add(id);
    else collapsed.add(id);
  }
  const hiddenIds = new Set();
  const ownerOf = new Map();

  // ancestorId 为空串表示这一层本身露在台面上，成员的线要收束到它自己的代表。
  const absorb = (containerId, stackEntry, memberTarget, depth) => {
    if (depth > 8) return;
    const members = (Array.isArray(stackEntry.memberIds) ? stackEntry.memberIds : [])
      .filter((id) => id !== containerId && nodesMeta[id]);
    for (const memberId of members) {
      const memberEntry = nodesMeta[memberId];
      if (isStackEntry({ nodesMeta }, memberId)) {
        if (collapsed.has(memberId)) {
          // 叠里套着的一层也是收起的：它整张跟着外层藏起来，内部成员继续归外层。
          hiddenIds.add(memberId);
          ownerOf.set(memberId, memberTarget || containerId);
          absorb(memberId, memberEntry, memberTarget || containerId, depth + 1);
        } else {
          // 摊开的叠套在收起叠里：只收起外层代表，摊开的成员仍在台面外。
          absorb(memberId, memberEntry, memberTarget || containerId, depth + 1);
        }
        continue;
      }
      hiddenIds.add(memberId);
      ownerOf.set(memberId, memberTarget || containerId);
    }
  };

  for (const id of collapsed) absorb(id, nodesMeta[id], "", 0);
  // 摊开的叠：代表卡退场，把位置让给摊开的成员。
  for (const id of expanded) if (!hiddenIds.has(id)) hiddenIds.add(id);
  return { collapsed, expanded, hiddenIds, ownerOf };
}

/** 把牌堆收纳结果套到已经转好的节点列表上：只改视图字段，不动坐标与尺寸。 */
export function applyStackMeta(nodes, meta) {
  const list = Array.isArray(nodes) ? nodes : [];
  const view = collectStackView(meta);
  if (!view.hiddenIds.size) return list;
  return list.map((node) => {
    if (!view.hiddenIds.has(node.id)) return node;
    // 已经收起收纳的卡不再叠第二次：收纳优先，免得两套收纳互相抢视线。
    if (node.hidden) return node;
    return { ...node, hidden: true };
  });
}

/** 渲染层连线收束：成员与外部之间的线改挂到收起文件夹的代表卡，文件夹内互连在收起态隐身。 */
export function remapStackEdges(edges, meta) {
  const list = Array.isArray(edges) ? edges : [];
  const view = collectStackView(meta);
  if (!view.collapsed.size) return list;
  const remap = (id) => {
    let cur = String(id || "");
    const seen = new Set();
    while (view.ownerOf.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = view.ownerOf.get(cur);
    }
    return cur;
  };
  const groupKey = (source, target) => `${source}\u0000${target}`;
  const groups = new Map();
  const out = list.map((edge) => {
    const source = remap(edge.source);
    const target = remap(edge.target);
    const next = source === edge.source && target === edge.target ? edge : { ...edge, source, target };
    if (source === target) {
      // 收起态里同一个叠内部的两端连起来没有信息量：暂时隐身，拆叠或摊开后原样回来。
      return { ...next, hidden: true, data: { ...(next.data || {}), stackCollapsed: true } };
    }
    const key = groupKey(source, target);
    if (!groups.has(key)) {
      groups.set(key, [next]);
      return next;
    }
    groups.get(key).push(next);
    return { ...next, hidden: true, data: { ...(next.data || {}), stackCollapsed: true } };
  });
  // 同一方向的多条线只留第一条露面，其余在渲染层并进它的计数里，原生连线一条不删。
  for (const edge of out) {
    if (edge.hidden) continue;
    const merged = groups.get(groupKey(edge.source, edge.target));
    if (!merged || !merged.length) continue;
    const extra = merged.length - 1;
    if (extra <= 0) continue;
    edge.data = { ...(edge.data || {}), stackedCount: extra };
  }
  return out;
}

/** 画布对象 → react-flow 连线数组。 */
export function toFlowEdges(canvas, meta) {
  const edgesMeta = (meta && meta.edgesMeta) || {};
  const mapped = (canvas.edges || []).map((edge) => {
    const entry = edgesMeta[edge.id] || {};
    const tier = edgeTierOf(entry);
    const route = entry.route === "curve" || (!entry.route && tier === "trace") ? "curve" : "ortho";
    // 主干默认带箭头；其它档按官方 toEnd 决定，箭头颜色跟着线档走。
    const wantsArrow = edge.toEnd === "arrow" || tier === "spine";
    return {
      id: edge.id,
      source: edge.fromNode,
      target: edge.toNode,
      sourceHandle: sourceHandleId(edge.fromSide),
      targetHandle: targetHandleId(edge.toSide),
      type: "pill",
      markerEnd: wantsArrow ? `url(#cmv-arrow-${tier})` : undefined,
      data: {
        label: String(edge.label || ""),
        route,
        tier,
        strength: entry.strength || "solid",
        semantic: entry.semantic || null,
        color: edge.color || null,
      },
    };
  });
  const remapped = remapStackEdges(mapped, meta);
  // T10-3：折叠整组时，指向组内隐身成员的连线一并从视图层收起；原生连线一条不删。
  const foldHidden = collectFoldedGroupView(canvas.nodes || [], meta).hiddenIds;
  if (!foldHidden.size) return remapped;
  return remapped.map((edge) => (
    foldHidden.has(edge.source) || foldHidden.has(edge.target)
      ? { ...edge, hidden: true }
      : edge
  ));
}

/**
 * 祖先聚光灯：只保留「问题卡（problem）+ 目标卡 + 它真正的上游链路」。
 * 纯函数，画布格式（fromNode/toNode）与视图格式（source/target）都吃得下。
 * 旁路分支不进来：只沿指向当前节点的连线反向一层层往上收。
 * @returns {{nodeIds: Set<string>, edgeIds: Set<string>, chainTitles: string[], chainIds: string[], steps: number}}
 */
export function computeAncestorSpotlight(targetId, nodes, edges, meta) {
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map();
  for (const node of list) {
    if (node && node.id) byId.set(node.id, node);
  }
  const id = String(targetId || "");
  const nodeIds = new Set();
  const edgeIds = new Set();
  if (!id || !byId.has(id)) {
    return { nodeIds, edgeIds, chainTitles: [], chainIds: [], steps: 0 };
  }

  const incoming = new Map();
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!edge) continue;
    const from = String(edge.fromNode ?? edge.source ?? "");
    const to = String(edge.toNode ?? edge.target ?? "");
    if (!from || !to) continue;
    if (!incoming.has(to)) incoming.set(to, []);
    incoming.get(to).push({ from, edgeId: String(edge.id || "") });
  }

  const depth = new Map([[id, 0]]);
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift();
    const step = depth.get(cur);
    for (const link of incoming.get(cur) || []) {
      if (!byId.has(link.from)) continue;
      if (link.edgeId) edgeIds.add(link.edgeId);
      if (depth.has(link.from)) continue;
      depth.set(link.from, step + 1);
      queue.push(link.from);
    }
  }

  // 上游最远的那张排最前：拼给 AI 的上下文按「上游 → 当前」读才顺。
  const ordered = [...depth.keys()].sort((a, b) => depth.get(b) - depth.get(a));
  const nodesMeta = (meta && meta.nodesMeta) || {};
  const anchorIds = list
    .filter((node) => node && node.id && roleOf(nodesMeta[node.id]) === "problem")
    .map((node) => node.id);

  const chainIds = [];
  for (const anchorId of anchorIds) {
    if (!depth.has(anchorId)) chainIds.push(anchorId);
  }
  chainIds.push(...ordered);
  for (const nodeId of chainIds) nodeIds.add(nodeId);

  const chainTitles = chainIds.map((nodeId) => {
    const node = byId.get(nodeId);
    return titleOf(node?.text || node?.label || node?.file || "");
  }).filter(Boolean);

  let steps = 0;
  for (const step of depth.values()) steps = Math.max(steps, step);

  return { nodeIds, edgeIds, chainTitles, chainIds, steps };
}

/** react-flow 节点/连线 → 官方 JSON Canvas（只留官方键，元数据另存）。 */
export function toCanvas(nodes, edges) {
  const official = [];
  for (const node of nodes) {
    if (node.hidden) {
      // 收起态里的卡仍在盘上，位置与尺寸照旧，只是不进主视野。
    }
    const width = Math.round(Number(node.width || node.style?.width) || 0) || undefined;
    const height = Math.round(Number(node.height || node.style?.height) || 0) || undefined;
    const base = {
      id: node.id,
      x: Math.round(node.position.x),
      y: Math.round(node.position.y),
      width,
      height,
    };
    // 卡面颜色走官方 color 字段：没上色就一个键都不写，保持文件干净。
    const color = String(node.data?.color || "");
    if (color) base.color = color;
    if (node.type === "frame") {
      official.push({ ...base, type: "group", label: String(node.data?.label || "") });
    } else if (node.type === "media" || node.type === "fileStack") {
      official.push({ ...base, type: "file", file: String(node.data?.file || "") });
    } else if (node.type === "blueprint") {
      official.push({ ...base, type: "text", text: String(node.data?.text || "") });
    } else if (node.type === "stack") {
      // 叠代表卡在盘上只是一枚书签：正文写叠标题，成员表与姿态全在 .meta.json。
      // V08 自适应尺寸只改视图锚点，写回 .canvas 时仍保留代表卡原始宽高。
      const nativeWidth = Number(node.data?.nativeWidth);
      const nativeHeight = Number(node.data?.nativeHeight);
      official.push({
        ...base,
        width: Number.isFinite(nativeWidth) && nativeWidth > 0 ? Math.round(nativeWidth) : base.width,
        height: Number.isFinite(nativeHeight) && nativeHeight > 0 ? Math.round(nativeHeight) : base.height,
        type: "text",
        text: cleanFolderTitle(node.data?.stackTitle) || "未命名文件夹",
      });
    } else {
      official.push({ ...base, type: "text", text: String(node.data?.text || "") });
    }
  }
  const flowEdges = edges.map((edge) => ({
    id: edge.id,
    fromNode: edge.source,
    toNode: edge.target,
    fromSide: sideOfHandle(edge.sourceHandle, "right"),
    toSide: sideOfHandle(edge.targetHandle, "left"),
    toEnd: edge.markerEnd ? "arrow" : "none",
    label: String(edge.data?.label || ""),
  }));
  return cleanStandardCanvas({ nodes: official, edges: flowEdges });
}

/** 兜底的空元数据。 */
export function emptyMeta() {
  return createEmptyMeta();
}

/** 长文阈值：超过 300 字的普通卡原地编辑换成居中纸面，卡里只留摘要。 */
export const LONG_TEXT_LIMIT = 300;

/** 卡面双击该不该摊到纸面：长文、日志代码、纸面文档与蓝图都走纸面，短卡留在原地写。 */
export function isLongFormText(text) {
  return String(text || "").length > LONG_TEXT_LIMIT;
}

