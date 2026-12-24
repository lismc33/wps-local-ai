# Stage 41 验收记录 — v1.1.0 全量回归验证与冻结发布

> 日期：2026-12-21  
> 版本：`v1.1.0`（冻结目录：`release\v1.1.0-20261221\`）  
> 目标宿主：WPS Office `12.1.0.30323`（安装目录零修改）  
> 结论：**全部通过，签收发布 v1.1.0**

---

## 一、升级验证三态报告（`verify-after-upgrade.ps1`）与实时状态

### 1.1 `verify-after-upgrade.ps1`（新增 `/api/config`、`/api/ui/settings-overlay.js` 与待机态识别）

- 命令：`powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1`（隔离日志环境变量，零污染正式日志）
- 结果：**`SUMMARY: OK=29  RETEST=0  FAIL=0`**，**`VERDICT: OK`**（退出码 `0`）
- 覆盖项：
  - 静态 PE 校验（16 项全 `OK`）：`P0.getDomainUrl` (`0x2fcbf0`)、`P1.kbasewebapi+0x442f0`、`P2a` 5 导出、`P2` 2 遥测导出、`P2b` (`0x76cb0`)、`P2c` (`0x33d40`)、`V8` 4 导出、`ucrtbase!malloc` (`0xc670`)，`WPS FileVersion=12.1.0.30323 match=True`；
  - 网关与协议端点（9 项全 `OK`）：`gw.health`、`gw.models`、`gw.config` (`/api/config`)、`gw.settings-overlay` (`/api/ui/settings-overlay.js`)、`ep.encryption/info`、`ep.sessions/list`、`ep.history/list`、`ep.sessions/create`、`gw.hook-status`；
  - WebSocket 握手（1 项 `OK`）：`ws.cowork-handshake` (`HTTP 101 + Sec-WebSocket-Accept`)；
  - 运行态检查（3 项全 `OK`）：`live.runner` (`standby (mode=idle-no-wps, no wps.exe running)`)、`live.warnings` (`none (standby)`)、`live.watchdog` (`running (standby: idle-no-wps)`)。

### 1.2 `hook\status-hook.ps1` 污染与一致性状态

- 网关：`UP (http://127.0.0.1:8788)`
- 门控待机：`standby: mode=idle-no-wps (no wps.exe running; runner intentionally paused, gateway stays UP for MCP)`
- Watchdog 心跳：`alive=True mode=idle-no-wps wpsRunning=False runnerPid=0`
- 污染计数：`P0 hits: 330   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0   P2 blocked: 1`（**零污染**）
- 自检状态：`selfcheck: 6 hook points OK, 0 not hit (pid=9340,22168, at=2026-12-21T12:11:36, shim=True)`
- 一致性说明：验收时本机未打开 `wps.exe`（`running WPS=0`），`selfcheck.json` 保留上次实机运行（12:11:36）的旧 PID `9340,22168`，因此 `status-hook.ps1` 提示旧 PID 告警属于预期待机行为；下次启动 WPS 后 runner 自动重新挂接并按存活 PID 收敛。

---

## 二、全量静态检查、ASCII 校验与 8 套件隔离回归矩阵

### 2.1 静态语法与编码校验（100% PASS）

| 类别 | 校验命令 / 范围 | 结果 |
|---|---|---|
| JS/MJS 语法 (`runtime\node.exe --check`) | 16 个核心文件（`server.mjs`、`ai-encryption.mjs`、`conversation-store.mjs`、`cowork-bridge.mjs`、`cowork-passthrough.mjs`、`docx-writer.mjs`、`et-bridge.mjs`、`wpp-bridge.mjs`、`pdf-bridge.mjs`、`helper-client.mjs`、`history-store.mjs`、`model-client.mjs`、`settings-overlay.js`、`mcp\wps-ai-mcp.mjs`、`hook\stage24_rewrite.js`、`hook\stage31_network.js`）+ `stage32_stream_selftest.mjs` | **17/17 PASS** (`nodeFail=0`) |
| Python 编译 (`runtime\python\python.exe -m py_compile`) | `hook\wps_ai_hook.py`、`hook\verify_after_upgrade_pe.py`、`hook\status_tool_result.py` | **3/3 PASS** (`pyFail=0`) |
| PowerShell 语法解析 + 严格 ASCII-only (`nonAsciiBytes=0`) | `install.bat`、`hook\start-hook.bat`、`hook\hook_watchdog.ps1`、`hook\status-hook.ps1`、`hook\stop-hook.ps1`、`hook\verify-after-upgrade.ps1`、`scripts\setup-portable.ps1`、`scripts\autostart-launcher.ps1`、`scripts\stage37_install_selftest.ps1` | **9/9 PASS** (`nonAsciiBytes=0, parseErrors=0`) |

### 2.2 全量隔离回归自测套件（8/8 PASS）

| # | 自测脚本 | 验证覆盖 | 结果 | 备注 |
|---|---|---|---|---|
| 1 | `gateway\stage29_history_selftest.mjs` | 历史会话 CRUD、分页收敛、加密体、Cookie 脱敏、重启持久化 | **PASS (26/26)** | 独立临时端口与历史文件 |
| 2 | `gateway\stage32_stream_selftest.mjs` | `callModel(onDelta)` SSE 流式回调 + `streamHtmlChunk` 4 步长边界 | **PASS (4/4 步长 + SSE)** | 原脚本直连 `config.json` 本地 `127.0.0.1:3065`（未启动导致 `ECONNREFUSED`），已修复为默认内置 Mock OpenAI SSE 服务实现完全隔离（保留 `DSH_STAGE32_LIVE=1` 选项） |
| 3 | `gateway\stage35_config_selftest.mjs` | `/api/config` 脱敏/校验/原子热重载、`/api/config/test`、`/api/ui/settings-overlay.js` | **PASS (8/8)** | 零明文密钥 |
| 4 | `mcp\stage36_mcp_selftest.mjs` | MCP v0.2.0 15 工具、离线友好错误、实 WPS 文档读写与 PDF 导出、stdout 纯净 | **PASS (6/6)** | 导出 PDF 57,202 bytes (`%PDF-`) |
| 5 | `scripts\stage37_install_selftest.ps1` | PATH 隔离便携安装、缺 Python/Frida 自动降级 MCP-only、完整卸载 | **PASS (3/3 场景)** | 首次与 stage36 并发运行触发 WPS PID 变化断言，顺序独立复跑 3/3 全通过 |
| 6 | `gateway\stage38_excel_selftest.mjs` | Excel 表格 AI（写公式/修公式/解释/图表洞察/条件格式/降级） | **PASS (7/7)** | 隔离网关 + Mock 上游 |
| 7 | `gateway\stage39_ppt_selftest.mjs` | PPT 演示 AI（大纲/异步任务/风格/V5 加密校对/compose SSE/降级） | **PASS (8/8)** | 隔离网关 + Mock 上游 |
| 8 | `gateway\stage40_pdf_selftest.mjs` | PDF AI（伴读/推荐问题/总结/划词翻译/智能检索/V5 加密/云端降级） | **PASS (8/8)** | 隔离网关 + Mock 上游 |

---

## 三、`release\v1.1.0-20261221\` 冻结包与安全脱敏审计

- **文件总数**：56 个核心交付文件 + `MANIFEST.md` = **57 个文件**
- **交付体积**：**15,721 行 / 811,796 字节**（约 792.8 KB，不含 `MANIFEST.md`）
- **安全脱敏扫描结果**：
  - 违禁文件（`config.json`、`lingxi-credential.json`、`.cache\*`、`*.log`、`*.jsonl`、`hook.pid`、`selfcheck.json`、`hook_watchdog.heartbeat`）：**`0` 个**
  - 真实 `sk-` API Key 匹配（排除测试占位符）：**`0` 处**
  - 真实 `wps_sid=` Cookie 匹配（排除测试占位符）：**`0` 处**

---

## 四、本阶段同步更新的文档与配置清单

1. `package.json`：版本升级至 `1.1.0`，同步方案 A 描述与 16 个核心 JS/MJS 的 `scripts.check`；
2. `hook\verify-after-upgrade.ps1`：新增 `/api/config` 与 `/api/ui/settings-overlay.js` 端点检查及 `standby`（`idle-no-wps`）待机态识别，保持严格 ASCII-only；
3. `gateway\stage32_stream_selftest.mjs`：改为默认内置隔离 Mock OpenAI SSE 服务，不再依赖外部模型端口或正式 `config.json`；
4. `README.md`：升级至 **v1.1.0**，指向 `release\v1.1.0-20261221\MANIFEST.md` 与 `hook\stage41_release_v1.1.0_acceptance.md`；
5. `docs\WPS_AI模型接管_方案A_完整文档.md`：头部冻结版本与 §0 一页速览同步至 v1.1.0 最新能力与关键数字；
6. `release\v1.1.0-20261221\MANIFEST.md`：完整冻结清单、Step 1~6 升级摘要、Hook 点与前端 Webpack 模块号速查表；
7. `hook\stage41_release_v1.1.0_acceptance.md`：本收官验收报告。

---

## 五、遗留项与后续 v1.2 建议

1. **实机点选复核**：Excel（stage38）与 PDF（stage40）已完成全量隔离自测闭环，后续在真实 WPS 表格 / PDF 窗口内点选复核一次实机渲染即可补齐与 PPT（stage39）同等的真机截图证据。
2. **待机态 `selfcheck.json` 提示优化（v1.2 可选）**：当 `status-hook.ps1` 与 `/api/hook-status` 处于 `mode=idle-no-wps` 待机态（`running WPS=0`）时，可将上次会话残留的 `selfcheck.pids` 降级为灰字信息而非黄色 `consistency` 告警，避免用户误判。
3. **已知宿主限制（长期保留）**：#8 消息复制（cowork 模式无入口；v1.1.1 已通过右上角设置浮层「复制本次结果」按钮缓解）及官方「停止确认」撤销未完成草稿（DIAG13 实证不可拦截）。

---

## 六、v1.1.1 补丁复核记录（2026-12-21）

### 6.1 补丁范围
1. **`hook\hook_watchdog.ps1`（单实例 PID 复用防误判）**：`Get-OtherWatchdog` 在校验 `$hb.pid` 存活基础上，增加 `Get-CimInstance Win32_Process -Filter "ProcessId=$hbPid"` 且 `CommandLine -like '*hook_watchdog.ps1*'` 校验；若旧心跳 PID 被无关进程（如 `conhost.exe`/`cmd.exe`）复用，视为旧心跳失效，允许当前 watchdog 接管并覆盖心跳。
2. **`gateway\server.mjs`（`/api/hook-status`）与 `hook\status-hook.ps1`（待机态 selfcheck 降级）**：当处于正常门控待机态（`isStandby === true`，即心跳健康、`mode === "idle-no-wps"` 且本机无存活 `wps.exe`）时，历史 `selfcheck.json` 残留 `pids` 不再触发黄色 `consistency` WARNING（`warnings: []`），`status-hook.ps1` 输出普通信息行 `[status] consistency: standby (no wps.exe running; will converge on next WPS launch)`；本机存在存活 `wps.exe` 时保持原有严格黄色告警逻辑不变。
3. **浮层「复制本次结果」按钮（缓解 Word cowork #8）**：
   - `gateway\server.mjs` + `gateway\cowork-bridge.mjs`：维护轻量内存最近纯文本回复 `{ text, at, source }`（空时回退读取 `history-store.mjs` 最近一条 `assistant` 消息，绝不含 key/cookie），新增只读 CORS 端点 `GET /api/last-reply`；
   - `gateway\settings-overlay.js`：右上角紧凑胶囊条新增一键「复制」按钮、展开浮层顶部新增醒目「复制本次结果」按钮，优先 `navigator.clipboard.writeText` 并回退 `textarea + execCommand('copy')`，即时反馈「已复制（N 字）」或「暂无可复制结果」。

### 6.2 校验与隔离验收结果
- **静态语法校验**：`runtime\node.exe --check gateway\server.mjs gateway\cowork-bridge.mjs gateway\settings-overlay.js gateway\stage35_config_selftest.mjs` → **4/4 PASS**。
- **PowerShell 语法与 ASCII-only 校验**：
  - `hook\hook_watchdog.ps1`：`parseErrors=0, nonAsciiBytes=0`
  - `hook\status-hook.ps1`：`parseErrors=0, nonAsciiBytes=0`
- **隔离功能验证**：
  - `Get-OtherWatchdog` PID 复用验证：构造临时心跳指向无关存活进程 `cmd.exe`（`dummyPid=15172`），返回 `GetOtherWatchdogCount=0`（不再误判退出）。
  - 待机态 selfcheck 降级验证：隔离网关（`DSH_TEST_WPS_PIDS=""`）+ 历史死 PID `999991` 的 `selfcheck.json` → `/api/hook-status` 返回 `standby=True, warnings=[], consistency.consistent=True, consistency.standby=True`；`status-hook.ps1` 输出 `[status] consistency: standby (no wps.exe running; will converge on next WPS launch)` 且零 `WARNING`；真实存在存活 `wps.exe` 时仍严格输出 `[status] WARNING: consistency: selfcheck.pids has dead pid(s) 999991 ...`。
  - `gateway\stage35_config_selftest.mjs`：**PASS (9/9)**，新增用例 9 验证 `GET /api/last-reply` 空态 `hasReply=false` 及本地生成后返回一致文本（`hasReply=true, len=21, source=v1-chat`）。
- **升级验证复跑**：`powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1` → **`SUMMARY: OK=30  RETEST=0  FAIL=0`**，**`VERDICT: OK`**。
- **冻结包同步与脱敏复核**：已同步更新后的文件至 `release\v1.1.0-20261221\` 并刷新 `MANIFEST.md` 行数/字节数与 v1.1.1 补丁说明，复核 `0` 违禁文件、`0` 真实密钥、`0` Cookie。
