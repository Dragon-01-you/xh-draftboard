/**
 * 全站昼夜双模的唯一状态源：
 * 根节点 data-theme、localStorage 持久化、Flexoki 变量表与主题变更广播都在这里统一完成。
 * 玄关、标本库、思考画布、右侧滑入栏与导览页只读写这一份状态，
 * 任何入口切换一次，其余入口经 subscribeTheme / xh-theme-change 立即同步；
 * 跨标签页的 storage 事件也会回到这里重放同一套应用流程。
 */

import { applyThemeConfig } from "./theme-config.js";

export const THEME_STORAGE_KEY = "cmv-theme";
export const THEME_CHANGE_EVENT = "xh-theme-change";

const listeners = new Set();
let boundStorageWindow = null;
let boundStorageHandler = null;

function normalizeTheme(theme) {
  return theme === "dark" ? "dark" : "light";
}

function readStoredTheme() {
  try {
    if (typeof localStorage === "undefined" || !localStorage) return "";
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* 隐私模式下 localStorage 可能不可用，继续看根节点当前值 */
  }
  return "";
}

function readDomTheme() {
  try {
    if (typeof document === "undefined" || !document.documentElement) return "";
    const root = document.documentElement;
    const fromDataset = root.dataset ? root.dataset.theme : "";
    if (fromDataset === "light" || fromDataset === "dark") return fromDataset;
    if (typeof root.getAttribute === "function") {
      const fromAttr = root.getAttribute("data-theme");
      if (fromAttr === "light" || fromAttr === "dark") return fromAttr;
    }
  } catch {
    /* 根节点尚未就绪时回落到默认日间 */
  }
  return "";
}

/**
 * 读取当前真实主题：优先持久化值，其次根节点已生效值，最后回落日间暖纸。
 * applyTheme 会同时写这两处，所以任意入口调用后读到的都是同一份结果。
 */
export function readTheme() {
  return readStoredTheme() || readDomTheme() || "light";
}

/** 下一档主题：始终基于当前真实主题计算，不依赖调用方手里的旧状态。 */
export function nextTheme() {
  return readTheme() === "dark" ? "light" : "dark";
}

function emitThemeChange(theme, detail) {
  const payload = { theme, source: detail && detail.source ? detail.source : "api" };
  for (const listener of Array.from(listeners)) {
    try {
      listener(theme, payload);
    } catch {
      /* 单个订阅者异常不影响其他入口继续同步 */
    }
  }
  try {
    const target = typeof window !== "undefined" && typeof window.dispatchEvent === "function"
      ? window
      : (typeof document !== "undefined" && typeof document.dispatchEvent === "function" ? document : null);
    if (!target) return;
    const event = typeof CustomEvent === "function"
      ? new CustomEvent(THEME_CHANGE_EVENT, { detail: payload })
      : { type: THEME_CHANGE_EVENT, detail: payload };
    target.dispatchEvent(event);
  } catch {
    /* 事件派发失败不影响主题本身已生效 */
  }
}

function bindStorageListener() {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  if (boundStorageWindow === window) return;
  if (boundStorageWindow && boundStorageHandler && typeof boundStorageWindow.removeEventListener === "function") {
    try {
      boundStorageWindow.removeEventListener("storage", boundStorageHandler);
    } catch {
      /* 旧环境已销毁时忽略 */
    }
  }
  const handler = (event) => {
    if (!event) return;
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    const next = event.newValue === "dark" ? "dark" : "light";
    // 另一个标签页已经写好存储，这里把根节点、变量表与订阅者同步到同一主题。
    applyTheme(next, { source: "storage" });
  };
  window.addEventListener("storage", handler);
  boundStorageWindow = window;
  boundStorageHandler = handler;
}

/**
 * 应用主题：写根节点 data-theme、持久化 localStorage、重算 Flexoki 变量，
 * 最后向全部订阅者与 window 派发统一的 xh-theme-change 事件。
 */
export function applyTheme(theme, options) {
  const next = normalizeTheme(theme);
  const opts = options && typeof options === "object" ? options : {};
  const source = typeof opts.source === "string" && opts.source ? opts.source : "api";
  const persist = opts.persist !== false;

  try {
    if (typeof document !== "undefined" && document.documentElement) {
      const root = document.documentElement;
      if (root.dataset) root.dataset.theme = next;
      if (typeof root.setAttribute === "function") root.setAttribute("data-theme", next);
    }
  } catch {
    /* 根节点不可写时仍继续更新存储与订阅者 */
  }

  if (persist) {
    try {
      if (typeof localStorage !== "undefined" && localStorage) {
        const stored = typeof localStorage.getItem === "function" ? localStorage.getItem(THEME_STORAGE_KEY) : null;
        if (stored !== next && typeof localStorage.setItem === "function") localStorage.setItem(THEME_STORAGE_KEY, next);
      }
    } catch {
      /* 存不了就算了，界面照常切 */
    }
  }

  try {
    applyThemeConfig(next);
  } catch {
    /* 配置模块异常时退回样式表默认值 */
  }

  bindStorageListener();
  emitThemeChange(next, { source });
  return next;
}

/** 翻转主题：先读当前真实主题再写回，任何入口点一次就够。 */
export function toggleTheme(options) {
  return applyTheme(nextTheme(), options);
}

/**
 * 订阅主题变更，返回退订函数。
 * 回调签名：(theme, detail) => void；detail.source 标明来源（entry / guide / storage / boot）。
 */
export function subscribeTheme(listener) {
  if (typeof listener !== "function") return () => {};
  listeners.add(listener);
  bindStorageListener();
  return () => {
    listeners.delete(listener);
  };
}

// 模块载入时若已处于浏览器环境，立刻挂上跨标签页 storage 监听。
bindStorageListener();