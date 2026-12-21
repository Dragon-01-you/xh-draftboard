/**
 * 宿主桥接层：@modelcontextprotocol/ext-apps 客户端封装。
 * 顺序铁律：先挂 ontoolinput / ontoolresult / onhostcontextchanged，再 connect()。
 * 独立预览（不在 iframe 内）时安全降级，不抛错、不空白。
 */

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const CONNECT_TIMEOUT_MS = 2500;

/** 需要宿主凭证的工具：所有人类写入与受控打开，外加界面人发起的批量编排。 */
const TOKEN_TOOLS = new Set([
  "app_save_canvas",
  "app_save_knowledge_card",
  "app_rollback_knowledge_card",
  "app_import_asset",
  "app_create_folder_topic",
  "app_open_vault_folder",
  "app_open_vault_file",
  "apply_layout_ops",
  "extension_write",
  "app_restore_backup",
  "app_export_markdown",
  "app_export_backup",
]);

/** 读宿主注入的一次性凭证（只有从宿主资源加载时才存在）。 */
function hostToken() {
  if (typeof window === "undefined") return "";
  const token = window.__XH_APP_TOKEN__;
  return typeof token === "string" ? token : "";
}

/**
 * 独立浏览器模式的 HTTP 端点：只有 standalone-server.mjs 托管页面时才注入。
 * file:// 直接打开或静态托管没有这段标记，仍走原来的只读降级。
 */
function standaloneEndpoints() {
  if (typeof window === "undefined") return null;
  const cfg = window.__XH_STANDALONE__;
  if (!cfg || typeof cfg !== "object" || !cfg.toolEndpoint) return null;
  return {
    toolEndpoint: String(cfg.toolEndpoint),
    aiEndpoint: cfg.aiEndpoint ? String(cfg.aiEndpoint) : "",
    uiStateEndpoint: cfg.uiStateEndpoint ? String(cfg.uiStateEndpoint) : "",
    canvasVersionEndpoint: cfg.canvasVersionEndpoint ? String(cfg.canvasVersionEndpoint) : "",
    appToken: typeof cfg.appToken === "string" ? cfg.appToken : "",
  };
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
    }),
  ]);
}

function textOf(result) {
  return (result?.content || [])
    .filter((item) => item && item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

export function createBridge() {
  const bridge = {
    app: null,
    isConnected: false,
    standalone: false,
    httpMode: false,
    endpoints: null,
    capabilities: {},
    onToolInput: null,
    onToolResult: null,
    onToolCancelled: null,
    onHostContext: null,
    onStatus: null,
  };

  function notify(message) {
    if (typeof bridge.onStatus === "function") bridge.onStatus(message);
  }

  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles && ctx.styles.variables) applyHostStyleVariables(ctx.styles.variables);
    if (typeof bridge.onHostContext === "function") bridge.onHostContext(ctx);
  }

  async function connect() {
    const app = new App({ name: "教学工作画布", version: "1.1.0" }, {});
    bridge.app = app;

    // 先绑定回调，避免宿主早发的通知丢失。
    app.ontoolinput = (params) => {
      if (typeof bridge.onToolInput === "function") bridge.onToolInput(params?.arguments || {});
    };
    app.ontoolresult = (params) => {
      if (typeof bridge.onToolResult === "function") bridge.onToolResult(params);
    };
    app.ontoolcancelled = (params) => {
      if (typeof bridge.onToolCancelled === "function") bridge.onToolCancelled(params);
    };
    app.onhostcontextchanged = (ctx) => applyContext(ctx);

    // 浏览器独立模式：本地 HTTP 桥就是「宿主」，工具与写盘能力与宿主内一致。
    const endpoints = standaloneEndpoints();
    if (endpoints) {
      bridge.standalone = true;
      bridge.httpMode = true;
      bridge.endpoints = endpoints;
      bridge.isConnected = true;
      notify("独立浏览器模式：已接上本地 HTTP 桥，读写走工作区文件");
      return true;
    }

    const inFrame = typeof window !== "undefined" && window.parent && window.parent !== window;
    if (!inFrame) {
      bridge.standalone = true;
      notify("独立预览模式：未连接宿主，编辑器可看不可存");
      return false;
    }

    try {
      await withTimeout(app.connect(), CONNECT_TIMEOUT_MS, "连接宿主");
    } catch (err) {
      bridge.standalone = true;
      console.warn("[bridge] 连接宿主失败，转入只读预览：", err && err.message ? err.message : err);
      notify("连接宿主超时：当前为只读预览");
      return false;
    }

    bridge.isConnected = true;
    bridge.capabilities = app.getHostCapabilities() || {};
    applyContext(app.getHostContext());
    notify("已连接宿主");
    return true;
  }

  async function callTool(name, args) {
    if (!bridge.isConnected || !bridge.app) {
      throw new Error(`尚未连接宿主，无法调用 ${name}`);
    }
    // 凭证由服务端注入本页面，界面代码只读不写；独立预览拿不到，写入会被服务端拒绝。
    const payload = { ...(args || {}) };
    if (TOKEN_TOOLS.has(name) && !payload.appToken) {
      const token = hostToken();
      if (token) payload.appToken = token;
    }
    if (bridge.httpMode) {
      // 独立浏览器模式：同一份入参换个传输层，服务端校验与冲突守卫原样生效；
      // 界面会话凭证放请求头，未携带时本地桥直接 401，绝不无凭证放行。
      const uiToken = bridge.endpoints.appToken || hostToken();
      const headers = { "content-type": "application/json" };
      if (uiToken) headers["x-xh-app-token"] = uiToken;
      const res = await fetch(bridge.endpoints.toolEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ name, arguments: payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.isError) {
        throw new Error(data.error || data.text || `${name} 调用失败（HTTP ${res.status}）`);
      }
      if (data.structuredContent) return data.structuredContent;
      try {
        return JSON.parse(data.text || "");
      } catch {
        return { text: data.text || "" };
      }
    }
    const result = await bridge.app.callServerTool({ name, arguments: payload });
    if (result && result.isError) {
      throw new Error(textOf(result) || `${name} 返回错误`);
    }
    if (result && result.structuredContent) return result.structuredContent;
    const raw = textOf(result);
    try {
      return JSON.parse(raw);
    } catch {
      return { text: raw };
    }
  }

  return Object.assign(bridge, {
    connect,
    callTool,
    async loadCanvas(canvasPath) {
      return callTool("app_load_canvas", { canvasPath });
    },
    async saveCanvas(payload) {
      return callTool("app_save_canvas", payload);
    },
    /**
     * 独立浏览器模式专用：只读检查磁盘画布的 mtimeMs 与大小，用于感知外部写入。
     * 非独立模式或无该端点时返回 null，由调用方跳过轮询。
     */
    async checkCanvasVersion(canvasPath) {
      if (!bridge.httpMode || !bridge.endpoints || !bridge.endpoints.canvasVersionEndpoint) return null;
      const path = String(canvasPath || "").trim();
      if (!path) return null;
      const uiToken = bridge.endpoints.appToken || hostToken();
      const headers = {};
      if (uiToken) headers["x-xh-app-token"] = uiToken;
      const endpoint = bridge.endpoints.canvasVersionEndpoint;
      const sep = endpoint.includes("?") ? "&" : "?";
      const res = await fetch(`${endpoint}${sep}canvasPath=${encodeURIComponent(path)}`, { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `检查画布版本失败（HTTP ${res.status}）`);
      return data;
    },
    async readVaultAsset(filePath, options) {
      const args = { filePath };
      const opts = options && typeof options === "object" ? options : {};
      if (Number.isFinite(Number(opts.offset))) args.offset = Math.max(0, Math.floor(Number(opts.offset)));
      if (Number.isFinite(Number(opts.maxChars))) args.maxChars = Math.max(200, Math.floor(Number(opts.maxChars)));
      return callTool("app_read_vault_asset", args);
    },
    /** V08：只读 MCP 工具 describe_asset，返回文件名 / 尺寸 / 日期 / 7 色参考色板。 */
    async describeAsset(file, canvasPath) {
      const args = { file };
      if (canvasPath) args.canvasPath = canvasPath;
      return callTool("describe_asset", args);
    },
    async reloadLatest(canvasPath) {
      return callTool("app_reload_latest_canvas", { canvasPath });
    },
    async importAsset(payload) {
      return callTool("app_import_asset", payload);
    },
    /** 只读状态摘要：问题卡（problems）、前沿、受阻数、判断卡、折叠分组、待审提案、软预算与告警，另带实时视口（viewport）与选中节点（selection）。 */
    async canvasState(canvasPath) {
      return callTool("canvas_state", canvasPath ? { canvasPath } : {});
    },
    /**
     * 独立浏览器模式专用：把当前视口与选中节点上报给本地桥（/api/ui-state），
     * 供 /mcp 的 canvas_state 实时合并；非独立模式或离线时静默跳过，不发任何请求。
     */
    async reportUiState(payload) {
      if (!bridge.httpMode || !bridge.endpoints || !bridge.endpoints.uiStateEndpoint) return null;
      const body = { ...(payload || {}) };
      if (!body.appToken && bridge.endpoints.appToken) body.appToken = bridge.endpoints.appToken;
      const headers = { "content-type": "application/json" };
      if (body.appToken) headers["x-xh-app-token"] = body.appToken;
      const res = await fetch(bridge.endpoints.uiStateEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        keepalive: true,
      });
      if (!res.ok) throw new Error(`上报视图状态失败（HTTP ${res.status}）`);
      return res.json().catch(() => ({ ok: true }));
    },
    /** 语义批处理写盘：服务端一次校验、一次写盘、返回 diff 与最新 mtime。 */
    async applyLayoutOps(payload) {
      return callTool("apply_layout_ops", payload || {});
    },
    async listCanvases(folder) {
      return callTool("app_list_canvases", folder ? { folder } : {});
    },
    /** 第 1 页玄关：工作区主题匣总览 + 本地 .skill.md / .layout.json 清单。 */
    async listWorkspaceOverview() {
      return callTool("app_list_workspace_overview", {});
    },
    /** 第 1 页玄关：建一只主题匣，落单问题卡起手画布与同目录三件。 */
    async createFolderTopic(name) {
      return callTool("app_create_folder_topic", { name });
    },
    async openVaultFolder(folder) {
      return callTool("app_open_vault_folder", folder ? { folder } : {});
    },
    /** 用系统默认程序打开工作区内单个文件：PDF 与代码全文的兜底通道。 */
    async openVaultFile(filePath) {
      return callTool("app_open_vault_file", { filePath });
    },
    /** V09：Markdown 包预览 / 下载（scope: canvas / folder / selection；preview: true 只看文件树）。 */
    async exportMarkdown(payload) {
      return callTool("app_export_markdown", payload || {});
    },
    /** V09：结构化备份预览 / 下载（含完整 meta、真实资产字节与校验清单）。 */
    async exportBackup(payload) {
      return callTool("app_export_backup", payload || {});
    },
    /** V09：校验并恢复结构化备份（默认落盘为新画布；overwrite 需 expectedMtimeMs 保护）。 */
    async restoreBackup(payload) {
      return callTool("app_restore_backup", payload || {});
    },
    /** V09：二进制文件下载（ZIP）：优先宿主 downloadFile 的 blob 资源，失败退回浏览器原生下载。 */
    async downloadBytes(name, base64, mimeType = "application/zip") {
      const raw = String(base64 || "");
      if (bridge.app && typeof bridge.app.downloadFile === "function") {
        try {
          const contents = [{
            type: "resource",
            resource: { uri: `file:///${encodeURIComponent(name)}`, mimeType, blob: raw },
          }];
          const res = await bridge.app.downloadFile({ contents });
          if (!(res && res.isError)) return true;
        } catch (err) {
          // 宿主不支持 blob 资源：退回浏览器原生下载。
        }
      }
      const binary = atob(raw);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    },
    /** 手写收口：三栏由本人填写，服务端只负责落盘与回写元数据。 */
    async saveKnowledgeCard(payload) {
      return callTool("app_save_knowledge_card", payload || {});
    },
    /** 草稿原地落盘：未封存的条目随手起草，允许留白，写回 <stem>.card.md（草稿态）。 */
    async saveKnowledgeCardDraft(payload) {
      return callTool("app_save_knowledge_card", { ...(payload || {}), status: "draft" });
    },
    /** 版本回退：当前主卡先归档，再以新版本号写回目标历史版的内容。 */
    async rollbackKnowledgeCard(payload) {
      return callTool("app_rollback_knowledge_card", payload || {});
    },
    async downloadFile(name, text, mimeType = "application/json") {
      const contents = [{
        type: "resource",
        resource: { uri: `file:///${encodeURIComponent(name)}`, mimeType, text },
      }];
      if (bridge.app && typeof bridge.app.downloadFile === "function") {
        try {
          const res = await bridge.app.downloadFile({ contents });
          if (!(res && res.isError)) return true;
        } catch (err) {
          // 宿主在但没连上：退回浏览器原生下载，独立预览也能把文件交到手上。
        }
      }
      const blob = new Blob([text], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    },
    canUpdateContext() {
      return Boolean(bridge.capabilities && bridge.capabilities.updateModelContext);
    },
    canMessage() {
      return Boolean(bridge.capabilities && bridge.capabilities.message);
    },
    async sendSelectionToContext(summaryText, structured) {
      if (!bridge.app || !bridge.canUpdateContext()) return false;
      const payload = { content: [{ type: "text", text: summaryText }] };
      if (structured) payload.structuredContent = structured;
      await bridge.app.updateModelContext(payload);
      return true;
    },
    async askAiAboutSelection(promptText) {
      if (!bridge.app || !bridge.canMessage()) return false;
      const result = await bridge.app.sendMessage({
        role: "user",
        content: [{ type: "text", text: promptText }],
      });
      return !(result && result.isError);
    },
    /**
     * 独立浏览器模式专用：只发指针（nodeId / nodeTitle / question），正文由本地桥按 id 取。
     * 真宿主里没有这个通道，返回 null，由调用方退回 sendMessage。
     */
    async askAi(payload) {
      if (!bridge.httpMode || !bridge.endpoints.aiEndpoint) return null;
      const uiToken = bridge.endpoints.appToken || hostToken();
      const headers = { "content-type": "application/json" };
      if (uiToken) headers["x-xh-app-token"] = uiToken;
      const res = await fetch(bridge.endpoints.aiEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload || {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `问 AI 失败（HTTP ${res.status}）`);
      return data;
    },
  });
}
