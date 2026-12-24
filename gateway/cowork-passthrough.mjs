/*
 * cowork-passthrough.mjs — 应用层透传 WPS AI 独立生成流量到官方端点。
 *
 * 目的（任务 2 的前置条件）：
 *   拿到**真实官方 WebSocket 响应帧**的字段名与顺序，落盘 hook/compose_resp_real.jsonl，
 *   然后让本地模型回包严格对齐该形状（不做盲改）。
 *
 * 为什么不走 TLS 拦截：
 *   硬约束禁止改 hosts / 证书 / 系统代理。这里网关以自己的 HTTPS 连接访问官方端点，
 *   把 WPS 请求头里的 Cookie 原样转发给**同一个官方域名**，属于应用层转发，不触碰系统网络配置。
 *
 * 认证路径（chunk-vendors.js wt() / pt() 实测）：
 *   HTTP：Cookie: wps_sid=<...>  +  X-Client-Component: wps  +  x-client-product  +  Origin
 *   WS  ：query 参数 wps_sid=<...>（客户端显式放进 URL），外加 X-Client-Component / X-Cc-Product 等
 *
 * 日志：hook/compose_resp_real.jsonl（仅本地；URL 中的 wps_sid 一律脱敏）
 */

import https from "node:https";
import { randomBytes } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const REAL_LOG = fileURLToPath(new URL("../hook/compose_resp_real.jsonl", import.meta.url));

export const OFFICIAL_ORIGIN = "https://api.wps.cn";
export const OFFICIAL_WS_ORIGIN = "wss://api.wps.cn";

/* ------------------------------ 日志 ------------------------------ */
function redactUrl(u) {
  return String(u).replace(/([?&](?:wps_sid|sid|token)=)[^&]*/gi, "$1<redacted>");
}

/** 只在内存中读取 Cookie；返回值不写日志、不落盘。 */
function cookieValue(cookieHeader, name) {
  try {
    for (const part of String(cookieHeader || "").split(";")) {
      const idx = part.indexOf("=");
      if (idx < 0) continue;
      const key = part.slice(0, idx).trim();
      if (key !== name) continue;
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  } catch { /* ignore malformed cookie */ }
  return "";
}

/**
 * 官方 WS 握手要求 query 中带 wps_sid；当前 WPS 12.1 的实际 URL 不含该参数，
 * 但 Cookie 中有登录态。这里仅把值补到上游 URL 的内存字符串，绝不记录。
 */
export function withWpsSid(target, cookieHeader) {
  const absolute = /^(?:https?|wss?):/i.test(String(target || ""));
  const u = new URL(String(target || ""), OFFICIAL_ORIGIN);
  if (!u.searchParams.has("wps_sid")) {
    const sid = cookieValue(cookieHeader, "wps_sid");
    if (sid) u.searchParams.set("wps_sid", sid);
  }
  return absolute ? u.toString() : `${u.pathname}${u.search}`;
}

export async function logReal(rec) {
  try {
    await appendFile(REAL_LOG, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n", "utf8");
  } catch { /* ignore */ }
}

/* ------------------------- 客户端帧编码（必须掩码） ------------------------- */
export function encodeMaskedFrame(text, opcode = 0x1) {
  const payload = Buffer.from(text, "utf8");
  const mask = randomBytes(4);
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, mask, masked]);
}

export function encodeMaskedClose(code = 1000, reason = "") {
  const r = Buffer.from(reason, "utf8");
  const body = Buffer.alloc(2 + r.length);
  body.writeUInt16BE(code, 0);
  r.copy(body, 2);
  const mask = randomBytes(4);
  const masked = Buffer.from(body);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  const header = Buffer.alloc(2);
  header[0] = 0x88;
  header[1] = 0x80 | body.length;
  return Buffer.concat([header, mask, masked]);
}

/* ------------------------- 增量帧解析（服务端与客户端通用） ------------------------- */
export class FrameParser {
  constructor() { this.buf = Buffer.alloc(0); this.fragments = []; this.fragmentOpcode = 0; }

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
        this.fragments.push(payload);
        if (fin) {
          out.push({ opcode: this.fragmentOpcode, payload: Buffer.concat(this.fragments) });
          this.fragments = [];
          this.fragmentOpcode = 0;
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fin) out.push({ opcode, payload });
        else { this.fragmentOpcode = opcode; this.fragments = [payload]; }
      } else {
        out.push({ opcode, payload });
      }
    }
    return out;
  }
}

/* ------------------------- 上游 WS 握手 ------------------------- */
export function connectUpstreamWs(urlStr, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const key = randomBytes(16).toString("base64");
    const req = https.request({
      host: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: "GET",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": key,
        "sec-websocket-extensions": "permessage-deflate; client_max_window_bits",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.5112.102 Safari/537.36 WpsOfficeApp/12.1.0.30323 (per,windows)",
        ...extraHeaders
      }
    });
    req.on("upgrade", (res, socket, head) => {
      socket.setNoDelay(true);
      resolve({ res, socket, head });
    });
    req.on("response", (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => reject(new Error(`upstream no upgrade: ${res.statusCode} ${Buffer.concat(chunks).toString("utf8").slice(0, 400)}`)));
    });
    req.on("error", reject);
    req.end();
  });
}

/* ------------------------- 上游 HTTP 转发 ------------------------- */
export async function forwardHttp(req, { origin = OFFICIAL_ORIGIN, path, method, bodyText, headers = {} }) {
  const u = new URL(path, origin);
  const h = { ...headers };
  delete h.host;
  delete h["content-length"];
  if (bodyText != null) h["content-length"] = String(Buffer.byteLength(bodyText, "utf8"));
  return new Promise((resolve, reject) => {
    const r = https.request({
      host: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method,
      headers: h
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    r.on("error", reject);
    if (bodyText != null) r.write(bodyText);
    r.end();
  });
}

/* ------------------------- 双向桥接 ------------------------- */
/**
 * @param {import('node:stream').Duplex} clientSocket  已完成 101 握手的客户端 socket
 * @param {string} upstreamUrl
 * @param {object} opts
 */
export async function bridgeWs(clientSocket, upstreamUrl, opts = {}) {
  const { headers = {}, onUpstreamFrame, onClientFrame } = opts;
  const { socket: up, head: upHead } = await connectUpstreamWs(upstreamUrl, headers);

  const upParser = new FrameParser();
  const downParser = new FrameParser();

  if (upHead && upHead.length) {
    for (const f of upParser.push(upHead)) handleUpstream(f);
  }

  function handleUpstream(f) {
    if (f.opcode === 0x8) {
      try { clientSocket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8])); } catch { /* ignore */ }
      try { clientSocket.end(); } catch { /* ignore */ }
      try { up.end(); } catch { /* ignore */ }
      return;
    }
    if (f.opcode === 0x9) { // ping -> pong（下游不需要掩码）
      const p = f.payload;
      const buf = Buffer.alloc(2 + p.length);
      buf[0] = 0x8a; buf[1] = p.length; p.copy(buf, 2);
      try { up.write(buf); } catch { /* ignore */ }
      return;
    }
    if (f.opcode !== 0x1) return;
    const text = f.payload.toString("utf8");
    if (onUpstreamFrame) { try { onUpstreamFrame(text); } catch { /* ignore */ } }
    // 原样转发给 WPS（服务端帧不需要掩码）
    try { clientSocket.write(encodeServerText(text)); } catch { /* ignore */ }
  }

  up.on("data", (chunk) => {
    let frames;
    try { frames = upParser.push(chunk); } catch { try { up.end(); } catch { /* ignore */ } return; }
    for (const f of frames) handleUpstream(f);
  });
  up.on("close", () => { try { clientSocket.end(); } catch { /* ignore */ } });
  up.on("error", () => { try { clientSocket.end(); } catch { /* ignore */ } });

  clientSocket.on("data", (chunk) => {
    let frames;
    try { frames = downParser.push(chunk); } catch { return; }
    for (const f of frames) {
      if (f.opcode === 0x8) {
        try { up.write(encodeMaskedClose(1000, "")); } catch { /* ignore */ }
        try { up.end(); } catch { /* ignore */ }
        return;
      }
      if (f.opcode === 0x9) {
        try { up.write(encodeMaskedFrame("", 0x9)); } catch { /* ignore */ }
        continue;
      }
      if (f.opcode !== 0x1) continue;
      const text = f.payload.toString("utf8");
      if (onClientFrame) { try { onClientFrame(text); } catch { /* ignore */ } }
      try { up.write(encodeMaskedFrame(text)); } catch { /* ignore */ }
    }
  });
  clientSocket.on("close", () => { try { up.end(); } catch { /* ignore */ } });
  clientSocket.on("error", () => { try { up.end(); } catch { /* ignore */ } });

  return { up };
}

/** 编码一个服务端文本帧（不掩码） */
export function encodeServerText(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export { redactUrl };
