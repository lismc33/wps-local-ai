# Stage 47（42-E）验收报告

- 日期：2026-12-22
- 目标：打通 Excel `aiapichatserver` `/api/v2/*` 与 V5 `AESGCM` 加密信道（写公式、条件格式），打通本地 PDF「全文总结」上传与摘要链路，回归 PDF「划选解释」，完成全量回归、回退对照与文档更新。
- 结论：**全部通过（4/4 实机入口闭环 + 9/9 自测 PASS + 回退对照 PASS + status-hook 全绿零泄漏）**。

---

## 一、改动清单与备份（`.bak-dsh47`）

### 新增文件
- `gateway\v2-crypto.mjs`：`/api/v2/*` AES-256-CBC（PKCS#7 + Base64 + `Content-MD5`）透明加解密模块，保留明文回退与 `DSH_V2_CRYPTO=0` 关闭开关。
- `gateway\stage47_v2_crypto_selftest.mjs`：使用真实抓取密文验证 `/api/v2/*` 往返加解密、明文回退与 `Content-MD5`（4/4 PASS）。
- `hook\stage47_diag_report.md`、`hook\stage47_acceptance.md`：本阶段诊断报告与验收报告。
- `hook\stage47_shots\01_et_formula.png`、`02_et_conditional.png`、`03_pdf_summarize.png`、`04_pdf_explain.png`、`05_rollback_ent_off.png`：实机与回退截图。

### 修改文件（均已事先备份 `<file>.bak-dsh47`）
- `gateway\ai-encryption.mjs`（备份 `gateway\ai-encryption.mjs.bak-dsh47`）：`getEncryptionInfo()` 输出官方一致的 SPKI DER + `BEGIN/END RSA PUBLIC KEY` 格式；`decryptRequest()`/`encryptResponse()` 适配原生 `kaichatclient.DLL` 24 字节完整 UTF-8 `nonce` 作为 AESGCM IV 并保留 `ctx.iv`。
- `gateway\et-bridge.mjs`（备份 `gateway\et-bridge.mjs.bak-dsh47`）：接入 `v2-crypto.mjs` 解码 `/api/v2/*` 请求与加密响应；修复 V5 `AESGCM` 单行紧凑 JSON 封装；适配 `formula_companion` 与 `et_condition`（`excel_js_res.output`/`json_res.output` + `FormatConditions.Add`）。
- `gateway\pdf-bridge.mjs`（备份 `gateway\pdf-bridge.mjs.bak-dsh47`）：实现本地 PDF 上传会话（`GET /office/v5/ai/generator/document/upload_url_batch` + `PUT /_dsh_upload/pdf/:id` → `.cache\pdf-uploads\`）与纯 JS PDF 文本提取；接入 `/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize` 本地模型流式摘要与单行 JSON 响应。
- `gateway\server.mjs`（备份 `gateway\server.mjs.bak-dsh47`）：`apiHistory`（含 `/office/v5/ai/sessions/create`）输出单行紧凑 JSON（消除 `kaichatclient.DLL` 60003 报错）并补齐 `created_at`/`expire_at`/`expires_in`；接入 `/_dsh_upload/pdf/*` 本地上传路由。
- `hook\stage24_rewrite.js`（备份 `hook\stage24_rewrite.js.bak-dsh47`）：`ENT_DIAG2` 体系内新增 `KAesEncrypt::aesEncryptCBCMode`/`aesDecryptCBCMode`、`QNetworkAccessManager::createRequest` 与脱敏 `KxLoggerLite::writeInfo` 只读探针（按导出名解析，selfcheck 保持合法态）。
- `hook\stage31_network.js`（备份 `hook\stage31_network.js.bak-dsh47`）：`pdfMainShim` 与设置浮层白名单新增 `karticlewebcloudsummary/mui/dist/(?:entry|index).html`（含 pool 路径）。
- `README.md`（备份 `README.md.bak-dsh47`）、`docs\WPS_AI模型接管_方案A_完整文档.md`（备份 `docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh47`）。

---

## 二、静态语法与卫生检查

- `node --check` 全部 8 个改动/新增 `.mjs`/`.js` 文件：`ALL_NODE_CHECK_OK`（退出码 0）。
- `python -m py_compile hook\wps_ai_hook.py`：退出码 0。
- `hook\*.ps1` & `hook\*.bat` ASCII / CRLF 检查：`PS1_BAT_ASCII_CRLF_OK`（0 个非 ASCII，全部 `.bat` 为 CRLF）。

---

## 三、自动化回归自测（9/9 全 PASS 原文摘要）

| 测试脚本 | 结果 | 关键原文 |
|---|---|---|
| `gateway\stage42_entitlement_selftest.mjs` | **7/7 PASS** | `[stage42 selftest] PASS 7/7` |
| `gateway\stage43_shim_selftest.mjs` | **7/7 PASS** | `[stage43 shim selftest] PASS 7/7` |
| `gateway\stage38_excel_selftest.mjs` | **7/7 PASS** | `[stage38 selftest] PASS 7/7` |
| `gateway\stage39_ppt_selftest.mjs` | **8/8 PASS** | `[stage39 selftest] PASS 8/8` |
| `gateway\stage40_pdf_selftest.mjs` | **8/8 PASS** | `[stage40 selftest] PASS 8/8` |
| `mcp\stage36_mcp_selftest.mjs` | **28/28 PASS** | `[stage36 mcp selftest] ALL 28 CHECKS PASSED` |
| `gateway\stage46_logging_selftest.mjs` | **4/4 PASS** | `[stage46 logging selftest] PASS 4/4` |
| `gateway\stage46_pdf_local_selftest.mjs` | **2/2 PASS** | `[stage46 pdf local selftest] PASS 2/2` |
| `gateway\stage47_v2_crypto_selftest.mjs` | **4/4 PASS** | `[stage47 v2 crypto selftest] PASS 4/4` |

---

## 四、4 入口实机验收结果

| 入口 | 实机现象 | 截图 | `gateway_model_calls.jsonl` 证据 |
|---|---|---|---|
| 1. Excel「AI 写公式」 | 输入「求A1到A10的和」提交 → 弹窗显示 `=SUM(A1:A10)`，公式栏写入 `=SUM(A1:A10)`，`C1` 求值 `550` | `hook\stage47_shots\01_et_formula.png` | `2026-12-22T08:28:54.018Z` `/office/v5/ai/sheetpilot/data_agent/formula_companion` `ok=true, degraded=false, ms=4198, replyLen=86` |
| 2. Excel「AI 条件格式」 | 选中 `A1:A10`（10–100），输入「大于50标红」提交 → `A6:A10`（60–100）高亮标红，底部弹出「已完成标记」提示条 | `hook\stage47_shots\02_et_conditional.png` | `2026-12-22T09:09:55.228Z` `/api/v2/chat/completion` `ok=true, degraded=false, ms=34047, replyLen=1179` |
| 3. PDF「全文总结」（本地 PDF） | 打开本地 `stage47_test.pdf` 点击「全文总结」→ 弹出面板渲染基于本地 PDF 文本的中文全文摘要 | `hook\stage47_shots\03_pdf_summarize.png` | `2026-12-22T11:22:57.523Z` `/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize` `ok=true, degraded=false, ms=3834, replyLen=418` |
| 4. PDF「划选解释」（回归） | 划选 `stage47_test.pdf` 英文段落点「AI 解释」→ 右侧面板渲染本地模型中文解释 | `hook\stage47_shots\04_pdf_explain.png` | `2026-12-22T11:32:29.184Z` `/office/v5/ai/insights/assist_reading/explain` `ok=true, degraded=false, ms=5483, replyLen=470` |

---

## 五、回退对照、运行状态与脱敏审计

1. **回退对照（`DSH_ENT_REWRITE=0`）**：
   - `hook\start-hook.bat stop` → 设置 `$env:DSH_ENT_REWRITE='0'` 后 `start` → 在 `stage47_test.pdf` 点击「全文总结」→ 官方「权益提示 — 开通大会员，解锁AI功能和1T云空间……立即解锁」弹窗正常恢复（截图 `hook\stage47_shots\05_rollback_ent_off.png`）。
2. **恢复默认开启后 `hook\status-hook.ps1`**：
   - `gateway: UP (http://127.0.0.1:8788)`
   - `hook processes: 1`, `watchdog processes: 1`, `watchdog heartbeat: alive=True mode=active wpsRunning=True`
   - `P0 hits: 520   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0`
   - `selfcheck: 7 hook points OK, 0 not hit (12 attached WPS PIDs)`
   - `consistency: OK (selfcheck.pids == attachedWps)`
3. **脱敏审计**：
   - `hook\wps_requests.jsonl`（598 行）：`BAD_REQ=0`（无未脱敏 `wps_sid` / Cookie / API key 明文）。
   - `hook\gateway_model_calls.jsonl`（26 行）：`BAD_MC=0`（无 `prompt`/`messages`/`wps_sid`/API key 泄漏）。
