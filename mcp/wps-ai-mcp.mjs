#!/usr/bin/env node
// wps-ai-mcp.mjs — 零依赖 stdio MCP Server（JSON-RPC 2.0）
// 对接本地网关 http://127.0.0.1:8788，向 DSH / WorkBuddy / ZCode 暴露 WPS AI 与文档能力。
import readline from "node:readline";

const GATEWAY = (process.env.WPS_AI_GATEWAY || "http://127.0.0.1:8788").replace(/\/+$/, "");
const SERVER_INFO = { name: "wps-ai-mcp", version: "0.1.0" };
const PROTOCOL_VERSION = "2024-11-05";

const TOOLS = [
  {
    name: "wps_ai_status",
    description: "查看 WPS AI 桥完整状态：本地网关健康与模型 profile、hook runner / watchdog 进程、已挂接 WPS 进程、P0/P1/P2 改写与污染计数、启动自检（hook 点是否全部命中；未命中时 warnings 非空）、加载项桥在线情况。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "wps_ai_chat",
    description: "在 WPS 客户端内驱动官方 WPS AI 会话（等同于在右侧 WPS AI 窗口输入并读取回复）。依赖 WPS 加载项桥与 window.Extention.CommonAI。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "发送给 WPS AI 的问题/指令" },
        app: { type: "string", enum: ["wps", "et", "wpp"], description: "当前 WPS 应用（默认 wps）" },
        timeoutMs: { type: "number", description: "等待回复超时毫秒，默认 120000" }
      },
      required: ["prompt"],
      additionalProperties: false
    }
  },
  {
    name: "lingxi_chat",
    description: "调用 WPS 灵犀（Lingxi）官方 Agent 的 cowork WebSocket 通道：支持思考、工具调用、云端沙箱执行代码与文件回传。需要本机配置 wps_sid。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "发送给灵犀 Agent 的任务描述" },
        model: { type: "string", description: "模型 key（可留空使用默认 qwen3.8_flash；可用 lingxi_models 查询）" },
        reasoningEffort: { type: "string", enum: ["low", "medium", "high", "max"], description: "思考强度，默认 low" },
        timeoutMs: { type: "number", description: "等待超时毫秒，默认 180000" }
      },
      required: ["text"],
      additionalProperties: false
    }
  },
  {
    name: "lingxi_models",
    description: "列出 WPS 灵犀当前账号可用的模型 key 与计划信息。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "lingxi_balance",
    description: "查询 WPS 灵犀账号当前积分余额。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "api_chat",
    description: "调用本地网关 modelProfiles.api（与 WPS cowork 面板默认模型完全同源），可读写当前 WPS 文档。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "用户指令" },
        app: { type: "string", enum: ["wps", "et", "wpp"], description: "当前 WPS 应用（默认 wps）" },
        sessionId: { type: "string", description: "会话 ID，可留空" },
        modelProfile: { type: "string", description: "模型档案，默认 api；与 WPS 面板默认值一致" }
      },
      required: ["prompt"],
      additionalProperties: false
    }
  },
  {
    name: "wps_doc_status",
    description: "读取当前 WPS/Office 进程与已打开文档状态。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "wps_doc_command",
    description: "调用 OfficeHelper 对当前 WPS 文档执行命令（如 read / edit / save / status 等，具体命令名见网关 /api/office）。",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "helper 命令名，例如 status、edit、save" },
        args: { type: "object", description: "命令参数对象", additionalProperties: true },
        timeoutMs: { type: "number", description: "超时毫秒，默认 60000" }
      },
      required: ["command"],
      additionalProperties: false
    }
  }
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

function error(id, code, message, data) {
  send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
}

async function fetchJson(path, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(GATEWAY + path, { ...options, signal: controller.signal });
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!resp.ok) {
      const detail = data && data.error ? data.error : text.slice(0, 300);
      throw new Error(`HTTP ${resp.status}: ${detail}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function parseSseReply(resp) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let reply = "";
  let errorText = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let type = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) type = line.slice(6).trim();
        if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      let obj = null;
      try { obj = JSON.parse(data); } catch { obj = { text: data }; }
      if (type === "block.delta") reply += obj.textDelta || "";
      if (type === "run.failed") errorText = obj.error || "run failed";
    }
  }
  if (errorText && !reply) throw new Error(errorText);
  return reply;
}

async function callTool(name, args = {}) {
  if (name === "wps_ai_status") {
    const [health, models, diag, bridge, hook] = await Promise.all([
      fetchJson("/api/health", {}, 8000).catch((e) => ({ error: e.message })),
      fetchJson("/api/models", {}, 8000).catch((e) => ({ error: e.message })),
      fetchJson("/api/diag", {}, 8000).catch((e) => ({ error: e.message })),
      fetchJson("/api/ai-bridge/status", {}, 8000).catch((e) => ({ error: e.message })),
      fetchJson("/api/hook-status", {}, 8000).catch((e) => ({ error: e.message }))
    ]);
    return JSON.stringify({
      gateway: GATEWAY,
      health,
      modelProfile: "api",
      models,
      hook: hook && !hook.error ? {
        runnerPid: hook.runnerPid,
        runnerAlive: hook.runnerAlive,
        watchdog: hook.watchdog,
        attachedWps: hook.attachedWps,
        counters: hook.counters,
        selfcheck: hook.selfcheck,
        warnings: hook.warnings
      } : hook,
      diag,
      bridge
    }, null, 2);
  }

  if (name === "wps_ai_chat") {
    const data = await fetchJson("/api/ai-bridge/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: String(args.prompt || ""),
        app: args.app || "wps",
        timeoutMs: Number(args.timeoutMs || 120000)
      })
    }, Number(args.timeoutMs || 120000) + 10000);
    if (!data || data.ok !== true) throw new Error(data && data.error ? data.error : "wps_ai_chat failed");
    return String(data.text || "");
  }

  if (name === "lingxi_chat") {
    const timeoutMs = Number(args.timeoutMs || 180000);
    const data = await fetchJson("/api/lingxi/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: String(args.text || ""),
        model: args.model || "",
        reasoningEffort: args.reasoningEffort || "low",
        timeoutMs
      })
    }, timeoutMs + 15000);
    if (!data || data.ok !== true) throw new Error(data && data.error ? data.error : "lingxi_chat failed");
    const parts = [];
    if (data.reasoning) parts.push("[思考]\n" + data.reasoning);
    parts.push(data.text || "");
    if (Array.isArray(data.tools) && data.tools.length) {
      parts.push("[工具调用]\n" + data.tools.map((t) => JSON.stringify(t)).join("\n"));
    }
    return parts.join("\n\n");
  }

  if (name === "lingxi_models") {
    return JSON.stringify(await fetchJson("/api/lingxi/models", {}, 30000), null, 2);
  }

  if (name === "lingxi_balance") {
    return JSON.stringify(await fetchJson("/api/lingxi/balance", {}, 30000), null, 2);
  }

  if (name === "api_chat") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);
    try {
      const resp = await fetch(GATEWAY + "/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          app: args.app || "wps",
          prompt: String(args.prompt || ""),
          sessionId: args.sessionId || "mcp",
          modelProfile: args.modelProfile || "api"
        }),
        signal: controller.signal
      });
      if (!resp.ok) {
        const t = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${t.slice(0, 300)}`);
      }
      return await parseSseReply(resp);
    } finally {
      clearTimeout(timer);
    }
  }

  if (name === "wps_doc_status") {
    return JSON.stringify(await fetchJson("/api/status", {}, 30000), null, 2);
  }

  if (name === "wps_doc_command") {
    const data = await fetchJson("/api/office", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: String(args.command || ""),
        args: args.args || {},
        timeoutMs: Number(args.timeoutMs || 60000)
      })
    }, Number(args.timeoutMs || 60000) + 5000);
    return JSON.stringify(data, null, 2);
  }

  throw new Error(`unknown tool: ${name}`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    const clientVersion = params && params.protocolVersion ? params.protocolVersion : PROTOCOL_VERSION;
    return result(id, {
      protocolVersion: clientVersion,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO
    });
  }
  if (method === "notifications/initialized") return;
  if (method === "ping") return result(id, {});
  if (method === "tools/list") return result(id, { tools: TOOLS });
  if (method === "tools/call") {
    const toolName = params && params.name;
    const toolArgs = (params && params.arguments) || {};
    try {
      const text = await callTool(toolName, toolArgs);
      return result(id, { content: [{ type: "text", text }], isError: false });
    } catch (e) {
      return result(id, { content: [{ type: "text", text: `工具 ${toolName} 失败: ${e.message}` }], isError: true });
    }
  }
  if (method === "resources/list") return result(id, { resources: [] });
  if (method === "prompts/list") return result(id, { prompts: [] });
  return error(id, -32601, `Method not found: ${method}`);
}

let pending = 0;
let stdinClosed = false;

async function processLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  pending++;
  try {
    let msg;
    try { msg = JSON.parse(trimmed); } catch (e) {
      error(null, -32700, "Parse error");
      return;
    }
    if (Array.isArray(msg)) {
      for (const item of msg) await handleRequest(item);
      return;
    }
    if (!msg || typeof msg.method !== "string") {
      if (msg && msg.id !== undefined) error(msg.id, -32600, "Invalid Request");
      return;
    }
    await handleRequest(msg);
  } finally {
    pending--;
    if (stdinClosed && pending === 0) process.exit(0);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => { processLine(line); });
rl.on("close", () => {
  stdinClosed = true;
  if (pending === 0) process.exit(0);
});
process.on("uncaughtException", (e) => {
  process.stderr.write(`[wps-ai-mcp] ${e.stack || e}\n`);
});
