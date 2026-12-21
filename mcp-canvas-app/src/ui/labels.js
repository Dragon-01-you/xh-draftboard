/** 两档写入权限：自动（机器人可直接写非锁定、非问题卡）/ 需确认（人类卡改动先进提案）。 */
export const PERMISSION_LABEL = Object.freeze({
  auto: "自动",
  confirm: "需确认",
});

/** 昼夜切换按钮：文案直接说明“点一下会切到哪一档”，避免被误认成其他显示设置。 */
export const THEME_TOGGLE_COPY = Object.freeze({
  zh: Object.freeze({
    light: "切换夜间",
    dark: "切换白昼",
  }),
  en: Object.freeze({
    light: "Switch to night",
    dark: "Switch to day",
  }),
});

/** 当前为日间（light）时提示“切换夜间”，当前为夜间（dark）时提示“切换白昼”。 */
export function themeToggleLabel(theme, lang) {
  const bucket = THEME_TOGGLE_COPY[lang === "en" ? "en" : "zh"];
  return bucket[theme === "dark" ? "dark" : "light"];
}

/** 外部写入提醒条：干净态自动同步，有未保存改动时只提醒、绝不静默覆盖。 */
export const EXTERNAL_SYNC_COPY = Object.freeze({
  zh: Object.freeze({
    lead: "磁盘有新变化（外部写入）",
    syncDisk: "同步磁盘新版",
    keepMine: "保留我的编辑（先不覆盖）",
    autoSynced: "检测到外部写入，已自动同步最新画布",
    syncFailed: (message) => `同步磁盘新版失败：${message}`,
    keptMine: "已保留你的编辑（先不覆盖磁盘）；磁盘新版仍在，之后保存前会先提示冲突",
  }),
  en: Object.freeze({
    lead: "Disk changed (external write)",
    syncDisk: "Sync disk version",
    keepMine: "Keep my edits (do not overwrite yet)",
    autoSynced: "External write detected: synced the latest canvas automatically",
    syncFailed: (message) => `Sync disk version failed: ${message}`,
    keptMine: "Kept your edits (disk not overwritten yet); disk changes remain and saving will ask before overwriting",
  }),
});

/** 界面冲突三选一：保留磁盘新版 / 另存我的副本 / 取消；主画布路径始终不切走。 */
export const CONFLICT_COPY = Object.freeze({
  zh: Object.freeze({
    keepDisk: "保留磁盘新版",
    saveCopy: "另存我的副本",
    cancel: "取消",
    lead: "检测到外部修改：主画布未被覆盖，请选择怎么处理你的当前修改",
    saved: (copyPath) => `已另存你的副本：${copyPath}；主画布未被覆盖，当前画布仍指向主画布`,
    cancelled: "已收起冲突提示：当前内容与主画布路径保持不变，主画布未被覆盖",
  }),
  en: Object.freeze({
    keepDisk: "Keep disk version",
    saveCopy: "Save my copy",
    cancel: "Cancel",
    lead: "External changes detected: the main canvas was not overwritten. Choose how to handle your current edits.",
    saved: (copyPath) => `Saved your copy to ${copyPath}; the main canvas was not overwritten and remains the current canvas`,
    cancelled: "Conflict prompt dismissed: your editor content and main canvas path stay unchanged; the main canvas was not overwritten",
  }),
});