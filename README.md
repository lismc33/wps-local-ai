# wps-local-ai — WPS AI 模型接管（方案 A）v1.2.5（2026-12-24，覆盖 stage42–54）

**换脑不换脸**：保留 WPS 12.1.0.30323 原生 AI 界面（Word 帮我写 / 历史会话 / Excel 表格 AI / PPT 演示 AI / PDF AI），把背后的模型调用替换为本机 OpenAI 兼容 API，并在原生面板内置 `⚙ 本地模型` 设置浮层（热重载）；同一能力通过独立 MCP v0.2.0 暴露给 DSH / WorkBuddy / ZCode，并提供无环境便携一键安装与卸载。
完整设计文档：`docs\WPS_AI模型接管_方案A_完整文档.md`；各阶段验收：`hook\stageNN_*acceptance.md`（v1.1.0 收官验收：`hook\stage41_release_v1.1.0_acceptance.md`；stage42 权益桩：`hook\stage42_acceptance.md`；stage43：`hook\stage43_acceptance.md`；stage44：`hook\stage44_acceptance.md`；stage45：`hook\stage45_acceptance.md`；stage46：`hook\stage46_acceptance.md`；stage47：`hook\stage47_acceptance.md`；stage48（v1.2.0 发布验收）：`hook\stage48_acceptance.md`；stage49（v1.2.1 条件格式闭环）：`hook\stage49_acceptance.md`；stage50–52（v1.2.2/v1.2.3 扫描件 OCR 与原生 UI 定位）：`hook\stage50_acceptance.md` §九/§十；stage53（v1.2.4 扫描件 ext/file 本地上传协议实机闭环）：`hook\stage53_acceptance.md`；**stage54（v1.2.5 收尾清理）：`hook\stage53_acceptance.md` §九**）；冻结快照：`release\v1.2.5-20261224\MANIFEST.md`（历史：`release\v1.2.4-20261224\`、`release\v1.2.3-20261224\`、`release\v1.2.2-20261223\`、`release\v1.2.1-20261223\`、`release\v1.2.0-20261222\`、`release\v1.1.0-20261221\`、`release\v1.0.0-20261220\`）。

> 📚 **文档导航**：[文档中心](docs/README.md) · [架构总览](docs/ARCHITECTURE.md) · [配置参考](docs/CONFIGURATION.md) · [网关 API](docs/GATEWAY_API.md) · [安全与隐私](docs/SECURITY.md) · [常见问题](docs/FAQ.md) · [开发与自测](docs/DEVELOPMENT.md) · [变更记录](docs/CHANGELOG.md) · [MCP 工具参考](mcp/README.md)

## 🚀 快速开始

<details>
<summary><b>方式一：原生 WPS AI 界面（换脑不换脸）—— 点击展开</b></summary>

1. `install.bat` 一键便携安装（可选创建用户级 Startup 快捷方式 `WPS-Local-AI.lnk`；缺 Python/Frida 自动降级 Gateway+MCP 模式）
2. 打开 WPS 原生 AI 面板（Word「帮我写」/ Excel「AI 写公式」「AI 条件格式」/ PPT 演示 AI / PDF「全文总结」「划选解释」）
3. **设置 API**：新版右侧「WPS AI 帮你创作」（`lingxi.wps.cn`）以及 Word / Excel / PPT / PDF 的每个原生 AI 面板顶部都有蓝色提示条 **`⚙ API 设置：<模型名>`**，右下角也有蓝色 **`⚙ API 设置`** 按钮（旧版「DSH AI」侧边栏已移除）；点击后填 OpenAI 兼容 Base URL / API Key / 模型名 → 保存即生效（热重载，无需重启）。也可直接打开 **`http://127.0.0.1:8788/api/ui/config`** 或运行 `scripts\open-model-settings.cmd`

> 支持的 WPS 版本：**WPS Office 12.1.0.30323 个人版 x64**（实机验收基线；升级后运行 `hook/verify-after-upgrade.ps1`，健康基线 OK=32/RETEST=0/FAIL=0）
</details>

<details>
<summary><b>方式二：MCP Server（供 DSH / WorkBuddy / ZCode / Claude Desktop / Cursor 等外部 Agent 调用）—— 点击展开</b></summary>

零 npm 依赖的 stdio JSON-RPC 2.0 MCP Server（`mcp/wps-ai-mcp.mjs`，v0.2.0，共 **15 个工具**）：

- 状态 / 配置 / 模型（3）：`wps_ai_status`、`wps_ai_settings`、`wps_ai_models`
- AI 对话与灵犀通道（5）：`api_chat`、`wps_ai_chat`、`lingxi_chat`、`lingxi_models`、`lingxi_balance`
- 文档操作（7，封装 OfficeHelper）：`wps_doc_status`、`wps_doc_read`、`wps_doc_write`、`wps_sheet_ops`、`wps_ppt_ops`、`wps_doc_export_pdf`、`wps_doc_command`

注册配置示例（任意支持 MCP 的 Agent）：

```json
{
  "mcpServers": {
    "wps-ai": {
      "command": "node",
      "args": ["<项目目录>/mcp/wps-ai-mcp.mjs"],
      "env": { "WPS_AI_GATEWAY": "http://127.0.0.1:8788" }
    }
  }
}
```

两种方式共用同一网关 `127.0.0.1:8788` 与同一 `modelProfiles.api` 模型配置：面板聊天与 Agent 调用走同一个本地模型。
</details>


## 一、能力边界（v1.2.5 现状：四件套 Word / Excel / PPT / PDF 全部 ✅ + 扫描件 OCR（stage53 起 ext/file 本地上传协议实机闭环）；核心验收见各 stage 验收）

| 能力 | 状态 | 说明 |
|---|---|---|
| Word「帮我写」生成 → 写入当前文档（stage24–33/35） | ✅ | cowork WebSocket 协议 + `WpsBlankDraft.onAIReply/onAIReplyFinished` 原生写入（`DSH_COWORK_WRITE_TOOL=native` 默认） |
| 生成期真流式写入文档 | ✅ 可选 | `DSH_COWORK_WRITE_TOOL=native-stream`：模型 SSE 边收边按 HTML 块 `onAIReply`；**默认仍为 native**（见已知限制 ②） |
| 历史会话侧栏（列出 / 查看 / 删除 / 冷页面） | ✅ | 网关实现 `/office/v5/ai/sessions/*` + `encryption/info`；侧栏请求经 stage31 主世界 shim 直达网关（shim 是唯一通路，stage32 已证） |
| 原生 WPS AI 界面内置「设置」入口 + 热重载 | ✅ | `stage31_network.js` 按页面白名单在原生 WPS AI 面板注入 `⚙ 本地模型` 浮层（`gateway\settings-overlay.js`），支持本地 OpenAI 兼容 API 配置、连通性测试与模型拉取、原子落盘热重载（免重启生效）、MCP JSON 一键复制及 Hook 运行状态摘要（stage35） |
| 停止 / 重新生成 | ✅ / ⚠ | 停止走官方「停止确认」链路；宿主会丢弃未完成草稿（见已知限制 ②） |
| 关网关 / 卸 hook → 官方 AI 可用 | ✅ | 卸载即恢复；无 hosts / 证书 / 代理改动；不改 WPS 安装目录 |
| 自检按存活进程收敛 | ✅ | `selfcheck.pids == attachedWps == 存活 wps`；死 pid 进 `stalePids`（FIFO 上限 50）；三者不一致 → 黄色 WARNING（stage33/34） |
| runner / watchdog 互为守护 + WPS 门控待机 | ✅ | 无 WPS 进程（`wps.exe`/`et.exe`/`wpspdf.exe`/`wpp.exe`）时 watchdog 进入 `idle-no-wps` 待机（不拉起 runner，网关保持 UP 供 MCP）；runner 连续无 WPS ≥60s（`--idle-exit-seconds`）优雅退出；开 WPS 后自动切回 `active` 并拉起 runner；心跳 >60s → 黄色告警（stage33/34/44） |
| MCP 独立产品化（15 个工具，v0.2.0） | ✅ | 零依赖 stdio JSON-RPC 2.0，与面板共用 `127.0.0.1:8788` 与 `modelProfiles.api`；支持 `wps_ai_status`/`wps_ai_settings`/`wps_ai_models`/`api_chat` 及完整文档操作（`wps_doc_read`/`wps_doc_write`/`wps_sheet_ops`/`wps_ppt_ops`/`wps_doc_export_pdf`/`wps_doc_command`），离线友好提示（stage36，`mcp\README.md`） |
| 复制消息 / 官方「完成-撤销」操作条 | △（已缓解） | cowork 模式宿主无原生复制入口（#8）；已通过右上角 `⚙ 本地模型` 浮层「复制本次结果」按钮及胶囊条一键「复制」按钮提供本地一键复制（`GET /api/last-reply`） |
| 便携一键安装与卸载（无环境办公电脑） | ✅ | `install.bat` → `scripts\setup-portable.ps1`（严格 ASCII-only）：优先便携 `runtime\node.exe` / `runtime\python`，默认不注册旧 `addins\*` 侧边栏，缺 Python/Frida 自动降级为 Gateway + MCP 模式，可选创建用户级 Startup 快捷方式（零管理员权限 / 无 `schtasks`）；`install.bat uninstall` 优雅卸 hook（零 `taskkill`）并清理快捷方式与网关（stage37） |
| **Word 文字 AI（帮我写 / 历史会话 / 设置浮层）** | ✅（stage24–33 / stage35） | P0 域名改写 `aiapichatserver`/`aiapichatserverv5` + cowork WS + `WpsBlankDraft` 原生写入 + 主世界 shim 历史侧栏 + 设置浮层 |
| **Excel 表格 AI（写公式 / 修公式 / 解释公式 / 条件格式 / 图表洞察）** | ✅（写公式实机闭环 stage47/48；条件格式实机闭环 stage49） | 复用 P0 `aiapichatserver`/`aiapichatserverv5`（零污染）+ `gateway\v2-crypto.mjs`（`/api/v2/*` AES-256-CBC 透明加解密，`DSH_V2_CRYPTO=0` 可关闭）+ `gateway\ai-encryption.mjs`（原生 V5 SPKI RSA + 24B-IV AESGCM）+ `gateway\et-bridge.mjs`；实机「AI 写公式」输出 `=SUM(A1:A10)` 并求值 `550`（`hook\stage48_shots\01_et_formula.png`）；实机「AI 条件格式」`A6:A10` 标红（COM `FormatConditions.Count=1`、`Interior.Color=255`、`AppliesTo=$A$1:$A$10`，`hook\stage49_shots\01_et_conditional.png`） |
| **PPT 演示 AI（大纲生成 / 单页正文 / 演讲备注 / 校对 / 风格配色）** | ✅（stage39 实机闭环通过） | `stage31_network.js` `wppMainShim` 主动替换 `WpsRequestImpl`（`11757`/`22888`）、`WpsEncryptRequestImpl`（`49035`/`57300`）与 `LoadRequest`（`10229`/`38454`）严格白名单转发 + `gateway\wpp-bridge.mjs` 接管 `/office/v5/ai/generator/slides/*`、`/slides/*`、`/wpp/proof/*` + V5 AESCBC+RSA 透明加解密与 `aigc/completions/compose` SSE + 设置浮层挂载；真机「AI 检查校对」已实证 `x-client-component: wpp` 闭环返回且面板正常渲染，隔离自测 `stage39_ppt_selftest.mjs` 8/8 通过（stage39） |
| **PDF AI（伴读问答 / 全文总结 / 划词解释翻译 / 推荐问题 / 校对检索 / 扫描件 OCR + ext/file 本地上传协议）** | ✅（全文总结 + 划选解释实机全链路通过，stage47/48；扫描件 OCR stage50；**扫描件原生 UI「全文总结」实机闭环 stage53**） | 双目录逆向 `kwebaipdfinsight` 与 `kpdfaigcbox` + `stage31_network.js` `pdfMainShim`（含 `karticlewebcloudsummary`）+ `gateway\pdf-bridge.mjs`；stage46 打通带 `context_info` 的「划选解释」；stage47 实现本地 PDF 上传会话（`upload_url_batch` + `PUT /local/pdf-upload/:id` → `.cache\pdf-uploads\` + 纯 JS PDF 文本提取）与 `kdocs_pdf_docsummerize` 本地模型摘要，stage48 默认模式实机复验「全文总结」与「划选解释」均端到端闭环（`hook\stage48_shots\03_pdf_summarize.png`、`04_pdf_explain.png`）；stage50 扫描件/图片走本地离线 OCR（`gateway\extract-winocr.ps1`，Windows.Media.Ocr + 2× 预放大；扫描 PDF 先经便携 PyMuPDF 逐页栅格化，总预算 20s、默认前 6 页），OCR 正文进入「全文总结」，审计落 `hook\pdf_ocr.log`；**stage53 实现 `/office/v5/ai/ext/file/{uploads,uploads/parts,uploads/complete,info,uploads/cancel}` 真实本地协议（`kaichatclient.DLL` 认 `chunk_size=4MB`，1p 2 片/2p 3 片，complete 后按文本 PDF 同款路径出摘要，实机 1p/2p 闭环 `hook\stage53_shots\01/02_*.png`；`DSH_PDF_EXT_UPLOAD=0` 回退旧 degraded 行为）**，自测 6/6（`gateway\stage53_extfile_upload_selftest.mjs`） |
| 统一权益桩、P0 权益改写与证据日志（stage42–46） | ✅（实机放行 + 回退对照通过） | `gateway\entitlement-stub.mjs` 放行 `/privilege_auth/v2/can_use` 等（`DSH_ENTITLEMENT_STUB=0` 可关）；stage45 在 `stage24_rewrite.js` P0 增加 `personalaibus` 调用方限定改写（仅 `kcopilotentrylite.dll` 生效，其余模块 `[P0 ent-passthru]`，可用 `DSH_ENT_REWRITE=0` / `--no-ent-rewrite` 关闭回退对照）；stage46 新增 `hook\gateway_model_calls.jsonl` 脱敏模型调用证据日志与 `shouldLog` 精细白名单（记录 `/api/v2/*` 与 404 `/office/v5/ai/*`）；验收见 `hook\stage45_acceptance.md`、`hook\stage46_acceptance.md`；stage52 QtCanUse 只读 body 探针定论：`kpdfaisearch.dll` 的 can_use 为 `wps_pdf_smartsearch` 背景调用（不改白名单），`wps_pdf_docsummerize` can_use 由 `kcopilotentrylite.dll` 发起（bodyLen=737）并经 P0 改写放行 |

## 二、目录

```text
install.bat  便携一键安装/卸载入口（转发至 scripts\setup-portable.ps1；严格 ASCII-only + CRLF）
scripts\   setup-portable.ps1（安装/降级/卸载）  autostart-launcher.ps1（Startup 静默启动器）  stage37_install_selftest.ps1（PATH 隔离验收）  open-model-settings.cmd（打开独立 API 设置页，stage55）  install/uninstall-wps-addins.ps1（旧加载项脚本，已废弃）
gateway\   server.mjs（HTTP/WS 网关；/api/config 热重载与 /api/config/test 探测；/api/ui/settings-overlay.js；/api/ui/config 独立与 ?embed=1 嵌入设置页 config-ui.html；/api/hook-status 一致性校验；/api/diag13；DSH_GATEWAY_LOG 控制台日志镜像落盘，stage50）
           et-bridge.mjs（表格 AI 路由）  wpp-bridge.mjs（演示 AI 路由）  pdf-bridge.mjs（PDF AI 路由）  settings-overlay.js（原生 AI 面板设置浮层）
           cowork-bridge.mjs（cowork 协议 + 写入 + DIAG1x 探针）  model-client.mjs（SSE）  history-store.mjs  ai-encryption.mjs
           v2-crypto.mjs（/api/v2/* AES-256-CBC 透明加解密，stage47）  entitlement-stub.mjs（统一权益桩，stage42）  extract-winocr.ps1（扫描件本地 OCR：Windows.Media.Ocr + 2× 预放大，stage50）  stage42_template\entry_cfg_687822.json（function_list 模板兜底，stage48）
           stage46_logging_selftest.mjs  stage46_pdf_local_selftest.mjs  stage47_v2_crypto_selftest.mjs  stage49_condfmt_selftest.mjs  stage50_ocr_selftest.mjs  stage50_gatewaylog_selftest.mjs  stage52_docsummerize_ocr_selftest.mjs  stage53_extfile_upload_selftest.mjs  stage42/43/38/39/40/35/32/29/26 selftest  config.example.json（config.json 不入库）
hook\      start-hook.bat（start/status/stop）  wps_ai_hook.py（Frida runner：收敛自检 / 自愈 watchdog / 优雅卸载）  stage24_rewrite.js（P0/P1/P2）  stage31_network.js（主世界 shim + 白名单设置入口注入）  hook_watchdog.ps1（心跳 + 单实例）  stop-hook.ps1  status-hook.ps1  verify-after-upgrade.ps1（升级三态报告）  stage33_diag13_flow.ps1
           stage42..53_acceptance.md / stage42..50_diag_report.md + stage53_diag_report.md（阶段验收与诊断；v1.2.0 发布验收：stage48_acceptance.md；v1.2.1：stage49_acceptance.md；v1.2.2/v1.2.3：stage50_acceptance.md §九/§十；v1.2.4：stage53_acceptance.md；v1.2.5（stage54 收尾）：stage53_acceptance.md §九）  stage49_dis.py（ketaiconditionalformat 只读静态分析）  stage49_ui.py / stage50_ui.py（实机验收 Win32 驱动）
mcp\       wps-ai-mcp.mjs（v0.2.0 零依赖 stdio MCP，15 工具）  stage36_mcp_selftest.mjs（全隔离端到端自测）  README.md
docs\      README.md（文档中心）  ARCHITECTURE.md（架构总览）  CONFIGURATION.md（配置参考）  GATEWAY_API.md（网关 API）  SECURITY.md（安全与隐私）  FAQ.md（常见问题）  DEVELOPMENT.md（开发与自测）  CHANGELOG.md（变更记录）  WPS_AI模型接管_方案A_完整文档.md（完整设计文档）
release\   v1.2.5-20261224\（当前冻结快照 + MANIFEST.md）  v1.2.4-20261224\  v1.2.3-20261224\  v1.2.2-20261223\  v1.2.1-20261223\  v1.2.0-20261222\  v1.1.0-20261221\  v1.0.0-20261220\（历史快照）
```

## 三、便携安装、卸载与启停

```bat
install.bat                   :: 一键便携安装：探测 runtime\node.exe 与 Python/Frida → 初始化配置 → 起网关与门控 watchdog → 可选建用户级 Startup 快捷方式 → 打印 MCP JSON（默认不注册旧加载项）
install.bat --with-addins     :: 同上，并额外注册旧 DSH AI 侧边栏加载项（一般无需使用）
install.bat uninstall         :: 完整卸载：优雅停止 hook/watchdog（零 taskkill）→ 停止本项目网关 → 删除 Startup 快捷方式 → 清理旧加载项（保留 config.json，恢复官方 WPS AI）

hook\start-hook.bat start     :: 探测网关 → 校验 Python/Frida（缺失自动降级 MCP-only）→ 有 wps.exe 时起 runner，无 wps.exe 时仅起门控 watchdog 待机（幂等）
hook\start-hook.bat status    :: 网关 / runner / watchdog 心跳 / 挂接 WPS / P0 P1 P2 / selfcheck 一致性（黄色 = 告警）
hook\start-hook.bat stop      :: 优雅卸载：逐 pid script.unload → session.detach，不 taskkill，不动 WPS
```

> **无 Python/Frida 办公电脑自动降级**：`install.bat` 与 `hook\start-hook.bat start` 在检测不到 Python 或 Frida 时不会报错中断，自动跳过原生面板 Hook 并明示进入 **Gateway + MCP 模式**，外部 Agent 仍可通过 `mcp\wps-ai-mcp.mjs` 完整操作 WPS 文档与本地模型。
> **开机自启（无需管理员权限）**：安装时询问是否在用户级启动目录（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`）创建 `WPS-Local-AI.lnk`（调用 `scripts\autostart-launcher.ps1`），全程不注册 `schtasks`。

健康检查：`http://127.0.0.1:8788/api/health`、`/api/status`、`/api/hook-status`（含 `standby`、`mode`、`wpsRunning`、`consistency` 与 `watchdogHeartbeat`）、`/api/config`（脱敏读取/热重载更新，绝不返回明文 `apiKey`）。
**本地模型热重载设置（stage35）**：打开 WPS 原生 AI 面板（「帮我写」或「历史会话」侧栏）后，右上角会自动挂载 `⚙ 本地模型` 悬浮按钮，可直接在面板内修改 Base URL / API Key / 模型名 / Temperature、测试连接并拉取模型列表、一键复制 MCP `mcpServers` 配置及查看 Hook 运行状态；点击「保存并立即生效」后原子写入 `gateway\config.json` 并原地热重载内存配置，无需重启网关或 WPS。
运行时文件：`hook\hook.pid`（runner 自登记，优雅退出时自动清理）、`hook\hook_watchdog.heartbeat`（`pid` / `tsUtc` / `runnerPid` / `wpsRunning` / `mode` / `interval`，每 ~5s）、`hook\selfcheck.json`（含 `stalePids`，FIFO 上限 50）。

**WPS 门控待机说明（stage34）**：
- 未运行 `wps.exe` 时，watchdog 自动进入 `mode=idle-no-wps` 待机态，不拉起 `wps_ai_hook.py`，但**网关保活不受影响**（MCP 随时可用）；若 runner 已启动，连续无 WPS 达 `--idle-exit-seconds`（默认 `60s`，`0` 为禁用）后自动优雅退出并记录 `exit reason=idle-no-wps`。
- 此时执行 `hook\start-hook.bat status` 会显示 `[status] standby: mode=idle-no-wps ...` 与 `watchdog heartbeat: ... mode=idle-no-wps wpsRunning=False runnerPid=0`，`/api/hook-status` 返回 `standby: true` 且 `warnings: []`（不触发黄色告警）。
- 启动 WPS 后，watchdog 在下一次轮询（≤15s）自动切回 `mode=active` 并拉起 runner，心跳 `runnerPid` 回填真实 PID；若 WPS 存活但 runner 未运行，仍按原逻辑输出黄色告警。

## 四、故障排查

| 现象 | 看哪里 | 处理 |
|---|---|---|
| 面板「网络异常」/ 历史侧栏「网络异常」 | `start-hook.bat status` 的 gateway 行；`hook\wps_requests.jsonl` 是否有 `encryption/info` | 网关未起 → `start-hook.bat start`；无 `encryption/info` → SDK 未初始化（面板未打开） |
| `selfcheck: hook point NOT hit -> …`（黄色） | `hook\selfcheck.json`、`hook\stage24_rewrite_<pid>.log` | WPS 升级后导出名 / RVA 变化：跑 `hook\verify-after-upgrade.ps1`，按提示重定位；期间 AI 回退官方 |
| `consistency: selfcheck.pids has dead pid(s) …`（黄色） | `/api/hook-status` 的 `consistency` | runner 自检未收敛（旧 runner？）：`start-hook.bat stop` → `start` |
| `hook processes: 0`（黄色） | `hook\hook_runner.exit.log` | watchdog ≤15s 自动拉起；若 60s 仍为 0 看 `hook_runner.err.log` |
| `watchdog heartbeat … gone / stale`（黄色） | `hook\hook_watchdog.log` | runner 会在 ≤10s 内重新拉起 watchdog；若持续，手动 `start-hook.bat start` |
| `non-whitelist polluted > 0` / `[P0 POLLUTION]` | `stage24_rewrite_<pid>.log` | 立即 `start-hook.bat stop`，按 stage23/24 复盘 sret 布局 |
| 生成后文档字数为 0 | `hook\cowork_ws.jsonl` 的 `tool-done native-onAIReply` `ok/orderOk/newOnly/protFinal` | 看 `parsed.error`；常见为面板视图不在 task_panel 或 `WpsBlankDraft` 不可用 |
| 停止后正文丢失 | 见已知限制 ②（宿主行为，非故障） | 需要保留内容请等待生成完成，或改用 `native`（默认）一次性写入 |
| WPS 崩溃 `0xc0000409` | 事件查看器 Application Error | 铁律：一个 pid 一个 Frida session，绝不并行 unload；只用 stop 文件协议 |
| Excel/PDF AI 入口仍弹「开通大会员」权益框 | `hook\wps_requests.jsonl` 有无 `/privilege_auth/v2/can_use`（`x-client-component=pdf/et`）；`hook\stage24_rewrite_*.log` 有无 `pdfShim` / `etEntShim` 与 `[ENT DIAG] fn=CheckAIPrivilegeForbid ret=...` | 有 `can_use` 记录仍弹窗 → 确认返回 `reason_code=1001`、网关未被 `DSH_ENTITLEMENT_STUB=0` 关闭且 `OPTIONS` 预检返回 204；无 `can_use` 记录且 `[ENT DIAG] ret=1` → 原生前置拦截；页面未注入 shim → 检查是否误传 `--no-shim` 以及 `V8 probe` 的 `href/pdfShim/etEntShim` |
| 权益框疑似本桩或 shim 误放行 / 需要对照官方行为 | — | 设 `DSH_ENT_REWRITE=0`（或 runner 传 `--no-ent-rewrite`）关闭 P0 `personalaibus` 改写，或设 `DSH_ENTITLEMENT_STUB=0` 关闭网关权益桩，即可回退官方权益弹窗做对照 |
| Excel AI 写公式 / 条件格式无响应或报 60003 | `hook\wps_requests.jsonl` 的 `/api/v2/*`；`hook\gateway_model_calls.jsonl` | 确认未被 `DSH_V2_CRYPTO=0` 关闭（默认开启透明加解密）；若 WPS 升级变更固定 Key/IV，用 `DSH_ENT_DIAG2=1` 重跑 `KAesEncrypt` 只读探针复核后更新 `gateway\v2-crypto.mjs` |
| PDF 全文总结「服务器异常」/ 扫描件无摘要 | `hook\wps_requests.jsonl` 的 `sessions/create`、`upload_url_batch`、`PUT /local/pdf-upload/:id`、`kdocs_pdf_docsummerize`；扫描件另看 `hook\pdf_ocr.log` 的 `kind:"ext-upload"` 行（`byOcr/textLen/pages[]/truncated/langUsed/elapsedMs/chunks/file_id`） | 文本 PDF 与扫描件均走 `can_use → ext/file/uploads → parts(N) → complete → sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize`（stage53 实机闭环；扫描件正文来自 complete 时本地 OCR）；确认 `DSH_PDF_EXT_UPLOAD` 未被设 0（设 0 回退旧 degraded 行为，面板会显示「服务器异常」）；确认 `stage31_network.js` 含 `karticlewebcloudsummary` 白名单；识别质量边界见已知限制 8 |
| 确认某次回复是否真正调用了本地模型 | `hook\gateway_model_calls.jsonl`、`hook\wps_requests.jsonl` | 每次 `callModel` 结束会追加 `{at, path, model, ms, ok, degraded, replyLen}`（不记 prompt/密钥/Cookie，可用 `DSH_MODEL_CALL_LOG` 覆盖）；`wps_requests.jsonl` 已记录 `/api/v2/*` 与 404 的 `/office/v5/ai/*`；网关控制台日志可用 `DSH_GATEWAY_LOG` 镜像落盘（默认 `hook\gateway.log`，stage50） |
| 扫描件 PDF 全文总结空/想核查 OCR 是否工作 | `hook\pdf_ocr.log`（stage50/53 审计） | 每次本地上传追加 `{at,key,bytes,contentType,kind,textLen,byOcr,langUsed,elapsedMs,pages,truncated}`（ext/file 上传为 `kind:"ext-upload"` 另含 `chunks/file_id`；绝不落 OCR 全文/密钥/Cookie，可用 `DSH_PDF_OCR_LOG` 覆盖）；`byOcr=false` 且 `textLen=0` → 扫描件无字或引擎缺失；`DSH_PDF_LOCAL_OCR=0` 可整体关闭 OCR；预算/页数用 `DSH_PDF_OCR_TIMEOUT_MS`（默认 20000）与 `DSH_PDF_OCR_MAX_PAGES`（默认 6）调 |
| `hook\wps_requests.jsonl` 体积过大 / parts 记录太多 | `hook\archive\`（归档不删除） | stage53 起 `/office/v5/ai/ext/file/uploads/parts` 按 upload_id+60s 窗口聚合为 1 条摘要（`aggregated:true, parts_count, bytes_total`），不再逐条落盘；超大历史文件可手动移入 `hook\archive\` 保留证据（stage52 遗留 56.36MB/45,634 行已归档为 `wps_requests.oversize-20261224.log`）；窗口用 `DSH_PARTS_AGG_WINDOW_MS` 调 |
| 想采集权益/加密/上传前置诊断数据 | — | 带 `DSH_ENT_DIAG=1` / `DSH_ENT_DIAG2=1` 启动（PowerShell：`$env:DSH_ENT_DIAG='1'; $env:DSH_ENT_DIAG2='1'; .\hook\start-hook.bat start`），输出在 `hook\stage24_rewrite_<pid>.log` 的 `[ENT DIAG]`/`[ENT DIAG2]`（含 `KAesEncrypt`/`createRequest` 只读探针）与 `[P0 ENT REWRITE]` 行 |

**回退 / 诊断开关总表（v1.2.5）**

| 环境变量 | 默认 | 作用 | 关闭 / 回退效果 |
|---|---|---|---|
| `DSH_V2_CRYPTO` | 开启（未设或 `1`） | `gateway\v2-crypto.mjs` 对 `/api/v2/*` 请求/响应做 AES-256-CBC 透明加解密（`Content-MD5`） | 设 `0` 退回明文直通（用于对照 / 排障） |
| `DSH_ENT_REWRITE` | 开启（未设或 `1`） | `stage24_rewrite.js` P0 仅对 `kcopilotentrylite.dll` 发起的 `personalaibus` 做 `http://127.0.0.1:8788` 改写（`[P0 ENT REWRITE]`） | 设 `0`（或 runner `--no-ent-rewrite`）关闭改写 → 官方权益弹窗恢复（`hook\stage48_shots\05_rollback_ent_off.png`） |
| `DSH_ENTITLEMENT_STUB` | 开启（未设或 `1`） | `gateway\entitlement-stub.mjs` 放行 `/privilege_auth/v2/can_use` 等权益前置接口 | 设 `0` 关闭权益桩 → 返回 404 走官方链路 |
| `DSH_PDF_LOCAL_OCR` | 开启（未设或 `1`，win32） | `gateway\pdf-bridge.mjs` 扫描件/图片本地 OCR（`gateway\extract-winocr.ps1`，stage50） | 设 `0` 关闭 OCR → 扫描件回退降级提示 |
| `DSH_PDF_EXT_UPLOAD` | 开启（未设或 `1`，stage53） | `gateway\pdf-bridge.mjs` `/office/v5/ai/ext/file/*` 真实本地上传协议（uploads/parts/complete/info/cancel + 本地 OCR 接入） | 设 `0` 退回 v1.2.3 及更早的 degraded 兜底（扫描件面板显示「服务器异常」，可对照旧行为） |
| `DSH_PARTS_AGG_WINDOW_MS` | `60000` | `gateway\server.mjs` 对 `ext/file/uploads/parts` 请求日志按 upload_id 聚合的时间窗（stage53 降噪） | 仅调参；不影响业务行为 |
| `DSH_PDF_OCR_LOG` / `DSH_PDF_OCR_TIMEOUT_MS` / `DSH_PDF_OCR_MAX_PAGES` / `DSH_PDF_OCR_PYTHON` | `hook\pdf_ocr.log` / 20000 / 6 / 自动 | OCR 审计日志与预算/页数/栅格化 Python 覆盖 | 仅调参；不改行为 |
| `DSH_GATEWAY_LOG` | `hook\gateway.log` | 网关控制台日志镜像落盘（脱敏，stage50） | 不设即镜像到默认路径；删除文件即可重新落盘 |
| `DSH_ENT_DIAG` / `DSH_ENT_DIAG2` | 关闭 | 只读权益 / 加密 / 请求探针（不改任何返回值），日志写 `hook\stage24_rewrite_<pid>.log`；stage52 起 ENT_DIAG2 另对 `/privilege_auth/v2/can_use` 的 QtPost body 做白名单字段只读解析（QtCanUse，敏感字段脱敏） | 仅诊断用；**常态运行不要设置**（`selfcheck` 会显示 `diag`） |

## 五、已知限制

1. **#8 复制**：cowork 模式没有消息级「复制」入口，宿主限制；官方操作条（✓完成 ↺ 👍👎）仅在 AiServer/decision 模式挂载。**已缓解**：通过右上角设置浮层「复制本次结果」按钮（及胶囊条旁一键「复制」按钮，调用 `GET /api/last-reply`）提供本地一键复制。
2. **官方「停止确认」会丢弃未完成草稿**（stage33 `__DIAG13__` 实测闭合）：点「停止」→ 原生「停止确认」→ 点「继续停止」后 ≈0.6s，宿主在原生层撤销 AiStreamWriter 草稿（docLen 31 → 1），**不经过任何 JS 可见的 `onAIReplyFinished` 回调**；与之对照，我方主动调用 `onAIReplyFinished({aborted:true})` 时宿主会保留已写片（DIAG12）。因此不存在可拦截点：捕获阶段点击拦截器只能在点「停止」瞬间同步 finish，但前端随即先关 WS，网关无法在「继续停止」后再发起 finish；`persistPartial` + 30s COM 兜底在文档保护期（prot=3）内写入失败（`document is protected`）。**结论：不可拦截，正式记为已知限制；`DSH_COWORK_WRITE_TOOL` 默认保持 `native`，`native-stream` 为实验模式。**
3. **P2 hits=0**：历史侧栏走 shim `fetch`，不经宿主 `KxJSApiNetworkHandler`；P2a 保留待命，`hits>0` 不作为验收项。
4. **停止确认对话框**：官方 stop 会弹「停止确认」，需人工点击「继续停止」（自动化可用 `hook\stage32_stopconfirm.ps1`，坐标按 12.1.0.30323 实测，升级需重测）。
5. UI 自动化：多次 hide/show 后物理键盘偶发不能输入；输入框像素定位在非空文档 / 不同窗口尺寸下不稳定（stage33 实测），请用空白文档 + `stage33_diag13_flow.ps1` / `stage28_ui.ps1`。
6. **权益前置拦截与 P0 改写（stage45/46）**：`kcopilotentrylite.dll` 发起的原生 `personalaibus` `/privilege_auth/v2/can_use` 已通过 P0 调用方限定改写放行（`DSH_ENT_REWRITE=0` 或 `--no-ent-rewrite` 可一键回退对照）；其余模块走 `[P0 ent-passthru]` 零污染。
7. **Excel `aiapichatserver` `/api/v2/*` 与 V5 `AESGCM` 加密信道（stage47 已解决）**：已通过只读探针 `KAesEncrypt` 定位固定 32B Key / 16B IV AES-256-CBC，并在纯网关侧 `gateway\v2-crypto.mjs` 实现透明加解密（`DSH_V2_CRYPTO=0` 可关），同时修复原生 `kaichatclient.DLL` 的 SPKI RSA 公钥格式、24B UTF-8 `nonce` AESGCM IV 与单行紧凑 JSON 响应（消除 60003）。Excel「AI 写公式」已实机闭环（若未来 WPS 升级变更 Key/IV，用 `DSH_ENT_DIAG2=1` 重跑 `KAesEncrypt` 只读探针复核，把新 Key/IV 写入 `gateway\v2-crypto.mjs` 的 `V2_AES_KEY` / `V2_AES_IV` 并复跑 `gateway\stage47_v2_crypto_selftest.mjs`）。
8. **PDF 本地文件「全文总结」与扫描件 OCR 边界（stage47/50/53 现状）**：文本 PDF 走 `sessions/create → upload_url_batch → PUT /local/pdf-upload → kdocs_pdf_docsummerize` 实机闭环（stage47/48）；**扫描件（无文字层）原生 UI「全文总结」在 stage53 起走网关本地 ext/file 上传协议（uploads → parts(1p 2 片/2p 3 片) → complete → 本地 OCR → 同款摘要路径），1p/2p 实机闭环（`hook\stage53_shots\01/02_*.png`）**；OCR 引擎为 `gateway\extract-winocr.ps1`（Windows.Media.Ocr + 2× 预放大，扫描 PDF 先便携 PyMuPDF 逐页栅格化，总预算 20s、默认前 6 页、12000 字符封顶）；注意：合成文本图自测可见 OCR 误字噪声（字符切分/替换），低质量扫描件（倾斜/低对比/手写）误字率会显著升高，OCR 正文仅供本地模型摘要参考，不落盘任何全文；ext complete 后客户端仍按官方路径重传一次（PUT /local/pdf-upload，二次 OCR ~1.7s），结果一致（客户端固有双路由，见 `hook\stage53_diag_report.md` §六）。
9. **Excel「AI 条件格式」客户端渲染（stage49 已解决）**：根因是 `ketaiconditionalformat.dll` 的 `qingqiu_codex` 响应路径（`0x2da00` → `0x2e530` → 虚执行器 `0x2d190`）**不去除 ``` 围栏、且无条件在脚本尾部追加 `Macro();` 后整体 eval**；stage48 版网关返回「围栏 + function Macro + 尾部 Macro();」构成非法 JS（`vcall ret=0`），规则从未落表。stage49 已改为返回纯 JS（`function Macro(){...}`，无围栏、无尾部调用），并把确定性回退脚本颜色修正为 BGR 语义（红底 `255` / 白字 `16777215`）。实机复验：`vcall ret=1` → COM `FormatConditions.Count=1`、`AppliesTo=$A$1:$A$10`、`Interior.Color=255`，A6:A10 标红（`hook\stage49_shots\01_et_conditional.png`）。注意：点「完成」后的「已完成标记」提示条极短（连拍未捕获），验收以 COM 规则实测为准；`ketaiconditionalformat.dll` RVA（探针/静态结论）绑定 12.1.0.30323，升级后需用 `hook\stage49_dis.py` 重新定位并以 `DSH_ENT_DIAG2=1` 复验 `vcall ret=1`。
10. **parts 日志聚合摘要的 `upload_id` 记为 `unknown`（stage53 已知小项）**：`/office/v5/ai/ext/file/uploads/parts` 的 AESGCM 加密 body 在日志聚合器不做解密，`gateway\server.mjs` 聚合摘要行（`gateway\server.mjs:581`）的 `upload_id` 记为 `unknown`（`aggregated/parts_count/bytes_total/时间窗` 统计不受影响，仅影响按 upload_id 精确检索日志）；如需明文需在日志器内解密，收益低故不做，`gateway\server.mjs` 行为不变（见 `hook\stage53_acceptance.md` §八-1 与 `gateway\stage53_extfile_upload_selftest.mjs` 注释）。

## 六、WPS 升级后必做

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

输出每个 hook 点 / 端点 / WS 握手 / 实时状态的 **OK / RETEST / FAIL** 三态报告，末行 `VERDICT`：
- `OK`：无需操作；`RETEST`：按提示重跑 `stage23_foff2rva.py`（P1/P2b RVA）、`stage31_cef_static.py`（V8 槽位）或打开文档让实时自检确认；`FAIL`：先 `stop`，重定位后再 `start`，期间 AI 自动回退官方云。
脚本只读（pefile 解析导出表 / RVA + HTTP 探测），不注入、不改安装目录。报告落盘 `%TEMP%\dsh-verify-after-upgrade.json`。

**WPS 升级后 Key/IV 复核方法**（`/api/v2/*` 固定 AES 密钥）：带 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 重启后触发一次 Excel「AI 写公式」，在 `hook\stage24_rewrite_<et_pid>.log` 读取 `[ENT DIAG2] KAesEncrypt::aesEncryptCBCMode` 只读探针输出的 Key/IV 与前 5 次调用；与 `gateway\v2-crypto.mjs` 中 `V2_AES_KEY` / `V2_AES_IV` 比对，如变化则更新并重跑 `gateway\stage47_v2_crypto_selftest.mjs`（探针只读，不修改任何原生行为）。

## 七、约束（必须遵守）

- 不改 `D:\Users\WPS Office\<ver>` 下任何文件；不动 hosts / 证书 / 系统代理；`schtasks` 注册需用户明确同意（本版本未注册）。
- 所有地址按「模块基址 + 导出名 / RVA」运行时解析，禁止硬编码绝对地址。
- 所有 Hook / 注入 try/catch + 保留原调用回退；白名单外零接触。
- 不读不传 `wps_sid` / Cookie；日志含 Cookie 只存本地 `hook\` 且脱敏（`redactUrl` / `clean`）。
- 允许本机权益接口 Mock / 网关权益桩（授权档位模拟）：回退路径（关网关 / 卸 hook → 官方 AI）必须保留。
- 自测一律使用隔离环境变量：`DSH_COWORK_WS_LOG` / `DSH_WPS_REQ_LOG` / `DSH_GATEWAY_CONFIG` / `DSH_HISTORY_FILE` / `DSH_HOOK_DIR` / `DSH_DIAG13_LOG` / `DSH_GATEWAY_LOG` / `DSH_PDF_OCR_LOG` / `DSH_PDF_UPLOAD_DIR`。
- Windows PowerShell 5.1 按 ANSI 读取无 BOM 的 UTF-8 脚本会破坏行尾：`hook\*.ps1` / `.bat` 保持 **ASCII-only**（`.bat` 使用 CRLF）。
