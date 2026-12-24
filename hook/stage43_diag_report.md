# Stage 43（阶段 42-B）4 入口权益拦截终判报告（实机实测完成）

- **日期**：2026-12-22 09:15–09:29
- **前置环境状态**：已带 `DSH_ENT_DIAG=1` 优雅重启，`status-hook.ps1` 全绿：`gateway: UP (127.0.0.1:8788, pid=3820)`、`hook runner pid=6816`、`watchdog pid=24708`、`selfcheck: 6 hook points OK, 0 not hit`、`consistency: OK`、`non-whitelist polluted: 0`、`P2 polluted: 0`、`ent-diag probes: diag`。
- **实机点选状态**：**4/4 入口全部实机点选完成**（通过真实 Win32 鼠标/键盘输入与全屏截图验证；本阶段未改任何原生函数返回值）。

---

## 1. 4 入口终判总表

> 判定口径：
> - **A**：`/privilege_auth/v2/can_use` 到达本地网关（`reason_code=1001`）且不再弹「权益提示」，功能正常推进；
> - **B**：页面未覆盖或未改写 `can_use`（origin / 页面路径不在 shim 白名单）；
> - **C**：原生前置拦截（弹窗由原生 C++ 早于/绕过 Webview `can_use` 触发）→ **需进入 42-C，等待用户批准原生 hook**（本阶段未改任何原生返回值）；
> - **D**：未复现 / 未触发。

| # | 入口 | `can_use` 到达网关 (`wps_requests.jsonl`) | V8 probe (`pdfShim` / `etEntShim`) | `[ENT DIAG]` / 原生调用栈证据 | 实机现象与弹窗类型 | 终判 |
|---|---|---|---|---|---|---|
| 1 | Excel · AI 写公式 | **否（0 条）** | 无 Webview 启动（公式卡片为原生 UI） | `[ENT DIAG]` 0 次；`stage24_rewrite_10440.log` 捕获 `cef_add_js_inject_info("window.woAiaccessTiance", ...)` → `airealname?...&ai_theme=et_formula&intention_code=wps_et_formulas_rangeformulas&reason_code=2105`（`jscefserviceipc.dll+0x153cc <- kipcutils.dll+0x3fb16`） | 点「AI 写公式」打开原生输入框，提交后弹 CEF 权益对话框「权益提示：开通大会员…」 | **C**（原生前置拦截；**需进入 42-C，等待用户批准原生 hook**） |
| 2 | Excel · AI 条件格式 | **否（0 条）** | `stage24_rewrite_20032.log`：`href="https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html"`，触发 `et-ent shim eval ok=1`，但 `etEntShim=null`（因 `etEntShim` 内部仅放行 `file:` 与 `personal.local.wps.cn`，漏了 `https://et.local.wps.cn`） | `[ENT DIAG]` 0 次；`stage24_rewrite_10440.log` 捕获 `airealname?...&ai_theme=et_conditional&intention_code=wps_et_tableoperation_formatcondition&is_post_auth_client=true&reason_code=2105`（`jscefserviceipc.dll+0x153cc <- kipcutils.dll+0x3fb16`） | 打开「AI 条件格式」Webview，点击示例提交后弹 CEF 权益对话框「权益提示：开通大会员…」 | **B + C**（shim 漏 `https://et.local.wps.cn`；且弹窗由原生 `kipcutils` 携带 `reason_code=2105` 触发，**需进入 42-C，等待用户批准原生 hook**） |
| 3 | PDF · 全文总结 | **否（0 条）** | 无 `kwebaipdfinsight` / `kpdfaigcbox` Webview 启动 | `[ENT DIAG]` 0 次；`stage24_rewrite_10440.log` 捕获 `airealname?...&ai_type=AI_dialog&csource=pc_pdf_ai_docsummerize&intention_code=wps_pdf_docsummerize&privilegeId=aigc_pdf&reason_code=2105`（`jscefserviceipc.dll+0x153cc <- kipcutils.dll+0x3fb16`） | 点击「全文总结」瞬间即弹 CEF 权益对话框「权益提示：开通大会员（含超级会员/AI伴写/AI全文润色/AI排版）」，未打开任何 PDF AI 面板 | **C**（原生前置拦截，弹窗早于任何 Webview 与 `can_use`；**需进入 42-C，等待用户批准原生 hook**） |
| 4 | PDF · 划选「解释」 | **否（0 条）** | `stage24_rewrite_1240.log`：`href="https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html"`（实际目录为 `kpubaigcbox` 而非 `kpdfaigcbox`，`pdfShim=null`） | `[ENT DIAG]` 0 次；`stage24_rewrite_10440.log` 捕获 `airealname?...&ai_type=ai-selectcontent&csource=pc_pdf_ai_explain&intention_code=wps_pdf_selection_explain&reason_code=2105`（`jscefserviceipc.dll+0x153cc <- kipcutils.dll+0x3fb16`） | 划选正文点悬浮条「解释」后先出「解释」小卡片，随即弹 CEF 权益对话框「权益提示：开通大会员…」 | **B + C**（实际页面为 `kpubaigcbox/res/dist/entry.html` 未在 `pdfMainShim` 白名单；且弹窗由原生 `kipcutils` 携带 `reason_code=2105` 触发，**需进入 42-C，等待用户批准原生 hook**） |

---

## 2. 关键实机日志原文摘录

### 2.1 `hook\wps_requests.jsonl`（测试窗口 2026-12-22 09:15–09:29，即 UTC 01:15–01:29）
- **0 条新增请求**（最后一条记录仍为重启冒烟时的 `2026-12-22T01:01:11.282Z OPTIONS /privilege_auth/v2/can_use`）。4 个入口均未向本地网关发起 `/privilege_auth/v2/can_use` 或 `/office/v5/ai/ext/config/function_list`。

### 2.2 `hook\stage24_rewrite_10440.log`（4 入口统一原生拦截链路）
4 个入口均命中同一调用栈 `jscefserviceipc.dll+0x153cc <- kipcutils.dll+0x3fb16 <- kipcutils.dll+0x12b04d <- kipcutils.dll+0x1287ca`：
1. Excel AI 写公式：`cef_add_js_inject_info a0="window.woAiaccessTiance" ... a2="https://account.wps.cn/airealname?...&ai_available=false&ai_theme=et_formula&comp=et&intention_code=wps_et_formulas_rangeformulas&product_name=wps-et-pc&reason_code=2105..."`
2. Excel AI 条件格式：`cef_add_js_inject_info a0="window.woAiaccessTiance" ... a2="https://account.wps.cn/airealname?...&ai_available=false&ai_theme=et_conditional&comp=et&intention_code=wps_et_tableoperation_formatcondition&is_post_auth_client=true&product_name=wps-et-pc&reason_code=2105..."`
3. PDF 全文总结：`cef_add_js_inject_info a0="window.woAiaccessTiance" ... a2="https://account.wps.cn/airealname?...&ai_available=false&ai_type=AI_dialog&comp=pdf&csource=pc_pdf_ai_docsummerize&intention_code=wps_pdf_docsummerize&privilegeId=aigc_pdf&product_name=wps-pdf-pc&reason_code=2105..."`
4. PDF 划选解释：`cef_add_js_inject_info a0="window.woAiaccessTiance" ... a2="https://account.wps.cn/airealname?...&ai_available=false&ai_type=ai-selectcontent&comp=pdf&csource=pc_pdf_ai_explain&intention_code=wps_pdf_selection_explain&product_name=wps-pdf-pc&reason_code=2105..."`

### 2.3 Webview V8 Probe 新发现（B 类补充线索）
- `stage24_rewrite_20032.log`（Excel AI 条件格式）：
  `[stage31] et-ent shim eval ok=1`
  `[stage31] V8 probe {"href":"https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html",...,"etEntShim":null,...}`
  → 实际 origin 为 **`https://et.local.wps.cn`**（而非 `personal.local.wps.cn`）。
- `stage24_rewrite_1240.log`（PDF 划选解释）：
  `[stage31] V8 probe {"href":"https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html",...,"pdfShim":null,...}`
  → 实际目录为 **`kpubaigcbox`**（而非 `kpdfaigcbox`）。

### 2.4 `[ENT DIAG]` 探针统计
- 全部 5 个 `ksolite.dll` 权益导出（`CheckAIPrivilegeForbid` / `canOpenUnifyVipDlg` / `hasCoworkEntrancePrivilege` / `isPrivilegedAccount` / `isVip@KCloudSvrProxy`）在 4 个入口点选期间触发次数为 **0**。

---

## 3. 根因总结与下一步建议

1. **核心根因（4/4 入口一致）**：WPS 12.1.0.30323 的 4 个目标入口在权益校验时，均由**原生 C++ `aiaccess` / `kipcutils` 模块**在宿主侧向官方服务发起校验并取得 `ai_available=false, reason_code=2105`，随后通过 `kipcutils.dll -> jscefserviceipc.dll -> cef_add_js_inject_info("window.woAiaccessTiance", ...)` 弹出 `https://account.wps.cn/airealname` 权益提示框。该过程既不经 Webview `fetch`/`XHR`，也未经过 `ksolite!CheckAIPrivilegeForbid`、`KDomainMgr::getDomainUrl` 或 `KxJSApiNetworkHandler::httpXxx`。
2. **明确结论**：4 入口均命中 **C（原生前置拦截）**（其中入口 2、4 同时发现 B 类 shim 覆盖缺口：`et.local.wps.cn` 与 `kpubaigcbox`）。**需进入 42-C，等待用户批准原生 hook**（本阶段严格遵守约束，未修改任何原生函数返回值）。
3. **42-C 预研方向（待批准）**：
   - 顺着 `kipcutils.dll+0x3fb16 / +0x12b04d / +0x1287ca` 与 `window.woAiaccessTiance` 的上游调用链，定位原生 `can_use` 域名解析或 `aiaccess` 结果回调点；
   - 同步在 `stage31_network.js` 补齐 `https://et.local.wps.cn`（`etEntShim`）与 `kpubaigcbox/res/dist/entry.html`（`pdfMainShim`）。
