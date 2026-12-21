import { splitSerial } from "./library-model.js";

/** 计数统一补两位：06 封存 · 03 待破，一眼对齐，不抖。 */
function pad(value) {
  return String(Math.max(0, Number(value) || 0)).padStart(2, "0");
}

/**
 * 前袋预览条：先摆还没收口的待研条目，不够再补最近封存的卡，最多 3 行。
 * 编号用服务端发的连续流水号，标题去掉文件名自带的旧编号，单行省略。
 */
function previewLinesOf(items) {
  const list = Array.isArray(items) ? items : [];
  const open = list.filter((item) => item && item.sealed !== true);
  const sealed = list.filter((item) => item && item.sealed === true);
  return [...open, ...sealed].slice(0, 3).map((item, index) => {
    const raw = String(item.title || "").trim()
      || String(item.path || "").split("/").pop().replace(/\.(card\.md|canvas)$/i, "");
    return {
      key: item.path || `preview-${index}`,
      no: pad(item.serialNumber != null ? item.serialNumber : index + 1),
      title: splitSerial(raw).name || raw,
    };
  });
}

/**
 * 平口拇指槽藏品匣：顶边一条平口，正中挖一枚内凹 U 槽。
 * 索引纸片插在「顶部袋口」后层：静置从 U 槽两侧探出 12px 纸角与半个标签，
 * 悬停时整匣微抬、纸片向上抽出 14px，完整露出「NO.XX · 最近一张卡名」。
 * 前袋（folder-front）盖住纸片下半，形成真实的前后纸袋层次；
 * 前袋下半透出这匣真实条目的 1–3 行预览，读得出里面装的是什么。
 */
export function FolderCard({ folder, copy, onOpen }) {
  const items = Array.isArray(folder.items) ? folder.items : [];
  const preview = previewLinesOf(items);
  return (
    <button type="button" className="folder-card" onClick={() => onOpen(folder)} title={folder.title}>
      <span className="folder-slip">
        <span className="slip-no">NO.{pad(items.length)}</span>
        <span className="slip-title">{folder.latestCardTitle || copy.emptyFolder}</span>
      </span>
      <span className="folder-front" aria-hidden="true" />
      <span className="thumb-notch" aria-hidden="true" />
      <span className="folder-head">
        <span className="folder-title">{folder.title}</span>
        <span className="folder-count">
          {pad(folder.sealedCount)} {copy.sealed} · {pad(folder.activeCount)} {copy.active}
        </span>
      </span>
      <span className="folder-foot">
        {preview.length ? (
          <span className="folder-preview">
            {preview.map((line) => (
              <span key={line.key} className="folder-preview-line">
                <span className="folder-preview-no">{line.no}</span>
                <span className="folder-preview-title">{line.title}</span>
              </span>
            ))}
          </span>
        ) : (
          <span className="folder-preview is-empty">{copy.emptyFolder}</span>
        )}
      </span>
    </button>
  );
}

/**
 * 面向 Agent 的使用指南：一张素纸说明，不摆黑砚台、不堆技能卡片。
 * 只讲清三件事：去哪读、怎么挑、写回时怎么不覆盖。
 */
export function AgentGuideCard({ copy }) {
  const steps = Array.isArray(copy.agentGuideSteps) ? copy.agentGuideSteps : [];
  return (
    <aside className="agent-guide-card" aria-label={copy.agentGuideTitle}>
      <span className="agent-guide-kicker">{copy.agentGuideKicker}</span>
      <span className="agent-guide-title">{copy.agentGuideTitle}</span>
      <ul className="agent-guide-list">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ul>
      <span className="agent-guide-note">{copy.agentGuideNote}</span>
    </aside>
  );
}

/** 虚线新建槽：点开原地填名，提交才建匣；取消就退回虚线空槽。 */
export function NewTopicSlot({ copy, creating, draft, busy, onStart, onDraft, onSubmit, onCancel }) {
  if (!creating) {
    return (
      <button type="button" className="folder-card is-new" onClick={onStart}>
        <span className="new-plus" aria-hidden="true">+</span>
        <span className="new-label">{copy.newFolder}</span>
      </button>
    );
  }
  return (
    <div className="folder-card is-new is-editing">
      <form
        className="new-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(draft);
        }}
      >
        <input
          className="modal-input"
          value={draft}
          autoFocus
          maxLength={40}
          placeholder={copy.newFolderPlaceholder}
          onChange={(event) => onDraft(event.target.value)}
        />
        <div className="new-acts">
          <button type="submit" className="text-btn primary" disabled={busy}>{busy ? copy.busy : copy.confirm}</button>
          <button type="button" className="text-btn" onClick={onCancel}>{copy.cancel}</button>
        </div>
      </form>
    </div>
  );
}
