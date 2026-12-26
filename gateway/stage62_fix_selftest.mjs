#!/usr/bin/env node
/*
 * stage62_fix_selftest.mjs — Stage 62 隔离自测（不依赖真实 Key / 不污染正式配置与日志）
 * 覆盖：
 *   1. /api/lingxi/local-chat：HTML 上传上下文自动剥离标签、CSS 乱码 prompt 自动拦截替换、rawText:true、脱敏摘要日志
 *   2. /api/ui/bar-lease：多 WebView 选主去重（lingxi 100 > ai-panel 80 > history 30 > aippt 10）与释放接管
 *   3. /api/v2/chat/completion 条件格式：G列大于40000标红（模型幻觉 A1:A10/50 时纠正为 G2:G9/40000；首次超时快速重试成功）
 *   4. hook/stage31_network.js 静态契约：v4 lingxiLocalBridge（禁 textContent/SVG 过滤/乱码回复校验/清理原生重试）与 v62 cspSettingsLoader（子 iframe 跳过 + bar-lease）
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
  const state = { mode: "normal", calls: 0, lastBody: null, timeoutFirst: false };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    state.calls += 1;
    state.lastBody = body;

    if (state.timeoutFirst) {
      state.timeoutFirst = false;
      // Hold connection longer than DSH_CONDFMT_TIMEOUT_MS (800ms in this selftest)
      await new Promise((r) => setTimeout(r, 1500));
      if (!res.writableEnded) {
        res.writeHead(504, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "timeout" }));
      }
      return;
    }

    let content = "华南事业部销售额最高，合计 67200 元。";
    if (state.mode === "hallucinate_a1_50") {
      content = JSON.stringify({
        js: 'var rng = Application.ActiveSheet.Range("A1:A10"); var fc = rng.FormatConditions.Add(1, 5, "50"); fc.Interior.Color = 255; fc.Font.Color = 16777215;'
      });
    } else if (state.mode === "condfmt_ok") {
      content = JSON.stringify({
        js: 'var rng = Application.ActiveSheet.Range("G2:G9"); var fc = rng.FormatConditions.Add(1, 5, "40000"); fc.Interior.Color = 255; fc.Font.Color = 16777215;'
      });
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      id: `mock62-${state.calls}`,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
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

const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage62-"));
const mock = await startMockUpstream();
const gwPort = 18800 + Math.floor(Math.random() * 800);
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
      label: "Mock62",
      provider: "openai-compatible",
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "test-key-stage62",
      name: "mock-stage62-model",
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
    DSH_V2_CRYPTO: "0",
    DSH_CONDFMT_TIMEOUT_MS: "800"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

const baseUrl = `http://127.0.0.1:${gwPort}`;

try {
  await waitHealth(baseUrl);

  // [1/4] lingxi local-chat: HTML upload stripped + CSS prompt sanitized + rawText:true (no response_format)
  const upRes = await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_name: "doc.html", ext: "html", size: 120 })
  });
  const uploadId = (await upRes.json()).data.upload_id;
  const htmlDoc = '<body><style>.kd-stroke-width-icon-regular{stroke-width:1px;}</style><h1 data-id="0-10">2026年项目汇报</h1><p>华南事业部销售额67200元</p></body>';
  await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads/parts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId, chunk_number: 1, data: Buffer.from(htmlDoc, "utf8").toString("base64") })
  });
  await fetch(`${baseUrl}/office/v5/ai/ext/file/uploads/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId })
  });

  const lxRes = await fetch(`${baseUrl}/api/lingxi/local-chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: ".kd-stroke-width-icon-regular{stroke-width:var(--kd-stroke-width-icon-regular, 1px);}",
      promptSrc: "test-css"
    })
  });
  assert.equal(lxRes.status, 200);
  const lxJson = await lxRes.json();
  assert.equal(lxJson.ok, true);
  assert.equal(mock.state.lastBody.response_format, undefined, "local-chat must use rawText:true (no json_object)");
  const sentUser = String(mock.state.lastBody.messages[1].content || "");
  assert.ok(!sentUser.includes("--kd-"), "CSS prompt must be sanitized");
  assert.ok(!sentUser.includes("<h1 data-id="), "HTML tags in uploaded doc context must be stripped");
  assert.ok(sentUser.includes("2026年项目汇报"), "Plain text from HTML doc must be preserved");
  console.log("[1/4] /api/lingxi/local-chat HTML strip + CSS prompt guard + rawText OK");

  // [2/4] /api/ui/bar-lease multi-WebView leader election & failover
  const lease = async (body) => (await fetch(`${baseUrl}/api/ui/bar-lease`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  })).json();
  const lAippt = await lease({ id: "csp-aippt-1", role: "aippt", priority: 10 });
  assert.equal(lAippt.isLeader, true, "sole aippt should be leader");
  const lHist = await lease({ id: "ov-history-1", role: "history-sidebar", priority: 30 });
  assert.equal(lHist.isLeader, true, "history(30) beats aippt(10)");
  const lLingxi = await lease({ id: "csp-lingxi-1", role: "lingxi", priority: 100 });
  assert.equal(lLingxi.isLeader, true, "lingxi(100) beats history(30) and aippt(10)");
  const lAippt2 = await lease({ id: "csp-aippt-1", role: "aippt", priority: 10 });
  assert.equal(lAippt2.isLeader, false, "aippt must hide when lingxi is active");
  const lHist2 = await lease({ id: "ov-history-1", role: "history-sidebar", priority: 30 });
  assert.equal(lHist2.isLeader, false, "history must hide when lingxi is active");
  await lease({ id: "csp-lingxi-1", action: "release" });
  const lHist3 = await lease({ id: "ov-history-1", role: "history-sidebar", priority: 30 });
  assert.equal(lHist3.isLeader, true, "history takes over when lingxi closes");
  console.log("[2/4] /api/ui/bar-lease cross-origin leader election & failover OK");

  // [3/4] Excel AI conditional formatting: column/threshold guard + timeout fast retry
  const condBody = {
    chat_sess_id: "v2-stage62-cf",
    biz_body: {
      biz_symbol: "et_condition",
      function_code: "et_minimax_jan_FORMATCONDITION",
      biz_params: {
        question: "将G列大于40000的单元格标记为红色",
        table_content: '现有一个excel工作簿，所有工作表信息如下：\n当前工作表名称为：销售数据，选中区域为："G2"，活动单元格为："G2"，表单区域为："A1:H9"，表头数据为：{ A1:"订单编号", B1:"部门", C1:"产品名称", D1:"区域", E1:"销售数量", F1:"单价", G1:"销售额", H1:"客户备注" }'
      }
    },
    msg_body: { message: { role: "user", content: "将G列大于40000的单元格标记为红色" } }
  };

  mock.state.mode = "hallucinate_a1_50";
  const rHal = await (await fetch(`${baseUrl}/api/v2/chat/completion`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(condBody)
  })).json();
  const outHal = rHal.data.biz_body.biz_info.qingqiu_codex.data.excel_js_res.output;
  assert.match(outHal, /Range\("G2:G9"\)/, "hallucinated A1:A10 must be corrected to G2:G9");
  assert.match(outHal, /FormatConditions\.Add\(1,\s*5,\s*"40000"\)/, "hallucinated 50 must be corrected to 40000");
  assert.match(outHal, /Interior\.Color\s*=\s*255/, "red fill BGR=255");

  mock.state.mode = "condfmt_ok";
  mock.state.timeoutFirst = true;
  const t0 = Date.now();
  const rRetry = await (await fetch(`${baseUrl}/api/v2/chat/completion`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(condBody)
  })).json();
  const elapsed = Date.now() - t0;
  const outRetry = rRetry.data.biz_body.biz_info.qingqiu_codex.data.excel_js_res.output;
  assert.match(outRetry, /Range\("G2:G9"\)/);
  assert.match(outRetry, /"40000"/);
  assert.ok(elapsed < 4000, `fast retry should finish quickly, got ${elapsed}ms`);
  console.log(`[3/4] /api/v2/chat/completion G2:G9/>40000/red + fast retry (${elapsed}ms) OK`);

  // [4/4] stage31_network.js static contract check
  const netJs = await readFile(join(ROOT, "hook", "stage31_network.js"), "utf8");
  assert.ok(netJs.includes("__DSH_LX_BRIDGE_V4__"), "lingxi bridge bumped to v4");
  assert.ok(netJs.includes("isGarbledText"), "lingxi bridge includes CSS/HTML garbled filter");
  assert.ok(netJs.includes("cleanupNativeErrorRow"), "lingxi bridge cleans up native error residue");
  assert.ok(netJs.includes("dsh-bar-lease"), "cspSettingsLoader uses bar-lease");
  assert.ok(netJs.includes("window.self!==window.top"), "cspSettingsLoader skips sub-iframes");
  console.log("[4/4] stage31_network.js v4/v62 static contracts OK");

  console.log("ALL 4/4 STAGE62 FIX SELFTESTS PASSED");
} finally {
  try { gwProc.kill(); } catch { /* ignore */ }
  await mock.close();
  await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
}
