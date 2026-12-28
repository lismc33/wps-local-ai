#!/usr/bin/env node
/*
 * stage63_qa_et_selftest.mjs — Stage 63 隔离自测（不依赖真实 Key / 不污染正式配置与日志）
 * 覆盖：
 *   1. Word/PDF 文档问答多轮上下文 + deepThink + 最新文档隔离（W-06 / F-05 / W-19）
 *   2. Excel data_structured gzip 原样回传 + intention 助手语义分流 + user/configs 映射（E-01 / E-04）
 *   3. Excel /api/v2/chat/completion 表格上下文回退 + rawText + history + switch_thinking（E-01 / E-04 / E-11）
 *   4. Excel AI 数据分析 /api/lingxi/local-chat 跨端时间戳仲裁 + stage31_network.js/config-ui.html 静态契约（E-05）
 */
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function startMockUpstream() {
  const state = { calls: 0, lastBody: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    state.calls += 1;
    state.lastBody = body;
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      id: `mock63-${state.calls}`,
      choices: [{
        index: 0,
        message: { role: "assistant", content: "华南事业部销售额最高，合计 101200 元；核心指标为零云端文档外泄。" },
        finish_reason: "stop"
      }]
    }));
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      resolvePromise({
        port: server.address().port,
        state,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function waitHealth(baseUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("gateway health timeout");
}

async function uploadExtDoc(baseUrl, fileName, ext, text) {
  const upRes = await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_name: fileName, ext, size: Buffer.byteLength(text, "utf8") })
  });
  const uploadId = (await upRes.json()).data.upload_id;
  await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads/parts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId, chunk_number: 1, data: Buffer.from(text, "utf8").toString("base64") })
  });
  await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId })
  });
}

const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage63-"));
const mock = await startMockUpstream();
const gwPort = 18900 + Math.floor(Math.random() * 800);
const cfgPath = join(tmpDir, "config.json");
const gwLogPath = join(tmpDir, "gateway.log");
const reqLogPath = join(tmpDir, "wps_requests.jsonl");
const modelLogPath = join(tmpDir, "model_calls.jsonl");
const uploadDir = join(tmpDir, "pdf-uploads");

await writeFile(cfgPath, JSON.stringify({
  host: "127.0.0.1",
  port: gwPort,
  suite: "wps",
  allowWrite: false,
  modelProfiles: {
    api: {
      label: "Mock63",
      provider: "openai-compatible",
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "test-key-stage63",
      name: "mock-stage63-model",
      temperature: 0.1
    }
  }
}, null, 2), "utf8");

const gwProc = spawn(process.execPath, [join(ROOT, "gateway", "server.mjs")], {
  cwd: ROOT,
  env: {
    ...process.env,
    GATEWAY_PORT: String(gwPort),
    DSH_GATEWAY_CONFIG: cfgPath,
    DSH_GATEWAY_LOG: gwLogPath,
    DSH_WPS_REQ_LOG: reqLogPath,
    DSH_MODEL_CALL_LOG: modelLogPath,
    DSH_PDF_UPLOAD_DIR: uploadDir,
    DSH_HOOK_DIR: tmpDir,
    DSH_PDF_LOCAL_OCR: "0",
    DSH_V2_CRYPTO: "0"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

const baseUrl = `http://127.0.0.1:${gwPort}`;

try {
  await waitHealth(baseUrl);

  // [1/4] Word/PDF doc Q&A: multi-turn history + deepThink + latest-doc isolation
  await uploadExtDoc(baseUrl, "old_word.txt", "txt", "旧文档内容：2025年历史归档。");
  await new Promise((r) => setTimeout(r, 20));
  await uploadExtDoc(baseUrl, "stage63_pdf.txt", "txt", "第一章核心指标：零云端文档正文外泄、响应延迟低于10秒。");

  const docRes = await fetch(`${baseUrl}/api/lingxi/local-chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "第一章的核心指标是什么？",
      promptSrc: "stage63-doc-qa",
      deepThink: true,
      history: [
        { role: "user", content: "这份文档叫什么？" },
        { role: "assistant", content: "这是 stage63_pdf.txt 测试文档。" }
      ]
    })
  });
  assert.equal(docRes.status, 200);
  const docJson = await docRes.json();
  assert.equal(docJson.ok, true);
  assert.equal(docJson.hasDocContext, true);
  assert.equal(docJson.historyTurns, 1);
  const docMsgs = mock.state.lastBody.messages;
  assert.ok(docMsgs[0].content.includes("深度思考模式"), "deepThink system prompt required");
  assert.equal(docMsgs.length, 4, "system + 2 history + current user");
  assert.ok(docMsgs[3].content.includes("零云端文档正文外泄"), "latest doc text must be injected");
  assert.ok(!docMsgs[3].content.includes("2025年历史归档"), "stale old doc must not bleed into latest doc Q&A");
  console.log("[1/4] Word/PDF doc Q&A multi-turn + deepThink + latest-doc isolation OK");

  // [2/4] Excel data_structured gzip passthrough + intention routing + user/configs map
  const sampleTableJson = JSON.stringify({
    sheet: "销售数据",
    rows: [
      ["部门", "区域", "销售额"],
      ["华南事业部", "深圳-南山", 67200],
      ["华南事业部", "广州-天河", 34000],
      ["华东事业部", "杭州-余杭", 45600]
    ]
  });
  const gzipB64 = gzipSync(Buffer.from(sampleTableJson, "utf8")).toString("base64");
  assert.ok(gzipB64.startsWith("H4sI"), "gzip base64 must start with H4sI");

  const dsRes = await (await fetch(`${baseUrl}/api/v2/chatet/data_structured`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_sess_id: "s63-et-1",
      biz_body: { biz_params: { tables: gzipB64, table_encoding: "gzip" } }
    })
  })).json();
  assert.equal(dsRes.data.biz_body.biz_info.tables, gzipB64, "data_structured must echo original gzip+base64 for pako.inflate");

  const intentChat = await (await fetch(`${baseUrl}/office/v5/ai/aigc/completions/intention`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      audit_info: { scene: "et_assistant" },
      billing_info: { intention_code: "wps_et_assistant_intentrecognize" },
      session_info: { message: { content: "汇总各区域销售额，哪个部门销售额最高？" } }
    })
  })).json();
  assert.equal(intentChat.data.function_code, "CHAT", "et_assistant natural summary question should route to CHAT");

  const intentFormula = await (await fetch(`${baseUrl}/office/v5/ai/aigc/completions/intention`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      audit_info: { scene: "et_assistant" },
      billing_info: { intention_code: "wps_et_assistant_intentrecognize" },
      session_info: { message: { content: "请帮我写公式统计华南事业部销售额" } }
    })
  })).json();
  assert.equal(intentFormula.data.function_code, "RANGE_FORMULAS", "explicit formula request should route to RANGE_FORMULAS");

  const cfgRes = await (await fetch(`${baseUrl}/office/v5/ai/et/etagent/api/v1/user/configs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ params: { keys: ["deep_think", "quick_qa"] } })
  })).json();
  assert.deepEqual(cfgRes.data.res, { deep_think: 0, quick_qa: 0 });
  console.log("[2/4] Excel data_structured gzip echo + et_assistant intention + user/configs OK");

  // [3/4] Excel /api/v2/chat/completion assistant chat + cached table fallback + deepThink + rawText
  const compRes = await (await fetch(`${baseUrl}/api/v2/chat/completion`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_sess_id: "s63-et-1",
      biz_body: {
        intention_code: "wps_et_assistant_chat",
        function_code: "CHAT",
        switch_thinking: true,
        biz_params: { question: "汇总各区域销售额，哪个部门销售额最高？" }
      },
      history: [
        { role: "user", content: "有几个区域？" },
        { role: "assistant", content: "当前表有3个区域。" }
      ],
      msg_body: { message: { role: "user", content: "汇总各区域销售额，哪个部门销售额最高？" } }
    })
  })).json();
  assert.equal(compRes.code, 0);
  assert.equal(mock.state.lastBody.response_format, undefined, "assistant chat must use rawText:true");
  const etMsgs = mock.state.lastBody.messages;
  assert.ok(etMsgs[0].content.includes("深度思考模式"), "switch_thinking must enable deep-think system prompt");
  assert.equal(etMsgs.length, 4, "system + 2 history + current user");
  assert.ok(etMsgs[3].content.includes("华南事业部") && etMsgs[3].content.includes("67200"), "cached table context must be injected");
  console.log("[3/4] Excel /api/v2/chat/completion cached table + deepThink + history + rawText OK");

  // [4/4] Excel AI Data Analysis timestamp arbitration + static contract checks
  const analysisRes = await (await fetch(`${baseUrl}/api/lingxi/local-chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: "请按事业部汇总总销售额",
      promptSrc: "stage63-et-analysis"
    })
  })).json();
  assert.equal(analysisRes.ok, true);
  assert.equal(analysisRes.hasDocContext, true);
  const anaUser = String(mock.state.lastBody.messages[1].content || "");
  assert.ok(anaUser.includes("华南事业部") && anaUser.includes("67200"), "ET table context must be selected when newer");
  assert.ok(!anaUser.includes("零云端文档正文外泄"), "older PDF doc must not bleed into newer ET analysis");

  const netJs = await readFile(join(ROOT, "hook", "stage31_network.js"), "utf8");
  assert.ok(netJs.includes("__DSH_ET_ENT_SHIM_V2__"), "ET shim bumped to v2");
  assert.ok(netJs.includes("__DSH_LX_BRIDGE_V5__"), "lingxi bridge bumped to v5");
  assert.ok(netJs.includes("__DSH_LX_BRIDGE_V4__"), "lingxi bridge keeps v4 marker for stage62 compatibility");
  assert.ok(netJs.includes("data-dsh-lx-bridge','65'") || netJs.includes("data-dsh-lx-bridge','66'"), "lingxi bridge attribute set to >=65 (stage65+ renderer)");
  const cfgHtml = await readFile(join(ROOT, "gateway", "config-ui.html"), "utf8");
  assert.ok(cfgHtml.includes("deepThink") && cfgHtml.includes("history"), "config-ui forwards history & deepThink");
  console.log("[4/4] Excel AI data analysis arbitration + stage31_network.js/config-ui.html contracts OK");

  console.log("ALL 4/4 STAGE63 QA/ET SELFTESTS PASSED");
} finally {
  try { gwProc.kill(); } catch { /* ignore */ }
  await mock.close();
  await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
}
