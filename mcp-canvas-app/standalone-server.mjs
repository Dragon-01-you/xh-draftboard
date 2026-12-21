#!/usr/bin/env node
/**
 * standalone-server.mjs —— 浏览器独立模式的最小本地 HTTP 桥 + 回环 Streamable HTTP MCP 端点。
 *
 * 做四件事：
 *   1. 把 dist/app.html（经 server.mjs 资源通道注入宿主凭证）托管在 / 上；
 *   2. POST /api/tool 把界面发来的工具调用原样转给 server.mjs 子进程，业务逻辑一行不复制；
 *   3. POST /api/ai 按 {nodeId, nodeTitle, question} 取回一段回答（默认本地 mock，可用环境变量接真实端点）；
 *   4. /mcp 提供回环 Streamable HTTP MCP 端点（Bearer 令牌保护），工具列表与调用全部转发给同一个
 *      server.mjs 子进程，且绝不替外部调用注入宿主凭证（外部 MCP 永远按机器人处理）。
 *      /api/ui-state 记录本机浏览器上报的实时视口与选中节点，并随 canvas_state 合并返回。
 *
 * 唯一写入者仍是 server.mjs：这里只是 stdio ⇄ HTTP 的转接，不自己碰 .canvas。
 * 既能直接 `node standalone-server.mjs --root <工作区>` 当命令行启动，
 * 也能被 import 后调用 startStandaloneServer({ root, port: 0 }) 拉起临时端口做自检。
 */

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  HARNESS_KEY,
  buildClarifyFirstResponse,
  buildReviewCritiqueResponse,
  readHarnessExtension,
  shouldClarifyFirst,
} from "./src/core/harness-shell.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF_PATH = fileURLToPath(import.meta.url);
const APP_URI = "ui://canvas-mvp/app.html";
const DEFAULT_PORT = 8787;
const DEFAULT_ROOT = path.join(HERE, "..", "test-vault");
const DEFAULT_HOST = "127.0.0.1";
const BODY_LIMIT = 64 * 1024 * 1024;
const UI_STATE_LIMIT = 1024 * 1024;
const MCP_PATH = "/mcp";
const UI_STATE_PATH = "/api/ui-state";
const CANVAS_VERSION_PATH = "/api/canvas-version";
const UI_SESSION_COOKIE = "xh_session";
const UI_SESSION_HINT = "仅限画布界面会话访问；外部进程请改走 /mcp 提案通道";
const LOOPBACK_ORIGIN_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

function parsePort(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : null;
}

/** 视口五元组归一：只收有限数，zoom 必须大于 0；不合法返回 null。 */
function normalizeViewportInput(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const zoom = Number(raw.zoom);
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (![zoom, x, y].every(Number.isFinite) || zoom <= 0) return null;
  const w = Number(raw.w);
  const h = Number(raw.h);
  return {
    zoom,
    x,
    y,
    w: Number.isFinite(w) && w >= 0 ? w : 0,
    h: Number.isFinite(h) && h >= 0 ? h : 0,
  };
}

/** 选中节点 ID 列表归一：去空白、去重；不是数组返回 null。 */
function normalizeSelectionInput(raw) {
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 定长比较：令牌长度不同直接判否，内容比对用 timingSafeEqual。 */
function tokenEquals(given, expected) {
  const a = Buffer.from(String(given || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (!a.length || !b.length || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function bearerTokenOf(req) {
  const header = String((req.headers && req.headers.authorization) || "");
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function parseArgs(argv, from = 2) {
  const out = { root: "", port: null, host: "", log: "" };
  for (let i = from; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) out.root = argv[(i += 1)];
    else if (arg.startsWith("--root=")) out.root = arg.slice(7);
    else if (arg === "--port" && argv[i + 1]) out.port = parsePort(argv[(i += 1)]);
    else if (arg.startsWith("--port=")) out.port = parsePort(arg.slice(7));
    else if (arg === "--host" && argv[i + 1]) out.host = argv[(i += 1)];
    else if (arg.startsWith("--host=")) out.host = arg.slice(7);
    else if (arg === "--log" && argv[i + 1]) out.log = argv[(i += 1)];
    else if (arg.startsWith("--log=")) out.log = arg.slice(6);
  }
  return out;
}

function excerptOf(text, limit = 46) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : flat;
}

/** 本地 mock：用节点真实正文与问题拼出一段可读的教学式回答，明确标注来源。 */
function mockAnswer({ nodeTitle, question, nodeText }) {
  const title = nodeTitle || "这张卡";
  const raw = String(nodeText || "").replace(/\s+/g, " ").trim();
  const size = Array.from(raw).length;
  const quote = raw ? `「${excerptOf(raw)}」` : "（目前正文还是空的）";
  const lines = [`这张卡现在的内容是 ${quote}，共 ${size} 字。`, ""];

  if (/验证|怎么知道|证据|跑通|测/.test(question)) {
    lines.push(
      "- 先把「算通过」写成一条可观测的结果：一个数字、一张截图或一次真实运行的输出，再讨论别的。",
      `- 就「${title}」而言，最小验证是用一次真实运行走完，把实际结果与预期差在哪写回卡片。`,
      "- 如果这一步现在无法验证，把阻碍写在卡片末尾，它本身就是下一步要解决的问题。",
    );
  } else if (/为什么|原因|导致|怎么会/.test(question)) {
    lines.push(
      "- 把因果拆成两段：先确认现象确实存在，再找唯一能解释它的条件，不要一次列五条猜想。",
      `- 以「${title}」为例，先写清「不满足哪个条件时现象消失」，这是检验因果最快的办法。`,
      `- 现有正文只有 ${size} 字，建议补一条真实发生过的例子，避免解释停在推测层面。`,
    );
  } else if (/下一步|怎么办|怎么做|如何/.test(question)) {
    lines.push(
      `- 一步只做一件事：给「${title}」补上「做到什么程度算解决」这一行。`,
      "- 第二步拿一次真实使用去撞它，记录卡在哪，而不是继续在卡里补充设想。",
      "- 第三步把结果写回这张卡；如果结论变了，就直接改正文，不要另开一张重复卡。",
    );
  } else {
    lines.push(
      "- 先分清这张卡是结论还是过程：结论要能一句话说清，过程要能指出下一步动作。",
      `- 围绕「${title}」，缺的往往是「判据」：什么情况算成立，什么情况算不成立。`,
      "- 需要的话，可以把这个问题拆成两张卡：一张写已知事实，一张写还没验证的假设。",
    );
  }
  lines.push("", "（本轮由本地 mock 生成，未调用真实模型。）");
  return lines.join("\n");
}

function json(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("请求体不是合法 JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function isLoopback(req) {
  const addr = String((req.socket && req.socket.remoteAddress) || "");
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

/**
 * 同源校验：浏览器跨源请求会带 Origin 头，必须是与当前服务同端口的本机回环源；
 * 没有 Origin 头的非浏览器本机客户端（如自检脚本）放行给后续凭证校验。
 */
function isSameOrigin(req) {
  const raw = req && req.headers ? req.headers.origin : undefined;
  if (raw === undefined || raw === null || raw === "") return true;
  let parsed = null;
  try {
    parsed = new URL(String(raw));
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  if (!LOOPBACK_ORIGIN_HOSTS.has(String(parsed.hostname || "").toLowerCase())) return false;
  const originPort = parsed.port || "80";
  const localPort = String((req.socket && req.socket.localPort) || "");
  return Boolean(localPort) && originPort === localPort;
}

/** 读取 Cookie 头里的单个键；不存在或解析失败返回空串。 */
function cookieOf(req, name) {
  const raw = String((req.headers && req.headers.cookie) || "");
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    let value = part.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // 保持原值，交给定长比较判否。
    }
    return value;
  }
  return "";
}

/** 界面会话 401：文案清楚，绝不回显任何令牌值。 */
function uiUnauthorized(res, present) {
  json(res, 401, {
    error: present
      ? `界面会话凭证无效，${UI_SESSION_HINT}`
      : `缺少界面会话凭证，${UI_SESSION_HINT}`,
  });
}

/** 跨源 403：源不是本机同端口回环地址时统一拒绝。 */
function crossOriginForbidden(res) {
  json(res, 403, { error: "跨源请求被拒绝：只接受本机同源访问" });
}

/** 真实路径比较前抹平平台差异：Windows 去掉长路径前缀并忽略大小写。 */
function normalizePathForCompare(input) {
  let text = String(input || "");
  if (process.platform === "win32") text = text.replace(/^\\\\\?\\/, "");
  const resolved = path.resolve(text);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * 启动独立模式本地服务。
 * 返回 { url, port, host, vaultRoot, toolCount, close }。
 * options: { root, port, host, logPath, args, quiet, env }
 */
export async function startStandaloneServer(options = {}) {
  const cli = Array.isArray(options.args) ? parseArgs(options.args) : { root: "", port: null, host: "", log: "" };
  const env = options.env || process.env;
  const vaultRoot = path.resolve(
    options.root || cli.root || env.XH_VAULT_ROOT || DEFAULT_ROOT,
  );
  const envPort = parsePort(env.XH_SPIKE_PORT);
  const port = options.port != null
    ? options.port
    : (cli.port != null ? cli.port : (envPort != null ? envPort : DEFAULT_PORT));
  const host = options.host || cli.host || env.XH_SPIKE_HOST || DEFAULT_HOST;
  const logPath = options.logPath || cli.log || env.XH_STANDALONE_LOG || "";
  const quiet = Boolean(options.quiet);

  // —— 子进程：server.mjs 才是唯一写入者 ——
  const client = new Client({ name: "canvas-standalone-bridge", version: "0.2.0" }, { capabilities: {} });
  const serverArgs = [path.join(HERE, "server.mjs"), "--root", vaultRoot];
  if (logPath) serverArgs.push("--log", path.resolve(logPath));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: serverArgs,
    cwd: HERE,
    stderr: options.stderr || "inherit",
    // 画布整张保存与素材导入可能超过默认 10 MB 读缓冲，这里放到与请求体上限一致。
    maxBufferSize: BODY_LIMIT,
  });

  await client.connect(transport);
  const toolList = (await client.listTools()).tools || [];
  const appHtml = (await client.readResource({ uri: APP_URI })).contents[0].text;

  // 宿主凭证由 server.mjs 注入在 HTML 里：这里读出来，独立模式的直接接口调用也能带上。
  const tokenMatch = appHtml.match(/window\.__XH_APP_TOKEN__\s*=\s*"([^"]+)"/);
  const appToken = tokenMatch ? tokenMatch[1] : "";
  // 界面会话 Cookie 用独立随机密钥，不把 appToken 直接塞进 Cookie；每次启动重新生成。
  const uiSessionSecret = randomBytes(32).toString("hex");

  // 回环 MCP 令牌：优先读 XH_MCP_TOKEN，缺省每次启动随机生成 24 字节。
  const mcpToken = String(env.XH_MCP_TOKEN || "").trim() || randomBytes(24).toString("hex");
  /** 回环 MCP 会话表：sessionId → { transport, mcp }，close() 时统一收口。 */
  const mcpSessions = new Map();
  /** 实时视图状态表：规范化画布路径 → { canvasPath, viewport, selection, updatedAt }。 */
  const uiStates = new Map();

  /** 独立模式标记：bridge.js 只认这一处注入，file:// 直接打开时不会误判。 */
  const standaloneBoot = `<script>window.__XH_STANDALONE__ = ${JSON.stringify({
    toolEndpoint: "/api/tool",
    aiEndpoint: "/api/ai",
    uiStateEndpoint: UI_STATE_PATH,
    canvasVersionEndpoint: CANVAS_VERSION_PATH,
    appToken,
    vaultRoot: path.basename(vaultRoot),
  })};</script>`;

  const html = /<\/title>/i.test(appHtml)
    ? appHtml.replace(/<\/title>/i, (m) => `${m}${standaloneBoot}`)
    : standaloneBoot + appHtml;

  // —— 问 AI：默认本地 mock，可用 XH_AI_BASE_URL 接 OpenAI 兼容端点 ——
  const AI_BASE_URL = String(env.XH_AI_BASE_URL || "").replace(/\/+$/, "");
  const AI_MODEL = env.XH_AI_MODEL || "qwen2.5:7b";
  const AI_API_KEY = env.XH_AI_API_KEY || "";

  async function remoteAnswer({ nodeTitle, question, nodeText }) {
    const res = await fetch(`${AI_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(AI_API_KEY ? { authorization: `Bearer ${AI_API_KEY}` } : {}),
      },
      body: JSON.stringify({
        model: AI_MODEL,
        temperature: 0.3,
        messages: [
          {
            role: "system",
            content: "你在回答一张思考画布上的卡片。回答控制在 200 字内，先给结论，再给可执行的下一步，不要空话。",
          },
          {
            role: "user",
            content: `卡片标题：${nodeTitle || "未命名"}\n卡片正文：${nodeText || "（空）"}\n我的问题：${question}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`模型端点返回 ${res.status}`);
    const data = await res.json();
    const answer = data?.choices?.[0]?.message?.content;
    if (!answer) throw new Error("模型端点没有返回正文");
    return String(answer).trim();
  }

  /** 按 id 从真实画布里取节点正文：回答基于磁盘上的卡，而不是前端传一份副本。 */
  async function nodeTextOf(canvasPath, nodeId) {
    try {
      const result = await client.callTool({
        name: "app_load_canvas",
        arguments: canvasPath ? { canvasPath } : {},
      });
      const canvas = result?.structuredContent?.canvas;
      const node = (canvas?.nodes || []).find((item) => item.id === nodeId);
      return String(node?.text || node?.label || node?.file || "");
    } catch {
      return "";
    }
  }

  /** 从真实画布读 .canvas.meta.json 的 extensions["problem-harness"]（经 V03 extension_read），读不到则视为未加载。 */
  async function harnessExtOf(canvasPath) {
    try {
      const result = await client.callTool({
        name: "extension_read",
        arguments: canvasPath ? { canvasPath, key: HARNESS_KEY } : { key: HARNESS_KEY },
      });
      const sc = result && !result.isError ? result.structuredContent : null;
      if (!sc || !sc.exists) return null;
      return readHarnessExtension({ extensions: { [HARNESS_KEY]: sc.data } });
    } catch {
      return null;
    }
  }

  async function answerFor(body) {
    const started = Date.now();
    const nodeId = String(body.nodeId || "");
    const nodeTitle = String(body.nodeTitle || "");
    const question = String(body.question || "").trim();
    if (!nodeId) throw Object.assign(new Error("缺少 nodeId：问 AI 必须指向一张真实的卡"), { status: 400 });
    if (!question) throw Object.assign(new Error("问题为空"), { status: 400 });
    const nodeText = await nodeTextOf(body.canvasPath, nodeId);
    // 先澄清后方案：扩展里还有未确认也未跳过的澄清关时，直接提问只复述 + 追问，不给方案。
    const harnessExt = await harnessExtOf(body.canvasPath);
    const clarify = shouldClarifyFirst(harnessExt)
      ? buildClarifyFirstResponse({ question, nodeTitle, nodeText, ext: harnessExt })
      : null;
    if (clarify) {
      return {
        nodeId,
        nodeTitle,
        question,
        nodeTextChars: Array.from(nodeText).length,
        answer: clarify.text,
        clarifyFirst: true,
        clarify: {
          gateId: clarify.gateId,
          gateLabel: clarify.gateLabel,
          stageId: clarify.stageId,
          questions: clarify.questions,
          hint: clarify.hint,
        },
        model: AI_BASE_URL ? `remote:${AI_MODEL}` : "local-mock",
        elapsedMs: Date.now() - started,
      };
    }
    // V12 复盘挑刺：复盘阶段或提问涉及总结 / 写卡时，只指出四段缺项与追问，绝不代写可复用卡正文并落盘。
    const critique = harnessExt
      ? buildReviewCritiqueResponse({ question, reviewCard: harnessExt.reviewCard, ext: harnessExt })
      : null;
    if (critique) {
      return {
        nodeId,
        nodeTitle,
        question,
        nodeTextChars: Array.from(nodeText).length,
        answer: critique.text,
        clarifyFirst: false,
        critique: true,
        review: {
          stageId: critique.stageId,
          missingSections: critique.missingSections,
          filledSections: critique.filledSections,
          questions: critique.questions,
          hint: critique.hint,
          mastery: critique.mastery,
        },
        model: AI_BASE_URL ? `remote:${AI_MODEL}` : "local-mock",
        elapsedMs: Date.now() - started,
      };
    }
    const answer = AI_BASE_URL
      ? await remoteAnswer({ nodeTitle, question, nodeText })
      : mockAnswer({ nodeTitle, question, nodeText });
    return {
      nodeId,
      nodeTitle,
      question,
      nodeTextChars: Array.from(nodeText).length,
      answer,
      clarifyFirst: false,
      model: AI_BASE_URL ? `remote:${AI_MODEL}` : "local-mock",
      elapsedMs: Date.now() - started,
    };
  }

  /**
   * 只读检查画布文件版本：回环 + 同源 + 界面凭证已由路由层校验；
   * 这里只做词法越界与真实路径核对，只回 { ok, exists, canvasPath, mtimeMs, size }，绝不带令牌。
   */
  async function inspectCanvasVersion(rawPath) {
    const raw = String(rawPath || "").trim().replace(/\\/g, "/");
    if (!raw || raw.includes("\0")) {
      return { status: 400, payload: { error: "缺少 canvasPath" } };
    }
    const normalized = raw.replace(/^\.\//, "");
    const target = path.resolve(vaultRoot, normalized);
    const rel = path.relative(vaultRoot, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      return { status: 403, payload: { error: "越界访问被拒绝" } };
    }
    const relKey = rel.split(path.sep).join("/");
    let rootReal = "";
    try {
      rootReal = await fs.realpath(vaultRoot);
    } catch {
      return { status: 500, payload: { error: "读取画布版本失败" } };
    }
    const insideRoot = (candidateReal) => {
      const relReal = path.relative(normalizePathForCompare(rootReal), normalizePathForCompare(candidateReal));
      return Boolean(relReal) && !relReal.startsWith("..") && !path.isAbsolute(relReal);
    };
    let targetReal = "";
    try {
      targetReal = await fs.realpath(target);
    } catch (err) {
      if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) {
        return { status: 500, payload: { error: "读取画布版本失败" } };
      }
      // 文件不存在时也核对最近已存在父目录的真实路径：经联结点越界照样 403。
      let parent = path.dirname(target);
      while (parent && parent.startsWith(vaultRoot)) {
        try {
          const parentReal = await fs.realpath(parent);
          if (!insideRoot(parentReal)) {
            return { status: 403, payload: { error: "越界访问被拒绝" } };
          }
          break;
        } catch (inner) {
          if (!inner || (inner.code !== "ENOENT" && inner.code !== "ENOTDIR")) {
            return { status: 500, payload: { error: "读取画布版本失败" } };
          }
          if (parent === vaultRoot) break;
          const next = path.dirname(parent);
          if (next === parent) break;
          parent = next;
        }
      }
      return { status: 200, payload: { ok: true, exists: false, canvasPath: relKey, mtimeMs: 0, size: 0 } };
    }
    if (!insideRoot(targetReal)) {
      return { status: 403, payload: { error: "越界访问被拒绝" } };
    }
    try {
      const stat = await fs.stat(targetReal);
      if (!stat.isFile()) {
        return { status: 200, payload: { ok: true, exists: false, canvasPath: relKey, mtimeMs: 0, size: 0 } };
      }
      return {
        status: 200,
        payload: { ok: true, exists: true, canvasPath: relKey, mtimeMs: stat.mtimeMs, size: stat.size },
      };
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        return { status: 200, payload: { ok: true, exists: false, canvasPath: relKey, mtimeMs: 0, size: 0 } };
      }
      return { status: 500, payload: { error: "读取画布版本失败" } };
    }
  }

  /** 把任意传入路径规范成相对工作区的正斜杠键，与 canvas_state.canvasPath 对齐。 */
  function uiStateKey(raw) {
    let value = String(raw || "").trim().replace(/\\/g, "/");
    if (!value) return "";
    if (path.isAbsolute(value) || /^[a-zA-Z]:\//.test(value)) {
      const rel = path.relative(vaultRoot, path.resolve(value));
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) value = rel.split(path.sep).join("/");
    }
    return value.replace(/^\.\//, "");
  }

  /** 取某张画布最近一次浏览器上报的实时视口；没有就返回 null。 */
  function liveViewportFor(rawCanvasPath) {
    const key = uiStateKey(rawCanvasPath || "01-实战测试画布.canvas");
    if (!key) return null;
    const live = uiStates.get(key);
    const viewport = live && normalizeViewportInput(live.viewport);
    return viewport ? { ...viewport } : null;
  }

  /** 转发前把实时视口透传给需要落点/范围计算的工具；不覆盖调用方显式传入的 viewport。 */
  function attachLiveViewport(toolArgs, toolName) {
    if (toolName !== "apply_layout_ops" && toolName !== "search_canvas") return toolArgs;
    if (toolArgs.viewport != null) return toolArgs;
    const viewport = liveViewportFor(toolArgs.canvasPath);
    if (viewport) toolArgs.viewport = viewport;
    return toolArgs;
  }

  /** 把内存里的实时视口/选中态合并进 canvas_state 结果（结构化字段与文本都同步）。 */
  function mergeUiStateOverlay(result) {
    if (!result || !result.structuredContent) return result;
    const sc = result.structuredContent;
    const key = uiStateKey(sc.canvasPath);
    const live = key ? uiStates.get(key) : null;
    if (!live) return result;
    const merged = {
      ...sc,
      viewport: live.viewport ? { ...live.viewport } : (sc.viewport || null),
      selection: Array.isArray(live.selection) ? [...live.selection] : (Array.isArray(sc.selection) ? sc.selection : []),
    };
    const content = Array.isArray(result.content) ? result.content.map((item) => ({ ...item })) : [];
    const firstText = content.find((item) => item && item.type === "text");
    if (firstText) {
      const vp = merged.viewport;
      const viewLine = `实时视图：缩放 ${vp ? vp.zoom : "-"} · 平移 (${vp ? vp.x : 0}, ${vp ? vp.y : 0}) · 视口 ${vp ? `${vp.w}×${vp.h}` : "-"} · 选中 ${merged.selection.length} 张${merged.selection.length ? `（${merged.selection.join("、")}）` : ""}`;
      firstText.text = `${String(firstText.text || "")}\n${viewLine}`;
    }
    return { ...result, content, structuredContent: merged };
  }

  /** 经唯一 server.mjs 子进程把视口/选中态落进 .canvas.meta.json（不碰 .canvas 正文，不写成长日志）。 */
  async function persistUiStateViaChild(canvasPath, viewport, selection) {
    if (!appToken) return null;
    const args = { canvasPath, uiStateOnly: true, appToken };
    if (viewport) args.viewport = viewport;
    if (Array.isArray(selection)) args.selection = selection;
    try {
      return await client.callTool({ name: "app_save_canvas", arguments: args });
    } catch {
      return null;
    }
  }

  /** 服务重启后内存态为空：向唯一子进程只读回 meta 里持久化的视口/选中态。 */
  async function loadPersistedUiState(key) {
    try {
      const result = await client.callTool({ name: "canvas_state", arguments: { canvasPath: key } });
      const sc = result && !result.isError ? result.structuredContent : null;
      if (!sc) return null;
      const viewport = normalizeViewportInput(sc.viewport);
      const selection = normalizeSelectionInput(sc.selection) || [];
      if (!viewport && !selection.length) return null;
      return {
        canvasPath: uiStateKey(sc.canvasPath) || key,
        viewport,
        selection,
        updatedAt: null,
      };
    } catch {
      return null;
    }
  }

  /** /mcp 外部调用转发：永远剥掉 appToken，按机器人处理；canvas_state 叠加实时视图。 */
  async function forwardMcpCall(name, rawArgs) {
    const toolName = String(name || "");
    if (!toolList.some((tool) => tool.name === toolName)) {
      return { content: [{ type: "text", text: `未知工具：${toolName}` }], isError: true };
    }
    const args = { ...(rawArgs && typeof rawArgs === "object" ? rawArgs : {}) };
    // 铁律：绝不替 /mcp 外部调用注入宿主凭证；调用方自带也剥掉，外部永远按机器人处理。
    delete args.appToken;
    attachLiveViewport(args, toolName);
    try {
      let result = await client.callTool({ name: toolName, arguments: args });
      if (toolName === "canvas_state" && result && !result.isError) result = mergeUiStateOverlay(result);
      const out = { content: Array.isArray(result?.content) ? result.content : [] };
      if (result && result.structuredContent) out.structuredContent = result.structuredContent;
      if (result && result.isError) out.isError = true;
      return out;
    } catch (err) {
      return {
        content: [{ type: "text", text: `调用失败：${err && err.message ? err.message : err}` }],
        isError: true,
      };
    }
  }

  /** 为一条新的回环 MCP 会话建代理 Server：工具列表与调用都转发给唯一 server.mjs 子进程。 */
  async function createMcpSession() {
    const session = { transport: null, mcp: null };
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => { mcpSessions.set(sid, session); },
      onsessionclosed: (sid) => { mcpSessions.delete(sid); },
    });
    const mcp = new McpServer(
      { name: "xh-draftboard-loopback", version: "1.0.0" },
      { capabilities: {} },
    );
    mcp.server.registerCapabilities({ tools: {}, resources: {}, prompts: {} });
    mcp.server.setRequestHandler(ListToolsRequestSchema, async () => {
      const listed = await client.listTools();
      return { tools: Array.isArray(listed?.tools) ? listed.tools : [] };
    });
    mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => (
      forwardMcpCall(request?.params?.name, request?.params?.arguments)
    ));
    mcp.server.setRequestHandler(ListResourcesRequestSchema, async () => {
      const listed = await client.listResources();
      return { resources: Array.isArray(listed?.resources) ? listed.resources : [] };
    });
    mcp.server.setRequestHandler(ReadResourceRequestSchema, async (request) => (
      client.readResource({ uri: String(request?.params?.uri || "") })
    ));
    mcp.server.setRequestHandler(ListPromptsRequestSchema, async () => {
      const listed = await client.listPrompts();
      return { prompts: Array.isArray(listed?.prompts) ? listed.prompts : [] };
    });
    mcp.server.setRequestHandler(GetPromptRequestSchema, async (request) => (
      client.getPrompt({
        name: String(request?.params?.name || ""),
        arguments: request?.params?.arguments || {},
      })
    ));
    session.transport = transport;
    session.mcp = mcp;
    await mcp.connect(transport);
    return session;
  }

  /** /mcp 路由：先验回环与 Bearer 令牌，再交给 StreamableHTTPServerTransport 处理。 */
  async function handleMcpRequest(req, res) {
    if (!isLoopback(req)) {
      json(res, 403, { error: "只允许本机回环访问 MCP 端点" });
      return;
    }
    if (!isSameOrigin(req)) {
      crossOriginForbidden(res);
      return;
    }
    if (!tokenEquals(bearerTokenOf(req), mcpToken)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="xh-draftboard"');
      json(res, 401, { error: "未授权" });
      return;
    }
    const method = String(req.method || "").toUpperCase();
    if (!["POST", "GET", "DELETE"].includes(method)) {
      json(res, 405, { error: "方法不支持" });
      return;
    }
    const sid = String(req.headers["mcp-session-id"] || "").trim();
    try {
      if (method === "POST" && !sid) {
        const session = await createMcpSession();
        await session.transport.handleRequest(req, res);
        // 非 initialize 的无会话 POST 会被 SDK 判错且不登记会话：及时关掉，避免泄漏。
        if (!session.transport.sessionId) {
          await Promise.race([
            Promise.resolve(session.mcp.close?.()).catch(() => {}),
            new Promise((resolve) => { setTimeout(resolve, 500); }),
          ]);
        }
        return;
      }
      if (!sid) {
        json(res, 400, { jsonrpc: "2.0", error: { code: -32000, message: "缺少 mcp-session-id" }, id: null });
        return;
      }
      const session = mcpSessions.get(sid);
      if (!session) {
        json(res, 404, { jsonrpc: "2.0", error: { code: -32001, message: "会话不存在或已关闭" }, id: null });
        return;
      }
      await session.transport.handleRequest(req, res);
      if (method === "DELETE") {
        mcpSessions.delete(sid);
        await Promise.race([
          Promise.resolve(session.mcp.close?.()).catch(() => {}),
          new Promise((resolve) => { setTimeout(resolve, 500); }),
        ]);
      }
    } catch (err) {
      if (!res.headersSent) json(res, 500, { error: "MCP 请求处理失败" });
      else res.end();
    }
  }

  async function serveVaultFile(res, urlPath) {
    let rel = "";
    try {
      rel = decodeURIComponent(urlPath.replace(/^\/vault\/?/, ""));
    } catch {
      json(res, 400, { error: "路径编码不合法" });
      return;
    }
    if (rel.includes("\0")) {
      json(res, 400, { error: "路径不合法" });
      return;
    }
    const target = path.resolve(vaultRoot, rel);
    if (target !== vaultRoot && !target.startsWith(vaultRoot + path.sep)) {
      json(res, 403, { error: "越界访问被拒绝" });
      return;
    }
    // 真实路径二次核对：符号链接 / 联结点必须仍落在真实工作区目录内，越界一律 403。
    let targetReal = "";
    try {
      const rootReal = await fs.realpath(vaultRoot);
      targetReal = await fs.realpath(target);
      const relReal = path.relative(normalizePathForCompare(rootReal), normalizePathForCompare(targetReal));
      if (!relReal || relReal.startsWith("..") || path.isAbsolute(relReal)) {
        json(res, 403, { error: "越界访问被拒绝" });
        return;
      }
    } catch {
      json(res, 404, { error: `工作区里没有 ${rel}` });
      return;
    }
    try {
      const data = await fs.readFile(targetReal);
      res.writeHead(200, {
        "content-type": MIME[path.extname(targetReal).toLowerCase()] || "application/octet-stream",
        "content-length": data.length,
        "cache-control": "no-store",
      });
      res.end(data);
    } catch {
      json(res, 404, { error: `工作区里没有 ${rel}` });
    }
  }

  let closePromise = null;
  let activeServer = null;

  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      // 先关全部 MCP 会话（含长连 GET SSE），再关 HTTP 服务与子进程。
      for (const [sid, session] of [...mcpSessions.entries()]) {
        mcpSessions.delete(sid);
        await Promise.race([
          Promise.resolve(session.mcp?.close?.()).catch(() => {}),
          new Promise((resolve) => { setTimeout(resolve, 500); }),
        ]);
        await Promise.race([
          Promise.resolve(session.transport?.close?.()).catch(() => {}),
          new Promise((resolve) => { setTimeout(resolve, 300); }),
        ]);
      }
      if (activeServer) {
        await new Promise((resolve) => {
          activeServer.close(() => resolve());
          for (const socket of sockets) socket.destroy();
          sockets.clear();
        });
      }
      await Promise.race([
        client.close().catch(() => {}),
        new Promise((resolve) => { setTimeout(resolve, 2000); }),
      ]);
      await Promise.race([
        Promise.resolve(transport.close?.()).catch(() => {}),
        new Promise((resolve) => { setTimeout(resolve, 800); }),
      ]);
    })();
    return closePromise;
  }

  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    // 跨源请求统一先拒：浏览器带 Origin 时必须是本机同端口同源，否则 403。
    if (!isSameOrigin(req)) {
      crossOriginForbidden(res);
      return;
    }

    if (url.pathname === MCP_PATH) {
      await handleMcpRequest(req, res);
      return;
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问画布界面" });
        return;
      }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": Buffer.byteLength(html),
        "cache-control": "no-store",
        "set-cookie": `${UI_SESSION_COOKIE}=${uiSessionSecret}; HttpOnly; SameSite=Strict; Path=/`,
      });
      res.end(html);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问健康检查" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      json(res, 200, {
        ok: true,
        vault: path.basename(vaultRoot),
        tools: toolList.length,
        ai: AI_BASE_URL ? `remote:${AI_MODEL}` : "local-mock",
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/shutdown") {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机关闭" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      const givenToken = String(req.headers["x-xh-app-token"] || "").trim();
      if (!tokenEquals(givenToken, appToken)) {
        uiUnauthorized(res, Boolean(givenToken));
        return;
      }
      json(res, 200, { ok: true });
      setTimeout(() => { close().finally(() => process.exit(0)); }, 20);
      return;
    }

    if (url.pathname === CANVAS_VERSION_PATH) {
      if (req.method !== "GET") {
        json(res, 405, { error: "方法不支持" });
        return;
      }
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问画布版本接口" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      const headerToken = String(req.headers["x-xh-app-token"] || "").trim();
      if (!tokenEquals(headerToken, appToken)) {
        uiUnauthorized(res, Boolean(headerToken));
        return;
      }
      try {
        const inspected = await inspectCanvasVersion(url.searchParams.get("canvasPath") || "");
        json(res, inspected.status, inspected.payload);
      } catch {
        json(res, 500, { error: "读取画布版本失败" });
      }
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/vault/")) {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问工作区文件" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      const givenToken = String(req.headers["x-xh-app-token"] || "").trim();
      const sessionCookie = cookieOf(req, UI_SESSION_COOKIE);
      const headerOk = tokenEquals(givenToken, appToken);
      const cookieOk = tokenEquals(sessionCookie, uiSessionSecret);
      if (!headerOk && !cookieOk) {
        uiUnauthorized(res, Boolean(givenToken || sessionCookie));
        return;
      }
      await serveVaultFile(res, url.pathname);
      return;
    }

    if (url.pathname === UI_STATE_PATH) {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问视图状态接口" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      if (req.method === "GET") {
        const givenToken = String(req.headers["x-xh-app-token"] || url.searchParams.get("appToken") || "").trim();
        if (!tokenEquals(givenToken, appToken)) {
          uiUnauthorized(res, Boolean(givenToken));
          return;
        }
        const key = uiStateKey(url.searchParams.get("canvasPath") || "");
        if (key) {
          let record = uiStates.get(key) || null;
          if (!record) record = await loadPersistedUiState(key);
          if (!record) {
            json(res, 200, { ok: true, canvasPath: key, viewport: null, selection: [], updatedAt: null });
            return;
          }
          json(res, 200, { ok: true, ...record });
          return;
        }
        json(res, 200, { ok: true, states: Object.fromEntries(uiStates) });
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readBody(req, UI_STATE_LIMIT);
          const givenToken = String(req.headers["x-xh-app-token"] || (body && body.appToken) || "").trim();
          if (!tokenEquals(givenToken, appToken)) {
            uiUnauthorized(res, Boolean(givenToken));
            return;
          }
          const key = uiStateKey(body && body.canvasPath);
          if (!key) {
            json(res, 400, { error: "缺少 canvasPath" });
            return;
          }
          const previous = uiStates.get(key) || null;
          const viewport = normalizeViewportInput(body.viewport) || (previous && previous.viewport) || null;
          const selection = normalizeSelectionInput(body.selection)
            || (previous && Array.isArray(previous.selection) ? previous.selection : []);
          const record = { canvasPath: key, viewport, selection, updatedAt: new Date().toISOString() };
          uiStates.set(key, record);
          // 同步经唯一 server.mjs 子进程落进 .canvas.meta.json：服务重启后视图状态不丢。
          await persistUiStateViaChild(key, viewport, selection);
          json(res, 200, { ok: true, ...record });
        } catch (err) {
          json(res, err.status || 400, { error: err.message || String(err) });
        }
        return;
      }
      json(res, 405, { error: "方法不支持" });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tool") {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问工具桥" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      const headerToken = String(req.headers["x-xh-app-token"] || "").trim();
      if (!tokenEquals(headerToken, appToken)) {
        uiUnauthorized(res, Boolean(headerToken));
        return;
      }
      try {
        const body = await readBody(req, BODY_LIMIT);
        const name = String(body.name || "");
        if (!toolList.some((tool) => tool.name === name)) {
          json(res, 404, { error: `未知工具 ${name}` });
          return;
        }
        const rawArgs = body && body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
          ? body.arguments
          : {};
        const args = { ...rawArgs };
        // 请求体自带 appToken 时必须与本次界面会话一致；不一致直接 401，绝不回显任何令牌。
        if (Object.prototype.hasOwnProperty.call(args, "appToken") && !tokenEquals(args.appToken, appToken)) {
          json(res, 401, { error: `界面会话凭证无效，${UI_SESSION_HINT}` });
          return;
        }
        // 只有通过回环 + 同源 + 界面会话凭证校验后，才替真实界面把宿主凭证带给唯一写盘进程。
        if (!args.appToken) args.appToken = appToken;
        attachLiveViewport(args, name);
        let result = await client.callTool({ name, arguments: args });
        if (name === "canvas_state" && result && !result.isError) result = mergeUiStateOverlay(result);
        const text = (result?.content || [])
          .filter((item) => item && item.type === "text")
          .map((item) => item.text)
          .join("\n");
        json(res, 200, {
          isError: Boolean(result?.isError),
          text,
          structuredContent: result?.structuredContent || null,
        });
      } catch (err) {
        json(res, err.status || 500, { error: err.message || String(err) });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ai") {
      if (!isLoopback(req)) {
        json(res, 403, { error: "只允许本机回环访问问 AI 接口" });
        return;
      }
      if (!isSameOrigin(req)) {
        crossOriginForbidden(res);
        return;
      }
      const headerToken = String(req.headers["x-xh-app-token"] || "").trim();
      if (!tokenEquals(headerToken, appToken)) {
        uiUnauthorized(res, Boolean(headerToken));
        return;
      }
      try {
        json(res, 200, await answerFor(await readBody(req, BODY_LIMIT)));
      } catch (err) {
        json(res, err.status || 500, { error: err.message || String(err) });
      }
      return;
    }

    json(res, 404, { error: "没有这个路由" });
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  activeServer = server;

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = address && typeof address === "object" ? address.port : port;
  const shownHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${shownHost}:${actualPort}/`;
  const mcpUrl = `http://${shownHost}:${actualPort}${MCP_PATH}`;

  if (!quiet) {
    console.log(`[standalone] 画布独立模式已启动：${url}?page=canvas`);
    console.log(`[standalone] 工作区：${vaultRoot}`);
    console.log(`[standalone] 工具 ${toolList.length} 个；问 AI：${AI_BASE_URL ? `远程 ${AI_MODEL}` : "本地 mock"}`);
    console.log(`[standalone] MCP 端点：${mcpUrl}（Bearer 令牌：${mcpToken}）`);
  }

  return {
    url,
    port: actualPort,
    host,
    vaultRoot,
    toolCount: toolList.length,
    mcpUrl,
    mcpToken,
    appToken,
    close,
  };
}

// —— 命令行入口：被直接运行时才拉起服务，被 import 时只导出上面的函数 ——

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invoked && invoked.toLowerCase() === SELF_PATH.toLowerCase()) {
  startStandaloneServer({ args: process.argv })
    .then((instance) => {
      let leaving = false;
      const shutdown = async (code = 0) => {
        if (leaving) return;
        leaving = true;
        await instance.close();
        process.exit(code);
      };
      process.on("SIGINT", () => shutdown(0));
      process.on("SIGTERM", () => shutdown(0));
      process.on("SIGHUP", () => shutdown(0));
    })
    .catch((err) => {
      console.error(`[standalone] 启动失败：${err && err.message ? err.message : err}`);
      process.exit(1);
    });
}