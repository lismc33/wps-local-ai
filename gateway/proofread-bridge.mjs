/*
 * proofread-bridge.mjs — WPS Word 校对本地模型桥接（stage59）。
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ 协议来源：全部静态实测（stage59 反汇编 + JS bundle + 明文/密文请求回放），非猜测        │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * 四条入口链路（对应审阅 → 校对 的「基础校对 / AI 校对 / 公文校对 / 英文校对」）：
 *
 * A) 基础校对（AI 拼写检查，kwpsaiwritingsuggest.dll KSpellCheckOrchestrator）
 *    POST /office/v5/ai/aigc/text/correct
 *      请求体（AESGCM 解密实测，session_info.message.content 为分句正文，一次一句/一段）：
 *        { billing_info.intention_code = "wps_wps_generate_aispellcheck",
 *          language: "zh"|"en", session_info.message.content, system_prompt.id: "proactive_correct" }
 *    响应（onHandleAIProofreadResult @kwpsaiwritingsuggest 静态实测）：
 *        { code:0, result:"ok", msg:"",
 *          data:{ stream_status:"done", message_data:{ refined_data:{ revisions:[…] } } } }
 *      revisions[] 元素（KSpellCheckOrchestrator 消费，键名取自 0x8fc40 起解析器）：
 *        { absolute_start, absolute_end, error_word, wt, sp, type, type_name, sub, ds,
 *          rs, re, ability, ability_name, abn, error_id, eid, group, grp, group_name, grpn,
 *          explain, exp, candidate_list: [候选词…] }
 *      客户端再把结果映射为 UI 的 suggestItems（errorType/originalSentence/start/end/suggestList）。
 *
 * B) AI 校对面板逐段校对（kproofread 插件 → completions/correct）
 *    POST /office/v5/ai/aigc/completions/correct
 *      请求体（AESGCM 解密实测）：
 *        { stream:true, billing_info.intention_code = "wps_wps_generate_doccorrect",
 *          session_info.refs[].content.content = 段落正文,
 *          system_prompt.prompt_params.prompt_replace.contexts = { paragraph, context_above, context_below, … } }
 *      由官方 SSE 网关返回 message_data.content.full 的「逐条修订 JSON」。
 *      本桥接：本地模型产出修订 JSON → 打包为 kproofread webview check.js 可渲染的 SSE 帧。
 *
 * C) 公文校对 / 英文校对（kproofread 插件原生 Qt 主链路，kproofreadcmd*.dll）
 *    POST /api/v2/proofread/ai/stream      （personalaibus 域 SSE，请求 elements[] 携带正文）
 *      请求体（KProofreadNetwork 静态实测）：
 *        { scene_code, request_id, trace_id, doc_name, elements:[{ text, proof_id, element_type,
 *          heading_level, list_marker, field_type, official_type, ref }], last_stream_id }
 *    SSE 事件（handleProofreadAIHttpSuccess / handleProofreadStreamHttpSuccess 静态实测）：
 *        data:{ event_type } → "analysis_start" | "analysis_delta"(delta) | "analysis_end"
 *                            | "process_event"(stage, process_msg) | "proof_result" | "proof_finish"
 *                            | "result_expired" | "error"(err_code, err_msg)
 *        proof_result: { request_id, proofread_progress, last_stream_id, char_count,
 *          types_used, result_list:[{ start, end, group, group_name, ability, ability_name,
 *          level, level_name, type, error_id, error_word, candidate_list, explain,
 *          explain_retryable, is_ai, is_deep_proofread, proof_id, sentence, inner_start,
 *          inner_end, priority, error_count }] }
 *
 * D) 权益查询：POST /privilege_auth/v2/auth_query { intention_code } 由 entitlement-stub
 *    stage59 分支返回 result:"ok" + data.pay[]（kproofreadcmd.dll KProofreadAuthNetwork 期望）。
 *
 * 回归约束：/api/v2/* 现有 et 分支只处理 chatet/datamining 等已知路径，其余 404；
 *    本模块只接管校对族路径，不影响 et 既有自测（stage38/stage49）。
 *
 * 日志脱敏：不打印正文；model_calls 由 server.mjs callModelLogged 统一落盘。
 */

import { gunzipSync } from "node:zlib";
import { makeProofreadErrorId } from "./proofread-util.mjs";

/* ---------------- 路由判定 ---------------- */

const PROOFREAD_INTENTION_RE = /doccorrect|aispellcheck|proofread|official_review|greview|ai_spellcheck|proactive_correct|text_correct/i;

export function normalizeProofreadPath(pathname) {
  let p = String(pathname || "");
  if (p.startsWith("/proxy/doc-inspect/")) p = p.slice("/proxy/doc-inspect".length);
  else if (p.startsWith("/doc-inspect/")) p = p.slice("/doc-inspect".length);
  return p;
}

export function isProofreadAiPath(pathname) {
  const p = normalizeProofreadPath(pathname);
  return (
    p === "/office/v5/ai/aigc/text/correct" ||
    p === "/office/v5/ai/aigc/text/proofread" ||
    p === "/office/v5/ai/aigc/completions/decision" ||
    p === "/office/v5/ai/aigc/completions/correct" || // 注意：正确路由在 pdf-bridge 之前由 server.mjs 判定顺序保证
    p === "/api/v2/proofread/ai/stream" ||
    p === "/api/v2/proofread/ai/cancel" ||
    p === "/api/v2/proofread/search" ||
    p === "/api/v2/proofread/update" ||
    p === "/api/v2/proofread/words" ||
    p === "/api/v2/proofread/default-config" ||
    p === "/api/v2/proofread/feedback" ||
    p === "/api/v2/proofread/ai/explain"
  );
}

/** completions/correct 归属判定：校对意图（doccorrect）才由本模块接管，其余仍归 pdf-bridge。 */
export function isProofreadComposeCorrect(body) {
  const code = String(
    body?.business_info?.billing_info?.intention_code
    || body?.billing_info?.intention_code
    || body?.system_prompt?.id
    || ""
  );
  return PROOFREAD_INTENTION_RE.test(code);
}

/* ---------------- 工具 ---------------- */

function nowMs() {
  return Date.now();
}

function makeId(prefix) {
  return `${prefix}-${nowMs().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function envelope(data, code = 0, result = "success", msg = "") {
  return { code, result, msg, data };
}

function writeSseHeaders(res) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "access-control-allow-origin": "*"
  });
}

function writeSseEvent(res, eventType, payload) {
  try {
    /* stage59-B 静态实测（kproofreadcmd.dll 0xaa2d8..0xaa34b）：
     * 正常 SSE 帧顶层不能带 "code" 键（带 "code" 会跳 0xad69d 报错分支）；
     * 顶层放 event_type + data（data 内同时保留 event_type 兼容既有自测）。 */
    const frame = {
      event_type: eventType,
      data: { event_type: eventType, ...payload }
    };
    res.write(`event: ${eventType}\ndata: ${JSON.stringify(frame)}\n\n`);
  } catch { /* client gone */ }
}

function writeSsePing(res) {
  try {
    res.write("event: ping\ndata: {}\n\n");
  } catch { /* client gone */ }
}

function parseJsonLoose(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*\r?\n?([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch { /* try slice */ }
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch { /* ignore */ }
  }
  const aStart = candidate.indexOf("[");
  const aEnd = candidate.lastIndexOf("]");
  if (aStart >= 0 && aEnd > aStart) {
    try { return JSON.parse(candidate.slice(aStart, aEnd + 1)); } catch { /* ignore */ }
  }
  return null;
}

/** 兜底解析模型输出的 Markdown 表格（如 | 原文 | 问题 | 修改 | 或 | 原文 | 修改 | 说明 |）。 */
function extractRevisionsFromMarkdownTable(reply) {
  const lines = String(reply || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("|") && l.endsWith("|"));
  if (lines.length < 3) return null;
  const splitRow = (row) => row.slice(1, -1).split("|").map((c) => c.trim());
  const header = splitRow(lines[0]).map((h) => h.toLowerCase());
  const errCol = header.findIndex((h) => /原文|错误|错词|原词|error|wrong|original/.test(h));
  const fixCol = header.findIndex((h) => /修改|建议|正确|改正|更正|替换|suggest|correct|fix/.test(h));
  const expCol = header.findIndex((h) => /问题|原因|说明|理由|explain|reason/.test(h));
  if (errCol < 0 || fixCol < 0) return null;
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitRow(lines[i]);
    if (!cells.length || cells.every((c) => /^[-:\s]+$/.test(c))) continue;
    const rawErr = String(cells[errCol] || "").replace(/^[`"'“”「」]+|[`"'“”「」]+$/g, "").trim();
    const rawFix = String(cells[fixCol] || "").replace(/^[`"'“”「」]+|[`"'“”「」]+$/g, "").trim();
    const rawExp = expCol >= 0 ? String(cells[expCol] || "").trim() : "";
    if (!rawErr || !rawFix || rawErr === rawFix) continue;
    const cands = rawFix.split(/\s*[\/／、；;]\s*|\s+或\s+/).map((s) => s.replace(/^[`"'“”「」]+|[`"'“”「」]+$/g, "").trim()).filter(Boolean);
    if (!cands.length) continue;
    let type = "typo";
    if (/标点|句号|逗号|顿号|punctuation/.test(rawExp + rawErr)) type = "punctuation";
    else if (/语法|单数|时态|不可数|grammar/.test(rawExp) || /^[A-Za-z0-9\s'.,-]+$/.test(rawErr)) type = /^[A-Za-z0-9\s'.,-]+$/.test(rawErr) ? "english" : "grammar";
    else if (/公文|发文字号|抄送|主送|official/.test(rawExp)) type = "official_format";
    out.push({
      error_word: rawErr,
      candidate_list: cands.slice(0, 3),
      explain: rawExp || `建议将「${rawErr}」修改为「${cands[0]}」`,
      type
    });
  }
  return out.length ? out : null;
}

/** 从模型回复中提取修订 JSON 数组（容错：包裹对象 / 数组 / 单对象 / Markdown 表格兜底）。 */
function extractRevisions(reply) {
  const parsed = parseJsonLoose(reply);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    for (const key of ["revisions", "result_list", "errors", "items", "data", "list"]) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
    if (parsed.revisions && typeof parsed.revisions === "object") {
      const vals = Object.values(parsed.revisions).filter((v) => v && typeof v === "object");
      if (vals.length) return vals;
    }
    if (parsed.error_word || parsed.word || parsed.original || parsed.error || parsed.wrong) {
      return [parsed];
    }
  }
  return extractRevisionsFromMarkdownTable(reply);
}

/* ---------------- 正文提取 ---------------- */

/** 从 text/correct 请求体取分句正文（session_info.message.content）。 */
function extractTextCorrectText(body) {
  const c = body?.session_info?.message?.content;
  return typeof c === "string" ? c : "";
}

/** 从 completions/correct 请求体取段落正文与上下文。 */
function extractComposeCorrectContext(body) {
  const p = body?.system_prompt?.prompt_params?.prompt_replace?.contexts || {};
  let paragraph = String(p.paragraph || "");
  if (!paragraph) {
    const refs = Array.isArray(body?.session_info?.refs) ? body.session_info.refs : [];
    const parts = refs
      .map((r) => String(r?.content?.content || ""))
      .filter(Boolean);
    paragraph = parts.join("\n");
  }
  return {
    paragraph,
    contextAbove: String(p.context_above || ""),
    contextBelow: String(p.context_below || ""),
    filename: String(p.filename || "")
  };
}

/** 尝试把 kproofreadcmd.dll (0xa926c toUtf8().toBase64()) 编码的 Base64 文本还原为明文 UTF-8。 */
function maybeDecodeBase64Text(raw) {
  const s = String(raw || "");
  if (s.length < 4 || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return s;
  try {
    const buf = Buffer.from(s, "base64");
    if (!buf.length) return s;
    const decoded = buf.toString("utf8");
    // 验证往返一致且不含无效 UTF-8 替换符 / 过多控制字符
    if (decoded.includes("\uFFFD")) return s;
    if (Buffer.from(decoded, "utf8").toString("base64") !== s) return s;
    // 若解码后含中文或空格/标点（自然语言特征），采用解码结果
    if (/[\u4e00-\u9fff\s,.;:!?，。！？；：]/.test(decoded)) return decoded;
  } catch { /* ignore */ }
  return s;
}

/** 从 /api/v2/proofread/ai/stream 请求体取 elements[] 正文（自动兼容 Base64 UTF-8 与明文）。 */
function extractAiStreamElements(body) {
  const els = Array.isArray(body?.elements) ? body.elements : [];
  return els
    .map((el, idx) => ({
      text: maybeDecodeBase64Text(el?.text || ""),
      proofId: String(el?.proof_id || `el-${idx}`),
      elementType: String(el?.element_type || "paragraph"),
      headingLevel: el?.heading_level,
      listMarker: String(el?.list_marker || ""),
      index: idx
    }))
    .filter((el) => el.text);
}

/* ---------------- 本地模型调用 ---------------- */

const PROOFREAD_SYSTEM = [
  "你是 WPS 文档校对引擎。对给定文本做中文/英文拼写、错别字、语法、标点、用词与公文格式校对。",
  "只输出一个 JSON 数组，不要输出任何解释、Markdown 代码块标记或多余文本。",
  "数组每个元素描述一处错误，字段固定为：",
  '  {"start": <错误词在输入文本中的字符起始下标, integer>,',
  '   "end": <错误词结束下标(不含), integer>,',
  '   "error_word": "<原文中的错误词>",',
  '   "candidate_list": ["候选修改1", "候选修改2"],',
  '   "explain": "<简短中文说明错误原因>",',
  '   "type": "<错误类型英文短码: typo|grammar|punctuation|word_choice|official_format>",',
  '   "type_name": "<错误类型中文名>",',
  '   "group": "<错误分组英文短码>",',
  '   "group_name": "<分组中文名>",',
  '   "level": <严重级别 1-3>,',
  '   "level_name": "<严重/一般/提示>"}',
  "没有错误时输出 []。",
  "start/end 必须精确指向 error_word 在输入文本中的位置；找不到就跳过该条。"
].join("\n");

async function callProofreadModel(deps, userContent, opts = {}) {
  const model = deps.getModel();
  const messages = [
    { role: "system", content: opts.system || PROOFREAD_SYSTEM },
    { role: "user", content: userContent }
  ];
  const out = await deps.callModel({ ...deps.config, model }, messages, opts);
  const reply = typeof out?.reply === "string"
    ? out.reply.trim()
    : (out && typeof out === "object" ? JSON.stringify(out) : String(out || "").trim());
  return { reply, modelName: String(model?.name || "local-model") };
}

/** 把模型修订数组映射为原生 result_list 元素（补齐缺省键，绝不返回 undefined 字段）。 */
function normalizeToNativeItems(revisions, text, sceneCode, proofId, opts = {}) {
  const items = [];
  const usedSpans = new Set();
  const abilityMap = {
    typo: ["commCheck", "常规检查", "AI_Word", "字词错误"],
    word_choice: ["commCheck", "常规检查", "AI_Word", "字词错误"],
    punctuation: ["commCheck", "常规检查", "AI_Punctuation", "标点符号"],
    grammar: ["commCheck", "常规检查", "AI_Grammar", "语法错误"],
    english: ["enCheck", "英文校对", "AI_English", "英文错误"],
    official_format: ["L1_Official", "公文校对", "AI_Official", "公文规范"]
  };
  for (const r of revisions) {
    if (!r || typeof r !== "object") continue;
    let errorWord = String(r.error_word ?? r.word ?? r.original ?? r.error ?? r.wrong ?? "").trim();
    let start = Number.isFinite(Number(r.start)) ? Number(r.start) : -1;
    let end = Number.isFinite(Number(r.end)) ? Number(r.end) : -1;
    if (!errorWord && typeof r.sentence === "string" && r.sentence) {
      const idx = text.indexOf(r.sentence);
      if (idx >= 0) {
        start = idx;
        end = idx + r.sentence.length;
        errorWord = r.sentence;
      }
    }
    if (!errorWord) continue;
    // 位置自愈：若 start/end 缺失、越界或与 error_word 不一致，先在附近搜索，再全文搜索
    if (start < 0 || end <= start || end > text.length || text.slice(start, end) !== errorWord) {
      const near = start >= 0 ? text.indexOf(errorWord, Math.max(0, start - 40)) : -1;
      const idx2 = near >= 0 ? near : text.indexOf(errorWord);
      if (idx2 >= 0) {
        start = idx2;
        end = idx2 + errorWord.length;
      } else {
        continue;
      }
    }
    const spanKey = `${start}:${end}:${errorWord}`;
    if (usedSpans.has(spanKey)) continue;
    usedSpans.add(spanKey);

    let candidates = [];
    if (Array.isArray(r.candidate_list)) {
      candidates = r.candidate_list.map((c) => String(c)).filter(Boolean);
    } else if (Array.isArray(r.candidates || r.suggestList || r.suggests)) {
      candidates = (r.candidates || r.suggestList || r.suggests).map((c) => String(c?.word || c || "")).filter(Boolean);
    } else if (typeof r.candidate_list === "string" && r.candidate_list.trim()) {
      candidates = [r.candidate_list.trim()];
    } else if (typeof (r.suggestion || r.correct || r.replace) === "string" && (r.suggestion || r.correct || r.replace).trim()) {
      candidates = [String(r.suggestion || r.correct || r.replace).trim()];
    }
    candidates = candidates.slice(0, 5);

    const rawType = String(r.type || "typo").toLowerCase();
    const mapped = abilityMap[rawType] || (/^[A-Za-z0-9\s'.,-]+$/.test(errorWord) ? abilityMap.english : abilityMap.typo);
    const typeName = String(r.type_name || r.errorType || mapped[3]);
    const level = Number.isFinite(Number(r.level)) ? Number(r.level) : 2;
    const sentStart = Math.max(0, start - 20);
    const sentEnd = Math.min(text.length, end + 20);
    items.push({
      /* kwpsaiwritingsuggest.dll KSpellCheckOrchestrator 消费键（0x8fc40 起解析器实测） */
      absolute_start: start,
      absolute_end: end,
      wt: errorWord,
      sp: String(candidates[0] || ""),
      /* 通用键（AI 校对面板 result_list / 公文校对 ai/stream 复用） */
      start,
      end,
      group: String(r.group || mapped[0]),
      group_name: String(r.group_name || mapped[1]),
      ability: String(r.ability || mapped[2]),
      ability_name: String(r.ability_name || typeName),
      level,
      level_name: String(r.level_name || (level >= 3 ? "严重" : level === 2 ? "一般" : "提示")),
      type: String(r.type || "typo"),
      error_id: String(r.error_id || makeProofreadErrorId()),
      error_word: errorWord,
      candidate_list: candidates,
      explain: String(r.explain || r.exp || `建议将「${errorWord}」修改为「${candidates[0] || "（删除）"}」`),
      explain_retryable: false,
      is_ai: true,
      is_deep_proofread: Boolean(opts.deep || false),
      proof_id: String(r.proof_id || proofId || ""),
      sentence: String(r.sentence || text.slice(sentStart, sentEnd)),
      inner_start: Number.isFinite(Number(r.inner_start)) ? Number(r.inner_start) : (start - sentStart),
      inner_end: Number.isFinite(Number(r.inner_end)) ? Number(r.inner_end) : (end - sentStart),
      priority: Number.isFinite(Number(r.priority)) ? Number(r.priority) : 5,
      error_count: 1
    });
  }
  return items;
}

/* ---------------- handler ---------------- */

export async function handleProofreadAi(req, res, pathname, deps) {
  try {
    pathname = normalizeProofreadPath(pathname);
    const isRead = req.method === "GET" || req.method === "HEAD";
    let rawText = "";
    if (!isRead) {
      if (typeof deps.readBuffer === "function") {
        const rawBuf = await deps.readBuffer(req);
        if (rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) {
          try { rawText = gunzipSync(rawBuf).toString("utf8"); } catch { rawText = rawBuf.toString("utf8"); }
        } else {
          rawText = rawBuf.toString("utf8");
        }
      } else {
        rawText = await deps.readText(req);
      }
    }
    let body = {};
    let encCtx = null;
    if (rawText && req.headers["x-encryption-algorithm"]) {
      try {
        const dec = await deps.decryptRequest(req, rawText);
        if (dec?.body) body = dec.body;
        if (dec?.ctx) encCtx = dec.ctx;
      } catch { /* 明文兜底 */ }
    }
    if (!encCtx && rawText) {
      try { body = JSON.parse(rawText); } catch { body = {}; }
    }

    const finish = (payload, status = 200) => {
      if (encCtx) {
        const enc = deps.encryptResponse(JSON.stringify(payload), encCtx);
        if (enc) {
          res.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*"
          });
          return res.end(enc);
        }
      }
      return deps.sendJson(res, status, payload);
    };

    /* ---------- A) 基础校对：POST /office/v5/ai/aigc/text/correct ---------- */
    if (pathname === "/office/v5/ai/aigc/text/correct") {
      const text = extractTextCorrectText(body);
      const lang = String(body?.language || "zh");
      if (!text.trim()) {
        if (typeof deps.log === "function") deps.log("text/correct empty content -> empty revisions");
        return finish(envelope({
          stream_status: "done",
          message_data: { refined_data: { revisions: [] } }
        }));
      }
      const userContent = `语言=${lang}\n待校对文本（JSON 字符串原文，start/end 以该文本为坐标）：\n${text}`;
      let items = [];
      let modelName = "local-model";
      try {
        const { reply, modelName: mn } = await callProofreadModel(deps, userContent);
        modelName = mn;
        const revs = extractRevisions(reply) || [];
        items = normalizeToNativeItems(revs, text, "aispellcheck", "");
      } catch (e) {
        if (typeof deps.log === "function") deps.log(`text/correct model error: ${String(e && e.message).slice(0, 160)}`);
      }
      if (typeof deps.log === "function") deps.log(`text/correct lang=${lang} len=${text.length} items=${items.length}`);
      return finish(envelope({
        stream_status: "done",
        message_data: { refined_data: { revisions: items } }
      }));
    }

    /* ---------- A2) text/proofread：proofread_data.result_list + sentence_list 兼容 ---------- */
    if (pathname === "/office/v5/ai/aigc/text/proofread") {
      const si = body?.session_info || {};
      const text = String(si?.message?.content || "");
      const sentences = String(text).split(/(?<=[。！？；\n])/u).filter((s) => s.trim());
      const resultItems = [];
      let modelName = "local-model";
      if (text.trim()) {
        try {
          const { reply, modelName: mn } = await callProofreadModel(deps, `待校对全文：\n${text}`);
          modelName = mn;
          const revs = extractRevisions(reply) || [];
          const norm = normalizeToNativeItems(revs, text, "proofread", "");
          for (const it of norm) {
            const sIdx = sentences.findIndex((s) => s.includes(it.error_word));
            resultItems.push({
              ...it,
              sentence_index: sIdx >= 0 ? sIdx : 0,
              _request_id: body?.request_id || ""
            });
          }
        } catch (e) {
          if (typeof deps.log === "function") deps.log(`text/proofread model error: ${String(e && e.message).slice(0, 160)}`);
        }
      }
      const sentenceList = sentences.map((s, i) => ({ sentence_index: i, sentence: s }));
      if (typeof deps.log === "function") deps.log(`text/proofread len=${text.length} sentences=${sentences.length} items=${resultItems.length}`);
      return finish(envelope({
        stream_status: "done",
        model_ver: modelName,
        proofread_data: {
          result_list: resultItems,
          sentence_list: sentenceList
        }
      }));
    }

    /* ---------- B) AI 校对面板：POST /office/v5/ai/aigc/completions/correct ---------- */
    if (pathname === "/office/v5/ai/aigc/completions/correct") {
      const ctx = extractComposeCorrectContext(body);
      const sessionId = String(body?.session_info?.session_id || makeId("dsh"));
      const msgId = makeId("msg");
      const paragraph = ctx.paragraph;
      if (!paragraph.trim()) {
        const doneFrame = envelope({
          stream_status: "done",
          session_data: { session_id: sessionId },
          history_data: { id: msgId },
          message_data: { id: msgId, role: "assistant", content: { delta: "", full: "[]", content_type: "json" }, privilege_info: { auth_mode: "none", limit_msg: "" } },
          business_data: { privilege_info: { auth_mode: "none", limit_msg: "" } }
        });
        return finish(doneFrame);
      }
      const userContent = [
        `文档名=${ctx.filename || "（未知）"}`,
        ctx.contextAbove ? `上文：${ctx.contextAbove.slice(-120)}` : "",
        `待校对段落：\n${paragraph}`,
        ctx.contextBelow ? `下文：${ctx.contextBelow.slice(0, 120)}` : ""
      ].filter(Boolean).join("\n");
      let revisionsReply = "[]";
      let modelName = "local-model";
      try {
        const out = await callProofreadModel(deps, userContent);
        revisionsReply = out.reply || "[]";
        modelName = out.modelName;
      } catch (e) {
        if (typeof deps.log === "function") deps.log(`completions/correct model error: ${String(e && e.message).slice(0, 160)}`);
        revisionsReply = "[]";
      }
      if (typeof deps.log === "function") deps.log(`completions/correct paraLen=${paragraph.length} replyLen=${revisionsReply.length}`);
      const fullText = typeof revisionsReply === "string" ? revisionsReply : JSON.stringify(revisionsReply);
      const doneFrame = envelope({
        stream_status: "done",
        session_data: { session_id: sessionId },
        history_data: { id: msgId },
        message_data: {
          id: msgId,
          role: "assistant",
          content: { delta: fullText, full: fullText, content_type: "json" },
          privilege_info: { auth_mode: "none", limit_msg: "" },
          billing_info: { product_name: "wps-wps-pc", intention_code: "wps_wps_generate_doccorrect", usage: { total_tokens: 0, prompt_tokens: 0, completion_tokens: 0 } },
          attrs: { model: modelName, product: "wps", client_type: "dsh-local", component: "kproofread", entry: "local" }
        },
        business_data: { privilege_info: { auth_mode: "none", limit_msg: "" } }
      });
      return finish(doneFrame);
    }

    /* ---------- C) 公文/英文校对原生 SSE：POST /api/v2/proofread/ai/stream ---------- */
    if (pathname === "/api/v2/proofread/ai/stream") {
      const elements = extractAiStreamElements(body);
      const sceneCode = String(body?.scene_code || "doc_check");
      const proofScope = String(req.headers["x-proof-scope"] || "").toLowerCase();
      const proofMode = String(req.headers["x-proof-mode"] || "");
      const isOfficial = /official|gov/i.test(proofScope) || /official|gov/i.test(sceneCode);
      const isEnglish = !isOfficial && (/english/i.test(proofScope) || /english/i.test(sceneCode));
      const requestId = String(body?.request_id || makeId("req"));
      const traceId = String(body?.trace_id || makeId("trace"));
      const docName = String(body?.doc_name || "");
      writeSseHeaders(res);
      if (!elements.length) {
        writeSseEvent(res, "error", { err_code: 400, err_msg: "elements is empty" });
        return res.end();
      }
      writeSseEvent(res, "analysis_start", {
        request_id: requestId,
        trace_id: traceId
      });
      // 心跳保活：避免模型耗时 >10s 触发 kproofreadcmd.dll 10s 读超时重试
      const pingTimer = setInterval(() => writeSsePing(res), 3000);
      const allItems = [];
      let modelName = "local-model";
      const modeHint = isOfficial
        ? "【当前模式：公文校对】请重点按《党政机关公文处理工作条例》与 GB/T 9704 核查：1）文种误用（如通知/报告/请示/函混淆，如“通知”误用“特此报告”应改为“特此通知”）；2）标题、主送机关、发文字号、落款及标点规范（如缺“的”、书名号/冒号/顿号误用）；3）公文称谓、数字、时间、语病与错别字。请将公文类问题标注 type=\"official_format\"，错别字/标点/语病标注对应 type，并确保 error_word 精确出现在原文中。"
        : (isEnglish
          ? "【当前模式：英文校对】请重点核查英文拼写、主谓一致、时态、单复数、冠词、介词与搭配错误（标注 type=\"english\"），同时兼顾文中的中文错别字与语法错误。"
          : "");
      try {
        for (const el of elements) {
          let items = [];
          try {
            const userContent = [
              `文档=${docName}`,
              modeHint,
              el.elementType === "heading" ? `（标题 heading_level=${el.headingLevel ?? ""}）` : "",
              '请严格只输出一个 JSON 数组（不要输出 Markdown 表格或任何其他文字），格式：[{"error_word":"原文错误词","candidate_list":["正确词"],"explain":"简短原因","type":"typo|punctuation|grammar|english|official_format"}]。无错误输出 []。',
              `待校对片段：\n${el.text}`
            ].filter(Boolean).join("\n");
            const { reply, modelName: mn } = await callProofreadModel(deps, userContent);
            modelName = mn;
            const revs = extractRevisions(reply) || [];
            items = normalizeToNativeItems(revs, el.text, sceneCode, el.proofId);
            if (typeof deps.log === "function") deps.log(`ai/stream el=${el.proofId} scope=${proofScope || "-"} textLen=${el.text.length} replyLen=${reply.length} parsed=${revs.length} mapped=${items.length}`);
          } catch (e) {
            if (typeof deps.log === "function") deps.log(`ai/stream element error: ${String(e && e.message).slice(0, 160)}`);
          }
          writeSseEvent(res, "analysis_delta", {
            request_id: requestId,
            trace_id: traceId,
            delta: JSON.stringify({ proof_id: el.proofId, items: items.length })
          });
          for (const it of items) {
            it.proof_id = el.proofId;
            allItems.push(it);
          }
        }
      } finally {
        clearInterval(pingTimer);
      }
      const typesUsed = {};
      for (const it of allItems) {
        const key = `${it.group}|${it.ability}|${it.type}`;
        typesUsed[key] = (typesUsed[key] || 0) + 1;
      }
      const charCount = elements.reduce((acc, el) => acc + el.text.length, 0);
      writeSseEvent(res, "proof_result", {
        request_id: requestId,
        trace_id: traceId,
        scene_code: sceneCode,
        proofread_progress: 100,
        last_stream_id: elements[elements.length - 1].proofId,
        char_count: charCount,
        types_used: typesUsed,
        result_list: allItems
      });
      writeSseEvent(res, "proof_finish", {
        request_id: requestId,
        trace_id: traceId,
        error_count: allItems.length,
        privilege_info: { auth_mode: "none", limit_msg: "" }
      });
      if (typeof deps.log === "function") deps.log(`ai/stream scene=${sceneCode} scope=${proofScope || "-"} mode=${proofMode || "-"} elements=${elements.length} items=${allItems.length} model=${modelName}`);
      return res.end();
    }

    /* ---------- C2) 取消 ---------- */
    if (pathname === "/api/v2/proofread/ai/cancel") {
      return finish(envelope({ cancelled: true }));
    }

    /* ---------- C3) explain / feedback / 词库 / default-config 兼容 ---------- */
    if (pathname === "/api/v2/proofread/ai/explain") {
      // 深度解释：把错误词 + 句子交给本地模型说明
      const sentence = String(body?.sentence || body?.sen_txt || "");
      const word = String(body?.word || body?.error_word || "");
      let explain = "";
      try {
        const { reply } = await callProofreadModel(deps, `请用一句话解释下面句子中「${word}」的问题：\n${sentence}`, {
          system: "你是中文写作顾问。请用一句话解释。直接输出解释文本，不要 JSON。"
        });
        explain = reply;
      } catch {
        explain = `建议修改「${word}」。`;
      }
      return finish(envelope({ explain, explain_retryable: false }));
    }
    if (pathname === "/api/v2/proofread/search" || pathname === "/api/v2/proofread/update" || pathname === "/api/v2/proofread/feedback") {
      return finish(envelope({}));
    }
    if (pathname === "/api/v2/proofread/default-config") {
      // stage59/59-B：按 KProofreadSettingsNetwork::onHttpDone (0xb73b0) 静态实测：
      // 响应体 data 字段为字符串（QJsonValue::toString 后交 0xa18b0 解密）；本地网关直接序列化为 JSON 字符串，
      // 配合 stage24_rewrite.js 对 0xa18b0 的明文 JSON 透传，返回 default_configs / consts / level_list。
      const trialMap = {
        fix_taskpane: "Trial",
        doc_check: "Trial",
        comment: "Trial",
        default: "Trial"
      };
      const defaultConfigs = [
        { ability: "AI_Word", ability_name: "字词错误", company_only: false, is_ai: true, enable: true, tip: "", is_deep_proofread: false, lang: "zh", lang_name: "中文", group: "commCheck", group_name: "常规检查", label: "commCheck" },
        { ability: "AI_Punctuation", ability_name: "标点符号", company_only: false, is_ai: true, enable: true, tip: "", is_deep_proofread: false, lang: "zh", lang_name: "中文", group: "commCheck", group_name: "常规检查", label: "commCheck" },
        { ability: "AI_Grammar", ability_name: "语法错误", company_only: false, is_ai: true, enable: true, tip: "", is_deep_proofread: false, lang: "zh", lang_name: "中文", group: "commCheck", group_name: "常规检查", label: "commCheck" },
        { ability: "AI_Official", ability_name: "公文规范", company_only: false, is_ai: true, enable: true, tip: "", is_deep_proofread: false, lang: "zh_CN", lang_name: "中文", group: "L1_Official", group_name: "公文校对", label: "govCheck" },
        { ability: "AI_English", ability_name: "英文错误", company_only: false, is_ai: true, enable: true, tip: "", is_deep_proofread: false, lang: "en", lang_name: "英文", group: "enCheck", group_name: "英文校对", label: "enCheck" }
      ];
      const cfgPayload = {
        default_configs: defaultConfigs,
        filters_configs: [],
        consts: {
          ai_word_count: 1000000000,
          ai_preview_word_count: 1000000000,
          ai_popup_word_count: 1000000000,
          ai_max_slice_word_count: 10000000
        },
        kproofread: {
          paymodel: trialMap,
          pst_pay_src: []
        },
        paymodel: {
          kproofread: {
            paymodel: trialMap,
            pst_pay_src: []
          }
        },
        paymodel_mode: "Trial",
        level_list: [
          { level: 1, level_name: "提示" },
          { level: 2, level_name: "一般" },
          { level: 3, level_name: "严重" }
        ],
        client_ability_level_list: [
          { ability: "AI_Word", level: 2, level_name: "一般" },
          { ability: "AI_Punctuation", level: 2, level_name: "一般" },
          { ability: "AI_Grammar", level: 2, level_name: "一般" },
          { ability: "AI_Official", level: 2, level_name: "一般" },
          { ability: "AI_English", level: 2, level_name: "一般" }
        ],
        ai_word_count: 1000000000,
        ai_max_slice_word_count: 10000000
      };
      return finish(envelope(JSON.stringify(cfgPayload), 0, "ok"));
    }
    if (pathname === "/api/v2/proofread/words") {
      // 词库查询（正词/错词/敏感词/领导词）兼容空库
      return finish(envelope({ word_list: [], has_error: false }));
    }

    /* ---------- D) decision：AI 校对面板会话收尾（confirm_action finish）---------- */
    if (pathname === "/office/v5/ai/aigc/completions/decision") {
      return finish(envelope({}));
    }

    /* 兜底（isProofreadAiPath 已过滤，理论不可达） */
    return finish(envelope({}));
  } catch (e) {
    /* 绝不 500：任何异常降级为空修订成功包 */
    try {
      if (typeof deps.log === "function") deps.log(`proofread handler error: ${String(e && e.message).slice(0, 200)}`);
      if (!res.headersSent) {
        return deps.sendJson(res, 200, envelope({
          stream_status: "done",
          message_data: { refined_data: { revisions: [] } },
          degraded: true,
          error: String(e && e.message).slice(0, 160)
        }));
      }
      try { res.end(); } catch { /* ignore */ }
    } catch { /* ignore */ }
  }
}
