#!/usr/bin/env node
// stage53_extfile_upload_selftest.mjs — Stage 53 (42-K/v1.2.4) /office/v5/ai/ext/file/* 本地上传协议断言
// 覆盖（对应 hook\stage50_acceptance.md §十 stage52 定位的扫描件 ext/file 分片循环卡点）：
//   [1/6] POST /office/v5/ai/ext/file/uploads → data.upload_id + data.chunk_size(4MB)
//   [2/6] parts(1..N, base64 分片) → complete → data.upload_file_id；pdf_ocr.log 新增
//         kind:"ext-upload" 行 byOcr:true / textLen>0
//   [3/6] POST kdocs_pdf_docsummerize（body 带 upload_file_id）→ 本地模型 prompt 含 OCR 正文；
//         gateway_model_calls.jsonl 新增 ok:true 行
//   [4/6] 日志聚合：同一 upload_id 连发 100 次 parts → wps_requests 日志中 parts 相关行 ≤2 条
//         （aggregated 摘要，DSH_PARTS_AGG_WINDOW_MS 缩短窗口加速自测）
//   [5/6] DSH_PDF_LOCAL_OCR=0 隔离对照：complete 后 byOcr:false / textLen:0
//   [6/6] DSH_PDF_EXT_UPLOAD=0 隔离对照：uploads 返回旧 degraded 兜底
// 全程隔离环境变量，自建无文字层扫描 PDF 夹具，不依赖 stage51_fixtures。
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
const MARKER = "DSH53EXT LocalRoute2026";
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
          id: "chatcmpl-mock-s53-extfile",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "已基于 ext/file 本地上传 OCR 正文完成总结。" }, finish_reason: "stop" }]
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
    model: { provider: "openai-compatible", baseUrl: env.__MOCK_BASE__, apiKey: "sk-test-s53", name: "mock-s53-local", temperature: 0.2 },
    modelProfiles: {
      api: { label: "Mock S53", provider: "openai-compatible", baseUrl: env.__MOCK_BASE__, apiKey: "sk-test-s53", name: "mock-s53-local", temperature: 0.2 }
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

async function waitForLogLine(logPath, needle, timeoutMs = 30000) {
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
  const pngPath = join(tmpDir, "s53-scan-page.png");
  const pdfPath = join(tmpDir, "s53-scan-doc.pdf");
  const psFixture = [
    "Add-Type -AssemblyName System.Drawing",
    "$bmp = New-Object System.Drawing.Bitmap(820, 420)",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.Clear([System.Drawing.Color]::White)",
    "$font = New-Object System.Drawing.Font('Microsoft YaHei', 15)",
    `$g.DrawString('${MARKER}', $font, [System.Drawing.Brushes]::Black, 15, 30)`,
    "$g.DrawString('第二行：扫描件 ext/file 上传协议本地实现。', $font, [System.Drawing.Brushes]::Black, 15, 110)",
    "$g.Dispose()",
    `$bmp.Save('${pngPath.replace(/\\/g, "\\\\")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$bmp.Dispose()"
  ].join("\r\n");
  const psPath = join(tmpDir, "make-s53-fixture.ps1");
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

/** 按 32KB 分片把 Buffer 切成 base64 parts 列表 */
function splitIntoParts(buf, chunkBytes = 32 * 1024) {
  const parts = [];
  for (let off = 0; off < buf.length; off += chunkBytes) {
    parts.push(buf.subarray(off, Math.min(off + chunkBytes, buf.length)).toString("base64"));
  }
  return parts;
}

async function sendExtUpload(gw, fileName) {
  return fetch(`${gw.url}/office/v5/ai/ext/file/uploads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ext: "pdf", file_name: fileName, size: 0, md5: "selftest", file_attributes: { source_file_ext: "pdf", source_file_component: "wps_pdf" } })
  });
}

async function sendExtParts(gw, uploadId, parts) {
  let n = 0;
  for (const b64 of parts) {
    n++;
    const r = await fetch(`${gw.url}/office/v5/ai/ext/file/uploads/parts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ upload_id: uploadId, chunk_number: n, data: b64 })
    });
    assert.equal(r.status, 200, `parts #${n} status`);
  }
  return n;
}

async function sendExtComplete(gw, uploadId) {
  return fetch(`${gw.url}/office/v5/ai/ext/file/uploads/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ upload_id: uploadId })
  });
}

async function main() {
  const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage53-ext-"));
  const pdfPath = await buildScannedPdfFixture(tmpDir);
  const pdfBytes = await readFile(pdfPath);
  const mock = await startMockUpstream();
  let gw = null;

  try {
    /* ---------- 实例 A：默认（ext 协议 + OCR 开启） ---------- */
    const hookDirA = join(tmpDir, "hookA");
    const envA = {
      DSH_GATEWAY_CONFIG: join(tmpDir, "configA.json"),
      DSH_WPS_REQ_LOG: join(tmpDir, "wps_requests_A.jsonl"),
      DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls_A.jsonl"),
      DSH_HOOK_DIR: hookDirA,
      DSH_PDF_UPLOAD_DIR: join(tmpDir, "uploadsA"),
      DSH_PDF_OCR_LOG: join(hookDirA, "pdf_ocr.log"),
      DSH_PARTS_AGG_WINDOW_MS: "1200",
      __MOCK_BASE__: mock.baseUrl
    };
    gw = await startGateway(envA);

    // [1/6] uploads → upload_id + chunk_size
    const r1 = await sendExtUpload(gw, "s53-scan-doc");
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.code, 0, "uploads envelope code");
    assert.equal(j1.result, "success");
    assert.ok(j1?.data?.upload_id, "uploads must return data.upload_id");
    assert.equal(j1?.data?.chunk_size, 4194304, "uploads must advertise 4MB chunk_size");
    assert.equal(j1?.data?.upload_file_id, undefined, "must NOT return upload_file_id (client must upload parts)");
    const uploadId = j1.data.upload_id;
    console.log(`[1/6] ext/file uploads OK (upload_id=${uploadId} chunk_size=${j1.data.chunk_size})`);

    // [2/6] parts → complete → upload_file_id + ocr log
    const parts = splitIntoParts(pdfBytes);
    const sent = await sendExtParts(gw, uploadId, parts);
    assert.ok(sent >= 1, "at least one part sent");
    const r2 = await sendExtComplete(gw, uploadId);
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.code, 0, "complete envelope code");
    assert.ok(j2?.data?.upload_file_id, "complete must return data.upload_file_id");
    assert.ok(j2?.data?.file_id, "complete must return data.file_id");
    const fileId = j2.data.upload_file_id;
    const ocrLine = await waitForLogLine(envA.DSH_PDF_OCR_LOG, '"kind":"ext-upload"');
    assert.equal(ocrLine.byOcr, true, "ext-upload scanned pdf must be OCR'd");
    assert.ok(ocrLine.textLen > 0, "ext-upload OCR must produce text");
    assert.equal(ocrLine.file_id, fileId, "ocr log line must reference the returned file_id");
    assert.ok(Array.isArray(ocrLine.pages) && ocrLine.pages.length === 1, "pages must match fixture page count");
    console.log(`[2/6] parts(${sent})+complete OK (file_id=${fileId} textLen=${ocrLine.textLen} byOcr=true elapsedMs=${ocrLine.elapsedMs})`);

    // [3/6] docsummerize with upload_file_id → prompt contains OCR text
    const r3 = await fetch(`${gw.url}/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-component": "pdf" },
      body: JSON.stringify({ session_info: { session_id: "s53-ext", message: { content: "" } }, upload_file_id: fileId, stream: false })
    });
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.code, 0, "docsummerize envelope code");
    const reply = String(j3?.data?.message_data?.content?.full || "");
    assert.ok(reply.length > 0, "docsummerize must reply");
    const userMsg = mock.state.lastMessages?.find((m) => m.role === "user")?.content || "";
    assert.ok(userMsg.toLowerCase().includes("localroute2026"), "OCR text must reach the docsummerize prompt via file_id lookup (promptHasOcr=true)");
    const modelLine = await waitForLogLine(envA.DSH_MODEL_CALL_LOG, "kdocs_pdf_docsummerize");
    assert.equal(modelLine.ok, true, "model call ok");
    assert.equal(modelLine.degraded, false, "model call not degraded");
    assert.ok(Number(modelLine.replyLen) > 0, "replyLen positive");
    console.log(`[3/6] docsummerize via file_id OK (path=${modelLine.path} ms=${modelLine.ms} replyLen=${modelLine.replyLen} promptHasOcr=true)`);

    // [4/6] parts 聚合：新 upload，连发 100 次 parts → 日志 ≤2 条
    const r4 = await sendExtUpload(gw, "s53-agg-test");
    const j4 = await r4.json();
    const aggUploadId = j4.data.upload_id;
    const tiny = Buffer.from("DSH53 parts aggregation probe payload").toString("base64");
    for (let i = 1; i <= 100; i++) {
      const rr = await fetch(`${gw.url}/office/v5/ai/ext/file/uploads/parts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ upload_id: aggUploadId, chunk_number: i, data: tiny })
      });
      assert.equal(rr.status, 200);
    }
    await new Promise((r) => setTimeout(r, 2200)); // 等聚合窗口冲刷（窗口 1200ms）
    const reqLogRaw = await readFile(envA.DSH_WPS_REQ_LOG, "utf8");
    const allLines = reqLogRaw.split(/\r?\n/).filter(Boolean);
    const partsLines = allLines.filter((l) => l.includes("uploads/parts"));
    assert.ok(partsLines.length <= 2, `parts must aggregate to <=2 log lines, got ${partsLines.length}`);
    /* 第一个 upload 的 32KB 分片 body 超过 20000 字符截断 → 其摘要 upload_id 记为 unknown（允许）；
     * 目标摘要行按 parts_count===100 定位。 */
    const aggLine = partsLines.map((l) => JSON.parse(l)).find((j) => j.parts_count === 100);
    assert.ok(aggLine, "aggregated line with parts_count=100 must exist");
    assert.equal(aggLine.aggregated, true, "parts log line must be an aggregated summary");
    assert.equal(aggLine.upload_id, aggUploadId, "aggregated line must reference upload_id");
    console.log(`[4/6] parts log aggregation OK (100 parts -> ${partsLines.length} line(s), parts_count=${aggLine.parts_count})`);

    await gw.child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    gw = null;

    /* ---------- 实例 B：DSH_PDF_LOCAL_OCR=0（ext 协议仍开） ---------- */
    const hookDirB = join(tmpDir, "hookB");
    const envB = {
      DSH_GATEWAY_CONFIG: join(tmpDir, "configB.json"),
      DSH_WPS_REQ_LOG: join(tmpDir, "wps_requests_B.jsonl"),
      DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls_B.jsonl"),
      DSH_HOOK_DIR: hookDirB,
      DSH_PDF_UPLOAD_DIR: join(tmpDir, "uploadsB"),
      DSH_PDF_OCR_LOG: join(hookDirB, "pdf_ocr.log"),
      DSH_PDF_LOCAL_OCR: "0",
      DSH_PARTS_AGG_WINDOW_MS: "1200",
      __MOCK_BASE__: mock.baseUrl
    };
    gw = await startGateway(envB);
    const rb1 = await sendExtUpload(gw, "s53-ocroff-doc");
    const jb1 = await rb1.json();
    const upB = jb1.data.upload_id;
    await sendExtParts(gw, upB, splitIntoParts(pdfBytes));
    const rb2 = await sendExtComplete(gw, upB);
    const jb2 = await rb2.json();
    assert.ok(jb2?.data?.upload_file_id, "OCR-off complete must still return upload_file_id");
    const ocrLineB = await waitForLogLine(envB.DSH_PDF_OCR_LOG, '"kind":"ext-upload"');
    assert.equal(ocrLineB.byOcr, false, "OCR-off: byOcr must be false");
    assert.equal(ocrLineB.textLen, 0, "OCR-off: textLen must be 0");
    console.log(`[5/6] DSH_PDF_LOCAL_OCR=0 ext-upload OK (byOcr=false textLen=0)`);
    await gw.child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    gw = null;

    /* ---------- 实例 C：DSH_PDF_EXT_UPLOAD=0（回退旧 degraded 兜底） ---------- */
    const hookDirC = join(tmpDir, "hookC");
    const envC = {
      DSH_GATEWAY_CONFIG: join(tmpDir, "configC.json"),
      DSH_WPS_REQ_LOG: join(tmpDir, "wps_requests_C.jsonl"),
      DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls_C.jsonl"),
      DSH_HOOK_DIR: hookDirC,
      DSH_PDF_UPLOAD_DIR: join(tmpDir, "uploadsC"),
      DSH_PDF_OCR_LOG: join(hookDirC, "pdf_ocr.log"),
      DSH_PDF_EXT_UPLOAD: "0",
      __MOCK_BASE__: mock.baseUrl
    };
    gw = await startGateway(envC);
    const rc1 = await sendExtUpload(gw, "s53-legacy-doc");
    const jc1 = await rc1.json();
    assert.equal(jc1.code, 0, "legacy degraded envelope code");
    assert.equal(jc1?.data?.degraded, true, "EXT_UPLOAD=0 must return legacy degraded envelope");
    assert.ok(!String(jc1?.data?.upload_id || "").startsWith("dsh-ext-"), "legacy degraded upload_id must be the old local-pdf-* stub, not a real dsh-ext-* session");
    assert.equal(jc1?.data?.chunk_size, undefined, "legacy degraded must not advertise chunk_size");
    console.log(`[6/6] DSH_PDF_EXT_UPLOAD=0 legacy degraded fallback OK`);

    console.log("ALL 6/6 STAGE53 EXT-FILE UPLOAD SELFTESTS PASSED");
  } finally {
    if (gw) { try { gw.child.kill("SIGTERM"); } catch { /* ignore */ } }
    await new Promise((r) => mock.server.close(r));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("STAGE53 EXT-FILE UPLOAD SELFTEST FAILED:", err);
  process.exit(1);
});
