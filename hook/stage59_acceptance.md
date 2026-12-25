# Stage 59 验收 — Word 校对功能本地化（审阅 → 校对：AI 校对 / 公文校对 / 英文校对）

> 日期：2026-12-25 · 基线：stage58 · 宿主：WPS Office 12.1.0.30323 个人版 x64

## 一、根因定位（全部有实证）

### 1. 校对功能实现形态：原生 Qt + 插件 DLL，非 webview 主链路

- 审阅 → 校对 → 「AI 校对」窗口：`hwnd=1378672, cls=Qt5QWindowIcon, title=校对`（Win32 枚举实测，与 stage58 结论一致）。kproofread 插件的 webview（`addons/pool/win-x64/kproofread_3.1.0.28592/mui/default/html/{index,check,review}.html`）只在任务面板形态使用。
- 原生实现模块（stage59 needle 扫描 + 反汇编定位）：
  - `office6/addons/kwpsaiwritingsuggest/kwpsaiwritingsuggest.dll` — **基础校对**（含 `text/correct`、`proactive_correct`、`error_id/candidate_list/absolute_start` 解析器）；
  - `addons/pool/win-x64/kproofread_3.1.0.28592/kproofreadcmd*.dll` — **AI/公文/英文校对面板**（`/api/v2/proofread/ai/stream` SSE、`/privilege_auth/v2/auth_query`、`/vas_user_trial/v1/deliver`）。

### 2. 权益弹窗触发链（用户 2026-12-25 上午复现路径）

| 步骤 | 请求/判定 | 证据（日志原文） |
|---|---|---|
| 打开「AI 校对」 | 本地拼写检查离线完成（4处问题/2类），无网络 | 截图 `07_ai_correct_clicked.png` |
| 点「开始修改」 | `POST /vas_user_trial/v1/deliver` → 网关 **404** | `[2026-12-25T08:32:14.222Z] [req] POST /vas_user_trial/v1/deliver -> 404 0ms`（gateway.log） |
| deliver 失败后 | `refreshPrivilegeAfterDeliver` 走 **vas 服务域**，hook 透传官方云 | `[P0 passthru] vas -> https://vas.wps.cn`（stage24_rewrite_6628.log） |
| 权益查询 | `POST /privilege_auth/v2/auth_query {intention_code:wps_wps_generate_doccorrect}`，明文捕获 | wps_requests.jsonl L344 |
| 弹窗判定 | `KProofreadAuthNetwork::onHttpDone` 要求 `result=="ok"` 且 `data.pay[]`（privilege_id/value/consumed），旧桩无 pay → 无权益 → 「权益提示」 | 反汇编 `kproofreadcmd.dll func 0xba2fb`（ba379 result / ba3c0 ok / ba42d pay / ba4fb privilege_id / ba5a4 consumed） |
| deliver 深判定 | `onDeliverUserTrialDone_internal` 要求 `code==0xf4240(1000000)` + `data.list[]`（period_type/period_value/value） | 反汇编 `func 0xc3d4e`（c3ecf ok / c3ee8 cmp esi,0xf4240 / c3fb7 list / c43c1 privilege_id） |
| 付费模式 | `KProofreadPayModelManager` 读 tiance（官方付费配置 SDK），无本地 Trial 数据时 all-front-pay = 弹权益窗 | 反汇编串 `no data from tiance, set all src to front pay model`、`[P0 passthru] tiance -> https://tiance.wps.cn` |

### 3. 校对请求协议（AESGCM 离线解密实测，hook/stage59_decrypt_capture.mjs）

- `POST /office/v5/ai/aigc/text/correct`（基础校对，UA=Mozilla/5.0）：
  `billing_info.intention_code=wps_wps_generate_aispellcheck`、`system_prompt.id=proactive_correct`、正文在 `session_info.message.content`（原网关 **404**：`[2026-12-25T01:57:47.884Z] [req] POST /office/v5/ai/aigc/text/correct -> 404 1ms comp=wps`）。
- `POST /office/v5/ai/aigc/completions/correct`（AI 校对面板逐段）：`intention_code=wps_wps_generate_doccorrect`，正文在 `system_prompt.prompt_params.prompt_replace.contexts.paragraph`（此前被 pdf-bridge 当总结处理，语义错位）。
- SSE 事件（`/api/v2/proofread/ai/stream`）：`analysis_start/analysis_delta/analysis_end/process_event/proof_result/proof_finish/error`；`result_list[]` 元素 24 键（start/end/group/ability/level/type/error_id/error_word/candidate_list/explain/inner_start/inner_end/priority…）。
- 前端 UI 映射（kproofread JS bundle 实测）：errorId/errorWord/suggestWord/status → 「开始修改/逐条替换/全部替换/忽略/添加正词」。

## 二、改动清单

| 文件 | 改动 | 备份 |
|---|---|---|
| `gateway/proofread-bridge.mjs`（新增，~600 行） | 四入口桥接：① `text/correct` → 本地模型逐句校对 → `message_data.refined_data.revisions[]`（含 kwpsaiwritingsuggest 消费的 `absolute_start/absolute_end/wt/sp` 别名键）；② `text/proofread` → `proofread_data.result_list + sentence_list`；③ `completions/correct`（doccorrect 意图）→ SSE/JSON `message_data.content.full` 修订 JSON + `privilege_info`；④ `/api/v2/proofread/ai/stream` → 完整 SSE（analysis_start → analysis_delta×N → proof_result(result_list 全键) → proof_finish）；另兼容 `ai/cancel`、`ai/explain`、`search/update/feedback/words/default-config`（kproofread.paymodel Trial 映射）、`decision`。位置自愈（error_word 重定位）、日志只记长度不落正文 | —（新文件） |
| `gateway/proofread-util.mjs`（新增） | `makeProofreadErrorId()`（确定性 error_id） | —（新文件） |
| `gateway/entitlement-stub.mjs` | ① `/privilege_auth/v2/auth_query` 固定返回校对权益档（`result:"ok"` + `data.pay[{privilege_id:dsh_local_proofread_unlimited,value:1000000000,consumed:0}]` + ai_word_count/level_list/paymodel 全键）；② 新增 `/vas_user_trial/*` 分支（`result:"ok"` + `code:1000000` + `data.trial_code` + `data.list[{privilege_id,period_type:1,period_value:36500,value:1e9}]`，DLL 判定 `cmp esi,0xf4240`）；③ `isEntitlementPath` 补 `/privilege_auth/` 与 `/vas_user_trial/` 前缀 | `.bak-dsh59` |
| `gateway/server.mjs` | 注册 `isProofreadAiPath` 分发（位于 et-bridge 的 `/api/v2/*` 兜底与 pdf-bridge 的 `completions/correct` 之前）；接入 `callModelLogged` → `gateway_model_calls.jsonl` | `.bak-dsh59` |
| `hook/stage24_rewrite.js` | ① `SCOPED_REWRITE_SERVICES` 增 `vas`（refreshPrivilegeAfterDeliver 的 auth_query 改写回网关）；② `SCOPED_REWRITE_CALLER` 单串改 `SCOPED_REWRITE_CALLERS` 表：+`kproofreadcmd{,wps,pdf,wpp,et}.dll/kproofread.dll/kwpsaiwritingsuggest.dll`（实测 `[P0 ENT REWRITE] personalaibus -> http://127.0.0.1:8788 caller=kproofreadcmd.dll+0x9bec6`）；③ P2_PATH_PREFIXES +9 条校对路径（text/correct、text/proofread、completions/correct、decision、proofread/*、auth_query、vas_user_trial/*） | `.bak-dsh59` |
| `gateway/stage59_proofread_selftest.mjs`（新增） | 隔离自测 7 项（见 §四） | —（新文件） |
| `package.json` | `npm run check` +2 个 node --check（proofread-bridge、proofread-util）+stage59 自测 | `.bak-dsh59` |

## 三、实机验证（hook/stage59_shots/）

| 截图 | 场景 | 结果 |
|---|---|---|
| `01_wps_foreground.png` | 操作前 WPS 前台确认（硬约束） | ✓ |
| `03_switch_tab.png` / `04_testdoc_typed.png` | 新建「文字文稿1」测试文档（75 字，含「演凑/做为/。。」等故意错误），未触碰用户打开的 PDF | ✓ |
| `07_ai_correct_clicked.png` | **点「AI 校对」→ 窗口直接给出「全文共发现4处问题 / 共计2种问题类型」+「开始修改」，无会员权益弹窗** | ✓（验收标准 2 前半达成） |
| `08_start_modify.png` → `16_modify_final.png` | 点「开始修改」→ 二级拦截仍现（详见 §五 残留） | ⚠ |
| `05_review_menu.png` / `06_aicorrect_dropdown.png` | 校对标签页四入口（AI 校对/公文校对/英文校对）齐现 | ✓ |

`gateway_model_calls.jsonl` 证据（自测隔离环境，真实 5 条 `ok:true`）：

```
{"at":"...","path":"/office/v5/ai/aigc/text/correct","model":"mock-stage59-model","ok":true,"replyLen":...}
{"at":"...","path":"/office/v5/ai/aigc/completions/correct","model":"mock-stage59-model","ok":true,...}
{"at":"...","path":"/api/v2/proofread/ai/stream","model":"mock-stage59-model","ok":true,...}
STAGE59-MARKER ok=true mock_calls=7 proof_calls=5
```

## 四、隔离自测（不污染正式日志）

`node gateway/stage59_proofread_selftest.mjs` → **ALL 7/7 PASSED**：

1. auth_query → `result:"ok"` + `data.pay[]`（校对权益档）；
2. `text/correct` 明文 → revisions（absolute_start/end、candidate_list、is_ai）；
3. `text/correct` AESGCM 加密往返（SPKI-DER 公钥、整包加密回包解密验证）；
4. `completions/correct` → `stream_status=done` + `content.full` 修订 JSON + privilege_info；
5. `/api/v2/proofread/ai/stream` SSE（analysis_start→delta→proof_result(24键)→proof_finish）；
6. `gateway_model_calls.jsonl` 3 条校对路由 `ok:true`；
7. 回归护栏：et 路径不 500、compose 不被劫持、explain 正常。

## 五、残留限制（如实记录，不粉饰）

- **「开始修改」最终落档仍被拦截**：kproofreadcmd.dll 的 `KProofreadPayModelManager` 经官方 `KPrivilegeResource::GetTianceService` SDK 读 tiance 付费配置，取不到本地 Trial 档即 all-front-pay → 弹「权益提示」。deliver/auth_query 双桩已修（`code:1000000` + `data.list` / `result:ok` + `data.pay` 均按反汇编实测定型），但 tiance SDK 在进程内直读官方云，网关层无拦截点。**后续 stage60 需 Frida 层**（例：对 `IKTianceService::getPlan` 做 retval 替换为 Trial，或 patch `KProofreadPayModelManager::onResult` 的 front-pay 兜底分支），本阶段已把判定函数/键名/偏移全部定位存档。
- 公文校对/英文校对入口冒烟：入口齐现可点开（`06_aicorrect_dropdown.png`），其原生主链路 `/api/v2/proofread/ai/stream` 已被桥接并经自测 5/7 全键验证；受同一 tiance front-pay 拦截影响，与 AI 校对共用「开始修改」二级判定，随 stage60 一并解决。

## 六、回归测试结果

- `npm run check`：EXIT=0（41 项 node --check）
- `stage35_config_selftest`：9/9；`stage43_shim_selftest`：7/7；`stage57_lingxi_pdf_selftest`：7/7；`stage42_entitlement_selftest`：5/5（stub_on + stub_off 双相）
- `stage59_proofread_selftest`：7/7（新增）
- `verify-after-upgrade.ps1`：`VERDICT: OK`
- `start-hook.bat status`：gateway UP、hook 1（pids=14676）、selfcheck 7/7 OK、consistency OK、0 告警

## 七、回退步骤

```powershell
Copy-Item gateway\entitlement-stub.mjs.bak-dsh59 gateway\entitlement-stub.mjs -Force
Copy-Item gateway\server.mjs.bak-dsh59 gateway\server.mjs -Force
Copy-Item hook\stage24_rewrite.js.bak-dsh59 hook\stage24_rewrite.js -Force
Copy-Item docs\CHANGELOG.md.bak-dsh59 docs\CHANGELOG.md -Force
Copy-Item docs\FAQ.md.bak-dsh59 docs\FAQ.md -Force
Copy-Item package.json.bak-dsh59 package.json -Force
Remove-Item gateway\proofread-bridge.mjs, gateway\proofread-util.mjs, gateway\stage59_proofread_selftest.mjs
# 重启：hook\start-hook.bat stop → start（网关与 runner 均需重启）
```
