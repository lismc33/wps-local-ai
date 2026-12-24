#!/usr/bin/env node
// stage39_ppt_selftest.mjs — Step 5B 演示（PPT / WPP）AI 路由全隔离自测（临时配置/端口/Mock 上游，零污染）
// 用法：.\runtime\node.exe gateway\stage39_ppt_selftest.mjs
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
        let content = "Mock PPT AI 回复";
        if (sys.includes("大纲规划专家") || sys.includes("PPT 大纲助手") || sys.includes("PPT）AI 内容助手")) {
          content = [
            "# 2026 年度 AI 战略汇报",
            "## 第一章 行业趋势",
            "### 大模型落地现状",
            "- 企业级本地部署增速显著",
            "- 办公套件智能化成为核心入口",
            "## 第二章 实施路线",
            "### 阶段目标",
            "- Q1 完成网关与多组件接管",
            "- Q2 推广便携安装与 MCP 生态"
          ].join("\n");
        } else if (sys.includes("视觉风格顾问")) {
          content = JSON.stringify({
            style: "科技简约",
            scene: "战略汇报",
            tone: "专业克制",
            color_scheme: ["#1E40AF", "#F8FAFC", "#0F172A"],
            summary: "推荐使用深蓝科技风与浅灰留白布局。"
          });
        } else if (sys.includes("HTML 幻灯片设计师")) {
          content = '<section style="width:1280px;height:720px;padding:48px"><h1>季度复盘</h1><ul><li>核心指标达成率 118%</li></ul></section>';
        } else if (sys.includes("演示文稿校对助手")) {
          content = JSON.stringify({
            items: [{ errorText: "汇报报", suggestText: "汇报", reason: "重复字", errorType: "typo" }],
            summary: "发现 1 处重复字错误。"
          });
        } else if (sys.includes("排版与配色助手")) {
          content = JSON.stringify({
            font: "思源黑体",
            title_color: "#0F172A",
            body_color: "#334155",
            accent_color: "#2563EB",
            summary: "高对比度商务蓝配色方案。"
          });
        } else if (sys.includes("检索意图分析助手")) {
          content = JSON.stringify({
            intent: "search",
            keywords: ["年度总结", "增长数据"],
            summary: "用户希望检索年度总结相关幻灯片素材。"
          });
        } else if (sys.includes("写作助手")) {
          content = "各位评委大家好，本页重点展示 2026 年本地 AI 网关的落地成果与提效数据。";
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({
          id: "chatcmpl-mock-wpp",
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
    headers: { "x-client-component": "wpp", ...headers }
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
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage39-wpp-"));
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
      model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-wpp-model", temperature: 0.2 },
      modelProfiles: {
        api: { label: "Mock WPP", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-wpp-model", temperature: 0.2 }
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
        DSH_AI_KEY_FILE: keyFile,
        DSH_COMPOSE_SAMPLES: join(tmpDir, "compose_samples.jsonl"),
        DSH_MODEL_CALL_LOG: join(tmpDir, "model_calls.jsonl")
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    await waitForHealth(gwUrl);
    console.log(`[1/8] Isolated gateway healthy on ${gwUrl}`);

    // 2. outline/contents (SSE + non-streaming JSON)
    const ocSse = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/outline/contents", {
      body: {
        session_info: { session_id: "wpp-s1", message: { role: "user", content: "生成 2026 AI 战略汇报大纲" } },
        stream: true
      }
    });
    assert.equal(ocSse.status, 200);
    assert.match(ocSse.contentType, /text\/event-stream/);
    const ocFrames = parseSseFrames(ocSse.text);
    assert.ok(ocFrames.length >= 2);
    const ocLast = ocFrames[ocFrames.length - 1];
    assert.equal(ocLast.code, 0);
    assert.equal(ocLast.data.stream_status, "finish");
    assert.equal(ocLast.data.session_data.session_id, "wpp-s1");
    assert.ok(ocLast.data.message_data.content.full.includes("2026 年度 AI 战略汇报"));

    const ocJson = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/outline/contents", {
      body: { session_info: { session_id: "wpp-s1", message: { role: "user", content: "扩写第一页" } }, stream: false }
    });
    assert.equal(ocJson.json?.code, 0);
    assert.equal(ocJson.json?.data?.stream_status, "finish");
    console.log("[2/8] outline/contents (SSE + JSON) OK");

    // 3. outline/lingxi/generate (SSE with ppt_outline_* + finish events)
    const lxRes = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/outline/lingxi/generate", {
      body: { instruction: "做一份年度 AI 战略 PPT" }
    });
    assert.match(lxRes.contentType, /text\/event-stream/);
    const lxFrames = parseSseFrames(lxRes.text);
    assert.ok(lxFrames.some((f) => f.event === "ppt_outline_processing" && f.data?.delta?.includes("# 2026")));
    assert.equal(lxFrames[lxFrames.length - 1].event, "finish");
    console.log("[3/8] outline/lingxi/generate SSE OK");

    // 4. outline/async_tasks (create -> query -> cancel)
    const createRes = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/outline/async_tasks/create", {
      body: { question: "2026 AI 战略汇报" }
    });
    assert.equal(createRes.json?.code, 0);
    const taskId = createRes.json?.data?.task_id;
    assert.ok(taskId);
    assert.equal(createRes.json?.data?.task_status, 3);

    const queryRes = await reqRaw(gwUrl, `/office/v5/ai/generator/slides/outline/async_tasks/${taskId}/query`, {
      body: { task_id: taskId, received_section: 0 }
    });
    assert.equal(queryRes.json?.code, 0);
    assert.equal(queryRes.json?.data?.task_status, 3);
    assert.ok(Array.isArray(queryRes.json?.data?.outline_data?.outline_list));
    assert.ok(queryRes.json.data.outline_data.outline_list.length >= 4);
    assert.equal(queryRes.json.data.outline_data.outline_list[0].position, "1");

    const cancelRes = await reqRaw(gwUrl, `/office/v5/ai/generator/slides/outline/async_tasks/${taskId}/cancel`, { body: {} });
    assert.equal(cancelRes.json?.code, 0);
    assert.equal(cancelRes.json?.data?.task_status, 5);
    console.log(`[4/8] outline/async_tasks create/query/cancel OK -> ${queryRes.json.data.outline_data.outline_list.length} nodes`);

    // 5. agent/style/generate & gen_html (SSE)
    const styleRes = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/agent/style/generate", {
      body: { topic: "2026 AI 战略汇报", stream: true }
    });
    assert.match(styleRes.contentType, /text\/event-stream/);
    const styleFrames = parseSseFrames(styleRes.text);
    assert.equal(styleFrames[0].code, 0);
    assert.equal(styleFrames[0].data.style, "科技简约");

    const htmlRes = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/gen_html", {
      body: { input: "季度复盘", html_id: "h1", width: 1280, height: 720 }
    });
    assert.match(htmlRes.contentType, /text\/event-stream/);
    const htmlFrames = parseSseFrames(htmlRes.text);
    assert.equal(htmlFrames[htmlFrames.length - 1].action, "finish");
    assert.ok(htmlFrames[htmlFrames.length - 1].data.html.includes("季度复盘"));
    console.log("[5/8] agent/style/generate & gen_html SSE OK");

    // 6. text/proof (with REAL V5 AESCBC + RSA encryption round-trip!) + font_color_recommand + content/analysis
    const encInfoRes = await reqRaw(gwUrl, "/office/v5/commons/security/encryption/info?app_key=ai", { method: "GET" });
    assert.equal(encInfoRes.json?.code, 0);
    const pubPem = Buffer.from(encInfoRes.json.data.public_key, "base64").toString("utf8");
    const aesKey = "0123456789abcdef0123456789abcdef"; // 32 bytes
    const aesIv = "abcdef0123456789"; // 16 bytes
    const encParam = crypto.publicEncrypt(
      { key: pubPem, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({
        private_key: Buffer.from(aesKey, "utf8").toString("base64"),
        iv: Buffer.from(aesIv, "utf8").toString("base64")
      }), "utf8")
    ).toString("base64");
    const cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(aesIv, "utf8"));
    const proofReqPlain = JSON.stringify({ slides: [{ index: 1, text: "年度工作汇报报" }] });
    const proofReqCipher = Buffer.concat([cipher.update(proofReqPlain, "utf8"), cipher.final()]).toString("base64");

    const proofEncRes = await reqRaw(gwUrl, "/office/v5/ai/slides/text/proof", {
      body: proofReqCipher,
      headers: {
        "content-type": "text/plain",
        "x-encryption-algorithm": "AESCBC",
        "x-encryption-param": encParam
      }
    });
    assert.equal(proofEncRes.status, 200);
    assert.equal(proofEncRes.json?.code, 0);
    assert.equal(typeof proofEncRes.json?.data, "string");
    const decipher = crypto.createDecipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(aesIv, "utf8"));
    const proofDecText = Buffer.concat([decipher.update(Buffer.from(proofEncRes.json.data, "base64")), decipher.final()]).toString("utf8");
    const proofDecData = JSON.parse(proofDecText);
    assert.equal(proofDecData.items[0].suggestText, "汇报");

    const fontRes = await reqRaw(gwUrl, "/office/v5/ai/slides/font_color_recommand", { body: { scene: "汇报" } });
    assert.equal(fontRes.json?.code, 0);
    assert.equal(fontRes.json?.data?.font, "思源黑体");

    const analysisRes = await reqRaw(gwUrl, "/office/v5/ai/slides/content/analysis", { body: { query: "年度总结增长数据" } });
    assert.equal(analysisRes.json?.code, 0);
    assert.equal(analysisRes.json?.data?.intent, "search");
    console.log("[6/8] slides/text/proof (V5 AESCBC+RSA encrypted) + font_color_recommand + content/analysis OK");

    // 7. /office/v5/ai/aigc/completions/compose (PPT speaker notes / chat: SSE + JSON)
    const compSse = await reqRaw(gwUrl, "/office/v5/ai/aigc/completions/compose", {
      body: {
        stream: true,
        system_prompt: { prompt_type: "wpp_generate_note" },
        session_info: { session_id: "wpp-note-1", message: { role: "user", content: "生成演讲备注" } }
      }
    });
    assert.match(compSse.contentType, /text\/event-stream/);
    const compFrames = parseSseFrames(compSse.text);
    assert.equal(compFrames[0].code, 0);
    assert.equal(compFrames[0].data.stream_status, "done");
    assert.equal(compFrames[0].data.session_data.session_id, "wpp-note-1");
    assert.ok(compFrames[0].data.message_data.content.full.includes("各位评委大家好"));

    const compJson = await reqRaw(gwUrl, "/office/v5/ai/aigc/completions/compose", {
      body: {
        stream: false,
        system_prompt: { prompt_type: "wpp_generate_note" },
        session_info: { session_id: "wpp-note-2", message: { role: "user", content: "润色标题" } }
      }
    });
    assert.equal(compJson.json?.code, 0);
    assert.equal(compJson.json?.data?.stream_status, "done");
    console.log("[7/8] aigc/completions/compose (PPT SSE + JSON) OK");

    // 8. Cloud-dependent degradation stubs + upstream 500 graceful degradation
    const tplRes = await reqRaw(gwUrl, "/office/v5/ai/slides/theme_tpl/list", { body: {} });
    assert.equal(tplRes.json?.code, 0);
    assert.equal(tplRes.json?.data?.degraded, true);

    const layoutRes = await reqRaw(gwUrl, "/office/v5/ai/slides/layout/options?lang=zh-CN", { method: "GET" });
    assert.equal(layoutRes.json?.code, 0);
    assert.ok(Array.isArray(layoutRes.json?.data?.layouts));

    const genSlideRes = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/gen_slide", { body: { slide: 1 } });
    assert.match(genSlideRes.contentType, /text\/event-stream/);
    assert.equal(parseSseFrames(genSlideRes.text)[0].data.degraded, true);

    const searchRes = await reqRaw(gwUrl, "/office/v5/ai/slides/content/search", { body: { keyword: "汇报" } });
    assert.equal(searchRes.json?.code, 0);
    assert.equal(searchRes.json?.data?.degraded, true);

    mock.state.failMode = true;
    const degOutline = await reqRaw(gwUrl, "/office/v5/ai/generator/slides/outline/contents", {
      body: { session_info: { session_id: "wpp-err", message: { role: "user", content: "测试降级" } }, stream: false }
    });
    assert.equal(degOutline.status, 200);
    assert.equal(degOutline.json?.code, 0);
    assert.match(degOutline.json?.data?.message_data?.content?.full || "", /模型调用失败/);

    const degProof = await reqRaw(gwUrl, "/office/v5/ai/slides/text/proof", { body: { text: "测试" } });
    assert.equal(degProof.status, 200);
    assert.equal(degProof.json?.code, 0);
    assert.match(degProof.json?.data?.summary || "", /调用失败/);
    console.log("[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!");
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
