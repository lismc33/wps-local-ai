import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NODE = process.execPath;
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on("error", reject);
  });
}
const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage50-gwlog-"));
const cfgPath = join(tmpDir, "config.json");
const gwLog = join(tmpDir, "gateway.log");
const reqLog = join(tmpDir, "wps_requests.jsonl");
const modelLog = join(tmpDir, "gateway_model_calls.jsonl");
const hookDir = join(tmpDir, "hook");
const mock = await new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
  });
  server.listen(0, "127.0.0.1", () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }));
  server.on("error", reject);
});
const gwPort = await getFreePort();
await writeFile(cfgPath, JSON.stringify({
  host: "127.0.0.1", port: gwPort, suite: "wps", allowWrite: true,
  model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-secret-gwlog", name: "mock-gwlog", temperature: 0.2 },
  modelProfiles: { api: { label: "Mock", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-secret-gwlog", name: "mock-gwlog", temperature: 0.2 } }
}, null, 2), "utf8");
const gw = spawn(NODE, [join(ROOT, "gateway", "server.mjs")], {
  cwd: ROOT,
  env: { ...process.env, DSH_GATEWAY_CONFIG: cfgPath, GATEWAY_PORT: String(gwPort), DSH_GATEWAY_LOG: gwLog, DSH_WPS_REQ_LOG: reqLog, DSH_MODEL_CALL_LOG: modelLog, DSH_HOOK_DIR: hookDir },
  stdio: ["ignore", "pipe", "pipe"]
});
let stdoutText = "";
gw.stdout.on("data", (d) => { stdoutText += String(d); });
gw.stderr.on("data", (d) => { stdoutText += String(d); });
try {
  const deadline = Date.now() + 15000;
  let healthy = false;
  while (Date.now() < deadline && !healthy) {
    try { const r = await fetch(`http://127.0.0.1:${gwPort}/api/health`); if (r.ok) healthy = true; } catch { }
    if (!healthy) await new Promise((r) => setTimeout(r, 120));
  }
  assert.ok(healthy, "gateway healthy");
  await new Promise((r) => setTimeout(r, 500));
  const raw = await readFile(gwLog, "utf8");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  assert.ok(lines.length >= 2, "gateway.log must mirror console lines");
  assert.ok(lines.some((l) => l.includes("listening http://")), "must contain listening banner");
  assert.ok(/^\[\d{4}-\d{2}-\d{2}T/.test(lines[0]), "lines must carry ISO timestamp prefix");
  assert.ok(!raw.includes("sk-secret-gwlog"), "gateway.log must not contain apiKey");
  assert.ok(stdoutText.includes("listening http://"), "stdout behavior unchanged");
  console.log(`[gwlog] lines=${lines.length} first=${lines[0]}`);
  console.log("STAGE50 GATEWAY-LOG MIRROR TEST PASSED");
} finally {
  gw.kill("SIGTERM");
  await new Promise((r) => mock.server.close(r));
  await rm(tmpDir, { recursive: true, force: true });
}
