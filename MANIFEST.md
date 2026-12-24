# MANIFEST — dsh-wps-local-ai release/v1.2.0-20261222

> 冻结时间：2026-12-23 08:48 (Asia/Hong_Kong)（发布版本 v1.2.0-20261222；默认模式实机复验 2026-12-23 07:50–08:39）
> 目标宿主：WPS Office **12.1.0.30323**（安装目录 `D:\Users\WPS Office\12.1.0.30323`，本项目不改该目录任何文件）
> 运行时：Node v24.22.1（便携 `runtime\node.exe`）、Python 3.12.14 + Frida 17.32.1（便携 `runtime\python` + `runtime\python312`）
> 全量验证：`verify-after-upgrade.ps1` **OK=30 / RETEST=0 / FAIL=0 (`VERDICT=OK`)**；静态检查 33 步 `node --check` + `py_compile` 通过；14 项隔离自测 + 实机 `cowork_ws_selftest` EXIT=0；`stage37_install_selftest.ps1` 3/3；快照内 `node --check` 35 文件 0 失败 + stage42/43/46/47/38/39/40 自测 PASS；安全审计 **0 泄漏 / 0 禁止文件**

## 一、v1.1.0 → v1.2.0 升级摘要（stage42–48）

| 阶段 | 里程碑 | 核心交付 |
|---|---|---|
| stage42（2026-12-21） | 统一权益桩 + 只读权益诊断 | `gateway\entitlement-stub.mjs` 放行 `/privilege_auth/v2/can_use`、`/vas_user_credit/*`、`ingress/privilege/*`、`function_list`（`DSH_ENTITLEMENT_STUB=0` 可关）；`--ent-diag` / `DSH_ENT_DIAG=1` 只读探针；`stage42_entitlement_selftest.mjs` 5/5 |
| stage43（2026-12-22） | 权益桩修补 + Webview shim 扩展 | `reason_code=1001`、整包加密响应、CORS 预检头补齐；`pdfMainShim` 放行 `/privilege_auth/` 并剥离登录态头、`etEntShim` 覆盖 `ketaitoolbox`/`ketaidataanalysis`/`ketaiconditionalformat`；`stage43_shim_selftest.mjs` 7/7 |
| stage44（2026-12-22） | 多进程挂接扩展 + B 类白名单修复 + 只读诊断 | 挂接目标扩展至 `wps.exe`/`et.exe`/`wpspdf.exe`/`wpp.exe`；`et.local.wps.cn`、`kpubaigcbox` 白名单；`DSH_ENT_DIAG2=1` 只读探针（`getDomainFromUrl`、`QNetworkAccessManager::post`、`kcopilotentrylite.dll` 导出）；4 入口原生链路定论 |
| stage45（2026-12-22） | P0 `personalaibus` 调用方限定改写 | `hook\stage24_rewrite.js` 仅对 `kcopilotentrylite.dll` 调用方将 `personalaibus` 改写为 `http://127.0.0.1:8788`（`[P0 ENT REWRITE]`），其余模块 `[P0 ent-passthru]`；`DSH_ENT_REWRITE=0` / `--no-ent-rewrite` 回退 |
| stage46（2026-12-22） | 证据闭环 + PDF 本地文本直通 | `hook\gateway_model_calls.jsonl` 脱敏模型调用日志 + `shouldLog` 精细白名单（记录 `/api/v2/*` 与 404 `/office/v5/ai/*`）；`pdf-bridge.mjs` 将 `context_info`/`quote`/划选文本纳入正文；`stage46_logging_selftest.mjs` 4/4、`stage46_pdf_local_selftest.mjs` 2/2 |
| stage47（2026-12-22） | Excel `/api/v2/*` + V5 AESGCM 闭环；PDF 本地全文总结 | 新增 `gateway\v2-crypto.mjs`（AES-256-CBC 透明加解密，`DSH_V2_CRYPTO=0` 可关）；`ai-encryption.mjs` SPKI RSA 公钥 + 24B UTF-8 nonce AESGCM IV；V5 响应单行紧凑 JSON（消除 60003）；`pdf-bridge.mjs` + `server.mjs` 实现 `upload_url_batch` + `PUT /local/pdf-upload/:id` + 纯 JS PDF 文本提取 + `kdocs_pdf_docsummerize`；`stage47_v2_crypto_selftest.mjs` 4/4 |
| stage48（2026-12-22/23） | v1.2.0 发布冻结 | `package.json` 1.2.0 + 33 步 `scripts.check`；`README.md` v1.2.0；主文档 v2.2 + §7.9；`hook\stage48_acceptance.md`；`et-bridge.mjs` 条件格式 JS 合法性校验 + `Macro();` 附加；`entitlement-stub.mjs` 模板兜底（新增 `gateway\stage42_template\entry_cfg_687822.json`）；`install.bat` 转 CRLF；`release\v1.2.0-20261222\` |

## 二、文件清单（96 个交付文件，不含本 MANIFEST）

| 文件 | 行数 | 字节 | SHA256 |
|---|---:|---:|---|
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 687 | 80820 | `E89C4FE497A263F8B967EA33539D9E8638B98D71961E565F422FA45B84D5F43C` |
| `gateway\ai-encryption.mjs` | 221 | 10499 | `F0712515BDF3132595A63945A115426C09DE2AC36590F9E9DA51811A48D5424E` |
| `gateway\config.example.json` | 23 | 488 | `3F8EB585E6AD59C9442989F4188BF307921E3AFCC2931B160473410ED838ED3E` |
| `gateway\conversation-store.mjs` | 42 | 1360 | `F9C87A9381C396BF75FE2DD0640A22D7101DDE23C6CAC2F5C491E12223F137A7` |
| `gateway\cowork_ws_selftest.mjs` | 65 | 2833 | `47A8B3E3D3BB9ECC643467C979510F3F563D40AD6C89F61BEE1B231A59B5D902` |
| `gateway\cowork-bridge.mjs` | 2111 | 114708 | `4E27694E6BA69A05341817EC0BAF4CBBC7E8DFB941732B142922B154949A4083` |
| `gateway\cowork-passthrough.mjs` | 316 | 11574 | `E341DB9D06E224BD6FF073CC6AF2A86E5646D62B520EED615C67C2199B183199` |
| `gateway\docx-writer.mjs` | 181 | 7048 | `9EDFA69A4E25DDAFA6C911A4E43B77339BEE8C45D9588506C6814C0ABE1A1B69` |
| `gateway\entitlement-stub.mjs` | 243 | 11183 | `8B3682DEB80331CE39FC715E6D571AC48B210BF36BB1C251D3253BE4B27AAC76` |
| `gateway\et-bridge.mjs` | 899 | 37314 | `F0878A82DB48AC8E762F0F1FE29486B8F937532C4BCAA4253C5592AE3578127E` |
| `gateway\helper\LICENSE.dsh-office` | 21 | 1061 | `7182031F322CD4DC213024189EEE6D5606B8A01EE59112F32A455DFABD0A1E46` |
| `gateway\helper\OfficeHelper.cs` | 10017 | 571156 | `1933C1024383C5DF6A3B1D37CD2D68B67D986F3CE2020F7F327A349BFB0B2A78` |
| `gateway\helper-client.mjs` | 167 | 5227 | `30B118494BE253064CA055D9AE00EF0D55B734F3A3D7A759C9326989A2D2961A` |
| `gateway\history-store.mjs` | 421 | 16673 | `FD1E68714C392B868130FC75AF2456480D09112092C2CA747CED7B3DC39F665B` |
| `gateway\model-client.mjs` | 135 | 5138 | `E109ACA2B60637B009DAF7D6C1ED997AB554FC475DD3E4FC4863EA8EF93E2B62` |
| `gateway\pdf-bridge.mjs` | 713 | 30279 | `9A6BF622D9B0B3F8C99442FB45175EFEA5CC31709377D39D3F52C357F4125253` |
| `gateway\server.mjs` | 1882 | 81449 | `B10ABDAE86F5E30880F455F63BEC62F7A26E17CBC43DB25E759DCADB19763318` |
| `gateway\settings-overlay.js` | 525 | 26950 | `E1C9C8F000C1D9CC82F1F8BF3411FB66C67956D62E50D53E551581733FE72870` |
| `gateway\stage26_docx_selftest.mjs` | 8 | 444 | `C62B37A1922DBD3FF8C92844AB6AAA8A26716BBF349B0284EEA62F8151F55A3D` |
| `gateway\stage26_tool_selftest.mjs` | 166 | 6568 | `E7216A99E187FD5D112536CF4002E304948B680B2FDCA90B41845B841B6DA05E` |
| `gateway\stage29_history_selftest.mjs` | 270 | 16015 | `055FAF1F5211BE082B672546B0C49E5B86488AD51B79780D9072DCAC7593E504` |
| `gateway\stage32_stream_selftest.mjs` | 124 | 5827 | `D276F0B789851105AC23805CC6E817DD8CFD75EDEA77C7E6382C610F5F26748A` |
| `gateway\stage35_config_selftest.mjs` | 333 | 13939 | `D20E530B81D810538B1CB10361BB48FF97E4721419DAAF7A65FBE03F67146361` |
| `gateway\stage38_excel_selftest.mjs` | 268 | 11968 | `4A0FF1C49FAAC519C663BA3431D1AE2C1EAAE7CA08F485F523D86618F5C36438` |
| `gateway\stage39_ppt_selftest.mjs` | 375 | 17235 | `61DF0E44C364B9A5422F7AAFE512E4BC8B91F38250A96B9F191F33B8602F110B` |
| `gateway\stage40_pdf_selftest.mjs` | 375 | 16814 | `0B4FEDC6D2388C498431D7FDBEAA18733C9FB8BFCC4A6BB88B95DA87C348F1AB` |
| `gateway\stage42_entitlement_selftest.mjs` | 304 | 15719 | `7A93E20CE723599E575662ADC68EB05521483D6717AFB64216B3B812680B5E83` |
| `gateway\stage42_template\entry_cfg_687822.json` | 673 | 30472 | `3D509D55AF40613A35F9306D01FB249F709C9BF1A4E0DFA2ABE6FD63D5F0E56B` |
| `gateway\stage43_shim_selftest.mjs` | 204 | 11990 | `65E297E52EF720240BFC1876F9B271F591A8A702D1BD3E2735A630321C2B0415` |
| `gateway\stage46_logging_selftest.mjs` | 205 | 8511 | `8D941447ABD331901BD764AC08A0B6CB7A75A0CB5D9F2F3F0F94FB36D3F06CC0` |
| `gateway\stage46_pdf_local_selftest.mjs` | 206 | 8603 | `FF5AF418AEA20B0588D1A65BEFFEED1B94B725145A1C6B6A263382D0B7513F92` |
| `gateway\stage47_v2_crypto_selftest.mjs` | 42 | 2254 | `4CDC51DB5EA79FBC259176B2CF08E24E845E884A9227EF3C96CAE667FE0FA919` |
| `gateway\summarize_ws_log.mjs` | 27 | 1173 | `CF311F1513122D393B3E5A262A469ABB0DBD36C8E82F3069375E3E036D1C6866` |
| `gateway\v2-crypto.mjs` | 57 | 2486 | `7D8B0A7D2463283F49C4150EBE94AE7E8D2C6A1D65841C314CFADC2FF3A0BEEA` |
| `gateway\wpp-bridge.mjs` | 575 | 23007 | `F6C27D36A061541F43543AA2787FF9E59AAC23523B1C22040BF1C5611DCC0848` |
| `hook\abort-persist-watcher.ps1` | 142 | 5910 | `37CB9AE0FDA8CEF50573A9B276F7CB994EAF2C1B61093E2549F13487EAD71B2C` |
| `hook\hook_watchdog.ps1` | 195 | 9637 | `F07C7BC99CE741821FFD4841DD3CD438FB6536A7ECD45212010ACEDE0169E7E6` |
| `hook\stage24_rewrite.js` | 908 | 49219 | `3399F7D4F9B6A98D6E9D5EB84791A00A10898A42A12CA45CF880CDD5412D33FE` |
| `hook\stage28_ui.ps1` | 190 | 7618 | `A0B47A79461798E2FDD5BCB5DE54A6E943D2743EC9B321866E9DAB0B37C4E645` |
| `hook\stage30_cleanup.ps1` | 81 | 5564 | `1DEF6A25B6FD1EEB7405294020B8F805320B6967E1CB337EB2CCCA341136835D` |
| `hook\stage31_network.js` | 777 | 64541 | `A90AF07380F711DCC55E50C7ADB9C0EFDF9ECF31EC1A801B5E0C054C472735AC` |
| `hook\stage32_cold.ps1` | 93 | 4775 | `2FA70968C61EF82B91F6208FB22897A42E6198CD7C8EE24BC1C03B98073C14AC` |
| `hook\stage32_stopconfirm.ps1` | 53 | 2982 | `DE9DBECA7D84DD6E7098AC2353CAA1E750FABB7D03E2CD33EDB93333AD217BE8` |
| `hook\stage33_diag13_flow.ps1` | 136 | 9427 | `1E1E175363526A6B071746DA93D55A8D82DA2427DA533B46F25EB6F023286EBC` |
| `hook\stage34_acceptance.md` | 117 | 7632 | `7B5493DEB288E4E6D7A5CBA47E64982D3D081E6587F4F2E82EDB4D63B3CDCA87` |
| `hook\stage35_acceptance.md` | 100 | 7491 | `3DE40467998AB75CC0D8E64CEF4BC39696D802AB44C78B775EFEC604C37AB8CB` |
| `hook\stage36_acceptance.md` | 72 | 5538 | `814ED54E3DCCAC3D8EC7AFC54D97FE3D0F3ADB14493E9DCBE0ED856B51DB4DDF` |
| `hook\stage37_acceptance.md` | 75 | 5255 | `7C089BCAD08CBDE1DAB79887676B0613662A1D0FCDBE0C08A1B7CF9BD18D5C8B` |
| `hook\stage38_acceptance.md` | 67 | 5457 | `25C70DA46236D3472DBCE5C95AA75BAD828F1B12C795FE5401EB5A33868D971D` |
| `hook\stage39_acceptance.md` | 128 | 14772 | `018B75D3EFF73D3B5CB615A5A449E00CA40F2285F4989B89CD442004B71B9F82` |
| `hook\stage40_acceptance.md` | 112 | 9582 | `66DF1488F402DB3D72F813B64D808B36D15199E23AD8FED1A5C55BA509B236E3` |
| `hook\stage41_release_v1.1.0_acceptance.md` | 108 | 11300 | `58EDB205A3F44565D4480E9411EB5D2C3B9382569836E93AEDAE8908243EFCA9` |
| `hook\stage42_acceptance.md` | 147 | 12533 | `FF5A6F4F4F6FA9379BDB352A1DCAB58F038EE57A20FE8B421895A9B7B90C8DA9` |
| `hook\stage42_diag_report.md` | 111 | 7310 | `C48D89B1523F3CE9491036C79E6888787FE36839E3C630841284AD50D6BE0045` |
| `hook\stage42_find_symbol_dlls.py` | 43 | 1534 | `97B196028D81CB8AAA9FB4213680DD34B53B523EE446C039A763880A6E7A549B` |
| `hook\stage42_probe_extract.py` | 100 | 4037 | `56BDF9106A88222A1BF51BC1D21F59AF83BF894E8F2F202EC0CA9BD4089E23DB` |
| `hook\stage42_scan_exports.py` | 93 | 3547 | `04C30304CBBB7D2454F37CB47D0C74E08D5B1D40E6DABB688B9D6DEBC38E9B94` |
| `hook\stage42_scan_exports2.py` | 105 | 3845 | `19534BF8C771110349D95CB1B5CAB8D06141ED4ECA42A570A78C5F1243D3E834` |
| `hook\stage42_scan_exports3.py` | 108 | 4191 | `2300D385291A34A76312CABA2BCBBA9842031DFCDD5FF56566284A86897E4A58` |
| `hook\stage42_scan_root_and_imports.py` | 162 | 7383 | `16BC5FD22CB126D75F33D6B0D3B77CCBBE7BD8106641FD4870947E9717AF530B` |
| `hook\stage43_acceptance.md` | 100 | 9253 | `195BA17BFE28967E4AE72E45D1EE8AD5DDC2760E16D06E2F736E7958B170A78D` |
| `hook\stage43_diag_report.md` | 58 | 8276 | `C7107B17D16E80B3EF0B49739A7ADBBEBD3BE05D58D3BAC386A1DF34BB35F045` |
| `hook\stage44_acceptance.md` | 139 | 11299 | `6F060E8EED793D1BE7CD28B53BEBEF6C2E034BCB98892941189902CBE526D966` |
| `hook\stage44_diag_report.md` | 69 | 6694 | `7BBFE9D73B155163EEA43C18C727EEFA5EB21837534C7BAB520AC6D792C01877` |
| `hook\stage45_acceptance.md` | 39 | 3747 | `8AF111BA5D95D5F1F95B30A2F2B4B69530DB6C1074C4EE3465355D2447A75CE9` |
| `hook\stage45_diag_report.md` | 29 | 2150 | `B21DC777838DDACAC8A6272C402160B00E9A4597DF7710CD8A5A116260F3C55A` |
| `hook\stage46_acceptance.md` | 79 | 9446 | `2E323EE5E9E3E08604B5CAB7513E7FB2BE0046AC2B93DF1BF575C796C1F981FE` |
| `hook\stage46_diag_report.md` | 58 | 4889 | `0D6AD968147E506AF08E91693504DA5519967EB56539612C7E140B6FF26B4A0B` |
| `hook\stage47_acceptance.md` | 75 | 7022 | `30F75EC480179F5D6D4E6DCC82A2DD6E7CAC089AC9CEFBE2F6B65EEA4218E642` |
| `hook\stage47_diag_report.md` | 89 | 8119 | `6CAC6AE61DC4FD01E282F3F77C1E51C7027F4B4DEC05A43C22C8834DDAC02B0B` |
| `hook\stage47_dis.py` | 78 | 2802 | `D737E2B191F218C81993DA9443736AFA49613379F8CFF70E795EF81DB27F0119` |
| `hook\stage47_live_click.py` | 44 | 1460 | `80183AFE5AA1AC04E936D9AAEDB81FE48716F527EF377EC8F7E2889D1A3268FB` |
| `hook\stage47_test.pdf` | - | 1008 | `AE0A9CA74D33FA752950324A3BB341871E5AB36655A06D00B7EA15E4DA42CB4F` |
| `hook\stage47_test.xlsx` | - | 1637 | `139DA489C8858611ED047C38ED793C28688E657AD2E0549C234A880DE88894A1` |
| `hook\stage48_acceptance.md` | 213 | 23555 | `B2AC9646C749960C16E2FB658067584BDB56A2E87CB056ACD7EC77CA5BDEAEF3` |
| `hook\start-hook.bat` | 89 | 4912 | `3F48CDEC44226F6AFBA7ADAC7A14A56BC6216F2B6A3E2E9B556C99BD8F6FD952` |
| `hook\status_tool_result.py` | 69 | 2230 | `C4D1A42AE5C8255C69A8317C97AE2B44ED0B8519F1DF414A9D2E48E91578D509` |
| `hook\status-hook.ps1` | 217 | 11493 | `6BDDF657E93C0BF46A8209C7C5AA3453AA2C7FE15CBF8016518F8FF737FE0295` |
| `hook\stop-hook.ps1` | 51 | 2019 | `9558B9F9B077082EF3E923678949D17C1CC8B8961118F6BEBBCA221992D31053` |
| `hook\verify_after_upgrade_pe.py` | 174 | 8527 | `714B138DC324A9FC9C9A38A8C62F7932462A4A5158333DBE5E29C1A722B7A5E7` |
| `hook\verify-after-upgrade.ps1` | 134 | 10186 | `CC4A43ED3C21506334229B8141442BE5F9B890DAA4B2078C1F2AD210DDCD1C60` |
| `hook\wps_ai_hook.js` | 121 | 5167 | `1EE08E4E87A24D773616EA0C6947A264378A4F09A1100487B764EBE9D34DBED5` |
| `hook\wps_ai_hook.py` | 546 | 26308 | `BB8EF945924B3B80A2E72812D52E562D27C0589837FD22802BCC2D5721441177` |
| `hook\wps_attach_guard.py` | 51 | 1529 | `526E7C00B873F15816DE3C6E7C8052D027DCBE9EEEE5F81FFA3F3A80F54ACD70` |
| `install.bat` | 20 | 659 | `76A626D842865F86D0ED3FB025A7FCCED9AC6C34B3C224E0D015F553598A81E4` |
| `mcp\README.md` | 113 | 8612 | `BEFD5BEBE0EB15A805612A29A70CB60EFA17B9AA70919CCC86840D8E2EB77667` |
| `mcp\stage36_mcp_selftest.mjs` | 413 | 16226 | `A4F067FE96FE7F797F5621800793D94252531ED3761FB81B3FEC65B18F9F91D6` |
| `mcp\wps-ai-mcp.mjs` | 843 | 39081 | `85132AD15B0D9EB74DF82D0FE094A2F6A81B107E083261D106342455EF54A013` |
| `package.json` | 14 | 1897 | `0F739DA873669D7CAEB114C534049C04256CE4D48FB99043A6C2CE1921F757C0` |
| `README.md` | 128 | 23835 | `386CFB17073B100C8F994A05757E6445EE80FF04F1880E2CD123E0A7D8BFEF01` |
| `scripts\autostart-launcher.ps1` | 131 | 4551 | `F58E768C938658F54C71FB692FF0384061DCF14DBEC84D0BEFC4F467917F69D6` |
| `scripts\install-wps-addins.ps1` | 55 | 1793 | `BD37EDC4A850EB90963952D5AA41342AC2DBBD3FDCCA4953B836337F49F02F11` |
| `scripts\setup-portable.ps1` | 496 | 19968 | `072CBDB902F0C351094E1FC50D0AD936D95697F50A8BBA8374C23E2AAC20EA8F` |
| `scripts\stage37_install_selftest.ps1` | 149 | 8309 | `904A0C5FE9D331DCB184AD79B169C089BA934287D4D9CC7DF5C220D8BC45F054` |
| `scripts\start-gateway.ps1` | 7 | 344 | `47C69F2D0240D5D4007A12DBEB0B5639FC8EA648979F62FC92FA09CCA5258521` |
| `scripts\uninstall-wps-addins.ps1` | 16 | 541 | `F28EFBF1E815EF9A7A76FF89B1D8EA76623FDF4F2F61C39570A41ABE82F1D668` |
**合计：96 个交付文件（不含本 MANIFEST）／32,011 行／1,779,409 字节；安全审计：0 违禁文件 / 0 真实 `sk-` 密钥 / 0 明文 Cookie。**

## 三、全量验证结果

### 3.1 静态检查
- 工作区 `node --check` 34 个 JS 文件全部通过；`package.json` 33 步 check `FAILED=0`（`VERSION=1.2.0`）。
- `python -m py_compile hook\wps_ai_hook.py` 退出码 0。
- 核心脚本 ASCII-only：`hook\start-hook.bat`、`hook\status-hook.ps1`、`hook\stop-hook.ps1`、`hook\hook_watchdog.ps1`、`hook\verify-after-upgrade.ps1`、`install.bat`、`scripts\*.ps1`（`nonAscii=0`）；`.bat` 全部 CRLF（`start-hook.bat` 89/89、`install.bat` 20/20）。
- 如实记录：21 个非核心历史探针 `hook\*.ps1` 含非 ASCII 注释且 `.ps1` 为 LF 行尾（不参与交付运行路径，未纳入快照）。

### 3.2 自动化自测（原文摘要 + EXIT，全部 0）
| 测试 | 原文摘要 |
|---|---|
| `gateway\stage42_entitlement_selftest.mjs` | `ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)` |
| `gateway\stage43_shim_selftest.mjs` | `ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED` |
| `gateway\stage38_excel_selftest.mjs` | `[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!` |
| `gateway\stage39_ppt_selftest.mjs` | `[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!` |
| `gateway\stage40_pdf_selftest.mjs` | `ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)` |
| `gateway\stage46_logging_selftest.mjs` | `ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED` |
| `gateway\stage46_pdf_local_selftest.mjs` | `ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED` |
| `gateway\stage47_v2_crypto_selftest.mjs` | `ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED` |
| `mcp\stage36_mcp_selftest.mjs` | `[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!` |
| `gateway\stage29_history_selftest.mjs` | `[stage29 selftest] 26/26 passed` |
| `gateway\stage35_config_selftest.mjs` | `ALL STAGE35 CONFIG SELFTESTS PASSED (9/9)` |
| `gateway\stage26_docx_selftest.mjs` / `stage26_tool_selftest.mjs` / `stage32_stream_selftest.mjs` | EXIT=0（stage26_tool `RESULT trace=true toolStart=true toolType=wps_edit_by_code toolEnd=true written=true finalize=true focus=true runEnds=3 textLen=38`；stage32 4 组 `balancedTags=true residual=0`） |
| `gateway\cowork_ws_selftest.mjs`（实机网关） | `[selftest] RESULT traceInit=true done=true textLen=28` |

### 3.3 安装自测（stage37）
`scripts\stage37_install_selftest.ps1`（PATH 隔离，隔离端口 50818/50819，EXIT=0）：Scenario 1 便携安装 PASS（`gateway=200`，`runtime\node.exe` + `runtime\python` frida 17.32.1，跳过旧 addins，创建 Startup 快捷方式）；Scenario 2 缺 Python/Frida 降级 PASS（`Gateway + MCP mode is ready`，`Degraded (MCP-only...)`）；Scenario 3 完整卸载 PASS（快捷方式删除、临时网关停止、真实 config/Startup/WPS 未改动）；末行 `ALL 3 SCENARIOS PASSED!`。

### 3.4 升级三态报告（verify-after-upgrade）
`hook\verify-after-upgrade.ps1`：`WPS FileVersion=12.1.0.30323 testedVersion=12.1.0.30323 match=True`；静态 16 项 OK（P0 `getDomainUrl` RVA `0x2fcbf0`、P1 `kbasewebapi+0x442f0`、P2a 5 项、P2 `httpRequest`/`httpRequestQing`、P2b、P2c、V8 4 项、`ucrtbase!malloc`）；网关/端点 9 项 OK；`ws.cowork-handshake` OK；`live.runner pid=14788 attachedWps=1624,1768,6648,8372,9572,12548,14988,15052,16268`、`live.consistency OK`、`live.warnings none`、`live.watchdog running`；`SUMMARY: OK=30 RETEST=0 FAIL=0`、`VERDICT: OK`（EXIT=0）。

### 3.5 默认模式 4 入口实机复验（2026-12-23 07:50–08:39，无 DIAG 环境变量）
| 入口 | 结果 | 截图 | 模型调用（`gateway_model_calls.jsonl`） |
|---|---|---|---|
| Excel「AI 写公式」 | ✅ `=SUM(A1:A10)` 写入公式栏，A1 求值 `550` | `hook\stage48_shots\01_et_formula.png` | `2026-12-22T23:55:23.739Z` `/office/v5/ai/sheetpilot/data_agent/formula_companion` `ok=true ms=7452 replyLen=219` |
| Excel「AI 条件格式」 | ⚠ 模型调用 `ok=true`，但客户端未落规则（COM `FormatConditions.Count=0`、无「已完成标记」；与 stage47 截图像素一致） | `hook\stage48_shots\02_et_conditional.png` | `2026-12-22T23:57:30.358Z` `/api/v2/chat/completion` `ok=true ms=23748 replyLen=1110` 等多次重试（`ms=19631/22886/30265/20966/28912`） |
| PDF「全文总结」 | ✅ 弹出「AI 全文总结」面板渲染本地模型中文摘要 | `hook\stage48_shots\03_pdf_summarize.png` | `2026-12-23T00:34:10.885Z` `/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize` `ok=true ms=13147 replyLen=678` |
| PDF「划选解释」 | ✅ 划选标题行 → 解释 → 面板渲染本地模型中文解释 | `hook\stage48_shots\04_pdf_explain.png` | `2026-12-23T00:35:48.586Z` `/office/v5/ai/insights/assist_reading/explain` `ok=true ms=18471 replyLen=1161` |

### 3.6 回退开关复验
置 `DSH_ENT_REWRITE=0` 重启（`selfcheck` 中 `ent personalaibus rewrite (stage45)=off`）→ 点击 PDF「全文总结」恢复官方「权益提示 — 开通大会员，解锁AI功能和1T云空间…立即解锁」弹窗（`hook\stage48_shots\05_rollback_ent_off.png`）；清除变量恢复默认重启后 `status-hook.ps1` 全绿：gateway UP（pid 2648）、hook processes 1（pid 14788）、watchdog 1（pid 14360）、heartbeat active、attached 9 pid、`P0 hits 578 / P1 0 / P2 0 / polluted 0`、`selfcheck: 7 hook points OK, 0 not hit`、`consistency: OK`。

### 3.7 快照内校验
- `FORBIDDEN_COUNT=0`（无 `config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`__pycache__`、`selfcheck.json`、`hook.pid`、`hook_watchdog.heartbeat`、`hook.stop`、release 目录）。
- `SNAPSHOT_NODE_CHECK files=35 failed=0`。
- 快照内自测 EXIT=0：`stage42` 5/5、`stage43` 7/7、`stage46_logging` 4/4、`stage46_pdf_local` 2/2、`stage47_v2_crypto` 4/4、`stage38` 7/7、`stage39` 8/8、`stage40` 8/8。

## 四、安全审计
- `hook\wps_requests.jsonl`（688 行）：392 个 Cookie 头均为 `<redacted>`，无明文 `wps_sid`/Cookie/`sk-` 密钥，`BAD=0`。
- `hook\gateway_model_calls.jsonl`（48 行）：字段仅 `{at, degraded, model, ms, ok, path, replyLen}`，无 prompt/messages/wps_sid/Cookie/apiKey，`BAD=0`。
- `README.md` 与 `docs\*.md`：无真实 `sk-` 密钥、无 `wps_sid` 值、无 Cookie 值。
- 真实 apiKey 仅存在于 `gateway\config.json` 与备份（均不进入本快照）。
- 本快照目录：0 个禁止文件。

## 五、已知限制
1. 扫描版纯图片 PDF（无嵌入文字流）暂不支持 OCR（纯 JS 文本提取拿不到正文）。
2. WPS 升级若变更 `/api/v2/*` 固定 Key/IV：带 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 触发一次 Excel AI 写公式，读取 `hook\stage24_rewrite_<et_pid>.log` 的 `[ENT DIAG2] KAesEncrypt::aesEncryptCBCMode` 只读探针输出，更新 `gateway\v2-crypto.mjs` 的 `V2_AES_KEY` / `V2_AES_IV` 并复跑 `gateway\stage47_v2_crypto_selftest.mjs`。
3. Excel「AI 条件格式」客户端渲染未闭环：模型调用 `ok=true` 且网关返回合法 `excel_js_res.output`（已拒绝 VBA 并附加 `Macro();`），但 `ketaiconditionalformat.dll` 未在表格落规则；待后续定位（详见 `hook\stage48_acceptance.md` §11）。
4. 其余已知限制同 `README.md` §五（#8 复制已缓解、停止确认丢弃草稿、P2 hits=0 等）。

## 六、安装 / 升级 / 回退说明
- **全新安装**：解压本目录 → 双击 `install.bat`（交互式配置模型 Base URL / API Key / Model，初始化 `gateway\config.json`，起网关与 WPS 门控 watchdog，可选用户级 Startup 快捷方式）→ 按输出填入 MCP `mcpServers` 配置。无 Python/Frida 时自动降级为 Gateway + MCP 模式。
- **升级**：`hook\start-hook.bat stop` → 覆盖交付文件（保留原 `gateway\config.json`）→ `hook\start-hook.bat start` → 跑 `hook\verify-after-upgrade.ps1` 确认 `VERDICT: OK`。
- **回退**：`install.bat uninstall`（优雅停止 hook/watchdog + 网关 + 删除 Startup 快捷方式，保留 config.json，恢复官方 AI）；或仅设 `DSH_ENT_REWRITE=0` / `DSH_ENTITLEMENT_STUB=0` / `DSH_V2_CRYPTO=0` 关闭对应接管能力做对照。
- **升级后必做**：`powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1`（三态报告 OK / RETEST / FAIL）。
