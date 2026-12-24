#!/usr/bin/env node
// wps-ai-mcp.mjs — 零依赖 stdio MCP Server（JSON-RPC 2.0）
// 对接本地网关 http://127.0.0.1:8788，向 DSH / WorkBuddy / ZCode 等外部 Agent 暴露 WPS AI、模型设置与文档操作能力。
import readline from "node:readline";

const GATEWAY = (process.env.WPS_AI_GATEWAY || "http://127.0.0.1:8788").replace(/\/+$/, "");
const SERVER_INFO = { name: "wps-ai-mcp", version: "0.2.0" };
const PROTOCOL_VERSION = "2024-11-05";

const APP_MAP = {
  wps: "word",
  word: "word",
  et: "excel",
  excel: "excel",
  wpp: "ppt",
  ppt: "ppt"
};

const TOOLS = [
  {
    name: "wps_ai_status",
    description: "查看 WPS AI 桥完整状态：本地网关健康与模型 profile、hook runner / watchdog 进程、已挂接 WPS 进程、P0/P1/P2 改写与污染计数、启动自检（hook 点是否全部命中；未命中时 warnings 非空）、加载项桥在线情况。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "wps_ai_settings",
    description: "读取、热更新或测试本地网关的 OpenAI 兼容模型配置（gateway/config.json）。支持 action=get（默认，返回脱敏配置与 mcpConfig）、action=update（原子写入并热重载，绝不回显明文 apiKey）、action=test（测试上游连通性与可用模型列表）。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "update", "test"], description: "操作类型：get（默认读取脱敏配置）、update（热更新配置）、test（测试上游连通性）" },
        profile: { type: "string", description: "模型档案名，默认 api" },
        baseUrl: { type: "string", description: "上游 OpenAI 兼容 Base URL（如 http://127.0.0.1:3065/v1），用于 update / test" },
        apiKey: { type: "string", description: "上游 API Key（仅用于 update / test，返回值绝不回显明文）" },
        clearApiKey: { type: "boolean", description: "设为 true 时清空已保存的 apiKey（仅用于 update）" },
        name: { type: "string", description: "模型名称（model id），用于 update / test" },
        temperature: { type: "number", minimum: 0, maximum: 2, description: "采样温度 0~2（仅用于 update）" },
        label: { type: "string", description: "模型档案显示标签（仅用于 update）" },
        provider: { type: "string", description: "模型提供方标识，默认 openai-compatible（仅用于 update）" }
      },
      additionalProperties: false
    }
  },
  {
    name: "wps_ai_models",
    description: "列出本地网关已配置的模型档案（GET /api/models，不含明文 apiKey）；设置 fetchUpstream=true 时顺带探测上游 /models 返回实时可用模型列表。",
    inputSchema: {
      type: "object",
      properties: {
        fetchUpstream: { type: "boolean", description: "是否同时探测上游可用模型列表（调用 POST /api/config/test），默认 false" },
        profile: { type: "string", description: "探测上游时使用的档案名，默认 api" }
      },
      additionalProperties: false
    }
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
    name: "wps_doc_read",
    description: "读取当前已打开的 Word（wps）/ Excel（et）/ PPT（wpp）文档内容。支持按段落范围、表格序号、工作表/区域、幻灯片页码读取。",
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", enum: ["wps", "et", "wpp", "word", "excel", "ppt"], description: "目标应用：wps/word（默认）、et/excel、wpp/ppt" },
        doc: { type: "string", description: "可选：指定已打开文档的文件名或完整路径；留空读取当前活动文档" },
        from: { type: "integer", minimum: 1, description: "Word：起始段落号（1-based，默认 1）" },
        count: { type: "integer", minimum: 1, maximum: 400, description: "Word：最多读取段落数（1~400，默认 120）" },
        table: { type: "integer", minimum: 1, description: "Word：读取指定序号（1-based）表格的单元格内容" },
        sheet: { type: "string", description: "Excel：工作表名称或 1-based 序号；留空读当前活动表" },
        range: { type: "string", description: "Excel：单元格区域（如 A1:F20）；留空读 UsedRange" },
        slide: { type: "integer", minimum: 1, description: "PPT：读取指定页码（1-based）；留空读全部幻灯片" },
        full: { type: "boolean", description: "Word/PPT：是否返回未截断的完整文本，默认 false" },
        timeoutMs: { type: "number", description: "超时毫秒，默认 60000" }
      },
      additionalProperties: false
    }
  },
  {
    name: "wps_doc_write",
    description: "对当前打开的 Word（wps）文档执行文本写入、指定位置插入或查找替换，并可选择立即保存。",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["append", "insert", "replace"], description: "写入模式：append（末尾追加，默认）、insert（按位置插入段落）、replace（全文查找替换）" },
        doc: { type: "string", description: "可选：指定已打开文档的文件名或完整路径；留空操作当前活动文档" },
        text: { type: "string", description: "待写入/插入的文本（支持 \\n 分段）；mode=append/insert 时与 items 二选一" },
        items: {
          type: "array",
          description: "待写入/插入的多段内容数组（字符串或 {text, style} 对象）；mode=append/insert 时与 text 二选一",
          items: {}
        },
        where: { type: "string", enum: ["end", "start", "before", "after"], description: "mode=insert 时的插入位置：end/start/before/after（给定 para 时默认 after，否则 end）" },
        para: { type: "integer", minimum: 1, description: "mode=insert 且 where 为 before/after 时的锚点段落号（1-based）" },
        expect: { type: "string", description: "可选：锚点段落开头预期文本，用于防误定位校验" },
        style: { type: "string", description: "可选：段落样式（如 Title、Heading 1、Heading 2）" },
        find: { type: "string", description: "mode=replace 时必填：待查找的原文" },
        replace: { type: "string", description: "mode=replace 时的替换文本（默认空字符串）" },
        all: { type: "boolean", description: "mode=replace 时是否全部替换，默认 true" },
        matchCase: { type: "boolean", description: "mode=replace 时是否区分大小写，默认 true" },
        save: { type: "boolean", description: "写入完成后是否自动保存文档，默认 false" },
        timeoutMs: { type: "number", description: "超时毫秒，默认 60000" }
      },
      additionalProperties: false
    }
  },
  {
    name: "wps_sheet_ops",
    description: "对当前打开的 Excel（et）工作簿执行高频表格操作：列出工作表、读取区域、写入值/公式、增删改工作表、增删行、自适应列宽、设置格式。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_sheets", "read_range", "write_range", "add_sheet", "rename_sheet", "delete_sheet", "insert_rows", "delete_rows", "autofit", "format_range"],
          description: "表格操作类型"
        },
        doc: { type: "string", description: "可选：指定已打开工作簿文件名或完整路径" },
        sheet: { type: "string", description: "可选：工作表名称或 1-based 序号；留空操作当前活动表" },
        range: { type: "string", description: "单元格或区域（如 A1 或 A1:D10）" },
        values: {
          type: "array",
          description: "action=write_range 时必填：二维数组（行×列），单元格支持数值、字符串或以 = 开头的公式",
          items: {}
        },
        name: { type: "string", description: "action=add_sheet / rename_sheet 时的工作表名称" },
        row: { type: "integer", minimum: 1, description: "action=insert_rows / delete_rows 时的起始行号（1-based）" },
        count: { type: "integer", minimum: 1, description: "action=insert_rows / delete_rows 时的行数，默认 1" },
        format: { type: "object", description: "action=format_range / write_range 时的格式对象（如 bold, fill, color, numberFormat, align）", additionalProperties: true },
        save: { type: "boolean", description: "写操作完成后是否自动保存工作簿，默认 false" },
        timeoutMs: { type: "number", description: "超时毫秒，默认 60000" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "wps_ppt_ops",
    description: "对当前打开的 PPT（wpp）演示文稿执行高频操作：读取幻灯片大纲/文本、新增幻灯片、编辑形状文本、添加文本框、设置演讲者备注、复制或删除幻灯片。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["read_slides", "add_slide", "set_text", "add_textbox", "set_notes", "delete_slide", "duplicate_slide"],
          description: "PPT 操作类型"
        },
        doc: { type: "string", description: "可选：指定已打开演示文稿文件名或完整路径" },
        slide: { type: "integer", minimum: 1, description: "目标幻灯片页码（1-based）；read_slides 留空读全部" },
        full: { type: "boolean", description: "action=read_slides 时是否返回完整文本，默认 false" },
        at: { type: "integer", minimum: 1, description: "action=add_slide 时的插入页码（1-based，默认末尾）" },
        to: { type: "integer", minimum: 1, description: "action=duplicate_slide 时的目标页码（1-based）" },
        layout: { type: "string", description: "action=add_slide 时的版式（如 title_content、title、blank）" },
        title: { type: "string", description: "action=add_slide 时的标题文本" },
        body: { type: "string", description: "action=add_slide 时的正文文本" },
        notes: { type: "string", description: "action=add_slide 时的演讲者备注" },
        shape: { type: "string", description: "action=set_text 时必填：目标形状名称或 id" },
        text: { type: "string", description: "action=set_text / add_textbox / set_notes 时的文本内容" },
        left: { type: "number", description: "action=add_textbox 时的左边距（pt）" },
        top: { type: "number", description: "action=add_textbox 时的上边距（pt）" },
        width: { type: "number", description: "action=add_textbox 时的宽度（pt）" },
        height: { type: "number", description: "action=add_textbox 时的高度（pt）" },
        save: { type: "boolean", description: "写操作完成后是否自动保存演示文稿，默认 false" },
        timeoutMs: { type: "number", description: "超时毫秒，默认 60000" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "wps_doc_export_pdf",
    description: "将当前已打开的 Word（wps）/ Excel（et）/ PPT（wpp）文档导出为 PDF 到指定的绝对路径（自动创建上级目录）。",
    inputSchema: {
      type: "object",
      properties: {
        outputPath: { type: "string", description: "导出 PDF 的绝对路径（须以 .pdf 结尾，例如 D:\\\\temp\\\\report.pdf）" },
        app: { type: "string", enum: ["wps", "et", "wpp", "word", "excel", "ppt"], description: "目标应用：wps/word（默认）、et/excel、wpp/ppt" },
        doc: { type: "string", description: "可选：指定已打开文档的文件名或完整路径；留空导出当前活动文档" },
        timeoutMs: { type: "number", description: "超时毫秒，默认 120000" }
      },
      required: ["outputPath"],
      additionalProperties: false
    }
  },
  {
    name: "wps_doc_command",
    description: "底层全量兜底工具：直接调用 OfficeHelper 对当前 WPS/Office 文档执行任意命令。主要可用命令：ping、status、open、read、edit、render、save、close、undo、view、settle、quit、card（具体参数见网关 /api/office 与 OfficeHelper.cs）。",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "helper 命令名，例如 status、open、read、edit、render、save、close、undo" },
        args: { type: "object", description: "命令参数对象（如 {app:'word', ops:[...]}）", additionalProperties: true },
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

function normalizeApp(raw, fallback = "word") {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const key = String(raw).trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(APP_MAP, key)) return APP_MAP[key];
  throw new Error(`无效的 app 参数 "${raw}"：请使用 wps/word、et/excel 或 wpp/ppt`);
}

function isAbsoluteWindowsOrPosixPath(p) {
  return /^[a-zA-Z]:[\\/]/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p) || p.startsWith("/");
}

function scrubSecret(text, secret) {
  const out = String(text ?? "");
  const s = typeof secret === "string" ? secret.trim() : "";
  if (!s) return out;
  return out.split(s).join("<redacted>");
}

function isGatewayOfflineError(err) {
  const code = err?.cause?.code || err?.code || "";
  const msg = String(err?.cause?.message || err?.message || "");
  return (
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "ENOTFOUND" ||
    code === "EHOSTUNREACH" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    /ECONNREFUSED|fetch failed|connect ECONNREFUSED|socket hang up/i.test(msg)
  );
}

function formatGatewayError(err, timeoutMs) {
  if (err?.name === "AbortError" || err?.name === "TimeoutError") {
    const e = new Error(`本地网关 (${GATEWAY}) 响应超时（${timeoutMs}ms）。请检查网关或上游模型状态；如需启动网关，请运行 hook\\start-hook.bat start 或启动 gateway\\server.mjs。`);
    e.isGatewayOffline = true;
    return e;
  }
  if (isGatewayOfflineError(err)) {
    const e = new Error(`无法连接本地网关 (${GATEWAY})：服务未启动或端口不可达。请先运行 hook\\start-hook.bat start（或单独启动 runtime\\node.exe gateway\\server.mjs）后重试。`);
    e.isGatewayOffline = true;
    return e;
  }
  return err instanceof Error ? err : new Error(String(err));
}

async function fetchJson(path, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let resp;
    try {
      resp = await fetch(GATEWAY + path, { ...options, signal: controller.signal });
    } catch (err) {
      throw formatGatewayError(err, timeoutMs);
    }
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

async function callOffice(command, officeArgs = {}, timeoutMs = 60000) {
  const safeTimeout = Math.max(5000, Number(timeoutMs || 60000));
  return await fetchJson("/api/office", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      command,
      args: officeArgs,
      timeoutMs: safeTimeout
    })
  }, safeTimeout + 5000);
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
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("工具参数必须为 JSON 对象");
  }

  if (name === "wps_ai_status") {
    let health;
    try {
      health = await fetchJson("/api/health", {}, 8000);
    } catch (e) {
      if (e && e.isGatewayOffline) throw e;
      health = { error: e.message };
    }
    const [models, diag, bridge, hook] = await Promise.all([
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
        standby: hook.standby,
        mode: hook.mode,
        attachedWps: hook.attachedWps,
        counters: hook.counters,
        selfcheck: hook.selfcheck,
        warnings: hook.warnings
      } : hook,
      diag,
      bridge
    }, null, 2);
  }

  if (name === "wps_ai_settings") {
    const action = String(args.action || "get").trim().toLowerCase();
    const secret = typeof args.apiKey === "string" ? args.apiKey.trim() : "";
    if (!["get", "update", "test"].includes(action)) {
      throw new Error(`无效的 action "${args.action}"：请使用 get、update 或 test`);
    }
    try {
      if (action === "get") {
        const data = await fetchJson("/api/config", {}, 15000);
        return JSON.stringify(data, null, 2);
      }
      if (action === "update") {
        const payload = {};
        if (args.profile !== undefined) payload.profile = String(args.profile);
        if (args.baseUrl !== undefined) payload.baseUrl = String(args.baseUrl);
        if (args.apiKey !== undefined) payload.apiKey = String(args.apiKey);
        if (args.clearApiKey !== undefined) payload.clearApiKey = Boolean(args.clearApiKey);
        if (args.name !== undefined) payload.name = String(args.name);
        if (args.temperature !== undefined) payload.temperature = Number(args.temperature);
        if (args.label !== undefined) payload.label = String(args.label);
        if (args.provider !== undefined) payload.provider = String(args.provider);
        const data = await fetchJson("/api/config", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        }, 15000);
        return scrubSecret(JSON.stringify(data, null, 2), secret);
      }
      const payload = {};
      if (args.profile !== undefined) payload.profile = String(args.profile);
      if (args.baseUrl !== undefined) payload.baseUrl = String(args.baseUrl);
      if (args.apiKey !== undefined) payload.apiKey = String(args.apiKey);
      if (args.name !== undefined) payload.name = String(args.name);
      const data = await fetchJson("/api/config/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      }, 20000);
      return scrubSecret(JSON.stringify(data, null, 2), secret);
    } catch (e) {
      throw new Error(scrubSecret(e.message, secret));
    }
  }

  if (name === "wps_ai_models") {
    const modelsData = await fetchJson("/api/models", {}, 15000);
    if (args.fetchUpstream === true) {
      const profile = args.profile ? String(args.profile) : "api";
      let upstream;
      try {
        upstream = await fetchJson("/api/config/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ profile })
        }, 20000);
      } catch (e) {
        upstream = { ok: false, models: [], error: e.message };
      }
      return JSON.stringify({ ...modelsData, upstream }, null, 2);
    }
    return JSON.stringify(modelsData, null, 2);
  }

  if (name === "wps_ai_chat") {
    const prompt = String(args.prompt || "").trim();
    if (!prompt) throw new Error("prompt 不能为空");
    const timeoutMs = Number(args.timeoutMs || 120000);
    const data = await fetchJson("/api/ai-bridge/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt,
        app: args.app || "wps",
        timeoutMs
      })
    }, timeoutMs + 10000);
    if (!data || data.ok !== true) throw new Error(data && data.error ? data.error : "wps_ai_chat failed");
    return String(data.text || "");
  }

  if (name === "lingxi_chat") {
    const text = String(args.text || "").trim();
    if (!text) throw new Error("text 不能为空");
    const timeoutMs = Number(args.timeoutMs || 180000);
    const data = await fetchJson("/api/lingxi/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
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
    const prompt = String(args.prompt || "").trim();
    if (!prompt) throw new Error("prompt 不能为空");
    const timeoutMs = 180000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let resp;
      try {
        resp = await fetch(GATEWAY + "/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            app: args.app || "wps",
            prompt,
            sessionId: args.sessionId || "mcp",
            modelProfile: args.modelProfile || "api"
          }),
          signal: controller.signal
        });
      } catch (err) {
        throw formatGatewayError(err, timeoutMs);
      }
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

  if (name === "wps_doc_read") {
    const kind = normalizeApp(args.app, "word");
    const officeArgs = { app: kind };
    if (args.doc) officeArgs.doc = String(args.doc);
    if (kind === "word") {
      if (args.table !== undefined) officeArgs.table = Number(args.table);
      if (args.from !== undefined) officeArgs.from = Number(args.from);
      if (args.count !== undefined) officeArgs.count = Number(args.count);
      if (args.full !== undefined) officeArgs.full = Boolean(args.full);
    } else if (kind === "excel") {
      if (args.sheet !== undefined && args.sheet !== "") officeArgs.sheet = String(args.sheet);
      if (args.range !== undefined && args.range !== "") officeArgs.range = String(args.range);
    } else if (kind === "ppt") {
      if (args.slide !== undefined) officeArgs.slide = Number(args.slide);
      if (args.full !== undefined) officeArgs.full = Boolean(args.full);
    }
    const data = await callOffice("read", officeArgs, args.timeoutMs || 60000);
    return JSON.stringify(data, null, 2);
  }

  if (name === "wps_doc_write") {
    const mode = String(args.mode || "append").trim().toLowerCase();
    if (!["append", "insert", "replace"].includes(mode)) {
      throw new Error(`无效的 mode "${args.mode}"：请使用 append、insert 或 replace`);
    }
    let op;
    if (mode === "replace") {
      const find = typeof args.find === "string" ? args.find : "";
      if (!find) throw new Error("mode=replace 时 find 不能为空");
      op = {
        op: "replace_text",
        find,
        replace: args.replace !== undefined ? String(args.replace) : "",
        all: args.all !== undefined ? Boolean(args.all) : true,
        matchCase: args.matchCase !== undefined ? Boolean(args.matchCase) : true
      };
    } else {
      const hasItems = Array.isArray(args.items) && args.items.length > 0;
      const hasText = typeof args.text === "string" && args.text.length > 0;
      if (!hasItems && !hasText) {
        throw new Error(`mode=${mode} 时必须提供 text 或非空 items`);
      }
      op = { op: "insert_paragraphs" };
      if (hasItems) op.items = args.items;
      else op.text = args.text;
      if (mode === "append") {
        op.where = "end";
      } else {
        if (args.where) op.where = String(args.where);
        else if (args.para !== undefined) op.where = "after";
        else op.where = "end";
        if (args.para !== undefined) op.para = Number(args.para);
        if (args.expect !== undefined) op.expect = String(args.expect);
      }
      if (args.style) op.style = String(args.style);
    }
    const officeArgs = {
      app: "word",
      ...(args.doc ? { doc: String(args.doc) } : {}),
      ops: [op],
      follow: false,
      typing: false,
      card: false
    };
    const editRes = await callOffice("edit", officeArgs, args.timeoutMs || 60000);
    if (args.save === true) {
      const saveRes = await callOffice("save", {
        app: "word",
        ...(args.doc ? { doc: String(args.doc) } : {})
      }, args.timeoutMs || 60000);
      return JSON.stringify({ ...editRes, saved: saveRes.result ?? saveRes }, null, 2);
    }
    return JSON.stringify(editRes, null, 2);
  }

  if (name === "wps_sheet_ops") {
    const action = String(args.action || "").trim().toLowerCase();
    const valid = ["list_sheets", "read_range", "write_range", "add_sheet", "rename_sheet", "delete_sheet", "insert_rows", "delete_rows", "autofit", "format_range"];
    if (!valid.includes(action)) {
      throw new Error(`无效的 action "${args.action}"：支持 ${valid.join(" / ")}`);
    }
    const base = { app: "excel", ...(args.doc ? { doc: String(args.doc) } : {}) };
    if (action === "list_sheets") {
      const data = await callOffice("read", { ...base, range: "A1" }, args.timeoutMs || 60000);
      const r = data?.result || {};
      return JSON.stringify({ ok: true, result: { activeSheet: r.sheet || null, sheets: r.sheets || [] } }, null, 2);
    }
    if (action === "read_range") {
      const readArgs = { ...base };
      if (args.sheet !== undefined && args.sheet !== "") readArgs.sheet = String(args.sheet);
      if (args.range !== undefined && args.range !== "") readArgs.range = String(args.range);
      const data = await callOffice("read", readArgs, args.timeoutMs || 60000);
      return JSON.stringify(data, null, 2);
    }
    const op = { op: action };
    if (args.sheet !== undefined && args.sheet !== "" && action !== "add_sheet") op.sheet = String(args.sheet);
    if (action === "write_range") {
      if (!Array.isArray(args.values) || args.values.length === 0) {
        throw new Error("action=write_range 时 values 必须为非空二维数组");
      }
      op.values = args.values;
      if (args.range) op.range = String(args.range);
      if (args.format && typeof args.format === "object" && !Array.isArray(args.format)) Object.assign(op, args.format);
    } else if (action === "add_sheet") {
      if (args.name) op.name = String(args.name);
    } else if (action === "rename_sheet") {
      if (!args.name) throw new Error("action=rename_sheet 时 name 不能为空");
      op.name = String(args.name);
    } else if (action === "insert_rows" || action === "delete_rows") {
      if (!Number.isInteger(args.row) || args.row < 1) throw new Error(`action=${action} 时 row 必须为 >= 1 的整数`);
      op.row = args.row;
      if (args.count !== undefined) op.count = Number(args.count);
    } else if (action === "autofit") {
      if (args.range) op.range = String(args.range);
    } else if (action === "format_range") {
      if (!args.range) throw new Error("action=format_range 时 range 不能为空");
      op.range = String(args.range);
      if (args.format && typeof args.format === "object" && !Array.isArray(args.format)) Object.assign(op, args.format);
    }
    const editRes = await callOffice("edit", { ...base, ops: [op], follow: false, typing: false, card: false }, args.timeoutMs || 60000);
    if (args.save === true) {
      const saveRes = await callOffice("save", base, args.timeoutMs || 60000);
      return JSON.stringify({ ...editRes, saved: saveRes.result ?? saveRes }, null, 2);
    }
    return JSON.stringify(editRes, null, 2);
  }

  if (name === "wps_ppt_ops") {
    const action = String(args.action || "").trim().toLowerCase();
    const valid = ["read_slides", "add_slide", "set_text", "add_textbox", "set_notes", "delete_slide", "duplicate_slide"];
    if (!valid.includes(action)) {
      throw new Error(`无效的 action "${args.action}"：支持 ${valid.join(" / ")}`);
    }
    const base = { app: "ppt", ...(args.doc ? { doc: String(args.doc) } : {}) };
    if (action === "read_slides") {
      const readArgs = { ...base };
      if (args.slide !== undefined) readArgs.slide = Number(args.slide);
      if (args.full !== undefined) readArgs.full = Boolean(args.full);
      const data = await callOffice("read", readArgs, args.timeoutMs || 60000);
      return JSON.stringify(data, null, 2);
    }
    const op = { op: action };
    if (action === "add_slide") {
      if (args.at !== undefined) op.at = Number(args.at);
      if (args.layout) op.layout = String(args.layout);
      if (args.title !== undefined) op.title = String(args.title);
      if (args.body !== undefined) op.body = String(args.body);
      if (args.notes !== undefined) op.notes = String(args.notes);
    } else {
      if (!Number.isInteger(args.slide) || args.slide < 1) {
        throw new Error(`action=${action} 时 slide 必须为 >= 1 的整数`);
      }
      op.slide = args.slide;
      if (action === "set_text") {
        if (!args.shape) throw new Error("action=set_text 时 shape 不能为空");
        if (args.text === undefined) throw new Error("action=set_text 时 text 不能为空");
        op.shape = String(args.shape);
        op.text = String(args.text);
      } else if (action === "add_textbox") {
        if (args.text === undefined) throw new Error("action=add_textbox 时 text 不能为空");
        op.text = String(args.text);
        if (args.left !== undefined) op.left = Number(args.left);
        if (args.top !== undefined) op.top = Number(args.top);
        if (args.width !== undefined) op.width = Number(args.width);
        if (args.height !== undefined) op.height = Number(args.height);
      } else if (action === "set_notes") {
        op.text = args.text !== undefined ? String(args.text) : "";
      } else if (action === "duplicate_slide") {
        if (args.to !== undefined) op.to = Number(args.to);
      }
    }
    const editRes = await callOffice("edit", { ...base, ops: [op], follow: false, typing: false, card: false }, args.timeoutMs || 60000);
    if (args.save === true) {
      const saveRes = await callOffice("save", base, args.timeoutMs || 60000);
      return JSON.stringify({ ...editRes, saved: saveRes.result ?? saveRes }, null, 2);
    }
    return JSON.stringify(editRes, null, 2);
  }

  if (name === "wps_doc_export_pdf") {
    const outputPath = String(args.outputPath || "").trim();
    if (!outputPath) throw new Error("outputPath 不能为空");
    if (!isAbsoluteWindowsOrPosixPath(outputPath)) {
      throw new Error(`outputPath 必须为绝对路径，当前为 "${outputPath}"`);
    }
    if (!outputPath.toLowerCase().endsWith(".pdf")) {
      throw new Error(`outputPath 必须以 .pdf 结尾，当前为 "${outputPath}"`);
    }
    const kind = normalizeApp(args.app, "word");
    const officeArgs = {
      app: kind,
      path: outputPath,
      ...(args.doc ? { doc: String(args.doc) } : {})
    };
    const data = await callOffice("save", officeArgs, args.timeoutMs || 120000);
    return JSON.stringify(data, null, 2);
  }

  if (name === "wps_doc_command") {
    const command = String(args.command || "").trim();
    if (!command) throw new Error("command 不能为空");
    const data = await callOffice(command, args.args || {}, args.timeoutMs || 60000);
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
    try { msg = JSON.parse(trimmed); } catch {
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
