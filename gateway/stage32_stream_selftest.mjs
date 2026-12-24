// stage32_stream_selftest.mjs - isolated self-test for callModel(onDelta) SSE + streamHtmlChunk boundaries.
// Usage: node stage32_stream_selftest.mjs  (reads ../gateway/config.json, never writes WPS or hook logs)
import { readFile } from "node:fs/promises";
import { callModel } from "../gateway/model-client.mjs";

const config = JSON.parse(await readFile(new URL("../gateway/config.json", import.meta.url), "utf8"));
const model = { ...(config.modelProfiles?.api || config.model) };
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
console.log(JSON.stringify({
  ok: true, ms: dt, firstDeltaMs: firstDeltaAt - t0, deltaCount: deltas.length,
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
  console.log(JSON.stringify({ step: size, chunks: count, equalsReference: pushed === reference, balancedTags: balanced, residual: pending.length }));
}
