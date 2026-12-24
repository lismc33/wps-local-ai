#!/usr/bin/env node
// stage49_condfmt_selftest.mjs — Excel「AI 条件格式」/api/v2/chat/completion 响应契约自测（全隔离，临时端口/Mock 上游）
// 验证（stage49 根因修复）：
//   1. biz_body.biz_info.model_type == "qingqiu_codex"，脚本位于 biz_info.qingqiu_codex.data.excel_js_res.output（并镜像到其余冗余字段）
//   2. 输出为纯 JS：无 ``` 代码围栏、无尾部 Macro(); 调用（客户端 ketaiconditionalformat.dll 0x2e530 会自行追加 "Macro();"）
//   3. 输出为 function Macro() { ... } 包装且 new Function(output + "Macro();") 可编译
//   4. 模型返回 VBA（Sub ... End Sub）时回退确定性 JS：Range("A1:A10") / FormatConditions.Add(1, 5, "50") / Interior.Color = 255（红色 BGR）/ Font.Color = 16777215
// 用法：.\runtime\node.exe gateway\stage49_condfmt_selftest.mjs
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

const MODEL_REPLIES = {
  // 1) model answers valid JS in JSON
  js: JSON.stringify({
    js: 'var rng = Application.ActiveSheet.Range("A1:A10"); var fc = rng.FormatConditions.Add(1, 5, "50"); fc.Interior.Color = 255; fc.Font.Color = 16777215;'
  }),
  // 2) model answers VBA (must be rejected -> deterministic JS fallback)
  vba: 'Sub MarkGreaterThan50Red()\n    Dim rng As Range\n    Set rng = Application.ActiveSheet.Range("A1:A10")\n    rng.FormatConditions.Add Type:=xlCellValue, Operator:=xlGreater, Formula1:="=50"\n    rng.FormatConditions(1).Interior.Color = RGB(255, 0, 0)\nEnd Sub',
  // 3) model answers fenced JS with trailing Macro(); call (must be normalized to pure JS)
  fenced: '```javascript\nfunction Macro() {\n  var rng = Application.ActiveSheet.Range("A1:A10");\n  var fc = rng.FormatConditions.Add(1, 5, "50");\n  fc.Interior.Color = 255;\n  fc.Font.Color = 16777215;\n}\nMacro();\n```'
};

function startMockUpstream() {
  const state = { mode: "js", calls: 0 };
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        state.calls++;
        for await (const _ of req) { /* drain */ }
        const content = MODEL_REPLIES[state.mode] || MODEL_REPLIES.js;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock49",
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
  return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

function assertPureMacroJs(out, label) {
  assert.equal(typeof out, "string", `${label}: output must be string`);
  assert.ok(out.trim().length > 0, `${label}: output must be non-empty`);
  assert.ok(!out.includes("```"), `${label}: output must NOT contain markdown fences`);
  assert.match(out, /\bfunction\s+Macro\s*\(/, `${label}: output must define function Macro()`);
  assert.ok(!/(^|\n)\s*Macro\s*\(\s*\)\s*;?\s*$/.test(out), `${label}: output must NOT end with Macro(); call (client appends it)`);
  assert.ok(!/\b(End Sub|End Function|Dim\s+[A-Za-z_]|xlExpression|ActiveWorkbook)\b/.test(out), `${label}: VBA markers must not leak`);
  // compile-only checks: the output alone and the output + client-appended "Macro();"
  // eslint-disable-next-line no-new-func
  new Function(out);
  // eslint-disable-next-line no-new-func
  new Function(`${out}Macro();`);
}

function assertResponseShape(env, label) {
  assert.equal(env.code, 0, `${label}: envelope code`);
  const d = env.data;
  assert.ok(d && typeof d === "object", `${label}: envelope.data object`);
  const bizInfo = d?.biz_body?.biz_info;
  assert.ok(bizInfo, `${label}: data.biz_body.biz_info exists`);
  assert.equal(bizInfo.model_type, "qingqiu_codex", `${label}: biz_info.model_type`);
  const out = bizInfo?.qingqiu_codex?.data?.excel_js_res?.output;
  assertPureMacroJs(out, label);
  // mirror fields must carry the exact same pure JS
  assert.equal(bizInfo?.excel_js_res?.output, out, `${label}: biz_info.excel_js_res.output mirror`);
  assert.equal(bizInfo?.data?.excel_js_res?.output, out, `${label}: biz_info.data.excel_js_res.output mirror`);
  assert.equal(d?.excel_js_res?.output, out, `${label}: data.excel_js_res.output mirror`);
  assert.equal(d?.qingqiu_codex?.data?.excel_js_res?.output, out, `${label}: data.qingqiu_codex mirror`);
  assert.equal(d?.msg_content, out, `${label}: data.msg_content mirror`);
  return out;
}

async function main() {
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage49-cf-"));
  const cfgPath = join(tmpDir, "config.json");
  const reqLog = join(tmpDir, "wps_requests.jsonl");
  const modelLog = join(tmpDir, "model_calls.jsonl");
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
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-condfmt-model", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock ET", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-condfmt-model", temperature: 0.2 }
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
        DSH_V2_CRYPTO: "0"
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    await waitForHealth(gwUrl);
    console.log(`[1/5] Isolated gateway healthy on ${gwUrl}`);

    const condBody = {
      chat_sess_id: "v2-stage49",
      session_id: "v2-stage49",
      biz_body: {
        biz_symbol: "et_condition",
        function_code: "et_minimax_jan_FORMATCONDITION",
        biz_params: { question: "大于50标红", table_content: "A1:A10=10..100" }
      },
      msg_body: { message: { role: "user", content: "大于50标红" } }
    };

    // 1) valid model JS -> pure Macro-wrapped JS in qingqiu_codex.data.excel_js_res.output
    mock.state.mode = "js";
    const r1 = await postJson(gwUrl, "/api/v2/chat/completion", condBody);
    assert.equal(r1.status, 200);
    const out1 = assertResponseShape(r1.json, "js");
    assert.match(out1, /FormatConditions\.Add\(1,\s*5,\s*"50"\)/);
    assert.match(out1, /Interior\.Color\s*=\s*255/);
    assert.match(out1, /Font\.Color\s*=\s*16777215/);
    console.log("[2/5] valid model JS -> pure `function Macro(){...}` in biz_info.qingqiu_codex.data.excel_js_res.output OK");

    // 2) model VBA -> deterministic fallback JS (red = 255 BGR, white font = 16777215)
    mock.state.mode = "vba";
    const r2 = await postJson(gwUrl, "/api/v2/chat/completion", condBody);
    assert.equal(r2.status, 200);
    const out2 = assertResponseShape(r2.json, "vba-fallback");
    assert.match(out2, /Range\("A1:A10"\)/);
    assert.match(out2, /FormatConditions\.Add\(1,\s*5,\s*"50"\)/);
    assert.match(out2, /Interior\.Color\s*=\s*255/);
    assert.match(out2, /Font\.Color\s*=\s*16777215/);
    assert.ok(!/RGB\(/.test(out2), "vba-fallback: no VBA RGB()");
    console.log("[3/5] model VBA -> deterministic fallback JS (A1:A10, Add(1,5,\"50\"), red=255, font=16777215) OK");

    // 3) model fenced JS with trailing Macro(); -> fences stripped, single trailing call removed
    mock.state.mode = "fenced";
    const r3 = await postJson(gwUrl, "/api/v2/chat/completion", condBody);
    assert.equal(r3.status, 200);
    const out3 = assertResponseShape(r3.json, "fenced-normalize");
    assert.equal((out3.match(/\bfunction\s+Macro\s*\(/g) || []).length, 1, "fenced-normalize: exactly one function Macro");
    assert.match(out3, /FormatConditions\.Add\(1,\s*5,\s*"50"\)/);
    console.log("[4/5] fenced model JS -> fences + trailing Macro(); stripped OK");

    // 4) model call evidence log written (ok=true, no prompt/key leakage)
    const mlog = await readFile(modelLog, "utf8").catch(() => "");
    const lines = mlog.split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const cfCalls = lines.filter((x) => x.path === "/api/v2/chat/completion");
    assert.ok(cfCalls.length >= 3, "model call log should contain >=3 /api/v2/chat/completion entries");
    assert.ok(cfCalls.every((x) => x.ok === true && x.degraded === false), "all model calls ok=true degraded=false");
    const rawLog = JSON.stringify(lines);
    assert.ok(!/sk-test|wps_sid|cookie|messages|prompt/i.test(rawLog), "model call log must not leak secrets/prompt");
    console.log(`[5/5] model call log ok (${cfCalls.length} calls, ok=true, no secrets). ALL 5/5 STAGE49 CONDITIONAL-FORMAT SELFTESTS PASSED`);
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
