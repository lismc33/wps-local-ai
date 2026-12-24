/*
 * cowork-bridge.mjs — WPS AI「独立生成」面板（kwpsblankgenerate / cowork_wps_agent_local）协议实现。
 *
 * ┌──────────────────── 协议来源：静态实测，非猜测 ────────────────────┐
 * │ D:\Users\WPS Office\12.1.0.30323\office6\addons\kwpsblankgenerate\res\dist\js\
 * │   chunk-vendors.js  （createSession / ws 客户端 / formatMessage 分发表）
 * │   chunk-common.js   （createSession 选项：sessionType / wsQueryParams / wsHeaders）
 * │ 真实请求体样本：hook/wps_requests.jsonl（POST /office/v5/ai/cowork/sessions）
 * └────────────────────────────────────────────────────────────────────┘
 *
 * 端点：
 *   POST   /office/v5/ai/cowork/sessions                         -> {data:{session_id}}
 *   WS     /office/v5/ai/cowork/sessions/{id}/completions/ws     -> 流式生成
 *   DELETE /office/v5/ai/cowork/sessions/{id}/completions        -> 停止生成（前端 mt()）
 *   POST   /office/v5/ai/cowork/completion/apply                 -> 应用到文档（前端 gt()）
 *   GET    /office/v5/ai/cowork/sessions/plans                   -> {data:{plans:[],models:[]}}
 *   GET    /office/v5/ai/cowork/upload_url                       -> 澄清上传（暂不实现，返回 404）
 *
 * 客户端行为（chunk-vendors.js 实测）：
 *   1. connect() 后立刻 send(buildSendBody(t))，body 形如
 *      { event:"user.input", data:{ agent, headers, agent_input:{text,...} }, prompt, refs, session_id, client_ingress }
 *   2. 若 5s 内没收到 event=="trace_init" 的消息，客户端会自行补一个假 tracelink（不会报错）——
 *      所以我们**必须**先发 trace_init。
 *   3. 每条 WS 消息是 JSON：{ event, data, tracelink? }
 *      事件分发表 le()：
 *        user.input            -> 回显用户气泡
 *        run.start / turn.start-> 无操作
 *        component.start       -> 新建一个组件气泡（type 决定渲染）
 *        component.content     -> 增量文本（data.delta / data.text / data.content / data.data）
 *        component.end         -> 组件收尾（data.full_content / data.payload）
 *        run.end               -> 结束（data.awaiting_input / data.agent_error）
 *        turn.end              -> 刷新文本快照
 *        error                 -> 错误
 *        trace_init            -> 设置 tracelink
 *      组件类型（te/ne/oe）：
 *        c_text（默认）/ c_reasoning -> 文本气泡（Q(e) 为真）
 *        其它（c_tool_call / c_write_file / c_execute_code / ...）本实现不产生。
 *   5. 写文档通道：客户端在 user.input.data.tool_ops 中声明了 wps_edit_by_code。
 *      服务端在模型回复后发 client.operation.start（type=wps_edit_by_code，
 *      payload.code 用 XmlDoc.active().content.appendMarkdown + doc.commit），
 *      客户端执行后回 client.operation.result；服务端记录结果后再结束本轮。
 *      —— 这是官方主链路；c_text 气泡只是次要产物，不能作为唯一验收条件。
 *   4. 客户端 onClose(code=1000) 且处于 processing 时会 updateStatus("done")；
 *      其它 close code 会报 "WebSocket closed"。所以正常结束必须用 **1000**。
 *
 * 文本协议（ne/oe 实测）：
 *   component.content: { id, group_id, type:"c_text", delta:"..." }        -> 累加到 textBuffer[id]
 *   component.end:     { id, group_id, type:"c_text", full_content:"..." } -> 取 full_content ?? 缓冲
 *
 * 兼容性：WPS 内置 WebSocket 客户端是 Chromium 104 的原生 WebSocket，
 *   只要求服务端完成标准 RFC6455 握手 + 文本帧；不支持 permessage-deflate 也能工作
 *   （客户端未声明扩展时我们不回 extension）。
 *
 * 安全：所有异常吞掉；任何失败都通过标准 error / run.end 事件告知前端，不抛到宿主。
 */

import { randomUUID, createHash } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeDocx } from "./docx-writer.mjs";
import {
  appendTurn as appendHistoryTurn,
  closeSessionRecord,
  completeTurn as completeHistoryTurn,
  createSessionRecord,
  failPendingTurns as failPendingHistoryTurns
} from "./history-store.mjs";

/* WS 帧日志。DSH_COWORK_WS_LOG 可覆盖（自测脚本必须指向临时文件，
 * 否则自测帧会混进真实 WPS 面板的证据日志，造成「假阳性验收」）。 */
const WS_LOG = process.env.DSH_COWORK_WS_LOG
  || fileURLToPath(new URL("../hook/cowork_ws.jsonl", import.meta.url));

/* ------------------------------------------------------------------ */
/* 会话存储                                                            */
/* ------------------------------------------------------------------ */
const sessions = new Map(); // sessionId -> { createdAt, turns: [], sockets:Set, lastGroupId }

/* 历史落盘（stage29）：cowork 会话同时写入 history-store（.cache/ai-sessions.json），
 * 供官方「历史会话」侧栏的 /office/v5/ai/sessions/* 端点读取。记录 id = cowork session_id。 */
const historyIds = new Map(); // sessionId -> history record session_id（同一 id，仅用于确认已建记录）
function ensureHistoryRecord(sessionId, meta = {}) {
  if (historyIds.has(sessionId)) return;
  historyIds.set(sessionId, true);
  createSessionRecord({ sessionId, source: "cowork", scene: meta.scene, filter: meta.filter, title: meta.title })
    .catch((e) => logWs({ dir: "history-error", sessionId, err: String(e && e.message) }));
}

/* 写文档通道（DSH_COWORK_WRITE_TOOL）：
 *   native（默认，__DIAG10__ 实测唯一落盘成功）—— WpsBlankDraft.onAIReply / onAIReplyFinished
 *   wps_edit_by_code —— XML Lab code mode（面板限制交互下 commit 被拒，仅留档）
 *   draftTool        —— raw_path/out_path → InsertFile（实测 InternalError，仅留档）
 *   none             —— 只发气泡，不写文档 */
const WRITE_TOOL = process.env.DSH_COWORK_WRITE_TOOL || "native";
const TOOL_TIMEOUT_MS = Number(process.env.DSH_COWORK_TOOL_TIMEOUT_MS || 20000);
const WORK_ROOT = process.env.DSH_COWORK_WORKDIR || join(tmpdir(), "dsh-cowork");
/* 生成结束后先让官方「完成/撤销」操作条可见，再自动触发「完成」。
 * 设为 0 可关闭自动完成（仅保留操作条，文档继续保持官方确认态）。 */
const AUTO_COMPLETE = process.env.DSH_COWORK_AUTO_COMPLETE !== "0";
const AUTO_COMPLETE_DELAY_MS = Number(process.env.DSH_COWORK_AUTO_COMPLETE_DELAY_MS || 1200);
const STREAM_CHUNK_DELAY_MS = Number(process.env.DSH_COWORK_STREAM_DELAY_MS || 35);
/* 仅用于 UI 回归：收尾后由渲染器自动填入并发送下一条 prompt。默认空队列。 */
const AUTO_PROMPTS = (() => {
  try {
    const value = JSON.parse(process.env.DSH_COWORK_AUTO_PROMPTS || "[]");
    return Array.isArray(value) ? value.map((v) => String(v || "")).filter(Boolean) : [];
  } catch { return []; }
})();

/* ------------------------------------------------------------------ */
/* RFC6455 最小服务端实现（无第三方依赖）                              */
/* ------------------------------------------------------------------ */
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function acceptKey(key) {
  return createHash("sha1").update(key + GUID).digest("base64");
}

/** 编码一个文本帧（server -> client，不掩码） */
function encodeTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** 编码 close 帧（server -> client，不掩码） */
function encodeCloseFrame(code = 1000, reason = "") {
  const reasonBuf = Buffer.from(reason, "utf8");
  // header(2) + code(2) + reason
  const buf = Buffer.alloc(4 + reasonBuf.length);
  buf[0] = 0x88;                          // FIN + opcode 8 (close)
  buf[1] = 2 + reasonBuf.length;          // payload length（<126）
  buf.writeUInt16BE(code, 2);             // close code 紧跟 header
  reasonBuf.copy(buf, 4);
  return buf;
}

/** 增量解析 client -> server 帧（支持分片与粘包） */
class FrameParser {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
  }

  /** 返回 {done:false} 表示数据还不够；返回 {done:true, opcode, payload} */
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out = [];
    for (;;) {
      if (this.buf.length < 2) break;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) break;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) break;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(64 * 1024 * 1024)) throw new Error("frame too large");
        len = Number(big);
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + len) break;
      let payload = this.buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        const copy = Buffer.from(payload);
        for (let i = 0; i < copy.length; i++) copy[i] ^= mask[i & 3];
        payload = copy;
      }
      this.buf = this.buf.subarray(offset + maskLen + len);

      if (opcode === 0x0) {
        // continuation
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          out.push({ opcode: this.fragmentOpcode, payload: full });
          this.fragments = [];
          this.fragmentOpcode = 0;
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          out.push({ opcode, payload });
        } else {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
        }
      } else {
        // control frame (close / ping / pong)
        out.push({ opcode, payload });
      }
    }
    return out;
  }
}

/* ------------------------------------------------------------------ */
/* 事件构造                                                            */
/* ------------------------------------------------------------------ */
function ev(event, data, tracelink) {
  const m = { event, data };
  if (tracelink) m.tracelink = tracelink;
  return JSON.stringify(m);
}

/** 从 client 发来的 user.input 消息里提取用户文本 */
export function extractPrompt(msg) {
  try {
    const d = msg?.data ?? {};
    const ai = d.agent_input ?? {};
    if (typeof ai.text === "string" && ai.text) return ai.text;
    if (typeof msg?.prompt === "string" && msg.prompt) return msg.prompt;
    if (Array.isArray(ai.parts)) {
      const joined = ai.parts
        .map((p) => (typeof p === "string" ? p : p?.text || p?.content || ""))
        .filter(Boolean)
        .join("\n");
      if (joined) return joined;
    }
    return "";
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 端点                                                           */
/* ------------------------------------------------------------------ */
export function createCoworkSession(meta = {}) {
  const id = `dsh-${randomUUID()}`;
  sessions.set(id, { createdAt: Date.now(), turns: [], sockets: new Set(), lastGroupId: "" });
  ensureHistoryRecord(id, meta);
  return id;
}

export function getSession(id) {
  return sessions.get(id);
}

export async function dropSession(id, options = {}) {
  const s = sessions.get(id);
  if (!s) return;
  s.stopping = true;
  const active = s.active || s.lastActive || null;
  if (active?.run) {
    try { active.run.aborted = true; } catch { /* ignore */ }
    /* stage32 真流式：同时中断上游 SSE 与 renderer 侧 writer（finish 将带 aborted:true，保留已写片） */
    try { if (typeof active.run.abortUpstream === "function") active.run.abortUpstream(); } catch { /* ignore */ }
  }

  /* 官方 stop 的顺序是「先关 WS，再发 DELETE」。流式正文此时可能只在面板里，
   * 尚未进入 native writer；DELETE 到达时用宿主机 COM 把已生成部分追加到当前文档，
   * 保证停止后已显示内容不会丢失。所有操作均 try/catch，失败只记录，不影响 WPS。 */
  let persisted = null;
  if (active?.partial && !active.writeCompleted && typeof options.persistPartial === "function") {
    try {
      persisted = await options.persistPartial({
        sessionId: id,
        groupId: active.groupId || s.lastGroupId || "",
        text: active.partial
      });
      active.persisted = true;
    } catch (error) {
      persisted = { ok: false, error: String(error?.message || error) };
    }
  }
  await logWs({
    dir: "abort", sessionId: id, groupId: active?.groupId || s.lastGroupId || "",
    partialLen: active?.partial?.length || 0,
    writeStarted: !!active?.writeStarted,
    writeCompleted: !!active?.writeCompleted,
    persisted: persisted ? { ok: persisted?.ok !== false, result: persisted } : null
  });

  for (const sock of s.sockets) {
    /* stop() 的前端顺序是「先关 WS，再发 DELETE」，因此这里通常是兜底：
     * 若帧仍可达，先让渲染器停止后续 chunk，并自动接受已写入部分。 */
    try {
      const toolId = `dsh-abort-${randomUUID().slice(0, 8)}`;
      sock.write(encodeTextFrame(ev("client.operation.start", {
        id: toolId,
        group_id: s.lastGroupId || "",
        type: "wps_edit_by_code",
        payload: { code: buildAbortCode() }
      })));
    } catch { /* ignore */ }
    setTimeout(() => {
      try { sock.write(encodeCloseFrame(1000, "session closed")); } catch { /* ignore */ }
      try { sock.end(); } catch { /* ignore */ }
    }, 1800);
  }
  sessions.delete(id);
  /* 会话停止/关闭：历史记录保留并标记 closed（官方 close 语义），侧栏仍可查看。 */
  closeSessionRecord(id).catch((e) => logWs({ dir: "history-error", sessionId: id, err: String(e && e.message) }));
}

/** 停止生成的渲染器兜底：设置中止位，等待活动 writer 收尾，再接受已写入内容。 */
function buildAbortCode() {
  return [
    "(async () => {",
    "  const out = { abort: true };",
    "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
    "  try {",
    "    const viewId = new URLSearchParams(globalThis.location.search).get('view_id');",
    "    const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
    "    const webview = globalThis.Extention && globalThis.Extention.Webview;",
    "    globalThis.__DSH_COWORK_ABORT__ = globalThis.__DSH_COWORK_ABORT__ || {};",
    "    globalThis.__DSH_COWORK_ABORT__[viewId] = true;",
    "    await sleep(900);",
    "    if (ext && typeof ext.onDecision === 'function') ext.onDecision({ viewId, accept: true });",
    "    if (ext && typeof ext.notifyVisibleState === 'function') ext.notifyVisibleState({ viewId, state: 'HIDE' });",
    "    if (webview && typeof webview.hide === 'function') webview.hide();",
    "    await sleep(500);",
    "    if (webview && typeof webview.show === 'function') webview.show();",
    "    out.ok = true;",
    "  } catch (e) { out.err = String(e && e.message); }",
    "  return JSON.stringify(out);",
    "})()"
  ].join("\n");
}

async function logWs(rec) {
  try {
    await appendFile(WS_LOG, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n", "utf8");
  } catch { /* ignore */ }
}

/** 查询参数只保留键名；wps_sid/token 等值永不进入日志。 */
function redactQuery(search) {
  try {
    const q = new URLSearchParams(String(search || ""));
    return `?${Array.from(q.keys()).map((k) => `${encodeURIComponent(k)}=<redacted>`).join("&")}`;
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* WebSocket upgrade 处理                                              */
/* ------------------------------------------------------------------ */
/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:stream').Duplex} socket
 * @param {Buffer} head
 * @param {{ callModel: Function, config: object, withResolvedApiKey: Function }} deps
 */
export async function handleCoworkWs(req, socket, head, deps) {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const accept = acceptKey(key);
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n` +
    "\r\n"
  );
  socket.setNoDelay(true);

  const url = new URL(req.url, "http://localhost");
  const m = url.pathname.match(/\/office\/v5\/ai\/cowork\/sessions\/([^/]+)\/completions\/ws$/);
  const sessionId = m ? decodeURIComponent(m[1]) : "";

  /* ---------- 透传模式（PASSTHROUGH=1）：把 WPS 的 WS 原样桥接到官方端点，
   * 只记录真实响应帧，不改写。用于任务 2 的样本采集。 ---------- */
  if (process.env.COWORK_PASSTHROUGH === "1" && sessionId && !sessionId.startsWith("dsh-")) {
    const { bridgeWs, logReal, redactUrl, withWpsSid } = await import("./cowork-passthrough.mjs");
    const upUrl = withWpsSid(`wss://api.wps.cn${url.pathname}${url.search}`, req.headers.cookie);
    const fwd = {};
    for (const k of ["cookie", "origin", "x-client-component", "x-client-product", "x-cc-product", "client-type", "open_position"]) {
      const v = req.headers[k];
      if (v) fwd[k] = v;
    }
    try {
      await bridgeWs(socket, upUrl, {
        headers: fwd,
        onUpstreamFrame: (t) => { logReal({ dir: "up", url: redactUrl(upUrl), frame: t.slice(0, 20000) }); },
        onClientFrame: (t) => { logReal({ dir: "down", url: redactUrl(upUrl), frame: t.slice(0, 20000) }); }
      });
      return;
    } catch (e) {
      await logReal({ dir: "error", url: redactUrl(upUrl), err: String(e && e.message) });
      try { socket.end(); } catch { /* ignore */ }
      return;
    }
  }

  const session = sessions.get(sessionId) || {
    createdAt: Date.now(), turns: [], sockets: new Set(), lastGroupId: ""
  };
  sessions.set(sessionId, session);
  session.sockets.add(socket);
  /* 网关重启后 WS 重连/新面板：确保历史记录存在（已存在则不重复建）。 */
  ensureHistoryRecord(sessionId);

  const tracelink = `dsh-${randomUUID()}`;
  let closed = false;
  let activeRun = null;
  const pendingToolResults = new Map(); // toolCallId -> { resolve, timer }

  const send = (text) => {
    if (closed) return false;
    try {
      const ok = socket.write(encodeTextFrame(text));
      // stage25 诊断：记录发出去的每一帧，确认「服务端写了」≠「客户端收到」
      let evName = "?";
      try { evName = JSON.parse(text).event || "?"; } catch { /* ignore */ }
      logWs({ dir: "send", sessionId, event: evName, bytes: text.length, drained: ok }).catch(() => {});
      return true;
    } catch { return false; }
  };

  const close = (code = 1000, reason = "") => {
    if (closed) return;
    closed = true;
    session.sockets.delete(socket);
    for (const [, p] of pendingToolResults) {
      try { clearTimeout(p.timer); } catch { /* ignore */ }
      try { p.resolve({ __closed: true }); } catch { /* ignore */ }
    }
    pendingToolResults.clear();
    try { socket.write(encodeCloseFrame(code, reason)); } catch { /* ignore */ }
    // 留一点时间让对端读到 close frame，避免客户端看到 1006（abnormal closure）
    setTimeout(() => { try { socket.end(); } catch { /* ignore */ } }, 120);
  };

  await logWs({ dir: "open", sessionId, query: redactQuery(url.search) });

  // 1) 必须先发 trace_init（客户端 5s 超时兜底，但显式发更稳）
  send(ev("trace_init", { tracelink }, tracelink));

  const parser = new FrameParser();
  if (head && head.length) {
    for (const f of parser.push(head)) await onFrame(f);
  }

  async function onFrame(frame) {
    if (frame.opcode === 0x8) { close(1000, ""); return; }
    if (frame.opcode === 0x9) { // ping -> pong
      try {
        const p = frame.payload;
        const buf = Buffer.alloc(2 + p.length);
        buf[0] = 0x8a; buf[1] = p.length; p.copy(buf, 2);
        socket.write(buf);
      } catch { /* ignore */ }
      return;
    }
    if (frame.opcode !== 0x1) return;

    let msg;
    try { msg = JSON.parse(frame.payload.toString("utf8")); }
    catch { await logWs({ dir: "recv-bad-json", sessionId }); return; }

    await logWs({ dir: "recv", sessionId, msg });

    if (msg?.event === "client.operation.result") {
      const d = msg?.data ?? {};
      const id = d.id;
      const p = id ? pendingToolResults.get(id) : null;
      if (p) {
        try { clearTimeout(p.timer); } catch { /* ignore */ }
        pendingToolResults.delete(id);
        p.resolve(d);
      }
      const parsed = parseToolResult(d.payload ?? d);
      await logWs({
        dir: "tool-result", sessionId, id,
        toolName: d.type || "", result: d.payload ?? null, parsed
      });
    } else if (msg?.event === "user.input") {
      if (activeRun) {
        try { activeRun.aborted = true; } catch { /* ignore */ }
        try { if (typeof activeRun.abortUpstream === "function") activeRun.abortUpstream(); } catch { /* ignore */ }
      }
      activeRun = { aborted: false, abortUpstream: null };
      try {
        const ac = new AbortController();
        activeRun.abortSignal = ac.signal;
        activeRun.abortUpstream = () => { try { ac.abort(); } catch { /* ignore */ } };
      } catch { activeRun.abortSignal = undefined; }
      session.active = {
        run: activeRun, groupId: session.lastGroupId || "", partial: "",
        writeStarted: false, writeCompleted: false, persisted: false
      };
      session.lastActive = null;
      await runGenerate(msg, activeRun).catch((e) => {
        failPendingHistoryTurns(sessionId, e).catch(() => {});
        send(ev("error", { result: "error", msg: String(e?.message || e), errorType: "service" }, tracelink));
        send(ev("run.end", { group_id: session.lastGroupId, id: randomUUID() }, tracelink));
      });
    } else if (msg?.event === "client.operation.result" || msg?.event === "client.operation.end") {
      // 前端工具执行结果，本地模型路径不会触发
    }
  }

  /** 构造 wps_edit_by_code 的 code-mode JS：把模型正文追加到当前文档并提交。 */
  function buildWriteCode(text) {
    const t = JSON.stringify(String(text ?? ""));
    return [
      "(async () => {",
      "  const doc = XmlDoc.active();",
      "  if (!doc) return JSON.stringify({ ok: false, error: 'no active document' });",
      "  const text = " + t + ";",
      "  if (!text.trim()) return JSON.stringify({ ok: false, error: 'empty content' });",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const enum_ = app && app.Enum;",
      "  let protBefore = -1, protAfter = -1, unprotected = false, restored = false;",
      "  try { protBefore = Number(ad && ad.ProtectionType); } catch (e) {}",
      "  const wasProtected = Number.isFinite(protBefore) && enum_ && protBefore !== enum_.wdNoProtection;",
      "  if (wasProtected) {",
      "    try { ad.Unprotect(); unprotected = true; } catch (e) {}",
      "    try { protAfter = Number(ad.ProtectionType); } catch (e) {}",
      "  }",
      "  const sel = doc.content.appendMarkdown(text);",
      "  const committed = await doc.commit('dsh-local-ai-write');",
      "  if (wasProtected && unprotected && protBefore === enum_.wdAllowOnlyReading) {",
      "    try { ad.Protect(enum_.wdAllowOnlyReading, false, '', false, false); restored = true; } catch (e) {}",
      "  }",
      "  if (committed && committed.ok === false) return JSON.stringify({ ok: false, error: 'commit failed', commit: committed });",
      "  return JSON.stringify({ ok: true, name: doc.name || '', filepath: doc.filepath || '', chars: text.length,",
      "    commit: committed ? { ok: committed.ok } : null,",
      "    protBefore, protAfter, unprotected, restored });",
      "})()"
    ].join("\n");
  }

  /** 只读诊断：文档保护状态 / JSAPI 可写性探测（__DIAG4__ 触发）。 */
  function buildDiagCode() {
    return [
      "(async () => {",
      "  const out = {};",
      "  const app = globalThis.Application;",
      "  out.hasApp = !!app;",
      "  const ad = app && app.ActiveDocument;",
      "  out.hasDoc = !!ad;",
      "  const enum_ = app && app.Enum;",
      "  out.enum = enum_ ? { noProt: enum_.wdNoProtection, readOnly: enum_.wdAllowOnlyReading,",
      "    revisions: enum_.wdAllowOnlyRevisions, comments: enum_.wdAllowOnlyComments } : null;",
      "  try { out.protBefore = Number(ad && ad.ProtectionType); } catch (e) { out.protErr = String(e && e.message); }",
      "  try { out.readOnlyProp = ad ? ad.ReadOnly : null; } catch (e) { out.readOnlyErr = String(e && e.message); }",
      "  try { out.name = ad ? ad.Name : null; } catch (e) {}",
      "  try { out.charsBefore = ad && ad.Content ? ad.Content.Text.length : null; } catch (e) {}",
      "  let doc = null;",
      "  try { doc = XmlDoc.active(); out.hasXmlDoc = !!doc; } catch (e) { out.xmlDocErr = String(e && e.message); }",
      "  if (doc) {",
      "    try { out.docProtection = doc.liveProtectionType(); } catch (e) { out.docProtErr = String(e && e.message); }",
      "    try { out.docReadonly = doc.isReadonly; } catch (e) {}",
      "  }",
      "  if (out.protBefore !== -1 && enum_ && out.protBefore !== enum_.wdNoProtection) {",
      "    try { ad.Unprotect(); out.unprotectCalled = true; } catch (e) { out.unprotectErr = String(e && e.message); }",
      "    try { out.protAfter = Number(ad.ProtectionType); } catch (e) {}",
      "  }",
      "  if (doc) {",
      "    try {",
      "      doc.content.appendMarkdown('DIAG4-PROBE');",
      "      const c = await doc.commit('diag4');",
      "      out.commitOk = c ? c.ok : null;",
      "      out.commitStage = c ? c.commitStage : null;",
      "      out.commitWriteState = c ? c.writeState : null;",
      "      out.commitMsgs = c && c.messages ? c.messages.map((m) => m.reason).slice(0, 6) : null;",
      "    } catch (e) { out.commitErr = String(e && e.message); }",
      "  }",
      "  try { out.charsAfter = ad && ad.Content ? ad.Content.Text.length : null; } catch (e) {}",
      "  if (out.unprotectCalled && enum_) {",
      "    try { ad.Protect(enum_.wdAllowOnlyReading, false, '', false, false); out.restored = true; } catch (e) { out.restoreErr = String(e && e.message); }",
      "  }",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 诊断：Unprotect 后 ProtectionType 的时序变化 + 是否可 commit（__DIAG5__ 触发）。 */
  function buildDiag5Code() {
    return [
      "(async () => {",
      "  const out = { series: [] };",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const enum_ = app && app.Enum;",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  const readProt = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR:' + (e && e.message); } };",
      "  out.prot0 = readProt();",
      "  try { ad.Unprotect(); out.unprotectCalled = true; } catch (e) { out.unprotectErr = String(e && e.message); }",
      "  for (let i = 0; i < 8; i++) { out.series.push(readProt()); await sleep(120); }",
      "  let doc = null;",
      "  try { doc = XmlDoc.active(); } catch (e) { out.xmlDocErr = String(e && e.message); }",
      "  if (doc) {",
      "    try {",
      "      doc.content.appendMarkdown('DIAG5-PROBE');",
      "      const c = await doc.commit('diag5');",
      "      out.commitOk = c ? c.ok : null;",
      "      out.commitStage = c ? c.commitStage : null;",
      "      out.commitWriteState = c ? c.writeState : null;",
      "      out.commitMsgs = c && c.messages ? c.messages.map((m) => m.reason).slice(0, 6) : null;",
      "    } catch (e) { out.commitErr = String(e && e.message); }",
      "  }",
      "  try { out.charsAfter = ad && ad.Content ? ad.Content.Text.length : null; } catch (e) {}",
      "  out.protEnd = readProt();",
      "  out.enumNoProt = enum_ ? enum_.wdNoProtection : null;",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 诊断：逐个尝试 JSAPI 写入策略，找出在「面板限制交互」下仍可落盘的通道（__DIAG7__）。 */
  function buildDiag7Code(rawPath) {
    const p = JSON.stringify(String(rawPath || ""));
    return [
      "(async () => {",
      "  const out = { tries: [] };",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const len = () => { try { return Number(ad.Content.Text.length); } catch (e) { return 'ERR:' + (e && e.message); } };",
      "  const prot = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR'; } };",
      "  out.prot0 = prot();",
      "  out.len0 = len();",
      "  const run = (name, fn) => {",
      "    const before = len();",
      "    let err = null;",
      "    try { fn(); } catch (e) { err = String(e && e.message || e); }",
      "    const after = len();",
      "    out.tries.push({ name, before, after, grew: typeof after === 'number' && typeof before === 'number' && after > before, err });",
      "  };",
      "  run('Content.InsertAfter', () => { ad.Content.InsertAfter('DIAG7-A\\r'); });",
      "  run('Range(end).InsertAfter', () => { const c = ad.Content; const r = ad.Range(c.End - 1, c.End - 1); r.InsertAfter('DIAG7-B\\r'); });",
      "  run('Paragraphs.Add+Text', () => { const p = ad.Paragraphs.Add(); p.Range.Text = 'DIAG7-C'; });",
      "  run('Content.InsertFile', () => { ad.Content.InsertFile(" + p + "); });",
      "  out.protEnd = prot();",
      "  out.lenEnd = len();",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 诊断：尝试解除面板「限制交互」后再写（__DIAG9__ 触发）。 */
  function buildDiag9Code() {
    return [
      "(async () => {",
      "  const out = {};",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  const len = () => { try { return Number(ad.Content.Text.length); } catch (e) { return 'ERR:' + (e && e.message); } };",
      "  const prot = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR'; } };",
      "  out.prot0 = prot();",
      "  out.len0 = len();",
      "  const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
      "  out.hasExt = !!ext;",
      "  out.extKeys = ext ? Object.keys(ext).slice(0, 80) : null;",
      "  try { out.viewId = new URLSearchParams(globalThis.location.search).get('view_id'); } catch (e) { out.viewIdErr = String(e && e.message); }",
      "  if (ext && typeof ext.setRestrictUserInteraction === 'function') {",
      "    try { ext.setRestrictUserInteraction({ viewId: out.viewId, restricted: false }); out.restrictOff = true; } catch (e) { out.restrictOffErr = String(e && e.message); }",
      "  }",
      "  await sleep(800);",
      "  out.prot1 = prot();",
      "  out.len1 = len();",
      "  try { ad.Content.InsertAfter('DIAG9-A\\r'); out.insertErr = null; } catch (e) { out.insertErr = String(e && e.message); }",
      "  await sleep(300);",
      "  out.len2 = len();",
      "  out.prot2 = prot();",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /**
   * 官方原生写文档通道（AiStreamWriter 协议，已在 __DIAG10__ 实测落盘）：
   *   WpsBlankDraft.notifyVisibleState(GENERATING, taskId=1)
   *   → onAIReply({ type:"html", delta:<html 片段> })  逐片
   *   → onAIReplyFinished({ taskId:1, aborted:false }, cb)   cb.ready / cb.hasContent
   * 该通道绕过「面板限制交互」下的 JSAPI 写入拦截（xml-lab commit / draftTool.deliver 均被拒）。
   */
  function buildNativeWriteCode(htmlChunks, marker = "", expectedText = "") {
    const chunks = Array.isArray(htmlChunks) ? htmlChunks : [String(htmlChunks ?? "")];
    return [
      "(async () => {",
      "  const out = {};",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  const len = () => { try { return Number(ad.Content.Text.length); } catch (e) { return 'ERR:' + (e && e.message); } };",
      "  const text = () => { try { return String(ad.Content.Text); } catch (e) { return ''; } };",
      "  const norm = (s) => String(s || '').replace(/\\r\\n?/g, '\\n').trim();",
      "  const count = (s, needle) => { if (!needle) return 0; let n = 0, p = 0; while ((p = s.indexOf(needle, p)) >= 0) { n++; p += needle.length; } return n; };",
      "  out.len0 = len();",
      "  const beforeText = text();",
      "  const beforeNorm = norm(beforeText);",
      "  const marker = " + JSON.stringify(String(marker || "")) + ";",
      "  const expected = norm(" + JSON.stringify(String(expectedText || "")) + ");",
      "  out.marker = marker;",
      "  out.markerBefore = count(beforeNorm, marker);",
      "  const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
      "  out.hasExt = !!ext;",
      "  if (!ext) return JSON.stringify({ ok: false, error: 'WpsExtension.WpsBlankDraft unavailable' });",
      "  try { out.viewId = new URLSearchParams(globalThis.location.search).get('view_id'); } catch (e) { out.viewIdErr = String(e && e.message); }",
      "  globalThis.__DSH_COWORK_ABORT__ = globalThis.__DSH_COWORK_ABORT__ || {};",
      "  globalThis.__DSH_COWORK_ABORT__[out.viewId] = false;",
      "  const selectionInfo = () => { try { const s = app.Selection; return { start: Number(s.Start), end: Number(s.End) }; } catch (e) { return { err: String(e && e.message) }; } };",
      "  const moveToEnd = () => {",
      "    const info = { before: selectionInfo() };",
      "    try {",
      "      const end = Number(ad.Content.End);",
      "      const pos = Math.max(0, end - 1);",
      "      const range = ad.Range(pos, pos);",
      "      range.Select();",
      "      if (app.Selection && typeof app.Selection.Collapse === 'function') app.Selection.Collapse(0);",
      "      info.method = 'Range(end-1).Select+CollapseEnd';",
      "    } catch (e) {",
      "      info.rangeErr = String(e && e.message);",
      "      try { app.Selection.EndKey(6); info.method = 'Selection.EndKey(wdStory)'; } catch (e2) { info.endKeyErr = String(e2 && e2.message); }",
      "    }",
      "    info.after = selectionInfo();",
      "    return info;",
      "  };",
      "  out.selection0 = selectionInfo();",
      "  out.moveBeforeNotify = moveToEnd();",
      "  // task_panel 已由 entry.js 的 enterTaskPanel() 进入；这里只做可见性取证，",
      "  // 并把 mountUi 默认的 hideUserMessages=true 改为 false，使本轮用户气泡也可见。",
      "  try {",
      "    const host = document.querySelector('.cowork-sdk-host');",
      "    const panel = document.querySelector('.cowork-stream-panel');",
      "    const vue = host && host.__vue_app__;",
      "    const props = vue && vue._instance && vue._instance.subTree && vue._instance.subTree.component && vue._instance.subTree.component.props;",
      "    out.stream = { host: !!host, panel: !!panel, display: panel ? getComputedStyle(panel).display : '', visibility: panel ? getComputedStyle(panel).visibility : '', text: panel ? String(panel.innerText || '').slice(0, 400) : '' };",
      "    if (props && Object.prototype.hasOwnProperty.call(props, 'hideUserMessages')) {",
      "      out.stream.hideUserMessagesBefore = props.hideUserMessages;",
      "      props.hideUserMessages = false;",
      "      out.stream.hideUserMessagesAfter = props.hideUserMessages;",
      "    }",
      "  } catch (e) { out.streamErr = String(e && e.message); }",
      "  const call = (name, arg, hasCb) => new Promise((resolve) => {",
      "    if (typeof ext[name] !== 'function') return resolve({ name, skipped: true });",
      "    let done = false;",
      "    const finish = (v) => { if (done) return; done = true; resolve({ name, cb: v }); };",
      "    try {",
      "      if (hasCb) {",
      "        const timer = setTimeout(() => finish({ timeout: true }), 15000);",
      "        ext[name](arg, (v) => { clearTimeout(timer); finish(v); });",
      "      } else { ext[name](arg); finish({ called: true }); }",
      "    } catch (e) { finish({ err: String(e && e.message) }); }",
      "  });",
      "  out.notify = await call('notifyVisibleState', { viewId: out.viewId, state: 'GENERATING', taskId: 1 }, false);",
      "  out.moveBeforeReply = moveToEnd();",
      "  const chunks = " + JSON.stringify(chunks) + ";",
      "  out.sent = 0;",
      "  let streamSeen = !!document.querySelector('.cowork-stream-panel');",
      "  const abortRequested = () => {",
      "    const flag = !!(globalThis.__DSH_COWORK_ABORT__ && globalThis.__DSH_COWORK_ABORT__[out.viewId]);",
      "    const panelNow = !!document.querySelector('.cowork-stream-panel');",
      "    if (panelNow) streamSeen = true;",
      "    return flag || (streamSeen && !panelNow);",
      "  };",
      "  for (const c of chunks) {",
      "    if (abortRequested()) { out.aborted = true; break; }",
      "    const r = await call('onAIReply', { viewId: out.viewId, taskId: 1, reply: { type: 'html', delta: c } }, false);",
      "    if (r && r.cb && r.cb.called) out.sent++;",
      "    await sleep(120);",
      "  }",
      "  out.len1 = len();",
      "  out.finished = await call('onAIReplyFinished', { viewId: out.viewId, taskId: 1, aborted: !!out.aborted }, true);",
      "  await sleep(600);",
      "  out.len2 = len();",
      "  const afterText = text();",
      "  const afterNorm = norm(afterText);",
      "  out.tail = afterText.slice(-240);",
      "  out.delta = afterNorm.slice(beforeNorm.length);",
      "  out.deltaMatchesReply = norm(out.delta) === expected;",
      "  out.orderOk = !beforeNorm || afterNorm.startsWith(beforeNorm);",
      "  out.markerAfter = count(afterNorm, marker);",
      "  out.newOnly = !marker || out.markerAfter === out.markerBefore + 1;",
      "  out.ok = typeof out.len2 === 'number' && typeof out.len0 === 'number' && out.len2 > out.len0;",
      "  out.partial = !!out.aborted && out.ok;",
      "  const prot = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR'; } };",
      "  out.protBefore = prot();",
      "  // 生成态解锁已证伪；正常收尾改由 run.end 后的 panel-finalize 工具执行。",
      "  out.protAfterWrite = prot();",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /**
   * run.end 后的自动收尾：
   *   1. 等待官方「完成/撤销」操作条出现并取证；
   *   2. 自动点击「完成」（走宿主完整 deduct/onDecision/hidePanel 链路）；
   *   3. 若宿主没有操作条，则在写入已结束后执行 accept + HIDE + hide；
   *   4. 重新 show 面板，保持 input 视图，方便连续多轮生成。
   * 不调用已证伪的生成态 setRestrictUserInteraction(false) / Unprotect。
   */
  function buildPanelFinalizeCode() {
    return [
      "(async () => {",
      "  const out = { finalize: 'DSH_PANEL_FINALIZE' };",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
      "  const webview = globalThis.Extention && globalThis.Extention.Webview;",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  const prot = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR'; } };",
      "  const findComplete = () => document.querySelector('[data-testid=\"decision-complete\"]');",
      "  out.protBefore = prot();",
      "  try { out.viewId = new URLSearchParams(globalThis.location.search).get('view_id'); } catch (e) { out.viewIdErr = String(e && e.message); }",
      "  let complete = null;",
      "  for (let i = 0; i < 25; i++) {",
      "    complete = findComplete();",
      "    if (complete || prot() === -1) break;",
      "    await sleep(120);",
      "  }",
      "  out.barVisible = !!complete;",
      "  out.barText = complete ? String(complete.innerText || complete.getAttribute('aria-label') || '').slice(0, 80) : '';",
      "  out.streamPanelVisible = !!document.querySelector('.cowork-stream-panel');",
      "  if (complete) {",
      "    await sleep(" + JSON.stringify(AUTO_COMPLETE_DELAY_MS) + ");",
      "    out.barVisibleAfterDelay = !!findComplete();",
      "    try { complete.click(); out.clicked = true; out.method = 'decision-complete.click'; } catch (e) { out.clickErr = String(e && e.message); }",
      "    for (let i = 0; i < 40 && prot() !== -1; i++) await sleep(120);",
      "  }",
      "  out.protAfterClick = prot();",
      "  if (out.protAfterClick !== -1) {",
      "    try {",
      "      if (ext && typeof ext.onDecision === 'function') ext.onDecision({ viewId: out.viewId, accept: true });",
      "      if (ext && typeof ext.notifyVisibleState === 'function') ext.notifyVisibleState({ viewId: out.viewId, state: 'HIDE' });",
      "      if (webview && typeof webview.hide === 'function') webview.hide();",
      "      out.fallbackHide = true;",
      "      out.method = out.method || 'accept+HIDE+hide';",
      "    } catch (e) { out.fallbackErr = String(e && e.message); }",
      "    await sleep(700);",
      "    if (prot() !== -1 && ext && typeof ext.setRestrictUserInteraction === 'function') {",
      "      try { ext.setRestrictUserInteraction({ viewId: out.viewId, restricted: false }); out.restrictAfterHide = true; } catch (e) { out.restrictErr = String(e && e.message); }",
      "    }",
      "    for (let i = 0; i < 30 && prot() !== -1; i++) await sleep(120);",
      "  }",
      "  out.protFinal = prot();",
      "  // App 通过 expose() 暴露 enterInput；先切回 input，再发最终 run.end，",
      "  // 这样 onStreamCollapsed 不会按 task_panel 分支自动关闭面板。",
      "  try {",
      "    const root = document.querySelector('#app');",
      "    const appElement = document.querySelector('.app');",
      "    const rootInstance = root && root.__vue_app__ && root.__vue_app__._instance;",
      "    const rootParentInstance = root && root.__vueParentComponent;",
      "    const containerInstance = root && root.__vue_app__ && root.__vue_app__._container && root.__vue_app__._container.__vueParentComponent;",
      "    const elementInstance = appElement && appElement.__vueParentComponent;",
      "    const instance = rootInstance || rootParentInstance || containerInstance || elementInstance;",
      "    const allInstances = [];",
      "    const seenInstances = new Set();",
      "    const pushInstance = (value) => { if (value && typeof value === 'object' && !seenInstances.has(value)) { seenInstances.add(value); allInstances.push(value); } };",
      "    pushInstance(instance);",
      "    for (const el of Array.from(document.querySelectorAll('*'))) {",
      "      try { pushInstance(el.__vueParentComponent); } catch (e) {}",
      "      try { if (el.__vue_app__ && el.__vue_app__._instance) pushInstance(el.__vue_app__._instance); } catch (e) {}",
      "    }",
      "    const candidates = [];",
      "    for (const item of allInstances) {",
      "      candidates.push(item.exposed, item.proxy, item.setupState);",
      "    }",
      "    out.vue = {",
      "      root: !!root,",
      "      app: !!(root && root.__vue_app__),",
      "      instance: !!instance,",
      "      rootInstance: !!rootInstance,",
      "      rootParentInstance: !!rootParentInstance,",
      "      containerInstance: !!containerInstance,",
      "      elementInstance: !!elementInstance,",
      "      appKeys: root && root.__vue_app__ ? Object.getOwnPropertyNames(root.__vue_app__).slice(0, 80) : [],",
      "      rootVueKeys: root ? Object.getOwnPropertyNames(root).filter((k) => /vue/i.test(k)).slice(0, 20) : [],",
      "      exposedKeys: instance && instance.exposed ? Object.keys(instance.exposed).slice(0, 20) : [],",
      "      proxyKeys: instance && instance.proxy ? Object.keys(instance.proxy).filter((k) => /enter|input|view/i.test(k)).slice(0, 20) : [],",
      "      setupKeys: instance && instance.setupState ? Object.keys(instance.setupState).filter((k) => /enter|input|view/i.test(k)).slice(0, 20) : [],",
      "      componentInstances: allInstances.length,",
      "      enterInputOwners: candidates.filter((c) => c && typeof c.enterInput === 'function').length,",
      "      focusOwners: candidates.filter((c) => c && typeof c.focus === 'function').length",
      "    };",
      "    for (const candidate of candidates) {",
      "      if (candidate && typeof candidate.enterInput === 'function') {",
      "        candidate.enterInput();",
      "        out.enterInput = true;",
      "        break;",
      "      }",
      "    }",
      "  } catch (e) { out.enterInputErr = String(e && e.message); }",
      "  // 面板收起是宿主解锁触发器；写入已结束，此时重新显示不会打断落盘。",
      "  try {",
      "    if (webview && typeof webview.show === 'function') webview.show();",
      "    if (webview && typeof webview.takeFocus === 'function') webview.takeFocus();",
      "    try { globalThis.focus(); } catch (e) {}",
      "    const editors = Array.from(document.querySelectorAll('[contenteditable=\"true\"],textarea,input'));",
      "    const editor = editors.find((el) => el instanceof HTMLElement && el.offsetParent !== null && !el.disabled);",
      "    if (editor) {",
      "      editor.focus();",
      "      out.editorFocused = true;",
      "      out.editorTag = editor.tagName;",
      "      out.editorClass = String(editor.className || '').slice(0, 80);",
      "    }",
      "    out.panelShown = true;",
      "  } catch (e) { out.showErr = String(e && e.message); }",
      "  await sleep(300);",
      "  out.protAfterShow = prot();",
      "  out.ok = out.protFinal === -1;",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 诊断：定位 UI 绑定的 Session 实例（深度对象图扫描，只读）（__DIAG11__ 触发）。 */
  function buildDiag11Code() {
    return [
      "(async () => {",
      "  const out = { apps: [], sessions: [], dom: {} };",
      "  const roots = Array.from(document.querySelectorAll('*')).filter((el) => el.__vue_app__);",
      "  out.appCount = roots.length;",
      "  const found = new Set();",
      "  const sessions = [];",
      "  const seenObj = new Set();",
      "  const queue = [];",
      "  const push = (o) => {",
      "    if (!o || typeof o !== 'object') return;",
      "    if (seenObj.has(o)) return;",
      "    if (o.nodeType) return;",
      "    seenObj.add(o);",
      "    queue.push(o);",
      "  };",
      "  const KEYS = ['component','subTree','children','dynamicChildren','props','setupState','ctx','provides','parent','appContext','vnode','el','_instance','app','root','suspense'];",
      "  let budget = 60000;",
      "  for (const el of roots) {",
      "    const app = el.__vue_app__;",
      "    out.apps.push({ tag: el.tagName, id: el.id || '', cls: String(el.className || '').slice(0, 80) });",
      "    try { push(app); if (app && app._instance) push(app._instance); } catch (e) { out.walkErr = String(e && e.message); }",
      "  }",
      "  while (queue.length && budget-- > 0) {",
      "    const o = queue.shift();",
      "    try {",
      "      if (typeof o.send === 'function' && Array.isArray(o._events) && !found.has(o)) {",
      "        found.add(o);",
      "        sessions.push(o);",
      "      }",
      "    } catch (e) {}",
      "    for (const k of KEYS) {",
      "      let v;",
      "      try { v = o[k]; } catch (e) { continue; }",
      "      if (!v) continue;",
      "      if (Array.isArray(v)) { for (const c of v) push(c); }",
      "      else if (typeof v === 'object') push(v);",
      "    }",
      "    let keys;",
      "    try { keys = Object.keys(o); } catch (e) { continue; }",
      "    if (keys.length > 60) keys = keys.slice(0, 60);",
      "    for (const k of keys) {",
      "      if (KEYS.indexOf(k) >= 0) continue;",
      "      let v;",
      "      try { v = o[k]; } catch (e) { continue; }",
      "      if (v && typeof v === 'object' && !Array.isArray(v) && !v.nodeType) push(v);",
      "    }",
      "  }",
      "  out.scanned = seenObj.size;",
      "  out.sessionCount = sessions.length;",
      "  out.sessions = sessions.map((s) => {",
      "    const info = {};",
      "    try { info.sessionId = s.sessionId; } catch (e) {}",
      "    try { info.status = s.status; } catch (e) {}",
      "    try { info.cancelled = s._cancelled; } catch (e) {}",
      "    try { info.sending = s._sending; } catch (e) {}",
      "    try { info.eventsLen = Array.isArray(s._events) ? s._events.length : null; } catch (e) {}",
      "    try { info.eventTypes = (s._events || []).map((e) => e.type + ':' + e.role + ':' + (e.state || '')); } catch (e) {}",
      "    try {",
      "      info.messages = (s.messages || []).slice(-8).map((m) => ({",
      "        id: m.id, role: m.role, name: m.name, state: m.state,",
      "        text: typeof m.content === 'string' ? m.content.slice(0, 80)",
      "          : (m.content && m.content.text ? String(m.content.text).slice(0, 80) : null)",
      "      }));",
      "    } catch (e) { info.messagesErr = String(e && e.message); }",
      "    try {",
      "      const ws = s._wsSession;",
      "      info.hasWsSession = !!ws;",
      "      const sock = ws && ws.wsStream && ws.wsStream.ws;",
      "      info.wsUrl = sock ? String(sock.url) : null;",
      "      info.wsState = sock ? sock.readyState : null;",
      "      info.wsStatus = ws ? ws.status : null;",
      "    } catch (e) { info.wsErr = String(e && e.message); }",
      "    try {",
      "      info.listeners = {};",
      "      const m = s.listeners;",
      "      if (m && typeof m.forEach === 'function') m.forEach((set, name) => { info.listeners[name] = set ? set.size : 0; });",
      "    } catch (e) { info.listenersErr = String(e && e.message); }",
      "    return info;",
      "  });",
      "  const cc = document.querySelector('#chat-container');",
      "  out.dom.hasChatContainer = !!cc;",
      "  if (cc) {",
      "    try { out.dom.text = (cc.innerText || '').slice(0, 800); } catch (e) {}",
      "  }",
      "  const streamEl = document.querySelector('[class*=\"cowork-stream\"]');",
      "  out.dom.hasStream = !!streamEl;",
      "  if (streamEl) {",
      "    try { out.dom.streamText = (streamEl.innerText || '').slice(0, 800); } catch (e) {}",
      "  }",
      "  out.dom.msgNodes = document.querySelectorAll('[class*=\"cowork-msg\"]').length;",
      "  out.dom.hasMarker = (document.body.innerText || '').indexOf('DIAG11-MARKER') >= 0;",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 诊断：原生写文档通道（__DIAG10__ 触发）。 */
  function buildDiag10Code() {
    return buildNativeWriteCode("<p>DIAG10-NATIVE-WRITE</p>");
  }

  /** DIAG12：两片均已调用 onAIReply，随后强制 aborted:true，观察宿主保留还是回滚。 */
  function buildDiag12Code() {
    const source = buildNativeWriteCode(
      ["<p>DIAG12-CHUNK-A</p>", "<p>DIAG12-CHUNK-B</p>"],
      "DIAG12-CHUNK-A",
      ""
    );
    const needle = "  out.finished = await call('onAIReplyFinished', { viewId: out.viewId, taskId: 1, aborted: !!out.aborted }, true);";
    if (!source.includes(needle)) throw new Error("DIAG12 finish call signature changed");
    return source.replace(needle, "  out.aborted = true; // DIAG12 only; production writer unchanged.\n" + needle);
  }

  /**
   * DIAG13（stage33，只读）：官方「停止确认」路径上宿主到底做了什么。
   * 不拦截、不 finish、不改写任何宿主调用；只做三件事：
   *   1. 用 stream-open 打开 writer（notifyVisibleState GENERATING + moveToEnd），推两片 DIAG13-A/B；
   *   2. 安装被动观察器：capture 阶段记录 click（含目标文本/aria/class）、每 50ms 采样
      *      docLen / ProtectionType / 停止按钮是否存在 / stream-panel 是否可见 / 确认框出现迹象
   *      （document 失去焦点 + activeElement 变化），持续 20s；
   *   3. 采样结束把轨迹 POST 到网关 /api/diag13（CORS 已放行），网关落盘到隔离日志。
   * 判据（与 DIAG12 对照）：
   *   - stop 点击后 docLen 在 ≤2s 内归零           => 宿主直接丢弃草稿，未走 aborted:true finish（不可拦截）
   *   - stop 点击后 docLen 保持 / 下降后稳定        => 宿主保留了已写片（可拦截或已被保留）
   *   - 若期间 writer 收到任何 onAIReplyFinished 回调 => 宿主主动收尾（可拦截点存在）
   * 任何异常只记录，不影响文档与面板。
   */
  function buildDiag13Code() {
    return [
      "(async () => {",
      "  const out = { diag: 'DIAG13', phase: 'install' };",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  const len = () => { try { return Number(ad.Content.Text.length); } catch (e) { return -1; } };",
      "  const prot = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR'; } };",
      "  const viewId = (() => { try { return new URLSearchParams(globalThis.location.search).get('view_id'); } catch (e) { return null; } })();",
      "  if (!ad || !ext) return JSON.stringify({ ok: false, error: 'WpsExtension.WpsBlankDraft or ActiveDocument unavailable' });",
      "  try { out.viewId = viewId; } catch (e) {}",
      "  const T0 = Date.now();",
      "  const rel = () => Math.round((Date.now() - T0) / 10) / 100;",
      "  const traj = []; const clicks = [];",
      "  const hasStop = () => !!document.querySelector('.cowork-stop-btn, [aria-label=\"\\u505c\\u6b62\"], button[title=\"\\u505c\\u6b62\"]');",
      "  const hasStream = () => !!document.querySelector('.cowork-stream-panel');",
      "  const snap = (tag) => { traj.push({ t: rel(), tag, len: len(), prot: prot(), stop: hasStop(), stream: hasStream(), ae: (document.activeElement && (document.activeElement.tagName + '.' + String(document.activeElement.className || '').slice(0, 40))) || null, focus: document.hasFocus() }); };",
      "  snap('before-open');",
      "  const taskId = 1;",
      "  const call = (name, arg, hasCb) => new Promise((resolve) => {",
      "    if (typeof ext[name] !== 'function') return resolve({ name, skipped: true });",
      "    let done = false; const finish = (v) => { if (done) return; done = true; resolve({ name, cb: v }); };",
      "    try { if (hasCb) { const timer = setTimeout(() => finish({ timeout: true }), 15000); ext[name](arg, (v) => { clearTimeout(timer); finish(v); }); } else { ext[name](arg); finish({ called: true }); } } catch (e) { finish({ err: String(e && e.message) }); }",
      "  });",
      "  try { app.Selection && app.ActiveDocument && (() => { const end = Number(ad.Content.End); const pos = Math.max(0, end - 1); ad.Range(pos, pos).Select(); })(); } catch (e) {}",
      "  out.notify = await call('notifyVisibleState', { viewId, state: 'GENERATING', taskId }, false);",
      "  out.len0 = len();",
      "  // 两片独立 onAIReply（同一 taskId），不 finish —— 模拟「生成中被停止」的真实形态",
      "  for (const c of ['<p>DIAG13-CHUNK-A</p>', '<p>DIAG13-CHUNK-B</p>']) {",
      "    await call('onAIReply', { viewId, taskId, reply: { type: 'html', delta: c } }, false);",
      "    await sleep(80);",
      "  }",
      "  out.lenAfterPush = len();",
      "  snap('after-push');",
      "  // 被动观察器：只记录，不拦截（capture 阶段，不 preventDefault / stopPropagation）",
      "  const onClick = (e) => { let el = e.target; const meta = []; for (let i = 0; i < 4 && el && el !== document; i++) { meta.push([el.tagName, String(el.innerText || '').slice(0, 30), el.getAttribute && el.getAttribute('aria-label'), String(el.className || '').slice(0, 50)].filter(Boolean).join('|')); el = el.parentElement; } clicks.push({ t: rel(), meta }); };",
      "  document.addEventListener('click', onClick, true);",
      "  const sampler = setInterval(() => { try { snap('tick'); } catch (e) {} }, 50);",
      "  // 等待 45s 或直到 docLen 归零后再等 3s（覆盖「停止确认」人工点击窗口；stage33 实测工具链往返 >20s）",
      "  const deadline = Date.now() + 45000; let zeroAt = 0;",
      "  while (Date.now() < deadline) { await sleep(100); if (len() === 0 && !zeroAt) zeroAt = Date.now(); if (zeroAt && Date.now() - zeroAt > 3000) break; }",
      "  clearInterval(sampler);",
      "  document.removeEventListener('click', onClick, true);",
      "  snap('end');",
      "  out.lenEnd = len();",
      "  out.clicks = clicks;",
      "  out.zeroAt = zeroAt ? Math.round((zeroAt - T0) / 10) / 100 : null;",
      "  // 压缩轨迹：只保留状态变化点 + 每 1s 一个采样",
      "  const compact = []; let last = null; let lastSec = -1;",
      "  for (const s of traj) { const key = s.len + '|' + s.prot + '|' + s.stop + '|' + s.stream + '|' + s.ae; const sec = Math.floor(s.t); if (key !== last || sec !== lastSec) { compact.push(s); last = key; lastSec = sec; } }",
      "  out.traj = compact;",
      "  out.finishedCbSeen = !!(globalThis.__DSH_STREAM_WRITER__ && Object.keys(globalThis.__DSH_STREAM_WRITER__).length);",
      "  out.ok = true; out.phase = 'observed';",
      "  globalThis.__DIAG13_LAST__ = out;",
      "  try { await fetch('http://127.0.0.1:8788/api/diag13', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(out) }); out.posted = true; } catch (e) { out.postErr = String(e && e.message); }",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 把模型回复（markdown/plain）转成 WPS 原生 HTML 片段。 */
  function textToHtml(text) {
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let inList = false;
    const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, "");
      if (!line.trim()) { closeList(); continue; }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) { closeList(); const lv = Math.min(h[1].length, 3); out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); continue; }
      const li = /^\s*[-*+]\s+(.*)$/.exec(line);
      if (li) { if (!inList) { out.push("<ul>"); inList = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
    closeList();
    return out.join("");
  }

  /**
   * stage32 真流式：把「正在生成中的 markdown 文本」转换成「可以安全追加的 HTML 片段」。
   * 与 textToHtml 的区别：
   *   1. 只处理已经完整的行（最后一个 \n 之后的部分留到下一片），避免半行被包进 <p>；
   *   2. 输出的每一片都是闭合的块级 HTML（<p>…</p> / <h*>…</h*> / <ul><li>…</li></ul>），
      * 绝不在标签中间切开 *，因为宿主 AiStreamWriter 会把每个 delta 当作独立 HTML 片段解析；
   *   3. <ul> 不跨片保持打开 —— 每片自带 <ul>…</ul>，宿主按顺序追加，视觉上等价。
   * 返回 { html, consumed }：consumed 是已经被转换的源文本长度。
   */
  function streamHtmlChunk(text) {
   const norm = String(text ?? "").replace(/\r\n?/g, "\n");
   const cut = norm.lastIndexOf("\n");
   if (cut < 0) return { html: "", consumed: 0 };
   const complete = norm.slice(0, cut + 1);
   return { html: textToHtml(complete), consumed: complete.length };
  }

  /** 按段落切片，模拟官方逐片 onAIReply。 */
  function htmlChunks(html, size = 400) {
    const s = String(html ?? "");
    const out = [];
    for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
    return out.length ? out : ["<p></p>"];
  }

  /** 走原生通道把正文写入当前绑定文档。 */
  async function writeViaNative(text, groupId) {
    const html = textToHtml(text);
    const marker = String(text ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/^\s*(?:#{1,6}|[-*+])\s+/, "").replace(/\*\*([^*]+)\*\*/g, "$1").trim())
      .find(Boolean);
    const call = startToolCall("wps_edit_by_code", {
      code: buildNativeWriteCode(
        htmlChunks(html),
        marker ? marker.slice(0, 24) : "",
        String(text ?? "")
      )
    }, groupId);
    const raw = await call.promise;
    const parsed = parseToolResult(raw?.payload ?? raw);
    endToolCall(call.id, "wps_edit_by_code", groupId);
    await logWs({ dir: "tool-done", sessionId, groupId, tool: "native-onAIReply", ok: parsed?.ok === true, parsed });
    return parsed;
  }

  /**
   * stage32 真流式写入（DSH_COWORK_WRITE_TOOL=native-stream）。
   *
   * 三个工具调用共享一个 renderer 侧 writer 对象（window.__DSH_STREAM_WRITER__[groupId]）：
   *   open   —— notifyVisibleState(GENERATING, taskId) **只发一次**，moveToEnd，准备 selection；
   *   push   —— 对每个 HTML 片段调用一次 onAIReply({taskId, reply:{type:'html', delta}})，
   *              taskId 全程相同；按「旧 → 新」追加（moveToEnd 在 open 时执行一次，push 不再移动 selection）；
   *   finish —— onAIReplyFinished({taskId, aborted}) 只调一次，并返回 DIAG12 同款取证字段
   *              （len0/len1/len2/orderOk/newOnly/protFinal/delta/deltaMatchesReply）。
   * 任何一步失败都 fallthrough 到异常，由调用方记录日志；生产默认仍是 native（一次性写入）。
   */
  function buildStreamWriterOpenCode(groupId, viewMarker, expectedText) {
    return [
      "(async () => {",
      "  const out = { phase: 'open' };",
      "  const app = globalThis.Application;",
      "  const ad = app && app.ActiveDocument;",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  const len = () => { try { return Number(ad.Content.Text.length); } catch (e) { return 'ERR:' + String(e && e.message); } };",
      "  const text = () => { try { return String(ad.Content.Text); } catch (e) { return ''; } };",
      "  const norm = (s) => String(s || '').replace(/\\r\\n?/g, '\\n').trim();",
      "  const count = (s, needle) => { if (!needle) return 0; let n = 0, p = 0; while ((p = s.indexOf(needle, p)) >= 0) { n++; p += needle.length; } return n; };",
      "  const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
      "  out.hasExt = !!ext;",
      "  if (!ext || !ad) return JSON.stringify({ ok: false, error: 'WpsExtension.WpsBlankDraft or ActiveDocument unavailable' });",
      "  try { out.viewId = new URLSearchParams(globalThis.location.search).get('view_id'); } catch (e) { out.viewIdErr = String(e && e.message); }",
      "  globalThis.__DSH_COWORK_ABORT__ = globalThis.__DSH_COWORK_ABORT__ || {};",
      "  globalThis.__DSH_COWORK_ABORT__[out.viewId] = false;",
      "  const marker = " + JSON.stringify(String(viewMarker || "")) + ";",
      "  const expected = norm(" + JSON.stringify(String(expectedText || "")) + ");",
      "  const beforeText = text();",
      "  const beforeNorm = norm(beforeText);",
      "  out.len0 = len();",
      "  out.markerBefore = count(beforeNorm, marker);",
      "  const selectionInfo = () => { try { const s = app.Selection; return { start: Number(s.Start), end: Number(s.End) }; } catch (e) { return { err: String(e && e.message) }; } };",
      "  const moveToEnd = () => {",
      "    const info = { before: selectionInfo() };",
      "    try {",
      "      const end = Number(ad.Content.End);",
      "      const pos = Math.max(0, end - 1);",
      "      const range = ad.Range(pos, pos);",
      "      range.Select();",
      "      if (app.Selection && typeof app.Selection.Collapse === 'function') app.Selection.Collapse(0);",
      "      info.method = 'Range(end-1).Select+CollapseEnd';",
      "    } catch (e) {",
      "      info.rangeErr = String(e && e.message);",
      "    }",
      "    info.after = selectionInfo();",
      "    return info;",
      "  };",
      "  out.moveBeforeNotify = moveToEnd();",
      "  const call = (name, arg, hasCb) => new Promise((resolve) => {",
      "    if (typeof ext[name] !== 'function') return resolve({ name, skipped: true });",
      "    let done = false;",
      "    const finish = (v) => { if (done) return; done = true; resolve({ name, cb: v }); };",
      "    try {",
      "      if (hasCb) {",
      "        const timer = setTimeout(() => finish({ timeout: true }), 15000);",
      "        ext[name](arg, (v) => { clearTimeout(timer); finish(v); });",
      "      } else { ext[name](arg); finish({ called: true }); }",
      "    } catch (e) { finish({ err: String(e && e.message) }); }",
      "  });",
      "  const taskId = 1;",
      "  out.notify = await call('notifyVisibleState', { viewId: out.viewId, state: 'GENERATING', taskId }, false);",
      "  out.moveBeforeReply = moveToEnd();",
      "  const state = { taskId, viewId: out.viewId, ext, call, len, text, norm, count, marker, expected, beforeNorm, markerBefore: out.markerBefore, len0: out.len0, sent: 0, aborted: false, finished: false, sleep, app, ad };",
      "  globalThis.__DSH_STREAM_WRITER__ = globalThis.__DSH_STREAM_WRITER__ || {};",
      "  globalThis.__DSH_STREAM_WRITER__[" + JSON.stringify(String(groupId)) + "] = state;",
      "  // 停止保留（stage32）：官方 stop 会先关 WS 再让宿主 abort，未 finish 的 writer 会被宿主整体丢弃（实测字数归零）。",
      "  // DIAG12 已证明 onAIReplyFinished({aborted:true}) 会保留已写片。因此在捕获阶段拦截「停止」按钮点击：",
      "  // 先同步 finish(aborted:true)，再放行前端自己的 stop 流程。匹配规则：目标元素及其 4 层祖先的",
      "  // 文本 / aria-label / title / class 命中 stop|停止|■|interrupt。",
      "  try {",
      "    const key = '__DSH_STOP_INTERCEPTOR__' + String(out.viewId || 'default');",
      "    if (!globalThis[key]) {",
      "      const re = /stop|\\u505c\\u6b62|\\u25a0|interrupt/i;",
      "      const handler = (e) => {",
      "        try {",
      "          const map = globalThis.__DSH_STREAM_WRITER__ || {};",
      "          const active = Object.keys(map).map((k) => map[k]).find((st) => st && !st.finished);",
      "          if (!active) return;",
      "          let el = e.target; let hit = false;",
      "          for (let i = 0; i < 5 && el && el !== document; i++) {",
      "            const meta = [el.innerText, el.getAttribute && el.getAttribute('aria-label'), el.title, el.className, el.getAttribute && el.getAttribute('data-testid')].filter(Boolean).join(' ');",
      "            if (re.test(String(meta))) { hit = true; break; }",
      "            el = el.parentElement;",
      "          }",
      "          if (!hit) return;",
      "          active.aborted = true; active.finished = true;",
      "          globalThis.__DSH_COWORK_ABORT__ = globalThis.__DSH_COWORK_ABORT__ || {};",
      "          globalThis.__DSH_COWORK_ABORT__[active.viewId] = true;",
      "          const p = active.call('onAIReplyFinished', { viewId: active.viewId, taskId: active.taskId, aborted: true }, true);",
      "          p.then((r) => { active.stopIntercept = r; active.result = { intercepted: true, aborted: true, stopIntercept: r, len1: active.len() }; globalThis.__DSH_STOP_INTERCEPTED__ = { at: Date.now(), result: r }; });",
      "          globalThis.__DSH_STOP_INTERCEPTED__ = { at: Date.now(), pending: true };",
      "        } catch (err) { globalThis.__DSH_STOP_INTERCEPTED__ = { err: String(err && err.message || err) }; }",
      "      };",
      "      document.addEventListener('click', handler, true);",
      "      globalThis[key] = handler;",
      "      out.stopInterceptor = 'installed';",
      "    } else { out.stopInterceptor = 'reused'; }",
      "  } catch (e) { out.stopInterceptorErr = String(e && e.message); }",
      "  try {",
      "    out.buttons = Array.from(document.querySelectorAll('button,[role=\"button\"],[class*=\"stop\"],[class*=\"Stop\"]')).map((b) => ({ tag: b.tagName, cls: String(b.className || '').slice(0, 80), text: String(b.innerText || '').slice(0, 30), aria: b.getAttribute('aria-label'), title: b.title, testid: b.getAttribute('data-testid') })).slice(0, 20);",
      "  } catch (e) { out.buttonsErr = String(e && e.message); }",
      "  out.ok = true;",
      "  out.phase = 'opened';",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  function buildStreamWriterPushCode(groupId, chunks) {
    const list = Array.isArray(chunks) ? chunks : [String(chunks ?? "")];
    return [
      "(async () => {",
      "  const out = { phase: 'push', n: " + JSON.stringify(list) + ".length };",
      "  const state = globalThis.__DSH_STREAM_WRITER__ && globalThis.__DSH_STREAM_WRITER__[" + JSON.stringify(String(groupId)) + "];",
      "  if (!state || state.finished) return JSON.stringify({ ok: false, error: 'stream writer not open' });",
      "  const abortRequested = () => !!(globalThis.__DSH_COWORK_ABORT__ && globalThis.__DSH_COWORK_ABORT__[state.viewId]);",
      "  for (const c of " + JSON.stringify(list) + ") {",
      "    if (abortRequested()) { state.aborted = true; out.aborted = true; break; }",
      "    const r = await state.call('onAIReply', { viewId: state.viewId, taskId: state.taskId, reply: { type: 'html', delta: c } }, false);",
      "    if (r && r.cb && r.cb.called) state.sent++;",
      "    await state.sleep(60);",
      "  }",
      "  try { if (state.sent <= 1) out.buttons = Array.from(document.querySelectorAll('button,[role=\"button\"],[class*=\"stop\"],[class*=\"Stop\"]')).map((b) => ({ tag: b.tagName, cls: String(b.className || '').slice(0, 80), text: String(b.innerText || '').slice(0, 30), aria: b.getAttribute('aria-label'), title: b.title, testid: b.getAttribute('data-testid') })).slice(0, 24); } catch (e) { out.buttonsErr = String(e && e.message); }",
      "  out.sent = state.sent;",
      "  out.len = state.len();",
      "  out.ok = true;",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  function buildStreamWriterFinishCode(groupId, finalText) {
    return [
      "(async () => {",
      "  const out = { phase: 'finish' };",
      "  const state = globalThis.__DSH_STREAM_WRITER__ && globalThis.__DSH_STREAM_WRITER__[" + JSON.stringify(String(groupId)) + "];",
      "  if (!state) return JSON.stringify({ ok: false, error: 'stream writer not open' });",
      "  if (state.finished) return JSON.stringify({ ok: true, already: true, result: state.result });",
      "  state.finished = true;",
      "  const md = (s) => state.norm(s).replace(/^\\s*(?:#{1,6}|[-*+])\\s+/gm, '').replace(/\\*\\*/g, '');",
      "  const expectedFinal = md(" + JSON.stringify(String(finalText || "")) + ");",
      "  state.expected = expectedFinal;",
      "  if (!!(globalThis.__DSH_COWORK_ABORT__ && globalThis.__DSH_COWORK_ABORT__[state.viewId])) state.aborted = true;",
      "  const { ext, call, len, text, norm, count, marker, expected, beforeNorm, markerBefore, sleep, ad } = state;",
      "  out.sent = state.sent;",
      "  out.aborted = !!state.aborted;",
      "  out.len1 = len();",
      "  out.finishedCb = await call('onAIReplyFinished', { viewId: state.viewId, taskId: state.taskId, aborted: out.aborted }, true);",
      "  await sleep(600);",
      "  out.len2 = len();",
      "  const afterText = text();",
      "  const afterNorm = norm(afterText);",
      "  out.tail = afterText.slice(-240);",
      "  out.delta = afterNorm.slice(beforeNorm.length);",
      "  // 宿主在标题/列表块之间会插入额外的 \\r，比较时忽略所有空白",
      "  const squash = (s) => md(s).replace(/\\s+/g, '');",
      "  out.deltaMatchesReply = !expectedFinal || squash(out.delta) === squash(expectedFinal);",
      "  out.orderOk = !beforeNorm || afterNorm.startsWith(beforeNorm);",
      "  out.markerAfter = count(afterNorm, marker);",
      "  out.newOnly = !marker || out.markerAfter === markerBefore + 1;",
      "  out.ok = typeof out.len2 === 'number' && typeof state.len0 === 'number' && out.len2 > state.len0;",
      "  const prot = () => { try { return Number(ad.ProtectionType); } catch (e) { return 'ERR'; } };",
      "  out.protBefore = prot();",
      "  out.protAfterWrite = prot();",
      "  out.partial = out.aborted && out.ok;",
      "  state.result = out;",
      "  try { delete globalThis.__DSH_STREAM_WRITER__[" + JSON.stringify(String(groupId)) + "]; } catch (e) {}",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  /** 发起一次客户端工具调用并等待结果（流式 writer 三段式共用）。 */
  async function runWriterTool(groupId, toolLabel, code) {
    const call = startToolCall("wps_edit_by_code", { code }, groupId);
    const raw = await call.promise;
    const parsed = parseToolResult(raw?.payload ?? raw);
    endToolCall(call.id, "wps_edit_by_code", groupId);
    await logWs({ dir: "tool-done", sessionId, groupId, tool: toolLabel, ok: parsed?.ok === true, parsed });
    return parsed;
  }

  /**
   * 真流式主流程：open → 边收模型 SSE 边 push（按完整行切 HTML 片）→ finish。
   * 返回 { reply, write }；任何写入层失败都不抛出，而是记录并返回 parsed，由调用方决定降级。
   */
  async function writeViaNativeStream(prompt, groupId, run, msgId) {
    const model = typeof deps.getModel === "function" ? deps.getModel() : deps.withResolvedApiKey(deps.config.model || {});
    const signal = run.abortSignal;
    if (typeof run.abortUpstream !== "function") {
      try {
        const ac = new AbortController();
        run.abortSignal = ac.signal;
        run.abortUpstream = () => { try { ac.abort(); } catch { /* ignore */ } };
      } catch { run.abortSignal = undefined; }
    }
    const opened = await runWriterTool(groupId, "stream-open", buildStreamWriterOpenCode(groupId, "", ""));
    if (opened?.ok !== true) {
      return { reply: "", write: opened, opened: false };
    }
    /* 停止（DELETE 或新 user.input）时：置 renderer 侧 abort 标志，让 push 循环停下、finish 带 aborted:true */
    if (typeof run.abortUpstream === "function" || run.abortSignal) {
      run.abortUpstream = ((inner) => () => {
        try { inner && inner(); } catch { /* ignore */ }
        try { send(ev("client.operation.start", {
          id: `dsh-abort-flag-${randomUUID().slice(0, 8)}`,
          group_id: groupId,
          type: "wps_edit_by_code",
          payload: { code: [
            "(async () => {",
            "  const viewId = new URLSearchParams(globalThis.location.search).get('view_id');",
            "  globalThis.__DSH_COWORK_ABORT__ = globalThis.__DSH_COWORK_ABORT__ || {};",
            "  globalThis.__DSH_COWORK_ABORT__[viewId] = true;",
            "  const st = globalThis.__DSH_STREAM_WRITER__ && globalThis.__DSH_STREAM_WRITER__[" + JSON.stringify(String(groupId)) + "];",
            "  if (st) st.aborted = true;",
            "  return JSON.stringify({ ok: true });",
            "})()"
          ].join("\n") }
        }, tracelink)); } catch { /* ignore */ }
      })(run.abortUpstream);
    }

    let full = "";
    let pending = "";
    let pushedChars = 0;
    const pushQueue = [];
    let pushing = false;
    const flush = async () => {
      if (pushing) return;
      pushing = true;
      try {
        while (pushQueue.length) {
          const batch = pushQueue.shift();
          const parsed = await runWriterTool(groupId, "stream-push", buildStreamWriterPushCode(groupId, batch));
          if (parsed?.ok !== true) {
            await logWs({ dir: "stream-push-failed", sessionId, groupId, parsed });
            return parsed;
          }
        }
      } finally { pushing = false; }
      return null;
    };

    try {
      const plan = await deps.callModel({ ...deps.config, model }, [
        { role: "system", content: "你是 WPS AI 写作助手。请直接输出正文内容，不要输出 Markdown 代码块，不要解释。正文会由客户端工具流式写入当前 WPS 文档。" },
        { role: "user", content: prompt || "写一段简短的文字。" }
      ], {
        signal: run.abortSignal,
        onDelta: (delta) => {
          if (run.aborted) return;
          full += delta;
          pending += delta;
          const piece = streamHtmlChunk(pending);
          if (piece.html) {
            pending = pending.slice(piece.consumed);
            pushedChars += piece.consumed;
            pushQueue.push([piece.html]);
            flush();
          }
          if (session.active) session.active.partial = full;
        }
      });
      /* 模型可能在最后一段没有换行：把剩余 pending 也作为一片推入 */
      if (pending.trim()) {
        const tailHtml = textToHtml(pending);
        pending = "";
        if (tailHtml) pushQueue.push([tailHtml]);
      }
      /* 面板气泡也要显示完整回复 */
      for (let i = 0; i < full.length; i += 12) {
        if (run.aborted || closed) break;
        send(ev("component.content", { id: msgId, group_id: groupId, type: "c_text", delta: full.slice(i, i + 12) }, tracelink));
        await new Promise((r) => setTimeout(r, STREAM_CHUNK_DELAY_MS));
      }
      const flushResult = await flush();
      if (flushResult && flushResult.ok !== true) {
        return { reply: full || String(plan?.reply ?? ""), write: flushResult, opened: true };
      }
      const finished = await runWriterTool(groupId, "stream-finish", buildStreamWriterFinishCode(groupId, full || String(plan?.reply ?? "")));
      return { reply: full || String(plan?.reply ?? ""), write: finished, opened: true, pushedChars };
    } catch (error) {
      try { run.abortUpstream && run.abortUpstream(); } catch { /* ignore */ }
      await flush();
      const finished = await runWriterTool(groupId, "stream-finish", buildStreamWriterFinishCode(groupId, full));
      return { reply: full, write: finished, opened: true, error: String(error?.message || error) };
    }
  }

  /** run.end 后自动触发官方「完成」等价链路，并在解锁后重新显示 input 面板。 */
  async function finalizeViaPanel(groupId) {
    const call = startToolCall("wps_edit_by_code", { code: buildPanelFinalizeCode() }, groupId);
    const raw = await call.promise;
    const parsed = parseToolResult(raw?.payload ?? raw);
    endToolCall(call.id, "wps_edit_by_code", groupId);
    await logWs({ dir: "tool-done", sessionId, groupId, tool: "panel-finalize", ok: parsed?.ok === true, parsed });
    return parsed;
  }

  /** 首次 run.end 已让宿主回到 input；此时把焦点交给 Lexical 编辑器。 */
  function buildPanelFocusCode(nextPrompt = "") {
    return [
      "(async () => {",
      "  const out = { focus: 'DSH_PANEL_FOCUS' };",
      "  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));",
      "  await sleep(350);",
      "  try {",
      "    globalThis.focus();",
      "    const webview = globalThis.Extention && globalThis.Extention.Webview;",
      "    if (webview && typeof webview.show === 'function') webview.show();",
      "    if (webview && typeof webview.takeFocus === 'function') webview.takeFocus();",
      "    out.hostFocus = true;",
      "    const selectors = ['[data-lexical-editor=\"true\"]', '.editor[contenteditable]', '.ck-inputbox__fallback[contenteditable]', '[contenteditable=\"true\"]'];",
      "    let editor = null;",
      "    for (const selector of selectors) {",
      "      const found = Array.from(document.querySelectorAll(selector));",
      "      editor = found.find((el) => el instanceof HTMLElement && !el.disabled) || null;",
      "      if (editor) { out.selector = selector; break; }",
      "    }",
      "    if (editor) {",
      "      editor.focus();",
      "      if (editor.__lexicalEditor && typeof editor.__lexicalEditor.focus === 'function') editor.__lexicalEditor.focus();",
      "      out.editorFocused = document.activeElement === editor;",
      "      out.editorTag = editor.tagName;",
      "      out.editorClass = String(editor.className || '').slice(0, 80);",
      "      out.editorText = String(editor.textContent || '').slice(0, 120);",
      "      // 发送后清空旧草稿，避免下一轮 UI 自动化把旧 prompt 拼进新请求。",
      "      try {",
      "        const range = document.createRange();",
      "        range.selectNodeContents(editor);",
      "        const selection = globalThis.getSelection && globalThis.getSelection();",
      "        if (selection) { selection.removeAllRanges(); selection.addRange(range); }",
      "        const cleared = document.execCommand && document.execCommand('delete');",
      "        out.draftCleared = !!cleared;",
      "        const lexical = editor.__lexicalEditor;",
      "        if (lexical && typeof lexical.update === 'function' && typeof lexical.getEditorState === 'function') {",
      "          lexical.update(() => {",
      "            const state = lexical.getEditorState();",
      "            const root = state && state._nodeMap && state._nodeMap.get('root');",
      "            if (root && typeof root.clear === 'function') root.clear();",
      "          });",
      "          out.lexicalCleared = true;",
      "        }",
      "        out.editorTextAfter = String(editor.textContent || '').slice(0, 120);",
      "      } catch (e) { out.clearErr = String(e && e.message); }",
      "    }",
      "    const seen = new Set();",
      "    for (const el of Array.from(document.querySelectorAll('*'))) {",
      "      const instance = el.__vueParentComponent;",
      "      if (!instance || seen.has(instance)) continue;",
      "      seen.add(instance);",
      "      for (const candidate of [instance.exposed, instance.proxy, instance.setupState]) {",
      "        if (candidate && typeof candidate.focus === 'function') {",
      "          try { candidate.focus(); out.componentFocus = true; } catch (e) { out.componentFocusErr = String(e && e.message); }",
      "          break;",
      "        }",
      "      }",
      "      if (out.componentFocus) break;",
      "    }",
      "    out.ok = !!editor;",
      "    const nextPrompt = " + JSON.stringify(String(nextPrompt || "")) + ";",
      "    if (nextPrompt) {",
      "      out.autoPromptScheduled = true;",
      "      setTimeout(() => {",
      "        try {",
      "          const current = document.querySelector('[data-lexical-editor=\"true\"]');",
      "          if (!current) return;",
      "          const lexicalNow = current.__lexicalEditor;",
      "          if (lexicalNow && typeof lexicalNow.update === 'function') {",
      "            lexicalNow.update(() => {",
      "              const state = lexicalNow.getEditorState();",
      "              const root = state && state._nodeMap && state._nodeMap.get('root');",
      "              if (root && typeof root.clear === 'function') root.clear();",
      "            });",
      "          }",
      "          current.focus();",
      "          const range = document.createRange();",
      "          range.selectNodeContents(current);",
      "          const selection = globalThis.getSelection && globalThis.getSelection();",
      "          if (selection) { selection.removeAllRanges(); selection.addRange(range); }",
      "          let inserted = false;",
      "          try { inserted = !!document.execCommand('insertText', false, nextPrompt); } catch (e) {}",
      "          if (!inserted) {",
      "            current.textContent = nextPrompt;",
      "            current.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: nextPrompt }));",
      "          }",
      "          setTimeout(() => {",
      "            try {",
      "              const buttons = Array.from(document.querySelectorAll('button')).filter((button) => {",
      "                const text = String(button.className || '') + ' ' + String(button.getAttribute('aria-label') || '') + ' ' + String(button.title || '');",
      "                return button instanceof HTMLElement && button.offsetParent !== null && /send|发送/i.test(text) && !button.disabled;",
      "              });",
      "              const send = buttons[buttons.length - 1];",
      "              if (send) send.click();",
      "            } catch (e) { console.error('[dsh-auto-prompt] send failed', e); }",
      "          }, 450);",
      "        } catch (e) { console.error('[dsh-auto-prompt] inject failed', e); }",
      "      }, 1300);",
      "    }",
      "  } catch (e) { out.err = String(e && e.message); }",
      "  return JSON.stringify(out);",
      "})()"
    ].join("\n");
  }

  async function focusPanelInput(groupId, nextPrompt = "") {
    const call = startToolCall("wps_edit_by_code", { code: buildPanelFocusCode(nextPrompt) }, groupId);
    const raw = await call.promise;
    const parsed = parseToolResult(raw?.payload ?? raw);
    endToolCall(call.id, "wps_edit_by_code", groupId);
    await logWs({ dir: "tool-done", sessionId, groupId, tool: "panel-focus", ok: parsed?.ok === true, parsed });
    return parsed;
  }

  /** 生成开始后安装「停止即解锁」观察器：官方 stop 会先关 WS，DELETE 到达时已来不及发工具。
   *  观察器在面板内运行；看到流式区出现过、随后回到 Lexical 输入态时，调用宿主官方解锁接口。 */
  function buildStopUnlockWatcherCode() {
    return [
      "(async () => {",
      "  const out = { ok: false, installed: false };",
      "  try {",
      "    const viewId = new URLSearchParams(globalThis.location.search).get('view_id');",
      "    const ext = globalThis.WpsExtension && globalThis.WpsExtension.WpsBlankDraft;",
      "    if (!ext || typeof ext.setRestrictUserInteraction !== 'function') {",
      "      out.error = 'setRestrictUserInteraction unavailable';",
      "      return JSON.stringify(out);",
      "    }",
      "    const key = '__DSH_STOP_UNLOCK_WATCHER__' + String(viewId || 'default');",
      "    if (globalThis[key]) { out.ok = true; out.installed = true; out.reused = true; return JSON.stringify(out); }",
      "    let streamSeen = !!document.querySelector('.cowork-stream-panel');",
      "    const timer = setInterval(() => {",
      "      try {",
      "        const stream = document.querySelector('.cowork-stream-panel');",
      "        if (stream) { streamSeen = true; return; }",
      "        const input = document.querySelector('[data-lexical-editor=\"true\"], .ai-textarea-editor-input, [contenteditable=\"true\"]');",
      "        if (!streamSeen || !input) return;",
      "        clearInterval(timer);",
      "        globalThis[key] = 'running';",
      "        const webview = globalThis.Extention && globalThis.Extention.Webview;",
      "        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));",
      "        (async () => {",
      "          try {",
      "            if (typeof ext.onDecision === 'function') ext.onDecision({ viewId, accept: true });",
      "            if (typeof ext.notifyVisibleState === 'function') ext.notifyVisibleState({ viewId, state: 'HIDE' });",
      "            if (webview && typeof webview.hide === 'function') webview.hide();",
      "            await sleep(700);",
      "            ext.setRestrictUserInteraction({ viewId, restricted: false, toastText: '' });",
      "            if (webview && typeof webview.show === 'function') webview.show();",
      "            globalThis[key] = 'done';",
      "          } catch (e) { globalThis[key] = 'error:' + String(e && e.message || e); }",
      "        })();",
      "      } catch (e) {}",
      "    }, 200);",
      "    globalThis[key] = timer;",
      "    out.ok = true; out.installed = true; out.streamSeen = streamSeen;",
      "    return JSON.stringify(out);",
      "  } catch (e) {",
      "    out.error = String(e && e.message || e);",
      "    return JSON.stringify(out);",
      "  }",
      "})()"
    ].join("\n");
  }

  async function installStopUnlockWatcher(groupId) {
    const call = startToolCall("wps_edit_by_code", { code: buildStopUnlockWatcherCode() }, groupId);
    const raw = await call.promise;
    const parsed = parseToolResult(raw?.payload ?? raw);
    endToolCall(call.id, "wps_edit_by_code", groupId);
    await logWs({ dir: "tool-done", sessionId, groupId, tool: "stop-unlock-watcher", ok: parsed?.ok === true, parsed });
    return parsed;
  }

  /** 发起一次客户端工具调用，等待 client.operation.result（带超时）。 */
  function startToolCall(toolName, payload, groupId, timeoutMs = TOOL_TIMEOUT_MS) {
    const id = `dsh-tool-${randomUUID().slice(0, 8)}`;
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingToolResults.delete(id);
        resolve({ __timeout: true });
      }, timeoutMs);
      pendingToolResults.set(id, { resolve, timer });
    });
    send(ev("client.operation.start", {
      id, group_id: groupId, type: toolName, payload
    }, tracelink));
    return { id, promise };
  }

  /** draftTool.deliver 交付：把正文落成磁盘 docx，交由原生 InsertFile 写入绑定文档。 */
  async function deliverViaDraftTool(text, groupId) {
    const dir = join(WORK_ROOT, groupId);
    await mkdir(dir, { recursive: true });
    const rawPath = join(dir, "raw.docx");
    const outPath = join(dir, "out.docx");
    await writeDocx(rawPath, text);
    await writeDocx(outPath, text);
    const call = startToolCall("draftTool", {
      action: "deliver",
      raw_path: rawPath,
      out_path: outPath,
      skip_field_update: true
    }, groupId);
    const raw = await call.promise;
    const parsed = parseToolResult(raw?.payload ?? raw);
    endToolCall(call.id, "draftTool", groupId);
    await logWs({
      dir: "tool-done", sessionId, groupId, tool: "draftTool", action: "deliver",
      rawPath, outPath, ok: parsed?.ok === true, parsed
    });
    return parsed;
  }

  function endToolCall(id, toolName, groupId) {
    send(ev("client.operation.end", {
      id, group_id: groupId, type: toolName, payload: {}
    }, tracelink));
  }

  /** 解析客户端回传的 payload，优先取 result.message 里的 JSON。 */
  function parseToolResult(payload) {
    try {
      const outer = typeof payload === "string" ? JSON.parse(payload) : payload;
      const msg = outer?.message ?? outer?.result ?? outer;
      if (typeof msg === "string") {
        try { return JSON.parse(msg); } catch { return { ok: outer?.result !== false, raw: msg }; }
      }
      return msg ?? {};
    } catch {
      return { ok: false, raw: String(payload ?? "") };
    }
  }

  /* ---- 一次完整生成：component.start -> N x component.content -> component.end -> run.end ---- */
  async function runGenerate(msg, run) {
    const prompt = extractPrompt(msg);
    const groupId = `g-${randomUUID().slice(0, 8)}`;
    const msgId = `m-${randomUUID().slice(0, 8)}`;
    session.lastGroupId = groupId;
    session.turns.push({ at: Date.now(), prompt, groupId });
    if (session.turns.length > 50) session.turns.shift();
    /* stage29：历史入库——先写 user 消息，assistant 占位；完成 / 停止 / 失败时回填。 */
    let histTurn = null;
    try {
      ensureHistoryRecord(sessionId);
      histTurn = await appendHistoryTurn(sessionId, { prompt, groupId });
    } catch (e) {
      await logWs({ dir: "history-error", sessionId, groupId, err: String(e && e.message) });
    }
    const finishHistory = (reply, aborted, error) => {
      if (!histTurn) return;
      const id = histTurn.history_id;
      completeHistoryTurn(sessionId, id, { reply, aborted, error }).catch((e) =>
        logWs({ dir: "history-error", sessionId, groupId, historyId: id, err: String(e && e.message) }));
    };

    send(ev("run.start", { group_id: groupId, id: msgId }, tracelink));
    send(ev("turn.start", { group_id: groupId, id: msgId }, tracelink));

    // ---- stage25 诊断分支（保留，无害；提示词含 __DIAG__/__DIAG2__/__DIAG3__ 才触发）----
    // 结论：error 事件能到 UI（实测显示「服务暂时不可用」= errorType:"service" 映射），
    // 说明帧通道正常；c_text 不渲染是 UI 状态层问题，不是帧格式问题。
    if (prompt.includes("__DIAG__")) {
      send(ev("error", { result: "error", msg: "DIAG-OK-事件已送达UI", errorType: "service" }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG2__")) {
      const g = `g-${randomUUID().slice(0, 8)}`;
      const m1 = `m1-${randomUUID().slice(0, 8)}`;
      const m2 = `m2-${randomUUID().slice(0, 8)}`;
      send(ev("run.start", { group_id: g, id: m1 }, tracelink));
      send(ev("component.start", { id: m1, group_id: g, type: "c_text", payload: {} }, tracelink));
      send(ev("component.content", { id: m1, group_id: g, type: "c_text", delta: "DIAG2-TEXT-MARKER" }, tracelink));
      send(ev("component.end", { id: m1, group_id: g, type: "c_text", full_content: "DIAG2-TEXT-MARKER" }, tracelink));
      send(ev("component.start", { id: m2, group_id: g, type: "c_tool_call", payload: { name: "diag_tool", brief: "DIAG2-TOOL-MARKER" } }, tracelink));
      send(ev("component.end", { id: m2, group_id: g, type: "c_tool_call", full_content: { arguments: "{}" } }, tracelink));
      send(ev("run.end", { group_id: g, id: m1, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG3__")) {
      const g = `g-${randomUUID().slice(0, 8)}`;
      const m = `m-${randomUUID().slice(0, 8)}`;
      send(ev("user.input", { id: `user-${g}`, group_id: g, agent_input: { text: "DIAG3-USER-BUBBLE" } }, tracelink));
      send(ev("component.start", { id: m, group_id: g, type: "c_text", payload: {} }, tracelink));
      send(ev("component.content", { id: m, group_id: g, type: "c_text", delta: "DIAG3-ASSISTANT-TEXT" }, tracelink));
      send(ev("component.end", { id: m, group_id: g, type: "c_text", full_content: "DIAG3-ASSISTANT-TEXT" }, tracelink));
      send(ev("run.end", { group_id: g, id: m, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG4__")) {
      const call = startToolCall("wps_edit_by_code", { code: buildDiagCode() }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag4", sessionId, groupId, parsed, raw });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG4 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG6__")) {
      const parsed = await deliverViaDraftTool(
        "# DSH 阶段4\n\ndraftTool.deliver 交付验收：雨把城市洗成一枚透明的贝壳。", groupId);
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG6 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG7__")) {
      const dir = join(WORK_ROOT, groupId);
      await mkdir(dir, { recursive: true });
      const probePath = join(dir, "diag7.docx");
      await writeDocx(probePath, "DIAG7-INSERTFILE");
      const call = startToolCall("wps_edit_by_code", { code: buildDiag7Code(probePath) }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag7", sessionId, groupId, probePath, parsed });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG7 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG8__")) {
      // 先正常收尾（run.end），让面板解除「生成中」限制，再在同一条 WS 上发工具调用。
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG8 收尾后写入" }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      await new Promise((r) => setTimeout(r, 2500));
      const dir = join(WORK_ROOT, groupId);
      await mkdir(dir, { recursive: true });
      const probePath = join(dir, "diag8.docx");
      await writeDocx(probePath, "DIAG8-INSERTFILE");
      const call = startToolCall("wps_edit_by_code", { code: buildDiag7Code(probePath) }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag8", sessionId, groupId, probePath, parsed });
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG9__")) {
      const call = startToolCall("wps_edit_by_code", { code: buildDiag9Code() }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag9", sessionId, groupId, parsed });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG9 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG11__")) {
      // 先发一条真实 c_text 组件，再扫描 UI 绑定的 Session，判断事件是否落到同一个实例。
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.content", { id: msgId, group_id: groupId, type: "c_text", delta: "DIAG11-MARKER " }, tracelink));
      await new Promise((r) => setTimeout(r, 400));
      const call = startToolCall("wps_edit_by_code", { code: buildDiag11Code() }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag11", sessionId, groupId, parsed });
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG11-MARKER done" }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG10__")) {
      const call = startToolCall("wps_edit_by_code", { code: buildDiag10Code() }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag10", sessionId, groupId, parsed });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG10 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG12__")) {
      const call = startToolCall("wps_edit_by_code", { code: buildDiag12Code() }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag12", sessionId, groupId, parsed });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG12 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG13__")) {
      /* 观察器最长 48s：run 必须保持活跃（不提前 run.end），面板才会停留在 GENERATING 态供用户点「停止」 */
      const call = startToolCall("wps_edit_by_code", { code: buildDiag13Code() }, groupId, 52000);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag13", sessionId, groupId, parsed });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG13 已安装被动观察器（20s）。现在点击面板「停止」→「继续停止」，轨迹将自动 POST 到 /api/diag13。" }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }
    if (prompt.includes("__DIAG5__")) {
      const call = startToolCall("wps_edit_by_code", { code: buildDiag5Code() }, groupId);
      const raw = await call.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(call.id, "wps_edit_by_code", groupId);
      await logWs({ dir: "diag5", sessionId, groupId, parsed });
      send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));
      send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: "DIAG5 " + JSON.stringify(parsed) }, tracelink));
      send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
      send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
      return;
    }

    send(ev("component.start", { id: msgId, group_id: groupId, type: "c_text", payload: {} }, tracelink));

    try {
      await installStopUnlockWatcher(groupId);
    } catch (error) {
      await logWs({ dir: "stop-unlock-watcher-error", sessionId, groupId, err: String(error?.message || error) });
    }

    let reply = "";
    let toolCall = null;
    /* stage32 真流式：生成期分片写入。默认 native 不变；DSH_COWORK_WRITE_TOOL=native-stream 启用。 */
    let streamResult = null;
    try {
      /* 与 MCP api_chat 一样默认取 modelProfiles.api，避免面板与 MCP 配置漂移。 */
      const model = typeof deps.getModel === "function"
        ? deps.getModel()
        : deps.withResolvedApiKey(deps.config.model || {});
      if (WRITE_TOOL === "native-stream") {
        streamResult = await writeViaNativeStream(prompt, groupId, run, msgId);
        reply = String(streamResult.reply ?? "");
        if (session.active) {
          session.active.groupId = groupId;
          session.active.writeStarted = true;
          session.active.writeCompleted = streamResult.write?.ok === true;
        }
      } else {
      const plan = await deps.callModel({ ...deps.config, model }, [
        { role: "system", content: "你是 WPS AI 写作助手。请直接输出正文内容，不要输出 Markdown 代码块，不要解释。正文会由客户端工具写入当前 WPS 文档。" },
        { role: "user", content: prompt || "写一段简短的文字。" }
      ], run.abortSignal ? { signal: run.abortSignal } : undefined);
        reply = String(plan?.reply ?? plan?.text ?? "");
      }
    } catch (error) {
      await logWs({ dir: "stream-error", sessionId, groupId, err: String(error?.message || error), stack: String(error?.stack || "").slice(0, 600) });
      reply = `[本地网关] 模型调用失败：${error.message}`;
    }

    if (session.active) {
      session.active.groupId = groupId;
      if (WRITE_TOOL !== "native-stream") {
        session.active.partial = "";
        session.active.writeStarted = false;
        session.active.writeCompleted = false;
      }
    }

    // 先把正文送进 task_panel 流式区，再执行文档工具；这样生成期间气泡与落盘同时可见。
    const CHUNK = 12;
    for (let i = WRITE_TOOL === "native-stream" ? reply.length : 0; i < reply.length; i += CHUNK) {
      if (run.aborted || closed) {
        const partialReply = reply.slice(0, i);
        if (partialReply.trim() && typeof deps.recordLastReply === "function") {
          deps.recordLastReply(partialReply, "cowork");
        }
        finishHistory(partialReply, true);
        send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: partialReply }, tracelink));
        send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
        send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
        await logWs({ dir: "done", sessionId, groupId, len: i, aborted: true, writeMode: "append" });
        activeRun = null;
        return;
      }
      send(ev("component.content", { id: msgId, group_id: groupId, type: "c_text", delta: reply.slice(i, i + CHUNK) }, tracelink));
      if (session.active) session.active.partial = reply.slice(0, i + CHUNK);
      await new Promise((r) => setTimeout(r, STREAM_CHUNK_DELAY_MS));
    }

    if (reply && typeof deps.recordLastReply === "function") {
      deps.recordLastReply(reply, "cowork");
    }

    // 官方主链路：模型出正文 → 工具写入当前文档。气泡流式只是并行展示。
    let toolName = WRITE_TOOL;
    if (reply && WRITE_TOOL === "native-stream" && streamResult) {
      toolName = "native-stream";
      toolCall = { id: "", done: true, parsed: streamResult.write };
      if (run.aborted && session.active) session.active.persisted = streamResult.write?.partial === true;
    } else if (reply && !run.aborted && !closed && WRITE_TOOL === "native") {
      if (session.active) session.active.writeStarted = true;
      const parsed = await writeViaNative(reply, groupId);
      if (session.active) session.active.writeCompleted = true;
      toolName = "native";
      toolCall = { id: "", done: true, parsed };
    } else if (reply && !run.aborted && !closed && WRITE_TOOL === "draftTool") {
      const parsed = await deliverViaDraftTool(reply, groupId);
      toolName = "draftTool";
      toolCall = {
        id: "",
        done: true,
        parsed
      };
    } else if (reply && !run.aborted && !closed && WRITE_TOOL === "wps_edit_by_code") {
      const call = startToolCall("wps_edit_by_code", { code: buildWriteCode(reply) }, groupId);
      toolCall = call;
    }

    if (toolCall && toolCall.done) {
      const parsed = toolCall.parsed;
      if (parsed?.ok === true) {
        reply = `${reply}\n\n（内容已写入当前文档）`;
      } else {
        reply = `${reply}\n\n（文档写入失败：${parsed?.error || parsed?.err || parsed?.message || "未知错误"}）`;
      }
    } else if (toolCall) {
      const raw = await toolCall.promise;
      const parsed = parseToolResult(raw?.payload ?? raw);
      endToolCall(toolCall.id, toolName, groupId);
      await logWs({
        dir: "tool-done", sessionId, groupId, tool: toolName,
        ok: parsed?.ok === true, parsed
      });
      if (parsed?.ok === true) {
        reply = `${reply}\n\n（内容已写入当前文档）`;
      } else {
        reply = `${reply}\n\n（文档写入失败：${parsed?.error || parsed?.message || "未知错误"}）`;
      }
    }

    finishHistory(reply, false);
    send(ev("component.end", { id: msgId, group_id: groupId, type: "c_text", full_content: reply }, tracelink));
    send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
    send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
    await logWs({ dir: "done", sessionId, groupId, len: reply.length, writeMode: "append" });
    session.lastActive = session.active;
    session.active = null;
    activeRun = null;

    /* 正常结束后再收尾：先让官方操作条出现，再自动「完成」并解锁。 */
    if (AUTO_COMPLETE && (WRITE_TOOL === "native" || WRITE_TOOL === "native-stream") && !run.aborted && !closed) {
      try {
        const finalized = await finalizeViaPanel(groupId);
        await logWs({
          dir: "finalize", sessionId, groupId,
          ok: finalized?.ok === true, protFinal: finalized?.protFinal,
          method: finalized?.method || ""
        });
        /* client.operation.* 会把 session 从 done 重新置为 tool_calling/streaming；
         * 再发一次 run.end，才让 CoworkMessageStream 观察到最终 done 并收起流式区。 */
        send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
        send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
        await logWs({ dir: "post-finalize-run-end", sessionId, groupId });
        await new Promise((r) => setTimeout(r, 900));
        if (!run.aborted && !closed) {
          const nextPrompt = AUTO_PROMPTS.length ? AUTO_PROMPTS.shift() : "";
          const focused = await focusPanelInput(groupId, nextPrompt);
          await logWs({
            dir: "panel-focus", sessionId, groupId,
            ok: focused?.ok === true, selector: focused?.selector || "",
            editorFocused: focused?.editorFocused === true,
            autoPromptScheduled: focused?.autoPromptScheduled === true
          });
          /* focus 工具会再次把 session 置为 tool_calling；最终 run.end 恢复 done。
           * 此时视图已是 input，onStreamCollapsed 不会再走 task_panel 关闭分支。 */
          send(ev("turn.end", { group_id: groupId, id: msgId }, tracelink));
          send(ev("run.end", { group_id: groupId, id: msgId, agent_error: "" }, tracelink));
          await logWs({ dir: "post-focus-run-end", sessionId, groupId });
        }
      } catch (error) {
        await logWs({ dir: "finalize-error", sessionId, groupId, err: String(error?.message || error) });
      }
    }
  }

  socket.on("data", (chunk) => {
    let frames;
    try { frames = parser.push(chunk); }
    catch { close(1002, "protocol error"); return; }
    for (const f of frames) { onFrame(f).catch(() => {}); }
  });
  socket.on("close", (hadErr) => {
    closed = true;
    session.sockets.delete(socket);
    logWs({ dir: "socket-close", sessionId, hadError: !!hadErr }).catch(() => {});
  });
  socket.on("error", (e) => {
    closed = true;
    session.sockets.delete(socket);
    logWs({ dir: "socket-error", sessionId, err: String(e && e.message) }).catch(() => {});
  });
}

/* ------------------------------------------------------------------ */
/* 辅助：判断一个 pathname 是否属于 cowork 域                          */
/* ------------------------------------------------------------------ */
export function isCoworkWsPath(pathname) {
  return /\/office\/v5\/ai\/cowork\/sessions\/[^/]+\/completions\/ws$/.test(pathname);
}

export { encodeTextFrame, encodeCloseFrame };
