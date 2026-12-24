# Stage 49（42-G，v1.2.1）验收报告

- 日期：2026-12-23
- 目标：修复 Excel「AI 条件格式」客户端渲染（A6:A10 标红 + 完成提示），修订发布 **v1.2.1**，全量回归与快照冻结。
- 结论：**条件格式实机闭环 ✅（COM `FormatConditions.Count=1`、A6:A10 标红）+ 全量自测 15/15 EXIT=0 + verify-after-upgrade `OK=30 RETEST=0 FAIL=0 VERDICT=OK` + 回退开关复验 PASS + 默认模式 status-hook 全绿 + 快照 `release\v1.2.1-20261223\` 冻结完成**。

---

## 一、改动清单（均先备份 `<file>.bak-dsh49`）

| 文件 | 备份 | 改动 |
|---|---|---|
| `gateway\et-bridge.mjs` | `gateway\et-bridge.mjs.bak-dsh49` | **根因修复**：`condFmtMacroOutput` 不再包裹 ``` 围栏、不再附加 `Macro();`，输出纯 JS（`function Macro(){...}`；剥除模型输出中的围栏与尾部调用）；确定性回退脚本颜色修正为 BGR 语义（红底 `Interior.Color = 255`、白字 `Font.Color = 16777215`；原 13551615 实为浅粉、Font=255 为红字不可见）；模型提示词同步修正 |
| `hook\stage24_rewrite.js` | `hook\stage24_rewrite.js.bak-dsh49` | ENT_DIAG2 扩展：`KxLoggerLite::writeInfo/writeError/writeWarning` + `kshell!KxLogger::writeInfo/writeError` 只读探针（过滤放宽至 `kxetaicf/formatcondition/Macro/script/execute` 等）；新增 `ketaiconditionalformat.dll` 管线 17 点只读探针（含运行时虚表解析 + `vcall_execjs` 子挂钩；RVA 来自 `hook\stage49_dis.py`，12.1.0.30323）；全部 try/catch 只读 |
| `package.json` | `package.json.bak-dsh49` | `version` 1.2.0 → **1.2.1**；`scripts.check` 33 → **34 步**（加入 `gateway\stage49_condfmt_selftest.mjs`） |
| `README.md` | `README.md.bak-dsh49` | 标题/首段 v1.2.1（2026-12-23，覆盖 stage42–49）；能力表 Excel 行更新（条件格式实机闭环）；已知限制 9 改写为「已完成（stage49）」；目录树补 stage49 文件 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | `docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh49` | 版本头 v2.3；§0.2 状态更新；新增 **§7.10 Stage 49**；§6.4 / §9 资产索引补 stage49 文件 |
| `gateway\stage49_condfmt_selftest.mjs` | （新增） | 条件格式响应契约自测 5/5：字段位置（`biz_info.qingqiu_codex.data.excel_js_res.output` 及全部镜像）、纯 JS（无围栏/无尾部 `Macro();`）、`function Macro()` 包装、可编译（含客户端追加 `Macro();` 后）、VBA 回退（红 255 / 白字 16777215）、模型调用日志脱敏 |
| `hook\stage49_dis.py` | （新增） | 只读静态分析工具（xref/func/strings/callers），RVA 证据源 |
| `hook\stage49_ui.py` | （新增） | 实机验收 Win32 鼠标/键盘/截图驱动（click/dclick/key/combo/paste/type/drag/shot/scroll） |
| `hook\stage49_diag_report.md`、`hook\stage49_acceptance.md` | （新增） | 本阶段诊断报告与本报告 |
| `hook\stage49_shots\` | （新增目录） | 实机截图 5 张（01–04 + 回退 05） |

诊断产物（不入库/不入快照）：`hook\_s49_func_*.txt`（反汇编摘录）、`hook\_s49_ann.py`（临时标注脚本）、`hook\_s49_*.png`（过程截图）。

## 二、静态检查

- `npm run check`：**34 步全部通过**（`NPM_CHECK_STEPS=34 FAILED=0 VERSION=1.2.1`，EXIT=0）。
- `python -m py_compile hook\wps_ai_hook.py`：`PY_COMPILE_EXIT=0`。
- ASCII/CRLF：`install.bat`（nonAscii=0，CRLF 20/20）、`hook\start-hook.bat`（nonAscii=0，CRLF 89/89）、核心 ps1（`status-hook`/`stop-hook`/`hook_watchdog`/`verify-after-upgrade`/`scripts\*.ps1`）全部 nonAscii=0。

## 三、全量回归自测（15 项，原文 + EXIT）

| 测试 | EXIT | 原文摘要 |
|---|---|---|
| `gateway\stage42_entitlement_selftest.mjs` | 0 | `ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)` |
| `gateway\stage43_shim_selftest.mjs` | 0 | `ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED` |
| `gateway\stage38_excel_selftest.mjs` | 0 | `[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!` |
| `gateway\stage39_ppt_selftest.mjs` | 0 | `[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!` |
| `gateway\stage40_pdf_selftest.mjs` | 0 | `ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)` |
| `gateway\stage46_logging_selftest.mjs` | 0 | `ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED` |
| `gateway\stage46_pdf_local_selftest.mjs` | 0 | `ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED` |
| `gateway\stage47_v2_crypto_selftest.mjs` | 0 | `ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED` |
| `gateway\stage49_condfmt_selftest.mjs` | 0 | `ALL 5/5 STAGE49 CONDITIONAL-FORMAT SELFTESTS PASSED` |
| `mcp\stage36_mcp_selftest.mjs` | 0 | `[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!` |
| `gateway\stage29_history_selftest.mjs` | 0 | `[stage29 selftest] 26/26 passed` |
| `gateway\stage35_config_selftest.mjs` | 0 | `ALL STAGE35 CONFIG SELFTESTS PASSED (9/9)` |
| `gateway\stage32_stream_selftest.mjs` | 0 | `{"step":23,...equalsReference:true}` / `{"step":400,...equalsReference:true}` |
| `gateway\stage26_docx_selftest.mjs` + `stage26_tool_selftest.mjs` | 0 | `RESULT trace=true toolStart=true toolType=wps_edit_by_code toolEnd=true written=true finalize=true ... textLen=38` |
| `gateway\cowork_ws_selftest.mjs`（实机网关） | 0 | `[selftest] TEXT: 雨丝在屋檐上敲出细小的停顿，青石巷把每一步都回得慢了半拍。`（EXIT=0；文档写入因 UI 焦点提示「未知错误」，自测自身 EXIT=0，与既有已知限制一致） |

`scripts\stage37_install_selftest.ps1`：**3/3 场景 PASS**（`ALL 3 SCENARIOS PASSED!`，EXIT=0，隔离 PATH，真实 config/Startup/WPS 未改动）。

## 四、verify-after-upgrade 三态报告

```text
[pe] WPS FileVersion=12.1.0.30323  testedVersion=12.1.0.30323  match=True
[  OK  ] × 30（static.P0/P1/P2*/P2b/P2c/V8/UTIL + gw.×5 + ep.×4 + ws.cowork + live.runner/consistency/warnings/watchdog）
=== SUMMARY: OK=30  RETEST=0  FAIL=0 ===
VERDICT: OK
```
（报告落盘 `%TEMP%\dsh-verify-after-upgrade.json`；`live.runner pid=7420 attachedWps=1624,14988,15052,16268,16348,1768,8372`）

## 五、安全 / 脱敏审计

| 对象 | 结果 |
|---|---|
| `hook\wps_requests.jsonl`（756 行） | Cookie 头全部 `<redacted>`；无明文 `wps_sid`/Cookie/apiKey；`BAD=0` |
| `hook\gateway_model_calls.jsonl`（61 行） | 仅 `{at,degraded,model,ms,ok,path,replyLen}`；`BAD=0` |
| `README.md`、`docs\*.md` | 无 `sk-` 命中 |
| 真实 apiKey | 仅 `gateway\config.json`（不入快照） |
| stage49 探针 | 只读、过滤 `wps_sid/cookie/authorization/x-pop-token/password/secret`、上限 220 条、默认模式零行为差异 |

## 六、Excel「AI 条件格式」实机闭环（本阶段核心）

- 修复前（复现 stage48 未决问题，探针原文见 `hook\stage49_diag_report.md` §1.2）：`vcall ret=0` → COM `FormatConditions.Count=0`。
- 修复后（`hook\stage49_shots\01_et_conditional.png` + `01b_et_conditional_done.png`）：
  - 弹窗预览：区域 `$A$1:$A$10`、规则 `单元格值 大于 =50`、格式红底白字 `AaBbCc`，A6–A10 实时标红（A1–A5 不变）；
  - 点「完成」后规则保留；
  - COM 实测：`FormatConditions.Count=1`、`Type=1`、`Operator=5`、`Formula1==50`、`Interior.Color=255`、`Font.Color=16777215`、`AppliesTo=$A$1:$A$10`；A6/A7/A10 渲染像素 `(230,1,1)`，A1/A5/B6 无变化；
  - 模型调用：`{"at":"2026-12-23T01:18:48.683Z","path":"/api/v2/chat/completion","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":35250,"ok":true,"degraded":false,"replyLen":1533}`；
  - 探针关键行：`parse_qingqiu_codex leave out="function Macro() {...}"`（无围栏）→ `vcall_execjs leave #2 ret=1` → `finalize_state leave ret=0`。
- 「已完成标记」提示条：连拍未捕获（可能极短/焦点外）；按任务书以 COM 规则生效为准并如实说明。
- 新建空白工作簿二次复验（默认模式）：`01b` 系列截图同一形态，`rule_applied after 1s fc=1`。

## 七、回归冒烟（3 个已闭环入口）

| 入口 | 结果 | 截图 | 模型调用 |
|---|---|---|---|
| Excel「AI 写公式」（新建空白簿） | ✅ 弹窗 `=SUM(A1:A10)`，点完成后 B1 公式 `=SUM(A1:A10)` 求值 `550` | `hook\stage49_shots\02_et_formula.png` | `01:20:04.495Z formula_companion ms=2084 ok=true replyLen=71` |
| PDF「全文总结」 | ✅ 「AI 全文总结」面板流式渲染本地模型中文摘要（总结/核心要点/一句话概括/原文勘误） | `hook\stage49_shots\03_pdf_summarize.png` | `01:20:46.593Z kdocs_pdf_docsummerize ms=10516 ok=true replyLen=655` |
| PDF「划选解释」 | ✅ 划选标题行 → 浮条「解释」→ 面板渲染本地模型中文解释（中文摘要/关键优势） | `hook\stage49_shots\04_pdf_explain.png` | `01:23:49.099Z assist_reading/explain ms=14170 ok=true replyLen=1113` |

## 八、回退开关复验

1. `DSH_ENT_REWRITE=0` 重启 → PDF「全文总结」恢复官方「权益提示 — 开通大会员，解锁AI功能和1T云空间…」弹窗（`hook\stage49_shots\05_rollback_ent_off.png`）。
2. `DSH_V2_CRYPTO=0` 网关冒烟：以明文模式重启 `/api/health` → 200，正常服务。
3. 清除变量恢复默认模式重启（清 DIAG/ENT_REWRITE/V2_CRYPTO），最终 status-hook 见 §九。

## 九、最终 status-hook（默认模式常驻，无 DIAG 环境变量）

```text
[status] gateway: UP   (http://127.0.0.1:8788)
[status] gateway processes: 7264
[status] hook processes: 1 pids=7420
[status] watchdog processes: 1 pids=16528
[status] watchdog heartbeat: pid=16528 age=3s alive=True mode=active wpsRunning=True runnerPid=7420
[status] attached WPS: 16268, 1768, 6648, 8372, 9572, 14988, 15052, 16348, 1624
[status] P0 hits: 625   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0
[status] selfcheck: 7 hook points OK, 0 not hit (shim=True, stalePids=)
[status] consistency: OK (selfcheck.pids == attachedWps == 1624,1768,6648,8372,9572,14988,15052,16268,16348)
```

## 十、发布快照 `release\v1.2.1-20261223\`

- 结构同 v1.2.0：`docs\`、`gateway\`、`hook\`、`mcp\`、`scripts\`、`install.bat`、`package.json`、`README.md`、`MANIFEST.md`（99 文件 = 98 交付 + MANIFEST；新增 `gateway\stage49_condfmt_selftest.mjs`、`hook\stage49_dis.py`、`hook\stage49_ui.py`、`hook\stage49_diag_report.md`、`hook\stage49_acceptance.md`）。
- 严格排除：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`.cache`、`__pycache__`、截图目录、`release\` 自身、`selfcheck.json`、`hook.pid`、`hook_watchdog.heartbeat`、`hook.stop`、`_s49_*` 临时产物（`FORBIDDEN_COUNT=0`）。
- 快照内校验：`node --check` 35 文件 0 失败；`stage42` 5/5、`stage43` 7/7、`stage46_logging` 4/4、`stage46_pdf_local` 2/2、`stage47_v2_crypto` 4/4、`stage49_condfmt` 5/5、`stage38` 7/7、`stage39` 8/8、`stage40` 8/8 全 PASS；核心脚本 ASCII/CRLF 与工作区一致。
- 清单（路径/行数/字节/SHA256）与全量验证摘要见快照 `MANIFEST.md`。

## 十一、未决问题

1. 「已完成标记」提示条未在 5 张 0.15–1.3s 连拍中捕获（规则已实测落表，验收以 COM 为准）；如需严格视觉证据可后续用录屏帧分析。
2. `ketaiconditionalformat.dll` RVA 探针/静态结论绑定 12.1.0.30323；WPS 升级后需用 `hook\stage49_dis.py` 重新定位（`DSH_ENT_DIAG2=1` 复验 `vcall ret`）。
3. `cowork_ws_selftest` 在 UI 非焦点时文档写入提示「未知错误」（既有已知限制，自测 EXIT=0 不受影响）。
