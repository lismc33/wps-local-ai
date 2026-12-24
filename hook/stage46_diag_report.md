# Stage 46 (42-D) 诊断报告

> 执行日期：2026-12-22

---

## 1. 证据基础设施缺陷与修复

### 1.1 发现的问题
1. `gateway\server.mjs` 原 `shouldLog()` 使用 `url.startsWith('/api/')` 一刀切排除日志，导致 `et.exe` 发往 `aiapichatserver` 的 `POST /api/v2/session/create`、`/api/v2/chatet/data_structured` 等 404/业务请求完全不写入 `hook\wps_requests.jsonl`。
2. 网关此前无独立的模型调用日志，无法从磁盘证据验证某次 UI 返回是否真实经过上游模型。
3. `gateway\stage39_ppt_selftest.mjs` 直接写入默认 `hook\compose_samples.jsonl`，反复自测会污染样本文件。

### 1.2 修复方案
- 新增 `callModelLogged()` / `appendModelCallLog()` 落盘到 `hook\gateway_model_calls.jsonl`（支持 `DSH_MODEL_CALL_LOG` 覆盖），字段严格限定为 `{at, path, model, ms, ok, degraded, replyLen}`，绝不写入 prompt 原文、Cookie、token 或密钥。
- 将 `shouldLog()` 改为仅排除明确列举的本地管理白名单（`/api/health`、`/api/config`、`/api/status`、`/api/hook-status`、`/api/diag`、`/api/office`、`/api/chat`、`/api/ai-bridge`、`/api/lingxi`、`/api/history`、`/api/last-reply`、`/api/ui` 等），放行 `/api/v2/*` 与所有 `/office/v5/ai/*` 记录并保持脱敏。
- 为 `COMPOSE_LOG` 增加 `DSH_COMPOSE_SAMPLES` 环境变量覆盖，并在 `stage39_ppt_selftest.mjs` 中指向临时文件。

---

## 2. PDF 本地文件 `assist_reading/explain` 诊断与修复

- **根因**：回放 `2026-12-22T03:08:26` 的 `POST /office/v5/ai/insights/assist_reading/explain` 请求体，可见其中已完整携带 `context_info` 正文，但 `gateway\pdf-bridge.mjs` 的 `shouldDegradeCloudOnly()` 未检查 `context_info` / `quote` / 划选文本，误判为纯云端文件降级。
- **修复**：在 `pdf-bridge.mjs` 解析 `ctx` 时统一提取 `context_info`、`quote`、`selected_text` 等正文来源；仅当全部正文来源为空且仅存在云端 `file_id` 时才触发降级。
- **实机验证**：划选 `test_stage43.pdf` 英文正文后点击「AI解释」，网关收到 `POST /office/v5/ai/insights/assist_reading/explain`（`bodyLen=1261`），调用本地模型 `hy4flash-free[WorkBuddy,WorkBuddyIntl]` 耗时 `7501ms`，返回 `209` 字中文解释并正确渲染在 PDF 侧边栏（`hook\stage46_shots\04_pdf_explain.png`）。

---

## 3. Excel AI 写公式 / 条件格式 `aiapichatserver` 深度诊断

### 3.1 实机抓包与日志证据
- `et.exe` (`pid=23888`) 日志证实：
  - `[P0 ENT REWRITE] personalaibus -> http://127.0.0.1:8788 caller=kcopilotentrylite.dll+0x1346d`
  - `[P0 REWRITE] aiapichatserver -> http://127.0.0.1:8788`
  - `[ENT DIAG2] QtPost other=http://127.0.0.1:8788/api/v2/session/create`
- `hook\wps_requests.jsonl` 实际捕获序列（彻底证伪此前声称的 `/office/v5/ai/et/formula`）：
  1. `2026-12-22T04:06:41.137Z POST /privilege_auth/v2/can_use bodyLen=931`
  2. `2026-12-22T04:06:41.145Z POST /api/v2/chatet/data_structured bodyLen=1112`
  3. `2026-12-22T04:06:41.168Z POST /api/v2/session/create bodyLen=216`
  4. `2026-12-22T04:07:56.353Z POST /api/v2/session/message/list bodyLen=300`
  5. `2026-12-22T04:08:32.442Z POST /privilege_auth/v2/can_use bodyLen=772`
  6. `2026-12-22T04:08:32.537Z POST /api/v2/session/create bodyLen=216`

### 3.2 关键阻断原因：应用层密文协议
- 检查 `POST /api/v2/session/create` 与 `POST /api/v2/chatet/data_structured` 的 `body` 字段，其内容并非 JSON，而是纯 Base64 编码的二进制密文（如 `c4b4zH5o07J1c0B...`）。
- 虽然网关新增了 `/api/v2/session/create`、`/api/v2/session/message/list`、`/api/v2/chatet/data_structured` 兼容路由（且条件格式已触发一次真实的本地模型调用 `ms=13600, ok=true, replyLen=409`），但客户端无法解密网关返回的明文 JSON/SSE：
  - AI 写公式弹窗提示 `服务异常，请稍后重试或联系客服（60003）`（`01_et_formula.png`）。
  - AI 条件格式面板保持输入态未渲染回复（`02_et_conditional.png`）。
- **结论**：单纯在 HTTP 网关层返回明文 JSON 无法让 `aiapichatserver` 加密客户端完成前端渲染；后续阶段需要在 WPS 进程内定位加密前/解密后的 JS/V8 或 Qt 业务层接口。

---

## 4. PDF 全文总结诊断

- 实机点击 PDF 工具栏「全文总结」，`wps_requests.jsonl` 仅记录：
  - `2026-12-22T04:11:18.290Z POST /privilege_auth/v2/can_use bodyLen=737`
  - `2026-12-22T04:11:18.659Z POST /office/v5/ai/sessions/create bodyLen=152`
- 弹窗提示「服务器异常，请稍后重试」（`03_pdf_summarize.png`），客户端未发起后续 `/office/v5/ai/insights/*` 摘要请求。说明本地 PDF 的「全文总结」在 `sessions/create` 后还依赖文档上传/云端解析前置步骤，与自带 `context_info` 正文的「划选解释」路径不同。
