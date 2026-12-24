# Stage34 验收记录：守护 WPS 门控与运行时加固（Step 1）

> 验收日期：2026-12-21
> 范围：`hook\hook_watchdog.ps1`、`hook\wps_ai_hook.py`、`gateway\server.mjs`、`hook\status-hook.ps1` 及同步文档

---

## 一、改动文件清单与核心设计变更

1. **`hook\hook_watchdog.ps1`**（严格 ASCII-only）
   - 修复原第 27 行硬编码 `$node` 绝对路径，改为 `Join-Path $root 'runtime\node.exe'`（不存在时回退 `node`）。
   - 新增 `Get-WpsProc` 检测本机存活 `wps.exe`；实现 WPS 门控：
     - 无 `wps.exe` → `mode="idle-no-wps"`，不拉起 `wps_ai_hook.py`，仅在模式切换时记录一次日志，避免 15s 刷屏；
     - 网关保活（`127.0.0.1:8788`）不受门控影响，无 WPS 时依然检测并拉起网关以保障 MCP 可用；
     - 检测到 `wps.exe`（且无 `hook.stop`）→ 切回 `mode="active"` 并按原逻辑确保 runner 存活。
   - `Write-Heartbeat` 扩展写入 `wpsRunning`（布尔）与 `mode`（`"active"` / `"idle-no-wps"`），并在 5s 休眠窗口内复核 `runnerPid` 存活。
   - 修复 PowerShell 5.1 单元素 `CimInstance` 数组在函数返回时被解包导致 `.Count` 为 `$null`、`runnerPid` 恒为 `0` 的根因（所有调用点使用 `@(Get-HookProc)` / `@(Get-WpsProc)` / `@(Get-GatewayProc)` / `@(Get-OtherWatchdog)` 强制数组化）。

2. **`hook\wps_ai_hook.py`**
   - 新增 `--idle-exit-seconds` 参数（默认 `60`，`0` 表示禁用自动退出）。
   - 连续无存活 `wps.exe` 达到 `--idle-exit-seconds` 秒且未触发 `hook.stop` 时，优雅退出（不写 `hook.stop`，不杀 watchdog），在 `hook\hook_runner.exit.log` 写入 `exit reason=idle-no-wps ...`，通过 `cleanup_pid()` 清理 `hook\hook.pid`，并刷新 `hook\selfcheck.json`（无死 PID 残留）。
   - 修复退出后 `atexit` 与循环尾重复写 `exit.log` 覆盖真实退出原因的问题（`_exit_logged` / `exited_by`）。
   - 保留 5s watchdog 心跳保活逻辑不变。
   - 为 `stale_pids` 增加 FIFO 上限 `MAX_STALE_PIDS = 50`，超限时淘汰最早记录。

3. **`gateway\server.mjs`（`/api/hook-status`）**
   - 提前解析 `hook_watchdog.heartbeat`（扩展输出 `runnerPid`、`wpsRunning`、`mode`）并调用 `getWpsPidSet()` 输出 `wpsRunning` / `wpsCount`。
   - 当 `watchdogHeartbeat.alive && watchdogHeartbeat.fresh && watchdogHeartbeat.mode === "idle-no-wps"` 且本机确实无存活 `wps.exe` 时：
     - 返回 `standby: true, mode: "idle-no-wps", watchdog: "running (standby: idle-no-wps)"`；
     - `runnerAlive: false` 视为正常门控待机，不加入 `warnings`；
   - 若本机存在存活 `wps.exe` 而 `runnerAlive: false`，仍保持原有黄色告警逻辑。

4. **`hook\status-hook.ps1`**（严格 ASCII-only）
   - 补齐 `$root = Split-Path -Parent $HookDir` 定义。
   - 提前读取 `wps` 进程与 `hook_watchdog.heartbeat`，识别 `idle-no-wps` 待机态：
     - 待机态下 `hook processes: 0` 输出普通 `[status] standby: mode=idle-no-wps ...`，不输出黄色 `WARNING:`；
     - `watchdog heartbeat` 行补充展示 `mode`、`wpsRunning`、`runnerPid`；
     - 有 `wps.exe` 但无 runner 时仍输出黄色 `WARNING:`。

---

## 二、静态语法与 ASCII 编码校验

验收命令：
```powershell
node --check gateway\server.mjs
python -m py_compile hook\wps_ai_hook.py
# PowerShell Parser::ParseFile + 逐字节 >127 校验 hook\hook_watchdog.ps1 / hook\status-hook.ps1
```

实测结果：
```text
=== 1. node --check gateway/server.mjs ===
node_check_exit=0
=== 2. python py_compile hook\wps_ai_hook.py ===
py_compile_exit=0
=== 3. PowerShell parser & ASCII check ===
hook\hook_watchdog.ps1: parseErrors=0 nonAsciiBytes=0
hook\status-hook.ps1: parseErrors=0 nonAsciiBytes=0
```

---

## 三、功能验收实测结果

### 3.1 场景 A：无 WPS 门控 + 宽限优雅退出 + `stale_pids` 上限

- 启动 `hook\hook_watchdog.ps1 -IntervalSeconds 5`（此时 `wps.exe` 数为 0）：
  - 心跳：`{"pid":20652,"tsUtc":"2026-12-20T23:35:33.1457620Z","runnerPid":0,"wpsRunning":false,"mode":"idle-no-wps","interval":5}`
  - 存活 runner 数：`0`（未拉起）
  - 网关 `/api/health`：`{"ok": true, "product": "dsh-wps-local-ai", "version": "0.1.0"}`（无 WPS 时网关仍被自动拉起并健康）
- 运行 `python hook\wps_ai_hook.py --idle-exit-seconds 5`：
  - `runner_exit_code=0`，约 5.1s 后优雅退出
  - `hook.pid` 已清理（`False`），`hook.stop` 未生成（`False`）
  - `hook_runner.exit.log` 末行：`2026-12-21 07:35:41 exit reason=idle-no-wps (no live wps.exe for 5.1s >= 5s)`
  - `selfcheck.json` 刷新为 `pids: []`，无死 PID 残留
  - watchdog 保持存活，心跳维持 `mode="idle-no-wps", runnerPid=0`
- `/api/hook-status` 关键输出：
  - `standby: true`, `mode: "idle-no-wps"`, `wpsRunning: false`, `runnerAlive: false`, `watchdog: "running (standby: idle-no-wps)"`, `consistency.consistent: true`, `warnings: []`
- `status-hook.ps1` 关键输出（0 告警）：
  ```text
  [status] gateway: UP   (http://127.0.0.1:8788)
  [status] hook processes: 0
  [status] standby: mode=idle-no-wps (no wps.exe running; runner intentionally paused, gateway stays UP for MCP)
  [status] watchdog processes: 1 pids=20652
  [status] watchdog heartbeat: pid=20652 age=1s alive=True mode=idle-no-wps wpsRunning=False runnerPid=0
  [status] last runner exit: 2026-12-21 07:35:41 exit reason=idle-no-wps (no live wps.exe for 5.1s >= 5s)
  ```
- `stale_pids` FIFO 上限隔离单测（临时文件，未触碰正式 `selfcheck.json`）：
  - 注入 65 个死 PID（`100001..100065`）→ `MAX_STALE_PIDS = 50, len = 50, first = 100016, last = 100065`（FIFO 淘汰通过）。

### 3.2 场景 B：有 WPS 自动恢复（`mode=active`）

- 启动 WPS 后 watchdog 自动切回 `active` 并拉起 runner：
  - `hook_watchdog.log`：
    ```text
    2026-12-21 07:39:21 [watchdog] started pid=21784 interval=5s - pid=21784
    2026-12-21 07:39:21 [watchdog] wps.exe detected (count=3) -> mode=active - pid=21784
    2026-12-21 07:39:22 [watchdog] hook runner MISSING -> relaunching wps_ai_hook.py (runner logs: hook_runner.out/err/exit.log) - pid=21784
    2026-12-21 07:39:24 [watchdog] hook runner relaunched pid=20196 - pid=21784
    2026-12-21 07:39:29 [watchdog] gateway relaunched OK - pid=21784
    ```
  - 心跳：`{"pid":21784,"tsUtc":"2026-12-20T23:39:34.8930236Z","runnerPid":20196,"wpsRunning":true,"mode":"active","interval":5}`（`runnerPid=20196` 与存活 runner PID 一致）
  - `/api/hook-status`：`standby: false`, `mode: "active"`, `wpsRunning: true`, `runnerPid: 20196`, `runnerAlive: true`, `attachedWps: [1936, 9144, 9708, 22560, 22568]`, `consistency.consistent: true`, `warnings: []`
  - `status-hook.ps1`：`consistency: OK (selfcheck.pids == attachedWps == 1936,9144,9708,22560,22568)`，0 告警。

### 3.3 场景 C：`hook\start-hook.bat stop` 干净停止且不复活

- 执行 `hook\start-hook.bat stop`：
  ```text
  [stop] signalling watchdog and runner; waiting for serial script.unload/session.detach ...
  [stop] hook processes: 0; watchdog processes: 0; all Frida scripts unloaded serially.
  stop_exit_code=0
  ```
- 等待 8s 后复查：`runnerCount=0 watchdogCount=0 hbExists=False pidExists=False stopExists=False`（未复活）。
- `hook_runner.exit.log` 末行：`2026-12-21 07:39:40 exit reason=graceful stop file: D:\AI agent\WPS AI\dsh-wps-local-ai\hook\hook.stop`。
- 验收全程零 `taskkill`，测试 WPS 窗口通过 `CloseMainWindow()` 优雅关闭，未触碰 WPS 安装目录及 `cowork_ws.jsonl` / `wps_requests.jsonl`。
