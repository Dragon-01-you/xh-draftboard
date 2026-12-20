/**
 * 冲突副本命名规则：<name>.conflict-<毫秒时间戳>[-N].canvas 与 <name>.conflict.canvas。
 * 玄关、画布清单、标本库与服务端扫描共用这一份判定，避免把冲突副本当成新画布展示。
 */
export const CONFLICT_COPY_RE = /\.conflict(?:-[^/\\]+)?\.canvas$/i;

export function isConflictCopyPath(filePath) {
  return CONFLICT_COPY_RE.test(String(filePath || ""));
}