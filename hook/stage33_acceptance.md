# stage33 验收记录（2026-12-20 21:05 – 21:55，阶段 10：收官加固 + 交付冻结）

## 一、一句话结论

两个运维盲点闭合（自检按存活进程收敛 + runner/watchdog 互为守护），停止草稿经 `__DIAG13__` 实测判定为**宿主不可拦截**（正式记为已知限制），交付冻结完成：`release\v1.0.0-20261220`（33 文件 + MANIFEST.md）、`verify-after-upgrade.ps1`（VERDICT: OK 28/0/0）、README 终版。12 项验收维持 **11/1**（#8 宿主限制）。

## 二、任务 1：自检按存活进程收敛

| 项 | 结果 | 证据 |
|---|---|---|
| 根因 | `selfchecks` 字典只增不减：detach 死 pid 不删条目 → `pids` 累积 9 个（5 死），`hooks` 被历史命中永远撑成 true | 修复前 `selfcheck.pids=[1084,5108,7608,10648,14816,15168,16796,21208,21888]` |
| 修正 | `attached_pids` 集合 + `pid_alive()`（OpenProcess+GetExitCodeProcess）+ 5s 节拍收敛 + `stalePids` 字段 + attach 前 add（防 load 期上报被剔）+ 优雅停止不记 stale + `hook.pid` 由 runner 自登记 | `hook\wps_ai_hook.py` |
| 一致性校验 | `/api/hook-status` 新增 `consistency{...consistent}`；`attachedWps` 要求 pid 存活 **且** 名为 wps.exe（tasklist 缓存 10s，防 PID 复用：15444/15644 被复用时旧逻辑误判存活）；`status-hook.ps1` 输出 `consistency: OK` 或三类黄色 WARNING | `gateway\server.mjs`、`hook\status-hook.ps1` |
| 实测-收敛 | 重启后 `pids=[7608,14816,15168,21208]` 与存活一致 | `selfcheck.json` |
| 实测-kill | `Stop-Process 7608` → **0.5s** 内 `pids=[14816,15168,21208]`；`/api/hook-status consistent:true warnings:[]` | 本轮 pwsh 输出 |
| 终态 | `pids=[3236,14816,15168]`，`stalePids` 记录 27 个 UI 测试短命 CEF pid | `selfcheck.json` |

## 三、任务 2：watchdog 自愈

**pid=2528 消失归因**：log 末行 `20:54:23 started pid=2528` 无对应 `stopped`；exit.log 无异常退出；Application 事件仅 20:27 一条 `_frida.pyd 0xc0000005`（当时 watchdog 19208 成功拉起 runner）；PowerShell 引擎日志无该 pid 的 Stopped ⇒ **非正常终止（外部 kill / 宿主子进程树回收）**。本轮复现同类：DSH 工具调用的 `start-hook.bat` 子进程树 21:13:37 残留并写 `hook.stop` 使 runner/watchdog 一同退出。

**双保险实现**：
1. watchdog 每 ~5s 写 `hook_watchdog.heartbeat={pid,tsUtc,runnerPid,interval}`（启动即写）；
2. runner 每 5s 检查心跳，**连续两个节拍**判定死亡才拉起（防重复风暴），stop 文件除外；
3. watchdog 单实例守卫 / `status` / `stop` / `start` 全部改以**心跳 pid** 为准（防把命令行含脚本路径的宿主子 shell 误判为 watchdog —— 本轮三次误杀的来源）；
4. 心跳 pid 死 / age>60s → 黄色 WARNING（status + /api/hook-status）；网关剥 BOM；`watchdog="running (heartbeat)"`。

**实测**：

| 实验 | 结果 |
|---|---|
| kill watchdog 18624 | 新 16728，**4.2s**，真实 watchdog 数=1，wps 3→3 |
| kill watchdog 16728 | 新 21396，**6.2s**，wps 3→3 |
| kill watchdog 21396 | 新 15116，**6.1s**，wps 3→3 |
| kill runner 13580 | 新 9636，**11.8s**（<15s） |
| 伪造心跳 pid=999999 / ts=-95s | status 两行黄色；`/api/hook-status watchdog="stopped (heartbeat pid is gone)"` + warnings |
| 恢复真实心跳 | `watchdog heartbeat: pid=… age=2s alive=True` |

`schtasks` 兜底任务**未注册**（需用户明确同意）。

## 四、任务 3：停止草稿（`__DIAG13__`）→ 结论：不可拦截

探针：`buildDiag13Code`（只读：open → push 两片不 finish → click/50ms 轨迹采样 45s → POST `/api/diag13`，工具超时 52s 保持 run 活跃）+ `hook\stage33_diag13_flow.ps1`（chip→card→send→stop→confirm 一键）。

真实「停止确认」轨迹（21:47，原生对话框 pid 14596）：

```text
t=0.29  两片 onAIReply            docLen 1→21
t=0.39  宿主排版完成               docLen 31   prot=3 stop=true
t=4.75  点击「停止」（cowork-stop-btn） docLen 31
t≈5–10  原生「停止确认」弹窗（模态）   docLen 31
t=11.05 点「继续停止」→ stop=false  docLen 31
t=11.64 宿主撤销草稿               docLen 31→1   stream=false
```

网关侧：`13:47:21.738 abort partialLen=0 persisted=null` → `13:47:21.855 socket-close`。
判定：点「继续停止」后 ≈0.6s 文档归零，期间 **无任何 `onAIReplyFinished` 经过 JS 侧**；对照 DIAG12（我方调用 `aborted:true` → 保留）。⇒ 宿主在原生层撤销草稿、不调 SDK 回调，**无可拦截点**：拦截器只能在点「停止」瞬间 finish，但前端随即先关 WS；`persistPartial`+30s COM 兜底在 `prot=3` 期写入失败（`document is protected`）。**记为已知限制；默认 `native` 不变。** 证据：`hook\stage33_diag13.jsonl`、`C:\Users\Public\stage33_d13_*.png`。

## 五、任务 4：交付冻结

- `release\v1.0.0-20261220\`：33 文件 / 8293 行（gateway 14、mcp 2、hook 15、README、package.json），`MANIFEST.md`（清单 + 16 hook 点表 + WPS 12.1.0.30323 + 升级必做）。
- `hook\verify-after-upgrade.ps1` + `verify_after_upgrade_pe.py`（只读，不注入）：P0 导出 / P1·P2b·P2c RVA 可执行段 / P2a×5 mangled / libcef 4 导出（RVA 移动提示）/ ucrtbase!malloc + 7 端点 + WS 握手 + 实时状态 → **OK 28 / RETEST 0 / FAIL 0，VERDICT: OK**，报告 `%TEMP%\dsh-verify-after-upgrade.json`。
- README 终版：能力边界 / 启停 / 排障（consistency、heartbeat 两行）/ 已知限制（#8、DIAG13 结论、P2 hits=0、停止确认框、UI 自动化）/ 升级指引 / 约束（PS1/BAT ASCII-only）。
- 桌面文档第二十六章已追加；本文件即 stage33 验收记录。

## 六、验收清单（任务书 §2 逐项）

```text
☑ selfcheck.pids ⊆ attachedWps ⊆ 存活 wps，三者一致；stalePids 可查
☑ kill 一个 wps 子进程后，selfcheck 在下一轮询内收敛（0.5s）
☑ /api/hook-status 在三者不一致时输出黄色 WARNING（伪造死 pid 验证）
☑ watchdog 被 kill 后 15s 内自动恢复（4.2/6.2/6.1s）；连续 3 次 WPS 不崩（3→3）
☑ watchdog 心跳 >60s 时 status 有黄色告警（伪造 ts=-95s 验证）
☑ __DIAG13__ 结论明确：停止草稿 不可拦截（已写入文档 §26.4 与 README §五②）
☑ release/v1.0.0-20261220 快照生成，MANIFEST.md 完整（33 文件 / 8293 行）
☑ verify-after-upgrade.ps1 可运行，输出三态报告（OK 28/0/0）
☑ README 含两条已知限制（#8、停止草稿）与升级指引
☑ 连续 5 轮生成不崩，0xc0000409 不复现（21:05 后 Application Error：wps 0 / python 0）
☑ account / drivekdocscn 污染计数 0（polluted=0 accountPolluted=false）
☑ 12 项验收 11/1 维持（#8 宿主限制）
☑ 现场清理：测试文档不保存关闭、侧栏关闭、WPS 回到首页
```

## 七、现场清理

- 测试文档 `文字文稿1`（DIAG13 内容）已「不保存」关闭；WPS 回到首页；历史侧栏未打开。
- 运行态：gateway 200 / runner 存活 / watchdog 心跳新鲜 / `start-hook.bat status` 无黄色告警（`consistency: OK`）。
- 隔离文件：`hook\stage33_diag13.jsonl`（停止轨迹，独立于 `cowork_ws.jsonl`——DIAG13 期间该会话走 `stage33_diag13.jsonl`，正式日志仅含 `abort`/`socket-close` 记录）。

## 八、新增 / 改动文件

新增：`hook\verify-after-upgrade.ps1`、`hook\verify_after_upgrade_pe.py`、`hook\stage33_diag13_flow.ps1`、`hook\stage33_acceptance.md`、`release\v1.0.0-20261220\**`。
改动：`hook\wps_ai_hook.py`、`hook\hook_watchdog.ps1`、`hook\status-hook.ps1`、`hook\stop-hook.ps1`、`hook\start-hook.bat`、`gateway\server.mjs`、`gateway\cowork-bridge.mjs`、`README.md`、桌面文档（第二十六章）。
