# wps-local-ai 文档中心

> 适用版本：**v1.2.5**（2026-12-24）· 宿主基线：**WPS Office 12.1.0.30323 个人版 x64** · 网关：`http://127.0.0.1:8788`

**wps-local-ai**（WPS AI 模型接管 · 方案 A）让 WPS 原生 AI 界面继续作为入口，把背后的模型调用替换为本机 OpenAI 兼容模型：

- **Word**「帮我写」/ 历史会话 / 原生面板 `⚙ 本地模型` 设置浮层（热重载）
- **Excel**「AI 写公式」「AI 条件格式」
- **PPT** 演示 AI（大纲、单页正文、备注、校对、配色）
- **PDF**「全文总结」「划选解释」，以及**扫描件**（无文字层）的本地离线 OCR 摘要
- 同一套能力通过独立 **MCP Server v0.2.0**（15 个工具）暴露给 DSH / WorkBuddy / ZCode / Claude Desktop / Cursor 等外部 Agent

## 文档地图

| 文档 | 适合谁 | 内容 |
|---|---|---|
| [../README.md](../README.md) | 所有人 | 项目介绍、一键安装、首次配置、日常使用、安全与卸载 |
| [INSTALL.md](INSTALL.md) | 首次使用者 | 一键安装、API Key 配置入口、自启动、升级核验与卸载详细步骤 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 想理解原理的开发者 / 维护者 | 组件与进程模型、四条 AI 请求链路、权益与加密层、数据流、关键约束 |
| [CONFIGURATION.md](CONFIGURATION.md) | 部署与运维 | `gateway/config.json` 字段、全部环境变量、日志与运行时文件、配置示例 |
| [GATEWAY_API.md](GATEWAY_API.md) | 集成开发者 | 本地管理 API、OpenAI 兼容端点、WPS 协议路由、curl 示例 |
| [SECURITY.md](SECURITY.md) | 安全审查 / 企业 IT | 本机回环边界、密钥与日志脱敏、不改安装目录/hosts/证书、回退路径 |
| [FAQ.md](FAQ.md) | 使用者 | 安装、模型配置、版本兼容、隐私、卸载与回退等常见问题 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 贡献者 | 目录规范、自测矩阵、隔离环境变量、编码约束、发布流程 |
| [CHANGELOG.md](CHANGELOG.md) | 所有人 | v1.0.0 → v1.2.5 版本历史与变更要点 |
| [../mcp/README.md](../mcp/README.md) | 外部 Agent 使用者 | MCP v0.2.0 的 15 个工具完整参数参考与注册方式 |
| [WPS_AI模型接管_方案A_完整文档.md](WPS_AI模型接管_方案A_完整文档.md) | 深度维护者 | 完整设计文档：核心机制、RVA / 导出名、阶段验收、踩坑记录（约 98 KB） |

## 推荐阅读路径

- **第一次使用**：README 顶部「🚀 快速开始」→ [FAQ.md](FAQ.md) → [CONFIGURATION.md](CONFIGURATION.md) 的「配置示例」
- **日常运维 / 排障**：README「四、故障排查」→ [CONFIGURATION.md](CONFIGURATION.md) 的「日志与运行时文件」→ [FAQ.md](FAQ.md)
- **接入外部 Agent**：README「快速开始 · 方式二」→ [../mcp/README.md](../mcp/README.md) → [GATEWAY_API.md](GATEWAY_API.md)
- **二次开发 / 适配新版 WPS**：[ARCHITECTURE.md](ARCHITECTURE.md) → [DEVELOPMENT.md](DEVELOPMENT.md) → 主设计文档 §3 / §4 / §6
- **安全与合规审查**：[SECURITY.md](SECURITY.md)

## 版本口径

- 当前版本 **v1.2.5**（2026-12-24，stage42–54）；冻结快照 `release/v1.2.5-20261224/`（见仓库根 `MANIFEST.md`）。
- 本仓库文档以 **v1.2.5 + WPS 12.1.0.30323** 为实测基线；RVA、导出名、固定 AES Key/IV 均绑定该版本，WPS 升级后请先运行 `hook/verify-after-upgrade.ps1`。
- 环境变量族前缀保留 `DSH_*`：它是宿主运行时的契约名（项目曾名 `dsh-wps-local-ai`），**不是**项目名；项目名与仓库名统一为 `wps-local-ai`。

## 文档约定

- 文档全部为 UTF-8；`hook/*.ps1`、`*.bat` 脚本保持 ASCII-only（Windows PowerShell 5.1 兼容）。
- 文中 `<PROJECT_DIR>` / `<WPS_INSTALL_DIR>` 等占位符请替换为本机实际路径。
- 日志字段、错误码、环境变量名以源码为准；如文档与源码不一致，以源码为准并欢迎提 Issue。
