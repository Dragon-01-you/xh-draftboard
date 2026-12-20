# 更新日志 · Changelog

记录本仓库主要可验证的工程改动；所有条目的断言数与构建体积均来自本地实际运行结果。

## [Unreleased / v1 Complete (15/16 Slices)] - 2026-12-20

本批完成 LobeHub MCP 索引优化（`7d93f82`：3 Prompts / 2 只读 Resources / `server.json` / `smithery.yaml` / `glama.json` / 官方认领徽章）与 Spec `#15` 剩余 6 票（`#22` V07 / `#23` V08 / `#24` V09 / `#27` V12 / `#28` V13 / `#30` V15）。截至本批，`#16–#30` 共 15 张业务垂直切片全部验证关闭，仅 `#31`（V16 独立 `component` 仓库建仓抽取）待主创确认建仓。

### 新增与完善
- **全卡型编辑、图标与外观面板（`#22` V07）**：新增 `src/core/folder-icons.js`（8 枚单色线性图标白名单）与 `src/ui/AppearancePanel.jsx`（复用 `theme-config.js` 的 9 项白名单 token 覆写、纯白/注入拦截、镜像 `meta.themeOverrides`、一键恢复默认 Flexoki）；蓝图非法 SVG 保留上次合法画面；媒体卡支持标题/说明与安全替换文件；普通卡保留 5 档低饱和纸色 + 无色。
- **自适应文件夹布局与媒体自然比例（`#23` V08）**：收起态三档尺寸 `200×88` / `244×104` / `300×136`（封顶 `320×168`）与 `0/1/2/3+` 缩略 peek；内容感知 shelf 初始摆放（`>12` 项切紧凑网格、`meta.memberShelfPos` 记住手拖坐标）；媒体卡自然比例 `220–520` 不裁图；新增只读 MCP 工具 `describe_asset`（含 7 色参考色板与防穿越）。
- **零依赖导出与可恢复备份（`#24` V09）**：新增 `src/core/export-bundle.js`（标准 CRC32 + UTF-8 ZIP 编解码）与 `src/ui/ExportPanel.jsx`（`⌘/Ctrl+E`，先看文件树再导出）；分离 `Markdown 包 (.zip)` 与 `结构化备份 (.zip)` / 恢复两条出口；`server.mjs` 新增 `app_export_markdown` / `app_export_backup` / `app_restore_backup`，往返逐项差值 `diffs.total = 0`。
- **Harness 完整关卡与学会验收（`#27` V12）**：在 `extensions["problem-harness"]` 上补齐证据（事实/假设+来源）、方案取舍（非简单题 `>= 2` 方案+代价/反例/`changeMindWhen`）、`<= 30` 分钟行动+判据、复盘四段可复用卡（`/api/ai` 只提问挑刺不代写）、`L1→L4` 学会等级判定（未过 L3 不标「已学会」）与全部跳过印章导出至 `harness.md`。
- **四角外壳、键鼠语法表与视觉纪律（`#28` V13）**：新增 `src/core/interaction-grammar.js` 与 `src/ui/ShortcutHelp.jsx`（`?` 打开）；收敛为四角圆形/胶囊外壳（触控 `>= 40px` / 主操作 `>= 44px`，无重顶栏）；统一 `Esc` 严格五层退出栈；亮色对比度 `4.97–18.62:1` / 暗色 `4.67–10.77:1`，暗色外壳去发光白块。
- **原理蓝图三样张、白名单消毒与旧标注迁移（`#30` V15）**：`src/core/blueprint.js` 新增冻结三样张（`flowchart` / `mindmap` / `architecture`）；强化 SVG 白名单消毒与导出 `.svg` 强制消毒；统一三档语义缩放（`>= 0.8` / `>= 0.55` / `< 0.55`）与 `PillEdge` `140ms` 淡切；`migrateLegacyDslAnnotations` 幂等迁入 `annotations[]` 并移除旧键。

### 验证
- `mcp-canvas-app/test/smoke.test.mjs`：**177 组断言全部通过**（`0` 失败）。
- `mcp-canvas-app/dist/app.html`：单文件零外链、零纯白，原始 **1260.5 KiB（1,290,772 字节）** / gzip **355.6 KiB（364,086 字节）**。
- 真机双视口全链路 E2E（`1280×800` 与 `480×800`，覆盖四角外壳、Harness 轨道与澄清关、`ShortcutHelp`、`ExportPanel`、`V06` 原地单一编辑面）：**0 Console Error / 0 Pageerror**。

## [Unreleased / v1 Core + V14] - 2026-12-20

本批完成 Spec `#15` 核心主链 8 票（`#16` V01 / `#25` V10 / `#17` V02 / `#18` V03 / `#19` V04 / `#20` V05 / `#21` V06 / `#26` V11）及弹性目标 `#29`（V14 调色圆球）+ 最小挂载层 `#28` 底部上下文胶囊。

### 新增
- **回环 Streamable HTTP MCP（`standalone-server.mjs`，`#17` V02）**：默认监听 `127.0.0.1:8787/mcp`（Bearer 令牌保护，保留 stdio 通道），全部调用经唯一 `server.mjs` 单写者代理并强制剥除外部 `appToken`；新增 `/api/ui-state` 同步实时 `viewport` / `selection` 至 `canvas_state`（含重启持久化）；`HARD_BUDGET` 改为软告警 `alerts`。
- **Agent 写入可靠化（`src/core/ops-schema.js`、`server.mjs`，`#18` V03）**：21 个 `apply_layout_ops` 严格 `z.discriminatedUnion` 校验与字段级报错；支持 `at: "viewport-center"` 与 `near: "<nodeId>"` + `placement`（AABB 避让、8px 栅格）；新增只读 `search_canvas`（`canvas` / `folder` / `viewport` 三范围）与受权限保护的 `extension_read` / `extension_write`。
- **动效与交互反馈基线（`src/core/motion-follow.js`、`src/ui/motion.js`，`#25` V10）**：统一 V10 动效令牌、`30ms` 临界阻尼 rAF 跟随原语、全局 `prefers-reduced-motion` 与 JS 相机时长适配、`hover` 媒体查询包裹、`.toast` 同边进出节奏。
- **空间文件夹与临时文件摞分离（`src/core/folder-spatial.js`、`src/ui/FileStackNode.jsx`，`#19` V04 / `#20` V05）**：Folder 悬停微开、顶部圆钮 `ff-fan` 向上扇形掰卡预览（不进入）、点本体进 `ff-stage-inside` 四槽位磁吸画布（`54px` 吸附、误差 `<= 2px`、槽位互换、`480×800` 自动 2 列排布）、拖放幽灵缩小吸入与 4 类非法成员拒绝；Stack 为多文件临时一摞（点击只选中不进入）；支持 `⌘/Ctrl+D` 新建空文件夹与就地改名、分组框 ↔ 文件夹双向可逆、`Eject All` / 清空 / 删除确认与撤销三分离。
- **长文笔记原地单一编辑面（`src/core/inline-note.js`、`src/ui/CardNode.jsx`，`#21` V06）**：文本/长文卡双击原地编辑（无预览/源码切换、无「完成」按钮、无遮罩），`onBlur` / 点外 / `Esc` 自动保存收起，含 IME 守卫、空文本不覆盖原标题、锁卡禁改与一步撤销。
- **可选 Harness 扩展壳（`src/core/harness-shell.js`、`src/ui/HarnessShell.jsx`，`#26` V11）**：仅由 `extensions["problem-harness"]` 驱动（核心不硬编码 `0–6` 阶段）；未加载或清空时零 DOM 残留；加载后渲染阶段轨道（`transform: scaleX`）、可关闭关卡卡与橙色「未澄清」印章，`/api/ai` 未澄清时强制先复述 + 追问 1–3 个问题。
- **文件夹 18 色调色圆球与最小底部胶囊（`src/core/color-wheel.js`、`src/ui/ColorWheel.jsx`、`src/ui/ContextCapsule.jsx`、`src/ui/FolderColorAdapter.js`，`#29` V14 / 最小 `#28`）**：双圈 18 色纸感底纸淡墨洗（无 `＋` 按钮），外盘固定不动，悬停磁吸、单击落色 + `420ms` 墨晕、按住拖出 `34px` 哑光原子球与液态颈、对比度亮 `12.65–18.17:1` / 暗 `8.02–11.01:1`、一次调色一步撤销（`#7D9276 → #5F7488`）。

### 变更与收口
- **词汇、角色与权限收口（`#16` V01，`docs/v1-glossary-and-roles.md`）**：问题卡单名 `problem`（读入迁移旧 `anchor`）；`ROLES` 收敛为 5 个（`problem` / `material` / `claim` / `decision` / `action`）；`stack` 剥离为 `container: "folder"`；权限收敛为两档 `auto` / `confirm`；`reconcileMeta` 保留顶层未知 `extensions` 纯对象命名空间。

### 验证
- `mcp-canvas-app/test/smoke.test.mjs`：**142 组断言全部通过**（`0` 失败）。
- `mcp-canvas-app/dist/app.html`：单文件零外链、零纯白，原始 **1107.9 KiB（1,134,523 字节）** / gzip **315.6 KiB（323,145 字节）**。
- 真机双视口浏览器端到端巡检（`#16`、`#19`、`#20` 窄屏 2 列、`#29` 调色圆球与撤销）：**0 Console Error / 0 Pageerror**。

## [Unreleased / Spec v2.0] - 2026-12-19

### 新增
- **独立本地运行模式（`mcp-canvas-app/standalone-server.mjs`）**：通过 `npm run standalone` 启动本机 HTTP 桥接与 `server.mjs` 单写者子进程，支持在常规浏览器中完成读写、媒体上传、`ask_ai` 与优雅退出。
- **全站统一 Flexoki 亮 / 暗双模配色与可扩展主题配置（`src/ui/theme-config.js`）**：玄关、知识卡片标本库、思考画布、右侧滑入栏、暗墨暖橙 `Skill` 文件夹与导览页共享同一套 Flexoki 变量，支持覆盖颜色与默认字体并零纯白（`#FFFFFF`）。
- **零依赖 4 文件「帆船滚动目录」交互导览（`src/ui/guide/`）**：从玄关 `00 · 导览 ↗` 打开，支持新手交互导览与 16 节航线演示切换、半隐式 Euler 弹簧、同一章节滚动双向转向、弯曲虚线航线、`prefers-reduced-motion` 瞬时跳转与 `375px` / `768px` / `1440px` 响应式布局。
- **自由画笔图层与穿透搜索**：工具坞新增细笔、荧光笔与橡皮（`.meta.json` 持久化、普通框选不误抓笔画）；`Ctrl+F` 穿透检索画布卡片、文件与折叠文件夹内部成员并自动展开高亮定位。
- **分组一键收成文件夹 & 指针拖出**：支持外部文件/画布卡片直接拖进折叠文件夹；点开文件夹后可用鼠标直接按住成员拖回画布指定坐标；知识卡片收口与标本库补齐 `## 我的理解` 独立栏。

### 改进与修复
- 右侧可调宽滑入读写栏替代居中遮罩阅读，左半边画布全程可见且保存不撑高卡片；15 万字长文完整保留，支持 `offset`/`maxChars` 分段只读与系统默认程序打开原文件。
- 空白双击直接在指针落点原地建卡聚焦输入，不抢走视口；支持 `Shift` 累加多选与锁定卡删除原地拦截；原理蓝图远景（`< 55%`）显示抗缩放清晰标题，暗夜模式将铺底白矩形替换为语义纸色变量。
- 存储与权限加固：损坏 `.canvas.meta.json` 拒写防静默覆盖、按文件互斥锁串行写入、`mtimeMs` 冲突另存时间戳副本、`fs.realpath` 真实路径防穿越；物理删除过程草稿抽屉 `DraftDrawer.jsx` 与遗留渲染代码。

### 验证
- `mcp-canvas-app/test/smoke.test.mjs`：**99 组断言通过**。
- `mcp-canvas-app/dist/app.html`：单文件零外链、零 `<iframe>`，体积 **987.3 KiB**（<= 2 MiB 门禁）。
- 双视口实时浏览器巡检（`1280×800`、`480×800` 及导览 `1440×900` / `768×900` / `375×812`）：控制台 **0 Error**。

## [1.2.0] - 2026-12-14

- 首个 React 18 + `@xyflow/react` 单文件画布版本与本地 stdio MCP 服务（`server.mjs`）、三档权限与 30 步知识卡片快照回退。
