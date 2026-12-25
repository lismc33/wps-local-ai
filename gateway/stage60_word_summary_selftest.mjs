// stage60_word_summary_selftest.mjs — Word「AI 全文总结」DOCX 提取 + refs.file.file_id 识别 + 长文 Map-Reduce 自测
// 全隔离环境变量（独立临时端口/临时缓存/本地 mock LLM），不触碰宿主网关与生产日志。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 构造最小合法 ZIP（method 8 deflate）用于生成纯内存 .docx 夹具 */
function buildMiniZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    const compBuf = deflateRawSync(rawBuf);

    // Local file header
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(0, 14); // crc32 (not checked by inflateRaw)
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compBuf);

    // Central directory header
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(0, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeDocx(paragraphs) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const bodyXml = paragraphs.map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`).join("");
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`;
  return buildMiniZip([
    { name: "[Content_Types].xml", data: "<Types/>" },
    { name: "word/document.xml", data: docXml }
  ]);
}

function startMockLlm(recordedCalls) {
  return new Promise((resolvePromise) => {
    const srv = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const sys = String(msgs.find((m) => m.role === "system")?.content || "");
      const usr = String(msgs.find((m) => m.role === "user")?.content || "");
      recordedCalls.push({ sys, usr, usrLen: usr.length, responseFormat: body.response_format || null });

      let reply = "";
      if (sys.includes("分段提炼")) {
        const tag = usr.match(/第\s*\d+\/\d+\s*段/)?.[0] || "分段";
        const firstLine = usr.split("\n").find((l) => l.includes("章节")) || usr.slice(0, 60);
        reply = `- ${tag}摘要：覆盖 ${firstLine}`;
      } else {
        reply = [
          "1. **一句话总览**：本文完整覆盖测试文档各章节要点。",
          "2. **核心观点与主线**：打通远程 HTTPS 访问与证书受信任链路。",
          "3. **背景与对象**：测试系统与移动端访问场景。",
          `4. **关键内容与证据**：输入字符数=${usr.length}；包含首章=${usr.includes("第一章")}；包含末章=${usr.includes("末章结论")}；示例配置 \`{"version":1,"listenPort":3444}\`。`,
          "5. **结构推进**：按章节顺序递进。",
          "6. **结论、影响与后续**：方案已验收上线。"
        ].join("\n");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "mock-chatcmpl",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }]
      }));
    });
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      resolvePromise({ srv, url: `http://127.0.0.1:${port}/v1` });
    });
  });
}

async function waitHealth(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("gateway health timeout");
}

function parseSseData(text) {
  return text
    .split(/\r?\n\r?\n/)
    .map((blk) => blk.split(/\r?\n/).find((l) => l.startsWith("data:")))
    .filter(Boolean)
    .map((l) => JSON.parse(l.slice(5).trim()));
}

async function uploadDocxViaExt(gwUrl, fileName, docxBuf) {
  const r1 = await fetch(`${gwUrl}/office/v5/ai/ext/file/uploads`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-component": "wps" },
    body: JSON.stringify({ file_name: fileName, ext: "docx", size: docxBuf.length })
  });
  const j1 = await r1.json();
  assert.equal(j1.code, 0);
  const uploadId = j1.data.upload_id;
  assert.ok(uploadId);

  const r2 = await fetch(`${gwUrl}/office/v5/ai/ext/file/uploads/parts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-component": "wps" },
    body: JSON.stringify({ upload_id: uploadId, chunk_number: 1, data: docxBuf.toString("base64") })
  });
  assert.equal((await r2.json()).code, 0);

  const r3 = await fetch(`${gwUrl}/office/v5/ai/ext/file/uploads/complete`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-component": "wps" },
    body: JSON.stringify({ upload_id: uploadId })
  });
  const j3 = await r3.json();
  assert.equal(j3.code, 0);
  return j3.data.upload_file_id;
}

async function callWordSummarize(gwUrl, fileId) {
  const r = await fetch(`${gwUrl}/office/v5/ai/insights/summarizer/summarize`, {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "text/event-stream", "x-client-component": "pdf" },
    body: JSON.stringify({
      business_info: {
        billing_info: { intention_code: "wps_wps_read_docsummary", product_name: "wps-wps-pc" },
        audit_info: { scene: "open_file", from: "AI_WPS_DOC" }
      },
      session_info: {
        message: { content: "请帮我对整篇文章内容进行总结" },
        session_id: "dsh-test-session",
        refs: [{ file: { file_id: fileId } }]
      },
      stream: true,
      system_prompt: { attrs: { prompt_replace: {} }, prompt_type: "3" },
      switch_template: true,
      switch_markdown: true,
      summarize_type: "detailed"
    })
  });
  assert.equal(r.status, 200);
  const frames = parseSseData(await r.text());
  const done = frames.find((f) => f?.data?.stream_status === "done");
  assert.ok(done, "must have done SSE frame");
  return done.data.message_data.content.full;
}

const tmpDir = mkdtempSync(join(tmpdir(), "dsh-stage60-"));
const recordedCalls = [];
const mock = await startMockLlm(recordedCalls);
const gwPort = 18760 + Math.floor(Math.random() * 200);
const gwUrl = `http://127.0.0.1:${gwPort}`;
const cfgPath = join(tmpDir, "config.json");
writeFileSync(cfgPath, JSON.stringify({
  host: "127.0.0.1",
  port: gwPort,
  suite: "wps",
  allowWrite: true,
  model: { provider: "openai-compatible", baseUrl: mock.url, apiKey: "sk-test-s60", name: "mock-stage60", temperature: 0.2 },
  modelProfiles: {
    api: { label: "Mock S60", provider: "openai-compatible", baseUrl: mock.url, apiKey: "sk-test-s60", name: "mock-stage60", temperature: 0.2 }
  }
}, null, 2));

const gw = spawn(process.execPath, ["gateway/server.mjs"], {
  cwd: ROOT,
  env: {
    ...process.env,
    GATEWAY_PORT: String(gwPort),
    DSH_GATEWAY_CONFIG: cfgPath,
    DSH_PDF_UPLOAD_DIR: join(tmpDir, "pdf-uploads"),
    DSH_PDF_OCR_LOG: join(tmpDir, "pdf_ocr.log"),
    DSH_WPS_REQ_LOG: join(tmpDir, "wps_requests.jsonl"),
    DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls.jsonl"),
    DSH_SUMMARIZE_SINGLE_PASS_CHARS: "1200",
    DSH_SUMMARIZE_CHUNK_CHARS: "900"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

try {
  await waitHealth(gwUrl);

  // [1/4] 短文档（<500 字）单次直出 6 段总结
  recordedCalls.length = 0;
  const shortDocx = makeDocx([
    "第一章 项目背景与目标",
    "本短文档记录 2026 年 12 月内部系统迁移方案，涉及网关与证书配置 & 权限验证。",
    "末章结论：已完成灰度发布并稳定运行。"
  ]);
  const shortFileId = await uploadDocxViaExt(gwUrl, "short_doc.docx", shortDocx);
  const shortReply = await callWordSummarize(gwUrl, shortFileId);
  assert.equal(recordedCalls.length, 1, "short doc must use single pass");
  assert.ok(recordedCalls[0].usr.includes("第一章 项目背景与目标"), "model must receive chapter 1");
  assert.ok(recordedCalls[0].usr.includes("证书配置 & 权限验证"), "XML entities must be decoded");
  assert.ok(recordedCalls[0].usr.includes("末章结论"), "model must receive last chapter");
  assert.ok(shortReply.includes("一句话总览") && shortReply.includes("结论、影响与后续"));
  console.log("[1/4] short DOCX single-pass summary OK");

  // [2/4] 长文档（>1200 字阈值）自动触发 Map-Reduce 分段摘要再合并
  recordedCalls.length = 0;
  const longParas = [
    "第一章 背景与挑战：" + "企业内网远程访问依赖自签证书导致手机浏览器与 App 报错。".repeat(15),
    "第二章 ACME 证书签发方案：" + "采用 DNS-01 验证自动续期受信任 CA 证书并部署到反向代理。".repeat(15),
    "第三章 隧道与路由打通：" + "配置安全隧道、端口转发、健康检查与自动重连机制。".repeat(15),
    "第四章 末章结论与后续规划：" + "全链路验证通过，手机端无告警访问，后续增加到期监控。".repeat(15)
  ];
  const longDocx = makeDocx(longParas);
  const longFileId = await uploadDocxViaExt(gwUrl, "long_13pages_sim.docx", longDocx);
  const longReply = await callWordSummarize(gwUrl, longFileId);
  assert.ok(recordedCalls.length >= 3, `long doc must trigger map-reduce (calls=${recordedCalls.length})`);
  const reduceCall = recordedCalls[recordedCalls.length - 1];
  assert.ok(reduceCall.usr.includes("第 1/"), "reduce call must include chunk 1 summary");
  assert.ok(reduceCall.usr.includes("分段提炼") || reduceCall.usr.includes("全部段落要点"), "reduce call must merge chunk notes");
  assert.ok(longReply.includes("一句话总览") && longReply.includes("结构推进"));
  console.log(`[2/4] long DOCX map-reduce summary OK (calls=${recordedCalls.length})`);

  // [3/4] 6 段结构提示词与 rawText 模式检查（不传 json_object、保留正文不被内嵌 JSON 截断）
  assert.equal(reduceCall.responseFormat, null, "summarize must not force response_format json_object");
  assert.ok(reduceCall.sys.includes("禁止输出空白模板"), "system prompt must forbid blank template");
  assert.ok(reduceCall.sys.includes("一句话总览") && reduceCall.sys.includes("关键内容与证据"));
  assert.ok(longReply.includes("一句话总览") && longReply.includes('{"version":1,"listenPort":3444}'), "embedded JSON must not truncate Markdown summary");
  console.log("[3/4] 6-section system prompt & rawText mode check OK");

  // [4/4] 仅含未知云端 file_id 且无上传文本时仍走清晰降级提示（不退化为模板）
  recordedCalls.length = 0;
  const cloudOnlyReply = await callWordSummarize(gwUrl, "file_unknown_cloud_999999");
  assert.equal(recordedCalls.length, 0, "unknown cloud file_id without text must degrade cleanly");
  assert.ok(cloudOnlyReply.includes("本地网关提示"), "must return degraded hint");
  console.log("[4/4] unknown cloud file_id degraded guard OK");

  console.log("ALL 4/4 STAGE60 WORD SUMMARY SELFTESTS PASSED");
} finally {
  gw.kill();
  mock.srv.close();
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
