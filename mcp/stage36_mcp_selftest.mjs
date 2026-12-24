#!/usr/bin/env node
// stage36_mcp_selftest.mjs — Step 3 独立 MCP 端到端自测（全隔离，不污染正式配置/日志/用户文档）
// 用法：.\runtime\node.exe mcp\stage36_mcp_selftest.mjs
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NODE = process.execPath;
const GATEWAY_SCRIPT = join(ROOT, "gateway", "server.mjs");
const MCP_SCRIPT = join(ROOT, "mcp", "wps-ai-mcp.mjs");

const EXPECTED_TOOLS = [
  "wps_ai_status",
  "wps_ai_settings",
  "wps_ai_models",
  "wps_ai_chat",
  "lingxi_chat",
  "lingxi_models",
  "lingxi_balance",
  "api_chat",
  "wps_doc_status",
  "wps_doc_read",
  "wps_doc_write",
  "wps_sheet_ops",
  "wps_ppt_ops",
  "wps_doc_export_pdf",
  "wps_doc_command"
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function startMockUpstream() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          object: "list",
          data: [
            { id: "mock-model-alpha", object: "model" },
            { id: "mock-model-beta", object: "model" }
          ]
        }));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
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

class McpClient {
  constructor(gatewayUrl) {
    this.child = spawn(NODE, [MCP_SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, WPS_AI_GATEWAY: gatewayUrl },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.nonJsonStdout = [];
    this.child.stderr.on("data", (chunk) => { this.stderr += chunk.toString("utf8"); });
    const rl = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        this.nonJsonStdout.push(trimmed);
        return;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    });
    this.child.on("exit", (code) => {
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`MCP process exited early with code ${code}`));
        this.pending.delete(id);
      }
    });
  }

  request(method, params = {}, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async callTool(name, args = {}, timeoutMs = 60000) {
    const resp = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    assert.ok(!resp.error, `tools/call ${name} JSON-RPC error: ${JSON.stringify(resp.error)}`);
    const text = resp.result?.content?.[0]?.text ?? "";
    return { isError: Boolean(resp.result?.isError), text, raw: resp.result };
  }

  async close() {
    if (this.child.exitCode !== null) return;
    this.child.stdin.end();
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { this.child.kill(); } catch {}
        resolve();
      }, 3000);
      this.child.once("exit", () => { clearTimeout(t); resolve(); });
    });
  }
}

async function main() {
  const tempDir = await mkdtemp(join(os.tmpdir(), "dsh-stage36-mcp-"));
  const tempConfigPath = join(tempDir, "config.json");
  const tempHookDir = join(tempDir, "hook");
  const tempReqLog = join(tempDir, "wps_requests.jsonl");
  const tempDiagLog = join(tempDir, "diag13.jsonl");
  const tempDocx = join(tempDir, "stage36_temp_doc.docx");
  const tempPdf = join(tempDir, "stage36_temp_doc.pdf");

  const INITIAL_SECRET = "sk-stage36-initial-secret-1111";
  const UPDATED_SECRET = "sk-stage36-updated-secret-9999";

  const mock = await startMockUpstream();
  const gwPort = await getFreePort();
  const deadPort = await getFreePort();
  const gwUrl = `http://127.0.0.1:${gwPort}`;

  let gwProc = null;
  let mcpOnline = null;
  let mcpOffline = null;
  let docOpened = false;

  try {
    // 1. 准备隔离临时配置并启动临时网关
    const initialConfig = {
      host: "127.0.0.1",
      port: gwPort,
      suite: "wps",
      allowWrite: true,
      model: {
        provider: "openai-compatible",
        baseUrl: mock.baseUrl,
        apiKey: INITIAL_SECRET,
        name: "mock-model-alpha",
        temperature: 0.2
      },
      modelProfiles: {
        api: {
          label: "Stage36 Mock API",
          provider: "openai-compatible",
          baseUrl: mock.baseUrl,
          apiKey: INITIAL_SECRET,
          name: "mock-model-alpha",
          temperature: 0.2
        }
      }
    };
    await writeFile(tempConfigPath, JSON.stringify(initialConfig, null, 2), "utf8");

    gwProc = spawn(NODE, [GATEWAY_SCRIPT], {
      cwd: ROOT,
      env: {
        ...process.env,
        DSH_GATEWAY_CONFIG: tempConfigPath,
        GATEWAY_PORT: String(gwPort),
        DSH_HOOK_DIR: tempHookDir,
        DSH_WPS_REQ_LOG: tempReqLog,
        DSH_DIAG13_LOG: tempDiagLog
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    let gwErr = "";
    gwProc.stderr.on("data", (c) => { gwErr += c.toString("utf8"); });

    const health = await waitForHealth(gwUrl);
    assert.equal(health.ok, true);
    console.log(`[1/6] Isolated gateway healthy on ${gwUrl}`);

    // 2. 启动干净 MCP 客户端：initialize -> notifications/initialized -> ping -> tools/list
    mcpOnline = new McpClient(gwUrl);
    const initResp = await mcpOnline.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "stage36-selftest", version: "1.0.0" }
    });
    assert.equal(initResp.result?.serverInfo?.name, "wps-ai-mcp");
    assert.equal(initResp.result?.serverInfo?.version, "0.2.0");
    mcpOnline.notify("notifications/initialized");
    const pingResp = await mcpOnline.request("ping");
    assert.deepEqual(pingResp.result, {});

    const listResp = await mcpOnline.request("tools/list");
    const tools = listResp.result?.tools || [];
    const names = tools.map((t) => t.name);
    for (const expected of EXPECTED_TOOLS) {
      assert.ok(names.includes(expected), `missing tool: ${expected}`);
    }
    for (const t of tools) {
      assert.equal(t.inputSchema?.type, "object", `invalid schema type for ${t.name}`);
      assert.equal(typeof t.inputSchema?.properties, "object", `missing schema properties for ${t.name}`);
      assert.ok(typeof t.description === "string" && t.description.length > 10, `short description for ${t.name}`);
    }
    console.log(`[2/6] initialize (v${initResp.result.serverInfo.version}) + ping + tools/list (${tools.length} tools) OK`);

    // 3. 测试 wps_ai_status / wps_ai_settings (get/update/test) / wps_ai_models + 绝不泄露明文 Key
    const statusCall = await mcpOnline.callTool("wps_ai_status");
    assert.equal(statusCall.isError, false, statusCall.text);
    const statusJson = JSON.parse(statusCall.text);
    assert.equal(statusJson.health?.ok, true);
    assert.ok(!statusCall.text.includes(INITIAL_SECRET), "wps_ai_status leaked initial apiKey!");

    const cfgGet1 = await mcpOnline.callTool("wps_ai_settings", { action: "get" });
    assert.equal(cfgGet1.isError, false, cfgGet1.text);
    assert.ok(!cfgGet1.text.includes(INITIAL_SECRET), "wps_ai_settings(get) leaked initial apiKey!");
    const cfgGet1Json = JSON.parse(cfgGet1.text);
    assert.equal(cfgGet1Json.profiles?.api?.name, "mock-model-alpha");
    assert.equal(cfgGet1Json.profiles?.api?.hasApiKey, true);
    assert.ok(cfgGet1Json.mcpConfig?.mcpServers?.["wps-ai"], "mcpConfig missing");

    const cfgUpd = await mcpOnline.callTool("wps_ai_settings", {
      action: "update",
      profile: "api",
      name: "mock-model-beta",
      temperature: 0.45,
      label: "Stage36 Updated API",
      apiKey: UPDATED_SECRET
    });
    assert.equal(cfgUpd.isError, false, cfgUpd.text);
    assert.ok(!cfgUpd.text.includes(INITIAL_SECRET), "wps_ai_settings(update) leaked initial apiKey!");
    assert.ok(!cfgUpd.text.includes(UPDATED_SECRET), "wps_ai_settings(update) leaked updated apiKey!");
    const cfgUpdJson = JSON.parse(cfgUpd.text);
    assert.equal(cfgUpdJson.saved, true);
    assert.equal(cfgUpdJson.profiles?.api?.name, "mock-model-beta");
    assert.equal(cfgUpdJson.profiles?.api?.temperature, 0.45);
    assert.equal(cfgUpdJson.profiles?.api?.apiKeyMasked, "sk-***9999");

    const cfgTest = await mcpOnline.callTool("wps_ai_settings", {
      action: "test",
      profile: "api",
      apiKey: UPDATED_SECRET
    });
    assert.equal(cfgTest.isError, false, cfgTest.text);
    assert.ok(!cfgTest.text.includes(UPDATED_SECRET), "wps_ai_settings(test) leaked apiKey!");
    const cfgTestJson = JSON.parse(cfgTest.text);
    assert.equal(cfgTestJson.ok, true);
    assert.deepEqual(cfgTestJson.models, ["mock-model-alpha", "mock-model-beta"]);

    const modelsCall = await mcpOnline.callTool("wps_ai_models", { fetchUpstream: true });
    assert.equal(modelsCall.isError, false, modelsCall.text);
    assert.ok(!modelsCall.text.includes(UPDATED_SECRET), "wps_ai_models leaked apiKey!");
    const modelsJson = JSON.parse(modelsCall.text);
    assert.equal(modelsJson.profiles?.api?.name, "mock-model-beta");
    assert.deepEqual(modelsJson.upstream?.models, ["mock-model-alpha", "mock-model-beta"]);

    // 参数校验检查
    const badPdf = await mcpOnline.callTool("wps_doc_export_pdf", { outputPath: "relative.txt" });
    assert.equal(badPdf.isError, true);
    assert.match(badPdf.text, /绝对路径/);

    console.log("[3/6] wps_ai_status + wps_ai_settings (get/update/test, zero plaintext key) + wps_ai_models OK");

    // 4. 离线网关体验验证（指向空端口）
    mcpOffline = new McpClient(`http://127.0.0.1:${deadPort}`);
    const offInit = await mcpOffline.request("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(offInit.result?.serverInfo?.version, "0.2.0");
    const offStatus = await mcpOffline.callTool("wps_ai_status");
    assert.equal(offStatus.isError, true);
    assert.match(offStatus.text, /无法连接本地网关/);
    assert.match(offStatus.text, /start-hook\.bat start/);
    const offSettings = await mcpOffline.callTool("wps_ai_settings", { action: "get" });
    assert.equal(offSettings.isError, true);
    assert.match(offSettings.text, /无法连接本地网关/);
    // 进程仍存活可响应 ping
    const offPing = await mcpOffline.request("ping");
    assert.deepEqual(offPing.result, {});
    console.log(`[4/6] Offline gateway friendly error verified (no crash): ${offStatus.text}`);

    // 5. 真实文档操作验证（静默打开独立临时文档，绝不修改用户原有文档）
    const docStatus = await mcpOnline.callTool("wps_doc_status");
    assert.equal(docStatus.isError, false, docStatus.text);
    const docStatusJson = JSON.parse(docStatus.text);
    assert.equal(docStatusJson.ok, true);

    const openTemp = await mcpOnline.callTool("wps_doc_command", {
      command: "open",
      args: { app: "word", path: tempDocx, silent: true }
    }, 60000);
    assert.equal(openTemp.isError, false, openTemp.text);
    docOpened = true;

    const writeAppend = await mcpOnline.callTool("wps_doc_write", {
      mode: "append",
      doc: tempDocx,
      text: "Stage36 MCP 自测标题\n这是一段通过 wps_doc_write 写入的隔离临时文本（TOKEN_OLD）。"
    }, 60000);
    assert.equal(writeAppend.isError, false, writeAppend.text);

    const writeReplace = await mcpOnline.callTool("wps_doc_write", {
      mode: "replace",
      doc: tempDocx,
      find: "TOKEN_OLD",
      replace: "TOKEN_VERIFIED"
    }, 60000);
    assert.equal(writeReplace.isError, false, writeReplace.text);

    const readBack = await mcpOnline.callTool("wps_doc_read", {
      app: "wps",
      doc: tempDocx,
      full: true
    }, 60000);
    assert.equal(readBack.isError, false, readBack.text);
    assert.ok(readBack.text.includes("Stage36 MCP 自测标题"), "read back missing title");
    assert.ok(readBack.text.includes("TOKEN_VERIFIED"), "read back missing replaced token");
    assert.ok(!readBack.text.includes("TOKEN_OLD"), "read back still contains old token");

    const exportPdf = await mcpOnline.callTool("wps_doc_export_pdf", {
      app: "wps",
      doc: tempDocx,
      outputPath: tempPdf
    }, 120000);
    assert.equal(exportPdf.isError, false, exportPdf.text);
    const pdfStat = await stat(tempPdf);
    assert.ok(pdfStat.size > 500, `PDF file too small: ${pdfStat.size}`);
    const pdfHeader = (await readFile(tempPdf)).subarray(0, 5).toString("ascii");
    assert.equal(pdfHeader, "%PDF-", `invalid PDF header: ${pdfHeader}`);

    console.log(`[5/6] Real WPS doc lifecycle OK: status -> open(silent) -> write(append+replace) -> read -> export_pdf (${pdfStat.size} bytes, header=${pdfHeader})`);

    // 6. 校验 stdout 纯净性（无任何非 JSON-RPC 杂输出）
    assert.equal(mcpOnline.nonJsonStdout.length, 0, `unexpected stdout: ${mcpOnline.nonJsonStdout.join("; ")}`);
    assert.equal(mcpOffline.nonJsonStdout.length, 0, `unexpected offline stdout: ${mcpOffline.nonJsonStdout.join("; ")}`);
    if (gwErr.trim()) {
      console.error("[gateway stderr note]", gwErr.trim());
    }
    console.log("[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!");
  } finally {
    if (docOpened && mcpOnline) {
      try {
        await mcpOnline.callTool("wps_doc_command", {
          command: "close",
          args: { app: "word", doc: tempDocx, save: false }
        }, 15000);
      } catch { /* ignore */ }
      try {
        await mcpOnline.callTool("wps_doc_command", { command: "settle", args: {} }, 15000);
      } catch { /* ignore */ }
    }
    await mcpOnline?.close().catch(() => {});
    await mcpOffline?.close().catch(() => {});
    if (gwProc && gwProc.exitCode === null) {
      gwProc.kill();
      await new Promise((r) => setTimeout(r, 400));
    }
    await new Promise((r) => mock.server.close(r));
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("SELFTEST FAILED:", err && err.stack ? err.stack : err);
  process.exit(1);
});
