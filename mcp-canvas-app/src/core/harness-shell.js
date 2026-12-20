/**
 * problem-harness 扩展协议的纯函数模块：零 React、零 DOM 依赖。
 * 阶段、关卡与跳过痕迹全部由 extensions["problem-harness"] 声明；核心不认识任何固定阶段列表。
 */

export const HARNESS_KEY = "problem-harness";
export const HARNESS_VERSION = 1;
export const HARNESS_MODES = ["light", "standard", "deep"];
export const HARNESS_STAGE_KINDS = ["clarify", "work", "review"];
export const HARNESS_GATE_KINDS = ["clarify", "confirm"];
export const HARNESS_GATE_STATUSES = ["open", "confirmed", "skipped"];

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

function normalizeSkipped(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const stageId = text(item.stageId);
    const gateId = text(item.gateId);
    if (!stageId && !gateId) continue;
    out.push({
      stageId,
      gateId,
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
    skipped: normalizeSkipped(raw.skipped),
    clarifyAnswers: normalizeClarifyAnswers(raw.clarifyAnswers),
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
  const at = nowIso(now);
  next.skipped.push({
    stageId,
    gateId: gate.id,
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