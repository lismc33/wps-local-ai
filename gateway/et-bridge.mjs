// et-bridge.mjs — WPS 表格（Excel / ET）AI 路由处理模块（stage38 / Step 5A）
// 协议来源：WPS 12.1.0.30323 office6\addons\ketaitoolbox\toolbox-common.js、ketcopilot.dll、ketaiformula.dll 静态实测。
// 覆盖端点：
//   - /office/v5/ai/sheetpilot/data_agent/{update_table, formula_companion, formula_correction, formula_explain, sample}
//   - /office/v5/ai/sheetpilot/{chat, formula_repair, chart_insight, rec_pivot_table, line_wrapping, configs/list, configs/update}
//   - /office/v5/ai/et/etagent/api/v1/* & /office/v5/ai/et/etabtesting/api/v1/*
//   - /office/v5/ai/ingress/privilege/{auth, privilege_query, use_ai_privilege}

const TABLE_CACHE = new Map();
const MAX_TABLE_CACHE = 50;
const TABLE_CACHE_TTL_MS = 30 * 60 * 1000;

export function isEtAiPath(pathname) {
  return (
    pathname.startsWith("/office/v5/ai/sheetpilot") ||
    pathname.startsWith("/office/v5/ai/et/etagent/") ||
    pathname.startsWith("/office/v5/ai/et/etabtesting/") ||
    pathname.startsWith("/office/v5/ai/ingress/privilege/")
  );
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

  const finishJson = (payload, status = 200) => {
    const text = JSON.stringify(payload, null, 2);
    const enc = encCtx ? deps.encryptResponse(text, encCtx) : null;
    if (!enc) return deps.sendJson(res, status, payload);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*"
    });
    return res.end(enc);
  };

  const sessionId = String(body?.session_info?.session_id || body?.session_id || `et-${Date.now()}`);

  /* ---------- 1. 权限与配置/指令探测桩（保持表格 AI 面板畅通） ---------- */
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
