// v2-crypto.mjs — WPS aiapichatserver /api/v2/* 应用层 AES-256-CBC 加解密（stage47）
// 协议来源：WPS 12.1.0.30323 office6\addons\kaichatclient\kaichatclient.dll 实测（0xe960 / 0x114f0 / 0x1c310）：
//   - 算法：AES-256-CBC，PKCS7 填充，Base64 编码
//   - 密钥（固定 32B）：base64("6oaF6BDwssZ0LCFHwfH5/BwuH3b4aozGg1xItseFti0=")
//   - IV  （固定 16B）：ASCII "MrXV3TbViNAP8vgC"
//   - 请求体：整包 Base64 密文，附带头 Content-MD5 = base64(hex_md5(ciphertext))
//   - 响应体：JSON 信封 { code: 0, result: "ok", msg: "", data: "<base64密文>" }
//   - 开关：默认启用；DSH_V2_CRYPTO=0 时退回明文直通

import { createCipheriv, createDecipheriv, createHash } from "node:crypto";

export const V2_AES_KEY = Buffer.from("6oaF6BDwssZ0LCFHwfH5/BwuH3b4aozGg1xItseFti0=", "base64");
export const V2_AES_IV = Buffer.from("MrXV3TbViNAP8vgC", "ascii");

export function isV2CryptoEnabled() {
  return process.env.DSH_V2_CRYPTO !== "0";
}

export function computeContentMd5(text) {
  const hex = createHash("md5").update(String(text || ""), "utf8").digest("hex");
  return Buffer.from(hex, "utf8").toString("base64");
}

export function encryptV2Payload(plain) {
  const str = typeof plain === "string" ? plain : JSON.stringify(plain);
  const cipher = createCipheriv("aes-256-cbc", V2_AES_KEY, V2_AES_IV);
  return Buffer.concat([cipher.update(str, "utf8"), cipher.final()]).toString("base64");
}

export function decryptV2Payload(b64Text) {
  const trimmed = String(b64Text || "").trim();
  if (!trimmed || trimmed.startsWith("{") || trimmed.startsWith("[")) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(trimmed) || trimmed.length % 4 !== 0) return null;
  try {
    const raw = Buffer.from(trimmed, "base64");
    if (!raw.length || raw.length % 16 !== 0) return null;
    const decipher = createDecipheriv("aes-256-cbc", V2_AES_KEY, V2_AES_IV);
    const plain = Buffer.concat([decipher.update(raw), decipher.final()]).toString("utf8");
    const body = JSON.parse(plain);
    return { body, raw: plain };
  } catch {
    return null;
  }
}

export function decodeV2Request(rawText) {
  if (isV2CryptoEnabled()) {
    const dec = decryptV2Payload(rawText);
    if (dec) return { encrypted: true, body: dec.body, raw: dec.raw };
  }
  if (rawText) {
    try {
      return { encrypted: false, body: JSON.parse(rawText), raw: rawText };
    } catch { /* ignore */ }
  }
  return { encrypted: false, body: {}, raw: "" };
}
