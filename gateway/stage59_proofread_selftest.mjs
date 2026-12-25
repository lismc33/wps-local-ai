/*
 * stage59_proofread_selftest.mjs — Stage 59 隔离自测（不依赖真实 Key / 不污染正式配置与日志）
 * 覆盖：
 *   1. POST /privilege_auth/v2/auth_query（intention=wps_wps_generate_doccorrect）
 *      -> result:"ok" + data.pay[]（KProofreadAuthNetwork 期望结构）
 *   2. POST /office/v5/ai/aigc/text/correct（基础校对，明文 JSON）
 *      -> data.message_data.refined_data.revisions[]（含 absolute 位置信息层兼容键）
 *   3. POST /office/v5/ai/aigc/text/correct（AESGCM 加密请求，模拟原生 UA）
 *      -> 整包加密回包可解密，revisions 正常
 *   4. POST /office/v5/ai/aigc/completions/correct（AI 校对面板，校对意图）
 *      -> SSE/JSON stream_status=done + message_data.content.full 为修订 JSON
 *   5. POST /api/v2/proofread/ai/stream（公文/英文校对原生 SSE）
 *      -> analysis_start → analysis_delta* → proof_result（result_list 完整字段）→ proof_finish
 *   6. gateway_model_calls.jsonl 出现 ok:true 且 path 命中校对路由
 *   7. 回归对照：/api/v2/chatet/data_structured 仍归 et-bridge；completions/compose 不被校对桥接管
 */

import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function startMockUpstream() {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    calls += 1;
    const sys = String(body?.messages?.[0]?.content || "");
    const usr = String(body?.messages?.[body.messages.length - 1]?.content || "");
    let content = "[]";
    if (sys.includes("WPS 文档校对引擎")) {
      // 从用户文本里取出待校对文本（"待校对文本…坐标）：\n<text>" 或 "待校对段落：\n<text>" / "待校对片段：\n<text>"）
      let text = "";
      const m1 = usr.match(/坐标）：\n([\s\S]+)$/);
      const m2 = usr.match(/待校对段落：\n([\s\S]+?)(\n下文：|$)/m);
      const m3 = usr.match(/待校对片段：\n([\s\S]+)$/);
      if (m1) text = m1[1];
      else if (m2) text = m2[1];
      else if (m3) text = m3[1];
      const revs = [];
      const pushRev = (word, cands, explain, type, typeName) => {
        const idx = text.indexOf(word);
        if (idx >= 0) {
          revs.push({
            start: idx,
            end: idx + word.length,
            error_word: word,
            candidate_list: cands,
            explain,
            type,
            type_name: typeName,
            group: "doc_check",
            group_name: "文档校对",
            level: 2,
            level_name: "一般"
          });
        }
      };
      pushRev("演凑", ["演奏"], "「演凑」应为「演奏」，固定搭配用字错误。", "typo", "错别字");
      pushRev("做为", ["作为"], "「做为」规范写法为「作为」。", "word_choice", "用词不当");
      pushRev("做作", ["作"], "「做作」此处应为「作了」，动词搭配。", "typo", "错别字");
      pushRev("。", ["；"], "并列分句之间应使用分号。", "punctuation", "标点错误");
      content = JSON.stringify(revs);
    } else if (sys.includes("一句话解释")) {
      content = "「预 OID」应为「预留 ID」，属转写笔误。";
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: `mock-${calls}`,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
    }));
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        port: addr.port,
        getCalls: () => calls,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function waitHealth(baseUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("gateway health timeout");
}

function parseSseFrames(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5).trim()));
}

const tmpDir = await mkdtemp(join(tmpdir(), "dsh-stage59-"));
const mock = await startMockUpstream();
const gwPort = 18900 + Math.floor(Math.random() * 800);
const cfgPath = join(tmpDir, "config.json");
const gwLogPath = join(tmpDir, "gateway.log");
const reqLogPath = join(tmpDir, "wps_requests.jsonl");
const modelLogPath = join(tmpDir, "model_calls.jsonl");

await writeFile(cfgPath, JSON.stringify({
  host: "127.0.0.1",
  port: gwPort,
  suite: "wps",
  allowWrite: false,
  modelProfiles: {
    api: {
      label: "Mock",
      provider: "openai-compatible",
      baseUrl: `http://127.0.0.1:${mock.port}/v1`,
      apiKey: "test-key-stage59",
      name: "mock-stage59-model",
      temperature: 0.1
    }
  }
}, null, 2), "utf8");

const gwProc = spawn(process.execPath, [join(ROOT, "gateway", "server.mjs")], {
  cwd: ROOT,
  env: {
    ...process.env,
    GATEWAY_PORT: String(gwPort),
    DSH_GATEWAY_CONFIG: cfgPath,
    DSH_GATEWAY_LOG: gwLogPath,
    DSH_WPS_REQ_LOG: reqLogPath,
    DSH_MODEL_CALL_LOG: modelLogPath,
    DSH_HOOK_DIR: tmpDir
  },
  stdio: ["ignore", "pipe", "pipe"]
});

gwProc.stdout.on("data", (d) => process.stdout.write("[gw] " + d));
gwProc.stderr.on("data", (d) => process.stdout.write("[gw-err] " + d));

const baseUrl = `http://127.0.0.1:${gwPort}`;

try {
  await waitHealth(baseUrl);

  // [1/7] auth_query（校对权益）
  const authRes = await fetch(`${baseUrl}/privilege_auth/v2/auth_query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ intention_code: "wps_wps_generate_doccorrect", product_name: "wps-wps-pc" })
  });
  assert.equal(authRes.status, 200);
  const authJson = await authRes.json();
  assert.equal(authJson.result, "ok");
  assert.ok(Array.isArray(authJson.data?.pay) && authJson.data.pay.length >= 1);
  assert.equal(authJson.data.pay[0].privilege_id, "dsh_local_proofread_unlimited");
  assert.equal(authJson.data.pay[0].value, 1000000000);
  assert.equal(authJson.data.pay[0].consumed, 0);
  assert.equal(authJson.data.ai_word_count, 1000000000);
  console.log("[1/7] auth_query proofread grant OK (result=ok, pay[privilege_id=dsh_local_proofread_unlimited])");

  // [2/7] 基础校对 text/correct（明文）
  const textBody = {
    billing_info: { intention_code: "wps_wps_generate_aispellcheck" },
    language: "zh",
    session_info: { message: { content: "乐队正在演凑贝多芬的乐曲。", content_type: "text", role: "user" } },
    system_prompt: { id: "proactive_correct" }
  };
  const tcRes = await fetch(`${baseUrl}/office/v5/ai/aigc/text/correct`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(textBody)
  });
  assert.equal(tcRes.status, 200);
  const tcJson = await tcRes.json();
  assert.equal(tcJson.code, 0);
  assert.equal(tcJson.data?.stream_status, "done");
  const revisions = tcJson.data?.message_data?.refined_data?.revisions;
  assert.ok(Array.isArray(revisions), "revisions must be array");
  assert.ok(revisions.length >= 1, "at least one revision");
  const rev0 = revisions[0];
  assert.ok(rev0.absolute_start >= 0 && rev0.absolute_end > rev0.absolute_start, "absolute positions");
  assert.equal(rev0.error_word, "演凑");
  assert.ok(Array.isArray(rev0.candidate_list) && rev0.candidate_list.includes("演奏"));
  assert.ok(rev0.error_id);
  assert.equal(rev0.is_ai, true);
  console.log(`[2/7] text/correct plaintext OK (${revisions.length} revisions, first="${rev0.error_word}"->${rev0.candidate_list[0]})`);

  // [3/7] 基础校对 text/correct（AESGCM 加密，模拟原生 UA Mozilla/5.0）
  const { publicEncrypt, createCipheriv, createDecipheriv, createPublicKey, constants } = await import("node:crypto");
  const encInfo = await (await fetch(`${baseUrl}/office/v5/commons/security/encryption/info?app_key=ai`, { headers: { "user-agent": "Mozilla/5.0" } })).json();
  assert.equal(encInfo.code, 0);
  const pubPem = Buffer.from(encInfo.data.public_key, "base64").toString("utf8");
  assert.ok(pubPem.includes("BEGIN RSA PUBLIC KEY"));
  const aesKey = "0123456789abcdef0123456789abcdef";
  const nonce = Buffer.from("0123456789abcdef", "utf8"); // 16-byte ascii IV
  const paramPlain = JSON.stringify({ private_key: Buffer.from(aesKey, "utf8").toString("base64"), nonce: nonce.toString("base64") });
  /* 网关对 UA=Mozilla/5.0 返回的是「BEGIN RSA PUBLIC KEY 头尾包着 SPKI DER」的 kaichatclient 兼容格式
   * （ai-encryption.mjs getEncryptionInfo 实测）；Node publicEncrypt 需要真实 PKCS#1/SPKI，
   * 这里按 stage42 5c 同款口径处理：剥掉头尾取 DER，按 PKCS#1 RSA PUBLIC KEY 解析。 */
  const derB64 = pubPem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const der = Buffer.from(derB64, "base64");
  /* 网关对 UA=Mozilla/5.0 返回 SPKI DER（实测 derHeadHex=30820122…，头尾被改写为 RSA PUBLIC KEY）。
   * 原生 kaichatclient.DLL（CryptoPP RSAFunction::Load）接受这种混合格式；Node 必须显式声明 spki。 */
  let pubKeyObj;
  try {
    pubKeyObj = createPublicKey({ key: der, format: "der", type: "spki" });
  } catch {
    pubKeyObj = createPublicKey({ key: der, format: "der", type: "pkcs1" });
  }
  const encParam = publicEncrypt({ key: pubKeyObj, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(paramPlain, "utf8")).toString("base64");
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(aesKey, "utf8"), nonce.subarray(0, 12));
  const plainBody = JSON.stringify({
    billing_info: { intention_code: "wps_wps_generate_aispellcheck" },
    language: "zh",
    session_info: { message: { content: "他在会上做作了重要讲话。", content_type: "text", role: "user" } },
    system_prompt: { id: "proactive_correct" }
  });
  const ct = Buffer.concat([cipher.update(plainBody, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const encReqBody = Buffer.concat([ct, tag]).toString("base64");
  const encReq = await fetch(`${baseUrl}/office/v5/ai/aigc/text/correct`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": "Mozilla/5.0",
      "x-encryption-algorithm": "AESGCM",
      "x-encryption-param": encParam
    },
    body: encReqBody
  });
  assert.equal(encReq.status, 200);
  const encRaw = await encReq.text();
  let encJson = null;
  try { encJson = JSON.parse(encRaw); } catch { encJson = null; }
  if (!encJson) {
    // 整包加密回包 → 用同一密钥解密
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(aesKey, "utf8"), nonce.subarray(0, 12));
    const rawBuf = Buffer.from(encRaw, "base64");
    const tagLen = 16;
    decipher.setAuthTag(rawBuf.subarray(rawBuf.length - tagLen));
    const dec = Buffer.concat([decipher.update(rawBuf.subarray(0, rawBuf.length - tagLen)), decipher.final()]).toString("utf8");
    encJson = JSON.parse(dec);
  }
  assert.equal(encJson.code, 0);
  const encRevs = encJson.data?.message_data?.refined_data?.revisions;
  assert.ok(Array.isArray(encRevs) && encRevs.length >= 1, "encrypted request must yield revisions");
  assert.equal(encRevs[0].error_word, "做作");
  console.log(`[3/7] text/correct AESGCM encrypted roundtrip OK (${encRevs.length} revisions)`);

  // [4/7] AI 校对面板 completions/correct（校对意图）
  const ccRes = await fetch(`${baseUrl}/office/v5/ai/aigc/completions/correct`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      stream: true,
      business_info: { billing_info: { intention_code: "wps_wps_generate_doccorrect" } },
      session_info: {
        session_id: "dsh-stage59-cc",
        refs: [{ content: { content_type: "text", content: "乐队的演凑很精彩。" }, type: "text" }]
      },
      system_prompt: {
        id: "wps_generate_doccorrect",
        prompt_params: { prompt_replace: { contexts: { paragraph: "乐队的演凑很精彩。", context_above: "", context_below: "", filename: "测试.docx" } } }
      }
    })
  });
  assert.equal(ccRes.status, 200);
  const ccRaw = await ccRes.text();
  let ccJson = null;
  try { ccJson = JSON.parse(ccRaw); } catch { ccJson = null; }
  if (!ccJson) {
    const frames = parseSseFrames(ccRaw);
    assert.ok(frames.length >= 1, "SSE frames for completions/correct");
    ccJson = frames.at(-1);
  }
  assert.equal(ccJson.code, 0);
  assert.equal(ccJson.data?.stream_status, "done");
  const full = String(ccJson.data?.message_data?.content?.full || "");
  const parsedFull = JSON.parse(full);
  assert.ok(Array.isArray(parsedFull) && parsedFull.length >= 1, "full content must be revision JSON array");
  assert.equal(parsedFull[0].error_word, "演凑");
  assert.ok(ccJson.data?.message_data?.privilege_info, "privilege_info present in message_data");
  console.log(`[4/7] completions/correct (AI panel, doccorrect) OK (full=${full.slice(0, 60)}...)`);

  // [5/7] 公文/英文校对原生 SSE ai/stream
  const streamRes = await fetch(`${baseUrl}/api/v2/proofread/ai/stream`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      scene_code: "official_review",
      request_id: "stage59-req-1",
      trace_id: "stage59-trace-1",
      doc_name: "测试公文.docx",
      elements: [
        { proof_id: "el-0", element_type: "paragraph", text: "各单位要做为头等大事来抓。" },
        { proof_id: "el-1", element_type: "paragraph", text: "会议定于五月八日演凑国歌。" }
      ],
      last_stream_id: ""
    })
  });
  assert.equal(streamRes.status, 200);
  assert.ok(String(streamRes.headers.get("content-type") || "").includes("text/event-stream"));
  const frames = parseSseFrames(await streamRes.text());
  const events = frames.map((f) => f.data?.event_type || f.data?.data?.event_type);
  assert.ok(events.includes("analysis_start"), "analysis_start event");
  assert.ok(events.includes("proof_result"), "proof_result event");
  assert.ok(events.includes("proof_finish"), "proof_finish event");
  const resultFrame = frames.find((f) => (f.data?.event_type) === "proof_result")?.data;
  assert.ok(resultFrame, "proof_result frame");
  assert.equal(resultFrame.request_id, "stage59-req-1");
  assert.ok(Array.isArray(resultFrame.result_list) && resultFrame.result_list.length >= 1);
  const item0 = resultFrame.result_list[0];
  for (const k of ["start", "end", "error_word", "candidate_list", "explain", "type", "level", "proof_id", "inner_start", "inner_end", "priority"]) {
    assert.ok(k in item0, `result_list item must have ${k}`);
  }
  assert.equal(resultFrame.result_list[0].proof_id, "el-0");
  assert.ok(resultFrame.types_used && Object.keys(resultFrame.types_used).length >= 1);
  console.log(`[5/7] /api/v2/proofread/ai/stream SSE OK (events=${events.join(",")}, result_list=${resultFrame.result_list.length})`);

  // [6/7] gateway_model_calls.jsonl 出现 ok:true 校对路由记录
  const modelLog = await readFile(modelLogPath, "utf8");
  const modelLines = modelLog.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const proofCalls = modelLines.filter((l) =>
    l.ok === true && /text\/correct|completions\/correct|proofread\/ai\/stream/.test(String(l.path || ""))
  );
  assert.ok(proofCalls.length >= 3, `model_calls must record proofread routes ok:true (got ${proofCalls.length})`);
  console.log(`[6/7] gateway_model_calls.jsonl proofread ok:true lines = ${proofCalls.length} (paths: ${[...new Set(proofCalls.map((l) => l.path))].join(" / ")})`);

  // [7/7] 回归对照：et 路径与 compose 不被校对桥接管
  const etRes = await fetch(`${baseUrl}/api/v2/chatet/data_structured`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ intention: "chatet" })
  });
  assert.notEqual(etRes.status, 500, "et path must not 500");
  const composeRes = await fetch(`${baseUrl}/office/v5/ai/aigc/completions/compose`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_info: { message: { content: "写一句诗" } } })
  });
  assert.ok(composeRes.status >= 200 && composeRes.status < 500, "compose still served (not hijacked)");
  const explainRes = await fetch(`${baseUrl}/api/v2/proofread/ai/explain`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sentence: "这里的预 OID 有问题。", word: "预 OID" })
  });
  assert.equal(explainRes.status, 200);
  const explainJson = await explainRes.json();
  assert.ok(String(explainJson.data?.explain || "").includes("预留"));
  console.log("[7/7] regression guards OK (et path untouched, compose not hijacked, explain works)");

  console.log("ALL 7/7 STAGE59 PROOFREAD SELFTESTS PASSED");
  console.log(`STAGE59-MARKER ok=true mock_calls=${mock.getCalls()} proof_calls=${proofCalls.length}`);
} finally {
  try { gwProc.kill(); } catch { /* ignore */ }
  try { await mock.close(); } catch { /* ignore */ }
}
