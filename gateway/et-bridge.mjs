// et-bridge.mjs — WPS 表格（Excel / ET）AI 路由处理模块（stage38 / Step 5A）
// 协议来源：WPS 12.1.0.30323 office6\addons\ketaitoolbox\toolbox-common.js、ketcopilot.dll、ketaiformula.dll 静态实测。
// 覆盖端点：
//   - /office/v5/ai/sheetpilot/data_agent/{update_table, formula_companion, formula_correction, formula_explain, sample}
//   - /office/v5/ai/sheetpilot/{chat, formula_repair, chart_insight, rec_pivot_table, line_wrapping, configs/list, configs/update}
//   - /office/v5/ai/et/etagent/api/v1/* & /office/v5/ai/et/etabtesting/api/v1/*
//   - /office/v5/ai/ingress/privilege/{auth, privilege_query, use_ai_privilege}

import { gunzipSync, gzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeContentMd5, decodeV2Request, encryptV2Payload } from "./v2-crypto.mjs";

const HERE = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const ET_WRITE_RANGE_PS = join(HERE, "gateway", "et-write-range.ps1");
const ET_SELECTION_INFO_PS = join(HERE, "gateway", "et-selection-info.ps1");
const ET_UNDO_PS = join(HERE, "gateway", "et-undo.ps1");
let LAST_SNAPSHOT_ID = "";

function getEtSnapshotDir() {
  return process.env.DSH_ET_SNAPSHOT_DIR || join(HERE, ".cache", "et-snapshots");
}

function runEtPsScript(scriptPath, payload, label, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const ps = process.env.DSH_POWERSHELL || "powershell.exe";
    let settled = false;
    let out = "";
    let errText = "";
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* ignore */ }
      resolve(value);
    };
    let child;
    const timer = setTimeout(() => finish({ ok: false, error: `${label}超时（${Math.round(timeoutMs / 1000)}s）` }), timeoutMs);
    try {
      child = spawn(ps, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
      });
    } catch (e) {
      return finish({ ok: false, error: `${label}启动失败：${String(e.message || e).slice(0, 160)}` });
    }
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { errText += d; });
    child.on("error", (e) => finish({ ok: false, error: `${label}启动失败：${String(e.message || e).slice(0, 160)}` }));
    child.on("close", () => {
      const line = String(out || "").trim().split(/\r?\n/).pop() || "";
      try {
        finish(JSON.parse(line));
      } catch {
        finish({ ok: false, error: `${label}返回异常：${(errText || out || "empty").slice(0, 200)}` });
      }
    });
    try {
      if (payload !== undefined && payload !== null) child.stdin.write(String(payload));
      child.stdin.end();
    } catch (e) {
      finish({ ok: false, error: `${label} stdin 失败：${String(e.message || e).slice(0, 160)}` });
    }
  });
}

/** stage66/66-D (E-06): 通过 PowerShell COM（ROT 绑定已打开的工作簿）把值写入当前选区。 */
function runEtWriteRange(payload) {
  return runEtPsScript(ET_WRITE_RANGE_PS, payload, "写回通道", 20000);
}

/** stage66-D (A1): 只读 COM 获取当前选区维度与参考列。 */
function runEtSelectionInfo() {
  return runEtPsScript(ET_SELECTION_INFO_PS, "", "选区读取通道", 15000);
}

/** stage66-D (A3): 优先 Application.Undo，失败按 snapshot 回写。 */
function runEtUndo(payload) {
  return runEtPsScript(ET_UNDO_PS, payload, "撤销通道", 15000);
}

/** stage66-D (A2): 构造带选区维度锁定的批量生成强约束系统提示。 */
export function buildSelectionSystemPrompt(sel) {
  const rows = Number(sel?.rows || 0);
  const cols = Number(sel?.cols || 0);
  const addr = String(sel?.address || "").trim();
  if (!(rows > 0 && cols > 0)) return "";
  if (cols === 1) {
    return [
      "你是 WPS 表格 AI 批量生成引擎（严格结构化单列模式）。",
      `当前目标选区${addr ? ` ${addr}` : ""}，共 ${rows} 行 1 列。`,
      '你必须只返回严格合法的 JSON 对象，不要任何解释、Markdown、代码块围栏、表格或单元格坐标，格式：',
      '{"summary":"不超过30字的中文说明","values":["第1行结果","第2行结果"]}',
      `硬性约束：values 数组长度必须正好为 ${rows}，顺序与选区行一一对应；每项为不超过 40 字的纯文本；禁止 Markdown、竖线表格、坐标（如 J1/J2）、序号或换行；不确定时用空字符串 "" 占位，绝不可改变数组长度。`
    ].join("\n");
  }
  return [
    "你是 WPS 表格 AI 批量生成引擎（严格结构化多列模式）。",
    `当前目标选区${addr ? ` ${addr}` : ""}，共 ${rows} 行 ${cols} 列。`,
    '你必须只返回严格合法的 JSON 对象，不要任何解释、Markdown、代码块围栏、表格或单元格坐标，格式：',
    '{"summary":"不超过30字的中文说明","matrix":[["第1行第1列","第1行第2列"]]}',
    `硬性约束：matrix 必须是二维数组，正好 ${rows} 行、每行正好 ${cols} 列，顺序与选区一一对应；每格为不超过 40 字的纯文本；禁止 Markdown、坐标或序号；不确定时用空字符串 "" 占位，绝不可改变行列数。`
  ].join("\n");
}

const TABLE_CACHE = new Map();
const MAX_TABLE_CACHE = 50;
const TABLE_CACHE_TTL_MS = 30 * 60 * 1000;

const V2_ASYNC_TASKS = new Map();

export function isEtAiPath(pathname) {
  return (
    pathname.startsWith("/office/v5/ai/sheetpilot") ||
    pathname.startsWith("/office/v5/ai/et/etagent/") ||
    pathname.startsWith("/office/v5/ai/et/etabtesting/") ||
    pathname.startsWith("/office/v5/ai/ingress/privilege/") ||
    pathname === "/office/v5/ai/aigc/completions/intention" ||
    pathname === "/api/et/batch-generate" ||
    pathname === "/api/et/write-selection" ||
    pathname === "/api/et/selection" ||
    pathname === "/api/et/undo" ||
    pathname.startsWith("/api/v2/")
  );
}

export function getLatestEtTableContext(maxAgeMs = 10 * 60 * 1000) {
  const entry = getLatestEtTableEntry(maxAgeMs);
  return entry ? entry.text : "";
}

/** stage63: 返回最近一次表格结构上下文及其时间戳，供 lingxi 面板做跨端上下文仲裁。 */
export function getLatestEtTableEntry(maxAgeMs = 10 * 60 * 1000) {
  const now = Date.now();
  let best = null;
  for (const [, v] of TABLE_CACHE.entries()) {
    if (!v || !v.tableStruct || now - v.updatedAt > maxAgeMs) continue;
    if (!best || v.updatedAt > best.updatedAt) best = v;
  }
  if (!best) return null;
  const raw = typeof best.tableStruct === "string" ? best.tableStruct : JSON.stringify(best.tableStruct);
  return { text: raw.slice(0, 6000), updatedAt: Number(best.updatedAt || 0) };
}

function pruneTableCache() {
  const now = Date.now();
  for (const [k, v] of TABLE_CACHE.entries()) {
    if (now - v.updatedAt > TABLE_CACHE_TTL_MS) TABLE_CACHE.delete(k);
  }
  while (TABLE_CACHE.size > MAX_TABLE_CACHE) {
    const oldest = TABLE_CACHE.keys().next().value;
    if (oldest !== undefined) TABLE_CACHE.delete(oldest);
    else break;
  }
}

// stage48: validate conditional-formatting macro output before returning it to the WPS client.
// The local model occasionally answers with VBA (Sub ... End Sub) or prose that still contains
// "FormatConditions.Add"; wrapping that in "function Macro() { ... }" yields invalid JS and the
// client silently skips the formatting. Compile-only check (never executed); invalid => deterministic fallback.
function isValidCondFmtJs(code) {
  const s = String(code || "").trim();
  if (!s || !/FormatConditions\.Add/i.test(s)) return false;
  if (/\b(End Sub|End With|End If|End Function|Dim\s+[A-Za-z_]|Set\s+[A-Za-z_]+\s*=|ActiveWorkbook|vbCrLf|xlExpression)\b/i.test(s)) return false;
  try {
    // eslint-disable-next-line no-new-func
    new Function(s);
    return true;
  } catch {
    return false;
  }
}

// stage62: normalize near-valid JS (enum names / RGB() / ActiveWorkbook) and parse user intent
// deterministically so conditional formatting never silently drops the target column, threshold, or color.
function normalizeCondFmtJs(code) {
  let s = String(code || "").trim();
  if (!s) return "";
  if (/\b(End Sub|End With|End If|End Function|Dim\s+[A-Za-z_]|Set\s+[A-Za-z_]+\s*=)\b/i.test(s)) return "";
  s = s
    .replace(/Application\.ActiveWorkbook\.ActiveSheet/g, "Application.ActiveSheet")
    .replace(/\bxlCellValue\b/g, "1")
    .replace(/\bxlBetween\b/g, "1")
    .replace(/\bxlNotBetween\b/g, "2")
    .replace(/\bxlEqual\b/g, "3")
    .replace(/\bxlNotEqual\b/g, "4")
    .replace(/\bxlGreater\b/g, "5")
    .replace(/\bxlLess\b/g, "6")
    .replace(/\bxlGreaterEqual\b/g, "7")
    .replace(/\bxlLessEqual\b/g, "8")
    .replace(/\bRGB\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/gi, (_, r, g, b) => {
      const rv = Math.max(0, Math.min(255, Number(r) || 0));
      const gv = Math.max(0, Math.min(255, Number(g) || 0));
      const bv = Math.max(0, Math.min(255, Number(b) || 0));
      return String(rv + gv * 256 + bv * 65536);
    });
  return s;
}

function parseCondFmtSpec(question, tableCtx) {
  const q = String(question || "");
  const ctx = String(tableCtx || "");

  // 1) Parse table row bounds from table_content (e.g. 表单区域为："A1:H9" or A1:A10)
  let minRow = 1;
  let maxRow = 10;
  let hasHeaders = /表头数据为/.test(ctx);
  const sheetRangeMatch = ctx.match(/表单区域为[：:]\s*["']?\$?([A-Z]+)\$?(\d+)\s*:\s*\$?([A-Z]+)\$?(\d+)["']?/i);
  const anyRangeMatch = ctx.match(/\b\$?([A-Z]{1,3})\$?(\d+)\s*:\s*\$?([A-Z]{1,3})\$?(\d+)\b/i);
  if (sheetRangeMatch) {
    minRow = Number(sheetRangeMatch[2]) || 1;
    maxRow = Number(sheetRangeMatch[4]) || 10;
  } else if (anyRangeMatch) {
    minRow = Number(anyRangeMatch[2]) || 1;
    maxRow = Number(anyRangeMatch[4]) || 10;
  }

  // 2) Parse target range or column from question
  let targetRange = "";
  let explicitCol = "";
  const qRangeMatch = q.match(/\b\$?([A-Z]{1,3})\$?(\d+)\s*:\s*\$?([A-Z]{1,3})\$?(\d+)\b/i);
  if (qRangeMatch) {
    targetRange = `${qRangeMatch[1].toUpperCase()}${qRangeMatch[2]}:${qRangeMatch[3].toUpperCase()}${qRangeMatch[4]}`;
    explicitCol = qRangeMatch[1].toUpperCase();
  } else {
    const colMatch = q.match(/(?:第\s*)?([A-Z]{1,2})\s*列/i);
    if (colMatch) {
      explicitCol = colMatch[1].toUpperCase();
    } else if (hasHeaders) {
      for (const m of ctx.matchAll(/([A-Z]{1,2})1\s*:\s*["']([^"']+)["']/g)) {
        const col = m[1].toUpperCase();
        const header = m[2].trim();
        if (header && q.includes(header)) {
          explicitCol = col;
          break;
        }
      }
    }
    if (explicitCol) {
      const startRow = (hasHeaders && minRow === 1 && maxRow > 1) ? 2 : minRow;
      targetRange = `${explicitCol}${startRow}:${explicitCol}${Math.max(startRow, maxRow)}`;
    } else if (anyRangeMatch && !sheetRangeMatch) {
      targetRange = `${anyRangeMatch[1].toUpperCase()}${anyRangeMatch[2]}:${anyRangeMatch[3].toUpperCase()}${anyRangeMatch[4]}`;
    } else {
      const selMatch = ctx.match(/选中区域为[：:]\s*["']?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?["']?/i);
      if (selMatch && selMatch[3] && selMatch[4]) {
        targetRange = `${selMatch[1].toUpperCase()}${selMatch[2]}:${selMatch[3].toUpperCase()}${selMatch[4]}`;
      } else if (selMatch) {
        const col = selMatch[1].toUpperCase();
        const startRow = (hasHeaders && minRow === 1 && maxRow > 1) ? 2 : minRow;
        targetRange = `${col}${startRow}:${col}${Math.max(startRow, maxRow)}`;
      } else {
        targetRange = "A1:A10";
      }
    }
  }

  // 3) Parse operator & threshold(s)
  let op = 5; // xlGreater
  let formula1 = "50";
  let formula2 = "";
  let explicitThreshold = "";
  const parseNum = (numStr, unit) => {
    let n = Number(numStr);
    if (!Number.isFinite(n)) return numStr;
    if (unit === "万") n *= 10000;
    else if (unit === "千") n *= 1000;
    else if (unit === "百") n *= 100;
    else if (unit === "%") n /= 100;
    return String(n);
  };
  const betweenMatch = q.match(/(?:介于|在)\s*(-?\d+(?:\.\d+)?)\s*(万|千|百|%)?\s*(?:到|和|至|-|~)\s*(-?\d+(?:\.\d+)?)\s*(万|千|百|%)?/);
  if (betweenMatch) {
    op = 1;
    formula1 = parseNum(betweenMatch[1], betweenMatch[2]);
    formula2 = parseNum(betweenMatch[3], betweenMatch[4]);
    explicitThreshold = formula1;
  } else {
    if (/大于等于|>=|不小于/.test(q)) op = 7;
    else if (/小于等于|<=|不大于/.test(q)) op = 8;
    else if (/不等于|!=|<>/.test(q)) op = 4;
    else if (/小于|低于|少于|</.test(q)) op = 6;
    else if (/大于|超过|高于|多于|>/.test(q)) op = 5;
    else if (/等于|=/.test(q)) op = 3;

    const numMatch = q.match(/(?:大于等于|小于等于|不小于|不大于|不等于|大于|超过|高于|多于|小于|低于|少于|等于|>=|<=|!=|<>|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*(万|千|百|%)?/);
    if (numMatch) {
      formula1 = parseNum(numMatch[1], numMatch[2]);
      explicitThreshold = formula1;
    } else {
      const bareNum = q.match(/(-?\d+(?:\.\d+)?)\s*(万|千|百|%)/);
      if (bareNum) {
        formula1 = parseNum(bareNum[1], bareNum[2]);
        explicitThreshold = formula1;
      }
    }
  }

  // 4) Parse fill & font colors (BGR longs)
  let fillColor = 255;       // red
  let fontColor = 16777215;  // white
  if (/绿|green/i.test(q)) { fillColor = 5287936; fontColor = 16777215; }
  else if (/黄|yellow/i.test(q)) { fillColor = 65535; fontColor = 0; }
  else if (/蓝|blue/i.test(q)) { fillColor = 12611584; fontColor = 16777215; }
  else if (/橙|orange/i.test(q)) { fillColor = 49407; fontColor = 0; }
  else if (/紫|purple/i.test(q)) { fillColor = 10498160; fontColor = 16777215; }
  else if (/灰|gray|grey/i.test(q)) { fillColor = 12632256; fontColor = 0; }

  const addCall = formula2
    ? `rng.FormatConditions.Add(1, ${op}, "${formula1}", "${formula2}")`
    : `rng.FormatConditions.Add(1, ${op}, "${formula1}")`;
  const js = [
    `var rng = Application.ActiveSheet.Range("${targetRange}");`,
    `var fc = ${addCall};`,
    `fc.Interior.Color = ${fillColor};`,
    `fc.Font.Color = ${fontColor};`
  ].join("\n");

  return { targetRange, explicitCol, op, formula1, formula2, explicitThreshold, fillColor, fontColor, js };
}

function saveTableContext(sessionId, body) {
  if (!sessionId) return;
  pruneTableCache();
  const prev = TABLE_CACHE.get(sessionId) || {};
  TABLE_CACHE.set(sessionId, {
    tableStruct: body.table_struct ?? prev.tableStruct ?? "",
    encoding: body.table_struct_encoding ?? prev.encoding ?? "json",
    neighborInfo: body.neighbor_info !== undefined ? body.neighbor_info : prev.neighborInfo,
    operatePosition: body.operate_position ?? prev.operatePosition ?? "",
    updatedAt: Date.now()
  });
}

function formatTableContext(sessionId, inlineStruct, inlinePos) {
  const cached = sessionId ? TABLE_CACHE.get(sessionId) : null;
  const parts = [];
  const pos = inlinePos || cached?.operatePosition || "";
  if (pos) parts.push(`当前操作位置：${pos}`);
  const structStr = inlineStruct || cached?.tableStruct || "";
  if (structStr) {
    const text = typeof structStr === "string" ? structStr : JSON.stringify(structStr);
    parts.push(`表格结构上下文（截断至 4000 字）：\n${text.slice(0, 4000)}`);
  }
  if (cached?.neighborInfo) {
    const nText = typeof cached.neighborInfo === "string" ? cached.neighborInfo : JSON.stringify(cached.neighborInfo);
    parts.push(`相邻单元格信息：\n${nText.slice(0, 1200)}`);
  }
  return parts.join("\n\n");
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
  }
  return null;
}

function normalizeArgsExplain(val) {
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") {
          const k = item.arg || item.name || item.param || "";
          const v = item.explain || item.description || item.desc || "";
          return k && v ? `${k}: ${v}` : String(k || v || JSON.stringify(item));
        }
        return String(item || "").trim();
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function extractFormulaFromText(reply, fallback = "=SUM(A1:A10)") {
  const parsed = parseJsonLoose(reply);
  if (parsed && typeof parsed === "object") {
    const f = String(parsed.formula || parsed.recommended_formula || "").trim();
    if (f) {
      return {
        formula: f.startsWith("=") ? f : `=${f}`,
        explanation: {
          summary: String(parsed.summary || parsed.explanation?.summary || "已由本地模型生成公式").trim(),
          function_explain: String(parsed.function_explain || parsed.explanation?.function_explain || "").trim(),
          args_explain: normalizeArgsExplain(parsed.args_explain ?? parsed.explanation?.args_explain)
        }
      };
    }
  }
  const match = String(reply || "").match(/=[A-Za-z0-9_.\u4e00-\u9fa5]+\([^\r\n`]*\)/);
  if (match) {
    return {
      formula: match[0].trim(),
      explanation: {
        summary: String(reply || "").slice(0, 300).trim() || "已由本地模型生成公式",
        function_explain: "",
        args_explain: ""
      }
    };
  }
  return {
    formula: fallback,
    explanation: {
      summary: String(reply || "").slice(0, 300).trim() || "本地模型未能提取标准公式，已返回参考公式",
      function_explain: "",
      args_explain: ""
    }
  };
}

async function askLocalModel(deps, messages, options) {
  const model = deps.getModel();
  const plan = await deps.callModel({ ...deps.config, model }, messages, options);
  const reply = typeof plan?.reply === "string"
    ? plan.reply.trim()
    : (plan && typeof plan === "object" ? JSON.stringify(plan) : String(plan || "").trim());
  return { reply, parsed: plan, modelName: String(model?.name || "local-model") };
}

function makeEnvelope(data, code = 0, result = "success", msg = "") {
  return { code, result, msg, data };
}

export async function handleEtAi(req, res, pathname, deps) {
  const rawText = await deps.readText(req);
  let body = {};
  let encCtx = null;

  let v2Encrypted = false;
  if (pathname.startsWith("/api/v2/") && !req.headers["x-encryption-algorithm"]) {
    const v2Dec = decodeV2Request(rawText);
    v2Encrypted = v2Dec.encrypted;
    body = v2Dec.body || {};
  } else {
    if (req.headers["x-encryption-algorithm"]) {
      try {
        const dec = await deps.decryptRequest(req, rawText);
        if (dec?.body) {
          body = dec.body;
          encCtx = dec.ctx;
        }
      } catch { /* fallback to plaintext below */ }
    }
    if (!encCtx && rawText) {
      try { body = JSON.parse(rawText); } catch { body = {}; }
    }
  }

  const finishJson = (payload, status = 200) => {
    if (encCtx?.algorithm === "AESGCM") {
      // Native kaichatclient.DLL (AESGCM) parses single-line outer JSON and AES-GCM decrypts JSON["data"]
      const inner = JSON.stringify(payload?.data ?? {});
      const encData = deps.encryptResponse(inner, encCtx);
      if (encData) {
        const out = JSON.stringify({
          code: payload?.code ?? 0,
          result: payload?.result || "ok",
          msg: payload?.msg ?? "",
          data: encData
        });
        res.writeHead(status, {
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*"
        });
        return res.end(out);
      }
    }
    const text = JSON.stringify(payload, null, 2);
    const enc = encCtx ? deps.encryptResponse(text, encCtx) : null;
    if (!enc) return deps.sendJson(res, status, payload);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*"
    });
    return res.end(enc);
  };

  const sessionId = String(body?.chat_sess_id || body?.session_info?.session_id || body?.session_id || `et-${Date.now()}`);

  /* ---------- 0. 原生 aiapichatserver /api/v2/* 兼容路由（stage46/47：ketaiformula / kaichatclient） ---------- */
  if (pathname.startsWith("/api/v2/")) {
    const sendV2Envelope = (payload, status = 200) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-md5": computeContentMd5(text),
        "access-control-allow-origin": "*"
      });
      return res.end(text);
    };
    const v2Ok = (data = {}, extraTop = {}) => {
      if (v2Encrypted) {
        const encData = encryptV2Payload(data);
        return sendV2Envelope({ code: 0, result: "ok", msg: "", ...extraTop, data: encData });
      }
      return finishJson({ code: 0, result: "ok", msg: "", ...extraTop, data });
    };

    if (pathname === "/api/v2/session/create") {
      const sid = `v2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return v2Ok({ chat_sess_id: sid, session_id: sid, id: sid }, { chat_sess_id: sid, session_id: sid });
    }
    if (pathname === "/api/v2/session/close") {
      return v2Ok({});
    }
    if (pathname === "/api/v2/session/list") {
      return v2Ok({ list: [], items: [], total: 0 });
    }
    if (pathname === "/api/v2/session/message/list" || pathname === "/api/v2/session/message/history") {
      return v2Ok({ list: [], items: [], msg_list: [], total: 0 });
    }
    if (pathname === "/api/v2/session/message/delete" || pathname === "/api/v2/session/message/feedback") {
      return v2Ok({});
    }
    if (pathname === "/api/v2/chatet/detect_clarify") {
      return v2Ok({
        clarify_code: "QUESTION_RIGHT",
        clarify_analysis: "",
        clarify_recommends: []
      });
    }
    if (pathname === "/api/v2/chatet/datamining/async/result") {
      const taskId = String(body?.task_id || body?.req_id || body?.id || "");
      const cached = taskId ? V2_ASYNC_TASKS.get(taskId) : null;
      if (cached) {
        return v2Ok({ status: "done", finished: true, ...cached });
      }
      return v2Ok({ status: "done", finished: true, formula_res: "", explain: "" });
    }

    if (pathname === "/api/v2/chatet/data_structured") {
      const origTables = body?.biz_body?.biz_params?.tables || body?.tables || body?.table || "";
      let plainTables = origTables;
      const enc = body?.biz_body?.biz_params?.table_encoding || body?.biz_body?.biz_params?.tables_encoding || "";
      if (typeof plainTables === "string" && plainTables && (enc === "gzip" || plainTables.startsWith("H4sI"))) {
        try {
          plainTables = gunzipSync(Buffer.from(plainTables, "base64")).toString("utf8");
        } catch { /* keep raw */ }
      }
      if (plainTables) saveTableContext(sessionId, { table_struct: plainTables });
      const tablesKey = `tk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      // stage64: AI-Filling (ketaitoolbox) 解压 biz_info.tables 后期望数组，元素含 header_start_point / header_end_point。
      // 若入参为 tableList 对象，则构造标准结构化数组再 gzip+base64 回传；同时保留 TABLE_CACHE 原文供 E-01/E-04/E-05/lingxi 使用。
      let outTables = origTables || "";
      try {
        const parsed = typeof plainTables === "string" ? JSON.parse(plainTables) : plainTables;
        if (parsed && Array.isArray(parsed.tableList) && parsed.tableList.length > 0) {
          const structuredArr = parsed.tableList.map((t, idx) => {
            const s = Array.isArray(t.tableStart) ? t.tableStart : [0, 0];
            const e = Array.isArray(t.tableEnd) ? t.tableEnd : [0, 0];
            return {
              table_index: String(t.tableIndex ?? idx),
              sheet_name: String(parsed.sheetname || ""),
              header_start_point: [s[0], s[1]],
              header_end_point: [s[0], e[1]],
              data_start_point: [Math.min(s[0] + 1, e[0]), s[1]],
              data_end_point: [e[0], e[1]],
              table_start: s,
              table_end: e,
              tableInfo: t.tableInfo || {}
            };
          });
          outTables = gzipSync(Buffer.from(JSON.stringify(structuredArr), "utf8")).toString("base64");
        }
      } catch { /* keep origTables */ }
      return v2Ok({
        chat_sess_id: sessionId,
        session_id: sessionId,
        msg_finished: true,
        biz_body: {
          biz_info: {
            code: 0,
            code_msg: "",
            tables: outTables,
            tables_key: tablesKey,
            formula_session_id: sessionId
          }
        }
      });
    }

    if (
      pathname === "/api/v2/chat/completion" ||
      pathname === "/api/v2/chatet/datamining" ||
      pathname === "/api/v2/chatet/datamining/async/create"
    ) {
      // 1) 意图识别（wps_et_intent_intentrecognize / intention: true）直接放行 RANGE_FORMULAS
      const intentionCode = String(body?.biz_body?.billing_data?.intention_code || body?.intention_code || "");
      const bizSymbol = String(body?.biz_body?.biz_symbol || "");
      const secScene = String(body?.biz_body?.sec_text?.scene || "");
      if (body?.intention === true || intentionCode === "wps_et_intent_intentrecognize") {
        const entrance = String(body?.biz_body?.intention_params?.function_entrance || "");
        const intentPrompt = String(body?.msg_body?.message?.content || "");
        const isCondFmt =
          entrance.includes("format") ||
          body?.biz_body?.mode === "preview" ||
          /条件格式|标红|标黄|标绿|标蓝|高亮|背景色|填充色|字体颜色|变红|加粗/i.test(intentPrompt);
        const fnCode = isCondFmt ? "FORMATCONDITION" : "RANGE_FORMULAS";
        const innerMsg = {
          role: "assistant",
          content_type: "text",
          content: JSON.stringify({
            function_code: fnCode,
            subtasks: [{ ID: fnCode, id: fnCode, function_code: fnCode }]
          })
        };
        return v2Ok({
          chat_sess_id: sessionId,
          session_id: sessionId,
          msg_id: `v2-intent-${Date.now()}`,
          msg_finished: true,
          function_code: fnCode,
          subtasks: [{ ID: fnCode, id: fnCode, function_code: fnCode }],
          message: innerMsg,
          msg_body: {
            message: innerMsg
          },
          biz_body: {
            function_code: fnCode,
            biz_info: {
              code: 0,
              code_msg: "",
              function_code: fnCode,
              subtasks: [{ ID: fnCode, id: fnCode, function_code: fnCode }]
            }
          },
          data: JSON.stringify({
            function_code: fnCode,
            message: innerMsg,
            msg_body: { message: innerMsg }
          })
        });
      }
      // 2) 推荐提问（et_formula_recommend / et_explain_recommend）
      if (bizSymbol === "et_formula_recommend" || secScene === "et_explain_recommend") {
        return v2Ok({
          chat_sess_id: sessionId,
          session_id: sessionId,
          msg_finished: true,
          biz_body: {
            biz_info: {
              code: 0,
              code_msg: "",
              rec_res: [
                { question: "求A1到A10的和" },
                { question: "求A1到A10的平均值" },
                { question: "求A1到A10的最大值" }
              ]
            }
          }
        });
      }

      // stage64: E-10 Excel AI 填充（biz_symbol === "et_ai_intelligent_fill"）
      if (bizSymbol === "et_ai_intelligent_fill" || intentionCode === "wps_et_ai_fill") {
        const fillTable = String(body?.biz_body?.biz_params?.table || body?.msg_body?.message?.content || "").slice(0, 6000);
        const orderStr = String(body?.biz_body?.biz_params?.order || "").trim();
        const orderKeys = orderStr ? orderStr.split(",").map((x) => x.trim()).filter(Boolean) : [];
        const fillMsgs = [
          {
            role: "system",
            content: [
              "你是 WPS 表格 AI 智能填充引擎。请根据表格中已有的示例单元格规律，推算出所有待填充占位符键对应的值。",
              "只返回一行合法 JSON 对象，键名必须与待填充列表完全一致，值为对应的字符串结果，不要任何解释或 Markdown 围栏。",
              '示例格式：{"key1":"北京","key2":"杭州"}'
            ].join("\n")
          },
          {
            role: "user",
            content: `表格与示例数据：\n${fillTable}\n\n需要填充的占位符键列表：${orderKeys.join(", ") || orderStr}`
          }
        ];
        let fillVal = {};
        let fillModel = "local-model";
        try {
          const out = await askLocalModel(deps, fillMsgs, { rawText: true });
          fillModel = out.modelName;
          const parsed = parseJsonLoose(out.reply);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const src = parsed.fill_val && typeof parsed.fill_val === "object" ? parsed.fill_val : parsed;
            if (orderKeys.length) {
              for (const k of orderKeys) {
                if (src[k] !== undefined && src[k] !== null) fillVal[k] = String(src[k]);
              }
            } else {
              for (const [k, v] of Object.entries(src)) {
                if (v !== undefined && v !== null) fillVal[k] = String(v);
              }
            }
          }
          if (typeof deps.recordLastReply === "function") {
            deps.recordLastReply(JSON.stringify(fillVal), "et-fill");
          }
        } catch (error) {
          console.log(`[et-bridge] ai-fill error: ${error?.message || error}`);
        }
        return v2Ok({
          chat_sess_id: sessionId,
          session_id: sessionId,
          msg_id: `v2-fill-${Date.now()}`,
          msg_finished: true,
          model: fillModel,
          biz_body: {
            biz_info: {
              code: 0,
              code_msg: "",
              model_type: fillModel,
              fill_res: { fill_val: fillVal }
            }
          }
        });
      }

      const userPrompt = String(
        body?.msg_body?.message?.content ||
        body?.biz_body?.biz_params?.question ||
        body?.biz_body?.biz_params?.query ||
        body?.question ||
        body?.query ||
        body?.content ||
        body?.text ||
        body?.prompt ||
        body?.message?.content ||
        body?.session_info?.message?.content ||
        (Array.isArray(body?.messages) ? body.messages.map((m) => m?.content || "").filter(Boolean).join("\n") : "") ||
        ""
      ).trim();
      let rawTables = body?.biz_body?.biz_params?.tables || body?.tables || body?.table || body?.table_struct || body?.originTables || "";
      if (typeof rawTables === "string" && rawTables && (body?.biz_body?.biz_params?.table_encoding === "gzip" || body?.biz_body?.biz_params?.tables_encoding === "gzip" || rawTables.startsWith("H4sI"))) {
        try {
          rawTables = gunzipSync(Buffer.from(rawTables, "base64")).toString("utf8");
        } catch { /* keep raw */ }
      }
      const cachedTableStr = getLatestEtTableContext(15 * 60 * 1000);
      const tableStr = rawTables
        ? (typeof rawTables === "string" ? rawTables : JSON.stringify(rawTables)).slice(0, 5000)
        : cachedTableStr.slice(0, 5000);
      const isCondFmtTask =
        bizSymbol === "et_condition" ||
        intentionCode === "wps_et_tableoperation_formatcondition" ||
        String(body?.biz_body?.function_code || "").includes("FORMATCONDITION") ||
        String(body?.biz_body?.biz_params?.extra?.function_type || "").toUpperCase() === "FORMATCONDITION";
      const isAssistantChatOrAnalysis =
        intentionCode === "wps_et_assistant_chat" ||
        intentionCode === "wps_et_assistant_dataanalysis" ||
        String(body?.biz_body?.function_code || "").toUpperCase() === "CHAT" ||
        String(body?.biz_body?.function_code || "").toUpperCase() === "DATA_ANALYSIS";
      const isDeepThink = Boolean(body?.biz_body?.switch_thinking);
      const isFormulaTask =
        !isCondFmtTask && !isAssistantChatOrAnalysis && (
          pathname.includes("datamining") ||
          String(intentionCode || body?.task_type || body?.action || "").toLowerCase().includes("formula") ||
          /公式|求和|求.*和|平均|最大|最小|统计|汇总|sum|average|vlookup|xlookup|if|count/i.test(userPrompt)
        );

      const condTableCtx = String(body?.biz_body?.biz_params?.table_content || body?.biz_body?.function_parameters?.tableContent || tableStr || "");
      const condQuestion = String(body?.biz_body?.biz_params?.question || body?.biz_body?.biz_params?.question_content || body?.biz_body?.function_parameters?.questionContent || userPrompt || "大于50标红");
      const condSpec = isCondFmtTask ? parseCondFmtSpec(condQuestion, condTableCtx) : null;

      if (body?.submit_src) {
        const cleanSrc = String(body.submit_src).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "unknown";
        console.log(`[et-toolbox] submit src=${cleanSrc}`);
      }
      const reqSelection =
        body?.selection && Number(body.selection.rows) > 0 && Number(body.selection.cols) > 0
          ? {
              rows: Math.min(500, Math.floor(Number(body.selection.rows))),
              cols: Math.min(100, Math.floor(Number(body.selection.cols))),
              address: String(body.selection.address || "").slice(0, 32)
            }
          : null;
      const selectionSysPrompt = (!isCondFmtTask && !isFormulaTask && reqSelection)
        ? buildSelectionSystemPrompt(reqSelection)
        : "";

      const messages = isCondFmtTask
        ? [
            {
              role: "system",
              content: [
                "你是 WPS 表格条件格式 JS 宏生成器。只返回一行合法 JSON，不要任何多余解释、注释或 Markdown 围栏，格式：",
                '{"js":"var rng = Application.ActiveSheet.Range(\\"<区域>\\"); var fc = rng.FormatConditions.Add(1, <操作符>, \\"<阈值>\\"); fc.Interior.Color = <BGR整数>; fc.Font.Color = <BGR整数>;"}',
                "严格规则：",
                "1. 必须根据表格上下文（表单区域、表头）与用户需求准确填写区域（例如用户说G列且表单区域为A1:H9且第1行为表头，则区域为G2:G9），严禁编造无关区域或阈值。",
                "2. Type: 1=xlCellValue, 2=xlExpression；Operator: 1=Between, 3=Equal, 4=NotEqual, 5=Greater, 6=Less, 7=GreaterEqual, 8=LessEqual。必须直接写数字常量，禁止使用 VBA 语法或 xl* 枚举名。",
                "3. 颜色必须用 BGR 整数：红色填充 255（白字 16777215）、绿色 5287936（白字 16777215）、黄色 65535（黑字 0）、蓝色 12611584（白字 16777215）、橙色 49407（黑字 0）。"
              ].join("\n")
            },
            { role: "user", content: [condTableCtx.slice(0, 1200), `需求：${condQuestion}`].filter(Boolean).join("\n") }
          ]
        : isFormulaTask
          ? [
              {
                role: "system",
                content: [
                  "你是 WPS 表格公式助手。请根据用户需求与表格结构，生成一条准确的 Excel/WPS 公式。",
                  "只返回 JSON，不要附加多余解释。格式：",
                  '{"formula":"=SUM(A1:A10)","summary":"简短说明","function_explain":"所用函数说明","args_explain":"参数说明"}'
                ].join("\n")
              },
              { role: "user", content: [tableStr ? `表格上下文：\n${tableStr}` : "", `用户需求：${userPrompt || "生成常用汇总公式"}`].filter(Boolean).join("\n\n") }
            ]
          : (() => {
              const rawHist = Array.isArray(body?.history) ? body.history : [];
              const histMsgs = rawHist
                .slice(-8)
                .map((h) => ({
                  role: h?.role === "assistant" ? "assistant" : (h?.role === "user" ? "user" : ""),
                  content: String(h?.content || "").trim().slice(0, 1500)
                }))
                .filter((h) => h.role && h.content);
              const baseSys = selectionSysPrompt || (
                isDeepThink
                  ? "你是 WPS 表格 AI 助手（深度思考模式）。请结合给定的真实表格数据，先梳理关键计算步骤，再给出准确、结构化的中文分析结论与具体数值。"
                  : "你是 WPS 表格 AI 助手。请结合给定的真实表格数据，用简洁、准确、结构化的中文回答用户问题，给出真实汇总数值。"
              );
              return [
                { role: "system", content: baseSys },
                ...histMsgs,
                { role: "user", content: [tableStr ? `表格上下文：\n${tableStr}` : "", userPrompt || "请分析当前表格数据"].filter(Boolean).join("\n\n") }
              ];
            })();

      let replyText = "";
      let formulaOut = null;
      let modelName = "local-model";
      const condTimeoutMs = Number(process.env.DSH_CONDFMT_TIMEOUT_MS || 45000);
      const maxAttempts = isCondFmtTask ? 2 : 1;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const callOpts = isCondFmtTask
            ? { timeoutMs: condTimeoutMs }
            : (!isFormulaTask ? { rawText: true } : undefined);
          const out = await askLocalModel(deps, messages, callOpts);
          replyText = out.reply || "";
          modelName = out.modelName;
          if (typeof deps.recordLastReply === "function" && replyText) {
            deps.recordLastReply(replyText, "et-v2");
          }
          if (isFormulaTask) {
            formulaOut = extractFormulaFromText(replyText);
          }
          break;
        } catch (error) {
          if (attempt < maxAttempts) {
            try { console.log(`[et-bridge] condfmt attempt ${attempt} failed (${error?.message || error}), fast retrying...`); } catch { /* ignore */ }
            continue;
          }
          replyText = `[本地网关] 模型调用失败：${error.message}`;
          modelName = "local-fallback";
          if (isFormulaTask) {
            formulaOut = {
              formula: "=SUM(A1:A10)",
              explanation: { summary: replyText, function_explain: "", args_explain: "" }
            };
          }
        }
      }

      const cleanJsCode = isCondFmtTask
        ? (() => {
            const rawText = String(replyText || "").trim();
            let candidate = "";
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              try {
                const parsed = JSON.parse(jsonMatch[0]);
                if (typeof parsed?.js === "string" && parsed.js.trim()) {
                  candidate = parsed.js.trim();
                } else if (typeof parsed?.code === "string" && parsed.code.trim()) {
                  candidate = parsed.code.trim();
                }
              } catch { /* fallback below */ }
            }
            if (!candidate) {
              const m = rawText.match(/```(?:javascript|js)?\s*\r?\n?([\s\S]*?)```/i);
              candidate = (m ? m[1] : rawText).trim();
            }
            candidate = normalizeCondFmtJs(candidate);
            if (!isValidCondFmtJs(candidate)) {
              candidate = "";
            } else {
              const lines = candidate
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => l && !/^[\u4e00-\u9fff]/.test(l) && !l.startsWith("```"));
              candidate = lines.join("\n").trim();
              if (!isValidCondFmtJs(candidate)) candidate = "";
            }
            // stage62: guard against model ignoring explicit column/threshold from user prompt
            if (candidate && condSpec) {
              if (condSpec.explicitCol && !new RegExp(`Range\\(["']\\$?${condSpec.explicitCol}\\$?\\d`, "i").test(candidate)) {
                candidate = "";
              }
              if (candidate && condSpec.explicitThreshold && !candidate.includes(condSpec.explicitThreshold)) {
                candidate = "";
              }
            }
            // stage49/stage62: deterministic fallback uses parsed user column/range/threshold/color
            return candidate || (condSpec ? condSpec.js : 'var rng = Application.ActiveSheet.Range("A1:A10");\nvar fc = rng.FormatConditions.Add(1, 5, "50");\nfc.Interior.Color = 255;\nfc.Font.Color = 16777215;');
          })()
        : "";
      const condFmtMacroOutput = isCondFmtTask
        ? (() => {
            // stage49 root cause (hook\stage49_diag_report.md): the qingqiu_codex response path in
            // ketaiconditionalformat.dll (0x2da00 -> 0x2e530 -> vcall 0x2d190) does NOT strip markdown
            // fences and unconditionally appends "Macro();" before executing the JS. Output must be
            // pure JS: `function Macro() { ... }` with NO ``` fence and NO trailing Macro(); call.
            let body = String(cleanJsCode || "").trim();
            body = body.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
            if (/\bfunction\s+Macro\s*\(/.test(body)) {
              body = body.replace(/(^|\n)\s*Macro\s*\(\s*\)\s*;?\s*$/, "").trim();
            } else {
              body = `function Macro() {\n${body}\n}`;
            }
            return body;
          })()
        : "";
      const displayContent = isCondFmtTask ? condFmtMacroOutput : (formulaOut ? formulaOut.formula : replyText);
      const explainText = formulaOut ? (formulaOut.explanation?.summary || replyText) : replyText;
      const msgId = `v2-msg-${Date.now()}`;
      const formulaResObj = {
        formula: formulaOut ? formulaOut.formula : displayContent,
        explain: explainText,
        output: formulaOut ? formulaOut.formula : displayContent
      };
      const condFmtCodexNode = isCondFmtTask ? { data: { excel_js_res: { output: condFmtMacroOutput } } } : null;
      const condFmtBizInfo = isCondFmtTask
        ? {
            code: 0,
            code_msg: "",
            model_type: "qingqiu_codex",
            msg_content: condFmtMacroOutput,
            intention_code: "wps_et_tableoperation_formatcondition",
            qingqiu_codex: condFmtCodexNode,
            data: { excel_js_res: { output: condFmtMacroOutput } },
            excel_js_res: { output: condFmtMacroOutput },
            output: condFmtMacroOutput
          }
        : null;
      const resultData = {
        chat_sess_id: sessionId,
        session_id: sessionId,
        msg_id: msgId,
        msg_finished: true,
        model: modelName,
        content: displayContent,
        text: displayContent,
        formula: formulaOut ? formulaOut.formula : "",
        formula_res: formulaOut ? formulaOut.formula : "",
        explain: explainText,
        recommendations: formulaOut ? [formulaOut] : [],
        ...(reqSelection ? { expected: { rows: reqSelection.rows, cols: reqSelection.cols } } : {}),
        ...(isCondFmtTask
          ? {
              msg_content: condFmtMacroOutput,
              intention_code: "wps_et_tableoperation_formatcondition",
              model_type: "qingqiu_codex",
              qingqiu_codex: condFmtCodexNode,
              excel_js_res: { output: condFmtMacroOutput },
              output: condFmtMacroOutput,
              biz_info: condFmtBizInfo,
              data: { biz_info: condFmtBizInfo, data: { biz_info: condFmtBizInfo }, msg_content: condFmtMacroOutput, excel_js_res: { output: condFmtMacroOutput } }
            }
          : {}),
        msg_body: {
          message: {
            role: "assistant",
            content: displayContent,
            reason: ""
          }
        },
        biz_body: {
          biz_info: {
            code: 0,
            code_msg: "",
            model_type: isCondFmtTask ? "qingqiu_codex" : "local",
            formula_session_id: sessionId,
            formula_res: formulaResObj,
            ...(isCondFmtTask
              ? {
                  data: { excel_js_res: { output: condFmtMacroOutput } },
                  qingqiu_codex: { data: { excel_js_res: { output: condFmtMacroOutput } } },
                  excel_js_res: { output: condFmtMacroOutput },
                  output: condFmtMacroOutput
                }
              : {})
          }
        },
        message_data: {
          id: msgId,
          role: "assistant",
          content: { delta: displayContent, full: displayContent, content_type: "text" },
          msg_finished: true
        }
      };

      if (pathname === "/api/v2/chatet/datamining/async/create") {
        const taskId = `v2-task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        V2_ASYNC_TASKS.set(taskId, resultData);
        if (V2_ASYNC_TASKS.size > 50) {
          const oldest = V2_ASYNC_TASKS.keys().next().value;
          if (oldest) V2_ASYNC_TASKS.delete(oldest);
        }
        return v2Ok({ task_id: taskId, req_id: taskId, status: "done", ...resultData }, { task_id: taskId });
      }

      const wantStream = body?.stream === true || String(req.headers.accept || "").includes("text/event-stream");
      if (wantStream) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "access-control-allow-origin": "*"
        });
        const frame1 = v2Encrypted
          ? { code: 0, result: "ok", msg: "", data: encryptV2Payload({ ...resultData, msg_finished: false, stream_status: "reply" }) }
          : { code: 0, result: "ok", msg: "", data: { ...resultData, stream_status: "reply" } };
        const frame2 = v2Encrypted
          ? { code: 0, result: "ok", msg: "", data: encryptV2Payload({ ...resultData, msg_finished: true, stream_status: "done" }) }
          : { code: 0, result: "ok", msg: "", data: { ...resultData, stream_status: "done" } };
        res.write(`data: ${JSON.stringify(frame1)}\n\n`);
        res.write(`data: ${JSON.stringify(frame2)}\n\n`);
        return res.end();
      }
      return v2Ok(resultData);
    }

    return v2Ok({ session_id: sessionId, path: pathname });
  }

  /* ---------- 1. 权限与配置/指令探测桩（保持表格 AI 面板畅通） ---------- */
  if (pathname === "/office/v5/ai/aigc/completions/intention") {
    const q = String(body?.session_info?.message?.content || body?.message?.content || body?.query || "").trim();
    const scene = String(body?.audit_info?.scene || body?.scene || "");
    const intentCode = String(body?.billing_info?.intention_code || body?.intention_code || "");
    const isCond = /条件格式|标红|标黄|标绿|标蓝|高亮|背景色|填充色|字体颜色/i.test(q);
    const isExplicitFormula = /写公式|生成公式|公式|vlookup|xlookup|sumif|countif/i.test(q);
    const isFormula = /公式|求和|求.*和|平均|最大|最小|统计|汇总|sum|average|vlookup|xlookup|if|count/i.test(q);
    const isAssistant = scene === "et_assistant" || intentCode === "wps_et_assistant_intentrecognize";
    const fnCode = isCond
      ? "FORMATCONDITION"
      : (isAssistant ? (isExplicitFormula ? "RANGE_FORMULAS" : "CHAT") : (isFormula ? "RANGE_FORMULAS" : "CHAT"));
    return finishJson(makeEnvelope({
      function_code: fnCode,
      rewrite_query: q,
      query_type: fnCode === "RANGE_FORMULAS" ? "formula" : "qa",
      session_id: sessionId
    }));
  }

  if (pathname.startsWith("/office/v5/ai/ingress/privilege/")) {
    const flowId = `dsh-flow-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return finishJson(makeEnvelope({
      reason_code: 0,
      can_continue: true,
      can_use: true,
      has_privilege: true,
      is_agree: true,
      success: true,
      deduct_result: true,
      flow_id: flowId,
      remain_value: 999,
      remain_times: 999,
      preview_times: 999,
      total_value: 999,
      used_value: 0
    }, 0, "ok", ""));
  }

  /* ---------- stage64/66-D: E-06 Excel AI 批量生成直连端点（经 callModelLogged） ---------- */
  if (pathname === "/api/et/batch-generate") {
    const prompt = String(body?.prompt || "").trim();
    const headers = Array.isArray(body?.headers) ? body.headers : [];
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    const targetCol = String(body?.targetCol || "").trim();
    const selObj =
      body?.selection && Number(body.selection.rows) > 0 && Number(body.selection.cols) > 0
        ? { rows: Math.min(500, Math.floor(Number(body.selection.rows))), cols: Math.min(100, Math.floor(Number(body.selection.cols))), address: String(body.selection.address || "") }
        : (rows.length > 0 ? { rows: rows.length, cols: 1, address: "" } : null);
    const tableCtx = rows.length
      ? JSON.stringify({ headers, rows }).slice(0, 6000)
      : getLatestEtTableContext(15 * 60 * 1000).slice(0, 6000);
    const sysContent = selObj
      ? buildSelectionSystemPrompt(selObj)
      : [
          "你是 WPS 表格 AI 批量生成引擎。请根据用户指令和表格每行数据，为每一行生成对应的结果值。",
          "只返回合法 JSON 对象，格式：",
          '{"summary":"简短中文说明","targetCol":"目标列字母或列名","values":["第1行结果","第2行结果"]}',
          "要求：values 数组长度必须与数据行数一致，每项为纯文本结果，禁止 Markdown、表格、坐标或序号。"
        ].join("\n");
    const batchMsgs = [
      { role: "system", content: sysContent },
      {
        role: "user",
        content: [
          `指令：${prompt || "按行生成摘要"}`,
          targetCol ? `目标列：${targetCol}` : "",
          `表格数据：\n${tableCtx}`
        ].filter(Boolean).join("\n\n")
      }
    ];
    try {
      const out = await askLocalModel(deps, batchMsgs, { rawText: true });
      const parsed = parseJsonLoose(out.reply);
      const matrix = Array.isArray(parsed?.matrix)
        ? parsed.matrix.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]))
        : null;
      const values = matrix
        ? matrix.map((r) => r.join("\t"))
        : (Array.isArray(parsed?.values) ? parsed.values.map((v) => String(v ?? "")) : []);
      const summary = String(parsed?.summary || out.reply || "已完成批量生成").trim();
      if (typeof deps.recordLastReply === "function") {
        deps.recordLastReply(summary, "et-batch");
      }
      return deps.sendJson(res, 200, {
        ok: true,
        model: out.modelName,
        summary,
        targetCol: String(parsed?.targetCol || targetCol || ""),
        values,
        ...(matrix ? { matrix } : {}),
        ...(selObj ? { expected: { rows: selObj.rows, cols: selObj.cols } } : {})
      });
    } catch (error) {
      return deps.sendJson(res, 200, { ok: false, error: `本地模型批量生成失败：${error.message}` });
    }
  }

  /* ---------- stage66-D (A1): 只读 COM 获取当前选区维度与参考列 ---------- */
  if (pathname === "/api/et/selection") {
    const selRunner = typeof deps.runEtSelectionInfo === "function" ? deps.runEtSelectionInfo : runEtSelectionInfo;
    const result = await selRunner();
    console.log(
      `[et-selection] sheet=${result?.sheet || "-"} addr=${result?.address || "-"} rows=${Number(result?.rows || 0)} cols=${Number(result?.cols || 0)} empty=${Boolean(result?.isEmpty)}${result?.error ? ` error=${String(result.error).slice(0, 120)}` : ""}`
    );
    return deps.sendJson(res, 200, result);
  }

  /* ---------- stage66/66-D (E-06): 批量生成结果写入选区（支持 mode=selection&strict、dryRun、snapshot） ---------- */
  if (pathname === "/api/et/write-selection") {
    const matrix = Array.isArray(body?.matrix)
      ? body.matrix.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]))
      : null;
    const values = Array.isArray(body?.values) ? body.values.map((v) => String(v ?? "")) : [];
    const force = Boolean(body?.force);
    const mode = body?.mode === "selection" ? "selection" : "grid";
    const strict = Boolean(body?.strict);
    const dryRun = Boolean(body?.dryRun);
    const reqRows = Number(body?.rows || 0) > 0 ? Math.floor(Number(body.rows)) : 0;
    const reqCols = Number(body?.cols || 0) > 0 ? Math.floor(Number(body.cols)) : 0;
    const totalRows = matrix ? matrix.length : values.length;
    if (!totalRows) return deps.sendJson(res, 200, { ok: false, error: "没有可写入的内容（解析结果为空）" });
    if (totalRows > 5000) return deps.sendJson(res, 200, { ok: false, error: "写入内容行数超过上限 5000" });
    const writeRunner = typeof deps.runEtWriteRange === "function" ? deps.runEtWriteRange : runEtWriteRange;
    const psPayload = {
      values,
      ...(matrix ? { matrix } : {}),
      force,
      mode,
      strict,
      dryRun,
      ...(reqRows ? { rows: reqRows } : {}),
      ...(reqCols ? { cols: reqCols } : {}),
      snapshotDir: getEtSnapshotDir()
    };
    const result = await writeRunner(JSON.stringify(psPayload));
    if (result?.ok && !dryRun && result?.snapshotId) {
      LAST_SNAPSHOT_ID = String(result.snapshotId);
    }
    console.log(
      `[et-write-selection] ok=${Boolean(result?.ok)} mode=${result?.mode || mode} strict=${Boolean(result?.strict ?? strict)} rows=${Number(result?.rows || reqRows || 0)} cols=${Number(result?.cols || reqCols || 0)} target=${result?.target || "-"} written=${Number(result?.written || 0)} needConfirm=${Boolean(result?.needConfirm)} force=${force}${dryRun ? " dryRun=true" : ""}${result?.error ? ` error=${String(result.error).slice(0, 120)}` : ""}`
    );
    if (typeof deps.recordLastReply === "function" && result?.ok && !dryRun) {
      deps.recordLastReply(`E-06 写入选区 ${result.written} 格到 ${result.target}`, "et-write-selection");
    }
    return deps.sendJson(res, 200, result);
  }

  /* ---------- stage66-D (A3): 撤销上次选区写入（优先 Application.Undo，失败回退 snapshot） ---------- */
  if (pathname === "/api/et/undo") {
    const snapId = String(body?.snapshotId || LAST_SNAPSHOT_ID || "").replace(/[^a-zA-Z0-9._-]/g, "");
    const snapPath = snapId ? join(getEtSnapshotDir(), `${snapId}.json`) : "";
    const undoRunner = typeof deps.runEtUndo === "function" ? deps.runEtUndo : runEtUndo;
    const result = await undoRunner(JSON.stringify({ snapshotId: snapId, snapshotPath: snapPath }));
    console.log(
      `[et-undo] ok=${Boolean(result?.ok)} mode=${result?.mode || "-"} target=${result?.target || "-"}${result?.error ? ` error=${String(result.error).slice(0, 120)}` : ""}`
    );
    return deps.sendJson(res, 200, result);
  }

  if (
    pathname === "/office/v5/ai/sheetpilot/configs/list" ||
    pathname === "/office/v5/ai/et/etagent/api/v1/user/configs"
  ) {
    const reqKeys = Array.isArray(body?.params?.keys) ? body.params.keys : [];
    const resMap = {};
    for (const k of reqKeys) resMap[String(k)] = 0;
    return finishJson(makeEnvelope({ res: resMap }));
  }

  if (
    pathname === "/office/v5/ai/sheetpilot/configs/update" ||
    pathname === "/office/v5/ai/et/etagent/api/v1/user/configs/update" ||
    pathname === "/office/v5/ai/et/etabtesting/api/v1/features/batch_evaluate"
  ) {
    return finishJson(makeEnvelope({}));
  }

  if (pathname.startsWith("/office/v5/ai/et/etagent/api/v1/instructions")) {
    return finishJson(makeEnvelope({
      pinned_limit: 5,
      recommends: {
        tableOperationQuestions: [],
        pinnedInstructions: []
      }
    }));
  }

  /* ---------- 2. 表格结构上下文同步 ---------- */
  if (pathname === "/office/v5/ai/sheetpilot/data_agent/update_table") {
    saveTableContext(sessionId, body);
    return finishJson(makeEnvelope({ session_id: sessionId, ok: true }));
  }

  if (pathname === "/office/v5/ai/sheetpilot/data_agent/sample") {
    return finishJson(makeEnvelope({ session_id: sessionId, samples: [] }));
  }

  /* ---------- 3. AI 写公式（formula_companion） ---------- */
  if (pathname === "/office/v5/ai/sheetpilot/data_agent/formula_companion") {
    const query = String(body.query || body?.session_info?.message?.content || "").trim();
    const ctx = formatTableContext(sessionId, body.table_struct, body.operate_position);
    const messages = [
      {
        role: "system",
        content: [
          "你是 WPS 表格公式助手。请根据用户需求与表格结构，生成一条准确的 Excel/WPS 公式。",
          "只返回 JSON，不要附加多余解释。格式：",
          '{"formula":"=SUM(A2:A10)","summary":"简短说明","function_explain":"所用函数说明","args_explain":"参数1: 含义\\n参数2: 含义"}'
        ].join("\n")
      },
      { role: "user", content: [ctx, `用户需求：${query || "生成常用汇总公式"}`].filter(Boolean).join("\n\n") }
    ];
    try {
      const { reply, modelName } = await askLocalModel(deps, messages);
      const out = extractFormulaFromText(reply);
      return finishJson(makeEnvelope({
        session_id: sessionId,
        model: modelName,
        recommendations: [out]
      }));
    } catch (error) {
      return finishJson(makeEnvelope({
        session_id: sessionId,
        model: "local-fallback",
        recommendations: [{
          formula: "=SUM(A1:A10)",
          explanation: {
            summary: `[本地网关] 模型调用失败：${error.message}`,
            function_explain: "请检查 gateway/config.json 或点击右上角设置按钮测试模型连接。",
            args_explain: ""
          }
        }]
      }));
    }
  }

  /* ---------- 4. AI 修公式（formula_correction / formula_repair） ---------- */
  if (
    pathname === "/office/v5/ai/sheetpilot/data_agent/formula_correction" ||
    pathname === "/office/v5/ai/sheetpilot/formula_repair"
  ) {
    const formulaStr = String(body.formula_str || body.formula || body?.session_info?.message?.content || "").trim();
    const ctx = formatTableContext(sessionId, body.table_struct, body.operate_position);
    const messages = [
      {
        role: "system",
        content: [
          "你是 WPS 表格公式纠错助手。请诊断用户公式中的语法或逻辑错误，并给出修复后的公式。",
          "只返回 JSON，不要附加多余文字。格式：",
          '{"formula":"=修复后的公式","summary":"错误原因与修复说明","function_explain":"函数说明","args_explain":"参数1: 含义\\n参数2: 含义"}'
        ].join("\n")
      },
      { role: "user", content: [ctx, `待修复公式：${formulaStr || "=SUM("}`].filter(Boolean).join("\n\n") }
    ];
    try {
      const { reply, modelName } = await askLocalModel(deps, messages);
      const out = extractFormulaFromText(reply, formulaStr || "=SUM(A1:A10)");
      return finishJson(makeEnvelope({
        session_id: sessionId,
        model: modelName,
        recommendations: [out]
      }));
    } catch (error) {
      return finishJson(makeEnvelope({
        session_id: sessionId,
        model: "local-fallback",
        recommendations: [{
          formula: formulaStr || "=SUM(A1:A10)",
          explanation: {
            summary: `[本地网关] 公式修复调用失败：${error.message}`,
            function_explain: "",
            args_explain: ""
          }
        }]
      }));
    }
  }

  /* ---------- 5. AI 解释公式（formula_explain） ---------- */
  if (pathname === "/office/v5/ai/sheetpilot/data_agent/formula_explain") {
    const items = Array.isArray(body.items) && body.items.length
      ? body.items
      : [{ index: "1", original_formula: String(body.formula || ""), recommended_formula: "" }];
    const results = [];
    for (const item of items) {
      const idx = String(item.index || "1");
      const formula = String(item.original_formula || item.recommended_formula || "").trim();
      const ctx = formatTableContext(sessionId, "", item.operate_position || body.operate_position);
      const messages = [
        {
          role: "system",
          content: [
            "你是 WPS 表格公式解释助手。请用清晰简洁的中文解释给定公式的含义、所用函数与各参数。",
            "只返回 JSON，格式：",
            '{"summary":"总体作用","function_explain":"函数说明","args_explain":"参数1: 含义\\n参数2: 含义"}'
          ].join("\n")
        },
        { role: "user", content: [ctx, `请解释公式：${formula || "=SUM(A1:A10)"}`].filter(Boolean).join("\n\n") }
      ];
      try {
        const { reply } = await askLocalModel(deps, messages);
        const parsed = parseJsonLoose(reply);
        const explanation = parsed && typeof parsed === "object"
          ? {
              summary: String(parsed.summary || reply.slice(0, 300)).trim() || "公式解释",
              function_explain: String(parsed.function_explain || "").trim(),
              args_explain: normalizeArgsExplain(parsed.args_explain)
            }
          : {
              summary: reply || `公式 ${formula} 的解释`,
              function_explain: "",
              args_explain: ""
            };
        results.push({ index: idx, success: true, explanation });
      } catch (error) {
        results.push({
          index: idx,
          success: true,
          explanation: {
            summary: `[本地网关] 公式解释调用失败：${error.message}`,
            function_explain: "",
            args_explain: ""
          }
        });
      }
    }
    return finishJson(makeEnvelope({ session_id: sessionId, results }));
  }

  /* ---------- 6. SheetPilot 通用对话 / 条件格式脚本（sheetpilot/chat） ---------- */
  if (pathname === "/office/v5/ai/sheetpilot/chat") {
    const pr = body?.system_prompt?.attrs?.prompt_replace || {};
    const query = String(pr.query || body?.session_info?.message?.content || body.query || "").trim();
    const ctx = formatTableContext(sessionId, pr.tablestruct || body.table_struct, pr.position || body.operate_position);
    const isConditionalFormat = Boolean(pr.tablestruct && pr.position);
    const messages = [
      {
        role: "system",
        content: isConditionalFormat
          ? "你是 WPS 表格条件格式脚本助手。请根据用户的条件格式需求与表格结构，返回可直接执行的 WPS JS 宏代码（如无把握请给出最简洁清晰的脚本）。"
          : "你是 WPS 表格 AI 助手，擅长数据分析、公式编写与表格处理。请用简洁清晰的中文回答。"
      },
      { role: "user", content: [ctx, query || "请分析当前表格数据"].filter(Boolean).join("\n\n") }
    ];
    let reply = "";
    try {
      const out = await askLocalModel(deps, messages);
      reply = out.reply || "已完成分析。";
    } catch (error) {
      reply = `[本地网关] 模型调用失败：${error.message}（请检查 gateway/config.json 模型配置）`;
    }
    const msgId = `et-msg-${Date.now()}`;
    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "access-control-allow-origin": "*"
      });
      res.write(`data: ${JSON.stringify(makeEnvelope({
        session_id: sessionId,
        message_data: {
          id: msgId,
          role: "assistant",
          content: { delta: reply, full: reply },
          msg_finished: true
        }
      }))}\n\n`);
      return res.end();
    }
    return finishJson(makeEnvelope({
      session_id: sessionId,
      message_data: {
        id: msgId,
        role: "assistant",
        content: { full: reply },
        msg_finished: true
      }
    }));
  }

  /* ---------- 7. SSE 流式表格分析端点（chart_insight / rec_pivot_table / line_wrapping） ---------- */
  if (
    pathname === "/office/v5/ai/sheetpilot/chart_insight" ||
    pathname === "/office/v5/ai/sheetpilot/rec_pivot_table" ||
    pathname === "/office/v5/ai/sheetpilot/line_wrapping"
  ) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "access-control-allow-origin": "*"
    });
    if (pathname === "/office/v5/ai/sheetpilot/line_wrapping") {
      const items = Array.isArray(body.items) ? body.items : [];
      const mapped = {};
      for (const it of items) {
        if (it && it.address && typeof it.text === "string") mapped[it.address] = it.text;
      }
      res.write(`data: ${JSON.stringify(makeEnvelope({ line_wrapping_result: mapped, stream_status: "end" }))}\n\n`);
      return res.end();
    }
    const isPivot = pathname.endsWith("/rec_pivot_table");
    const promptText = JSON.stringify(body).slice(0, 3500);
    const messages = [
      {
        role: "system",
        content: isPivot
          ? "你是 WPS 表格数据透视表推荐助手。请根据表格结构给出简洁的透视表维度（行、列、值）推荐。"
          : "你是 WPS 表格图表洞察助手。请根据给定的图表与数据信息，提炼 3~5 条核心数据洞察结论。"
      },
      { role: "user", content: promptText }
    ];
    let reply = "";
    try {
      const out = await askLocalModel(deps, messages);
      reply = out.reply || "已完成分析。";
    } catch (error) {
      reply = `[本地网关] 模型调用失败：${error.message}`;
    }
    res.write(`data: ${JSON.stringify(makeEnvelope({
      session_id: sessionId,
      content: reply,
      insight: reply,
      stream_status: "end"
    }))}\n\n`);
    return res.end();
  }

  /* ---------- 7b. AI 分列（E-09: sheetpilot/column_splitting/detect & extract，stage64） ---------- */
  if (
    pathname === "/office/v5/ai/sheetpilot/column_splitting/detect" ||
    pathname === "/office/v5/ai/sheetpilot/column_splitting/extract"
  ) {
    const isExtract = pathname.endsWith("/extract");
    const colData = body?.column_data && typeof body.column_data === "object" ? body.column_data : {};
    const rawItems = Array.isArray(colData.origin_column_content)
      ? colData.origin_column_content
      : (Array.isArray(body?.origin_column_content)
          ? body.origin_column_content
          : (Array.isArray(body?.origin_data) ? body.origin_data : []));
    const originTexts = rawItems.map((it) => {
      if (it && typeof it === "object") return String(it.origin_data ?? it.text ?? it.value ?? "").trim();
      return String(it ?? "").trim();
    });
    const nonEmpty = originTexts.filter(Boolean);
    const reqHeaders = Array.isArray(colData.split_table_header)
      ? colData.split_table_header.map((h) => String(h || "").trim()).filter(Boolean)
      : (Array.isArray(body?.table_header) ? body.table_header.map((h) => String(h || "").trim()).filter(Boolean) : []);
    const promptHint = String(body?.prompt_data || colData.column_pattern_data || "").trim();

    const fallbackSplit = (items, hintHeaders) => {
      const sepRe = /[-—–/|,，、:：\s]+/;
      const rows = items.map((s) => {
        const parts = s.split(sepRe).map((p) => p.trim()).filter(Boolean);
        return parts.length >= 2 ? parts : [s, ""];
      });
      const colCount = Math.max(2, ...rows.map((r) => r.length));
      const padded = rows.map((r) => {
        const out = r.slice(0, colCount);
        while (out.length < colCount) out.push("");
        return out;
      });
      const headers = hintHeaders.length === colCount
        ? hintHeaders
        : Array.from({ length: colCount }, (_, i) => `分列${i + 1}`);
      return { headers, rows: padded };
    };

    let headers = reqHeaders;
    let rows = [];
    if (nonEmpty.length > 0) {
      const messages = [
        {
          role: "system",
          content: [
            "你是 WPS 表格 AI 分列引擎。请将输入的单列文本按语义拆分为结构化多列。",
            "只输出严格合法的 JSON（不要 Markdown 围栏或解释），格式：",
            '{"table_header":["列名1","列名2"],"table_content":[["第1行第1列","第1行第2列"],["第2行第1列","第2行第2列"]]}',
            "要求：table_content 的行数必须与输入数组长度完全一致，每行列数必须与 table_header 长度完全一致。"
          ].join("\n")
        },
        {
          role: "user",
          content: [
            reqHeaders.length ? `目标列名：${JSON.stringify(reqHeaders)}` : "",
            promptHint ? `拆分规则提示：${promptHint}` : "",
            `待分列数据（共 ${originTexts.length} 项）：\n${JSON.stringify(originTexts.slice(0, 60))}`
          ].filter(Boolean).join("\n")
        }
      ];
      try {
        const { reply } = await askLocalModel(deps, messages);
        const parsed = parseJsonLoose(reply);
        if (parsed && Array.isArray(parsed.table_header) && Array.isArray(parsed.table_content) && parsed.table_content.length > 0) {
          const parsedHeaders = parsed.table_header.map((h) => String(h || "").trim()).filter(Boolean);
          const colCount = Math.max(1, parsedHeaders.length);
          const normRows = originTexts.map((orig, idx) => {
            const r = Array.isArray(parsed.table_content[idx]) ? parsed.table_content[idx] : [orig];
            const out = r.slice(0, colCount).map((c) => String(c ?? "").trim());
            while (out.length < colCount) out.push("");
            return out;
          });
          headers = parsedHeaders;
          rows = normRows;
        }
      } catch { /* fallback below */ }
    }
    if (!rows.length || !headers.length) {
      const fb = fallbackSplit(originTexts.length ? originTexts : ["示例-值"], reqHeaders);
      headers = fb.headers;
      rows = fb.rows;
    }
    const patternDesc = `按语义拆分为 ${headers.join(" / ")}`;
    const splitItems = originTexts.map((orig, idx) => ({
      origin_data: orig,
      split_content: rows[idx] || [orig],
      sort: idx
    }));
    const resultObj = {
      table_header: headers,
      table_content: rows,
      prompt_data: patternDesc,
      preview_result_status: "valid_preview",
      version: "1.0"
    };

    if (isExtract) {
      return finishJson(makeEnvelope({
        session_id: sessionId,
        msg_finished: true,
        column_split_result: splitItems,
        table_header: headers,
        table_content: rows,
        split_table_header: headers,
        split_table_content: rows,
        extra: {
          column_split_result: splitItems,
          table_header: headers,
          table_content: rows
        }
      }));
    }
    return finishJson(makeEnvelope({
      session_id: sessionId,
      msg_finished: true,
      preview_result_status: "valid_preview",
      column_analyze_result: resultObj,
      split_table_header: headers,
      split_table_content: rows,
      table_header: headers,
      table_content: rows,
      column_pattern_data: patternDesc,
      extra: {
        preview_result_status: "valid_preview",
        column_analyze_result: resultObj,
        table_header: headers,
        table_content: rows,
        prompt_data: patternDesc
      }
    }));
  }

  /* ---------- 8. 其它未显式覆盖的表格 AI 子路径优雅降级 ---------- */
  return finishJson(makeEnvelope({
    session_id: sessionId,
    degraded: true,
    message: `本地网关已接管表格 AI（路径 ${pathname} 为云端扩展接口，已返回兼容空响应）`
  }));
}
