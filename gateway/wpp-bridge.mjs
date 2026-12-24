// wpp-bridge.mjs — WPS 演示（PPT / WPP）AI 路由处理模块（stage39 / Step 5B）
// 协议来源：WPS 12.1.0.30323 office6\addons\kwppcopilot\generateppt\entry\*、kwppaiquoteppt\entry\index.js、
//           kwppcopilot.dll、kaiwpp.dll 静态实测。
// 覆盖端点：
//   - /office/v5/ai/generator/slides/outline/contents（大纲/单页正文/扩写，SSE，stream_status="finish"）
//   - /office/v5/ai/generator/slides/outline/lingxi/generate（灵犀大纲生成，SSE，event="ppt_outline_*"/"finish"）
//   - /office/v5/ai/generator/slides/outline/async_tasks/{create, {id}/query, {id}/cancel}（异步大纲任务，task_status=3）
//   - /office/v5/ai/generator/slides/agent/style/generate（大纲风格/场景推荐，SSE）
//   - /office/v5/ai/generator/slides/gen_html（单页 HTML 幻灯片生成，SSE，action="gen_html_*"/"finish"）
//   - /office/v5/ai/generator/slides/{gen_slide, gen_tpl_from_ppt}（强依赖云端 PPTX 模板库，兼容降级）
//   - /office/v5/ai/slides/text/proof & /office/v5/ai/slides/font_color_recommand（文本校对与字体配色建议）
//   - /office/v5/ai/slides/content/{analysis, search, aisearch, recall}（引用 PPT 意图分析与云端检索降级）
//   - /office/v5/ai/slides/{theme_tpl/*, layout/options, objects/upload, align_group} & /office/v5/ai/wpp/proof/*（兼容桩）

const OUTLINE_TASKS = new Map();
const MAX_OUTLINE_TASKS = 50;
const OUTLINE_TASK_TTL_MS = 30 * 60 * 1000;

export function isWppAiPath(pathname) {
  return (
    pathname.startsWith("/office/v5/ai/generator/slides/") ||
    pathname.startsWith("/office/v5/ai/slides/") ||
    pathname.startsWith("/office/v5/ai/wpp/proof/")
  );
}

function pruneOutlineTasks() {
  const now = Date.now();
  for (const [k, v] of OUTLINE_TASKS.entries()) {
    if (now - v.updatedAt > OUTLINE_TASK_TTL_MS) OUTLINE_TASKS.delete(k);
  }
  while (OUTLINE_TASKS.size > MAX_OUTLINE_TASKS) {
    const oldest = OUTLINE_TASKS.keys().next().value;
    if (oldest !== undefined) OUTLINE_TASKS.delete(oldest);
    else break;
  }
}

function makeEnvelope(data, code = 0, result = "success", msg = "") {
  return { code, result, msg, data };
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

function extractUserPrompt(body, fallback = "生成一份清晰简洁的演示文稿大纲") {
  const candidates = [
    body?.session_info?.message?.content,
    body?.instruction,
    body?.question,
    body?.query,
    body?.topic,
    body?.theme,
    body?.prompt,
    body?.input,
    body?.text,
    body?.page_text_params?.content,
    body?.page_text_params?.text
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  const refs = Array.isArray(body?.session_info?.refs) ? body.session_info.refs : [];
  const refTexts = refs
    .map((r) => (typeof r === "string" ? r : String(r?.content || r?.text || "")))
    .filter(Boolean);
  if (refTexts.length) return refTexts.join("\n").slice(0, 4000);
  return fallback;
}

async function askLocalModel(deps, messages) {
  const model = deps.getModel();
  const plan = await deps.callModel({ ...deps.config, model }, messages);
  const reply = typeof plan?.reply === "string"
    ? plan.reply.trim()
    : (plan && typeof plan === "object" ? JSON.stringify(plan) : String(plan || "").trim());
  return { reply, parsed: plan, modelName: String(model?.name || "local-model") };
}

/** 将 Markdown 大纲文本解析为 WPS 异步大纲任务所需的 outline_list（position / content / outline_type） */
function markdownToOutlineList(markdown, fallbackTopic = "演示文稿主题") {
  const lines = String(markdown || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let topic = fallbackTopic;
  const list = [];
  let secIdx = 0;
  let pageIdx = 0;
  let gistIdx = 0;

  for (const line of lines) {
    if (/^#\s+/.test(line)) {
      const t = line.replace(/^#\s+/, "").trim();
      if (t) topic = t;
    } else if (/^##\s+/.test(line)) {
      secIdx++;
      pageIdx = 0;
      gistIdx = 0;
      list.push({
        position: String(secIdx),
        content: line.replace(/^##\s+/, "").trim(),
        outline_type: "chapter"
      });
    } else if (/^###\s+/.test(line)) {
      if (secIdx === 0) secIdx = 1;
      pageIdx++;
      gistIdx = 0;
      list.push({
        position: `${secIdx}-${pageIdx}`,
        content: line.replace(/^###\s+/, "").trim(),
        outline_type: "page"
      });
    } else if (/^[-*•]\s+/.test(line)) {
      if (secIdx === 0) secIdx = 1;
      if (pageIdx === 0) pageIdx = 1;
      gistIdx++;
      list.push({
        position: `${secIdx}-${pageIdx}-${gistIdx}`,
        content: line.replace(/^[-*•]\s+/, "").trim(),
        outline_type: "content"
      });
    }
  }

  if (!list.length) {
    list.push(
      { position: "1", content: "背景与目标", outline_type: "chapter" },
      { position: "1-1", content: "核心议题概述", outline_type: "page" },
      { position: "1-1-1", content: String(markdown || fallbackTopic).slice(0, 120), outline_type: "content" }
    );
  }
  return { topic, outline_list: list };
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

export async function handleWppAi(req, res, pathname, deps) {
  const rawText = req.method === "GET" || req.method === "HEAD" ? "" : await deps.readText(req);
  let body = {};
  let encCtx = null;

  if (rawText && req.headers["x-encryption-algorithm"]) {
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
    if (encCtx && payload && typeof payload === "object" && Object.prototype.hasOwnProperty.call(payload, "data")) {
      const innerText = JSON.stringify(payload.data);
      const enc = deps.encryptResponse(innerText, encCtx);
      if (enc) return deps.sendJson(res, status, { ...payload, data: enc });
    }
    return deps.sendJson(res, status, payload);
  };

  const sessionId = String(body?.session_info?.session_id || body?.session_id || `wpp-${Date.now()}`);
  const msgId = `wpp-msg-${Date.now()}`;

  /* ---------- 1. PPT 大纲 / 单页正文 / 扩写改写（outline/contents，SSE，stream_status="finish"） ---------- */
  if (pathname === "/office/v5/ai/generator/slides/outline/contents") {
    const prompt = extractUserPrompt(body, "生成一份结构清晰的 PPT 大纲");
    const pageParams = body?.page_text_params ? `\n页面上下文：${JSON.stringify(body.page_text_params).slice(0, 2000)}` : "";
    const messages = [
      {
        role: "system",
        content: [
          "你是 WPS 演示（PPT）AI 内容助手。请根据用户需求生成结构清晰的 PPT 大纲或单页正文内容。",
          "如果用户请求大纲，请使用 Markdown 标题层级（# 总标题、## 章节、### 单页标题、- 要点）输出；",
          "如果用户请求润色/扩写/单页文案/演讲稿，请直接输出精炼、适合幻灯片展示的中文内容。"
        ].join("\n")
      },
      { role: "user", content: `${prompt}${pageParams}` }
    ];
    let reply = "";
    try {
      const out = await askLocalModel(deps, messages);
      reply = out.reply || `# ${prompt.slice(0, 30)}\n## 核心内容\n### 概述\n- 要点一\n- 要点二`;
    } catch (error) {
      reply = `[本地网关] PPT 模型调用失败：${error.message}（请检查 gateway/config.json 或右上角设置浮层）`;
    }

    const wantStream = body?.stream !== false;
    const payload = makeEnvelope({
      stream_status: "finish",
      session_data: { session_id: sessionId },
      message_data: {
        id: msgId,
        role: "assistant",
        content: { delta: reply, full: reply, content_type: "text" },
        msg_finished: true
      }
    });
    if (wantStream) {
      writeSseHeaders(res);
      writeSseData(res, makeEnvelope({
        stream_status: "outline_processing",
        session_data: { session_id: sessionId },
        message_data: {
          id: msgId,
          role: "assistant",
          content: { delta: reply, full: reply, content_type: "text" },
          msg_finished: false
        }
      }));
      writeSseData(res, payload);
      return res.end();
    }
    return finishJson(payload);
  }

  /* ---------- 2. 灵犀流式大纲生成（outline/lingxi/generate，SSE，event="ppt_outline_*"/"finish"） ---------- */
  if (pathname === "/office/v5/ai/generator/slides/outline/lingxi/generate") {
    const instruction = extractUserPrompt(body, "生成一份工作总结 PPT 大纲");
    const messages = [
      {
        role: "system",
        content: [
          "你是 WPS 演示 PPT 大纲规划专家。请严格使用如下 Markdown 格式输出 PPT 大纲（不要输出代码块围栏）：",
          "# 演示文稿总标题",
          "## 第一章 章节标题",
          "### 单页标题",
          "- 核心要点 1",
          "- 核心要点 2",
          "要求：3~5 个章节，每章 2~3 页，要点精炼。"
        ].join("\n")
      },
      { role: "user", content: instruction }
    ];
    let outlineMd = "";
    try {
      const out = await askLocalModel(deps, messages);
      outlineMd = out.reply || `# ${instruction.slice(0, 28)}\n## 第一章 概述\n### 背景与目标\n- 核心背景\n- 关键目标`;
    } catch (error) {
      outlineMd = `# ${instruction.slice(0, 28)}\n## 模型调用失败降级大纲\n### 连接检查\n- 错误信息：${error.message}\n- 请在右上角「本地模型」设置中检查 API 配置`;
    }
    writeSseHeaders(res);
    writeSseData(res, { event: "ppt_outline_start", data: { delta: "", index: 0 } });
    writeSseData(res, { event: "ppt_outline_processing", data: { delta: outlineMd, index: 1 } });
    writeSseData(res, { event: "ppt_outline_end", data: { delta: "", index: 1 } });
    writeSseData(res, { event: "finish", data: { session_id: sessionId } });
    return res.end();
  }

  /* ---------- 3. 异步大纲任务（outline/async_tasks/create | {id}/query | {id}/cancel） ---------- */
  if (pathname === "/office/v5/ai/generator/slides/outline/async_tasks/create") {
    pruneOutlineTasks();
    const taskId = `wpp-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const prompt = extractUserPrompt(body, "演示文稿大纲");
    const messages = [
      {
        role: "system",
        content: [
          "你是 WPS 演示 PPT 大纲助手。请输出结构清晰的 Markdown 大纲（不要代码块围栏）：",
          "# 总标题",
          "## 章节标题",
          "### 单页标题",
          "- 要点内容"
        ].join("\n")
      },
      { role: "user", content: prompt }
    ];
    let outlineMd = "";
    try {
      const out = await askLocalModel(deps, messages);
      outlineMd = out.reply;
    } catch (error) {
      outlineMd = `# ${prompt.slice(0, 28)}\n## 模型调用失败\n### 请检查本地网关配置\n- ${error.message}`;
    }
    const parsed = markdownToOutlineList(outlineMd, prompt.slice(0, 30));
    OUTLINE_TASKS.set(taskId, {
      taskId,
      status: 3, // I.e1.Succeeded = 3
      topic: parsed.topic,
      outline_list: parsed.outline_list,
      updatedAt: Date.now()
    });
    return finishJson(makeEnvelope({
      task_id: taskId,
      task_status: 3,
      queue_index: 0
    }));
  }

  const asyncTaskMatch = pathname.match(/^\/office\/v5\/ai\/generator\/slides\/outline\/async_tasks\/([^/]+)\/(query|cancel)$/);
  if (asyncTaskMatch) {
    const taskId = decodeURIComponent(asyncTaskMatch[1]);
    const action = asyncTaskMatch[2];
    const rec = OUTLINE_TASKS.get(taskId);
    if (action === "cancel") {
      if (rec) {
        rec.status = 5; // I.e1.Stopped = 5
        rec.updatedAt = Date.now();
      }
      return finishJson(makeEnvelope({ task_id: taskId, task_status: 5, cancelled: true }));
    }
    if (!rec) {
      return finishJson(makeEnvelope({
        task_id: taskId,
        task_status: 3,
        queue_index: 0,
        outline_data: {
          topic: "演示文稿大纲",
          data_version: "L1L2",
          outline_list: [
            { position: "1", content: "概述", outline_type: "chapter" },
            { position: "1-1", content: "核心内容", outline_type: "page" }
          ]
        }
      }));
    }
    return finishJson(makeEnvelope({
      task_id: taskId,
      task_status: rec.status,
      queue_index: 0,
      outline_data: {
        topic: rec.topic,
        data_version: "L1L2",
        outline_list: rec.outline_list
      }
    }));
  }

  /* ---------- 4. 大纲风格/场景推荐（agent/style/generate，SSE） ---------- */
  if (pathname === "/office/v5/ai/generator/slides/agent/style/generate") {
    const prompt = extractUserPrompt(body, "商务汇报");
    const messages = [
      {
        role: "system",
        content: '你是 PPT 视觉风格顾问。请只返回 JSON：{"style":"简约商务","scene":"工作汇报","tone":"专业清晰","color_scheme":["#1A56DB","#F3F4F6","#111827"],"summary":"风格说明"}'
      },
      { role: "user", content: `请为以下演示主题推荐视觉风格：${prompt}` }
    ];
    let styleData = {
      style: "简约商务",
      scene: "工作汇报",
      tone: "专业清晰",
      color_scheme: ["#1A56DB", "#F3F4F6", "#111827"],
      summary: "默认简约商务配色方案"
    };
    try {
      const out = await askLocalModel(deps, messages);
      const parsed = parseJsonLoose(out.reply);
      if (parsed && typeof parsed === "object") {
        styleData = { ...styleData, ...parsed };
      } else if (out.reply) {
        styleData.summary = out.reply.slice(0, 300);
      }
    } catch (error) {
      styleData.summary = `[本地网关] 风格推荐调用失败，已使用默认风格：${error.message}`;
    }
    writeSseHeaders(res);
    writeSseData(res, makeEnvelope(styleData));
    return res.end();
  }

  /* ---------- 5. 单页 HTML 幻灯片生成（generator/slides/gen_html，SSE，action="finish"） ---------- */
  if (pathname === "/office/v5/ai/generator/slides/gen_html") {
    const input = extractUserPrompt(body, "生成一页简洁的幻灯片");
    const width = Number(body?.width || 1280);
    const height = Number(body?.height || 720);
    const messages = [
      {
        role: "system",
        content: `你是 PPT HTML 幻灯片设计师。请输出一个完整的 ${width}x${height} 内联样式 HTML 片段（包含标题与 3~4 条结构化要点），不要使用外部网络资源。`
      },
      { role: "user", content: input }
    ];
    let html = "";
    try {
      const out = await askLocalModel(deps, messages);
      html = out.reply || `<section style="width:${width}px;height:${height}px;padding:48px;font-family:sans-serif"><h1>${input.slice(0, 40)}</h1></section>`;
    } catch (error) {
      html = `<section style="width:${width}px;height:${height}px;padding:48px;font-family:sans-serif"><h1>本地网关降级视图</h1><p>模型调用失败：${error.message}</p></section>`;
    }
    writeSseHeaders(res);
    writeSseData(res, { action: "gen_html_start", code: 0, data: { html_id: body?.html_id || "" } });
    writeSseData(res, { action: "gen_html_processing", code: 0, data: { html, delta: html } });
    writeSseData(res, { action: "gen_html_end", code: 0, data: { html } });
    writeSseData(res, { action: "finish", code: 0, data: { html, width, height } });
    return res.end();
  }

  /* ---------- 6. 幻灯片文本校对（slides/text/proof，JSON，支持加密） ---------- */
  if (pathname === "/office/v5/ai/slides/text/proof") {
    const texts = Array.isArray(body?.texts) ? body.texts : [];
    const rawContent = JSON.stringify(body).slice(0, 3500);
    const messages = [
      {
        role: "system",
        content: [
          "你是 WPS 演示文稿校对助手。请检查输入幻灯片文本中的错别字、语法或表达问题。",
          '只返回 JSON：{"items":[{"errorText":"原错词","suggestText":"建议修改","reason":"原因","errorType":"typo"}],"summary":"总体校对结论"}',
          "若无错误，items 返回空数组。"
        ].join("\n")
      },
      { role: "user", content: rawContent }
    ];
    const buildTextProofResults = (items) => texts.map((entry) => {
      const tid = String(entry?.text_id || "0_0");
      const src = String(entry?.text || "");
      const proofResult = [];
      for (const it of items) {
        const errWord = String(it?.errorText || "").trim();
        const sug = String(it?.suggestText || "").trim();
        if (!errWord) continue;
        const pos = src.indexOf(errWord);
        if (pos < 0) continue;
        proofResult.push({
          error_word: errWord,
          candidate_list: sug ? [sug] : [],
          start: pos,
          end: pos + errWord.length,
          group_name: String(it?.errorType || "错别字")
        });
      }
      return { text_id: tid, proof_results: { proof_result: proofResult } };
    });
    try {
      const out = await askLocalModel(deps, messages);
      const parsed = parseJsonLoose(out.reply);
      const items = Array.isArray(parsed?.items) ? parsed.items : [];
      return finishJson(makeEnvelope({
        has_privilege: true,
        text_proof_result: buildTextProofResults(items),
        items,
        suggestions: items,
        summary: String(parsed?.summary || out.reply || "校对完成").slice(0, 500)
      }));
    } catch (error) {
      return finishJson(makeEnvelope({
        has_privilege: true,
        text_proof_result: buildTextProofResults([]),
        items: [],
        suggestions: [],
        summary: `[本地网关] 文本校对调用失败：${error.message}`
      }));
    }
  }

  /* ---------- 7. 字体与配色建议（slides/font_color_recommand，JSON，支持加密） ---------- */
  if (pathname === "/office/v5/ai/slides/font_color_recommand") {
    const rawContent = JSON.stringify(body).slice(0, 2500);
    const messages = [
      {
        role: "system",
        content: '你是 PPT 排版与配色助手。请只返回 JSON：{"font":"微软雅黑","title_color":"#111827","body_color":"#374151","accent_color":"#1A56DB","summary":"配色建议"}'
      },
      { role: "user", content: `请给出字体和配色建议：${rawContent}` }
    ];
    try {
      const out = await askLocalModel(deps, messages);
      const parsed = parseJsonLoose(out.reply);
      return finishJson(makeEnvelope(parsed && typeof parsed === "object"
        ? parsed
        : { font: "微软雅黑", title_color: "#111827", body_color: "#374151", accent_color: "#1A56DB", summary: out.reply || "建议使用微软雅黑与深蓝主色" }
      ));
    } catch (error) {
      return finishJson(makeEnvelope({
        font: "微软雅黑",
        title_color: "#111827",
        body_color: "#374151",
        accent_color: "#1A56DB",
        summary: `[本地网关] 配色建议调用失败，已返回默认方案：${error.message}`
      }));
    }
  }

  /* ---------- 8. 引用 PPT 意图分析（slides/content/analysis）与云端检索降级 ---------- */
  if (pathname === "/office/v5/ai/slides/content/analysis") {
    const query = String(body?.query || "").trim();
    const messages = [
      {
        role: "system",
        content: '你是 PPT 检索意图分析助手。请只返回 JSON：{"intent":"search","keywords":["关键词1","关键词2"],"summary":"意图说明"}'
      },
      { role: "user", content: query || "演示文稿内容检索" }
    ];
    try {
      const out = await askLocalModel(deps, messages);
      const parsed = parseJsonLoose(out.reply);
      return finishJson(makeEnvelope(parsed && typeof parsed === "object"
        ? parsed
        : { intent: "search", keywords: query ? [query] : [], summary: out.reply || "已完成意图分析" }
      ));
    } catch (error) {
      return finishJson(makeEnvelope({
        intent: "search",
        keywords: query ? [query] : [],
        summary: `[本地网关] 意图分析调用失败：${error.message}`
      }));
    }
  }

  if (
    pathname === "/office/v5/ai/slides/content/search" ||
    pathname === "/office/v5/ai/slides/content/aisearch" ||
    pathname === "/office/v5/ai/slides/content/recall"
  ) {
    return finishJson(makeEnvelope({
      items: [],
      list: [],
      total: 0,
      has_more: false,
      degraded: true,
      message: "当前处于本地模型模式，WPS 云文档素材检索已返回空列表降级"
    }));
  }

  /* ---------- 9. 强依赖云端模板库 / PPTX 渲染 / 排版资源接口（兼容降级，防崩溃白屏） ---------- */
  if (pathname === "/office/v5/ai/slides/theme_tpl/list") {
    return finishJson(makeEnvelope({ list: [], items: [], total: 0, degraded: true }));
  }
  if (pathname === "/office/v5/ai/slides/theme_tpl/config") {
    return finishJson(makeEnvelope({ categories: [], configs: [], degraded: true }));
  }
  if (pathname === "/office/v5/ai/slides/layout/options") {
    return finishJson(makeEnvelope({ layouts: [], degraded: true }));
  }
  if (pathname === "/office/v5/ai/generator/slides/gen_slide") {
    writeSseHeaders(res);
    writeSseData(res, makeEnvelope({
      stream_status: "finish",
      degraded: true,
      message: "单页云端 PPTX 模板渲染依赖 WPS 官方云模板引擎，本地模型模式已自动降级（请使用大纲/正文/演讲稿生成或 MCP wps_ppt_ops）"
    }));
    return res.end();
  }
  if (pathname === "/office/v5/ai/generator/slides/gen_tpl_from_ppt") {
    return finishJson(makeEnvelope({
      degraded: true,
      message: "PPT 模板提取依赖 WPS 官方云模板服务，本地模型模式已返回兼容空响应"
    }));
  }

  /* ---------- 10. 其它 WPP AI 扩展/校对/对齐/上传子路径兼容降级 ---------- */
  return finishJson(makeEnvelope({
    session_id: sessionId,
    degraded: true,
    message: `本地网关已接管演示 AI（路径 ${pathname} 为云端扩展接口，已返回兼容空响应）`
  }));
}
