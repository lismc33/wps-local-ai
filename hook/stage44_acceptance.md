# Stage 44（阶段 42-C1）多进程挂接扩展、B 类白名单修复与只读原生诊断验收

- **日期**：2026-12-22
- **范围**：
  1. 挂接目标从仅 `wps.exe` 扩展至 `{wps.exe, et.exe, wpspdf.exe, wpp.exe}`（覆盖 runner / watchdog / start-hook / status-hook / gateway `/api/hook-status`）；
  2. 修复 42-B 实机暴露的 B 类 Webview shim 白名单缺口（`etEntShim` 放宽至 `https://<sub.>.local.wps.cn` 覆盖 `et.local.wps.cn`；`pdfMainShim` 与设置浮层白名单补齐 `kpubaigcbox` 及其 pool 路径）；
  3. 新增只读原生诊断探针 `[ENT DIAG2]`（`ksolite!getDomainFromUrl`、`Qt5NetworkKso!QNetworkAccessManager::post`、`kcopilotentrylite.dll` 导出；零返回值/参数/URL 修改）；
  4. 实机 4 入口复测并给出 42-C2 最小修改定论。
- **硬约束遵守**：不改 WPS 安装目录；不动 hosts / 证书 / 系统代理；不读不传 `wps_sid` / Cookie；不 `taskkill`；一 PID 一 Frida session；未修改任何原生返回值 / 参数 / URL；所有改动文件已备份 `.bak-dsh44`。

---

## 1. 改动清单（均已备份 `*.bak-dsh44`）

| 文件 | 改动摘要 | 备份 |
|---|---|---|
| `hook\wps_ai_hook.py` | 新增 `TARGETS = {'wps.exe', 'et.exe', 'wpspdf.exe', 'wpp.exe'}`，`wps_pids()` 按小写集合枚举；`write_selfcheck()` 合并逻辑兼容跨进程 `n/a`/`True`/`'diag'`/`'off'` 混合且任一 PID 为 `False` 仍标失败告警；新增 `--ent-diag2` / `DSH_ENT_DIAG2=1`（或随 `DSH_ENT_DIAG=1` 同步启用）；同步启动/等待/退出文案。 | `hook\wps_ai_hook.py.bak-dsh44` |
| `hook\hook_watchdog.ps1` | `Get-WpsProc` 改为 `@(Get-Process -Name 'wps','et','wpspdf','wpp' -ErrorAction SilentlyContinue)`；同步日志文案；保持 ASCII-only。 | `hook\hook_watchdog.ps1.bak-dsh44` |
| `hook\start-hook.bat` | WPS 进程门控改为循环检测 `wps.exe et.exe wpspdf.exe wpp.exe`；同步提示文案；严格 ASCII-only + CRLF。 | `hook\start-hook.bat.bak-dsh44` |
| `hook\status-hook.ps1` | `$wpsProc` 改为 `@(Get-Process -Name 'wps','et','wpspdf','wpp' -ErrorAction SilentlyContinue)`；同步 standby/selfcheck/consistency 文案；保持 ASCII-only。 | `hook\status-hook.ps1.bak-dsh44` |
| `gateway\server.mjs` | `getWpsPidSet()` 改为一次 `tasklist /FO CSV /NH` 按 `/^"(?:wps\|et\|wpspdf\|wpp)\.exe","(\d+)"/i` 过滤；保留 `DSH_TEST_WPS_PIDS` 覆盖；更新注释。 | `gateway\server.mjs.bak-dsh44` |
| `hook\stage31_network.js` | 1) `etEntShim`：`isEtPage` origin 放宽为 `/^https:\/\/[a-z0-9-]+\.local\.wps\.cn$/i.test(o)`（覆盖 `https://et.local.wps.cn`），path 正则不变；2) `pdfMainShim`（`isPdfPage`、`evalCurrent` 触发条件、`isSettingsWhitelistHref`、`settingsLoader`）全面补齐 `kpubaigcbox/res/dist/(entry\|index).html` 及 pool 路径，同时在设置白名单中放行 `*.local.wps.cn` 的 Excel 页面。 | `hook\stage31_network.js.bak-dsh44` |
| `gateway\stage43_shim_selftest.mjs` | 新增 `https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html` 与 `kpubaigcbox`（含 `pool/win-i386/kpubaigcbox_3.1.0.28075`）的 fetch + XHR 改写、登录态头剥离、`credentials:'omit'` / `withCredentials=false`、`x-client-component` 断言。 | `gateway\stage43_shim_selftest.mjs.bak-dsh44` |
| `hook\stage24_rewrite.js` | 新增 `ENT_DIAG2` 开关与 `installEntDiag2()` 只读探针（`ksolite!getDomainFromUrl`、`Qt5NetworkKso!QNetworkAccessManager::post` + `QNetworkRequest::url` + `QUrl::toString` 安全读取与析构、`kcopilotentrylite.dll` 3 个导出），全部 try/catch 保护；`selfcheck.hooks` 新增 `ent-diag2 probes (stage44, read-only)`（合法态 `'diag'`/`'n/a'`/`'off'`）。 | `hook\stage24_rewrite.js.bak-dsh44` |
| `hook\stage44_acceptance.md` / `hook\stage44_diag_report.md` | 新增阶段 42-C1 验收报告与 4 入口原生链路定论报告。 | 新增文件 |
| `README.md` / `docs\WPS_AI模型接管_方案A_完整文档.md` | 同步多进程挂接目标、`et.local.wps.cn`/`kpubaigcbox` 白名单、stage44 小节与 §6.4 日志索引。 | `*.bak-dsh44` |

---

## 2. 语法校验与隔离自测/回归输出

### 2.1 语法、ASCII 与 CRLF 校验
```text
OK node --check hook\stage24_rewrite.js
OK node --check hook\stage31_network.js
OK node --check gateway\server.mjs
OK node --check gateway\stage43_shim_selftest.mjs
OK py_compile hook\wps_ai_hook.py
PSCheck hook\hook_watchdog.ps1: parseErrors=0 nonAsciiBytes=0
PSCheck hook\status-hook.ps1: parseErrors=0 nonAsciiBytes=0
BATCheck hook\start-hook.bat: nonAsciiBytes=0 lfOnlyLines=0
BAT usage exit=1 (expected 1)
```

### 2.2 全量隔离自测套件
```text
=== RUN gateway\stage43_shim_selftest.mjs ===
[1/7] source extraction OK
[2/7] PDF page fetch rewrite + strip OK
[3/7] PDF page (kpdfaigcbox + kpubaigcbox + pool) fetch & XHR rewrite + strip OK
[4/7] Excel toolbox/conditional (file/personal/et.local.wps.cn) fetch + XHR rewrite OK
[5/7] non-whitelist URLs untouched OK
[6/7] SHIM_ENABLED=false semantic gate OK
[7/7] non-AI page no shim install OK
ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED

=== RUN gateway\stage42_entitlement_selftest.mjs ===
ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub ON phase)
STAGE42-MARKER stub_on_ok upstream_calls=0
STAGE42-MARKER stub_off_ok status=404 (fallback path, stub not hit)
ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)

=== RUN gateway\stage38_excel_selftest.mjs ===
[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!

=== RUN gateway\stage39_ppt_selftest.mjs ===
[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!

=== RUN gateway\stage40_pdf_selftest.mjs ===
ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)
```

---

## 3. 优雅重启与实机 Attach 列表

带 `DSH_ENT_DIAG=1`、`DSH_ENT_DIAG2=1` 优雅重启后运行 `hook\status-hook.ps1`（`et.exe` pid `23888` 与 `wpspdf.exe` pid `23436` 均已挂接）：
```text
[status] gateway: UP   (http://127.0.0.1:8788)
[status] gateway processes: 3820
[status] hook processes: 1 pids=23956
[status] watchdog processes: 1 pids=17736
[status] watchdog heartbeat: pid=17736 age=1s alive=True mode=active wpsRunning=True runnerPid=23956
[status] attached WPS: 23888:stage24_rewrite_23888.log, 1240:stage24_rewrite_1240.log, 1712:stage24_rewrite_1712.log, 5852:stage24_rewrite_5852.log, 10440:stage24_rewrite_10440.log, 16756:stage24_rewrite_16756.log, 24204:stage24_rewrite_24204.log, 25344:stage24_rewrite_25344.log, 23436:stage24_rewrite_23436.log
[status] P0 hits: 350   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0
[status] P2 blocked: 1   P2 polluted: 0
[status] selfcheck: 6 hook points OK, 0 not hit (pid=1240,1712,5852,10440,16756,23436,23888,24204,25344, at=2026-12-22T09:52:26, shim=True, stalePids=17208,7084,20092,18864,22364,20128)
[status] consistency: OK (selfcheck.pids == attachedWps == 1240,1712,5852,10440,16756,23436,23888,24204,25344)
```

---

## 4. 实机 4 入口复测证据（2026-12-22 09:49–09:52）

通过 Win32 真实鼠标输入与全屏截图依次触发 4 入口（完整链路定论见 [`hook\stage44_diag_report.md`](stage44_diag_report.md)）：
1. **PDF · 全文总结**（09:49:00，`wpspdf.exe` pid `23436`）：
   - `[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn`
   - `[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=737 total=1 caller=kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207`
   - 弹窗：仍弹「权益提示」（符合本阶段只读预期）。
2. **PDF · 划选「解释」**（09:49:45，`wpspdf.exe` pid `23436` + CEF `wps.exe` pid `1240`）：
   - `stage24_rewrite_1240.log` V8 probe：`pdfShim` 成功挂载于 `https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html`（`fetch:true, xhr:true, wpsReqId:8510, wpsEncId:6574, loadReqId:3740`），且右上角「本地模型」设置按钮已可见；
   - `stage24_rewrite_23436.log`：`[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn` 紧随 `[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=796 total=3 caller=kcopilotentrylite.DLL+0x26e0f <- ...`；
   - 弹窗：仍弹「权益提示」（符合预期）。
3. **Excel · AI 写公式**（09:52:18，`et.exe` pid `23888`）：
   - `[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn`
   - `[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=772 total=6 caller=kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207`
   - 弹窗：仍弹「权益提示」（符合预期）。
4. **Excel · AI 条件格式**（09:52:25，`et.exe` pid `23888` + CEF `wps.exe` pid `1240`）：
   - `stage24_rewrite_1240.log` V8 probe：`etEntShim` 成功挂载于 `https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html`（`transport:"fetch+xhr", fetch:true, xhr:true`），且右上角「本地模型」设置按钮已可见；
   - `stage24_rewrite_23888.log`：`[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn` 紧随 `[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=931 total=8 caller=kcopilotentrylite.DLL+0x26e0f <- ...`；
   - 弹窗：仍弹「权益提示」（符合预期）。
5. **公共统计**：
   - `[ENT DIAG]` 5 个 ksolite 导出在 `23888` / `23436` 均 5/5 挂接，4 入口触发次数为 **0**；
   - `hook\wps_requests.jsonl` 在测试窗口内新增 `/privilege_auth/v2/can_use` 为 **0 条**（原生请求仍走官方，符合本阶段约束）。

---

## 5. 未决问题

1. **网关热重载未重启**：`start-hook.bat start` 复用已运行的旧网关进程（pid `3820`），故 `gateway\server.mjs` 新增的 `getWpsPidSet()`（`wps/et/wpspdf/wpp`）将在下次重启网关后在 `/api/hook-status` 生效（`status-hook.ps1` 已立即生效且 `consistency: OK`；所有隔离自测均以新版 `server.mjs` 全通过）。
2. **4 入口原生放行待 42-C2 执行**：本阶段严格只读，未改原生域名白名单或返回值；具体最小修改方案见 [`hook\stage44_diag_report.md`](stage44_diag_report.md)。

---

## 6. 回退方法

1. 先执行 `hook\start-hook.bat stop`；
2. 将所有 `*.bak-dsh44` 覆盖回原文件：
   - `hook\wps_ai_hook.py.bak-dsh44` → `hook\wps_ai_hook.py`
   - `hook\hook_watchdog.ps1.bak-dsh44` → `hook\hook_watchdog.ps1`
   - `hook\start-hook.bat.bak-dsh44` → `hook\start-hook.bat`
   - `hook\status-hook.ps1.bak-dsh44` → `hook\status-hook.ps1`
   - `gateway\server.mjs.bak-dsh44` → `gateway\server.mjs`
   - `hook\stage24_rewrite.js.bak-dsh44` → `hook\stage24_rewrite.js`
   - `hook\stage31_network.js.bak-dsh44` → `hook\stage31_network.js`
   - `gateway\stage43_shim_selftest.mjs.bak-dsh44` → `gateway\stage43_shim_selftest.mjs`
   - `README.md.bak-dsh44` → `README.md`
   - `docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh44` → `docs\WPS_AI模型接管_方案A_完整文档.md`
3. 再执行 `hook\start-hook.bat start`。
