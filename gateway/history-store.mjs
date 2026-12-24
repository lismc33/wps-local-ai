/*
 * history-store.mjs — 本地 AI 会话历史（stage29 / 阶段 6）。
 *
 * 目的：实现官方「历史会话」侧栏（kwebaihistorysession）依赖的 5 条 V5 端点，
 *       让接管态下侧栏不再报「网络异常」，并能列出/点开本地面板（cowork）产生的会话。
 *
 * 协议来源（静态实测，D:\Users\WPS Office\12.1.0.30323\office6\addons\kwebaihistorysession\entry.js）：
 *   getSessionsV5  (@749844)：响应取 n.data，读 r.items / r.total，逐项 sessionV5ToV3：
 *       { chat_sess_id: e.session_id, basic_info:{ app_symbol: e.scene.symbol, file_id: e.scene.id },
 *         platform_info:{ product/component/client_type/entry/carrier ← e.filter.* },
 *         created_at: e.created_at, sess_type: e.scene.type, status: e.status }
 *   getMessagesV5  (@750600)：同样 n.data.items / total，逐项 messageV5ToV3：
 *       { chat_sess_id: n.session_id, chat_sess_created_at: n.created_at, history_id: o,
 *         msg_body:{ chat_msg_id: message_ids[0], content: history.message.content,
 *                    content_type: history.message.content_type, created_at: history.created_at,
 *                    ext_info: attr.metadata, ext_info_type: attr.type, ext_info_version: attr.version,
 *                    group_id, msg_history_id:"", page_theme: history.theme, parent_chat_msg_id,
 *                    quote_id: ref_quotation_id, reply_status, resources: refs.map(...), role, user_history_id:"" } }
 *   getAggregatedMessagesV5：以 offset += list.length 循环直到 list.length >= total —— **total 必须精确**，
 *       否则死循环（offset 不前进）或提前终止。
 *   getSessionList：取完会话后再按 session_ids 拉消息，**msg_list 为空的会话会被丢弃** ——
 *       因此 list 只返回「至少有一条已完成回复」的会话。
 *   请求体（getPlatformParamsV5 + 调用方参数）：
 *       sessions/list      : { count, offset, filters:[{carrier,component,entry}], scenes:[{symbol}] }
 *       sessions/history/list: { session_ids:[...], count, offset, filters, scenes }
 *       sessions/create    : { filter:{product,component,client_type,carrier,entry}, scene:{type,id,symbol} }
 *       sessions/close     : { session_id }
 *       sessions/{sid}/history/{hid}/feedback : { ...params }
 *   content_type 枚举：html | text | markdown | wpsDocXML | other；role：user | assistant | system。
 *
 * 落盘：.cache/ai-sessions.json（原子写：tmp + rename；防抖 flush；网关重启后历史仍在）。
 * 上限：MAX_SESSIONS 条会话、每会话 MAX_TURNS 轮（防无限增长）。
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/* 自测用 DSH_HISTORY_FILE 指向临时文件，避免污染正式历史库。 */
const FILE = process.env.DSH_HISTORY_FILE || join(ROOT, ".cache", "ai-sessions.json");
const FLUSH_DELAY_MS = 200;
const MAX_SESSIONS = Number(process.env.DSH_HISTORY_MAX_SESSIONS || 500);
const MAX_TURNS = Number(process.env.DSH_HISTORY_MAX_TURNS || 200);
const MAX_TEXT = 200000;

/* 与 WPS 真实请求体一致（hook/wps_requests.jsonl 2026-12-20T03:02:03Z sessions/create 样本）。 */
export const DEFAULT_FILTER = Object.freeze({
  product: "WPS",
  component: "wps",
  client_type: "wps-pc",
  entry: "ai_indoc",
  carrier: "ai_indoc"
});
export const DEFAULT_SCENE = Object.freeze({ type: 2, id: "", symbol: "aigc" });

const sessions = new Map(); // session_id -> record
let flushTimer = null;
let flushPromise = null;
let loaded = false;

function clip(text) {
  const s = String(text ?? "");
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

function normalizeFilter(filter) {
  const f = filter && typeof filter === "object" ? filter : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_FILTER)) {
    const v = f[key];
    out[key] = v === undefined || v === null || v === "" ? DEFAULT_FILTER[key] : String(v);
  }
  return out;
}

function normalizeScene(scene) {
  const s = scene && typeof scene === "object" ? scene : {};
  const type = Number.isFinite(Number(s.type)) ? Number(s.type) : DEFAULT_SCENE.type;
  return {
    type,
    id: s.id === undefined || s.id === null ? DEFAULT_SCENE.id : String(s.id),
    symbol: s.symbol ? String(s.symbol) : DEFAULT_SCENE.symbol
  };
}

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const text = await readFile(FILE, "utf8");
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    for (const rec of list) {
      if (!rec || typeof rec.session_id !== "string") continue;
      rec.scene = normalizeScene(rec.scene);
      rec.filter = normalizeFilter(rec.filter);
      rec.turns = Array.isArray(rec.turns) ? rec.turns.filter((t) => t && t.history_id) : [];
      sessions.set(rec.session_id, rec);
    }
  } catch {
    /* 首次启动或文件损坏：从空库开始 */
  }
}

async function flushNow() {
  clearTimeout(flushTimer);
  flushTimer = null;
  const snapshot = { version: 1, savedAt: new Date().toISOString(), sessions: [...sessions.values()] };
  await mkdir(join(ROOT, ".cache"), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(snapshot), "utf8");
  await rename(tmp, FILE);
}

/** 立即写盘（关停钩子用）。 */
export async function flushHistoryNow() {
  clearTimeout(flushTimer);
  flushTimer = null;
  await flushNow();
}

/** 防抖落盘；返回的 Promise 在真正写盘完成后 resolve（自测/关停可 await）。 */
export function flushHistory() {
  if (flushPromise) return flushPromise;
  flushPromise = new Promise((resolve) => {
    flushTimer = setTimeout(() => {
      flushPromise = null;
      flushNow().catch((e) => console.error("[history-store] flush failed:", e && e.message)).then(resolve);
    }, FLUSH_DELAY_MS);
  });
  return flushPromise;
}

function trimOld() {
  if (sessions.size <= MAX_SESSIONS) return;
  const ordered = [...sessions.values()].sort((a, b) => a.created_at - b.created_at);
  for (const rec of ordered.slice(0, sessions.size - MAX_SESSIONS)) sessions.delete(rec.session_id);
}

/* ------------------------------------------------------------------ */
/* 写入侧                                                              */
/* ------------------------------------------------------------------ */

export async function createSessionRecord(meta = {}) {
  await load();
  const now = Date.now();
  /* cowork 会话要求历史记录 id 与 cowork session_id 一致（WS 路径按 id 回查）。
   * 指定 id 且已存在（网关重启后 WS 重连）时直接复用，绝不覆盖已有轮次。 */
  if (meta.sessionId && sessions.has(String(meta.sessionId))) return sessions.get(String(meta.sessionId));
  const rec = {
    session_id: meta.sessionId ? String(meta.sessionId) : `dsh-${randomUUID()}`,
    created_at: now,
    updated_at: now,
    status: "generating",
    source: String(meta.source || "cowork"),
    scene: normalizeScene(meta.scene),
    filter: normalizeFilter(meta.filter),
    title: clip(meta.title || "").slice(0, 80),
    closed_at: 0,
    turns: []
  };
  sessions.set(rec.session_id, rec);
  trimOld();
  flushHistory();
  return rec;
}

export async function getSessionRecord(id) {
  await load();
  return sessions.get(String(id || "")) || null;
}

/** 新一轮：先生成 user 消息，assistant 消息占位（reply 为空，reply_status=generating）。 */
export async function appendTurn(sessionId, { prompt, groupId, source } = {}) {
  const rec = await getSessionRecord(sessionId);
  if (!rec) return null;
  const now = Date.now();
  const group = String(groupId || `g-${randomUUID().slice(0, 8)}`);
  const userHistoryId = `h-${randomUUID()}`;
  const userMessageId = `m-${randomUUID().slice(0, 12)}`;
  const assistantMessageId = `m-${randomUUID().slice(0, 12)}`;
  const turn = {
    history_id: `h-${randomUUID()}`,
    group_id: group,
    source: source || rec.source,
    created_at: now,
    user: { history_id: userHistoryId, message_id: userMessageId, created_at: now, content: clip(prompt) },
    assistant: { message_id: assistantMessageId, created_at: now, content: "" },
    reply: "",
    reply_status: "generating",
    feedback: null,
    deleted: false
  };
  rec.turns.push(turn);
  if (rec.turns.length > MAX_TURNS) rec.turns.shift();
  if (!rec.title) rec.title = clip(prompt).replace(/\s+/g, " ").slice(0, 40);
  rec.updated_at = now;
  rec.status = "generating";
  flushHistory();
  return turn;
}

/** 模型回复完成（或被停止）后回填 assistant 消息。 */
export async function completeTurn(sessionId, historyId, { reply, aborted, error } = {}) {
  const rec = await getSessionRecord(sessionId);
  if (!rec) return null;
  const turn = rec.turns.find((t) => t.history_id === historyId);
  if (!turn) return null;
  const now = Date.now();
  const text = clip(reply ?? "");
  turn.reply = text;
  turn.reply_status = aborted ? "aborted" : "finished";
  turn.error = error ? clip(error).slice(0, 500) : "";
  turn.assistant.content = text
    || (aborted ? "（生成已停止，本轮没有写入内容）" : (error ? `（生成失败：${turn.error}）` : "（空回复）"));
  turn.assistant.created_at = now;
  turn.finished_at = now;
  rec.updated_at = now;
  rec.status = rec.closed_at ? "closed" : "finished";
  flushHistory();
  return turn;
}

export async function closeSessionRecord(sessionId) {
  const rec = await getSessionRecord(sessionId);
  if (!rec) return null;
  rec.closed_at = Date.now();
  if (!rec.turns.some((t) => t.reply_status !== "generating")) rec.status = "closed";
  else rec.status = "closed";
  flushHistory();
  return rec;
}

/** runGenerate 抛错时的兜底：把该会话所有仍处于 generating 的轮次标记为失败，避免僵尸占位。 */
export async function failPendingTurns(sessionId, error) {
  const rec = await getSessionRecord(sessionId);
  if (!rec) return 0;
  let n = 0;
  for (const turn of rec.turns) {
    if (turn.reply_status !== "generating") continue;
    await completeTurn(sessionId, turn.history_id, { reply: turn.reply || "", aborted: false, error: String(error?.message || error || "generate failed") });
    n++;
  }
  return n;
}

export async function deleteHistoryRecord(sessionId, historyId) {
  const rec = await getSessionRecord(sessionId);
  if (!rec) return false;
  const turn = findTurn(rec, historyId);
  if (!turn) return false;
  turn.deleted = true;
  rec.updated_at = Date.now();
  flushHistory();
  return true;
}

export async function setFeedbackRecord(sessionId, historyId, feedback) {
  const rec = await getSessionRecord(sessionId);
  if (!rec) return null;
  const turn = findTurn(rec, historyId);
  if (!turn) return null;
  const f = feedback && typeof feedback === "object" ? feedback : {};
  turn.feedback = {
    score: typeof f.score === "number" ? f.score : (f.like === false || f.type === "dislike" ? -1 : 1),
    reason: clip(f.reason || f.comment || "").slice(0, 500),
    at: new Date().toISOString()
  };
  flushHistory();
  return turn.feedback;
}

/** history_id 可能是 assistant 消息（= turn.history_id）或 user 消息（= turn.user.history_id）。 */
function findTurn(rec, historyId) {
  const hid = String(historyId || "");
  return rec.turns.find((t) => t.history_id === hid || t.user?.history_id === hid) || null;
}

/* ------------------------------------------------------------------ */
/* 读取侧（V5 形状）                                                   */
/* ------------------------------------------------------------------ */

export function v5Session(rec) {
  return {
    session_id: rec.session_id,
    created_at: rec.created_at,
    status: rec.status,
    scene: { type: rec.scene.type, id: rec.scene.id, symbol: rec.scene.symbol },
    filter: {
      product: rec.filter.product,
      component: rec.filter.component,
      client_type: rec.filter.client_type,
      entry: rec.filter.entry,
      carrier: rec.filter.carrier
    },
    title: rec.title || ""
  };
}

function v5HistoryItem(rec, turn, side) {
  const isUser = side === "user";
  const msg = isUser ? turn.user : turn.assistant;
  const content = msg.content || "";
  return {
    session: v5Session(rec),
    history_id: msg.history_id || turn.history_id,
    message_ids: [msg.message_id],
    parent_message_id: isUser ? "" : turn.user.message_id,
    /* messageV5ToV3 读取 e.history.{message,attr,created_at,group_id,theme,reply_status,ref_quotation_id,refs} */
    history: {
      created_at: msg.created_at || turn.created_at,
      group_id: turn.group_id,
      theme: "wpsaigc",
      reply_status: isUser ? "finished" : (turn.reply_status || "finished"),
      ref_quotation_id: "",
      refs: [],
      attr: { type: "common_text", version: "1", metadata: {} },
      message: {
        role: isUser ? "user" : "assistant",
        content,
        content_type: isUser ? "text" : "markdown"
      }
    }
  };
}

function visibleTurns(rec) {
  return rec.turns.filter((t) => !t.deleted && t.reply_status !== "generating");
}

/** 会话是否匹配请求的 scenes / filters（不传则不过滤）。 */
function matches(rec, { scenes, filters }) {
  if (Array.isArray(scenes) && scenes.length) {
    const symbols = scenes.map((s) => (s && typeof s === "object" ? s.symbol : s)).filter(Boolean);
    if (symbols.length && !symbols.includes(rec.scene.symbol)) return false;
  }
  if (Array.isArray(filters) && filters.length) {
    const ok = filters.some((f) => {
      if (!f || typeof f !== "object") return true;
      const carrierOk = !f.carrier || f.carrier === rec.filter.carrier;
      const entryOk = !f.entry || f.entry === rec.filter.entry;
      const componentOk = !f.component || f.component === rec.filter.component;
      return carrierOk && entryOk && componentOk;
    });
    if (!ok) return false;
  }
  return true;
}

function pageArgs(body) {
  const offset = Math.max(0, Number(body?.offset ?? 0) || 0);
  const rawCount = body?.count ?? body?.limit ?? body?.page_size;
  const count = Math.min(Math.max(Number(rawCount) || 50, 1), 200);
  return { offset, count };
}

/**
 * POST /office/v5/ai/sessions/list
 * 返回 { items:[v5Session], total }；只含有可见消息的会话；按 created_at 倒序（最新在前）。
 */
export async function listSessions(body = {}) {
  await load();
  const { offset, count } = pageArgs(body);
  const all = [...sessions.values()]
    .filter((rec) => visibleTurns(rec).length > 0)
    .filter((rec) => matches(rec, body))
    .sort((a, b) => b.created_at - a.created_at);
  const items = all.slice(offset, offset + count).map(v5Session);
  return { items, total: all.length, offset, count };
}

/**
 * POST /office/v5/ai/sessions/history/list
 * body.session_ids 指定会话；不传则返回全部。items 按 session_ids 顺序、会话内 created_at 升序。
 * total = 过滤后的全部条数（精确），保证前端 getAggregatedMessagesV5 的分页循环收敛。
 */
export async function listMessages(body = {}) {
  await load();
  const { offset, count } = pageArgs(body);
  const ids = Array.isArray(body?.session_ids)
    ? body.session_ids.map((x) => (x && typeof x === "object" ? x.session_id || x.chat_sess_id : x)).filter(Boolean).map(String)
    : [];
  const recs = (ids.length ? ids : [...sessions.keys()])
    .map((id) => sessions.get(id))
    .filter(Boolean)
    .filter((rec) => matches(rec, body));
  const all = [];
  for (const rec of recs) {
    for (const turn of visibleTurns(rec)) {
      all.push(v5HistoryItem(rec, turn, "user"));
      all.push(v5HistoryItem(rec, turn, "assistant"));
    }
  }
  const items = all.slice(offset, offset + count);
  return { items, total: all.length, offset, count };
}

/** 调试/自测：导出内部记录（不含任何凭据）。 */
export async function exportRecords() {
  await load();
  return [...sessions.values()].map((rec) => ({
    session_id: rec.session_id,
    created_at: rec.created_at,
    status: rec.status,
    source: rec.source,
    scene: rec.scene,
    filter: rec.filter,
    title: rec.title,
    turns: rec.turns.length
  }));
}

/** 自测用：清空（仅当 DSH_HISTORY_ALLOW_RESET=1）。 */
export async function resetForSelfTest() {
  if (process.env.DSH_HISTORY_ALLOW_RESET !== "1") return false;
  sessions.clear();
  await flushNow();
  return true;
}
