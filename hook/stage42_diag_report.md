# Stage 42 诊断报告 — 4 入口权益拦截层判定（42-A）

> 日期：2026-12-21
> 判定口径：
> - **A = 网关桩已可满足（Webview JS can_use）**：入口触发 `POST /privilege_auth/v2/can_use` 且权益弹窗来自 Webview JS（`renderDialog()`），网关桩放行后即可继续；
> - **B = Webview shim 未覆盖**：页面不在 `pdfMainShim` / 对应 shim 白名单（fetch 未被代理到网关），需扩页面/白名单；
> - **C = 原生前置拦截**：未发 can_use 即弹原生权益对话框（`[ENT DIAG] CheckAIPrivilegeForbid ret=0` 等原生证据），需原生 hook（本阶段未做，硬约束禁止改原生返回值）；
> - **D = 未复现/未确认**。
>
> 证据来源（本阶段已就绪的采集面）：
> 1. `hook\stage24_rewrite_<pid>.log` 中 `[ENT DIAG] fn=<短名> ret=<0|1> caller=<模块+偏移> count=<n>`；
> 2. 同日志 `[stage31] V8 probe {...}`（含 `href` / `pdfShim` / `pdfLast` / `pdfPriv` 字段）；
> 3. `hook\wps_requests.jsonl` 中 `/privilege_auth` / `function_list` / `preference_settings` 记录。

---

## 一、结论总表

| 入口 | 结论 | 依据（实测） |
|---|---|---|
| Excel「AI 写公式」 | **未实测（D）** | 本会话无物理输入（`systemInput: false`），无法点选；被动证据链已全部就绪 |
| Excel「AI 条件格式」 | **未实测（D）** | 同上 |
| PDF「全文总结」 | **未实测（D）** | 同上；注：stage40 曾实测该入口在**官方云直连**（无桩）时弹原生权益对话框，含原生前置嫌疑，需点选复核 |
| PDF「划词解释」 | **未实测（D）** | 同上 |

**不假装已实测**：以下第三节仅记录本会话真实发生的采集证据与一次 UI 自动化尝试的全过程。

---

## 二、本会话真实采集证据（原文摘录）

### 2.1 ENT DIAG 探针挂载成功（只读，5/5）
`hook\stage24_rewrite_2680.log`（22:22:00 attach，其它 16 个本会话 pid 同样输出）：
```text
hooked KDomainMgr::getDomainUrl (P0, sret=a[1], strict whitelist, malloc=ok)
[ENT DIAG] attached (read-only) CheckAIPrivilegeForbid
[ENT DIAG] attached (read-only) canOpenUnifyVipDlg
[ENT DIAG] attached (read-only) hasCoworkEntrancePrivilege
[ENT DIAG] attached (read-only) isPrivilegedAccount
[ENT DIAG] attached (read-only) isVip@KCloudSvrProxy
[ENT DIAG] installed, hooked=5/5
[selfcheck] pid=2680 bad=none
```
runner 启动行（`hook_runner.out.log`）：
```text
[wps_ai_hook] stage42 ENT DIAG=ON: read-only privilege probes on ksolite exports (no retval/param mutation)
```
`hook\selfcheck.json`（合并值）：`"ent-diag probes (stage42, read-only)": "diag"` → status 无黄色告警。

### 2.2 `[ENT DIAG] fn=...` 调用记录
- 本会话窗口内 **0 条**：5 个权益导出未被调用（用户未触达 4 入口——WPS 停留在首页/最近列表，未能打开文档）。
- 对照静态事实：`kpdfaigcbox.dll` / `ketaidataanalysis.dll` 的导入表确实引用 `ksolite!CheckAIPrivilegeForbid`，
  即打开 PDF AI / 数据分析面板时该导出**应产生** `[ENT DIAG] fn=CheckAIPrivilegeForbid ret=...` 记录——
  这是下一轮点选后的直接判据（`ret=0` 且无 can_use 网络记录 → C 类原生前置）。

### 2.3 V8 probe / pdfShim / pdfLast
- 本会话 0 个 CEF 渲染器进入过 PDF/Excel AI 页面（仅 WPS 首页），故无 `pdfLast` 数据属预期；
- `stage24_rewrite_5784.log` 出现一次 probe 执行（页面为非白名单首页，documentElement 属性为空）：
  ```text
  [stage31] V8 probe {"error":"Cannot read properties of null (reading 'getAttribute')"}
  ```
  属早期窗口竞争的一次性错误，后续 attach 无影响（`data-dsh-pdf-priv` 字段仅在 PDF AI 页面生效）。
- shim 挂载判定字段（`href` / `pdfShim` / `pdfLast` / 新增 `pdfPriv`）已存在于 probe 输出，点选后可直接读。

### 2.4 wps_requests.jsonl
- 本会话（14:16Z 起）真实记录（真网关冒烟，非 WPS 流量）：
  ```text
  2026-12-21T14:16:29.037Z POST /privilege_auth/v2/can_use
  2026-12-21T14:16:35.885Z POST /office/v5/ai/ext/config/function_list
  ```
  两条均为 200 放行档位；`cookie` 头为空，无 wps_sid。
- 历史对照（官方直连期 12-20）：PDF AI 曾频繁请求 `function_list`（现由统一桩接管）。

### 2.5 本会话 UI 自动化尝试记录（Level 4，全部失败 → 按规程停止）
- `cua.getCapabilities()`：`systemInput: false`（物理鼠标/键盘不可用，无交接通道）；
- 无障碍树 `Invoke`（新建按钮 / `live_test.xlsx` ListItem）、窗口坐标 click、相对坐标 click、
  窗口 `pressKey('Return')` 全部 `dispatched:true` 但 WPS 自绘 UI 无响应（截图状态不变）；
  与 README 已知限制 ⑤ / §6.2 结论一致（WPS 自绘 UI 需物理鼠标，PostMessage 类输入无效）。
- 全程未 taskkill、未关闭用户文档、未动用户已开窗口；自建 WPS 窗口保留在桌面上（见下）。

---

## 三、请操作者点选 4 个入口各一次（5 行清单）

> 前置：确认最新网关已重启（本阶段已完成：`status-hook.ps1` 显示 gateway UP + runner pid 3516 带 ENT DIAG）。
> 若已隔夜/重启，先执行：`hook\start-hook.bat stop` → 删除 `hook\hook.stop` → `hook\start-hook.bat start`。

1. 冷启动 WPS（或打开新标签页）→ 新建空白**表格** → 点击功能区「WPS AI」→「**AI 写公式**」，等待 3 秒（无论弹窗或正常面板）；
2. 同一表格 → 点击「**AI 条件格式**」（或「表格 AI」内条件格式入口），等待 3 秒；
3. 新建/打开任意 **PDF** → 点击「**全文总结**」，等待 3 秒（记录是否弹「开通大会员」权益框）；
4. 同一 PDF → 划选一段正文 → 点击悬浮条「**解释**」，等待 3 秒；
5. 完成后回传一句"已点选"，我方随后读取：
   `hook\stage24_rewrite_*.log` 的 `[ENT DIAG] fn=...` 行、
   `[stage31] V8 probe` 的 `href/pdfShim/pdfLast/pdfPriv`、
   `hook\wps_requests.jsonl` 的 `/privilege_auth` 记录，按第一节口径出 A/B/C/D 终判。

（若无法交由我方读取，可把上述三个文件的最近 200 行粘贴回来。）

---

## 四、静态侧已可预判的部分（点选后验证）

| 入口 | 静态证据 | 预判（待点选确认） |
|---|---|---|
| PDF「全文总结/划词解释」 | `kpdfaigcbox.dll` 导入 `ksolite!CheckAIPrivilegeForbid`；前端 JS 同样调 can_use（@258989） | 双层：先原生前置（C 嫌疑），若原生放行则 Webview JS can_use（A，桩已满足） |
| Excel「AI 写公式」 | `ketaitoolbox` 前端 `checkAtomicPrivilege` 调 can_use（@1067526）；`isPrivateEnv()` 短路 | 前端 JS can_use（A，桩已满足）；若弹窗出现在点选瞬间且无 can_use 记录 → C |
| Excel「AI 条件格式」 | `ketaiconditionalformat\webview` 同一 can_use 调用器（@398193） | 同上（A/C 待判） |
| 数据面板（ketaidataanalysis） | `ketaidataanalysis.dll` 导入 `CheckAIPrivilegeForbid` | 原生前置嫌疑（C），点选后以 `[ENT DIAG]` 为准 |

**当前正式结论：4 入口均为 D（未实测）。** 采集链路（ENT DIAG / V8 probe / wps_requests）已全部上线，
点选一次即可终判，无需再改代码。
