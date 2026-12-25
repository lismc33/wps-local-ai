/*
 * stage57_lingxi_pdf_selftest.mjs — Stage 57 隔离自测（不依赖真实 Key / 不污染正式配置与日志）
 * 覆盖：
 *   1. GET /ai_entry/v3/encrypted/info -> 200 RSA 公钥信封
 *   2. POST /office/v5/ai/aigc/completions/intention -> 200 意图放行
 *   3. POST /office/v5/ai/ext/file/*（Excel .json 上传提取正文 + info 返回非空 local url）
 *   4. POST /office/v5/ai/generator/document/format/pdf/interactive（SSE + KDC JSON + model_calls ok:true）
 *   5. POST /office/v5/ai/generator/document/point/gen（SSE + primary_source + model_calls ok:true）
 *   6. POST /api/lingxi/local-chat（带表格/文档上下文调用本地模型 + 缺 prompt 400 + 上游失败 502）
 *   7. gateway.log 按请求记录 [req] METHOD /path -> STATUS <ms>ms
 */

import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function startMockUpstream() {
  let failNext = false;
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    calls += 1;
    if (failNext) {
      failNext = false;
      res.writeHead(500, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "mock upstream 500" } }));
    }
    const sys = String(body?.messages?.[0]?.content || "");
    const usr = String(body?.messages?.[body.messages.length - 1]?.content || "");
    let content = "本地模型已解读当前表格与文档内容。";
    if (sys.includes("目录结构")) {
      content = JSON.stringify([
        { level: 1, title: "一、研究背景与综述", page: 0 },
        { level: 2, title: "1.1 核心方法对比", page: 1 }
      ]);
    } else if (sys.includes("关键信息")) {
      content = JSON.stringify([
        { field: "研究主题", primary: "本地模型办公集成", secondary: "覆盖四端 AI 面板" },
        { field: "核心结论", primary: "零云端上传延迟低", secondary: "数据留在本地" }
      ]);
    } else if (usr.includes("100") || usr.includes("销售额")) {
      content = "表格包含销售额数据，合计 100，趋势平稳。";
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: `mock-${calls}`,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
    }));
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        port: addr.port,
        setFailNext: (v) => { failNext = v; },
        getCalls: () => calls,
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

function parseSseFrames(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5).trim()));
}

const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage57-"));
const mock = await startMockUpstream();
const gwPort = 18700 + Math.floor(Math.random() * 800);
const cfgPath = join(tmpDir, "config.json");
const gwLogPath = join(tmpDir, "gateway.log");
const reqLogPath = join(tmpDir, "wps_requests.jsonl");
const modelLogPath = join(tmpDir, "model_calls.jsonl");
const ocrLogPath = join(tmpDir, "pdf_ocr.log");
const uploadDir = join(tmpDir, "pdf-uploads");

await writeFile(cfgPath, JSON.stringify({
  host: "127.0.0.1",
  port: gwPort,
  suite: "wps",
  allowWrite: false,
  modelProfiles: {
    api: {
      label: "Mock",
      provider: "openai-compatible",
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "test-key-stage57",
      name: "mock-stage57-model",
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
    DSH_PDF_OCR_LOG: ocrLogPath,
    DSH_PDF_UPLOAD_DIR: uploadDir,
    DSH_HOOK_DIR: tmpDir,
    DSH_PDF_LOCAL_OCR: "0"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

const baseUrl = `http://127.0.0.1:${gwPort}`;

try {
  await waitHealth(baseUrl);

  // [1/7] GET /ai_entry/v3/encrypted/info
  const encRes = await fetch(`${baseUrl}/ai_entry/v3/encrypted/info`);
  assert.equal(encRes.status, 200);
  const encJson = await encRes.json();
  assert.equal(encJson.code, 0);
  assert.ok(encJson.data?.public_key && encJson.data?.id && encJson.data?.ttl > 0);
  console.log("[1/7] GET /ai_entry/v3/encrypted/info OK");

  // [2/7] POST /office/v5/ai/aigc/completions/intention
  const intRes = await fetch(`${baseUrl}/office/v5/ai/aigc/completions/intention`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_info: { message: { content: "求A1到A10的和" } } })
  });
  assert.equal(intRes.status, 200);
  const intJson = await intRes.json();
  assert.equal(intJson.code, 0);
  assert.equal(intJson.data?.function_code, "RANGE_FORMULAS");
  console.log("[2/7] POST /office/v5/ai/aigc/completions/intention OK");

  // [3/7] ext/file uploads (Excel JSON) -> complete extracts text -> info returns non-empty local url
  const upRes = await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_name: "sales.json", ext: "json", size: 120 })
  });
  const upJson = await upRes.json();
  const uploadId = upJson.data.upload_id;
  assert.ok(uploadId);
  const sampleSheet = JSON.stringify({ sheets: [{ sheet_name: "Sheet1", rows: [["项目", "销售额"], ["A产品", 100]] }] });
  const partRes = await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads/parts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId, chunk_number: 1, data: Buffer.from(sampleSheet, "utf8").toString("base64") })
  });
  assert.equal(partRes.status, 200);
  const compRes = await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId })
  });
  const compJson = await compRes.json();
  const fileId = compJson.data.upload_file_id;
  assert.ok(fileId);
  const infoRes = await fetch(`${baseUrl}/office/v5/ai/ext/file/info?upload_file_id=${encodeURIComponent(fileId)}&url_scope=internal`);
  const infoJson = await infoRes.json();
  assert.equal(infoJson.code, 0);
  assert.ok(String(infoJson.data?.url || "").includes(`/local/pdf-file/${fileId}`));
  console.log("[3/7] ext/file Excel JSON upload + info local url OK");

  // [4/7] POST /office/v5/ai/generator/document/format/pdf/interactive (SSE + KDC JSON)
  const catRes = await fetch(`${baseUrl}/office/v5/ai/generator/document/format/pdf/interactive`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      stream: true,
      doc_params: { format_type: "catalog", page_num: 2 },
      theme_params: { theme_id: fileId, theme_origin: "upload", theme_name: "review.pdf" }
    })
  });
  assert.equal(catRes.status, 200);
  assert.ok(String(catRes.headers.get("content-type") || "").includes("text/event-stream"));
  const catFrames = parseSseFrames(await catRes.text());
  assert.equal(catFrames.length, 1);
  assert.equal(catFrames[0].code, 0);
  const kdcPath = catFrames[0].data.pdf_kdc_path;
  assert.ok(kdcPath && kdcPath.includes("/local/pdf-kdc/"));
  assert.ok(Array.isArray(catFrames[0].data.formatting_data) && catFrames[0].data.formatting_data.length >= 1);
  const kdcRes = await fetch(kdcPath);
  assert.equal(kdcRes.status, 200);
  const kdcJson = await kdcRes.json();
  assert.ok(Array.isArray(kdcJson.tree?.blocks) && kdcJson.tree.blocks.length >= 1);
  assert.ok(kdcJson.tree.blocks[0].para?.runs?.[0]?.text);
  console.log("[4/7] POST /office/v5/ai/generator/document/format/pdf/interactive + KDC OK");

  // [5/7] POST /office/v5/ai/generator/document/point/gen (SSE + primary_source)
  const kpRes = await fetch(`${baseUrl}/office/v5/ai/generator/document/point/gen`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_id: fileId, file_type: "pdf", stream: true })
  });
  assert.equal(kpRes.status, 200);
  const kpFrames = parseSseFrames(await kpRes.text());
  assert.equal(kpFrames.length, 1);
  assert.equal(kpFrames[0].code, 0);
  const docData = kpFrames[0].data?.data_list?.[0]?.doc_data || [];
  assert.ok(docData.length >= 2);
  assert.ok(docData[0].field && docData[0].primary && Array.isArray(docData[0].primary_source) && docData[0].primary_source.length >= 1);
  console.log("[5/7] POST /office/v5/ai/generator/document/point/gen OK");

  // [6/7] POST /api/lingxi/local-chat (success + 400 validation + 502 upstream error)
  const lxRes = await fetch(`${baseUrl}/api/lingxi/local-chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "请快速解读表格内容" })
  });
  assert.equal(lxRes.status, 200);
  const lxJson = await lxRes.json();
  assert.equal(lxJson.ok, true);
  assert.equal(lxJson.hasDocContext, true);
  assert.ok(lxJson.reply.includes("销售额") || lxJson.reply.includes("100"));

  const badRes = await fetch(`${baseUrl}/api/lingxi/local-chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "" })
  });
  assert.equal(badRes.status, 400);

  mock.setFailNext(true);
  const errRes = await fetch(`${baseUrl}/api/lingxi/local-chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "触发上游错误" })
  });
  assert.equal(errRes.status, 502);
  const errJson = await errRes.json();
  assert.equal(errJson.ok, false);
  console.log("[6/7] POST /api/lingxi/local-chat (200 + 400 + 502) OK");

  // [7/7] gateway.log [req] entries & model_calls.jsonl ok:true rows
  await new Promise((r) => setTimeout(r, 250));
  const gwLog = await readFile(gwLogPath, "utf8");
  assert.ok(gwLog.includes("[req] GET /ai_entry/v3/encrypted/info -> 200"));
  assert.ok(gwLog.includes("[req] POST /office/v5/ai/generator/document/format/pdf/interactive -> 200"));
  assert.ok(gwLog.includes("[req] POST /office/v5/ai/generator/document/point/gen -> 200"));
  assert.ok(gwLog.includes("[req] POST /api/lingxi/local-chat -> 502"));
  const modelCalls = (await readFile(modelLogPath, "utf8")).trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(modelCalls.some((c) => c.path === "/office/v5/ai/generator/document/format/pdf/interactive" && c.ok === true));
  assert.ok(modelCalls.some((c) => c.path === "/office/v5/ai/generator/document/point/gen" && c.ok === true));
  assert.ok(modelCalls.some((c) => c.path === "/api/lingxi/local-chat" && c.ok === true));
  console.log(`[7/7] gateway.log [req] & model_calls.jsonl verified (mock calls=${mock.getCalls()})`);

  console.log("ALL 7/7 STAGE57 LINGXI & PDF NAV SELFTESTS PASSED");
} finally {
  try { gwProc.kill(); } catch { /* ignore */ }
  await mock.close();
  await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
}
