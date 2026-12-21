import { memo, useEffect, useRef, useState } from "react";
import { Handle, NodeResizer, NodeToolbar, Position } from "@xyflow/react";
import {
  CARD_TINTS,
  SIDES,
  bodyLinesOf,
  cardFlagOf,
  firstSummaryLineOf,
  isLongFormText,
  tintKeyOf,
  titleOf,
} from "./canvas-model.js";
import { useCanvasApi } from "./api.js";
import { MarkdownView } from "./MarkdownView.jsx";
import { ProposalOverlay } from "./ProposalOverlay.jsx";
import { HarnessShell } from "./HarnessShell.jsx";
import { hasUnclarifiedSkip } from "../core/harness-shell.js";
import {
  clampInlineEditorHeight,
  guardInlineEdit,
  inlineDraftOf,
  planInlineCommit,
  planInlineEntry,
} from "../core/inline-note.js";

const POS = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

/** 原地编辑面随内容舒展：高度夹在上下界之间，超出上限交给内部滚动。 */
function autoSizeInlineEditor(field) {
  if (!field) return;
  field.style.height = "auto";
  field.style.height = `${clampInlineEditorHeight(field.scrollHeight)}px`;
}

function LockIcon({ locked }) {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
      <rect x="3.4" y="7" width="9.2" height="6.2" rx="1.1" />
      {locked ? <path d="M5.8 7V5.2a2.2 2.2 0 0 1 4.4 0V7" /> : <path d="M5.8 7V5.2a2.2 2.2 0 0 1 4.2-0.9" />}
    </svg>
  );
}

/**
 * 克制色点小条：无色 + 5 档低饱和纸色，点一下写官方 color 字段。
 * 单卡浮条与多选批量条共用同一条，行为一致。
 */
export function ColorDots({ current, onPick }) {
  return (
    <span className="color-strip nodrag nopan" role="group" aria-label="卡面颜色">
      {CARD_TINTS.map((tint) => (
        <button
          key={tint.key}
          type="button"
          className="color-dot"
          data-tint={tint.key}
          data-on={tint.key === current ? "true" : undefined}
          title={tint.label}
          aria-label={tint.label}
          onClick={(event) => {
            event.stopPropagation();
            onPick(tint.value);
          }}
        />
      ))}
    </span>
  );
}

export const CardNode = memo(function CardNode({ id, data, selected }) {
  const api = useCanvasApi();
  // 标题与正文分开写：标题走单行输入，正文走整段输入，两者互不覆盖。
  const [editor, setEditor] = useState("");
  const [titleDraft, setTitleDraft] = useState("");
  const [bodyDraft, setBodyDraft] = useState("");
  // 退出原地编辑后给 Markdown 视图补一段收缩动效（var(--dur-close)），动画结束即摘掉标记。
  const [bodyExited, setBodyExited] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const composing = useRef(false);
  const autoFocused = useRef(false);
  // 原地编辑会话：用 ref 做同步守卫，失焦与点外面几乎同时到达也只提交一次。
  const bodyOpenRef = useRef(false);
  const bodyDraftRef = useRef("");
  const finishBodyRef = useRef(null);
  const cardRef = useRef(null);
  const titleRef = useRef(null);
  const areaRef = useRef(null);

  // 空白双击新建的卡：挂载后立刻聚焦标题输入框，可直接中文打字，视野不动。
  useEffect(() => {
    if (autoFocused.current || data.autoFocus !== "title") return;
    autoFocused.current = true;
    setTitleDraft("");
    setEditor("title");
  }, [data.autoFocus]);

  const ownTitle = String(data.title || "").replace(/\s+/g, " ").trim();
  const rawText = String(data.text || "");
  // 无框视觉形态单独记在 display：角色收敛到 5 个后，frameless-title 等样式仍靠它保留。
  const display = String(data.display || "");
  const longForm = isLongFormText(rawText);
  // 退出编辑后按 Markdown 渲染的正文：有独立标题就是全文，老卡跳过被当作标题的首行。
  const bodyText = inlineDraftOf(rawText, Boolean(ownTitle));

  useEffect(() => {
    if (!editor) return;
    const field = editor === "title" ? titleRef.current : areaRef.current;
    if (!field) return;
    field.focus();
    // 光标落在正文末尾：长文进入后直接接着写，光标不丢在组件外。
    field.setSelectionRange(field.value.length, field.value.length);
    if (editor === "body") autoSizeInlineEditor(field);
  }, [editor]);

  // 选中一撤，色点小条跟着收起：浮条只服务当前这张卡。
  useEffect(() => {
    if (!selected) setColorOpen(false);
  }, [selected]);

  // 点旁边（画布空白或其他卡）：捕获阶段先收原地编辑并保存，失焦同路只提交一次。
  useEffect(() => {
    if (editor !== "body") return undefined;
    const onPointerDown = (event) => {
      const root = cardRef.current;
      if (root && event.target && typeof root.contains === "function" && root.contains(event.target)) return;
      if (typeof finishBodyRef.current === "function") finishBodyRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [editor]);

  const startTitleEdit = () => {
    const verdict = guardInlineEdit(data.locked);
    if (!verdict.allowed) {
      api.notify(verdict.notice);
      return;
    }
    setTitleDraft(ownTitle || titleOf(data.text, 0));
    setEditor("title");
  };

  const startBodyEdit = () => {
    if (data.locked) {
      api.notify("这张卡已锁定：选中后在卡外上方浮条或右键解锁，再改字");
      return;
    }
    const draft = inlineDraftOf(rawText, Boolean(ownTitle));
    bodyDraftRef.current = draft;
    setBodyDraft(draft);
    bodyOpenRef.current = true;
    composing.current = false;
    setBodyExited(false);
    setEditor("body");
  };

  const startEdit = () => {
    // 锁卡先拦截；空白卡写标题；蓝图卡仍走右侧读写栏；文本 / 长文卡原地进入单一编辑面。
    const verdict = planInlineEntry({
      text: rawText,
      title: ownTitle,
      display,
      locked: data.locked,
    });
    if (verdict.route === "blocked") {
      api.notify(verdict.notice);
      return;
    }
    if (verdict.route === "title") {
      startTitleEdit();
      return;
    }
    if (verdict.route === "sheet") {
      api.openSheet(id);
      return;
    }
    startBodyEdit();
  };

  const commitTitle = () => {
    if (editor !== "title") return;
    setEditor("");
    const next = titleDraft.replace(/\s+/g, " ").trim();
    if (next === ownTitle) return;
    // 老卡标题本来就取正文首行：值没动就不必落盘，也不必动正文。
    if (!ownTitle && next === titleOf(data.text, 0)) return;
    api.updateTitle(id, next);
  };

  /** 三条收起路径共用：Esc / 失焦 / 点旁边都先算好提交决策，再退出单一编辑面。 */
  const finishBodyEdit = () => {
    if (!bodyOpenRef.current) return;
    bodyOpenRef.current = false;
    composing.current = false;
    const plan = planInlineCommit({
      originalText: rawText,
      draft: bodyDraftRef.current,
      hasOwnTitle: Boolean(ownTitle),
    });
    if (plan.action === "save") {
      // updateText 内部在改动前压入一步快照：一次完整编辑 = 一步撤销；
      // 没改字（unchanged）与空文本回退（empty）都不压多余历史帧。
      api.updateText(id, plan.text);
    } else if (plan.action === "empty") {
      api.notify(plan.notice);
    }
    setEditor("");
    setBodyExited(true);
  };
  finishBodyRef.current = finishBodyEdit;

  // 选中态标题：单击 / 双击直接进入标题编辑，无需先按 Esc 退出选中（Issue #36）。
  const onTitleClick = (event) => {
    // Shift / Ctrl / ⌘ 点选放行给画布做累加或减法多选，绝不拦成标题编辑（引用旧 #11）。
    if (event.shiftKey || event.ctrlKey || event.metaKey) return;
    // 未选中的卡：单击仍归画布选中与拖动；选中后才单击直接进入标题编辑。
    if (!selected) return;
    event.stopPropagation();
    // 正文原地编辑中点标题：先提交正文，再切到标题编辑，一次点击接上。
    if (editor === "body") finishBodyEdit();
    startTitleEdit();
  };

  // F2 由 App 递增 titleEditNonce 触发：和单击 / 双击共用同一条标题编辑入口。
  useEffect(() => {
    if (!data.titleEditNonce) return;
    if (bodyOpenRef.current) finishBodyEdit();
    startTitleEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.titleEditNonce]);

  const onBodyChange = (event) => {
    const value = event.target.value;
    bodyDraftRef.current = value;
    setBodyDraft(value);
    autoSizeInlineEditor(event.target);
  };

  const onBodyCompositionStart = () => {
    composing.current = true;
  };

  const onBodyCompositionEnd = (event) => {
    // 组词落定后以输入框的真实值为准，并把高度跟着内容重新量一次。
    composing.current = false;
    const value = event.target.value;
    bodyDraftRef.current = value;
    setBodyDraft(value);
    autoSizeInlineEditor(event.target);
  };

  const onBodyBlur = (event) => {
    if (event && event.target && typeof event.target.value === "string") {
      bodyDraftRef.current = event.target.value;
    }
    finishBodyEdit();
  };

  const onBodyKeyDown = (event) => {
    const native = event.nativeEvent || {};
    const composingNow = composing.current || native.isComposing === true;
    if (event.key === "Escape") {
      // 中文输入法组词中按 Esc 只收候选，绝不误触发保存 / 收起。
      if (composingNow) return;
      event.preventDefault();
      // 阻止冒泡：Esc 只退这一层原地编辑，绝不误清当前卡片的选中态。
      event.stopPropagation();
      if (typeof native.stopImmediatePropagation === "function") native.stopImmediatePropagation();
      finishBodyEdit();
      return;
    }
    if (event.key === "Enter") {
      // 组词期间回车只是选词，不提前提交，也不打乱换行。
      if (composingNow) return;
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
        finishBodyEdit();
      }
    }
  };

  const cancelTitle = () => {
    // 合成中被 Esc 打断时，合成标记可能收不到 end：一并复位，免得之后回车一直不提交。
    composing.current = false;
    setEditor("");
  };

  const onTitleKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelTitle();
      return;
    }
    if (event.key === "Enter") {
      // 中文输入法合成中按回车只是选词，绝不提前提交。
      if (composing.current || event.nativeEvent.isComposing) return;
      event.preventDefault();
      commitTitle();
    }
  };

  const role = data.role || "claim";
  // 可选 Harness 壳只服务问题卡：普通卡与未加载扩展的问题卡都拿不到 ext，渲染面零变化。
  const harnessExt = role === "problem" ? (data.harnessExt || null) : null;
  const harnessSkip = Boolean(harnessExt && hasUnclarifiedSkip(harnessExt));
  // 近景读整行标题，远景读 26 字兜底标题：两档都绝不落成空白方块。
  const title = ownTitle || titleOf(data.text, 0) || "空白卡";
  const farTitle = ownTitle || titleOf(data.text) || "空白卡";
  const summary = firstSummaryLineOf(data.text, !ownTitle);
  const body = bodyLinesOf(data.text, !ownTitle);
  const frontier = data.frontierStatus === "frontier";
  const blocked = data.frontierStatus === "blocked";
  const flag = cardFlagOf(role, data.frontierStatus);
  const depTitles = Array.isArray(data.dependsOnTitles) ? data.dependsOnTitles : [];
  const depCount = Array.isArray(data.dependsOn) ? data.dependsOn.length : 0;
  const tint = tintKeyOf(data.color);
  const charCount = Array.from(String(data.text || "").replace(/\s+/g, "")).length;

  return (
    <div className="card-shell">
      {/* 四角四边微手柄：只有单卡选中、非编辑、未锁定时才露出来，静息画面一根线都不多。 */}
      <NodeResizer
        isVisible={Boolean(selected && !editor && data.singleSelected && !data.locked)}
        minWidth={240}
        minHeight={120}
        maxWidth={760}
        maxHeight={960}
        lineClassName="card-resize-line"
        handleClassName="card-resize-handle"
        onResizeEnd={(_, params) => api.resizeNode(id, params)}
      />
      <div
        ref={cardRef}
        className={`card-node is-${role}${display ? ` is-${display}` : ""}`}
        data-frontier={data.frontierStatus || undefined}
        data-stale={data.stale ? "true" : undefined}
        data-muted={data.muted ? "true" : undefined}
        data-height-locked={data.heightLocked ? "true" : undefined}
        data-tint={tint === "none" ? undefined : tint}
        data-inline-editing={editor === "body" ? "true" : undefined}
        data-inline-long={longForm ? "true" : undefined}
        data-harness={harnessExt ? "true" : undefined}
        data-harness-skip={harnessSkip ? "true" : undefined}
        onDoubleClick={(event) => {
          event.stopPropagation();
          startEdit();
        }}
      >
        {SIDES.map((side) => (
          <Handle key={`s-${side}`} id={`s-${side}`} type="source" position={POS[side]} isConnectable />
        ))}
        {SIDES.map((side) => (
          <Handle key={`t-${side}`} id={`t-${side}`} type="target" position={POS[side]} isConnectable />
        ))}

        <div className="card-head">
          {editor === "title" ? (
            <input
              ref={titleRef}
              className="card-title-input nodrag nopan"
              value={titleDraft}
              maxLength={80}
              spellCheck={false}
              placeholder="写个标题"
              aria-label="卡片标题"
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={onTitleKeyDown}
              onDoubleClick={(event) => event.stopPropagation()}
            />
          ) : (
            <div
              className="card-title"
              title={selected ? "单击或双击改标题" : "双击改标题"}
              onClick={onTitleClick}
              onDoubleClick={(event) => {
                event.stopPropagation();
                // 修饰键双击同样让位给多选，不进入标题编辑。
                if (event.shiftKey || event.ctrlKey || event.metaKey) return;
                startTitleEdit();
              }}
            >
              {title}
            </div>
          )}
          <div className="card-title-far">{farTitle}</div>
          <span className="card-dot" data-role={role} aria-hidden="true" />
          {role === "problem" ? (
            <span
              className="card-problem-badge"
              title="问题卡（problem）是画布起点：受保护，不可误进普通文件夹"
            >
              问题卡
            </span>
          ) : null}
          {flag ? <span className="card-flag quiet">{flag}</span> : null}
          {data.locked ? (
            <span className="card-lock-mark" title="已锁定：AI 物理改不了这张卡" aria-hidden="true">
              <LockIcon locked />
            </span>
          ) : null}
        </div>

        {role === "problem" ? (
          <p className="card-problem-note" title="问题卡（problem）是画布起点：受保护，不可误进普通文件夹">
            起点保护 · 不可误进普通文件夹
          </p>
        ) : null}

        {summary ? <p className="card-summary">{summary}</p> : null}

        {blocked ? (
          <p className="card-dep">
            {depTitles.length
              ? `等这几张先拍板：${depTitles.map((title) => `「${title}」`).join("、")}`
              : `等 ${depCount || 1} 张前置卡先拍板`}
          </p>
        ) : null}

        {editor === "body" ? (
          <textarea
            ref={areaRef}
            className="card-editor card-editor-inline nodrag nopan nowheel"
            data-inline-editor="true"
            aria-label="卡片正文（原地单一编辑面）"
            value={bodyDraft}
            spellCheck={false}
            placeholder="写点什么。"
            onChange={onBodyChange}
            onCompositionStart={onBodyCompositionStart}
            onCompositionEnd={onBodyCompositionEnd}
            onBlur={onBodyBlur}
            onKeyDown={onBodyKeyDown}
            onDoubleClick={(event) => event.stopPropagation()}
          />
        ) : (
          <div
            className="card-body"
            data-inline-exit={bodyExited ? "true" : undefined}
            onAnimationEnd={() => setBodyExited(false)}
          >
            {body.length ? <MarkdownView text={bodyText} /> : <p style={{ opacity: 0.6 }}>双击写点什么。</p>}
          </div>
        )}

        {role === "problem" && harnessExt ? (
          <HarnessShell
            ext={harnessExt}
            onConfirmGate={(gateId, answerText, patch) => api.harnessConfirmGate?.(gateId, answerText, patch)}
            onSkipGate={(gateId, reason, patch) => api.harnessSkipGate?.(gateId, reason, patch)}
            onModeChange={(nextMode) => api.harnessSetMode?.(nextMode)}
            onPatch={(patch, note) => api.harnessPatch?.(patch, note)}
          />
        ) : null}

        {/* 卡面只留纯被动状态提示，不放小按钮：确认 / 拍板 / 否决统一走选中后的卡外浮条。 */}
        {data.stale ? (
          <span className="card-stale-note nodrag" title="上游这张卡改过：选中后在卡外浮条点「确认上游」">
            上游有新改动
          </span>
        ) : null}

        {frontier ? (
          <div className="frontier-bar nodrag">
            <div className="frontier-line">
              <span className="frontier-state">待拍板</span>
              {data.cost ? <span className="frontier-cost">代价：{data.cost}</span> : null}
            </div>
            <span className="frontier-tip">选中后在卡外浮条拍板 / 否决</span>
          </div>
        ) : null}

        <span className="card-tag" aria-hidden="true">{charCount} 字</span>
      </div>

      <ProposalOverlay proposal={data.proposal} text={data.text} />

      <NodeToolbar
        isVisible={Boolean(selected && !editor && data.singleSelected)}
        position={Position.Top}
        offset={12}
        className="card-toolbar nodrag nopan"
      >
        <button
          type="button"
          className="tool-btn"
          title="给卡面换一层极淡的纸色"
          aria-expanded={colorOpen}
          onClick={(event) => {
            event.stopPropagation();
            setColorOpen((open) => !open);
          }}
        >
          改色
        </button>
        <button
          type="button"
          className="tool-btn"
          title={data.locked ? "已锁定：点一下解锁，AI 才可提案改它" : "点一下锁定：AI 物理改不了这张卡"}
          onClick={(event) => {
            event.stopPropagation();
            api.toggleLock(id);
          }}
        >
          {data.locked ? "解锁" : "锁定"}
        </button>
        <button
          type="button"
          className="tool-btn"
          title="在右侧滑入读写栏里读与改；Esc 或点合上回到原位，视野一分不动"
          onClick={(event) => {
            event.stopPropagation();
            api.openSheet(id);
          }}
        >
          展开纸面
        </button>
        <button
          type="button"
          className="tool-btn"
          title="只把这条卡与它的上游链路带进 AI 上下文"
          onClick={(event) => {
            event.stopPropagation();
            api.startSpotlight(id);
          }}
        >
          上游问 AI
        </button>
        {data.stale ? (
          <button
            type="button"
            className="tool-btn"
            title="上游这张卡改过：看一眼再确认，角标才会消"
            onClick={(event) => {
              event.stopPropagation();
              api.confirmStale(id);
            }}
          >
            确认上游
          </button>
        ) : null}
        {frontier ? (
          <>
            <button
              type="button"
              className="tool-btn"
              title="拍板后这张卡加锁，前置已满足的受阻卡自动升为待定"
              onClick={(event) => {
                event.stopPropagation();
                api.decideFrontier(id);
              }}
            >
              拍板
            </button>
            <button
              type="button"
              className="tool-btn"
              title="先不按这条走：标为已否决，卡留在原处，id 一个不删"
              onClick={(event) => {
                event.stopPropagation();
                api.rejectBranch(id);
              }}
            >
              否决
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="tool-btn danger"
          disabled={data.locked}
          title={data.locked ? "已锁定，先解锁再删" : "删掉这张卡"}
          onClick={(event) => {
            event.stopPropagation();
            api.deleteNode(id);
          }}
        >
          删除
        </button>
        {colorOpen ? (
          <ColorDots
            current={tint}
            onPick={(value) => {
              setColorOpen(false);
              api.setNodeColor(id, value);
            }}
          />
        ) : null}
      </NodeToolbar>
    </div>
  );
});
