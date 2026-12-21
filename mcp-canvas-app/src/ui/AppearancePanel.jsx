import { useEffect, useMemo, useRef, useState } from "react";
import {
  APPEARANCE_PRESETS,
  appearancePresetIdOf,
  applyThemeConfig,
  clearThemeOverrides,
  readThemeOverrides,
  saveThemeOverrides,
} from "./theme-config.js";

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
 * 外观面板（T18）：不再提供手填十六进制 / CSS 色值的输入框，
 * 只保留几组预先校验过的低饱和 Flexoki 主题预设，以及「恢复默认 Flexoki」一键清零。
 * 复用 theme-config.js 的读写 / 应用 / 清零能力；改动即时生效，Esc 或「完成」关闭。
 * 画布对象（普通卡 / 问题卡 / 文件夹）的颜色入口统一在选中后的底部色轮。
 */
export function AppearancePanel({ theme, metaOverrides, onOverridesChange, onClose }) {
  const activeTheme = theme === "dark" ? "dark" : "light";
  const [overrides, setOverrides] = useState(() => readThemeOverrides());
  const [notice, setNotice] = useState("");
  const rootRef = useRef(null);
  const firstPresetRef = useRef(null);

  const overrideCount = useMemo(() => countOverrides(overrides), [overrides]);
  const metaCount = useMemo(() => countOverrides(metaOverrides), [metaOverrides]);
  const currentPresetId = useMemo(() => appearancePresetIdOf(overrides), [overrides]);
  const currentPreset = APPEARANCE_PRESETS.find((preset) => preset.id === currentPresetId) || null;

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      applyThemeConfig(activeTheme, overrides);
      if (typeof onClose === "function") onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeTheme, overrides, onClose]);

  useEffect(() => {
    if (firstPresetRef.current && typeof firstPresetRef.current.focus === "function") {
      firstPresetRef.current.focus();
    }
  }, []);

  const applyPreset = (preset) => {
    if (preset.id === "flexoki") {
      const next = clearThemeOverrides();
      setOverrides(next);
      applyThemeConfig(activeTheme, next);
      if (typeof onOverridesChange === "function") onOverridesChange(next, { reset: true });
      setNotice("已恢复预设：默认 Flexoki 主题");
      return;
    }
    clearThemeOverrides();
    const next = saveThemeOverrides(JSON.parse(JSON.stringify(preset.overrides)));
    setOverrides(next);
    applyThemeConfig(activeTheme, next);
    if (typeof onOverridesChange === "function") onOverridesChange(next);
    setNotice(`已切换预设：${preset.label}`);
  };

  const resetAll = () => {
    const next = clearThemeOverrides();
    setOverrides(next);
    applyThemeConfig(activeTheme, next);
    if (typeof onOverridesChange === "function") onOverridesChange(next, { reset: true });
    setNotice("已恢复预设：默认 Flexoki 主题");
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
          <h3 id="appearance-title" className="appearance-title">低饱和主题预设</h3>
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

      <p className="appearance-current">
        当前生效：{activeTheme === "light" ? "日间" : "夜间"} · {currentPreset ? currentPreset.label : "自定义残留"} · 已覆写 {overrideCount} 项
      </p>

      <div className="appearance-presets" role="radiogroup" aria-label="低饱和 Flexoki 主题预设">
        {APPEARANCE_PRESETS.map((preset, index) => {
          const active = preset.id === currentPresetId;
          return (
            <button
              key={preset.id}
              ref={index === 0 ? firstPresetRef : undefined}
              type="button"
              role="radio"
              aria-checked={active ? "true" : "false"}
              className="appearance-preset"
              data-on={active ? "true" : "false"}
              title={preset.note}
              onClick={() => applyPreset(preset)}
            >
              <span className="appearance-preset-swatches" aria-hidden="true">
                {preset.swatches.map((swatch) => (
                  <span key={swatch} className="appearance-preset-chip" style={{ background: swatch }} />
                ))}
              </span>
              <span className="appearance-preset-text">
                <strong>{preset.label}</strong>
                <small>{preset.note}</small>
              </span>
              <span className="appearance-preset-state">{active ? "使用中" : "选用"}</span>
            </button>
          );
        })}
      </div>

      <p className="appearance-guide" role="note">
        普通卡、问题卡与文件夹的颜色统一在选中后的底部色轮里调，内置低饱和 Flexoki 预设与「恢复预设」护栏；
        需要更深层的主题定制可交给 Agent Skill（智能体技能）。
      </p>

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

export default AppearancePanel;