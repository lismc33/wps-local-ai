# Stage 56 验收报告：一键安装、装完即用、公开仓库文档与敏感扫描

- **项目版本**：`v1.2.5`
- **日期**：`2026-12-24`
- **执行目标**：实查并落地三个核心交付问题（Q1 一键安装 / Q2 装完即用 / Q3 公开仓库使用说明与脱敏），不扩展新功能。

---

## 一、三问直接结论

| 问题 | 实查前结论 | 本轮落地后结论 | 剩余前提 / 边界说明 |
|---|---|---|---|
| **Q1 能不能一键安装？** | **不能**（仅有零散脚本：`scripts\setup-portable.ps1` 只配环境变量、`hook\start-hook.bat` 只启停服务、`scripts\install-wps-addins.ps1` 已废弃；缺少统一预检、配置初始化、自启注册、首次配置引导和卸载入口）。 | **能**（新增单一入口 `scripts\install.cmd` → `scripts\install.ps1`；支持预检、零 npm 依赖校验、从模板初始化 `gateway\config.json` 并收紧 ACL、启动网关与 Hook/Watchdog、未配 Key 时自动打开配置页、注册用户态开机自启、运行 `hook\verify-after-upgrade.ps1`、幂等重跑、`scripts\install.cmd -Uninstall` 回退）。 | 需本机已安装 Node.js >= 20（或仓库自带 `runtime\node.exe`）；原生 WPS AI 面板接管需 Python 3.11+ 与 `frida`、`pefile`（缺失时降级为 Gateway + MCP 模式并给出精确安装命令）。 |
| **Q2 装完并配好后，之后打开 WPS 能否直接用、不用再管？** | **部分可以，但存在断点**（`scripts\autostart-launcher.ps1` 已存在，但无自动注册入口，且 `gateway\config.json` 权限继承父目录、未收紧为仅当前用户）。 | **可以**（`scripts\install.cmd` 自动在当前用户启动文件夹注册 `WPS-Local-AI.lnk` 指向 `scripts\autostart-launcher.ps1`，免管理员权限；开机登录后静默拉起本地网关 + Hook Runner + Watchdog；Watchdog 周期性监测 WPS 进程与健康状态并自动重挂载/恢复；`gateway\config.json` 权限收紧为仅当前用户 + `SYSTEM`）。 | **唯一需手动介入的场景**：WPS Office 大版本升级后若 DLL 导出/RVA 变化，需运行一次 `powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1` 确认 `VERDICT: OK`（已在 `README.md` 醒目章节说明）。 |
| **Q3 公开仓库是否有明确的使用教程与介绍说明？** | **不完整且存在敏感路径泄漏**（旧 README 偏工程背景、缺少首屏一键安装/配置入口位置/卸载说明，且公开仓库历史文件包含个人绝对路径 `C:\Users\...` / `D:\AI agent\...`、缺少 `LICENSE` 与 `docs\INSTALL.md`）。 | **有且已全量脱敏**（重写公开仓库 `README.md` 并新增 `docs\INSTALL.md`、`LICENSE`，更新 `docs\CHANGELOG.md`；Q3 清单 15 项全部覆盖；公开仓库已跟踪文件敏感扫描 0 命中）。 | 无 |

---

## 二、实查清单（改动前现状）

### 2.1 安装脚本与前置条件实查
1. `scripts\` 与 `hook\` 原有脚本：
   - `scripts\setup-portable.ps1`：旧便携环境配置脚本，仅用于部分路径准备，非完整安装器。
   - `scripts\install-wps-addins.ps1`：已标记 `DEPRECATED`（早期外挂插件方案）。
   - `scripts\open-model-settings.cmd`：打开 `http://127.0.0.1:8788/api/ui/config`。
   - `scripts\autostart-launcher.ps1`：静默拉起 `hook\start-hook.bat start`，但此前无自动注册为开机启动项的脚本。
   - `hook\start-hook.bat`：提供 `start | stop | status` 管理网关、Frida Runner 与 Watchdog。
   - `hook\verify-after-upgrade.ps1`：校验 WPS PE 导出/RVA、网关接口、WebSocket 握手、Runner 与 Watchdog 一致性并输出 `VERDICT`。
2. 新用户前置条件：
   - Node.js >= 20（项目为纯 ESM + Node 内置模块，零第三方 npm 依赖，无需 `npm install`）。
   - PowerShell 5.1+（通过 `.cmd` 包装传入 `-ExecutionPolicy Bypass`，免去用户手动改执行策略）。
   - 权限：普通用户即可，**不需要管理员权限**。
   - WPS Office：已实测基线 `12.1.0.30323`。
   - Python 3.11+ + `frida` + `pefile`（仅原生 AI 面板接管需要；缺失时自动降级为 Gateway + MCP 模式）。
   - 端口 `8788`（仅监听 `127.0.0.1`）。
   - 首次 `gateway\config.json` 不存在时，应由 `gateway\config.example.json` 初始化，且不应覆盖已有配置。

### 2.2 自启动、配置安全与恢复机制实查
- **拉起机制**：`hook\start-hook.bat start` 启动本地网关（`gateway\server.mjs`）、Frida Hook Runner（`hook\wps_ai_hook.py`）与 Watchdog（`hook\wps_attach_guard.py`）。Watchdog 持续轮询 WPS 进程与 Runner 存活，WPS 新启动或 Runner 异常退出时自动拉起并重新 attach。
- **自启动方式选型**：选用当前用户启动文件夹快捷方式（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\WPS-Local-AI.lnk`），而非管理员计划任务。理由：普通用户免 UAC/管理员权限即可注册与卸载，登录后在当前用户桌面会话下运行，与 WPS 同权限等级，Frida attach 不会出现跨会话/提权不匹配问题。
- **配置与权限**：`gateway\config.json` 含上游 `apiKey`，已被 `.gitignore` 忽略；改动前继承父目录 ACL，本轮通过 `icacls /inheritance:r` 收紧为仅当前用户与 `NT AUTHORITY\SYSTEM` 可完全控制。
- **WPS 升级后**：`verify-after-upgrade.ps1` 不在每次开机时自动阻断运行，升级后按 README 指引手动跑一次即可验证全部 32 项。

### 2.3 公开仓库实查（改动前）
- 原 `README.md` 缺少面向终端用户的首屏一键安装指令、设置入口位置说明、自检预期输出与卸载步骤。
- 原公开仓库缺少根目录 `LICENSE` 与 `docs\INSTALL.md`。
- 扫描发现部分历史文档与脚本注释中残留个人绝对路径（`C:\Users\<user>`、`D:\AI agent\...`），本轮已全部替换为占位符路径；`gateway\config.json`、`*.log`、`*.bak*`、`.cache/`、`stage55_shots` 等均未被跟踪。

---

## 三、本轮改动清单

1. **一键安装与卸载（Q1 + Q2）**
   - 新增 `scripts\install.cmd`（ASCII-only + CRLF）：单一双击/命令行入口，自动 `-ExecutionPolicy Bypass` 调用 `scripts\install.ps1`。
   - 新增 `scripts\install.ps1`（ASCII-only + CRLF）：
     - `[1/7]` 环境预检（PowerShell、Node.js、Python/Frida、WPS 版本与进程、端口占用），逐项打印 `[OK]/[WARN]/[FAIL]` 与修复提示；
     - `[2/7]` 依赖检查（零 npm 依赖确认，若未来存在 `dependencies` 则按需 `npm install`）；
     - `[3/7]` 从 `gateway\config.example.json` 初始化 `gateway\config.json`（已存在则保留，幂等）并收紧 ACL 为仅当前用户 + `SYSTEM`；
     - `[4/7]` 复用 `hook\start-hook.bat start` 启动网关与 Hook/Watchdog（隔离端口模式下自动隔离启动，不干扰宿主机生产实例）；
     - `[5/7]` 检测 API Key 是否已配置，未配置时自动打开 `http://127.0.0.1:<port>/api/ui/config` 并打印配置入口提示；
     - `[6/7]` 注册当前用户启动文件夹快捷方式 `WPS-Local-AI.lnk` → `scripts\autostart-launcher.ps1`；
     - `[7/7]` 运行 `hook\verify-after-upgrade.ps1` 并输出 `VERDICT`；
     - 支持 `-Uninstall`：停止服务、移除启动快捷方式、保留 `gateway\config.json` 并提示手动删除路径。
   - 更新 `scripts\autostart-launcher.ps1`（备份 `.bak-dsh56`）：增强空参数安全处理与日志输出，确保后台静默拉起稳定。
2. **公开仓库文档与脱敏（Q3）**
   - 重写 `README.md`，完整覆盖 Q3 清单 15 项（是什么、能做什么、系统要求、一键安装、首次配置 API Key 及面板入口位置、自检命令与预期输出、日常使用、MCP 配置示例、WPS 升级后处理、FAQ 链接、卸载/回退、安全与隐私、目录结构、许可证）。
   - 新增 `docs\INSTALL.md` 与 `LICENSE`（MIT），更新 `docs\CHANGELOG.md`（新增 Stage 56 记录）。
   - 清理公开仓库历史文档与脚本中的个人绝对路径，统一使用 `<REPO_ROOT>` / `<USER_HOME>` 等占位符。

---

## 四、实测验收证据（原文摘录，个人路径已脱敏）

### 4.1 干净临时克隆一键安装 + 幂等重跑 + 卸载（隔离端口 `49307`）
- 测试条件：从公开仓库 `git clone` 到临时目录，隔离 `DSH_GATEWAY_CONFIG`、`GATEWAY_PORT=49307`、`DSH_AUTOSTART_DIR`（临时 Startup 目录）。
- 首次执行 `scripts\install.cmd -NoBrowser -NonInteractive -NoVerify`：
  ```text
  ==================================================
   WPS Local AI - One-Click Installer (v1.2.5)
  ==================================================
  --- [1/7] Environment Preflight ---
  [OK]   PowerShell : 5.1.19041.6456 (ExecutionPolicy bypassed by install.cmd)
  [OK]   Node.js    : v24.22.1
  [WARN] Python/Frida: not found -> native WPS AI panel hook will be skipped (Gateway + MCP mode still works).
  [OK]   WPS Office : 12.1.0.30323 (tested baseline, running=2)
  [OK]   Port 49307  : available
  --- [2/7] Dependencies ---
  [OK]   Dependencies: zero npm dependencies (no npm install required).
  --- [3/7] Config Initialization & Permissions ---
  [OK]   Config     : created from template at <TEMP_DIR>\isolated-config.json
  [OK]   Config ACL : restricted to current user + SYSTEM (removed Users/Authenticated Users).
  --- [4/7] Start Gateway & Hook ---
  [OK]   Gateway    : UP at http://127.0.0.1:49307
  --- [5/7] Model / API Key Configuration ---
  [WARN] API Key    : not configured yet.
  --- [6/7] Autostart Registration ---
  [OK]   Autostart  : registered user Startup shortcut (no admin required): <TEMP_DIR>\Startup\WPS-Local-AI.lnk
  [OK] WPS Local AI install finished.
  CLEAN_RUN1_EXIT=0
  ```
- 写入哨兵密钥后第二次重复执行（幂等验证）：
  ```text
  [OK]   Port 49307  : already served by wps-local-ai gateway (will reuse)
  [OK]   Config     : preserved existing file at <TEMP_DIR>\isolated-config.json (idempotent)
  [OK]   API Key    : configured (sk-***1234)
  CLEAN_RUN2_EXIT=0
  SENTINEL_PRESERVED=True
  SHORTCUT_EXISTS=True
  ```
- 执行 `scripts\install.cmd -Uninstall`：
  ```text
  [2/4] Stopping local gateway on port 49307...
        [OK] Stopped gateway PID(s): 16764
  [3/4] Removing Startup shortcut: <TEMP_DIR>\Startup\WPS-Local-AI.lnk
        [OK] Startup shortcut removed.
  [OK] Uninstall completed. Config preserved at: <TEMP_DIR>\isolated-config.json
  CLEAN_UNINSTALL_EXIT=0
  SHORTCUT_REMOVED=True
  CONFIG_PRESERVED_AFTER_UNINSTALL=True
  ```

### 4.2 自启动注册原文与「全停 → 仅触发自启入口 → 完整恢复」实测
- 已注册的用户启动文件夹快捷方式（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\WPS-Local-AI.lnk`）：
  ```text
  LnkExists=True
  TargetPath=C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe
  Arguments=-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "<REPO_ROOT>\scripts\autostart-launcher.ps1"
  WorkingDirectory=<REPO_ROOT>
  ```
- `gateway\config.json` ACL 收紧结果（`icacls`）：
  ```text
  <REPO_ROOT>\gateway\config.json NT AUTHORITY\SYSTEM:(F)
                                   <HOST>\<CURRENT_USER>:(F)
  ```
- 停止全部服务后状态：
  ```text
  [status] gateway processes: 0
  [status] hook processes: 0
  [status] watchdog processes: 0
  ```
- 仅触发上述 Startup 快捷方式目标后的 `hook\start-hook.bat status`（0 黄色告警）：
  ```text
  [status] gateway: UP   (http://127.0.0.1:8788)
  [status] gateway processes: 20752
  [status] hook processes: 1 pids=1676
  [status] watchdog processes: 1 pids=23232
  [status] watchdog heartbeat: pid=23232 age=3s alive=True mode=active wpsRunning=True runnerPid=1676
  [status] attached WPS: 3128:stage24_rewrite_3128.log, 12812:stage24_rewrite_12812.log
  [status] selfcheck: 5 hook points OK, 0 not hit (pid=3128,12812, shim=True, stalePids=)
  [status] consistency: OK (selfcheck.pids == attachedWps == 3128,12812)
  ```
- 紧接着执行 `hook\verify-after-upgrade.ps1`：
  ```text
  === SUMMARY: OK=32  RETEST=0  FAIL=0 ===
  VERDICT: OK
  VERIFY_EXIT=0
  ```

### 4.3 回归测试结果
- `npm run check`：`NPM_CHECK_EXIT=0`
- `node gateway\stage35_config_selftest.mjs`：`ALL STAGE35 CONFIG SELFTESTS PASSED (9/9)`，`EXIT=0`
- `node gateway\stage43_shim_selftest.mjs`：`ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED`，`EXIT=0`
- `node mcp\stage36_mcp_selftest.mjs`：`ALL CHECKS PASSED!`，`EXIT=0`
- `hook\verify-after-upgrade.ps1`：`SUMMARY: OK=32 RETEST=0 FAIL=0`，`VERDICT: OK`，`EXIT=0`
- `hook\start-hook.bat status`：0 黄色告警

### 4.4 公开仓库敏感扫描结果
- 扫描范围：`git ls-files` 全部已跟踪文件（含本轮新增 `LICENSE`、`docs/INSTALL.md`、`scripts/install.cmd`、`scripts/install.ps1`、`hook/stage56_acceptance.md`）。
- 文件名黑名单检查（`config.json`、`*.log`、`*.bak*`、`.cache`、`stage55_shots`、私有提示词）：**0 命中**。
- 内容正则检查（非占位符 `C:\Users\...`、`D:\AI agent\...`、真实 `sk-...` 密钥、真实 `wps_sid`）：**0 命中**。

---

## 五、回退与卸载步骤
1. 一键卸载（停止服务并移除开机自启快捷方式，保留配置）：
   ```cmd
   scripts\install.cmd -Uninstall
   ```
2. 若需完全清除本地 API Key 与日志，手动删除 `gateway\config.json` 与 `hook\*.log`。
3. 若需恢复本轮修改前的 `scripts\autostart-launcher.ps1`，从 `scripts\autostart-launcher.ps1.bak-dsh56` 还原即可。
