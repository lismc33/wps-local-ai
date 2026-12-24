# dsh-wps-local-ai v1.2.4 冻结快照 MANIFEST

- 冻结时间：2026-12-24 13:05（本地时间）；基线：stage53（42-K）ext/file 本地上传协议 + 扫描件原生 UI 实机闭环 + parts 日志聚合降噪
- 快照文件数：**112**（交付文件 111 + 本 MANIFEST）
- 结构：`docs\` / `gateway\` / `hook\` / `mcp\` / `scripts\` / `install.bat` / `package.json` / `README.md` / `MANIFEST.md`
- 排除（必须不命中，实测 **禁止文件计数=0**）：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook.stop`、`hook\hook_watchdog.heartbeat`、任何 `*_shots*` 目录、`stage51_fixtures` 目录、`hook\archive` 目录、`legacy_probes` 目录、`release\` 自身、`_s4x_*`/`_s5x_*` 临时产物、`runtime\`（便携运行时，安装包另行分发）
- 相对 v1.2.3 新增（2）：`gateway\stage53_extfile_upload_selftest.mjs`、`hook\stage53_acceptance.md`、`hook\stage53_diag_report.md`（交付文件数 108→111）
- 相对 v1.2.3 修改（6）：`gateway\pdf-bridge.mjs`、`gateway\server.mjs`、`gateway\stage40_pdf_selftest.mjs`、`package.json`、`README.md`、`docs\WPS_AI模型接管_方案A_完整文档.md`（其余 102 个文件与 v1.2.3 快照逐字节一致，SHA256 相同）

## 一、版本内容（v1.2.3 → v1.2.4 变更摘要）

| 文件 | 改动 |
|---|---|
| `gateway\pdf-bridge.mjs` | `/office/v5/ai/ext/file/*` 由 degraded 兜底升级为**真实本地上传协议**（uploads 登记+`chunk_size=4194304` / parts base64 分片落盘 / complete 拼接→本地 OCR 或 JS 提取→`upload_file_id` / info / cancel；`DSH_PDF_EXT_UPLOAD=0` 回退旧兜底）；`extractPdfContext` 支持按 `upload_file_id/file_id` 取本地 OCR 正文（`findPdfTextById`，30min TTL） |
| `gateway\server.mjs` | `shouldLog` 对 `ext/file/uploads/parts` 按 upload_id+60s 窗口**聚合为 1 条摘要**（`DSH_PARTS_AGG_WINDOW_MS` 可调，退出冲刷）；其它路径日志不变 |
| `gateway\stage53_extfile_upload_selftest.mjs` | **新增**：ext/file 协议自测 6/6（uploads 契约 / parts+complete+`pdf_ocr.log` byOcr:true / file_id 进 docsummerize prompt / 100 次 parts→≤2 条日志 / `DSH_PDF_LOCAL_OCR=0` 对照 / `DSH_PDF_EXT_UPLOAD=0` 对照） |
| `gateway\stage40_pdf_selftest.mjs` | [5/8] 断言随 stage53 行为变更同步（uploads 返回 upload_id/chunk_size；旧 degraded 断言移至 stage53 自测 [6/6]） |
| `package.json` | 1.2.3 → **1.2.4**；`npm run check` 37 → **38 步**（+stage53 自测 node --check） |
| `README.md` | 版本头 v1.2.4；PDF AI 行、故障排查（ext/uploaded 序列、归档）、开关总表 +`DSH_PDF_EXT_UPLOAD`/`DSH_PARTS_AGG_WINDOW_MS`、已知限制 8 改真实状态、快照引用 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 版本头 v2.6；§0.2 stage53 行；新增 **§7.13 Stage 53**；§9 资产索引 v1.2.4 |
| `hook\stage53_acceptance.md` / `hook\stage53_diag_report.md` | **新增**：验收报告（改动/协议实测/实机截图与序列/回退对照/自测与回归原文/快照）与诊断报告（shape 原文/分片行为/降噪对比/边界与未决） |

### 1.1 stage53 关键实测结论（详见 hook\stage53_acceptance.md / stage53_diag_report.md）

- `kaichatclient.DLL` 认 uploads 响应的 `chunk_size=4194304`：扫描件 1p **2 片**、2p **3 片**（对照 stage52 的 2528/1378 片循环）；`complete` 后走 `sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize`，**无新端点**。
- 实机 1p/2p 面板摘要命中夹具正文关键词；`pdf_ocr.log` 新增 `kind:"ext-upload"` 行（1p textLen=248 byOcr=true chunks=2；2p textLen=489 chunks=3）；`gateway_model_calls.jsonl` `kdocs_pdf_docsummerize` ok=true（replyLen 654/1297）。
- 回退对照 `DSH_PDF_EXT_UPLOAD=0`：`can_use×1 → uploads×1(degraded) → 无后续请求`，面板「服务器异常，请稍后重试」（`hook\stage53_shots\03_rollback_upload_off.png`，截图不入快照）。
- parts 日志聚合：stage52 遗留 56.36MB/45,634 行归档 `hook\archive\wps_requests.oversize-20261224.log`；stage53 实机一轮 1p 点击 jsonl 仅 14 行。

## 二、全量验证（2026-12-24 实测）

| 验证 | 结果 |
|---|---|
| `npm run check`（工作区 38 步 node --check） | EXIT=0（version=1.2.4） |
| 快照内 `node --check`（40 个 .mjs/.js） | `SNAPSHOT_NODE_CHECK files=40 failed=0` |
| 快照内 stage50_ocr_selftest | `ALL 5/5 STAGE50 OCR SELFTESTS PASSED`（EXIT=0；`DSH_PDF_OCR_PYTHON`→工作区 static-python） |
| 快照内 stage53_extfile_upload_selftest | `ALL 6/6 STAGE53 EXT-FILE UPLOAD SELFTESTS PASSED`（EXIT=0） |
| 快照内 stage50_gatewaylog_selftest | `STAGE50 GATEWAY-LOG MIRROR TEST PASSED`（EXIT=0） |
| 工作区 stage42 / 43 / 46_logging / 46_pdf_local / 47 / 49 / 52 | 5/5、7/7、4/4、2/2、4/4、5/5、4/4 全 PASS（EXIT=0） |
| 工作区 stage38 / 39 / 40 / 36_mcp | 7/7、8/8、8/8、6/6 全 PASS（EXIT=0） |
| `hook\verify-after-upgrade.ps1` | `SUMMARY: OK=32 RETEST=0 FAIL=0` `VERDICT: OK` |
| `status-hook`（默认模式恢复后） | gateway UP、hook/watchdog 正常、selfcheck hook points OK、consistency OK、polluted=0 |
| `python -m py_compile hook\wps_ai_hook.py hook\stage50_ui.py` | EXIT=0 |
| 核心 ps1/bat ASCII+CRLF | nonAscii=0、crlfOk=True（start-hook.bat/status-hook.ps1/stop-hook.ps1/hook_watchdog.ps1/verify-after-upgrade.ps1/extract-winocr.ps1/install.bat） |
| 实机证据 | `hook\stage53_shots\01/02/03/04_*.png` 与 `_probe_*.png`（不入快照） |

## 三、安全审计

- ext/file 分片与 OCR 审计只写字段行（`pdf_ocr.log` 不落 OCR 全文/Cookie/token）；`wps_requests.jsonl` 头部 Cookie/token 脱敏、parts 只落聚合摘要；`gateway.log` 镜像脱敏不变。
- 快照内无 `config.json` / 密钥 / 日志 / 截图 / 夹具；自测全程隔离环境变量。

## 四、已知限制（沿用 v1.2.3 + stage53 更新）

1. parts 聚合摘要的 upload_id 在 AESGCM body 下记为 `unknown`（明文解析收益低未做）。
2. ext complete 后客户端仍按官方路径重传一次（PUT /local/pdf-upload，二次 OCR ~1.7s），结果一致（客户端固有双路由，未做短路优化）。
3. 其余沿用 v1.2.3 MANIFEST §四（OCR 误字率、多页边界、宿主限制、whatsnew、RVA 绑定 12.1.0.30323 等）。

## 五、安装 / 升级 / 回退说明

- 安装：`install.bat`（便携一键）；升级：直接覆盖工作区后重跑 `hook\verify-after-upgrade.ps1`；回退：`hook\start-hook.bat stop` 即恢复官方 AI；ENT 改写回退：`DSH_ENT_REWRITE=0`；OCR 回退：`DSH_PDF_LOCAL_OCR=0`；**ext 上传协议回退：`DSH_PDF_EXT_UPLOAD=0`（v1.2.3 及更旧行为对照）**。

## 六、文件清单（路径 / 行数 / 字节 / SHA256 前 16 位）

| `docs\WPS_AI模型接管_方案A_完整文档.md` | 729 | 98339 | `C5DDA80F0FF38036` |
| `gateway\ai-encryption.mjs` | 221 | 10499 | `F0712515BDF31325` |
| `gateway\config.example.json` | 23 | 488 | `3F8EB585E6AD59C9` |
| `gateway\conversation-store.mjs` | 42 | 1360 | `F9C87A9381C396BF` |
| `gateway\cowork_ws_selftest.mjs` | 65 | 2833 | `47A8B3E3D3BB9ECC` |
| `gateway\cowork-bridge.mjs` | 2111 | 114708 | `4E27694E6BA69A05` |
| `gateway\cowork-passthrough.mjs` | 316 | 11574 | `E341DB9D06E224BD` |
| `gateway\docx-writer.mjs` | 181 | 7048 | `9EDFA69A4E25DDAF` |
| `gateway\entitlement-stub.mjs` | 243 | 11183 | `8B3682DEB80331CE` |
| `gateway\et-bridge.mjs` | 904 | 37660 | `56B0CF9F50D0E16E` |
| `gateway\extract-winocr.ps1` | 129 | 6216 | `E1140D2DD50C1CCA` |
| `gateway\helper\LICENSE.dsh-office` | 21 | 1061 | `7182031F322CD4DC` |
| `gateway\helper\OfficeHelper.cs` | 10017 | 571156 | `1933C1024383C5DF` |
| `gateway\helper-client.mjs` | 167 | 5227 | `30B118494BE25306` |
| `gateway\history-store.mjs` | 421 | 16673 | `FD1E68714C392B86` |
| `gateway\model-client.mjs` | 135 | 5138 | `E109ACA2B60637B0` |
| `gateway\pdf-bridge.mjs` | 1150 | 50156 | `10CF60CF96B44864` |
| `gateway\server.mjs` | 1987 | 85873 | `3370555866D17A62` |
| `gateway\settings-overlay.js` | 525 | 26950 | `E1C9C8F000C1D9CC` |
| `gateway\stage26_docx_selftest.mjs` | 8 | 444 | `C62B37A1922DBD3F` |
| `gateway\stage26_tool_selftest.mjs` | 166 | 6568 | `E7216A99E187FD5D` |
| `gateway\stage29_history_selftest.mjs` | 270 | 16015 | `055FAF1F5211BE08` |
| `gateway\stage32_stream_selftest.mjs` | 124 | 5827 | `D276F0B789851105` |
| `gateway\stage35_config_selftest.mjs` | 333 | 13939 | `D20E530B81D81053` |
| `gateway\stage38_excel_selftest.mjs` | 268 | 11968 | `4A0FF1C49FAAC519` |
| `gateway\stage39_ppt_selftest.mjs` | 375 | 17235 | `61DF0E44C364B9A5` |
| `gateway\stage40_pdf_selftest.mjs` | 379 | 17340 | `465AB518B3C5F826` |
| `gateway\stage42_entitlement_selftest.mjs` | 304 | 15719 | `7A93E20CE723599E` |
| `gateway\stage42_template\entry_cfg_687822.json` | 673 | 30472 | `3D509D55AF40613A` |
| `gateway\stage43_shim_selftest.mjs` | 204 | 11990 | `65E297E52EF72024` |
| `gateway\stage46_logging_selftest.mjs` | 205 | 8511 | `8D941447ABD33190` |
| `gateway\stage46_pdf_local_selftest.mjs` | 206 | 8603 | `FF5AF418AEA20B05` |
| `gateway\stage47_v2_crypto_selftest.mjs` | 42 | 2254 | `4CDC51DB5EA79FBC` |
| `gateway\stage49_condfmt_selftest.mjs` | 227 | 11113 | `D22124B278138CC2` |
| `gateway\stage50_gatewaylog_selftest.mjs` | 68 | 3500 | `E15DDDAED26B6218` |
| `gateway\stage50_ocr_selftest.mjs` | 261 | 12462 | `714B0AC567085104` |
| `gateway\stage52_docsummerize_ocr_selftest.mjs` | 278 | 13362 | `F5F70074210FB5B4` |
| `gateway\stage53_extfile_upload_selftest.mjs` | 363 | 17414 | `1DA6D845069FBC91` |
| `gateway\summarize_ws_log.mjs` | 27 | 1173 | `CF311F1513122D39` |
| `gateway\v2-crypto.mjs` | 57 | 2486 | `7D8B0A7D2463283F` |
| `gateway\wpp-bridge.mjs` | 575 | 23007 | `F6C27D36A061541F` |
| `hook\abort-persist-watcher.ps1` | 142 | 5910 | `37CB9AE0FDA8CEF5` |
| `hook\hook_watchdog.ps1` | 195 | 9637 | `F07C7BC99CE74182` |
| `hook\stage24_rewrite.js` | 1181 | 68859 | `C0AAD86DADE4D98E` |
| `hook\stage28_ui.ps1` | 190 | 7618 | `A0B47A79461798E2` |
| `hook\stage30_cleanup.ps1` | 81 | 5564 | `1DEF6A25B6FD1EEB` |
| `hook\stage31_network.js` | 777 | 64541 | `A90AF07380F711DC` |
| `hook\stage32_cold.ps1` | 93 | 4775 | `2FA70968C61EF82B` |
| `hook\stage32_stopconfirm.ps1` | 53 | 2982 | `DE9DBECA7D84DD6E` |
| `hook\stage33_diag13_flow.ps1` | 136 | 9427 | `1E1E175363526A6B` |
| `hook\stage34_acceptance.md` | 117 | 7632 | `7B5493DEB288E4E6` |
| `hook\stage35_acceptance.md` | 100 | 7491 | `3DE40467998AB75C` |
| `hook\stage36_acceptance.md` | 72 | 5538 | `814ED54E3DCCAC3D` |
| `hook\stage37_acceptance.md` | 75 | 5255 | `7C089BCAD08CBDE1` |
| `hook\stage38_acceptance.md` | 67 | 5457 | `25C70DA46236D347` |
| `hook\stage39_acceptance.md` | 128 | 14772 | `018B75D3EFF73D3B` |
| `hook\stage40_acceptance.md` | 112 | 9582 | `66DF1488F402DB3D` |
| `hook\stage41_release_v1.1.0_acceptance.md` | 108 | 11300 | `58EDB205A3F44565` |
| `hook\stage42_acceptance.md` | 147 | 12533 | `FF5A6F4F4F6FA937` |
| `hook\stage42_diag_report.md` | 111 | 7310 | `C48D89B1523F3CE9` |
| `hook\stage42_find_symbol_dlls.py` | 43 | 1534 | `97B196028D81CB8A` |
| `hook\stage42_probe_extract.py` | 100 | 4037 | `56BDF9106A88222A` |
| `hook\stage42_scan_exports.py` | 93 | 3547 | `04C30304CBBB7D24` |
| `hook\stage42_scan_exports2.py` | 105 | 3845 | `19534BF8C7711103` |
| `hook\stage42_scan_exports3.py` | 108 | 4191 | `2300D385291A34A7` |
| `hook\stage42_scan_root_and_imports.py` | 162 | 7383 | `16BC5FD22CB126D7` |
| `hook\stage43_acceptance.md` | 100 | 9253 | `195BA17BFE28967E` |
| `hook\stage43_diag_report.md` | 58 | 8276 | `C7107B17D16E80B3` |
| `hook\stage44_acceptance.md` | 139 | 11299 | `6F060E8EED793D1B` |
| `hook\stage44_diag_report.md` | 69 | 6694 | `7BBFE9D73B155163` |
| `hook\stage45_acceptance.md` | 39 | 3747 | `8AF111BA5D95D5F1` |
| `hook\stage45_diag_report.md` | 29 | 2150 | `B21DC777838DDACA` |
| `hook\stage46_acceptance.md` | 79 | 9446 | `2E323EE5E9E3E086` |
| `hook\stage46_diag_report.md` | 58 | 4889 | `0D6AD968147E506A` |
| `hook\stage47_acceptance.md` | 75 | 7022 | `30F75EC480179F5D` |
| `hook\stage47_diag_report.md` | 89 | 8119 | `6CAC6AE61DC4FD01` |
| `hook\stage47_dis.py` | 78 | 2802 | `D737E2B191F218C8` |
| `hook\stage47_live_click.py` | 44 | 1460 | `80183AFE5AA1AC04` |
| `hook\stage47_test.pdf` | 41 | 1008 | `AE0A9CA74D33FA75` |
| `hook\stage47_test.xlsx` | 9 | 1637 | `139DA489C8858611` |
| `hook\stage48_acceptance.md` | 213 | 23555 | `B2AC9646C749960C` |
| `hook\stage49_acceptance.md` | 125 | 11655 | `4154C89DE2B50FA5` |
| `hook\stage49_diag_report.md` | 90 | 7846 | `827EBC32504DED01` |
| `hook\stage49_dis.py` | 100 | 3894 | `921AFDB77ED31259` |
| `hook\stage49_ui.py` | 133 | 4258 | `45381BB36221AE3D` |
| `hook\stage50_acceptance.md` | 233 | 33432 | `B8E914F4B1A7203F` |
| `hook\stage50_diag_report.md` | 66 | 6525 | `322FF502668DDA2A` |
| `hook\stage50_ui.py` | 219 | 7893 | `7036C7AC33AF23DA` |
| `hook\stage53_acceptance.md` | 78 | 9981 | `4A8B6050B393C1E5` |
| `hook\stage53_diag_report.md` | 85 | 8043 | `FC6EB69D4E1122DE` |
| `hook\start-hook.bat` | 89 | 4912 | `3F48CDEC44226F6A` |
| `hook\status_tool_result.py` | 69 | 2230 | `C4D1A42AE5C8255C` |
| `hook\status-hook.ps1` | 217 | 11493 | `6BDDF657E93C0BF4` |
| `hook\stop-hook.ps1` | 51 | 2019 | `9558B9F9B077082E` |
| `hook\verify_after_upgrade_pe.py` | 174 | 8527 | `714B138DC324A9FC` |
| `hook\verify-after-upgrade.ps1` | 145 | 10965 | `E5606BEEC3978E79` |
| `hook\wps_ai_hook.js` | 121 | 5167 | `1EE08E4E87A24D77` |
| `hook\wps_ai_hook.py` | 546 | 26308 | `BB8EF945924B3B80` |
| `hook\wps_attach_guard.py` | 51 | 1529 | `526E7C00B873F158` |
| `install.bat` | 20 | 659 | `76A626D842865F86` |
| `mcp\README.md` | 113 | 8612 | `BEFD5BEBE0EB15A8` |
| `mcp\stage36_mcp_selftest.mjs` | 413 | 16226 | `A4F067FE96FE7F79` |
| `mcp\wps-ai-mcp.mjs` | 843 | 39081 | `85132AD15B0D9EB7` |
| `package.json` | 14 | 2177 | `3B35EE44F10A566C` |
| `README.md` | 135 | 30137 | `DA66BC22F8294875` |
| `scripts\autostart-launcher.ps1` | 131 | 4551 | `F58E768C938658F5` |
| `scripts\install-wps-addins.ps1` | 55 | 1793 | `BD37EDC4A850EB90` |
| `scripts\setup-portable.ps1` | 496 | 19968 | `072CBDB902F0C351` |
| `scripts\stage37_install_selftest.ps1` | 149 | 8309 | `904A0C5FE9D331DC` |
| `scripts\start-gateway.ps1` | 7 | 344 | `47C69F2D0240D5D4` |
| `scripts\uninstall-wps-addins.ps1` | 16 | 541 | `F28EFBF1E815EF9A` |


## 七、快照校验记录（一次性核对命令输出）

- 禁止文件复扫（*.bak*/*.log/*.jsonl/*.png/config.json/selfcheck.json/hook.pid/hook.stop/heartbeat/*_shots*/stage51_fixtures/hook\archive/__pycache__/.cache/legacy_probes）：**0 命中**
- 快照内 `node --check`：`SNAPSHOT_NODE_CHECK files=40 failed=0`
- 快照内自测：stage50_ocr 5/5、stage53 6/6、stage50_gatewaylog PASS（`DSH_PDF_OCR_PYTHON` 指向工作区 static-python）
- `package.json` version=1.2.4；README 版本头 v1.2.4；docs 含 §7.13
- MANIFEST 路径为**单反斜杠**（与 v1.2.2 一致）；逐文件 SHA256/字节/行数与磁盘核对 0 失配
- 生成方式：v1.2.3 快照整目录复制 → 覆盖 6 个修改文件 + 新增 3 个交付文件（复制后 SHA256 与工作区逐一核对一致）→ 重写本 MANIFEST；v1.2.3 及更早快照原样未动
