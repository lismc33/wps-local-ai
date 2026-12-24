// stage32_stream_selftest.mjs - isolated self-test for callModel(onDelta) SSE + streamHtmlChunk boundaries.
// Usage: node stage32_stream_selftest.mjs  (uses an in-process mock OpenAI SSE server by default;
// set DSH_STAGE32_LIVE=1 to test against ../gateway/config.json instead; never writes WPS or hook logs)
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { callModel } from "../gateway/model-client.mjs";

let mockServer = null;
let model;
if (process.env.DSH_STAGE32_LIVE === "1") {
  const config = JSON.parse(await readFile(new URL("../gateway/config.json", import.meta.url), "utf8"));
  model = { ...(config.modelProfiles?.api || config.model) };
} else {
  const sseChunks = [
    "## 清晨\n\n",
    "雨把城市洗成**透明**的贝壳，",
    "街道倒映着微亮的天色。\n\n",
    "- 第一行：微风拂过窗台\n",
    "- 第二行：纸页安静展开\n\n",
    "这是一段用于验证 SSE 增量流式回调的测试正文。"
  ];
  mockServer = createServer((req, res) => {
    if (req.url && req.url.includes("/chat/completions")) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
      let idx = 0;
      const timer = setInterval(() => {
        if (idx >= sseChunks.length) {
          clearInterval(timer);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        const payload = {
          id: "chatcmpl-stage32-mock",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { content: sseChunks[idx++] }, finish_reason: null }]
        };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }, 10);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const port = mockServer.address().port;
  model = {
    provider: "openai-compatible",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "stage32-mock-key",
    name: "stage32-mock-sse",
    temperature: 0.2
  };
}

try {
const deltas = [];
let streamed = "";
const t0 = Date.now();
let firstDeltaAt = 0;
const plan = await callModel({ model }, [
  { role: "system", content: "你是写作助手，直接输出正文，不要代码块，不要解释。" },
  { role: "user", content: "写一段 150 字左右的短文，包含一个小标题、一个**加粗**词和一个两行的无序列表。" }
], {
  onDelta: (d) => { if (!firstDeltaAt) firstDeltaAt = Date.now(); deltas.push(d); streamed += d; }
});
const dt = Date.now() - t0;
assert.ok(deltas.length > 1, `expected multiple SSE deltas, got ${deltas.length}`);
assert.equal(streamed, plan.reply, "streamed text must equal plan.reply");
console.log(JSON.stringify({
  ok: true, mode: mockServer ? "isolated-mock-sse" : "live", ms: dt, firstDeltaMs: firstDeltaAt - t0, deltaCount: deltas.length,
  streamedLen: streamed.length, replyLen: String(plan.reply || "").length,
  same: streamed === plan.reply,
  first3: deltas.slice(0, 3), last3: deltas.slice(-3)
}, null, 2));

/* --- HTML boundary check: simulate chunk arrival at arbitrary offsets --- */
function textToHtml(text) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = []; let inList = false;
  const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) { closeList(); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { closeList(); const lv = Math.min(h[1].length, 3); out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); continue; }
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (li) { if (!inList) { out.push("<ul>"); inList = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
    closeList(); out.push(`<p>${inline(line)}</p>`);
  }
  closeList(); return out.join("");
}
function streamHtmlChunk(text) {
  const norm = String(text ?? "").replace(/\r\n?/g, "\n");
  const cut = norm.lastIndexOf("\n");
  if (cut < 0) return { html: "", consumed: 0 };
  const complete = norm.slice(0, cut + 1);
  return { html: textToHtml(complete), consumed: complete.length };
}
const sample = "## 清晨\n\n雨把城市洗成**透明**的贝壳。\n\n- 第一行\n- 第二行\n\n结尾一段没有换行";
let pending = "", pushed = "", count = 0;
for (const size of [1, 7, 23, 400]) {
  pending = ""; pushed = ""; count = 0;
  for (let i = 0; i < sample.length; i += size) {
    pending += sample.slice(i, i + size);
    const p = streamHtmlChunk(pending);
    if (p.html) { pending = pending.slice(p.consumed); pushed += p.html; count++; }
  }
  if (pending.trim()) { pushed += textToHtml(pending); pending = ""; count++; }
  const reference = textToHtml(sample);
  const balanced = (pushed.match(/<p>/g) || []).length === (pushed.match(/<\/p>/g) || []).length
    && (pushed.match(/<ul>/g) || []).length === (pushed.match(/<\/ul>/g) || []).length
    && (pushed.match(/<li>/g) || []).length === (pushed.match(/<\/li>/g) || []).length;
  assert.equal(balanced, true, `step=${size} must have balanced tags`);
  assert.equal(pending.length, 0, `step=${size} must leave zero residual`);
  if (size >= sample.length) assert.equal(pushed, reference, `step=${size} must equal reference HTML`);
  console.log(JSON.stringify({ step: size, chunks: count, equalsReference: pushed === reference, balancedTags: balanced, residual: pending.length }));
}
} finally {
  if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
}
