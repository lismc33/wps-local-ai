// stage47_v2_crypto_selftest.mjs — /api/v2/* AES-256-CBC 加解密往返自测（使用实机抓包密文）
import assert from "node:assert/strict";
import {
  V2_AES_KEY,
  V2_AES_IV,
  computeContentMd5,
  encryptV2Payload,
  decryptV2Payload,
  decodeV2Request
} from "./v2-crypto.mjs";

const REAL_SESSION_CREATE_CT =
  "ZEdPf8DOGaHIiO0gyUHl6TyDMighY7uLUqzPkLpQLMoU7sJ4xGcybXQacUuK4pbPbB6NBJqzpz/tuD5+/WgwaDkPk8vjZFkwyYpALxWs1ieIrwJt1hShhu5ZrGoYKhcXDnYbIIKMtLrxxVgg2zC9frOZMi+59ZkjoA9MqCJ3KU0hwTSCJK6RsI7rIio9TPTVSPKrwCoCarYgF5jZui6eKA==";
const REAL_SESSION_CREATE_MD5 = "Y2IzNDg3ZDgxNGRiOTMzYmFhNWMwMTFjZjcyODkwMzE=";

// 1. Key / IV length check
assert.equal(V2_AES_KEY.length, 32, "AES-256 key must be 32 bytes");
assert.equal(V2_AES_IV.length, 16, "AES-CBC IV must be 16 bytes");
console.log("[1/4] Key(32B) & IV(16B) lengths OK.");

// 2. Content-MD5 verification against real captured header
assert.equal(computeContentMd5(REAL_SESSION_CREATE_CT), REAL_SESSION_CREATE_MD5, "Content-MD5 mismatch");
console.log("[2/4] Content-MD5 matches real captured header OK.");

// 3. Decrypt real captured /api/v2/session/create ciphertext & re-encrypt byte-for-byte
const dec = decryptV2Payload(REAL_SESSION_CREATE_CT);
assert.ok(dec && dec.body, "decryptV2Payload failed on real ciphertext");
assert.equal(dec.body?.platform_info?.component, "et", "component must be et");
assert.equal(dec.body?.scenes?.[0]?.symbol, "wps_et_formula", "scene symbol must be wps_et_formula");
assert.equal(encryptV2Payload(dec.raw), REAL_SESSION_CREATE_CT, "re-encrypted ciphertext must match byte-for-byte");
console.log("[3/4] Real /api/v2/session/create decrypt + byte-for-byte re-encrypt OK.");

// 4. Plaintext fallback & response data round-trip
const plain = decodeV2Request('{"question":"求A1到A10的和"}');
assert.equal(plain.encrypted, false);
assert.equal(plain.body.question, "求A1到A10的和");
const respObj = { chat_sess_id: "v2-test-1", session_id: "v2-test-1", formula_res: "=SUM(A1:A10)" };
const respEnc = encryptV2Payload(respObj);
const respDec = decryptV2Payload(respEnc);
assert.deepEqual(respDec.body, respObj);
console.log("[4/4] Plaintext fallback & response round-trip OK.");
console.log("ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED");
