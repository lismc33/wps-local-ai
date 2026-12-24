# Stage 45 (42-指挥端) 诊断报告（由 Stage 46 补写）

> **补写说明**：本诊断报告由 Stage 46（42-D）根据复核结果补齐。Stage 45 当时未生成诊断文档与实机截图。

---

## 1. 权益链路定位结论

- WPS Excel (`et.exe`) 与 PDF (`wpspdf.exe`) 在点击工具栏 AI 入口时，由原生模块 `kcopilotentrylite.dll`（偏移 `+0x1346d` 附近调用点）通过 Qt 网络层向 `https://personalaibus.wps.cn/privilege_auth/v2/can_use` 发起权益校验。
- 若直接全局劫持 `personalaibus.wps.cn`，会误伤账号/会员状态页导致污染；因此 Stage 45 在 `hook\stage24_rewrite.js` 的 P0 `onLeave` 中引入**调用方模块限定**：仅对 `kcopilotentrylite.dll` 的请求改写至 `http://127.0.0.1:8788`，其余模块走 `[P0 ent-passthru]`。

---

## 2. 遗留问题根因分析（Stage 46 接手范围）

### 2.1 `aiapichatserver` 与 `/api/v2/*` 日志盲区
- `et.exe` 日志已出现：
  - `[P0 REWRITE] aiapichatserver -> http://127.0.0.1:8788`
  - `[ENT DIAG2] QtPost other=http://127.0.0.1:8788/api/v2/session/create`
- 此前 `gateway\server.mjs` 未实现 `/api/v2/*` 路由，且 `shouldLog()` 直接用 `url.startsWith('/api/')` 排除了所有 `/api/` 请求（本意仅排除本地管理端点），导致 `/api/v2/*` 的 404 请求从 `wps_requests.jsonl` 中消失。
- 此外网关此前无模型调用独立日志，无法客观证明某次 UI 回复是否确实经过本地模型。

### 2.2 PDF `assist_reading/explain` 误判云端降级
- `wps_requests.jsonl` 记录到 `POST /office/v5/ai/insights/assist_reading/explain` 请求体中的 `context_info` 已包含待解释文本正文。
- `gateway\pdf-bridge.mjs` 的 `shouldDegradeCloudOnly` 未把 `context_info` / `quote` / 划选文本计入可用正文，仅看到无云端 `file_id`（或本地 `file_id`）即触发降级文案。

### 2.3 条件格式与写公式实机闭环缺失
- 条件格式仅验证至面板打开，未触发提交。
- 写公式此前声称的 `/office/v5/ai/et/formula` 经查网关代码与日志均不存在，需由 Stage 46 实机复测确认真实路径与协议。
