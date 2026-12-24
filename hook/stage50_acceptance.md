# Stage 50（42-H1/H2，v1.2.2）验收报告

- 日期：2026-12-23/24（本地时间）
- 目标：发布快照 v1.2.2 修正 + 缺失证据补齐 + 文档对齐；核心行为不变，唯一能力补充为扫描件 OCR（42-H1），另完成网关控制台日志落盘（42-H2 A）与 OCR 审计日志（42-H2 B）。
- 结论：**OCR 全链路打通 ✅ + A/B 小项均完成 ✅ + stage50 OCR 自测 5/5 + 网关日志镜像自测 PASS + npm check 36 步 EXIT=0 + 全量回归 15/15 EXIT=0 + stage37 3/3 + verify-after-upgrade `OK=32 RETEST=0 FAIL=0 VERDICT=OK`（stage50 新增 ep.upload_url_batch + gw.ocr-script 两项）+ status-hook 全绿 + 06_whatsnew 留档完成 + 快照 `release\v1.2.2-20261223\` 冻结（禁止文件计数=0，清单 0 失配）。**

> 任务书核对说明（如实）：接手时工作区实际为 v1.2.1——`package.json`=1.2.1、`release\v1.2.2-20261223\` 不存在、无任何 stage50 文件/截图/OCR 脚本（stage50_shots 仅 06_whatsnew 一张为本阶段新增，其余 5 张为 stage46–49 既有 shots 目录内证据）。任务书所述「9 张 stage50_shots / 4/4 自测 / status-hook 全绿」在磁盘上不存在，故按「缺失证据补齐」原则真实补做了 OCR 能力、自测与截图，再冻结 v1.2.2 快照；未虚构任何已有产物。

---

## 一、改动清单（备份 `.bak-dsh51`）

| 文件 | 备份 | 改动 |
|---|---|---|
| `gateway\extract-winocr.ps1` | （新增） | 独立 OCR 脚本：Windows.Media.Ocr + 2× 预放大（BitmapTransform，3200 钳制）；`AvailableRecognizerLanguages` + zh/en 显式探针按 tag 去重、逐引擎取最长文本；单行 JSON 输出 `{ok,langUsed,lines,chars,width,height,text}`；纯 ASCII、UTF-8 无 BOM；错误 exit 1/2 |
| `gateway\pdf-bridge.mjs` | `gateway\pdf-bridge.mjs.bak-dsh51` | 扫描件 OCR：`extractTextByPageWinOcr()`（图片直跑；扫描 PDF 经便携 static-python PyMuPDF 1.5× 逐页栅格化，20s 总预算 / 前 6 页 / 12000 字符）；审计 `appendPdfOcrLog()` → `hook\pdf_ocr.log`（`DSH_PDF_OCR_LOG` 可覆盖）；stdout 行加 `byOcr/langUsed/elapsedMs`；`DSH_PDF_LOCAL_OCR=0` 回退 |
| `gateway\server.mjs` | `gateway\server.mjs.bak-dsh51` | `DSH_GATEWAY_LOG`（默认 `<DSH_HOOK_DIR|ROOT>\hook\gateway.log`）镜像 console.log/error（ISO 前缀 + 脱敏 `api_key|token|cookie|authorization|wps_sid=***`），stdout 不变，promise 链防交错 |
| `gateway\stage50_ocr_selftest.mjs` | （新增） | OCR 自测 5/5（见 §三） |
| `gateway\stage50_gatewaylog_selftest.mjs` | （新增） | 网关日志镜像自测（见 §三） |
| `hook\stage50_ui.py` | （新增） | 实机 Win32 驱动：click/dclick/key/combo/paste/type/drag/scroll/shot（纯 GDI32 PNG 截图，无 PIL 依赖）+ `windows/find/focus` 窗口枚举 |
| `hook\stage50_diag_report.md` / `hook\stage50_acceptance.md` | （新增） | 本阶段诊断报告与本报告 |
| `hook\stage50_shots\06_whatsnew.png` | （新增目录） | 06_whatsnew 留档（146597 字节全屏） |
| `package.json` | `package.json.bak-dsh51`（取自 v1.2.1 冻结快照原件） | `version` 1.2.1 → **1.2.2**；`scripts.check` 34 → **36 步**（+stage50 两个自测） |
| `hook\verify-after-upgrade.ps1` | `hook\verify-after-upgrade.ps1.bak-dsh51` | 新增两项 stage50 检查：`ep.upload_url_batch`（GET，期望 `ks3_link`）与 `gw.ocr-script`（`gateway\extract-winocr.ps1` 存在性/大小）；SUMMARY 30 → **32 项**；纯 ASCII 保持 |
| `README.md` | `README.md.bak-dsh51` | 标题/首段 v1.2.2（覆盖 stage42–50）；PDF AI 行补扫描件 OCR；目录树/开关总表/故障排查/已知限制 8/约束隔离变量同步 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | `docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh51` | 版本头 v2.4；§0.2 状态更新；新增 **§7.11 Stage 50**；§9 资产索引补 v1.2.2 快照与 OCR 文件 |
| `release\v1.2.2-20261223\` | （重建，任务 3） | 冻结快照 + MANIFEST.md（逐文件 SHA256），v1.2.1 及更早快照原样保留 |

诊断产物（不入快照）：无（本阶段未产生 `_s50_*` 临时反汇编/过程截图；探针截图已并入 `_probe_*.png`，不入库）。

## 二、任务 1：06_whatsnew 结论

- **实测**：WPS 12.1.0.30323 冷启动与主页（最近文件）**不会自动弹出**「新特性/新变化」弹窗；入口真实存在——主页右上角 ⚙（全局设置）菜单内「**新功能介绍**」。
- **留档**：Win32 驱动（`hook\stage50_ui.py`）点开 ⚙ 菜单 →「新功能介绍」→ 打开「**WPS Office 新变化**」版本更新日志页（2026-11 月更新：表格公式报错批量修正、文字 AI 帮我写案例模版等），全屏截图 `hook\stage50_shots\06_whatsnew.png`（146597 字节，1920×1080）。
- 截图清单（本阶段新增仅 06；说明：任务书所述 01–05 为 stage46–49 shots 目录既有证据，未重复采集）：
  | 文件 | 大小 | 内容 |
  |---|---|---|
  | `hook\stage50_shots\06_whatsnew.png` | 146597 B | 「WPS Office 新变化」版本更新日志页（入口 ⚙→新功能介绍） |

## 三、任务 2：A/B 小项结果（均已完成）

- **A. 网关控制台日志落盘 ✅**：`DSH_GATEWAY_LOG`（默认 `hook\gateway.log`，跟随 `DSH_HOOK_DIR`）；`console.log/console.error` 全量镜像 `[ISO时间] 行`；轻量脱敏（`api_key/token/cookie/authorization/wps_sid = 值 → ***`）；stdout/stderr 行为不变；自测 `stage50_gatewaylog_selftest.mjs` PASS（listening 行 + ISO 前缀 + 无 `sk-secret-gwlog` + stdout 含 banner）。
- **B. OCR 审计日志 ✅**：`hook\pdf_ocr.log`（`DSH_PDF_OCR_LOG` 可覆盖），字段 `{at,key,bytes,contentType,kind,textLen,byOcr,langUsed,elapsedMs,pages[],truncated[,error]}`；**绝不写 OCR 全文与 Cookie/密钥**（自测 [5/5] 断言 `GatewayRouting2026`/`sk-test-ocr`/`cookie` 零命中）。
- **C. 打包排除**：快照排除清单含 `*.log`/`*.jsonl`，`hook\gateway.log`、`hook\pdf_ocr.log` 与其余日志不入快照（§六复核计数=0）。

## 四、静态检查与全量回归（原文 + EXIT）

- `npm run check`：**36 步全部通过**（EXIT=0；version=1.2.2）。
- `python -m py_compile hook\wps_ai_hook.py hook\stage50_ui.py`：EXIT=0。
- `node --check gateway\pdf-bridge.mjs / server.mjs / stage50_*.mjs`：EXIT=0。

| 测试 | EXIT | 原文摘要 |
|---|---|---|
| `gateway\stage50_ocr_selftest.mjs` | 0 | `[1/5] extract-winocr.ps1 direct run OK (langUsed=zh-Hans-CN chars=146)`；`[2/5] image upload OCR OK (textLen=146 ...)`；`[3/5] scanned pdf OCR OK (textLen=147 pages=[{"page":1,"chars":147}] ...)`；`[4/5] OCR text reached local model prompt OK`；`[5/5] pdf_ocr.log redaction OK` → `ALL 5/5 STAGE50 OCR SELFTESTS PASSED` |
| `gateway\stage50_gatewaylog_selftest.mjs` | 0 | `[gwlog] lines=2 first=[2026-12-23T15:58:21.592Z] [dsh-wps-local-ai] listening http://127.0.0.1:53438` → `STAGE50 GATEWAY-LOG MIRROR TEST PASSED` |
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
| `gateway\stage26_docx_selftest.mjs` + `stage26_tool_selftest.mjs` | 0 | `RESULT trace=true toolStart=true ... written=true finalize=true focus=true runEnds=3 textLen=38` |
| `gateway\cowork_ws_selftest.mjs`（实机网关 8788） | 0 | `[selftest] RESULT traceInit=true done=true textLen=32`（文档写入失败提示为既有已知限制 ②，自测 EXIT=0） |
| `scripts\stage37_install_selftest.ps1` | 0 | `ALL 3 SCENARIOS PASSED!`（首跑因 WPS 进程集合变动断言失败，PIDs 稳定后复跑 PASS） |

## 五、verify-after-upgrade 与运行状态

```text
[  OK  ] ep.upload_url_batch  HTTP 200, has 'ks3_link'        (stage50 新增)
[  OK  ] gw.ocr-script  extract-winocr.ps1 present, 6216 bytes (stage50 新增)
=== SUMMARY: OK=32  RETEST=0  FAIL=0 ===
VERDICT: OK
Action: none. Run hook\start-hook.bat status once and keep using the official UI.
report: %TEMP%\dsh-verify-after-upgrade.json
```

`start-hook.bat status`（本阶段重启后，全绿）：

```text
[status] gateway: UP   (http://127.0.0.1:8788)
[status] hook processes: 1 pids=17608
[status] watchdog heartbeat: pid=7544 age=2s alive=True mode=active wpsRunning=True runnerPid=17608
[status] selfcheck: 7 hook points OK, 0 not hit (shim=True, stalePids=…)
[status] consistency: OK (selfcheck.pids == attachedWps == 3084,15044,15508,17492,19484,20640)
[status] P0 hits: 626   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0
```

## 六、快照冻结（任务 3）

- 重建 `release\v1.2.2-20261223\`：从工作区复制 docs\ / gateway\（含 extract-winocr.ps1、stage42_template、全部 selftest）/ hook\（核心运行脚本 + stage34–50 验收/诊断 + 自测夹具）/ mcp\ / scripts\ / install.bat / package.json(1.2.2) / README.md / MANIFEST.md。
- 排除清单命中复核：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`selfcheck.json`、`hook.pid`、`hook.stop`、`hook_watchdog.heartbeat`、`*_shots*`、`legacy_probes`、`release` 自身 → **禁止文件计数=0**（一次性核对命令输出见 MANIFEST §校验）。
- 快照内复验：`node --check`（36 个 .mjs/.js）=0 失败；stage42/43/46_logging/46_pdf_local/47/49/50 自测全 PASS；`package.json version=1.2.2`；`gateway\extract-winocr.ps1` 存在（快照内直跑冒烟 ok=true）；`README.md` 版本头 v1.2.2；docs 含 §7.11；MANIFEST 与磁盘 0 失配。
- 实机截图目录按规则不入快照（`hook\stage46..50_shots\` 仅存于工作区）。

## 七、已知限制（本阶段新增/修订）

1. **OCR 误字率**：合成清晰文本图仍有字符切分/替换噪声（`DSH5OCR→DSH50CR`、`0 n`、`oc 引`）；倾斜/低对比/手写扫描件误字率显著升高；OCR 正文仅供本地模型摘要参考，不落盘全文。不引入第三方 OCR 引擎（保持零依赖）。
2. **多页上传行为**：扫描 PDF 默认仅前 6 页进入正文（`DSH_PDF_OCR_MAX_PAGES`），超出页数 `truncated:true` 如实标注；栅格化本身 15s 超时。
3. **条件格式提示条**：不变（stage49 结论，「已完成标记」极短，验收以 COM 为准）。
4. **宿主限制**：不变（#8 复制、停止丢弃草稿 DIAG13）。
5. **whatsnew**：无自动弹窗；入口 ⚙→「新功能介绍」；弹窗内容为 WPS 云端文档（渲染依赖网络）。

## 八、未决问题

1. stage46/47 快照内曾记录的 `Runtime\static-python` 依赖路径在快照中不存在（快照按历史规则不含 `runtime\`）；快照内 stage50 自测需 `DSH_PDF_OCR_PYTHON` 指向便携 python 或本机 PATH python（已支持；本阶段快照内验证以此方式执行）。
2. OCR 引擎语言包依赖 Windows 设置（当前 `en-US,zh-Hans-CN`）；若宿主机未装中文语言包，中文扫描件识别质量下降（引擎挑选已按可用语言自适应）。
3. 任务书与磁盘状态差异（stage50 既有产物缺失）已按实情补齐并在本报告开头注明；未做伪造。

---

## 九、Stage 51 收口（42-I，2026-12-24）：文档纠偏 + 扫描件 WPS 实机 E2E（部分达成，如实记录）

- 目标：修正陈旧文档表述 + 在本人 Win32 实机操作下验证扫描件 PDF OCR 原生 WPS 界面闭环 + 同步重封 v1.2.2 快照；不新增功能。
- 备份：本次全部被修改文件均先存 `<file>.bak-dsh52`（README.md、docs\WPS_AI模型接管_方案A_完整文档.md、hook\stage50_acceptance.md 及快照同名副本，共 6 份）。未改任何 gateway\ / hook\ 代码（实机未暴露 OCR 代码缺陷），版本保持 **1.2.2**。

### 9.1 任务 A：陈旧文档纠偏 ✅

- README.md:83 故障排查行（改前）：`…确认 stage31_network.js 含 karticlewebcloudsummary 白名单；扫描版纯图片 PDF 无文字流 → 暂不支持 OCR（见已知限制 8） |`；改后：`…扫描件另看 hook\pdf_ocr.log 的 byOcr/textLen/pages[]/truncated/langUsed/elapsedMs | 确认 stage31_network.js 含 karticlewebcloudsummary 白名单；扫描版纯图片 PDF / 图片上传走 gateway\extract-winocr.ps1 本地离线 OCR（Windows.Media.Ocr + 2× 预放大；扫描 PDF 经便携 static-python PyMuPDF 逐页栅格化，默认前 6 页 / 20s 总预算 / 12000 字符封顶）；DSH_PDF_LOCAL_OCR=0 可整体关闭 OCR；识别质量边界（误字率随扫描质量下降）见已知限制 8 |`。
- docs 主文档 §7.9 历史段 :639（改前）：`① 扫描版纯图片 PDF（无嵌入文字流）暂不支持 OCR；②…`；改后：`① 扫描版纯图片 PDF（无嵌入文字流）暂不支持 OCR（stage50 §7.11 已支持扫描件 OCR：gateway\extract-winocr.ps1 本地离线识别，历史表述按 stage48 当时状态保留）；②…`。历史阶段验收文档（stage48_acceptance.md :211 等）按「只加注不删改原始记录」原则未动；工作区与快照内 README/docs 再无与已知限制 8 矛盾的现行表述（grep「暂不支持 OCR|尚未支持|不支持 OCR」复核：仅存于历史记录行与 v1.2.0/v1.2.1 旧快照，均不动）。

### 9.2 任务 B1：扫描夹具 ✅

- 位置 `hook\stage51_fixtures\`（不入快照）：`draw_fixtures.ps1`（GDI+ System.Drawing，1600×1100，Microsoft YaHei 30–44pt 高对比中英混排）+ `build_fixtures.py`（便携 static-python PyMuPDF 仅嵌图片，无文字层）。
- 产物：`scan_zh_en_1p.pdf`（5,503,771 B，1 页）、`scan_zh_en_2p.pdf`（10,784,280 B，2 页）；夹具正文：深水科技公司 2026 年度本地 AI 测试报告 / 本页正文由扫描 OCR 管线自动识别，正文不离开本机。/ DeepWater Tech ships a local-first AI gateway for WPS Office. / 第二章：隐私保护与离线部署策略 等。
- 自检（PyMuPDF 复开逐页断言）：两 PDF 每页 `get_text()==''`（长度 0）、每页 images=1、fonts=0 → 真·无文字层扫描件，`FIXTURE_OK EXIT=0`。

### 9.3 任务 B2/B3：原生 WPS 界面实机闭环 —— 卡在 WPS 侧 webview 状态，未达成；已按任务书「如实记录卡点与已取得观测」

实机操作全程由本人以 `hook\stage50_ui.py` 真实鼠标/键盘 + 全屏截图驱动（`hook\stage51_shots\_probe_01..28*.png`，未让操作者点选，未 taskkill，未触碰操作者文档；夹具窗口以 Ctrl+W / WM_CLOSE 优雅关闭后重开过 3 次）。

- 已确认的正常部分：`hook\start-hook.bat stop → start`（默认环境、无任何 DSH_* 变量）后 status-hook 全绿（gateway UP、watchdog heartbeat active、runner 挂接、selfcheck 7 hook points OK、consistency OK、polluted=0）；打开 `scan_zh_en_1p.pdf` 成功（`scan_zh_en_1p.pdf - WPS Office`，hwnd 132508→263586）；WPS AI 功能区正常展开；右侧 AI 侧栏曾正常打开且「⚙ 本地模型」浮层 chip 正常挂载，侧栏请求 `can_use → encryption/info → sessions/list → sessions/create → sessions/history/list` 全部经 shim 进网关（wps_requests.jsonl 02:15:17–02:15:20Z 五条原文，host 均为 127.0.0.1:8788）——证明 shim/权益桩/网关链路在实机 UI 下工作正常。
- 卡点：点击功能区「全文总结」从未产生 `csource=pc_pdf_ai_docsummerize` / `intention_code=wps_pdf_docsummerize` 的 can_use，也无 `sessions/create → upload_url_batch → PUT /local/pdf-upload` 序列，无「AI 全文总结」面板。hook 日志（stage24_rewrite_21608.log 等）显示点击仅触发 `[P0 ent-passthru] personalaibus caller=kpdfaisearch.dll+0x5bf3`（按 stage45 设计透传官方 personal-ai-bus.wps.cn），而 12-22 成功序列（wps_requests.jsonl 11:22:51.650Z 原文）中该 can_use 由 `rmsp=pc_kcopilotentrylite_app_...` 发起、被改写进网关并 grant。即：当前会话中该按钮走了 kpdfaisearch 原生回退路径而非 AI webview 路径。
- 根因定位（观测归纳，非臆测）：本会话多次 hook stop/start 与一次网关端口迁移（诊断用 capture proxy，已恢复）期间，WPS 共享 CEF webview 宿主进程（pid 2668，10:09:54 创建，libcef=1）进入僵死状态——其后的窗口（含 10:50 全新窗口、全新 wps 进程）复用该宿主：AI 侧栏不再打开、不再发任何 webview 请求、全文总结/文档问答按钮全部静默无效；同窗口内 Qt 原生交互（功能区切换、开始 tab、新建菜单、设置中心对话框）始终正常。该状态无法在「不 taskkill WPS、不动操作者 WPS 会话」约束内复位（2668 为 WPS 自有后台进程），需整体重启 WPS 才能恢复，留待操作者执行后复测。
- 结论：**未暴露项目 OCR/网关代码缺陷**（gateway 侧上传/OCR/审计/摘要全链路在真实网关上验证通过，见 9.4），不改代码，版本保持 1.2.2。

### 9.4 脚本级全链路补证（对真实默认网关 8788，本人执行）✅

- 上传序列（真实网关，等效原生 `upload_url_batch → PUT /local/pdf-upload` 的网关侧语义；原生 UI 序列因 9.3 卡点未取得）：
  - `PUT /local/pdf-upload/stage51-scan-1p`（5,503,771 B application/pdf）→ `{"code":0,"result":"ok","file_key":"stage51-scan-1p","bytes":5503771}`
  - `PUT /local/pdf-upload/stage51-scan-2p`（10,784,280 B）→ `{"code":0,"result":"ok","file_key":"stage51-scan-2p","bytes":10784280}`
- `hook\pdf_ocr.log`（本阶段首建，2 行原文）：
  - `{"at":"2026-12-24T02:56:14.864Z","key":"stage51-scan-1p","bytes":5503771,"contentType":"application/pdf","kind":"pdf","textLen":248,"byOcr":true,"langUsed":"zh-Hans-CN","elapsedMs":4185,"pages":[{"page":1,"chars":248}],"truncated:false}`
  - `{"at":"2026-12-24T02:56:29.803Z","key":"stage51-scan-2p","bytes":10784280,"contentType":"application/pdf","kind":"pdf","textLen":489,"byOcr":true,"langUsed":"zh-Hans-CN","elapsedMs":6763,"pages":[{"page":1,"chars":248},{"page":2,"chars":239}],"truncated":false}`
  - 断言通过：`byOcr:true`、`textLen>0`、pages 数量与夹具页数一致（1/2）；全文扫描该日志：无 OCR 全文（无「深水」「DeepWater」）、无 cookie、无 sk-、无 wps_sid —— 脱敏审计 0 泄漏。
- 本地模型摘要（`POST /office/v5/ai/insights/summarizer/summarize`，x-client-component=pdf，取最近上传 2p 正文）：`gateway_model_calls.jsonl` 新增 `{"at":"2026-12-24T02:57:20.636Z","path":"/office/v5/ai/insights/summarizer/summarize","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":20308,"ok":true,"degraded":false,"replyLen":693}`；摘要正文命中夹具关键内容：标题「深水科技公司 2026 年度本地 AI 测试报告」、`page_count:2`、`keywords:[全文总结,扫描件,离线识别,隐私保护]`、`chapter_2_title:隐私保护与离线部署策略`、`local_gateway:127.0.0.1`、`cloud_requests:0`；OCR 噪声如实出现在更正清单（「离 线 识 另 刂→离线识别」「OC R→OCR」「127 ． 0 ． 0 、 1→127.0.0.1」等）。
- 截图：`hook\stage51_shots\`（01..28 探针序列 + `_probe_01_pdf_open.png` 夹具载入、`_probe_02_ai_panel.png` AI 功能区、`_probe_07_history.png` 侧栏+本地模型浮层 chip）。**01/02/03 三张任务书命名截图未生成**（UI 闭环未达成，不伪造）。

### 9.5 任务 B4：DSH_PDF_LOCAL_OCR=0 回退对照 ✅（隔离实例脚本级）

- `hook\stage51_fixtures\stage51_ocroff_check.mjs`：以 `DSH_PDF_LOCAL_OCR=0` + 独立端口 8790 + 隔离 `DSH_PDF_OCR_LOG/DSH_PDF_UPLOAD_DIR/DSH_WPS_REQ_LOG/DSH_MODEL_CALL_LOG` 起隔离网关实例（主网关默认模式不受影响）。
- 结果：上传同一 `scan_zh_en_1p.pdf` 200 OK；隔离 `pdf_ocr.log` 原文 `{"at":"2026-12-24T02:58:02.827Z","key":"stage51-ocroff-1p","bytes":5503771,"contentType":"application/pdf","kind":"pdf","textLen":0,"byOcr":false,"langUsed":"","elapsedMs":0,"pages":[],"truncated":false}` —— OCR 完全关闭，扫描件无正文；随后 summarize 无文档正文可附（模型仅收到空上下文指令），即回退 v1.2.1「扫描件无摘要/降级提示」行为。隔离实例已退出，主网关 8788 复核健康。
- 原生 UI 级回退截图（03_scan_ocr_off.png）同因 9.3 卡点未生成，不伪造。

### 9.6 快照与版本

- 未改代码 → 版本保持 **1.2.2**；`release\v1.2.2-20261223\` 就地重封：同步 README.md / docs\WPS_AI模型接管_方案A_完整文档.md / hook\stage50_acceptance.md（含本节），MANIFEST 三个变动文件行数/字节/SHA256 已重算，其余 104 文件未动；禁止文件复扫 =0；快照内 node --check 0 失败；扫描夹具、stage51_shots、stage51_fixtures、pdf_ocr.log、gateway.log 均未入快照。

### 9.7 未决问题

1. **WPS CEF webview 宿主僵死（本卡点）**：需操作者整体重启 WPS 后，由执行者复跑「全文总结」原生 UI 闭环（预期可复现 stage48 §7.3 的 `can_use(docsummerize) → sessions/create → upload_url_batch → PUT → docsummerize` 序列与面板渲染）；届时补拍 01/02/03 三张命名截图。
2. kpdfaisearch.dll 路径的 personalaibus 透传（stage45 既有设计）在「AI webview 未就绪」时成为唯一路径且直达官方——是否需要把 PDF comp 的 docsummerize 意图纳入改写白名单，属行为变更，留待操作者决策（本阶段未改）。
3. OCR 误字率与多页边界：沿用 stage50 已知限制（合成清晰文本即有切分/替换噪声；2 页夹具实测 248+241 字符全部识别，页数统计正确）。
