#!/usr/bin/env node
// stage38_excel_selftest.mjs — Step 5A 表格 AI 路由全隔离自测（临时配置/端口/Mock 上游，零污染）
// 用法：.\runtime\node.exe gateway\stage38_excel_selftest.mjs
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NODE = process.execPath;
const GATEWAY_SCRIPT = join(ROOT, "gateway", "server.mjs");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function startMockUpstream() {
  const state = { failMode: false, calls: 0 };
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        state.calls++;
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (state.failMode) {
          res.writeHead(500, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: { message: "mock upstream down" } }));
        }
        const sys = String(body.messages?.[0]?.content || "");
        let content = "Mock Excel AI 回复";
        if (sys.includes("公式纠错")) {
          content = JSON.stringify({
            formula: "=SUM(B2:B10)",
            summary: "原公式缺少右括号，已补齐。",
            function_explain: "SUM 用于对指定区域求和。",
            args_explain: "B2:B10: 需要求和的数值区域"
          });
        } else if (sys.includes("公式解释")) {
          content = JSON.stringify({
            summary: "计算 B2 到 B10 单元格的总和。",
            function_explain: "SUM 对参数中的所有数值求和。",
            args_explain: "B2:B10: 参与求和的单元格区域"
          });
        } else if (sys.includes("公式助手")) {
          content = JSON.stringify({
            formula: "=SUM(B2:B10)",
            summary: "对 B 列销售额求和。",
            function_explain: "SUM 求和函数。",
            args_explain: "B2:B10: 销售额区域"
          });
        } else if (sys.includes("条件格式")) {
          content = "```js\nApplication.Selection.FormatConditions.Add(1, 5, '100');\n```";
        } else if (sys.includes("图表洞察")) {
          content = "1. Q3 销售额环比增长 24%；2. 华东区占比最高。";
        } else if (sys.includes("数据透视表")) {
          content = "建议行字段：地区，值字段：求和项-销售额。";
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
        }));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, state, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
    });
    server.on("error", reject);
  });
}

async function waitForHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return await r.json();
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`gateway did not become healthy at ${url}`);
}

async function postJson(baseUrl, path, body) {
  const r = await fetch(baseUrl + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-component": "et" },
    body: JSON.stringify(body)
  });
  const text = await r.text();
  return { status: r.status, contentType: r.headers.get("content-type") || "", text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

async function main() {
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage38-et-"));
  const cfgPath = join(tmpDir, "config.json");
  const reqLog = join(tmpDir, "wps_requests.jsonl");
  const hookDir = join(tmpDir, "hook");
  const mock = await startMockUpstream();
  const gwPort = await getFreePort();
  const gwUrl = `http://127.0.0.1:${gwPort}`;
  let gwProc = null;

  try {
    await writeFile(cfgPath, JSON.stringify({
      host: "127.0.0.1",
      port: gwPort,
      suite: "wps",
      allowWrite: true,
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-et-model", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock ET", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-et-model", temperature: 0.2 }
      }
    }, null, 2), "utf8");

    gwProc = spawn(NODE, [GATEWAY_SCRIPT], {
      cwd: ROOT,
      env: {
        ...process.env,
        DSH_GATEWAY_CONFIG: cfgPath,
        GATEWAY_PORT: String(gwPort),
        DSH_WPS_REQ_LOG: reqLog,
        DSH_HOOK_DIR: hookDir
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    await waitForHealth(gwUrl);
    console.log(`[1/7] Isolated gateway healthy on ${gwUrl}`);

    // 1. Privilege + Config + Instructions stubs
    const authRes = await postJson(gwUrl, "/office/v5/ai/ingress/privilege/auth", { product_name: "wps_et" });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.json?.code, 0);
    assert.equal(authRes.json?.data?.can_continue, true);

    const instRes = await postJson(gwUrl, "/office/v5/ai/et/etagent/api/v1/instructions/recommended", {});
    assert.equal(instRes.json?.code, 0);
    assert.ok(Array.isArray(instRes.json?.data?.recommends?.tableOperationQuestions));
    console.log("[2/7] privilege/auth & etagent/instructions stubs OK");

    // 2. update_table + formula_companion
    const sid = "et-sess-38";
    const updRes = await postJson(gwUrl, "/office/v5/ai/sheetpilot/data_agent/update_table", {
      session_info: { session_id: sid },
      table_struct: '{"headers":["区域","销售额"],"rows":[["华东",120],["华南",95]]}',
      operate_position: "Sheet1!B11"
    });
    assert.equal(updRes.json?.code, 0);

    const compRes = await postJson(gwUrl, "/office/v5/ai/sheetpilot/data_agent/formula_companion", {
      session_info: { session_id: sid, message: { content: "求B列销售额总和", role: "user" } },
      query: "求B列销售额总和",
      operate_position: "Sheet1!B11"
    });
    assert.equal(compRes.json?.code, 0);
    const rec0 = compRes.json?.data?.recommendations?.[0];
    assert.equal(rec0?.formula, "=SUM(B2:B10)");
    assert.equal(typeof rec0?.explanation?.args_explain, "string");
    console.log(`[3/7] update_table + formula_companion OK -> ${rec0.formula}`);

    // 3. formula_correction + formula_repair
    const corrRes = await postJson(gwUrl, "/office/v5/ai/sheetpilot/data_agent/formula_correction", {
      session_info: { session_id: sid },
      formula_str: "=SUM(B2:B10",
      operate_position: "Sheet1!B11"
    });
    assert.equal(corrRes.json?.code, 0);
    assert.equal(corrRes.json?.data?.recommendations?.[0]?.formula, "=SUM(B2:B10)");
    assert.equal(typeof corrRes.json?.data?.recommendations?.[0]?.explanation?.args_explain, "string");

    const repRes = await postJson(gwUrl, "/office/v5/ai/sheetpilot/formula_repair", {
      session_info: { session_id: sid },
      formula_str: "=SUM(B2:B10"
    });
    assert.equal(repRes.json?.code, 0);
    assert.equal(repRes.json?.data?.recommendations?.[0]?.formula, "=SUM(B2:B10)");
    console.log("[4/7] formula_correction & formula_repair OK");

    // 4. formula_explain (args_explain must be string so frontend split('\n') succeeds)
    const expRes = await postJson(gwUrl, "/office/v5/ai/sheetpilot/data_agent/formula_explain", {
      session_info: { session_id: sid },
      scene: "formula_companion",
      items: [{ index: "1", original_formula: "=SUM(B2:B10)", recommended_formula: "" }]
    });
    assert.equal(expRes.json?.code, 0);
    const item0 = expRes.json?.data?.results?.[0];
    assert.equal(item0?.success, true);
    assert.ok(item0?.explanation?.summary.includes("总和"));
    assert.equal(typeof item0?.explanation?.args_explain, "string");
    console.log(`[5/7] formula_explain OK -> ${item0.explanation.summary}`);

    // 5. sheetpilot/chat (non-streaming JSON & streaming SSE) + chart_insight / rec_pivot_table / line_wrapping SSE
    const chatJson = await postJson(gwUrl, "/office/v5/ai/sheetpilot/chat", {
      session_info: { session_id: sid, message: { role: "user", content: "高亮大于100的单元格" } },
      system_prompt: { attrs: { prompt_replace: { query: "高亮大于100的单元格", tablestruct: "A1:B10", position: "B2:B10" } } },
      stream: false
    });
    assert.equal(chatJson.json?.code, 0);
    assert.ok(chatJson.json?.data?.message_data?.content?.full.includes("FormatConditions"));

    const chatSse = await postJson(gwUrl, "/office/v5/ai/sheetpilot/chat", {
      session_info: { session_id: sid, message: { role: "user", content: "分析数据" } },
      stream: true
    });
    assert.match(chatSse.contentType, /text\/event-stream/);
    assert.match(chatSse.text, /data:\s*\{"code":0/);

    const insightSse = await postJson(gwUrl, "/office/v5/ai/sheetpilot/chart_insight", { chart: "sales" });
    assert.match(insightSse.contentType, /text\/event-stream/);
    assert.ok(insightSse.text.includes("Q3 销售额"));

    const pivotSse = await postJson(gwUrl, "/office/v5/ai/sheetpilot/rec_pivot_table", { headers: ["地区", "销售额"] });
    assert.match(pivotSse.contentType, /text\/event-stream/);
    assert.ok(pivotSse.text.includes("透视表") || pivotSse.text.includes("地区"));

    const wrapSse = await postJson(gwUrl, "/office/v5/ai/sheetpilot/line_wrapping", { items: [{ address: "A1", text: "测试文本" }] });
    assert.match(wrapSse.contentType, /text\/event-stream/);
    assert.ok(wrapSse.text.includes("line_wrapping_result"));
    console.log("[6/7] sheetpilot/chat (JSON+SSE) + chart_insight + rec_pivot_table + line_wrapping SSE OK");

    // 6. Upstream error graceful degradation
    mock.state.failMode = true;
    const degComp = await postJson(gwUrl, "/office/v5/ai/sheetpilot/data_agent/formula_companion", {
      session_info: { session_id: sid },
      query: "求平均值"
    });
    assert.equal(degComp.status, 200);
    assert.equal(degComp.json?.code, 0);
    assert.match(degComp.json?.data?.recommendations?.[0]?.explanation?.summary || "", /模型调用失败/);

    const degChat = await postJson(gwUrl, "/office/v5/ai/sheetpilot/chat", {
      session_info: { session_id: sid, message: { role: "user", content: "test" } },
      stream: false
    });
    assert.equal(degChat.status, 200);
    assert.equal(degChat.json?.code, 0);
    assert.match(degChat.json?.data?.message_data?.content?.full || "", /模型调用失败/);
    console.log("[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!");
  } finally {
    if (gwProc && gwProc.exitCode === null) {
      gwProc.kill();
      await new Promise((r) => setTimeout(r, 400));
    }
    await new Promise((r) => mock.server.close(r));
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("SELFTEST FAILED:", err && err.stack ? err.stack : err);
  process.exit(1);
});
