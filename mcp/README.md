# WPS AI 独立 MCP Server（`wps-ai-mcp` v0.2.0）

零 npm 依赖的 stdio **JSON-RPC 2.0** MCP Server（仅依赖 Node.js 内置模块），对接本地网关 `http://127.0.0.1:8788`，向 DSH / WorkBuddy / ZCode / Claude Desktop / Cursor 等外部 Agent 暴露 WPS AI 对话、本地模型热配置与 Word / Excel / PPT 文档读写及 PDF 导出能力。

---

## 一、协议与安全边界

| 项目 | 约定 |
|---|---|
| 传输协议 | 标准 stdio JSON-RPC 2.0（`protocolVersion: 2024-11-05`，`serverInfo: { name: "wps-ai-mcp", version: "0.2.0" }`）；`stdout` 严格仅输出 JSON-RPC 帧，诊断日志仅写 `stderr` |
| 依赖要求 | 零 npm 依赖（仅使用 Node.js 内置模块），优先使用项目自带便携 `runtime\node.exe` |
| 网络边界 | 仅连接本机网关 `http://127.0.0.1:8788`（可通过环境变量 `WPS_AI_GATEWAY` 覆盖，不直连外网） |
| 鉴权与脱敏 | 网关本地回环无外部暴露；`wps_ai_settings` / `wps_ai_models` / `wps_ai_status` **绝不回显明文 `apiKey` 或 `wps_sid`**（网关脱敏 + MCP 侧二次 `scrubSecret` 防护） |
| 离线体验 | 当本地网关未启动或端口不可达（`ECONNREFUSED` / 超时）时，返回可读中文提示（指引运行 `hook\start-hook.bat start` 或启动 `gateway\server.mjs`），MCP 进程保持存活不崩溃 |
| 同一后端 | MCP 与 WPS 原生 AI 面板共用同一网关与 `gateway\config.json` 的 `modelProfiles.api`；通过 `wps_ai_settings(action="update")` 修改配置后原子落盘并立即热重载生效 |

---

## 二、完整工具清单（共 15 个，100% 向后兼容）

### 2.1 状态、配置与模型（3 个）

| 工具名 | 网关端点 | 核心参数 | 说明 |
|---|---|---|---|
| `wps_ai_status` | `/api/health`, `/api/models`, `/api/diag`, `/api/ai-bridge/status`, `/api/hook-status` | 无 | 查看网关健康、模型档案、hook runner / watchdog 状态（含 `standby`/`mode`）、挂接 WPS PID、P0/P1/P2 计数、自检 `warnings` 与加载项桥状态 |
| `wps_ai_settings` | `GET/POST /api/config`, `POST /api/config/test` | `action` (`get`\|`update`\|`test`), `profile`, `baseUrl`, `apiKey`, `clearApiKey`, `name`, `temperature`, `label`, `provider` | 读取脱敏配置与 `mcpConfig`、原子热更新模型配置、或测试上游连通性与可用模型列表（绝不回显明文 `apiKey`） |
| `wps_ai_models` | `GET /api/models`（可选 `POST /api/config/test`） | `fetchUpstream` (boolean), `profile` | 列出网关已配置的模型档案；`fetchUpstream=true` 时同时探测上游返回实时可用模型 ID 列表 |

### 2.2 AI 对话与灵犀通道（5 个）

| 工具名 | 网关端点 | 核心参数 | 说明 |
|---|---|---|---|
| `api_chat` | `POST /api/chat`（SSE） | `prompt`*, `app` (`wps`\|`et`\|`wpp`), `sessionId`, `modelProfile` | 调用本地网关 `modelProfiles.api`（与 WPS cowork 面板同源），可联动读写当前 WPS 文档 |
| `wps_ai_chat` | `POST /api/ai-bridge/chat` | `prompt`*, `app`, `timeoutMs` | 驱动 WPS 客户端内官方 WPS AI 会话（依赖加载项桥与 `window.Extention.CommonAI`） |
| `lingxi_chat` | `POST /api/lingxi/chat` | `text`*, `model`, `reasoningEffort`, `timeoutMs` | 调用 WPS 灵犀官方 Agent cowork WebSocket 通道（需本机配置 `wps_sid`） |
| `lingxi_models` | `GET /api/lingxi/models` | 无 | 列出 WPS 灵犀当前账号可用的模型 key 与计划信息 |
| `lingxi_balance` | `GET /api/lingxi/balance` | 无 | 查询 WPS 灵犀账号当前积分余额 |

### 2.3 文档操作工具（7 个，封装 `OfficeHelper`）

| 工具名 | 映射 `OfficeHelper` 命令 | 核心参数 | 说明 |
|---|---|---|---|
| `wps_doc_status` | `status`（`GET /api/status`） | 无 | 读取当前 WPS/Office 进程与已打开文档列表 |
| `wps_doc_read` | `read` | `app` (`wps`\|`et`\|`wpp`\|`word`\|`excel`\|`ppt`), `doc`, `from`, `count`, `table`, `sheet`, `range`, `slide`, `full` | 读取当前打开的 Word 段落/表格、Excel 工作表/区域、PPT 幻灯片大纲与文本 |
| `wps_doc_write` | `edit`（`insert_paragraphs` / `replace_text`）+ 可选 `save` | `mode` (`append`\|`insert`\|`replace`), `doc`, `text`/`items`, `where`, `para`, `expect`, `style`, `find`, `replace`, `all`, `matchCase`, `save` | 对当前 Word 文档执行末尾追加、锚点插入段落或全文查找替换 |
| `wps_sheet_ops` | `read` / `edit`（`write_range`, `add_sheet`, `rename_sheet`, `delete_sheet`, `insert_rows`, `delete_rows`, `autofit`, `format_range`）+ 可选 `save` | `action`*, `doc`, `sheet`, `range`, `values`, `name`, `row`, `count`, `format`, `save` | 对当前 Excel 工作簿执行高频读写、公式写入、工作表与行列管理及格式化 |
| `wps_ppt_ops` | `read` / `edit`（`add_slide`, `set_text`, `add_textbox`, `set_notes`, `delete_slide`, `duplicate_slide`）+ 可选 `save` | `action`*, `doc`, `slide`, `full`, `at`, `to`, `layout`, `title`, `body`, `notes`, `shape`, `text`, `left`/`top`/`width`/`height`, `save` | 对当前 PPT 演示文稿执行读取、新增/复制/删除幻灯片、修改形状文本、添加文本框与备注 |
| `wps_doc_export_pdf` | `save`（`.pdf` 路径自动触发 Word `ExportAsFixedFormat(17)` / Excel `ExportAsFixedFormat(0)` / PPT `SaveAs(32)`） | `outputPath`*（绝对路径且以 `.pdf` 结尾）, `app`, `doc`, `timeoutMs` | 将当前 Word / Excel / PPT 文档导出为 PDF（自动创建父目录） |
| `wps_doc_command` | 任意命令透传（`POST /api/office`） | `command`*, `args`, `timeoutMs` | 底层全量兜底工具，支持 `ping` / `status` / `open` / `read` / `edit` / `render` / `save` / `close` / `undo` / `view` / `settle` / `quit` / `card` |

---

## 三、在各 Agent 中注册 MCP Server（推荐便携 `runtime\node.exe`）

### 3.1 通用标准配置（WorkBuddy / ZCode / Cursor / Claude Desktop）

```json
{
  "mcpServers": {
    "wps-ai": {
      "command": "D:\\AI agent\\WPS AI\\dsh-wps-local-ai\\runtime\\node.exe",
      "args": ["D:\\AI agent\\WPS AI\\dsh-wps-local-ai\\mcp\\wps-ai-mcp.mjs"],
      "env": {
        "WPS_AI_GATEWAY": "http://127.0.0.1:8788"
      }
    }
  }
}
```

> 也可直接在 WPS 原生 AI 面板点击右上角 `⚙ 本地模型` 浮层，或调用 `wps_ai_settings(action="get")` 复制 `mcpConfig` 字段。

### 3.2 DSH

DSH 通过 `~/.dsh/tool-manager.json` 或对应版本的 MCP 配置登记，填入与上方一致的 `command`（`runtime\node.exe`）与 `args`（`mcp\wps-ai-mcp.mjs`）即可。

---

## 四、启停顺序与模型切换

| 操作 | 命令 | 说明 |
|---|---|---|
| 启动（全部） | `hook\start-hook.bat start` | 启动网关 + runner（挂接 WPS）+ watchdog（无 WPS 时自动待机，网关保持 UP 供 MCP） |
| 仅启网关（无 Hook） | `runtime\node.exe gateway\server.mjs` | 仅需 MCP 文档操作与 `api_chat` 时可单独运行网关 |
| 查看状态 | `hook\start-hook.bat status` | 查看网关 / runner / watchdog / 挂接 WPS / 自检告警 |
| 停止 Hook | `hook\start-hook.bat stop` | 优雅卸载 Hook，不动网关与 WPS |
| 热切换模型 | `wps_ai_settings(action="update", ...)` 或 WPS 面板 `⚙ 本地模型` | 原子写入 `gateway\config.json` 并原地热重载，WPS 面板与 MCP 同时立即生效 |

---

## 五、端到端自测

### 5.1 独立全隔离端到端自测（推荐，stage36）

```powershell
.\runtime\node.exe --check mcp\wps-ai-mcp.mjs
.\runtime\node.exe mcp\stage36_mcp_selftest.mjs
```

自动完成（使用临时 `DSH_GATEWAY_CONFIG`、临时网关端口、Mock 上游与静默临时 Word 文档，**不污染正式配置/日志/用户文档**）：
1. 协议握手：`initialize`（校验 `v0.2.0`）→ `notifications/initialized` → `ping` → `tools/list`（校验全部 15 个工具与 `inputSchema`）；
2. 配置与模型：`wps_ai_status`、`wps_ai_settings`（`get` / `update` / `test`，断言绝不含明文 `apiKey`）、`wps_ai_models`（含 `fetchUpstream: true`）；
3. 离线体验：指向空端口验证返回友好中文提示且 MCP 进程不崩溃；
4. 真机文档闭环：`wps_doc_status` → 静默新建临时 `.docx` → `wps_doc_write`（`append` + `replace`）→ `wps_doc_read` 回读校验 → `wps_doc_export_pdf` 校验 `%PDF-` 非空输出 → 清理临时文件；
5. `stdout` 纯净性校验（0 条非 JSON-RPC 杂输出）。

### 5.2 旧版直连探测脚本（连接正在运行的 8788 网关）

```powershell
$env:PYTHONPATH='D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\python312'
& "$env:APPDATA\uv\python\cpython-3.12.14-windows-x86_64-none\python.exe" hook\stage32_mcp_probe.py
```
