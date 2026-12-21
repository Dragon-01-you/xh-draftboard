![xh-draftboard 画布截图：一张讲透「工程思维写作」的思考画布，含 4 张矢量蓝图、6 张卡片与 4 条带标签的连线](assets/canvas-teaching.jpg)

# XH-思维稿桌 · xh-draftboard

*Local-first thinking canvas for AI agents — JSON Canvas 1.0, Obsidian-compatible, permissioned MCP writes.*

**给本地 AI 代理（Antigravity / Claude Code 等）的一张思考画布：文件留在你自己的普通文件夹里，AI 改之前要先过权限。**

[中文](README.md) · [English](README_EN.md) · [定位](POSITIONING.md) · [信息架构](MESSAGE.md) · [更新日志](CHANGELOG.md) · [文档索引](#文档索引)

[![CI](https://github.com/Dragon-01-you/xh-draftboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Dragon-01-you/xh-draftboard/actions/workflows/ci.yml)
[![MCP Badge](https://lobehub.com/badge/mcp/dragon-01-you-xh-draftboard)](https://lobehub.com/mcp/dragon-01-you-xh-draftboard)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-20%2B-brightgreen.svg)](#环境要求)
[![Version](https://img.shields.io/badge/version-1.2.0-blue.svg)](mcp-canvas-app/package.json)
[![Stars](https://img.shields.io/github/stars/Dragon-01-you/xh-draftboard?style=social)](https://github.com/Dragon-01-you/xh-draftboard)

---

## 这是什么

一张存在你电脑本地普通文件夹里、可以挂在任意支持 MCP 的 AI 代理旁边的**无限思考画布**（现也支持浏览器独立本地启动）。

- **数据是开放文件**：标准 JSON Canvas 1.0 的 `.canvas`（Obsidian 原生能打开），锁定、提案、画笔与审批扩展另存同名 `.canvas.meta.json`；
- **AI 写入有边界**：本地 `server.mjs` 是唯一写者，提供 stdio 与回环 `127.0.0.1:8787/mcp`（Bearer 令牌，外部强制剥离宿主凭证），两档权限（自动 / 需确认）+ 节点与 `problem` 问题卡锁定保护 + 改前审批 + `mtimeMs` 冲突守卫（外部通道整批拒绝、界面三选一）+ `fs.realpath` 真实路径防穿越；
- **教法不在代码里**：`DEFAULT-AGENT-PLAYBOOK.md` 是极薄总控，`skills/*.card.md` 是带 `trigger` 的知识卡片，增删改卡片即换教法。

### 它能回答 5 个问题

| # | 你会问 | 这里怎么答 |
|:---:|---|---|
| 1 | 本地 AI 能不能直接改我的画布？ | 能，但要过两档权限（自动 / 需确认）、节点与 `problem` 保护、冲突检测与改前审批（`mcp-canvas-app/server.mjs`） |
| 2 | 数据存在哪、会不会锁死？ | 本地普通文件夹里的 `.canvas` 文件，Obsidian 随时打开，复制文件夹即带走全套资产 |
| 3 | 换一套教学方法要改代码吗？ | 不用，编辑 `skills/*.card.md` 知识卡片即可 |
| 4 | 必须依赖特定宿主吗？ | 不必须。任何 MCP 宿主都能连 `server.mjs`；也可以在本地跑 `npm run standalone` 用常规浏览器打开独立可读写工作台 |
| 5 | AI 改乱或同时写冲突了怎么办？ | 改前审批 + 30 步快照撤销 + 并发写互斥锁 + 过期 `mtimeMs` 外部写入整批拒绝且不生副本；界面冲突三选一（保留磁盘新版 / 另存我的副本 / 取消），绝不覆盖主画布 |

## 核心特性（Spec v2.0 已实现并验收）

- **全站统一 Flexoki 亮 / 暗双模配色**：玄关、知识卡片标本库、思考画布、右侧滑入栏与导览页共享同一套 Flexoki 暖墨纸色板（全仓零纯白字面量），玄关暗墨暖橙 `Skill` 文件夹与主题匣同一视觉秩序，另提供 `src/ui/theme-config.js` 支持未来自定义颜色与默认字体覆写。
- **零依赖「帆船滚动目录（`SailingToc`）」交互导览**：点击玄关 `00 · 导览 ↗` 即可交互体验拖放素材、画笔圈注、分组收成文件夹、拖出成员、穿透搜索与知识卡片收口，也可切换 16 节航线演示（含 64×64 线描帆船、半隐式 Euler 弹簧、同一长章节上下双向转向与减动效直跳）。
- **右侧可调宽滑入读写栏 + 大文件分段只读**：双击长文本、代码、PDF 或原理蓝图，从右侧平滑滑出读写栏（左半边画布全程可见且可平移缩放，窄屏自动铺满），保存编辑后卡片宽高严格锁定不撑高；15 万字大长文件原样入库，支持分页只读与「系统打开原文件」。
- **多媒体拖入 + 分组一键收成文件夹 + 指针拖出**：图片（`.png/.jpg/.webp/.gif/.svg`）、短视频（`.mp4/.webm/.mov`）、PDF 与长文本可直接拖入或粘贴进画布或折叠文件夹；分组支持整组拖拽与一键「收成文件夹」（含框内图像与笔画）；点开文件夹可用鼠标直接把缩略成员拖回画布落点。
- **自由画笔图层 + 穿透 `Ctrl+F` 搜索**：工具坞内置细笔、荧光笔与橡皮，笔画随视口平移缩放并持久化进 `.canvas.meta.json`（普通框选不误抓笔画）；`Ctrl+F` 搜索同时穿透画布卡片、文件与折叠文件夹内部成员，点击命中自动展开所在文件夹并高亮定位。
- **知识卡片唯一收口出口与「我的理解」**：收口弹窗与标本库补齐「我的理解」独立栏并随 30 步快照历史完整版本保留；支持中英文界面切换。

## 截图

| 日间 · 教学画布 | 夜间 · 同一张画布 |
|---|---|
| ![日间教学画布](assets/canvas-teaching.jpg) | ![夜间教学画布](assets/canvas-night.jpg) |

![混合画布：文本卡、图片卡、长文卡、分组框、待拍板卡](assets/canvas-lab.jpg)

实际演示截图，画布来自 `test-vault/05-工程思维写作.canvas` 与混合测试画布。

## 目录

- [这是什么](#这是什么)
- [核心特性（Spec v2.0 已实现并验收）](#核心特性spec-v20-已实现并验收)
- [截图](#截图)
- [快速开始](#快速开始)
- [工作原理](#工作原理)
- [技术实现](#技术实现)
- [对比同类项目](#对比同类项目)
- [实际案例](#实际案例)
- [常见问题](#常见问题)
- [路线图](#路线图)
- [参与贡献](#参与贡献)
- [已知限制](#已知限制)
- [文档索引](#文档索引)
- [许可](#许可)

## 快速开始

### 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | ≥ 20 | 运行本地 MCP 服务、独立 HTTP 桥与构建脚本 |
| npm | ≥ 10 | 安装依赖（`npm ci`） |
| 宿主或现代浏览器 | — | 支持任意 MCP 宿主，或直接用 `npm run standalone` 配本机浏览器打开 |

### 三步上手

```bash
# 1. 安装依赖，跑通全部 231 组冒烟断言
cd mcp-canvas-app
npm ci
npm test

# 2A. 浏览器独立模式（最直观：起本地桥，自动接入真实读写与本地测试库）
npm run standalone
# 带参数时用 -- 透传给脚本（详见下方「浏览器独立模式与参数透传」）
npm run standalone -- --root ../test-vault --port 5180

# 2B. 或作为本地 MCP 服务接入 AI 宿主（画布唯一写者）
node server.mjs --root ../test-vault

# 3. 重新构建单文件画布（可选；产物 dist/app.html 约 1318.5 KiB / gzip 372.4 KiB，零外链）
npm run build
```

在支持 MCP 的宿主里登记服务（路径换成你的绝对路径；仓内已提供 `server.json` / `smithery.yaml` / `glama.json` 供索引器识别）：

```json
{
  "mcpServers": {
    "xh-draftboard": {
      "command": "node",
      "args": [
        "/absolute/path/to/xh-draftboard/mcp-canvas-app/server.mjs",
        "--root", "/absolute/path/to/your-vault"
      ]
    }
  }
}
```

### 简易安装（本地一条命令启动网页 + 回环 MCP）

```bash
git clone https://github.com/Dragon-01-you/xh-draftboard.git && cd xh-draftboard/mcp-canvas-app && npm ci && npm run standalone
```

启动后会同时打开本地网页并暴露 `http://127.0.0.1:8787/mcp`（Bearer 令牌保护，仅限本机回环访问）。

### MCP 能力清单（Tools / Resources / Prompts）

运行时实测（`server.mjs` 的 `listTools` 与独立模式启动日志一致）：**29 个工具、3 个资源、3 个提示词**。

- **Tools（29 个）**：`canvas_state`、`apply_layout_ops`（22 种强类型 op 校验）、`search_canvas`、`extension_read` / `extension_write`、`open_canvas`、`list_supported_formats`、`app_export_markdown` / `app_export_backup` / `app_restore_backup` 等；
- **Resources（3 个）**：`ui://canvas-mvp/app.html`（单文件工作台）、`xh-draftboard://glossary`（术语与 5 角色说明）、`xh-draftboard://playbook`（默认可替换总控规程）；
- **Prompts（3 个）**：`clarify_problem`（先澄清再给方案）、`summarize_canvas`（只读总结当前画布与卡点）、`review_proposals`（核对需确认提案差异）。

`--root` 指向你的画布目录，不给就默认用仓库里的 `test-vault/`。本地独立体验推荐直接跑 `npm run standalone`（底层仍复用同一 `server.mjs` 单写者保障）；直接双击打开 `dist/app.html` 则以离线预览方式工作。

### 浏览器独立模式与参数透传

`npm run standalone` 默认以仓库 `test-vault/` 为工作区、监听 `127.0.0.1:8787`。需要指定参数时，用 npm 的 `--` 把后续参数原样透传给 `standalone-server.mjs`：

```bash
# 经 npm 透传参数（注意中间的 --）
npm run standalone -- --root /absolute/path/to/your-vault --port 5180 --host 127.0.0.1 --log /absolute/path/to/watch-log.jsonl

# 或不经 npm 直接运行（无需写 --）
cd mcp-canvas-app
node standalone-server.mjs --root /absolute/path/to/your-vault --port 5180 --host 127.0.0.1 --log /absolute/path/to/watch-log.jsonl
```

- `--root`：工作区目录，缺省为仓库 `test-vault/`；
- `--port`：监听端口，缺省 `8787`，传 `0` 由系统分配空闲端口；
- `--host`：监听地址，缺省 `127.0.0.1`；
- `--log`：侦探日志路径，缺省 `.scratch/detective/watch-log.jsonl`。

启动日志会打印实际访问地址、工作区与运行时工具数（当前为 `工具 29 个`）。

### Windows 运行、换行与测试口径

- **换行符**：仓库源码、样式、测试与文档以 LF（`\n`）为准，`smoke.test.mjs` 有按行精确匹配的断言。Windows 上请让编辑器保持 LF，可用 `git config core.autocrlf input` 避免 Git 把工作副本转成 CRLF；若文件已被转成 CRLF，先切回 LF 再跑测试。
- **临时目录**：`npm test` 全程在系统临时目录运行，不会碰 `test-vault/`。Windows 下如系统 `TEMP` / `TMP` 不可写或空间不足，运行前把两者指向可写目录，例如 PowerShell：

  ```powershell
  $env:TEMP = "D:\path\to\tmp"; $env:TMP = $env:TEMP
  cd mcp-canvas-app
  npm test
  ```

  跑完可清理该临时目录内的残留文件。
- **路径与系统打开**：`server.mjs` 在 Windows 下会先去掉长路径前缀并抹平盘符大小写，再做真实路径校验；`app_open_vault_file` / `app_open_vault_folder` 在 Windows 调用系统默认程序或资源管理器，其他系统只返回路径、不自动弹窗。

## 工作原理

```mermaid
flowchart LR
    H["MCP 宿主 / 独立浏览器桥<br/>Antigravity · Claude Code · standalone-server"] <--> S["本地 MCP 服务 server.mjs<br/>唯一写者 · 权限判定 · 互斥锁 · 冲突检测"]
    S <--> C["xxx.canvas<br/>标准 JSON Canvas 1.0"]
    S <--> M["xxx.canvas.meta.json<br/>权限 · 锁定 · 文件夹 · 画笔"]
    S --> A["dist/app.html<br/>单文件工作台（React + @xyflow/react）"]
    C -. "Obsidian 原生可开" .-> O["Obsidian"]
```

| 层 | 是什么 | 文件 |
|---|---|---|
| 底层软件 | 只守物理安全与开放零件，不写死固定步骤 | `mcp-canvas-app/` |
| 极薄总控 | 会话前检、按词匹配、模糊度路由、外部模型边界 | `DEFAULT-AGENT-PLAYBOOK.md` |
| 可替换知识卡片 | 每张带 `trigger` 与「解决什么 / 我的理解 / 怎么做 / 适用边界」 | `test-vault/skills/*.card.md` |

**两档写入权限**（`permissionMode`，在界面顶栏切换）：

| 档位 | 机器人（`actor: "ai"`）改写 / 移动 / 删除已有卡 | 机器人新增 | 说明 |
|---|---|---|---|
| `auto`（自动） | 锁定节点与问题卡（`role: "problem"`）禁碰；其余非锁定、非问题卡可直接写，改动仍可一键撤销 | 放行（软预算只告警、不阻断） | 机器人仍不能解锁、切权限档、拍板、否掉分支、自批提案，也不能锁定人类已有节点 |
| `confirm`（需确认，默认） | 人类创建、人类改过（`humanEdited: true`）或没有 AI 来源标记的卡只写进受审提案，等本人点「印入」；AI 自建、未锁定且未经人类编辑的草稿卡可直接修订与移动 | 放行（同样受软预算告警约束） | 界面 `app_save_canvas` 由带宿主凭证的人类通道直接保存；外部 MCP 机器人始终受本档限制 |

**`actor` 取值与权限边界**：

- `actor` 只接受 `"human"` 与 `"ai"` 两个值，默认 `"ai"`，出现在 `apply_layout_ops`、`patch_canvas_nodes`、`patch_canvas_edges`、`apply_six_zone_template` 的入参里。只有同时带上与本次启动一致的宿主凭证 `appToken`（由界面注入）时，`actor: "human"` 才会被承认；其余调用一律物理按 `"ai"`（机器人）处理，外通道自报 `"human"` 无效。
- 机器人任何权限档下都不能：改写 / 移动 / 删除 / 收拢问题卡（`problem`）、碰已锁定节点（`locked: true`）、解锁、切换权限档、替人拍板或否掉分支、自批提案、锁定不是自己本轮新建的节点。
- 旧档位名称只在读入迁移层出现：`open` → `auto`，`smart_guard` / `step_intercept` → `confirm`；缺失或非法值一律回落 `confirm`。

**冲突策略（`mtimeMs`）**：

- **外部 MCP / 机器人通道**（`apply_layout_ops`、`patch_canvas_nodes`、`patch_canvas_edges`、`apply_six_zone_template`）：`expectedMtimeMs` 过期时整批拒绝并返回错误（`isError: true`，提示先重新调用 `canvas_state` 取最新 `mtimeMs` 后重试）；主画布和 `.conflict-*.canvas` 副本都不写入、不生成任何文件。
- **界面通道（`app_save_canvas`）**：绝不覆盖主画布；默认冲突探测只返回 `{ saved: false, conflict: true, latestMtimeMs, conflictPath: "" }`，不落任何文件、不静默切画布。界面弹出冲突提示三选一：**保留磁盘新版**（重载磁盘最新内容并保持主画布路径）、**另存我的副本**（显式带 `saveConflictCopy: true` 另存为带毫秒时间戳的 `.conflict-*.canvas`，当前画布仍指向主画布，不自动切到副本）、**取消**（收起提示，保持当前编辑器内容与主画布路径，不覆盖磁盘主画布）。
- **玄关与画布清单**：`app_list_workspace_overview`、`app_list_canvases` 与前端玄关 / 书匣 / 文件切换清单默认排除 `*.conflict-*.canvas` 与 `*.conflict.canvas` 冲突副本。

## 技术实现

| 技术 | 用途 |
|---|---|
| Node.js + `@modelcontextprotocol/sdk` | 本地 stdio MCP 服务与工具集 |
| `@modelcontextprotocol/ext-apps` | 宿主侧栏挂载与双向同步 |
| `standalone-server.mjs` | 本地 HTTP 桥接与资产直传，复用 `server.mjs` 单写者 |
| React 18 + `@xyflow/react` | 无限画布、节点、连线、语义缩放与多选 |
| `SailingTocEngine`（零第三方依赖） | 原生物理弹簧 + SVG 航线与帆船交互导览 |
| `esbuild` | 打包成单文件 `dist/app.html`（零外链、零 `<iframe>`，当前 1318.5 KiB / gzip 372.4 KiB；软建议 raw <= 1.5 MiB / gzip <= 400 KiB） |
| JSON Canvas 1.0 | 画布文件格式，Obsidian 原生兼容 |
| 冒烟断言脚本 | `mcp-canvas-app/test/smoke.test.mjs`，231 组断言全程在临时目录运行 |

## 对比同类项目

| 能力 | xh-draftboard | Obsidian Canvas | Heptabase | Miro |
|---|:---:|:---:|:---:|:---:|
| 本地普通文件夹 / 开放格式 | ✅ JSON Canvas 1.0 | ✅ | ❌ 云端 | ❌ 云端 |
| AI 通过 MCP 读写同一份画布 | ✅ | ❌ 无官方接口 | ⚠️ 云端 AI | ⚠️ 有 AI，无写入授权 |
| AI 写入审批 / 节点锁定 | ✅ 两档权限 | ❌ | ❌ | ❌ |
| 知识卡片可替换（改教法不改代码） | ✅ | ❌ | ❌ | ❌ |
| 多人实时协作 | ❌ | ❌ | ⚠️ | ✅ |
| 移动端 / 云同步 | ❌ | ⚠️ | ✅ | ✅ |
| 成熟度 | 🚧 开发中 v1.x / Spec v2.0 | ✅ 多年 | ✅ | ✅ |

## 实际案例

`test-vault/05-工程思维写作.canvas` 是一张完整教学样张：把「我觉得」改写成「约束下的选择」。

- 4 张内联 SVG 矢量蓝图（总图 / 案例板 / 改写板 / 自检表）+ 6 张卡片 + 4 条带标签的连线 + 1 个分组框；
- 11 个节点、1 张待拍板前沿卡、1 张范文长文卡（双击在右侧滑入读写栏读全文）；
- 夜间模式下自动将铺底白矩形替换为语义纸色变量，零刺眼白块；
- 另有 `test-vault/skills/` 下的 5 张默认知识卡片（模糊需求澄清 / 双向钢人论证 / 报错三层纠偏 / 撤助重做与收口 / 双轴视觉排布）。

## Obsidian 原生打开的视觉退化边界

`.canvas` 文件只写 JSON Canvas 1.0 官方键（节点坐标、尺寸、正文、官方 `color`、连线端点与标签）。T10-3 新增的折叠态、非焦点降权、连线三级以及分组餐垫降噪样式全部保存在同目录的 `.canvas.meta.json`，由本工作台界面读取还原。用 Obsidian 原生打开（或任何只看 `.canvas` 的 JSON Canvas 1.0 查看器）时，内容完整不丢，但下面四类只属于本工作台的视觉效果会退化：

| 能力 | 保存在哪 | Obsidian 原生打开时的表现 |
|---|---|---|
| 一键折叠整组 | `.canvas` 里的分组矩形 + `.canvas.meta.json` 的 `folded` / `foldedGeometry` / `foldedCount` | 分组显示为缩小的紧凑框，不显示带计数的标题角标；组内卡片仍按各自原坐标完整显示在画布上，不会被删除或隐藏 |
| 非焦点降权 `muted` | `.canvas.meta.json` 的 `nodesMeta[id].muted` | 卡片以正常不透明度显示，不出现静息 0.6 半透明与悬停 / 选中恢复 |
| 连线三级 | `.canvas` 里的全部连线 + `.canvas.meta.json` 的 `edgesMeta[id].tier` | 所有连线与标签都在，统一按原生普通连线绘制，主干 2.5px、轻弧、细虚线的分级差异不显示 |
| 分组餐垫降噪 | `.canvas.meta.json` 与界面样式表 | 分组框沿用 Obsidian 自己的样式，本工作台的低对比暖灰纸底、极淡边框与安静标题不显示 |

原生打开看到的节点、正文、位置与连线始终完整；折叠前的位置与尺寸快照留在侧车，重新用本工作台打开即可无损展开恢复。

## 常见问题

<details>
<summary>它和 Obsidian 是什么关系？</summary>

画布文件是标准 JSON Canvas 1.0，Obsidian 可以直接打开、拖动、保存。锁定态、画笔标注与文件夹等扩展数据存在同目录的 `.canvas.meta.json`，Obsidian 保存 `.canvas` 不会把它们删掉。
</details>

<details>
<summary>AI 真的会改我的东西吗？</summary>

默认「需确认」档（`confirm`）：机器人改写或移动人类创建、人类改过（`humanEdited: true`）或没有 AI 来源标记的卡时，只写进待审提案，等本人点「印入」；锁定节点与问题卡禁碰，AI 自建未锁定草稿可修订。每次写入都带 `expectedMtimeMs`，文件被外部改过时按通道分流：外部 MCP / 机器人通道整批拒绝并返回错误（提示先重新调用 `canvas_state` 取最新 `mtimeMs` 后重试），主画布和 `.conflict-*.canvas` 副本都不写、不生成任何文件；界面通道（`app_save_canvas`）绝不覆盖主画布，默认探测不落盘，并在界面弹出冲突提示三选一——「保留磁盘新版」重载磁盘最新内容并保持主画布路径、「另存我的副本」显式另存一份带毫秒时间戳的 `.conflict-*.canvas` 但当前画布仍指向主画布、「取消」收起提示并保留当前编辑器内容与主画布路径。玄关总览与画布清单默认排除 `*.conflict-*.canvas` 与 `*.conflict.canvas` 冲突副本。
</details>

<details>
<summary>数据存在哪？</summary>

就在你指定的 `--root` 目录里：`xxx.canvas` + `xxx.canvas.meta.json` + `xxx.log.md` 同目录配对出现。没有账号，没有云数据库，MCP 服务只在本机运行。
</details>

<details>
<summary>支持哪些 AI 宿主与运行方式？</summary>

任何支持 MCP 的宿主都能连 `server.mjs`。前端既可挂载到 Antigravity 右侧 `aux_pane`，也可直接运行 `npm run standalone` 在本地浏览器中打开完整可读写工作台。
</details>

<details>
<summary>为什么叫 xh-draftboard？</summary>

XH = 芯火（作者代号），draftboard = 稿桌。仓库名 `xh-draftboard`，产品名「XH-思维稿桌」，两者指同一个项目。
</details>

## 路线图

- [x] 本地 MCP 服务 + 双轨存储（`.canvas` + `.canvas.meta.json`）+ 按文件互斥锁
- [x] 两档权限（自动 / 需确认）/ 节点与 `problem` 保护 / 改前审批 / 冲突拒写与主画布保护 / 真实路径防穿越
- [x] 回环 `127.0.0.1:8787/mcp`（Bearer 令牌）+ 强类型 22 种 op 校验 + `at`/`near` 避让 + `search_canvas` + `extension_read/write`
- [x] 文件夹顶部圆钮掰卡预览 vs 内部 4 槽位磁吸画布、临时文件摞不进入、拖放幽灵吸入、新建空夹/分组可逆/三动作分离
- [x] 长文笔记原地单一编辑面 + 可选 `problem-harness` 外挂壳 + 文件夹双圈 18 色调色圆球与最小底部胶囊
- [x] React + `@xyflow/react` 单文件画布（零外链、零 `<iframe>`、<= 2 MiB）
- [x] 知识卡片机制：`DEFAULT-AGENT-PLAYBOOK.md` + `## 我的理解` + 30 步快照与回退
- [x] 独立本地运行模式（`npm run standalone`）与多媒体（图 / 视频 / PDF / 长文本）拖入
- [x] 右侧可调宽滑入读写栏 + 大长文件分段只读与系统打开原文件
- [x] 统一拖拽文件夹、分组一键收成文件夹、指针拖出、自由画笔图层与穿透 `Ctrl+F` 搜索
- [x] 全站 Flexoki 亮 / 暗双模配色（`theme-config.js`）+ 4 文件 `SailingToc` 交互导览 + 中英双语界面
- [x] 原理蓝图远景清晰标题 + 暗夜白底语义化替换 + `Shift` 多选与锁定防误删
- [x] CI：Node 20 / 22 矩阵 + 231 组冒烟断言
- [ ] V2：跨文件子白板导航与更丰富的主题字体自定义面板
- [ ] 一键安装的分发方式（npm / 预编译发布包）

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)。改完代码先在 `mcp-canvas-app/` 里跑 `npm run build && npm test`（231 组断言，全部在临时目录跑，不会碰 `test-vault/`）。

## 已知限制

- 没有多人实时协作、云同步与移动端原生 App；
- 需要本机安装 Node 20+ 运行服务或独立模式；
- 撤销 / 重做历史只保存在当前页面会话的内存里，刷新页面会清空当前会话的内存撤销栈（已落盘的画布内容不受影响）；
- 项目仍在活跃迭代，内部接口与元数据细节可能微调。

## 文档索引

- [规格说明书 v2.0（xh-draftboard-spec-v2.0.md）](docs/spec/xh-draftboard-spec-v2.0.md)
- [更新日志（CHANGELOG.md）](CHANGELOG.md)
- [定位（POSITIONING.md）](POSITIONING.md)：给谁、替代谁、凭什么
- [信息架构（MESSAGE.md）](MESSAGE.md)：一句话、三根支柱、六条异议
- [内部总设计](docs/design/MASTER-DESIGN.md)：架构拍板与核心边界
- [架构决策记录](docs/adr/)：0001–0005
- [领域术语表](GLOSSARY.md)
- [默认智能体总控手册](DEFAULT-AGENT-PLAYBOOK.md)
- [给 AI 的机器入口（llms.txt）](llms.txt)

## 许可

[MIT](LICENSE) © 2026 Dragon-01-you
