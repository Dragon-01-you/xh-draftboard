import { useEffect, useState } from "react";
import { findPlaceholderHit, nextMinorVersion, parseCardVersion } from "../core/canvas-store.js";

/**
 * 本人手写收口：只收手写字，不放任何一键生成 / 代写 / 补全入口。
 * 标题与三栏逐栏过空白与占位检测，命中即标红并阻断提交。
 * 修订态额外要求「这圈加了哪一层」，并给出历史版本回退入口。
 */
const FIELDS = [
  {
    key: "title",
    label: "知识卡标题",
    hint: "默认带入当前问题卡（problem），改成你自己认得出的名字。",
    rows: 0,
  },
  {
    key: "whatSolved",
    label: "解决什么",
    hint: "谁的什么问题、在哪一步被解决了。写你自己的话，不写漂亮话。",
    rows: 4,
  },
  {
    key: "understanding",
    label: "我的理解",
    hint: "用你自己的话解释这一套背后的原因、关键取舍，或这次碰壁后真正明白的判断",
    rows: 4,
    optional: true,
  },
  {
    key: "howTo",
    label: "怎么做",
    hint: "你真的走了一遍的步骤：先做哪步、哪步卡住、怎么绕过去。",
    rows: 5,
  },
  {
    key: "boundary",
    label: "适用边界",
    hint: "什么情况下这套不管用，下次遇到哪类问题要先另想办法。",
    rows: 4,
  },
];

const REVISION_FIELDS = [
  {
    key: "beforeDoing",
    label: "原来怎么做",
    hint: "这一版之前你走的是哪条路，可留空。",
    rows: 3,
  },
  {
    key: "correctedBy",
    label: "被什么纠正",
    hint: "哪次碰壁、哪条反例让做法改了，可留空。",
    rows: 3,
  },
  {
    key: "currentDoing",
    label: "现在怎么做",
    hint: "这一版改成怎么做，可留空。",
    rows: 3,
  },
];

const BLANK = {
  title: "",
  whatSolved: "",
  understanding: "",
  howTo: "",
  boundary: "",
  thisRoundLayer: "",
  beforeDoing: "",
  correctedBy: "",
  currentDoing: "",
};

function versionCodeOf(version) {
  const parsed = parseCardVersion(version);
  return parsed.major * 100 + parsed.minor;
}

function messageOf(label, hit) {
  if (hit === "空白") return `「${label}」还没写，收口不能空白过关`;
  return `「${label}」像是占位内容（${hit}），换成你自己真走过的那一步`;
}

export function CloseoutModal({
  open,
  defaultTitle,
  isRevision = false,
  currentVersion = "v1.0",
  versions = [],
  onRollback = null,
  onClose,
  onSubmit,
}) {
  const [form, setForm] = useState(BLANK);
  const [errors, setErrors] = useState({});
  const [rollbackTo, setRollbackTo] = useState("");
  const [rolling, setRolling] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({ ...BLANK, title: String(defaultTitle || "") });
    setErrors({});
    setRollbackTo("");
    setRolling(false);
  }, [open, defaultTitle]);

  useEffect(() => {
    if (!open || typeof onClose !== "function") return undefined;
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const update = (key, value, label) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    const nextError = String(value).trim() ? (findPlaceholderHit(value) ? messageOf(label, findPlaceholderHit(value)) : "") : "";
    setErrors((prev) => ({ ...prev, [key]: nextError }));
  };

  const submit = () => {
    const next = {};
    for (const field of FIELDS) {
      const value = String(form[field.key] || "").trim();
      // 「我的理解」可以先留空快速收口；只要写了就照常过占位词检测。
      if (!value) {
        if (!field.optional) next[field.key] = messageOf(field.label, "空白");
        continue;
      }
      const hit = findPlaceholderHit(form[field.key]);
      if (hit) next[field.key] = messageOf(field.label, hit);
    }
    if (isRevision) {
      const hit = findPlaceholderHit(form.thisRoundLayer);
      if (hit) next.thisRoundLayer = messageOf("这圈加了哪一层", hit);
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    const payload = {
      title: form.title.replace(/\s+/g, " ").trim(),
      whatSolved: form.whatSolved.trim(),
      understanding: form.understanding.trim(),
      howTo: form.howTo.trim(),
      boundary: form.boundary.trim(),
    };
    if (isRevision) {
      payload.thisRoundLayer = form.thisRoundLayer.trim();
      payload.beforeDoing = form.beforeDoing.trim();
      payload.correctedBy = form.correctedBy.trim();
      payload.currentDoing = form.currentDoing.trim();
    }
    onSubmit(payload);
  };

  const rollback = async () => {
    if (!rollbackTo || typeof onRollback !== "function" || rolling) return;
    setRolling(true);
    try {
      await onRollback(rollbackTo);
    } finally {
      setRolling(false);
    }
  };

  const nowVersion = String(currentVersion || "v1.0");
  const nextVersion = nextMinorVersion(nowVersion);
  const history = [...new Set((Array.isArray(versions) ? versions : []).filter((v) => /^v\d+\.\d+$/.test(v)))]
    .filter((v) => v !== nowVersion)
    .sort((a, b) => versionCodeOf(a) - versionCodeOf(b));
  const canRollback = Boolean(history.length) && typeof onRollback === "function";

  return (
    <div className="modal-scrim" role="presentation" onClick={onClose}>
      <div
        className="panel modal"
        role="dialog"
        aria-modal="true"
        aria-label={isRevision ? "修订知识卡" : "本人手写收口"}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head">
          <span>
            {isRevision
              ? `修订知识卡 · ${nowVersion} → ${nextVersion}`
              : "收口成知识卡 · 本人手写"}
          </span>
          <button type="button" className="icon-btn" aria-label="关闭" title="关闭" onClick={onClose}>×</button>
        </div>
        <p className="modal-lead">
          {isRevision
            ? "这次是修订：先写清「这圈加了哪一层」，旧版会整份只读归档，主卡以新版本号写回。"
            : "内容只由你写。「我的理解」可以先留空，写了就随版本一起留档；写不下去就先去画布上把那一步跑完，回头再收口。"}
        </p>

        {FIELDS.map((field) => (
          <label key={field.key} className="field" data-error={errors[field.key] ? "true" : undefined}>
            <span className="field-label">
              {field.label}
              <em>{field.hint}</em>
            </span>
            {field.rows ? (
              <textarea
                className="modal-area"
                rows={field.rows}
                value={form[field.key]}
                placeholder={field.optional ? `${field.label}（可留空，本人填写）` : `${field.label}（本人填写）`}
                onChange={(event) => update(field.key, event.target.value, field.label)}
              />
            ) : (
              <input
                className="modal-input"
                type="text"
                value={form[field.key]}
                placeholder="给这张知识卡起个名字"
                onChange={(event) => update(field.key, event.target.value, field.label)}
              />
            )}
            {errors[field.key] ? <span className="field-err">{errors[field.key]}</span> : null}
          </label>
        ))}

        {isRevision ? (
          <>
            <label className="field" data-error={errors.thisRoundLayer ? "true" : undefined}>
              <span className="field-label">
                这圈加了哪一层
                <em>这次修订比上一版多写了什么：新的边界、反例或做法，必填。</em>
              </span>
              <input
                className="modal-input"
                type="text"
                value={form.thisRoundLayer}
                placeholder="例如：补上「回退也要新增一版」这条边界"
                onChange={(event) => update("thisRoundLayer", event.target.value, "这圈加了哪一层")}
              />
              {errors.thisRoundLayer ? <span className="field-err">{errors.thisRoundLayer}</span> : null}
            </label>

            {REVISION_FIELDS.map((field) => (
              <label key={field.key} className="field">
                <span className="field-label">
                  {field.label}
                  <em>{field.hint}</em>
                </span>
                <textarea
                  className="modal-area"
                  rows={field.rows}
                  value={form[field.key]}
                  placeholder={`${field.label}（可留空）`}
                  onChange={(event) => update(field.key, event.target.value, field.label)}
                />
              </label>
            ))}
          </>
        ) : null}

        {canRollback ? (
          <div className="field">
            <span className="field-label">
              历史版本回退
              <em>回退不删除历史：当前版先整份归档，再以新版本号写回目标版内容。</em>
            </span>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <select
                className="modal-input"
                style={{ flex: "1 1 auto", width: "auto", minWidth: 0 }}
                value={rollbackTo}
                onChange={(event) => setRollbackTo(event.target.value)}
              >
                <option value="">选一个历史版本</option>
                {history.map((version) => (
                  <option key={version} value={version}>{version}</option>
                ))}
              </select>
              <button
                type="button"
                className="text-btn"
                disabled={!rollbackTo || rolling}
                onClick={rollback}
              >
                {rolling ? "回退中…" : "回退到选中版本"}
              </button>
            </div>
          </div>
        ) : null}

        <div className="modal-acts">
          <button type="button" className="text-btn" onClick={onClose}>先不归档</button>
          <button type="button" className="text-btn primary" onClick={submit}>确认收口归档</button>
        </div>
      </div>
    </div>
  );
}
