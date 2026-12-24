#!/usr/bin/env node
// stage52_docsummerize_ocr_selftest.mjs — Stage 52 (42-J/v1.2.3) kdocs_pdf_docsummerize 真实路径断言
// 覆盖（stage47/48 实机 UI「全文总结」同一网关分支，与 stage50_ocr_selftest [4/5] 的
// /office/v5/ai/insights/summarizer/summarize 路径互补）：
//   [1/4] 扫描 PDF 隔离上传 → 本地 OCR（pdf_ocr.log byOcr:true / textLen>0 / pages 一致）
//   [2/4] POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize
//         （无 inlineText，stream:false）→ 响应含本地模型摘要，且 OCR 正文进入 prompt
//   [3/4] gateway_model_calls.jsonl 新增 kdocs_pdf_docsummerize 行（ok=true / degraded=false / replyLen>0）
//   [4/4] DSH_PDF_LOCAL_OCR=0 隔离对照：上传 byOcr:false / textLen:0，docsummerize prompt 无 OCR 正文（降级语义）
// 全程隔离环境变量（DSH_GATEWAY_CONFIG / DSH_PDF_UPLOAD_DIR / DSH_PDF_OCR_LOG / DSH_WPS_REQ_LOG /
// DSH_MODEL_CALL_LOG / DSH_HOOK_DIR），不触碰正式配置与日志；自建夹具 PDF（无文字层），不依赖 stage51_fixtures。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NODE = process.execPath;
const GATEWAY_SCRIPT = join(ROOT, "gateway", "server.mjs");
const MARKER = "DSH52DOC LocalRoute2026";
const execFileAsync = (cmd, args, opts) => new Promise((resolve, reject) => {
  execFile(cmd, args, opts, (err, stdout, stderr) => {
    if (err) { err.stderr = stderr; reject(err); } else resolve({ stdout, stderr });
  });
});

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
  const state = { calls: 0, lastMessages: null, lastPath: "" };
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        state.calls++;
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        state.lastMessages = body.messages || [];
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock-s52-docsummerize",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "已基于 kdocs_pdf_docsummerize 路径与扫描件 OCR 正文完成总结。" }, finish_reason: "stop" }]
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

async function startGateway(env) {
  const gwPort = await getFreePort();
  const cfgPath = env.DSH_GATEWAY_CONFIG;
  await writeFile(cfgPath, JSON.stringify({
    host: "127.0.0.1",
    port: gwPort,
    suite: "wps",
    allowWrite: true,
    model: { provider: "openai-compatible", baseUrl: env.__MOCK_BASE__, apiKey: "sk-test-s52", name: "mock-s52-local", temperature: 0.2 },
    modelProfiles: {
      api: { label: "Mock S52", provider: "openai-compatible", baseUrl: env.__MOCK_BASE__, apiKey: "sk-test-s52", name: "mock-s52-local", temperature: 0.2 }
    }
  }, null, 2), "utf8");
  const child = spawn(NODE, [GATEWAY_SCRIPT], {
    cwd: ROOT,
    env: { ...process.env, ...env, GATEWAY_PORT: String(gwPort) },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", (d) => process.stderr.write("[gw-err] " + d));
  const url = `http://127.0.0.1:${gwPort}`;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return { child, url };
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`gateway did not become healthy at ${url}`);
}

async function waitForLogLine(logPath, needle, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await readFile(logPath, "utf8");
      const hit = raw.split(/\r?\n/).find((l) => l.includes(needle));
      if (hit) return JSON.parse(hit);
    } catch { /* file may not exist yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`log line containing ${needle} not found in ${logPath}`);
}

function pickPy() {
  const candidates = [
    ...(process.env.DSH_PDF_OCR_PYTHON ? [process.env.DSH_PDF_OCR_PYTHON] : []),
    join(ROOT, "runtime", "static-python", "python.exe"),
    join(ROOT, "runtime", "python", "python.exe")
  ].filter((p) => p && existsSync(p));
  assert.ok(candidates.length > 0, "portable python for pymupdf must exist");
  return candidates[0];
}

async function buildScannedPdfFixture(tmpDir) {
  const pngPath = join(tmpDir, "s52-scan-page.png");
  const pdfPath = join(tmpDir, "s52-scan-doc.pdf");
  const psFixture = [
    "Add-Type -AssemblyName System.Drawing",
    "$bmp = New-Object System.Drawing.Bitmap(820, 420)",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.Clear([System.Drawing.Color]::White)",
    "$font = New-Object System.Drawing.Font('Microsoft YaHei', 15)",
    `$g.DrawString('${MARKER}', $font, [System.Drawing.Brushes]::Black, 15, 30)`,
    "$g.DrawString('第二行：全文总结走 kdocs_pdf_docsummerize 真实路径。', $font, [System.Drawing.Brushes]::Black, 15, 110)",
    "$g.Dispose()",
    `$bmp.Save('${pngPath.replace(/\\/g, "\\\\")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$bmp.Dispose()"
  ].join("\r\n");
  const psPath = join(tmpDir, "make-s52-fixture.ps1");
  await writeFile(psPath, "\uFEFF" + psFixture, "utf8");
  await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", psPath], { timeout: 30000, windowsHide: true });
  assert.ok(existsSync(pngPath), "fixture png must exist");
  const pyCode = [
    "import sys",
    "import pymupdf",
    "doc = pymupdf.open()",
    "page = doc.new_page(width=612, height=792)",
    "page.insert_image(page.rect, filename=sys.argv[1])",
    "doc.save(sys.argv[2])",
    "print(doc.page_count)"
  ].join("\n");
  const pyRes = await execFileAsync(pickPy(), ["-c", pyCode, pngPath, pdfPath], { timeout: 30000, windowsHide: true });
  assert.ok(existsSync(pdfPath), "fixture scanned pdf must exist");
  assert.equal(parseInt(String(pyRes.stdout).trim(), 10), 1, "fixture pdf page count");
  return pdfPath;
}

async function main() {
  const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage52-doc-"));
  const pdfPath = await buildScannedPdfFixture(tmpDir);
  const pdfBytes = await readFile(pdfPath);
  const mock = await startMockUpstream();
  let gw = null;

  try {
    /* ---------- 实例 A：默认（OCR 开启） ---------- */
    const hookDirA = join(tmpDir, "hookA");
    const envA = {
      DSH_GATEWAY_CONFIG: join(tmpDir, "configA.json"),
      DSH_WPS_REQ_LOG: join(tmpDir, "wps_requests_A.jsonl"),
      DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls_A.jsonl"),
      DSH_HOOK_DIR: hookDirA,
      DSH_PDF_UPLOAD_DIR: join(tmpDir, "uploadsA"),
      DSH_PDF_OCR_LOG: join(hookDirA, "pdf_ocr.log"),
      __MOCK_BASE__: mock.baseUrl
    };
    gw = await startGateway(envA);

    // [1/4] 扫描 PDF 上传 → 本地 OCR
    const r1 = await fetch(`${gw.url}/local/pdf-upload/stage52-scan-1p`, {
      method: "PUT",
      headers: { "content-type": "application/pdf" },
      body: pdfBytes
    });
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.code, 0);
    assert.equal(j1.file_key, "stage52-scan-1p");
    const log1 = await waitForLogLine(envA.DSH_PDF_OCR_LOG, '"key":"stage52-scan-1p"');
    assert.equal(log1.kind, "pdf");
    assert.equal(log1.byOcr, true, "scanned pdf must be OCR'd on default gateway");
    assert.ok(log1.textLen > 0, "OCR must produce text");
    assert.ok(Array.isArray(log1.pages) && log1.pages.length === 1, "pages must match fixture page count");
    console.log(`[1/4] scanned pdf upload + local OCR OK (textLen=${log1.textLen} pages=${JSON.stringify(log1.pages)} elapsedMs=${log1.elapsedMs})`);

    // [2/4] kdocs_pdf_docsummerize 真实路径（无 inlineText，stream:false）
    const r2 = await fetch(`${gw.url}/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-component": "pdf" },
      body: JSON.stringify({ session_info: { session_id: "s52-doc", message: { content: "" } }, stream: false })
    });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.code, 0, "docsummerize envelope code");
    assert.equal(j2?.data?.stream_status, "done", "docsummerize stream_status done");
    const reply = String(j2?.data?.message_data?.content?.full || "");
    assert.ok(reply.includes("kdocs_pdf_docsummerize"), "reply must come from local model (mock marker)");
    const userMsg = mock.state.lastMessages?.find((m) => m.role === "user")?.content || "";
    assert.ok(userMsg.toLowerCase().includes("localroute2026"), "OCR text must reach the docsummerize prompt via getLatestUploadedPdfText()");
    assert.ok(userMsg.includes("PDF 文档正文内容"), "uploaded text must be attached as document body");
    console.log(`[2/4] kdocs_pdf_docsummerize compose path OK (replyLen=${reply.length} promptHasOcr=true)`);

    // [3/4] gateway_model_calls.jsonl 证据行
    const modelLine = await waitForLogLine(envA.DSH_MODEL_CALL_LOG, "kdocs_pdf_docsummerize");
    assert.equal(modelLine.ok, true, "model call ok");
    assert.equal(modelLine.degraded, false, "model call not degraded");
    assert.ok(Number(modelLine.replyLen) > 0, "replyLen positive");
    assert.equal(modelLine.path, "/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize", "model call path is the real UI path");
    console.log(`[3/4] gateway_model_calls.jsonl evidence OK (${modelLine.path} ms=${modelLine.ms} replyLen=${modelLine.replyLen})`);

    await gw.child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    gw = null;

    /* ---------- 实例 B：DSH_PDF_LOCAL_OCR=0 回退对照 ---------- */
    const hookDirB = join(tmpDir, "hookB");
    const envB = {
      DSH_GATEWAY_CONFIG: join(tmpDir, "configB.json"),
      DSH_WPS_REQ_LOG: join(tmpDir, "wps_requests_B.jsonl"),
      DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls_B.jsonl"),
      DSH_HOOK_DIR: hookDirB,
      DSH_PDF_UPLOAD_DIR: join(tmpDir, "uploadsB"),
      DSH_PDF_OCR_LOG: join(hookDirB, "pdf_ocr.log"),
      DSH_PDF_LOCAL_OCR: "0",
      __MOCK_BASE__: mock.baseUrl
    };
    mock.state.calls = 0;
    mock.state.lastMessages = null;
    gw = await startGateway(envB);

    const r3 = await fetch(`${gw.url}/local/pdf-upload/stage52-ocroff-1p`, {
      method: "PUT",
      headers: { "content-type": "application/pdf" },
      body: pdfBytes
    });
    assert.equal(r3.status, 200);
    const log2 = await waitForLogLine(envB.DSH_PDF_OCR_LOG, '"key":"stage52-ocroff-1p"');
    assert.equal(log2.byOcr, false, "OCR-off: byOcr must be false");
    assert.equal(log2.textLen, 0, "OCR-off: textLen must be 0");

    const r4 = await fetch(`${gw.url}/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-component": "pdf" },
      body: JSON.stringify({ session_info: { session_id: "s52-doc-ocroff", message: { content: "" } }, stream: false })
    });
    assert.equal(r4.status, 200);
    const j4 = await r4.json();
    assert.equal(j4.code, 0);
    const replyOff = String(j4?.data?.message_data?.content?.full || "");
    const userMsgOff = mock.state.lastMessages?.find((m) => m.role === "user")?.content || "";
    assert.ok(!userMsgOff.toLowerCase().includes("localroute2026"), "OCR-off: docsummerize prompt must NOT contain OCR text");
    assert.ok(!userMsgOff.includes("PDF 文档正文内容"), "OCR-off: no document body attached (fallback semantics)");
    console.log(`[4/4] DSH_PDF_LOCAL_OCR=0 fallback OK (byOcr=false textLen=0 promptHasOcr=false replyLen=${replyOff.length})`);

    console.log("ALL 4/4 STAGE52 DOC-SUMMERIZE OCR SELFTESTS PASSED");
  } finally {
    if (gw) { try { gw.child.kill("SIGTERM"); } catch { /* ignore */ } }
    await new Promise((r) => mock.server.close(r));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("STAGE52 DOC-SUMMERIZE OCR SELFTEST FAILED:", err);
  process.exit(1);
});
