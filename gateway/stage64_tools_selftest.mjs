// stage64_tools_selftest.mjs — 阶段 64 创作与表格工具端点隔离自测（6 项）
// 验证：
//   1) POST /api/mindmap/generate（W-15 Word / F-10 PDF 脑图树 + Markdown + 节点数）
//   2) POST /office/v5/ai/aigc/completions/compose（P-03 PPT 演讲备注 ppt_note_type & wpp_ppt_single_note）
//   3) POST /office/v5/ai/aigc/completions/compose（E-08/E-07 Excel =WPSAI.TRANSLATE & =WPSAI，含 AESGCM 端到端）
//   4) POST /api/v2/chatet/data_structured（返回含 header_start_point 的 gzip+base64 数组）
//   5) POST /api/v2/chat/completion（E-10 AI 填充 et_ai_intelligent_fill 返回 fill_res.fill_val）
//   6) POST /office/v5/ai/ingress/privilege/use_preview & POST /api/et/batch-generate（E-09 预览放行 + E-06 批量生成）

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, publicEncrypt, constants, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 18794;
const MOCK_PORT = 18795;

function reqJson(port, path, method = "GET", body = null, headers = {}) {
  return new Promise((resolveReq, reject) => {
    const raw = body == null ? "" : (typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method,
      headers: {
        ...(body != null && !headers["content-type"] ? { "content-type": "application/json" } : {}),
        ...(raw ? { "content-length": Buffer.byteLength(raw, "utf8") } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* raw */ }
        resolveReq({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    req.on("error", reject);
    if (raw) req.write(raw);
    req.end();
  });
}

function startMockModel() {
  return new Promise((resolveSrv) => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const sys = String(body?.messages?.find((m) => m.role === "system")?.content || "");
        const usr = String(body?.messages?.find((m) => m.role === "user")?.content || "");
        let content = "默认本地模型回复";
        if (sys.includes("思维导图生成器")) {
          content = JSON.stringify({
            title: "智能办公本地AI方案",
            children: [
              { title: "核心目标", children: [{ title: "零文档外泄", children: [] }, { title: "四端本地联调", children: [] }] },
              { title: "进度与指标", children: [{ title: "明年一季度上线", children: [] }] }
            ]
          });
        } else if (sys.includes("PPT 页面分类器")) {
          content = "contentpage";
        } else if (sys.includes("演示文稿演讲稿撰写助手")) {
          content = "各位好，本页重点介绍2026年智能办公本地AI方案的核心架构，确保企业文档在本地安全高效处理。";
        } else if (sys.includes("AI 分列引擎")) {
          content = JSON.stringify({
            table_header: ["城市", "区域"],
            table_content: [["上海", "浦东"], ["深圳", "南山"], ["北京", "海淀"]]
          });
        } else if (sys.includes("中英互译引擎")) {
          content = usr.includes("Enterprise client renewal") ? "企业客户续约" : "Translated result";
        } else if (sys.includes("AI 函数求值引擎")) {
          content = "华东事业部";
        } else if (sys.includes("AI 智能填充引擎")) {
          content = JSON.stringify({ k1: "北京", k2: "杭州", k3: "成都" });
        } else if (sys.includes("AI 批量生成引擎")) {
          content = JSON.stringify({
            summary: "已将 3 条客户备注批量翻译为中文",
            targetCol: "I",
            values: ["企业客户续约", "紧急交付需求", "年度订阅"]
          });
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "mock-64",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }]
        }));
      });
    });
    srv.listen(MOCK_PORT, "127.0.0.1", () => resolveSrv(srv));
  });
}

async function waitHealth(port, timeoutMs = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await reqJson(port, "/api/health");
      if (r.status === 200 && r.json?.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("gateway did not become healthy in time");
}

function makeAesGcmRequest(publicKeyRaw, encId, obj) {
  let publicKeyPem = String(publicKeyRaw || "").trim();
  if (!publicKeyPem.includes("BEGIN ")) {
    const decoded = Buffer.from(publicKeyPem, "base64").toString("utf8");
    if (decoded.includes("BEGIN ")) {
      publicKeyPem = decoded;
    } else {
      publicKeyPem = `-----BEGIN PUBLIC KEY-----\n${publicKeyPem.replace(/\s+/g, "").match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----`;
    }
  }
  const aesKey = randomBytes(32);
  const nonce = randomBytes(12);
  const paramJson = JSON.stringify({
    key: aesKey.toString("base64"),
    iv: nonce.toString("base64")
  });
  const encParam = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(paramJson, "utf8")
  ).toString("base64");
  const cipher = createCipheriv("aes-256-gcm", aesKey, nonce);
  const pt = Buffer.from(JSON.stringify(obj), "utf8");
  const ct = Buffer.concat([cipher.update(pt), cipher.final(), cipher.getAuthTag()]);
  return {
    headers: {
      "content-type": "text/plain",
      "x-encryption-algorithm": "AESGCM",
      "x-encryption-id": encId,
      "x-encryption-param": encParam
    },
    body: ct.toString("base64"),
    decryptData(encB64) {
      const raw = Buffer.from(encB64, "base64");
      const tag = raw.subarray(raw.length - 16);
      const data = raw.subarray(0, raw.length - 16);
      const dec = createDecipheriv("aes-256-gcm", aesKey, nonce);
      dec.setAuthTag(tag);
      return JSON.parse(Buffer.concat([dec.update(data), dec.final()]).toString("utf8"));
    }
  };
}

const tempDir = await mkdtemp(join(tmpdir(), "dsh-stage64-"));
const cfgPath = join(tempDir, "config.json");
const mockSrv = await startMockModel();
let child = null;

try {
  await writeFile(cfgPath, JSON.stringify({
    host: "127.0.0.1",
    port: PORT,
    suite: "wps",
    allowWrite: false,
    modelProfiles: {
      api: {
        label: "MockStage64",
        provider: "openai-compatible",
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        apiKey: "mock-key",
        name: "mock-stage64-model",
        temperature: 0.1
      }
    }
  }), "utf8");

  child = spawn(process.execPath, [join(ROOT, "gateway", "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      GATEWAY_PORT: String(PORT),
      DSH_GATEWAY_CONFIG: cfgPath,
      DSH_GATEWAY_LOG: join(tempDir, "gateway.log"),
      DSH_WPS_REQ_LOG: join(tempDir, "requests.jsonl"),
      DSH_MODEL_CALL_LOG: join(tempDir, "model_calls.jsonl"),
      DSH_PDF_UPLOAD_DIR: join(tempDir, "pdf-uploads"),
      DSH_HOOK_DIR: tempDir,
      DSH_PDF_LOCAL_OCR: "0"
    },
    stdio: "ignore"
  });
  await waitHealth(PORT);

  // 1) W-15 / F-10 Mindmap generation
  const r1 = await reqJson(PORT, "/api/mindmap/generate", "POST", {
    appName: "wps",
    depth: "深入",
    language: "中文",
    scope: "全文生成",
    title: "2026年第四季度智能办公项目推进汇报",
    docText: "本项目旨在建设面向企业内部的本地化智能文档辅助系统，覆盖文字处理、电子表格、演示文稿与PDF阅读四大核心场景，确保明年一季度顺利上线。"
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.json?.ok, true);
  assert.ok(r1.json.nodeCount >= 4, "mindmap nodeCount should be >= 4");
  assert.ok(r1.json.markdown.includes("# 智能办公本地AI方案"), "mindmap markdown should include root title");
  console.log("[1/6] PASS mindmap generate:", r1.json.nodeCount, "nodes");

  // 2) P-03 PPT speaker notes (ppt_note_type + wpp_ppt_single_note)
  const r2a = await reqJson(PORT, "/office/v5/ai/aigc/completions/compose", "POST", {
    stream: false,
    system_prompt: { id: "ppt_note_type", prompt_type: "kpp", attrs: { prompt_replace: { text: "核心进展与指标" } } },
    session_info: { session_id: "ppt-s1", message: { role: "user", content: "" } }
  });
  assert.equal(r2a.status, 200);
  const noteTypeFull = String(r2a.json?.data?.message_data?.content?.full || "");
  assert.ok(noteTypeFull === "contentpage" || noteTypeFull === "<output>contentpage</output>", `unexpected ppt_note_type full: ${noteTypeFull}`);

  const r2b = await reqJson(PORT, "/office/v5/ai/aigc/completions/compose", "POST", {
    stream: true,
    system_prompt: {
      id: "wpp_ppt_single_note",
      prompt_type: "kpp",
      attrs: { prompt_replace: { all: "2026年智能办公方案", specify: "第1页：2026年智能办公本地AI方案汇报", space: "中篇幅", style: "通用" } }
    },
    session_info: { session_id: "ppt-s1", message: { role: "user", content: "" } }
  });
  assert.equal(r2b.status, 200);
  assert.ok(r2b.text.includes("2026年智能办公本地AI方案的核心架构"), "PPT speaker note SSE should contain generated speech");
  console.log("[2/6] PASS PPT speaker notes (type + SSE speech)");

  // 3) E-08 / E-07 Excel =WPSAI.TRANSLATE & =WPSAI over AESGCM
  const encInfo = await reqJson(PORT, "/office/v5/commons/security/encryption/info?app_key=ai");
  assert.equal(encInfo.status, 200);
  const pubPem = encInfo.json?.data?.public_key;
  const encId = encInfo.json?.data?.id;
  assert.ok(pubPem && encId, "encryption info should expose public_key and id");

  const gcmReq = makeAesGcmRequest(pubPem, encId, {
    stream: false,
    business_info: { billing_info: { intention_code: "wps_et_aifunction_translate" } },
    session_info: { session_id: "et-fn-1", message: { role: "user", content: "Enterprise client renewal" } },
    system_prompt: {
      id: "wpsai_functioncode_translate",
      prompt_type: "kpp",
      attrs: { prompt_replace: { data: { "0": "Enterprise client renewal" }, lang: "zh_CN", task: "中文" } }
    }
  });
  const r3 = await reqJson(PORT, "/office/v5/ai/aigc/completions/compose", "POST", gcmReq.body, gcmReq.headers);
  assert.equal(r3.status, 200);
  assert.equal(r3.json?.code, 0);
  assert.equal(typeof r3.json?.data, "string", "AESGCM compose response must wrap encrypted data string in JSON");
  const dec3 = gcmReq.decryptData(r3.json.data);
  const full3 = String(dec3?.message_data?.content?.full || "");
  const m3 = full3.match(/```json\s*([\s\S]*?)```/);
  assert.ok(m3, "WPSAI compose full should contain fenced json block");
  const parsed3 = JSON.parse(m3[1]);
  assert.equal(parsed3["0"], "企业客户续约");
  console.log("[3/6] PASS Excel =WPSAI.TRANSLATE AESGCM:", parsed3["0"]);

  // 4) data_structured returns gzip+base64 array with header_start_point
  const sampleTbl = {
    sheetname: "销售数据",
    tableList: [{ tableIndex: "0", tableStart: [0, 0], tableEnd: [8, 8], tableInfo: {} }]
  };
  const r4 = await reqJson(PORT, "/api/v2/chatet/data_structured", "POST", {
    biz_body: { biz_params: { tables: gzipSync(Buffer.from(JSON.stringify(sampleTbl))).toString("base64"), tables_encoding: "gzip" } }
  });
  assert.equal(r4.status, 200);
  const retTablesB64 = r4.json?.data?.biz_body?.biz_info?.tables;
  const retArr = JSON.parse(gunzipSync(Buffer.from(retTablesB64, "base64")).toString("utf8"));
  assert.ok(Array.isArray(retArr) && retArr.length === 1, "data_structured tables must decode to Array");
  assert.deepEqual(retArr[0].header_start_point, [0, 0]);
  assert.deepEqual(retArr[0].header_end_point, [0, 8]);
  console.log("[4/6] PASS data_structured header_start_point array");

  // 5) E-10 AI Fill (et_ai_intelligent_fill)
  const r5 = await reqJson(PORT, "/api/v2/chat/completion", "POST", {
    stream: false,
    biz_body: {
      biz_symbol: "et_ai_intelligent_fill",
      billing_data: { intention_code: "wps_et_ai_fill" },
      biz_params: { table: '[["上海-浦东","上海"],["北京-海淀","k1"],["杭州-余杭","k2"],["成都-高新","k3"]]', order: "k1,k2,k3" }
    }
  });
  assert.equal(r5.status, 200);
  const fillVal = r5.json?.data?.biz_body?.biz_info?.fill_res?.fill_val;
  assert.deepEqual(fillVal, { k1: "北京", k2: "杭州", k3: "成都" });
  console.log("[5/6] PASS E-10 AI Fill fill_res.fill_val:", JSON.stringify(fillVal));

  // 6) E-09 use_preview & E-06 /api/et/batch-generate
  const r6a = await reqJson(PORT, "/office/v5/ai/ingress/privilege/use_preview", "POST", { intention_code: "wps_et_splitcolumntimes" });
  assert.equal(r6a.status, 200);
  assert.equal(r6a.json?.data?.can_use, true);
  assert.ok(r6a.json?.data?.flow_id && r6a.json?.data?.remain_value > 0);

  const r6b = await reqJson(PORT, "/api/et/batch-generate", "POST", {
    prompt: "将客户备注翻译成中文",
    headers: ["订单编号", "客户备注"],
    rows: [["ORD-1", "Enterprise client renewal"], ["ORD-2", "Urgent delivery required"], ["ORD-3", "Annual subscription"]],
    targetCol: "I"
  });
  assert.equal(r6b.status, 200);
  assert.equal(r6b.json?.ok, true);
  assert.deepEqual(r6b.json?.values, ["企业客户续约", "紧急交付需求", "年度订阅"]);
  console.log("[6/7] PASS E-09 use_preview + E-06 batch-generate");

  // 7) E-09 column_splitting/detect & column_splitting/extract over AESGCM
  const splitDetectReq = makeAesGcmRequest(pubPem, encId, {
    stream_generation: true,
    column_data: { origin_column_content: ["上海-浦东", "深圳-南山", "北京-海淀"] }
  });
  const r7a = await reqJson(PORT, "/office/v5/ai/sheetpilot/column_splitting/detect", "POST", splitDetectReq.body, splitDetectReq.headers);
  assert.equal(r7a.status, 200);
  assert.equal(r7a.json?.code, 0);
  const dec7a = splitDetectReq.decryptData(r7a.json.data);
  assert.equal(dec7a?.preview_result_status, "valid_preview");
  assert.deepEqual(dec7a?.column_analyze_result?.table_header, ["城市", "区域"]);
  assert.deepEqual(dec7a?.column_analyze_result?.table_content?.[0], ["上海", "浦东"]);

  const splitExtractReq = makeAesGcmRequest(pubPem, encId, {
    column_data: {
      origin_column_content: ["上海-浦东", "深圳-南山", "北京-海淀"],
      split_table_header: ["城市", "区域"]
    }
  });
  const r7b = await reqJson(PORT, "/office/v5/ai/sheetpilot/column_splitting/extract", "POST", splitExtractReq.body, splitExtractReq.headers);
  assert.equal(r7b.status, 200);
  const dec7b = splitExtractReq.decryptData(r7b.json.data);
  assert.equal(Array.isArray(dec7b?.column_split_result), true);
  assert.deepEqual(dec7b?.column_split_result?.[1]?.split_content, ["深圳", "南山"]);
  console.log("[7/7] PASS E-09 column_splitting/detect & extract AESGCM");

  console.log("ALL 7/7 STAGE64 TOOLS SELFTESTS PASSED");
} finally {
  if (child) { try { child.kill(); } catch { /* ignore */ } }
  try { mockSrv.close(); } catch { /* ignore */ }
  await rm(tempDir, { recursive: true, force: true }).catch(() => {});
}
