/** 两档写入权限：自动（机器人可直接写非锁定、非问题卡）/ 需确认（人类卡改动先进提案）。 */
export const PERMISSION_LABEL = Object.freeze({
  auto: "自动",
  confirm: "需确认",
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