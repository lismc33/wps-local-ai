/*
 * ai-encryption.mjs — WPS AI「加密信息」端点 + 请求解密 / 响应加密（stage29 / 阶段 6）。
 *
 * 为什么需要：官方「历史会话」侧栏打开时先 GET /office/v5/commons/security/encryption/info?app_key=ai
 * （kwebaihistorysession entry.js @476875 initConfig：`if(!r.data) throw new Error("invalid config")`，
 *  `if(!l.public_key || !l.ttl && !l.id) throw new Error("invalid public key")`）。
 * 此前网关对该路径返回 404 → initConfig 失败 → 侧栏在发 sessions/list 之前就报「网络异常」。
 *
 * 官方响应样本（hook/compose_resp_real.jsonl 2026-12-20T00:33:16Z，stage25 透传采集）：
 *   {"code":0,"msg":"success","data":{"algorithm":"RSA","public_key":"<base64(PEM PKCS#1 'BEGIN RSA PUBLIC KEY')>",
 *    "private_key":"","expires":<ms>,"ttl":3600000,"id":"<uuid>"},"more":null}
 *
 * SDK 侧加密流程（entry.js 模块 7628 / 3157 静态实测）：
 *   setHeaderParams: key = 32 个随机字符（CHARSET），iv = 16 个随机字符；
 *                   params = JSON.stringify({ private_key: btoa(key), iv });
 *                   Encryption-Parameters = RSA_PKCS1_v1_5_encrypt(public_key, params)
 *   encrypt:        body = base64(AES-256-CBC(key, iv, PKCS7, JSON))，
 *                   头：X-Encryption-Algorithm: AESCBC / X-Encryption-App-Key: ai /
 *                       X-Encryption-Param / X-Encryption-Public-Key / X-Encryption-ID / Content-Type: text/plain
 *   decrypt(响应):  AES-256-CBC(key, iv) 解 base64 正文。
 * 宿主原生路径（CopilotIpcClient.Session.*）使用 X-Encryption-Algorithm: AESGCM，参数封装细节未公开，
 * 这里做 best-effort（RSA PKCS1v15 / OAEP-SHA1 / OAEP-SHA256 轮询 + GCM 尾部 tag），失败则按明文路径处理
 * （宿主自身会回退到 JS 明文路径，wps_requests.jsonl 2026-12-20T06:01:00Z 实证）。
 *
 * 密钥：本地生成 RSA-2048，持久化在 .cache/ai-encryption-key.pem（重启不变）。私钥仅网关本地使用，不出网。
 */

import {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey,
  generateKeyPairSync, privateDecrypt, constants, randomUUID
} from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KEY_FILE = process.env.DSH_AI_KEY_FILE || join(ROOT, ".cache", "ai-encryption-key.pem");
const KEY_ID_FILE = KEY_FILE + ".id";
const TTL_MS = 3600000;

let keyPair = null;
let keyId = "";

async function ensureKeys() {
  if (keyPair?.publicKey && keyPair?.privateKey) return keyPair;
  let privPem = null;
  try {
    privPem = await readFile(KEY_FILE, "utf8");
    keyId = (await readFile(KEY_ID_FILE, "utf8")).trim();
  } catch {
    privPem = null;
  }
  if (!privPem || !keyId) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    privPem = privateKey.export({ type: "pkcs8", format: "pem" });
    keyId = randomUUID();
    await mkdir(join(ROOT, ".cache"), { recursive: true });
    await writeFile(KEY_FILE, privPem, "utf8");
    await writeFile(KEY_ID_FILE, keyId, "utf8");
  }
  const privateKey = createPrivateKey(privPem);
  keyPair = { privateKey, publicKey: createPublicKey(privateKey) };
  return keyPair;
}

/** 官方格式：
 * - 原生 kaichatclient.DLL（User-Agent === "Mozilla/5.0"，经 ksolite!KRsaEncrypt::rsaEncrypt / CryptoPP::RSAFunction::Load）：
 *   要求 X.509 SPKI DER（MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A...）包裹在 "-----BEGIN RSA PUBLIC KEY-----" 头尾中（与官方服务器实测完全一致）。
 * - WebView JSEncrypt 与 Node/OpenSSL 标准客户端：使用标准 PKCS#1 "-----BEGIN RSA PUBLIC KEY-----"。 */
export async function getEncryptionInfo(req = null) {
  const { publicKey } = await ensureKeys();
  const ua = String(req?.headers?.["user-agent"] || "").trim();
  const isNativeQt = ua === "Mozilla/5.0";
  let pem;
  if (isNativeQt) {
    const spkiPem = publicKey.export({ type: "spki", format: "pem" }).replace(/\r\n/g, "\n");
    pem = spkiPem
      .replace("-----BEGIN PUBLIC KEY-----", "-----BEGIN RSA PUBLIC KEY-----")
      .replace("-----END PUBLIC KEY-----", "-----END RSA PUBLIC KEY-----");
  } else {
    pem = publicKey.export({ type: "pkcs1", format: "pem" }).replace(/\r\n/g, "\n");
  }
  return {
    algorithm: "RSA",
    public_key: Buffer.from(pem, "utf8").toString("base64"),
    private_key: "",
    expires: Date.now() + TTL_MS,
    ttl: TTL_MS,
    id: keyId
  };
}

function rsaDecrypt(paramB64) {
  const buf = Buffer.from(String(paramB64 || ""), "base64");
  if (!buf.length) return null;
  const paddings = [
    ["pkcs1", { padding: constants.RSA_PKCS1_PADDING }],
    ["oaep-sha1", { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" }],
    ["oaep-sha256", { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }]
  ];
  for (const [name, opt] of paddings) {
    try {
      return { name, text: privateDecrypt({ key: keyPair.privateKey, ...opt }, buf).toString("utf8") };
    } catch { /* try next padding */ }
  }
  return null;
}

/** 从 RSA 解出的参数文本里取 key / iv / tag（兼容 JS 的 {private_key:btoa(key), iv} 与原生 AESGCM {private_key, nonce}）。 */
function parseParams(text, alg = "") {
  let obj = null;
  try { obj = JSON.parse(text); } catch { obj = null; }
  if (obj && typeof obj === "object") {
    const pk = obj.private_key ?? obj.key ?? obj.aes_key ?? obj.secret ?? "";
    const iv = obj.iv ?? obj.nonce ?? "";
    const out = {};
    if (typeof pk === "string" && pk) {
      const b64Key = Buffer.from(pk, "base64");
      const rawKey = Buffer.from(pk, "utf8");
      if (b64Key.length === 32 || b64Key.length === 16 || b64Key.length === 24) out.key = b64Key;
      else if (rawKey.length === 32 || rawKey.length === 16 || rawKey.length === 24) out.key = rawKey;
      else out.key = b64Key.length ? b64Key : rawKey;
    }
    if (typeof iv === "string" && iv) {
      const rawUtf8 = Buffer.from(iv, "utf8");
      const b64 = Buffer.from(iv, "base64");
      if (alg === "AESGCM") {
        // kaichatclient.DLL（CryptoPP GCM）把 JSON 中的 nonce 字符串原文（24 字节 base64 ASCII）直接作为 GCM IV
        out.iv = rawUtf8;
        out.ivCandidates = [rawUtf8];
        if (b64.length >= 12 && !b64.equals(rawUtf8)) out.ivCandidates.push(b64);
        if (rawUtf8.length > 12) out.ivCandidates.push(rawUtf8.subarray(0, 12));
        if (b64.length > 12) out.ivCandidates.push(b64.subarray(0, 12));
      } else {
        if (rawUtf8.length === 16) out.iv = rawUtf8;
        else if (b64.length === 16) out.iv = b64;
        else if (b64.length >= 12) out.iv = b64;
        else out.iv = rawUtf8;
      }
    }
    if (typeof obj.tag === "string" && obj.tag) out.tag = Buffer.from(obj.tag, "base64");
    return out.key && out.iv ? out : null;
  }
  const s = String(text || "");
  if (s.length >= 48) return { key: Buffer.from(s.slice(0, 32), "utf8"), iv: Buffer.from(s.slice(32, 48), "utf8") };
  return null;
}

/**
 * 解密一个加密请求。返回 { body: object|null, ctx } 或 null（不是加密请求 / 解不开）。
 *  ctx 用于响应加密：{ algorithm, key, iv }
 */
export async function decryptRequest(req, bodyText) {
  const h = req.headers;
  const alg = String(h["x-encryption-algorithm"] || "").toUpperCase();
  if (!alg) return null;
  await ensureKeys();
  const rsa = rsaDecrypt(h["x-encryption-param"]);
  if (!rsa) return { body: null, ctx: null, error: "rsa decrypt failed" };
  const params = parseParams(rsa.text, alg);
  if (!params) return { body: null, ctx: null, error: "params parse failed" };
  const keyBuf = Buffer.isBuffer(params.key) ? params.key : Buffer.from(params.key, "utf8");
  const trimmedBody = String(bodyText || "").trim();
  if (!trimmedBody) {
    return { body: {}, ctx: { algorithm: alg, key: keyBuf, iv: params.iv, rsa: rsa.name }, raw: "" };
  }
  const data = Buffer.from(trimmedBody, "base64");
  let plain;
  let matchedIv = params.iv;
  try {
    if (alg === "AESCBC") {
      const cipherAlg = keyBuf.length === 16 ? "aes-128-cbc" : keyBuf.length === 24 ? "aes-192-cbc" : "aes-256-cbc";
      const d = createDecipheriv(cipherAlg, keyBuf, params.iv);
      plain = Buffer.concat([d.update(data), d.final()]);
    } else {
      const tag = params.tag || data.subarray(data.length - 16);
      const ct = params.tag ? data : data.subarray(0, data.length - 16);
      const cipherAlg = keyBuf.length === 16 ? "aes-128-gcm" : keyBuf.length === 24 ? "aes-192-gcm" : "aes-256-gcm";
      const ivList = params.ivCandidates && params.ivCandidates.length ? params.ivCandidates : [params.iv];
      let lastErr = null;
      for (const iv of ivList) {
        try {
          const d = createDecipheriv(cipherAlg, keyBuf, iv);
          d.setAuthTag(tag);
          plain = Buffer.concat([d.update(ct), d.final()]);
          matchedIv = iv;
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (lastErr) throw lastErr;
    }
  } catch (e) {
    return { body: null, ctx: null, error: `${alg} decrypt failed: ${e && e.message}` };
  }
  let body = null;
  try { body = JSON.parse(plain.toString("utf8")); } catch { body = null; }
  return { body, ctx: { algorithm: alg, key: keyBuf, iv: matchedIv, rsa: rsa.name }, raw: plain.toString("utf8") };
}

/** 把响应正文按请求的加密上下文加密；未知算法返回 null → 调用方发明文。 */
export function encryptResponse(text, ctx) {
  if (!ctx) return null;
  try {
    const keyBuf = Buffer.isBuffer(ctx.key) ? ctx.key : Buffer.from(ctx.key, "utf8");
    if (ctx.algorithm === "AESCBC") {
      const cipherAlg = keyBuf.length === 16 ? "aes-128-cbc" : keyBuf.length === 24 ? "aes-192-cbc" : "aes-256-cbc";
      const c = createCipheriv(cipherAlg, keyBuf, ctx.iv);
      return Buffer.concat([c.update(String(text), "utf8"), c.final()]).toString("base64");
    }
    if (ctx.algorithm === "AESGCM") {
      const cipherAlg = keyBuf.length === 16 ? "aes-128-gcm" : keyBuf.length === 24 ? "aes-192-gcm" : "aes-256-gcm";
      const c = createCipheriv(cipherAlg, keyBuf, ctx.iv);
      const enc = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
      return Buffer.concat([enc, c.getAuthTag()]).toString("base64");
    }
  } catch { /* fall through to plaintext */ }
  return null;
}
