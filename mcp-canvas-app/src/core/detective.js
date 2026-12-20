/**
 * 暗线只读侦探。
 * 100% 只读：输入一张画布，输出结构快照、红线提醒与最多 3 条带原文的追问。
 * 不写盘、不改数据，日志由服务端另行追加。
 *
 * 分区口径：只有画布在 meta.json 里显式写了 zoneMap 时，才统计左右区偏斜；
 * 自由画布只跑通用结构指标（孤立卡、单卡超长、待拍板堆积、收拢过浅）。
 */

import { hashText, centerInside, normalizeZoneMap } from "./canvas-store.js";
import { isBlueprintNode } from "./blueprint.js";

/**
 * 从分组标题粗判分区键。
 * 只留给旧渲染器做折叠提示；侦探主流程不再用它套模板。
 */
export function zoneOfLabel(label) {
  const t = String(label || "");
  if (/G0/i.test(t)) return "g0";
  const m = t.match(/区\s*([1-5])/);
  return m ? `z${m[1]}` : null;
}

/** 按 zoneMap 给每个分组标分区；没给映射时一律 zone 为 null。 */
function groupByZone(canvasObj, zoneMap) {
  const groups = (canvasObj.nodes || []).filter((n) => n.type === "group");
  return groups.map((g) => ({
    group: g,
    zone: zoneMap ? (zoneMap[g.id] || zoneMap[g.label] || null) : null,
  }));
}

/** 找到包住该节点的最小分组（原生画布允许分组套分组）。 */
function owningGroup(node, zones) {
  let best = null;
  let bestArea = Infinity;
  for (const item of zones) {
    if (!centerInside(node, item.group)) continue;
    const area = item.group.width * item.group.height;
    if (area < bestArea) {
      bestArea = area;
      best = item;
    }
  }
  return best;
}

function clip(text, size = 44) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > size ? `${s.slice(0, size)}…` : s;
}

function titleOf(node) {
  const first = String(node.text || "").split("\n").find((line) => line.trim());
  return clip((first || "").replace(/^#+\s*/, "").replace(/\*\*/g, ""), 26);
}

/**
 * 分析画布。
 * @param {object} canvasObj 画布数据
 * @param {object} prevHashesMap 上一轮节点哈希表，用于标出本轮变过的节点
 * @param {object} metaObj 扩展元数据（版本 2）；没有 zoneMap 时只跑通用结构指标
 * @returns {{snapshot: object, curHashes: object, questions: object[]}}
 */
export function analyzeCanvas(canvasObj, prevHashesMap, metaObj) {
  const canvas = canvasObj && typeof canvasObj === "object" ? canvasObj : { nodes: [], edges: [] };
  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const edges = Array.isArray(canvas.edges) ? canvas.edges : [];

  const nodesMeta = metaObj && typeof metaObj === "object" && metaObj.nodesMeta
    && typeof metaObj.nodesMeta === "object" ? metaObj.nodesMeta : null;
  const metaOf = (id) => (nodesMeta && nodesMeta[id] && typeof nodesMeta[id] === "object" ? nodesMeta[id] : null);
  const zoneMap = normalizeZoneMap(metaObj && metaObj.zoneMap);
  const hasZoneMap = Boolean(zoneMap);
  const zones = groupByZone(canvas, zoneMap);

  const cards = nodes.filter((n) => n.type !== "group");
  const linked = new Set();
  for (const e of edges) {
    linked.add(e.fromNode);
    linked.add(e.toNode);
  }

  const counts = { g0: 0, z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, other: 0, loose: 0 };
  const zoneOf = new Map();
  for (const node of cards) {
    const owner = owningGroup(node, zones);
    const zone = owner ? owner.zone || "other" : "loose";
    zoneOf.set(node.id, zone);
    if (counts[zone] !== undefined) counts[zone] += 1;
    else counts.other += 1;
  }

  const total = cards.length;
  const left = counts.z1 + counts.z2;
  const right = counts.z4 + counts.z5;
  const isolatedNodes = cards.filter((n) => !linked.has(n.id));
  // 长 <svg> 原理图是整体蓝图，按标签粒度排除，绝不拿正文字数误报超长。
  const overlong = cards.filter((n) => (
    n.type === "text"
    && !isBlueprintNode(n, metaOf(n.id))
    && !(zoneMap && zoneOf.get(n.id) === "z5")
    && String(n.text || "").length > 300
  ));

  const curHashes = {};
  for (const node of nodes) {
    curHashes[node.id] = hashText([
      node.type, node.x, node.y, node.width, node.height,
      node.text || "", node.file || "", node.label || "", node.url || "",
    ].join("|"));
  }
  const changedIds = prevHashesMap
    ? nodes.filter((n) => prevHashesMap[n.id] && prevHashesMap[n.id] !== curHashes[n.id]).map((n) => n.id)
    : [];

  const pct = (part) => (total > 0 ? Math.round((part / total) * 100) : 0);
  const maxChars = cards.reduce((m, n) => Math.max(m, String(n.text || "").length), 0);
  const totalChars = cards.reduce((sum, n) => sum + String(n.text || "").length, 0);
  const live = nodes.filter((n) => n.type === "group").map((n) => n.id);
  const alerts = [];

  // 左右两半都真被 zoneMap 声明过，才有可比性：半张映射不做偏斜判定。
  const zoneValues = zoneMap ? Object.values(zoneMap) : [];
  const mapsLeft = zoneValues.includes("z1") || zoneValues.includes("z2");
  const mapsRight = zoneValues.includes("z4") || zoneValues.includes("z5");
  const mapsOutput = zoneValues.includes("z4");

  if (hasZoneMap && mapsLeft && mapsRight && total > 0
    && right / total > 0.6 && left / total < 0.25) {
    alerts.push({
      code: "A1_右半偏科",
      title: "右半区堆料，左半区还空着",
      detail: `右半区 ${right} 张占 ${pct(right)}%，左半区 ${left} 张占 ${pct(left)}%。`,
      nodeIds: cards.filter((n) => ["z4", "z5"].includes(zoneOf.get(n.id))).map((n) => n.id),
    });
  }

  if (isolatedNodes.length >= 5) {
    alerts.push({
      code: "A2_孤立卡过多",
      title: "有卡片还没接进主线",
      detail: `${isolatedNodes.length} 张卡没有任何连线，先说清它和主线的因果关系。`,
      nodeIds: isolatedNodes.map((n) => n.id),
    });
  }

  if (overlong.length) {
    const worst = overlong.reduce((a, b) => (String(a.text).length >= String(b.text).length ? a : b));
    alerts.push({
      code: "A3_单卡超300字",
      title: "单卡塞太多，判断被埋住",
      detail: `「${titleOf(worst)}」已有 ${String(worst.text || "").length} 字，超过 300 字上限。`,
      nodeIds: overlong.map((n) => n.id),
    });
  }

  if (hasZoneMap && mapsLeft && mapsOutput && left >= 5 && counts.z4 === 0) {
    alerts.push({
      code: "A4_产出区空置",
      title: "左半区想了很多，产出位还是空的",
      detail: `左半区累计 ${left} 张，产出与行动一侧仍是 0 张。`,
      nodeIds: cards.filter((n) => ["z1", "z2"].includes(zoneOf.get(n.id))).map((n) => n.id),
    });
  }

  // —— 元数据版本 2 生效后补充的两条只读提醒，只在画布真有节点记录时才跑 ——
  if (nodesMeta && Object.keys(nodesMeta).length) {
    const frontierCards = cards.filter((n) => metaOf(n.id)?.frontierStatus === "frontier");
    if (frontierCards.length > 3) {
      alerts.push({
        code: "A5_前沿堆积",
        title: "待定的前沿卡堆住了",
        detail: `当前有 ${frontierCards.length} 张前沿卡同时待定，超过 3 张。先定最上面那张，下游才动得了。`,
        nodeIds: frontierCards.map((n) => n.id),
      });
    }

    const foldedCount = cards.filter((n) => metaOf(n.id)?.archiveTier === "half").length;
    const foldedRatio = total > 0 ? foldedCount / total : 0;
    if (total > 15 && foldedRatio < 0.3) {
      alerts.push({
        code: "A6_收拢过浅",
        title: "草稿卡都还摊在主视野",
        detail: `画布已有 ${total} 张卡，记成折叠收拢的只有 ${foldedCount} 张（占 ${Math.round(foldedRatio * 100)}%）。`,
        nodeIds: cards.filter((n) => metaOf(n.id)?.archiveTier !== "half").map((n) => n.id).slice(0, 12),
      });
    }
  }

  const snapshot = {
    generatedAt: new Date().toISOString(),
    total,
    counts,
    hasZoneMap,
    left,
    right,
    ratios: { left: pct(left), right: pct(right) },
    isolated: isolatedNodes.length,
    overlong: overlong.length,
    chars: { max: maxChars, total: totalChars },
    metrics: [
      ...(hasZoneMap ? [{ code: "A1", label: "左右配比", value: `左 ${pct(left)}% / 右 ${pct(right)}%` }] : []),
      { code: "A2", label: "孤立卡", value: `${isolatedNodes.length} 张` },
      { code: "A3", label: "最长单卡", value: `${maxChars} 字` },
      ...(hasZoneMap ? [{ code: "A4", label: "产出区", value: `${counts.z4} 张` }] : []),
    ],
    groupIds: live,
    alerts,
    changedIds,
    zoneOf: hasZoneMap ? Object.fromEntries(zoneOf) : {},
  };

  return { snapshot, curHashes, questions: buildQuestions(alerts, cards) };
}

/** 最多 3 条追问，每条都带画布原文摘要；措辞只陈述结构事实，不下教学口令。 */
function buildQuestions(alerts, cards) {
  const byId = new Map(cards.map((n) => [n.id, n]));
  const out = [];
  const push = (alert, text, nodeIds) => {
    const first = nodeIds.map((id) => byId.get(id)).find(Boolean);
    out.push({
      code: alert.code,
      title: alert.title,
      text,
      excerpt: first ? clip(first.text || first.label || first.file || "", 60) : "",
      nodeIds: nodeIds.slice(0, 12),
    });
  };

  for (const alert of alerts) {
    if (out.length >= 3) break;
    if (alert.code === "A1_右半偏科") {
      const sample = alert.nodeIds.map((id) => byId.get(id)).find((n) => n && n.type === "text");
      push(alert, `右半区已经 ${alert.nodeIds.length} 张，左半区还很空。原文「${clip(sample?.text || "", 40)}」——这轮真正要解决的问题，能一句话写成什么？`, alert.nodeIds);
    } else if (alert.code === "A2_孤立卡过多") {
      const sample = alert.nodeIds.map((id) => byId.get(id)).find((n) => n && n.type === "text");
      push(alert, `有 ${alert.nodeIds.length} 张卡没接线。原文「${clip(sample?.text || "", 40)}」——它是这轮要用的证据，还是早先试过的岔路？`, alert.nodeIds);
    } else if (alert.code === "A3_单卡超300字") {
      const longest = alert.nodeIds.map((id) => byId.get(id)).filter(Boolean)
        .sort((a, b) => String(b.text || "").length - String(a.text || "").length)[0];
      push(alert, `这张卡已经 ${String(longest?.text || "").length} 字，开头是「${clip(longest?.text || "", 40)}」。哪一句才是你这轮非留不可的判断？`, alert.nodeIds);
    } else if (alert.code === "A4_产出区空置") {
      const sample = alert.nodeIds.map((id) => byId.get(id)).find((n) => n && n.type === "text");
      push(alert, `左半区已经 ${alert.nodeIds.length} 张，产出与行动一侧还是 0 张。原文「${clip(sample?.text || "", 40)}」——这周的下一步动作，落到哪张卡、谁去做？`, alert.nodeIds);
    } else if (alert.code === "A5_前沿堆积") {
      const sample = alert.nodeIds.map((id) => byId.get(id)).find((n) => n && n.type === "text");
      push(alert, `当前有 ${alert.nodeIds.length} 张前沿卡同时待定。原文「${clip(sample?.text || "", 40)}」——先拍哪一张，下游才动得了？`, alert.nodeIds);
    } else if (alert.code === "A6_收拢过浅") {
      const sample = alert.nodeIds.map((id) => byId.get(id)).find((n) => n && n.type === "text");
      push(alert, `画布上的卡已经不少，大半还摊在主视野。原文「${clip(sample?.text || "", 40)}」——哪几张更像早先试过的岔路？`, alert.nodeIds);
    }
  }
  return out.slice(0, 3);
}

function stampOf(at) {
  const date = at instanceof Date ? at : new Date(at === undefined || at === null || at === "" ? Date.now() : at);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function oneLine(text, size = 120) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > size ? `${s.slice(0, size)}…` : s;
}

/**
 * 成长日志的单段追加记录：纯确定性拼装，不调任何模型。
 * 输入 { at, action, changedNodes, alerts, note }，输出以 "- " 开头的一行 Markdown（含换行符）。
 */
export function formatGrowthLogEntry(entry) {
  const src = entry && typeof entry === "object" ? entry : {};
  const action = oneLine(src.action || src.kind || "写盘", 40) || "写盘";
  const changed = Number(src.changedNodes);
  const changedText = Number.isFinite(changed) && changed > 0 ? `变更 ${Math.round(changed)} 个节点` : "无节点变更";
  const alerts = Array.isArray(src.alerts) ? src.alerts.filter(Boolean).map((a) => String(a)) : [];
  const alertText = alerts.length ? `告警：${alerts.join("、")}` : "无告警";
  const parts = [stampOf(src.at), action, changedText, alertText];
  const note = oneLine(src.note, 100);
  if (note) parts.push(note);
  return `- ${parts.join("｜")}\n`;
}
