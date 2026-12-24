#!/usr/bin/env node
// stage42_entitlement_selftest.mjs — 统一权益桩全隔离自测（临时配置/随机端口/临时请求日志/Mock 上游，零污染）
// 用法：.\runtime\node.exe gateway\stage42_entitlement_selftest.mjs
// 断言：
//   1) POST /privilege_auth/v2/can_use → 200，data.ai_available===true && data.reason_code===1001 && data.can_continue===true
//   2) 请求带 Cookie 时不会转发或写入日志（日志无 cookie 字段值，只有 <redacted>）
//   3) /office/v5/ai/ingress/privilege/auth 字段完整（与 stage38 et-bridge 字段一致）
//   4) POST /office/v5/ai/ext/config/function_list（样本 body）→ functions 非空且逐项 is_open:true/has_privilege:true，vip:false、need_pay:false
//   5) DSH_ENTITLEMENT_STUB=0 时 can_use 不再命中桩（回退对照：不 200 放行档位）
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

function startMockUpstream() {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    calls++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "mock upstream should never be hit by entitlement stub" }));
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, callsRef: () => calls }));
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
  const init = { method, headers: { ...headers } };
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
    text,
    json: (() => { try { return JSON.parse(text); } catch { return null; } })()
  };
}

async function startGateway({ tmpDir, gwPort, mock, stubEnabled }) {
  const cfgPath = join(tmpDir, `config-${stubEnabled ? "on" : "off"}.json`);
  const reqLog = join(tmpDir, `wps_requests-${stubEnabled ? "on" : "off"}.jsonl`);
  const hookDir = join(tmpDir, `hook-${stubEnabled ? "on" : "off"}`);
  const keyFile = join(tmpDir, `ai-key-${stubEnabled ? "on" : "off"}.pem`);
  await writeFile(cfgPath, JSON.stringify({
    host: "127.0.0.1",
    port: gwPort,
    suite: "wps",
    allowWrite: true,
    model: { provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-model", temperature: 0.2 },
    modelProfiles: {
      api: { label: "Mock", provider: "openai-compatible", baseUrl: mock.baseUrl, apiKey: "sk-test", name: "mock-model", temperature: 0.2 }
    }
  }, null, 2), "utf8");
  const env = {
    ...process.env,
    DSH_GATEWAY_CONFIG: cfgPath,
    GATEWAY_PORT: String(gwPort),
    DSH_WPS_REQ_LOG: reqLog,
    DSH_HOOK_DIR: hookDir,
    DSH_AI_KEY_FILE: keyFile
  };
  if (!stubEnabled) env.DSH_ENTITLEMENT_STUB = "0";
  const proc = spawn(NODE, [GATEWAY_SCRIPT], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  const url = `http://127.0.0.1:${gwPort}`;
  await waitForHealth(url);
  return { proc, url, reqLog };
}

async function main() {
  const tmpDir = await mkdtemp(join(os.tmpdir(), "dsh-stage42-ent-"));
  const mockUp = await startMockUpstream();
  const mock = { baseUrl: `http://127.0.0.1:${mockUp.server.address().port}/v1` };
  let gw1 = null;
  let gw2 = null;
  try {
    /* ---------- 1~3：桩开启 ---------- */
    const portOn = await getFreePort();
    gw1 = await startGateway({ tmpDir, gwPort: portOn, mock, stubEnabled: true });
    console.log(`[1/5] Isolated gateway (stub ON) healthy on ${gw1.url}`);

    // 1) can_use 放行档位
    const canUse = await reqRaw(gw1.url, "/privilege_auth/v2/can_use", {
      headers: { "client-type": "p_wps_wpsoffice_ET" },
      body: {
        product_name: "p_wps_wpsoffice_ET",
        intention_code: "ketai_formula",
        mode: "apply",
        is_open_trial: false,
        expect_deduct_count: 1
      }
    });
    assert.equal(canUse.status, 200);
    assert.equal(canUse.json?.code, 0);
    assert.equal(canUse.json?.result, "ok");
    assert.equal(canUse.json?.ai_available, true);
    assert.equal(canUse.json?.reason_code, 1001);
    assert.equal(canUse.json?.data?.ai_available, true);
    assert.equal(canUse.json?.data?.reason_code, 1001);
    assert.equal(canUse.json?.data?.can_continue, true);
    assert.equal(canUse.json?.data?.has_privilege, true);
    assert.equal(canUse.json?.data?.is_agree, true);
    assert.equal(canUse.json?.data?.success, true);
    assert.equal(canUse.json?.data?.is_post_auth, false);
    assert.equal(canUse.json?.data?.is_sign_privacy, true);
    assert.equal(canUse.json?.data?.limit_code, 0);
    assert.equal(canUse.json?.data?.is_open_trial, false);
    assert.deepEqual(canUse.json?.data?.check_flow_ext?.tiance, { show: false, need_auth: false });
    assert.equal(canUse.json?.data?.last_reason_code, 0);
    assert.ok(Number.isFinite(canUse.json?.data?.reason_code) && canUse.json.data.reason_code > 0 && canUse.json.data.reason_code < 2000, "reason_code must be >0 and <2000");
    assert.equal(!!canUse.json.data.ai_available && !!canUse.json.data.reason_code && canUse.json.data.reason_code < 2000, true, "toolbox checkAtomicPrivilege decision must be true");
    console.log("[2/5] POST /privilege_auth/v2/can_use grant OK (ai_available=true, reason_code=1001, can_continue=true, toolbox decision=true)");

    // 2) Cookie 不转发不落日志
    const withCookie = await reqRaw(gw1.url, "/privilege_auth/v2/can_use", {
      headers: { cookie: "wps_sid=STAGE42_SECRET_SID_VALUE; other=1" },
      body: { product_name: "p_wps_wpsoffice_PDF", intention_code: "pdf_summarize" }
    });
    assert.equal(withCookie.status, 200);
    assert.equal(withCookie.json?.data?.ai_available, true);
    await new Promise((r) => setTimeout(r, 300));
    const logText = await readFile(gw1.reqLog, "utf8");
    assert.ok(logText.includes("/privilege_auth/v2/can_use"), "can_use must be recorded in wps_requests log");
    assert.equal(logText.includes("STAGE42_SECRET_SID_VALUE"), false, "raw cookie value must never reach the log");
    assert.match(logText, /"cookie":"<redacted>"/, "cookie header must be redacted in the log");
    console.log("[3/5] Cookie request handled locally; log has can_use record with cookie redacted, no leak");

    // 3) ingress/privilege/auth 字段完整（stage38 一致口径）
    const ingress = await reqRaw(gw1.url, "/office/v5/ai/ingress/privilege/auth", { body: { product_name: "wps_et" } });
    assert.equal(ingress.status, 200);
    assert.equal(ingress.json?.code, 0);
    assert.equal(ingress.json?.data?.reason_code, 1001);
    assert.equal(ingress.json?.data?.last_reason_code, undefined);
    assert.equal(ingress.json?.data?.can_continue, true);
    assert.equal(ingress.json?.data?.has_privilege, true);
    assert.equal(ingress.json?.data?.is_agree, true);
    assert.equal(ingress.json?.data?.success, true);

    // 3b) 未枚举子路径：兼容档位（不 404 / 不 500）
    const otherPriv = await reqRaw(gw1.url, "/privilege_auth/v2/unknown_future_check", { body: {} });
    assert.equal(otherPriv.status, 200);
    assert.equal(otherPriv.json?.data?.ai_available, true);

    // 3c) stage45: POST /vas_user_credit/v2/report -> 200 code:0
    const creditRep = await reqRaw(gw1.url, "/vas_user_credit/v2/report", {
      headers: { cookie: "wps_sid=STAGE45_CREDIT_SECRET" },
      body: { product_name: "p_wps_wpsoffice_ET", intention_code: "ketai_formula", count: 1 }
    });
    assert.equal(creditRep.status, 200);
    assert.equal(creditRep.json?.code, 0);
    assert.equal(creditRep.json?.result, "success");
    assert.deepEqual(creditRep.json?.data, {});
    console.log("[4/5] ingress/privilege/auth fields complete; unknown /privilege_auth/v2/* compat OK; /vas_user_credit/v2/report -> 200 code=0 OK");

    // 4) function_list（样本 body）：functions 非空 + 逐项 is_open/has_privilege + vip/need_pay=false
    const fnList = await reqRaw(gw1.url, "/office/v5/ai/ext/config/function_list", {
      body: { conf_symbol: "pc_wps_decision", conf_filters: { conf_version: "1" } }
    });
    assert.equal(fnList.status, 200);
    assert.equal(fnList.json?.code, 0);
    assert.equal(fnList.json?.result, "success");
    const fnData = fnList.json?.data || {};
    assert.ok(Array.isArray(fnData.list) && fnData.list.length > 0, "data.list must be non-empty (embedded template shape)");
    assert.ok(Array.isArray(fnData.functions) && fnData.functions.length > 0, "data.functions must be non-empty");
    for (const f of fnData.functions) {
      assert.equal(f.is_open, true);
      assert.equal(f.has_privilege, true);
    }
    assert.equal(fnData.vip, false);
    assert.equal(fnData.need_pay, false);
    assert.equal(fnData.conf_symbol, "pc_wps_decision");
    assert.deepEqual(fnData.conf_filters, { conf_version: "1" });
    assert.ok(Array.isArray(fnData.list_view_rule_configs));
    assert.ok(fnData.i18n && typeof fnData.i18n === "object");
    console.log(`[5/5a] function_list (stub ON) OK: list=${fnData.list.length} functions=${fnData.functions.length}, vip=false, need_pay=false, conf_symbol echoed`);

    // 5b) CORS preflight：shim 改写到 127.0.0.1:8788 后会先发 OPTIONS，必须放行 can_use 实际头
    const preRes = await fetch(`${gw1.url}/privilege_auth/v2/can_use`, {
      method: "OPTIONS",
      headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type, client-ver, client-chan, client-lang, x-request-id" }
    });
    assert.equal(preRes.status, 204);
    const allowHeaders = String(preRes.headers.get("access-control-allow-headers") || "");
    for (const h of ["content-type", "client-ver", "client-chan", "client-lang", "x-request-id"]) {
      assert.ok(allowHeaders.toLowerCase().includes(h), `CORS allow-headers must include ${h}`);
    }
    console.log(`[5/5b] OPTIONS preflight OK: access-control-allow-headers includes content-type/client-ver/client-chan/client-lang/x-request-id`);

    // 5c) x-encryption-* 请求必须不 500 且不出现 data:<enc> 包装（真 RSA+AESCBC 整包加密后可解密 JSON.parse）
    const { createCipheriv, createDecipheriv, publicEncrypt, constants: cryptoConstants } = await import("node:crypto");
    const encInfoRes = await reqRaw(gw1.url, "/office/v5/commons/security/encryption/info?app_key=ai", { method: "GET" });
    assert.equal(encInfoRes.status, 200);
    const pubPem = Buffer.from(String(encInfoRes.json?.data?.public_key || ""), "base64").toString("utf8");
    assert.ok(pubPem.includes("BEGIN RSA PUBLIC KEY"), "gateway encryption/info must return PKCS#1 RSA public key");
    const aesKey = "0123456789abcdef0123456789abcdef"; // 32 bytes for aes-256-cbc
    const aesIv = "abcdef0123456789"; // 16 bytes
    const paramPlain = JSON.stringify({ private_key: Buffer.from(aesKey, "utf8").toString("base64"), iv: aesIv });
    const encParamB64 = publicEncrypt(
      { key: pubPem, padding: cryptoConstants.RSA_PKCS1_PADDING },
      Buffer.from(paramPlain, "utf8")
    ).toString("base64");
    const cipher = createCipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(aesIv, "utf8"));
    const encBodyB64 = Buffer.concat([
      cipher.update(JSON.stringify({ product_name: "p_wps_wpsoffice_ET", intention_code: "ketai_formula" }), "utf8"),
      cipher.final()
    ]).toString("base64");
    const encProbe = await fetch(`${gw1.url}/privilege_auth/v2/can_use`, {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        "x-encryption-algorithm": "AESCBC",
        "x-encryption-app-key": "ai",
        "x-encryption-param": encParamB64
      },
      body: encBodyB64
    });
    assert.equal(encProbe.status, 200);
    const encText = await encProbe.text();
    let parsedEncText = null;
    try { parsedEncText = JSON.parse(encText); } catch { parsedEncText = null; }
    assert.equal(parsedEncText, null, "encrypted response must be whole-body ciphertext, not JSON envelope with data:<enc>");
    assert.ok(!encText.includes("\"data\":"), "encrypted response must not have plaintext data wrapper");
    const decipher = createDecipheriv("aes-256-cbc", Buffer.from(aesKey, "utf8"), Buffer.from(aesIv, "utf8"));
    const decryptedJsonStr = Buffer.concat([
      decipher.update(Buffer.from(encText.trim(), "base64")),
      decipher.final()
    ]).toString("utf8");
    const decoded = JSON.parse(decryptedJsonStr);
    assert.equal(decoded?.code, 0);
    assert.equal(decoded?.data?.ai_available, true);
    assert.equal(decoded?.data?.reason_code, 1001);
    assert.equal(decoded?.data?.last_reason_code, 0);
    console.log(`[5/5c] x-encryption-* OK: status=${encProbe.status}, whole-body AESCBC decrypted -> code=0 reason_code=${decoded.data.reason_code}`);
    console.log("ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub ON phase)");
    console.log(`STAGE42-MARKER stub_on_ok upstream_calls=${mockUp.callsRef()}`);

    /* ---------- 5：桩关闭回退对照（独立网关实例） ---------- */
    const portOff = await getFreePort();
    gw2 = await startGateway({ tmpDir, gwPort: portOff, mock, stubEnabled: false });
    const canUseOff = await reqRaw(gw2.url, "/privilege_auth/v2/can_use", { body: { product_name: "p_wps_wpsoffice_ET" } });
    // 关闭桩后：该路径不属于任何 bridge，也不是 /api /v1 /addins 静态路径 → serveStatic 404 兜底（即“不再命中桩”）
    assert.ok(canUseOff.status !== 200 || canUseOff.json?.data?.ai_available === undefined,
      "with stub disabled, can_use must NOT be served by the entitlement stub");
    assert.equal(canUseOff.json?.data?.ai_available, undefined);
    const creditOff = await reqRaw(gw2.url, "/vas_user_credit/v2/report", { body: {} });
    assert.notEqual(creditOff.status, 200, "with stub disabled, /vas_user_credit/v2/report must NOT return 200");
    console.log(`STAGE42-MARKER stub_off_ok status=${canUseOff.status} creditOff=${creditOff.status} (fallback path, stub not hit)`);
    console.log("ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)");
  } finally {
    for (const gw of [gw1, gw2]) {
      if (gw && gw.proc && !gw.proc.killed) gw.proc.kill();
    }
    mockUp.server.close();
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("STAGE42 ENTITLEMENT SELFTEST FAILED:", err);
  process.exit(1);
});
