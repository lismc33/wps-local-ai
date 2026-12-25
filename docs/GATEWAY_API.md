# 网关 API 参考

> 基址：`http://127.0.0.1:8788`（仅回环）· 适用版本：v1.2.5
> 网关是**本机服务**，无远程鉴权；所有 JSON 响应带 `access-control-allow-origin: *`。完整 MCP 工具参数见 [../mcp/README.md](../mcp/README.md)。

## 1. 端点总览

| 分组 | 路径前缀 | 调用方 | 说明 |
|---|---|---|---|
| 本地管理 API | `/api/*` | 运维 / 设置浮层 / MCP | 健康、配置、模型、文档操作、对话、历史、状态 |
| OpenAI 兼容 | `/v1/*` | 外部 Agent / SDK | `GET /v1/models`、`POST /v1/chat/completions` |
| WPS 协议（Word） | `/office/v5/ai/cowork/*`、`/office/v5/ai/sessions/*`、`/office/v5/commons/security/encryption/info` | WPS 客户端 | 由 `cowork-bridge` / `history-store` 处理 |
| WPS 协议（Excel） | `/office/v5/ai/sheetpilot*`、`/office/v5/ai/et/etagent/*`、`/api/v2/*` | WPS 客户端 | `et-bridge` + `v2-crypto` |
| WPS 协议（PPT） | `/office/v5/ai/generator/slides/*`、`/office/v5/ai/slides/*`、`/office/v5/ai/wpp/proof/*` | WPS 客户端 | `wpp-bridge` |
| WPS 协议（PDF） | `/office/v5/ai/insights/*`、`/office/v5/ai/aigc/completions/compose/kdocs-pdf/*`、`/office/v5/ai/aigc/completions/correct/*`、`/office/v5/ai/ext/file/*`、`/office/v5/ai/generator/document/quote/*`、`/local/pdf-upload/:id` | WPS 客户端 | `pdf-bridge` |
| 权益桩 | `/privilege_auth/v2/*`、`/office/v5/ai/ingress/privilege/*`、`/office/v5/ai/user_profile/preference_settings/*` | WPS 客户端 | `entitlement-stub` |
| 设置浮层静态 | `/api/ui/settings-overlay.js` | WPS 面板 | 返回浮层 JS |

> 未命中的非 `/api/`、`/v1/`、`/addins/` 请求：默认返回 404；`COWORK_PASSTHROUGH=1` 时透传官方端点（`wps_sid` 仅在内存注入，不写日志）。

---

## 2. 本地管理 API

### 2.1 `GET /api/health`

```json
{ "ok": true, "product": "wps-local-ai", "version": "0.1.0" }
```

### 2.2 `GET /api/models`

返回已配置的模型档案（脱敏，不含密钥）：

```json
{
  "ok": true,
  "default": "api",
  "profiles": {
    "api": { "label": "API", "provider": "openai-compatible", "baseUrl": "http://127.0.0.1:11434/v1", "name": "qwen2.5:14b" }
  }
}
```

### 2.3 `GET /api/config`

返回脱敏配置与可直接粘贴的 MCP 配置：

```json
{
  "ok": true,
  "defaultProfile": "api",
  "profiles": {
    "api": {
      "label": "API", "provider": "openai-compatible",
      "baseUrl": "http://127.0.0.1:11434/v1", "name": "qwen2.5:14b",
      "temperature": 0.2, "hasApiKey": true, "apiKeyMasked": "sk-***abcd"
    }
  },
  "mcpConfig": {
    "mcpServers": {
      "wps-ai": { "command": "<项目目录>\\runtime\\node.exe", "args": ["<项目目录>\\mcp\\wps-ai-mcp.mjs"] }
    }
  }
}
```

### 2.4 `POST /api/config`

热更新指定模型档案（默认 `profile: "api"`），原子写 `gateway/config.json` 并立即热重载。

请求体字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `profile` | 否 | 档案名，默认 `api` |
| `baseUrl` | 是（首次） | `http://` / `https://` 合法 URL，自动去尾斜杠 |
| `name` | 是（首次） | 模型 ID |
| `apiKey` | 否 | 非空则更新；不传 / 空串保留原值 |
| `clearApiKey` | 否 | `true` 清空密钥 |
| `temperature` | 否 | `0`–`2` |
| `label` / `provider` | 否 | 显示名 / `openai-compatible` |

```bash
curl -X POST http://127.0.0.1:8788/api/config \
  -H "content-type: application/json" \
  -d '{"profile":"api","baseUrl":"http://127.0.0.1:11434/v1","name":"qwen2.5:14b","temperature":0.2}'
```

成功响应在脱敏配置基础上追加 `"saved": true, "profile": "api"`；参数非法返回 `400 {ok:false, error}`。

### 2.5 `POST /api/config/test`

测试上游连通性并拉取可用模型列表。请求体 `{ "profile"?, "baseUrl"?, "apiKey"?, "name"? }`（未传的字段用已保存配置）。先 `GET ${baseUrl}/models`；不支持时回退 `POST /chat/completions`（`max_tokens:1`）探测。超时 10s。

```json
{ "ok": true, "latencyMs": 86, "models": ["qwen2.5:14b"], "via": "models", "message": "连接成功，获取到 1 个模型" }
```

### 2.6 `GET /api/last-reply`

最近一次本地模型回复（供浮层「复制本次结果」）：

```json
{ "ok": true, "hasReply": true, "text": "...", "at": "2026-12-24T08:00:00.000Z", "source": "chat" }
```

无回复时 `hasReply:false`；`lastReplyRecord` 为空时回退到历史会话中最近一条 assistant 消息。

### 2.7 `GET /api/ui/settings-overlay.js`

返回 `gateway/settings-overlay.js`（`text/javascript`，`cache-control: no-store`），由 `stage31_network.js` 注入到普通白名单 WPS AI 面板（Word / Excel / PPT / PDF 本地 `file://` 与 `*.local.wps.cn` addons 页，走页面 `fetch`）。挂载后在面板顶部显示 `⚙ API 设置：<模型名>` 提示条、右下角显示蓝色 `⚙ API 设置` 按钮，点击打开设置浮层。

### 2.7b `GET /api/ui/config`（支持 `?embed=1`）

返回 `gateway/config-ui.html`（`text/html; charset=utf-8`，`cache-control: no-store`）——独立的本地模型 API 设置页（仅回环可访问），复用 `GET /api/config`、`POST /api/config`、`POST /api/config/test`、`GET /api/hook-status`、`GET /api/last-reply`；可用浏览器直接打开，或运行 `scripts\open-model-settings.cmd`。

- **嵌入模式（`?embed=1`）**：供 CSP 严格的原生 AI 面板（`https://lingxi.wps.cn/*`、`https://aippt.wps.cn/*`）使用。这些页面的 CSP/混合内容在客户端侧拦截了 `fetch` 与 `ws://127.0.0.1:8788`，但 `frame-src *` 允许嵌入 `http://127.0.0.1:8788/api/ui/config?embed=1`；`stage31_network.js` 的 `cspSettingsLoader` 在 V8 上下文直接挂载 Shadow DOM 顶栏/右下角按钮与浮动 iframe 弹窗，iframe 内同源直连本地网关，并通过 `postMessage`（`dsh-config-state` / `dsh-config-refresh` / `dsh-config-close` / `dsh-copy-last-reply` / `dsh-copy-result`）同步模型状态、一键复制与关闭动作。

### 2.8 `GET /api/status`

调用 `OfficeHelper` 的 `status` 命令（COM），返回当前 WPS/Office 进程与已打开文档：

```json
{ "ok": true, "suite": "wps", "status": { "...": "OfficeHelper status 结果" } }
```

### 2.9 `POST /api/office`

`OfficeHelper` 命令透传（`wps_doc_command` 工具底层）：

```json
{ "command": "status", "args": { "app": "word" }, "timeoutMs": 60000 }
```

响应 `{ ok: true, result }`；失败 `{ ok:false, error, code }`。`command` 可取 `ping` / `status` / `open` / `read` / `edit` / `render` / `save` / `close` / `undo` / `view` / `settle` / `quit` / `card` 等（完整参数见 `gateway/helper/OfficeHelper.cs` 与 `mcp/README.md`）。

### 2.10 `POST /api/chat`（SSE）

本地模型对话，可联动读写当前 WPS 文档。请求体：

| 字段 | 说明 |
|---|---|
| `prompt` | 用户输入（必填） |
| `app` | `wps`（Word，默认）\| `et`（Excel）\| `wpp`（PPT） |
| `doc` | 可选，文档名 / 路径 |
| `sessionId` | 默认 `default` |
| `modelProfile` | 默认 `api` |

响应 `text/event-stream`，事件顺序：

```text
event: run.started      { runId, app, prompt }
event: tool.requested   { name: "model.chat", input: { model, profile } }
event: tool.result      { name: "model.chat", status: "success" }
event: tool.requested   { name: "office_edit", input: { app, doc, ops } }   // 仅当模型返回 ops 且 allowWrite=true
event: tool.result      { name: "office_edit", status: "success", result }
event: tool.requested   { name: "office_save", ... }                        // 仅当模型返回 save=true
event: block.delta      { textDelta }                                       // 按 24 字符分片
event: run.completed    { runId, status: "completed" }
（异常时 event: run.failed { runId, error, code }）
```

模型输出约定为 JSON：`{"reply":"...","ops":[...],"save":false}`（`model-client.mjs` 会自动剥离 Markdown 围栏）。

### 2.11 加载项桥（官方 WPS AI 通道）

| 端点 | 说明 |
|---|---|
| `GET /api/ai-bridge/poll?wait=25000` | 加载项页面长轮询取任务；`wait` 1s–30s；返回 `{ok:true, task}` 或 `task:null` |
| `POST /api/ai-bridge/result` | 加载项回传结果 `{id, ok, text, error, raw}` |
| `POST /api/ai-bridge/chat` | 发起官方 WPS AI 会话 `{prompt, app?, timeoutMs?}`；加载项离线返回 `503 extention_bridge_offline`，超时 `504` |
| `GET /api/ai-bridge/status` | `{ok:true, online, lastPollAt, lastResultAt, pending, waiters}`（`online` = 60s 内有 poll） |

### 2.12 灵犀通道（官方 WPS 灵犀 Cowork，需要 `wps_sid`）

| 端点 | 说明 |
|---|---|
| `POST /api/lingxi/chat` | `{text, model?, reasoningEffort?, timeoutMs?}`；建会话 → WebSocket 流式收集 → `{ok:true, sessionId, text, reasoning, tools, credits}`；未配置 `wps_sid` 返回 `400 lingxi_sid_missing` |
| `GET /api/lingxi/models` | 转发灵犀 `/api/aioffice/v1/sessions/plans` |
| `GET /api/lingxi/balance` | 转发灵犀 `/api/aioffice/v1/public/v1/credits/balance`（积分余额） |

`wps_sid` 来源：环境变量 `WPS_SID` 或 `gateway/lingxi-credential.json`（**不入库**，仅内存注入请求头，不写日志）。

### 2.13 历史会话管理

| 端点 | 说明 |
|---|---|
| `GET /api/history/sessions` | 导出全部历史记录 `{ok:true, sessions:[...]}` |
| `POST /api/history/list` | `listSessions(body)` → `{ok:true, items, total}` |
| `POST /api/history/messages` | `listMessages(body)` → `{ok:true, items, total}` |

数据源 `.cache/ai-sessions.json`（`DSH_HISTORY_FILE` 可覆盖）。

### 2.14 `GET/POST /api/diag`

`POST` 保存加载项诊断快照到 `.cache/diag.json`；`GET` 读回 `{ok:true, diag}` 或 `diag:null`。

### 2.15 `GET /api/hook-status`

返回 hook 运行态聚合（`status-hook.ps1` 与 MCP `wps_ai_status` 共用口径）：

| 字段 | 说明 |
|---|---|
| `runnerPid` / `runnerAlive` | runner 进程 |
| `watchdog` / `watchdogPid` / `watchdogPidAlive` / `watchdogHeartbeat` | watchdog 状态与心跳（`pid, ageMs, alive, fresh, runnerPid, wpsRunning, mode`） |
| `wpsRunning` / `wpsCount` / `attachedWps` | 存活 WPS 进程与已挂接 pid（按进程名 + pid 双重校验，防 PID 复用误判） |
| `counters` | `{p0, p1, p2, p2blocked, p2polluted, polluted}`（仅统计存活进程日志） |
| `selfcheck` | `hook/selfcheck.json` 内容（hook 点命中情况、`pids`、`stalePids`） |
| `consistency` | `{selfcheckPids, attachedWps, staleInSelfcheck, notAttached, consistent, standby, stalePids}` |
| `standby` / `mode` | `idle-no-wps` 待机态与当前模式 |
| `warnings` | 黄色告警数组（空数组 = 健康） |

---

## 3. OpenAI 兼容端点

供只能填 OpenAI Base URL 的 Agent / SDK 使用（`base_url = http://127.0.0.1:8788/v1`）。

### 3.1 `GET /v1/models`

```json
{ "object": "list", "data": [
  { "id": "api", "object": "model", "owned_by": "local-gateway" },
  { "id": "wps-ai", "object": "model", "owned_by": "wps-load-in-bridge" },
  { "id": "lingxi", "object": "model", "owned_by": "wps-lingxi" }
] }
```

另含 `modelProfiles` 中除 `api` 外的自定义档案名。

### 3.2 `POST /v1/chat/completions`

| 字段 | 说明 |
|---|---|
| `model` | `api`（或自定义档案名）→ 本地模型；`wps-ai` → 加载项桥官方 WPS AI；`lingxi` → 灵犀通道 |
| `messages` | OpenAI 消息数组（取最后一条 `user` 作为 prompt） |
| `stream` | `true` 时返回 SSE（`chat.completion.chunk` × 2 + `[DONE]`） |

非流式返回标准 `chat.completion`（`usage` 为 0 占位）；上游错误返回 `502 {error:{message, type:"upstream_error"}}`。

```bash
curl -s http://127.0.0.1:8788/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{"model":"api","messages":[{"role":"user","content":"用一句话介绍你自己"}]}'
```

---

## 4. WPS 协议端点（客户端内部使用）

这些端点由 WPS 客户端（经 P0 域名改写或 `stage31_network.js` shim）调用，普通用户无需手工调用；此处仅列出职责以便排障时对照 `hook/wps_requests.jsonl`。

| 模块 | 路径 | 职责 |
|---|---|---|
| `cowork-bridge.mjs` | `POST /office/v5/ai/cowork/sessions`、`WS /office/v5/ai/cowork/*`、`/office/v5/ai/cowork/completion/apply`、`/office/v5/ai/cowork/sessions/plans`、`/office/v5/ai/cowork/upload_url` | Word「帮我写」会话创建、WebSocket 流式对话、工具调用（原生写入 `WpsBlankDraft.onAIReply`）、上传 |
| `server.mjs`（history-store） | `/office/v5/ai/sessions/{list,history/list,create,close}`、`/office/v5/ai/sessions/:sid/history/:hid/{feedback,delete}` | 历史会话侧栏 V5 端点（请求 / 响应支持 V5 RSA+AES 加密） |
| `server.mjs` | `GET /office/v5/commons/security/encryption/info`、`GET /ai_entry/v3/encrypted/info` | 下发 V5 / V3 加密参数（`ai-encryption.mjs`） |
| `server.mjs`（stage57） | `POST /api/lingxi/local-chat` | `lingxi.wps.cn` 面板本地模型桥接（自动关联最近上传的 Excel 表格 / PDF 正文并调用本地模型） |
| `et-bridge.mjs` | `/office/v5/ai/sheetpilot*`、`/office/v5/ai/et/etagent/*`、`/office/v5/ai/et/etabtesting/*`、`/office/v5/ai/ingress/privilege/*`、`/office/v5/ai/aigc/completions/intention` | Excel 写公式 / 解释 / 条件格式 / 表格助手意图放行；`/api/v2/*` 经 `v2-crypto` 解密后进入 |
| `wpp-bridge.mjs` | `/office/v5/ai/generator/slides/*`、`/office/v5/ai/slides/*`、`/office/v5/ai/wpp/proof/*`、`/aigc/completions/compose`（SSE） | PPT 大纲 / 单页 / 备注 / 校对 / 配色 |
| `pdf-bridge.mjs` | `/office/v5/ai/insights/*`、`/office/v5/ai/aigc/completions/compose/kdocs-pdf/*`、`/office/v5/ai/aigc/completions/correct/*`、`/office/v5/ai/generator/document/{format/pdf/*,point/gen,refresh_ks3link,quote/*}`、`/local/pdf-kdc/:id`、`/local/pdf-file/:fid` | PDF 伴读问答、全文总结、划选解释、校对、左侧「AI 导航」（文档目录 KDC 与关键信息提取） |
| `pdf-bridge.mjs`（stage53） | `/office/v5/ai/ext/file/uploads`、`/uploads/parts`、`/uploads/complete`、`/info`、`/uploads/cancel` | 扫描件本地上传协议（chunk_size=4MB），complete 时触发本地 OCR |
| `pdf-bridge.mjs` | `GET /office/v5/ai/generator/document/upload_url_batch`、`PUT/POST /local/pdf-upload/:key` | 批量申请上传地址（返回 `ks3_link = http://127.0.0.1:8788/local/pdf-upload/<key>`）并接收 PDF / 文本上传（文件落 `.cache/pdf-uploads/`，不做 OCR 全文落盘） |
| `entitlement-stub.mjs` | `/privilege_auth/v2/can_use`、`/privilege_auth/v2/*`、`/office/v5/ai/ingress/privilege/*`、`/office/v5/ai/user_profile/preference_settings/*` | 权益前置放行（`reason_code=1001`）与 `function_list` 模板 |

> 排障提示：`hook/wps_requests.jsonl` 记录上述每个请求（头部脱敏、body ≤20000 字符）；`/api/v2/*` 附 `v2Decoded` 摘要；`ext/file/uploads/parts` 按 `upload_id` 聚合为 1 条摘要（`upload_id` 可能为 `unknown`，属已知小项）。

---

## 5. 通用约定

- **错误格式**：本地 API 统一 `{ "ok": false, "error": "中文说明", "code"?: "..." }`；OpenAI 兼容端点用 `{ "error": { "message", "type" } }`。
- **CORS**：允许 `*` 来源与 WPS 面板实际使用的全部自定义头（`x-client-component`、`x-encryption-*` 等，见 `gateway/server.mjs` `CORS_ALLOW_HEADERS`）；`OPTIONS` 预检返回 `204`。
- **加密**：`/office/v5/ai/sessions/*` 等支持 `x-encryption-algorithm` 请求头（AESGCM / AES-CBC + RSA），响应按协商算法加密返回；`/api/v2/*` 请求体为固定 Key/IV 的 AES-256-CBC（`DSH_V2_CRYPTO=0` 可关）。
- **超时**：`/api/config/test` 10s；`/api/office` 默认 60s（可传 `timeoutMs`）；`/api/chat` 内部编辑 180s / 保存 120s；`/api/ai-bridge/chat` 默认 120s；`/api/lingxi/chat` 默认 180s。
- **日志**：非本地管理 API 的请求写入 `hook/wps_requests.jsonl`；每次请求状态码/耗时写入 `hook/gateway.log`（`[req] METHOD /path -> STATUS <ms>ms`，脱敏）；模型调用写入 `hook/gateway_model_calls.jsonl`。

## 6. 快速验证

```bash
# 网关存活
curl -s http://127.0.0.1:8788/api/health

# 查看（脱敏）配置与 MCP 配置
curl -s http://127.0.0.1:8788/api/config

# 测试上游连通性
curl -s -X POST http://127.0.0.1:8788/api/config/test -H "content-type: application/json" -d '{}'

# 一次本地模型对话（OpenAI 兼容）
curl -s http://127.0.0.1:8788/v1/chat/completions -H "content-type: application/json" \
  -d '{"model":"api","messages":[{"role":"user","content":"你好"}]}'

# Hook / 网关一致性状态
curl -s http://127.0.0.1:8788/api/hook-status
```
