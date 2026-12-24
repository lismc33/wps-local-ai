# Stage 46 (42-D) 验收报告

> 执行日期：2026-12-22
> 范围：证据基础设施（`gateway_model_calls.jsonl` + `shouldLog` 精细白名单）、PDF 本地文本直通本地模型、`aiapichatserver` `/api/v2/*` 兼容路由、小遗留清理、8 项自动化自测全绿、4 入口实机复测 + `DSH_ENT_REWRITE=0` 回退对照、补齐 Stage 45/46 文档。

---

## 1. 改动清单与备份文件

所有修改文件均已提前备份为 `<file>.bak-dsh46`：

| 文件 | 备份文件 | 核心改动 |
|---|---|---|
| `gateway\server.mjs` | `gateway\server.mjs.bak-dsh46` | 1) 新增 `callModelLogged()` / `appendModelCallLog()`，每次 `callModel` 结束追加脱敏记录 `{at, path, model, ms, ok, degraded, replyLen}` 到 `hook\gateway_model_calls.jsonl`（支持 `DSH_MODEL_CALL_LOG` 覆盖）；<br>2) `shouldLog` 改为仅排除本地管理端点白名单，不再排除 `/api/v2/*` 与 404 的 `/office/v5/ai/*`；<br>3) `COMPOSE_LOG` 支持 `DSH_COMPOSE_SAMPLES` 覆盖。 |
| `gateway\et-bridge.mjs` | `gateway\et-bridge.mjs.bak-dsh46` | `isEtAiPath()` 放行 `/api/v2/`，新增 `aiapichatserver` `/api/v2/*` 兼容路由（`/api/v2/session/create`、`/api/v2/session/close`、`/api/v2/session/list`、`/api/v2/session/message/{list,history,delete,feedback}`、`/api/v2/chat/completion`、`/api/v2/chatet/{detect_clarify,datamining,datamining/async/create,datamining/async/result,data_structured}` 及 `/api/v2/*` 兜底）。 |
| `gateway\pdf-bridge.mjs` | `gateway\pdf-bridge.mjs.bak-dsh46` | 解析 `ctx` 时将请求体中的 `context_info` / `quote` / 划选文本提取为可用正文；仅当完全无正文且仅含云端 `file_id` 时才触发 `shouldDegradeCloudOnly`；有正文时直通本地模型并保留既有 SSE/JSON 协议。 |
| `gateway\stage39_ppt_selftest.mjs` | `gateway\stage39_ppt_selftest.mjs.bak-dsh46` | 使用临时 `DSH_COMPOSE_SAMPLES` 与 `DSH_MODEL_CALL_LOG` 文件，避免污染 `hook\compose_samples.jsonl`。 |
| `hook\stage24_rewrite.js` | `hook\stage24_rewrite.js.bak-dsh46` | 更新顶部注释，补充 Stage 45 P0 调用方限定改写（`personalaibus.wps.cn` 仅对 `kcopilotentrylite.dll` 生效）与 `DSH_ENT_REWRITE=0` 开关说明；**未回退**任何已生效的 P0 逻辑。 |
| `gateway\stage46_logging_selftest.mjs` | （新增） | 验证 `POST /api/v2/session/create` 与未知 `POST /office/v5/ai/xxx` 均被记录进 `wps_requests.jsonl` 且 `Cookie`/`Authorization` 脱敏为 `<redacted>`，同时验证 `gateway_model_calls.jsonl` 写入格式与零敏感字段泄漏。 |
| `gateway\stage46_pdf_local_selftest.mjs` | （新增） | 回放真实 `2026-12-22T03:08:26` 的 `assist_reading/explain`（含 `context_info`）请求体，断言不降级且调用上游模型；另测纯 `file_id` 无正文场景仍触发降级。 |
| `README.md` | `README.md.bak-dsh46` | 更新能力表、已知限制与故障排查（`aiapichatserver`、PDF 本地文本直通、`gateway_model_calls.jsonl`、`--no-ent-rewrite`）。 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | `docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh46` | 更新 §3.1、§3.6、§6.4，补写 §7.6（Stage 45）与 §7.7（Stage 46）。 |

---

## 2. 静态检查与全量回归自测结果

- **语法与编码检查**：
  - `node --check gateway\server.mjs gateway\et-bridge.mjs gateway\pdf-bridge.mjs gateway\stage39_ppt_selftest.mjs gateway\stage46_logging_selftest.mjs gateway\stage46_pdf_local_selftest.mjs hook\stage24_rewrite.js`：全部通过（exit 0）。
  - `python -m py_compile hook\wps_ai_hook.py`：通过（exit 0）。
  - `hook\status-hook.ps1` 纯 ASCII 检查：`nonAsciiBytes=0`。
- **8 项自动化自测全部通过（实测原文）**：
  1. `gateway\stage42_entitlement_selftest.mjs`：`ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub ON phase)` / `ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)`（`EXIT=0`）
  2. `gateway\stage43_shim_selftest.mjs`：`ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED`（`EXIT=0`）
  3. `gateway\stage38_excel_selftest.mjs`：`[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!`（`EXIT=0`）
  4. `gateway\stage39_ppt_selftest.mjs`：`[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!`（`EXIT=0`）
  5. `gateway\stage40_pdf_selftest.mjs`：`ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)`（`EXIT=0`）
  6. `mcp\stage36_mcp_selftest.mjs`：`[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!`（`EXIT=0`）
  7. `gateway\stage46_logging_selftest.mjs`：`ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED`（`EXIT=0`）
  8. `gateway\stage46_pdf_local_selftest.mjs`：`ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED`（`EXIT=0`）

---

## 3. 重启与健康状态（最终回切默认开启后）

- 网关重启：仅 `Stop-Process` 命令行含 `gateway\server.mjs` 的 `node.exe`，随后带 `DSH_ENT_DIAG=1`、`DSH_ENT_DIAG2=1` 执行 `hook\start-hook.bat start`，未执行 `taskkill`，未关闭操作者文档。
- `hook\status-hook.ps1` 最终结果：
  - `gateway: UP (http://127.0.0.1:8788)` (`pid=18240`)
  - `hook processes: 1 pids=6580`, `watchdog processes: 1 pids=1512`
  - `selfcheck: 7 hook points OK, 0 not hit`
  - `consistency: OK (selfcheck.pids == attachedWps == 1240,1712,10440,16756,18976,23436,23888,24204,25184,25344)`
  - `non-whitelist polluted: 0   P2 polluted: 0`
- 隐私与污染核查：`pollution=0 req_sid_leak=0 model_log_leak=0`。

---

## 4. 4 入口实机复测结果（含截图与日志证据）

| 入口 | 实机现象 | 关键请求路径 (`wps_requests.jsonl`) | 模型调用 (`gateway_model_calls.jsonl`) | 截图 |
|---|---|---|---|---|
| **PDF 划选解释** | ✅ **全链路打通**：划选正文后点击「AI解释」，不再弹出云端降级提示，侧边栏完整展示本地模型中文解释。 | `POST /privilege_auth/v2/can_use` → `POST /office/v5/ai/sessions/create` → `POST /office/v5/ai/insights/assist_reading/explain` (`bodyLen=1261`, 含 `context_info`) | `{"at":"2026-12-22T04:00:58.942Z","path":"/office/v5/ai/insights/assist_reading/explain","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":7501,"ok":true,"degraded":false,"replyLen":209}` | `hook\stage46_shots\04_pdf_explain.png` |
| **Excel AI 条件格式** | ⚠️ **权益放行 + 到达网关 + 本地模型调用成功，但客户端未渲染明文响应**：输入示例并点击发送后，请求成功到达 `/api/v2/chatet/data_structured` 且本地模型返回 409 字结果；但请求体为 Base64 密文，客户端期望同信道密文响应，面板停留在输入态。 | `POST /privilege_auth/v2/can_use` → `POST /api/v2/chatet/data_structured` (`bodyLen=1112`, Base64 密文) → `POST /api/v2/session/create` (`bodyLen=216`) | `{"at":"2026-12-22T04:06:54.745Z","path":"/api/v2/chatet/data_structured","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":13600,"ok":true,"degraded":false,"replyLen":409}` | `hook\stage46_shots\02_et_conditional.png` |
| **Excel AI 写公式** | ⚠️ **权益放行 + 路由不再 404，但客户端解密/解析失败报 60003**：输入「求A1到A10的和」点击发送箭头，发出加密的 `POST /api/v2/session/create`，网关返回明文 JSON 后弹窗提示「服务异常，请稍后重试或联系客服（60003）」。同时证实 `/office/v5/ai/et/formula` 并不存在。 | `POST /privilege_auth/v2/can_use` → `POST /api/v2/session/create` (`bodyLen=216`, Base64 密文) | 无（会话创建阶段客户端即报 60003，未发起后续补全请求） | `hook\stage46_shots\01_et_formula.png` |
| **PDF 全文总结** | ⚠️ **权益放行 + `sessions/create` 到达网关，但弹窗报「服务器异常，请稍后重试」**：未发出后续 `/office/v5/ai/insights/*` 摘要请求（本地 PDF 缺少云端 `file_id` / 上传链路失败）。 | `POST /privilege_auth/v2/can_use` (`bodyLen=737`) → `POST /office/v5/ai/sessions/create` (`bodyLen=152`) | 无（未到达摘要生成接口） | `hook\stage46_shots\03_pdf_summarize.png` |

---

## 5. 回退对照结果（`DSH_ENT_REWRITE=0`）

- 执行 `hook\start-hook.bat stop` → 设置 `DSH_ENT_REWRITE=0` → `hook\start-hook.bat start`。
- 在 PDF 界面点击「全文总结」，立即弹出原生「权益提示：开通大会员，解锁AI功能和1T云空间，还包含『超级会员』权益」（截图：`hook\stage46_shots\05_rollback_ent_off.png`）。
- 随后清除 `DSH_ENT_REWRITE` 恢复默认开启并重启，确认 `status-hook.ps1` 全绿、`polluted=0`。

---

## 6. 未决问题

1. **`aiapichatserver` `/api/v2/*` 应用层加密信道（Excel AI 写公式 / AI 条件格式）**：实机抓包确认 `et.exe` 发往 `aiapichatserver` 的 `/api/v2/session/create` 与 `/api/v2/chatet/data_structured` 请求体均为 Base64 编码的加密载荷（非明文 JSON），客户端亦要求同等加密格式响应，导致写公式报 `60003`、条件格式不渲染明文 SSE。后续需在不碰系统证书/代理的前提下，定位客户端加密前（V8/JS 或 Qt 明文封装层）切入点。
2. **PDF 全文总结本地文件上传链路**：点击「全文总结」仅发出 `can_use` 与 `sessions/create`，未发后续摘要请求，弹窗提示「服务器异常，请稍后重试」，需进一步诊断本地 PDF 摘要依赖的文档上传/解析前置接口。
