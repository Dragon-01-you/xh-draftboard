import { useEffect, useRef } from "react";
import {
  ESC_LAYER_ORDER,
  KEYBOARD_SHORTCUTS,
  MOUSE_ACTIONS,
} from "../core/interaction-grammar.js";
import { formatListDetailedText, IMPORT_BATCH_LIMIT, PDF_BATCH_LIMIT } from "../core/file-formats.js";

/**
 * V13 键鼠帮助：从左下 ? 圆钮或键盘 ? 打开，Esc 关闭，Tab 在面板内可达。
 *
 * - 内容全部来自 interaction-grammar.js，不在组件里另抄一份口诀；
 * - 打开后焦点落到关闭圆钮，Tab / Shift+Tab 在面板内循环，不跑到背后的画布；
 * - 面板内 Esc 只收这一层并阻止继续冒泡，不会顺手清空画布选中。
 */

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function ShortcutHelp({ open = false, onClose }) {
  const panelRef = useRef(null);
  const closeRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const previous = typeof document !== "undefined" ? document.activeElement : null;
    if (closeRef.current && typeof closeRef.current.focus === "function") {
      closeRef.current.focus();
    }
    return () => {
      if (previous && typeof previous.focus === "function") previous.focus();
    };
  }, [open]);

  if (!open) return null;

  const close = () => {
    if (typeof onClose === "function") onClose();
  };

  const onPanelKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel || typeof panel.querySelectorAll !== "function") return;
    const items = Array.from(panel.querySelectorAll(FOCUSABLE)).filter((el) => (
      !el.disabled && el.tabIndex !== -1
    ));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (event.shiftKey) {
      if (active === first || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="shortcut-help-scrim" role="presentation" onClick={close}>
      <section
        ref={panelRef}
        className="shortcut-help-panel"
        role="dialog"
        aria-modal="true"
        aria-label="键鼠帮助"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onPanelKeyDown}
      >
        <header className="shortcut-help-head">
          <div className="shortcut-help-titles">
            <span className="shortcut-help-kicker">交互语法</span>
            <h2 className="shortcut-help-title">键鼠帮助</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="shortcut-help-close"
            title="关闭（Esc）"
            aria-label="关闭键鼠帮助"
            onClick={close}
          >
            ×
          </button>
        </header>

        <p className="shortcut-help-lead">
          先看清动作与退出的先后，再动手。Esc 每次只退最顶一层，绝不误删卡片。
        </p>

        <section className="shortcut-help-section" aria-label="鼠标动作">
          <h3 className="shortcut-help-subtitle">鼠标动作</h3>
          <ul className="shortcut-help-list">
            {MOUSE_ACTIONS.map((item) => (
              <li key={item.id} className="shortcut-help-item">
                <span className="shortcut-help-gesture">{item.gesture}</span>
                <span className="shortcut-help-effect">{item.effect}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="shortcut-help-section" aria-label="键盘快捷键">
          <h3 className="shortcut-help-subtitle">键盘快捷键</h3>
          <ul className="shortcut-help-list">
            {KEYBOARD_SHORTCUTS.map((item) => (
              <li key={item.id} className="shortcut-help-item">
                <span className="shortcut-help-keys">
                  {item.keys.map((key) => <kbd key={key} className="shortcut-help-kbd">{key}</kbd>)}
                </span>
                <span className="shortcut-help-effect">
                  <strong className="shortcut-help-label">{item.label}</strong>
                  {item.detail}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="shortcut-help-section" aria-label="可导入的文件格式">
          <h3 className="shortcut-help-subtitle">可导入的文件格式</h3>
          <p className="shortcut-help-lead">{formatListDetailedText()}。</p>
          <p className="shortcut-help-lead">
            单次最多同时导入 {IMPORT_BATCH_LIMIT} 份文件，其中 PDF 最多 {PDF_BATCH_LIMIT} 份；epub 等不支持的格式在拖入或粘贴时会立即提示并跳过。
          </p>
        </section>

        <section className="shortcut-help-section" aria-label="Esc 逐层退出顺序">
          <h3 className="shortcut-help-subtitle">Esc 逐层退出顺序</h3>
          <ol className="shortcut-help-esc">
            {ESC_LAYER_ORDER.map((layer, index) => (
              <li key={layer.id} className="shortcut-help-esc-item">
                <span className="shortcut-help-esc-index" aria-hidden="true">{index + 1}</span>
                <span className="shortcut-help-esc-text">
                  <strong>{layer.label}</strong>
                  <em>{layer.hint}</em>
                </span>
              </li>
            ))}
          </ol>
        </section>

        <footer className="shortcut-help-foot">
          按 ? 或点左下角 ? 圆钮随时再打开 · Esc 关闭本面板 · Tab 在面板内循环
        </footer>
      </section>
    </div>
  );
}

export default ShortcutHelp;