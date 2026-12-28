import http from "node:http";
import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { OfficeHelper } from "./helper-client.mjs";
import { callModel } from "./model-client.mjs";
import { appendHistory, readHistory } from "./conversation-store.mjs";
import {
  closeSessionRecord,
  createSessionRecord,
  deleteHistoryRecord,
  exportRecords as exportHistoryRecords,
  flushHistoryNow,
  listMessages,
  listSessions,
  setFeedbackRecord
} from "./history-store.mjs";
import {
  createCoworkSession,
  dropSession,
  handleCoworkWs,
  isCoworkWsPath
} from "./cowork-bridge.mjs";
import { decryptRequest, encryptResponse, getEncryptionInfo } from "./ai-encryption.mjs";
import { decodeV2Request } from "./v2-crypto.mjs";
import { getLatestEtTableContext, getLatestEtTableEntry, handleEtAi, isEtAiPath } from "./et-bridge.mjs";
import { handleWppAi, isWppAiPath } from "./wpp-bridge.mjs";
import { extractTextFromUploadedPayload, getLatestUploadedDocEntry, getLatestUploadedPdfText, handlePdfAi, isPdfAiPath } from "./pdf-bridge.mjs";
/* stage59：Word 校对桥接（基础校对 text/correct、AI 校对 completions/correct、公文/英文校对 ai/stream）。
 * 必须位于 isEtAiPath（其 /api/v2/* 兜底）与 isPdfAiPath（其 completions/correct 分支）之前分发；
 * completions/correct 仅当 intention_code 为校对族时接管，其余仍归 pdf-bridge。 */
import { handleProofreadAi, isProofreadAiPath, isProofreadComposeCorrect } from "./proofread-bridge.mjs";
/* stage42：统一权益桩（/privilege_auth/v2/*、/office/v5/ai/ingress/privilege/*、function_list 全量启用）。
 * 必须在 isEtAiPath / isWppAiPath / isPdfAiPath 与 PASSTHROUGH 兜底之前分发；
 * DSH_ENTITLEMENT_STUB=0 时整体关闭，走原有各 bridge 逻辑（回退对照）。 */
import { handleEntitlement, isEntitlementPath } from "./entitlement-stub.mjs";
const ENTITLEMENT_STUB = process.env.DSH_ENTITLEMENT_STUB !== "0";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/* 自测可用 DSH_GATEWAY_CONFIG / GATEWAY_PORT / DSH_WPS_REQ_LOG 指向临时文件，避免污染正式配置与证据日志。 */
const CONFIG_PATH = process.env.DSH_GATEWAY_CONFIG || fileURLToPath(new URL("./config.json", import.meta.url));
const ABORT_REQUEST_DIR = join(ROOT, ".cache", "abort-requests");

/* stage50 (42-H2/v1.2.2)：DSH_GATEWAY_LOG 把网关控制台日志镜像落盘（默认 hook\gateway.log）。
 * 只镜像 console.log / console.error 的文本行（前缀 ISO 时间戳），stdout / stderr 行为不变；
 * 镜像前做一次轻量脱敏，绝不落 Cookie / token / apiKey / wps_sid。 */
const GATEWAY_LOG = process.env.DSH_GATEWAY_LOG || join(process.env.DSH_HOOK_DIR || join(ROOT, "hook"), "gateway.log");
let gatewayLogChain = Promise.resolve();
function mirrorGatewayLogLine(line) {
  gatewayLogChain = gatewayLogChain
    .then(() => mkdir(dirname(GATEWAY_LOG), { recursive: true }))
    .then(() => appendFile(GATEWAY_LOG, line, "utf8"))
    .catch(() => { /* logging must never break the gateway */ });
}
function mirrorConsoleArgs(args) {
  try {
    const text = args.map((a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return String(a.message || a);
      try { return JSON.stringify(a); } catch { return String(a); }
    }).join(" ");
    const redacted = text.replace(
      /((api[_-]?key|token|cookie|authorization|wps_sid)\s*[=:]\s*)("[^"]*"|[^\s,;}"']+)/gi,
      "$1***"
    );
    mirrorGatewayLogLine(`[${new Date().toISOString()}] ${redacted}\n`);
  } catch { /* ignore */ }
}
const origConsoleLog = console.log.bind(console);
const origConsoleError = console.error.bind(console);
console.log = (...args) => { origConsoleLog(...args); mirrorConsoleArgs(args); };
console.error = (...args) => { origConsoleError(...args); mirrorConsoleArgs(args); };

const config = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
const host = config.host || "127.0.0.1";
const port = Number(process.env.GATEWAY_PORT || config.port || 8788);
const suite = config.suite === "office" ? "office" : "wps";
const helper = new OfficeHelper();

async function persistPartialViaWatcher(text) {
  const body = String(text || "");
  if (!body.trim()) return { ok: true, skipped: "empty" };
  await mkdir(ABORT_REQUEST_DIR, { recursive: true });
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const requestPath = join(ABORT_REQUEST_DIR, `${id}.request.json`);
  const responsePath = join(ABORT_REQUEST_DIR, `${id}.response.json`);
  await writeFile(requestPath, JSON.stringify({ id, text: body, at: new Date().toISOString() }), "utf8");
  /* stage32：官方 stop 的「停止确认」对话框需要人工点击，解锁可能晚于 DELETE 数秒；与 watcher 的 30s 等待对齐。 */
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    try {
      const raw = await readFile(responsePath, "utf8");
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (parsed?.id === id) {
        await rm(responsePath, { force: true });
        return parsed;
      }
    } catch { /* watcher 尚未写完 */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("abort persistence watcher timeout");
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8"
};

const APP_KIND = { wps: "word", et: "excel", wpp: "ppt" };

function selectedModel(body) {
  const profiles = config.modelProfiles || {};
  const key = body?.modelProfile || "api";
  const model = profiles[key] || config.model || {};
  return withResolvedApiKey(model);
}

function withResolvedApiKey(model) {
  const copy = { ...model };
  if (!copy.apiKey && copy.apiKeyEnv) {
    copy.apiKey = process.env[copy.apiKeyEnv] || "";
  }
  return copy;
}

/* ---------- stage35：配置脱敏读取 / 原子热重载 / 上游探测 / 设置浮层托管 ---------- */
const SETTINGS_OVERLAY_PATH = fileURLToPath(new URL("./settings-overlay.js", import.meta.url));
/* stage55: 独立本地设置页（仅回环可用）——不依赖 WPS 面板注入，Word/Excel/PPT 用户都能用浏览器或 scripts\open-model-settings.cmd 打开 */
const CONFIG_UI_PATH = fileURLToPath(new URL("./config-ui.html", import.meta.url));

function maskApiKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.length <= 4) return "****";
  if (s.length <= 8) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  if (s.startsWith("sk-")) return `sk-***${s.slice(-4)}`;
  return `${s.slice(0, 3)}***${s.slice(-4)}`;
}

function validateHttpUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return null;
    return s.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

async function buildMcpConfig() {
  const runtimeNode = join(ROOT, "runtime", "node.exe");
  let command = "node";
  try {
    const st = await stat(runtimeNode);
    if (st.isFile()) command = runtimeNode;
  } catch { /* fallback to PATH node */ }
  return {
    mcpServers: {
      "wps-ai": {
        command,
        args: [join(ROOT, "mcp", "wps-ai-mcp.mjs")]
      }
    }
  };
}

async function buildSanitizedConfig() {
  const rawProfiles = config.modelProfiles && typeof config.modelProfiles === "object"
    ? config.modelProfiles
    : {};
  const profiles = {};
  for (const [key, value] of Object.entries(rawProfiles)) {
    const resolved = withResolvedApiKey(value || {});
    profiles[key] = {
      label: String(value?.label || key),
      provider: String(value?.provider || "openai-compatible"),
      baseUrl: String(value?.baseUrl || ""),
      name: String(value?.name || ""),
      temperature: typeof value?.temperature === "number" && Number.isFinite(value.temperature) ? value.temperature : 0.2,
      hasApiKey: Boolean(resolved.apiKey),
      apiKeyMasked: maskApiKey(resolved.apiKey)
    };
  }
  return {
    ok: true,
    defaultProfile: "api",
    profiles,
    mcpConfig: await buildMcpConfig()
  };
}

async function apiConfigGet(res) {
  return sendJson(res, 200, await buildSanitizedConfig());
}

async function apiConfigPost(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: "请求体必须是合法 JSON" });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return sendJson(res, 400, { ok: false, error: "请求体必须是 JSON 对象" });
  }

  const profileKey = String(body.profile || "api").trim() || "api";
  if (profileKey === "__proto__" || profileKey === "constructor" || profileKey === "prototype") {
    return sendJson(res, 400, { ok: false, error: "非法的 profile 名称" });
  }

  const existingProfiles = config.modelProfiles && typeof config.modelProfiles === "object"
    ? config.modelProfiles
    : {};
  const existing = existingProfiles[profileKey] && typeof existingProfiles[profileKey] === "object"
    ? existingProfiles[profileKey]
    : {};

  const rawBaseUrl = body.baseUrl !== undefined ? body.baseUrl : existing.baseUrl;
  const normalizedBaseUrl = validateHttpUrl(rawBaseUrl);
  if (!normalizedBaseUrl) {
    return sendJson(res, 400, { ok: false, error: "baseUrl 必须为合法的 http:// 或 https:// URL" });
  }

  const nextName = body.name !== undefined ? String(body.name).trim() : String(existing.name || "").trim();
  if (!nextName) {
    return sendJson(res, 400, { ok: false, error: "模型名称 (name) 不能为空" });
  }

  let nextTemp = typeof existing.temperature === "number" && Number.isFinite(existing.temperature) ? existing.temperature : 0.2;
  if (body.temperature !== undefined && body.temperature !== null && body.temperature !== "") {
    const parsedTemp = Number(body.temperature);
    if (!Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 2) {
      return sendJson(res, 400, { ok: false, error: "temperature 必须为 0~2 之间的有效数值" });
    }
    nextTemp = Math.round(parsedTemp * 1000) / 1000;
  }

  const nextLabel = body.label !== undefined
    ? (String(body.label).trim() || profileKey)
    : String(existing.label || (profileKey === "api" ? "API" : profileKey));
  const nextProvider = body.provider !== undefined
    ? (String(body.provider).trim() || "openai-compatible")
    : String(existing.provider || "openai-compatible");

  /* Key 保留语义：未传 apiKey 或 keepApiKey:true 且新值为空时保留原 key；传新值则更新，clearApiKey:true 则清空。 */
  let nextApiKey = String(existing.apiKey || "");
  if (body.clearApiKey === true) {
    nextApiKey = "";
  } else if (typeof body.apiKey === "string" && body.apiKey.trim().length > 0) {
    nextApiKey = body.apiKey.trim();
  }

  const updatedProfile = {
    ...existing,
    label: nextLabel,
    provider: nextProvider,
    baseUrl: normalizedBaseUrl,
    apiKey: nextApiKey,
    name: nextName,
    temperature: nextTemp
  };

  const nextConfig = {
    ...config,
    modelProfiles: {
      ...existingProfiles,
      [profileKey]: updatedProfile
    }
  };
  if (profileKey === "api" && config.model && typeof config.model === "object") {
    nextConfig.model = {
      ...config.model,
      provider: nextProvider,
      baseUrl: normalizedBaseUrl,
      apiKey: nextApiKey,
      name: nextName,
      temperature: nextTemp
    };
  }

  const dir = dirname(CONFIG_PATH);
  const tmpPath = join(dir, `.config.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmpPath, JSON.stringify(nextConfig, null, 2) + "\n", "utf8");
    await rename(tmpPath, CONFIG_PATH);
  } catch (error) {
    try { await rm(tmpPath, { force: true }); } catch { /* ignore */ }
    return sendJson(res, 500, { ok: false, error: `配置文件写入失败: ${error.message}` });
  }

  /* 原子写入成功后原地更新内存 config，使 selectedModel / cowork WS / /api/chat / /api/models 立即生效。 */
  if (!config.modelProfiles || typeof config.modelProfiles !== "object") {
    config.modelProfiles = {};
  }
  config.modelProfiles[profileKey] = updatedProfile;
  if (profileKey === "api" && config.model && typeof config.model === "object") {
    Object.assign(config.model, nextConfig.model);
  }

  return sendJson(res, 200, {
    ...(await buildSanitizedConfig()),
    saved: true,
    profile: profileKey
  });
}

function extractModelIds(payload) {
  const list = Array.isArray(payload?.data)
    ? payload.data
    : (Array.isArray(payload?.models) ? payload.models : (Array.isArray(payload) ? payload : []));
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = typeof item === "string" ? item.trim() : String(item?.id || item?.name || "").trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

async function apiConfigTest(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, { ok: false, latencyMs: 0, models: [], error: "请求体必须是合法 JSON" });
  }
  const profileKey = String(body?.profile || "api").trim() || "api";
  const existing = withResolvedApiKey((config.modelProfiles || {})[profileKey] || config.model || {});
  const rawBaseUrl = (typeof body?.baseUrl === "string" && body.baseUrl.trim())
    ? body.baseUrl.trim()
    : String(existing.baseUrl || "").trim();
  const baseUrl = validateHttpUrl(rawBaseUrl);
  if (!baseUrl) {
    return sendJson(res, 400, { ok: false, latencyMs: 0, models: [], error: "baseUrl 必须为合法的 http:// 或 https:// URL" });
  }

  const apiKey = (typeof body?.apiKey === "string" && body.apiKey.trim())
    ? body.apiKey.trim()
    : String(existing.apiKey || "").trim();
  const modelName = (typeof body?.name === "string" && body.name.trim())
    ? body.name.trim()
    : String(existing.name || "").trim();

  const scrub = (s) => {
    let out = String(s || "");
    if (apiKey) out = out.split(apiKey).join("<redacted>");
    return out;
  };

  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10000);
  const headers = {
    accept: "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
  };

  try {
    let fallbackReason = "";
    try {
      const resp = await fetch(`${baseUrl}/models`, { method: "GET", headers, signal: ac.signal });
      const text = await resp.text();
      if (resp.ok) {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* fallback below */ }
        if (parsed !== null) {
          const models = extractModelIds(parsed);
          return sendJson(res, 200, {
            ok: true,
            latencyMs: Date.now() - t0,
            models,
            via: "models",
            message: models.length ? `连接成功，获取到 ${models.length} 个模型` : "连接成功（上游返回空模型列表）"
          });
        }
        fallbackReason = "models 响应非 JSON";
      } else if (resp.status === 401 || resp.status === 403) {
        return sendJson(res, 200, {
          ok: false,
          latencyMs: Date.now() - t0,
          models: [],
          message: `鉴权失败 (HTTP ${resp.status})`,
          error: scrub(`HTTP ${resp.status}: ${text.slice(0, 200)}`)
        });
      } else {
        fallbackReason = `GET /models HTTP ${resp.status}`;
      }
    } catch (err) {
      const msg = ac.signal.aborted
        ? "请求超时 (10s)"
        : scrub(err?.cause?.message || err?.message || String(err));
      return sendJson(res, 200, {
        ok: false,
        latencyMs: Date.now() - t0,
        models: [],
        message: `连接失败: ${msg}`,
        error: msg
      });
    }

    /* 上游可达但不支持 /models 时，回退极简 POST /chat/completions 探测连通性。 */
    const probeModel = modelName || "gpt-3.5-turbo";
    const resp2 = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        model: probeModel,
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 1,
        temperature: 0
      }),
      signal: ac.signal
    });
    const text2 = await resp2.text();
    if (resp2.ok) {
      return sendJson(res, 200, {
        ok: true,
        latencyMs: Date.now() - t0,
        models: modelName ? [modelName] : [],
        via: "chat/completions",
        message: `连接成功（${fallbackReason}，已通过 chat/completions 验证）`
      });
    }
    return sendJson(res, 200, {
      ok: false,
      latencyMs: Date.now() - t0,
      models: [],
      message: `上游返回 HTTP ${resp2.status}`,
      error: scrub(`${fallbackReason}; chat/completions HTTP ${resp2.status}: ${text2.slice(0, 200)}`)
    });
  } catch (err) {
    const msg = ac.signal.aborted
      ? "请求超时 (10s)"
      : scrub(err?.cause?.message || err?.message || String(err));
    return sendJson(res, 200, {
      ok: false,
      latencyMs: Date.now() - t0,
      models: [],
      message: `连接失败: ${msg}`,
      error: msg
    });
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- v1.1.1：最近一次本地模型回复（纯文本，供浮层「复制本次结果」一键复制） ---------- */
let lastReplyRecord = null; // { text: string, at: string, source: string }

function recordLastReply(text, source = "local") {
  const clean = String(text ?? "").trim();
  if (!clean) return;
  lastReplyRecord = {
    text: clean,
    at: new Date().toISOString(),
    source: String(source || "local")
  };
}

async function getLastReplyFallbackFromHistory() {
  try {
    const first = await listMessages({ offset: 0, count: 200 });
    let items = Array.isArray(first?.items) ? first.items : [];
    const total = Number(first?.total || items.length);
    if (total > items.length) {
      const tailOffset = Math.max(0, total - 200);
      const tail = await listMessages({ offset: tailOffset, count: 200 });
      if (Array.isArray(tail?.items)) items = tail.items;
    }
    let best = null;
    let bestTs = -1;
    for (const it of items) {
      const msg = it?.history?.message;
      if (!msg || msg.role !== "assistant") continue;
      const text = String(msg.content || "").trim();
      if (!text) continue;
      const ts = Number(it?.history?.created_at || 0);
      if (ts >= bestTs) {
        bestTs = ts;
        best = {
          text,
          at: ts > 0 ? new Date(ts).toISOString() : null,
          source: String(it?.session?.source || "history")
        };
      }
    }
    return best;
  } catch {
    return null;
  }
}

async function apiLastReply(res) {
  let rec = lastReplyRecord;
  if (!rec) {
    rec = await getLastReplyFallbackFromHistory();
  }
  if (!rec || !rec.text) {
    return sendJson(res, 200, { ok: true, hasReply: false, text: "", at: null, source: null });
  }
  return sendJson(res, 200, {
    ok: true,
    hasReply: true,
    text: rec.text,
    at: rec.at || null,
    source: rec.source || null
  });
}

async function apiSettingsOverlayJs(res) {
  try {
    const body = await readFile(SETTINGS_OVERLAY_PATH, "utf8");
    res.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    });
    return res.end(body);
  } catch (error) {
    return sendJson(res, 404, { ok: false, error: `settings-overlay.js unavailable: ${error.message}` });
  }
}

async function apiConfigUiHtml(res) {
  try {
    const body = await readFile(CONFIG_UI_PATH, "utf8");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store"
    });
    return res.end(body);
  } catch (error) {
    return sendJson(res, 404, { ok: false, error: `config-ui.html unavailable: ${error.message}` });
  }
}

/* CORS：allow-headers 必须覆盖 WPS 各面板实际发送的自定义头（否则预检失败、面板报「网络异常」）。
 * 来源：kwebaihistorysession entry.js getAiServerHeadersV5() + wps_requests.jsonl 真实请求头。 */
const CORS_ALLOW_HEADERS = [
  "content-type", "authorization", "x-request-id", "x-client-request-id",
  "product-name", "intention-code", "x-action-id", "x-official-version",
  "x-client-component", "x-client-product", "x-client-type", "x-client-version",
  "x-client-channel", "x-client-language", "x-client-lang", "x-client-device-id",
  "x-client-hdid1", "x-client-hdid3", "x-client-entrance", "x-pop-token", "x-cc-product", "x-component",
  "x-device-id", "x-product", "x-api-ver", "x-heartbeat", "x-event-type", "event_type",
  "x-encryption-algorithm", "x-encryption-param", "x-encryption-app-key", "x-encryption-id", "x-encryption-public-key",
  "client-type", "client-ver", "client-chan", "client-lang", "x-client-web", "x-user-token", "x-csrftoken",
  "open_position", "traceparent", "baggage"
].join(", ");

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": CORS_ALLOW_HEADERS
  });
  res.end(JSON.stringify(body, null, 2));
}

const WPS_REQ_LOG = process.env.DSH_WPS_REQ_LOG || fileURLToPath(new URL("../hook/wps_requests.jsonl", import.meta.url));
/* stage53 (42-K/v1.2.4)：/office/v5/ai/ext/file/uploads/parts 聚合降噪。
 * 背景：扫描件「全文总结」分片上传曾单轮灌出 2528/1378 条 parts 记录（~45MB jsonl）。
 * 现在同一 upload_id 的 parts 在 DSH_PARTS_AGG_WINDOW_MS（默认 60000ms）窗口内合并为 1 条摘要：
 *   {at, method, url, aggregated:true, upload_id, parts_count, bytes_total, first_at, last_at, headers:<redacted>}
 * 其它路径日志行为不变；Cookie/token 仍在头部脱敏。 */
const PARTS_AGG_PATH = "/office/v5/ai/ext/file/uploads/parts";
const PARTS_AGG_WINDOW_MS = Math.max(1000, Number(process.env.DSH_PARTS_AGG_WINDOW_MS || 60000));
const pendingPartsAgg = new Map(); // uploadId -> merged summary entry
let partsAggChain = Promise.resolve();
let partsFlushTimer = null;

function countPartsBytes(bodyText) {
  try {
    const parsed = JSON.parse(String(bodyText || ""));
    const data = typeof parsed?.data === "string" ? parsed.data : "";
    return data.length;
  } catch { return 0; }
}

function extractPartsUploadId(bodyText) {
  try {
    const parsed = JSON.parse(String(bodyText || ""));
    return String(parsed?.upload_id || "");
  } catch { return ""; }
}

function queuePartsLog(entry) {
  const uploadId = extractPartsUploadId(entry.body) || "unknown";
  const bytesLen = countPartsBytes(entry.body);
  const existing = pendingPartsAgg.get(uploadId);
  if (existing) {
    existing.parts_count += 1;
    existing.bytes_total += bytesLen;
    existing.last_at = entry.at;
  } else {
    pendingPartsAgg.set(uploadId, {
      at: entry.at,
      method: entry.method,
      url: entry.url,
      headers: entry.headers,
      aggregated: true,
      upload_id: uploadId,
      parts_count: 1,
      bytes_total: bytesLen,
      first_at: entry.at,
      last_at: entry.at
    });
  }
  if (!partsFlushTimer) {
    partsFlushTimer = setTimeout(() => {
      partsFlushTimer = null;
      flushPartsAgg();
    }, PARTS_AGG_WINDOW_MS);
    if (typeof partsFlushTimer.unref === "function") partsFlushTimer.unref();
  }
}

function flushPartsAgg() {
  if (!pendingPartsAgg.size) return;
  const lines = [];
  for (const [, merged] of pendingPartsAgg) {
    try { lines.push(JSON.stringify(merged) + "\n"); } catch { /* skip bad line */ }
  }
  pendingPartsAgg.clear();
  partsAggChain = partsAggChain
    .then(() => mkdir(dirname(WPS_REQ_LOG), { recursive: true }))
    .then(() => appendFile(WPS_REQ_LOG, lines.join(""), "utf8"))
    .catch(() => { /* logging must never break the gateway */ });
}
/* stage32：hook 侧证据目录（runner 日志、逐 pid 注入日志、自检文件）。
 * 自测可用 DSH_HOOK_DIR 指向临时目录，避免污染正式证据。 */
const HOOK_DIR = process.env.DSH_HOOK_DIR || fileURLToPath(new URL("../hook", import.meta.url));
/* stage33 DIAG13：停止草稿探针轨迹（渲染器 fetch 上报；与正式证据日志隔离） */
const DIAG13_LOG = process.env.DSH_DIAG13_LOG || join(HOOK_DIR, "stage33_diag13.jsonl");
/* stage46：可验证的模型调用日志（只记元信息，不记 prompt 全文与任何密钥/Cookie/token）。
 * 可通过 DSH_MODEL_CALL_LOG 覆盖，便于隔离自测写入临时文件。 */
const MODEL_CALL_LOG = process.env.DSH_MODEL_CALL_LOG || join(HOOK_DIR, "gateway_model_calls.jsonl");

function appendModelCallLog(entry) {
  try {
    mkdir(dirname(MODEL_CALL_LOG), { recursive: true })
      .then(() => appendFile(MODEL_CALL_LOG, JSON.stringify(entry) + "\n", "utf8"))
      .catch(() => {});
  } catch { /* 日志失败不影响主流程 */ }
}

function measureReplyLen(plan) {
  if (typeof plan === "string") return plan.length;
  if (typeof plan?.reply === "string") return plan.reply.length;
  if (plan && typeof plan === "object") {
    try { return JSON.stringify(plan).length; } catch { return 0; }
  }
  return 0;
}

async function callModelLogged(path, cfg, messages, options) {
  const t0 = Date.now();
  const modelName = String(cfg?.model?.name || cfg?.model?.provider || "unknown");
  try {
    const plan = await callModel(cfg, messages, options);
    const replyLen = measureReplyLen(plan);
    appendModelCallLog({
      at: new Date().toISOString(),
      path: String(path || ""),
      model: modelName,
      ms: Date.now() - t0,
      ok: true,
      degraded: false,
      replyLen
    });
    return plan;
  } catch (error) {
    appendModelCallLog({
      at: new Date().toISOString(),
      path: String(path || ""),
      model: modelName,
      ms: Date.now() - t0,
      ok: false,
      degraded: true,
      replyLen: 0
    });
    throw error;
  }
}

/**
 * stage32 /api/hook-status：把 hook\ 目录里的运行时证据汇总成一份结构化状态，
 * 供 MCP `wps_ai_status` 与 status-hook.ps1 共用同一口径。
 *  - runner / watchdog 进程：通过 hook.pid + hook_watchdog.log 的最近记录推断（不依赖 WMI）；
 *  - attached：存在 stage24_rewrite_<pid>.log 的 WPS 进程；
 *  - P0/P1/P2 hits / blocked / polluted：逐行统计 stage24_rewrite_*.log；
 *  - selfcheck：读取 hook\selfcheck.json（runner 挂接后写入的 hook 点自检结果）；
 *    缺失或任一 hook 点未命中 => warnings 非空（status 输出黄色告警，不再静默）。
 */
async function apiHookStatus(res) {
  const out = { ok: true, hookDir: HOOK_DIR, gateway: `http://${host}:${port}`, checkedAt: new Date().toISOString() };
  const warnings = [];
  /* stage33/44：PID 复用防护 —— Windows 会把已退出进程的 pid 分配给无关进程（实测 15444/15644 被
   * PowerShell/其他程序复用），仅用 process.kill(pid,0) 会把死 WPS 进程误判为存活。attachedWps 必须
   * 同时满足「pid 存活」且「进程名为 wps.exe / et.exe / wpspdf.exe / wpp.exe」。一次 tasklist 取全部，10s 缓存。 */
  let wpsPidSet = null;
  let wpsPidSetAt = 0;
  async function getWpsPidSet() {
    if (wpsPidSet && Date.now() - wpsPidSetAt < 10000) return wpsPidSet;
    if (process.env.DSH_TEST_WPS_PIDS !== undefined) {
      const set = new Set(String(process.env.DSH_TEST_WPS_PIDS).split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0));
      wpsPidSet = set; wpsPidSetAt = Date.now();
      return set;
    }
    try {
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const { stdout } = await promisify(execFile)("tasklist", ["/FO", "CSV", "/NH"], { windowsHide: true, timeout: 8000 });
      const set = new Set();
      for (const line of stdout.split(/\r?\n/)) {
        const m = /^"(?:wps|et|wpspdf|wpp)\.exe","(\d+)"/i.exec(line.trim());
        if (m) set.add(Number(m[1]));
      }
      wpsPidSet = set; wpsPidSetAt = Date.now();
      return set;
    } catch {
      return null;   // 探测失败 → 调用方退化为「仅存活」判定
    }
  }
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const aliveWps = async (pid) => {
    if (!alive(pid)) return false;
    const set = await getWpsPidSet();
    return set ? set.has(pid) : true;
  };
  const liveWpsSet = await getWpsPidSet();
  out.wpsRunning = liveWpsSet ? liveWpsSet.size > 0 : null;
  out.wpsCount = liveWpsSet ? liveWpsSet.size : null;

  try {
    const pidText = await readFile(join(HOOK_DIR, "hook.pid"), "utf8").catch(() => "");
    out.runnerPid = Number((pidText || "").trim()) || null;
  } catch { out.runnerPid = null; }
  const wdLog = await readFile(join(HOOK_DIR, "hook_watchdog.log"), "utf8").catch(() => "");
  const wdLines = wdLog.split(/\r?\n/).filter(Boolean);
  const lastWd = wdLines.length ? wdLines[wdLines.length - 1] : "";
  /* 以最近一次 started/stopped 的先后判断；再用该 pid 是否存活校正（不依赖 WMI）。 */
  const lastStartIdx = wdLines.map((l) => /started pid=/.test(l)).lastIndexOf(true);
  const lastStopIdx = wdLines.map((l) => /stopped pid=/.test(l)).lastIndexOf(true);
  out.watchdog = lastStartIdx > lastStopIdx ? "running (inferred from log)" : (lastStopIdx >= 0 ? "stopped" : "unknown");
  if (lastStartIdx >= 0) {
    const m = /pid=(\d+)/.exec(wdLines[lastStartIdx]);
    if (m) {
      out.watchdogPid = Number(m[1]);
      out.watchdogPidAlive = alive(out.watchdogPid);
      if (!out.watchdogPidAlive) out.watchdog = "stopped (last started pid is gone)";
    }
  }
  out.watchdogLastLine = lastWd.replace(/^.*\[(watchdog)\]\s*/, "").slice(0, 120);
  if (out.runnerPid) {
    try { process.kill(out.runnerPid, 0); out.runnerAlive = true; } catch { out.runnerAlive = false; }
  } else {
    out.runnerAlive = false;
  }

  /* ---- watchdog heartbeat (stage33/34)：hook_watchdog.heartbeat 文件 pid 存活且时间戳 <= 60s ---- */
  try {
    const hb = JSON.parse((await readFile(join(HOOK_DIR, "hook_watchdog.heartbeat"), "utf8")).replace(/^\uFEFF/, ""));
    const ts = Date.parse(String(hb.tsUtc || ""));           // ISO-8601 UTC string from the watchdog
    const ageMs = Number.isFinite(ts) ? Date.now() - ts : NaN;
    const hbPid = Number(hb.pid) || null;
    const pidOk = !!hbPid && alive(hbPid);
    const fresh = Number.isFinite(ageMs) && ageMs >= -5000 && ageMs <= 60000;
    const hbRunnerPid = Number.isFinite(Number(hb.runnerPid)) ? Number(hb.runnerPid) : 0;
    const hbWpsRunning = typeof hb.wpsRunning === "boolean" ? hb.wpsRunning : null;
    const hbMode = typeof hb.mode === "string" ? hb.mode : null;
    out.watchdogHeartbeat = {
      pid: hbPid,
      ageMs: Number.isFinite(ageMs) ? Math.round(ageMs) : null,
      alive: pidOk,
      fresh,
      runnerPid: hbRunnerPid,
      wpsRunning: hbWpsRunning,
      mode: hbMode
    };
    if (hbPid && !pidOk) {
      out.watchdog = "stopped (heartbeat pid is gone)";
      warnings.push("watchdog is stopped (heartbeat pid is gone; nobody relaunches the hook automatically)");
    } else if (pidOk && !fresh) {
      out.watchdog = "running (heartbeat stale)";
      warnings.push(`watchdog heartbeat stale (${Math.round(ageMs / 1000)}s > 60s; watchdog may be hung)`);
    } else if (pidOk && fresh) {
      out.watchdog = "running (heartbeat)";
    }
  } catch { out.watchdogHeartbeat = null; }

  /* ---- attached WPS + P0/P1/P2 counters (same parsing rules as status-hook.ps1) ---- */
  const files = (await readdir(HOOK_DIR).catch(() => []))
    .filter((f) => /^stage24_rewrite_(\d+)\.log$/.test(f));
  const attachedCandidates = files.map((f) => Number(f.match(/_(\d+)\.log$/)[1]));
  const attached = [];
  for (const p of attachedCandidates) if (await aliveWps(p)) attached.push(p);
  out.attachedWps = [...new Set(attached)].sort((a, b) => a - b);

  /* ---- stage34 WPS gating standby detection ---- */
  const hbHealthy = Boolean(out.watchdogHeartbeat && out.watchdogHeartbeat.alive && out.watchdogHeartbeat.fresh);
  const noLiveWps = liveWpsSet ? liveWpsSet.size === 0 : (out.attachedWps.length === 0);
  const isStandby = Boolean(hbHealthy && out.watchdogHeartbeat.mode === "idle-no-wps" && noLiveWps);
  out.standby = isStandby;
  out.mode = isStandby ? "idle-no-wps" : (out.watchdogHeartbeat?.mode || (out.runnerAlive ? "active" : "unknown"));
  if (isStandby && out.watchdog === "running (heartbeat)") {
    out.watchdog = "running (standby: idle-no-wps)";
  }

  if (!out.runnerAlive && !isStandby) {
    warnings.push("hook runner is NOT running (new AI webviews will resolve to the official cloud)");
  }
  if (!out.watchdogHeartbeat && String(out.watchdog).startsWith("stopped")) {
    warnings.push("watchdog is stopped (nobody relaunches the hook automatically)");
  }

  /* 计数只统计存活进程的日志，避免历史 pid 的旧记录把 hits 虚高 */
  const liveFiles = [];
  for (const f of files) if (out.attachedWps.includes(Number(f.match(/_(\d+)\.log$/)[1]))) liveFiles.push(f);
  const c = { p0: 0, p1: 0, p2: 0, p2blocked: 0, p2polluted: 0, polluted: 0 };
  for (const f of liveFiles) {
    const text = await readFile(join(HOOK_DIR, f), "utf8").catch(() => "");
    for (const line of text.split(/\r?\n/)) {
      if (line.includes("[P0 REWRITE]")) c.p0++;
      else if (line.includes("[P1 REWRITE]")) c.p1++;
      else if (line.includes("[P2 HOST REWRITE]")) {
        c.p2++;
        if (!/\/office\/v5\/(ai\/sessions|commons\/security\/encryption\/info)/.test(line)) c.p2polluted++;
      } else if (line.includes("[P2 blocked]")) c.p2blocked++;
      if (line.includes("passthru") && line.includes("127.0.0.1")) c.polluted++;
    }
  }
  out.counters = c;
  if (c.polluted > 0) warnings.push(`non-whitelist pollution detected: ${c.polluted} (P0 must never rewrite account/drivekdocscn)`);

  /* ---- self-check (hook points resolved after attach) ---- */
  const scText = await readFile(join(HOOK_DIR, "selfcheck.json"), "utf8").catch(() => "");
  if (scText) {
    try {
      const sc = JSON.parse(scText);
      out.selfcheck = sc;
      const missing = Object.entries(sc.hooks || {})
        .filter(([, v]) => v !== true && v !== 'n/a' && v !== 'diag' && v !== 'off') // stage42：diag/off 为合法态
        .map(([k]) => k);
      if (missing.length) warnings.push(`hook points NOT hit (WPS upgrade or layout change?): ${missing.join(", ")}`);
      if (sc.accountPolluted) warnings.push("account service was rewritten (P0 whitelist leak)");
      if (sc.drivekdocscnPolluted) warnings.push("drivekdocscn service was rewritten (P0 whitelist leak)");
      /* stage33 一致性校验：selfcheck.pids ⊆ attachedWps ⊆ 存活 wps。
       * selfcheck.pids 中有死 pid / 与 attachedWps 不一致 => runner 未按存活收敛或状态过期，黄色告警。
       * v1.1.1：正常门控待机态（isStandby === true，即心跳健康、mode=idle-no-wps 且无存活 wps.exe）时，
       * 上次会话残留的历史 pids 不再触发黄色 consistency WARNING；有存活 wps.exe 时保持严格告警。 */
      const scPids = Array.isArray(sc.pids) ? sc.pids.map(Number).filter(Number.isInteger) : [];
      const staleInSelfcheck = [];
      for (const p of scPids) if (!(await aliveWps(p))) staleInSelfcheck.push(p);
      const notAttached = scPids.filter((p) => !staleInSelfcheck.includes(p) && !out.attachedWps.includes(p));
      if (!isStandby) {
        if (staleInSelfcheck.length) warnings.push(`selfcheck.pids contains dead pid(s) ${staleInSelfcheck.join(",")} (runner self-check not converged; upgrade-masked failures possible)`);
        if (notAttached.length) warnings.push(`selfcheck.pids not in attachedWps: ${notAttached.join(",")} (inconsistent hook state)`);
      }
      out.consistency = {
        selfcheckPids: scPids,
        attachedWps: out.attachedWps,
        staleInSelfcheck, notAttached,
        consistent: isStandby ? true : (staleInSelfcheck.length === 0 && notAttached.length === 0),
        standby: isStandby,
        stalePids: Array.isArray(sc.stalePids) ? sc.stalePids : [],
      };
    } catch (e) {
      out.selfcheck = { parseError: String(e && e.message) };
      warnings.push("selfcheck.json unreadable");
    }
  } else {
    out.selfcheck = null;
    if (!isStandby) warnings.push("selfcheck.json missing (runner has not completed startup self-check yet)");
  }
  out.warnings = warnings;
  return sendJson(res, 200, out);
}

function redactUrl(u) {
  return String(u || "").replace(/([?&](?:wps_sid|sid|token)=)[^&]*/gi, "$1<redacted>");
}

async function readJson(req) {
  // stage25：WPS 流量记录器会 tee 一份 body 到 req.__tee，
  // 这里优先读 tee，保证「记录」与「业务处理」都能拿到完整 body。
  const src = req.__tee || req;
  const chunks = [];
  for await (const chunk of src) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

/** 容错版：宿主原生路径可能发送 AESGCM 加密体（x-encryption-algorithm），不是 JSON → 返回 {}。 */
async function readJsonSafe(req) {
  try {
    return await readJson(req);
  } catch {
    return {};
  }
}

async function readBuffer(req) {
  const chunks = [];
  for await (const c of (req.__tee || req)) chunks.push(c);
  return Buffer.concat(chunks);
}

async function readText(req) {
  return (await readBuffer(req)).toString("utf8");
}

/* ---------- WPS AI completions/compose 兼容端点（阶段 1 换脑用） ----------
 * WPS 前端（kwpsblankgenerate）POST /aigc/completions/compose?request_id=...
 * 响应消费逻辑（entry.js function ss）：
 *   const r = e; const o = r.data ?? r;
 *   const i = o.message_data?.content?.full;   // string => 显示文本
 */
const COMPOSE_LOG = process.env.DSH_COMPOSE_SAMPLES || fileURLToPath(new URL("../hook/compose_samples.jsonl", import.meta.url));

function extractComposePrompt(body) {
  try {
    const si = body?.session_info || {};
    const msg = si.message || {};
    const refs = Array.isArray(si.refs) ? si.refs : [];
    const refTexts = refs.map((r) => r?.attrs?.text_content || "").filter((t) => t && t.length);
    return {
      prompt: String(msg.content || ""),
      contentType: String(msg.content_type || ""),
      attrType: String(si.attr?.type || ""),
      sessionId: String(si.session_id || ""),
      msgId: String(si.attr?.metadata?.msg_id || ""),
      tagId: String(si.attr?.metadata?.tag_id || ""),
      refTexts,
      systemPrompt: body?.system_prompt || null,
      businessInfo: body?.business_info || null,
      stream: Boolean(body?.stream)
    };
  } catch {
    return { prompt: "", refTexts: [], stream: false };
  }
}

function buildComposeMessages(info, composePath = "") {
  const sp = info.systemPrompt || {};
  const spId = String(sp.id || "").trim();
  const pr = sp?.attrs?.prompt_replace && typeof sp.attrs.prompt_replace === "object" ? sp.attrs.prompt_replace : {};
  const intentCode = String(info.businessInfo?.billing_info?.intention_code || "").trim();

  // 1) Excel =WPSAI.* 自定义函数（=WPSAI.TRANSLATE / =WPSAI / =WPSAI.EXTRACT / =WPSAI.CLASSIFY 等）
  if (spId.startsWith("wpsai_functioncode_") || intentCode.startsWith("wps_et_aifunction_")) {
    const dataObj = pr.data;
    let srcText = "";
    if (dataObj && typeof dataObj === "object") {
      srcText = Object.values(dataObj).map((v) => String(v ?? "")).filter(Boolean).join("\n");
    } else if (typeof dataObj === "string") {
      srcText = dataObj;
    }
    if (!srcText) srcText = String(info.prompt || info.refTexts.join("\n") || "").trim();
    const task = String(pr.task || pr.target_lang || pr.prompt || "").trim();
    const isTranslate = spId.includes("translate") || intentCode.includes("translate");
    const isExtract = spId.includes("extract") || intentCode.includes("extract");
    const isClassify = spId.includes("classify") || intentCode.includes("classify");
    const isSummarize = spId.includes("summarize") || intentCode.includes("summarize");

    let sys = "你是 WPS 表格 AI 函数求值引擎。你必须直接输出填入 Excel 单元格的最终结果文本本身，严禁输出任何解释、前缀、编号、引号或 Markdown 标记。";
    let usr = "";
    if (isTranslate) {
      const targetLang = task || (/[\u4e00-\u9fff]/.test(srcText) ? "英文" : "中文");
      sys = `你是专业中英互译引擎。请将输入文本准确翻译为${targetLang}。只输出最自然准确的一行译文，严禁输出备选译法、括号注释、解释或换行。`;
      usr = srcText || "Hello";
    } else if (isExtract) {
      usr = `请从以下文本中按要求提取信息。\n要求：${task || "提取核心实体或关键值"}\n文本：${srcText}`;
    } else if (isClassify) {
      usr = `请对以下文本进行分类，只输出最匹配的一个类别名称。\n分类要求/候选：${task || "自动归类"}\n文本：${srcText}`;
    } else if (isSummarize) {
      usr = `请用一句话极简概括以下文本（不超过 30 字）。\n文本：${srcText}`;
    } else {
      usr = task ? `任务要求：${task}\n输入内容：${srcText}` : (srcText || "请给出简短结果");
    }
    return [
      { role: "system", content: sys },
      { role: "user", content: usr }
    ];
  }

  // 2) PPT 演讲备注 — 页面类型判断（ppt_note_type）
  if (spId === "ppt_note_type") {
    const pageText = String(pr.text || info.prompt || "").trim();
    return [
      {
        role: "system",
        content: "你是 PPT 页面分类器。根据给定幻灯片文本判断其页面类型，仅输出以下英文枚举之一：startpage、catalogpage、transitionpage、contentpage、endpage。不要输出任何其他字符。"
      },
      { role: "user", content: pageText || "封面标题" }
    ];
  }

  // 3) PPT 演讲备注 — 单页/全文演讲稿生成（wpp_ppt_single_note / ppt_note_* / wps-wpp/generate_speech）
  if (spId.includes("wpp_ppt_") || spId.includes("ppt_note_") || composePath.includes("generate_speech")) {
    const specify = String(pr.specify || pr.text || info.prompt || "").trim();
    const allContent = String(pr.all || "").trim().slice(0, 3000);
    const space = String(pr.space || "中篇幅").trim();
    const style = String(pr.style || "通用").trim();
    const lang = String(pr.language || "中文").trim();
    const lengthHint = /短|简|short/i.test(space) ? "80~150 字" : (/长|详|long/i.test(space) ? "250~400 字" : "150~260 字");
    return [
      {
        role: "system",
        content: `你是资深演示文稿演讲稿撰写助手。你的唯一任务是把【当前幻灯片】的要点扩写成一段自然流畅、口语化、演讲者可直接照读的${lang}演讲备注（风格：${style}，篇幅：约 ${lengthHint}）。严禁做错别字校对、严禁复述或修改原文、严禁输出标题符号或任何解释性前言，直接输出第一人称演讲正文。`
      },
      {
        role: "user",
        content: [
          specify ? `【当前幻灯片内容（请针对本页撰写演讲词）】\n${specify}` : "【当前幻灯片内容】\n请生成开场演讲备注",
          allContent ? `【整份PPT背景参考（仅供了解上下文，勿逐页复述或校对）】\n${allContent}` : ""
        ].filter(Boolean).join("\n\n")
      }
    ];
  }

  const prompt = info.prompt || info.refTexts.join("\n") || "写一段简短的文字。";
  const messages = [];
  if (sp.prompt_type) {
    messages.push({ role: "system", content: `你是 WPS AI 写作助手（场景: ${sp.prompt_type}）。请直接输出高质量中文正文，不要输出多余说明。` });
  }
  messages.push({ role: "user", content: prompt });
  return messages;
}

async function apiWpsCompose(req, res) {
  const rawText = await readText(req);
  let raw = {};
  let encCtx = null;
  if (rawText && req.headers["x-encryption-algorithm"]) {
    try {
      const dec = await decryptRequest(req, rawText);
      if (dec?.body) {
        raw = dec.body;
        encCtx = dec.ctx;
      }
    } catch { /* fallback to plaintext below */ }
  }
  if (!encCtx && rawText) {
    try { raw = JSON.parse(rawText); } catch { raw = {}; }
  }
  const info = extractComposePrompt(raw);
  // 原始样本落盘（仅本地，用于响应格式核对；不外传）
  try {
    await mkdir(dirname(COMPOSE_LOG), { recursive: true });
    await appendFile(COMPOSE_LOG, JSON.stringify({ at: new Date().toISOString(), url: req.url, body: raw }) + "\n", "utf8");
  } catch { /* 日志失败不影响主流程 */ }

  const composePath = new URL(req.url || "/aigc/completions/compose", "http://localhost").pathname;
  const messages = buildComposeMessages(info, composePath);

  let reply = "";
  try {
    // 默认用 selectedModel（与热重载 modelProfiles.api 同源）；?profile=<name> 可切换档案
    const profileName = new URL(req.url, "http://localhost").searchParams.get("profile");
    const model = selectedModel({ modelProfile: profileName || process.env.DSH_COWORK_MODEL_PROFILE || "api" });
    const plan = await callModelLogged(composePath, { ...config, model }, messages, { rawText: true });
    reply = String(plan.reply || "").trim();
    // Excel =WPSAI.* 函数结果清理首尾引号与 Markdown 代码块围栏，并按 etmain.dll onChatSessionComposeResult
    // 期望的 ```json\n{"0":"..."}\n``` 键值映射格式封装回传
    const spId = String(info.systemPrompt?.id || "");
    const intentCode = String(info.businessInfo?.billing_info?.intention_code || "");
    if (spId.startsWith("wpsai_functioncode_") || intentCode.startsWith("wps_et_aifunction_")) {
      reply = reply.replace(/^```[a-zA-Z]*\s*\r?\n?/, "").replace(/\r?\n?```\s*$/, "").trim();
      if ((reply.startsWith('"') && reply.endsWith('"')) || (reply.startsWith("“") && reply.endsWith("”"))) {
        reply = reply.slice(1, -1).trim();
      }
      const isTranslateFn = spId.includes("translate") || intentCode.includes("translate");
      const dataObj = info.systemPrompt?.attrs?.prompt_replace?.data;
      const keys = (dataObj && typeof dataObj === "object" && !Array.isArray(dataObj))
        ? Object.keys(dataObj)
        : ["0"];
      if (isTranslateFn && keys.length === 1 && reply.includes("\n")) {
        const firstLine = reply
          .split(/\r?\n/)
          .map((l) => l.replace(/^[-*•\d.、\s]+/, "").replace(/^\*\*|\*\*$/g, "").trim())
          .find((l) => l.length > 0 && !/^(?:译文|翻译|备选|注|说明)[:：]?$/i.test(l));
        if (firstLine) {
          reply = firstLine.replace(/^(?:译文|翻译)[:：]\s*/i, "").trim();
        }
      }
      let mapObj = null;
      try {
        const parsed = JSON.parse(reply);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && keys.some((k) => k in parsed)) {
          mapObj = {};
          for (const k of keys) mapObj[k] = String(parsed[k] ?? "");
        }
      } catch { /* wrap plain text below */ }
      if (!mapObj) {
        mapObj = {};
        if (keys.length === 1) {
          mapObj[keys[0]] = reply;
        } else {
          const lines = reply.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          keys.forEach((k, i) => { mapObj[k] = lines[i] ?? reply; });
        }
      }
      reply = "```json\n" + JSON.stringify(mapObj) + "\n```";
    } else if (
      spId.includes("ppt_note_") ||
      spId.includes("wpp_ppt_single_note") ||
      spId.includes("wpp_ppt_note_") ||
      intentCode === "wps_wpp_generate_speech" ||
      composePath.includes("/generate_speech")
    ) {
      // kwppcopilot generateNote.chunk.js 依赖 <output>...</output> 标记提取演讲稿正文
      if (!reply.includes("<output>")) {
        reply = `<output>${reply}</output>`;
      }
    }
    recordLastReply(reply, "compose");
  } catch (error) {
    // 本地模型不可用：返回占位文本，避免 WPS 界面报错
    reply = `[本地网关] 模型调用失败：${error.message}（compose 端点已接通，请检查 gateway/config.json 模型配置）`;
  }

  const sessionId = info.sessionId || `compose-${Date.now()}`;
  const msgId = info.msgId || `compose-msg-${Date.now()}`;
  const reqId = new URL(req.url, "http://localhost").searchParams.get("request_id") || "";
  const payload = {
    code: 0,
    result: "success",
    msg: "",
    message: "success",
    data: {
      stream_status: "done",
      session_data: { session_id: sessionId },
      message_data: {
        id: msgId,
        role: "assistant",
        content: { delta: reply, full: reply, content_type: "other" },
        msg_finished: true
      },
      msg_id: msgId,
      session_id: sessionId,
      request_id: reqId
    }
  };

  const wantStream = info.stream === true || String(req.headers.accept || "").includes("text/event-stream");
  if (wantStream) {
    const chunkPayload = {
      ...payload,
      data: {
        ...payload.data,
        stream_status: "generating",
        message_data: {
          ...payload.data.message_data,
          content: { delta: reply, full: reply, content_type: "other" },
          msg_finished: false
        }
      }
    };
    const donePayload = {
      ...payload,
      data: {
        ...payload.data,
        stream_status: "done",
        message_data: {
          ...payload.data.message_data,
          content: { delta: "", full: reply, content_type: "other" },
          msg_finished: true
        }
      }
    };
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "access-control-allow-origin": "*"
    });
    res.write(`data: ${JSON.stringify(chunkPayload)}\n\n`);
    res.write(`data: ${JSON.stringify(donePayload)}\n\n`);
    return res.end();
  }

  if (encCtx) {
    const encData = encryptResponse(JSON.stringify(payload.data), encCtx);
    if (encData) {
      const out = JSON.stringify({ code: 0, result: "ok", msg: "", data: encData });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" });
      return res.end(out);
    }
  }
  return sendJson(res, 200, payload);
}

/* ---------- stage64: 本地 AI 文档脑图生成端点（W-15 Word / F-10 PDF 共用） ---------- */
function normalizeMindmapNode(node, depth = 0) {
  if (!node || depth > 5) return null;
  if (typeof node === "string") {
    const t = node.trim();
    return t ? { title: t.slice(0, 120), children: [] } : null;
  }
  const title = String(node.title || node.text || node.name || node.topic || "").trim().slice(0, 120);
  if (!title) return null;
  const rawChildren = Array.isArray(node.children) ? node.children : (Array.isArray(node.nodes) ? node.nodes : []);
  const children = rawChildren.map((c) => normalizeMindmapNode(c, depth + 1)).filter(Boolean);
  return { title, children };
}

function parseMindmapTree(rawReply, fallbackTitle = "文档脑图") {
  const s = String(rawReply || "").trim();
  const fenced = s.match(/```(?:json)?\s*\r?\n?([\s\S]*?)```/i);
  const cand = fenced ? fenced[1].trim() : s;
  const start = cand.indexOf("{");
  const end = cand.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cand.slice(start, end + 1));
      const root = normalizeMindmapNode(parsed.root || parsed.tree || parsed);
      if (root && root.children.length > 0) return root;
    } catch { /* fallback to markdown outline parser */ }
  }
  // Markdown 标题 / 列表树兜底解析
  const lines = s.split(/\r?\n/).map((l) => l.replace(/\t/g, "  ")).filter((l) => l.trim());
  const root = { title: fallbackTitle, children: [] };
  let curL1 = null;
  let curL2 = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#\s+/.test(trimmed)) {
      root.title = trimmed.replace(/^#\s+/, "").trim().slice(0, 120) || root.title;
    } else if (/^##\s+/.test(trimmed)) {
      curL1 = { title: trimmed.replace(/^##\s+/, "").trim().slice(0, 120), children: [] };
      curL2 = null;
      if (curL1.title) root.children.push(curL1);
    } else if (/^###\s+/.test(trimmed)) {
      curL2 = { title: trimmed.replace(/^###\s+/, "").trim().slice(0, 120), children: [] };
      if (!curL1) { curL1 = { title: "核心内容", children: [] }; root.children.push(curL1); }
      if (curL2.title) curL1.children.push(curL2);
    } else if (/^[-*+•]\s+/.test(trimmed) || /^\d+[.、]\s+/.test(trimmed)) {
      const indent = line.length - line.trimStart().length;
      const text = trimmed.replace(/^(?:[-*+•]|\d+[.、])\s+/, "").trim().slice(0, 120);
      if (!text) continue;
      if (indent < 2 && !curL1) {
        curL1 = { title: text, children: [] };
        root.children.push(curL1);
      } else if (indent < 2) {
        curL2 = { title: text, children: [] };
        curL1.children.push(curL2);
      } else {
        const parent = curL2 || curL1 || root;
        parent.children.push({ title: text, children: [] });
      }
    }
  }
  if (!root.children.length) {
    root.children.push({ title: s.slice(0, 80) || "暂无可解析内容", children: [] });
  }
  return root;
}

function mindmapTreeToMarkdown(node, level = 0) {
  if (!node) return "";
  const prefix = level === 0 ? "# " : (level === 1 ? "## " : `${"  ".repeat(Math.max(0, level - 2))}- `);
  const lines = [`${prefix}${node.title}`];
  for (const child of node.children || []) {
    lines.push(mindmapTreeToMarkdown(child, level + 1));
  }
  return lines.join("\n");
}

function countMindmapNodes(node) {
  if (!node) return 0;
  return 1 + (node.children || []).reduce((acc, c) => acc + countMindmapNodes(c), 0);
}

function extractPdfTextLocal(filePath) {
  return new Promise((resolve) => {
    const pyCode = [
      "import sys",
      "try:",
      "    import pymupdf as fitz",
      "except Exception:",
      "    import fitz",
      "doc = fitz.open(sys.argv[1])",
      "out = []",
      "for i in range(min(len(doc), 30)):",
      "    out.append(doc[i].get_text() or '')",
      "sys.stdout.write('\\n'.join(out).strip()[:12000])"
    ].join("\n");
    execFile("python", ["-c", pyCode, filePath], { timeout: 10000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } }, (err, stdout) => {
      if (err) return resolve("");
      resolve(String(stdout || "").trim());
    });
  });
}

function isEmptyJsonNoise(txt) {
  const t = String(txt || "").trim();
  if (!t) return true;
  if (/^(?:\{\}|\[\]|null|undefined)$/i.test(t)) return true;
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const parsed = JSON.parse(t);
      const strs = [];
      const walk = (v) => {
        if (typeof v === "string") {
          const s = v.trim();
          if (s && !/^(?:ok|success|error|fail|null|undefined)$/i.test(s)) strs.push(s);
        } else if (Array.isArray(v)) {
          for (const item of v) walk(item);
        } else if (v && typeof v === "object") {
          for (const val of Object.values(v)) walk(val);
        }
      };
      walk(parsed);
      if (strs.join("").length < 10) return true;
    } catch { /* not valid json, keep as text */ }
  }
  return false;
}

async function apiMindmapGenerate(req, res) {
  const body = await readJsonSafe(req);
  const appName = String(body.appName || "wps").trim().toLowerCase();
  const depth = String(body.depth || "深入").trim();
  const language = String(body.language || "中文").trim();
  const scope = String(body.scope || "全文生成").trim();
  const titleHint = String(body.title || "").trim();
  const docPath = String(body.docPath || "").trim();
  let docText = String(body.docText || body.content || body.text || "").trim();
  if (isEmptyJsonNoise(docText)) docText = "";
  let source = "inline";
  if (docText.length < 20 && docPath && /\.(?:docx|pdf|txt|md)$/i.test(docPath)) {
    try {
      const st = await stat(docPath);
      if (st.isFile() && st.size > 0 && st.size <= 20 * 1024 * 1024) {
        const buf = await readFile(docPath);
        const ext = extname(docPath).toLowerCase();
        let extracted = ext === ".txt" || ext === ".md"
          ? buf.toString("utf8").trim()
          : String(extractTextFromUploadedPayload(buf, "", ext) || "").trim();
        if (!extracted && ext === ".pdf") {
          extracted = await extractPdfTextLocal(docPath);
        }
        if (extracted.length > docText.length) {
          docText = extracted;
          source = "local-file";
        }
      }
    } catch { /* fallback to uploaded-doc */ }
  }
  if (docText.length < 20) {
    const latestDoc = getLatestUploadedDocEntry(30 * 60 * 1000, 12000);
    if (latestDoc?.text && latestDoc.text.trim().length > docText.length) {
      docText = latestDoc.text.trim();
      source = "uploaded-doc";
    }
  }
  if (docText.length < 10) {
    return sendJson(res, 200, {
      ok: false,
      error: "未能提取到当前文档正文，请先在文档中添加内容或触发一次全文总结后再生成脑图。"
    });
  }
  const branchRule = /精简|简要|brief/i.test(depth)
    ? "3~4 个一级分支，每个一级分支下 2~3 个二级节点"
    : "3~6 个一级分支，每个一级分支下 2~4 个二级节点，必要时展开三级要点";
  const langRule = /英|en/i.test(language) ? "English" : "简体中文";
  const messages = [
    {
      role: "system",
      content: [
        `你是专业文档结构化思维导图生成器。请基于给定文档正文，用${langRule}提炼出一棵层次清晰的思维导图，严格输出合法 JSON（不要输出任何 Markdown 围栏、前言或后记）：`,
        '{"title":"中心主题（不超过24字）","children":[{"title":"一级分支1","children":[{"title":"二级要点1","children":[]},{"title":"二级要点2","children":[]}]}]}',
        `要求：${branchRule}；每个节点标题精炼准确（6~24字），忠实反映原文核心事实与关键指标，严禁照抄原文大段文字。`
      ].join("\n")
    },
    {
      role: "user",
      content: [
        `请根据以下文档内容，用${langRule}生成结构化思维导图（${branchRule}），严格按以下 JSON 格式输出，不要复述原文，不要加解释：`,
        '{"title":"中心主题","children":[{"title":"一级分支","children":[{"title":"二级要点","children":[]}]}]}',
        titleHint ? `文档标题：${titleHint}` : "",
        `生成范围：${scope}`,
        `【文档正文开始】\n${docText.slice(0, 8000)}\n【文档正文结束】`
      ].filter(Boolean).join("\n\n")
    }
  ];
  try {
    const model = selectedModel({ modelProfile: process.env.DSH_COWORK_MODEL_PROFILE || "api" });
    const plan = await callModelLogged("/api/mindmap/generate", { ...config, model }, messages, { rawText: true });
    const rawReply = String(plan?.reply || "").trim();
    const tree = parseMindmapTree(rawReply, titleHint || "文档思维导图");
    const markdown = mindmapTreeToMarkdown(tree, 0);
    const nodeCount = countMindmapNodes(tree);
    recordLastReply(markdown, "mindmap");
    console.log(`[mindmap] ok app=${appName} source=${source} docLen=${docText.length} nodes=${nodeCount}`);
    return sendJson(res, 200, {
      ok: true,
      model: String(model?.name || "local-model"),
      appName,
      source,
      sourceLen: docText.length,
      nodeCount,
      tree,
      markdown
    });
  } catch (error) {
    return sendJson(res, 200, {
      ok: false,
      error: `本地模型生成脑图失败：${error.message}`
    });
  }
}

function event(res, type, data) {
  res.write(`event: ${type}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function kindOf(app) {
  return APP_KIND[app] || (app === "excel" ? "excel" : app === "ppt" ? "ppt" : "word");
}

async function serveStatic(req, res, pathname) {
  const match = pathname.match(/^\/addins\/(wps|et|wpp)\/(.+)$/);
  if (!match) {
    sendJson(res, 404, { error: "not found" });
    return;
  }

  const [, app, rest] = match;
  const safe = normalize(rest).replace(/^(\.\.[/\\])+/, "");
  const file = join(ROOT, "addins", app, safe);
  if (!file.startsWith(join(ROOT, "addins", app))) {
    sendJson(res, 403, { error: "forbidden" });
    return;
  }

  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: "file not found", file: rest });
  }
}

async function apiStatus(res) {
  try {
    const status = await helper.call("status", {}, 15000);
    sendJson(res, 200, { ok: true, suite, status });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message });
  }
}

async function apiOffice(req, res) {
  try {
    const body = await readJson(req);
    const cmd = String(body.command || body.cmd || "");
    if (!cmd) throw new Error("缺少 command");
    const args = { ...(body.args || {}), suite: body.args?.suite || suite };
    const result = await helper.call(cmd, args, body.timeoutMs || 60000);
    sendJson(res, 200, { ok: true, result });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message, code: error.code });
  }
}

function systemPrompt(app, status) {
  const kind = kindOf(app);
  const ops = {
    word: "insert_paragraphs, set_text, replace_text, format_text, insert_table, set_cell, insert_image, page_setup, page_numbers, header, insert_toc, style_format, insert_footnote",
    excel: "write_range, format_range, autofit, insert_rows, delete_rows, add_sheet, rename_sheet, delete_sheet, add_chart",
    ppt: "theme, slide, add_slide, set_text, add_textbox, add_image, add_smartart, add_table, add_shape, set_layout, set_background, set_notes"
  }[kind];

  return [
    "你是嵌在 WPS 里的 DSH 本地 AI。你可以读写当前打开的文档，但必须通过工具完成。",
    "只返回 JSON，不要返回 Markdown 代码块。格式：",
    '{"reply":"给用户看的中文回复","ops":[{"op":"..."}],"save":false}',
    `当前应用：${app}（内部 app 值：${kind}）。`,
    `可用 office_edit 操作：${ops}。`,
    "如果用户只是聊天，ops 返回空数组。",
    "如果需要修改文档，把修改操作按顺序放进 ops；不要直接改文件。",
    "不要猜测未知字段；不确定操作名称时，先只回复说明。",
    "当前 WPS 状态：",
    JSON.stringify(status).slice(0, 6000)
  ].join("\n");
}

async function apiChat(req, res) {
  const body = await readJson(req);
  const app = ["wps", "et", "wpp"].includes(body.app) ? body.app : "wps";
  const prompt = String(body.prompt || "").trim();
  const doc = body.doc ? String(body.doc) : undefined;
  const sessionId = body.sessionId ? String(body.sessionId) : "default";

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive"
  });

  const runId = `run-${Date.now()}`;
  event(res, "run.started", { runId, app, prompt });

  try {
    if (!prompt) throw new Error("prompt 不能为空");

    let status = null;
    try {
      status = await helper.call("status", {}, 15000);
    } catch (error) {
      event(res, "log", { text: `status 读取失败：${error.message}` });
    }

    const history = await readHistory(app, sessionId, 30);
    const messages = [
      { role: "system", content: systemPrompt(app, status) },
      ...history,
      { role: "user", content: prompt }
    ];

    const model = selectedModel(body);
    event(res, "tool.requested", { name: "model.chat", input: { model: model.name || "echo", profile: body.modelProfile || "dsh" } });
    const plan = await callModelLogged("/api/chat", { ...config, model }, messages);
    event(res, "tool.result", { name: "model.chat", status: "success" });

    const ops = Array.isArray(plan.ops) ? plan.ops : [];
    if (ops.length > 0 && !config.allowWrite) {
      throw new Error("网关已关闭写入：config.json 的 allowWrite 为 false");
    }

    if (ops.length > 0) {
      event(res, "tool.requested", { name: "office_edit", input: { app: kindOf(app), doc, ops } });
      const editResult = await helper.call("edit", {
        app: kindOf(app),
        ...(doc ? { doc } : {}),
        suite,
        ops,
        follow: true,
        typing: false,
        card: false,
        silent: false
      }, 180000);
      event(res, "tool.result", { name: "office_edit", status: "success", result: editResult });
    }

    if (plan.save === true) {
      event(res, "tool.requested", { name: "office_save", input: { app: kindOf(app), doc } });
      const saveResult = await helper.call("save", {
        app: kindOf(app),
        ...(doc ? { doc } : {}),
        suite
      }, 120000);
      event(res, "tool.result", { name: "office_save", status: "success", result: saveResult });
    }

    const reply = String(plan.reply || "已完成。");
    recordLastReply(reply, "chat");
    await appendHistory(app, sessionId, [
      { role: "user", content: prompt },
      { role: "assistant", content: reply }
    ]);
    for (const piece of reply.match(/[\s\S]{1,24}/g) || []) {
      event(res, "block.delta", { textDelta: piece });
    }

    event(res, "run.completed", { runId, status: "completed" });
  } catch (error) {
    event(res, "run.failed", { runId, error: error.message, code: error.code });
  } finally {
    res.end();
  }
}


const DIAG_PATH = fileURLToPath(new URL("../.cache/diag.json", import.meta.url));

async function apiDiag(req, res) {
  try {
    if (req.method === "POST") {
      const body = await readJson(req);
      const record = { ...body, receivedAt: new Date().toISOString() };
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(fileURLToPath(new URL("../.cache", import.meta.url)), { recursive: true });
      await writeFile(DIAG_PATH, JSON.stringify(record, null, 2), "utf8");
      console.log("[diag] Extention=" + record.hasExtention + " commonAIKeys=" + JSON.stringify(record.commonAIKeys || []));
      return sendJson(res, 200, { ok: true });
    }
    const { readFile: rf } = await import("node:fs/promises");
    try {
      const data = JSON.parse(await rf(DIAG_PATH, "utf8"));
      return sendJson(res, 200, { ok: true, diag: data });
    } catch {
      return sendJson(res, 200, { ok: true, diag: null });
    }
  } catch (error) {
    res.__dshErrorSummary = String(error?.message || error).slice(0, 160);
    return sendJson(res, 500, { ok: false, error: error.message });
  }
}


// ---------- WPS AI Bridge（加载项 Extention.CommonAI 桥） ----------
const bridgeState = {
  tasks: [],
  waiters: [],
  results: new Map(),
  lastPollAt: 0,
  lastResultAt: 0
};

function bridgeOnline() {
  return Date.now() - bridgeState.lastPollAt < 60000;
}

function bridgePoll(res, waitMs) {
  bridgeState.lastPollAt = Date.now();
  if (bridgeState.tasks.length > 0) {
    return sendJson(res, 200, { ok: true, task: bridgeState.tasks.shift() });
  }
  let done = false;
  const waiter = (task) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    sendJson(res, 200, { ok: true, task });
  };
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    bridgeState.waiters = bridgeState.waiters.filter((w) => w !== waiter);
    sendJson(res, 200, { ok: true, task: null });
  }, Math.max(1000, Math.min(Number(waitMs || 25000), 30000)));
  bridgeState.waiters.push(waiter);
}

async function apiBridgeChat(req, res) {
  const body = await readJson(req);
  const prompt = String(body.prompt || "").trim();
  if (!prompt) return sendJson(res, 400, { ok: false, error: "prompt 不能为空" });
  if (!bridgeOnline()) {
    return sendJson(res, 503, { ok: false, error: "extention_bridge_offline", hint: "WPS 加载项页面尚未连接：请重启 WPS 并打开 DSH AI 面板" });
  }
  const id = `bridge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = Math.max(5000, Number(body.timeoutMs || 120000));
  const task = { id, prompt, app: body.app || "wps", createdAt: Date.now() };
  const resultPromise = new Promise((resolve) => {
    bridgeState.results.set(id, resolve);
    setTimeout(() => {
      if (bridgeState.results.has(id)) {
        bridgeState.results.delete(id);
        resolve({ ok: false, error: "wps_ai_bridge_timeout" });
      }
    }, timeoutMs);
  });
  const waiter = bridgeState.waiters.shift();
  if (waiter) waiter(task); else bridgeState.tasks.push(task);
  const result = await resultPromise;
  if (result.ok) return sendJson(res, 200, { ok: true, id, text: result.text || "", raw: result.raw });
  return sendJson(res, 504, { ok: false, id, error: result.error || "wps_ai_bridge_failed" });
}

async function apiBridgeResult(req, res) {
  const body = await readJson(req);
  bridgeState.lastResultAt = Date.now();
  const resolver = bridgeState.results.get(body.id);
  if (!resolver) return sendJson(res, 404, { ok: false, error: "unknown task id" });
  bridgeState.results.delete(body.id);
  resolver({ ok: body.ok !== false, text: String(body.text || ""), error: body.error ? String(body.error) : "", raw: body.raw });
  return sendJson(res, 200, { ok: true });
}

// ---------- WPS 灵犀 Cowork 通道 ----------
const LINGXI_BASE = "https://lingxi.kdocs.cn";
const LINGXI_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36";
const LINGXI_CRED_PATH = fileURLToPath(new URL("./lingxi-credential.json", import.meta.url));

async function getLingxiSid() {
  if (process.env.WPS_SID) return process.env.WPS_SID.trim();
  try {
    const raw = await readFile(LINGXI_CRED_PATH, "utf8");
    const j = JSON.parse(raw);
    if (j.wps_sid) return String(j.wps_sid).trim();
  } catch {}
  return "";
}

function lingxiHeaders(sid) {
  return {
    Cookie: `wps_sid=${sid}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": LINGXI_UA,
    Origin: LINGXI_BASE,
    Referer: `${LINGXI_BASE}/`
  };
}

async function lingxiFetch(path, options = {}) {
  const sid = await getLingxiSid();
  if (!sid) {
    const err = new Error("lingxi_sid_missing");
    err.code = "lingxi_sid_missing";
    throw err;
  }
  return fetch(LINGXI_BASE + path, { ...options, headers: { ...lingxiHeaders(sid), ...(options.headers || {}) } });
}

const BAR_LEASE_TTL_MS = 4500;
const barLeases = new Map();

function pickBarLeader(now) {
  for (const [k, v] of barLeases.entries()) {
    if (!v || now - v.at > BAR_LEASE_TTL_MS) barLeases.delete(k);
  }
  let leader = null;
  for (const entry of barLeases.values()) {
    if (!leader) {
      leader = entry;
      continue;
    }
    if (entry.priority !== leader.priority) {
      if (entry.priority > leader.priority) leader = entry;
      continue;
    }
    if (entry.focusAt !== leader.focusAt) {
      if (entry.focusAt > leader.focusAt) leader = entry;
      continue;
    }
    if (entry.id < leader.id) leader = entry;
  }
  return leader ? leader.id : "";
}

async function apiUiBarLease(req, res) {
  let body = {};
  try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: "invalid json" }); }
  const id = String(body?.id || "").trim().slice(0, 80);
  if (!id) return sendJson(res, 400, { ok: false, error: "id required" });
  const now = Date.now();
  const action = String(body?.action || "claim").trim().toLowerCase();
  if (action === "release") {
    barLeases.delete(id);
    const leaderId = pickBarLeader(now);
    return sendJson(res, 200, { ok: true, isLeader: false, leaderId, activeCount: barLeases.size });
  }
  const prev = barLeases.get(id);
  const priority = Number.isFinite(Number(body?.priority)) ? Number(body.priority) : 50;
  const focused = Boolean(body?.focused);
  barLeases.set(id, {
    id,
    role: String(body?.role || "panel").slice(0, 40),
    priority,
    at: now,
    focusAt: focused ? now : (prev?.focusAt || now)
  });
  const leaderId = pickBarLeader(now);
  return sendJson(res, 200, {
    ok: true,
    isLeader: leaderId === id,
    leaderId,
    activeCount: barLeases.size
  });
}

function sanitizeLingxiContext(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (/<(?:!doctype|html|body|style|script|div|p|h[1-6]|span)\b/i.test(s) || /data-id\s*=/i.test(s)) {
    s = s
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, " ")
      .trim();
  }
  return s;
}

function isGarbledLingxiText(raw) {
  const s = String(raw || "").trim();
  if (!s) return true;
  if (/--kd-|\.kd-stroke-width|\.kd-color-icon|stroke-width\s*:\s*var\(|fill\s*:\s*var\(--kd-/i.test(s)) return true;
  if (/^\s*```(?:css|html)\b[\s\S]*(?:\.kd-|--kd-|<body|data-id=)/i.test(s)) return true;
  if (/^\s*<(?:!doctype|html|body|style|script)\b/i.test(s) && /data-id\s*=/i.test(s)) return true;
  const cssRules = s.match(/\.[a-z0-9_-]+\s*\{[^}]{4,}\}/gi);
  if (cssRules && cssRules.length >= 2) return true;
  return false;
}

async function apiLingxiLocalChat(req, res) {
  let body = {};
  try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: "请求体必须是合法 JSON" }); }
  const rawPrompt = String(body?.prompt || "").trim();
  if (!rawPrompt) return sendJson(res, 400, { ok: false, error: "prompt 不能为空" });
  const etEntry = getLatestEtTableEntry(10 * 60 * 1000);
  const docEntry = getLatestUploadedDocEntry(10 * 60 * 1000, 12000);
  const etTable = sanitizeLingxiContext(etEntry?.text || "");
  const docText = sanitizeLingxiContext(docEntry?.text || getLatestUploadedPdfText(10 * 60 * 1000));
  const promptGarbled = isGarbledLingxiText(rawPrompt);
  const prompt = promptGarbled
    ? (etTable && (!docText || (etEntry?.updatedAt || 0) >= (docEntry?.at || 0))
        ? "请分析当前表格的核心数据并给出结论"
        : "请解读并总结当前文档的核心内容")
    : rawPrompt;
  const rawHistory = Array.isArray(body?.history) ? body.history : [];
  const historyMsgs = [];
  for (const h of rawHistory.slice(-12)) {
    const role = h?.role === "assistant" ? "assistant" : (h?.role === "user" ? "user" : "");
    const content = sanitizeLingxiContext(h?.content || "").slice(0, 2000);
    if (!role || !content || isGarbledLingxiText(content)) continue;
    historyMsgs.push({ role, content });
  }
  const deepThink = Boolean(body?.deepThink);
  // stage63: 按时间戳仲裁当前活动上下文，避免 Word/PDF 问答混入旧表格数据或反之
  const etTs = Number(etEntry?.updatedAt || 0);
  const docTs = Number(docEntry?.at || 0);
  const useEt = Boolean(etTable) && (!docText || etTs > docTs || /表格|销售额|部门|区域|列|行|单元格|公式|透视|数据表/i.test(prompt));
  const useDoc = Boolean(docText) && (!etTable || docTs >= etTs || /文档|PDF|章节|段落|全文|汇报|标题|上线/i.test(prompt));
  const preview = prompt.replace(/[\r\n\t]+/g, " ").slice(0, 60);
  try {
    console.log(
      `[lingxi-local-chat] promptLen=${rawPrompt.length} garbled=${promptGarbled} src=${String(body?.promptSrc || "-").slice(0, 24)} hist=${historyMsgs.length} deep=${deepThink} preview=${JSON.stringify(preview)} hasEt=${useEt} hasDoc=${useDoc}`
    );
  } catch { /* ignore */ }
  const ctxParts = [];
  if (useEt && etTable) ctxParts.push(`当前 WPS 表格结构与数据：\n${etTable.slice(0, 5000)}`);
  if (useDoc && docText) ctxParts.push(`当前 WPS 文档正文内容${docEntry?.fileName ? `（${docEntry.fileName}）` : ""}：\n${docText.slice(0, 5000)}`);
  const userContent = ctxParts.length
    ? `${ctxParts.join("\n\n")}\n\n用户需求：${prompt}`
    : prompt;
  const messages = [
    {
      role: "system",
      content: deepThink
        ? "你是嵌在 WPS 灵犀面板中的本地 AI 助手（深度思考模式），擅长 Excel 表格解读与数据分析、PDF/Word 文档总结与多轮问答、PPT 大纲创作。请基于给定文档或表格的真实内容，先简要梳理推理依据再给出清晰、结构化的纯中文 Markdown 回答，绝不要输出原始 HTML 或 CSS 代码。"
        : "你是嵌在 WPS 灵犀面板中的本地 AI 助手，擅长 Excel 表格解读与数据分析、PDF/Word 文档总结与多轮问答、PPT 大纲创作。请基于给定文档或表格的真实内容直接用清晰、结构化的纯中文 Markdown 回答用户问题，绝不要输出原始 HTML 或 CSS 代码。"
    },
    ...historyMsgs,
    { role: "user", content: userContent }
  ];
  try {
    const model = selectedModel({ modelProfile: body?.modelProfile || process.env.DSH_COWORK_MODEL_PROFILE || "api" });
    const plan = await callModelLogged("/api/lingxi/local-chat", { ...config, model }, messages, { rawText: true });
    const reply = String(plan?.reply || "").trim() || "已完成分析。";
    recordLastReply(reply, "lingxi-local");
    return sendJson(res, 200, {
      ok: true,
      reply,
      model: String(model?.name || "local-model"),
      hasDocContext: ctxParts.length > 0,
      historyTurns: Math.floor(historyMsgs.length / 2)
    });
  } catch (error) {
    res.__dshErrorSummary = String(error?.message || error).slice(0, 160);
    return sendJson(res, 502, { ok: false, error: String(error?.message || error) });
  }
}

/* ---------- stage66 (W-19): Word「深度思考」开关状态桥接到 lingxi 面板 ----------
 * 原生 Qt Ribbon 开关无可被动观测的状态落点（stage66 实测：注册表/文件/遥测/COM/UIA/网络均无痕迹，
 * 像素分类受 ClearType 次像素与动态布局干扰不可靠）。因此状态经由发布文件
 * hook/deep_think_state.json（由切换脚本在成功切换 Ribbon 开关后写入）发布，
 * lingxi 面板桥接层（config-ui.html embed iframe）每 2s 轮询本端点并以 postMessage
 * 推送到 lingxi 页面，lingxiLocalBridge 在 /api/lingxi/local-chat 请求中携带 deepThink。
 */
const DEEP_THINK_STATE_PATH = join(import.meta.dirname, "..", "hook", "deep_think_state.json");
const DEEP_THINK_STATE_TTL_MS = 6 * 3600 * 1000;
const deepThinkCache = { at: 0, data: { ok: true, wordDeepThink: false, source: "none" }, lastLogged: null, lastPollLog: 0 };

async function readDeepThinkState() {
  const now = Date.now();
  if (now - deepThinkCache.lastPollLog > 10000) {
    deepThinkCache.lastPollLog = now;
    try { console.log(`[wps-deep-think] poll GET (state=${deepThinkCache.data?.wordDeepThink ? 1 : 0})`); } catch { /* ignore */ }
  }
  if (deepThinkCache.data && now - deepThinkCache.at < 1200) return deepThinkCache.data;
  let published = null;
  try {
    const txt = await readFile(DEEP_THINK_STATE_PATH, "utf8");
    const j = JSON.parse(txt);
    if (j && typeof j.on === "boolean" && Number(j.ts) > 0 && now - Number(j.ts) < DEEP_THINK_STATE_TTL_MS) {
      published = { on: j.on, ts: Number(j.ts) };
    }
  } catch { /* no state file yet */ }
  const data = {
    ok: true,
    wordDeepThink: Boolean(published && published.on),
    source: published ? "published" : "none",
    published: published ? { on: published.on, ageMs: now - published.ts } : null
  };
  deepThinkCache.data = data;
  deepThinkCache.at = now;
  if (data.wordDeepThink !== deepThinkCache.lastLogged) {
    deepThinkCache.lastLogged = data.wordDeepThink;
    try { console.log(`[wps-deep-think] word=${data.wordDeepThink ? 1 : 0} source=${data.source}`); } catch { /* ignore */ }
  }
  return data;
}

async function apiWpsDeepThink(req, res) {
  if (req.method === "POST") {
    const body = await readJsonSafe(req);
    const on = Boolean(body?.on);
    await writeFile(DEEP_THINK_STATE_PATH, JSON.stringify({ on, ts: Date.now() }), "utf8");
    deepThinkCache.at = 0;
    try { console.log(`[wps-deep-think] published word=${on ? 1 : 0}`); } catch { /* ignore */ }
    return sendJson(res, 200, { ok: true, wordDeepThink: on });
  }
  const data = await readDeepThinkState();
  return sendJson(res, 200, data);
}

async function apiLingxiChat(req, res) {
  const body = await readJson(req);
  const text = String(body.text || "").trim();
  if (!text) return sendJson(res, 400, { ok: false, error: "text 不能为空" });
  const sid = await getLingxiSid();
  if (!sid) {
    return sendJson(res, 400, {
      ok: false,
      error: "lingxi_sid_missing",
      hint: "在浏览器登录 https://lingxi.wps.cn 后复制 wps_sid，写入 gateway/lingxi-credential.json 或设置环境变量 WPS_SID"
    });
  }
  const timeoutMs = Math.max(10000, Number(body.timeoutMs || 180000));
  try {
    const createResp = await lingxiFetch("/api/aioffice/v1/cowork/sessions", { method: "POST", body: "{}" });
    const createText = await createResp.text();
    if (!createResp.ok) throw new Error(`create session HTTP ${createResp.status}: ${createText.slice(0, 300)}`);
    let createJson = null;
    try { createJson = JSON.parse(createText); } catch {}
    const sessionId = createJson && createJson.data && createJson.data.session_id;
    if (!sessionId) throw new Error("no session_id: " + createText.slice(0, 200));

    const wsUrl = `wss://lingxi.kdocs.cn/api/aioffice/v1/cowork/sessions/${encodeURIComponent(sessionId)}/sandbox/completions/ws`;
    const result = await new Promise((resolve) => {
      let settled = false;
      let reasoning = "";
      let replyText = "";
      const tools = [];
      let credits = null;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch {}
        resolve(value);
      };
      let ws;
      try {
        ws = new WebSocket(wsUrl, { headers: { Cookie: `wps_sid=${sid}`, Origin: LINGXI_BASE, "User-Agent": LINGXI_UA } });
      } catch (e) {
        return finish({ ok: false, error: "websocket_init_failed: " + e.message });
      }
      const timer = setTimeout(() => finish({ ok: false, error: "lingxi_timeout" }), timeoutMs);
      ws.addEventListener("open", () => {
        const agentInput = {
          text,
          files: [],
          refs: [],
          expect_model: body.model || "qwen3.8_flash",
          reasoning_effort: body.reasoningEffort || "low",
          current_mode: "agent",
          permission_mode: "default",
          browser_plugin_enabled: false,
          file_ids: [],
          upload_ids: []
        };
        ws.send(JSON.stringify({
          event: "user.input",
          data: { agent_input: agentInput, headers: { client_type: "pc_web", open_position: "copilotchat_web" } }
        }));
      });
      ws.addEventListener("message", (ev) => {
        let frame = null;
        try { frame = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")); } catch { return; }
        if (!frame || !frame.event) return;
        const d = frame.data || {};
        if (frame.event === "component.content") {
          const delta = d.delta || "";
          if (d.type === "c_text") replyText += delta;
          else if (d.type === "c_reasoning") reasoning += delta;
        } else if (frame.event === "component.end") {
          if (d.type === "c_text" && !replyText && typeof d.full_content === "string") replyText = d.full_content;
          else if (d.type && d.type !== "c_text" && d.type !== "c_reasoning" && d.type !== "c_recommend") {
            tools.push({ type: d.type, full_content: d.full_content });
          }
        } else if (frame.event === "run.end") {
          credits = d.credit_consumed !== undefined ? d.credit_consumed : d.session_credit_consumed;
          finish({ ok: true, sessionId, text: replyText, reasoning, tools, credits });
        } else if (frame.event === "error") {
          finish({ ok: false, error: d.message || d.error || "lingxi_error" });
        }
      });
      ws.addEventListener("error", () => finish({ ok: false, error: "lingxi_websocket_error" }));
      ws.addEventListener("close", () => {
        if (!settled) finish({ ok: true, sessionId, text: replyText, reasoning, tools, credits });
      });
    });
    if (!result.ok) return sendJson(res, 502, result);
    return sendJson(res, 200, result);
  } catch (error) {
    return sendJson(res, 502, { ok: false, error: error.message });
  }
}

async function apiLingxiModels(res) {
  try {
    const resp = await lingxiFetch("/api/aioffice/v1/sessions/plans");
    const text = await resp.text();
    return sendJson(res, resp.ok ? 200 : resp.status, { ok: resp.ok, status: resp.status, data: text.slice(0, 20000) });
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: error.message, code: error.code });
  }
}

async function apiLingxiBalance(res) {
  try {
    const resp = await lingxiFetch("/api/public/v1/credits/balance?credit_type=total");
    const text = await resp.text();
    return sendJson(res, resp.ok ? 200 : resp.status, { ok: resp.ok, status: resp.status, data: text.slice(0, 20000) });
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: error.message, code: error.code });
  }
}


// ---------- OpenAI-compatible 适配层（给只能填 API 的 Agent 用） ----------
async function apiV1Models(res) {
  const profiles = config.modelProfiles || {};
  const list = [
    { id: "api", object: "model", created: 0, owned_by: "local-gateway", label: "自定义 API" },
    { id: "wps-ai", object: "model", created: 0, owned_by: "wps-load-in-bridge", label: "官方 WPS AI（需加载项桥）" },
    { id: "lingxi", object: "model", created: 0, owned_by: "wps-lingxi", label: "WPS 灵犀 Cowork" }
  ];
  for (const [key, value] of Object.entries(profiles)) {
    if (key !== "api") list.push({ id: key, object: "model", created: 0, owned_by: value.provider || "openai-compatible" });
  }
  return sendJson(res, 200, { object: "list", data: list });
}

async function apiV1Chat(req, res) {
  const body = await readJson(req);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find((m) => m && m.role === "user");
  const prompt = lastUser ? (typeof lastUser.content === "string" ? lastUser.content : JSON.stringify(lastUser.content)) : "";
  if (!prompt) return sendJson(res, 400, { error: { message: "messages 中缺少 user 内容", type: "invalid_request_error" } });

  const modelId = String(body.model || "api");
  const id = "chatcmpl-" + Date.now();
  const created = Math.floor(Date.now() / 1000);

  try {
    let reply = "";
    if (modelId === "wps-ai" || modelId === "lingxi") {
      // 通过本地回环调用桥/灵犀端点，复用现有逻辑
      const endpoint = modelId === "wps-ai" ? "/api/ai-bridge/chat" : "/api/lingxi/chat";
      const payload = modelId === "wps-ai" ? { prompt, app: "wps" } : { text: prompt };
      const r = await fetch(`http://${host}:${port}${endpoint}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
      reply = j.text || "";
    } else {
      const model = selectedModel(body);
      const plan = await callModelLogged("/v1/chat/completions", { ...config, model }, messages);
      reply = String(plan.reply || "");
      recordLastReply(reply, "v1-chat");
    }
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
      const chunk = { id, object: "chat.completion.chunk", created, model: modelId, choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null }] };
      res.write("data: " + JSON.stringify(chunk) + "\n\n");
      const done = { id, object: "chat.completion.chunk", created, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
      res.write("data: " + JSON.stringify(done) + "\n\n");
      res.write("data: [DONE]\n\n");
      return res.end();
    }
    return sendJson(res, 200, {
      id, object: "chat.completion", created, model: modelId,
      choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    });
  } catch (error) {
    return sendJson(res, 502, { error: { message: error.message, type: "upstream_error" } });
  }
}

/* ---------- 官方「历史会话」侧栏 V5 端点（stage29 / 阶段 6，闭合验收 #9） ----------
 * 为什么走我们网关：kwebaihistorysession entry.js getBaseUrlV5() → service "aiapichatserverv5"
 *   → 命中 P0 改写（ksolite!KDomainMgr::getDomainUrl → 127.0.0.1:8788）。
 * 此前网关缺路由 → 落到 serveStatic 404 → 侧栏「网络异常」。
 * 协议（entry.js 静态实测）：
 *   getSessionsV5 @749844  读 res.data.items / res.data.total，逐项 sessionV5ToV3
 *   getMessagesV5 @750600  读 res.data.items / res.data.total，逐项 messageV5ToV3
 *   getAggregatedMessagesV5 以 offset += list.length 循环到 total → total 必须精确
 *   getSessionList 丢弃 msg_list 为空的会话 → list 只返回有已完成回复的会话
 * 数据源：history-store（.cache/ai-sessions.json，cowork 每轮 user/assistant 入库）。
 * DSH_HISTORY_PASSTHROUGH=1 时改为经 cowork-passthrough.mjs 转发官方（wps_sid 仅内存注入，
 * 日志只走 redactUrl）。默认关闭：本地实现优先。 */
const HISTORY_PASSTHROUGH = process.env.DSH_HISTORY_PASSTHROUGH === "1";
const HISTORY_ROUTE = /^\/office\/v5\/ai\/sessions(?:\/(list|history\/list|create|close)|\/([^/]+)\/(close)|\/([^/]+)\/history\/([^/]+)\/(feedback|delete))$/;

/** V5 信封：{code:0, result:"success", msg:"", data}。items/total 同时平铺到顶层，
 *  兼容 SDK request() 返回「axios 响应」或「响应体」两种解包层级（n.data 取值点不同）。 */
function v5Envelope(data) {
  const flat = {};
  if (data && Array.isArray(data.items)) {
    flat.items = data.items;
    flat.total = data.total;
  }
  return { code: 0, result: "success", msg: "", data, ...flat };
}

async function apiHistory(req, res, m) {
  /* 加密请求（x-encryption-algorithm）：用本地 RSA 私钥解出 AES 参数后解密正文（见 ai-encryption.mjs）。 */
  let body = {};
  let encCtx = null;
  const rawText = await readText(req);
  if (req.headers["x-encryption-algorithm"]) {
    try {
      const dec = await decryptRequest(req, rawText);
      if (dec?.body) {
        body = dec.body;
        encCtx = dec.ctx;
        console.log(`[history] decrypted ${m[0]} (${dec.ctx.algorithm}/${dec.ctx.rsa}) ok`);
      } else {
        console.log(`[history] encrypted request ${m[0]} could not be decrypted: ${dec?.error || "unknown"} -> plaintext fallback`);
      }
    } catch (e) {
      console.log(`[history] decrypt error ${m[0]}: ${e && e.message}`);
    }
  } else {
    try { body = rawText ? JSON.parse(rawText) : {}; } catch { body = {}; }
  }
  const finish = (payload) => {
    const sendCompact = (obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body, "utf8"),
        "access-control-allow-origin": "*"
      });
      return res.end(body);
    };
    if (encCtx) {
      // WPS V5 encrypted clients (AESGCM native kaichatclient.DLL & AESCBC webview SDK)
      // parse outer JSON { code, result, msg, data } and decrypt JSON["data"].
      const inner = JSON.stringify(payload?.data ?? {});
      const encData = encryptResponse(inner, encCtx);
      if (encData) {
        return sendCompact({
          code: payload.code ?? 0,
          result: payload.result || "ok",
          msg: payload.msg ?? "",
          data: encData
        });
      }
    }
    return sendCompact(payload);
  };
  if (m[1] === "list") {
    return finish(v5Envelope(await listSessions(body)));
  }
  if (m[1] === "history/list") {
    return finish(v5Envelope(await listMessages(body)));
  }
  if (m[1] === "create") {
    // 真实请求体：{filter:{product,component,client_type,carrier,entry}, scene:{type,id,symbol}}
    const rec = await createSessionRecord({ source: "aigc", scene: body.scene, filter: body.filter });
    const nowSec = Math.floor(Date.now() / 1000);
    const data = {
      session_id: rec.session_id,
      chat_sess_id: rec.session_id,
      created_at: nowSec,
      expire_at: nowSec + 3600,
      expires_in: 3600
    };
    return finish({ code: 0, result: "ok", msg: "", data, session_id: rec.session_id });
  }
  if (m[1] === "close" || m[3] === "close") {
    const sid = String(m[2] || body.session_id || body.chat_sess_id || body.params?.session_id || "");
    const rec = sid ? await closeSessionRecord(sid) : null;
    return finish({ code: 0, result: "success", msg: rec ? "" : "session not found (ignored)", data: {} });
  }
  const sid = decodeURIComponent(m[4] || "");
  const hid = decodeURIComponent(m[5] || "");
  if (m[6] === "feedback") {
    const fb = await setFeedbackRecord(sid, hid, body);
    return finish({ code: 0, result: "success", msg: fb ? "" : "history not found (ignored)", data: fb ? { ...fb } : {} });
  }
  // delete（侧栏消息悬停「删除」）：标记 deleted，不再出现在 history/list
  const ok = await deleteHistoryRecord(sid, hid);
  return finish({ code: 0, result: "success", msg: ok ? "" : "history not found (ignored)", data: {} });
}

/** 应用层透传到官方端点（COWORK_PASSTHROUGH 兜底 / DSH_HISTORY_PASSTHROUGH 共用）。
 *  wps_sid 只在内存中由 withWpsSid 注入上游 URL；日志一律 redactUrl，不记录请求头/Cookie。 */
async function forwardOfficial(req, res, pathname, url) {
  try {
    const { forwardHttp, logReal, redactUrl, withWpsSid } = await import("./cowork-passthrough.mjs");
    const chunks = [];
    for await (const c of (req.__tee || req)) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const fwd = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (/^host$|^content-length$|^accept-encoding$/i.test(k)) continue;
      fwd[k] = v;
    }
    const up = await forwardHttp(req, {
      path: withWpsSid(pathname + url.search, req.headers.cookie),
      method: req.method, bodyText: bodyText || null, headers: fwd
    });
    await logReal({ dir: "http", url: redactUrl(pathname + url.search), method: req.method, status: up.status, body: up.body.toString("utf8").slice(0, 8000) });
    res.writeHead(up.status, {
      "content-type": up.headers["content-type"] || "application/json; charset=utf-8",
      "access-control-allow-origin": "*"
    });
    return res.end(up.body);
  } catch (e) {
    return sendJson(res, 502, { code: 1, result: "error", msg: String(e && e.message) });
  }
}

const server = http.createServer(async (req, res) => {
  const reqStartMs = Date.now();
  const url = new URL(req.url || "/", `http://${host}:${port}`);
  const pathname = url.pathname;

  // ---- WPS AI 流量全量记录（stage25 / stage46 扩展）：记录 WPS 侧打到网关的每一个请求 ----
  // 目的：定位「会话创建失败」等前置接口与 404/未覆盖路由，字段名/顺序以真实样本为准，不做盲改。
  // stage46：仅排除 /api/ 下的本地管理接口白名单，让 /api/v2/* 与所有 404 的 /office/v5/ai/* 均落盘。
  // 落盘：hook/wps_requests.jsonl（仅本地；请求头中的 Cookie / token 一律脱敏）
  const localAdminApiPrefixes = [
    "/api/health", "/api/models", "/api/config", "/api/status",
    "/api/hook-status", "/api/diag", "/api/diag13", "/api/office",
    "/api/chat", "/api/ai-bridge", "/api/lingxi", "/api/history",
    "/api/last-reply", "/api/ui"
  ];
  const isLocalAdminApi = localAdminApiPrefixes.some((p) => pathname === p || pathname.startsWith(p + "/"));
  const shouldLog = !isLocalAdminApi && !pathname.startsWith("/v1/")
    && !pathname.startsWith("/addins/") && !pathname.startsWith("/favicon");
  /* stage57：为所有非本地管理请求及任意 >=400 响应记录 method+url+status+耗时+错误摘要到 gateway.log，
   * 便于第一时间定位 400/404/500 归因（不打印 Cookie/wps_sid/密钥/正文全文）。 */
  res.on("finish", () => {
    try {
      const st = res.statusCode || 0;
      const ms = Date.now() - reqStartMs;
      if (st >= 400 || (shouldLog && req.method !== "OPTIONS" && pathname !== PARTS_AGG_PATH)) {
        const comp = String(req.headers["x-client-component"] || req.headers["x-component"] || "");
        const errTag = res.__dshErrorSummary ? ` err=${String(res.__dshErrorSummary).slice(0, 160)}` : "";
        console.log(`[req] ${req.method} ${redactUrl(pathname)} -> ${st} ${ms}ms${comp ? ` comp=${comp}` : ""}${errTag}`);
      }
    } catch { /* ignore */ }
  });
  let tee = null;
  if (shouldLog) {
    const { PassThrough } = await import("node:stream");
    tee = new PassThrough();
    const chunks = [];
    tee.on("data", (c) => chunks.push(c));
    tee.on("end", () => {
      try {
        const rawBuf = Buffer.concat(chunks);
        const isBinaryUpload = pathname.startsWith("/local/pdf-upload/")
          || (rawBuf.length >= 4 && rawBuf[0] === 0x89 && rawBuf[1] === 0x50 && rawBuf[2] === 0x4e && rawBuf[3] === 0x47)
          || (rawBuf.length >= 4 && rawBuf[0] === 0x25 && rawBuf[1] === 0x50 && rawBuf[2] === 0x44 && rawBuf[3] === 0x46);
        const bodyText = isBinaryUpload ? `<binary ${rawBuf.length} bytes>` : rawBuf.toString("utf8");
        const hdr = {};
        for (const [k, v] of Object.entries(req.headers)) {
          hdr[k] = /cookie|token|authorization|sid|secret|key/i.test(k.toLowerCase())
            ? "<redacted>"
            : (Array.isArray(v) ? v.join(",") : v);
        }
        const logEntry = {
          at: new Date().toISOString(),
          method: req.method,
          url: redactUrl(req.url),
          headers: hdr,
          body: bodyText.slice(0, 20000)
        };
        if (pathname === PARTS_AGG_PATH) {
          /* stage53：parts 不逐条落盘，进聚合窗口（同 upload_id 合并 1 条摘要） */
          try { queuePartsLog(logEntry); } catch { /* ignore */ }
        } else {
          if (pathname.startsWith("/api/v2/") && bodyText) {
            const v2d = decodeV2Request(bodyText);
            if (v2d.encrypted && v2d.body && typeof v2d.body === "object") {
              logEntry.v2Decoded = {
                keys: Object.keys(v2d.body).slice(0, 20),
                plainLen: v2d.raw.length,
                symbol: v2d.body?.scenes?.[0]?.symbol || v2d.body?.biz_body?.sec_text?.scene || "",
                hasPrompt: Boolean(v2d.body?.msg_body?.message?.content || v2d.body?.question || v2d.body?.query)
              };
            }
          }
          appendFile(WPS_REQ_LOG, JSON.stringify(logEntry) + "\n", "utf8").catch(() => {});
        }
      } catch { /* ignore */ }
    });
    req.pipe(tee);          // tee 只是旁路，不消费原始 req
    req.__tee = tee;        // readJson 优先读 __tee，保证拿到完整 body
    // 若下游路由不读 body（如 GET / 静态），响应结束后把 tee 排空，保证 'end' 触发、日志落盘
    res.on("finish", () => { try { tee.resume(); } catch { /* ignore */ } });
  }

  try {
    if (req.method === "OPTIONS") {
      const reqHdrs = String(req.headers["access-control-request-headers"] || "").trim();
      const allowHdrs = reqHdrs ? `${CORS_ALLOW_HEADERS}, ${reqHdrs}` : CORS_ALLOW_HEADERS;
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
        "access-control-allow-headers": allowHdrs,
        "access-control-max-age": "86400"
      });
      return res.end();
    }
    const rawPath = decodeURIComponent(url.pathname);

    /* ---------- WPS AI 独立生成面板（cowork_wps_agent_local）----------
     * 协议来源：kwpsblankgenerate/res/dist/js/chunk-vendors.js 静态实测。
     * 端点见 cowork-bridge.mjs 头注释。
     * COWORK_PASSTHROUGH=1 时：sessions 直接转发到官方端点（用于采集真实响应样本），
     * 不改写、不落本地会话。 */
    const PASSTHROUGH = process.env.COWORK_PASSTHROUGH === "1";
    if (pathname === "/office/v5/ai/cowork/sessions" && req.method === "POST") {
      if (PASSTHROUGH) {
        try {
          const { forwardHttp, logReal, redactUrl, withWpsSid } = await import("./cowork-passthrough.mjs");
          const raw = JSON.stringify(await readJson(req));
          const fwd = {};
          for (const [k, v] of Object.entries(req.headers)) {
            if (/^host$|^content-length$|^accept-encoding$/i.test(k)) continue;
            fwd[k] = v;
          }
          const up = await forwardHttp(req, {
            path: withWpsSid("/office/v5/ai/cowork/sessions", req.headers.cookie),
            method: "POST", bodyText: raw, headers: fwd
          });
          await logReal({ dir: "http", url: redactUrl("/office/v5/ai/cowork/sessions"), status: up.status, body: up.body.toString("utf8").slice(0, 8000) });
          res.writeHead(up.status, {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*",
            "access-control-allow-headers": "content-type, authorization, x-request-id, x-client-request-id, product-name, intention-code, x-action-id, x-official-version, x-client-component, x-client-product, x-pop-token"
          });
          return res.end(up.body);
        } catch (e) {
          return sendJson(res, 502, { code: 1, result: "error", msg: String(e && e.message) });
        }
      }
      const id = createCoworkSession();
      return sendJson(res, 200, { code: 0, result: "success", msg: "", data: { session_id: id } });
    }
    if (/^\/office\/v5\/ai\/cowork\/sessions\/[^/]+\/completions$/.test(pathname) && req.method === "DELETE") {
      // /office/v5/ai/cowork/sessions/{sid}/completions -> segments: ["","office","v5","ai","cowork","sessions",sid,"completions"]
      const sid = decodeURIComponent(pathname.split("/")[6] || "");
      await dropSession(sid, {
        persistPartial: async ({ text }) => await persistPartialViaWatcher(text)
      });
      return sendJson(res, 200, { code: 0, result: "success", msg: "", data: {} });
    }
    if (pathname === "/office/v5/ai/cowork/completion/apply" && req.method === "POST") {
      // 前端 gt()：把生成结果应用到文档。本地路径下前端自己插入，这里只回成功。
      return sendJson(res, 200, {
        code: 0, result: "success", msg: "",
        data: { session_id: "", group_id: "", flow_id: "", deduct_type: "", reason_code: 0, already_applied: false }
      });
    }
    if (pathname === "/office/v5/ai/cowork/sessions/plans" && req.method === "GET") {
      return sendJson(res, 200, { code: 0, result: "success", msg: "", data: { plans: [], models: [] } });
    }
    if (pathname === "/office/v5/ai/cowork/upload_url") {
      return sendJson(res, 200, { code: 0, result: "success", msg: "not supported", data: {} });
    }
    const historyMatch = pathname.match(HISTORY_ROUTE);
    if (historyMatch && req.method === "POST") {
      if (HISTORY_PASSTHROUGH) return await forwardOfficial(req, res, pathname, url);
      return await apiHistory(req, res, historyMatch);
    }
    /* 官方「历史会话」侧栏与 V3/V5 加密组件前置：加密信息。返回本地 RSA 公钥（格式同官方样本），
     * 否则 SDK initConfig 抛 "invalid config" 或 404，侧栏/表格助手直接报「网络异常」。
     * stage57：同时覆盖 V3 路径 /ai_entry/v3/encrypted/info（ketaitoolbox 等组件使用）。 */
    if (
      (pathname === "/office/v5/commons/security/encryption/info" || pathname === "/ai_entry/v3/encrypted/info") &&
      req.method === "GET"
    ) {
      if (HISTORY_PASSTHROUGH) return await forwardOfficial(req, res, pathname, url);
      return sendJson(res, 200, { code: 0, msg: "success", data: await getEncryptionInfo(req), more: null });
    }

    /* ---------- 统一权益桩（stage42 / 任务 1）----------
     * /privilege_auth/v2/* + /office/v5/ai/ingress/privilege/* + function_list + preference_settings。
     * 位置约束：必须位于 isEtAiPath / isWppAiPath / isPdfAiPath 与 PASSTHROUGH 兜底之前；
     * DSH_ENTITLEMENT_STUB=0 时跳过（ingress/privilege 回落 et-bridge 既有分支，回退对照）。 */
    if (ENTITLEMENT_STUB && isEntitlementPath(pathname)) {
      return await handleEntitlement(req, res, pathname, {
        readText,
        sendJson,
        decryptRequest,
        encryptResponse,
        log: (m) => console.log(`[entitlement-stub] ${m}`)
      });
    }

    /* ---------- Word 校对路由（stage59，先于 et/pdf 桥接）----------
     * 覆盖：/office/v5/ai/aigc/text/correct、text/proofread、completions/decision、
     *       completions/correct（AI 校对面板，intention=wps_wps_generate_doccorrect）、
     *       /api/v2/proofread/*（公文/英文校对原生 SSE）。
     * completions/correct 归属由 bridge 内部按解密后的 intention 判定，非校对意图回空修订，
     * 不影响 pdf-bridge 其它分支（本路径此前由 pdf-bridge 当总结处理，改为校对语义）。 */
    if (isProofreadAiPath(pathname)) {
      if (PASSTHROUGH) return await forwardOfficial(req, res, pathname, url);
      return await handleProofreadAi(req, res, pathname, {
        callModel: (cfg, msgs, opts) => callModelLogged(pathname, cfg, msgs, opts),
        config,
        getModel: () => selectedModel({ modelProfile: process.env.DSH_COWORK_MODEL_PROFILE || "api" }),
        decryptRequest,
        encryptResponse,
        readBuffer,
        readText,
        sendJson,
        log: (m) => console.log(`[proofread-bridge] ${m}`)
      });
    }

    /* ---------- 表格（Excel / ET）AI 路由（stage38 / Step 5A；stage46 扩充 /api/v2/*）---------- */
    if (isEtAiPath(pathname)) {
      if (PASSTHROUGH) return await forwardOfficial(req, res, pathname, url);
      return await handleEtAi(req, res, pathname, {
        callModel: (cfg, msgs, opts) => callModelLogged(pathname, cfg, msgs, opts),
        config,
        getModel: () => selectedModel({ modelProfile: process.env.DSH_COWORK_MODEL_PROFILE || "api" }),
        decryptRequest,
        encryptResponse,
        readBuffer,
        readText,
        sendJson,
        recordLastReply
      });
    }

    /* ---------- 演示（PPT / WPP）AI 路由（stage39 / Step 5B）---------- */
    if (isWppAiPath(pathname)) {
      if (PASSTHROUGH) return await forwardOfficial(req, res, pathname, url);
      return await handleWppAi(req, res, pathname, {
        callModel: (cfg, msgs, opts) => callModelLogged(pathname, cfg, msgs, opts),
        config,
        getModel: () => selectedModel({ modelProfile: process.env.DSH_COWORK_MODEL_PROFILE || "api" }),
        decryptRequest,
        encryptResponse,
        readText,
        sendJson
      });
    }

    /* ---------- PDF 组件 AI 路由（stage40 / Step 5C）---------- */
    if (isPdfAiPath(pathname)) {
      if (PASSTHROUGH) return await forwardOfficial(req, res, pathname, url);
      return await handlePdfAi(req, res, pathname, {
        callModel: (cfg, msgs, opts) => callModelLogged(pathname, cfg, msgs, opts),
        config,
        getModel: () => selectedModel({ modelProfile: process.env.DSH_COWORK_MODEL_PROFILE || "api" }),
        decryptRequest,
        encryptResponse,
        readBuffer,
        readText,
        sendJson,
        recordLastReply
      });
    }

    /* ---------- 透传兜底：COWORK_PASSTHROUGH=1 时，任何未命中的 AI 域请求
     * （can_use / list_purchase_info / 权限校验等）原样转发到官方端点，
     * 保证 WPS 侧看到的网络行为与官方完全一致，只做记录不做改写。 ---------- */
    if (PASSTHROUGH && !pathname.startsWith("/api/") && !pathname.startsWith("/v1/")
        && !pathname.startsWith("/addins/") && pathname !== "/office/v5/ai/cowork/sessions/plans") {
      return await forwardOfficial(req, res, pathname, url);
    }

  const p = rawPath.replace(/\/(office\/v5\/ai)?\/?$/, "");
  if (
    pathname === "/aigc/completions/compose" ||
    pathname === "/office/v5/ai/aigc/completions/compose" ||
    pathname.endsWith("/aigc/completions/compose") ||
    pathname.includes("/aigc/completions/compose/")
  ) {
    return await apiWpsCompose(req, res);
  }
  if (pathname === "/api/health") return sendJson(res, 200, { ok: true, product: "wps-local-ai", version: "0.1.0" });
    if (pathname === "/api/models" && req.method === "GET") {
      const profiles = config.modelProfiles || {};
      return sendJson(res, 200, {
        ok: true,
        default: "api",
        profiles: Object.fromEntries(Object.entries(profiles).map(([key, value]) => [key, {
          label: value.label || key,
          provider: value.provider || "openai-compatible",
          baseUrl: value.baseUrl || "",
          name: value.name || ""
        }]))
      });
    }
    if (pathname === "/api/config" && req.method === "GET") return await apiConfigGet(res);
    if (pathname === "/api/config" && req.method === "POST") return await apiConfigPost(req, res);
    if (pathname === "/api/config/test" && req.method === "POST") return await apiConfigTest(req, res);
    if (pathname === "/api/last-reply" && req.method === "GET") return await apiLastReply(res);
    if (pathname === "/api/ui/settings-overlay.js" && req.method === "GET") return await apiSettingsOverlayJs(res);
    if (pathname === "/api/ui/bar-lease" && req.method === "POST") return await apiUiBarLease(req, res);
    if (pathname === "/api/ui/config" && req.method === "GET") return await apiConfigUiHtml(res);
    if (pathname === "/api/status" && req.method === "GET") return await apiStatus(res);
    if (pathname === "/api/hook-status" && req.method === "GET") return await apiHookStatus(res);
    if (pathname === "/api/diag13" && req.method === "POST") {
      const body = await readJsonSafe(req);
      try { await appendFile(DIAG13_LOG, JSON.stringify({ at: new Date().toISOString(), ...body }) + "\n", "utf8"); } catch { /* ignore */ }
      return sendJson(res, 200, { ok: true, log: DIAG13_LOG });
    }
    if (pathname === "/api/diag") return await apiDiag(req, res);
    if (pathname === "/api/office" && req.method === "POST") return await apiOffice(req, res);
    if (pathname === "/api/chat" && req.method === "POST") return await apiChat(req, res);
    if (pathname === "/api/ai-bridge/poll" && req.method === "GET") return bridgePoll(res, url.searchParams.get("wait"));
    if (pathname === "/api/ai-bridge/result" && req.method === "POST") return await apiBridgeResult(req, res);
    if (pathname === "/api/ai-bridge/chat" && req.method === "POST") return await apiBridgeChat(req, res);
    if (pathname === "/api/ai-bridge/status" && req.method === "GET") return sendJson(res, 200, { ok: true, online: bridgeOnline(), lastPollAt: bridgeState.lastPollAt, lastResultAt: bridgeState.lastResultAt, pending: bridgeState.tasks.length, waiters: bridgeState.waiters.length });
    if (pathname === "/api/lingxi/local-chat" && req.method === "POST") return await apiLingxiLocalChat(req, res);
    if (pathname === "/api/wps/deep-think" && (req.method === "GET" || req.method === "POST")) return await apiWpsDeepThink(req, res);
    if (pathname === "/api/wps/deep-think/set" && req.method === "POST") return await apiWpsDeepThink(req, res);
    if (pathname === "/api/mindmap/generate" && req.method === "POST") return await apiMindmapGenerate(req, res);
    if (pathname === "/api/lingxi/chat" && req.method === "POST") return await apiLingxiChat(req, res);
    if (pathname === "/api/lingxi/models" && req.method === "GET") return await apiLingxiModels(res);
    if (pathname === "/api/lingxi/balance" && req.method === "GET") return await apiLingxiBalance(res);
    if (pathname === "/api/history/sessions" && req.method === "GET") return sendJson(res, 200, { ok: true, sessions: await exportHistoryRecords() });
    if (pathname === "/api/history/list" && req.method === "POST") return sendJson(res, 200, { ok: true, ...(await listSessions(await readJsonSafe(req))) });
    if (pathname === "/api/history/messages" && req.method === "POST") return sendJson(res, 200, { ok: true, ...(await listMessages(await readJsonSafe(req))) });
    if (pathname === "/v1/models" && req.method === "GET") return await apiV1Models(res);
    if (pathname === "/v1/chat/completions" && req.method === "POST") return await apiV1Chat(req, res);
    return await serveStatic(req, res, pathname);
  } catch (error) {
    res.__dshErrorSummary = String(error?.message || error).slice(0, 160);
    return sendJson(res, 500, { ok: false, error: error.message });
  }
});

/* ---------- WebSocket upgrade：WPS AI 独立生成面板 ----------
 * 客户端路径（chunk-vendors.js wt() 实测）：
 *   /office/v5/ai/cowork/sessions/{sessionId}/completions/ws?trace_init=1&...
 * 注意：必须在 http.createServer 的 request 之外处理，因为 upgrade 事件不会走普通请求。
 */
server.on("upgrade", (req, socket, head) => {
  try {
    const url = new URL(req.url || "/", `http://${host}:${port}`);
    if (!isCoworkWsPath(url.pathname)) {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
      return;
    }
    handleCoworkWs(req, socket, head, {
      callModel: (cfg, msgs, opts) => callModelLogged(url.pathname, cfg, msgs, opts),
      config,
      withResolvedApiKey,
      getModel: () => selectedModel({ modelProfile: process.env.DSH_COWORK_MODEL_PROFILE || "api" }),
      recordLastReply
    })
      .catch((e) => {
        try { socket.end("HTTP/1.1 500 Internal Server Error\r\n\r\n"); } catch { /* ignore */ }
        console.error("[cowork-ws] error:", e && e.message);
      });
  } catch (e) {
    try { socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); } catch { /* ignore */ }
  }
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    // 端口被占：探测是不是本网关已在跑
    fetch(`http://127.0.0.1:${port}/api/health`)
      .then((r) => r.json())
      .then((j) => {
        if (j && j.product === "wps-local-ai") {
          console.log(`[wps-local-ai] gateway already running on :${port} — reusing, exit(0)`);
          process.exit(0);
        } else {
          console.error(`[wps-local-ai] port :${port} occupied by other service — exit(2). 换端口: set GATEWAY_PORT=<p> 后重启`);
          process.exit(2);
        }
      })
      .catch(() => {
        console.error(`[wps-local-ai] port :${port} occupied, probe failed — exit(2)`);
        process.exit(2);
      });
    return;
  }
  console.error(`[wps-local-ai] server error: ${err && err.message}`);
});

/* stage29 诊断：记录裸连接 / 协议错误 / 100-continue，用于判断宿主 httpRequest 是否连到了网关
 * （例如宿主对 127.0.0.1:8788 发 TLS ClientHello 会被 HTTP 解析器拒绝并触发 clientError）。 */
let connSeq = 0;
const CONN_LOG = process.env.DSH_CONN_LOG === "1";
server.on("connection", (socket) => {
  if (!CONN_LOG) return;
  const id = ++connSeq;
  socket.once("data", (chunk) => {
    const first = chunk[0];
    const kind = first === 0x16 ? "TLS-ClientHello" : (first >= 0x20 && first < 0x7f ? "text" : "binary");
    const preview = kind === "text" ? String(chunk.subarray(0, 60)).replace(/[\r\n]+/g, " ") : "";
    console.log(`[conn#${id}] ${socket.remoteAddress}:${socket.remotePort} ${kind} ${preview}`);
  });
  socket.on("error", (e) => console.log(`[conn#${id}] socket error ${e && e.code}`));
});
server.on("clientError", (err, socket) => {
  console.log(`[clientError] ${err && err.code} ${String(err && err.message).slice(0, 120)} from ${socket && socket.remotePort}`);
});
server.on("checkContinue", (req, res) => {
  console.log(`[checkContinue] ${req.method} ${req.url}`);
  res.writeContinue();
  server.emit("request", req, res);
});

server.listen(port, host, () => {
  console.log(`[wps-local-ai] listening http://${host}:${port}`);
  console.log(`[wps-local-ai] WPS base: http://${host}:${port}/addins/wps/`);
});

/* 关停时把历史库刷盘（Ctrl+C / SIGTERM），避免防抖窗口内的最后一轮丢失；stage53 同时冲刷 parts 聚合摘要。 */
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    try { flushPartsAgg(); } catch { /* ignore */ }
    try { await flushHistoryNow(); } catch { /* ignore */ }
    process.exit(0);
  });
}
