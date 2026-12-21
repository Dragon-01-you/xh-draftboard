/**
 * apply_layout_ops 的 22 种操作强类型 schema（Zod）与字段级错误整理。
 * 纯模块：不碰磁盘、不依赖 MCP SDK，服务端入口与服务端测试共用。
 */

import { z } from "zod";
import {
  ROLES,
  LEGACY_ROLE_MAP,
  DISPLAY_FORMS,
  ARCHIVE_TIERS,
  FRONTIER_STATUSES,
  EDGE_SEMANTICS,
  EDGE_STRENGTHS,
  SIDES,
  ENDS,
  ROUTES,
  STACK_FAN_LAYOUTS,
  PERMISSION_MODES,
} from "./canvas-store.js";

export const LAYOUT_OP_NAMES = Object.freeze([
  "addCard",
  "addConclusion",
  "addGroup",
  "addMedia",
  "connect",
  "fold",
  "unfold",
  "lock",
  "unlock",
  "setPermission",
  "decideFrontier",
  "rejectBranch",
  "proposeEdit",
  "updateCard",
  "moveNode",
  "layoutSpine",
  "layoutMindmap",
  "resolveProposal",
  "stack",
  "unstack",
  "addToStack",
  "removeFromStack",
]);

export const PLACEMENTS = Object.freeze(["right", "left", "below", "auto"]);
export const PLACEMENT_AUTO_ORDER = Object.freeze(["right", "below", "left", "above"]);
export const AT_POSITIONS = Object.freeze(["viewport-center"]);

const ROLE_VALUES = Object.freeze([
  ...new Set([
    ...ROLES,
    ...Object.keys(LEGACY_ROLE_MAP),
    "stack",
  ]),
]);

const finiteNumber = z.number().finite();
const positiveNumber = z.number().finite().positive();
const nonNegativeNumber = z.number().finite().nonnegative();

function trimmedNonEmpty(label = "不能为空") {
  return z.string().refine((value) => value.trim().length > 0, label);
}

const idString = z.string().refine((value) => value.trim().length > 0, "不能为空字符串");
const optionalId = idString.optional();

const roleSchema = z.enum(ROLE_VALUES);
const placementSchema = z.enum(PLACEMENTS);
const atSchema = z.enum(AT_POSITIONS);

const viewportSchema = z.object({
  zoom: positiveNumber,
  x: finiteNumber,
  y: finiteNumber,
  w: nonNegativeNumber.optional(),
  h: nonNegativeNumber.optional(),
}).strict();

const positionFields = {
  x: finiteNumber.optional(),
  y: finiteNumber.optional(),
  at: atSchema.optional(),
  near: optionalId,
  placement: placementSchema.optional(),
  viewport: viewportSchema.optional(),
};

const cardFields = {
  op: z.literal("addCard"),
  id: optionalId,
  text: trimmedNonEmpty(),
  width: positiveNumber.optional(),
  height: positiveNumber.optional(),
  ...positionFields,
  anchorId: optionalId,
  direction: z.enum(["right", "below", "mirror", "drawer"]).optional(),
  role: roleSchema.optional(),
  display: z.enum(DISPLAY_FORMS).optional(),
  title: z.string().optional(),
  color: z.string().optional(),
  archiveTier: z.enum(ARCHIVE_TIERS).optional(),
  originRef: z.string().optional(),
  frontierStatus: z.enum(FRONTIER_STATUSES).optional(),
  frontierId: idString.optional(),
  dependsOn: z.array(z.string()).optional(),
  recommended: z.boolean().optional(),
  cost: z.string().optional(),
  locked: z.boolean().optional(),
  muted: z.boolean().optional(),
};

const addCardSchema = z.object(cardFields).strict();
const addConclusionSchema = z.object({ ...cardFields, op: z.literal("addConclusion") }).strict();

const addGroupSchema = z.object({
  op: z.literal("addGroup"),
  id: optionalId,
  x: finiteNumber.optional(),
  y: finiteNumber.optional(),
  width: positiveNumber.optional(),
  height: positiveNumber.optional(),
  label: z.string().optional(),
  color: z.string().optional(),
  anchorId: optionalId,
  direction: z.enum(["right", "below", "mirror", "drawer"]).optional(),
  archiveTier: z.enum(ARCHIVE_TIERS).optional(),
  originRef: z.string().optional(),
}).strict();

/**
 * T10-2 新增强类型 addMedia：
 * - 真图模式：给工作区相对图片路径 file，由服务端做真实路径防穿越校验并读文件头算原图比例落框；
 * - 占位卡模式（placeholder: true）：不给 file，必须填齐 shoot（拍什么）/ circle（圈哪）/ cut（省掉哪句废话），
 *   三字段与占位标记只落 .canvas.meta.json，.canvas 里仍是一枚标准 JSON Canvas 1.0 file 节点。
 */
const addMediaSchema = z.object({
  op: z.literal("addMedia"),
  id: optionalId,
  file: z.string().optional(),
  placeholder: z.boolean().optional(),
  shoot: z.string().optional(),
  circle: z.string().optional(),
  cut: z.string().optional(),
  width: positiveNumber.optional(),
  height: positiveNumber.optional(),
  ...positionFields,
  anchorId: optionalId,
  direction: z.enum(["right", "below", "mirror", "drawer"]).optional(),
  role: roleSchema.optional(),
  display: z.enum(DISPLAY_FORMS).optional(),
  title: z.string().optional(),
  caption: z.string().optional(),
  color: z.string().optional(),
  archiveTier: z.enum(ARCHIVE_TIERS).optional(),
  originRef: z.string().optional(),
  locked: z.boolean().optional(),
  muted: z.boolean().optional(),
}).strict();

const connectSchema = z.object({
  op: z.literal("connect"),
  id: optionalId,
  fromNode: idString,
  toNode: idString,
  fromSide: z.enum(SIDES).optional(),
  toSide: z.enum(SIDES).optional(),
  fromEnd: z.enum(ENDS).optional(),
  toEnd: z.enum(ENDS).optional(),
  color: z.string().optional(),
  label: z.string().optional(),
  semantic: z.enum(EDGE_SEMANTICS).optional(),
  strength: z.enum(EDGE_STRENGTHS).optional(),
  route: z.enum(ROUTES).optional(),
}).strict();

const foldSchema = z.object({
  op: z.literal("fold"),
  nodeIds: z.array(idString).min(1),
  into: idString,
}).strict();

const unfoldSchema = z.object({
  op: z.literal("unfold"),
  nodeIds: z.array(idString).min(1),
}).strict();

const lockSchema = z.object({
  op: z.literal("lock"),
  nodeId: idString,
}).strict();

const unlockSchema = z.object({
  op: z.literal("unlock"),
  nodeId: idString,
}).strict();

const setPermissionSchema = z.object({
  op: z.literal("setPermission"),
  mode: z.enum(PERMISSION_MODES),
}).strict();

const decideFrontierSchema = z.object({
  op: z.literal("decideFrontier"),
  nodeId: idString,
  frontierId: optionalId,
}).strict();

const rejectBranchSchema = z.object({
  op: z.literal("rejectBranch"),
  nodeId: idString,
  into: optionalId,
}).strict();

const proposeEditSchema = z.object({
  op: z.literal("proposeEdit"),
  nodeId: idString,
  text: trimmedNonEmpty(),
  kind: z.string().optional(),
  summary: z.string().optional(),
  originRef: z.string().optional(),
}).strict();

const updateCardSchema = z.object({
  op: z.literal("updateCard"),
  nodeId: idString,
  text: trimmedNonEmpty(),
  allow: z.boolean().optional(),
  muted: z.boolean().optional(),
  originRef: z.string().optional(),
}).strict();

const moveNodeSchema = z.object({
  op: z.literal("moveNode"),
  nodeId: idString,
  x: finiteNumber.optional(),
  y: finiteNumber.optional(),
  at: atSchema.optional(),
  near: optionalId,
  placement: placementSchema.optional(),
  viewport: viewportSchema.optional(),
  originRef: z.string().optional(),
}).strict();

const layoutItemBase = {
  id: optionalId,
  text: z.string().optional(),
  title: z.string().optional(),
  role: z.string().optional(),
  width: positiveNumber.optional(),
  height: positiveNumber.optional(),
  color: z.string().optional(),
};

const spineMaterialSchema = z.object({ ...layoutItemBase }).strict();
const spineStepSchema = z.object({
  ...layoutItemBase,
  materials: z.array(spineMaterialSchema).optional(),
}).strict();

const layoutSpineSchema = z.object({
  op: z.literal("layoutSpine"),
  problem: z.object({ ...layoutItemBase }).strict().optional(),
  steps: z.array(spineStepSchema).optional(),
  gap: positiveNumber.optional(),
  originX: finiteNumber.optional(),
  originY: finiteNumber.optional(),
  originRef: z.string().optional(),
}).strict();

const mindNodeSchema = z.lazy(() => z.object({
  ...layoutItemBase,
  children: z.array(mindNodeSchema).optional(),
}).strict());

const layoutMindmapSchema = z.object({
  op: z.literal("layoutMindmap"),
  root: mindNodeSchema,
  branches: z.array(mindNodeSchema).optional(),
  gap: positiveNumber.optional(),
  originX: finiteNumber.optional(),
  originY: finiteNumber.optional(),
  originRef: z.string().optional(),
}).strict();

const resolveProposalSchema = z.object({
  op: z.literal("resolveProposal"),
  proposalId: idString,
  decision: z.enum(["accept", "reject"]),
}).strict();

const stackSchema = z.object({
  op: z.literal("stack"),
  memberIds: z.array(idString).min(2, "至少要收 2 张卡"),
  stackId: optionalId,
  stackTitle: z.string().optional(),
  fanLayout: z.enum(STACK_FAN_LAYOUTS).optional(),
  collapsed: z.boolean().optional(),
}).strict();

const unstackSchema = z.object({
  op: z.literal("unstack"),
  stackId: idString,
}).strict();

const addToStackSchema = z.object({
  op: z.literal("addToStack"),
  stackId: idString,
  nodeId: idString,
}).strict();

const removeFromStackSchema = z.object({
  op: z.literal("removeFromStack"),
  stackId: idString,
  nodeId: idString,
  dropPos: z.object({
    x: finiteNumber,
    y: finiteNumber,
  }).strict().optional(),
}).strict();

export const layoutOpSchemas = Object.freeze({
  addCard: addCardSchema,
  addConclusion: addConclusionSchema,
  addGroup: addGroupSchema,
  addMedia: addMediaSchema,
  connect: connectSchema,
  fold: foldSchema,
  unfold: unfoldSchema,
  lock: lockSchema,
  unlock: unlockSchema,
  setPermission: setPermissionSchema,
  decideFrontier: decideFrontierSchema,
  rejectBranch: rejectBranchSchema,
  proposeEdit: proposeEditSchema,
  updateCard: updateCardSchema,
  moveNode: moveNodeSchema,
  layoutSpine: layoutSpineSchema,
  layoutMindmap: layoutMindmapSchema,
  resolveProposal: resolveProposalSchema,
  stack: stackSchema,
  unstack: unstackSchema,
  addToStack: addToStackSchema,
  removeFromStack: removeFromStackSchema,
});

export const layoutOpsSchema = z.discriminatedUnion("op", [
  addCardSchema,
  addConclusionSchema,
  addGroupSchema,
  addMediaSchema,
  connectSchema,
  foldSchema,
  unfoldSchema,
  lockSchema,
  unlockSchema,
  setPermissionSchema,
  decideFrontierSchema,
  rejectBranchSchema,
  proposeEditSchema,
  updateCardSchema,
  moveNodeSchema,
  layoutSpineSchema,
  layoutMindmapSchema,
  resolveProposalSchema,
  stackSchema,
  unstackSchema,
  addToStackSchema,
  removeFromStackSchema,
]);

export const layoutOpsArraySchema = z.array(layoutOpsSchema);

function pathText(pathParts) {
  if (!Array.isArray(pathParts) || !pathParts.length) return "ops";
  let out = "";
  for (const part of pathParts) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out ? `.${part}` : String(part);
  }
  return out;
}

function formatIssue(issue, rawOps) {
  const path = pathText(issue.path);
  const field = issue.path && issue.path.length ? issue.path[issue.path.length - 1] : "";
  switch (issue.code) {
    case "invalid_union_discriminator": {
      const index = Array.isArray(issue.path) ? issue.path[1] : null;
      const rawOp = Array.isArray(rawOps) && rawOps[index] && typeof rawOps[index] === "object" ? rawOps[index].op : undefined;
      const shown = rawOp === undefined ? "空" : JSON.stringify(rawOp);
      const options = Array.isArray(issue.options) ? issue.options.join(" / ") : LAYOUT_OP_NAMES.join(" / ");
      return `${path}：未知操作 ${shown}（支持：${options}）`;
    }
    case "invalid_enum_value": {
      const options = Array.isArray(issue.options) ? issue.options.join(" / ") : "";
      return `${path}：只能是 ${options}`;
    }
    case "invalid_literal": {
      return `${path}：只能是 ${JSON.stringify(issue.expected)}`;
    }
    case "unrecognized_keys": {
      const keys = Array.isArray(issue.keys) ? issue.keys : [];
      return keys.map((key) => `${path ? `${path}.${key}` : key}：未知字段（不支持）`);
    }
    case "invalid_type": {
      if (issue.received === "undefined") return `${path}：缺少必填字段 ${field}`;
      return `${path}：类型不对（应为 ${issue.expected}，收到 ${issue.received}）`;
    }
    case "too_small": {
      if (issue.type === "number") {
        if (issue.inclusive === false && issue.minimum === 0) return `${path}：必须是大于 0 的数字`;
        return `${path}：数值不能小于 ${issue.minimum}`;
      }
      if (issue.type === "array") {
        if (issue.message && !/Array must contain/i.test(issue.message)) return `${path}：${issue.message}`;
        return `${path}：至少需要 ${issue.minimum} 项`;
      }
      if (issue.type === "string") return `${path}：不能为空`;
      return `${path}：${issue.message || "数值过小"}`;
    }
    case "too_big": {
      if (issue.type === "array" && issue.message && !/Array must contain/i.test(issue.message)) return `${path}：${issue.message}`;
      return `${path}：${issue.message || "超出范围"}`;
    }
    case "custom": {
      return `${path}：${issue.message || "格式不合法"}`;
    }
    default: {
      return `${path}：${issue.message || "格式不合法"}`;
    }
  }
}

/**
 * 额外的纯语义检查（只看入参，不碰画布）。
 * 画布相关检查（例如 near 目标是否存在）在执行阶段补上字段位置。
 */
function extraChecks(rawOps) {
  const errors = [];
  rawOps.forEach((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    if (raw.op === "moveNode") {
      const hasXY = typeof raw.x === "number" && Number.isFinite(raw.x)
        && typeof raw.y === "number" && Number.isFinite(raw.y);
      const hasAt = raw.at === "viewport-center";
      const hasNear = typeof raw.near === "string" && raw.near.trim().length > 0;
      if (!hasXY && !hasAt && !hasNear) {
        errors.push(`ops[${index}].x：moveNode 需要同时提供 x 与 y 坐标，或给 at / near`);
      }
    }
    if (raw.op === "layoutSpine") {
      const hasProblem = raw.problem && typeof raw.problem === "object" && !Array.isArray(raw.problem);
      const hasSteps = Array.isArray(raw.steps) && raw.steps.length > 0;
      if (!hasProblem && !hasSteps) {
        errors.push(`ops[${index}].steps：layoutSpine 至少需要给 problem 或 steps`);
      }
    }
    if (raw.op === "addMedia") {
      const at = `ops[${index}]`;
      const missingText = (key) => raw[key] === undefined
        || (typeof raw[key] === "string" && raw[key].trim().length === 0);
      if (raw.placeholder === true) {
        if (typeof raw.file === "string" && raw.file.trim()) {
          errors.push(`${at}.file：placeholder 占位卡不带真图 file，真图请去掉 placeholder: true`);
        }
        if (missingText("shoot")) errors.push(`${at}.shoot：占位卡必须填写「拍什么」`);
        if (missingText("circle")) errors.push(`${at}.circle：占位卡必须填写「圈哪」`);
        if (missingText("cut")) errors.push(`${at}.cut：占位卡必须填写「省掉哪句废话」`);
      } else {
        if (typeof raw.file !== "string" || !raw.file.trim()) {
          errors.push(`${at}.file：addMedia 真图模式必须给工作区相对图片路径 file（例如 assets/photo.png）`);
        }
        for (const [key, label] of [["shoot", "拍什么"], ["circle", "圈哪"], ["cut", "省掉哪句废话"]]) {
          if (raw[key] !== undefined) {
            errors.push(`${at}.${key}：只有 placeholder: true 的占位卡才填「${label}」`);
          }
        }
      }
    }
  });
  return errors;
}

/**
 * 校验 ops 数组。
 * 成功：{ ok: true, ops: 校验后的规范化副本 }
 * 失败：{ ok: false, errors: ["ops[0].text：缺少必填字段 text", ...] }
 */
export function validateLayoutOps(ops) {
  if (!Array.isArray(ops)) {
    return { ok: false, errors: ["ops：必须是操作数组"] };
  }
  if (!ops.length) {
    return { ok: false, errors: ["ops 为空：至少要给一个操作"] };
  }
  const errors = [];
  const parsedOps = [];
  ops.forEach((rawOp, index) => {
    const result = layoutOpsSchema.safeParse(rawOp);
    if (result.success) {
      parsedOps.push(result.data);
      return;
    }
    for (const issue of result.error.issues) {
      const prefixed = { ...issue, path: ["ops", index, ...(Array.isArray(issue.path) ? issue.path : [])] };
      const formatted = formatIssue(prefixed, ops);
      if (Array.isArray(formatted)) errors.push(...formatted);
      else errors.push(formatted);
    }
  });
  errors.push(...extraChecks(ops));
  if (errors.length) return { ok: false, errors };
  return { ok: true, ops: parsedOps };
}