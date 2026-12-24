# Stage 45 (42-指挥端) 验收报告（由 Stage 46 补写）

> **补写说明**：Stage 45（42-指挥端）当时完成了代码改动与 P0 权益改写验证，但**未产出** `hook\stage45_acceptance.md`、`hook\stage45_diag_report.md`、`hook\stage45_shots\`，也未更新 `README.md` 与 `docs\WPS_AI模型接管_方案A_完整文档.md`。本文档由 Stage 46（42-D）按实机复核事实补齐，仅记录经复核确认的真实改动、有效证据与当时未闭环项。

---

## 1. 目标与核心改动

Stage 45 的核心目标是定位并打通 WPS 原生 C++/Qt 侧对 `personalaibus.wps.cn` 的权益校验链路（`POST /privilege_auth/v2/can_use`），使 Excel / PDF 的 AI 入口不再弹出原生「权益提示 / 开通大会员」弹窗，同时保持其它模块对 `personalaibus.wps.cn` 的直连（防止账号/会员中心页面污染）。

已生效的核心改动（由 Stage 46 复核确认保留，未回退）：

- `hook\stage24_rewrite.js`（P0 `onLeave`）：
  - 对 `personalaibus.wps.cn` 实施**调用方限定改写**（Caller-Gated Rewrite）：仅当 `kcopilotentrylite.dll` 作为调用方时触发改写，输出日志 `[P0 ENT REWRITE] personalaibus -> http://127.0.0.1:8788 caller=kcopilotentrylite.dll+0x1346d`，将 Qt 网络请求改写为 `http://127.0.0.1:8788/privilege_auth/v2/can_use`。
  - 其它模块访问 `personalaibus.wps.cn` 一律放行，输出 `[P0 ent-passthru]`。
  - 支持环境变量 `DSH_ENT_REWRITE=0`（或命令行 `--no-ent-rewrite`）一键关闭该改写，用于回退对照。
  - 支持 `DSH_ENT_DIAG=1` / `DSH_ENT_DIAG2=1` 输出诊断日志（`[ENT DIAG2] QtPost`）。

---

## 2. 已复核确认的实机证据

1. **Hook 日志（`et.exe` 23888 / `wpspdf.exe` 23436）**：
   - 出现 `[P0 ENT REWRITE] personalaibus -> http://127.0.0.1:8788 caller=kcopilotentrylite.dll+0x1346d`。
   - `QtPost` 目标 URL 变为 `http://127.0.0.1:8788/privilege_auth/v2/can_use`。
   - 其它模块出现 `[P0 ent-passthru]`，无 `[P0 POLLUTION]`。
2. **网关请求日志（`hook\wps_requests.jsonl`）**：
   - 成功收到来自原生 WPS 进程的 `POST /privilege_auth/v2/can_use`，覆盖 `et_formula`、`et_conditional`、`pdf docsummerize`、`pdf selection_explain` 等场景。
   - 网关返回放行响应后，Excel/PDF 对应 AI 面板不再被原生权益弹窗拦截。

---

## 3. 当时缺失与未闭环项（交由 Stage 46 处理）

1. **文档与截图缺失**：`hook\stage45_acceptance.md`、`hook\stage45_diag_report.md`、`hook\stage45_shots\` 均未生成；`README.md` 与 `docs\WPS_AI模型接管_方案A_完整文档.md` 未同步更新。
2. **3 项未闭环 / 失实项**：
   - **未闭环 1（Excel AI 写公式与 `aiapichatserver` `/api/v2/*` 404 + 日志盲区）**：网关并不存在 `/office/v5/ai/et/formula` 路由（实测 POST 返回 404），`wps_requests.jsonl` 也从未出现该路径；实际 `et.exe` 日志显示 `[P0 REWRITE] aiapichatserver -> http://127.0.0.1:8788` 与 `[ENT DIAG2] QtPost other=http://127.0.0.1:8788/api/v2/session/create`，此前网关无 `/api/v2/*` 路由且 `shouldLog` 排除了 `/api/` 前缀，导致 404 不可见且无模型调用落盘证据。
   - **未闭环 2（PDF 划选解释误走云端降级）**：`POST /office/v5/ai/insights/assist_reading/explain` 虽已到达网关且请求体自带 `context_info` 全文，但被 `gateway\pdf-bridge.mjs` 的 `shouldDegradeCloudOnly` 判为本地文件无云端 `file_id` 而返回「需上传云端」提示，未调用本地模型。
   - **未闭环 3（Excel 条件格式未验证提交）**：当时仅验证面板可打开，未在面板内实际输入并提交请求，未验证是否到达网关与本地模型。
