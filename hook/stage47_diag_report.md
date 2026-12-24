# Stage 47（42-E）加密信道与 PDF 上传链路诊断报告

- 日期：2026-12-22
- 基线版本：WPS Office `12.1.0.30323`（`et.exe` / `wpspdf.exe` / `wps.exe`）
- 探针模式：`DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1`（只读，绝不修改原生返回值/参数；全部地址运行时按模块基址 + 导出名解析）

---

## 一、Excel `/api/v2/*` 加密信道探针观测与选定方案

### 1.1 只读探针与观测结果
在 `hook\stage24_rewrite.js`（`ENT_DIAG2` 体系内，保留 selfcheck 合法态）按导出名解析 `ksolite.dll` 的：
- `?aesEncryptCBCMode@KAesEncrypt@@SA_NAEBVQByteArray@kso_qt@@00AEAVQString@3@@Z`
- `?aesDecryptCBCMode@KAesEncrypt@@SA_NAEBVQByteArray@kso_qt@@0AEBVQString@3@AEAV23@@Z`

同时挂接 `Qt5NetworkKso!QNetworkAccessManager::createRequest`（只读记录 HTTP method + URL）。

实测在 `et.exe` 点击「AI 写公式」与「AI 条件格式」时捕获到前 5 次 `KAesEncrypt::aesEncryptCBCMode` 调用，结果如下：
- **算法**：AES-256-CBC + PKCS#7 padding + Base64 编码
- **Key**：长度 **32 字节（固定，跨请求不变）**，Base64：`6oaF6BDwssZ0LCFHwfH5/BwuH3b4aozGg1xItseFti0=`（HEX 前 8 字节 `ea8685e810f0b2c6...`）
- **IV**：长度 **16 字节（固定，跨请求不变）**，ASCII：`MrXV3TbViNAP8vgC`
- **完整性校验头**：客户端发送 `content-md5: base64(hex_md5(ciphertext))`
- **响应封装**：单行紧凑 JSON `{"code":0,"result":"ok","msg":"","data":"<base64(AES256CBC(data_json))>"}`

### 1.2 选定方案（纯网关透明加解密，零原生行为改动）
因为 Key/IV 固定，按任务 A2 优先级选定**纯网关侧实现**：
- 新增 `gateway\v2-crypto.mjs`（Node 内置 `crypto`，支持 `DSH_V2_CRYPTO=0` 一键关闭回退）；
- 在 `gateway\et-bridge.mjs` 分发 `/api/v2/*` 前自动解码密文请求体（保留明文回退，非密文请求按原样处理），响应时按客户端期望格式加密 `data` 字段并生成 `Content-MD5` 头；
- 新增 `gateway\stage47_v2_crypto_selftest.mjs` 使用真实抓取密文与固定 Key/IV 完成 4/4 往返与篡改校验。

---

## 二、V5 RSA + AESGCM 协议与 `60003` 根因定位

在打通 `/api/v2/*` 后，Excel 写公式与 PDF 全文总结均进入 `kaichatclient.DLL` 发起的 `/office/v5/*` 链路，并在该处暴露两个共同断点：

1. **多行 JSON 触发 `60003`（`KSessionManager::parseSessionData errorCode: 60003`）**：
   - 经 `ksolite!KxLoggerLite::writeInfo` 只读日志探针与 `kaichatclient.DLL` 分析确认：`wrapStreamCallback` 会按 `\n` 切分 HTTP 响应体再调用 `QJsonDocument::fromJson()`。
   - 网关原有 `sendJson` 使用 `JSON.stringify(obj, null, 2)` 格式化输出，导致第 1 行仅为 `"{"`，解析失败报 `0xea63`（60003）。
   - 修复：`gateway\server.mjs`（`apiHistory`）、`gateway\et-bridge.mjs`、`gateway\pdf-bridge.mjs` 对原生 `AESGCM` / V5 JSON 响应统一输出**单行紧凑 `JSON.stringify(...)`**，并在 `/office/v5/ai/sessions/create` 补齐 `created_at`、`expire_at`、`expires_in: 3600`。
2. **原生 `kaichatclient.DLL` 的 RSA 公钥格式与 AESGCM IV 长度**：
   - `GET /office/v5/commons/security/encryption/info?app_key=ai`：原生 `ksolite!KRsaEncrypt::rsaEncrypt`（`CryptoPP::RSAFunction::Load`）与 WebView `JSEncrypt` 均要求 **X.509 SPKI DER 包装为 `-----BEGIN RSA PUBLIC KEY-----` / `-----END RSA PUBLIC KEY-----`**（与官方服务器格式完全一致）。
   - `AESGCM` 请求头 `X-Encryption-Param` 解出 `{private_key, nonce}` 后，密钥为 `fromBase64(private_key)`（32 字节），IV 为**完整 24 字节 UTF-8 `nonce` 字符串**（`ai-encryption.mjs` 优先尝试完整 24 字节并保留匹配 IV 于 `ctx.iv` 供响应加密使用）。

---

## 三、Excel 写公式 & 条件格式完整实测链路

### 3.1 Excel「AI 写公式」
- 真实请求序列：`POST /api/v2/session/create` → `GET /api/v2/session/message/list` → `POST /privilege_auth/v2/can_use` → `POST /api/v2/session/create` → `POST /api/v2/chat/completion`（意图识别 `RANGE_FORMULAS`）→ `POST /office/v5/ai/sessions/create`（AESGCM）→ `GET /office/v5/commons/security/encryption/info` → `POST /office/v5/ai/sheetpilot/data_agent/update_table`（AESGCM）→ `POST /office/v5/ai/sheetpilot/data_agent/formula_companion`（AESGCM）。
- 网关 `et-bridge.mjs` 调用本地模型生成公式，按 `formula_companion` SSE/AESGCM 协议返回 `=SUM(A1:A10)`；实机弹窗显示 `=SUM(A1:A10)`、公式栏写入 `=SUM(A1:A10)`、`C1` 自动求值 `550`。

### 3.2 Excel「AI 条件格式」
- 真实请求序列：`POST /api/v2/session/create` → `POST /api/v2/chatet/data_structured` → `POST /api/v2/chat/completion`（`intention: true, mode: "preview"` → 返回 `FORMATCONDITION`）→ `POST /api/v2/chat/completion`（`biz_symbol: "et_condition"`, `function_code: "et_minimax_jan_FORMATCONDITION"`）。
- `ketaiconditionalformat.dll` 校验返回中的 `excel_js_res.output` / `json_res.output` 与带围栏的 `FormatConditions.Add` JS 代码（含 `xlCellValue` / `xlGreater` 等 WPS JS API）。`et-bridge.mjs` 调用本地模型生成条件格式 JS 代码并在 `resultData` 与 `biz_body.biz_info` 中按客户端格式返回；实机选中 `A1:A10` 输入「大于50标红」后，`A6:A10`（60–100）立即高亮标红，底部弹出绿色「已完成标记」提示条。

---

## 四、PDF 本地文件「全文总结」实测上传与摘要链路

修复 `/office/v5/ai/sessions/create` 单行 JSON 响应后，在 `wpspdf.exe` 中点击「全文总结」，通过 `createRequest` 只读探针与 `wps_requests.jsonl` 捕获到完整真实链路：
1. `POST /privilege_auth/v2/can_use`（`x-client-component: pdf`）
2. `POST /office/v5/ai/sessions/create`（AESGCM 单行 JSON 响应）
3. `GET /office/v5/commons/security/encryption/info?app_key=ai`
4. `GET /office/v5/ai/generator/document/upload_url_batch?count=1`（返回本地上传 URL `http://127.0.0.1:8788/_dsh_upload/pdf/<uploadId>` 与 `file_id`）
5. `PUT /_dsh_upload/pdf/<uploadId>`（客户端把本地 PDF/纯文本字节上传至网关，网关落盘 `.cache\pdf-uploads\` 并支持纯 JS PDF 文本流 / FlateDecode 提取）
6. `GET /office/v5/commons/security/encryption/info?app_key=ai`
7. `POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`（请求体携带 `file_id`；网关读取 `.cache\pdf-uploads\` 中对应本地文件内容，调用本地模型并按 AESGCM SSE 流式返回中文摘要）

同时 `hook\stage31_network.js` 将 `karticlewebcloudsummary/mui/dist/(?:entry|index).html` 纳入 `pdfMainShim` 与设置浮层白名单。实机弹窗正确渲染基于 `stage47_test.pdf` 实际内容的中文全文摘要。

---

## 五、自测与 4 入口实机汇总

- 自动化自测 9/9 全通过：`stage42_entitlement` (7/7)、`stage43_shim` (7/7)、`stage38_excel` (7/7)、`stage39_ppt` (8/8)、`stage40_pdf` (8/8)、`stage36_mcp` (28/28)、`stage46_logging` (4/4)、`stage46_pdf_local` (2/2)、`stage47_v2_crypto` (4/4)。
- 4 入口实机全绿：
  1. Excel「AI 写公式」：`hook\stage47_shots\01_et_formula.png`（`=SUM(A1:A10)`，`C1=550`）
  2. Excel「AI 条件格式」：`hook\stage47_shots\02_et_conditional.png`（`A6:A10` 标红 +「已完成标记」）
  3. PDF「全文总结」：`hook\stage47_shots\03_pdf_summarize.png`（本地模型中文摘要）
  4. PDF「划选解释」回归：`hook\stage47_shots\04_pdf_explain.png`（侧栏中文解释）
- 回退对照：`DSH_ENT_REWRITE=0` 点击「全文总结」弹出官方「权益提示 — 开通大会员」框（`hook\stage47_shots\05_rollback_ent_off.png`）。

---

## 六、未决问题

- 当前 4 个核心入口均已端到端闭环，无阻塞性未决问题。
- 后续可选增强：对扫描版纯图片 PDF（无嵌入文字流）当前纯 JS 文本提取无法识别图片文字，需 OCR 扩展时再补充；`gateway\v2-crypto.mjs` 中的固定 Key/IV 如遇 WPS 大版本更新变更，可通过 `DSH_ENT_DIAG2=1` 重跑 `KAesEncrypt` 只读探针重新核对。
