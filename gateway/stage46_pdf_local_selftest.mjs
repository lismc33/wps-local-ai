#!/usr/bin/env node
// stage46_pdf_local_selftest.mjs — Stage 46 PDF 本地正文（context_info）直通本地模型 + 纯云端 file_id 仍降级自测
// 用法：.\runtime\node.exe gateway\stage46_pdf_local_selftest.mjs
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  const state = { calls: 0, lastMessages: null };
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        state.calls++;
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        state.lastMessages = body.messages || [];
        const content = "这段文字说明现代云应用依赖微服务与本地 API 网关来统一路由请求，并提供鉴权与限流能力。";
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock-s46-pdf",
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
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`gateway did not become healthy at ${url}`);
}

function parseSseFrames(text) {
  return String(text || "")
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => JSON.parse(block.replace(/^data:\s*/, "")));
}

async function main() {
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage46-pdf-"));
  const cfgPath = join(tmpDir, "config.json");
  const reqLog = join(tmpDir, "wps_requests.jsonl");
  const modelLog = join(tmpDir, "gateway_model_calls.jsonl");
  const hookDir = join(tmpDir, "hook");
  const keyFile = join(tmpDir, "ai-key.pem");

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
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test-pdf", name: "mock-pdf-local", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock PDF", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test-pdf", name: "mock-pdf-local", temperature: 0.2 }
      }
    }, null, 2), "utf8");

    gwProc = spawn(NODE, [GATEWAY_SCRIPT], {
      cwd: ROOT,
      env: {
        ...process.env,
        DSH_GATEWAY_CONFIG: cfgPath,
        GATEWAY_PORT: String(gwPort),
        DSH_WPS_REQ_LOG: reqLog,
        DSH_MODEL_CALL_LOG: modelLog,
        DSH_HOOK_DIR: hookDir,
        DSH_AI_KEY_FILE: keyFile
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    await waitForHealth(gwUrl);

    // [1/2] 回放 2026-12-22T03:08:26 实机采集的 /office/v5/ai/insights/assist_reading/explain（含 context_info）
    const replayBody = {
      business_info: {
        billing_info: { intention_code: "wps_pdf_selection_explain", product_name: "wps-pdf-pc" },
        audit_info: { scene: "user_question", from: "AI_WPS_AISELECTCONTENT" }
      },
      drive_info: { file_ids: ["602690615868"] },
      force_diversity: false,
      session_info: {
        session_id: "",
        message: { content: "Modern cloud applications rely on microservices and l" },
        quote_ids: [{ id: "602690615868", type: "file" }],
        context: { enable_canvas_mode: false, agent: "pdf", file_code: "002005000", file_id: { id: "602690615868", type: "file" } }
      },
      stream: true,
      summarize_type: "detailed",
      switch_template: true,
      switch_markdown: true,
      target_lang_id: "auto",
      need_recommend: true,
      context_info: "Software Architecture and Distributed Systems Overview\r\nModern cloud applications rely on microservices and local API gateways to route requests.\r\nAn API gateway provides authentication, rate limiting, and pro"
    };

    const r1 = await fetch(`${gwUrl}/office/v5/ai/insights/assist_reading/explain`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-client-component": "pdf"
      },
      body: JSON.stringify(replayBody)
    });
    assert.equal(r1.status, 200);
    const t1 = await r1.text();
    const frames1 = parseSseFrames(t1);
    assert.ok(frames1.length >= 2, "explain should return reply + done SSE frames");
    const done1 = frames1[frames1.length - 1];
    assert.equal(done1.code, 0);
    assert.equal(done1.data?.stream_status, "done");
    assert.notEqual(done1.data?.degraded, true, "explain with context_info must NOT degrade");
    const full1 = String(done1.data?.message_data?.content?.full || "");
    assert.ok(!full1.includes("仅包含 WPS 云端文件标识"), "must NOT return cloud-only degraded hint");
    assert.ok(full1.includes("微服务") || full1.includes("网关"), "should return local model answer");
    assert.equal(mock.state.calls, 1, "mock upstream must be called once");
    const userMsg = mock.state.lastMessages?.find((m) => m.role === "user")?.content || "";
    assert.ok(userMsg.includes("Software Architecture and Distributed Systems Overview"), "context_info must be passed to model");
    console.log("[1/2] Replay 2026-12-22T03:08:26 explain (with context_info) -> local model OK");

    // [2/2] 无正文纯 file_id 仍走降级，不调用模型
    const cloudOnlyBody = {
      drive_info: { file_ids: ["999888777666"] },
      session_info: {
        session_id: "pdf-cloud-only",
        message: { content: "请总结这篇文档" }
      },
      stream: true
    };
    const r2 = await fetch(`${gwUrl}/office/v5/ai/insights/summarizer/summarize`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-client-component": "pdf"
      },
      body: JSON.stringify(cloudOnlyBody)
    });
    assert.equal(r2.status, 200);
    const frames2 = parseSseFrames(await r2.text());
    const done2 = frames2[frames2.length - 1];
    assert.equal(done2.data?.degraded, true, "pure cloud file_id without text must still degrade");
    const full2 = String(done2.data?.message_data?.content?.full || "");
    assert.ok(full2.includes("仅包含 WPS 云端文件标识"), "should return cloud-only hint");
    assert.equal(mock.state.calls, 1, "cloud-only degrade must NOT call upstream model");

    await new Promise((r) => setTimeout(r, 150));
    const modelLines = (await readFile(modelLog, "utf8")).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(modelLines.length, 1);
    assert.equal(modelLines[0].path, "/office/v5/ai/insights/assist_reading/explain");
    assert.equal(modelLines[0].ok, true);
    console.log("[2/2] Pure cloud file_id still degrades + model call log verified OK");
    console.log("ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED");
  } finally {
    if (gwProc) gwProc.kill("SIGTERM");
    await new Promise((r) => mock.server.close(r));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("STAGE46 PDF LOCAL SELFTEST FAILED:", err);
  process.exit(1);
});
