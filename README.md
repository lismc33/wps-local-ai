# dsh-wps-local-ai — WPS AI 模型接管（方案 A）v1.0.0

**换脑不换脸**：保留 WPS 12.1.0.30323 原生 AI 界面（WPS AI 面板 / 帮我写 / 历史会话），把背后的模型调用替换为本机 OpenAI 兼容 API；同一能力通过 MCP 暴露给 DSH / WorkBuddy / ZCode。
完整设计文档：桌面 `WPS_AI模型接管_方案A_完整文档.md`（第一～二十六章）；各阶段验收：`hook\stageNN_acceptance.md`；冻结快照：`release\v1.0.0-20261220\MANIFEST.md`。

## 一、能力边界（12 项验收 11/1）

| 能力 | 状态 | 说明 |
|---|---|---|
| 「帮我写」生成 → 写入当前文档 | ✅ | cowork WebSocket 协议 + `WpsBlankDraft.onAIReply/onAIReplyFinished` 原生写入（`DSH_COWORK_WRITE_TOOL=native` 默认） |
| 生成期真流式写入文档 | ✅ 可选 | `DSH_COWORK_WRITE_TOOL=native-stream`：模型 SSE 边收边按 HTML 块 `onAIReply`；**默认仍为 native**（见已知限制 ②） |
| 历史会话侧栏（列出 / 查看 / 删除 / 冷页面） | ✅ | 网关实现 `/office/v5/ai/sessions/*` + `encryption/info`；侧栏请求经 stage31 主世界 shim 直达网关（shim 是唯一通路，stage32 已证） |
| 停止 / 重新生成 | ✅ / ⚠ | 停止走官方「停止确认」链路；宿主会丢弃未完成草稿（见已知限制 ②） |
| 关网关 / 卸 hook → 官方 AI 可用 | ✅ | 卸载即恢复；无 hosts / 证书 / 代理改动；不改 WPS 安装目录 |
| 自检按存活进程收敛 | ✅ | `selfcheck.pids == attachedWps == 存活 wps`；死 pid 进 `stalePids`；三者不一致 → 黄色 WARNING（stage33） |
| runner / watchdog 互为守护 | ✅ | 任一方被 kill → ≤15s 自动恢复（实测 4–12s）；心跳 >60s → 黄色告警（stage33） |
| MCP：`wps_ai_status` / `api_chat` / `wps_doc_*` | ✅ | 与面板共用 `127.0.0.1:8788` 与 `modelProfiles.api`（`mcp\README.md`） |
| 复制消息 / 官方「完成-撤销」操作条 | △ | cowork 模式宿主限制（#8） |
| 表格 / 演示 AI | ✗ | 仅文字（kwpsblankgenerate）链路已打通 |

## 二、目录

```text
gateway\   server.mjs（HTTP/WS 网关；/api/hook-status 一致性校验；/api/diag13）  cowork-bridge.mjs（cowork 协议 + 写入 + DIAG1x 探针）  model-client.mjs（SSE）  history-store.mjs  ai-encryption.mjs  config.json
hook\      start-hook.bat（start/status/stop）  wps_ai_hook.py（Frida runner：收敛自检 / 自愈 watchdog / 优雅卸载）  stage24_rewrite.js（P0/P1/P2）  stage31_network.js（主世界 shim）  hook_watchdog.ps1（心跳 + 单实例）  stop-hook.ps1  status-hook.ps1  verify-after-upgrade.ps1（升级三态报告）  stage33_diag13_flow.ps1
mcp\       wps-ai-mcp.mjs  README.md
release\   v1.0.0-20261220\（冻结快照 + MANIFEST.md）
```

## 三、启停

```bat
hook\start-hook.bat start     :: 探测网关 → 启动 runner（挂接所有 wps.exe）→ watchdog（幂等；重复执行不会产生第二个 runner/watchdog）
hook\start-hook.bat status    :: 网关 / runner / watchdog 心跳 / 挂接 WPS / P0 P1 P2 / selfcheck 一致性（黄色 = 告警）
hook\start-hook.bat stop      :: 优雅卸载：逐 pid script.unload → session.detach，不 taskkill，不动 WPS
```

健康检查：`http://127.0.0.1:8788/api/health`、`/api/status`、`/api/hook-status`（含 `consistency` 与 `watchdogHeartbeat`）。
运行时文件：`hook\hook.pid`（runner 自登记）、`hook\hook_watchdog.heartbeat`（pid + tsUtc，每 ~5s）、`hook\selfcheck.json`（含 `stalePids`）。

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

1. **#8 复制**：cowork 模式没有消息级「复制」入口，宿主限制；官方操作条（✓完成 ↺ 👍👎）仅在 AiServer/decision 模式挂载。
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
