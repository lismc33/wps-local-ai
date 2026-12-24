# MANIFEST — dsh-wps-local-ai release/v1.1.0-20261221

> 冻结时间：2026-12-21 14:02 (Asia/Hong_Kong)　阶段：stage41（Step 6 收官冻结发布，含 **v1.1.1 收尾补丁同步**）
> 目标宿主：WPS Office **12.1.0.30323**（文件日期 2026-12-18），安装目录 `D:\Users\WPS Office\12.1.0.30323`（本项目不改该目录任何文件）
> 运行时：Node v24.22.1（便携 `runtime\node.exe`）、Python 3.12.14 + Frida 17.32.1（便携 `runtime\python` + `runtime\python312`）
> 全量验证：`verify-after-upgrade.ps1` **OK=30 / RETEST=0 / FAIL=0 (`VERDICT=OK`)**；静态/ASCII/8 个隔离回归套件 **100% PASS**（`stage35_config_selftest.mjs` 9/9）；安全脱敏审计 **0 违禁文件 / 0 真实密钥 / 0 Cookie**

## 一、v1.0.0 → v1.1.0 核心升级摘要（Step 1~6）

| 阶段 | 里程碑 | 核心交付 |
|---|---|---|
| Step 1 (stage34) | WPS 门控待机 | `hook_watchdog.ps1` / `wps_ai_hook.py` / `server.mjs` / `status-hook.ps1`：无 `wps.exe` 时 watchdog 进入 `mode=idle-no-wps` 待机（不拉起 runner，网关保持 UP 供 MCP）；runner 连续无 WPS ≥60s 优雅退出；开 WPS 后自动拉起 runner |
| Step 2 (stage35) | 配置热重载 + 原生设置浮层 | `gateway\settings-overlay.js` + `server.mjs`（`/api/config`、`/api/config/test`、`/api/ui/settings-overlay.js`）+ `stage31_network.js` 白名单注入：原生 WPS AI 面板右上角挂载 `⚙ 本地模型` 浮层，原子落盘热重载、零明文返回 `apiKey`、一键复制 MCP 配置 |
| Step 3 (stage36) | 独立 MCP v0.2.0 | `mcp\wps-ai-mcp.mjs` 升级至 v0.2.0（15 工具，零依赖 stdio JSON-RPC 2.0）：覆盖配置/模型/状态 + Word/Excel/PPT/PDF 读写与导出，离线网关友好提示，隔离自测 `stage36_mcp_selftest.mjs` 6/6 通过 |
| Step 4 (stage37) | 便携一键安装与卸载 | `install.bat` → `scripts\setup-portable.ps1` + `scripts\autostart-launcher.ps1`（严格 ASCII-only）：优先便携 `runtime\`、默认不注册旧 `addins\*`、缺 Python/Frida 自动降级为 Gateway + MCP 模式、用户级 Startup 快捷方式零管理员权限、`install.bat uninstall` 零 `taskkill` 优雅卸载 |
| Step 5 (stage38~40) | Word / Excel / PPT / PDF 四件套接管 | 新增 `gateway\et-bridge.mjs`（Excel 表格 AI）、`gateway\wpp-bridge.mjs`（PPT 演示 AI，实机「AI 检查校对」闭环通过）、`gateway\pdf-bridge.mjs`（PDF 伴读/总结/划词翻译/校对），并在 `stage31_network.js` 增量挂载 `wppMainShim`、`pdfMainShim` 与设置浮层白名单 |
| Step 6 (stage41) | 全量回归验证与 v1.1.0 冻结 | 升级 `package.json`（v1.1.0 + 全量 `scripts.check`）、补充 `verify-after-upgrade.ps1` 新端点与待机态校验、`stage32_stream_selftest.mjs` 隔离化、全量静态/ASCII/8 套件回归 100% PASS、零敏感冻结打包与文档同步 |
| v1.1.1 补丁 | Watchdog 防 PID 复用 + 待机降级 + 一键复制 | `hook_watchdog.ps1` 增加 `Win32_Process` 命令行 `*hook_watchdog.ps1*` 校验防止 PID 复用误判退出；`server.mjs` `/api/hook-status` 与 `status-hook.ps1` 在 `idle-no-wps` 待机态且无 `wps.exe` 时降级历史 `selfcheck.pids` 一致性告警为普通信息；新增 `GET /api/last-reply`（内存最近纯文本回复 + `history-store.mjs` 回退）并在 `settings-overlay.js` 增加胶囊条一键「复制」与浮层「复制本次结果」按钮缓解 #8 |

## 二、文件清单

| 文件 | 行数 | 字节 | 说明 |
|---|---:|---:|---|
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 553 | 52408 | 方案 A 完整设计文档（v2.1，已同步 v1.1.0 / v1.1.1） |
| `gateway\ai-encryption.mjs` | 175 | 8013 | 本地 RSA-2048 + V5 AESCBC 透明加解密 |
| `gateway\config.example.json` | 23 | 488 | 脱敏配置模板（冻结包绝不包含 `config.json`） |
| `gateway\conversation-store.mjs` | 42 | 1360 | 会话内存存储 |
| `gateway\cowork_ws_selftest.mjs` | 65 | 2833 | cowork WebSocket 协议基础自测 |
| `gateway\cowork-bridge.mjs` | 2111 | 114708 | Word cowork 协议 + 原生写入桥接 + 最近回复记录 + DIAG 探针 |
| `gateway\cowork-passthrough.mjs` | 316 | 11574 | cowork 透传与回退辅助 |
| `gateway\docx-writer.mjs` | 181 | 7048 | 文档写入辅助模块 |
| `gateway\et-bridge.mjs` | 457 | 17940 | Excel 表格 AI 路由（`sheetpilot/*` / `etagent/*` / `privilege/*`） |
| `gateway\helper-client.mjs` | 167 | 5227 | WPS COM/Helper 客户端 |
| `gateway\history-store.mjs` | 421 | 16673 | 历史会话持久化与 V5/V3 映射 |
| `gateway\model-client.mjs` | 135 | 5138 | OpenAI 兼容模型客户端（SSE `onDelta` 流式） |
| `gateway\pdf-bridge.mjs` | 497 | 20070 | PDF AI 路由（`insights/*` / `kdocs-pdf/*` / `correct*` / `ext/*`） |
| `gateway\server.mjs` | 1754 | 75501 | 本地 HTTP/WS 网关（127.0.0.1:8788，含 `/api/last-reply` 与待机态 selfcheck 降级，零 npm 依赖） |
| `gateway\settings-overlay.js` | 525 | 26950 | 原生 WPS AI 面板 `⚙ 本地模型` Shadow DOM 设置浮层（含「复制本次结果」一键复制） |
| `gateway\stage29_history_selftest.mjs` | 270 | 16015 | 隔离自测：历史会话与持久化（26/26） |
| `gateway\stage32_stream_selftest.mjs` | 124 | 5827 | 隔离自测：SSE `onDelta` 流式与 HTML 分块边界 |
| `gateway\stage35_config_selftest.mjs` | 333 | 13939 | 隔离自测：`/api/config` 热重载、浮层与 `/api/last-reply`（9/9） |
| `gateway\stage38_excel_selftest.mjs` | 268 | 11968 | 隔离自测：Excel 表格 AI（7/7） |
| `gateway\stage39_ppt_selftest.mjs` | 373 | 17104 | 隔离自测：PPT 演示 AI 与 V5 加密（8/8） |
| `gateway\stage40_pdf_selftest.mjs` | 375 | 16814 | 隔离自测：PDF AI 与云端降级（8/8） |
| `gateway\wpp-bridge.mjs` | 575 | 23007 | PPT 演示 AI 路由（`generator/slides/*` / `slides/*` / `wpp/proof/*`） |
| `hook\abort-persist-watcher.ps1` | 142 | 5910 | 停止生成草稿观察辅助脚本 |
| `hook\hook_watchdog.ps1` | 195 | 9565 | 守护进程（心跳 + 防 PID 复用单实例 + WPS 门控 `idle-no-wps`） |
| `hook\stage24_rewrite.js` | 380 | 18985 | Frida P0/P1/P2 域名改写与只读遥测脚本 |
| `hook\stage28_ui.ps1` | 190 | 7618 | UI 自动化验收辅助 |
| `hook\stage30_cleanup.ps1` | 81 | 5564 | 历史清理辅助 |
| `hook\stage31_network.js` | 662 | 51858 | V8 主世界 shim（历史侧栏 / PPT / PDF）+ 设置浮层白名单注入 |
| `hook\stage32_cold.ps1` | 93 | 4775 | 冷页面历史侧栏验收脚本 |
| `hook\stage32_stopconfirm.ps1` | 53 | 2982 | 停止确认弹窗辅助脚本 |
| `hook\stage33_diag13_flow.ps1` | 136 | 9427 | DIAG13 停止草稿诊断流 |
| `hook\stage34_acceptance.md` | 117 | 7632 | Step 1 验收记录（WPS 门控待机） |
| `hook\stage35_acceptance.md` | 100 | 7491 | Step 2 验收记录（热重载与原生设置浮层） |
| `hook\stage36_acceptance.md` | 72 | 5538 | Step 3 验收记录（独立 MCP v0.2.0） |
| `hook\stage37_acceptance.md` | 75 | 5255 | Step 4 验收记录（便携一键安装与卸载） |
| `hook\stage38_acceptance.md` | 67 | 5457 | Step 5a 验收记录（Excel 表格 AI） |
| `hook\stage39_acceptance.md` | 128 | 14772 | Step 5b 验收记录（PPT 演示 AI） |
| `hook\stage40_acceptance.md` | 112 | 9563 | Step 5c 验收记录（PDF AI） |
| `hook\start-hook.bat` | 83 | 4580 | 启停与状态统一入口（`start`/`status`/`stop`，ASCII-only） |
| `hook\status_tool_result.py` | 69 | 2230 | 最新工具执行证据摘要解析 |
| `hook\status-hook.ps1` | 216 | 11217 | 实时状态与一致性检查（含待机态降级，ASCII-only） |
| `hook\stop-hook.ps1` | 51 | 2019 | stop 文件协议优雅卸载（零 `taskkill`，ASCII-only） |
| `hook\verify_after_upgrade_pe.py` | 174 | 8527 | pefile 只读解析 hook 点导出/RVA |
| `hook\verify-after-upgrade.ps1` | 134 | 10186 | 升级后一键三态报告（静态 PE + 9 端点 + WS + 实时/待机态） |
| `hook\wps_ai_hook.py` | 517 | 23824 | Frida runner（按存活收敛自检 / 空闲退出 / 优雅卸载） |
| `install.bat` | 20 | 639 | 便携一键安装/卸载入口（ASCII-only） |
| `mcp\README.md` | 113 | 8612 | 独立 MCP v0.2.0 接入与工具说明 |
| `mcp\stage36_mcp_selftest.mjs` | 413 | 16226 | 隔离自测：MCP 15 工具 + 离线提示 + 实文档导出 PDF（6/6） |
| `mcp\wps-ai-mcp.mjs` | 843 | 39081 | 零依赖 stdio JSON-RPC 2.0 MCP Server（v0.2.0，15 工具） |
| `package.json` | 14 | 1046 | 项目元数据（v1.1.0）与全量 `scripts.check` |
| `README.md` | 100 | 15624 | 项目总览、能力矩阵、安装与故障排查 |
| `scripts\autostart-launcher.ps1` | 131 | 4551 | 用户级 Startup 静默启动器（ASCII-only） |
| `scripts\install-wps-addins.ps1` | 55 | 1793 | 可选旧版加载项注册脚本（默认跳过） |
| `scripts\setup-portable.ps1` | 496 | 19968 | 便携安装 / 缺 Python 降级 / 完整卸载核心脚本（ASCII-only） |
| `scripts\stage37_install_selftest.ps1` | 149 | 8309 | 隔离自测：PATH 隔离安装 / 降级 / 卸载（3/3） |
| `scripts\uninstall-wps-addins.ps1` | 16 | 541 | 旧版加载项清理脚本 |
| **合计（56 个交付文件，不含本 MANIFEST）** | **15937** | **821970** | **安全审计：0 违禁文件 / 0 真实 `sk-` / 0 Cookie** |

## 三、Hook 点与前端 Webpack 模块号速查表

> 所有原生地址均在运行时按「模块基址 + 导出名 / RVA」动态解析，禁止硬编码绝对地址；前端 Webpack 模块均在 `stage31_network.js` 主世界 shim 中按页面白名单与 try/catch 保护注入。

| 层 | 模块 / 前端包 | 定位（导出名 / RVA / Webpack 模块号） | 用途 | 失效表现 / 降级 |
|---|---|---|---|---|
| P0 | `ksolite.dll` | 导出 `?getDomainUrl@KDomainMgr@@QEBA?AVQString@kso_qt@@AEBV23@@Z`（sret=a[1], svc=a[2]，RVA `0x2fcbf0`） | `aiapichatserver` / `aiapichatserverv5` → `http://127.0.0.1:8788`（供 Word / Excel 等共享） | 导出缺失 → giveup；布局变 → REWRITE-FAIL 保留原 URL → 官方 |
| P1 | `kbasewebapi.dll` | 基址 + RVA `0x442f0`（retVal=a[1]） | `Util.getDomainUrl` handler 严格 URL 白名单 | try/catch；`--no-p1` 可关 |
| P2a | `ksolite.dll` | 导出 `httpPost/Get/Put/Delete/Patch@KxJSApiNetworkHandler`（RVA `0x10ed10`/`0x10d4a0`/`0x10f8a0`/`0x10c920`/`0x10e0d0`） | 宿主 `httpRequest` 精确路径白名单（待命） | 导出缺失 → p2a<5，不影响 P0/P1 |
| P2 遥测 | `ksolite.dll` / `kbasewebapi.dll` / `ksolitejsapi.dll` | `httpRequest` (`0x110430`) / `httpRequestQing` (`0x1118f0`) / `kbasewebapi+0x76cb0` / `ksolitejsapi+0x33d40` | 只读遥测（`ksolitejsapi` 存在才挂） | 无影响 |
| V8 注入 | `libcef.dll` | 导出 `cef_v8value_create_string` (`0x66323e0`)、`cef_v8context_get_current_context` (`0x6409e40`)、`cef_add_js_inject_info` (`0x25e660`)、`cef_sync_js_inject_info` (`0x25e8a0`)；槽位 `eval +0x68`、`get_string_value +0xc8` | 主世界 eval + DOM script 安装 shim 与设置浮层 | 导出缺失 → shim 不装 → 回退官方链路 |
| 工具 | `ucrtbase.dll` | 导出 `malloc`（RVA `0xc670`） | 安全 QString 分配 | 缺失 → 原地改写 |
| 前端 (Word) | `kwpsblankgenerate` | `WpsBlankDraft.onAIReply / onAIReplyFinished / notifyVisibleState / onDecision / setRestrictUserInteraction` | 原生文档写入与解锁收尾 + 设置浮层挂载 | 记录 ok=false，不破坏文档 |
| 前端 (历史侧栏) | `kwebaihistorysession` | `webpackChunkkwebai_history_session` → `require(6521)` / `require(182)` | 历史侧栏请求层替换（`fetch` 直达网关）+ 设置浮层挂载 | `MODULE_ERR` → 原函数回退 |
| 前端 (PPT) | `kwppcopilot` | `wppMainShim`：`WpsRequestImpl` (`11757` / `22888`)、`WpsEncryptRequestImpl` (`49035` / `57300`)、`LoadRequest` (`10229` / `38454`) | 严格路径白名单转发至 `gateway\wpp-bridge.mjs`（含 V5 加密与 SSE）+ 设置浮层挂载 | 未命中白名单/异常 → 原请求回退官方 |
| 前端 (PDF) | `kwebaipdfinsight` / `kpdfaigcbox` | `pdfMainShim`：`webpackChunkindex` 模块 `8510` / `6574` / `3740` + `{reader, getStream}` SSE 适配 | 严格路径白名单转发至 `gateway\pdf-bridge.mjs`（含 V5 加密与云端降级）+ 设置浮层挂载 | 未命中白名单/异常 → 原请求回退官方 |

## 四、升级后必做命令

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

输出静态 PE + 9 个网关/协议端点 + cowork WebSocket 握手 + 实时/待机状态的 **OK / RETEST / FAIL** 三态报告（落盘 `%TEMP%\dsh-verify-after-upgrade.json`）。
升级后若任意 P0/P1/V8 项为 `FAIL`：先执行 `hook\start-hook.bat stop`，按提示重定位导出名或 RVA，再 `hook\start-hook.bat start`；期间 WPS AI 自动回退官方云。
