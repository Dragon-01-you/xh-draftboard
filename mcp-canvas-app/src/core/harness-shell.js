/**
 * problem-harness 扩展协议的纯函数模块：零 React、零 DOM 依赖。
 * 阶段、关卡与跳过痕迹全部由 extensions["problem-harness"] 声明；核心不认识任何固定阶段列表。
 */

export const HARNESS_KEY = "problem-harness";
export const HARNESS_VERSION = 1;
export const HARNESS_MODES = ["light", "standard", "deep"];
export const HARNESS_STAGE_KINDS = ["clarify", "work", "evidence", "decision", "action", "review"];
export const HARNESS_GATE_KINDS = ["clarify", "confirm", "evidence", "decision", "action", "review"];
export const HARNESS_GATE_STATUSES = ["open", "confirmed", "skipped"];
/** 跳过印章标签：V11 的「未澄清」+ V12 证据 / 方案 / 行动 / 复盘各关的可读橙色标签。 */
export const HARNESS_SKIP_LABELS = {
  clarify: "未澄清",
  confirm: "未确认",
  evidence: "未验证",
  decision: "未取舍",
  action: "未行动",
  review: "未复盘",
};
export const HARNESS_MASTERY_LABELS = { L1: "看过", L2: "学懂", L3: "学会", L4: "内化" };
export const HARNESS_REVIEW_SECTIONS = [
  { key: "problem", label: "问题" },
  { key: "mechanism", label: "机理" },
  { key: "steps", label: "步骤" },
  { key: "boundary", label: "边界" },
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeMode(raw) {
  return HARNESS_MODES.includes(raw) ? raw : "standard";
}

function normalizeStages(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const id = text(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const stage = { id, label: text(item.label) || id };
    if (HARNESS_STAGE_KINDS.includes(item.kind)) stage.kind = item.kind;
    if (item.light === true) stage.light = true;
    out.push(stage);
  }
  return out;
}

function normalizeGates(raw, stageIds, firstStageId) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const id = text(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const gate = {
      id,
      label: text(item.label) || id,
      status: HARNESS_GATE_STATUSES.includes(item.status) ? item.status : "open",
      required: item.required !== false,
    };
    const stageId = text(item.stageId);
    if (stageId) gate.stageId = stageIds.has(stageId) ? stageId : firstStageId;
    if (HARNESS_GATE_KINDS.includes(item.kind)) gate.kind = item.kind;
    const prompt = text(item.prompt);
    if (prompt) gate.prompt = prompt;
    out.push(gate);
  }
  return out;
}

function effectiveGateKind(gate, stage) {
  if (gate && HARNESS_GATE_KINDS.includes(gate.kind)) return gate.kind;
  if (stage && stage.kind === "clarify") return "clarify";
  if (stage && HARNESS_SKIP_LABELS[stage.kind]) return stage.kind;
  return "confirm";
}

function skipLabelForKind(kind) {
  return HARNESS_SKIP_LABELS[kind] || HARNESS_SKIP_LABELS.confirm;
}

function normalizeSkipped(raw, gates, stages) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const stageId = text(item.stageId);
    const gateId = text(item.gateId);
    if (!stageId && !gateId) continue;
    const gate = gateId ? gates.find((entry) => entry.id === gateId) || null : null;
    const stage = (stageId && stages.find((entry) => entry.id === stageId))
      || (gate && stages.find((entry) => entry.id === gate.stageId))
      || null;
    const kind = HARNESS_GATE_KINDS.includes(item.kind)
      ? item.kind
      : (gate ? effectiveGateKind(gate, stage) : (stage ? effectiveGateKind(null, stage) : "confirm"));
    out.push({
      stageId,
      gateId,
      kind,
      label: text(item.label) || skipLabelForKind(kind),
      reason: typeof item.reason === "string" ? item.reason.trim() : "",
      at: typeof item.at === "string" ? item.at : "",
    });
  }
  return out;
}

function normalizeClarifyAnswers(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = String(key || "").trim();
    if (!name || typeof value !== "string") continue;
    out[name] = value;
  }
  return out;
}

function normalizeEvidence(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const claim = text(item.claim);
    const source = text(item.source);
    const rawKind = text(item.kind);
    const rawId = text(item.id);
    if (!claim && !source && !rawKind && !rawId) continue;
    let id = rawId || `ev-${out.length + 1}`;
    while (seen.has(id)) id = `${id}-${out.length + 1}`;
    seen.add(id);
    const entry = {
      id,
      kind: rawKind === "fact" || rawKind === "assumption" ? rawKind : "",
      claim,
      origin: item.origin === "ai-draft" ? "ai-draft" : "human",
    };
    if (source) entry.source = source;
    if (typeof item.verified === "boolean") entry.verified = item.verified;
    out.push(entry);
  }
  return out;
}

function normalizeOptions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const title = text(item.title);
    const cost = text(item.cost);
    const risk = text(item.risk);
    const counterexample = text(item.counterexample);
    const changeMindWhen = text(item.changeMindWhen);
    const rawId = text(item.id);
    if (!title && !cost && !risk && !counterexample && !changeMindWhen && !rawId) continue;
    let id = rawId || `opt-${out.length + 1}`;
    while (seen.has(id)) id = `${id}-${out.length + 1}`;
    seen.add(id);
    const entry = { id, title, cost, risk };
    if (counterexample) entry.counterexample = counterexample;
    if (changeMindWhen) entry.changeMindWhen = changeMindWhen;
    out.push(entry);
  }
  return out;
}

function normalizeNextAction(raw) {
  if (!isPlainObject(raw)) return null;
  const step = text(raw.step);
  const doneCriteria = text(raw.doneCriteria);
  const realResult = text(raw.realResult);
  const rawDuration = raw.durationMinutes;
  let durationMinutes = null;
  if (typeof rawDuration === "number" && Number.isFinite(rawDuration)) durationMinutes = rawDuration;
  else if (typeof rawDuration === "string" && rawDuration.trim() !== "" && Number.isFinite(Number(rawDuration))) {
    durationMinutes = Number(rawDuration);
  }
  if (!step && durationMinutes === null && !doneCriteria && !realResult && raw.completed !== true) return null;
  const out = { step, durationMinutes, doneCriteria };
  if (raw.completed === true) out.completed = true;
  if (realResult) out.realResult = realResult;
  return out;
}

function normalizeReviewCard(raw) {
  if (!isPlainObject(raw)) return null;
  const author = raw.author === "human" || raw.author === "ai-draft" ? raw.author : "";
  const out = {
    problem: text(raw.problem),
    mechanism: text(raw.mechanism),
    steps: text(raw.steps),
    boundary: text(raw.boundary),
    author,
  };
  if (raw.confirmedByHuman === true) out.confirmedByHuman = true;
  const hasContent = out.problem || out.mechanism || out.steps || out.boundary || author || out.confirmedByHuman;
  return hasContent ? out : null;
}

function normalizeTeachBack(raw) {
  if (!isPlainObject(raw)) return null;
  const summary = text(raw.summary);
  const transferredTo = text(raw.transferredTo);
  const at = text(raw.at);
  const done = raw.done === true;
  if (!done && !summary && !transferredTo) return null;
  const out = { done };
  if (summary) out.summary = summary;
  if (transferredTo) out.transferredTo = transferredTo;
  if (at) out.at = at;
  return out;
}

function normalizeHarness(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== HARNESS_VERSION) return null;
  const stages = normalizeStages(raw.stages);
  if (!stages.length) return null;
  const stageIds = new Set(stages.map((stage) => stage.id));
  const firstStageId = stages[0].id;
  const gates = normalizeGates(raw.gates, stageIds, firstStageId);
  const rawCurrent = text(raw.currentStage);
  return {
    version: HARNESS_VERSION,
    mode: normalizeMode(raw.mode),
    stages,
    currentStage: stageIds.has(rawCurrent) ? rawCurrent : firstStageId,
    gates,
    skipped: normalizeSkipped(raw.skipped, gates, stages),
    clarifyAnswers: normalizeClarifyAnswers(raw.clarifyAnswers),
    evidence: normalizeEvidence(raw.evidence),
    options: normalizeOptions(raw.options),
    selectedOptionId: text(raw.selectedOptionId),
    simple: raw.simple === true,
    nextAction: normalizeNextAction(raw.nextAction),
    reviewCard: normalizeReviewCard(raw.reviewCard),
    teachBack: normalizeTeachBack(raw.teachBack),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

/** 从画布 meta 读 extensions["problem-harness"]；不存在、为空或非法一律返回 null（绝不注入假阶段）。 */
export function readHarnessExtension(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  let raw;
  if (Object.prototype.hasOwnProperty.call(meta, "extensions")) {
    const extensions = meta.extensions;
    if (!extensions || typeof extensions !== "object" || Array.isArray(extensions)) return null;
    raw = extensions[HARNESS_KEY];
  } else if (Object.prototype.hasOwnProperty.call(meta, HARNESS_KEY)) {
    raw = meta[HARNESS_KEY];
  } else if (meta.version === HARNESS_VERSION && Array.isArray(meta.stages)) {
    raw = meta;
  } else {
    return null;
  }
  return normalizeHarness(raw);
}

function gateStageId(ext, gate) {
  if (gate && gate.stageId && ext.stages.some((stage) => stage.id === gate.stageId)) return gate.stageId;
  return ext.stages[0].id;
}

function gateIsClarify(ext, gate) {
  if (!gate) return false;
  if (gate.kind === "clarify") return true;
  if (gate.kind === "confirm") return false;
  const stage = ext.stages.find((item) => item.id === gateStageId(ext, gate));
  return Boolean(stage && stage.kind === "clarify");
}

function stageIndexOf(ext, stageId) {
  return ext.stages.findIndex((stage) => stage.id === stageId);
}

function nowIso(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now.toISOString();
  if (typeof now === "string" && now.trim()) return now.trim();
  return new Date().toISOString();
}

/** 按 mode 取可见阶段：light 只留首阶段 + 澄清 + 末阶段（或显式 light 阶段），最多 3 个；其余按声明全量渲染。 */
export function visibleStagesForMode(ext, modeOverride) {
  const e = readHarnessExtension(ext);
  if (!e) return [];
  const mode = HARNESS_MODES.includes(modeOverride) ? modeOverride : e.mode;
  if (mode !== "light" || e.stages.length <= 3) return e.stages.map((stage) => ({ ...stage }));
  const picked = new Set([e.stages[0].id]);
  const clarify = e.stages.find((stage) => stage.kind === "clarify");
  if (clarify) picked.add(clarify.id);
  if (picked.size < 3) {
    const lightStage = e.stages.find((stage) => stage.light === true && !picked.has(stage.id));
    picked.add(lightStage ? lightStage.id : e.stages[e.stages.length - 1].id);
  }
  return e.stages.filter((stage) => picked.has(stage.id)).slice(0, 3).map((stage) => ({ ...stage }));
}

/** 中途升降档：改 mode 并保留 currentStage / gates / skipped / clarifyAnswers。 */
export function switchHarnessMode(ext, nextMode, now) {
  const e = readHarnessExtension(ext);
  if (!e) return null;
  if (!HARNESS_MODES.includes(nextMode)) return e;
  const next = cloneJson(e);
  next.mode = nextMode;
  next.updatedAt = nowIso(now);
  return next;
}

/** 当前阶段仍为 open 的关卡；没有返回 null。 */
export function activeGateOf(ext) {
  const e = readHarnessExtension(ext);
  if (!e) return null;
  const gate = e.gates.find((item) => item.status === "open" && gateStageId(e, item) === e.currentStage);
  return gate ? { ...gate } : null;
}

/** 是否存在被显式跳过的澄清关：skipped 数组或关卡 status === "skipped" 都算，用来盖「未澄清」印章。 */
export function hasUnclarifiedSkip(ext) {
  const e = readHarnessExtension(ext);
  if (!e) return false;
  if (e.gates.some((gate) => gate.status === "skipped" && gateIsClarify(e, gate))) return true;
  for (const entry of e.skipped) {
    const gate = entry.gateId ? e.gates.find((item) => item.id === entry.gateId) : null;
    if (gate) {
      if (gateIsClarify(e, gate)) return true;
      continue;
    }
    const stage = e.stages.find((item) => item.id === entry.stageId);
    if (stage && stage.kind === "clarify") return true;
  }
  return false;
}

/** 确认过关：标为 confirmed、记下回答；若当前阶段已无未关必填关则推进到下一阶段（不越界）。 */
export function confirmHarnessGate(ext, gateId, answerText, now) {
  const e = readHarnessExtension(ext);
  if (!e) return null;
  const id = text(gateId);
  const index = e.gates.findIndex((gate) => gate.id === id);
  if (index < 0) return e;
  const next = cloneJson(e);
  next.gates[index].status = "confirmed";
  const answer = typeof answerText === "string" ? answerText.trim() : "";
  if (answer) next.clarifyAnswers[id] = answer;
  const stageId = gateStageId(next, next.gates[index]);
  const currentIdx = stageIndexOf(next, next.currentStage);
  const stageIdx = stageIndexOf(next, stageId);
  if (stageIdx >= 0 && stageIdx === currentIdx) {
    const blocking = next.gates.some(
      (gate) => gateStageId(next, gate) === next.currentStage && gate.status === "open" && gate.required !== false,
    );
    if (!blocking && currentIdx < next.stages.length - 1) {
      next.currentStage = next.stages[currentIdx + 1].id;
    }
  }
  next.updatedAt = nowIso(now);
  return next;
}

/** 跳过此关：标为 skipped 并留痕到 skipped 数组，随后推进到下一阶段；绝不伪造成 confirmed。 */
export function skipHarnessGate(ext, gateId, reason, now) {
  const e = readHarnessExtension(ext);
  if (!e) return null;
  const id = text(gateId);
  const index = e.gates.findIndex((gate) => gate.id === id);
  if (index < 0) return e;
  const next = cloneJson(e);
  const gate = next.gates[index];
  gate.status = "skipped";
  const stageId = gateStageId(next, gate);
  const stage = next.stages.find((item) => item.id === stageId) || null;
  const kind = effectiveGateKind(gate, stage);
  const at = nowIso(now);
  next.skipped.push({
    stageId,
    gateId: gate.id,
    kind,
    label: skipLabelForKind(kind),
    reason: text(reason),
    at,
  });
  const currentIdx = stageIndexOf(next, next.currentStage);
  const baseIdx = stageIndexOf(next, stageId);
  if (baseIdx >= 0 && baseIdx >= currentIdx && baseIdx < next.stages.length - 1) {
    next.currentStage = next.stages[baseIdx + 1].id;
  }
  next.updatedAt = at;
  return normalizeHarness(next) || next;
}

/** 是否必须先澄清：加载了扩展，且存在既未确认也未跳过的澄清关。 */
export function shouldClarifyFirst(ext) {
  const e = readHarnessExtension(ext);
  if (!e) return false;
  return e.gates.some((gate) => gate.status === "open" && gateIsClarify(e, gate));
}

/**
 * 先澄清后方案的结构化回应：只复述用户问题 + 1–3 个澄清问题 + 确认 / 跳过提示。
 * 不需要澄清（或没有扩展）时返回 null，由调用方走正常答复。绝不包含方案答案。
 */
export function buildClarifyFirstResponse({ question, nodeTitle, nodeText, ext } = {}) {
  const e = readHarnessExtension(ext);
  if (!e || !shouldClarifyFirst(e)) return null;
  const q = text(question);
  const title = text(nodeTitle);
  const active = activeGateOf(e);
  const openClarify = e.gates.filter((gate) => gate.status === "open" && gateIsClarify(e, gate));
  const gate = active && gateIsClarify(e, active) ? active : openClarify[0];
  if (!gate) return null;
  const stageId = gateStageId(e, gate);
  const stage = e.stages.find((item) => item.id === stageId) || null;
  const restatement = title
    ? `关于「${title}」，你问的是：「${q || "（未填写问题）"}」。`
    : `你问的是：「${q || "（未填写问题）"}」。`;
  const prompt = text(gate.prompt);
  const questions = [];
  if (prompt) questions.push(prompt);
  const fallbacks = [
    `围绕「${title || "这个主题"}」，目前已经确定的事实或条件有哪些？`,
    "你期待的结果做到什么程度算过关，能拿什么来验证？",
    "有哪些边界或限制必须先说明（例如时间、范围、不能用的做法）？",
  ];
  for (const item of fallbacks) {
    if (questions.length >= 3) break;
    if (!questions.includes(item)) questions.push(item);
  }
  const list = questions.slice(0, 3);
  const hint = "请先回答上面的问题，再在关卡卡里点「确认过关」；也可以点「跳过此关」显式跳过（跳过会留下「未澄清」印章）。";
  const lines = [
    restatement,
    "",
    "先别急着要答案，我需要先确认：",
    ...list.map((item, index) => `${index + 1}. ${item}`),
    "",
    hint,
    "（当前关卡尚未澄清，本轮不直接给答案。）",
  ];
  return {
    kind: "clarify-first",
    clarifyFirst: true,
    gateId: gate.id,
    gateLabel: gate.label,
    stageId,
    stageLabel: stage ? stage.label : "",
    restatement,
    questions: list,
    hint,
    text: lines.join("\n"),
  };
}

// ---------------------------------------------------------------------------
// V12：完整关卡（证据 / 方案取舍 / 行动 / 复盘四段卡 / 教别人与迁移 / 学会等级）
// 全部只读 extensions["problem-harness"]；未加载扩展时一律返回空结果，核心零感知。
// ---------------------------------------------------------------------------

function clipLine(value, limit = 24) {
  const clean = text(value).replace(/\s+/g, " ");
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : clean;
}

/** 某个关卡被跳过时会盖什么印章（按 kind 映射到可读橙色标签）。 */
export function skipLabelForGate(ext, gate) {
  const e = readHarnessExtension(ext);
  if (!e || !gate) return "";
  const stage = e.stages.find((item) => item.id === gateStageId(e, gate)) || null;
  return skipLabelForKind(effectiveGateKind(gate, stage));
}

/** 所有跳过印章（去重前按关卡列全）：驱动界面橙色印章，也供 harness.md 导出一致使用。 */
export function skippedStampsOf(ext) {
  const e = readHarnessExtension(ext);
  if (!e) return [];
  const stamps = [];
  const push = (label, kind, gateId, stageId) => {
    if (!label) return;
    if (stamps.some((item) => item.label === label && item.gateId === gateId && item.stageId === stageId)) return;
    stamps.push({ label, kind, gateId, stageId });
  };
  for (const item of e.skipped) {
    push(item.label || skipLabelForKind(item.kind), item.kind, item.gateId, item.stageId);
  }
  for (const gate of e.gates) {
    if (gate.status !== "skipped") continue;
    const stageId = gateStageId(e, gate);
    const already = e.skipped.some((item) => item.gateId === gate.id);
    if (already) continue;
    const stage = e.stages.find((entry) => entry.id === stageId) || null;
    const kind = effectiveGateKind(gate, stage);
    push(skipLabelForKind(kind), kind, gate.id, stageId);
  }
  return stamps;
}

/** 把 V12 可选记录合并进扩展并过一遍规范化；不改原对象，统一刷新 updatedAt。 */
export function patchHarnessExtension(ext, patch, now) {
  const e = readHarnessExtension(ext);
  if (!e) return null;
  if (!isPlainObject(patch)) return cloneJson(e);
  const next = cloneJson(e);
  const keys = [
    "mode",
    "currentStage",
    "gates",
    "skipped",
    "clarifyAnswers",
    "evidence",
    "options",
    "selectedOptionId",
    "simple",
    "nextAction",
    "reviewCard",
    "teachBack",
  ];
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (key === "mode" && !HARNESS_MODES.includes(patch.mode)) continue;
    next[key] = patch[key] === null || patch[key] === undefined ? null : cloneJson(patch[key]);
  }
  next.updatedAt = nowIso(now);
  return normalizeHarness(next) || next;
}

/** 证据关：事实 / 假设必须分开标明；事实必须有来源；AI 草稿未核实一律算待确认。 */
export function validateEvidenceGate(ext) {
  const e = readHarnessExtension(ext);
  if (!e) {
    return { ok: false, gate: "evidence", label: HARNESS_SKIP_LABELS.evidence, missing: ["尚未加载 problem-harness 扩展"], factCount: 0, assumptionCount: 0 };
  }
  const items = e.evidence;
  const facts = items.filter((item) => item.kind === "fact");
  const assumptions = items.filter((item) => item.kind === "assumption");
  const missing = [];
  if (!items.length) missing.push("还没有记录任何证据：至少写 1 条带来源的事实");
  items.forEach((item, index) => {
    const name = item.claim ? `「${clipLine(item.claim, 18)}」` : `第 ${index + 1} 条`;
    if (!item.claim) missing.push(`证据 ${name}缺少具体主张（claim）`);
    if (item.kind !== "fact" && item.kind !== "assumption") {
      missing.push(`证据 ${name}没有标明是事实（fact）还是假设（assumption）`);
    }
    if (item.kind === "fact" && !item.source) missing.push(`事实 ${name}缺少来源（source）`);
    if (item.origin === "ai-draft" && item.verified !== true) {
      missing.push(`AI 草稿 ${name}尚未经本人核实：请标为待确认并人工核实后再过关`);
    }
  });
  if (items.length && !facts.length) missing.push("还缺标为事实（fact）的已核验证据：假设不能直接当结论");
  return {
    ok: missing.length === 0,
    gate: "evidence",
    label: HARNESS_SKIP_LABELS.evidence,
    missing,
    factCount: facts.length,
    assumptionCount: assumptions.length,
  };
}

/** 方案取舍关：非简单问题要 >= 2 个方案 + 代价 / 风险 / 反例 / 什么情况下改主意；简单事实题放行。 */
export function validateDecisionGate(ext, options) {
  const e = readHarnessExtension(ext);
  const opts = isPlainObject(options) ? options : {};
  if (!e) {
    return { ok: false, gate: "decision", label: HARNESS_SKIP_LABELS.decision, simple: opts.simple === true, missing: ["尚未加载 problem-harness 扩展"], optionCount: 0 };
  }
  const simple = opts.simple === true || (opts.simple !== false && e.simple === true);
  if (simple) {
    return { ok: true, gate: "decision", label: HARNESS_SKIP_LABELS.decision, simple: true, missing: [], optionCount: e.options.length };
  }
  const list = e.options;
  const missing = [];
  if (list.length < 2) missing.push(`非简单问题至少要记录 2 个方案（当前 ${list.length} 个）`);
  list.forEach((item, index) => {
    const name = item.title ? `「${clipLine(item.title, 18)}」` : `第 ${index + 1} 个`;
    if (!item.title) missing.push(`方案 ${name}缺少标题（title）`);
    if (!item.cost) missing.push(`方案 ${name}缺少代价（cost）`);
    if (!item.risk) missing.push(`方案 ${name}缺少风险（risk）`);
  });
  if (list.length && !list.some((item) => item.counterexample)) {
    missing.push("至少给一个方案写出反例（counterexample）");
  }
  if (list.length && !list.some((item) => item.changeMindWhen)) {
    missing.push("至少给一个方案写清「什么情况下改主意」（changeMindWhen）");
  }
  if (e.selectedOptionId && !list.some((item) => item.id === e.selectedOptionId)) {
    missing.push("选中的方案（selectedOptionId）不在已记录方案里");
  }
  return {
    ok: missing.length === 0,
    gate: "decision",
    label: HARNESS_SKIP_LABELS.decision,
    simple: false,
    missing,
    optionCount: list.length,
  };
}

/** 行动关：下一步必须在 30 分钟内能启动 + 有明确完成判据。 */
export function validateActionGate(ext) {
  const e = readHarnessExtension(ext);
  if (!e) {
    return { ok: false, gate: "action", label: HARNESS_SKIP_LABELS.action, missing: ["尚未加载 problem-harness 扩展"], durationMinutes: null };
  }
  const action = e.nextAction;
  if (!action) {
    return { ok: false, gate: "action", label: HARNESS_SKIP_LABELS.action, missing: ["还没有写下下一步动作（nextAction）"], durationMinutes: null };
  }
  const missing = [];
  if (!action.step) missing.push("下一步动作缺少具体步骤（step）");
  const duration = action.durationMinutes;
  if (duration === null || duration === undefined || !Number.isFinite(Number(duration))) {
    missing.push("下一步缺少预计时长（durationMinutes）");
  } else if (Number(duration) <= 0) {
    missing.push("下一步时长必须大于 0 分钟");
  } else if (Number(duration) > 30) {
    missing.push(`下一步必须能在 30 分钟内启动（当前 ${duration} 分钟）`);
  }
  if (!action.doneCriteria) missing.push("下一步缺少明确的完成判据（doneCriteria）");
  return {
    ok: missing.length === 0,
    gate: "action",
    label: HARNESS_SKIP_LABELS.action,
    missing,
    durationMinutes: duration,
  };
}

function masteryResult(level, missing) {
  return {
    level,
    label: `${level} ${HARNESS_MASTERY_LABELS[level]}`,
    name: HARNESS_MASTERY_LABELS[level],
    learned: level === "L3" || level === "L4",
    missing,
  };
}

/**
 * 学会等级纯函数（铁律）：
 * L1 看过：默认或仅有 AI 草稿；
 * L2 学懂：用户本人写齐四段卡（问题 / 机理 / 步骤 / 边界），AI 草稿绝不算 L2；
 * L3 学会：L2 + 真实结果（completed 或 realResult）+ 教别人/迁移（done 且有说明）；
 * L4 内化：L3 + 跨场景迁移记录（transferredTo）。
 * 未过 L3 时 learned 恒为 false。
 */
export function evaluateMasteryLevel(ext) {
  const e = readHarnessExtension(ext);
  if (!e) return masteryResult("L1", ["尚未加载 problem-harness 扩展，只有看过（L1）"]);
  const card = e.reviewCard;
  const sectionGaps = [];
  if (card) {
    for (const section of HARNESS_REVIEW_SECTIONS) {
      if (!text(card[section.key])) sectionGaps.push(`可复用卡缺少「${section.label}」`);
    }
  }
  let authorOk = false;
  let authorGap = "";
  if (card) {
    if (card.author === "human") authorOk = true;
    else if (card.author === "ai-draft") {
      authorGap = "可复用卡只是 AI 草稿，必须由你本人写齐（AI 草稿不算 L2）";
    } else if (card.confirmedByHuman === true) {
      authorOk = true;
    } else {
      authorGap = "可复用卡没有标「本人写」：勾选本人写确认后才算 L2";
    }
  }
  const l2 = Boolean(card) && sectionGaps.length === 0 && authorOk;
  const hasResult = Boolean(e.nextAction && (e.nextAction.completed === true || text(e.nextAction.realResult)));
  const teach = e.teachBack;
  const hasTeach = Boolean(teach && teach.done === true && text(teach.summary));
  const hasTransfer = Boolean(teach && teach.done === true && text(teach.transferredTo));
  const resultGap = "真实任务结果：nextAction.completed 或 realResult";
  const teachGap = "教别人 / 迁移记录：teachBack.done 且写清说明";
  const transferGap = "跨场景迁移记录：teachBack.transferredTo（补上可到 L4 内化）";
  if (!l2) {
    const missing = [];
    if (!card) missing.push("四段可复用卡还没写：问题 / 机理 / 步骤 / 边界");
    else {
      missing.push(...sectionGaps);
      if (authorGap) missing.push(authorGap);
    }
    missing.push(resultGap, teachGap);
    return masteryResult("L1", missing);
  }
  if (!hasResult || !hasTeach) {
    const missing = [];
    if (!hasResult) missing.push(resultGap);
    if (!hasTeach) missing.push(teachGap);
    return masteryResult("L2", missing);
  }
  if (!hasTransfer) return masteryResult("L3", [transferGap]);
  return masteryResult("L4", []);
}

/** 三档模式各自的必填范围：light 不强制完整 rubric；standard 全覆盖；deep 追加教别人 / 迁移。 */
export const HARNESS_MODE_RUBRICS = {
  light: {
    mode: "light",
    label: "轻量",
    sections: ["problem", "clarify", "action"],
    fullRubric: false,
    requiresEvidence: false,
    requiresDecision: false,
    requiresReviewCard: false,
    requiresTeachBack: false,
  },
  standard: {
    mode: "standard",
    label: "标准",
    sections: ["problem", "clarify", "evidence", "decision", "action", "review"],
    fullRubric: true,
    requiresEvidence: true,
    requiresDecision: true,
    requiresReviewCard: true,
    requiresTeachBack: false,
  },
  deep: {
    mode: "deep",
    label: "深度",
    sections: ["problem", "clarify", "evidence", "decision", "action", "review", "teachBack", "transfer"],
    fullRubric: true,
    requiresEvidence: true,
    requiresDecision: true,
    requiresReviewCard: true,
    requiresTeachBack: true,
  },
};

export function modeRubricOf(mode) {
  const key = HARNESS_MODES.includes(mode) ? mode : "standard";
  return { ...HARNESS_MODE_RUBRICS[key], sections: [...HARNESS_MODE_RUBRICS[key].sections] };
}

/** 按当前模式（或指定模式）检查整套关卡是否走完；light 只要求澄清 + 下一步，不强制完整 rubric。 */
export function validateModeChecklist(ext, modeOverride) {
  const e = readHarnessExtension(ext);
  if (!e) return { mode: null, label: "", ok: false, missing: ["尚未加载 problem-harness 扩展"], mastery: null };
  const mode = HARNESS_MODES.includes(modeOverride) ? modeOverride : e.mode;
  const rubric = modeRubricOf(mode);
  const missing = [];
  if (e.gates.some((gate) => gate.status === "open" && gateIsClarify(e, gate))) {
    missing.push("澄清关尚未确认或跳过");
  }
  const mastery = evaluateMasteryLevel(e);
  if (mode === "light") {
    const action = e.nextAction;
    if (!action || !action.step) missing.push("下一步动作缺少具体步骤（step）");
    if (!action || !action.doneCriteria) missing.push("下一步缺少明确的完成判据（doneCriteria）");
    return { mode, label: rubric.label, ok: missing.length === 0, missing, mastery, rubric };
  }
  const evidence = validateEvidenceGate(e);
  const decision = validateDecisionGate(e);
  const action = validateActionGate(e);
  missing.push(...evidence.missing, ...decision.missing, ...action.missing);
  if (mode === "standard") {
    if (mastery.level === "L1") missing.push("四段可复用卡未由本人写齐（未到 L2 学懂）");
  } else if (!mastery.learned) {
    missing.push("深度档需教别人 / 迁移记录（达 L3 学会）");
    missing.push(...mastery.missing);
  }
  return {
    mode,
    label: rubric.label,
    ok: missing.length === 0,
    missing,
    mastery,
    rubric,
    evidence,
    decision,
    action,
  };
}

const REVIEW_QUESTION_RE = /(总结|复盘|写卡|可复用|提炼|归纳|四段|讲给|教我)/;
const REVIEW_PROBES = {
  problem: "这个问题真正的卡点是什么？换一个人遇到同样场景，你能一句话说清吗？",
  mechanism: "为什么这个做法管用？因果链每一步是什么，有什么反例能推翻它？",
  steps: "换一个人照着做，最少分哪几步？每一步拿什么判据验收？",
  boundary: "这套做法在什么条件下会失效？什么情况下必须改主意？",
};
const REVIEW_CHALLENGES = [
  "不看资料，你能把「问题 → 机理 → 步骤 → 边界」讲给一个外行听吗？",
  "真实结果里哪一条能证明它真的管用，而不只是你觉得管用？",
  "换一个场景，哪一段可以直接搬走，哪一段必须重写？",
];

function isReviewStage(ext) {
  const stage = ext.stages.find((item) => item.id === ext.currentStage);
  return Boolean(stage && stage.kind === "review");
}

/**
 * 复盘挑刺：处于复盘阶段或提问涉及总结 / 写卡时，只指出四段缺项 + 追问挑刺，
 * 明确不替用户代写可复用卡正文；AI 总结只能算草稿。未加载扩展时返回 null。
 */
export function buildReviewCritiqueResponse({ question, reviewCard, ext } = {}) {
  const e = readHarnessExtension(ext);
  if (!e) return null;
  const q = text(question);
  if (!isReviewStage(e) && !REVIEW_QUESTION_RE.test(q)) return null;
  const card = reviewCard !== undefined && reviewCard !== null ? normalizeReviewCard(reviewCard) : e.reviewCard;
  const filledSections = [];
  const missingSections = [];
  for (const section of HARNESS_REVIEW_SECTIONS) {
    if (card && text(card[section.key])) filledSections.push(section.label);
    else missingSections.push(section.label);
  }
  const isAiDraft = Boolean(card && card.author === "ai-draft");
  const questions = [];
  for (const section of HARNESS_REVIEW_SECTIONS) {
    if (questions.length >= 3) break;
    if (missingSections.includes(section.label)) questions.push(REVIEW_PROBES[section.key]);
  }
  for (const item of REVIEW_CHALLENGES) {
    if (questions.length >= 3) break;
    if (!questions.includes(item)) questions.push(item);
  }
  const list = questions.slice(0, 3);
  const restatement = `你问的是：「${q || "（未填写问题）"}」。`;
  const lines = [
    restatement,
    "",
    "这一关只看你自己的四段可复用卡。我只指出缺项和挑刺追问，不替你写可复用卡正文（代写的总结只能算 AI 草稿）。",
    "",
  ];
  if (missingSections.length) {
    lines.push(`四段卡现状：已写「${filledSections.join("、") || "无"}」；缺「${missingSections.join("、")}」。`);
  } else {
    lines.push("四段卡状态：问题 / 机理 / 步骤 / 边界 四段都已填写。");
  }
  if (isAiDraft) lines.push("注意：当前卡片只是 AI 草稿，不算本人写齐，不算 L2 学懂。");
  lines.push("");
  lines.push("先回答这几个追问：");
  lines.push(...list.map((item, index) => `${index + 1}. ${item}`));
  lines.push("");
  const mastery = evaluateMasteryLevel({ ...e, reviewCard: card || e.reviewCard });
  lines.push("提示：四段卡由你本人写齐只到 L2 学懂；再有真实结果 + 教别人 / 迁移才到 L3 学会，有跨场景迁移才到 L4 内化。");
  lines.push(`当前等级：${mastery.label}${mastery.learned ? "" : "（未到 L3，不显示已学会）"}。`);
  return {
    kind: "review-critique",
    critique: true,
    refusesDraft: true,
    stageId: e.currentStage,
    restatement,
    filledSections,
    missingSections,
    questions: list,
    hint: "只指出四段缺项与挑刺追问，不代写可复用卡正文；卡正文要由你本人写进关卡卡并勾选「本人写」。",
    mastery: {
      level: mastery.level,
      label: mastery.label,
      learned: mastery.learned,
      missing: mastery.missing,
    },
    text: lines.join("\n"),
  };
}