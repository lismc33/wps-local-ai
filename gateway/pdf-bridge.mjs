// pdf-bridge.mjs — WPS PDF 组件 AI 路由处理模块（stage40 / Step 5C）
// 协议来源：WPS 12.1.0.30323 office6\addons\kwebaipdfinsight\entry.js、kpdfaigcbox\res\dist\entry.js
//           （与热更新池 kpdfaigcbox_3.1.0.28075 SHA256 一致）、kpdfcopilot.dll、kpdfaibookmark.dll、
//           kpdfaireference.dll、kpdfaisearch.dll 静态实测。
// 覆盖端点：
//   - /office/v5/ai/insights/conversation/chat（PDF AI 伴读问答/总结/翻译/解释，SSE，stream_status="reply"->"done"）
//   - /office/v5/ai/insights/conversation/sample_questions（PDF 推荐问题，SSE，stream_status="done"，sample_questions + ref_indexes + history_data）
//   - /office/v5/ai/insights/summarizer/summarize（PDF AI 悬浮框总结，SSE/JSON，stream_status="reply"->"done"）
//   - /office/v5/ai/aigc/completions/compose/kdocs-pdf/*（PDF 划词/写作/翻译/解释/改写，SSE/JSON）
//   - /office/v5/ai/aigc/completions/correct & /office/v5/ai/aigc/completions/correct/wps_pdf/*（PDF 校对/智能检索）
//   - /office/v5/ai/ext/config/function_list（stage42 起由 gateway\entitlement-stub.mjs 统一接管，本模块不再响应）
//   - /office/v5/ai/ext/file/{info, uploads, uploads/parts, uploads/complete, uploads/cancel}（云端文件上传/向量索引兼容降级）
//   - /office/v5/ai/generator/document/format & /office/v5/ai/generator/document/quote/{check, gen, query}（书签/文献引用）

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PDF_UPLOAD_DIR = process.env.DSH_PDF_UPLOAD_DIR || resolve(dirname(fileURLToPath(import.meta.url)), "..", ".cache", "pdf-uploads");
const recentPdfUploads = [];

function recordPdfUpload(entry) {
  recentPdfUploads.unshift(entry);
  if (recentPdfUploads.length > 24) recentPdfUploads.length = 24;
}

function getLatestUploadedPdfText(maxAgeMs = 5 * 60 * 1000) {
  const now = Date.now();
  const matched = recentPdfUploads
    .filter((item) => now - item.at <= maxAgeMs && item.text && item.text.trim())
    .slice(0, 12)
    .reverse();
  if (!matched.length) return "";
  return matched.map((it) => it.text.trim()).join("\n\n").slice(0, 12000);
}

async function extractTextFromImageWinOcr(filePath) {
  if (process.platform !== "win32" || process.env.DSH_PDF_LOCAL_OCR === "0") return "";
  const safePath = String(filePath || "").replace(/'/g, "''");
  if (!safePath) return "";
  const ps = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$m=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]",
    "function Aw($op,$t){$x=$m.MakeGenericMethod($t).Invoke($null,@($op));$x.Wait(-1)|Out-Null;$x.Result}",
    "[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime]|Out-Null",
    "[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]|Out-Null",
    `$sf=Aw ([Windows.Storage.StorageFile]::GetFileFromPathAsync('${safePath}')) ([Windows.Storage.StorageFile])`,
    "$st=Aw ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])",
    "$dc=Aw ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st)) ([Windows.Graphics.Imaging.BitmapDecoder])",
    "$bm=Aw ($dc.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])",
    "$out=@{}",
    "foreach($tag in @('zh-Hans-CN','en-US')){try{$e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($tag));if($e){$r=Aw ($e.RecognizeAsync($bm)) ([Windows.Media.Ocr.OcrResult]);$out[$tag]=$r.Text}}catch{}}",
    "ConvertTo-Json $out -Compress"
  ].join("; ");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", ps],
      { timeout: 8000, windowsHide: true, maxBuffer: 1024 * 1024 }
    );
    const parsed = JSON.parse(String(stdout || "{}").trim() || "{}");
    const zh = String(parsed["zh-Hans-CN"] || "").trim();
    const en = String(parsed["en-US"] || "").trim();
    if (!zh) return en.slice(0, 12000);
    if (!en) return zh.slice(0, 12000);
    const asciiWordsEn = (en.match(/[A-Za-z]{3,}/g) || []).length;
    const cjkCharsZh = (zh.match(/[\u4e00-\u9fff]/g) || []).length;
    const nonSpaceZh = zh.replace(/\s+/g, "").length || 1;
    // 若英文可读词较多且中文结果中汉字占比偏低，说明页面为英文，选用 en-US 避免中文误识别
    if (asciiWordsEn >= 6 && cjkCharsZh / nonSpaceZh < 0.35) {
      return en.slice(0, 12000);
    }
    return zh.slice(0, 12000);
  } catch {
    return "";
  }
}

function extractTextFromJsonNode(node, out) {
  if (!node || out.length > 600) return;
  if (typeof node === "string") {
    const s = node.trim();
    if (s && s.length >= 2 && !/^[0-9a-f-]{16,}$/i.test(s)) out.push(s);
    return;
  }
  if (Array.isArray(node)) {
    for (const it of node) extractTextFromJsonNode(it, out);
    return;
  }
  if (typeof node === "object") {
    for (const k of ["title", "text", "content", "paragraph", "paragraphs", "sentences", "rows", "cells", "pages", "blocks", "items", "data"]) {
      if (Object.prototype.hasOwnProperty.call(node, k)) {
        extractTextFromJsonNode(node[k], out);
      }
    }
  }
}

function extractTextFromUploadedPayload(buf, contentType) {
  const ct = String(contentType || "").toLowerCase();
  if (ct.startsWith("image/")) return "";
  const head = buf.subarray(0, 8).toString("latin1");
  if (head.startsWith("\x89PNG") || head.startsWith("\xff\xd8\xff") || head.startsWith("GIF8")) return "";
  const asText = buf.toString("utf8");
  const trimmed = asText.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const out = [];
      extractTextFromJsonNode(parsed, out);
      if (out.length) return out.join("\n").slice(0, 12000);
    } catch { /* ignore */ }
  }
  if (head.startsWith("%PDF-")) {
    const latin = buf.toString("latin1");
    const parts = [];
    for (const m of latin.matchAll(/\(([^()\\]{2,300})\)\s*Tj/g)) {
      parts.push(m[1]);
    }
    return parts.join(" ").slice(0, 12000);
  }
  if (ct.includes("text/") || ct.includes("json")) {
    return trimmed.slice(0, 12000);
  }
  return "";
}

async function readRawBuffer(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export function isPdfAiPath(pathname) {
  return (
    pathname.startsWith("/office/v5/ai/insights/") ||
    pathname.startsWith("/office/v5/ai/aigc/completions/compose/kdocs-pdf/") ||
    pathname === "/office/v5/ai/aigc/completions/correct" ||
    pathname.startsWith("/office/v5/ai/aigc/completions/correct/") ||
    pathname.startsWith("/office/v5/ai/ext/file/") ||
    pathname === "/office/v5/ai/generator/document/format" ||
    pathname === "/office/v5/ai/generator/document/upload_url_batch" ||
    pathname.startsWith("/office/v5/ai/generator/document/quote/") ||
    pathname.startsWith("/local/pdf-upload/")
  );
}

function makeEnvelope(data, code = 0, result = "success", msg = "") {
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
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

function parseJsonLoose(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*\r?\n?([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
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
  }
  return null;
}

/** 判断字符串是否更像云端 uploadId / fileId（而非真实 PDF 正文） */
function looksLikeOpaqueFileId(val) {
  const s = String(val || "").trim();
  if (!s) return false;
  if (s.length <= 80 && /^[A-Za-z0-9_\-:./]+$/.test(s) && !/\s/.test(s)) {
    // 短纯 ASCII 标识符（如 UUID / upload_xxx / 12345678）视为云端文件句柄
    if (/^[0-9a-f-]{16,}$/i.test(s) || /^(?:file|upload|doc|kdocs|pdf)[_\-:]/i.test(s) || /^\d{6,}$/.test(s)) {
      return true;
    }
  }
  return false;
}

/**
 * 提取 PDF 请求中的内联文本（选区文本 / 本地 file2json 文本 / 提示词）及云端 file_id 状态。
 */
function extractPdfContext(body) {
  const si = body?.session_info || {};
  const msg = si?.message || {};
  const userCandidates = [
    msg?.content,
    body?.question,
    body?.query,
    body?.instruction,
    body?.prompt,
    body?.input,
    body?.text,
    body?.content
  ];
  let userText = "";
  for (const c of userCandidates) {
    if (typeof c === "string" && c.trim()) {
      userText = c.trim();
      break;
    }
  }

  const refs = Array.isArray(si?.refs) ? si.refs : (Array.isArray(body?.refs) ? body.refs : []);
  const refTexts = [];
  let hasCloudFileRef = false;

  for (const r of refs) {
    if (!r) continue;
    if (typeof r === "string") {
      if (looksLikeOpaqueFileId(r)) hasCloudFileRef = true;
      else if (r.trim()) refTexts.push(r.trim());
      continue;
    }
    if (r.type === "file" || r?.attrs?.file_id || r?.file_id) {
      hasCloudFileRef = true;
    }
    const contentObj = r.content;
    const rawRefText =
      (typeof contentObj === "string" ? contentObj : "") ||
      (typeof contentObj?.content === "string" ? contentObj.content : "") ||
      (typeof r?.attrs?.text_content === "string" ? r.attrs.text_content : "") ||
      (typeof r?.text === "string" ? r.text : "");
    const trimmed = String(rawRefText || "").trim();
    if (trimmed) {
      const explicitTextType = contentObj?.content_type === "text" || r.type === "text";
      if (!explicitTextType && looksLikeOpaqueFileId(trimmed)) {
        hasCloudFileRef = true;
      } else {
        refTexts.push(trimmed);
      }
    }
  }

  const pushTextCandidate = (val) => {
    if (!val) return;
    let raw = "";
    if (typeof val === "string") {
      raw = val;
    } else if (typeof val === "object" && !Array.isArray(val)) {
      raw =
        (typeof val.text === "string" ? val.text : "") ||
        (typeof val.content === "string" ? val.content : "") ||
        (typeof val.text_content === "string" ? val.text_content : "") ||
        (typeof val.selected_text === "string" ? val.selected_text : "");
    }
    const trimmed = String(raw || "").trim();
    if (trimmed && !looksLikeOpaqueFileId(trimmed)) {
      refTexts.push(trimmed);
    }
  };

  // stage46：提取 context_info / quote / 划选文本作为可用正文文本，避免本地文件已有正文仍被误判为云端纯 file_id 降级
  pushTextCandidate(body?.context_info);
  pushTextCandidate(si?.context_info);
  pushTextCandidate(body?.quote_text);
  pushTextCandidate(body?.quote);
  pushTextCandidate(si?.quote_text);
  pushTextCandidate(si?.quote);
  pushTextCandidate(body?.selected_text);
  pushTextCandidate(body?.selection_text);
  pushTextCandidate(body?.select_content);
  pushTextCandidate(si?.selected_text);
  pushTextCandidate(si?.selection_text);

  const driveIds = Array.isArray(body?.drive_info?.file_ids)
    ? body.drive_info.file_ids.filter(Boolean)
    : [];
  const hasCloudFileId = Boolean(
    driveIds.length > 0 ||
    body?.file_id ||
    body?.upload_id ||
    hasCloudFileRef
  );

  const inlineText = refTexts.join("\n\n").slice(0, 8000);
  const curPage = body?.cur_page !== undefined && body?.cur_page !== null ? String(body.cur_page) : "";
  const systemPromptType = String(body?.system_prompt?.prompt_type || body?.system_prompt?.type || "").trim();
  const cloudFileOnly = hasCloudFileId && !inlineText;

  return {
    userText,
    inlineText,
    curPage,
    systemPromptType,
    hasCloudFileId,
    cloudFileOnly,
    driveIds
  };
}

/** 仅含云端 file_id 且用户消息未提供足够正文时的中文降级提示 */
function buildCloudFileDegradedMessage(sceneLabel = "PDF 全文理解") {
  return [
    `[本地网关提示] 当前「${sceneLabel}」请求仅包含 WPS 云端文件标识（file_id），未附带 PDF 正文文本。`,
    "WPS 原生全文向量索引依赖官方云端解析服务，本地模型无法直接读取云端私有 file_id。",
    "可用替代方式：",
    "1. 在 PDF 中框选/划选段落文本后触发「解释 / 翻译 / 总结 / 润色」（划词内容会随请求直接发给本地模型）；",
    "2. 将需要分析的 PDF 段落复制粘贴到当前对话框中直接提问。"
  ].join("\n");
}

function shouldDegradeCloudOnly(ctx, requireDocumentText = false) {
  if (!ctx.cloudFileOnly) return false;
  if (requireDocumentText) return true;
  if (!ctx.userText) return true;
  // 若用户消息较长（>120字），视作用户已直接粘贴文本，交给本地模型正常回答
  if (ctx.userText.length > 120) return false;
  // 短提问且带有明确依赖「本文/文档/PDF/全文/当前页」指向词时返回清晰降级说明
  if (/(本文|这篇|这份|文档|全文|当前页|第\s*\d+\s*页|总结一下|概括一下|提炼要点|核心内容|讲了什么|说了什么|pdf)/i.test(ctx.userText)) {
    return true;
  }
  return false;
}

async function askLocalModel(deps, messages) {
  const model = deps.getModel();
  const plan = await deps.callModel({ ...deps.config, model }, messages);
  const reply = typeof plan?.reply === "string"
    ? plan.reply.trim()
    : (plan && typeof plan === "object" ? JSON.stringify(plan) : String(plan || "").trim());
  return { reply, parsed: plan, modelName: String(model?.name || "local-model") };
}

function detectPdfTaskRole(pathname, systemPromptType) {
  const lower = `${pathname} ${systemPromptType}`.toLowerCase();
  if (lower.includes("translate") || lower.includes("fanyi")) {
    return "你是 WPS PDF 专业翻译助手。请准确、流畅地翻译用户提供的 PDF 文本，保留原有专业术语与格式层次。";
  }
  if (lower.includes("explain") || lower.includes("jieshi")) {
    return "你是 WPS PDF 阅读解释助手。请用通俗清晰的中文解释用户选中的 PDF 概念、段落或专业术语。";
  }
  if (lower.includes("summar") || lower.includes("summer") || lower.includes("zongjie") || lower.includes("abstract")) {
    return "你是 WPS PDF 文档总结助手。请基于提供的 PDF 文本提炼结构清晰的核心要点、关键结论与行动项，直接用中文输出摘要。";
  }
  if (lower.includes("correct") || lower.includes("proof")) {
    return "你是 WPS PDF 文本校对与检索助手。请准确识别文本中的问题或按要求完成语义检索与纠错。";
  }
  return "你是 WPS PDF AI 阅读与理解助手，擅长文档问答、内容总结、划词解释与中英互译。请基于提供的内容给出准确简洁的中文回答。";
}

function buildInsightsSseFrames(sessionId, msgId, reply, modelName, extra = {}) {
  const baseData = {
    pcv_session_id: sessionId,
    session_data: { session_id: sessionId },
    history_data: { id: msgId },
    prompt_data: { model: modelName, version: "local" },
    ref_indexes: [],
    suggest_questions: Array.isArray(extra.suggest_questions) ? extra.suggest_questions : [],
    ...(extra.degraded ? { degraded: true } : {})
  };
  const replyFrame = makeEnvelope({
    ...baseData,
    stream_status: "reply",
    message_data: {
      id: msgId,
      role: "assistant",
      content: { delta: reply, full: reply, reason: "", content_type: "text" },
      msg_finished: false
    }
  });
  const doneFrame = makeEnvelope({
    ...baseData,
    stream_status: "done",
    message_data: {
      id: msgId,
      role: "assistant",
      content: { delta: "", full: reply, reason: "", content_type: "text" },
      msg_finished: true
    }
  });
  return { replyFrame, doneFrame };
}

export async function handlePdfAi(req, res, pathname, deps) {
  /* ---------- 0. 本地 PDF 上传端点（PUT/POST /local/pdf-upload/<key>） ---------- */
  if (pathname.startsWith("/local/pdf-upload/")) {
    const key = pathname.slice("/local/pdf-upload/".length).replace(/[^a-zA-Z0-9._-]/g, "_") || `up-${Date.now()}`;
    const buf = await readRawBuffer(req);
    const ct = String(req.headers["content-type"] || "application/octet-stream");
    let savedPath = "";
    try {
      await mkdir(PDF_UPLOAD_DIR, { recursive: true });
      savedPath = join(PDF_UPLOAD_DIR, `${key}.dat`);
      await writeFile(savedPath, buf);
    } catch { /* ignore disk error */ }
    let extracted = extractTextFromUploadedPayload(buf, ct);
    const head = buf.subarray(0, 8).toString("latin1");
    const isImage = ct.toLowerCase().startsWith("image/") || head.startsWith("\x89PNG") || head.startsWith("\xff\xd8\xff") || head.startsWith("GIF8");
    if (!extracted && isImage && savedPath) {
      extracted = await extractTextFromImageWinOcr(savedPath);
    }
    recordPdfUpload({ key, at: Date.now(), bytes: buf.length, contentType: ct, text: extracted });
    try {
      console.log(`[pdf-bridge] local-upload key=${key} bytes=${buf.length} ct=${ct} textLen=${extracted.length}`);
    } catch { /* ignore */ }
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "etag": `"${key}"`
    });
    return res.end(JSON.stringify({ code: 0, result: "ok", msg: "", file_key: key, bytes: buf.length }));
  }

  const rawText = req.method === "GET" || req.method === "HEAD" ? "" : await deps.readText(req);
  let body = {};
  let encCtx = null;

  if (req.headers["x-encryption-algorithm"]) {
    try {
      const dec = await deps.decryptRequest(req, rawText);
      if (dec?.ctx) {
        body = dec.body || {};
        encCtx = dec.ctx;
      }
    } catch { /* fallback to plaintext below */ }
  }
  if (!encCtx && rawText) {
    try { body = JSON.parse(rawText); } catch { body = {}; }
  }

  const finishJson = (payload, status = 200) => {
    const isNativeGcm = encCtx?.algorithm === "AESGCM";
    let outPayload = payload;
    if (encCtx && payload && typeof payload === "object" && Object.prototype.hasOwnProperty.call(payload, "data")) {
      const innerText = JSON.stringify(payload.data);
      const enc = deps.encryptResponse(innerText, encCtx);
      if (enc) outPayload = { ...payload, data: enc };
    }
    if (isNativeGcm) {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*"
      });
      return res.end(JSON.stringify(outPayload));
    }
    return deps.sendJson(res, status, outPayload);
  };

  /* ---------- 0b. 批量上传地址申请（GET /office/v5/ai/generator/document/upload_url_batch） ---------- */
  if (pathname === "/office/v5/ai/generator/document/upload_url_batch") {
    const reqUrl = new URL(req.url || pathname, `http://${req.headers.host || "127.0.0.1:8788"}`);
    const countRaw = Number(reqUrl.searchParams.get("count") || 1);
    const count = Math.max(1, Math.min(20, Number.isFinite(countRaw) ? countRaw : 1));
    const hostHdr = String(req.headers.host || "127.0.0.1:8788");
    const links = [];
    for (let i = 0; i < count; i++) {
      const key = `local-pdf-${Date.now()}-${i}`;
      const ks3Link = `http://${hostHdr}/local/pdf-upload/${key}`;
      links.push({ ks3_link: ks3Link, file_key: key, url: ks3Link });
    }
    return finishJson(makeEnvelope({ links }, 0, "ok", ""));
  }

  if (process.env.DSH_PDF_SHAPE_LOG === "1") {
    const shape = (v, d = 0) => {
      if (typeof v === "string") return `s${v.length}`;
      if (Array.isArray(v)) return d > 3 ? "[]" : v.slice(0, 3).map((x) => shape(x, d + 1));
      if (v && typeof v === "object") return d > 3 ? "{}" : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, d + 1)]));
      return v;
    };
    try { console.log(`[pdf-bridge] body shape ${pathname} ${JSON.stringify(shape(body))}`); } catch { /* ignore */ }
    try {
      const pr = body?.system_prompt?.prompt_params?.prompt_replace;
      console.log(`[pdf-bridge] hint msg=${JSON.stringify(body?.session_info?.message?.content || "")} prompt_replace=${JSON.stringify(pr || {})}`);
    } catch { /* ignore */ }
  }
  const sessionId = String(body?.pcv_session_id || body?.session_info?.session_id || body?.session_id || `pdf-${Date.now()}`);
  const msgId = `pdf-msg-${Date.now()}`;
  const ctx = extractPdfContext(body);

  /* ---------- 1. PDF AI 伴读对话（/office/v5/ai/insights/conversation/chat，SSE，stream_status="reply"->"done"） ---------- */
  if (pathname === "/office/v5/ai/insights/conversation/chat") {
    let reply = "";
    let modelName = "local-model";
    let degraded = false;

    if (shouldDegradeCloudOnly(ctx, false)) {
      reply = buildCloudFileDegradedMessage("PDF 伴读问答");
      modelName = "local-degraded";
      degraded = true;
    } else {
      const userParts = [];
      if (ctx.curPage) userParts.push(`当前页码：第 ${ctx.curPage} 页`);
      if (ctx.inlineText) userParts.push(`PDF 参考文本：\n${ctx.inlineText}`);
      userParts.push(`用户问题：${ctx.userText || "请概括以上 PDF 内容的核心要点。"}`);
      const messages = [
        { role: "system", content: detectPdfTaskRole(pathname, ctx.systemPromptType) },
        { role: "user", content: userParts.join("\n\n") }
      ];
      try {
        const out = await askLocalModel(deps, messages);
        reply = out.reply || "已完成分析。";
        modelName = out.modelName;
      } catch (error) {
        reply = `[本地网关] PDF 模型调用失败：${error.message}（请检查 gateway/config.json 或右上角设置浮层）`;
        modelName = "local-fallback";
        degraded = true;
      }
    }

    const { replyFrame, doneFrame } = buildInsightsSseFrames(sessionId, msgId, reply, modelName, { degraded });
    const wantStream = body?.stream !== false;
    if (wantStream) {
      writeSseHeaders(res);
      writeSseData(res, replyFrame);
      writeSseData(res, doneFrame);
      return res.end();
    }
    return finishJson(doneFrame);
  }

  /* ---------- 2. PDF 伴读推荐问题（/office/v5/ai/insights/conversation/sample_questions，SSE） ---------- */
  if (pathname === "/office/v5/ai/insights/conversation/sample_questions") {
    let questions = [
      "请总结选中 PDF 段落的核心结论",
      "请解释这段文本中的关键专业术语",
      "请将选中内容翻译为流畅中文"
    ];
    let degraded = false;

    if (ctx.cloudFileOnly) {
      degraded = true;
      questions = [
        "（提示）划选 PDF 段落后可直接使用本地模型解释/翻译/总结",
        "粘贴任意 PDF 段落到对话框中提问",
        "当前处于本地模型模式，云端全文索引已自动降级"
      ];
    } else if (ctx.inlineText) {
      const messages = [
        {
          role: "system",
          content: '你是 PDF 阅读问题推荐助手。请根据给定的 PDF 文本，生成 3 个简洁的中文推荐阅读问题，只返回 JSON 字符串数组，例如：["问题1","问题2","问题3"]。'
        },
        { role: "user", content: ctx.inlineText.slice(0, 3000) }
      ];
      try {
        const out = await askLocalModel(deps, messages);
        const parsed = parseJsonLoose(out.reply);
        if (Array.isArray(parsed)) {
          const cleaned = parsed.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 5);
          if (cleaned.length) questions = cleaned;
        }
      } catch {
        degraded = true;
      }
    }

    // 严格匹配 kwebaipdfinsight/entry.js @842275 解析器：
    //   0 === f.code && !f.msg（msg 必须为空串）
    //   p.stream_status === "done"
    //   p.sample_questions (string[])
    //   p.ref_indexes.ref_pages / p.ref_indexes.ref_bndboxes（ref_indexes 必须为对象）
    //   p.history_data.id（history_data 必须为对象）
    const donePayload = makeEnvelope({
      stream_status: "done",
      pcv_session_id: sessionId,
      history_data: { id: msgId },
      sample_questions: questions,
      ref_indexes: { ref_pages: [], ref_bndboxes: [] },
      ...(degraded ? { degraded: true } : {})
    }, 0, "success", "");

    const wantStream = body?.stream !== false;
    if (wantStream) {
      writeSseHeaders(res);
      writeSseData(res, donePayload);
      return res.end();
    }
    return finishJson(donePayload);
  }

  /* ---------- 3. PDF 总结 / 划词写作翻译解释 / 校对检索 ---------- */
  if (
    pathname === "/office/v5/ai/insights/summarizer/summarize" ||
    pathname.startsWith("/office/v5/ai/insights/") ||
    pathname.startsWith("/office/v5/ai/aigc/completions/compose/kdocs-pdf/") ||
    pathname === "/office/v5/ai/aigc/completions/correct" ||
    pathname.startsWith("/office/v5/ai/aigc/completions/correct/")
  ) {
    const isSummarize = pathname.includes("/summarizer/summarize");
    let reply = "";
    let modelName = "local-model";
    let degraded = false;

    if (shouldDegradeCloudOnly(ctx, isSummarize)) {
      reply = buildCloudFileDegradedMessage(isSummarize ? "PDF 文档总结" : "PDF AI 内容处理");
      modelName = "local-degraded";
      degraded = true;
    } else {
      const userParts = [];
      const uploadedText = !ctx.inlineText ? getLatestUploadedPdfText() : "";
      if (ctx.inlineText) userParts.push(`选中/引用 PDF 文本：\n${ctx.inlineText}`);
      else if (uploadedText) userParts.push(`PDF 文档正文内容：\n${uploadedText}`);
      if (ctx.userText) userParts.push(`用户指令：${ctx.userText}`);
      if (!userParts.length) userParts.push("请对当前内容进行简洁清晰的总结。");
      const messages = [
        { role: "system", content: detectPdfTaskRole(pathname, ctx.systemPromptType) },
        { role: "user", content: userParts.join("\n\n") }
      ];
      try {
        const out = await askLocalModel(deps, messages);
        reply = out.reply || "已完成处理。";
        modelName = out.modelName;
      } catch (error) {
        reply = `[本地网关] PDF AI 调用失败：${error.message}（请检查 gateway/config.json 或右上角设置浮层）`;
        modelName = "local-fallback";
        degraded = true;
      }
    }

    const { replyFrame, doneFrame } = buildInsightsSseFrames(sessionId, msgId, reply, modelName, { degraded });
    const wantStream = body?.stream === true || String(req.headers.accept || "").includes("text/event-stream");
    if (wantStream) {
      writeSseHeaders(res);
      writeSseData(res, replyFrame);
      writeSseData(res, doneFrame);
      return res.end();
    }
    return finishJson(doneFrame);
  }

  /* ---------- 4. 云端文件上传 / 向量索引接口（/office/v5/ai/ext/file/*，兼容降级防白屏） ---------- */
  if (pathname.startsWith("/office/v5/ai/ext/file/")) {
    const fileId = String(body?.file_id || body?.upload_id || `local-pdf-${Date.now()}`);
    return finishJson(makeEnvelope({
      file_id: fileId,
      upload_id: fileId,
      status: "degraded",
      degraded: true,
      message: "当前处于本地模型模式，WPS 云端 PDF 文件上传与向量索引已降级；请划选文本或粘贴段落直接使用本地模型"
    }));
  }

  /* ---------- 5. PDF 书签/大纲与文献引用扩展接口（kpdfaibookmark / kpdfaireference） ---------- */
  if (
    pathname === "/office/v5/ai/generator/document/format" ||
    pathname.startsWith("/office/v5/ai/generator/document/quote/")
  ) {
    if (ctx.cloudFileOnly || (!ctx.inlineText && !ctx.userText)) {
      return finishJson(makeEnvelope({
        session_id: sessionId,
        status: "degraded",
        degraded: true,
        items: [],
        quotes: [],
        bookmarks: [],
        message: buildCloudFileDegradedMessage(pathname.includes("/quote/") ? "PDF 文献引用生成" : "PDF 智能书签/排版")
      }));
    }
    const messages = [
      {
        role: "system",
        content: pathname.includes("/quote/")
          ? "你是学术文献引用助手。请根据给定的 PDF 文本提取标准参考文献引用格式（GB/T 7714 与 APA）。"
          : "你是 PDF 目录书签提取助手。请根据给定的文本提炼简洁的多级目录结构。"
      },
      { role: "user", content: [ctx.inlineText, ctx.userText].filter(Boolean).join("\n\n").slice(0, 6000) }
    ];
    try {
      const out = await askLocalModel(deps, messages);
      return finishJson(makeEnvelope({
        session_id: sessionId,
        content: out.reply,
        model: out.modelName,
        items: [],
        quotes: [],
        bookmarks: []
      }));
    } catch (error) {
      return finishJson(makeEnvelope({
        session_id: sessionId,
        degraded: true,
        items: [],
        quotes: [],
        bookmarks: [],
        message: `[本地网关] PDF 文档扩展调用失败：${error.message}`
      }));
    }
  }

  /* ---------- 6. 其它 PDF AI 子路径兼容降级 ---------- */
  return finishJson(makeEnvelope({
    session_id: sessionId,
    degraded: true,
    message: `本地网关已接管 PDF AI（路径 ${pathname} 已返回兼容响应）`
  }));
}
