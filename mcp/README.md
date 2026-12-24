# MCP 与 WPS 面板统一配置说明（stage32 / 任务 3）

## 一、同一后端、同一模型

| 组件 | 读取位置 | 结果 |
|---|---|---|
| WPS 面板（cowork WS，`gateway/cowork-bridge.mjs`） | `selectedModel({modelProfile: DSH_COWORK_MODEL_PROFILE \|\| "api"})` → `gateway/config.json.modelProfiles.api` | `hy4flash-free[WorkBuddy,WorkBuddyIntl]` @ `http://127.0.0.1:3065/v1` |
| MCP `api_chat`（`mcp/wps-ai-mcp.mjs`） | `POST /api/chat {modelProfile:"api"}` → 同一个 `selectedModel()` | 同上 |
| MCP `wps_ai_status.models` | `GET /api/models` | `default:"api"`, profiles.api 同上 |

两者都**只**经由网关 `http://127.0.0.1:8788` 访问模型；MCP 侧不保存任何模型配置（唯一例外是 `WPS_AI_GATEWAY` 环境变量可改网关地址）。

实测（2026-12-20 20:02 / 20:50，`hook\stage32_mcp_probe.py` 驱动 stdio JSON-RPC）：

```text
initialize -> {"protocolVersion":"2024-11-05","serverInfo":{"name":"wps-ai-mcp","version":"0.1.0"}}
tools/list  -> ['wps_ai_status','wps_ai_chat','lingxi_chat','lingxi_models','lingxi_balance','api_chat','wps_doc_status','wps_doc_command']
wps_ai_status.models.profiles.api.name = hy4flash-free[WorkBuddy,WorkBuddyIntl]
api_chat (3.4s–3.8s) isError=False -> 我是DSH，腾讯混元Hy执行引擎。
```

## 二、`wps_ai_status` 暴露的字段（stage32 新增 `hook` 块）

```json
{
  "gateway": "http://127.0.0.1:8788",
  "health": { "ok": true, "product": "dsh-wps-local-ai" },
  "modelProfile": "api",
  "models": { "default": "api", "profiles": { "api": { "baseUrl": "...", "name": "..." } } },
  "hook": {
    "runnerPid": 12940, "runnerAlive": true,
    "watchdog": "running (inferred from log)", "watchdogPid": 2528,
    "attachedWps": [1084, 5108, 14816, 15168, 16796, 21888],
    "counters": { "p0": 290, "p1": 0, "p2": 0, "p2blocked": 1, "p2polluted": 0, "polluted": 0 },
    "selfcheck": { "hooks": { "ksolite!KDomainMgr::getDomainUrl (P0)": true, "...": true }, "accountPolluted": false, "drivekdocscnPolluted": false, "shimEnabled": true },
    "warnings": []
  },
  "diag": {...}, "bridge": {...}
}
```

数据来源：网关新增 `GET /api/hook-status`（读取 `hook\hook.pid`、`hook_watchdog.log`、`stage24_rewrite_<pid>.log`、`selfcheck.json`），与 `start-hook.bat status` 同一口径。

**告警语义**：`warnings` 非空 = 需要人工关注（runner 未运行 / watchdog 停止 / 某 hook 点未命中 / account 或 drivekdocscn 被改写 / 非白名单污染）。

## 三、在各 Agent 中注册 MCP Server

MCP Server 为零依赖 stdio（JSON-RPC 2.0），命令：`D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\node.exe <项目>\mcp\wps-ai-mcp.mjs`。

### 3.1 WorkBuddy（`%USERPROFILE%\.workbuddy\mcp.json`）

```json
{
  "mcpServers": {
    "wps-ai": {
      "type": "stdio",
      "command": "D:\\nodejs\\node.exe",
      "args": ["D:\\AI agent\\WPS AI\\dsh-wps-local-ai\\mcp\\wps-ai-mcp.mjs"]
    }
  }
}
```

### 3.2 ZCode / 其它标准 MCP 客户端

```json
{
  "mcpServers": {
    "wps-ai": {
      "command": "D:\\nodejs\\node.exe",
      "args": ["D:\\AI agent\\WPS AI\\dsh-wps-local-ai\\mcp\\wps-ai-mcp.mjs"],
      "env": { "WPS_AI_GATEWAY": "http://127.0.0.1:8788" }
    }
  }
}
```

### 3.3 DSH

DSH 当前通过 `~/.dsh/tool-manager.json` 管理工具组；外部 stdio MCP 需按当前 DSH 版本的 MCP 连接方式登记（本机 `profiles/web/cordis.patch.yml` 目前为空数组）。登记后与上面相同：`command` = node 路径，`args` = `wps-ai-mcp.mjs` 路径。

> 本机实测：三端共用同一网关 `127.0.0.1:8788` 与同一 `modelProfiles.api`；`hook\stage32_mcp_probe.py` 是不依赖任何客户端的直连验证脚本。

## 四、启停顺序

| 操作 | 命令 | 说明 |
|---|---|---|
| 启动（全部） | `hook\start-hook.bat start` | 探测 `/v1/models`，必要时拉起网关；启动 runner（等待所有 wps.exe）与 watchdog |
| 状态 | `hook\start-hook.bat status` | 网关 / runner / watchdog / 挂接 WPS / P0 P1 P2 / 污染 / **启动自检（黄色告警）** / 最近 tool-result |
| 停止（只停 hook） | `hook\stop-hook.ps1` 或 `start-hook.bat stop` | stop 文件协议，逐 pid `script.unload()` → `session.detach()`，**不 taskkill**，不动网关与 WPS |
| 网关单独重启 | 结束 `node ...gateway\server.mjs` 后 watchdog 15s 内自动拉起，或 `start-hook.bat start` | runner 与网关互不依赖 |
| 完全回退官方 | `start-hook.bat stop` + 结束网关 | hook 卸载后 `getDomainUrl` 不再改写，官方 AI 立即可用（stage31 §6.2 实测） |

## 五、模型切换

只改 `gateway\config.json` 的 `modelProfiles.api`（`provider / baseUrl / apiKey 或 apiKeyEnv / name / temperature`），重启网关后 WPS 面板与 MCP `api_chat` 同时生效。`DSH_COWORK_MODEL_PROFILE=<key>` 可让面板单独使用其它 profile（MCP 仍默认 `api`）。

## 六、自测

```powershell
$env:PYTHONPATH='D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\python312'
& "$env:APPDATA\uv\python\cpython-3.12.14-windows-x86_64-none\python.exe" hook\stage32_mcp_probe.py
```

输出 `tools/list`、`wps_ai_status`（含 `hook.warnings`）与一次 `api_chat` 回复。
