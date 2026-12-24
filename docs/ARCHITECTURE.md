# 架构总览

> 适用版本：v1.2.5（2026-12-24）· 宿主基线：WPS Office 12.1.0.30323 个人版 x64
> 本文是面向使用者的架构速览；逐 RVA / 逐 hook 点的细节见 [WPS_AI模型接管_方案A_完整文档.md](WPS_AI模型接管_方案A_完整文档.md) §3–§4。

## 1. 一句话架构

**换脑不换脸**：不改 WPS 安装目录、不动 hosts / 证书 / 系统代理。通过 Frida 在 WPS 进程内把白名单 AI 域名的解析改写到本机网关 `http://127.0.0.1:8788`，由零依赖 Node 网关把 WPS 私有协议翻译成本机 OpenAI 兼容模型调用，再按 WPS 期望的流式格式注回；写文档仍走 WPS 原生通道。

```mermaid
flowchart LR
  subgraph WPS["WPS Office 12.1.0.30323 (wps.exe / et.exe / wpp.exe / wpspdf.exe)"]
    UI["原生 AI 界面<br/>Word 帮我写 / 历史会话<br/>Excel AI / PPT AI / PDF AI"]
    WEB["AI WebView (CEF)<br/>stage31_network.js 主世界 shim<br/>+ ⚙ 本地模型 浮层"]
    NATIVE["原生模块 (DLL)<br/>kcopilotentrylite / kaichatclient<br/>ketaiconditionalformat / kpdfaigcbox ..."]
    UI --- WEB
    UI --- NATIVE
  end

  subgraph HOOK["Frida Hook (hook/)"]
    P0["P0 · KDomainMgr::getDomainUrl 改写<br/>白名单域名 → 127.0.0.1:8788"]
    P1["P1 · kbasewebapi 写入钩子<br/>WpsBlankDraft.onAIReply / onAIReplyFinished"]
    P2["P2 · 宿主 Network 层 (待命)"]
  end

  subgraph GW["本地网关 gateway/server.mjs (Node ≥20, 零 npm)"]
    ENT["entitlement-stub.mjs<br/>/privilege_auth/v2/* 放行"]
    CRY["ai-encryption.mjs · v2-crypto.mjs<br/>RSA/AESGCM · AES-256-CBC 透明加解密"]
    BR["cowork-bridge · et-bridge · wpp-bridge · pdf-bridge"]
    ADM["/api/* 本地管理 + /v1/* OpenAI 兼容"]
    OH["helper-client.mjs → office-helper.exe<br/>COM 读写 Word / Excel / PPT"]
  end

  subgraph MODEL["模型与外部"]
    LLM["本机/云端 OpenAI 兼容 API<br/>(modelProfiles.api)"]
    MCP["mcp/wps-ai-mcp.mjs<br/>stdio JSON-RPC 2.0 · 15 工具"]
    AGENT["DSH / WorkBuddy / ZCode / ..."]
  end

  WEB -- "shim fetch/XHR (白名单)" --> GW
  NATIVE -- "域名改写后直连 8788" --> GW
  P0 -.-> NATIVE
  P1 -.-> NATIVE
  GW --> CRY --> BR
  BR --> LLM
  BR --> OH
  AGENT --> MCP --> GW
  GW --> ADM
```

## 2. 进程模型

| 进程 | 启动方式 | 职责 | 生命周期 / 守护 |
|---|---|---|---|
| **网关** `gateway/server.mjs` | `install.bat` / `hook/start-hook.bat start` / `runtime\node.exe gateway\server.mjs` | HTTP + WebSocket 服务，监听 `127.0.0.1:8788`；承载所有 `/api/*`、`/v1/*` 与 WPS 协议路由；托管设置浮层 JS；落盘证据日志 | 常驻；无 WPS 时也保持 UP（MCP 随时可用） |
| **hook runner** `hook/wps_ai_hook.py` | 由 watchdog 或 `start-hook.bat start` 启动（仅检测到 WPS 进程时） | Frida attach 每个 `wps/et/wpp/wpspdf` 进程：注入 `stage24_rewrite.js`（P0/P1/P2）与 `stage31_network.js`（主世界 shim + 设置浮层）；写 `hook/selfcheck.json` | 一个 pid 一个 session；连续无 WPS ≥ `--idle-exit-seconds`（默认 60s）优雅退出；`hook.stop` 文件触发优雅卸载（零 `taskkill`） |
| **watchdog** `hook/hook_watchdog.ps1` | `start-hook.bat start` | 每 ~15s 轮询：写心跳 `hook/hook_watchdog.heartbeat`；无 WPS 进程时进入 `idle-no-wps` 待机（不拉起 runner），WPS 出现后切回 `active` 并拉起 runner；与 runner 互为守护 | 单实例；`hook.stop` 优雅退出 |
| **OfficeHelper** `office-helper.exe` | 网关首次调用 `helper.call(...)` 时按需编译（`csc.exe`）并 spawn | .NET Framework 4 控制台程序，经 stdio JSON 行与网关通信，通过 COM 操作当前打开的 WPS/Word/Excel/PPT 文档 | 随网关存活；退出后下一次调用自动重启 |
| **MCP Server** `mcp/wps-ai-mcp.mjs` | 由外部 Agent（DSH / WorkBuddy 等）按 `mcpServers` 配置以 stdio 启动 | 零依赖 JSON-RPC 2.0，15 个工具；只访问 `http://127.0.0.1:8788` | 随 Agent 会话；网关离线时返回可读中文提示而不崩溃 |
| **设置浮层** `gateway/settings-overlay.js` + `gateway/config-ui.html` | 由 `stage31_network.js` 按页面白名单双模式注入：普通 addons 页（Word/Excel/PPT/PDF）加载 `settings-overlay.js` 走 `fetch`；CSP 严格的 `lingxi.wps.cn` / `aippt.wps.cn` 页由 `cspSettingsLoader` 挂载 Shadow DOM 壳 + 同源回环 `iframe`（`GET /api/ui/config?embed=1`）并经 `postMessage` 同步状态；独立页经 `GET /api/ui/config` 提供 | 面板顶部 `⚙ API 设置：<模型名>` 提示条 + 右下角 `⚙ API 设置` 按钮（含 `📋 复制`）：修改 Base URL / API Key / 模型 / Temperature，连通性测试，拉取模型，一键复制 MCP 配置，查看 Hook 状态；独立设置页（`scripts/open-model-settings.cmd` 可一键打开）提供同样能力 | 随面板页面 / 浏览器页面 |

启动顺序（`install.bat` / `start-hook.bat start`）：

```text
探测网关(8788) → 缺失则启动 gateway/server.mjs
  → 校验 runtime\python + Frida（缺失则降级为 Gateway + MCP 模式，不注入原生面板）
  → 检测 wps/et/wpp/wpspdf 进程
       ├─ 有：拉起 hook runner（attach 现有进程）
       └─ 无：仅拉起 watchdog，进入 idle-no-wps 待机
  → watchdog 常驻：心跳 + 拉起缺失的 runner / watchdog 互救
```

## 3. 四条 AI 请求链路

### 3.1 Word「帮我写」/ 历史会话 / 设置浮层

```text
WPS AI 面板 (WebView)
  │  请求 aiapichatserver / aiapichatserverv5
  │  ← P0 改写 KDomainMgr::getDomainUrl（仅白名单服务）→ http://127.0.0.1:8788
  ▼
POST /office/v5/ai/cowork/sessions         → cowork-bridge.createCoworkSession()  (dsh-* 会话)
WS   /office/v5/ai/cowork/...              → handleCoworkWs()
  │   收到用户消息 → callModel(SSE 流式) → 按 cowork 协议回注文本增量
  │   写文档：P1 hook 原生 WpsBlankDraft.onAIReply / onAIReplyFinished
  │           （DSH_COWORK_WRITE_TOOL=native 默认；native-stream 可选实验模式）
  ▼
历史侧栏：/office/v5/ai/sessions/{list,history/list,create,close,...}
  │   数据源 gateway/history-store.mjs → .cache/ai-sessions.json
  │   侧栏请求经 stage31_network.js 主世界 shim 直达网关（唯一通路，stage32 已证）
  ▼
⚙ 本地模型 浮层 → GET/POST /api/config、POST /api/config/test
  │   原子写 gateway/config.json + 原地热重载（无需重启网关或 WPS）
```

关键点：

- **P0 白名单**：只改写 `aiapichatserver` / `aiapichatserverv5` 等 AI 服务；`personalaibus` 仅对 `kcopilotentrylite.dll` 调用方改写；其余模块走 `[P0 ent-passthru]` 零污染。
- **写入通道**：不直接改文档文件，全部走 WPS 原生 `WpsBlankDraft` 回调；`allowWrite=false` 时 `/api/chat` 拒绝 ops 写入。
- **停止生成**：走官方「停止确认」链路；宿主会在原生层撤销未完成草稿（见 README 已知限制 ②，不可拦截）。

### 3.2 Excel「AI 写公式」/「AI 条件格式」

```text
Excel AI 面板 / 原生模块
  │  POST /api/v2/*  (AES-256-CBC 固定 Key/IV 加密 body + Content-MD5)
  ▼
v2-crypto.mjs  透明解密（DSH_V2_CRYPTO=0 可关闭）
  ▼
et-bridge.mjs  路由 /office/v5/ai/sheetpilot*、/office/v5/ai/et/etagent/*、
               /office/v5/ai/ingress/privilege/*（权益桩优先）
  ▼
callModel() → 本机 OpenAI 兼容模型
  ▼
响应经 ai-encryption.mjs（V5 AESGCM / RSA）或 v2 加密返回 → 客户端渲染 / 落表
```

- **写公式**：实机「AI 写公式」输出 `=SUM(A1:A10)` 并求值 `550`（stage48）。
- **条件格式**：`ketaiconditionalformat.dll` 的 `qingqiu_codex` 响应被整体 `eval`，因此网关返回**纯 JS** `function Macro(){...}`（无 Markdown 围栏、无尾部 `Macro();` 调用）；确定性回退脚本使用 BGR 颜色语义（红底 `255` / 白字 `16777215`）。实机 COM 校验 `FormatConditions.Count=1`、`Interior.Color=255`（stage49）。
- 文档读写 / 求值辅助通过 `OfficeHelper`（COM）完成。

### 3.3 PPT 演示 AI

```text
PPT 主世界 shim（stage31_network.js · wppMainShim）
  │  替换 WpsRequestImpl / WpsEncryptRequestImpl / LoadRequest 的严格白名单转发
  ▼
wpp-bridge.mjs
  │  路由 /office/v5/ai/generator/slides/*、/office/v5/ai/slides/*、/office/v5/ai/wpp/proof/*
  │  V5 AESCBC + RSA 透明加解密；aigc/completions/compose 走 SSE
  ▼
callModel() → 本机模型 → 回注面板（大纲 / 单页正文 / 演讲备注 / 校对 / 配色）
```

### 3.4 PDF 文本 / 扫描件「全文总结」与「划选解释」

```text
PDF AI 面板（kwebaipdfinsight / kpdfaigcbox）
  │  stage31_network.js · pdfMainShim（含 karticlewebcloudsummary 白名单）
  ▼
pdf-bridge.mjs
  │  路由 /office/v5/ai/insights/*、/office/v5/ai/aigc/completions/compose/kdocs-pdf/*、
  │       /office/v5/ai/aigc/completions/correct/*、/office/v5/ai/ext/file/*、
  │       /office/v5/ai/generator/document/quote/*
  │
  ├─ 文本 PDF：sessions/create → upload_url_batch → PUT /local/pdf-upload/:id
  │            → 纯 JS 文本提取 → kdocs_pdf_docsummerize → 本地模型摘要
  │
  └─ 扫描件（无文字层，stage50 / stage53）：
       权益 can_use（P0 改写放行）
         → POST /office/v5/ai/ext/file/uploads
         → PUT  /office/v5/ai/ext/file/uploads/parts   （chunk_size=4MB；1 页 2 片 / 2 页 3 片）
         → POST /office/v5/ai/ext/file/uploads/complete
              → 本地 OCR：gateway/extract-winocr.ps1
                  · Windows.Media.Ocr（离线，内容不出本机）
                  · 2× 预放大；扫描 PDF 先由便携 PyMuPDF 逐页栅格化
                  · 总预算 20s、默认前 6 页、12000 字符封顶
                  · 审计 hook/pdf_ocr.log（只记字段，不落 OCR 全文）
         → sessions/create → upload_url_batch → PUT /local/pdf-upload/:id
         → kdocs_pdf_docsummerize → 本地模型摘要
```

- 回退：`DSH_PDF_EXT_UPLOAD=0` 退回 v1.2.3 的 degraded 行为；`DSH_PDF_LOCAL_OCR=0` 整体关闭 OCR。
- 扫描件 `ext complete` 后客户端仍会按官方路径再传一次（`PUT /local/pdf-upload`，二次 OCR ~1.7s），结果一致，属客户端固有双路由。
- OCR 误字率随扫描质量下降（倾斜 / 低对比 / 手写显著升高），摘要仅供本地模型参考。

## 4. 权益与加密层

| 层 | 模块 | 作用 | 回退开关 |
|---|---|---|---|
| 权益桩 | `gateway/entitlement-stub.mjs` | 放行 `/privilege_auth/v2/*`（`can_use` 返回 `reason_code=1001`）、`/office/v5/ai/ingress/privilege/*`、`/office/v5/ai/user_profile/preference_settings/*`；`function_list` 模板兜底 | `DSH_ENTITLEMENT_STUB=0` |
| P0 权益改写 | `hook/stage24_rewrite.js` | 对 `kcopilotentrylite.dll` 发起的 `personalaibus` 调用做 `http://127.0.0.1:8788` 改写；其余 `[P0 ent-passthru]` | `DSH_ENT_REWRITE=0` / `--no-ent-rewrite` |
| V5 加密 | `gateway/ai-encryption.mjs` | 原生 V5：SPKI RSA 公钥 + 24 字节 UTF-8 `nonce` IV 的 AESGCM；历史侧栏 AES-CBC + RSA；单行紧凑 JSON 响应 | — |
| `/api/v2/*` 加密 | `gateway/v2-crypto.mjs` | 固定 32B Key / 16B IV 的 AES-256-CBC 透明加解密（含 `Content-MD5`） | `DSH_V2_CRYPTO=0`（明文直通对照） |
| 设置浮层 | `gateway/settings-overlay.js` | 原生面板内配置本地模型，`/api/config` 脱敏读取 + 原子热重载 | 不注入即无浮层（不影响协议链路） |

## 5. 安全边界（速览）

详见 [SECURITY.md](SECURITY.md)。

- 网关只绑定 `127.0.0.1:8788`，不监听外网；无远程鉴权需求（本机回环）。
- 不读、不落、不传 `wps_sid` / Cookie 明文：`wps_requests.jsonl` 头部按 `cookie|token|authorization|sid|secret|key` 脱敏；`gateway.log` 镜像前二次脱敏；`/api/config` 绝不返回明文 `apiKey`（只返回 `hasApiKey` / `apiKeyMasked`）。
- 不修改 `D:\Users\WPS Office\<ver>` 下任何文件；不动 hosts / 证书 / 系统代理；不注册 `schtasks`；零 `taskkill`（卸载走 stop 文件 + 优雅 unload）。
- 回退路径始终保留：关网关或卸 hook 后，WPS 自动回到官方云 AI。
- 仅本机回环上的权益接口 Mock / 网关权益桩（授权档位模拟），不伪造、不转发账号凭证到第三方。

## 6. 目录职责

| 目录 / 文件 | 职责 |
|---|---|
| `install.bat` | 便携一键安装 / 卸载入口（转发 `scripts/setup-portable.ps1`，ASCII-only + CRLF） |
| `scripts/` | `setup-portable.ps1`（安装 / 降级 / 卸载）、`autostart-launcher.ps1`（Startup 静默启动）、`start-gateway.ps1`、`install/uninstall-wps-addins.ps1`（旧侧边栏加载项，默认不用） |
| `gateway/` | 网关全部模块（`server.mjs`、四个 bridge、加密、权益桩、模型客户端、历史存储、OfficeHelper 客户端与 `helper/OfficeHelper.cs`、`extract-winocr.ps1`、设置浮层、隔离自测脚本） |
| `hook/` | `start-hook.bat`、`wps_ai_hook.py`（runner）、`stage24_rewrite.js`（P0/P1/P2）、`stage31_network.js`（主世界 shim）、`hook_watchdog.ps1`、`stop-hook.ps1`、`status-hook.ps1`、`verify-after-upgrade.ps1`、各阶段验收 / 诊断报告与探针脚本 |
| `mcp/` | `wps-ai-mcp.mjs`（v0.2.0，15 工具）、`stage36_mcp_selftest.mjs`、`README.md` |
| `docs/` | 本目录：文档中心、架构、配置、API、安全、FAQ、开发、变更记录、完整设计文档 |
| `release/` | 各版本冻结快照与 `MANIFEST.md`（不入公开仓库） |
| `runtime/` | 便携运行时（Node、Python + Frida、静态分析 Python、PyMuPDF 等；不入公开仓库） |
| `.cache/` | 运行时缓存（`ai-sessions.json`、`pdf-uploads/`、`helper/` 编译产物等；不入库） |

## 7. 关键约束（设计红线）

1. 所有地址按「模块基址 + 导出名 / RVA」运行时解析，禁止硬编码绝对地址。
2. 所有 Hook / 注入 `try/catch` + 保留原调用回退；白名单外零接触（P2 非白名单一律 `[P2 blocked]`）。
3. 一个 WPS pid 一个 Frida session，绝不并行 unload；停止只用 stop 文件协议（避免 `0xc0000409` 崩溃）。
4. 自测一律使用隔离环境变量（临时配置 / 临时日志 / 临时端口），不污染正式配置、日志与用户文档。
5. WPS 升级后先跑 `hook/verify-after-upgrade.ps1`（三态报告 OK / RETEST / FAIL）。
