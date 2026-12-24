# 安全与隐私模型

> 适用版本：v1.2.5 · 本文描述 wps-local-ai 在本机的信任边界、数据流与已实施的防护措施。

## 1. 设计定位与威胁模型

wps-local-ai 是**单机、单用户、本机回环**工具：它在操作者自己的 Windows 会话内把 WPS AI 的模型调用指向本机 OpenAI 兼容 API。

- **假设可信**：本机当前登录用户、本机管理员、`gateway/config.json` 中配置的上游模型服务。
- **不在防护范围**：已取得本机用户权限的恶意软件、键盘记录器、被篡改的 Node/Python 运行时、用户主动配置的不可信上游模型。
- **明确不做**：不监听外网、不提供远程访问、不采集遥测、不上传任何文档内容到本项目自有服务器（唯一的外部网络调用是**你自己配置的模型上游**，以及可选的官方透传 / 灵犀通道）。

## 2. 网络边界

| 组件 | 监听 / 出站 | 说明 |
|---|---|---|
| 网关 `gateway/server.mjs` | 入站仅 `127.0.0.1:8788`（`config.host` 默认回环） | CORS `*` 是为让本机 WPS WebView 访问；**不要**把 `host` 改成 `0.0.0.0` |
| 模型调用 | 出站 → `modelProfiles.api.baseUrl`（你配置的本机或云端 OpenAI 兼容 API） | 文档正文 / prompt 只发给该上游 |
| 加载项桥 / 灵犀通道 | 仅当使用 `wps_ai_chat` / `lingxi_*` 工具时 | `lingxi_*` 需要 `wps_sid`（环境变量 `WPS_SID` 或 `gateway/lingxi-credential.json`，不入库） |
| 官方透传 | 仅当显式设置 `COWORK_PASSTHROUGH=1` / `DSH_HISTORY_PASSTHROUGH=1` | 默认关闭，本地实现优先 |
| MCP Server | 仅出站到 `http://127.0.0.1:8788`（`WPS_AI_GATEWAY` 可改） | stdio 进程，由外部 Agent 拉起 |
| OCR | 纯本地 `Windows.Media.Ocr` | 内容不出本机 |

## 3. 对 WPS 安装目录与系统零侵入

- **不修改** `D:\Users\WPS Office\<ver>` 下任何文件。
- **不改** hosts、不装证书、不改系统代理、不注册 `schtasks`（开机自启仅在用户 Startup 目录创建快捷方式，需用户确认）。
- Hook 通过 Frida 运行时注入进程内存，进程退出即消失；不写注册表、不落地补丁。
- 卸载走 stop 文件协议 + 优雅 `script.unload` / `session.detach`，**零 `taskkill`**；关闭网关或卸载 hook 后 WPS 自动回到官方云 AI。

## 4. 密钥与凭证

| 凭证 | 存放 | 保护 |
|---|---|---|
| 模型 `apiKey` | `gateway/config.json`（`.gitignore` 排除；或 `apiKeyEnv` 指向环境变量） | `/api/config` 与 `/api/models` 永不返回明文：只返回 `hasApiKey` 与 `apiKeyMasked`（如 `sk-***abcd`）；`/api/config/test` 错误信息中 `apiKey` 被替换为 `<redacted>`；MCP 侧 `scrubSecret` 二次防护 |
| `wps_sid`（可选，仅灵犀通道） | 环境变量 `WPS_SID` 或 `gateway/lingxi-credential.json`（不入库） | 仅内存注入请求头；不写日志；`wps_requests.jsonl` 头部 `cookie|token|authorization|sid|secret|key` 一律 `<redacted>` |
| WPS 客户端 Cookie / token | 不读取、不落盘、不转发 | 网关只处理 WPS 主动发来的请求；透传模式 `wps_sid` 也仅内存拼接，日志用 `redactUrl` |

> 发布仓库与冻结快照均不含 `config.json`、`lingxi-credential.json`、日志、截图、夹具（`MANIFEST.md` 记录禁止文件复扫 0 命中）。

## 5. 日志与数据最小化

| 日志 | 记录 | 不记录 |
|---|---|---|
| `hook/wps_requests.jsonl` | 方法、URL、脱敏头、body（≤20000 字符，二进制以 `<binary N bytes>` 代替） | 明文 Cookie / token / authorization / sid / secret / key；parts 请求体（聚合为计数摘要） |
| `hook/gateway_model_calls.jsonl` | `at, path, model, ms, ok, degraded, replyLen` | prompt 全文、回复全文、密钥、Cookie |
| `hook/pdf_ocr.log` | `at, key, bytes, contentType, kind, textLen, byOcr, langUsed, elapsedMs, pages[], truncated`（ext-upload 另含 `chunks, file_id`） | OCR 全文、原始文件内容、密钥、Cookie |
| `hook/gateway.log` | 控制台日志镜像（`apiKey/token/cookie/authorization/wps_sid` 替换为 `***`） | 同上 |
| `hook/stage24_rewrite_<pid>.log` | P0/P1/P2 计数与诊断行（`DSH_ENT_DIAG` 开启时的只读探针，body 字段白名单 + 脱敏） | 账号 / 云盘服务改写（白名单外零接触） |
| `hook/selfcheck.json` | hook 点命中情况、pids、stalePids | 任何凭证 |

- PDF 上传临时文件落 `.cache/pdf-uploads/`，按需清理；OCR 只在内存与临时目录处理。
- 历史会话（`.cache/ai-sessions.json`）只存本机，供 WPS 原生历史侧栏使用。

## 6. Hook 白名单与「不污染」约束

- P0 只改写 AI 服务域名（`aiapichatserver` / `aiapichatserverv5` 等）与 `kcopilotentrylite.dll` 的 `personalaibus` 调用；账号、云盘（`account` / `drivekdocscn`）等服务**绝不改写**。
- P2 非白名单请求一律 `[P2 blocked]`；`/api/hook-status` 与 `selfcheck` 对 `polluted > 0` 输出黄色告警。
- 所有 Hook / 注入均 `try/catch` 并保留原调用回退；白名单外零接触。

## 7. 回退与对照

| 开关 | 关闭后 |
|---|---|
| `DSH_ENTITLEMENT_STUB=0` | 权益桩关闭，返回 404 走官方链路 |
| `DSH_ENT_REWRITE=0` / `--no-ent-rewrite` | P0 `personalaibus` 改写关闭，恢复官方权益弹窗 |
| `DSH_V2_CRYPTO=0` | `/api/v2/*` 明文直通（对照） |
| `DSH_PDF_LOCAL_OCR=0` | 关闭本地 OCR |
| `DSH_PDF_EXT_UPLOAD=0` | 关闭 ext/file 上传协议，退回旧 degraded 行为 |
| 关闭网关 / `install.bat uninstall` | WPS 恢复官方云 AI，本机不残留任何改动 |

## 8. 已知边界与注意事项

- 网关无鉴权（本机回环即信任边界）：同一台机器上的其他本地进程可访问 `127.0.0.1:8788`。多用户共享主机时请勿保留网关常驻。
- `config.json` 含明文 `apiKey`（或改用 `apiKeyEnv`）；请确保项目目录权限仅限当前用户。
- 上游模型服务由你选择：文档内容会发送到该服务，请自行评估其隐私政策。
- 本项目的权益接口 Mock / 网关权益桩仅在本机回环模拟授权档位；请遵守 WPS 软件许可与所在组织规定。
- 扫描件 OCR 使用系统自带引擎，识别文本可能含误字；不要把 OCR 结果当作原文引用。

## 9. 报告问题

发现安全问题请通过仓库 Issue 或私下渠道联系维护者（`lismc33`），不要在公开 Issue 中粘贴 `config.json`、密钥、Cookie、`wps_sid` 或含敏感内容的日志。
