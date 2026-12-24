# Stage 37 验收记录 — Step 4：便携一键安装与卸载（无环境办公电脑可用）

- 日期：2026-12-21
- 目标：重构 `install.bat` 并新增 `scripts\setup-portable.ps1` 与 `scripts\autostart-launcher.ps1`（严格 ASCII-only），实现零系统环境依赖的便携一键安装/降级/卸载，同时清理 `hook\start-hook.bat` 残余硬编码并对齐 WPS 门控与 Frida 降级。

---

## 一、改动与新增文件清单

| 文件 | 变更类型 | 核心内容 |
|---|---|---|
| `install.bat` | 重构 | 精简为严格 ASCII-only 入口，动态解析 `%ROOT%` 并透传全部参数给 `scripts\setup-portable.ps1`；仅在无参双击资源管理器时 `pause` |
| `scripts\setup-portable.ps1` | 新增 | 完整便携安装/卸载逻辑：便携 Node/Python+Frida 探测、缺 Frida 优雅降级为 MCP-only、默认跳过旧 `addins\*`（仅 `--with-addins` 注册）、`config.json` 初始化与隐藏 Key 输入原子写回、后台启动网关（`Start-Process -WindowStyle Hidden` 避免管道句柄继承）与门控 watchdog、用户级 Startup 快捷方式 `DSH-WPS-Local-AI.lnk`、打印便携 `mcpServers` JSON、`uninstall` 优雅卸载（`stop-hook.ps1` + 仅停本项目端口网关 + 删快捷方式 + 清旧加载项 + 保留配置） |
| `scripts\autostart-launcher.ps1` | 新增 | 用户级 Startup 静默启动器（ASCII-only），幂等拉起本地网关与（如 Python/Frida 可用时的）WPS 门控 `hook_watchdog.ps1` |
| `hook\start-hook.bat` | 修改 | 移除残余 `D:\AI agent\WPS AI\dsh-wps-local-ai\...` 硬编码路径回退；新增 Python/Frida 探测降级与无 `wps.exe` 时直接走 watchdog `idle-no-wps` 待机门控 |
| `scripts\stage37_install_selftest.ps1` | 新增 | PATH 隔离（仅 `System32` + `WindowsPowerShell\v1.0`）3 场景端到端验收脚本（完整便携安装、缺 Python/Frida 降级、完整卸载 + 真实配置/Startup/WPS 零污染校验） |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 修改 | §7.1 收口用户级开机自启快捷方式、§7.4 标明已完成、§9 资产索引补充 `scripts\` 与 `mcp\` 新脚本 |
| `README.md` | 修改 | 补充一键便携安装/卸载用法、默认不注册旧加载项说明、缺 Python/Frida 降级说明与目录索引 |
| `hook\stage37_acceptance.md` | 新增 | 本验收记录 |

---

## 二、静态语法与 ASCII-only 校验结果

```text
install.bat: parseErrors=0, nonAsciiBytes=0
hook\start-hook.bat: parseErrors=0, nonAsciiBytes=0
scripts\setup-portable.ps1: parseErrors=0, nonAsciiBytes=0
scripts\autostart-launcher.ps1: parseErrors=0, nonAsciiBytes=0
scripts\stage37_install_selftest.ps1: parseErrors=0, nonAsciiBytes=0
```

---

## 三、PATH 隔离环境 3 场景实测输出摘录

测试命令：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stage37_install_selftest.ps1`
（子进程 `PATH` 收缩为 `C:\Windows\System32;C:\Windows\System32\WindowsPowerShell\v1.0`，完全屏蔽系统 Node/Python）

```text
[SETUP] Isolated tmp=C:\Users\蓝槑啵啵\AppData\Local\Temp\dsh-stage37-b233358a port1=58553 port2=58554
--- SCENARIO 1: Full portable install (PATH-isolated) ---
[1/6] Node.js : v24.22.1 (D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\node.exe)
[1/6] Python  : D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\python\python.exe (frida 17.32.1) -> Native WPS AI panel hook available
[2/6] Legacy WPS add-in sidebar skipped (default; pass --with-addins if needed).
[3/6] Created config from template: ...\config1.json
[4/6] Starting local gateway at http://127.0.0.1:58553...
      Gateway started and healthy at http://127.0.0.1:58553
[5/6] Created Startup shortcut: ...\Startup1\DSH-WPS-Local-AI.lnk
  Mode        : Full (Native WPS AI Panel + MCP)
  "command": "D:\\AI agent\\WPS AI\\dsh-wps-local-ai\\runtime\\node.exe",
  "args": ["D:\\AI agent\\WPS AI\\dsh-wps-local-ai\\mcp\\wps-ai-mcp.mjs"],
  "env": { "WPS_AI_GATEWAY": "http://127.0.0.1:58553" }
[PASS] Scenario 1 OK: gateway=200 shortcutTarget=C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe args=-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "D:\AI agent\WPS AI\dsh-wps-local-ai\scripts\autostart-launcher.ps1"

--- SCENARIO 2: Missing Python/Frida graceful degradation (PATH-isolated) ---
[1/6] Node.js : v24.22.1 (D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\node.exe)
[WARN] Python/Frida unavailable -> Native WPS AI panel hook skipped; Gateway + MCP mode is ready.
[4/6] Starting local gateway at http://127.0.0.1:58554...
      Gateway started and healthy at http://127.0.0.1:58554
[4/6] Hook watchdog skipped (degraded MCP-only mode).
  Mode        : Degraded (MCP-only; Python/Frida unavailable)
[PASS] Scenario 2 OK: degraded gracefully to MCP-only, gateway=200

--- SCENARIO 3: Full uninstall (PATH-isolated) ---
[1/4] Isolated uninstall (port=58553) -> skipping global hook stop.
[2/4] Stopping local gateway on port 58553...
      Stopped gateway node.exe PID(s): 22616
[3/4] Checking Startup shortcut: ...\Startup1\DSH-WPS-Local-AI.lnk
      Removed Startup shortcut.
[DONE] Uninstall completed. Config preserved at: ...\config1.json
[PASS] Scenario 3 OK: shortcut removed, temp gateway stopped, real config/Startup/WPS untouched.

ALL 3 SCENARIOS PASSED!
```
