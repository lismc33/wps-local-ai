#!/usr/bin/env node
// stage46_logging_selftest.mjs — Stage 46 请求日志白名单放行（/api/v2/*、404 /office/v5/ai/*）+ Cookie 脱敏 + 模型调用日志自测
// 用法：.\runtime\node.exe gateway\stage46_logging_selftest.mjs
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
  const state = { calls: 0 };
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        state.calls++;
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const content = JSON.stringify({
          formula: "=SUM(A1:A10)",
          summary: "计算 A1 到 A10 的总和",
          function_explain: "SUM 用于求和",
          args_explain: "A1:A10: 求和区域"
        });
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock-s46-log",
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

async function readJsonl(filePath) {
  const raw = await readFile(filePath, "utf8").catch(() => "");
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

async function main() {
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage46-log-"));
  const cfgPath = join(tmpDir, "config.json");
  const reqLog = join(tmpDir, "wps_requests.jsonl");
  const modelLog = join(tmpDir, "gateway_model_calls.jsonl");
  const hookDir = join(tmpDir, "hook");
  const keyFile = join(tmpDir, "ai-key.pem");
  const secretKey = "sk-secret-stage46-never-log";
  const secretPrompt = "SECRET_PROMPT_STAGE46_求A1到A10的和";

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
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: secretKey, name: "mock-s46-model", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock S46", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: secretKey, name: "mock-s46-model", temperature: 0.2 }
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

    // [1/4] POST /api/v2/session/create 走网关且记录到 wps_requests.jsonl，Cookie/Auth 脱敏
    const r1 = await fetch(`${gwUrl}/api/v2/session/create`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "wps_sid=V02S-secret-cookie-123",
        authorization: "Bearer secret-bearer-token"
      },
      body: JSON.stringify({ scene: "ai_panel" })
    });
    assert.equal(r1.status, 200, "POST /api/v2/session/create should return 200");
    const j1 = await r1.json();
    assert.equal(j1.code, 0);
    assert.ok(j1.data?.session_id && j1.session_id, "session_id should be present in top-level and data");
    console.log("[1/4] POST /api/v2/session/create 200 + session_id OK");

    // [2/4] 未知 /office/v5/ai/xxx 返回 404 但仍进入 wps_requests.jsonl 且 Cookie 脱敏
    const r2 = await fetch(`${gwUrl}/office/v5/ai/stage46_unknown_probe`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "wps_sid=V02S-secret-cookie-456"
      },
      body: JSON.stringify({ probe: 1 })
    });
    assert.equal(r2.status, 404, "unknown /office/v5/ai/* should return 404");
    console.log("[2/4] POST /office/v5/ai/stage46_unknown_probe 404 OK");

    // [3/4] 调用 /api/v2/chat/completion 触发本地模型并写入 gateway_model_calls.jsonl
    const r3 = await fetch(`${gwUrl}/api/v2/chat/completion`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: j1.session_id, question: secretPrompt })
    });
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.code, 0);
    assert.equal(j3.data?.formula, "=SUM(A1:A10)");
    assert.equal(mock.state.calls, 1, "mock upstream should be called once");
    console.log("[3/4] POST /api/v2/chat/completion -> local model =SUM(A1:A10) OK");

    // 等待异步 appendFile 落盘
    await new Promise((r) => setTimeout(r, 200));

    // [4/4] 校验 wps_requests.jsonl 与 gateway_model_calls.jsonl
    const reqEntries = await readJsonl(reqLog);
    const v2Entry = reqEntries.find((e) => e.url === "/api/v2/session/create");
    assert.ok(v2Entry, "wps_requests.jsonl must log /api/v2/session/create");
    assert.equal(v2Entry.headers?.cookie, "<redacted>", "Cookie must be <redacted>");
    assert.equal(v2Entry.headers?.authorization, "<redacted>", "Authorization must be <redacted>");

    const unkEntry = reqEntries.find((e) => e.url === "/office/v5/ai/stage46_unknown_probe");
    assert.ok(unkEntry, "wps_requests.jsonl must log 404 /office/v5/ai/*");
    assert.equal(unkEntry.headers?.cookie, "<redacted>", "404 request Cookie must be <redacted>");

    const healthEntry = reqEntries.find((e) => e.url === "/api/health");
    assert.equal(healthEntry, undefined, "/api/health must remain excluded from wps_requests.jsonl");

    const reqRaw = await readFile(reqLog, "utf8");
    assert.ok(!reqRaw.includes("V02S-secret-cookie"), "no raw cookie value in wps_requests.jsonl");

    const modelRaw = await readFile(modelLog, "utf8");
    const modelEntries = modelRaw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(modelEntries.length, 1, "gateway_model_calls.jsonl must have 1 entry");
    const m0 = modelEntries[0];
    assert.equal(m0.path, "/api/v2/chat/completion");
    assert.equal(m0.model, "mock-s46-model");
    assert.equal(m0.ok, true);
    assert.equal(m0.degraded, false);
    assert.ok(typeof m0.ms === "number" && m0.ms >= 0);
    assert.ok(typeof m0.replyLen === "number" && m0.replyLen > 0);
    assert.ok(typeof m0.at === "string" && m0.at.length > 10);
    assert.ok(!modelRaw.includes(secretPrompt), "model call log must NOT contain prompt text");
    assert.ok(!modelRaw.includes(secretKey), "model call log must NOT contain API key");
    console.log("[4/4] wps_requests.jsonl + gateway_model_calls.jsonl assertions OK");
    console.log("ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED");
  } finally {
    if (gwProc) gwProc.kill("SIGTERM");
    await new Promise((r) => mock.server.close(r));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("STAGE46 LOGGING SELFTEST FAILED:", err);
  process.exit(1);
});
