import { useEffect, useMemo, useState } from "react";
import {
  activeGateOf,
  evaluateMasteryLevel,
  hasUnclarifiedSkip,
  skippedStampsOf,
  validateActionGate,
  validateDecisionGate,
  validateEvidenceGate,
  visibleStagesForMode,
} from "../core/harness-shell.js";

export const HARNESS_MODE_LABELS = { light: "轻量", standard: "标准", deep: "深度" };
const HARNESS_MODE_ORDER = ["light", "standard", "deep"];
const RUBRIC_KINDS = ["evidence", "decision", "action", "review"];
const REVIEW_FIELDS = [
  { key: "problem", label: "问题", hint: "真正的卡点是什么？" },
  { key: "mechanism", label: "机理", hint: "为什么这样做有效？" },
  { key: "steps", label: "步骤", hint: "换一个人照着做，最少分哪几步？" },
  { key: "boundary", label: "边界", hint: "什么条件下会失效？什么情况下改主意？" },
];

function cloneData(value) {
  return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
}

function gateKindOf(ext, gate) {
  if (!gate) return "confirm";
  if (gate.kind) return gate.kind;
  const stage = (ext.stages || []).find((item) => item.id === gate.stageId) || null;
  return stage && stage.kind ? stage.kind : "confirm";
}

function evidenceDraftOf(ext) {
  const list = Array.isArray(ext.evidence) ? cloneData(ext.evidence) : [];
  return list.map((item, index) => ({
    id: item.id || `ev-${index + 1}`,
    kind: item.kind === "assumption" ? "assumption" : "fact",
    claim: item.claim || "",
    source: item.source || "",
    origin: item.origin === "ai-draft" ? "ai-draft" : "human",
    verified: item.verified === true,
  }));
}

function optionsDraftOf(ext) {
  const list = Array.isArray(ext.options) ? cloneData(ext.options) : [];
  return list.map((item, index) => ({
    id: item.id || `opt-${index + 1}`,
    title: item.title || "",
    cost: item.cost || "",
    risk: item.risk || "",
    counterexample: item.counterexample || "",
    changeMindWhen: item.changeMindWhen || "",
  }));
}

function actionDraftOf(ext) {
  const action = ext.nextAction || {};
  return {
    step: action.step || "",
    durationMinutes: action.durationMinutes === null || action.durationMinutes === undefined ? "" : String(action.durationMinutes),
    doneCriteria: action.doneCriteria || "",
    completed: action.completed === true,
    realResult: action.realResult || "",
  };
}

function reviewDraftOf(ext) {
  const card = ext.reviewCard || {};
  return {
    problem: card.problem || "",
    mechanism: card.mechanism || "",
    steps: card.steps || "",
    boundary: card.boundary || "",
    author: card.author === "human" || card.author === "ai-draft" ? card.author : "",
    confirmedByHuman: card.confirmedByHuman === true,
  };
}

function teachDraftOf(ext) {
  const teach = ext.teachBack || {};
  return {
    done: teach.done === true,
    summary: teach.summary || "",
    transferredTo: teach.transferredTo || "",
  };
}

/** 阶段轨道：按 visibleStagesForMode 动态渲染；填充条只改 transform: scaleX(...)。 */
export function StageRail({ ext }) {
  if (!ext) return null;
  const visible = visibleStagesForMode(ext);
  if (!visible.length) return null;
  const all = Array.isArray(ext.stages) ? ext.stages : [];
  const indexById = new Map(all.map((stage, index) => [stage.id, index]));
  const currentFull = indexById.has(ext.currentStage) ? indexById.get(ext.currentStage) : 0;
  let activeVisible = 0;
  for (let index = 0; index < visible.length; index += 1) {
    const full = indexById.has(visible[index].id) ? indexById.get(visible[index].id) : index;
    if (full <= currentFull) activeVisible = index;
  }
  const progress = visible.length > 1 ? activeVisible / (visible.length - 1) : 0;
  const skippedStages = new Set(
    (Array.isArray(ext.skipped) ? ext.skipped : []).map((item) => item && item.stageId),
  );
  return (
    <div className="harness-rail" role="navigation" aria-label="关卡阶段轨道">
      <div className="harness-rail-track" aria-hidden="true">
        <span className="harness-rail-fill" style={{ transform: `scaleX(${progress})` }} />
      </div>
      <ol className="harness-rail-stops">
        {visible.map((stage, index) => {
          const state = index < activeVisible ? "done" : (index === activeVisible ? "current" : "todo");
          return (
            <li
              key={stage.id}
              className="harness-rail-stop"
              data-state={state}
              data-skipped={skippedStages.has(stage.id) ? "true" : undefined}
            >
              <span className="harness-rail-dot" aria-hidden="true" />
              <span className="harness-rail-name">{stage.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 学会等级徽标：L1 看过 / L2 学懂 / L3 学会 / L4 内化；未过 L3 不显示「已学会」。 */
export function MasteryBadge({ ext }) {
  if (!ext) return null;
  const mastery = evaluateMasteryLevel(ext);
  return (
    <div className="harness-mastery" data-level={mastery.level} data-learned={mastery.learned ? "true" : "false"}>
      <span className="harness-level-badge">{mastery.label}</span>
      {mastery.learned ? <span className="harness-level-learned">已学会</span> : null}
      {mastery.missing.length ? (
        <span className="harness-level-missing">缺项：{mastery.missing.join("；")}</span>
      ) : null}
    </div>
  );
}

/** 跳过印章组：未澄清 / 未验证 / 未取舍 / 未行动 / 未复盘，全部由 skipped 痕迹驱动。 */
export function SkipStamps({ ext }) {
  if (!ext) return null;
  const stamps = skippedStampsOf(ext);
  if (!stamps.length) return null;
  return (
    <div className="harness-stamps" aria-label="跳过印章">
      {stamps.map((stamp) => (
        <span
          key={`${stamp.label}-${stamp.gateId || stamp.stageId || "x"}`}
          className="harness-skip-stamp"
          data-kind={stamp.kind || undefined}
          role="status"
          title={`显式跳过留下的痕迹：${stamp.label}`}
        >
          {stamp.label}
        </span>
      ))}
    </div>
  );
}

/** 橙色「未澄清」印章：只由显式跳过痕迹驱动，盖章 120ms scale(1.2 -> 1)。 */
export function SkipStamp({ ext }) {
  if (!ext || !hasUnclarifiedSkip(ext)) return null;
  return (
    <span
      className="harness-skip-stamp"
      role="status"
      title="有澄清关被显式跳过：当前内容尚未经过澄清确认"
    >
      未澄清
    </span>
  );
}

/** 四段可复用卡落成块：只在本人写齐四段（L2 及以上）后出现，180ms 淡入。 */
function ReviewCardDone({ card }) {
  if (!card) return null;
  return (
    <section className="harness-card-done" aria-label="四段可复用卡" data-author={card.author || ""}>
      <p className="harness-card-done-title">
        四段可复用卡 · {card.author === "human" ? "本人写" : "AI 草稿（待确认）"}
      </p>
      <dl className="harness-card-done-grid">
        {REVIEW_FIELDS.map((field) => (
          <div className="harness-card-done-row" key={field.key}>
            <dt>{field.label}</dt>
            <dd>{card[field.key]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function MissingList({ missing }) {
  if (!missing || !missing.length) return null;
  return (
    <ul className="harness-missing" role="status" aria-label="过关缺项">
      {missing.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/** 可关闭的当前关卡卡：只画当前这一关；V11 澄清/确认沿用回答框，V12 关卡在原位展开表单。 */
export function GateCard({ ext, gate, closing, onModeChange, onConfirm, onSkip, onClose, onCloseEnd, onPatch }) {
  const [answer, setAnswer] = useState("");
  const [evidenceDraft, setEvidenceDraft] = useState(() => (ext ? evidenceDraftOf(ext) : []));
  const [optionsDraft, setOptionsDraft] = useState(() => (ext ? optionsDraftOf(ext) : []));
  const [selectedOptionId, setSelectedOptionId] = useState(ext && ext.selectedOptionId ? ext.selectedOptionId : "");
  const [simpleDraft, setSimpleDraft] = useState(Boolean(ext && ext.simple));
  const [actionDraft, setActionDraft] = useState(() => (ext ? actionDraftOf(ext) : { step: "", durationMinutes: "", doneCriteria: "", completed: false, realResult: "" }));
  const [reviewDraft, setReviewDraft] = useState(() => (ext ? reviewDraftOf(ext) : { problem: "", mechanism: "", steps: "", boundary: "", author: "", confirmedByHuman: false }));
  const [teachDraft, setTeachDraft] = useState(() => (ext ? teachDraftOf(ext) : { done: false, summary: "", transferredTo: "" }));
  const [showMissing, setShowMissing] = useState(false);
  const gateId = gate ? gate.id : "";
  const stampKey = ext ? `${gateId}:${ext.updatedAt || ""}:${ext.mode || ""}` : gateId;

  useEffect(() => {
    setAnswer("");
    if (!ext) return;
    setEvidenceDraft(evidenceDraftOf(ext));
    setOptionsDraft(optionsDraftOf(ext));
    setSelectedOptionId(ext.selectedOptionId || "");
    setSimpleDraft(Boolean(ext.simple));
    setActionDraft(actionDraftOf(ext));
    setReviewDraft(reviewDraftOf(ext));
    setTeachDraft(teachDraftOf(ext));
    setShowMissing(false);
  }, [stampKey]);

  const mode = ext && HARNESS_MODE_ORDER.includes(ext.mode) ? ext.mode : "standard";
  const stageId = ext ? (gate ? (gate.stageId || ext.currentStage) : ext.currentStage) : "";
  const stage = ext ? (ext.stages || []).find((item) => item.id === stageId) || null : null;
  const stop = (event) => event.stopPropagation();
  const kind = ext && gate ? gateKindOf(ext, gate) : "confirm";
  const isRubricKind = RUBRIC_KINDS.includes(kind);
  const lightCompact = mode === "light" && (kind === "evidence" || kind === "decision" || kind === "review");

  const draftExt = useMemo(() => {
    if (!ext) return null;
    return {
      ...ext,
      evidence: evidenceDraft,
      options: optionsDraft,
      selectedOptionId: selectedOptionId.trim(),
      simple: simpleDraft,
      nextAction: actionDraft,
      reviewCard: reviewDraft,
      teachBack: teachDraft,
    };
  }, [ext, evidenceDraft, optionsDraft, selectedOptionId, simpleDraft, actionDraft, reviewDraft, teachDraft]);

  const evidenceCheck = useMemo(() => (draftExt ? validateEvidenceGate(draftExt) : { ok: false, missing: [] }), [draftExt]);
  const decisionCheck = useMemo(
    () => (draftExt ? validateDecisionGate(draftExt, { simple: simpleDraft }) : { ok: false, missing: [] }),
    [draftExt, simpleDraft],
  );
  const actionCheck = useMemo(() => (draftExt ? validateActionGate(draftExt) : { ok: false, missing: [] }), [draftExt]);
  const masteryDraft = useMemo(
    () => (draftExt ? evaluateMasteryLevel(draftExt) : { level: "L1", learned: false, missing: [] }),
    [draftExt],
  );

  if (!ext) return null;

  let rubricMissing = [];
  if (!lightCompact) {
    if (kind === "evidence") rubricMissing = evidenceCheck.missing;
    else if (kind === "decision") rubricMissing = decisionCheck.missing;
    else if (kind === "action") rubricMissing = actionCheck.missing;
    else if (kind === "review") {
      if (masteryDraft.level === "L1") {
        const cardGaps = masteryDraft.missing.filter((item) => /可复用卡|本人写|AI 草稿/.test(item));
        rubricMissing = mode === "deep" ? masteryDraft.missing : cardGaps;
      } else if (mode === "deep" && !masteryDraft.learned) {
        rubricMissing = ["深度档需教别人 / 迁移记录（达 L3 学会）", ...masteryDraft.missing];
      }
    }
  }

  function updateEvidence(index, patch) {
    setEvidenceDraft((list) => list.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  function updateOption(index, patch) {
    setOptionsDraft((list) => list.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  function updateReview(patch) {
    setReviewDraft((card) => ({ ...card, ...patch }));
  }

  function addEvidence() {
    setEvidenceDraft((list) => {
      const nextId = `ev-${Date.now().toString(36)}-${list.length + 1}`;
      return [...list, { id: nextId, kind: "fact", claim: "", source: "", origin: "human", verified: false }];
    });
  }

  function addOption() {
    setOptionsDraft((list) => {
      const nextId = `opt-${Date.now().toString(36)}-${list.length + 1}`;
      return [...list, { id: nextId, title: "", cost: "", risk: "", counterexample: "", changeMindWhen: "" }];
    });
  }

  function patchForGate() {
    if (kind === "evidence") return { evidence: evidenceDraft };
    if (kind === "decision") return { options: optionsDraft, selectedOptionId: selectedOptionId.trim(), simple: simpleDraft };
    if (kind === "action") return { nextAction: actionDraft };
    if (kind === "review") {
      const patch = { reviewCard: reviewDraft };
      if (mode === "deep") patch.teachBack = teachDraft;
      return patch;
    }
    return null;
  }

  function saveDraft() {
    const patch = patchForGate();
    if (patch && typeof onPatch === "function") {
      onPatch(patch, "已保存关卡记录");
    }
  }

  function submitRubric() {
    if (lightCompact) {
      if (typeof onConfirm === "function") onConfirm(gate.id, "", patchForGate());
      return;
    }
    let blocked = false;
    if (kind === "evidence" && !evidenceCheck.ok) blocked = true;
    if (kind === "decision" && !decisionCheck.ok) blocked = true;
    if (kind === "action" && !actionCheck.ok) blocked = true;
    if (kind === "review") {
      if (masteryDraft.level === "L1") blocked = true;
      if (mode === "deep" && !masteryDraft.learned) blocked = true;
    }
    if (blocked) {
      setShowMissing(true);
      return;
    }
    setShowMissing(false);
    if (typeof onConfirm === "function") onConfirm(gate.id, "", patchForGate());
  }

  return (
    <section
      className="harness-gate nodrag nopan"
      data-gate-kind={isRubricKind ? kind : undefined}
      data-closing={closing ? "true" : undefined}
      aria-label="当前关卡"
      onDoubleClick={stop}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        if (closing && typeof onCloseEnd === "function") onCloseEnd();
      }}
    >
      <header className="harness-gate-head">
        <span className="harness-gate-kicker">{stage ? stage.label : "当前阶段"}</span>
        <div className="harness-mode" role="group" aria-label="关卡模式">
          {HARNESS_MODE_ORDER.map((item) => (
            <button
              key={item}
              type="button"
              className="harness-mode-btn"
              data-mode={item}
              data-active={mode === item ? "true" : undefined}
              aria-pressed={mode === item}
              onClick={(event) => {
                event.stopPropagation();
                if (typeof onModeChange === "function") onModeChange(item);
              }}
            >
              {HARNESS_MODE_LABELS[item]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="harness-gate-close"
          title="关闭关卡卡（只收起，不清空扩展数据）"
          aria-label="关闭关卡卡"
          onClick={(event) => {
            event.stopPropagation();
            if (typeof onClose === "function") onClose();
          }}
        >
          ×
        </button>
      </header>
      {gate ? (
        <>
          <p className="harness-gate-title">{gate.label}</p>
          <p className="harness-gate-prompt">{gate.prompt || "先回答这一关的问题，确认后再继续往下走。"}</p>

          {lightCompact ? (
            <div className="harness-form" data-gate-kind={kind}>
              <p className="harness-form-hint">轻量档不强制这一关的完整记录：写一句就够，也可以显式跳过并留下印章。</p>
              <div className="harness-gate-acts">
                <button
                  type="button"
                  className="harness-gate-confirm"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onConfirm === "function") onConfirm(gate.id, "");
                  }}
                >
                  确认过关
                </button>
                <button
                  type="button"
                  className="harness-gate-skip"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onSkip === "function") onSkip(gate.id, "用户显式跳过");
                  }}
                >
                  跳过此关
                </button>
              </div>
            </div>
          ) : kind === "evidence" ? (
            <div className="harness-form" data-gate-kind="evidence">
              <p className="harness-form-hint">把事实和假设分开记：事实要写来源；AI 给的草稿必须本人核实后才算数。</p>
              {evidenceDraft.length ? (
                evidenceDraft.map((item, index) => (
                  <div className="harness-row" key={item.id}>
                    <div className="harness-row-head">
                      <select
                        className="harness-select"
                        aria-label="证据类型"
                        value={item.kind}
                        onChange={(event) => updateEvidence(index, { kind: event.target.value })}
                      >
                        <option value="fact">事实</option>
                        <option value="assumption">假设</option>
                      </select>
                      <select
                        className="harness-select"
                        aria-label="来源方"
                        value={item.origin}
                        onChange={(event) => updateEvidence(index, { origin: event.target.value })}
                      >
                        <option value="human">本人</option>
                        <option value="ai-draft">AI 草稿</option>
                      </select>
                      <button
                        type="button"
                        className="harness-row-remove"
                        onClick={() => setEvidenceDraft((list) => list.filter((_, i) => i !== index))}
                      >
                        删除
                      </button>
                    </div>
                    <input
                      className="harness-field"
                      value={item.claim}
                      placeholder="主张 / 结论（claim）"
                      aria-label="证据主张"
                      onChange={(event) => updateEvidence(index, { claim: event.target.value })}
                    />
                    <input
                      className="harness-field"
                      value={item.source}
                      placeholder={item.kind === "assumption" ? "来源（假设可留空）" : "来源 source：链接 / 文件 / 实验记录"}
                      aria-label="证据来源"
                      onChange={(event) => updateEvidence(index, { source: event.target.value })}
                    />
                    {item.origin === "ai-draft" ? (
                      <label className="harness-check">
                        <input
                          type="checkbox"
                          checked={item.verified === true}
                          onChange={(event) => updateEvidence(index, { verified: event.target.checked })}
                        />
                        我已人工核实这条 AI 草稿
                      </label>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="harness-empty">还没有记录证据，点下面「添加证据」。</p>
              )}
              <button type="button" className="harness-add" onClick={addEvidence}>添加证据</button>
              <MissingList missing={rubricMissing} />
              <div className="harness-gate-acts">
                <button
                  type="button"
                  className="harness-gate-confirm"
                  onClick={(event) => {
                    event.stopPropagation();
                    submitRubric();
                  }}
                >
                  确认过关
                </button>
                <button type="button" className="harness-save" onClick={(event) => { event.stopPropagation(); saveDraft(); }}>保存记录</button>
                <button
                  type="button"
                  className="harness-gate-skip"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onSkip === "function") onSkip(gate.id, "用户显式跳过");
                  }}
                >
                  跳过此关
                </button>
              </div>
              {showMissing && rubricMissing.length ? <MissingList missing={["还差上面几项，补齐才能过关（或显式跳过留下印章）。"]} /> : null}
            </div>
          ) : kind === "decision" ? (
            <div className="harness-form" data-gate-kind="decision">
              <p className="harness-form-hint">非简单问题至少写 2 个方案：代价、风险、反例和「什么情况下改主意」都写清；简单事实题可勾选下方放行。</p>
              {optionsDraft.map((option, index) => (
                <div className="harness-row" key={option.id}>
                  <div className="harness-row-head">
                    <label className="harness-radio">
                      <input
                        type="radio"
                        name="harness-selected-option"
                        checked={selectedOptionId === option.id}
                        onChange={() => setSelectedOptionId(option.id)}
                      />
                      选这个方案
                    </label>
                    <button
                      type="button"
                      className="harness-row-remove"
                      onClick={() => {
                        setOptionsDraft((list) => list.filter((_, i) => i !== index));
                        if (selectedOptionId === option.id) setSelectedOptionId("");
                      }}
                    >
                      删除
                    </button>
                  </div>
                  <input
                    className="harness-field"
                    value={option.title}
                    placeholder="方案标题（title）"
                    aria-label="方案标题"
                    onChange={(event) => updateOption(index, { title: event.target.value })}
                  />
                  <input
                    className="harness-field"
                    value={option.cost}
                    placeholder="代价 cost"
                    aria-label="方案代价"
                    onChange={(event) => updateOption(index, { cost: event.target.value })}
                  />
                  <input
                    className="harness-field"
                    value={option.risk}
                    placeholder="风险 risk"
                    aria-label="方案风险"
                    onChange={(event) => updateOption(index, { risk: event.target.value })}
                  />
                  <input
                    className="harness-field"
                    value={option.counterexample}
                    placeholder="反例 counterexample：什么真实例子会推翻它？"
                    aria-label="方案反例"
                    onChange={(event) => updateOption(index, { counterexample: event.target.value })}
                  />
                  <input
                    className="harness-field"
                    value={option.changeMindWhen}
                    placeholder="什么情况下改主意 changeMindWhen"
                    aria-label="什么情况下改主意"
                    onChange={(event) => updateOption(index, { changeMindWhen: event.target.value })}
                  />
                </div>
              ))}
              <button type="button" className="harness-add" onClick={addOption}>添加方案</button>
              <label className="harness-check">
                <input
                  type="checkbox"
                  checked={simpleDraft}
                  onChange={(event) => setSimpleDraft(event.target.checked)}
                />
                这是简单事实题：不强制凑 2 个方案或拆 SWOT
              </label>
              <MissingList missing={rubricMissing} />
              <div className="harness-gate-acts">
                <button type="button" className="harness-gate-confirm" onClick={(event) => { event.stopPropagation(); submitRubric(); }}>确认过关</button>
                <button type="button" className="harness-save" onClick={(event) => { event.stopPropagation(); saveDraft(); }}>保存记录</button>
                <button
                  type="button"
                  className="harness-gate-skip"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onSkip === "function") onSkip(gate.id, "用户显式跳过");
                  }}
                >
                  跳过此关
                </button>
              </div>
              {showMissing && rubricMissing.length ? <MissingList missing={["还差上面几项，补齐才能过关（或显式跳过留下印章）。"]} /> : null}
            </div>
          ) : kind === "action" ? (
            <div className="harness-form" data-gate-kind="action">
              <p className="harness-form-hint">下一步要能在 30 分钟内启动，并写清做到什么程度算完成；做完回来补真实结果。</p>
              <input
                className="harness-field"
                value={actionDraft.step}
                placeholder="下一步动作 step（例如：跑一次真实导入并截下报错）"
                aria-label="下一步动作"
                onChange={(event) => setActionDraft((draft) => ({ ...draft, step: event.target.value }))}
              />
              <label className="harness-inline-label">
                预计时长（分钟，≤ 30）
                <input
                  className="harness-field harness-field-short"
                  type="number"
                  min="1"
                  max="30"
                  value={actionDraft.durationMinutes}
                  placeholder="15"
                  aria-label="预计时长分钟"
                  onChange={(event) => setActionDraft((draft) => ({ ...draft, durationMinutes: event.target.value }))}
                />
              </label>
              <input
                className="harness-field"
                value={actionDraft.doneCriteria}
                placeholder="完成判据 doneCriteria：做到什么程度算完成？"
                aria-label="完成判据"
                onChange={(event) => setActionDraft((draft) => ({ ...draft, doneCriteria: event.target.value }))}
              />
              <label className="harness-check">
                <input
                  type="checkbox"
                  checked={actionDraft.completed === true}
                  onChange={(event) => setActionDraft((draft) => ({ ...draft, completed: event.target.checked }))}
                />
                这一步已经做完
              </label>
              <textarea
                className="harness-field harness-field-area nodrag nopan nowheel"
                rows={2}
                value={actionDraft.realResult}
                placeholder="真实结果 realResult：做完后实际发生了什么？"
                aria-label="真实结果"
                spellCheck={false}
                onChange={(event) => setActionDraft((draft) => ({ ...draft, realResult: event.target.value }))}
              />
              <MissingList missing={rubricMissing} />
              <div className="harness-gate-acts">
                <button type="button" className="harness-gate-confirm" onClick={(event) => { event.stopPropagation(); submitRubric(); }}>确认过关</button>
                <button type="button" className="harness-save" onClick={(event) => { event.stopPropagation(); saveDraft(); }}>保存记录</button>
                <button
                  type="button"
                  className="harness-gate-skip"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onSkip === "function") onSkip(gate.id, "用户显式跳过");
                  }}
                >
                  跳过此关
                </button>
              </div>
              {showMissing && rubricMissing.length ? <MissingList missing={["还差上面几项，补齐才能过关（或显式跳过留下印章）。"]} /> : null}
            </div>
          ) : kind === "review" ? (
            <div className="harness-form" data-gate-kind="review">
              <p className="harness-form-hint">四段可复用卡由你本人写齐才算 L2 学懂；AI 代写的总结只算草稿。写齐四段 + 真实结果 + 教别人 / 迁移才到 L3 学会。</p>
              {REVIEW_FIELDS.map((field) => (
                <label className="harness-review-field" key={field.key}>
                  <span>{field.label}</span>
                  <textarea
                    className="harness-field harness-field-area nodrag nopan nowheel"
                    rows={2}
                    value={reviewDraft[field.key]}
                    placeholder={`${field.label}：${field.hint}`}
                    aria-label={`${field.label}（${field.key}）`}
                    spellCheck={false}
                    onChange={(event) => updateReview({ [field.key]: event.target.value })}
                  />
                </label>
              ))}
              <label className="harness-check">
                <input
                  type="checkbox"
                  checked={reviewDraft.author === "human"}
                  onChange={(event) => updateReview(
                    event.target.checked
                      ? { author: "human", confirmedByHuman: true }
                      : { author: "ai-draft", confirmedByHuman: false },
                  )}
                />
                本人写：这四段是我自己写的，不是 AI 代写
              </label>
              {reviewDraft.author !== "human" ? (
                <p className="harness-ai-draft">
                  {reviewDraft.author === "ai-draft" ? "AI 草稿（待确认）：不算本人写齐，不算 L2 学懂。" : "还没勾选「本人写」：勾选后才算 L2 学懂。"}
                </p>
              ) : null}
              {mode === "deep" ? (
                <div className="harness-teach">
                  <p className="harness-form-hint">深度档：再记录一次教别人或迁移才到 L3 学会；写清迁移到哪个新场景可到 L4 内化。</p>
                  <label className="harness-check">
                    <input
                      type="checkbox"
                      checked={teachDraft.done === true}
                      onChange={(event) => setTeachDraft((draft) => ({ ...draft, done: event.target.checked }))}
                    />
                    已经教过别人 / 完整讲了一遍
                  </label>
                  <textarea
                    className="harness-field harness-field-area nodrag nopan nowheel"
                    rows={2}
                    value={teachDraft.summary}
                    placeholder="教给谁、怎么讲的（summary，非空才算 L3）"
                    aria-label="教别人说明"
                    spellCheck={false}
                    onChange={(event) => setTeachDraft((draft) => ({ ...draft, summary: event.target.value }))}
                  />
                  <input
                    className="harness-field"
                    value={teachDraft.transferredTo}
                    placeholder="迁移到哪个新场景（transferredTo，填了到 L4 内化）"
                    aria-label="迁移场景"
                    onChange={(event) => setTeachDraft((draft) => ({ ...draft, transferredTo: event.target.value }))}
                  />
                </div>
              ) : null}
              <MissingList missing={rubricMissing} />
              <div className="harness-gate-acts">
                <button type="button" className="harness-gate-confirm" onClick={(event) => { event.stopPropagation(); submitRubric(); }}>确认过关</button>
                <button type="button" className="harness-save" onClick={(event) => { event.stopPropagation(); saveDraft(); }}>保存记录</button>
                <button
                  type="button"
                  className="harness-gate-skip"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onSkip === "function") onSkip(gate.id, "用户显式跳过");
                  }}
                >
                  跳过此关
                </button>
              </div>
              {showMissing && rubricMissing.length ? <MissingList missing={["还差上面几项，补齐才能过关（或显式跳过留下印章）。"]} /> : null}
            </div>
          ) : (
            <>
              <textarea
                className="harness-gate-input nodrag nopan nowheel"
                rows={2}
                value={answer}
                spellCheck={false}
                placeholder="写下你的回答…"
                aria-label="关卡回答"
                onChange={(event) => setAnswer(event.target.value)}
                onDoubleClick={stop}
                onKeyDown={(event) => event.stopPropagation()}
              />
              <div className="harness-gate-acts">
                <button
                  type="button"
                  className="harness-gate-confirm"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onConfirm === "function") onConfirm(gate.id, answer.trim());
                  }}
                >
                  确认过关
                </button>
                <button
                  type="button"
                  className="harness-gate-skip"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (typeof onSkip === "function") onSkip(gate.id, answer.trim() || "用户显式跳过");
                  }}
                >
                  跳过此关
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        <p className="harness-gate-empty">当前阶段没有待确认的关卡。</p>
      )}
    </section>
  );
}

function HarnessShellActive({ ext, onConfirmGate, onSkipGate, onModeChange, onPatch }) {
  const [gateOpen, setGateOpen] = useState(true);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!closing) return undefined;
    // 动画收口兜底（减动效下 animationend 不一定触发）：只影响收起视觉态。
    const timer = setTimeout(() => {
      setClosing(false);
      setGateOpen(false);
    }, 160);
    return () => clearTimeout(timer);
  }, [closing]);
  const gate = activeGateOf(ext);
  const mastery = evaluateMasteryLevel(ext);
  const showDoneCard = Boolean(ext.reviewCard) && mastery.level !== "L1";
  return (
    <div
      className="harness-shell nodrag nopan"
      data-gate-open={gateOpen ? "true" : undefined}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <StageRail ext={ext} />
      <MasteryBadge ext={ext} />
      <SkipStamps ext={ext} />
      {gateOpen ? (
        <GateCard
          ext={ext}
          gate={gate}
          closing={closing}
          onModeChange={onModeChange}
          onConfirm={onConfirmGate}
          onSkip={onSkipGate}
          onPatch={onPatch}
          onClose={() => setClosing(true)}
          onCloseEnd={() => {
            setClosing(false);
            setGateOpen(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="harness-reopen"
          onClick={(event) => {
            event.stopPropagation();
            setClosing(false);
            setGateOpen(true);
          }}
        >
          展开关卡卡
        </button>
      )}
      {showDoneCard ? <ReviewCardDone card={ext.reviewCard} /> : null}
    </div>
  );
}

/** 可选 Harness 壳入口：未加载扩展时直接 return null（零 DOM、零占位、零状态残留）。 */
export function HarnessShell(props) {
  if (!props || !props.ext) return null;
  return <HarnessShellActive {...props} />;
}