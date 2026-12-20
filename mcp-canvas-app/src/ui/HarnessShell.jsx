import { useEffect, useState } from "react";
import {
  activeGateOf,
  hasUnclarifiedSkip,
  visibleStagesForMode,
} from "../core/harness-shell.js";

export const HARNESS_MODE_LABELS = { light: "轻量", standard: "标准", deep: "深度" };
const HARNESS_MODE_ORDER = ["light", "standard", "deep"];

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

/** 可关闭的当前关卡卡：标题 / 模式三档 / 回答框 / 确认过关 / 跳过此关 / ×。 */
export function GateCard({ ext, gate, closing, onModeChange, onConfirm, onSkip, onClose, onCloseEnd }) {
  const [answer, setAnswer] = useState("");
  const gateId = gate ? gate.id : "";
  useEffect(() => {
    setAnswer("");
  }, [gateId]);
  if (!ext) return null;
  const mode = HARNESS_MODE_ORDER.includes(ext.mode) ? ext.mode : "standard";
  const stageId = gate ? (gate.stageId || ext.currentStage) : ext.currentStage;
  const stage = (ext.stages || []).find((item) => item.id === stageId) || null;
  const stop = (event) => event.stopPropagation();
  return (
    <section
      className="harness-gate nodrag nopan"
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
      ) : (
        <p className="harness-gate-empty">当前阶段没有待确认的关卡。</p>
      )}
    </section>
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

function HarnessShellActive({ ext, onConfirmGate, onSkipGate, onModeChange }) {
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
  return (
    <div
      className="harness-shell nodrag nopan"
      data-gate-open={gateOpen ? "true" : undefined}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <StageRail ext={ext} />
      <SkipStamp ext={ext} />
      {gateOpen ? (
        <GateCard
          ext={ext}
          gate={gate}
          closing={closing}
          onModeChange={onModeChange}
          onConfirm={onConfirmGate}
          onSkip={onSkipGate}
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
    </div>
  );
}

/** 可选 Harness 壳入口：未加载扩展时直接 return null（零 DOM、零占位、零状态残留）。 */
export function HarnessShell(props) {
  if (!props || !props.ext) return null;
  return <HarnessShellActive {...props} />;
}