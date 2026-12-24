# dsh-wps-local-ai v1.2.1 冻结快照 MANIFEST

- 冻结时间：2026-12-23（本地时间）
- 基线：stage49（42-G）Excel「AI 条件格式」客户端渲染闭环后修订发布
- 快照文件数：102（交付文件 101 + 本 MANIFEST）
- 结构：docs\ / gateway\ / hook\ / mcp\ / scripts\ / install.bat / package.json / README.md / MANIFEST.md
- 排除：`gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`.cache`、`__pycache__`、截图目录、`release\` 自身、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook_watchdog.heartbeat`、`hook\hook.stop`、`_s49_*` 临时产物
- 相对 v1.2.0 新增：`gateway\stage49_condfmt_selftest.mjs`、`hook\stage49_acceptance.md`、`hook\stage49_diag_report.md`、`hook\stage49_dis.py`、`hook\stage49_ui.py`

## 一、版本内容（stage49 核心改动）

| 文件 | 改动 |
|---|---|
| `gateway\et-bridge.mjs` | 条件格式响应改为纯 JS（`function Macro(){...}`，无 ``` 围栏、无尾部 `Macro();`）；回退脚本颜色修正为 BGR（红底 255 / 白字 16777215） |
| `hook\stage24_rewrite.js` | ENT_DIAG2 扩展：KxLoggerLite writeInfo/Error/Warning + kshell!KxLogger + ketaiconditionalformat.dll 管线 17 点只读探针（含运行时 vcall 解析） |
| `package.json` | 1.2.1；`npm run check` 34 步 |
| `gateway\stage49_condfmt_selftest.mjs` | 新增：条件格式响应契约自测 5/5 |
| `hook\stage49_dis.py` / `stage49_ui.py` | 新增：只读静态分析工具 / 实机验收 Win32 驱动 |
| `README.md` / `docs\WPS_AI模型接管_方案A_完整文档.md` | v1.2.1 文档同步（能力表、已知限制 9、§7.10） |

## 二、全量验证（2026-12-23 实测）

| 验证 | 结果 |
|---|---|
| `npm run check`（工作区 34 步 node --check） | EXIT=0，FAILED=0 |
| `python -m py_compile hook\wps_ai_hook.py` | EXIT=0 |
| 快照内 `node --check`（36 个 .mjs/.js） | `SNAPSHOT_NODE_CHECK files=36 failed=0` |
| 快照内 stage42 / stage43 / stage46_logging / stage46_pdf_local / stage47_v2_crypto / stage49_condfmt | 5/5、7/7、4/4、2/2、4/4、5/5 全 PASS（EXIT=0） |
| 快照内 stage38 / stage39 / stage40 | 7/7、8/8、8/8 全 PASS（EXIT=0） |
| 工作区 stage36 mcp / stage29 history / stage35 config / stage32 stream / stage26 docx+tool / cowork_ws | 28/28、26/26、9/9、equalsReference:true、textLen=38、EXIT=0 |
| `scripts\stage37_install_selftest.ps1` | `ALL 3 SCENARIOS PASSED!`（EXIT=0） |
| `hook\verify-after-upgrade.ps1` | `SUMMARY: OK=30 RETEST=0 FAIL=0` `VERDICT: OK` |
| 实机 4 入口 | Excel 条件格式 ✅（COM `FormatConditions.Count=1`、`Interior.Color=255`、`AppliesTo=$A$1:$A$10`，A6:A10 标红）；Excel 写公式 ✅（B1=`=SUM(A1:A10)` 求值 550）；PDF 全文总结 ✅；PDF 划选解释 ✅（截图 `hook\stage49_shots\01..04`，快照按规则不含截图目录） |
| 回退开关 | `DSH_ENT_REWRITE=0` 官方权益弹窗复现（`hook\stage49_shots\05_rollback_ent_off.png`）；`DSH_V2_CRYPTO=0` 网关 `/api/health` 200 |
| 脱敏审计 | `wps_requests.jsonl` 756 行 `BAD=0`；`gateway_model_calls.jsonl` 61 行 `BAD=0`；docs 无 `sk-` 命中 |
| ASCII/CRLF | `install.bat`（CRLF 20/20）、`hook\start-hook.bat`（CRLF 89/89）ASCII-only；核心 ps1 ASCII-only |

## 三、升级 / 回退说明

1. 升级：`install.bat`（或 `hook\start-hook.bat start`）→ 默认模式；`hook\start-hook.bat status` 应全绿（gateway UP、selfcheck 7 hook points OK、consistency OK、polluted=0）。
2. 验证条件格式闭环：WPS 表格 → WPS AI →「AI 条件格式」→ 输入「大于50标红」提交 → 预览面板出现（区域/规则/格式）→ COM 或肉眼确认 A6:A10 标红；诊断复验可设 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 后看 `hook\stage24_rewrite_<et_pid>.log` 中 `ketaicf!vcall_execjs leave ret=1`。
3. 回退：`install.bat uninstall` 或 `hook\start-hook.bat stop` → 官方云 AI 恢复；`DSH_ENT_REWRITE=0` 仅回退权益改写；`DSH_V2_CRYPTO=0` 仅回退 /api/v2/* 加解密。
4. WPS 升级后：跑 `hook\verify-after-upgrade.ps1`；若条件格式回归失败，用 `hook\stage49_dis.py` 重新定位 `ketaiconditionalformat.dll` 的 `0x84290/0x84c60/0x2da00/0x2e530/0x2d190` RVA 并以 `DSH_ENT_DIAG2=1` 复验（探针含运行时虚表解析，可打印 `fn=模块+RVA`）。

## 四、文件清单（路径 / 行数 / 字节 / SHA256 前 16 位）

| 文件 | 行数 | 字节 | SHA256 |
|---|---|---|---|
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 703 | 85202 | `68F40E6FD23991D0…` |
| `gateway\ai-encryption.mjs` | 221 | 10499 | `F0712515BDF31325…` |
| `gateway\config.example.json` | 23 | 488 | `3F8EB585E6AD59C9…` |
| `gateway\conversation-store.mjs` | 42 | 1360 | `F9C87A9381C396BF…` |
| `gateway\cowork_ws_selftest.mjs` | 65 | 2833 | `47A8B3E3D3BB9ECC…` |
| `gateway\cowork-bridge.mjs` | 2111 | 114708 | `4E27694E6BA69A05…` |
| `gateway\cowork-passthrough.mjs` | 316 | 11574 | `E341DB9D06E224BD…` |
| `gateway\docx-writer.mjs` | 181 | 7048 | `9EDFA69A4E25DDAF…` |
| `gateway\entitlement-stub.mjs` | 243 | 11183 | `8B3682DEB80331CE…` |
| `gateway\et-bridge.mjs` | 904 | 37660 | `56B0CF9F50D0E16E…` |
| `gateway\helper\LICENSE.dsh-office` | 21 | 1061 | `7182031F322CD4DC…` |
| `gateway\helper\OfficeHelper.cs` | 10017 | 571156 | `1933C1024383C5DF…` |
| `gateway\helper-client.mjs` | 167 | 5227 | `30B118494BE25306…` |
| `gateway\history-store.mjs` | 421 | 16673 | `FD1E68714C392B86…` |
| `gateway\model-client.mjs` | 135 | 5138 | `E109ACA2B60637B0…` |
| `gateway\pdf-bridge.mjs` | 713 | 30279 | `9A6BF622D9B0B3F8…` |
| `gateway\server.mjs` | 1882 | 81449 | `B10ABDAE86F5E308…` |
| `gateway\settings-overlay.js` | 525 | 26950 | `E1C9C8F000C1D9CC…` |
| `gateway\stage26_docx_selftest.mjs` | 8 | 444 | `C62B37A1922DBD3F…` |
| `gateway\stage26_tool_selftest.mjs` | 166 | 6568 | `E7216A99E187FD5D…` |
| `gateway\stage29_history_selftest.mjs` | 270 | 16015 | `055FAF1F5211BE08…` |
| `gateway\stage32_stream_selftest.mjs` | 124 | 5827 | `D276F0B789851105…` |
| `gateway\stage35_config_selftest.mjs` | 333 | 13939 | `D20E530B81D81053…` |
| `gateway\stage38_excel_selftest.mjs` | 268 | 11968 | `4A0FF1C49FAAC519…` |
| `gateway\stage39_ppt_selftest.mjs` | 375 | 17235 | `61DF0E44C364B9A5…` |
| `gateway\stage40_pdf_selftest.mjs` | 375 | 16814 | `0B4FEDC6D2388C49…` |
| `gateway\stage42_entitlement_selftest.mjs` | 304 | 15719 | `7A93E20CE723599E…` |
| `gateway\stage42_template\entry_cfg_687822.json` | 673 | 30472 | `3D509D55AF40613A…` |
| `gateway\stage43_shim_selftest.mjs` | 204 | 11990 | `65E297E52EF72024…` |
| `gateway\stage46_logging_selftest.mjs` | 205 | 8511 | `8D941447ABD33190…` |
| `gateway\stage46_pdf_local_selftest.mjs` | 206 | 8603 | `FF5AF418AEA20B05…` |
| `gateway\stage47_v2_crypto_selftest.mjs` | 42 | 2254 | `4CDC51DB5EA79FBC…` |
| `gateway\stage49_condfmt_selftest.mjs` | 227 | 11113 | `D22124B278138CC2…` |
| `gateway\summarize_ws_log.mjs` | 27 | 1173 | `CF311F1513122D39…` |
| `gateway\v2-crypto.mjs` | 57 | 2486 | `7D8B0A7D2463283F…` |
| `gateway\wpp-bridge.mjs` | 575 | 23007 | `F6C27D36A061541F…` |
| `hook\abort-persist-watcher.ps1` | 142 | 5910 | `37CB9AE0FDA8CEF5…` |
| `hook\hook_watchdog.ps1` | 195 | 9637 | `F07C7BC99CE74182…` |
| `hook\stage24_rewrite.js` | 1060 | 61457 | `D99D896327D4E604…` |
| `hook\stage28_ui.ps1` | 190 | 7618 | `A0B47A79461798E2…` |
| `hook\stage30_cleanup.ps1` | 81 | 5564 | `1DEF6A25B6FD1EEB…` |
| `hook\stage31_network.js` | 777 | 64541 | `A90AF07380F711DC…` |
| `hook\stage32_cold.ps1` | 93 | 4775 | `2FA70968C61EF82B…` |
| `hook\stage32_stopconfirm.ps1` | 53 | 2982 | `DE9DBECA7D84DD6E…` |
| `hook\stage33_diag13_flow.ps1` | 136 | 9427 | `1E1E175363526A6B…` |
| `hook\stage34_acceptance.md` | 117 | 7632 | `7B5493DEB288E4E6…` |
| `hook\stage35_acceptance.md` | 100 | 7491 | `3DE40467998AB75C…` |
| `hook\stage36_acceptance.md` | 72 | 5538 | `814ED54E3DCCAC3D…` |
| `hook\stage37_acceptance.md` | 75 | 5255 | `7C089BCAD08CBDE1…` |
| `hook\stage38_acceptance.md` | 67 | 5457 | `25C70DA46236D347…` |
| `hook\stage39_acceptance.md` | 128 | 14772 | `018B75D3EFF73D3B…` |
| `hook\stage40_acceptance.md` | 112 | 9582 | `66DF1488F402DB3D…` |
| `hook\stage41_release_v1.1.0_acceptance.md` | 108 | 11300 | `58EDB205A3F44565…` |
| `hook\stage42_acceptance.md` | 147 | 12533 | `FF5A6F4F4F6FA937…` |
| `hook\stage42_diag_report.md` | 111 | 7310 | `C48D89B1523F3CE9…` |
| `hook\stage42_find_symbol_dlls.py` | 43 | 1534 | `97B196028D81CB8A…` |
| `hook\stage42_probe_extract.py` | 100 | 4037 | `56BDF9106A88222A…` |
| `hook\stage42_scan_exports.py` | 93 | 3547 | `04C30304CBBB7D24…` |
| `hook\stage42_scan_exports2.py` | 105 | 3845 | `19534BF8C7711103…` |
| `hook\stage42_scan_exports3.py` | 108 | 4191 | `2300D385291A34A7…` |
| `hook\stage42_scan_root_and_imports.py` | 162 | 7383 | `16BC5FD22CB126D7…` |
| `hook\stage43_acceptance.md` | 100 | 9253 | `195BA17BFE28967E…` |
| `hook\stage43_diag_report.md` | 58 | 8276 | `C7107B17D16E80B3…` |
| `hook\stage44_acceptance.md` | 139 | 11299 | `6F060E8EED793D1B…` |
| `hook\stage44_diag_report.md` | 69 | 6694 | `7BBFE9D73B155163…` |
| `hook\stage45_acceptance.md` | 39 | 3747 | `8AF111BA5D95D5F1…` |
| `hook\stage45_diag_report.md` | 29 | 2150 | `B21DC777838DDACA…` |
| `hook\stage46_acceptance.md` | 79 | 9446 | `2E323EE5E9E3E086…` |
| `hook\stage46_diag_report.md` | 58 | 4889 | `0D6AD968147E506A…` |
| `hook\stage47_acceptance.md` | 75 | 7022 | `30F75EC480179F5D…` |
| `hook\stage47_diag_report.md` | 89 | 8119 | `6CAC6AE61DC4FD01…` |
| `hook\stage47_dis.py` | 78 | 2802 | `D737E2B191F218C8…` |
| `hook\stage47_live_click.py` | 44 | 1460 | `80183AFE5AA1AC04…` |
| `hook\stage47_test.pdf` | 41 | 1008 | `AE0A9CA74D33FA75…` |
| `hook\stage47_test.xlsx` | 15 | 1637 | `139DA489C8858611…` |
| `hook\stage48_acceptance.md` | 213 | 23555 | `B2AC9646C749960C…` |
| `hook\stage49_acceptance.md` | 125 | 11655 | `4154C89DE2B50FA5…` |
| `hook\stage49_diag_report.md` | 90 | 7846 | `827EBC32504DED01…` |
| `hook\stage49_dis.py` | 100 | 3894 | `921AFDB77ED31259…` |
| `hook\stage49_ui.py` | 133 | 4258 | `45381BB36221AE3D…` |
| `hook\start-hook.bat` | 89 | 4912 | `3F48CDEC44226F6A…` |
| `hook\status_tool_result.py` | 69 | 2230 | `C4D1A42AE5C8255C…` |
| `hook\status-hook.ps1` | 217 | 11493 | `6BDDF657E93C0BF4…` |
| `hook\stop-hook.ps1` | 51 | 2019 | `9558B9F9B077082E…` |
| `hook\verify_after_upgrade_pe.py` | 174 | 8527 | `714B138DC324A9FC…` |
| `hook\verify-after-upgrade.ps1` | 134 | 10186 | `CC4A43ED3C215063…` |
| `hook\wps_ai_hook.js` | 121 | 5167 | `1EE08E4E87A24D77…` |
| `hook\wps_ai_hook.py` | 546 | 26308 | `BB8EF945924B3B80…` |
| `hook\wps_attach_guard.py` | 51 | 1529 | `526E7C00B873F158…` |
| `install.bat` | 20 | 659 | `76A626D842865F86…` |
| `mcp\README.md` | 113 | 8612 | `BEFD5BEBE0EB15A8…` |
| `mcp\stage36_mcp_selftest.mjs` | 413 | 16226 | `A4F067FE96FE7F79…` |
| `mcp\wps-ai-mcp.mjs` | 843 | 39081 | `85132AD15B0D9EB7…` |
| `package.json` | 14 | 1950 | `D2F0CCB831388E80…` |
| `README.md` | 128 | 24762 | `C2A2E19756518088…` |
| `scripts\autostart-launcher.ps1` | 131 | 4551 | `F58E768C938658F5…` |
| `scripts\install-wps-addins.ps1` | 55 | 1793 | `BD37EDC4A850EB90…` |
| `scripts\setup-portable.ps1` | 496 | 19968 | `072CBDB902F0C351…` |
| `scripts\stage37_install_selftest.ps1` | 149 | 8309 | `904A0C5FE9D331DC…` |
| `scripts\start-gateway.ps1` | 7 | 344 | `47C69F2D0240D5D4…` |
| `scripts\uninstall-wps-addins.ps1` | 16 | 541 | `F28EFBF1E815EF9A…` |
