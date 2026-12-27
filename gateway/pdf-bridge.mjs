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
import { statSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";

const execFileAsync = promisify(execFile);
const PDF_UPLOAD_DIR = process.env.DSH_PDF_UPLOAD_DIR || resolve(dirname(fileURLToPath(import.meta.url)), "..", ".cache", "pdf-uploads");
const recentPdfUploads = [];

/* stage53 (42-K/v1.2.4)：kaichatclient.DLL 扫描件「全文总结」前置的 /office/v5/ai/ext/file/* 云端解析
 * 上传协议本地实现（协议读自 WPS 前端 chunk-vendors.js @2103531 / ai-search-box-function-area-dbc0f7.js
 * @2888；请求体为 kaichatclient 事件包裹或直出 JSON，两种 shape 兼容解析）。
 * uploads → parts(×N, base64 分片) → complete → info；complete 拼接后走 extractTextByPageWinOcr /
 * extractTextFromUploadedPayload，正文按 file_id 记入内存索引供 summarize/docsummerize 分支取用。 */
const EXT_UPLOAD_CHUNK_SIZE = 4 * 1024 * 1024; // 4MB：引导客户端减少 parts 次数（官方默认分片更小）
const EXT_UPLOAD_MAX_ENTRIES = 64;             // 内存登记上限，超出淘汰最旧（含临时分片目录清理）
const EXT_UPLOAD_TEXT_TTL_MS = 30 * 60 * 1000; // file_id → OCR 文本索引有效期
const extUploads = new Map();   // uploadId -> {uploadId, at, fileName, ext, md5, dir, chunks:Map, complete, fileId, bytes}
const extOcrTexts = new Map();  // fileId -> {text, uploadId, fileName, at, bytes}
const kdcCatalogCache = new Map(); // kdcId -> { json: string, at: number }
let extDecryptWarnCount = 0;    // 解密失败诊断只告警前 3 次
let extShapeLogCount = 0;       // 解密后顶层字段形状只记录前 3 次（字段名+长度，不落内容）

function randExtToken() {
  return Math.random().toString(36).slice(2, 10);
}

function pruneExtUploads() {
  while (extUploads.size > EXT_UPLOAD_MAX_ENTRIES) {
    const oldestKey = extUploads.keys().next().value;
    const oldest = extUploads.get(oldestKey);
    extUploads.delete(oldestKey);
    if (oldest?.dir) {
      rm(oldest.dir, { recursive: true, force: true }).catch(() => { /* cleanup best-effort */ });
    }
  }
  while (extOcrTexts.size > EXT_UPLOAD_MAX_ENTRIES) {
    extOcrTexts.delete(extOcrTexts.keys().next().value);
  }
}

function extUploadDirFor(uploadId) {
  const safe = String(uploadId || "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return join(PDF_UPLOAD_DIR, `ext-${safe}`);
}

/** 兼容三种请求 shape：直出 {upload_id,...}、{data:{...}} 包裹、{event_data:{...}}/action 包裹。 */
function unwrapExtBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (has("upload_id") || has("chunk_number") || has("upload_file_id") || has("file_name") || has("md5")) return body;
  if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) return body.data;
  if (body.event_data && typeof body.event_data === "object" && !Array.isArray(body.event_data)) return body.event_data;
  return body;
}

/** parts 分片解码：base64（兼容 data: 前缀的 base64 头，忽略空串与空白）。 */
function decodeExtPartData(raw) {
  if (typeof raw !== "string" || !raw.trim()) return { buf: Buffer.alloc(0), empty: true };
  let s = raw.trim();
  const m = /^data:[^;]+;base64,([\s\S]*)$/i.exec(s);
  if (m) s = m[1];
  s = s.replace(/\s+/g, "");
  if (!s) return { buf: Buffer.alloc(0), empty: true };
  const buf = Buffer.from(s, "base64");
  return { buf, empty: buf.length === 0 };
}

async function saveExtChunkFile(dir, chunkNumber, buf) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `part-${String(chunkNumber).padStart(6, "0")}.bin`), buf);
}

async function combineExtChunks(entry) {
  const numbers = [...entry.chunks.keys()].sort((a, b) => a - b);
  const parts = [];
  let total = 0;
  for (const n of numbers) {
    const one = await readFile(join(entry.dir, `part-${String(n).padStart(6, "0")}.bin`));
    parts.push(one);
    total += one.length;
  }
  return { buf: Buffer.concat(parts), total, numbers };
}

/** 按 file_id / upload_id 查最近一次 ext 上传的正文（超 TTL 或无记录返回 ""）。 */
export function findPdfTextById(ids) {
  const now = Date.now();
  for (const rawId of ids || []) {
    const id = String(rawId || "").trim();
    if (!id) continue;
    const rec = extOcrTexts.get(id);
    if (rec?.text && rec.text.trim() && now - rec.at <= EXT_UPLOAD_TEXT_TTL_MS) return rec.text;
    const hit = recentPdfUploads.find((it) =>
      (it.fileId === id || it.key === `ext-${id}`) && it.text && it.text.trim() && now - it.at <= EXT_UPLOAD_TEXT_TTL_MS
    );
    if (hit) return hit.text;
  }
  return "";
}

/* stage50 (42-H1/v1.2.2)：扫描件 OCR。图片页交给 gateway\extract-winocr.ps1（Windows.Media.Ocr
 * + 2x 预放大）；扫描版 PDF（无文字流）先用便携 static-python 的 PyMuPDF 逐页栅格化再逐页 OCR。
 * 审计只落 hook\pdf_ocr.log（DSH_PDF_OCR_LOG 可覆盖）的字段行，绝不落 OCR 全文/Cookie/token。 */
const OCR_SCRIPT = fileURLToPath(new URL("./extract-winocr.ps1", import.meta.url));
const OCR_TOTAL_TIMEOUT_MS = Math.max(5000, Number(process.env.DSH_PDF_OCR_TIMEOUT_MS || 20000));
const OCR_PER_PAGE_TIMEOUT_MS = 8000;
const OCR_MAX_PAGES = Math.max(1, Number(process.env.DSH_PDF_OCR_MAX_PAGES || 6));
const PDF_OCR_LOG = process.env.DSH_PDF_OCR_LOG || join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "hook", "pdf_ocr.log");
const PY_RASTER_CODE = [
  "import sys, os",
  "import pymupdf",
  "doc = pymupdf.open(sys.argv[1])",
  "out_dir = sys.argv[2]",
  "mat = pymupdf.Matrix(1.5, 1.5)",
  "count = 0",
  "for page in doc:",
  "    pix = page.get_pixmap(matrix=mat, alpha=False)",
  "    if pix.width > 3200 or pix.height > 3200:",
  "        r = 3200.0 / max(pix.width, pix.height)",
  "        pix = page.get_pixmap(matrix=pymupdf.Matrix(1.5 * r, 1.5 * r), alpha=False)",
  "    pix.save(os.path.join(out_dir, 'page-%04d.png' % (count + 1)))",
  "    count += 1",
  "print(count)"
].join("\n");

function pickOcrPython() {
  if (process.env.DSH_PDF_OCR_PYTHON) return process.env.DSH_PDF_OCR_PYTHON;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const candidates = [
    join(root, "runtime", "static-python", "python.exe"),
    join(root, "runtime", "python", "python.exe")
  ];
  for (const c of candidates) {
    try {
      if (statSync(c).isFile()) return c;
    } catch { /* try next */ }
  }
  return "python";
}

function recordPdfUpload(entry) {
  recentPdfUploads.unshift(entry);
  if (recentPdfUploads.length > 24) recentPdfUploads.length = 24;
}

export function getLatestUploadedPdfText(maxAgeMs = 5 * 60 * 1000, maxChars = 12000) {
  const now = Date.now();
  const matched = recentPdfUploads
    .filter((item) => now - item.at <= maxAgeMs && item.text && item.text.trim())
    .slice(0, 12)
    .reverse();
  if (!matched.length) return "";
  return matched.map((it) => it.text.trim()).join("\n\n").slice(0, maxChars);
}

/** stage63: 仅返回最近一次有效上传文档（含时间戳与文件名），避免跨标签页切换时混入旧文档正文。 */
export function getLatestUploadedDocEntry(maxAgeMs = 10 * 60 * 1000, maxChars = 12000) {
  const now = Date.now();
  for (const item of recentPdfUploads) {
    if (!item || now - item.at > maxAgeMs) continue;
    const text = String(item.text || "").trim();
    if (!text) continue;
    return {
      text: text.slice(0, maxChars),
      fileName: String(item.fileName || ""),
      ext: String(item.ext || ""),
      at: Number(item.at || 0)
    };
  }
  return null;
}

async function runWinOcrOnImage(imagePath) {
  if (process.platform !== "win32") return { text: "", langUsed: "", error: "non-win32" };
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", OCR_SCRIPT, "-ImagePath", imagePath],
      { timeout: OCR_PER_PAGE_TIMEOUT_MS, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
    );
    let parsed = null;
    try { parsed = JSON.parse(String(stdout || "").trim()); } catch { /* bad output */ }
    if (!parsed || typeof parsed.ok !== "boolean") {
      return { text: "", langUsed: "", error: "bad-ocr-output" };
    }
    return { text: String(parsed.text || ""), langUsed: String(parsed.langUsed || ""), error: parsed.ok ? "" : String(parsed.error || "no-text") };
  } catch (error) {
    return { text: "", langUsed: "", error: String(error && error.message || "ocr-failed").slice(0, 200) };
  }
}

async function rasterPdfPagesToPngs(pdfPath) {
  const outDir = await mkdtemp(join(tmpdir(), "dsh-pdf-ocr-"));
  const { stdout } = await execFileAsync(
    pickOcrPython(),
    ["-c", PY_RASTER_CODE, pdfPath, outDir],
    { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 }
  );
  const count = parseInt(String(stdout || "").trim(), 10) || 0;
  return { outDir, count };
}

async function extractTextByPageWinOcr(savedPath, isPdf) {
  const started = Date.now();
  const pages = [];
  const langs = [];
  let text = "";
  let truncated = false;
  let rasterDir = "";
  try {
    if (isPdf) {
      const raster = await rasterPdfPagesToPngs(savedPath);
      rasterDir = raster.outDir;
      if (!raster.count) {
        return { text: "", pages: [], langUsed: "", elapsedMs: Date.now() - started, byOcr: false, truncated: false, error: "no-pages" };
      }
      const limit = Math.min(raster.count, OCR_MAX_PAGES);
      truncated = raster.count > limit;
      for (let i = 1; i <= limit; i++) {
        if (Date.now() - started > OCR_TOTAL_TIMEOUT_MS) { truncated = true; break; }
        const pagePath = join(rasterDir, `page-${String(i).padStart(4, "0")}.png`);
        const one = await runWinOcrOnImage(pagePath);
        if (one.text) {
          pages.push({ page: i, chars: one.text.length });
          if (one.langUsed) langs.push(one.langUsed);
          text += (text ? "\n\n" : "") + one.text;
          if (text.length >= 12000) { text = text.slice(0, 12000); break; }
        }
      }
    } else {
      const one = await runWinOcrOnImage(savedPath);
      if (one.text) {
        pages.push({ page: 1, chars: one.text.length });
        if (one.langUsed) langs.push(one.langUsed);
        text = one.text.slice(0, 12000);
      }
    }
  } finally {
    if (rasterDir) {
      try { await rm(rasterDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  let langUsed = "";
  if (langs.length) {
    const freq = {};
    for (const l of langs) freq[l] = (freq[l] || 0) + 1;
    langUsed = Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0] || "";
  }
  return { text, pages, langUsed, elapsedMs: Date.now() - started, byOcr: text.length > 0, truncated };
}

function appendPdfOcrLog(entry) {
  try {
    const dir = dirname(PDF_OCR_LOG);
    mkdir(dir, { recursive: true })
      .then(() => appendFile(PDF_OCR_LOG, `${JSON.stringify(entry)}\n`, "utf8"))
      .catch(() => { /* audit log must never break uploads */ });
  } catch { /* ignore */ }
}

function extractTextFromJsonNode(node, out, depth = 0) {
  if (node === null || node === undefined || out.length > 800 || depth > 12) return;
  if (typeof node === "string") {
    const s = node.trim();
    if (s && s.length >= 1 && !/^[0-9a-f-]{24,}$/i.test(s) && !/^https?:\/\//i.test(s)) out.push(s);
    return;
  }
  if (typeof node === "number" && Number.isFinite(node)) {
    out.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const it of node) {
      if (out.length > 800) break;
      extractTextFromJsonNode(it, out, depth + 1);
    }
    return;
  }
  if (typeof node === "object") {
    const preferred = [
      "title", "name", "sheet_name", "sheetName", "text", "content", "value", "v", "t",
      "paragraph", "paragraphs", "sentences", "rows", "cells", "values", "sheets",
      "columns", "headers", "pages", "blocks", "items", "data", "tables", "table"
    ];
    let hit = false;
    for (const k of preferred) {
      if (Object.prototype.hasOwnProperty.call(node, k)) {
        hit = true;
        extractTextFromJsonNode(node[k], out, depth + 1);
      }
    }
    if (!hit) {
      for (const [k, v] of Object.entries(node)) {
        if (out.length > 800) break;
        if (/^(?:id|uuid|md5|hash|style|font|color|border|width|height|format|type|code|index|row_idx|col_idx)$/i.test(k)) continue;
        extractTextFromJsonNode(v, out, depth + 1);
      }
    }
  }
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    });
}

/** 纯 Node 读取 ZIP 中央目录并解压匹配文件（支持 method 0 stored / method 8 deflate，不依赖外部工具）。 */
function readZipEntriesByMatcher(buf, matchFn) {
  const results = [];
  if (!Buffer.isBuffer(buf) || buf.length < 22) return results;
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return results;
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  let p = cdOffset;
  const cdEnd = Math.min(buf.length, cdOffset + cdSize);
  while (p + 46 <= cdEnd) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (!matchFn(name)) continue;
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) continue;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    try {
      const data = method === 0 ? comp : (method === 8 ? inflateRawSync(comp) : null);
      if (data) results.push({ name, data });
    } catch { /* skip corrupt entry */ }
  }
  return results;
}

/** stage60：解析 OOXML（.docx / .pptx / .xlsx）ZIP 二进制正文，返回全文纯文本（保留段落换行）。 */
function extractTextFromZipOoxml(buf, maxChars = 200000) {
  const entries = readZipEntriesByMatcher(buf, (name) =>
    name === "word/document.xml" ||
    /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
    name === "xl/sharedStrings.xml"
  );
  if (!entries.length) return "";
  const docEntry = entries.find((e) => e.name === "word/document.xml");
  if (docEntry) {
    const xml = docEntry.data.toString("utf8");
    const paras = [];
    for (const rawPara of xml.split(/<\/w:p>/)) {
      let line = "";
      for (const m of rawPara.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g)) {
        if (m[1] !== undefined) line += m[1];
        else if (m[0].startsWith("<w:tab")) line += "\t";
        else line += "\n";
      }
      const cleaned = decodeXmlEntities(line).trim();
      if (cleaned) paras.push(cleaned);
    }
    return paras.join("\n").slice(0, maxChars);
  }
  const slideEntries = entries
    .filter((e) => /^ppt\/slides\/slide(\d+)\.xml$/i.test(e.name))
    .sort((a, b) => Number(a.name.match(/\d+/)?.[0] || 0) - Number(b.name.match(/\d+/)?.[0] || 0));
  if (slideEntries.length) {
    const out = [];
    for (const sl of slideEntries) {
      const xml = sl.data.toString("utf8");
      const texts = [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
        .map((m) => decodeXmlEntities(m[1]).trim())
        .filter(Boolean);
      if (texts.length) out.push(texts.join(" "));
    }
    return out.join("\n").slice(0, maxChars);
  }
  const ssEntry = entries.find((e) => e.name === "xl/sharedStrings.xml");
  if (ssEntry) {
    const xml = ssEntry.data.toString("utf8");
    const texts = [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((m) => decodeXmlEntities(m[1]).trim())
      .filter(Boolean);
    return texts.join("\n").slice(0, maxChars);
  }
  return "";
}

export function extractTextFromUploadedPayload(buf, contentType, extHint = "") {
  const ct = String(contentType || "").toLowerCase();
  if (ct.startsWith("image/")) return "";
  const head = buf.subarray(0, 8).toString("latin1");
  if (head.startsWith("\x89PNG") || head.startsWith("\xff\xd8\xff") || head.startsWith("GIF8")) return "";
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const ooxml = extractTextFromZipOoxml(buf, 200000);
    if (ooxml) return ooxml;
  }
  const asText = buf.toString("utf8");
  const trimmed = asText.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const out = [];
      extractTextFromJsonNode(parsed, out);
      if (out.length) return out.join("\n").slice(0, 200000);
    } catch { /* ignore */ }
  }
  if (head.startsWith("%PDF-")) {
    const latin = buf.toString("latin1");
    const parts = [];
    for (const m of latin.matchAll(/\(([^()\\]{2,300})\)\s*Tj/g)) {
      parts.push(m[1]);
    }
    return parts.join(" ").slice(0, 200000);
  }
  if (ct.includes("text/") || ct.includes("json")) {
    return trimmed.slice(0, 200000);
  }
  if (/^(?:txt|md|csv|log|xml|html|htm)$/i.test(String(extHint || ""))) {
    const sample = buf.subarray(0, Math.min(buf.length, 1024));
    if (!sample.includes(0)) {
      if (/^(?:html|htm)$/i.test(String(extHint || "")) || /^<(?:!doctype|html|body|h1\s+data-id)/i.test(trimmed)) {
        const stripped = trimmed
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        return decodeXmlEntities(stripped).slice(0, 200000);
      }
      return trimmed.slice(0, 200000);
    }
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
    pathname.startsWith("/office/v5/ai/generator/document/format/") ||
    pathname.startsWith("/office/v5/ai/generator/document/point/") ||
    pathname === "/office/v5/ai/generator/document/refresh_ks3link" ||
    pathname === "/office/v5/ai/generator/document/upload_url_batch" ||
    pathname.startsWith("/office/v5/ai/generator/document/quote/") ||
    pathname.startsWith("/local/pdf-upload/") ||
    pathname.startsWith("/local/pdf-kdc/") ||
    pathname.startsWith("/local/pdf-file/")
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
    // 短纯 ASCII 标识符（如 UUID / upload_xxx / dsh-file-xxx / 12345678）视为云端或本地上传文件句柄
    if (/^[0-9a-f-]{16,}$/i.test(s) || /^(?:file|upload|doc|kdocs|pdf|dsh-file|dsh-ext)[_\-:]/i.test(s) || /^\d{6,}$/.test(s)) {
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

  /* stage53：kaichatclient 直发的 ext/file 后续请求常以 upload_file_id / file_id 指向本次
   * ext 上传；这里先于 refs 解析收集，供 summarize/docsummerize 按 id 取 OCR 正文。 */
  const extIds = [];
  for (const cand of [
    body?.upload_file_id, body?.file_id, si?.upload_file_id, si?.file_id,
    body?.session_info?.message?.content
  ]) {
    if (typeof cand === "string" && looksLikeOpaqueFileId(cand)) {
      extIds.push(cand);
      if (cand === body?.session_info?.message?.content) userText = "";
    }
  }
  if (body?.file_info && typeof body.file_info === "object") {
    for (const k of ["upload_file_id", "file_id", "id"]) {
      if (typeof body.file_info[k] === "string" && looksLikeOpaqueFileId(body.file_info[k])) extIds.push(body.file_info[k]);
    }
  }
  if (Array.isArray(body?.file_ids)) {
    for (const fid of body.file_ids) {
      if (typeof fid === "string" && looksLikeOpaqueFileId(fid)) extIds.push(fid);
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
    if (r.type === "file" || r?.attrs?.file_id || r?.file_id || r?.file?.file_id || r?.file?.upload_file_id) {
      hasCloudFileRef = true;
    }
    for (const refFid of [r?.file?.file_id, r?.file?.upload_file_id, r?.attrs?.file_id, r?.file_id, r?.upload_file_id]) {
      if (typeof refFid === "string" && refFid.trim() && !extIds.includes(refFid.trim())) {
        extIds.push(refFid.trim());
      }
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

  const fullRefText = refTexts.join("\n\n");
  const inlineText = fullRefText.slice(0, 8000);
  const curPage = body?.cur_page !== undefined && body?.cur_page !== null ? String(body.cur_page) : "";
  const systemPromptType = String(body?.system_prompt?.prompt_type || body?.system_prompt?.type || "").trim();
  const docFrom = String(body?.business_info?.audit_info?.from || "").trim();
  const intentionCode = String(body?.business_info?.billing_info?.intention_code || "").trim();
  const isWordDoc = /AI_WPS_DOC|wps_wps_read_docsummary/i.test(`${docFrom} ${intentionCode}`);
  const cloudFileOnly = hasCloudFileId && !inlineText;
  /* stage53/stage60：ext 上传链路带来的 file_id 不再视为「云端私有文件」——正文在本地索引里可直接取到。 */
  let extUploadedText = "";
  if (extIds.length) {
    extUploadedText = findPdfTextById(extIds);
    if (extUploadedText) {
      return {
        userText,
        inlineText: inlineText || extUploadedText.slice(0, 8000),
        fullText: fullRefText || extUploadedText,
        curPage,
        systemPromptType,
        docFrom,
        intentionCode,
        isWordDoc,
        hasCloudFileId,
        cloudFileOnly: false,
        driveIds,
        extIds,
        promptHasOcr: !inlineText && Boolean(extUploadedText)
      };
    }
  }

  return {
    userText,
    inlineText,
    fullText: fullRefText,
    curPage,
    systemPromptType,
    docFrom,
    intentionCode,
    isWordDoc,
    hasCloudFileId,
    cloudFileOnly,
    driveIds,
    extIds,
    promptHasOcr: false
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

async function askLocalModel(deps, messages, options = {}) {
  const model = deps.getModel();
  const plan = await deps.callModel({ ...deps.config, model }, messages, options);
  const reply = typeof plan?.reply === "string"
    ? plan.reply.trim()
    : (plan && typeof plan === "object" ? JSON.stringify(plan) : String(plan || "").trim());
  return { reply, parsed: plan, modelName: String(model?.name || "local-model") };
}

const SUMMARY_6SECTION_SYSTEM_PROMPT = [
  "你是 WPS 文档总结助手。请严格基于用户提供的完整文档正文进行客观、准确的中文总结。",
  "禁止输出空白模板、占位符或要求用户粘贴正文，不要编造原文未提及的事实。",
  "总字数控制在 600~1200 字以内（短文档可更精炼至 200~500 字），简明扼要、重点突出，覆盖全文各主要章节的核心结论且便于浮窗快速阅读。",
  "请严格按以下 6 段结构直接输出清晰的中文 Markdown 摘要：",
  "1. **一句话总览**：概括全文主题与核心结论",
  "2. **核心观点与主线**：提炼核心主张、叙述主线或技术/论证链条",
  "3. **背景与对象**：说明时间、场景、涉及主体、系统或核心概念",
  "4. **关键内容与证据**：分点列出各章节关键事实、数据、步骤、案例或配置要点",
  "5. **结构推进**：简述全文各章节/部分如何依次展开",
  "6. **结论、影响与后续**：总结最终判断、落地成效、遗留问题与后续建议"
].join("\n");

function splitTextIntoParagraphChunks(text, chunkChars) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return [];
  if (cleaned.length <= chunkChars) return [cleaned];
  const paras = cleaned.split(/\n+/);
  const chunks = [];
  let cur = "";
  const flush = () => {
    if (cur.trim()) chunks.push(cur.trim());
    cur = "";
  };
  for (const p of paras) {
    if (!p.trim()) continue;
    if (p.length > chunkChars) {
      flush();
      for (let i = 0; i < p.length; i += chunkChars) {
        chunks.push(p.slice(i, i + chunkChars));
      }
      continue;
    }
    if (cur && cur.length + 1 + p.length > chunkChars) {
      flush();
    }
    cur = cur ? `${cur}\n${p}` : p;
  }
  flush();
  return chunks.slice(0, 24);
}

/** stage60：全文总结（短/中文档单次覆盖全文；超长文档分段 map-reduce 逐段提炼再合并为 6 段结构）。 */
async function summarizeDocumentText(deps, docText, userText) {
  const singlePassLimit = Math.max(1000, Number(process.env.DSH_SUMMARIZE_SINGLE_PASS_CHARS || 14000));
  const chunkChars = Math.max(800, Number(process.env.DSH_SUMMARIZE_CHUNK_CHARS || 8000));
  const instruction = userText || "请基于以下完整文档正文输出结构化全文总结。";

  if (docText.length <= singlePassLimit) {
    const out = await askLocalModel(deps, [
      { role: "system", content: SUMMARY_6SECTION_SYSTEM_PROMPT },
      { role: "user", content: `文档全文（共 ${docText.length} 字）：\n${docText}\n\n用户指令：${instruction}` }
    ], { rawText: true });
    return { reply: out.reply || "已完成全文总结。", modelName: out.modelName, chunks: 1, mode: "single" };
  }

  const chunks = splitTextIntoParagraphChunks(docText, chunkChars);
  const partials = new Array(chunks.length);
  let lastModel = "local-model";
  const concurrency = 2;
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < chunks.length) {
      const idx = nextIdx++;
      const out = await askLocalModel(deps, [
        {
          role: "system",
          content: "你是长文档分段提炼助手。请提炼本段正文的核心主题、关键事实/数据/步骤、章节结构与结论，用简洁中文要点输出，保留具体名词与数字，不要编造。"
        },
        {
          role: "user",
          content: `这是整篇文档的第 ${idx + 1}/${chunks.length} 段正文：\n${chunks[idx]}`
        }
      ], { rawText: true });
      partials[idx] = `【第 ${idx + 1}/${chunks.length} 段要点】\n${out.reply || ""}`;
      if (out.modelName) lastModel = out.modelName;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker()));

  const mergedNotes = partials.join("\n\n");
  const finalOut = await askLocalModel(deps, [
    { role: "system", content: SUMMARY_6SECTION_SYSTEM_PROMPT },
    {
      role: "user",
      content: `以下是长文档（原文共 ${docText.length} 字，分 ${chunks.length} 段提炼）的全部段落要点，请合并去重后按 6 段结构输出完整的全文总结：\n\n${mergedNotes}\n\n用户指令：${instruction}`
    }
  ], { rawText: true });
  return {
    reply: finalOut.reply || "已完成全文总结。",
    modelName: finalOut.modelName || lastModel,
    chunks: chunks.length,
    mode: "map-reduce"
  };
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
  /* ---------- 0. 本地 PDF 上传 / KDC / 文件直出端点 ---------- */
  if (pathname.startsWith("/local/pdf-kdc/")) {
    const kdcId = pathname.slice("/local/pdf-kdc/".length).replace(/\.json$/i, "");
    const rec = kdcCatalogCache.get(kdcId);
    const bodyText = rec ? rec.json : JSON.stringify({ tree: { blocks: [], children: [] }, prop: { page_props: [{ size: [595, 842], rotate: 0 }] } });
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store"
    });
    return res.end(bodyText);
  }
  if (pathname.startsWith("/local/pdf-file/")) {
    const fid = decodeURIComponent(pathname.slice("/local/pdf-file/".length));
    let meta = null;
    for (const [, e] of extUploads) { if (e.fileId === fid) { meta = e; break; } }
    if (meta?.dir) {
      const candidate = join(meta.dir, `combined.${meta.ext === "pdf" ? "pdf" : "dat"}`);
      try {
        const data = await readFile(candidate);
        res.writeHead(200, {
          "content-type": meta.ext === "pdf" ? "application/pdf" : "application/octet-stream",
          "access-control-allow-origin": "*"
        });
        return res.end(data);
      } catch { /* fallback below */ }
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" });
    return res.end(JSON.stringify({ code: 0, file_id: fid }));
  }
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
    const isPdf = head.startsWith("%PDF-") || ct.toLowerCase().includes("pdf");
    /* stage50：无文字流的扫描 PDF / 图片走本地 OCR（gateway\extract-winocr.ps1，2x 预放大；
     * 扫描 PDF 先用便携 PyMuPDF 逐页栅格化，超时/页数由 DSH_PDF_OCR_TIMEOUT_MS / DSH_PDF_OCR_MAX_PAGES 控制） */
    let ocr = { text: "", pages: [], langUsed: "", elapsedMs: 0, byOcr: false, truncated: false, error: "" };
    const wantOcr = !extracted && savedPath && (isImage || isPdf) && process.platform === "win32" && process.env.DSH_PDF_LOCAL_OCR !== "0";
    if (wantOcr) {
      ocr = await extractTextByPageWinOcr(savedPath, isPdf && !isImage);
      extracted = ocr.text;
    }
    recordPdfUpload({ key, at: Date.now(), bytes: buf.length, contentType: ct, text: extracted });
    /* stage50 审计：只写字段（at/key/bytes/contentType/kind/textLen/langUsed/elapsedMs/pages/truncated/byOcr），
     * 绝不写 OCR 全文、Cookie、token；DSH_PDF_OCR_LOG 可覆盖，默认 hook\pdf_ocr.log。 */
    try {
      appendPdfOcrLog({
        at: new Date().toISOString(),
        key,
        bytes: buf.length,
        contentType: ct,
        kind: isImage ? "image" : (isPdf ? "pdf" : "other"),
        textLen: extracted.length,
        byOcr: !!ocr.byOcr,
        langUsed: ocr.langUsed || "",
        elapsedMs: ocr.elapsedMs || 0,
        pages: ocr.pages || [],
        truncated: !!ocr.truncated,
        ...(ocr.error ? { error: String(ocr.error).slice(0, 120) } : {})
      });
    } catch { /* audit must never break upload */ }
    try {
      console.log(`[pdf-bridge] local-upload key=${key} bytes=${buf.length} ct=${ct} textLen=${extracted.length} byOcr=${ocr.byOcr} langUsed=${ocr.langUsed || "-"} elapsedMs=${ocr.elapsedMs || 0}`);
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
    } else if (isSummarize) {
      const uploadedText = !ctx.fullText
        ? (findPdfTextById([...(ctx.extIds || []), body?.upload_file_id, body?.file_id, body?.upload_id]) || getLatestUploadedPdfText(5 * 60 * 1000, 200000))
        : "";
      const docText = ctx.fullText || ctx.inlineText || uploadedText;
      if (docText) {
        try {
          const out = await summarizeDocumentText(deps, docText, ctx.userText);
          reply = out.reply;
          modelName = out.modelName;
          try { console.log(`[pdf-bridge] summarize ok from=${ctx.docFrom || "-"} intention=${ctx.intentionCode || "-"} docLen=${docText.length} chunks=${out.chunks} mode=${out.mode} replyLen=${reply.length}`); } catch { /* ignore */ }
        } catch (error) {
          reply = `[本地网关] 文档全文总结调用失败：${error.message}（请检查 gateway/config.json 或右下角设置浮层）`;
          modelName = "local-fallback";
          degraded = true;
        }
      } else {
        const userParts = [];
        if (ctx.userText) userParts.push(`用户指令：${ctx.userText}`);
        if (!userParts.length) userParts.push("请对当前内容进行简洁清晰的总结。");
        try {
          const out = await askLocalModel(deps, [
            { role: "system", content: detectPdfTaskRole(pathname, ctx.systemPromptType) },
            { role: "user", content: userParts.join("\n\n") }
          ]);
          reply = out.reply || "已完成处理。";
          modelName = out.modelName;
        } catch (error) {
          reply = `[本地网关] PDF AI 调用失败：${error.message}（请检查 gateway/config.json 或右上角设置浮层）`;
          modelName = "local-fallback";
          degraded = true;
        }
      }
    } else {
      const userParts = [];
      const uploadedText = !ctx.inlineText
        ? (findPdfTextById([...(ctx.extIds || []), body?.upload_file_id, body?.file_id, body?.upload_id]) || getLatestUploadedPdfText())
        : "";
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

  /* ---------- 4. 云端文件上传接口（/office/v5/ai/ext/file/*）----------
   * stage53：默认（DSH_PDF_EXT_UPLOAD≠0）实现真实本地协议（uploads → parts → complete → info / cancel），
   * complete 后按有无文字流走本地 OCR / JS 文本提取，正文按 file_id 供后续 summarize 分支取用；
   * DSH_PDF_EXT_UPLOAD=0 时退回旧 degraded 兜底（保持旧行为可对照）。 */
  if (pathname.startsWith("/office/v5/ai/ext/file/")) {
    const extEnabled = process.env.DSH_PDF_EXT_UPLOAD !== "0";
    if (!extEnabled) {
      const fileIdLegacy = String(body?.file_id || body?.upload_id || `local-pdf-${Date.now()}`);
      return finishJson(makeEnvelope({
        file_id: fileIdLegacy,
        upload_id: fileIdLegacy,
        status: "degraded",
        degraded: true,
        message: "当前处于本地模型模式，WPS 云端 PDF 文件上传与向量索引已降级；请划选文本或粘贴段落直接使用本地模型"
      }));
    }

    /* 解密失败诊断（前 3 次）：shape 日志只记顶层字段名与长度，不落内容。 */
    const extRawShapeLog = (obj, tag) => {
      if (extShapeLogCount >= 3) return;
      extShapeLogCount++;
      try {
        const keys = obj && typeof obj === "object" && !Array.isArray(obj)
          ? Object.keys(obj).map((k) => `${k}:${typeof obj[k] === "string" ? obj[k].length : Array.isArray(obj[k]) ? `arr${obj[k].length}` : typeof obj[k]}`).slice(0, 16).join(",")
          : `type=${typeof obj}`;
        console.log(`[pdf-bridge] ext-file shape ${tag} ${pathname} keys/len=[${keys}]`);
      } catch { /* ignore */ }
    };

    /* ---------- 4a. POST /office/v5/ai/ext/file/uploads ---------- */
    if (pathname === "/office/v5/ai/ext/file/uploads") {
      if (encCtx && (!body || Object.keys(body).length === 0)) {
        if (extDecryptWarnCount < 3) {
          extDecryptWarnCount++;
          console.log(`[pdf-bridge] ext-file uploads: encrypted body not decrypted (headers alg=${String(req.headers["x-encryption-algorithm"] || "")}); handling as plaintext/empty`);
        }
      }
      const up = unwrapExtBody(body);
      extRawShapeLog(body, "uploads");
      const uploadId = `dsh-ext-${Date.now()}-${randExtToken()}`;
      const fileName = String(up.file_name || up.filename || up.name || `scan-${Date.now()}`).replace(/[\\/:*?"<>|]/g, "_").slice(0, 120);
      const ext = String(up.ext || fileName.split(".").pop() || "pdf").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "pdf";
      const entry = {
        uploadId,
        at: Date.now(),
        fileName,
        ext,
        md5: String(up.md5 || ""),
        dir: extUploadDirFor(uploadId),
        chunks: new Map(),
        complete: false,
        fileId: "",
        bytes: Number(up.size || 0) || 0
      };
      extUploads.set(uploadId, entry);
      pruneExtUploads();
      try { console.log(`[pdf-bridge] ext-file uploads ok upload_id=${uploadId} file=${fileName} ext=${ext} declaredBytes=${entry.bytes}`); } catch { /* ignore */ }
      return finishJson(makeEnvelope({
        upload_id: uploadId,
        chunk_size: EXT_UPLOAD_CHUNK_SIZE
      }));
    }

    /* ---------- 4b. POST /office/v5/ai/ext/file/uploads/parts ---------- */
    if (pathname === "/office/v5/ai/ext/file/uploads/parts") {
      const up = unwrapExtBody(body);
      extRawShapeLog(body, "parts");
      const uploadId = String(up.upload_id || "");
      const chunkNumber = Number(up.chunk_number || 0);
      const entry = extUploads.get(uploadId);
      if (!entry) {
        // 旧缓存 upload_id / 未知会话：不崩溃，回成功空包让客户端继续或自行 cancel
        try { console.log(`[pdf-bridge] ext-file parts: unknown upload_id=${uploadId.slice(0, 40)} chunk=${chunkNumber} -> soft-ok`); } catch { /* ignore */ }
        return finishJson(makeEnvelope({ chunk_number: chunkNumber }));
      }
      const { buf, empty } = decodeExtPartData(up.data);
      if (!empty) {
        entry.chunks.set(chunkNumber, buf.length);
        try { await saveExtChunkFile(entry.dir, chunkNumber, buf); } catch { /* disk full → part will be re-sent */ }
      } else {
        try { console.log(`[pdf-bridge] ext-file parts: empty data chunk=${chunkNumber} upload=${uploadId.slice(0, 40)} chunksSoFar=${entry.chunks.size}`); } catch { /* ignore */ }
      }
      return finishJson(makeEnvelope({ chunk_number: chunkNumber }));
    }

    /* ---------- 4c. POST /office/v5/ai/ext/file/uploads/complete ---------- */
    if (pathname === "/office/v5/ai/ext/file/uploads/complete") {
      const up = unwrapExtBody(body);
      extRawShapeLog(body, "complete");
      const uploadId = String(up.upload_id || "");
      let entry = extUploads.get(uploadId);
      if (!entry) {
        // 客户端可能换了会话（进程内重启等）：按最近一次未完成登记兜底
        for (const [, e] of extUploads) { if (!e.complete) entry = e; }
      }
      if (!entry) {
        const fileIdOnly = `dsh-file-${Date.now()}-${randExtToken()}`;
        return finishJson(makeEnvelope({ upload_file_id: fileIdOnly, file_id: fileIdOnly, upload_id: uploadId }));
      }
      entry.complete = true;
      let buf = Buffer.alloc(0);
      let numbers = [];
      try {
        const combined = await combineExtChunks(entry);
        buf = combined.buf;
        numbers = combined.numbers;
      } catch (error) {
        try { console.log(`[pdf-bridge] ext-file complete: combine failed upload=${entry.uploadId.slice(0, 40)} err=${String(error?.message || error).slice(0, 120)}`); } catch { /* ignore */ }
      }
      const isPdf = entry.ext === "pdf" || buf.subarray(0, 5).toString("latin1").startsWith("%PDF-");
      let extracted = "";
      let ocr = { text: "", pages: [], langUsed: "", elapsedMs: 0, byOcr: false, truncated: false, error: "" };
      if (buf.length) {
        const head = buf.subarray(0, 8).toString("latin1");
        const binaryImage = head.startsWith("\x89PNG") || head.startsWith("\xff\xd8\xff") || head.startsWith("GIF8");
        const wantOcr = process.platform === "win32" && process.env.DSH_PDF_LOCAL_OCR !== "0"
          && ((isPdf && !binaryImage) || binaryImage);
        const savedPath = entry.dir ? join(entry.dir, `combined.${isPdf ? "pdf" : "dat"}`) : "";
        try { if (savedPath) await writeFile(savedPath, buf); } catch { /* extraction proceeds on memory buffer */ }
        extracted = extractTextFromUploadedPayload(buf, isPdf ? "application/pdf" : "application/octet-stream", entry.ext);
        if (wantOcr && !extracted && savedPath) {
          ocr = await extractTextByPageWinOcr(savedPath, isPdf && !binaryImage);
          extracted = ocr.text;
        } else if (wantOcr && !extracted && !savedPath && binaryImage) {
          ocr = await extractTextByPageWinOcr(buf, false);
          extracted = ocr.text;
        }
      }
      const fileId = `dsh-file-${Date.now()}-${randExtToken()}`;
      entry.fileId = fileId;
      entry.bytes = buf.length || entry.bytes;
      recordPdfUpload({ key: `ext-${entry.uploadId}`, at: Date.now(), bytes: entry.bytes, contentType: isPdf ? "application/pdf" : "application/octet-stream", text: extracted, fileId: fileId });
      extOcrTexts.set(fileId, { text: extracted, uploadId: entry.uploadId, fileName: entry.fileName, at: Date.now(), bytes: entry.bytes });
      pruneExtUploads();
      /* stage53 审计：字段行与 stage50 口径一致，另记 kind:"ext-upload"；绝不落全文/密钥/Cookie。 */
      try {
        appendPdfOcrLog({
          at: new Date().toISOString(),
          key: `ext-${entry.uploadId}`,
          bytes: entry.bytes,
          contentType: isPdf ? "application/pdf" : "application/octet-stream",
          kind: "ext-upload",
          textLen: extracted.length,
          byOcr: !!ocr.byOcr,
          langUsed: ocr.langUsed || "",
          elapsedMs: ocr.elapsedMs || 0,
          pages: ocr.pages || [],
          truncated: !!ocr.truncated,
          chunks: numbers.length,
          file_id: fileId,
          ...(ocr.error ? { error: String(ocr.error).slice(0, 120) } : {})
        });
      } catch { /* audit must never break the flow */ }
      try { console.log(`[pdf-bridge] ext-file complete ok upload=${entry.uploadId.slice(0, 40)} chunks=${numbers.length} bytes=${entry.bytes} textLen=${extracted.length} byOcr=${ocr.byOcr} file_id=${fileId}`); } catch { /* ignore */ }
      return finishJson(makeEnvelope({
        upload_file_id: fileId,
        file_id: fileId,
        upload_id: entry.uploadId,
        name: entry.fileName,
        ext: entry.ext,
        size: entry.bytes
      }));
    }

    /* ---------- 4d. GET /office/v5/ai/ext/file/info ---------- */
    if (pathname === "/office/v5/ai/ext/file/info") {
      const reqUrl = new URL(req.url || pathname, `http://${req.headers.host || "127.0.0.1:8788"}`);
      const fid = String(reqUrl.searchParams.get("upload_file_id") || reqUrl.searchParams.get("file_id") || "");
      const hostHdr = String(req.headers.host || "127.0.0.1:8788");
      let meta = null;
      for (const [, e] of extUploads) { if (e.fileId === fid) { meta = e; break; } }
      const localUrl = fid ? `http://${hostHdr}/local/pdf-file/${encodeURIComponent(fid)}` : "";
      return finishJson(makeEnvelope({
        name: meta?.fileName || "",
        ext: meta?.ext || "pdf",
        size: meta?.bytes || 0,
        url: localUrl,
        ks3_link: localUrl
      }));
    }

    /* ---------- 4e. POST /office/v5/ai/ext/file/uploads/cancel ---------- */
    if (pathname === "/office/v5/ai/ext/file/uploads/cancel") {
      const up = unwrapExtBody(body);
      const uploadId = String(up.upload_id || "");
      const entry = extUploads.get(uploadId);
      if (entry) {
        extUploads.delete(uploadId);
        if (entry.dir) {
          try { await rm(entry.dir, { recursive: true, force: true }); } catch { /* best-effort */ }
        }
      }
      try { console.log(`[pdf-bridge] ext-file cancel upload=${uploadId.slice(0, 40)} removed=${Boolean(entry)}`); } catch { /* ignore */ }
      return finishJson(makeEnvelope({}));
    }

    /* 其它 ext/file 子路径：兼容降级（与旧行为一致） */
    const fileIdRest = String(body?.file_id || body?.upload_id || `local-pdf-${Date.now()}`);
    return finishJson(makeEnvelope({
      file_id: fileIdRest,
      upload_id: fileIdRest,
      status: "degraded",
      degraded: true,
      message: `本地网关已接管 ext/file 路径 ${pathname}（兼容响应）`
    }));
  }

  /* ---------- 5a. PDF AI 导航：智能目录（/office/v5/ai/generator/document/format/pdf/interactive|background） ---------- */
  if (
    pathname === "/office/v5/ai/generator/document/format/pdf/interactive" ||
    pathname === "/office/v5/ai/generator/document/format/pdf/background"
  ) {
    const hostHdr = String(req.headers.host || "127.0.0.1:8788");
    const themeId = String(body?.theme_params?.theme_id || body?.file_id || body?.upload_file_id || "");
    const themeName = String(body?.theme_params?.theme_name || body?.file_name || "PDF 文档");
    const pageNum = Math.max(1, Number(body?.doc_params?.page_num || 1) || 1);
    const pdfText = ctx.inlineText
      || findPdfTextById([themeId, ...(ctx.extIds || [])])
      || getLatestUploadedPdfText();

    let headings = [];
    if (pdfText) {
      const messages = [
        {
          role: "system",
          content: [
            "你是 PDF 文档目录结构分析助手。请根据给定的 PDF 文本提炼 3~8 条清晰的多级目录标题。",
            "只返回 JSON 数组，不要多余文字，格式：",
            '[{"level":1,"title":"一、章节标题","page":0},{"level":2,"title":"1.1 小节标题","page":0}]',
            "level 取 1 或 2；page 为从 0 开始的页码整数。"
          ].join("\n")
        },
        { role: "user", content: `文件名：${themeName}（共 ${pageNum} 页）\n\nPDF 正文：\n${pdfText.slice(0, 6000)}` }
      ];
      try {
        const out = await askLocalModel(deps, messages);
        if (typeof deps.recordLastReply === "function" && out.reply) {
          deps.recordLastReply(out.reply, "pdf-catalog");
        }
        const parsed = parseJsonLoose(out.reply);
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : []);
        for (const it of arr) {
          const title = String(it?.title || it?.name || (typeof it === "string" ? it : "")).trim();
          if (!title) continue;
          const lvl = Math.min(3, Math.max(1, Number(it?.level) || 1));
          const pg = Math.min(pageNum - 1, Math.max(0, Number(it?.page) || 0));
          headings.push({ level: lvl, title: title.slice(0, 120), page: pg });
        }
        if (!headings.length && out.reply) {
          for (const line of out.reply.split(/\r?\n/)) {
            const cleaned = line.replace(/^[\s\-*#\d.、]+/, "").trim();
            if (cleaned.length >= 2) headings.push({ level: 1, title: cleaned.slice(0, 120), page: 0 });
            if (headings.length >= 6) break;
          }
        }
      } catch { /* fallback below */ }
    }
    if (!headings.length) {
      const firstLine = (pdfText || themeName).split(/\r?\n/).map((s) => s.trim()).find((s) => s.length >= 2) || themeName;
      headings = [{ level: 1, title: firstLine.slice(0, 100), page: 0 }];
    }

    const blocks = headings.map((h, idx) => ({
      id: String(idx + 1),
      type: "paragraph",
      page_index: h.page,
      bounding_box: [48, 60 + idx * 32, 520, 86 + idx * 32],
      para: { runs: [{ text: h.title }] }
    }));
    const byTag = new Map();
    headings.forEach((h, idx) => {
      const tag = `catalog_h${h.level}`;
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(String(idx + 1));
    });
    const formattingData = [...byTag.entries()].map(([tag_code, ids]) => ({ tag_code, ids }));
    const kdcId = `kdc-${Date.now()}-${randExtToken()}`;
    const kdcObj = {
      tree: { blocks, children: [] },
      prop: { page_props: Array.from({ length: pageNum }, () => ({ size: [595, 842], rotate: 0 })) }
    };
    kdcCatalogCache.set(kdcId, { json: JSON.stringify(kdcObj), at: Date.now() });
    while (kdcCatalogCache.size > 64) kdcCatalogCache.delete(kdcCatalogCache.keys().next().value);

    const frame = {
      code: 0,
      msg: "",
      data: {
        pdf_kdc_path: `http://${hostHdr}/local/pdf-kdc/${kdcId}.json`,
        formatting_data: formattingData,
        area_recog_data: []
      }
    };
    const wantStream = body?.stream !== false;
    if (wantStream) {
      writeSseHeaders(res);
      writeSseData(res, frame);
      return res.end();
    }
    return finishJson(frame);
  }

  /* ---------- 5b. PDF AI 导航：关键信息提取（/office/v5/ai/generator/document/point/gen） ---------- */
  if (pathname === "/office/v5/ai/generator/document/point/gen") {
    const fileId = String(body?.file_id || body?.upload_file_id || "");
    const pdfText = ctx.inlineText
      || findPdfTextById([fileId, ...(ctx.extIds || [])])
      || getLatestUploadedPdfText();

    let docData = [];
    if (pdfText) {
      const messages = [
        {
          role: "system",
          content: [
            "你是 PDF 关键信息提炼助手。请从给定 PDF 文本中提炼 3~5 条最核心的关键信息。",
            "只返回 JSON 数组，不要多余文字，格式：",
            '[{"field":"项目名(2-8字)","primary":"核心值(不超过24字)","secondary":"简要说明"}]'
          ].join("\n")
        },
        { role: "user", content: `PDF 正文：\n${pdfText.slice(0, 6000)}` }
      ];
      try {
        const out = await askLocalModel(deps, messages);
        if (typeof deps.recordLastReply === "function" && out.reply) {
          deps.recordLastReply(out.reply, "pdf-keypoints");
        }
        const parsed = parseJsonLoose(out.reply);
        const arr = Array.isArray(parsed)
          ? parsed
          : (Array.isArray(parsed?.data_list) ? parsed.data_list : (Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed?.keypoints) ? parsed.keypoints : [])));
        for (const it of arr) {
          const field = String(it?.field || it?.label || it?.title || "").trim();
          const primary = String(it?.primary || it?.value || it?.content || "").trim();
          if (!field && !primary) continue;
          const idx = docData.length;
          docData.push({
            field: (field || "核心要点").slice(0, 30),
            primary: (primary || field).slice(0, 28),
            primary_source: [{ point_page_index: 0, point_bounding_boxes: { x1: 48, y1: 60 + idx * 30, x2: 520, y2: 88 + idx * 30 } }],
            secondary: String(it?.secondary || (primary.length > 28 ? primary : "")).trim().slice(0, 240),
            secondary_source: []
          });
        }
        if (!docData.length && out.reply) {
          const lines = out.reply.split(/\r?\n/).map((l) => l.replace(/^[\s\-*#\d.、]+/, "").trim()).filter((l) => l.length >= 2).slice(0, 4);
          lines.forEach((ln, idx) => {
            docData.push({
              field: `要点 ${idx + 1}`,
              primary: ln.slice(0, 28),
              primary_source: [{ point_page_index: 0, point_bounding_boxes: { x1: 48, y1: 60 + idx * 30, x2: 520, y2: 88 + idx * 30 } }],
              secondary: ln.length > 28 ? ln.slice(0, 240) : "",
              secondary_source: []
            });
          });
        }
      } catch (error) {
        docData.push({
          field: "本地模型提示",
          primary: "关键信息提取失败",
          primary_source: [{ point_page_index: 0, point_bounding_boxes: { x1: 48, y1: 60, x2: 520, y2: 88 } }],
          secondary: String(error.message || error).slice(0, 200),
          secondary_source: []
        });
      }
    }
    if (!docData.length) {
      docData.push({
        field: "文档内容",
        primary: "未检测到足够正文文本",
        primary_source: [{ point_page_index: 0, point_bounding_boxes: { x1: 48, y1: 60, x2: 520, y2: 88 } }],
        secondary: "请确认文档包含可识别文字或扫描图像。",
        secondary_source: []
      });
    }

    const frame = {
      code: 0,
      msg: "",
      data: {
        cache_hit: false,
        data_list: [{ doc: "关键信息", doc_data: docData }]
      }
    };
    const wantStream = body?.stream !== false;
    if (wantStream) {
      writeSseHeaders(res);
      writeSseData(res, frame);
      return res.end();
    }
    return finishJson(frame);
  }

  /* ---------- 5c. PDF 刷新 KS3 链接（/office/v5/ai/generator/document/refresh_ks3link） ---------- */
  if (pathname === "/office/v5/ai/generator/document/refresh_ks3link") {
    const hostHdr = String(req.headers.host || "127.0.0.1:8788");
    const themeId = String(body?.theme_params?.theme_id || body?.file_id || "");
    const localUrl = themeId ? `http://${hostHdr}/local/pdf-file/${encodeURIComponent(themeId)}` : "";
    return finishJson(makeEnvelope({ ks3_link: localUrl, url: localUrl }, 0, "ok", ""));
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
