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

import { makeProofreadErrorId } from "./proofread-util.mjs";

/* ---------------- 路由判定 ---------------- */

const PROOFREAD_INTENTION_RE = /doccorrect|aispellcheck|proofread|official_review|greview|ai_spellcheck|proactive_correct|text_correct/i;

export function isProofreadAiPath(pathname) {
  return (
    pathname === "/office/v5/ai/aigc/text/correct" ||
    pathname === "/office/v5/ai/aigc/text/proofread" ||
    pathname === "/office/v5/ai/aigc/completions/decision" ||
    pathname === "/office/v5/ai/aigc/completions/correct" || // 注意：正确路由在 pdf-bridge 之前由 server.mjs 判定顺序保证
    pathname === "/api/v2/proofread/ai/stream" ||
    pathname === "/api/v2/proofread/ai/cancel" ||
    pathname === "/api/v2/proofread/search" ||
    pathname === "/api/v2/proofread/update" ||
    pathname === "/api/v2/proofread/words" ||
    pathname === "/api/v2/proofread/default-config" ||
    pathname === "/api/v2/proofread/feedback" ||
    pathname === "/api/v2/proofread/ai/explain"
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

function writeSseData(res, obj) {
  try {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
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

/** 从模型回复中提取修订 JSON 数组（容错：包裹对象 / 数组 / 单对象）。 */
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
  }
  return null;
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

/** 从 /api/v2/proofread/ai/stream 请求体取 elements[] 正文。 */
function extractAiStreamElements(body) {
  const els = Array.isArray(body?.elements) ? body.elements : [];
  return els
    .map((el, idx) => ({
      text: String(el?.text || ""),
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
  for (const r of revisions) {
    if (!r || typeof r !== "object") continue;
    let errorWord = String(r.error_word ?? r.word ?? r.original ?? "").trim();
    let start = Number.isFinite(Number(r.start)) ? Number(r.start) : -1;
    let end = Number.isFinite(Number(r.end)) ? Number(r.end) : -1;
    if ((!errorWord || start < 0 || end <= start) && typeof r.sentence === "string" && r.sentence) {
      // 兜底：只有句子级修订时，把整句作为一个条目
      const idx = text.indexOf(r.sentence);
      if (idx >= 0) {
        start = idx;
        end = idx + r.sentence.length;
        errorWord = r.sentence;
      }
    }
    if (!errorWord || start < 0 || end <= start || start >= text.length) continue;
    // 位置自愈：若原文片段与 error_word 不一致，尝试按 error_word 重定位
    if (text.slice(start, end) !== errorWord) {
      const idx2 = text.indexOf(errorWord, Math.max(0, start - 40));
      if (idx2 >= 0) {
        start = idx2;
        end = idx2 + errorWord.length;
      }
    }
    const candidates = Array.isArray(r.candidate_list)
      ? r.candidate_list.map((c) => String(c)).filter(Boolean).slice(0, 5)
      : (r.suggestList || r.suggests || []).map((c) => String(c || c?.word || "")).filter(Boolean).slice(0, 5);
    const typeName = String(r.type_name || r.errorType || "拼写或用词");
    const level = Number.isFinite(Number(r.level)) ? Number(r.level) : 2;
    items.push({
      /* kwpsaiwritingsuggest.dll KSpellCheckOrchestrator 消费键（0x8fc40 起解析器实测） */
      absolute_start: start,
      absolute_end: end,
      wt: errorWord,
      sp: String(candidates[0] || ""),
      /* 通用键（AI 校对面板 result_list / 公文校对 ai/stream 复用） */
      start,
      end,
      group: String(r.group || "doc_check"),
      group_name: String(r.group_name || "文档校对"),
      ability: String(r.ability || r.type || "typo"),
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
      sentence: String(r.sentence || text.slice(Math.max(0, start - 20), Math.min(text.length, end + 20))),
      inner_start: Number.isFinite(Number(r.inner_start)) ? Number(r.inner_start) : 0,
      inner_end: Number.isFinite(Number(r.inner_end)) ? Number(r.inner_end) : end - start,
      priority: Number.isFinite(Number(r.priority)) ? Number(r.priority) : 5,
      error_count: 1
    });
  }
  return items;
}

/* ---------------- handler ---------------- */

export async function handleProofreadAi(req, res, pathname, deps) {
  try {
    const isRead = req.method === "GET" || req.method === "HEAD";
    const rawText = isRead ? "" : await deps.readText(req);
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
      const requestId = String(body?.request_id || makeId("req"));
      const traceId = String(body?.trace_id || makeId("trace"));
      const docName = String(body?.doc_name || "");
      writeSseHeaders(res);
      if (!elements.length) {
        writeSseData(res, envelope({ event_type: "error", err_code: 400, err_msg: "elements is empty" }, 0));
        return res.end();
      }
      writeSseData(res, envelope({
        event_type: "analysis_start",
        request_id: requestId,
        trace_id: traceId
      }));
      const allItems = [];
      let modelName = "local-model";
      for (const el of elements) {
        let items = [];
        try {
          const userContent = [
            `文档=${docName}`,
            el.elementType === "heading" ? `（标题 heading_level=${el.headingLevel ?? ""}）` : "",
            `待校对片段：\n${el.text}`
          ].filter(Boolean).join("\n");
          const { reply, modelName: mn } = await callProofreadModel(deps, userContent);
          modelName = mn;
          const revs = extractRevisions(reply) || [];
          items = normalizeToNativeItems(revs, el.text, sceneCode, el.proofId);
        } catch (e) {
          if (typeof deps.log === "function") deps.log(`ai/stream element error: ${String(e && e.message).slice(0, 160)}`);
        }
        writeSseData(res, envelope({
          event_type: "analysis_delta",
          request_id: requestId,
          trace_id: traceId,
          delta: JSON.stringify({ proof_id: el.proofId, items: items.length })
        }));
        for (const it of items) {
          it.proof_id = el.proofId;
          it.sentence = el.text.slice(Math.max(0, it.start - 20), Math.min(el.text.length, it.end + 20));
          allItems.push(it);
        }
      }
      const typesUsed = {};
      for (const it of allItems) {
        const key = `${it.group}|${it.ability}|${it.type}`;
        typesUsed[key] = (typesUsed[key] || 0) + 1;
      }
      const charCount = elements.reduce((acc, el) => acc + el.text.length, 0);
      writeSseData(res, envelope({
        event_type: "proof_result",
        request_id: requestId,
        trace_id: traceId,
        scene_code: sceneCode,
        proofread_progress: 100,
        last_stream_id: elements[elements.length - 1].proofId,
        char_count: charCount,
        types_used: typesUsed,
        result_list: allItems
      }));
      writeSseData(res, envelope({
        event_type: "proof_finish",
        request_id: requestId,
        trace_id: traceId,
        error_count: allItems.length,
        privilege_info: { auth_mode: "none", limit_msg: "" }
      }));
      if (typeof deps.log === "function") deps.log(`ai/stream scene=${sceneCode} elements=${elements.length} items=${allItems.length} model=${modelName}`);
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
      // stage59：paymodel 结构按 KProofreadPayModelManager::loadSetting 静态实测
      // （json["kproofread"]["paymodel"] 为 src->plan 映射；plan="Trial" 走试用发放链路；
      //   无数据时 DLL 设 all-front-pay，即点「开始修改」直接弹权益窗）。
      const trialMap = {
        fix_taskpane: "Trial",
        doc_check: "Trial",
        comment: "Trial",
        default: "Trial"
      };
      return finish(envelope({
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
        level_list: [],
        client_ability_level_list: [],
        ai_word_count: 1000000000,
        ai_max_slice_word_count: 10000000
      }));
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
