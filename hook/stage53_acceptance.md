# Stage 53 验收报告（42-K，2026-12-24，v1.2.4）

## 一、改动清单（备份 `.bak-dsh54`）

| 文件 | 改动 |
|---|---|
| `gateway\pdf-bridge.mjs` | **Task A**：`/office/v5/ai/ext/file/*` 由 degraded 兜底升级为真实本地协议（uploads 登记 Map(≤64)+`upload_id`+`chunk_size=4194304`、parts base64 分片落盘 `.cache\pdf-uploads\ext-<id>\part-*.bin`、complete 拼接→文字层 JS 提取/扫描件 `extractTextByPageWinOcr`→`recordPdfUpload`+`pdf_ocr.log`（kind:"ext-upload"）→`upload_file_id/file_id`、info 元数据、cancel 清理）；`unwrapExtBody` 兼容直出/`data`/`event_data` 包裹；`decodeExtPartData` 兼容 `data:` 前缀与空 data；解密失败/形状诊断日志（前 3 次，只记字段名+长度）；`extractPdfContext` 新增 upload_file_id/file_id 提取与 `findPdfTextById`（30min TTL）本地正文命中；summarize/docsummerize 分支按 id 取文优先、`getLatestUploadedPdfText` 兜底；`DSH_PDF_EXT_UPLOAD=0` 退回旧 degraded 兜底 |
| `gateway\server.mjs` | **Task B1**：`shouldLog` tee 落盘处对 `/office/v5/ai/ext/file/uploads/parts` 按 upload_id + 60s 窗口聚合为 1 条摘要 `{at, method, url, aggregated:true, upload_id, parts_count, bytes_total, first_at, last_at, headers}`（`DSH_PARTS_AGG_WINDOW_MS` 可调；SIGINT/SIGTERM 冲刷）；其它路径日志不变；Cookie/token 仍脱敏 |
| `gateway\stage53_extfile_upload_selftest.mjs` | **Task B3 新增**：ext/file 协议 6/6 自测（见 §四） |
| `gateway\stage40_pdf_selftest.mjs` | [5/8] 断言与 stage53 行为变更同步（uploads 返回 upload_id/chunk_size 而非 degraded:true；旧 degraded 断言移至 stage53 自测 [6/6]） |
| `package.json` | 1.2.3 → **1.2.4**；check 37 → **38 步**（+stage53 自测 node --check） |
| `hook\wps_requests.jsonl` | **Task B2**：56.36MB/45,634 行（parts 22,410）归档至 `hook\archive\wps_requests.oversize-20261224.log`（59,093,872 B，未删证据），新开干净文件 |
| `README.md` | 版本头 v1.2.4；PDF AI 行改真实状态；故障排查两行改写；开关总表 +`DSH_PDF_EXT_UPLOAD`/`DSH_PARTS_AGG_WINDOW_MS`；已知限制 8 改为真实状态 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 版本头 v2.6；新增 **§7.13 Stage 53**；§0.2/资产索引同步 |
| 新增文档 | `hook\stage53_acceptance.md`（本文件）、`hook\stage53_diag_report.md`（协议字段/序列/降噪实测/边界） |

备份：`gateway\pdf-bridge.mjs.bak-dsh54`、`gateway\server.mjs.bak-dsh54`、`package.json.bak-dsh54`、`README.md.bak-dsh54`、`docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh54`、`gateway\stage40_pdf_selftest.mjs.bak-dsh54`。

## 二、任务 A：ext/file 协议实测（默认模式实机）

- **uploads**：响应 `data:{upload_id:"dsh-ext-1798086596578-6cnxjyy2", chunk_size:4194304}`；**kaichatclient 认 chunk_size**（A4 兜底未触发）：1p **2 片**、2p **3 片**（对照 stage52：2528/1378 片循环、无 complete）。
- **parts**：AESGCM body，解密后 `{business_info, chunk_number, data(base64), session_info, upload_id}`；1p data 长度 5,592,408/1,745,956 字符；无空 data、无重复 chunk。
- **complete**：`data:{upload_file_id:"dsh-file-…", file_id, upload_id, name, ext:"pdf", size}`；客户端读取 `upload_file_id` 后立即进入 `sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize`（A2 观察结论：**无新端点出现**，全部在 pdf-bridge 既有覆盖内）。
- **info/cancel**：脚本级覆盖（info 返回登记元数据；cancel 清理 Map+临时目录；实机未观察到 cancel——Esc 直接关面板）。

## 三、任务 C：WPS 原生界面实机闭环（本人 Win32 驱动，未让操作者点选）

- **C1（1p）**：新建夹具窗口 `scan_zh_en_1p.pdf`（5,503,771B 无文字层）→ AI 功能区「全文总结」→ ~16s 面板出完整摘要；截图 `hook\stage53_shots\01_scan_1p_summary.png`。面板摘要命中夹具正文关键词：「深水科技公司 2026 年度本地 AI 测试报告」「local-first AI gateway」「全文总结、扫描件、离线识别、隐私保护」「DeepWater Tech Local OCR Fixture (stage51)」。请求序列见 `stage53_diag_report.md` §四；`pdf_ocr.log` 新增 ext-upload 行 `textLen=248 byOcr=true pages=[{page:1,chars:248}] elapsedMs=2054 chunks=2`；`gateway_model_calls.jsonl` 新增 `kdocs_pdf_docsummerize ms=11433 ok=true degraded=false replyLen=654`。
- **C2（2p）**：同法 `scan_zh_en_2p.pdf`（10,784,280B）→ 面板逐页摘要（第 1 页/第 2 页、「隐私保护与离线部署策略」「127.0.0.1 本地网关，云端零请求」命中）；截图 `hook\stage53_shots\02_scan_2p_summary.png`；ext-upload 行 `textLen=489 pages=[{page:1,chars:248},{page:2,chars:239}] chunks=3 elapsedMs=3700`；docsummerize `ms=17501 ok=true replyLen=1297`。
- **C4 回退对照**：`DSH_PDF_EXT_UPLOAD=0`（网关 pid 15396，probe 实测 degraded 信封）→ 点同一夹具「全文总结」：`can_use×1 → ext/file/uploads×1 → 无后续请求`，面板「服务器异常，请稍后重试」（旧 degraded 行为对照）；截图 `hook\stage53_shots\03_rollback_upload_off.png`。过程备注：第一轮重启意图被 watchdog 以默认环境抢先拉起（现象：仍出摘要），已在 diag_report §五如实记录并作废该轮；hook 全停轮出现官方权益弹窗（佐证 hook 停止即回官方）。恢复默认后 status 全绿。
- **C5 回归冒烟**：`hook\stage47_test.pdf`（文本层）「全文总结」走 `can_use → uploads(1) → complete → sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize`，`ok=true replyLen=432`，面板摘要正常；截图 `hook\stage53_shots\04_text_pdf_regression.png`。
- 关窗方式：Esc + WM_CLOSE（未 taskkill、未触碰操作者文档）。

## 四、任务 B：自测与降噪证据

- `gateway\stage53_extfile_upload_selftest.mjs`（隔离网关+mock 上游+自建无文字层扫描 PDF 夹具）运行原文：
```
[1/6] ext/file uploads OK (upload_id=dsh-ext-1798086250647-wtklblhe chunk_size=4194304)
[2/6] parts(33)+complete OK (file_id=dsh-file-1798086252788-veo9u9tm textLen=66 byOcr=true elapsedMs=1984)
[3/6] docsummerize via file_id OK (path=/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize ms=22 replyLen=29 promptHasOcr=true)
[4/6] parts log aggregation OK (100 parts -> 2 line(s), parts_count=100)
[5/6] DSH_PDF_LOCAL_OCR=0 ext-upload OK (byOcr=false textLen=0)
[6/6] DSH_PDF_EXT_UPLOAD=0 legacy degraded fallback OK
ALL 6/6 STAGE53 EXT-FILE UPLOAD SELFTESTS PASSED   （EXIT=0）
```
- 降噪前后对比：归档文件 56.36MB/45,634 行（parts 22,410）；stage53 默认模式一轮 1p 点击 parts 2 片→1 条摘要、整轮 jsonl 14 行；100 次 parts 压测→2 条摘要（窗口跨越）。

## 五、静态检查与全量回归（原文 + EXIT）

- `npm run check`（**38 步**，含 `node --check gateway/stage53_extfile_upload_selftest.mjs`）：EXIT=0。
- `python -m py_compile hook\wps_ai_hook.py hook\stage50_ui.py`：EXIT=0；核心 ps1/bat ASCII+CRLF 复扫 nonAscii=0、crlfOk=True。
- 回归原文（全部 EXIT=0）：stage50_ocr `ALL 5/5 ... PASSED`；stage50_gatewaylog `STAGE50 GATEWAY-LOG MIRROR TEST PASSED`；stage52 `ALL 4/4 ... PASSED`；stage53 `ALL 6/6 ... PASSED`；stage42 `ALL 5/5 ... (stub OFF fallback verified)`；stage43 `ALL 7/7 ...`；stage46_logging `ALL 4/4 ...`；stage46_pdf_local `ALL 2/2 ...`；stage47 `ALL 4/4 ...`；stage49 `ALL 5/5 ...`；stage38 `ALL CHECKS PASSED! (7/7)`；stage39 `ALL CHECKS PASSED! (8/8)`；stage40 `ALL 8/8 ... (mock upstream calls=9)`；stage36_mcp `6/6 stdout JSON-RPC purity verified`。
- `hook\verify-after-upgrade.ps1`：`SUMMARY: OK=32 RETEST=0 FAIL=0`、`VERDICT: OK`（见 §六）。
- `hook\start-hook.bat status`（默认模式恢复后）：gateway UP（pid 19644）、watchdog heartbeat 正常、runner 挂接、selfcheck 5/7 hook points OK（本轮存活 3 个 WPS 进程）0 not hit、consistency OK、polluted=0。

## 六、verify-after-upgrade 原文（2026-12-24）

```
=== dsh-wps-local-ai verify-after-upgrade  WPS root: D:\Users\WPS Office\12.1.0.30323 ===
[pe] WPS FileVersion=12.1.0.30323  testedVersion=12.1.0.30323  match=True
（static 层各 hook 点与 gateway 端点 32 项 OK 输出同 v1.2.3；本轮无 RETEST/FAIL 行）
=== SUMMARY: OK=32  RETEST=0  FAIL=0 ===
VERDICT: OK
```

## 七、版本与快照

- `package.json` **1.2.4**；`npm run check` 38 步。
- 快照：新建 `release\v1.2.4-20261224\`（结构同 v1.2.3：docs\ / gateway\ / hook\ / mcp\ / scripts\ / install.bat / package.json / README.md / MANIFEST.md；排除 config.json、*.bak*、*.log、*.jsonl、*.png、.cache、__pycache__、*_shots*、stage51_fixtures、selfcheck.json、hook.pid、hook.stop、heartbeat、hook\archive\、runtime\、release\ 自身；**禁止文件计数=0**）。
- MANIFEST 文件路径**单反斜杠**（与 v1.2.2 一致），逐文件行数/字节/SHA256 前 16 位并与磁盘核对 0 失配；快照内 `node --check` 0 失败（`SNAPSHOT_NODE_CHECK files=40 failed=0`）。v1.2.3 及更早快照原样不动。
- 夹具/截图/日志不入快照（stage53_shots、archive、自测临时产物均排除）。

## 八、未决问题

1. parts 聚合摘要的 upload_id 在 AESGCM body 下记为 `unknown`（如需明文需在日志器解密，收益低未做）。
2. ext complete 后客户端仍按官方路径重传一次（PUT /local/pdf-upload，二次 OCR ~1.7s）；属客户端固有双路由，结果一致，未做短路优化（潜在后续项）。
3. `DSH_ENT_DIAG2=1` 的 KxSLog 探针本轮未参与闭环定位（默认模式已闭环）；如未来 chunk_size 协议变化，仍按 diag_report §2 的 shape 日志 + KxSLog 方法定位。
4. 长尾风险与既有各阶段一致：RVA/前端 bundle 绑定 12.1.0.30323；WPS 升级后需复跑 `verify-after-upgrade.ps1`。

## 九、Stage 54 收尾（2026-12-24，v1.2.5）

- 本阶段只做收尾清理、零行为代码改动：README/docs 版本口径修正（README §一标题 v1.2.2→v1.2.5 现状、§六已知限制新增第 10 条「parts 聚合摘要 upload_id=unknown（stage53 已知小项）」；docs 版本头/§0.2/§6.4/§9 资产索引同步 v1.2.5），`package.json` 升 **1.2.5**（`scripts.check` 仍 **38 步**）；备份 `.bak-dsh55`；快照 `release\v1.2.5-20261224\`（MANIFEST 单反斜杠、禁止文件 0、快照内 node --check 0 失败），v1.2.4 及更早快照原样不动。
- 版本口径 grep 前后对比：改前——README:6「v1.2.2 四件套…」标题、docs §6.4 `release\v1.2.1-20261223\ …（当前发布）`；改后——README §一「v1.2.5 现状：四件套 … + 扫描件 OCR（stage53 起 ext/file 本地上传协议实机闭环）」、docs §6.4 `release\v1.2.5-20261224\ …（当前发布）` + v1.2.4/v1.2.3 历史行；历史阶段小节（§7.9–§7.13）与旧限制原文均未改。
- 回归原文（逐条 EXIT=0）：`npm run check` 38 步 `> dsh-wps-local-ai@1.2.5 check` EXIT=0；stage42 `ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)`；stage43 `ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED`；stage46_logging `ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED`；stage46_pdf_local `ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED`；stage47 `ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED`；stage49 `ALL 5/5 STAGE49 CONDITIONAL-FORMAT SELFTESTS PASSED`；stage50_ocr `ALL 5/5 STAGE50 OCR SELFTESTS PASSED`；stage50_gatewaylog `STAGE50 GATEWAY-LOG MIRROR TEST PASSED`；stage52 `ALL 4/4 STAGE52 DOC-SUMMERIZE OCR SELFTESTS PASSED`；stage53 `ALL 6/6 STAGE53 EXT-FILE UPLOAD SELFTESTS PASSED`；stage38 `[7/7] … ALL CHECKS PASSED!`；stage39 `[8/8] … ALL CHECKS PASSED!`；stage40 `ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)`；stage36_mcp `[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!`。
- `hook\verify-after-upgrade.ps1` 原文：`=== dsh-wps-local-ai verify-after-upgrade  WPS root: D:\Users\WPS Office\12.1.0.30323 ===`、`[pe] WPS FileVersion=12.1.0.30323  testedVersion=12.1.0.30323  match=True`、`=== SUMMARY: OK=32  RETEST=0  FAIL=0 ===`、`VERDICT: OK`（VERIFY_EXIT=0，报告落 `%TEMP%\dsh-verify-after-upgrade.json`）。
- `hook\status-hook.ps1` 原文（未重启/停止任何服务）：`gateway: UP   (http://127.0.0.1:8788)`、`gateway processes: 19644`、`hook processes: 1 pids=10528`、`watchdog heartbeat: pid=4304 age=2s alive=True mode=active wpsRunning=True runnerPid=10528`、`attached WPS: 1764/2668/3128`、`P0 hits: 889 … non-whitelist polluted: 0`、`selfcheck: 5 hook points OK, 0 not hit`、`consistency: OK (selfcheck.pids == attachedWps == 1764,2668,3128)`（STATUS_EXIT=0，全绿）。
- 快照复验原文：`FORBIDDEN_RESCAN files=112 hits=0`；`SNAPSHOT_NODE_CHECK files=40 failed=0`；MANIFEST 111 行逐文件行数/字节/SHA256 与磁盘核对 0 失配；4 个改动文件与工作区 SHA256 全等，其余 107 文件与 v1.2.4 快照逐字节一致；v1.2.4 及更早快照未动（v1.2.4 README 仍为 `DA66BC22F8294875`）。
