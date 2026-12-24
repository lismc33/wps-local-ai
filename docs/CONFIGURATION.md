# 配置参考

> 适用版本：v1.2.5 · 配置文件默认路径：`gateway/config.json`（不入库；首次安装由 `config.example.json` 初始化）

## 1. 配置文件 `gateway/config.json`

`gateway/config.json` 是网关唯一的配置文件，**含明文 `apiKey`，请勿提交到版本库或分享**（`.gitignore` 已排除）。

### 1.1 顶层字段

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `port` | number | `8788` | 网关监听端口；可被环境变量 `GATEWAY_PORT` 覆盖（自测常用） |
| `host` | string | `"127.0.0.1"` | 监听地址；**只应使用回环地址**，不要改成 `0.0.0.0` |
| `suite` | string | `"wps"` | OfficeHelper 套件标识：`wps` 或 `office` |
| `allowWrite` | boolean | `true` | 是否允许 `/api/chat` 执行模型返回的 `ops` 写文档；`false` 时只聊天不写入 |
| `model` | object | — | 旧版单模型配置；与 `modelProfiles.api` 保持同步（`/api/config` 更新 `api` 时会一并同步） |
| `modelProfiles` | object | `{ "api": {...} }` | 模型档案表，键为档案名；**`api` 为默认档案**，WPS 面板与 MCP 默认都走 `api` |

### 1.2 模型档案字段（`model` 与 `modelProfiles.<name>`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `label` | string | 显示名（设置浮层 / `/api/config` 展示用） |
| `provider` | string | `openai-compatible`（走 OpenAI 兼容 `/chat/completions`）或 `echo`（内置测试桩，不调上游） |
| `baseUrl` | string | 上游地址，必须为 `http://` 或 `https://`，**以 `/v1` 结尾**（网关会请求 `${baseUrl}/chat/completions` 与 `${baseUrl}/models`） |
| `apiKey` | string | 上游密钥；可留空（本地 Ollama 等无需鉴权）。**永不出现在 API 响应里** |
| `apiKeyEnv` | string | 可选：当 `apiKey` 为空时，从该环境变量名读取密钥（适合不想把密钥落盘） |
| `name` | string | 模型 ID（传给上游的 `model` 字段） |
| `temperature` | number | `0`–`2`，默认 `0.2`；非流式请求会同时带 `response_format: {type:"json_object"}`（模型不支持时自动退化为纯文本） |

### 1.3 配置更新语义（`POST /api/config`）

- 只更新传入的 `profile`（默认 `api`），未传字段保留原值；`baseUrl` 必须合法、`name` 不能为空、`temperature` 必须在 `0`–`2`。
- `apiKey`：传非空字符串则更新；不传或传空则**保留原值**；`clearApiKey: true` 则清空。
- 落盘方式：写临时文件 `.config.tmp-*` → `rename` 原子替换；随后原地更新内存配置并**热重载**（无需重启网关或 WPS）。
- `profile=api` 时同步更新顶层 `model`。
- 响应返回脱敏后的配置（`hasApiKey` / `apiKeyMasked`）与 `mcpConfig`，绝不回显明文密钥。

### 1.4 配置示例

**Ollama（本机）**

```json
{
  "port": 8788,
  "host": "127.0.0.1",
  "suite": "wps",
  "allowWrite": true,
  "model": {
    "provider": "openai-compatible",
    "baseUrl": "http://127.0.0.1:11434/v1",
    "apiKey": "",
    "name": "qwen2.5:14b",
    "temperature": 0.2
  },
  "modelProfiles": {
    "api": {
      "label": "Ollama",
      "provider": "openai-compatible",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "apiKey": "",
      "name": "qwen2.5:14b",
      "temperature": 0.2
    }
  }
}
```

**任意 OpenAI 兼容网关 / 云端 API**

```json
{
  "modelProfiles": {
    "api": {
      "label": "API",
      "provider": "openai-compatible",
      "baseUrl": "https://api.example.com/v1",
      "apiKey": "sk-replace-me",
      "name": "model-name",
      "temperature": 0.2
    }
  }
}
```

**密钥放环境变量（不落盘）**

```json
{ "apiKey": "", "apiKeyEnv": "MY_LLM_API_KEY" }
```

> 修改配置推荐两种方式：① 在 WPS 原生 AI 面板右上角 `⚙ 本地模型` 浮层里改（自动测试连接并热重载）；② `curl -X POST http://127.0.0.1:8788/api/config -H "content-type: application/json" -d '{...}'`。

---

## 2. 环境变量

所有变量均在**启动网关 / runner / watchdog 的进程环境**中读取；`DSH_*` 前缀是宿主运行时契约名，保留不变。

### 2.1 功能开关（回退 / 对照用）

| 变量 | 默认 | 作用 | 关闭 / 回退效果 |
|---|---|---|---|
| `DSH_V2_CRYPTO` | 开启（未设或 `1`） | `gateway/v2-crypto.mjs` 对 `/api/v2/*` 做 AES-256-CBC 透明加解密 | `0` → 明文直通（对照 / 排障） |
| `DSH_ENT_REWRITE` | 开启（未设或 `1`） | `stage24_rewrite.js` P0 仅对 `kcopilotentrylite.dll` 的 `personalaibus` 改写为本地网关 | `0`（或 runner `--no-ent-rewrite`）→ 恢复官方权益弹窗 |
| `DSH_ENTITLEMENT_STUB` | 开启（未设或 `1`） | `entitlement-stub.mjs` 放行 `/privilege_auth/v2/*` 等权益前置接口 | `0` → 返回 404，走官方链路 |
| `DSH_PDF_LOCAL_OCR` | 开启（未设或 `1`，仅 win32） | `pdf-bridge.mjs` 扫描件 / 图片本地 OCR（`extract-winocr.ps1`） | `0` → 关闭 OCR，扫描件回退降级提示 |
| `DSH_PDF_EXT_UPLOAD` | 开启（未设或 `1`） | `/office/v5/ai/ext/file/*` 真实本地上传协议（uploads / parts / complete / info / cancel） | `0` → 退回 v1.2.3 及更早的 degraded 兜底 |
| `DSH_SHIM_DISABLE` | 未设 | runner 不安装 `stage31_network.js` 主世界 shim（等价 `--no-shim`，归因实验用） | `1` → 历史侧栏 / PDF / PPT shim 不注入 |

### 2.2 行为调优

| 变量 | 默认 | 作用 |
|---|---|---|
| `GATEWAY_PORT` | `config.port`（8788） | 覆盖网关监听端口（隔离自测用） |
| `DSH_COWORK_WRITE_TOOL` | `native` | Word 写入通道：`native`（默认，一次性原生写入）或 `native-stream`（生成期边收边写，实验模式） |
| `DSH_COWORK_MODEL_PROFILE` | `api` | WPS 面板 cowork 链路使用的模型档案名 |
| `DSH_COWORK_TOOL_TIMEOUT_MS` | `20000` | cowork 工具调用超时 |
| `DSH_COWORK_AUTO_COMPLETE` | 开启（`!== "0"`） | 工具调用后是否自动完成会话；`0` 关闭（调试用） |
| `DSH_COWORK_AUTO_COMPLETE_DELAY_MS` | `1200` | 自动完成延迟 |
| `DSH_COWORK_STREAM_DELAY_MS` | `35` | `native-stream` 分片写入间隔 |
| `DSH_COWORK_WORKDIR` | `%TEMP%\dsh-cowork` | cowork 临时工作目录 |
| `DSH_PARTS_AGG_WINDOW_MS` | `60000` | `ext/file/uploads/parts` 请求日志按 upload_id 聚合的时间窗（最小 1000） |
| `DSH_PDF_OCR_TIMEOUT_MS` | `20000` | 单次 OCR 总预算（最小 5000） |
| `DSH_PDF_OCR_MAX_PAGES` | `6` | 扫描 PDF 最多栅格化 / OCR 的页数 |
| `DSH_PDF_OCR_PYTHON` | 自动探测 | 指定带 PyMuPDF 的 Python 解释器（默认优先便携 `runtime\python312` / `runtime\python`） |
| `DSH_HISTORY_MAX_SESSIONS` | `500` | 历史会话存储上限 |
| `DSH_HISTORY_MAX_TURNS` | `200` | 单会话最大轮数 |
| `DSH_HISTORY_PASSTHROUGH` | 关闭 | 设 `1` 时历史侧栏改为透传官方（需 `wps_sid`） |
| `COWORK_PASSTHROUGH` | 关闭 | 设 `1` 时 cowork 请求透传官方（默认本地实现优先） |
| `DSH_HISTORY_ALLOW_RESET` | 关闭 | 设 `1` 允许历史存储重置（开发 / 自测用） |
| `WPS_LOCAL_AI_CACHE` | `<项目>/.cache/helper` | OfficeHelper 编译缓存目录 |

### 2.3 日志与路径覆盖

| 变量 | 默认 | 内容 |
|---|---|---|
| `DSH_GATEWAY_CONFIG` | `gateway/config.json` | 配置文件路径（隔离自测指向临时文件） |
| `DSH_HOOK_DIR` | `hook/` | hook 证据目录（`hook-status` 读取源） |
| `DSH_GATEWAY_LOG` | `hook/gateway.log` | 网关控制台日志镜像（脱敏，stage50） |
| `DSH_WPS_REQ_LOG` | `hook/wps_requests.jsonl` | WPS 侧打到网关的每个请求（头部脱敏；parts 聚合） |
| `DSH_MODEL_CALL_LOG` | `hook/gateway_model_calls.jsonl` | 每次 `callModel` 的元信息（不记 prompt / 密钥 / Cookie） |
| `DSH_PDF_OCR_LOG` | `hook/pdf_ocr.log` | 本地上传 / OCR 审计字段（不落 OCR 全文） |
| `DSH_COWORK_WS_LOG` | `hook/cowork_ws.jsonl` | cowork WebSocket 帧日志 |
| `DSH_DIAG13_LOG` | `hook/stage33_diag13.jsonl` | 停止草稿探针轨迹 |
| `DSH_PDF_UPLOAD_DIR` | `.cache/pdf-uploads` | PDF 上传临时目录 |
| `DSH_HISTORY_FILE` | `.cache/ai-sessions.json` | 历史会话存储 |
| `DSH_COMPOSE_SAMPLES` | `hook/compose_samples.jsonl` | 收到的 `aigc/completions/compose` 样本（调试） |

### 2.4 诊断开关（常态不要开启）

| 变量 | 默认 | 作用 |
|---|---|---|
| `DSH_ENT_DIAG` | 关闭 | 只读权益探针（`[ENT DIAG]`），写 `hook/stage24_rewrite_<pid>.log`；不改任何返回值 |
| `DSH_ENT_DIAG2` | 关闭 | 只读加密 / 请求探针（`KAesEncrypt`、`createRequest`、QtCanUse body 白名单解析，敏感字段脱敏） |
| `DSH_OFFICE_DEBUG` | 关闭 | 设 `1` 把 OfficeHelper stderr 写入 `.cache/helper/helper-stderr.log` |
| `DSH_PDF_SHAPE_LOG` | 关闭 | 设 `1` 记录 PDF 请求形态日志 |
| `DSH_CONN_LOG` | 关闭 | 设 `1` 记录连接级调试日志 |

> 带诊断开关启动后 `selfcheck` 会显示 `diag` 状态，属正常；排查完毕请关闭。

### 2.5 自测 / 内部变量

| 变量 | 说明 |
|---|---|
| `DSH_TEST_WPS_PIDS` | 覆盖 `hook-status` 的 WPS 存活进程集合（隔离自测用，逗号分隔 pid） |
| `DSH_STAGE32_LIVE` | stage32 实机归因实验标记 |
| `DSH_COWORK_AUTO_PROMPTS` | JSON 数组，自测时自动注入的 prompt 序列 |
| `WPS_AI_GATEWAY` | **MCP Server** 连接的网关地址，默认 `http://127.0.0.1:8788` |
| `WPS_SID` | 仅当使用 `lingxi_*` 灵犀通道时需要（会话 Cookie 值，仅内存使用，不落日志） |

---

## 3. 运行时文件与日志

### 3.1 运行时状态文件（`hook/`）

| 文件 | 写入方 | 内容 |
|---|---|---|
| `hook/hook.pid` | runner | 当前 runner PID（优雅退出时清理） |
| `hook/hook.stop` | `stop-hook.ps1` / `install.bat uninstall` | 存在即触发 runner 与 watchdog 优雅退出 |
| `hook/hook_watchdog.heartbeat` | watchdog（约每 5s） | `{pid, tsUtc, runnerPid, wpsRunning, mode, interval}`；>60s 未更新 → 黄色告警 |
| `hook/selfcheck.json` | runner | 每个 pid 的 hook 点自检结果、`pids`、`stalePids`（FIFO 上限 50）、`accountPolluted` 等 |
| `.cache/ai-sessions.json` | `history-store.mjs` | 历史会话（cowork 每轮 user / assistant 入库） |
| `.cache/pdf-uploads/` | `pdf-bridge.mjs` | PDF 上传临时文件（按需清理） |
| `.cache/helper/helper-<hash>/office-helper.exe` | `helper-client.mjs` | 按需编译的 OfficeHelper（hash 取自 `OfficeHelper.cs` 内容） |

### 3.2 日志文件

| 文件 | 内容 | 关键字段 |
|---|---|---|
| `hook/gateway.log` | 网关控制台镜像（脱敏） | `[time] ...`，`apiKey/token/cookie/authorization/wps_sid` 一律 `***` |
| `hook/wps_requests.jsonl` | WPS 侧每个打到网关的请求 | `{at, method, url, headers(脱敏), body(≤20000 字符)}`；parts 聚合为 `{aggregated:true, upload_id, parts_count, bytes_total, first_at, last_at}`；`/api/v2/*` 附 `v2Decoded{keys,plainLen,symbol,hasPrompt}` |
| `hook/gateway_model_calls.jsonl` | 每次模型调用 | `{at, path, model, ms, ok, degraded, replyLen}` |
| `hook/pdf_ocr.log` | PDF 上传 / OCR 审计 | `{at, key, bytes, contentType, kind, textLen, byOcr, langUsed, elapsedMs, pages[], truncated}`；`kind:"ext-upload"` 另含 `chunks, file_id` |
| `hook/cowork_ws.jsonl` | cowork WebSocket 帧 | 帧方向、类型、工具调用结果（`native-onAIReply` 的 `ok/orderOk/newOnly/protFinal` 等） |
| `hook/stage24_rewrite_<pid>.log` | 每 pid 的 P0/P1/P2 注入日志 | `[P0 REWRITE]` / `[P0 ent-passthru]` / `[P1 REWRITE]` / `[P2 blocked]` / `[ENT DIAG]` |
| `hook/hook_runner.out.log` / `.err.log` / `.exit.log` | runner 自身输出 / 退出原因 | 含 `exit reason=idle-no-wps` 等 |
| `hook/hook_watchdog.log` | watchdog 状态迁移 | `started pid=...` / `stopped pid=...` / `mode=active|idle-no-wps` |
| `hook/archive/` | 历史归档（不删除） | 如 `wps_requests.oversize-20261224.log` |

> 所有日志仅存本机 `hook/`；敏感头脱敏后落盘，不记录 prompt 全文、OCR 全文、明文密钥、Cookie、`wps_sid`。

### 3.3 健康检查端点

| 端点 | 用途 |
|---|---|
| `GET http://127.0.0.1:8788/api/health` | `{ok:true, product:"wps-local-ai", version:"0.1.0"}` |
| `GET /api/hook-status` | 网关 / runner / watchdog 心跳 / 挂接 WPS / P0-P2 计数 / selfcheck 一致性 / `standby` / `mode` / `warnings` |
| `GET /api/config` | 脱敏配置 + `mcpConfig` |
| `GET /api/ui/config` | 独立本地设置页（`gateway/config-ui.html`，仅回环；Word/Excel/PPT 通用，也可用 `scripts\open-model-settings.cmd` 打开） |
| `GET /api/ui/settings-overlay.js` | 原生 WPS AI 面板注入的设置浮层脚本（顶部 `⚙ API 设置` 提示条 + 右下角按钮） |
| `hook\start-hook.bat status` | 上述信息的人类可读汇总（黄色 = 告警） |

---

## 4. 常用运维命令

```bat
:: 安装（含运行时探测、初始化配置、可选 Startup 快捷方式）
install.bat

:: 启停
hook\start-hook.bat start
hook\start-hook.bat status
hook\start-hook.bat stop

:: 卸载（优雅停止 hook / watchdog / 网关，保留 config.json）
install.bat uninstall

:: WPS 升级后校验
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

```powershell
# 带诊断开关临时启动（排查权益 / 加密问题）
$env:DSH_ENT_DIAG = '1'; $env:DSH_ENT_DIAG2 = '1'
.\hook\start-hook.bat start
```
