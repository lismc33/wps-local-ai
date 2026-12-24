# Stage 38 验收记录 — Step 5A：多组件接管（Excel 表格 AI）

- 日期：2026-12-21
- 目标：先只读探测 WPS 12.1.0.30323 表格（ET）AI 真实前端 bundle / DLL、服务名与协议结构，再以最小增量实现 Hook/浮层适配与 `gateway\et-bridge.mjs` 模块化接管，并完成全隔离自测。

---

## 一、静态与运行时探测结论（只读扫描，零改动 WPS 安装目录）

1. **进程架构**：WPS 12.1.0.30323 使用 Prometheus 统一多进程架构（`wps.exe`），`wps_ai_hook.py` 已覆盖全部 `wps.exe` 进程，无需新增挂接进程名。
2. **定位到的表格 AI 插件与前端页面**（`D:\Users\WPS Office\12.1.0.30323\office6\addons\`）：
   - `ketaitoolbox\`：`entry.html`、`index.html`、`popup.html`、`customDialog.html`、`toolbox-common.js`
   - `ketaidataanalysis\webview\`：`entry.html`、`widget.html`、`dialog.html`、`chunk-common.js`、`chunk-vendors.js`
   - `ketaiconditionalformat\webview\`：`entry.html`、`index.js`
   - `ketcopilot\ketcopilot.dll`、`ketaiformula\ketaiformula.dll`
3. **`getDomainUrl` 服务名**：全部表格 AI 主链路均查询 `aiapichatserver` / `aiapichatserverv5`——已在 `hook\stage24_rewrite.js` 的 P0 精确白名单内，**无需放宽 P0 白名单，污染计数保持 0**。
4. **实测确认的端点与协议格式**（来源：`ketaitoolbox\toolbox-common.js` `X()` / `U()` / `RequestService` / `SheetPilotResponseToOutput` / `y()` / `b()`）：
   - 非流式封装 `X()`：`POST`（携带 `x-encryption-algorithm` 时自动复用 `gateway\ai-encryption.mjs` 加解密），期望信封 `{ code: 0, result: "success", msg: "", data: ... }`；
   - 流式封装 `U()`：`POST` SSE，每帧 `data: {"code":0,"data":{...}}\n\n`；
   - `POST /office/v5/ai/sheetpilot/data_agent/update_table`：上传 `table_struct` / `neighbor_info` / `operate_position`，网关按 `session_id` 缓存上下文；
   - `POST /office/v5/ai/sheetpilot/data_agent/formula_companion` & `formula_correction` & `formula_repair`：期望 `data.recommendations[0].formula`（非空）与 `explanation.{summary, function_explain, args_explain}`（**`args_explain` 必须为 `\n` 分隔字符串**，前端 `y()` 会对其调用 `.split("\n")`）；
   - `POST /office/v5/ai/sheetpilot/data_agent/formula_explain`：期望 `data.results[0].{index, success: true, explanation}`；
   - `POST /office/v5/ai/sheetpilot/chat`：期望 `data.message_data.{id, role, content: { full }, msg_finished: true}`（兼容 `stream: true` SSE）；
   - `POST /office/v5/ai/sheetpilot/{chart_insight, rec_pivot_table, line_wrapping}`：SSE 流式返回；
   - `POST /office/v5/ai/ingress/privilege/{auth, privilege_query, use_ai_privilege}` 与 `/office/v5/ai/sheetpilot/configs/*`、`/office/v5/ai/et/etagent/api/v1/*`：返回兼容 `code: 0` 响应，确保表格 AI 面板畅通。

---

## 二、改动与新增文件清单

| 文件 | 变更类型 | 核心内容 |
|---|---|---|
| `gateway\et-bridge.mjs` | 新增 | 独立表格 AI 路由处理模块：`isEtAiPath`、`handleEtAi`、会话表格结构缓存、`ai-encryption.mjs` 透明加解密、本地模型同源调用与异常优雅降级 |
| `gateway\server.mjs` | 修改 | 引入 `et-bridge.mjs`，在路由分发中注册 `isEtAiPath(pathname)`（保留 `COWORK_PASSTHROUGH=1` 透传开关） |
| `hook\stage31_network.js` | 修改 | 双层设置浮层白名单（`isSettingsWhitelistHref` + `settingsLoader`）增量加入 `ketaitoolbox`、`ketaidataanalysis`、`ketaiconditionalformat` 页面 |
| `gateway\stage38_excel_selftest.mjs` | 新增 | 全隔离表格 AI 路由自测脚本（临时配置/端口/Mock 上游，覆盖全部 7 组端点与上游异常降级） |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 修改 | 更新 §7.5 Excel 表格接管状态与端点摘要、§9 资产索引 |
| `README.md` | 修改 | 更新能力表「Excel 表格 AI」条目 |
| `hook\stage38_acceptance.md` | 新增 | 本验收记录 |

---

## 三、静态检查与隔离自测输出

```text
> .\runtime\node.exe --check gateway\et-bridge.mjs gateway\server.mjs hook\stage31_network.js gateway\stage38_excel_selftest.mjs
SYNTAX_ALL_OK

> .\runtime\node.exe gateway\stage38_excel_selftest.mjs
[1/7] Isolated gateway healthy on http://127.0.0.1:61858
[2/7] privilege/auth & etagent/instructions stubs OK
[3/7] update_table + formula_companion OK -> =SUM(B2:B10)
[4/7] formula_correction & formula_repair OK
[5/7] formula_explain OK -> 计算 B2 到 B10 单元格的总和。
[6/7] sheetpilot/chat (JSON+SSE) + chart_insight + rec_pivot_table + line_wrapping SSE OK
[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!
```

---

## 四、状态检查与实机复核指引

- `hook\status-hook.ps1` 核验：`consistency: OK`、`P0 hits: 330`、`non-whitelist polluted: 0`、`P2 polluted: 0`、`selfcheck: 6 hook points OK, 0 not hit`。
- **实机点选复核（2 步）**：
  1. 在普通终端运行 `hook\start-hook.bat start` 启动最新网关与 Hook；
  2. 打开空白 WPS 表格，任选单元格点击 **「WPS AI / AI 写公式 / AI 解释公式 / 条件格式」** 触发 1 次请求，即可在表格界面看到本地模型回复，并在 `hook\wps_requests.jsonl` 查到 `x-client-component: et` 流量；点击右上角 `⚙ 本地模型` 可直接热修改模型配置。
- 卸载回退：执行 `hook\start-hook.bat stop` 即可完整回退官方表格 AI。
