# V01 · 术语、角色与权限收口（xh-draftboard v1）

本文件对应 GitHub Issue #16（V01 垂直切片），记录 5 个规范角色、两档权限、旧数据迁移规则，以及 Folder / Stack / Frame 三个容易混淆的容器术语。协议实现集中在 `mcp-canvas-app/src/core/canvas-store.js`，界面与 MCP 服务端只消费规范名。

## 1. 五个规范角色（`ROLES`）

`ROLES = ["problem", "material", "claim", "decision", "action"]`。角色只承担语义，不再兼职容器；容器标记独立记在 `container: "folder"`。

| 角色 | 渲染（界面可观察） | 守门（写入守卫） | 布局（自动排布） | 预算（单轮软建议，只告警不阻断） |
| --- | --- | --- | --- | --- |
| `problem` 问题卡 | 暖橙左边线 + 「问题卡」角标 + 保护提示；顶栏 `problem-tag` 显示当前问题卡标题；圆点暖橙 | 画布起点：机器人任何权限档都不得改写、移动、删除，也不得收进文件夹；人类可编辑；新建画布默认只落 1 张 | `layoutSpine` 固定在最左侧作为起点；`buildAnchorSeed` 单卡起手 | 计入 24 张新增上限；单卡正文受 800 字上限约束；不计入结论 12 张上限 |
| `material` 材料 | 中性灰圆点 + 安静「材料」角标；旧 `frameless-media` 通过 `display: "frameless-media"` 保留无框媒体样式与蓝图判定 | 普通卡规则：`confirm` 下人类卡改动进提案，`auto` 下可写非锁定、非问题卡；带 `<svg>` 的无框媒体走蓝图安全校验 | `layoutSpine` 的材料未显式给角色时默认落到 `material`，挂在对应步骤正上方 | 计入 24 张新增上限；蓝图豁免 800 字，改受 20000 字符安全上限；不计入结论 12 张上限 |
| `claim` 判断 | 朱红圆点，常规卡片无额外角标；旧 `frameless-title` 通过 `display: "frameless-title"` 保留无框标题样式；AI 草稿继续凭 `origin.kind === "ai"` 判断可修订 | 普通卡规则；AI 自建、未锁、未被人改（`humanEdited` 不为 true）的草稿卡在 `confirm` 下仍可直接修订与移动 | `layoutSpine` 步骤卡与 `layoutMindmap` 节点的默认角色；普通新增卡默认角色 | 计入 24 张新增上限；`addConclusion` 或旧调用名 `role: "spine"` 计入结论 12 张上限 |
| `decision` 决策 | 克制橙圆点（0.72 透明度）；承载 `cost`（代价）与 `frontierStatus`（待定 / 已拍板 / 等前置 / 已否决）角标 | 拍板、否决、解锁只能由人类发起；机器人不得替人拍板或否决分支 | 由人摆放，不自动生成 | 计入 24 张新增上限；作为结论落卡时（`addConclusion`）计入 12 张上限 |
| `action` 行动 | 青灰圆点 + 安静「行动」角标，便于和判断卡区分下一步与验收动作 | 普通卡规则（锁卡与问题卡保护同样适用） | 不参与自动布局默认值，由人、模板或显式 `role: "action"` 放置 | 计入 24 张新增上限；不计入结论 12 张上限 |

## 2. 旧角色映射表

映射函数 `migrateRole(rawRole)` 为纯函数，由 `reconcileMeta`、MCP 写路径与界面读入层共同调用。写路径永远只落规范名。

| 旧角色 | 迁移结果 | 说明 |
| --- | --- | --- |
| `anchor` | `role: "problem"` | 坐标、尺寸、正文、颜色、成员关系、附件、锁定态原样保留 |
| `fact` / `evidence` | `role: "material"` | 事实与证据统一收进材料 |
| `frameless-media` | `role: "material"` + `display: "frameless-media"` | 无框媒体样式与蓝图判定改认 `display`，不丢样式 |
| `card` / `draft` / `spine` | `role: "claim"` | 普通卡、草稿、主干统一为判断卡；`origin.kind === "ai"` 等可修订判断保留 |
| `frameless-title` | `role: "claim"` + `display: "frameless-title"` | 无框标题样式靠 `display` 保留 |
| `decision` | `role: "decision"` | 不变 |
| `action` | `role: "action"` | 不变 |
| `stack` | `container: "folder"`（省略 `role`） | 文件夹从语义角色中剥离；`isStackEntry` 同时认 `container === "folder"` 与旧 `role === "stack"`，`memberIds` / `stackTitle` / `collapsed` / `fanLayout` / `packedFromGroup` 全部保留 |
| 未知 / 缺省 | `role: "claim"` | 平滑兜底 |

旧 `archiveTier: "half"` 采用只读兼容：读入不报错、不丢坐标与内容，界面不再出现「半折抽屉」类文案；新写入默认 `"open"`。

## 3. 旧权限映射表

权限只保留两档：`PERMISSION_MODES = ["auto", "confirm"]`，`createEmptyMeta()` 默认 `"confirm"`。

| 旧权限 | 迁移结果 | 行为 |
| --- | --- | --- |
| `open` | `auto` | 机器人可写非锁定、非 `problem` 卡；仍需可撤销，不可解锁、不可切权限、不可替人拍板 / 否决、不可自批提案 |
| `smart_guard` | `confirm` | 机器人改写或移动人类创建、人类改过（`humanEdited: true`）或无 AI 来源的卡进 `proposals` 等人确认；AI 自建未锁未人改的草稿卡仍可修订；忽略旧版 `allow: true` |
| `step_intercept` | `confirm` | 旧待确认队列 `pendingOps` 只读保留，不再新增；新增卡、连线、折叠等直接走 `confirm` 规则 |
| `auto` / `confirm` | 原样保留 | 规范档位 |
| 缺省 / 非法 | `confirm` | 默认安全档 |

`setPermission` 写路径只接受 `auto` / `confirm`，传旧值会明确报错；旧文件在读入迁移层完成收口。

## 4. 容器术语区分

| 术语 | 定位 | 数据特征 | 不做什么 |
| --- | --- | --- | --- |
| **Folder（文件夹）** | 单层持久容器，有标题、有成员，不嵌套 | 代表卡记 `container: "folder"`、`stackTitle`、`memberIds`、`collapsed`、`fanLayout`；成员记 `stackId` / `stackOrder` / `originPos`，原生坐标与连线全程不动 | 不嵌套文件夹；不把问题卡收进去；不真删除成员 |
| **Stack（堆叠）** | 临时聚合视图（多张卡临时叠看） | 无标题、无颜色、不写 `folderId` | 不冒充持久文件夹，不承载成员归属 |
| **Frame（分组框）** | 可逆展开态分组 | 官方 `group` 节点，折叠只改 `foldedGroupId` 与 `archiveTier`，可展开还原 | 不当成文件夹或堆叠，不删除节点 id |

## 5. 扩展命名空间与旧术语迁移

- 顶层 `extensions`：`reconcileMeta` 逐键保留值为纯 JSON 对象的扩展命名空间（非数组、非 null），清理孤立节点 / 连线 ID 时不删除不认识的 `extensions[id]`；为空或非法时不凭空写入。后续 L1 可选 `problem-harness` 走同一入口。
- MCP `canvas_state` 统一输出 `problems`（判定 `role === "problem"`）；`anchors` 仅作旧调用兼容别名，与 `problems` 同源同值；`claims` 为判断卡规范字段，`spine` 为同源兼容别名。
- 旧术语退场：新 UI 文案、工具描述与新建注释不再出现「三档权限」「问题锚点」「半折抽屉」「沉浸纸面」；界面统一称「问题卡（problem）」，权限只显示「自动 / 需确认」，纸面窗称「纸面窗」。
- 旧词 `anchor` 只允许出现在读入迁移层（`migrateRole`、兼容判定）中，所有写路径一律写 `problem`。

## 6. 手绘标注（annotations）与视图态的存储口径

- 唯一规范笔画存储是 `.canvas.meta.json` 里的 `annotations` 数组：每条笔迹保留 `id`、`color`、`width`、`opacity`、`tool`、`points`；`.canvas` 只写 JSON Canvas 1.0 官方键，绝不写 `annotations`、`viewport`、`selection` 等私有键。
- 当前没有并行的 DSL 标注源，也没有 `strokes` / `pen` 一类旧顶层键；读入迁移层只把 `annotations` 归并到规范结构，不合法条目直接跳过，不拖垮整张画布。
- 视图态（`viewport` 与 `selection`）同样只存 `.canvas.meta.json`，由独立模式 `/api/ui-state` 经唯一 `server.mjs` 子进程落盘；`canvas_state` 回读同一份字段，服务重启不丢。
- 预算口径（V02 起）：`HARD_BUDGET` 的三项数值（24 张新卡 / 12 张结论 / 单卡 800 字）保留为软建议，超出只在 `alerts` 里回报 `{ code, severity: "warn", message }`，不再整批拒绝；锁卡、`problem` 卡、`mtimeMs` 冲突、路径防穿越、损坏 JSON、权限 `confirm` 与蓝图 20000 字符安全上限仍是硬拒。