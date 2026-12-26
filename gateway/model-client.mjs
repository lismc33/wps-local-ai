function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function echoResponse(prompt) {
  return {
    reply: `我已收到请求：${prompt}\n\n当前是 echo 测试模型。把 gateway/config.json 的 model.provider 改成 openai-compatible，并填写 baseUrl、apiKey、name，就可以接你的本地或云端模型。`,
    ops: [],
    save: false
  };
}

/** 把 OpenAI 兼容的 SSE 流解析成增量文本；每段 delta 通过 onDelta(text) 回调。 */
async function streamChatCompletion(url, headers, body, onDelta, signal) {
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ...body, stream: true }), signal });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`模型接口 ${response.status}：${detail.slice(0, 500)}`);
  }
  const contentType = String(response.headers.get("content-type") || "");
  if (!/text\/event-stream/i.test(contentType)) {
    /* 上游不支持 stream:true 时通常直接返回普通 JSON —— 退化为一次性返回 */
    const data = await response.json();
    return data?.choices?.[0]?.message?.content || "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let text = "";
  let finishReason = "";
  const handleEvent = (block) => {
    let data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (!data || data === "[DONE]") return data === "[DONE]";
    let obj = null;
    try { obj = JSON.parse(data); } catch { return false; }
    const choice = obj?.choices?.[0];
    const delta = choice?.delta?.content ?? choice?.text ?? "";
    if (typeof delta === "string" && delta.length) {
      text += delta;
      try { onDelta(delta); } catch { /* consumer errors must not break the stream */ }
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    /* 部分 OpenAI 兼容网关会在最后一个 choice 里带完整 content（非 delta 模式） */
    if (!delta && typeof choice?.message?.content === "string" && choice.message.content.length) {
      if (!text) text = choice.message.content;
      try { onDelta(choice.message.content); } catch { /* ignore */ }
    }
    return false;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      handleEvent(block);
    }
    /* 兼容 CRLF 事件分隔 */
    let cidx;
    while ((cidx = buffer.indexOf("\r\n\r\n")) >= 0) {
      const block = buffer.slice(0, cidx);
      buffer = buffer.slice(cidx + 4);
      handleEvent(block);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleEvent(buffer);
  if (!text) throw new Error(`模型流式响应为空（finish_reason=${finishReason || "n/a"}）`);
  return text;
}

function createTimeoutSignal(outerSignal, timeoutMs) {
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) {
    return { signal: outerSignal, cleanup() {}, timedOut: () => false };
  }
  const ac = new AbortController();
  let didTimeout = false;
  const onOuterAbort = () => {
    try { ac.abort(outerSignal?.reason); } catch { /* ignore */ }
  };
  if (outerSignal) {
    if (outerSignal.aborted) {
      onOuterAbort();
    } else {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    didTimeout = true;
    try { ac.abort(new Error(`timeout_${ms}ms`)); } catch { /* ignore */ }
  }, ms);
  return {
    signal: ac.signal,
    timedOut: () => didTimeout,
    cleanup() {
      clearTimeout(timer);
      if (outerSignal) {
        try { outerSignal.removeEventListener("abort", onOuterAbort); } catch { /* ignore */ }
      }
    }
  };
}

/**
 * callModel(config, messages, options?)
 *   options.onDelta   —— 提供时优先走 OpenAI 兼容 stream:true（SSE），边收边回调；
 *                        上游不支持流式时自动退化为一次性返回（onDelta 收到整段）。
 *   options.signal    —— AbortSignal，停止生成时中断上游请求。
 *   options.timeoutMs —— 上游请求超时毫秒数（默认 75000ms，避免 Node 默认 300s 长尾卡死）。
 *   options.rawText   —— 为 true 时以纯文本/Markdown 模式调用（不传 response_format: json_object，
 *                        也不对模型回复做 extractJson 截断，适用于全文总结等自由文本任务）。
 * 返回值与非流式一致：{ reply, ops, save }。
 */
export async function callModel(config, messages, options = {}) {
  const model = config.model || {};
  if ((model.provider || "echo") === "echo") {
    const prompt = [...messages].reverse().find((m) => m.role === "user")?.content || "";
    return echoResponse(prompt);
  }

  const baseUrl = String(model.baseUrl || "").replace(/\/+$/, "");
  const url = `${baseUrl}/chat/completions`;
  const headers = {
    "content-type": "application/json",
    ...(model.apiKey ? { authorization: `Bearer ${model.apiKey}` } : {})
  };
  const body = {
    model: model.name,
    temperature: model.temperature ?? 0.2,
    messages
  };

  const defaultTimeout = Number(process.env.DSH_MODEL_TIMEOUT_MS || model.timeoutMs || 75000);
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : defaultTimeout;
  const ts = createTimeoutSignal(options.signal, timeoutMs);

  let text = "";
  const onDelta = typeof options.onDelta === "function" ? options.onDelta : null;
  const rawText = options.rawText === true;
  try {
    if (onDelta) {
      text = await streamChatCompletion(url, headers, body, onDelta, ts.signal);
    } else {
      const payload = rawText ? body : { ...body, response_format: { type: "json_object" } };
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: ts.signal
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`模型接口 ${response.status}：${detail.slice(0, 500)}`);
      }
      const data = await response.json();
      text = data?.choices?.[0]?.message?.content || "";
    }
  } catch (err) {
    if (ts.timedOut()) {
      const e = new Error(`模型接口超时（${timeoutMs}ms）`);
      e.code = "MODEL_TIMEOUT";
      throw e;
    }
    throw err;
  } finally {
    ts.cleanup();
  }

  if (rawText) return { reply: text, ops: [], save: false };
  const parsed = extractJson(text);
  if (parsed) return parsed;
  return { reply: text, ops: [], save: false };
}
