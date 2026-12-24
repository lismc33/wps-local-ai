/*
 * stage35_config_selftest.mjs - 网关配置脱敏读取 / 原子热重载 / 上游探测 / 设置脚本托管 隔离自测
 *
 * 严格使用临时目录与隔离环境变量（DSH_GATEWAY_CONFIG / GATEWAY_PORT / DSH_WPS_REQ_LOG / DSH_HOOK_DIR），
 * 绝不接触正式 gateway/config.json 或真实日志。
 */
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const GATEWAY_DIR = fileURLToPath(new URL(".", import.meta.url));
const SERVER_PATH = join(GATEWAY_DIR, "server.mjs");

function listenEphemeral(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

async function getFreePort() {
  const s = http.createServer();
  const p = await listenEphemeral(s);
  await new Promise((r) => s.close(r));
  return p;
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("gateway health check timeout");
}

async function main() {
  const workDir = await mkdtemp(join(tmpdir(), "dsh-stage35-selftest-"));
  const cfgPath = join(workDir, "config.json");
  const reqLogPath = join(workDir, "wps_requests.jsonl");
  const hookDir = join(workDir, "hook");
  const historyPath = join(workDir, "ai-sessions.json");

  const INITIAL_KEY = "sk-test-secret-alpha-9876";
  const ROTATED_KEY = "sk-test-rotated-beta-4321";

  let lastAuthHeader = "";
  let failModelsEndpoint = false;

  const mockUpstream = http.createServer((req, res) => {
    lastAuthHeader = String(req.headers.authorization || "");
    if (req.url === "/v1/models" && req.method === "GET") {
      if (failModelsEndpoint) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "models endpoint unsupported" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        object: "list",
        data: [
          { id: "mock-model-a", object: "model" },
          { id: "mock-model-b", object: "model" }
        ]
      }));
      return;
    }
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl-mock",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "mock-local-reply-v111" }, finish_reason: "stop" }]
      }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const mockPort = await listenEphemeral(mockUpstream);
  const deadPort = await getFreePort();
  const gwPort = await getFreePort();
  const gwBase = `http://127.0.0.1:${gwPort}`;

  const initialConfig = {
    port: gwPort,
    host: "127.0.0.1",
    suite: "wps",
    allowWrite: true,
    model: {
      provider: "openai-compatible",
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: INITIAL_KEY,
      name: "initial-model",
      temperature: 0.2
    },
    modelProfiles: {
      api: {
        label: "API",
        provider: "openai-compatible",
        baseUrl: `http://127.0.0.1:${mockPort}/v1`,
        apiKey: INITIAL_KEY,
        name: "initial-model",
        temperature: 0.2
      }
    }
  };
  await writeFile(cfgPath, JSON.stringify(initialConfig, null, 2), "utf8");

  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      DSH_GATEWAY_CONFIG: cfgPath,
      GATEWAY_PORT: String(gwPort),
      DSH_WPS_REQ_LOG: reqLogPath,
      DSH_HOOK_DIR: hookDir,
      DSH_HISTORY_FILE: historyPath
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stderrBuf = "";
  child.stderr.on("data", (d) => { stderrBuf += d.toString("utf8"); });

  try {
    await waitForHealth(gwBase);

    // 1. GET /api/config - structure + strict no plaintext apiKey
    const r1 = await fetch(`${gwBase}/api/config`);
    const t1 = await r1.text();
    assert.equal(r1.status, 200, "GET /api/config status 200");
    assert.ok(!t1.includes(INITIAL_KEY), "GET /api/config must NEVER leak plaintext apiKey");
    const j1 = JSON.parse(t1);
    assert.equal(j1.ok, true);
    assert.equal(j1.defaultProfile, "api");
    assert.equal(j1.profiles.api.name, "initial-model");
    assert.equal(j1.profiles.api.hasApiKey, true);
    assert.equal(j1.profiles.api.apiKeyMasked, "sk-***9876");
    assert.ok(j1.mcpConfig?.mcpServers?.["wps-ai"]?.command, "mcpConfig command present");
    assert.ok(Array.isArray(j1.mcpConfig?.mcpServers?.["wps-ai"]?.args), "mcpConfig args present");
    console.log("[PASS] 1. GET /api/config sanitized & mcpConfig generated");

    // 2. POST /api/config validation (invalid URL / empty name / out-of-range temp)
    const rBadUrl = await fetch(`${gwBase}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "ftp://invalid.local/v1", name: "m1" })
    });
    assert.equal(rBadUrl.status, 400, "invalid URL must return 400");

    const rBadName = await fetch(`${gwBase}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${mockPort}/v1`, name: "   " })
    });
    assert.equal(rBadName.status, 400, "empty name must return 400");

    const rBadTemp = await fetch(`${gwBase}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${mockPort}/v1`, name: "m1", temperature: 3.5 })
    });
    assert.equal(rBadTemp.status, 400, "out-of-range temperature must return 400");
    console.log("[PASS] 2. POST /api/config input validation returns 400");

    // 3. POST /api/config hot-reload without apiKey -> preserves original key
    const rUpd = await fetch(`${gwBase}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        profile: "api",
        baseUrl: `http://127.0.0.1:${mockPort}/v1/`,
        name: "hot-reloaded-model",
        temperature: 0.7,
        keepApiKey: true,
        apiKey: ""
      })
    });
    const tUpd = await rUpd.text();
    assert.equal(rUpd.status, 200, "POST /api/config valid update status 200");
    assert.ok(!tUpd.includes(INITIAL_KEY), "POST /api/config must NEVER leak plaintext apiKey");
    const jUpd = JSON.parse(tUpd);
    assert.equal(jUpd.saved, true);
    assert.equal(jUpd.profiles.api.name, "hot-reloaded-model");
    assert.equal(jUpd.profiles.api.temperature, 0.7);
    assert.equal(jUpd.profiles.api.baseUrl, `http://127.0.0.1:${mockPort}/v1`);
    assert.equal(jUpd.profiles.api.hasApiKey, true);
    assert.equal(jUpd.profiles.api.apiKeyMasked, "sk-***9876");

    // Verify GET /api/models reflects hot-reload immediately
    const rModels = await fetch(`${gwBase}/api/models`);
    const jModels = await rModels.json();
    assert.equal(jModels.profiles.api.name, "hot-reloaded-model", "/api/models immediately updated");
    assert.equal(jModels.profiles.api.baseUrl, `http://127.0.0.1:${mockPort}/v1`);

    // Verify atomic file persistence kept INITIAL_KEY
    const persisted = JSON.parse(await readFile(cfgPath, "utf8"));
    assert.equal(persisted.modelProfiles.api.apiKey, INITIAL_KEY, "persisted config preserved original apiKey");
    assert.equal(persisted.modelProfiles.api.name, "hot-reloaded-model");
    assert.equal(persisted.model.name, "hot-reloaded-model", "legacy config.model synced");
    console.log("[PASS] 3. POST /api/config atomic write + in-memory hot-reload + key preservation");

    // 4. POST /api/config/test against mock /models (reusing saved key when apiKey omitted)
    lastAuthHeader = "";
    const rTest1 = await fetch(`${gwBase}/api/config/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: "api", baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: "" })
    });
    const tTest1 = await rTest1.text();
    assert.equal(rTest1.status, 200);
    assert.ok(!tTest1.includes(INITIAL_KEY), "POST /api/config/test must NEVER leak plaintext apiKey");
    const jTest1 = JSON.parse(tTest1);
    assert.equal(jTest1.ok, true);
    assert.deepEqual(jTest1.models, ["mock-model-a", "mock-model-b"]);
    assert.equal(lastAuthHeader, `Bearer ${INITIAL_KEY}`, "saved key reused for upstream probe");
    console.log(`[PASS] 4. POST /api/config/test (/models ok, latency=${jTest1.latencyMs}ms, models=${jTest1.models.join(",")})`);

    // 5. POST /api/config/test fallback to /chat/completions when /models returns 404
    failModelsEndpoint = true;
    const rTest2 = await fetch(`${gwBase}/api/config/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: "api", baseUrl: `http://127.0.0.1:${mockPort}/v1`, name: "fallback-model" })
    });
    const jTest2 = await rTest2.json();
    assert.equal(jTest2.ok, true);
    assert.equal(jTest2.via, "chat/completions");
    console.log(`[PASS] 5. POST /api/config/test fallback to /chat/completions ok (${jTest2.latencyMs}ms)`);

    // 6. Rotate apiKey + clearApiKey
    failModelsEndpoint = false;
    const rRot = await fetch(`${gwBase}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: "api", apiKey: ROTATED_KEY })
    });
    const tRot = await rRot.text();
    assert.ok(!tRot.includes(ROTATED_KEY));
    const jRot = JSON.parse(tRot);
    assert.equal(jRot.profiles.api.apiKeyMasked, "sk-***4321");

    const rClr = await fetch(`${gwBase}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: "api", clearApiKey: true })
    });
    const jClr = await rClr.json();
    assert.equal(jClr.profiles.api.hasApiKey, false);
    assert.equal(jClr.profiles.api.apiKeyMasked, "");
    console.log("[PASS] 6. apiKey rotation & clearApiKey semantics verified");

    // 7. POST /api/config/test against unreachable port -> ok:false without crashing gateway
    const rDead = await fetch(`${gwBase}/api/config/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${deadPort}/v1` })
    });
    const jDead = await rDead.json();
    assert.equal(rDead.status, 200);
    assert.equal(jDead.ok, false);
    assert.ok(jDead.error && jDead.error.length > 0);
    const rHealth = await fetch(`${gwBase}/api/health`);
    assert.equal(rHealth.status, 200, "gateway still healthy after unreachable test");
    console.log(`[PASS] 7. Unreachable upstream handled gracefully (ok=false, error=${jDead.error})`);

    // 8. GET /api/ui/settings-overlay.js
    const rUi = await fetch(`${gwBase}/api/ui/settings-overlay.js`);
    const tUi = await rUi.text();
    assert.equal(rUi.status, 200);
    assert.match(String(rUi.headers.get("content-type") || ""), /javascript/i);
    assert.ok(tUi.includes("dsh-local-ai-settings-root"));
    assert.ok(tUi.includes("data-dsh-settings-ui"));
    assert.ok(tUi.includes("/api/last-reply"), "overlay references /api/last-reply");
    assert.ok(tUi.includes("复制本次结果"), "overlay contains copy-last-reply button");
    console.log(`[PASS] 8. GET /api/ui/settings-overlay.js served (${tUi.length} bytes)`);

    // 9. GET /api/last-reply (empty state -> after generation)
    const rLastEmpty = await fetch(`${gwBase}/api/last-reply`);
    assert.equal(rLastEmpty.status, 200);
    assert.equal(rLastEmpty.headers.get("access-control-allow-origin"), "*");
    const jLastEmpty = await rLastEmpty.json();
    assert.equal(jLastEmpty.ok, true);
    assert.equal(jLastEmpty.hasReply, false);
    assert.equal(jLastEmpty.text, "");
    assert.equal(jLastEmpty.at, null);
    assert.equal(jLastEmpty.source, null);

    // Trigger local generation via /v1/chat/completions
    const rGen = await fetch(`${gwBase}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "api", messages: [{ role: "user", content: "hello" }] })
    });
    assert.equal(rGen.status, 200);
    const jGen = await rGen.json();
    const expectedReply = jGen?.choices?.[0]?.message?.content;
    assert.equal(expectedReply, "mock-local-reply-v111");

    const rLastFull = await fetch(`${gwBase}/api/last-reply`);
    assert.equal(rLastFull.status, 200);
    const jLastFull = await rLastFull.json();
    assert.equal(jLastFull.ok, true);
    assert.equal(jLastFull.hasReply, true);
    assert.equal(jLastFull.text, expectedReply);
    assert.ok(typeof jLastFull.at === "string" && jLastFull.at.length > 0);
    assert.equal(jLastFull.source, "v1-chat");
    console.log(`[PASS] 9. GET /api/last-reply empty->populated verified (len=${jLastFull.text.length}, source=${jLastFull.source})`);

    console.log("ALL STAGE35 CONFIG SELFTESTS PASSED (9/9)");
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => mockUpstream.close(r));
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (stderrBuf.trim()) console.error("[gateway stderr]", stderrBuf.trim());
  }
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
