# dsh-wps-local-ai v1.2.5 冻结快照 MANIFEST

- 冻结时间：2026-12-24 13:26（本地时间）；基线：stage54（42-L，v1.2.5）收尾清理——README/docs 版本口径修正 + parts 聚合 upload_id=unknown 已知小项入 README 已知限制；**零行为代码改动**
- 快照文件数：**112**（交付文件 111 + 本 MANIFEST）
- 结构：`docs\` / `gateway\` / `hook\` / `mcp\` / `scripts\` / `install.bat` / `package.json` / `README.md` / `MANIFEST.md`
- 排除（必须不命中，实测 **禁止文件计数=0**）：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook.stop`、`hook\hook_watchdog.heartbeat`、任何 `*_shots*` 目录、`stage51_fixtures` 目录、`hook\archive` 目录、`legacy_probes` 目录、`release\` 自身、`_s4x_*`/`_s5x_*` 临时产物、`runtime\`（便携运行时，安装包另行分发）
- 相对 v1.2.4 新增（0）；修改（4）：`README.md`、`package.json`、`docs\WPS_AI模型接管_方案A_完整文档.md`、`hook\stage53_acceptance.md`（其余 107 个文件与 v1.2.4 快照逐字节一致，SHA256 相同）

## 一、版本内容（v1.2.4 → v1.2.5 变更摘要）

| 文件 | 改动 |
|---|---|
| `README.md` | 标题/首段 v1.2.5（2026-12-24，覆盖 stage42–53）；**§一标题修正为 v1.2.5 现状口径**（原「v1.2.2 四件套…」为陈旧表述，不改任何能力行）；目录树/开关总表版本标签同步；**§六已知限制新增第 10 条：parts 聚合摘要 `upload_id=unknown`（stage53 已知小项，`gateway\server.mjs` 行为不变）**；首段冻结快照引用 `release\v1.2.5-20261224\` + stage54 收尾指引 |
| `package.json` | 1.2.4 → **1.2.5**；`scripts.check` 仍 **38 步**（`node --check` 清单零变化） |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 版本头 v2.6（v1.2.5 同步）；冻结版本行改 `release\v1.2.5-20261224`；§0.2 当前状态标题 v1.2.5；**§6.4 资产索引修正陈旧标注**（`release\v1.2.1-20261223\（当前发布）` → v1.2.5 当前发布 + v1.2.4/v1.2.3 历史行）；§9 目录树同步 v1.2.5；历史阶段小节 §7.9–§7.13 原文未动 |
| `hook\stage53_acceptance.md` | **新增 §九「Stage 54 收尾」**：改动清单/口径 grep 前后对比/回归与 verify/status 原文；v1.2.4 阶段正文 §一–§八未动 |

### 1.1 v1.2.5 定位说明

- 本版本为**收尾清理版（stage54，42-L）**：仅文档口径修正与已知限制补录，无任何行为代码改动；`gateway\`、`hook\`（除 stage53_acceptance.md）、`mcp\`、`scripts\` 全部与 v1.2.4 逐字节一致（SHA256 相同）。
- README §一原「v1.2.2 四件套…」标题为 stage48 时代遗留的陈旧口径（标题行已是 v1.2.4），本版修正为 v1.2.5 现状口径；docs §6.4 中 `release\v1.2.1-20261223\（当前发布）` 同为陈旧标注，一并修正。
- stage53 未决问题 1（parts 聚合摘要 upload_id=unknown）自本版起在 README §六已知限制第 10 条可见（此前仅在 stage53 验收/诊断报告与 v1.2.4 MANIFEST §四）。

## 二、全量验证（2026-12-24 实测）

| 验证 | 结果 |
|---|---|
| `npm run check`（工作区 38 步 node --check，version=1.2.5） | EXIT=0 |
| 工作区自测（14 个，全部 EXIT=0） | stage42 5/5、stage43 7/7、stage46_logging 4/4、stage46_pdf_local 2/2、stage47 4/4、stage49 5/5、stage50_ocr 5/5、stage50_gatewaylog PASS、stage52 4/4、stage53 6/6、stage38 7/7、stage39 8/8、stage40 8/8、stage36_mcp 6/6 |
| `hook\verify-after-upgrade.ps1` | `SUMMARY: OK=32  RETEST=0  FAIL=0` `VERDICT: OK` |
| `hook\status-hook.ps1`（未重启/停止任何服务） | gateway UP（pid 19644）、watchdog mode=active、runner 挂接 1764/2668/3128、selfcheck 5/7 hook points OK 0 not hit、consistency OK、polluted=0 |
| 禁止文件复扫 | `FORBIDDEN_RESCAN files=112 hits=0` |
| 快照内 `node --check`（40 个 .mjs/.js） | `SNAPSHOT_NODE_CHECK files=40 failed=0` |
| 快照交付文件与工作区逐文件 SHA256 | 111/111 一致（0 失配） |
| MANIFEST 行数/字节/SHA256 与磁盘逐文件核对 | 111/111 一致（0 失配） |

## 三、安全审计

- 本版无代码改动，安全面与 v1.2.4 完全一致：ext/file 分片与 OCR 审计只写字段行（`pdf_ocr.log` 不落 OCR 全文/Cookie/token）；`wps_requests.jsonl` 头部 Cookie/token 脱敏、parts 只落聚合摘要；`gateway.log` 镜像脱敏不变。
- 快照内无 `config.json` / 密钥 / 日志 / 截图 / 夹具；自测全程隔离环境变量。

## 四、已知限制（沿用 v1.2.4；第 1 项自本版起同步收录 README §六已知限制 10）

1. parts 聚合摘要的 upload_id 在 AESGCM body 下记为 `unknown`（明文解析收益低未做；`gateway\server.mjs` 行为不变）。
2. ext complete 后客户端仍按官方路径重传一次（PUT /local/pdf-upload，二次 OCR ~1.7s），结果一致（客户端固有双路由，未做短路优化）。
3. 其余沿用 v1.2.4 MANIFEST §四（OCR 误字率、多页边界、宿主限制、whatsnew、RVA 绑定 12.1.0.30323 等）。

## 五、安装 / 升级 / 回退说明

- 安装：`install.bat`（便携一键）；升级：直接覆盖工作区后重跑 `hook\verify-after-upgrade.ps1`；回退：`hook\start-hook.bat stop` 即恢复官方 AI；ENT 改写回退：`DSH_ENT_REWRITE=0`；OCR 回退：`DSH_PDF_LOCAL_OCR=0`；ext 上传协议回退：`DSH_PDF_EXT_UPLOAD=0`。

## 六、文件清单（路径 / 行数 / 字节 / SHA256 前 16 位）

| `docs\WPS_AI模型接管_方案A_完整文档.md` | 730 | 98435 | `06EDE8855C521F4D` |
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
| `hook\stage53_acceptance.md` | 87 | 13186 | `19DAF3A7B743D545` |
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
| `package.json` | 14 | 2177 | `A3B5E8070B279108` |
| `README.md` | 136 | 30985 | `68D739CC188B2710` |
| `scripts\autostart-launcher.ps1` | 131 | 4551 | `F58E768C938658F5` |
| `scripts\install-wps-addins.ps1` | 55 | 1793 | `BD37EDC4A850EB90` |
| `scripts\setup-portable.ps1` | 496 | 19968 | `072CBDB902F0C351` |
| `scripts\stage37_install_selftest.ps1` | 149 | 8309 | `904A0C5FE9D331DC` |
| `scripts\start-gateway.ps1` | 7 | 344 | `47C69F2D0240D5D4` |
| `scripts\uninstall-wps-addins.ps1` | 16 | 541 | `F28EFBF1E815EF9A` |

## 七、快照校验记录（一次性核对命令输出）

- 禁止文件复扫（*.bak*/*.log/*.jsonl/*.png/config.json/selfcheck.json/hook.pid/hook.stop/heartbeat/*_shots*/stage51_fixtures/hook\archive/__pycache__/.cache/legacy_probes/_s4x_/_s5x_）：**0 命中**（`FORBIDDEN_RESCAN files=112 hits=0`）
- 快照内 `node --check`：`SNAPSHOT_NODE_CHECK files=40 failed=0`
- 快照内自测基线：与 v1.2.4 相同的代码基线（SHA256 逐字节一致），v1.2.4 冻结时实测 stage50_ocr 5/5、stage53 6/6、stage50_gatewaylog PASS、快照 node --check 40 文件 0 失败；本版工作区全量 14 自测 EXIT=0（见 §二）
- `package.json` version=**1.2.5**；README 版本头 v1.2.5；README §一为 v1.2.5 现状口径；README 已知限制含第 10 条（upload_id=unknown）；docs §0.2/冻结版本为 v1.2.5；`hook\stage53_acceptance.md` 含 §九 Stage 54 收尾
- MANIFEST 路径为**单反斜杠**（与 v1.2.2 一致）；逐文件行数/字节/SHA256 与磁盘核对 0 失配
- 生成方式：v1.2.4 快照整目录复制（112 文件）→ 覆盖 4 个修改文件（`README.md` / `package.json` / `docs\WPS_AI模型接管_方案A_完整文档.md` / `hook\stage53_acceptance.md`，复制后 SHA256 与工作区逐一核对一致）→ 重写本 MANIFEST；v1.2.4 及更早快照原样未动
