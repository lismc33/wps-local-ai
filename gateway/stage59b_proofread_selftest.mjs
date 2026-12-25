/*
 * stage59b_proofread_selftest.mjs — Stage 59-B 隔离自测（不依赖真实 Key / 不污染正式配置与日志）
 * 覆盖：
 *   1. GET /doc-inspect/api/v2/proofread/default-config
 *      -> code:0, result:"ok", data 为 JSON 字符串（供 kproofreadcmd.dll 0xa18b0 明文透传），
 *      含 default_configs / consts / level_list / kproofread.paymodel Trial 映射
 *   2. POST /doc-inspect/api/v2/proofread/ai/stream（裸 gzip 请求体，模拟真实 kproofreadcmd.dll 协议）
 *      -> SSE 顶层 event_type（analysis_start / analysis_delta / proof_result / proof_finish），
 *      模型省略 start/end 时位置自愈正确回填 result_list（含 group/ability/candidate_list）
 *   3. POST /doc-inspect/api/v2/proofread/ai/explain 与 ai/cancel 正常 200，隔离 model_calls.jsonl 记 ok:true
 *   4. hook/stage24_rewrite.js 静态契约与 tiance/权益放行逻辑断言：
 *      - vaf 仅限 kproofread*.dll 调用方（不含 kcopilotentrylite.dll / account / drivekdocscn）
 *      - installProofreadPrivilegeBypass 覆盖 hasDocCheckPrivilege (0xc3610)、isTrialPayModel (0xc7360)、decryptData (0xa18b0)
 *      - 受 ENT_REWRITE 门控且具备 P0 日志标识
 */

import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function startMockUpstream() {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    calls += 1;
    const sys = String(body?.messages?.[0]?.content || "");
    const usr = String(body?.messages?.[body.messages.length - 1]?.content || "");
    let content = "[]";
    if (sys.includes("WPS 文档校对引擎")) {
      // 故意省略 start/end，验证 normalizeToNativeItems 位置自愈能力
      const revs = [];
      if (usr.includes("演凑")) {
        revs.push({ error_word: "演凑", candidate_list: ["演奏"], explain: "错别字，应为演奏", type: "typo" });
      }
      if (usr.includes("做为")) {
        revs.push({ error_word: "做为", candidate_list: ["作为"], explain: "用词不当，应为作为", type: "word_choice" });
      }
      if (usr.includes("informations")) {
        revs.push({ error_word: "informations", candidate_list: ["information"], explain: "不可数名词", type: "english" });
      }
      content = JSON.stringify(revs);
    } else if (sys.includes("一句话解释")) {
      content = "「演凑」为错别字，应改为「演奏」。";
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: `mock-59b-${calls}`,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
    }));
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        port: addr.port,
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

function parseSseDataFrames(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5).trim()))
    .filter((obj) => obj && Object.keys(obj).length > 0);
}

const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage59b-"));
const mock = await startMockUpstream();
const gwPort = 19700 + Math.floor(Math.random() * 400);
const cfgPath = join(tmpDir, "config.json");
const gwLogPath = join(tmpDir, "gateway.log");
const reqLogPath = join(tmpDir, "wps_requests.jsonl");
const modelLogPath = join(tmpDir, "model_calls.jsonl");

await writeFile(cfgPath, JSON.stringify({
  host: "127.0.0.1",
  port: gwPort,
  suite: "wps",
  allowWrite: false,
  modelProfiles: {
    api: {
      label: "Mock59B",
      provider: "openai-compatible",
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "test-key-stage59b",
      name: "mock-stage59b-model",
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
    DSH_HOOK_DIR: tmpDir
  },
  stdio: ["ignore", "pipe", "pipe"]
});

const baseUrl = `http://127.0.0.1:${gwPort}`;

try {
  await waitHealth(baseUrl);

  // [1/4] /doc-inspect/api/v2/proofread/default-config（JSON 字符串 data + default_configs + consts）
  const cfgRes = await fetch(`${baseUrl}/doc-inspect/api/v2/proofread/default-config`);
  assert.equal(cfgRes.status, 200);
  const cfgJson = await cfgRes.json();
  assert.equal(cfgJson.code, 0);
  assert.equal(cfgJson.result, "ok");
  assert.equal(typeof cfgJson.data, "string", "default-config data must be JSON string for 0xa18b0");
  const innerCfg = JSON.parse(cfgJson.data);
  assert.ok(Array.isArray(innerCfg.default_configs) && innerCfg.default_configs.length >= 5);
  assert.ok(innerCfg.consts?.ai_word_count >= 1000000);
  assert.equal(innerCfg.kproofread?.paymodel?.fix_taskpane, "Trial");
  console.log(`[1/4] /doc-inspect/api/v2/proofread/default-config OK (configs=${innerCfg.default_configs.length}, paymodel=Trial)`);

  // [2/4] /doc-inspect/api/v2/proofread/ai/stream（裸 gzip 请求体 + 顶层 event_type + 位置自愈）
  const streamPayload = JSON.stringify({
    scene_code: "trial",
    request_id: "stage59b-req-1",
    trace_id: "stage59b-trace-1",
    doc_name: "stage59b_test.docx",
    elements: [
      { proof_id: "p-0", element_type: "paragraph", text: Buffer.from("本次晚会演凑了节目，要做为大事来抓。", "utf8").toString("base64") },
      { proof_id: "p-1", element_type: "paragraph", text: Buffer.from("He has many informations.", "utf8").toString("base64") }
    ]
  });
  const gzBody = gzipSync(Buffer.from(streamPayload, "utf8"));
  const streamRes = await fetch(`${baseUrl}/doc-inspect/api/v2/proofread/ai/stream`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: gzBody
  });
  assert.equal(streamRes.status, 200);
  const frames = parseSseDataFrames(await streamRes.text());
  const topEvents = frames.map((f) => f.event_type);
  assert.ok(topEvents.includes("analysis_start"), "top-level analysis_start");
  assert.ok(topEvents.includes("proof_result"), "top-level proof_result");
  assert.ok(topEvents.includes("proof_finish"), "top-level proof_finish");
  const pr = frames.find((f) => f.event_type === "proof_result");
  assert.equal("code" in pr, false, "normal SSE frame must NOT have top-level code (0xaa34b jumps to error)");
  assert.ok(Array.isArray(pr.data?.result_list) && pr.data.result_list.length >= 3, `span auto-recovery must produce >=3 items, got ${JSON.stringify(pr.data?.result_list)}`);
  const w0 = pr.data.result_list.find((i) => i.error_word === "演凑");
  assert.ok(w0 && w0.start === 4 && w0.end === 6 && w0.candidate_list[0] === "演奏");
  const en0 = pr.data.result_list.find((i) => i.error_word === "informations");
  assert.ok(en0 && en0.ability === "AI_English" && en0.candidate_list[0] === "information");
  console.log(`[2/4] /doc-inspect/api/v2/proofread/ai/stream gzip + top-level event_type OK (items=${pr.data.result_list.length})`);

  // [3/4] /doc-inspect/api/v2/proofread/ai/explain & ai/cancel + model_calls.jsonl 断言
  const expRes = await fetch(`${baseUrl}/doc-inspect/api/v2/proofread/ai/explain`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sentence: "晚会演凑了节目", error_word: "演凑" })
  });
  assert.equal(expRes.status, 200);
  const expJson = await expRes.json();
  assert.ok(String(expJson.data?.explain || "").includes("演奏"));
  const cancelRes = await fetch(`${baseUrl}/doc-inspect/api/v2/proofread/ai/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ request_id: "stage59b-req-1" })
  });
  assert.equal(cancelRes.status, 200);
  const modelLog = (await readFile(modelLogPath, "utf8")).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const okLines = modelLog.filter((l) => l.ok === true && /\/doc-inspect\/api\/v2\/proofread\//.test(l.path));
  assert.ok(okLines.length >= 3, `expected >=3 ok:true proofread model calls, got ${okLines.length}`);
  console.log(`[3/4] /doc-inspect explain+cancel + model_calls ok:true (${okLines.length} lines) OK`);

  // [4/4] hook/stage24_rewrite.js 静态契约：tiance/权益放行 + vaf 最小作用域
  const hookSrc = await readFile(join(ROOT, "hook", "stage24_rewrite.js"), "utf8");
  assert.ok(hookSrc.includes("installProofreadPrivilegeBypass"), "must define installProofreadPrivilegeBypass");
  assert.ok(hookSrc.includes("0xc3610") && hookSrc.includes("hasDocCheckPrivilege"), "must hook hasDocCheckPrivilege 0xc3610");
  assert.ok(hookSrc.includes("0xc7360") && hookSrc.includes("isTrialPayModel"), "must hook isTrialPayModel 0xc7360");
  assert.ok(hookSrc.includes("0xa18b0") && hookSrc.includes("decryptData"), "must hook decryptData 0xa18b0");
  assert.ok(hookSrc.includes("[P0 PROOFREAD-ENT]") && hookSrc.includes("[P0 PROOFREAD-TIANCE]") && hookSrc.includes("[P0 PROOFREAD-CRYPTO]"), "must emit P0 proofread log tags");
  assert.ok(hookSrc.includes("VAF_REWRITE_CALLERS") && !hookSrc.match(/VAF_REWRITE_CALLERS\s*=\s*\{[^}]*kcopilotentrylite/), "vaf must be scoped strictly to kproofread* callers");
  console.log("[4/4] hook/stage24_rewrite.js tiance/entitlement bypass & vaf scope contract OK");

  console.log("ALL 4/4 STAGE59B PROOFREAD SELFTESTS PASSED");
  console.log(`STAGE59B-MARKER ok=true mock_calls=${mock.getCalls()} ok_lines=${okLines.length}`);
} finally {
  try { gwProc.kill(); } catch { /* ignore */ }
  try { await mock.close(); } catch { /* ignore */ }
}
