#!/usr/bin/env node
// stage40_pdf_selftest.mjs — Step 5C PDF 组件 AI 路由全隔离自测（临时配置/端口/Mock 上游，零污染）
// 用法：.\runtime\node.exe gateway\stage40_pdf_selftest.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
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
        let content = "Mock PDF AI 回复";
        if (sys.includes("问题推荐助手")) {
          content = JSON.stringify([
            "这篇 PDF 提到的核心架构是什么？",
            "本地网关如何保证隐私与零污染？",
            "多组件接管包含哪些办公套件？"
          ]);
        } else if (sys.includes("专业翻译助手")) {
          content = "本地模型网关支持在离线与私有化环境下完成 WPS AI 的透明接管。";
        } else if (sys.includes("文档总结助手")) {
          content = "核心摘要：1. 方案 A 保持原生 UI；2. 网关统一复用本地 OpenAI 兼容模型；3. 卸载即回退官方。";
        } else if (sys.includes("校对与检索助手")) {
          content = "已定位到与「本地模型」相关的段落：第 2 节描述了网关路由与 V5 加密信封。";
        } else if (sys.includes("目录书签提取助手")) {
          content = "1. 架构概述\n1.1 域名改写\n2. 网关路由\n3. 验收标准";
        } else if (sys.includes("阅读与理解助手")) {
          content = "根据提供的 PDF 文本，第 3 页的核心结论是：通过本地网关替换模型推理层，实现换脑不换脸。";
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock-pdf",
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

async function reqRaw(baseUrl, path, { method = "POST", body = undefined, headers = {} } = {}) {
  const init = {
    method,
    headers: { "x-client-component": "pdf", ...headers }
  };
  if (body !== undefined) {
    if (typeof body === "string") {
      init.body = body;
    } else {
      init.headers["content-type"] = init.headers["content-type"] || "application/json";
      init.body = JSON.stringify(body);
    }
  }
  const r = await fetch(baseUrl + path, init);
  const text = await r.text();
  return {
    status: r.status,
    contentType: r.headers.get("content-type") || "",
    text,
    json: (() => { try { return JSON.parse(text); } catch { return null; } })()
  };
}

function parseSseFrames(text) {
  return String(text || "")
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => JSON.parse(block.replace(/^data:\s*/, "")));
}

async function main() {
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage40-pdf-"));
  const cfgPath = join(tmpDir, "config.json");
  const reqLog = join(tmpDir, "wps_requests.jsonl");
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
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-pdf-model", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock PDF", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-pdf-model", temperature: 0.2 }
      }
    }, null, 2), "utf8");

    gwProc = spawn(NODE, [GATEWAY_SCRIPT], {
      cwd: ROOT,
      env: {
        ...process.env,
        DSH_GATEWAY_CONFIG: cfgPath,
        GATEWAY_PORT: String(gwPort),
        DSH_WPS_REQ_LOG: reqLog,
        DSH_HOOK_DIR: hookDir,
        DSH_AI_KEY_FILE: keyFile
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    await waitForHealth(gwUrl);
    console.log(`[1/8] Isolated gateway healthy on ${gwUrl}`);

    // 2. insights/conversation/chat (SSE + non-stream JSON)
    const chatSse = await reqRaw(gwUrl, "/office/v5/ai/insights/conversation/chat", {
      body: {
        cur_page: "3",
        stream: true,
        session_info: {
          session_id: "pdf-s1",
          message: { role: "user", content: "第 3 页的核心结论是什么？", content_type: "text" },
          refs: [{ content: { content: "第 3 页：本地网关方案 A 保持 WPS 原生界面，仅替换模型推理层。", content_type: "text" } }]
        }
      }
    });
    assert.equal(chatSse.status, 200);
    assert.match(chatSse.contentType, /text\/event-stream/);
    const chatFrames = parseSseFrames(chatSse.text);
    assert.equal(chatFrames.length, 2);
    assert.equal(chatFrames[0].code, 0);
    assert.equal(chatFrames[0].data.stream_status, "reply");
    assert.equal(chatFrames[1].data.stream_status, "done");
    assert.equal(chatFrames[1].data.pcv_session_id, "pdf-s1");
    assert.ok(chatFrames[1].data.history_data?.id);
    assert.equal(chatFrames[1].data.prompt_data?.model, "mock-pdf-model");
    assert.ok(chatFrames[1].data.message_data.content.full.includes("换脑不换脸"));

    const chatJson = await reqRaw(gwUrl, "/office/v5/ai/insights/conversation/chat", {
      body: {
        stream: false,
        session_info: {
          session_id: "pdf-s1",
          message: { role: "user", content: "简述要点", content_type: "text" },
          refs: [{ content: { content: "本地模型测试文本", content_type: "text" } }]
        }
      }
    });
    assert.equal(chatJson.json?.code, 0);
    assert.equal(chatJson.json?.data?.stream_status, "done");
    console.log("[2/8] insights/conversation/chat (SSE + JSON) OK");

    // 3. insights/conversation/sample_questions (strict kwebaipdfinsight parser fields)
    const sqRes = await reqRaw(gwUrl, "/office/v5/ai/insights/conversation/sample_questions", {
      body: {
        stream: true,
        session_info: {
          session_id: "pdf-s1",
          message: { role: "user", content: "推荐相关问题", content_type: "text" },
          refs: [{ content: { content: "WPS AI 本地网关多组件接管白皮书", content_type: "text" } }]
        }
      }
    });
    assert.equal(sqRes.status, 200);
    assert.match(sqRes.contentType, /text\/event-stream/);
    const sqFrames = parseSseFrames(sqRes.text);
    assert.equal(sqFrames.length, 1);
    assert.equal(sqFrames[0].code, 0);
    assert.equal(sqFrames[0].msg, "");
    assert.equal(sqFrames[0].data.stream_status, "done");
    assert.ok(Array.isArray(sqFrames[0].data.sample_questions));
    assert.equal(sqFrames[0].data.sample_questions.length, 3);
    assert.ok(Array.isArray(sqFrames[0].data.ref_indexes?.ref_pages));
    assert.ok(Array.isArray(sqFrames[0].data.ref_indexes?.ref_bndboxes));
    assert.ok(sqFrames[0].data.history_data?.id);
    console.log("[3/8] insights/conversation/sample_questions SSE OK");

    // 4. summarizer/summarize + compose/kdocs-pdf/translate + correct/wps_pdf/smartsearch_v2
    const sumSse = await reqRaw(gwUrl, "/office/v5/ai/insights/summarizer/summarize", {
      body: {
        stream: true,
        session_info: {
          session_id: "pdf-s2",
          message: { role: "user", content: "总结这段文字" },
          refs: [{ type: "text", content: { content_type: "text", content: "本文介绍方案 A 本地模型接管架构..." } }]
        }
      }
    });
    assert.match(sumSse.contentType, /text\/event-stream/);
    const sumFrames = parseSseFrames(sumSse.text);
    assert.equal(sumFrames[sumFrames.length - 1].data.stream_status, "done");
    assert.ok(sumFrames[sumFrames.length - 1].data.message_data.content.full.includes("核心摘要"));

    const transRes = await reqRaw(gwUrl, "/office/v5/ai/aigc/completions/compose/kdocs-pdf/translate", {
      body: {
        stream: true,
        session_info: {
          session_id: "pdf-s2",
          message: { role: "user", content: "翻译为中文" },
          refs: [{ type: "text", content: { content_type: "text", content: "Local gateway enables transparent AI takeover." } }]
        }
      }
    });
    const transFrames = parseSseFrames(transRes.text);
    assert.ok(transFrames[transFrames.length - 1].data.message_data.content.full.includes("透明接管"));

    const searchRes = await reqRaw(gwUrl, "/office/v5/ai/aigc/completions/correct/wps_pdf/smartsearch_v2", {
      body: {
        stream: false,
        query: "查找本地模型相关段落",
        text: "第 2 节介绍了本地模型网关路由与 V5 加密信封。"
      }
    });
    assert.equal(searchRes.json?.code, 0);
    assert.ok(searchRes.json?.data?.message_data?.content?.full?.includes("第 2 节"));
    console.log("[4/8] summarize / compose/kdocs-pdf/translate / correct/wps_pdf/smartsearch_v2 OK");

    // 5. Cloud-only file_id degradation (no inline text -> clear Chinese notice, no crash)
    const callsBeforeCloud = mock.state.calls;
    const cloudChat = await reqRaw(gwUrl, "/office/v5/ai/insights/conversation/chat", {
      body: {
        stream: true,
        drive_info: { file_ids: ["cloud-file-998877"] },
        session_info: {
          session_id: "pdf-cloud",
          message: { role: "user", content: "请总结这篇 PDF 文档的全文要点" }
        }
      }
    });
    const cloudFrames = parseSseFrames(cloudChat.text);
    assert.equal(cloudFrames[cloudFrames.length - 1].code, 0);
    assert.equal(cloudFrames[cloudFrames.length - 1].data.stream_status, "done");
    assert.equal(cloudFrames[cloudFrames.length - 1].data.degraded, true);
    assert.ok(cloudFrames[cloudFrames.length - 1].data.message_data.content.full.includes("file_id"));
    assert.equal(mock.state.calls, callsBeforeCloud, "cloud-only file_id should degrade without wasting upstream call");

    /* stage53：ext/file uploads 已从 degraded 兜底升级为真实本地上传协议（upload_id + chunk_size）；
     * 旧 degraded 行为断言移至 gateway\stage53_extfile_upload_selftest.mjs [6/6]（DSH_PDF_EXT_UPLOAD=0 对照）。 */
    const uploadRes = await reqRaw(gwUrl, "/office/v5/ai/ext/file/uploads", { body: { file_name: "demo.pdf" } });
    assert.equal(uploadRes.json?.code, 0);
    assert.ok(uploadRes.json?.data?.upload_id, "stage53 ext upload must return upload_id");
    assert.equal(uploadRes.json?.data?.chunk_size, 4194304, "stage53 ext upload must advertise 4MB chunk_size");
    assert.equal(uploadRes.json?.data?.degraded, undefined, "stage53 ext upload is a real local implementation, not degraded");

    const quoteCloud = await reqRaw(gwUrl, "/office/v5/ai/generator/document/quote/gen", { body: { file_id: "cloud-file-998877" } });
    assert.equal(quoteCloud.json?.code, 0);
    assert.equal(quoteCloud.json?.data?.degraded, true);
    console.log("[5/8] Cloud-only file_id & ext/file/* & quote/gen degradation OK");

    // 6. V5 AESCBC+RSA encrypted JSON round-trip on PDF endpoint
    const encInfo = await reqRaw(gwUrl, "/office/v5/commons/security/encryption/info?app_key=ai", { method: "GET" });
    assert.equal(encInfo.json?.code, 0);
    const pubPem = Buffer.from(encInfo.json.data.public_key, "base64").toString("utf8");
    const aesKey = "0123456789abcdef0123456789abcdef"; // 32 bytes
    const aesIv = "abcdef0123456789";                  // 16 bytes
    const rsaParam = crypto.publicEncrypt(
      { key: pubPem, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({ private_key: Buffer.from(aesKey, "utf8").toString("base64"), iv: aesIv }), "utf8")
    ).toString("base64");
    const plainReq = JSON.stringify({
      stream: false,
      session_info: {
        session_id: "pdf-enc-1",
        message: { role: "user", content: "请总结加密 PDF 选区" },
        refs: [{ type: "text", content: { content_type: "text", content: "加密选区内容：WPS PDF V5 加密测试。" } }]
      }
    });
    const cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(aesIv, "utf8"));
    const encBody = Buffer.concat([cipher.update(plainReq, "utf8"), cipher.final()]).toString("base64");

    const encRes = await reqRaw(gwUrl, "/office/v5/ai/insights/summarizer/summarize", {
      body: encBody,
      headers: {
        "content-type": "text/plain",
        "x-encryption-algorithm": "AESCBC",
        "x-encryption-param": rsaParam,
        "x-encryption-app-key": "ai",
        "x-encryption-id": encInfo.json.data.id
      }
    });
    assert.equal(encRes.status, 200);
    assert.equal(encRes.json?.code, 0);
    assert.equal(typeof encRes.json?.data, "string", "encrypted V5 response data must be base64 ciphertext string");
    const decipher = crypto.createDecipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(aesIv, "utf8"));
    const decText = Buffer.concat([decipher.update(Buffer.from(encRes.json.data, "base64")), decipher.final()]).toString("utf8");
    const decData = JSON.parse(decText);
    assert.equal(decData.stream_status, "done");
    assert.ok(decData.message_data.content.full.includes("核心摘要"));
    console.log("[6/8] V5 AESCBC+RSA encrypted JSON round-trip OK");

    // 7. ext/config/function_list & generator/document/format (with inline text)
    const fnList = await reqRaw(gwUrl, "/office/v5/ai/ext/config/function_list", { method: "GET" });
    assert.equal(fnList.json?.code, 0);
    assert.ok(Array.isArray(fnList.json?.data?.list));

    const fmtRes = await reqRaw(gwUrl, "/office/v5/ai/generator/document/format", {
      body: { text: "第一章 架构概述\n第二章 网关路由" }
    });
    assert.equal(fmtRes.json?.code, 0);
    assert.ok(fmtRes.json?.data?.content?.includes("架构概述"));
    console.log("[7/8] function_list & generator/document/format OK");

    // 8. Upstream failure graceful degradation
    mock.state.failMode = true;
    const failRes = await reqRaw(gwUrl, "/office/v5/ai/insights/conversation/chat", {
      body: {
        stream: true,
        session_info: {
          session_id: "pdf-fail",
          message: { role: "user", content: "解释这段文字" },
          refs: [{ content: { content: "测试故障降级文本", content_type: "text" } }]
        }
      }
    });
    assert.equal(failRes.status, 200);
    const failFrames = parseSseFrames(failRes.text);
    assert.equal(failFrames[failFrames.length - 1].code, 0);
    assert.equal(failFrames[failFrames.length - 1].data.stream_status, "done");
    assert.equal(failFrames[failFrames.length - 1].data.degraded, true);
    assert.ok(failFrames[failFrames.length - 1].data.message_data.content.full.includes("模型调用失败"));
    console.log("[8/8] Upstream failure graceful degradation OK");

    console.log(`ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=${mock.state.calls})`);
  } finally {
    if (gwProc && !gwProc.killed) gwProc.kill();
    mock.server.close();
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("STAGE40 PDF SELFTEST FAILED:", err);
  process.exit(1);
});
