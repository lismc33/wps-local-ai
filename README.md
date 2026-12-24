# dsh-wps-local-ai — WPS AI 模型接管（方案 A）v1.1.0

**换脑不换脸**：保留 WPS 12.1.0.30323 原生 AI 界面（Word 帮我写 / 历史会话 / Excel 表格 AI / PPT 演示 AI / PDF AI），把背后的模型调用替换为本机 OpenAI 兼容 API，并在原生面板内置 `⚙ 本地模型` 设置浮层（热重载）；同一能力通过独立 MCP v0.2.0 暴露给 DSH / WorkBuddy / ZCode，并提供无环境便携一键安装与卸载。
完整设计文档：`docs\WPS_AI模型接管_方案A_完整文档.md`；各阶段验收：`hook\stageNN_*acceptance.md`（v1.1.0 收官验收：`hook\stage41_release_v1.1.0_acceptance.md`）；冻结快照：`release\v1.1.0-20261221\MANIFEST.md`。

## 一、能力边界（v1.1.0 四件套 + 核心 12 项验收 11/1）

| 能力 | 状态 | 说明 |
|---|---|---|
| 「帮我写」生成 → 写入当前文档 | ✅ | cowork WebSocket 协议 + `WpsBlankDraft.onAIReply/onAIReplyFinished` 原生写入（`DSH_COWORK_WRITE_TOOL=native` 默认） |
| 生成期真流式写入文档 | ✅ 可选 | `DSH_COWORK_WRITE_TOOL=native-stream`：模型 SSE 边收边按 HTML 块 `onAIReply`；**默认仍为 native**（见已知限制 ②） |
| 历史会话侧栏（列出 / 查看 / 删除 / 冷页面） | ✅ | 网关实现 `/office/v5/ai/sessions/*` + `encryption/info`；侧栏请求经 stage31 主世界 shim 直达网关（shim 是唯一通路，stage32 已证） |
| 原生 WPS AI 界面内置「设置」入口 + 热重载 | ✅ | `stage31_network.js` 按页面白名单在原生 WPS AI 面板注入 `⚙ 本地模型` 浮层（`gateway\settings-overlay.js`），支持本地 OpenAI 兼容 API 配置、连通性测试与模型拉取、原子落盘热重载（免重启生效）、MCP JSON 一键复制及 Hook 运行状态摘要（stage35） |
| 停止 / 重新生成 | ✅ / ⚠ | 停止走官方「停止确认」链路；宿主会丢弃未完成草稿（见已知限制 ②） |
| 关网关 / 卸 hook → 官方 AI 可用 | ✅ | 卸载即恢复；无 hosts / 证书 / 代理改动；不改 WPS 安装目录 |
| 自检按存活进程收敛 | ✅ | `selfcheck.pids == attachedWps == 存活 wps`；死 pid 进 `stalePids`（FIFO 上限 50）；三者不一致 → 黄色 WARNING（stage33/34） |
| runner / watchdog 互为守护 + WPS 门控待机 | ✅ | 无 `wps.exe` 时 watchdog 进入 `idle-no-wps` 待机（不拉起 runner，网关保持 UP 供 MCP）；runner 连续无 WPS ≥60s（`--idle-exit-seconds`）优雅退出；开 WPS 后自动切回 `active` 并拉起 runner；心跳 >60s → 黄色告警（stage33/34） |
| MCP 独立产品化（15 个工具，v0.2.0） | ✅ | 零依赖 stdio JSON-RPC 2.0，与面板共用 `127.0.0.1:8788` 与 `modelProfiles.api`；支持 `wps_ai_status`/`wps_ai_settings`/`wps_ai_models`/`api_chat` 及完整文档操作（`wps_doc_read`/`wps_doc_write`/`wps_sheet_ops`/`wps_ppt_ops`/`wps_doc_export_pdf`/`wps_doc_command`），离线友好提示（stage36，`mcp\README.md`） |
| 复制消息 / 官方「完成-撤销」操作条 | △（已缓解） | cowork 模式宿主无原生复制入口（#8）；v1.1.1 已通过右上角 `⚙ 本地模型` 浮层「复制本次结果」按钮及胶囊条一键「复制」按钮提供本地一键复制（`GET /api/last-reply`） |
| 便携一键安装与卸载（无环境办公电脑） | ✅ | `install.bat` → `scripts\setup-portable.ps1`（严格 ASCII-only）：优先便携 `runtime\node.exe` / `runtime\python`，默认不注册旧 `addins\*` 侧边栏，缺 Python/Frida 自动降级为 Gateway + MCP 模式，可选创建用户级 Startup 快捷方式（零管理员权限 / 无 `schtasks`）；`install.bat uninstall` 优雅卸 hook（零 `taskkill`）并清理快捷方式与网关（stage37） |
| Excel 表格 AI（写公式 / 修公式 / 解释公式 / 条件格式 / 图表洞察） | ✅（待实机点选复核） | 复用 P0 `aiapichatserver`/`aiapichatserverv5`（零污染）+ `gateway\et-bridge.mjs` 接管 `/office/v5/ai/sheetpilot/*`、`/et/etagent/*`、`/ingress/privilege/*` + `stage31_network.js` 增量挂载设置浮层；隔离自测 `stage38_excel_selftest.mjs` 7/7 通过（stage38） |
| 演示 AI（PPT：大纲生成 / 单页正文 / 演讲备注 / 校对 / 风格配色） | ✅（实机闭环通过） | `stage31_network.js` `wppMainShim` 主动替换 `WpsRequestImpl`（`11757`/`22888`）、`WpsEncryptRequestImpl`（`49035`/`57300`）与 `LoadRequest`（`10229`/`38454`）严格白名单转发 + `gateway\wpp-bridge.mjs` 接管 `/office/v5/ai/generator/slides/*`、`/slides/*`、`/wpp/proof/*` + V5 AESCBC+RSA 透明加解密与 `aigc/completions/compose` SSE + 设置浮层挂载；真机「AI 检查校对」已实证 `x-client-component: wpp` 闭环返回且面板正常渲染，隔离自测 `stage39_ppt_selftest.mjs` 8/8 通过（stage39） |
| PDF AI（伴读问答 / 总结 / 划词解释翻译 / 推荐问题 / 校对检索） | ✅（隔离闭环通过，待实机点选复核） | 双目录逆向 `kwebaipdfinsight` 与 `kpdfaigcbox`（安装目录与热更新池一致）+ `stage31_network.js` `pdfMainShim`（`webpackChunkindex` `8510`/`6574`/`3740` + `{reader, getStream}` SSE 适配）与设置浮层白名单 + `gateway\pdf-bridge.mjs` 接管 `/office/v5/ai/insights/*`、`aigc/completions/compose/kdocs-pdf/*`、`aigc/completions/correct*`、`ext/{config/function_list,file/*}`、`generator/document/{format,quote/*}` + V5 透明加解密与云端仅 `file_id` 优雅降级；隔离自测 `stage40_pdf_selftest.mjs` 8/8 通过（stage40，四件套收官） |

## 二、目录

```text
install.bat  便携一键安装/卸载入口（转发至 scripts\setup-portable.ps1；严格 ASCII-only）
scripts\   setup-portable.ps1（安装/降级/卸载）  autostart-launcher.ps1（Startup 静默启动器）  stage37_install_selftest.ps1（PATH 隔离验收）  install/uninstall-wps-addins.ps1
gateway\   server.mjs（HTTP/WS 网关；/api/config 热重载与 /api/config/test 探测；/api/ui/settings-overlay.js；/api/hook-status 一致性校验；/api/diag13）  et-bridge.mjs（表格 AI 路由）  wpp-bridge.mjs（演示 AI 路由）  pdf-bridge.mjs（PDF AI 路由）  settings-overlay.js（原生 AI 面板设置浮层）  cowork-bridge.mjs（cowork 协议 + 写入 + DIAG1x 探针）  model-client.mjs（SSE）  history-store.mjs  ai-encryption.mjs  config.json
hook\      start-hook.bat（start/status/stop）  wps_ai_hook.py（Frida runner：收敛自检 / 自愈 watchdog / 优雅卸载）  stage24_rewrite.js（P0/P1/P2）  stage31_network.js（主世界 shim + 白名单设置入口注入）  hook_watchdog.ps1（心跳 + 单实例）  stop-hook.ps1  status-hook.ps1  verify-after-upgrade.ps1（升级三态报告）  stage33_diag13_flow.ps1
mcp\       wps-ai-mcp.mjs（v0.2.0 零依赖 stdio MCP，15 工具）  stage36_mcp_selftest.mjs（全隔离端到端自测）  README.md
release\   v1.1.0-20261221\（当前冻结快照 + MANIFEST.md）  v1.0.0-20261220\（历史快照）
```

## 三、便携安装、卸载与启停

```bat
install.bat                   :: 一键便携安装：探测 runtime\node.exe 与 Python/Frida → 初始化配置 → 起网关与门控 watchdog → 可选建用户级 Startup 快捷方式 → 打印 MCP JSON（默认不注册旧加载项）
install.bat --with-addins     :: 同上，并额外注册旧 DSH AI 侧边栏加载项（一般无需使用）
install.bat uninstall         :: 完整卸载：优雅停止 hook/watchdog（零 taskkill）→ 停止本项目网关 → 删除 Startup 快捷方式 → 清理旧加载项（保留 config.json，恢复官方 WPS AI）

hook\start-hook.bat start     :: 探测网关 → 校验 Python/Frida（缺失自动降级 MCP-only）→ 有 wps.exe 时起 runner，无 wps.exe 时仅起门控 watchdog 待机（幂等）
hook\start-hook.bat status    :: 网关 / runner / watchdog 心跳 / 挂接 WPS / P0 P1 P2 / selfcheck 一致性（黄色 = 告警）
hook\start-hook.bat stop      :: 优雅卸载：逐 pid script.unload → session.detach，不 taskkill，不动 WPS
```

> **无 Python/Frida 办公电脑自动降级**：`install.bat` 与 `hook\start-hook.bat start` 在检测不到 Python 或 Frida 时不会报错中断，自动跳过原生面板 Hook 并明示进入 **Gateway + MCP 模式**，外部 Agent 仍可通过 `mcp\wps-ai-mcp.mjs` 完整操作 WPS 文档与本地模型。
> **开机自启（无需管理员权限）**：安装时询问是否在用户级启动目录（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`）创建 `DSH-WPS-Local-AI.lnk`（调用 `scripts\autostart-launcher.ps1`），全程不注册 `schtasks`。

健康检查：`http://127.0.0.1:8788/api/health`、`/api/status`、`/api/hook-status`（含 `standby`、`mode`、`wpsRunning`、`consistency` 与 `watchdogHeartbeat`）、`/api/config`（脱敏读取/热重载更新，绝不返回明文 `apiKey`）。
**本地模型热重载设置（stage35）**：打开 WPS 原生 AI 面板（「帮我写」或「历史会话」侧栏）后，右上角会自动挂载 `⚙ 本地模型` 悬浮按钮，可直接在面板内修改 Base URL / API Key / 模型名 / Temperature、测试连接并拉取模型列表、一键复制 MCP `mcpServers` 配置及查看 Hook 运行状态；点击「保存并立即生效」后原子写入 `gateway\config.json` 并原地热重载内存配置，无需重启网关或 WPS。
运行时文件：`hook\hook.pid`（runner 自登记，优雅退出时自动清理）、`hook\hook_watchdog.heartbeat`（`pid` / `tsUtc` / `runnerPid` / `wpsRunning` / `mode` / `interval`，每 ~5s）、`hook\selfcheck.json`（含 `stalePids`，FIFO 上限 50）。

**WPS 门控待机说明（stage34）**：
- 未运行 `wps.exe` 时，watchdog 自动进入 `mode=idle-no-wps` 待机态，不拉起 `wps_ai_hook.py`，但**网关保活不受影响**（MCP 随时可用）；若 runner 已启动，连续无 WPS 达 `--idle-exit-seconds`（默认 `60s`，`0` 为禁用）后自动优雅退出并记录 `exit reason=idle-no-wps`。
- 此时执行 `hook\start-hook.bat status` 会显示 `[status] standby: mode=idle-no-wps ...` 与 `watchdog heartbeat: ... mode=idle-no-wps wpsRunning=False runnerPid=0`，`/api/hook-status` 返回 `standby: true` 且 `warnings: []`（不触发黄色告警）。
- 启动 WPS 后，watchdog 在下一次轮询（≤15s）自动切回 `mode=active` 并拉起 runner，心跳 `runnerPid` 回填真实 PID；若 WPS 存活但 runner 未运行，仍按原逻辑输出黄色告警。

## 四、故障排查

| 现象 | 看哪里 | 处理 |
|---|---|---|
| 面板「网络异常」/ 历史侧栏「网络异常」 | `start-hook.bat status` 的 gateway 行；`hook\wps_requests.jsonl` 是否有 `encryption/info` | 网关未起 → `start-hook.bat start`；无 `encryption/info` → SDK 未初始化（面板未打开） |
| `selfcheck: hook point NOT hit -> …`（黄色） | `hook\selfcheck.json`、`hook\stage24_rewrite_<pid>.log` | WPS 升级后导出名 / RVA 变化：跑 `hook\verify-after-upgrade.ps1`，按提示重定位；期间 AI 回退官方 |
| `consistency: selfcheck.pids has dead pid(s) …`（黄色） | `/api/hook-status` 的 `consistency` | runner 自检未收敛（旧 runner？）：`start-hook.bat stop` → `start` |
| `hook processes: 0`（黄色） | `hook\hook_runner.exit.log` | watchdog ≤15s 自动拉起；若 60s 仍为 0 看 `hook_runner.err.log` |
| `watchdog heartbeat … gone / stale`（黄色） | `hook\hook_watchdog.log` | runner 会在 ≤10s 内重新拉起 watchdog；若持续，手动 `start-hook.bat start` |
| `non-whitelist polluted > 0` / `[P0 POLLUTION]` | `stage24_rewrite_<pid>.log` | 立即 `start-hook.bat stop`，按 stage23/24 复盘 sret 布局 |
| 生成后文档字数为 0 | `hook\cowork_ws.jsonl` 的 `tool-done native-onAIReply` `ok/orderOk/newOnly/protFinal` | 看 `parsed.error`；常见为面板视图不在 task_panel 或 `WpsBlankDraft` 不可用 |
| 停止后正文丢失 | 见已知限制 ②（宿主行为，非故障） | 需要保留内容请等待生成完成，或改用 `native`（默认）一次性写入 |
| WPS 崩溃 `0xc0000409` | 事件查看器 Application Error | 铁律：一个 pid 一个 Frida session，绝不并行 unload；只用 stop 文件协议 |

## 五、已知限制

1. **#8 复制**：cowork 模式没有消息级「复制」入口，宿主限制；官方操作条（✓完成 ↺ 👍👎）仅在 AiServer/decision 模式挂载。**v1.1.1 缓解**：已通过右上角设置浮层「复制本次结果」按钮（及胶囊条旁一键「复制」按钮，调用 `GET /api/last-reply`）提供本地一键复制。
2. **官方「停止确认」会丢弃未完成草稿**（stage33 `__DIAG13__` 实测闭合）：点「停止」→ 原生「停止确认」→ 点「继续停止」后 ≈0.6s，宿主在原生层撤销 AiStreamWriter 草稿（docLen 31 → 1），**不经过任何 JS 可见的 `onAIReplyFinished` 回调**；与之对照，我方主动调用 `onAIReplyFinished({aborted:true})` 时宿主会保留已写片（DIAG12）。因此不存在可拦截点：捕获阶段点击拦截器只能在点「停止」瞬间同步 finish，但前端随即先关 WS，网关无法在「继续停止」后再发起 finish；`persistPartial` + 30s COM 兜底在文档保护期（prot=3）内写入失败（`document is protected`）。**结论：不可拦截，正式记为已知限制；`DSH_COWORK_WRITE_TOOL` 默认保持 `native`，`native-stream` 为实验模式。**
3. **P2 hits=0**：历史侧栏走 shim `fetch`，不经宿主 `KxJSApiNetworkHandler`；P2a 保留待命，`hits>0` 不作为验收项。
4. **停止确认对话框**：官方 stop 会弹「停止确认」，需人工点击「继续停止」（自动化可用 `hook\stage32_stopconfirm.ps1`，坐标按 12.1.0.30323 实测，升级需重测）。
5. UI 自动化：多次 hide/show 后物理键盘偶发不能输入；输入框像素定位在非空文档 / 不同窗口尺寸下不稳定（stage33 实测），请用空白文档 + `stage33_diag13_flow.ps1` / `stage28_ui.ps1`。

## 六、WPS 升级后必做

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

输出每个 hook 点 / 端点 / WS 握手 / 实时状态的 **OK / RETEST / FAIL** 三态报告，末行 `VERDICT`：
- `OK`：无需操作；`RETEST`：按提示重跑 `stage23_foff2rva.py`（P1/P2b RVA）、`stage31_cef_static.py`（V8 槽位）或打开文档让实时自检确认；`FAIL`：先 `stop`，重定位后再 `start`，期间 AI 自动回退官方云。
脚本只读（pefile 解析导出表 / RVA + HTTP 探测），不注入、不改安装目录。报告落盘 `%TEMP%\dsh-verify-after-upgrade.json`。

## 七、约束（必须遵守）

- 不改 `D:\Users\WPS Office\<ver>` 下任何文件；不动 hosts / 证书 / 系统代理；`schtasks` 注册需用户明确同意（本版本未注册）。
- 所有地址按「模块基址 + 导出名 / RVA」运行时解析，禁止硬编码绝对地址。
- 所有 Hook / 注入 try/catch + 保留原调用回退；白名单外零接触。
- 不读不传 `wps_sid` / Cookie；日志含 Cookie 只存本地 `hook\` 且脱敏（`redactUrl` / `clean`）。
- 允许本机权益接口 Mock / 网关权益桩（授权档位模拟）：回退路径（关网关 / 卸 hook → 官方 AI）必须保留。
- 自测一律使用隔离环境变量：`DSH_COWORK_WS_LOG` / `DSH_WPS_REQ_LOG` / `DSH_GATEWAY_CONFIG` / `DSH_HISTORY_FILE` / `DSH_HOOK_DIR` / `DSH_DIAG13_LOG`。
- Windows PowerShell 5.1 按 ANSI 读取无 BOM 的 UTF-8 脚本会破坏行尾：`hook\*.ps1` / `.bat` 保持 **ASCII-only**。
