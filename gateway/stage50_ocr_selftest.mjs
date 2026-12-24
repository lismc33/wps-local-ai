#!/usr/bin/env node
// stage50_ocr_selftest.mjs — Stage 50 (42-H1/v1.2.2) 扫描件 OCR 自测
// 覆盖：extract-winocr.ps1 直跑、图片上传 OCR、扫描 PDF 逐页栅格化 OCR、
//       OCR 正文进入本地模型、hook\pdf_ocr.log 审计字段与脱敏（无 OCR 全文/无密钥）。
// 用法：.\runtime\node.exe gateway\stage50_ocr_selftest.mjs
// 全程隔离环境变量（DSH_GATEWAY_CONFIG / DSH_PDF_UPLOAD_DIR / DSH_PDF_OCR_LOG / ...），不触碰正式配置与日志。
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
const OCR_SCRIPT = join(ROOT, "gateway", "extract-winocr.ps1");
const MARKER = "DSH5OCR 本地扫描件自测 GatewayRouting2026";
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
  const state = { calls: 0, lastMessages: null };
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
          id: "chatcmpl-mock-s50-ocr",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "已基于扫描件 OCR 正文完成总结。" }, finish_reason: "stop" }]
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

async function waitForHealth(url, timeoutMs = 20000) {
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

async function waitForLogLine(logPath, needle, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await readFile(logPath, "utf8");
      const hit = raw.split(/\r?\n/).find((l) => l.includes(needle));
      if (hit) return JSON.parse(hit);
    } catch { /* file may not exist yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`pdf_ocr.log line containing ${needle} not found in ${logPath}`);
}

async function main() {
  const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage50-ocr-"));
  const cfgPath = join(tmpDir, "config.json");
  const reqLog = join(tmpDir, "wps_requests.jsonl");
  const modelLog = join(tmpDir, "gateway_model_calls.jsonl");
  const hookDir = join(tmpDir, "hook");
  const ocrLog = join(hookDir, "pdf_ocr.log");
  const uploadDir = join(tmpDir, "pdf-uploads");
  const pngPath = join(tmpDir, "scan-page.png");
  const pdfPath = join(tmpDir, "scan-doc.pdf");
  const keyFile = join(tmpDir, "ai-key.pem");

  // [fixture] 用 GDI+ 生成含中英文的文本图（PS 脚本 UTF-8 BOM，PS 5.1 可正确读中文）
  const psFixture = [
    "Add-Type -AssemblyName System.Drawing",
    "$bmp = New-Object System.Drawing.Bitmap(820, 420)",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.Clear([System.Drawing.Color]::White)",
    "$font = New-Object System.Drawing.Font('Microsoft YaHei', 15)",
    `$g.DrawString('${MARKER}', $font, [System.Drawing.Brushes]::Black, 15, 30)`,
    "$g.DrawString('第二行：扫描页正文应当被完整识别并送入本地模型。', $font, [System.Drawing.Brushes]::Black, 15, 110)",
    "$g.DrawString('Third line: local API gateway routing for scanned pages.', $font, [System.Drawing.Brushes]::Black, 15, 190)",
    "$g.Dispose()",
    `$bmp.Save('${pngPath.replace(/\\/g, "\\\\")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$bmp.Dispose()"
  ].join("\r\n");
  await writeFile(`${psFixturePath(tmpDir)}`, "\uFEFF" + psFixture, "utf8");
  await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", psFixturePath(tmpDir)], { timeout: 30000, windowsHide: true });
  assert.ok(existsSync(pngPath), "fixture png must exist");
  assert.ok((await readFile(pngPath)).length > 1000, "fixture png must have bytes");

  // [fixture] 用便携 PyMuPDF 把 PNG 包成无文字层的「扫描版」PDF（仅嵌入图片）
  // 快照内验证（快照不含 runtime\）可设 DSH_PDF_OCR_PYTHON 指向便携 static-python。
  const pyCandidates = [
    ...(process.env.DSH_PDF_OCR_PYTHON ? [process.env.DSH_PDF_OCR_PYTHON] : []),
    join(ROOT, "runtime", "static-python", "python.exe"),
    join(ROOT, "runtime", "python", "python.exe")
  ].filter((p) => p && existsSync(p));
  assert.ok(pyCandidates.length > 0, "portable python for pymupdf must exist");
  const pyCode = [
    "import sys",
    "import pymupdf",
    "doc = pymupdf.open()",
    "page = doc.new_page(width=612, height=792)",
    "page.insert_image(page.rect, filename=sys.argv[1])",
    "doc.save(sys.argv[2])",
    "print(doc.page_count)"
  ].join("\n");
  const pyRes = await execFileAsync(pyCandidates[0], ["-c", pyCode, pngPath, pdfPath], { timeout: 30000, windowsHide: true });
  assert.ok(existsSync(pdfPath), "fixture scanned pdf must exist");
  assert.equal(parseInt(String(pyRes.stdout).trim(), 10), 1, "fixture pdf page count");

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
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test-ocr", name: "mock-ocr-local", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock OCR", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test-ocr", name: "mock-ocr-local", temperature: 0.2 }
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
        DSH_PDF_UPLOAD_DIR: uploadDir,
        DSH_PDF_OCR_LOG: ocrLog
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    await waitForHealth(gwUrl);

    // [1/5] extract-winocr.ps1 直跑：JSON 契约 + 识别成功
    const direct = await execFileAsync("powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", OCR_SCRIPT, "-ImagePath", pngPath],
      { timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
    const directJson = JSON.parse(String(direct.stdout).trim());
    assert.equal(directJson.ok, true, "direct OCR ok flag");
    const directFlat = String(directJson.text || "").toLowerCase().replace(/\s+/g, "");
    assert.ok(directJson.chars > 0 && directFlat.includes("gatewayrouting2026"), "direct OCR must recognize latin marker part");
    assert.ok(directFlat.includes("扫描件"), "direct OCR must recognize CJK part");
    assert.ok(typeof directJson.langUsed === "string" && directJson.langUsed.length > 0, "langUsed must be a non-empty string");
    console.log(`[1/5] extract-winocr.ps1 direct run OK (langUsed=${directJson.langUsed} chars=${directJson.chars})`);

    // [2/5] 图片上传 → /local/pdf-upload → OCR → 审计日志
    const pngBytes = await readFile(pngPath);
    const r1 = await fetch(`${gwUrl}/local/pdf-upload/selftest-ocr-image`, {
      method: "PUT",
      headers: { "content-type": "image/png" },
      body: pngBytes
    });
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.code, 0);
    assert.equal(j1.file_key, "selftest-ocr-image");
    const log1 = await waitForLogLine(ocrLog, '"key":"selftest-ocr-image"');
    assert.equal(log1.kind, "image");
    assert.equal(log1.byOcr, true, "image upload must be OCR'd");
    assert.ok(log1.textLen > 0, "OCR must produce text for fixture image");
    assert.ok(typeof log1.langUsed === "string" && log1.langUsed.length > 0, "log langUsed must be non-empty string");
    assert.ok(Number(log1.elapsedMs) > 0, "log elapsedMs must be positive");
    console.log(`[2/5] image upload OCR OK (textLen=${log1.textLen} langUsed=${log1.langUsed} elapsedMs=${log1.elapsedMs})`);

    // [3/5] 扫描 PDF 上传 → 逐页栅格化 OCR → 审计日志（pages/truncated 字段）
    const pdfBytes = await readFile(pdfPath);
    const r2 = await fetch(`${gwUrl}/local/pdf-upload/selftest-ocr-pdf`, {
      method: "PUT",
      headers: { "content-type": "application/pdf" },
      body: pdfBytes
    });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.code, 0);
    const log2 = await waitForLogLine(ocrLog, '"key":"selftest-ocr-pdf"');
    assert.equal(log2.kind, "pdf");
    assert.equal(log2.byOcr, true, "scanned pdf must be OCR'd");
    assert.ok(log2.textLen > 0, "scanned pdf OCR must produce text");
    assert.ok(Array.isArray(log2.pages) && log2.pages.length >= 1, "log pages must list OCRed pages");
    assert.equal(log2.truncated, false, "single page must not be truncated");
    console.log(`[3/5] scanned pdf OCR OK (textLen=${log2.textLen} pages=${JSON.stringify(log2.pages)} elapsedMs=${log2.elapsedMs})`);

    // [4/5] OCR 正文进入本地模型：docsummerize（无内联文本 → 取最近上传 OCR 正文）
    const r3 = await fetch(`${gwUrl}/office/v5/ai/insights/summarizer/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-component": "pdf" },
      body: JSON.stringify({ session_info: { session_id: "s50-ocr", message: { content: "请总结这篇文档" } }, stream: false })
    });
    assert.equal(r3.status, 200);
    await r3.text();
    assert.equal(mock.state.calls, 1, "OCR text must drive one local model call");
    const userMsg = mock.state.lastMessages?.find((m) => m.role === "user")?.content || "";
    assert.ok(userMsg.includes("GatewayRouting2026"), "OCR text must reach the local model prompt");
    console.log("[4/5] OCR text reached local model prompt OK");

    // [5/5] 审计脱敏：日志不得含 OCR 全文 / 密钥
    const rawLog = await readFile(ocrLog, "utf8");
    assert.ok(!rawLog.includes("GatewayRouting2026"), "log must NEVER contain OCR full text");
    assert.ok(!rawLog.includes("sk-test-ocr"), "log must NEVER contain apiKey");
    assert.ok(!rawLog.toLowerCase().includes("cookie"), "log must NEVER contain cookie");
    console.log("[5/5] pdf_ocr.log redaction OK (no OCR text / no apiKey / no cookie)");
    console.log("ALL 5/5 STAGE50 OCR SELFTESTS PASSED");
  } finally {
    if (gwProc) gwProc.kill("SIGTERM");
    await new Promise((r) => mock.server.close(r));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

function psFixturePath(tmpDir) {
  return join(tmpDir, "make-fixture.ps1");
}

main().catch((err) => {
  console.error("STAGE50 OCR SELFTEST FAILED:", err);
  process.exit(1);
});
