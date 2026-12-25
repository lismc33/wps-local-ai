// et-bridge.mjs — WPS 表格（Excel / ET）AI 路由处理模块（stage38 / Step 5A）
// 协议来源：WPS 12.1.0.30323 office6\addons\ketaitoolbox\toolbox-common.js、ketcopilot.dll、ketaiformula.dll 静态实测。
// 覆盖端点：
//   - /office/v5/ai/sheetpilot/data_agent/{update_table, formula_companion, formula_correction, formula_explain, sample}
//   - /office/v5/ai/sheetpilot/{chat, formula_repair, chart_insight, rec_pivot_table, line_wrapping, configs/list, configs/update}
//   - /office/v5/ai/et/etagent/api/v1/* & /office/v5/ai/et/etabtesting/api/v1/*
//   - /office/v5/ai/ingress/privilege/{auth, privilege_query, use_ai_privilege}

import { gunzipSync } from "node:zlib";
import { computeContentMd5, decodeV2Request, encryptV2Payload } from "./v2-crypto.mjs";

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
    pathname.startsWith("/api/v2/")
  );
}

export function getLatestEtTableContext(maxAgeMs = 10 * 60 * 1000) {
  const now = Date.now();
  let best = null;
  for (const [, v] of TABLE_CACHE.entries()) {
    if (!v || !v.tableStruct || now - v.updatedAt > maxAgeMs) continue;
    if (!best || v.updatedAt > best.updatedAt) best = v;
  }
  if (!best) return "";
  const raw = typeof best.tableStruct === "string" ? best.tableStruct : JSON.stringify(best.tableStruct);
  return raw.slice(0, 6000);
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

async function askLocalModel(deps, messages) {
  const model = deps.getModel();
  const plan = await deps.callModel({ ...deps.config, model }, messages);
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
      let rawTables = body?.biz_body?.biz_params?.tables || body?.tables || body?.table || "";
      const enc = body?.biz_body?.biz_params?.table_encoding || body?.biz_body?.biz_params?.tables_encoding || "";
      if (typeof rawTables === "string" && rawTables && enc === "gzip") {
        try {
          rawTables = gunzipSync(Buffer.from(rawTables, "base64")).toString("utf8");
        } catch { /* keep raw */ }
      }
      if (rawTables) saveTableContext(sessionId, { table_struct: rawTables });
      const tablesKey = `tk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      return v2Ok({
        chat_sess_id: sessionId,
        session_id: sessionId,
        msg_finished: true,
        biz_body: {
          biz_info: {
            code: 0,
            code_msg: "",
            tables: rawTables || "",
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
      if (typeof rawTables === "string" && rawTables && (body?.biz_body?.biz_params?.table_encoding === "gzip" || body?.biz_body?.biz_params?.tables_encoding === "gzip")) {
        try {
          rawTables = gunzipSync(Buffer.from(rawTables, "base64")).toString("utf8");
        } catch { /* keep raw */ }
      }
      const tableStr = rawTables
        ? (typeof rawTables === "string" ? rawTables : JSON.stringify(rawTables)).slice(0, 3500)
        : "";
      const isCondFmtTask =
        bizSymbol === "et_condition" ||
        intentionCode === "wps_et_tableoperation_formatcondition" ||
        String(body?.biz_body?.function_code || "").includes("FORMATCONDITION") ||
        String(body?.biz_body?.biz_params?.extra?.function_type || "").toUpperCase() === "FORMATCONDITION";
      const isFormulaTask =
        !isCondFmtTask && (
          pathname.includes("datamining") ||
          String(intentionCode || body?.task_type || body?.action || "").toLowerCase().includes("formula") ||
          /公式|求和|求.*和|平均|最大|最小|统计|汇总|sum|average|vlookup|xlookup|if|count/i.test(userPrompt)
        );

      const condTableCtx = String(body?.biz_body?.biz_params?.table_content || body?.biz_body?.function_parameters?.tableContent || tableStr || "");
      const condQuestion = String(body?.biz_body?.biz_params?.question || body?.biz_body?.biz_params?.question_content || userPrompt || "大于50标红");

      const messages = isCondFmtTask
        ? [
            {
              role: "system",
              content: [
                "你是 WPS 表格条件格式助手。只返回一行 JSON，不要任何多余文字或注释，格式：",
                '{"js":"var rng = Application.ActiveSheet.Range(\\"A1:A10\\"); var fc = rng.FormatConditions.Add(1, 5, \\"50\\"); fc.Interior.Color = 255; fc.Font.Color = 16777215;"}',
                "Type: 1=xlCellValue, 2=xlExpression; Operator: 3=Equal, 5=Greater, 6=Less, 7=GreaterEqual, 8=LessEqual, 1=Between。"
              ].join("\n")
            },
            { role: "user", content: [condTableCtx.slice(0, 400), `需求：${condQuestion}`].filter(Boolean).join("\n") }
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
          : [
              { role: "system", content: "你是 WPS 表格 AI 助手。请用简洁清晰的中文回答用户问题。" },
              { role: "user", content: [tableStr ? `表格上下文：\n${tableStr}` : "", userPrompt || "请分析当前表格数据"].filter(Boolean).join("\n\n") }
            ];

      let replyText = "";
      let formulaOut = null;
      let modelName = "local-model";
      try {
        const out = await askLocalModel(deps, messages);
        replyText = out.reply || "";
        modelName = out.modelName;
        if (typeof deps.recordLastReply === "function" && replyText) {
          deps.recordLastReply(replyText, "et-v2");
        }
        if (isFormulaTask) {
          formulaOut = extractFormulaFromText(replyText);
        }
      } catch (error) {
        replyText = `[本地网关] 模型调用失败：${error.message}`;
        modelName = "local-fallback";
        if (isFormulaTask) {
          formulaOut = {
            formula: "=SUM(A1:A10)",
            explanation: { summary: replyText, function_explain: "", args_explain: "" }
          };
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
            // stage49: verified via COM/real run — Interior.Color / Font.Color are BGR longs; red fill = 255 (0x0000FF), white font = 16777215.
            return candidate || 'var rng = Application.ActiveSheet.Range("A1:A10");\nvar fc = rng.FormatConditions.Add(1, 5, "50");\nfc.Interior.Color = 255;\nfc.Font.Color = 16777215;';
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
    const isCond = /条件格式|标红|标黄|标绿|标蓝|高亮|背景色|填充色|字体颜色/i.test(q);
    const isFormula = /公式|求和|求.*和|平均|最大|最小|统计|汇总|sum|average|vlookup|xlookup|if|count/i.test(q);
    const fnCode = isCond ? "FORMATCONDITION" : (isFormula ? "RANGE_FORMULAS" : "CHAT");
    return finishJson(makeEnvelope({
      function_code: fnCode,
      rewrite_query: q,
      query_type: isFormula ? "formula" : "qa",
      session_id: sessionId
    }));
  }

  if (pathname.startsWith("/office/v5/ai/ingress/privilege/")) {
    return finishJson(makeEnvelope({
      reason_code: 0,
      can_continue: true,
      has_privilege: true,
      is_agree: true,
      success: true
    }));
  }

  if (
    pathname === "/office/v5/ai/sheetpilot/configs/list" ||
    pathname === "/office/v5/ai/sheetpilot/configs/update" ||
    pathname === "/office/v5/ai/et/etagent/api/v1/user/configs" ||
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

  /* ---------- 8. 其它未显式覆盖的表格 AI 子路径优雅降级 ---------- */
  return finishJson(makeEnvelope({
    session_id: sessionId,
    degraded: true,
    message: `本地网关已接管表格 AI（路径 ${pathname} 为云端扩展接口，已返回兼容空响应）`
  }));
}
