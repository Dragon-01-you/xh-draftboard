import { useEffect, useMemo, useRef, useState } from "react";
import {
  APPEARANCE_FIELDS,
  DEFAULT_THEME_CONFIG,
  applyThemeConfig,
  clearThemeOverrides,
  readThemeOverrides,
  saveThemeOverrides,
  themeTokensOf,
  validateThemeOverrideValue,
} from "./theme-config.js";

function dropKey(map, id) {
  if (!(id in map)) return map;
  const next = { ...map };
  delete next[id];
  return next;
}

function withThemePatch(base, themeName, key, value) {
  const next = { ...(base || {}) };
  const nested = { ...(next[themeName] && typeof next[themeName] === "object" ? next[themeName] : {}) };
  if (value === null) delete nested[key];
  else nested[key] = value;
  if (Object.keys(nested).length) next[themeName] = nested;
  else delete next[themeName];
  return next;
}

function countOverrides(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return 0;
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (key === "light" || key === "dark") {
      count += countOverrides(value);
    } else if (typeof value === "string" && value.trim()) {
      count += 1;
    }
  }
  return count;
}

/**
 * 外观面板（V07）：只改固定白名单 token，值先过校验再写 localStorage。
 * 复用 theme-config.js 的读写 / 应用 / 清零能力；改动即时预览，Esc 或「完成」关闭。
 */
export function AppearancePanel({ theme, metaOverrides, onOverridesChange, onClose }) {
  const activeTheme = theme === "dark" ? "dark" : "light";
  const [editTheme, setEditTheme] = useState(activeTheme);
  const [overrides, setOverrides] = useState(() => readThemeOverrides());
  const [drafts, setDrafts] = useState({});
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState("");
  const rootRef = useRef(null);
  const firstInputRef = useRef(null);

  const tokens = useMemo(() => themeTokensOf(editTheme, overrides), [editTheme, overrides]);
  const defaults = DEFAULT_THEME_CONFIG[editTheme] || {};
  const metaCount = countOverrides(metaOverrides);
  const overrideCount = countOverrides(overrides);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      // 丢弃未提交的实时预览，回到已保存覆写后再关闭。
      applyThemeConfig(activeTheme, overrides);
      if (typeof onClose === "function") onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeTheme, overrides, onClose]);

  useEffect(() => {
    if (firstInputRef.current && typeof firstInputRef.current.focus === "function") {
      firstInputRef.current.focus();
    }
  }, []);

  const fieldId = (field) => `${editTheme}:${field.key}`;

  const valueOf = (field) => {
    const id = fieldId(field);
    if (id in drafts) return drafts[id];
    return tokens[field.key] || "";
  };

  const commitField = (field, rawOverride) => {
    const id = fieldId(field);
    const raw = String(rawOverride !== undefined ? rawOverride : valueOf(field)).trim();
    const def = String(defaults[field.key] || "");
    let nextOverrides;
    if (!raw || raw === def) {
      nextOverrides = saveThemeOverrides({ [field.key]: null, [editTheme]: { [field.key]: null } });
    } else {
      const verdict = validateThemeOverrideValue(field.key, raw, field.kind);
      if (!verdict.ok) {
        setErrors((prev) => ({ ...prev, [id]: verdict.reason }));
        applyThemeConfig(activeTheme, overrides);
        return;
      }
      nextOverrides = saveThemeOverrides({ [editTheme]: { [field.key]: verdict.value } });
    }
    setOverrides(nextOverrides);
    setDrafts((prev) => dropKey(prev, id));
    setErrors((prev) => dropKey(prev, id));
    applyThemeConfig(activeTheme, nextOverrides);
    if (typeof onOverridesChange === "function") onOverridesChange(nextOverrides);
    const saved = themeTokensOf(editTheme, nextOverrides)[field.key];
    setNotice(!raw || raw === def
      ? `「${field.label}」已回默认：${def}`
      : `已应用「${field.label}」：${saved}`);
  };

  const changeField = (field, raw) => {
    const id = fieldId(field);
    setDrafts((prev) => ({ ...prev, [id]: raw }));
    const def = String(defaults[field.key] || "");
    const text = raw.trim();
    if (!text || text === def) {
      setErrors((prev) => dropKey(prev, id));
      const preview = withThemePatch(overrides, editTheme, field.key, null);
      delete preview[field.key];
      applyThemeConfig(activeTheme, preview);
      return;
    }
    const verdict = validateThemeOverrideValue(field.key, text, field.kind);
    if (!verdict.ok) {
      setErrors((prev) => ({ ...prev, [id]: verdict.reason }));
      applyThemeConfig(activeTheme, overrides);
      return;
    }
    setErrors((prev) => dropKey(prev, id));
    applyThemeConfig(activeTheme, withThemePatch(overrides, editTheme, field.key, verdict.value));
  };

  const resetAll = () => {
    const next = clearThemeOverrides();
    setOverrides(next);
    setDrafts({});
    setErrors({});
    applyThemeConfig(activeTheme, next);
    if (typeof onOverridesChange === "function") onOverridesChange(next, { reset: true });
    setNotice("已一键清零：恢复默认 Flexoki 主题");
  };

  const closePanel = () => {
    applyThemeConfig(activeTheme, overrides);
    if (typeof onClose === "function") onClose();
  };

  return (
    <aside
      ref={rootRef}
      className="panel appearance-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="appearance-title"
    >
      <header className="appearance-head">
        <div>
          <span className="appearance-kicker">外观</span>
          <h3 id="appearance-title" className="appearance-title">主题 token 覆写</h3>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭外观面板（Esc）"
          title="关闭（Esc）"
          onClick={closePanel}
        >
          ×
        </button>
      </header>

      <div className="appearance-tabs" role="tablist" aria-label="选择要覆写的主题">
        {["light", "dark"].map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            className="text-btn"
            aria-selected={editTheme === name}
            data-on={editTheme === name ? "true" : "false"}
            onClick={() => setEditTheme(name)}
          >
            {name === "light" ? "日间令牌" : "夜间令牌"}
          </button>
        ))}
        <span className="appearance-current">
          当前生效：{activeTheme === "light" ? "日间" : "夜间"} · 已覆写 {overrideCount} 项
        </span>
      </div>

      <div className="appearance-fields">
        {APPEARANCE_FIELDS.map((field, index) => {
          const id = fieldId(field);
          const inputId = `appearance-${editTheme}-${field.key.replace(/^--/, "")}`;
          const errorText = errors[id] || "";
          const overridden = Boolean(overrides[editTheme] && typeof overrides[editTheme][field.key] === "string");
          return (
            <div key={id} className="appearance-field" data-error={errorText ? "true" : undefined}>
              <label className="appearance-field-head" htmlFor={inputId}>
                <span className="appearance-field-label">
                  {field.label}
                  <code className="appearance-token">{field.key}</code>
                </span>
                <span className="appearance-field-state" data-on={overridden ? "true" : "false"}>
                  {overridden ? "已覆写" : "默认"}
                </span>
              </label>
              <input
                ref={index === 0 ? firstInputRef : undefined}
                id={inputId}
                className="appearance-input"
                type="text"
                value={valueOf(field)}
                placeholder={defaults[field.key] || ""}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={errorText ? "true" : "false"}
                aria-describedby={errorText ? `${inputId}-err` : undefined}
                title={field.hint}
                onChange={(event) => changeField(field, event.target.value)}
                onBlur={() => commitField(field)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
              />
              {errorText ? (
                <p id={`${inputId}-err`} className="appearance-error" role="alert">{errorText}</p>
              ) : null}
            </div>
          );
        })}
      </div>

      <footer className="appearance-foot">
        <p className="appearance-status" role="status">{notice || `画布侧车留存：${metaCount ? `${metaCount} 项覆写` : "无覆写（默认）"}`}</p>
        <div className="appearance-actions">
          <button
            type="button"
            className="text-btn"
            title="清空全部主题覆写，恢复默认 Flexoki 亮 / 暗两套令牌"
            onClick={resetAll}
          >
            恢复默认 Flexoki
          </button>
          <button type="button" className="text-btn primary" onClick={closePanel}>完成</button>
        </div>
      </footer>
    </aside>
  );
}