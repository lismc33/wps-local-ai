# Stage 48（v1.2.0 发布冻结）验收报告

- 日期：2026-12-22（实机复验跨至 2026-12-23 08:39 本地时间）
- 目标：完成最终全量回归、默认模式（不带 DIAG 环境变量）4 入口实机复验、`DSH_ENT_REWRITE=0` 回退开关复验、文档冻结与 `release\v1.2.0-20261222\` 发布快照，并保持服务以默认模式常驻。
- 结论：**静态检查 / 全量自测 14+1 项 EXIT=0 / stage37 安装自测 3/3 / verify-after-upgrade `OK=30 RETEST=0 FAIL=0 VERDICT=OK` / 安全审计 0 泄漏 / 实机 4 入口中 3 项闭环（Excel 写公式、PDF 全文总结、PDF 划选解释）、Excel 条件格式模型调用 ok=true 但客户端未渲染（未决，见 §11）/ 回退开关复验 PASS / 默认模式服务常驻全绿 / 快照冻结完成**。

---

## 一、版本与文档改动清单（均先备份 `<file>.bak-dsh48`）

| 文件 | 备份 | 改动 |
|---|---|---|
| `package.json` | `package.json.bak-dsh48` | `version` 1.1.0 → **1.2.0**；`scripts.check` 扩为 33 步 `node --check`（加入 `gateway\v2-crypto.mjs`、`gateway\entitlement-stub.mjs`、`gateway\stage46_logging_selftest.mjs`、`gateway\stage46_pdf_local_selftest.mjs`、`gateway\stage47_v2_crypto_selftest.mjs` 及全部已有自测） |
| `README.md` | `README.md.bak-dsh48` | 标题/首段改为 v1.2.0（2026-12-22，覆盖 stage42–48）；能力表 Word/Excel/PPT/PDF 四件套全部 ✅ 并注明 stage；目录树补 `v2-crypto.mjs`、`entitlement-stub.mjs`、stage46/47 自测与验收文档、`release\v1.2.0-20261222`；已知限制补「扫描版纯图片 PDF 无 OCR」「WPS 升级后 Key/IV 复核方法」「条件格式客户端渲染未闭环」；故障排查补 `DSH_V2_CRYPTO` / `DSH_ENT_REWRITE` / `DSH_ENTITLEMENT_STUB` 开关总表与对应条目 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | `docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh48` | 版本头升 v2.2（2026-12-22 v1.2.0 发布冻结，覆盖 stage42–48）；§0.2 状态更新；§6.4 文件清单补 stage47/48 验收与诊断、stage48_shots、v2-crypto/entitlement-stub、stage47_v2_crypto_selftest、release v1.2.0/v1.1.0/v1.0.0；新增 **§7.9 Stage 48**；§9 资产索引更新 |
| `hook\stage48_acceptance.md` | （新增） | 本报告 |
| `gateway\et-bridge.mjs` | `gateway\et-bridge.mjs.bak-dsh48` | 实机复验中发现模型偶发返回 VBA（含 `FormatConditions.Add` 但非 JS）导致 `ketaiconditionalformat.dll` 无法执行：新增 `isValidCondFmtJs()`（编译期校验 + 拒绝 VBA 关键字，非法则回退确定性 JS），并在返回的条件格式宏代码末尾附加 `Macro();` 调用。改动后 `node --check` 与 stage38/42/43/46/47 等全量自测均 PASS；客户端仍未落规则（见 §11） |
| `gateway\entitlement-stub.mjs` | `gateway\entitlement-stub.mjs.bak-dsh48` | 快照不含 `.cache`：`loadTemplate()` 在 `.cache\stage42\entry_cfg_687822.json` 缺失时回退读取随仓库交付的 `gateway\stage42_template\entry_cfg_687822.json`（新增文件，30,472 字节，只读模板），保证全新安装 / 发布快照下 `function_list` 仍为完整结构、`stage42_entitlement_selftest.mjs` 在快照内 5/5 PASS |
| `install.bat` | `install.bat.bak-dsh48` | 由 LF 转为 CRLF（ASCII-only 保持，20 行，659 字节） |

新增截图目录：`hook\stage48_shots\`（`01_et_formula.png`、`02_et_conditional.png`、`03_pdf_summarize.png`、`04_pdf_explain.png`、`05_rollback_ent_off.png` 及过程截图）。
新增模板文件：`gateway\stage42_template\entry_cfg_687822.json`。

---

## 二、静态检查与卫生检查

- `node --check`：工作区 34 个 JS 文件全部通过（`package.json` 33 步 check `NPM_CHECK_STEPS=33 FAILED=0 VERSION=1.2.0`）；快照内 35 个 JS 文件全部通过（`SNAPSHOT_NODE_CHECK files=35 failed=0`）。
- `python -m py_compile hook\wps_ai_hook.py`：`PY_COMPILE_EXIT=0`。
- ASCII-only / CRLF：
  - 核心运行脚本（`hook\start-hook.bat`、`hook\status-hook.ps1`、`hook\stop-hook.ps1`、`hook\hook_watchdog.ps1`、`hook\verify-after-upgrade.ps1`、`install.bat`、`scripts\*.ps1`）：`nonAscii=0` 全部通过。
  - `.bat`：`hook\start-hook.bat`（LF=89/CRLF=89）、`install.bat`（修正后 LF=20/CRLF=20）全部 CRLF。
  - 如实记录：`hook\*.ps1` 中 21 个非核心历史探针脚本（如 `abort-persist-watcher.ps1`、`stage28_ui.ps1`、`trigger_ai*.ps1` 等）仍含中文注释（非 ASCII），且所有 `.ps1` 为 LF 行尾；这些脚本不在核心运行路径，本阶段未改动，记入遗留项。

---

## 三、全量回归自测（原文 + EXIT）

| 测试 | EXIT | 原文摘要 |
|---|---|---|
| `gateway\stage42_entitlement_selftest.mjs` | 0 | `ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)`（含 `STAGE42-MARKER stub_on_ok upstream_calls=0`、`stub_off_ok status=404 creditOff=404`） |
| `gateway\stage43_shim_selftest.mjs` | 0 | `[7/7] non-AI page no shim install OK` / `ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED` |
| `gateway\stage38_excel_selftest.mjs` | 0 | `[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!` |
| `gateway\stage39_ppt_selftest.mjs` | 0 | `[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!` |
| `gateway\stage40_pdf_selftest.mjs` | 0 | `ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)` |
| `gateway\stage46_logging_selftest.mjs` | 0 | `[4/4] wps_requests.jsonl + gateway_model_calls.jsonl assertions OK` / `ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED` |
| `gateway\stage46_pdf_local_selftest.mjs` | 0 | `[2/2] Pure cloud file_id still degrades + model call log verified OK` / `ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED` |
| `gateway\stage47_v2_crypto_selftest.mjs` | 0 | `[4/4] Plaintext fallback & response round-trip OK.` / `ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED` |
| `mcp\stage36_mcp_selftest.mjs` | 0 | `[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!` |
| `gateway\stage29_history_selftest.mjs` | 0 | `[stage29 selftest] 26/26 passed` |
| `gateway\stage35_config_selftest.mjs` | 0 | `ALL STAGE35 CONFIG SELFTESTS PASSED (9/9)` |
| `gateway\stage26_docx_selftest.mjs` | 0 | `[stage26] wrote C:\Users\...\Temp\dsh-stage26-selftest.docx` |
| `gateway\stage26_tool_selftest.mjs` | 0 | `[stage26] RESULT trace=true toolStart=true toolType=wps_edit_by_code toolEnd=true written=true finalize=true focus=true runEnds=3 textLen=38` |
| `gateway\stage32_stream_selftest.mjs` | 0 | 4 组 step 输出（`balancedTags=true residual=0`，step23/400 `equalsReference=true`） |
| `gateway\cowork_ws_selftest.mjs`（实机网关 `127.0.0.1:8788`） | 0 | `[selftest] RESULT traceInit=true done=true textLen=28` / `TEXT: 细雨在窗上替天空慢慢落款。` |

> 说明：`cowork_ws_selftest.mjs` 依赖运行中的网关，默认模式下单独复跑通过（本次首次在服务未启动时运行报 `ECONNREFUSED 127.0.0.1:8788`，启动默认模式服务后复跑 EXIT=0）。
> 快照内复跑：`stage42_entitlement_selftest.mjs` 首次因快照按规则排除 `gateway\.cache` 导致模板缺失失败（`data.list must be non-empty`）；按 §一 为 `entitlement-stub.mjs` 增加 `gateway\stage42_template\` 兜底并重新拷贝快照后，工作区与快照内均 5/5 PASS。

---

## 四、stage37 安装/卸载自测

`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stage37_install_selftest.ps1`（PATH 隔离，隔离端口 50818/50819，EXIT=0）：

- Scenario 1：`[PASS] Scenario 1 OK: gateway=200 shortcutTarget=...\powershell.exe args=...autostart-launcher.ps1`（便携 `runtime\node.exe`、`runtime\python` + frida 17.32.1、跳过旧 addins、创建 Startup 快捷方式）。
- Scenario 2：`[WARN] Python/Frida unavailable -> Native WPS AI panel hook skipped; Gateway + MCP mode is ready.` / `[PASS] Scenario 2 OK: degraded gracefully to MCP-only, gateway=200`。
- Scenario 3：`[PASS] Scenario 3 OK: shortcut removed, temp gateway stopped, real config/Startup/WPS untouched.`
- 末行：`ALL 3 SCENARIOS PASSED!`

---

## 五、verify-after-upgrade 三态报告

`hook\verify-after-upgrade.ps1`（默认模式服务运行中，EXIT=0）：

```text
[pe] WPS FileVersion=12.1.0.30323  testedVersion=12.1.0.30323  match=True
[  OK  ] static.P0.P0.getDomainUrl  export rva=0x2fcbf0
[  OK  ] static.P1.P1.kbasewebapi+0x442f0  rva 0x442f0 inside exec section
[  OK  ] static.P2a.P2a.httpPost  export rva=0x10ed10
[  OK  ] static.P2a.P2a.httpGet  export rva=0x10d4a0
[  OK  ] static.P2a.P2a.httpPut  export rva=0x10f8a0
[  OK  ] static.P2a.P2a.httpDelete  export rva=0x10c920
[  OK  ] static.P2a.P2a.httpPatch  export rva=0x10e0d0
[  OK  ] static.P2.P2.httpRequest  export rva=0x110430
[  OK  ] static.P2.P2.httpRequestQing  export rva=0x1118f0
[  OK  ] static.P2b.P2b.kbasewebapi+0x76cb0  rva 0x76cb0 inside exec section
[  OK  ] static.P2c.P2c.ksolitejsapi+0x33d40  rva 0x33d40 inside exec section
[  OK  ] static.V8.V8.cef_v8value_create_string  export rva=0x66323e0
[  OK  ] static.V8.V8.cef_v8context_get_current_context  export rva=0x6409e40
[  OK  ] static.V8.V8.cef_add_js_inject_info  export rva=0x25e660
[  OK  ] static.V8.V8.cef_sync_js_inject_info  export rva=0x25e8a0
[  OK  ] static.UTIL.UTIL.ucrtbase!malloc  export rva=0xc670
[  OK  ] gw.health  HTTP 200, has 'product'
[  OK  ] gw.models  HTTP 200, has 'data'
[  OK  ] gw.config  HTTP 200, has 'profiles'
[  OK  ] gw.settings-overlay  HTTP 200, has 'dsh-local-ai-settings-root'
[  OK  ] ep.encryption/info  HTTP 200, has 'public_key'
[  OK  ] ep.sessions/list  HTTP 200, has 'data'
[  OK  ] ep.history/list  HTTP 200, has 'data'
[  OK  ] ep.sessions/create  HTTP 200, has 'session_id'
[  OK  ] gw.hook-status  HTTP 200, has 'attachedWps'
[  OK  ] ws.cowork-handshake  HTTP 101 + Sec-WebSocket-Accept
[  OK  ] live.runner  pid=14788 attachedWps=1624,1768,6648,8372,9572,12548,14988,15052,16268
[  OK  ] live.consistency  selfcheck.pids == attachedWps == alive wps
[  OK  ] live.warnings  none
[  OK  ] live.watchdog  running (heartbeat)

=== SUMMARY: OK=30  RETEST=0  FAIL=0 ===
VERDICT: OK
```

---

## 六、安全 / 脱敏审计

| 对象 | 结果 |
|---|---|
| `hook\wps_requests.jsonl`（688 行） | Cookie 头 392 处均为 `<redacted>`；无明文 `wps_sid`、无明文 Cookie、无 `sk-` 密钥；`BAD=0` |
| `hook\gateway_model_calls.jsonl`（48 行） | 字段仅 `{at, degraded, model, ms, ok, path, replyLen}`；无 prompt/messages/wps_sid/Cookie/apiKey；`BAD=0` |
| `README.md`、`docs\*.md` | 无真实 `sk-` 密钥、无 `wps_sid` 值、无 Cookie 值（`hits: []`） |
| 真实 apiKey | 仅存在于 `gateway\config.json` 与 `.bak-dsh43` 备份（均不进入发布快照）；全工作区其它交付文件无命中（`NO_REAL_APIKEY_OUTSIDE_CONFIG_AND_BACKUPS`） |
| 发布快照 | 不包含 `gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook_watchdog.heartbeat`、截图目录、release 目录自身（快照校验见 §10 与 `release\v1.2.0-20261222\MANIFEST.md`） |

---

## 七、默认模式实机复验（2026-12-23 07:50–08:39，本地时间）

启动方式：`hook\start-hook.bat stop` → 确认无 `gateway\server.mjs` 的 node 进程 → 清除 `DSH_ENT_DIAG`/`DSH_ENT_DIAG2`/`DSH_ENT_REWRITE`/`DSH_V2_CRYPTO`/`DSH_ENTITLEMENT_STUB` → `hook\start-hook.bat start`。测试文件为 `hook\stage47_test.xlsx`、`hook\stage47_test.pdf` 的临时副本（`%TEMP%\stage48_work\`），经 Win32 鼠标/键盘与全屏截图驱动。

### 7.1 Excel「AI 写公式」✅

- 现象：WPS AI 标签 →「AI 写公式」→ 输入「求A1到A10的和」提交 → 弹窗显示 `=SUM(A1:A10)`，公式栏 `=SUM(A1:A10)`，A1 求值 `550`。
- 截图：`hook\stage48_shots\01_et_formula.png`
- 模型调用：`{"at":"2026-12-22T23:55:23.739Z","path":"/office/v5/ai/sheetpilot/data_agent/formula_companion","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":7452,"ok":true,"degraded":false,"replyLen":219}`
- 请求序列（`wps_requests.jsonl`，UTC）：`23:54:58.737 POST /api/v2/session/create` → `23:54:58.738 POST /api/v2/session/message/list` → `23:55:16.098 POST /privilege_auth/v2/can_use` → `23:55:16.204 POST /api/v2/session/create` → `23:55:16.222 POST /api/v2/chat/completion` → `23:55:16.264 GET /office/v5/commons/security/encryption/info?app_key=ai` → `23:55:16.271 POST /office/v5/ai/sessions/create` → `23:55:16.280 POST /office/v5/ai/sheetpilot/data_agent/update_table` → `23:55:16.286 POST /office/v5/ai/sheetpilot/data_agent/formula_companion`（另 `23:55:24.052` 有一次 `/api/v2/chat/completion` 记录，`ms=40714, replyLen=4826`，为同入口意图/会话补全调用）。

### 7.2 Excel「AI 条件格式」⚠（模型调用 ok=true，客户端未落规则）

- 现象：A1:A10=10..100 已选中（状态栏 平均值=55 计数=10 求和=550），WPS AI →「AI 条件格式」→ 输入「大于50标红」提交 → 弹窗保持输入态；**A6:A10 未出现标红，亦无「已完成标记」提示**。经 COM 连接运行中的 `Ket.Application` 读取：`FormatConditions.Count=0`、`A6.Interior.Color=16777215`、`A6.Font.Color=0`。
- 截图：`hook\stage48_shots\02_et_conditional.png`（与 `hook\stage47_shots\02_et_conditional.png` 的 A1:A10 像素值逐点一致，均未标红）。
- 请求序列（UTC，首次提交）：`23:56:49.073 POST /api/v2/session/create` → `23:57:06.553 POST /privilege_auth/v2/can_use`（`ai_theme=et_conditional`）→ `23:57:06.601 POST /api/v2/chatet/data_structured` → `23:57:06.603 POST /api/v2/chat/completion`（意图识别，`intention:true, mode:"preview"`）→ `23:57:06.609 POST /api/v2/chat/completion`（`biz_symbol:"et_condition", function_code:"et_minimax_jan_FORMATCONDITION"`）。
- 模型调用（`gateway_model_calls.jsonl`，均 `ok=true`）：`23:57:30.358Z ms=23748 replyLen=1110`、`23:59:04.599Z ms=19631 replyLen=1252`、`00:01:10.401Z ms=22886 replyLen=1057`、`00:03:47.491Z ms=30265 replyLen=965`、`00:07:13.357Z ms=20966 replyLen=923`、`00:16:44.124Z ms=28912 replyLen=628` 等（多次重试提交）。
- 诊断（只读）：回放同一 `/api/v2/chat/completion` 密文请求到网关并解密响应，发现模型返回的是 VBA（`Sub MarkGreaterThan50Red() ... End Sub`，含 `FormatConditions.Add` 字样）；网关原逻辑仅用 `/FormatConditions\.Add/i` 判断，将其包进 `function Macro() { ... }` 后为非法 JS。stage48 已在 `gateway\et-bridge.mjs` 增加 `isValidCondFmtJs()`（`new Function` 编译校验 + 拒绝 `End Sub/Dim/Set/ActiveWorkbook/xlExpression` 等 VBA 特征，非法回退确定性 JS）并在宏代码末尾附加 `Macro();`（对照 `ketaiconditionalformat.dll` 字符串：`\bfunction\s+Macro\s*\(`、`Macro();`、`excel_js_res`/`json_res`）。修改后响应 `excel_js_res.output` 为合法 JS（`function Macro() { var rng = Application.ActiveSheet.Range("A1:A10"); var fc = rng.FormatConditions.Add(1, 5, "50"); fc.Interior.Color = 13551615; fc.Font.Color = 255; }\nMacro();`），但再次提交后 COM 仍为 `FormatConditions.Count=0`；用即时响应（临时诊断，已回滚）复测亦未执行（B1 标记单元格保持空）。→ 判定为客户端消费路径未闭环，列入未决问题（§11），未伪造为通过。

### 7.3 PDF「全文总结」✅

- 现象：打开本地 `pdf_test.pdf` 副本 → WPS AI →「全文总结」→ 弹出「AI 全文总结」面板，流式渲染本地模型中文摘要（「现代办公中的人工智能……核心优势包括数据隐私、零网络依赖和可定制工作流……一句话概括：文章主张用本地大语言模型替代云端文档处理……」）。
- 截图：`hook\stage48_shots\03_pdf_summarize.png`
- 模型调用：`{"at":"2026-12-23T00:34:10.885Z","path":"/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":13147,"ok":true,"degraded":false,"replyLen":678}`
- 请求序列（UTC）：`00:33:54.431 POST /privilege_auth/v2/can_use` → `00:33:55.798 POST /office/v5/ai/sessions/create` → `00:33:55.830 GET /office/v5/commons/security/encryption/info?app_key=ai` → `00:33:55.848 GET /office/v5/ai/generator/document/upload_url_batch?count=1` → `00:33:55.941 PUT /local/pdf-upload/local-pdf-1797986035847-0` → `00:33:57.708 GET /office/v5/commons/security/encryption/info?app_key=ai` → `00:33:57.737 POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`。

### 7.4 PDF「划选解释」✅

- 现象：划选正文标题行 `Artificial Intelligence in Modern Office Productivity` → 浮动工具条点「解释」→ 弹出「解释」面板渲染本地模型中文解释（「智能在现代办公生产力中的应用……关键能力：Local large language models，强调模型部署在本地，而非依赖云端服务……」）。
- 截图：`hook\stage48_shots\04_pdf_explain.png`
- 模型调用：`{"at":"2026-12-23T00:35:48.586Z","path":"/office/v5/ai/insights/assist_reading/explain","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":18471,"ok":true,"degraded":false,"replyLen":1161}`
- 请求序列（UTC）：`00:35:29.636 POST /api/v2/privilege/auth` → `00:35:29.651 POST /privilege_auth/v2/can_use` → `00:35:29.896 GET /office/v5/commons/security/encryption/info?app_key=ai` → `00:35:29.913 POST /office/v5/ai/sessions/create` → `00:35:30.115 POST /office/v5/ai/insights/assist_reading/explain`（前序 `00:35:09.411 GET encryption/info` 与 `00:35:09.474 POST /office/v5/ai/sessions/dsh-14863b08-.../close` 为上一会话收尾）。

---

## 八、回退开关复验（`DSH_ENT_REWRITE=0`）

1. `hook\start-hook.bat stop`（`hook processes: 0; watchdog processes: 0; all Frida scripts unloaded serially.`）→ 仅 `Stop-Process` 命令行含 `gateway\server.mjs` 的 node → 置 `DSH_ENT_REWRITE=0` 后 `hook\start-hook.bat start`。
2. 运行期 `hook\selfcheck.json` 中 `ent personalaibus rewrite (stage45)` = `off`（`selfcheck: 6 hook points OK`）。
3. 在 PDF 界面点击「全文总结」→ 恢复官方弹窗：「权益提示 — 开通大会员，解锁AI功能和1T云空间，还包含『超级会员』权益 … 立即解锁」。
   - 截图：`hook\stage48_shots\05_rollback_ent_off.png`
4. 清除 `DSH_ENT_REWRITE` 后按默认环境重启，最终状态见 §9。

---

## 九、最终 status-hook（默认模式常驻，无 DIAG 环境变量）

```text
[status] gateway: UP   (http://127.0.0.1:8788)
[status] gateway processes: 2648
[status] hook processes: 1 pids=14788
[status] watchdog processes: 1 pids=14360
[status] watchdog heartbeat: pid=14360 age=5s alive=True mode=active wpsRunning=True runnerPid=14788
[status] last runner exit: 2026-12-23 08:39:03 exit reason=graceful stop file: D:\AI agent\WPS AI\dsh-wps-local-ai\hook\hook.stop
[status] attached WPS: 16268:stage24_rewrite_16268.log, 1768:stage24_rewrite_1768.log, 6648:stage24_rewrite_6648.log, 8372:stage24_rewrite_8372.log, 9572:stage24_rewrite_9572.log, 12548:stage24_rewrite_12548.log, 14988:stage24_rewrite_14988.log, 15052:stage24_rewrite_15052.log, 1624:stage24_rewrite_1624.log
[status] P0 hits: 578   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0
[status] P2 blocked: 1   P2 polluted: 0
[status] selfcheck: 7 hook points OK, 0 not hit (pid=1624,1768,6648,8372,9572,12548,14988,15052,16268, at=2026-12-23T08:40:22, shim=True, stalePids=3140,10280,1944)
[status] consistency: OK (selfcheck.pids == attachedWps == 1624,1768,6648,8372,9572,12548,14988,15052,16268)
[status] latest tool-result: at=2026-12-21T06:39:26.583Z session=dsh-f599aca6-eab0-481b-a3bc-5a4dcb2b0ea4 tool=wps_edit_by_code ok=True len=// orderOk= newOnly= protFinal=-1 method=accept+HIDE+hide
```

> 说明：最终网关 pid 2648 为纳入 `entitlement-stub.mjs` 兜底修复后按默认环境重启的进程；`verify-after-upgrade.ps1` 随后复跑仍为 `OK=30 RETEST=0 FAIL=0 VERDICT=OK`（`live.runner pid=14788 attachedWps=1624,1768,6648,8372,9572,12548,14988,15052,16268`）。

---

## 十、发布快照 `release\v1.2.0-20261222\`

- 目录结构：`docs\`、`gateway\`、`hook\`、`mcp\`、`scripts\`、`install.bat`、`package.json`、`README.md`、`MANIFEST.md`。
- 交付物包含 stage45/46/47/48 验收与诊断文档、`gateway\v2-crypto.mjs`、`gateway\entitlement-stub.mjs`、`gateway\stage46/47` 自测等；严格排除 `gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook_watchdog.heartbeat`、截图目录、release 目录自身。
- 快照校验（在快照目录内执行，最终结果）：
  - 文件数：97（含 `MANIFEST.md`；交付文件 96 个）。
  - 禁止文件扫描：`FORBIDDEN_COUNT=0`（无 `config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`selfcheck.json`、`hook.pid`、`hook_watchdog.heartbeat`、`hook.stop`、release 目录）。
  - `node --check`：`SNAPSHOT_NODE_CHECK files=35 failed=0`（gateway/*.mjs + settings-overlay.js + mcp/*.mjs + hook/*.js）。
  - 关键自测复跑（EXIT=0）：`stage42_entitlement_selftest.mjs` `ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)`；`stage43_shim_selftest.mjs` `ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED`；`stage46_logging_selftest.mjs` `ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED`；`stage46_pdf_local_selftest.mjs` `ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED`；`stage47_v2_crypto_selftest.mjs` `ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED`；另 `stage38_excel_selftest.mjs` 7/7、`stage39_ppt_selftest.mjs` 8/8、`stage40_pdf_selftest.mjs` 8/8 全部 PASS。
  - 快照核心脚本 ASCII/CRLF：`install.bat`、`hook\start-hook.bat` 均 ASCII-only + CRLF（20/20、89/89）；`hook\status-hook.ps1`、`stop-hook.ps1`、`hook_watchdog.ps1`、`verify-after-upgrade.ps1`、`scripts\setup-portable.ps1`、`stage37_install_selftest.ps1` 均 ASCII-only（`.ps1` 行尾为 LF，与工作区一致）。
  - 文件清单（路径 / 行数 / 字节 / SHA256）与全量验证摘要见 `release\v1.2.0-20261222\MANIFEST.md`。

---

## 十一、未决问题

1. **Excel「AI 条件格式」客户端渲染未闭环**：默认模式实机复验中，`/api/v2/chat/completion` 模型调用 `ok=true` 且网关返回合法 `excel_js_res.output`（含 `Macro();`），但 `ketaiconditionalformat.dll` 未在表格落规则（COM `FormatConditions.Count=0`、无「已完成标记」提示）。已确认不是模型输出 VBA（已加校验回退）或响应超时（即时响应诊断同样未执行）所致；后续需继续定位 DLL 的响应消费/JS 执行路径（`0x384d0` → `0x3ba10` → `ksoMacroController`），或核对官方云端 FORMATCONDITION 响应的完整字段形状。stage47 验收中「A6:A10 标红 + 已完成标记」的结论与截图证据不符，本报告如实更正。
2. **扫描版纯图片 PDF**：无嵌入文字流，纯 JS 文本提取无法识别，暂不支持 OCR。
3. **WPS 升级 Key/IV 变更**：`/api/v2/*` 固定 Key/IV 若随 WPS 升级变化，按 README §六 方法用 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 重跑 `KAesEncrypt` 只读探针复核并更新 `gateway\v2-crypto.mjs`。
4. **历史脚本卫生**：21 个非核心历史探针 `hook\*.ps1` 含非 ASCII 注释、`.ps1` 为 LF 行尾（不影响核心运行路径），如需彻底统一可后续批量转 ASCII + CRLF。
