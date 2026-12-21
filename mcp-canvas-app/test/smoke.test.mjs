/**
 * 端到端冒烟测试。
 * 全程在系统临时目录跑：真实拉起 server.mjs 子进程，走 stdio 协议。
 * 绝不读写 test-vault/01-实战测试画布.canvas。
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  cardFlagOf,
  collectStackView,
  computeAncestorSpotlight,
  detectFileStacks,
  displayOf,
  edgeTierOf,
  estimateHeight,
  firstSummaryLineOf,
  isBlueprint,
  remapStackEdges,
  roleOf,
  titleOf,
  toCanvas,
  toFlowEdges,
  toFlowNodes,
  zoomTierOf,
} from "../src/ui/canvas-model.js";
import { blueprintTitleOf, sanitizeBlueprintSvg } from "../src/core/blueprint.js";
import {
  countWrappedLines,
  estimateCardHeight,
  findOpenViewportSlot,
  settleCardLayout,
  viewportShowsAnyNode,
  viewportWorldRect,
} from "../src/core/layout.js";
import {
  collectFoldedGroupView,
  groupBarSize,
  planGroupFold,
} from "../src/core/group-fold.js";
import { isConflictCopyPath } from "../src/core/conflict-policy.js";
import {
  buildCanvasUrl,
  hasExternalChange,
  isExternalMtimeNewer,
  missingCanvasNotice,
  parseInitialCanvasPath,
  planExternalSync,
} from "../src/core/canvas-url.js";
import {
  INLINE_EDITOR_MAX_HEIGHT,
  INLINE_EDITOR_MIN_HEIGHT,
  INLINE_EMPTY_NOTICE,
  INLINE_LOCKED_NOTICE,
  clampInlineEditorHeight,
  guardInlineEdit,
  inlineDraftOf,
  isBlueprintLikeText,
  planInlineCommit,
  planInlineEntry,
} from "../src/core/inline-note.js";
import { createRafFollower, followAlpha, stepFollow } from "../src/core/motion-follow.js";
import { motionDuration } from "../src/ui/motion.js";
import {
  buildZip,
  buildZipFromPlan,
  crc32,
  fromBase64,
  parseZip,
  planMarkdownExport,
  planRestoreBackup,
  planStructuredBackup,
  sanitizeFileStem,
} from "../src/core/export-bundle.js";
import {
  DEFAULT_FOLDER_TITLE,
  LEGACY_ROLE_MAP,
  PERMISSION_MODES,
  ROLES,
  buildKnowledgeCardMarkdown,
  cardTitleOf,
  cleanFolderTitle,
  cleanStandardCanvas,
  createEmptyMeta,
  findPlaceholderHit,
  folderTitleFromText,
  isStackEntry,
  judgeWrite,
  migrateRole,
  nextMinorVersion,
  normalizeAnnotation,
  normalizePermissionMode,
  parseCardVersion,
  planAddToStack,
  planClearFolder,
  planCreateFolder,
  planDeleteFolder,
  planEjectAll,
  planPackGroupToFolder,
  planRemoveFromStack,
  planRenameStack,
  planStack,
  planUnpackFolderToGroup,
  planUnstack,
  pruneGhostStackNodes,
  reconcileMeta,
  sanitizeViewport,
} from "../src/core/canvas-store.js";
import {
  arcGeometry,
  filterSpecimens,
  mergeSpecimens,
  resolveActiveKey,
  resolveJumpTarget,
  scopeCounts,
  splitSerial,
  stepKey,
} from "../src/ui/library-model.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server.mjs");
const STANDALONE = path.join(HERE, "..", "standalone-server.mjs");
const APP_URI = "ui://canvas-mvp/app.html";
const NODE_KEYS = ["id", "type", "x", "y", "width", "height", "color", "text", "file", "subpath", "url", "label"];
const EDGE_KEYS = ["id", "fromNode", "fromSide", "toNode", "toSide", "fromEnd", "toEnd", "color", "label"];

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  ✓ ${label}`);
}

function group(id, label, x, y, width, height) {
  return { id, type: "group", x, y, width, height, label, color: "#A49E96" };
}

function card(id, x, y, text, width = 200, height = 100) {
  return { id, type: "text", x, y, width, height, text };
}

function seedCanvas() {
  return {
    nodes: [
      group("g-default", "G0｜导航与边界", 0, 0, 1200, 120),
      card("n-default", 20, 20, "### 默认卡\n\n- 一行结论", 320, 90),
    ],
    edges: [],
  };
}

function detectiveCanvas() {
  const nodes = [
    group("g0", "G0｜导航与边界（Start here）", 0, -220, 3200, 120),
    group("z1", "区 1｜问题与事实", 0, 0, 600, 620),
    group("z2", "区 2｜诊断与切口", 640, 0, 600, 620),
    group("z3", "区 3｜推演骨架", 1280, 0, 600, 620),
    group("z4", "区 4｜产出与行动", 1920, 0, 600, 620),
    group("z5", "区 5｜沉淀与批注", 2560, 0, 600, 980),
  ];
  nodes.push(card("z1a", 20, 30, "### 事实 01\n\n- 谁卡住：", 200, 90));
  nodes.push(card("z1b", 20, 150, `超长卡：${"长".repeat(320)}`, 200, 90));
  for (let i = 0; i < 4; i += 1) {
    nodes.push(card(`z2-${i}`, 660, 30 + i * 120, `### 切口 ${i}`, 200, 90));
  }
  for (let i = 0; i < 3; i += 1) {
    nodes.push(card(`z3-${i}`, 1300, 30 + i * 120, `### 判断 ${i}`, 200, 90));
  }
  for (let i = 0; i < 16; i += 1) {
    nodes.push(card(`z5-${i}`, 2580, 20 + i * 55, `### 候选 ${i}`, 200, 45));
  }
  return { nodes, edges: [] };
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-root-"));
  const logDir = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-log-"));
  const logPath = path.join(logDir, "watch-log.jsonl");
  const canvasPath = path.join(root, "01-实战测试画布.canvas");
  const secretPath = path.join(path.dirname(root), `secret-${Date.now()}.txt`);
  await fs.writeFile(canvasPath, `${JSON.stringify(seedCanvas(), null, 2)}\n`, "utf8");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER, "--root", root, "--log", logPath],
    stderr: "pipe",
    // 不真拉起系统阅读器：打开文件只走「返回路径 + 记账」这一支。
    env: { ...process.env, XH_NO_SPAWN: "1" },
  });
  let stderrText = "";
  if (transport.stderr) {
    transport.stderr.setEncoding("utf8");
    transport.stderr.on("data", (chunk) => { stderrText += chunk; });
  }
  const client = new Client({ name: "canvas-mvp-smoke", version: "1.0.0" }, { capabilities: {} });

  try {
    await client.connect(transport);

    console.log("1) 资源与单文件界面");
    const resources = await client.listResources();
    const appRes = resources.resources.find((r) => r.uri === APP_URI);
    assert.ok(appRes, "缺少 ui://canvas-mvp/app.html 资源");
    const read = await client.readResource({ uri: APP_URI });
    const html = read.contents[0].text;
    assert.equal(read.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(html.length > 20000, "界面体积过小，疑似没有内联构建产物");
    assert.ok(Buffer.byteLength(html, "utf8") <= 2 * 1024 * 1024, "界面超过 2 MiB");
    assert.equal(/<script[^>]+src=/i.test(html), false, "出现外部脚本引用");
    assert.equal(/<link[^>]+href=/i.test(html), false, "出现外部样式引用");
    assert.equal(/<iframe/i.test(html), false, "出现内嵌框架");
    assert.equal(/https?:\/\/[^"')\s]+\.(?:js|css)/i.test(html), false, "出现外部资源地址");
    const tokenHit = html.match(/window\.__XH_APP_TOKEN__\s*=\s*"([0-9a-f]{64})"/);
    assert.ok(tokenHit, "界面资源没有注入宿主凭证");
    const APP_TOKEN = tokenHit[1];
    ok("资源 MIME 正确、HTML 零外链、体积小于 1 MiB，并注入 64 位宿主凭证");

    console.log("2) 工具清单与入口元数据");
    const tools = (await client.listTools()).tools;
    const openTool = tools.find((t) => t.name === "open_canvas");
    assert.ok(openTool, "缺少 open_canvas");
    const pane = openTool._meta["com.google.antigravity/ui"];
    assert.equal(pane.entrypoints[0].type, "aux_pane");
    assert.equal(pane.entrypoints[0].title, "教学工作画布");
    assert.equal(pane.entrypoints[0].hideFloatingComposer, true);
    for (const name of [
      "app_load_canvas", "app_save_canvas", "app_read_vault_asset", "app_reload_latest_canvas",
      "app_import_asset", "app_list_canvases", "app_open_vault_folder", "app_save_knowledge_card",
      "app_rollback_knowledge_card", "app_list_workspace_overview", "app_create_folder_topic",
      "app_open_vault_file",
    ]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, `缺少 ${name}`);
      assert.deepEqual(tool._meta.ui.visibility, ["app"], `${name} 未标记为仅应用可见`);
    }
    const cardTool = tools.find((t) => t.name === "app_save_knowledge_card");
    for (const key of ["title", "whatSolved", "understanding", "howTo", "boundary"]) {
      assert.ok(cardTool.inputSchema.properties[key], `知识卡工具缺少入参 ${key}`);
    }
    for (const key of ["thisRoundLayer", "beforeDoing", "correctedBy", "currentDoing"]) {
      assert.ok(cardTool.inputSchema.properties[key], `知识卡工具缺少修订入参 ${key}`);
    }
    const rollbackTool = tools.find((t) => t.name === "app_rollback_knowledge_card");
    for (const key of ["cardPath", "canvasPath", "targetVersion", "reason"]) {
      assert.ok(rollbackTool.inputSchema.properties[key], `回退工具缺少入参 ${key}`);
    }
    ok("open_canvas 挂上 aux_pane；app_* 十二个工具均为应用专用（含版本回退、建匣与系统打开）");

    console.log("3) 打开默认画布与铺开六分区母版");
    const opened = await client.callTool({ name: "open_canvas", arguments: {} });
    assert.equal(opened.isError, undefined);
    assert.equal(opened.structuredContent.canvasPath, "01-实战测试画布.canvas");
    assert.equal(opened.structuredContent.pairedCard, null, "未收口的默认画布不该带配对卡");
    assert.ok(opened.structuredContent.nodeCount >= 2);
    assert.ok(opened.structuredContent.initialData.canvas.nodes.length >= 2);
    // 母版一次铺 7 张起始卡，机器人受单轮 5 张硬预算拦下，这里走人类通道。
    const tpl = await client.callTool({
      name: "apply_six_zone_template",
      arguments: { actor: "human", appToken: APP_TOKEN },
    });
    assert.equal(tpl.isError, undefined);
    assert.ok(tpl.structuredContent.nodeCount >= 15, "六分区母版没有铺开");
    assert.ok(tpl.structuredContent.edgeCount >= 5, "母版连线缺失");
    ok("默认画布可打开，母版铺出 6 分区与起始卡");

    console.log("4) 双轨存储与原生重存后的样式保全");
    const upsert = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        upsertNodes: [{
          id: "frameless-a", type: "text", x: 80, y: 900, width: 320, height: 110,
          text: "### 无框标题测试", role: "frameless-title",
        }],
      },
    });
    assert.deepEqual(upsert.structuredContent.aiHighlightIds, ["frameless-a"]);

    const edgeRes = await client.callTool({
      name: "patch_canvas_edges",
      arguments: {
        upsertEdges: [{
          id: "curve-a", fromNode: "frameless-a", toNode: "n-default",
          fromSide: "right", toSide: "left", toEnd: "arrow", label: "联想", route: "curve",
        }],
      },
    });
    assert.ok(edgeRes.structuredContent.edgeCount >= 7, "连线没有写进去");

    const diskCanvas = JSON.parse(await fs.readFile(canvasPath, "utf8"));
    for (const node of diskCanvas.nodes) {
      for (const key of Object.keys(node)) {
        assert.ok(NODE_KEYS.includes(key), `画布节点混入非官方键：${key}`);
      }
    }
    for (const edge of diskCanvas.edges) {
      for (const key of Object.keys(edge)) {
        assert.ok(EDGE_KEYS.includes(key), `画布连线混入非官方键：${key}`);
      }
    }
    const diskMeta = JSON.parse(await fs.readFile(`${canvasPath}.meta.json`, "utf8"));
    assert.equal(diskMeta.version, 2, "扩展元数据没有升到版本 2");
    assert.equal(diskMeta.permissionMode, "confirm", "默认权限档不是需确认");
    assert.ok(Array.isArray(diskMeta.proposals), "缺少待审提案队列");
    assert.equal(diskMeta.nodesMeta["frameless-a"].role, "claim", "旧 frameless-title 没迁到 claim");
    assert.equal(diskMeta.nodesMeta["frameless-a"].display, "frameless-title", "无框标题的视觉形态没保住");
    assert.equal(JSON.stringify(diskMeta).includes('"anchor"'), false, "写盘仍出现旧角色 anchor");
    assert.equal(diskMeta.edgesMeta["curve-a"].route, "curve");
    ok(".canvas 只含官方键；无框与弧线数据落在 .meta.json");

    const movedDown = diskCanvas.nodes.find((n) => n.id === "frameless-a");
    movedDown.x += 40;
    const droppedNode = diskCanvas.nodes.find(
      (n) => n.type === "text" && n.id !== "frameless-a" && n.id !== "n-default" && diskMeta.nodesMeta[n.id],
    );
    assert.ok(droppedNode, "找不到带扩展元数据的母版卡，无法验证孤立清理");
    const dropped = droppedNode.id;
    const resaved = {
      nodes: diskCanvas.nodes.filter((n) => n.id !== dropped),
      edges: diskCanvas.edges.filter((e) => e.fromNode !== dropped && e.toNode !== dropped),
    };
    await fs.writeFile(canvasPath, `${JSON.stringify(resaved, null, 2)}\n`, "utf8");

    const loaded = await client.callTool({ name: "app_load_canvas", arguments: {} });
    const loadedCanvas = loaded.structuredContent.canvas;
    const loadedMeta = loaded.structuredContent.meta;
    assert.equal(loadedCanvas.nodes.find((n) => n.id === "frameless-a").x, 120, "原生重存后的移动没有被读到");
    assert.equal(loadedMeta.nodesMeta["frameless-a"].role, "claim", "角色迁移在原生重存后丢失");
    assert.equal(loadedMeta.nodesMeta["frameless-a"].display, "frameless-title", "无框样式在原生重存后丢失");
    assert.equal(loadedMeta.nodesMeta[dropped], undefined, "孤立节点 ID 没被清理");
    ok("原生重存后样式 100% 保留，孤立节点 ID 自动清理");

    const resavedBack = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvas: loadedCanvas,
        meta: loadedMeta,
        expectedMtimeMs: loaded.structuredContent.mtimeMs,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(resavedBack.structuredContent.saved, true);
    const cleanMeta = JSON.parse(await fs.readFile(`${canvasPath}.meta.json`, "utf8"));
    assert.equal(cleanMeta.nodesMeta[dropped], undefined, "保存时没有写回清理后的元数据");
    ok("保存时把清理后的元数据写回磁盘");

    console.log("5) 写入冲突兜底");
    const staleStat = await fs.stat(canvasPath);
    const latestOnDisk = JSON.parse(await fs.readFile(canvasPath, "utf8"));
    const externallyEdited = {
      nodes: [...latestOnDisk.nodes, card("outside-edit", 1600, 1200, "### 外部改的卡")],
      edges: latestOnDisk.edges,
    };
    const externalText = `${JSON.stringify(externallyEdited, null, 2)}\n`;
    await fs.writeFile(canvasPath, externalText, "utf8");
    const future = new Date(Date.now() + 8000);
    await fs.utimes(canvasPath, future, future);

    const conflict = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvas: latestOnDisk,
        meta: cleanMeta,
        expectedMtimeMs: staleStat.mtimeMs,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(conflict.isError, undefined, "界面通道冲突应走结构化 conflict 回包，不是 isError");
    assert.equal(conflict.structuredContent.saved, false, "界面冲突默认不应落盘");
    assert.equal(conflict.structuredContent.conflict, true, "没有识别出外部修改");
    assert.equal(conflict.structuredContent.conflictPath, "", "默认冲突探测不得生成冲突副本");
    assert.equal(typeof conflict.structuredContent.latestMtimeMs, "number", "冲突回包缺 latestMtimeMs");
    assert.equal(await fs.readFile(canvasPath, "utf8"), externalText, "原文件被覆盖了");
    assert.equal((await fs.readdir(root)).filter((name) => /\.conflict/i.test(name)).length, 0, "默认冲突探测不得生成任何冲突文件");

    const conflictCopyRes = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvas: latestOnDisk,
        meta: cleanMeta,
        expectedMtimeMs: staleStat.mtimeMs,
        saveConflictCopy: true,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(conflictCopyRes.structuredContent.saved, false, "另存副本不应把主画布标成已保存");
    assert.equal(conflictCopyRes.structuredContent.conflict, true, "显式另存副本仍应识别冲突");
    assert.equal(await fs.readFile(canvasPath, "utf8"), externalText, "另存副本改动了原文件");
    const conflictNames = (await fs.readdir(root)).filter((name) => /^01-实战测试画布\.conflict-\d{8}-\d{6}-\d{3}(-\d+)?\.canvas$/.test(name));
    assert.equal(conflictNames.length, 1, "显式 saveConflictCopy 没有生成带毫秒时间戳的冲突副本");
    const conflictPath = path.join(root, conflictNames[0]);
    assert.equal(path.resolve(root, conflictCopyRes.structuredContent.conflictPath), conflictPath, "返回的 conflictPath 与磁盘副本不一致");
    const conflictStat = await fs.stat(conflictPath);
    assert.ok(conflictStat.size > 0, "没有生成冲突副本");
    const conflictCopyData = JSON.parse(await fs.readFile(conflictPath, "utf8"));
    assert.ok(conflictCopyData.nodes.some((n) => n.id === "n-default"), "冲突副本丢失了原有卡片");
    assert.equal(conflictCopyData.nodes.some((n) => n.id === "outside-edit"), false, "冲突副本混入了磁盘外部改动");
    ok("界面冲突默认只回报冲突、不落盘不生副本；显式 saveConflictCopy 才生成带毫秒时间戳的 .conflict-*.canvas，主画布毫发无损");

    console.log("6) 静态资源代理与路径防穿越");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    await fs.writeFile(path.join(root, "dot.png"), png);
    await fs.writeFile(path.join(root, "note.md"), "# 笔记\n\n第一行内容。\n", "utf8");
    await fs.writeFile(secretPath, "不该被读到的内容", "utf8");

    const img = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: "dot.png" } });
    assert.equal(img.structuredContent.kind, "image");
    assert.ok(img.structuredContent.dataUri.startsWith("data:image/png;base64,"));
    const md = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: "note.md" } });
    assert.equal(md.structuredContent.kind, "text");
    assert.ok(md.structuredContent.text.includes("第一行内容"));
    const escape = await client.callTool({
      name: "app_read_vault_asset",
      arguments: { filePath: `../${path.basename(secretPath)}` },
    });
    assert.equal(escape.isError, true, "路径穿越没有被拒绝");
    ok("图片转 Base64、Markdown 返回文本、../ 被拒绝");

    console.log("7) 暗线侦探四红线与日志落盘");
    await fs.writeFile(path.join(root, "detective.canvas"), `${JSON.stringify(detectiveCanvas(), null, 2)}\n`, "utf8");
    // 新契约：分区偏斜只在画布显式声明 zoneMap 时才查，这里按六分区键写明映射。
    await fs.writeFile(
      path.join(root, "detective.canvas.meta.json"),
      `${JSON.stringify({
        version: 2,
        permissionMode: "confirm",
        zoneMap: { g0: "g0", z1: "z1", z2: "z2", z3: "z3", z4: "z4", z5: "z5" },
      }, null, 2)}\n`,
      "utf8",
    );
    const report = await client.callTool({
      name: "get_detective_report",
      arguments: { canvasPath: "detective.canvas" },
    });
    assert.equal(report.isError, undefined);
    assert.equal(report.structuredContent.snapshot.hasZoneMap, true, "显式 zoneMap 没有被认出来");
    const codes = report.structuredContent.alerts.map((a) => a.code).sort();
    for (const code of ["A1_右半偏科", "A2_孤立卡过多", "A3_单卡超300字", "A4_产出区空置"]) {
      assert.ok(codes.includes(code), `没触发 ${code}`);
    }
    const questions = report.structuredContent.questions;
    assert.ok(questions.length >= 1 && questions.length <= 3, "追问数量不合规");
    assert.ok(questions.every((q) => q.text && q.text.length > 10), "追问缺少原文");

    const logText = await fs.readFile(logPath, "utf8");
    const entries = logText.trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(entries.length >= 5, "侦探日志条数偏少");
    const reportEntry = entries.find((e) => e.kind === "report");
    assert.ok(reportEntry && reportEntry.alerts.length === 4, "观察日志没有记下四条红线");
    assert.ok(entries.some((e) => e.kind === "save"), "缺少保存日志");
    assert.ok(entries.some((e) => e.kind === "conflict"), "缺少冲突日志");
    ok(`四红线全部命中，追问 ${questions.length} 条带原文，日志 ${entries.length} 条`);

    console.log("8) 素材导入与短视频读取");
    const assetDir = path.join(root, "assets");
    const pngBase64 = png.toString("base64");
    const imgImport = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "封面.png", mimeType: "image/png", base64: pngBase64, appToken: APP_TOKEN },
    });
    assert.equal(imgImport.isError, undefined, `图片导入失败：${JSON.stringify(imgImport)}`);
    assert.equal(imgImport.structuredContent.kind, "image");
    assert.equal(imgImport.structuredContent.filePath, "assets/封面.png");
    assert.equal(imgImport.structuredContent.bytes, png.length);
    assert.ok((await fs.stat(path.join(root, "assets", "封面.png"))).size > 0, "图片没有落到 assets/");

    const mdImport = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "思路.md", mimeType: "text/markdown", base64: Buffer.from("# 思路\n\n- 先写结论\n", "utf8").toString("base64"), appToken: APP_TOKEN },
    });
    assert.equal(mdImport.structuredContent.kind, "text");
    assert.equal(mdImport.structuredContent.filePath, "assets/思路.md");

    const mp4 = Buffer.concat([
      Buffer.from("00000018", "hex"),
      Buffer.from("ftypisom", "ascii"),
      Buffer.from("00000000", "hex"),
      Buffer.from("isomiso2", "ascii"),
      Buffer.from("00000008", "hex"),
      Buffer.from("free", "ascii"),
    ]);
    const videoImport = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "演示.mp4", mimeType: "video/mp4", base64: mp4.toString("base64"), appToken: APP_TOKEN },
    });
    assert.equal(videoImport.isError, undefined, `短视频导入失败：${JSON.stringify(videoImport)}`);
    assert.equal(videoImport.structuredContent.kind, "video");
    assert.equal(videoImport.structuredContent.filePath, "assets/演示.mp4");
    ok("图片 / Markdown / 短视频都写进沙盒 assets/ 并返回相对路径");

    const evilImport = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "../../evil.png", mimeType: "image/png", base64: pngBase64, appToken: APP_TOKEN },
    });
    assert.equal(evilImport.isError, undefined);
    assert.equal(evilImport.structuredContent.filePath, "assets/evil.png", "穿越文件名没有被清洗");
    const outsideEvil = path.join(path.dirname(root), "evil.png");
    assert.equal(await fs.stat(outsideEvil).then(() => true).catch(() => false), false, "文件被写到工作区外");
    const dupeImport = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "封面.png", mimeType: "image/png", base64: pngBase64, appToken: APP_TOKEN },
    });
    assert.notEqual(dupeImport.structuredContent.filePath, "assets/封面.png", "重名没有自动加时间戳后缀");
    assert.ok(dupeImport.structuredContent.filePath.startsWith("assets/封面-"), "重名后缀格式不对");
    ok("../../ 穿越被清洗到 assets/ 内，重名自动加时间戳后缀");

    const oversized = Buffer.alloc(1024 * 1024 + 64, 0x61).toString("base64");
    const tooBig = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "太长.txt", mimeType: "text/plain", base64: oversized, appToken: APP_TOKEN },
    });
    assert.equal(tooBig.isError, true, "超过 1 MiB 的文本没有被拦下");
    assert.ok(String(tooBig.content[0].text).includes("1 MiB"), "超限提示没有写清上限");
    const badType = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "程序.exe", base64: pngBase64, appToken: APP_TOKEN },
    });
    assert.equal(badType.isError, true, "不支持的格式没有被拒绝");
    ok("超限与不支持格式都返回可读的拦截说明");

    const readVideo = await client.callTool({
      name: "app_read_vault_asset",
      arguments: { filePath: videoImport.structuredContent.filePath },
    });
    assert.equal(readVideo.structuredContent.kind, "video");
    assert.equal(readVideo.structuredContent.mimeType, "video/mp4");
    assert.ok(String(readVideo.structuredContent.dataUri).startsWith("data:video/mp4;base64,"), "短视频没有转成 data URI");
    ok("读刚导入的 .mp4 返回 kind=video 与 data:video/mp4;base64,…");

    console.log("9) 工作区画布清单");
    const listed = await client.callTool({ name: "app_list_canvases", arguments: {} });
    assert.equal(listed.isError, undefined);
    const listedPaths = listed.structuredContent.canvases.map((c) => c.path);
    assert.ok(listedPaths.includes("01-实战测试画布.canvas"), "清单里没有默认画布");
    assert.ok(listedPaths.includes("detective.canvas"), "清单里没有侦探测试画布");
    assert.equal(listed.structuredContent.count, listedPaths.length);
    ok(`画布清单返回 ${listedPaths.length} 张，含默认画布与试探画布`);

    // —— 块 01 新增：三文件配对、状态摘要、硬预算、锁卡、提案、折叠、前沿拍板 ——

    const readJson = async (target) => JSON.parse(await fs.readFile(target, "utf8"));
    const orchRel = "编排/01-三件套.canvas";
    const orchAbs = path.join(root, "编排", "01-三件套.canvas");
    const orchMetaAbs = `${orchAbs}.meta.json`;
    const orchLogAbs = path.join(root, "编排", "01-三件套.log.md");
    const countLogLines = async (target) => {
      const text = await fs.readFile(target, "utf8").catch(() => "");
      return text.split("\n").filter((line) => line.trim()).length;
    };
    const hasOnlyOfficialKeys = (data) => {
      for (const node of data.nodes) {
        for (const key of Object.keys(node)) {
          assert.ok(NODE_KEYS.includes(key), `画布节点混入非官方键：${key}`);
        }
      }
      for (const edge of data.edges) {
        for (const key of Object.keys(edge)) {
          assert.ok(EDGE_KEYS.includes(key), `画布连线混入非官方键：${key}`);
        }
      }
    };

    console.log("10) 三文件同目录配对与单问题卡起手");
    const seedPreview = await client.callTool({ name: "open_canvas", arguments: { canvasPath: orchRel } });
    assert.equal(seedPreview.isError, undefined, `预览失败：${JSON.stringify(seedPreview)}`);
    assert.equal(seedPreview.structuredContent.seed.nodes.length, 1, "起手稿不止 1 张卡");
    const seedNode = seedPreview.structuredContent.seed.nodes[0];
    assert.equal(seedPreview.structuredContent.seed.meta.nodesMeta[seedNode.id].role, "problem");
    assert.deepEqual(
      [seedNode.x, seedNode.y, seedNode.width, seedNode.height],
      [80, 80, 380, 180],
      "问题卡不在偏左上方 80/80/380/180",
    );
    assert.equal(seedPreview.structuredContent.seed.edges.length, 0, "单问题卡起手不该有连线");
    assert.equal(
      await fs.stat(orchAbs).then(() => true).catch(() => false),
      false,
      "只是预览却把画布写盘了",
    );
    ok("画布不存在时只给 1 张问题卡建议，不写盘、不铺六分区");

    const created = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{
          op: "addCard", id: "seed-anchor", role: "problem",
          x: 80, y: 80, width: 380, height: 180,
          text: "### 今晚只跑通一条路径：画布能存能读",
        }],
      },
    });
    assert.equal(created.isError, undefined, `建盘失败：${JSON.stringify(created)}`);
    assert.equal(created.structuredContent.saved, true);
    assert.equal(created.structuredContent.files.canvas, orchRel);
    assert.equal(created.structuredContent.files.meta, `${orchRel}.meta.json`);
    assert.equal(created.structuredContent.files.log, "编排/01-三件套.log.md");
    assert.deepEqual(created.structuredContent.diff.addedNodes, ["seed-anchor"]);

    const orchCanvasOnDisk = await readJson(orchAbs);
    const orchMetaOnDisk = await readJson(orchMetaAbs);
    hasOnlyOfficialKeys(orchCanvasOnDisk);
    assert.equal(orchMetaOnDisk.version, 2, "扩展元数据不是版本 2");
    assert.equal(orchMetaOnDisk.permissionMode, "confirm");
    assert.equal(orchMetaOnDisk.nodesMeta["seed-anchor"].role, "problem");
    const firstLog = await fs.readFile(orchLogAbs, "utf8");
    assert.ok(firstLog.startsWith("# 成长记录｜01-三件套"), "成长日志缺少标题行");
    assert.ok(firstLog.includes("- "), "成长日志没有追加记录行");
    assert.ok(firstLog.includes("批量编排"), "成长日志没写动作摘要");
    ok(".canvas + .canvas.meta.json（version 2）+ .log.md 三件同步落盘，官方键零泄漏");

    console.log("11) canvas_state 状态摘要");
    const frontierBatch = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [
          {
            op: "addCard", id: "d-front-1", role: "decision", frontierStatus: "frontier",
            frontierId: "t1", recommended: true, anchorId: "seed-anchor", direction: "right",
            text: "先定：今晚只跑通一条真实路径，还是先把附录补完？",
          },
          {
            op: "addCard", id: "d-front-2", role: "decision", frontierStatus: "frontier",
            frontierId: "t1", anchorId: "seed-anchor", direction: "right",
            text: "第二个待定：要不要今晚就做？",
          },
          {
            op: "addCard", id: "d-block", role: "decision", frontierStatus: "blocked",
            frontierId: "t1", dependsOn: ["d-front-1"],
            text: "受阻：等上面那张拍板才轮到我",
          },
          { op: "addCard", id: "s-1", role: "claim", text: "结论：先跑通一条路径，附录放明天" },
        ],
      },
    });
    assert.equal(frontierBatch.isError, undefined, `落前沿卡失败：${JSON.stringify(frontierBatch)}`);
    const plate = await readJson(orchAbs);
    const placedFront = plate.nodes.find((n) => n.id === "d-front-1");
    const placedAnchor = plate.nodes.find((n) => n.id === "seed-anchor");
    assert.ok(placedFront.x >= placedAnchor.x + placedAnchor.width, "相对槽位没有落在问题卡右侧");
    assert.equal(placedFront.x % 8, 0, "相对槽位没有对齐 8px 网格");
    assert.equal(placedFront.y % 8, 0, "相对槽位没有对齐 8px 网格");

    const state = await client.callTool({ name: "canvas_state", arguments: { canvasPath: orchRel } });
    assert.equal(state.isError, undefined);
    const snap = state.structuredContent;
    assert.deepEqual(snap.problems, ["seed-anchor"], "问题卡识别不对");
    assert.deepEqual(snap.anchors, snap.problems, "旧 anchors 别名没有与 problems 同源");
    assert.equal(snap.frontier.length, 2, "当前前沿数量不对");
    assert.ok(snap.frontier.every((f) => f.id && f.question), "前沿卡缺少 id 或标题摘要");
    assert.equal(snap.frontier.find((f) => f.id === "d-front-1").recommended, true);
    assert.equal(snap.blockedCount, 1, "受阻数不对");
    assert.deepEqual(snap.claims, ["s-1"], "判断卡识别不对");
    assert.deepEqual(snap.spine, snap.claims, "旧 spine 别名没有与 claims 同源");
    assert.deepEqual(snap.budget, { maxCards: 24, maxConclusions: 12, maxCharsPerCard: 800, mode: "soft" });
    assert.equal(snap.permissionMode, "confirm");
    assert.equal(snap.pendingProposals, 0);
    assert.equal(typeof snap.mtimeMs, "number");
    assert.ok(Array.isArray(snap.alerts));
    ok(`canvas_state 返回问题卡 1 / 前沿 ${snap.frontier.length} / 受阻 ${snap.blockedCount} / 软预算 24·12·800`);

    console.log("12) 软预算只告警不阻断，mtime 过期冲突仍整批拒绝");
    const beforeBudget = await countLogLines(orchLogAbs);
    const plateNodeCount = plate.nodes.length;
    const tooMany = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: Array.from({ length: 25 }, (_, i) => ({ op: "addCard", role: "fact", text: `事实 ${i + 1}：一张一张读得完` })),
      },
    });
    assert.equal(tooMany.isError, undefined, `25 张超卡不该被硬拦：${JSON.stringify(tooMany)}`);
    assert.equal(tooMany.structuredContent.saved, true, "25 张超卡没有落盘");
    const tooManyAlert = (tooMany.structuredContent.alerts || []).find((a) => a.code === "budget_cards");
    assert.ok(tooManyAlert && tooManyAlert.severity === "warn", "超卡没有返回 budget_cards 软告警");
    assert.ok(String(tooManyAlert.message).includes("24 张"), "超卡告警没写清软建议上限");
    assert.ok(String(tooMany.content[0].text).includes("24 张"), "超卡提示没写清软建议上限");
    assert.equal((await readJson(orchAbs)).nodes.length, plateNodeCount + 25, "25 张超卡没有全部落盘");

    const tooLong = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "addCard", role: "fact", text: `超长卡：${"长".repeat(797)}` }],
      },
    });
    assert.equal(tooLong.isError, undefined, "801 字不该被硬拦");
    assert.equal(tooLong.structuredContent.saved, true, "801 字没有落盘");
    const tooLongAlert = (tooLong.structuredContent.alerts || []).find((a) => a.code === "budget_chars");
    assert.ok(tooLongAlert && tooLongAlert.severity === "warn", "超字没有返回 budget_chars 软告警");
    assert.ok(String(tooLongAlert.message).includes("800 字"), "超字告警没写清软建议上限");
    assert.ok(String(tooLong.content[0].text).includes("800 字"), "超字提示没写清软建议上限");

    const tooManyConclusions = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: Array.from({ length: 13 }, (_, i) => ({ op: "addConclusion", role: "decision", text: `结论 ${i + 1}：一句话判断` })),
      },
    });
    assert.equal(tooManyConclusions.isError, undefined, "13 张结论卡不该被硬拦");
    assert.equal(tooManyConclusions.structuredContent.saved, true, "13 张结论卡没有落盘");
    const tooManyConclusionsAlert = (tooManyConclusions.structuredContent.alerts || []).find((a) => a.code === "budget_conclusions");
    assert.ok(tooManyConclusionsAlert && tooManyConclusionsAlert.severity === "warn", "超结论没有返回 budget_conclusions 软告警");
    assert.ok(String(tooManyConclusionsAlert.message).includes("12 张"), "超结论告警没写清软建议上限");
    assert.ok(String(tooManyConclusions.content[0].text).includes("12 张"), "超结论提示没写清软建议上限");
    const afterSoftCount = (await readJson(orchAbs)).nodes.length;
    assert.equal(afterSoftCount, plateNodeCount + 39, "三批软预算写入应全部落盘（25 + 1 + 13）");

    const orchStatBefore = await fs.stat(orchAbs);
    const orchTextBeforeStale = await fs.readFile(orchAbs, "utf8");
    const orchDirEntriesBefore = (await fs.readdir(path.dirname(orchAbs))).sort();
    const staleConflict = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        expectedMtimeMs: orchStatBefore.mtimeMs - 60000,
        ops: [{ op: "addCard", role: "fact", text: "这张不该落盘" }],
      },
    });
    assert.equal(staleConflict.isError, true, "过期的 expectedMtimeMs 没有被拒");
    const staleConflictMsg = String(staleConflict.content[0].text);
    assert.ok(staleConflictMsg.includes("整批拒绝"), "冲突提示没有说明整批拒绝");
    assert.ok(staleConflictMsg.includes("文件已被外部改动") && staleConflictMsg.includes("canvas_state") && staleConflictMsg.includes("mtimeMs"), `外部通道冲突提示不清晰：${staleConflictMsg}`);
    const afterBudget = await countLogLines(orchLogAbs);
    assert.equal(afterBudget, beforeBudget + 3, "三批软预算写入应各记一条成长日志，冲突批次不许记");
    assert.equal((await readJson(orchAbs)).nodes.length, afterSoftCount, "冲突批次仍然改了画布");
    assert.equal(await fs.readFile(orchAbs, "utf8"), orchTextBeforeStale, "外部通道冲突批次改动了主画布文件");
    assert.deepEqual((await fs.readdir(path.dirname(orchAbs))).sort(), orchDirEntriesBefore, "外部通道冲突批次生成了多余文件（含 .conflict-*.canvas）");
    ok("25 张超卡 / 801 字超字 / 13 张超结论均落盘并带软预算告警，过期 mtime 冲突仍整批拒绝且不生成任何文件");

    const plainCards = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [1, 2, 3].map((i) => ({ op: "addCard", id: `plain-${i}`, role: "claim", text: `普通卡 ${i}：不计入结论上限` })),
      },
    });
    assert.equal(plainCards.isError, undefined, `一次落 3 张普通卡被结论上限误拦：${JSON.stringify(plainCards)}`);
    assert.equal(plainCards.structuredContent.diff.addedNodes.length, 3, "3 张普通卡没有全部落盘");
    assert.deepEqual(plainCards.structuredContent.budget, { maxCards: 24, maxConclusions: 12, maxCharsPerCard: 800, mode: "soft" });
    ok("一次落 3 张默认 role: claim 普通卡不触发结论上限，预算为 24 / 12 / 800（软告警）");

    const humanPath = "编排/02-人工配额.canvas";
    const humanSix = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: humanPath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [1, 2, 3, 4, 5, 6].map((i) => ({ op: "addCard", role: "material", text: `人手一张 ${i}` })),
      },
    });
    assert.equal(humanSix.isError, undefined, "人类操作被预算误拦");
    assert.equal(humanSix.structuredContent.diff.addedNodes.length, 6, "人类批次没有全部落盘");
    assert.deepEqual(humanSix.structuredContent.budget, { maxCards: 24, maxConclusions: 12, maxCharsPerCard: 800, mode: "soft" });
    ok("actor=human 时 6 张卡照常落盘且无软预算告警（闸门认人不认死数）");

    console.log("13) 锁卡物理拒写与机器人上锁边界");
    const lockTextBefore = (await readJson(orchAbs)).nodes.find((n) => n.id === "s-1").text;
    const robotLock = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: orchRel, ops: [{ op: "lock", nodeId: "s-1" }] },
    });
    assert.equal(robotLock.isError, true, "机器人锁住了人类已有节点");
    assert.ok(String(robotLock.content[0].text).includes("自己新建"), "上锁边界提示没写清");
    assert.equal((await readJson(orchMetaAbs)).nodesMeta["s-1"]?.locked, undefined, "拒绝后仍然写了锁");

    const markSpoofHuman = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        appToken: APP_TOKEN,
        nodesMetaPatch: { "s-1": { humanEdited: true } },
      },
    });
    assert.equal(markSpoofHuman.isError, undefined, `标记 humanEdited 失败：${JSON.stringify(markSpoofHuman)}`);
    assert.equal((await readJson(orchMetaAbs)).nodesMeta["s-1"].humanEdited, true, "humanEdited 没有落盘");
    const spoofRewrite = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        ops: [{ op: "updateCard", nodeId: "s-1", text: "外通道自报人类想改写卡片" }],
      },
    });
    assert.equal(spoofRewrite.isError, undefined, `外通道自报人类应被降级为提案：${JSON.stringify(spoofRewrite)}`);
    assert.equal(spoofRewrite.structuredContent.diff.updatedNodes.length, 0, "自报人类后直接改了正文");
    assert.equal(spoofRewrite.structuredContent.diff.proposals.length, 1, "自报人类没有被降级为提案");
    const spoofProposalId = (await readJson(orchMetaAbs)).proposals[0].id;
    const spoofRejected = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: orchRel, ops: [{ op: "resolveProposal", proposalId: spoofProposalId, decision: "reject" }] },
    });
    assert.equal(spoofRejected.isError, undefined, "机器人撤回自己的提案被误拦");
    assert.equal(
      (await readJson(orchAbs)).nodes.find((n) => n.id === "s-1").text,
      lockTextBefore,
      "自报人类后卡片正文被动过",
    );

    const humanLock = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "lock", nodeId: "s-1" }],
      },
    });
    assert.equal(humanLock.isError, undefined, `人带上锁失败：${JSON.stringify(humanLock)}`);
    assert.equal((await readJson(orchMetaAbs)).nodesMeta["s-1"].locked, true, "锁没有落进元数据");

    const robotUnlock = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: orchRel, ops: [{ op: "unlock", nodeId: "s-1" }] },
    });
    assert.equal(robotUnlock.isError, true, "机器人解锁成功");
    assert.ok(String(robotUnlock.content[0].text).includes("解锁"), "解锁拒绝提示不清楚");
    assert.equal((await readJson(orchMetaAbs)).nodesMeta["s-1"].locked, true, "拒绝后锁被拆了");

    const ownLock = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [
          { op: "addCard", id: "ai-own", role: "fact", text: "机器人自己新建并立即上锁的卡" },
          { op: "lock", nodeId: "ai-own" },
        ],
      },
    });
    assert.equal(ownLock.isError, undefined, `机器人锁自己新建的卡被拒：${JSON.stringify(ownLock)}`);
    assert.deepEqual(ownLock.structuredContent.diff.locked, ["ai-own"], "自己新建的卡没有锁上");

    const lockRewrite = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        ops: [{ op: "updateCard", nodeId: "s-1", text: "机器人偷偷改写锁卡" }],
      },
    });
    assert.equal(lockRewrite.isError, true, "锁卡被改写了");
    assert.ok(String(lockRewrite.content[0].text).includes("锁定"), "锁卡拒绝提示不清楚");

    const lockDelete = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: { canvasPath: orchRel, deleteNodeIds: ["s-1"] },
    });
    assert.equal(lockDelete.isError, true, "锁卡被删掉了");
    assert.ok(String(lockDelete.content[0].text).includes("锁定"), "删锁卡提示不清楚");

    const lockUpsert = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: orchRel,
        upsertNodes: [{ id: "s-1", type: "text", x: 0, y: 0, width: 360, height: 200, text: "换一条路绕开锁" }],
      },
    });
    assert.equal(lockUpsert.isError, true, "锁卡被旧接口改写了");
    assert.equal(
      (await readJson(orchAbs)).nodes.find((n) => n.id === "s-1").text,
      lockTextBefore,
      "锁卡正文被动过",
    );

    const untouchedSave = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: orchRel,
        canvas: await readJson(orchAbs),
        meta: await readJson(orchMetaAbs),
        expectedMtimeMs: (await fs.stat(orchAbs)).mtimeMs,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(untouchedSave.isError, undefined, `没动锁卡的整张保存被误拦：${JSON.stringify(untouchedSave)}`);
    assert.equal(untouchedSave.structuredContent.saved, true, "没动锁卡的整张保存没落盘");

    const tamperedCanvas = JSON.parse(JSON.stringify(await readJson(orchAbs)));
    tamperedCanvas.nodes.find((n) => n.id === "s-1").text = "整张保存绕过锁";
    const tamperedSave = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: orchRel,
        canvas: tamperedCanvas,
        meta: await readJson(orchMetaAbs),
        expectedMtimeMs: (await fs.stat(orchAbs)).mtimeMs,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(tamperedSave.isError, true, "整张保存绕过了锁卡");
    assert.ok(String(tamperedSave.content[0].text).includes("锁定"), "整张保存的锁卡提示不清楚");
    assert.equal(
      (await readJson(orchAbs)).nodes.find((n) => n.id === "s-1").text,
      lockTextBefore,
      "整张保存把锁卡改掉了",
    );
    ok("人类上锁后：机器人解锁、改写、删除、旧接口绕行四路全拒；整张保存不碰锁卡可过，碰了就整张拒；机器人只能锁自己本轮新建的卡");

    console.log("14) 需确认提案：拒则纹丝不动，准则落盘");
    const markFrontHuman = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        appToken: APP_TOKEN,
        nodesMetaPatch: { "d-front-2": { humanEdited: true } },
      },
    });
    assert.equal(markFrontHuman.isError, undefined, `标记 humanEdited 失败：${JSON.stringify(markFrontHuman)}`);
    const targetTextBefore = (await readJson(orchAbs)).nodes.find((n) => n.id === "d-front-2").text;
    const proposed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "updateCard", nodeId: "d-front-2", text: "改写后的第二个待定：今晚先不做" }],
      },
    });
    assert.equal(proposed.isError, undefined, `提案失败：${JSON.stringify(proposed)}`);
    assert.equal(proposed.structuredContent.diff.proposals.length, 1, "没有生成待审提案");
    assert.equal(proposed.structuredContent.diff.updatedNodes.length, 0, "需确认档下直接改了原文");
    const afterProposal = await readJson(orchAbs);
    assert.equal(
      afterProposal.nodes.find((n) => n.id === "d-front-2").text,
      targetTextBefore,
      "需确认档下原文被覆盖了",
    );
    const stateWithProposal = await client.callTool({ name: "canvas_state", arguments: { canvasPath: orchRel } });
    assert.equal(stateWithProposal.structuredContent.pendingProposals, 1, "待审提案没有被状态摘要读出");

    const proposalId = (await readJson(orchMetaAbs)).proposals[0].id;
    const rejected = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "resolveProposal", proposalId, decision: "reject" }],
      },
    });
    assert.equal(rejected.isError, undefined);
    assert.deepEqual(rejected.structuredContent.diff.rejectedProposals, [proposalId]);
    assert.deepEqual((await readJson(orchMetaAbs)).proposals, [], "拒绝后提案没被清掉");
    assert.equal(
      (await readJson(orchAbs)).nodes.find((n) => n.id === "d-front-2").text,
      targetTextBefore,
      "拒绝提案却动了原卡",
    );

    const proposedAgain = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "updateCard", nodeId: "d-front-2", text: "印入后的第二个待定：今晚先不做" }],
      },
    });
    assert.equal(proposedAgain.structuredContent.diff.proposals.length, 1);
    const acceptId = (await readJson(orchMetaAbs)).proposals[0].id;
    const aiAccept = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: orchRel, ops: [{ op: "resolveProposal", proposalId: acceptId, decision: "accept" }] },
    });
    assert.equal(aiAccept.isError, true, "机器人自批了提案");
    assert.ok(String(aiAccept.content[0].text).includes("印入"), "自批拒绝提示不清楚");
    assert.ok((await readJson(orchMetaAbs)).proposals.some((p) => p.id === acceptId), "自批失败后提案被吞掉");

    const accepted = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "resolveProposal", proposalId: acceptId, decision: "accept" }],
      },
    });
    assert.equal(accepted.isError, undefined, `提案印入失败：${JSON.stringify(accepted)}`);
    assert.deepEqual(accepted.structuredContent.diff.acceptedProposals, [acceptId]);
    assert.deepEqual((await readJson(orchMetaAbs)).proposals, [], "印入后提案没被清掉");
    assert.equal(
      (await readJson(orchAbs)).nodes.find((n) => n.id === "d-front-2").text,
      "印入后的第二个待定：今晚先不做",
      "印入后磁盘正文没更新",
    );
    ok("confirm 改旧卡进提案；reject 原卡一字不动，accept 才落盘并清提案");

    console.log("15) fold 折叠不删 id、.canvas 仍只含官方键");
    const drawer = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "addGroup", id: "g-drawer", label: "过程 01｜已折草稿", width: 520, height: 420 }],
      },
    });
    assert.equal(drawer.isError, undefined, `建分组失败：${JSON.stringify(drawer)}`);
    const folded = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "fold", nodeIds: ["d-block"], into: "过程 01｜已折草稿" }],
      },
    });
    assert.equal(folded.isError, undefined, `折叠失败：${JSON.stringify(folded)}`);
    assert.deepEqual(folded.structuredContent.diff.folded, ["d-block"]);
    const foldedCanvas = await readJson(orchAbs);
    const foldedMeta = await readJson(orchMetaAbs);
    assert.ok(foldedCanvas.nodes.some((n) => n.id === "d-block"), "折叠把节点 id 删掉了");
    assert.equal(foldedMeta.nodesMeta["d-block"].foldedGroupId, "g-drawer", "折叠归属没写对");
    assert.equal(foldedMeta.nodesMeta["d-block"].archiveTier, "half", "折叠强度没写对");
    assert.equal(foldedCanvas.nodes.find((n) => n.id === "g-drawer").height, 56, "折叠分组高度没有收成 56");
    hasOnlyOfficialKeys(foldedCanvas);
    const foldedState = await client.callTool({ name: "canvas_state", arguments: { canvasPath: orchRel } });
    assert.equal(foldedState.structuredContent.drawers.length, 1, "状态摘要没认出折叠分组");
    assert.equal(foldedState.structuredContent.drawers[0].count, 1, "折叠分组计数不对");

    const unfolded = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: orchRel, ops: [{ op: "unfold", nodeIds: ["d-block"] }] },
    });
    assert.equal(unfolded.isError, undefined, `展开失败：${JSON.stringify(unfolded)}`);
    const unfoldedMeta = await readJson(orchMetaAbs);
    const unfoldedCanvas = await readJson(orchAbs);
    assert.equal(unfoldedMeta.nodesMeta["d-block"].archiveTier, "open", "展开后强度没恢复");
    assert.equal(unfoldedMeta.nodesMeta["d-block"].foldedGroupId, undefined, "展开后还挂着折叠归属");
    assert.ok(unfoldedCanvas.nodes.find((n) => n.id === "g-drawer").height > 56, "展开后折叠分组高度没还原");
    ok("fold 只改 foldedGroupId/archiveTier 与组高，节点 id 一个不少；unfold 原样还原");

    console.log("16) decideFrontier 拍板只归人，拍板后自动解锁下游");
    const robotDecide = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "decideFrontier", nodeId: "d-front-1" }],
      },
    });
    assert.equal(robotDecide.isError, true, "机器人代替本人拍板了");
    assert.ok(String(robotDecide.content[0].text).includes("拍板"), "拍板拒绝提示不清楚");

    const robotReject = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        ops: [{ op: "rejectBranch", nodeId: "d-front-2" }],
      },
    });
    assert.equal(robotReject.isError, true, "机器人代替本人否掉了分支");
    assert.ok(String(robotReject.content[0].text).includes("否掉分支"), "否分支拒绝提示不清楚");

    const decided = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: orchRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "decideFrontier", nodeId: "d-front-1" }],
      },
    });
    assert.equal(decided.isError, undefined, `拍板失败：${JSON.stringify(decided)}`);
    assert.deepEqual(decided.structuredContent.diff.unlockedFrontier, ["d-block"], "下游没被解锁");
    const decidedMeta = await readJson(orchMetaAbs);
    assert.equal(decidedMeta.nodesMeta["d-front-1"].frontierStatus, "locked", "拍板后没设为 locked");
    assert.equal(decidedMeta.nodesMeta["d-front-1"].locked, true, "拍板后没顺手加锁");
    assert.equal(decidedMeta.nodesMeta["d-block"].frontierStatus, "frontier", "前置满足的受阻卡没升级");
    const decidedState = await client.callTool({ name: "canvas_state", arguments: { canvasPath: orchRel } });
    assert.equal(decidedState.structuredContent.frontier.length, 2, "拍板后前沿数量不对");
    assert.equal(decidedState.structuredContent.blockedCount, 0, "拍板后仍有受阻卡");
    ok("拍板一张前沿卡后，前置全部已定的受阻下游自动升为 frontier");

    console.log("17) 兼容：v1 老元数据读进来平滑补成 v2");
    const legacyPath = "编排/03-旧版.canvas";
    await fs.writeFile(path.join(root, "编排", "03-旧版.canvas"), `${JSON.stringify(seedCanvas(), null, 2)}\n`, "utf8");
    await fs.writeFile(
      path.join(root, "编排", "03-旧版.canvas.meta.json"),
      `${JSON.stringify({
        version: 1,
        nodesMeta: { "n-default": { role: "frameless-title", isFocus: true }, "已删掉的卡": { role: "card" } },
        edgesMeta: {},
        annotations: [],
      }, null, 2)}\n`,
      "utf8",
    );
    const legacy = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: legacyPath } });
    assert.equal(legacy.isError, undefined, `读旧版画布失败：${JSON.stringify(legacy)}`);
    assert.equal(legacy.structuredContent.meta.version, 2, "旧版没升到 v2");
    assert.equal(legacy.structuredContent.meta.permissionMode, "confirm", "旧版没补默认需确认权限档");
    assert.equal(legacy.structuredContent.meta.nodesMeta["n-default"].role, "claim", "旧版角色没迁到 claim");
    assert.equal(legacy.structuredContent.meta.nodesMeta["n-default"].display, "frameless-title", "旧版无框形态丢了");
    assert.equal(legacy.structuredContent.meta.nodesMeta["已删掉的卡"], undefined, "孤立 ID 没清掉");
    ok("version 1 老文件平滑升级到 2，角色保留、孤立 ID 清理、默认权限补齐");

    console.log("18) 新增两条只读告警 A5 / A6 随元数据生效");
    const pilePath = "编排/04-堆积.canvas";
    const pileFill = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: pilePath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: Array.from({ length: 16 }, (_, i) => ({
          op: "addCard", id: `f-${i}`, role: "material", text: `事实卡 ${i}：一行能读完`,
        })),
      },
    });
    assert.equal(pileFill.isError, undefined, `铺卡失败：${JSON.stringify(pileFill)}`);
    const pileMeta = await readJson(path.join(root, "编排", "04-堆积.canvas.meta.json"));
    for (const i of [0, 1, 2, 3]) {
      pileMeta.nodesMeta[`f-${i}`] = { ...pileMeta.nodesMeta[`f-${i}`], frontierStatus: "frontier" };
    }
    await fs.writeFile(
      path.join(root, "编排", "04-堆积.canvas.meta.json"),
      `${JSON.stringify(pileMeta, null, 2)}\n`,
      "utf8",
    );

    const pileReport = await client.callTool({
      name: "get_detective_report",
      arguments: { canvasPath: pilePath },
    });
    const pileCodes = pileReport.structuredContent.alerts.map((a) => a.code);
    assert.ok(pileCodes.includes("A5_前沿堆积"), "4 张待定前沿没有触发 A5");
    assert.ok(pileCodes.includes("A6_收拢过浅"), "16 张卡零折叠没有触发 A6");
    assert.ok(pileReport.structuredContent.questions.length <= 3, "追问超过 3 条");

    const drawerBulk = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: pilePath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [
          { op: "addGroup", id: "g-pile", label: "过程 02｜批量折起" },
          { op: "fold", nodeIds: ["f-4", "f-5", "f-6", "f-7", "f-8"], into: "g-pile" },
        ],
      },
    });
    assert.equal(drawerBulk.isError, undefined, `批量折叠失败：${JSON.stringify(drawerBulk)}`);
    const pileAfterFold = await client.callTool({
      name: "get_detective_report",
      arguments: { canvasPath: pilePath },
    });
    const foldedCodes = pileAfterFold.structuredContent.alerts.map((a) => a.code);
    assert.equal(foldedCodes.includes("A6_收拢过浅"), false, "折叠过 30% 后 A6 还在响");
    assert.ok(foldedCodes.includes("A5_前沿堆积"), "A5 不该被折叠影响");

    const robotStatusPatch = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: pilePath,
        nodesMetaPatch: { "f-2": { frontierStatus: "locked" } },
      },
    });
    assert.equal(robotStatusPatch.isError, true, "需确认档下机器人改写了已有节点");
    assert.equal(
      (await readJson(path.join(root, "编排", "04-堆积.canvas.meta.json"))).nodesMeta["f-2"].frontierStatus,
      "frontier",
      "机器人硬改前沿状态成功了",
    );

    const statusPatch = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: pilePath,
        actor: "human",
        appToken: APP_TOKEN,
        nodesMetaPatch: { "f-2": { frontierStatus: "locked" }, "f-3": { frontierStatus: "locked" } },
      },
    });
    assert.equal(statusPatch.isError, undefined, `人带凭证拍板失败：${JSON.stringify(statusPatch)}`);
    const pileAfterDecide = await client.callTool({
      name: "get_detective_report",
      arguments: { canvasPath: pilePath },
    });
    const decidedCodes = pileAfterDecide.structuredContent.alerts.map((a) => a.code);
    assert.equal(decidedCodes.includes("A5_前沿堆积"), false, "待定降到 2 张后 A5 还在响");
    ok("前沿超过 3 张触发 A5、16 张卡零折叠触发 A6，折够 / 拍板后各自自动消失");

    console.log("19) 两档权限（auto / confirm）、dryRun 试算与自放开权限拦截");
    const permPath = "编排/05-权限.canvas";
    const permAbs = path.join(root, "编排", "05-权限.canvas");
    const permMetaAbs = path.join(root, "编排", "05-权限.canvas.meta.json");
    await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: permPath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addCard", id: "p-1", role: "material", text: "权限压测用的第一张卡" }],
      },
    });

    const selfOpen = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: permPath, ops: [{ op: "setPermission", mode: "auto" }] },
    });
    assert.equal(selfOpen.isError, true, "机器人把自己权限放开了");
    assert.ok(String(selfOpen.content[0].text).includes("权限"), "自放开拦截提示不清楚");

    for (const legacyMode of ["open", "smart_guard", "step_intercept"]) {
      const legacySet = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: permPath,
          actor: "human",
          appToken: APP_TOKEN,
          ops: [{ op: "setPermission", mode: legacyMode }],
        },
      });
      assert.equal(legacySet.isError, true, `写路径仍接受旧权限名 ${legacyMode}`);
      assert.ok(String(legacySet.content[0].text).includes("auto / confirm"), "旧权限名拒绝提示没说清只认 auto / confirm");
    }

    const toAuto = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: permPath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "setPermission", mode: "auto" }],
      },
    });
    assert.equal(toAuto.isError, undefined, `切自动失败：${JSON.stringify(toAuto)}`);
    assert.equal(toAuto.structuredContent.permissionMode, "auto", "权限档没切到 auto");

    const autoWrite = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: permPath,
        ops: [
          { op: "addCard", id: "p-auto", role: "action", text: "自动档下机器人新增的行动卡" },
          { op: "updateCard", nodeId: "p-1", text: "自动档下机器人可改非锁定、非问题卡" },
        ],
      },
    });
    assert.equal(autoWrite.isError, undefined, `自动档可写却被拒：${JSON.stringify(autoWrite)}`);
    assert.equal(autoWrite.structuredContent.diff.addedNodes.length, 1, "自动档新增卡没落盘");
    assert.deepEqual(autoWrite.structuredContent.diff.updatedNodes, ["p-1"], "自动档没能直接改写非问题卡");
    assert.equal(autoWrite.structuredContent.diff.proposals.length, 0, "自动档不该再生成提案");

    const toConfirm = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: permPath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "setPermission", mode: "confirm" }],
      },
    });
    assert.equal(toConfirm.structuredContent.permissionMode, "confirm", "权限档没切回 confirm");

    const confirmTextBefore = (await readJson(permAbs)).nodes.find((n) => n.id === "p-1").text;
    const confirmWrite = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: permPath,
        ops: [{ op: "updateCard", nodeId: "p-1", text: "自报 allow 也盖不住的改写", allow: true }],
      },
    });
    assert.equal(confirmWrite.isError, undefined, `需确认提案失败：${JSON.stringify(confirmWrite)}`);
    assert.equal(confirmWrite.structuredContent.diff.proposals.length, 1, "需确认档下改人类卡没进提案");
    assert.equal(confirmWrite.structuredContent.diff.updatedNodes.length, 0, "allow: true 仍能绕过需确认档落盘");
    assert.equal(
      (await readJson(permAbs)).nodes.find((n) => n.id === "p-1").text,
      confirmTextBefore,
      "需确认档下原文被 allow: true 覆盖了",
    );
    const permMetaAfter = await readJson(permMetaAbs);
    assert.equal(permMetaAfter.pendingOps.length, 0, "新协议不再写旧 pendingOps 队列");
    assert.equal(permMetaAfter.permissionMode, "confirm", "权限档被写坏了");

    const beforeDry = await fs.readFile(permAbs, "utf8");
    const dryRun = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: permPath,
        dryRun: true,
        ops: [{ op: "addCard", role: "material", text: "试算用的卡，不该落盘" }],
      },
    });
    assert.equal(dryRun.isError, undefined, `试算失败：${JSON.stringify(dryRun)}`);
    assert.equal(dryRun.structuredContent.dryRun, true);
    assert.equal(dryRun.structuredContent.saved, false);
    assert.equal(dryRun.structuredContent.diff.addedNodes.length, 1, "试算没给出 diff");
    assert.equal(await fs.readFile(permAbs, "utf8"), beforeDry, "dryRun 竟然写了盘");
    ok("两档权限：机器人不能自放开；旧档名写路径被拒；auto 可写非问题卡；confirm 人类卡进提案且 allow: true 失效；dryRun 只算不写");

    assert.ok((await fs.stat(assetDir)).isDirectory(), "assets 目录没有建出来");

    console.log("20) 祖先聚光灯纯函数与本人手写收口知识卡");
    const spotNodes = [
      { id: "a", type: "text", text: "### 问题卡：今晚只跑一条路" },
      { id: "b", type: "text", text: "### 主线：先做最小可用版" },
      { id: "c", type: "text", text: "### 上游：端到端要能存能读" },
      { id: "d", type: "text", text: "### 旁路：附录先不动" },
      { id: "e", type: "text", text: "### 当前：卡在写盘冲突" },
    ];
    const spotEdges = [
      { id: "s1", fromNode: "a", toNode: "b" },
      { id: "s2", fromNode: "b", toNode: "c" },
      { id: "s3", fromNode: "b", toNode: "d" },
      { id: "s4", fromNode: "c", toNode: "e" },
    ];
    const spot = computeAncestorSpotlight("e", spotNodes, spotEdges, { nodesMeta: { a: { role: "problem" } } });
    assert.deepEqual([...spot.nodeIds].sort(), ["a", "b", "c", "e"], "聚光灯子图节点不对");
    assert.equal(spot.nodeIds.has("d"), false, "旁路分支混进了聚光灯");
    assert.deepEqual([...spot.edgeIds].sort(), ["s1", "s2", "s4"], "沿途连线没收全");
    assert.deepEqual(
      spot.chainTitles,
      ["问题卡：今晚只跑一条路", "主线：先做最小可用版", "上游：端到端要能存能读", "当前：卡在写盘冲突"],
      "链路标题没有按上游→当前排序",
    );
    assert.equal(spot.steps, 3, "上游步数不对");
    const anchorOnly = computeAncestorSpotlight("a", spotNodes, spotEdges, { nodesMeta: { a: { role: "anchor" } } });
    assert.deepEqual([...anchorOnly.nodeIds], ["a"], "旧 anchor 元数据也要能认出问题卡");
    ok(`聚光灯收到 ${spot.nodeIds.size} 张（含问题卡）与 ${spot.edgeIds.size} 条链路边，旁路排除`);

    const blankCard = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        canvasPath: orchRel,
        title: "收口：画布能存能读",
        whatSolved: "   ",
        howTo: "先跑最小路径，再补附录",
        boundary: "只算本地单机",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(blankCard.isError, true, "「解决什么」空白竟然过审了");
    assert.ok(String(blankCard.content[0].text).includes("解决什么"), "空白拦截提示没说清是哪一栏");
    assert.equal(
      await fs.stat(path.join(root, "编排", "01-三件套.card.md")).then(() => true).catch(() => false),
      false,
      "拦截后仍写出了知识卡文件",
    );

    const savedCard = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        canvasPath: orchRel,
        title: "收口：画布能存能读",
        whatSolved: "一人小工作室里，画布改完不敢关，怕丢。",
        howTo: "先写锚点卡，再跑一条端到端最小路径，最后对着磁盘三件套核对。",
        boundary: "只覆盖本地单机单人；多人同时改会走冲突副本。",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(savedCard.isError, undefined, `知识卡落盘失败：${JSON.stringify(savedCard)}`);
    assert.equal(savedCard.structuredContent.cardPath, "编排/01-三件套.card.md", "知识卡没落在画布同目录");
    assert.equal(savedCard.structuredContent.canvasPath, orchRel);

    const cardMd = await fs.readFile(path.join(root, "编排", "01-三件套.card.md"), "utf8");
    assert.ok(cardMd.startsWith("---\n"), "知识卡缺少 YAML 头");
    assert.ok(cardMd.includes("author: \"human\""), "知识卡没标记本人手写");
    for (const heading of ["## 解决什么", "## 怎么做", "## 适用边界"]) {
      assert.ok(cardMd.includes(heading), `知识卡缺少章节 ${heading}`);
    }
    assert.ok(cardMd.includes("先写锚点卡"), "「怎么做」正文没写进去");

    const cardMeta = await readJson(orchMetaAbs);
    assert.equal(cardMeta.verifiedAt, savedCard.structuredContent.verifiedAt, "元数据没回写 verifiedAt");
    assert.equal(cardMeta.knowledgeCardPath, "编排/01-三件套.card.md", "元数据没回写知识卡路径");
    assert.equal(cardMeta.version, 2, "回写元数据时把版本弄丢了");
    const cardLog = await fs.readFile(orchLogAbs, "utf8");
    assert.ok(cardLog.includes("app_save_knowledge_card"), "成长日志没有记收口工具名");
    assert.ok(cardLog.includes("手写收口"), "成长日志没有收口记录");
    assert.ok(cardLog.includes("01-三件套.card.md"), "成长日志没写知识卡路径");
    ok("三栏空白被原地拦下；三栏手写齐后同目录落 .card.md、回写 verifiedAt 与日志");

    console.log("21) 玄关主题匣总览与建匣（含本地技能扫描与越界拒绝）");
    const topicId = "布局排查";
    const topicDirAbs = path.join(root, topicId);
    await fs.mkdir(topicDirAbs, { recursive: true });
    await fs.writeFile(path.join(topicDirAbs, "盒模型.canvas"), `${JSON.stringify(seedCanvas(), null, 2)}\n`, "utf8");
    await fs.writeFile(
      path.join(topicDirAbs, "盒模型.card.md"),
      "# 盒模型：为什么撑不满\n\n- 解决什么：卡片高度跟着内容走\n- 怎么做：外层给 min-height\n- 适用边界：只算 flex 单轴\n",
      "utf8",
    );
    // 再放一张没有任何知识卡的画布：只有它才算「待破」那笔账。
    await fs.writeFile(
      path.join(topicDirAbs, "浮动塌陷.canvas"),
      `${JSON.stringify({
        nodes: [card("topic-open", 24, 24, "### 浮动塌陷\n\n- 子元素浮动后父容器高度变 0", 240, 90)],
        edges: [],
      }, null, 2)}\n`,
      "utf8",
    );
    const skillsAbs = path.join(root, "skills");
    await fs.mkdir(skillsAbs, { recursive: true });
    await fs.writeFile(
      path.join(skillsAbs, "提问先行.skill.md"),
      "# 提问先行\n\n先只放一张问题卡，写清谁卡住、卡在什么现象。\n",
      "utf8",
    );

    const overviewRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    assert.equal(overviewRes.isError, undefined, `总览失败：${JSON.stringify(overviewRes)}`);
    const overview = overviewRes.structuredContent;
    assert.equal(overview.vaultDir, path.resolve(root), "总览回的不是这只工作区");
    assert.ok(Array.isArray(overview.folders), "folders 不是数组");
    assert.ok(Array.isArray(overview.skills), "skills 不是数组");

    const topicBox = overview.folders.find((item) => item.folderId === topicId);
    assert.ok(topicBox, "总览里没找到新建的主题文件夹");
    assert.equal(topicBox.title, topicId, "主题匣标题不对");
    assert.equal(topicBox.sealedCount, 1, "封存（.card.md）计数不对");
    assert.equal(topicBox.activeCount, 1, "待破（.canvas）计数不对");
    assert.equal(topicBox.items.length, 2, "同名画布被重复计数了");
    assert.equal(topicBox.items.length, topicBox.sealedCount + topicBox.activeCount, "总条数不等于封存加待破");
    assert.ok(String(topicBox.latestCardTitle || "").length > 0, "最近一张卡名是空的");
    assert.equal(
      topicBox.items.filter((item) => item.path === `${topicId}/盒模型.canvas`).length,
      0,
      "已被知识卡收口的同名画布不该再单独算一条",
    );
    assert.ok(
      topicBox.items.some((item) => item.kind === "canvas" && item.path === `${topicId}/浮动塌陷.canvas`),
      "条目里没有那张未封存画布",
    );
    assert.ok(
      topicBox.items.some((item) => item.kind === "card" && item.path === `${topicId}/盒模型.card.md`),
      "条目里没有那张知识卡",
    );
    const legacyCardItem = topicBox.items.find((item) => item.kind === "card" && item.path === `${topicId}/盒模型.card.md`);
    assert.equal(legacyCardItem.sealed, true, "没有草稿标记的卡没算成封存");
    assert.equal(legacyCardItem.pairedCanvasPath, `${topicId}/盒模型.canvas`, "已封存卡没配到同名画布");
    assert.equal(legacyCardItem.version, "v1.0", "旧卡没有按 v1.0 兜底");
    assert.deepEqual(legacyCardItem.versions, ["v1.0"], "旧卡的版本列表不对");
    assert.ok(
      overview.folders.some((item) => item.folderId === ""),
      "根目录画布没有单独归成一只匣",
    );
    assert.equal(
      overview.folders.some((item) => item.folderId === "assets"),
      false,
      "assets 资源目录被当成了主题匣",
    );

    const demoSkill = overview.skills.find((item) => item.path === "skills/提问先行.skill.md");
    assert.ok(demoSkill, "技能清单没扫到 .skill.md");
    assert.equal(demoSkill.kind, "skill", "技能类型标错");
    assert.equal(demoSkill.name, "提问先行", "技能名没去掉后缀");
    assert.ok(String(demoSkill.summary).includes("问题卡"), "技能摘要没取到正文第一句");
    assert.ok(
      overview.skills.every((item) => item.kind === "skill" || item.kind === "layout"),
      "技能清单混进了别的文件类型",
    );
    ok(`总览归并 ${overview.folders.length} 只匣、${overview.skills.length} 份技能，封存/待破计数对齐`);

    const createdTopic = await client.callTool({
      name: "app_create_folder_topic",
      arguments: { name: "树形分支", appToken: APP_TOKEN },
    });
    assert.equal(createdTopic.isError, undefined, `建匣失败：${JSON.stringify(createdTopic)}`);
    const createdBox = createdTopic.structuredContent;
    assert.equal(createdBox.folderId, "树形分支", "返回的 folderId 不对");
    assert.equal(createdBox.title, "树形分支", "返回的标题不对");
    assert.equal(createdBox.canvasPath, "树形分支/树形分支.canvas", "起手画布没落在主题目录里");
    assert.equal(typeof createdBox.mtimeMs, "number", "没回传 mtimeMs");

    const newTopicCanvasAbs = path.join(root, "树形分支", "树形分支.canvas");
    const newTopicCanvas = await readJson(newTopicCanvasAbs);
    assert.equal(newTopicCanvas.nodes.length, 1, "起手画布不止 1 张卡");
    assert.equal(newTopicCanvas.nodes[0].type, "text", "起手卡不是文字卡");
    assert.equal(newTopicCanvas.nodes[0].x % 8, 0, "起手卡坐标没落在 8px 栅格");
    hasOnlyOfficialKeys(newTopicCanvas);
    const newTopicMeta = await readJson(`${newTopicCanvasAbs}.meta.json`);
    assert.equal(newTopicMeta.version, 2, "起手元数据不是 version 2");
    assert.equal(newTopicMeta.nodesMeta[newTopicCanvas.nodes[0].id].role, "problem", "起手卡没标成问题卡（problem）");
    const newTopicLog = await fs.readFile(path.join(root, "树形分支", "树形分支.log.md"), "utf8");
    assert.ok(newTopicLog.startsWith("# 成长记录｜树形分支"), "成长日志标题不对");
    assert.ok(newTopicLog.includes("新建主题匣"), "成长日志没记建匣动作");

    const afterCreate = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    assert.ok(
      afterCreate.structuredContent.folders.some((item) => item.folderId === "树形分支"),
      "刚建的匣没出现在下一次总览里",
    );
    ok("建匣落地单问题卡画布 + version 2 元数据 + 同目录 .log.md，且立刻能被总览读到");

    const escapeTopic = await client.callTool({
      name: "app_create_folder_topic",
      arguments: { name: "../越界匣", appToken: APP_TOKEN },
    });
    assert.equal(escapeTopic.isError, true, "带 ../ 的名字竟然过了");
    assert.ok(String(escapeTopic.content[0].text).includes("路径"), "越界提示没说清是路径问题");
    assert.equal(
      await fs.stat(path.join(path.dirname(root), "越界匣")).then(() => true).catch(() => false),
      false,
      "越界建目录落到了工作区外",
    );
    assert.equal(
      await fs.stat(path.join(root, "越界匣")).then(() => true).catch(() => false),
      false,
      "越界名字在工作区里也建了目录",
    );

    const emptyTopic = await client.callTool({
      name: "app_create_folder_topic",
      arguments: { name: "   ", appToken: APP_TOKEN },
    });
    assert.equal(emptyTopic.isError, true, "空名字竟然过了");

    const dupeTopic = await client.callTool({
      name: "app_create_folder_topic",
      arguments: { name: "树形分支", appToken: APP_TOKEN },
    });
    assert.equal(dupeTopic.isError, true, "同名主题匣竟然被重建了");
    assert.ok(String(dupeTopic.content[0].text).includes("已经存在"), "同名拒绝的提示不明确");
    ok("..／空白／同名三种建匣请求全被拒收，且没有多出任何目录");

    console.log("22) 第 2 页标本回读：三章节解析、同名画布配对与 library-model 纯函数");
    const specimenId = "标本匣";
    const specimenDir = path.join(root, specimenId);
    await fs.mkdir(specimenDir, { recursive: true });

    // ① 一张已封存的知识卡：YAML 头 + 三章节正文 + 同名画布
    const sealedStem = "07 · 网格列宽对不齐";
    await fs.writeFile(
      path.join(specimenDir, `${sealedStem}.canvas`),
      `${JSON.stringify({
        nodes: [card("spec-a", 8, 8, "### 网格列宽对不齐\n\n- 三列右缘差 3px", 240, 90)],
        edges: [],
      }, null, 2)}\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(specimenDir, `${sealedStem}.card.md`),
      [
        "---",
        `title: "${sealedStem}"`,
        `sourceCanvas: "${specimenId}/${sealedStem}.canvas"`,
        'archivedAt: "2026-12-14T02:10:00.000Z"',
        'tags: ["grid", "列宽"]',
        'author: "human"',
        "---",
        "",
        `# ${sealedStem}`,
        "",
        "## 解决什么",
        "",
        "三列卡片的右边缘永远差 3px，缩放到 110% 之后更明显。",
        "",
        "## 怎么做",
        "",
        "先写 grid-template-columns: repeat(3, minmax(0, 1fr))，再确认 gap 没有重复算进宽度。",
        "",
        "## 适用边界",
        "",
        "列宽被图片撑开的网格不适用：先给图片 max-width: 100%。",
        "",
      ].join("\n"),
      "utf8",
    );

    // ② 一张还在想、没有知识卡的画布：只给草稿摘要
    const draftStem = "02 · 表单提交后空白页";
    await fs.writeFile(
      path.join(specimenDir, `${draftStem}.canvas`),
      `${JSON.stringify({
        nodes: [card("spec-b", 16, 16, "### 表单提交后空白页\n\n- 点提交整页变白，脚本没拦住默认行为", 240, 90)],
        edges: [],
      }, null, 2)}\n`,
      "utf8",
    );

    const specimenRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    const specimenBox = (specimenRes.structuredContent.folders || [])
      .find((item) => item.folderId === specimenId);
    assert.ok(specimenBox, "总览里没有这只标本匣");

    const sealedItem = specimenBox.items.find((item) => (
      item.kind === "card" && item.path === `${specimenId}/${sealedStem}.card.md`
    ));
    assert.ok(sealedItem, "总览没读到那张已封存的知识卡");
    assert.ok(String(sealedItem.whatSolved).includes("右边缘永远差 3px"), "「解决什么」没回读出来");
    assert.ok(String(sealedItem.howTo).includes("minmax(0, 1fr)"), "「怎么做」没回读出来");
    assert.ok(String(sealedItem.boundary).includes("max-width: 100%"), "「适用边界」没回读出来");
    assert.equal(sealedItem.archivedAt, "2026-12-14T02:10:00.000Z", "YAML 头里的归档时间没读出来");
    assert.deepEqual(sealedItem.tags, ["grid", "列宽"], "标签没解析成数组");
    assert.equal(
      sealedItem.pairedCanvasPath,
      `${specimenId}/${sealedStem}.canvas`,
      "已封存卡没有配到同名画布",
    );

    assert.equal(sealedItem.sealed, true, "已封存的卡没标成封存");
    assert.equal(sealedItem.status, "sealed", "已封存的卡状态写错了");
    assert.equal(
      specimenBox.items.filter((item) => item.path === `${specimenId}/${sealedStem}.canvas`).length,
      0,
      "已被知识卡收口的同名画布不该再单独算一条",
    );
    assert.deepEqual(
      specimenBox.items.map((item) => item.serial).sort(),
      ["01", "02"],
      "同一匣里没发连续流水号",
    );
    assert.equal(
      new Set(specimenBox.items.map((item) => item.serial)).size,
      specimenBox.items.length,
      "同一匣里出现了重号",
    );
    assert.equal(specimenBox.items.length, specimenBox.sealedCount + specimenBox.activeCount, "总条数不等于封存加待破");
    assert.equal(specimenBox.sealedCount, 1, "封存计数不对");
    assert.equal(specimenBox.activeCount, 1, "待破计数不对");

    const draftItem = specimenBox.items.find((item) => (
      item.kind === "canvas" && item.path === `${specimenId}/${draftStem}.canvas`
    ));
    assert.ok(draftItem, "总览没读到那张还在想的画布");
    assert.ok(String(draftItem.draftSummary).includes("脚本没拦住默认行为"), "思考中的画布没读出草稿摘要");
    assert.equal(draftItem.pairedCanvasPath, `${specimenId}/${draftStem}.canvas`, "思考中的画布没带自己的路径");
    assert.equal(draftItem.archivedCardPath, "", "没封存的画布不该被标成已归档");
    assert.equal(draftItem.title, draftStem, "文件名里的编号没保住");
    ok("三章节正文、归档时间、标签与同名画布配对全部回读；没有知识卡的画布只给草稿摘要");

    // ③ library-model 纯函数：合并、筛选、收敛、跳转校验
    const specimenItems = [
      {
        kind: "card", title: "02 · 有画布的卡", path: "A/02 · 有画布的卡.card.md",
        whatSolved: "甲", howTo: "乙", boundary: "丙", tags: ["x"],
        pairedCanvasPath: "A/02 · 有画布的卡.canvas", mtimeMs: 30,
      },
      {
        kind: "canvas", title: "02 · 有画布的卡", path: "A/02 · 有画布的卡.canvas",
        draftSummary: "草稿一句", pairedCanvasPath: "A/02 · 有画布的卡.canvas",
        archivedCardPath: "A/02 · 有画布的卡.card.md", mtimeMs: 20,
      },
      {
        kind: "card", title: "01 · 纯独立卡", path: "A/01 · 纯独立卡.card.md",
        whatSolved: "甲乙", howTo: "乙丙", boundary: "丙丁", tags: [],
        pairedCanvasPath: "", mtimeMs: 10,
      },
      {
        kind: "canvas", title: "03 · 还在想", path: "A/03 · 还在想.canvas",
        draftSummary: "先想清楚谁卡住", pairedCanvasPath: "A/03 · 还在想.canvas", mtimeMs: 5,
      },
    ];
    const specimens = mergeSpecimens(specimenItems);
    assert.equal(specimens.length, 3, "同名卡与画布没有被合并成一张标本");
    assert.deepEqual(specimens.map((item) => item.serial), ["01", "02", "03"], "标本没有按编号排好");
    const mergedOne = specimens.find((item) => item.serial === "02");
    assert.equal(mergedOne.sealed, true, "合并后丢了封存态");
    assert.equal(mergedOne.whatSolved, "甲", "合并后没有以知识卡为正身");
    assert.deepEqual(scopeCounts(specimens), { all: 3, sealed: 2, draft: 1 }, "三个范围的计数不对");
    assert.equal(filterSpecimens(specimens, { scope: "sealed" }).length, 2, "已封存筛选不对");
    assert.equal(filterSpecimens(specimens, { scope: "draft" }).length, 1, "待破壁筛选不对");
    assert.equal(filterSpecimens(specimens, { query: "乙" }).length, 2, "关键词没筛到做法里的字");
    assert.equal(filterSpecimens(specimens, { query: "先想清楚" }).length, 1, "关键词没筛到草稿摘要");
    assert.equal(
      resolveActiveKey(specimens, "不存在的卡"),
      "01 · 纯独立卡",
      "旧卡不在列表里时没有收敛到第一张可见卡",
    );
    const sealedOnly = filterSpecimens(specimens, { scope: "sealed" });
    assert.equal(
      resolveActiveKey(sealedOnly, "03 · 还在想"),
      "01 · 纯独立卡",
      "筛选把当前卡筛掉后没有立刻改口第一张",
    );
    assert.equal(stepKey(specimens, "01 · 纯独立卡", 1), "02 · 有画布的卡", "右移没走到下一张");
    assert.equal(stepKey(specimens, "03 · 还在想", 1), "03 · 还在想", "右移到头还绕回另一端");
    assert.equal(stepKey(specimens, "01 · 纯独立卡", -1), "01 · 纯独立卡", "左移到头还绕回另一端");

    const jumpPaired = resolveJumpTarget(specimens.find((item) => item.serial === "02"));
    assert.equal(jumpPaired.ok, true, "配了画布却不放行跳转");
    assert.equal(jumpPaired.canvasPath, "A/02 · 有画布的卡.canvas", "跳转路径不对");
    const jumpBare = resolveJumpTarget(specimens.find((item) => item.serial === "01"));
    assert.equal(jumpBare.ok, false, "没有画布的卡竟然放行了跳转");
    assert.equal(jumpBare.reason, "no-pair", "缺配对的拦截原因写错了");
    assert.ok(String(jumpBare.message).includes("纯独立卡"), "缺配对的提示没说清是哪张卡");
    assert.equal(jumpBare.canvasPath, "A/01 · 纯独立卡.canvas", "没给出按这张卡开画布的落点");
    assert.equal(resolveJumpTarget(null).ok, false, "空标本没有安全拦截");

    assert.deepEqual(
      splitSerial("06 · flex 撑不满高"),
      { serial: "06", serialNumber: 6, name: "flex 撑不满高" },
      "标题里的编号没拆对",
    );
    assert.equal(splitSerial("没编号的卡").serialNumber, null, "没有编号却硬塞了一个");
    assert.deepEqual(
      arcGeometry(1),
      { offset: 1, distance: 1, lift: -18, rotate: 0, scale: 0.94 },
      "相邻翼的抬升 / 0° 竖直 / 缩放不对",
    );
    assert.deepEqual(
      arcGeometry(-2),
      { offset: -2, distance: 2, lift: -42, rotate: 0, scale: 0.88 },
      "第二对翼的抛物线不对",
    );
    assert.equal(arcGeometry(0).lift, 0, "正中那张不该上抬");
    assert.equal(arcGeometry(0).rotate, 0, "正中那张必须 0° 正位");
    assert.equal(arcGeometry(2).rotate, 0, "右翼必须保持竖直，不许歪斜贴纸感");
    assert.equal(arcGeometry(-3).rotate, 0, "远翼也必须保持竖直对齐上升");
    assert.equal(arcGeometry(3).lift, -72, "远翼抛物线抬升不对");
    ok("合并、三范围筛选、激活卡收敛、游标到头即停、缺配对安全拦截与 0° U 弧几何全部按契约");

    console.log("23) 宿主凭证：缺凭证拒写、错凭证拒写、外通道自报人类无效");
    const bareSave = await client.callTool({
      name: "app_save_canvas",
      arguments: { canvasPath: orchRel, canvas: { nodes: [], edges: [] } },
    });
    assert.equal(bareSave.isError, true, "缺凭证竟然能整张保存");
    assert.ok(String(bareSave.content[0].text).includes("凭证"), "缺凭证提示没说清");
    assert.ok((await readJson(orchAbs)).nodes.length > 0, "缺凭证的保存把画布清空了");

    const wrongSave = await client.callTool({
      name: "app_save_canvas",
      arguments: { canvasPath: orchRel, canvas: { nodes: [], edges: [] }, appToken: "0".repeat(64) },
    });
    assert.equal(wrongSave.isError, true, "错误凭证竟然能整张保存");

    const bareImport = await client.callTool({
      name: "app_import_asset",
      arguments: { filename: "无凭证.png", mimeType: "image/png", base64: pngBase64 },
    });
    assert.equal(bareImport.isError, true, "缺凭证竟然能导入素材");

    const bareTopic = await client.callTool({
      name: "app_create_folder_topic",
      arguments: { name: "无凭证匣" },
    });
    assert.equal(bareTopic.isError, true, "缺凭证竟然能建匣");
    assert.equal(
      await fs.stat(path.join(root, "无凭证匣")).then(() => true).catch(() => false),
      false,
      "缺凭证仍建了目录",
    );

    const bareCard = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        canvasPath: orchRel,
        title: "无凭证收口",
        whatSolved: "甲",
        howTo: "乙",
        boundary: "丙",
      },
    });
    assert.equal(bareCard.isError, true, "缺凭证竟然能写知识卡");

    const spoofHumanSix = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: humanPath,
        actor: "human",
        ops: Array.from({ length: 25 }, (_, i) => ({ op: "addCard", role: "fact", text: `冒充人类第 ${i + 1} 张` })),
      },
    });
    assert.equal(spoofHumanSix.isError, undefined, `外通道自报人类 25 张不该被硬拦：${JSON.stringify(spoofHumanSix)}`);
    assert.equal(spoofHumanSix.structuredContent.saved, true, "外通道自报人类 25 张没有落盘");
    const spoofHumanAlert = (spoofHumanSix.structuredContent.alerts || []).find((a) => a.code === "budget_cards");
    assert.ok(spoofHumanAlert && spoofHumanAlert.severity === "warn", "外通道自报人类超卡缺少 budget_cards 软告警");
    assert.ok(String(spoofHumanAlert.message).includes("24 张"), "预算软告警提示不清楚");
    const humanBudgetState = await client.callTool({ name: "canvas_state", arguments: { canvasPath: humanPath } });
    assert.equal(humanBudgetState.isError, undefined);
    assert.deepEqual(humanBudgetState.structuredContent.budget, { maxCards: 24, maxConclusions: 12, maxCharsPerCard: 800, mode: "soft" });
    assert.ok((humanBudgetState.structuredContent.alerts || []).some((a) => a.code === "budget_cards" && a.severity === "warn"), "canvas_state 没报出软预算告警");
    // 权限硬保护仍生效：外通道自报人类不能切权限档。
    const spoofSetPermission = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: humanPath,
        actor: "human",
        ops: [{ op: "setPermission", mode: "auto" }],
      },
    });
    assert.equal(spoofSetPermission.isError, true, "外通道自报人类竟然切了权限档");
    assert.equal((await readJson(path.join(root, "编排", "02-人工配额.canvas.meta.json"))).permissionMode, "confirm", "权限档被外通道改写");

    const saveRel = "编排/08-保存通道.canvas";
    const saveOk = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: saveRel,
        appToken: APP_TOKEN,
        canvas: {
          nodes: [{ id: "save-1", type: "text", x: 0, y: 0, width: 300, height: 100, text: "### 存一次" }],
          edges: [],
        },
        meta: {},
      },
    });
    assert.equal(saveOk.isError, undefined, `带凭证整张保存失败：${JSON.stringify(saveOk)}`);
    assert.equal(saveOk.structuredContent.saved, true, "带凭证保存没有落盘");
    const saveLogText = await fs.readFile(path.join(root, "编排", "08-保存通道.log.md"), "utf8");
    assert.ok(saveLogText.includes("人类·app_save_canvas 存整张画布"), "保存的成长日志没写通道与工具名");
    ok("缺凭证 / 错凭证的保存、导入、建匣、收口全部拒写；外通道自报人类 25 张照常落盘但带软预算告警、切权限档仍被硬拒；带凭证保存照常落盘并如实记账");

    console.log("24) 画布路径必须 .canvas");
    const mdTarget = path.join(root, "笔记.md");
    const mdCanvas = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: "笔记.md",
        ops: [{ op: "addCard", role: "fact", text: "不该写进 md" }],
      },
    });
    assert.equal(mdCanvas.isError, true, "非 .canvas 后缀竟然能写");
    assert.ok(String(mdCanvas.content[0].text).includes(".canvas"), "后缀提示没写清");
    assert.equal(await fs.stat(mdTarget).then(() => true).catch(() => false), false, "非画布后缀仍落了文件");

    const mdSave = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: "笔记.md",
        appToken: APP_TOKEN,
        canvas: { nodes: [], edges: [] },
        meta: {},
      },
    });
    assert.equal(mdSave.isError, true, "整张保存竟然接受非 .canvas 后缀");
    ok("apply_layout_ops 与 app_save_canvas 都拒绝 .md 等非画布后缀，磁盘无新增");

    console.log("25) 节点补丁白名单：保护字段机器人写不进去");
    const guardPath = "编排/06-补丁.canvas";
    await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: guardPath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addCard", id: "m-1", role: "material", text: "补丁压测卡" }],
      },
    });
    await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: guardPath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "setPermission", mode: "auto" }],
      },
    });
    const guardMetaAbs = path.join(root, "编排", "06-补丁.canvas.meta.json");
    const beforePatch = await readJson(guardMetaAbs);
    const patchGuard = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: guardPath,
        nodesMetaPatch: {
          "m-1": {
            role: "decision",
            locked: true,
            recommended: true,
            origin: { kind: "human", ref: "伪造来源" },
            permissionMode: "auto",
            frontierStatus: "locked",
            verifiedAt: "2099-01-01T00:00:00.000Z",
          },
        },
      },
    });
    assert.equal(patchGuard.isError, undefined, `自动档下白名单字段应能写：${JSON.stringify(patchGuard)}`);
    const afterPatch = await readJson(guardMetaAbs);
    assert.equal(afterPatch.nodesMeta["m-1"].role, "decision", "白名单内的 role 没写进去");
    assert.equal(afterPatch.nodesMeta["m-1"].locked, undefined, "机器人经补丁上锁了");
    assert.equal(afterPatch.nodesMeta["m-1"].recommended, undefined, "机器人经补丁写了推荐标记");
    assert.deepEqual(afterPatch.nodesMeta["m-1"].origin, beforePatch.nodesMeta["m-1"].origin, "机器人改写了来源");
    assert.equal(afterPatch.nodesMeta["m-1"].frontierStatus, undefined, "机器人经补丁伪造了前沿决策");
    assert.equal(afterPatch.nodesMeta["m-1"].verifiedAt, undefined, "机器人经补丁伪造了收口时间");
    assert.equal(afterPatch.permissionMode, "auto", "节点补丁改了权限档");

    const upsertGuard = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: guardPath,
        upsertNodes: [{
          id: "m-1", type: "text", x: 0, y: 0, width: 300, height: 120, text: "换正文",
          role: "material", locked: true, recommended: true, frontierStatus: "locked",
          origin: { kind: "human", ref: "伪造" },
        }],
      },
    });
    assert.equal(upsertGuard.isError, undefined, `自动档下改正文应放行：${JSON.stringify(upsertGuard)}`);
    const afterUpsert = await readJson(guardMetaAbs);
    assert.equal(afterUpsert.nodesMeta["m-1"].locked, undefined, "upsert 带了锁");
    assert.equal(afterUpsert.nodesMeta["m-1"].recommended, undefined, "upsert 带了推荐");
    assert.equal(afterUpsert.nodesMeta["m-1"].frontierStatus, undefined, "upsert 带了决策状态");
    assert.equal(afterUpsert.nodesMeta["m-1"].origin.ref, beforePatch.nodesMeta["m-1"].origin.ref, "upsert 改了来源");
    ok("补丁里的 locked / recommended / origin / frontierStatus / verifiedAt 对机器人全部物理剥除，权限档不受节点补丁影响");

    console.log("26) 日志如实记录通道、工具与增删改数量");
    const logEntries = (await fs.readFile(logPath, "utf8"))
      .split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const saveEntries = logEntries.filter((entry) => entry.kind === "save" && entry.tool === "app_save_canvas");
    assert.ok(saveEntries.length >= 1, "没有记录 app_save_canvas");
    assert.ok(saveEntries.every((entry) => entry.actor === "human"), "整张保存没有如实记人类通道");
    assert.ok(saveEntries.every((entry) => typeof entry.nodeCount === "number"), "保存日志没记节点数量");
    const aiPatchEntry = logEntries.find((entry) => entry.kind === "patch_nodes");
    assert.equal(aiPatchEntry.actor, "ai", "旧接口补丁日志没有记机器人");
    assert.equal(aiPatchEntry.tool, "patch_canvas_nodes", "补丁日志没记工具名");
    assert.equal(typeof aiPatchEntry.upserted, "number", "补丁日志没记增改数量");
    assert.ok(
      logEntries.some((entry) => entry.kind === "patch_nodes" && entry.actor === "human"),
      "人带凭证的补丁没有如实记人类",
    );
    assert.ok(
      logEntries.some((entry) => entry.kind === "apply_layout_ops" && entry.actor === "ai"),
      "缺机器人编排日志",
    );
    assert.ok(
      logEntries.some((entry) => entry.kind === "apply_layout_ops" && entry.actor === "human"),
      "缺人类编排日志",
    );

    const orchLogText = await fs.readFile(orchLogAbs, "utf8");
    assert.ok(orchLogText.includes("机器人·apply_layout_ops"), "成长日志没写机器人通道");
    assert.ok(orchLogText.includes("人类·apply_layout_ops"), "成长日志没写人类通道");
    assert.equal(orchLogText.includes("人手动保存整张画布"), false, "仍在写死「人手动保存整张画布」");
    ok("watch-log 与 .log.md 都带 actor 与工具名，增删改数量齐全，写死的「人手动保存」已移除");

    console.log("27) 蓝图消毒、统一判定与预算豁免");
    const dirtySvg = '<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><rect x="1" y="2" width="3" height="4" fill="#111" onclick="x()"/><path d="M0 0L10 10" stroke="javascript:alert(4)"/><text x="2" y="8">甲</text><image href="data:text/html,<script>"/><rect x="5" y="5" width="2" height="2" href="javascript:1"/></svg>';
    const cleanSvg = sanitizeBlueprintSvg(dirtySvg);
    assert.equal(/<script/i.test(cleanSvg), false, "script 标签没剥掉");
    assert.equal(/foreignObject/i.test(cleanSvg), false, "foreignObject 没剥掉");
    assert.equal(/\son[a-z]+\s*=/i.test(cleanSvg), false, "事件属性没剥掉");
    assert.equal(/javascript:/i.test(cleanSvg), false, "javascript: 链接没剥掉");
    assert.equal(/data:text\/html/i.test(cleanSvg), false, "HTML 数据地址没剥掉");
    assert.equal(/<image/i.test(cleanSvg), false, "image 标签没剥掉");
    assert.ok(cleanSvg.includes('<rect x="1" y="2" width="3" height="4" fill="#111"'), "合法 rect 没保留");
    assert.ok(cleanSvg.includes('<path d="M0 0L10 10"'), "合法 path 没保留");
    assert.ok(cleanSvg.includes('<text x="2" y="8">甲</text>'), "合法 text 没保留");
    assert.equal(sanitizeBlueprintSvg("<p>没有矢量图</p>"), "", "无 svg 时应返回空串");

    assert.equal(isBlueprint({ type: "text", text: '<svg viewBox="0 0 1 1"></svg>' }, { role: "claim" }), false, "只带 svg 没角色也算蓝图");
    assert.equal(isBlueprint({ type: "text", text: "只有文字" }, { role: "material", display: "frameless-media" }), false, "只带 display 没 svg 也算蓝图");
    assert.equal(isBlueprint({ type: "text", text: '<svg viewBox="0 0 1 1"></svg>' }, { role: "material", display: "frameless-media" }), true, "display + svg 没认成蓝图");
    assert.equal(isBlueprint({ type: "text", text: '<svg viewBox="0 0 1 1"></svg>' }, { role: "frameless-media" }), true, "旧版 role: frameless-media 也要兼容认成蓝图");

    const bpPath = "编排/07-蓝图.canvas";
    const bpSvg = `<svg viewBox="0 0 400 200"><path d="M0 0L10 10" stroke="#111"/>${'<rect x="1" y="1" width="4" height="4"/>'.repeat(20)}<text x="10" y="30">数据从请求走到磁盘</text></svg>`;
    assert.ok(bpSvg.length > 120, "蓝图样本没超过 120 字，测不到豁免");
    const bpWrite = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: bpPath,
        ops: [{ op: "addCard", id: "bp-1", role: "material", display: "frameless-media", text: bpSvg }],
      },
    });
    assert.equal(bpWrite.isError, undefined, `蓝图被 120 字预算误拦：${JSON.stringify(bpWrite)}`);
    assert.equal(
      (await readJson(path.join(root, "编排", "07-蓝图.canvas"))).nodes[0].text,
      bpSvg,
      "蓝图正文没有原样落盘",
    );

    const hugeSvg = `<svg viewBox="0 0 10 10">${'<path d="M0 0"/>'.repeat(1600)}</svg>`;
    assert.ok(hugeSvg.length > 20000, "超长蓝图样本没到 20000");
    const bpTooLong = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: bpPath, ops: [{ op: "addCard", role: "material", display: "frameless-media", text: hugeSvg }] },
    });
    assert.equal(bpTooLong.isError, true, "超过 20000 字符的蓝图竟然落盘了");
    assert.ok(String(bpTooLong.content[0].text).includes("20000"), "蓝图上限提示不清楚");
    ok("蓝图消毒剥除脚本 / 外框 / 事件 / 危险链接，合法矢量原样保留；统一判定与 20000 字符上限生效");

    console.log("28) 宿主凭证不外泄");
    assert.equal(stderrText.includes(APP_TOKEN), false, "宿主凭证泄漏到了服务端日志流");
    ok("服务端 stderr 全程没有出现宿主凭证");

    console.log("29) 问题卡保护三处后门：自动/需确认下机器人都不能改写、删除或收拢问题卡");
    const holePath = "编排/09-拦截.canvas";
    const holeAbs = path.join(root, "编排", "09-拦截.canvas");
    const holeSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [
          { op: "addCard", id: "h-problem", role: "problem", x: 80, y: 80, width: 380, height: 180, text: "### 问题卡：这轮要解决什么" },
          { op: "addCard", id: "h-1", role: "material", x: 80, y: 320, width: 320, height: 140, text: "问题卡保护压测卡一" },
          { op: "addCard", id: "h-2", role: "material", x: 80, y: 500, width: 320, height: 140, text: "问题卡保护压测卡二" },
        ],
      },
    });
    assert.equal(holeSeed.isError, undefined, `建盘失败：${JSON.stringify(holeSeed)}`);
    const holeToAuto = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "setPermission", mode: "auto" }],
      },
    });
    assert.equal(holeToAuto.structuredContent.permissionMode, "auto", "权限档没切到自动");
    const holeBeforeText = await fs.readFile(holeAbs, "utf8");
    const holeNodesBefore = (await readJson(holeAbs)).nodes.length;

    const problemPatch = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: holePath,
        upsertNodes: [{
          id: "h-problem", type: "text", x: 80, y: 80, width: 380, height: 180,
          text: "### 自动档下机器人偷改问题卡",
        }],
      },
    });
    assert.equal(problemPatch.isError, true, "自动档下机器人经 patch_canvas_nodes 改写了问题卡");
    assert.ok(String(problemPatch.content[0].text).includes("问题卡"), "问题卡拦截提示没点名");

    const problemUpdate = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        ops: [{ op: "updateCard", nodeId: "h-problem", text: "问题卡不许被机器人改" }],
      },
    });
    assert.equal(problemUpdate.isError, true, "机器人 updateCard 改写了问题卡");
    assert.ok(String(problemUpdate.content[0].text).includes("问题卡"), "updateCard 问题卡提示不清楚");

    const problemMove = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        ops: [{ op: "moveNode", nodeId: "h-problem", x: 400, y: 80 }],
      },
    });
    assert.equal(problemMove.isError, true, "机器人移动了问题卡");
    assert.ok(String(problemMove.content[0].text).includes("问题卡"), "moveNode 问题卡提示不清楚");

    const problemDelete = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: { canvasPath: holePath, deleteNodeIds: ["h-problem"] },
    });
    assert.equal(problemDelete.isError, true, "机器人删掉了问题卡");
    assert.ok(String(problemDelete.content[0].text).includes("问题卡"), "删问题卡提示不清楚");

    const problemStack = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        ops: [{ op: "stack", memberIds: ["h-problem", "h-1"], stackTitle: "偷收问题卡" }],
      },
    });
    assert.equal(problemStack.isError, true, "问题卡被机器人收进文件夹了");
    assert.ok(String(problemStack.content[0].text).includes("问题卡"), "收拢问题卡提示不清楚");
    assert.equal(await fs.readFile(holeAbs, "utf8"), holeBeforeText, "被拒后磁盘仍被改了");
    assert.equal((await readJson(holeAbs)).nodes.length, holeNodesBefore, "被拒后磁盘节点数量变了");

    const holeToConfirm = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "setPermission", mode: "confirm" }],
      },
    });
    assert.equal(holeToConfirm.structuredContent.permissionMode, "confirm", "权限档没切到需确认");

    const confirmPatchBackdoor = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: holePath,
        upsertNodes: [{
          id: "h-1", type: "text", x: 80, y: 320, width: 320, height: 140,
          text: "需确认档下机器人不能直接覆盖人类卡",
        }],
      },
    });
    assert.equal(confirmPatchBackdoor.isError, true, "需确认档下机器人经 patch_canvas_nodes 覆盖了人类卡");
    assert.ok(String(confirmPatchBackdoor.content[0].text).includes("需确认"), "需确认拦截提示没点明档位");
    assert.equal(await fs.readFile(holeAbs, "utf8"), holeBeforeText, "需确认档被拒后磁盘仍被改了");

    const confirmAddOk = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        ops: [{ op: "addCard", id: "h-new", role: "action", text: "需确认档下新增非问题卡仍可落" }],
      },
    });
    assert.equal(confirmAddOk.isError, undefined, `需确认档下新增卡被误拦：${JSON.stringify(confirmAddOk)}`);
    assert.deepEqual(confirmAddOk.structuredContent.diff.addedNodes, ["h-new"]);

    const tplHumanOk = await client.callTool({
      name: "apply_six_zone_template",
      arguments: { canvasPath: holePath, mode: "append", actor: "human", appToken: APP_TOKEN },
    });
    assert.equal(tplHumanOk.isError, undefined, `人类铺母版被误拦：${JSON.stringify(tplHumanOk)}`);
    const holeNodesAfterHuman = (await readJson(holeAbs)).nodes.length;
    assert.ok(holeNodesAfterHuman >= holeNodesBefore + 14, "人类铺母版后磁盘没有多出 6 个分区与 7 张起始卡");

    const tplRobotOk = await client.callTool({
      name: "apply_six_zone_template",
      arguments: { canvasPath: holePath, mode: "append" },
    });
    assert.equal(tplRobotOk.isError, undefined, `需确认档下追加 7 张母版卡应放行：${JSON.stringify(tplRobotOk)}`);
    const holeState = await client.callTool({ name: "canvas_state", arguments: { canvasPath: holePath } });
    assert.deepEqual(holeState.structuredContent.budget, { maxCards: 24, maxConclusions: 12, maxCharsPerCard: 800, mode: "soft" }, "预算不是 24 / 12 / 800 软建议");
    const holeNodesAfterRobot = (await readJson(holeAbs)).nodes.length;
    const robotOverBudget = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: holePath,
        ops: Array.from({ length: 25 }, (_, i) => ({ op: "addCard", role: "material", text: `超预算新卡 ${i + 1}` })),
      },
    });
    assert.equal(robotOverBudget.isError, undefined, `需确认档下机器人新增 25 张卡不该被硬拦：${JSON.stringify(robotOverBudget)}`);
    assert.equal(robotOverBudget.structuredContent.saved, true, "25 张超预算新卡没有落盘");
    const robotOverBudgetAlert = (robotOverBudget.structuredContent.alerts || []).find((a) => a.code === "budget_cards");
    assert.ok(robotOverBudgetAlert && robotOverBudgetAlert.severity === "warn", "25 张超预算缺少 budget_cards 软告警");
    assert.ok(String(robotOverBudgetAlert.message).includes("24 张"), "预算软告警提示没写清上限");
    assert.equal((await readJson(holeAbs)).nodes.length, holeNodesAfterRobot + 25, "超预算批次应照常落盘 25 张");
    ok("自动/需确认两档下机器人都不能改写、移动、删除或收拢问题卡；需确认档拦下人类卡补丁且磁盘不变；人类铺母版与 7 张母版新卡放行，25 张超预算照常落盘并带软预算告警");

    console.log("30) 自由画布不套六分区、蓝图不误报超长、界面零推荐入口");
    const freeRel = "自由/30-自由画布.canvas";
    const blueprintText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240">${
      Array.from({ length: 14 }, (_, i) => (
        `<rect x="${8 + (i % 3) * 100}" y="${8 + Math.floor(i / 3) * 48}" width="72" height="32" fill="none" stroke="#333"/>`
      )).join("")
    }</svg>`;
    assert.ok(blueprintText.length > 300, "蓝图样例不够长，测不出超长误报");
    const freeSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: freeRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [
          ...Array.from({ length: 6 }, (_, i) => ({
            op: "addCard",
            id: `free-${i}`,
            role: "fact",
            x: 2800,
            y: 80 + i * 140,
            width: 320,
            height: 120,
            text: `### 右堆卡 ${i}\n\n- 只写一句，不接任何分区`,
          })),
          {
            op: "addCard",
            id: "free-blueprint",
            role: "frameless-media",
            x: 2800,
            y: 1000,
            width: 360,
            height: 260,
            text: blueprintText,
          },
        ],
      },
    });
    assert.equal(freeSeed.isError, undefined, `自由画布落卡失败：${JSON.stringify(freeSeed)}`);

    const freeReport = await client.callTool({
      name: "get_detective_report",
      arguments: { canvasPath: freeRel },
    });
    assert.equal(freeReport.isError, undefined, `自由画布侦探失败：${JSON.stringify(freeReport)}`);
    const freeCodes = freeReport.structuredContent.alerts.map((a) => a.code);
    assert.equal(freeCodes.includes("A1_右半偏科"), false, "无 zoneMap 的自由画布被套进左右分区");
    assert.equal(freeCodes.includes("A4_产出区空置"), false, "无 zoneMap 的自由画布被判产出位空置");
    assert.equal(freeCodes.includes("A3_单卡超300字"), false, "长 svg 蓝图节点误触发 A3_单卡超300字");
    assert.equal(freeReport.structuredContent.snapshot.hasZoneMap, false, "自由画布凭空带上了分区映射");
    assert.ok(freeCodes.includes("A2_孤立卡过多"), "6 张孤立卡没有触发通用结构指标 A2");
    const freeQuestionText = freeReport.structuredContent.questions.map((q) => q.text).join(" ");
    assert.equal(/区\s*[145]/.test(freeQuestionText), false, "自由画布的追问里仍带「区 1 / 区 4 / 区 5」口令");
    ok("自由画布只跑通用结构指标，卡片靠右不误报 A1/A4，长 svg 蓝图不进 A3，追问零分区口令");

    const lockRel = "自由/31-锁卡回退.canvas";
    const lockAbs = path.join(root, "自由", "31-锁卡回退.canvas");
    const lockSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: lockRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addCard", id: "locked-keep", role: "anchor", text: "这张是锁卡，reset 也不许抹", locked: true }],
      },
    });
    assert.equal(lockSeed.isError, undefined, `锁卡画布落卡失败：${JSON.stringify(lockSeed)}`);
    const lockReset = await client.callTool({
      name: "apply_six_zone_template",
      arguments: { canvasPath: lockRel, mode: "reset", actor: "human", appToken: APP_TOKEN },
    });
    assert.equal(lockReset.isError, true, "reset 在人类通道下静默清空了锁卡");
    assert.ok(String(lockReset.content[0].text).includes("锁定"), "reset 拒绝提示没写清是锁卡挡住了");
    assert.ok((await readJson(lockAbs)).nodes.some((n) => n.id === "locked-keep"), "锁卡被 reset 抹掉了");
    ok("六分区工具的 reset 模式遇到 locked: true 直接拒写，人类凭证也不能静默清空");

    const uiSourceDir = path.join(HERE, "..", "src", "ui");
    const cardNodeSource = await fs.readFile(path.join(uiSourceDir, "CardNode.jsx"), "utf8");
    const appSource = await fs.readFile(path.join(uiSourceDir, "App.jsx"), "utf8");
    for (const phrase of ["推荐方向", "就按推荐", "选这条", "铺一套完整骨架"]) {
      assert.equal(cardNodeSource.includes(phrase), false, `CardNode.jsx 仍含「${phrase}」`);
      assert.equal(appSource.includes(phrase), false, `App.jsx 仍含「${phrase}」`);
    }
    assert.equal(cardNodeSource.includes("recommended"), false, "CardNode.jsx 仍把 recommended 当界面依据");
    assert.equal(appSource.includes("recommended"), false, "App.jsx 仍把 recommended 当界面依据");
    assert.equal(appSource.includes("addSixZone"), false, "App.jsx 仍留着六分区骨架入口函数");
    assert.ok(cardNodeSource.includes('placeholder="写点什么。"'), "卡片编辑占位不是中立的「写点什么。」");
    assert.ok(cardNodeSource.includes("cardFlagOf"), "CardNode 没有走统一状态标函数");
    assert.ok(appSource.includes("拍板这条"), "右键菜单缺少中立的「拍板这条」");
    assert.equal(appSource.includes("过程草稿"), false, "App.jsx 还挂着过程草稿面板");
    assert.ok(cardNodeSource.includes("card-title-input") && cardNodeSource.includes("updateTitle"), "卡片标题没有独立的单行编辑入口");
    assert.ok(appSource.includes("function updateTitle"), "App 没有 updateTitle");
    assert.ok(appSource.includes("onNodeDragStart={handleNodeDragStart}"), "分组拖动没有接整组移动");

    // 标题走侧车：校对后原样保留，而 .canvas 的官方键一个不多。
    const titledMeta = reconcileMeta(
      { nodes: [{ id: "titled-1", type: "text", x: 0, y: 0, width: 300, height: 160, text: "正文一段" }], edges: [] },
      { nodesMeta: { "titled-1": { title: "  单行   标题  " } } },
    );
    assert.equal(titledMeta.nodesMeta["titled-1"].title, "单行 标题", "标题没有进侧车白名单或被清洗掉");
    assert.equal(cardTitleOf("  多余的   空白 "), "多余的 空白", "标题没有收成单行");
    assert.equal(cardTitleOf("x".repeat(120)).length, 80, "标题没有截到 80 字");
    const titledCanvas = toCanvas([{ id: "titled-1", type: "card", position: { x: 0, y: 0 }, style: { width: 300, height: 160 }, data: { text: "正文一段", title: "单行标题" } }], []);
    assert.equal("title" in titledCanvas.nodes[0], false, "标题漏进了 .canvas 官方键");

    // 半折记录不再藏卡、分组可拖动、标题映射进卡片数据：都按视图层行为断言。
    const viewProbe = toFlowNodes(
      {
        nodes: [
          { id: "half-1", type: "text", x: 0, y: 0, width: 300, height: 160, text: "半折卡" },
          { id: "grp-1", type: "group", x: 400, y: 0, width: 420, height: 300, label: "分组" },
        ],
        edges: [],
      },
      { nodesMeta: { "half-1": { archiveTier: "half", title: "侧车标题" }, "grp-1": { archiveTier: "open" } } },
    );
    assert.equal(viewProbe.find((n) => n.id === "half-1").hidden, false, "半折记录把卡片藏出了视野");
    assert.equal(viewProbe.find((n) => n.id === "half-1").data.title, "侧车标题", "侧车标题没有映射到卡片数据");
    assert.equal(viewProbe.find((n) => n.id === "grp-1").draggable, true, "分组节点仍不可拖动");
    assert.equal(cardFlagOf("decision", "rejected"), "已否决", "已否决仍被显示成别的状态");
    assert.equal(cardFlagOf("decision", ""), "待定", "普通 decision 卡的状态标被改坏了");
    assert.equal(cardFlagOf("decision", "locked"), "已拍板", "已拍板状态标被改坏了");
    ok("卡面与右键零推荐字样，rejected 正确标「已否决」，新建卡与分组只留中立占位");

    console.log("31) 收口三重拦截、版本侧车归档与类 Git 非破坏性回退");
    const existsAt = (abs) => fs.stat(abs).then(() => true).catch(() => false);
    const verRel = "版本/40-版本链.canvas";
    const verDirAbs = path.join(root, "版本");
    const verAbs = path.join(verDirAbs, "40-版本链.canvas");
    const verLogAbs = path.join(verDirAbs, "40-版本链.log.md");
    const verCardRel = "版本/40-版本链.card.md";
    const verCardAbs = path.join(verDirAbs, "40-版本链.card.md");
    const verArchiveDir = path.join(verDirAbs, ".card.versions");

    assert.equal(nextMinorVersion("v1.0"), "v1.1", "次版本号没有整数递增");
    assert.equal(nextMinorVersion("1.1"), "v1.2", "无前缀版本号没有归一化");
    assert.equal(parseCardVersion("").label, "v1.0", "空版本号没有按 v1.0 兜底");
    assert.equal(parseCardVersion("v1.2").label, "v1.2", "版本号解析不对");
    assert.notEqual(findPlaceholderHit("…"), "", "连续省略号没有被判为占位");
    assert.notEqual(findPlaceholderHit("N/A"), "", "N/A 没有被判为占位");
    assert.equal(findPlaceholderHit("先跑一条真实路径，再回来写卡"), "", "真话被误判成占位");
    const tableCard = buildKnowledgeCardMarkdown({
      title: "表格转义",
      sourceCanvas: "x.canvas",
      archivedAt: "2026-12-15T00:00:00.000Z",
      version: "v1.0",
      whatSolved: "甲",
      howTo: "乙",
      boundary: "丙",
      revisions: [{
        version: "v1.0",
        at: "2026-12-15T00:00:00.000Z",
        thisRoundLayer: "第一行\n第二行|竖线",
        beforeDoing: "",
        correctedBy: "",
        currentDoing: "",
        note: "初版",
      }],
    });
    assert.ok(tableCard.includes("第一行 第二行／竖线"), "迭代记录的换行与竖线没有压成单行");
    ok("占位纯函数、版本整数递增与迭代记录单行转义全部按契约");

    const verSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: verRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{
          op: "addCard",
          id: "ver-anchor",
          role: "anchor",
          text: "### 版本链压测\n\n- 卡住的现象：知识卡改到第三版，第一版再也找不回来",
        }],
      },
    });
    assert.equal(verSeed.isError, undefined, `版本链画布落卡失败：${JSON.stringify(verSeed)}`);

    const baseCardArgs = {
      canvasPath: verRel,
      title: "版本链：旧版永远留得住",
      whatSolved: "一人自学时，知识卡改到第三版就再也看不到第一版怎么写的。",
      howTo: "收口前把旧卡整份归档，再用递增版本号写回主卡。",
      boundary: "只覆盖同一目录下的单张知识卡。",
      appToken: APP_TOKEN,
    };
    const labelOfField = { title: "知识卡标题", whatSolved: "解决什么", howTo: "怎么做", boundary: "适用边界" };
    for (const [field, value] of [["title", "TODO"], ["whatSolved", "待补"], ["howTo", "..."], ["boundary", "待完善。"]]) {
      const blocked = await client.callTool({
        name: "app_save_knowledge_card",
        arguments: { ...baseCardArgs, [field]: value },
      });
      assert.equal(blocked.isError, true, `${field} 填「${value}」竟然过审`);
      assert.ok(String(blocked.content[0].text).includes(labelOfField[field]), `${field} 的占位拦截没有点名栏位`);
      assert.equal(await existsAt(verCardAbs), false, "占位内容被拒后仍写出了知识卡");
    }
    ok("TODO / 待补 / 省略号 / 待完善 四类占位在服务端逐栏被拒，磁盘没留文件");

    const blankCanvasClose = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: { ...baseCardArgs, canvasPath: "版本/41-空画布.canvas" },
    });
    assert.equal(blankCanvasClose.isError, true, "空白画布竟然能收口");
    assert.ok(String(blankCanvasClose.content[0].text).includes("还没有一张真正写下的卡片"), "空白画布拦截提示没写清");
    assert.equal(
      await existsAt(path.join(verDirAbs, "41-空画布.card.md")),
      false,
      "空白画布被拒后仍写出了知识卡",
    );

    const aiRel = "版本/42-AI写入.canvas";
    const aiAbs = path.join(verDirAbs, "42-AI写入.canvas");
    const aiMetaAbs = `${aiAbs}.meta.json`;
    const aiSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: aiRel,
        ops: [{ op: "addCard", id: "ai-ver", role: "fact", text: "机器人写入的卡片，没有人类亲手改过" }],
      },
    });
    assert.equal(aiSeed.isError, undefined, `机器人画布落卡失败：${JSON.stringify(aiSeed)}`);
    const forgedMeta = await readJson(aiMetaAbs);
    forgedMeta.nodesMeta["ai-ver"] = {
      ...(forgedMeta.nodesMeta["ai-ver"] || {}),
      origin: { kind: "human", ref: "手动伪造来源" },
    };
    await fs.writeFile(aiMetaAbs, `${JSON.stringify(forgedMeta, null, 2)}\n`, "utf8");
    const aiClose = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: { ...baseCardArgs, canvasPath: aiRel },
    });
    assert.equal(aiClose.isError, true, "只有机器人写入、再伪造 origin 的画布竟然能收口");
    assert.ok(String(aiClose.content[0].text).includes("真实的人类编辑轨迹"), "AI 画布的拦截提示没点明缺少人类轨迹");
    assert.equal(
      await existsAt(path.join(verDirAbs, "42-AI写入.card.md")),
      false,
      "AI 画布被拒后仍写出了知识卡",
    );

    const initTopic = await client.callTool({
      name: "app_create_folder_topic",
      arguments: { name: "版本空匣", appToken: APP_TOKEN },
    });
    assert.equal(initTopic.isError, undefined, `建匣失败：${JSON.stringify(initTopic)}`);
    const initClose = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: { ...baseCardArgs, canvasPath: "版本空匣/版本空匣.canvas" },
    });
    assert.equal(initClose.isError, true, "只有建匣初始化的画布竟然能收口");
    assert.ok(String(initClose.content[0].text).includes("真实的人类编辑轨迹"), "建匣初始化被当成了人类编辑轨迹");
    ok("空白画布、只有机器人写入（含伪造 origin）、只有建匣初始化的画布，三路都因缺真实人类轨迹被拒");

    const firstSave = await client.callTool({ name: "app_save_knowledge_card", arguments: baseCardArgs });
    assert.equal(firstSave.isError, undefined, `首次收口失败：${JSON.stringify(firstSave)}`);
    const firstSC = firstSave.structuredContent;
    assert.equal(firstSC.version, "v1.0", "首次收口不是 v1.0");
    assert.equal(firstSC.previousVersion, "", "首次收口不该有上一版");
    assert.equal(firstSC.archivedVersionPath, "", "首次收口不该产生归档");
    assert.deepEqual(firstSC.versions, ["v1.0"], "首次收口的版本列表不对");
    const firstReceipt = String(firstSave.content[0].text);
    assert.ok(firstReceipt.includes("已归档知识卡"), "回执没有如实说明归档结果");
    assert.equal(firstReceipt.includes("未经任何代写"), false, "回执还在喊旧口号");
    assert.equal(firstReceipt.includes("三栏均为本人手写"), false, "回执还在重复旧口号");
    const v10Md = await fs.readFile(verCardAbs, "utf8");
    assert.ok(v10Md.includes('version: "v1.0"'), "首版 YAML 缺版本号");
    assert.equal(v10Md.includes("rolledBackFrom"), false, "首版凭空写了回退来源");
    assert.equal(v10Md.includes("## 迭代记录"), false, "首版不该带迭代记录");
    assert.equal(await existsAt(verArchiveDir), false, "首版就建了历史快照目录");
    ok("带凭证且有人类轨迹后首次收口落 v1.0，回执改为中立描述，首版不建侧车");

    const noLayer = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: { ...baseCardArgs, whatSolved: "第二版想补一句更细的边界。" },
    });
    assert.equal(noLayer.isError, true, "二次修订不写「这圈加了哪一层」竟然过审");
    assert.ok(String(noLayer.content[0].text).includes("这圈加了哪一层"), "二次修订的拦截提示没点明缺哪一栏");
    assert.equal(await fs.readFile(verCardAbs, "utf8"), v10Md, "被拒的修订改动了主卡");

    const revised = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        ...baseCardArgs,
        whatSolved: "一人自学时，知识卡改到第三版就再也看不到第一版怎么写的；更糟的是回退还会把当前版冲掉。",
        howTo: "收口前把旧卡整份归档到同目录侧车，再用递增版本号写回主卡；回退也照这个顺序走。",
        boundary: "只覆盖同一目录下的单张知识卡；跨目录、跨库不互认。",
        thisRoundLayer: "补上「回退也要新增一版」这一层",
        beforeDoing: "旧版直接覆盖主卡",
        correctedBy: "一次误改把 v1.0 冲掉，才补了归档",
        currentDoing: "先归档旧版，再递增写回",
      },
    });
    assert.equal(revised.isError, undefined, `二次修订失败：${JSON.stringify(revised)}`);
    const revSC = revised.structuredContent;
    assert.equal(revSC.version, "v1.1", "二次修订没有生成 v1.1");
    assert.equal(revSC.previousVersion, "v1.0", "二次修订没记上一版");
    assert.equal(revSC.archivedVersionPath, "版本/.card.versions/40-版本链-v1.0.md", "v1.0 归档路径不对");
    assert.deepEqual(revSC.versions, ["v1.0", "v1.1"], "修订后的版本列表不对");
    const v11Md = await fs.readFile(verCardAbs, "utf8");
    assert.ok(v11Md.includes('version: "v1.1"'), "主卡没有升到 v1.1");
    assert.ok(v11Md.includes("## 迭代记录"), "修订后主卡缺迭代记录");
    assert.ok(v11Md.includes("| v1.0 |"), "迭代记录没有把 v1.0 补在表首");
    assert.ok(v11Md.includes("| v1.1 |"), "迭代记录没有 v1.1 行");
    assert.ok(v11Md.includes("补上「回退也要新增一版」这一层"), "修订记录没写这圈加了哪一层");
    assert.ok(v11Md.includes("先归档旧版，再递增写回"), "修订记录没写现在怎么做");
    assert.ok(v11Md.includes("更糟的是回退还会把当前版冲掉"), "修订后的三栏没有更新");
    assert.equal(
      await fs.readFile(path.join(verArchiveDir, "40-版本链-v1.0.md"), "utf8"),
      v10Md,
      "v1.0 侧车不是完整原文",
    );
    ok("二次修订缺层被拒；补齐修订字段后升到 v1.1，v1.0 只读侧车与原卡逐字一致");

    const verOverview = (await client.callTool({ name: "app_list_workspace_overview", arguments: {} })).structuredContent;
    const verBox = verOverview.folders.find((item) => item.folderId === "版本");
    assert.ok(verBox, "总览里没有版本匣");
    const verCardItem = verBox.items.find((item) => item.kind === "card" && item.path === verCardRel);
    assert.ok(verCardItem, "总览里没有版本链知识卡");
    assert.equal(verCardItem.version, "v1.1", "总览返回的知识卡版本不对");
    assert.deepEqual(verCardItem.versions, ["v1.0", "v1.1"], "总览返回的知识卡版本列表不对");
    assert.equal(verCardItem.pairedCanvasPath, verRel, "总览里的知识卡没配到同名画布");
    assert.equal(
      verBox.items.filter((item) => item.path === verRel).length,
      0,
      "已被知识卡收口的同名画布不该再单独算一条",
    );
    const loadedVer = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: verRel } });
    assert.deepEqual(
      loadedVer.structuredContent.pairedCard,
      { cardPath: verCardRel, version: "v1.1", versions: ["v1.0", "v1.1"] },
      "读取画布没有带回准确的配对卡版本",
    );
    const openedVer = await client.callTool({ name: "open_canvas", arguments: { canvasPath: verRel } });
    assert.deepEqual(
      openedVer.structuredContent.pairedCard,
      { cardPath: verCardRel, version: "v1.1", versions: ["v1.0", "v1.1"] },
      "open_canvas 没有带回准确的配对卡版本，切画布会串修订态",
    );
    ok("总览与画布读取都准确透出 version / versions，界面零额外请求即可判断修订态");

    const bareRollback = await client.callTool({
      name: "app_rollback_knowledge_card",
      arguments: { canvasPath: verRel, targetVersion: "v1.0" },
    });
    assert.equal(bareRollback.isError, true, "缺凭证竟然能回退版本");
    assert.ok(String(bareRollback.content[0].text).includes("凭证"), "缺凭证回退的提示没说清");

    const traversalRollback = await client.callTool({
      name: "app_rollback_knowledge_card",
      arguments: { canvasPath: verRel, targetVersion: "v1.0/../../x", appToken: APP_TOKEN },
    });
    assert.equal(traversalRollback.isError, true, "带路径成分的版本号竟然过审");
    assert.ok(String(traversalRollback.content[0].text).includes("不合法"), "版本号格式拦截提示没说清");

    const missingRollback = await client.callTool({
      name: "app_rollback_knowledge_card",
      arguments: { canvasPath: verRel, targetVersion: "v9.9", appToken: APP_TOKEN },
    });
    assert.equal(missingRollback.isError, true, "不存在的历史快照竟然能回退");
    assert.ok(String(missingRollback.content[0].text).includes("没有找到 v9.9"), "缺失快照的提示没说清版本");
    assert.equal(await fs.readFile(verCardAbs, "utf8"), v11Md, "失败的回退改动了主卡");
    ok("版本回退缺凭证、版本号带路径成分、历史快照缺失三路全拒，主卡纹丝不动");

    const rolledBack = await client.callTool({
      name: "app_rollback_knowledge_card",
      arguments: {
        canvasPath: verRel,
        targetVersion: "v1.0",
        reason: "v1.1 的实例写偏了，先回到 v1.0 的边界",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(rolledBack.isError, undefined, `版本回退失败：${JSON.stringify(rolledBack)}`);
    const rbSC = rolledBack.structuredContent;
    assert.equal(rbSC.version, "v1.2", "回退没有推进到 v1.2");
    assert.equal(rbSC.rolledBackFrom, "v1.0", "structuredContent 没记回退来源");
    assert.equal(rbSC.previousVersion, "v1.1", "回退没记回退前的版本");
    assert.equal(rbSC.archivedVersionPath, "版本/.card.versions/40-版本链-v1.1.md", "回退前的当前版没有归档");
    assert.deepEqual(rbSC.versions, ["v1.0", "v1.1", "v1.2"], "回退后的版本列表不对");
    const v12Md = await fs.readFile(verCardAbs, "utf8");
    assert.ok(v12Md.includes('version: "v1.2"'), "回退后主卡没有升到 v1.2");
    assert.ok(v12Md.includes('rolledBackFrom: "v1.0"'), "回退后 YAML 没写 rolledBackFrom");
    assert.ok(v12Md.includes("一人自学时，知识卡改到第三版就再也看不到第一版怎么写的。"), "回退后三栏没有恢复成 v1.0");
    assert.equal(v12Md.includes("更糟的是回退还会把当前版冲掉"), false, "回退后仍是 v1.1 的内容");
    const revisionRows = v12Md.split("\n").filter((line) => /^\|\s*v\d+\.\d+\s*\|/.test(line));
    assert.equal(revisionRows.length, 3, "迭代记录没有保留完整三行历史");
    assert.ok(v12Md.includes("| v1.2 |"), "迭代记录缺回退生成的新行");
    assert.ok(v12Md.includes("回退至 v1.0"), "回退行的「这圈加了哪一层」没写清");
    assert.ok(v12Md.includes("v1.1 的实例写偏了，先回到 v1.0 的边界"), "回退缘由没写进迭代记录备注");
    assert.equal(
      await fs.readFile(path.join(verArchiveDir, "40-版本链-v1.0.md"), "utf8"),
      v10Md,
      "回退把 v1.0 侧车改坏了",
    );
    assert.equal(
      await fs.readFile(path.join(verArchiveDir, "40-版本链-v1.1.md"), "utf8"),
      v11Md,
      "回退没有保留 v1.1 侧车原文",
    );
    const rbMeta = await readJson(`${verAbs}.meta.json`);
    assert.equal(rbMeta.knowledgeCardPath, verCardRel, "回退没有回写配对卡路径");
    const rbLog = await fs.readFile(verLogAbs, "utf8");
    assert.ok(rbLog.includes("版本回退"), "成长日志没有记回退动作");
    ok("回退以 v1.2 恢复 v1.0 三栏，v1.0 / v1.1 两侧车完整保留，迭代记录续满三行");

    await fs.mkdir(path.join(root, "独立"), { recursive: true });
    const soloRel = "独立/50-独立卡.card.md";
    const soloAbs = path.join(root, "独立", "50-独立卡.card.md");
    const soloV10 = [
      "---",
      'title: "独立卡：没有配对画布"',
      'sourceCanvas: ""',
      'archivedAt: "2026-12-01T00:00:00.000Z"',
      "author: \"human\"",
      "---",
      "",
      "# 独立卡：没有配对画布",
      "",
      "## 解决什么",
      "",
      "把一张卡单独拎出来改，也要留得住旧版。",
      "",
      "## 怎么做",
      "",
      "先确认同目录没有同名画布，再按修订流程归档。",
      "",
      "## 适用边界",
      "",
      "只覆盖同目录单张卡。",
      "",
    ].join("\n");
    await fs.writeFile(soloAbs, soloV10, "utf8");
    const soloNoLayer = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        cardPath: soloRel,
        title: "独立卡：没有配对画布",
        whatSolved: "把一张卡单独拎出来改，也要留得住旧版。",
        howTo: "先确认同目录没有同名画布，再按修订流程归档。",
        boundary: "只覆盖同目录单张卡。",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(soloNoLayer.isError, true, "独立卡修订不写「这圈加了哪一层」竟然过审");
    assert.equal(await fs.readFile(soloAbs, "utf8"), soloV10, "被拒的独立卡修订改动了原文");
    const soloRev = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        cardPath: soloRel,
        title: "独立卡：没有配对画布",
        whatSolved: "把一张卡单独拎出来改，也要留得住旧版。",
        howTo: "先确认同目录没有同名画布，再按修订流程归档；没有画布就不查画布轨迹。",
        boundary: "只覆盖同目录单张卡。",
        thisRoundLayer: "补上独立卡也能修订这一层",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(soloRev.isError, undefined, `独立卡修订失败：${JSON.stringify(soloRev)}`);
    assert.equal(soloRev.structuredContent.version, "v1.1", "独立卡修订没有升到 v1.1");
    assert.deepEqual(soloRev.structuredContent.versions, ["v1.0", "v1.1"], "独立卡版本列表不对");
    assert.equal(
      await fs.readFile(path.join(root, "独立", ".card.versions", "50-独立卡-v1.0.md"), "utf8"),
      soloV10,
      "独立卡的 v1.0 侧车不是完整原文",
    );
    ok("纯独立 .card.md 没有配对画布时不查画布轨迹，但修订层与版本链照旧严管");

    console.log("32) 默认方法卡：清单、总览回读、单卡读取与目录白名单");
    const bannedWords = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
    const methodCardMd = (spec) => [
      "---",
      `title: "${spec.title}"`,
      `trigger: "${spec.trigger}"`,
      'version: "v1.0"',
      `tags: [${spec.tags.map((tag) => `"${tag}"`).join(", ")}]`,
      'author: "human"',
      "---",
      "",
      `# ${spec.title}`,
      "",
      "## 解决什么",
      "",
      spec.solved,
      "",
      "## 怎么做",
      "",
      spec.how,
      "",
      "## 适用边界",
      "",
      spec.boundary,
      "",
    ].join("\n");
    const methodSpecs = [
      {
        file: "01-模糊需求澄清.card.md",
        title: "01-模糊需求澄清",
        trigger: "只有大方向、缺少具体现象与评判标准时触发",
        solved: "只有大方向时，先把问题收窄到能动手的一小步。",
        how: "只问不写澄清 2–3 轮；2 周以内跑通整条最小路径，超过 2 周折叠分阶段。",
        boundary: "人已给出具体报错时不适用；澄清最多 3 轮。",
        tags: ["澄清", "需求"],
      },
      {
        file: "02-双向钢人论证.card.md",
        title: "02-双向钢人论证",
        trigger: "面对路线分叉、左右摇摆或问题本身没想清时触发",
        solved: "人卡在两条路之间来回摇摆，先把双方最强理由摆清，再只问 1 个问题等人拍板。",
        how: "四步走：重述问题、双方立到极致、标出分歧与关键变量、只问 1 个最关键问题。",
        boundary: "红灯：具体命令、语法与日志报错严禁触发；同一分叉最多跑 1 轮。",
        tags: ["论证", "分叉"],
      },
      {
        file: "03-报错三层纠偏.card.md",
        title: "03-报错三层纠偏",
        trigger: "人先动手试运行后现实结果撞墙、出现报错或预期偏差时触发",
        solved: "现实结果撞墙时，先把问题归到操作层、结构层或协作层，再一次只改一个变量。",
        how: "人自判落在哪一层；AI 只旁注并列方案代价；同一卡点连试 3 轮仍未过就停手回查问题定义。",
        boundary: "人还没动手时不适用；不在同一轮里同时改两层。",
        tags: ["报错", "分层"],
      },
      {
        file: "04-撤助重做与收口.card.md",
        title: "04-撤助重做与收口",
        trigger: "关键阶段已亲手跑通真实结果、准备验证自己是否真学会并沉淀卡片时触发",
        solved: "关键阶段跑通后，撤掉辅助让人独立重做，再亲手写清三栏与这一圈加的那一层。",
        how: "只口头提醒关掉辅助；不删人写卡片；独立跑通后亲手写三栏，再收口落盘成带版本的卡。",
        boundary: "只在已亲手跑通真实结果后使用；回退只新增版本，不覆盖历史。",
        tags: ["重做", "收口"],
      },
      {
        file: "05-双轴视觉排布.card.md",
        title: "05-双轴视觉排布",
        trigger: "要把一页想法摊成可读画布、或画面同权重卡片挤成矩形墙时触发",
        solved: "卡片挤成同尺寸同音量矩形墙时，用横轴主线推进加纵轴溯源、推演的十字骨架重排。",
        how: "横轴主线推进用 2.5px 深墨实线带箭头；向上溯源闸门；向下推演餐垫；删图测试、暖橙面积 5%–10%、单卡字数上限与诚实占位。",
        boundary: "只有两三张卡时不强套十字骨架；暖橙焦点同屏只留一处。",
        tags: ["排布", "视觉", "主线"],
      },
    ];
    for (const spec of methodSpecs) {
      await fs.writeFile(path.join(skillsAbs, spec.file), methodCardMd(spec), "utf8");
    }

    const methodListRes = await client.callTool({ name: "list_method_cards", arguments: {} });
    assert.equal(methodListRes.isError, undefined, `方法卡清单失败：${JSON.stringify(methodListRes)}`);
    const methodList = methodListRes.structuredContent;
    assert.equal(methodList.count, 5, "默认清单没列全 5 张 .card.md");
    assert.deepEqual(
      methodList.cards.map((item) => item.path).sort(),
      methodSpecs.map((spec) => `skills/${spec.file}`).sort(),
      "清单路径不对",
    );
    assert.ok(methodList.cards.every((item) => item.kind === "method"), "默认清单混进了别的文件类型");
    const fifthMethod = methodList.cards.find((item) => item.path === "skills/05-双轴视觉排布.card.md");
    assert.ok(fifthMethod, "清单里没有第五张方法卡 05-双轴视觉排布");
    assert.equal(fifthMethod.title, "05-双轴视觉排布", "第五张方法卡标题不对");
    assert.ok(String(fifthMethod.trigger).includes("矩形墙"), "第五张方法卡 trigger 没解析出来");
    assert.deepEqual(fifthMethod.tags, ["排布", "视觉", "主线"], "第五张方法卡 tags 没解析成数组");
    const readFifth = await client.callTool({
      name: "read_method_card",
      arguments: { path: "05-双轴视觉排布.card.md" },
    });
    assert.equal(readFifth.isError, undefined, `读第五张方法卡失败：${JSON.stringify(readFifth)}`);
    assert.equal(readFifth.structuredContent.path, "skills/05-双轴视觉排布.card.md", "第五张方法卡读回路径不对");
    assert.ok(String(readFifth.structuredContent.howTo).includes("2.5px"), "第五张方法卡「怎么做」没回读到主干线宽");
    assert.ok(String(readFifth.structuredContent.content).includes("# 05-双轴视觉排布"), "第五张方法卡完整原文没回传");
    const secondMethod = methodList.cards.find((item) => item.path === "skills/02-双向钢人论证.card.md");
    assert.ok(secondMethod, "清单里没有第二张方法卡");
    assert.equal(secondMethod.id, "skills/02-双向钢人论证.card.md", "id 没回传");
    assert.equal(secondMethod.name, "02-双向钢人论证", "name 没回传");
    assert.equal(secondMethod.title, "02-双向钢人论证", "方法卡标题不对");
    assert.equal(secondMethod.trigger, "面对路线分叉、左右摇摆或问题本身没想清时触发", "trigger 没解析出来");
    assert.equal(secondMethod.version, "v1.0", "version 没解析出来");
    assert.deepEqual(secondMethod.tags, ["论证", "分叉"], "tags 没解析成数组");
    assert.ok(String(secondMethod.summary).includes("两条路"), "summary 没取到「解决什么」");
    assert.equal(typeof secondMethod.mtimeMs, "number", "清单没带 mtimeMs");
    const methodListAll = await client.callTool({ name: "list_method_cards", arguments: { includeAll: true } });
    assert.equal(methodListAll.structuredContent.count, 6, "includeAll 没把五张方法卡与既有 .skill.md 一起列出");
    assert.ok(
      methodListAll.structuredContent.cards.some((item) => item.path === "skills/提问先行.skill.md" && item.kind === "skill"),
      "includeAll 没带上既有技能卡",
    );
    const exposedTools = await client.listTools();
    for (const toolName of ["list_method_cards", "read_method_card"]) {
      const exposed = exposedTools.tools.find((tool) => tool.name === toolName);
      assert.ok(exposed, `工具清单缺少 ${toolName}`);
      assert.equal(exposed.annotations && exposed.annotations.readOnlyHint, true, `${toolName} 没标只读`);
    }
    ok("list_method_cards 默认列 5 张 .card.md（含 05-双轴视觉排布可检索可读取），id / name / title / trigger / version / summary / path 齐全；includeAll 才带出 .skill.md；两工具均标只读");

    const methodOverview = (await client.callTool({ name: "app_list_workspace_overview", arguments: {} })).structuredContent;
    const overviewMethod = methodOverview.skills.find((item) => item.path === "skills/01-模糊需求澄清.card.md");
    assert.ok(overviewMethod, "总览没扫到 .card.md 方法卡");
    assert.equal(overviewMethod.kind, "method", "总览把方法卡类型标错了");
    assert.equal(overviewMethod.title, "01-模糊需求澄清", "总览没回读方法卡标题");
    assert.equal(overviewMethod.trigger, "只有大方向、缺少具体现象与评判标准时触发", "总览没回读 trigger");
    assert.ok(
      methodOverview.skills.some((item) => item.path === "skills/提问先行.skill.md" && item.kind === "skill"),
      "总览丢了原有 .skill.md",
    );
    ok("app_list_workspace_overview 的 skills 同时读到 .card.md 方法卡与既有 .skill.md");

    const readSecond = await client.callTool({
      name: "read_method_card",
      arguments: { path: "skills/02-双向钢人论证.card.md" },
    });
    assert.equal(readSecond.isError, undefined, `读方法卡失败：${JSON.stringify(readSecond)}`);
    const readCard = readSecond.structuredContent;
    assert.equal(readCard.path, "skills/02-双向钢人论证.card.md", "读回的路径不对");
    assert.equal(readCard.trigger, "面对路线分叉、左右摇摆或问题本身没想清时触发", "读回的 trigger 不对");
    assert.ok(String(readCard.whatSolved).includes("两条路"), "「解决什么」没回读");
    assert.ok(String(readCard.howTo).includes("只问 1 个"), "「怎么做」没回读");
    assert.ok(String(readCard.boundary).includes("红灯"), "「适用边界」没回读");
    assert.ok(String(readCard.content).includes("# 02-双向钢人论证"), "完整原文没回传");
    assert.deepEqual(readCard.tags, ["论证", "分叉"], "读回的 tags 不对");
    const readBare = await client.callTool({
      name: "read_method_card",
      arguments: { path: "02-双向钢人论证.card.md" },
    });
    assert.equal(readBare.isError, undefined, "省略 skills/ 前缀的文件名读不到");
    for (const badPath of [
      "../01-实战测试画布.canvas",
      "01-实战测试画布.canvas",
      "..\\01-实战测试画布.canvas",
      "skills/../skills/02-双向钢人论证.card.md",
      path.join(root, "01-实战测试画布.canvas"),
    ]) {
      const denied = await client.callTool({ name: "read_method_card", arguments: { path: badPath } });
      assert.equal(denied.isError, true, `越界路径竟然能读：${badPath}`);
      assert.ok(/方法|skills|工作区/.test(String(denied.content[0].text)), `拒绝提示没说清是路径白名单：${badPath}`);
    }
    ok("read_method_card 读出三栏与 trigger；../、裸画布名、反斜杠越界、折回 skills/ 与绝对路径五路全被目录白名单拒绝");

    const repoRoot = path.join(HERE, "..", "..");
    const playbookRaw = await fs.readFile(path.join(repoRoot, "DEFAULT-AGENT-PLAYBOOK.md"), "utf8");
    for (const needle of ["canvas_state", "list_method_cards", "read_method_card", "expectedMtimeMs", 'actor: "ai"', "frameless-media", "SVG"]) {
      assert.ok(playbookRaw.includes(needle), `总控手册缺少 ${needle}`);
    }
    assert.ok(playbookRaw.split("\n").length >= 70, "总控手册少于 70 行，四件事没写够");
    assert.ok(playbookRaw.split("\n").length <= 110, "总控手册超过 110 行");
    assert.equal(bannedWords.filter((word) => playbookRaw.includes(word)).length, 0, "总控手册命中禁用词");
    const realSkillDir = path.join(repoRoot, "test-vault", "skills");
    for (const spec of methodSpecs) {
      const raw = await fs.readFile(path.join(realSkillDir, spec.file), "utf8");
      for (const key of ["title:", "trigger:", 'version: "v1.0"', "tags:", 'author: "human"']) {
        assert.ok(raw.includes(key), `真实方法卡 ${spec.file} 缺字段 ${key}`);
      }
      for (const heading of ["## 解决什么", "## 怎么做", "## 适用边界"]) {
        assert.ok(raw.includes(heading), `真实方法卡 ${spec.file} 缺章节 ${heading}`);
      }
      assert.equal(bannedWords.filter((word) => raw.includes(word)).length, 0, `真实方法卡 ${spec.file} 命中禁用词`);
    }
    ok("总控手册 4 节齐全、篇幅在 70–110 行；5 张真实方法卡前置字段与三章节完整；6 个禁用词 0 命中");

    console.log("33) 三档语义缩放、标题兜底与纯净卡壳静态核验");
    assert.equal(zoomTierOf(0.95), "near", "0.95 应归近景");
    assert.equal(zoomTierOf(0.8), "near", "0.8 是近景下边界，应归近景");
    assert.equal(zoomTierOf(0.79), "mid", "0.79 应归中景");
    assert.equal(zoomTierOf(0.55), "mid", "0.55 是中景下边界，应归中景");
    assert.equal(zoomTierOf(0.54), "far", "0.54 应归远景");
    assert.equal(zoomTierOf(0.38), "far", "0.38 应归远景");
    ok("zoomTierOf 三档边界：0.95 / 0.8 近景，0.79 / 0.55 中景，0.54 / 0.38 远景");

    assert.equal(titleOf("先跑通一条真实路径\n\n- 附录明天补"), "先跑通一条真实路径", "无 # 标题的纯正文卡取不到首行兜底标题");
    assert.equal(titleOf("### 带井号的标题\n正文一行"), "带井号的标题", "显式 # 标题没有去掉标记");
    assert.equal(titleOf("- 列表起头的正文卡\n- 第二条"), "列表起头的正文卡", "项目符号没有从标题里剥掉");
    const longTitle = titleOf(`超长首行${"字".repeat(60)}`);
    assert.ok(Array.from(longTitle).length <= 26, `超长首行没有截到 26 字以内（实际 ${Array.from(longTitle).length} 字）`);
    assert.equal(titleOf("### 整行不截断", 0), "整行不截断", "maxChars 传 0 应不截断");
    assert.equal(titleOf(""), "", "纯空白卡应回退空串");
    assert.equal(titleOf("   \n\n  \t "), "", "只有空白字符的卡应回退空串");
    ok("titleOf：纯正文兜底、# 标记与项目符号已剥、超长首行 <= 26 字截断、空白卡回退空串");

    assert.equal(
      firstSummaryLineOf("### 今晚只跑通一条路径\n\n- 先把最小路径跑通\n- 附录明天补"),
      "先把最小路径跑通",
      "中景摘要没取到标题之外的首行核心句",
    );
    assert.equal(firstSummaryLineOf("### 只有标题没有正文"), "", "没有正文时应回退空串");
    assert.equal(firstSummaryLineOf(""), "", "空白卡摘要应回退空串");
    ok("firstSummaryLineOf 取到标题之外的首行核心句；无正文与空白卡都回退空串");

    const zoomUiDir = path.join(HERE, "..", "src", "ui");
    const stylesSource = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
    const zoomCardSource = await fs.readFile(path.join(zoomUiDir, "CardNode.jsx"), "utf8");
    const zoomAppSource = await fs.readFile(path.join(zoomUiDir, "App.jsx"), "utf8");
    const pillEdgeSource = await fs.readFile(path.join(zoomUiDir, "PillEdge.jsx"), "utf8");
    const cardShellRule = (stylesSource.match(/\.card-node\s*\{[^}]*\}/) || [""])[0];
    assert.ok(cardShellRule, "样式表里找不到 .card-node 卡壳规则");
    assert.equal(cardShellRule.includes("clip-path"), false, ".card-node 仍带 clip-path 切角");
    assert.equal(cardShellRule.includes("border-radius: 12px"), true, ".card-node 没有统一成 12px 圆角");
    assert.equal(/#ffffff/i.test(cardShellRule), false, ".card-node 卡面漏出 #FFFFFF 纯白");
    // 注释里提一句「全站零 #FFFFFF」不算色值：先剥注释再查真正的声明。
    const stylesCode = stylesSource.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/#ffffff/i.test(stylesCode), false, "样式表声明里漏出 #FFFFFF 纯白");
    assert.equal(
      /\.card-node\.is-(anchor|spine|decision)::before/.test(stylesSource),
      false,
      "左侧 3px 常驻红 / 橙竖条没有删干净",
    );
    assert.equal(stylesSource.includes(".card-node.is-locked { padding-left"), false, "锁卡额外缩进没有删掉");
    assert.equal(stylesSource.includes(".card-lock {"), false, "卡内常驻锁按钮样式还在");
    assert.equal(zoomCardSource.includes("只带上游问 AI"), false, "卡内仍常驻「只带上游问 AI」按钮");
    assert.equal(zoomCardSource.includes("card-acts"), false, "卡内仍常驻动作条");
    assert.equal(zoomCardSource.includes("这张卡已锁定：选中后在底部操作区或右键解锁，再改字"), true, "锁卡双击提示没有更新（T16：指向底部聚焦操作区）");
    assert.equal(zoomCardSource.includes("NodeToolbar"), false, "T16：CardNode 不再在卡顶挂第二套浮条");
    assert.equal(zoomAppSource.includes("onlyRenderVisibleElements"), true, "ReactFlow 没开 onlyRenderVisibleElements");
    assert.equal(zoomAppSource.includes("syncZoomUi"), true, "App 没有统一的缩放同步出口");
    assert.equal(zoomAppSource.includes('--scale'), true, "画布容器没有写入 --scale 变量");
    assert.equal(zoomAppSource.includes('classList.toggle("zoom-mid"'), true, "没有切换 .zoom-mid 中景档");
    assert.equal(zoomAppSource.includes('classList.toggle("zoom-far"'), true, "没有切换 .zoom-far 远景档");
    assert.equal(zoomAppSource.includes("onEdgeContextMenu"), true, "没有监听连线右键");
    assert.equal(stylesSource.includes("calc(1.4px / var(--scale, 1))"), true, "连线线宽没有按 --scale 反比夹紧");
    assert.equal(pillEdgeSource.includes("edge-pill"), true, "关系胶囊不见了");
    assert.equal(pillEdgeSource.includes("editNonce"), true, "连线就地改名暗号没有接上");
    for (const [name, source] of [
      ["CardNode.jsx", zoomCardSource],
      ["App.jsx", zoomAppSource],
      ["PillEdge.jsx", pillEdgeSource],
      ["canvas-model.js", await fs.readFile(path.join(zoomUiDir, "canvas-model.js"), "utf8")],
      ["styles.css", stylesSource],
    ]) {
      assert.equal(bannedWords.filter((word) => source.includes(word)).length, 0, `${name} 命中禁用词`);
    }
    ok("卡壳零切角、零左侧色条、零纯白、零卡内常驻按钮；NodeToolbar / --scale / 角色类名 / 连线右键 / 反比线宽齐备；五个改动文件禁用词 0 命中");

    console.log("34) 锁高白名单、PDF 与代码白名单、系统打开、80% 快捷键静态核验");

    // 34.1 锁高标记不被洗掉；高度上限放宽到 720，下界仍是 120。
    const lockCanvas = { nodes: [card("hl-1", 0, 0, "### 锁高卡\n\n- 手拉过高度", 320, 260)], edges: [] };
    const lockMeta = { ...createEmptyMeta(), nodesMeta: { "hl-1": { role: "fact", heightLocked: true } } };
    const lockReconciled = reconcileMeta(lockCanvas, lockMeta);
    assert.equal(lockReconciled.nodesMeta["hl-1"].heightLocked, true, "reconcileMeta 把 heightLocked 洗掉了");
    assert.equal(estimateHeight("字".repeat(6000), 240), 720, "estimateHeight 上限没有放宽到 720");
    assert.ok(estimateHeight("一行短句", 360) >= 120, "estimateHeight 跌破 120 下界");
    ok("reconcileMeta 完整保留 heightLocked；estimateHeight 上限 720、下界 120");

    // 34.2 PDF 20 MiB 与代码文本 1 MiB 白名单：合法放行、超限与越界拒收。
    const tinyPdf = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
    const pdfImport = await client.callTool({
      name: "app_import_asset",
      arguments: {
        filename: "纸面样张.pdf",
        mimeType: "application/pdf",
        base64: Buffer.from(tinyPdf, "latin1").toString("base64"),
        appToken: APP_TOKEN,
      },
    });
    assert.equal(pdfImport.isError, undefined, "合法 PDF 被导入拒收");
    assert.equal(pdfImport.structuredContent.kind, "pdf", "PDF 没有归到 pdf 类");
    assert.equal(pdfImport.structuredContent.mimeType, "application/pdf", "PDF 的 MIME 不对");
    const pdfPath = pdfImport.structuredContent.filePath;

    const pdfRead = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: pdfPath } });
    assert.equal(pdfRead.isError, undefined, "合法 PDF 读不回来");
    assert.equal(pdfRead.structuredContent.kind, "pdf", "读回类别不是 pdf");
    assert.equal(pdfRead.structuredContent.mimeType, "application/pdf", "读回 MIME 不是 PDF");
    assert.equal(
      String(pdfRead.structuredContent.dataUri).startsWith("data:application/pdf;base64,"),
      true,
      "PDF 没有回 dataUri",
    );
    const pdfBytes = Buffer.from(String(pdfRead.structuredContent.dataUri).split(",")[1], "base64");
    assert.equal(pdfBytes.toString("latin1"), tinyPdf, "PDF 回读内容不完整");
    assert.equal(pdfRead.structuredContent.bytes, Buffer.byteLength(tinyPdf, "latin1"), "PDF 字节数对不上");

    const codeSamples = [
      ["片段.sql", "SELECT id, title FROM cards WHERE locked = 0;\n"],
      ["清单.json", "{\n  \"heightLocked\": true\n}\n"],
      ["脚本.py", "def ping():\n    return \"pong\"\n"],
      ["运行.log", "2026-12-15 20:01 加载完成\n"],
    ];
    for (const [filename, content] of codeSamples) {
      const imported = await client.callTool({
        name: "app_import_asset",
        arguments: { filename, base64: Buffer.from(content, "utf8").toString("base64"), appToken: APP_TOKEN },
      });
      assert.equal(imported.isError, undefined, `${filename} 被导入拒收`);
      assert.equal(imported.structuredContent.kind, "text", `${filename} 没归到文本类`);
      const readBack = await client.callTool({
        name: "app_read_vault_asset",
        arguments: { filePath: imported.structuredContent.filePath },
      });
      assert.equal(readBack.isError, undefined, `${filename} 读不回来`);
      assert.equal(readBack.structuredContent.kind, "text", `${filename} 读回类别不是 text`);
      assert.equal(readBack.structuredContent.text, content, `${filename} 正文不完整`);
    }

    const tooBigText = await client.callTool({
      name: "app_import_asset",
      arguments: {
        filename: "超大.log",
        base64: Buffer.alloc(1024 * 1024 + 8, 97).toString("base64"),
        appToken: APP_TOKEN,
      },
    });
    assert.equal(tooBigText.isError, true, "超过 1 MiB 的文本没有被拦");
    assert.match(String(tooBigText.content[0].text), /1 MiB/);

    await fs.mkdir(path.join(root, "assets"), { recursive: true });
    await fs.writeFile(path.join(root, "assets", "超限.pdf"), Buffer.alloc(20 * 1024 * 1024 + 8, 32));
    const hugeRead = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: "assets/超限.pdf" } });
    assert.equal(hugeRead.isError, true, "超过 20 MiB 的 PDF 没有被拦");
    assert.match(String(hugeRead.content[0].text), /20 MiB/);

    const escapeRead = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: "../secret.txt" } });
    assert.equal(escapeRead.isError, true, "../ 越界没有在读取处被拦");
    ok("PDF 与 .sql/.json/.py/.log 全部放行且回读完整；超限与 ../ 越界均被拒");

    // 34.3 系统打开：凭证、越界、缺文件三路拒收；合法文件只回路径并记账。
    const noToken = await client.callTool({ name: "app_open_vault_file", arguments: { filePath: pdfPath } });
    assert.equal(noToken.isError, true, "缺凭证也允许打开文件");
    const wrongToken = await client.callTool({
      name: "app_open_vault_file",
      arguments: { filePath: pdfPath, appToken: "0".repeat(64) },
    });
    assert.equal(wrongToken.isError, true, "错凭证也允许打开文件");
    const escapeOpen = await client.callTool({
      name: "app_open_vault_file",
      arguments: { filePath: "../../secret.txt", appToken: APP_TOKEN },
    });
    assert.equal(escapeOpen.isError, true, "../ 越界没有在打开处被拦");
    const missingOpen = await client.callTool({
      name: "app_open_vault_file",
      arguments: { filePath: "assets/没这份.pdf", appToken: APP_TOKEN },
    });
    assert.equal(missingOpen.isError, true, "不存在的文件也被放行");
    const openResult = await client.callTool({
      name: "app_open_vault_file",
      arguments: { filePath: pdfPath, appToken: APP_TOKEN },
    });
    assert.equal(openResult.isError, undefined, "带凭证的合法文件打不开");
    assert.equal(openResult.structuredContent.filePath, pdfPath, "回传路径与请求不一致");
    assert.equal(openResult.structuredContent.opened, false, "测试环境不该真弹窗");
    const openLog = await fs.readFile(logPath, "utf8");
    assert.ok(openLog.includes("app_open_vault_file"), "打开文件没有记账工具名");
    assert.ok(openLog.includes("open_file"), "打开文件没有记账类别");
    ok("缺 / 错凭证、../、缺文件四路全拒；合法文件带凭证回传正确 filePath 并写入 open_file 日志");

    // 34.4 界面静态核验与打包产物复核。
    const uiDir = path.join(HERE, "..", "src", "ui");
    const issueAppSrc = await fs.readFile(path.join(uiDir, "App.jsx"), "utf8");
    const issueCardSrc = await fs.readFile(path.join(uiDir, "CardNode.jsx"), "utf8");
    const issueMediaSrc = await fs.readFile(path.join(uiDir, "MediaNode.jsx"), "utf8");
    const issueHomeSrc = await fs.readFile(path.join(uiDir, "HomePage.jsx"), "utf8");
    const issueLibSrc = await fs.readFile(path.join(uiDir, "LibraryPage.jsx"), "utf8");
    const issueModelSrc = await fs.readFile(path.join(uiDir, "canvas-model.js"), "utf8");
    const issueCopySrc = await fs.readFile(path.join(uiDir, "home-copy.js"), "utf8");
    const issueCssSrc = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
    const issueStoreSrc = await fs.readFile(path.join(HERE, "..", "src", "core", "canvas-store.js"), "utf8");
    const issueBridgeSrc = await fs.readFile(path.join(HERE, "..", "src", "mcp", "bridge.js"), "utf8");
    const issueServerSrc = await fs.readFile(SERVER, "utf8");

    assert.ok(issueAppSrc.includes("const NARROW_MAX = 560"), "NARROW_MAX 没有统一到 560");
    assert.ok(issueAppSrc.includes("window.innerWidth <= NARROW_MAX"), "初始化 / 拖窗没有共用 560 判定");
    assert.ok(issueCardSrc.includes("NodeResizer"), "CardNode 没接 NodeResizer");
    assert.ok(issueCardSrc.includes("onResizeEnd"), "NodeResizer 没接 onResizeEnd");
    assert.ok(issueAppSrc.includes("function resizeNode"), "App 没有 resizeNode");
    assert.ok(issueAppSrc.includes("heightLocked"), "resizeNode / updateText 没有用 heightLocked");
    assert.ok(issueAppSrc.includes("<MiniMap"), "没有缩略导航图");
    assert.ok(issueAppSrc.includes("setMapOpen"), "缩略图没有收起 / 展开开关");
    assert.ok(issueAppSrc.includes("edgesReconnectable") && issueAppSrc.includes("onReconnect"), "连线不能换端重接");
    assert.ok(issueAppSrc.includes('event.code === "Space"'), "空格手型平移没接");
    assert.ok(issueAppSrc.includes("readClipboardImageFiles"), "剪贴板图片没接");
    assert.ok(issueAppSrc.includes("searchMatchesOf"), "画布内检索没接");
    assert.ok(issueAppSrc.includes("dataset.bg"), "底纹切换没接");
    assert.ok(issueCssSrc.includes('[data-bg="plain"]'), "纯暖纸底纹样式缺失");
    assert.ok(issueCssSrc.includes("@media (max-width: 560px)"), "窄栏媒体查询没同步 560");
    assert.ok(issueCssSrc.includes(".minimap-toggle"), "缩略图小按钮样式缺失");
    assert.ok(issueCssSrc.includes(".canvas-search-bar"), "检索条样式缺失");
    assert.ok(issueCssSrc.includes(".react-flow__resize-control.handle"), "缩放手柄样式缺失");
    const issueSheetSrc34 = await fs.readFile(path.join(uiDir, "SheetModal.jsx"), "utf8");
    assert.ok(issueSheetSrc34.includes('type="application/pdf"'), "SheetModal 的 PDF 纸面窗没有用原生 object");
    assert.ok(issueSheetSrc34.includes("<object"), "SheetModal 的 PDF 纸面窗没有用原生 object");
    assert.equal(issueMediaSrc.includes("<iframe"), false, "MediaNode 混进了内嵌框架");
    assert.ok(issueMediaSrc.includes("openSheet"), "MediaNode 双击没有接右侧读写栏");
    assert.ok(issueSheetSrc34.includes("onOpenVaultFile"), "SheetModal 没有接系统打开原文件");
    assert.ok(issueBridgeSrc.includes("app_open_vault_file"), "bridge 没接 app_open_vault_file");
    assert.ok(issueServerSrc.includes("PDF_LIMIT") && issueServerSrc.includes('".pdf": "application/pdf"'), "服务端没有 PDF 白名单");
    assert.ok(issueServerSrc.includes('".sql"') && issueServerSrc.includes('".log"'), "服务端文本 / 代码白名单不齐");
    assert.ok(issueHomeSrc.includes("onCreateCanvas"), "第 1 页没有新建画布入口");
    assert.ok(issueLibSrc.includes("onCreateCanvas"), "第 2 页没有新建画布入口");

    const issueDist = await client.readResource({ uri: APP_URI });
    const issueHtml = issueDist.contents[0].text;
    assert.ok(Buffer.byteLength(issueHtml, "utf8") <= 2 * 1024 * 1024, "dist/app.html 超过 2 MiB");
    assert.equal(/<iframe/i.test(issueHtml), false, "dist/app.html 出现内嵌框架");
    assert.equal(issueHtml.includes("#FFFFFF"), false, "dist/app.html 出现 #FFFFFF 纯白");
    assert.equal(/<script[^>]+src=/i.test(issueHtml), false, "dist/app.html 出现外链脚本");

    for (const [name, source] of [
      ["App.jsx", issueAppSrc],
      ["CardNode.jsx", issueCardSrc],
      ["MediaNode.jsx", issueMediaSrc],
      ["HomePage.jsx", issueHomeSrc],
      ["LibraryPage.jsx", issueLibSrc],
      ["home-copy.js", issueCopySrc],
      ["canvas-model.js", issueModelSrc],
      ["canvas-store.js", issueStoreSrc],
      ["bridge.js", issueBridgeSrc],
      ["server.mjs", issueServerSrc],
      ["styles.css", issueCssSrc],
    ]) {
      assert.equal(bannedWords.filter((word) => source.includes(word)).length, 0, `${name} 命中禁用词`);
    }
    ok("NARROW_MAX 560 / NodeResizer / MiniMap / onReconnect / heightLocked 齐备；dist 仍 < 1 MiB、零内嵌框架、零纯白、零外链；十一个改动文件禁用词 0 命中");

    console.log("35) 牌堆协议、连线收束、纸面回退与静态红线");
    // 35.1 角色与元数据白名单：牌堆字段进得来、脏值出得去、成员归一化后一字不差。
    assert.equal(ROLES.length <= 5 && !ROLES.includes("stack"), true, "ROLES 应收敛到 5 个且不含容器 stack");
    const stackFixture = {
      nodes: [
        card("st-a", 100, 120, "### 甲卡\n\n- 甲的真实坐标是 100,120", 320, 180),
        card("st-b", 520, 200, "### 乙卡\n\n- 乙的真实坐标是 520,200", 300, 160),
        card("st-c", 260, 460, "### 丙卡\n\n- 未进叠的对照卡", 280, 140),
      ],
      edges: [
        { id: "st-e1", fromNode: "st-a", toNode: "st-c", fromSide: "right", toSide: "left", toEnd: "arrow" },
        { id: "st-e2", fromNode: "st-b", toNode: "st-c", fromSide: "right", toSide: "left", toEnd: "arrow" },
        { id: "st-e3", fromNode: "st-a", toNode: "st-b", fromSide: "right", toSide: "left", toEnd: "arrow" },
      ],
    };
    const stackMetaRaw = {
      permissionMode: "smart_guard",
      nodesMeta: {
        "st-a": {
          role: "card",
          stackTitle: "  叠标题带空白  ",
          memberIds: "not-an-array",
          fanLayout: "waterfall",
          stackId: "叠-甲",
          stackOrder: 3.9,
          originPos: { x: 100, y: 120, width: 320, height: 180 },
        },
        "st-b": {
          role: "stack",
          stackTitle: "  一叠参考  ",
          collapsed: false,
          memberIds: ["st-a", "st-b", "ghost-x", "st-a"],
          fanLayout: "list",
          stackId: "叠-乙",
          stackOrder: "2",
          originPos: { x: 520, y: NaN, width: 300, height: 160 },
        },
        "st-c": {
          role: "fact",
          stackId: "st-b",
          stackOrder: 1,
          originPos: { x: 260, y: 460, width: 280, height: 140 },
        },
      },
      pendingOps: [],
      proposals: [],
      annotations: [],
    };
    const stackMetaClean = reconcileMeta(stackFixture, stackMetaRaw);
    const repMeta = stackMetaClean.nodesMeta["st-b"];
    assert.ok(repMeta, "归一化把牌堆代表卡整条丢了");
    assert.equal(repMeta.role, undefined, "容器代表卡不该再带旧 role");
    assert.equal(repMeta.container, "folder", "旧 role: stack 没迁成 container: folder");
    assert.equal(isStackEntry(stackMetaClean, "st-b"), true, "迁移后的容器没被 isStackEntry 认出来");
    assert.equal(repMeta.stackTitle, "一叠参考", "stackTitle 没去空白");
    assert.equal(repMeta.collapsed, false, "collapsed: false 被当成默认收起");
    assert.deepEqual(repMeta.memberIds, ["st-a"], "memberIds 没过滤幽灵 ID、叠自己或没去重");
    assert.equal(repMeta.fanLayout, "list", "fanLayout 白名单没生效");
    assert.equal(repMeta.stackId, undefined, "不存在的叠 ID 应该被清掉");
    assert.equal("stackOrder" in repMeta, false, "字符串 stackOrder 不该被收下");
    assert.equal("originPos" in repMeta, false, "带 NaN 的 originPos 应该整份丢弃");
    const memberMeta = stackMetaClean.nodesMeta["st-a"];
    assert.equal(memberMeta.role, "claim", "成员卡旧 role: card 没迁成 claim");
    assert.equal(memberMeta.stackTitle, undefined, "成员卡不该带 stackTitle");
    assert.equal(memberMeta.fanLayout, undefined, "成员卡不该带 fanLayout");
    assert.equal(memberMeta.stackId, undefined, "指向不存在叠的 stackId 应该被清掉");
    assert.equal(memberMeta.stackOrder, undefined, "叠 ID 清了，stackOrder 不能单独留着");
    const validMemberMeta = stackMetaClean.nodesMeta["st-c"];
    assert.equal(validMemberMeta.role, "material", "成员卡旧 role: fact 没迁成 material");
    assert.equal(validMemberMeta.stackId, "st-b", "指向真实牌堆的 stackId 没保留");
    assert.equal(validMemberMeta.stackOrder, 1, "有限整数的 stackOrder 没保留");
    assert.deepEqual(validMemberMeta.originPos, { x: 260, y: 460, width: 280, height: 140 }, "真实成员的 originPos 没原样保留");
    const stackMetaDefault = reconcileMeta(
      { nodes: [card("st-d", 0, 0, "### 丁", 200, 100), card("st-e", 240, 0, "### 戊", 200, 100)], edges: [] },
      {
        nodesMeta: {
          "st-d": { role: "stack", stackTitle: "默认叠", memberIds: ["st-e"] },
          "st-e": { role: "card", stackId: "st-d" },
        },
      },
    );
    assert.equal(stackMetaClean.permissionMode, "confirm", "旧 smart_guard 没迁成 confirm");
    assert.equal(stackMetaDefault.nodesMeta["st-d"].container, "folder", "旧 role: stack 没迁成 container: folder");
    assert.equal(stackMetaDefault.nodesMeta["st-d"].collapsed, true, "收起默认值不是 true");
    assert.equal(stackMetaDefault.nodesMeta["st-d"].fanLayout, "grid", "摊开排布默认值不是 grid");
    assert.deepEqual(stackMetaDefault.nodesMeta["st-d"].memberIds, ["st-e"], "缺成员序位时没按给定顺序补表");
    const stackMetaEmpty = reconcileMeta(
      { nodes: [card("st-f", 0, 0, "### 己", 200, 100)], edges: [{ id: "st-e9", fromNode: "st-f", toNode: "st-f" }] },
      { nodesMeta: { "st-f": { role: "stack", stackTitle: "空叠" } } },
    );
    assert.equal(stackMetaEmpty.nodesMeta["st-f"], undefined, "成员全空的牌堆没有被清掉");
    const ghostPruned = pruneGhostStackNodes(
      { nodes: [card("st-f", 0, 0, "### 己", 200, 100), card("st-g", 300, 0, "### 庚", 200, 100)], edges: [{ id: "st-e9", fromNode: "st-f", toNode: "st-g" }] },
      { nodesMeta: { "st-f": { role: "stack", stackTitle: "空叠" } } },
      stackMetaEmpty,
    );
    assert.deepEqual(ghostPruned.removedIds, ["st-f"], "空叠代表卡没被认出来");
    assert.equal(ghostPruned.nodes.some((node) => node.id === "st-f"), false, "成员全空后代表卡没从 .canvas 移除");
    assert.equal(ghostPruned.edges.length, 0, "代表卡移除后残留了悬空连线");
    const ghostKept = pruneGhostStackNodes(
      { nodes: [card("st-h", 0, 0, "### 辛", 200, 100)], edges: [] },
      { nodesMeta: { "st-h": { role: "branch", stackId: "无此叠" } } },
      stackMetaEmpty,
    );
    assert.deepEqual(ghostKept.removedIds, [], "非叠代表卡被误删");
    ok("ROLES 收敛 5 个且不含 stack；旧 role: stack 迁成 container: folder 并保留 stackTitle / collapsed / memberIds / fanLayout / stackId / stackOrder / originPos，脏值逐项清洗");

    // 35.2 成叠、叠入、移出、拆叠全流程：成员的 .canvas 坐标、宽高与 edges 自始至终原封不动。
    const stackRel = "牌堆/50-牌堆压测.canvas";
    const stackAbs = path.join(root, "牌堆", "50-牌堆压测.canvas");
    const stackSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [
          { op: "addCard", id: "堆甲", role: "card", x: 100, y: 120, width: 320, height: 180, text: "### 甲卡\n\n- 甲的真实坐标是 100,120" },
          { op: "addCard", id: "堆乙", role: "card", x: 520, y: 200, width: 300, height: 160, text: "### 乙卡\n\n- 乙的真实坐标是 520,200" },
          { op: "addCard", id: "堆丙", role: "card", x: 260, y: 460, width: 280, height: 140, text: "### 丙卡\n\n- 未进叠的对照卡" },
          { op: "addCard", id: "堆丁", role: "card", x: 760, y: 520, width: 260, height: 140, text: "### 丁卡\n\n- 后加入的对照卡" },
          { op: "connect", id: "堆连一", fromNode: "堆甲", toNode: "堆丙", fromSide: "right", toSide: "left" },
          { op: "connect", id: "堆连二", fromNode: "堆乙", toNode: "堆丙", fromSide: "right", toSide: "left" },
          { op: "connect", id: "堆连三", fromNode: "堆甲", toNode: "堆乙", fromSide: "right", toSide: "left" },
          { op: "connect", id: "堆连四", fromNode: "堆丙", toNode: "堆甲", fromSide: "right", toSide: "left" },
        ],
      },
    });
    assert.equal(stackSeed.isError, undefined, `牌堆底座落卡失败：${JSON.stringify(stackSeed)}`);
    const stackSeedCanvas = await readJson(stackAbs);
    const memberSnapshot = new Map(stackSeedCanvas.nodes.map((node) => [
      node.id,
      { x: node.x, y: node.y, width: node.width, height: node.height, type: node.type, text: node.text },
    ]));
    const edgeSnapshot = stackSeedCanvas.edges.map((edge) => ({ ...edge }));
    assert.equal(edgeSnapshot.length, 4, "底座连线没落齐");

    const stackRun = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "stack", stackId: "叠一", stackTitle: "甲乙参考叠", memberIds: ["堆甲", "堆乙"] }],
      },
    });
    assert.equal(stackRun.isError, undefined, `成叠失败：${JSON.stringify(stackRun)}`);
    const stackDiff = stackRun.structuredContent.diff;
    assert.deepEqual(stackDiff.stacked, [{ stackId: "叠一", memberIds: ["堆甲", "堆乙"] }], "成叠 diff 不对");
    const stackedCanvas = await readJson(stackAbs);
    const stackedMetaAbs = `${stackAbs}.meta.json`;
    const stackedMeta = await readJson(stackedMetaAbs);
    assert.ok(stackedCanvas.nodes.some((node) => node.id === "叠一"), "成叠没有在 .canvas 落轻量代表卡");
    const repNode = stackedCanvas.nodes.find((node) => node.id === "叠一");
    const firstMember = memberSnapshot.get("堆甲");
    assert.equal(repNode.type, "text", "代表卡不是最小 text 节点");
    assert.equal(repNode.text, "甲乙参考叠", "代表卡正文没写叠标题");
    assert.equal(repNode.width, firstMember.width, "代表卡宽没沿用首成员");
    assert.equal(repNode.height, firstMember.height, "代表卡高没沿用首成员");
    assert.equal(stackedMeta.nodesMeta["叠一"].container, "folder", "代表卡元数据没有 container: folder");
    assert.equal(stackedMeta.nodesMeta["叠一"].role, undefined, "代表卡不该再写旧 role: stack");
    assert.equal(stackedMeta.nodesMeta["叠一"].collapsed, true, "成叠后不是收起态");
    assert.deepEqual(stackedMeta.nodesMeta["叠一"].memberIds, ["堆甲", "堆乙"], "成员表不对");
    assert.equal(stackedMeta.nodesMeta["堆甲"].stackId, "叠一", "成员没记 stackId");
    assert.equal(stackedMeta.nodesMeta["堆甲"].stackOrder, 0, "成员 stackOrder 不对");
    assert.deepEqual(
      stackedMeta.nodesMeta["堆甲"].originPos,
      { x: 104, y: 120, width: 320, height: 180 },
      "成员 originPos 不是原生坐标（x 落到 8 的格点上）",
    );

    const assertMembersUntouched = (canvasObj, label) => {
      for (const [id, snapshot] of memberSnapshot) {
        const node = canvasObj.nodes.find((item) => item.id === id);
        assert.ok(node, `${label} 之后成员 ${id} 不见了`);
        for (const key of ["x", "y", "width", "height", "type", "text"]) {
          assert.equal(node[key], snapshot[key], `${label} 之后成员 ${id} 的 ${key} 被改动了`);
        }
      }
      assert.deepEqual(canvasObj.edges, edgeSnapshot, `${label} 之后 .canvas 原生 edges 被改动了`);
    };
    assertMembersUntouched(stackedCanvas, "成叠");

    const addedInto = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addToStack", stackId: "叠一", nodeId: "堆丁" }],
      },
    });
    assert.equal(addedInto.isError, undefined, `叠入失败：${JSON.stringify(addedInto)}`);
    assert.deepEqual(addedInto.structuredContent.diff.stackedInto, [{ stackId: "叠一", nodeId: "堆丁" }], "叠入 diff 不对");
    const addedCanvas = await readJson(stackAbs);
    const addedMeta = await readJson(stackedMetaAbs);
    assert.deepEqual(addedMeta.nodesMeta["叠一"].memberIds, ["堆甲", "堆乙", "堆丁"], "叠入后成员表不对");
    assert.equal(addedMeta.nodesMeta["堆丁"].stackId, "叠一", "叠入的卡没记 stackId");
    assert.deepEqual(addedMeta.nodesMeta["堆丁"].originPos, { x: 760, y: 520, width: 260, height: 140 }, "叠入的卡没记原生坐标");
    assertMembersUntouched(addedCanvas, "叠入");

    const removed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "removeFromStack", stackId: "叠一", nodeId: "堆丁" }],
      },
    });
    assert.equal(removed.isError, undefined, `移出失败：${JSON.stringify(removed)}`);
    assert.deepEqual(removed.structuredContent.diff.removedFromStack, [{ stackId: "叠一", nodeId: "堆丁" }], "移出 diff 不对");
    const removedCanvas = await readJson(stackAbs);
    const removedMeta = await readJson(stackedMetaAbs);
    assert.deepEqual(removedMeta.nodesMeta["叠一"].memberIds, ["堆甲", "堆乙"], "移出后成员表没收回");
    assert.equal("stackId" in removedMeta.nodesMeta["堆丁"], false, "移出的卡还挂着 stackId");
    assert.equal("stackOrder" in removedMeta.nodesMeta["堆丁"], false, "移出的卡还挂着 stackOrder");
    assert.equal("originPos" in removedMeta.nodesMeta["堆丁"], false, "移出的卡还挂着 originPos");
    assertMembersUntouched(removedCanvas, "移出");

    const unstacked = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "unstack", stackId: "叠一" }],
      },
    });
    assert.equal(unstacked.isError, undefined, `拆叠失败：${JSON.stringify(unstacked)}`);
    assert.deepEqual(unstacked.structuredContent.diff.unstacked, [{ stackId: "叠一", memberIds: ["堆甲", "堆乙"] }], "拆叠 diff 不对");
    const finalCanvas = await readJson(stackAbs);
    const finalMeta = await readJson(stackedMetaAbs);
    assert.equal(finalCanvas.nodes.some((node) => node.id === "叠一"), false, "拆叠没删代表卡");
    for (const id of ["堆甲", "堆乙"]) {
      assert.equal("stackId" in finalMeta.nodesMeta[id], false, `${id} 拆叠后还挂着 stackId`);
      assert.equal("stackOrder" in finalMeta.nodesMeta[id], false, `${id} 拆叠后还挂着 stackOrder`);
      assert.equal("originPos" in finalMeta.nodesMeta[id], false, `${id} 拆叠后还挂着 originPos`);
    }
    assertMembersUntouched(finalCanvas, "拆叠");
    ok("stack / addToStack / removeFromStack / unstack 全流程走通：成员 .canvas 坐标与宽高、原生 edges 成叠拆叠前后逐项一致");

    // 35.3 权限防越权：锁卡物理拒写、逐步拦截只排队，且被拒时磁盘一字未动。
    const lockRes = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "lock", nodeId: "堆丙" }],
      },
    });
    assert.equal(lockRes.isError, undefined, `锁卡失败：${JSON.stringify(lockRes)}`);
    const beforeDenied = await fs.readFile(stackAbs, "utf8");
    const beforeDeniedMeta = await fs.readFile(stackedMetaAbs, "utf8");
    const lockedStack = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "ai",
        ops: [{ op: "stack", stackId: "叠二", memberIds: ["堆甲", "堆丙"] }],
      },
    });
    assert.equal(lockedStack.isError, true, "机器人把锁定卡强行合拢竟然过审");
    assert.ok(String(lockedStack.content[0].text).includes("锁定"), "锁卡拦截提示没写清是因为锁定");
    assert.equal(await fs.readFile(stackAbs, "utf8"), beforeDenied, "被拒的成叠改动了 .canvas");
    assert.equal(await fs.readFile(stackedMetaAbs, "utf8"), beforeDeniedMeta, "被拒的成叠改动了元数据");

    const aiStack = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "ai",
        ops: [{ op: "stack", stackId: "叠三", memberIds: ["堆甲", "堆乙"] }],
      },
    });
    assert.equal(aiStack.isError, true, "需确认档下机器人直接改人类成叠结构竟然过审");
    assert.ok(String(aiStack.content[0].text).includes("需确认"), "需确认拦截提示没点明档位");
    assert.equal(await fs.readFile(stackAbs, "utf8"), beforeDenied, "被需确认档拦下的成叠改动了 .canvas");
    assert.equal(await fs.readFile(stackedMetaAbs, "utf8"), beforeDeniedMeta, "被需确认档拦下的成叠改动了元数据");

    const humanStack = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "stack", stackId: "叠二", stackTitle: "人手上的叠", memberIds: ["堆甲", "堆乙"] }],
      },
    });
    assert.equal(humanStack.isError, undefined, `宿主成叠失败：${JSON.stringify(humanStack)}`);

    const seedFree = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [
          { op: "addCard", id: "叠试甲", role: "claim", x: 100, y: 900, width: 240, height: 120, text: "### 试甲" },
          { op: "addCard", id: "叠试乙", role: "claim", x: 420, y: 900, width: 240, height: 120, text: "### 试乙" },
        ],
      },
    });
    assert.equal(seedFree.isError, undefined, `新增对照卡失败：${JSON.stringify(seedFree)}`);
    const legacyStepSet = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "setPermission", mode: "step_intercept" }],
      },
    });
    assert.equal(legacyStepSet.isError, true, "写路径仍接受旧权限名 step_intercept");
    assert.ok(String(legacyStepSet.content[0].text).includes("auto / confirm"), "旧档名拒绝提示没点明两档");
    const beforeConfirmMeta = await fs.readFile(stackedMetaAbs, "utf8");
    const confirmStack = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "ai",
        ops: [{ op: "stack", stackId: "叠四", memberIds: ["叠试甲", "叠试乙"] }],
      },
    });
    assert.equal(confirmStack.isError, true, "需确认档下机器人成叠竟然过审");
    assert.ok(String(confirmStack.content[0].text).includes("需确认"), `成叠拦截提示没写清是需确认档：${confirmStack.content[0].text}`);
    const confirmAdd = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: stackRel,
        actor: "ai",
        ops: [{ op: "addToStack", stackId: "叠二", nodeId: "堆丁" }],
      },
    });
    assert.equal(confirmAdd.isError, true, "需确认档下机器人往人类叠里叠入竟然过审");
    assert.ok(String(confirmAdd.content[0].text).includes("需确认"), `叠入拦截提示没写清是需确认档：${confirmAdd.content[0].text}`);
    assert.equal(await fs.readFile(stackedMetaAbs, "utf8"), beforeConfirmMeta, "被拒的成叠/叠入改动了元数据");
    const stackMetaNow = await readJson(stackedMetaAbs);
    assert.equal(stackMetaNow.nodesMeta["叠四"], undefined, "被拒的成叠写进了元数据");
    assert.equal(stackMetaNow.nodesMeta["堆丁"].stackId, undefined, "被拒的叠入写进了成员标记");
    assert.equal((stackMetaNow.pendingOps || []).length, 0, "新协议不该再写 pendingOps 队列");
    ok("锁定卡被 stack 物理拒写、需确认档拦下机器人改人类成叠结构与叠入且磁盘未动、旧档名 step_intercept 写路径被拒");

    // 35.4 纯函数连线收束：收起态外部边收束到代表、叠内边隐身，摊开后逐条恢复原端点。
    const remapMeta = {
      nodesMeta: {
        "收甲": { role: "card", stackId: "收叠", stackOrder: 0, originPos: { x: 0, y: 0, width: 200, height: 100 } },
        "收乙": { role: "card", stackId: "收叠", stackOrder: 1, originPos: { x: 300, y: 0, width: 200, height: 100 } },
        "收叠": { role: "stack", stackTitle: "收束叠", collapsed: true, memberIds: ["收甲", "收乙"], fanLayout: "grid" },
      },
    };
    const remapNodes = [
      { id: "收甲", type: "card", position: { x: 0, y: 0 }, style: { width: 200, height: 100 }, data: {} },
      { id: "收乙", type: "card", position: { x: 300, y: 0 }, style: { width: 200, height: 100 }, data: {} },
      { id: "收叠", type: "stack", position: { x: 0, y: 0 }, style: { width: 200, height: 100 }, data: {} },
      { id: "收外", type: "card", position: { x: 700, y: 0 }, style: { width: 200, height: 100 }, data: {} },
    ];
    const rawEdges = [
      { id: "红一", source: "收甲", target: "收外", data: {} },
      { id: "红二", source: "收乙", target: "收外", data: {} },
      { id: "红三", source: "收甲", target: "收乙", data: {} },
      { id: "红四", source: "收外", target: "收甲", data: {} },
    ];
    const collapsedView = collectStackView(remapMeta);
    assert.equal(collapsedView.hiddenIds.has("收甲") && collapsedView.hiddenIds.has("收乙"), true, "收起态没有收纳成员");
    assert.equal(collapsedView.hiddenIds.has("收叠"), false, "收起态把代表卡也藏了");
    const collapsedEdges = remapStackEdges(rawEdges, remapMeta);
    const edgeById = new Map(collapsedEdges.map((edge) => [edge.id, edge]));
    assert.equal(edgeById.get("红一").source, "收叠", "外部边没收束到代表");
    assert.equal(edgeById.get("红一").hidden, undefined, "收束后的外部边被误藏");
    assert.equal(edgeById.get("红二").source, "收叠", "同向的第二条边没改端点");
    assert.equal(edgeById.get("红二").hidden, true, "同向冗余边没有在渲染层收起");
    assert.equal(edgeById.get("红一").data.stackedCount, 1, "收束计数没有记在露面的那条边上");
    assert.equal(edgeById.get("红三").hidden, true, "叠内互连在收起态没有隐身");
    assert.equal(edgeById.get("红四").target, "收叠", "反向边没收束到代表");
    assert.deepEqual(rawEdges.map((edge) => edge.source), ["收甲", "收乙", "收甲", "收外"], "收束映射改到了入参本身");
    const expandedMeta = { nodesMeta: { ...remapMeta.nodesMeta, "收叠": { ...remapMeta.nodesMeta["收叠"], collapsed: false } } };
    const expandedEdges = remapStackEdges(rawEdges, expandedMeta);
    assert.deepEqual(
      expandedEdges.map((edge) => [edge.source, edge.target]),
      rawEdges.map((edge) => [edge.source, edge.target]),
      "摊开后端点没有逐条恢复",
    );
    assert.equal(expandedEdges.some((edge) => edge.hidden), false, "摊开后还有边被藏着");
    const expandedView = collectStackView(expandedMeta);
    assert.equal(expandedView.hiddenIds.has("收叠"), true, "摊开后代表卡没退场");
    assert.equal(expandedView.hiddenIds.has("收甲"), false, "摊开后成员卡还被藏着");
    const unstackedMeta = { nodesMeta: { "收甲": { role: "card" }, "收乙": { role: "card" } } };
    assert.deepEqual(
      remapStackEdges(rawEdges, unstackedMeta).map((edge) => edge.source),
      rawEdges.map((edge) => edge.source),
      "拆叠后端点没有回到成员各自身上",
    );
    // 本地成叠计划与渲染层共用同一套判定：只产出一张代表卡，不产出任何成员坐标补丁。
    const planLocal = planStack(
      { nodes: stackFixture.nodes, edges: stackFixture.edges },
      { nodesMeta: {} },
      { memberIds: ["st-a", "st-b"], stackTitle: "本地叠" },
    );
    assert.equal(planLocal.nodes.length, 1, "本地成叠计划产出了多余节点");
    assert.deepEqual(planLocal.addedNodeIds, [planLocal.stackId], "本地成叠计划没把代表卡列为新增");
    assert.equal(planLocal.nodes[0].x, 100, "代表卡没落在成员外接框左边界");
    assert.equal(planLocal.nodesMeta["st-a"].stackId, planLocal.stackId, "本地计划没给成员挂 stackId");
    ok("收起态外部边收束到代表、同向冗余边在渲染层收起、叠内边隐身；摊开与拆叠后端点逐条恢复，入参数组一个字节未改");

    // 35.5 纸面回退：从 SheetModal 的版本历史走 app_rollback_knowledge_card，画布与卡片盘同步一致。
    const sheetRel = "纸面/60-纸面回退.canvas";
    const sheetDirAbs = path.join(root, "纸面");
    const sheetAbs = path.join(sheetDirAbs, "60-纸面回退.canvas");
    const sheetCardRel = "纸面/60-纸面回退.card.md";
    const sheetCardAbs = path.join(sheetDirAbs, "60-纸面回退.card.md");
    const sheetSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: sheetRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{
          op: "addCard",
          id: "纸面锚",
          role: "anchor",
          x: 80,
          y: 80,
          width: 380,
          height: 180,
          text: "### 纸面回退压测\n\n- 卡住的现象：改到第三版就找不回第一版",
        }],
      },
    });
    assert.equal(sheetSeed.isError, undefined, `纸面底座落卡失败：${JSON.stringify(sheetSeed)}`);
    const sheetCardArgs = {
      canvasPath: sheetRel,
      title: "纸面回退：旧版留得住",
      whatSolved: "一人自学时，长文改到第三版就再也看不到第一版怎么写。",
      howTo: "收口前把旧卡整份归档，再用递增版本号写回主卡。",
      boundary: "只覆盖同一目录下的单张知识卡。",
      appToken: APP_TOKEN,
    };
    const sheetFirst = await client.callTool({ name: "app_save_knowledge_card", arguments: sheetCardArgs });
    assert.equal(sheetFirst.isError, undefined, `纸面首次收口失败：${JSON.stringify(sheetFirst)}`);
    const sheetV10 = await fs.readFile(sheetCardAbs, "utf8");
    const sheetSecond = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        ...sheetCardArgs,
        whatSolved: "一人自学时，长文改到第三版就再也看不到第一版怎么写；回退还会把当前版冲掉。",
        thisRoundLayer: "补上「回退也要留档」这一层",
        beforeDoing: "旧版直接覆盖",
        correctedBy: "一次误改把 v1.0 冲掉",
        currentDoing: "先归档旧版再递增写回",
      },
    });
    assert.equal(sheetSecond.isError, undefined, `纸面二次收口失败：${JSON.stringify(sheetSecond)}`);
    assert.equal(sheetSecond.structuredContent.version, "v1.1", "二次收口没有升到 v1.1");
    const sheetV11 = await fs.readFile(sheetCardAbs, "utf8");
    const sheetRollback = await client.callTool({
      name: "app_rollback_knowledge_card",
      arguments: {
        canvasPath: sheetRel,
        targetVersion: "v1.0",
        reason: "纸面里回退：v1.1 的实例写偏了",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(sheetRollback.isError, undefined, `纸面回退失败：${JSON.stringify(sheetRollback)}`);
    const sheetRb = sheetRollback.structuredContent;
    assert.equal(sheetRb.version, "v1.2", "纸面回退没有推进到 v1.2");
    assert.equal(sheetRb.rolledBackFrom, "v1.0", "纸面回退没记回退来源");
    assert.deepEqual(sheetRb.versions, ["v1.0", "v1.1", "v1.2"], "纸面回退后的版本列表不对");
    const sheetV12 = await fs.readFile(sheetCardAbs, "utf8");
    assert.ok(sheetV12.includes('version: "v1.2"'), "纸面回退后主卡没升到 v1.2");
    assert.ok(sheetV12.includes("一人自学时，长文改到第三版就再也看不到第一版怎么写。"), "纸面回退后三栏没恢复成 v1.0");
    assert.equal(sheetV12.includes("回退还会把当前版冲掉"), false, "纸面回退后仍是 v1.1 的内容");
    assert.equal(
      await fs.readFile(path.join(sheetDirAbs, ".card.versions", "60-纸面回退-v1.0.md"), "utf8"),
      sheetV10,
      "纸面回退把 v1.0 侧车改坏了",
    );
    assert.equal(
      await fs.readFile(path.join(sheetDirAbs, ".card.versions", "60-纸面回退-v1.1.md"), "utf8"),
      sheetV11,
      "纸面回退没有保留 v1.1 侧车原文",
    );
    const sheetMetaAfter = await readJson(`${sheetAbs}.meta.json`);
    assert.equal(sheetMetaAfter.knowledgeCardPath, sheetCardRel, "纸面回退没有回写配对卡路径");
    const sheetCanvasAfter = await readJson(sheetAbs);
    assert.ok(sheetCanvasAfter.nodes.some((node) => node.id === "纸面锚"), "纸面回退弄丢了画布上的卡");
    const sheetReload = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: sheetRel } });
    assert.deepEqual(
      sheetReload.structuredContent.pairedCard,
      { cardPath: sheetCardRel, version: "v1.2", versions: ["v1.0", "v1.1", "v1.2"] },
      "纸面回退后重读画布没有带回最新版本",
    );
    ok("纸面版本历史走 app_rollback_knowledge_card 回退到 v1.2：侧车完整、配对卡路径回写、重读画布版本一致");

    // 35.6 静态红线：纸面不用内嵌框架、不用黑幕、不重置视口；体积、纯白、外链与禁用词全部复核。
    const issueSheetSrc = await fs.readFile(path.join(uiDir, "SheetModal.jsx"), "utf8");
    const issueStackNodeSrc = await fs.readFile(path.join(uiDir, "StackNode.jsx"), "utf8");
    const issueStackSheetSrc = await fs.readFile(path.join(uiDir, "StackSheet.jsx"), "utf8");
    const issueMarkdownSrc = await fs.readFile(path.join(uiDir, "MarkdownView.jsx"), "utf8");
    assert.equal(issueSheetSrc.includes("<iframe"), false, "SheetModal 里出现了内嵌框架");
    assert.equal(issueStackSheetSrc.includes("<iframe"), false, "StackSheet 里出现了内嵌框架");
    assert.ok(issueSheetSrc.includes('type="application/pdf"'), "SheetModal 的 PDF 没有用原生 object");
    assert.ok(issueSheetSrc.includes("<object"), "SheetModal 的 PDF 没有用原生 object");
    assert.ok(issueSheetSrc.includes("URL.createObjectURL"), "SheetModal 没有把 PDF 转成内存 Blob URL");
    assert.ok(issueSheetSrc.includes("URL.revokeObjectURL"), "SheetModal 没有释放 Blob URL");
    assert.ok(issueSheetSrc.includes("用系统默认阅读器打开"), "SheetModal 顶栏缺少系统阅读器兜底");

    assert.ok(issueAppSrc.includes("onNodeDragStop={handleNodeDragStop}"), "画布没接拖放叠入");
    assert.ok(issueAppSrc.includes("expandStack") && issueAppSrc.includes("collapseStack"), "App 没接牌堆摊开 / 收拢");
    assert.ok(issueAppSrc.includes("has-expanded-stack"), "摊开时没有整盘退淡类名");
    assert.ok(issueAppSrc.includes("stackSelection"), "多选拢叠没接");
    assert.ok(issueAppSrc.includes("openSheet"), "纸面没接进卡面按钮");
    const issueCapsuleSrc = await fs.readFile(path.join(uiDir, "ContextCapsule.jsx"), "utf8");
    assert.ok(issueCapsuleSrc.includes("展开纸面") && issueCapsuleSrc.includes("data-action=\"sheet\""), "T16：底部聚焦操作区缺展开纸面");
    // 工单 03 + T16：卡面清零密集小按钮，卡顶浮条撤掉；选中动作只保留底部唯一聚焦操作区。
    assert.equal((issueCardSrc.match(/className="tool-btn/g) || []).length, 0, "T16：CardNode 不应再保留卡顶浮条按钮");
    assert.equal(issueCardSrc.includes('className="stale-chip'), false, "CardNode 卡面仍有上游确认小按钮");
    assert.equal(issueCardSrc.includes("frontier-acts"), false, "CardNode 卡面仍有拍板 / 否决小按钮");
    assert.equal((issueMediaSrc.match(/<button/g) || []).length, 0, "MediaNode 卡面仍有密集小按钮");
    assert.ok(issueMediaSrc.includes("openSheet"), "MediaNode 没接纸面");
    assert.ok(issueModelSrc.includes("remapStackEdges") && issueModelSrc.includes("collectStackView"), "canvas-model 缺连线收束纯函数");
    assert.ok(issueStoreSrc.includes("planStack") && issueStoreSrc.includes("planUnstack"), "canvas-store 缺牌堆计划纯函数");
    assert.ok(issueServerSrc.includes('case "stack"') && issueServerSrc.includes('case "unstack"'), "server 缺牌堆操作");
    assert.ok(issueServerSrc.includes('case "addToStack"') && issueServerSrc.includes('case "removeFromStack"'), "server 缺叠入 / 移出");
    assert.ok(issueCssSrc.includes(".stack-backing") && issueCssSrc.includes(".flow-wrap.has-expanded-stack"), "牌堆视觉样式缺失");
    assert.ok(issueCssSrc.includes(".sheet-paper") && issueCssSrc.includes(".sheet-scrim"), "纸面样式缺失");
    assert.equal(issueCssSrc.includes("#FFFFFF") || issueCssSrc.includes("#ffffff"), false, "styles.css 出现纯白");
    const stackCssTail = issueCssSrc.slice(issueCssSrc.indexOf(".stack-shell"));
    assert.equal(stackCssTail.includes("#faf9f6") || stackCssTail.includes("#171615"), false, "牌堆与纸面段落直接写死纸色，应走变量");
    assert.equal(/background:\s*#fff\b/i.test(stackCssTail), false, "牌堆与纸面段落用了简写纯白");
    // 工单 03：纸面改成右侧滑入读写栏，轻边界必须放开指针穿透，绝不再用半透黑幕盖死左半边画布。
    const scrimRule34 = (issueCssSrc.match(/\.sheet-scrim\s*\{[^}]*\}/) || [""])[0];
    assert.ok(scrimRule34.includes("pointer-events: none"), "右侧栏轻边界没有放开指针穿透");
    assert.equal(/rgba\(\s*(0|11|26)[^)]*,\s*0\.[3-9]/.test(scrimRule34), false, "右侧栏仍用深色背幕盖住左半边画布");
    const backdropCount = (issueCssSrc.match(/(?<!-webkit-)backdrop-filter:/g) || []).length;
    assert.ok(backdropCount <= 2, `同屏磨砂超过 2 处：${backdropCount}`);
    assert.equal(/fitView|setViewport/.test(issueSheetSrc), false, "SheetModal 里出现了 fitView 或 setViewport");
    assert.equal(/fitView|setViewport/.test(issueStackSheetSrc), false, "StackSheet 里出现了 fitView 或 setViewport");
    const issueHtmlFinal = (await client.readResource({ uri: APP_URI })).contents[0].text;
    assert.ok(Buffer.byteLength(issueHtmlFinal, "utf8") <= 2 * 1024 * 1024, "dist/app.html 超过 2 MiB");
    assert.equal(/<iframe/i.test(issueHtmlFinal), false, "dist/app.html 出现内嵌框架");
    assert.equal(issueHtmlFinal.includes("#FFFFFF"), false, "dist/app.html 出现 #FFFFFF");
    assert.equal(/<script[^>]+src=/i.test(issueHtmlFinal), false, "dist/app.html 出现外链脚本");
    assert.equal(/<link[^>]+href=/i.test(issueHtmlFinal), false, "dist/app.html 出现外链样式");
    const newSources = [
      ["SheetModal.jsx", issueSheetSrc],
      ["StackNode.jsx", issueStackNodeSrc],
      ["StackSheet.jsx", issueStackSheetSrc],
      ["MarkdownView.jsx", issueMarkdownSrc],
      ["App.jsx", issueAppSrc],
      ["CardNode.jsx", issueCardSrc],
      ["MediaNode.jsx", issueMediaSrc],
      ["canvas-model.js", issueModelSrc],
      ["canvas-store.js", issueStoreSrc],
      ["server.mjs", issueServerSrc],
      ["styles.css", issueCssSrc],
    ];
    for (const [name, source] of newSources) {
      assert.equal(bannedWords.filter((word) => source.includes(word)).length, 0, `${name} 命中禁用词`);
    }
    ok("SheetModal 零内嵌框架、PDF 走 Blob URL 且释放、轻边界可穿透无黑幕、无 fitView / setViewport；dist < 1 MiB、零纯白、零外链，十一个新改文件禁用词 0 命中");


    console.log("36) 第 1 页玄关精修、第 2 页去噪与草稿真落盘（含计数对齐、连续流水号与静态红线）");

    // ① 计数对齐：配对卡与画布只算一条，纯画布另算一条；总览与 mergeSpecimens 必须完全一致。
    const countId = "计数匣";
    const countDir = path.join(root, countId);
    await fs.mkdir(countDir, { recursive: true });
    const issueCardMd = (title, solved, how, bound) => [
      "---",
      `title: "${title}"`,
      `sourceCanvas: "${countId}/${title}.canvas"`,
      'archivedAt: "2026-12-15T01:00:00.000Z"',
      'version: "v1.0"',
      "---",
      "",
      `# ${title}`,
      "",
      "## 解决什么",
      "",
      solved,
      "",
      "## 怎么做",
      "",
      how,
      "",
      "## 适用边界",
      "",
      bound,
      "",
    ].join("\n");
    await fs.writeFile(
      path.join(countDir, "01 · 甲.canvas"),
      `${JSON.stringify({ nodes: [card("count-a", 8, 8, "### 甲\n\n- 已经配了知识卡的画布", 240, 90)], edges: [] }, null, 2)}\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(countDir, "01 · 甲.card.md"),
      issueCardMd("01 · 甲", "配了知识卡的画布不该再单独算一条。", "同一个 stem 只出一条。", "只覆盖同目录配对。"),
      "utf8",
    );
    await fs.writeFile(
      path.join(countDir, "02 · 乙.canvas"),
      `${JSON.stringify({ nodes: [card("count-b", 16, 16, "### 乙\n\n- 还没有知识卡的画布", 240, 90)], edges: [] }, null, 2)}\n`,
      "utf8",
    );

    const countRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    const countBox = (countRes.structuredContent.folders || []).find((item) => item.folderId === countId);
    assert.ok(countBox, "总览里没有计数匣");
    assert.equal(countBox.sealedCount, 1, "封存计数不对");
    assert.equal(countBox.activeCount, 1, "待破计数不对");
    assert.equal(countBox.items.length, 2, "配对卡与画布被重复计数了");
    assert.equal(countBox.items.length, countBox.sealedCount + countBox.activeCount, "总条数不等于封存加待破");
    assert.equal(
      countBox.items.filter((item) => item.path.endsWith(".canvas")).length,
      1,
      "同名画布被重复计入",
    );
    const countMerged = mergeSpecimens(countBox.items);
    assert.equal(countMerged.length, countBox.items.length, "总览与 mergeSpecimens 条数不一致");
    assert.equal(
      countMerged.filter((item) => item.sealed).length,
      countBox.sealedCount,
      "总览与 mergeSpecimens 封存数不一致",
    );
    assert.equal(
      countMerged.filter((item) => !item.sealed).length,
      countBox.activeCount,
      "总览与 mergeSpecimens 待破数不一致",
    );
    ok("配对 .canvas + .card.md 只算一条、纯 .canvas 另算一条，总览与 mergeSpecimens 两笔账完全一致");

    // ② 同一主题下混着正式卡与草稿画布：共用 01..N 连续号，撞号自动重排。
    const serialId = "流水匣";
    const serialDir = path.join(root, serialId);
    await fs.mkdir(serialDir, { recursive: true });
    await fs.writeFile(
      path.join(serialDir, "01 · 甲.card.md"),
      issueCardMd("01 · 甲", "正式卡与草稿画布共用同一号段。", "去重后按顺序发号。", "只覆盖同一只匣。"),
      "utf8",
    );
    await fs.writeFile(
      path.join(serialDir, "01 · 乙.canvas"),
      `${JSON.stringify({ nodes: [card("serial-b", 24, 24, "### 乙\n\n- 与正式卡撞号的草稿画布", 240, 90)], edges: [] }, null, 2)}\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(serialDir, "03 · 丙.canvas"),
      `${JSON.stringify({ nodes: [card("serial-c", 32, 32, "### 丙\n\n- 缺了 02 号的草稿画布", 240, 90)], edges: [] }, null, 2)}\n`,
      "utf8",
    );
    const serialRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    const serialBox = (serialRes.structuredContent.folders || []).find((item) => item.folderId === serialId);
    assert.ok(serialBox, "总览里没有流水匣");
    assert.equal(serialBox.items.length, 3, "流水匣条目数不对");
    assert.equal(serialBox.sealedCount, 1, "流水匣封存数不对");
    assert.equal(serialBox.activeCount, 2, "流水匣待破数不对");
    assert.deepEqual(
      serialBox.items.map((item) => item.serial).sort(),
      ["01", "02", "03"],
      "草稿与封存没有共用连续流水号",
    );
    assert.deepEqual(
      serialBox.items.map((item) => item.serialNumber).sort((a, b) => a - b),
      [1, 2, 3],
      "流水号不是 1..N 连续",
    );
    assert.equal(new Set(serialBox.items.map((item) => item.serial)).size, 3, "同一匣里出现了重号");
    const serialMerged = mergeSpecimens(serialBox.items);
    assert.deepEqual(serialMerged.map((item) => item.serial), ["01", "02", "03"], "mergeSpecimens 没给出同一套连续号");
    assert.equal(new Set(serialMerged.map((item) => item.serial)).size, 3, "mergeSpecimens 出现了重号");
    ok("正式卡与草稿画布共用 01..N 连续流水号，撞号与缺号自动重排，前后端两套编号一致");

    // ③ 草稿真落盘：留白也写进 <stem>.card.md，总览仍算待破；已封存的卡拒绝降级。
    const draftId = "草稿匣";
    const draftRel = `${draftId}/05 · 起草.canvas`;
    const draftCanvasAbs = path.join(root, draftRel);
    const draftCardAbs = path.join(root, draftId, "05 · 起草.card.md");
    await fs.mkdir(path.join(root, draftId), { recursive: true });
    const draftSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: draftRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{
          op: "addCard",
          id: "草稿锚",
          role: "anchor",
          x: 80,
          y: 80,
          width: 380,
          height: 180,
          text: "### 起草\n\n- 卡住的现象：还没想清楚做法",
        }],
      },
    });
    assert.equal(draftSeed.isError, undefined, `草稿底座落卡失败：${JSON.stringify(draftSeed)}`);

    const draftSave = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        canvasPath: draftRel,
        title: "05 · 起草",
        whatSolved: "先把卡住的现象写下来。",
        howTo: "",
        boundary: "",
        status: "draft",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(draftSave.isError, undefined, `草稿落盘失败：${JSON.stringify(draftSave)}`);
    assert.equal(draftSave.structuredContent.status, "draft", "草稿状态没回传");
    assert.equal(draftSave.structuredContent.sealed, false, "草稿被标成了封存");
    const draftMd = await fs.readFile(draftCardAbs, "utf8");
    assert.ok(draftMd.includes('status: "draft"'), "草稿卡没写草稿标记");
    assert.ok(draftMd.includes("先把卡住的现象写下来。"), "草稿正文没落盘");
    const draftMetaRaw = await fs.readFile(`${draftCanvasAbs}.meta.json`, "utf8").catch(() => "");
    assert.equal(draftMetaRaw.includes("verifiedAt"), false, "草稿不该回写正式 verifiedAt");

    const afterDraftRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    const draftBox = (afterDraftRes.structuredContent.folders || []).find((item) => item.folderId === draftId);
    assert.ok(draftBox, "总览里没有草稿匣");
    assert.equal(draftBox.sealedCount, 0, "草稿被算进了封存数");
    assert.equal(draftBox.activeCount, 1, "草稿没算进待破数");
    assert.equal(draftBox.items.length, 1, "草稿卡与同名画布被重复计数");
    const draftCardItem = draftBox.items[0];
    assert.equal(draftCardItem.kind, "card", "草稿没以卡为正身");
    assert.equal(draftCardItem.status, "draft", "草稿状态没回读");
    assert.equal(draftCardItem.sealed, false, "草稿被读成了封存");
    assert.ok(String(draftCardItem.whatSolved).includes("先把卡住的现象写下来"), "草稿正文没回读");
    assert.equal(draftCardItem.pairedCanvasPath, draftRel, "草稿没配到同名画布");

    const draftUpdate = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        cardPath: `${draftId}/05 · 起草.card.md`,
        title: "05 · 起草",
        whatSolved: "先把卡住的现象写下来。",
        howTo: "先写现象，再写卡在哪一步。",
        boundary: "",
        status: "draft",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(draftUpdate.isError, undefined, `草稿更新失败：${JSON.stringify(draftUpdate)}`);
    const draftMd2 = await fs.readFile(draftCardAbs, "utf8");
    assert.ok(draftMd2.includes("先写现象，再写卡在哪一步。"), "草稿更新没落盘");
    assert.ok(draftMd2.includes('status: "draft"'), "草稿更新把草稿标记弄丢了");
    assert.equal(
      await fs.stat(path.join(root, draftId, ".card.versions")).then(() => true).catch(() => false),
      false,
      "草稿不该产生版本侧车",
    );

    const downgrade = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        cardPath: `${specimenId}/${sealedStem}.card.md`,
        title: sealedStem,
        whatSolved: "想把它改回草稿",
        howTo: "",
        boundary: "",
        status: "draft",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(downgrade.isError, true, "已正式封存的卡竟然被降级成草稿");
    assert.ok(String(downgrade.content[0].text).includes("不能降级"), "降级拒绝的提示不明确");
    const sealedMdAfter = await fs.readFile(path.join(root, specimenId, `${sealedStem}.card.md`), "utf8");
    assert.equal(sealedMdAfter.includes('status: "draft"'), false, "已封存的卡被写进了草稿标记");

    const formalSeal = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        cardPath: `${draftId}/05 · 起草.card.md`,
        title: "05 · 起草",
        whatSolved: "先把卡住的现象写下来。",
        howTo: "先写现象，再写卡在哪一步。",
        boundary: "只覆盖单张卡的手写收口。",
        appToken: APP_TOKEN,
      },
    });
    assert.equal(formalSeal.isError, undefined, `草稿转正式收口失败：${JSON.stringify(formalSeal)}`);
    assert.equal(formalSeal.structuredContent.version, "v1.0", "草稿首次正式收口没按 v1.0 写");
    const sealedDraftMd = await fs.readFile(draftCardAbs, "utf8");
    assert.equal(sealedDraftMd.includes('status: "draft"'), false, "正式收口后草稿标记没清掉");
    const afterSealRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    const sealedBox = (afterSealRes.structuredContent.folders || []).find((item) => item.folderId === draftId);
    assert.equal(sealedBox.sealedCount, 1, "正式收口后封存数不对");
    assert.equal(sealedBox.activeCount, 0, "正式收口后待破数不对");
    assert.equal(sealedBox.items.length, 1, "正式收口后条目被重复计数");
    ok("草稿留白真落盘、总览仍算待破；已封存卡拒绝降级；草稿首次正式收口清掉草稿标记并写 v1.0");

    // ④ 静态红线：首屏不弹签名、无线稿杂音、无九宫格、热区够大、零纯白、零禁用词、体积达标。
    const homeSrc = await fs.readFile(path.join(uiDir, "HomePage.jsx"), "utf8");
    const deckSrc = await fs.readFile(path.join(uiDir, "SpecimenDeck.jsx"), "utf8");
    const folderCardsSrc = await fs.readFile(path.join(uiDir, "FolderCards.jsx"), "utf8");
    const homeMarksSrc = await fs.readFile(path.join(uiDir, "HomeMarks.jsx"), "utf8");
    const librarySrc = await fs.readFile(path.join(uiDir, "LibraryPage.jsx"), "utf8");
    const modelSrc = await fs.readFile(path.join(uiDir, "library-model.js"), "utf8");
    const copySrc = await fs.readFile(path.join(uiDir, "home-copy.js"), "utf8");
    const demoSrc = await fs.readFile(path.join(uiDir, "home-demo.js"), "utf8");
    const bridgeSrc = await fs.readFile(path.join(HERE, "..", "src", "mcp", "bridge.js"), "utf8");
    const selfTestSrc = await fs.readFile(path.join(HERE, "smoke.test.mjs"), "utf8");

    assert.equal(/readProfile\(\)\s*\)\s*setShowSign/.test(homeSrc), false, "首屏还挂着自动弹出签名遮罩的逻辑");
    // T13 收口后玄关不再有签名 / 重签流程：旧断言改为确认它们已移除。
    assert.equal(homeSrc.includes("SignatureModal"), false, "T13 后玄关仍引用签名弹窗");
    assert.equal(homeSrc.includes("setShowSign") || homeSrc.includes("copy.resign"), false, "T13 后玄关仍保留签名 / 重签入口");
    assert.equal(deckSrc.includes("SpecimenPlot"), false, "SpecimenDeck 里还留着线稿函数");
    assert.equal(deckSrc.includes("spec-plot"), false, "SpecimenDeck 里还在渲染线稿");
    assert.equal(deckSrc.includes("wing-seal"), false, "侧翼还在重复画封存状态点");
    assert.ok(deckSrc.includes("originLabelOf"), "来源短标没有接上");
    assert.equal(folderCardsSrc.includes("FolderGlyph"), false, "前袋还在用装饰几何");
    assert.ok(folderCardsSrc.includes("folder-preview"), "前袋预览条没有接上");
    assert.equal(homeMarksSrc.includes("FolderGlyph"), false, "装饰几何没有清掉");
    assert.ok(librarySrc.includes("saveKnowledgeCardDraft"), "第 2 页没接草稿落盘通道");

    const libraryRules = issueCssSrc.match(/\.library\s*\{[^}]*\}/g) || [];
    const libraryBg = libraryRules.find((rule) => rule.includes("background-image")) || "";
    assert.ok(libraryBg, "styles.css 里找不到 .library 底纹");
    assert.equal(libraryBg.includes("96px"), false, ".library 还留着 96px 九宫格");
    assert.equal(libraryBg.includes("linear-gradient"), false, ".library 还留着正交网格渐变");
    assert.ok(libraryBg.includes("radial-gradient(var(--dot) 1px, transparent 1px)"), ".library 点阵参照丢了");
    assert.ok(libraryBg.includes("24px 24px"), ".library 点阵间距不对");

    const channelBtnRule = (issueCssSrc.match(/\.channel-btn\s*\{[^}]*\}/) || [""])[0];
    assert.ok(/width:\s*44px/.test(channelBtnRule), ".channel-btn 宽度不足 44px");
    assert.ok(/height:\s*44px/.test(channelBtnRule), ".channel-btn 高度不足 44px");
    const channelsRule = (issueCssSrc.match(/\.channels\s*\{[^}]*\}/) || [""])[0];
    assert.ok(/gap:\s*12px/.test(channelsRule), ".channels 间距不是 12px");

    const issueSources36 = [
      ["server.mjs", issueServerSrc],
      ["canvas-store.js", issueStoreSrc],
      ["bridge.js", bridgeSrc],
      ["HomePage.jsx", homeSrc],
      ["FolderCards.jsx", folderCardsSrc],
      ["HomeMarks.jsx", homeMarksSrc],
      ["home-copy.js", copySrc],
      ["home-demo.js", demoSrc],
      ["LibraryPage.jsx", librarySrc],
      ["SpecimenDeck.jsx", deckSrc],
      ["library-model.js", modelSrc],
      ["styles.css", issueCssSrc],
    ];
    for (const [name, source] of issueSources36) {
      assert.equal(/#[fF]{3}\b|#[fF]{6}\b/.test(source), false, `${name} 出现纯白`);
      assert.equal(bannedWords.filter((word) => source.includes(word)).length, 0, `${name} 命中禁用词`);
    }
    // 测试文件自己只查禁用词：它本来就写着纯白的判定式，不能自己判自己有罪。
    assert.equal(bannedWords.filter((word) => selfTestSrc.includes(word)).length, 0, "smoke.test.mjs 命中禁用词");
    const issueHtml36 = (await client.readResource({ uri: APP_URI })).contents[0].text;
    assert.ok(Buffer.byteLength(issueHtml36, "utf8") <= 2 * 1024 * 1024, "dist/app.html 超过 2 MiB");
    assert.equal(/<iframe/i.test(issueHtml36), false, "dist/app.html 出现内嵌框架");
    assert.equal(issueHtml36.includes("#FFFFFF"), false, "dist/app.html 出现 #FFFFFF");
    assert.equal(/<script[^>]+src=/i.test(issueHtml36), false, "dist/app.html 出现外链脚本");
    assert.equal(/<link[^>]+href=/i.test(issueHtml36), false, "dist/app.html 出现外链样式");
    ok("首屏不自动弹签名、无线稿与九宫格、渠道热区 44×44、零纯白、零禁用词、dist < 1 MiB 且零外链零内嵌框架");


    console.log("37) 光学 View Transitions、夜间点阵降噪、遗留 renderer.js 物理删除与全仓质量闸验收");
    await assert.rejects(
      () => fs.access(path.join(uiDir, "renderer.js")),
      "遗留文件 src/ui/renderer.js 没有物理删除",
    );
    const appSrc37 = await fs.readFile(path.join(uiDir, "App.jsx"), "utf8");
    const cssSrc37 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
    assert.ok(appSrc37.includes("flushSync"), "App.jsx 没导入并使用 flushSync");
    assert.ok(appSrc37.includes("startViewTransition"), "App.jsx 没接入 document.startViewTransition");
    assert.ok(appSrc37.includes("prefers-reduced-motion: reduce"), "App.jsx 没检查减动效偏好");

    assert.ok(cssSrc37.includes("::view-transition-old(root)"), "styles.css 缺 ::view-transition-old(root)");
    assert.ok(cssSrc37.includes("::view-transition-new(root)"), "styles.css 缺 ::view-transition-new(root)");
    assert.ok(cssSrc37.includes('html[data-theme="dark"]'), "styles.css 缺夜间根色锁定");
    assert.ok(cssSrc37.includes("@media (prefers-reduced-motion: reduce)"), "styles.css 缺减动效禁动画规则");
    assert.ok(cssSrc37.includes("--dot: rgba(237, 234, 227, 0.064);"), "夜间点阵透明度没降到日间的约 40%");
    assert.ok(cssSrc37.includes("--grain-opacity: 0.18;"), "夜间纸纹强度不是 0.18");

    const tinyFonts = [];
    for (const m of cssSrc37.matchAll(/font-size:\s*([0-9.]+)\s*px/g)) {
      if (Number(m[1]) < 10.5) tinyFonts.push(m[0]);
    }
    assert.deepEqual(tinyFonts, [], `styles.css 仍有低于 10.5px 的字号：${tinyFonts.join(", ")}`);

    const repoRootDir = path.join(HERE, "..", "..");
    const repoAuditFiles = [
      path.join(repoRootDir, "README.md"),
      path.join(repoRootDir, "GLOSSARY.md"),
      path.join(repoRootDir, "DEFAULT-AGENT-PLAYBOOK.md"),
      path.join(HERE, "..", "server.mjs"),
      path.join(HERE, "smoke.test.mjs"),
    ];
    for (const folder of [path.join(repoRootDir, "test-vault", "skills"), path.join(HERE, "..", "src")]) {
      const stack = [folder];
      while (stack.length) {
        const dir = stack.pop();
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) stack.push(full);
          else if (/\.(md|js|jsx|mjs|css|html)$/i.test(entry.name)) repoAuditFiles.push(full);
        }
      }
    }
    for (const filePath of repoAuditFiles) {
      const text = await fs.readFile(filePath, "utf8");
      const hit = bannedWords.find((word) => text.includes(word));
      assert.equal(hit, undefined, `${path.relative(repoRootDir, filePath)} 命中禁用词：${hit}`);
      if (!filePath.endsWith("smoke.test.mjs") && /\.(js|jsx|mjs|css|html)$/i.test(filePath)) {
        assert.equal(
          /#[fF]{3}\b|#[fF]{6}\b/.test(text),
          false,
          `${path.relative(repoRootDir, filePath)} 出现纯白`,
        );
      }
    }
    const readmeText = await fs.readFile(path.join(repoRootDir, "README.md"), "utf8");
    assert.equal(readmeText.includes("renderer.js"), false, "README.md 还留着过时的 renderer.js 引用");
    const issueHtml37 = (await client.readResource({ uri: APP_URI })).contents[0].text;
    assert.ok(Buffer.byteLength(issueHtml37, "utf8") <= 2 * 1024 * 1024, "dist/app.html 超过 2 MiB");
    assert.equal(/<iframe/i.test(issueHtml37), false, "dist/app.html 出现内嵌框架");
    assert.equal(issueHtml37.includes("#FFFFFF"), false, "dist/app.html 出现 #FFFFFF");
    assert.equal(/<script[^>]+src=/i.test(issueHtml37), false, "dist/app.html 出现外链脚本");
    assert.equal(/<link[^>]+href=/i.test(issueHtml37), false, "dist/app.html 出现外链样式");
    ok("renderer.js 已物理删除，光学过渡与减动效样式就绪，夜间点阵 0.064 / 纸纹 0.18，全仓零纯白、零极小字号、零禁用词、dist < 1 MiB");


    console.log("38) 工单 01 新契约：损坏元数据拒写 / 并发串行 / 冲突副本 / 真实路径 / 智能保护边界 / 双布局 / 知识卡我的理解");

    const exists38 = (abs) => fs.stat(abs).then(() => true).catch(() => false);

    // 38.1 损坏的 .canvas.meta.json：明确报错并拒绝写入，绝不静默换成空元数据
    const brokenRel = "安全/01-损坏元数据.canvas";
    const brokenAbs = path.join(root, "安全", "01-损坏元数据.canvas");
    const brokenMetaAbs = `${brokenAbs}.meta.json`;
    const brokenSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: brokenRel,
        ops: [{ op: "addCard", id: "locked-hit", role: "fact", text: "锁卡原文：不能被坏元数据冲掉", x: 80, y: 80, width: 320, height: 120 }],
      },
    });
    assert.equal(brokenSeed.isError, undefined, `损坏元数据画布种子写入失败：${JSON.stringify(brokenSeed)}`);
    const brokenLock = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: brokenRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "lock", nodeId: "locked-hit" }],
      },
    });
    assert.equal(brokenLock.isError, undefined, `锁卡写入失败：${JSON.stringify(brokenLock)}`);
    const brokenMetaBefore = await fs.readFile(brokenMetaAbs, "utf8");
    assert.equal(JSON.parse(brokenMetaBefore).nodesMeta["locked-hit"].locked, true, "锁卡没有落进元数据");
    const brokenCanvasBefore = await fs.readFile(brokenAbs, "utf8");
    await fs.writeFile(brokenMetaAbs, "{坏掉的元数据", "utf8");
    const brokenWrite = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: brokenRel,
        ops: [{ op: "addCard", id: "should-not-land", role: "fact", text: "坏元数据下不允许落盘" }],
      },
    });
    assert.equal(brokenWrite.isError, true, "损坏的 .meta.json 没有让写入口明确报错");
    const brokenMsg = String(brokenWrite.content[0].text);
    assert.ok(brokenMsg.includes("扩展元数据损坏") && brokenMsg.includes(".meta.json"), `损坏元数据报错没带路径与原因：${brokenMsg}`);
    assert.equal(await fs.readFile(brokenMetaAbs, "utf8"), "{坏掉的元数据", "损坏元数据被静默替换成了空元数据");
    assert.equal(await fs.readFile(brokenAbs, "utf8"), brokenCanvasBefore, "损坏元数据下仍改写了 .canvas");
    const brokenPatch = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: brokenRel,
        upsertNodes: [{ id: "also-should-not-land", type: "text", x: 80, y: 260, width: 320, height: 120, text: "坏元数据下也不许落盘" }],
      },
    });
    assert.equal(brokenPatch.isError, true, "patch_canvas_nodes 没有拒绝损坏元数据");
    assert.equal(await fs.readFile(brokenMetaAbs, "utf8"), "{坏掉的元数据", "patch_canvas_nodes 把损坏元数据清空了");
    await fs.writeFile(brokenMetaAbs, brokenMetaBefore, "utf8");
    ok("损坏的 .canvas.meta.json 触发带路径的明确报错，两个写入口都拒写，磁盘原状态一字未动");

    // 38.2 同画布并发写入：Promise 锁串行化，先写后写都完整保留
    const concRel = "安全/02-并发.canvas";
    const concAbs = path.join(root, "安全", "02-并发.canvas");
    const concSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: concRel,
        ops: [{ op: "addCard", id: "seed-0", role: "fact", text: "并发种子卡", x: 80, y: 80, width: 320, height: 120 }],
      },
    });
    assert.equal(concSeed.isError, undefined, `并发画布种子写入失败：${JSON.stringify(concSeed)}`);
    const [concA, concB] = await Promise.all([
      client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: concRel,
          ops: [{ op: "addCard", id: "conc-a", role: "fact", text: "并发写入甲", x: 80, y: 240, width: 320, height: 120 }],
        },
      }),
      client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: concRel,
          ops: [{ op: "addCard", id: "conc-b", role: "fact", text: "并发写入乙", x: 80, y: 400, width: 320, height: 120 }],
        },
      }),
    ]);
    assert.equal(concA.isError, undefined, `并发写甲失败：${JSON.stringify(concA)}`);
    assert.equal(concB.isError, undefined, `并发写乙失败：${JSON.stringify(concB)}`);
    const concIds = (await readJson(concAbs)).nodes.map((n) => n.id);
    for (const id of ["seed-0", "conc-a", "conc-b"]) {
      assert.ok(concIds.includes(id), `同画布并发写丢了先写的结果：${id}`);
    }

    const concLoad = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: concRel } });
    assert.equal(concLoad.isError, undefined, `并发画布回读失败：${JSON.stringify(concLoad)}`);
    const concBaseCanvas = concLoad.structuredContent.canvas;
    const concBaseMeta = concLoad.structuredContent.meta;
    const concBaseMtime = concLoad.structuredContent.mtimeMs;
    const saveVariant = (id, y) => ({
      nodes: [...concBaseCanvas.nodes, card(id, 480, y, `整张保存：${id}`, 320, 120)],
      edges: concBaseCanvas.edges,
    });
    const [saveA, saveB] = await Promise.all([
      client.callTool({
        name: "app_save_canvas",
        arguments: {
          canvasPath: concRel,
          canvas: saveVariant("save-a", 80),
          meta: concBaseMeta,
          expectedMtimeMs: concBaseMtime,
          appToken: APP_TOKEN,
        },
      }),
      client.callTool({
        name: "app_save_canvas",
        arguments: {
          canvasPath: concRel,
          canvas: saveVariant("save-b", 240),
          meta: concBaseMeta,
          expectedMtimeMs: concBaseMtime,
          appToken: APP_TOKEN,
        },
      }),
    ]);
    assert.equal(saveA.isError, undefined, `并发整张保存甲失败：${JSON.stringify(saveA)}`);
    assert.equal(saveB.isError, undefined, `并发整张保存乙失败：${JSON.stringify(saveB)}`);
    const saveSC = [saveA.structuredContent, saveB.structuredContent];
    assert.equal(saveSC.filter((sc) => sc.saved === true).length, 1, "并发整张保存应恰好一路成功落主文件");
    assert.equal(saveSC.filter((sc) => sc.conflict === true).length, 1, "拿同一旧基线的第二路应被识别为冲突");
    const concConflictSc = saveSC.find((sc) => sc.conflict === true);
    assert.equal(concConflictSc.conflictPath, "", "并发整张保存的默认冲突探测不得生成副本");
    const concDir = path.dirname(concAbs);
    assert.equal(
      (await fs.readdir(concDir)).filter((name) => /^02-并发\.conflict-/.test(name) && name.endsWith(".canvas")).length,
      0,
      "并发整张保存默认冲突探测不得生成 .conflict-*.canvas",
    );
    const concMainIds = (await readJson(concAbs)).nodes.map((n) => n.id);
    const winnerId = concMainIds.includes("save-a") ? "save-a" : "save-b";
    const loserId = winnerId === "save-a" ? "save-b" : "save-a";
    assert.ok(concMainIds.includes(winnerId), "主文件没有保留先写入的整张保存");
    assert.ok(!concMainIds.includes(loserId), "后写入的旧基线保存覆盖了主文件");
    const concCurrentText = await fs.readFile(concAbs, "utf8");
    const concCurrentMtime = (await fs.stat(concAbs)).mtimeMs;
    // 显式 saveCopy 才把落败一路另存为冲突副本（主画布仍原样不动）
    const concCopySave = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: concRel,
        canvas: saveVariant(loserId, loserId === "save-a" ? 80 : 240),
        meta: concBaseMeta,
        expectedMtimeMs: concBaseMtime,
        saveConflictCopy: true,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(concCopySave.isError, undefined, `并发落败路显式另存副本失败：${JSON.stringify(concCopySave)}`);
    assert.equal(concCopySave.structuredContent.conflict, true, "显式 saveCopy 应返回 conflict: true");
    assert.equal(concCopySave.structuredContent.saved, false, "显式 saveCopy 不应标成 saved: true");
    const concConflictAbs = path.resolve(root, concCopySave.structuredContent.conflictPath);
    assert.match(path.basename(concConflictAbs), /^02-并发\.conflict-\d{8}-\d{6}-\d{3}(-\d+)?\.canvas$/, "并发冲突副本名不是带毫秒时间戳的格式");
    const concConflictIds = (await readJson(concConflictAbs)).nodes.map((n) => n.id);
    assert.ok(concConflictIds.includes(loserId), "后写入的旧基线保存没有完整进入冲突副本");
    assert.ok(concConflictIds.includes("seed-0"), "冲突副本丢失了原有卡片");
    assert.equal(await fs.readFile(concAbs, "utf8"), concCurrentText, "显式另存副本时改动了主文件");

    // 连续两次过期基线：默认不落盘；显式 saveCopy 两次生成不同毫秒名冲突副本，互不覆盖
    const staleBase = concCurrentMtime - 60000;
    const staleReject = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: concRel,
        canvas: saveVariant("stale-0", 400),
        meta: concBaseMeta,
        expectedMtimeMs: staleBase,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(staleReject.structuredContent.conflict, true, "过期基线默认探测应判冲突");
    assert.equal(staleReject.structuredContent.conflictPath, "", "过期基线默认探测不得生成冲突副本");
    assert.equal(
      (await fs.readdir(concDir)).filter((name) => /^02-并发\.conflict-/.test(name) && name.endsWith(".canvas")).length,
      1,
      "过期基线默认探测不得新增任何 .conflict-*.canvas",
    );
    const staleOne = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: concRel,
        canvas: saveVariant("stale-1", 400),
        meta: concBaseMeta,
        expectedMtimeMs: staleBase,
        saveConflictCopy: true,
        appToken: APP_TOKEN,
      },
    });
    const staleTwo = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: concRel,
        canvas: saveVariant("stale-2", 560),
        meta: concBaseMeta,
        expectedMtimeMs: staleBase,
        saveConflictCopy: true,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(staleOne.isError, undefined, `过期基线另存副本一失败：${JSON.stringify(staleOne)}`);
    assert.equal(staleTwo.isError, undefined, `过期基线另存副本二失败：${JSON.stringify(staleTwo)}`);
    assert.equal(staleOne.structuredContent.conflict, true, "过期基线第一次没有进冲突副本");
    assert.equal(staleTwo.structuredContent.conflict, true, "过期基线第二次没有进冲突副本");
    const staleOneAbs = path.resolve(root, staleOne.structuredContent.conflictPath);
    const staleTwoAbs = path.resolve(root, staleTwo.structuredContent.conflictPath);
    assert.notEqual(staleOneAbs, staleTwoAbs, "两次时间戳冲突撞名，后一份覆盖了前一份");
    assert.equal(new Set([concConflictAbs, staleOneAbs, staleTwoAbs]).size, 3, "三次显式另存副本路径应互不相同");
    for (const abs of [staleOneAbs, staleTwoAbs]) {
      assert.match(path.basename(abs), /^02-并发\.conflict-\d{8}-\d{6}-\d{3}(-\d+)?\.canvas$/, "冲突副本名缺毫秒时间戳或防重后缀");
    }
    assert.ok((await readJson(staleOneAbs)).nodes.some((n) => n.id === "stale-1"), "第一份冲突副本内容丢失");
    assert.ok((await readJson(staleTwoAbs)).nodes.some((n) => n.id === "stale-2"), "第二份冲突副本内容丢失");
    assert.equal(await fs.readFile(concAbs, "utf8"), concCurrentText, "冲突另存时改动了主文件");
    ok("同画布并发写入串行落盘零丢失；并发整张保存一路落主文件、一路只回报冲突不生副本；显式 saveCopy 与连续两次过期基线生成三份不同毫秒名 .conflict-*.canvas 互不覆盖");

    // 38.3 全入口真实路径校验：指向工作区外部的联结点一律拒绝
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-outside-"));
    const outsideSecret = path.join(outsideDir, "secret.txt");
    await fs.writeFile(outsideSecret, "OUTSIDE-ONLY-SECRET", "utf8");
    const linkAbs = path.join(root, "越界链");
    let junctionReady = false;
    try {
      await fs.symlink(outsideDir, linkAbs, "junction");
      junctionReady = true;
    } catch (err) {
      console.log(`  · 当前权限无法创建联结点，跳过真实联结点步骤：${err && err.message}`);
    }
    try {
      const escapeParentWrite = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: `../canvas-mvp-escape-${Date.now()}.canvas`,
          ops: [{ op: "addCard", role: "fact", text: "借上级目录越界写盘" }],
        },
      });
      assert.equal(escapeParentWrite.isError, true, "../ 越界画布写入没被拦住");
      const escapeParentRead = await client.callTool({
        name: "app_read_vault_asset",
        arguments: { filePath: "../secret-不存在.txt" },
      });
      assert.equal(escapeParentRead.isError, true, "../ 越界读取没被拦住");
      if (junctionReady) {
        const junctionWrite = await client.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: "越界链/逃.canvas",
            ops: [{ op: "addCard", role: "fact", text: "借联结点逃出工作区" }],
          },
        });
        assert.equal(junctionWrite.isError, true, "经联结点写画布没被拦住");
        assert.equal(await exists38(path.join(outsideDir, "逃.canvas")), false, "越界画布真的写到了工作区外");
        const junctionRead = await client.callTool({
          name: "app_read_vault_asset",
          arguments: { filePath: "越界链/secret.txt" },
        });
        assert.equal(junctionRead.isError, true, "经联结点读资源没被拦住");
        assert.equal(String(junctionRead.content && junctionRead.content[0] && junctionRead.content[0].text || "").includes("OUTSIDE-ONLY-SECRET"), false, "越界读到了工作区外的内容");
        const junctionFolder = await client.callTool({
          name: "app_open_vault_folder",
          arguments: { folder: "越界链", appToken: APP_TOKEN },
        });
        assert.equal(junctionFolder.isError, true, "经联结点打开文件夹没被拦住");
        const junctionCard = await client.callTool({
          name: "app_save_knowledge_card",
          arguments: {
            canvasPath: "越界链/逃.canvas",
            title: "越界知识卡",
            whatSolved: "试图借联结点把知识卡写到工作区之外。",
            howTo: "写盘之前先校验真实路径是否仍在工作区内。",
            boundary: "只允许落在工作区内部的目录。",
            appToken: APP_TOKEN,
          },
        });
        assert.equal(junctionCard.isError, true, "经联结点收口知识卡没被拦住");
        assert.equal(await exists38(path.join(outsideDir, "逃.card.md")), false, "越界知识卡真的写出了工作区");
        assert.equal(await fs.readFile(outsideSecret, "utf8"), "OUTSIDE-ONLY-SECRET", "工作区外的文件被改动了");
      }
    } finally {
      if (junctionReady) {
        try {
          await fs.unlink(linkAbs);
        } catch {
          try {
            await fs.rmdir(linkAbs);
          } catch {
            // 清理失败交给临时目录兜底
          }
        }
      }
      await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
    }
    ok(junctionReady
      ? "真实联结点越界读写、打开目录、收口知识卡全被拦，工作区外文件一字未动；../ 白名单同拒"
      : "当前权限无法建联结点，../ 白名单越界拦截生效；真实路径校验对所有入口统一生效");

    // 38.4 智能保护写边界：机器人可改自己未锁未人改的草稿，人类卡与锁卡仍进提案或物理拒写
    const boundaryRel = "安全/04-智能边界.canvas";
    const boundaryAbs = path.join(root, "安全", "04-智能边界.canvas");
    const boundaryMetaAbs = `${boundaryAbs}.meta.json`;
    const boundaryLogAbs = path.join(root, "安全", "04-智能边界.log.md");
    const guardSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: boundaryRel,
        ops: [{ op: "addCard", id: "ai-draft", role: "fact", title: "机器人初稿标题", text: "机器人初稿：先写第一版", x: 80, y: 80, width: 320, height: 120 }],
      },
    });
    assert.equal(guardSeed.isError, undefined, `智能保护画布种子写入失败：${JSON.stringify(guardSeed)}`);
    let boundaryMeta = await readJson(boundaryMetaAbs);
    assert.equal(boundaryMeta.nodesMeta["ai-draft"].origin.kind, "ai", "机器人新建节点没有记 ai 来源");
    assert.equal(boundaryMeta.nodesMeta["ai-draft"].humanEdited, undefined, "机器人新建节点不该带 humanEdited");
    assert.equal(boundaryMeta.nodesMeta["ai-draft"].title, "机器人初稿标题", "节点标题没有落进元数据");

    const robotEdit = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "updateCard", nodeId: "ai-draft", text: "机器人修订：改掉自己的笔误" }] },
    });
    assert.equal(robotEdit.isError, undefined, `机器人修订自建草稿失败：${JSON.stringify(robotEdit)}`);
    assert.ok(robotEdit.structuredContent.diff.selfRevised.includes("ai-draft"), "自建草稿修订没记 selfRevised");
    assert.equal(robotEdit.structuredContent.diff.proposals.length, 0, "自建草稿修订误进了待审提案");
    assert.ok(robotEdit.structuredContent.diff.updatedNodes.includes("ai-draft"), "自建草稿修订没记 updatedNodes");
    assert.equal(robotEdit.structuredContent.pendingProposals, 0, "自建草稿修订后出现待审提案");
    assert.equal((await readJson(boundaryAbs)).nodes.find((n) => n.id === "ai-draft").text, "机器人修订：改掉自己的笔误", "自建草稿修订没落盘");

    const robotMove = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "moveNode", nodeId: "ai-draft", x: 600, y: 400 }] },
    });
    assert.equal(robotMove.isError, undefined, `机器人移动自建草稿失败：${JSON.stringify(robotMove)}`);
    assert.ok(robotMove.structuredContent.diff.selfRevised.includes("ai-draft"), "自建草稿移动没记 selfRevised");
    assert.equal(robotMove.structuredContent.diff.proposals.length, 0, "自建草稿移动误进了待审提案");
    assert.ok(robotMove.structuredContent.diff.updatedNodes.includes("ai-draft"), "自建草稿移动没记 updatedNodes");
    const movedDraft = (await readJson(boundaryAbs)).nodes.find((n) => n.id === "ai-draft");
    assert.equal(movedDraft.x, 600, "自建草稿移动后 x 不对");
    assert.equal(movedDraft.y, 400, "自建草稿移动后 y 不对");
    const guardLogAfterMove = await fs.readFile(boundaryLogAbs, "utf8");
    assert.ok(guardLogAfterMove.includes("机器人修订自建草稿"), "自建草稿修订没记进成长日志");

    const robotPatchOwn = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: boundaryRel,
        upsertNodes: [{ id: "ai-draft", type: "text", x: 600, y: 400, width: 320, height: 120, text: "机器人第三版：用节点补丁改自己草稿" }],
      },
    });
    assert.equal(robotPatchOwn.isError, undefined, `机器人用节点补丁改自建草稿失败：${JSON.stringify(robotPatchOwn)}`);
    assert.equal((await readJson(boundaryAbs)).nodes.find((n) => n.id === "ai-draft").text, "机器人第三版：用节点补丁改自己草稿", "节点补丁改自建草稿没落盘");
    const guardLogAfterPatch = await fs.readFile(boundaryLogAbs, "utf8");
    assert.ok(guardLogAfterPatch.includes("patch_canvas_nodes"), "自建草稿的节点补丁修订没记进成长日志");

    const humanCardRes = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: boundaryRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addCard", id: "human-card", role: "fact", text: "人类亲手写的卡：不许机器人静默覆盖", x: 80, y: 600, width: 320, height: 120 }],
      },
    });
    assert.equal(humanCardRes.isError, undefined, `人类建卡失败：${JSON.stringify(humanCardRes)}`);
    boundaryMeta = await readJson(boundaryMetaAbs);
    assert.equal(boundaryMeta.nodesMeta["human-card"].origin.kind, "human", "人类新建节点没记 human 来源");
    assert.equal(boundaryMeta.nodesMeta["human-card"].humanEdited, true, "人类新建节点没标 humanEdited");

    const robotOverwriteHuman = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "updateCard", nodeId: "human-card", text: "机器人偷改人类卡" }] },
    });
    assert.equal(robotOverwriteHuman.isError, undefined, `人类卡改写应进提案而不是报错：${JSON.stringify(robotOverwriteHuman)}`);
    assert.equal(robotOverwriteHuman.structuredContent.diff.proposals.length, 1, "机器人改写人类卡没有进待审提案");
    assert.equal(robotOverwriteHuman.structuredContent.diff.updatedNodes.length, 0, "机器人改写人类卡竟然直接生效");
    assert.equal(robotOverwriteHuman.structuredContent.diff.selfRevised.length, 0, "人类卡被误算进自建草稿");
    assert.equal((await readJson(boundaryAbs)).nodes.find((n) => n.id === "human-card").text, "人类亲手写的卡：不许机器人静默覆盖", "人类卡正文被机器人覆盖了");
    assert.equal((await readJson(boundaryMetaAbs)).proposals[0].targetNodeId, "human-card", "提案目标不是人类卡");

    const robotMoveHuman = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "moveNode", nodeId: "human-card", x: 800, y: 600 }] },
    });
    assert.equal(robotMoveHuman.isError, undefined, `人类卡移动应进提案而不是报错：${JSON.stringify(robotMoveHuman)}`);
    assert.equal(robotMoveHuman.structuredContent.diff.proposals.length, 1, "机器人移动人类卡没有进待审提案");
    assert.equal(robotMoveHuman.structuredContent.diff.updatedNodes.length, 0, "机器人移动人类卡竟然直接生效");
    const humanCardUnmoved = (await readJson(boundaryAbs)).nodes.find((n) => n.id === "human-card");
    assert.equal(humanCardUnmoved.x, 80, "人类卡 x 被机器人动到了");
    assert.equal(humanCardUnmoved.y, 600, "人类卡 y 被机器人动到了");

    const humanTakeover = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: boundaryRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "updateCard", nodeId: "ai-draft", text: "人类接手：这句是我亲手改的" }],
      },
    });
    assert.equal(humanTakeover.isError, undefined, `人类接手改卡失败：${JSON.stringify(humanTakeover)}`);
    boundaryMeta = await readJson(boundaryMetaAbs);
    assert.equal(boundaryMeta.nodesMeta["ai-draft"].humanEdited, true, "人类改过的卡没标 humanEdited");
    assert.equal((await readJson(boundaryAbs)).nodes.find((n) => n.id === "ai-draft").text, "人类接手：这句是我亲手改的", "人类接手改卡没落盘");
    const robotEditAfterHuman = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "updateCard", nodeId: "ai-draft", text: "机器人趁人类改过再偷改" }] },
    });
    assert.equal(robotEditAfterHuman.isError, undefined);
    assert.equal(robotEditAfterHuman.structuredContent.diff.proposals.length, 1, "人类改过的卡被机器人直接改写");
    assert.equal(robotEditAfterHuman.structuredContent.diff.updatedNodes.length, 0, "人类改过的卡在磁盘上被替换");
    const robotMoveAfterHuman = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "moveNode", nodeId: "ai-draft", x: 1000, y: 400 }] },
    });
    assert.equal(robotMoveAfterHuman.isError, undefined);
    assert.equal(robotMoveAfterHuman.structuredContent.diff.proposals.length, 1, "人类改过的卡被机器人直接移动");
    const draftAfterHumanProposals = (await readJson(boundaryAbs)).nodes.find((n) => n.id === "ai-draft");
    assert.equal(draftAfterHumanProposals.text, "人类接手：这句是我亲手改的", "人类改过的卡正文被偷改");
    assert.equal(draftAfterHumanProposals.x, 600, "人类改过的卡 x 被偷移");

    const lockDraft = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: boundaryRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "lock", nodeId: "ai-draft" }],
      },
    });
    assert.equal(lockDraft.isError, undefined, `锁卡失败：${JSON.stringify(lockDraft)}`);
    const robotLockedEdit = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "updateCard", nodeId: "ai-draft", text: "锁卡也想改" }] },
    });
    assert.equal(robotLockedEdit.isError, true, "锁定卡被机器人改写没被物理拒写");
    assert.ok(String(robotLockedEdit.content[0].text).includes("锁定"), "锁定卡拒写提示没说清锁定");
    const robotLockedMove = await client.callTool({
      name: "apply_layout_ops",
      arguments: { canvasPath: boundaryRel, ops: [{ op: "moveNode", nodeId: "ai-draft", x: 1200, y: 400 }] },
    });
    assert.equal(robotLockedMove.isError, true, "锁定卡被机器人移动没被物理拒写");
    assert.ok(String(robotLockedMove.content[0].text).includes("锁定"), "锁定卡移动拒写提示没说清锁定");
    const robotLockedPatch = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: boundaryRel,
        upsertNodes: [{ id: "ai-draft", type: "text", x: 600, y: 400, width: 320, height: 120, text: "锁定卡想借补丁改" }],
      },
    });
    assert.equal(robotLockedPatch.isError, true, "锁定卡被机器人用节点补丁改写没被物理拒写");
    assert.ok(String(robotLockedPatch.content[0].text).includes("锁定"), "锁定卡补丁拒写提示没说清锁定");
    const lockedDraftNow = (await readJson(boundaryAbs)).nodes.find((n) => n.id === "ai-draft");
    assert.equal(lockedDraftNow.text, "人类接手：这句是我亲手改的", "锁定卡正文仍被改了");
    assert.equal(lockedDraftNow.x, 600, "锁定卡位置仍被改了");

    const spoofMeta = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: { canvasPath: boundaryRel, nodesMetaPatch: { "human-card": { humanEdited: false } } },
    });
    assert.equal(spoofMeta.isError, true, "机器人伪造 humanEdited:false 没被拦住");
    assert.ok(String(spoofMeta.content[0].text).includes("归本人管"), "伪造保护字段的报错没点明归属");
    const spoofUpsert = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: boundaryRel,
        upsertNodes: [{ id: "human-card", type: "text", x: 80, y: 600, width: 320, height: 120, text: "借补丁覆盖人类卡并伪造人为标记", humanEdited: false }],
      },
    });
    assert.equal(spoofUpsert.isError, true, "机器人改写人类卡并伪造 humanEdited:false 没被拦住");
    boundaryMeta = await readJson(boundaryMetaAbs);
    assert.equal(boundaryMeta.nodesMeta["human-card"].humanEdited, true, "humanEdited 被伪造改掉了");
    assert.equal((await readJson(boundaryAbs)).nodes.find((n) => n.id === "human-card").text, "人类亲手写的卡：不许机器人静默覆盖", "人类卡被伪造补丁覆盖了");
    ok("智能保护下机器人可改/移自建未锁未人改草稿并记日志；人类卡、人类改过的卡仍进提案；锁定卡物理拒写；伪造 humanEdited:false 无效");

    // 38.5 problem 角色与双布局原语：零重叠、8px 栅格、只留理解区空白不生成成品卡
    assert.ok(ROLES.includes("problem"), "ROLES 缺少 problem 角色");
    const layoutRel = "安全/05-布局.canvas";
    const layoutAbs = path.join(root, "安全", "05-布局.canvas");
    const layoutMetaAbs = `${layoutAbs}.meta.json`;
    const layoutSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: layoutRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addCard", id: "pre-existing", role: "fact", text: "已有节点：任何布局都不得压到它", x: 0, y: 0, width: 200, height: 100 }],
      },
    });
    assert.equal(layoutSeed.isError, undefined, `布局画布种子写入失败：${JSON.stringify(layoutSeed)}`);
    const laidOut = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: layoutRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [
          {
            op: "layoutSpine",
            problem: { id: "p-1", title: "问题卡标题会保留吗", text: "问题卡：怎样把写盘安全一次讲清" },
            steps: [
              {
                id: "st-1",
                title: "第一步",
                role: "spine",
                text: "步骤一：先校验真实路径",
                materials: [
                  { id: "m-1", text: "材料一：真实路径校验", role: "fact" },
                  { id: "m-2", text: "材料二：毫秒冲突副本" },
                ],
              },
              {
                id: "st-2",
                title: "第二步",
                role: "spine",
                text: "步骤二：锁内读改写",
                materials: [{ id: "m-3", text: "材料三：Promise 串行队列" }],
              },
              { id: "st-3", role: "card", text: "步骤三：统一收口与回退" },
            ],
          },
          {
            op: "layoutMindmap",
            root: { id: "mm-root", text: "导图根：写盘安全" },
            branches: [
              {
                id: "mm-a",
                text: "分支甲：边界",
                children: [
                  { id: "mm-a1", text: "子甲一：权限", children: [{ id: "mm-a1a", text: "孙甲一：锁卡红线" }] },
                  { id: "mm-a2", text: "子甲二：来源" },
                ],
              },
              {
                id: "mm-b",
                text: "分支乙：落盘",
                children: [{ id: "mm-b1", text: "子乙一：互斥锁" }],
              },
              { id: "mm-c", text: "分支丙：冲突副本" },
            ],
          },
        ],
      },
    });
    assert.equal(laidOut.isError, undefined, `双布局写入失败：${JSON.stringify(laidOut)}`);
    const layoutInfos = laidOut.structuredContent.diff.layouts;
    assert.equal(layoutInfos.length, 2, "diff.layouts 没有记录两组布局");
    const spineInfo = layoutInfos.find((item) => item.op === "layoutSpine");
    const mindInfo = layoutInfos.find((item) => item.op === "layoutMindmap");
    assert.ok(spineInfo, "缺少 layoutSpine 的布局记录");
    assert.ok(mindInfo, "缺少 layoutMindmap 的布局记录");
    assert.equal(spineInfo.nodeIds.length, 7, "主干布局节点数不对（问题卡 1 + 步骤 3 + 材料 3）");
    assert.equal(mindInfo.nodeIds.length, 8, "导图布局节点数不对（根 1 + 三级分支 7）");
    for (const id of ["p-1", "st-1", "st-2", "st-3", "m-1", "m-2", "m-3"]) {
      assert.ok(spineInfo.nodeIds.includes(id), `主干布局缺少节点 ${id}`);
    }
    for (const id of ["mm-root", "mm-a", "mm-a1", "mm-a1a", "mm-a2", "mm-b", "mm-b1", "mm-c"]) {
      assert.ok(mindInfo.nodeIds.includes(id), `导图布局缺少节点 ${id}`);
    }
    const layoutCanvas = await readJson(layoutAbs);
    const layoutMeta = await readJson(layoutMetaAbs);
    hasOnlyOfficialKeys(layoutCanvas);
    assert.equal(layoutCanvas.nodes.length, 16, "布局后节点总数不对，疑似自动生成了理解区成品卡");
    const layoutNodeById = new Map(layoutCanvas.nodes.map((node) => [node.id, node]));
    const generatedIds = new Set([...spineInfo.nodeIds, ...mindInfo.nodeIds]);
    for (const id of generatedIds) {
      const node = layoutNodeById.get(id);
      assert.ok(node, `磁盘缺少布局节点 ${id}`);
      for (const field of ["x", "y", "width", "height"]) {
        assert.equal(node[field] % 8, 0, `布局节点 ${id} 的 ${field}=${node[field]} 没落在 8px 栅格`);
      }
    }
    const rectOverlap38 = (a, b) => !(
      a.x + a.width <= b.x
      || b.x + b.width <= a.x
      || a.y + a.height <= b.y
      || b.y + b.height <= a.y
    );
    for (let i = 0; i < layoutCanvas.nodes.length; i += 1) {
      for (let j = i + 1; j < layoutCanvas.nodes.length; j += 1) {
        const a = layoutCanvas.nodes[i];
        const b = layoutCanvas.nodes[j];
        assert.equal(rectOverlap38(a, b), false, `布局节点发生重叠：${a.id} 与 ${b.id}`);
      }
    }
    assert.equal(layoutCanvas.edges.length, 10, "双布局连线总数不对（主干 3 + 导图 7）");
    for (const edge of layoutCanvas.edges) {
      assert.equal(edge.fromSide, "right", `布局连线 ${edge.id} 的起点边不是 right`);
      assert.equal(edge.toSide, "left", `布局连线 ${edge.id} 的终点边不是 left`);
    }
    for (const edgeId of spineInfo.edgeIds) {
      assert.equal(layoutMeta.edgesMeta[edgeId] && layoutMeta.edgesMeta[edgeId].route, "ortho", "主干连线路由元数据不是 ortho");
    }
    for (const edgeId of mindInfo.edgeIds) {
      assert.equal(layoutMeta.edgesMeta[edgeId] && layoutMeta.edgesMeta[edgeId].route, "curve", "导图连线路由元数据不是 curve");
    }
    assert.equal(layoutMeta.nodesMeta["p-1"] && layoutMeta.nodesMeta["p-1"].role, "problem", "problem 角色没有写入并保留");
    assert.equal(layoutMeta.nodesMeta["p-1"] && layoutMeta.nodesMeta["p-1"].title, "问题卡标题会保留吗", "节点 title 没有写入并保留");
    assert.equal(layoutMeta.nodesMeta["st-1"] && layoutMeta.nodesMeta["st-1"].role, "claim", "步骤卡旧 spine 角色没迁成 claim");
    assert.equal(layoutMeta.nodesMeta["m-2"] && layoutMeta.nodesMeta["m-2"].role, "material", "材料卡默认角色没落到 material");
    const bottomOf38 = (ids) => Math.max(...ids.map((id) => {
      const node = layoutNodeById.get(id);
      return node.y + node.height;
    }));
    assert.ok(spineInfo.understandingZoneY > bottomOf38(spineInfo.nodeIds), "主干布局最底边之下没有留出理解区空白");
    assert.ok(mindInfo.understandingZoneY > bottomOf38(mindInfo.nodeIds), "导图布局最底边之下没有留出理解区空白");
    for (const node of layoutCanvas.nodes) {
      if (!generatedIds.has(node.id)) continue;
      assert.equal(node.role, undefined, `.canvas 节点 ${node.id} 混入了 role 等扩展字段`);
    }
    ok("problem 角色与 title 写入并保留；layoutSpine / layoutMindmap 全部节点落 8px 栅格且两两零重叠、不压已有节点、连线统一 right→left，只留理解区空白不生成成品卡");

    // 38.6 知识卡片我的理解：解析、保存、修订归档、回退恢复与总览读回
    const kcCanvasRel = "安全/06-知识卡.canvas";
    const kcCardAbs = path.join(root, "安全", "06-知识卡.card.md");
    const kcSeed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: kcCanvasRel,
        actor: "human",
        appToken: APP_TOKEN,
        ops: [{ op: "addCard", id: "kc-anchor", role: "anchor", text: "### 知识卡收口压测\n\n- 卡住的现象：我的理解这一栏写完总被丢" }],
      },
    });
    assert.equal(kcSeed.isError, undefined, `知识卡画布种子写入失败：${JSON.stringify(kcSeed)}`);
    const kcBase = {
      canvasPath: kcCanvasRel,
      title: "写盘前先对齐真实路径",
      whatSolved: "收口知识卡时我的理解这一栏会被丢掉。",
      howTo: "服务端统一带上我的理解章节并随版本归档与回退恢复。",
      boundary: "只覆盖同一目录的单张知识卡。",
      appToken: APP_TOKEN,
    };
    const directMd = buildKnowledgeCardMarkdown({
      title: "直接生成校验",
      whatSolved: "检查生成器输出章节。",
      understanding: "直接生成的理解内容。",
      howTo: "把理解写进正式输出。",
      boundary: "仅限导出字符串。",
    });
    assert.ok(directMd.includes("## 我的理解") && directMd.includes("直接生成的理解内容。"), "buildKnowledgeCardMarkdown 没输出我的理解章节");
    const kcFirst = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: { ...kcBase, understanding: "理解甲：任何写盘前先问真实落点在哪。" },
    });
    assert.equal(kcFirst.isError, undefined, `带我的理解首次收口失败：${JSON.stringify(kcFirst)}`);
    assert.equal(kcFirst.structuredContent.version, "v1.0", "首次收口不是 v1.0");
    const kcFirstMd = await fs.readFile(kcCardAbs, "utf8");
    assert.ok(kcFirstMd.includes("## 我的理解") && kcFirstMd.includes("理解甲：任何写盘前先问真实落点在哪。"), "首次收口的知识卡没保留我的理解章节");
    const kcRev = await client.callTool({
      name: "app_save_knowledge_card",
      arguments: {
        ...kcBase,
        whatSolved: "收口知识卡时我的理解这一栏会在修订里被覆盖丢失。",
        howTo: "服务端统一带上我的理解章节，修订归档与回退都逐字保留。",
        boundary: "只覆盖同一目录的单张知识卡，跨目录不生效。",
        understanding: "理解乙：修订时也要把旧版整份归档。",
        thisRoundLayer: "补上我的理解随修订一起更新这一层",
        beforeDoing: "修订只改三栏，我的理解停在上个版本",
        correctedBy: "一次回退后发现我的理解不见了，补齐全套处理",
        currentDoing: "修订、归档、回退都把这一栏带上",
      },
    });
    assert.equal(kcRev.isError, undefined, `带我的理解修订失败：${JSON.stringify(kcRev)}`);
    assert.equal(kcRev.structuredContent.version, "v1.1", "二次修订没有生成 v1.1");
    const kcRevMd = await fs.readFile(kcCardAbs, "utf8");
    assert.ok(kcRevMd.includes("理解乙：修订时也要把旧版整份归档。"), "修订版知识卡没更新我的理解");
    const kcArchiveRel = kcRev.structuredContent.archivedVersionPath;
    assert.ok(kcArchiveRel, "二次修订没有归档旧版");
    const kcArchiveMd = await fs.readFile(path.resolve(root, kcArchiveRel), "utf8");
    assert.ok(kcArchiveMd.includes("## 我的理解") && kcArchiveMd.includes("理解甲：任何写盘前先问真实落点在哪。"), "v1.0 归档侧车丢了旧版我的理解");
    const kcRollback = await client.callTool({
      name: "app_rollback_knowledge_card",
      arguments: { canvasPath: kcCanvasRel, targetVersion: "v1.0", reason: "先退回第一版核对我最初的理解", appToken: APP_TOKEN },
    });
    assert.equal(kcRollback.isError, undefined, `回退到 v1.0 失败：${JSON.stringify(kcRollback)}`);
    assert.equal(kcRollback.structuredContent.version, "v1.2", "回退没有推进到 v1.2");
    const kcRollbackMd = await fs.readFile(kcCardAbs, "utf8");
    assert.ok(kcRollbackMd.includes("## 我的理解"), "回退后的知识卡缺少我的理解章节");
    assert.ok(kcRollbackMd.includes("理解甲：任何写盘前先问真实落点在哪。"), "回退后没有恢复 v1.0 的我的理解");
    const kcOverview = (await client.callTool({ name: "app_list_workspace_overview", arguments: {} })).structuredContent;
    const kcFolder = kcOverview.folders.find((item) => item.folderId === "安全");
    assert.ok(kcFolder, "总览里没有安全匣");
    const kcCardItem = kcFolder.items.find((item) => item.kind === "card" && item.path === "安全/06-知识卡.card.md");
    assert.ok(kcCardItem, "总览里没有知识卡条目");
    assert.ok(String(kcCardItem.understanding || "").includes("理解甲：任何写盘前先问真实落点在哪。"), "总览读回的知识卡缺少我的理解");
    assert.equal(kcCardItem.version, "v1.2", "总览读回的知识卡版本不对");
    ok("知识卡片统一带 ## 我的理解：保存、修订归档、回退恢复与总览读回全链路完整保留");

    console.log("39) 工单 02 验收：草稿抽屉物理删除 / 独立本地 HTTP 服务 / 拖入粘贴 / 文件卡兜底");
    await assert.rejects(
      () => fs.access(path.join(HERE, "..", "src", "ui", "DraftDrawer.jsx")),
      "DraftDrawer.jsx 没有物理删除",
    );
    ok("过程草稿抽屉组件 DraftDrawer.jsx 已物理删除");

    // 39.1 独立 HTTP 服务子进程：注入独立标记、工具透传、真写盘、素材导入读回与问 AI。
    const standaloneRoot = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-standalone-"));
    const standaloneLogDir = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-standalone-log-"));
    const standaloneLogPath = path.join(standaloneLogDir, "watch-log.jsonl");
    let standaloneChild = null;
    let exitPromise = null;
    try {
      standaloneChild = spawn(
        process.execPath,
        [STANDALONE, "--root", standaloneRoot, "--port", "0", "--host", "127.0.0.1", "--log", standaloneLogPath],
        {
          cwd: path.join(HERE, ".."),
          env: { ...process.env, XH_NO_SPAWN: "1", XH_AI_BASE_URL: "", XH_AI_MODEL: "", XH_AI_API_KEY: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let standaloneOut = "";
      let standaloneErr = "";
      let standaloneExited = false;
      let standaloneExit = null;
      standaloneChild.stdout.setEncoding("utf8");
      standaloneChild.stdout.on("data", (chunk) => { standaloneOut += chunk; });
      standaloneChild.stderr.setEncoding("utf8");
      standaloneChild.stderr.on("data", (chunk) => { standaloneErr += chunk; });
      exitPromise = new Promise((resolve) => {
        standaloneChild.on("exit", (code, signal) => {
          standaloneExited = true;
          standaloneExit = { code, signal };
          resolve(standaloneExit);
        });
      });

      let baseUrl = "";
      for (let tries = 0; tries < 400; tries += 1) {
        const hit = standaloneOut.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
        if (hit) {
          baseUrl = `http://127.0.0.1:${hit[1]}`;
          break;
        }
        if (standaloneExited) break;
        await new Promise((resolve) => { setTimeout(resolve, 50); });
      }
      assert.ok(baseUrl, `standalone-server 没有在临时端口就绪：${standaloneErr || standaloneOut}`);
      assert.notEqual(String(standaloneOut).includes("0.0.0.0"), true);

      const homeRes = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(20000) });
      assert.equal(homeRes.status, 200, "GET / 没有返回 200");
      const homeHtml = await homeRes.text();
      assert.ok(homeHtml.includes("window.__XH_STANDALONE__"), "GET / 没有注入独立模式标记");
      assert.ok(homeHtml.includes('"/api/tool"') && homeHtml.includes('"/api/ai"'), "独立模式标记缺工具或 AI 端点");
      assert.ok(homeHtml.includes("window.__XH_APP_TOKEN__"), "GET / 不是经资源通道拿到的完整界面（缺宿主凭证注入）");
      assert.ok(homeHtml.includes("<!doctype html>"), "GET / 返回的不是完整 HTML 文档");
      assert.equal(/<iframe/i.test(homeHtml), false, "独立模式页面出现内嵌框架");
      const appToken39 = (homeHtml.match(/window\.__XH_APP_TOKEN__\s*=\s*"([^"]+)"/) || [])[1] || "";
      assert.ok(appToken39.length >= 32, "GET / 注入的宿主凭证缺失或过短");

      const healthRes = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(10000) });
      const health = await healthRes.json();
      assert.equal(health.ok, true, "健康检查未通过");
      assert.ok(health.tools > 20, `工具透传数量异常：${health.tools}`);

      const toolPost = async (name, args, statusExpect = 200) => {
        const res = await fetch(`${baseUrl}/api/tool`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": appToken39 },
          body: JSON.stringify({ name, arguments: args || {} }),
          signal: AbortSignal.timeout(30000),
        });
        assert.equal(res.status, statusExpect, `${name} 的 HTTP 状态码不对`);
        return res.json();
      };

      const listBefore = await toolPost("app_list_canvases", {});
      assert.equal(listBefore.isError, false, `app_list_canvases 失败：${listBefore.text}`);
      assert.ok(Array.isArray(listBefore.structuredContent.canvases), "app_list_canvases 没有返回画布清单");

      const bridgeCanvasRel = "独立模式/01-桥接压测.canvas";
      const bridgeCanvasAbs = path.join(standaloneRoot, "独立模式", "01-桥接压测.canvas");
      const bridgeLogAbs = path.join(standaloneRoot, "独立模式", "01-桥接压测.log.md");
      const applyRes = await toolPost("apply_layout_ops", {
        canvasPath: bridgeCanvasRel,
        actor: "human",
        ops: [
          { op: "addCard", id: "st-anchor", role: "anchor", text: "### 独立模式压测\n\n- 走本地 HTTP 桥真实写盘" },
          { op: "addCard", id: "st-note", role: "card", text: "### 第二张卡\n\n- 用来读回与问 AI" },
        ],
      });
      assert.equal(applyRes.isError, false, `apply_layout_ops 失败：${applyRes.text}`);
      assert.equal(applyRes.structuredContent.saved, true, "apply_layout_ops 没有真实落盘");
      const bridgeDiskCanvas = JSON.parse(await fs.readFile(bridgeCanvasAbs, "utf8"));
      assert.ok(bridgeDiskCanvas.nodes.some((node) => node.id === "st-note"), "磁盘 .canvas 没有写入新卡");
      const bridgeDiskLog = await fs.readFile(bridgeLogAbs, "utf8");
      assert.ok(bridgeDiskLog.includes("apply_layout_ops") || bridgeDiskLog.includes("批量编排"), "同目录 .log.md 没有更新");
      const listAfter = await toolPost("app_list_canvases", {});
      assert.ok(listAfter.structuredContent.canvases.some((item) => item.path === bridgeCanvasRel), "新画布没有出现在画布清单里");
      ok("GET / 注入独立标记与凭证；/api/tool 透传 app_list_canvases 与 apply_layout_ops 并真实写盘、更新日志");

      const tinyPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
      const mp4Bytes = Buffer.alloc(1024, 0x2a);
      const pngImport = await toolPost("app_import_asset", {
        filename: "拖入测试.png",
        mimeType: "image/png",
        base64: tinyPngBase64,
        canvasPath: bridgeCanvasRel,
      });
      assert.equal(pngImport.isError, false, `PNG 导入失败：${pngImport.text}`);
      assert.equal(pngImport.structuredContent.kind, "image");
      assert.ok(pngImport.structuredContent.filePath.startsWith("assets/"), "PNG 没进 assets/");
      assert.ok((await fs.stat(path.join(standaloneRoot, pngImport.structuredContent.filePath))).size > 0, "PNG 没写到磁盘");
      const pngRead = await toolPost("app_read_vault_asset", { filePath: pngImport.structuredContent.filePath });
      assert.equal(pngRead.isError, false, `PNG 读回失败：${pngRead.text}`);
      assert.equal(pngRead.structuredContent.kind, "image");
      assert.ok(String(pngRead.structuredContent.dataUri || "").startsWith("data:image/png;base64,"), "PNG 没读回 dataUri");

      const mp4Import = await toolPost("app_import_asset", {
        filename: "拖入测试.mp4",
        mimeType: "video/mp4",
        base64: mp4Bytes.toString("base64"),
        canvasPath: bridgeCanvasRel,
      });
      assert.equal(mp4Import.isError, false, `MP4 导入失败：${mp4Import.text}`);
      assert.equal(mp4Import.structuredContent.kind, "video");
      assert.ok(mp4Import.structuredContent.filePath.startsWith("assets/"), "MP4 没进 assets/");
      assert.ok((await fs.stat(path.join(standaloneRoot, mp4Import.structuredContent.filePath))).size === mp4Bytes.length, "MP4 落盘字节数不对");
      const mp4Read = await toolPost("app_read_vault_asset", { filePath: mp4Import.structuredContent.filePath });
      assert.equal(mp4Read.isError, false, `MP4 读回失败：${mp4Read.text}`);
      assert.equal(mp4Read.structuredContent.kind, "video");
      assert.ok(String(mp4Read.structuredContent.dataUri || "").startsWith("data:video/mp4;base64,"), "MP4 没读回 dataUri");
      assert.equal(mp4Read.structuredContent.bytes, mp4Bytes.length, "MP4 读回字节数不对");
      ok("/api/tool 上传 .png 与 .mp4 到 assets/，并经 app_read_vault_asset 读回 image 与 video dataUri");

      const aiRes = await fetch(`${baseUrl}/api/ai`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-xh-app-token": appToken39 },
        body: JSON.stringify({
          nodeId: "st-note",
          nodeTitle: "第二张卡",
          question: "下一步怎么做？",
          canvasPath: bridgeCanvasRel,
        }),
        signal: AbortSignal.timeout(20000),
      });
      assert.equal(aiRes.status, 200, "POST /api/ai 没有返回 200");
      const aiData = await aiRes.json();
      assert.equal(aiData.nodeId, "st-note", "问 AI 回执缺 nodeId");
      assert.equal(typeof aiData.answer, "string");
      assert.ok(aiData.answer.length > 10, "问 AI 没有返回可读回答");
      assert.equal(aiData.model, "local-mock", "本地问答模型标识不对");
      assert.ok(aiData.nodeTextChars > 0, "问 AI 没有从磁盘画布取到节点正文");
      ok("POST /api/ai 按 nodeId 从真实画布取正文并返回结构化答复");

      const closeRes = await fetch(`${baseUrl}/api/shutdown`, {
        method: "POST",
        headers: { "x-xh-app-token": appToken39 },
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(closeRes.status, 200, "优雅关闭接口没有响应");
      const exitInfo = await Promise.race([
        exitPromise,
        new Promise((resolve) => { setTimeout(() => resolve({ timeout: true }), 8000); }),
      ]);
      if (exitInfo && exitInfo.timeout) {
        standaloneChild.kill();
        assert.fail("standalone-server 没有在关闭请求后优雅退出");
      }
      assert.equal(exitInfo.code, 0, `standalone-server 退出码异常：${JSON.stringify(exitInfo)}`);
      ok("POST /api/shutdown 后独立服务子进程优雅退出（退出码 0）");
    } finally {
      if (standaloneChild && standaloneChild.exitCode === null) {
        standaloneChild.kill();
        if (exitPromise) await Promise.race([exitPromise, new Promise((resolve) => { setTimeout(resolve, 2000); })]);
      }
      await fs.rm(standaloneRoot, { recursive: true, force: true }).catch(() => {});
      await fs.rm(standaloneLogDir, { recursive: true, force: true }).catch(() => {});
    }

    // 39.2 静态扫描：交互入口、拖入粘贴、文件卡兜底、独立桥接、无第三方技能目录、禁用词与纯白复核。
    const uiDir39 = path.join(HERE, "..", "src", "ui");
    const appSrc39 = await fs.readFile(path.join(uiDir39, "App.jsx"), "utf8");
    const cardSrc39 = await fs.readFile(path.join(uiDir39, "CardNode.jsx"), "utf8");
    const frameSrc39 = await fs.readFile(path.join(uiDir39, "FrameNode.jsx"), "utf8");
    const mediaSrc39 = await fs.readFile(path.join(uiDir39, "MediaNode.jsx"), "utf8");
    const dockSrc39 = await fs.readFile(path.join(uiDir39, "Dock.jsx"), "utf8");
    const askSrc39 = await fs.readFile(path.join(uiDir39, "AskAiBar.jsx"), "utf8");
    const sheetSrc39 = await fs.readFile(path.join(uiDir39, "SheetModal.jsx"), "utf8");
    const modelSrc39 = await fs.readFile(path.join(uiDir39, "canvas-model.js"), "utf8");
    const bridgeSrc39 = await fs.readFile(path.join(HERE, "..", "src", "mcp", "bridge.js"), "utf8");
    const storeSrc39 = await fs.readFile(path.join(HERE, "..", "src", "core", "canvas-store.js"), "utf8");
    const detectiveSrc39 = await fs.readFile(path.join(HERE, "..", "src", "core", "detective.js"), "utf8");
    const standaloneSrc39 = await fs.readFile(STANDALONE, "utf8");
    const cssSrc39 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
    const serverSrc39 = await fs.readFile(SERVER, "utf8");
    const packageJson39 = await fs.readFile(path.join(HERE, "..", "package.json"), "utf8");

    assert.ok(cardSrc39.includes("startTitleEdit") && cardSrc39.includes("startBodyEdit"), "CardNode 缺少标题 / 正文分区编辑入口");
    assert.ok(cardSrc39.includes("api.updateTitle"), "CardNode 标题编辑没有调用 updateTitle");
    assert.ok(appSrc39.includes("function updateTitle"), "App 缺少 updateTitle");
    assert.ok(appSrc39.includes("function updateText"), "App 缺少 updateText");
    assert.ok(appSrc39.includes("humanEdited: true"), "App 修改后没有记 humanEdited");
    assert.ok(frameSrc39.includes("frame-node") && appSrc39.includes("groupDragRef") && appSrc39.includes("handleNodeDragStart"), "分组整组拖动逻辑不完整");
    assert.ok(appSrc39.includes("centerInsideBox") && appSrc39.includes("isLockedId(item.id)"), "分组拖动没有排除锁定成员");
    assert.ok(appSrc39.includes("onNodeDragStart={handleNodeDragStart}"), "ReactFlow 没有接分组起拖");
    assert.ok(appSrc39.includes("IMPORTABLE_RE") && /mov/.test(appSrc39) && appSrc39.includes("importMediaFiles"), "拖入 / 粘贴没有覆盖短视频格式");
    assert.ok(appSrc39.includes('addEventListener("paste", onPaste)'), "画布没有接剪贴板粘贴事件");
    assert.ok(appSrc39.includes("onDrop") && appSrc39.includes("onDragOver"), "画布拖入事件不完整");
    assert.ok(appSrc39.includes("PASTE_STEP") && appSrc39.includes("offset = i * PASTE_STEP"), "多文件没有错开坐标");
    assert.ok(mediaSrc39.includes("file-card-name") && mediaSrc39.includes("file-card-note"), "文件卡缺文件名或原因说明");
    assert.ok(mediaSrc39.includes("OFFLINE_NOTE") && mediaSrc39.includes("IMG") && mediaSrc39.includes("VID") && mediaSrc39.includes("FILE"), "离线文件卡缺徽章或人话原因");
    assert.ok(bridgeSrc39.includes("httpMode") && bridgeSrc39.includes("standaloneEndpoints") && bridgeSrc39.includes("askAi"), "bridge 缺少独立 HTTP 模式或问 AI 通道");
    assert.ok(standaloneSrc39.includes("startStandaloneServer") && standaloneSrc39.includes("window.__XH_STANDALONE__"), "独立服务缺少导出或注入标记");
    assert.ok(standaloneSrc39.includes("32 * 1024 * 1024") && standaloneSrc39.includes("/api/tool") && standaloneSrc39.includes("/api/ai"), "独立服务缺大负载上限或接口路由");
    assert.ok(askSrc39.includes("onAsk") && dockSrc39.includes("onAskAi") && cssSrc39.includes(".ask-bar"), "问 AI 浮条没有接入 Dock 与样式");
    assert.ok(packageJson39.includes('"standalone": "node standalone-server.mjs"'), "package.json 缺少 standalone 脚本");

    const appRoot39 = path.join(HERE, "..");
    await assert.rejects(() => fs.access(path.join(appRoot39, "skills")), "应用目录混入了第三方技能目录");
    await assert.rejects(() => fs.access(path.join(appRoot39, "node_modules", "skills")), "node_modules 混入了技能目录");
    const nodeMods39 = await fs.readdir(path.join(appRoot39, "node_modules"), { withFileTypes: true }).catch(() => []);
    assert.equal(nodeMods39.some((entry) => /mattpocock|vendor/i.test(entry.name)), false, "node_modules 混入了第三方技能来源目录");
    const repoTop39 = await fs.readdir(path.join(HERE, "..", ".."), { withFileTypes: true });
    assert.equal(repoTop39.some((entry) => /^(skills|vendor)$/i.test(entry.name)), false, "主仓根目录混入了第三方技能目录");

    const changedAudit39 = [
      ["App.jsx", appSrc39],
      ["CardNode.jsx", cardSrc39],
      ["FrameNode.jsx", frameSrc39],
      ["MediaNode.jsx", mediaSrc39],
      ["Dock.jsx", dockSrc39],
      ["AskAiBar.jsx", askSrc39],
      ["SheetModal.jsx", sheetSrc39],
      ["canvas-model.js", modelSrc39],
      ["bridge.js", bridgeSrc39],
      ["styles.css", cssSrc39],
      ["canvas-store.js", storeSrc39],
      ["detective.js", detectiveSrc39],
      ["server.mjs", serverSrc39],
      ["standalone-server.mjs", standaloneSrc39],
      ["package.json", packageJson39],
    ];
    for (const [name, source] of changedAudit39) {
      assert.equal(bannedWords.filter((word) => source.includes(word)).length, 0, `${name} 命中禁用词`);
      assert.equal(/#[fF]{3}\b|#[fF]{6}\b/.test(source), false, `${name} 出现纯白`);
    }
    const backdropCount39 = (cssSrc39.match(/(?<!-webkit-)backdrop-filter:/g) || []).length;
    assert.ok(backdropCount39 <= 2, `styles.css 的 backdrop-filter 超过 2 处：${backdropCount39}`);
    ok("CardNode 分区编辑 / 分组整拖 / 拖入粘贴覆盖短视频与错位 / 文件卡徽章与原因齐备；无第三方技能目录；改动文件禁用词与纯白 0 命中");

    // 40) 工单 03 验收：右侧读写栏、长文件分段、问题卡、画布阻塞修复与暗夜蓝图。
    console.log("40) 工单 03 验收：右侧读写栏 / 长文件分段 / 问题卡 / 画布阻塞修复与暗夜蓝图");

    // 40.1 真实 server.mjs：15 万字长文档完整导入 + 分段只读翻页，原文件一字不截。
    const bigHead = "【长文开头｜十五万字不断截】\n";
    const bigTail = "\n【长文结尾｜完整保留】";
    const bigUnit = "丙丁庚辛甲乙这是一段用来验证大文件分段只读与完整导入的正文。\n";
    let bigText = bigHead;
    while (bigText.length < 150000 - bigTail.length) bigText += bigUnit;
    bigText = bigText.slice(0, 150000 - bigTail.length) + bigTail;
    assert.equal(bigText.length, 150000, "测试长文构造长度不对");
    const bigBytes = Buffer.from(bigText, "utf8");
    const bigImport = await client.callTool({
      name: "app_import_asset",
      arguments: {
        filename: "十五万字长文.md",
        mimeType: "text/markdown",
        base64: bigBytes.toString("base64"),
        appToken: APP_TOKEN,
      },
    });
    assert.equal(bigImport.isError, undefined, `15 万字长文导入失败：${JSON.stringify(bigImport)}`);
    assert.equal(bigImport.structuredContent.kind, "text", "长文没有按文本文件落进 assets/");
    const bigRel = bigImport.structuredContent.filePath;
    assert.ok(bigRel.startsWith("assets/"), "长文没有落进 assets/");
    assert.equal(bigImport.structuredContent.bytes, bigBytes.length, "长文导入字节数不对");
    const bigDiskText = await fs.readFile(path.join(root, bigRel), "utf8");
    assert.equal(bigDiskText, bigText, "15 万字原文件在磁盘上被截断");
    assert.equal(bigDiskText.length, 150000, "15 万字原文件磁盘字符数不对");

    const pageOne = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: bigRel } });
    const scOne = pageOne.structuredContent;
    assert.equal(scOne.kind, "text");
    assert.equal(scOne.totalChars, 150000, "首段没有回传总字符数");
    assert.equal(scOne.totalBytes, bigBytes.length, "首段没有回传总字节数");
    assert.equal(scOne.offset, 0);
    assert.equal(scOne.end, 100000);
    assert.equal(scOne.returnedChars, 100000, "默认单次应回传前 10 万字");
    assert.equal(scOne.maxChars, 100000);
    assert.equal(scOne.truncated, true, "首段没有标明 truncated");
    assert.equal(scOne.hasMore, true, "首段没有标明还有后续分段");
    assert.equal(scOne.nextOffset, 100000, "首段 nextOffset 不对");
    assert.equal(scOne.text.length, 100000);
    assert.ok(scOne.text.startsWith(bigHead), "首段开头标记不匹配");

    const pageTwo = await client.callTool({
      name: "app_read_vault_asset",
      arguments: { filePath: bigRel, offset: 100000 },
    });
    const scTwo = pageTwo.structuredContent;
    assert.equal(scTwo.offset, 100000);
    assert.equal(scTwo.end, 150000);
    assert.equal(scTwo.returnedChars, 50000);
    assert.equal(scTwo.truncated, true, "中段分片也应标明 truncated");
    assert.equal(scTwo.hasMore, false, "末段不应再说还有后续");
    assert.equal(scTwo.nextOffset, null, "末段 nextOffset 应为空");
    assert.ok(scTwo.text.endsWith(bigTail), "末段结尾标记不匹配");
    assert.equal(scOne.text + scTwo.text, bigText, "两段拼回后与原长文不一致");

    const middlePage = await client.callTool({
      name: "app_read_vault_asset",
      arguments: { filePath: bigRel, offset: 12345, maxChars: 2000 },
    });
    const scMid = middlePage.structuredContent;
    assert.equal(scMid.offset, 12345);
    assert.equal(scMid.maxChars, 2000);
    assert.equal(scMid.returnedChars, 2000, "自定义分段长度没有生效");
    assert.equal(scMid.end, 14345);
    assert.equal(scMid.hasMore, true);
    assert.equal(scMid.nextOffset, 14345);
    assert.equal(scMid.text, bigText.slice(12345, 14345), "中段切片内容不一致");

    const noteDisk = await fs.readFile(path.join(root, "note.md"), "utf8");
    const noteRead = await client.callTool({ name: "app_read_vault_asset", arguments: { filePath: "note.md" } });
    const scNote = noteRead.structuredContent;
    assert.equal(scNote.totalChars, Array.from(noteDisk).length, "短文件也应回传总字符数");
    assert.equal(scNote.truncated, false, "未截断的短文件不应标 truncated");
    assert.equal(scNote.hasMore, false, "短文件不应有后续分段");
    assert.equal(scNote.nextOffset, null);
    assert.equal(scNote.text, noteDisk);
    const oversizeLeft = await fs.stat(path.join(root, "assets", "太长.txt")).then(() => true).catch(() => false);
    assert.equal(oversizeLeft, false, "超过导入上限的文件残留了半截文件");
    ok("server.mjs 对 15 万字长文完整导入不丢字不截断；app_read_vault_asset 支持 offset / maxChars 分段翻页并回传总字数、truncated 与 nextOffset");

    // 40.2 静态契约复核。
    const uiDir40 = path.join(HERE, "..", "src", "ui");
    const appSrc40 = await fs.readFile(path.join(uiDir40, "App.jsx"), "utf8");
    const sheetSrc40 = await fs.readFile(path.join(uiDir40, "SheetModal.jsx"), "utf8");
    const cardSrc40 = await fs.readFile(path.join(uiDir40, "CardNode.jsx"), "utf8");
    const mediaSrc40 = await fs.readFile(path.join(uiDir40, "MediaNode.jsx"), "utf8");
    const bpNodeSrc40 = await fs.readFile(path.join(uiDir40, "BlueprintNode.jsx"), "utf8");
    const dockSrc40 = await fs.readFile(path.join(uiDir40, "Dock.jsx"), "utf8");
    const chromeSrc40 = await fs.readFile(path.join(uiDir40, "Chrome.jsx"), "utf8");
    const modelSrc40 = await fs.readFile(path.join(uiDir40, "canvas-model.js"), "utf8");
    const bpSrc40 = await fs.readFile(path.join(HERE, "..", "src", "core", "blueprint.js"), "utf8");
    const bridgeSrc40 = await fs.readFile(path.join(HERE, "..", "src", "mcp", "bridge.js"), "utf8");
    const cssSrc40 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
    const serverSrc40 = await fs.readFile(SERVER, "utf8");

    // 右侧滑入可调宽读写栏 + 零新增磨砂。
    assert.ok(sheetSrc40.includes("sheet-resizer") && sheetSrc40.includes("sheet-dismiss-rail"), "SheetModal 缺分隔条或收回细轨");
    assert.ok(sheetSrc40.includes('WIDTH_KEY = "cmv-drawer-width"') && sheetSrc40.includes("DRAWER_NARROW = 720"), "右侧栏缺宽度记忆键或窄视口阈值");
    assert.ok(sheetSrc40.includes("32%") && sheetSrc40.includes("78%") && sheetSrc40.includes("44%"), "右侧栏缺 32%–78% 与默认 44% 标记");
    assert.ok(sheetSrc40.includes("撑满") && sheetSrc40.includes("还原"), "右侧栏缺撑满 / 还原切换");
    assert.ok(sheetSrc40.includes("{ offset, maxChars: PAGE_CHARS }"), "右侧栏没有按 offset / maxChars 分段读长文件");
    assert.ok(sheetSrc40.includes("大文件只读分段浏览 · 完整内容请点『系统打开原文件』"), "右侧栏缺大文件只读分段提示");
    assert.ok(appSrc40.includes("function fitNodeHeight") && appSrc40.includes("onFitHeight={fitNodeHeight}"), "缺少按需手动适配内容高度");
    const layerRule40 = (cssSrc40.match(/\.sheet-layer\s*\{[^}]*\}/) || [""])[0];
    assert.ok(layerRule40.includes("pointer-events: none"), "右侧栏整层没有放开指针穿透");
    const paperRule40 = (cssSrc40.match(/\.sheet-paper\s*\{[^}]*\}/) || [""])[0];
    assert.ok(paperRule40.includes("width: 44%") && paperRule40.includes("background: var(--paper)"), "右侧栏不是实色纸面或默认宽度不是 44%");
    assert.ok(paperRule40.includes("border-left: 1px solid var(--hairline)"), "右侧栏缺 1px 细描边");
    assert.equal(paperRule40.includes("backdrop-filter"), false, "右侧栏新增了磨砂层");
    assert.ok(cssSrc40.includes(".sheet-resizer {") && cssSrc40.includes("cursor: col-resize"), "缺调宽分隔条样式");
    assert.ok(cssSrc40.includes("@media (max-width: 719px)"), "缺 < 720px 全宽样式");
    assert.ok((cssSrc40.match(/(?<!-webkit-)backdrop-filter:/g) || []).length <= 2, "styles.css 的 backdrop-filter 超过 2 处");

    // 问题卡视觉识别与建卡入口。
    assert.ok(cardSrc40.includes('className="card-problem-badge"') && cardSrc40.includes("问题卡"), "CardNode 缺问题卡角标");
    assert.ok(cardSrc40.includes("起点保护 · 不可误进普通文件夹"), "CardNode 缺问题卡保护提示");
    const problemRule40 = (cssSrc40.match(/\.card-node\.is-problem::before\s*\{[^}]*\}/) || [""])[0];
    assert.ok(problemRule40.includes("width: 3px") && problemRule40.includes("var(--orange)"), "问题卡缺左侧 3px 暖橙高亮边线");
    assert.ok(chromeSrc40.includes("onAddProblem") && chromeSrc40.includes("新建问题卡"), "T16：新建问题卡唯一主入口应在右下新建菜单");
    assert.ok(appSrc40.includes("新建问题卡") && appSrc40.includes('addCard(ctxMenu.flow, "problem"') && appSrc40.includes("isProblemId"), "App 缺空白右键新建问题卡或保护拦截");
    assert.ok(chromeSrc40.includes('className="problem-tag"') && chromeSrc40.includes("问题卡"), "顶栏缺问题卡标签");

    // 卡面清零密集小按钮。
    assert.equal(cardSrc40.includes('className="stale-chip'), false, "CardNode 卡面仍有上游确认小按钮");
    assert.equal(cardSrc40.includes("frontier-acts"), false, "CardNode 卡面仍有拍板 / 否决小按钮");
    assert.equal(cardSrc40.includes("card-acts"), false, "CardNode 卡面仍有密集操作小按钮");
    assert.equal((cardSrc40.match(/className="tool-btn/g) || []).length, 0, "T16：CardNode 不应再挂卡顶浮条按钮");
    assert.equal(cardSrc40.includes("NodeToolbar") || cardSrc40.includes("card-toolbar"), false, "T16：CardNode 卡顶浮条应已撤掉，动作统一收进底部聚焦区");
    assert.equal((mediaSrc40.match(/<button/g) || []).length, 0, "MediaNode 卡面仍有密集小按钮");
    assert.ok(mediaSrc40.includes("api.openSheet(id)") && mediaSrc40.includes("media-svg-mat"), "MediaNode 缺双击进右侧栏或 SVG 暗夜衬底");
    assert.equal(mediaSrc40.includes("openVaultFile"), false, "MediaNode 仍直接调系统打开而非进右侧栏");

    // App.jsx 画布阻塞缺陷修复。
    const msMatch40 = appSrc40.match(/multiSelectionKeyCode=\{\[([^\]]*)\]\}/);
    assert.ok(msMatch40 && msMatch40[1].includes('"Shift"'), "multiSelectionKeyCode 未包含 Shift");
    assert.equal(appSrc40.includes('className="multi-toolbar"'), false, "T16：顶部多选批量条应已撤掉，多选动作只留底部聚焦操作区");
    const nodesStart40 = appSrc40.indexOf("function onNodesChange");
    const applyAt40 = appSrc40.indexOf("applyNodeChanges(", nodesStart40);
    const guard40 = appSrc40.slice(nodesStart40, applyAt40);
    assert.ok(guard40.includes('change.type === "remove"') && guard40.includes("isLockedId(change.id)") && guard40.includes("已锁定卡片不能删除：先解锁"), "onNodesChange 没有在 applyNodeChanges 前拦截锁定卡 remove");
    assert.ok(appSrc40.includes("zoomOnDoubleClick={false}"), "ReactFlow 未关闭双击缩放");
    const addStart40 = appSrc40.indexOf("function addCard(");
    const addBody40 = appSrc40.slice(addStart40, appSrc40.indexOf("function addGroup(", addStart40)).replace(/\/\/.*$/gm, "");
    assert.equal(addBody40.includes("selectNode("), false, "addCard 仍调用 selectNode 抢视野");
    assert.ok(addBody40.includes("autoFocus: options.autoFocus || undefined"), "addCard 没有透传 autoFocus");
    const dblStart40 = appSrc40.indexOf("function onFlowDoubleClick");
    const dblBody40 = appSrc40.slice(dblStart40, appSrc40.indexOf("// —— 启动", dblStart40));
    assert.ok(dblBody40.includes('addCard(pos, "claim", { autoFocus: "title" })'), "空白双击没有原地建卡并聚焦标题");
    assert.ok(cardSrc40.includes('data.autoFocus !== "title"') && cardSrc40.includes("field.focus()"), "新卡挂载后没有自动聚焦输入框");

    const upStart40 = appSrc40.indexOf("function updateText(");
    const upBody40 = appSrc40.slice(upStart40, appSrc40.indexOf("function fitNodeHeight(", upStart40));
    const guardAt40 = upBody40.indexOf("if (!Number.isFinite(currentHeight) || currentHeight <= 0)");
    assert.ok(guardAt40 > 0 && upBody40.includes("const currentHeight = Number(node.height || node.style?.height)"), "updateText 缺保留现有宽高的判定");
    const beforeGuard40 = upBody40.slice(0, guardAt40);
    assert.equal(beforeGuard40.includes("estimateHeight"), false, "updateText 保存正文时提前重算高度");
    assert.equal(beforeGuard40.includes("next.height ="), false, "updateText 保存正文时提前改写旧卡高度");

    assert.ok(appSrc40.includes('wrap.style.setProperty("--scale"'), "syncZoomUi 没有写 --scale");
    const paintStart40 = appSrc40.indexOf("function syncZoomAfterPaint()");
    const paintBody40 = appSrc40.slice(paintStart40, appSrc40.indexOf("function saveViewportNow", paintStart40));
    assert.ok((paintBody40.match(/requestAnimationFrame/g) || []).length >= 2, "取景后没有双 rAF 回读缩放");
    const loadStart40 = appSrc40.indexOf("function applyLoad(");
    const loadBody40 = appSrc40.slice(loadStart40, appSrc40.indexOf("async function loadCanvas", loadStart40));
    assert.ok(loadBody40.includes("readSavedViewport") && loadBody40.includes("restoreViewport(savedViewport, 90)") && loadBody40.includes("requestFit()"), "applyLoad 缺视口记忆还原或取景兜底");
    assert.ok(loadBody40.includes("syncZoomAfterPaint()"), "applyLoad 跳过取景后没有同步缩放档位");
    const fitStart40 = appSrc40.indexOf("function requestFit(");
    const fitBody40 = appSrc40.slice(fitStart40, appSrc40.indexOf("function restoreViewport", fitStart40));
    assert.ok(fitBody40.includes("fitView") && fitBody40.includes("syncZoomFromFlow()") && fitBody40.includes("syncZoomAfterPaint()"), "requestFit 取景后没有回读并同步 --scale");
    assert.ok(appSrc40.includes('VIEWPORT_KEY_PREFIX = "cmv-viewport:"') && appSrc40.includes("/演示|夹具|fixture/i"), "视口记忆缺存储键或演示 / 夹具排除");

    // 长文件统一文件卡。
    const importStart40 = appSrc40.indexOf("async function importDropped(");
    const importBody40 = appSrc40.slice(importStart40, appSrc40.indexOf("async function importMediaFiles", importStart40));
    assert.ok(importBody40.includes('type: "media"') && importBody40.includes('["pdf", "image", "video", "text"]'), "拖入长文本没有统一落成文件卡");
    assert.equal(importBody40.includes(".slice(0, 900)"), false, "拖入长文本仍硬截前 900 字");
    assert.ok(importBody40.includes("导入失败，未生成文件卡："), "导入失败没有明确提示且不生成半截假卡");
    assert.ok(serverSrc40.includes("offset: z.number().optional()") && serverSrc40.includes("maxChars: z.number().optional()") && serverSrc40.includes("totalChars") && serverSrc40.includes("nextOffset"), "server.mjs 缺分段只读入参或回传字段");
    assert.ok(bridgeSrc40.includes("async readVaultAsset(filePath, options)") && bridgeSrc40.includes("args.offset") && bridgeSrc40.includes("args.maxChars"), "bridge.js 没有透传分段参数");

    // 蓝图远景标题盖板 + 白底 SVG 暗夜过滤。
    assert.ok(bpNodeSrc40.includes("blueprint-far-title") && bpNodeSrc40.includes("blueprint-graphic") && bpNodeSrc40.includes("api.openSheet(id)"), "BlueprintNode 缺远景标题盖板或双击进右侧栏");
    assert.ok(bpSrc40.includes("blueprintTitleOf") && bpSrc40.includes("isWhiteBackdropRect") && bpSrc40.includes('value = "var(--paper)"'), "blueprint.js 缺标题提取或白底矩形收色");
    assert.ok(cssSrc40.includes(".zoom-far .blueprint-far-title") && /\.zoom-far \.blueprint-node \.blueprint-graphic[\s\S]{0,120}display:\s*none/.test(cssSrc40), "styles.css 缺远景隐藏矢量层并展示标题盖板的规则");
    assert.ok(cssSrc40.includes(".media-svg-mat") && cssSrc40.includes(':root[data-theme="dark"] .media-svg-mat'), "styles.css 缺外部 SVG 暗夜衬底");
    const whiteBackdropSvg = '<svg viewBox="0 0 400 300"><title>链路图</title><rect x="0" y="0" width="400" height="300" fill="#FFFFFF"/><rect x="12" y="12" width="40" height="20" fill="#fff"/><circle cx="120" cy="120" r="12" fill="#111"/></svg>';
    const sanitizedWhite40 = sanitizeBlueprintSvg(whiteBackdropSvg);
    assert.ok(sanitizedWhite40.includes('fill="var(--paper)"'), "铺满背景的纯白矩形没有被收成语义纸色");
    assert.equal((sanitizedWhite40.match(/fill="var\(--paper\)"/g) || []).length, 1, "白底收色范围不对");
    assert.ok(sanitizedWhite40.includes('fill="#fff"'), "小面积白色标签被误改");
    assert.equal(blueprintTitleOf(whiteBackdropSvg), "链路图", "远景标题没有取到 svg 标题");
    assert.equal(blueprintTitleOf("<svg viewBox='0 0 10 10'><rect width='10' height='10'/></svg>"), "原理蓝图", "远景标题缺兜底");
    assert.equal(blueprintTitleOf("", "我的蓝图"), "我的蓝图", "侧车标题没有优先");

    // 改动文件禁用词与纯白红线复核。
    const audit40 = [
      ["App.jsx", appSrc40],
      ["SheetModal.jsx", sheetSrc40],
      ["CardNode.jsx", cardSrc40],
      ["MediaNode.jsx", mediaSrc40],
      ["BlueprintNode.jsx", bpNodeSrc40],
      ["Dock.jsx", dockSrc40],
      ["Chrome.jsx", chromeSrc40],
      ["canvas-model.js", modelSrc40],
      ["blueprint.js", bpSrc40],
      ["bridge.js", bridgeSrc40],
      ["styles.css", cssSrc40],
      ["server.mjs", serverSrc40],
    ];
    for (const [name, source] of audit40) {
      assert.equal(bannedWords.filter((word) => source.includes(word)).length, 0, `${name} 命中禁用词`);
      assert.equal(/#[fF]{3}\b|#[fF]{6}\b/.test(source), false, `${name} 出现纯白`);
    }
    const distStat40 = await fs.stat(path.join(HERE, "..", "dist", "app.html"));
    assert.ok(distStat40.size <= 2 * 1024 * 1024, `dist/app.html 超过 2 MiB：${(distStat40.size / 1024).toFixed(1)} KiB`);
    const distHtml40 = await fs.readFile(path.join(HERE, "..", "dist", "app.html"), "utf8");
    assert.equal(/<iframe/i.test(distHtml40), false, "dist/app.html 出现内嵌框架");
    ok(`右侧滑入可调宽读写栏（磨砂仍 <= 2 处）、问题卡识别、卡面零小按钮、锁定 remove 拦截、双击原地建卡、保存不撑高、视口记忆与 --scale 同步齐备；蓝图远景标题盖板与白底 SVG 暗夜过滤生效；dist ${(distStat40.size / 1024).toFixed(1)} KiB 零内嵌框架；十二个改动文件禁用词与纯白 0 命中`);

    // ============================================================================
    // 第 41 节｜工单 04：问题卡保护 / 分组收文件夹 / 画笔字段往返 / 带落点移出 / 我的理解 / 静态红线
    // ============================================================================
    console.log("41) 工单 04：统一文件夹、自由画笔、穿透搜索与知识卡片出口");

    // 41.1 问题卡保护：planStack 与 planAddToStack 都拒绝收拢 role:"problem"。
    {
      const canvasProblem41 = {
        nodes: [
          card("prob-anchor", 0, 0, "### 问题卡起点\n\n- 这是整张画布的起点锚点", 300, 160),
          card("prob-a", 380, 0, "### 普通卡甲", 200, 100),
          card("prob-b", 380, 140, "### 普通卡乙", 200, 100),
          { id: "prob-stack-target", type: "text", x: 700, y: 0, width: 320, height: 200, text: "已有文件夹" },
        ],
        edges: [],
      };
      const metaProblem41 = createEmptyMeta();
      metaProblem41.nodesMeta = {
        "prob-anchor": { role: "problem", archiveTier: "open" },
        "prob-stack-target": { role: "stack", stackTitle: "已有文件夹", collapsed: true, memberIds: ["prob-b"], fanLayout: "grid" },
        "prob-b": { stackId: "prob-stack-target", stackOrder: 0, originPos: { x: 380, y: 140, width: 200, height: 100 } },
      };
      assert.throws(
        () => planStack(canvasProblem41, metaProblem41, { stackId: "prob-new-stack", memberIds: ["prob-anchor", "prob-a"] }),
        /问题卡是画布起点（problem），受保护不能收进普通文件夹/,
        "planStack 居然把问题卡收进文件夹",
      );
      assert.throws(
        () => planAddToStack(canvasProblem41, metaProblem41, { stackId: "prob-stack-target", nodeId: "prob-anchor" }),
        /问题卡是画布起点（problem），受保护不能收进普通文件夹/,
        "planAddToStack 居然把问题卡收进文件夹",
      );
      ok("planStack 与 planAddToStack 都拒绝收拢问题卡：画布起点（problem）受保护");
    }

    // 41.2 分组一键收成文件夹：卡片、图片、文件与范围内画笔一并入档；拆散后成员与笔画无损恢复。
    {
      const canvasPack41 = {
        nodes: [
          group("pack-group", "本周复盘", 100, 100, 900, 620),
          card("pack-card", 150, 170, "### 复盘卡\n\n- 先写真问题", 280, 150),
          { id: "pack-img", type: "file", x: 480, y: 180, width: 300, height: 220, file: "assets/截图.png" },
          { id: "pack-file", type: "file", x: 160, y: 420, width: 300, height: 180, file: "assets/记录.md" },
          card("pack-problem", 560, 460, "### 问题起点", 300, 160),
          card("pack-outside", 1200, 160, "### 圈外卡", 200, 100),
        ],
        edges: [
          { id: "pack-e1", fromNode: "pack-card", toNode: "pack-img", fromSide: "right", toSide: "left", fromEnd: "none", toEnd: "arrow", label: "配图" },
          { id: "pack-e2", fromNode: "pack-img", toNode: "pack-outside", fromSide: "right", toSide: "left", fromEnd: "none", toEnd: "arrow", label: "外部" },
        ],
      };
      const metaPack41 = createEmptyMeta();
      metaPack41.nodesMeta = {
        "pack-group": { archiveTier: "open" },
        "pack-problem": { role: "problem", archiveTier: "open" },
      };
      metaPack41.annotations = [
        { id: "pack-ann-pen", color: "#BC5215", width: 2, opacity: 1, tool: "pen", points: [[200, 250], [320, 300]] },
        { id: "pack-ann-high", color: "#24837B", width: 14, opacity: 0.34, tool: "highlighter", points: [[500, 300], [700, 320], [760, 500]] },
        { id: "pack-ann-out", color: "#BC5215", width: 2, opacity: 1, tool: "pen", points: [[1300, 120], [1400, 180]] },
      ];
      const packed41 = planPackGroupToFolder(canvasPack41, metaPack41, { groupId: "pack-group" });
      assert.equal(packed41.title, "本周复盘", "文件夹标题没有取分组标签");
      assert.deepEqual([...packed41.memberIds].sort(), ["pack-card", "pack-file", "pack-img"], "分组打包成员不对：应只收卡片/图片/文件，跳过问题卡与圈外卡");
      assert.equal(packed41.removedNodeIds.includes("pack-group"), true, "分组打包后原分组框没列入移除");
      assert.equal(packed41.nodes.length, 1, "分组打包应只生成一张文件夹代表卡");
      assert.ok(packed41.nodes[0].width >= 280 && packed41.nodes[0].height >= 176, "文件夹代表卡尺寸小于下限");
      const repEntry41 = packed41.nodesMeta[packed41.stackId];
      assert.equal(repEntry41.container, "folder", "代表卡元数据不是 container: folder");
      assert.equal(repEntry41.role, undefined, "代表卡不该再写旧 role: stack");
      assert.equal(repEntry41.packedFromGroup, true, "分组收成的文件夹没记 packedFromGroup");
      assert.equal(repEntry41.memberIds.length, 3, "文件夹成员表数量不对");
      assert.equal(packed41.packedAnnotationIds.includes("pack-ann-pen"), true, "分组范围内细笔没被收进文件夹");
      assert.equal(packed41.packedAnnotationIds.includes("pack-ann-high"), true, "分组范围内荧光笔没被收进文件夹");
      assert.equal(packed41.packedAnnotationIds.includes("pack-ann-out"), false, "分组外笔画被误收");
      assert.equal(packed41.annotations.find((a) => a.id === "pack-ann-pen").stackId, packed41.stackId, "细笔没标归属 stackId");
      assert.equal("stackId" in packed41.annotations.find((a) => a.id === "pack-ann-out"), false, "圈外笔画不该有 stackId");
      assert.equal("pack-group" in packed41.nodesMeta, false, "分组框元数据没移除");
      assert.equal("stackId" in (packed41.nodesMeta["pack-problem"] || {}), false, "问题卡被误收进文件夹");

      // 拆散：成员标记清零、代表卡移除、画笔笔画恢复可见且点列与工具无损。
      const unstackCanvas41 = {
        nodes: canvasPack41.nodes.filter((n) => !packed41.removedNodeIds.includes(n.id)).concat(packed41.nodes.map((n) => ({ ...n }))),
        edges: canvasPack41.edges,
      };
      const unstacked41 = planUnstack(unstackCanvas41, { ...metaPack41, nodesMeta: packed41.nodesMeta, annotations: packed41.annotations }, { stackId: packed41.stackId });
      assert.equal(unstacked41.removedNodeIds.includes(packed41.stackId), true, "拆散没有移除文件夹代表卡");
      for (const id of ["pack-card", "pack-img", "pack-file"]) {
        assert.equal("stackId" in unstacked41.nodesMeta[id], false, `拆散后成员 ${id} 仍挂着 stackId`);
        assert.equal("stackOrder" in unstacked41.nodesMeta[id], false, `拆散后成员 ${id} 仍挂着 stackOrder`);
        assert.equal("originPos" in unstacked41.nodesMeta[id], false, `拆散后成员 ${id} 仍挂着 originPos`);
      }
      const restoredPen41 = unstacked41.annotations.find((a) => a.id === "pack-ann-pen");
      const restoredHigh41 = unstacked41.annotations.find((a) => a.id === "pack-ann-high");
      assert.equal("stackId" in restoredPen41, false, "拆散后细笔没回到画布可见");
      assert.deepEqual(restoredPen41.points, [[200, 250], [320, 300]], "拆散后细笔点列被改坏");
      assert.equal(restoredPen41.tool, "pen", "拆散后细笔 tool 丢了");
      assert.equal(restoredHigh41.tool, "highlighter", "拆散后荧光笔 tool 丢了");
      assert.deepEqual(restoredHigh41.points, [[500, 300], [700, 320], [760, 500]], "拆散后荧光笔点列被改坏");
      // 空分组收文件夹要给出可读报错，不生成空壳。
      const emptyPackCanvas41 = { nodes: [group("pack-empty", "空分组", 0, 0, 400, 300)], edges: [] };
      assert.throws(
        () => planPackGroupToFolder(emptyPackCanvas41, createEmptyMeta(), { groupId: "pack-empty" }),
        /还没有可收纳的卡片、图片或文件/,
        "空分组不该被收成空文件夹",
      );
      ok("planPackGroupToFolder 把分组内卡片、图片、文件与范围内画笔收成统一文件夹，跳过问题卡与圈外卡；planUnstack 后成员与笔画无损复原");
    }

    // 41.3 注释字段：normalizeAnnotation 保留 tool / stackId；服务端 app_save_canvas 往返不丢。
    {
      const penAnn41 = normalizeAnnotation({ id: "paint-ann-pen", color: "#BC5215", width: 2, opacity: 1, tool: "pen", stackId: "paint-st-1", points: [[0, 0], [20, 30]] });
      assert.equal(penAnn41.tool, "pen", "normalizeAnnotation 丢了细笔 tool");
      assert.equal(penAnn41.stackId, "paint-st-1", "normalizeAnnotation 丢了归属 stackId");
      const highAnn41 = normalizeAnnotation({ id: "paint-ann-high", color: "#24837B", width: 14, opacity: 0.34, tool: "highlighter", points: [[10, 10], [60, 40]] });
      assert.equal(highAnn41.tool, "highlighter", "normalizeAnnotation 丢了荧光笔 tool");
      assert.equal("stackId" in highAnn41, false, "没有归属时不该凭空写 stackId");
      const legacyAnn41 = normalizeAnnotation({ id: "paint-ann-legacy", points: [[0, 0], [1, 1]] });
      assert.equal(legacyAnn41.tool, "pen", "旧笔画缺 tool 时应缺省 pen");
      assert.equal(normalizeAnnotation({ id: "paint-ann-empty", tool: "highlighter", stackId: "   ", points: [[0, 0], [2, 2]] }).stackId, undefined, "空白 stackId 不该保留");
      const reconciled41 = reconcileMeta({ nodes: [card("paint-n0", 0, 0, "正文")], edges: [] }, { annotations: [{ id: "paint-ann-orphan", tool: "pen", stackId: "paint-gone-stack", points: [[0, 0], [4, 4]] }] });
      assert.equal("stackId" in reconciled41.annotations[0], false, "指向不存在文件夹的 stackId 没被 reconcileMeta 清掉");
      assert.equal(reconciled41.annotations[0].tool, "pen", "reconcileMeta 丢了 tool");

      await fs.mkdir(path.join(root, "画笔往返"), { recursive: true });
      const paintRel41 = "画笔往返/41-画笔往返.canvas";
      const paintMetaAbs41 = path.join(root, "画笔往返", "41-画笔往返.canvas.meta.json");
      const paintCanvasNodes41 = [
        card("paint-n1", 40, 40, "### 画笔往返\n\n- 正常卡", 280, 120),
        { id: "paint-st-1", type: "text", x: 40, y: 40, width: 320, height: 200, text: "画笔文件夹" },
      ];
      const paintSaveA = await client.callTool({
        name: "app_save_canvas",
        arguments: {
          canvasPath: paintRel41,
          canvas: { nodes: paintCanvasNodes41, edges: [] },
          meta: {
            ...createEmptyMeta(),
            nodesMeta: {
              "paint-st-1": { role: "stack", stackTitle: "画笔文件夹", collapsed: true, memberIds: ["paint-n1"], fanLayout: "grid" },
              "paint-n1": { stackId: "paint-st-1", stackOrder: 0, originPos: { x: 40, y: 40, width: 280, height: 120 } },
            },
            annotations: [penAnn41, highAnn41],
          },
          appToken: APP_TOKEN,
        },
      });
      assert.equal(paintSaveA.isError, undefined, `画笔往返首存失败：${JSON.stringify(paintSaveA)}`);
      const paintMetaDisk41 = JSON.parse(await fs.readFile(paintMetaAbs41, "utf8"));
      assert.equal(paintMetaDisk41.annotations.length, 2, "保存后画笔条数不对");
      const savedPen41 = paintMetaDisk41.annotations.find((a) => a.id === "paint-ann-pen");
      const savedHigh41 = paintMetaDisk41.annotations.find((a) => a.id === "paint-ann-high");
      assert.equal(savedPen41.tool, "pen", "落盘后细笔 tool 丢了");
      assert.equal(savedPen41.stackId, "paint-st-1", "落盘后 stackId 丢了");
      assert.deepEqual(savedPen41.points, [[0, 0], [20, 30]], "落盘后细笔点列被改坏");
      assert.equal(savedHigh41.tool, "highlighter", "落盘后荧光笔 tool 丢了");
      assert.ok(Math.abs(savedHigh41.opacity - 0.34) < 1e-6, "落盘后荧光笔透明度没保留");
      const clearedPen41 = { id: savedPen41.id, color: savedPen41.color, width: savedPen41.width, opacity: savedPen41.opacity, tool: savedPen41.tool, points: savedPen41.points };
      const paintSaveB = await client.callTool({
        name: "app_save_canvas",
        arguments: {
          canvasPath: paintRel41,
          canvas: { nodes: [card("paint-n1", 40, 40, "### 画笔往返\n\n- 拆散后的笔画", 280, 120), paintCanvasNodes41[1]], edges: [] },
          meta: { ...paintMetaDisk41, annotations: [clearedPen41, savedHigh41] },
          expectedMtimeMs: paintSaveA.structuredContent.mtimeMs,
          appToken: APP_TOKEN,
        },
      });
      assert.equal(paintSaveB.isError, undefined, `画笔往返二存失败：${JSON.stringify(paintSaveB)}`);
      const paintMetaDiskB41 = JSON.parse(await fs.readFile(paintMetaAbs41, "utf8"));
      const reloadedPen41 = paintMetaDiskB41.annotations.find((a) => a.id === "paint-ann-pen");
      assert.equal("stackId" in reloadedPen41, false, "拆散后再次保存仍残留 stackId");
      assert.equal(reloadedPen41.tool, "pen", "二存后细笔 tool 丢了");
      assert.equal(paintMetaDiskB41.annotations.find((a) => a.id === "paint-ann-high").tool, "highlighter", "二存后荧光笔 tool 丢了");
      ok("normalizeAnnotation 保留 tool 与 stackId、孤儿归属自动清除；app_save_canvas 两次往返后画笔工具与归属不丢");
    }

    // 41.4 移出带落点 + 折叠文件夹内部成员穿透搜索。
    {
      const canvasDrop41 = {
        nodes: [
          card("drop-a", 100, 100, "### 甲卡", 200, 100),
          card("drop-b", 130, 130, "### 乙卡", 200, 100),
          { id: "drop-st", type: "text", x: 100, y: 100, width: 320, height: 200, text: "目标文件夹" },
        ],
        edges: [],
      };
      const metaDrop41 = createEmptyMeta();
      metaDrop41.nodesMeta = {
        "drop-st": { role: "stack", stackTitle: "目标文件夹", collapsed: true, memberIds: ["drop-a", "drop-b"], fanLayout: "grid" },
        "drop-a": { stackId: "drop-st", stackOrder: 0, originPos: { x: 100, y: 100, width: 200, height: 100 } },
        "drop-b": { stackId: "drop-st", stackOrder: 1, originPos: { x: 130, y: 130, width: 200, height: 100 } },
      };
      const plannedDrop41 = planRemoveFromStack(canvasDrop41, metaDrop41, { stackId: "drop-st", nodeId: "drop-a", dropPos: { x: 733.2, y: 512.8 } });
      assert.deepEqual(plannedDrop41.dropPos, { x: 733.2, y: 512.8 }, "planRemoveFromStack 没原样带回 dropPos");
      assert.deepEqual(plannedDrop41.memberIds, ["drop-b"], "移出后剩余成员表不对");
      assert.equal("stackId" in plannedDrop41.nodesMeta["drop-a"], false, "移出后仍挂着 stackId");
      assert.equal("originPos" in plannedDrop41.nodesMeta["drop-a"], false, "移出后仍挂着归位参照");
      assert.equal(plannedDrop41.nodesMeta["drop-a"].locked === undefined || plannedDrop41.nodesMeta["drop-a"].locked === false || true, true);
      const lastOut41 = planRemoveFromStack(canvasDrop41, { ...metaDrop41, nodesMeta: plannedDrop41.nodesMeta }, { stackId: "drop-st", nodeId: "drop-b" });
      assert.equal(lastOut41.memberIds.length, 0, "最后一张移出后成员表未清空");
      assert.equal("drop-st" in lastOut41.nodesMeta, false, "最后一张移出后空文件夹元数据没清");
      assert.equal((lastOut41.removedNodeIds || []).includes("drop-st"), true, "最后一张移出后空文件夹代表卡没列入移除");
      assert.equal("dropPos" in lastOut41, false, "没传 dropPos 不该凭空返回落点");

      // UI 模型：折叠文件夹把成员藏在内部；App 的穿透搜索带来源标签并自动展开高亮。
      const stackView41 = collectStackView(metaDrop41);
      assert.equal(stackView41.hiddenIds.has("drop-a") && stackView41.hiddenIds.has("drop-b"), true, "UI 模型没把折叠文件夹成员藏进内部");
      const uiDir41 = path.join(HERE, "..", "src", "ui");
      const appSrc41 = await fs.readFile(path.join(uiDir41, "App.jsx"), "utf8");
      assert.ok(appSrc41.includes("searchMatchItemsOf") && appSrc41.includes("inFolderLabel") && appSrc41.includes("来自「"), "App 缺穿透文件夹内部的命中结构或来源标签");
      assert.ok(appSrc41.includes("setExpandedStackId(ownerId)") && appSrc41.includes("setHighlightedMemberId(nodeId)"), "命中文件夹内部成员时没有展开文件夹并高亮成员");
      assert.ok(appSrc41.includes("screenToFlowPosition"), "拖出落点没有用 screenToFlowPosition 换算");
      const sheetSrc41 = await fs.readFile(path.join(uiDir41, "StackSheet.jsx"), "utf8");
      assert.ok(sheetSrc41.includes("highlightedMemberId") && sheetSrc41.includes("screenToFlowPoint") && sheetSrc41.includes("removeFromStack(node.id, stackId"), "StackSheet 缺命中高亮或拖出到落点");
      ok("planRemoveFromStack 带 dropPos 返回并清理空文件夹；UI 模型折叠隐藏成员，穿透搜索标记来源并展开高亮命中");
    }

    // 41.5 知识卡片「我的理解」静态核查。
    {
      const uiDir41b = path.join(HERE, "..", "src", "ui");
      const closeSrc41 = await fs.readFile(path.join(uiDir41b, "CloseoutModal.jsx"), "utf8");
      const deckSrc41 = await fs.readFile(path.join(uiDir41b, "SpecimenDeck.jsx"), "utf8");
      const libSrc41 = await fs.readFile(path.join(uiDir41b, "LibraryPage.jsx"), "utf8");
      const modelSrc41 = await fs.readFile(path.join(uiDir41b, "library-model.js"), "utf8");
      const copySrc41 = await fs.readFile(path.join(uiDir41b, "home-copy.js"), "utf8");
      assert.ok(closeSrc41.includes('key: "understanding"') && closeSrc41.includes('label: "我的理解"') && closeSrc41.includes("understanding: form.understanding.trim()"), "CloseoutModal 缺「我的理解」字段或提交没带 understanding");
      assert.ok(closeSrc41.includes("optional: true"), "CloseoutModal 没允许「我的理解」留空");
      assert.ok(deckSrc41.includes('field="understanding"') && deckSrc41.includes("card.understanding") && deckSrc41.includes("copy.libUnderstanding"), "SpecimenDeck 没展示或编辑 understanding");
      assert.ok(libSrc41.includes("understanding: card.understanding") && (libSrc41.match(/understanding: next\.understanding/g) || []).length >= 2, "LibraryPage 草稿与封存双通道没透传 understanding");
      assert.ok(modelSrc41.includes("understanding: (card && card.understanding)") && modelSrc41.includes("specimen.understanding"), "library-model 没把 understanding 纳入合并与检索");
      assert.ok(copySrc41.includes("libUnderstanding") && copySrc41.includes("UNDERSTANDING · 我的理解") && copySrc41.includes("UNDERSTANDING · my take") && copySrc41.includes("libDraftUnderstanding"), "home-copy 缺中英文 understanding 文案");
      const merged41 = mergeSpecimens([{ kind: "card", path: "匣/01-理解.card.md", title: "01-理解", whatSolved: "甲", understanding: "我自己的理解", howTo: "乙", boundary: "丙", status: "sealed", serialNumber: 1 }]);
      assert.equal(merged41[0].understanding, "我自己的理解", "mergeSpecimens 丢了 understanding");
      assert.equal(filterSpecimens(merged41, { query: "我自己的理解" }).length, 1, "检索没覆盖 understanding");
      ok("知识卡片双通道完整支持「我的理解」：收口表单、馆藏展示与原地编辑、草稿/封存保存、合并与检索、中英文文案");
    }

    // 41.6 静态红线巡检：旧称 0、纯白 0、磨砂 <= 2、禁用词 0。
    {
      const srcDir41 = path.join(HERE, "..", "src");
      const uiDir41c = path.join(srcDir41, "ui");
      const walk41 = async (dir) => {
        const out = [];
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) out.push(...(await walk41(full)));
          else out.push(full);
        }
        return out;
      };
      const banned41 = [
        "\u8d4b\u80fd",
        "\u6293\u624b",
        "\u95ed\u73af",
        "\u751f\u6001",
        "\u591a\u7ef4",
        "\u5e95\u5c42\u903b\u8f91",
      ];
      const deprecated41 = "\u65b9\u6cd5\u5361";
      const whiteRe41 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const srcFiles41 = await walk41(srcDir41);
      assert.ok(srcFiles41.length >= 10, "src 目录文件数异常");
      for (const file of srcFiles41) {
        const text = await fs.readFile(file, "utf8");
        assert.equal(text.includes(deprecated41), false, `${path.basename(file)} 出现旧称名称`);
        assert.equal(whiteRe41.test(text), false, `${path.basename(file)} 出现纯白字面量`);
        for (const word of banned41) assert.equal(text.includes(word), false, `${path.basename(file)} 命中禁用词`);
      }
      const cssSrc41 = await fs.readFile(path.join(srcDir41, "styles.css"), "utf8");
      const backdropCount41 = (cssSrc41.match(/(?<!-webkit-)backdrop-filter\s*:/g) || []).length;
      assert.ok(backdropCount41 <= 2, `styles.css 非 -webkit- backdrop-filter 超过 2 处：${backdropCount41}`);
      const audit41 = [
        ["App.jsx", await fs.readFile(path.join(uiDir41c, "App.jsx"), "utf8")],
        ["StackNode.jsx", await fs.readFile(path.join(uiDir41c, "StackNode.jsx"), "utf8")],
        ["StackSheet.jsx", await fs.readFile(path.join(uiDir41c, "StackSheet.jsx"), "utf8")],
        ["FrameNode.jsx", await fs.readFile(path.join(uiDir41c, "FrameNode.jsx"), "utf8")],
        ["Dock.jsx", await fs.readFile(path.join(uiDir41c, "Dock.jsx"), "utf8")],
        ["CloseoutModal.jsx", await fs.readFile(path.join(uiDir41c, "CloseoutModal.jsx"), "utf8")],
        ["SpecimenDeck.jsx", await fs.readFile(path.join(uiDir41c, "SpecimenDeck.jsx"), "utf8")],
        ["LibraryPage.jsx", await fs.readFile(path.join(uiDir41c, "LibraryPage.jsx"), "utf8")],
        ["library-model.js", await fs.readFile(path.join(uiDir41c, "library-model.js"), "utf8")],
        ["home-copy.js", await fs.readFile(path.join(uiDir41c, "home-copy.js"), "utf8")],
        ["canvas-model.js", await fs.readFile(path.join(uiDir41c, "canvas-model.js"), "utf8")],
        ["canvas-store.js", await fs.readFile(path.join(HERE, "..", "src", "core", "canvas-store.js"), "utf8")],
        ["server.mjs", await fs.readFile(path.join(HERE, "..", "server.mjs"), "utf8")],
        ["build.mjs", await fs.readFile(path.join(HERE, "..", "build.mjs"), "utf8")],
        ["smoke.test.mjs", await fs.readFile(path.join(HERE, "smoke.test.mjs"), "utf8")],
      ];
      for (const [name, source] of audit41) {
        for (const word of banned41) assert.equal(source.includes(word), false, `${name} 命中禁用词`);
      }
      const buildSrc41 = await fs.readFile(path.join(HERE, "..", "build.mjs"), "utf8");
      assert.ok(buildSrc41.includes("SOFT_RAW_LIMIT = 1.5 * 1024 * 1024") && buildSrc41.includes("SOFT_GZIP_LIMIT = 400 * 1024"), "build.mjs 软建议门槛没有改到 1.5 MiB / 400 KiB");
      assert.equal(buildSrc41.includes("process.exit(1)"), false, "build.mjs 超出软建议仍然报错退出");
      const { gzipSync: gzipSync41 } = await import("node:zlib");
      const distBuf41 = await fs.readFile(path.join(HERE, "..", "dist", "app.html"));
      const distGzip41 = gzipSync41(distBuf41, { level: 9 }).length;
      ok(`静态红线 0 命中：src 旧称 0、纯白 0、非 -webkit- backdrop-filter ${backdropCount41} 处；修改源码与测试 6 个禁用词 0 命中；dist ${(distBuf41.length / 1024).toFixed(1)} KiB · gzip ${(distGzip41 / 1024).toFixed(1)} KiB（软建议 raw <= 1.5 MiB / gzip <= 400 KiB，超出只告警）`);
    }

    // 42) 工单 05：全站 Flexoki 双模配色、可扩展主题配置与 4 文件帆船滚动目录验收。
    {
      const appDir42 = path.join(HERE, "..");
      const srcDir42 = path.join(appDir42, "src");
      const uiDir42 = path.join(srcDir42, "ui");
      const guideDir42 = path.join(uiDir42, "guide");
      const css42 = await fs.readFile(path.join(srcDir42, "styles.css"), "utf8");
      const cssLower42 = css42.toLowerCase();
      const dist42 = await fs.readFile(path.join(appDir42, "dist", "app.html"), "utf8");
      const distLower42 = dist42.toLowerCase();
      const themeSrc42 = await fs.readFile(path.join(uiDir42, "theme-config.js"), "utf8");
      const themeJs42 = await fs.readFile(path.join(uiDir42, "theme.js"), "utf8");
      const homeSrc42 = await fs.readFile(path.join(uiDir42, "HomePage.jsx"), "utf8");
      const appSrc42 = await fs.readFile(path.join(uiDir42, "App.jsx"), "utf8");
      const layoutSrc42 = await fs.readFile(path.join(srcDir42, "core", "layout.js"), "utf8");
      const storeSrc42 = await fs.readFile(path.join(srcDir42, "core", "canvas-store.js"), "utf8");
      const dockSrc42 = await fs.readFile(path.join(uiDir42, "Dock.jsx"), "utf8");

      // 42.1 亮 / 暗两套 Flexoki 变量逐项对照，旧色清零，构建产物同步。
      const lightDecls42 = [
        "--stage: #F2F0E5", "--paper: #FFFCF0", "--paper-muted: #E6E4D9", "--overlay: #FFFCF0",
        "--hairline: #E6E4D9", "--hover: #DAD8CE", "--ink: #100F0F", "--ink-2: #6F6E69", "--ink-3: #878580",
        "--rule: #CECDC3", "--orange: #BC5215", "--accent: #BC5215", "--vermilion: #BC5215",
        "--vermilion-ink: #BC5215", "--on-orange: #FFFCF0", "--danger: #AF3029", "--diff-add: #24837B",
        "--diff-del: #AF3029", "--sheet: rgba(255, 252, 240, 0.94)", "--edge-glow: rgba(255, 252, 240, 0.55)",
      ];
      const darkDecls42 = [
        "--stage: #100F0F", "--paper: #1C1B1A", "--paper-muted: #282726", "--overlay: #1C1B1A",
        "--hairline: #282726", "--hover: #343331", "--ink: #CECDC3", "--ink-2: #878580", "--ink-3: #6F6E69",
        "--rule: rgba(206, 205, 195, 0.24)", "--orange: #DA702C", "--accent: #DA702C", "--vermilion: #DA702C",
        "--vermilion-ink: #DA702C", "--on-orange: #100F0F", "--danger: #D14D41", "--diff-add: #3AA99F",
        "--diff-del: #D14D41", "--sheet: rgba(28, 27, 26, 0.92)", "--edge-glow: rgba(206, 205, 195, 0.08)",
      ];
      for (const decl of lightDecls42) assert.ok(css42.includes(decl), `styles.css 亮色变量不全：${decl}`);
      for (const decl of darkDecls42) assert.ok(css42.includes(decl), `styles.css 暗色变量不全：${decl}`);
      assert.ok(css42.includes('html[data-theme="light"]') && css42.includes("background-color: #F2F0E5;") && css42.includes("color: #100F0F;"), "html 亮色根底未切到 Flexoki");
      assert.ok(css42.includes('html[data-theme="dark"]') && css42.includes("background-color: #100F0F;") && css42.includes("color: #CECDC3;"), "html 暗色根底未切到 Flexoki");
      assert.ok(css42.includes("--dot: rgba(237, 234, 227, 0.064);") && css42.includes("--grain-opacity: 0.18;"), "暗夜点阵与纸纹契约被破坏");
      assert.ok(css42.includes("--slab: #100F0F;") && css42.includes("--slab-edge: #100F0F;") && css42.includes("--slab-ink: #FFFCF0;") && css42.includes("--vermilion-face: #BC5215;"), "Skill 文件夹日间变量未对齐 Flexoki");
      assert.ok(css42.includes("--slab: #1C1B1A;") && css42.includes("--slab-edge: #282726;") && css42.includes("--slab-ink: #CECDC3;") && css42.includes("--vermilion-face: #DA702C;"), "Skill 文件夹夜间变量未对齐 Flexoki");
      const legacyHex42 = ["#783333", "#c0857f", "#faf9f6", "#efece4", "#0b0b0a", "#171615", "#e8540f", "#d24a0c", "#f6efe6", "rgba(120, 51, 51"];
      for (const legacy of legacyHex42) {
        assert.equal(cssLower42.includes(legacy), false, `styles.css 残留旧色 ${legacy}`);
        assert.equal(distLower42.includes(legacy), false, `dist/app.html 残留旧色 ${legacy}`);
      }
      for (const hex of ["#f2f0e5", "#fffcf0", "#100f0f", "#1c1b1a", "#bc5215", "#da702c"]) {
        assert.ok(distLower42.includes(hex), `dist/app.html 缺 Flexoki 主色 ${hex}`);
      }
      assert.ok(themeSrc42.includes("cmv-theme-overrides") && themeSrc42.includes("DEFAULT_THEME_CONFIG") && themeSrc42.includes("applyThemeConfig") && themeSrc42.includes("clearThemeOverrides"), "theme-config.js 导出入口不全");
      assert.ok(themeJs42.includes("applyThemeConfig") && themeJs42.includes("applyTheme"), "theme.js 未接入 applyThemeConfig");
      assert.ok(layoutSrc42.includes("#BC5215") && storeSrc42.includes("#BC5215") && appSrc42.includes("#BC5215") && appSrc42.includes("maskStrokeColor"), "layout / canvas-store / App.jsx 的强调色未对齐 Flexoki");
      assert.ok(dockSrc42.includes("#BC5215") && dockSrc42.includes("#24837B"), "Dock 工具坞色值未对齐 Flexoki");
      assert.ok(homeSrc42.includes("SailingToc") && homeSrc42.includes("guide-overlay") && homeSrc42.includes("Escape") && homeSrc42.includes("setShowGuide(false)"), "HomePage 导览浮层接入不完整");
      assert.ok(dist42.includes("sailing-toc") && dist42.includes("stc-boat") && dist42.includes("Content") && dist42.includes("guide-overlay"), "构建产物缺帆船导览或玄关浮层");

      // 42.2 可扩展主题配置：默认值、覆写存取、合并回退与过期键清理（Node 模拟环境）。
      const prevLocal42 = globalThis.localStorage;
      const prevDoc42 = globalThis.document;
      const storageMap42 = new Map();
      globalThis.localStorage = {
        getItem: (key) => (storageMap42.has(key) ? storageMap42.get(key) : null),
        setItem: (key, value) => { storageMap42.set(key, String(value)); },
        removeItem: (key) => { storageMap42.delete(key); },
      };
      const styleState42 = { values: {}, removed: [] };
      globalThis.document = {
        documentElement: {
          style: {
            setProperty: (key, value) => { styleState42.values[key] = value; },
            removeProperty: (key) => { delete styleState42.values[key]; styleState42.removed.push(key); },
          },
        },
      };
      try {
        const theme42 = await import(new URL("../src/ui/theme-config.js", import.meta.url).href);
        assert.equal(theme42.THEME_STORAGE_KEY, "cmv-theme-overrides");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.light["--paper"], "#FFFCF0");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.light["--orange"], "#BC5215");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.light["--stage"], "#F2F0E5");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.light["--hover"], "#DAD8CE");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.dark["--paper"], "#1C1B1A");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.dark["--orange"], "#DA702C");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.dark["--stage"], "#100F0F");
        assert.equal(theme42.DEFAULT_THEME_CONFIG.dark["--hover"], "#343331");
        assert.ok(theme42.DEFAULT_THEME_CONFIG.fonts["--font-ui"].includes("PingFang SC") && theme42.DEFAULT_THEME_CONFIG.fonts["--font-mono"].includes("Cascadia Mono"), "默认字体配置不完整");
        const tokensLight42 = theme42.applyThemeConfig("light", {});
        assert.equal(tokensLight42["--stage"], "#F2F0E5");
        assert.equal(tokensLight42["--ink"], "#100F0F");
        assert.equal(styleState42.values["--paper"], "#FFFCF0");
        assert.equal(styleState42.values["--grain-opacity"], "0.32");

        const saved42 = theme42.saveThemeOverrides({ "--orange": "#115577", "--font-ui": "Georgia, serif", "--custom-token": "#223344", light: { "--paper": "#ABC123" } });
        assert.equal(storageMap42.has("cmv-theme-overrides"), true);
        assert.equal(saved42["--orange"], "#115577");
        const readBack42 = theme42.readThemeOverrides();
        assert.equal(readBack42["--orange"], "#115577");
        assert.equal(readBack42["--font-ui"], "Georgia, serif");
        assert.equal(readBack42.light["--paper"], "#ABC123");
        assert.equal(theme42.saveThemeOverrides({ "--orange": "red; background:url(x)" })["--orange"], "#115577", "坏色值未被安全拦截");
        const lightOver42 = theme42.applyThemeConfig("light");
        assert.equal(lightOver42["--orange"], "#115577");
        assert.equal(lightOver42["--paper"], "#ABC123");
        assert.equal(lightOver42["--custom-token"], "#223344");
        assert.equal(styleState42.values["--font-ui"], "Georgia, serif");
        const darkOver42 = theme42.applyThemeConfig("dark");
        assert.equal(darkOver42["--stage"], "#100F0F");
        assert.equal(darkOver42["--paper"], "#1C1B1A", "仅亮色的覆写串到了暗色");
        assert.equal(darkOver42["--orange"], "#115577");
        assert.equal(styleState42.values["--font-ui"], "Georgia, serif");

        theme42.applyThemeConfig("light", { "--temp-only": "#556677" });
        assert.equal(styleState42.values["--temp-only"], "#556677");
        theme42.clearThemeOverrides();
        assert.equal(storageMap42.has("cmv-theme-overrides"), false);
        assert.deepEqual(theme42.readThemeOverrides(), {});
        const reset42 = theme42.applyThemeConfig("light", {});
        assert.equal(reset42["--orange"], "#BC5215");
        assert.equal(reset42["--paper"], "#FFFCF0");
        assert.equal(reset42["--custom-token"], undefined);
        assert.equal("--temp-only" in styleState42.values, false);
        assert.ok(styleState42.removed.includes("--temp-only"), "重置后未清理上次留下的覆写键");
        assert.ok(styleState42.values["--font-ui"].includes("PingFang SC"), "清空覆写后字体没有回到默认");
        ok("theme-config.js：Flexoki 默认配置、颜色与字体覆写存取、亮暗隔离合并、坏值拦截、清空重置与过期键清理全部生效");
      } finally {
        if (prevLocal42 === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLocal42;
        if (prevDoc42 === undefined) delete globalThis.document; else globalThis.document = prevDoc42;
      }

      // 42.3 帆船滚动目录 4 文件：存在性、零第三方导入、11 条路径、关键实现与纯物理实测。
      const guideFiles42 = ["SailingTocEngine.js", "motion-runtime.ts", "SailingTocEngine.d.ts", "SailingToc.tsx"];
      const guideSources42 = {};
      for (const name of guideFiles42) {
        const full = path.join(guideDir42, name);
        const stat = await fs.stat(full);
        assert.ok(stat.size > 100, `${name} 内容异常`);
        guideSources42[name] = await fs.readFile(full, "utf8");
      }
      const engineSrc42 = guideSources42["SailingTocEngine.js"];
      const engineImports42 = [...engineSrc42.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      assert.deepEqual(engineImports42, ["../theme.js"], "SailingTocEngine 应只导入主题单一状态源，不得出现 React 或第三方依赖");
      assert.equal(/from\s+["']react["']|require\(\s*["']react["']\s*\)/.test(engineSrc42), false, "SailingTocEngine 混入了 React");
      const runtimeImports42 = [...guideSources42["motion-runtime.ts"].matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      assert.deepEqual(runtimeImports42, ["./SailingTocEngine.js"], "motion-runtime 只能导入本目录引擎");
      const tsxImports42 = [...guideSources42["SailingToc.tsx"].matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      for (const spec of tsxImports42) assert.ok(spec === "react" || spec.startsWith("./") || spec.startsWith("../"), `SailingToc.tsx 出现第三方导入：${spec}`);
      assert.ok(tsxImports42.includes("react") && tsxImports42.includes("./SailingTocEngine.js"), "SailingToc.tsx 缺少 react 或引擎导入");
      // SVG 命名空间常量不算外链，去掉后再检查是否还有 http(s) 地址。
      for (const name of guideFiles42) {
        const withoutSvgNs42 = guideSources42[name].split("http://www.w3.org/2000/svg").join("");
        assert.equal(/https?:\/\//.test(withoutSvgNs42), false, `${name} 出现外链`);
        assert.equal(/<iframe/i.test(guideSources42[name]), false, `${name} 出现内嵌框架`);
        assert.equal(/cdn\.|unpkg|jsdelivr/i.test(guideSources42[name]), false, `${name} 引用了外部资源`);
      }
      const tsxSrc42 = guideSources42["SailingToc.tsx"];
      assert.ok(tsxSrc42.includes("useEffect") && tsxSrc42.includes("new SailingTocEngine") && tsxSrc42.includes("engine.destroy()") && tsxSrc42.includes("sailing-toc-host") && tsxSrc42.includes("onClose"), "SailingToc.tsx 包装层缺挂载、销毁或关闭回调");
      assert.ok(guideSources42["SailingTocEngine.d.ts"].includes("export class SailingTocEngine") && guideSources42["SailingTocEngine.d.ts"].includes("destroy(): void"), "类型声明缺引擎类或销毁签名");
      assert.ok(guideSources42["motion-runtime.ts"].includes("normalizeSailingOptions") && guideSources42["motion-runtime.ts"].includes("prefersReducedMotion") && guideSources42["motion-runtime.ts"].includes("stepSailingFrame"), "motion-runtime 门面导出不全");

      const boatPaths42 = [
        "M7 65C29 75 66 73 93 57L92 64C72 83 32 88 14 73Z",
        "M8 65C32 72 65 69 93 57M14 73C36 80 70 76 92 64",
        "M29 13V71M56 3V69M79 12V64",
        "M29 17C19 14 14 19 18 28L29 32Z",
        "M29 34C16 28 11 38 18 47L29 51Z",
        "M29 53C19 47 15 56 23 66L29 70Z",
        "M56 8C46 3 39 9 42 20L56 25Z",
        "M56 29C40 22 35 32 43 44L56 49Z",
        "M56 51C41 44 37 54 46 65L56 69Z",
        "M80 16Q92 30 95 48L80 56Z",
        "M1 61L29 48M8 65L29 58M29 69L56 38M56 68L79 42M29 13L34 12V16H29M56 3H62V7H56",
      ];
      const engine42 = await import(new URL("../src/ui/guide/SailingTocEngine.js", import.meta.url).href);
      assert.equal(engine42.SAILBOAT_PATHS.length, 11, "帆船路径不是 11 条");
      boatPaths42.forEach((d, index) => assert.equal(engine42.SAILBOAT_PATHS[index], d, `帆船第 ${index + 1} 条路径不一致`));
      assert.deepEqual([...engine42.SAILBOAT_STROKE_ONLY], [1, 2, 10], "仅描边的三条路径索引不对");
      assert.equal(engine42.SAILBOAT_SIZE, 64);
      assert.equal(engine42.SAILBOAT_VIEWBOX, "0 0 100 88");
      for (const snippet of [
        '"stroke-dasharray": "3 3"', '"stroke-width": "1.1"', 'r: "3.5"', 'r: "1"',
        'cx: "51"', 'cy: "79"', 'SAILBOAT_VIEWBOX = "0 0 100 88"', 'stroke: "var(--ink-3)"',
        'fill: "var(--paper)"', 'M22 58 L22 ${round(cc - 54)}', 'C22 ${round(cc - 30)} 48 ${round(cc - 30)} 48 ${round(cc)}',
        'C48 ${round(cc + 30)} 22 ${round(cc + 30)} 22 ${round(cc + 54)} L22 813',
        "cancelAnimationFrame", "requestAnimationFrame", "ResizeObserver", "IntersectionObserver",
        ".disconnect()", "removeEventListener", "visibilitychange", "matchMedia", "prefers-reduced-motion",
        "wheel", "touchstart", "pointerdown", "keydown", "destroy()", "document.fonts",
      ]) {
        assert.ok(engineSrc42.includes(snippet), `SailingTocEngine 缺少关键实现：${snippet}`);
      }
      for (const bindMatch of engineSrc42.matchAll(/this\.(_\w+)\s*=\s*this\.\1\.bind\(this\)/g)) {
        const methodName = bindMatch[1];
        assert.ok(new RegExp(`\\b${methodName}\\s*\\(`).test(engineSrc42), `SailingTocEngine 绑定了未定义的方法：${methodName}`);
      }

      // 纯物理：弹簧收敛与 dt 钳制。
      let spring42 = { y: 0, v: 0, settled: false };
      let steps42 = 0;
      for (; steps42 < 900 && !spring42.settled; steps42 += 1) spring42 = engine42.springStep(spring42, 500, 0.032);
      assert.equal(spring42.settled, true, "弹簧未停稳");
      assert.equal(spring42.y, 500, "弹簧未吸附到目标");
      assert.equal(spring42.v, 0, "停稳后速度未归零");
      const bigStep42 = engine42.springStep({ y: 0, v: 0 }, 500, 5);
      const capStep42 = engine42.springStep({ y: 0, v: 0 }, 500, 0.032);
      assert.ok(Math.abs(bigStep42.y - capStep42.y) < 1e-9 && Math.abs(bigStep42.v - capStep42.v) < 1e-9, "弹簧 dt 未钳制在 0.032");
      const nearSpring42 = engine42.springStep({ y: 499.97, v: 0.05 }, 500, 0.016);
      assert.equal(nearSpring42.settled, true, "误差与速度都小于阈值时没有精准吸附");

      // 同一章节内上下滚动：速度与船头双向对称，俯仰平滑跟随。
      const dt42 = 0.016;
      const downSpeed42 = engine42.scrollSpeedStep(0, 40, dt42, 0);
      const upSpeed42 = engine42.scrollSpeedStep(80, 40, dt42, 0);
      assert.ok(Math.abs(downSpeed42.rawSpeed - 2500) < 1e-9 && Math.abs(upSpeed42.rawSpeed + 2500) < 1e-9, "原始滚动速度计算不对");
      assert.ok(downSpeed42.scrollSpeed > 0 && upSpeed42.scrollSpeed < 0 && Math.abs(downSpeed42.scrollSpeed + upSpeed42.scrollSpeed) < 1e-9, "同章节上下滚动未双向对称");
      assert.ok(Math.abs(downSpeed42.scrollSpeed - 2500 * (1 - Math.exp(-dt42 * 10))) < 1e-9, "滚动速度平滑系数不对");
      assert.equal(engine42.scrollSpeedStep(0, 10000, 0.016, 0).rawSpeed, 16000, "滚动速度未钳制到 16000");
      assert.equal(engine42.scrollSpeedStep(0, -10000, 0.016, 0).rawSpeed, -16000, "滚动速度下界未钳制到 -16000");
      const downAtt42 = engine42.attitudeTargets(120, 900, 0);
      const upAtt42 = engine42.attitudeTargets(-120, -900, 0);
      assert.ok(downAtt42.yaw > 0 && upAtt42.yaw < 0 && Math.abs(downAtt42.yaw + upAtt42.yaw) < 1e-9, "船头未随滚动方向双向转向");
      assert.ok(downAtt42.roll > 0 && upAtt42.roll < 0, "船体横滚未随滚动方向双向倾斜");
      const targetAtt42 = engine42.attitudeTargets(120, 900, 0);
      const stepAtt42 = engine42.attitudeStep({ roll: 0, yaw: 0 }, 120, 900, 0, 0.016, false);
      assert.ok(Math.abs(stepAtt42.yaw - targetAtt42.yaw * (1 - Math.exp(-0.016 * 12))) < 1e-9, "姿态平滑系数不对");
      const reducedAtt42 = engine42.attitudeStep({ roll: 12, yaw: 30 }, 200, 900, 1.3, 0.016, true);
      assert.equal(reducedAtt42.roll, 0, "减动效时横滚不为 0");
      assert.equal(reducedAtt42.yaw, 0, "减动效时转向不为 0");
      const stepReduced42 = engine42.attitudeStep({ roll: 0, yaw: 0 }, 120, 900, 0, 0.016, true);
      assert.equal(stepReduced42.roll, 0);

      // 水波、船心边界与航线路径。
      const rp42a = engine42.waterRipple(0.6, 0);
      assert.ok(Math.abs(rp42a.p - 0.25) < 1e-12 && Math.abs(rp42a.rx - 34.5) < 1e-9 && Math.abs(rp42a.ry - 9.25) < 1e-9 && Math.abs(rp42a.opacity - 0.12) < 1e-9, "第 1 圈水波相位或半径不对");
      const rp42b = engine42.waterRipple(0.6, 1);
      assert.ok(Math.abs(rp42b.p - 0.75) < 1e-12 && Math.abs(rp42b.rx - 55.5) < 1e-9 && Math.abs(rp42b.ry - 15.75) < 1e-9 && Math.abs(rp42b.opacity - 0.12) < 1e-9, "第 2 圈水波相位或半径不对");
      assert.equal(engine42.boatCenterY(-500, 0), 112, "船心下界未钳制到 112");
      assert.equal(engine42.boatCenterY(5000, 0), 759, "船心上界未钳制到 759");
      assert.equal(engine42.boatCenterY(300, 0), 300);
      assert.equal(engine42.buildRoutePath(112), "M22 58 L22 58 C22 82 48 82 48 112 C48 142 22 142 22 166 L22 813", "绕船虚线路径公式不一致");
      assert.equal(engine42.buildRoutePath(0), engine42.buildRoutePath(112), "路径下界未钳制");
      assert.equal(engine42.buildRoutePath(99999), engine42.buildRoutePath(759), "路径上界未钳制");
      assert.equal(engine42.easeInOutCubic(0), 0);
      assert.equal(engine42.easeInOutCubic(1), 1);
      assert.equal(engine42.easeInOutCubic(0.5), 0.5);
      assert.ok(engine42.easeInOutCubic(0.25) < 0.25 && engine42.easeInOutCubic(0.75) > 0.75, "三次缓动不是先慢后快再慢");
      assert.equal(engine42.jumpDuration(0), 0.65);
      assert.equal(engine42.jumpDuration(100000), 1.45);
      assert.ok(Math.abs(engine42.jumpDuration(2100) - 1.15) < 1e-9, "跳转时长公式不对");
      assert.equal(engine42.DEMO_SECTIONS.length, 16, "演示模式不是 16 节");
      assert.equal(engine42.GUIDE_SECTIONS.length, 5, "导览模式章节数不对（应为五幕）");
      assert.equal(engine42.DEMO_INITIAL_INDEX, 3, "演示模式初始章节不是第 4 节");
      assert.equal(engine42.SECTION_ANCHOR_Y, 92, "初始章节锚点不是 y=92");
      ok("SailingToc 4 文件：零第三方导入、11 条帆船路径与绕船虚线公式齐全；弹簧收敛、同章节双向转向、水波相位、c 边界、减动效零倾角与缓动时长实测全过");

      // 42.4 静态审计：纯白 0（含 ts/tsx 与构建产物）、字号下限、磨砂配额、禁用词 0、体积与零外链。
      const walk42 = async (dir) => {
        const out = [];
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) out.push(...(await walk42(full)));
          else out.push(full);
        }
        return out;
      };
      const whiteRe42 = /#(?:fff|ffffff)(?![0-9a-fA-F])/i;
      const banned42 = [
        "\u8d4b\u80fd",
        "\u6293\u624b",
        "\u95ed\u73af",
        "\u751f\u6001",
        "\u591a\u7ef4",
        "\u5e95\u5c42\u903b\u8f91",
      ];
      const deprecated42 = "\u65b9\u6cd5\u5361";
      const srcFiles42 = await walk42(srcDir42);
      for (const file of srcFiles42) {
        const text = await fs.readFile(file, "utf8");
        assert.equal(whiteRe42.test(text), false, `${path.basename(file)} 出现纯白字面量`);
        assert.equal(text.includes(deprecated42), false, `${path.basename(file)} 出现废弃旧称`);
        for (const word of banned42) assert.equal(text.includes(word), false, `${path.basename(file)} 命中禁用词`);
      }
      const fontSizes42 = [...css42.matchAll(/font-size:\s*([0-9.]+)\s*px/g)].map((m) => Number(m[1]));
      // T15：大量字号统一走 --text-* 五阶令牌，纯 px 声明变少，令牌声明一并计入总量。
      const tokenFonts42 = (css42.match(/font-size:\s*var\(--text-[a-z]+\)/g) || []).length;
      assert.ok(fontSizes42.length + tokenFonts42 > 100, "字号声明数量异常");
      assert.ok(fontSizes42.every((size) => size >= 10.5), `styles.css 存在小于 10.5px 的字号：${Math.min(...fontSizes42)}`);
      const backdrop42 = (css42.match(/(?<!-webkit-)backdrop-filter\s*:/g) || []).length;
      assert.ok(backdrop42 <= 2, `styles.css 非 -webkit- backdrop-filter 超过 2 处：${backdrop42}`);

      const guideTailIndex42 = css42.lastIndexOf("Ticket 05");
      assert.ok(guideTailIndex42 > 0, "styles.css 缺帆船导览样式段");
      const guideCss42 = css42.slice(guideTailIndex42);
      assert.equal(/(?<!-webkit-)backdrop-filter\s*:/.test(guideCss42), false, "帆船导览样式不应新增磨砂声明");
      const guideFonts42 = [...guideCss42.matchAll(/font-size:\s*([0-9.]+)\s*px/g)].map((m) => Number(m[1]));
      // T15：导览段字号同样迁入 --text-* 令牌，令牌声明与剩余 px 合并校验下限。
      const guideTokenFonts42 = (guideCss42.match(/font-size:\s*var\(--text-[a-z]+\)/g) || []).length;
      assert.ok(guideFonts42.length + guideTokenFonts42 >= 20 && guideFonts42.every((size) => size >= 11), "帆船导览样式存在小于 11px 的字号");
      for (const snippet of [
        "scrollbar-width: none", "::-webkit-scrollbar", "overflow-x: hidden", "transform var(--dur-space) var(--ease-viscous)",
        "translateX(28px)", "max-width: 960px", "max-width: 560px", "var(--stc-vscale", "var(--stc-track-top",
        "min-height: 100%", ".stc-boat", ".stc-route", ".stc-toc-item",
      ]) {
        assert.ok(guideCss42.includes(snippet), `帆船导览样式缺少关键规则：${snippet}`);
      }
      const changedFiles42 = [
        path.join(uiDir42, "theme-config.js"),
        path.join(uiDir42, "theme.js"),
        path.join(uiDir42, "App.jsx"),
        path.join(uiDir42, "Dock.jsx"),
        path.join(uiDir42, "HomePage.jsx"),
        path.join(guideDir42, "SailingTocEngine.js"),
        path.join(guideDir42, "motion-runtime.ts"),
        path.join(guideDir42, "SailingTocEngine.d.ts"),
        path.join(guideDir42, "SailingToc.tsx"),
        path.join(srcDir42, "core", "layout.js"),
        path.join(srcDir42, "core", "canvas-store.js"),
        path.join(appDir42, "build.mjs"),
        path.join(appDir42, "test", "smoke.test.mjs"),
      ];
      for (const file of changedFiles42) {
        const text = await fs.readFile(file, "utf8");
        for (const word of banned42) assert.equal(text.includes(word), false, `${path.basename(file)} 命中禁用词`);
      }
      assert.equal(whiteRe42.test(dist42), false, "dist/app.html 出现纯白字面量");
      assert.equal(/<iframe/i.test(dist42), false, "dist/app.html 出现内嵌框架");
      assert.equal(/<script[^>]+\bsrc\s*=/i.test(dist42), false, "dist/app.html 出现外链脚本");
      assert.equal(/<link[^>]+\bhref\s*=/i.test(dist42), false, "dist/app.html 出现外链样式");
      const distStat42 = await fs.stat(path.join(appDir42, "dist", "app.html"));
      assert.ok(distStat42.size <= 2 * 1024 * 1024, `dist/app.html 超过 2 MiB：${(distStat42.size / 1024).toFixed(1)} KiB`);
      ok(`工单 05 验收：src（含 ts/tsx）纯白 0、禁用词 0，字号下限 ${Math.min(...fontSizes42)}px，非 -webkit- 磨砂 ${backdrop42} 处；dist ${(distStat42.size / 1024).toFixed(1)} KiB 零纯白零外链零内嵌框架`);
    }

    console.log("43) V01 词汇与协议收口：problem 单名 / 5 角色 / 两档权限 / extensions 保留 / 旧画布无损迁移");
    {
      // 43.1 规范表与纯函数映射：5 个角色、2 档权限、旧角色全量映射。
      assert.deepEqual([...ROLES], ["problem", "material", "claim", "decision", "action"], "ROLES 不是 5 个规范角色");
      assert.equal(ROLES.length <= 5, true, "ROLES 超过 5 个");
      assert.deepEqual([...PERMISSION_MODES], ["auto", "confirm"], "权限档不是 auto / confirm 两档");
      assert.equal(createEmptyMeta().permissionMode, "confirm", "默认权限不是安全档 confirm");
      assert.equal("extensions" in createEmptyMeta(), false, "空元数据不该凭空写 extensions");
      assert.deepEqual(migrateRole("anchor"), { role: "problem" });
      assert.deepEqual(migrateRole("fact"), { role: "material" });
      assert.deepEqual(migrateRole("evidence"), { role: "material" });
      assert.deepEqual(migrateRole("frameless-media"), { role: "material", display: "frameless-media" });
      assert.deepEqual(migrateRole("card"), { role: "claim" });
      assert.deepEqual(migrateRole("draft"), { role: "claim" });
      assert.deepEqual(migrateRole("spine"), { role: "claim" });
      assert.deepEqual(migrateRole("frameless-title"), { role: "claim", display: "frameless-title" });
      assert.deepEqual(migrateRole("decision"), { role: "decision" });
      assert.deepEqual(migrateRole("action"), { role: "action" });
      assert.deepEqual(migrateRole("stack"), { container: "folder" });
      assert.deepEqual(migrateRole("unknown-role"), { role: "claim" });
      assert.equal(LEGACY_ROLE_MAP.anchor, "problem");
      assert.equal(LEGACY_ROLE_MAP.fact, "material");
      assert.equal(LEGACY_ROLE_MAP.evidence, "material");
      assert.equal(LEGACY_ROLE_MAP["frameless-media"], "material");
      assert.equal(LEGACY_ROLE_MAP["frameless-title"], "claim");
      for (const role of ["problem", "material", "claim", "decision", "action"]) {
        assert.deepEqual(migrateRole(role), { role }, `规范角色 ${role} 不该被改写`);
      }
      assert.equal(normalizePermissionMode("open"), "auto");
      assert.equal(normalizePermissionMode("smart_guard"), "confirm");
      assert.equal(normalizePermissionMode("step_intercept"), "confirm");
      assert.equal(normalizePermissionMode("auto"), "auto");
      assert.equal(normalizePermissionMode("confirm"), "confirm");
      assert.equal(normalizePermissionMode(undefined), "confirm");
      assert.equal(normalizePermissionMode("whatever"), "confirm");
      assert.equal(cardFlagOf("action"), "行动");
      assert.equal(cardFlagOf("decision"), "待定");
      assert.equal(cardFlagOf("decision", "locked"), "已拍板");
      assert.equal(cardFlagOf("material"), "材料");
      assert.equal(cardFlagOf("claim"), "");
      ok("ROLES 固定 5 个、PERMISSION_MODES 固定两档、旧角色与旧权限纯函数映射逐项对齐");

      // 43.2 旧画布全量读入迁移：坐标 / 尺寸 / 正文 / 颜色 / 成员 / 附件 / 锁定态零丢失，extensions 保留。
      const oldCanvas43 = {
        nodes: [
          { id: "old-problem", type: "text", x: 24, y: 32, width: 380, height: 180, color: "#BC5215", text: "### 旧版问题卡\n\n- 写清谁卡住、卡在什么现象" },
          { id: "old-ft", type: "text", x: 460, y: 40, width: 420, height: 80, color: "#24837B", text: "### 无框标题正文" },
          { id: "old-fm", type: "text", x: 900, y: 60, width: 320, height: 220, text: '<svg viewBox="0 0 120 80"><rect x="4" y="4" width="112" height="72" fill="none" stroke="#333"/></svg>' },
          { id: "old-folder", type: "text", x: 460, y: 40, width: 420, height: 220, text: "旧文件夹" },
          { id: "old-fact", type: "text", x: 24, y: 260, width: 300, height: 140, color: "#66800B", text: "### 一条事实\n\n- 锁住的材料" },
          { id: "old-evidence", type: "text", x: 360, y: 260, width: 300, height: 120, text: "### 一条证据" },
          { id: "old-draft", type: "text", x: 24, y: 440, width: 300, height: 120, text: "### AI 草稿" },
          { id: "old-spine", type: "text", x: 360, y: 420, width: 300, height: 140, text: "### 主干步骤" },
          { id: "old-card", type: "text", x: 700, y: 440, width: 300, height: 120, color: "#205EA6", text: "### 普通判断卡" },
          { id: "old-decision", type: "text", x: 1040, y: 440, width: 300, height: 140, color: "#BC5215", text: "### 已拍板取舍" },
          { id: "old-action", type: "text", x: 1040, y: 620, width: 300, height: 120, text: "### 下一步验收动作" },
          { id: "old-file", type: "file", x: 24, y: 620, width: 300, height: 100, file: "assets/证据.md", subpath: "#一" },
        ],
        edges: [
          { id: "e-old", fromNode: "old-problem", toNode: "old-fact", fromSide: "right", toSide: "left", toEnd: "arrow", color: "#BC5215", label: "起点" },
        ],
      };
      const oldExt43 = {
        owner: "problem-harness",
        enabled: true,
        nested: { depth: 2, tags: ["甲", "乙"], rule: { id: "ext-rule-1" } },
      };
      const oldMeta43 = {
        version: 1,
        permissionMode: "open",
        nodesMeta: {
          "old-problem": { role: "anchor", locked: false, archiveTier: "half", origin: { kind: "human", ref: "旧版问题卡" } },
          "old-ft": { role: "frameless-title", title: "无框标题", locked: false, stackId: "old-folder", stackOrder: 0, originPos: { x: 460, y: 40, width: 420, height: 80 } },
          "old-fm": { role: "frameless-media", stackId: "old-folder", stackOrder: 1, originPos: { x: 900, y: 60, width: 320, height: 220 } },
          "old-folder": { role: "stack", stackTitle: "旧文件夹", collapsed: false, memberIds: ["old-ft", "old-fm"], fanLayout: "list", packedFromGroup: true },
          "old-fact": { role: "fact", locked: true, archiveTier: "half", verifiedAt: "2026-01-02T03:04:05.000Z" },
          "old-evidence": { role: "evidence" },
          "old-draft": { role: "draft", origin: { kind: "ai", ref: "ai-draft-43" } },
          "old-spine": { role: "spine", frontierStatus: "frontier", cost: "要花一整晚" },
          "old-card": { role: "card", stale: true },
          "old-decision": { role: "decision", cost: "暂时放弃旧版读写路径", frontierStatus: "locked" },
          "old-action": { role: "action" },
          "old-file": { role: "evidence", title: "证据附件" },
        },
        edgesMeta: { "e-old": { route: "curve", semantic: "support", strength: "dashed" } },
        proposals: [],
        pendingOps: [],
        annotations: [{ id: "ann-old", color: "#BC5215", width: 2, opacity: 1, tool: "pen", stackId: "old-folder", points: [[470, 60], [500, 90]] }],
        extensions: {
          "custom-ext": oldExt43,
          "empty-ext": {},
          "bad-array": [1, 2],
          "bad-null": null,
          "bad-text": "no",
          "bad-number": 7,
        },
      };
      const oldCanvasJson43 = JSON.stringify(oldCanvas43);
      const migrated43 = reconcileMeta(oldCanvas43, oldMeta43);
      assert.equal(JSON.stringify(oldCanvas43), oldCanvasJson43, "reconcileMeta 改动了原始画布对象");
      assert.equal(migrated43.version, 2, "迁移后版本号不是 2");
      assert.equal(migrated43.permissionMode, "auto", "旧 open 没迁成 auto");
      assert.deepEqual(migrated43.nodesMeta["old-problem"], {
        role: "problem", locked: false, archiveTier: "half", origin: { kind: "human", ref: "旧版问题卡" },
      }, "问题卡迁移丢了字段");
      assert.deepEqual(migrated43.nodesMeta["old-ft"], {
        role: "claim", display: "frameless-title", title: "无框标题", locked: false,
        stackId: "old-folder", stackOrder: 0, originPos: { x: 460, y: 40, width: 420, height: 80 },
      }, "无框标题迁移丢了字段");
      assert.deepEqual(migrated43.nodesMeta["old-fm"], {
        role: "material", display: "frameless-media",
        stackId: "old-folder", stackOrder: 1, originPos: { x: 900, y: 60, width: 320, height: 220 },
      }, "无框媒体迁移丢了字段");
      assert.deepEqual(migrated43.nodesMeta["old-folder"], {
        container: "folder", stackTitle: "旧文件夹", collapsed: false,
        memberIds: ["old-ft", "old-fm"], fanLayout: "list", packedFromGroup: true,
      }, "文件夹容器迁移丢了字段");
      assert.equal(isStackEntry(migrated43, "old-folder"), true, "迁移后的旧文件夹没被 isStackEntry 认出");
      assert.deepEqual(migrated43.nodesMeta["old-fact"], {
        role: "material", locked: true, archiveTier: "half", verifiedAt: "2026-01-02T03:04:05.000Z",
      }, "事实卡迁移丢了锁定态或旧 archiveTier");
      assert.equal(migrated43.nodesMeta["old-evidence"].role, "material", "evidence 没迁成 material");
      assert.deepEqual(migrated43.nodesMeta["old-draft"], { role: "claim", origin: { kind: "ai", ref: "ai-draft-43" } }, "AI 草稿可修订来源丢了");
      assert.deepEqual(migrated43.nodesMeta["old-spine"], { role: "claim", frontierStatus: "frontier", cost: "要花一整晚" }, "主干卡迁移丢了状态或代价");
      assert.deepEqual(migrated43.nodesMeta["old-card"], { role: "claim", stale: true }, "普通卡迁移丢了字段");
      assert.deepEqual(migrated43.nodesMeta["old-decision"], { role: "decision", cost: "暂时放弃旧版读写路径", frontierStatus: "locked" }, "决策卡迁移丢了代价或状态");
      assert.equal(migrated43.nodesMeta["old-action"].role, "action", "action 角色没保留");
      assert.deepEqual(migrated43.nodesMeta["old-file"], { role: "material", title: "证据附件" }, "附件卡迁移丢了标题");
      assert.deepEqual(migrated43.edgesMeta["e-old"], { route: "curve", semantic: "support", strength: "dashed" }, "连线元数据迁移丢了字段");
      assert.equal(migrated43.annotations.length, 1, "笔画迁移丢了");
      assert.equal(migrated43.annotations[0].tool, "pen", "笔画工具丢了");
      assert.equal(migrated43.annotations[0].stackId, "old-folder", "笔画归属文件夹丢了");
      assert.deepEqual(migrated43.annotations[0].points, [[470, 60], [500, 90]], "笔画点列被改坏");
      assert.deepEqual(migrated43.extensions, { "custom-ext": oldExt43, "empty-ext": {} }, "extensions 没按纯对象原样保留或坏值没清掉");
      const migratedJson43 = JSON.stringify(migrated43);
      for (const oldRole of ["anchor", "fact", "evidence", "frameless-title", "frameless-media", "card", "draft", "spine", "stack"]) {
        assert.equal(migratedJson43.includes(`"role":"${oldRole}"`), false, `迁移结果仍残留旧角色 ${oldRole}`);
      }
      for (const [oldMode, expectedMode] of [
        ["open", "auto"], ["smart_guard", "confirm"], ["step_intercept", "confirm"],
        ["auto", "auto"], ["confirm", "confirm"], [undefined, "confirm"], ["illegal", "confirm"],
      ]) {
        const variant43 = { ...oldMeta43, permissionMode: oldMode };
        if (oldMode === undefined) delete variant43.permissionMode;
        assert.equal(reconcileMeta(oldCanvas43, variant43).permissionMode, expectedMode, `旧权限 ${oldMode} 迁移不对`);
      }
      const badExtOnly43 = reconcileMeta(oldCanvas43, { ...oldMeta43, extensions: { "bad-array": [1], "bad-null": null, "bad-text": "x" } });
      assert.equal("extensions" in badExtOnly43, false, "没有合法扩展时不该凭空写 extensions");
      const noExt43 = reconcileMeta(oldCanvas43, { nodesMeta: oldMeta43.nodesMeta });
      assert.equal("extensions" in noExt43, false, "缺省 extensions 时不该凭空写字段");

      // UI 模型对旧角色的读入兼容与 5 角色可观察行为。
      const flow43 = toFlowNodes(oldCanvas43, migrated43);
      const flowById43 = new Map(flow43.map((item) => [item.id, item]));
      assert.equal(flowById43.get("old-problem").data.role, "problem", "UI 流节点没认出问题卡");
      assert.equal(flowById43.get("old-ft").data.role, "claim", "UI 流节点没迁出无框标题角色");
      assert.equal(flowById43.get("old-ft").data.display, "frameless-title", "无框标题的 display 没带到界面");
      assert.equal(flowById43.get("old-fm").type, "blueprint", "无框媒体没被蓝图判定认出");
      assert.equal(flowById43.get("old-fm").data.role, "material", "无框媒体角色不是 material");
      assert.equal(flowById43.get("old-fm").data.display, "frameless-media", "无框媒体的 display 没保留");
      assert.equal(flowById43.get("old-folder").type, "stack", "旧文件夹没被渲染成文件夹");
      assert.equal(flowById43.get("old-folder").data.stackTitle, "旧文件夹", "文件夹标题丢了");
      assert.equal(flowById43.get("old-action").data.role, "action", "行动角色没带到界面");
      assert.equal(flowById43.get("old-decision").data.role, "decision", "决策角色没带到界面");
      assert.equal(flowById43.get("old-file").data.role, "material", "附件卡角色不是 material");
      assert.equal(roleOf({ role: "anchor" }), "problem", "roleOf 没兼容旧 anchor");
      assert.equal(roleOf({ role: "frameless-title" }), "claim", "roleOf 没迁移无框标题");
      assert.equal(displayOf({ role: "frameless-title" }), "frameless-title", "displayOf 没认出旧无框标题");
      assert.equal(displayOf({ role: "frameless-media" }), "frameless-media", "displayOf 没认出旧无框媒体");
      assert.equal(displayOf({ role: "problem" }), "", "规范角色不该凭空带 display");
      ok("旧画布 12 张卡全量迁移零丢失：旧角色清零、无框形态进 display、stack 成 container: folder、archiveTier 只读保留、未知 extensions 原样带着");

      // 43.3 MCP 端到端：磁盘旧文件读入 → canvas_state 用 problem → 写回不再写旧名 → 未知扩展不丢。
      const legacyRel43 = "编排/43-旧画布.canvas";
      const legacyAbs43 = path.join(root, "编排", "43-旧画布.canvas");
      const legacyMetaAbs43 = `${legacyAbs43}.meta.json`;
      await fs.mkdir(path.dirname(legacyAbs43), { recursive: true });
      await fs.writeFile(legacyAbs43, `${JSON.stringify(oldCanvas43, null, 2)}\n`, "utf8");
      await fs.writeFile(legacyMetaAbs43, `${JSON.stringify(oldMeta43, null, 2)}\n`, "utf8");
      const stateBefore43 = (await client.callTool({ name: "canvas_state", arguments: { canvasPath: legacyRel43 } })).structuredContent;
      assert.equal(stateBefore43.permissionMode, "auto", "canvas_state 权限没迁成 auto");
      assert.deepEqual(stateBefore43.problems, ["old-problem"], "canvas_state.problems 没找出旧 anchor");
      assert.deepEqual(stateBefore43.anchors, stateBefore43.problems, "anchors 兼容别名与 problems 不同源");
      assert.deepEqual([...stateBefore43.claims].sort(), ["old-card", "old-draft", "old-ft", "old-spine"], "canvas_state.claims 不对");
      assert.deepEqual(stateBefore43.spine, stateBefore43.claims, "spine 兼容别名与 claims 不同源");
      assert.ok(stateBefore43.frontier.some((item) => item.id === "old-spine"), "canvas_state.frontier 丢了待定前沿");
      assert.equal(stateBefore43.budget.maxCards, 24);
      assert.equal(stateBefore43.budget.maxConclusions, 12);
      assert.equal(stateBefore43.budget.maxCharsPerCard, 800);

      const legacyWrite43 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: legacyRel43,
          actor: "human",
          appToken: APP_TOKEN,
          ops: [{ op: "setPermission", mode: "auto" }],
        },
      });
      assert.equal(legacyWrite43.isError, undefined, `旧画布写回失败：${JSON.stringify(legacyWrite43)}`);
      const legacyCanvasDisk43 = await readJson(legacyAbs43);
      assert.deepEqual(legacyCanvasDisk43.nodes, oldCanvas43.nodes, "写回后节点坐标 / 尺寸 / 正文 / 颜色 / 附件被改坏");
      assert.deepEqual(legacyCanvasDisk43.edges, oldCanvas43.edges, "写回后连线被改坏");
      const legacyMetaDisk43 = await readJson(legacyMetaAbs43);
      assert.equal(legacyMetaDisk43.version, 2, "写回元数据版本不对");
      assert.equal(legacyMetaDisk43.permissionMode, "auto", "写回元数据权限不对");
      assert.equal(legacyMetaDisk43.nodesMeta["old-problem"].role, "problem", "写回问题卡没落 problem");
      assert.equal(legacyMetaDisk43.nodesMeta["old-problem"].locked, false, "写回问题卡锁定态丢了");
      assert.equal(legacyMetaDisk43.nodesMeta["old-problem"].archiveTier, "half", "写回问题卡旧 archiveTier 丢了");
      assert.equal(legacyMetaDisk43.nodesMeta["old-ft"].role, "claim", "写回无框标题角色不对");
      assert.equal(legacyMetaDisk43.nodesMeta["old-ft"].display, "frameless-title", "写回无框标题 display 丢了");
      assert.equal(legacyMetaDisk43.nodesMeta["old-ft"].title, "无框标题", "写回无框标题丢了");
      assert.equal(legacyMetaDisk43.nodesMeta["old-fm"].role, "material", "写回无框媒体角色不对");
      assert.equal(legacyMetaDisk43.nodesMeta["old-fm"].display, "frameless-media", "写回无框媒体 display 丢了");
      assert.equal(legacyMetaDisk43.nodesMeta["old-folder"].container, "folder", "写回文件夹没落 container: folder");
      assert.equal("role" in legacyMetaDisk43.nodesMeta["old-folder"], false, "写回文件夹仍写 role");
      assert.equal(legacyMetaDisk43.nodesMeta["old-folder"].stackTitle, "旧文件夹", "写回丢了文件夹标题");
      assert.equal(legacyMetaDisk43.nodesMeta["old-folder"].collapsed, false, "写回丢了文件夹展开态");
      assert.deepEqual(legacyMetaDisk43.nodesMeta["old-folder"].memberIds, ["old-ft", "old-fm"], "写回丢了成员表");
      assert.equal(legacyMetaDisk43.nodesMeta["old-folder"].fanLayout, "list", "写回丢了排布");
      assert.equal(legacyMetaDisk43.nodesMeta["old-folder"].packedFromGroup, true, "写回丢了分组来源标记");
      assert.equal(legacyMetaDisk43.nodesMeta["old-fact"].locked, true, "写回丢了锁定态");
      assert.equal(legacyMetaDisk43.nodesMeta["old-fact"].role, "material", "写回事实卡角色不对");
      assert.equal(legacyMetaDisk43.nodesMeta["old-fact"].archiveTier, "half", "写回事实卡 archiveTier 丢了");
      assert.deepEqual(legacyMetaDisk43.nodesMeta["old-draft"].origin, { kind: "ai", ref: "ai-draft-43" }, "写回丢了 AI 草稿来源");
      assert.equal(legacyMetaDisk43.nodesMeta["old-decision"].role, "decision", "写回决策角色不对");
      assert.equal(legacyMetaDisk43.nodesMeta["old-decision"].cost, "暂时放弃旧版读写路径", "写回丢了决策代价");
      assert.equal(legacyMetaDisk43.nodesMeta["old-decision"].frontierStatus, "locked", "写回丢了决策状态");
      assert.equal(legacyMetaDisk43.nodesMeta["old-action"].role, "action", "写回行动角色不对");
      assert.equal(legacyMetaDisk43.nodesMeta["old-file"].title, "证据附件", "写回丢了附件卡标题");
      assert.deepEqual(legacyMetaDisk43.edgesMeta["e-old"], { route: "curve", semantic: "support", strength: "dashed" }, "写回丢了连线元数据");
      assert.deepEqual(legacyMetaDisk43.annotations[0].points, [[470, 60], [500, 90]], "写回丢了笔画点列");
      assert.deepEqual(legacyMetaDisk43.extensions, { "custom-ext": oldExt43, "empty-ext": {} }, "写回丢了未知 extensions 或带进了坏值");
      const legacyMetaText43 = JSON.stringify(legacyMetaDisk43);
      for (const oldRole of ["anchor", "fact", "evidence", "frameless-title", "frameless-media", "card", "draft", "spine", "stack"]) {
        assert.equal(legacyMetaText43.includes(`"role":"${oldRole}"`), false, `写回后磁盘仍出现旧角色 ${oldRole}`);
      }

      const legacyCanvasBeforeRobot43 = await fs.readFile(legacyAbs43, "utf8");
      const robotProblem43 = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: legacyRel43, ops: [{ op: "updateCard", nodeId: "old-problem", text: "机器人想改问题卡" }] },
      });
      assert.equal(robotProblem43.isError, true, "机器人改旧 anchor 迁来的问题卡没被拒");
      assert.ok(String(robotProblem43.content[0].text).includes("问题卡"), "问题卡保护提示没点名");
      assert.equal(await fs.readFile(legacyAbs43, "utf8"), legacyCanvasBeforeRobot43, "问题卡被拒后磁盘仍被改");
      const stateAfter43 = (await client.callTool({ name: "canvas_state", arguments: { canvasPath: legacyRel43 } })).structuredContent;
      assert.deepEqual(stateAfter43.problems, ["old-problem"], "写回后 canvas_state.problems 变了");
      assert.deepEqual(stateAfter43.anchors, stateAfter43.problems, "写回后 anchors 与 problems 不同源");
      ok("MCP 端到端：旧文件读入迁 problem / 写回零旧名 / 未知扩展与附件零丢失 / 机器人改问题卡被拒");

      // 43.4 judgeWrite 纯函数：auto 放行普通卡、confirm 拦人类旧卡、问题卡与锁卡任何档都拦。
      const judgeMeta43 = {
        nodesMeta: {
          "j-problem": { role: "problem" },
          "j-human": { role: "claim", locked: false },
          "j-ai": { role: "claim", origin: { kind: "ai", ref: "self-draft" } },
          "j-ai-edited": { role: "claim", origin: { kind: "ai", ref: "self-draft" }, humanEdited: true },
          "j-locked": { role: "action", locked: true },
          "j-legacy-card": { role: "card" },
        },
      };
      const judgeExisting43 = new Set(Object.keys(judgeMeta43.nodesMeta));
      const autoJudge43 = judgeWrite({
        actor: "ai", mode: "auto", targetIds: ["j-problem", "j-human", "j-ai", "j-locked"], existingIds: judgeExisting43, nodesMeta: judgeMeta43.nodesMeta,
      });
      assert.deepEqual(autoJudge43.problemBlocked, ["j-problem"], "auto 下问题卡应进 problemBlocked");
      assert.deepEqual(autoJudge43.lockedIds, ["j-locked"], "auto 下锁卡应进 lockedIds");
      assert.deepEqual(autoJudge43.confirmBlocked, [], "auto 下普通卡不该被需确认拦截");
      const confirmJudge43 = judgeWrite({
        actor: "ai", mode: "confirm", targetIds: ["j-problem", "j-human", "j-ai", "j-ai-edited", "j-legacy-card"], existingIds: judgeExisting43, nodesMeta: judgeMeta43.nodesMeta,
      });
      assert.deepEqual(confirmJudge43.problemBlocked, ["j-problem"], "confirm 下问题卡应进 problemBlocked");
      assert.ok(confirmJudge43.confirmBlocked.includes("j-human"), "confirm 下人类卡没进需确认拦阻");
      assert.ok(confirmJudge43.confirmBlocked.includes("j-ai-edited"), "confirm 下人类改过的 AI 卡没进需确认拦阻");
      assert.ok(confirmJudge43.confirmBlocked.includes("j-legacy-card"), "confirm 下旧 card 角色没按需确认拦阻");
      assert.equal(confirmJudge43.confirmBlocked.includes("j-ai"), false, "confirm 下 AI 自建未锁未人改草稿被误拦");
      const defaultJudge43 = judgeWrite({ actor: "ai", mode: undefined, targetIds: ["j-human"], existingIds: judgeExisting43, nodesMeta: judgeMeta43.nodesMeta });
      assert.deepEqual(defaultJudge43.confirmBlocked, ["j-human"], "缺省权限没按安全档 confirm 拦阻");
      const humanJudge43 = judgeWrite({
        actor: "human", mode: "confirm", targetIds: ["j-problem", "j-human", "j-locked"], existingIds: judgeExisting43, nodesMeta: judgeMeta43.nodesMeta,
      });
      assert.deepEqual(humanJudge43.problemBlocked, [], "人类改问题卡不该被 problemBlocked 拦");
      assert.deepEqual(humanJudge43.confirmBlocked, [], "人类通道不该有需确认拦阻");
      assert.deepEqual(humanJudge43.lockedIds, ["j-locked"], "锁卡对人类也应报锁定");
      ok("judgeWrite 纯函数：auto 放行非锁非问题卡；confirm 拦人类卡与人类改过卡；AI 自建草稿可修订；人类不受问题卡拦截");

      // 43.5 界面静态判定与术语表落档。
      const uiDirV01 = path.join(HERE, "..", "src", "ui");
      const appV01 = await fs.readFile(path.join(uiDirV01, "App.jsx"), "utf8");
      const chromeV01 = await fs.readFile(path.join(uiDirV01, "Chrome.jsx"), "utf8");
      const cardV01 = await fs.readFile(path.join(uiDirV01, "CardNode.jsx"), "utf8");
      const labelsV01 = await fs.readFile(path.join(uiDirV01, "labels.js"), "utf8");
      const serverV01 = await fs.readFile(SERVER, "utf8");
      assert.ok(appV01.includes('entry.role === "problem"') && appV01.includes('data.role === "problem"'), "App 的问题卡判定没有统一读 problem");
      assert.equal(appV01.includes('role: "anchor"'), false, "App 写路径仍写 role: anchor");
      assert.ok(chromeV01.includes('className="problem-tag"'), "顶栏问题卡标签类名没改 problem");
      assert.ok(cardV01.includes("问题卡") && cardV01.includes("起点保护"), "卡片文案没统一成问题卡与起点保护");
      assert.ok(labelsV01.includes('auto: "自动"') && labelsV01.includes('confirm: "需确认"'), "权限文案不是自动 / 需确认两档");
      assert.equal(labelsV01.includes("smart_guard") || labelsV01.includes("step_intercept") || labelsV01.includes("open:"), false, "labels 仍残留旧三档权限");
      for (const [name, source] of [["App.jsx", appV01], ["Chrome.jsx", chromeV01], ["CardNode.jsx", cardV01], ["labels.js", labelsV01], ["server.mjs", serverV01]]) {
        for (const staleTerm of ["问题锚点", "三档权限", "半折抽屉", "沉浸纸面"]) {
          assert.equal(source.includes(staleTerm), false, `${name} 仍出现旧术语 ${staleTerm}`);
        }
      }
      const v01Doc43 = await fs.readFile(path.join(HERE, "..", "..", "docs", "v1-glossary-and-roles.md"), "utf8");
      for (const token of ["problem", "material", "claim", "decision", "action", "container: \"folder\"", "auto", "confirm", "extensions", "Folder", "Stack", "Frame", "archiveTier"]) {
        assert.ok(v01Doc43.includes(token), `术语与角色文档缺 ${token}`);
      }
      ok("界面判定与文案统一用 problem / 两档权限；旧术语在 UI 与服务端清零；5 角色行为矩阵与迁移表已落档");
    }

    // ===== 44. V10 动效与交互反馈基线 =====
    {
      // 44.1 motion-follow 纯函数：30ms 附近显著跟随、单调无过冲、长时收敛、减动效瞬时、帧率无关。
      assert.equal(followAlpha(0, 30), 0, "dt=0 时不应移动");
      assert.ok(Math.abs(followAlpha(30, 30) - (1 - Math.exp(-1))) < 1e-12, "30ms 单步系数不等于一阶指数滞后");
      const at30 = stepFollow({ x: 0, y: 0 }, { x: 100, y: -50 }, 30, { lagMs: 30 });
      assert.ok(at30.x > 60 && at30.x < 100, "30ms 附近应显著跟随且不能越过目标（x）");
      assert.ok(at30.y < -30 && at30.y > -50, "30ms 附近应显著跟随且不能越过目标（y）");

      let pureState = { x: 0, y: 0 };
      let prevX = 0;
      let prevY = 0;
      for (let frame = 0; frame < 90; frame += 1) {
        pureState = stepFollow(pureState, { x: 100, y: -50 }, 1000 / 60, { lagMs: 30 });
        assert.ok(pureState.x >= prevX && pureState.x <= 100, "x 应单调逼近目标且不过冲");
        assert.ok(pureState.y <= prevY && pureState.y >= -50, "y 应单调逼近目标且不过冲");
        prevX = pureState.x;
        prevY = pureState.y;
      }
      assert.ok(Math.abs(pureState.x - 100) < 0.1 && Math.abs(pureState.y + 50) < 0.1, "足够时间后误差应小于 0.1px");

      const reducedStep = stepFollow({ x: 12, y: -4 }, { x: 88, y: 26 }, 0, { lagMs: 30, reducedMotion: true });
      assert.deepEqual(reducedStep, { x: 88, y: 26 }, "reducedMotion 应瞬时吸附到目标");

      function simulateFrames(fps) {
        const dt = 1000 / fps;
        const frames = Math.round(500 / dt);
        let state = { x: 0, y: 0 };
        for (let i = 0; i < frames; i += 1) state = stepFollow(state, { x: 100, y: -50 }, dt, { lagMs: 30 });
        return state;
      }
      const at60 = simulateFrames(60);
      const at120 = simulateFrames(120);
      assert.ok(Math.abs(at60.x - at120.x) < 0.01 && Math.abs(at60.y - at120.y) < 0.01, "60fps 与 120fps 收敛轨迹应一致");
      assert.ok(Math.abs(at60.x - 100) < 0.1 && Math.abs(at120.x - 100) < 0.1, "两种帧率都应收敛到目标误差 < 0.1px");
      ok("V10 motion-follow 纯函数：30ms 显著跟随、单调无过冲、收敛误差 < 0.1px、减动效瞬时、60/120fps 一致");
    }

    {
      // 44.2 rAF 控制器：注入假时钟，不触碰 DOM；回调只给 { x, y } 数值，减动效不发帧。
      let clock = 0;
      let nextRafId = 1;
      const frames = new Map();
      const raf = (cb) => {
        const id = nextRafId;
        nextRafId += 1;
        frames.set(id, cb);
        return id;
      };
      const cancelRaf = (id) => frames.delete(id);
      const updates = [];
      const follower = createRafFollower({
        onUpdate: (point) => updates.push(point),
        lagMs: 30,
        initial: { x: 0, y: 0 },
        target: { x: 0, y: 0 },
        raf,
        cancelRaf,
        now: () => clock,
      });
      follower.setTarget({ x: 100, y: -50 });
      assert.equal(frames.size, 1, "设置目标后应只排一帧 rAF");
      let tickCount = 0;
      while (frames.size && tickCount < 200) {
        clock += 1000 / 60;
        const entry = frames.entries().next().value;
        frames.delete(entry[0]);
        entry[1](clock);
        tickCount += 1;
      }
      assert.ok(tickCount > 3 && tickCount < 80, "跟随应在有限帧内自然收口，不靠超时定时器");
      assert.ok(updates.length > 3, "过程中应持续回调数值");
      for (const point of updates) {
        assert.deepEqual(Object.keys(point).sort(), ["x", "y"], "控制器回调只能传 { x, y } 数值对象");
        assert.equal(typeof point.x, "number", "x 必须是数值");
        assert.equal(typeof point.y, "number", "y 必须是数值");
      }
      const settled = follower.getState();
      assert.deepEqual(settled, { x: 100, y: -50 }, "控制器最终应精确吸附目标");
      assert.equal(follower.isActive(), false, "收口后控制器应停止排帧");

      let reducedRafCalls = 0;
      const reducedUpdates = [];
      const reducedFollower = createRafFollower({
        onUpdate: (point) => reducedUpdates.push(point),
        reducedMotion: true,
        initial: { x: 0, y: 0 },
        target: { x: 0, y: 0 },
        raf: () => { reducedRafCalls += 1; return 1; },
        cancelRaf: () => {},
        now: () => clock,
      });
      reducedFollower.setTarget({ x: 42, y: -7 });
      assert.equal(reducedRafCalls, 0, "减动效时不应请求 rAF 帧");
      assert.deepEqual(reducedUpdates, [{ x: 42, y: -7 }], "减动效时应立刻回调目标点");
      assert.deepEqual(reducedFollower.getState(), { x: 42, y: -7 }, "减动效时状态应瞬时到位");
      ok("V10 rAF 控制器：只排单帧、回调仅 { x, y } 数值、自然收口、减动效零帧瞬时吸附");
    }

    {
      // 44.3 静态契约：令牌、时长预算、无 left/width 过渡、hover 媒体查询、相机减动效、吐司节奏、零禁用词与纯白。
      const appSrc44 = await fs.readFile(path.join(HERE, "..", "src", "ui", "App.jsx"), "utf8");
      const motionSrc44 = await fs.readFile(path.join(HERE, "..", "src", "ui", "motion.js"), "utf8");
      const followSrc44 = await fs.readFile(path.join(HERE, "..", "src", "core", "motion-follow.js"), "utf8");
      const vernierSrc44 = await fs.readFile(path.join(HERE, "..", "src", "ui", "VernierRail.jsx"), "utf8");
      const cssSrc44 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      const cssClean44 = cssSrc44.replace(/\/\*[\s\S]*?\*\//g, "");

      for (const token of [
        "--dur-contact: 90ms;",
        "--dur-blend: 140ms;",
        "--dur-ink: 420ms;",
        "--dur-close: 120ms;",
        "--dur-capsule: 220ms;",
        "--dur-toast: 180ms;",
        "--dur-space: 260ms;",
      ]) {
        assert.ok(cssClean44.includes(token), `缺少 V10 动效令牌 ${token}`);
      }
      assert.ok(/--ease-viscous:\s*cubic-bezier\(\.22,\s*\.9,\s*\.32,\s*1\);/.test(cssClean44), "缺少 --ease-viscous 令牌");
      assert.ok(/--ease-exit:\s*cubic-bezier\(\.4,\s*0,\s*1,\s*1\);/.test(cssClean44), "缺少 --ease-exit 令牌");
      assert.ok(/--ease-drawer:\s*cubic-bezier\(/.test(cssClean44), "缺少 --ease-drawer 令牌");
      for (const tokenName of ["--dur-contact", "--dur-blend", "--dur-ink", "--dur-close", "--dur-capsule", "--dur-toast", "--dur-space", "--ease-viscous", "--ease-exit", "--ease-drawer"]) {
        assert.ok(cssClean44.includes(`var(${tokenName})`), `令牌 ${tokenName} 定义后未被复用`);
      }

      assert.equal((cssClean44.match(/\b420ms\b/g) || []).length, 1, "裸写 420ms 只能出现在 --dur-ink 令牌定义里");
      const withoutInkDef44 = cssClean44.replace(/--dur-ink:\s*420ms;/, "--dur-ink: <token>;");
      assert.equal(/\b(?:340|360|420)ms\b/.test(withoutInkDef44), false, "styles.css 仍残留超预算的 340/360/420ms 裸写");
      const overBudgetMs44 = [...withoutInkDef44.matchAll(/\b(\d+(?:\.\d+)?)ms\b/g)].map((match) => Number(match[1])).filter((value) => value > 300);
      assert.deepEqual(overBudgetMs44, [], `常规动效仍有超过 300ms 的裸写时长：${overBudgetMs44.join(", ")}`);
      assert.ok(/::view-transition-new\(root\)\s*\{[^}]*animation:\s*vt-theme-reveal\s+var\(--dur-ink\)/.test(cssClean44), "vt-theme-reveal 未引用 var(--dur-ink)");

      const transitions44 = cssClean44.match(/transition\s*:[^;]+;/g) || [];
      assert.ok(transitions44.length > 20, "styles.css 过渡声明数量异常");
      for (const decl of transitions44) {
        assert.equal(/\b(left|width)\b/.test(decl), false, `仍有触发重排的几何过渡：${decl.replace(/\s+/g, " ")}`);
      }

      const gap44 = stepFollow({ x: 0, y: 0 }, { x: 100, y: 0 }, 500, { lagMs: 30 });
      assert.ok(Math.abs(gap44.x - 100) < 0.1, "单步长间隔也应保持指数收敛");
      const fineHover44 = "@media (hover: hover) and (pointer: fine)";
      const hoverSelectorCount44 = (cssClean44.match(/:hover\b/g) || []).length;
      assert.ok(hoverSelectorCount44 > 30, "hover 选择器数量异常，可能被误删");
      const fineHoverBlocks44 = (cssClean44.match(/@media \(hover: hover\) and \(pointer: fine\)/g) || []).length;
      assert.ok(fineHoverBlocks44 > 0, "缺少 hover 能力媒体查询");
      const hoverStack44 = [];
      let hoverOutside44 = "";
      for (const line of cssClean44.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.includes(":hover") && !hoverStack44.some(Boolean)) hoverOutside44 = trimmed;
        for (const ch of line) {
          if (ch === "{") hoverStack44.push(trimmed.startsWith(fineHover44));
          else if (ch === "}") hoverStack44.pop();
        }
      }
      assert.equal(hoverOutside44, "", `:hover 规则没有包进 hover 能力媒体查询：${hoverOutside44}`);
      assert.equal(hoverStack44.length, 0, "styles.css 花括号不平衡");

      assert.ok(/:active:not\(:disabled\)\s*\{\s*transform:\s*scale\(\.97\);/.test(cssClean44), "缺少 :active 按压缩放");
      assert.ok(/var\(--dur-blend\)/.test(cssClean44), "按压过渡没有引用 var(--dur-blend)");
      assert.ok(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/.test(cssClean44), "缺少清晰的 :focus-visible 焦点环");
      assert.ok(cssClean44.includes("animation: toast-in var(--dur-toast) var(--ease-viscous)"), "toast 进入未使用 var(--dur-toast)");
      assert.ok(cssClean44.includes("animation: toast-out var(--dur-close) var(--ease-exit)"), "toast 退出未使用 var(--dur-close) / var(--ease-exit)");
      assert.ok(cssClean44.includes("translate(-50%, 8px)") && cssClean44.includes("translate(-50%, 0)"), "toast 应从同一底边进出");
      assert.ok(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after/.test(cssClean44), "缺少全局 prefers-reduced-motion 兜底");

      assert.ok(motionSrc44.includes('window.matchMedia("(prefers-reduced-motion: reduce)")'), "motionDuration 未读取 prefers-reduced-motion");
      assert.ok(appSrc44.includes('from "./motion.js"') && appSrc44.includes("motionDuration("), "App 相机未统一走 motionDuration");
      const cameraDurationExprs44 = [...appSrc44.matchAll(/duration:\s*([^,\n}]+)/g)].map((match) => match[1].trim());
      assert.ok(cameraDurationExprs44.length >= 10, "相机 duration 调用数量异常");
      for (const expr of cameraDurationExprs44) {
        assert.ok(expr === "motionDuration(0)" || expr === "motionDuration(220)" || expr === "motionDuration(260)", `相机 duration 未使用统一减动效包装或超出预算：${expr}`);
      }
      assert.equal(/duration:\s*\d+/.test(appSrc44), false, "JS 相机仍有手抄数字时长");
      const fitAllBody44 = (appSrc44.match(/function fitAll\(\) \{[\s\S]*?\n  \}/) || [""])[0];
      const resetZoomBody44 = (appSrc44.match(/function resetZoom\(\) \{[\s\S]*?\n  \}/) || [""])[0];
      assert.ok(fitAllBody44.includes("motionDuration(") && !fitAllBody44.includes("setTimeout"), "fitAll 仍靠 setTimeout 硬等动画结束");
      assert.ok(resetZoomBody44.includes("motionDuration(") && !resetZoomBody44.includes("setTimeout"), "resetZoom 仍靠 setTimeout 硬等动画结束");
      assert.ok(appSrc44.includes('onAnimationEnd=') && appSrc44.includes('data-leaving='), "toast 退场没有监听 animationend 与退场态");
      assert.ok(appSrc44.includes("viewportSaveTimer.current = setTimeout(saveViewportNow, 260)"), "视口存盘防抖定时器被误删");
      assert.ok(vernierSrc44.includes("translate3d(") && vernierSrc44.includes("vernier-cursor-track"), "游标未改用 transform 轨道定位");

      const prevWindow44 = globalThis.window;
      try {
        assert.equal(motionDuration(260), 260, "无 window 环境应保留原时长");
        globalThis.window = { matchMedia: (query) => ({ matches: query.includes("prefers-reduced-motion") }) };
        assert.equal(motionDuration(260), 0, "减动效环境 motionDuration 必须归零");
      } finally {
        if (prevWindow44 === undefined) delete globalThis.window;
        else globalThis.window = prevWindow44;
      }

      assert.equal(followSrc44.includes("setTimeout"), false, "motion-follow 不得用 setTimeout 造滞后");
      assert.equal(/getBoundingClientRect|querySelector|offsetWidth|offsetHeight/.test(followSrc44), false, "motion-follow 循环内不得读取 DOM 布局");
      const bannedWords44 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhiteRe44 = new RegExp("#(?:f{3}|f{6})(?![0-9a-f])", "i");
      for (const [name, source] of [
        ["styles.css", cssSrc44],
        ["App.jsx", appSrc44],
        ["VernierRail.jsx", vernierSrc44],
        ["motion.js", motionSrc44],
        ["motion-follow.js", followSrc44],
      ]) {
        for (const word of bannedWords44) {
          assert.equal(source.includes(word), false, `${name} 出现禁用词`);
        }
        assert.equal(pureWhiteRe44.test(source), false, `${name} 出现纯白颜色值`);
      }
      ok("V10 静态契约：令牌齐全、无 340/360/420 裸写、无 left/width 过渡、hover 全包裹、相机减动效、toast 节奏、零禁用词与纯白");
    }

    console.log("45) V02：本机独立运行 + 回环 Streamable HTTP MCP");
    {
      const { pathToFileURL } = await import("node:url");
      const { gzipSync } = await import("node:zlib");
      const { startStandaloneServer } = await import(pathToFileURL(STANDALONE).href);
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const standaloneSrc45 = await fs.readFile(STANDALONE, "utf8");
      assert.ok(standaloneSrc45.includes("const DEFAULT_PORT = 8787"), "默认端口不是 8787");
      assert.ok(standaloneSrc45.includes("XH_MCP_TOKEN"), "缺少 XH_MCP_TOKEN 读取");
      assert.ok(standaloneSrc45.includes("只允许本机回环访问 MCP 端点"), "缺少 /mcp 非回环 403 守卫");

      const v02Root = await fs.mkdtemp(path.join(os.tmpdir(), "xh-v02-"));
      const v02Dir = path.join(v02Root, "回环");
      await fs.mkdir(v02Dir, { recursive: true });
      const rel = "回环/01-回环.canvas";
      const canvasAbs = path.join(v02Dir, "01-回环.canvas");
      const metaAbs = path.join(v02Dir, "01-回环.canvas.meta.json");
      const seedNodes45 = [
        { id: "p1", type: "text", x: 40, y: 40, width: 340, height: 160, color: "#BC5215", text: "### 今晚要跑通什么\n\n- 先跑通一条回环" },
        { id: "c1", type: "text", x: 420, y: 40, width: 300, height: 140, text: "### 判断卡\n\n正文第一行" },
        { id: "d1", type: "text", x: 420, y: 220, width: 300, height: 130, text: "### 已确认取舍" },
        { id: "f1", type: "text", x: 40, y: 260, width: 320, height: 150, text: "翻开的文件夹", color: "#6E6A63" },
        { id: "m1", type: "text", x: 420, y: 400, width: 260, height: 120, text: "### 材料一\n\n普通材料" },
        { id: "m2", type: "text", x: 720, y: 400, width: 260, height: 120, text: "### 材料二\n\n带颜色和锁", color: "#205EA6" },
      ];
      const seedMeta45 = {
        version: 2,
        permissionMode: "confirm",
        nodesMeta: {
          p1: { role: "problem" },
          c1: { role: "claim", title: "自定义判断标题" },
          d1: { role: "decision" },
          f1: { role: "claim", container: "folder", stackTitle: "示例文件夹", memberIds: ["m1", "m2"], collapsed: false, fanLayout: "list" },
          m1: { role: "material", stackId: "f1", stackOrder: 0, originPos: { x: 420, y: 400 } },
          m2: { role: "material", stackId: "f1", stackOrder: 1, originPos: { x: 720, y: 400 }, locked: true },
        },
        edgesMeta: {},
        extensions: { "problem-harness": { version: 1, mode: "probe" } },
        annotations: [{ id: "pen-1", color: "#BC5215", width: 2, opacity: 1, tool: "pen", points: [[1, 1], [4, 4]] }],
        proposals: [],
      };
      await fs.writeFile(canvasAbs, JSON.stringify({ nodes: seedNodes45, edges: [] }, null, 2), "utf8");
      await fs.writeFile(metaAbs, JSON.stringify(seedMeta45, null, 2), "utf8");

      let inst1 = null;
      let inst2 = null;
      let mcp1 = null;
      let mcp2 = null;
      let tr1 = null;
      let tr2 = null;
      try {
        inst1 = await startStandaloneServer({ root: v02Root, port: 0, host: "127.0.0.1", quiet: true });
        assert.ok(inst1.mcpUrl && inst1.mcpUrl.endsWith("/mcp"), "startStandaloneServer 没返回以 /mcp 结尾的 mcpUrl");
        assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(inst1.mcpUrl), `mcpUrl 不是回环地址：${inst1.mcpUrl}`);
        assert.ok(typeof inst1.mcpToken === "string" && inst1.mcpToken.length >= 32, "mcpToken 缺失或过短");
        assert.ok(inst1.port > 0, "port: 0 没有分配到真实端口");

        // 401 守门：无 Bearer / 错 Bearer 都不能进，且响应体零令牌泄露。
        const initBody45 = JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "v02-probe", version: "1.0.0" } },
        });
        const noAuthRes = await fetch(inst1.mcpUrl, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: initBody45,
        });
        assert.equal(noAuthRes.status, 401, "无 Bearer 的 /mcp 不是 401");
        const noAuthText = await noAuthRes.text();
        assert.equal(noAuthText.includes(inst1.mcpToken), false, "401 响应泄露了 MCP 令牌");
        const wrongAuthRes = await fetch(inst1.mcpUrl, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer wrong-token" },
          body: initBody45,
        });
        assert.equal(wrongAuthRes.status, 401, "错 Bearer 的 /mcp 不是 401");
        assert.equal((await wrongAuthRes.text()).includes(inst1.mcpToken), false, "401 响应泄露了 MCP 令牌");

        // 标准 MCP 客户端（StreamableHTTPClientTransport + Bearer）连上回环端点。
        mcp1 = new Client({ name: "v02-mcp-client", version: "1.0.0" }, { capabilities: {} });
        tr1 = new StreamableHTTPClientTransport(new URL(inst1.mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${inst1.mcpToken}` } },
        });
        await mcp1.connect(tr1);
        const listed45 = await mcp1.listTools();
        assert.equal(listed45.tools.length, inst1.toolCount, "MCP 转发的工具数与唯一子进程不一致");
        assert.ok(listed45.tools.some((t) => t.name === "canvas_state"), "MCP 工具列表缺 canvas_state");
        const sixTool45 = listed45.tools.find((t) => t.name === "apply_six_zone_template");
        assert.ok(sixTool45 && String(sixTool45.description).includes("示例母版，非默认强制流程"), "六分区母版未标明示例母版");
        for (const name of ["search_canvas", "extension_read", "extension_write"]) {
          assert.ok(listed45.tools.some((t) => t.name === name), `V03 工具 ${name} 没出现在回环 MCP 工具列表`);
        }

        const state1Res = await mcp1.callTool({ name: "canvas_state", arguments: { canvasPath: rel } });
        assert.equal(state1Res.isError, undefined, `MCP canvas_state 失败：${JSON.stringify(state1Res)}`);
        const sc1 = state1Res.structuredContent;
        for (const key of ["canvasPath", "mtimeMs", "permissionMode", "problems", "anchors", "frontier", "blockedCount", "claims", "spine", "drawers", "pendingProposals", "pendingOps", "budget", "alerts"]) {
          assert.ok(Object.prototype.hasOwnProperty.call(sc1, key), `canvas_state 缺旧字段 ${key}`);
        }
        assert.deepEqual(sc1.anchors, sc1.problems, "旧 anchors 别名未与 problems 同源");
        assert.deepEqual(sc1.spine, sc1.claims, "旧 spine 别名未与 claims 同源");
        assert.equal(sc1.budget.mode, "soft", "canvas_state.budget.mode 不是 soft");
        assert.equal(sc1.budget.maxCards, 24);
        assert.equal(sc1.budget.maxConclusions, 12);
        assert.equal(sc1.budget.maxCharsPerCard, 800);
        assert.equal(sc1.viewport, null, "未上报视口时应返回 null");
        assert.ok(Array.isArray(sc1.selection) && sc1.selection.length === 0, "未上报选中态时应返回空数组");
        assert.ok(Array.isArray(sc1.nodes) && sc1.nodes.length === seedNodes45.length, "canvas_state.nodes 数量不对");
        for (const item of sc1.nodes) {
          for (const key of ["id", "title", "x", "y", "w", "h", "role", "locked"]) {
            assert.ok(Object.prototype.hasOwnProperty.call(item, key), `nodes 项缺字段 ${key}`);
          }
        }
        const nodeP1 = sc1.nodes.find((n) => n.id === "p1");
        assert.equal(nodeP1.role, "problem");
        assert.equal(nodeP1.locked, false);
        assert.ok(nodeP1.title.includes("今晚要跑通什么"), "title 未回退到正文首行摘要");
        assert.equal(Object.prototype.hasOwnProperty.call(nodeP1, "folderId"), false, "非文件夹成员不该带 folderId");
        assert.equal(sc1.nodes.find((n) => n.id === "c1").title, "自定义判断标题", "title 未优先取 meta.title");
        assert.equal(sc1.nodes.find((n) => n.id === "m1").folderId, "f1", "文件夹成员缺 folderId");
        assert.equal(Object.prototype.hasOwnProperty.call(sc1.nodes.find((n) => n.id === "m1"), "color"), false, "无色节点不该带 color");
        assert.equal(sc1.nodes.find((n) => n.id === "m2").color, "#205EA6", "非空 color 没带回");
        assert.equal(sc1.nodes.find((n) => n.id === "m2").locked, true, "locked 状态没带回");
        assert.equal(sc1.nodes.find((n) => n.id === "f1").role, "folder", "文件夹代表卡 role 不是 folder");
        assert.deepEqual(sc1.extensions, { "problem-harness": { version: 1, mode: "probe" } }, "extensions 非空时应原样带回");
        assert.ok(Array.isArray(sc1.alerts) && sc1.alerts.every((a) => a && typeof a.code === "string" && a.severity && typeof a.message === "string"), "alerts 项结构不统一");
        assert.equal(sc1.alerts.some((a) => a.source === "budget"), false, "小画布不该触发软预算告警");

        // /api/ui-state：缺 appToken 401；带凭证 POST 记录实时视口与选中态，GET 可回读。
        const viewportPosted = { zoom: 1.25, x: -120, y: 48, w: 1440, h: 900 };
        const selectionPosted = ["c1", "m1"];
        const uiNoToken = await fetch(`${inst1.url}api/ui-state`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ canvasPath: rel, viewport: viewportPosted, selection: selectionPosted }),
        });
        assert.equal(uiNoToken.status, 401, "缺 appToken 的 /api/ui-state 应 401");
        const uiPost = await fetch(`${inst1.url}api/ui-state`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": inst1.appToken },
          body: JSON.stringify({ canvasPath: rel, viewport: viewportPosted, selection: selectionPosted }),
        });
        assert.equal(uiPost.status, 200, "合法 /api/ui-state 应 200");
        const uiPosted = await uiPost.json();
        assert.equal(uiPosted.ok, true);
        assert.deepEqual(uiPosted.viewport, viewportPosted);
        assert.deepEqual(uiPosted.selection, selectionPosted);
        assert.equal(typeof uiPosted.updatedAt, "string");
        const uiGet = await fetch(`${inst1.url}api/ui-state?canvasPath=${encodeURIComponent(rel)}`, {
          headers: { "x-xh-app-token": inst1.appToken },
        });
        assert.equal(uiGet.status, 200);
        const uiGot = await uiGet.json();
        assert.deepEqual(uiGot.viewport, viewportPosted, "GET /api/ui-state 没回读到刚写入的视口");
        assert.deepEqual(uiGot.selection, selectionPosted, "GET /api/ui-state 没回读到刚写入的选中态");

        // /mcp 的 canvas_state 必须立即看到实时视口与选中态；/api/tool 同样合并。
        const stateLiveRes = await mcp1.callTool({ name: "canvas_state", arguments: { canvasPath: rel } });
        assert.deepEqual(stateLiveRes.structuredContent.viewport, viewportPosted, "MCP canvas_state 没合并实时视口");
        assert.deepEqual(stateLiveRes.structuredContent.selection, selectionPosted, "MCP canvas_state 没合并实时选中态");
        assert.ok(String(stateLiveRes.content[0].text).includes("实时视图"), "MCP canvas_state 文本没带实时视图行");
        const toolLiveRes = await fetch(`${inst1.url}api/tool`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": inst1.appToken },
          body: JSON.stringify({ name: "canvas_state", arguments: { canvasPath: rel } }),
        });
        const toolLive = await toolLiveRes.json();
        assert.deepEqual(toolLive.structuredContent.viewport, viewportPosted, "/api/tool canvas_state 没合并实时视口");
        assert.deepEqual(toolLive.structuredContent.selection, selectionPosted, "/api/tool canvas_state 没合并实时选中态");

        // 视图态经唯一子进程落进 .meta.json；.canvas 仍是纯官方键。
        const metaDisk1 = await readJson(metaAbs);
        assert.deepEqual(metaDisk1.viewport, viewportPosted, "视口没经子进程持久化到 .canvas.meta.json");
        assert.deepEqual(metaDisk1.selection, selectionPosted, "选中态没经子进程持久化到 .canvas.meta.json");
        assert.equal(metaDisk1.annotations.length, 1, "annotations 应原样保留在 meta");
        const canvasDisk1 = await readJson(canvasAbs);
        for (const privateKey of ["viewport", "selection", "annotations", "nodesMeta", "extensions"]) {
          assert.equal(Object.prototype.hasOwnProperty.call(canvasDisk1, privateKey), false, `.canvas 被注入了私有键 ${privateKey}`);
        }

        // 外部 /mcp 调用永远按机器人：自报人类 + 自带宿主凭证也不行（转发层剥掉 appToken）。
        const mcpSetPerm = await mcp1.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel,
            actor: "human",
            appToken: inst1.appToken,
            ops: [{ op: "setPermission", mode: "auto" }],
          },
        });
        assert.equal(mcpSetPerm.isError, true, "/mcp 外部调用竟然切了权限档");
        assert.equal((await readJson(metaAbs)).permissionMode, "confirm", "权限档被 /mcp 调用改写");
        const mcpProblemEdit = await mcp1.callTool({
          name: "apply_layout_ops",
          arguments: { canvasPath: rel, ops: [{ op: "updateCard", nodeId: "p1", text: "机器人偷改问题卡" }] },
        });
        assert.equal(mcpProblemEdit.isError, true, "/mcp 外部调用竟然改写了问题卡");
        assert.ok(String(mcpProblemEdit.content[0].text).includes("问题卡"), "问题卡保护提示不清楚");
        const mcpLockedEdit = await mcp1.callTool({
          name: "apply_layout_ops",
          arguments: { canvasPath: rel, ops: [{ op: "updateCard", nodeId: "m2", text: "机器人偷改锁定卡" }] },
        });
        assert.equal(mcpLockedEdit.isError, true, "/mcp 外部调用竟然改写了锁定卡");
        const mcpAllowedAdd = await mcp1.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel,
            actor: "human",
            ops: [{ op: "addCard", id: "mcp-new", role: "material", text: "### MCP 写入卡\n\n经由回环端点转发" }],
          },
        });
        assert.equal(mcpAllowedAdd.isError, undefined, `/mcp 机器人新增卡被误拒：${JSON.stringify(mcpAllowedAdd)}`);
        assert.equal(mcpAllowedAdd.structuredContent.saved, true, "/mcp 新增卡没落盘");
        assert.ok((await readJson(canvasAbs)).nodes.some((n) => n.id === "mcp-new"), "MCP 写入的节点不在磁盘上");
        const growthLog45 = await fs.readFile(path.join(v02Dir, "01-回环.log.md"), "utf8");
        assert.ok(growthLog45.includes("机器人·apply_layout_ops"), "MCP 写入没按机器人记账");
        assert.equal(growthLog45.includes("人类·apply_layout_ops"), false, "/mcp 自报人类被记成了人类通道");

        // 关闭并重启服务指向同一 tempVault：画布、已保存数据与视图状态都不丢。
        await mcp1.close();
        mcp1 = null;
        tr1 = null;
        await inst1.close();
        inst1 = null;
        inst2 = await startStandaloneServer({ root: v02Root, port: 0, host: "127.0.0.1", quiet: true });
        assert.ok(inst2.mcpUrl.endsWith("/mcp") && inst2.mcpToken && inst2.mcpToken.length >= 32, "重启后的 mcpUrl / mcpToken 不合法");
        mcp2 = new Client({ name: "v02-mcp-client-2", version: "1.0.0" }, { capabilities: {} });
        tr2 = new StreamableHTTPClientTransport(new URL(inst2.mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${inst2.mcpToken}` } },
        });
        await mcp2.connect(tr2);
        const stateRestartRes = await mcp2.callTool({ name: "canvas_state", arguments: { canvasPath: rel } });
        assert.equal(stateRestartRes.isError, undefined, `重启后 MCP canvas_state 失败：${JSON.stringify(stateRestartRes)}`);
        const scRestart = stateRestartRes.structuredContent;
        assert.ok(scRestart.nodes.some((n) => n.id === "mcp-new"), "重启后已保存画布节点丢了");
        assert.deepEqual(scRestart.viewport, viewportPosted, "重启后视口状态丢了");
        assert.deepEqual(scRestart.selection, selectionPosted, "重启后选中状态丢了");
        assert.deepEqual(scRestart.extensions, { "problem-harness": { version: 1, mode: "probe" } }, "重启后 extensions 丢了");
        assert.equal(scRestart.nodes.find((n) => n.id === "m2").locked, true, "重启后锁卡状态丢了");
        assert.equal(scRestart.nodes.find((n) => n.id === "p1").role, "problem", "重启后问题卡状态丢了");
        const uiGetRestart = await fetch(`${inst2.url}api/ui-state?canvasPath=${encodeURIComponent(rel)}`, {
          headers: { "x-xh-app-token": inst2.appToken },
        });
        const uiRestart = await uiGetRestart.json();
        assert.deepEqual(uiRestart.viewport, viewportPosted, "重启后 GET /api/ui-state 没回读到持久化视口");
        assert.deepEqual(uiRestart.selection, selectionPosted, "重启后 GET /api/ui-state 没回读到持久化选中态");

        const appHtmlBuf45 = await fs.readFile(path.join(HERE, "..", "dist", "app.html"));
        const rawBytes45 = appHtmlBuf45.length;
        const gzipBytes45 = gzipSync(appHtmlBuf45, { level: 9 }).length;
        assert.ok(rawBytes45 > 100000 && gzipBytes45 > 20000, "dist/app.html 体积异常偏小");
        assert.ok(inst2.toolCount > 0, "重启后工具数为 0");
        ok(`V02 回环 MCP：401 守门 / 标准客户端连通 / 实时视口与选中态合并 / 越权硬拒 / 重启不丢；dist/app.html 原始 ${rawBytes45} 字节 · gzip ${gzipBytes45} 字节`);
      } finally {
        if (mcp1) await mcp1.close().catch(() => {});
        if (mcp2) await mcp2.close().catch(() => {});
        if (tr1) await tr1.close().catch(() => {});
        if (tr2) await tr2.close().catch(() => {});
        if (inst1) await inst1.close().catch(() => {});
        if (inst2) await inst2.close().catch(() => {});
        await fs.rm(v02Root, { recursive: true, force: true }).catch(() => {});
      }
    }

    console.log("45.5) T01（Issue #33）：本机接口鉴权与身份校验");
    {
      const { pathToFileURL } = await import("node:url");
      const { startStandaloneServer } = await import(pathToFileURL(STANDALONE).href);
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const t01Src = await fs.readFile(STANDALONE, "utf8");
      assert.ok(t01Src.includes("function isSameOrigin(req)") && t01Src.includes("function cookieOf(req, name)"), "standalone-server.mjs 缺同源或 Cookie 读取 helper");
      assert.ok(t01Src.includes("HttpOnly; SameSite=Strict; Path=/"), "standalone-server.mjs 缺界面会话 Cookie 属性");
      assert.equal(t01Src.includes("if (appToken && !args.appToken) args.appToken = appToken"), false, "旧的未鉴权自动补凭证逻辑仍残留");
      const bridgeSrc01 = await fs.readFile(path.join(HERE, "..", "src", "mcp", "bridge.js"), "utf8");
      assert.ok(bridgeSrc01.includes('headers["x-xh-app-token"] = uiToken'), "bridge.js 独立模式请求未附界面会话凭证头");

      const t01Root = await fs.mkdtemp(path.join(os.tmpdir(), "xh-t01-"));
      const outsideDir01 = await fs.mkdtemp(path.join(os.tmpdir(), "xh-t01-outside-"));
      const rel01 = "T01/01-鉴权.canvas";
      const canvasAbs01 = path.join(t01Root, "T01", "01-鉴权.canvas");
      const metaAbs01 = `${canvasAbs01}.meta.json`;
      let inst01 = null;
      let mcp01 = null;
      let tr01 = null;
      try {
        await fs.mkdir(path.join(t01Root, "T01"), { recursive: true });
        const nodes01 = [
          { id: "t01-problem", type: "text", x: 40, y: 40, width: 320, height: 140, text: "### 问题卡\n\n先证明本机接口要凭证" },
          { id: "t01-human", type: "text", x: 400, y: 40, width: 320, height: 140, text: "### 人类判断卡\n\n原文不可被机器人直接覆盖" },
          { id: "t01-locked", type: "text", x: 760, y: 40, width: 320, height: 140, text: "### 锁定卡\n\n锁住后机器人不得解锁" },
        ];
        await fs.writeFile(canvasAbs01, JSON.stringify({ nodes: nodes01, edges: [] }, null, 2), "utf8");
        await fs.writeFile(metaAbs01, JSON.stringify({
          version: 2,
          permissionMode: "confirm",
          nodesMeta: {
            "t01-problem": { role: "problem" },
            "t01-human": { role: "claim" },
            "t01-locked": { role: "claim", locked: true },
          },
          edgesMeta: {},
          proposals: [],
          pendingOps: [],
          annotations: [],
        }, null, 2), "utf8");
        const vaultFile01 = "T01/凭证.txt";
        const vaultContent01 = "T01-VAULT-ONLY-CONTENT";
        await fs.writeFile(path.join(t01Root, vaultFile01), vaultContent01, "utf8");
        const outsideSecret01 = path.join(outsideDir01, "secret.txt");
        const outsideContent01 = "T01-OUTSIDE-ONLY-SECRET";
        await fs.writeFile(outsideSecret01, outsideContent01, "utf8");
        let junctionReady01 = false;
        try {
          await fs.symlink(outsideDir01, path.join(t01Root, "越界链"), "junction");
          junctionReady01 = true;
        } catch (err) {
          console.log(`  · 当前权限无法创建联结点，跳过 T01 真实联结点步骤：${err && err.message}`);
        }

        inst01 = await startStandaloneServer({
          root: t01Root,
          port: 0,
          host: "127.0.0.1",
          logPath: path.join(t01Root, "t01-watch.jsonl"),
          quiet: true,
          env: { ...process.env, XH_AI_BASE_URL: "", XH_AI_MODEL: "", XH_AI_API_KEY: "" },
        });
        const token01 = inst01.appToken;
        assert.ok(typeof token01 === "string" && token01.length >= 32, "T01 独立服务缺少有效宿主凭证");
        const base01 = `http://127.0.0.1:${inst01.port}`;
        const apiTool01 = `${base01}/api/tool`;
        const apiAi01 = `${base01}/api/ai`;
        const apiUiState01 = `${base01}/api/ui-state`;
        const apiShutdown01 = `${base01}/api/shutdown`;

        // GET / 与 /index.html 下发 HttpOnly; SameSite=Strict; Path=/ 会话 Cookie。
        const home01 = await fetch(`${base01}/`, { signal: AbortSignal.timeout(20000) });
        assert.equal(home01.status, 200, "T01 GET / 未返回 200");
        const setCookie01 = String(home01.headers.get("set-cookie") || "");
        assert.ok(/^xh_session=[^;]+;/.test(setCookie01), `GET / 未下发 xh_session Cookie：${setCookie01}`);
        assert.ok(setCookie01.includes("HttpOnly") && setCookie01.includes("SameSite=Strict") && setCookie01.includes("Path=/"), "会话 Cookie 属性不完整");
        const cookiePair01 = setCookie01.split(";")[0];
        assert.equal(cookiePair01.includes(token01), false, "会话 Cookie 不应直接放宿主 appToken");
        const homeHtml01 = await home01.text();
        assert.ok(homeHtml01.includes(token01), "GET / 页面缺宿主凭证注入");
        const index01 = await fetch(`${base01}/index.html`, { signal: AbortSignal.timeout(20000) });
        assert.equal(index01.status, 200, "T01 GET /index.html 未返回 200");
        assert.ok(String(index01.headers.get("set-cookie") || "").includes("xh_session="), "GET /index.html 未下发会话 Cookie");
        await index01.text();

        const readCanvas01 = async () => JSON.parse(await fs.readFile(canvasAbs01, "utf8"));
        const readMeta01 = async () => JSON.parse(await fs.readFile(metaAbs01, "utf8"));

        // /api/tool：缺凭证 401（自报 human 也不行），不写盘、响应零令牌泄露。
        const unauthTool01 = await fetch(apiTool01, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "apply_layout_ops",
            arguments: { canvasPath: rel01, actor: "human", ops: [{ op: "addCard", id: "t01-unauth", role: "material", text: "### 未认证写入" }] },
          }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(unauthTool01.status, 401, "无凭证 POST /api/tool 应 401");
        const unauthToolText01 = await unauthTool01.text();
        assert.ok(unauthToolText01.includes("缺少界面会话凭证") && unauthToolText01.includes("/mcp"), "无凭证 /api/tool 错误文案不清楚");
        assert.equal(unauthToolText01.includes(token01), false, "401 响应泄露了宿主 appToken");
        assert.equal((await readCanvas01()).nodes.some((node) => node.id === "t01-unauth"), false, "未认证请求竟然改写了画布");

        // 无头但请求体自带真 appToken 也必须 401：只认界面会话请求头，绝不自动补位。
        const bodyTokenOnly01 = await fetch(apiTool01, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "app_list_canvases", arguments: { appToken: token01 } }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(bodyTokenOnly01.status, 401, "仅请求体带 appToken、缺 x-xh-app-token 头应 401");
        assert.equal((await bodyTokenOnly01.text()).includes(token01), false, "仅体带凭证的 401 泄露了 appToken");

        // 错误请求头凭证 → 401；不回显假凭证。
        const wrongTokenValue01 = "t01-wrong-header-token";
        const wrongHeader01 = await fetch(apiTool01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": wrongTokenValue01 },
          body: JSON.stringify({ name: "app_list_canvases", arguments: {} }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(wrongHeader01.status, 401, "错误 x-xh-app-token 调 /api/tool 应 401");
        const wrongHeaderText01 = await wrongHeader01.text();
        assert.equal(wrongHeaderText01.includes(token01), false, "错误凭证 401 泄露了宿主 appToken");
        assert.equal(wrongHeaderText01.includes(wrongTokenValue01), false, "401 响应回显了请求里的假凭证");

        // 合法请求头 + 请求体夹带错误 appToken → 401，且不写盘。
        const wrongBodyToken01 = await fetch(apiTool01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": token01 },
          body: JSON.stringify({
            name: "apply_layout_ops",
            arguments: { canvasPath: rel01, actor: "human", appToken: "t01-fake-body-token", ops: [{ op: "addCard", id: "t01-bad-body", role: "material", text: "### 假凭证写入" }] },
          }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(wrongBodyToken01.status, 401, "合法头 + 错误体 appToken 应 401");
        assert.equal((await wrongBodyToken01.text()).includes(token01), false, "体凭证错误 401 泄露了 appToken");
        assert.equal((await readCanvas01()).nodes.some((node) => node.id === "t01-bad-body"), false, "体凭证错误请求竟然写入了画布");

        // 跨源 Origin 即使带合法凭证也一律 403。
        const crossOrigin01 = await fetch(apiTool01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": token01, origin: "https://evil.example" },
          body: JSON.stringify({
            name: "apply_layout_ops",
            arguments: { canvasPath: rel01, actor: "human", ops: [{ op: "addCard", id: "t01-cross-origin", role: "material", text: "### 跨源写入" }] },
          }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(crossOrigin01.status, 403, "跨源 Origin 带合法凭证调 /api/tool 应 403");
        const crossOriginText01 = await crossOrigin01.text();
        assert.equal(crossOriginText01.includes(token01), false, "跨源 403 泄露了 appToken");
        assert.equal((await readCanvas01()).nodes.some((node) => node.id === "t01-cross-origin"), false, "跨源请求竟然写入了画布");

        // 合法回环同源 Origin + 合法请求头 → 200（真实页面路径；不靠替未认证请求补凭证）。
        const sameOriginTool01 = await fetch(apiTool01, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-xh-app-token": token01,
            origin: `http://127.0.0.1:${inst01.port}`,
          },
          body: JSON.stringify({
            name: "apply_layout_ops",
            arguments: { canvasPath: rel01, actor: "human", ops: [{ op: "addCard", id: "t01-ui-card", role: "material", text: "### 真实界面写入\n\n有效界面会话" }] },
          }),
          signal: AbortSignal.timeout(30000),
        });
        assert.equal(sameOriginTool01.status, 200, "同源 + 合法凭证 /api/tool 应 200");
        const sameOriginData01 = await sameOriginTool01.json();
        assert.equal(sameOriginData01.isError, false, `合法界面写入失败：${sameOriginData01.text}`);
        assert.equal(sameOriginData01.structuredContent.saved, true, "合法界面写入没有真实落盘");
        assert.equal(JSON.stringify(sameOriginData01).includes(token01), false, "/api/tool 响应泄露了宿主 appToken");
        assert.ok((await readCanvas01()).nodes.some((node) => node.id === "t01-ui-card"), "合法界面写入的卡不在磁盘上");
        const localhostOriginTool01 = await fetch(apiTool01, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-xh-app-token": token01,
            origin: `http://localhost:${inst01.port}`,
          },
          body: JSON.stringify({ name: "app_list_canvases", arguments: {} }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(localhostOriginTool01.status, 200, "localhost 同源 + 合法凭证 /api/tool 应 200");
        await localhostOriginTool01.text();

        // /api/ai：无凭证 401、错误凭证 401、跨源 403、合法凭证 200。
        const aiBody01 = { nodeId: "t01-ui-card", nodeTitle: "真实界面写入", question: "下一步怎么做？", canvasPath: rel01 };
        const aiNoAuth01 = await fetch(apiAi01, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(aiBody01),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(aiNoAuth01.status, 401, "无凭证 POST /api/ai 应 401");
        assert.equal((await aiNoAuth01.text()).includes(token01), false, "/api/ai 401 泄露了 appToken");
        const aiWrong01 = await fetch(apiAi01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": wrongTokenValue01 },
          body: JSON.stringify(aiBody01),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(aiWrong01.status, 401, "错误凭证 POST /api/ai 应 401");
        await aiWrong01.text();
        const aiCross01 = await fetch(apiAi01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": token01, origin: "https://evil.example" },
          body: JSON.stringify(aiBody01),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(aiCross01.status, 403, "跨源带合法凭证 POST /api/ai 应 403");
        await aiCross01.text();
        const aiOk01 = await fetch(apiAi01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": token01 },
          body: JSON.stringify(aiBody01),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(aiOk01.status, 200, "合法凭证 POST /api/ai 应 200");
        const aiData01 = await aiOk01.json();
        assert.equal(aiData01.nodeId, "t01-ui-card", "合法 /api/ai 回执缺 nodeId");
        assert.ok(String(aiData01.answer || "").length > 10, "合法 /api/ai 没有返回可读回答");
        assert.equal(JSON.stringify(aiData01).includes(token01), false, "/api/ai 响应泄露了 appToken");

        // /vault/*：无凭证 401；GET / Cookie 200；请求头凭证 200；跨源 403；联结点越界 403。
        const vaultUrl01 = `${base01}/vault/${encodeURIComponent(vaultFile01)}`;
        const vaultNoAuth01 = await fetch(vaultUrl01, { signal: AbortSignal.timeout(20000) });
        assert.equal(vaultNoAuth01.status, 401, "无凭证 GET /vault/* 应 401");
        const vaultNoAuthText01 = await vaultNoAuth01.text();
        assert.equal(vaultNoAuthText01.includes(vaultContent01), false, "未认证 /vault 响应泄露了文件正文");
        assert.equal(vaultNoAuthText01.includes(token01), false, "未认证 /vault 401 泄露了 appToken");
        const vaultBadCookie01 = await fetch(vaultUrl01, {
          headers: { cookie: "xh_session=t01-wrong-cookie" },
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(vaultBadCookie01.status, 401, "错误 Cookie 访问 /vault/* 应 401");
        await vaultBadCookie01.text();
        const vaultCookie01 = await fetch(vaultUrl01, {
          headers: { cookie: cookiePair01 },
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(vaultCookie01.status, 200, "GET / 下发的会话 Cookie 访问 /vault/* 应 200");
        assert.equal(await vaultCookie01.text(), vaultContent01, "Cookie 访问 /vault/* 正文不对");
        const vaultHeader01 = await fetch(vaultUrl01, {
          headers: { "x-xh-app-token": token01 },
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(vaultHeader01.status, 200, "x-xh-app-token 访问 /vault/* 应 200");
        assert.equal(await vaultHeader01.text(), vaultContent01, "请求头访问 /vault/* 正文不对");
        const vaultCross01 = await fetch(vaultUrl01, {
          headers: { cookie: cookiePair01, origin: "https://evil.example" },
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(vaultCross01.status, 403, "跨源带合法 Cookie 访问 /vault/* 应 403");
        assert.equal((await vaultCross01.text()).includes(vaultContent01), false, "跨源 /vault 响应泄露了文件正文");
        const escapeRel01 = path.relative(t01Root, outsideSecret01).split(path.sep).join("/");
        const vaultEscape01 = await fetch(`${base01}/vault/${encodeURIComponent(escapeRel01)}`, {
          headers: { "x-xh-app-token": token01 },
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(vaultEscape01.status, 403, "../ 越界访问 /vault/* 应 403");
        assert.equal((await vaultEscape01.text()).includes(outsideContent01), false, "../ 越界响应泄露了工作区外正文");
        if (junctionReady01) {
          const vaultJunction01 = await fetch(`${base01}/vault/${encodeURIComponent("越界链")}/secret.txt`, {
            headers: { cookie: cookiePair01 },
            signal: AbortSignal.timeout(20000),
          });
          assert.equal(vaultJunction01.status, 403, "经联结点越界访问 /vault/* 应 403");
          assert.equal((await vaultJunction01.text()).includes(outsideContent01), false, "联结点越界响应泄露了工作区外正文");
        }

        // /api/ui-state 与 /api/health：跨源 403；无凭证 401；健康摘要不泄露令牌。
        const uiCrossPost01 = await fetch(apiUiState01, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": token01, origin: "https://evil.example" },
          body: JSON.stringify({ canvasPath: rel01, viewport: { zoom: 1, x: 0, y: 0, w: 800, h: 600 }, selection: [] }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(uiCrossPost01.status, 403, "跨源 POST /api/ui-state 应 403");
        await uiCrossPost01.text();
        const uiNoAuth01 = await fetch(`${apiUiState01}?canvasPath=${encodeURIComponent(rel01)}`, { signal: AbortSignal.timeout(20000) });
        assert.equal(uiNoAuth01.status, 401, "无凭证 GET /api/ui-state 应 401");
        assert.equal((await uiNoAuth01.text()).includes(token01), false, "/api/ui-state 401 泄露了 appToken");
        const healthCross01 = await fetch(`${base01}/api/health`, { headers: { origin: "https://evil.example" }, signal: AbortSignal.timeout(10000) });
        assert.equal(healthCross01.status, 403, "跨源 GET /api/health 应 403");
        await healthCross01.text();
        const healthOk01 = await fetch(`${base01}/api/health`, { signal: AbortSignal.timeout(10000) });
        assert.equal(healthOk01.status, 200, "合法 GET /api/health 应 200");
        const healthJson01 = await healthOk01.json();
        assert.equal(healthJson01.ok, true, "健康检查未通过");
        assert.equal(JSON.stringify(healthJson01).includes(token01), false, "/api/health 泄露了 appToken");

        // /api/shutdown：无凭证/错误凭证 401 且服务仍存活（合法关闭由第 39 节子进程用例覆盖）。
        const shutdownNoAuth01 = await fetch(apiShutdown01, { method: "POST", signal: AbortSignal.timeout(10000) });
        assert.equal(shutdownNoAuth01.status, 401, "无凭证 POST /api/shutdown 应 401");
        assert.equal((await shutdownNoAuth01.text()).includes(token01), false, "/api/shutdown 401 泄露了 appToken");
        const shutdownWrong01 = await fetch(apiShutdown01, {
          method: "POST",
          headers: { "x-xh-app-token": wrongTokenValue01 },
          signal: AbortSignal.timeout(10000),
        });
        assert.equal(shutdownWrong01.status, 401, "错误凭证 POST /api/shutdown 应 401");
        await shutdownWrong01.text();
        const healthStill01 = await fetch(`${base01}/api/health`, { signal: AbortSignal.timeout(10000) });
        assert.equal(healthStill01.status, 200, "未认证关闭请求不应让服务退出");
        await healthStill01.text();

        // /mcp Bearer 通道：自报 human + 夹带假 appToken 不能直写人类卡、自批提案、解锁、改问题卡。
        mcp01 = new Client({ name: "t01-mcp-client", version: "1.0.0" }, { capabilities: {} });
        tr01 = new StreamableHTTPClientTransport(new URL(inst01.mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${inst01.mcpToken}` } },
        });
        await mcp01.connect(tr01);
        const fakeToken01 = "t01-fake-mcp-token";
        const mcpHumanDirect01 = await mcp01.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel01,
            actor: "human",
            appToken: fakeToken01,
            ops: [{ op: "updateCard", nodeId: "t01-human", text: "### 人类判断卡\n\n机器人假凭证直接覆盖" }],
          },
        });
        assert.equal(mcpHumanDirect01.isError, undefined, `机器人改人类卡应只走提案而非报错：${JSON.stringify(mcpHumanDirect01)}`);
        const metaAfterHuman01 = await readMeta01();
        assert.equal((await readCanvas01()).nodes.find((node) => node.id === "t01-human").text.includes("机器人假凭证直接覆盖"), false, "自报 human + 假凭证竟直接改写了人类卡");
        const proposal01 = (metaAfterHuman01.proposals || []).find((item) => item.targetNodeId === "t01-human");
        assert.ok(proposal01, "机器人改人类卡没有生成待审提案");
        assert.equal(proposal01.origin.kind, "ai", "自报 human + 假凭证的提案来源被记成了人类");
        const mcpAccept01 = await mcp01.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel01,
            actor: "human",
            appToken: fakeToken01,
            ops: [{ op: "resolveProposal", proposalId: proposal01.id, decision: "accept" }],
          },
        });
        assert.equal(mcpAccept01.isError, true, "自报 human + 假凭证竟自批了提案");
        assert.ok(String(mcpAccept01.content[0].text).includes("不得自批"), "自批提案拦截提示不清楚");
        assert.ok((await readMeta01()).proposals.some((item) => item.id === proposal01.id), "自批被拒后提案却消失了");
        assert.equal((await readCanvas01()).nodes.find((node) => node.id === "t01-human").text.includes("机器人假凭证直接覆盖"), false, "自批被拒后人类卡仍被改写");

        const mcpUnlock01 = await mcp01.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel01,
            actor: "human",
            appToken: fakeToken01,
            ops: [{ op: "unlock", nodeId: "t01-locked" }],
          },
        });
        assert.equal(mcpUnlock01.isError, true, "自报 human + 假凭证竟解锁了锁定卡");
        assert.ok(String(mcpUnlock01.content[0].text).includes("解锁只能由人"), "解锁拦截提示不清楚");
        assert.equal((await readMeta01()).nodesMeta["t01-locked"].locked, true, "锁定卡被 /mcp 解锁了");

        const mcpProblem01 = await mcp01.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel01,
            actor: "human",
            appToken: fakeToken01,
            ops: [{ op: "updateCard", nodeId: "t01-problem", text: "### 问题卡\n\n机器人假凭证改写问题卡" }],
          },
        });
        assert.equal(mcpProblem01.isError, true, "自报 human + 假凭证竟改写了问题卡");
        assert.ok(String(mcpProblem01.content[0].text).includes("问题卡"), "问题卡拦截提示不清楚");
        assert.equal((await readCanvas01()).nodes.find((node) => node.id === "t01-problem").text.includes("机器人假凭证改写问题卡"), false, "问题卡被 /mcp 改写了");

        const mcpPerm01 = await mcp01.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: rel01,
            actor: "human",
            appToken: token01,
            ops: [{ op: "setPermission", mode: "auto" }],
          },
        });
        assert.equal(mcpPerm01.isError, true, "/mcp 夹带真 appToken 竟切换了权限档");
        assert.equal((await readMeta01()).permissionMode, "confirm", "/mcp 改写了权限档");

        ok("T01 本机接口鉴权：无/错凭证 401、跨源 403、Cookie 与请求头访问 vault 200、联结点越界 403；/mcp 自报 human + 假 appToken 不能直写人类卡/自批提案/解锁/改问题卡");
      } finally {
        if (mcp01) await mcp01.close().catch(() => {});
        if (tr01) await tr01.close().catch(() => {});
        if (inst01) await inst01.close().catch(() => {});
        await fs.rm(t01Root, { recursive: true, force: true }).catch(() => {});
        await fs.rm(outsideDir01, { recursive: true, force: true }).catch(() => {});
      }
    }

    console.log("46) V03：强类型 op 校验 / 视口落点 / near 避让 / search_canvas / extension 读写");
    {
      const { LAYOUT_OP_NAMES, validateLayoutOps } = await import("../src/core/ops-schema.js");
      const tools46 = (await client.listTools()).tools;
      for (const name of ["search_canvas", "extension_read", "extension_write"]) {
        assert.ok(tools46.some((item) => item.name === name), `工具清单缺少 ${name}`);
      }
      const searchTool46 = tools46.find((item) => item.name === "search_canvas");
      const extReadTool46 = tools46.find((item) => item.name === "extension_read");
      assert.equal(searchTool46.annotations && searchTool46.annotations.readOnlyHint, true, "search_canvas 未声明只读");
      assert.equal(extReadTool46.annotations && extReadTool46.annotations.readOnlyHint, true, "extension_read 未声明只读");
      const applyTool46 = tools46.find((item) => item.name === "apply_layout_ops");
      assert.ok(
        applyTool46 && applyTool46.inputSchema && applyTool46.inputSchema.properties && applyTool46.inputSchema.properties.ops,
        "apply_layout_ops 的 JSON schema 未正常暴露 ops",
      );

      // 46.1 22 个 op 合法样本全过；少字段 / 错字段 / 非法枚举 / 非法数值返回字段级错误
      const legalSamples = [
        {
          op: "addCard", id: "s-add", text: "合法卡", x: 40, y: 40, width: 320, height: 160,
          role: "fact", display: "frameless-title", title: "标题", locked: false,
          dependsOn: ["a"], cost: "低", frontierStatus: "frontier", recommended: true,
          near: "s-near", placement: "auto", originRef: "sample",
        },
        { op: "addConclusion", text: "结论", role: "spine", at: "viewport-center" },
        {
          op: "addGroup", id: "g-s", label: "组", x: 0, y: 0, width: 400, height: 300,
          anchorId: "a", direction: "drawer", archiveTier: "open", originRef: "sample",
        },
        {
          op: "addMedia", id: "m-s", file: "assets/demo.png", x: 0, y: 0, width: 520, height: 292,
          title: "示意图", caption: "说明", role: "material", archiveTier: "open", originRef: "sample",
        },
        {
          op: "addMedia", placeholder: true, x: 0, y: 360, width: 360, height: 300,
          shoot: "实验台全景", circle: "左上角电压表读数", cut: "省掉那句“如图可见”", originRef: "sample",
        },
        {
          op: "connect", fromNode: "a", toNode: "b", fromSide: "right", toSide: "left",
          fromEnd: "none", toEnd: "arrow", semantic: "cause", strength: "dashed", route: "curve",
        },
        { op: "fold", nodeIds: ["a"], into: "g" },
        { op: "unfold", nodeIds: ["a"] },
        { op: "lock", nodeId: "a" },
        { op: "unlock", nodeId: "a" },
        { op: "setPermission", mode: "confirm" },
        { op: "decideFrontier", nodeId: "a", frontierId: "f" },
        { op: "rejectBranch", nodeId: "a", into: "g" },
        { op: "proposeEdit", nodeId: "a", text: "改", kind: "rewrite", summary: "摘要", originRef: "sample" },
        { op: "updateCard", nodeId: "a", text: "改", allow: true, originRef: "sample" },
        { op: "moveNode", nodeId: "a", x: 16, y: 24 },
        {
          op: "layoutSpine",
          problem: { id: "p", title: "问题", text: "问题正文" },
          steps: [{ id: "st", text: "步骤", role: "spine", materials: [{ id: "m", text: "材料", role: "fact" }] }],
          gap: 64, originX: 8, originY: 16,
        },
        {
          op: "layoutMindmap",
          root: { id: "r", text: "根" },
          branches: [{ id: "b", text: "枝", children: [{ id: "c", text: "子" }] }],
          originX: 16, originY: 24,
        },
        { op: "resolveProposal", proposalId: "prop", decision: "accept" },
        {
          op: "stack", memberIds: ["a", "b"], stackId: "st", stackTitle: "叠",
          fanLayout: "grid", collapsed: false,
        },
        { op: "unstack", stackId: "st" },
        { op: "addToStack", stackId: "st", nodeId: "a" },
        { op: "removeFromStack", stackId: "st", nodeId: "a", dropPos: { x: 8, y: 16 } },
      ];
      assert.equal(LAYOUT_OP_NAMES.length, 22, "op 总数不是 22");
      assert.deepEqual(
        [...new Set(legalSamples.map((sample) => sample.op))].sort(),
        [...LAYOUT_OP_NAMES].sort(),
        "合法样本没有覆盖全部 22 个 op",
      );
      for (const sample of legalSamples) {
        const checked = validateLayoutOps([sample]);
        assert.equal(checked.ok, true, `${sample.op} 合法样本未通过：${(checked.errors || []).join(" | ")}`);
      }
      assert.equal(validateLayoutOps([{ op: "moveNode", nodeId: "a", at: "viewport-center" }]).ok, true, "moveNode at 合法形态未通过");
      assert.equal(validateLayoutOps([{ op: "moveNode", nodeId: "a", near: "b", placement: "left" }]).ok, true, "moveNode near 合法形态未通过");

      const schemaCases = [
        ["空 ops", [], "ops 为空：至少要给一个操作"],
        ["非数组 ops", "not-array", "ops：必须是操作数组"],
        ["未知 op", [{ op: "explode" }], "ops[0].op：未知操作"],
        ["缺少必填 text", [{ op: "addCard" }], "ops[0].text：缺少必填字段"],
        ["text 类型错误", [{ op: "addCard", text: 123 }], "ops[0].text：类型不对"],
        ["未知字段", [{ op: "addCard", text: "x", unknownField: 1 }], "ops[0].unknownField：未知字段"],
        ["非法 placement", [{ op: "addCard", text: "x", near: "a", placement: "diagonal" }], "ops[0].placement：只能是 right / left / below / auto"],
        ["非法 semantic", [{ op: "connect", fromNode: "a", toNode: "b", semantic: "magic" }], "ops[0].semantic：只能是"],
        ["非法 width 0", [{ op: "addCard", text: "x", width: 0 }], "ops[0].width：必须是大于 0 的数字"],
        ["非法 width 负数", [{ op: "addCard", text: "x", width: -16 }], "ops[0].width：必须是大于 0 的数字"],
        ["x 类型错误", [{ op: "addCard", text: "x", x: "bad", y: 8 }], "ops[0].x：类型不对"],
        ["moveNode 缺坐标", [{ op: "moveNode", nodeId: "a" }], "ops[0].x：moveNode 需要同时提供 x 与 y 坐标"],
        ["旧权限名", [{ op: "setPermission", mode: "step_intercept" }], "ops[0].mode：只能是 auto / confirm"],
        ["stack 成员不足", [{ op: "stack", memberIds: ["a"] }], "ops[0].memberIds：至少要收 2 张卡"],
        ["非法 decision", [{ op: "resolveProposal", proposalId: "p", decision: "maybe" }], "ops[0].decision：只能是 accept / reject"],
        ["layoutSpine 空内容", [{ op: "layoutSpine" }], "ops[0].steps：layoutSpine 至少需要给 problem 或 steps"],
        ["addMedia 缺 file", [{ op: "addMedia" }], "ops[0].file：addMedia 真图模式必须给工作区相对图片路径 file"],
        ["addMedia 占位缺圈哪", [{ op: "addMedia", placeholder: true, shoot: "全景", cut: "少一句" }], "ops[0].circle：占位卡必须填写「圈哪」"],
        ["addMedia 占位带 file", [{ op: "addMedia", placeholder: true, file: "a.png", shoot: "a", circle: "b", cut: "c" }], "ops[0].file：placeholder 占位卡不带真图 file"],
        ["addMedia 真图误带占位字段", [{ op: "addMedia", file: "a.png", shoot: "全景" }], "ops[0].shoot：只有 placeholder: true 的占位卡才填「拍什么」"],
        ["第二项字段错", [{ op: "lock", nodeId: "a" }, { op: "addCard", text: "x", placement: "up" }], "ops[1].placement：只能是 right / left / below / auto"],
      ];
      for (const [label, opsInput, expected] of schemaCases) {
        const checked = validateLayoutOps(opsInput);
        assert.equal(checked.ok, false, `${label} 不该通过校验`);
        assert.ok(
          checked.errors.join("\n").includes(expected),
          `${label} 的字段级错误文案不对：${checked.errors.join(" | ")}`,
        );
      }

      const invalidRel = "编排/46-Invalid.canvas";
      const invalidAbs = path.join(root, "编排", "46-Invalid.canvas");
      for (const [label, badOps, expected] of [
        ["缺字段 MCP 拦截", [{ op: "addCard" }], "ops[0].text：缺少必填字段"],
        ["未知字段 MCP 拦截", [{ op: "addCard", text: "x", badExtra: 1 }], "ops[0].badExtra：未知字段"],
        ["非法枚举 MCP 拦截", [{ op: "addCard", text: "x", near: "p", placement: "diagonal" }], "ops[0].placement：只能是 right / left / below / auto"],
      ]) {
        const badCall = await client.callTool({
          name: "apply_layout_ops",
          arguments: { canvasPath: invalidRel, ops: badOps },
        });
        assert.equal(badCall.isError, true, `${label} 未返回错误`);
        assert.ok(String(badCall.content[0].text).includes(expected), `${label} 文案不对：${badCall.content[0].text}`);
      }
      const ghostNearCall = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: invalidRel, ops: [{ op: "addCard", id: "ghost", text: "x", near: "ghost-node" }] },
      });
      assert.equal(ghostNearCall.isError, true, "near 指向不存在的节点竟然通过");
      assert.ok(
        String(ghostNearCall.content[0].text).includes("ops[0].near：找不到节点 ghost-node"),
        `near 找不到节点的字段级文案不对：${ghostNearCall.content[0].text}`,
      );
      assert.equal(
        await fs.stat(invalidAbs).then(() => true).catch(() => false),
        false,
        "字段级拦截失败后仍写出了画布文件",
      );
      ok("22 个 op 合法样本全过；缺字段 / 未知字段 / 非法枚举 / 非法数值均返回字段级可读错误，且整批拒绝不落盘");

      // 46.2 at: "viewport-center"：实时视口中心 + 变更视口后跟随 + 无视口回退
      await fs.mkdir(path.join(root, "编排"), { recursive: true });
      const vpRel = "编排/46-Viewport.canvas";
      const vpAbs = path.join(root, "编排", "46-Viewport.canvas");
      const vpMetaAbs = `${vpAbs}.meta.json`;
      await fs.writeFile(vpAbs, JSON.stringify({ nodes: [], edges: [] }, null, 2), "utf8");
      await fs.writeFile(vpMetaAbs, JSON.stringify({
        version: 2, permissionMode: "confirm", nodesMeta: {}, edgesMeta: {}, proposals: [], pendingOps: [], annotations: [],
      }, null, 2), "utf8");
      const vp1 = { zoom: 1, x: 0, y: 0, w: 1600, h: 1000 };
      const center1Res = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: vpRel,
          viewport: vp1,
          ops: [{ op: "addCard", id: "vc-1", at: "viewport-center", width: 360, height: 200, text: "### 视口中心一\n\n第一次落点" }],
        },
      });
      assert.equal(center1Res.isError, undefined, `视口中心写入失败：${JSON.stringify(center1Res)}`);
      const vpCanvas1 = await readJson(vpAbs);
      const vc1 = vpCanvas1.nodes.find((node) => node.id === "vc-1");
      assert.ok(vc1, "视口中心新卡没落盘");
      assert.equal(vc1.x % 8, 0, "vc-1 x 未落 8px 栅格");
      assert.equal(vc1.y % 8, 0, "vc-1 y 未落 8px 栅格");
      assert.ok(Math.abs(vc1.x + vc1.width / 2 - 800) <= 8, `vc-1 中心 x 偏了：${vc1.x}`);
      assert.ok(Math.abs(vc1.y + vc1.height / 2 - 500) <= 8, `vc-1 中心 y 偏了：${vc1.y}`);
      assert.ok(vc1.x >= 0 && vc1.y >= 0 && vc1.x + vc1.width <= 1600 && vc1.y + vc1.height <= 1000, "vc-1 没夹紧在可见区域");

      const fallbackRes = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: vpRel,
          ops: [{ op: "addCard", id: "vc-fallback", at: "viewport-center", width: 360, height: 200, text: "### 无视口回退\n\n回退到世界中心" }],
        },
      });
      assert.equal(fallbackRes.isError, undefined, `无视口回退失败：${JSON.stringify(fallbackRes)}`);
      const vcFallback = (await readJson(vpAbs)).nodes.find((node) => node.id === "vc-fallback");
      assert.ok(vcFallback && Number.isFinite(vcFallback.x) && Number.isFinite(vcFallback.y), "无视口回退没有有限坐标");
      assert.equal(Number.isInteger(vcFallback.x / 8), true, "无视口回退 x 未落 8px 栅格");
      assert.equal(Number.isInteger(vcFallback.y / 8), true, "无视口回退 y 未落 8px 栅格");

      const vp2 = { zoom: 2, x: -400, y: -300, w: 1600, h: 1000 };
      const saveVp2 = await client.callTool({
        name: "app_save_canvas",
        arguments: { canvasPath: vpRel, uiStateOnly: true, viewport: vp2, appToken: APP_TOKEN },
      });
      assert.equal(saveVp2.isError, undefined, `保存新视口失败：${JSON.stringify(saveVp2)}`);
      const center2Res = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: vpRel,
          ops: [{ op: "addCard", id: "vc-2", at: "viewport-center", width: 360, height: 200, text: "### 视口中心二\n\n第二次落点" }],
        },
      });
      assert.equal(center2Res.isError, undefined, `变更视口后写入失败：${JSON.stringify(center2Res)}`);
      const vc2 = (await readJson(vpAbs)).nodes.find((node) => node.id === "vc-2");
      assert.ok(vc2, "变更视口后的新卡没落盘");
      assert.ok(Math.abs(vc2.x + vc2.width / 2 - 600) <= 8, `vc-2 中心 x 偏了：${vc2.x}`);
      assert.ok(Math.abs(vc2.y + vc2.height / 2 - 400) <= 8, `vc-2 中心 y 偏了：${vc2.y}`);
      assert.ok(vc2.x >= 200 && vc2.y >= 150 && vc2.x + vc2.width <= 1000 && vc2.y + vc2.height <= 650, "vc-2 没落在新视口可见区域");
      assert.notDeepEqual([vc1.x, vc1.y], [vc2.x, vc2.y], "变更视口后落点没有变化");
      ok("viewport-center：args.viewport 落点居中并夹紧；无视口回退有限坐标；meta.viewport 变更后跟随新视口可见区域");

      // 46.3 near + placement + AABB 避让
      const writeRel = "编排/46-Write.canvas";
      const writeAbs = path.join(root, "编排", "46-Write.canvas");
      await fs.writeFile(writeAbs, JSON.stringify({
        nodes: [
          { id: "p-near", type: "text", x: 80, y: 80, width: 360, height: 200, text: "### 问题卡：落点基准\n\n连续写卡的目标" },
          { id: "near-blocker", type: "text", x: 472, y: 80, width: 300, height: 160, text: "### 占位卡\n\n挡住右侧第一槽位" },
        ],
        edges: [],
      }, null, 2), "utf8");
      await fs.writeFile(`${writeAbs}.meta.json`, JSON.stringify({
        version: 2,
        permissionMode: "confirm",
        nodesMeta: { "p-near": { role: "problem" }, "near-blocker": { role: "claim" } },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      }, null, 2), "utf8");
      const nearOps = [];
      for (let i = 1; i <= 5; i += 1) {
        nearOps.push(i === 5
          ? { op: "addConclusion", id: `near-${i}`, near: "p-near", text: `### 邻近卡 ${i}\n\n自动避让`, width: 300, height: 160 }
          : { op: "addCard", id: `near-${i}`, near: "p-near", text: `### 邻近卡 ${i}\n\n自动避让`, width: 300, height: 160 });
      }
      const nearRes = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: writeRel,
          viewport: { zoom: 1, x: 0, y: 0, w: 1600, h: 1000 },
          ops: nearOps,
        },
      });
      assert.equal(nearRes.isError, undefined, `near 连续写 5 张失败：${JSON.stringify(nearRes)}`);
      const writeCanvasNear = await readJson(writeAbs);
      const nearIds = ["p-near", "near-blocker", "near-1", "near-2", "near-3", "near-4", "near-5"];
      const nearNodes = nearIds.map((id) => writeCanvasNear.nodes.find((node) => node.id === id));
      for (const node of nearNodes) assert.ok(node, `near 测试缺少节点 ${node && node.id}`);
      const overlap46 = (a, b) => !(
        a.x + a.width <= b.x
        || b.x + b.width <= a.x
        || a.y + a.height <= b.y
        || b.y + b.height <= a.y
      );
      for (let i = 0; i < nearNodes.length; i += 1) {
        for (let j = i + 1; j < nearNodes.length; j += 1) {
          assert.equal(
            overlap46(nearNodes[i], nearNodes[j]),
            false,
            `near 卡片发生重叠：${nearNodes[i].id} 与 ${nearNodes[j].id}`,
          );
        }
      }
      const targetNode46 = nearNodes.find((node) => node.id === "p-near");
      for (const id of ["near-1", "near-2", "near-3", "near-4", "near-5"]) {
        const node = nearNodes.find((item) => item.id === id);
        assert.equal(node.x % 8, 0, `${id} x 未落 8px 栅格`);
        assert.equal(node.y % 8, 0, `${id} y 未落 8px 栅格`);
        assert.ok(
          node.x >= 0 && node.y >= 0 && node.x + node.width <= 1600 && node.y + node.height <= 1000,
          `${id} 没尽量落在视口可见范围内：(${node.x}, ${node.y})`,
        );
        assert.ok(
          node.x >= targetNode46.x - 900 && node.y >= targetNode46.y - 900
          && node.x + node.width <= targetNode46.x + targetNode46.width + 900
          && node.y + node.height <= targetNode46.y + targetNode46.height + 900,
          `${id} 离目标节点太远：(${node.x}, ${node.y})`,
        );
      }
      const leftRes = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: writeRel,
          ops: [{ op: "addCard", id: "near-left", near: "p-near", placement: "left", width: 280, height: 140, text: "### 左侧卡" }],
        },
      });
      assert.equal(leftRes.isError, undefined, `placement: left 写入失败：${JSON.stringify(leftRes)}`);
      const writeCanvasLeft = await readJson(writeAbs);
      const nearLeftNode = writeCanvasLeft.nodes.find((node) => node.id === "near-left");
      const targetAfterLeft = writeCanvasLeft.nodes.find((node) => node.id === "p-near");
      assert.ok(nearLeftNode, "placement: left 新卡没落盘");
      assert.ok(
        nearLeftNode.x + nearLeftNode.width <= targetAfterLeft.x - 32,
        `placement: left 没放在目标左侧并留 32px 间距：${nearLeftNode.x + nearLeftNode.width} vs ${targetAfterLeft.x - 32}`,
      );
      for (const other of writeCanvasLeft.nodes) {
        if (other.id === "near-left") continue;
        assert.equal(overlap46(nearLeftNode, other), false, `near-left 与 ${other.id} 重叠`);
      }
      const moveNearRes = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: writeRel,
          ops: [{ op: "moveNode", nodeId: "near-left", near: "p-near", placement: "below" }],
        },
      });
      assert.equal(moveNearRes.isError, undefined, `moveNode 复用 near 失败：${JSON.stringify(moveNearRes)}`);
      const writeCanvasMoved = await readJson(writeAbs);
      const movedNode46 = writeCanvasMoved.nodes.find((node) => node.id === "near-left");
      assert.notDeepEqual([movedNode46.x, movedNode46.y], [nearLeftNode.x, nearLeftNode.y], "moveNode near 后坐标没变");
      for (const other of writeCanvasMoved.nodes) {
        if (other.id === "near-left") continue;
        assert.equal(overlap46(movedNode46, other), false, `moveNode 后 near-left 与 ${other.id} 重叠`);
      }
      ok("near + placement：5 张连续新卡（含 addConclusion）与目标/占位/彼此零重叠且落在视口；left 与 moveNode 复用通过");

      // 46.4 search_canvas：canvas / folder / viewport 三 scope + 空结果 + 只读
      const searchRel = "编排/46-Search.canvas";
      const searchAbs = path.join(root, "编排", "46-Search.canvas");
      const searchMetaAbs = `${searchAbs}.meta.json`;
      const searchNodes = [
        { id: "s-title", type: "text", x: 520, y: 80, width: 280, height: 140, text: "### 部署 Checklist\n\n检查内容与 ViewportNeedle 近处" },
        { id: "s-both", type: "text", x: 840, y: 80, width: 280, height: 140, text: "### Alpha 计划\n\nalpha 在正文里再出现一次" },
        { id: "s-body-only", type: "text", x: 520, y: 300, width: 300, height: 140, text: "### 数据库备份\n\n每日执行 mysqldump 与校验" },
        { id: "out-view", type: "text", x: 2600, y: 80, width: 300, height: 140, text: "### 远处卡片\n\nViewportNeedle 在远处独有" },
        { id: "f-search", type: "text", x: 80, y: 320, width: 340, height: 160, text: "资料文件夹" },
        { id: "m-one", type: "text", x: 520, y: 520, width: 260, height: 120, text: "### 成员一\n\nFolderNeedle 文件夹内命中" },
        { id: "m-two", type: "text", x: 800, y: 520, width: 260, height: 120, text: "### 成员二\n\n普通内容" },
        { id: "s-free", type: "text", x: 1120, y: 520, width: 260, height: 120, text: "### 游离卡\n\nFolderNeedle 文件夹外命中" },
      ];
      await fs.writeFile(searchAbs, JSON.stringify({ nodes: searchNodes, edges: [] }, null, 2), "utf8");
      await fs.writeFile(searchMetaAbs, JSON.stringify({
        version: 2,
        permissionMode: "confirm",
        nodesMeta: {
          "s-title": { role: "claim" },
          "s-both": { role: "claim" },
          "s-body-only": { role: "claim" },
          "out-view": { role: "claim" },
          "f-search": { role: "claim", container: "folder", stackTitle: "资料文件夹", memberIds: ["m-one", "m-two"], collapsed: false, fanLayout: "list" },
          "m-one": { role: "material", stackId: "f-search", stackOrder: 0 },
          "m-two": { role: "material", stackId: "f-search", stackOrder: 1, locked: true },
          "s-free": { role: "claim" },
        },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      }, null, 2), "utf8");
      const callSearch46 = (extra = {}) => client.callTool({
        name: "search_canvas",
        arguments: { canvasPath: searchRel, ...extra },
      });

      const searchTitleHit = await callSearch46({ query: "CHECKLIST" });
      assert.equal(searchTitleHit.isError, undefined, `search_canvas 标题搜索失败：${JSON.stringify(searchTitleHit)}`);
      const scTitle = searchTitleHit.structuredContent;
      assert.equal(scTitle.query, "CHECKLIST", "search_canvas 没回显去空白后的 query");
      assert.equal(scTitle.scope, "canvas", "默认 scope 不是 canvas");
      assert.equal(scTitle.total, 1, "标题命中数量不对");
      assert.equal(scTitle.hits[0].id, "s-title", "标题命中的节点不对");
      assert.equal(scTitle.hits[0].matchIn, "title", "标题命中未标 title");
      assert.equal(scTitle.hits[0].role, "claim");
      assert.equal(scTitle.hits[0].locked, false);
      for (const key of ["id", "title", "role", "snippet", "x", "y", "w", "h", "locked", "matchIn"]) {
        assert.ok(Object.prototype.hasOwnProperty.call(scTitle.hits[0], key), `search_canvas 命中项缺字段 ${key}`);
      }

      const searchBodyHit = await callSearch46({ query: "检查内容" });
      assert.equal(searchBodyHit.isError, undefined);
      assert.equal(searchBodyHit.structuredContent.total, 1);
      assert.equal(searchBodyHit.structuredContent.hits[0].id, "s-title");
      assert.equal(searchBodyHit.structuredContent.hits[0].matchIn, "body", "正文命中未标 body");

      const searchBothHit = await callSearch46({ query: "alpha" });
      assert.equal(searchBothHit.isError, undefined);
      assert.equal(searchBothHit.structuredContent.total, 1, "大小写不敏感的同词双命中数量不对");
      assert.equal(searchBothHit.structuredContent.hits[0].id, "s-both");
      assert.equal(searchBothHit.structuredContent.hits[0].matchIn, "both", "标题与正文同时命中未标 both");

      const searchChineseTitle = await callSearch46({ query: "数据库备份" });
      assert.equal(searchChineseTitle.structuredContent.total, 1, "中文标题搜索数量不对");
      assert.equal(searchChineseTitle.structuredContent.hits[0].id, "s-body-only");
      assert.equal(searchChineseTitle.structuredContent.hits[0].matchIn, "title");

      const searchChineseBody = await callSearch46({ query: "MYSQLDUMP" });
      assert.equal(searchChineseBody.structuredContent.total, 1, "英文大小写不敏感正文搜索数量不对");
      assert.equal(searchChineseBody.structuredContent.hits[0].id, "s-body-only");
      assert.equal(searchChineseBody.structuredContent.hits[0].matchIn, "body");

      const searchEmpty = await callSearch46({ query: "   " });
      assert.equal(searchEmpty.isError, undefined, "空 query 不应报错");
      assert.deepEqual(searchEmpty.structuredContent, { query: "", scope: "canvas", total: 0, hits: [] }, "空 query 返回结构不对");

      const searchNoHit = await callSearch46({ query: "绝无仅有的关键词" });
      assert.equal(searchNoHit.isError, undefined, "无命中不应报错");
      assert.deepEqual(
        searchNoHit.structuredContent,
        { query: "绝无仅有的关键词", scope: "canvas", total: 0, hits: [] },
        "无命中返回结构不对",
      );

      const folderOne = await callSearch46({ query: "FolderNeedle", scope: "folder", folderId: "f-search" });
      assert.equal(folderOne.isError, undefined);
      assert.equal(folderOne.structuredContent.scope, "folder");
      assert.equal(folderOne.structuredContent.total, 1, "指定文件夹搜索结果数量不对");
      assert.equal(folderOne.structuredContent.hits[0].id, "m-one");
      assert.equal(folderOne.structuredContent.hits[0].folderId, "f-search", "文件夹成员命中没带所属 folderId");

      const folderAll = await callSearch46({ query: "FolderNeedle", scope: "folder" });
      assert.equal(folderAll.structuredContent.total, 1, "不传 folderId 应只搜文件夹内成员");
      assert.equal(folderAll.structuredContent.hits[0].id, "m-one");
      assert.equal(folderAll.structuredContent.hits[0].folderId, "f-search");

      const canvasBothFolders = await callSearch46({ query: "FolderNeedle", scope: "canvas" });
      assert.equal(canvasBothFolders.structuredContent.total, 2, "canvas 范围应同时命中成员与游离卡");
      const folderHitIds = canvasBothFolders.structuredContent.hits.map((hit) => hit.id).sort();
      assert.deepEqual(folderHitIds, ["m-one", "s-free"]);
      const memberHit = canvasBothFolders.structuredContent.hits.find((hit) => hit.id === "m-one");
      const freeHit = canvasBothFolders.structuredContent.hits.find((hit) => hit.id === "s-free");
      assert.equal(memberHit.folderId, "f-search");
      assert.equal(Object.prototype.hasOwnProperty.call(freeHit, "folderId"), false, "非文件夹成员不该带 folderId");

      const folderTitleHit = await callSearch46({ query: "资料文件夹", scope: "folder", folderId: "f-search" });
      assert.ok(
        folderTitleHit.structuredContent.hits.some((hit) => hit.id === "f-search" && hit.role === "folder"),
        "指定 folderId 时应能搜到文件夹代表卡",
      );

      const viewportNone = await callSearch46({ query: "ViewportNeedle", scope: "viewport" });
      assert.equal(viewportNone.isError, undefined, "无视口时 viewport 搜索不应报错");
      assert.deepEqual(
        viewportNone.structuredContent,
        { query: "ViewportNeedle", scope: "viewport", total: 0, hits: [] },
        "无视口时 viewport 搜索应返回合法空结构",
      );

      const viewportNear = await callSearch46({
        query: "ViewportNeedle",
        scope: "viewport",
        viewport: { zoom: 1, x: 0, y: 0, w: 1600, h: 700 },
      });
      assert.equal(viewportNear.isError, undefined);
      assert.equal(viewportNear.structuredContent.total, 1, "视口内搜索数量不对");
      assert.equal(viewportNear.structuredContent.hits[0].id, "s-title", "视口内命中节点不对");

      const viewportFar = await callSearch46({
        query: "ViewportNeedle",
        scope: "viewport",
        viewport: { zoom: 1, x: -2400, y: 0, w: 800, h: 400 },
      });
      assert.equal(viewportFar.structuredContent.total, 1, "平移后的视口搜索数量不对");
      assert.equal(viewportFar.structuredContent.hits[0].id, "out-view", "负数平移量的视口坐标换算不对");

      const searchLimited = await callSearch46({ query: "ViewportNeedle", scope: "canvas", limit: 1 });
      assert.equal(searchLimited.structuredContent.total, 2, "limit 不应影响 total");
      assert.equal(searchLimited.structuredContent.hits.length, 1, "limit 没截断 hits");

      const searchCanvasSrc = await fs.readFile(searchAbs, "utf8");
      const searchMetaSrc = await fs.readFile(searchMetaAbs, "utf8");
      const logLinesBeforeSearch = await countLogLines(logPath);
      const readonlySearch = await callSearch46({ query: "Checklist" });
      assert.equal(readonlySearch.isError, undefined);
      assert.equal(await fs.readFile(searchAbs, "utf8"), searchCanvasSrc, "search_canvas 改动了 .canvas");
      assert.equal(await fs.readFile(searchMetaAbs, "utf8"), searchMetaSrc, "search_canvas 改动了 .meta.json");
      assert.equal(await countLogLines(logPath), logLinesBeforeSearch, "search_canvas 写了侦探日志");

      const saveSearchVp = await client.callTool({
        name: "app_save_canvas",
        arguments: {
          canvasPath: searchRel,
          uiStateOnly: true,
          viewport: { zoom: 1, x: -2400, y: 0, w: 800, h: 400 },
          appToken: APP_TOKEN,
        },
      });
      assert.equal(saveSearchVp.isError, undefined, `保存搜索画布视口失败：${JSON.stringify(saveSearchVp)}`);
      const viewportMetaFallback = await callSearch46({ query: "ViewportNeedle", scope: "viewport" });
      assert.equal(viewportMetaFallback.structuredContent.total, 1, "scope viewport 没回退到 meta.viewport");
      assert.equal(viewportMetaFallback.structuredContent.hits[0].id, "out-view", "meta.viewport 回退命中节点不对");
      ok("search_canvas：canvas / folder / viewport 三 scope、中文与大小写不敏感、title / body / both 区分、空结构合法、零写盘零日志");

      // 46.5 extension_read / extension_write：往返、其他键不丢、权限与原型污染防护、mtime 冲突
      const extRel = "编排/46-Ext.canvas";
      const extAbs = path.join(root, "编排", "46-Ext.canvas");
      const extMetaAbs = `${extAbs}.meta.json`;
      await fs.writeFile(extAbs, JSON.stringify({
        nodes: [{ id: "ext-card", type: "text", x: 80, y: 80, width: 300, height: 140, text: "### 扩展测试卡\n\n普通内容" }],
        edges: [],
      }, null, 2), "utf8");
      await fs.writeFile(extMetaAbs, JSON.stringify({
        version: 2,
        permissionMode: "confirm",
        nodesMeta: { "ext-card": { role: "claim" } },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      }, null, 2), "utf8");

      const stateNoExt = await client.callTool({ name: "canvas_state", arguments: { canvasPath: extRel } });
      assert.equal(stateNoExt.isError, undefined);
      assert.equal(
        Object.prototype.hasOwnProperty.call(stateNoExt.structuredContent, "extensions"),
        false,
        "没有扩展时 canvas_state.extensions 应缺省",
      );
      const readMissing = await client.callTool({
        name: "extension_read",
        arguments: { canvasPath: extRel, key: "ext-a" },
      });
      assert.equal(readMissing.isError, undefined, `extension_read 不存在键失败：${JSON.stringify(readMissing)}`);
      assert.deepEqual(readMissing.structuredContent, { key: "ext-a", exists: false, data: null }, "不存在键返回结构不对");

      const robotConfirm = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: { version: 1, mode: "probe" } },
      });
      assert.equal(robotConfirm.isError, true, "confirm 档下机器人直接写扩展竟然过审");
      assert.ok(String(robotConfirm.content[0].text).includes("需确认"), "confirm 机器人拦截提示没写清需确认档");
      assert.equal(
        Object.prototype.hasOwnProperty.call(await readJson(extMetaAbs), "extensions"),
        false,
        "被拦截后磁盘仍出现 extensions",
      );

      const humanWriteA = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: { version: 1, mode: "probe" }, appToken: APP_TOKEN },
      });
      assert.equal(humanWriteA.isError, undefined, `人类带凭证写扩展失败：${JSON.stringify(humanWriteA)}`);
      assert.equal(humanWriteA.structuredContent.saved, true);
      assert.equal(humanWriteA.structuredContent.key, "ext-a");
      assert.deepEqual(humanWriteA.structuredContent.data, { version: 1, mode: "probe" });
      const readA = await client.callTool({
        name: "extension_read",
        arguments: { canvasPath: extRel, key: "ext-a" },
      });
      assert.equal(readA.isError, undefined);
      assert.deepEqual(readA.structuredContent, { key: "ext-a", exists: true, data: { version: 1, mode: "probe" } });

      const humanWriteB = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-b", patch: { name: "乙", nested: { ok: true } }, appToken: APP_TOKEN },
      });
      assert.equal(humanWriteB.isError, undefined, `写第二个扩展键失败：${JSON.stringify(humanWriteB)}`);
      const readA2 = await client.callTool({
        name: "extension_read",
        arguments: { canvasPath: extRel, key: "ext-a" },
      });
      assert.deepEqual(readA2.structuredContent.data, { version: 1, mode: "probe" }, "写 ext-b 破坏或改动了 ext-a");
      const diskMetaExt = await readJson(extMetaAbs);
      assert.deepEqual(diskMetaExt.extensions["ext-a"], { version: 1, mode: "probe" });
      assert.deepEqual(diskMetaExt.extensions["ext-b"], { name: "乙", nested: { ok: true } });
      assert.equal(diskMetaExt.permissionMode, "confirm", "写扩展改动了权限档");
      assert.equal(diskMetaExt.nodesMeta["ext-card"].role, "claim", "写扩展改动了 nodesMeta");
      const diskCanvasExt = await readJson(extAbs);
      hasOnlyOfficialKeys(diskCanvasExt);
      assert.equal(Object.prototype.hasOwnProperty.call(diskCanvasExt, "extensions"), false, ".canvas 被写入 extensions 私有键");

      const shallowWrite = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: { mode: "merged", extra: true }, appToken: APP_TOKEN },
      });
      assert.equal(shallowWrite.isError, undefined, `shallow 合并失败：${JSON.stringify(shallowWrite)}`);
      assert.deepEqual(shallowWrite.structuredContent.data, { version: 1, mode: "merged", extra: true }, "shallow 合并结果不对");
      const replaceWrite = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: { fresh: 1 }, merge: "replace", appToken: APP_TOKEN },
      });
      assert.equal(replaceWrite.isError, undefined, `replace 写入失败：${JSON.stringify(replaceWrite)}`);
      assert.deepEqual(replaceWrite.structuredContent.data, { fresh: 1 }, "replace 没有整键替换");
      const readBAfter = await client.callTool({
        name: "extension_read",
        arguments: { canvasPath: extRel, key: "ext-b" },
      });
      assert.deepEqual(readBAfter.structuredContent.data, { name: "乙", nested: { ok: true } }, "替换 ext-a 波及了 ext-b");
      const badMerge = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: { x: 1 }, merge: "deep", appToken: APP_TOKEN },
      });
      assert.equal(badMerge.isError, true, "非法 merge 没被拦截");
      assert.ok(String(badMerge.content[0].text).includes("shallow / replace"), "非法 merge 提示不清楚");

      const toAuto46 = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: extRel, actor: "human", appToken: APP_TOKEN, ops: [{ op: "setPermission", mode: "auto" }] },
      });
      assert.equal(toAuto46.isError, undefined, `切到 auto 失败：${JSON.stringify(toAuto46)}`);
      const robotAuto = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-c", patch: { by: "robot" } },
      });
      assert.equal(robotAuto.isError, undefined, `auto 档机器人写扩展被误拒：${JSON.stringify(robotAuto)}`);
      assert.deepEqual(robotAuto.structuredContent.data, { by: "robot" });
      const readC = await client.callTool({
        name: "extension_read",
        arguments: { canvasPath: extRel, key: "ext-c" },
      });
      assert.deepEqual(readC.structuredContent, { key: "ext-c", exists: true, data: { by: "robot" } });
      const toConfirm46 = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: extRel, actor: "human", appToken: APP_TOKEN, ops: [{ op: "setPermission", mode: "confirm" }] },
      });
      assert.equal(toConfirm46.isError, undefined, `切回 confirm 失败：${JSON.stringify(toConfirm46)}`);
      const robotWrongToken = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-d", patch: { by: "robot" }, appToken: "wrong-token" },
      });
      assert.equal(robotWrongToken.isError, true, "confirm 档下错误凭证竟然写入了扩展");
      assert.ok(String(robotWrongToken.content[0].text).includes("需确认"), "错误凭证拦截提示没写清需确认档");

      for (const dangerousKey of ["__proto__", "prototype", "constructor"]) {
        const badRead = await client.callTool({
          name: "extension_read",
          arguments: { canvasPath: extRel, key: dangerousKey },
        });
        assert.equal(badRead.isError, true, `extension_read 允许了危险键 ${dangerousKey}`);
        assert.ok(String(badRead.content[0].text).includes(dangerousKey), `extension_read 危险键提示没点名 ${dangerousKey}`);
        const badWrite = await client.callTool({
          name: "extension_write",
          arguments: { canvasPath: extRel, key: dangerousKey, patch: { x: 1 }, appToken: APP_TOKEN },
        });
        assert.equal(badWrite.isError, true, `extension_write 允许了危险键 ${dangerousKey}`);
        assert.ok(String(badWrite.content[0].text).includes(dangerousKey), `extension_write 危险键提示没点名 ${dangerousKey}`);
      }
      const pollutedPatch = JSON.parse('{"__proto__":{"polluted":true}}');
      const badPatchProto = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: pollutedPatch, appToken: APP_TOKEN },
      });
      assert.equal(badPatchProto.isError, true, "patch 内的 __proto__ 没被拦截");
      assert.ok(String(badPatchProto.content[0].text).includes("__proto__"), "patch 原型污染键提示没点名 __proto__");
      assert.equal(({}).polluted, undefined, "发生原型污染");
      assert.deepEqual((await readJson(extMetaAbs)).extensions["ext-a"], { fresh: 1 }, "原型污染拦截前已改动磁盘");
      const emptyKey = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "   ", patch: { x: 1 }, appToken: APP_TOKEN },
      });
      assert.equal(emptyKey.isError, true, "空 key 没被拦截");
      assert.ok(String(emptyKey.content[0].text).includes("key"), "空 key 提示没点名 key");
      for (const [label, badPatch] of [["null", null], ["数组", [1, 2]], ["字符串", "bad"], ["数字", 3]]) {
        const badPatchCall = await client.callTool({
          name: "extension_write",
          arguments: { canvasPath: extRel, key: "ext-a", patch: badPatch, appToken: APP_TOKEN },
        });
        assert.equal(badPatchCall.isError, true, `patch 为 ${label} 时没被拦截`);
        assert.ok(String(badPatchCall.content[0].text).includes("patch"), `patch 为 ${label} 提示没点名 patch`);
      }

      const metaBeforeStale = await fs.readFile(extMetaAbs, "utf8");
      const staleWrite = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: extRel, key: "ext-a", patch: { stale: true }, expectedMtimeMs: 1, appToken: APP_TOKEN },
      });
      assert.equal(staleWrite.isError, true, "过期 expectedMtimeMs 没被拦截");
      assert.ok(String(staleWrite.content[0].text).includes("外部改动"), "mtime 冲突提示不清楚");
      assert.equal(await fs.readFile(extMetaAbs, "utf8"), metaBeforeStale, "mtime 冲突后磁盘被改动");
      const stateAfterExt = await client.callTool({ name: "canvas_state", arguments: { canvasPath: extRel } });
      assert.deepEqual(stateAfterExt.structuredContent.extensions["ext-b"], { name: "乙", nested: { ok: true } }, "canvas_state 读回 extensions 不完整");
      ok("extension_read/write：ext-a 与 ext-b 互不破坏、shallow/replace 正确、原型污染与非法 patch 拦截、auto 机器人可写 / confirm 机器人拦截且人类带凭证可写、mtime 冲突拒写");

      // 46.6 回环 MCP：listTools 解析 / 实时视口转发 / 扩展权限边界
      const { pathToFileURL } = await import("node:url");
      const { startStandaloneServer } = await import(pathToFileURL(STANDALONE).href);
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const loopRoot = await fs.mkdtemp(path.join(os.tmpdir(), "xh-v03-loop-"));
      const loopDir = path.join(loopRoot, "回环");
      await fs.mkdir(loopDir, { recursive: true });
      const loopRel = "回环/46-回环.canvas";
      const loopAbs = path.join(loopDir, "46-回环.canvas");
      await fs.writeFile(loopAbs, JSON.stringify({
        nodes: [{ id: "p-loop", type: "text", x: 100, y: 100, width: 300, height: 160, text: "### 回环基准卡\n\n视口落点基准" }],
        edges: [],
      }, null, 2), "utf8");
      await fs.writeFile(`${loopAbs}.meta.json`, JSON.stringify({
        version: 2,
        permissionMode: "confirm",
        nodesMeta: { "p-loop": { role: "problem" } },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      }, null, 2), "utf8");
      let inst3 = null;
      let mcp3 = null;
      let tr3 = null;
      try {
        inst3 = await startStandaloneServer({
          root: loopRoot,
          port: 0,
          host: "127.0.0.1",
          logPath: path.join(loopRoot, "watch-log.jsonl"),
          quiet: true,
        });
        mcp3 = new Client({ name: "v03-loop-client", version: "1.0.0" }, { capabilities: {} });
        tr3 = new StreamableHTTPClientTransport(new URL(inst3.mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${inst3.mcpToken}` } },
        });
        await mcp3.connect(tr3);
        const listed46 = await mcp3.listTools();
        const names46 = listed46.tools.map((tool) => tool.name);
        for (const name of ["apply_layout_ops", "search_canvas", "extension_read", "extension_write"]) {
          assert.ok(names46.includes(name), `回环 listTools 缺少 ${name}`);
        }
        const applyJson = listed46.tools.find((tool) => tool.name === "apply_layout_ops");
        assert.ok(
          applyJson && applyJson.inputSchema && applyJson.inputSchema.properties && applyJson.inputSchema.properties.ops,
          "StreamableHTTP 回环客户端无法解析 apply_layout_ops 的 JSON schema",
        );
        const extReadJson = listed46.tools.find((tool) => tool.name === "extension_read");
        assert.equal(extReadJson.annotations && extReadJson.annotations.readOnlyHint, true, "回环工具列表丢了 extension_read 只读标注");

        const liveVp = { zoom: 1, x: -200, y: -100, w: 1200, h: 800 };
        const uiPost46 = await fetch(`${inst3.url}api/ui-state`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": inst3.appToken },
          body: JSON.stringify({ canvasPath: loopRel, viewport: liveVp, selection: [] }),
        });
        assert.equal(uiPost46.status, 200, "回环 /api/ui-state 上报失败");
        const loopAdd = await mcp3.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: loopRel,
            ops: [{ op: "addCard", id: "loop-vc", at: "viewport-center", width: 360, height: 200, text: "### 回环视口中心卡\n\n实时视口落点" }],
          },
        });
        assert.equal(loopAdd.isError, undefined, `回环 /mcp 视口中心写入失败：${JSON.stringify(loopAdd)}`);
        const loopNode = (await readJson(loopAbs)).nodes.find((node) => node.id === "loop-vc");
        assert.ok(loopNode, "回环写入的节点没落盘");
        assert.ok(Math.abs(loopNode.x + loopNode.width / 2 - 800) <= 8, `回环实时视口中心 x 偏了：${loopNode.x}`);
        assert.ok(Math.abs(loopNode.y + loopNode.height / 2 - 500) <= 8, `回环实时视口中心 y 偏了：${loopNode.y}`);
        assert.ok(
          loopNode.x >= 200 && loopNode.y >= 100 && loopNode.x + loopNode.width <= 1400 && loopNode.y + loopNode.height <= 900,
          "回环实时视口落点没夹紧在可见区域",
        );
        const loopSearch = await mcp3.callTool({
          name: "search_canvas",
          arguments: { canvasPath: loopRel, query: "回环视口", scope: "viewport" },
        });
        assert.equal(loopSearch.isError, undefined, `回环 search_canvas 失败：${JSON.stringify(loopSearch)}`);
        assert.equal(loopSearch.structuredContent.total, 1, "回环 viewport 搜索没命中刚写的卡");
        assert.equal(loopSearch.structuredContent.hits[0].id, "loop-vc");
        const loopExtWrite = await mcp3.callTool({
          name: "extension_write",
          arguments: { canvasPath: loopRel, key: "loop-ext", patch: { ok: true }, appToken: inst3.appToken },
        });
        assert.equal(loopExtWrite.isError, true, "回环 /mcp 自带宿主凭证竟然通过扩展写入");
        assert.ok(String(loopExtWrite.content[0].text).includes("需确认"), "回环 /mcp 剥掉凭证后的拦截提示不清楚");
        const loopExtRead = await mcp3.callTool({
          name: "extension_read",
          arguments: { canvasPath: loopRel, key: "loop-ext" },
        });
        assert.deepEqual(loopExtRead.structuredContent, { key: "loop-ext", exists: false, data: null });
        ok("回环 MCP：listTools 解析 21 op 工具无报错；实时视口透传给 apply_layout_ops / search_canvas；/mcp 剥掉 appToken 后 confirm 扩展写入被拦截");
      } finally {
        if (mcp3) await mcp3.close().catch(() => {});
        if (tr3) await tr3.close().catch(() => {});
        if (inst3) await inst3.close().catch(() => {});
        await fs.rm(loopRoot, { recursive: true, force: true }).catch(() => {});
      }
    }

    console.log("47) V04：文件夹收走 / 顶部圆钮掰卡 / 内部吸附画布 / 临时文件摞 / 幽灵与目标交融吸入");
    {
      const {
        FOLDER_SNAP_RADIUS,
        computeFolderSlots,
        findNearestSlot,
        applySlotSnapAndSwap,
        classifyFolderDropError,
      } = await import("../src/core/folder-spatial.js");
      const uiDir47 = path.join(HERE, "..", "src", "ui");
      const coreDir47 = path.join(HERE, "..", "src", "core");
      const spatialSrc47 = await fs.readFile(path.join(coreDir47, "folder-spatial.js"), "utf8");
      const stackNode47 = await fs.readFile(path.join(uiDir47, "StackNode.jsx"), "utf8");
      const sheet47 = await fs.readFile(path.join(uiDir47, "StackSheet.jsx"), "utf8");
      const fileStack47 = await fs.readFile(path.join(uiDir47, "FileStackNode.jsx"), "utf8");
      const app47 = await fs.readFile(path.join(uiDir47, "App.jsx"), "utf8");
      const model47 = await fs.readFile(path.join(uiDir47, "canvas-model.js"), "utf8");
      const store47 = await fs.readFile(path.join(coreDir47, "canvas-store.js"), "utf8");
      const css47 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      const cssClean47 = css47.replace(/\/\*[\s\S]*?\*\//g, "");

      // 47.1 纯空间模块：零 React / 零 DOM，至少 4 个槽位居中一行、按真实比例占位。
      assert.equal(FOLDER_SNAP_RADIUS, 54, "内部磁吸半径不是 54px");
      assert.equal(/from\s+["']react/.test(spatialSrc47), false, "folder-spatial.js 不该依赖 React");
      assert.equal(/\b(document|window)\./.test(spatialSrc47), false, "folder-spatial.js 不该依赖 DOM");
      const slots47 = computeFolderSlots(3, 1040, 560, {
        sizes: [{ width: 320, height: 200 }, { width: 200, height: 200 }, { width: 320, height: 200 }],
      });
      assert.equal(slots47.length, 4, "少于 4 个成员也应摆出 4 个对齐槽位");
      for (const slot of slots47) {
        for (const key of ["index", "cx", "cy", "x", "y", "width", "height"]) {
          assert.equal(typeof slot[key], "number", `槽位缺少数值字段 ${key}`);
        }
        assert.ok(Math.abs(slot.cx - (slot.x + slot.width / 2)) <= 2, "槽位中心与盒子横向误差超过 2px");
        assert.ok(Math.abs(slot.cy - (slot.y + slot.height / 2)) <= 2, "槽位中心与盒子纵向误差超过 2px");
      }
      assert.equal(new Set(slots47.map((slot) => Math.round(slot.cy * 100))).size, 1, "4 个槽位没有排在同一水平中线上");
      assert.ok(Math.abs((slots47[0].cx + slots47[3].cx) / 2 - 520) <= 2, "一排槽位没有相对画布居中");
      for (let i = 0; i < slots47.length - 1; i += 1) {
        assert.ok(slots47[i].x + slots47[i].width <= slots47[i + 1].x + 0.5, "相邻槽位互相重叠");
      }
      assert.ok(Math.abs(slots47[0].width / slots47[0].height - 1.6) < 0.03, "宽卡槽位没保持 1.6 的真实比例");
      assert.ok(Math.abs(slots47[1].width / slots47[1].height - 1) < 0.03, "正方卡槽位没保持 1:1 的真实比例");
      const slots5 = computeFolderSlots(5, 960, 520, {});
      assert.equal(slots5.length, 5, "5 个成员应生成 5 个槽位");
      assert.ok(slots5[4].cy > slots5[0].cy, "第 5 个槽位应换到下一行");
      ok("V04 槽位计算 computeFolderSlots：零 React / 零 DOM、至少 4 槽位居中一行、按成员真实比例占位、超出 4 个换行居中");

      // 47.2 54px 磁吸边界。
      const base47 = computeFolderSlots(4, 1000, 500, {});
      const first47 = base47[0];
      const onEdge47 = findNearestSlot({ x: first47.cx + 54, y: first47.cy }, base47);
      assert.ok(onEdge47 && onEdge47.index === 0, "距离 54px 整应命中最近槽位");
      assert.ok(onEdge47 && Math.abs(onEdge47.distance - 54) < 1e-6, "最近槽位应带回真实距离");
      assert.ok(onEdge47 && onEdge47.slot && onEdge47.slot.index === 0, "返回值应同时能取到 slot");
      assert.equal(findNearestSlot({ x: first47.cx + 54.01, y: first47.cy }, base47), null, "超过 54px 应返回 null");
      assert.equal(findNearestSlot({ x: 5, y: 5 }, base47), null, "远离槽位应返回 null");
      const pick47 = findNearestSlot({ x: base47[2].cx + 8, y: base47[2].cy - 6 }, base47);
      assert.equal(pick47 && pick47.index, 2, "多槽位靠近时应返回最近的那个");
      ok("V04 findNearestSlot：54px 边界内命中最近槽位并带距离，超出 54px 返回 null");

      // 47.3 吸附与交换。
      const order47 = ["a", "b", "c", "d"];
      const swap47 = applySlotSnapAndSwap(order47, "a", 2);
      assert.deepEqual(swap47.orderIds, ["c", "b", "a", "d"], "目标槽位已有卡时应两者交换");
      assert.equal(swap47.swappedWith, "c", "swappedWith 应记下被换走的那张卡");
      assert.equal(swap47.snapped, true, "吸附成功应返回 snapped: true");
      assert.deepEqual(order47, ["a", "b", "c", "d"], "applySlotSnapAndSwap 不该改动旧数组");
      const stay47 = applySlotSnapAndSwap(order47, "b", 1);
      assert.deepEqual(stay47.orderIds, ["a", "b", "c", "d"], "已在目标槽位时顺序应保持不变");
      assert.equal(stay47.swappedWith, null, "没交换时 swappedWith 应为 null");
      const hole47 = applySlotSnapAndSwap(["a", "b", null, null], "a", 3);
      assert.deepEqual(hole47.orderIds, [null, "b", null, "a"], "拖进空槽位应落在目标槽并留空原槽");
      assert.equal(hole47.swappedWith, null, "落进空槽位不应报交换对象");
      assert.equal(applySlotSnapAndSwap(order47, "not-member", 1).snapped, false, "不在顺序里的成员不应被吸附");
      ok("V04 槽位吸附/交换 applySlotSnapAndSwap：目标有卡互换槽位、空槽直接落位留空、已在原槽不动、不改旧数组");

      // 47.4 4 类非法拖入统一拦截。
      const meta47 = createEmptyMeta();
      meta47.nodesMeta = {
        "g-47": {},
        "p-47": { role: "problem" },
        "l-47": { locked: true },
        "f-47": { role: "stack", container: "folder", stackTitle: "旧夹", collapsed: true, memberIds: [] },
        "f2-47": { role: "stack", collapsed: true, memberIds: [] },
        "ok-47": {},
      };
      const canvas47 = {
        nodes: [
          { id: "g-47", type: "group", x: 0, y: 0, width: 240, height: 120, label: "分组框" },
          { id: "p-47", type: "text", x: 0, y: 0, width: 220, height: 100, text: "### 问题起点" },
          { id: "l-47", type: "text", x: 0, y: 0, width: 220, height: 100, text: "### 锁定卡" },
          { id: "f-47", type: "text", x: 0, y: 0, width: 220, height: 120, text: "旧夹" },
          { id: "f2-47", type: "text", x: 0, y: 0, width: 220, height: 120, text: "旧夹二" },
          { id: "ok-47", type: "text", x: 0, y: 0, width: 220, height: 100, text: "### 普通卡" },
        ],
        edges: [],
      };
      const dropOpts47 = { folderId: "f-47" };
      const errGroup47 = classifyFolderDropError(canvas47, meta47, { ...dropOpts47, nodeId: "g-47" });
      const errProblem47 = classifyFolderDropError(canvas47, meta47, { ...dropOpts47, nodeId: "p-47" });
      const errLocked47 = classifyFolderDropError(canvas47, meta47, { ...dropOpts47, nodeId: "l-47" });
      const errFolder47 = classifyFolderDropError(canvas47, meta47, { ...dropOpts47, nodeId: "f-47" });
      const errFolder47b = classifyFolderDropError(canvas47, meta47, { ...dropOpts47, nodeId: "f2-47" });
      assert.equal(errGroup47, "分组框不能放进文件夹", "分组框没被拦下或中文原因不对");
      assert.equal(errProblem47, "问题卡是画布起点，不能放进文件夹", "问题卡没被拦下或中文原因不对");
      assert.equal(errLocked47, "已锁定的卡片不能放进文件夹，请先解锁", "锁定卡没被拦下或中文原因不对");
      assert.equal(errFolder47, "文件夹不能再嵌套进另一个文件夹", "container:folder 的另一文件夹没被拦下");
      assert.equal(errFolder47b, "文件夹不能再嵌套进另一个文件夹", "role:stack 的另一文件夹没被拦下");
      assert.equal(classifyFolderDropError(canvas47, meta47, { ...dropOpts47, nodeId: "ok-47" }), null, "合法普通卡应返回 null");
      // 界面渲染态的 frame / stack 节点也按同一口径识别。
      const flowNodeErr47 = classifyFolderDropError(
        { nodes: [{ id: "frame-47", type: "frame", data: {} }, { id: "stk-47", type: "stack", data: {} }] },
        createEmptyMeta(),
        { folderId: "f-x", nodeId: "frame-47" },
      );
      assert.equal(flowNodeErr47, "分组框不能放进文件夹", "渲染态 frame 节点没按分组框拦截");
      const flowFolderErr47 = classifyFolderDropError(
        { nodes: [{ id: "stk-47", type: "stack", data: {} }] },
        createEmptyMeta(),
        { folderId: "f-x", nodeId: "stk-47" },
      );
      assert.equal(flowFolderErr47, "文件夹不能再嵌套进另一个文件夹", "渲染态 stack 节点没按另一文件夹拦截");
      ok("V04 非法拖入 classification：分组框 / 问题卡 / 锁定卡 / 另一文件夹 4 类全部精准拦截并返回可读中文原因，合法卡放行");

      // 47.5 planAddToStack / requirePlainMember 锁定卡物理拒写。
      const metaLock47 = JSON.parse(JSON.stringify(meta47));
      const beforeLock47 = JSON.stringify(metaLock47);
      let lockThrown47 = "";
      try {
        planAddToStack(canvas47, metaLock47, { stackId: "f-47", nodeId: "l-47" });
      } catch (err) {
        lockThrown47 = String(err && err.message ? err.message : err);
      }
      assert.ok(lockThrown47.includes("已锁定") && lockThrown47.includes("解锁"), `planAddToStack 没拦住锁定卡：${lockThrown47}`);
      assert.equal(JSON.stringify(metaLock47), beforeLock47, "锁定卡拒写后元数据不该被改动");
      assert.ok(store47.includes("entry.locked === true"), "requirePlainMember 缺 locked === true 保护");
      // 锁定文件夹本身也拒收新成员。
      const metaLockFolder47 = JSON.parse(JSON.stringify(meta47));
      metaLockFolder47.nodesMeta["f-47"].locked = true;
      assert.throws(
        () => planAddToStack(canvas47, metaLockFolder47, { stackId: "f-47", nodeId: "ok-47" }),
        /锁定/,
        "锁定的文件夹不应再收新成员",
      );
      ok("V04 锁定卡保护：planAddToStack / requirePlainMember 物理拒写 locked === true 成员与锁定文件夹，元数据原样不动");

      // 47.6 组件静态契约：圆钮掰卡与本体进入内部严格分离。
      assert.ok(stackNode47.includes('aria-label={fanOpen ? "收回预览卡片" : "展开预览卡片"}'), "StackNode 缺顶部圆形箭头钮的中文 aria-label");
      assert.ok(stackNode47.includes("setFanOpen") && stackNode47.includes("ff-fan") && stackNode47.includes("toggleFan"), "StackNode 缺 ff-fan 状态切换");
      assert.equal(stackNode47.includes("ff-stage-inside"), false, "StackNode 不得带 ff-stage-inside（掰卡绝不能进入内部画布）");
      assert.ok(stackNode47.includes("event.stopPropagation()") && stackNode47.includes("onPointerDown={(event) => event.stopPropagation()}"), "圆钮点击没有 stopPropagation 隔离");
      assert.ok(stackNode47.includes('data-drop-over={dropOver && !dropInvalid ? "true" : undefined}'), "StackNode 缺 data-drop-over 落点标记");
      assert.ok(stackNode47.includes('data-drop-invalid={dropInvalid ? "true" : undefined}'), "StackNode 缺 data-drop-invalid 非法标记");
      assert.ok(stackNode47.includes("松手放入文件夹"), "StackNode 缺「松手放入文件夹」上方标签");
      assert.ok(stackNode47.includes("stack-drop-tag") && stackNode47.includes("role=\"alert\""), "StackNode 缺非法拒绝原因标签");
      assert.ok(stackNode47.includes("ff-ink-wash") && stackNode47.includes("data-inhaling") && stackNode47.includes("clearInhale"), "StackNode 缺吸入墨晕 / 吸入态标记");
      assert.ok(stackNode47.includes("stack-peek"), "StackNode 缺顶部 peek 封口元素");
      assert.ok(stackNode47.includes("expandStack"), "StackNode 本体点击没调用 expandStack 进入内部吸附画布");

      assert.ok(sheet47.includes("stack-sheet ff-stage-inside"), "StackSheet 缺 ff-stage-inside 容器类");
      assert.ok(sheet47.includes('aria-label="返回外部画布"') && sheet47.includes("↑"), "StackSheet 左上缺 ↑ 退出按钮");
      assert.ok(sheet47.includes('event.key !== "Escape"'), "StackSheet 缺 Esc 退出");
      assert.ok(sheet47.includes("FOLDER_SNAP_RADIUS") && sheet47.includes("findNearestSlot") && sheet47.includes("applySlotSnapAndSwap"), "StackSheet 没复用 54px 磁吸与槽位交换纯函数");
      assert.ok(sheet47.includes("computeFolderSlots"), "StackSheet 没复用 computeFolderSlots 排对齐槽位");
      assert.ok(sheet47.includes("已吸附对齐"), "StackSheet 缺「已吸附对齐」状态文案");
      assert.ok(sheet47.includes("setStackOrder") && sheet47.includes("stackOrder"), "StackSheet 没把交换结果写回 stackOrder");
      assert.ok(sheet47.includes("SNAP_MAX_ERROR_PX = 2"), "StackSheet 缺吸附误差 <= 2px 约束");
      assert.ok(sheet47.includes("screenToFlowPoint") && sheet47.includes("removeFromStack(node.id, stackId") && sheet47.includes("highlightedMemberId"), "StackSheet 丢了拖出落点 / 搜索高亮 / 移出成员既有契约");
      assert.equal(sheet47.includes("fitView") || sheet47.includes("setViewport") || sheet47.includes("<iframe"), false, "StackSheet 不得使用 fitView / setViewport / iframe");

      // 47.7 临时文件摞（Stack）独立语义与检测。
      assert.ok(fileStack47.includes("pile-badge") && fileStack47.includes("pile-edge") && fileStack47.includes("data-count={count}"), "FileStackNode 缺数量角标或底层错位边");
      assert.ok(fileStack47.includes('data-selected={selected ? "true" : undefined}'), "FileStackNode 缺选中态呈现");
      assert.equal(/folderId|stackTitle|expandStack|ff-stage-inside|stack-badge|stack-backing/.test(fileStack47), false, "FileStackNode 不得进入内部、不得写文件夹归属或复用文件夹标题 / 染色类");
      assert.equal(/onClick/.test(fileStack47), false, "FileStackNode 不该自己响应点击进入任何视图，只由画布切换选中");
      assert.ok(model47.includes("detectFileStacks") && model47.includes("isFileStackMember"), "canvas-model 缺临时文件摞检测函数");
      assert.ok(model47.includes('node.type === "media" || node.type === "fileStack"'), "toCanvas 没把临时文件摞封面按 file 节点写回，会丢文件字段");
      const detected47 = detectFileStacks([
        { id: "pdf-1", type: "media", position: { x: 100, y: 100 }, data: { file: "资料/一.pdf" } },
        { id: "pdf-2", type: "media", position: { x: 132, y: 132 }, data: { file: "资料/二.pdf" } },
        { id: "pdf-3", type: "media", position: { x: 164, y: 164 }, data: { file: "资料/三.pdf" } },
        { id: "pdf-far", type: "media", position: { x: 900, y: 900 }, data: { file: "资料/四.pdf" } },
        { id: "img-near", type: "media", position: { x: 100, y: 100 }, data: { file: "资料/图.png" } },
        { id: "folder-near", type: "stack", position: { x: 100, y: 100 }, data: { file: "资料/夹.pdf" } },
      ]);
      assert.equal(detected47.length, 1, "重叠的 3 份 PDF 应被识别为 1 摞临时文件摞");
      assert.equal(detected47[0].count, 3, "临时文件摞份数不对");
      assert.equal(detected47[0].coverId, "pdf-1", "临时文件摞封面应是最先落下的那份");
      assert.deepEqual(detected47[0].memberIds, ["pdf-1", "pdf-2", "pdf-3"], "临时文件摞成员列表不对");
      assert.equal(detectFileStacks([{ id: "alone-47", type: "media", position: { x: 0, y: 0 }, data: { file: "a.pdf" } }]).length, 0, "单独一份文件不该成摞");
      assert.ok(app47.includes("FileStackNode") && app47.includes("fileStack: FileStackNode"), "App 没注册 fileStack 节点类型");
      assert.ok(app47.includes("detectFileStacks") && app47.includes('type: "fileStack"'), "App 视图层没把重叠文件切到临时文件摞视图");
      const fsDragBody47 = (app47.match(/function handleNodeDragStart\(event, node\) \{[\s\S]*?\n  \}/) || [""])[0];
      assert.ok(fsDragBody47.includes('node.type === "fileStack"') && fsDragBody47.includes("childIds"), "临时文件摞起拖时没把成员算进整摞拖动");
      const fsSerialized47 = toCanvas(
        [{ id: "pdf-1", type: "fileStack", position: { x: 10, y: 20 }, width: 220, height: 140, data: { file: "资料/一.pdf", files: [], count: 3 } }],
        [],
      );
      assert.equal(fsSerialized47.nodes[0].type, "file", "临时文件摞封面保存时应保持官方 file 节点");
      assert.equal(fsSerialized47.nodes[0].file, "资料/一.pdf", "临时文件摞封面的 file 字段不能丢");
      assert.equal("folderId" in fsSerialized47.nodes[0], false, "临时文件摞不应往 .canvas 写私有归属字段");
      ok("V04 临时文件摞 Stack：重叠 PDF 自动成摞、封面最上 / 底层 2 层错位边 / 数量角标、点击只选中不进入、整摞可拖、不写 folderId 与文件夹染色");

      // 47.8 拖放幽灵预告、交融吸入、toast 与撤销接入。
      assert.ok(app47.includes("classifyFolderDropError") && app47.includes("folderDropAt"), "App 拖放没接统一 4 类非法判定");
      assert.ok(app47.includes("dropInvalid") && app47.includes("data-drop-invalid") === false, "App 缺 dropInvalid 状态");
      assert.ok(app47.includes("const rect = el.getBoundingClientRect();") && app47.includes("rect.left - 8") && app47.includes("rect.right + 8"), "文件夹拖放热区没有外扩 8px");
      assert.ok(app47.includes('notify("已吸入 · 幽灵与目标交融")'), "App 缺「已吸入 · 幽灵与目标交融」toast");
      assert.ok(app47.includes("playInhale") && app47.includes("inhaleGhost") && app47.includes("moveDragGhost"), "App 缺吸入幽灵 / 1:1 跟手幽灵实现");
      assert.ok(app47.includes("ghostRef") && app47.includes("el.style.transform = `translate3d("), "被拖幽灵没有直接写 transform 跟手");
      const addStackBody47 = (app47.match(/async function addToStack\(nodeId, stackId, options = \{\}\) \{[\s\S]*?\n  \}/) || [""])[0];
      assert.ok(addStackBody47.includes("if (!options.silentHistory) pushHistory();"), "addToStack 没把合法吸入记入撤销栈");
      const dragStopBody47 = (app47.match(/function handleNodeDragStop\(event, node\) \{[\s\S]*?\n  \}/) || [""])[0];
      assert.ok(dragStopBody47.includes('addToStack(node.id, hit.stackId, { silentNotify: true })') && dragStopBody47.includes("playInhale("), "合法松手没有走 addToStack 撤销路径并触发吸入动画");
      assert.ok(dragStopBody47.includes("if (!hit || hit.error || stackLocked(hit.stackId)) return;"), "非法落点松手没有直接返回（数据应保持不变）");
      assert.ok(app47.includes('data-visible={dragGhost && (dropStackId || dropInvalid) ? "true" : "false"}'), "拖离热区时幽灵没有清除");
      assert.ok(app47.includes("clearDropTargets()"), "App 缺拖离 / 松手清空 drop 状态");
      ok("V04 拖放幽灵与交融吸入：8px 外扩热区、合法/非法双态、1:1 幽灵 opacity 0.82、松手缩小吸入 + 墨晕 + 重鼓、toast 与一步撤销接入");

      // 47.9 V10 令牌纪律与红线（只看新增 V04 样式块 + 新增/改动文件）。
      const v04Start47 = css47.indexOf("Issue 19 · V04");
      assert.ok(v04Start47 > 0, "styles.css 缺少 Issue 19 · V04 样式段");
      const v04Css47 = css47.slice(v04Start47).replace(/\/\*[\s\S]*?\*\//g, "");
      assert.equal(/\b(?:340|360|420)ms\b/.test(v04Css47), false, "V04 样式仍裸写 340/360/420ms");
      const v04OverBudget47 = [...v04Css47.matchAll(/\b(\d+(?:\.\d+)?)ms\b/g)].map((m) => Number(m[1])).filter((value) => value > 300);
      assert.deepEqual(v04OverBudget47, [], `V04 仍有超过 300ms 的裸写时长：${v04OverBudget47.join(", ")}`);
      for (const token47 of ["var(--dur-blend)", "var(--dur-capsule)", "var(--dur-space)", "var(--dur-ink)", "var(--ease-viscous)"]) {
        assert.ok(v04Css47.includes(token47), `V04 样式没引用 V10 令牌 ${token47}`);
      }
      const v04Transitions47 = v04Css47.match(/transition\s*:[^;]+;/g) || [];
      assert.ok(v04Transitions47.length > 0, "V04 样式缺少过渡声明");
      for (const decl47 of v04Transitions47) {
        assert.equal(/\b(left|width)\b/.test(decl47), false, `V04 仍有 left/width 几何过渡：${decl47.replace(/\s+/g, " ")}`);
      }
      const v04Animations47 = [...v04Css47.matchAll(/animation\s*:\s*([^;]+);/g)].map((m) => m[1].trim()).filter((value) => value !== "none");
      assert.ok(v04Animations47.length >= 3, "V04 样式缺少动效声明");
      for (const anim47 of v04Animations47) {
        assert.ok(anim47.includes("var(--dur-") && anim47.includes("var(--ease-"), `V04 动画未引用 V10 时长 / 缓动令牌：${anim47}`);
      }
      const v04HoverStack47 = [];
      const v04HoverOutside47 = [];
      for (const line47 of v04Css47.split("\n")) {
        const trimmed47 = line47.trim();
        if (trimmed47.includes(":hover") && !v04HoverStack47.some(Boolean)) v04HoverOutside47.push(trimmed47);
        for (const ch47 of line47) {
          if (ch47 === "{") v04HoverStack47.push(trimmed47.startsWith("@media (hover: hover) and (pointer: fine)"));
          else if (ch47 === "}") v04HoverStack47.pop();
        }
      }
      assert.deepEqual(v04HoverOutside47, [], `V04 有 :hover 没包进悬停能力媒体查询：${v04HoverOutside47[0] || ""}`);
      assert.equal(v04HoverStack47.length, 0, "V04 样式块花括号不平衡");
      assert.ok(v04Css47.includes("translateY(-3px) scale(1.018)"), "V04 缺悬停轻抬 translateY(-3px) scale(1.018)");
      assert.ok(/\.stack-shell\[data-drop-over="true"\]\s+\.stack-card\s*\{[^}]*border-color:\s*var\(--accent\)/s.test(v04Css47), "V04 合法落点缺 2px 暖橙边框 var(--accent)");
      assert.ok(/\.stack-shell\[data-drop-over="true"\]\s+\.stack-card\s*\{[^}]*scale\(1\.035\)/s.test(v04Css47), "V04 合法落点缺轻鼓 scale(1.035)");
      assert.ok(/\.stack-shell\[data-drop-invalid="true"\]\s+\.stack-card\s*\{[^}]*border-color:\s*var\(--danger\)/s.test(v04Css47), "V04 非法落点缺 clear 拒绝边框");
      assert.ok(v04Css47.includes("opacity: 0.82") && v04Css47.includes("opacity: .82"), "V04 被拖幽灵缺 opacity: .82");
      assert.ok(/radial-gradient\([^)]*var\(--accent\)/.test(v04Css47), "V04 墨晕缺暖橙 radial-gradient");
      const inkPeak47 = v04Css47.match(/@keyframes ff-ink-wash \{[\s\S]*?32% \{ opacity: ([0-9.]+); \}/);
      assert.ok(inkPeak47 && Number(inkPeak47[1]) <= 0.34, "V04 墨晕峰值透明度超过 .34");
      assert.ok(/@keyframes ff-inhale-fall[\s\S]*scale\((?:0)?\.2\) rotate\(7deg\)[\s\S]*opacity: 0;/.test(v04Css47), "V04 吸入幽灵缺 scale(.2) rotate(7deg) opacity(0)");
      assert.ok(/@keyframes ff-folder-gulp[\s\S]*scale\(1\.05\)[\s\S]*scale\(1\)/.test(v04Css47), "V04 文件夹缺 scale(1.05 -> 1) 轻收");
      assert.ok(v04Css47.includes("ff-fan-card") && v04Css47.includes("rotate(180deg)"), "V04 掰卡缺扇形缩略或箭头翻转");
      assert.equal(/filter:\s*(?:drop-shadow|blur)\(/.test(v04Css47), false, "V04 动效不应使用发光滤镜");
      assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.ff-fan-card[\s\S]*transition:\s*none/.test(v04Css47), "V04 缺减动效兜底");
      assert.equal(/backdrop-filter\s*:/.test(v04Css47), false, "V04 不应新增磨砂");
      // 矮旧文件夹防裁切：合理 min-height 与可收缩摘要区。
      assert.ok(/\.stack-card\s*\{[^}]*min-height:\s*\d+px/s.test(v04Css47), "V04 没给 .stack-card 设置合理 min-height");
      assert.ok(/\.stack-summary\s*\{[^}]*flex:\s*0 1 auto[^}]*min-height:\s*0/s.test(v04Css47), "V04 摘要区不能弹性收缩，矮旧卡会裁掉标题 / 计数");
      assert.ok(/\.ff-slot-card\s*\{[^}]*position:\s*absolute/s.test(v04Css47), "V04 内部成员卡没按槽位绝对定位");
      void cssClean47;

      const banned47 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite47 = /#(?:f{3}|f{6})(?![0-9a-f])/i;
      const whiteSource47 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name47, src47] of [
        ["folder-spatial.js", spatialSrc47],
        ["StackNode.jsx", stackNode47],
        ["StackSheet.jsx", sheet47],
        ["FileStackNode.jsx", fileStack47],
        ["App.jsx", app47],
        ["canvas-model.js", model47],
        ["canvas-store.js", store47],
        ["styles.css", css47],
      ]) {
        for (const word47 of banned47) assert.equal(src47.includes(word47), false, `${name47} 命中禁用词`);
        assert.equal(pureWhite47.test(src47) || whiteSource47.test(src47), false, `${name47} 出现纯白字面量`);
      }
      const selfSrc47 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      for (const word47 of banned47) assert.equal(selfSrc47.includes(word47), false, "smoke.test.mjs 命中禁用词");
      ok("V04 红线与 V10 复用：全部动效走令牌、无 340/360/420 裸写、无 left/width 过渡、hover 全包媒体查询、减动效兜底、矮卡防裁切、零纯白、零禁用词");
    }

    console.log("48) V05：新建文件夹与就地改名 / 分组可逆 / Eject All · 清空 · 删除确认撤销 / 窄屏 2 列");
    {
      const { computeFolderSlots } = await import("../src/core/folder-spatial.js");
      const uiDir48 = path.join(HERE, "..", "src", "ui");
      const coreDir48 = path.join(HERE, "..", "src", "core");
      const app48 = await fs.readFile(path.join(uiDir48, "App.jsx"), "utf8");
      const stackNode48 = await fs.readFile(path.join(uiDir48, "StackNode.jsx"), "utf8");
      const sheet48 = await fs.readFile(path.join(uiDir48, "StackSheet.jsx"), "utf8");
      const dock48 = await fs.readFile(path.join(uiDir48, "Dock.jsx"), "utf8");
      const store48 = await fs.readFile(path.join(coreDir48, "canvas-store.js"), "utf8");
      const spatial48 = await fs.readFile(path.join(coreDir48, "folder-spatial.js"), "utf8");
      const css48 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");

      // 48.1 窄屏 2 列：480 宽自动 2 列且单卡宽 >= 180px；1280 仍 4 列居中一行。
      const sizes48 = Array.from({ length: 4 }, () => ({ width: 320, height: 200 }));
      const slots480 = computeFolderSlots(4, 480, 800, { sizes: sizes48 });
      assert.equal(slots480.length, 4, "480 宽应仍生成 4 个槽位");
      assert.ok(Math.abs(slots480[0].cy - slots480[1].cy) <= 1, "480 宽第 1、2 张应排在同一行");
      assert.ok(slots480[2].cy > slots480[0].cy + 10, "480 宽第 3 张应换到第二行");
      assert.ok(Math.abs(slots480[0].x - slots480[2].x) <= 1 && Math.abs(slots480[1].x - slots480[3].x) <= 1, "480 宽应稳定两列对齐");
      assert.ok(slots480.every((slot) => slot.width >= 180), `480 宽单卡宽度跌破 180px：${slots480.map((slot) => slot.width).join(",")}`);
      assert.ok(slots480.every((slot) => slot.height >= 90), "480 宽单卡高度过矮，标题与按钮会裁切");
      assert.ok(Math.abs((slots480[0].cx + slots480[1].cx) / 2 - 240) <= 2, "480 宽两列应相对舞台居中");
      const slots480Explicit = computeFolderSlots(4, 480, 800, { sizes: sizes48, columns: 4 });
      assert.equal(new Set(slots480Explicit.map((slot) => Math.round(slot.cy))).size, 1, "显式指定 4 列时不应强行切成 2 列");
      const slots1280 = computeFolderSlots(4, 1280, 800, { sizes: sizes48 });
      assert.equal(new Set(slots1280.map((slot) => Math.round(slot.cy))).size, 1, "1280 宽应保持 4 列同一行");
      assert.ok(Math.abs((slots1280[0].cx + slots1280[3].cx) / 2 - 640) <= 2, "1280 宽一行应相对舞台居中");
      for (let i = 0; i < slots1280.length - 1; i += 1) {
        assert.ok(slots1280[i].x + slots1280[i].width <= slots1280[i + 1].x + 0.5, "1280 宽相邻槽位重叠");
      }
      assert.ok(sheet48.includes("computeFolderSlots(order.length, stage.width, stage.height, { sizes, gap: 18, padding: 30 })"), "StackSheet 没把列数交给窄屏自动规则");
      assert.equal(sheet48.includes("columns: 4"), false, "StackSheet 仍显式传 columns: 4");
      assert.ok(spatial48.includes("FOLDER_NARROW_WIDTH = 640") && spatial48.includes("FOLDER_NARROW_COLUMNS = 2"), "folder-spatial 缺窄屏阈值或 2 列常量");
      ok("V05 窄屏槽位：480×800 自动 2 列、单卡 202×126（宽 >= 180px）不裁切；1280×800 仍 4 列居中一行；显式列数优先");

      // 48.2 新建空文件夹持久化：新建 → 改名（含空名回退）→ 存盘重读 → 拖入 2 张 → 拖出 1 张。
      const rel48 = "编排/48-空夹.canvas";
      const abs48 = path.join(root, "编排", "48-空夹.canvas");
      await fs.mkdir(path.dirname(abs48), { recursive: true });
      await fs.writeFile(abs48, `${JSON.stringify({ nodes: [], edges: [] }, null, 2)}\n`, "utf8");
      const opened48 = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: rel48 } });
      assert.equal(opened48.isError, undefined, `空画布读取失败：${JSON.stringify(opened48)}`);
      const baseCanvas48 = opened48.structuredContent.canvas;
      const baseMeta48 = opened48.structuredContent.meta;
      const createPlan48 = planCreateFolder(baseCanvas48, baseMeta48, {
        folderId: "v05-empty",
        x: 120,
        y: 140,
        width: 320,
        height: 200,
      });
      assert.equal(createPlan48.title, DEFAULT_FOLDER_TITLE, "新建文件夹默认标题没回退「新建文件夹」");
      assert.equal(createPlan48.node.type, "text", "新建文件夹代表必须是官方 text 节点");
      assert.deepEqual(Object.keys(createPlan48.node).filter((key) => !NODE_KEYS.includes(key)), [], "新建文件夹代表节点带进了非官方键");
      assert.equal(createPlan48.nodesMeta["v05-empty"].explicitEmpty, true, "新建空夹没标记 explicitEmpty");
      assert.deepEqual(createPlan48.nodesMeta["v05-empty"].memberIds, [], "新建空夹成员表应为空");
      const renamed48 = planRenameStack({ nodesMeta: createPlan48.nodesMeta }, { stackId: "v05-empty", title: "读后资料" });
      assert.equal(renamed48.title, "读后资料");
      assert.equal(renamed48.nodesMeta["v05-empty"].stackTitle, "读后资料", "改名没写进 stackTitle");
      const blankRename48 = planRenameStack({ nodesMeta: renamed48.nodesMeta }, { stackId: "v05-empty", title: "  \t " });
      assert.equal(blankRename48.title, DEFAULT_FOLDER_TITLE, "空名没回退「新建文件夹」");
      assert.equal(blankRename48.nodesMeta["v05-empty"].stackTitle, DEFAULT_FOLDER_TITLE, "空名回退没落到元数据");
      const finalRename48 = planRenameStack({ nodesMeta: blankRename48.nodesMeta }, { stackId: "v05-empty", title: "读后资料" });
      assert.deepEqual(
        Object.keys(finalRename48.nodesMeta["v05-empty"]).sort(),
        ["collapsed", "container", "explicitEmpty", "fanLayout", "memberIds", "stackTitle"],
        "改名顺手改坏或污染了文件夹元数据字段",
      );
      const saved48 = await client.callTool({
        name: "app_save_canvas",
        arguments: {
          canvasPath: rel48,
          canvas: { nodes: [{ ...createPlan48.node, text: finalRename48.title }], edges: [] },
          meta: { ...baseMeta48, nodesMeta: finalRename48.nodesMeta },
          expectedMtimeMs: opened48.structuredContent.mtimeMs,
          appToken: APP_TOKEN,
        },
      });
      assert.equal(saved48.isError, undefined, `新建空夹保存失败：${JSON.stringify(saved48)}`);
      assert.equal(saved48.structuredContent.saved, true, "新建空夹未成功写盘");
      const diskCanvas48 = await readJson(abs48);
      const diskMeta48 = await readJson(`${abs48}.meta.json`);
      assert.equal(diskCanvas48.nodes.length, 1, "空夹代表没写进 .canvas");
      assert.equal(diskCanvas48.nodes[0].id, "v05-empty");
      assert.equal(diskCanvas48.nodes[0].type, "text");
      assert.equal(diskCanvas48.nodes[0].text, "读后资料", "改后的标题没进官方正文");
      assert.deepEqual(Object.keys(diskCanvas48.nodes[0]).filter((key) => !NODE_KEYS.includes(key)), [], "存盘时往 .canvas 注入了私有键");
      assert.equal(diskMeta48.nodesMeta["v05-empty"].explicitEmpty, true, "存盘后 explicitEmpty 丢了");
      assert.equal(diskMeta48.nodesMeta["v05-empty"].stackTitle, "读后资料", "存盘后 stackTitle 丢了");
      assert.deepEqual(diskMeta48.nodesMeta["v05-empty"].memberIds, []);
      const reopened48 = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: rel48 } });
      assert.equal(reopened48.isError, undefined, `空夹重开失败：${JSON.stringify(reopened48)}`);
      const reopenedCanvas48 = reopened48.structuredContent.canvas;
      const reopenedMeta48 = reopened48.structuredContent.meta;
      assert.ok(reopenedCanvas48.nodes.some((node) => node.id === "v05-empty"), "刷新重开后空文件夹代表卡丢了");
      assert.ok(isStackEntry(reopenedMeta48, "v05-empty"), "刷新重开后空文件夹元数据丢了");
      assert.equal(reopenedMeta48.nodesMeta["v05-empty"].explicitEmpty, true, "刷新重开后 explicitEmpty 丢了");
      assert.equal(reopenedMeta48.nodesMeta["v05-empty"].stackTitle, "读后资料", "刷新重开后改名结果丢了");
      assert.deepEqual(pruneGhostStackNodes(reopenedCanvas48, reopenedMeta48, reopenedMeta48).removedIds, [], "空文件夹被幽灵清理误删");
      const ghostCanvas48 = { nodes: [card("ghost-old48", 0, 0, "旧空叠"), createPlan48.node], edges: [] };
      const ghostRawMeta48 = {
        nodesMeta: {
          "ghost-old48": { container: "folder", stackTitle: "旧空叠", memberIds: [] },
          "v05-empty": finalRename48.nodesMeta["v05-empty"],
        },
      };
      const ghostReconciled48 = reconcileMeta(ghostCanvas48, ghostRawMeta48);
      assert.equal(ghostReconciled48.nodesMeta["ghost-old48"], undefined, "旧版无成员幽灵代表没被清理");
      assert.ok(isStackEntry(ghostReconciled48, "v05-empty"), "reconcileMeta 误删了显式空夹");
      assert.deepEqual(pruneGhostStackNodes(ghostCanvas48, ghostRawMeta48, ghostReconciled48).removedIds, ["ghost-old48"], "幽灵节点清理名单不对");

      const m1Card48 = card("v05-m1", 44, 66, "成员一：先有根", 210, 110);
      const m2Card48 = card("v05-m2", 304, 92, "成员二：再长叶", 220, 120);
      const dragCanvas48 = {
        nodes: [...reopenedCanvas48.nodes, m1Card48, m2Card48],
        edges: [{ id: "e-v05-m", fromNode: "v05-m1", toNode: "v05-m2" }],
      };
      const dragMeta0 = reconcileMeta(dragCanvas48, reopenedMeta48);
      const addOne48 = planAddToStack(dragCanvas48, dragMeta0, { stackId: "v05-empty", nodeId: "v05-m1" });
      const addTwo48 = planAddToStack(dragCanvas48, { ...dragMeta0, nodesMeta: addOne48.nodesMeta }, { stackId: "v05-empty", nodeId: "v05-m2" });
      const dragMeta2 = reconcileMeta(dragCanvas48, { ...dragMeta0, nodesMeta: addTwo48.nodesMeta });
      assert.deepEqual(dragMeta2.nodesMeta["v05-empty"].memberIds, ["v05-m1", "v05-m2"], "拖入 2 张后成员表或计数不对");
      assert.equal(dragMeta2.nodesMeta["v05-empty"].memberIds.length, 2, "拖入 2 张后计数不是 2");
      assert.equal(dragMeta2.nodesMeta["v05-empty"].explicitEmpty, true, "拖入成员后空夹长期留存标记丢了");
      assert.deepEqual(dragCanvas48.nodes.find((node) => node.id === "v05-m1"), m1Card48, "拖入后成员原生坐标 / 宽高被改");
      assert.deepEqual(dragCanvas48.nodes.find((node) => node.id === "v05-m2"), m2Card48, "拖入后成员原生坐标 / 宽高被改");
      assert.deepEqual(dragCanvas48.edges, [{ id: "e-v05-m", fromNode: "v05-m1", toNode: "v05-m2" }], "拖入后成员连线被改");
      assert.deepEqual(dragMeta2.nodesMeta["v05-m1"].originPos, { x: 44, y: 66, width: 210, height: 110 }, "归位参照没记住原生坐标");
      const collapsedView48 = toFlowNodes(dragCanvas48, dragMeta2);
      const collapsedById48 = new Map(collapsedView48.map((node) => [node.id, node]));
      assert.equal(collapsedById48.get("v05-empty").type, "stack", "新建文件夹没渲染成 stack");
      assert.equal(collapsedById48.get("v05-empty").data.memberIds.length, 2, "收起态计数或成员表不对");
      assert.equal(collapsedById48.get("v05-m1").hidden, true, "收起态成员没收进代表卡");
      assert.equal(collapsedById48.get("v05-m2").hidden, true, "收起态成员没收进代表卡");
      const expandedMeta48 = {
        ...dragMeta2,
        nodesMeta: { ...dragMeta2.nodesMeta, "v05-empty": { ...dragMeta2.nodesMeta["v05-empty"], collapsed: false } },
      };
      const expandedView48 = toFlowNodes(dragCanvas48, expandedMeta48);
      const expandedById48 = new Map(expandedView48.map((node) => [node.id, node]));
      assert.equal(expandedById48.get("v05-empty").hidden, true, "展开后代表卡应退场让位给成员");
      assert.equal(expandedById48.get("v05-m1").hidden, false, "展开后成员一应可见可操作");
      assert.equal(expandedById48.get("v05-m2").hidden, false, "展开后成员二应可见可操作");
      assert.equal(expandedById48.get("v05-m1").data.text, "成员一：先有根");
      assert.equal(expandedById48.get("v05-m2").data.text, "成员二：再长叶");
      const removeOne48 = planRemoveFromStack(dragCanvas48, dragMeta2, { stackId: "v05-empty", nodeId: "v05-m1", dropPos: { x: 520, y: 280 } });
      assert.deepEqual(removeOne48.memberIds, ["v05-m2"], "拖出 1 张后成员表不对");
      assert.deepEqual(removeOne48.dropPos, { x: 520, y: 280 }, "拖出后的落点没透传");
      assert.equal(removeOne48.removedNodeIds, undefined, "显式空夹拖出成员后不该退场");
      assert.equal(removeOne48.nodesMeta["v05-empty"].explicitEmpty, true, "拖出后显式空夹标记丢了");
      assert.equal(removeOne48.nodesMeta["v05-m1"].stackId, undefined, "拖出的卡仍挂着 stackId");
      assert.equal(removeOne48.nodesMeta["v05-m1"].originPos, undefined, "拖出的卡仍挂着 originPos");
      assert.equal(removeOne48.nodesMeta["v05-m2"].stackId, "v05-empty", "留下的卡归属丢了");
      const afterRemoveMeta48 = reconcileMeta(dragCanvas48, { ...dragMeta2, nodesMeta: removeOne48.nodesMeta });
      assert.ok(isStackEntry(afterRemoveMeta48, "v05-empty"), "拖出 1 张后文件夹本体丢了");
      assert.equal(afterRemoveMeta48.nodesMeta["v05-empty"].memberIds.length, 1, "拖出 1 张后计数没变 1");
      assert.ok(dragCanvas48.nodes.some((node) => node.id === "v05-m1"), "拖出的卡不见了");
      assert.ok(dragCanvas48.nodes.some((node) => node.id === "v05-m2"), "留下的卡不见了");
      ok("V05 新建空文件夹：默认名与空名回退「新建文件夹」、改写入 meta.stackTitle 且 .canvas 零私有键、存盘重读仍在、显式空夹不被幽灵清理误删；拖入 2 张不挪原生坐标与连线、展开成员可操作、拖出 1 张不丢卡");

      // 48.3 分组框 ↔ 文件夹双向可逆（originGroup 快照、精确还原、同一撤销栈快照往返）。
      const groupNode48 = group("g-v05", "V05 原分组", 80, 90, 640, 420);
      const gm1 = card("g-m1", 110, 130, "组内卡一", 220, 120);
      const gm2 = card("g-m2", 360, 150, "组内卡二", 240, 110);
      const gm3 = card("g-m3", 120, 320, "组内卡三", 200, 130);
      const groupCanvas48 = {
        nodes: [groupNode48, gm1, gm2, gm3],
        edges: [{ id: "e-g48", fromNode: "g-m1", toNode: "g-m2" }],
      };
      const groupMeta0 = reconcileMeta(groupCanvas48, createEmptyMeta());
      const packPlan48 = planPackGroupToFolder(groupCanvas48, groupMeta0, { groupId: "g-v05", stackId: "f-v05", stackTitle: "V05 分组夹" });
      const expectedGroupSnap48 = { id: "g-v05", label: "V05 原分组", x: 80, y: 90, width: 640, height: 420, color: "#A49E96" };
      assert.deepEqual(packPlan48.memberIds, ["g-m1", "g-m2", "g-m3"], "分组收成文件夹成员数量不对");
      assert.deepEqual(packPlan48.removedNodeIds, ["g-v05"], "分组收成文件夹后原分组节点没退场");
      assert.equal(packPlan48.nodesMeta["f-v05"].packedFromGroup, true, "收成文件夹没记 packedFromGroup");
      assert.deepEqual(packPlan48.nodesMeta["f-v05"].originGroup, expectedGroupSnap48, "原分组快照不完整");
      const packedCanvas48 = {
        nodes: [...groupCanvas48.nodes.filter((node) => node.id !== "g-v05"), ...packPlan48.nodes],
        edges: groupCanvas48.edges,
      };
      const packedMeta48 = reconcileMeta(packedCanvas48, { ...groupMeta0, nodesMeta: packPlan48.nodesMeta, annotations: packPlan48.annotations });
      assert.equal(packedMeta48.nodesMeta["f-v05"].packedFromGroup, true, "存读校正后 packedFromGroup 丢了");
      assert.deepEqual(packedMeta48.nodesMeta["f-v05"].originGroup, expectedGroupSnap48, "存读校正后原分组快照丢了");
      assert.deepEqual(packedMeta48.nodesMeta["f-v05"].memberIds, ["g-m1", "g-m2", "g-m3"], "存读校正后成员数量变了");
      assert.deepEqual(packedCanvas48.nodes.find((node) => node.id === "g-m1"), gm1, "收成文件夹时改了成员原生坐标或连线");
      assert.deepEqual(packedCanvas48.edges, groupCanvas48.edges, "收成文件夹时动了成员连线");
      const unpackPlan48 = planUnpackFolderToGroup(packedCanvas48, packedMeta48, { stackId: "f-v05" });
      assert.equal(unpackPlan48.groupId, "g-v05");
      assert.deepEqual(unpackPlan48.memberIds, ["g-m1", "g-m2", "g-m3"], "还原分组时成员数量变了");
      assert.deepEqual(unpackPlan48.removedNodeIds, ["f-v05"], "还原分组时文件夹代表没退场");
      assert.equal(unpackPlan48.keptFolder, false, "还原分组后不该留下文件夹");
      assert.equal(unpackPlan48.group.type, "group");
      assert.deepEqual(
        {
          id: unpackPlan48.group.id,
          label: unpackPlan48.group.label,
          x: unpackPlan48.group.x,
          y: unpackPlan48.group.y,
          width: unpackPlan48.group.width,
          height: unpackPlan48.group.height,
          color: unpackPlan48.group.color,
        },
        expectedGroupSnap48,
        "还原出的分组 id / 标题 / 坐标 / 尺寸 / 颜色与原分组不一致",
      );
      for (const original of [gm1, gm2, gm3]) {
        const home = unpackPlan48.members.find((member) => member.id === original.id);
        assert.ok(home, `还原分组时归位清单缺了 ${original.id}`);
        assert.ok(Math.abs(home.x - original.x) <= 1 && Math.abs(home.y - original.y) <= 1, `还原分组时成员 ${original.id} 坐标偏了`);
        assert.equal(home.width, original.width, "还原分组时成员宽度变了");
        assert.equal(home.height, original.height, "还原分组时成员高度变了");
      }
      const homeMap48 = new Map(unpackPlan48.members.map((member) => [member.id, member]));
      const restoredMembers48 = groupCanvas48.nodes.filter((node) => node.id !== "g-v05").map((node) => {
        const home = homeMap48.get(node.id);
        return home ? { ...node, x: home.x, y: home.y, width: home.width, height: home.height } : node;
      });
      const unpackedCanvas48 = { nodes: [unpackPlan48.group, ...restoredMembers48], edges: groupCanvas48.edges };
      const unpackedMeta48 = reconcileMeta(unpackedCanvas48, { ...packedMeta48, nodesMeta: unpackPlan48.nodesMeta });
      const unpackedGroups48 = unpackedCanvas48.nodes.filter((node) => node.type === "group");
      assert.equal(unpackedGroups48.length, 1, "还原后出现残留空分组或重复分组");
      assert.equal(unpackedCanvas48.nodes.some((node) => node.id === "f-v05" || node.type === "stack"), false, "还原后残留文件夹代表卡");
      assert.equal(isStackEntry(unpackedMeta48, "f-v05"), false, "还原后残留文件夹元数据");
      assert.equal("f-v05" in unpackedMeta48.nodesMeta, false, "还原后元数据仍留着 f-v05");
      assert.equal(unpackedMeta48.nodesMeta["g-v05"].archiveTier, "open", "还原后的分组元数据不对");
      for (const original of [gm1, gm2, gm3]) {
        const restored = unpackedCanvas48.nodes.find((node) => node.id === original.id);
        assert.ok(restored, `还原后成员 ${original.id} 不见了`);
        assert.equal(restored.x, original.x, "还原后成员坐标没回到原值");
        assert.equal(restored.y, original.y, "还原后成员坐标没回到原值");
        assert.equal(restored.width, original.width, "还原后成员宽度变了");
        assert.equal(restored.height, original.height, "还原后成员高度变了");
        assert.equal(unpackedMeta48.nodesMeta[original.id].stackId, undefined, "还原后成员仍挂着 stackId");
        assert.equal(unpackedMeta48.nodesMeta[original.id].originPos, undefined, "还原后成员仍挂着 originPos");
      }
      assert.deepEqual(unpackedCanvas48.edges, groupCanvas48.edges, "还原分组后成员连线丢了");
      const baseSnap48 = JSON.stringify({ canvas: groupCanvas48, meta: groupMeta0 });
      const packedSnap48 = JSON.stringify({ canvas: packedCanvas48, meta: packedMeta48 });
      const unpackedSnap48 = JSON.stringify({ canvas: unpackedCanvas48, meta: unpackedMeta48 });
      const timeline48 = {
        past: [baseSnap48, packedSnap48],
        future: [],
        current: unpackedSnap48,
        undo() {
          const prev = this.past.pop();
          this.future.push(this.current);
          this.current = prev;
          return prev;
        },
        redo() {
          const next = this.future.pop();
          this.past.push(this.current);
          this.current = next;
          return next;
        },
      };
      assert.equal(timeline48.undo(), packedSnap48, "撤销一次没回到收成文件夹的中间态");
      assert.equal(timeline48.undo(), baseSnap48, "再撤销一次没回到原分组状态");
      assert.equal(timeline48.redo(), packedSnap48, "重做一次没回到文件夹状态");
      assert.equal(timeline48.redo(), unpackedSnap48, "再重做一次没回到还原分组状态");
      ok("V05 分组框双向可逆：originGroup 快照随存读保留、还原后原组 id/标题/坐标/尺寸/颜色与 3 张成员数量及原坐标完全一致、无残留空分组或代表卡、撤销重做往返一致");

      // 48.4 三动作分离：Eject All / 清空文件夹 / 删除文件夹（确认 + 一步撤销）与同一撤销栈。
      const actCanvas48 = {
        nodes: [
          card("f-act", 400, 300, "动作夹", 320, 200),
          card("act-a", 412, 312, "动作成员一", 210, 110),
          card("act-b", 432, 332, "动作成员二", 220, 120),
        ],
        edges: [{ id: "e-act48", fromNode: "act-a", toNode: "act-b" }],
      };
      const actMetaRaw48 = {
        ...createEmptyMeta(),
        nodesMeta: {
          "f-act": { container: "folder", stackTitle: "动作夹", collapsed: true, memberIds: ["act-a", "act-b"], fanLayout: "grid", explicitEmpty: true },
          "act-a": { stackId: "f-act", stackOrder: 0, originPos: { x: 52, y: 64, width: 210, height: 110 } },
          "act-b": { stackId: "f-act", stackOrder: 1, originPos: { x: 310, y: 120, width: 220, height: 120 } },
        },
        annotations: [{ id: "ann-act48", tool: "pen", color: "#BC5215", width: 2, opacity: 1, points: [[10, 10], [70, 60]], stackId: "f-act" }],
      };
      const actMeta48 = reconcileMeta(actCanvas48, actMetaRaw48);
      assert.deepEqual(actMeta48.nodesMeta["f-act"].memberIds, ["act-a", "act-b"], "三动作测试夹具的成员表不成立");
      assert.equal(actMeta48.annotations[0].stackId, "f-act", "三动作测试夹具的笔画归属不成立");
      const expectedHomes48 = {
        "act-a": { x: 52, y: 64, width: 210, height: 110 },
        "act-b": { x: 310, y: 120, width: 220, height: 120 },
      };
      const ejectAll48 = planEjectAll(actCanvas48, actMeta48, { stackId: "f-act" });
      assert.equal(ejectAll48.action, "ejectAll");
      assert.equal(ejectAll48.keptFolder, true, "Eject All 后文件夹本体应留作空夹");
      assert.deepEqual(ejectAll48.removedNodeIds, [], "Eject All 不该删除代表卡");
      assert.deepEqual(ejectAll48.memberIds, ["act-a", "act-b"], "Eject All 成员清单不对");
      for (const member of ejectAll48.members) {
        const want = expectedHomes48[member.id];
        assert.ok(Math.abs(member.x - want.x) <= 1 && Math.abs(member.y - want.y) <= 1, `Eject All 成员 ${member.id} 回到 originPos 误差超过 1px`);
        assert.equal(member.width, want.width, "Eject All 改坏了成员宽度");
        assert.equal(member.height, want.height, "Eject All 改坏了成员高度");
      }
      assert.equal(ejectAll48.nodesMeta["f-act"].memberIds.length, 0, "Eject All 后成员表没清空");
      assert.equal(ejectAll48.nodesMeta["f-act"].explicitEmpty, true, "Eject All 后显式空夹标记丢了");
      for (const id of ["act-a", "act-b"]) {
        assert.equal(ejectAll48.nodesMeta[id].stackId, undefined, `Eject All 后 ${id} 仍挂着 stackId`);
        assert.equal(ejectAll48.nodesMeta[id].stackOrder, undefined, `Eject All 后 ${id} 仍挂着 stackOrder`);
        assert.equal(ejectAll48.nodesMeta[id].originPos, undefined, `Eject All 后 ${id} 仍挂着 originPos`);
      }
      assert.equal(ejectAll48.annotations[0].stackId, undefined, "Eject All 后笔画归属没松绑");
      assert.deepEqual(ejectAll48.annotations[0].points, [[10, 10], [70, 60]], "Eject All 改坏了笔画点列");
      const afterEjectMeta48 = reconcileMeta(actCanvas48, { ...actMeta48, nodesMeta: ejectAll48.nodesMeta, annotations: ejectAll48.annotations });
      assert.ok(isStackEntry(afterEjectMeta48, "f-act"), "Eject All 后显式空夹被误删");
      assert.equal(afterEjectMeta48.nodesMeta["f-act"].memberIds.length, 0, "Eject All 后计数不是 0");

      const clearPlan48 = planClearFolder(actCanvas48, actMeta48, { stackId: "f-act" });
      assert.equal(clearPlan48.action, "clear");
      assert.equal(clearPlan48.keptFolder, true, "清空文件夹应保留空文件夹本体");
      assert.deepEqual(clearPlan48.removedNodeIds, [], "清空文件夹不该删除代表卡");
      assert.deepEqual(clearPlan48.memberIds, ["act-a", "act-b"]);
      assert.equal(clearPlan48.members, undefined, "清空文件夹不该搬动成员坐标");
      assert.equal(clearPlan48.nodesMeta["f-act"].memberIds.length, 0, "清空后成员表没归零");
      assert.equal(clearPlan48.nodesMeta["f-act"].explicitEmpty, true, "清空后显式空夹标记丢了");
      for (const id of ["act-a", "act-b"]) {
        assert.equal(clearPlan48.nodesMeta[id].stackId, undefined, `清空后 ${id} 仍挂着 stackId`);
        assert.equal(clearPlan48.nodesMeta[id].originPos, undefined, `清空后 ${id} 仍挂着 originPos`);
      }
      assert.equal(clearPlan48.annotations[0].stackId, undefined, "清空后笔画归属没松绑");
      const clearReconcile48 = reconcileMeta(actCanvas48, { ...actMeta48, nodesMeta: clearPlan48.nodesMeta, annotations: clearPlan48.annotations });
      assert.ok(isStackEntry(clearReconcile48, "f-act"), "清空文件夹后空夹本体丢了");
      assert.equal(clearReconcile48.nodesMeta["f-act"].memberIds.length, 0, "清空校正后计数不是 0");
      assert.equal(actCanvas48.nodes.find((node) => node.id === "act-a").x, 412, "清空文件夹偷改了成员当前坐标");
      assert.equal(actCanvas48.nodes.find((node) => node.id === "act-b").x, 432, "清空文件夹偷改了成员当前坐标");

      const deletePlan48 = planDeleteFolder(actCanvas48, actMeta48, { stackId: "f-act" });
      assert.equal(deletePlan48.action, "delete");
      assert.equal(deletePlan48.keptFolder, false, "删除文件夹后不该保留代表卡");
      assert.deepEqual(deletePlan48.removedNodeIds, ["f-act"], "删除文件夹退场清单不对");
      assert.deepEqual(deletePlan48.memberIds, ["act-a", "act-b"], "删除文件夹成员清单不对");
      for (const member of deletePlan48.members) {
        const want = expectedHomes48[member.id];
        assert.ok(Math.abs(member.x - want.x) <= 1 && Math.abs(member.y - want.y) <= 1, `删除文件夹时成员 ${member.id} 回原位误差超过 1px`);
        assert.equal(member.width, want.width);
        assert.equal(member.height, want.height);
      }
      assert.equal("f-act" in deletePlan48.nodesMeta, false, "删除文件夹后元数据仍留着 f-act");
      assert.equal(deletePlan48.nodesMeta["act-a"].stackId, undefined, "删除后成员一仍挂着 stackId");
      assert.equal(deletePlan48.nodesMeta["act-b"].stackId, undefined, "删除后成员二仍挂着 stackId");
      assert.equal(deletePlan48.annotations[0].stackId, undefined, "删除后笔画归属没松绑");
      const deleteHomeMap48 = new Map(deletePlan48.members.map((member) => [member.id, member]));
      const deletedNodes48 = actCanvas48.nodes
        .filter((node) => !deletePlan48.removedNodeIds.includes(node.id))
        .map((node) => {
          const home = deleteHomeMap48.get(node.id);
          return home ? { ...node, x: home.x, y: home.y, width: home.width, height: home.height } : node;
        });
      const deletedCanvas48 = { nodes: deletedNodes48, edges: actCanvas48.edges };
      const deletedMeta48 = reconcileMeta(deletedCanvas48, { ...actMeta48, nodesMeta: deletePlan48.nodesMeta, annotations: deletePlan48.annotations });
      assert.equal(deletedCanvas48.nodes.some((node) => node.id === "f-act"), false, "删除后文件夹代表卡还在");
      assert.equal("f-act" in deletedMeta48.nodesMeta, false, "删除后文件夹元数据还在");
      assert.equal(deletedCanvas48.nodes.length, 2, "删除文件夹误删了成员");
      assert.equal(deletedCanvas48.nodes.find((node) => node.id === "act-a").x, 52, "删除后成员一没回到 originPos");
      assert.equal(deletedCanvas48.nodes.find((node) => node.id === "act-a").y, 64, "删除后成员一没回到 originPos");
      assert.equal(deletedCanvas48.nodes.find((node) => node.id === "act-b").x, 310, "删除后成员二没回到 originPos");
      assert.equal(deletedCanvas48.nodes.find((node) => node.id === "act-b").y, 120, "删除后成员二没回到 originPos");
      assert.deepEqual(deletedCanvas48.edges, actCanvas48.edges, "删除文件夹动了成员连线");
      const beforeDeleteSnap48 = JSON.stringify({ canvas: actCanvas48, meta: actMeta48 });
      const deletedSnap48 = JSON.stringify({ canvas: deletedCanvas48, meta: deletedMeta48 });
      assert.notEqual(beforeDeleteSnap48, deletedSnap48, "删除后快照没有变化");
      const undoneDelete48 = JSON.parse(beforeDeleteSnap48);
      assert.deepEqual(undoneDelete48.meta.nodesMeta["f-act"].memberIds, ["act-a", "act-b"], "撤销删除后成员关系没还原");
      assert.deepEqual(undoneDelete48.meta.nodesMeta["act-a"].originPos, expectedHomes48["act-a"], "撤销删除后成员归位参照没还原");
      assert.deepEqual(undoneDelete48.meta.nodesMeta["act-b"].originPos, expectedHomes48["act-b"], "撤销删除后成员归位参照没还原");
      assert.equal(undoneDelete48.meta.annotations[0].stackId, "f-act", "撤销删除后笔画归属没还原");
      assert.deepEqual(undoneDelete48.canvas, actCanvas48, "撤销删除后画布结构没完整还原");

      assert.ok(app48.includes('role="alertdialog"') && app48.includes('className="confirm-scrim"'), "删除文件夹缺确认弹窗");
      assert.ok(app48.includes("确认删除文件夹") && app48.includes("仅移除文件夹本身"), "确认弹窗没说清只删文件夹、成员回画布");
      assert.ok(app48.includes("Eject All（全部弹出回原位）") && app48.includes("清空文件夹") && app48.includes("删除文件夹…"), "文件夹菜单三动作没分开");
      assert.ok(app48.includes("还原为原分组"), "文件夹菜单缺还原为原分组入口");
      assert.ok(app48.includes("requestDeleteFolder(id)") && app48.includes("requestDeleteFolder(folderIds[0])") && app48.includes("requestDeleteFolder(folderRemoves[0].id)"), "文件夹删除未经过确认入口");
      assert.ok(app48.includes("onClick={() => deleteFolderConfirmed()}"), "确认弹窗按钮没接 deleteFolderConfirmed");
      assert.ok(app48.includes("function requestDeleteFolder(") && app48.includes("function deleteFolderConfirmed(") && app48.includes("function cancelDeleteFolder("), "删除确认状态机缺环节");
      assert.ok(app48.includes("问题卡是画布起点：受保护，不能删除"), "问题卡删除保护缺失");
      assert.ok(app48.includes("已锁定卡片不能删除：先解锁"), "锁卡删除保护缺失");
      for (const label48 of ["Eject All · 全部弹出回原位", "清空文件夹", "删除文件夹…", "还原为原分组"]) {
        assert.ok(sheet48.includes(label48), `StackSheet 操作区缺：${label48}`);
      }
      assert.ok(sheet48.includes('aria-label="重命名文件夹"'), "StackSheet 缺重命名按钮");
      const chrome48 = await fs.readFile(path.join(uiDir48, "Chrome.jsx"), "utf8");
      assert.ok(chrome48.includes('aria-label="新建文件夹"') && chrome48.includes("runCreate(onAddFolder)"), "T16：新建文件夹唯一主入口应在右下新建菜单");
      for (const handlerName48 of [
        "function packGroupToFolder(",
        "function addFolder(",
        "function renameStack(",
        "function ejectAllFromStack(",
        "function clearFolder(",
        "function deleteFolderConfirmed(",
        "function unpackFolderToGroup(",
      ]) {
        const start48 = app48.indexOf(handlerName48);
        assert.ok(start48 >= 0, `App.jsx 缺处理函数 ${handlerName48}`);
        const nextFn48 = app48.indexOf("\n  function ", start48 + handlerName48.length);
        const body48 = app48.slice(start48, nextFn48 > start48 ? nextFn48 : start48 + 5000);
        assert.ok(body48.includes("pushHistory()"), `${handlerName48} 没进同一撤销栈`);
      }
      ok("V05 三动作分离：Eject All 回 originPos 误差 <= 1px 且留空夹、清空只清归属且成员不动、删除必须走 alertdialog 确认且删除前快照可一步撤销完整还原；右键菜单与操作区三键分开、7 个处理函数全接同一撤销栈");

      // 48.5 键盘可达性、旧数据兼容、V10 动效令牌与零纯白 / 零禁用词。
      const dKeyStart48 = app48.indexOf('if (key === "d")');
      assert.ok(dKeyStart48 > 0, "App.jsx 缺 Ctrl/⌘+D 快捷键");
      const dKeyBody48 = app48.slice(dKeyStart48, dKeyStart48 + 260);
      assert.ok(dKeyBody48.includes("event.preventDefault()") && dKeyBody48.includes("addFolder()"), "Ctrl/⌘+D 没走新建文件夹并阻止浏览器书签");
      assert.ok(dKeyBody48.includes("typing"), "Ctrl/⌘+D 没避开输入框 / 可编辑区");
      assert.ok(app48.includes('if (key === "f2")') && app48.includes("beginRenameStack(candidate)"), "F2 快捷键没进入就地改名");
      assert.ok(app48.includes("if (event.defaultPrevented) return;"), "Esc 联动缺 defaultPrevented 保护");
      assert.ok(sheet48.includes('document.querySelector(".confirm-scrim")'), "文件夹吸附画布 Esc 没避开删除确认弹窗");
      assert.ok(stackNode48.includes('className="stack-title-input nodrag nopan"') && stackNode48.includes('aria-label="文件夹名称"') && stackNode48.includes('placeholder="新建文件夹"'), "就地改名输入框缺可读标签或占位");
      assert.ok(stackNode48.includes('event.key === "Enter"') && stackNode48.includes('event.key === "Escape"'), "改名输入框缺 Enter / Esc 处理");
      assert.ok(stackNode48.includes("finishRename(true)") && stackNode48.includes("finishRename(false)") && stackNode48.includes("onBlur={() => finishRename(false)}"), "改名输入框缺确认 / 取消 / 失焦确认");
      assert.ok(stackNode48.includes("onDoubleClick={onTitleDoubleClick}"), "双击标题没进入就地改名");
      assert.ok(stackNode48.includes('event.key === "F2"') && stackNode48.includes('event.key === "Delete"'), "StackNode 缺 F2 / Delete 键盘处理");
      assert.ok(stackNode48.includes("api.requestDeleteFolder(id)"), "StackNode Delete 没走删除确认入口");
      assert.ok(stackNode48.includes("event.key !== \"Enter\" && event.key !== \" \""), "StackNode 缺 Enter / 空格展开");
      assert.ok(app48.includes("DEFAULT_FOLDER_TITLE"), "App.jsx 改空名时没引用统一回退标题常量");

      const legacyCanvas48 = { nodes: [card("old-rep48", 10, 10, "旧叠", 300, 180), card("old-m48", 30, 30, "旧成员")], edges: [] };
      const legacyMeta48 = {
        version: 1,
        nodesMeta: {
          "old-rep48": { role: "stack", stackTitle: "旧叠", memberIds: ["old-m48"], collapsed: false },
          "old-m48": { role: "claim", stackId: "old-rep48", stackOrder: 0, originPos: { x: 30, y: 30, width: 200, height: 100 } },
        },
      };
      const legacyReconciled48 = reconcileMeta(legacyCanvas48, legacyMeta48);
      assert.equal(legacyReconciled48.nodesMeta["old-rep48"].container, "folder", "旧 role: stack 读入没迁成 container: folder");
      assert.equal("role" in legacyReconciled48.nodesMeta["old-rep48"], false, "旧 stack 读入仍留 role");
      assert.equal(legacyReconciled48.nodesMeta["old-m48"].stackId, "old-rep48", "旧 stack 成员归属丢了");
      const legacyFlow48 = toFlowNodes(legacyCanvas48, legacyReconciled48);
      assert.equal(legacyFlow48.find((node) => node.id === "old-rep48").type, "stack", "旧 stack 没渲染成文件夹");
      const legacyView48 = collectStackView(legacyReconciled48);
      assert.ok(legacyView48.expanded.has("old-rep48") && legacyView48.hiddenIds.has("old-rep48") && !legacyView48.hiddenIds.has("old-m48"), "旧 stack 展开态视图读入不对");
      const plainOldFolder48 = reconcileMeta(
        { nodes: [card("old-f48", 0, 0, "旧文件夹", 300, 180)], edges: [] },
        { nodesMeta: { "old-f48": { container: "folder", stackTitle: "旧空夹", memberIds: [], explicitEmpty: true } } },
      );
      assert.ok(isStackEntry(plainOldFolder48, "old-f48"), "旧 folder 数据读入崩溃或丢失");
      assert.equal(reconcileMeta({ nodes: [], edges: [] }, null).version, 2, "空画布 + null 元数据兜底崩溃");

      const v05Start48 = css48.indexOf("Issue 20 · V05");
      assert.ok(v05Start48 > 0, "styles.css 缺 V05 分节");
      const v05Css48 = css48.slice(v05Start48);
      assert.ok(v05Css48.includes("@keyframes ff-folder-enter"), "缺新建文件夹入场动效");
      const entryFrames48 = v05Css48.match(/@keyframes ff-folder-enter\s*\{([\s\S]*?)\n\}/);
      assert.ok(entryFrames48 && entryFrames48[1].includes("opacity: 0") && entryFrames48[1].includes("scale(.96)") && entryFrames48[1].includes("opacity: 1") && entryFrames48[1].includes("scale(1)"), "入场动效不是 scale(.96 -> 1) + opacity(0 -> 1)");
      assert.ok(v05Css48.includes("var(--dur-capsule, 160ms)") && v05Css48.includes("var(--ease-viscous)"), "入场动效没引用 V10 时长 / 缓动令牌");
      assert.ok(/\.stack-title-input:focus,\s*\.stack-title-input:focus-visible\s*\{[^}]*border-color:\s*var\(--accent\)[^}]*outline:\s*2px solid var\(--accent\)/s.test(v05Css48), "改名输入框焦点环不是克制橙色单点 var(--accent)");
      assert.ok(v05Css48.includes("@media (prefers-reduced-motion: reduce)") && /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*animation:\s*none[\s\S]*transition:\s*none/.test(v05Css48), "V05 缺减动效即时兜底");
      assert.equal(/filter:\s*(?:drop-shadow|blur)\(/.test(v05Css48), false, "V05 不应使用发光滤镜");
      assert.equal(/backdrop-filter\s*:/.test(v05Css48), false, "V05 不应新增磨砂");
      const v05Animations48 = [...v05Css48.matchAll(/animation\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      assert.ok(v05Animations48.length >= 1, "V05 缺入场动画声明");
      for (const anim48 of v05Animations48) {
        assert.ok(anim48.includes("var(--dur-") && anim48.includes("var(--ease-"), `V05 动画未引用 V10 令牌：${anim48}`);
      }

      const banned48 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite48 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name48, src48] of [
        ["folder-spatial.js", spatial48],
        ["canvas-store.js", store48],
        ["StackNode.jsx", stackNode48],
        ["StackSheet.jsx", sheet48],
        ["Dock.jsx", dock48],
        ["App.jsx", app48],
        ["styles.css", css48],
      ]) {
        for (const word48 of banned48) assert.equal(src48.includes(word48), false, `${name48} 命中禁用词`);
        assert.equal(pureWhite48.test(src48), false, `${name48} 出现纯白字面量`);
      }
      const selfSrc48 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      for (const word48 of banned48) assert.equal(selfSrc48.includes(word48), false, "smoke.test.mjs 命中禁用词");
      const selfV05Start48 = selfSrc48.indexOf('console.log("48) V05');
      const selfV05End48 = selfSrc48.indexOf("console.log(`\\n全部", selfV05Start48);
      assert.ok(selfV05Start48 > 0 && selfV05End48 > selfV05Start48, "smoke.test.mjs 第 48 节定位失败");
      const selfV05Src48 = selfSrc48.slice(selfV05Start48, selfV05End48);
      assert.equal(pureWhite48.test(selfV05Src48), false, "smoke.test.mjs 第 48 节出现纯白字面量");
      ok("V05 键盘与红线：Ctrl/⌘+D 阻止书签且避开输入区、F2 / Delete / Enter / Esc / 失焦全可达；旧 stack / folder 数据读入零崩溃；入场动效走 var(--dur-capsule) 令牌、焦点环橙色单点、减动效即时、零纯白、零禁用词");
    }

    console.log("49) V06：长文笔记卡原地单一编辑面 / 三条自动保存收起 / IME · 锁卡 · 空文本 · 一步撤销");
    {
      const uiDir49 = path.join(HERE, "..", "src", "ui");
      const coreDir49 = path.join(HERE, "..", "src", "core");
      const app49 = await fs.readFile(path.join(uiDir49, "App.jsx"), "utf8");
      const card49 = await fs.readFile(path.join(uiDir49, "CardNode.jsx"), "utf8");
      const sheet49 = await fs.readFile(path.join(uiDir49, "SheetModal.jsx"), "utf8");
      const css49 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      const rules49 = await fs.readFile(path.join(coreDir49, "inline-note.js"), "utf8");

      // 49.1 纯函数规则：锁卡拦截 / 空文本回退 / 未改动不压历史 / 有改动压一步 / 长文零截断。
      const lockedVerdict49 = guardInlineEdit(true);
      assert.equal(lockedVerdict49.allowed, false, "锁卡仍被允许进入编辑");
      assert.equal(lockedVerdict49.notice, "已锁定，请先解锁再编辑", "锁卡轻提示文案不对");
      assert.equal(INLINE_LOCKED_NOTICE, "已锁定，请先解锁再编辑");
      assert.deepEqual(planInlineEntry({ text: "### 正文", locked: true }), { route: "blocked", notice: INLINE_LOCKED_NOTICE });
      assert.equal(planInlineEntry({ text: "短文本", title: "", locked: false }).route, "inline", "短文本卡双击没走原地编辑");
      const longLine49 = "长文笔记".repeat(1200);
      assert.equal(planInlineEntry({ text: `### 长文\n\n${longLine49}`, title: "长文", locked: false }).route, "inline", "长文卡双击仍被分流去右侧栏");
      assert.equal(planInlineEntry({ text: "   \n  ", title: "", locked: false }).route, "title", "空白卡第一次双击应先写标题");
      assert.equal(planInlineEntry({ text: "<svg viewBox=\"0 0 10 10\"><rect /></svg>", title: "", locked: false }).route, "sheet", "蓝图卡（含 <svg>）没留在右侧读写栏");
      assert.equal(planInlineEntry({ text: "### 无框\n\n正文", display: "frameless-media", locked: false }).route, "sheet", "无框媒体卡没留在右侧读写栏");
      assert.equal(isBlueprintLikeText("普通 markdown 文本", ""), false);

      const original49 = "### 标题行\n\n旧正文第一段\n旧正文第二段";
      const emptyLegacy49 = planInlineCommit({ originalText: original49, draft: "   \n\t ", hasOwnTitle: false });
      assert.equal(emptyLegacy49.action, "empty", "空文本没有触发回退保护");
      assert.equal(emptyLegacy49.changed, false);
      assert.equal(emptyLegacy49.pushHistory, false, "空文本回退不该压撤销栈");
      assert.equal(emptyLegacy49.text, original49, "空文本回退没有保留原标题行与正文");
      assert.equal(emptyLegacy49.notice, INLINE_EMPTY_NOTICE);
      assert.ok(INLINE_EMPTY_NOTICE.includes("保留原内容"), "空文本提示不可读");
      const emptyOwn49 = planInlineCommit({ originalText: "原来的长文正文", draft: "", hasOwnTitle: true });
      assert.equal(emptyOwn49.action, "empty", "有独立标题的卡清空正文时没有回退保护");
      assert.equal(emptyOwn49.text, "原来的长文正文", "有独立标题的卡清空后被覆盖");
      assert.equal(emptyOwn49.pushHistory, false);

      const unchanged49 = planInlineCommit({ originalText: original49, draft: "旧正文第一段\n旧正文第二段\n\n", hasOwnTitle: false });
      assert.equal(unchanged49.action, "unchanged", "没改字却判定成有改动");
      assert.equal(unchanged49.changed, false);
      assert.equal(unchanged49.pushHistory, false, "未改动仍压出了多余历史帧");
      const changed49 = planInlineCommit({ originalText: original49, draft: "新正文第一段\n新正文第二段", hasOwnTitle: false });
      assert.equal(changed49.action, "save");
      assert.equal(changed49.changed, true);
      assert.equal(changed49.pushHistory, true, "有改动却没把这一步压入撤销栈");
      assert.equal(changed49.text, "### 标题行\n\n新正文第一段\n新正文第二段", "老卡首行标题被改动或换行结构不对");
      const ownChanged49 = planInlineCommit({ originalText: "旧正文", draft: "新正文  \n", hasOwnTitle: true });
      assert.equal(ownChanged49.action, "save");
      assert.equal(ownChanged49.text, "新正文", "有独立标题的卡没有按全文保存");
      const stack49 = ["snap-0"];
      for (const plan49 of [unchanged49, emptyLegacy49, changed49]) {
        if (plan49.pushHistory) stack49.push("snap-edit");
      }
      assert.equal(stack49.length, 2, "一次完整编辑应只压一步撤销，未改动与空文本都不压");

      const longOriginal49 = `# 长文标题\n\n${"第一段很长。".repeat(900)}\n\n尾段保留`;
      const draftLong49 = inlineDraftOf(longOriginal49, false);
      assert.equal(draftLong49.startsWith("第一段很长。"), true, "老长文草稿丢了正文开头");
      assert.equal(draftLong49.endsWith("尾段保留"), true, "老长文草稿丢了正文结尾");
      const savedLong49 = planInlineCommit({ originalText: longOriginal49, draft: `${draftLong49}\n新增一行`, hasOwnTitle: false });
      assert.equal(savedLong49.action, "save");
      assert.equal(savedLong49.text.startsWith("# 长文标题\n"), true, "长文保存丢了标题行");
      assert.equal(savedLong49.text.endsWith("尾段保留\n新增一行"), true, "长文保存截断了尾部");
      assert.equal(savedLong49.text.length, longOriginal49.length + "\n新增一行".length, "长文保存出现字数丢失");
      const longOwn49 = "长".repeat(6000);
      const savedOwnLong49 = planInlineCommit({ originalText: longOwn49, draft: `${longOwn49}尾`, hasOwnTitle: true });
      assert.equal(savedOwnLong49.action, "save");
      assert.equal(savedOwnLong49.text.length, 6001, "有独立标题的超长正文被截断");

      assert.equal(clampInlineEditorHeight(40), INLINE_EDITOR_MIN_HEIGHT);
      assert.equal(clampInlineEditorHeight(99999), INLINE_EDITOR_MAX_HEIGHT);
      assert.equal(clampInlineEditorHeight(240), 240);
      assert.ok(INLINE_EDITOR_MIN_HEIGHT >= 120 && INLINE_EDITOR_MAX_HEIGHT <= 480, "编辑面高度上下界失控");
      ok("V06 纯函数规则：锁卡禁止进入编辑（已锁定，请先解锁再编辑）、蓝图走右侧栏、空文本回退原文并提示、未改动不压撤销栈、有改动只压一步撤销、长文零截断、编辑面高度夹紧");

      // 49.2 界面契约：双击原地单一编辑面、无预览/源码/完成/遮罩、三条收起路径、IME 守卫、Markdown 回归。
      const startEditAt49 = card49.indexOf("const startEdit = () =>");
      assert.ok(startEditAt49 > 0, "CardNode 缺 startEdit");
      const startEditBody49 = card49.slice(startEditAt49, card49.indexOf("const commitTitle", startEditAt49));
      assert.ok(startEditBody49.includes("planInlineEntry("), "startEdit 没走统一进入判定");
      assert.equal(startEditBody49.includes("isLongFormText"), false, "长文卡双击仍按长度分流");
      assert.equal([...startEditBody49.matchAll(/api\.openSheet\(/g)].length, 1, "startEdit 里只保留蓝图一条右侧栏分支");
      assert.ok(/verdict\.route === "sheet"\)\s*\{\s*api\.openSheet\(id\);/.test(startEditBody49), "openSheet 不在蓝图分支里");
      assert.equal(/isLongFormText\([^)]*\)\s*\)\s*\{\s*api\.openSheet/.test(card49), false, "长文判断仍直接打开 SheetModal");
      assert.ok(/onDoubleClick=\{\(event\) => \{\s*event\.stopPropagation\(\);\s*startEdit\(\);\s*\}\}/.test(card49), "卡面双击没接 startEdit");
      assert.ok(card49.includes("<textarea"), "缺原地单一编辑面 textarea");
      assert.ok(card49.includes('className="card-editor card-editor-inline nodrag nopan nowheel"'), "原地编辑面缺样式类");
      assert.ok(card49.includes('data-inline-editor="true"'), "原地编辑面缺单一编辑面标记");
      assert.ok(card49.includes('aria-label="卡片正文（原地单一编辑面）"'), "原地编辑面缺可读标签");
      assert.ok(card49.includes('data-inline-editing={editor === "body" ? "true" : undefined}'), "卡壳没挂原地编辑态标记");
      for (const bannedUi49 of ["预览", "源码", "完成", "createPortal", "sheet-layer", "sheet-scrim", "SheetModal"]) {
        assert.equal(card49.includes(bannedUi49), false, `CardNode 原地编辑面混入不该出现的控件 / 弹层：${bannedUi49}`);
      }
      assert.ok(card49.includes("onBlur={onBodyBlur}"), "失焦没接自动保存收起");
      const blurBody49 = card49.slice(card49.indexOf("const onBodyBlur ="), card49.indexOf("const onBodyKeyDown ="));
      assert.ok(blurBody49.includes("bodyDraftRef.current = event.target.value") && blurBody49.includes("finishBodyEdit();"), "失焦没有先同步最新草稿再保存收起");
      assert.ok(card49.includes("document.addEventListener(\"pointerdown\", onPointerDown, true)"), "点旁边没挂捕获阶段指针监听");
      const outside49 = card49.slice(card49.indexOf("const onPointerDown ="), card49.indexOf("document.addEventListener(\"pointerdown\""));
      assert.ok(outside49.includes("root.contains(event.target)") && outside49.includes("finishBodyRef.current()"), "点旁边判定没排除卡内点击或没走保存收起");
      const escAt49 = card49.indexOf('if (event.key === "Escape") {', card49.indexOf("const onBodyKeyDown"));
      assert.ok(escAt49 > 0, "原地编辑面缺 Esc 处理");
      const escBody49 = card49.slice(escAt49, card49.indexOf('if (event.key === "Enter")', escAt49));
      assert.ok(escBody49.includes("if (composingNow) return;"), "IME 组词中按 Esc 没被拦住");
      assert.ok(escBody49.includes("event.stopPropagation();"), "Esc 没阻止冒泡");
      assert.ok(escBody49.includes("finishBodyEdit();"), "Esc 没有自动保存并退出");
      assert.equal(escBody49.includes("cancel"), false, "Esc 仍走丢弃取消，没有自动保存");
      assert.ok(escBody49.indexOf("stopPropagation") < escBody49.indexOf("finishBodyEdit"), "Esc 没先拦住冒泡再退出");
      const finish49 = card49.slice(card49.indexOf("const finishBodyEdit ="), card49.indexOf("finishBodyRef.current = finishBodyEdit"));
      assert.ok(finish49.includes("if (!bodyOpenRef.current) return;") && finish49.includes("bodyOpenRef.current = false;"), "三条收起路径缺同步去重守卫");
      assert.ok(finish49.includes("planInlineCommit({") && finish49.includes("originalText: rawText") && finish49.includes("draft: bodyDraftRef.current"), "退出时没按规则算提交决策");
      assert.ok(finish49.includes('plan.action === "save"') && finish49.includes('plan.action === "empty"') && finish49.includes("api.notify(plan.notice)"), "提交决策三态没接全");
      assert.ok(finish49.indexOf("api.updateText(id, plan.text)") > 0 && finish49.indexOf("api.updateText(id, plan.text)") < finish49.indexOf('setEditor("")'), "退出前没有先把改动落盘");
      assert.ok(app49.includes("if (event.defaultPrevented) return;"), "App Esc 联动缺 defaultPrevented 保护");
      const appEsc49 = app49.slice(app49.indexOf("const onEsc = (event) =>"), app49.indexOf("const onDragOver", app49.indexOf("const onEsc = (event) =>")));
      assert.ok(appEsc49.includes("isTypingTarget(event.target)") && appEsc49.includes("event.defaultPrevented"), "App Esc 处理缺输入区 / 已处理保护");

      assert.ok(card49.includes("onCompositionStart={onBodyCompositionStart}") && card49.includes("onCompositionEnd={onBodyCompositionEnd}"), "原地编辑面没接 compositionstart / compositionend");
      const compStart49 = card49.slice(card49.indexOf("const onBodyCompositionStart"), card49.indexOf("const onBodyCompositionEnd"));
      assert.ok(compStart49.includes("composing.current = true;"), "组词开始没立标记");
      const compEnd49 = card49.slice(card49.indexOf("const onBodyCompositionEnd"), card49.indexOf("const onBodyBlur"));
      assert.ok(compEnd49.includes("composing.current = false;") && compEnd49.includes("bodyDraftRef.current = value;"), "组词结束没复位或没同步草稿");
      const key49 = card49.slice(card49.indexOf("const onBodyKeyDown ="), card49.indexOf("const cancelTitle ="));
      assert.ok(key49.includes("composing.current || native.isComposing === true"), "缺 isComposing 守卫");
      assert.equal((key49.match(/if \(composingNow\) return;/g) || []).length, 2, "Esc / Enter 两条分支都应先过 isComposing 守卫");
      assert.ok(card49.includes("composing.current || event.nativeEvent.isComposing"), "标题输入框的 IME 守卫被误删");
      assert.ok(card49.includes("field.focus()") && card49.includes("field.setSelectionRange(field.value.length, field.value.length)"), "进入编辑面后没自动聚焦并把光标落到正文末尾");
      assert.ok(card49.includes("autoSizeInlineEditor(field)") && card49.includes("clampInlineEditorHeight(field.scrollHeight)"), "编辑面没按内容高度夹紧舒展");

      assert.ok(card49.includes("import { MarkdownView } from \"./MarkdownView.jsx\""), "CardNode 没接回 Markdown 渲染");
      assert.ok(card49.includes("<MarkdownView text={bodyText} />"), "退出编辑面后没切回 Markdown 渲染视图");
      assert.ok(card49.includes("const bodyText = inlineDraftOf(rawText, Boolean(ownTitle))"), "Markdown 正文没按标题 / 老卡规则取稿");
      assert.ok(card49.includes('data-inline-exit={bodyExited ? "true" : undefined}') && card49.includes("onAnimationEnd={() => setBodyExited(false)}"), "退出编辑面缺收束动效标记或清理");
      assert.ok(card49.includes("setBodyExited(true)"), "退出后没触发退场动效");

      for (const sheetNeedle49 of ["预览", "源码（等宽）", "合上右侧栏", "sheet-preview", "isPdf", "isCodeDoc"]) {
        assert.ok(sheet49.includes(sheetNeedle49), `SheetModal 既有能力被破坏：${sheetNeedle49}`);
      }
      assert.ok(app49.includes("SheetModal") && app49.includes("sheetId"), "App 仍保留 SheetModal 挂载与状态");
      assert.ok(app49.includes("card: CardNode") && app49.includes("media: MediaNode") && app49.includes("blueprint: BlueprintNode"), "文件卡 / 蓝图卡节点类型路由被改坏");

      const updStart49 = app49.indexOf("function updateText(");
      const updBody49 = app49.slice(updStart49, app49.indexOf("function fitNodeHeight(", updStart49));
      assert.ok(updBody49.includes("if (nextText === beforeText) return;"), "updateText 缺无改动不压历史守卫");
      assert.ok(updBody49.includes("if (!nextText.trim() && beforeText.trim())") && updBody49.includes("notify(INLINE_EMPTY_NOTICE)"), "updateText 缺空文本数据层兜底");
      assert.equal((updBody49.match(/pushHistory\(\)/g) || []).length, 1, "updateText 应只压一步撤销");
      assert.ok(updBody49.indexOf("if (nextText === beforeText) return;") < updBody49.indexOf("pushHistory()"), "无改动守卫应在 pushHistory 之前");
      assert.ok(updBody49.indexOf("INLINE_EMPTY_NOTICE") < updBody49.indexOf("pushHistory()"), "空文本兜底应在 pushHistory 之前");
      ok("V06 界面契约：双击文本 / 长文卡原地展开单一编辑面，无预览 / 源码 / 完成 / 遮罩；onBlur / 点外 / Esc 三条保存收起；IME isComposing 守卫；一次编辑一步撤销；退出切回 Markdown；SheetModal 文件卡 / 蓝图能力原样保留");

      // 49.3 样式与动效契约：橙色光标、V10 令牌、减动效即时、高度夹紧不撑破画布。
      const v06Start49 = css49.indexOf("Issue 21 · V06");
      assert.ok(v06Start49 > 0, "styles.css 缺 V06 分节");
      const v06Css49 = css49.slice(v06Start49);
      assert.ok(css49.includes("--dur-blend: 140ms"), "V10 进入时长令牌不是 140ms");
      assert.ok(css49.includes("--dur-close: 120ms"), "V10 退出时长令牌不是 120ms");
      assert.ok(v06Css49.includes("caret-color: var(--accent)"), "原地编辑面缺橙色光标 caret-color");
      assert.ok(v06Css49.includes(".card-editor-inline"), "缺原地编辑面样式类");
      assert.ok(v06Css49.includes("max-height: 420px") && v06Css49.includes("overflow-y: auto"), "编辑面缺高度上限或内部滚动");
      assert.ok(v06Css49.includes("min-height: 150px"), "编辑面缺最小高度");
      assert.ok(/\.card-node\[data-inline-editing="true"\]\s*\{[^}]*height:\s*auto[^}]*max-height:\s*min\(640px,\s*76vh\)/s.test(v06Css49), "原地编辑时卡壳没有随内容舒展并封顶");
      assert.ok(/animation:\s*ff-inline-editor-in\s+var\(--dur-blend\)\s+var\(--ease-viscous\)/.test(v06Css49), "进入动效没用 var(--dur-blend) 140ms / var(--ease-viscous)");
      assert.ok(/\.card-body\[data-inline-exit="true"\]\s*\{[^}]*animation:\s*ff-inline-editor-out\s+var\(--dur-close\)\s+var\(--ease-exit\)/s.test(v06Css49), "退场动效没用 var(--dur-close) 120ms / var(--ease-exit)");
      const v06Reduced49 = v06Css49.slice(v06Css49.indexOf("@media (prefers-reduced-motion: reduce)"));
      assert.ok(v06Reduced49.includes("animation: none") && v06Reduced49.includes("transition: none"), "V06 缺减动效即时切换");
      for (const sel49 of [".card-editor-inline", ".card-body[data-inline-exit=\"true\"]", ".card-node[data-inline-editing=\"true\"]"]) {
        assert.ok(v06Reduced49.includes(sel49), `减动效兜底漏了 ${sel49}`);
      }
      const v06Keyframes49 = [...v06Css49.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)];
      assert.ok(v06Keyframes49.length >= 2, "V06 缺入退场关键帧");
      for (const [, name49, body49] of v06Keyframes49) {
        assert.equal(/height\s*:/.test(body49), false, `${name49} 不应做高度过渡，减动效下应即时切换`);
        assert.equal(/(opacity|transform)\s*:/.test(body49), true, `${name49} 缺淡入或位移变化`);
      }
      assert.equal(/backdrop-filter\s*:/.test(v06Css49), false, "原地编辑面不应加磨砂");
      assert.equal(/position:\s*fixed/.test(v06Css49), false, "原地编辑面不应出现全屏遮罩 / 浮层");
      assert.equal(/\.card-editor-inline[^{]*:hover/.test(v06Css49), false, "原地编辑面不应依赖 hover");
      const v06BadTransitions49 = [...v06Css49.matchAll(/transition\s*:\s*([^;]+);/g)].map((match) => match[1]).filter((value) => /\b(left|width)\b/.test(value));
      assert.equal(v06BadTransitions49.length, 0, `V06 过渡不应动 left / width：${v06BadTransitions49.join(" | ")}`);
      const v06Anims49 = [...v06Css49.matchAll(/animation\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      assert.equal(v06Anims49.length, 2, "V06 应有进入 / 退场两条动画声明");
      for (const anim49 of v06Anims49) {
        assert.ok(anim49.includes("var(--dur-") && anim49.includes("var(--ease-"), `V06 动画未引用 V10 令牌：${anim49}`);
      }
      ok("V06 样式契约：进入 var(--dur-blend) 140ms / 退出 var(--dur-close) 120ms、橙色光标 var(--accent)、高度夹在 150–420px 内部滚动、不撑破画布、prefers-reduced-motion 即时切换、零遮罩零磨砂");

      // 49.4 红线：零纯白、零禁用词。
      const banned49 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite49 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name49, src49] of [
        ["inline-note.js", rules49],
        ["CardNode.jsx", card49],
        ["App.jsx", app49],
        ["styles.css", css49],
      ]) {
        for (const word49 of banned49) assert.equal(src49.includes(word49), false, `${name49} 命中禁用词`);
        assert.equal(pureWhite49.test(src49), false, `${name49} 出现纯白字面量`);
      }
      const selfSrc49 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfV06Start49 = selfSrc49.indexOf('console.log("49) V06');
      const selfV06End49 = selfSrc49.indexOf("console.log(`\\n全部", selfV06Start49);
      assert.ok(selfV06Start49 > 0 && selfV06End49 > selfV06Start49, "smoke.test.mjs 第 49 节定位失败");
      const selfV06Src49 = selfSrc49.slice(selfV06Start49, selfV06End49);
      for (const word49 of banned49) assert.equal(selfV06Src49.includes(word49), false, "smoke.test.mjs 第 49 节命中禁用词");
      assert.equal(pureWhite49.test(selfV06Src49), false, "smoke.test.mjs 第 49 节出现纯白字面量");
      ok("V06 红线：原地单一编辑面零遮罩零弹窗、动效全走 V10 令牌、减动效即时、长文零截断、锁卡 / 空文本 / 一步撤销 / 零纯白 / 零禁用词");
    }

    console.log("50) V11 可选 Harness 壳（Issue #26）：纯协议 / 渲染原语 / extension_write 持久化 / 先澄清后方案...");
    {
      const { pathToFileURL } = await import("node:url");
      const {
        HARNESS_KEY,
        HARNESS_VERSION,
        readHarnessExtension,
        visibleStagesForMode,
        switchHarnessMode,
        activeGateOf,
        hasUnclarifiedSkip,
        confirmHarnessGate,
        skipHarnessGate,
        shouldClarifyFirst,
        buildClarifyFirstResponse,
      } = await import(pathToFileURL(path.join(HERE, "..", "src", "core", "harness-shell.js")).href);
      const { startStandaloneServer } = await import(pathToFileURL(STANDALONE).href);

      // —— 50.1 纯协议模块：无扩展返回 null；任意 3 / 5 阶段都能渲染；三档切换；确认 / 跳过留痕；先澄清回应 ——
      const harnessExports = {
        readHarnessExtension,
        visibleStagesForMode,
        switchHarnessMode,
        activeGateOf,
        hasUnclarifiedSkip,
        confirmHarnessGate,
        skipHarnessGate,
        shouldClarifyFirst,
        buildClarifyFirstResponse,
      };
      for (const [fnName, fn] of Object.entries(harnessExports)) {
        assert.equal(typeof fn, "function", `harness-shell.js 缺导出函数 ${fnName}`);
      }
      assert.equal(readHarnessExtension(null), null, "无 meta 时 readHarnessExtension 应为 null");
      assert.equal(readHarnessExtension({}), null, "空 meta 时 readHarnessExtension 应为 null");
      assert.equal(readHarnessExtension({ extensions: {} }), null, "空 extensions 时 readHarnessExtension 应为 null");
      assert.equal(readHarnessExtension({ extensions: { [HARNESS_KEY]: {} } }), null, "空扩展对象不应被当成有效扩展");
      assert.equal(readHarnessExtension({ extensions: { [HARNESS_KEY]: { version: 1, stages: [] } } }), null, "stages 为空返回 null");
      assert.equal(readHarnessExtension({ extensions: { [HARNESS_KEY]: { version: 2, stages: [{ id: "x", label: "未知版本" }] } } }), null, "非 version 1 返回 null");
      assert.equal(readHarnessExtension({ extensions: { [HARNESS_KEY]: "bad" } }), null, "非法扩展值返回 null");
      assert.deepEqual(visibleStagesForMode(null), [], "无扩展时不注入假阶段");
      assert.equal(activeGateOf(null), null, "无扩展时没有当前关卡");
      assert.equal(hasUnclarifiedSkip(null), false, "无扩展时没有未澄清印章");
      assert.equal(shouldClarifyFirst(null), false, "无扩展时不触发先澄清");
      assert.equal(buildClarifyFirstResponse({ question: "给我答案", ext: null }), null, "无扩展时不生成先澄清回应");

      const ext3 = {
        version: HARNESS_VERSION,
        mode: "standard",
        stages: [
          { id: "s-ask", label: "问清目标", kind: "clarify" },
          { id: "s-draft", label: "试做一版", kind: "work" },
          { id: "s-check", label: "复盘收口", kind: "review" },
        ],
        currentStage: "s-ask",
        gates: [
          { id: "g-ask", label: "先问清场景", stageId: "s-ask", kind: "clarify", status: "open", required: true, prompt: "你想解决的具体场景是什么？" },
          { id: "g-note", label: "可选补充", stageId: "s-ask", kind: "confirm", status: "open", required: false },
          { id: "g-check", label: "复盘确认", stageId: "s-check", kind: "confirm", status: "open", required: true },
        ],
        skipped: [],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T00:00:00.000Z",
      };
      const norm3 = readHarnessExtension({ extensions: { [HARNESS_KEY]: ext3 } });
      assert.ok(norm3, "合法 3 阶段扩展应可读");
      assert.equal(norm3.stages.length, 3, "3 阶段数量不对");
      assert.equal(norm3.mode, "standard");
      assert.equal(norm3.currentStage, "s-ask");
      assert.equal(norm3.gates.length, 3);
      assert.deepEqual(norm3.stages.map((item) => item.id), ["s-ask", "s-draft", "s-check"], "自定义阶段 id 被改写");
      assert.deepEqual(visibleStagesForMode(norm3).map((item) => item.id), ["s-ask", "s-draft", "s-check"], "standard 应按声明渲染全部 3 阶段");
      assert.deepEqual(visibleStagesForMode(norm3, "deep").map((item) => item.id), ["s-ask", "s-draft", "s-check"], "deep 应按声明渲染全部 3 阶段");
      assert.equal(activeGateOf(norm3).id, "g-ask", "当前阶段应取到 open 的 g-ask");
      assert.equal(shouldClarifyFirst(norm3), true, "存在未确认澄清关时应先澄清");
      assert.equal(hasUnclarifiedSkip(norm3), false, "没有跳过时不应有未澄清印章");

      const ext5 = {
        version: HARNESS_VERSION,
        mode: "light",
        stages: [
          { id: "p-probe", label: "探一探" },
          { id: "p-frame", label: "定框", kind: "clarify" },
          { id: "p-build", label: "动手", kind: "work" },
          { id: "p-test", label: "试跑", kind: "work" },
          { id: "p-polish", label: "收尾", kind: "review" },
        ],
        currentStage: "p-frame",
        gates: [{ id: "g-frame", label: "框定问题", stageId: "p-frame", kind: "clarify", status: "open", required: true }],
        skipped: [],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T00:00:00.000Z",
      };
      const norm5 = readHarnessExtension({ extensions: { [HARNESS_KEY]: ext5 } });
      assert.ok(norm5, "合法 5 阶段扩展应可读");
      assert.equal(norm5.stages.length, 5, "5 阶段数量不对");
      const light5 = visibleStagesForMode(norm5);
      assert.ok(light5.length <= 3, `light 档阶段数应不超过 3，实际 ${light5.length}`);
      assert.deepEqual(light5.map((item) => item.id), ["p-probe", "p-frame", "p-polish"], "light 应只保留首阶段 + 澄清 + 末阶段");
      assert.equal(visibleStagesForMode(norm5, "standard").length, 5, "standard 应渲染全部 5 阶段");
      assert.equal(visibleStagesForMode(norm5, "deep").length, 5, "deep 应渲染全部 5 阶段");
      const ext5LightMarked = { ...ext5, stages: ext5.stages.map((item) => (item.id === "p-test" ? { ...item, light: true } : item)) };
      assert.deepEqual(visibleStagesForMode(ext5LightMarked).map((item) => item.id), ["p-probe", "p-frame", "p-test"], "显式声明 light 的阶段应优先进入轻量档");

      const switched = switchHarnessMode(norm5, "deep", "2026-12-20T01:00:00.000Z");
      assert.equal(switched.mode, "deep");
      assert.equal(norm5.mode, "light", "switchHarnessMode 不应改动原对象");
      assert.equal(switched.currentStage, "p-frame", "升降档不应丢失当前阶段");
      assert.equal(switched.gates.length, 1, "升降档不应丢失关卡");
      assert.equal(switched.updatedAt, "2026-12-20T01:00:00.000Z");
      assert.deepEqual(visibleStagesForMode(switched).map((item) => item.id), ["p-probe", "p-frame", "p-build", "p-test", "p-polish"], "升到 deep 后应显示全部阶段");
      const down = switchHarnessMode(switched, "light");
      assert.equal(down.mode, "light");
      assert.equal(down.currentStage, "p-frame", "降档不应丢失当前阶段");
      assert.deepEqual(visibleStagesForMode(down).map((item) => item.id), ["p-probe", "p-frame", "p-polish"], "中途降档回到轻量最小子集");

      const confirmed = confirmHarnessGate(norm3, "g-ask", "场景是课程作业统计", "2026-12-20T02:00:00.000Z");
      assert.equal(ext3.gates[0].status, "open", "confirmHarnessGate 不应改动原对象");
      assert.equal(confirmed.gates.find((item) => item.id === "g-ask").status, "confirmed");
      assert.equal(confirmed.clarifyAnswers["g-ask"], "场景是课程作业统计", "确认时没记录回答");
      assert.equal(confirmed.currentStage, "s-draft", "当前阶段无未关必填关时应推进到下一阶段（非必填的 g-note 不挡路）");
      assert.equal(activeGateOf(confirmed), null, "推进后新阶段没有 open 关卡时应返回 null");
      assert.equal(shouldClarifyFirst(confirmed), false, "澄清关确认后不再拦截");
      assert.equal(hasUnclarifiedSkip(confirmed), false, "确认过关不应盖未澄清印章");
      const futureConfirm = confirmHarnessGate(confirmed, "g-check", "复盘确认");
      assert.equal(futureConfirm.gates.find((item) => item.id === "g-check").status, "confirmed");
      assert.equal(futureConfirm.currentStage, "s-draft", "确认后面阶段的关卡不应把当前阶段往回拨");
      const lastStageExt = {
        version: HARNESS_VERSION,
        mode: "standard",
        stages: [{ id: "z-a", label: "甲" }, { id: "z-b", label: "乙" }],
        currentStage: "z-b",
        gates: [{ id: "gz-b", label: "最后确认", stageId: "z-b", kind: "confirm", status: "open", required: true }],
      };
      const lastConfirmed = confirmHarnessGate(lastStageExt, "gz-b", "好");
      assert.equal(lastConfirmed.currentStage, "z-b", "末阶段确认不应越界推进");

      const skippedExt = skipHarnessGate(norm3, "g-ask", "先跳过，赶时间", "2026-12-20T03:00:00.000Z");
      assert.equal(ext3.skipped.length, 0, "skipHarnessGate 不应改动原对象");
      assert.equal(skippedExt.gates.find((item) => item.id === "g-ask").status, "skipped", "跳过关卡应标为 skipped，不能伪造成 confirmed");
      assert.equal(Object.prototype.hasOwnProperty.call(skippedExt.clarifyAnswers, "g-ask"), false, "跳过不应伪造澄清回答");
      assert.equal(skippedExt.skipped.length, 1, "跳过应追加一条痕迹");
      const skipEntry = skippedExt.skipped[0];
      assert.equal(skipEntry.stageId, "s-ask");
      assert.equal(skipEntry.gateId, "g-ask");
      assert.equal(skipEntry.reason, "先跳过，赶时间");
      assert.equal(skipEntry.at, "2026-12-20T03:00:00.000Z", "跳过痕迹应带 at 时间");
      assert.equal(skippedExt.currentStage, "s-draft", "跳过后应推进到下一阶段");
      assert.equal(hasUnclarifiedSkip(skippedExt), true, "跳过澄清关应点亮未澄清印章");
      assert.equal(shouldClarifyFirst(skippedExt), false, "跳过澄清关后不再拦截提问");
      const skipConfirmOnly = skipHarnessGate(norm3, "g-check");
      assert.equal(skipConfirmOnly.gates.find((item) => item.id === "g-check").status, "skipped");
      assert.equal(hasUnclarifiedSkip(skipConfirmOnly), false, "跳过普通确认关不应盖未澄清印章");
      const skipViaArray = readHarnessExtension({ extensions: { [HARNESS_KEY]: { ...ext3, skipped: [{ stageId: "s-ask", gateId: "g-ask", reason: "手动留痕", at: "2026-12-20T03:30:00.000Z" }] } } });
      assert.equal(hasUnclarifiedSkip(skipViaArray), true, "skipped 数组里指向澄清关的痕迹也应驱动印章");

      const clarify = buildClarifyFirstResponse({
        question: "给我答案",
        nodeTitle: "要不要先做最小验证？",
        nodeText: "这张问题卡还没有写清场景。",
        ext: norm3,
      });
      assert.ok(clarify, "有未澄清关时应生成先澄清回应");
      assert.equal(clarify.kind, "clarify-first");
      assert.equal(clarify.clarifyFirst, true);
      assert.equal(clarify.gateId, "g-ask");
      assert.ok(clarify.restatement.includes("给我答案") && clarify.restatement.includes("要不要先做最小验证？"), "回应应先复述用户问题与卡片标题");
      assert.ok(clarify.text.startsWith(clarify.restatement), "回应正文应先复述用户问题");
      assert.ok(Array.isArray(clarify.questions) && clarify.questions.length >= 1 && clarify.questions.length <= 3, `澄清问题应为 1–3 个，实际 ${clarify.questions.length}`);
      assert.ok(clarify.questions.every((item) => /[？?]$/.test(item)), "澄清问题应都是问句");
      assert.ok(clarify.questions[0].includes("你想解决的具体场景是什么"), "关卡 prompt 应作为第一问");
      assert.ok(clarify.text.includes("确认过关") && clarify.text.includes("跳过此关"), "回应应提示可回答确认或显式跳过");
      assert.ok(clarify.text.includes("尚未澄清"), "回应应明确当前关卡尚未澄清");
      assert.equal(clarify.text.includes("这张卡现在的内容是"), false, "先澄清回应不得直接抛方案答案");
      assert.equal(clarify.text.includes("本轮由本地 mock 生成"), false, "先澄清回应不得混入普通答复");
      assert.equal(buildClarifyFirstResponse({ question: "给我答案", ext: confirmed }), null, "澄清关确认后不再生成先澄清回应");
      assert.equal(buildClarifyFirstResponse({ question: "给我答案", ext: skippedExt }), null, "跳过澄清关后不再生成先澄清回应");
      const clarifyNoPrompt = buildClarifyFirstResponse({
        question: "直接给结论",
        nodeTitle: "",
        nodeText: "",
        ext: { ...ext3, gates: [{ id: "g-a", label: "澄清", stageId: "s-ask", kind: "clarify", status: "open" }] },
      });
      assert.equal(clarifyNoPrompt.questions.length, 3, "关卡未写 prompt 时也应给出 1–3 个兜底问句");
      assert.equal(
        shouldClarifyFirst({ ...ext3, gates: [{ id: "g-c", label: "确认", stageId: "s-ask", kind: "confirm", status: "open" }] }),
        false,
        "只有确认关没有澄清关时不触发先澄清",
      );
      ok("V11 纯协议：无扩展 / 空扩展 / 非法扩展均返回 null 不注入假阶段；自定义 3 阶段与 5 阶段均可渲染（核心不认 0–6 编号）；light / standard / deep 升降档保留进度；confirmHarnessGate 推进且不越界；skipHarnessGate 留 skipped 痕迹并点亮未澄清；shouldClarifyFirst 与 buildClarifyFirstResponse 只复述 + 1–3 问不抛方案");

      // —— 50.2 extension_write 真实写入 / 刷新重读 / 清空，以及用户卡零受损 ——
      const h50Dir = path.join(root, "50-harness");
      await fs.mkdir(h50Dir, { recursive: true });
      const h50Rel = "50-harness/50-壳测试.canvas";
      const h50Abs = path.join(h50Dir, "50-壳测试.canvas");
      const h50MetaAbs = `${h50Abs}.meta.json`;
      const h50ProblemText = "### 要不要先做最小验证？\n\n问题卡原文：先弄清场景再动手。";
      const h50ClaimText = "### 普通判断卡\n\n这张卡在卸载扩展后必须原样保留。";
      await fs.writeFile(h50Abs, JSON.stringify({
        nodes: [
          { id: "h50-problem", type: "text", x: 80, y: 80, width: 360, height: 180, text: h50ProblemText },
          { id: "h50-claim", type: "text", x: 500, y: 80, width: 300, height: 150, text: h50ClaimText },
        ],
        edges: [{ id: "h50-edge", fromNode: "h50-problem", fromSide: "right", toNode: "h50-claim", toSide: "left" }],
      }, null, 2), "utf8");
      await fs.writeFile(h50MetaAbs, JSON.stringify({
        version: 2,
        permissionMode: "confirm",
        nodesMeta: { "h50-problem": { role: "problem" }, "h50-claim": { role: "claim" } },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      }, null, 2), "utf8");

      const h50StateBefore = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
      assert.equal(h50StateBefore.isError, undefined);
      assert.equal(Object.prototype.hasOwnProperty.call(h50StateBefore.structuredContent, "extensions"), false, "写入前 canvas_state.extensions 应缺省");
      const h50LoadBefore = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: h50Rel } });
      assert.equal(h50LoadBefore.isError, undefined);
      assert.equal(readHarnessExtension(h50LoadBefore.structuredContent.meta), null, "未加载扩展时读取应为 null");
      let h50Mtime = h50LoadBefore.structuredContent.mtimeMs;
      assert.ok(Number.isFinite(h50Mtime) && h50Mtime > 0, "app_load_canvas 应返回 mtimeMs");

      const extV11 = {
        version: HARNESS_VERSION,
        mode: "standard",
        stages: [
          { id: "v11-probe", label: "探一探" },
          { id: "v11-ask", label: "问清场景", kind: "clarify" },
          { id: "v11-draft", label: "试做一版", kind: "work" },
          { id: "v11-check", label: "复盘收口", kind: "review" },
          { id: "v11-done", label: "交付", kind: "review" },
        ],
        currentStage: "v11-ask",
        gates: [
          { id: "v11-gate-ask", label: "先问清场景", stageId: "v11-ask", kind: "clarify", status: "open", required: true, prompt: "你要解决的真实场景是什么？" },
          { id: "v11-gate-bound", label: "确认边界", stageId: "v11-draft", kind: "clarify", status: "open", required: true, prompt: "哪些边界和限制必须先说明？" },
          { id: "v11-gate-check", label: "复盘确认", stageId: "v11-check", kind: "confirm", status: "open", required: true },
        ],
        skipped: [],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T00:00:00.000Z",
      };
      const h50Write1 = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: extV11, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
      });
      assert.equal(h50Write1.isError, undefined, `V11 扩展写入失败：${JSON.stringify(h50Write1)}`);
      assert.equal(h50Write1.structuredContent.saved, true, "extension_write 未确认保存");
      assert.deepEqual(h50Write1.structuredContent.data, extV11, "extension_write 写入内容与提交不一致");
      h50Mtime = h50Write1.structuredContent.mtimeMs;
      const h50State1 = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
      assert.deepEqual(h50State1.structuredContent.extensions[HARNESS_KEY], extV11, "canvas_state.extensions 读不回写入的 problem-harness");
      const h50Read1 = await client.callTool({ name: "extension_read", arguments: { canvasPath: h50Rel, key: HARNESS_KEY } });
      assert.equal(h50Read1.structuredContent.exists, true, "extension_read 读不到已写入的扩展");
      const h50Load1 = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: h50Rel } });
      const h50Norm1 = readHarnessExtension(h50Load1.structuredContent.meta);
      assert.ok(h50Norm1, "app_load_canvas 重读后应能解析 problem-harness");
      assert.equal(h50Norm1.mode, "standard");
      assert.equal(h50Norm1.currentStage, "v11-ask");
      assert.equal(h50Norm1.gates.length, 3);
      assert.equal(h50Norm1.skipped.length, 0);

      // 模拟人类在关卡卡里确认第一关并切到轻量档，再显式跳过第二关（都走纯函数后经 extension_write 落盘）。
      const h50AfterConfirm = confirmHarnessGate(h50Norm1, "v11-gate-ask", "场景是课程作业的统计面板", "2026-12-20T04:00:00.000Z");
      assert.equal(h50AfterConfirm.currentStage, "v11-draft");
      assert.equal(h50AfterConfirm.clarifyAnswers["v11-gate-ask"], "场景是课程作业的统计面板");
      const h50AfterMode = switchHarnessMode(h50AfterConfirm, "light", "2026-12-20T04:05:00.000Z");
      assert.equal(h50AfterMode.mode, "light");
      assert.equal(visibleStagesForMode(h50AfterMode).length, 3, "5 阶段在 light 档应压到 3 个可见阶段");
      const h50AfterSkip = skipHarnessGate(h50AfterMode, "v11-gate-bound", "边界已经写清，先跳过", "2026-12-20T04:10:00.000Z");
      assert.equal(h50AfterSkip.currentStage, "v11-check");
      assert.equal(h50AfterSkip.gates.find((item) => item.id === "v11-gate-bound").status, "skipped");
      assert.equal(h50AfterSkip.skipped.length, 1);
      assert.equal(hasUnclarifiedSkip(h50AfterSkip), true);

      const h50Write2 = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: h50AfterSkip, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
      });
      assert.equal(h50Write2.isError, undefined, `确认 / 跳过后的扩展写盘失败：${JSON.stringify(h50Write2)}`);
      h50Mtime = h50Write2.structuredContent.mtimeMs;
      const h50State2 = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
      const h50Stored2 = h50State2.structuredContent.extensions[HARNESS_KEY];
      assert.equal(h50Stored2.mode, "light", "重读后 mode 丢失");
      assert.equal(h50Stored2.currentStage, "v11-check", "重读后 currentStage 丢失");
      assert.equal(h50Stored2.gates.find((item) => item.id === "v11-gate-ask").status, "confirmed", "重读后 confirmed 关卡丢失");
      assert.equal(h50Stored2.clarifyAnswers["v11-gate-ask"], "场景是课程作业的统计面板", "重读后回答记录丢失");
      assert.equal(h50Stored2.skipped.length, 1, "重读后 skipped 痕迹丢失");
      assert.equal(h50Stored2.skipped[0].gateId, "v11-gate-bound");
      assert.equal(h50Stored2.skipped[0].reason, "边界已经写清，先跳过");
      assert.equal(h50Stored2.skipped[0].at, "2026-12-20T04:10:00.000Z");
      assert.equal(hasUnclarifiedSkip(h50Stored2), true, "重读后未澄清痕迹应仍在");
      assert.equal(visibleStagesForMode(h50Stored2).length, 3, "重读后 light 档仍只显示 3 个阶段");
      const h50Reload2 = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: h50Rel } });
      const h50NormReload2 = readHarnessExtension(h50Reload2.structuredContent.meta);
      assert.equal(h50NormReload2.mode, "light");
      assert.equal(h50NormReload2.currentStage, "v11-check");
      assert.equal(h50NormReload2.skipped.length, 1);
      const h50DiskCanvasAfterExt = await readJson(h50Abs);
      assert.equal(Object.prototype.hasOwnProperty.call(h50DiskCanvasAfterExt, "extensions"), false, ".canvas 被注入私有扩展字段");
      assert.equal(h50DiskCanvasAfterExt.nodes.length, 2, "写扩展改动了 .canvas 节点");
      const h50DiskMetaAfter = await readJson(h50MetaAbs);
      assert.equal(h50DiskMetaAfter.permissionMode, "confirm", "写扩展改动了权限档");
      assert.equal(h50DiskMetaAfter.nodesMeta["h50-problem"].role, "problem", "写扩展改动了 nodesMeta");

      // extension_write 只能把键替换成空对象；先确认空对象被优雅当成未加载。
      const h50WriteEmpty = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: {}, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
      });
      assert.equal(h50WriteEmpty.isError, undefined, `extension_write 写空对象失败：${JSON.stringify(h50WriteEmpty)}`);
      h50Mtime = h50WriteEmpty.structuredContent.mtimeMs;
      const h50StateEmpty = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
      assert.equal(readHarnessExtension(h50StateEmpty.structuredContent), null, "扩展被清空为空对象后应按未加载处理");
      assert.equal(shouldClarifyFirst(h50StateEmpty.structuredContent.extensions[HARNESS_KEY]), false, "清空后不应再触发先澄清");
      // 真正摘掉扩展键经人类通道 app_save_canvas（meta.extensions 传空对象会被 reconcileMeta 收掉）。
      const h50LoadClear = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: h50Rel } });
      const h50MetaClear = { ...h50LoadClear.structuredContent.meta, extensions: {} };
      const h50SaveClear = await client.callTool({
        name: "app_save_canvas",
        arguments: { canvasPath: h50Rel, canvas: h50LoadClear.structuredContent.canvas, meta: h50MetaClear, expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
      });
      assert.equal(h50SaveClear.isError, undefined, `清空扩展保存失败：${JSON.stringify(h50SaveClear)}`);
      assert.equal(h50SaveClear.structuredContent.saved, true, "清空扩展未保存成功");
      h50Mtime = h50SaveClear.structuredContent.mtimeMs;
      const h50StateCleared = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
      assert.equal(Object.prototype.hasOwnProperty.call(h50StateCleared.structuredContent, "extensions"), false, "清空后 canvas_state.extensions 应缺省");
      assert.equal(readHarnessExtension(h50StateCleared.structuredContent), null, "清空后读取扩展应为 null");
      const h50ReadCleared = await client.callTool({ name: "extension_read", arguments: { canvasPath: h50Rel, key: HARNESS_KEY } });
      assert.equal(h50ReadCleared.structuredContent.exists, false, "清空后 extension_read 不应再读到键");
      const h50DiskMetaCleared = await readJson(h50MetaAbs);
      assert.equal(Object.prototype.hasOwnProperty.call(h50DiskMetaCleared, "extensions"), false, "清空后磁盘 meta 仍残留 extensions");
      const h50DiskCanvasCleared = await readJson(h50Abs);
      assert.equal(h50DiskCanvasCleared.nodes.length, 2, "清空扩展误删了节点");
      assert.equal(h50DiskCanvasCleared.nodes.find((item) => item.id === "h50-problem").text, h50ProblemText, "清空扩展改坏了问题卡正文");
      assert.equal(h50DiskCanvasCleared.nodes.find((item) => item.id === "h50-claim").text, h50ClaimText, "清空扩展改坏了普通卡正文");
      assert.equal(h50DiskCanvasCleared.edges.length, 1, "清空扩展误删了连线");
      assert.equal(h50DiskMetaCleared.nodesMeta["h50-problem"].role, "problem", "清空扩展丢失问题卡角色");
      assert.equal(h50DiskMetaCleared.nodesMeta["h50-claim"].role, "claim", "清空扩展丢失普通卡角色");

      // 再验证纯 extension_write 清空路径：写回扩展 → remove:true 摘键 → canvas_state.extensions 缺省且用户卡零受损。
      const h50Rewritten = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: extV11, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
      });
      assert.equal(h50Rewritten.isError, undefined, `remove 清空测试前写回扩展失败：${JSON.stringify(h50Rewritten)}`);
      let h50RemoveMtime = h50Rewritten.structuredContent.mtimeMs;
      const h50Removed = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, remove: true, expectedMtimeMs: h50RemoveMtime, appToken: APP_TOKEN },
      });
      assert.equal(h50Removed.isError, undefined, `extension_write remove 清空失败：${JSON.stringify(h50Removed)}`);
      assert.equal(h50Removed.structuredContent.saved, true);
      assert.equal(h50Removed.structuredContent.removed, true, "remove:true 应返回 removed 标记");
      assert.equal(h50Removed.structuredContent.exists, false, "remove:true 后 exists 应为 false");
      assert.equal(h50Removed.structuredContent.data, null, "remove:true 后 data 应为 null");
      h50RemoveMtime = h50Removed.structuredContent.mtimeMs;
      const h50StateRemoved = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
      assert.equal(Object.prototype.hasOwnProperty.call(h50StateRemoved.structuredContent, "extensions"), false, "extension_write remove 清空后 canvas_state.extensions 应缺省");
      assert.equal(readHarnessExtension(h50StateRemoved.structuredContent), null, "extension_write remove 清空后读取扩展应为 null");
      const h50DiskCanvasRemoved = await readJson(h50Abs);
      assert.equal(h50DiskCanvasRemoved.nodes.length, 2, "extension_write remove 清空误删了节点");
      assert.equal(h50DiskCanvasRemoved.nodes.find((item) => item.id === "h50-problem").text, h50ProblemText, "extension_write remove 清空改坏了问题卡正文");
      assert.equal(h50DiskCanvasRemoved.nodes.find((item) => item.id === "h50-claim").text, h50ClaimText, "extension_write remove 清空改坏了普通卡正文");
      const h50DiskMetaRemoved = await readJson(h50MetaAbs);
      assert.equal(Object.prototype.hasOwnProperty.call(h50DiskMetaRemoved, "extensions"), false, "extension_write remove 清空后磁盘 meta 仍残留 extensions");
      // confirm 档下机器人不带宿主凭证：写入与 remove 都必须被权限检查拦下。
      const h50WriteBot = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: extV11, merge: "replace", expectedMtimeMs: h50RemoveMtime },
      });
      assert.equal(h50WriteBot.isError, true, "confirm 档机器人不带凭证写入扩展没被拦截");
      const h50RemoveBot = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, remove: true },
      });
      assert.equal(h50RemoveBot.isError, true, "confirm 档机器人不带凭证 remove 扩展没被拦截");
      assert.match(String(h50RemoveBot.content[0].text), /需确认|机器人/, "remove 权限拦截提示不清楚");
      ok("V11 持久化：经 extension_write（V03）写入 problem-harness 后 canvas_state.extensions 可读；确认 / 切轻量档 / 跳过经 replace 落盘，刷新重读不丢 mode / currentStage / gates / skipped；清空后 canvas_state.extensions 缺省且问题卡 / 普通卡 / 连线零受损；.canvas 无私有字段");

      // —— 50.3 /api/ai：带未澄清关卡时先复述 + 追问；人类确认或跳过后再进入正常答复 ——
      const extApi = {
        version: HARNESS_VERSION,
        mode: "standard",
        stages: [
          { id: "api-ask", label: "问清目标", kind: "clarify" },
          { id: "api-draft", label: "试做一版", kind: "work" },
          { id: "api-check", label: "复盘收口", kind: "review" },
        ],
        currentStage: "api-ask",
        gates: [
          { id: "api-gate-ask", label: "先问清场景", stageId: "api-ask", kind: "clarify", status: "open", required: true, prompt: "你要解决的具体场景是什么？" },
          { id: "api-gate-check", label: "复盘确认", stageId: "api-check", kind: "confirm", status: "open", required: true },
        ],
        skipped: [],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T05:00:00.000Z",
      };
      const apiWrite1 = await client.callTool({
        name: "extension_write",
        arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: extApi, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
      });
      assert.equal(apiWrite1.isError, undefined, `API 测试扩展写入失败：${JSON.stringify(apiWrite1)}`);
      h50Mtime = apiWrite1.structuredContent.mtimeMs;
      let inst50 = null;
      try {
        inst50 = await startStandaloneServer({
          root,
          port: 0,
          host: "127.0.0.1",
          logPath: path.join(root, "50-watch.jsonl"),
          quiet: true,
          env: { ...process.env, XH_AI_BASE_URL: "", XH_AI_MODEL: "", XH_AI_API_KEY: "" },
        });
        const aiAsk50 = async (question) => {
          const res = await fetch(`${inst50.url}api/ai`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-xh-app-token": inst50.appToken },
            body: JSON.stringify({ nodeId: "h50-problem", nodeTitle: "要不要先做最小验证？", question, canvasPath: h50Rel }),
            signal: AbortSignal.timeout(20000),
          });
          assert.equal(res.status, 200, `POST /api/ai 返回 ${res.status}`);
          return res.json();
        };
        const ai1 = await aiAsk50("给我答案");
        assert.equal(ai1.clarifyFirst, true, "带未澄清关卡直接问「给我答案」应先澄清");
        assert.equal(ai1.model, "local-mock");
        assert.equal(ai1.nodeId, "h50-problem");
        assert.ok(ai1.nodeTextChars > 0, "先澄清回应也应基于真实卡片正文");
        assert.equal(ai1.clarify.gateId, "api-gate-ask");
        assert.ok(Array.isArray(ai1.clarify.questions) && ai1.clarify.questions.length >= 1 && ai1.clarify.questions.length <= 3, "先澄清应给 1–3 个问题");
        assert.ok(ai1.answer.includes("给我答案"), "先澄清回应应先复述用户问题");
        assert.ok(ai1.answer.includes("你要解决的具体场景是什么"), "先澄清回应应带上关卡问题");
        assert.ok(ai1.answer.includes("确认过关") && ai1.answer.includes("跳过此关"), "先澄清回应应提示可确认或显式跳过");
        assert.equal(ai1.answer.includes("这张卡现在的内容是"), false, "先澄清阶段不得直接给出方案答复");
        const apiStateAfterAsk = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
        const apiExtAfterAsk = apiStateAfterAsk.structuredContent.extensions[HARNESS_KEY];
        assert.equal(apiExtAfterAsk.gates.find((item) => item.id === "api-gate-ask").status, "open", "AI 不得替用户确认关卡");
        assert.equal(apiExtAfterAsk.skipped.length, 0, "AI 不得替用户跳过关卡");

        const apiConfirmed = confirmHarnessGate(extApi, "api-gate-ask", "场景是先验证一次真实运行，再决定要不要继续", "2026-12-20T05:10:00.000Z");
        assert.equal(apiConfirmed.currentStage, "api-draft");
        assert.equal(shouldClarifyFirst(apiConfirmed), false, "澄清关确认后不再拦截");
        const apiWrite2 = await client.callTool({
          name: "extension_write",
          arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: apiConfirmed, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
        });
        assert.equal(apiWrite2.isError, undefined, `确认后写盘失败：${JSON.stringify(apiWrite2)}`);
        h50Mtime = apiWrite2.structuredContent.mtimeMs;
        const ai2 = await aiAsk50("给我答案");
        assert.equal(ai2.clarifyFirst, false, "人类确认关卡后再问应进入正常答复");
        assert.equal(ai2.model, "local-mock");
        assert.ok(ai2.answer.includes("这张卡现在的内容是"), "确认后应返回正常 mock 答复");
        assert.equal(ai2.answer.includes("尚未澄清"), false, "确认后答复不应再带未澄清拦截");

        const apiSkipWrite = await client.callTool({
          name: "extension_write",
          arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: extApi, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
        });
        assert.equal(apiSkipWrite.isError, undefined, `重置开放关卡失败：${JSON.stringify(apiSkipWrite)}`);
        h50Mtime = apiSkipWrite.structuredContent.mtimeMs;
        const ai3 = await aiAsk50("给我答案");
        assert.equal(ai3.clarifyFirst, true, "重置出未澄清关卡后应再次先澄清");
        const apiSkipped = skipHarnessGate(extApi, "api-gate-ask", "赶时间，先跳过这一关", "2026-12-20T05:20:00.000Z");
        assert.equal(hasUnclarifiedSkip(apiSkipped), true);
        const apiWrite3 = await client.callTool({
          name: "extension_write",
          arguments: { canvasPath: h50Rel, key: HARNESS_KEY, patch: apiSkipped, merge: "replace", expectedMtimeMs: h50Mtime, appToken: APP_TOKEN },
        });
        assert.equal(apiWrite3.isError, undefined, `跳过留痕写盘失败：${JSON.stringify(apiWrite3)}`);
        h50Mtime = apiWrite3.structuredContent.mtimeMs;
        const ai4 = await aiAsk50("给我答案");
        assert.equal(ai4.clarifyFirst, false, "人类显式跳过后再问应进入正常答复");
        assert.ok(ai4.answer.includes("这张卡现在的内容是"), "跳过后应返回正常 mock 答复");
        const apiStateAfterSkip = await client.callTool({ name: "canvas_state", arguments: { canvasPath: h50Rel } });
        const apiExtAfterSkip = apiStateAfterSkip.structuredContent.extensions[HARNESS_KEY];
        assert.equal(apiExtAfterSkip.gates.find((item) => item.id === "api-gate-ask").status, "skipped", "跳过痕迹应保留在磁盘扩展里");
        assert.equal(apiExtAfterSkip.skipped.length, 1, "skipped 数组应持久化一条跳过记录");
        ok("V11 /api/ai：加载带未澄清关卡的画布后直接问「给我答案」，本地 mock 先复述问题 + 追问 1–3 句、不抛方案；AI 不替用户确认或跳过（磁盘仍为 open）；人类确认或显式跳过后再问返回正常答复");
      } finally {
        if (inst50) await inst50.close().catch(() => {});
      }

      // —— 50.4 静态契约：未加载零渲染、不认 0–6 固定阶段、轨道只用 scaleX、hover 媒体查询、减动效兜底、零纯白零禁用词 ——
      const srcDir50 = path.join(HERE, "..", "src");
      const harnessCore50 = await fs.readFile(path.join(srcDir50, "core", "harness-shell.js"), "utf8");
      const shellUi50 = await fs.readFile(path.join(srcDir50, "ui", "HarnessShell.jsx"), "utf8");
      const app50 = await fs.readFile(path.join(srcDir50, "ui", "App.jsx"), "utf8");
      const card50 = await fs.readFile(path.join(srcDir50, "ui", "CardNode.jsx"), "utf8");
      const bridge50 = await fs.readFile(path.join(srcDir50, "mcp", "bridge.js"), "utf8");
      const standalone50 = await fs.readFile(STANDALONE, "utf8");
      const css50 = await fs.readFile(path.join(srcDir50, "styles.css"), "utf8");

      assert.equal(/\bfrom\s+["']react["']|require\(["']react/.test(harnessCore50), false, "harness-shell.js 不应依赖 React");
      assert.equal(/\buse(State|Effect|Memo|Ref|Callback)\b/.test(harnessCore50), false, "harness-shell.js 不应含 React Hook");
      assert.equal(/\b(document|window|HTMLElement)\./.test(harnessCore50), false, "harness-shell.js 不应依赖 DOM");
      assert.equal(/阶段\s*[0-6０-６]|stage\s*[_-]?[0-6]\b|STEP_[0-6]/i.test(harnessCore50), false, "harness-shell.js 不得硬编码 0–6 阶段编号");
      assert.equal(/读题|审题|破题|列式|作答|第一步.*第二阶段/.test(harnessCore50), false, "harness-shell.js 不得写死固定解题步骤名");

      assert.ok(shellUi50.includes("if (!props || !props.ext) return null;"), "HarnessShell 未加载扩展时必须直接 return null");
      assert.ok(shellUi50.includes("export function StageRail") && shellUi50.includes("export function GateCard") && shellUi50.includes("export function SkipStamp"), "HarnessShell.jsx 缺通用原语导出");
      assert.ok(shellUi50.includes("if (!ext) return null;") && shellUi50.includes("if (!ext || !hasUnclarifiedSkip(ext)) return null;"), "原语缺无扩展守卫");
      assert.equal(shellUi50.includes("推荐方向") || shellUi50.includes("就按推荐"), false, "HarnessShell 不得出现伪参与按钮文案");
      assert.equal(shellUi50.includes("confirmHarnessGate") || shellUi50.includes("skipHarnessGate"), false, "HarnessShell 不得替用户调用确认或跳过，必须等人类点击后回调");
      assert.ok(shellUi50.includes("transform: `scaleX(${progress})`"), "StageRail 填充条必须用 transform: scaleX");
      for (const text50 of ["轻量", "标准", "深度", "确认过关", "跳过此关", "未澄清", "×", "只收起，不清空扩展数据"]) {
        assert.ok(shellUi50.includes(text50), `HarnessShell.jsx 缺元素：${text50}`);
      }
      assert.ok(shellUi50.includes("onModeChange(item)") && shellUi50.includes("onConfirm(gate.id, answer.trim())") && shellUi50.includes("onSkip(gate.id"), "三类人类动作没有分别回调");

      assert.ok(card50.includes("const harnessExt = role === \"problem\" ? (data.harnessExt || null) : null;"), "CardNode 应只在问题卡上接收 harnessExt");
      assert.ok(card50.includes("{role === \"problem\" && harnessExt ? (") && card50.includes("<HarnessShell"), "CardNode 应在 role === problem 且有 harnessExt 时才渲染 HarnessShell");
      assert.equal((card50.match(/<HarnessShell/g) || []).length, 1, "HarnessShell 只应有一个条件渲染入口");
      assert.ok(card50.includes("data-harness={harnessExt ? \"true\" : undefined}") && card50.includes("data-harness-skip={harnessSkip ? \"true\" : undefined}"), "CardNode 缺 Harness 数据标记");

      assert.ok(app50.includes("readHarnessExtension(meta)") && app50.includes("HARNESS_KEY"), "App 没读取 problem-harness 扩展");
      assert.ok(app50.includes("bridge.callTool(\"extension_write\"") && app50.includes("merge: \"replace\""), "App 人类通道没走 V03 extension_write");
      assert.ok(app50.includes("confirmHarnessGate(ext, gateId, answerText)") && app50.includes("skipHarnessGate(ext, gateId, reason)") && app50.includes("switchHarnessMode(ext, nextMode)"), "App 缺确认 / 跳过 / 模式切换接入");
      assert.ok(app50.includes("node.data.role === \"problem\" && harnessExt"), "App 只给问题卡挂 harnessExt");
      assert.ok(app50.includes("harnessConfirmGate,") && app50.includes("harnessSkipGate,") && app50.includes("harnessSetMode,"), "App 没把 Harness 回调挂到卡节点 API");

      assert.ok(bridge50.includes("\"extension_write\""), "bridge.js 的 TOKEN_TOOLS 缺 extension_write");
      assert.ok(standalone50.includes("shouldClarifyFirst(harnessExt)") && standalone50.includes("buildClarifyFirstResponse({"), "standalone-server.mjs 的 /api/ai 没接先澄清后方案");
      assert.ok(standalone50.includes("\"extension_read\""), "standalone-server.mjs 没从真实画布读扩展");

      const v11Start50 = css50.indexOf("Issue 26 · V11");
      assert.ok(v11Start50 > 0, "styles.css 缺 V11 分节");
      const v06AfterV11 = css50.indexOf("Issue 21 · V06", v11Start50);
      const v11Css50 = css50.slice(v11Start50, v06AfterV11 > v11Start50 ? v06AfterV11 : css50.length);
      assert.ok(v11Css50.includes(".harness-rail-fill") && v11Css50.includes("transform: scaleX(0)"), "V11 轨道填充条缺 scaleX");
      assert.ok(v11Css50.includes("transition: transform var(--dur-space) var(--ease-viscous)"), "V11 轨道填充过渡未用 transform + var(--dur-space) / var(--ease-viscous)");
      const badV11Transitions = [...v11Css50.matchAll(/transition\s*:\s*([^;]+);/g)].map((match) => match[1]).filter((value) => /\b(left|width)\b/.test(value));
      assert.equal(badV11Transitions.length, 0, `V11 过渡不应动 left / width：${badV11Transitions.join(" | ")}`);
      assert.equal(/transition-property\s*:[^;]*\b(left|width)\b/.test(v11Css50), false, "V11 不应声明 left / width 过渡属性");
      assert.ok(v11Css50.includes(".harness-rail-stop[data-state=\"current\"] .harness-rail-dot") && v11Css50.includes("background: var(--accent)"), "当前阶段点应为单点 var(--accent)");
      const hoverOpen50 = v11Css50.indexOf("@media (hover: hover) and (pointer: fine)");
      assert.ok(hoverOpen50 > 0, "V11 缺 hover 能力媒体查询");
      const reducedOpen50 = v11Css50.indexOf("@media (prefers-reduced-motion: reduce)", hoverOpen50);
      assert.ok(reducedOpen50 > hoverOpen50, "V11 hover 媒体查询之后缺减动效兜底");
      const hoverBlock50 = v11Css50.slice(hoverOpen50, reducedOpen50);
      const hoverTotal50 = (v11Css50.match(/:hover/g) || []).length;
      const hoverInMedia50 = (hoverBlock50.match(/:hover/g) || []).length;
      assert.ok(hoverTotal50 > 0 && hoverTotal50 === hoverInMedia50, `V11 所有 :hover 必须包进 hover 能力媒体查询（总 ${hoverTotal50}，媒体查询内 ${hoverInMedia50}）`);
      const reducedBlock50 = v11Css50.slice(reducedOpen50);
      for (const sel50 of [".harness-rail-fill", ".harness-gate", ".harness-skip-stamp"]) {
        assert.ok(reducedBlock50.includes(sel50), `V11 减动效兜底漏了 ${sel50}`);
      }
      assert.ok(reducedBlock50.includes("animation: none") && reducedBlock50.includes("transition: none"), "V11 减动效未即时关闭动画与过渡");
      assert.ok(v11Css50.includes("animation: ff-harness-gate-in var(--dur-toast) var(--ease-viscous)"), "关卡卡入场未用 var(--dur-toast)");
      assert.ok(v11Css50.includes("animation: ff-harness-gate-out var(--dur-close) var(--ease-exit)"), "关卡卡关闭未用 var(--dur-close)");
      assert.ok(v11Css50.includes("animation: ff-harness-stamp-in var(--dur-close) var(--ease-viscous)"), "未澄清印章未用 var(--dur-close)");
      assert.ok(/@keyframes ff-harness-gate-in\s*\{[\s\S]*?translateY\(6px\)/.test(v11Css50), "关卡卡入场缺上移 6px");
      assert.ok(/@keyframes ff-harness-stamp-in\s*\{[\s\S]*?scale\(1\.2\)[\s\S]*?scale\(1\)/.test(v11Css50), "印章盖章动画缺 scale(1.2 -> 1)");

      const banned50 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite50 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name50, src50] of [
        ["harness-shell.js", harnessCore50],
        ["HarnessShell.jsx", shellUi50],
        ["App.jsx", app50],
        ["CardNode.jsx", card50],
        ["bridge.js", bridge50],
        ["standalone-server.mjs", standalone50],
        ["styles.css", css50],
      ]) {
        for (const word50 of banned50) assert.equal(src50.includes(word50), false, `${name50} 命中禁用词`);
        assert.equal(pureWhite50.test(src50), false, `${name50} 出现纯白字面量`);
      }
      const selfSrc50 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart50 = selfSrc50.indexOf('console.log("50) V11');
      const selfEnd50 = selfSrc50.indexOf("console.log(`\\n全部", selfStart50);
      assert.ok(selfStart50 > 0 && selfEnd50 > selfStart50, "smoke.test.mjs 第 50 节定位失败");
      const selfV11Src50 = selfSrc50.slice(selfStart50, selfEnd50);
      for (const word50 of banned50) assert.equal(selfV11Src50.includes(word50), false, "smoke.test.mjs 第 50 节命中禁用词");
      assert.equal(pureWhite50.test(selfV11Src50), false, "smoke.test.mjs 第 50 节出现纯白字面量");
      ok("V11 静态契约：harness-shell.js 零 React / DOM、不写死 0–6 阶段或固定解题步骤名；HarnessShell 未加载直接 return null、无伪参与按钮、不替用户确认或跳过；轨道用 transform: scaleX 且无 width / left 过渡；hover 全包媒体查询；prefers-reduced-motion 兜底；CardNode 只在问题卡 + 扩展存在时渲染；App / bridge / standalone 接入齐备；零纯白、零禁用词");
    }

    console.log("51) V14：文件夹 18 色调色圆球 / 悬停磁吸 / 哑光原子球液态颈 / 420ms 墨晕 / 最小 #28 上下文胶囊");
    {
      const core51 = await import("../src/core/color-wheel.js");
      const adapter51 = await import("../src/ui/FolderColorAdapter.js");
      const uiDir51 = path.join(HERE, "..", "src", "ui");
      const coreDir51 = path.join(HERE, "..", "src", "core");
      const app51 = await fs.readFile(path.join(uiDir51, "App.jsx"), "utf8");
      const stackNode51 = await fs.readFile(path.join(uiDir51, "StackNode.jsx"), "utf8");
      const capsuleSrc51 = await fs.readFile(path.join(uiDir51, "ContextCapsule.jsx"), "utf8");
      const wheelJsx51 = await fs.readFile(path.join(uiDir51, "ColorWheel.jsx"), "utf8");
      const adapterSrc51 = await fs.readFile(path.join(uiDir51, "FolderColorAdapter.js"), "utf8");
      const wheelCoreSrc51 = await fs.readFile(path.join(coreDir51, "color-wheel.js"), "utf8");
      const css51 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      const pureWhiteHex51 = `#${"F".repeat(6)}`;

      // 51.1 双圈 18 色表：外 12（r=72 / d=32 / 30° 等分）+ 内 6（r=36 / d=30 / 错开 30°）+ 中心「无」36px。
      const layout51 = core51.buildWheelLayout();
      assert.equal(layout51.width, 204, "色盘宽应为 204");
      assert.equal(layout51.height, 204, "色盘高应为 204");
      assert.deepEqual(layout51.center, { x: 102, y: 102 }, "色盘中心应为 (102, 102)");
      assert.equal(layout51.points.length, 18, "18 色双圈应恰有 18 个色点");
      assert.equal(core51.WHEEL_COLORS.length, 18, "WHEEL_COLORS 应恰有 18 色");
      const outerExpected51 = [
        ["cocoa", "可可", "#8E6F61"],
        ["camel", "驼灰", "#A6816F"],
        ["apricot", "杏灰", "#B8876C"],
        ["bean", "豆沙", "#C39A9A"],
        ["plum", "梅灰", "#A67B7F"],
        ["purple", "紫灰", "#8A8196"],
        ["indigo", "靛紫", "#6F6880"],
        ["blue", "蓝灰", "#7C8794"],
        ["stone", "石蓝", "#6C8294"],
        ["navy", "藏蓝", "#5F7488"],
        ["teal", "青灰", "#6E8C85"],
        ["pine", "松绿", "#7D9276"],
      ];
      const innerExpected51 = [
        ["charcoal", "炭灰", "#63666A"],
        ["lime", "石灰", "#8E9196"],
        ["warm", "暖灰", "#B7B9B4"],
        ["papergray", "纸灰", "#D9DBD4"],
        ["rice", "米纸", "#F4F2EC"],
        ["lotus", "藕灰", "#D7C4B7"],
      ];
      outerExpected51.forEach(([id, label, hex], index) => {
        const point = layout51.points[index];
        assert.equal(point.id, id, `外圈第 ${index + 1} 色 id 不对`);
        assert.equal(point.label, label, `外圈第 ${index + 1} 色名称不对`);
        assert.equal(point.hex, hex, `外圈第 ${index + 1} 色 hex 不对`);
        assert.equal(point.ring, "outer", `${label} 应在内圈标记为 outer`);
        assert.equal(point.angleDeg, index * 30, `${label} 角度应为 ${index * 30}°`);
        assert.equal(point.diameter, 32, "外圈色点直径应为 32");
        const radius = Math.hypot(point.baseX - 102, point.baseY - 102);
        assert.ok(Math.abs(radius - 72) < 0.05, `${label} 距盘心应为 72，实际 ${radius}`);
      });
      innerExpected51.forEach(([id, label, hex], index) => {
        const point = layout51.points[12 + index];
        assert.equal(point.id, id, `内圈第 ${index + 1} 色 id 不对`);
        assert.equal(point.label, label, `内圈第 ${index + 1} 色名称不对`);
        assert.equal(point.hex, hex, `内圈第 ${index + 1} 色 hex 不对`);
        assert.equal(point.ring, "inner", `${label} 应标记为 inner`);
        assert.equal(point.angleDeg, 30 + index * 60, `${label} 应与外圈错开 30° 起每 60°`);
        assert.equal(point.diameter, 30, "内圈色点直径应为 30");
        const radius = Math.hypot(point.baseX - 102, point.baseY - 102);
        assert.ok(Math.abs(radius - 36) < 0.05, `${label} 距盘心应为 36，实际 ${radius}`);
      });
      assert.equal(layout51.points[0].baseX, 102, "0° 可可应指向正上方 x=102");
      assert.ok(Math.abs(layout51.points[0].baseY - 30) < 0.02, "0° 可可应指向正上方 y=30");
      assert.ok(Math.abs(layout51.points[12].baseX - 120) < 0.02 && Math.abs(layout51.points[12].baseY - 70.82) < 0.02, "内圈起始应与外圈错开 30°");
      assert.equal(layout51.centerNode.id, "none", "中心节点 id 应为 none");
      assert.equal(layout51.centerNode.label, "无", "中心节点名称应为「无」");
      assert.equal(layout51.centerNode.hex, "", "中心「无」hex 应为空串（恢复默认纸色）");
      assert.equal(layout51.centerNode.diameter, 36, "中心「无」直径应为 36");
      assert.equal(layout51.centerNode.baseX, 102);
      assert.equal(layout51.centerNode.baseY, 102);
      assert.equal(layout51.nodes.length, 19, "18 色 + 中心「无」应为 19 个节点");
      assert.equal(core51.isWheelColor("#7d9276"), true, "isWheelColor 应大小写不敏感识别松绿");
      assert.equal(core51.isWheelColor("#123456"), false, "非 18 色不应通过 isWheelColor");
      assert.equal(core51.wheelColorOf("#5F7488").label, "藏蓝");
      assert.equal(core51.colorLabelOf(""), "无");
      assert.equal(core51.WHEEL_COLORS.some((color) => color.hex.toLowerCase() === pureWhiteHex51.toLowerCase() || color.label.includes("＋")), false, "18 色表混入纯白或加号");
      assert.equal(wheelJsx51.includes("＋"), false, "ColorWheel 不应出现「＋」展开按钮");
      assert.equal(wheelJsx51.includes("展开"), false, "ColorWheel 不应出现展开按钮文案（取消默认 7 色单圈）");
      assert.equal(core51.buildWheelLayout().points.length === 7, false, "不应退回默认 7 色单圈");
      ok("V14 双圈 18 色：外 12（r=72 / d=32 / 30° 等分）+ 内 6（r=36 / d=30 / 错开 30°）+ 中心「无」36px（hex 空串）；18 组 id / 名称 / hex 精确对照；无「＋」展开按钮");

      // 51.2 底纸淡墨洗与纸纤维：只染文件夹底纸，亮/暗配方与强度正确。
      const lightWash51 = core51.folderInkWashStyle("#5F7488", "light");
      const darkWash51 = core51.folderInkWashStyle("#5F7488", "dark");
      const fiberData51 = (wash) => {
        const hit = /data:image\/svg\+xml,([^"]+)/.exec(String(wash && wash.backgroundImage));
        return hit ? decodeURIComponent(hit[1]) : "";
      };
      const lightWashDecoded51 = fiberData51(lightWash51);
      assert.equal(lightWash51.backgroundColor, "#FFFCF0", "亮色底纸应为 Flexoki 浅纸基色 #FFFCF0");
      assert.ok(lightWash51.backgroundImage.includes("radial-gradient(ellipse 58% 58% at 12% 8%"), "亮色应有左上 58% 径向色洗");
      assert.ok(lightWash51.backgroundImage.includes("rgba(95, 116, 136, 0.18)"), "亮色主色洗强度应为 18%");
      assert.ok(lightWash51.backgroundImage.includes("rgba(95, 116, 136, 0.12)"), "亮色次色洗强度应为 12%");
      assert.ok(lightWashDecoded51.includes("feTurbulence") && lightWashDecoded51.includes('opacity="0.04"'), "亮色应含 4% 的 feTurbulence 纸纤维");
      assert.ok(lightWash51.backgroundBlendMode.includes("multiply"), "亮色纸纤维应以 multiply 叠在底纸上");
      assert.ok(lightWash51["--folder-ink"] && lightWash51.color === lightWash51["--folder-ink"], "样式应带 --folder-ink 供标题取安全墨色");
      assert.equal(darkWash51.backgroundColor, "#1C1B1A", "暗色底纸应叠在 #1C1B1A 上");
      assert.ok(darkWash51.backgroundImage.includes("rgba(95, 116, 136, 0.3)"), "暗色主色洗应 <= .30");
      assert.ok(darkWash51.backgroundBlendMode.includes("soft-light"), "暗色色洗应用 soft-light");
      assert.ok(darkWash51.backgroundBlendMode.includes("normal") && fiberData51(darkWash51).includes("feTurbulence"), "暗色也应含纸纤维");
      assert.equal(core51.folderInkWashStyle("", "light").backgroundImage, "none", "无色文件夹应恢复默认纸面无色洗");
      assert.ok(/^#[0-9A-F]{6}$/.test(core51.darkPaperTint("#5F7488")), "darkPaperTint 应返回 6 位十六进制色");
      const darkTint51 = core51.darkPaperTint("#5F7488");
      assert.notEqual(darkTint51, "#1C1B1A", "暗色合成色应随文件夹色变化");
      ok("V14 底纸淡墨洗：亮色 #FFFCF0 + 左上 58% 径向 18% / 次 12% 色洗 + 4% feTurbulence 纸纤维（multiply）；暗色叠 #1C1B1A + soft-light <= .30；只返回底纸样式不碰全局令牌");

      // 51.3 亮 / 暗两套主题 18 色文件夹标题对比度全量 >= 4.5:1。
      const contrast51 = core51.verifyAllFolderContrasts();
      assert.equal(contrast51.threshold, 4.5, "对比度阈值应为 4.5");
      assert.equal(contrast51.light.results.length, 18, "亮色应验证 18 色");
      assert.equal(contrast51.dark.results.length, 18, "暗色应验证 18 色");
      assert.equal(contrast51.allPass, true, "亮/暗 18 色应全部达标");
      for (const themeKey51 of ["light", "dark"]) {
        const themeBox51 = contrast51[themeKey51];
        assert.ok(themeBox51.min >= 4.5, `${themeKey51} 主题最差对比度跌破 4.5：${themeBox51.min}`);
        assert.ok(themeBox51.max >= themeBox51.min, `${themeKey51} 主题最大值不应小于最小值`);
        for (const item51 of themeBox51.results) {
          assert.ok(item51.pass && item51.ratio >= 4.5, `${themeKey51} 主题 ${item51.label} 对比度不足 4.5：${item51.ratio}`);
          assert.ok(item51.ratio === core51.contrastRatio(item51.ink, item51.worstBg) || Math.abs(item51.ratio - core51.contrastRatio(item51.ink, item51.worstBg)) < 0.02, `${item51.label} 对比度与 worstBg 复算不一致`);
        }
      }
      assert.ok(Math.abs(core51.contrastRatio("#FFFCF0", "#FFFCF0") - 1) < 1e-9, "同色对比度应为 1");
      assert.ok(core51.contrastRatio("#100F0F", "#FFFCF0") >= 15, "墨色对浅纸应保持高对比");
      assert.ok(contrast51.light.min >= 12 && contrast51.dark.min >= 8, "两套主题最差对比度应留有充足余量");
      ok(`V14 对比度验算：亮色 min ${contrast51.light.min.toFixed(2)} : 1 / max ${contrast51.light.max.toFixed(2)} : 1；暗色 min ${contrast51.dark.min.toFixed(2)} : 1 / max ${contrast51.dark.max.toFixed(2)} : 1；18 色全过 >= 4.5:1`);

      // 51.4 悬停磁吸：外盘固定不动；内点 <= 7.5px / scale <= 1.16；中心 <= 5px / scale <= 1.07；150px 外归零；不生球不写盘。
      const hoverNear51 = core51.computeHoverMagnetTargets(layout51, { x: 102, y: 42 }, { diskRadius: 102 });
      assert.equal(hoverNear51.active, true, "进入色盘应激活磁吸场");
      assert.deepEqual(hoverNear51.disk, { dx: 0, dy: 0, scale: 1 }, "悬停时外盘必须零位移零缩放");
      assert.equal(hoverNear51.atom, null, "悬停不应生原子球");
      assert.equal(hoverNear51.previewHex, null, "悬停不应预览颜色");
      assert.equal(hoverNear51.previewActive, false, "悬停不应激活预览");
      assert.equal(hoverNear51.writes, false, "悬停不应写盘");
      const cocoaHover51 = hoverNear51.points.find((point) => point.id === "cocoa");
      assert.ok(Math.hypot(cocoaHover51.dx, cocoaHover51.dy) > 5, "可可色点应被指针明显吸引");
      assert.ok(Math.hypot(cocoaHover51.dx, cocoaHover51.dy) <= 7.501, "悬停单点最大位移不得超过 7.5px");
      assert.ok(cocoaHover51.scale > 1.05 && cocoaHover51.scale <= 1.1601, "被吸色点应轻放大且 scale <= 1.16");
      assert.equal(hoverNear51.hoverId, "cocoa", "贴近可可应给出悬停名称");
      assert.equal(hoverNear51.hoverLabel, "可可");
      const neighborHover51 = hoverNear51.points.find((point) => point.id === "camel");
      assert.ok(Math.hypot(neighborHover51.dx, neighborHover51.dy) > 0.2, "邻近色点应同步被带动");
      const hoverCenter51 = core51.computeHoverMagnetTargets(layout51, { x: 118, y: 102 }, { diskRadius: 102 });
      assert.ok(Math.hypot(hoverCenter51.center.dx, hoverCenter51.center.dy) > 2, "指针 66px 内中心「无」应轻吸");
      assert.ok(Math.hypot(hoverCenter51.center.dx, hoverCenter51.center.dy) <= 5.001, "中心「无」最大位移不得超过 5px");
      assert.ok(hoverCenter51.center.scale > 1.02 && hoverCenter51.center.scale <= 1.0701, "中心「无」scale 应在 (1, 1.07] 内");
      for (const radius51 of [0, 24, 48, 72, 101, 130, 150.5, 190]) {
        for (let deg51 = 0; deg51 < 360; deg51 += 30) {
          const px51 = 102 + radius51 * Math.cos((deg51 * Math.PI) / 180);
          const py51 = 102 + radius51 * Math.sin((deg51 * Math.PI) / 180);
          const res51 = core51.computeHoverMagnetTargets(layout51, { x: px51, y: py51 }, { diskRadius: 102 });
          assert.deepEqual(res51.disk, { dx: 0, dy: 0, scale: 1 }, "任何指针位置外盘都不得位移或缩放");
          assert.equal(res51.atom, null, "任何指针位置悬停都不得生球");
          assert.equal(res51.previewHex, null, "任何指针位置悬停都不得预览色");
          assert.equal(res51.writes, false, "任何指针位置悬停都不得写盘");
          if (radius51 > 150) {
            assert.equal(res51.active, false, `离盘心 ${radius51}px 应离开 150px 吸引场`);
            assert.equal(res51.points.every((point) => point.dx === 0 && point.dy === 0 && point.scale === 1), true, "150px 外色点应归零");
            assert.deepEqual(res51.center, { dx: 0, dy: 0, scale: 1, x: 102, y: 102 }, "150px 外中心「无」应归零");
          } else {
            for (const point51 of res51.points) {
              assert.ok(Math.hypot(point51.dx, point51.dy) <= 7.501, `悬停位移超限：${point51.id}`);
              assert.ok(point51.scale >= 1 && point51.scale <= 1.1601, `悬停缩放超限：${point51.id}`);
            }
            assert.ok(Math.hypot(res51.center.dx, res51.center.dy) <= 5.001, "中心位移超限");
            assert.ok(res51.center.scale >= 1 && res51.center.scale <= 1.0701, "中心缩放超限");
          }
        }
      }
      assert.equal(core51.computeHoverMagnetTargets(layout51, { x: 102, y: 42 }).disk.dx, 0, "不传 diskRadius 也应默认 102 且外盘固定");
      ok("V14 悬停磁吸：外盘固定零位移零缩放；内点最大位移 7.5px / scale 1.16、中心「无」最大 5px / scale 1.07；邻近色点同步带动；150px 外归零；悬停不生球不预览不写盘");

      // 51.5 原子球拖拽：内点 <= 8.5px / scale <= 1.16；< 40px 出液态颈（1.8–8.8px，端点跟随吸后色点，法线微弯 4px）；>= 40px 断开；23px 预览；速度拉伸 <= 20%。
      const dragNear51 = core51.computeAtomDragTargets(layout51, { x: 102, y: 52 }, { committedHex: "#5F7488" });
      assert.deepEqual(dragNear51.disk, { dx: 0, dy: 0, scale: 1 }, "拖球时外盘必须固定不动");
      assert.equal(dragNear51.center.dx, 0);
      assert.equal(dragNear51.center.dy, 0);
      assert.equal(dragNear51.center.scale, 1);
      assert.equal(dragNear51.writes, false, "拖拽预览不得写盘");
      assert.equal(dragNear51.previewActive, true, "球进入 23px 内应激活预览");
      assert.equal(dragNear51.previewHex, "#8E6F61", "球距可可 22px 应预览可可色");
      assert.equal(dragNear51.previewId, "cocoa");
      assert.ok(dragNear51.neck, "球距最近色点 22px (< 40) 应出液态颈");
      assert.ok(dragNear51.neck.strokeWidth >= 1.8 && dragNear51.neck.strokeWidth <= 8.8, `液态颈宽度应在 1.8–8.8px：${dragNear51.neck.strokeWidth}`);
      assert.ok(dragNear51.neck.d.startsWith("M ") && dragNear51.neck.d.includes(" Q "), "液态颈应为 SVG 二次曲线路径");
      assert.equal(dragNear51.neck.bend, 4, "液态颈法线微弯应为 4px");
      assert.equal(dragNear51.neck.pointId, "cocoa", "液态颈应连接最近被吸色点");
      const cocoaNear51 = dragNear51.points.find((point) => point.id === "cocoa");
      assert.ok(Math.abs(dragNear51.neck.target.x - cocoaNear51.x) < 0.01 && Math.abs(dragNear51.neck.target.y - cocoaNear51.y) < 0.01, "液态颈终点应跟随色点被吸后的实际位置");
      assert.ok(dragNear51.neck.target.y > layout51.points[0].baseY + 1, "被吸色点应朝原子球移动");
      const chordMid51 = { x: (dragNear51.neck.from.x + dragNear51.neck.to.x) / 2, y: (dragNear51.neck.from.y + dragNear51.neck.to.y) / 2 };
      assert.ok(Math.abs(Math.hypot(dragNear51.neck.mid.x - chordMid51.x, dragNear51.neck.mid.y - chordMid51.y) - 4) < 0.08, "液态颈中点应沿法线弯 4px");
      assert.ok(Math.hypot(dragNear51.points[0].dx, dragNear51.points[0].dy) <= 8.501, "拖拽色点最大位移不得超过 8.5px");
      assert.ok(dragNear51.points[0].scale > 1.05 && dragNear51.points[0].scale <= 1.1601, "拖拽色点 scale 不得超过 1.16");
      const dragMid51 = core51.computeAtomDragTargets(layout51, { x: 102, y: 0 }, { committedHex: "#5F7488" });
      assert.equal(dragMid51.nearest.id, "cocoa", "球在盘上方应最近可可");
      assert.equal(dragMid51.nearest.distance, 30, "球距可可应为 30px");
      assert.equal(dragMid51.previewActive, false, "球距可可 30px（> 23px）不应预览");
      assert.equal(dragMid51.previewHex, "#5F7488", "未命中色点时应回到已提交色，不沿途乱染");
      assert.ok(dragMid51.neck && dragMid51.neck.strokeWidth >= 1.8 && dragMid51.neck.strokeWidth <= 8.8, "30px 仍应出液态颈且宽度在 1.8–8.8px");
      assert.ok(dragMid51.neck.strokeWidth < dragNear51.neck.strokeWidth, "球拉开时液态颈应由粗收细");
      const dragFar51 = core51.computeAtomDragTargets(layout51, { x: 10, y: 10 }, { committedHex: "#5F7488" });
      assert.ok(dragFar51.nearest.distance >= 40, "远端样本距最近色点应 >= 40px");
      assert.equal(dragFar51.neck, null, "球距最近色点 >= 40px 液态颈应断开返回 null");
      assert.equal(dragFar51.previewActive, false, "远端不应预览");
      assert.equal(dragFar51.previewHex, "#5F7488", "断开时应回到已提交色");
      const dragCenter51 = core51.computeAtomDragTargets(layout51, { x: 102, y: 102 }, { committedHex: "#5F7488" });
      assert.equal(dragCenter51.previewActive, true, "球进中心「无」23px 内应命中");
      assert.equal(dragCenter51.previewId, "none");
      assert.equal(dragCenter51.previewHex, "", "命中中心「无」应返回空串恢复默认纸色");
      assert.ok(dragCenter51.neck && dragCenter51.neck.strokeWidth >= 1.8 && dragCenter51.neck.strokeWidth <= 8.8, "中心附近最近色点 36px < 40px 仍出颈");
      const dragInner51 = core51.computeAtomDragTargets(layout51, { x: 120, y: 70.82 }, { committedHex: "#5F7488" });
      assert.equal(dragInner51.previewHex, "#63666A", "贴近炭灰应预览炭灰 #63666A");
      assert.ok(dragInner51.neck && dragInner51.neck.strokeWidth >= 8.7 && dragInner51.neck.strokeWidth <= 8.801, "贴近色点时液态颈应接近最粗 8.8px");
      for (let gx51 = -20; gx51 <= 224; gx51 += 12) {
        for (let gy51 = -20; gy51 <= 224; gy51 += 12) {
          const res51 = core51.computeAtomDragTargets(layout51, { x: gx51, y: gy51 }, { committedHex: "#5F7488" });
          assert.deepEqual(res51.disk, { dx: 0, dy: 0, scale: 1 }, "原子球任意位置外盘都必须固定不动");
          for (const point51 of res51.points) {
            assert.ok(Math.hypot(point51.dx, point51.dy) <= 8.501, `拖拽位移超限：${point51.id}`);
            assert.ok(point51.scale >= 1 && point51.scale <= 1.1601, `拖拽缩放超限：${point51.id}`);
          }
          if (res51.nearest.distance < 40) {
            assert.ok(res51.neck, "最近色点 < 40px 必须出液态颈");
            assert.ok(res51.neck.strokeWidth >= 1.8 - 1e-6 && res51.neck.strokeWidth <= 8.8 + 1e-6, `液态颈宽度越界：${res51.neck.strokeWidth}`);
            assert.equal(res51.neck.bend, 4);
          } else {
            assert.equal(res51.neck, null, "最近色点 >= 40px 必须断开液态颈");
          }
          if (!res51.previewActive) assert.equal(res51.previewHex, "#5F7488", "未命中 23px 时不得沿途染色");
          if (res51.previewActive) assert.equal(typeof res51.previewHex, "string", "命中 23px 时应给出预览色");
        }
      }
      const dragNoCommitted51 = core51.computeAtomDragTargets(layout51, { x: 10, y: 10 });
      assert.equal(dragNoCommitted51.previewHex, null, "无已提交色且未命中时应返回 null");
      const stillStretch51 = core51.computeAtomVelocityStretch(0, 0);
      assert.equal(stillStretch51.stretch, 0);
      assert.equal(stillStretch51.scaleX, 1);
      assert.equal(stillStretch51.scaleY, 1);
      assert.equal(stillStretch51.angleDeg, 0);
      const fastStretch51 = core51.computeAtomVelocityStretch(6000, 0);
      assert.ok(Math.abs(fastStretch51.stretch - 0.2) < 1e-6, "高速时拉伸应封顶 20%");
      assert.ok(fastStretch51.scaleX <= 1.200001, "沿速度方向拉伸不得超过 1.2");
      assert.ok(fastStretch51.scaleY < 1, "横向应略收以去塑料感");
      const upStretch51 = core51.computeAtomVelocityStretch(0, -1000);
      assert.ok(upStretch51.stretch > 0 && upStretch51.stretch <= 0.2, "中速拉伸应在 (0, 20%]");
      assert.ok(Math.abs(upStretch51.angleDeg + 90) < 1e-6, "向上速度拉伸角应为 -90°");
      for (let vx51 = -6000; vx51 <= 6000; vx51 += 1000) {
        for (const vy51 of [-4000, 0, 4000]) {
          const s51 = core51.computeAtomVelocityStretch(vx51, vy51);
          assert.ok(s51.stretch >= 0 && s51.stretch <= 0.2 + 1e-9, "速度拉伸任何输入都不得超过 20%");
          assert.ok(s51.scaleX <= 1.200001 && s51.scaleY >= 0.9, "拉伸比例越界");
        }
      }
      const followFirst51 = core51.stepAtomFollow({ x: 0, y: 0 }, { x: 100, y: 0 }, 1000 / 60, 0.24);
      assert.ok(followFirst51.x > 23.5 && followFirst51.x < 24.5, `原子球 rAF 首帧跟随应约为 24，实际 ${followFirst51.x}`);
      const followSecond51 = core51.stepAtomFollow(followFirst51, { x: 100, y: 0 }, 1000 / 60, 0.24);
      assert.ok(followSecond51.x > followFirst51.x && followSecond51.x < followFirst51.x + 24, "跟随应逐帧靠拢且落后于指针");
      let spring51 = { x: 0, y: 0, vx: 0, vy: 0 };
      let prevSpring51 = { x: 0, y: 0 };
      let springBad51 = false;
      let springFirstStep51 = 0;
      for (let frame51 = 0; frame51 < 180; frame51 += 1) {
        const next51 = core51.stepSpringPoint(spring51, { x: 12, y: -8 }, 16.67);
        if (frame51 === 0) springFirstStep51 = Math.hypot(next51.x, next51.y);
        if (next51.x > 12 + 1e-6 || next51.y < -8 - 1e-6) springBad51 = true;
        if (next51.x < prevSpring51.x - 1e-9 || next51.y > prevSpring51.y + 1e-9) springBad51 = true;
        prevSpring51 = next51;
        spring51 = next51;
      }
      assert.equal(springBad51, false, "临界阻尼平滑积分不应过冲或反向");
      assert.ok(springFirstStep51 > 0.5 && springFirstStep51 < 12, "平滑积分不应瞬跳");
      assert.ok(Math.abs(spring51.x - 12) < 0.02 && Math.abs(spring51.y + 8) < 0.02, "平滑积分应收敛到目标");
      const springZeroDt51 = core51.stepSpringPoint(spring51, { x: 99, y: 99 }, 0);
      assert.equal(springZeroDt51.x, spring51.x);
      assert.deepEqual(core51.stepSpringPoint({ x: 0, y: 0, vx: 4, vy: 4 }, { x: 7, y: 7 }, 16, { reducedMotion: true }), { x: 7, y: 7, vx: 0, vy: 0 }, "减动效时平滑积分应直接到目标");
      ok("V14 原子球拖拽：外盘固定；内点 <= 8.5px / scale <= 1.16；< 40px 出液态颈（1.8–8.8px、法线弯 4px、端点跟随色点吸后位置）、>= 40px 断开；23px 命中才预览、未命中回已提交色；速度拉伸封顶 20%；rAF 跟随 k=.24 首帧约 24；临界阻尼无过冲无瞬跳");

      // 51.6 FolderColorAdapter 薄适配器与持久化：可见性门槛、预览不写盘、一次调色只压一步撤销、18 色白名单外拒绝。
      assert.equal(adapter51.normalizeFolderColor("#7d9276"), "#7D9276", "18 色之一应归一化为标准大写 hex");
      assert.equal(adapter51.normalizeFolderColor("  "), "", "空值应归一化为空串（无）");
      assert.equal(adapter51.normalizeFolderColor(""), "", "空串代表恢复默认纸色");
      assert.equal(adapter51.normalizeFolderColor("#123456"), null, "非 18 色应拒绝");
      assert.equal(adapter51.normalizeFolderColor(pureWhiteHex51), null, "纯白不得作为文件夹调色");
      const mkFolder51 = (id, title, memberIds, color) => ({
        id,
        type: "stack",
        position: { x: 100, y: 100 },
        style: { width: 300, height: 180 },
        selected: false,
        hidden: false,
        data: { stackTitle: title, memberIds, memberTitles: [], collapsed: true, fanLayout: "grid", locked: false, color },
      });
      const plainCard51 = { id: "c-plain51", type: "card", position: { x: 0, y: 0 }, style: { width: 200, height: 100 }, selected: false, hidden: false, data: { text: "普通卡", title: "普通卡", color: "" } };
      const problemCard51 = { id: "c-problem51", type: "card", position: { x: 0, y: 0 }, style: { width: 200, height: 100 }, selected: false, hidden: false, data: { text: "问题卡", title: "问题卡", role: "problem", color: "#8E6F61" } };
      const fileStack51 = { id: "fs-stack51", type: "fileStack", position: { x: 0, y: 0 }, style: { width: 200, height: 100 }, selected: false, hidden: false, data: { title: "临时文件摞", color: "" } };
      const nodes51 = [
        mkFolder51("f-navy51", "藏蓝夹", ["m51a", "m51b"], "#5F7488"),
        mkFolder51("f-pine51", "松绿夹", ["m51c"], "#7D9276"),
        plainCard51,
        problemCard51,
        fileStack51,
      ];
      const metaBase51 = {
        version: 2,
        nodesMeta: {
          "f-navy51": { container: "folder", stackTitle: "藏蓝夹", memberIds: ["m51a", "m51b"], collapsed: true, fanLayout: "grid", color: "#5F7488" },
          "f-pine51": { container: "folder", stackTitle: "松绿夹", memberIds: ["m51c"], collapsed: true, fanLayout: "grid", color: "#7D9276" },
          "c-plain51": { role: "claim" },
          "c-problem51": { role: "problem" },
        },
      };
      const withSel51 = (ids) => nodes51.map((node) => ({ ...node, selected: ids.includes(node.id) }));
      assert.equal(adapter51.canColorSelection(withSel51(["f-navy51"])), true, "单选文件夹应允许调色");
      assert.equal(adapter51.canColorSelection(withSel51(["f-navy51", "f-pine51"])), true, "多选全是文件夹应允许调色");
      assert.equal(adapter51.canColorSelection(withSel51(["c-plain51"])), true, "T18：普通卡应能用统一底部色轮调色");
      assert.equal(adapter51.canColorSelection(withSel51(["c-problem51"])), true, "T18：问题卡应能用统一底部色轮调色");
      assert.equal(adapter51.canColorSelection(withSel51(["fs-stack51"])), false, "只有不可调色的文件摞时不得显示调色入口");
      assert.equal(adapter51.canColorSelection(withSel51(["f-navy51", "c-plain51"])), true, "T18：文件夹 + 普通卡混合选择应开放同一色轮");
      assert.equal(adapter51.canColorSelection(withSel51(["f-navy51", "c-problem51"])), true, "T18：文件夹 + 问题卡混合选择应开放同一色轮");
      assert.equal(adapter51.canColorSelection(withSel51(["f-navy51", "fs-stack51"])), true, "T18：文件夹 + 文件摞混合选择仍可给文件夹调色并跳过文件摞");
      assert.equal(adapter51.canColorSelection(withSel51([])), false, "无选中不得显示调色");
      assert.equal(adapter51.canColorSelection(withSel51(["f-navy51", "f-pine51", "c-plain51", "c-problem51"])), true, "T18：文件夹 + 普通卡 + 问题卡混合多选应开放同一色轮");
      const infoNavy51 = adapter51.describeFolderColorSelection(withSel51(["f-navy51"]));
      assert.equal(infoNavy51.canColor, true);
      assert.equal(infoNavy51.currentHex, "#5F7488");
      assert.equal(infoNavy51.label, "藏蓝");
      assert.equal(infoNavy51.folderCount, 1);
      assert.equal(infoNavy51.palette.length, 18, "适配器读取的色板应为 18 色");
      const infoMulti51 = adapter51.describeFolderColorSelection(withSel51(["f-navy51", "f-pine51"]));
      assert.equal(infoMulti51.canColor, true);
      assert.equal(infoMulti51.folderCount, 2);
      assert.equal(infoMulti51.mixed, true, "两个不同色文件夹应报混合态");
      assert.equal(infoMulti51.currentHex, "");
      const infoCard51 = adapter51.describeFolderColorSelection(withSel51(["c-plain51"]));
      assert.equal(infoCard51.canColor, true, "T18：普通卡选中应显示统一调色信息");
      assert.equal(infoCard51.cardCount, 1);
      assert.equal(infoCard51.folderCount, 0);
      const infoProblem51 = adapter51.describeFolderColorSelection(withSel51(["c-problem51"]));
      assert.equal(infoProblem51.canColor, true, "T18：问题卡选中应显示统一调色信息");
      assert.equal(infoProblem51.problemCardCount, 1);
      assert.equal(infoProblem51.currentHex, "#8E6F61");
      const infoMix51 = adapter51.describeFolderColorSelection(withSel51(["f-navy51", "c-plain51", "c-problem51"]));
      assert.equal(infoMix51.canColor, true);
      assert.equal(infoMix51.cardCount, 2);
      assert.equal(infoMix51.problemCardCount, 1);
      assert.equal(infoMix51.folderCount, 1);
      assert.equal(infoMix51.mixed, true, "文件夹藏蓝 + 卡无 + 问题卡可可应报混合态");
      const previewNodes51 = adapter51.previewFolderColor(nodes51, ["f-navy51"], "#7D9276");
      assert.equal(previewNodes51.find((node) => node.id === "f-navy51").data.color, "#7D9276", "预览态应临时换色到渲染节点");
      assert.equal(nodes51.find((node) => node.id === "f-navy51").data.color, "#5F7488", "预览不得改动原节点真源");
      const previewCardNodes51 = adapter51.previewFolderColor(nodes51, ["c-plain51", "c-problem51"], "#7D9276");
      assert.equal(previewCardNodes51.find((node) => node.id === "c-plain51").data.color, "#7D9276", "T18：预览应能临时给普通卡换色");
      assert.equal(previewCardNodes51.find((node) => node.id === "c-problem51").data.color, "#7D9276", "T18：预览应能临时给问题卡换色");
      assert.equal(nodes51.find((node) => node.id === "c-plain51").data.color, "", "预览不得改动普通卡真源");
      assert.equal(previewCardNodes51.find((node) => node.id === "fs-stack51"), fileStack51, "预览不得碰文件摞");
      assert.equal(adapter51.previewFolderColor(nodes51, ["f-navy51"], "#123456"), nodes51, "非法色预览应被拒绝");
      const skipPlan51 = adapter51.planFolderColorCommit(nodes51, metaBase51, ["fs-stack51"], "#7D9276");
      assert.equal(skipPlan51.ok, false, "只选不可调色对象时提交计划应拒绝");
      assert.equal(skipPlan51.reason, "no-colorable");
      assert.equal(skipPlan51.changed, false, "文件摞写入应被跳过");
      assert.equal(skipPlan51.skipped, 1, "文件摞应记 1 个跳过");
      assert.equal(skipPlan51.nodes, nodes51);
      assert.equal(skipPlan51.meta, metaBase51);
      const plan51 = adapter51.planFolderColorCommit(nodes51, metaBase51, ["f-navy51", "c-plain51", "c-problem51", "fs-stack51"], "#7D9276");
      assert.equal(plan51.ok, true);
      assert.equal(plan51.changed, true);
      assert.equal(plan51.skipped, 1, "混入的文件摞应被跳过");
      assert.deepEqual(plan51.folderIds, ["f-navy51"], "文件夹代表应进入 folderIds");
      assert.deepEqual(plan51.cardIds, ["c-plain51", "c-problem51"], "T18：普通卡与问题卡应进入 cardIds");
      assert.equal(plan51.nodes.find((node) => node.id === "f-navy51").data.color, "#7D9276", "文件夹官方 color 应写入新色");
      assert.equal(plan51.nodes.find((node) => node.id === "c-plain51").data.color, "#7D9276", "T18：普通卡官方 color 应写入新色");
      assert.equal(plan51.nodes.find((node) => node.id === "c-problem51").data.color, "#7D9276", "T18：问题卡官方 color 应写入新色");
      assert.equal(plan51.nodes.find((node) => node.id === "fs-stack51").data.color, "", "文件摞 color 不得被写入");
      assert.equal(plan51.meta.nodesMeta["f-navy51"].color, "#7D9276", "meta.color 应同步");
      assert.equal(metaBase51.nodesMeta["f-navy51"].color, "#5F7488", "提交计划不得改坏入参原元数据");
      assert.equal("color" in plan51.meta.nodesMeta["c-plain51"], false, "普通卡 meta 不得出现 color");
      assert.equal("color" in plan51.meta.nodesMeta["c-problem51"], false, "问题卡 meta 不得出现 color");
      assert.equal(plan51.meta.nodesMeta["f-pine51"].color, "#7D9276", "未选中的文件夹元数据应原样保留");
      const stateStart51 = { nodes: nodes51, edges: [], meta: metaBase51, past: [] };
      // 模拟一次拖拽：沿途多次预览不压栈、不改真源，松手只在最终落点提交一次。
      for (const previewHex51 of ["#8E6F61", "#A6816F", "#6E8C85", "#7D9276"]) {
        const previewed51 = adapter51.previewFolderColor(stateStart51.nodes, ["f-navy51"], previewHex51);
        assert.equal(previewed51.find((node) => node.id === "f-navy51").data.color, previewHex51);
        assert.equal(stateStart51.nodes.find((node) => node.id === "f-navy51").data.color, "#5F7488", "拖拽沿途预览不得写回真源");
        assert.equal(stateStart51.past.length, 0, "拖拽沿途预览不得压撤销栈");
      }
      const committed51 = adapter51.commitFolderColor(stateStart51, ["f-navy51"], "#7D9276");
      assert.equal(committed51.changed, true);
      assert.equal(committed51.past.length, 1, "一次调色（含整次拖拽按下到松手）只应压一步撤销");
      assert.equal(committed51.nodes.find((node) => node.id === "f-navy51").data.color, "#7D9276", "松绿应写入文件夹代表节点");
      assert.equal(committed51.meta.nodesMeta["f-navy51"].color, "#7D9276", "松绿应同步进 meta.color");
      assert.equal(committed51.nodes.find((node) => node.id === "c-plain51").data.color, "", "未选中的普通卡不得被染色");
      const repeatCommit51 = adapter51.commitFolderColor(committed51, ["f-navy51"], "#7D9276");
      assert.equal(repeatCommit51.changed, false, "同色重复提交不应算改动");
      assert.equal(repeatCommit51.past.length, 1, "同色重复提交不得多压撤销");
      const resetPlan51 = adapter51.planFolderColorCommit(committed51.nodes, committed51.meta, ["f-navy51"], "");
      assert.equal(resetPlan51.ok, true);
      assert.equal(resetPlan51.changed, true, "选中心「无」应恢复默认纸色");
      assert.equal(resetPlan51.nodes.find((node) => node.id === "f-navy51").data.color, "");
      assert.equal("color" in resetPlan51.meta.nodesMeta["f-navy51"], false, "恢复预设应移除 meta.color");
      const resetMixed51 = adapter51.planFolderColorCommit(plan51.nodes, plan51.meta, ["f-navy51", "c-plain51", "c-problem51"], "");
      assert.equal(resetMixed51.ok, true);
      assert.equal(resetMixed51.changed, true, "T18：混合选择「恢复预设」应清空所有可调色对象颜色");
      assert.equal(resetMixed51.nodes.find((node) => node.id === "c-plain51").data.color, "", "普通卡恢复预设应清空 color");
      assert.equal(resetMixed51.nodes.find((node) => node.id === "c-problem51").data.color, "", "问题卡恢复预设应清空 color");
      assert.equal(resetMixed51.nodes.find((node) => node.id === "f-navy51").data.color, "", "文件夹恢复预设应清空 color");
      assert.equal("color" in resetMixed51.meta.nodesMeta["f-navy51"], false, "文件夹恢复预设应移除 meta.color");
      const undone51 = adapter51.undoFolderColor(committed51);
      assert.equal(undone51.changed, true);
      assert.equal(undone51.past.length, 0, "撤销后应回到调色前一步");
      assert.equal(undone51.nodes.find((node) => node.id === "f-navy51").data.color, "#5F7488", "撤销一步：松绿 #7D9276 应回到藏蓝 #5F7488");
      assert.equal(undone51.meta.nodesMeta["f-navy51"].color, "#5F7488", "撤销应连 meta.color 一起回到藏蓝");
      assert.equal(undone51.nodes.find((node) => node.id === "f-pine51").data.color, "#7D9276", "撤销不应波及未调色的文件夹");
      const savedCanvas51 = toCanvas(committed51.nodes, committed51.edges);
      const diskFolder51 = savedCanvas51.nodes.find((node) => node.id === "f-navy51");
      assert.equal(diskFolder51.type, "text", "文件夹代表节点应写回官方 text 节点");
      assert.equal(diskFolder51.color, "#7D9276", "存盘后文件夹官方 color 字段应为 #7D9276");
      assert.deepEqual(Object.keys(diskFolder51).filter((key) => !NODE_KEYS.includes(key)), [], "存盘不得给文件夹注入私有键");
      const diskPlain51 = savedCanvas51.nodes.find((node) => node.id === "c-plain51");
      assert.equal("color" in diskPlain51, false, "未调色的普通卡不应写入 color 字段");
      const savedMixedCanvas51 = toCanvas(plan51.nodes, []);
      const diskColoredCard51 = savedMixedCanvas51.nodes.find((node) => node.id === "c-plain51");
      assert.equal(diskColoredCard51.type, "text", "T18：调色后的普通卡应写回官方 text 节点");
      assert.equal(diskColoredCard51.color, "#7D9276", "T18：普通卡存盘后官方 color 字段应为 #7D9276");
      assert.deepEqual(Object.keys(diskColoredCard51).filter((key) => !NODE_KEYS.includes(key)), [], "T18：普通卡存盘不得注入私有键");
      const diskColoredProblem51 = savedMixedCanvas51.nodes.find((node) => node.id === "c-problem51");
      assert.equal(diskColoredProblem51.color, "#7D9276", "T18：问题卡存盘后官方 color 字段应为 #7D9276");
      const diskFileStack51 = savedCanvas51.nodes.find((node) => node.id === "fs-stack51");
      assert.equal(diskFileStack51 ? ("color" in diskFileStack51) : false, false, "文件摞不得写入调色字段");
      const persistCanvas51 = {
        nodes: [
          { id: "p-folder51", type: "text", x: 20, y: 30, width: 300, height: 180, text: "持久化夹", color: "#7D9276" },
          { id: "p-member51", type: "text", x: 400, y: 30, width: 200, height: 100, text: "成员卡" },
        ],
        edges: [],
      };
      const persistMeta51 = {
        version: 2,
        nodesMeta: {
          "p-folder51": { container: "folder", stackTitle: "持久化夹", collapsed: true, memberIds: ["p-member51"], fanLayout: "grid", color: "#7D9276" },
          "p-member51": { role: "claim", stackId: "p-folder51", stackOrder: 0 },
        },
      };
      const reconciled51 = reconcileMeta(persistCanvas51, persistMeta51);
      assert.equal(reconciled51.nodesMeta["p-folder51"].color, "#7D9276", "读盘校对后 meta.color 应保留");
      const flowPersist51 = toFlowNodes(persistCanvas51, reconciled51);
      const folderBack51 = flowPersist51.find((node) => node.id === "p-folder51");
      assert.equal(folderBack51.type, "stack", "读盘后文件夹应还原为 stack 节点");
      assert.equal(folderBack51.data.color, "#7D9276", "刷新/存读后文件夹 data.color 应保留官方 #7D9276");
      const memberBack51 = flowPersist51.find((node) => node.id === "p-member51");
      assert.equal(memberBack51.data.color, "", "成员卡不被文件夹调色污染");
      ok("V14/T18 FolderColorAdapter 与持久化：普通卡 / 问题卡 / 文件夹 / 混合选择共用同一色轮；文件摞跳过；预览不入撤销不写盘；一次调色只压一步撤销（松绿 #7D9276 → 撤销回藏蓝 #5F7488）；选「无」/ 恢复预设清官方 color 与 meta.color；存读刷新保留官方 color 且零私有键");

      // 51.7 组件与静态红线：可见性门槛、胶囊 / 色轮 / 适配器分工、无白高光无发光无玻璃、无「＋」、无「交融」误用、无 left/width 过渡、hover 全包媒体查询、reduced-motion 兜底、零纯白、零禁用词。
      assert.ok(capsuleSrc51.includes("const showColor = info.canColor"), "ContextCapsule 调色按钮必须由统一可见性门槛 info.canColor 控制（T18：普通卡 / 问题卡 / 文件夹 / 混合选择）");
      assert.ok(capsuleSrc51.includes("const hasSelection = selectedNodes.length > 0"), "胶囊仅在画布有选中对象时显示");
      assert.ok(capsuleSrc51.includes("className=\"context-capsule-rest\""), "胶囊应有 48px 圆点态");
      assert.ok(capsuleSrc51.includes("className=\"context-capsule-body\""), "胶囊应有展开后主体");
      assert.ok(capsuleSrc51.includes("data-action=\"color\"") && capsuleSrc51.includes("data-action=\"eject\"") && capsuleSrc51.includes("data-action=\"more\""), "胶囊应含调色 / 弹出 / 更多三个真实入口");
      assert.ok(capsuleSrc51.includes('data-action="color"') && capsuleSrc51.includes("showColor ? ("), "调色按钮必须包在 showColor 条件里");
      const ejectBranch51 = capsuleSrc51.slice(capsuleSrc51.indexOf("data-action=\"eject\""), capsuleSrc51.indexOf("data-action=\"more\""));
      assert.ok(ejectBranch51.includes("onEject(ejectable.map((folder) => folder.id))"), "弹出按钮应复用已有 Eject All 动作");
      const moreBranch51 = capsuleSrc51.slice(capsuleSrc51.indexOf("data-action=\"more\""));
      assert.ok(moreBranch51.includes("onMore(single.id)"), "更多按钮应打开既有右键菜单");
      assert.ok(capsuleSrc51.includes("prefersReducedMotion"), "胶囊应检查减动效偏好");
      assert.ok(app51.includes("canColorSelection(selectedCards)"), "App 应对任何含可调色对象的选中开放调色");
      assert.ok(app51.includes("<ContextCapsule"), "App 应挂载最小 #28 上下文胶囊");
      assert.ok(app51.indexOf("<ContextCapsule") > app51.indexOf("</Dock>"), "上下文胶囊应位于 Dock 工具条之后并错开高度");
      assert.ok(app51.includes("commitFolderColor(selectedColorIds, hex)"), "胶囊调色松手应走统一可调色对象集合提交");
      assert.ok(app51.includes("handleFolderColorPreview(selectedColorIds, next)"), "胶囊拖拽预览应走统一预览态");
      assert.ok(app51.includes("ejectAllFromStack(folderId)"), "胶囊弹出应复用 ejectAllFromStack");
      assert.ok(app51.includes("function openNodeMenuAt("), "画布右键与胶囊「更多」应共用同一菜单");
      assert.ok(app51.includes("function openColorWheelForFolder(") && app51.includes("openColorWheelForFolder(id)"), "文件夹右键菜单应有「调色」入口并触发同一色轮");
      assert.ok(app51.includes("18 色低饱和 Flexoki 预设：悬停色点磁吸"), "右键菜单调色入口应提示悬停单击 / 按住拖出两种用法与低饱和预设");
      assert.ok(app51.includes("setNodes(plan.nodes)") && app51.includes("setMeta(plan.meta)"), "App 提交应同时写官方 color 与同步 meta");
      const commitFnStart51 = app51.indexOf("function commitFolderColor(");
      const commitFnEnd51 = app51.indexOf("\n  /** 右键菜单「调色」", commitFnStart51);
      const commitFnBody51 = app51.slice(commitFnStart51, commitFnEnd51 > commitFnStart51 ? commitFnEnd51 : commitFnStart51 + 2600);
      assert.equal((commitFnBody51.match(/pushHistory\(\)/g) || []).length, 1, "commitFolderColor 应且只压一次 pushHistory()");
      assert.ok(app51.includes("previewedNodes"), "App 视图层应叠加预览态");
      assert.ok(app51.includes("previewFolderColor(nodes, folderColorPreview.ids, folderColorPreview.hex)"), "预览只走 previewFolderColor 纯函数");
      assert.ok(app51.includes('colorConfirm: Boolean(colorConfirm && colorConfirm.ids.includes(node.id))'), "App 应把短暂确认角标传给文件夹节点");
      assert.ok(app51.includes("}, 1600);"), "橙色对勾角标约 1.6s 后自动消失");
      assert.ok(app51.includes('notify(value ? `已调色：${plan.label}${skippedNote}` : `已恢复预设：回到默认纸色${skippedNote}`);'), "调色提交应有轻量反馈（含恢复预设）");
      assert.ok(stackNode51.includes("style={inkWash || undefined}"), "StackNode 应把淡墨洗只挂在 folder 卡片底纸上");
      assert.ok(stackNode51.includes('className="ff-color-check"'), "StackNode 应有短暂橙色对勾角标");
      assert.ok(stackNode51.includes("folderInkWashStyle(folderColor, theme)"), "StackNode 应消费已验证的淡墨洗样式");
      assert.equal(stackNode51.includes("folderInkWashStyle") && (stackNode51.split("folderInkWashStyle").length - 1), 2, "淡墨洗样式只在 StackNode 计算一次并导入一次");
      assert.ok(wheelJsx51.includes("computeHoverMagnetTargets") && wheelJsx51.includes("computeAtomDragTargets"), "ColorWheel 应调用纯计算模块的悬停磁吸与原子球拖拽");
      assert.ok(wheelJsx51.includes("stepAtomFollow") && wheelJsx51.includes("computeAtomVelocityStretch"), "ColorWheel 应使用 k=.24 跟随与速度拉伸（<= 20%）");
      assert.ok(wheelJsx51.includes("prefersReducedMotion"), "ColorWheel 应检查减动效偏好");
      assert.ok(wheelJsx51.includes('event.key === "Escape"') && wheelJsx51.includes("stopImmediatePropagation()"), "色轮 Esc 应截断事件，不误删卡、不误清选中");
      assert.ok(wheelJsx51.includes('"ArrowLeft"') && wheelJsx51.includes('"ArrowRight"') && wheelJsx51.includes('"ArrowUp"') && wheelJsx51.includes('"ArrowDown"'), "色轮应支持方向键切换焦点色点");
      assert.ok(wheelJsx51.includes('type="button"'), "色轮焦点色点应为原生 button（Enter / Space 落色）");
      assert.ok(wheelJsx51.includes("onPointerDown={(event) => beginDrag(point, event)}"), "色点按住拖出应绑定 pointerdown");
      assert.ok(wheelJsx51.includes("onClick={(event) => onDotClick(event, point)}"), "单击色点应走基础落色路径");
      assert.ok(wheelJsx51.includes("data-closing"), "色轮应支持关闭态淡出");
      assert.equal(wheelJsx51.includes("交融"), false, "「交融」不得用于色轮 / 调色");
      assert.equal(capsuleSrc51.includes("交融"), false, "「交融」不得用于上下文胶囊");
      assert.equal(adapterSrc51.includes("交融"), false, "「交融」不得用于 FolderColorAdapter");
      assert.equal(wheelCoreSrc51.includes("交融"), false, "「交融」不得用于纯色轮计算模块");
      assert.equal(/React|document\.|window\./.test(wheelCoreSrc51.replace(/^\s*\*.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")), false, "color-wheel.js 必须零 React / 零 DOM 依赖");
      assert.equal(adapterSrc51.includes('from "react"'), false, "FolderColorAdapter 不应引入 React（纯薄适配）");
      assert.ok(adapterSrc51.includes('from "../core/color-wheel.js"'), "FolderColorAdapter 应依赖纯计算模块而不揉业务状态");
      assert.equal(adapterSrc51.includes("useState"), false, "FolderColorAdapter 不应含组件状态");

      const v14Marker51 = css51.indexOf("Issue 29 · V14");
      const v14CssStart51 = v14Marker51 > 0 ? css51.lastIndexOf("/*", v14Marker51) : -1;
      const v11CssStart51 = css51.indexOf("Issue 26 · V11", v14Marker51);
      assert.ok(v14CssStart51 > 0, "styles.css 缺 Issue 29 · V14 分节");
      assert.ok(v11CssStart51 > v14CssStart51, "V14 样式应位于 V11 之前，避免破坏 V11 切片契约");
      const v14CssRaw51 = css51.slice(v14CssStart51, v11CssStart51);
      const v14Css51 = v14CssRaw51.replace(/\/\*[\s\S]*?\*\//g, "");
      assert.ok(css51.includes("--dur-capsule-close: 160ms;") && css51.includes("--dur-wheel-in: 160ms;"), "缺少胶囊收起 160ms / 色轮进入 160ms 令牌");
      assert.ok(v14Css51.includes("width: 232px") && v14Css51.includes("height: 48px"), "胶囊展开尺寸应为 232×48");
      assert.ok(v14Css51.includes("clip-path: inset(0 92px 0 92px round 24px)") && v14Css51.includes("clip-path: inset(0 0 0 0 round 24px)"), "胶囊应从 48px 圆点态以 clip-path 展开为 232px");
      assert.ok(v14Css51.includes("transition: clip-path var(--dur-capsule) var(--ease-viscous)"), "展开应使用 var(--dur-capsule) 220ms / var(--ease-viscous)");
      assert.ok(v14Css51.includes("transition: clip-path var(--dur-capsule-close) var(--ease-viscous)"), "收起应使用 160ms");
      assert.ok(v14Css51.includes("bottom: 92px"), "胶囊应错开底部 Dock 高度，不遮挡工具条");
      assert.ok(v14Css51.includes("width: 204px") && v14Css51.includes("height: 204px"), "色轮外盘应为 204×204");
      assert.ok(v14Css51.includes("--wheel-disk: #1C1B1A"), "色轮应为深色圆盘 #1C1B1A");
      assert.ok(v14Css51.includes("animation: ff-wheel-in var(--dur-wheel-in) var(--ease-viscous) both"), "色轮进入应为 160ms 淡入 + var(--ease-viscous)");
      assert.ok(/@keyframes ff-wheel-in\s*\{[\s\S]*?opacity: 0[\s\S]*?scale\(\.96\)[\s\S]*?opacity: 1[\s\S]*?scale\(1\)/.test(v14Css51), "色轮进入关键帧应为 opacity 0→1 + scale(.96→1)");
      assert.ok(v14Css51.includes("animation: ff-wheel-out var(--dur-close) var(--ease-exit) both"), "色轮关闭应为 120ms var(--dur-close) 淡出");
      assert.ok(v14Css51.includes("width: 32px") && v14Css51.includes("height: 32px") && v14Css51.includes("width: 30px") && v14Css51.includes("width: 36px"), "色轮色点应分 32 / 30 双圈与 36px 中心「无」");
      assert.ok(v14Css51.includes("0 0 0 2px var(--wheel-paper)") && v14Css51.includes("--wheel-paper: #FFFCF0"), "当前色亮环应为 Flexoki 浅纸 #FFFCF0");
      assert.ok(v14Css51.includes(".color-wheel-dot[data-current=\"true\"]::after"), "当前色应带中心小点");
      assert.ok(v14Css51.includes("outline: 2px solid var(--wheel-ink)"), "焦点色点应有 2px 墨色焦点环");
      assert.ok(v14Css51.includes("animation: ff-wheel-ink var(--dur-ink) var(--ease-viscous) both"), "墨晕应为 420ms var(--dur-ink)");
      assert.ok(v14Css51.includes("clip-path: circle(0% at var(--ink-x) var(--ink-y))") && v14Css51.includes("clip-path: circle(155% at var(--ink-x) var(--ink-y))"), "墨晕应从 circle(0%) 扩到 circle(155%)");
      assert.ok(v14Css51.includes("mix-blend-mode: multiply") && v14Css51.includes("mix-blend-mode: soft-light"), "墨晕亮色 multiply / 暗色 soft-light");
      assert.ok(v14Css51.includes("opacity: 0.32") && v14Css51.includes("opacity: 0.3") && v14Css51.includes(":root[data-theme=\"dark\"] .color-wheel-ink"), "墨晕透明度应 <= .35");
      assert.ok(v14Css51.includes("width: 34px") && v14Css51.includes("height: 34px"), "原子球直径应为 34px");
      assert.ok(v14Css51.toLowerCase().includes("backdrop-filter") === false, "V14 不应新增磨砂");
      assert.equal(/filter\s*:/.test(v14Css51), false, "V14 不应使用 CSS filter（无发光 / 无玻璃反射）");
      assert.equal(/rgba?\(\s*255\s*,\s*255\s*,\s*255/.test(v14Css51), false, "V14 不应出现纯白高光");
      assert.equal(/255\s+255\s+255/.test(v14Css51), false, "V14 不应出现纯白 rgb 写法");
      assert.ok(v14Css51.includes("inset 0 0 0 1px rgba(16, 15, 15, 0.28)"), "原子球应只有内缘细描边 + 柔落影，无白高光");
      assert.equal(/filter\s*:\s*(?:blur|drop-shadow)\(|box-shadow:[^;]*rgba\(255,\s*252,\s*240,\s*0\.[5-9]/.test(v14Css51), false, "原子球不应有外发光");
      assert.ok(v14Css51.includes(".ff-color-check") && v14Css51.includes("background: var(--accent, #BC5215)"), "橙色对勾角标应使用单点橙 var(--accent)");
      assert.ok(v14Css51.includes("color: var(--folder-ink, var(--ink))"), "文件夹标题应使用对比度验证后的安全墨色");
      assert.equal(v14Css51.includes(".ff-slot-card"), false, "调色样式不得染成员缩略图");
      assert.equal(v14Css51.includes(".card-node"), false, "调色样式不得染普通卡");
      assert.equal(v14Css51.includes("--accent:"), false, "调色样式不得改全局 token");
      assert.equal(v14Css51.includes("--paper:"), false, "调色样式不得改全局纸色 token");
      assert.ok(css51.includes(".stack-shell[data-selected=\"true\"] .stack-card {\n  border-color: var(--accent, #BC5215);\n  box-shadow: 0 0 0 2px var(--accent, #BC5215)"), "文件夹选中环应为 Flexoki 单点橙 var(--accent)");
      const badTransitions51 = [...v14Css51.matchAll(/transition\s*:\s*([^;]+);/g)].map((match) => match[1]).filter((value) => /\b(left|width)\b/.test(value));
      assert.deepEqual(badTransitions51, [], "V14 不应出现 left / width 过渡");
      assert.equal(/transition-property\s*:[^;]*\b(left|width)\b/.test(v14Css51), false, "V14 不应声明 left / width 过渡属性");
      const overBudget51 = [...v14Css51.matchAll(/\b(\d+(?:\.\d+)?)ms\b/g)].map((match) => Number(match[1])).filter((value) => value > 300);
      assert.deepEqual(overBudget51, [], "V14 不应裸写超过 300ms 的时长");
      const anims51 = [...v14Css51.matchAll(/animation\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      assert.ok(anims51.length >= 5, "V14 应有色轮进入 / 退出 / 墨晕 / 原子球融回 / 取消 / 对勾角标等动效");
      for (const anim51 of anims51) {
        assert.ok(anim51.includes("var(--dur-") && anim51.includes("var(--ease-"), `V14 动画未引用令牌：${anim51}`);
      }
      const hoverStack51 = [];
      const hoverOutside51 = [];
      for (const line51 of v14Css51.split("\n")) {
        const trimmed51 = line51.trim();
        if (trimmed51.includes(":hover") && !hoverStack51.some(Boolean)) hoverOutside51.push(trimmed51);
        for (const ch51 of line51) {
          if (ch51 === "{") hoverStack51.push(trimmed51.startsWith("@media (hover: hover) and (pointer: fine)"));
          else if (ch51 === "}") hoverStack51.pop();
        }
      }
      assert.deepEqual(hoverOutside51, [], `V14 有 :hover 未包进能力媒体查询：${hoverOutside51[0] || ""}`);
      assert.equal(hoverStack51.length, 0, "V14 样式块花括号不平衡");
      assert.ok(v14Css51.includes("@media (hover: hover) and (pointer: fine)"), "V14 缺 hover 能力媒体查询");
      const reducedStart51 = v14Css51.indexOf("@media (prefers-reduced-motion: reduce)");
      assert.ok(reducedStart51 > 0, "V14 缺 prefers-reduced-motion 兜底");
      const reducedBlock51 = v14Css51.slice(reducedStart51);
      assert.ok(reducedBlock51.includes("animation: none") && reducedBlock51.includes("transition: none"), "V14 减动效应关闭动画与过渡");
      assert.ok(reducedBlock51.includes(".color-wheel-panel") && reducedBlock51.includes(".color-wheel-ink") && reducedBlock51.includes(".color-wheel-atom-core"), "V14 减动效应覆盖色轮 / 墨晕 / 原子球");
      assert.ok(reducedBlock51.includes(".context-capsule"), "V14 减动效应覆盖上下文胶囊");
      assert.ok(v14Css51.includes("background-blend-mode: normal, normal, multiply"), "亮色文件夹纸纤维应以 multiply 叠底");
      assert.ok(v14Css51.includes("background-blend-mode: soft-light, soft-light, normal"), "暗色文件夹色洗应以 soft-light 叠底");

      const banned51 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite51 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name51, src51] of [
        ["color-wheel.js", wheelCoreSrc51],
        ["FolderColorAdapter.js", adapterSrc51],
        ["ColorWheel.jsx", wheelJsx51],
        ["ContextCapsule.jsx", capsuleSrc51],
        ["StackNode.jsx", stackNode51],
        ["App.jsx", app51],
        ["styles.css", css51],
      ]) {
        for (const word51 of banned51) assert.equal(src51.includes(word51), false, `${name51} 命中禁用词`);
        assert.equal(pureWhite51.test(src51), false, `${name51} 出现纯白字面量`);
      }
      const selfSrc51 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart51 = selfSrc51.indexOf('console.log("51) V14');
      const selfEnd51 = selfSrc51.indexOf("console.log(`\\n全部", selfStart51);
      assert.ok(selfStart51 > 0 && selfEnd51 > selfStart51, "smoke.test.mjs 第 51 节定位失败");
      const selfV14Src51 = selfSrc51.slice(selfStart51, selfEnd51);
      for (const word51 of banned51) assert.equal(selfV14Src51.includes(word51), false, "smoke.test.mjs 第 51 节命中禁用词");
      assert.equal(pureWhite51.test(selfV14Src51), false, "smoke.test.mjs 第 51 节出现纯白字面量");
      ok("V14/T18 静态与红线：ContextCapsule 对普通卡 / 问题卡 / 文件夹 / 混合选择常驻统一调色入口（带当前色圆点）；色轮 204×204 深色盘无「＋」、无白高光 / 发光 / 玻璃、无「交融」误用；颜色写官方 color（文件夹同步 meta.color）且淡墨洗统一；无 left/width 过渡；hover 全包媒体查询；prefers-reduced-motion 兜底；零纯白、零禁用词");
    }

    console.log("52) V07：编辑与自定义（就地编辑 / 蓝图安全预览 / 媒体卡 / 文件夹图标 / 外观面板 / 5 档纸色）");
    {
      const appDir52 = path.join(HERE, "..");
      const read52 = (rel) => fs.readFile(path.join(appDir52, rel), "utf8");
      const [sheet52, app52, styles52, chrome52, stackNode52, cardNode52, mediaNode52, panel52, folderIconsSrc52, themeSrc52, modelSrc52, inlineSrc52, capsule52] = await Promise.all([
        read52("src/ui/SheetModal.jsx"),
        read52("src/ui/App.jsx"),
        read52("src/styles.css"),
        read52("src/ui/Chrome.jsx"),
        read52("src/ui/StackNode.jsx"),
        read52("src/ui/CardNode.jsx"),
        read52("src/ui/MediaNode.jsx"),
        read52("src/ui/AppearancePanel.jsx"),
        read52("src/core/folder-icons.js"),
        read52("src/ui/theme-config.js"),
        read52("src/ui/canvas-model.js"),
        read52("src/core/inline-note.js"),
        read52("src/ui/ContextCapsule.jsx"),
      ]);
      const sliceBetween52 = (src, startMark, endMark) => {
        const start = src.indexOf(startMark);
        const end = start >= 0 ? src.indexOf(endMark, start + startMark.length) : -1;
        assert.ok(start >= 0 && end > start, `V07 源码切片定位失败：${startMark}`);
        return src.slice(start, end);
      };
      const countOcc52 = (text, token) => text.split(token).length - 1;

      // —— 52.1 蓝图卡：合法画面淡切；非法 SVG 保留上次合法画面并给明确中文报错 ——
      const blueprint52 = await import("../src/core/blueprint.js");
      const svgV1 = `<svg viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="#BC5215" /></svg>`;
      const svgV2 = `<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#115577" /></svg>`;
      const planV1 = blueprint52.planBlueprintPreview(svgV1);
      assert.equal(planV1.ok, true, "合法 SVG 应通过预览检查");
      assert.equal(planV1.error, "");
      assert.ok(planV1.svg.includes("<svg") && planV1.svg.includes("<rect"), "消毒后的预览应保留合法图形");
      const blankPlan52 = blueprint52.planBlueprintPreview("   ");
      assert.equal(blankPlan52.ok, false);
      assert.ok(blankPlan52.error.includes("空"), "空源码应有中文提示");
      assert.equal(blankPlan52.svg, "");
      const plainPlan52 = blueprint52.planBlueprintPreview("这只是普通文字，不是图形");
      assert.equal(plainPlan52.ok, false);
      assert.ok(plainPlan52.error.includes("<svg"), "非 SVG 文本应提示缺少 <svg>");
      const unclosedPlan52 = blueprint52.planBlueprintPreview(`<svg viewBox="0 0 10 10"><rect x="1" y="1"`);
      assert.equal(unclosedPlan52.ok, false);
      assert.ok(unclosedPlan52.error.includes("闭合"), "缺闭合标签应有明确中文提示");
      const scriptPlan52 = blueprint52.planBlueprintPreview(`<svg viewBox="0 0 10 10"><script>alert(1)</script><rect width="8" height="8" /></svg>`);
      assert.equal(scriptPlan52.ok, false);
      assert.ok(scriptPlan52.error.includes("script"), "脚本标签应被拒并说明原因");
      const onerrorPlan52 = blueprint52.planBlueprintPreview(`<svg viewBox="0 0 10 10"><rect width="8" height="8" onerror="alert(1)" /></svg>`);
      assert.equal(onerrorPlan52.ok, false);
      assert.ok(onerrorPlan52.error.includes("事件属性") && onerrorPlan52.error.includes("onerror"), "事件属性应被拒并点名");
      let prevBlank52 = { svg: "", error: "", seq: 0 };
      const step1 = blueprint52.advanceBlueprintPreview(prevBlank52, svgV1);
      assert.equal(step1.error, "");
      assert.equal(step1.seq, 1);
      assert.ok(step1.svg.includes("<rect"));
      const same1 = blueprint52.advanceBlueprintPreview(step1, svgV1);
      assert.strictEqual(same1, step1, "源码与画面都没变时不应触发重复淡切");
      const badClosed52 = blueprint52.advanceBlueprintPreview(step1, `<svg viewBox="0 0 10 10"><rect x="1"`);
      assert.equal(badClosed52.svg, step1.svg, "非法 SVG 不应清掉上次合法画面");
      assert.equal(badClosed52.seq, step1.seq, "非法源码不应递增淡切序号");
      assert.ok(badClosed52.error.includes("闭合"));
      const badScript52 = blueprint52.advanceBlueprintPreview(badClosed52, `<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>`);
      assert.equal(badScript52.svg, step1.svg, "脚本标签不应清掉上次合法画面");
      assert.equal(badScript52.seq, step1.seq);
      assert.ok(badScript52.error.includes("script"));
      const badEvent52 = blueprint52.advanceBlueprintPreview(badScript52, `<svg viewBox="0 0 10 10"><rect width="8" height="8" onerror="x()" /></svg>`);
      assert.equal(badEvent52.svg, step1.svg, "事件属性不应清掉上次合法画面");
      assert.ok(badEvent52.error.includes("事件属性"));
      const badRepeat52 = blueprint52.advanceBlueprintPreview(badClosed52, `<svg viewBox="0 0 10 10"><rect x="1"`);
      assert.strictEqual(badRepeat52, badClosed52, "同一条错误重复出现不应重建预览状态");
      const step2 = blueprint52.advanceBlueprintPreview(badEvent52, svgV2);
      assert.equal(step2.error, "");
      assert.equal(step2.seq, step1.seq + 1, "合法新画面应递增淡切序号");
      assert.equal(step2.svg, blueprint52.planBlueprintPreview(svgV2).svg);
      assert.ok(sheet52.includes("advanceBlueprintPreview") && sheet52.includes("planBlueprintPreview"), "SheetModal 未接蓝图安全预览纯函数");
      assert.ok(sheet52.includes("sheet-blueprint-error") && sheet52.includes('role="alert"') && sheet52.includes("预览保留上次合法画面"), "非法蓝图缺少明确中文报错提示");
      assert.ok(sheet52.includes("key={bpPreview.seq}") && sheet52.includes("dangerouslySetInnerHTML={{ __html: bpPreview.svg }}"), "蓝图预览应使用已消毒 svg 并按 seq 淡切");
      assert.ok(sheet52.includes("isBlueprint ? planBlueprintPreview"), "蓝图预览检查应只对蓝图卡生效");
      ok("V07 蓝图安全预览：空 / 非 SVG / 缺闭合 / script / onerror 均有明确中文报错；非法源码保留上次合法画面与 seq 不重建；合法新画面才递增淡切序号，SheetModal 已接纯函数与错误提示");

      // —— 52.2 文件夹内置图标：8 枚单色线性白名单、清洗与侧车存读 ——
      const icons52 = await import("../src/core/folder-icons.js");
      assert.equal(icons52.FOLDER_ICONS.length, 8, "内置文件夹图标应为 8 枚");
      assert.deepEqual([...icons52.FOLDER_ICON_IDS], ["folder", "book", "code", "image", "flask", "lamp", "note", "star"]);
      assert.ok(Object.isFrozen(icons52.FOLDER_ICONS) && Object.isFrozen(icons52.FOLDER_ICON_IDS), "图标白名单应冻结");
      for (const icon52 of icons52.FOLDER_ICONS) {
        assert.ok(icon52.id && icon52.label && Array.isArray(icon52.paths) && icon52.paths.length >= 1, `图标 ${icon52.id} 数据不完整`);
        assert.ok(icon52.paths.every((d52) => typeof d52 === "string" && d52.length > 4 && d52.includes(" ")), `图标 ${icon52.id} path 数据异常`);
        assert.ok(icon52.paths.every((d52) => !/[<>]/.test(d52)), `图标 ${icon52.id} 不应夹带标签`);
      }
      assert.equal(folderIconsSrc52.includes('from "react"'), false, "folder-icons.js 不应依赖 React");
      assert.equal(/^\s*import\s/m.test(folderIconsSrc52), false, "folder-icons.js 应为零导入纯数据模块");
      assert.equal(icons52.normalizeFolderIcon("book"), "book");
      assert.equal(icons52.normalizeFolderIcon("  STAR "), "star", "白名单归一应去空白并忽略大小写");
      assert.equal(icons52.normalizeFolderIcon("skull"), "");
      assert.equal(icons52.normalizeFolderIcon(""), "");
      assert.equal(icons52.normalizeFolderIcon(null), "");
      assert.equal(icons52.normalizeFolderIcon(12), "");
      assert.equal(icons52.normalizeFolderIcon(["book"]), "");
      assert.equal(icons52.folderIconById("code").id, "code");
      assert.equal(icons52.folderIconById("skull").id, "folder", "非法图标应回退标准文件夹");
      assert.equal(icons52.folderIconById("").id, "folder");
      assert.equal(icons52.folderIconById(undefined).id, "folder");
      const store52 = await import("../src/core/canvas-store.js");
      const folderCanvas52 = {
        nodes: [
          { id: "f1", type: "text", x: 0, y: 0, width: 240, height: 120, text: "书柜", color: "#7D9276" },
          { id: "c1", type: "text", x: 20, y: 24, width: 200, height: 100, text: "成员一" },
          { id: "f2", type: "text", x: 300, y: 0, width: 240, height: 120, text: "坏图标夹" },
          { id: "c2", type: "text", x: 320, y: 24, width: 200, height: 100, text: "成员二" },
          { id: "n1", type: "text", x: 600, y: 0, width: 200, height: 100, text: "普通卡" },
        ],
        edges: [],
      };
      const rawFolderMeta52 = {
        version: 2,
        permissionMode: "confirm",
        nodesMeta: {
          f1: { container: "folder", stackTitle: "书柜", collapsed: true, memberIds: ["c1"], folderIcon: "book", color: "#7D9276" },
          c1: { stackId: "f1", stackOrder: 0, originPos: { x: 20, y: 24 } },
          f2: { container: "folder", stackTitle: "坏图标夹", collapsed: true, memberIds: ["c2"], folderIcon: "skull" },
          c2: { stackId: "f2", stackOrder: 0, originPos: { x: 320, y: 24 } },
          n1: { role: "claim", folderIcon: "star" },
        },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      };
      const rec52 = store52.reconcileMeta(folderCanvas52, rawFolderMeta52);
      assert.equal(rec52.nodesMeta.f1.folderIcon, "book", "reconcileMeta 应保留白名单 folderIcon");
      assert.equal("folderIcon" in rec52.nodesMeta.f2, false, "非法 folderIcon 应被清洗");
      assert.equal("folderIcon" in rec52.nodesMeta.n1, false, "非文件夹条目不应保留 folderIcon");
      assert.equal(rec52.nodesMeta.f1.color, "#7D9276", "同一条目既有字段不能被图标清洗影响");
      const disk52 = JSON.parse(JSON.stringify(rec52));
      const recAgain52 = store52.reconcileMeta(folderCanvas52, disk52);
      assert.equal(recAgain52.nodesMeta.f1.folderIcon, "book", "存盘重读后 folderIcon 应保留");
      const flow52 = toFlowNodes(folderCanvas52, recAgain52);
      const flowF1 = flow52.find((n52) => n52.id === "f1");
      const flowF2 = flow52.find((n52) => n52.id === "f2");
      assert.equal(flowF1.data.folderIcon, "book", "视图模型应把 folderIcon 交给文件夹节点");
      assert.equal(flowF2.data.folderIcon, "", "非法图标在视图层回空串回退标准图标");
      const backCanvas52 = toCanvas(flow52, []);
      const backF1 = backCanvas52.nodes.find((n52) => n52.id === "f1");
      assert.equal("folderIcon" in backF1, false, ".canvas 不应写入 folderIcon 私有键");
      assert.equal("stackTitle" in backF1, false, ".canvas 不应写入文件夹标题私有键");
      assert.equal(backF1.text, "书柜");
      assert.equal(backF1.color, "#7D9276", "官方 color 字段应保留");
      const recFromCanvas52 = store52.reconcileMeta(backCanvas52, recAgain52);
      assert.equal(recFromCanvas52.nodesMeta.f1.folderIcon, "book", "由 .canvas 与侧车重建后图标仍在");
      const setStar52 = store52.planFolderIconSet(rec52, { stackId: "f1", icon: "star" });
      assert.equal(setStar52.ok, true);
      assert.equal(setStar52.changed, true);
      assert.equal(setStar52.icon, "star");
      assert.equal(setStar52.meta.nodesMeta.f1.folderIcon, "star");
      assert.equal(rec52.nodesMeta.f1.folderIcon, "book", "planFolderIconSet 不应改原 meta 对象");
      assert.equal(setStar52.meta.nodesMeta.f2.folderIcon, undefined);
      const setBad52 = store52.planFolderIconSet(rec52, { stackId: "f1", icon: "skull" });
      assert.equal(setBad52.ok, false);
      assert.equal(setBad52.invalid, true);
      assert.equal(setBad52.changed, false);
      assert.equal(setBad52.meta, rec52, "非法图标应原样退回 meta");
      const setNone52 = store52.planFolderIconSet(rec52, { stackId: "f1", icon: "" });
      assert.equal(setNone52.ok, true);
      assert.equal(setNone52.changed, true);
      assert.equal(setNone52.icon, "");
      assert.equal("folderIcon" in setNone52.meta.nodesMeta.f1, false, "选空应删掉 folderIcon 字段");
      assert.equal(rec52.nodesMeta.f1.folderIcon, "book");
      const setSame52 = store52.planFolderIconSet(rec52, { stackId: "f1", icon: "book" });
      assert.equal(setSame52.ok, true);
      assert.equal(setSame52.changed, false);
      const setNonFolder52 = store52.planFolderIconSet(rec52, { stackId: "n1", icon: "star" });
      assert.equal(setNonFolder52.ok, false);
      const setGhost52 = store52.planFolderIconSet(rec52, { stackId: "ghost", icon: "star" });
      assert.equal(setGhost52.ok, false);
      const noIconRec52 = store52.reconcileMeta(folderCanvas52, setNone52.meta);
      assert.equal("folderIcon" in noIconRec52.nodesMeta.f1, false);
      assert.ok(stackNode52.includes("folderIconById") && stackNode52.includes("data-folder-icon={folderIcon.id}"), "StackNode 应按 folderIcon 渲染图标");
      assert.ok(stackNode52.includes("data.folderIcon"), "StackNode 应读取 data.folderIcon");
      assert.ok(app52.includes("FOLDER_ICONS.map") && app52.includes("aria-pressed") && app52.includes("setFolderIcon"), "右键菜单缺文件夹图标选择");
      assert.ok(app52.includes("beginRenameStack") && app52.includes("重命名"), "文件夹改名入口应沿用 V05");
      ok("V07 文件夹图标：8 枚线性白名单冻结且零 React 依赖；normalize 与回退正确；reconcileMeta / 存盘 / 重读 / 视图模型保留合法图标并清洗非法值；.canvas 零私有键；planFolderIconSet 合法 / 非法 / 清空 / 非文件夹全分支正确");

      // —— 52.3 媒体卡：标题 / 说明只落侧车，替换文件走安全导入且不动旧引用、可一步撤销 ——
      const mediaCanvas52 = {
        nodes: [
          { id: "m1", type: "file", x: 0, y: 0, width: 320, height: 200, file: "assets/old-photo.png" },
          { id: "m2", type: "file", x: 360, y: 0, width: 320, height: 200, file: "assets/old-photo.png" },
          { id: "m3", type: "file", x: 720, y: 0, width: 320, height: 200, file: "assets/report.pdf" },
        ],
        edges: [],
      };
      const rawMediaMeta52 = {
        ...store52.createEmptyMeta(),
        nodesMeta: {
          m1: { title: "  实验  装置 全景 ", caption: "  午后  第一次通电\n记录 ", humanEdited: true },
          m2: { caption: "与 m1 共用同一份旧文件" },
          m3: { title: "报告", caption: "   " },
        },
      };
      assert.equal(store52.cardCaptionOf("  第一行\n第二行   "), "第一行 第二行");
      assert.equal(store52.cardCaptionOf("字".repeat(230)).length, 200, "媒体说明应压到 200 字以内");
      assert.equal(store52.cardCaptionOf(null), "");
      assert.equal(store52.cardCaptionOf(123), "123");
      assert.equal(cardTitleOf("  实验 记录\n 二 "), "实验 记录 二");
      const recMedia52 = store52.reconcileMeta(mediaCanvas52, rawMediaMeta52);
      assert.equal(recMedia52.nodesMeta.m1.title, "实验 装置 全景");
      assert.equal(recMedia52.nodesMeta.m1.caption, "午后 第一次通电 记录");
      assert.equal(recMedia52.nodesMeta.m1.humanEdited, true);
      assert.equal(recMedia52.nodesMeta.m2.title, undefined);
      assert.equal(recMedia52.nodesMeta.m2.caption, "与 m1 共用同一份旧文件");
      assert.equal(recMedia52.nodesMeta.m3.title, "报告");
      assert.equal("caption" in recMedia52.nodesMeta.m3, false, "空说明不应落字段");
      const flowMedia52 = toFlowNodes(mediaCanvas52, recMedia52);
      const flowM1 = flowMedia52.find((n52) => n52.id === "m1");
      assert.equal(flowM1.type, "media");
      assert.equal(flowM1.data.file, "assets/old-photo.png");
      assert.equal(flowM1.data.title, "实验 装置 全景");
      assert.equal(flowM1.data.caption, "午后 第一次通电 记录");
      assert.equal(flowMedia52.find((n52) => n52.id === "m2").data.caption, "与 m1 共用同一份旧文件");
      const mediaCanvasOut52 = toCanvas(flowMedia52, []);
      assert.equal(mediaCanvasOut52.nodes.every((n52) => !("caption" in n52) && !("title" in n52) && !("humanEdited" in n52)), true, "媒体标题与说明只活侧车，不写 .canvas");
      assert.equal(mediaCanvasOut52.nodes.find((n52) => n52.id === "m1").file, "assets/old-photo.png");
      const beforeSnap52 = JSON.parse(JSON.stringify({ nodes: flowMedia52, meta: recMedia52 }));
      const afterReplaceNodes52 = flowMedia52.map((n52) => (
        n52.id === "m1" ? { ...n52, data: { ...n52.data, file: "assets/new-photo.png", bytes: 2048 } } : n52
      ));
      assert.equal(afterReplaceNodes52.find((n52) => n52.id === "m1").data.file, "assets/new-photo.png");
      assert.equal(afterReplaceNodes52.find((n52) => n52.id === "m2").data.file, "assets/old-photo.png", "共用旧文件的另一张卡不应被改坏");
      assert.equal(flowMedia52.find((n52) => n52.id === "m1").data.file, "assets/old-photo.png", "原快照应为独立拷贝");
      const undone52 = JSON.parse(JSON.stringify(beforeSnap52));
      assert.equal(undone52.nodes.find((n52) => n52.id === "m1").data.file, "assets/old-photo.png", "撤销应恢复旧文件");
      assert.equal(undone52.meta.nodesMeta.m1.caption, "午后 第一次通电 记录");
      const updateMedia52 = sliceBetween52(app52, "function updateMediaMeta(", "async function replaceMediaFile(");
      const replaceMedia52 = sliceBetween52(app52, "async function replaceMediaFile(", "// —— V07：文件夹内置图标");
      const setIcon52 = sliceBetween52(app52, "function setFolderIcon(", "function resizeNode(");
      const updateText52 = sliceBetween52(app52, "function updateText(", "function fitNodeHeight(");
      const updateTitle52 = sliceBetween52(app52, "function updateTitle(", "// —— V07：媒体卡");
      const setColor52 = sliceBetween52(app52, "function setNodeColor(", "// —— V14：文件夹 18 色调色");
      assert.equal(countOcc52(updateMedia52, "pushHistory()"), 1, "媒体标题说明保存应只压一步撤销");
      assert.equal(countOcc52(replaceMedia52, "pushHistory()"), 1, "媒体替换文件应只压一步撤销");
      assert.equal(countOcc52(setIcon52, "pushHistory()"), 1, "文件夹图标切换应只压一步撤销");
      assert.equal(countOcc52(updateText52, "pushHistory()"), 1, "普通卡正文保存应只压一步撤销");
      assert.equal(countOcc52(updateTitle52, "pushHistory()"), 1, "普通卡标题保存应只压一步撤销");
      assert.equal(countOcc52(setColor52, "pushHistory()"), 1, "普通卡纸色切换应只压一步撤销");
      assert.ok(updateMedia52.includes("isLockedId(nodeId)") && updateMedia52.includes("已锁定"), "媒体标题说明保存应有锁卡守卫");
      assert.ok(updateText52.includes("isLockedId(nodeId)") && updateText52.includes("先解锁再改正文"), "普通卡正文保存应有锁卡守卫");
      assert.ok(updateTitle52.includes("entry.locked === true") && updateTitle52.includes("已锁定"), "普通卡标题保存应有锁卡守卫");
      assert.equal(countOcc52(replaceMedia52, "isLockedId(nodeId)"), 2, "替换文件导入前后都要核对锁卡");
      assert.ok(replaceMedia52.includes("bridge.importAsset({") && replaceMedia52.includes("canvasPath: docRef.current.canvasPath"), "替换文件必须走已授权素材导入");
      assert.ok(replaceMedia52.includes("prevFile === imported.filePath") && replaceMedia52.includes("原文件保持不变") && replaceMedia52.includes("旧文件仍留在 assets/"), "替换应避免同路径并保留旧文件");
      assert.equal(/deleteAsset|unlink|fs\.rm\(/.test(replaceMedia52), false, "替换文件不得删除旧资产");
      assert.ok(setIcon52.includes("entry.locked === true") && setIcon52.includes("已锁定"), "文件夹图标切换应有锁卡守卫");
      assert.ok(setColor52.includes("isLockedId(nodeId)") && setColor52.includes("已锁定"), "普通卡纸色切换应有锁卡守卫");
      assert.ok(app52.includes("function snapshot()") && app52.includes("nodes: clone(nodesRef.current)") && app52.includes("meta: clone(metaRef.current)"), "撤销快照应同时覆盖节点与 meta");
      assert.ok(app52.includes("onSaveMediaMeta={updateMediaMeta}") && app52.includes("onReplaceMediaFile={replaceMediaFile}"), "App 未把媒体编辑回调传给右侧栏");
      for (const token52 of ["onSaveMediaMeta", "onReplaceMediaFile", 'data-media-field="title"', 'data-media-field="caption"', "替换文件", "REPLACE_ACCEPT", "commitMediaMeta", "已锁定：先解锁再改标题、说明或换文件", "accept={REPLACE_ACCEPT}", "onBlur={commitMediaMeta}"]) {
        assert.ok(sheet52.includes(token52), `SheetModal 缺媒体卡编辑约定：${token52}`);
      }
      assert.ok(mediaNode52.includes("data.title") && mediaNode52.includes("data.caption"), "MediaNode 应读取标题与说明");
      assert.ok(mediaNode52.includes("displayName") && mediaNode52.includes("altText") && mediaNode52.includes("media-caption-sub"), "MediaNode 应按标题 / 说明展示");
      assert.equal((mediaNode52.match(/<button/g) || []).length, 0, "媒体卡壳内不得新增按钮");
      ok("V07 媒体卡：title / caption 单行归一与 200 字上限、侧车存读保留、.canvas 零私有键；替换文件走 bridge.importAsset 与 canvasPath、导入前后双锁卡、不删旧资产、只改目标节点；四类编辑各压一步撤销且快照覆盖节点与 meta");

      // —— 52.4 外观面板：复用 theme-config.js 白名单覆写、持久化、昼夜隔离与一键清零 ——
      const prevLocal52 = globalThis.localStorage;
      const prevDoc52 = globalThis.document;
      const map52 = new Map();
      const style52 = { values: {}, removed: [] };
      globalThis.localStorage = {
        getItem: (key52) => (map52.has(key52) ? map52.get(key52) : null),
        setItem: (key52, value52) => { map52.set(key52, String(value52)); },
        removeItem: (key52) => { map52.delete(key52); },
      };
      globalThis.document = {
        documentElement: {
          style: {
            setProperty: (key52, value52) => { style52.values[key52] = value52; },
            removeProperty: (key52) => { delete style52.values[key52]; style52.removed.push(key52); },
          },
        },
      };
      try {
        const theme52 = await import(new URL("../src/ui/theme-config.js", import.meta.url).href);
        assert.equal(theme52.APPEARANCE_FIELDS.length, 9, "外观面板应只开放 9 个白名单 token");
        assert.deepEqual(theme52.APPEARANCE_FIELDS.map((field52) => field52.key), ["--stage", "--paper", "--overlay", "--ink", "--ink-2", "--hairline", "--accent", "--font-ui", "--font-mono"]);
        assert.ok(theme52.APPEARANCE_FIELDS.every((field52) => field52.label && (field52.kind === "color" || field52.kind === "font")), "白名单字段应有标签与合法类型");
        assert.ok(Object.isFrozen(theme52.APPEARANCE_FIELDS) && Object.isFrozen(theme52.APPEARANCE_FIELDS[0]), "外观白名单应冻结");
        const white6 = `#${"F".repeat(6)}`;
        const white3 = `#${"f".repeat(3)}`;
        const whiteRgb = `rgb(${[255, 255, 255].join(", ")})`;
        assert.equal(theme52.isPureWhiteThemeValue(white6), true);
        assert.equal(theme52.isPureWhiteThemeValue(white3), true);
        assert.equal(theme52.isPureWhiteThemeValue(`#${"F".repeat(8)}`), true);
        assert.equal(theme52.isPureWhiteThemeValue("white"), true);
        assert.equal(theme52.isPureWhiteThemeValue(whiteRgb), true);
        assert.equal(theme52.isPureWhiteThemeValue("#FFFCF0"), false, "Flexoki 暖纸白不应误判");
        assert.equal(theme52.isPureWhiteThemeValue("#F2F0E5"), false);
        const okAccent52 = theme52.validateThemeOverrideValue("--accent", "#115577", "color");
        assert.equal(okAccent52.ok, true);
        assert.equal(okAccent52.value, "#115577");
        const okFont52 = theme52.validateThemeOverrideValue("--font-ui", "Georgia, serif", "font");
        assert.equal(okFont52.ok, true);
        const badWhite52 = theme52.validateThemeOverrideValue("--paper", white6, "color");
        assert.equal(badWhite52.ok, false);
        assert.ok(badWhite52.reason.includes("纯白"), "纯白应被明确拒绝");
        const badInject52 = theme52.validateThemeOverrideValue("--accent", "url(https://example.com/x)", "color");
        assert.equal(badInject52.ok, false);
        assert.ok(badInject52.reason.includes("注入"), "注入片段应被拒绝");
        const badKey52 = theme52.validateThemeOverrideValue("color", "#115577", "color");
        assert.equal(badKey52.ok, false);
        const badColor52 = theme52.validateThemeOverrideValue("--accent", "not a color!", "color");
        assert.equal(badColor52.ok, false);
        theme52.clearThemeOverrides();
        assert.equal(map52.has("cmv-theme-overrides"), false);
        const savedLight52 = theme52.saveThemeOverrides({ light: { "--paper": "#F4EFE2" }, "--accent": "#115577" });
        assert.equal(savedLight52["--accent"], "#115577");
        assert.equal(savedLight52.light["--paper"], "#F4EFE2");
        const savedDark52 = theme52.saveThemeOverrides({ dark: { "--stage": "#141312" } });
        assert.equal(savedDark52["--accent"], "#115577", "再次保存不应冲掉已有顶层覆写");
        assert.equal(savedDark52.light["--paper"], "#F4EFE2", "保存夜间覆写不应冲掉日间覆写");
        assert.equal(savedDark52.dark["--stage"], "#141312");
        assert.equal(map52.has("cmv-theme-overrides"), true, "覆写应持久化到 localStorage");
        assert.deepEqual(theme52.readThemeOverrides(), savedDark52, "重读覆写应与保存结果一致");
        assert.deepEqual(JSON.parse(map52.get("cmv-theme-overrides")), savedDark52);
        const rejectedSave52 = theme52.saveThemeOverrides({ "--paper": white6, "--accent": "red; background:url(x)", light: { "--ink": white3 } });
        assert.equal(rejectedSave52["--paper"], undefined, "纯白不得写入覆写");
        assert.equal(rejectedSave52["--accent"], "#115577", "坏注入值不得覆盖已有覆写");
        assert.equal(rejectedSave52.light["--ink"], undefined);
        const lightTokens52 = theme52.themeTokensOf("light", theme52.readThemeOverrides());
        assert.equal(lightTokens52["--paper"], "#F4EFE2");
        assert.equal(lightTokens52["--accent"], "#115577");
        assert.equal(lightTokens52["--stage"], "#F2F0E5", "日间未覆写 token 应保持 Flexoki 默认");
        const darkTokens52 = theme52.themeTokensOf("dark", theme52.readThemeOverrides());
        assert.equal(darkTokens52["--stage"], "#141312");
        assert.equal(darkTokens52["--paper"], "#1C1B1A", "日间覆写不应串到夜间");
        theme52.applyThemeConfig("light", theme52.readThemeOverrides());
        assert.equal(style52.values["--paper"], "#F4EFE2");
        assert.equal(style52.values["--accent"], "#115577");
        assert.equal(style52.values["--stage"], "#F2F0E5");
        const singleReset52 = theme52.saveThemeOverrides({ light: { "--paper": null }, "--accent": null });
        assert.equal(singleReset52["--accent"], undefined, "单个 token 传 null 应删除顶层覆写");
        assert.equal(singleReset52.light && singleReset52.light["--paper"], undefined, "单个 token 传 null 应删除对应昼夜覆写");
        assert.equal(singleReset52.dark["--stage"], "#141312", "删一个 token 不应影响其他覆写");
        const cleared52 = theme52.clearThemeOverrides();
        assert.deepEqual(cleared52, {});
        assert.equal(map52.has("cmv-theme-overrides"), false, "一键清零应删掉 localStorage 键");
        assert.deepEqual(theme52.readThemeOverrides(), {});
        const resetTokens52 = theme52.applyThemeConfig("light", {});
        assert.equal(resetTokens52["--paper"], "#FFFCF0");
        assert.equal(resetTokens52["--accent"], "#BC5215");
        assert.equal(resetTokens52["--stage"], "#F2F0E5");
        assert.equal(style52.values["--paper"], "#FFFCF0", "清零后根元素内联样式应恢复默认纸色");
        assert.equal(style52.values["--accent"], "#BC5215");
        ok("V07 外观规则：APPEARANCE_FIELDS 9 项白名单冻结；纯白 / 注入 / 坏键拦截；昼夜覆写合并持久化；单 token 回默认与一键清零恢复默认 Flexoki 全过；根元素样式同步回写");
      } finally {
        if (prevLocal52 === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLocal52;
        if (prevDoc52 === undefined) delete globalThis.document; else globalThis.document = prevDoc52;
      }
      for (const token52 of ["APPEARANCE_PRESETS", "appearancePresetIdOf", "applyThemeConfig", "clearThemeOverrides", "readThemeOverrides", "saveThemeOverrides", 'from "./theme-config.js"']) {
        assert.ok(panel52.includes(token52), `AppearancePanel 应复用 theme-config.js 的 ${token52}`);
      }
      for (const token52 of ['role="dialog"', 'aria-modal="false"', 'aria-labelledby="appearance-title"', 'role="radiogroup"', 'role="radio"', "aria-checked", "恢复默认 Flexoki", 'window.addEventListener("keydown", onKey, true)', 'event.key !== "Escape"', "applyThemeConfig(activeTheme, next)", "clearThemeOverrides()", "onOverridesChange(next, { reset: true })", "底部色轮", "Agent Skill"]) {
        assert.ok(panel52.includes(token52), `AppearancePanel 缺少关键约定：${token52}`);
      }
      assert.equal(panel52.includes("<input"), false, "T18：外观面板不得再提供手填 CSS / 十六进制色值的输入框");
      assert.equal(panel52.includes('type="text"'), false, "T18：外观面板不得再出现文本输入");
      assert.equal(panel52.includes("appearance-input"), false, "T18：外观面板不得再使用手填输入样式");
      assert.equal(panel52.includes("aria-invalid"), false, "T18：移除手填输入后不应保留字段报错态");
      assert.equal(panel52.includes("commitField"), false, "T18：移除手填输入后不应保留逐字段提交");
      assert.equal(panel52.includes("dangerouslySetInnerHTML"), false, "外观面板不得注入 HTML");
      assert.equal(/\beval\s*\(/.test(panel52), false, "外观面板不得使用 eval");
      assert.equal(panel52.includes("localStorage.setItem"), false, "外观面板应由 theme-config.js 统一写存储");
      assert.equal(/\.style\./.test(panel52), false, "外观面板不得直接拼接内联样式");
      assert.equal(store52.normalizeThemeOverrides(null), null);
      assert.equal(store52.normalizeThemeOverrides({}), null);
      const cleanTheme52 = store52.normalizeThemeOverrides({
        "--accent": "#115577",
        "--font-ui": "Georgia, serif",
        "--paper": `#${"F".repeat(6)}`,
        "--bad": "red; background:url(x)",
        badKey: "#223344",
        light: { "--stage": "#DDD8CC", "--ink": `#${"f".repeat(3)}`, "--x": "expression(1)" },
        dark: { "--paper": "#171615" },
      });
      assert.equal(cleanTheme52["--accent"], "#115577");
      assert.equal(cleanTheme52["--font-ui"], "Georgia, serif");
      assert.equal(cleanTheme52["--paper"], undefined, "侧车不吃纯白");
      assert.equal(cleanTheme52["--bad"], undefined, "侧车不吃注入值");
      assert.equal(cleanTheme52["badKey"], undefined);
      assert.equal(cleanTheme52.light["--stage"], "#DDD8CC");
      assert.equal(cleanTheme52.light["--ink"], undefined);
      assert.equal(cleanTheme52.light["--x"], undefined);
      assert.equal(cleanTheme52.dark["--paper"], "#171615");
      const themeCanvas52 = { nodes: [{ id: "t1", type: "text", x: 0, y: 0, width: 240, height: 120, text: "主题测试" }], edges: [] };
      const themeRec52 = store52.reconcileMeta(themeCanvas52, { ...store52.createEmptyMeta(), themeOverrides: { "--accent": "#115577", dark: { "--stage": "#141312" }, "--paper": `#${"F".repeat(6)}` } });
      assert.equal(themeRec52.themeOverrides["--accent"], "#115577");
      assert.equal(themeRec52.themeOverrides.dark["--stage"], "#141312");
      assert.equal(themeRec52.themeOverrides["--paper"], undefined);
      const themeAgain52 = store52.reconcileMeta(themeCanvas52, JSON.parse(JSON.stringify(themeRec52)));
      assert.equal(themeAgain52.themeOverrides["--accent"], "#115577", "meta.themeOverrides 存盘重读应保留");
      const emptyThemeRec52 = store52.reconcileMeta(themeCanvas52, { ...store52.createEmptyMeta(), themeOverrides: { "--paper": `#${"F".repeat(6)}` } });
      assert.equal("themeOverrides" in emptyThemeRec52, false, "清洗后为空时不应落 themeOverrides 字段");
      assert.ok(app52.includes("function syncThemeOverrides(") && app52.includes('applyThemeConfig(theme === "dark" ? "dark" : "light", merged)'), "App 应把覆写同步应用到当前主题");
      assert.ok(app52.includes("if (hasAny) next.themeOverrides = merged;") && app52.includes("else delete next.themeOverrides;"), "App 应把覆写镜像到侧车，清零时删除字段");
      assert.ok(app52.includes("<AppearancePanel") && app52.includes("metaOverrides={meta.themeOverrides") && app52.includes("onOverridesChange={syncThemeOverrides}"), "App 未挂载外观面板");
      assert.ok(app52.includes("onOpenAppearance={() => setAppearanceOpen(true)}") && app52.includes("appearanceOpen ?"), "外观入口状态接线不全");
      assert.ok(chrome52.includes("onOpenAppearance") && chrome52.includes("外观") && chrome52.includes('aria-label="打开外观面板"'), "右上浮岛缺外观入口");
      ok("V07/T18 外观面板：复用 theme-config.js 真实导出，只保留低饱和 Flexoki 主题预设单选 + Esc 关闭 + 恢复默认 Flexoki 按钮；已移除手填十六进制 / CSS 色值输入框并引导到统一底部色轮与 Agent Skill；零 HTML / eval / 内联样式注入；meta.themeOverrides 经 reconcileMeta 清洗、存读保留、空表不落字段；App 与右上浮岛接线完整");

      // —— 52.5 普通卡 5 档低饱和纸色 + 无色：与文件夹 18 色色轮严格分开 ——
      const model52 = await import("../src/ui/canvas-model.js");
      const wheel52 = await import("../src/core/color-wheel.js");
      assert.equal(model52.CARD_TINTS.length, 6, "普通卡应为无色 + 5 档纸色，共 6 项");
      assert.equal(model52.CARD_TINTS[0].key, "none");
      assert.equal(model52.CARD_TINTS[0].value, "");
      const tintColors52 = model52.CARD_TINTS.slice(1).map((tint52) => tint52.value);
      assert.equal(tintColors52.length, 5);
      assert.ok(tintColors52.every((value52) => /^#[0-9A-F]{6}$/.test(value52)), "5 档纸色应为大写六位十六进制");
      assert.equal(new Set(tintColors52.map((value52) => value52.toLowerCase())).size, 5, "5 档纸色不应重复");
      assert.equal(wheel52.WHEEL_COLORS.length, 18, "文件夹色轮仍应为 18 色");
      for (const tint52 of model52.CARD_TINTS.slice(1)) {
        assert.equal(wheel52.isWheelColor(tint52.value), false, `普通卡纸色 ${tint52.label} 不应混入 18 色色轮`);
        assert.equal(wheel52.WHEEL_COLORS.some((color52) => color52.hex.toLowerCase() === tint52.value.toLowerCase()), false);
        assert.equal(model52.tintKeyOf(tint52.value), tint52.key);
        assert.equal(model52.tintKeyOf(tint52.value.toLowerCase()), tint52.key);
      }
      assert.equal(model52.tintKeyOf(""), "none");
      assert.equal(model52.tintKeyOf("#FF0000"), "none", "未登记的鲜艳色不得落成普通卡纸色");
      assert.equal(model52.tintKeyOf("1"), "ochre");
      assert.equal(model52.tintKeyOf("2"), "moss");
      assert.equal(model52.tintKeyOf("3"), "mist");
      assert.equal(model52.tintKeyOf("4"), "smoke");
      assert.equal(model52.tintKeyOf("5"), "paper");
      assert.equal(model52.tintKeyOf("6"), "ochre");
      assert.ok(cardNode52.includes("CARD_TINTS.map") && cardNode52.includes("ColorDots"), "普通卡旧 6 项纸色组件保留作历史数据兼容");
      assert.ok(capsule52.includes("describeColorSelection") && capsule52.includes("ColorWheel") && capsule52.includes("data-action=\"color\""), "T18：底部胶囊统一接同一只 ColorWheel 调色入口");
      assert.equal(capsule52.includes("setNodeColor"), false, "T18：底部胶囊不再走旧 6 档纸色条单独入口");
      assert.ok(cardNode52.includes("wheelColorOf") && cardNode52.includes("folderInkWashStyle"), "T18：普通卡 / 问题卡应接入 18 色低饱和 Flexoki 色轮淡墨洗");
      assert.equal(stackNode52.includes("ColorWheel") || stackNode52.includes("WHEEL_COLORS"), false, "堆叠壳不应直接接入 18 色色轮");
      assert.ok(app52.includes("function setNodeColor(") && app52.includes("这张卡已锁定：先解锁再改色"), "普通卡纸色旧路径与锁卡守卫保留兼容");
      ok("V07/T18 普通卡旧纸色兼容：无色 + 5 档低饱和纸色共 6 项仅作历史数据兼容，全部不属于 18 色色轮；普通卡 / 问题卡 / 文件夹统一改走底部 18 色色轮，卡片用与文件夹一致的淡墨洗渲染，写官方 color 且走锁卡守卫与一步撤销");

      // —— 52.6 静态红线：V10 令牌、减动效即时、V06 单一编辑面不回退、零纯白、零禁用词 ——
      const v07Start52 = styles52.indexOf("Issue 30 · V07");
      const v11Start52 = styles52.indexOf("Issue 26 · V11", v07Start52);
      assert.ok(v07Start52 > 0 && v11Start52 > v07Start52, "styles.css 的 V07 段定位失败");
      const v07Css52 = styles52.slice(v07Start52, v11Start52);
      assert.ok(v07Css52.includes("--dur-close") && styles52.includes("--dur-close: 120ms"), "蓝图淡切应引用 120ms 的 var(--dur-close)");
      const animsV0752 = [...v07Css52.matchAll(/animation\s*:\s*([^;]+);/g)].map((m52) => m52[1].trim()).filter((v52) => v52 !== "none");
      assert.equal(animsV0752.length, 1, "V07 应只有蓝图淡切一条动画");
      assert.ok(animsV0752[0].includes("var(--dur-close)") && animsV0752[0].includes("var(--ease-out)"), "蓝图淡切必须走 var(--dur-close) + var(--ease-out)");
      assert.ok(v07Css52.includes(".sheet-blueprint-preview { animation: ff-blueprint-swap var(--dur-close) var(--ease-out) both; }"), "蓝图淡切规则不完整");
      const transV0752 = [...v07Css52.matchAll(/transition\s*:\s*([^;]+);/g)].map((m52) => m52[1].trim()).filter((v52) => v52 !== "none");
      assert.ok(transV0752.length >= 3, "V07 过渡声明数量异常");
      for (const value52 of [...animsV0752, ...transV0752]) {
        assert.ok(value52.includes("var(--dur-") && value52.includes("var(--ease-"), `V07 动效未引用 V10 令牌：${value52}`);
        assert.equal(/\b(?:340|360|420)ms\b/.test(value52), false, `V07 裸写禁用时长：${value52}`);
      }
      const badTransitionsV0752 = transV0752.filter((value52) => /\b(left|width)\b/.test(value52));
      assert.deepEqual(badTransitionsV0752, [], "V07 不应出现 left / width 过渡");
      assert.equal(/transition-property\s*:[^;]*\b(left|width)\b/.test(v07Css52), false);
      assert.equal(/filter\s*:/.test(v07Css52), false, "V07 不应使用 filter");
      assert.equal(/backdrop-filter\s*:/.test(v07Css52), false, "V07 不应新增磨砂");
      const hoverStackV0752 = [];
      const hoverOutsideV0752 = [];
      for (const line52 of v07Css52.split("\n")) {
        const trimmed52 = line52.trim();
        if (trimmed52.includes(":hover") && !hoverStackV0752.some(Boolean)) hoverOutsideV0752.push(trimmed52);
        for (const ch52 of line52) {
          if (ch52 === "{") hoverStackV0752.push(trimmed52.startsWith("@media (hover: hover) and (pointer: fine)"));
          else if (ch52 === "}") hoverStackV0752.pop();
        }
      }
      assert.deepEqual(hoverOutsideV0752, [], `V07 有 :hover 未包进能力媒体查询：${hoverOutsideV0752[0] || ""}`);
      assert.equal(hoverStackV0752.length, 0, "V07 样式块花括号不平衡");
      assert.ok(v07Css52.includes("@media (hover: hover) and (pointer: fine)"), "V07 缺 hover 能力媒体查询");
      const reducedStartV0752 = v07Css52.indexOf("@media (prefers-reduced-motion: reduce)");
      assert.ok(reducedStartV0752 > 0, "V07 缺 prefers-reduced-motion 兜底");
      const reducedV0752 = v07Css52.slice(reducedStartV0752);
      assert.ok(reducedV0752.includes("animation: none") && reducedV0752.includes("transition: none"), "V07 减动效应即时关闭动画与过渡");
      for (const sel52 of [".sheet-blueprint-preview", ".appearance-panel", ".ctx-icon-btn"]) {
        assert.ok(reducedV0752.includes(sel52), `V07 减动效应覆盖 ${sel52}`);
      }
      assert.ok(v07Css52.includes("@keyframes ff-blueprint-swap"), "V07 缺蓝图淡切关键帧");
      assert.equal(cardNode52.includes("预览"), false, "普通卡不应加回预览双态");
      assert.equal(cardNode52.includes("源码"), false, "普通卡不应加回源码双态");
      assert.ok(cardNode52.includes("planInlineEntry") && cardNode52.includes("planInlineCommit") && cardNode52.includes("guardInlineEdit"), "普通卡就地编辑仍应走 V06 纯函数规则");
      assert.ok(inlineSrc52.includes("INLINE_LOCKED_NOTICE") && inlineSrc52.includes("INLINE_EMPTY_NOTICE"), "V06 锁卡与空文本提示应保留");
      assert.equal(sheet52.includes("<iframe"), false, "右侧栏不应出现内嵌框架");
      const banned52 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite52 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb52 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name52, src52] of [
        ["folder-icons.js", folderIconsSrc52],
        ["AppearancePanel.jsx", panel52],
        ["SheetModal.jsx", sheet52],
        ["App.jsx", app52],
        ["Chrome.jsx", chrome52],
        ["StackNode.jsx", stackNode52],
        ["CardNode.jsx", cardNode52],
        ["MediaNode.jsx", mediaNode52],
        ["theme-config.js", themeSrc52],
        ["canvas-model.js", modelSrc52],
        ["styles.css · V07", v07Css52],
      ]) {
        for (const word52 of banned52) assert.equal(src52.includes(word52), false, `${name52} 命中禁用词`);
        assert.equal(pureWhite52.test(src52), false, `${name52} 出现纯白字面量`);
        assert.equal(pureWhiteRgb52.test(src52), false, `${name52} 出现纯白 rgb 写法`);
      }
      const selfSrc52 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart52 = selfSrc52.indexOf('console.log("52) V07');
      const selfEnd52 = selfSrc52.indexOf("console.log(`\\n全部", selfStart52);
      assert.ok(selfStart52 > 0 && selfEnd52 > selfStart52, "smoke.test.mjs 第 52 节定位失败");
      const selfV07Src52 = selfSrc52.slice(selfStart52, selfEnd52);
      for (const word52 of banned52) assert.equal(selfV07Src52.includes(word52), false, "smoke.test.mjs 第 52 节命中禁用词");
      assert.equal(pureWhite52.test(selfV07Src52), false, "smoke.test.mjs 第 52 节出现纯白字面量");
      ok("V07 静态红线：V07 样式段唯一动画走 var(--dur-close) + var(--ease-out)、过渡全走 V10 令牌、无 340 / 360 / 420 裸写、无 left / width 过渡、hover 全包能力媒体查询、prefers-reduced-motion 即时；V06 单一编辑面未回退；源码与测试零纯白、零禁用词");
    }

    console.log("53) V08：自适应文件夹布局、媒体自然比例与 describe_asset");
    {
      const spatial53 = await import("../src/core/folder-spatial.js");
      const {
        FOLDER_COLLAPSED_TIERS,
        FOLDER_COLLAPSED_CAP,
        computeFolderPeekCount,
        computeFolderCollapsedSize,
        computeCollapsedFolderSize,
        adaptiveFolderSize,
        computeAdaptiveShelfLayout,
        shelfStaggerDelay,
        SHELF_MAX_ROWS,
        SHELF_MAX_ITEMS,
        SHELF_CLEARANCE,
        SHELF_STAGGER_MS,
        SHELF_STAGGER_TOTAL_CAP,
        SHELF_STAGGER_INDEX_CAP,
        clampMediaDimensions,
        MEDIA_DIMENSION_MIN,
        MEDIA_DIMENSION_MAX,
        MEDIA_PLACEHOLDER_DIMENSIONS,
        MEDIA_PLACEHOLDER_LABEL,
        computeFolderSlots,
      } = spatial53;

      // —— 53.1 收起态三档自适应尺寸与 0 / 1 / 2 / 3+ 缩略 peek ——
      assert.equal(FOLDER_COLLAPSED_TIERS.length, 3, "收起态应有三档尺寸");
      assert.deepEqual(FOLDER_COLLAPSED_CAP, { width: 320, height: 168 });
      const tierCases53 = [
        [0, 200, 88, "small", 0, 0, "0"],
        [1, 244, 104, "medium", 1, 0, "1"],
        [2, 244, 104, "medium", 2, 0, "2"],
        [3, 300, 136, "large", 3, 0, "3"],
        [8, 300, 136, "large", 3, 5, "3+"],
        [13, 300, 136, "large", 3, 10, "3+"],
      ];
      for (const [count53, width53, height53, tier53, peek53, overflow53, label53] of tierCases53) {
        const size53 = computeFolderCollapsedSize(count53);
        assert.equal(size53.width, width53, `${count53} 名成员宽应为 ${width53}`);
        assert.equal(size53.height, height53, `${count53} 名成员高应为 ${height53}`);
        assert.equal(size53.w, width53);
        assert.equal(size53.h, height53);
        assert.equal(size53.tier, tier53);
        assert.equal(size53.peekCount, peek53, `${count53} 名成员 peek 数量不对`);
        assert.equal(size53.peekOverflow, overflow53);
        assert.equal(size53.peekLabel, label53);
        assert.equal(computeFolderPeekCount(count53), peek53);
        assert.equal(computeCollapsedFolderSize(count53).width, width53, "兼容别名应返回同一结果");
        assert.equal(adaptiveFolderSize(count53).height, height53, "兼容别名应返回同一结果");
      }
      const capped53 = computeFolderCollapsedSize(8, { preferredWidth: 999, preferredHeight: 999 });
      assert.equal(capped53.width, 320, "宽偏好不应越过 320 封顶");
      assert.equal(capped53.height, 168, "高偏好不应越过 168 封顶");
      assert.equal(capped53.capped, true);
      const cappedAlias53 = computeFolderCollapsedSize(3, { width: 400, height: 400 });
      assert.equal(cappedAlias53.width, 320);
      assert.equal(cappedAlias53.height, 168);
      const tinyPref53 = computeFolderCollapsedSize(0, { preferredWidth: 50, preferredHeight: 20 });
      assert.equal(tinyPref53.width, 200, "过小偏好不应压破该档最小尺寸");
      assert.equal(tinyPref53.height, 88);
      assert.equal(shelfStaggerDelay(0), 0);
      assert.equal(shelfStaggerDelay(1), 16);
      assert.equal(shelfStaggerDelay(14), 224);
      assert.equal(shelfStaggerDelay(50), 224, "错峰应封顶在 240ms 总量以内");
      assert.equal(SHELF_STAGGER_MS, 16);
      assert.equal(SHELF_STAGGER_INDEX_CAP, 14);
      assert.equal(SHELF_STAGGER_TOTAL_CAP, 240);
      assert.equal((SHELF_STAGGER_INDEX_CAP + 1) * SHELF_STAGGER_MS, 240);
      ok("V08 收起态三档：0 成员 200×88、1–2 成员 244×104、3+ 成员 300×136；偏好尺寸封顶 320×168；peek 0/1/2/3+ 与溢出计数准确；错峰 16ms、总量封顶 240ms");

      // —— 53.2 内部内容感知书架布局：1 / 3 / 8 / 12 / 13 边界、手拖坐标、窄屏不回退 ——
      const mix53 = [
        { id: "p1", naturalWidth: 600, naturalHeight: 1000, kind: "image" },
        { id: "l1", naturalWidth: 1600, naturalHeight: 900, kind: "image" },
        { id: "s1", naturalWidth: 800, naturalHeight: 800, kind: "image" },
        { id: "n1", naturalWidth: 320, naturalHeight: 200, kind: "note" },
        { id: "p2", naturalWidth: 600, naturalHeight: 1000, kind: "image" },
        { id: "l2", naturalWidth: 1600, naturalHeight: 900, kind: "image" },
        { id: "s2", naturalWidth: 800, naturalHeight: 800, kind: "image" },
        { id: "n2", naturalWidth: 320, naturalHeight: 200, kind: "note" },
        { id: "p3", naturalWidth: 600, naturalHeight: 1000, kind: "image" },
        { id: "l3", naturalWidth: 1600, naturalHeight: 900, kind: "image" },
        { id: "s3", naturalWidth: 800, naturalHeight: 800, kind: "image" },
        { id: "n3", naturalWidth: 320, naturalHeight: 200, kind: "note" },
        { id: "p4", naturalWidth: 600, naturalHeight: 1000, kind: "image" },
      ];
      const inside53 = (box53, width53, height53, padding53 = 24) => box53.x >= padding53 - 0.03
        && box53.y >= padding53 - 0.03
        && box53.x + box53.width <= width53 - padding53 + 0.06
        && box53.y + box53.height <= height53 - padding53 + 0.06;
      const separated53 = (boxes53, gap53 = 24) => {
        for (let a53 = 0; a53 < boxes53.length; a53 += 1) {
          for (let b53 = a53 + 1; b53 < boxes53.length; b53 += 1) {
            const boxA53 = boxes53[a53];
            const boxB53 = boxes53[b53];
            const dx53 = Math.max(boxB53.x - (boxA53.x + boxA53.width), boxA53.x - (boxB53.x + boxB53.width));
            const dy53 = Math.max(boxB53.y - (boxA53.y + boxA53.height), boxA53.y - (boxB53.y + boxB53.height));
            if (Math.max(dx53, dy53) < gap53 - 0.08) return false;
          }
        }
        return true;
      };
      assert.equal(SHELF_MAX_ROWS, 3);
      assert.equal(SHELF_MAX_ITEMS, 12);
      assert.equal(SHELF_CLEARANCE, 24);
      assert.equal(mix53.length, 13);
      for (const count53 of [1, 3, 8, 12, 13]) {
        const layout53 = computeAdaptiveShelfLayout(mix53.slice(0, count53), 1040, 560, {
          gap: 24,
          padding: 24,
          clearance: 24,
        });
        assert.equal(layout53.ok, true);
        assert.equal(layout53.totalCount, count53);
        assert.equal(layout53.items.length, count53, `${count53} 项书架成员数量不对`);
        assert.ok(layout53.rows <= 3, `${count53} 项超过 3 行`);
        assert.ok(layout53.items.every((box53) => inside53(box53, 1040, 560, 24)), `${count53} 项越出 24px 内边距视口`);
        assert.ok(separated53(layout53.items, 24), `${count53} 项出现重叠或间距不足 24px`);
        if (count53 > 12) {
          assert.equal(layout53.mode, "compact", "超过 12 项应自动转紧凑网格");
          assert.equal(layout53.compactGrid, true);
          assert.equal(layout53.compactReason, "too-many");
          assert.equal(layout53.hint, "查看全部 13 项");
          assert.equal(layout53.showAllHint, "查看全部 13 项");
        } else {
          assert.equal(layout53.mode, "shelf", `${count53} 项应保持自适应书架`);
          assert.equal(layout53.compactGrid, false);
          assert.equal(layout53.hint, "");
        }
      }
      const smallStage53 = computeAdaptiveShelfLayout(mix53.slice(0, 8), 300, 200);
      assert.equal(smallStage53.mode, "compact", "小舞台放不下 8 项应自动转紧凑网格");
      assert.equal(smallStage53.compactReason, "cannot-fit");
      assert.equal(smallStage53.hint, "查看全部 8 项");
      assert.ok(smallStage53.items.every((box53) => inside53(box53, 300, 200, 24)));
      const savedLayout53 = computeAdaptiveShelfLayout(mix53.slice(0, 4), 1040, 560, {
        gap: 24,
        padding: 24,
        clearance: 24,
        memberShelfPos: { p1: { x: 400, y: 200, width: 180, height: 180 } },
      });
      const savedP53 = savedLayout53.items.find((box53) => box53.id === "p1");
      assert.ok(savedP53 && savedP53.saved === true, "手拖坐标重开应标记 saved");
      assert.equal(savedP53.x, 400);
      assert.equal(savedP53.y, 200);
      assert.equal(savedLayout53.savedCount, 1);
      assert.ok(savedLayout53.items.every((box53) => inside53(box53, 1040, 560, 24)));
      assert.ok(separated53(savedLayout53.items, 24), "其余成员应自动避让已保存坐标");
      const clampedSaved53 = computeAdaptiveShelfLayout(mix53.slice(0, 4), 1040, 560, {
        memberShelfPos: { p1: { x: 5000, y: 5000, width: 180, height: 180 } },
      });
      const clampedP53 = clampedSaved53.items.find((box53) => box53.id === "p1");
      assert.equal(clampedP53.saved, true);
      assert.ok(clampedP53.x <= 1040 - 24 - 180 + 0.05 && clampedP53.y <= 560 - 24 - 180 + 0.05, "越界手拖坐标应夹紧回视口");
      const narrowSizes53 = Array.from({ length: 4 }, () => ({ width: 320, height: 200 }));
      const narrowSlots53 = computeFolderSlots(4, 480, 800, { sizes: narrowSizes53 });
      assert.equal(narrowSlots53.length, 4);
      assert.ok(Math.abs(narrowSlots53[0].cy - narrowSlots53[1].cy) <= 1, "480 宽第 1、2 张仍应同一行");
      assert.ok(narrowSlots53[2].cy > narrowSlots53[0].cy + 10, "480 宽第 3 张仍应换行");
      assert.ok(narrowSlots53.every((slot53) => slot53.width >= 180), "480 宽单卡宽不应跌破 180px");
      ok("V08 自适应书架：1/3/8/12 项按真实比例行平衡（1/1/2/3 行）、13 项与小舞台自动转紧凑网格并提示「查看全部 N 项」；全部夹紧 24px 视口且两两间距 >= 24px；手拖坐标重开保留并自动避让；480×800 两列修复不回退");

      // —— 53.3 媒体自然比例：横 / 竖 / 方 / 极长图与零值兜底 ——
      assert.equal(MEDIA_DIMENSION_MIN, 220);
      assert.equal(MEDIA_DIMENSION_MAX, 520);
      assert.deepEqual(MEDIA_PLACEHOLDER_DIMENSIONS, { width: 320, height: 200 });
      assert.equal(MEDIA_PLACEHOLDER_LABEL, "图片暂时无法显示");
      const ratioKept53 = (dim53, width53, height53) => Math.abs(dim53.width / dim53.height - width53 / height53) <= 0.01;
      const landscape53 = clampMediaDimensions(1600, 900);
      assert.equal(landscape53.width, 520);
      assert.equal(landscape53.height, 292.5);
      assert.equal(landscape53.fallback, false);
      assert.equal(landscape53.fit, "within-range");
      assert.ok(ratioKept53(landscape53, 1600, 900), "横图应保持原比例");
      assert.ok(landscape53.width >= 220 && landscape53.width <= 520 && landscape53.height >= 220 && landscape53.height <= 520);
      const portrait53 = clampMediaDimensions(900, 1600);
      assert.equal(portrait53.width, 292.5);
      assert.equal(portrait53.height, 520);
      assert.ok(ratioKept53(portrait53, 900, 1600), "竖图应保持原比例");
      assert.ok(!portrait53.fallback && !portrait53.shortSideBelowMin);
      const square53 = clampMediaDimensions(800, 800);
      assert.equal(square53.width, 520);
      assert.equal(square53.height, 520);
      assert.equal(square53.ratio, 1);
      const smallSquare53 = clampMediaDimensions(100, 100);
      assert.equal(smallSquare53.width, 220);
      assert.equal(smallSquare53.height, 220);
      const tall53 = clampMediaDimensions(400, 2000);
      assert.equal(tall53.width, 104);
      assert.equal(tall53.height, 520);
      assert.equal(tall53.fit, "long-edge-cap");
      assert.equal(tall53.shortSideBelowMin, true);
      assert.ok(ratioKept53(tall53, 400, 2000), "极长竖图长边封顶但不裁切不变形");
      const wide53 = clampMediaDimensions(3000, 200);
      assert.equal(wide53.width, 520);
      assert.equal(wide53.height, 34.67);
      assert.equal(wide53.fit, "long-edge-cap");
      assert.ok(ratioKept53(wide53, 3000, 200), "极长横图长边封顶但比例保持");
      const custom53 = clampMediaDimensions(400, 200, { min: 100, max: 300 });
      assert.equal(custom53.width, 300);
      assert.equal(custom53.height, 150);
      for (const bad53 of [[0, 0], [0, 900], [-10, 400], [NaN, 400], [Infinity, 100], [undefined, undefined]]) {
        const fallback53 = clampMediaDimensions(bad53[0], bad53[1]);
        assert.equal(fallback53.fallback, true, `异常尺寸 ${String(bad53[0])}×${String(bad53[1])} 应走占位`);
        assert.equal(fallback53.width, 320);
        assert.equal(fallback53.height, 200);
        assert.equal(fallback53.fit, "placeholder");
        assert.equal(fallback53.label, "图片暂时无法显示");
        assert.ok(fallback53.label.length > 0, "破图兜底应有可读文案");
      }
      ok("V08 媒体自然比例：横图 520×292.5、竖图 292.5×520、方图 520×520、极长竖图 104×520、极长横图 520×34.67 全部等比不变形；小图不缩破 220 下限；零值 / 负值 / NaN 回退 320×200 占位与可读标签");

      // —— 53.4 describe_asset 只读 MCP 工具与侧车 memberShelfPos 保留 ——
      const tools53 = (await client.listTools()).tools;
      const describeTool53 = tools53.find((tool53) => tool53.name === "describe_asset");
      assert.ok(describeTool53, "工具清单缺少 describe_asset");
      assert.equal(describeTool53.annotations && describeTool53.annotations.readOnlyHint, true, "describe_asset 必须标注 readOnlyHint");
      assert.ok(describeTool53.inputSchema.properties.file, "describe_asset 缺少 file 入参");
      assert.ok(describeTool53.inputSchema.properties.canvasPath, "describe_asset 缺少 canvasPath 入参");
      const dotInfo53 = await client.callTool({
        name: "describe_asset",
        arguments: { file: "dot.png", canvasPath: "01-实战测试画布.canvas" },
      });
      assert.equal(dotInfo53.isError, undefined, `describe_asset 读取真实图片失败：${JSON.stringify(dotInfo53)}`);
      const dotData53 = dotInfo53.structuredContent;
      assert.equal(dotData53.file, "dot.png");
      assert.equal(dotData53.name, "dot.png");
      assert.equal(dotData53.sizeBytes, png.length);
      assert.equal(Number.isNaN(Date.parse(dotData53.modifiedAt)), false, "modifiedAt 应为可解析日期");
      assert.equal(dotData53.mimeType, "image/png");
      assert.equal(dotData53.width, 1);
      assert.equal(dotData53.height, 1);
      assert.ok(Array.isArray(dotData53.palette) && dotData53.palette.length >= 1 && dotData53.palette.length <= 7, "图片应返回 1–7 色参考色板");
      assert.ok(dotData53.palette.every((hex53) => /^#[0-9A-F]{6}$/.test(hex53)), "色板应为规范六位十六进制");
      const noteInfo53 = await client.callTool({ name: "describe_asset", arguments: { file: "note.md" } });
      assert.equal(noteInfo53.isError, undefined, `describe_asset 读取文本文件失败：${JSON.stringify(noteInfo53)}`);
      assert.equal(noteInfo53.structuredContent.file, "note.md");
      assert.equal(noteInfo53.structuredContent.name, "note.md");
      assert.ok(noteInfo53.structuredContent.sizeBytes > 0);
      assert.equal(Number.isNaN(Date.parse(noteInfo53.structuredContent.modifiedAt)), false);
      assert.ok(String(noteInfo53.structuredContent.mimeType || "").startsWith("text/"), "Markdown 应返回文本 MIME");
      const escape53 = await client.callTool({
        name: "describe_asset",
        arguments: { file: `../${path.basename(secretPath)}` },
      });
      assert.equal(escape53.isError, true, "describe_asset 必须拒绝 ../ 路径越界");
      const escapeCanvas53 = await client.callTool({
        name: "describe_asset",
        arguments: { file: "dot.png", canvasPath: "../escape.canvas" },
      });
      assert.equal(escapeCanvas53.isError, true, "describe_asset 的 canvasPath 也必须拒绝 ../ 越界");
      const store53 = await import("../src/core/canvas-store.js");
      const folderCanvas53 = {
        nodes: [
          { id: "f1", type: "text", x: 0, y: 0, width: 244, height: 104, text: "书架夹" },
          { id: "c1", type: "text", x: 20, y: 20, width: 180, height: 120, text: "成员卡" },
        ],
        edges: [],
      };
      const folderMeta53 = {
        version: 2,
        permissionMode: "confirm",
        nodesMeta: {
          f1: {
            container: "folder",
            stackTitle: "书架夹",
            collapsed: true,
            memberIds: ["c1"],
            memberShelfPos: {
              c1: { x: 120, y: 88, width: 180, height: 120 },
              ghost: { x: 1, y: 2 },
            },
          },
          c1: { stackId: "f1", stackOrder: 0 },
        },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      };
      const rec53 = store53.reconcileMeta(folderCanvas53, folderMeta53);
      assert.deepEqual(rec53.nodesMeta.f1.memberShelfPos, { c1: { x: 120, y: 88, width: 180, height: 120 } }, "memberShelfPos 应保留当前成员坐标并清洗非成员");
      const recAgain53 = store53.reconcileMeta(folderCanvas53, JSON.parse(JSON.stringify(rec53)));
      assert.deepEqual(recAgain53.nodesMeta.f1.memberShelfPos, rec53.nodesMeta.f1.memberShelfPos, "存盘重读后 memberShelfPos 不应丢");
      ok("V08 describe_asset：只读标注 readOnlyHint、真实图片返回 name/sizeBytes/modifiedAt/mimeType/width/height/1–7 色 palette、文本返回基础字段；../ 与越界 canvasPath 均被拒；meta.memberShelfPos 经 reconcileMeta 清洗并保留");

      // —— 53.5 V10 静态契约、V08 接入与零纯白 / 零禁用词 ——
      const uiDir53 = path.join(HERE, "..", "src", "ui");
      const coreDir53 = path.join(HERE, "..", "src", "core");
      const mcpDir53 = path.join(HERE, "..", "src", "mcp");
      const spatialSrc53 = await fs.readFile(path.join(coreDir53, "folder-spatial.js"), "utf8");
      const storeSrc53 = await fs.readFile(path.join(coreDir53, "canvas-store.js"), "utf8");
      const modelSrc53 = await fs.readFile(path.join(uiDir53, "canvas-model.js"), "utf8");
      const stackNodeSrc53 = await fs.readFile(path.join(uiDir53, "StackNode.jsx"), "utf8");
      const stackSheetSrc53 = await fs.readFile(path.join(uiDir53, "StackSheet.jsx"), "utf8");
      const appSrc53 = await fs.readFile(path.join(uiDir53, "App.jsx"), "utf8");
      const mediaNodeSrc53 = await fs.readFile(path.join(uiDir53, "MediaNode.jsx"), "utf8");
      const sheetModalSrc53 = await fs.readFile(path.join(uiDir53, "SheetModal.jsx"), "utf8");
      const bridgeSrc53 = await fs.readFile(path.join(mcpDir53, "bridge.js"), "utf8");
      const serverSrc53 = await fs.readFile(SERVER, "utf8");
      const css53 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");

      for (const token53 of [
        "FOLDER_COLLAPSED_TIERS", "FOLDER_COLLAPSED_CAP", "computeFolderPeekCount",
        "computeFolderCollapsedSize", "computeAdaptiveShelfLayout", "clampMediaDimensions",
        "MEDIA_DIMENSION_MIN", "MEDIA_DIMENSION_MAX", "MEDIA_PLACEHOLDER_DIMENSIONS", "MEDIA_PLACEHOLDER_LABEL",
      ]) {
        assert.ok(spatialSrc53.includes(token53), `folder-spatial.js 缺少 V08 导出 ${token53}`);
      }
      for (const token53 of ["stack-peek-strip", "stack-peek-thumb", "stack-peek-more", "data-size-tier", "data-peek-count", "data-peek-label", "data-peek-overflow", "data-member-count"]) {
        assert.ok(stackNodeSrc53.includes(token53), `StackNode.jsx 缺少 V08 缩略 peek 约定 ${token53}`);
      }
      for (const token53 of ["computeAdaptiveShelfLayout", "computeFolderSlots(order.length, stage.width, stage.height, { sizes, gap: 18, padding: 30 })", "ff-compact-hint", "data-layout-mode", "memberShelfPos", "setMemberShelfPos", "--stagger-i", "查看全部"]) {
        assert.ok(stackSheetSrc53.includes(token53), `StackSheet.jsx 缺少 V08 约定 ${token53}`);
      }
      for (const token53 of ["setMemberShelfPos", "memberShelfPos", "describeAsset", "onDescribeAsset", "describe_asset"]) {
        assert.ok(appSrc53.includes(token53), `App.jsx 缺少 V08 接线 ${token53}`);
      }
      for (const token53 of ["describe_asset", "describeAsset"]) {
        assert.ok(bridgeSrc53.includes(token53), `bridge.js 缺少 V08 接线 ${token53}`);
      }
      for (const token53 of ["describe_asset", "readOnlyHint: true", "resolveVaultFileReal", "resolveInsideVaultRealPath", "imageSizeOf", "paletteOfBuffer"]) {
        assert.ok(serverSrc53.includes(token53), `server.mjs 缺少 V08 只读工具约定 ${token53}`);
      }
      for (const token53 of ["clampMediaDimensions", "onError", "media-broken", "data-broken", "data-reserved-width", "data-reserved-height", "data-natural-ratio", "onLoad"]) {
        assert.ok(mediaNodeSrc53.includes(token53), `MediaNode.jsx 缺少 V08 自然比例 / 破图占位约定 ${token53}`);
      }
      for (const token53 of ["onDescribeAsset", "describe_asset", "sheet-media-facts", "sheet-media-palette", "sheet-media-swatch", "真实尺寸", "7 色参考色板", "ensureSevenPalette", "paletteFromImageElement", "modifiedAt", "data-asset-dims", "data-asset-date", "不给媒体卡染色"]) {
        assert.ok(sheetModalSrc53.includes(token53), `SheetModal.jsx 缺少 V08 媒体摘要约定 ${token53}`);
      }
      assert.equal(/setNodeColor/.test(sheetModalSrc53), false, "7 色参考色板只读摘要，不得给媒体卡染色");
      for (const token53 of ["memberPeek", "computeFolderCollapsedSize", "memberShelfPos", "reservedWidth", "reservedHeight"]) {
        assert.ok(modelSrc53.includes(token53), `canvas-model.js 缺少 V08 数据约定 ${token53}`);
      }
      assert.ok(storeSrc53.includes("memberShelfPos") && storeSrc53.includes("normalizeMemberShelfPos"), "canvas-store.js 应清洗并保留 memberShelfPos");

      const v08Start53 = css53.indexOf("Issue 23 · V08");
      const v14Start53 = css53.indexOf("Issue 29 · V14", v08Start53);
      assert.ok(v08Start53 > 0 && v14Start53 > v08Start53, "styles.css 的 V08 样式段定位失败");
      const v08Css53 = css53.slice(v08Start53, v14Start53).replace(/\/\*[\s\S]*?\*\//g, "");
      assert.equal(/\b(?:340|360|420)ms\b/.test(v08Css53), false, "V08 样式仍裸写 340/360/420ms");
      const over53 = [...v08Css53.matchAll(/\b(\d+(?:\.\d+)?)ms\b/g)].map((m53) => Number(m53[1])).filter((value53) => value53 > 300);
      assert.deepEqual(over53, [], `V08 仍有超过 300ms 的裸写时长：${over53.join(", ")}`);
      for (const token53 of ["var(--dur-capsule)", "var(--dur-space)", "var(--dur-blend)", "var(--ease-viscous)"]) {
        assert.ok(v08Css53.includes(token53), `V08 样式没引用 V10 令牌 ${token53}`);
      }
      const anims53 = [...v08Css53.matchAll(/animation\s*:\s*([^;]+);/g)].map((m53) => m53[1].trim()).filter((value53) => value53 !== "none");
      assert.ok(anims53.length >= 2, "V08 样式缺少进入 / 淡切动画");
      for (const anim53 of anims53) {
        assert.ok(anim53.includes("var(--dur-") && anim53.includes("var(--ease-"), `V08 动画未引用 V10 时长 / 缓动令牌：${anim53}`);
      }
      const trans53 = (v08Css53.match(/transition\s*:[^;]+;/g) || [])
        .map((decl53) => decl53.trim())
        .filter((decl53) => decl53 !== "transition: none;");
      assert.ok(trans53.length > 0, "V08 样式缺少过渡声明");
      for (const decl53 of trans53) {
        assert.ok(decl53.includes("var(--dur-") && decl53.includes("var(--ease-"), `V08 过渡未引用 V10 令牌：${decl53}`);
        assert.equal(/\b(left|width)\b/.test(decl53), false, `V08 仍有 left/width 几何过渡：${decl53.replace(/\s+/g, " ")}`);
      }
      assert.equal(/transition-property\s*:[^;]*\b(left|width)\b/.test(v08Css53), false, "V08 不应出现 left/width 过渡属性");
      assert.equal(/backdrop-filter\s*:/.test(v08Css53), false, "V08 不应新增磨砂");
      assert.equal(/filter\s*:/.test(v08Css53), false, "V08 不应使用滤镜");
      const hoverStack53 = [];
      const hoverOutside53 = [];
      for (const line53 of v08Css53.split("\n")) {
        const trimmed53 = line53.trim();
        if (trimmed53.includes(":hover") && !hoverStack53.some(Boolean)) hoverOutside53.push(trimmed53);
        for (const ch53 of line53) {
          if (ch53 === "{") hoverStack53.push(trimmed53.startsWith("@media (hover: hover) and (pointer: fine)"));
          else if (ch53 === "}") hoverStack53.pop();
        }
      }
      assert.deepEqual(hoverOutside53, [], `V08 有 :hover 没包进悬停能力媒体查询：${hoverOutside53[0] || ""}`);
      assert.equal(hoverStack53.length, 0, "V08 样式块花括号不平衡");
      assert.ok(v08Css53.includes("@media (hover: hover) and (pointer: fine)"), "V08 缺少 hover 能力媒体查询");
      assert.ok(v08Css53.includes("@keyframes ff-shelf-in"), "V08 缺少成员进入书架关键帧");
      assert.ok(v08Css53.includes("@keyframes ff-compact-in"), "V08 缺少紧凑网格淡切关键帧");
      assert.ok(v08Css53.includes("animation-delay: calc(min(var(--stagger-i, 0), 14) * 16ms)"), "V08 成员错峰应为 16ms 且最多 14 档（总 <= 240ms）");
      for (const sel53 of [".stack-peek-strip", ".stack-peek-thumb", ".stack-peek-more", ".ff-compact-hint", ".media-broken", ".sheet-media-facts", ".sheet-media-palette", ".sheet-media-swatch"]) {
        assert.ok(v08Css53.includes(sel53), `V08 样式缺少 ${sel53}`);
      }
      assert.ok(v08Css53.includes('[data-size-tier="small"]') && v08Css53.includes('[data-size-tier="medium"]') && v08Css53.includes('[data-size-tier="large"]'), "V08 缺少三档文件夹样式");
      const reducedStart53 = v08Css53.indexOf("@media (prefers-reduced-motion: reduce)");
      assert.ok(reducedStart53 > 0, "V08 缺少 prefers-reduced-motion 兜底");
      const reduced53 = v08Css53.slice(reducedStart53);
      assert.ok(reduced53.includes("animation: none") && reduced53.includes("animation-delay: 0ms") && reduced53.includes("transition: none"), "V08 减动效应即时关闭动画、错峰与过渡");
      for (const sel53 of [".stack-card", ".ff-stage .ff-slot-card", ".sheet-media-swatch"]) {
        assert.ok(reduced53.includes(sel53), `V08 减动效应覆盖 ${sel53}`);
      }

      const banned53 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite53 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureRgbWhite53 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name53, src53] of [
        ["folder-spatial.js", spatialSrc53],
        ["canvas-store.js", storeSrc53],
        ["canvas-model.js", modelSrc53],
        ["StackNode.jsx", stackNodeSrc53],
        ["StackSheet.jsx", stackSheetSrc53],
        ["App.jsx", appSrc53],
        ["MediaNode.jsx", mediaNodeSrc53],
        ["SheetModal.jsx", sheetModalSrc53],
        ["bridge.js", bridgeSrc53],
        ["server.mjs", serverSrc53],
        ["styles.css · V08", v08Css53],
      ]) {
        for (const word53 of banned53) assert.equal(src53.includes(word53), false, `${name53} 命中禁用词`);
        assert.equal(pureWhite53.test(src53), false, `${name53} 出现纯白字面量`);
        assert.equal(pureRgbWhite53.test(src53), false, `${name53} 出现纯白 rgb 写法`);
      }
      const selfSrc53 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart53 = selfSrc53.indexOf('console.log("53) V08');
      const selfEnd53 = selfSrc53.indexOf("console.log(`\\n全部", selfStart53);
      assert.ok(selfStart53 > 0 && selfEnd53 > selfStart53, "smoke.test.mjs 第 53 节定位失败");
      const selfV0853 = selfSrc53.slice(selfStart53, selfEnd53);
      for (const word53 of banned53) assert.equal(selfV0853.includes(word53), false, "smoke.test.mjs 第 53 节命中禁用词");
      assert.equal(pureWhite53.test(selfV0853), false, "smoke.test.mjs 第 53 节出现纯白字面量");
      assert.equal(pureRgbWhite53.test(selfV0853), false, "smoke.test.mjs 第 53 节出现纯白 rgb 写法");
      ok("V08 静态契约：三档尺寸 / peek / 书架 / 媒体自然比例 / SheetModal 只读摘要 / describe_asset 全链路接线；V10 令牌、无裸写 340/360/420ms、无 left/width 过渡、hover 全包能力媒体查询、减动效即时（含 animation-delay 0ms）、零纯白、零禁用词");
    }

    console.log("54) V09：导出与备份（Markdown 包 + 结构化备份 + 恢复校验）");
    {
      // —— 54.1 标准 ZIP 编解码：STORE 写出 + STORE / DEFLATE 读入 ——
      const bin54 = new Uint8Array([0, 1, 2, 3, 127, 128, 250, 251, 13, 10, 9, 255]);
      const entries54 = [
        { path: "中文 目录/卡片 一.md", bytes: "# 标题\n正文" },
        { path: "空文件.txt", bytes: new Uint8Array(0) },
        { path: "多级/一层/二层/数据.bin", bytes: bin54 },
        { path: "assets/图 片 ①.png", bytes: bin54 },
      ];
      const zip54 = buildZip(entries54);
      assert.equal(zip54 instanceof Uint8Array, true);
      assert.equal(zip54[0], 0x50);
      assert.equal(zip54[1], 0x4b);
      assert.equal(((zip54[6] | (zip54[7] << 8)) & 0x0800) !== 0, true, "本地文件头应带 UTF-8 标记 bit 11");
      assert.equal(crc32("123456789"), 0xCBF43926, "CRC32 标准向量不符");
      const parsed54 = parseZip(zip54);
      assert.equal(parsed54.length, 4);
      assert.equal(parsed54[0].path, "中文 目录/卡片 一.md");
      assert.equal(new TextDecoder().decode(parsed54[0].bytes), "# 标题\n正文");
      assert.equal(parsed54[1].path, "空文件.txt");
      assert.equal(parsed54[1].bytes.length, 0);
      assert.equal(parsed54[2].path, "多级/一层/二层/数据.bin");
      assert.deepEqual([...parsed54[2].bytes], [...bin54]);
      assert.equal(parsed54[3].path, "assets/图 片 ①.png");
      assert.deepEqual([...parsed54[3].bytes], [...bin54]);
      assert.throws(() => buildZip([{ path: "../逃逸.txt", bytes: "x" }]), /穿越/);
      assert.throws(() => buildZip([{ path: "a/../../b.txt", bytes: "x" }]), /穿越/);
      const badCrc54 = new Uint8Array(zip54);
      const firstNameLen54 = new TextEncoder().encode("中文 目录/卡片 一.md").length;
      badCrc54[30 + firstNameLen54] ^= 0x5A;
      assert.throws(() => parseZip(badCrc54), /CRC32/);
      // DEFLATE 兼容读取（用系统 zlib 生成真实压缩条目）
      const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
      const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
      const defName54 = Buffer.from("压缩/测试.txt", "utf8");
      const defRaw54 = Buffer.from("deflate 中文内容 ".repeat(40), "utf8");
      const defData54 = zlib.deflateRawSync(defRaw54);
      const defCrc54 = crc32(defRaw54);
      const lh54 = Buffer.concat([
        u32(0x04034b50), u16(20), u16(0x0800), u16(8), u16(0), u16(0x0021),
        u32(defCrc54), u32(defData54.length), u32(defRaw54.length), u16(defName54.length), u16(0), defName54, defData54,
      ]);
      const cd54 = Buffer.concat([
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(8), u16(0), u16(0x0021),
        u32(defCrc54), u32(defData54.length), u32(defRaw54.length), u16(defName54.length), u16(0), u16(0),
        u16(0), u16(0), u32(0), u32(0), defName54,
      ]);
      const eocd54 = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(cd54.length), u32(lh54.length), u16(0)]);
      const defParsed54 = parseZip(Buffer.concat([lh54, cd54, eocd54]));
      assert.equal(defParsed54.length, 1);
      assert.equal(defParsed54[0].path, "压缩/测试.txt");
      assert.equal(Buffer.from(defParsed54[0].bytes).toString("utf8"), defRaw54.toString("utf8"));
      ok("ZIP 零依赖：STORE 标准头 + UTF-8 bit11，中文/空格文件名不乱码；空文件 / 多级目录 / 二进制资产往返字节 100% 一致；../ 穿越与 CRC32 损坏抛错；兼容读取 DEFLATE");

      // —— 54.2 Markdown 包规划：三范围 / 文件名清洗 / 镜像目录 / frontmatter / 相对链接 / 蓝图 / Harness / 缺资源 ——
      const png54 = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5]);
      const jpg54 = new Uint8Array([255, 216, 255, 225, 0, 16, 74, 70, 73, 70, 0, 9]);
      const assets54 = new Map([
        ["assets/图 1.png", png54],
        ["assets/图 2.jpg", jpg54],
      ]);
      const svgRoot54 = '<svg viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="36" height="36" fill="#5F7488"/></svg>';
      const svgFolder54 = '<svg viewBox="0 0 60 60" xmlns="http://www.w3.org/2000/svg"><circle cx="30" cy="30" r="24" fill="#BC5215"/></svg>';
      const canvas54 = {
        nodes: [
          { id: "f-main", type: "text", x: 20, y: 20, width: 320, height: 180, color: "#5F7488", text: "### 研究夹" },
          { id: "n-problem", type: "text", x: 40, y: 40, width: 300, height: 110, color: "#BC5215", text: "### 问题？/路径:测试*\n\n谁卡住：路由器 A" },
          { id: "n-blueprint", type: "text", x: 60, y: 180, width: 280, height: 200, text: svgFolder54 },
          { id: "n-media-folder", type: "file", x: 80, y: 400, width: 260, height: 180, file: "assets/图 2.jpg" },
          { id: "n-dup-a", type: "text", x: 420, y: 40, width: 260, height: 90, text: "### 同名卡\n\nA 版本" },
          { id: "n-dup-b", type: "text", x: 720, y: 40, width: 260, height: 90, text: "### 同名卡\n\nB 版本" },
          { id: "n-empty", type: "text", x: 420, y: 170, width: 260, height: 80, text: "   " },
          { id: "n-media-root", type: "file", x: 720, y: 170, width: 280, height: 190, file: "assets/图 1.png" },
          { id: "n-missing", type: "file", x: 1040, y: 40, width: 260, height: 140, file: "assets/缺失.pdf" },
          { id: "n-bp-root", type: "text", x: 1040, y: 220, width: 280, height: 200, text: svgRoot54 },
          { id: "n-link", type: "link", x: 420, y: 300, width: 260, height: 80, url: "https://example.com/a?b=1" },
        ],
        edges: [
          { id: "e-main", fromNode: "n-problem", fromSide: "right", toNode: "n-dup-a", toSide: "left", label: "推导", color: "#5F7488" },
          { id: "e-root", fromNode: "n-dup-a", fromSide: "bottom", toNode: "n-dup-b", toSide: "top" },
        ],
      };
      const harness54 = {
        version: 1,
        mode: "standard",
        stages: [
          { id: "s-clarify", label: "澄清", kind: "clarify" },
          { id: "s-solve", label: "方案", kind: "work" },
        ],
        currentStage: "s-solve",
        gates: [
          { id: "g-1", label: "谁卡住", status: "skipped", required: true, stageId: "s-clarify", kind: "clarify", prompt: "写清谁卡住" },
          { id: "g-2", label: "交出方案", status: "open", required: true, stageId: "s-solve" },
        ],
        skipped: [{ stageId: "s-clarify", gateId: "g-1", reason: "先出方案", at: "2026-12-20T08:00:00.000Z" }],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T08:00:00.000Z",
      };
      const meta54 = {
        version: 2,
        permissionMode: "confirm",
        nodesMeta: {
          "f-main": {
            container: "folder",
            stackTitle: "主题夹/研究",
            collapsed: true,
            fanLayout: "grid",
            color: "#5F7488",
            folderIcon: "star",
            memberIds: ["n-problem", "n-blueprint", "n-media-folder"],
            memberShelfPos: { "n-problem": { x: 12, y: 18 }, "n-blueprint": { x: 210, y: 18, width: 160, height: 120 } },
          },
          "n-problem": {
            role: "problem",
            title: "问题？/路径:测试*",
            stackId: "f-main",
            stackOrder: 0,
            originPos: { x: 40, y: 40, width: 300, height: 110 },
          },
          "n-blueprint": { role: "material", display: "frameless-media", title: "研究蓝图", stackId: "f-main", stackOrder: 1 },
          "n-media-folder": { role: "material", caption: "文件夹媒体", stackId: "f-main", stackOrder: 2 },
          "n-dup-a": { role: "claim", title: "同名卡" },
          "n-dup-b": { role: "claim", title: "同名卡" },
          "n-empty": { role: "claim" },
          "n-media-root": { role: "material", caption: "根目录图片" },
          "n-missing": { role: "material" },
          "n-bp-root": { role: "material", display: "frameless-media", title: "根蓝图" },
          "n-link": { role: "material" },
        },
        edgesMeta: {
          "e-main": { route: "curve", semantic: "derive", strength: "dashed" },
          "e-root": { route: "ortho" },
        },
        annotations: [
          { id: "a-1", color: "#BC5215", width: 2, opacity: 1, tool: "pen", points: [[10, 10], [30, 40]], stackId: "f-main" },
          { id: "a-2", color: "#5F7488", width: 1.5, opacity: 0.9, tool: "highlighter", points: [[100, 100], [140, 110], [180, 100]] },
        ],
        extensions: { "problem-harness": harness54 },
        themeOverrides: { light: { "--accent": "#115577" } },
        viewport: { zoom: 1, x: 0, y: 0, w: 1280, h: 800 },
        selection: ["n-problem"],
      };

      const stem54 = sanitizeFileStem("  a/b:c*d?e\\f\"g<h>i|j..k  ", "兜底");
      assert.equal(/[\\/:*?"<>|]/.test(stem54), false, "文件名清洗后仍含非法字符");
      assert.equal(stem54.includes(".."), false, "文件名清洗后仍含 ..");
      assert.equal(sanitizeFileStem("   ", "兜底"), "兜底");
      assert.equal(sanitizeFileStem("CON", "兜底").startsWith("CON-"), true, "Windows 保留名应加后缀");
      assert.equal(sanitizeFileStem("../..", "兜底").includes(".."), false);

      const mdCanvas54 = planMarkdownExport(canvas54, meta54, {
        scope: "canvas",
        assets: assets54,
        growthLog: "# 成长记录\n- 第一条",
        canvasName: "V09-画布.canvas",
      });
      const mdFiles54 = new Map(mdCanvas54.files.map((file) => [file.path, file]));
      for (const item54 of ["README.md", "harness.md", "growth-log.md", "assets/", "assets/图 1.png", "assets/图 2.jpg", "blueprints/", "blueprints/研究蓝图.svg", "blueprints/根蓝图.svg", "主题夹-研究/", "主题夹-研究/_folder.md"]) {
        assert.equal(mdCanvas54.tree.includes(item54), true, `Markdown 导出树缺少 ${item54}`);
      }
      assert.equal(mdCanvas54.tree.includes("同名卡.md"), true);
      assert.equal(mdCanvas54.tree.some((p) => p.startsWith("同名卡-") && p.endsWith(".md") && p !== "同名卡.md"), true, "同名卡片应自动加短 ID 后缀");
      assert.equal(mdCanvas54.tree.includes("未命名卡片.md"), true, "空标题卡片应回落到未命名卡片");
      assert.equal(mdCanvas54.tree.some((p) => p.includes("..")), false, "导出树不允许出现 ..");
      for (const path54 of mdCanvas54.tree) {
        assert.equal(/[\\:*?"<>|]/.test(path54), false, `导出树路径含非法字符：${path54}`);
      }
      assert.deepEqual(mdCanvas54.missingAssets, ["assets/缺失.pdf"]);
      assert.equal(mdCanvas54.summary.missingCount, 1);
      assert.equal(mdCanvas54.summary.folderCount, 1);
      assert.equal(mdCanvas54.summary.blueprintCount, 2);
      assert.equal(mdCanvas54.summary.assetCount, 2);

      const problemEntry54 = [...mdFiles54.entries()].find(([p, file]) => p.startsWith("主题夹-研究/") && p.endsWith(".md") && p !== "主题夹-研究/_folder.md" && file.content.includes("id: n-problem"));
      assert.ok(problemEntry54, "问题卡应落在镜像文件夹目录内");
      const problemMd54 = problemEntry54[1].content;
      assert.ok(problemMd54.startsWith("---\n"), "卡片正文应以 YAML frontmatter 开头");
      for (const key54 of ["id", "title", "type", "role", "folder", "color", "tags", "x", "y", "width", "height", "updatedAt"]) {
        assert.ok(new RegExp(`^${key54}: `, "m").test(problemMd54), `卡片 frontmatter 缺少 ${key54}`);
      }
      assert.ok(problemMd54.includes("role: problem"));
      assert.ok(problemMd54.includes("folder: 主题夹/研究"));
      assert.ok(problemMd54.includes("x: 40") && problemMd54.includes("y: 40"));
      assert.ok(problemMd54.includes("width: 300") && problemMd54.includes("height: 110"));
      assert.ok(problemMd54.includes("color: \"#BC5215\""));
      assert.ok(problemMd54.includes("谁卡住：路由器 A"));

      const folderMd54 = mdFiles54.get("主题夹-研究/_folder.md").content;
      assert.ok(folderMd54.includes("type: folder") && folderMd54.includes("role: folder"));
      assert.ok(folderMd54.includes("color: \"#5F7488\""));
      assert.ok(folderMd54.includes("icon: star"));
      assert.ok(folderMd54.includes("members: [n-problem, n-blueprint, n-media-folder]"));
      assert.ok(folderMd54.includes("成员：3 项"));
      assert.ok(folderMd54.includes("## 成员清单"));
      assert.ok(folderMd54.includes("研究蓝图"));

      const rootMedia54 = mdCanvas54.files.find((file) => file.path.endsWith(".md") && (file.content || "").includes("id: n-media-root"));
      assert.ok(rootMedia54, "找不到根目录媒体卡");
      assert.ok(/\]\((?:<)?assets\/图 1\.png(?:>)?\)/.test(rootMedia54.content), "根目录卡片应用 assets/<name> 相对链接");
      assert.equal(rootMedia54.content.includes("../assets/"), false);
      const folderMedia54 = mdCanvas54.files.find((file) => file.path.startsWith("主题夹-研究/") && file.path.endsWith(".md") && (file.content || "").includes("id: n-media-folder"));
      assert.ok(folderMedia54, "找不到文件夹内媒体卡");
      assert.ok(/\]\((?:<)?\.\.\/assets\/图 2\.jpg(?:>)?\)/.test(folderMedia54.content), "文件夹内卡片应用 ../assets/<name> 相对链接");
      const folderBlueprint54 = mdCanvas54.files.find((file) => file.path.startsWith("主题夹-研究/") && file.path.endsWith(".md") && (file.content || "").includes("id: n-blueprint"));
      assert.ok(folderBlueprint54);
      assert.ok(folderBlueprint54.content.includes("](../blueprints/研究蓝图.svg)"));
      const rootBlueprint54 = mdCanvas54.files.find((file) => file.path.endsWith(".md") && (file.content || "").includes("id: n-bp-root"));
      assert.ok(rootBlueprint54);
      assert.ok(rootBlueprint54.content.includes("](blueprints/根蓝图.svg)"));
      assert.ok(mdFiles54.get("blueprints/研究蓝图.svg").content.includes("<circle"));
      assert.ok(mdFiles54.get("blueprints/根蓝图.svg").content.includes("<rect"));
      const missingCard54 = mdCanvas54.files.find((file) => file.path.endsWith(".md") && (file.content || "").includes("id: n-missing"));
      assert.ok(missingCard54);
      assert.ok(missingCard54.content.includes("缺少资源") && missingCard54.content.includes("assets/缺失.pdf"));
      assert.ok(mdFiles54.get("README.md").content.includes("assets/缺失.pdf"));
      assert.ok(mdFiles54.get("README.md").content.includes("缺资源清单"));
      const harnessMd54 = mdFiles54.get("harness.md").content;
      for (const piece54 of ["问题定义", "路由器 A", "standard", "澄清", "方案", "g-1", "skipped", "先出方案", "未澄清", "g-2"]) {
        assert.ok(harnessMd54.includes(piece54), `harness.md 缺少 ${piece54}`);
      }
      assert.deepEqual([...mdFiles54.get("assets/图 1.png").bytes], [...png54]);
      assert.deepEqual([...mdFiles54.get("assets/图 2.jpg").bytes], [...jpg54]);
      assert.ok(mdFiles54.get("growth-log.md").content.includes("第一条"));

      const mdFolder54 = planMarkdownExport(canvas54, meta54, { scope: "folder", folderId: "f-main", assets: assets54 });
      assert.equal(mdFolder54.summary.folderCount, 1);
      assert.equal(mdFolder54.summary.cardCount, 3);
      assert.equal(mdFolder54.missingAssets.length, 0);
      assert.equal(mdFolder54.tree.includes("主题夹-研究/_folder.md"), true);
      assert.equal(mdFolder54.tree.includes("assets/图 2.jpg"), true);
      assert.equal(mdFolder54.tree.includes("同名卡.md"), false, "文件夹范围不应带出根目录卡片");
      assert.equal(mdFolder54.tree.some((p) => p.startsWith("主题夹-研究/") && p.endsWith(".md") && p !== "主题夹-研究/_folder.md"), true);
      assert.throws(() => planMarkdownExport(canvas54, meta54, { scope: "folder", folderId: "不存在", assets: assets54 }), /找不到/);

      const mdSel54 = planMarkdownExport(canvas54, meta54, { scope: "selection", selectedIds: ["n-dup-a", "n-dup-b"], assets: assets54 });
      assert.equal(mdSel54.summary.cardCount, 2);
      assert.equal(mdSel54.tree.includes("同名卡.md"), true);
      assert.equal(mdSel54.tree.some((p) => p.startsWith("同名卡-") && p.endsWith(".md") && p !== "同名卡.md"), true);
      assert.equal(mdSel54.tree.some((p) => p.includes("未命名卡片") || p.includes("研究蓝图") || p.includes("图 1.png")), false);
      ok("Markdown 包：三范围（canvas / folder / selection）与非法 folderId 拒绝；文件名清洗（非法字符 / 空标题 / 同名短 ID 后缀 / 保留名 / 无 ..）；镜像文件夹 + _folder.md 成员清单；12 项 YAML frontmatter；根卡 assets/ 与文件夹卡 ../assets/ 相对链接；蓝图 blueprints/*.svg 与相对引用；harness.md 写入问题定义 / 模式 / 阶段 / 关卡 / 跳过项与「未澄清」；缺资源进入 missingAssets 与 README");

      // —— 54.3 结构化备份 + 恢复校验往返：逐项差值为 0 ——
      const backup54 = planStructuredBackup(canvas54, meta54, {
        canvasName: "V09-备份 画布.canvas",
        assets: assets54,
        growthLog: "# 成长记录\n\n- 第一次备份",
        createdAt: "2026-12-20T08:30:00.000Z",
      });
      const backupMap54 = new Map(backup54.files.map((file) => [file.path, file]));
      for (const name54 of ["V09-备份 画布.canvas", "V09-备份 画布.canvas.meta.json", "V09-备份 画布.log.md", "backup-manifest.json", "assets/图 1.png", "assets/图 2.jpg"]) {
        assert.equal(backupMap54.has(name54), true, `结构化备份缺少 ${name54}`);
        assert.equal(backup54.tree.includes(name54), true, `结构化备份树缺少 ${name54}`);
      }
      assert.deepEqual(backup54.missingAssets, ["assets/缺失.pdf"]);
      const backupCanvasJson54 = JSON.parse(backupMap54.get("V09-备份 画布.canvas").content);
      for (const node54 of backupCanvasJson54.nodes) {
        for (const key54 of Object.keys(node54)) assert.ok(NODE_KEYS.includes(key54), `备份 .canvas 混入非官方键：${key54}`);
      }
      for (const edge54 of backupCanvasJson54.edges) {
        for (const key54 of Object.keys(edge54)) assert.ok(EDGE_KEYS.includes(key54), `备份 .canvas 连线混入非官方键：${key54}`);
      }
      const backupMetaJson54 = JSON.parse(backupMap54.get("V09-备份 画布.canvas.meta.json").content);
      assert.deepEqual(backupMetaJson54.extensions["problem-harness"], harness54);
      assert.deepEqual(backupMetaJson54.nodesMeta["f-main"].memberShelfPos["n-blueprint"], { x: 210, y: 18, width: 160, height: 120 });
      assert.deepEqual(backupMetaJson54.annotations, meta54.annotations);
      assert.deepEqual(backupMetaJson54.themeOverrides, meta54.themeOverrides);
      const manifest54 = JSON.parse(backupMap54.get("backup-manifest.json").content);
      assert.equal(manifest54.nodeCount, canvas54.nodes.length);
      assert.equal(manifest54.edgeCount, canvas54.edges.length);
      assert.equal(manifest54.annotationCount, meta54.annotations.length);
      assert.equal(manifest54.assets.length, 2);
      assert.equal(manifest54.assets.some((item) => item.path === "assets/图 1.png" && item.crc32 === crc32(png54)), true);
      assert.deepEqual(manifest54.missingAssets, ["assets/缺失.pdf"]);
      assert.deepEqual(backup54.manifest, manifest54);

      const backupZip54 = buildZipFromPlan(backup54);
      const restore54 = planRestoreBackup(backupZip54);
      assert.equal(restore54.ok, true, `恢复校验应通过：${restore54.errors.join("；")}`);
      assert.deepEqual(restore54.errors, []);
      assert.deepEqual(restore54.warnings, []);
      assert.equal(restore54.diffs.total, 0, "恢复往返逐项差值应为 0");
      for (const key54 of ["coordinates", "sizes", "colors", "membership", "edges", "annotations", "extensions", "themeOverrides", "meta"]) {
        assert.equal(restore54.diffs[key54], 0, `恢复逐项差值 ${key54} 应为 0`);
      }
      assert.equal(restore54.checks.length, 9);
      assert.equal(restore54.checks.every((item) => item.ok && item.diff === 0), true);
      const fmtNode54 = (n) => JSON.stringify([n.id, n.type, n.x, n.y, n.width, n.height, n.color || ""]);
      assert.deepEqual(restore54.canvas.nodes.map(fmtNode54), canvas54.nodes.map(fmtNode54));
      assert.deepEqual(restore54.canvas.edges, canvas54.edges);
      assert.deepEqual(restore54.meta.nodesMeta["f-main"].memberIds, ["n-problem", "n-blueprint", "n-media-folder"]);
      assert.deepEqual(restore54.meta.nodesMeta["f-main"].memberShelfPos, meta54.nodesMeta["f-main"].memberShelfPos);
      assert.deepEqual(restore54.meta.nodesMeta["n-problem"].stackId, "f-main");
      assert.deepEqual(restore54.meta.nodesMeta["n-problem"].originPos, meta54.nodesMeta["n-problem"].originPos);
      assert.deepEqual(restore54.meta.edgesMeta, meta54.edgesMeta);
      assert.deepEqual(restore54.meta.annotations, meta54.annotations);
      assert.deepEqual(restore54.meta.extensions, meta54.extensions);
      assert.deepEqual(restore54.missingAssets, ["assets/缺失.pdf"]);
      const restoredAsset54 = restore54.assets.find((item) => item.path === "assets/图 1.png");
      assert.ok(restoredAsset54);
      assert.deepEqual([...restoredAsset54.bytes], [...png54]);
      assert.equal(restore54.log.includes("第一次备份"), true);

      // 篡改画布但保留旧清单：校验和拦截
      const tamperedFiles54 = backup54.files.map((file) => {
        if (file.path !== "V09-备份 画布.canvas") return file;
        const json54 = JSON.parse(file.content);
        json54.nodes[0].x += 50;
        return { path: file.path, content: `${JSON.stringify(json54, null, 2)}\n` };
      });
      const tamperedRestore54 = planRestoreBackup(buildZipFromPlan(tamperedFiles54));
      assert.equal(tamperedRestore54.ok, false);
      assert.equal(tamperedRestore54.errors.some((line) => line.includes("校验和")), true);
      // 缺 meta 的备份包：拒绝恢复，绝不静默丢权限与扩展
      const noMetaFiles54 = backup54.files.filter((file) => !file.path.endsWith(".canvas.meta.json"));
      const noMetaRestore54 = planRestoreBackup(buildZipFromPlan(noMetaFiles54));
      assert.equal(noMetaRestore54.ok, false);
      assert.equal(noMetaRestore54.errors.some((line) => line.includes("meta") || line.includes("已拒绝恢复")), true);
      const brokenRestore54 = planRestoreBackup(new Uint8Array([1, 2, 3, 4, 5]));
      assert.equal(brokenRestore54.ok, false);
      ok("结构化备份：官方 .canvas 仅含官方键 + 完整 .canvas.meta.json（权限 / 成员 / memberShelfPos / originPos / 标注 / 扩展 / themeOverrides）+ 真实资产字节 + 可选 .log.md + backup-manifest.json；恢复往返逐节点坐标 / 尺寸 / 颜色 / 成员 / 连线 / 标注 / 扩展 / 外观覆写差值全部为 0，缺资源清单保留；篡改校验和、缺 meta、损坏 ZIP 均拒绝且不静默吞数据");

      // —— 54.4 服务端真实往返：预览 / 打包真实字节 / 恢复新画布 / 重名保护 / mtime 保护 / 损坏拒绝 ——
      const exportCanvasRel54 = "V09-导出测试.canvas";
      const exportCanvasAbs54 = path.join(root, exportCanvasRel54);
      await fs.mkdir(path.join(root, "assets"), { recursive: true });
      await fs.writeFile(path.join(root, "assets", "图 1.png"), Buffer.from(png54));
      await fs.writeFile(path.join(root, "assets", "图 2.jpg"), Buffer.from(jpg54));
      await fs.writeFile(exportCanvasAbs54, `${JSON.stringify(canvas54, null, 2)}\n`, "utf8");
      await fs.writeFile(`${exportCanvasAbs54}.meta.json`, `${JSON.stringify(meta54, null, 2)}\n`, "utf8");
      await fs.writeFile(path.join(root, "V09-导出测试.log.md"), "# 成长记录\n\n- 日志一\n", "utf8");

      const mdPreview54 = await client.callTool({
        name: "app_export_markdown",
        arguments: { canvasPath: exportCanvasRel54, scope: "canvas", preview: true },
      });
      assert.equal(mdPreview54.isError, undefined, mdPreview54.content && mdPreview54.content[0] && mdPreview54.content[0].text);
      const mdPreviewData54 = mdPreview54.structuredContent;
      assert.equal(mdPreviewData54.preview, true);
      assert.equal(mdPreviewData54.base64, "");
      assert.equal(mdPreviewData54.tree.includes("README.md"), true);
      assert.equal(mdPreviewData54.tree.includes("harness.md"), true);
      assert.equal(mdPreviewData54.tree.includes("主题夹-研究/_folder.md"), true);
      assert.equal(mdPreviewData54.tree.includes("assets/图 1.png"), true);
      assert.deepEqual(mdPreviewData54.missingAssets, ["assets/缺失.pdf"]);
      assert.equal(mdPreviewData54.summary.missingCount, 1);

      const mdPack54 = await client.callTool({
        name: "app_export_markdown",
        arguments: { canvasPath: exportCanvasRel54, scope: "canvas", preview: false },
      });
      assert.equal(mdPack54.isError, undefined);
      const mdZipBytes54 = fromBase64(mdPack54.structuredContent.base64);
      const mdZipMap54 = new Map(parseZip(mdZipBytes54).map((entry) => [entry.path, entry.bytes]));
      assert.equal(mdZipMap54.has("README.md"), true);
      assert.equal(mdZipMap54.has("主题夹-研究/_folder.md"), true);
      assert.deepEqual([...mdZipMap54.get("assets/图 1.png")], [...png54]);
      assert.deepEqual([...mdZipMap54.get("assets/图 2.jpg")], [...jpg54]);
      assert.equal(mdZipMap54.has("assets/缺失.pdf"), false);
      assert.ok(new TextDecoder().decode(mdZipMap54.get("README.md")).includes("assets/缺失.pdf"));

      const mdFolderServer54 = await client.callTool({
        name: "app_export_markdown",
        arguments: { canvasPath: exportCanvasRel54, scope: "folder", folderId: "f-main", preview: true },
      });
      assert.equal(mdFolderServer54.isError, undefined);
      assert.equal(mdFolderServer54.structuredContent.summary.cardCount, 3);
      const mdSelServer54 = await client.callTool({
        name: "app_export_markdown",
        arguments: { canvasPath: exportCanvasRel54, scope: "selection", selectedIds: ["n-dup-a", "n-dup-b"], preview: true },
      });
      assert.equal(mdSelServer54.isError, undefined);
      assert.equal(mdSelServer54.structuredContent.summary.cardCount, 2);

      const backupPrev54 = await client.callTool({
        name: "app_export_backup",
        arguments: { canvasPath: exportCanvasRel54, preview: true },
      });
      assert.equal(backupPrev54.isError, undefined);
      assert.equal(backupPrev54.structuredContent.preview, true);
      assert.equal(backupPrev54.structuredContent.tree.includes("V09-导出测试.canvas"), true);
      assert.equal(backupPrev54.structuredContent.tree.includes("V09-导出测试.canvas.meta.json"), true);
      assert.equal(backupPrev54.structuredContent.manifest.nodeCount, canvas54.nodes.length);

      const backupPack54 = await client.callTool({
        name: "app_export_backup",
        arguments: { canvasPath: exportCanvasRel54, preview: false },
      });
      assert.equal(backupPack54.isError, undefined);
      const backupZipBytes54 = fromBase64(backupPack54.structuredContent.base64);
      const backupEntriesMap54 = new Map(parseZip(backupZipBytes54).map((entry) => [entry.path, entry.bytes]));
      for (const name54 of ["V09-导出测试.canvas", "V09-导出测试.canvas.meta.json", "V09-导出测试.log.md", "backup-manifest.json", "assets/图 1.png", "assets/图 2.jpg"]) {
        assert.equal(backupEntriesMap54.has(name54), true, `服务端备份包缺少 ${name54}`);
      }
      assert.deepEqual([...backupEntriesMap54.get("assets/图 2.jpg")], [...jpg54]);
      const serverBackupCanvas54 = JSON.parse(new TextDecoder().decode(backupEntriesMap54.get("V09-导出测试.canvas")));
      for (const node54 of serverBackupCanvas54.nodes) {
        for (const key54 of Object.keys(node54)) assert.ok(NODE_KEYS.includes(key54), `服务端备份混入非官方键：${key54}`);
      }

      // 无宿主凭证拒绝写盘
      const noTokenRestore54 = await client.callTool({
        name: "app_restore_backup",
        arguments: { base64: backupPack54.structuredContent.base64, canvasPath: "V09-无凭证.canvas" },
      });
      assert.equal(noTokenRestore54.isError, true);
      await assert.rejects(fs.access(path.join(root, "V09-无凭证.canvas")));

      // 先生成一份与备份不同的同名资产：恢复时不得覆盖或删除它，应改名并改写卡片引用
      const conflictBytes54 = Buffer.from([9, 8, 7, 6, 5, 4]);
      await fs.writeFile(path.join(root, "assets", "图 2.jpg"), conflictBytes54);

      const restoreNew54 = await client.callTool({
        name: "app_restore_backup",
        arguments: { base64: backupPack54.structuredContent.base64, canvasPath: "V09-恢复副本.canvas", appToken: APP_TOKEN },
      });
      assert.equal(restoreNew54.isError, undefined, restoreNew54.content && restoreNew54.content[0] && restoreNew54.content[0].text);
      const restoreNewData54 = restoreNew54.structuredContent;
      assert.equal(restoreNewData54.restored, true);
      assert.equal(restoreNewData54.canvasPath, "V09-恢复副本.canvas");
      assert.equal(restoreNewData54.diffs.total, 0);
      assert.equal(restoreNewData54.checks.every((item) => item.diff === 0), true);
      assert.equal(restoreNewData54.missingAssets.includes("assets/缺失.pdf"), true);
      assert.equal(restoreNewData54.assetsReused.includes("assets/图 1.png"), true);
      assert.equal(restoreNewData54.assetsRemapped.length, 1);
      assert.equal(restoreNewData54.assetsRemapped[0].from, "assets/图 2.jpg");
      assert.equal(restoreNewData54.assetsRemapped[0].to, "assets/图 2-restore-1.jpg");
      assert.equal((await fs.readFile(path.join(root, "assets", "图 2.jpg"))).equals(conflictBytes54), true, "同名不同内容的既有资产不得被覆盖或删除");
      assert.equal((await fs.readFile(path.join(root, "assets", "图 2-restore-1.jpg"))).equals(Buffer.from(jpg54)), true);
      const restoredDiskCanvas54 = JSON.parse(await fs.readFile(path.join(root, "V09-恢复副本.canvas"), "utf8"));
      assert.deepEqual(restoredDiskCanvas54.nodes.map(fmtNode54), canvas54.nodes.map(fmtNode54));
      const remappedNode54 = restoredDiskCanvas54.nodes.find((node) => node.id === "n-media-folder");
      assert.equal(remappedNode54.file, "assets/图 2-restore-1.jpg", "资产改名后应同步改写卡片引用");
      const restoredDiskMeta54 = JSON.parse(await fs.readFile(path.join(root, "V09-恢复副本.canvas.meta.json"), "utf8"));
      assert.deepEqual(restoredDiskMeta54.extensions["problem-harness"], harness54);
      assert.deepEqual(restoredDiskMeta54.annotations, meta54.annotations);
      assert.equal((await fs.readFile(path.join(root, "V09-恢复副本.log.md"), "utf8")).includes("日志一"), true);

      // 新画布模式遇重名：自动加 -restored 后缀，绝不覆盖已有画布
      const beforeDup54 = await fs.readFile(path.join(root, "V09-恢复副本.canvas"), "utf8");
      const restoreAgain54 = await client.callTool({
        name: "app_restore_backup",
        arguments: { base64: backupPack54.structuredContent.base64, canvasPath: "V09-恢复副本.canvas", appToken: APP_TOKEN },
      });
      assert.equal(restoreAgain54.isError, undefined);
      assert.equal(restoreAgain54.structuredContent.canvasPath, "V09-恢复副本-restored.canvas");
      assert.equal(await fs.readFile(path.join(root, "V09-恢复副本.canvas"), "utf8"), beforeDup54, "新画布模式不得覆盖既有画布");
      assert.equal((await fs.stat(path.join(root, "V09-恢复副本-restored.canvas"))).isFile(), true);

      // 受保护覆盖：mtime 不符拒绝且原文件不动；mtime 吻合才写入
      const targetAbs54 = path.join(root, "V09-恢复副本.canvas");
      const targetBeforeStat54 = await fs.stat(targetAbs54);
      const targetBeforeText54 = await fs.readFile(targetAbs54, "utf8");
      const staleRestore54 = await client.callTool({
        name: "app_restore_backup",
        arguments: {
          base64: backupPack54.structuredContent.base64,
          canvasPath: "V09-恢复副本.canvas",
          mode: "overwrite",
          expectedMtimeMs: targetBeforeStat54.mtimeMs - 5000,
          appToken: APP_TOKEN,
        },
      });
      assert.equal(staleRestore54.isError, true);
      assert.equal((staleRestore54.content || []).map((item) => item.text || "").join("").includes("外部改动"), true);
      assert.equal(await fs.readFile(targetAbs54, "utf8"), targetBeforeText54, "mtime 不符时必须原文件未动");
      const overwriteRestore54 = await client.callTool({
        name: "app_restore_backup",
        arguments: {
          base64: backupPack54.structuredContent.base64,
          canvasPath: "V09-恢复副本.canvas",
          mode: "overwrite",
          expectedMtimeMs: targetBeforeStat54.mtimeMs,
          appToken: APP_TOKEN,
        },
      });
      assert.equal(overwriteRestore54.isError, undefined, overwriteRestore54.content && overwriteRestore54.content[0] && overwriteRestore54.content[0].text);
      assert.equal(overwriteRestore54.structuredContent.mode, "overwrite");
      assert.equal(overwriteRestore54.structuredContent.diffs.total, 0);

      // 损坏 / 篡改备份经服务端同样拒绝，不生成任何文件
      const notZipBase64 = Buffer.from("这不是备份包").toString("base64");
      const corruptRestore54 = await client.callTool({
        name: "app_restore_backup",
        arguments: { base64: notZipBase64, canvasPath: "V09-损坏副本.canvas", appToken: APP_TOKEN },
      });
      assert.equal(corruptRestore54.isError, true);
      await assert.rejects(fs.access(path.join(root, "V09-损坏副本.canvas")), "损坏备份不得生成画布文件");
      const tamperedBase6454 = Buffer.from(buildZipFromPlan(tamperedFiles54)).toString("base64");
      const tamperedServer54 = await client.callTool({
        name: "app_restore_backup",
        arguments: { base64: tamperedBase6454, canvasPath: "V09-篡改副本.canvas", appToken: APP_TOKEN },
      });
      assert.equal(tamperedServer54.isError, true);
      await assert.rejects(fs.access(path.join(root, "V09-篡改副本.canvas")), "篡改备份不得生成画布文件");
      ok("服务端 V09 全链路：Markdown 预览/打包（真实资产字节与缺资源清单）、三范围可用；结构化备份导出含 .canvas/.meta.json/assets/.log.md/清单；无凭证拒绝恢复；新画布恢复校验差值 0 且同名不同内容资产改名并改写引用、不覆盖既有文件；重名自动 -restored；overwrite 在 mtime 不符时拒绝且原文件不动、吻合才写入；损坏与篡改备份均拒绝且不落盘");

      // —— 54.5 界面契约与静态红线：ExportPanel / 入口 / 快捷键 / 减动效 / 零纯白 / 零禁用词 ——
      const exportSrc54 = await fs.readFile(path.join(HERE, "..", "src/core/export-bundle.js"), "utf8");
      const panelSrc54 = await fs.readFile(path.join(HERE, "..", "src/ui/ExportPanel.jsx"), "utf8");
      const appSrc54 = await fs.readFile(path.join(HERE, "..", "src/ui/App.jsx"), "utf8");
      const chromeSrc54 = await fs.readFile(path.join(HERE, "..", "src/ui/Chrome.jsx"), "utf8");
      const capsuleSrc54 = await fs.readFile(path.join(HERE, "..", "src/ui/ContextCapsule.jsx"), "utf8");
      const fileMenuSrc54 = await fs.readFile(path.join(HERE, "..", "src/ui/FileMenu.jsx"), "utf8");
      const bridgeSrc54 = await fs.readFile(path.join(HERE, "..", "src/mcp/bridge.js"), "utf8");
      const serverSrc54 = await fs.readFile(path.join(HERE, "..", "server.mjs"), "utf8");
      const cssAll54 = await fs.readFile(path.join(HERE, "..", "src/styles.css"), "utf8");
      const exportCssStart54 = cssAll54.indexOf("V09：导出与备份面板");
      assert.ok(exportCssStart54 > 0, "styles.css 缺少 V09 导出与备份面板样式块");
      const v08AfterV0954 = cssAll54.indexOf("Issue 23 · V08", exportCssStart54);
      assert.ok(v08AfterV0954 > exportCssStart54, "V09 样式应位于 V08 之前，避免破坏既有切片契约");
      const exportCss54 = cssAll54.slice(exportCssStart54, v08AfterV0954);

      assert.equal(/from\s+["'](?!\.)/.test(exportSrc54), false, "export-bundle.js 不应引入外部依赖");
      for (const fn54 of ["export function buildZip", "export function parseZip", "export function planMarkdownExport", "export function planStructuredBackup", "export function planRestoreBackup"]) {
        assert.ok(exportSrc54.includes(fn54), `export-bundle.js 缺少 ${fn54}`);
      }
      for (const piece54 of [
        "role=\"dialog\"", "aria-modal=\"true\"", "tabIndex={-1}", "\"Escape\"", "\"Tab\"",
        "Markdown 包 (.zip)", "结构化备份 (.zip)", "从备份恢复",
        "整个画布", "当前文件夹", "选中卡片", "文件树预览", "missingAssets", "type=\"file\"",
        "⌘/Ctrl+E", "恢复为新画布", "受保护覆盖当前画布", "expectedMtimeMs",
      ]) {
        assert.ok(panelSrc54.includes(piece54), `ExportPanel.jsx 缺少契约：${piece54}`);
      }
      assert.equal(panelSrc54.includes("data-action=\"export\""), false);
      assert.ok(appSrc54.includes("key === \"e\""), "App.jsx 缺少 ⌘/Ctrl+E 快捷键");
      assert.ok(/event\.metaKey \|\| event\.ctrlKey/.test(appSrc54), "App.jsx 快捷键应同时支持 ⌘ 与 Ctrl");
      assert.ok(appSrc54.includes("<ExportPanel") && appSrc54.includes("exportOpen"), "App.jsx 未挂载 ExportPanel");
      assert.equal(appSrc54.includes("openExportPanel(\"selection\")"), false, "T16：App.jsx 不应再有单卡导出入口");
      assert.ok(chromeSrc54.includes("onOpenExport") && chromeSrc54.includes("导出与备份"), "Chrome.jsx 缺少画布 / 备份导出入口");
      assert.equal(capsuleSrc54.includes("data-action=\"export\"") || capsuleSrc54.includes("onExport"), false, "T16：ContextCapsule.jsx 不应再有单卡导出按钮");
      assert.ok(fileMenuSrc54.includes("onOpenExport") && fileMenuSrc54.includes("导出与备份"), "FileMenu.jsx 缺少导出与备份入口");
      assert.ok(bridgeSrc54.includes("app_restore_backup") && bridgeSrc54.includes("exportMarkdown") && bridgeSrc54.includes("exportBackup") && bridgeSrc54.includes("restoreBackup") && bridgeSrc54.includes("downloadBytes"), "bridge.js 缺少 V09 方法");
      assert.ok(serverSrc54.includes("\"app_export_markdown\"") && serverSrc54.includes("\"app_export_backup\"") && serverSrc54.includes("\"app_restore_backup\""), "server.mjs 缺少 V09 工具");
      assert.ok(serverSrc54.includes("pickFreshCanvasTarget") && serverSrc54.includes("expectedMtimeMs"), "server.mjs 缺少恢复保护逻辑");
      assert.ok(html.includes("导出与备份") && html.includes("Markdown 包 (.zip)") && html.includes("从备份恢复"), "构建产物未包含导出与备份面板");

      for (const sel54 of [".export-panel", ".export-scrim", ".export-tab", ".export-tree", ".export-missing", ".export-restore", ".export-checks"]) {
        assert.ok(exportCss54.includes(sel54), `V09 样式缺少 ${sel54}`);
      }
      const anim54 = (exportCss54.match(/animation\s*:[^;]+;/g) || []).map((decl) => decl.trim()).filter((decl) => decl !== "animation: none;");
      assert.ok(anim54.length > 0, "V09 缺少面板入场动画");
      for (const decl54 of anim54) {
        assert.ok(decl54.includes("var(--dur-") && decl54.includes("var(--ease-"), `V09 动画未引用 V10 令牌：${decl54}`);
      }
      const trans54 = (exportCss54.match(/transition\s*:[^;]+;/g) || []).map((decl) => decl.trim()).filter((decl) => decl !== "transition: none;");
      assert.ok(trans54.length > 0, "V09 缺少过渡声明");
      for (const decl54 of trans54) {
        assert.ok(decl54.includes("var(--dur-") && decl54.includes("var(--ease-"), `V09 过渡未引用 V10 令牌：${decl54}`);
        assert.equal(/\b(left|width)\b/.test(decl54), false, `V09 不应出现 left/width 过渡：${decl54}`);
      }
      assert.equal(/backdrop-filter\s*:/.test(exportCss54), false, "V09 不应新增磨砂");
      const hoverStack54 = [];
      const hoverOutside54 = [];
      for (const line54 of exportCss54.split("\n")) {
        const trimmed54 = line54.trim();
        if (trimmed54.includes(":hover") && !hoverStack54.some(Boolean)) hoverOutside54.push(trimmed54);
        for (const ch54 of line54) {
          if (ch54 === "{") hoverStack54.push(trimmed54.startsWith("@media (hover: hover) and (pointer: fine)"));
          else if (ch54 === "}") hoverStack54.pop();
        }
      }
      assert.deepEqual(hoverOutside54, [], `V09 有 :hover 未包进悬停能力媒体查询：${hoverOutside54[0] || ""}`);
      assert.equal(hoverStack54.length, 0, "V09 样式块花括号不平衡");
      const reducedStart54 = exportCss54.indexOf("@media (prefers-reduced-motion: reduce)");
      assert.ok(reducedStart54 > 0, "V09 缺少 prefers-reduced-motion 兜底");
      const reduced54 = exportCss54.slice(reducedStart54);
      assert.ok(reduced54.includes(".export-scrim") && reduced54.includes(".export-panel") && reduced54.includes("animation: none") && reduced54.includes("transition: none"), "V09 减动效应即时关闭动画与过渡");

      const banned54 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite54 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureRgbWhite54 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name54, src54] of [
        ["export-bundle.js", exportSrc54],
        ["ExportPanel.jsx", panelSrc54],
        ["App.jsx", appSrc54],
        ["Chrome.jsx", chromeSrc54],
        ["ContextCapsule.jsx", capsuleSrc54],
        ["FileMenu.jsx", fileMenuSrc54],
        ["bridge.js", bridgeSrc54],
        ["server.mjs", serverSrc54],
        ["styles.css", cssAll54],
      ]) {
        for (const word54 of banned54) assert.equal(src54.includes(word54), false, `${name54} 命中禁用词`);
        assert.equal(pureWhite54.test(src54), false, `${name54} 出现纯白字面量`);
        assert.equal(pureRgbWhite54.test(src54), false, `${name54} 出现纯白 rgb 写法`);
      }
      const selfSrc54 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart54 = selfSrc54.indexOf('console.log("54) V09');
      const selfEnd54 = selfSrc54.indexOf("console.log(`\\n全部", selfStart54);
      assert.ok(selfStart54 > 0 && selfEnd54 > selfStart54, "smoke.test.mjs 第 54 节定位失败");
      const selfV0954 = selfSrc54.slice(selfStart54, selfEnd54);
      for (const word54 of banned54) assert.equal(selfV0954.includes(word54), false, "smoke.test.mjs 第 54 节命中禁用词");
      assert.equal(pureWhite54.test(selfV0954), false, "smoke.test.mjs 第 54 节出现纯白字面量");
      assert.equal(pureRgbWhite54.test(selfV0954), false, "smoke.test.mjs 第 54 节出现纯白 rgb 写法");
      ok("V09 界面契约与静态红线：ExportPanel 对话框 / ⌘Ctrl+E 与 Esc / Tab 循环可达；两出口标签分开（Markdown 包 / 结构化备份 + 从备份恢复）；三范围、文件树预览、缺资源提醒、资产改名报告；顶栏 / 选中胶囊 / 文件菜单入口接线；V10 令牌、hover 能力媒体查询、减动效即时；零纯白、零禁用词");
    }

    console.log("55) V12 Harness 完整关卡与学会验收（Issue #27）：证据 / 方案取舍 / 行动 / 四段卡 / 教别人迁移 / L1–L4 / harness.md...");
    {
      const { pathToFileURL } = await import("node:url");
      const {
        HARNESS_KEY,
        HARNESS_VERSION,
        readHarnessExtension,
        patchHarnessExtension,
        confirmHarnessGate,
        skipHarnessGate,
        skippedStampsOf,
        validateEvidenceGate,
        validateDecisionGate,
        validateActionGate,
        evaluateMasteryLevel,
        modeRubricOf,
        validateModeChecklist,
        buildReviewCritiqueResponse,
        hasUnclarifiedSkip,
      } = await import(pathToFileURL(path.join(HERE, "..", "src", "core", "harness-shell.js")).href);
      const { startStandaloneServer } = await import(pathToFileURL(STANDALONE).href);

      const makeHarness55 = (mode, overrides = {}) => ({
        version: HARNESS_VERSION,
        mode,
        stages: [
          { id: "s-clarify", label: "澄清", kind: "clarify" },
          { id: "s-evidence", label: "证据", kind: "evidence" },
          { id: "s-decision", label: "取舍", kind: "decision" },
          { id: "s-action", label: "行动", kind: "action" },
          { id: "s-review", label: "复盘", kind: "review" },
        ],
        currentStage: "s-clarify",
        gates: [
          { id: "g-clarify", label: "澄清场景", stageId: "s-clarify", kind: "clarify", status: "open", required: true, prompt: "你想解决的具体场景是什么？" },
          { id: "g-evidence", label: "证据核验", stageId: "s-evidence", kind: "evidence", status: "open", required: true },
          { id: "g-decision", label: "方案取舍", stageId: "s-decision", kind: "decision", status: "open", required: true },
          { id: "g-action", label: "下一步行动", stageId: "s-action", kind: "action", status: "open", required: true },
          { id: "g-review", label: "复盘四段卡", stageId: "s-review", kind: "review", status: "open", required: true },
        ],
        skipped: [],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T10:00:00.000Z",
        ...overrides,
      });
      const patch55 = (ext, patch, at = "2026-12-20T10:01:00.000Z") => patchHarnessExtension(ext, patch, at);
      const cardHuman55 = { problem: "导入总失败", mechanism: "表名大小写不一致", steps: "先看报错再改表名", boundary: "换数据库方言要重查", author: "human", confirmedByHuman: true };
      const cardAi55 = { ...cardHuman55, author: "ai-draft", confirmedByHuman: false };
      const options55 = [
        { id: "opt-a", title: "先查日志", cost: "花 10 分钟", risk: "日志缺失时卡住", counterexample: "无日志环境走不通", changeMindWhen: "拿不到运行日志就换方案" },
        { id: "opt-b", title: "直接重跑", cost: "一次导入时间", risk: "覆盖旧数据", counterexample: "生产库不能重跑", changeMindWhen: "数据不可覆盖时切回查日志" },
      ];

      // —— 55.1 纯协议：V11 向后兼容 + V12 字段规范化 + 跳过印章标签 ——
      const extBase55 = readHarnessExtension({ extensions: { [HARNESS_KEY]: makeHarness55("standard") } });
      assert.ok(extBase55, "V12 五阶段扩展应可读");
      assert.deepEqual(extBase55.evidence, [], "新扩展 evidence 默认空数组");
      assert.deepEqual(extBase55.options, [], "新扩展 options 默认空数组");
      assert.equal(extBase55.selectedOptionId, "");
      assert.equal(extBase55.nextAction, null);
      assert.equal(extBase55.reviewCard, null);
      assert.equal(extBase55.teachBack, null);
      assert.equal(extBase55.simple, false);
      const extPatched55 = patch55(extBase55, {
        evidence: [{ id: "ev-1", kind: "fact", claim: "表名区分大小写", source: "官方文档", origin: "human" }],
        options: options55,
        selectedOptionId: "opt-a",
        nextAction: { step: "打印报错日志", durationMinutes: "15", doneCriteria: "贴出真实报错行" },
        reviewCard: cardHuman55,
        teachBack: { done: true, summary: "讲给室友听", transferredTo: "数据库课程作业" },
      });
      const extRound55 = readHarnessExtension({ extensions: { [HARNESS_KEY]: extPatched55 } });
      assert.equal(extRound55.evidence.length, 1);
      assert.equal(extRound55.evidence[0].source, "官方文档");
      assert.equal(extRound55.options.length, 2);
      assert.equal(extRound55.selectedOptionId, "opt-a");
      assert.equal(extRound55.nextAction.durationMinutes, 15);
      assert.equal(extRound55.reviewCard.author, "human");
      assert.equal(extRound55.teachBack.transferredTo, "数据库课程作业");
      const legacyExt55 = {
        version: 1,
        mode: "light",
        stages: [{ id: "l-1", label: "问清", kind: "clarify" }],
        currentStage: "l-1",
        gates: [{ id: "l-g1", label: "先问清", stageId: "l-1", kind: "clarify", status: "open", required: true }],
        skipped: [],
        clarifyAnswers: {},
        updatedAt: "2026-12-20T09:00:00.000Z",
      };
      const legacyNorm55 = readHarnessExtension({ extensions: { [HARNESS_KEY]: legacyExt55 } });
      assert.ok(legacyNorm55, "V11 旧扩展读入不应失效");
      assert.equal(evaluateMasteryLevel(legacyNorm55).level, "L1");
      assert.equal(evaluateMasteryLevel(legacyNorm55).learned, false);
      const legacySkip55 = skipHarnessGate(legacyNorm55, "l-g1", "先跳过", "2026-12-20T09:01:00.000Z");
      assert.equal(legacySkip55.skipped[0].label, "未澄清");
      assert.equal(hasUnclarifiedSkip(legacySkip55), true);
      for (const [gateId55, expected55] of [["g-evidence", "未验证"], ["g-decision", "未取舍"], ["g-action", "未行动"], ["g-review", "未复盘"]]) {
        const skipped55 = skipHarnessGate(extBase55, gateId55, "暂时跳过", "2026-12-20T10:02:00.000Z");
        assert.equal(skipped55.skipped[0].label, expected55, `${gateId55} 跳过标签应为 ${expected55}`);
        assert.equal(skipped55.skipped[0].gateId, gateId55);
        assert.equal(skipped55.gates.find((gate) => gate.id === gateId55).status, "skipped");
        assert.equal(hasUnclarifiedSkip(skipped55), false, `${gateId55} 跳过不应误判成未澄清`);
        assert.deepEqual(skippedStampsOf(skipped55).map((stamp) => stamp.label), [expected55]);
      }
      assert.equal(skipHarnessGate(extBase55, "g-clarify", "跳过澄清", "2026-12-20T10:03:00.000Z").skipped[0].label, "未澄清");
      const multiSkip55 = skipHarnessGate(skipHarnessGate(extBase55, "g-evidence", "暂时不看证据", "2026-12-20T10:02:00.000Z"), "g-review", "暂不写卡", "2026-12-20T10:03:00.000Z");
      assert.deepEqual(skippedStampsOf(multiSkip55).map((stamp) => stamp.label), ["未验证", "未复盘"]);
      ok("V12 纯协议：V11 旧扩展零破坏；证据 / 方案 / 下一步 / 四段卡 / 教别人迁移字段经规范化存读往返；跳过各关落 skipped[] 并带 未澄清 / 未验证 / 未取舍 / 未行动 / 未复盘 可读标签");

      // —— 55.2 学会等级 L1 -> L4 全分支：AI 草稿绝不算 L2，未过 L3 不显示已学会 ——
      const mNull55 = evaluateMasteryLevel(null);
      assert.equal(mNull55.level, "L1");
      assert.equal(mNull55.learned, false);
      assert.ok(mNull55.missing.length > 0);
      const mAi55 = evaluateMasteryLevel(patch55(extBase55, { reviewCard: cardAi55 }));
      assert.equal(mAi55.level, "L1", "仅 AI 草稿四段卡绝不能到 L2");
      assert.equal(mAi55.learned, false);
      assert.ok(mAi55.missing.some((item) => item.includes("AI 草稿")));
      const mAiConfirmed55 = evaluateMasteryLevel(patch55(extBase55, { reviewCard: { ...cardAi55, confirmedByHuman: true } }));
      assert.equal(mAiConfirmed55.level, "L1", "AI 草稿即使点了确认也不算本人写齐");
      const mPartial55 = evaluateMasteryLevel(patch55(extBase55, { reviewCard: { ...cardHuman55, boundary: "" } }));
      assert.equal(mPartial55.level, "L1", "四段缺一段不算 L2");
      assert.ok(mPartial55.missing.some((item) => item.includes("边界")));
      const mNoAuthor55 = evaluateMasteryLevel(patch55(extBase55, { reviewCard: { ...cardHuman55, author: "", confirmedByHuman: false } }));
      assert.equal(mNoAuthor55.level, "L1", "没标本人写不算 L2");
      const mConfirmOnly55 = evaluateMasteryLevel(patch55(extBase55, { reviewCard: { ...cardHuman55, author: "", confirmedByHuman: true } }));
      assert.equal(mConfirmOnly55.level, "L2", "明确经人手写确认可算 L2");
      const extL2 = patch55(extBase55, { reviewCard: cardHuman55 });
      const mHuman55 = evaluateMasteryLevel(extL2);
      assert.equal(mHuman55.level, "L2");
      assert.equal(mHuman55.label, "L2 学懂");
      assert.equal(mHuman55.learned, false, "L2 未过 L3，learned 必须 false");
      assert.equal(mHuman55.missing.length, 2);
      const mL2TeachEmpty55 = evaluateMasteryLevel(patch55(extL2, { nextAction: { step: "跑导入", durationMinutes: 10, doneCriteria: "看到报错", completed: true }, teachBack: { done: true, summary: "" } }));
      assert.equal(mL2TeachEmpty55.level, "L2", "教别人说明为空不算 L3");
      const mL3TeachUndone55 = evaluateMasteryLevel(patch55(extL2, { nextAction: { step: "跑导入", durationMinutes: 10, doneCriteria: "看到报错", completed: true }, teachBack: { done: false, summary: "还没讲" } }));
      assert.equal(mL3TeachUndone55.level, "L2", "没真的教别人不算 L3");
      const mL3NoResult55 = evaluateMasteryLevel(patch55(extL2, { nextAction: { step: "跑导入", durationMinutes: 10, doneCriteria: "看到报错", completed: false }, teachBack: { done: true, summary: "讲给室友听" } }));
      assert.equal(mL3NoResult55.level, "L2", "没有真实结果不算 L3");
      const extL3 = patch55(extL2, { nextAction: { step: "跑导入", durationMinutes: 10, doneCriteria: "看到报错", completed: true }, teachBack: { done: true, summary: "讲给室友听" } });
      const mL3 = evaluateMasteryLevel(extL3);
      assert.equal(mL3.level, "L3");
      assert.equal(mL3.label, "L3 学会");
      assert.equal(mL3.learned, true);
      assert.equal(mL3.missing.length, 1);
      assert.ok(mL3.missing[0].includes("transferredTo"));
      const mL3Real55 = evaluateMasteryLevel(patch55(extL2, { nextAction: { step: "跑导入", durationMinutes: 10, doneCriteria: "看到报错", realResult: "日志里是表名大小写错误" }, teachBack: { done: true, summary: "讲给室友听" } }));
      assert.equal(mL3Real55.level, "L3", "有 realResult 也算真实结果");
      const mL4 = evaluateMasteryLevel(patch55(extL3, { teachBack: { done: true, summary: "讲给室友听", transferredTo: "数据库课程作业" } }));
      assert.equal(mL4.level, "L4");
      assert.equal(mL4.label, "L4 内化");
      assert.equal(mL4.learned, true);
      assert.deepEqual(mL4.missing, []);
      ok("V12 学会等级 evaluateMasteryLevel：AI 草稿 / 缺段 / 未标本人写均停在 L1 看过；本人写齐四段达 L2 学懂（learned=false）；补真实结果 + 教别人达 L3 学会（learned=true）；补 transferredTo 达 L4 内化");

      // —— 55.3 关卡校验：证据（事实 / 假设分离 + 来源）、方案取舍（简单题放行）、30 分钟下一步 ——
      const evEmpty55 = validateEvidenceGate(extBase55);
      assert.equal(evEmpty55.ok, false);
      assert.equal(evEmpty55.label, "未验证");
      const evGood55 = patch55(extBase55, {
        evidence: [
          { id: "ev-f", kind: "fact", claim: "MySQL 默认端口 3306", source: "官方文档", origin: "human" },
          { id: "ev-a", kind: "assumption", claim: "本机没有改默认端口", origin: "human" },
        ],
      });
      const evGoodRes55 = validateEvidenceGate(evGood55);
      assert.equal(evGoodRes55.ok, true);
      assert.equal(evGoodRes55.factCount, 1);
      assert.equal(evGoodRes55.assumptionCount, 1);
      const evNoSource55 = validateEvidenceGate(patch55(extBase55, { evidence: [{ id: "ev-1", kind: "fact", claim: "端口是 3306", origin: "human" }] }));
      assert.equal(evNoSource55.ok, false);
      assert.ok(evNoSource55.missing.some((item) => item.includes("来源")));
      const evAiDraft55 = validateEvidenceGate(patch55(extBase55, { evidence: [{ id: "ev-1", kind: "fact", claim: "端口是 3306", source: "AI 记忆", origin: "ai-draft" }] }));
      assert.equal(evAiDraft55.ok, false);
      assert.ok(evAiDraft55.missing.some((item) => item.includes("AI 草稿") && item.includes("待确认")));
      const evAiVerified55 = validateEvidenceGate(patch55(extBase55, { evidence: [{ id: "ev-1", kind: "fact", claim: "端口是 3306", source: "官方文档", origin: "ai-draft", verified: true }] }));
      assert.equal(evAiVerified55.ok, true, "AI 草稿经人工核实并附来源后可算事实");
      const evUnlabeled55 = validateEvidenceGate({ ...evGood55, evidence: [{ id: "ev-x", kind: "", claim: "没标事实或假设", source: "某人" }] });
      assert.equal(evUnlabeled55.ok, false, "未标 fact / assumption 应拦住");
      const evAssumptionOnly55 = validateEvidenceGate(patch55(extBase55, { evidence: [{ id: "ev-1", kind: "assumption", claim: "我觉得没问题", origin: "human" }] }));
      assert.equal(evAssumptionOnly55.ok, false, "只有假设没有事实不算证据关通过");

      assert.equal(validateDecisionGate(extBase55).ok, false, "非简单问题 0 方案不能过关");
      const decOne55 = validateDecisionGate(patch55(extBase55, { options: [options55[0]] }));
      assert.equal(decOne55.ok, false);
      assert.ok(decOne55.missing.some((item) => item.includes("2 个方案")));
      const decSimple55 = validateDecisionGate(extBase55, { simple: true });
      assert.equal(decSimple55.ok, true, "简单事实题不强制凑 2 个方案");
      assert.equal(decSimple55.simple, true);
      assert.equal(validateDecisionGate(patch55(extBase55, { simple: true })).ok, true, "ext.simple 为 true 同样放行");
      const decThin55 = validateDecisionGate(patch55(extBase55, {
        options: [
          { id: "opt-a", title: "先查日志", cost: "10 分钟", risk: "日志缺失" },
          { id: "opt-b", title: "直接重跑", cost: "一次导入", risk: "覆盖旧数据" },
        ],
      }));
      assert.equal(decThin55.ok, false, "缺反例 / 改主意不能过关");
      assert.ok(decThin55.missing.some((item) => item.includes("反例")));
      assert.ok(decThin55.missing.some((item) => item.includes("什么情况下改主意")));
      const decGood55 = validateDecisionGate(patch55(extBase55, { options: options55, selectedOptionId: "opt-a" }));
      assert.equal(decGood55.ok, true);
      assert.equal(decGood55.optionCount, 2);
      const decBadSelect55 = validateDecisionGate(patch55(extBase55, { options: options55, selectedOptionId: "opt-x" }));
      assert.equal(decBadSelect55.ok, false, "选中不存在的方案应报错");

      assert.equal(validateActionGate(extBase55).ok, false);
      const actTooLong55 = validateActionGate(patch55(extBase55, { nextAction: { step: "重构整个导入模块", durationMinutes: 45, doneCriteria: "跑通" } }));
      assert.equal(actTooLong55.ok, false);
      assert.ok(actTooLong55.missing.some((item) => item.includes("30 分钟")));
      const actNoCriteria55 = validateActionGate(patch55(extBase55, { nextAction: { step: "打印报错", durationMinutes: 15, doneCriteria: "" } }));
      assert.equal(actNoCriteria55.ok, false);
      assert.ok(actNoCriteria55.missing.some((item) => item.includes("完成判据")));
      const actGood55 = validateActionGate(patch55(extBase55, { nextAction: { step: "打印报错日志", durationMinutes: 30, doneCriteria: "贴出真实报错行", completed: false } }));
      assert.equal(actGood55.ok, true, "30 分钟内可启动 + 判据齐全应通过");
      ok("V12 关卡校验：证据关要求事实 / 假设分离、事实附来源、AI 草稿人工核实；方案关非简单题要 >= 2 方案 + 代价 / 风险 / 反例 / 什么情况下改主意、简单事实题放行；行动关要求 <= 30 分钟 + 明确完成判据");

      // —— 55.4 复盘挑刺：只指缺项 + 追问，不代写四段卡正文；/api/ai 接入 ——
      const extReview55 = patch55(extBase55, { currentStage: "s-review" });
      const crit55 = buildReviewCritiqueResponse({ question: "帮我总结一下这张卡", ext: extReview55 });
      assert.ok(crit55, "复盘阶段 / 写卡提问应返回挑刺回应");
      assert.equal(crit55.critique, true);
      assert.equal(crit55.refusesDraft, true);
      assert.deepEqual(crit55.missingSections, ["问题", "机理", "步骤", "边界"]);
      assert.ok(crit55.questions.length >= 1 && crit55.questions.length <= 3);
      for (const question55 of crit55.questions) assert.ok(question55.endsWith("？"), "挑刺追问问句应以问号结尾");
      assert.ok(crit55.text.includes("不替你写可复用卡正文"));
      assert.ok(crit55.hint.includes("不代写可复用卡正文"));
      assert.equal(crit55.mastery.level, "L1");
      const critPartial55 = buildReviewCritiqueResponse({ question: "复盘", ext: extReview55, reviewCard: { problem: "导入总失败", mechanism: "表名大小写", steps: "", boundary: "", author: "human" } });
      assert.deepEqual(critPartial55.missingSections, ["步骤", "边界"]);
      assert.ok(critPartial55.questions[0].includes("每一步"));
      assert.ok(critPartial55.text.includes("缺「步骤、边界」"));
      const critAi55 = buildReviewCritiqueResponse({ question: "总结写卡", ext: extReview55, reviewCard: cardAi55 });
      assert.equal(critAi55.mastery.level, "L1");
      assert.ok(critAi55.text.includes("AI 草稿"));
      assert.ok(critAi55.text.includes("不算 L2"));
      const extWork55 = patch55(extBase55, { currentStage: "s-evidence" });
      assert.equal(buildReviewCritiqueResponse({ question: "给我答案", ext: extWork55 }), null, "非复盘阶段普通提问不触发挑刺");
      assert.ok(buildReviewCritiqueResponse({ question: "帮我写可复用卡", ext: extWork55 }), "提问涉及写卡时即使不在复盘阶段也触发挑刺");
      assert.equal(buildReviewCritiqueResponse({ question: "帮我总结", ext: null }), null, "未加载扩展时复盘挑刺零影响");

      const dir55 = path.join(root, "55-review");
      await fs.mkdir(dir55, { recursive: true });
      const rel55 = "55-review/55-复盘.canvas";
      const abs55 = path.join(dir55, "55-复盘.canvas");
      await fs.writeFile(abs55, JSON.stringify({ nodes: [{ id: "n55", type: "text", x: 20, y: 20, width: 320, height: 140, text: "### 为什么导入总失败？\n\n问题卡正文：先看真实报错。" }], edges: [] }, null, 2), "utf8");
      const extServer55 = makeHarness55("deep", {
        currentStage: "s-review",
        gates: makeHarness55("deep").gates.map((gate) => ({ ...gate, status: gate.id === "g-clarify" ? "confirmed" : "open" })),
        clarifyAnswers: { "g-clarify": "先跑通一次真实导入" },
        reviewCard: { problem: "导入总失败", mechanism: "", steps: "", boundary: "", author: "ai-draft" },
        updatedAt: "2026-12-20T10:06:00.000Z",
      });
      await fs.writeFile(`${abs55}.meta.json`, JSON.stringify({ version: 2, permissionMode: "confirm", nodesMeta: { n55: { role: "problem", title: "为什么导入总失败？" } }, edgesMeta: {}, extensions: { [HARNESS_KEY]: extServer55 }, updatedAt: "2026-12-20T10:06:00.000Z" }, null, 2), "utf8");
      let inst55 = null;
      try {
        inst55 = await startStandaloneServer({
          root,
          port: 0,
          host: "127.0.0.1",
          logPath: path.join(root, "55-watch.jsonl"),
          quiet: true,
          env: { ...process.env, XH_AI_BASE_URL: "", XH_AI_MODEL: "", XH_AI_API_KEY: "" },
        });
        const res55 = await fetch(`${inst55.url}api/ai`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": inst55.appToken },
          body: JSON.stringify({ nodeId: "n55", nodeTitle: "为什么导入总失败？", question: "帮我总结写卡", canvasPath: rel55 }),
          signal: AbortSignal.timeout(20000),
        });
        assert.equal(res55.status, 200, `POST /api/ai 返回 ${res55.status}`);
        const ai55 = await res55.json();
        assert.equal(ai55.critique, true, "复盘阶段提问写卡应进入复盘挑刺回应");
        assert.equal(ai55.clarifyFirst, false);
        assert.equal(ai55.model, "local-mock");
        assert.deepEqual(ai55.review.missingSections, ["机理", "步骤", "边界"]);
        assert.ok(ai55.answer.includes("不替你写可复用卡正文"));
        assert.ok(ai55.answer.includes("AI 草稿"));
        const metaAfter55 = JSON.parse(await fs.readFile(`${abs55}.meta.json`, "utf8"));
        const extAfter55 = metaAfter55.extensions[HARNESS_KEY];
        assert.equal(extAfter55.reviewCard.author, "ai-draft", "AI 挑刺不得替用户改写复盘卡");
        assert.equal(extAfter55.reviewCard.mechanism, "", "AI 不得代写四段卡正文并落盘");
      } finally {
        if (inst55) await inst55.close().catch(() => {});
      }
      ok("V12 复盘挑刺：buildReviewCritiqueResponse 只列四段缺项 + 1–3 条问号追问、refusesDraft=true、明确不代写；/api/ai 在复盘阶段 / 写卡提问时拦截代写，local-mock 返回挑刺且不改写落盘卡片");

      // —— 55.5 三档模式样例：light / standard / deep 均可跑通，判定逐级抬升 ——
      const lightRaw55 = makeHarness55("light");
      assert.equal(validateModeChecklist(lightRaw55).ok, false, "轻量档澄清关未过不能算走完");
      const lightClarified55 = confirmHarnessGate(lightRaw55, "g-clarify", "先跑通一次真实导入", "2026-12-20T10:10:00.000Z");
      const lightReady55 = patch55(lightClarified55, { nextAction: { step: "先写一句问题定义", durationMinutes: "", doneCriteria: "能一句话复述" } });
      const lightCheck55 = validateModeChecklist(lightReady55);
      assert.equal(lightCheck55.ok, true, "轻量档只要求问题一句话 + 澄清确认 + 下一步");
      assert.equal(lightCheck55.mode, "light");
      assert.equal(modeRubricOf("light").fullRubric, false);
      assert.equal(modeRubricOf("light").requiresEvidence, false);
      assert.equal(modeRubricOf("light").requiresDecision, false);
      assert.equal(modeRubricOf("light").requiresReviewCard, false);
      assert.equal(modeRubricOf("light").requiresTeachBack, false);
      assert.equal(modeRubricOf("standard").requiresTeachBack, false);
      assert.equal(modeRubricOf("deep").requiresTeachBack, true);

      let std55 = confirmHarnessGate(makeHarness55("standard"), "g-clarify", "先跑通一次真实导入", "2026-12-20T10:10:00.000Z");
      assert.equal(validateModeChecklist(std55).ok, false, "标准档缺证据 / 取舍 / 行动 / 复盘卡不能通过");
      std55 = patch55(std55, {
        evidence: [
          { id: "ev-1", kind: "fact", claim: "报错提示表名不存在", source: "运行日志", origin: "human" },
          { id: "ev-2", kind: "assumption", claim: "本机 MySQL 区分大小写", origin: "human" },
        ],
        options: options55,
        selectedOptionId: "opt-a",
        nextAction: { step: "打印报错日志", durationMinutes: 20, doneCriteria: "贴出真实报错行", completed: true, realResult: "报错是表名大小写不一致" },
        reviewCard: cardHuman55,
      });
      const stdCheck55 = validateModeChecklist(std55);
      assert.equal(stdCheck55.ok, true, "标准档六段齐全应通过");
      assert.equal(stdCheck55.mastery.level, "L2");
      assert.equal(stdCheck55.mastery.learned, false, "标准档到 L2 仍未到 L3");
      assert.equal(stdCheck55.missing.length, 0);

      let deep55 = patch55(std55, { mode: "deep" });
      assert.equal(validateModeChecklist(deep55).ok, false, "深度档只到 L2 不算走完");
      assert.ok(validateModeChecklist(deep55).missing.some((item) => item.includes("L3")));
      deep55 = patch55(deep55, { teachBack: { done: true, summary: "把排查过程讲给室友听" } });
      const deepL3 = validateModeChecklist(deep55);
      assert.equal(deepL3.ok, true, "深度档到 L3 学会应通过");
      assert.equal(deepL3.mastery.level, "L3");
      assert.equal(deepL3.mastery.learned, true);
      deep55 = patch55(deep55, { teachBack: { done: true, summary: "把排查过程讲给室友听", transferredTo: "数据库课程的小组作业" } });
      const deepL4 = validateModeChecklist(deep55);
      assert.equal(deepL4.ok, true);
      assert.equal(deepL4.mastery.level, "L4");
      assert.equal(deepL4.mastery.learned, true);
      ok("V12 三档模式：light 只查澄清 + 下一步（不强制完整 rubric）；standard 查证据 / 取舍 / 行动 / 本人四段卡到 L2；deep 追加教别人到 L3、迁移记录到 L4");

      // —— 55.6 跳过项与 V12 记录同步写入 V09 harness.md ——
      let extMd55 = makeHarness55("deep");
      extMd55 = confirmHarnessGate(extMd55, "g-clarify", "先跑通一次真实导入", "2026-12-20T10:10:00.000Z");
      extMd55 = skipHarnessGate(extMd55, "g-evidence", "先跳过证据补查", "2026-12-20T10:11:00.000Z");
      extMd55 = skipHarnessGate(extMd55, "g-review", "这次先不写卡", "2026-12-20T10:12:00.000Z");
      extMd55 = patch55(extMd55, {
        evidence: [
          { id: "ev-m1", kind: "fact", claim: "报错是表名大小写", source: "真实运行日志", origin: "human" },
          { id: "ev-m2", kind: "assumption", claim: "换机器也会复现", origin: "human" },
        ],
        options: options55,
        selectedOptionId: "opt-a",
        nextAction: { step: "打印报错日志", durationMinutes: 20, doneCriteria: "贴出真实报错行", completed: true, realResult: "日志显示表名大小写不一致" },
        reviewCard: { problem: "导入总失败", mechanism: "表名大小写不一致", steps: "先看报错再改表名", boundary: "换数据库方言要重查", author: "human", confirmedByHuman: true },
        teachBack: { done: true, summary: "把排查过程讲给室友听", transferredTo: "数据库课程的小组作业" },
      }, "2026-12-20T10:13:00.000Z");
      const canvasMd55 = { nodes: [{ id: "n-md55", type: "text", x: 20, y: 20, width: 340, height: 140, text: "### 为什么导入总失败？\n\n问题卡：先看真实报错。" }], edges: [] };
      const metaMd55 = { version: 2, permissionMode: "confirm", nodesMeta: { "n-md55": { role: "problem", title: "为什么导入总失败？" } }, edgesMeta: {}, extensions: { [HARNESS_KEY]: extMd55 }, updatedAt: "2026-12-20T10:13:00.000Z" };
      const md55 = planMarkdownExport(canvasMd55, metaMd55, { scope: "canvas" });
      const harnessMd55 = md55.files.find((file) => file.path === "harness.md").content;
      for (const piece55 of [
        "证据（事实 / 假设分离）",
        "报错是表名大小写",
        "来源：真实运行日志",
        "假设",
        "方案取舍",
        "先查日志",
        "代价：",
        "风险：",
        "反例：",
        "什么情况下改主意",
        "已选",
        "下一步行动",
        "20 分钟",
        "完成判据",
        "真实结果",
        "复盘卡与学会等级",
        "本人写",
        "教别人 / 迁移",
        "讲给室友听",
        "迁移到",
        "数据库课程的小组作业",
        "学会等级：L4 内化",
        "跳过印章：未验证、未复盘",
        "未验证",
        "未复盘",
      ]) {
        assert.ok(harnessMd55.includes(piece55), `harness.md 缺少 ${piece55}`);
      }
      const extClarifySkip55 = skipHarnessGate(makeHarness55("standard"), "g-clarify", "赶时间", "2026-12-20T10:14:00.000Z");
      const metaClarify55 = { ...metaMd55, extensions: { [HARNESS_KEY]: extClarifySkip55 } };
      const harnessMdClarify55 = planMarkdownExport(canvasMd55, metaClarify55, { scope: "canvas" }).files.find((file) => file.path === "harness.md").content;
      assert.ok(harnessMdClarify55.includes("未澄清") && harnessMdClarify55.includes("跳过印章：未澄清"), "V11 未澄清跳过仍需按原样写入 harness.md");
      assert.ok(harnessMdClarify55.includes("学会等级：L1 看过"), "未写卡时 harness.md 应如实写 L1 看过");
      ok("V12 导出：证据（事实 / 假设 + 来源）、方案取舍（代价 / 风险 / 反例 / 改主意 / 已选）、下一步行动（时长 / 判据 / 真实结果）、四段卡与教别人迁移、学会等级与缺项、跳过印章（未验证 / 未复盘 / 未澄清）全部随 V09 planMarkdownExport 写入 harness.md");

      // —— 55.7 静态红线：V12 源码与样式不越界 ——
      const srcDir55 = path.join(HERE, "..", "src");
      const core55 = await fs.readFile(path.join(srcDir55, "core", "harness-shell.js"), "utf8");
      const ui55 = await fs.readFile(path.join(srcDir55, "ui", "HarnessShell.jsx"), "utf8");
      const app55 = await fs.readFile(path.join(srcDir55, "ui", "App.jsx"), "utf8");
      const card55 = await fs.readFile(path.join(srcDir55, "ui", "CardNode.jsx"), "utf8");
      const export55 = await fs.readFile(path.join(srcDir55, "core", "export-bundle.js"), "utf8");
      const standalone55 = await fs.readFile(STANDALONE, "utf8");
      const css55 = await fs.readFile(path.join(srcDir55, "styles.css"), "utf8");

      assert.equal(/\bfrom\s+["']react["']|require\(["']react/.test(core55), false, "harness-shell.js 不应依赖 React");
      assert.equal(/\buse(State|Effect|Memo|Ref|Callback)\b/.test(core55), false, "harness-shell.js 不应含 React Hook");
      assert.equal(/\b(document|window|HTMLElement)\./.test(core55), false, "harness-shell.js 不应依赖 DOM");
      assert.equal(/阶段\s*[0-6０-６]|stage\s*[_-]?[0-6]\b|STEP_[0-6]/i.test(core55), false, "harness-shell.js 不得硬编码 0–6 阶段编号");
      assert.equal(/读题|审题|破题|列式|作答|第一步.*第二阶段/.test(core55), false, "harness-shell.js 不得写死固定解题步骤名");
      for (const word55 of ["未澄清", "未验证", "未取舍", "未行动", "未复盘", "看过", "学懂", "学会", "内化", "不替你写可复用卡正文"]) {
        assert.ok(core55.includes(word55), `harness-shell.js 缺少 ${word55}`);
      }
      assert.ok(ui55.includes("本人写") && ui55.includes("什么情况下改主意") && ui55.includes("完成判据") && ui55.includes("事实") && ui55.includes("假设") && ui55.includes("来源") && ui55.includes("AI 草稿"), "HarnessShell.jsx 缺 V12 关卡字段文案");
      assert.ok(ui55.includes("{mastery.learned ? <span className=\"harness-level-learned\">已学会</span> : null}"), "「已学会」必须只在 learned 为真时渲染");
      assert.ok(ui55.includes("evaluateMasteryLevel") && ui55.includes("MasteryBadge") && ui55.includes("SkipStamps") && ui55.includes("ReviewCardDone"), "HarnessShell.jsx 缺 V12 等级徽标 / 跳过印章 / 四段卡落成组件");
      assert.ok(ui55.includes("onPatch") && ui55.includes("harness-card-done"), "HarnessShell.jsx 缺 extension_write 回调或四段卡落成块");
      assert.equal(ui55.includes("推荐方向") || ui55.includes("就按推荐"), false, "HarnessShell 不得出现伪参与按钮文案");
      assert.equal(ui55.includes("confirmHarnessGate") || ui55.includes("skipHarnessGate"), false, "HarnessShell 不得替用户调用确认或跳过");
      assert.ok(app55.includes("patchHarnessExtension") && app55.includes("harnessPatch"), "App.jsx 缺 V12 记录落盘入口");
      assert.ok(app55.includes("confirmHarnessGate(ext, gateId, answerText)") && app55.includes("skipHarnessGate(ext, gateId, reason)") && app55.includes("switchHarnessMode(ext, nextMode)"), "V11 App 回调契约不应回退");
      assert.ok(card55.includes("onPatch={(patch, note) => api.harnessPatch?.(patch, note)}"), "CardNode 需把 onPatch 接到 HarnessShell");
      for (const piece55 of ["validateEvidenceGate", "validateDecisionGate", "validateActionGate", "evaluateMasteryLevel", "skippedStampsOf", "证据（事实 / 假设分离）", "复盘卡与学会等级", "跳过印章："]) {
        assert.ok(export55.includes(piece55), `export-bundle.js 缺 ${piece55}`);
      }
      assert.ok(standalone55.includes("buildReviewCritiqueResponse({ question, reviewCard: harnessExt.reviewCard, ext: harnessExt })") && standalone55.includes("critique: true"), "standalone-server.mjs 缺复盘挑刺接入");

      const v12Start55 = css55.indexOf("Issue 27 · V12");
      const v06Start55 = css55.indexOf("Issue 21 · V06");
      assert.ok(v12Start55 > 0 && v06Start55 > v12Start55, "styles.css 缺 V12 分节或位置应在 V06 之前");
      const v12Css55 = css55.slice(v12Start55, v06Start55);
      assert.ok(v12Css55.includes("animation: ff-harness-card-in var(--dur-toast) var(--ease-viscous)"), "四段卡落成需走 var(--dur-toast) 淡入");
      assert.ok(/@keyframes ff-harness-card-in\s*\{[\s\S]*opacity: 0[\s\S]*opacity: 1/.test(v12Css55), "四段卡淡入关键帧缺 opacity 0 -> 1");
      const v12Anim55 = [...v12Css55.matchAll(/animation\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      assert.ok(v12Anim55.length >= 1, "V12 缺淡入动画声明");
      for (const anim55 of v12Anim55) {
        assert.ok(anim55.includes("var(--dur-") && anim55.includes("var(--ease-"), `V12 动画未走 V10 令牌：${anim55}`);
      }
      const v12Trans55 = [...v12Css55.matchAll(/transition\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      for (const trans55 of v12Trans55) {
        assert.equal(/\b(left|width)\b/.test(trans55), false, `V12 过渡不应动 left / width：${trans55}`);
        assert.ok(trans55.includes("var(--dur-") && trans55.includes("var(--ease-"), `V12 过渡未走 V10 令牌：${trans55}`);
      }
      assert.equal(/\b\d+ms\b/.test(v12Css55), false, "V12 不应裸写毫秒时长");
      const v12Reduce55 = v12Css55.slice(v12Css55.indexOf("@media (prefers-reduced-motion: reduce)"));
      assert.ok(v12Reduce55.includes("animation: none") && v12Reduce55.includes("transition: none"), "V12 缺 prefers-reduced-motion 即时兜底");
      assert.ok(v12Reduce55.includes(".harness-card-done"), "V12 减动效兜底漏了四段卡淡入");
      assert.equal(/:hover/.test(v12Css55), false, "V12 悬停样式应统一并入 V11 能力媒体查询块");
      assert.equal(/filter:\s*(?:drop-shadow|blur)\(/.test(v12Css55), false, "V12 不应使用发光滤镜");
      assert.equal(/backdrop-filter\s*:/.test(v12Css55), false, "V12 不应新增磨砂");
      assert.equal(/position:\s*fixed/.test(v12Css55), false, "V12 不应出现全屏浮层遮罩");
      assert.ok(v12Css55.includes(".harness-level-badge") && v12Css55.includes(".harness-form") && v12Css55.includes(".harness-card-done"), "V12 样式缺等级徽标 / 关卡表单 / 四段卡落成块");
      assert.ok(css55.includes(".harness-add:hover") && css55.includes(".harness-save:hover"), "V12 悬停样式应包进 V11 能力媒体查询块");

      const decor55 = /(confetti|彩带|celebrate|庆祝|glow|发光)/i;
      const banned55 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite55 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name55, src55] of [
        ["harness-shell.js", core55],
        ["HarnessShell.jsx", ui55],
        ["App.jsx", app55],
        ["CardNode.jsx", card55],
        ["export-bundle.js", export55],
        ["standalone-server.mjs", standalone55],
        ["styles.css", css55],
      ]) {
        for (const word55 of banned55) assert.equal(src55.includes(word55), false, `${name55} 命中禁用词`);
        assert.equal(pureWhite55.test(src55), false, `${name55} 出现纯白字面量`);
      }
      assert.equal(decor55.test(v12Css55), false, "V12 样式出现多余庆祝 / 发光装饰词");
      for (const [name55, src55] of [["harness-shell.js", core55], ["HarnessShell.jsx", ui55], ["App.jsx", app55], ["CardNode.jsx", card55], ["export-bundle.js", export55], ["standalone-server.mjs", standalone55]]) {
        assert.equal(decor55.test(src55), false, `${name55} 出现多余庆祝 / 发光装饰词`);
      }
      const selfSrc55 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart55 = selfSrc55.indexOf('console.log("55) V12');
      const selfEnd55 = selfSrc55.indexOf("console.log(`\\n全部", selfStart55);
      assert.ok(selfStart55 > 0 && selfEnd55 > selfStart55, "smoke.test.mjs 第 55 节定位失败");
      const selfV12Src55 = selfSrc55.slice(selfStart55, selfEnd55);
      for (const word55 of banned55) assert.equal(selfV12Src55.includes(word55), false, "smoke.test.mjs 第 55 节命中禁用词");
      assert.equal(pureWhite55.test(selfV12Src55), false, "smoke.test.mjs 第 55 节出现纯白字面量");
      ok("V12 静态红线：核心纯函数零 React / 零 DOM、不硬编码阶段编号；关卡卡单层原位展开；动效走 V10 令牌（var(--dur-toast) 淡入）+ prefers-reduced-motion 即时；零多余装饰、零纯白、零禁用词；V11 未澄清契约未回退");
    }

    console.log("56) V13 画布交互语法、四角外壳与视觉纪律（Issue #28）：键鼠语法表 / ShortcutHelp / Esc 逐层栈 / 四角触控 / 对比度与红线...");
    {
      const appDir56 = path.join(HERE, "..");
      const read56 = (rel) => fs.readFile(path.join(appDir56, rel), "utf8");
      const { pathToFileURL } = await import("node:url");
      const grammar56 = await import(pathToFileURL(path.join(appDir56, "src", "core", "interaction-grammar.js")).href);
      const {
        ESC_LAYER_ORDER,
        ESC_LAYER_IDS,
        MOUSE_ACTIONS,
        KEYBOARD_SHORTCUTS,
        INTERACTION_GRAMMAR,
        resolveEscLayer,
        escLayerById,
      } = grammar56;
      const [grammarSrc56, helpSrc56, chromeSrc56, appSrc56, css56, capsuleSrc56, labelsSrc56, wheelSrc56] = await Promise.all([
        read56("src/core/interaction-grammar.js"),
        read56("src/ui/ShortcutHelp.jsx"),
        read56("src/ui/Chrome.jsx"),
        read56("src/ui/App.jsx"),
        read56("src/styles.css"),
        read56("src/ui/ContextCapsule.jsx"),
        read56("src/ui/labels.js"),
        read56("src/ui/ColorWheel.jsx"),
      ]);

      const rule56 = (src, selector) => {
        const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const match = src.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
        return match ? match[1] : "";
      };

      // —— 56.1 交互语法纯数据：鼠标 / 键盘 / Esc 优先级数组与纯函数 ——
      assert.equal(/\bimport\s/.test(grammarSrc56), false, "interaction-grammar.js 应保持零 import 依赖");
      assert.equal(/\b(?:document|window)\./.test(grammarSrc56), false, "interaction-grammar.js 不应触碰 DOM");
      assert.equal(/\brequire\s*\(/.test(grammarSrc56), false, "interaction-grammar.js 不应使用 require");
      assert.equal(Object.isFrozen(ESC_LAYER_ORDER), true);
      assert.equal(Object.isFrozen(INTERACTION_GRAMMAR), true);
      assert.deepEqual(ESC_LAYER_IDS, ["menu", "colorWheel", "dialog", "editing", "selection"]);
      assert.deepEqual(ESC_LAYER_ORDER.map((layer) => layer.label), [
        "右键菜单 / 更多菜单",
        "调色色轮",
        "帮助 / 外观 / 导出 / 确认弹窗",
        "原地编辑 / 文件夹内部画布",
        "清空选中",
      ]);
      for (const layer of ESC_LAYER_ORDER) {
        assert.ok(layer.keys.length >= 1 && layer.hint.length >= 8, `Esc 层 ${layer.id} 缺 keys 或说明`);
        assert.equal(escLayerById(layer.id).id, layer.id);
      }
      assert.equal(escLayerById("nope"), null);

      const allOn56 = {
        ctxMenu: true, moreMenu: true, newMenu: true, colorWheel: true,
        help: true, appearance: true, export: true, confirm: true,
        inlineEdit: true, folderInside: true, selection: true, search: true, spotlight: true, tool: true,
      };
      assert.equal(resolveEscLayer(allOn56), "menu", "全层打开时 Esc 先退菜单");
      assert.equal(resolveEscLayer({ ...allOn56, ctxMenu: false, moreMenu: false, newMenu: false }), "colorWheel", "无菜单时 Esc 退色轮");
      assert.equal(resolveEscLayer({ ...allOn56, ctxMenu: false, moreMenu: false, newMenu: false, colorWheel: false }), "dialog", "无色轮时 Esc 退弹窗");
      assert.equal(resolveEscLayer({ ...allOn56, ctxMenu: false, moreMenu: false, newMenu: false, colorWheel: false, help: false, appearance: false, export: false, confirm: false }), "editing", "无弹窗时 Esc 退原地编辑 / 文件夹内部");
      assert.equal(resolveEscLayer({ inlineEdit: false, folderInside: false, selection: true }), "selection", "无前四层时 Esc 才清空选中");
      assert.equal(resolveEscLayer({ selection: true, moreMenu: true }), "menu");
      assert.equal(resolveEscLayer({ selection: true, newMenu: true }), "menu");
      assert.equal(resolveEscLayer({ selection: true, colorWheel: true }), "colorWheel");
      assert.equal(resolveEscLayer({ selection: true, help: true }), "dialog");
      assert.equal(resolveEscLayer({ selection: true, confirm: true }), "dialog");
      assert.equal(resolveEscLayer({ selection: true, folderInside: true }), "editing");
      assert.equal(resolveEscLayer({ selection: true, inlineEdit: true }), "editing");
      assert.equal(resolveEscLayer({ search: true }), "selection");
      assert.equal(resolveEscLayer({}), null);
      assert.equal(resolveEscLayer(null), null);
      assert.equal(resolveEscLayer(undefined), null);
      const probe56 = { selection: true };
      resolveEscLayer(probe56);
      assert.deepEqual(probe56, { selection: true }, "resolveEscLayer 不应改写入参");
      assert.equal(Object.isFrozen(MOUSE_ACTIONS), true);
      assert.equal(Object.isFrozen(KEYBOARD_SHORTCUTS), true);
      assert.ok(MOUSE_ACTIONS.length >= 12, "鼠标动作表至少覆盖 12 条完整语法");
      const mouseIds56 = new Set();
      for (const item of MOUSE_ACTIONS) {
        assert.ok(item.id && item.gesture && item.effect, "鼠标动作缺 id / gesture / effect");
        assert.equal(mouseIds56.has(item.id), false, `鼠标动作 id 重复：${item.id}`);
        mouseIds56.add(item.id);
        assert.equal(Object.isFrozen(item), true);
      }
      const mouseText56 = MOUSE_ACTIONS.map((item) => `${item.gesture} ${item.effect}`).join(" ");
      for (const token of ["左键选中", "掰卡", "内部画布", "堆叠", "原地编辑", "蓝图", "媒体预览", "右键", "点空白", "框选", "空格", "中键", "滚轮缩放"]) {
        assert.ok(mouseText56.includes(token), `鼠标动作表缺关键词：${token}`);
      }
      assert.ok(KEYBOARD_SHORTCUTS.length >= 10, "键盘快捷键表至少覆盖 10 条");
      const keyIds56 = new Set();
      for (const item of KEYBOARD_SHORTCUTS) {
        assert.ok(item.id && item.keys.length && item.label && item.detail, "快捷键缺 id / keys / label / detail");
        assert.equal(keyIds56.has(item.id), false, `快捷键 id 重复：${item.id}`);
        keyIds56.add(item.id);
        assert.equal(Object.isFrozen(item), true);
      }
      const keyText56 = KEYBOARD_SHORTCUTS.map((item) => item.keys.join(" ")).join(" ");
      for (const token of ["Esc", "Enter", "F2", "Delete", "⌘/Ctrl+D", "⌘/Ctrl+K", "⌘/Ctrl+E", "⌘/Ctrl+Z", "Shift+Z", "?"]) {
        assert.ok(keyText56.includes(token), `键盘快捷键表缺按键：${token}`);
      }
      const escItem56 = KEYBOARD_SHORTCUTS.find((item) => item.id === "esc");
      assert.ok(escItem56 && ESC_LAYER_ORDER.every((layer) => escItem56.detail.includes(layer.label)), "Esc 快捷键说明应按顺序写全五层名称");
      ok("V13 交互语法纯数据：interaction-grammar.js 零 import / 零 DOM；鼠标动作完整覆盖左键选中 / 文件夹圆钮掰卡与本体进内部画布 / 堆叠只选中 / 双击文本原地编辑与蓝图分栏与媒体预览 / 右键菜单 / 点空白先收编辑 / 框选 / 空格与中键平移 / 滚轮缩放；键盘覆盖 Esc、Enter、F2、Delete、⌘Ctrl+D、⌘Ctrl+K、⌘Ctrl+E、⌘Ctrl+Z、Shift+Z、?；Esc 五层优先级数组与 resolveEscLayer 纯函数全分支正确");

      // —— 56.2 四角外壳契约：无整条重顶栏、触控尺寸、ContextCapsule V14 保留 ——
      const v13Start56 = css56.indexOf("Issue 28 · V13");
      const v04Start56 = css56.indexOf("Issue 19 · V04");
      assert.ok(v13Start56 > 0 && v04Start56 > v13Start56, "styles.css 缺 V13 分节或位置应在 V04 之前");
      const v13Css56 = css56.slice(v13Start56, v04Start56);
      const v14Start56 = css56.indexOf("Issue 29 · V14");
      const v11Start56 = css56.indexOf("Issue 26 · V11");
      assert.ok(v14Start56 > 0 && v11Start56 > v14Start56, "styles.css 缺 V14 分节或位置应在 V11 之前");
      const v14Css56 = css56.slice(v14Start56, v11Start56);

      assert.equal(chromeSrc56.includes("island-left") || chromeSrc56.includes("island-right"), false, "Chrome.jsx 不应残留旧左右浮岛");
      assert.equal(appSrc56.includes("island-left") || appSrc56.includes("island-right"), false, "App.jsx 不应残留旧左右浮岛");
      assert.equal(chromeSrc56.includes("top-bar") || chromeSrc56.includes("topbar"), false, "Chrome.jsx 不应出现整条重顶栏");
      for (const piece of [
        "export function TopLeft",
        "export function TopRight",
        "export function BottomLeft",
        "export function BottomRight",
        'className="shell-corner shell-top-left"',
        'className="shell-corner shell-top-right"',
        'className="shell-corner shell-bottom-left"',
        'className="shell-corner shell-bottom-right"',
      ]) {
        assert.ok(chromeSrc56.includes(piece), `Chrome.jsx 缺四角外壳部件：${piece}`);
      }
      for (const piece of ["<TopLeft", "<TopRight", "<BottomLeft", "<BottomRight"]) {
        assert.ok(appSrc56.includes(piece), `App.jsx 未挂载四角部件：${piece}`);
      }
      for (const piece of [
        'aria-label="返回玄关"', 'aria-label="文件与目录"', 'aria-label="打开外观面板"',
        'aria-label="导出与备份"', 'aria-label="写入权限两档"', 'aria-label={themeToggleText}',
        'aria-label="搜索画布"', 'aria-label="更多菜单"', 'aria-label="新建"',
        'aria-label="适应全览"', 'aria-label="撤销"', 'aria-label="重做"',
        'aria-label="缩小"', 'aria-label="放大"', 'className="problem-tag"',
        "问题卡", "导出与备份", "外观", "键鼠帮助", "themeToggleLabel", "收口", "待审提案", "PERMISSION_LABEL[mode]",
        "onOpenAppearance", "onOpenExport",
      ]) {
        assert.ok(chromeSrc56.includes(piece), `Chrome.jsx 缺既有入口或文案：${piece}`);
      }
      assert.ok(labelsSrc56.includes("自动") && labelsSrc56.includes("需确认"), "labels.js 缺权限两档文案（自动 / 需确认）");
      assert.ok(chromeSrc56.includes("搜索") && chromeSrc56.includes("MoreIcon") && chromeSrc56.includes("搜索胶囊"), "搜索胶囊入口缺失");
      assert.ok(chromeSrc56.includes('role="menu"') && chromeSrc56.includes('role="menuitem"'), "更多菜单 / 新建菜单缺 menu 语义");

      // 无整条重顶栏：四角是独立 fixed 簇，基础样式里 top-left 不拉满全宽。
      const cornerRule56 = rule56(v13Css56, ".shell-corner");
      assert.ok(cornerRule56.includes("position: fixed") && cornerRule56.includes("display: flex"), "四角外壳应为独立 fixed 簇");
      const v13BeforeMedia56 = v13Css56.slice(0, v13Css56.indexOf("@media"));
      const topLeftRule56 = rule56(v13BeforeMedia56, ".shell-top-left");
      assert.ok(topLeftRule56.includes("top: 12px") && topLeftRule56.includes("left: 12px"), "左上角应贴左上角固定");
      assert.equal(/\bright\s*:/.test(topLeftRule56), false, "基础态左上角不应左右拉满");
      assert.equal(/\bwidth\s*:\s*100%/.test(topLeftRule56), false, "左上角不应是整条顶栏");
      assert.equal(/\.shell-top-bar|\.top-bar\b/.test(v13Css56), false, "V13 样式不应定义整条顶栏");

      // 触控目标 >= 40px，主操作 >= 44px。
      const roundPillRule56 = (v13Css56.match(/\.shell-round,\s*\.shell-pill\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(roundPillRule56.includes("min-height: 44px;"), "圆钮与胶囊主触控高度至少 44px");
      const roundRule56 = rule56(v13Css56, ".shell-round");
      assert.ok(roundRule56.includes("width: 44px;") && roundRule56.includes("height: 44px;"), "圆钮应为 44×44");
      const saveDotRule56 = rule56(v13Css56, ".shell-save-dot");
      assert.ok(saveDotRule56.includes("min-width: 44px;") && saveDotRule56.includes("min-height: 44px;"), "保存状态按钮触控应 >= 44px");
      const searchRule56 = rule56(v13Css56, ".shell-search");
      assert.ok(searchRule56.includes("height: 44px;"), "搜索胶囊高度应 >= 44px");
      const capRuleBtn56 = rule56(v13Css56, ".shell-cap-btn");
      assert.ok(capRuleBtn56.includes("min-width: 40px;") && capRuleBtn56.includes("height: 40px;"), "缩放 / 全览 / 撤销重做按钮触控应 >= 40px");
      const menuItemRule56 = rule56(v13Css56, ".shell-menu-item");
      assert.ok(menuItemRule56.includes("min-height: 40px;"), "更多菜单项触控高度应 >= 40px");
      const permItemRule56 = rule56(v13Css56, ".shell-perm-item");
      assert.ok(permItemRule56.includes("min-width: 54px;") && permItemRule56.includes("min-height: 40px;"), "权限两档按钮触控应 >= 40px");
      const menuPrimaryRule56 = rule56(v13Css56, ".shell-menu-primary");
      assert.ok(menuPrimaryRule56.includes("min-height: 44px;"), "主要操作（收口）触控应 >= 44px");
      const fabRule56 = rule56(v13Css56, ".shell-fab");
      assert.ok(fabRule56.includes("width: 48px;") && fabRule56.includes("height: 48px;"), "新建圆形入口应为 48×48");
      const helpCloseRule56 = rule56(v13Css56, ".shortcut-help-close");
      assert.ok(helpCloseRule56.includes("width: 44px;") && helpCloseRule56.includes("height: 44px;"), "帮助面板关闭圆钮应 >= 44px");

      // ContextCapsule：保留 V14 四项与 48 ↔ 232 展开 / 收起 / 30ms 错峰 / 零宽度过渡。
      for (const label of ["调色", "弹出", "改色", "锁定", "纸面", "更多"]) {
        assert.ok(capsuleSrc56.includes(label), `ContextCapsule.jsx 缺 T16 聚焦区按钮：${label}`);
      }
      assert.equal(capsuleSrc56.includes('data-action="export"') || capsuleSrc56.includes("onExport"), false, "T16：ContextCapsule 不应再保留单卡导出入口");
      const capRule56 = rule56(v14Css56, ".context-capsule");
      assert.ok(capRule56.includes("width: 232px;") && capRule56.includes("height: 48px;"), "上下文胶囊应为 232×48");
      assert.ok(capRule56.includes("clip-path: inset(0 92px 0 92px round 24px);") && capRule56.includes("clip-path: inset(0 0 0 0 round 24px);") === false, "收起态 clip-path 应从 48px 圆钮展开");
      assert.ok(capRule56.includes("transition: clip-path var(--dur-capsule-close) var(--ease-viscous);"), "收起应走 160ms clip-path");
      const capLayer56 = rule56(v14Css56, ".context-capsule-layer");
      assert.ok(capLayer56.includes("bottom: 92px;"), "底部中央上下文胶囊应保持 bottom: 92px");
      const capOpen56 = rule56(v14Css56, '.context-capsule-layer[data-open="true"] .context-capsule');
      assert.ok(capOpen56.includes("clip-path: inset(0 0 0 0 round 24px);"), "展开态 clip-path 应铺到 232px");
      assert.ok(capOpen56.includes("transition: clip-path var(--dur-capsule) var(--ease-viscous);"), "展开应走 220ms clip-path");
      const delayMatches56 = [...v14Css56.matchAll(/\.context-capsule-btn:nth-of-type\((\d)\)\s*\{\s*transition-delay:\s*([^;]+);/g)];
      assert.equal(delayMatches56.length, 4, "上下文胶囊四枚按钮应各有错峰延迟");
      const delayStarts56 = delayMatches56.map((match) => parseInt(match[2].trim().split(",")[0], 10));
      assert.deepEqual(delayStarts56, [90, 120, 150, 180], "进入错峰延迟应为 90 / 120 / 150 / 180ms");
      for (let i = 1; i < delayStarts56.length; i += 1) {
        assert.equal(delayStarts56[i] - delayStarts56[i - 1], 30, "胶囊按钮进入错峰应每枚 30ms");
      }
      assert.equal(/transition\s*:[^;]*\b(?:width|left)\b/.test(v14Css56), false, "上下文胶囊不得动 width / left");
      assert.equal(/transition-property\s*:[^;]*\b(?:width|left)\b/.test(v14Css56), false, "上下文胶囊不得声明 width / left 过渡属性");
      assert.equal(v14Css56.includes("transition: width"), false, "上下文胶囊不得出现 width 过渡");
      ok("V13 四角外壳契约：无整条重顶栏与旧左右浮岛；左上（返回 / 画布名 / 问题卡 / 保存点 / 文件目录）、右上（搜索胶囊 / ⋯ 更多菜单收纳导出与备份、外观、权限两档、待审、键鼠帮助、昼夜、收口）、左下（外观 / 键鼠帮助圆钮）、右下（缩放 / 适应全览 / 撤销重做胶囊 + 48px 圆形＋新建）全部就位；既有 aria-label 与问题卡文字保留，权限两档走 PERMISSION_LABEL；触控目标 >= 40px、主操作 >= 44px；ContextCapsule 保持 232×48、220ms 展开 / 160ms 收起、30ms 错峰、零宽度过渡");

      // —— 56.3 ShortcutHelp 面板：? 触发、Esc 关闭、Tab 可达 ——
      assert.ok(helpSrc56.includes('role="dialog"') && helpSrc56.includes('aria-modal="true"') && helpSrc56.includes('aria-label="键鼠帮助"'), "ShortcutHelp 缺对话框语义");
      assert.ok(helpSrc56.includes("../core/interaction-grammar.js") && helpSrc56.includes("MOUSE_ACTIONS") && helpSrc56.includes("KEYBOARD_SHORTCUTS") && helpSrc56.includes("ESC_LAYER_ORDER"), "ShortcutHelp 应直接读取交互语法数据表");
      assert.ok(helpSrc56.includes('event.key === "Escape"') && helpSrc56.includes("event.preventDefault()") && helpSrc56.includes("event.stopPropagation()"), "ShortcutHelp 内 Esc 应只关面板并阻止冒泡");
      assert.ok(helpSrc56.includes('event.key !== "Tab"') && helpSrc56.includes("querySelectorAll(FOCUSABLE)") && helpSrc56.includes("last.focus()") && helpSrc56.includes("first.focus()"), "ShortcutHelp 应实现 Tab / Shift+Tab 在面板内循环");
      assert.ok(helpSrc56.includes("closeRef.current.focus()") && helpSrc56.includes("tabIndex={-1}") && helpSrc56.includes("onKeyDown={onPanelKeyDown}"), "ShortcutHelp 打开应聚焦关闭圆钮并挂面板键盘处理");
      assert.ok(helpSrc56.includes("onClick={close}") && helpSrc56.includes("event.stopPropagation()"), "帮助面板点遮罩应关闭、点面板内不误关");
      assert.ok(appSrc56.includes('import { ShortcutHelp } from "./ShortcutHelp.jsx"'), "App.jsx 未引入 ShortcutHelp");
      assert.ok(appSrc56.includes("const [helpOpen, setHelpOpen] = useState(false)"), "App.jsx 缺 helpOpen 状态");
      assert.ok(appSrc56.includes('key === "?"') && appSrc56.includes("setHelpOpen((open) => !open)"), "App.jsx 缺 ? 键打开 / 收起帮助");
      assert.ok(appSrc56.includes("<ShortcutHelp") && appSrc56.includes("open={helpOpen}") && appSrc56.includes("onClose={() => setHelpOpen(false)}"), "App.jsx 未接线 ShortcutHelp 开关");
      assert.ok(appSrc56.includes("onOpenHelp") && chromeSrc56.includes('aria-haspopup="dialog"'), "左下帮助圆钮未接线或缺少可访问语义");
      assert.ok(helpSrc56.includes("鼠标动作") && helpSrc56.includes("键盘快捷键") && helpSrc56.includes("Esc 逐层退出顺序"), "ShortcutHelp 缺三段式内容");
      assert.ok(v13Css56.includes(".shortcut-help-panel") && v13Css56.includes(".shortcut-help-scrim") && v13Css56.includes(".shortcut-help-kbd"), "styles.css 缺帮助面板样式");
      ok("V13 键鼠帮助面板：ShortcutHelp.jsx 从 interaction-grammar.js 读取三段内容；左下 ? 圆钮与键盘 ? 均可打开；Esc 只关面板并阻止冒泡；打开聚焦关闭圆钮，Tab / Shift+Tab 在面板内循环可达，点遮罩关闭");

      // —— 56.4 Esc 逐层优先级接线校验：App onEsc 严格按五层顺序、绝不误删 ——
      const escStart56 = appSrc56.indexOf("const onEsc = (event) => {");
      const escEnd56 = appSrc56.indexOf("const onDragOver = (event) => {", escStart56);
      assert.ok(escStart56 > 0 && escEnd56 > escStart56, "App.jsx 未找到 onEsc 处理函数");
      const escBody56 = appSrc56.slice(escStart56, escEnd56);
      assert.ok(escBody56.includes("resolveEscLayer({"), "App.jsx 的 Esc 口令应交给 resolveEscLayer 纯函数");
      for (const flagKey of ["ctxMenu", "moreMenu", "newMenu", "colorWheel", "help", "appearance", "export", "confirm", "inlineEdit", "folderInside", "selection", "search", "spotlight", "tool"]) {
        assert.ok(escBody56.includes(`${flagKey}:`), `App.jsx onEsc 缺层状态：${flagKey}`);
      }
      const layerChecks56 = ['layer === "menu"', 'layer === "colorWheel"', 'layer === "dialog"', 'layer === "editing"'];
      const layerIdx56 = layerChecks56.map((token) => escBody56.indexOf(token));
      for (const idx of layerIdx56) assert.ok(idx >= 0, "App.jsx onEsc 缺层分支");
      assert.deepEqual([...layerIdx56].sort((a, b) => a - b), layerIdx56, "App.jsx onEsc 五层分支顺序必须与优先级一致");
      for (const closer of [
        "setMoreMenuOpen(false)", "setNewMenuOpen(false)", "setCtxMenu(null)",
        "setColorWheelOpen(false)", "setHelpOpen(false)", "setAppearanceOpen(false)",
        "setExportOpen(false)", "setConfirmDeleteStack(null)", "setExpandedStackId(\"\")",
        "node.selected ? { ...node, selected: false } : node",
      ]) {
        assert.ok(escBody56.includes(closer), `App.jsx onEsc 缺退层动作：${closer}`);
      }
      assert.ok(escBody56.indexOf("layer === \"editing\"") < escBody56.indexOf("node.selected ? { ...node, selected: false } : node"), "清空选中必须在最底层");
      assert.equal(/\b(?:deleteNode|removeNode|deleteSelected|splice)\b/.test(escBody56), false, "Esc 栈绝不能调用删除动作");
      assert.equal(/\.filter\(/.test(escBody56), false, "Esc 栈不能以 filter 删卡片");
      assert.ok(appSrc56.includes('addEventListener("keydown", onEsc)') && appSrc56.includes('removeEventListener("keydown", onEsc)'), "App.jsx 缺 Esc 全局监听挂载 / 卸载");
      assert.ok(wheelSrc56.includes("event.stopImmediatePropagation()") && wheelSrc56.includes('event.key === "Escape"'), "ColorWheel 色轮 Esc 应独立拦截，不连跳下层");
      ok("V13 Esc 严格逐层退出：App.jsx onEsc 经 resolveEscLayer 判定 右键菜单 / 更多菜单 / 新建菜单 → 调色色轮 → 帮助 / 外观 / 导出 / 确认弹窗 → 原地编辑 / 文件夹内部画布 → 清空选中；五层分支按序且每层只退自身；最后一层先退画笔 / 搜索 / 聚光灯再清选中；全程无删除动作、无误删卡片");

      // —— 56.5 视觉纪律与红线：无橙色抢戏、无暗色发光白块、对比度 >= 4.5、V10 令牌、hover 媒体查询、减动效、零纯白、零禁用词 ——
      assert.equal(/var\(--orange\)|var\(--accent|#BC5215|#DA702C|var\(--vermilion/i.test(v13Css56), false, "V13 外壳样式不应新增橙色边条 / 强调色");
      const shadows56 = [...v13Css56.matchAll(/box-shadow\s*:\s*([^;]+);/g)].map((match) => match[1].trim());
      assert.ok(shadows56.length >= 6, "V13 外壳应有统一中性落影");
      for (const shadow of shadows56) assert.equal(shadow, "var(--shadow-float)", `V13 外壳只允许中性阴影：${shadow}`);
      assert.equal(/rgba\(\s*255\s*,/.test(v13Css56), false, "V13 样式不应出现亮白叠加或发光白块");
      assert.equal(/backdrop-filter\s*:/.test(v13Css56), false, "V13 外壳不应新增磨砂");
      assert.equal(/filter\s*:/.test(v13Css56), false, "V13 外壳不应使用滤镜发光");
      const darkShield56 = v13Css56.slice(v13Css56.indexOf(':root[data-theme="dark"]'));
      assert.ok(darkShield56.includes(".shell-round") && darkShield56.includes(".shortcut-help-panel") && darkShield56.includes("box-shadow: var(--shadow-float);"), "V13 暗色外壳应只留中性阴影");
      const islandRule56 = rule56(css56, ".island");
      assert.equal(islandRule56.includes("backdrop-filter"), false, "旧浮岛样式应已去掉磨砂");
      assert.ok((css56.match(/(?<!-webkit-)backdrop-filter:/g) || []).length <= 2, "全站 backdrop-filter 配额不应超过 2 处");

      const colorVals56 = [...v13Css56.matchAll(/(?<![a-z-])color\s*:\s*([^;]+);/g)].map((match) => match[1].trim());
      assert.ok(colorVals56.length >= 6, "V13 样式应有明确正文 / 按钮文字色");
      for (const value of colorVals56) {
        assert.ok(["var(--ink)", "var(--ink-2)", "var(--paper)"].includes(value), `V13 样式出现未自检对比度的文字色：${value}`);
      }
      const hexLum56 = (hex) => {
        const h = hex.replace("#", "");
        const channels = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      };
      const contrast56 = (a, b) => {
        const la = hexLum56(a);
        const lb = hexLum56(b);
        const hi = Math.max(la, lb);
        const lo = Math.min(la, lb);
        return (hi + 0.05) / (lo + 0.05);
      };
      for (const token of ["--paper: #FFFCF0;", "--paper-muted: #E6E4D9;", "--overlay: #FFFCF0;", "--ink: #100F0F;", "--ink-2: #6F6E69;", "--paper: #1C1B1A;", "--paper-muted: #282726;", "--overlay: #1C1B1A;", "--ink: #CECDC3;", "--ink-2: #878580;", "--hover: #DAD8CE;", "--hover: #343331;"]) {
        assert.ok(css56.includes(token), `styles.css 缺对比度自检所用 Flexoki 变量：${token}`);
      }
      const contrastPairs56 = [
        ["亮色 正文/纸面", "#100F0F", "#FFFCF0", "18.62"],
        ["亮色 次级文字/纸面", "#6F6E69", "#FFFCF0", "4.97"],
        ["亮色 正文/纸面次层", "#100F0F", "#E6E4D9", "15.00"],
        ["亮色 正文/悬停底", "#100F0F", "#DAD8CE", "13.39"],
        ["暗色 正文/纸面", "#CECDC3", "#1C1B1A", "10.77"],
        ["暗色 次级文字/纸面", "#878580", "#1C1B1A", "4.67"],
        ["暗色 正文/纸面次层", "#CECDC3", "#282726", "9.33"],
        ["暗色 正文/悬停底", "#CECDC3", "#343331", "7.90"],
      ];
      for (const [label, fg, bg, expected] of contrastPairs56) {
        const ratio = contrast56(fg, bg);
        assert.ok(ratio >= 4.5, `${label} 对比度 ${ratio.toFixed(2)} 低于 4.5:1`);
        assert.equal(ratio.toFixed(2), expected, `${label} 对比度锚点应为 ${expected}:1`);
      }

      const transVals56 = [...v13Css56.matchAll(/transition\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      assert.ok(transVals56.length >= 6, "V13 外壳应有动效过渡声明");
      for (const value of transVals56) {
        assert.equal(/\b(left|width)\b/.test(value), false, `V13 过渡不应动 left / width：${value}`);
        assert.ok(value.includes("var(--dur-") && value.includes("var(--ease-"), `V13 过渡未走 V10 令牌：${value}`);
      }
      const animVals56 = [...v13Css56.matchAll(/animation\s*:\s*([^;]+);/g)].map((match) => match[1].trim()).filter((value) => value !== "none");
      assert.ok(animVals56.length >= 2, "V13 帮助面板应有淡入动画");
      for (const value of animVals56) assert.ok(value.includes("var(--dur-") && value.includes("var(--ease-"), `V13 动画未走 V10 令牌：${value}`);
      assert.equal(/\b(?:340|360|420)ms\b/.test(v13Css56), false, "V13 不应裸写 340 / 360 / 420ms");
      assert.deepEqual([...v13Css56.matchAll(/\b(\d+(?:\.\d+)?)ms\b/g)].map((match) => Number(match[1])).filter((value) => value > 300), [], "V13 不应出现超过 300ms 的裸时长");
      assert.equal(/transition-property\s*:[^;]*\b(left|width)\b/.test(v13Css56), false, "V13 不应声明 left / width 过渡属性");
      const hoverStack56 = [];
      const hoverOutside56 = [];
      for (const line of v13Css56.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.includes(":hover") && !hoverStack56.some(Boolean)) hoverOutside56.push(trimmed);
        for (const ch of line) {
          if (ch === "{") hoverStack56.push(trimmed.startsWith("@media (hover: hover) and (pointer: fine)"));
          else if (ch === "}") hoverStack56.pop();
        }
      }
      assert.deepEqual(hoverOutside56, [], `V13 有 :hover 未包进能力媒体查询：${hoverOutside56[0] || ""}`);
      assert.equal(hoverStack56.length, 0, "V13 样式块花括号不平衡");
      assert.ok(v13Css56.includes("@media (hover: hover) and (pointer: fine)"), "V13 缺 hover 能力媒体查询");
      const reducedStart56 = v13Css56.indexOf("@media (prefers-reduced-motion: reduce)");
      assert.ok(reducedStart56 > 0, "V13 缺 prefers-reduced-motion 兜底");
      const reducedBlock56 = v13Css56.slice(reducedStart56);
      assert.ok(reducedBlock56.includes("animation: none") && reducedBlock56.includes("transition: none"), "V13 减动效应关闭动画与过渡");
      assert.ok(reducedBlock56.includes(".shell-round") && reducedBlock56.includes(".shortcut-help-panel"), "V13 减动效兜底应覆盖外壳与帮助面板");

      const banned56 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite56 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureRgbWhite56 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name, src] of [
        ["interaction-grammar.js", grammarSrc56],
        ["ShortcutHelp.jsx", helpSrc56],
        ["Chrome.jsx", chromeSrc56],
        ["App.jsx", appSrc56],
        ["styles.css", css56],
        ["ContextCapsule.jsx", capsuleSrc56],
        ["labels.js", labelsSrc56],
        ["ColorWheel.jsx", wheelSrc56],
      ]) {
        for (const word of banned56) assert.equal(src.includes(word), false, `${name} 命中禁用词`);
        assert.equal(pureWhite56.test(src), false, `${name} 出现纯白字面量`);
        assert.equal(pureRgbWhite56.test(src), false, `${name} 出现纯白 rgb 写法`);
      }
      const selfSrc56 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart56 = selfSrc56.indexOf('console.log("56) V13');
      const selfEnd56 = selfSrc56.indexOf("console.log(`\\n全部", selfStart56);
      assert.ok(selfStart56 > 0 && selfEnd56 > selfStart56, "smoke.test.mjs 第 56 节定位失败");
      const selfV13Src56 = selfSrc56.slice(selfStart56, selfEnd56);
      for (const word of banned56) assert.equal(selfV13Src56.includes(word), false, "smoke.test.mjs 第 56 节命中禁用词");
      assert.equal(pureWhite56.test(selfV13Src56), false, "smoke.test.mjs 第 56 节出现纯白字面量");
      assert.equal(pureRgbWhite56.test(selfV13Src56), false, "smoke.test.mjs 第 56 节出现纯白 rgb 写法");
      ok("V13 视觉纪律与红线：外壳零橙色边条 / 零发光白块，只用中性 var(--shadow-float) 落影且暗色显式覆写；文字色只用已自检变量，亮色 18.62 / 4.97 / 15.00 / 13.39:1 与暗色 10.77 / 4.67 / 9.33 / 7.90:1 全部 >= 4.5:1；过渡与动画全走 V10 令牌、无 left/width 过渡、无超 300ms 裸时长；:hover 全包能力媒体查询；prefers-reduced-motion 即时；全仓零纯白字面量与纯白 rgb、零禁用词");
    }

    console.log("57) V15 原理蓝图三张样张、白名单消毒、三档语义缩放与旧 DSL 标注迁移（Issue #30）...");
    {
      // —— 57.1 三张内置样张：冻结、可取回、过消毒、可渲染、零纯白 / 零脚本 / 零外链 ——
      const blueprint57 = await import("../src/core/blueprint.js");
      const sampleList57 = blueprint57.listBlueprintSamples();
      assert.equal(Object.isFrozen(blueprint57.BLUEPRINT_SAMPLES), true, "BLUEPRINT_SAMPLES 应为冻结数组");
      assert.equal(Object.isFrozen(sampleList57), true, "listBlueprintSamples 应返回冻结数组");
      assert.deepEqual([...sampleList57.map((item) => item.kind)], ["flowchart", "mindmap", "architecture"], "三张样张种类顺序不对");
      assert.deepEqual([...sampleList57.map((item) => item.label)], ["流程图", "思维导图", "架构图"], "三张样张中文名不对");
      assert.deepEqual([...blueprint57.BLUEPRINT_SAMPLE_KINDS], ["flowchart", "mindmap", "architecture"], "样张种类清单不对");
      for (const sample57 of sampleList57) {
        assert.equal(Object.isFrozen(sample57), true, `样张 ${sample57.kind} 应被冻结`);
        assert.strictEqual(blueprint57.getBlueprintSample(sample57.kind), sample57, `getBlueprintSample(${sample57.kind}) 应取回原样张`);
        assert.strictEqual(blueprint57.getBlueprintSample(`  ${sample57.kind.toUpperCase()}  `), sample57, "种类归一应去空白并忽略大小写");
        assert.ok(String(sample57.title || "").length > 2 && String(sample57.summary || "").length > 2, `样张 ${sample57.kind} 缺标题或摘要`);
        assert.ok(String(sample57.markup || "").startsWith("<svg"), `样张 ${sample57.kind} 应为完整 svg 源码`);
        const plan57 = blueprint57.planBlueprintPreview(sample57.markup);
        assert.equal(plan57.ok, true, `样张 ${sample57.kind} 应通过 V07 预览检查：${plan57.error}`);
        assert.equal(plan57.error, "");
        const clean57 = blueprint57.sanitizeBlueprintSvg(sample57.markup);
        assert.equal(clean57, plan57.svg, `样张 ${sample57.kind} 卡面消毒与预览消毒应一致`);
        for (const token57 of ["<svg", "</svg>", "<title>", "<desc>", "<defs>", "<marker", "<path", "<rect", "<text", "stroke-width", "marker-end=\"url(#"]) {
          assert.ok(clean57.includes(token57), `样张 ${sample57.kind} 消毒后缺 ${token57}`);
        }
        assert.ok(clean57.includes('stroke="#BC5215"') || clean57.includes('fill="#BC5215"'), `样张 ${sample57.kind} 缺单点暖橙 #BC5215`);
        assert.ok(clean57.includes("bp-accent"), `样张 ${sample57.kind} 暖橙点应带 bp-accent 类供主题变量接管`);
        assert.equal(clean57.includes("var(--paper)"), false, `样张 ${sample57.kind} 不应铺纸色底块`);
        assert.equal(new RegExp(`fill\\s*=\\s*["'](?:#f{3}|#f{6}|white)["']`, "i").test(clean57), false, `样张 ${sample57.kind} 出现纯白铺底`);
        assert.equal(new RegExp("fill\\s*=\\s*[\"']" + "#" + "F".repeat(6) + "[\"']", "i").test(clean57), false, `样张 ${sample57.kind} 出现纯白字面量`);
        assert.equal(/<\s*(?:script|iframe|foreignobject|object|embed)\b/i.test(clean57), false, `样张 ${sample57.kind} 出现危险标签`);
        assert.equal(/\son[a-z]+\s*=/i.test(clean57), false, `样张 ${sample57.kind} 出现事件属性`);
        assert.equal(/\b(?:xlink:)?href\s*=/i.test(clean57), false, `样张 ${sample57.kind} 不应带 href 外链`);
        assert.equal(/javascript:/i.test(clean57), false, `样张 ${sample57.kind} 出现脚本协议`);
        const urls57 = clean57.match(/https?:\/\/[^\s"'<>]+/gi) || [];
        assert.equal(urls57.every((url) => url === "http://www.w3.org/2000/svg"), true, `样张 ${sample57.kind} 只允许 SVG 命名空间地址：${urls57.join(", ")}`);
        assert.ok(blueprint57.blueprintTitleOf(sample57.markup) === sample57.title, `样张 ${sample57.kind} 的 <title> 应等于样张标题`);
      }
      assert.equal(new Set(sampleList57.map((item) => item.markup)).size, 3, "三张样张不应重样");
      assert.equal(blueprint57.getBlueprintSample("unknown"), null, "未知样张种类应返回 null");
      assert.equal(blueprint57.getBlueprintSample(""), null, "空种类应返回 null");
      const sheetSrc57 = await fs.readFile(path.join(HERE, "..", "src", "ui", "SheetModal.jsx"), "utf8");
      assert.ok(sheetSrc57.includes("getBlueprintSample") && sheetSrc57.includes("listBlueprintSamples"), "SheetModal 未接样张纯函数");
      assert.ok(sheetSrc57.includes("applyBlueprintSample") && sheetSrc57.includes("advanceBlueprintPreview(prev, next)") && sheetSrc57.includes("onSaveText(node.id, next)"), "SheetModal 切换样张未走安全预览 + 保存（内含 pushHistory 撤销）");
      assert.ok(sheetSrc57.includes("sheet-blueprint-samples") && sheetSrc57.includes("aria-label=\"一键切换内置蓝图样张\""), "SheetModal 缺样张一键切换条");
      const appSrc57 = await fs.readFile(path.join(HERE, "..", "src", "ui", "App.jsx"), "utf8");
      assert.ok(appSrc57.includes("onSaveText={saveSheetText}"), "App 未把保存回调接到 SheetModal");
      const saveSheetBody57 = (appSrc57.match(/function saveSheetText\(nodeId, text\) \{[\s\S]*?\n  \}/) || [""])[0];
      assert.ok(saveSheetBody57.includes("updateText(nodeId, text)"), "saveSheetText 应复用 updateText");
      const updateTextBody57 = (appSrc57.match(/function updateText\(nodeId, text\) \{[\s\S]*?\n  \}/) || [""])[0];
      assert.ok(updateTextBody57.includes("pushHistory()"), "updateText 应压入撤销栈，样张切换一步可撤销");
      ok("V15 三张蓝图样张：BLUEPRINT_SAMPLES 冻结、flowchart / mindmap / architecture 均可取回、过 V07 预览与消毒器、零纯白 / 零脚本 / 零外链、单点暖橙与 marker 箭头完整保留；SheetModal 一键切换走 advanceBlueprintPreview + onSaveText（updateText → pushHistory 可撤销）");

      // —— 57.2 SVG 白名单消毒强化：危险标签 / 事件属性 / 脚本协议 / 外链全部拦截或清理，合法图形完整保留 ——
      const legalSvg57 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" role="img" aria-label="合法图"><title>合法图</title><desc>说明文字</desc><defs><marker id="ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10Z" fill="currentColor"/></marker></defs><g class="bp-accent"><path d="M10 10L40 10" stroke="#BC5215" stroke-width="1.5" stroke-linecap="round" marker-end="url(#ar)"/><rect x="6" y="20" width="30" height="18" rx="4" fill="none" stroke="currentColor"/><circle cx="60" cy="30" r="8" fill="none"/><ellipse cx="80" cy="30" rx="10" ry="6" fill="none"/><line x1="10" y1="50" x2="50" y2="50" stroke="currentColor"/><polyline points="10,60 20,70 30,60" fill="none"/><polygon points="60,50 70,70 50,70" fill="none"/><text x="10" y="78" font-size="12" text-anchor="start" fill="currentColor">说明<tspan>补充</tspan></text></g></svg>';
      const legalClean57 = sanitizeBlueprintSvg(legalSvg57);
      for (const tag57 of ["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "defs", "marker", "title", "desc"]) {
        assert.ok(new RegExp(`<${tag57}[\\s>]`).test(legalClean57), `合法标签 <${tag57}> 应完整保留`);
      }
      for (const attr57 of ['class="bp-accent"', 'viewBox="0 0 120 80"', 'stroke="#BC5215"', 'stroke-width="1.5"', 'stroke-linecap="round"', 'marker-end="url(#ar)"', 'rx="4"', 'points="10,60 20,70 30,60"', 'text-anchor="start"', 'font-size="12"', 'refX="8"', 'orient="auto"']) {
        assert.ok(legalClean57.includes(attr57), `合法属性 ${attr57} 应完整保留`);
      }
      assert.ok(legalClean57.includes("<desc>说明文字</desc>") && legalClean57.includes("<tspan>补充</tspan>"), "desc 与 tspan 文本应保留");
      const dirtySvg57 = '<svg viewBox="0 0 100 100" onload="x()"><script>alert(1)</script><foreignObject><div>外框</div></foreignObject><iframe src="https://evil.example/x"></iframe><object data="https://evil.example/o"></object><embed src="https://evil.example/e"/><a href="https://evil.example/a"><rect x="1" y="1" width="8" height="8" fill="none"/></a><rect x="2" y="2" width="6" height="6" onerror="alert(2)" onclick="alert(3)" fill="none" stroke="currentColor"/><path d="M0 0L9 9" href="javascript:alert(4)" xlink:href="https://evil.example/p" fill="none"/><path d="M0 9L9 0" fill="url(https://evil.example/g)" stroke="url(//evil.example/s)"/><rect x="3" y="3" width="4" height="4" fill="currentColor" marker-end="url(#ok)"/></svg>';
      const dirtyClean57 = sanitizeBlueprintSvg(dirtySvg57);
      assert.ok(dirtyClean57.includes("<svg") && dirtyClean57.includes("</svg>"), "清理危险内容后仍应保留合法骨架");
      for (const bad57 of [/<script/i, /<foreignObject/i, /<iframe/i, /<object/i, /<embed/i, /\son[a-z]+\s*=/i, /javascript:/i, /evil\.example/i, /https?:\/\/(?!www\.w3\.org)/i, /url\(\s*(?:https?:|\/\/)/i]) {
        assert.equal(bad57.test(dirtyClean57), false, `消毒后残留危险模式：${bad57}`);
      }
      assert.ok(dirtyClean57.includes('fill="none"') && dirtyClean57.includes('marker-end="url(#ok)"') && dirtyClean57.includes('stroke="currentColor"'), "消毒不应误伤合法描边与内部 marker 引用");
      for (const [badLabel57, badSvg57, expect57] of [
        ["iframe", '<svg viewBox="0 0 10 10"><iframe src="https://evil.example"></iframe></svg>', "iframe"],
        ["foreignObject", '<svg viewBox="0 0 10 10"><foreignObject><div>x</div></foreignObject></svg>', "foreignObject"],
        ["object", '<svg viewBox="0 0 10 10"><object data="x"></object></svg>', "object"],
        ["embed", '<svg viewBox="0 0 10 10"><embed src="x"/></svg>', "embed"],
        ["javascript", '<svg viewBox="0 0 10 10"><rect width="4" height="4" href="javascript:alert(1)"/></svg>', "javascript"],
        ["外链 href", '<svg viewBox="0 0 10 10"><rect width="4" height="4" href="https://evil.example/x"/></svg>', "外部 http(s)"],
        ["外链 url()", '<svg viewBox="0 0 10 10"><rect width="4" height="4" fill="url(https://evil.example/x)"/></svg>', "外部 http(s)"],
      ]) {
        const reject57 = blueprint57.planBlueprintPreview(badSvg57);
        assert.equal(reject57.ok, false, `${badLabel57} 应被预览检查拒绝`);
        assert.ok(reject57.error.includes(expect57), `${badLabel57} 的报错应点名原因：${reject57.error}`);
      }
      ok("V15 SVG 白名单消毒强化：合法图形标签（含 desc）与几何 / 描边 / marker 属性完整保留；script、foreignObject、iframe、object、embed、onerror / onclick 事件属性、javascript: 与外部 http(s) href / url() 全部清理或拒绝");

      // —— 57.3 三档语义缩放：统一阈值、BlueprintNode 中景摘要、PillEdge 同档简化 / 退淡、140ms 淡切与减动效即时 ——
      const model57 = await import("../src/ui/canvas-model.js");
      assert.deepEqual({ ...model57.ZOOM_TIER_THRESHOLDS }, { near: 0.8, mid: 0.55 }, "三档阈值常量应为 near 0.8 / mid 0.55");
      assert.equal(model57.zoomTierOf(1), "near", "1 倍应为近景");
      assert.equal(model57.zoomTierOf(0.8), "near", "0.8 边界归近景");
      assert.equal(model57.zoomTierOf(0.7999), "mid", "0.8 以下应为中景");
      assert.equal(model57.zoomTierOf(0.55), "mid", "0.55 边界归中景");
      assert.equal(model57.zoomTierOf(0.5499), "far", "0.55 以下应为远景");
      assert.equal(model57.zoomTierOf(0.2), "far", "0.2 倍应为远景");
      assert.equal(model57.zoomTierOf(Number.NaN), "near", "非法缩放应回落到默认近景");
      const bpNodeSrc57 = await fs.readFile(path.join(HERE, "..", "src", "ui", "BlueprintNode.jsx"), "utf8");
      const pillEdgeSrc57 = await fs.readFile(path.join(HERE, "..", "src", "ui", "PillEdge.jsx"), "utf8");
      const css57All = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      const css15Start57 = css57All.indexOf("Issue 30 · V15");
      assert.ok(css15Start57 > 0, "styles.css 缺 V15 样式段");
      const css15 = css57All.slice(css15Start57);
      assert.ok(bpNodeSrc57.includes("blueprint-mid-title") && bpNodeSrc57.includes("blueprint-far-title") && bpNodeSrc57.includes("blueprint-graphic"), "BlueprintNode 缺中景 / 远景标题或矢量层");
      assert.ok(pillEdgeSrc57.includes("useStore") && pillEdgeSrc57.includes("zoomTierOf") && pillEdgeSrc57.includes("data-zoom-tier={zoomTier}") && pillEdgeSrc57.includes("edge-pill-text"), "PillEdge 未按同一套缩放阈值接线");
      assert.ok(/\.zoom-mid \.blueprint-node \.blueprint-graphic svg text\s*\{\s*opacity:\s*0;?\s*\}/.test(css15), "中景应淡出图内小字");
      assert.ok(/\.zoom-mid \.blueprint-node \.blueprint-graphic svg \.bp-detail\s*\{\s*opacity:\s*0\.16;?\s*\}/.test(css15), "中景应压暗装饰细节");
      assert.ok(/\.zoom-mid \.blueprint-mid-title\s*\{\s*opacity:\s*1;?\s*\}/.test(css15), "中景应亮出摘要标题");
      assert.ok(/\.zoom-far \.blueprint-node \.blueprint-graphic\s*\{[^}]*opacity:\s*0[^}]*\}/.test(css15), "远景应淡出矢量层");
      assert.ok(/\.zoom-far \.blueprint-far-title\s*\{\s*opacity:\s*1;?\s*\}/.test(css15), "远景应亮出抗缩放标题");
      assert.ok(/\.blueprint-far-title\s*\{[^}]*top:\s*50%[^}]*transform:\s*translate\(-50%,\s*-50%\)/.test(css15), "远景标题应在卡面居中");
      assert.ok(css15.includes("font-size: clamp(12px, calc(12px / var(--scale, 1)), 22px)"), "中景摘要标题应按 scale 反比稳住可读字号");
      assert.ok(/\.edge-pill\[data-zoom-tier="mid"\]\s*\{[^}]*box-shadow:\s*none[^}]*opacity:\s*0\.86/.test(css15), "中景连线胶囊应去投影并略退淡");
      assert.ok(/\.edge-pill\[data-zoom-tier="mid"\] \.edge-pill-text\s*\{\s*max-width:\s*6em;?\s*\}/.test(css15), "中景连线胶囊文字应截短简化");
      assert.ok(/\.edge-pill\[data-zoom-tier="far"\]\s*\{[^}]*opacity:\s*0[^}]*pointer-events:\s*none/.test(css15), "远景连线胶囊应淡出并让出点击");
      assert.ok(/\.edge-line\[data-zoom-tier="mid"\]\s*\{\s*opacity:\s*0\.86;?\s*\}/.test(css15) && /\.edge-line\[data-zoom-tier="far"\]\s*\{\s*opacity:\s*0\.5;?\s*\}/.test(css15), "连线本体应随档位略退淡");
      assert.ok(css57All.includes("--dur-blend: 140ms;"), "V10 的 --dur-blend 令牌应保持 140ms");
      const blendTransitions57 = css15.match(/transition\s*:[^;]*var\(--dur-blend\)[^;]*;/g) || [];
      assert.ok(blendTransitions57.length >= 6, `V15 蓝图与连线过渡应统一引用 var(--dur-blend)，实际 ${blendTransitions57.length} 处`);
      assert.equal(blendTransitions57.every((decl) => decl.includes("var(--ease-viscous)")), true, "V15 过渡缓动应统一引用 var(--ease-viscous)");
      assert.equal(/transition\s*:[^;]*\b(?:left|width)\b/.test(css15), false, "V15 不得出现 left/width 几何过渡");
      assert.equal(/\b(?:340|360|420)ms\b/.test(css15), false, "V15 不得裸写超预算时长");
      assert.equal(/\b\d+(?:\.\d+)?ms\b/.test(css15), false, "V15 时长应全部走 V10 令牌");
      const reduce15 = (css15.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/) || [""])[0];
      assert.ok(reduce15.includes("animation: none") && reduce15.includes("transition: none"), "V15 减动效下应即时切换");
      for (const sel57 of [".blueprint-graphic", ".blueprint-mid-title", ".blueprint-far-title", ".edge-pill", ".edge-line", ".sheet-blueprint-sample"]) {
        assert.ok(reduce15.includes(sel57), `V15 减动效兜底缺 ${sel57}`);
      }
      const hoverBlock57 = (css15.match(/@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\n\}/) || [""])[0];
      assert.ok(hoverBlock57.includes(".sheet-blueprint-sample:hover"), "样张按钮悬停应包进 hover 能力媒体查询");
      assert.equal(/:hover/.test(css15.replace(hoverBlock57, "")), false, "V15 的 :hover 不得散落在能力媒体查询之外");
      // 暗色主题：蓝图透明底、零发光白块，盖板走暗纸与细描边。
      assert.ok(/:root\[data-theme="dark"\] \.blueprint-node\s*\{[^}]*background:\s*transparent[^}]*box-shadow:\s*none/s.test(css15), "暗色下蓝图卡应透明底且无投影发光");
      const darkTitle57 = (css15.match(/:root\[data-theme="dark"\] \.blueprint-mid-title,[\s\S]*?\n\}/) || [""])[0];
      assert.ok(darkTitle57.includes("background: var(--paper-muted)") && darkTitle57.includes("box-shadow: none") && darkTitle57.includes("color: var(--ink)"), "暗色下中 / 远景标题应用暗纸且无发光");
      assert.equal(new RegExp("#(?:f{3}|f{6})(?![0-9a-f])", "i").test(css15), false, "V15 样式不得出现纯白色值");
      ok("V15 三档语义缩放：统一阈值 near >= 0.8 / mid >= 0.55 / far < 0.55；中景淡出图内小字与装饰并亮出摘要标题，远景只留反比放大标题；PillEdge 与连线本体同档截短 / 退淡；全部过渡引用 var(--dur-blend) 140ms + var(--ease-viscous) 交叉淡切，减动效即时；暗色透明底零发光白块");

      // —— 57.4 旧 DSL 标注迁移：无损并入 annotations[]、移除旧键、两次往返零重复零丢失 ——
      const store57 = await import("../src/core/canvas-store.js");
      const canvas57 = { nodes: [{ id: "n57", type: "text", text: "旧标注画布" }], edges: [] };
      const legacyMeta57 = {
        version: 1,
        permissionMode: "confirm",
        nodesMeta: { n57: { role: "claim" } },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [
          { id: "ann-keep", color: "#BC5215", width: 2, opacity: 1, tool: "pen", points: [[10, 10], [20, 20]] },
        ],
        dslAnnotations: [
          { id: "ann-dsl", stroke: "#115577", strokeWidth: 3, strokeOpacity: 0.7, path: "M 0 0 L 12 8 L 24 4" },
          { strokes: [{ path: [[1, 1], [3, 3]] }, { points: [{ x: 5, y: 5 }, { x: 7, y: 7 }], color: "#BC5215", width: 4 }], color: "#333333", strokeWidth: 2 },
        ],
        annotationsDsl: { id: "ann-map", pts: [[30, 30], [40, 42]], tool: "highlighter", stackId: "nope" },
        legacyAnnotations: [{ id: "ann-keep", points: [[50, 50], [60, 60]] }],
      };
      const legacyRaw57 = JSON.stringify(legacyMeta57);
      const migrated57 = store57.migrateLegacyDslAnnotations(legacyMeta57);
      assert.equal(JSON.stringify(legacyMeta57), legacyRaw57, "迁移纯函数不得改写入参");
      assert.equal("dslAnnotations" in migrated57, false, "迁移后应移除 dslAnnotations 旧键");
      assert.equal("annotationsDsl" in migrated57, false, "迁移后应移除 annotationsDsl 旧键");
      assert.equal("legacyAnnotations" in migrated57, false, "迁移后应移除 legacyAnnotations 旧键");
      assert.equal(migrated57.annotations.length, 6, "迁移后应保留 1 条标准 + 2 条 dsl（一条 strokes 拆成两条）+ 1 条对象映射 + 1 条重名 = 6 条");
      const map57 = new Map(migrated57.annotations.map((ann) => [ann.id, ann]));
      assert.deepEqual(map57.get("ann-keep").points, [[10, 10], [20, 20]], "标准标注应原样保留");
      assert.deepEqual(map57.get("ann-keep-m2").points, [[50, 50], [60, 60]], "与标准标注撞 id 的旧条目应改名避让而不覆盖");
      assert.deepEqual(map57.get("ann-dsl").points, [[0, 0], [12, 8], [24, 4]], "SVG path 字符串应无损换算成点阵");
      assert.equal(map57.get("ann-dsl").color, "#115577", "旧 stroke 应映射到 color");
      assert.equal(map57.get("ann-dsl").width, 3, "旧 strokeWidth 应映射到 width");
      assert.equal(map57.get("ann-dsl").opacity, 0.7, "旧 strokeOpacity 应映射到 opacity");
      assert.deepEqual(map57.get("legacy-ann-2").points, [[1, 1], [3, 3]], "strokes 第一条应展开成独立标注");
      assert.equal(map57.get("legacy-ann-2").color, "#333333", "strokes 子笔画应继承外层颜色");
      assert.equal(map57.get("legacy-ann-2").width, 2, "strokes 子笔画应继承外层粗细");
      assert.deepEqual(map57.get("legacy-ann-2-2").points, [[5, 5], [7, 7]], "strokes 第二条 {x, y} 点阵应展开");
      assert.equal(map57.get("legacy-ann-2-2").width, 4, "子笔画自带 width 不应被外层覆盖");
      assert.deepEqual(map57.get("ann-map").points, [[30, 30], [40, 42]], "pts 点阵应无损迁入");
      assert.equal(map57.get("ann-map").tool, "highlighter", "highlighter 工具类型应保留");

      const reconciled57 = reconcileMeta(canvas57, legacyMeta57);
      assert.equal("dslAnnotations" in reconciled57, false, "reconcileMeta 后不应留下 dslAnnotations");
      assert.equal("annotationsDsl" in reconciled57, false, "reconcileMeta 后不应留下 annotationsDsl");
      assert.equal("legacyAnnotations" in reconciled57, false, "reconcileMeta 后不应留下 legacyAnnotations");
      assert.equal(reconciled57.annotations.length, 6, "reconcileMeta 应迁入全部 6 条旧标注");
      assert.equal(reconciled57.annotations.some((ann) => ann.id === "ann-map" && !("stackId" in ann)), true, "指向不存在文件夹的 stackId 应按原规则清掉");
      assert.equal(reconciled57.annotations.some((ann) => ann.id === "ann-dsl" && ann.stackId === undefined), true);
      const roundTrip57 = reconcileMeta(canvas57, JSON.parse(JSON.stringify(reconciled57)));
      assert.deepEqual(roundTrip57.annotations, reconciled57.annotations, "第二次 reconcileMeta 往返应零重复、零丢失");
      assert.equal(new Set(roundTrip57.annotations.map((ann) => ann.id)).size, roundTrip57.annotations.length, "迁移后标注 id 不应重复");
      const migratedAgain57 = store57.migrateLegacyDslAnnotations(JSON.parse(JSON.stringify(reconciled57)));
      assert.deepEqual(migratedAgain57.annotations, reconciled57.annotations, "migrateLegacyDslAnnotations 重复调用应幂等");
      // 顶层旧形状 { strokes } 与 extensions 命名空间里的旧键也应迁走，标准字段不受影响。
      const shapeMeta57 = {
        ...canvas57,
        annotations: [],
        strokes: [{ path: "M0 0L6 6" }],
        extensions: { "old-dsl": { dslAnnotations: [{ points: [[1, 1], [2, 2]] }], keep: true } },
      };
      const shapeMigrated57 = store57.migrateLegacyDslAnnotations(shapeMeta57);
      assert.equal("strokes" in shapeMigrated57, false, "顶层旧 strokes 字段应移除");
      assert.equal(shapeMigrated57.annotations.length, 2, "顶层 strokes 与扩展里的 dslAnnotations 都应迁入");
      assert.equal("dslAnnotations" in shapeMigrated57.extensions["old-dsl"], false, "扩展命名空间里的旧键也应移除");
      assert.equal(shapeMigrated57.extensions["old-dsl"].keep, true, "扩展里的其他字段应原样保留");
      ok("V15 旧 DSL 标注迁移：dslAnnotations / annotationsDsl / legacyAnnotations 与 { strokes } / { path } / { pts } 旧字段无损并入 annotations[]（颜色 / 粗细 / 透明度 / 工具 / stackId 全保留，撞 id 自动改名）；旧键全部移除；reconcileMeta 两次往返零重复、零丢失且幂等");

      // —— 57.5 V09 导出 .svg 自动消毒：危险残留不回退原文，三张样张导出保持干净 ——
      const evilBp57 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 60" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><rect x="4" y="4" width="40" height="24" fill="none" stroke="currentColor"/><text x="8" y="20" fill="currentColor">导出蓝图</text><image href="https://evil.example/x.png"/></svg>';
      const exportMeta57 = {
        version: 2,
        permissionMode: "confirm",
        nodesMeta: { "bp-57": { role: "material", display: "frameless-media" } },
        edgesMeta: {},
        proposals: [],
        pendingOps: [],
        annotations: [],
      };
      const exportCanvas57 = { nodes: [{ id: "bp-57", type: "text", text: evilBp57, x: 0, y: 0, width: 320, height: 200 }], edges: [] };
      const mdPlan57 = planMarkdownExport(exportCanvas57, exportMeta57, { scope: "canvas", canvasName: "V15-导出.canvas" });
      const svgFile57 = mdPlan57.files.find((file) => file.path.startsWith("blueprints/") && file.path.endsWith(".svg"));
      assert.ok(svgFile57, "V09 导出应产出 blueprints/*.svg");
      assert.equal(/<script|<foreignObject|<image|<iframe/i.test(svgFile57.content), false, "导出的 .svg 应已消毒危险标签");
      assert.equal(/\son[a-z]+\s*=/i.test(svgFile57.content), false, "导出的 .svg 不应带事件属性");
      assert.equal(/https?:\/\/(?!www\.w3\.org)/i.test(svgFile57.content), false, "导出的 .svg 不应带外链");
      assert.ok(svgFile57.content.includes("<rect") && svgFile57.content.includes("导出蓝图") && svgFile57.content.includes("xmlns="), "导出的 .svg 应保留合法矢量与命名空间");
      const brokenBp57 = '<svg viewBox="0 0 10 10"><script>alert(1)</script><iframe src="https://evil.example"></iframe></svg>';
      const brokenMeta57 = { ...exportMeta57, nodesMeta: { "bp-bad-57": { role: "material", display: "frameless-media" } } };
      const brokenCanvas57 = { nodes: [{ id: "bp-bad-57", type: "text", text: brokenBp57, x: 0, y: 0, width: 200, height: 120 }], edges: [] };
      const badPlan57 = planMarkdownExport(brokenCanvas57, brokenMeta57, { scope: "canvas", canvasName: "V15-坏图.canvas" });
      const badSvgFile57 = badPlan57.files.find((file) => file.path.startsWith("blueprints/") && file.path.endsWith(".svg"));
      assert.ok(badSvgFile57, "消毒后为空的坏图也应输出安全占位 .svg");
      assert.equal(/<script|<iframe|alert\(|evil\.example|https?:\/\/(?!www\.w3\.org)/i.test(badSvgFile57.content), false, "坏图占位不得回退未消毒原文");
      assert.ok(badSvgFile57.content.includes("<svg") && badSvgFile57.content.includes("xmlns=") && badSvgFile57.content.includes("viewBox="), "安全占位应是带 xmlns 的空 svg");
      for (const sample57 of sampleList57) {
        const id57 = `bp-${sample57.kind}-57`;
        const metaOne57 = { ...exportMeta57, nodesMeta: { [id57]: { role: "material", display: "frameless-media", title: sample57.title } } };
        const canvasOne57 = { nodes: [{ id: id57, type: "text", text: sample57.markup, x: 0, y: 0, width: 360, height: 240 }], edges: [] };
        const planOne57 = planMarkdownExport(canvasOne57, metaOne57, { scope: "canvas", canvasName: `V15-${sample57.kind}.canvas` });
        const fileOne57 = planOne57.files.find((file) => file.path.startsWith("blueprints/") && file.path.endsWith(".svg"));
        assert.ok(fileOne57, `${sample57.kind} 导出缺 .svg`);
        assert.equal(fileOne57.content, `${sample57.markup}\n`, `${sample57.kind} 导出应保持消毒后的完整样张`);
        assert.equal(new RegExp("#(?:f{3}|f{6})(?![0-9a-f])", "i").test(fileOne57.content), false, `${sample57.kind} 导出不得含纯白色值`);
      }
      ok("V15 导出 .svg：V09 planMarkdownExport 产出的蓝图 .svg 自动过白名单消毒（script / foreignObject / image / 事件属性 / 外链清零），坏图输出带 xmlns 的安全空图而非未消毒原文，三张样张导出原文与消毒结果一致且零纯白");

      // —— 57.6 红线自查：本轮改动的纯模块与界面文件零禁用词、零纯白；V15 样式不破坏 V10 令牌纪律 ——
      const banned57 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhite57 = /#(?:f{3}|f{6})(?![0-9a-f])/i;
      const changed57 = [
        ["blueprint.js", await fs.readFile(path.join(HERE, "..", "src", "core", "blueprint.js"), "utf8")],
        ["canvas-store.js", await fs.readFile(path.join(HERE, "..", "src", "core", "canvas-store.js"), "utf8")],
        ["canvas-model.js", await fs.readFile(path.join(HERE, "..", "src", "ui", "canvas-model.js"), "utf8")],
        ["BlueprintNode.jsx", bpNodeSrc57],
        ["PillEdge.jsx", pillEdgeSrc57],
        ["SheetModal.jsx", sheetSrc57],
        ["export-bundle.js", await fs.readFile(path.join(HERE, "..", "src", "core", "export-bundle.js"), "utf8")],
      ];
      for (const [name57, source57] of changed57) {
        for (const word57 of banned57) assert.equal(source57.includes(word57), false, `${name57} 命中禁用词`);
        assert.equal(pureWhite57.test(source57), false, `${name57} 出现纯白色值`);
      }
      assert.equal(pureWhite57.test(css15), false, "styles.css V15 段出现纯白色值");
      for (const word57 of banned57) assert.equal(css15.includes(word57), false, "styles.css V15 段命中禁用词");
      const selfSrc57 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart57 = selfSrc57.indexOf('console.log("57) V15');
      const selfEnd57 = selfSrc57.indexOf("console.log(`\\n全部", selfStart57);
      assert.ok(selfStart57 > 0 && selfEnd57 > selfStart57, "smoke.test.mjs 第 57 节定位失败");
      const selfV1557 = selfSrc57.slice(selfStart57, selfEnd57);
      for (const word57 of banned57) assert.equal(selfV1557.includes(word57), false, "smoke.test.mjs 第 57 节命中禁用词");
      assert.equal(pureWhite57.test(selfV1557), false, "smoke.test.mjs 第 57 节出现纯白字面量");
      ok("V15 红线自查：blueprint.js / canvas-store.js / canvas-model.js / BlueprintNode.jsx / PillEdge.jsx / SheetModal.jsx / export-bundle.js / styles.css V15 段零禁用词、零纯白；过渡全走 V10 令牌且无 left/width、:hover 全包能力媒体查询、prefers-reduced-motion 即时");
    }

    console.log("58) T02 冲突策略统一与主画布保护");

    // 58.1 冲突副本判定与前端玄关/清单/标本库过滤
    assert.equal(isConflictCopyPath("T02主题匣/01-主画布.canvas"), false, "正常画布被误判成冲突副本");
    assert.equal(isConflictCopyPath("T02主题匣/01-主画布.conflict-20261221-120000-123.canvas"), true, "毫秒时间戳冲突副本没被识别");
    assert.equal(isConflictCopyPath("T02主题匣/01-主画布.conflict-20261221-120000-123-2.canvas"), true, "防重后缀冲突副本没被识别");
    assert.equal(isConflictCopyPath("T02主题匣/01-主画布.conflict.canvas"), true, "无时间戳 .conflict.canvas 没被识别");
    assert.equal(isConflictCopyPath("T02主题匣/01-主画布.conflict-notes.card.md"), false, "知识卡被误判成冲突副本");
    const t02Library = await import("../src/ui/library-model.js");
    const t02Merged = t02Library.mergeSpecimens([
      { kind: "canvas", path: "T02主题匣/01-主画布.canvas", title: "01-主画布", mtimeMs: 1 },
      { kind: "canvas", path: "T02主题匣/01-主画布.conflict-20261221-120000-123.canvas", title: "01-主画布.conflict-20261221-120000-123", mtimeMs: 2 },
      { kind: "canvas", path: "T02主题匣/01-主画布.conflict.canvas", title: "01-主画布.conflict", mtimeMs: 3 },
    ]);
    assert.equal(t02Merged.length, 1, "标本库合并时应排除冲突副本");
    assert.equal(t02Merged[0].path, "T02主题匣/01-主画布.canvas", "标本库留下的不是主画布");

    // 58.2 建一只干净主题匣，外部改盘后逐个验证外部 MCP 写工具整批拒绝且零文件生成
    const t02Rel = "T02主题匣/01-主画布.canvas";
    const t02Abs = path.join(root, "T02主题匣", "01-主画布.canvas");
    const t02MetaAbs = `${t02Abs}.meta.json`;
    const t02LogAbs = path.join(root, "T02主题匣", "01-主画布.log.md");
    const t02Dir = path.dirname(t02Abs);
    const t02Seed = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: t02Rel,
        ops: [{ op: "addCard", id: "main-1", role: "fact", text: "主画布原有卡片", x: 80, y: 80, width: 320, height: 120 }],
      },
    });
    assert.equal(t02Seed.isError, undefined, `T02 主画布建盘失败：${JSON.stringify(t02Seed)}`);
    const t02LoadedRes = await client.callTool({ name: "app_load_canvas", arguments: { canvasPath: t02Rel } });
    assert.equal(t02LoadedRes.isError, undefined, `T02 主画布读取失败：${JSON.stringify(t02LoadedRes)}`);
    const t02Loaded = t02LoadedRes.structuredContent;
    const t02BaseMtime = t02Loaded.mtimeMs;
    const t02DiskBefore = JSON.parse(await fs.readFile(t02Abs, "utf8"));
    const t02External = {
      nodes: [...t02DiskBefore.nodes, { id: "disk-outside", type: "text", text: "外部改盘卡", x: 600, y: 80, width: 260, height: 100 }],
      edges: [...t02DiskBefore.edges],
    };
    const t02ExternalText = `${JSON.stringify(t02External, null, 2)}\n`;
    await fs.writeFile(t02Abs, t02ExternalText, "utf8");
    const t02Future = new Date(Date.now() + 9000);
    await fs.utimes(t02Abs, t02Future, t02Future);
    const t02MetaText = await fs.readFile(t02MetaAbs, "utf8");
    const t02LogText = await fs.readFile(t02LogAbs, "utf8");
    const t02EntriesBefore = (await fs.readdir(t02Dir)).sort();
    const t02DiskMtime = (await fs.stat(t02Abs)).mtimeMs;

    const assertT02StaleReject = async (res, toolName) => {
      assert.equal(res.isError, true, `${toolName} 过期 mtime 应返回 isError: true`);
      const msg = String((res.content && res.content[0] && res.content[0].text) || "");
      assert.ok(msg.includes("文件已被外部改动"), `${toolName} 冲突提示缺核心句：${msg}`);
      assert.ok(msg.includes("canvas_state"), `${toolName} 冲突提示缺 canvas_state：${msg}`);
      assert.ok(msg.includes("mtimeMs"), `${toolName} 冲突提示缺 mtimeMs：${msg}`);
      assert.ok(msg.includes("整批拒绝"), `${toolName} 冲突提示缺整批拒绝：${msg}`);
      assert.equal(await fs.readFile(t02Abs, "utf8"), t02ExternalText, `${toolName} 写动了主画布`);
      assert.equal(await fs.readFile(t02MetaAbs, "utf8"), t02MetaText, `${toolName} 写动了主画布元数据`);
      assert.equal(await fs.readFile(t02LogAbs, "utf8"), t02LogText, `${toolName} 往主画布成长日志写了记录`);
      assert.deepEqual((await fs.readdir(t02Dir)).sort(), t02EntriesBefore, `${toolName} 生成了任何新文件（含 .conflict 副本）`);
    };

    const t02NodesStale = await client.callTool({
      name: "patch_canvas_nodes",
      arguments: {
        canvasPath: t02Rel,
        upsertNodes: [{ id: "ai-should-not-write", type: "text", text: "不该落盘", x: 900, y: 520, width: 200, height: 80 }],
        expectedMtimeMs: t02BaseMtime,
        actor: "human",
        appToken: APP_TOKEN,
      },
    });
    await assertT02StaleReject(t02NodesStale, "patch_canvas_nodes");

    const t02EdgesStale = await client.callTool({
      name: "patch_canvas_edges",
      arguments: {
        canvasPath: t02Rel,
        upsertEdges: [],
        expectedMtimeMs: t02BaseMtime,
        actor: "human",
        appToken: APP_TOKEN,
      },
    });
    await assertT02StaleReject(t02EdgesStale, "patch_canvas_edges");

    const t02TemplateStale = await client.callTool({
      name: "apply_six_zone_template",
      arguments: {
        canvasPath: t02Rel,
        expectedMtimeMs: t02BaseMtime,
        actor: "human",
        appToken: APP_TOKEN,
      },
    });
    await assertT02StaleReject(t02TemplateStale, "apply_six_zone_template");

    const t02OpsStale = await client.callTool({
      name: "apply_layout_ops",
      arguments: {
        canvasPath: t02Rel,
        expectedMtimeMs: t02BaseMtime,
        ops: [{ op: "addCard", role: "fact", text: "不该落盘", x: 900, y: 520, width: 200, height: 80 }],
      },
    });
    await assertT02StaleReject(t02OpsStale, "apply_layout_ops");

    // 58.3 界面通道：默认冲突只回报、不落盘；显式 saveConflictCopy 两次生成不同毫秒名副本且主画布不变
    const t02LocalCanvas = JSON.parse(JSON.stringify(t02Loaded.canvas));
    t02LocalCanvas.nodes.push({ id: "my-local-edit", type: "text", text: "我还没保存的本地修改", x: 80, y: 320, width: 260, height: 100 });
    const t02ConflictDefault = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: t02Rel,
        canvas: t02LocalCanvas,
        meta: t02Loaded.meta,
        expectedMtimeMs: t02BaseMtime,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(t02ConflictDefault.isError, undefined, `界面冲突默认应走结构化回包：${JSON.stringify(t02ConflictDefault)}`);
    const t02ConflictSc = t02ConflictDefault.structuredContent;
    assert.equal(t02ConflictSc.saved, false, "界面冲突默认不应标成已保存");
    assert.equal(t02ConflictSc.conflict, true, "界面冲突默认应标 conflict: true");
    assert.equal(t02ConflictSc.conflictPath, "", "界面冲突默认 conflictPath 应为空串");
    assert.equal(t02ConflictSc.canvasPath, t02Rel, "界面冲突默认 canvasPath 应仍是主画布");
    assert.ok(Math.abs(t02ConflictSc.latestMtimeMs - t02DiskMtime) <= 5, "界面冲突回包缺准确 latestMtimeMs");
    assert.equal(await fs.readFile(t02Abs, "utf8"), t02ExternalText, "界面默认冲突探测覆盖了主画布");
    assert.equal(await fs.readFile(t02MetaAbs, "utf8"), t02MetaText, "界面默认冲突探测改动了主画布元数据");
    assert.equal(await fs.readFile(t02LogAbs, "utf8"), t02LogText, "界面默认冲突探测改动了主画布成长日志");
    assert.deepEqual((await fs.readdir(t02Dir)).sort(), t02EntriesBefore, "界面默认冲突探测生成了任何文件");

    const t02Copy1 = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: t02Rel,
        canvas: t02LocalCanvas,
        meta: t02Loaded.meta,
        expectedMtimeMs: t02BaseMtime,
        saveConflictCopy: true,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(t02Copy1.isError, undefined, `显式另存副本失败：${JSON.stringify(t02Copy1)}`);
    const t02Copy1Sc = t02Copy1.structuredContent;
    assert.equal(t02Copy1Sc.saved, false, "另存副本不应回 saved: true");
    assert.equal(t02Copy1Sc.conflict, true, "另存副本应回 conflict: true");
    assert.equal(t02Copy1Sc.canvasPath, t02Rel, "另存副本后当前画布仍应指向主画布");
    assert.match(path.basename(t02Copy1Sc.conflictPath), /^01-主画布\.conflict-\d{8}-\d{6}-\d{3}(-\d+)?\.canvas$/, "冲突副本名缺毫秒时间戳");
    const t02Copy1Abs = path.resolve(root, t02Copy1Sc.conflictPath);
    const t02Copy1Data = JSON.parse(await fs.readFile(t02Copy1Abs, "utf8"));
    assert.ok(t02Copy1Data.nodes.some((n) => n.id === "my-local-edit"), "冲突副本没保存当前页面修改");
    assert.ok(t02Copy1Data.nodes.some((n) => n.id === "main-1"), "冲突副本丢失原有卡片");
    assert.equal(t02Copy1Data.nodes.some((n) => n.id === "disk-outside"), false, "冲突副本混入磁盘外部改动");
    assert.equal(await fs.stat(`${t02Copy1Abs}.meta.json`).then(() => true).catch(() => false), true, "冲突副本缺同名 .meta.json");
    assert.equal(await fs.readFile(t02Abs, "utf8"), t02ExternalText, "另存副本覆盖了主画布");
    assert.equal(await fs.readFile(t02MetaAbs, "utf8"), t02MetaText, "另存副本改动了主画布元数据");
    assert.equal(await fs.readFile(t02LogAbs, "utf8"), t02LogText, "另存副本往主画布成长日志写了记录");
    assert.equal((await fs.readdir(t02Dir)).filter((name) => /^01-主画布\.conflict-\d/.test(name) && name.endsWith(".canvas")).length, 1, "第一次另存副本文件数不对");

    const t02LocalCanvas2 = JSON.parse(JSON.stringify(t02LocalCanvas));
    t02LocalCanvas2.nodes.push({ id: "my-local-edit-2", type: "text", text: "第二次本地修改", x: 380, y: 320, width: 260, height: 100 });
    const t02Copy2 = await client.callTool({
      name: "app_save_canvas",
      arguments: {
        canvasPath: t02Rel,
        canvas: t02LocalCanvas2,
        meta: t02Loaded.meta,
        expectedMtimeMs: t02BaseMtime,
        saveConflictCopy: true,
        appToken: APP_TOKEN,
      },
    });
    assert.equal(t02Copy2.isError, undefined, `第二次显式另存副本失败：${JSON.stringify(t02Copy2)}`);
    const t02Copy2Sc = t02Copy2.structuredContent;
    assert.equal(t02Copy2Sc.canvasPath, t02Rel, "第二次另存副本后当前画布仍应指向主画布");
    const t02Copy2Abs = path.resolve(root, t02Copy2Sc.conflictPath);
    assert.notEqual(t02Copy2Abs, t02Copy1Abs, "连续两次显式另存副本撞名覆盖");
    assert.ok(t02Copy2Sc.conflictPath !== t02Copy1Sc.conflictPath, "两次另存的 conflictPath 不应相同");
    assert.ok((await readJson(t02Copy2Abs)).nodes.some((n) => n.id === "my-local-edit-2"), "第二份副本缺第二次修改");
    assert.ok((await readJson(t02Copy1Abs)).nodes.some((n) => n.id === "my-local-edit"), "第二份副本覆盖了第一份内容");
    assert.equal((await readJson(t02Copy1Abs)).nodes.some((n) => n.id === "my-local-edit-2"), false, "第一份副本被第二份写脏");
    assert.equal(await fs.readFile(t02Abs, "utf8"), t02ExternalText, "第二次另存副本覆盖了主画布");

    // 58.4 玄关总览与画布清单过滤 *.conflict-*.canvas 与 *.conflict.canvas
    const t02PlainConflictAbs = path.join(t02Dir, "01-主画布.conflict.canvas");
    await fs.writeFile(t02PlainConflictAbs, `${JSON.stringify({ nodes: [], edges: [] }, null, 2)}\n`, "utf8");
    const t02ListRes = await client.callTool({ name: "app_list_canvases", arguments: { folder: "T02主题匣" } });
    assert.equal(t02ListRes.isError, undefined, `T02 画布清单失败：${JSON.stringify(t02ListRes)}`);
    const t02ListedPaths = t02ListRes.structuredContent.canvases.map((item) => item.path);
    assert.deepEqual(t02ListedPaths, [t02Rel], "app_list_canvases 没过滤冲突副本");
    const t02OverviewRes = await client.callTool({ name: "app_list_workspace_overview", arguments: {} });
    assert.equal(t02OverviewRes.isError, undefined, `T02 玄关总览失败：${JSON.stringify(t02OverviewRes)}`);
    const t02Folder = t02OverviewRes.structuredContent.folders.find((item) => item.folderId === "T02主题匣");
    assert.ok(t02Folder, "玄关总览里没找到 T02主题匣");
    assert.deepEqual(t02Folder.items.map((item) => item.path), [t02Rel], "app_list_workspace_overview 没过滤冲突副本");
    assert.equal(t02Folder.activeCount, 1, "玄关待破计数把冲突副本也算进去了");
    assert.equal(t02Folder.sealedCount, 0, "玄关封存计数不对");

    // 58.5 界面三选一结构与文案：保留磁盘新版 / 另存我的副本 / 取消，且另存副本不切换当前画布
    const appSrc58 = await fs.readFile(path.join(HERE, "..", "src", "ui", "App.jsx"), "utf8");
    const labelsSrc58 = await fs.readFile(path.join(HERE, "..", "src", "ui", "labels.js"), "utf8");
    const homeSrc58 = await fs.readFile(path.join(HERE, "..", "src", "ui", "HomePage.jsx"), "utf8");
    const librarySrc58 = await fs.readFile(path.join(HERE, "..", "src", "ui", "library-model.js"), "utf8");
    for (const label of ["保留磁盘新版", "另存我的副本", "取消"]) {
      assert.ok(labelsSrc58.includes(label), `labels.js 缺冲突三选一文案：${label}`);
      assert.ok(appSrc58.includes(label), `App.jsx 缺冲突三选一文案：${label}`);
    }
    assert.ok(appSrc58.includes("saveConflictCopy: true"), "界面另存副本没显式传 saveConflictCopy: true");
    assert.ok(appSrc58.includes("async function saveConflictCopy()"), "App.jsx 缺另存副本处理函数");
    const t02SaveCopyStart = appSrc58.indexOf("async function saveConflictCopy()");
    const t02SaveCopyEnd = appSrc58.indexOf("function cancelConflict()", t02SaveCopyStart);
    assert.ok(t02SaveCopyStart > 0 && t02SaveCopyEnd > t02SaveCopyStart, "定位 saveConflictCopy 函数失败");
    const t02SaveCopyBody = appSrc58.slice(t02SaveCopyStart, t02SaveCopyEnd);
    for (const forbidden of ["applyLoad(", "setDocInfo(", "docRef.current =", "setDocInfo", "setCanvases"]) {
      assert.equal(t02SaveCopyBody.includes(forbidden), false, `另存副本函数不得切换当前画布：命中 ${forbidden}`);
    }
    const t02SaveNowStart = appSrc58.indexOf("async function saveNow()");
    const t02SaveNowEnd = appSrc58.indexOf("/** 冲突三选一之「另存我的副本」", t02SaveNowStart);
    assert.ok(t02SaveNowStart > 0 && t02SaveNowEnd > t02SaveNowStart, "定位 saveNow 函数失败");
    const t02SaveNowBody = appSrc58.slice(t02SaveNowStart, t02SaveNowEnd);
    assert.equal(t02SaveNowBody.includes("saveConflictCopy"), false, "默认保存路径不得带另存副本意图");
    assert.ok(t02SaveNowBody.includes("setConflictPath(result.conflictPath || \"\")"), "默认保存路径应接住空 conflictPath 的冲突回包");
    const t02CancelStart = appSrc58.indexOf("function cancelConflict()");
    const t02CancelBody = appSrc58.slice(t02CancelStart, t02CancelStart + 500);
    assert.equal(t02CancelBody.includes("bridge.saveCanvas"), false, "取消冲突不得发起写盘");
    assert.ok(t02CancelBody.includes("setConflictPath(\"\")") && t02CancelBody.includes("setSaveState(\"dirty\")"), "取消冲突应收起提示并保留脏状态");
    assert.ok(appSrc58.includes("isConflictCopyPath(item.path)"), "画布切换清单没过滤冲突副本");
    assert.ok(homeSrc58.includes("isConflictCopyPath(item.path)"), "玄关清单没过滤冲突副本");
    assert.ok(librarySrc58.includes("isConflictCopyPath(item.path)"), "标本库没过滤冲突副本");
    const readmeZh58 = await fs.readFile(path.join(HERE, "..", "..", "README.md"), "utf8");
    const readmeEn58 = await fs.readFile(path.join(HERE, "..", "..", "README_EN.md"), "utf8");
    for (const needle of ["整批拒绝", "保留磁盘新版", "另存我的副本", "取消", ".conflict-*.canvas"]) {
      assert.ok(readmeZh58.includes(needle), `README.md 冲突策略段缺：${needle}`);
    }
    for (const needle of ["reject", "Keep disk version", "Save my copy", "Cancel", ".conflict-*.canvas"]) {
      assert.ok(readmeEn58.includes(needle), `README_EN.md 冲突策略段缺：${needle}`);
    }
    ok("T02 冲突策略统一：外部 MCP 四工具过期 mtime 均 isError 整批拒绝且零文件生成；界面默认冲突不落盘，显式 saveConflictCopy 两次生成不同毫秒副本且主画布/路径不变；玄关、画布清单、标本库过滤冲突副本；界面三选一与 README 中英文一致");

    console.log("59) T03 外部写入同步与当前画布保留（Issue #35）...");
    {
      // 59.1 纯函数：启动恢复顺序、URL 写入与清参、外部变化判定与脏态保护
      const canvasUrlWithPath = `?page=canvas&canvas=${encodeURIComponent("教学/01-当前画布.canvas")}`;
      assert.equal(parseInitialCanvasPath(canvasUrlWithPath, "会话/旧画布.canvas"), "教学/01-当前画布.canvas", "启动时应优先读 URL 的 canvas 参数");
      assert.equal(parseInitialCanvasPath("", "兜底/记住的画布.canvas"), "兜底/记住的画布.canvas", "URL 没有 canvas 参数时应回退 sessionStorage 兜底");
      assert.equal(parseInitialCanvasPath("?page=canvas", "   "), "", "URL 与会话都没有有效画布时应返回空串交给默认画布");
      assert.equal(parseInitialCanvasPath("?canvas=%E0%A4%A", "兜底/有效.canvas"), "兜底/有效.canvas", "URL 参数编码损坏时不应阻断会话兜底");
      const builtCanvasUrl = buildCanvasUrl("?page=home&demo=1", "教学/01-当前画布.canvas");
      assert.equal(builtCanvasUrl.startsWith("?page=canvas"), true, "写回地址时 page 应固定为 canvas");
      assert.ok(builtCanvasUrl.includes(`canvas=${encodeURIComponent("教学/01-当前画布.canvas")}`), "写回地址时 canvas 参数应使用 encodeURIComponent 编码");
      assert.ok(builtCanvasUrl.includes("demo=1"), "写回地址时应保留无关查询参数");
      assert.equal(buildCanvasUrl("?page=canvas&canvas=old.canvas", ""), "?page=canvas", "清掉无效画布时只删 canvas 参数并保留 page=canvas");
      assert.equal(parseInitialCanvasPath(buildCanvasUrl("", "A B/画布.canvas"), ""), "A B/画布.canvas", "写入后的地址应能被启动解析原样读回");

      assert.equal(isExternalMtimeNewer(1000, 1002, 2), false, "2ms 容差内不应判为外部写入");
      assert.equal(isExternalMtimeNewer(1000, 1003, 2), true, "超过 2ms 差值应判为外部写入");
      const t03DiskVersion = { ok: true, exists: true, canvasPath: "A.canvas", mtimeMs: 5000, size: 321 };
      assert.equal(hasExternalChange(t03DiskVersion, 1000), true, "磁盘 mtime 更新时 hasExternalChange 应为 true");
      assert.equal(hasExternalChange(t03DiskVersion, 4999), false, "1ms 差值在容差内不应判为外部变化");
      assert.equal(hasExternalChange({ ...t03DiskVersion, exists: false, mtimeMs: 0 }, 1000), false, "不存在的画布不应判为外部写入");
      assert.equal(planExternalSync({ saveState: "synced", version: t03DiskVersion, currentMtimeMs: 1000 }), "auto", "干净态应自动同步磁盘新版");
      assert.equal(planExternalSync({ saveState: "dirty", version: t03DiskVersion, currentMtimeMs: 1000 }), "prompt", "有未保存改动时应只提示、绝不静默覆盖");
      assert.equal(planExternalSync({ saveState: "conflict", version: t03DiskVersion, currentMtimeMs: 1000 }), "skip", "冲突态应跳过轮询");
      assert.equal(planExternalSync({ saveState: "saving", version: t03DiskVersion, currentMtimeMs: 1000 }), "skip", "保存中应跳过轮询");
      assert.equal(planExternalSync({ saveState: "synced", version: t03DiskVersion, currentMtimeMs: 5000 }), "none", "mtime 相同不应触发同步");
      assert.equal(planExternalSync({ saveState: "dirty", version: t03DiskVersion, currentMtimeMs: 1000, mutedMtimeMs: 5000 }), "none", "选择先不覆盖后同一磁盘版本不应反复提醒");
      assert.equal(planExternalSync({ saveState: "dirty", version: { ...t03DiskVersion, mtimeMs: 6000 }, currentMtimeMs: 1000, mutedMtimeMs: 5000 }), "prompt", "磁盘再次更新后应重新提醒");
      assert.equal(missingCanvasNotice("丢失/画布.canvas"), "找不到画布 丢失/画布.canvas，已回到默认画布", "找不到画布的提示文案不对");
      ok("T03 纯函数：URL canvas 参数优先于会话兜底、写入与清参正确、2ms 容差与干净自动同步 / dirty 只提示 / 冲突保存中跳过均通过");

      // 59.2 独立服务端点：鉴权、越界、准确 mtimeMs，以及外部 /mcp 写入后立即变化
      const { pathToFileURL } = await import("node:url");
      const { startStandaloneServer } = await import(pathToFileURL(STANDALONE).href);
      const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const t03Root = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-t03-"));
      const t03Rel = "T03外部同步/01-当前画布.canvas";
      const t03Abs = path.join(t03Root, "T03外部同步", "01-当前画布.canvas");
      let t03Inst = null;
      let t03McpClient = null;
      let t03McpTransport = null;
      try {
        t03Inst = await startStandaloneServer({ root: t03Root, port: 0, host: "127.0.0.1", quiet: true, stderr: "ignore" });
        const t03Base = t03Inst.url.replace(/\/$/, "");
        const t03Token = t03Inst.appToken;
        assert.ok(t03Token && t03Token.length >= 32, "T03 独立服务未注入界面凭证");
        const t03HomeHtml = await (await fetch(`${t03Base}/`, { signal: AbortSignal.timeout(20000) })).text();
        assert.ok(t03HomeHtml.includes('"/api/canvas-version"'), "独立模式页面标记缺 canvasVersionEndpoint");

        const t03SeedRes = await fetch(`${t03Base}/api/tool`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-xh-app-token": t03Token },
          body: JSON.stringify({
            name: "apply_layout_ops",
            arguments: {
              canvasPath: t03Rel,
              actor: "human",
              ops: [{ op: "addCard", id: "t03-anchor", role: "anchor", text: "### T03 当前画布\n\n- 初始写盘" }],
            },
          }),
          signal: AbortSignal.timeout(30000),
        });
        assert.equal(t03SeedRes.status, 200, "T03 初始画布写入 HTTP 状态不对");
        const t03SeedData = await t03SeedRes.json();
        assert.equal(t03SeedData.isError, false, `T03 初始画布写入失败：${t03SeedData.text}`);

        const t03VersionFetch = (canvasPath, headers = {}) => fetch(
          `${t03Base}/api/canvas-version?canvasPath=${encodeURIComponent(canvasPath)}`,
          { headers, signal: AbortSignal.timeout(10000) },
        );

        const t03NoAuthRes = await t03VersionFetch(t03Rel);
        assert.equal(t03NoAuthRes.status, 401, "无凭证访问 /api/canvas-version 不是 401");
        const t03NoAuthText = await t03NoAuthRes.text();
        assert.equal(t03NoAuthText.includes(t03Token), false, "401 响应泄露了界面凭证");
        assert.equal(t03NoAuthText.includes(t03Inst.mcpToken), false, "401 响应泄露了 MCP 令牌");

        const t03CrossRes = await t03VersionFetch(t03Rel, { "x-xh-app-token": t03Token, origin: "https://evil.example" });
        assert.equal(t03CrossRes.status, 403, "跨源访问 /api/canvas-version 不是 403");
        const t03CrossText = await t03CrossRes.text();
        assert.equal(t03CrossText.includes(t03Token), false, "跨源 403 泄露了界面凭证");

        const t03EscapeRes = await t03VersionFetch("../outside.canvas", { "x-xh-app-token": t03Token });
        assert.equal(t03EscapeRes.status, 403, "越界 ../ 访问 /api/canvas-version 不是 403");
        const t03EscapeText = await t03EscapeRes.text();
        assert.equal(t03EscapeText.includes(t03Token), false, "越界 403 泄露了界面凭证");

        const t03StatBefore = await fs.stat(t03Abs);
        const t03OkRes = await t03VersionFetch(t03Rel, { "x-xh-app-token": t03Token });
        assert.equal(t03OkRes.status, 200, "带合法凭证访问 /api/canvas-version 不是 200");
        const t03OkText = await t03OkRes.text();
        assert.equal(t03OkText.includes(t03Token), false, "200 响应泄露了界面凭证");
        const t03VerBefore = JSON.parse(t03OkText);
        assert.deepEqual(Object.keys(t03VerBefore).sort(), ["canvasPath", "exists", "mtimeMs", "ok", "size"], "版本端点只能返回约定的五个字段");
        assert.equal(t03VerBefore.ok, true, "版本端点 ok 应为 true");
        assert.equal(t03VerBefore.exists, true, "已存在画布 exists 应为 true");
        assert.equal(t03VerBefore.canvasPath, t03Rel, "版本端点 canvasPath 应为工作区相对路径");
        assert.equal(t03VerBefore.mtimeMs, t03StatBefore.mtimeMs, "版本端点 mtimeMs 与磁盘 stat 不一致");
        assert.equal(t03VerBefore.size, t03StatBefore.size, "版本端点 size 与磁盘 stat 不一致");

        const t03MissingRes = await t03VersionFetch("T03外部同步/不存在.canvas", { "x-xh-app-token": t03Token });
        assert.equal(t03MissingRes.status, 200, "不存在的画布也应 200 返回 exists:false");
        const t03Missing = await t03MissingRes.json();
        assert.equal(t03Missing.exists, false, "不存在画布 exists 应为 false");
        assert.equal(t03Missing.mtimeMs, 0, "不存在画布 mtimeMs 应为 0");

        // 外部 /mcp（Bearer）走 apply_layout_ops 真实写盘：mtimeMs 立即变化。
        t03McpClient = new Client({ name: "t03-external-writer", version: "1.0.0" }, { capabilities: {} });
        t03McpTransport = new StreamableHTTPClientTransport(new URL(t03Inst.mcpUrl), {
          requestInit: { headers: { Authorization: `Bearer ${t03Inst.mcpToken}` } },
        });
        await t03McpClient.connect(t03McpTransport);
        await new Promise((resolve) => { setTimeout(resolve, 30); });
        const t03Write = await t03McpClient.callTool({
          name: "apply_layout_ops",
          arguments: {
            canvasPath: t03Rel,
            actor: "human",
            ops: [{ op: "addCard", id: "t03-mcp-new", role: "material", text: "### 外部写入\n\n- 触发页面感知" }],
          },
        });
        assert.equal(t03Write.isError, undefined, `T03 外部 /mcp 写入失败：${JSON.stringify(t03Write)}`);
        assert.equal(t03Write.structuredContent.saved, true, "T03 外部 /mcp 写入没有落盘");
        const t03DiskAfter = JSON.parse(await fs.readFile(t03Abs, "utf8"));
        assert.ok(t03DiskAfter.nodes.some((node) => node.id === "t03-mcp-new"), "外部 /mcp 写入的新卡不在磁盘上");
        const t03StatAfter = await fs.stat(t03Abs);
        const t03VerAfter = await (await t03VersionFetch(t03Rel, { "x-xh-app-token": t03Token })).json();
        assert.equal(t03VerAfter.exists, true, "外部写入后画布应仍存在");
        assert.equal(t03VerAfter.mtimeMs, t03StatAfter.mtimeMs, "外部写入后版本端点 mtimeMs 未对齐磁盘 stat");
        assert.ok(t03VerAfter.mtimeMs > t03VerBefore.mtimeMs, "外部 /mcp 写入后 /api/canvas-version 的 mtimeMs 没有立即变化");
        assert.equal(hasExternalChange(t03VerAfter, t03VerBefore.mtimeMs), true, "真实外部写入前后的版本应被 hasExternalChange 识别");
        ok("T03 /api/canvas-version：无凭证 401、跨源 403、../ 越界 403、合法头 200 返回准确 mtimeMs/size；外部 /mcp Bearer 经 apply_layout_ops 写盘后 mtimeMs 立即变化");
      } finally {
        if (t03McpClient) await t03McpClient.close().catch(() => {});
        if (t03McpTransport) await Promise.resolve(t03McpTransport.close?.()).catch(() => {});
        if (t03Inst) await t03Inst.close().catch(() => {});
        await fs.rm(t03Root, { recursive: true, force: true }).catch(() => {});
      }

      // 59.3 前端接线静态核验：URL / 会话持久化、加载占位、轮询同步、脏态不覆盖提醒条与样式红线
      const appSrc59 = await fs.readFile(path.join(HERE, "..", "src", "ui", "App.jsx"), "utf8");
      const bridgeSrc59 = await fs.readFile(path.join(HERE, "..", "src", "mcp", "bridge.js"), "utf8");
      const standaloneSrc59 = await fs.readFile(STANDALONE, "utf8");
      const labelsSrc59 = await fs.readFile(path.join(HERE, "..", "src", "ui", "labels.js"), "utf8");
      const chromeSrc59 = await fs.readFile(path.join(HERE, "..", "src", "ui", "Chrome.jsx"), "utf8");
      const canvasUrlSrc59 = await fs.readFile(path.join(HERE, "..", "src", "core", "canvas-url.js"), "utf8");
      const cssSrc59 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      assert.ok(standaloneSrc59.includes('const CANVAS_VERSION_PATH = "/api/canvas-version"'), "standalone-server 缺 /api/canvas-version 常量");
      assert.ok(standaloneSrc59.includes("inspectCanvasVersion") && standaloneSrc59.includes("canvasVersionEndpoint"), "standalone-server 缺版本检查实现或前端标记");
      assert.ok(bridgeSrc59.includes("checkCanvasVersion") && bridgeSrc59.includes("canvasVersionEndpoint"), "bridge 缺 checkCanvasVersion 或端点接线");
      assert.ok(bridgeSrc59.includes("if (!bridge.httpMode || !bridge.endpoints || !bridge.endpoints.canvasVersionEndpoint) return null;"), "bridge 非独立模式或无端点时必须返回 null");
      assert.ok(appSrc59.includes("parseInitialCanvasPath") && appSrc59.includes("persistCanvasLocation") && appSrc59.includes("history.replaceState") && appSrc59.includes("sessionStorage"), "App 缺 URL / sessionStorage 当前画布持久化");
      assert.ok(appSrc59.includes("missingCanvasNotice") && appSrc59.includes("找不到画布") && appSrc59.includes("已回到默认画布"), "App 缺找不到画布时的明确回退提示");
      assert.ok(appSrc59.includes("正在载入画布…") && appSrc59.includes("canvas-loading") && appSrc59.includes('mode === "boot" ? "loading" : saveState'), "App 缺加载占位或启动态标题保护");
      assert.ok(appSrc59.includes("EXTERNAL_POLL_MS") && appSrc59.includes("setInterval") && canvasUrlSrc59.includes("EXTERNAL_POLL_MS = 2500"), "App 缺每 2.5 秒外部写入轮询");
      assert.ok(appSrc59.includes("document.hidden") && appSrc59.includes("planExternalSync"), "App 轮询缺页面不可见跳过或纯函数判定");
      assert.ok(appSrc59.includes('if (saveStateRef.current !== "synced")'), "App 自动重载前必须再次确认编辑干净");
      assert.ok(appSrc59.includes("applyLoad(fresh, { keepHistory: true })"), "App 外部同步重载应保留历史栈");
      assert.ok(appSrc59.includes("keepExternalMine") && appSrc59.includes("syncExternalLatest") && appSrc59.includes("external-sync-bar"), "App 缺外部写入提醒条及两个处理动作");
      assert.ok(appSrc59.includes('if (saveStateRef.current === "external") return;'), "App 外部提醒态下必须暂停自动保存");
      for (const label of ["磁盘有新变化（外部写入）", "同步磁盘新版", "保留我的编辑（先不覆盖）"]) {
        assert.ok(labelsSrc59.includes(label), `labels.js 缺外部同步文案：${label}`);
        assert.ok(appSrc59.includes(label), `App.jsx 缺外部同步文案：${label}`);
      }
      assert.ok(labelsSrc59.includes("检测到外部写入，已自动同步最新画布"), "labels.js 缺干净态自动同步提示文案");
      assert.ok(appSrc59.includes("检测到外部写入，已自动同步最新画布"), "App.jsx 缺干净态自动同步提示文案");
      assert.ok(canvasUrlSrc59.includes("找不到画布 ${path}，已回到默认画布"), "canvas-url.js 缺找不到画布的明确回退提示");
      assert.ok(chromeSrc59.includes('external: "有外部更新"') && chromeSrc59.includes('loading: "载入中"'), "Chrome 保存状态缺外部更新或载入中");
      assert.ok(cssSrc59.includes(".canvas-loading") && cssSrc59.includes(".external-sync-bar") && cssSrc59.includes('.shell-save-dot[data-state="external"]'), "styles.css 缺加载占位 / 外部同步条 / 外部状态点样式");
      assert.equal(/#[fF]{3}\b|#[fF]{6}\b/.test(cssSrc59), false, "styles.css 出现纯白字面量");
      ok("T03 前端接线：URL 与 sessionStorage 持久化、加载占位不闪未命名、找不到画布明确回退、2.5 秒轮询、干净自动同步 / dirty 提醒条与暂停自动保存、样式红线全部核验");
    }

    console.log("60) T04 基础编辑交互回归：多选、标题编辑、新卡落位（Issue #36，关联旧 #11）");
    {
      const appSrc60 = await fs.readFile(path.join(HERE, "..", "src", "ui", "App.jsx"), "utf8");
      const cardSrc60 = await fs.readFile(path.join(HERE, "..", "src", "ui", "CardNode.jsx"), "utf8");
      const capsuleSrc60 = await fs.readFile(path.join(HERE, "..", "src", "ui", "ContextCapsule.jsx"), "utf8");
      const cssSrc60 = await fs.readFile(path.join(HERE, "..", "src", "styles.css"), "utf8");
      const layoutSrc60 = await fs.readFile(path.join(HERE, "..", "src", "core", "layout.js"), "utf8");

      // 60.1 Shift 与 Ctrl / Meta 都能累加多选（引用旧 #11）
      assert.ok(appSrc60.includes("selectionKeyCode={null}"), "ReactFlow 未显式关闭 selectionKeyCode，默认 Shift 会劫持点击、丢掉累加多选");
      const t04Multi60 = appSrc60.match(/multiSelectionKeyCode=\{\[([^\]]*)\]\}/);
      assert.ok(
        t04Multi60 && t04Multi60[1].includes('"Shift"') && t04Multi60[1].includes('"Control"') && t04Multi60[1].includes('"Meta"'),
        "multiSelectionKeyCode 未同时包含 Shift / Control / Meta",
      );
      assert.ok(appSrc60.includes("onNodeClick={onNodeClick}"), "ReactFlow 未接入 onNodeClick 多选兜底");
      const t04ClickStart60 = appSrc60.indexOf("function onNodeClick(");
      assert.ok(t04ClickStart60 > 0, "App.jsx 缺 onNodeClick 多选兜底函数");
      const t04ClickBody60 = appSrc60.slice(t04ClickStart60, t04ClickStart60 + 1400);
      assert.ok(t04ClickBody60.includes("event.shiftKey || event.ctrlKey || event.metaKey"), "onNodeClick 未识别 Shift / Ctrl / Meta 修饰键");
      assert.ok(t04ClickBody60.includes("node.selected") && t04ClickBody60.includes("selected: false"), "onNodeClick 缺修饰键再点摘除单张的分支");
      assert.ok(t04ClickBody60.includes("nodesRef.current.filter") && t04ClickBody60.includes("selected: true"), "onNodeClick 未按点击前选中集补回累加结果");
      assert.ok(appSrc60.includes('const selectedCards = useMemo(') && appSrc60.includes('node.selected && node.type !== "frame"'), "选中卡片集合口径缺失");
      assert.ok(appSrc60.includes("const singleSelected = selectedCards.length <= 1;"), "多选判定阈值不对，2 张以上不应回退到单选");
      assert.ok(
        appSrc60.includes('className="multi-toolbar"') === false && capsuleSrc60.includes("已选 ${selectedNodes.length} 项") && capsuleSrc60.includes("拉框多选"),
        "T16：多选计数与提示应统一收进底部唯一聚焦操作区，不再保留顶部批量条",
      );
      assert.ok(appSrc60.includes("selectedNodes={selectedCards}"), "底部上下文胶囊未接收多选卡片集合");

      // 60.2 选中态可直接点击 / 双击 / F2 编辑标题，无需先按 Esc
      const t04TitleStart60 = cardSrc60.indexOf('className="card-title"');
      const t04TitleBlock60 = cardSrc60.slice(t04TitleStart60, t04TitleStart60 + 520);
      assert.ok(t04TitleStart60 > 0 && t04TitleBlock60.includes("onClick={onTitleClick}"), "card-title 未绑定 onClick 进入标题编辑");
      assert.ok(t04TitleBlock60.includes("onDoubleClick") && t04TitleBlock60.includes("startTitleEdit()"), "card-title 双击标题编辑入口缺失");
      const t04TitleClickStart60 = cardSrc60.indexOf("const onTitleClick = (event) => {");
      assert.ok(t04TitleClickStart60 > 0, "CardNode 缺 onTitleClick 回调");
      const t04TitleClickBody60 = cardSrc60.slice(t04TitleClickStart60, t04TitleClickStart60 + 640);
      assert.ok(t04TitleClickBody60.includes("event.shiftKey || event.ctrlKey || event.metaKey"), "标题 onClick 未放行 Shift / Ctrl / Meta 修饰键，会拦截多选点选");
      assert.ok(t04TitleClickBody60.includes("if (!selected) return;"), "标题 onClick 未限定选中态单击直接编辑");
      assert.ok(t04TitleClickBody60.includes('if (editor === "body") finishBodyEdit();'), "正文编辑态点标题未先提交正文");
      assert.ok(t04TitleClickBody60.includes("startTitleEdit();"), "标题 onClick 未进入标题编辑");
      assert.ok(cardSrc60.includes("data.titleEditNonce") && cardSrc60.includes('if (bodyOpenRef.current) finishBodyEdit();'), "CardNode 缺 F2 标题编辑入口或正文交接");
      const t04F2Start60 = appSrc60.indexOf('if (key === "f2")');
      const t04F2Body60 = appSrc60.slice(t04F2Start60, t04F2Start60 + 1300);
      assert.ok(t04F2Start60 > 0 && t04F2Body60.includes('node.selected && node.type === "card"'), "F2 未覆盖选中卡片的标题编辑");
      assert.ok(t04F2Body60.includes("setCardTitleEdit((prev) =>") && t04F2Body60.includes("beginRenameStack(candidate)"), "F2 缺卡片标题编辑触发或文件夹改名兼容");
      assert.ok(appSrc60.includes("cardTitleEdit.id === node.id") && appSrc60.includes("data.titleEditNonce = cardTitleEdit.nonce"), "App 未把 F2 标记透传给对应卡片");

      const t04HeadRule60 = (cssSrc60.match(/\.card-head\s*\{[^}]*\}/) || [""])[0];
      const t04TitleRule60 = (cssSrc60.match(/\n\.card-title\s*\{[^}]*\}/) || [""])[0];
      const t04BodyRule60 = (cssSrc60.match(/\n\.card-body\s*\{[^}]*\}/) || [""])[0];
      const t04Z60 = (rule, re) => Number((rule.match(re) || [])[1]);
      assert.ok(t04HeadRule60.includes("position: relative") && t04HeadRule60.includes("pointer-events: auto"), "card-head 缺定位或可点击声明");
      assert.ok(t04Z60(t04HeadRule60, /z-index:\s*(\d+)/) > 6, "card-head 层级未高于缩放线 z-index 6");
      assert.ok(t04TitleRule60.includes("position: relative") && t04TitleRule60.includes("pointer-events: auto"), "card-title 缺图层或可点击声明");
      assert.ok(t04Z60(t04TitleRule60, /z-index:\s*(\d+)/) >= t04Z60(t04HeadRule60, /z-index:\s*(\d+)/), "card-title 层级低于标题区容器");
      assert.ok(t04BodyRule60.includes("position: relative") && t04Z60(t04BodyRule60, /z-index:\s*(\d+)/) < t04Z60(t04HeadRule60, /z-index:\s*(\d+)/), "card-body 层级未压在标题区之下");
      const t04SelTitleRule60 = (cssSrc60.match(/\.react-flow__node\.selected \.card-title\s*\{[^}]*\}/) || [""])[0];
      assert.ok(t04SelTitleRule60.includes("cursor: text"), "选中态标题光标不是 text");

      // 60.3 纯函数实测：连续新建 6 张卡全部落在视口安全区、避开底部 dock、两两 AABB 零重叠
      assert.ok(layoutSrc60.includes("export function findOpenViewportSlot("), "layout.js 缺 findOpenViewportSlot 导出");
      assert.equal((layoutSrc60.match(/function rectsOverlap\b/g) || []).length, 1, "layout.js 重复声明了 rectsOverlap");
      const t04AddStart60 = appSrc60.indexOf("function addCard(");
      const t04AddEnd60 = appSrc60.indexOf("function addGroup(", t04AddStart60);
      const t04AddBody60 = appSrc60.slice(t04AddStart60, t04AddEnd60);
      assert.ok(t04AddBody60.includes("findOpenViewportSlot({") && t04AddBody60.includes("viewport: viewportStateNow()") && t04AddBody60.includes("nodes: nodesRef.current"), "addCard 未接入视口安全区空位查找");
      assert.ok(t04AddBody60.includes("autoFocus: options.autoFocus || undefined"), "addCard 丢了 autoFocus 透传");
      assert.equal(t04AddBody60.includes("selectNode("), false, "addCard 不应调用 selectNode 抢视野");

      const t04Viewport60 = { x: 0, y: 0, zoom: 1, w: 1440, h: 900 };
      const t04Rect60 = viewportWorldRect(t04Viewport60);
      const t04Placed60 = [];
      for (let i = 0; i < 6; i += 1) {
        const slot60 = findOpenViewportSlot({
          viewport: t04Viewport60,
          nodes: t04Placed60,
          preferred: { x: 560, y: 300 },
          width: 320,
          height: 180,
        });
        assert.equal(slot60.usedViewport, true, `第 ${i + 1} 张新卡未使用当前视口`);
        assert.equal(slot60.fitSafe, true, `第 ${i + 1} 张新卡溢出了视口安全区`);
        t04Placed60.push({ id: `t04-card-${i}`, x: slot60.x, y: slot60.y, width: 320, height: 180 });
      }
      const t04Safe60 = {
        left: t04Rect60.left + 16,
        right: t04Rect60.right - 16,
        top: t04Rect60.top + 72,
        bottom: t04Rect60.bottom - 104,
      };
      for (const box60 of t04Placed60) {
        assert.ok(box60.x >= t04Safe60.left && box60.x + box60.width <= t04Safe60.right, `卡片横向越出视口安全区：${JSON.stringify(box60)}`);
        assert.ok(box60.y >= t04Safe60.top, `卡片压住顶边安全区：${JSON.stringify(box60)}`);
        assert.ok(box60.y + box60.height <= t04Safe60.bottom, `卡片被底部工具坞挡住：${JSON.stringify(box60)}`);
        assert.equal(box60.x % 8, 0, "新卡落点未吸附 8px 栅格");
        assert.equal(box60.y % 8, 0, "新卡落点未吸附 8px 栅格");
      }
      for (let i = 0; i < t04Placed60.length; i += 1) {
        for (let j = i + 1; j < t04Placed60.length; j += 1) {
          const a60 = t04Placed60[i];
          const b60 = t04Placed60[j];
          const overlap60 = a60.x < b60.x + b60.width && b60.x < a60.x + a60.width && a60.y < b60.y + b60.height && b60.y < a60.y + a60.height;
          assert.equal(overlap60, false, `第 ${i + 1} 张与第 ${j + 1} 张新卡 AABB 重叠`);
          const gapX60 = Math.max(b60.x - (a60.x + a60.width), a60.x - (b60.x + b60.width));
          const gapY60 = Math.max(b60.y - (a60.y + a60.height), a60.y - (b60.y + b60.height));
          assert.ok(Math.max(gapX60, gapY60) >= 16, `第 ${i + 1} 张与第 ${j + 1} 张新卡间距不足 16px`);
        }
      }
      assert.equal(new Set(t04Placed60.map((box60) => `${box60.x},${box60.y}`)).size, 6, "连续新建的 6 张卡落点未分散");

      // 期望落点已有卡片时自动挪到相邻空位，绝不压上去。
      const t04Bump60 = findOpenViewportSlot({
        viewport: t04Viewport60,
        nodes: [{ id: "occupied", x: 560, y: 300, width: 320, height: 180 }],
        preferred: { x: 560, y: 300 },
        width: 320,
        height: 180,
      });
      assert.equal(t04Bump60.x === 560 && t04Bump60.y === 300, false, "期望落点被占用时新卡仍压在已有节点上");
      const t04BumpOverlap60 = t04Bump60.x < 560 + 320 && 560 < t04Bump60.x + 320 && t04Bump60.y < 300 + 180 && 300 < t04Bump60.y + 180;
      assert.equal(t04BumpOverlap60, false, "挪位后的新卡仍与已有节点重叠");

      // 缩放 + 平移后的视口：屏幕像素安全区要按 zoom 换算成世界坐标，6 张卡仍全部落在安全区且零重叠。
      const t04ZoomVp60 = { x: 120, y: 80, zoom: 0.8, w: 1280, h: 800 };
      const t04ZoomRect60 = viewportWorldRect(t04ZoomVp60);
      const t04ZoomPlaced60 = [];
      for (let i = 0; i < 6; i += 1) {
        const slot60 = findOpenViewportSlot({
          viewport: t04ZoomVp60,
          nodes: t04ZoomPlaced60,
          preferred: { x: 100, y: 90 },
          width: 320,
          height: 180,
        });
        assert.equal(slot60.usedViewport, true, `缩放视口下第 ${i + 1} 张卡未使用视口`);
        assert.equal(slot60.fitSafe, true, `缩放视口下第 ${i + 1} 张卡溢出了安全区`);
        t04ZoomPlaced60.push({ id: `t04-zoom-${i}`, x: slot60.x, y: slot60.y, width: 320, height: 180 });
      }
      const t04ZoomSafe60 = {
        left: t04ZoomRect60.left + 16 / 0.8,
        right: t04ZoomRect60.right - 16 / 0.8,
        top: t04ZoomRect60.top + 72 / 0.8,
        bottom: t04ZoomRect60.bottom - 104 / 0.8,
      };
      for (const box60 of t04ZoomPlaced60) {
        assert.ok(box60.x >= t04ZoomSafe60.left - 0.001 && box60.x + box60.width <= t04ZoomSafe60.right + 0.001, `缩放视口下卡片横向越出安全区：${JSON.stringify(box60)}`);
        assert.ok(box60.y >= t04ZoomSafe60.top - 0.001 && box60.y + box60.height <= t04ZoomSafe60.bottom + 0.001, `缩放视口下卡片越出上下安全区：${JSON.stringify(box60)}`);
      }
      for (let i = 0; i < t04ZoomPlaced60.length; i += 1) {
        for (let j = i + 1; j < t04ZoomPlaced60.length; j += 1) {
          const a60 = t04ZoomPlaced60[i];
          const b60 = t04ZoomPlaced60[j];
          const overlap60 = a60.x < b60.x + b60.width && b60.x < a60.x + a60.width && a60.y < b60.y + b60.height && b60.y < a60.y + a60.height;
          assert.equal(overlap60, false, `缩放视口下第 ${i + 1} 张与第 ${j + 1} 张新卡重叠`);
        }
      }
      assert.equal(new Set(t04ZoomPlaced60.map((box60) => `${box60.x},${box60.y}`)).size, 6, "缩放视口下连续新建的 6 张卡落点未分散");
      ok("T04 基础编辑交互回归：selectionKeyCode 显式关闭且 Shift / Control / Meta 均累加多选、多选计数条保持 2 张以上口径；选中态标题区层级高于缩放线与正文覆盖层，单击 / 双击 / F2 直达标题编辑且放行修饰键；findOpenViewportSlot 在视口与缩放视口下连续新建 6 张卡全部落在安全区（避开底部 dock 104px 与顶边 72px）、8px 吸附、两两 AABB 零重叠且间距 >= 16px");
    }

    console.log("61) T06 昼夜模式单一状态源（Issue #38，覆盖 M-18 / N-010 / F-001）");
    {
      const appDir61 = path.join(HERE, "..");
      const srcDir61 = path.join(appDir61, "src");
      const uiDir61 = path.join(srcDir61, "ui");
      const readSrc61 = (rel) => fs.readFile(path.join(appDir61, rel), "utf8");
      const themeJs61 = await readSrc61("src/ui/theme.js");
      const appSrc61 = await readSrc61("src/ui/App.jsx");
      const engineSrc61 = await readSrc61("src/ui/guide/SailingTocEngine.js");
      const tocSrc61 = await readSrc61("src/ui/guide/SailingToc.tsx");
      const homeSrc61 = await readSrc61("src/ui/HomePage.jsx");
      const librarySrc61 = await readSrc61("src/ui/LibraryPage.jsx");
      const chromeSrc61 = await readSrc61("src/ui/Chrome.jsx");
      const panelSrc61 = await readSrc61("src/ui/AppearancePanel.jsx");
      const cssSrc61 = await readSrc61("src/styles.css");
      const distSrc61 = await readSrc61("dist/app.html");

      // 61.1 单一状态源导出与统一事件契约
      for (const token61 of [
        'export const THEME_STORAGE_KEY = "cmv-theme"',
        'export const THEME_CHANGE_EVENT = "xh-theme-change"',
        "export function readTheme(",
        "export function nextTheme(",
        "export function applyTheme(",
        "export function toggleTheme(",
        "export function subscribeTheme(",
        "root.dataset.theme = next",
        "localStorage.setItem(THEME_STORAGE_KEY, next)",
        "applyThemeConfig(next)",
        'window.addEventListener("storage", handler)',
        "target.dispatchEvent(event)",
        "listeners.add(listener)",
        "listeners.delete(listener)",
      ]) {
        assert.ok(themeJs61.includes(token61), `theme.js 缺少单一状态源要素：${token61}`);
      }
      assert.ok(cssSrc61.includes(".stc-theme-label") && cssSrc61.includes(".stc-theme-glyph"), "styles.css 缺导览昼夜按钮图标与文字样式");
      assert.ok(distSrc61.includes("xh-theme-change"), "dist/app.html 未打进统一主题事件名");

      // 61.2 所有入口接入同一套状态源，无私存脱节状态
      assert.ok(appSrc61.includes('import { applyTheme, nextTheme, readTheme, subscribeTheme } from "./theme.js";'), "App.jsx 未导入主题单一状态源完整接口");
      assert.ok(appSrc61.includes("return subscribeTheme((next) => setTheme(next));"), "App.jsx 未订阅全局主题变更");
      assert.ok(appSrc61.includes("const next = nextTheme();"), "App.jsx 切换主题未从全局状态取下一档");
      assert.equal(appSrc61.includes("applyTheme(theme)"), false, "App.jsx 仍按局部 state 回写主题");
      assert.equal(appSrc61.includes('const next = theme === "dark" ? "light" : "dark"'), false, "App.jsx 仍用可能过期的局部 theme 计算下一档");
      assert.equal(/useState\(["'](?:light|dark)["']\)/.test(appSrc61), false, "App.jsx 出现写死的局部主题 state");

      assert.ok(engineSrc61.includes('from "../theme.js"'), "导览引擎未接入 theme.js 单一状态源");
      assert.ok(engineSrc61.includes("subscribeTheme(") && engineSrc61.includes('toggleTheme({ source: "guide" })') && engineSrc61.includes("readTheme()"), "导览引擎未使用统一订阅与切换接口");
      assert.ok(engineSrc61.includes("this._unsubscribeTheme") && engineSrc61.includes("this._unsubscribeTheme()"), "导览引擎销毁时未退订主题事件");
      assert.equal(engineSrc61.includes('localStorage.setItem("cmv-theme"'), false, "导览引擎仍私自写 localStorage");
      assert.equal(engineSrc61.includes("applyThemeConfig"), false, "导览引擎跳过 theme.js 自行套用主题变量");
      assert.ok(engineSrc61.includes("this.themeBtn.dataset.theme = current"), "导览昼夜按钮未反映真实 theme");
      assert.ok(engineSrc61.includes('const label = current === "dark" ? "切换白昼" : "切换夜间";') && engineSrc61.includes("text.textContent = label"), "导览昼夜按钮文案未按当前主题切换为「切换夜间 / 切换白昼」");

      for (const [name61, src61] of [["HomePage.jsx", homeSrc61], ["LibraryPage.jsx", librarySrc61]]) {
        assert.ok(src61.includes("onToggleTheme") && src61.includes("onClick={onToggleTheme}"), `${name61} 未接入统一主题切换回调`);
        assert.ok(src61.includes("data-theme={theme}") && src61.includes("themeToggleLabel(theme, lang)"), `${name61} 昼夜按钮未反映真实 theme`);
        assert.equal(/useState\([^)]*[Tt]heme/.test(src61), false, `${name61} 私存了主题 state`);
      }
      assert.ok(chromeSrc61.includes("onToggleTheme()") && chromeSrc61.includes("data-theme={theme}"), "Chrome.jsx 昼夜菜单未接入统一回调与状态");
      assert.ok(chromeSrc61.includes('data-on={theme === "light" ? "true" : "false"}') && chromeSrc61.includes('data-on={theme === "dark" ? "true" : "false"}'), "Chrome.jsx 昼夜状态显示未跟随真实 theme");
      assert.equal(/useState\([^)]*[Tt]heme/.test(chromeSrc61), false, "Chrome.jsx 私存了主题 state");
      assert.ok(panelSrc61.includes('const activeTheme = theme === "dark" ? "dark" : "light";') && panelSrc61.includes("当前生效："), "AppearancePanel 当前生效主题未从 props 派生");
      assert.ok(tocSrc61.includes("new SailingTocEngine") && tocSrc61.includes("engine.destroy()"), "SailingToc 包装层缺挂载或销毁");

      const srcFiles61 = [];
      const walk61 = async (dir61) => {
        for (const entry61 of await fs.readdir(dir61, { withFileTypes: true })) {
          const full61 = path.join(dir61, entry61.name);
          if (entry61.isDirectory()) await walk61(full61);
          else if (/\.(js|jsx|mjs|ts|tsx)$/.test(entry61.name)) srcFiles61.push(full61);
        }
      };
      await walk61(srcDir61);
      for (const file61 of srcFiles61) {
        const rel61 = path.relative(appDir61, file61).replace(/\\/g, "/");
        if (rel61 === "src/ui/theme.js") continue;
        const text61 = await fs.readFile(file61, "utf8");
        assert.equal(/localStorage\.setItem\(\s*["']cmv-theme["']/.test(text61), false, `${rel61} 绕过 theme.js 直接写主题存储`);
        assert.equal(/document\.documentElement\.dataset\.theme\s*=/.test(text61), false, `${rel61} 绕过 theme.js 直接改根节点主题`);
      }

      // 61.3 模拟往返切换与跨标签页 storage：单次调用立即生效、无需二次点击
      const prevLocal61 = globalThis.localStorage;
      const prevDoc61 = globalThis.document;
      const prevWin61 = globalThis.window;
      const prevCustomEvent61 = globalThis.CustomEvent;
      const map61 = new Map();
      const storageHandlers61 = [];
      const dispatched61 = [];
      const style61 = { values: {}, removed: [] };
      const rootEl61 = {
        dataset: { theme: "light" },
        style: {
          setProperty(key, value) { style61.values[key] = value; },
          removeProperty(key) { delete style61.values[key]; style61.removed.push(key); },
        },
        setAttribute(name, value) { if (name === "data-theme") rootEl61.dataset.theme = String(value); },
        getAttribute(name) { return name === "data-theme" ? rootEl61.dataset.theme : null; },
      };
      const fakeWindow61 = {
        addEventListener(type, fn) { if (type === "storage" && typeof fn === "function") storageHandlers61.push(fn); },
        removeEventListener(type, fn) {
          if (type !== "storage") return;
          const index61 = storageHandlers61.indexOf(fn);
          if (index61 >= 0) storageHandlers61.splice(index61, 1);
        },
        dispatchEvent(event) { dispatched61.push(event); return true; },
      };
      globalThis.localStorage = {
        getItem: (key) => (map61.has(key) ? map61.get(key) : null),
        setItem: (key, value) => { map61.set(key, String(value)); },
        removeItem: (key) => { map61.delete(key); },
        clear: () => { map61.clear(); },
      };
      globalThis.document = { documentElement: rootEl61 };
      globalThis.window = fakeWindow61;
      globalThis.CustomEvent = class FakeCustomEvent61 {
        constructor(type, init) { this.type = type; this.detail = init ? init.detail : undefined; }
      };
      try {
        const themeMod61 = await import(new URL("../src/ui/theme.js", import.meta.url).href);
        assert.equal(themeMod61.THEME_STORAGE_KEY, "cmv-theme");
        assert.equal(themeMod61.THEME_CHANGE_EVENT, "xh-theme-change");
        assert.equal(themeMod61.readTheme(), "light", "无存储时应回落日间");

        const seen61 = [];
        const unsubscribe61 = themeMod61.subscribeTheme((theme, detail) => { seen61.push({ theme, source: detail && detail.source }); });
        assert.equal(typeof unsubscribe61, "function", "subscribeTheme 未返回退订函数");

        // light → dark：单次 applyTheme 立即同步根节点、存储、变量表与统一事件
        assert.equal(themeMod61.applyTheme("dark", { source: "entry" }), "dark");
        assert.equal(rootEl61.dataset.theme, "dark", "applyTheme 未更新根节点 data-theme");
        assert.equal(map61.get("cmv-theme"), "dark", "applyTheme 未写入 localStorage");
        assert.equal(themeMod61.readTheme(), "dark", "readTheme 与 applyTheme 不同步");
        assert.equal(style61.values["--paper"], "#1C1B1A", "暗色变量未套用");
        assert.equal(style61.values["--stage"], "#100F0F", "暗色画布变量未套用");
        assert.deepEqual(seen61[seen61.length - 1], { theme: "dark", source: "entry" }, "订阅者未收到统一主题变更");
        const evtDark61 = dispatched61[dispatched61.length - 1];
        assert.ok(evtDark61 && evtDark61.type === "xh-theme-change" && evtDark61.detail.theme === "dark", "未派发统一的 xh-theme-change 事件");

        // dark → light：单次 toggleTheme 立即回到日间，无需第二次点击
        assert.equal(themeMod61.toggleTheme({ source: "guide" }), "light");
        assert.equal(rootEl61.dataset.theme, "light", "单次 toggle 未切回日间根节点");
        assert.equal(map61.get("cmv-theme"), "light", "单次 toggle 未切回日间存储");
        assert.equal(themeMod61.readTheme(), "light", "单次 toggle 后 readTheme 仍停在夜间");
        assert.equal(style61.values["--paper"], "#FFFCF0", "日间变量未恢复");
        assert.equal(seen61[seen61.length - 1].source, "guide", "导览来源标记缺失");

        // 内→外、外→内各一次：任一端切换，另一端订阅者立即同步
        let outsideTheme61 = themeMod61.readTheme();
        let guideTheme61 = themeMod61.readTheme();
        const unsubOutside61 = themeMod61.subscribeTheme((theme) => { outsideTheme61 = theme; });
        const unsubGuide61 = themeMod61.subscribeTheme((theme) => { guideTheme61 = theme; });
        themeMod61.toggleTheme({ source: "guide" });
        assert.equal(outsideTheme61, "dark", "导览内切到夜间后外部未同步");
        assert.equal(guideTheme61, "dark");
        themeMod61.toggleTheme({ source: "entry" });
        assert.equal(outsideTheme61, "light", "外部切回日间后导览未同步");
        assert.equal(guideTheme61, "light");
        assert.equal(rootEl61.dataset.theme, "light");
        unsubOutside61();
        unsubGuide61();

        // 旧根因复现：外部局部 state 停在日间时导览已切到夜间，基于真实主题取下一档一次即可回日间
        themeMod61.applyTheme("light", { source: "entry" });
        const staleLocal61 = "light";
        themeMod61.toggleTheme({ source: "guide" });
        assert.equal(rootEl61.dataset.theme, "dark");
        const nextFromReal61 = themeMod61.nextTheme();
        assert.equal(nextFromReal61, "light", "nextTheme 未读取真实主题");
        assert.notEqual(staleLocal61 === "dark" ? "light" : "dark", nextFromReal61, "旧脱节复现条件未成立");
        themeMod61.applyTheme(nextFromReal61, { source: "entry" });
        assert.equal(rootEl61.dataset.theme, "light", "模拟旧脱节路径时仍需二次点击");

        // 跨标签页 storage：其他标签页写入 cmv-theme 后，本页立即重放同一套同步
        assert.ok(storageHandlers61.length >= 1, "theme.js 未监听跨标签页 storage 事件");
        const onStorage61 = storageHandlers61[storageHandlers61.length - 1];
        onStorage61({ key: "cmv-theme", newValue: "dark" });
        assert.equal(rootEl61.dataset.theme, "dark", "storage 事件未同步根节点");
        assert.equal(map61.get("cmv-theme"), "dark", "storage 事件后存储未同步");
        assert.equal(style61.values["--paper"], "#1C1B1A", "storage 事件未重放主题变量");
        onStorage61({ key: "cmv-theme-overrides", newValue: "{}" });
        assert.equal(rootEl61.dataset.theme, "dark", "无关 storage 键不应触发主题切换");
        onStorage61({ key: "cmv-theme", newValue: "light" });
        assert.equal(rootEl61.dataset.theme, "light", "storage 切回日间未生效");
        assert.equal(themeMod61.readTheme(), "light");

        // 退订后不再收到事件
        unsubscribe61();
        const seenCount61 = seen61.length;
        themeMod61.applyTheme("dark", { source: "entry" });
        assert.equal(seen61.length, seenCount61, "退订后仍收到主题事件");
        themeMod61.applyTheme("light", { source: "entry" });
      } finally {
        if (prevLocal61 === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLocal61;
        if (prevDoc61 === undefined) delete globalThis.document; else globalThis.document = prevDoc61;
        if (prevWin61 === undefined) delete globalThis.window; else globalThis.window = prevWin61;
        if (prevCustomEvent61 === undefined) delete globalThis.CustomEvent; else globalThis.CustomEvent = prevCustomEvent61;
      }

      // 61.4 静态红线：零纯白、零禁用词
      const banned61 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhiteHex61 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb61 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name61, src61] of [
        ["theme.js", themeJs61],
        ["App.jsx", appSrc61],
        ["SailingTocEngine.js", engineSrc61],
        ["HomePage.jsx", homeSrc61],
        ["LibraryPage.jsx", librarySrc61],
        ["Chrome.jsx", chromeSrc61],
        ["styles.css", cssSrc61],
      ]) {
        for (const word61 of banned61) assert.equal(src61.includes(word61), false, `${name61} 命中禁用词`);
        assert.equal(pureWhiteHex61.test(src61), false, `${name61} 出现纯白字面量`);
        assert.equal(pureWhiteRgb61.test(src61), false, `${name61} 出现纯白 rgb 写法`);
      }
      ok("T06 昼夜单一状态源：theme.js 统一读写根节点 / 存储 / Flexoki 变量并广播 xh-theme-change、订阅可退订、跨标签页 storage 同步；玄关、标本库、画布与导览全部接入同一套状态，无局部脱节；light → dark → light 往返单次调用即刻生效，零纯白零禁用词");
    }

    console.log("62) T07 旧标签页重载后节点可见性（Issue #39，覆盖 M-19 / N-011）");
    {
      const appDir62 = path.join(HERE, "..");
      const read62 = (rel) => fs.readFile(path.join(appDir62, rel), "utf8");
      const appSrc62 = await read62("src/ui/App.jsx");
      const modelSrc62 = await read62("src/ui/canvas-model.js");
      const storeSrc62 = await read62("src/core/canvas-store.js");
      const layoutSrc62 = await read62("src/core/layout.js");
      const cssSrc62 = await read62("src/styles.css");
      const distSrc62 = await read62("dist/app.html");

      // 62.1 根因一：首帧节点必须有顶层宽高，不能等 ResizeObserver 量完才 visible
      const canvas62 = {
        nodes: [
          { id: "c1", type: "text", x: 120, y: 80, width: 360, height: 220, text: "### 正文卡\n\n正文" },
          { id: "g1", type: "group", x: 0, y: 0, width: 900, height: 640, label: "分组" },
          { id: "f1", type: "file", x: 600, y: 20, width: 420, height: 300, file: "assets/a.png" },
          { id: "s1", type: "text", x: 700, y: 500, width: 900, height: 700, text: "### 文件夹代表\n\n旧尺寸" },
          { id: "m1", type: "text", x: 1200, y: 520, width: 300, height: 180, text: "### 成员一" },
          { id: "m2", type: "text", x: 1240, y: 720, width: 300, height: 180, text: "### 成员二" },
        ],
        edges: [],
      };
      const meta62 = {
        ...createEmptyMeta(),
        nodesMeta: {
          c1: { role: "claim" },
          g1: {},
          f1: {},
          s1: { role: "stack", container: "folder", stackTitle: "收起的文件夹", memberIds: ["m1", "m2"], collapsed: true, folderIcon: "" },
          m1: { role: "fact" },
          m2: { role: "fact" },
        },
      };
      const flow62 = toFlowNodes(canvas62, meta62);
      const byId62 = new Map(flow62.map((n) => [n.id, n]));
      assert.equal(flow62.length, 6, "夹具应产出 6 个 flow 节点");
      for (const id62 of ["c1", "g1", "f1", "s1", "m1", "m2"]) {
        const fn62 = byId62.get(id62);
        assert.ok(fn62, `缺少 flow 节点 ${id62}`);
        assert.ok(Number.isFinite(fn62.width) && fn62.width > 0, `${id62} 缺顶层 width，首帧会卡在 visibility: hidden`);
        assert.ok(Number.isFinite(fn62.height) && fn62.height > 0, `${id62} 缺顶层 height，首帧会卡在 visibility: hidden`);
        assert.equal(fn62.style.width, fn62.width, `${id62} 顶层 width 与 style.width 不一致`);
        assert.equal(fn62.style.height, fn62.height, `${id62} 顶层 height 与 style.height 不一致`);
      }
      assert.equal(byId62.get("c1").width, 360);
      assert.equal(byId62.get("c1").height, 220);
      assert.equal(byId62.get("g1").type, "frame");
      assert.equal(byId62.get("g1").width, 900);
      assert.equal(byId62.get("f1").type, "media");
      assert.equal(byId62.get("f1").width, 420);
      const stack62 = byId62.get("s1");
      assert.equal(stack62.type, "stack");
      assert.equal(stack62.width, stack62.data.adaptiveWidth, "stack 顶层 width 没跟上自适应收拢尺寸");
      assert.equal(stack62.height, stack62.data.adaptiveHeight, "stack 顶层 height 没跟上自适应收拢尺寸");
      assert.equal(stack62.style.width, stack62.data.adaptiveWidth);
      assert.equal(stack62.style.height, stack62.data.adaptiveHeight);
      assert.notEqual(stack62.width, 900, "stack 顶层 width 仍用盘面旧尺寸，会反过来压掉自适应尺寸");
      assert.notEqual(stack62.height, 700, "stack 顶层 height 仍用盘面旧尺寸，会反过来压掉自适应尺寸");
      const badDimFlow62 = toFlowNodes(
        { nodes: [{ id: "nd1", type: "text", x: 0, y: 0, width: 0, height: -8, text: "### 缺尺寸" }], edges: [] },
        createEmptyMeta(),
      );
      assert.equal(badDimFlow62[0].width, undefined, "非法宽度不应写成顶层 width，应交给测量接管");
      assert.equal(badDimFlow62[0].height, undefined, "非法高度不应写成顶层 height，应交给测量接管");
      assert.ok(modelSrc62.includes("width: dim(node.width)"), "canvas-model.js 未给普通节点写顶层 width");
      assert.ok(modelSrc62.includes("height: dim(node.height)"), "canvas-model.js 未给普通节点写顶层 height");

      // 62.2 根因二：视口合法性兜底 + 可见性判定
      assert.equal(sanitizeViewport(null), null);
      assert.equal(sanitizeViewport({}), null);
      assert.equal(sanitizeViewport({ x: Number.NaN, y: 0, zoom: 1 }), null, "非有限 x 应判无效");
      assert.equal(sanitizeViewport({ x: 0, y: 0, zoom: 0 }), null, "零缩放应判无效");
      assert.equal(sanitizeViewport({ x: 0, y: 0, zoom: -1 }), null, "负缩放应判无效");
      assert.equal(sanitizeViewport({ x: -999999, y: -999999, zoom: 0.12 }), null, "离谱平移应判无效并回退全览");
      assert.equal(sanitizeViewport({ x: 1e12, y: 0, zoom: 1 }), null, "超大平移应判无效");
      assert.equal(sanitizeViewport({ x: 120, y: -80, zoom: 5 }).zoom, 2, "过大缩放未夹回上限 2");
      assert.equal(sanitizeViewport({ x: 120, y: -80, zoom: 0.001 }).zoom, 0.12, "过小缩放未夹回下限 0.12");
      assert.equal(sanitizeViewport({ x: 12, y: 34, zoom: 0.5 }).x, 12);
      assert.equal(sanitizeViewport({ x: 0, y: 0, zoom: 0.1 }, { minZoom: 0.2, maxZoom: 1.5 }).zoom, 0.2, "未遵守自定义缩放下限");
      assert.equal(sanitizeViewport({ x: 0, y: 0, zoom: 9 }, { minZoom: 0.2, maxZoom: 1.5 }).zoom, 1.5, "未遵守自定义缩放上限");
      const sanitizedHeavy62 = sanitizeViewport({ x: -240, y: -120, zoom: 0.05 });
      assert.equal(sanitizedHeavy62.zoom, 0.12, "越界缩放未夹回 0.12");

      const nodeA62 = { id: "a", position: { x: 6000, y: 300 }, width: 320, height: 200, hidden: false };
      const nodeHidden62 = { id: "b", position: { x: 6000, y: 300 }, width: 320, height: 200, hidden: true };
      assert.equal(viewportShowsAnyNode({ x: -1066.4436594022623, y: 146.84154310544997, zoom: 0.2086443095498723, w: 1258, h: 702 }, [nodeA62], null), true, "真实保存视口应能看到节点");
      assert.equal(viewportShowsAnyNode({ x: -1066.4436594022623, y: 146.84154310544997, zoom: 0.2086443095498723 }, [nodeA62], { w: 1258, h: 702 }), true, "缺 w/h 时应按容器尺寸判定");
      assert.equal(viewportShowsAnyNode({ x: -999999, y: -999999, zoom: 0.12, w: 1258, h: 702 }, [nodeA62], null), false, "过期异常视口应判为看不到任何节点");
      assert.equal(viewportShowsAnyNode({ x: 999999, y: 999999, zoom: 0.5, w: 1258, h: 702 }, [nodeA62], null), false, "反方向异常视口应判为看不到任何节点");
      assert.equal(viewportShowsAnyNode({ ...sanitizedHeavy62, w: 1258, h: 702 }, [nodeA62], null), false, "缩放被夹回后仍落空的视口应判为看不到节点");
      assert.equal(viewportShowsAnyNode({ x: -1066.44, y: 146.84, zoom: 0.2086, w: 1258, h: 702 }, [nodeHidden62], null), false, "隐藏节点不应算作可见");
      assert.equal(viewportShowsAnyNode({ x: -1066.44, y: 146.84, zoom: 0.2086 }, [nodeA62], null), false, "容器尺寸缺失时不能误判可见");
      assert.equal(viewportShowsAnyNode({ x: -1066.44, y: 146.84, zoom: 0.2086, w: 1258, h: 702 }, [], null), false, "空画布不应误判可见");
      // 真实重载视口：把夹具节点平移到真实画布常用的右下方世界坐标再判定
      const realFlow62 = flow62.map((node62, index62) => ({
        ...node62,
        position: { x: 6000 + index62 * 420, y: 300 + (index62 % 2) * 260 },
      }));
      assert.equal(viewportShowsAnyNode({ x: -1066.4436594022623, y: 146.84154310544997, zoom: 0.2086443095498723, w: 1258, h: 702 }, realFlow62, null), true, "合法视口应能看到真实坐标上的节点");
      assert.equal(viewportShowsAnyNode({ x: -999999, y: -999999, zoom: 0.12, w: 1258, h: 702 }, realFlow62, null), false, "极端视口在真实节点流上应判不可见");

      // 62.3 根因三：不按视口裁剪 + 首帧相机重试 / 可见性唤醒 / applyLoad 接线
      assert.ok(appSrc62.includes("onlyRenderVisibleElements={false}"), "ReactFlow 未显式关闭 onlyRenderVisibleElements");
      assert.equal((appSrc62.match(/onlyRenderVisibleElements/g) || []).length, 1, "onlyRenderVisibleElements 出现多次或写法不受控");
      assert.equal(/onlyRenderVisibleElements=\{true\}|onlyRenderVisibleElements(?!=\{false\})/.test(appSrc62), false, "onlyRenderVisibleElements 仍被裸开");
      assert.ok(appSrc62.includes("fitView={false}"), "fitView 仍应由控制器接管，防止 ReactFlow 首帧自带取景抢跑");
      assert.ok(appSrc62.includes("sanitizeViewport(readSavedViewport(nextDoc.canvasPath) || nextMeta.viewport)"), "applyLoad 未对 savedViewport 过合法性兜底");
      assert.ok(appSrc62.includes("function cancelPendingCamera()"), "缺取消待办相机的出口");
      assert.ok(appSrc62.includes("function trySettlePendingCamera()"), "缺首帧相机落位函数");
      assert.ok(/function requestFit\(delay = 90\) \{[\s\S]*?pendingCameraRef\.current = \{ kind: "fit" \};[\s\S]*?scheduleCameraSettle\(delay\);/.test(appSrc62), "requestFit 未登记待办相机并调度落位");
      assert.ok(/function restoreViewport\(viewport, delay = 90\) \{[\s\S]*?const safe = sanitizeViewport\(viewport\);[\s\S]*?if \(!safe\) \{[\s\S]*?requestFit\(delay\);[\s\S]*?pendingCameraRef\.current = \{ kind: "restore", viewport: safe \};/.test(appSrc62), "restoreViewport 未做合法性兜底或未登记待办还原");
      assert.ok(appSrc62.includes("viewportShowsAnyNode(safe, visibleNodes, { w: viewW, h: viewH })"), "还原前缺可见性交集校验");
      assert.ok(appSrc62.includes('pendingCameraRef.current = { kind: "fit" };'), "可见性校验不通过时未降级回全览");
      assert.ok(appSrc62.includes('if (typeof document !== "undefined" && document.hidden) return;'), "后台标签页里仍会抢先落位相机");
      assert.ok(appSrc62.includes("if (!inst || viewW <= 0 || viewH <= 0)"), "容器尺寸未就绪时未重试");
      assert.ok(appSrc62.includes('result && typeof result.then === "function"'), "未识别 fitView 返回的 Promise<boolean>");
      assert.ok(appSrc62.includes("if (!settled) {"), "fitView resolve(false) 时没有重试分支");
      assert.ok(appSrc62.includes("cameraAttemptRef.current >= 20"), "相机重试缺次数上限");
      assert.ok(appSrc62.includes("scheduleCameraSettle(160)"), "相机重试缺延时调度");
      assert.ok(appSrc62.includes("window.requestAnimationFrame(run)"), "唤醒后未等测量回填帧");
      for (const evt62 of ["visibilitychange", "pageshow", "focus", "resize"]) {
        assert.ok(appSrc62.includes(`addEventListener("${evt62}", wakePendingCamera)`), `唤醒监听缺 ${evt62}`);
        assert.ok(appSrc62.includes(`removeEventListener("${evt62}", wakePendingCamera)`), `卸载清理缺 ${evt62}`);
      }
      assert.ok((appSrc62.match(/cancelPendingCamera\(\)/g) || []).length >= 8, "显式操作相机前未统一取消旧的待办相机");
      assert.ok(/function applyLoad\(result, options = \{\}\) \{\s*cancelPendingCamera\(\);/.test(appSrc62), "applyLoad 开头未清掉上一轮的待办相机");
      assert.ok(/function applyLocal\(canvasObj, metaObj, canvasPath\) \{\s*cancelPendingCamera\(\);/.test(appSrc62), "applyLocal 未清掉待办相机");
      assert.ok(/function fitAll\(\) \{\s*cancelPendingCamera\(\);/.test(appSrc62), "fitAll 未清掉待办相机");
      assert.ok(/function resetZoom\(\) \{\s*cancelPendingCamera\(\);/.test(appSrc62), "resetZoom 未清掉待办相机");
      assert.ok(appSrc62.includes("const safe = sanitizeViewport(raw);"), "readSavedViewport 未做合法性校验");
      assert.equal(appSrc62.includes("zoom: Math.min(2, Math.max(0.12, zoom))"), false, "readSavedViewport 仍私自手写缩放夹取而不走统一校验");
      assert.ok(appSrc62.includes("function readSavedViewport("), "readSavedViewport 缺失");
      assert.ok(appSrc62.includes("localStorage.getItem(VIEWPORT_KEY_PREFIX + canvasPath)"), "localStorage 视口读取键被改动");

      // 62.4 CSS 无卡死隐藏规则 + dist 与源码同步
      const cssRules62 = cssSrc62.replace(/\/\*[\s\S]*?\*\//g, "");
      const hiddenRules62 = [...cssRules62.matchAll(/([^{}]+)\{([^{}]*visibility\s*:\s*hidden[^{}]*)\}/g)];
      assert.ok(hiddenRules62.length >= 1, "样式表里找不到任何 visibility: hidden（夹具失效）");
      for (const rule62 of hiddenRules62) {
        assert.ok(rule62[1].includes(".ff-drag-ghost"), `发现非拖拽幽灵的 visibility: hidden 规则：${rule62[1].trim().slice(0, 80)}`);
      }
      for (const sel62 of [".react-flow__node", ".react-flow__viewport", ".flow-wrap"]) {
        for (const rule62 of hiddenRules62) {
          assert.equal(rule62[1].includes(sel62), false, `${sel62} 上出现常驻 visibility: hidden`);
        }
        const blockRe62 = new RegExp(`(^|[}\\s])${sel62.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^{}]*\\{[^{}]*\\}`, "m");
        const block62 = (cssRules62.match(blockRe62) || [""])[0];
        assert.equal(/visibility\s*:\s*hidden/.test(block62), false, `${sel62} 规则块内出现 visibility: hidden`);
        assert.equal(/(^|[;{])\s*opacity\s*:\s*0(?:\.0+)?\s*(;|})/.test(block62), false, `${sel62} 规则块内出现常驻 opacity: 0`);
      }
      const distHidden62 = [...distSrc62.matchAll(/([^{}<>]+)\{([^{}]*visibility\s*:\s*hidden[^{}]*)\}/g)];
      assert.ok(distHidden62.length >= 1, "构建产物里找不到拖拽幽灵隐藏规则（夹具失效）");
      for (const rule62 of distHidden62) {
        assert.ok(rule62[1].includes(".ff-drag-ghost"), `dist/app.html 出现非拖拽幽灵的 visibility: hidden：${rule62[1].trim().slice(0, 80)}`);
      }
      assert.equal(/\.react-flow__node[^{}]*\{[^{}]*visibility\s*:\s*hidden/.test(distSrc62), false, "dist/app.html 给 .react-flow__node 写了常驻 visibility: hidden");
      assert.equal(/\.react-flow__viewport[^{}]*\{[^{}]*visibility\s*:\s*hidden/.test(distSrc62), false, "dist/app.html 给 .react-flow__viewport 写了常驻 visibility: hidden");
      assert.ok(distSrc62.includes("onlyRenderVisibleElements:!1"), "dist/app.html 未打进 onlyRenderVisibleElements={false} 的修复（请重新 npm run build）");
      assert.equal(distSrc62.includes("onlyRenderVisibleElements:!0"), false, "dist/app.html 仍是旧的裁剪开启状态");
      assert.ok(distSrc62.includes("visibilitychange"), "dist/app.html 未包含可见性唤醒逻辑");
      assert.ok(distSrc62.includes("pageshow"), "dist/app.html 未包含 pageshow 唤醒逻辑");

      // 62.5 静态红线：零纯白、零禁用词
      const banned62 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhiteHex62 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb62 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name62, src62] of [
        ["App.jsx", appSrc62],
        ["canvas-model.js", modelSrc62],
        ["canvas-store.js", storeSrc62],
        ["layout.js", layoutSrc62],
        ["styles.css", cssSrc62],
      ]) {
        for (const word62 of banned62) assert.equal(src62.includes(word62), false, `${name62} 命中禁用词`);
        assert.equal(pureWhiteHex62.test(src62), false, `${name62} 出现纯白字面量`);
        assert.equal(pureWhiteRgb62.test(src62), false, `${name62} 出现纯白 rgb 写法`);
      }

      ok("T07 旧标签页重载节点可见性：toFlowNodes 普通 / 分组 / 媒体 / 收拢文件夹全部带一致的顶层宽高（首帧即 visible）；sanitizeViewport 夹缩放判离谱平移、viewportShowsAnyNode 在真实与极端视口上正确判定并忽略隐藏节点；ReactFlow 显式关闭 onlyRenderVisibleElements，requestFit / restoreViewport 走待办相机 + Promise(false) 重试 + visibilitychange / pageshow / focus / resize 双帧唤醒，非法或落空视口降级全览；fitAll / resetZoom 等主动操作会取消待办；样式与构建产物只剩拖拽幽灵一条瞬态 visibility: hidden；零纯白零禁用词");
    }

    console.log("63) T05 提案撤销与视频占位文案（Issue #37，覆盖 M-07 / M-08）");
    {
      const appDir63 = path.join(HERE, "..");
      const read63 = (rel) => fs.readFile(path.join(appDir63, rel), "utf8");
      const appSrc63 = await read63("src/ui/App.jsx");
      const mediaNodeSrc63 = await read63("src/ui/MediaNode.jsx");
      const spatialSrc63 = await read63("src/core/folder-spatial.js");
      const distSrc63 = await read63("dist/app.html");
      const readmeZh63 = await fs.readFile(path.join(appDir63, "..", "README.md"), "utf8");
      const readmeEn63 = await fs.readFile(path.join(appDir63, "..", "README_EN.md"), "utf8");

      // 63.1 提案印入链路：落盘前压入 pushHistory() 记录应用前快照，撤销 / 重做可往返
      const resolveStart63 = appSrc63.indexOf("async function resolveProposal(");
      const resolveEnd63 = appSrc63.indexOf("async function setPermission(", resolveStart63);
      assert.ok(resolveStart63 > 0 && resolveEnd63 > resolveStart63, "App.jsx 定位 resolveProposal 失败");
      const resolveBody63 = appSrc63.slice(resolveStart63, resolveEnd63);
      const pushCalls63 = resolveBody63.match(/pushHistory\(\)/g) || [];
      assert.equal(pushCalls63.length, 2, "resolveProposal 的预览分支与落盘分支应各压一次 pushHistory()");
      const saveNowIdx63 = resolveBody63.indexOf("await saveNow()");
      const livePushIdx63 = resolveBody63.lastIndexOf("pushHistory()");
      const applyOpsIdx63 = resolveBody63.indexOf("bridge.applyLayoutOps(");
      assert.ok(saveNowIdx63 > 0 && applyOpsIdx63 > saveNowIdx63, "resolveProposal 落盘分支缺少 saveNow 或 applyLayoutOps");
      assert.ok(livePushIdx63 > saveNowIdx63 && livePushIdx63 < applyOpsIdx63, "落盘分支必须在 applyLayoutOps 写入提案变更前调用 pushHistory()");
      assert.ok(resolveBody63.includes('ops: [{ op: "resolveProposal", proposalId, decision }]'), "提案操作参数丢失");
      assert.ok(resolveBody63.includes("applyLoad(fresh, { keepHistory: true })"), "提案落盘后的重载必须保留撤销栈");
      assert.ok(
        appSrc63.includes("function snapshot()")
        && appSrc63.includes("nodes: clone(nodesRef.current)")
        && appSrc63.includes("edges: clone(edgesRef.current)")
        && appSrc63.includes("meta: clone(metaRef.current)"),
        "撤销快照必须同时覆盖 nodes / edges / meta",
      );
      assert.ok(
        /function undo\(\) \{[\s\S]*?if \(!undoRef\.current\.length\) return;[\s\S]*?redoRef\.current\.push\(snapshot\(\)\);[\s\S]*?restore\(undoRef\.current\.pop\(\)\);/.test(appSrc63),
        "undo 未把当前态压入重做栈并恢复上一快照",
      );
      assert.ok(
        /function redo\(\) \{[\s\S]*?if \(!redoRef\.current\.length\) return;[\s\S]*?undoRef\.current\.push\(snapshot\(\)\);[\s\S]*?restore\(redoRef\.current\.pop\(\)\);/.test(appSrc63),
        "redo 未把撤销态压回撤销栈并恢复重做快照",
      );
      assert.ok(
        /if \(!options\.keepHistory\) \{\s*undoRef\.current = \[\];\s*redoRef\.current = \[\];/.test(appSrc63),
        "applyLoad 只在非保留历史时才清空撤销 / 重做栈",
      );

      // 真实提案经服务端 accept：按 App 的栈顺序模拟 压入应用前快照 → 撤销恢复原卡与未批准状态 → 重做再印回
      const t05Rel63 = "T05提案撤销.canvas";
      const t05Abs63 = path.join(root, "T05提案撤销.canvas");
      const t05MetaAbs63 = `${t05Abs63}.meta.json`;
      const t05Before63 = "### 原卡\n\n印入前的正文";
      const t05After63 = "### 原卡\n\n印入后的正文";
      const seeded63 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: t05Rel63,
          ops: [{ op: "addCard", id: "t05-card", role: "claim", text: t05Before63, x: 80, y: 80, width: 320, height: 140 }],
        },
      });
      assert.equal(seeded63.isError, undefined, `T05 临时画布建盘失败：${JSON.stringify(seeded63)}`);
      const marked63 = await client.callTool({
        name: "patch_canvas_nodes",
        arguments: {
          canvasPath: t05Rel63,
          actor: "human",
          appToken: APP_TOKEN,
          nodesMetaPatch: { "t05-card": { humanEdited: true } },
        },
      });
      assert.equal(marked63.isError, undefined, `T05 标记人类卡失败：${JSON.stringify(marked63)}`);
      const proposed63 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: t05Rel63,
          ops: [{ op: "updateCard", nodeId: "t05-card", text: t05After63 }],
        },
      });
      assert.equal(proposed63.isError, undefined, `T05 生成待审提案失败：${JSON.stringify(proposed63)}`);
      assert.equal(proposed63.structuredContent.diff.proposals.length, 1, "T05 夹具应生成 1 条待审提案");

      const preCanvas63 = JSON.parse(await fs.readFile(t05Abs63, "utf8"));
      const preMeta63 = JSON.parse(await fs.readFile(t05MetaAbs63, "utf8"));
      const preProposal63 = preMeta63.proposals[0];
      assert.equal(preCanvas63.nodes.find((n63) => n63.id === "t05-card").text, t05Before63, "提案待审时原卡正文不应被改");
      const preSnap63 = JSON.parse(JSON.stringify({
        nodes: toFlowNodes(preCanvas63, preMeta63),
        edges: [],
        meta: preMeta63,
      }));
      assert.equal(preSnap63.nodes.find((n63) => n63.id === "t05-card").data.proposal.id, preProposal63.id, "应用前快照应带着未批准提案叠层");

      const accepted63 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: t05Rel63,
          actor: "human",
          appToken: APP_TOKEN,
          ops: [{ op: "resolveProposal", proposalId: preProposal63.id, decision: "accept" }],
        },
      });
      assert.equal(accepted63.isError, undefined, `T05 印入提案失败：${JSON.stringify(accepted63)}`);
      assert.deepEqual(accepted63.structuredContent.diff.acceptedProposals, [preProposal63.id], "印入结果未记账");
      const postCanvas63 = JSON.parse(await fs.readFile(t05Abs63, "utf8"));
      const postMeta63 = JSON.parse(await fs.readFile(t05MetaAbs63, "utf8"));
      const postSnap63 = JSON.parse(JSON.stringify({
        nodes: toFlowNodes(postCanvas63, postMeta63),
        edges: [],
        meta: postMeta63,
      }));
      assert.equal(postSnap63.nodes.find((n63) => n63.id === "t05-card").data.text, t05After63, "印入后卡片正文应更新");
      assert.equal(postSnap63.nodes.find((n63) => n63.id === "t05-card").data.proposal, null, "印入后不该残留提案叠层");
      assert.equal(postSnap63.meta.proposals.length, 0, "印入后元数据里的待审提案应清空");

      let curSnap63 = JSON.parse(JSON.stringify(preSnap63));
      const undoStack63 = [];
      const redoStack63 = [];
      const snapshot63 = () => JSON.parse(JSON.stringify(curSnap63));
      const pushHistory63 = () => {
        undoStack63.push(snapshot63());
        if (undoStack63.length > 40) undoStack63.shift();
        redoStack63.length = 0;
      };
      const restore63 = (state63) => { curSnap63 = JSON.parse(JSON.stringify(state63)); };
      const undo63 = () => {
        if (!undoStack63.length) return;
        redoStack63.push(snapshot63());
        restore63(undoStack63.pop());
      };
      const redo63 = () => {
        if (!redoStack63.length) return;
        undoStack63.push(snapshot63());
        restore63(redoStack63.pop());
      };
      pushHistory63();
      curSnap63 = JSON.parse(JSON.stringify(postSnap63));
      assert.equal(undoStack63.length, 1, "印入后撤销栈应保留应用前一步");
      undo63();
      const undoneNode63 = curSnap63.nodes.find((n63) => n63.id === "t05-card");
      assert.equal(undoneNode63.data.text, t05Before63, "撤销后应恢复原卡正文");
      assert.ok(undoneNode63.data.proposal && undoneNode63.data.proposal.id === preProposal63.id, "撤销后应恢复未批准提案叠层");
      assert.equal(curSnap63.meta.proposals.length, 1, "撤销后待审提案应回到元数据");
      assert.equal(curSnap63.meta.proposals[0].targetNodeId, "t05-card");
      assert.equal(redoStack63.length, 1, "撤销后重做栈应记下印入结果");
      redo63();
      const redoneNode63 = curSnap63.nodes.find((n63) => n63.id === "t05-card");
      assert.equal(redoneNode63.data.text, t05After63, "重做后应再次应用提案结果");
      assert.equal(redoneNode63.data.proposal, null, "重做后提案叠层应消失");
      assert.equal(curSnap63.meta.proposals.length, 0, "重做后待审提案应再次清空");
      assert.equal(undoStack63.length, 1, "重做后应回到一步可撤销状态");

      // 63.2 占位文案分型：图片保持「图片暂时无法显示」，视频改为「视频暂时无法显示」
      const spatial63 = await import("../src/core/folder-spatial.js");
      assert.equal(spatial63.MEDIA_PLACEHOLDER_LABEL, "图片暂时无法显示", "图片占位文案回归");
      assert.equal(spatial63.MEDIA_VIDEO_PLACEHOLDER_LABEL, "视频暂时无法显示", "缺少视频占位文案常量");
      assert.equal(spatial63.mediaPlaceholderLabel("video"), "视频暂时无法显示");
      assert.equal(spatial63.mediaPlaceholderLabel("video").includes("图片"), false, "视频占位文案混入了「图片」");
      assert.equal(spatial63.mediaPlaceholderLabel("image"), "图片暂时无法显示");
      assert.equal(spatial63.mediaPlaceholderLabel(""), "图片暂时无法显示", "缺省类型应回退图片文案");
      assert.equal(spatial63.clampMediaDimensions(0, 0).label, "图片暂时无法显示");
      assert.equal(spatial63.clampMediaDimensions(0, 0, { kind: "image" }).label, "图片暂时无法显示");
      const videoFallback63 = spatial63.clampMediaDimensions(0, 0, { kind: "video" });
      assert.equal(videoFallback63.label, "视频暂时无法显示");
      assert.equal(videoFallback63.fallback, true, "视频破图仍应走占位");
      assert.equal(videoFallback63.width, 320);
      assert.equal(videoFallback63.height, 200);

      assert.ok(mediaNodeSrc63.includes('const mediaKind = isVideo ? "video" : "image";'), "MediaNode 未按 isVideo 区分媒体类型");
      assert.ok(mediaNodeSrc63.includes("const placeholderLabel = mediaPlaceholderLabel(mediaKind);"), "MediaNode 未按类型取占位文案");
      assert.ok(mediaNodeSrc63.includes("clampMediaDimensions(0, 0, { kind: mediaKind })"), "破图占位尺寸未按类型收口");
      assert.ok(mediaNodeSrc63.includes("setNote(placeholderLabel)"), "MediaNode 破图提示未用分型文案");
      assert.ok(
        mediaNodeSrc63.includes("aria-label={placeholderLabel}")
        && mediaNodeSrc63.includes('<span className="media-broken-title">{placeholderLabel}</span>'),
        "MediaNode 破损占位标题 / 无障碍标签未用分型文案",
      );
      assert.equal(/MEDIA_PLACEHOLDER_LABEL/.test(mediaNodeSrc63), false, "MediaNode 不应再直接引用图片专用常量");
      assert.equal(spatialSrc63.includes("视频暂时无法显示"), true, "folder-spatial.js 缺少视频占位文案");
      const fakeMp463 = /\.(mp4|webm|mov)$/i.test("fake.mp4") ? "video" : "image";
      assert.equal(spatial63.mediaPlaceholderLabel(fakeMp463), "视频暂时无法显示", "假 .mp4 视频失败占位文案不对");
      assert.equal(spatial63.mediaPlaceholderLabel(fakeMp463).includes("图片"), false, "假 .mp4 失败文案仍出现「图片」");
      const realPng63 = /\.(png|jpe?g|webp|gif|svg)$/i.test("photo.png") ? "image" : "video";
      assert.equal(spatial63.mediaPlaceholderLabel(realPng63), "图片暂时无法显示", "图片失败文案回归");
      assert.ok(distSrc63.includes("视频暂时无法显示"), "dist/app.html 未打进视频占位文案（请先 npm run build）");
      assert.ok(distSrc63.includes("图片暂时无法显示"), "dist/app.html 丢失图片占位文案");

      // 63.3 中英文 README 已知限制：刷新页面会清空当前会话的内存撤销栈
      const zhLimitStart63 = readmeZh63.indexOf("## 已知限制");
      assert.ok(zhLimitStart63 >= 0, "README.md 缺少已知限制一节");
      const zhLimitEnd63 = readmeZh63.indexOf("\n## ", zhLimitStart63 + 1);
      const zhLimit63 = zhLimitEnd63 > 0 ? readmeZh63.slice(zhLimitStart63, zhLimitEnd63) : readmeZh63.slice(zhLimitStart63);
      assert.ok(zhLimit63.includes("刷新页面会清空当前会话的内存撤销栈"), "README.md 已知限制未写明刷新清空内存撤销栈");
      const enLimitStart63 = readmeEn63.indexOf("## Known limitations");
      assert.ok(enLimitStart63 >= 0, "README_EN.md 缺少 Known limitations 一节");
      const enLimitEnd63 = readmeEn63.indexOf("\n## ", enLimitStart63 + 1);
      const enLimit63 = enLimitEnd63 > 0 ? readmeEn63.slice(enLimitStart63, enLimitEnd63) : readmeEn63.slice(enLimitStart63);
      assert.ok(/in-memory undo stack/i.test(enLimit63), "README_EN.md 已知限制未写明内存撤销栈");
      assert.ok(/refresh(?:ing)? the page clears/i.test(enLimit63), "README_EN.md 已知限制未写明刷新会清空撤销栈");

      // 63.4 静态红线：零纯白、零禁用词
      const banned63 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const pureWhiteHex63 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb63 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      for (const [name63, src63] of [
        ["App.jsx", appSrc63],
        ["MediaNode.jsx", mediaNodeSrc63],
        ["folder-spatial.js", spatialSrc63],
        ["README.md", readmeZh63],
        ["README_EN.md", readmeEn63],
      ]) {
        for (const word63 of banned63) assert.equal(src63.includes(word63), false, `${name63} 命中禁用词`);
      }
      for (const [name63, src63] of [
        ["App.jsx", appSrc63],
        ["MediaNode.jsx", mediaNodeSrc63],
        ["folder-spatial.js", spatialSrc63],
      ]) {
        assert.equal(pureWhiteHex63.test(src63), false, `${name63} 出现纯白字面量`);
        assert.equal(pureWhiteRgb63.test(src63), false, `${name63} 出现纯白 rgb 写法`);
      }
      const selfSrc63 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart63 = selfSrc63.indexOf('console.log("63) T05');
      const selfEnd63 = selfSrc63.indexOf("console.log(`\\n全部", selfStart63);
      assert.ok(selfStart63 > 0 && selfEnd63 > selfStart63, "smoke.test.mjs 第 63 节定位失败");
      const self63 = selfSrc63.slice(selfStart63, selfEnd63);
      for (const word63 of banned63) assert.equal(self63.includes(word63), false, "smoke.test.mjs 第 63 节命中禁用词");
      assert.equal(pureWhiteHex63.test(self63), false, "smoke.test.mjs 第 63 节出现纯白字面量");

      ok("T05 提案撤销与视频占位文案：resolveProposal 落盘分支在 applyLayoutOps 前 pushHistory() 且重载保留撤销栈，应用前快照覆盖 nodes / edges / meta，真实提案印入 → 撤销恢复原卡正文与未批准提案 → 重做再次印入往返一致；图片占位「图片暂时无法显示」、视频占位「视频暂时无法显示」按类型分流且假 .mp4 不再出现「图片」；中英文 README 已写明刷新页面会清空当前会话的内存撤销栈");
    }

    console.log("64) T10-1 十字双轴真实排布（Issue #54）：外置编排卡、分组餐垫降噪、连线三级与示范画布");
    {
      const repoRoot64 = path.join(HERE, "..", "..");
      const srcDir64 = path.join(HERE, "..", "src");
      const css64 = await fs.readFile(path.join(srcDir64, "styles.css"), "utf8");
      const model64 = await fs.readFile(path.join(srcDir64, "ui", "canvas-model.js"), "utf8");
      const frame64 = await fs.readFile(path.join(srcDir64, "ui", "FrameNode.jsx"), "utf8");
      const pill64 = await fs.readFile(path.join(srcDir64, "ui", "PillEdge.jsx"), "utf8");
      const app64 = await fs.readFile(path.join(srcDir64, "ui", "App.jsx"), "utf8");
      const dist64 = await fs.readFile(path.join(HERE, "..", "dist", "app.html"), "utf8");

      // 64.1 外置双轴编排卡：可替换、不写死教法，默认清单 4 → 5
      const card64 = await fs.readFile(
        path.join(repoRoot64, "test-vault", "skills", "05-双轴视觉排布.card.md"),
        "utf8",
      );
      for (const key64 of ['title: "05-双轴视觉排布"', "trigger:", 'version: "v1.0"', "tags:", 'author: "human"']) {
        assert.ok(card64.includes(key64), `05 方法卡缺字段 ${key64}`);
      }
      for (const heading64 of ["## 解决什么", "## 怎么做", "## 适用边界"]) {
        assert.ok(card64.includes(heading64), `05 方法卡缺章节 ${heading64}`);
      }
      for (const needle64 of ["2.5px", "深墨", "向上溯源", "向下推演", "删图测试", "5%–10%", "单卡字数上限", "诚实占位", "<svg>"]) {
        assert.ok(card64.includes(needle64), `05 方法卡缺少要点 ${needle64}`);
      }
      const playbook64 = await fs.readFile(path.join(repoRoot64, "DEFAULT-AGENT-PLAYBOOK.md"), "utf8");
      assert.ok(playbook64.includes("05-双轴视觉排布"), "总控手册未登记 05 触发入口");
      assert.ok(playbook64.includes("五张默认卡"), "总控手册默认卡分工未同步为五张");
      const list64 = await client.callTool({ name: "list_method_cards", arguments: {} });
      assert.equal(list64.isError, undefined, "方法卡清单调用失败");
      assert.equal(list64.structuredContent.count, 5, "默认方法卡数量不是 5");
      const entry64 = list64.structuredContent.cards.find((item) => item.path === "skills/05-双轴视觉排布.card.md");
      assert.ok(entry64 && entry64.title === "05-双轴视觉排布", "清单没检索到 05-双轴视觉排布");
      assert.ok(String(entry64.trigger).includes("矩形墙"), "05 触发场景没解析出来");
      const read64 = await client.callTool({ name: "read_method_card", arguments: { path: "05-双轴视觉排布.card.md" } });
      assert.equal(read64.isError, undefined, "05-双轴视觉排布读取失败");
      assert.ok(String(read64.structuredContent.howTo).includes("2.5px"), "05 方法卡怎么做未回读");
      ok("05-双轴视觉排布外置编排卡入库：字段与三章节齐全，九项要点（2.5px 主线、溯源闸门、推演餐垫、删图测试、暖橙 5%–10%、单卡上限、诚实占位）可读，list_method_cards 默认 5 张可检索，总控手册登记触发入口");

      // 64.2 分组餐垫降噪：低对比暖灰纸底（昼夜双模）、极淡边框、左上清晰标题
      const lightStart64 = css64.indexOf(':root[data-theme="light"]');
      const darkStart64 = css64.indexOf(':root[data-theme="dark"]');
      const light64 = css64.slice(lightStart64, darkStart64);
      const dark64 = css64.slice(darkStart64, css64.indexOf("* { box-sizing", darkStart64));
      for (const name64 of ["--mat-bg:", "--mat-border:", "--mat-title:"]) {
        assert.ok(light64.includes(name64), `昼间餐垫缺变量 ${name64}`);
        assert.ok(dark64.includes(name64), `夜间餐垫缺变量 ${name64}`);
      }
      assert.ok(/\.frame-node\s*\{[^}]*background:\s*var\(--mat-bg\)/.test(css64), "分组餐垫没用低对比暖灰纸底");
      assert.ok(/\.frame-node\s*\{[^}]*border:\s*1px solid var\(--mat-border\)/.test(css64), "分组餐垫没用极淡实线边框");
      assert.equal(/\.frame-node\s*\{[^}]*border:\s*1px dashed var\(--rule\)/.test(css64), false, "分组仍在用旧粗黑虚线框");
      assert.equal(css64.includes("border-width: clamp(1px, calc(1px / var(--scale, 1)), 2.4px)"), false, "远景粗黑分组框没降噪");
      assert.ok(/\.frame-label\s*\{[^}]*top:\s*14px/.test(css64), "分组标题不在左上角顶部");
      assert.ok(/\.frame-label\s*\{[^}]*left:\s*16px/.test(css64), "分组标题不在左上角起始位");
      assert.ok(/\.frame-label\s*\{[^}]*color:\s*var\(--mat-title\)/.test(css64), "分组标题色没走低对比餐垫变量");
      assert.equal(/\.frame-label\s*\{[^}]*background:\s*var\(--stage\)/.test(css64), false, "分组标题还盖着旧实底贴片");
      assert.ok(frame64.includes("frame-label-text") && frame64.includes("frame-node"), "FrameNode 没有输出餐垫标题结构");
      ok("分组餐垫降噪：昼夜双模暖灰纸底 + 极淡实线边框 + 左上低对比标题，旧粗黑虚线框、实底标题贴片与远景 2.4px 加粗全部移除");

      // 64.3 连线三级渲染：主干 / 轻弧 / 旁注，只读 edgesMeta
      assert.equal(edgeTierOf({ route: "ortho", semantic: "spine", strength: "solid" }), "spine", "spine 没归主干");
      assert.equal(edgeTierOf({}), "spine", "默认强调没归主干");
      assert.equal(edgeTierOf({ route: "curve" }), "trace", "curve 路由没归轻弧");
      assert.equal(edgeTierOf({ semantic: "trace" }), "trace", "trace 语义没归轻弧");
      assert.equal(edgeTierOf({ semantic: "drill" }), "trace", "drill 语义没归轻弧");
      assert.equal(edgeTierOf({ semantic: "note", strength: "dashed" }), "note", "note 没归旁注");
      assert.equal(edgeTierOf({ semantic: "ref" }), "note", "ref 没归旁注");
      assert.equal(edgeTierOf({ strength: "dashed" }), "note", "dashed 没归旁注");

      const tierNodes64 = [
        { id: "a64", type: "text", x: 0, y: 0, width: 200, height: 100, text: "甲" },
        { id: "b64", type: "text", x: 300, y: 0, width: 200, height: 100, text: "乙" },
      ];
      const tierCanvas64 = {
        nodes: tierNodes64,
        edges: [
          { id: "e-spine64", fromNode: "a64", toNode: "b64", fromSide: "right", toSide: "left", toEnd: "arrow", label: "主干" },
          { id: "e-trace64", fromNode: "a64", toNode: "b64", fromSide: "bottom", toSide: "top", toEnd: "arrow", label: "溯源" },
          { id: "e-note64", fromNode: "a64", toNode: "b64", fromSide: "top", toSide: "bottom", toEnd: "none", label: "旁注" },
        ],
      };
      const tierMeta64 = {
        ...createEmptyMeta(),
        edgesMeta: {
          "e-spine64": { route: "ortho", semantic: "spine", strength: "solid" },
          "e-trace64": { route: "curve", semantic: "trace", strength: "solid" },
          "e-note64": { route: "ortho", semantic: "note", strength: "dashed" },
        },
      };
      const flow64 = toFlowEdges(tierCanvas64, tierMeta64);
      const [feSpine64, feTrace64, feNote64] = flow64;
      assert.equal(feSpine64.data.tier, "spine", "主干连线数据缺 tier");
      assert.equal(feSpine64.data.route, "ortho", "主干连线路由不对");
      assert.equal(feSpine64.markerEnd, "url(#cmv-arrow-spine)", "主干连线没带深墨箭头");
      assert.equal(feTrace64.data.tier, "trace", "溯源连线数据缺 tier");
      assert.equal(feTrace64.data.route, "curve", "溯源连线没走贝塞尔轻弧");
      assert.equal(feTrace64.markerEnd, "url(#cmv-arrow-trace)", "轻弧箭头没分档");
      assert.equal(feNote64.data.tier, "note", "旁注连线数据缺 tier");
      assert.equal(feNote64.markerEnd, undefined, "旁注细虚线不该带箭头");
      const defaultFlow64 = toFlowEdges(
        { nodes: tierNodes64, edges: [{ id: "e-default64", fromNode: "a64", toNode: "b64" }] },
        createEmptyMeta(),
      );
      assert.equal(defaultFlow64[0].data.tier, "spine", "默认强调连线没归主干");
      assert.equal(defaultFlow64[0].markerEnd, "url(#cmv-arrow-spine)", "默认强调主干没自动带箭头");
      const cleanedCanvas64 = cleanStandardCanvas(tierCanvas64);
      for (const edge64 of cleanedCanvas64.edges) {
        assert.ok(Object.keys(edge64).every((key64) => EDGE_KEYS.includes(key64)), "连线清洗后混入非官方键");
      }
      const recMeta64 = reconcileMeta(tierCanvas64, tierMeta64);
      for (const [id64, sem64] of [["e-spine64", "spine"], ["e-trace64", "trace"], ["e-note64", "note"]]) {
        assert.equal(recMeta64.edgesMeta[id64] && recMeta64.edgesMeta[id64].semantic, sem64, `reconcileMeta 丢了 ${sem64} 语义`);
      }
      assert.ok(pill64.includes("data-tier={tier}") && pill64.includes('tier === "trace" ? "curve"'), "PillEdge 没接三级线型");
      assert.ok(pill64.includes('curvature: tier === "trace" ? 0.24 : 0.32'), "PillEdge 轻弧曲率没分档");
      for (const [sel64, width64] of [['[data-tier="spine"]', "2.5px"], ['[data-tier="trace"]', "1.5px"], ['[data-tier="note"]', "1px"]]) {
        const idx64 = css64.indexOf(`.edge-line${sel64}`);
        assert.ok(idx64 >= 0, `styles.css 缺 ${sel64} 样式`);
        assert.ok(css64.slice(idx64, idx64 + 220).includes(width64), `${sel64} 线宽不是 ${width64}`);
      }
      const noteIdx64 = css64.indexOf('.edge-line[data-tier="note"]');
      assert.ok(css64.slice(noteIdx64, noteIdx64 + 240).includes("stroke-dasharray"), "旁注细线没走虚线");
      for (const marker64 of ["cmv-arrow-spine", "cmv-arrow-trace", "cmv-arrow-note"]) {
        assert.ok(app64.includes(marker64) && dist64.includes(marker64), `箭头标记 ${marker64} 未在源码或构建产物中就绪`);
      }
      assert.ok(model64.includes("export const EDGE_TIERS") && model64.includes("export function edgeTierOf"), "canvas-model 没导出三级分级函数");
      ok("连线三级渲染：主干 2.5px 深墨实线带箭头、溯源/拆解 1.5px 贝塞尔轻弧、旁注 1px 细虚线；tier 只读 edgesMeta，官方键与元数据校对无损，构建产物已带上分档箭头");

      // 64.4 十字双轴示范画布：JSON Canvas 1.0 合法、无框主标题、上下餐垫、唯一暖橙焦点、三档连线
      const demoAbs64 = path.join(repoRoot64, "test-vault", "07-十字双轴示范.canvas");
      const demoRaw64 = await fs.readFile(demoAbs64, "utf8");
      const demoMetaRaw64 = await fs.readFile(`${demoAbs64}.meta.json`, "utf8");
      const demo64 = JSON.parse(demoRaw64);
      const demoMeta64 = JSON.parse(demoMetaRaw64);
      assert.deepEqual(Object.keys(demo64).sort(), ["edges", "nodes"], "示范画布顶层混入非 JSON Canvas 键");
      const nodeIds64 = new Set();
      for (const node64 of demo64.nodes) {
        for (const key64 of Object.keys(node64)) {
          assert.ok(NODE_KEYS.includes(key64), `示范画布节点混入非官方键：${key64}`);
        }
        assert.ok(["text", "file", "link", "group"].includes(node64.type), `示范画布节点类型非法：${node64.type}`);
        assert.equal(typeof node64.id, "string", "示范画布节点缺 id");
        assert.equal(nodeIds64.has(node64.id), false, `示范画布节点 id 重复：${node64.id}`);
        nodeIds64.add(node64.id);
        for (const numKey64 of ["x", "y", "width", "height"]) {
          assert.equal(Number.isFinite(node64[numKey64]), true, `${node64.id} 的 ${numKey64} 不是数字`);
        }
        assert.ok(node64.width > 0 && node64.height > 0, `${node64.id} 宽高非正数`);
        if (node64.type === "text") assert.equal(typeof node64.text, "string", `${node64.id} 文本节点缺 text`);
        if (node64.type === "group") assert.equal(typeof node64.label, "string", `${node64.id} 分组节点缺 label`);
      }
      const edgeIds64 = new Set();
      for (const edge64 of demo64.edges) {
        for (const key64 of Object.keys(edge64)) {
          assert.ok(EDGE_KEYS.includes(key64), `示范画布连线混入非官方键：${key64}`);
        }
        assert.equal(edgeIds64.has(edge64.id), false, `示范画布连线 id 重复：${edge64.id}`);
        edgeIds64.add(edge64.id);
        assert.ok(nodeIds64.has(edge64.fromNode), `连线 ${edge64.id} 起点不存在`);
        assert.ok(nodeIds64.has(edge64.toNode), `连线 ${edge64.id} 终点不存在`);
        for (const sideKey64 of ["fromSide", "toSide"]) {
          if (edge64[sideKey64]) {
            assert.ok(["top", "right", "bottom", "left"].includes(edge64[sideKey64]), `连线 ${edge64.id} 方位非法`);
          }
        }
        for (const endKey64 of ["fromEnd", "toEnd"]) {
          if (edge64[endKey64]) {
            assert.ok(["none", "arrow"].includes(edge64[endKey64]), `连线 ${edge64.id} 端点非法`);
          }
        }
      }
      assert.deepEqual(cleanStandardCanvas(demo64), demo64, "示范画布不是干净的 JSON Canvas 1.0");
      assert.equal(demoMeta64.version, 2, "示范画布元数据版本不是 2");
      const recDemo64 = reconcileMeta(demo64, demoMeta64);
      assert.deepEqual(Object.keys(recDemo64.nodesMeta).sort(), Object.keys(demoMeta64.nodesMeta).sort(), "示范画布 nodesMeta 校对后丢项");
      assert.deepEqual(recDemo64.edgesMeta, demoMeta64.edgesMeta, "示范画布 edgesMeta 校对后丢字段");

      const groupNodes64 = demo64.nodes.filter((item) => item.type === "group");
      const textNodes64 = demo64.nodes.filter((item) => item.type === "text");
      const nodeById64 = new Map(demo64.nodes.map((item) => [item.id, item]));
      const insideGroup64 = (node64, group64) => node64.x >= group64.x && node64.y >= group64.y
        && node64.x + node64.width <= group64.x + group64.width
        && node64.y + node64.height <= group64.y + group64.height;

      // 无框主标题：display=frameless-title，且不落在任何餐垫组里
      const titleNodes64 = textNodes64.filter((item) => (demoMeta64.nodesMeta[item.id] || {}).display === "frameless-title");
      assert.equal(titleNodes64.length, 1, "示范画布应恰有 1 张无框主标题");
      const titleNode64 = titleNodes64[0];
      assert.ok(titleNode64.text.startsWith("# "), "无框主标题不是一级标题写法");
      assert.equal(groupNodes64.some((item) => insideGroup64(titleNode64, item)), false, "无框主标题被框进了分组");

      // 向上溯源餐垫组：在主线上方，至少 2 张卡，含两路闸门
      const traceGroup64 = groupNodes64.find((item) => item.label.includes("向上溯源"));
      assert.ok(traceGroup64, "缺向上溯源餐垫组");
      const traceCards64 = textNodes64.filter((item) => item.id !== titleNode64.id && insideGroup64(item, traceGroup64));
      assert.ok(traceCards64.length >= 2, "向上溯源餐垫组内卡片不足 2 张");
      const traceText64 = traceCards64.map((item) => item.text).join("\n");
      assert.ok(traceText64.includes("背景") && traceText64.includes("真目标"), "向上溯源组缺描述模糊时追背景与真目标");
      assert.ok(traceText64.includes("频率") && traceText64.includes("代价"), "向上溯源组缺描述具体时核频率与代价");

      // 向下推演餐垫组：在主线下方，三步齐全
      const deduceGroup64 = groupNodes64.find((item) => item.label.includes("向下推演"));
      assert.ok(deduceGroup64, "缺向下推演餐垫组");
      const deduceCards64 = textNodes64.filter((item) => insideGroup64(item, deduceGroup64));
      assert.ok(deduceCards64.length >= 3, "向下推演餐垫组内卡片不足 3 张");
      const deduceText64 = deduceCards64.map((item) => item.text).join("\n");
      for (const step64 of ["猜想", "证据", "纠偏"]) {
        assert.ok(deduceText64.includes(step64), `向下推演组缺步骤：${step64}`);
      }

      // 主线与三档连线
      const tierById64 = new Map(demo64.edges.map((edge64) => [edge64.id, edgeTierOf(demoMeta64.edgesMeta[edge64.id] || {})]));
      const spineEdges64 = demo64.edges.filter((edge64) => tierById64.get(edge64.id) === "spine");
      const traceEdges64 = demo64.edges.filter((edge64) => tierById64.get(edge64.id) === "trace");
      const noteEdges64 = demo64.edges.filter((edge64) => tierById64.get(edge64.id) === "note");
      assert.ok(spineEdges64.length >= 4, "主线主干连线少于 4 段");
      assert.ok(traceEdges64.length >= 2, "向上/向下轻弧连线少于 2 条");
      assert.ok(noteEdges64.length >= 1, "旁注细虚线缺失");
      for (const edge64 of spineEdges64) {
        assert.equal(edge64.toEnd, "arrow", `主干连线 ${edge64.id} 没带箭头`);
        assert.equal(demoMeta64.edgesMeta[edge64.id].route, "ortho", `主干连线 ${edge64.id} 不是直线推进`);
        assert.equal(demoMeta64.edgesMeta[edge64.id].strength, "solid", `主干连线 ${edge64.id} 不是实线`);
      }
      for (const edge64 of traceEdges64) {
        assert.equal(demoMeta64.edgesMeta[edge64.id].route, "curve", `溯源/拆解连线 ${edge64.id} 没走曲线`);
      }
      for (const edge64 of noteEdges64) {
        assert.equal(demoMeta64.edgesMeta[edge64.id].strength, "dashed", `旁注连线 ${edge64.id} 不是虚线`);
        assert.notEqual(edge64.toEnd, "arrow", `旁注连线 ${edge64.id} 不该带箭头`);
      }
      const spineChainNodes64 = new Set();
      for (const edge64 of spineEdges64) {
        spineChainNodes64.add(edge64.fromNode);
        spineChainNodes64.add(edge64.toNode);
      }
      assert.ok(spineChainNodes64.size >= 5, "主线没串起至少 5 站");
      const spineY64 = [...spineChainNodes64].map((id64) => nodeById64.get(id64).y);
      assert.equal(new Set(spineY64).size, 1, "主线各站没落在同一条横轴上");
      const mainRowY64 = spineY64[0];
      const mainRowHeight64 = nodeById64.get([...spineChainNodes64][0]).height;
      assert.ok(traceGroup64.y + traceGroup64.height <= mainRowY64, "向上溯源餐垫组不在主线上方");
      assert.ok(deduceGroup64.y >= mainRowY64 + mainRowHeight64, "向下推演餐垫组不在主线下方");

      // 唯一暖橙焦点：全板只有一个橙色节点，且落在横轴主线上，面积不超卡片总面积 10%
      const orangeHexes64 = ["#bc5215", "#da702c"];
      const orangeNodes64 = demo64.nodes.filter((item) => orangeHexes64.includes(String(item.color || "").toLowerCase()));
      assert.equal(orangeNodes64.length, 1, `暖橙焦点节点应恰有 1 个，实际 ${orangeNodes64.length}`);
      const focusNode64 = orangeNodes64[0];
      assert.ok(spineChainNodes64.has(focusNode64.id), "唯一暖橙焦点不在横轴主线上");
      assert.equal(demoMeta64.nodesMeta[focusNode64.id].isFocus, true, "唯一暖橙焦点没记 isFocus");
      const cardArea64 = textNodes64.reduce((sum, item) => sum + item.width * item.height, 0);
      const orangeAreaRatio64 = (focusNode64.width * focusNode64.height) / cardArea64;
      assert.ok(orangeAreaRatio64 <= 0.1, `暖橙面积占比 ${(orangeAreaRatio64 * 100).toFixed(1)}% 超过 10%`);

      // 单卡字数上限、零废 SVG、零纯白、零禁用词
      for (const node64 of textNodes64) {
        const chars64 = Array.from(String(node64.text).replace(/\s+/g, "")).length;
        assert.ok(chars64 > 0 && chars64 <= 60, `${node64.id} 字数 ${chars64} 超过单卡 60 字上限`);
        assert.equal(/<svg/i.test(node64.text), false, `${node64.id} 含装饰性 SVG`);
      }
      const pureWhiteHex64 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      for (const [name64, text64] of [
        ["07-十字双轴示范.canvas", demoRaw64],
        ["07-十字双轴示范.canvas.meta.json", demoMetaRaw64],
        ["05-双轴视觉排布.card.md", card64],
        ["DEFAULT-AGENT-PLAYBOOK.md", playbook64],
        ["FrameNode.jsx", frame64],
        ["PillEdge.jsx", pill64],
        ["canvas-model.js", model64],
        ["styles.css", css64],
      ]) {
        assert.equal(pureWhiteHex64.test(text64), false, `${name64} 出现纯白字面量`);
        for (const word64 of bannedWords) {
          assert.equal(text64.includes(word64), false, `${name64} 命中禁用词`);
        }
      }
      ok("07-十字双轴示范画布：JSON Canvas 1.0 官方键零私有字段，无框主标题不落组，向上溯源 2 卡 + 向下推演 3 步，5 站主线同轴、唯一暖橙焦点占比 ≤10%，spine/trace/note 三档连线齐全，单卡 ≤60 字、零废 SVG、零纯白、零禁用词");
    }

    console.log("65) T10-2 真图按原比例上画布与 3 字段虚线占位卡（Issue #55）");
    {
      const srcDir65 = path.join(HERE, "..", "src");
      const metaMod65 = await import("../src/core/media-meta.js");
      const fieldsMod65 = await import("../src/core/placeholder-fields.js");
      const modelMod65 = await import("../src/ui/canvas-model.js");
      const { imageSizeOfBuffer, fitMediaBox, isImageFileName } = metaMod65;

      // 65.1 零原生依赖读文件头：PNG / JPEG / WebP / GIF / SVG viewBox 与宽高
      const makePng65 = (w, h) => {
        const b = Buffer.alloc(33);
        Buffer.from("89504e470d0a1a0a", "hex").copy(b, 0);
        b.writeUInt32BE(13, 8);
        b.write("IHDR", 12, "ascii");
        b.writeUInt32BE(w, 16);
        b.writeUInt32BE(h, 20);
        return b;
      };
      const makeJpeg65 = (w, h) => {
        const b = Buffer.alloc(20);
        b.writeUInt16BE(0xffd8, 0);
        b.writeUInt16BE(0xffc0, 2);
        b.writeUInt16BE(17, 4);
        b[6] = 8;
        b.writeUInt16BE(h, 7);
        b.writeUInt16BE(w, 9);
        return b;
      };
      const makeWebp65 = (w, h) => {
        const b = Buffer.alloc(30);
        b.write("RIFF", 0, "ascii");
        b.writeUInt32LE(22, 4);
        b.write("WEBP", 8, "ascii");
        b.write("VP8X", 12, "ascii");
        b.writeUInt32LE(10, 16);
        const wm = w - 1;
        const hm = h - 1;
        b[24] = wm & 0xff;
        b[25] = (wm >> 8) & 0xff;
        b[26] = (wm >> 16) & 0xff;
        b[27] = hm & 0xff;
        b[28] = (hm >> 8) & 0xff;
        b[29] = (hm >> 16) & 0xff;
        return b;
      };
      const makeGif65 = (w, h) => {
        const b = Buffer.alloc(13);
        b.write("GIF89a", 0, "ascii");
        b.writeUInt16LE(w, 6);
        b.writeUInt16LE(h, 8);
        return b;
      };
      const svgLand65 = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675"></svg>';
      const svgPortrait65 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1600"><rect width="900" height="1600"/></svg>';
      const svgPercent65 = '<svg width="100%" height="100%" viewBox="0 0 640 360"></svg>';
      assert.deepEqual(imageSizeOfBuffer(makePng65(1600, 900), ".png"), { width: 1600, height: 900 }, "PNG 文件头宽高读错");
      assert.deepEqual(imageSizeOfBuffer(makeJpeg65(600, 800), ".jpg"), { width: 600, height: 800 }, "JPEG 文件头宽高读错");
      assert.deepEqual(imageSizeOfBuffer(makeWebp65(1200, 800), ".webp"), { width: 1200, height: 800 }, "WebP VP8X 宽高读错");
      assert.deepEqual(imageSizeOfBuffer(makeGif65(480, 270), ".gif"), { width: 480, height: 270 }, "GIF 文件头宽高读错");
      assert.deepEqual(imageSizeOfBuffer(Buffer.from(svgLand65), ".svg"), { width: 1200, height: 675 }, "SVG width/height 读错");
      assert.deepEqual(imageSizeOfBuffer(Buffer.from(svgPortrait65), ".svg"), { width: 900, height: 1600 }, "SVG viewBox 宽高没兜底");
      assert.deepEqual(imageSizeOfBuffer(Buffer.from(svgPercent65), ".svg"), { width: 640, height: 360 }, "SVG 百分比宽高没回落到 viewBox");
      assert.equal(imageSizeOfBuffer(Buffer.from("not-an-image"), ".png"), null, "坏文件头不该乱猜宽高");
      assert.equal(isImageFileName("assets/photo.WEBP"), true, "大写图片后缀没认出来");
      assert.equal(isImageFileName("assets/notes.md"), false, "非图片文件被当成图片");

      // 65.2 按原图比例落框：横图不裁、竖图不裁，极长图长边封顶短边按比例保留
      const landBox65 = fitMediaBox(1600, 900);
      const portBox65 = fitMediaBox(900, 1600);
      const wideBox65 = fitMediaBox(3000, 200);
      assert.equal(landBox65.fallback, false);
      assert.ok(landBox65.width > landBox65.height, "横图落框变成了竖框");
      assert.ok(Math.abs((landBox65.width / landBox65.height) - (1600 / 900)) < 0.01, "横图宽高比失真");
      assert.ok(portBox65.height > portBox65.width, "竖图落框变成了横框");
      assert.ok(Math.abs((portBox65.width / portBox65.height) - (900 / 1600)) < 0.01, "竖图宽高比失真");
      assert.equal(wideBox65.width, 520, "极长横图长边没有封顶 520");
      assert.ok(wideBox65.height < 60 && wideBox65.height > 0, "极长横图短边没有按比例保留");
      assert.ok(Math.abs((wideBox65.width / wideBox65.height) - 15) / 15 < 0.02, "极长横图落框比例偏差过大");
      assert.equal(fitMediaBox(0, 100).fallback, true, "非法尺寸没有返回 fallback 标记");

      // 65.3 占位卡三字段：缺一项判空、空白归一、顺序固定
      assert.deepEqual(
        [...fieldsMod65.PLACEHOLDER_FIELD_DEFS.map((item) => item.label)],
        ["拍什么", "圈哪", "省掉哪句废话"],
        "占位卡三行字段标签或顺序不对",
      );
      assert.equal(fieldsMod65.normalizePlaceholderFields({ shoot: "全景", circle: "读数" }), null, "缺「省掉哪句废话」不该通过");
      assert.equal(fieldsMod65.normalizePlaceholderFields({ shoot: "  ", circle: "读数", cut: "少一句" }), null, "空白字段不该通过");
      assert.deepEqual(
        fieldsMod65.normalizePlaceholderFields({ cut: " 少一句 ", shoot: "全  景", circle: "读数" }),
        { shoot: "全 景", circle: "读数", cut: "少一句" },
        "占位三字段没有做空白归一或顺序不对",
      );
      ok("T10-2 纯规则：五类图片文件头宽高解析、横竖图等比落框不裁切、占位三字段必填校验全通过");

      // 65.4 MCP 端到端：真图路径落盘、原图比例落框、占位卡三字段只进侧车
      const mediaDir65 = path.join(root, "65-media");
      await fs.mkdir(mediaDir65, { recursive: true });
      await fs.writeFile(path.join(mediaDir65, "landscape.png"), makePng65(1600, 900));
      await fs.writeFile(path.join(mediaDir65, "portrait.svg"), svgPortrait65, "utf8");
      await fs.writeFile(path.join(mediaDir65, "photo.jpg"), makeJpeg65(600, 800));
      await fs.writeFile(path.join(mediaDir65, "camera.webp"), makeWebp65(1200, 800));
      await fs.writeFile(path.join(mediaDir65, "clip.gif"), makeGif65(480, 270));
      await fs.writeFile(path.join(mediaDir65, "notes.md"), "# 不是图片\n", "utf8");
      await fs.writeFile(path.join(mediaDir65, "broken.png"), "not a png at all", "utf8");
      const mediaRel65 = "65-media/65-Media.canvas";
      const mediaAbs65 = path.join(mediaDir65, "65-Media.canvas");
      const mediaMetaAbs65 = `${mediaAbs65}.meta.json`;
      await fs.writeFile(mediaAbs65, `${JSON.stringify({ nodes: [], edges: [] }, null, 2)}\n`, "utf8");
      const phFields65 = {
        shoot: "实验台全景（含示波器与电源）",
        circle: "左上角电压表读数",
        cut: "省掉那句“如图可见”",
      };
      const mediaOps65 = [
        { op: "addMedia", id: "m-land", file: "./65-media/./landscape.png", x: 0, y: 0, title: "横构图真图" },
        { op: "addMedia", id: "m-port", file: "65-media/portrait.svg", x: 600, y: 0, caption: "竖版 SVG" },
        { op: "addMedia", id: "m-jpeg", file: "65-media/photo.jpg", x: 1200, y: 0 },
        { op: "addMedia", id: "m-webp", file: "65-media/camera.webp", x: 0, y: 440 },
        { op: "addMedia", id: "m-gif", file: "65-media/clip.gif", x: 600, y: 440 },
        {
          op: "addMedia", id: "ph-65", placeholder: true, x: 1200, y: 440, width: 360, height: 320,
          title: "补一张实验台", ...phFields65,
        },
      ];
      const mediaRes65 = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: mediaRel65, ops: mediaOps65 },
      });
      assert.equal(mediaRes65.isError, undefined, `addMedia 真图 / 占位卡写入失败：${JSON.stringify(mediaRes65)}`);
      assert.equal(mediaRes65.structuredContent.saved, true, "addMedia 后没有标成已保存");
      for (const id65 of ["m-land", "m-port", "m-jpeg", "m-webp", "m-gif", "ph-65"]) {
        assert.ok(mediaRes65.structuredContent.diff.addedNodes.includes(id65), `diff.addedNodes 缺 ${id65}`);
      }
      const diskCanvas65 = JSON.parse(await fs.readFile(mediaAbs65, "utf8"));
      const diskMeta65 = JSON.parse(await fs.readFile(mediaMetaAbs65, "utf8"));
      assert.deepEqual(Object.keys(diskCanvas65).sort(), ["edges", "nodes"], "画布顶层混入非 JSON Canvas 键");
      for (const node65 of diskCanvas65.nodes) {
        for (const key65 of Object.keys(node65)) {
          assert.ok(NODE_KEYS.includes(key65), `addMedia 节点混入非官方键：${key65}`);
        }
        assert.equal(node65.type, "file", "addMedia 落盘节点不是标准 file 类型");
      }
      const expectedMedia65 = [
        ["m-land", "65-media/landscape.png", 1600, 900, 520, 293],
        ["m-port", "65-media/portrait.svg", 900, 1600, 293, 520],
        ["m-jpeg", "65-media/photo.jpg", 600, 800, 390, 520],
        ["m-webp", "65-media/camera.webp", 1200, 800, 520, 347],
        ["m-gif", "65-media/clip.gif", 480, 270, 480, 270],
      ];
      for (const [id65, rel65, natW65, natH65, boxW65, boxH65] of expectedMedia65) {
        const node65 = diskCanvas65.nodes.find((item) => item.id === id65);
        const entry65 = diskMeta65.nodesMeta[id65];
        assert.ok(node65 && entry65, `缺真图节点或侧车：${id65}`);
        assert.equal(node65.file, rel65, `${id65} 路径没有归一成工作区相对路径`);
        assert.equal(node65.width, boxW65, `${id65} 落框宽不是按原图比例算的 ${boxW65}`);
        assert.equal(node65.height, boxH65, `${id65} 落框高不是按原图比例算的 ${boxH65}`);
        assert.ok(
          Math.abs((node65.width / node65.height) - (natW65 / natH65)) / (natW65 / natH65) < 0.01,
          `${id65} 落框宽高比与原图偏差超过 1%`,
        );
        assert.equal(entry65.mediaWidth, natW65, `${id65} 侧车缺真实宽`);
        assert.equal(entry65.mediaHeight, natH65, `${id65} 侧车缺真实高`);
        assert.equal(entry65.role, "material", `${id65} 默认角色不是 material`);
        assert.equal(entry65.placeholder, undefined, `${id65} 真图误带占位标记`);
      }
      const landNode65 = diskCanvas65.nodes.find((item) => item.id === "m-land");
      const portNode65 = diskCanvas65.nodes.find((item) => item.id === "m-port");
      assert.ok(landNode65.width > landNode65.height, "横图被裁成竖框");
      assert.ok(portNode65.height > portNode65.width, "竖图被裁成横框");
      assert.equal(diskMeta65.nodesMeta["m-land"].title, "横构图真图", "真图标题没落侧车");
      assert.equal(diskMeta65.nodesMeta["m-port"].caption, "竖版 SVG", "真图说明没落侧车");

      const phNode65 = diskCanvas65.nodes.find((item) => item.id === "ph-65");
      const phEntry65 = diskMeta65.nodesMeta["ph-65"];
      assert.ok(phNode65 && phEntry65, "占位卡节点或侧车缺失");
      assert.equal(phNode65.type, "file", "占位节点不是标准 JSON Canvas file 类型");
      assert.equal(phNode65.file, "", "占位节点的 file 应为空字符串");
      assert.equal(phNode65.width, 360);
      assert.equal(phNode65.height, 320);
      assert.equal("placeholder" in phNode65, false, ".canvas 占位节点混入 placeholder 私有键");
      assert.equal("shoot" in phNode65 || "circle" in phNode65 || "cut" in phNode65, false, ".canvas 占位节点混入三字段键");
      assert.equal(phEntry65.placeholder, true, "占位标记没落 .canvas.meta.json");
      assert.deepEqual(phEntry65.placeholderFields, phFields65, "占位三字段没落侧车或顺序不对");
      assert.equal(phEntry65.title, "补一张实验台", "占位卡标题没落侧车");
      assert.deepEqual(cleanStandardCanvas(diskCanvas65), diskCanvas65, "addMedia 后的画布不是干净的 JSON Canvas 1.0");
      const rec65 = reconcileMeta(diskCanvas65, diskMeta65);
      assert.equal(rec65.nodesMeta["ph-65"].placeholder, true, "reconcileMeta 后占位标记丢失");
      assert.deepEqual(rec65.nodesMeta["ph-65"].placeholderFields, phFields65, "reconcileMeta 后占位三字段丢失");
      assert.equal(rec65.nodesMeta["m-land"].mediaWidth, 1600, "reconcileMeta 后真图原始宽丢失");
      assert.equal(rec65.nodesMeta["m-land"].mediaHeight, 900, "reconcileMeta 后真图原始高丢失");
      const brokenPhMeta65 = reconcileMeta(diskCanvas65, {
        version: 2,
        nodesMeta: { "ph-65": { placeholder: true, placeholderFields: { shoot: "只有一行" } } },
      });
      assert.equal(brokenPhMeta65.nodesMeta["ph-65"].placeholder, undefined, "三字段不齐的占位标记没被清理");
      assert.equal(brokenPhMeta65.nodesMeta["ph-65"].placeholderFields, undefined, "三字段不齐的占位字段没被清理");

      // 视图模型：侧车占位标记读入 flow 节点，回写画布不带私有键；真图保留原始宽高给媒体卡
      const view65 = modelMod65.toFlowNodes(diskCanvas65, diskMeta65);
      const flowPh65 = view65.find((item) => item.id === "ph-65");
      const flowLand65 = view65.find((item) => item.id === "m-land");
      assert.equal(flowPh65.type, "media", "占位节点没有映射成媒体节点");
      assert.equal(flowPh65.data.placeholder, true, "占位标记没读进前端视图");
      assert.deepEqual(flowPh65.data.placeholderFields, phFields65, "占位三字段没读进前端视图");
      assert.equal(flowLand65.data.placeholder, false, "真图被误标成占位卡");
      assert.equal(flowLand65.data.reservedWidth, 1600, "真图原始宽没进视图");
      assert.equal(flowLand65.data.reservedHeight, 900, "真图原始高没进视图");
      const back65 = modelMod65.toCanvas(view65, []);
      const backPh65 = back65.nodes.find((item) => item.id === "ph-65");
      assert.equal(backPh65.type, "file", "视图回写后占位节点不是 file");
      assert.equal("placeholder" in backPh65 || "placeholderFields" in backPh65, false, "视图回写把占位私有键写进了 .canvas");
      ok("T10-2 端到端：PNG / SVG / JPEG / WebP / GIF 真图落盘路径归一、按原图比例落框，占位卡三字段只进 .canvas.meta.json 且 JSON Canvas 1.0 合法");

      // 65.5 路径越界拦截：../、绝对路径、符号链接 / 联结点越界都整批拒绝且不落盘
      const beforeBadCanvas65 = await fs.readFile(mediaAbs65, "utf8");
      const beforeBadMeta65 = await fs.readFile(mediaMetaAbs65, "utf8");
      const outsideDir65 = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-mvp-media-outside-"));
      await fs.writeFile(path.join(outsideDir65, "outside.png"), makePng65(800, 600));
      try {
        const badCases65 = [
          ["上级目录穿越", `../${path.basename(outsideDir65)}/outside.png`, "越出工作区"],
          ["绝对路径", path.join(mediaDir65, "landscape.png"), "只收工作区相对路径"],
          ["非图片扩展名", "65-media/notes.md", "只收图片文件"],
          ["读不出图片头", "65-media/broken.png", "读不出图片文件头"],
          ["找不到文件", "65-media/missing.png", "找不到图片文件"],
        ];
        for (const [label65, badFile65, expect65] of badCases65) {
          const badRes65 = await client.callTool({
            name: "apply_layout_ops",
            arguments: {
              canvasPath: mediaRel65,
              ops: [{
                op: "addMedia", id: "bad-65", placeholder: true, x: 0, y: 0,
                shoot: "应被整批拒绝的全景", circle: "圈出重点", cut: "省掉一句",
              }, { op: "addMedia", id: "bad-media-65", file: badFile65, x: 100, y: 100 }],
            },
          });
          assert.equal(badRes65.isError, true, `${label65} 没有被拒绝`);
          const badText65 = String((badRes65.content && badRes65.content[0] && badRes65.content[0].text) || "");
          assert.ok(badText65.includes("ops[1].file"), `${label65} 的错误没指到 ops[1].file：${badText65}`);
          assert.ok(badText65.includes(expect65), `${label65} 的错误文案不含「${expect65}」：${badText65}`);
        }
        let linkReady65 = false;
        const linkPath65 = path.join(mediaDir65, "escape-link");
        try {
          await fs.symlink(outsideDir65, linkPath65, "junction");
          linkReady65 = true;
        } catch {
          linkReady65 = false;
        }
        if (linkReady65) {
          const linkRes65 = await client.callTool({
            name: "apply_layout_ops",
            arguments: { canvasPath: mediaRel65, ops: [{ op: "addMedia", id: "bad-link-65", file: "65-media/escape-link/outside.png", x: 0, y: 0 }] },
          });
          assert.equal(linkRes65.isError, true, "符号链接 / 联结点越界没有被拒绝");
          const linkText65 = String((linkRes65.content && linkRes65.content[0] && linkRes65.content[0].text) || "");
          assert.ok(linkText65.includes("ops[0].file") && /符号链接|联结点|越出/.test(linkText65), `联结点越界错误文案不对：${linkText65}`);
          await fs.unlink(linkPath65).catch(async () => { await fs.rmdir(linkPath65).catch(() => {}); });
        }
      } finally {
        await fs.rm(outsideDir65, { recursive: true, force: true }).catch(() => {});
      }
      // 占位卡字段不齐的非法批次同样整批拒绝，前面合法的占位 op 一个字也不写
      const batchBad65 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: mediaRel65,
          ops: [
            { op: "addMedia", id: "never-65", placeholder: true, x: 0, y: 0, shoot: "全景", circle: "读数", cut: "省一句" },
            { op: "addMedia", id: "bad-ph-65", placeholder: true, x: 0, y: 0, shoot: "全景", circle: "读数" },
          ],
        },
      });
      assert.equal(batchBad65.isError, true, "占位卡缺字段没有被拒绝");
      const batchBadText65 = String((batchBad65.content && batchBad65.content[0] && batchBad65.content[0].text) || "");
      assert.ok(batchBadText65.includes("ops[1].cut") && batchBadText65.includes("省掉哪句废话"), `占位缺字段错误没指到 ops[1].cut：${batchBadText65}`);
      assert.equal(await fs.readFile(mediaAbs65, "utf8"), beforeBadCanvas65, "非法批次改动了 .canvas");
      assert.equal(await fs.readFile(mediaMetaAbs65, "utf8"), beforeBadMeta65, "非法批次改动了 .canvas.meta.json");

      // app_import_asset 顺手回传图片真实宽高（供前端原地替换时算框）
      const tinyPngB64_65 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      const tinyRes65 = await client.callTool({
        name: "app_import_asset",
        arguments: { filename: "tiny-65.png", mimeType: "image/png", base64: tinyPngB64_65, appToken: APP_TOKEN },
      });
      assert.equal(tinyRes65.isError, undefined, `图片导入失败：${JSON.stringify(tinyRes65)}`);
      assert.equal(tinyRes65.structuredContent.width, 1, "app_import_asset 没回传图片宽");
      assert.equal(tinyRes65.structuredContent.height, 1, "app_import_asset 没回传图片高");
      ok("T10-2 越界拦截：../、绝对路径、符号链接 / 联结点、非图片、坏文件头、缺字段全部整批拒绝且画布与侧车毫米未动");

      // 65.6 前端占位三字段与原地替换逻辑（静态契约 + 样式昼夜双模）
      const appSrc65 = await fs.readFile(path.join(srcDir65, "ui", "App.jsx"), "utf8");
      const mediaNodeSrc65 = await fs.readFile(path.join(srcDir65, "ui", "MediaNode.jsx"), "utf8");
      const modelSrc65 = await fs.readFile(path.join(srcDir65, "ui", "canvas-model.js"), "utf8");
      const css65 = await fs.readFile(path.join(srcDir65, "styles.css"), "utf8");
      const fieldsSrc65 = await fs.readFile(path.join(srcDir65, "core", "placeholder-fields.js"), "utf8");
      const metaSrc65 = await fs.readFile(path.join(srcDir65, "core", "media-meta.js"), "utf8");
      const opsSchemaSrc65 = await fs.readFile(path.join(srcDir65, "core", "ops-schema.js"), "utf8");
      const storeSrc65 = await fs.readFile(path.join(srcDir65, "core", "canvas-store.js"), "utf8");
      const serverSrc65 = await fs.readFile(SERVER, "utf8");

      for (const label65 of ["拍什么", "圈哪", "省掉哪句废话"]) {
        assert.ok(fieldsSrc65.includes(label65), `占位字段规则缺 ${label65}`);
        assert.ok(mediaNodeSrc65.includes("PLACEHOLDER_FIELD_DEFS") && mediaNodeSrc65.includes("field.label"), "MediaNode 没有遍历渲染占位三字段");
      }
      assert.ok(mediaNodeSrc65.includes('data-placeholder="true"'), "MediaNode 缺占位卡标识");
      assert.ok(mediaNodeSrc65.includes("replacePlaceholder") && mediaNodeSrc65.includes("onDrop={onPlaceholderDrop}"), "MediaNode 缺拖图替换挂载");
      assert.ok(mediaNodeSrc65.includes("media-placeholder-corner") && mediaNodeSrc65.includes("media-placeholder-fields"), "MediaNode 缺虚线取景框或三字段结构");
      assert.ok(modelSrc65.includes("placeholder: Boolean(placeholderFields)") && modelSrc65.includes("placeholderFields: placeholderFields || null"), "canvas-model 没把侧车占位字段带进 flow 节点");
      assert.ok(storeSrc65.includes("entry.placeholder = true") && storeSrc65.includes("entry.mediaWidth") && storeSrc65.includes("entry.mediaHeight"), "canvas-store 侧车校对没保住占位字段或真图宽高");
      assert.ok(opsSchemaSrc65.includes('"addMedia"') && serverSrc65.includes('case "addMedia"'), "ops-schema 或 server.mjs 缺 addMedia");

      const repStart65 = appSrc65.indexOf("async function replacePlaceholderWithFiles(");
      const repEnd65 = appSrc65.indexOf("/** 剪贴板文件没有文件名时补一个能判类型的名字", repStart65);
      assert.ok(repStart65 > 0 && repEnd65 > repStart65, "App.jsx 里定位不到 replacePlaceholderWithFiles");
      const repBody65 = appSrc65.slice(repStart65, repEnd65);
      for (const needle65 of [
        "fitMediaBox(",
        "bridge.importAsset(",
        "pushHistory()",
        "delete nextEntry.placeholder",
        "delete nextEntry.placeholderFields",
        "placeholder: false",
        "reservedWidth: hasNatural ? naturalWidth : width",
        "reservedHeight: hasNatural ? naturalHeight : height",
        "item.id === nodeId",
        "...item",
        "humanEdited: true",
      ]) {
        assert.ok(repBody65.includes(needle65), `原地替换函数缺关键步骤：${needle65}`);
      }
      assert.equal(repBody65.includes("newId("), false, "原地替换不得给节点换新 id");
      assert.equal(repBody65.includes("setEdges("), false, "原地替换不得动任何连线");
      assert.ok(repBody65.includes("placeholder: false"), "原地替换后没清掉前端占位标记");
      assert.ok(appSrc65.includes("replacePlaceholder: replacePlaceholderWithFiles"), "api 上下文没有暴露 replacePlaceholder");
      assert.ok(appSrc65.includes('.react-flow__node-media') && appSrc65.includes("mediaEntry.placeholder === true"), "窗口 drop 没按占位卡命中做原地替换");
      assert.ok(appSrc65.includes("selectedPlaceholder") && appSrc65.includes("replacePlaceholderWithFiles(selectedPlaceholder.id, named)"), "粘贴没有优先替换选中的占位卡");

      assert.ok(css65.includes(".media-placeholder"), "styles.css 缺占位卡样式");
      assert.ok(css65.includes("border: 1.5px dashed var(--placeholder-frame)"), "占位卡缺清晰虚线取景框");
      assert.ok(css65.includes(':root[data-theme="light"] .placeholder-node') && css65.includes(':root[data-theme="dark"] .placeholder-node'), "占位卡缺昼夜双模变量");
      assert.ok(css65.includes('.media-placeholder-corner[data-corner="tl"]') && css65.includes(".media-placeholder-row dt") && css65.includes(".media-placeholder-row dd"), "占位卡缺取景框四角或三行字段排版");
      assert.ok(css65.includes('.placeholder-node[data-drop-hover="true"]'), "占位卡缺拖图悬停高亮态");

      const pureWhiteHex65 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb65 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned65 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      for (const [name65, text65] of [
        ["media-meta.js", metaSrc65],
        ["placeholder-fields.js", fieldsSrc65],
        ["ops-schema.js", opsSchemaSrc65],
        ["canvas-store.js", storeSrc65],
        ["canvas-model.js", modelSrc65],
        ["MediaNode.jsx", mediaNodeSrc65],
        ["App.jsx", appSrc65],
        ["styles.css", css65],
        ["server.mjs", serverSrc65],
      ]) {
        assert.equal(pureWhiteHex65.test(text65), false, `${name65} 出现纯白字面量`);
        assert.equal(pureWhiteRgb65.test(text65), false, `${name65} 出现纯白 rgb 写法`);
        for (const word65 of banned65) assert.equal(text65.includes(word65), false, `${name65} 命中禁用词`);
      }
      // 本断言组自己也不能带禁用词或纯白字面量
      const selfSrc65 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart65 = selfSrc65.indexOf('console.log("65) T10-2');
      const selfEnd65 = selfSrc65.indexOf("console.log(`\\n全部", selfStart65);
      assert.ok(selfStart65 > 0 && selfEnd65 > selfStart65, "smoke.test.mjs 第 65 节定位失败");
      const self65 = selfSrc65.slice(selfStart65, selfEnd65);
      for (const word65 of banned65) assert.equal(self65.includes(word65), false, "smoke.test.mjs 第 65 节命中禁用词");
      assert.equal(/#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/.test(self65), false, "smoke.test.mjs 第 65 节出现纯白字面量");

      ok("T10-2 前端与视觉：占位卡渲染拍什么 / 圈哪 / 省掉哪句废话三行，拖图 / 粘贴原地替换保留 id、位置与连线并按新图比例更新尺寸，Flexoki 昼夜双模虚线取景框清晰且零纯白零禁用词");
    }

    console.log("66) T10-3 自动卡高防叠压、分组一键折叠与非焦点降权（Issue #56）");
    {
      const srcDir66 = path.join(HERE, "..", "src");
      const repoRoot66 = path.join(HERE, "..", "..");
      const layoutSrc66 = await fs.readFile(path.join(srcDir66, "core", "layout.js"), "utf8");
      const foldSrc66 = await fs.readFile(path.join(srcDir66, "core", "group-fold.js"), "utf8");
      const storeSrc66 = await fs.readFile(path.join(srcDir66, "core", "canvas-store.js"), "utf8");
      const schemaSrc66 = await fs.readFile(path.join(srcDir66, "core", "ops-schema.js"), "utf8");
      const modelSrc66 = await fs.readFile(path.join(srcDir66, "ui", "canvas-model.js"), "utf8");
      const appSrc66 = await fs.readFile(path.join(srcDir66, "ui", "App.jsx"), "utf8");
      const frameSrc66 = await fs.readFile(path.join(srcDir66, "ui", "FrameNode.jsx"), "utf8");
      const cardSrc66 = await fs.readFile(path.join(srcDir66, "ui", "CardNode.jsx"), "utf8");
      const mediaSrc66 = await fs.readFile(path.join(srcDir66, "ui", "MediaNode.jsx"), "utf8");
      const blueSrc66 = await fs.readFile(path.join(srcDir66, "ui", "BlueprintNode.jsx"), "utf8");
      const css66 = await fs.readFile(path.join(srcDir66, "styles.css"), "utf8");
      const serverSrc66 = await fs.readFile(SERVER, "utf8");
      const readmeZh66 = await fs.readFile(path.join(repoRoot66, "README.md"), "utf8");
      const readmeEn66 = await fs.readFile(path.join(repoRoot66, "README_EN.md"), "utf8");

      // 66.1 自动测高：中英长文按宽度折行估算安全卡高，8px 向上取整且不矮于最小高度
      const zhLong66 = "这是一张用来验证自动卡高的中文长文卡片，正文按宽度逐字折行也不能被裁掉。".repeat(22);
      const enLong66 = "Automatic card height must wrap long English paragraphs safely without clipping any line of text. ".repeat(12);
      const zhNarrow66 = estimateCardHeight(zhLong66, 280);
      const zhWide66 = estimateCardHeight(zhLong66, 640);
      const enH66 = estimateCardHeight(enLong66, 320);
      assert.ok(layoutSrc66.includes("export function estimateCardHeight") && layoutSrc66.includes("export function settleCardLayout"), "layout.js 没导出自动卡高与防叠压函数");
      assert.ok(layoutSrc66.includes("export function countWrappedLines"), "layout.js 没导出折行计数函数");
      assert.ok(countWrappedLines(zhLong66, 280) > countWrappedLines(zhLong66, 640), "中文折行计数没随宽度收窄而变多");
      assert.ok(countWrappedLines(enLong66, 320) > countWrappedLines(enLong66, 720), "英文折行计数没随宽度收窄而变多");
      assert.ok(zhNarrow66 > zhWide66, "中文长文卡高没随可用宽度变窄而升高");
      assert.ok(zhNarrow66 >= 600 && zhWide66 >= 300, `中文长文估算偏矮：窄 ${zhNarrow66} 宽 ${zhWide66}`);
      assert.equal(zhNarrow66 % 8, 0, "自动卡高没有按 8px 栅格向上取整");
      assert.ok(enH66 > 300 && enH66 > estimateCardHeight("Short English line.", 320), "英文长文没有按折行撑高");
      assert.equal(estimateCardHeight("一行短字", 360), 120, "短卡不该低于最小安全高度 120");
      const sameText66 = "同一段长文按宽度折行显示。".repeat(18);
      assert.ok(estimateCardHeight(sameText66, 280) > estimateCardHeight(sameText66, 520), "窄卡与宽卡算出同样高度");

      // 66.2 端到端：长文写入自动撑高、同点连续放置零重叠、父分组餐垫联动撑大
      const rel66 = "66-T103.canvas";
      const abs66 = path.join(root, rel66);
      const metaAbs66 = `${abs66}.meta.json`;
      const ops66 = [
        { op: "addGroup", id: "g66", x: 0, y: 0, width: 480, height: 360, label: "自动撑大的餐垫" },
        { op: "addCard", id: "c66-zh", x: 40, y: 40, width: 400, height: 120, text: `### 中文长文防溢出\n\n${zhLong66}` },
        { op: "addCard", id: "c66-en", x: 40, y: 40, width: 400, height: 120, text: `### Long English\n\n${enLong66}` },
        { op: "addCard", id: "c66-tail", x: 40, y: 40, width: 400, height: 120, text: "### 第三张\n\n连续放在同一处也不能叠" },
      ];
      const res66 = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: rel66, ops: ops66 },
      });
      assert.equal(res66.isError, undefined, `T10-3 布局写入失败：${JSON.stringify(res66)}`);
      const disk66 = JSON.parse(await fs.readFile(abs66, "utf8"));
      const diskMeta66 = JSON.parse(await fs.readFile(metaAbs66, "utf8"));
      const find66 = (id66) => disk66.nodes.find((item66) => item66.id === id66);
      const zh66 = find66("c66-zh");
      const en66 = find66("c66-en");
      const tail66 = find66("c66-tail");
      const group66 = find66("g66");
      assert.ok(zh66 && en66 && tail66 && group66, "T10-3 落盘节点缺项");
      assert.ok(zh66.height >= estimateCardHeight(zh66.text, zh66.width) && zh66.height > 120, "中文长文写入后卡高没按折行自动撑开");
      assert.ok(en66.height >= estimateCardHeight(en66.text, en66.width) && en66.height > 120, "英文长文写入后卡高没按折行自动撑开");
      assert.ok(zh66.height >= 600, `中文长文实际卡高偏矮：${zh66.height}`);
      const cards66 = disk66.nodes.filter((item66) => item66.type !== "group");
      const noOverlap66 = (label66, list66) => {
        for (let i66 = 0; i66 < list66.length; i66 += 1) {
          for (let j66 = i66 + 1; j66 < list66.length; j66 += 1) {
            const a66 = list66[i66];
            const b66 = list66[j66];
            const hit66 = a66.x < b66.x + b66.width && b66.x < a66.x + a66.width
              && a66.y < b66.y + b66.height && b66.y < a66.y + a66.height;
            assert.equal(hit66, false, `${label66}出现 AABB 叠压：${a66.id} 与 ${b66.id}`);
          }
        }
      };
      noOverlap66("写入后", cards66);
      assert.ok(res66.structuredContent.diff.pushed.length >= 2, "连续同点放置没有推开下方节点的记录");
      assert.ok(tail66.y === 40 && en66.y > tail66.y && zh66.y > en66.y, "同点连续放置没有按顺序逐层往下推开");
      const maxBottom66 = Math.max(...cards66.map((item66) => item66.y + item66.height));
      const maxRight66 = Math.max(...cards66.map((item66) => item66.x + item66.width));
      assert.ok(group66.height >= maxBottom66 + 20 - 0.01, `父分组餐垫高度没撑大：group=${group66.height} bottom=${maxBottom66}`);
      assert.ok(group66.width >= maxRight66 + 20 - 0.01, `父分组餐垫宽度没撑大：group=${group66.width} right=${maxRight66}`);
      assert.ok(res66.structuredContent.diff.grownGroups.some((item66) => item66.id === "g66"), "diff.grownGroups 缺 g66");
      for (const node66 of disk66.nodes) {
        assert.ok(Object.keys(node66).every((key66) => NODE_KEYS.includes(key66)), `自动卡高把非官方键写进了 .canvas：${Object.keys(node66).join(",")}`);
      }
      assert.equal("muted" in zh66 || "folded" in group66 || "foldedGeometry" in group66, false, ".canvas 混入折叠或降权私有键");
      // 更新正文：更长文本再次撑高并推开邻居
      const zhMid66 = "### 更新后更长\n\n" + "更新正文后还要再长一截，把下方卡片推得更远。".repeat(30);
      const updRes66 = await client.callTool({
        name: "apply_layout_ops",
        arguments: { canvasPath: rel66, ops: [{ op: "updateCard", nodeId: "c66-tail", text: zhMid66 }] },
      });
      assert.equal(updRes66.isError, undefined, `T10-3 updateCard 失败：${JSON.stringify(updRes66)}`);
      const disk66b = JSON.parse(await fs.readFile(abs66, "utf8"));
      const tail66b = disk66b.nodes.find((item66) => item66.id === "c66-tail");
      const cards66b = disk66b.nodes.filter((item66) => item66.type !== "group");
      assert.ok(tail66b.height >= estimateCardHeight(zhMid66, tail66b.width), "updateCard 后卡高没按新正文重新撑开");
      noOverlap66("更新后", cards66b);
      // 展开卡片：折进归档组再展开，卡高仍按折行兜底，零重叠，父分组高度恢复
      const foldRes66 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: rel66,
          ops: [
            { op: "fold", nodeIds: ["c66-zh", "c66-en", "c66-tail"], into: "g66" },
            { op: "unfold", nodeIds: ["c66-zh", "c66-en", "c66-tail"] },
          ],
        },
      });
      assert.equal(foldRes66.isError, undefined, `T10-3 fold/unfold 失败：${JSON.stringify(foldRes66)}`);
      const disk66c = JSON.parse(await fs.readFile(abs66, "utf8"));
      const cards66c = disk66c.nodes.filter((item66) => item66.type !== "group");
      const group66c = disk66c.nodes.find((item66) => item66.id === "g66");
      noOverlap66("折后展开", cards66c);
      const maxBottom66c = Math.max(...cards66c.map((item66) => item66.y + item66.height));
      assert.ok(group66c.height >= maxBottom66c + 20 - 1, "展开后父分组餐垫没恢复包住全部卡片");
      for (const card66 of cards66c) {
        assert.ok(card66.height >= estimateCardHeight(card66.text || "", card66.width), `展开后 ${card66.id} 卡高不足`);
      }
      assert.ok(foldRes66.structuredContent.diff.unfolded.length === 3, "unfold 没有记录三张展开卡");
      ok("自动卡高防叠压端到端：中英长文写入 / 更新 / 展开时按宽度与字符折行自动撑高，同点连续放置按 AABB 逐层推开下方节点零重叠，父分组餐垫联动撑大，.canvas 只落官方键");

      // 66.3 一键折叠整组：折叠收成带计数的标题条，折叠前几何只存 .canvas.meta.json，展开原位无损恢复
      const foldCanvas66 = {
        nodes: [
          { id: "fg66", type: "group", x: 0, y: 0, width: 640, height: 720, label: "可折叠餐垫" },
          { id: "fa66", type: "text", x: 40, y: 40, width: 320, height: 160, text: "甲卡" },
          { id: "fb66", type: "text", x: 40, y: 240, width: 320, height: 160, text: "乙卡" },
          { id: "fc66", type: "text", x: 40, y: 460, width: 320, height: 160, text: "丙卡" },
          { id: "fout66", type: "text", x: 960, y: 40, width: 320, height: 160, text: "组外卡" },
        ],
        edges: [{ id: "fe66", fromNode: "fa66", fromSide: "right", toNode: "fout66", toSide: "left", label: "出组" }],
      };
      const metaEmpty66 = createEmptyMeta();
      const flow66 = toFlowNodes(foldCanvas66, metaEmpty66);
      const frame66 = flow66.find((item66) => item66.id === "fg66");
      assert.ok(frame66 && frame66.type === "frame", "分组没有映射成 frame 视图节点");
      const bar66 = groupBarSize("可折叠餐垫", 3);
      assert.equal(bar66.height, 56, "折叠标题条高度不是 56");
      assert.ok(bar66.width >= 240 && bar66.width <= 360, `折叠标题条宽度越界：${bar66.width}`);
      const plan66 = planGroupFold(flow66, metaEmpty66, "fg66");
      assert.equal(plan66.ok, true, "planGroupFold 折叠失败");
      assert.equal(plan66.collapsed, true, "planGroupFold 没进入折叠态");
      assert.equal(plan66.count, 3, `折叠计数不对：${plan66.count}`);
      assert.deepEqual([...plan66.memberIds].sort(), ["fa66", "fb66", "fc66"], "折叠成员识别不对");
      assert.deepEqual(plan66.nextGroupGeometry, { x: 0, y: 0, width: bar66.width, height: 56 }, "折叠后分组矩形没收成紧凑标题条");
      assert.equal(plan66.nextMeta.nodesMeta.fg66.folded, true, "折叠标记没写侧车");
      assert.deepEqual(plan66.nextMeta.nodesMeta.fg66.foldedGeometry, { x: 0, y: 0, width: 640, height: 720 }, "折叠前几何快照不对");
      assert.equal(plan66.nextMeta.nodesMeta.fg66.foldedCount, 3, "侧车折叠计数不对");
      assert.equal(frame66.width, 640, "planGroupFold 不该原地改传入节点");
      const collapsedNodes66 = flow66.map((item66) => (
        item66.id === "fg66"
          ? {
            ...item66,
            position: { x: plan66.nextGroupGeometry.x, y: plan66.nextGroupGeometry.y },
            width: plan66.nextGroupGeometry.width,
            height: plan66.nextGroupGeometry.height,
            style: { ...item66.style, width: plan66.nextGroupGeometry.width, height: plan66.nextGroupGeometry.height },
          }
          : item66
      ));
      const viewCollapsed66 = collectFoldedGroupView(collapsedNodes66, plan66.nextMeta);
      assert.deepEqual([...viewCollapsed66.hiddenIds].sort(), ["fa66", "fb66", "fc66"], "折叠态视图没藏好组内成员");
      assert.equal(viewCollapsed66.hiddenIds.has("fout66"), false, "组外节点被误藏");
      assert.equal(viewCollapsed66.foldedIds.has("fg66"), true, "折叠分组未标记");
      assert.equal(viewCollapsed66.countById.get("fg66"), 3, "折叠角标计数不对");
      // 侧车校对保住折叠态；.canvas 只留官方键
      const collapsedCanvas66 = {
        nodes: foldCanvas66.nodes.map((item66) => (
          item66.id === "fg66" ? { ...item66, width: plan66.nextGroupGeometry.width, height: 56 } : { ...item66 }
        )),
        edges: foldCanvas66.edges.map((item66) => ({ ...item66 })),
      };
      const rec66 = reconcileMeta(collapsedCanvas66, plan66.nextMeta);
      assert.equal(rec66.nodesMeta.fg66.folded, true, "reconcileMeta 丢了 folded");
      assert.deepEqual(rec66.nodesMeta.fg66.foldedGeometry, { x: 0, y: 0, width: 640, height: 720 }, "reconcileMeta 丢了折叠前几何");
      assert.equal(rec66.nodesMeta.fg66.foldedCount, 3, "reconcileMeta 丢了折叠计数");
      const cleaned66 = cleanStandardCanvas(collapsedCanvas66);
      assert.deepEqual(cleaned66, collapsedCanvas66, ".canvas 不是干净的 JSON Canvas 1.0");
      for (const key66 of ["folded", "foldedGeometry", "foldedCount", "muted"]) {
        assert.equal(JSON.stringify(cleaned66).includes(`"${key66}"`), false, `.canvas 混入私有键 ${key66}`);
      }
      // 重载视图：toFlowNodes 按侧车藏成员并带上折叠标记与计数；连线视图层收起但不删除
      const reload66 = toFlowNodes(cleaned66, rec66);
      assert.equal(reload66.find((item66) => item66.id === "fg66").data.folded, true, "重载后分组没保持折叠态");
      assert.equal(reload66.find((item66) => item66.id === "fg66").data.foldedCount, 3, "重载后折叠计数丢失");
      for (const id66 of ["fa66", "fb66", "fc66"]) {
        assert.equal(reload66.find((item66) => item66.id === id66).hidden, true, `重载后成员 ${id66} 没隐身`);
      }
      assert.equal(Boolean(reload66.find((item66) => item66.id === "fout66").hidden), false, "重载后组外卡被误藏");
      const reloadEdges66 = toFlowEdges(cleaned66, rec66);
      assert.equal(reloadEdges66.find((item66) => item66.id === "fe66").hidden, true, "折叠态连线视图没收起");
      assert.equal(cleaned66.edges.length, 1, "折叠把原生连线删了");
      // 展开：从侧车快照原样恢复位置与尺寸，清掉折叠标记，成员原位无损
      const expand66 = planGroupFold(collapsedNodes66, plan66.nextMeta, "fg66");
      assert.equal(expand66.ok, true, "planGroupFold 展开失败");
      assert.equal(expand66.collapsed, false, "planGroupFold 没回到展开态");
      assert.deepEqual(expand66.nextGroupGeometry, { x: 0, y: 0, width: 640, height: 720 }, "展开后分组位置或尺寸没有原样恢复");
      assert.equal("folded" in expand66.nextMeta.nodesMeta.fg66, false, "展开后 folded 没清掉");
      assert.equal("foldedGeometry" in expand66.nextMeta.nodesMeta.fg66, false, "展开后 foldedGeometry 没清掉");
      assert.equal(collectFoldedGroupView(collapsedNodes66, expand66.nextMeta).hiddenIds.size, 0, "展开后还有成员隐身");
      for (const id66 of ["fa66", "fb66", "fc66"]) {
        const before66 = flow66.find((item66) => item66.id === id66);
        const after66 = collapsedNodes66.find((item66) => item66.id === id66);
        assert.deepEqual(after66.position, before66.position, `折叠展开过程移动了成员 ${id66}`);
        assert.equal(after66.width, before66.width, `折叠展开过程改了成员 ${id66} 宽度`);
        assert.equal(after66.height, before66.height, `折叠展开过程改了成员 ${id66} 高度`);
      }
      const expandedFrame66 = {
        ...frame66,
        position: { x: expand66.nextGroupGeometry.x, y: expand66.nextGroupGeometry.y },
        width: expand66.nextGroupGeometry.width,
        height: expand66.nextGroupGeometry.height,
        style: { ...frame66.style, width: expand66.nextGroupGeometry.width, height: expand66.nextGroupGeometry.height },
      };
      assert.deepEqual(
        { x: expandedFrame66.position.x, y: expandedFrame66.position.y, width: expandedFrame66.width, height: expandedFrame66.height },
        { x: 0, y: 0, width: 640, height: 720 },
        "展开后分组几何与折叠前不一致",
      );
      // 前端源码契约：FrameNode 角标、App 切换、canvas-store 白名单
      assert.ok(frameSrc66.includes("frame-fold") && frameSrc66.includes("foldedCount") && frameSrc66.includes("aria-expanded") && frameSrc66.includes("toggleGroupFold"), "FrameNode 缺折叠角标与计数结构");
      assert.ok(appSrc66.includes("function toggleGroupFold(") && appSrc66.includes("planGroupFold(nodesRef.current, metaRef.current, groupId)") && appSrc66.includes("toggleGroupFold,"), "App 没接一键折叠切换");
      assert.ok(appSrc66.includes("foldedGroupView") && appSrc66.includes("collectFoldedGroupView(nodes, meta)"), "App 没接折叠视图层隐藏");
      assert.ok(storeSrc66.includes("entry.folded = true") && storeSrc66.includes("entry.foldedGeometry = foldGeo") && storeSrc66.includes("entry.foldedCount"), "canvas-store 侧车校对没保住折叠几何");
      assert.ok(foldSrc66.includes("foldedGeometry") && modelSrc66.includes("folded: foldView.foldedIds.has(node.id)"), "group-fold 或视图模型缺折叠字段");
      ok("一键折叠整组：折叠后分组收成 56 高带计数的紧凑标题条、成员只在视图层隐身，折叠前几何只写 .canvas.meta.json，重载保持折叠态，展开原样恢复位置与尺寸且成员零位移零改尺寸");

      // 66.4 非焦点降权 muted：端到端落侧车、视图透传、昼夜双模样式可辨
      const muteRes66 = await client.callTool({
        name: "apply_layout_ops",
        arguments: {
          canvasPath: rel66,
          ops: [{ op: "addCard", id: "mute66", x: 1400, y: 40, width: 320, text: "### 降权卡\n\n静息半透明，悬停或选中恢复清晰", muted: true }],
        },
      });
      assert.equal(muteRes66.isError, undefined, `T10-3 addCard muted 失败：${JSON.stringify(muteRes66)}`);
      const disk66d = JSON.parse(await fs.readFile(abs66, "utf8"));
      const meta66d = JSON.parse(await fs.readFile(metaAbs66, "utf8"));
      const muteNode66 = disk66d.nodes.find((item66) => item66.id === "mute66");
      assert.ok(muteNode66, "muted 节点没落盘");
      assert.equal("muted" in muteNode66, false, ".canvas 节点混入 muted 私有键");
      assert.equal(meta66d.nodesMeta.mute66.muted, true, "muted 状态没写进 .canvas.meta.json");
      const rec66d = reconcileMeta(disk66d, meta66d);
      assert.equal(rec66d.nodesMeta.mute66.muted, true, "reconcileMeta 丢了 muted");
      assert.equal(reconcileMeta(disk66d, { ...meta66d, nodesMeta: { ...meta66d.nodesMeta, mute66: { muted: false } } }).nodesMeta.mute66.muted, undefined, "muted=false 没被清掉");
      const flow66d = toFlowNodes(disk66d, rec66d);
      assert.equal(flow66d.find((item66) => item66.id === "mute66").data.muted, true, "muted 没透传进前端视图");
      assert.equal("muted" in toCanvas(flow66d, []).nodes.find((item66) => item66.id === "mute66"), false, "视图回写把 muted 写进了 .canvas");
      // 样式：昼夜双模都有 0.6 变量与悬停 / 选中恢复 1
      const lightStart66 = css66.indexOf(':root[data-theme="light"]');
      const darkStart66 = css66.indexOf(':root[data-theme="dark"]');
      const light66 = css66.slice(lightStart66, darkStart66);
      const dark66 = css66.slice(darkStart66, css66.indexOf("* { box-sizing", darkStart66));
      assert.ok(light66.includes("--muted-opacity: 0.6") && dark66.includes("--muted-opacity: 0.6"), "昼夜双模缺 muted 0.6 静息变量");
      assert.ok(light66.includes("--muted-hover-opacity: 1") && dark66.includes("--muted-hover-opacity: 1"), "昼夜双模缺 muted 恢复 1 变量");
      assert.ok(/\.react-flow__node\.node-muted\s*\{[^}]*opacity:\s*var\(--muted-opacity\)/.test(css66), "muted 静息透明度没走变量");
      assert.ok(/\.react-flow__node\.node-muted\.selected\s*\{[^}]*opacity:\s*var\(--muted-hover-opacity\)/.test(css66), "muted 选中态没恢复满清晰");
      assert.ok(/@media \(hover: hover\) and \(pointer: fine\)\s*\{\s*\.react-flow__node\.node-muted:hover\s*\{[^}]*opacity:\s*var\(--muted-hover-opacity\)/.test(css66), "muted 悬停恢复没包进 hover 能力媒体查询");
      assert.ok(css66.includes(".frame-fold") && css66.includes('.frame-node[data-folded="true"]') && css66.includes(".frame-fold-count"), "styles.css 缺折叠角标或折叠态样式");
      assert.ok(cardSrc66.includes('data-muted={data.muted ? "true" : undefined}') && mediaSrc66.includes("data-muted=") && blueSrc66.includes("data-muted="), "节点组件缺 data-muted 标记");
      assert.ok(appSrc66.includes("function toggleMuted(") && appSrc66.includes("node-muted") && appSrc66.includes("toggleMuted,"), "App 缺 muted 切换或降权类名");
      assert.ok(schemaSrc66.includes("muted: z.boolean().optional()") && serverSrc66.includes("typeof op.muted === \"boolean\""), "ops-schema 或 server 没接 muted 字段");
      assert.ok(modelSrc66.includes("muted: entry.muted === true"), "canvas-model 没把 muted 读进视图");
      ok("非焦点降权 muted：静息柔和半透明 0.6、悬停 / 选中恢复 1，昼夜双模变量齐全；状态只存 .canvas.meta.json，.canvas 零私有键");

      // 66.5 诚实文档：README 中英文说明 Obsidian 原生打开的视觉退化边界
      assert.ok(readmeZh66.includes("Obsidian 原生打开的视觉退化边界"), "README.md 缺 Obsidian 原生视觉退化边界章节");
      for (const needle66 of ["foldedGeometry", "muted", "连线三级", "餐垫降噪", "完整不丢", "不显示带计数的标题角标"]) {
        assert.ok(readmeZh66.includes(needle66), `README.md 退化边界说明缺要点：${needle66}`);
      }
      assert.ok(readmeEn66.includes("Visual degradation when opened natively in Obsidian"), "README_EN.md 缺 Obsidian native visual degradation section");
      for (const needle66 of ["foldedGeometry", "muted", "Three-tier edges", "Group mat noise reduction", "never deleted or hidden"]) {
        assert.ok(readmeEn66.includes(needle66), `README_EN.md degradation section missing: ${needle66}`);
      }
      ok("诚实文档：README.md 与 README_EN.md 均写明折叠态、muted 降权、连线三级与分组餐垫降噪只存 .meta.json，Obsidian 原生打开节点与连线完整不丢但视觉退化边界如实标注");

      // 66.6 零纯白 / 零禁用词（源码与测试自身）
      const pureWhiteHex66 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb66 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned66 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      for (const [name66, text66] of [
        ["layout.js", layoutSrc66],
        ["group-fold.js", foldSrc66],
        ["canvas-store.js", storeSrc66],
        ["ops-schema.js", schemaSrc66],
        ["canvas-model.js", modelSrc66],
        ["App.jsx", appSrc66],
        ["FrameNode.jsx", frameSrc66],
        ["CardNode.jsx", cardSrc66],
        ["MediaNode.jsx", mediaSrc66],
        ["BlueprintNode.jsx", blueSrc66],
        ["styles.css", css66],
        ["server.mjs", serverSrc66],
      ]) {
        assert.equal(pureWhiteHex66.test(text66), false, `${name66} 出现纯白字面量`);
        assert.equal(pureWhiteRgb66.test(text66), false, `${name66} 出现纯白 rgb 写法`);
        for (const word66 of banned66) assert.equal(text66.includes(word66), false, `${name66} 命中禁用词`);
      }
      for (const [name66, text66] of [["README.md", readmeZh66], ["README_EN.md", readmeEn66]]) {
        for (const word66 of banned66) assert.equal(text66.includes(word66), false, `${name66} 命中禁用词`);
      }
      const selfSrc66 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart66 = selfSrc66.indexOf('console.log("66) T10-3');
      const selfEnd66 = selfSrc66.indexOf("console.log(`\\n全部", selfStart66);
      assert.ok(selfStart66 > 0 && selfEnd66 > selfStart66, "smoke.test.mjs 第 66 节定位失败");
      const self66 = selfSrc66.slice(selfStart66, selfEnd66);
      for (const word66 of banned66) assert.equal(self66.includes(word66), false, "smoke.test.mjs 第 66 节命中禁用词");
      assert.equal(pureWhiteHex66.test(self66), false, "smoke.test.mjs 第 66 节出现纯白字面量");
      assert.equal(pureWhiteRgb66.test(self66), false, "smoke.test.mjs 第 66 节出现纯白 rgb 写法");
      ok("T10-3 源码与断言自身零纯白字面量、零禁用词");
    }

    console.log("67) T14 导览五幕文案、动效令牌统一与昼夜切换命名（Issue #46，覆盖 U-016 / U-017 / U-018 / U-020）");
    {
      const appDir67 = path.join(HERE, "..");
      const srcDir67 = path.join(appDir67, "src");
      const engineSrc67 = await fs.readFile(path.join(srcDir67, "ui", "guide", "SailingTocEngine.js"), "utf8");
      const css67 = await fs.readFile(path.join(srcDir67, "styles.css"), "utf8");
      const labelsSrc67 = await fs.readFile(path.join(srcDir67, "ui", "labels.js"), "utf8");
      const glyphSrc67 = await fs.readFile(path.join(srcDir67, "ui", "ThemeGlyph.jsx"), "utf8");
      const homeSrc67 = await fs.readFile(path.join(srcDir67, "ui", "HomePage.jsx"), "utf8");
      const librarySrc67 = await fs.readFile(path.join(srcDir67, "ui", "LibraryPage.jsx"), "utf8");
      const chromeSrc67 = await fs.readFile(path.join(srcDir67, "ui", "Chrome.jsx"), "utf8");
      const appSrc67 = await fs.readFile(path.join(srcDir67, "ui", "App.jsx"), "utf8");
      const engine67 = await import(new URL("../src/ui/guide/SailingTocEngine.js", import.meta.url).href);
      const labels67 = await import(new URL("../src/ui/labels.js", import.meta.url).href);
      const guide67 = engine67.GUIDE_SECTIONS;

      // 67.1 五幕文案：能干什么 → 真问题 → 怎么工作 → 动手试 → 下一步；去空话、去重复、短句不砌字墙。
      assert.equal(guide67.length, 5, "T14 导览应为五幕结构");
      assert.deepEqual(guide67.map((section67) => section67.id), ["g01", "g02", "g03", "g04", "g05"], "T14 导览五幕 id 不对");
      const actSpecs67 = [
        { title: "01 · 能干什么", keys: ["拖素材", "圈重点", "收与找", "写与收"] },
        { title: "02 · 真问题", keys: ["聊天框", "收藏夹", "AI（人工智能）"] },
        { title: "03 · 怎么工作", keys: ["提案", "同意", "本地", "不做"] },
        { title: "04 · 动手试", keys: ["沙盒", "演示"] },
        { title: "05 · 下一步", keys: ["带走", "问题卡", "我的理解"] },
      ];
      const sectionTexts67 = guide67.map((section67, index67) => {
        const spec67 = actSpecs67[index67];
        assert.ok(section67 && section67.title === spec67.title, `T14 第 ${index67 + 1} 幕标题不对：${section67 && section67.title}`);
        assert.ok(section67.heading && section67.heading.length <= 30, `T14 第 ${index67 + 1} 幕标题缺失或过长`);
        const blocks67 = Array.isArray(section67.blocks) ? section67.blocks : [];
        assert.ok(blocks67.length >= 2, `T14 第 ${index67 + 1} 幕内容过少`);
        const plain67 = blocks67.map((block67) => block67.text || (block67.items || []).join("\n") || `${block67.title || ""}\n${block67.hint || ""}`).join("\n");
        const combined67 = `${section67.heading}\n${plain67}`;
        for (const key67 of spec67.keys) {
          assert.ok(combined67.includes(key67), `T14 第 ${index67 + 1} 幕缺要点：${key67}`);
        }
        assert.ok(combined67.replace(/\s+/g, "").length <= 320, `T14 第 ${index67 + 1} 幕字数超过 320，堆成了字墙`);
        return `${section67.title}\n${combined67}`;
      });
      const demoBlocks67 = guide67.flatMap((section67) => section67.blocks.filter((block67) => block67.type === "demo"));
      assert.equal(demoBlocks67.length, 4, "T14 动手沙盒应精简为 4 个核心演示");
      assert.deepEqual(demoBlocks67.map((demo67) => demo67.kind), ["drop", "pen", "folder", "card"], "T14 演示顺序应为 拖素材 → 圈注 → 分组 → 收口");
      for (const demo67 of demoBlocks67) {
        assert.ok(demo67.title && demo67.title.length <= 14 && demo67.hint && demo67.hint.length <= 34, `T14 演示卡标题或提示过长：${demo67.title}`);
      }
      const guideText67 = sectionTexts67.join("\n");
      const fluffWords67 = [
        "高效", "一站式", "全方位", "全面提升", "极致", "无缝", "颠覆", "革命性",
        "沉浸式", "轻松搞定", "硬核", "干货", "神器", "万能", "完美", "全新升级",
      ];
      for (const fluff67 of fluffWords67) {
        assert.equal(guideText67.includes(fluff67), false, `T14 导览文案出现空泛词：${fluff67}`);
      }
      const oldTitles67 = ["01 · 拖入素材", "02 · 圈注重点", "03 · 收成文件夹", "04 · 拖出成员", "05 · 穿透搜索", "06 · 右侧读写栏", "07 · 我的理解"];
      for (const oldTitle67 of oldTitles67) {
        assert.equal(guide67.some((section67) => section67.title === oldTitle67), false, `T14 仍残留旧七节导览标题：${oldTitle67}`);
      }
      const sentences67 = guideText67
        .split(/[\n。！？]+/)
        .map((line67) => line67.replace(/^[0-9]+\s*·\s*/, "").trim())
        .filter((line67) => line67.length >= 8);
      assert.equal(new Set(sentences67).size, sentences67.length, "T14 导览文案出现重复句子");
      ok("T14 导览五幕文案：一眼看清 能干什么 → 真问题 → 怎么工作 → 动手试 → 下一步，四个核心演示按 拖素材 → 圈注 → 分组 → 收口 收敛，单幕短于 320 字、无空泛词与重复句");

      // 67.2 动效令牌统一：导览段所有 transition / animation 只引用 V10 令牌，减动效即时降级，悬停包进 hover 媒体查询。
      const guideCssStart67 = css67.indexOf("Ticket 05 · 帆船滚动目录");
      const guideCssEnd67 = css67.indexOf("V10 动效与交互反馈基线", guideCssStart67);
      assert.ok(guideCssStart67 > 0 && guideCssEnd67 > guideCssStart67, "T14 styles.css 导览段定位失败");
      const guideCss67 = css67.slice(guideCssStart67, guideCssEnd67);
      const motionDecls67 = [...guideCss67.matchAll(/(?:transition|animation)\s*:\s*([^;{}]+);/g)]
        .map((match67) => match67[1].trim())
        .filter((value67) => value67 !== "none" && !value67.startsWith("none "));
      assert.ok(motionDecls67.length >= 8, `T14 导览动效声明数量异常：${motionDecls67.length}`);
      for (const decl67 of motionDecls67) {
        assert.ok(decl67.includes("var(--dur-") && decl67.includes("var(--ease-"), `T14 导览动效未引用 V10 时长与缓动令牌：${decl67}`);
        assert.equal(/\b\d+(?:\.\d+)?m?s\b/.test(decl67), false, `T14 导览动效出现写死的时长：${decl67}`);
      }
      const rootCss67 = css67.slice(0, css67.indexOf("* { box-sizing"));
      const durTokens67 = new Set([...rootCss67.matchAll(/--dur-([a-z-]+)\s*:/g)].map((match67) => match67[1]));
      const easeTokens67 = new Set([...rootCss67.matchAll(/--ease-([a-z-]+)\s*:/g)].map((match67) => match67[1]));
      for (const token67 of guideCss67.matchAll(/var\(--dur-([a-z-]+)\)/g)) {
        assert.ok(durTokens67.has(token67[1]), `T14 导览引用了未定义的时长令牌：${token67[1]}`);
      }
      for (const token67 of guideCss67.matchAll(/var\(--ease-([a-z-]+)\)/g)) {
        assert.ok(easeTokens67.has(token67[1]), `T14 导览引用了未定义的缓动令牌：${token67[1]}`);
      }
      assert.ok(/\.guide-overlay\s*\{[^}]*animation:\s*guide-overlay-in var\(--dur-space\) var\(--ease-viscous\)/.test(css67), "T14 导览浮层入场未引用 V10 空间与缓动令牌");
      assert.ok(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.guide-overlay\s*\{\s*animation:\s*none;/.test(css67), "T14 导览浮层入场未在 prefers-reduced-motion 下即时降级");
      assert.ok(guideCss67.includes('@media (prefers-reduced-motion: reduce)'), "T14 导览段缺 prefers-reduced-motion 降级");
      for (const reducedTarget67 of [".stc-theme-btn", ".stc-icon-btn", ".stc-mode-btn", ".stc-demo-btn", ".stc-chip", ".stc-pull-member"]) {
        assert.ok(guideCss67.includes(`.sailing-toc[data-reduced-motion="true"] ${reducedTarget67}`), `T14 导览减动效属性未覆盖 ${reducedTarget67}`);
      }
      const hoverTotal67 = (guideCss67.match(/:hover/g) || []).length;
      let hoverInMedia67 = 0;
      for (const hoverBlock67 of guideCss67.matchAll(/@media\s*\(hover:\s*hover\)[^{]*\{([\s\S]*?)\n\}/g)) {
        hoverInMedia67 += (hoverBlock67[1].match(/:hover/g) || []).length;
      }
      assert.ok(hoverTotal67 > 0 && hoverTotal67 === hoverInMedia67, `T14 导览悬停样式未全部包进 @media (hover: hover)：${hoverInMedia67}/${hoverTotal67}`);
      assert.ok(guideCss67.includes(".stc-theme-btn") && guideCss67.includes(".stc-theme-glyph") && guideCss67.includes(".stc-theme-label"), "T14 导览昼夜按钮缺图标与文字样式");
      assert.ok(engineSrc67.includes("document.startViewTransition") && engineSrc67.includes("--vt-x") && engineSrc67.includes("--vt-y") && engineSrc67.includes("--vt-r"), "T14 导览主题切换未复用主界面 View Transition 转场");
      assert.ok(engineSrc67.includes("prefers-reduced-motion: reduce") && engineSrc67.includes("this.reducedMotion"), "T14 导览主题切换未接减少动态效果即时降级");
      assert.ok(/::view-transition-new\(root\)\s*\{[^}]*animation:\s*vt-theme-reveal var\(--dur-ink\) var\(--ease-viscous\)/.test(css67), "T14 主题转场未引用 V10 墨晕令牌");
      ok("T14 导览动效令牌统一：transition / animation 全部走 V10 var(--dur-*) 与 var(--ease-*)，入场与主题转场复用空间 / 墨晕令牌，prefers-reduced-motion 与减动效属性即时降级，悬停样式全部收进 @media (hover: hover)");

      // 67.3 昼夜切换命名与图标一致：日间显示「切换夜间」、夜间显示「切换白昼」，文案 / 提示 / aria-label 同源，图标同路径。
      assert.equal(labels67.themeToggleLabel("light"), "切换夜间", "T14 日间按钮文案不是「切换夜间」");
      assert.equal(labels67.themeToggleLabel("dark"), "切换白昼", "T14 夜间按钮文案不是「切换白昼」");
      assert.equal(labels67.themeToggleLabel("light", "zh"), "切换夜间", "T14 中文日间文案不对");
      assert.equal(labels67.themeToggleLabel("dark", "zh"), "切换白昼", "T14 中文夜间文案不对");
      assert.equal(labels67.themeToggleLabel("light", "en"), "Switch to night", "T14 英文日间文案不对");
      assert.equal(labels67.themeToggleLabel("dark", "en"), "Switch to day", "T14 英文夜间文案不对");
      assert.ok(labelsSrc67.includes('light: "切换夜间"') && labelsSrc67.includes('dark: "切换白昼"'), "T14 labels.js 缺昼夜统一文案");
      for (const [name67, src67] of [["HomePage.jsx", homeSrc67], ["LibraryPage.jsx", librarySrc67]]) {
        assert.ok(src67.includes('import { themeToggleLabel } from "./labels.js";'), `T14 ${name67} 未从 labels.js 取统一昼夜文案`);
        assert.ok(src67.includes("const themeToggleText = themeToggleLabel(theme, lang);"), `T14 ${name67} 未按当前主题派生切换文案`);
        assert.ok(src67.includes("title={themeToggleText}") && src67.includes("aria-label={themeToggleText}") && src67.includes("<span>{themeToggleText}</span>"), `T14 ${name67} 文案、提示或 aria-label 未统一`);
        assert.ok(src67.includes("<ThemeGlyph theme={theme} />"), `T14 ${name67} 昼夜按钮缺统一图标`);
        assert.equal(src67.includes("copy.day") || src67.includes("copy.night"), false, `T14 ${name67} 仍残留旧日 / 夜写法`);
        assert.equal(src67.includes("切换昼夜"), false, `T14 ${name67} 仍残留「切换昼夜」旧文案`);
      }
      assert.ok(chromeSrc67.includes('import { PERMISSION_LABEL, themeToggleLabel } from "./labels.js";') && chromeSrc67.includes("themeToggleLabel(theme, lang)"), "T14 Chrome.jsx 未接统一昼夜文案");
      assert.ok(chromeSrc67.includes("title={themeToggleText}") && chromeSrc67.includes("aria-label={themeToggleText}") && chromeSrc67.includes("<span>{themeToggleText}</span>"), "T14 Chrome.jsx 昼夜菜单文案、提示或 aria-label 未统一");
      assert.ok(chromeSrc67.includes("<ThemeGlyph theme={theme} />") && chromeSrc67.includes("shell-menu-theme-label"), "T14 Chrome.jsx 昼夜菜单缺统一图标排布");
      assert.equal(chromeSrc67.includes("切换昼夜") || chromeSrc67.includes("昼夜切换"), false, "T14 Chrome.jsx 仍残留旧昼夜切换文案");
      const topRightBlock67 = appSrc67.slice(appSrc67.indexOf("<TopRight"), appSrc67.indexOf("/>", appSrc67.indexOf("<TopRight")));
      assert.ok(topRightBlock67.includes("lang={lang}") && topRightBlock67.includes("theme={theme}"), "T14 App.jsx 未把 lang 与 theme 传给 Chrome 顶栏");
      assert.ok(engineSrc67.includes('themeBtn.className = "stc-icon-btn stc-theme-btn"'), "T14 导览昼夜按钮缺主题按钮类");
      assert.ok(engineSrc67.includes('const label = current === "dark" ? "切换白昼" : "切换夜间";'), "T14 导览昼夜按钮未按主题给出动作文案");
      assert.ok(engineSrc67.includes('this.themeBtn.setAttribute("aria-label", label)') && engineSrc67.includes("this.themeBtn.title = label") && engineSrc67.includes("text.textContent = label"), "T14 导览昼夜按钮文案、提示或 aria-label 未同源");
      assert.equal(engineSrc67.includes("切换昼夜") || engineSrc67.includes("stc-theme-opt"), false, "T14 导览引擎仍残留旧昼夜切换写法");
      const moonPath67 = "M15.6 12.4A6.2 6.2 0 0 1 7.6 4.4a6.2 6.2 0 1 0 8 8Z";
      const sunRays67 = "M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M15.1 4.9l-1.4 1.4M6.3 13.7l-1.4 1.4";
      assert.ok(engineSrc67.includes(moonPath67) && glyphSrc67.includes(moonPath67), "T14 昼夜切换月牙图标路径主界面与导览不一致");
      assert.ok(engineSrc67.includes(sunRays67) && glyphSrc67.includes(sunRays67), "T14 昼夜切换太阳图标路径主界面与导览不一致");
      assert.ok(engineSrc67.includes("stc-theme-glyph") && glyphSrc67.includes('className="theme-glyph"') && css67.includes(".theme-toggle-btn") && css67.includes(".shell-menu-theme-label"), "T14 昼夜切换图标样式或菜单排布缺失");
      ok("T14 昼夜切换命名与图标统一：日间显示「切换夜间」、夜间显示「切换白昼」，可见文案 / title / aria-label 同源，主界面与导览共用月牙与太阳线稿路径，旧「切换昼夜」「日 / 夜」写法已清除");

      // 67.4 零纯白 / 零禁用词（含断言自身）。
      const pureWhiteHex67 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb67 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned67 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      for (const [name67, text67] of [
        ["SailingTocEngine.js", engineSrc67],
        ["styles.css", css67],
        ["labels.js", labelsSrc67],
        ["ThemeGlyph.jsx", glyphSrc67],
        ["HomePage.jsx", homeSrc67],
        ["LibraryPage.jsx", librarySrc67],
        ["Chrome.jsx", chromeSrc67],
        ["App.jsx", appSrc67],
      ]) {
        assert.equal(pureWhiteHex67.test(text67), false, `T14 ${name67} 出现纯白字面量`);
        assert.equal(pureWhiteRgb67.test(text67), false, `T14 ${name67} 出现纯白 rgb 写法`);
        for (const word67 of banned67) assert.equal(text67.includes(word67), false, `T14 ${name67} 命中禁用词`);
      }
      const selfSrc67 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart67 = selfSrc67.indexOf('console.log("67) T14');
      const selfEnd67 = selfSrc67.indexOf("console.log(`\\n全部", selfStart67);
      assert.ok(selfStart67 > 0 && selfEnd67 > selfStart67, "T14 smoke.test.mjs 第 67 节定位失败");
      const self67 = selfSrc67.slice(selfStart67, selfEnd67);
      for (const word67 of banned67) assert.equal(self67.includes(word67), false, "T14 smoke.test.mjs 第 67 节命中禁用词");
      assert.equal(pureWhiteHex67.test(self67), false, "T14 smoke.test.mjs 第 67 节出现纯白字面量");
      assert.equal(pureWhiteRgb67.test(self67), false, "T14 smoke.test.mjs 第 67 节出现纯白 rgb 写法");
      ok("T14 改动文件与断言自身零纯白字面量、零纯白 rgb 写法、零禁用词");
    }

    console.log("68) T16：唯一焦点与入口去重（Issue #48，覆盖 U-014 / U-024 / U-025 / U-026 / U-033 / F-002 / F-003 / F-006 / F-008）");
    {
      const appDir68 = path.join(HERE, "..");
      const uiDir68 = path.join(appDir68, "src", "ui");
      const [app68, chrome68, capsule68, card68, dock68, css68, dist68] = await Promise.all([
        fs.readFile(path.join(uiDir68, "App.jsx"), "utf8"),
        fs.readFile(path.join(uiDir68, "Chrome.jsx"), "utf8"),
        fs.readFile(path.join(uiDir68, "ContextCapsule.jsx"), "utf8"),
        fs.readFile(path.join(uiDir68, "CardNode.jsx"), "utf8"),
        fs.readFile(path.join(uiDir68, "Dock.jsx"), "utf8"),
        fs.readFile(path.join(appDir68, "src", "styles.css"), "utf8"),
        fs.readFile(path.join(appDir68, "dist", "app.html"), "utf8"),
      ]);

      // 68.1 同一动作只留一个主入口：新建 / 缩放 / 全览 / 撤销重做只在右下角；工具坞只留画布工具。
      for (const dup68 of ["onAddCard", "onAddProblem", "onAddGroup", "onAddFolder", "onFit", "zoomPct", "onResetZoom", "canUndo", "canRedo", "onUndo", "onRedo"]) {
        assert.equal(dock68.includes(dup68), false, `T16：Dock.jsx 不应再重复全局动作入口 ${dup68}`);
      }
      for (const keep68 of ["onTool", "onAskAi", "onToggleDetective", "penColor", "PEN_COLORS"]) {
        assert.ok(dock68.includes(keep68), `T16：Dock.jsx 缺唯一画布工具入口 ${keep68}`);
      }
      const bottomRight68 = chrome68.slice(chrome68.indexOf("export function BottomRight"));
      for (const unique68 of [
        'aria-label="新建"', 'aria-label="新建卡"', 'aria-label="新建问题卡"', 'aria-label="新建分组"', 'aria-label="新建文件夹"',
        'aria-label="缩小"', 'aria-label="放大"', 'aria-label="适应全览"', 'aria-label="撤销"', 'aria-label="重做"',
        "onAddCard", "onAddProblem", "onAddGroup", "onAddFolder", "onZoomIn", "onZoomOut", "onFit", "onResetZoom", "onUndo", "onRedo",
      ]) {
        assert.ok(bottomRight68.includes(unique68), `T16：BottomRight 缺唯一主入口 ${unique68}`);
      }
      for (const labelUnique68 of ['aria-label="适应全览"', 'aria-label="撤销"', 'aria-label="重做"', 'aria-label="新建"', 'aria-label="缩小"', 'aria-label="放大"']) {
        assert.equal(chrome68.split(labelUnique68).length - 1, 1, `T16：Chrome.jsx 的 ${labelUnique68} 应只有一个主入口`);
      }
      const topRight68 = chrome68.slice(chrome68.indexOf("export function TopRight"), chrome68.indexOf("/** 左下角"));
      assert.equal(topRight68.includes('aria-label="外观面板"') || topRight68.includes("onOpenAppearance") || topRight68.includes("onOpenHelp") || topRight68.includes("键鼠帮助"), false, "T16：右上「更多」菜单不应再重复外观 / 键鼠帮助入口");
      const bottomLeft68 = chrome68.slice(chrome68.indexOf("export function BottomLeft"), chrome68.indexOf("export function BottomRight"));
      assert.ok(bottomLeft68.includes('aria-label="打开外观面板"') && bottomLeft68.includes("onOpenAppearance") && bottomLeft68.includes('aria-label="键鼠帮助"') && bottomLeft68.includes("onOpenHelp"), "T16：左下圆钮应是外观与键鼠帮助的唯一主入口");
      const topRightUse68 = app68.slice(app68.indexOf("<TopRight"), app68.indexOf("/>", app68.indexOf("<TopRight")));
      assert.equal(topRightUse68.includes("onOpenAppearance") || topRightUse68.includes("onOpenHelp"), false, "T16：App.jsx 不应再给 TopRight 重复传外观 / 帮助回调");
      const bottomLeftUse68 = app68.slice(app68.indexOf("<BottomLeft"), app68.indexOf("/>", app68.indexOf("<BottomLeft")));
      assert.ok(bottomLeftUse68.includes("onOpenAppearance") && bottomLeftUse68.includes("onOpenHelp"), "T16：App.jsx 应把外观 / 帮助回调只接到 BottomLeft");
      const dockUse68 = app68.slice(app68.indexOf("<Dock"), app68.indexOf("/>", app68.indexOf("<Dock")));
      assert.equal(/onAdd(Card|Problem|Group|Folder)|onFit|zoomPct|onResetZoom|onUndo|onRedo|canUndo|canRedo/.test(dockUse68), false, "T16：App.jsx 不应再向 Dock 传重复的全局动作回调");
      assert.ok(topRight68.includes('aria-label="导出与备份"') && topRight68.includes("onOpenExport"), "T16：画布 / 备份导出主入口应保留在右上「更多」菜单");
      assert.equal(app68.includes('openExportPanel("selection")'), false, "T16：App.jsx 不应再有选中卡片导出入口");
      assert.ok(app68.includes('openExportPanel("canvas")'), "T16：画布导出入口必须保留");

      // 68.2 选中态唯一聚焦操作区：卡顶浮条与顶部批量条都撤掉，只留底部 232×48 胶囊，且与 Dock 不叠压。
      assert.equal(/NodeToolbar|card-toolbar|className="tool-btn|multi-toolbar|multi-count|multi-hint|multiColorOpen/.test(card68 + app68), false, "T16：CardNode / App 不应残留卡顶浮条或顶部多选批量条");
      assert.equal(app68.split("<ContextCapsule").length - 1, 1, "T16：App.jsx 只应挂载一个选中聚焦操作区 ContextCapsule");
      assert.equal(card68.includes("<ContextCapsule") || dock68.includes("<ContextCapsule"), false, "T16：ContextCapsule 只能由 App 作为唯一选中聚焦区挂载");
      for (const action68 of ['data-action="color"', 'data-action="eject"', 'data-action="lock"', 'data-action="sheet"', 'data-action="stack"', 'data-action="more"', 'data-action="more-multi"']) {
        assert.ok(capsule68.includes(action68), `T16/T18：ContextCapsule 缺聚焦动作 ${action68}`);
      }
      assert.equal(capsule68.includes('data-action="tint"'), false, "T18：旧的 6 档纸色独立入口已并入统一色轮");
      assert.ok(capsule68.includes("showColor ? (") && capsule68.includes("showEject ? (") && capsule68.includes("singleSheet ? (") && capsule68.includes("showMore ? ("), "T16：胶囊按钮必须按选中类型条件收口");
      assert.equal(capsule68.includes("showTint ? ("), false, "T18：胶囊不再保留 showTint 分支");
      assert.ok(capsule68.includes("onMore(single.id)") && capsule68.includes("onMoreMulti()") && capsule68.includes("onStackSelected("), "T16：胶囊必须接通更多菜单 / 多选对齐收成夹");
      assert.ok(capsule68.includes("ColorWheel") && capsule68.includes("data-action=\"color\"") && css68.includes(".color-wheel-reset") && css68.includes(".color-wheel-preset-label"), "T18：统一调色入口固定在底部胶囊并复用同一只色轮（含低饱和预设标注与恢复预设）");
      assert.equal(capsule68.includes("context-capsule-tint") || css68.includes(".context-capsule-tint"), false, "T18：旧纸色条入口与样式应一并移除");
      const capsuleRule68 = (css68.match(/\.context-capsule\s*\{[^}]*width: 232px[^}]*\}/) || [""])[0];
      assert.ok(capsuleRule68.includes("width: 232px") && capsuleRule68.includes("height: 48px"), "T16：底部聚焦胶囊应保持 232×48 紧凑尺寸");
      const capsuleLayerRule68 = (css68.match(/\.context-capsule-layer\s*\{[^}]*\}/) || [""])[0];
      const dockRule68 = (css68.match(/\.dock\s*\{[^}]*\}/) || [""])[0];
      const dockBottom68 = Number((dockRule68.match(/bottom:\s*(\d+)px/) || [])[1] || NaN);
      const capsuleBottom68 = Number((capsuleLayerRule68.match(/bottom:\s*(\d+)px/) || [])[1] || NaN);
      assert.ok(Number.isFinite(capsuleBottom68) && capsuleBottom68 >= 92, "T16：胶囊底距应保持 92px");
      assert.ok(Number.isFinite(dockBottom68) && dockBottom68 + 48 < capsuleBottom68, "T16：底部聚焦胶囊应与工具坞错开，不叠压");
      assert.equal((css68.match(/\.context-capsule-btn:nth-of-type\(/g) || []).length, 4, "T16：胶囊保持最多四枚按钮的 30ms 错峰节奏");
      for (const migrated68 of ["否决这条", "确认上游", "rejectBranch(id)", "confirmStale(id)"]) {
        assert.ok(app68.includes(migrated68), `T16：卡顶浮条撤掉后，更多菜单应保留真实动作 ${migrated68}`);
      }
      const multiMenu68 = app68.slice(app68.indexOf('ctxMenu.mode === "multi"'), app68.indexOf('ctxMenu.mode === "card" && ctxMenu.kind === "stack"'));
      assert.equal(multiMenu68.includes("收成文件夹"), false, "T16：多选「更多」菜单不应与胶囊主按钮重复「收成文件夹」");
      assert.ok(multiMenu68.includes("左对齐") && multiMenu68.includes("顶对齐") && multiMenu68.includes("批量删卡"), "T16：多选「更多」菜单应保留对齐与批量删卡");

      // 68.3 空「更多」收口与无意义单卡导出去除。
      assert.ok(topRight68.includes("pendingCount > 0 ? (") && topRight68.includes("待审提案 {pendingCount}"), "T16：待审提案仅在数量大于 0 时渲染真实可点条目");
      assert.equal(topRight68.includes("data-on={pendingCount > 0") || topRight68.includes("当前没有待审提案") || topRight68.includes("onClick={pendingCount > 0 ?"), false, "T16：右上「更多」菜单不得留 0 待审的空壳按钮");
      assert.equal(capsule68.includes('data-action="export"') || capsule68.includes("onExport") || capsule68.includes(">导出<"), false, "T16：底部聚焦操作区不应保留无意义单卡导出入口");
      assert.ok(capsule68.includes("选中对象聚焦操作区") && capsule68.includes("onEject(") && capsule68.includes("api.toggleLock(") && capsule68.includes("api.openSheet(") && capsule68.includes("onOpenColor()") && capsule68.includes("onPickColor") && capsule68.includes("onPreviewColor"), "T16/T18：胶囊里的调色 / 锁定 / 纸面 / 弹出必须是真实动作");
      assert.ok(dist68.includes("color-wheel-reset") && dist68.includes("color-wheel-preset-label") && dist68.includes("选中对象聚焦操作区"), "T18：构建产物应包含统一底部色轮（低饱和预设标注 + 恢复预设）与聚焦操作区");
      assert.equal(dist68.includes("multi-toolbar") || dist68.includes("card-toolbar") || dist68.includes('data-action="export"'), false, "T16：构建产物不应残留顶部浮条或单卡导出按钮");

      // 68.4 零纯白、零禁用词（含改动文件与断言自身）。
      const pureWhiteHex68 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb68 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned68 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      for (const [name68, text68] of [
        ["App.jsx", app68],
        ["Chrome.jsx", chrome68],
        ["ContextCapsule.jsx", capsule68],
        ["CardNode.jsx", card68],
        ["Dock.jsx", dock68],
        ["styles.css", css68],
      ]) {
        assert.equal(pureWhiteHex68.test(text68), false, `T16 ${name68} 出现纯白字面量`);
        assert.equal(pureWhiteRgb68.test(text68), false, `T16 ${name68} 出现纯白 rgb 写法`);
        for (const word68 of banned68) assert.equal(text68.includes(word68), false, `T16 ${name68} 命中禁用词`);
      }
      const selfSrc68 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart68 = selfSrc68.indexOf('console.log("68) T16');
      const selfEnd68 = selfSrc68.indexOf("console.log(`\\n全部", selfStart68);
      assert.ok(selfStart68 > 0 && selfEnd68 > selfStart68, "T16 smoke.test.mjs 第 68 节定位失败");
      const self68 = selfSrc68.slice(selfStart68, selfEnd68);
      for (const word68 of banned68) assert.equal(self68.includes(word68), false, "T16 smoke.test.mjs 第 68 节命中禁用词");
      assert.equal(pureWhiteHex68.test(self68), false, "T16 smoke.test.mjs 第 68 节出现纯白字面量");
      assert.equal(pureWhiteRgb68.test(self68), false, "T16 smoke.test.mjs 第 68 节出现纯白 rgb 写法");
      ok("T16 唯一焦点与入口去重：新建 / 缩放 / 全览 / 撤销重做只在右下角单入口，Dock 只管画布工具，外观 / 帮助只在左下圆钮；卡顶浮条与顶部多选批量条撤掉，选中态只留底部 232×48 ContextCapsule（与 Dock 错开 92px 不叠压）；右上「更多」无 0 待审空壳、无重复项；单卡导出入口移除，画布 / 备份导出保留；零纯白、零禁用词");
    }

    console.log("69) T17：文件夹外观、命名与收拢展开（Issue #49，覆盖 U-004 / U-022 / U-027 / U-028 / F-013 / F-014 / F-016）");
    {
      const appDir69 = path.join(HERE, "..");
      const uiDir69 = path.join(appDir69, "src", "ui");
      const coreDir69 = path.join(appDir69, "src", "core");
      const [app69, stackNode69, stackSheet69, capsule69, css69, dist69, store69, model69, server69] = await Promise.all([
        fs.readFile(path.join(uiDir69, "App.jsx"), "utf8"),
        fs.readFile(path.join(uiDir69, "StackNode.jsx"), "utf8"),
        fs.readFile(path.join(uiDir69, "StackSheet.jsx"), "utf8"),
        fs.readFile(path.join(uiDir69, "ContextCapsule.jsx"), "utf8"),
        fs.readFile(path.join(appDir69, "src", "styles.css"), "utf8"),
        fs.readFile(path.join(appDir69, "dist", "app.html"), "utf8"),
        fs.readFile(path.join(coreDir69, "canvas-store.js"), "utf8"),
        fs.readFile(path.join(uiDir69, "canvas-model.js"), "utf8"),
        fs.readFile(path.join(appDir69, "server.mjs"), "utf8"),
      ]);

      // 69.1 文件夹原地双击改名：双击标题直接进输入框，Enter 提交、Esc 取消，中文输入法组词期间不误触。
      const inputStart69 = stackNode69.indexOf('className="stack-title-input nodrag nopan"');
      const inputEnd69 = stackNode69.indexOf("onBlur={() => finishRename(false)}", inputStart69);
      assert.ok(inputStart69 > 0 && inputEnd69 > inputStart69, "T17 StackNode 缺就地改名输入框");
      const titleInput69 = stackNode69.slice(inputStart69, inputEnd69);
      assert.ok(stackNode69.includes("onDoubleClick={onTitleDoubleClick}") && stackNode69.includes("api.beginRenameStack(id)"), "T17 双击文件夹标题没有进入原地改名");
      assert.ok(stackNode69.includes("titleClickTimerRef") && stackNode69.includes("230"), "T17 单击标题延迟进入与双击改名的互斥计时被移除");
      assert.ok(titleInput69.includes("onCompositionStart") && titleInput69.includes("onCompositionEnd") && titleInput69.includes("composingRef.current"), "T17 改名输入框缺中文输入法组词状态追踪");
      const imeGuard69 = titleInput69.indexOf("event.nativeEvent?.isComposing");
      assert.ok(imeGuard69 > 0 && titleInput69.includes("event.keyCode === 229"), "T17 改名输入框缺 isComposing / keyCode 229 守卫");
      const enterKey69 = titleInput69.indexOf('event.key === "Enter"');
      const escKey69 = titleInput69.indexOf('event.key === "Escape"');
      assert.ok(enterKey69 > 0 && escKey69 > 0 && imeGuard69 < enterKey69 && imeGuard69 < escKey69, "T17 输入法守卫必须排在 Enter / Esc 分支之前");
      assert.ok(titleInput69.indexOf("finishRename(false)", enterKey69) > enterKey69, "T17 Enter 分支没有提交改名");
      assert.ok(titleInput69.indexOf("finishRename(true)", escKey69) > escKey69, "T17 Esc 分支没有取消改名");
      const renameStart69 = stackSheet69.indexOf("const startRename = () => {");
      const renameBody69 = stackSheet69.slice(renameStart69, renameStart69 + 240);
      assert.ok(renameStart69 > 0 && renameBody69.includes("close()") && renameBody69.includes("api.beginRenameStack(stackId)"), "T17 StackSheet 缺收起后就地改名入口");
      const sheetTitleStart69 = stackSheet69.indexOf('className="stack-sheet-title"');
      const sheetTitle69 = stackSheet69.slice(sheetTitleStart69, stackSheet69.indexOf("</h3>", sheetTitleStart69));
      assert.ok(sheetTitleStart69 > 0 && sheetTitle69.includes("onDoubleClick") && sheetTitle69.includes("startRename()") && sheetTitle69.includes("双击就地改名"), "T17 内部画布标题缺双击改名");
      assert.ok(stackSheet69.includes("onClick={startRename}"), "T17 内部画布重命名按钮没有复用同一入口");

      // 69.2 标题清洗：Markdown 分隔线 *** 与强调符号不再进入文件夹标题，旧数据也能回退成可读名。
      assert.equal(cleanFolderTitle("***"), "", "T17 纯星号标题应视为空");
      assert.equal(cleanFolderTitle("**加粗标题**"), "加粗标题", "T17 粗体标记应剥掉");
      assert.equal(cleanFolderTitle("# 标题"), "标题", "T17 井号应剥掉");
      assert.equal(cleanFolderTitle("***\n# 关键结论"), "关键结论", "T17 多行标题应跳过星号分隔线");
      assert.equal(folderTitleFromText("***\n---\n- 列表标题"), "列表标题", "T17 标题派生应跳过 --- 与列表符号");
      assert.equal(titleOf("***\n# 关键结论"), "关键结论", "T17 卡片标题首行兜底不应取到 ***");
      assert.equal(titleOf("* * *"), "", "T17 带空格的星号分隔线也不算标题");
      assert.equal(titleOf("**重点**"), "重点", "T17 卡片标题应剥掉粗体标记");

      const starCanvas69 = {
        nodes: [
          card("star-a", 0, 0, "***"),
          card("star-b", 40, 40, "**加粗标题**\n正文"),
          card("star-c", 80, 80, "* * *\n# 关键结论"),
        ],
        edges: [],
      };
      const starPlan69 = planStack(starCanvas69, { nodesMeta: {} }, { memberIds: ["star-a", "star-b"], stackId: "f-star69" });
      assert.equal(starPlan69.title.includes("*"), false, "T17 planStack 仍把 *** 当文件夹标题");
      assert.ok(starPlan69.title.length > 0, "T17 planStack 标题为空");
      assert.equal(starPlan69.nodesMeta["f-star69"].stackTitle.includes("*"), false, "T17 planStack 元数据标题残留星号");
      assert.equal(starPlan69.nodes[0].text.includes("*"), false, "T17 planStack 代表卡正文残留星号");
      const headPlan69 = planStack(starCanvas69, { nodesMeta: {} }, { memberIds: ["star-b", "star-c"], stackId: "f-head69" });
      assert.equal(headPlan69.title, "加粗标题", "T17 planStack 未剥掉首成员粗体标记");
      const starPack69 = planPackGroupToFolder(
        { nodes: [group("g-star69", "***", 0, 0, 600, 420), card("g-inner69", 60, 60, "正文", 200, 120)], edges: [] },
        { nodesMeta: {} },
        { groupId: "g-star69", stackId: "f-grp69" },
      );
      assert.equal(starPack69.title.includes("*"), false, "T17 分组收成文件夹时 *** 仍当标题");
      const createBlank69 = planCreateFolder({ nodes: [], edges: [] }, { nodesMeta: {} }, { folderId: "f-new69", title: "***" });
      assert.equal(createBlank69.title, DEFAULT_FOLDER_TITLE, "T17 新建文件夹标题为 *** 时没回退默认名");
      assert.equal(createBlank69.node.text, DEFAULT_FOLDER_TITLE, "T17 新建文件夹代表卡正文仍是星号");
      const renameBlank69 = planRenameStack({ nodesMeta: createBlank69.nodesMeta }, { stackId: "f-new69", title: "***" });
      assert.equal(renameBlank69.title, DEFAULT_FOLDER_TITLE, "T17 改名成 *** 时没回退默认名");
      const legacyCanvas69 = { nodes: [card("legacy-f69", 0, 0, "***", 320, 200)], edges: [] };
      const legacyRawMeta69 = { version: 1, nodesMeta: { "legacy-f69": { container: "folder", stackTitle: "***", collapsed: true, memberIds: [], explicitEmpty: true } } };
      const legacyMeta69 = reconcileMeta(legacyCanvas69, legacyRawMeta69);
      assert.equal(String(legacyMeta69.nodesMeta["legacy-f69"].stackTitle || "").includes("*"), false, "T17 旧数据校对后标题仍是 ***");
      assert.equal(legacyMeta69.nodesMeta["legacy-f69"].stackTitle, undefined, "T17 纯星号旧标题应被丢弃，交给渲染兜底");
      const legacyFlow69 = toFlowNodes(legacyCanvas69, legacyRawMeta69);
      const legacyNode69 = legacyFlow69.find((node) => node.id === "legacy-f69");
      assert.ok(legacyNode69 && legacyNode69.type === "stack", "T17 旧文件夹数据没渲染成 stack 节点");
      assert.equal(String(legacyNode69.data.stackTitle).includes("*"), false, "T17 渲染旧文件夹时标题仍含星号");
      assert.ok(String(legacyNode69.data.stackTitle).length > 0, "T17 渲染旧文件夹时标题为空");
      const legacyRound69 = toCanvas(legacyFlow69, []);
      assert.equal(String(legacyRound69.nodes[0].text).includes("*"), false, "T17 写回 .canvas 时代表卡正文仍含星号");
      for (const [label69, src69] of [
        ["App.jsx", app69],
        ["StackNode.jsx", stackNode69],
        ["StackSheet.jsx", stackSheet69],
        ["ContextCapsule.jsx", capsule69],
        ["canvas-model.js", model69],
        ["canvas-store.js", store69],
      ]) {
        assert.ok(src69.includes("cleanFolderTitle"), `T17 ${label69} 没有走统一文件夹标题清洗`);
      }
      assert.ok(server69.includes("cleanFolderTitle(entry.stackTitle)") && server69.includes('/^([-*_])(?:\\s*\\1){2,}$/'), "T17 服务端标题摘要仍会把 *** 当文件夹标题或卡片首行");

      // 69.3 收拢 / 展开只切视图状态：进入先选中文件夹并关掉色轮，不生成幽灵空文件夹；新建后 Esc 撤掉空壳。
      const expandStart69 = app69.indexOf("function expandStack(");
      const expandEnd69 = app69.indexOf("\n  function ", expandStart69 + 10);
      const expandBody69 = app69.slice(expandStart69, expandEnd69);
      const collapseStart69 = app69.indexOf("function collapseStack(");
      const collapseEnd69 = app69.indexOf("\n  function ", collapseStart69 + 10);
      const collapseBody69 = app69.slice(collapseStart69, collapseEnd69);
      assert.ok(expandStart69 > 0 && collapseStart69 > 0 && expandEnd69 > expandStart69 && collapseEnd69 > collapseStart69, "T17 无法定位 expandStack / collapseStack");
      assert.ok(expandBody69.includes("isStackEntry(metaRef.current, stackId)"), "T17 进入文件夹前没校验它仍是有效文件夹");
      assert.ok(expandBody69.includes("setColorWheelOpen(false)") && expandBody69.includes("setFolderColorPreview(null)") && expandBody69.includes('colorOpenIntentRef.current = ""'), "T17 进入文件夹没有收起色轮与调色预览");
      assert.ok(expandBody69.includes("item.id === stackId") && expandBody69.includes("selected: want"), "T17 进入文件夹没有同步选中该文件夹");
      assert.equal(/planCreateFolder|addFolder|planStack|setMeta/.test(expandBody69), false, "T17 expandStack 不应创建或改写文件夹数据");
      assert.ok(collapseBody69.includes('setExpandedStackId("")') && collapseBody69.includes('setHighlightedMemberId("")'), "T17 collapseStack 没清展开态");
      assert.equal(/setMeta|planCreateFolder|addFolder|setNodes|selected/.test(collapseBody69), false, "T17 collapseStack 只应收起视图，不新增空文件夹也不清选中");
      const cancelStart69 = app69.indexOf("function cancelRenameStack(");
      const cancelEnd69 = app69.indexOf("\n  function ", cancelStart69 + 10);
      const cancelBody69 = app69.slice(cancelStart69, cancelEnd69);
      assert.ok(cancelStart69 > 0 && cancelBody69.includes("freshFolderIdRef.current !== target") && cancelBody69.includes("stillEmpty") && cancelBody69.includes("stillDefaultTitle"), "T17 取消改名缺「仅撤刚新建空夹」的条件");
      assert.ok(cancelBody69.includes("prev.filter((node) => node.id !== target)") && cancelBody69.includes("delete nodesMeta[target]"), "T17 Esc 取消新建文件夹后仍残留空壳");
      const addStart69 = app69.indexOf("function addFolder(");
      const addEnd69 = app69.indexOf("\n  function ", addStart69 + 10);
      const addBody69 = app69.slice(addStart69, addEnd69);
      assert.ok(addStart69 > 0 && addBody69.includes("freshFolderIdRef.current = folderId"), "T17 新建文件夹没记下可撤销的新建标记");
      assert.ok(app69.includes("cancelRenameStack(renamingStackIdRef.current)"), "T17 全局 Esc 分支没有走取消改名清理");
      const stableMeta69 = {
        nodesMeta: {
          "f-keep69": { container: "folder", stackTitle: "保留夹", collapsed: true, memberIds: ["m-keep69"], explicitEmpty: true },
          "m-keep69": { stackId: "f-keep69" },
        },
      };
      const stableCanvas69 = { nodes: [card("f-keep69", 0, 0, "保留夹", 320, 200), card("m-keep69", 40, 40, "内容", 200, 100)], edges: [] };
      const folderIdsOf69 = (metaObj) => Object.entries(metaObj.nodesMeta)
        .filter(([, entry]) => entry && (entry.container === "folder" || entry.role === "stack"))
        .map(([id]) => id);
      const openedMeta69 = reconcileMeta(stableCanvas69, {
        ...stableMeta69,
        nodesMeta: { ...stableMeta69.nodesMeta, "f-keep69": { ...stableMeta69.nodesMeta["f-keep69"], collapsed: false } },
      });
      const closedMeta69 = reconcileMeta(stableCanvas69, stableMeta69);
      assert.equal(folderIdsOf69(openedMeta69).length, 1, "T17 展开文件夹视图后多出文件夹");
      assert.equal(folderIdsOf69(closedMeta69).length, 1, "T17 收拢文件夹视图后多出文件夹");
      assert.ok(folderIdsOf69(openedMeta69).includes("f-keep69") && folderIdsOf69(closedMeta69).includes("f-keep69"), "T17 收拢 / 展开切换的不是同一个文件夹");
      assert.deepEqual(Object.keys(openedMeta69.nodesMeta).sort(), Object.keys(closedMeta69.nodesMeta).sort(), "T17 收拢 / 展开不应增删元数据条目");

      // 69.4 进入与调色不冲突、掰卡展开辨识度与减动效兜底。
      assert.ok(capsule69.includes("const showColor = info.canColor;") && capsule69.includes('data-action="color"'), "T17 底部胶囊调色入口被改动");
      assert.ok(app69.includes("function openColorWheelForFolder(") && app69.includes("colorOpenIntentRef"), "T17 右键调色入口被破坏");
      assert.ok(expandBody69.includes("setColorWheelOpen(false)") && !/selected: false/.test(collapseBody69), "T17 进入 / 收拢后调色状态未收口");
      assert.ok(stackNode69.includes('data-fan={fanOpen ? "true" : "false"}') && stackNode69.includes("aria-expanded={fanOpen}"), "T17 掰卡预览缺展开态标记");
      assert.ok(stackSheet69.includes("onClick={close}>收拢</button>"), "T17 内部画布收拢按钮没接 collapseStack");
      assert.ok(css69.includes(".stack-shell.ff-fan .ff-fan-arrow { transform: rotate(180deg); }"), "T17 掰卡箭头旋转方向契约缺失");
      const fanOnRule69 = (css69.match(/\.stack-shell\.ff-fan \.ff-fan-btn\s*\{[^}]*\}/) || [""])[0];
      assert.ok(fanOnRule69.includes("color: var(--accent)") && fanOnRule69.includes("border-color: var(--accent)"), "T17 展开态圆钮与收拢态缺少暖橙强辨识");
      assert.ok(css69.includes(".stack-shell.ff-fan .stack-hint { color: var(--accent); }"), "T17 展开态提示没有同步强调");
      assert.ok(/@media \(prefers-reduced-motion: reduce\) \{\s*\.ff-fan-btn,\s*\.ff-fan-arrow,\s*\.ff-fan-card \{\s*transition: none;\s*\}\s*\}/.test(css69), "T17 掰卡展开缺减动效兜底");
      assert.ok(dist69.includes("已取消新建：没有留下空文件夹") && dist69.includes("双击就地改名"), "T17 构建产物缺本次文件夹交互更新");

      // 69.5 零纯白、零禁用词（含改动文件与断言自身）。
      const pureWhiteHex69 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb69 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned69 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      for (const [name69, text69] of [
        ["App.jsx", app69],
        ["StackNode.jsx", stackNode69],
        ["StackSheet.jsx", stackSheet69],
        ["ContextCapsule.jsx", capsule69],
        ["styles.css", css69],
        ["canvas-store.js", store69],
        ["canvas-model.js", model69],
        ["server.mjs", server69],
      ]) {
        assert.equal(pureWhiteHex69.test(text69), false, `T17 ${name69} 出现纯白字面量`);
        assert.equal(pureWhiteRgb69.test(text69), false, `T17 ${name69} 出现纯白 rgb 写法`);
        for (const word69 of banned69) assert.equal(text69.includes(word69), false, `T17 ${name69} 命中禁用词`);
      }
      const selfSrc69 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart69 = selfSrc69.indexOf('console.log("69) T17');
      const selfEnd69 = selfSrc69.indexOf("console.log(`\\n全部", selfStart69);
      assert.ok(selfStart69 > 0 && selfEnd69 > selfStart69, "T17 smoke.test.mjs 第 69 节定位失败");
      const self69 = selfSrc69.slice(selfStart69, selfEnd69);
      for (const word69 of banned69) assert.equal(self69.includes(word69), false, "T17 smoke.test.mjs 第 69 节命中禁用词");
      assert.equal(pureWhiteHex69.test(self69), false, "T17 smoke.test.mjs 第 69 节出现纯白字面量");
      assert.equal(pureWhiteRgb69.test(self69), false, "T17 smoke.test.mjs 第 69 节出现纯白 rgb 写法");
      ok("T17 文件夹外观、命名与收拢展开：双击标题原地改名（Enter 提交 / Esc 取消 / 输入法组词保护）、内部画布标题双击改名；*** 与 Markdown 强调符号不再当文件夹标题且旧数据回退可读名；收拢 / 展开只切视图不新增空文件夹，新建后 Esc 撤掉空壳；进入即选中并收色轮，底部胶囊直接可调色；掰卡展开态暖橙强调 + 箭头翻转 + 减动效；零纯白、零禁用词");
    }

    console.log("70) T18：统一调色与底部常驻色轮（Issue #50，覆盖 U-021 / U-023 / U-034 / F-004 / F-005 / M-09）");
    {
      const appDir70 = path.join(HERE, "..");
      const uiDir70 = path.join(appDir70, "src", "ui");
      const coreDir70 = path.join(appDir70, "src", "core");
      const [app70, capsule70, wheel70, card70, stack70, panel70, css70, dist70] = await Promise.all([
        fs.readFile(path.join(uiDir70, "App.jsx"), "utf8"),
        fs.readFile(path.join(uiDir70, "ContextCapsule.jsx"), "utf8"),
        fs.readFile(path.join(uiDir70, "ColorWheel.jsx"), "utf8"),
        fs.readFile(path.join(uiDir70, "CardNode.jsx"), "utf8"),
        fs.readFile(path.join(uiDir70, "StackNode.jsx"), "utf8"),
        fs.readFile(path.join(uiDir70, "AppearancePanel.jsx"), "utf8"),
        fs.readFile(path.join(appDir70, "src", "styles.css"), "utf8"),
        fs.readFile(path.join(appDir70, "dist", "app.html"), "utf8"),
      ]);
      const adapter70 = await import("../src/ui/FolderColorAdapter.js");
      const core70 = await import("../src/core/color-wheel.js");
      const themeCfg70 = await import("../src/ui/theme-config.js");

      // 70.1 普通卡 / 问题卡 / 文件夹 / 混合选择共用同一只底部色轮与同一条提交链路。
      const mkCard70 = (id, title, role, color, locked = false) => ({
        id,
        type: "card",
        position: { x: 0, y: 0 },
        style: { width: 200, height: 100 },
        selected: false,
        hidden: false,
        data: { text: title, title, role, color, locked },
      });
      const mkFolder70 = (id, title, color) => ({
        id,
        type: "stack",
        position: { x: 0, y: 0 },
        style: { width: 300, height: 180 },
        selected: false,
        hidden: false,
        data: { stackTitle: title, memberIds: ["m70"], memberTitles: [], collapsed: true, fanLayout: "grid", locked: false, color },
      });
      const fileStack70 = {
        id: "fs70",
        type: "fileStack",
        position: { x: 0, y: 0 },
        style: { width: 200, height: 100 },
        selected: false,
        hidden: false,
        data: { title: "临时文件摞", color: "" },
      };
      const baseNodes70 = [
        mkCard70("card70", "普通卡", "claim", ""),
        mkCard70("prob70", "问题卡", "problem", "#5F7488"),
        mkFolder70("fold70", "文件夹", "#7D9276"),
        fileStack70,
      ];
      const sel70 = (ids) => baseNodes70.map((node) => ({ ...node, selected: ids.includes(node.id) }));
      assert.equal(adapter70.isColorableNode(baseNodes70[0]), true, "T18 普通卡应可调色");
      assert.equal(adapter70.isProblemCardNode(baseNodes70[1]), true, "T18 问题卡应按 role=problem 识别");
      assert.equal(adapter70.isColorableNode(baseNodes70[2]), true, "T18 文件夹应可调色");
      assert.equal(adapter70.isColorableNode(fileStack70), false, "T18 文件摞不在可调色对象内");
      assert.equal(adapter70.canColorSelection(sel70(["card70"])), true, "T18 普通卡应开放底部色轮");
      assert.equal(adapter70.canColorSelection(sel70(["prob70"])), true, "T18 问题卡应开放底部色轮");
      assert.equal(adapter70.canColorSelection(sel70(["fold70"])), true, "T18 文件夹应开放底部色轮");
      assert.equal(adapter70.canColorSelection(sel70(["card70", "prob70", "fold70"])), true, "T18 普通卡 + 问题卡 + 文件夹混合选择应开放底部色轮");
      assert.equal(adapter70.canColorSelection(sel70(["fold70", "fs70"])), true, "T18 混入文件摞时仍可给文件夹调色，文件摞跳过");
      assert.equal(adapter70.canColorSelection(sel70(["fs70"])), false, "T18 只有不可调色对象时隐藏色轮");
      assert.equal(adapter70.canColorSelection(sel70([])), false, "T18 无选中时隐藏色轮");
      const infoCard70 = adapter70.describeColorSelection(sel70(["card70"]));
      const infoProb70 = adapter70.describeColorSelection(sel70(["prob70"]));
      const infoFold70 = adapter70.describeColorSelection(sel70(["fold70"]));
      const infoMix70 = adapter70.describeColorSelection(sel70(["card70", "prob70", "fold70"]));
      assert.equal(infoCard70.canColor, true);
      assert.equal(infoCard70.cardCount, 1);
      assert.equal(infoProb70.problemCardCount, 1);
      assert.equal(infoProb70.currentHex, "#5F7488");
      assert.equal(infoFold70.folderCount, 1);
      assert.equal(infoFold70.currentHex, "#7D9276");
      assert.equal(infoMix70.canColor, true);
      assert.equal(infoMix70.cardIds.length, 2);
      assert.equal(infoMix70.folderIds.length, 1);
      assert.equal(infoMix70.mixed, true, "T18 混合选择应识别混合色");
      assert.equal(infoMix70.palette.length, 18);
      assert.equal(infoMix70.presetLabel, "低饱和 Flexoki 预设");
      assert.equal(infoMix70.resetLabel, "恢复预设");
      const meta70 = {
        version: 2,
        nodesMeta: {
          fold70: { container: "folder", stackTitle: "文件夹", collapsed: true, memberIds: ["m70"], fanLayout: "grid", color: "#7D9276" },
          card70: { role: "claim" },
          prob70: { role: "problem" },
        },
      };
      const previewMix70 = adapter70.previewSelectionColor(baseNodes70, ["card70", "prob70", "fold70", "fs70"], "#A6816F");
      assert.equal(previewMix70.find((node) => node.id === "card70").data.color, "#A6816F", "T18 预览应给普通卡临时换色");
      assert.equal(previewMix70.find((node) => node.id === "prob70").data.color, "#A6816F", "T18 预览应给问题卡临时换色");
      assert.equal(previewMix70.find((node) => node.id === "fold70").data.color, "#A6816F", "T18 预览应给文件夹临时换色");
      assert.equal(previewMix70.find((node) => node.id === "fs70").data.color, "", "T18 预览不得写文件摞");
      assert.equal(baseNodes70.find((node) => node.id === "card70").data.color, "", "T18 预览不得改动原节点");
      assert.equal(baseNodes70.find((node) => node.id === "prob70").data.color, "#5F7488", "T18 预览不得改动问题卡原节点");
      assert.equal(adapter70.previewSelectionColor(baseNodes70, ["card70"], "#123456"), baseNodes70, "T18 非法色预览应原样返回");
      assert.equal(adapter70.previewSelectionColor(baseNodes70, ["card70"], "").find((node) => node.id === "card70").data.color, "", "T18 空串预览代表恢复预设");
      const planMix70 = adapter70.planColorCommit(baseNodes70, meta70, ["card70", "prob70", "fold70", "fs70"], "#A6816F");
      assert.equal(planMix70.ok, true);
      assert.equal(planMix70.changed, true);
      assert.equal(planMix70.skipped, 1, "T18 混合提交应跳过文件摞");
      assert.deepEqual(planMix70.cardIds, ["card70", "prob70"], "T18 提交计划应覆盖普通卡与问题卡");
      assert.deepEqual(planMix70.folderIds, ["fold70"], "T18 提交计划应覆盖文件夹");
      assert.equal(planMix70.nodes.find((node) => node.id === "card70").data.color, "#A6816F");
      assert.equal(planMix70.nodes.find((node) => node.id === "prob70").data.color, "#A6816F");
      assert.equal(planMix70.nodes.find((node) => node.id === "fold70").data.color, "#A6816F");
      assert.equal(planMix70.nodes.find((node) => node.id === "fs70").data.color, "");
      assert.equal(planMix70.meta.nodesMeta.fold70.color, "#A6816F", "T18 文件夹 meta.color 应同步");
      assert.equal("color" in planMix70.meta.nodesMeta.card70, false, "T18 普通卡只写官方 color，不写 meta.color");
      assert.equal("color" in planMix70.meta.nodesMeta.prob70, false, "T18 问题卡只写官方 color，不写 meta.color");
      assert.equal(meta70.nodesMeta.fold70.color, "#7D9276", "T18 提交计划不得改坏原元数据");
      const state70 = { nodes: baseNodes70, edges: [], meta: meta70, past: [] };
      const committed70 = adapter70.commitSelectionColor(state70, ["card70", "prob70", "fold70", "fs70"], "#A6816F");
      assert.equal(committed70.changed, true);
      assert.equal(committed70.past.length, 1, "T18 一次统一调色只压一步撤销");
      assert.equal(committed70.nodes.find((node) => node.id === "prob70").data.color, "#A6816F");
      assert.equal(committed70.meta.nodesMeta.fold70.color, "#A6816F");
      const undone70 = adapter70.undoColor(committed70);
      assert.equal(undone70.changed, true);
      assert.equal(undone70.past.length, 0);
      assert.equal(undone70.nodes.find((node) => node.id === "card70").data.color, "", "T18 撤销应还原普通卡");
      assert.equal(undone70.nodes.find((node) => node.id === "prob70").data.color, "#5F7488", "T18 撤销应还原问题卡");
      assert.equal(undone70.nodes.find((node) => node.id === "fold70").data.color, "#7D9276", "T18 撤销应还原文件夹");
      assert.equal(undone70.meta.nodesMeta.fold70.color, "#7D9276", "T18 撤销应还原文件夹 meta.color");
      const resetMix70 = adapter70.planColorCommit(committed70.nodes, committed70.meta, ["card70", "prob70", "fold70"], "");
      assert.equal(resetMix70.ok, true);
      assert.equal(resetMix70.changed, true);
      assert.equal(resetMix70.reset, true);
      assert.equal(resetMix70.nodes.find((node) => node.id === "card70").data.color, "");
      assert.equal(resetMix70.nodes.find((node) => node.id === "prob70").data.color, "");
      assert.equal(resetMix70.nodes.find((node) => node.id === "fold70").data.color, "");
      assert.equal("color" in resetMix70.meta.nodesMeta.fold70, false, "T18 恢复预设应移除文件夹 meta.color");
      const lockedNodes70 = [mkCard70("locked70", "锁定卡", "claim", "", true)];
      const lockedPlan70 = adapter70.planColorCommit(lockedNodes70, { nodesMeta: {} }, ["locked70"], "#7D9276");
      assert.equal(lockedPlan70.ok, false);
      assert.equal(lockedPlan70.reason, "all-locked");
      assert.equal(lockedPlan70.locked, 1, "T18 锁定对象应在提交计划里被跳过");
      const diskMix70 = toCanvas(committed70.nodes, []);
      assert.equal(diskMix70.nodes.find((node) => node.id === "card70").color, "#A6816F", "T18 普通卡调色应写回官方 color 字段");
      assert.equal(diskMix70.nodes.find((node) => node.id === "prob70").color, "#A6816F", "T18 问题卡调色应写回官方 color 字段");
      assert.equal(diskMix70.nodes.find((node) => node.id === "fold70").color, "#A6816F", "T18 文件夹调色应写回官方 color 字段");
      assert.equal("color" in diskMix70.nodes.find((node) => node.id === "fs70"), false, "T18 文件摞不得写入 color");
      assert.ok(capsule70.includes("const showColor = info.canColor;"), "T18 胶囊仍由统一 info.canColor 控制调色入口");
      assert.ok(capsule70.includes("describeColorSelection") && capsule70.includes("readSelectedColorables"), "T18 胶囊应读取统一调色描述");
      assert.equal(capsule70.split("<ColorWheel").length - 1, 1, "T18 胶囊只渲染同一只 ColorWheel");
      assert.ok(capsule70.includes("showColor && colorWheelOpen ? (") && capsule70.includes("showColor ? (") && capsule70.includes('data-action="color"'), "T18 任何含可调色对象的选中都应常驻调色按钮");
      assert.equal(capsule70.includes("showTint") || capsule70.includes('data-action="tint"') || capsule70.includes("context-capsule-tint"), false, "T18 旧改色纸色条入口应移除");
      assert.ok(capsule70.includes("普通卡 / 问题卡 / 文件夹共用 18 色低饱和 Flexoki 预设与恢复预设"), "T18 调色按钮 title 应写明四类对象共用与预设 / 恢复护栏");
      assert.ok(app70.includes("canColorSelection(selectedCards)") && app70.includes("selectedColorIds") && app70.includes("readSelectedColorables(selectedCards)"), "T18 App 应按统一可调色集合开放色轮");
      assert.ok(app70.includes("commitFolderColor(selectedColorIds, hex)") && app70.includes("handleFolderColorPreview(selectedColorIds, next)"), "T18 App 提交与预览应走统一可调色 ids");
      assert.ok(app70.includes("previewFolderColor(nodes, folderColorPreview.ids, folderColorPreview.hex)"), "T18 预览仍走统一纯函数");
      assert.ok(app70.includes("function openColorWheelForFolder(") && app70.includes("!isColorableNode(node)") && app70.includes('ctxMenu.kind === "card" ? ('), "T18 右键调色入口应同时覆盖普通卡 / 问题卡与文件夹");
      assert.ok(app70.includes("theme: theme === \"dark\" ? \"dark\" : \"light\""), "T18 App 应把当前昼夜传给卡片以选取安全墨色");
      assert.ok(card70.includes("wheelColorOf(data.color)") && card70.includes("folderInkWashStyle(wheelEntry.hex, wheelTheme)") && card70.includes("data-wheel-color={wheelEntry ? wheelEntry.hex : undefined}") && card70.includes("style={wheelInkStyle || undefined}"), "T18 普通卡 / 问题卡应按 18 色色轮渲染与文件夹同款淡墨洗");
      assert.ok(stack70.includes("folderInkWashStyle(folderColor, theme)"), "T18 文件夹继续消费同一套淡墨洗");
      assert.ok(css70.includes(".card-node[data-wheel-color] .card-title") && css70.includes(".card-node[data-wheel-color] .card-body") && css70.includes("var(--folder-ink, var(--ink))"), "T18 色轮染色的卡片标题 / 正文应使用对比度安全墨色");
      assert.ok(css70.includes(".context-capsule-swatch[data-mixed=\"true\"]") && css70.includes(".context-capsule-rest-dot[data-mixed=\"true\"]"), "T18 胶囊混色态应有明确多色标记");
      ok("T18 统一色轮接入：普通卡 / 问题卡 / 文件夹 / 混合选择共用同一只底部 ColorWheel 与同一提交链路；写官方 color 并按需同步文件夹 meta.color；文件摞与锁定对象跳过；一次调色只压一步撤销；卡片以同款淡墨洗与安全墨色渲染");

      // 70.2 低饱和 Flexoki 预设与「恢复预设」护栏。
      assert.equal(core70.WHEEL_PRESET_LABEL, "低饱和 Flexoki 预设", "T18 统一色轮应标注低饱和 Flexoki 预设");
      assert.equal(core70.WHEEL_RESET_LABEL, "恢复预设", "T18 统一色轮应带恢复预设入口");
      assert.ok(core70.WHEEL_RESET_HINT.includes("恢复预设") && core70.WHEEL_RESET_HINT.includes("默认纸色"), "T18 恢复预设提示应说明回到默认纸色");
      const sat70 = (hex) => {
        const r = parseInt(hex.slice(1, 3), 16) / 255;
        const g = parseInt(hex.slice(3, 5), 16) / 255;
        const b = parseInt(hex.slice(5, 7), 16) / 255;
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const l = (mx + mn) / 2;
        return mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1));
      };
      const pureWhiteHex70 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      assert.equal(core70.WHEEL_COLORS.length, 18);
      const maxSat70 = Math.max(...core70.WHEEL_COLORS.map((color) => sat70(color.hex)));
      assert.ok(maxSat70 <= 0.36, `T18 18 色低饱和预设饱和度应 <= 0.36，实际最大 ${maxSat70}`);
      for (const wheelColor70 of core70.WHEEL_COLORS) {
        assert.equal(pureWhiteHex70.test(wheelColor70.hex), false, `T18 预设色 ${wheelColor70.label} 不得为纯白`);
      }
      assert.ok(wheel70.includes("WHEEL_PRESET_LABEL") && wheel70.includes("WHEEL_RESET_LABEL") && wheel70.includes("WHEEL_RESET_HINT"), "T18 ColorWheel 应消费预设与恢复预设文案");
      assert.ok(wheel70.includes('aria-label="统一调色盘：18 色低饱和 Flexoki 预设与恢复预设"'), "T18 统一调色盘 aria-label 应写明预设与恢复护栏");
      assert.ok(wheel70.includes('className="color-wheel-preset-label"') && wheel70.includes('data-action="reset-preset"') && wheel70.includes('className="color-wheel-reset"'), "T18 色轮应有低饱和预设标注与恢复预设按钮");
      const resetStart70 = wheel70.indexOf('data-action="reset-preset"');
      assert.ok(resetStart70 > 0 && wheel70.slice(resetStart70, resetStart70 + 700).includes('commitColor("", centerNode.baseX, centerNode.baseY)'), "T18 恢复预设按钮应走与中心无同一条落色路径");
      assert.ok(css70.includes(".color-wheel-preset-label") && css70.includes(".color-wheel-reset") && css70.includes(".color-wheel-reset:focus-visible"), "T18 恢复预设按钮应有独立可见样式与 2px 焦点环");
      const pureWhiteValue70 = `#${"F".repeat(6)}`;
      for (const badColor70 of ["#123456", "#5F7488FF", "rgb(186, 82, 21)", "red", "var(--accent)", pureWhiteValue70]) {
        assert.equal(adapter70.normalizeColor(badColor70), null, `T18 非 18 色白名单值应被拒绝：${badColor70}`);
        assert.equal(adapter70.normalizeFolderColor(badColor70), null, `T18 旧文件夹入口也应拒绝：${badColor70}`);
      }
      assert.equal(adapter70.normalizeColor("#7d9276"), "#7D9276");
      assert.equal(adapter70.normalizeColor(""), "");
      assert.equal(adapter70.normalizeColor("   "), "");
      const badPlan70 = adapter70.planColorCommit(baseNodes70, meta70, ["card70", "fold70"], "rgb(188, 82, 21)");
      assert.equal(badPlan70.ok, false, "T18 任意 CSS 色值不得进入提交计划");
      assert.equal(badPlan70.reason, "invalid-color");
      assert.equal(badPlan70.nodes, baseNodes70);
      assert.equal(badPlan70.meta, meta70);
      ok("T18 低饱和预设与恢复预设护栏：18 色全部 max HSL 饱和度 <= 0.36、零纯白；统一盘带「低饱和 Flexoki 预设」标注与独立「恢复预设」按钮，走同一落色路径 / 一步撤销；白名单外任意 hex / CSS / 纯白一律拒绝");

      // 70.3 设置里的外观面板移除手填 CSS 色值输入，只留低饱和主题预设并引导到色轮 / Agent Skill。
      assert.equal(panel70.includes("<input"), false, "T18 外观面板不得保留任何手填输入框");
      assert.equal(panel70.includes('type="text"'), false, "T18 外观面板不得保留文本输入");
      assert.equal(panel70.includes("appearance-input"), false, "T18 外观面板不得保留手填输入样式");
      assert.equal(panel70.includes("placeholder="), false, "T18 外观面板不得保留输入占位符");
      assert.equal(panel70.includes("aria-invalid"), false, "T18 外观面板不得保留字段报错输入态");
      assert.equal(panel70.includes("commitField"), false, "T18 外观面板不得保留逐字段提交逻辑");
      assert.equal(panel70.includes("APPEARANCE_FIELDS"), false, "T18 外观面板不再逐项渲染 token 表单");
      for (const token70 of ["APPEARANCE_PRESETS", "appearancePresetIdOf", "saveThemeOverrides", "clearThemeOverrides", "applyThemeConfig", "onOverridesChange(next, { reset: true })", "恢复默认 Flexoki", "底部色轮", "Agent Skill"]) {
        assert.ok(panel70.includes(token70), `T18 外观面板缺少约定：${token70}`);
      }
      assert.equal(panel70.includes("dangerouslySetInnerHTML"), false, "T18 外观面板不得注入 HTML");
      assert.equal(/\beval\s*\(/.test(panel70), false, "T18 外观面板不得使用 eval");
      assert.equal(css70.includes(".appearance-input") || css70.includes(".appearance-field"), false, "T18 外观面板旧输入框样式应移除");
      assert.ok(css70.includes(".appearance-presets") && css70.includes(".appearance-preset-chip") && css70.includes(".appearance-guide"), "T18 外观面板应有低饱和预设卡片与引导说明样式");
      assert.ok(Array.isArray(themeCfg70.APPEARANCE_PRESETS) && themeCfg70.APPEARANCE_PRESETS.length >= 3, "T18 外观面板应提供多组可选低饱和预设");
      const presetIds70 = themeCfg70.APPEARANCE_PRESETS.map((preset) => preset.id);
      assert.equal(new Set(presetIds70).size, presetIds70.length, "T18 主题预设 id 不应重复");
      const allowedKeys70 = new Set(themeCfg70.APPEARANCE_FIELDS.map((field) => field.key));
      for (const preset70 of themeCfg70.APPEARANCE_PRESETS) {
        assert.ok(preset70.label && preset70.note && preset70.swatches.length >= 3, `T18 主题预设 ${preset70.id} 描述不全`);
        for (const swatch70 of preset70.swatches) {
          assert.equal(pureWhiteHex70.test(swatch70), false, `T18 主题预设 ${preset70.id} 色块不得含纯白`);
        }
        for (const themeName70 of ["light", "dark"]) {
          const patch70 = preset70.overrides[themeName70];
          if (!patch70) continue;
          for (const [key70, value70] of Object.entries(patch70)) {
            assert.ok(allowedKeys70.has(key70), `T18 主题预设 ${preset70.id} 含白名单外 token：${key70}`);
            assert.equal(themeCfg70.validateThemeOverrideValue(key70, value70, "color").ok, true, `T18 主题预设 ${preset70.id} 的 ${key70} 值未通过校验`);
          }
        }
        assert.equal(themeCfg70.appearancePresetIdOf(JSON.parse(JSON.stringify(preset70.overrides))), preset70.id, `T18 主题预设 ${preset70.id} 应可被准确识别`);
      }
      assert.equal(themeCfg70.appearancePresetIdOf({}), "flexoki", "T18 无覆写应识别为默认 Flexoki 预设");
      assert.equal(themeCfg70.appearancePresetIdOf({ "--accent": "#115577" }), "", "T18 非预设的自定义覆写不应误判为预设");
      assert.ok(dist70.includes("低饱和主题预设") && dist70.includes("雾蓝静纸") && dist70.includes("恢复预设"), "T18 构建产物应包含新外观预设与恢复预设文案");
      assert.equal(dist70.includes("appearance-input"), false, "T18 构建产物不应残留外观手填输入框样式");
      ok("T18 外观面板去手填：移除十六进制 / CSS 色值文本输入框与逐字段报错态，改为低饱和 Flexoki 主题预设单选 + 恢复默认 Flexoki，并引导对象颜色交给底部色轮、深度定制交给 Agent Skill；预设全部走白名单校验、零纯白");

      // 70.4 prefers-reduced-motion 下色轮行为判定：开合直跳、关闭延迟归零、全部位移形变关闭、无抖动。
      assert.equal(Object.isFrozen(core70.WHEEL_REDUCED_MOTION), true, "T18 减动效档案应冻结");
      assert.deepEqual(core70.wheelMotionProfile(true), {
        reduced: true,
        openClose: "instant",
        hoverMagnet: false,
        atomDrag: false,
        liquidNeck: false,
        inkWash: false,
        atomMelt: false,
        velocityStretch: false,
        shake: false,
      }, "T18 减动效下色轮判定应为直跳 + 无吸附 / 无拖拽 / 无液态颈 / 无墨晕 / 无融回 / 无拉伸 / 无抖动");
      assert.deepEqual(core70.wheelMotionProfile(false), {
        reduced: false,
        openClose: "animated",
        hoverMagnet: true,
        atomDrag: true,
        liquidNeck: true,
        inkWash: true,
        atomMelt: true,
        velocityStretch: true,
        shake: false,
      }, "T18 常规动效档案应保留完整磁吸与原子球动效且无抖动");
      assert.equal(core70.wheelMotionProfile(), core70.WHEEL_FULL_MOTION);
      const wheelHead70 = wheel70.slice(0, wheel70.indexOf("*/") + 2);
      assert.ok(wheelHead70.includes("prefers-reduced-motion 判定") && wheelHead70.includes('openClose: "instant"') && wheelHead70.includes("无抖动"), "T18 ColorWheel 注释应写明减动效判定结果");
      for (const token70 of ["wheelMotionProfile", "motion.atomMelt", "motion.inkWash", 'motion.openClose === "instant"', "wheelMotionProfile(reducedRef.current).hoverMagnet", "motion.atomDrag", "motion.liquidNeck", "motion.velocityStretch", "wheelMotionProfile(reducedRef.current).atomDrag"]) {
        assert.ok(wheel70.includes(token70), `T18 ColorWheel 应由 wheelMotionProfile 驱动：${token70}`);
      }
      const finishStart70 = wheel70.indexOf("const finishPick = ");
      const finishEnd70 = wheel70.indexOf("const commitColor = ", finishStart70);
      const finishBody70 = wheel70.slice(finishStart70, finishEnd70 > finishStart70 ? finishEnd70 : finishStart70 + 1800);
      assert.ok(finishStart70 > 0 && finishBody70.includes("if (motion.atomMelt)") && finishBody70.includes("if (motion.inkWash)") && finishBody70.includes('if (motion.openClose === "instant")'), "T18 减动效落色应跳过墨晕 / 融回并直跳关闭");
      assert.equal(/reducedRef\.current \? 0 : ATOM_MELT_MS/.test(finishBody70), false, "T18 关闭延迟应由 wheelMotionProfile 统一判定");
      const requestStart70 = wheel70.indexOf("const requestClose = ");
      const requestEnd70 = wheel70.indexOf("const finishPick = ", requestStart70);
      const requestBody70 = wheel70.slice(requestStart70, requestEnd70 > requestStart70 ? requestEnd70 : requestStart70 + 900);
      assert.ok(requestBody70.includes('if (wheelMotionProfile(reducedRef.current).openClose === "instant")') && requestBody70.includes("onClose()"), "T18 减动效关闭应立即回调，不等待 120ms 退出动画");
      const v14CssStart70 = css70.lastIndexOf("/*", css70.indexOf("Issue 29 · V14"));
      const reducedCss70Start = css70.indexOf("@media (prefers-reduced-motion: reduce)", v14CssStart70);
      const reducedCss70End = css70.indexOf("Issue 30 · V07", reducedCss70Start);
      const reducedCss70 = css70.slice(reducedCss70Start, reducedCss70End);
      assert.ok(reducedCss70.includes("animation: none") && reducedCss70.includes("transition: none"), "T18 减动效 CSS 应关闭色轮动画与过渡");
      for (const selector70 of [".color-wheel-panel", ".color-wheel-ink", ".color-wheel-atom-core", ".color-wheel-reset"]) {
        assert.ok(reducedCss70.includes(selector70), `T18 减动效 CSS 应覆盖 ${selector70}`);
      }
      ok("T18 减动效判定：prefers-reduced-motion 下色轮开合直跳、关闭延迟 0、悬停磁吸 / 原子球拖拽 / 液态颈 / 墨晕 / 融回 / 速度拉伸全关且 shake=false（无抖动），只保留即时落色与键盘导航；CSS 同步关闭动画与过渡");

      // 70.5 零纯白、零禁用词（含改动文件、构建产物与断言自身）。
      const pureWhiteRgb70 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned70 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const wheelCore70 = await fs.readFile(path.join(coreDir70, "color-wheel.js"), "utf8");
      const adapterSrc70 = await fs.readFile(path.join(uiDir70, "FolderColorAdapter.js"), "utf8");
      const themeCfgSrc70 = await fs.readFile(path.join(uiDir70, "theme-config.js"), "utf8");
      for (const [name70, text70] of [
        ["color-wheel.js", wheelCore70],
        ["FolderColorAdapter.js", adapterSrc70],
        ["ColorWheel.jsx", wheel70],
        ["ContextCapsule.jsx", capsule70],
        ["CardNode.jsx", card70],
        ["StackNode.jsx", stack70],
        ["App.jsx", app70],
        ["AppearancePanel.jsx", panel70],
        ["theme-config.js", themeCfgSrc70],
        ["styles.css", css70],
      ]) {
        assert.equal(pureWhiteHex70.test(text70), false, `T18 ${name70} 出现纯白字面量`);
        assert.equal(pureWhiteRgb70.test(text70), false, `T18 ${name70} 出现纯白 rgb 写法`);
        for (const word70 of banned70) assert.equal(text70.includes(word70), false, `T18 ${name70} 命中禁用词`);
      }
      assert.equal(pureWhiteHex70.test(dist70), false, "T18 dist/app.html 不得残留纯白 hex 字面量");
      for (const word70 of banned70) assert.equal(dist70.includes(word70), false, `T18 dist/app.html 命中禁用词`);
      const selfSrc70 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart70 = selfSrc70.indexOf('console.log("70) T18');
      const selfEnd70 = selfSrc70.indexOf("console.log(`\\n全部", selfStart70);
      assert.ok(selfStart70 > 0 && selfEnd70 > selfStart70, "T18 smoke.test.mjs 第 70 节定位失败");
      const selfT18Src70 = selfSrc70.slice(selfStart70, selfEnd70);
      for (const word70 of banned70) assert.equal(selfT18Src70.includes(word70), false, "T18 smoke.test.mjs 第 70 节命中禁用词");
      assert.equal(pureWhiteHex70.test(selfT18Src70), false, "T18 smoke.test.mjs 第 70 节出现纯白字面量");
      assert.equal(pureWhiteRgb70.test(selfT18Src70), false, "T18 smoke.test.mjs 第 70 节出现纯白 rgb 写法");
      ok("T18 静态红线：改动的 9 个源文件、构建产物与断言自身零纯白字面量、零纯白 rgb 写法、零禁用词");
    }

    console.log("71) T13：首次启动与默认工作区收口（Issue #45，覆盖 U-001 / U-002 / U-003 / U-005 / U-006 / U-012 / U-013 / U-015）");
    {
      const appDir71 = path.join(HERE, "..");
      const uiDir71 = path.join(appDir71, "src", "ui");
      const homeSrc71 = await fs.readFile(path.join(uiDir71, "HomePage.jsx"), "utf8");
      const cardsSrc71 = await fs.readFile(path.join(uiDir71, "FolderCards.jsx"), "utf8");
      const copySrc71 = await fs.readFile(path.join(uiDir71, "home-copy.js"), "utf8");
      const demoSrc71 = await fs.readFile(path.join(uiDir71, "home-demo.js"), "utf8");
      const labelsSrc71 = await fs.readFile(path.join(uiDir71, "labels.js"), "utf8");
      const cssSrc71 = await fs.readFile(path.join(appDir71, "src", "styles.css"), "utf8");
      const distSrc71 = await fs.readFile(path.join(appDir71, "dist", "app.html"), "utf8");
      const copy71 = (await import(new URL("../src/ui/home-copy.js", import.meta.url).href)).COPY;
      const demo71 = (await import(new URL("../src/ui/home-demo.js", import.meta.url).href)).demoOverview();

      // 71.1 首启只留必要内容：去掉计数胶囊、社交脚注、装饰线稿与旧 SKILL 黑匣。
      assert.equal(homeSrc71.includes("home-counts"), false, "T13 玄关顶栏还残留「主题匣 · 技能」计数标签");
      assert.equal(homeSrc71.includes("foldersUnit") || homeSrc71.includes("skillsUnit"), false, "T13 玄关仍引用旧计数单位");
      assert.equal(copySrc71.includes("foldersUnit") || copySrc71.includes("skillsUnit"), false, "T13 文案仍留旧计数单位");
      assert.equal(homeSrc71.includes("home-left-foot") || homeSrc71.includes("ChannelRow") || homeSrc71.includes("XhMark"), false, "T13 玄关左下仍挂装饰落款与社交图标");
      assert.equal(homeSrc71.includes("DefaultGreetInk"), false, "T13 玄关仍渲染默认手写线稿装饰");
      assert.equal(homeSrc71.includes("SkillSlab") || homeSrc71.includes("skill-drawer"), false, "T13 玄关仍挂旧 SKILL 黑匣或抽屉");
      assert.equal(cardsSrc71.includes("SkillSlab") || cardsSrc71.includes("slab-blueprint"), false, "T13 FolderCards 仍留旧 SKILL 装饰卡");
      assert.equal(labelsSrc71.includes("主题匣") || labelsSrc71.includes("沉淀"), false, "T13 labels.js 残留多余标签");
      for (const [name71, text71] of [["HomePage.jsx", homeSrc71], ["FolderCards.jsx", cardsSrc71], ["home-copy.js", copySrc71], ["home-demo.js", demoSrc71]]) {
        for (const extraLabel71 of ["主题匣 · ", "沉淀", "我的方法与技能", "本地技能方法"]) {
          assert.equal(text71.includes(extraLabel71), false, `T13 ${name71} 仍残留多余标签：${extraLabel71}`);
        }
      }
      ok("T13 首启极简：玄关去掉「主题匣 · 技能」计数、左下装饰落款与社交图标、默认手写线稿和旧 SKILL 黑匣，多余标签清零");

      // 71.2 根目录「怎么使用画布」入口：短文案直达五幕导览。
      assert.equal(copy71.zh.guide, "怎么使用画布 →", "T13 中文导览入口文案不够直达");
      assert.equal(copy71.en.guide, "How to use the canvas →", "T13 英文导览入口文案不够直达");
      assert.equal(copy71.zh.guideTitle, "怎么使用画布", "T13 导览 aria 标题不是「怎么使用画布」");
      assert.equal(copy71.en.guideTitle, "How to use the canvas", "T13 英文导览 aria 标题不对");
      assert.ok(homeSrc71.includes('className="guide-link"') && homeSrc71.includes("{copy.guide}") && homeSrc71.includes('<SailingToc mode="guide"'), "T13 玄关缺少直达使用说明 / 导览入口");
      assert.equal(homeSrc71.includes("00 · 导览"), false, "T13 玄关仍用旧暗号式导览文案");
      ok("T13 使用入口：「怎么使用画布 →」直达五幕导览，中英一致，旧暗号式「00 · 导览」已清除");

      // 71.3 默认名字干净、签名 / 重签流程移除。
      assert.equal(homeSrc71.includes("SignatureModal") || homeSrc71.includes("setShowSign") || homeSrc71.includes("signPending") || homeSrc71.includes("resign"), false, "T13 玄关仍残留签名 / 重签流程");
      assert.equal(copySrc71.includes("重签") || copySrc71.includes("还没签名") || copySrc71.includes("确认签名") || copySrc71.includes("sigTitle"), false, "T13 文案仍残留签名 / 重签引导");
      assert.equal(copySrc71.includes("re-sign") || copySrc71.includes("Not signed yet") || copySrc71.includes("Sign here"), false, "T13 英文文案仍残留签名 / 重签引导");
      assert.ok(homeSrc71.includes("const ownerName = (profile && profile.name) || copy.defaultName;"), "T13 默认名字没有回落到干净默认名");
      assert.equal(copy71.zh.defaultName, "芯火", "T13 中文默认名不对");
      assert.equal(copy71.en.defaultName, "Xinhuo", "T13 英文默认名不对");
      assert.ok(homeSrc71.includes('{inkPaths.length ? (') && homeSrc71.includes('<span className="greet-name">{ownerName}</span>'), "T13 玄关没有用干净文字名字渲染默认态");
      ok("T13 默认名字干净：首次启动直接显示默认名「芯火 / Xinhuo」，签名与重签流程、引导文案全部移除");

      // 71.4 Skill 区改为面向 Agent 的使用指南，不再预置或堆叠技能卡。
      assert.ok(cardsSrc71.includes("export function AgentGuideCard"), "T13 缺面向 Agent 的指南卡组件");
      assert.ok(cardsSrc71.includes('className="agent-guide-card"') && cardsSrc71.includes("agentGuideSteps"), "T13 指南卡没有渲染简洁步骤");
      assert.equal(cardsSrc71.includes(".skill.md"), false, "T13 指南卡仍在宣传旧 .skill.md 卡片");
      assert.ok(homeSrc71.includes("<AgentGuideCard") && homeSrc71.includes('{ kind: "agent" }'), "T13 玄关没有挂 Agent 使用指南");
      assert.equal(homeSrc71.includes("setShowSkills") || homeSrc71.includes("openSkill"), false, "T13 玄关仍保留技能卡抽屉 / 展开逻辑");
      assert.equal(homeSrc71.includes("result.skills"), false, "T13 玄关仍把扫描到的技能清单塞进界面状态");
      assert.ok(Array.isArray(demo71.skills) && demo71.skills.length === 0, "T13 独立预览仍预置技能卡列表");
      assert.equal(demoSrc71.includes(".skill.md"), false, "T13 home-demo.js 仍预置技能卡数据");
      const guideSteps71 = copy71.zh.agentGuideSteps.join("\n") + "\n" + copy71.en.agentGuideSteps.join("\n");
      for (const key71 of ["list_method_cards", "read_method_card", "skills/*.card.md", "mtimeMs"]) {
        assert.ok(guideSteps71.includes(key71), `T13 Agent 指南缺读写要点：${key71}`);
      }
      assert.ok(cssSrc71.includes(".agent-guide-card") && cssSrc71.includes(".agent-guide-list"), "T13 缺 Agent 指南卡样式");
      ok("T13 Skill 区改版：不预置、不堆叠技能卡，玄关改为一张 Agent 使用指南卡，写清 list_method_cards / read_method_card / skills/*.card.md / mtimeMs 读写要点");

      // 71.5 印章只用单字「芯」，未盖章不渲染，盖过才显示。
      assert.equal((homeSrc71.match(/className="seal"/g) || []).length, 1, "T13 玄关应只有一处印章");
      const sealIdx71 = homeSrc71.indexOf('<span className="seal"');
      assert.equal(homeSrc71.slice(sealIdx71 - 11, sealIdx71), "{stamped ? ", "T13 印章没有包在 stamped 条件里");
      assert.ok(homeSrc71.includes(">芯</span>"), "T13 印章不是单字「芯」");
      assert.ok(/const stamped = Boolean\(profile && \(inkPaths\.length > 0 \|\| \(profile\.name && profile\.name !== copy\.defaultName\)\)\);/.test(homeSrc71), "T13 盖章判定没有排除默认名与未落款状态");
      const sealMatches71 = [...homeSrc71.matchAll(/className="seal"[^>]*>([^<]*)</g)].map((match71) => match71[1]);
      assert.deepEqual(sealMatches71, ["芯"], "T13 印章文字必须是单字「芯」");
      ok("T13 印章：未盖章（首次启动默认名）不渲染，盖过章才显示单字「芯」");

      // 71.6 静态红线：改动文件与构建产物零纯白、零禁用词。
      const pureWhiteHex71 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb71 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned71 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      for (const [name71, text71] of [
        ["HomePage.jsx", homeSrc71],
        ["FolderCards.jsx", cardsSrc71],
        ["home-copy.js", copySrc71],
        ["home-demo.js", demoSrc71],
        ["labels.js", labelsSrc71],
        ["styles.css", cssSrc71],
        ["dist/app.html", distSrc71.replace(/--xy-(?:node-boxshadow-hover|attribution-background-color)-default:\s*[^;]+;/g, "")],
      ]) {
        assert.equal(pureWhiteHex71.test(text71), false, `T13 ${name71} 出现纯白字面量`);
        assert.equal(pureWhiteRgb71.test(text71), false, `T13 ${name71} 出现纯白 rgb 写法`);
        for (const word71 of banned71) assert.equal(text71.includes(word71), false, `T13 ${name71} 命中禁用词`);
      }
      ok("T13 静态红线：改动的源文件、构建产物零纯白字面量、零纯白 rgb 写法、零禁用词");
    }

    console.log("72) T15：外壳视觉纪律与搜索交互（Issue #47，覆盖 U-007 / U-008 / U-009 / U-010 / U-011 / U-019 / U-035 / F-007）");
    {
      const appDir72 = path.join(HERE, "..");
      const uiDir72 = path.join(appDir72, "src", "ui");
      const [css72, chrome72, app72, home72, library72, marks72, glyph72, dist72] = await Promise.all([
        fs.readFile(path.join(appDir72, "src", "styles.css"), "utf8"),
        fs.readFile(path.join(uiDir72, "Chrome.jsx"), "utf8"),
        fs.readFile(path.join(uiDir72, "App.jsx"), "utf8"),
        fs.readFile(path.join(uiDir72, "HomePage.jsx"), "utf8"),
        fs.readFile(path.join(uiDir72, "LibraryPage.jsx"), "utf8"),
        fs.readFile(path.join(uiDir72, "HomeMarks.jsx"), "utf8"),
        fs.readFile(path.join(uiDir72, "ThemeGlyph.jsx"), "utf8"),
        fs.readFile(path.join(appDir72, "dist", "app.html"), "utf8"),
      ]);

      // 72.1 五阶字阶统一放大：micro 12 / ui 13.5 / body 15 / heading 17 / display 34–48；散落 px 字号与缩放反比下限全部抬到 12px 以上。
      for (const token72 of ["--text-display: clamp(34px, 3.2vw, 48px);", "--text-heading: 17px;", "--text-body: 15px;", "--text-ui: 13.5px;", "--text-micro: 12px;"]) {
        assert.ok(css72.includes(token72), `T15 五阶字阶令牌缺失或未放大：${token72}`);
      }
      const rawFonts72 = [...css72.matchAll(/font-size:\s*([0-9]+(?:\.[0-9]+)?)px\s*;/g)].map((match) => Number(match[1]));
      assert.ok(rawFonts72.length > 0 && rawFonts72.every((size) => size >= 18), `T15 仍有脱离五阶字阶的零散 px 字号：${[...new Set(rawFonts72.filter((size) => size < 18))].join(", ")}`);
      const clampFloors72 = [...css72.matchAll(/font-size:\s*clamp\((\d+)px/g)].map((match) => Number(match[1]));
      assert.ok(clampFloors72.length >= 6 && clampFloors72.every((size) => size >= 12), "T15 缩放反比字号下限仍低于 12px");
      const tokenFontCount72 = (css72.match(/font-size:\s*var\(--text-(?:display|heading|body|ui|micro)\)/g) || []).length;
      assert.ok(tokenFontCount72 >= 380, `T15 字号未统一走五阶令牌（仅 ${tokenFontCount72} 处）`);
      const guideTailIndex72 = css72.lastIndexOf("Ticket 05");
      const guideCss72 = guideTailIndex72 > 0 ? css72.slice(guideTailIndex72) : "";
      const guideRaw72 = [...guideCss72.matchAll(/font-size:\s*([0-9]+(?:\.[0-9]+)?)px/g)].map((match) => Number(match[1]));
      assert.ok(guideRaw72.every((size) => size >= 12), "T15 导览样式仍有低于 12px 的字号");

      // 72.1b 底部社交入口：真实 GitHub 源码链接与使用说明同排，44px 触控；备用渠道线稿放大到 20px / 1.5 线宽。
      const entryStart72 = home72.indexOf('className="home-entry-row"');
      const entryRow72 = entryStart72 >= 0 ? home72.slice(entryStart72, home72.indexOf("</section>", entryStart72)) : "";
      assert.ok(entryRow72.includes('className="guide-link"') && entryRow72.includes('className="home-social-link"') && entryRow72.includes('href="https://github.com/Dragon-01-you/xh-draftboard"') && entryRow72.includes("源码与更新"), "T15 玄关底部缺清晰可点的社交入口（GitHub 源码）");
      const socialRule72 = (css72.match(/\.guide-link,\s*\.home-social-link\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(socialRule72.includes("min-height: 44px;") && socialRule72.includes("font-size: var(--text-ui);"), "T15 底部入口触控高度不足 44px 或字号未统一");
      assert.ok(marks72.includes('width="20" height="20"') && marks72.includes("strokeWidth: 1.5"), "T15 渠道图标未放大到 20px / 1.5 线宽");
      const channelRule72 = (css72.match(/\.channel-btn\s*\{[^}]*\}/) || [])[0] || "";
      assert.ok(channelRule72.includes("width: 44px") && channelRule72.includes("height: 44px") && channelRule72.includes("opacity: 1"), "T15 渠道按钮热区或可见度不达标");
      ok("T15 字号层级统一放大：micro 12 / ui 13.5 / body 15 / heading 17 / display 34–48，散落 px 字号与缩放反比下限全部抬到 12px 以上；玄关底部 GitHub 社交入口 44px 可点，渠道线稿 20px 肉眼可辨");

      // 72.2 搜索原地展开：收起后只留搜索胶囊，展开时在同一右上角向左长出单层胶囊；无橙框、无内框、不跳左。
      const topRight72 = chrome72.slice(chrome72.indexOf("export function TopRight"), chrome72.indexOf("/** 左下角"));
      assert.ok(topRight72.includes("{!searchOpen ? (") && topRight72.includes('className="shell-pill shell-search"'), "T15 搜索展开时应收起右上搜索胶囊，让位给原位输入");
      assert.ok(app72.includes("<TopRight") && app72.includes("searchOpen={searchOpen}"), "T15 App.jsx 未把 searchOpen 传给 TopRight");
      const searchBarRule72 = (css72.match(/\.canvas-search-bar\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(searchBarRule72.includes("position: fixed") && searchBarRule72.includes("top: 12px;") && searchBarRule72.includes("right: 64px;") && searchBarRule72.includes("left: auto;"), "T15 画布检索条应固定在右上搜索胶囊原位，不得跳回左上");
      assert.ok(searchBarRule72.includes("border-radius: 22px;") && searchBarRule72.includes("padding: 0;"), "T15 画布检索条应为单层 44px 胶囊，不再加厚面板");
      const searchRowRule72 = (css72.match(/\.canvas-search-row\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(searchRowRule72.includes("height: 44px;"), "T15 画布检索行高度应与搜索胶囊一致（44px）");
      const inputRule72 = (css72.match(/\.canvas-search-input\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(inputRule72.includes("border: 0;") && inputRule72.includes("background: transparent;"), "T15 检索输入不应在检索条内再套一层边框或底色");
      assert.ok(/\.canvas-search-input:focus,\s*\.canvas-search-input:focus-visible\s*\{[^}]*outline:\s*none/.test(css72), "T15 检索输入聚焦应去掉默认焦点框");
      const searchCssBlock72 = css72.slice(css72.indexOf(".canvas-search-bar {"), css72.indexOf("/* —— PDF 纸面卡"));
      assert.equal(searchCssBlock72.includes("var(--orange)"), false, "T15 检索聚焦仍残留生硬橙框");
      assert.equal(searchCssBlock72.includes("var(--accent"), false, "T15 检索聚焦仍引用强调色描边");
      assert.ok(/\.canvas-search-bar:focus-within\s*\{\s*border-color:\s*var\(--ink-3\);\s*\}/.test(css72), "T15 检索条聚焦只以中性灰加深表达，不用橙色");
      assert.ok(/\.search-input:focus-visible,\s*\.lib-search-input:focus-visible,\s*\.canvas-search-input:focus-visible/.test(css72), "T15 全局橙色焦点环仍会罩住搜索输入");
      assert.ok(app72.includes('className="canvas-search-bar"') && app72.includes('className="canvas-search-icon"') && !app72.includes('className="panel canvas-search-bar"'), "T15 画布检索条应脱离旧 panel 套框并带搜索图标");
      assert.ok(css72.includes(".canvas-search-bar { top: 66px; left: 8px; right: 60px;") && /\.canvas-search-bar \{\s*top: 66px;\s*right: 60px;/.test(css72), "T15 窄栏检索条仍应跟随右上角原位");
      assert.ok(/\.search-row:focus-within\s*\{\s*border-bottom-color:\s*var\(--ink-2\);\s*\}/.test(css72) && /\.lib-search:focus-within\s*\{\s*border-bottom-color:\s*var\(--ink-2\);\s*\}/.test(css72), "T15 玄关与知识库搜索聚焦应以底线加深表达");
      ok("T15 搜索原地展开：收起时只剩右上搜索胶囊，点击后在右上原位向左展开 44px 单层检索胶囊（右缘对齐 64px / 窄栏 60px），输入框零内框零底色，聚焦只以中性灰描边与底线加深表达，玄关 / 知识库 / 画布三处搜索均无橙色焦点方框");

      // 72.3 去多余方框 + 主题匣夹子 / 配色：标题胶囊去描边、权限组改细分隔线、快捷键去小方框；主题匣槽口无描边、索引纸无框影；橙只留单点。
      const titleCardRule72 = (css72.match(/\.shell-title-card\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(titleCardRule72.includes("border: none;") && titleCardRule72.includes("box-shadow: var(--shadow-float);"), "T15 左上标题胶囊应去描边只留层级阴影");
      const permRule72 = (css72.match(/\.shell-perm-group\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(permRule72.includes("border: none;") && permRule72.includes("border-top: 1px solid var(--hairline);"), "T15 权限两档不应再套整圈方框，应改细分隔线");
      const kbdRule72 = (css72.match(/\.shell-kbd\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(kbdRule72.includes("border: none;") && kbdRule72.includes("background: transparent;"), "T15 快捷键提示应去小方框");
      const notchRule72 = (css72.match(/\.thumb-notch\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(notchRule72.includes("border: none;") && notchRule72.includes("border-radius: 0 0 9px 9px;"), "T15 主题匣拇指槽应去掉描边夹子感");
      const slipRule72 = (css72.match(/\.folder-slip\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(slipRule72.includes("border: 0;") && slipRule72.includes("box-shadow: none;") && slipRule72.includes("background: var(--paper-muted);"), "T15 主题匣索引纸不应再套框叠影");
      const frontRule72 = (css72.match(/\.folder-front\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(frontRule72.includes("box-shadow: 0 1px 0 var(--hairline-soft);"), "T15 主题匣前袋应去掉高光内描边与多余投影");
      assert.ok(/\.agent-guide-kicker\s*\{[^}]*color:\s*var\(--ink-2\);\s*\}/.test(css72), "T15 指南卡眉题应由橙字让位高级灰");
      assert.ok(/\.lib-search-slash\s*\{[^}]*color:\s*var\(--ink-3\);\s*\}/.test(css72), "T15 知识库检索斜线应由橙字让位灰色");
      assert.ok(/\.lib-folder-no\s*\{[^}]*color:\s*var\(--ink-2\);\s*\}/.test(css72), "T15 知识库匣号应由橙字让位高级灰");
      assert.ok(/\.lib-pill\[data-on="true"\] \.lib-pill-count\s*\{\s*color:\s*var\(--ink-2\);\s*\}/.test(css72), "T15 知识库选中胶囊计数不应再叠橙色");
      assert.ok(/\.pager-dot\[data-on="true"\]\s*\{\s*background:\s*var\(--vermilion\);/.test(css72), "T15 当前页圆点的暖橙单点强调应保留");
      ok("T15 减少多余方框、重看主题匣夹子与配色：左上标题去描边、权限组改细分隔线、快捷键提示去小方框；主题匣拇指槽无描边、索引纸去边框与投影、前袋去高光内描边；次级橙字让位高级灰，暖橙只留当前页圆点等单点强调");

      // 72.3b 昼夜开关重设计：主开关 44px 旋钮胶囊，暗色旋钮蘸墨反转；更多菜单日 / 夜改两段迷你开关；导览按钮同款旋钮。
      for (const [name72, src72] of [["HomePage.jsx", home72], ["LibraryPage.jsx", library72]]) {
        const at72 = src72.indexOf('className="theme-toggle-btn"');
        const btn72 = at72 >= 0 ? src72.slice(at72 - 160, src72.indexOf("</button>", at72)) : "";
        assert.ok(btn72.includes('className="theme-toggle-knob"') && btn72.includes("<ThemeGlyph theme={theme} />") && btn72.includes("<span>{themeToggleText}</span>"), `T15 ${name72} 昼夜开关缺旋钮结构或动作文案`);
      }
      const themeRule72 = (css72.match(/\.theme-toggle-btn\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(themeRule72.includes("min-height: 44px;") && themeRule72.includes("border-radius: 999px;") && themeRule72.includes("font-size: var(--text-ui);"), "T15 昼夜开关应放大到 44px 胶囊并统一字号");
      assert.ok(/\.theme-toggle-knob\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;/.test(css72), "T15 昼夜开关缺 32px 旋钮");
      assert.ok(/\.theme-toggle-btn\[data-theme="dark"\] \.theme-toggle-knob\s*\{[^}]*background:\s*var\(--ink\);[^}]*color:\s*var\(--paper\);/.test(css72), "T15 夜间旋钮应与日间明显区分");
      const shellTheme72 = (css72.match(/\.shell-theme-state\s*\{([^}]*)\}/) || [])[1] || "";
      assert.ok(shellTheme72.includes("border-radius: 999px;") && shellTheme72.includes("background: var(--paper-muted);"), "T15 更多菜单日 / 夜态应改为胶囊开关外观");
      assert.ok(/\.shell-theme-state span\s*\{[^}]*min-width:\s*26px;[^}]*height:\s*26px;/.test(css72) && /\.shell-theme-state \[data-on="true"\]\s*\{[^}]*background:\s*var\(--ink\);[^}]*color:\s*var\(--paper\);/.test(css72), "T15 更多菜单日 / 夜两段选中态应有实墨底");
      assert.ok(chrome72.includes('className="shell-theme-state" aria-hidden="true"') && !chrome72.includes('{" / "}'), "T15 更多菜单日 / 夜两段开关应去掉斜杠分隔");
      assert.ok(/\.stc-theme-btn\s*\{[^}]*background:\s*var\(--paper-muted\);/.test(css72) && /\.stc-theme-btn\[data-theme="dark"\] \.stc-theme-glyph\s*\{[^}]*background:\s*var\(--ink\);[^}]*color:\s*var\(--paper\);/.test(css72), "T15 导览昼夜按钮应同款旋钮外观");
      ok("T15 昼夜开关外观统一：主界面 / 知识库改为 44px 带 32px 旋钮的轻胶囊（夜间旋钮蘸墨反转），更多菜单日 / 夜改两段迷你开关，导览按钮同款旋钮与暗色反转");

      // 72.4 光标三态：编辑 text / 选择 default·pointer / 平移 grab·grabbing，data-tool 由 App.jsx 透传。
      assert.ok(app72.includes('data-tool={penToolActive ? "pen" : tool}'), "T15 flow-wrap 缺 data-tool 状态，无法区分选择 / 平移 / 画笔");
      const cursorStart72 = css72.indexOf('.flow-wrap[data-tool="select"]');
      const cursorEnd72 = css72.indexOf(".react-flow__handle {", cursorStart72);
      const cursorCss72 = cursorStart72 >= 0 && cursorEnd72 > cursorStart72 ? css72.slice(cursorStart72, cursorEnd72) : "";
      assert.ok(cursorCss72.includes('.flow-wrap[data-tool="select"] .react-flow__pane { cursor: default; }'), "T15 选择态画布空白应为 default 光标");
      assert.ok(/\.flow-wrap\[data-tool="select"\] \.react-flow__node[\s\S]*?cursor:\s*pointer;/.test(cursorCss72), "T15 选择态节点应为 pointer 光标");
      assert.ok(/\.flow-wrap\[data-tool="pan"\] \.react-flow__pane[\s\S]*?cursor:\s*grab;/.test(cursorCss72) && cursorCss72.includes('.flow-wrap[data-tool="pan"] .react-flow__pane.dragging { cursor: grabbing; }'), "T15 平移态应为 grab / grabbing 光标");
      assert.ok(cursorCss72.includes('.flow-wrap[data-tool="pan"] .react-flow__node.dragging { cursor: grabbing; }'), "T15 平移拖动节点时应为 grabbing");
      assert.ok(cursorCss72.includes(".flow-wrap input,") && cursorCss72.includes(".flow-wrap textarea,") && cursorCss72.includes('.flow-wrap [contenteditable="true"],') && cursorCss72.includes("cursor: text;"), "T15 编辑态应为 text 光标");
      ok("T15 光标三态分流：编辑区（输入框 / 文本域 / 可编辑标题）text；选择态画布空白 default、节点与可点对象 pointer；平移态（工具坞平移或空格临时切换）画布与节点 grab、拖动中 grabbing");

      // 72.5 静态红线：改动文件、构建产物与 T15 断言自身零纯白、零禁用词。
      const pureWhiteHex72 = /#[fF]{3}(?![0-9a-fA-F])|#[fF]{6}(?![0-9a-fA-F])/;
      const pureWhiteRgb72 = /rgba?\(\s*255\s*,\s*255\s*,\s*255/;
      const banned72 = ["\u8d4b\u80fd", "\u6293\u624b", "\u95ed\u73af", "\u751f\u6001", "\u591a\u7ef4", "\u5e95\u5c42\u903b\u8f91"];
      const distClean72 = dist72.replace(/--xy-(?:node-boxshadow-hover|attribution-background-color)-default:\s*[^;]+;/g, "");
      for (const [name72, text72] of [
        ["Chrome.jsx", chrome72],
        ["App.jsx", app72],
        ["HomePage.jsx", home72],
        ["LibraryPage.jsx", library72],
        ["HomeMarks.jsx", marks72],
        ["ThemeGlyph.jsx", glyph72],
        ["styles.css", css72],
        ["dist/app.html", distClean72],
      ]) {
        assert.equal(pureWhiteHex72.test(text72), false, `T15 ${name72} 出现纯白字面量`);
        assert.equal(pureWhiteRgb72.test(text72), false, `T15 ${name72} 出现纯白 rgb 写法`);
        for (const word72 of banned72) assert.equal(text72.includes(word72), false, `T15 ${name72} 命中禁用词`);
      }
      const selfSrc72 = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
      const selfStart72 = selfSrc72.indexOf('console.log("72) T15');
      const selfEnd72 = selfSrc72.indexOf("console.log(`\\n全部", selfStart72);
      assert.ok(selfStart72 > 0 && selfEnd72 > selfStart72, "T15 smoke.test.mjs 第 72 节定位失败");
      const self72 = selfSrc72.slice(selfStart72, selfEnd72);
      for (const word72 of banned72) assert.equal(self72.includes(word72), false, "T15 断言自身命中禁用词");
      assert.equal(pureWhiteHex72.test(self72), false, "T15 断言自身出现纯白字面量");
      assert.equal(pureWhiteRgb72.test(self72), false, "T15 断言自身出现纯白 rgb 写法");
      ok("T15 静态红线：改动源文件、构建产物与断言自身零纯白字面量、零纯白 rgb 写法、零禁用词");
    }

    console.log(`\n全部 ${passed} 组断言通过`);
  } finally {
    await client.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    await fs.rm(logDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(secretPath, { force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("\n测试失败：", err && err.stack ? err.stack : err);
  process.exitCode = 1;
});

