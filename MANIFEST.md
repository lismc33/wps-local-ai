# dsh-wps-local-ai v1.2.3 冻结快照 MANIFEST

- 冻结时间：2026-12-24 12:05（本地时间）；基线：stage52（42-J）kpdfaisearch can_use 定论 + 扫描件原生 UI 实机复测（新卡点 ext/file/uploads 定位）+ kdocs_pdf_docsummerize 真实路径脚本级断言
- 快照文件数：**109**（交付文件 108 + 本 MANIFEST）
- 结构：`docs\` / `gateway\` / `hook\` / `mcp\` / `scripts\` / `install.bat` / `package.json` / `README.md` / `MANIFEST.md`
- 排除（必须不命中，实测 **禁止文件计数=0**）：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook.stop`、`hook\hook_watchdog.heartbeat`、任何 `*_shots*` 目录、`stage51_fixtures` 目录、`legacy_probes` 目录、`release\` 自身、`_s49_*`/`_s50_*`/`_s52_*` 临时产物、`runtime\`（便携运行时，安装包另行分发）
- 相对 v1.2.2 新增（1）：`gateway\stage52_docsummerize_ocr_selftest.mjs`
- 相对 v1.2.2 修改（5）：`hook\stage24_rewrite.js`、`package.json`、`README.md`、`docs\WPS_AI模型接管_方案A_完整文档.md`、`hook\stage50_acceptance.md`（其余 102 个文件与 v1.2.2 快照逐字节一致，SHA256 相同）

## 一、版本内容（v1.2.2 → v1.2.3 变更摘要）

| 文件 | 改动 |
|---|---|
| `hook\stage24_rewrite.js` | ENT DIAG2 QtPost 探针新增 `/privilege_auth/v2/can_use` body **只读字段解析**（`QtCanUse`：`readQByteArrayUtf8` 前 600 字节 → 白名单字段 `intention_code/csource/ai_theme/ai_type/comp/entryId/position/product_name/privilegeId/mode/is_post_auth_client`（截断 120 字符）→ 600 字节截断 JSON 未闭合时括号修复重试 → `redactEntBody` 脱敏 cookie/token/device_id/hdid/request-id 等；最多记 12 次）；并入既有 `ent-diag2 probes` selfcheck 条目；仅 `DSH_ENT_DIAG2=1` 生效，零行为变更 |
| `gateway\stage52_docsummerize_ocr_selftest.mjs` | **新增**：`kdocs_pdf_docsummerize` 真实路径断言 4/4（扫描 PDF 上传 OCR / compose 路径响应含本地模型摘要且 OCR 正文进 prompt / model_calls 证据行 / `DSH_PDF_LOCAL_OCR=0` 降级对照）；自建无文字层夹具，不依赖 stage51_fixtures |
| `package.json` | 1.2.2 → **1.2.3**；`npm run check` 36 → **37 步**（+stage52 自测 node --check） |
| `README.md` | 标题/快照引用 v1.2.3；gateway 自测清单 +stage52；开关总表 ENT_DIAG2 行补 QtCanUse 只读 body 探针；故障排查「PDF 全文总结」行补 stage52 双路径结论（文本 PDF 本地路径 / 扫描件 ext/file 分片循环卡点） |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 版本头 v2.5；§0.2 +stage52 行；新增 **§7.12 Stage 52**；§9 资产索引补 v1.2.3 快照 |
| `hook\stage50_acceptance.md` | 新增「§十 Stage 52 收口」：任务 A QtCanUse 字段原文与 kpdfaisearch=wps_pdf_smartsearch 定论（B4 不适用）、任务 B 1p/2p 实机序列与 ext/file 新卡点定位（非 stage51 三分类）、任务 C 4/4 原文、任务 D 回归/快照、未决问题 |

### 1.1 stage52 关键实测结论（详见 hook\stage50_acceptance.md §十）

- `kpdfaisearch.dll` 的 personalaibus can_use（bodyLen=600）实测为 `intention_code=wps_pdf_smartsearch / csource=pc_pdf_aipublic` 背景 calls，**非 docsummerize**；`wps_pdf_docsummerize` can_use（bodyLen=737）由 `kcopilotentrylite.dll` 发起、P0 改写进网关放行——B4 白名单扩展**不需要**。
- 扫描件原生 UI「全文总结」实机（1p/2p）卡点改判：`kaichatclient.DLL` 经 QtPost 走 `/office/v5/ai/ext/file/uploads*` 云端解析分片上传（每片 bodyLen=484），网关降级响应不被接受 → 分片循环（1p 2528 片 / 2p 1378 片）且无 `uploads/complete`，流程未达本地 `upload_url_batch → PUT → docsummerize`；stage52 未改此行为，留待操作者决策。
- 扫描夹具 `scan_zh_en_1p.pdf` 缺失已由 `scan_p1.png` 重建（5,503,771 B、FIXTURE_OK；夹具不入快照）。

## 二、全量验证（2026-12-24 实测）

| 验证 | 结果 |
|---|---|
| `npm run check`（工作区 37 步 node --check） | EXIT=0（version=1.2.3） |
| 快照内 `node --check`（39 个 .mjs/.js） | `SNAPSHOT_NODE_CHECK files=39 failed=0` |
| 快照内 stage50_ocr_selftest | `ALL 5/5 STAGE50 OCR SELFTESTS PASSED`（EXIT=0；`DSH_PDF_OCR_PYTHON`→工作区 static-python） |
| 快照内 stage52_docsummerize_ocr_selftest | `ALL 4/4 STAGE52 DOC-SUMMERIZE OCR SELFTESTS PASSED`（EXIT=0） |
| 快照内 stage50_gatewaylog_selftest | `STAGE50 GATEWAY-LOG MIRROR TEST PASSED`（EXIT=0） |
| 工作区 stage42 / 43 / 46_logging / 46_pdf_local / 47 / 49 | 5/5、7/7、4/4、2/2、4/4、5/5 全 PASS（EXIT=0） |
| 工作区 stage38 / 39 / 40 / 36_mcp | 7/7、8/8、8/8、6/6 全 PASS（EXIT=0） |
| `hook\verify-after-upgrade.ps1` | `SUMMARY: OK=32 RETEST=0 FAIL=0` `VERDICT: OK` |
| `status-hook`（默认模式重启后） | gateway UP、hook/watchdog 正常、selfcheck 7 hook points OK、consistency OK、polluted=0 |
| `python -m py_compile hook\wps_ai_hook.py hook\stage50_ui.py` | EXIT=0 |
| 核心 ps1/bat ASCII-only | nonAscii=0（start-hook.bat/status-hook.ps1/stop-hook.ps1/hook_watchdog.ps1/verify-after-upgrade.ps1/extract-winocr.ps1） |
| 实机证据 | `hook\stage52_shots\01_scan_1p_summary.png / 02_scan_2p_summary.png / 03_scan_ocr_off.png` 及 `_probe_*.png`（不入快照） |

## 三、安全审计

- QtCanUse 探针仅输出白名单字段与脱敏预览；`redactEntBody` 命中 cookie/token/device_id/hdid/request-id/wps_sid/authorization/secret/api_key/password 值替换为 `***`（4088 日志实测 `device_id`/`hdid` 均为 `***`）。
- 快照内无 `config.json` / 密钥 / 日志 / 截图 / 夹具；自测全程隔离环境变量。

## 四、已知限制（沿用 v1.2.2 + stage52 新增）

1. 扫描件原生 UI「全文总结」受 `ext/file/uploads` 云端解析上传模拟缺失限制（分片循环），扫描件摘要目前仅脚本级路径闭环（stage52 自测）与 stage51 真实网关补证；修复属行为变更待决策。
2. ext/file 分片循环单次点击 ~2500+ 对请求 / ~45MB 请求日志（测试按轮 Esc 止血）；`wps_requests.jsonl` 建议定期归档。
3. 其余沿用 v1.2.2 MANIFEST §四（OCR 误字率、多页边界、宿主限制、whatsnew、RVA 绑定 12.1.0.30323 等）。

## 五、安装 / 升级 / 回退说明

- 安装：`install.bat`（便携一键）；升级：直接覆盖工作区后重跑 `hook\verify-after-upgrade.ps1`；回退：`hook\start-hook.bat stop` 即恢复官方 AI；ENT 改写回退：`DSH_ENT_REWRITE=0` 或 `--no-ent-rewrite`；OCR 回退：`DSH_PDF_LOCAL_OCR=0`。

## 六、文件清单（路径 / 行数 / 字节 / SHA256 前 16 位）

| 文件 | 行数 | 字节 | SHA256 |
|---|---|---|---|
| `docs\\WPS_AI模型接管_方案A_完整文档.md` | 720 | 93958 | `00FFC5DCB8DADC33` |
| `gateway\\ai-encryption.mjs` | 221 | 10499 | `F0712515BDF31325` |
| `gateway\\config.example.json` | 23 | 488 | `3F8EB585E6AD59C9` |
| `gateway\\conversation-store.mjs` | 42 | 1360 | `F9C87A9381C396BF` |
| `gateway\\cowork-bridge.mjs` | 2111 | 114708 | `4E27694E6BA69A05` |
| `gateway\\cowork-passthrough.mjs` | 316 | 11574 | `E341DB9D06E224BD` |
| `gateway\\cowork_ws_selftest.mjs` | 65 | 2833 | `47A8B3E3D3BB9ECC` |
| `gateway\\docx-writer.mjs` | 181 | 7048 | `9EDFA69A4E25DDAF` |
| `gateway\\entitlement-stub.mjs` | 243 | 11183 | `8B3682DEB80331CE` |
| `gateway\\et-bridge.mjs` | 904 | 37660 | `56B0CF9F50D0E16E` |
| `gateway\\extract-winocr.ps1` | 129 | 6216 | `E1140D2DD50C1CCA` |
| `gateway\\helper-client.mjs` | 167 | 5227 | `30B118494BE25306` |
| `gateway\\helper\\LICENSE.dsh-office` | 21 | 1061 | `7182031F322CD4DC` |
| `gateway\\helper\\OfficeHelper.cs` | 10017 | 571156 | `1933C1024383C5DF` |
| `gateway\\history-store.mjs` | 421 | 16673 | `FD1E68714C392B86` |
| `gateway\\model-client.mjs` | 135 | 5138 | `E109ACA2B60637B0` |
| `gateway\\pdf-bridge.mjs` | 822 | 34315 | `E00725BBCE7D6200` |
| `gateway\\server.mjs` | 1912 | 82978 | `F7AB8157E2B60F80` |
| `gateway\\settings-overlay.js` | 525 | 26950 | `E1C9C8F000C1D9CC` |
| `gateway\\stage26_docx_selftest.mjs` | 8 | 444 | `C62B37A1922DBD3F` |
| `gateway\\stage26_tool_selftest.mjs` | 166 | 6568 | `E7216A99E187FD5D` |
| `gateway\\stage29_history_selftest.mjs` | 270 | 16015 | `055FAF1F5211BE08` |
| `gateway\\stage32_stream_selftest.mjs` | 124 | 5827 | `D276F0B789851105` |
| `gateway\\stage35_config_selftest.mjs` | 333 | 13939 | `D20E530B81D81053` |
| `gateway\\stage38_excel_selftest.mjs` | 268 | 11968 | `4A0FF1C49FAAC519` |
| `gateway\\stage39_ppt_selftest.mjs` | 375 | 17235 | `61DF0E44C364B9A5` |
| `gateway\\stage40_pdf_selftest.mjs` | 375 | 16814 | `0B4FEDC6D2388C49` |
| `gateway\\stage42_entitlement_selftest.mjs` | 304 | 15719 | `7A93E20CE723599E` |
| `gateway\\stage42_template\\entry_cfg_687822.json` | 673 | 30472 | `3D509D55AF40613A` |
| `gateway\\stage43_shim_selftest.mjs` | 204 | 11990 | `65E297E52EF72024` |
| `gateway\\stage46_logging_selftest.mjs` | 205 | 8511 | `8D941447ABD33190` |
| `gateway\\stage46_pdf_local_selftest.mjs` | 206 | 8603 | `FF5AF418AEA20B05` |
| `gateway\\stage47_v2_crypto_selftest.mjs` | 42 | 2254 | `4CDC51DB5EA79FBC` |
| `gateway\\stage49_condfmt_selftest.mjs` | 227 | 11113 | `D22124B278138CC2` |
| `gateway\\stage50_gatewaylog_selftest.mjs` | 68 | 3500 | `E15DDDAED26B6218` |
| `gateway\\stage50_ocr_selftest.mjs` | 261 | 12462 | `714B0AC567085104` |
| `gateway\\stage52_docsummerize_ocr_selftest.mjs` | 278 | 13362 | `F5F70074210FB5B4` |
| `gateway\\summarize_ws_log.mjs` | 27 | 1173 | `CF311F1513122D39` |
| `gateway\\v2-crypto.mjs` | 57 | 2486 | `7D8B0A7D2463283F` |
| `gateway\\wpp-bridge.mjs` | 575 | 23007 | `F6C27D36A061541F` |
| `hook\\abort-persist-watcher.ps1` | 142 | 5910 | `37CB9AE0FDA8CEF5` |
| `hook\\hook_watchdog.ps1` | 195 | 9637 | `F07C7BC99CE74182` |
| `hook\\stage24_rewrite.js` | 1181 | 68859 | `C0AAD86DADE4D98E` |
| `hook\\stage28_ui.ps1` | 190 | 7618 | `A0B47A79461798E2` |
| `hook\\stage30_cleanup.ps1` | 81 | 5564 | `1DEF6A25B6FD1EEB` |
| `hook\\stage31_network.js` | 777 | 64541 | `A90AF07380F711DC` |
| `hook\\stage32_cold.ps1` | 93 | 4775 | `2FA70968C61EF82B` |
| `hook\\stage32_stopconfirm.ps1` | 53 | 2982 | `DE9DBECA7D84DD6E` |
| `hook\\stage33_diag13_flow.ps1` | 136 | 9427 | `1E1E175363526A6B` |
| `hook\\stage34_acceptance.md` | 117 | 7632 | `7B5493DEB288E4E6` |
| `hook\\stage35_acceptance.md` | 100 | 7491 | `3DE40467998AB75C` |
| `hook\\stage36_acceptance.md` | 72 | 5538 | `814ED54E3DCCAC3D` |
| `hook\\stage37_acceptance.md` | 75 | 5255 | `7C089BCAD08CBDE1` |
| `hook\\stage38_acceptance.md` | 67 | 5457 | `25C70DA46236D347` |
| `hook\\stage39_acceptance.md` | 128 | 14772 | `018B75D3EFF73D3B` |
| `hook\\stage40_acceptance.md` | 112 | 9582 | `66DF1488F402DB3D` |
| `hook\\stage41_release_v1.1.0_acceptance.md` | 108 | 11300 | `58EDB205A3F44565` |
| `hook\\stage42_acceptance.md` | 147 | 12533 | `FF5A6F4F4F6FA937` |
| `hook\\stage42_diag_report.md` | 111 | 7310 | `C48D89B1523F3CE9` |
| `hook\\stage42_find_symbol_dlls.py` | 43 | 1534 | `97B196028D81CB8A` |
| `hook\\stage42_probe_extract.py` | 100 | 4037 | `56BDF9106A88222A` |
| `hook\\stage42_scan_exports.py` | 93 | 3547 | `04C30304CBBB7D24` |
| `hook\\stage42_scan_exports2.py` | 105 | 3845 | `19534BF8C7711103` |
| `hook\\stage42_scan_exports3.py` | 108 | 4191 | `2300D385291A34A7` |
| `hook\\stage42_scan_root_and_imports.py` | 162 | 7383 | `16BC5FD22CB126D7` |
| `hook\\stage43_acceptance.md` | 100 | 9253 | `195BA17BFE28967E` |
| `hook\\stage43_diag_report.md` | 58 | 8276 | `C7107B17D16E80B3` |
| `hook\\stage44_acceptance.md` | 139 | 11299 | `6F060E8EED793D1B` |
| `hook\\stage44_diag_report.md` | 69 | 6694 | `7BBFE9D73B155163` |
| `hook\\stage45_acceptance.md` | 39 | 3747 | `8AF111BA5D95D5F1` |
| `hook\\stage45_diag_report.md` | 29 | 2150 | `B21DC777838DDACA` |
| `hook\\stage46_acceptance.md` | 79 | 9446 | `2E323EE5E9E3E086` |
| `hook\\stage46_diag_report.md` | 58 | 4889 | `0D6AD968147E506A` |
| `hook\\stage47_acceptance.md` | 75 | 7022 | `30F75EC480179F5D` |
| `hook\\stage47_diag_report.md` | 89 | 8119 | `6CAC6AE61DC4FD01` |
| `hook\\stage47_dis.py` | 78 | 2802 | `D737E2B191F218C8` |
| `hook\\stage47_live_click.py` | 44 | 1460 | `80183AFE5AA1AC04` |
| `hook\\stage47_test.pdf` | 41 | 1008 | `AE0A9CA74D33FA75` |
| `hook\\stage47_test.xlsx` | 9 | 1637 | `139DA489C8858611` |
| `hook\\stage48_acceptance.md` | 213 | 23555 | `B2AC9646C749960C` |
| `hook\\stage49_acceptance.md` | 125 | 11655 | `4154C89DE2B50FA5` |
| `hook\\stage49_diag_report.md` | 90 | 7846 | `827EBC32504DED01` |
| `hook\\stage49_dis.py` | 100 | 3894 | `921AFDB77ED31259` |
| `hook\\stage49_ui.py` | 133 | 4258 | `45381BB36221AE3D` |
| `hook\\stage50_acceptance.md` | 233 | 33432 | `B8E914F4B1A7203F` |
| `hook\\stage50_diag_report.md` | 66 | 6525 | `322FF502668DDA2A` |
| `hook\\stage50_ui.py` | 219 | 7893 | `7036C7AC33AF23DA` |
| `hook\\start-hook.bat` | 89 | 4912 | `3F48CDEC44226F6A` |
| `hook\\status-hook.ps1` | 217 | 11493 | `6BDDF657E93C0BF4` |
| `hook\\status_tool_result.py` | 69 | 2230 | `C4D1A42AE5C8255C` |
| `hook\\stop-hook.ps1` | 51 | 2019 | `9558B9F9B077082E` |
| `hook\\verify-after-upgrade.ps1` | 145 | 10965 | `E5606BEEC3978E79` |
| `hook\\verify_after_upgrade_pe.py` | 174 | 8527 | `714B138DC324A9FC` |
| `hook\\wps_ai_hook.js` | 121 | 5167 | `1EE08E4E87A24D77` |
| `hook\\wps_ai_hook.py` | 546 | 26308 | `BB8EF945924B3B80` |
| `hook\\wps_attach_guard.py` | 51 | 1529 | `526E7C00B873F158` |
| `install.bat` | 20 | 659 | `76A626D842865F86` |
| `mcp\\README.md` | 113 | 8612 | `BEFD5BEBE0EB15A8` |
| `mcp\\stage36_mcp_selftest.mjs` | 413 | 16226 | `A4F067FE96FE7F79` |
| `mcp\\wps-ai-mcp.mjs` | 843 | 39081 | `85132AD15B0D9EB7` |
| `package.json` | 14 | 2117 | `FB1FE53CA8A7CD57` |
| `README.md` | 132 | 28432 | `128FBF8C0B56723C` |
| `scripts\\autostart-launcher.ps1` | 131 | 4551 | `F58E768C938658F5` |
| `scripts\\install-wps-addins.ps1` | 55 | 1793 | `BD37EDC4A850EB90` |
| `scripts\\setup-portable.ps1` | 496 | 19968 | `072CBDB902F0C351` |
| `scripts\\stage37_install_selftest.ps1` | 149 | 8309 | `904A0C5FE9D331DC` |
| `scripts\\start-gateway.ps1` | 7 | 344 | `47C69F2D0240D5D4` |
| `scripts\\uninstall-wps-addins.ps1` | 16 | 541 | `F28EFBF1E815EF9A` |

## 七、快照校验记录（一次性核对命令输出）

- 禁止文件复扫（`*.bak*`/`*.log`/`*.jsonl`/`*.png`/`config.json`/`selfcheck.json`/`hook.pid`/`hook.stop`/`heartbeat`/`*_shots*`/`stage51_fixtures`/`__pycache__`/`.cache`/`legacy_probes`）：**0 命中**
- 快照内 `node --check`：`SNAPSHOT_NODE_CHECK files=39 failed=0`
- 快照内自测：stage50_ocr 5/5、stage52 4/4、stage50_gatewaylog PASS（`DSH_PDF_OCR_PYTHON` 指向工作区 static-python）
- `package.json` version=1.2.3；README 版本头 v1.2.3；docs 含 §7.12
- 生成方式：v1.2.2 快照整目录复制（108 文件）→ 覆盖 5 个变更文件 + 新增 1 个自测（复制后 SHA256 与工作区逐一核对一致）→ 重写本 MANIFEST；v1.2.2 及更早快照原样未动
