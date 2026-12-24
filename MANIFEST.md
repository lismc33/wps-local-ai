# dsh-wps-local-ai v1.2.2 冻结快照 MANIFEST

- 冻结时间：2026-12-24 00:20（本地时间；版本日期 2026-12-23）；**2026-12-24 stage51（42-I）收口就地重封**：文档纠偏 + 扫描件 OCR 真实网关脚本级全链路补证 + 实机卡点如实记录（详见 hook\stage50_acceptance.md §九），仅改 3 个文档文件，代码与版本（1.2.2）不变
- 基线：stage50（42-H1/H2）扫描件 OCR + 日志落盘 + 发布快照修正后冻结；stage51 收口重封见 §七
- 快照文件数：**108**（交付文件 107 + 本 MANIFEST）
- 结构：`docs\` / `gateway\` / `hook\` / `mcp\` / `scripts\` / `install.bat` / `package.json` / `README.md` / `MANIFEST.md`
- 排除（必须不命中，实测 **禁止文件计数=0**）：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook.stop`、`hook\hook_watchdog.heartbeat`、任何 `*_shots*` 目录、`legacy_probes` 目录、`release\` 自身、`_s49_*`/`_s50_*` 临时产物、`runtime\`（便携运行时，安装包另行分发）
- 相对 v1.2.1 新增（6）：`gateway\extract-winocr.ps1`、`gateway\stage50_ocr_selftest.mjs`、`gateway\stage50_gatewaylog_selftest.mjs`、`hook\stage50_acceptance.md`、`hook\stage50_diag_report.md`、`hook\stage50_ui.py`
- 相对 v1.2.1 修改（6）：`gateway\pdf-bridge.mjs`、`gateway\server.mjs`、`hook\verify-after-upgrade.ps1`、`package.json`、`README.md`、`docs\WPS_AI模型接管_方案A_完整文档.md`（其余 95 个文件与 v1.2.1 快照逐字节一致，SHA256 相同）

## 一、版本内容（v1.2.1 → v1.2.2 变更摘要）

| 文件 | 改动 |
|---|---|
| `gateway\extract-winocr.ps1` | **新增**：独立 OCR 脚本（Windows.Media.Ocr 本地离线识别 + **2× 预放大**，3200 长边钳制）；`AvailableRecognizerLanguages` + zh-Hans-CN/en-US 探针按 tag 去重、逐引擎取最长文本；单行 JSON `{ok,langUsed,lines,chars,width,height,text}`；纯 ASCII |
| `gateway\pdf-bridge.mjs` | local-upload 接入扫描件 OCR：图片直跑脚本；扫描 PDF 经便携 static-python PyMuPDF 1.5× 逐页栅格化再逐页 OCR（**总预算 20s**、默认前 6 页、12000 字符封顶、超时/超页 `truncated:true`、`DSH_PDF_LOCAL_OCR=0` 回退）；新增 **OCR 审计日志** `hook\pdf_ocr.log`（`DSH_PDF_OCR_LOG` 可覆盖；`{at,key,bytes,contentType,kind,textLen,byOcr,langUsed,elapsedMs,pages[],truncated}`，绝不落全文/密钥/Cookie） |
| `gateway\server.mjs` | **网关控制台日志落盘**：`DSH_GATEWAY_LOG`（默认 `hook\gateway.log`）镜像 `console.log/error` 为 `[ISO时间]` 前缀脱敏文本行，stdout 行为不变 |
| `gateway\stage50_ocr_selftest.mjs` | **新增**：OCR 自测 5/5（直跑脚本契约 / 图片上传 OCR / 扫描 PDF 逐页 OCR / OCR 正文进入本地模型 prompt / 审计日志字段与脱敏） |
| `gateway\stage50_gatewaylog_selftest.mjs` | **新增**：网关日志镜像自测（listening 行 + ISO 前缀 + 无 apiKey + stdout 不变） |
| `hook\verify-after-upgrade.ps1` | **新增两项**：`ep.upload_url_batch`（GET，期望 `ks3_link`）与 `gw.ocr-script`（`gateway\extract-winocr.ps1` 存在性/大小）；SUMMARY 30 → **32** |
| `hook\stage50_ui.py` / `stage50_acceptance.md` / `stage50_diag_report.md` | **新增**：Win32 实机驱动（纯 GDI32 截图）/ 验收报告 / 诊断报告 |
| `package.json` | 1.2.1 → **1.2.2**；`npm run check` 34 → **36 步** |
| `README.md` / `docs\WPS_AI模型接管_方案A_完整文档.md` | v1.2.2 同步（PDF AI 扫描件 OCR 行、开关总表、已知限制 8、版本头 v2.4、新增 **§7.11**、资产索引） |

### 1.1 OCR 参数与实测（真机）

- 2× 预放大；脚本直跑实测 2.4s（760×300 中英文本图 → 1520×600，chars≈146–159，`langUsed=zh-Hans-CN`）。
- 图片 OCR：textLen=146，2.4s；单页扫描 PDF：textLen=147，3.6s；**7 页扫描 PDF 多页实测**：默认取前 **6** 页（pages=[1..6]）、`truncated=true`、textLen=856、14.9s（20s 预算内）。
- **英文页语言选择**：纯英文图 → `langUsed=en-US`（zh 引擎不占优时自动切 en-US）；中英混排 → `zh-Hans-CN`。
- **22s→20s 超时说明**：原内联 WinRT 片段为单次 8s `-Command`（无预放大/无逐页/无预算）；本版改为独立 `-File` 脚本，**整次 local-upload OCR 总预算 20s**（`DSH_PDF_OCR_TIMEOUT_MS`，默认 20000ms，下限 5000），单页 8s（`OCR_PER_PAGE_TIMEOUT_MS` 常量），栅格化 15s；超时优雅返回已识别部分并标 `truncated`。实际单页 2.4–3.6s，7 页 14.9s。
- OCR 误字率（实测观察，如实记录）：合成清晰文本仍有字符切分/替换噪声（`DSH5OCR→DSH50CR`、`gateway→g ateway`、`0 n`），倾斜/低对比/手写扫描件显著更高；OCR 正文仅供本地模型摘要参考，**不落盘任何全文**。

### 1.2 stage51（42-I）收口变更（2026-12-24，仅文档 3 文件）

| 文件 | 改动 |
|---|---|
| `README.md` | 故障排查「PDF 全文总结/扫描件」行：删除陈旧的「扫描版纯图片 PDF 无文字流 → 暂不支持 OCR」，改为真实行为（extract-winocr.ps1 本地离线 OCR + PyMuPDF 逐页栅格化参数 + pdf_ocr.log 排查字段 + DSH_PDF_LOCAL_OCR=0 开关），指向已知限制 8 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | §7.9 历史段已知限制 ① 句末加注「（stage50 §7.11 已支持扫描件 OCR：gateway\extract-winocr.ps1 本地离线识别，历史表述按 stage48 当时状态保留）」；其余历史记录未动 |
| `hook\stage50_acceptance.md` | 新增「§九 Stage 51 收口」：文档纠偏记录、B1 扫描夹具（无文字层自检 get_text()==''）、B2 原生 UI 闭环卡点如实记录（WPS CEF webview 宿主僵死，未让操作者点选、未 taskkill）、B3 真实网关脚本级全链路证据（pdf_ocr.log/model_calls 原文行、摘要命中夹具关键词）、B4 OCR=0 隔离回退对照、未决问题 |

stage51 过程产物（`hook\stage51_fixtures\`、`hook\stage51_shots\`、`hook\pdf_ocr.log`、`hook\gateway.log` 等）按排除规则**不入快照**；备份统一存工作区 `.bak-dsh52` / `.bak-dsh52-stage\`。


## 二、全量验证（2026-12-23/24 实测）

| 验证 | 结果 |
|---|---|
| `npm run check`（工作区 36 步 node --check） | EXIT=0，FAILED=0（version=1.2.2） |
| 快照内 `node --check`（36 个 .mjs/.js） | `SNAPSHOT_NODE_CHECK files=36 failed=0` |
| 快照内 stage50_ocr_selftest | `ALL 5/5 STAGE50 OCR SELFTESTS PASSED`（EXIT=0；`DSH_PDF_OCR_PYTHON`→工作区 static-python） |
| 快照内 stage50_gatewaylog_selftest | `STAGE50 GATEWAY-LOG MIRROR TEST PASSED`（EXIT=0） |
| 快照内 stage42 / 43 / 46_logging / 46_pdf_local / 47 / 49 | 5/5、7/7、4/4、2/2、4/4、5/5 全 PASS（EXIT=0） |
| 工作区 stage38 / 39 / 40 | 7/7、8/8、8/8 全 PASS（EXIT=0） |
| 工作区 stage36 mcp / stage29 history / stage35 config / stage32 stream / stage26 docx+tool / cowork_ws | 28/28、26/26、9/9、equalsReference:true、textLen=38、textLen=32（EXIT=0） |
| `scripts\stage37_install_selftest.ps1` | `ALL 3 SCENARIOS PASSED!`（EXIT=0；首跑因 WPS 进程集合变动断言失败，PIDs 稳定后复跑 PASS） |
| `hook\verify-after-upgrade.ps1` | `SUMMARY: OK=32 RETEST=0 FAIL=0` `VERDICT: OK`（含新增 `ep.upload_url_batch`、`gw.ocr-script`） |
| `status-hook`（重启后） | gateway UP、hook 1、watchdog heartbeat alive、selfcheck 7 hook points OK、consistency OK、polluted=0 |
| `python -m py_compile hook\wps_ai_hook.py hook\stage50_ui.py` | EXIT=0 |
| 回归 | 15 项自测 EXIT=0（stage26/29/32/35/36/38/39/40/42/43/46×2/47/49/cowork_ws）+ stage50 两项 = 17 项全 PASS |
| 实机证据 | 06_whatsnew：`hook\stage50_shots\06_whatsnew.png`（146597 B，全屏；WPS 主页 ⚙→新功能介绍→WPS Office 新变化）；历史实机证据见 `hook\stage46..49_shots\`（不入快照） |
| ASCII/CRLF | `install.bat`（nonAscii=0，CRLF）、`hook\start-hook.bat`（nonAscii=0，CRLF）、`gateway\extract-winocr.ps1`（nonAscii=0）、`hook\verify-after-upgrade.ps1`（nonAscii=0） |

## 三、安全审计

- 快照内**禁止文件计数=0**（扫描：`*.log` / `*.jsonl` / `*.png` / `*.bak*` / `config.json` / `selfcheck.json` / `hook.pid` / `hook.stop` / `hook_watchdog.heartbeat` / `_s49_*` / `_s50_*` / `*_shots*` 目录 / `legacy_probes` / `.cache` / `__pycache__`）。
- 敏感泄漏：`hook\pdf_ocr.log` 与 `hook\gateway.log` 均不入快照；`pdf-bridge.mjs` 审计字段无 OCR 全文（自测 [5/5] 断言 `GatewayRouting2026`/`sk-test-ocr`/`cookie` 零命中）；`server.mjs` 镜像行有 `api_key|token|cookie|authorization|wps_sid=***` 脱敏（自测断言无 apiKey）；`extract-winocr.ps1` 仅输出 OCR 文本 JSON，不读写 Cookie/token；快照内无明文 `sk-` 密钥（`gateway\config.json` 已排除）。
- 快照内过程审计：构建后一次验证曾因临时脚本漏设 `DSH_WPS_REQ_LOG` 在快照内产生 `hook\wps_requests.jsonl` 与空 `.cache\`，已精确删除并复扫（禁止文件计数=0，文件数 107）。

## 四、已知限制

1. **扫描件 / OCR 误字率**：OCR 引擎为 Windows.Media.Ocr（依赖系统语言包，本机 `en-US,zh-Hans-CN`），合成清晰文本仍有切分/替换噪声（`DSH5OCR→DSH50CR`、`gateway→g ateway`），低质量/倾斜/手写扫描件误字率更高；不引入第三方 OCR 引擎。
2. **多页上传行为**：扫描 PDF 默认仅前 6 页 OCR 进入正文（`DSH_PDF_OCR_MAX_PAGES`），超出 `truncated:true`；总预算 20s（`DSH_PDF_OCR_TIMEOUT_MS`）、栅格化 15s、单页 8s；`DSH_PDF_LOCAL_OCR=0` 完全回退 v1.2.1（扫描件返回降级提示）。
3. **条件格式提示条**：不变（stage49 结论：「已完成标记」极短连拍未捕获，验收以 COM `FormatConditions.Count=1` 为准）。
4. **宿主限制**：不变（#8 复制仅浮层缓解、停止确认丢弃未完成草稿 DIAG13、P2 hits=0 等，详见 README 已知限制）。
5. **whatsnew**：WPS 12.1.0.30323 无自动「新特性」弹窗；入口 ⚙→「新功能介绍」，内容为云端文档（依赖网络渲染）。

## 五、安装 / 升级 / 回退说明

1. **安装**：解压到任意目录 → `install.bat`（便携 `runtime\node.exe`/`python` 优先，缺 Python/Frida 自动降级 Gateway+MCP；默认不注册旧 `addins\*`）；安装后 `hook\start-hook.bat status` 应全绿（gateway UP、selfcheck 7 hook points OK、consistency OK、polluted=0）。
2. **升级自 v1.2.1**：覆盖 docs\ / gateway\ / hook\ / mcp\ / scripts\ / package.json / README.md / install.bat；保留 `gateway\config.json`；重启网关（`hook\start-hook.bat stop` → `start`）。`DSH_PDF_OCR_PYTHON` 可选（默认自动探测 `runtime\static-python\python.exe`）。
3. **验证扫描件 OCR**：`hook\start-hook.bat start` → 打开扫描版 PDF → WPS AI「全文总结」；`hook\pdf_ocr.log` 应出现 `byOcr:true`、`textLen>0`、`langUsed`、`elapsedMs`、`pages[]`；`hook\gateway.log` 有 `[pdf-bridge] local-upload ... byOcr=true`。
4. **回退**：`DSH_PDF_LOCAL_OCR=0` 仅关闭 OCR（恢复 v1.2.1 行为）；`DSH_ENT_REWRITE=0` / `DSH_V2_CRYPTO=0` / `DSH_ENTITLEMENT_STUB=0` 同 v1.2.1；`install.bat uninstall` 或 `hook\start-hook.bat stop` → 官方云 AI 恢复。
5. **WPS 升级后**：跑 `hook\verify-after-upgrade.ps1`（现 32 项，含 `ep.upload_url_batch` 与 `gw.ocr-script`）；OCR 语言包缺失时 `extract-winocr.ps1` 自动退化（`langUsed` 取可用 tag 或 `ok:false`）。

## 六、文件清单（路径 / 行数 / 字节 / SHA256 前 16 位）

| 文件 | 行数 | 字节 | SHA256 |
|---|---|---|---|
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 711 | 88684 | `86B626D82963AF17…` |
| `gateway\ai-encryption.mjs` | 222 | 10499 | `F0712515BDF31325…` |
| `gateway\config.example.json` | 24 | 488 | `3F8EB585E6AD59C9…` |
| `gateway\conversation-store.mjs` | 43 | 1360 | `F9C87A9381C396BF…` |
| `gateway\cowork_ws_selftest.mjs` | 66 | 2833 | `47A8B3E3D3BB9ECC…` |
| `gateway\cowork-bridge.mjs` | 2112 | 114708 | `4E27694E6BA69A05…` |
| `gateway\cowork-passthrough.mjs` | 317 | 11574 | `E341DB9D06E224BD…` |
| `gateway\docx-writer.mjs` | 182 | 7048 | `9EDFA69A4E25DDAF…` |
| `gateway\entitlement-stub.mjs` | 244 | 11183 | `8B3682DEB80331CE…` |
| `gateway\et-bridge.mjs` | 905 | 37660 | `56B0CF9F50D0E16E…` |
| `gateway\extract-winocr.ps1` | 130 | 6216 | `E1140D2DD50C1CCA…` |
| `gateway\helper\LICENSE.dsh-office` | 22 | 1061 | `7182031F322CD4DC…` |
| `gateway\helper\OfficeHelper.cs` | 10018 | 571156 | `1933C1024383C5DF…` |
| `gateway\helper-client.mjs` | 168 | 5227 | `30B118494BE25306…` |
| `gateway\history-store.mjs` | 422 | 16673 | `FD1E68714C392B86…` |
| `gateway\model-client.mjs` | 136 | 5138 | `E109ACA2B60637B0…` |
| `gateway\pdf-bridge.mjs` | 823 | 34315 | `E00725BBCE7D6200…` |
| `gateway\server.mjs` | 1913 | 82978 | `F7AB8157E2B60F80…` |
| `gateway\settings-overlay.js` | 526 | 26950 | `E1C9C8F000C1D9CC…` |
| `gateway\stage26_docx_selftest.mjs` | 9 | 444 | `C62B37A1922DBD3F…` |
| `gateway\stage26_tool_selftest.mjs` | 167 | 6568 | `E7216A99E187FD5D…` |
| `gateway\stage29_history_selftest.mjs` | 271 | 16015 | `055FAF1F5211BE08…` |
| `gateway\stage32_stream_selftest.mjs` | 125 | 5827 | `D276F0B789851105…` |
| `gateway\stage35_config_selftest.mjs` | 334 | 13939 | `D20E530B81D81053…` |
| `gateway\stage38_excel_selftest.mjs` | 269 | 11968 | `4A0FF1C49FAAC519…` |
| `gateway\stage39_ppt_selftest.mjs` | 376 | 17235 | `61DF0E44C364B9A5…` |
| `gateway\stage40_pdf_selftest.mjs` | 376 | 16814 | `0B4FEDC6D2388C49…` |
| `gateway\stage42_entitlement_selftest.mjs` | 305 | 15719 | `7A93E20CE723599E…` |
| `gateway\stage42_template\entry_cfg_687822.json` | 673 | 30472 | `3D509D55AF40613A…` |
| `gateway\stage43_shim_selftest.mjs` | 205 | 11990 | `65E297E52EF72024…` |
| `gateway\stage46_logging_selftest.mjs` | 206 | 8511 | `8D941447ABD33190…` |
| `gateway\stage46_pdf_local_selftest.mjs` | 207 | 8603 | `FF5AF418AEA20B05…` |
| `gateway\stage47_v2_crypto_selftest.mjs` | 43 | 2254 | `4CDC51DB5EA79FBC…` |
| `gateway\stage49_condfmt_selftest.mjs` | 228 | 11113 | `D22124B278138CC2…` |
| `gateway\stage50_gatewaylog_selftest.mjs` | 69 | 3500 | `E15DDDAED26B6218…` |
| `gateway\stage50_ocr_selftest.mjs` | 262 | 12462 | `714B0AC567085104…` |
| `gateway\summarize_ws_log.mjs` | 28 | 1173 | `CF311F1513122D39…` |
| `gateway\v2-crypto.mjs` | 58 | 2486 | `7D8B0A7D2463283F…` |
| `gateway\wpp-bridge.mjs` | 576 | 23007 | `F6C27D36A061541F…` |
| `hook\abort-persist-watcher.ps1` | 143 | 5910 | `37CB9AE0FDA8CEF5…` |
| `hook\hook_watchdog.ps1` | 196 | 9637 | `F07C7BC99CE74182…` |
| `hook\stage24_rewrite.js` | 1061 | 61457 | `D99D896327D4E604…` |
| `hook\stage28_ui.ps1` | 191 | 7618 | `A0B47A79461798E2…` |
| `hook\stage30_cleanup.ps1` | 82 | 5564 | `1DEF6A25B6FD1EEB…` |
| `hook\stage31_network.js` | 778 | 64541 | `A90AF07380F711DC…` |
| `hook\stage32_cold.ps1` | 94 | 4775 | `2FA70968C61EF82B…` |
| `hook\stage32_stopconfirm.ps1` | 54 | 2982 | `DE9DBECA7D84DD6E…` |
| `hook\stage33_diag13_flow.ps1` | 137 | 9427 | `1E1E175363526A6B…` |
| `hook\stage34_acceptance.md` | 118 | 7632 | `7B5493DEB288E4E6…` |
| `hook\stage35_acceptance.md` | 101 | 7491 | `3DE40467998AB75C…` |
| `hook\stage36_acceptance.md` | 73 | 5538 | `814ED54E3DCCAC3D…` |
| `hook\stage37_acceptance.md` | 76 | 5255 | `7C089BCAD08CBDE1…` |
| `hook\stage38_acceptance.md` | 68 | 5457 | `25C70DA46236D347…` |
| `hook\stage39_acceptance.md` | 129 | 14772 | `018B75D3EFF73D3B…` |
| `hook\stage40_acceptance.md` | 113 | 9582 | `66DF1488F402DB3D…` |
| `hook\stage41_release_v1.1.0_acceptance.md` | 109 | 11300 | `58EDB205A3F44565…` |
| `hook\stage42_acceptance.md` | 148 | 12533 | `FF5A6F4F4F6FA937…` |
| `hook\stage42_diag_report.md` | 112 | 7310 | `C48D89B1523F3CE9…` |
| `hook\stage42_find_symbol_dlls.py` | 44 | 1534 | `97B196028D81CB8A…` |
| `hook\stage42_probe_extract.py` | 101 | 4037 | `56BDF9106A88222A…` |
| `hook\stage42_scan_exports.py` | 94 | 3547 | `04C30304CBBB7D24…` |
| `hook\stage42_scan_exports2.py` | 106 | 3845 | `19534BF8C7711103…` |
| `hook\stage42_scan_exports3.py` | 109 | 4191 | `2300D385291A34A7…` |
| `hook\stage42_scan_root_and_imports.py` | 163 | 7383 | `16BC5FD22CB126D7…` |
| `hook\stage43_acceptance.md` | 101 | 9253 | `195BA17BFE28967E…` |
| `hook\stage43_diag_report.md` | 59 | 8276 | `C7107B17D16E80B3…` |
| `hook\stage44_acceptance.md` | 140 | 11299 | `6F060E8EED793D1B…` |
| `hook\stage44_diag_report.md` | 70 | 6694 | `7BBFE9D73B155163…` |
| `hook\stage45_acceptance.md` | 40 | 3747 | `8AF111BA5D95D5F1…` |
| `hook\stage45_diag_report.md` | 30 | 2150 | `B21DC777838DDACA…` |
| `hook\stage46_acceptance.md` | 80 | 9446 | `2E323EE5E9E3E086…` |
| `hook\stage46_diag_report.md` | 59 | 4889 | `0D6AD968147E506A…` |
| `hook\stage47_acceptance.md` | 76 | 7022 | `30F75EC480179F5D…` |
| `hook\stage47_diag_report.md` | 90 | 8119 | `6CAC6AE61DC4FD01…` |
| `hook\stage47_dis.py` | 79 | 2802 | `D737E2B191F218C8…` |
| `hook\stage47_live_click.py` | 45 | 1460 | `80183AFE5AA1AC04…` |
| `hook\stage47_test.pdf` | 42 | 1008 | `AE0A9CA74D33FA75…` |
| `hook\stage47_test.xlsx` | 9 | 1637 | `139DA489C8858611…` |
| `hook\stage48_acceptance.md` | 214 | 23555 | `B2AC9646C749960C…` |
| `hook\stage49_acceptance.md` | 126 | 11655 | `4154C89DE2B50FA5…` |
| `hook\stage49_diag_report.md` | 91 | 7846 | `827EBC32504DED01…` |
| `hook\stage49_dis.py` | 101 | 3894 | `921AFDB77ED31259…` |
| `hook\stage49_ui.py` | 134 | 4258 | `45381BB36221AE3D…` |
| `hook\stage50_acceptance.md` | 170 | 22782 | `EBF56F63A28046CE…` |
| `hook\stage50_diag_report.md` | 67 | 6525 | `322FF502668DDA2A…` |
| `hook\stage50_ui.py` | 220 | 7893 | `7036C7AC33AF23DA…` |
| `hook\start-hook.bat` | 90 | 4912 | `3F48CDEC44226F6A…` |
| `hook\status_tool_result.py` | 70 | 2230 | `C4D1A42AE5C8255C…` |
| `hook\status-hook.ps1` | 218 | 11493 | `6BDDF657E93C0BF4…` |
| `hook\stop-hook.ps1` | 52 | 2019 | `9558B9F9B077082E…` |
| `hook\verify_after_upgrade_pe.py` | 175 | 8527 | `714B138DC324A9FC…` |
| `hook\verify-after-upgrade.ps1` | 146 | 10965 | `E5606BEEC3978E79…` |
| `hook\wps_ai_hook.js` | 122 | 5167 | `1EE08E4E87A24D77…` |
| `hook\wps_ai_hook.py` | 547 | 26308 | `BB8EF945924B3B80…` |
| `hook\wps_attach_guard.py` | 52 | 1529 | `526E7C00B873F158…` |
| `install.bat` | 21 | 659 | `76A626D842865F86…` |
| `mcp\README.md` | 114 | 8612 | `BEFD5BEBE0EB15A8…` |
| `mcp\stage36_mcp_selftest.mjs` | 414 | 16226 | `A4F067FE96FE7F79…` |
| `mcp\wps-ai-mcp.mjs` | 844 | 39081 | `85132AD15B0D9EB7…` |
| `package.json` | 15 | 2055 | `F10F05EC39A9B93D…` |
| `README.md` | 133 | 27529 | `C86426238034475A…` |
| `scripts\autostart-launcher.ps1` | 132 | 4551 | `F58E768C938658F5…` |
| `scripts\install-wps-addins.ps1` | 56 | 1793 | `BD37EDC4A850EB90…` |
| `scripts\setup-portable.ps1` | 497 | 19968 | `072CBDB902F0C351…` |
| `scripts\stage37_install_selftest.ps1` | 150 | 8309 | `904A0C5FE9D331DC…` |
| `scripts\start-gateway.ps1` | 8 | 344 | `47C69F2D0240D5D4…` |
| `scripts\uninstall-wps-addins.ps1` | 17 | 541 | `F28EFBF1E815EF9A…` |

**合计（不含 MANIFEST）：107 交付文件（上表 107 行）；交付文件总字节 1,908,197；快照总计 108 文件（含本 MANIFEST）。**（stage51 收口：README.md 27155→27529、docs 88546→88684、stage50_acceptance.md 12393→22782，其余 104 文件字节不变）

> 行数口径说明：行数按「`\n` 计数 + 1」（UTF-8 解码，无 BOM/ANSI 区分）；与 PowerShell `Measure-Object -Line` 可能相差 1（空尾行），以本表为准。

## 七、快照校验记录（一次性核对命令输出）

- `SNAPSHOT_NODE_CHECK files=36 failed=0`
- 快照内 8 项自测：stage50_ocr 5/5、stage50_gatewaylog PASS、stage42 5/5、stage43 7/7、stage46_logging 4/4、stage46_pdf_local 2/2、stage47 4/4、stage49 5/5（全部 EXIT=0）
- `package.json version` = **1.2.2**；`gateway\extract-winocr.ps1` 存在（6216 B，nonAscii=0）；`README.md` 首行 `# dsh-wps-local-ai — WPS AI 模型接管（方案 A）v1.2.2…`；docs 含 `### 7.11 Stage 50…`
- 禁止文件扫描：`forbidden count=0`；目录仅 `docs / gateway(+helper,stage42_template) / hook / mcp / scripts`
- 清单与磁盘核对：107/107 文件行数/字节/SHA256 全匹配（0 失配）
- **stage51（42-I）收口重封复验（2026-12-24 11:0x 本地时间，一次性命令输出）**：
  - 快照文件数仍 **108**（107 交付 + MANIFEST；无新增/删除文件，仅 3 个文档就地更新）
  - 禁止文件复扫 `forbidden count=0`（含 `*.bak*`/`*.log`/`*.jsonl`/`*.png`/`config.json`/`selfcheck.json`/`hook.pid`/`hook.stop`/`hook_watchdog.heartbeat`/`*_shots*`/`stage51_fixtures`/`legacy_probes`/`.cache`/`__pycache__`）
  - 快照内 `node --check`：`SNAPSHOT_NODE_CHECK files=36 failed=0`（复跑）
  - `package.json version`=1.2.2；`README.md` 故障排查行已为 stage51 纠偏后表述（含 extract-winocr.ps1 与 pdf_ocr.log 字段）；docs §7.9 ① 含「stage50 §7.11 已支持扫描件 OCR」加注且 §7.11 在位；`hook\stage50_acceptance.md` 含「§九、Stage 51 收口」
  - 清单与磁盘全量核对（107 文件逐一行数/字节/SHA256）：0 失配
