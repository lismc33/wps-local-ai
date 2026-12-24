# Stage 43（阶段 42-B）权益前置修补与 Webview Shim 扩展验收

- **日期**：2026-12-22
- **范围**：修复 42-A 审查发现的 3 个网关桩缺陷（`reason_code=1001`、CORS 预检头、整包加密回包），并扩展 Webview shim（`pdfMainShim` 放行 `/privilege_auth/` 与头剥离；新增 Excel `etEntShim`；`evalCurrent` 改为按 href 计数 + 时间节流），使 PDF/Excel 的 `/privilege_auth/v2/can_use` 能真正到达本地网关。
- **原则**：不改 WPS 安装目录；不动 hosts/证书/代理；不读不传 `wps_sid`/Cookie（shim 剥离登录态头并 `credentials:'omit'` / `withCredentials=false`）；不 `taskkill`；一 PID 一 Frida session；本阶段不改任何原生函数返回值。

---

## 1. 改动清单（修改前均已备份为 `*.bak-dsh43`）

| 文件 | 改动摘要 | 备份 |
|---|---|---|
| `gateway\entitlement-stub.mjs` | 1) `buildCanUseData()` / `buildCompatPrivilegeData()` 成功档位 `reason_code` 改为 `1001`（`FREE_PRIVILEGE=1001`，满足 `!!ai_available && !!reason_code && reason_code < 2000`），`last_reason_code: 0`、`limit_code: 0`；2) `finish()` 在 `encCtx` 存在时改为整包加密 `JSON.stringify(payload)` 后直接 `res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' })` + `res.end(enc)`，不再返回 `{...payload, data: enc}` 包装。 | `gateway\entitlement-stub.mjs.bak-dsh43` |
| `gateway\server.mjs` | `CORS_ALLOW_HEADERS` 补齐 `client-type, client-ver, client-chan, client-lang, x-client-web, x-user-token, x-csrftoken`（同时响应 `OPTIONS /privilege_auth/v2/can_use` 预检）。 | `gateway\server.mjs.bak-dsh43` |
| `gateway\stage42_entitlement_selftest.mjs` | 1) 断言 `reason_code === 1001`、`reason_code > 0 && reason_code < 2000`、`last_reason_code === 0`、`limit_code === 0`，并新增模拟 `ketaitoolbox` / `updateCheckAiAccessRes` 判定 `!!ai_available && !!reason_code && reason_code < 2000 === true`；2) 新增 `OPTIONS /privilege_auth/v2/can_use` 预检测试；3) 新增 `x-encryption-*` 加密请求测试（不 500、无 `data:enc` 包装、解密后可 `JSON.parse`）。 | `gateway\stage42_entitlement_selftest.mjs.bak-dsh43` |
| `hook\stage31_network.js` | 1) `pdfMainShim`：`allowed(path)` 增加 `/privilege_auth/`；fetch / XHR / `buildGatewayRequest` 命中改写时剥离 `cookie`/`authorization`/`x-pop-token`/`x-user-token`/`x-csrftoken`，fetch 设 `credentials:'omit'`、XHR 强制 `withCredentials=false` 并补 `x-client-component: pdf`；2) 新增 `etEntShim`（覆盖 `ketaitoolbox/(entry\|index\|popup\|customDialog).html`、`ketaidataanalysis/webview/(entry\|widget\|dialog).html`、`ketaiconditionalformat/webview/entry.html`，兼容 `file:///`、`https://personal.local.wps.cn/` 及 pool 热更新路径）：包装 `window.fetch` + `XMLHttpRequest.prototype.{open,setRequestHeader,send}` + webpack `WpsRequestImpl`/`WpsEncryptRequestImpl`（若存在），按 pathname `/privilege_auth/` 改写至 `http://127.0.0.1:8788`，剥离登录态头、`credentials:'omit'`/`withCredentials=false`、补 `x-client-component: et`，并在 `documentElement` 写入 `data-dsh-et-ent-shim` JSON marker（静态核对确认 `ketaitoolbox` module `52917` 基于 `axios`/XHR 传输）；3) `evalCurrent`：V8 probe 增加 `etEntShim` 字段与 Excel 页触发分支；将原全局 `v8Attempts >= 80` 上限改为按 `href` 计数（单 `href` 最多 15 次、切页重置）+ 400ms 时间节流 + 已挂载页面 2500ms 降频，保留 `v8Busy` 重入保护与 `--no-shim` / `SHIM_ENABLED` 门控。 | `hook\stage31_network.js.bak-dsh43` |
| `gateway\stage43_shim_selftest.mjs` | 新增独立隔离自测：从 `hook\stage31_network.js` 提取 `pdfMainShim` / `etEntShim` / `isEtEntHref` / `isPdfMainHref` 在 Node `vm` 沙箱执行，验证 PDF fetch、Excel（`ketaitoolbox` & `ketaiconditionalformat`）fetch + XHR 改写、头剥离、非白名单放行、`--no-shim` 关闭门控与非 AI 页面不注入。 | 新增文件 |

---

## 2. 语法检查、隔离自测与回归输出

### 2.1 `runtime\node.exe --check`
- `gateway\entitlement-stub.mjs`、`gateway\server.mjs`、`gateway\stage42_entitlement_selftest.mjs`、`gateway\stage43_shim_selftest.mjs`、`hook\stage31_network.js` 全部通过（exit 0）。

### 2.2 `gateway\stage42_entitlement_selftest.mjs`（7/7 PASS）
```text
[stage42] starting isolated gateway on 127.0.0.1:18899 (stub=1)
[stage42] PASS 1/7 POST /privilege_auth/v2/can_use ok (reason_code=1001, toolboxCheck=true)
[stage42] PASS 2/7 Cookie/Authorization not echoed and not leaked to reqLog
[stage42] PASS 3/7 POST /office/v5/ai/ingress/privilege/get_privilege_info ok
[stage42] PASS 4/7 POST /office/v5/ai/ext/config/function_list ok (list=2, functions=6)
[stage42] PASS 5/7 OPTIONS /privilege_auth/v2/can_use CORS preflight ok
[stage42] PASS 6/7 POST /privilege_auth/v2/can_use with x-encryption-* ok (whole-body enc, no data:enc wrapper)
[stage42] PASS 7/7 DSH_ENTITLEMENT_STUB=0 fallback ok (status=404)
[stage42] ALL 7 TESTS PASSED
```

### 2.3 `gateway\stage43_shim_selftest.mjs`（6/6 PASS）
```text
[stage43] PASS 1/6 pdfMainShim fetch rewrites /privilege_auth/v2/can_use, strips auth headers, sets credentials=omit & x-client-component=pdf
[stage43] PASS 2/6 etEntShim fetch & XHR on ketaitoolbox/entry.html rewrite /privilege_auth/*, strip auth headers, withCredentials=false & x-client-component=et
[stage43] PASS 3/6 etEntShim fetch & XHR on ketaiconditionalformat/webview/entry.html (file:///) ok
[stage43] PASS 4/6 non-whitelist URLs (account.wps.cn / www.wps.cn) untouched by pdfMainShim & etEntShim
[stage43] PASS 5/6 --no-shim / SHIM_ENABLED=false disables pdfMainShim & etEntShim injection
[stage43] PASS 6/6 non-AI page (https://lingxi.wps.cn/) rejected by isEtEntHref / isPdfMainHref
[stage43] ALL 6 TESTS PASSED
```

### 2.4 全量回归（Excel / PPT / PDF）
- `gateway\stage38_excel_selftest.mjs`：`[stage38] ALL 7 TESTS PASSED`
- `gateway\stage39_ppt_selftest.mjs`：`[stage39] ALL 8 TESTS PASSED`
- `gateway\stage40_pdf_selftest.mjs`：`[stage40] ALL 8 TESTS PASSED`

---

## 3. 优雅重启与实时状态验证

已执行 `hook\start-hook.bat stop` → 确认 `hook.stop` 清理 → 带 `DSH_ENT_DIAG=1` 启动并运行 `hook\status-hook.ps1`：
```text
[status] gateway: UP   (http://127.0.0.1:8788)
[status] gateway processes: 3820
[status] hook processes: 1 pids=6816
[status] watchdog processes: 1 pids=24708
[status] watchdog heartbeat: pid=24708 age=0s alive=True mode=active wpsRunning=True runnerPid=6816
[status] attached WPS: 1712:stage24_rewrite_1712.log, 10440:stage24_rewrite_10440.log, 23716:stage24_rewrite_23716.log
[status] P0 hits: 344   P1 hits: 0   P2 hits: 0   non-whitelist polluted: 0   P2 polluted: 0
[status] P2 blocked: 1   P2 polluted: 0
[status] selfcheck: 4 hook points OK, 0 not hit (pid=1712,10440,23716, at=2026-12-22T09:01:06, shim=True, stalePids=)
[status] consistency: OK (selfcheck.pids == attachedWps == 1712,10440,23716)
```
实时 `OPTIONS http://127.0.0.1:8788/privilege_auth/v2/can_use` 返回 `204`，`Access-Control-Allow-Headers` 包含 `client-type, client-ver, client-chan, client-lang, x-client-web, x-user-token, x-csrftoken`；`hook\selfcheck.json` 确认 `"ent-diag probes (stage42, read-only)": "diag"`。

---

## 4. 实机验证状态

- **状态**：**已完成 4/4 入口实机点选验证**（2026-12-22 09:15–09:29，Win32 真实鼠标/键盘输入 + 全屏截图 + 实时日志核对）。
- **结论汇总**：
  1. Excel · AI 写公式：**C（原生前置拦截）** — 0 条 `can_use` 达网关，`kipcutils.dll` 弹 `airealname`（`reason_code=2105`）；
  2. Excel · AI 条件格式：**B + C** — Webview 实际 origin 为 `https://et.local.wps.cn`（`etEntShim` 未覆盖），且弹窗由 `kipcutils.dll` 携带 `reason_code=2105` 弹出；
  3. PDF · 全文总结：**C（原生前置拦截）** — 未开 Webview 即弹 `airealname`（`reason_code=2105`）；
  4. PDF · 划选「解释」：**B + C** — 悬浮卡实际页面为 `kpubaigcbox/res/dist/entry.html`（`pdfMainShim` 未覆盖），且弹窗由 `kipcutils.dll` 携带 `reason_code=2105` 弹出。
- **下一步**：4 入口均命中原生前置拦截，**需进入 42-C，等待用户批准原生 hook**（本阶段未改任何原生函数返回值）。完整证据与调用栈见 [`hook\stage43_diag_report.md`](stage43_diag_report.md)。

---

## 5. 回退方法

1. **快速功能开关（不改文件）**：
   - 关闭网关权益桩：`set DSH_ENTITLEMENT_STUB=0` 后重启网关；
   - 关闭全部 Webview shim（含 `pdfMainShim` / `etEntShim`）：以 `--no-shim` 启动 hook runner。
2. **文件级一键恢复**：
   - 先执行 `hook\start-hook.bat stop`；
   - 将以下 `.bak-dsh43` 覆盖回原文件并删除 `gateway\stage43_shim_selftest.mjs`：
     - `gateway\entitlement-stub.mjs.bak-dsh43` → `gateway\entitlement-stub.mjs`
     - `gateway\server.mjs.bak-dsh43` → `gateway\server.mjs`
     - `gateway\stage42_entitlement_selftest.mjs.bak-dsh43` → `gateway\stage42_entitlement_selftest.mjs`
     - `hook\stage31_network.js.bak-dsh43` → `hook\stage31_network.js`
   - 再执行 `hook\start-hook.bat start`。
