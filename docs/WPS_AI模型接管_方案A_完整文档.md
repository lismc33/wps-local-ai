# WPS AI 模型接管（方案 A）— 完整项目文档（优化版）

> 版本：v2.6（2026-12-24 v1.2.5 同步，覆盖 stage42–53；编年原文见 `docs\archive\WPS_AI模型接管_方案A_完整文档_编年版_20261220.md`）
> 目标宿主：WPS Office 12.1.0.30323 个人版 x64（安装目录 `D:\Users\WPS Office\12.1.0.30323`）
> 项目目录：`D:\AI agent\WPS AI\dsh-wps-local-ai`
> 冻结版本：`release\v1.2.5-20261224`（MANIFEST 见目录内；前序快照 `release\v1.2.4-20261224`、`release\v1.2.3-20261224`、`release\v1.2.2-20261223`、`release\v1.2.1-20261223`、`release\v1.2.0-20261222`、`release\v1.1.0-20261221`、`release\v1.0.0-20261220`）

---

## 0. 一页速览（先读这里）

### 0.1 项目是什么

**换脑不换脸**：保留 WPS 原生 AI 界面（右侧 WPS AI 面板、菜单栏 AI 工具条、历史会话侧栏），
把背后的模型调用替换为本地 OpenAI 兼容网关（`http://127.0.0.1:8788`，模型 `api`），
回复按 WPS 期望的流式格式注回；同时通过 **MCP**（`mcp\wps-ai-mcp.mjs`）让外部 Agent（DSH / WorkBuddy / ZCode 等）
使用同一能力读写 WPS 文档。

### 0.2 当前状态（2026-12-24 v1.2.5，覆盖 stage42–53）

| 项 | 状态 |
|---|---|
| Word「帮我写」面板 → 本地模型 → 写入文档（流式显示 + 自动解锁 `ProtectionType=-1`） | ✅ 实测可用（核心交付） |
| 官方「历史会话」侧栏（列表/消息/删除/重开） | ✅（依赖 `stage31_network.js` 主世界 shim，见 §4.4） |
| WPS 门控待机（Step 1 / stage34） | ✅ 无 `wps.exe` 时 watchdog 进入 `idle-no-wps` 待机，网关保活供 MCP；开 WPS 后自动拉起 runner |
| 原生 WPS AI 面板「设置」浮层 + 热重载（Step 2 / stage35） | ✅ 白名单注入 `⚙ 本地模型`（`gateway\settings-overlay.js`），`/api/config` 原子落盘热重载、连通性探测、零明文密钥 |
| 独立 MCP v0.2.0（Step 3 / stage36） | ✅ 零依赖 stdio JSON-RPC 2.0，15 工具（配置/模型/状态 + Word/Excel/PPT/PDF 文档读写与导出），离线友好提示 |
| 便携一键安装与卸载（Step 4 / stage37） | ✅ `install.bat` → `scripts\setup-portable.ps1`（严格 ASCII-only），缺 Python/Frida 自动降级 MCP-only，零管理员权限 |
| Excel / PPT / PDF 四件套接管（Step 5 / stage38~40） | ✅ `et-bridge.mjs` / `wpp-bridge.mjs`（实机闭环通过）/ `pdf-bridge.mjs` + `stage31_network.js` 增量 shim 与设置浮层挂载 |
| 回退链路：关网关/卸 hook → 官方 AI 可用 | ✅ 多次实证（不改安装目录/hosts/证书/代理，零 `taskkill`） |
| 权益桩 / 加密信道 / 证据日志（stage42–47） | ✅ 统一权益桩 `entitlement-stub.mjs`、P0 `personalaibus` 调用方限定改写（`DSH_ENT_REWRITE=0` 可回退）、`/api/v2/*` AES-256-CBC 透明加解密 `v2-crypto.mjs`（`DSH_V2_CRYPTO=0` 可关）、V5 AESGCM 单行紧凑 JSON、脱敏 `gateway_model_calls.jsonl`；Excel 写公式 + PDF 全文总结/划选解释实机闭环 |
| 稳定性与已知限制 | ✅ 全程 `0xc0000409` 0 次；已知限制：① #8 复制（cowork 宿主限制，已通过右上角设置浮层「复制本次结果」按钮缓解）；② 停止生成时宿主丢弃未完成草稿（DIAG13）；③ 扫描件 OCR 已支持（§7.11；stage53 起原生 UI 实机闭环，见 §7.13，误字率随扫描质量下降）；④ Excel 条件格式已闭环（§7.10），「已完成标记」提示条极短、验收以 COM 为准 |
| 扫描件原生 UI「全文总结」实机 | ✅（stage53 闭环，§7.13）：`/office/v5/ai/ext/file/*` 真实本地上传协议（uploads → parts(1p 2 片/2p 3 片，`kaichatclient.DLL` 认 `chunk_size=4MB`) → complete → 本地 OCR → `sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize`），1p/2p 实机面板摘要命中夹具正文（`hook\stage53_shots\01/02_*.png`）；`DSH_PDF_EXT_UPLOAD=0` 回退旧 degraded 行为；parts 请求日志按 upload_id+60s 聚合降噪（stage52 遗留 56.36MB/45,634 行已归档 `hook\archive\wps_requests.oversize-20261224.log`）；自测 `gateway\stage53_extfile_upload_selftest.mjs` 6/6 |

### 0.3 怎么用（安装 / 卸载 / 启停）

```bat
install.bat                   :: 一键便携安装（优先 runtime\node.exe，缺 Python/Frida 自动降级 MCP-only）
install.bat uninstall         :: 完整卸载（优雅停止 hook/watchdog + 网关 + 清理 Startup 快捷方式，保留 config.json）
hook\start-hook.bat start     :: 探测网关→缺失则启动→有 WPS 时挂接，无 WPS 时 watchdog 待机（幂等）
hook\start-hook.bat status    :: 网关/runner/watchdog/挂接 PID/P0-P2 计数/自检告警
hook\start-hook.bat stop      :: 优雅卸载（stop 文件协议，零 taskkill），WPS 恢复官方 AI
```

WPS 升级后必跑：`powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1`
（三态报告：OK / RETEST / FAIL；v1.1.0 冻结验证 `OK=29 RETEST=0 FAIL=0`，`VERDICT=OK`）。

### 0.4 关键数字（v1.1.0 冻结时）

```
P0 命中 330 / P0 污染 0 / P2 blocked 1 / P2 polluted 0
verify-after-upgrade: OK=29 / RETEST=0 / FAIL=0 (VERDICT=OK)
全量回归矩阵: 16 JS --check / 3 Python py_compile / 9 PS1+BAT ASCII-only / 8 隔离自测套件 100% PASS
网关 http://127.0.0.1:8788  ·  MCP v0.2.0 (15 工具)  ·  四件套 Word/Excel/PPT/PDF 全覆盖
```

---

## 1. 需求与边界

### 1.1 用户需求（原始）

1. WPS 原生 AI 界面照常使用（右侧面板、菜单栏 AI 按钮、历史会话），背后换成自己的模型/API/Agent；
2. 不做新的聊天界面；
3. 同一能力通过 MCP 暴露给 DSH / WorkBuddy / ZCode 等 Agent；
4. 后续扩展（本轮用户澄清）：
   - **只在原生 WPS AI 界面里加一个「设置」入口**（配置 API / 选模型 / MCP 接入说明）——**不保留 DSH AI 自建面板**（addins 侧边栏方案作废/降级）；
   - **MCP 独立**：其他 Agent 安装该 MCP 即可通过这个渠道操作 WPS 文档；
   - 希望「只在用 WPS 时守护、关 WPS 就不管」；
   - 希望其他办公电脑一键安装（无环境依赖）；
   - 希望 Word/Excel/PPT/PDF 四件套都覆盖。

### 1.2 硬约束（全程遵守）

- 不改 WPS 安装目录任何文件；不动 hosts / 证书 / 系统代理；
- 不读取/上传 `wps_sid` 等登录态（日志含 Cookie 只存本地 `hook\` 且必须脱敏）；
- 允许本机权益接口 Mock / 网关权益桩（授权档位模拟）；回退链路必须保留（关网关/卸 hook → 官方 AI 可用）；
- 所有地址按「模块基址 + 导出名/RVA」运行时解析，禁止硬编码绝对地址；
- 所有 Hook / 注入 try/catch + 保留原调用回退，绝不能让 WPS 崩；
- **一个 pid 同一时刻只允许一个 Frida session；多探针合并成一个脚本；绝不并行 unload**（两次崩溃教训）；
- 自测一律用隔离环境变量（`DSH_COWORK_WS_LOG` / `DSH_WPS_REQ_LOG` / `DSH_GATEWAY_CONFIG` / `DSH_HISTORY_FILE`），不得污染证据日志。

### 1.3 非目标

- 不做通用聊天客户端；允许本机权益接口 Mock / 授权档位模拟（网关权益桩）；不修改 WPS 云账号状态；
- 不接管「彩蛋」类/非 AI 功能（如会员面板）。

---

## 2. 总体架构

```
┌─────────────────────────── WPS Office 12.1.0.30323 ───────────────────────────┐
│                                                                              │
│  [主程序 wps.exe /prometheus]                                                 │
│     └─ ksolite.dll  KDomainMgr::getDomainUrl ──(P0 hook 白名单改写)──┐        │
│                                                                      ▼        │
│  [CEF 宿主 wps.exe Run -Entry=EntryPoint .../jsapibrowser.dll]                │
│     └─ kbasewebapi.dll regJSApis ──(P1 hook, retVal 白名单)          http://  │
│                                                                      127.0.0.1│
│  [生成 webview wps.exe /from_prome]                                   :8788   │
│     └─ kwpsblankgenerate: 建会话 → WS → 工具调用 wps_edit_by_code ───────────┤
│        └─ WpsExtension.WpsBlankDraft.onAIReply / onAIReplyFinished (写文档)   │
│                                                                              │
│  [历史侧栏 webview] kwebaihistorysession                                     │
│     └─ Webpack 182/6521 的 prototype.request ──(stage31 shim, fetch)─────────┤
│                                                                              │
│  [网络栈 promecefpluginhost --type=utility NetworkService]                    │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
                                                                       │
                                          ┌────────────────────────────▼────────────────────────────┐
                                          │  本地网关 gateway\server.mjs  (127.0.0.1:8788, 零 npm 依赖) │
                                          │  ├ 历史端点 sessions/list · history/list · create · close   │
                                          │  ├ 加密信息 encryption/info (本地 RSA-2048 公钥)            │
                                          │  ├ cowork: POST sessions + WS /completions/ws (自研 RFC6455)│
                                          │  ├ compose (旧入口) /api/* /v1/chat/completions             │
                                          │  ├ 模型层 model-client.mjs (OpenAI 兼容, SSE onDelta)       │
                                          │  └ 状态: /api/hook-status (runner/watchdog/计数/自检)        │
                                          └────────────────────────────┬────────────────────────────┘
                                                                       │
                                    ┌──────────────────────────────────┼──────────────────────────┐
                                    ▼                                  ▼                          ▼
                          gateway\config.json               mcp\wps-ai-mcp.mjs            hook\ (Frida)
                          modelProfiles.api                 8 个工具（api_chat 等）        P0/P1/P2 + shim
```

### 2.1 四条关键链路（当前生效）

1. **生成链路**：`kwpsblankgenerate` 前端 → `POST /office/v5/ai/cowork/sessions`（建会话）→
   `WS /office/v5/ai/cowork/sessions/{id}/completions/ws?trace_init=1`（流式主通道）→
   `client.operation.start{type:"wps_edit_by_code", payload:{code}}`（工具调用）→
   客户端执行官方 `AiStreamWriter` 原生协议写文档。
2. **域名改写链路**：`ksolite!KDomainMgr::getDomainUrl("aiapichatserverv5")` → P0 onLeave 改写为
   `http://127.0.0.1:8788`（精确白名单 + sret 静态 QArrayData，ref=-1）。
3. **历史侧栏链路**：主世界 shim 替换 Webpack 182/6521 `prototype.request` → `fetch(网关)`（补 `x-client-component: wps`）。
4. **MCP 链路**：外部 Agent → `mcp\wps-ai-mcp.mjs`（stdio）→ 网关 `/api/*` 或 `/api/office`（helper 文档操作）。

### 2.2 进程拓扑（运行期动态，用脚本实时探测）

| 进程 | 命令行特征 | 角色 |
|---|---|---|
| 主程序 | `wps.exe /prometheus /wps` | 加载 ksolite/kbasewebapi（P0/P1 改写目标） |
| CEF 宿主 | `wps.exe Run -Entry=EntryPoint .../jsapibrowser.dll --server=...pipe` | libcef + jscefservice + kdcsdk |
| 渲染器 ×N | `wps.exe Run /AppUserModelID=Kingsoft.Office.cefhomepage -Entry=CefRenderEntryPoint` | CEF 页面 |
| 生成 webview | `wps.exe /wps /from_prome` | `kwpsblankgenerate` 临时进程（P0 改写必挂） |
| 网络栈 | `promecefpluginhost.exe --type=utility --utility-sub-type=network.mojom.NetworkService` | BoringSSL 静态链，TLS 层不可 hook |
| GPU | `promecefpluginhost.exe --type=gpu-process` | — |

---

## 3. 核心机制（每个 hack 点：位置 / 原理 / 风险 / 降级）

### 3.1 P0 · 域名改写 `ksolite!KDomainMgr::getDomainUrl`

| 项 | 内容 |
|---|---|
| 位置 | 导出名 `?getDomainUrl@KDomainMgr@@QEBA?AVQString@kso_qt@@AEBV23@@Z`（ksolite.dll） |
| 调用约定 | sret = a[1]、service = a[2]（kso_qt QString 布局：ref@0 / size@+4 / alloc@+8 / offset@+0x10） |
| 行为 | 精确白名单 `aiapichatserverv5` / `aiapichatserver`（拼串后）→ onLeave 把 sret 替换为 **ref=-1 静态 QArrayData** 指向 `http://127.0.0.1:8788`；**stage45 新增调用方限定改写**：`personalaibus` 仅在调用方为 `kcopilotentrylite.dll` 时改写至 `http://127.0.0.1:8788`（`[P0 ENT REWRITE]`，`DSH_ENT_REWRITE=0` / `--no-ent-rewrite` 可关），其它模块走 `[P0 ent-passthru]` 原样透传；其余 service 原样透传 |
| 为什么必须冷启动常驻 | `aiapichatserverv5` 在生成 webview 创建瞬间才解析，随后 JS Map 缓存 |
| 风险 | sret 用 Qt free 会 0xc0000409（ref=-1 已修）；service 前缀宽匹配会污染 account/drivekdocscn（白名单精确化已修，污染计数恒 0） |
| 降级 | 导出缺失 → `[giveup]`；改写失败 `[P0 REWRITE-FAIL]` 保留原 URL → 官方链路 |
| 证据 | `hook\stage24_rewrite_*.log`（P0 命中/P0 污染守卫 `[P0 POLLUTION]`） |

### 3.2 P1 · `kbasewebapi+0x442f0`（Util.getDomainUrl handler，兜底）

| 项 | 内容 |
|---|---|
| 位置 | kbasewebapi.dll 基址 + RVA `0x442f0` |
| 签名 | r8 = IJSONValue* 参数容器（`[r8+8]`=内部 iface，vtable[0]=QueryInterface）；rdx = KJSVariant* retVal（tag 0x8004/0x8006=QString）；rax=bool |
| 行为 | 整串白名单 + d 指针替换（严禁原地改共享块——0xc0000409 教训） |
| 风险 | RVA 随版本变；`--no-p1` 可关，P0 不受影响 |
| 重测 | `stage23_foff2rva.py` 重算；`[P1 REWRITE]` 命中 |

### 3.3 P2 · 宿主 Network 层（待命，当前不适用）

| 项 | 内容 |
|---|---|
| P2a | `ksolite!KxJSApiNetworkHandler::httpPost/Get/Put/Delete/Patch`（mangled 导出名；url=a[2] 裸 QString）→ 6 条精确路径前缀白名单 + 只换 origin + `safeRewrite`；`hits=0`（handler 从未被调用——shim 走 fetch 不经这里） |
| P2b | `kbasewebapi+0x76cb0`（Network.httpRequest 子 handler）只读遥测 |
| P2c | `ksolitejsapi+0x33d40`（WpsExtension.Network.httpRequest）DLL 未加载时 skipped |
| 计数 | `hits / blocked / polluted / seen / telemetry`；`blocked` 为非白名单观察计数（非空操作）；`polluted` 仅在白名单外改写时增长，结构恒 0 |

### 3.4 历史侧栏 · 主世界 shim（stage31，唯一可用通路）

```
runner 在 V8 线程 hook libcef!cef_v8value_create_string
  → cef_v8context_get_current_context() 取当前 context
  → context.eval（槽 +0x68）执行只读表达式
  → 临时 <script> DOM 进主世界执行幂等安装代码
  → 取 webpackChunkkwebai_history_session 的 require
  → 替换 require(6521).WpsRequestImpl.prototype.request 与 require(182).WpsEncryptRequestImpl.prototype.request
    为同一白名单 fetch 实现（非白名单/非 AI origin 回退原函数）
```

关键事实（反复修正后定论）：
- `window.Extention.Network.httpRequest` 在主世界**存在**（`typeof === 'function'`），但被冻结
  （`writable:false, configurable:false`），且原生调用走宿主 `KxJSApiNetworkHandler`，**不能到达网关**；
- **shim 是当前唯一通路**：`--no-shim` + 冷启动 → 0 条 `sessions/list`，侧栏「网络异常」；恢复 shim → 恢复；
- `encryption/info` 是真正解锁点（缺它 SDK `initConfig` 抛 `invalid config` / `invalid public key`）；
- 请求头指纹：shim 请求带 `sec-fetch-*` / `sec-ch-ua` / `origin`；宿主 HTTP 栈请求带
  `x-client-channel` / `x-client-device-id` / `x-client-hdid*` / `x-encryption-*` + 加密 body；
- 证据口径：统计 WPS 源请求必须按 `x-client-component` 过滤（PowerShell 探针的请求不算）。
- **原生 WPS AI 界面「设置」入口（stage35）**：沿用同一 `stage31_network.js` V8 eval + DOM `<script>` 通道，仅在 `SHIM_ENABLED === true` 且页面命中严格白名单（`kwpsblankgenerate/res/dist/entry.html`、`personal.local.wps.cn/addons/kwebaihistorysession/entry.html`、`kwpsaigc`、`kwebwpscopilot`/`kwpscopilot`、`ketaitoolbox`/`ketaidataanalysis`/`ketaiconditionalformat`、`kwppcopilot`/`kwebwppaioutline`/`kwppaiquoteppt`/`kaiwpp`、`kwebaipdfinsight`/`kpdfaigcbox` 安装目录与热更新池页）时幂等注入 `<script src="http://127.0.0.1:8788/api/ui/settings-overlay.js">`；非白名单页面（会员面板 `clientweb.docer.wps.cn`、新建文档 `knewdocs`、灵犀网页、云文档、登录页等）零注入；挂载后写入 `data-dsh-settings-ui="mounted"`，全部逻辑 `try/catch` 保护，网关未启动或异常时绝不影响 WPS 正常使用。
- **个人版 WPS 演示（`kwppcopilot`）主世界 shim（stage39 / Step 5B）**：个人版演示面板直连 `personal-ai-bus.kdocs.cn` / `api.wps.cn` 而不经 P0 `getDomainUrl`；`stage31_network.js` 的 `wppMainShim` 在 `kwppcopilot/generateppt/entry/{index,popup}.html` 主世界中主动 `require(id)` 替换 `WpsRequestImpl`（池版 `11757` / 捆绑版 `22888`）、`WpsEncryptRequestImpl`（`49035` / `57300`，含 `requestCancelable`）与 `LoadRequest`（`10229` / `38454`）并包装 `fetch`/`XHR`，严格白名单仅转发 `/office/v5/ai/generator/slides/*`、`/office/v5/ai/slides/*`、`/office/v5/ai/wpp/proof/*`、`/office/v5/ai/aigc/completions/compose`、`/office/v5/commons/security/encryption/info` 到 `http://127.0.0.1:8788`（补齐 `x-client-component: wpp`，兼容 SSE 与 V5 AESCBC+RSA 加密 JSON），非白名单原样回退，`--no-shim` 不注入。
- **WPS PDF AI（`kwebaipdfinsight` / `kpdfaigcbox` / `kpubaigcbox`）主世界 shim（stage40 / stage43 / stage44 扩展）**：PDF 伴读与悬浮框面板在 `getDomainUrl("aiapichatserverv5")` 之外同时存在 `api.wps.cn` / `copilot-api.wps.cn` / `personal-ai-bus.{wps,kdocs}.cn` 兜底及 `CopilotIpcClient` 原生 IPC 分支；`stage31_network.js` 的 `pdfMainShim` 在 `kwebaipdfinsight/{entry,index}.html` 与 `(kpdfaigcbox|kpubaigcbox)/res/dist/{entry,index}.html`（含热更新池 `pool/*/(kpdfaigcbox|kpubaigcbox)_*/res/dist/{entry,index}.html`）主世界中主动替换 `webpackChunkindex` 的 `WpsRequestImpl`（`8510`）、`WpsEncryptRequestImpl`（`6574`，含 `requestCancelable` 并为 SSE 返回 `{reader, getStream}`）与 `LoadRequest`（`3740`），并包装 `fetch`/`XHR`；stage43 起 `allowed(path)` 新增 `/privilege_auth/`，并在 `fetch` / `XHR` / `buildGatewayRequest` 命中改写时剥离登录态头、fetch 设 `credentials:'omit'`、XHR 强制 `withCredentials=false`、补齐 `x-client-component: pdf`，非白名单原样回退，`--no-shim` 不注入。
- **Excel 表格 AI 权益 shim（`etEntShim`，stage43 新增 / stage44 扩展）**：匹配 `ketaitoolbox/(entry|index|popup|customDialog).html`、`ketaidataanalysis/webview/(entry|widget|dialog).html`、`ketaiconditionalformat/webview/entry.html`（兼容 `file:///`、`https://<sub.>.local.wps.cn`（含 `personal.local.wps.cn`、`et.local.wps.cn`）及热更新池路径）；包装 `window.fetch`、`XMLHttpRequest.prototype.{open,setRequestHeader,send}` 及页面 webpack 的 `WpsRequestImpl`/`WpsEncryptRequestImpl`；凡 pathname 以 `/privilege_auth/` 开头即改写至 `http://127.0.0.1:8788`、剥离登录态头、`credentials:'omit'`/`withCredentials=false`、补 `x-client-component: et`，并在 `documentElement` 写 `data-dsh-et-ent-shim` marker。
- **V8 probe 注入节流（stage43 修复）**：`evalCurrent` 取消全局 `v8Attempts >= 80` 硬上限，改为按 `href` 尝试计数（单 `href` ≤15 次、切页重置）+ 400ms 时间节流 + 已挂载页面 2500ms 降频，保留 `v8Busy` 重入保护与 `--no-shim` 门控，保障长生命周期 WPS 进程打开新 PDF/Excel 面板时仍能稳定注入。

### 3.5 写文档 · 官方原生通道（唯一实测成功）

```
S→C  client.operation.start  { id, group_id, type:"wps_edit_by_code", payload:{ code } }
C→S  client.operation.result { id, type, payload:{ result:true, message:"<JSON 字符串>" } }
S→C  client.operation.end    { id, group_id, type, payload:{} }
```

`payload.code` 在渲染器以 XML-Lab code mode 执行；原生协议：

```js
const ext = WpsExtension.WpsBlankDraft;
const viewId = new URLSearchParams(location.search).get('view_id');
ext.notifyVisibleState({ viewId, state:'GENERATING', taskId:1 });
for (const c of htmlChunks) ext.onAIReply({ viewId, taskId:1, reply:{ type:'html', delta:c } });
ext.onAIReplyFinished({ viewId, taskId:1, aborted:false }, cb => { /* cb.ready / cb.hasContent */ });
```

- 生成期间文档被 `setRestrictUserInteraction({restricted:true})` 保护（`ProtectionType=3`）→
  全部常规写入失效（见 §6.2 证伪表）；只有 `onAIReply` 通道可落盘；
- 内容插入位置为**文首**（`moveToEnd` 已修 → 旧→新追加，`orderOk/newOnly=true`）；
- `onAIReplyFinished({aborted:true})` 宿主**保留已写片、不回滚**（DIAG12）；
- 真实「停止确认」对话框路径是**宿主原生层撤销草稿、不调 SDK 回调**（DIAG13，不可拦截→已知限制）。

### 3.6 网关（`gateway\server.mjs`，零 npm 依赖）

| 路由组 | 说明 |
|---|---|
| `/office/v5/ai/cowork/sessions`（POST） | 建会话 `{code:0, data:{session_id}}` |
| WS `/office/v5/ai/cowork/sessions/{id}/completions/ws` | 自研 RFC6455：握手/三档长度帧/close(1000)/ping→pong/分片粘包解析；事件序列 `trace_init → run.start → turn.start → component.start → N×component.content → component.end → turn.end → run.end`；工具调用通道（`wps_edit_by_code`），20s 超时；`DST_COWORK_WRITE_TOOL` native（默认）/ native-stream / wps_edit_by_code / draftTool / none |
| `/office/v5/ai/cowork/sessions/{id}/completions`（DELETE） | `dropSession`（**sid 索引已修 `[6]`**，此前 `[5]` 取错从未执行） |
| `/office/v5/ai/cowork/completion/apply` | 回成功 |
| `/office/v5/ai/cowork/sessions/plans`、`upload_url` | 空/not supported |
| 历史 6 条 | `sessions/list`、`history/list`、`sessions/create`、`sessions/close`、`feedback`、`delete`（`history-store.mjs`，`.cache\ai-sessions.json` 原子写/防抖/关停刷盘，V5 形状零 undefined，分页收敛） |
| `GET /office/v5/commons/security/encryption/info` | **GET-only**；本地 RSA-2048 公钥（`.cache\ai-encryption-key.pem`），格式同官方样本 |
| `/aigc/completions/compose`（旧入口） | 按 `ss()` 解析器返回 `{data.message_data.content.full}` |
| `/api/*` | health/models/status/config（`GET/POST /api/config` 脱敏读写与原子热重载、`POST /api/config/test` 10s 超时连通性与模型探测、`GET /api/ui/settings-overlay.js` 设置浮层脚本托管）/diag/hook-status/office/chat/ai-bridge/*/lingxi/*/history/* |
| `/v1/models`、`/v1/chat/completions` | OpenAI 兼容（模型 `api` / `wps-ai` / `lingxi`） |
| `DSH_HISTORY_PASSTHROUGH=1` | 历史路由改透传官方（`cowork-passthrough.mjs`，默认关） |
| `DSH_COWORK_PASSTHROUGH=1` | cowork 全量透传（日志脱敏 `redactUrl`） |
| `/privilege_auth/v2/can_use`（POST） | **stage42 / stage43 统一权益桩**：`{code:0,result:"success",data:{ai_available:true,reason_code:1001,last_reason_code:0,can_continue:true,has_privilege:true,is_agree:true,success:true,is_post_auth:false,is_sign_privacy:true,limit_code:0,is_open_trial:false,check_flow_ext:{tiance:{show:false,need_auth:false}}}}`（`reason_code=1001` 对应 `FREE_PRIVILEGE`，满足前端 `!!ai_available && !!reason_code && reason_code < 2000`；`x-encryption-*` 请求采用整包 `JSON.stringify(payload)` 加密后直接 `res.end(enc)`；`server.mjs` `CORS_ALLOW_HEADERS` 已补齐 `client-type, client-ver, client-chan, client-lang, x-client-web, x-user-token, x-csrftoken` 以放行 `OPTIONS` 预检） |
| `/privilege_auth/v2/*` 其它子路径 | 同信封兼容档位（`reason_code:1001, last_reason_code:0, limit_code:0`，data 至少含 ai_available/reason_code/can_continue/has_privilege），日志记 `unhandledPrivilegePath` |
| `/office/v5/ai/ingress/privilege/*` | stage42 起由 `entitlement-stub.mjs` 统一接管（`reason_code:0,can_continue:true,has_privilege:true,is_agree:true,success:true`，与 et-bridge 字段一致；`DSH_ENTITLEMENT_STUB=0` 时回落 et-bridge） |
| `/office/v5/ai/ext/config/function_list` | stage42 统一桩：内嵌默认模板（`gateway\.cache\stage42\entry_cfg_687822.json`，自 kpdfaigcbox entry.js 提取）`data.list` + `functions[]`（逐项 `is_open:true, has_privilege:true`）+ `vip:false` + `need_pay:false` + `conf_symbol/conf_filters` 回显 + `i18n`；pdf-bridge 旧空分支已移除 |
| `/office/v5/ai/user_profile/preference_settings/list` | stage42：`code:0` 兼容空对象 |
| `DSH_ENTITLEMENT_STUB=0` | 关闭统一权益桩（分发点位于 isEtAiPath/isWppAiPath/isPdfAiPath 与 PASSTHROUGH 之前；关闭时走原逻辑，回退对照） |
| `/api/v2/*`（stage46） | `gateway\et-bridge.mjs` 新增 `aiapichatserver` 兼容路由（`/api/v2/session/create`、`/api/v2/session/message/list`、`/api/v2/chatet/data_structured`、`/api/v2/*` 兜底）；`server.mjs` `shouldLog` 仅排除本地管理端点白名单，确保 `/api/v2/*` 与 404 的 `/office/v5/ai/*` 进入 `wps_requests.jsonl`（Cookie/token 继续脱敏） |
| 模型调用证据日志（stage46） | 每次 `callModel` 结束追加脱敏行 `{at, path, model, ms, ok, degraded, replyLen}` 至 `hook\gateway_model_calls.jsonl`（可用 `DSH_MODEL_CALL_LOG` 覆盖）；`COMPOSE_LOG` 支持 `DSH_COMPOSE_SAMPLES` 覆盖 |

### 3.7 模型层（`gateway\model-client.mjs`）

- OpenAI 兼容 `/chat/completions`；`stream:true` SSE 解析（`onDelta`），上游不支持自动退化为一次性；
- 模型档案 `gateway\config.json` → `modelProfiles.api`（`hy4flash-free`，与 MCP `api_chat` 同源）；
- `withResolvedApiKey` 统一注入 key（key 只写本地 config，不落日志）。

### 3.8 MCP（`mcp\wps-ai-mcp.mjs`，v0.2.0）

零 npm 依赖 stdio JSON-RPC 2.0 服务，仅连本机 `127.0.0.1:8788`（或 `WPS_AI_GATEWAY`），绝不泄露明文 `apiKey` / `wps_sid`，共暴露 **15 个工具**（100% 向后兼容原 8 个工具）：
- **状态/配置/模型（3）**：`wps_ai_status`（含 hook 块与 `standby`/`mode`/自检 warnings）、`wps_ai_settings`（`get` 脱敏配置与 `mcpConfig` / `update` 原子热重载 / `test` 上游连通性探测）、`wps_ai_models`（网关模型档案 + 可选 `fetchUpstream: true` 实时拉取上游模型）；
- **AI 对话/灵犀（5）**：`api_chat`（走本地模型 + 读写当前文档）、`wps_ai_chat`（驱动官方面板，依赖加载项桥）、`lingxi_chat`、`lingxi_models`、`lingxi_balance`；
- **文档操作（7，封装 `OfficeHelper`）**：`wps_doc_status`、`wps_doc_read`（Word/Excel/PPT 读取）、`wps_doc_write`（Word `append`/`insert`/`replace`）、`wps_sheet_ops`（Excel 表格读写/公式/工作表与行列管理）、`wps_ppt_ops`（PPT 幻灯片读取/新增/编辑/备注/复制删除）、`wps_doc_export_pdf`（Word/Excel/PPT 导出 PDF，复用 `OfficeHelper` `save`）、`wps_doc_command`（全量底层命令兜底）。
接入方式：`{"mcpServers":{"wps-ai":{"command":"<root>\\runtime\\node.exe","args":["<root>\\mcp\\wps-ai-mcp.mjs"]}}}`（DSH/WorkBuddy/ZCode 通用；网关离线时返回友好中文提示且进程不崩溃）。

### 3.9 守护与自检（hook\）

| 组件 | 职责 |
|---|---|
| `wps_ai_hook.py` | 常驻 attach（1s 轮询），目标进程集合 `{wps.exe, et.exe, wpspdf.exe, wpp.exe}`（stage44 扩展）；stop 文件协议 → 按 pid 串行 `script.unload()` → `session.detach()`；**无 WPS 宽限退出**（`--idle-exit-seconds`，默认 `60`，`0` 禁用）；selfcheck 按存活进程收敛（5s 节拍 + `stalePids` FIFO 上限 50，兼容 `n/a`/`True`/`'diag'`/`'off'` 混合）；写 `hook.pid`；`--no-shim` / `--p2-selftest` / `--ent-diag` / `--ent-diag2` |
| `hook_watchdog.ps1` | 15s 轮询，**WPS 门控**（`Get-Process -Name 'wps','et','wpspdf','wpp'`）：无存活 WPS 进程时进入 `mode="idle-no-wps"` 待机；**网关保活不受门控影响**；检测到任一 WPS 进程时切回 `mode="active"` 自动拉起 runner；每 ~5s 写心跳 `{pid,tsUtc,runnerPid,wpsRunning,mode,interval}`；单实例看心跳 pid；STOP 文件响应不复活 |
| `status-hook.ps1` | 网关/runner/watchdog 心跳（含 `mode`/`wpsRunning`/`runnerPid`）/挂接 PID/P0-P2 计数/污染/自检黄色告警/consistency；识别 `idle-no-wps` 正常待机态（非黄色告警） |
| `start-hook.bat` | start（幂等）/status/stop；CP936+CRLF+ASCII-only |
| `verify-after-upgrade.ps1` | 升级后一键三态报告（静态导出 + 端点 + WS 握手 + 实时状态） |
| `stop-hook.ps1` | 写 `hook.stop` + 200ms 轮询 + 20s 超时；零 taskkill |

---

## 4. 关键决策与已推翻的结论（防重复踩坑）

### 4.1 已证伪、勿再试（汇总）

| 通道/假设 | 实测结果 |
|---|---|
| 改配置/设置换模型（个人版） | WPS 无自定义模型入口，模型地址由云端下发 |
| 网络层 MITM（hosts+自签证书） | 内置 cacert.pem 校验 + V5 加密 + wps_sid/CSRF；且违反约束 |
| CDP 注入（--remote-debugging-port 等） | 12.1.0.30323 不监听任何 CDP 端口；私有 `cef_add_js_inject_info` 未盲目调用 |
| `kaichatclient.dll` 是生成通道 | 生成流程**零命中**（stage15 已证）；P0 中 `getDomainUrl` 命中来自它但仅此 |
| `kdcsdk.dll` V5 信封覆盖生成请求 | 只覆盖遥测/权限鉴权；AES-128-CBC IV=0 key=`ZctYg7JjXcPySXxw`（15 章）已离线解密，但含 completions 的是旧入口 |
| `kdcsdk` AES-NI 叶函数 dump 明文 | enc 单块 `0xd2740`（rcx=块, rdx=轮密钥表, r8d=10）/4块 `0xd2640`；dec `0xd24d0`/`0xd25d0` 零命中（响应不走此通道） |
| `libcef` TLS hook（SSL_write/read） | libcef 仅 207 导出无 SSL_*；BoringSSL 静态链进 network service 符号剥离 |
| 裸 JSAPI 写文档（InsertAfter/Range/Paragraphs.Add/InsertFile） | 全部 `grew:false` 无异常无效果（受 ProtectionType=3 限制） |
| XML-Lab `appendMarkdown` + `doc.commit()` | `commitStage:"preflight"`、`writeState:"not-started"`（只读保护拒绝） |
| `draftTool.deliver` | `InternalError：内部错误` |
| `setRestrictUserInteraction(false)` + `onDecision({accept:true})` + `Unprotect()` 解锁 | `protAfterDecision=3`、`protFinal=3`（宿主持续重申保护） |
| `_cancelled` 残留导致事件丢弃（stage25 结论） | ❌ 推翻：`send()` 开头无条件 `_cancelled=false`；DIAG11 实测事件确实渲染 |
| DIAG3「无用户气泡」= onCollectMessage 失效 | ❌ 假阴性：`hideUserMessages ?? true` 默认过滤用户消息（entry.js 未传参） |
| 方案 A：`run.end` 后主动 close WS 复位 | ❌ 无效：`onClose` 从不置空 `_wsSession` |
| UI 绑定旧 Session 实例（H1） | ❌ 推翻：事件到达 UI 即证明绑定当前实例 |
| 宿主 httpRequest 直连 api.wps.cn（stage29 结论） | ❌ 推翻：0 条非 loopback 连接（探针实测 any_115_190=0）；`Get-NetTCPConnection` 快照误读 15168 keep-alive |
| `Extention.Network` 未暴露（stage30 结论） | ⚠ 修正：主世界 `typeof httpRequest === 'function'`（隔离世界才 undefined）；但冻结且不能到网关 |
| 原生 `httpRequest` 可独立到达网关 | ❌ 否决：`--no-shim` 冷启动 0 条 sessions/list，侧栏「网络异常」；shim 是唯一通路 |
| 33 条无 xcc 请求 = 原生通路 | ❌ 是 19:27 前修订的 shim（Chromium fetch 指纹；pid 12352 每次 attach 均 `replaced182:true`） |

### 4.2 已确认的关键事实（速查）

- 真实链路：`kwpsblankgenerate` → **cowork WebSocket**（非 HTTP compose）；
  必须先回 `trace_init`（否则 5s 超时补假 tracelink）；正常结束 close code **1000**；`c_text` 只有走
  `component.end` 的 `oe()` 才产出 `name:"text"` 事件；
- 历史侧栏 `getBaseUrlV5()` → 服务名 `aiapichatserverv5` → 命中 P0；
- 生成期 `ProtectionType=3`（`entry.js` @795206 加保护），面板收起/`decision` 后解除；
- `hideUserMessages` 默认 true；事件 → `session.messages` 经 `ye()`（按 key 去重）→ UI `$r()` 过滤错误名；
- 网关必须实现 6 条历史端点 + `encryption/info`（GET），否则侧栏/初始化失败；
- `wps_requests.jsonl` 统计须按 `x-client-component` 过滤（PowerShell 探针 UA 会混入）。

### 4.3 关键代码位置索引（WPS 前端 bundle）

| 模块 | 位置 | 用途 |
|---|---|---|
| `kwpsblankgenerate/res/dist/js/chunk-vendors.js` | `le()` @1013300 | WS 事件分发表 |
| 同上 | `te()` @1007385 / `ne()` @1007401 / `oe()` @1010167 | 组件 start/content/end 处理 |
| 同上 | `Et()` @1036629 | `client.operation.*` 工具分发 |
| 同上 | `kt()` @1035863 | 工具结果回传编码 |
| 同上 | `_cancelled` 赋值：send @1049214 / stop @1052438 / retry @1053074 | 取消状态 |
| 同上 | `onCollectMessage` @1059838 | 事件入 `_events` 唯一入口 |
| `chunk-common.js` | `AiStreamWriter` @132036（add @133392 / finish @133716）；`onAIReply` @100922 / `onAIReplyFinished` @101007 / `onDecision` @100751；`setRestrictUserInteraction` @102938 | 官方写文档协议 |
| `entry.js` | `setRestrictUserInteraction({restricted:!0})` @795206 | 生成期加保护 |
| `chunk-cowork-sdk-ui.js` | 用户气泡过滤 @616930；错误文案 `Fr()` @382300 | UI 渲染 |
| `kwebaihistorysession/entry.js` | `getBaseUrlV5` @419703；`sessionV5ToV3` @748321；`messageV5ToV3` @748430；`getSessionsV5` @748955 | 历史侧栏 SDK |
| `chunk-xml-lab.js` | `commit()` @449209；`liveProtectionType()` @434274 | 保护判定 |

### 4.4 关键 RVA / 导出名（WPS 12.1.0.30323，升级后须重测）

| 模块 | 点 | 解析方式 |
|---|---|---|
| ksolite.dll | `KDomainMgr::getDomainUrl`（P0） | 导出名（mangled） |
| ksolite.dll | `KxJSApiNetworkHandler::httpPost/Get/Put/Delete/Patch`（P2a） | 导出名（mangled） |
| ksolite.dll | `KxJSApiNetworkHandler::httpRequest/httpRequestQing`（遥测） | 导出名 |
| ksolite.dll | `KWpsExtentionMgrImpl::GetProperties` 0x3575a0–0x357790；allow-check 0x0a4740 | RVA（仅诊断） |
| kbasewebapi.dll | `regJSApis` 导出 rva 0xcbe0；Network dispatcher 0x55c0；httpRequest 子 handler 0x76cb0（P2b 遥测） | RVA |
| kbasewebapi.dll | Util.getDomainUrl handler 0x442f0（P1） | RVA |
| kbasewebapi.dll | `L"httpRequest"` @0x13eca8（xref lea @0xe2ce） | RVA（指纹） |
| ksolitejsapi.dll | `WpsExtension.Network.httpRequest` 0x33d40（P2c 遥测，DLL 未加载时 skipped） | RVA |
| libcef.dll | `cef_v8value_create_string`（注入触发）、`cef_v8context_get_current_context`（0x6409e40）、`cef_add_js_inject_info` 0x25e660、`cef_sync_js_inject_info` 0x25e8a0 | 导出名 |
| libcef.dll | `cef_v8context_t.eval` 槽 +0x68；`cef_v8value_t.get_string_value` 槽 +0xc8 | 结构槽位 |
| ucrtbase.dll | `malloc` | 导出名 |
| kso_qt | QString/QArrayData：ref@0 size@+4 alloc@+8 offset@+0x10 | 结构布局 |
| 前端（历史侧栏） | Webpack `require(6521).WpsRequestImpl` / `require(182).WpsEncryptRequestImpl` 的 `prototype.request` | 模块号 |
| 前端（演示 `kwppcopilot`） | Webpack `WpsRequestImpl`（池版 `11757` / 捆绑版 `22888`）、`WpsEncryptRequestImpl`（`49035` / `57300`）、`LoadRequest`（`10229` / `38454`），缺省自动扫 `wpReq.m` 兼容热更新 | 模块号 + 工厂特征 |
| 前端（PDF `kwebaipdfinsight` / `kpdfaigcbox`） | `webpackChunkindex` 的 `WpsRequestImpl`（`8510`）、`WpsEncryptRequestImpl`（`6574`）、`LoadRequest`（`3740`），安装目录与热更新池 `kpdfaigcbox_3.1.0.28075` 哈希一致，缺省自动扫 `wpReq.m` | 模块号 + 工厂特征 |

---

## 5. 当前能力与验收

### 5.1 12 项验收（冻结时 11/1）

| # | 项目 | 状态 | 证据 |
|---|---|---|---|
| 1 | 生成结束 ProtectionType=-1 | ✅ | finalize `ok=true protFinal=-1 method="accept+HIDE+hide"` ×4 |
| 2 | 连续 3 轮旧→新无重复 | ✅ | finish `orderOk=true newOnly=true`（len1=184→len2=272 等） |
| 3 | 生成期面板可见流式文本 | ✅ | 截图 + `stream-push` 轨迹 6→21→111→120→183→262→340 |
| 4 | 停止生成 | ✅（含限制） | DELETE 到达网关，面板回 input 无错误；**宿主丢弃未完成草稿**（DIAG13） |
| 5 | 重新生成 | ✅ | 每轮新 group_id + append 语义 |
| 6 | 复制与显示一致 | △ **#8**（已缓解） | cowork 模式无消息级复制入口（宿主限制）；v1.1.1 已通过右上角设置浮层「复制本次结果」按钮提供本地一键复制 |
| 7 | 关面板重开历史会话 | ✅ **#9** | WPS 源 `sessions/list` ×13 + `history/list` ×4 到达网关；列表/消息/删除/冷页面均实测 |
| 8 | 关网关/卸 hook 官方 AI 可用 | ✅ | 多次实证（官方生成 1779 字 + 官方操作条） |
| 9 | 连续 5 轮不崩 | ✅ | 全程 0xc0000409 0 次 |
| 10 | account / drivekdocscn 污染 0 | ✅ | polluted=0，accountPolluted=false |
| 11 | tool-done / tool-result 一致 | ✅ | 两行 parsed 同值 |
| 12 | status 输出完整 | ✅ | 网关/runner/watchdog/P0-P2/自检告警/consistency |

### 5.2 真流式（`DSH_COWORK_WRITE_TOOL=native-stream`，可切换，默认 native）

- `callModel(..., {onDelta, signal})` SSE；bridge 三段式：`stream-open`（notify 一次 + moveToEnd）→
  `stream-push`（同 taskId，按完整行切闭合 HTML 块，不在标签中间切）→ `stream-finish`（`onAIReplyFinished` 一次）；
- 实测 4 轮：`hasContent/ready=true`、`orderOk/newOnly=true`、`protFinal=-1`、文档中实时显示标题/加粗/列表、无乱码；
- 停止语义：官方「停止确认」丢弃草稿（DIAG13 不可拦截）→ 故默认仍 `native`；
- HTML 分片自测 `stage32_stream_selftest.mjs`：步长 1/7/23/400 标签均平衡（步长≥23 与一次性渲染一致）。

### 5.3 已知限制（必须写进 README / 交付说明）

1. **#8 复制**：cowork 模式无消息级复制入口（官方操作条仅 AiServer/decision 模式挂载）；**v1.1.1 缓解**：已通过右上角设置浮层「复制本次结果」按钮（及胶囊条旁一键「复制」按钮，调用 `GET /api/last-reply`）提供本地一键复制；
2. **停止生成丢弃草稿**：官方「停止确认」→ 宿主原生层撤销未 finish 的草稿，不调 SDK 回调（DIAG13）；已加拦截器 + 30s 兜底，仍以宿主为准；
3. **个人版/版本强绑定**：RVA 表与前端 bundle 位置基于 12.1.0.30323；升级后必须跑 `verify-after-upgrade.ps1`；
4. **历史侧栏依赖 shim**：`--no-shim` 则侧栏「网络异常」；
5. **原生面板接管需 python+frida**（另需自助脚本通过加载项桥提供设置入口，见 §7 规划）。

---

## 6. 工程教训与注意事项

### 6.1 崩溃复盘（0xc0000409 全记录）

| 时间 | 进程 | 根因 | 修复/规则 |
|---|---|---|---|
| 12-19 | 24632 | P0 sret 用 ref=1 自定义块被 Qt free | 改 **ref=-1 静态 QArrayData** |
| 12-19 | 24632 | 0x442f0 retVal 原地改共享块 | 整串白名单 + **d 指针替换** |
| 12-20 17:31 | 9760 | 同进程两个只读 Frida session **并行 unload** | 规则：**一 pid 一 session，绝不并行 unload**（多探针合并一脚本） |
| 12-20 18:01 | 22060 | `start-hook.bat stop` 用 taskkill 后立即重挂 | 改 **stop 文件协议 + 串行 unload/detach**，零 taskkill；watchdog 响应 stop 不复活 |
| 12-20 19:29 | — | watchdog 单实例守卫按命令行匹配，把含脚本路径的宿主子 shell 误杀 | 改**心跳 pid** 判定（`hook_watchdog.heartbeat`） |
| 12-20 20:39 | — | watchdog 曾在 gateway DOWN 时 relaunch 失败 | 探测重试 3 次（PS 5.1 冷启动误判） |

### 6.2 工具与探针纪律

- Frida 17：`Module.findExportByName` 已移除 → `Process.getModuleByName(n).findExportByName(x)`；
- 日志会含 Cookie/登录态：只存本地 `hook\`，`wps_sid` 只内存透传、`redactUrl` 脱敏；
- 自测脚本必须 `DSH_COWORK_WS_LOG`/`DSH_WPS_REQ_LOG` 指向临时文件（曾污染 `cowork_ws.jsonl` 一条假阳性）；
- 探针输出用 `--tag` 分文件，不覆盖历史证据；
- 证据口径以 **`tool-result`** 行为准（`tool-done.parsed` 曾为空，已修）；
- 统计 WPS 源请求必须过滤 `x-client-component`（PowerShell UA 混入）；
- 面板坐标自动化：自绘 UI 的 `PostMessage` 无效，用物理鼠标+剪贴板；stop 确认框需 `SetWindowPos(TOPMOST)`
  后点 `(0.87w, 0.74h)`（基于 12.1.0.30323 实测，升级重测）；`PostMessage(WM_CLOSE)` 等价取消；
- 无人值守测试用 `stage28_ui.ps1`（像素自定位）/ `stage29_ui.ps1`（窗口相对坐标）/ `stage30_cleanup.ps1`（清理，不保存关闭）。

### 6.3 自检与监控（stage33/34 收敛与门控加固后）

- `selfcheck.json` 只保留存活 attached pid；`stalePids` 记录历史并设 FIFO 上限（最多保留最近 50 个，stage34）；`consistency` 校验
  `selfcheck.pids ⊆ attachedWps ⊆ 存活 wps`；不一致 → 黄色 WARNING + MCP warnings；
- P0 污染守卫：`[P0 POLLUTION]` 针对 account/drivekdocscn；
- watchdog 每 ~5s 心跳 `{pid,tsUtc,runnerPid,wpsRunning,mode,interval}`（`runnerPid` 实时回填存活 runner PID，无则 `0`）；心跳 age>60s 或 pid 死 → 告警；runner 每 5s 检查 watchdog 连续 2 节拍死亡才拉起；
- **待机态识别（stage34）**：当 `watchdogHeartbeat.mode == "idle-no-wps"`（心跳存活且未超时）且本机无存活 `wps.exe` 时，`/api/hook-status` 返回 `standby: true, mode: "idle-no-wps"`，`runnerAlive=false` 不产生黄色告警，`status-hook.ps1` 友好展示待机信息；若存在存活 `wps.exe` 但 `runnerAlive=false`，仍保留黄色告警；
- 网关侧 attachedWps 用 `tasklist` 校验进程名 = wps.exe（防 PID 复用误判）。

### 6.4 日志/产物清单（快速索引）

```
hook\wps_requests.jsonl            网关全量 HTTP 请求（脱敏；stage46 起含 /api/v2/* 与 404 /office/v5/ai/*）
hook\gateway_model_calls.jsonl     本地模型调用脱敏证据（stage46：{at,path,model,ms,ok,degraded,replyLen}，DSH_MODEL_CALL_LOG 可覆盖）
hook\cowork_ws.jsonl               WS 双向帧（真实流量）
hook\stage32_stream_ws.jsonl       真流式回归证据（隔离）
hook\stage33_diag13.jsonl          停止草稿 DIAG13 证据
hook\stage24_rewrite_*.log         P0/P1/P2 命中/污染/自检；[ENT DIAG] 权益探针（stage42，--ent-diag 启用）
hook\selfcheck.json                最新自检（按存活 pid；含 ent-diag probes: diag/off，stage42）
hook\hook_watchdog.heartbeat       看门狗心跳 {pid,tsUtc,runnerPid,interval}
hook\hook_runner.out/err/exit.log  runner 日志与退出原因（ENT DIAG=ON 启动行在此）
hook\stage42_acceptance.md         stage42 权益桩验收
hook\stage42_diag_report.md        4 入口权益拦截层判定（A/B/C/D 口径 + 点选清单）
hook\stage43_acceptance.md         stage43（42-B）权益桩修补与 Webview shim 扩展验收
hook\stage43_diag_report.md        stage43（42-B）4 入口实机终判报告
hook\stage44_acceptance.md         stage44（42-C1）多进程挂接扩展、B 类白名单修复与只读诊断验收
hook\stage44_diag_report.md        stage44（42-C1）4 入口原生链路定论与 42-C2 最小修改建议
hook\stage45_acceptance.md         stage45（42-指挥端）P0 调用方限定权益改写验收（由 stage46 补写）
hook\stage45_diag_report.md        stage45（42-指挥端）诊断报告（由 stage46 补写）
hook\stage46_acceptance.md         stage46（42-D）日志证据、PDF 本地文本直通、aiapichatserver 诊断与 4 入口实机验收
hook\stage46_diag_report.md        stage46（42-D）诊断报告（含应用层密文信道定论）
hook\stage46_shots\                stage46 4 入口实机截图与 DSH_ENT_REWRITE=0 回退对照截图
hook\stage47_acceptance.md         stage47（42-E）Excel /api/v2/* + V5 AESGCM 与 PDF 本地全文总结验收
hook\stage47_diag_report.md        stage47（42-E）加密信道与 PDF 上传链路诊断报告
hook\stage47_shots\                stage47 4 入口实机截图与回退对照截图
hook\stage48_acceptance.md         stage48（v1.2.0 发布冻结）全量回归、默认模式实机复验、回退开关与快照验收
hook\stage48_shots\                stage48 默认模式 4 入口实机复验与回退对照截图（01..05）
hook\stage49_acceptance.md         stage49（42-G，v1.2.1）Excel 条件格式闭环验收（实机 + 全量回归 + 快照）
hook\stage49_diag_report.md        stage49（42-G）ketaiconditionalformat.dll 响应消费路径诊断报告（RVA 证据）
hook\stage49_shots\                stage49 实机截图（01 条件格式闭环、02 写公式回归、03/04 PDF 回归、05 回退对照）
hook\stage49_dis.py                ketaiconditionalformat.dll 只读静态分析工具（xref/func/strings/callers）
hook\stage49_ui.py                 实机验收 Win32 鼠标/键盘/截图驱动（只操作本机 UI，不触碰安装目录）
gateway\stage46_logging_selftest.mjs   stage46 请求日志与模型调用日志隔离自测（4/4 PASS）
gateway\stage46_pdf_local_selftest.mjs stage46 PDF 本地 context_info 直通与纯 file_id 降级自测（2/2 PASS）
gateway\stage43_shim_selftest.mjs  pdfMainShim / etEntShim Node vm 隔离自测（7/7 PASS，含 et.local.wps.cn 与 kpubaigcbox）
gateway\stage47_v2_crypto_selftest.mjs stage47 /api/v2/* AES-256-CBC 加解密往返与明文回退自测（4/4 PASS）
gateway\stage49_condfmt_selftest.mjs stage49 条件格式响应契约自测（5/5 PASS：qingqiu_codex 字段位置 / 纯 JS / VBA 回退 / 日志脱敏）
gateway\v2-crypto.mjs              /api/v2/* AES-256-CBC 透明加解密模块（stage47；DSH_V2_CRYPTO=0 可关）
gateway\entitlement-stub.mjs       统一权益桩（stage42；DSH_ENTITLEMENT_STUB=0 可关）
gateway\stage42_template\entry_cfg_687822.json  function_list 模板（随仓库交付；stage48 起作为 .cache 缺失时的兜底，只读提取自 kpdfaigcbox）
gateway\.cache\stage42\            function_list 模板缓存（entry_cfg_687822.json，只读提取自 kpdfaigcbox；优先读取，不入发布快照）
hook\stage42_probe_extract.py      只读提取 bundle 内嵌默认模板（stage42 探针脚本）
hook\stage42_scan_exports3.py      只读扫描 ksolite 权益导出（stage42 探针脚本）
hook\verify-after-upgrade.ps1      升级后三态验证
release\v1.2.5-20261224\           v1.2.5 冻结快照 + MANIFEST.md（当前发布）
release\v1.2.4-20261224\           历史冻结快照 + MANIFEST.md
release\v1.2.3-20261224\           历史冻结快照 + MANIFEST.md
release\v1.1.0-20261221\           历史冻结快照 + MANIFEST.md
release\v1.0.0-20261220\           历史冻结快照 + MANIFEST.md
gateway\.cache\ai-sessions.json    历史会话库（V5 形状）
gateway\.cache\ai-encryption-key.pem 本地 RSA-2048 密钥
```

---

## 7. 下一步规划（阶段 11+，按用户新需求调整）

> 用户 2026-12-20 澄清后的目标：
> **只用原生 WPS AI 界面**（不保留自建 DSH AI 侧边栏作为必需界面），**在 WPS AI 界面内置一个「设置」入口**
> 配置 API/选模型/接入 MCP，**独立 MCP** 供其他 Agent 操作文档；守护只在用 WPS 时活动；支持便携一键安装；四件套覆盖。

### 7.1 P0 · 守护 WPS 门控（替代 schtasks）— ✅ 核心门控已完成（stage34，2026-12-21）

- ✅ **watchdog WPS 门控（已完成）**：`hook_watchdog.ps1` 每轮调用 `Get-WpsProc` 检测 `wps.exe`：
  - 无 `wps.exe` → 进入 `mode="idle-no-wps"` 待机，不拉起 `wps_ai_hook.py`（仅状态切换写日志，防刷屏）；**网关保活不受门控影响**，确保 MCP 随时可用；
  - 检测到 `wps.exe`（且无 `hook.stop`）→ 切回 `mode="active"`，自动拉起并守活 `wps_ai_hook.py`；
  - 心跳文件 `hook\hook_watchdog.heartbeat` 增补 `wpsRunning`、`mode` 并修复 PS 5.1 单元素数组解包问题，准确回填 `runnerPid`（无 runner 时为 `0`）；`$node` 改为基于 `$root` 的相对路径；
- ✅ **runner 无 WPS 宽限退出（已完成）**：`wps_ai_hook.py` 新增 `--idle-exit-seconds`（默认 `60`，`0` 禁用），连续无存活 `wps.exe` 达宽限后优雅退出（不写 `hook.stop` 不杀 watchdog），在 `hook_runner.exit.log` 记 `idle-no-wps`，清理 `hook.pid` 并刷新 `selfcheck.json`；
- ✅ **待机态识别（已完成）**：`/api/hook-status` 与 `status-hook.ps1` 在 `mode="idle-no-wps"` 且无存活 `wps.exe` 时识别为正常门控待机（`standby: true`、`warnings: []`），有 WPS 但无 runner 仍保持黄色告警；验收见 `hook\stage34_acceptance.md`；
- ✅ **用户级开机自启快捷方式（已完成，stage37，2026-12-21）**：通过 `install.bat` / `scripts\setup-portable.ps1` 可在用户级启动目录（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\DSH-WPS-Local-AI.lnk`，无需管理员权限、不注册 `schtasks`）创建自启快捷方式，调用 `scripts\autostart-launcher.ps1` 静默保活网关与 WPS 门控 watchdog；`install.bat uninstall` 自动清除该快捷方式。

### 7.2 P0 · 设置入口（只存在于原生 WPS AI 界面）— ✅ 已完成（stage35，2026-12-21）

- ✅ **网关配置热重载与测试 API（`gateway\server.mjs`）**：
  - `GET /api/config`：返回 `defaultProfile`、脱敏 `profiles`（`hasApiKey` / `apiKeyMasked`，绝不返回明文 key）及按当前工作区路径自动生成的 `mcpConfig`（优先指向 `runtime\node.exe` 与 `mcp\wps-ai-mcp.mjs`）；
  - `POST /api/config`：校验 `http(s)://` URL、非空 `name`、`temperature`（0~2）；支持 key 保留语义（未传或 `keepApiKey:true` 且为空时保留原 key，`clearApiKey:true` 清空）；临时文件 + `rename` 原子落盘并原地更新内存 `config`，使 `selectedModel()`、cowork WS、`/api/chat`、`/api/models` **立即生效，无需重启网关**；
  - `POST /api/config/test`：10s 超时内优先探测 `GET <baseUrl>/models` 拉取模型列表，上游不支持时自动回退极简 `POST /chat/completions`，绝不泄露 key；
  - `GET /api/ui/settings-overlay.js`：托管纯原生 HTML/CSS/JS + Shadow DOM 隔离的设置浮层（`gateway\settings-overlay.js`）。
- ✅ **原生 WPS AI 面板注入（方案 A，`hook\stage31_network.js`）**：
  - 经由现有 V8 probe 确认页面白名单（`kwpsblankgenerate/res/dist/entry.html`、`kwebaihistorysession/entry.html`、`kwpsaigc`、`kwebwpscopilot`/`kwpscopilot`），幂等挂载右上角贴边悬浮按钮 `⚙ 本地模型`（`#dsh-local-ai-settings-root` + `data-dsh-settings-ui="mounted"`），不遮挡原生输入框与发送按钮，可收起/展开；
  - 浮层仅包含：本次生成结果一键复制（「复制本次结果」按钮 + 胶囊条旁一键「复制」小按钮，调用 `GET /api/last-reply`）、本地 OpenAI 兼容模型配置（Base URL / API Key / 模型名 + 拉取模型下拉 / Temperature / 测试连接 / 保存并立即生效）、MCP `mcpServers` JSON 一键复制、`/api/hook-status` 运行状态摘要与告警展示；不含灵犀 `wps_sid`，不启用旧 `addins\*` 侧边栏；
  - 隔离自测与验收见 `gateway\stage35_config_selftest.mjs` 与 `hook\stage35_acceptance.md`。

### 7.3 P0 · 独立 MCP 产品化（其他 Agent 装即用）— ✅ 已完成（stage36，2026-12-21）

- ✅ `mcp\wps-ai-mcp.mjs` 升级至 `v0.2.0`，保持零 npm 依赖（仅 Node.js 内置模块）、标准 stdio JSON-RPC 2.0 与 `stdout` 零杂日志；
- ✅ 新增配置与模型工具：`wps_ai_settings`（`get` / `update` / `test`，绝不回显明文 `apiKey`）、`wps_ai_models`（支持 `fetchUpstream: true`）；
- ✅ 补全文档操作一等工具（复用 `OfficeHelper.cs` 已有命令，零重复造轮子）：`wps_doc_read`、`wps_doc_write`、`wps_sheet_ops`、`wps_ppt_ops`、`wps_doc_export_pdf`（复用 `save` 的 `.pdf` 导出能力），同时保留全部原 8 个工具与 `wps_doc_command` 底层兜底；
- ✅ 离线网关友好中文错误提示（`ECONNREFUSED` / 超时均不崩溃）与严格参数校验；
- ✅ 完善 `mcp\README.md`、`README.md` 并通过独立隔离端到端自测 `mcp\stage36_mcp_selftest.mjs`（含真实 WPS 静默临时文档读/写/替换/导出 PDF 闭环），详见 `hook\stage36_acceptance.md`。

### 7.4 P1 · 便携一键安装（无环境办公电脑）— ✅ 已完成（stage37，2026-12-21）

- ✅ **零系统环境依赖**：优先探测项目自带便携 `runtime\node.exe`（win-x64）与 `runtime\python\python.exe` + `runtime\python312`（Frida），缺失时回退 `PATH`；
- ✅ **重构入口与核心脚本（严格 ASCII-only）**：`install.bat` 透传参数至 `scripts\setup-portable.ps1`，支持：
  - `install.bat`（交互式便携安装：初始化 `gateway\config.json`、隐式脱敏配置 API Base URL / Key / Model 并原子落盘、启动网关与 WPS 门控 watchdog、询问创建用户级 Startup 快捷方式 `DSH-WPS-Local-AI.lnk` 指向 `scripts\autostart-launcher.ps1`、打印便携 `mcpServers` JSON）；
  - **默认不注册旧 `addins\*` 侧边栏**（仅显式传入 `--with-addins` 时才调用 `scripts\install-wps-addins.ps1`）；
  - **缺 Python/Frida 自动优雅降级**：不中断安装，明确提示 `[WARN] Python/Frida unavailable -> Native WPS AI panel hook skipped; Gateway + MCP mode is ready.`，网关与 MCP 仍正常就绪；
  - `install.bat uninstall`（完整卸载：通过 `hook\stop-hook.ps1` 优雅卸 hook 零 `taskkill`、仅停本项目端口网关、删除 Startup 快捷方式、清理旧加载项注册、保留 `gateway\config.json` 并提示恢复官方 AI）；
  - `hook\start-hook.bat` 同步移除全部硬编码绝对路径回退，并对齐缺 Frida 降级与无 `wps.exe` 时直接走 watchdog `idle-no-wps` 门控；
- ✅ **PATH 隔离实测验收**：`scripts\stage37_install_selftest.ps1` 将子进程 `PATH` 收缩为仅 `System32` + `WindowsPowerShell\v1.0`，验证完整便携安装、缺 Python/Frida 降级与完整卸载 3 个场景全通过，且零污染真实配置/Startup/WPS，详见 `hook\stage37_acceptance.md`。

### 7.5 P1 · 多组件接管（Excel/PPT/PDF）

| 组件 | 端点族（已扫 96 条 /office/v5/ai/* 归纳） | 状态 |
|---|---|---|
| Word 文字 | `aigc/completions/*`、`cowork/*`、`insights/*` | ✅ 已完成 |
| Excel 表格 | `sheetpilot/chat`、`sheetpilot/data_agent/{update_table,formula_companion,formula_correction,formula_explain,sample}`、`sheetpilot/{formula_repair,chart_insight,rec_pivot_table,line_wrapping,configs/*}`、`et/etagent/api/v1/*`、`ingress/privilege/*` | ✅ 静态协议逆向 + `gateway\et-bridge.mjs` 模块化接管 + `stage31_network.js` 设置浮层白名单 + `stage38_excel_selftest.mjs` 7/7 隔离自测通过（复用 P0 `aiapichatserver`/`aiapichatserverv5`，零污染；待用户在 WPS 表格实机点选公式/AI 面板复核实时流量，详见 `hook\stage38_acceptance.md`） |
| PPT 演示 | `generator/slides/outline/{contents,lingxi/generate,async_tasks/*}`、`generator/slides/{agent/style/generate,gen_html,gen_slide,gen_tpl_from_ppt}`、`slides/{text/proof,font_color_recommand,content/*,theme_tpl/*,layout/options}`、`aigc/completions/compose`（SSE+加密） | ✅ 已真机闭环打通：`gateway\wpp-bridge.mjs` 模块化接管 + `apiWpsCompose` SSE/加密升级 + `ai-encryption.mjs` 16B IV 修复 + `stage31_network.js` `wppMainShim`（`WpsRequestImpl` `11757`/`22888`、`WpsEncryptRequestImpl` `49035`/`57300`、`LoadRequest` `10229`/`38454`）与设置浮层白名单 + `stage39_ppt_selftest.mjs` 8/8 隔离自测通过；真机触发「AI 检查校对」已实证 `x-client-component: wpp` 加密请求直达网关并正常渲染，零污染零崩溃（详见 `hook\stage39_acceptance.md`） |
| PDF | `insights/conversation/{chat,sample_questions}`、`insights/summarizer/summarize`、`aigc/completions/compose/kdocs-pdf/*`、`aigc/completions/correct*`（含 `wps_pdf/smartsearch_v2`）、`ext/config/function_list`、`ext/file/*`、`generator/document/{format,quote/*}` | ✅ 已完成模块与自测闭环（四件套收官）：双目录静态逆向确认 `kwebaipdfinsight` 与 `kpdfaigcbox`（安装目录与热更新池一致）协议与严格 SSE/JSON 解析字段 + `gateway\pdf-bridge.mjs` 模块化接管（复用 `getModel()`/`callModel()` 与 V5 透明加解密；云端仅 `file_id` 无正文场景优雅降级）+ `stage31_network.js` `pdfMainShim`（`8510`/`6574`/`3740` + `{reader, getStream}` SSE 适配）与设置浮层白名单 + `stage40_pdf_selftest.mjs` 8/8 隔离自测通过（Excel/PPT 零回归，详见 `hook\stage40_acceptance.md`） |
| 通用 | 菜单 21 按钮：文本类 14 个走同族 API（P0 已覆盖域名层，网关需逐个补响应格式）；出图类 2 个（`generator/image/*` 需接图像模型）；PPT 生成（`generator/slides/*`） | 逐步 |

### 7.6 P2 · 其他可选

- `schtasks` 兜底（需用户明确同意，未注册）；
- ✅ 心跳 `runnerPid` 回填真实值与 `stalePids` FIFO 上限（50）已于 **stage34** 完成（见 §3.9 / §6.3 / `hook\stage34_acceptance.md`）；
- ✅ **权益前置拦截（stage42，2026-12-21）**：
  - **网关统一权益桩 `gateway\entitlement-stub.mjs`**（任务 1）：统一放行 Webview JS 权益前置——
    `POST /privilege_auth/v2/can_use` 全字段档位（`ai_available:true / reason_code:0 / can_continue:true /
    has_privilege:true / is_agree:true / success:true / is_post_auth:false / is_sign_privacy:true /
    limit_code:0 / is_open_trial:false / check_flow_ext.tiance:{show:false,need_auth:false}`，对应前端
    `updateCheckAiAccessRes` 与 `reason_code<2000` 判定，kpdfaigcbox @258989、kwebaipdfinsight @163712、
    ketaiconditionalformat @398193、ketaitoolbox checkAtomicPrivilege @1067526 四处消费点全覆盖）；
    `/privilege_auth/v2/*` 兼容档位 + `unhandledPrivilegePath` 日志；`/office/v5/ai/ingress/privilege/*`
    与 et-bridge 字段一致；`function_list` 全量启用（内嵌默认模板 `data.list` + `functions[] is_open:true/
    has_privilege:true` + `vip:false` + `need_pay:false` + `conf_symbol` 回显；权威形状自
    `kpdfaigcbox entry.js @687822` 提取至 `gateway\.cache\stage42\entry_cfg_687822.json`）；
    `preference_settings/list` code:0；x-encryption-* 兼容（解密失败回落明文，绝不 500）；
    server.mjs 分发点位于 isEtAiPath/isWppAiPath/isPdfAiPath 与 PASSTHROUGH 兜底之前；
    `DSH_ENTITLEMENT_STUB=0` 一键关闭回退对照。隔离自测 `gateway\stage42_entitlement_selftest.mjs`
    **5/5 PASS**（can_use 档位 / Cookie 脱敏零泄漏 / ingress 字段 / function_list / 关闭回退 404），
    回归 stage38 7/7、stage39 8/8、stage40 8/8 全 PASS。验收：`hook\stage42_acceptance.md`。
  - **只读权益诊断（任务 2）**：`--ent-diag` / `DSH_ENT_DIAG=1` 启用后，对 ksolite.dll 5 个权益导出
    （`CheckAIPrivilegeForbid` / `canOpenUnifyVipDlg` / `hasCoworkEntrancePrivilege` /
    `isPrivilegedAccount` / `isVip@KCloudSvrProxy`，导出表静态确认全部位于 ksolite，15,068 导出；
    `kpdfaigcbox.dll`/`ketaidataanalysis.dll` 导入表交叉引用 CheckAIPrivilegeForbid）做只读
    `Interceptor.attach`：onEnter 计数，onLeave 前 20 次记
    `[ENT DIAG] fn=<短名> ret=<0|1> caller=<模块+偏移> count=<n>`（isVip 只记计数）；
    绝不 `retval.replace`、绝不改参数。selfcheck 增加 `ent-diag probes` 键（`'diag'`=已挂 /
    `'off'`=未启用，status-hook 与 /api/hook-status 均视为合法态不误报黄色）。
    stage31 探针扩展：V8 probe JSON 增加 `pdfPriv`（`data-dsh-pdf-priv`，PDF 页面 fetch/XHR 捕获
    `/privilege_auth/` 路径，只读）；`pdfMainShim.allowed()` **未改**（can_use 不放行，零白名单变更）。
  - **阶段 42-B（stage43，2026-12-22）**：
    - **网关桩 3 项修补**：`gateway\entitlement-stub.mjs` 成功档位 `reason_code` 修正为 `1001`（`FREE_PRIVILEGE=1001`，满足 `!!ai_available && !!reason_code && reason_code < 2000`，`last_reason_code:0`、`limit_code:0`）；`finish()` 改为整包 `JSON.stringify(payload)` 加密直接 `res.end(enc)`；`gateway\server.mjs` `CORS_ALLOW_HEADERS` 补齐 `client-type/client-ver/client-chan/client-lang/x-client-web/x-user-token/x-csrftoken` 放行 `OPTIONS` 预检。`gateway\stage42_entitlement_selftest.mjs` 扩至 **7/7 PASS**。
    - **Webview shim 扩展（`hook\stage31_network.js`）**：`pdfMainShim` 放行 `/privilege_auth/` 并在 fetch/XHR/`buildGatewayRequest` 剥离登录态头、`credentials:'omit'`/`withCredentials=false`；新增 `etEntShim` 覆盖 `ketaitoolbox`/`ketaidataanalysis`/`ketaiconditionalformat` 页面（fetch + XHR + webpack `WpsRequestImpl`/`WpsEncryptRequestImpl`，`data-dsh-et-ent-shim` marker）；`evalCurrent` 取消 `v8Attempts>=80` 全局上限，改为按 `href` 计数（单页 ≤15 次）+ 400ms 节流 + 已挂载降频。新增 `gateway\stage43_shim_selftest.mjs` **6/6 PASS**，回归 stage38 7/7、stage39 8/8、stage40 8/8 全 PASS。
    - **实机就绪**：已带 `DSH_ENT_DIAG=1` 优雅重启并完成 4 入口实机终判，4 入口均命中原生前置拦截且暴露 B 类白名单缺口。验收见 `hook\stage43_acceptance.md`、`hook\stage43_diag_report.md`。
  - **阶段 42-C1（stage44，2026-12-22）**：
    - **挂接目标扩展**：`wps_ai_hook.py`、`hook_watchdog.ps1`、`start-hook.bat`、`status-hook.ps1`、`gateway\server.mjs`（`getWpsPidSet()`）统一扩展至 `{wps.exe, et.exe, wpspdf.exe, wpp.exe}`；`write_selfcheck()` 兼容 `n/a`/`True`/`'diag'`/`'off'` 混合。
    - **B 类白名单修复**：`etEntShim` 放宽至 `https://<sub.>.local.wps.cn`（覆盖 `et.local.wps.cn`）；`pdfMainShim` 与设置浮层白名单补齐 `kpubaigcbox`（含 pool 路径）；`stage43_shim_selftest.mjs` 扩充并 7/7 PASS，全量回归（stage38/39/40/42）PASS。
    - **只读原生诊断 `[ENT DIAG2]` 与实机定论**：新增 `ksolite!getDomainFromUrl`、`Qt5NetworkKso!QNetworkAccessManager::post`、`kcopilotentrylite.dll` 导出只读探针；带 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 优雅重启并实机点选 4 入口，确认 4/4 入口原生 `can_use` 均由 `et.exe`/`wpspdf.exe` 内的 `kcopilotentrylite.dll` 先经 `KDomainMgr::getDomainUrl("personalaibus")` 解析域名、再经 `Qt5NetworkKso::post` 发出（`CheckAIPrivilegeForbid` 0 命中）；推荐 42-C2 首选在 P0 白名单加入 `personalaibus`（详见 `hook\stage44_acceptance.md`、`hook\stage44_diag_report.md`）。
  - **阶段 42-指挥端（stage45，2026-12-22，文档由 stage46 补齐）**：
    - 在 `hook\stage24_rewrite.js` P0 `onLeave` 中引入 `personalaibus` **调用方限定改写**：仅当调用方属于 `kcopilotentrylite.dll`（实测 `kcopilotentrylite.dll+0x1346d`）时将 `personalaibus` 改写为 `http://127.0.0.1:8788`（`[P0 ENT REWRITE]`），其它模块走 `[P0 ent-passthru]` 零污染；提供 `DSH_ENT_REWRITE=0` / `--no-ent-rewrite` 回退开关。
    - 实机复核确认 `et.exe`/`wpspdf.exe` 原生 `POST /privilege_auth/v2/can_use` 均已进入 `wps_requests.jsonl`（覆盖 `et_formula`/`et_conditional`/`pdf docsummerize`/`pdf selection_explain`），不再弹原生权益框；但当时未产出 stage45 文档/截图，且存在 3 项未闭环（`/api/v2/*` 404 与日志盲区、PDF `assist_reading/explain` 误降级、条件格式未验证提交），均交由 stage46 补齐与闭环。详见 `hook\stage45_acceptance.md`、`hook\stage45_diag_report.md`。

### 7.7 Stage 46（42-D，2026-12-22）— 证据闭环、PDF 本地直通与 `aiapichatserver` 实机定论

- **证据基础设施**：`gateway\server.mjs` 新增脱敏模型调用日志 `hook\gateway_model_calls.jsonl`（`DSH_MODEL_CALL_LOG` 可覆盖），`shouldLog` 改为仅排除本地管理白名单（放行 `/api/v2/*` 与 404 `/office/v5/ai/*` 记录），`COMPOSE_LOG` 支持 `DSH_COMPOSE_SAMPLES` 覆盖（`stage39_ppt_selftest.mjs` 不再污染样本文件）；新增 `gateway\stage46_logging_selftest.mjs`（4/4 PASS）。
- **PDF 本地文本直通**：`gateway\pdf-bridge.mjs` 将 `context_info`/`quote`/划选文本纳入可用正文，仅在完全无正文且只有云端 `file_id` 时走 `shouldDegradeCloudOnly`；新增 `gateway\stage46_pdf_local_selftest.mjs`（2/2 PASS）。实机「划选解释」全链路打通（`POST /office/v5/ai/insights/assist_reading/explain` → `gateway_model_calls.jsonl` `ok=true, ms=7501, replyLen=209` → 侧边栏渲染中文解释，`hook\stage46_shots\04_pdf_explain.png`）。
- **Excel `aiapichatserver` 实机定论**：证伪此前未实证的 `/office/v5/ai/et/formula` 路径；实机抓包确认写公式与条件格式均走 `aiapichatserver` 的 `/api/v2/session/create` 与 `/api/v2/chatet/data_structured`，且请求/响应体均走应用层 Base64 密文协议。网关已新增 `/api/v2/*` 兼容路由（条件格式已触发本地模型调用 `ok=true, ms=13600, replyLen=409`），但客户端无法解密明文 JSON/SSE（写公式弹窗报 60003，条件格式未渲染）；PDF 全文总结仅发出 `can_use` + `sessions/create` 即报「服务器异常」。
- **回退对照与全量回归**：8 项自动化自测全部 PASS；`DSH_ENT_REWRITE=0` 实机验证原生「权益提示」弹窗恢复（`05_rollback_ent_off.png`），切回默认开启后 `status-hook.ps1` 全绿、`polluted=0`、零 `wps_sid`/Cookie 明文泄漏。详见 `hook\stage46_acceptance.md`、`hook\stage46_diag_report.md`。

### 7.8 Stage 47（42-E，2026-12-22）— Excel `/api/v2/*` + V5 AESGCM 加密闭环与 PDF 本地全文总结打通

- **加密信道只读探针与纯网关实现**：在 `hook\stage24_rewrite.js`（`ENT_DIAG2`）新增按导出名解析的 `ksolite!KAesEncrypt::aesEncryptCBCMode` / `aesDecryptCBCMode`、`Qt5NetworkKso!QNetworkAccessManager::createRequest` 与脱敏 `KxLoggerLite::writeInfo` 只读探针。实测确认 `/api/v2/*` 使用固定 32B Key + 16B IV 的 AES-256-CBC（PKCS#7 + Base64 + `Content-MD5`），新增 `gateway\v2-crypto.mjs`（`DSH_V2_CRYPTO=0` 可关闭）与 `gateway\stage47_v2_crypto_selftest.mjs`（4/4 PASS），零原生行为改动。
- **V5 RSA/AESGCM 与 `60003` 根因修复**：`gateway\ai-encryption.mjs` 统一输出官方 SPKI DER + `BEGIN/END RSA PUBLIC KEY` 格式，并支持原生 `kaichatclient.DLL` 完整 24B UTF-8 `nonce` 作为 AESGCM IV；`gateway\server.mjs`（`apiHistory`）、`gateway\et-bridge.mjs`、`gateway\pdf-bridge.mjs` 对原生 V5 响应改为**单行紧凑 JSON**（消除 `wrapStreamCallback` 按 `\n` 切分导致的 `60003`）。
- **Excel 写公式 & 条件格式实机闭环**：`et-bridge.mjs` 适配 `formula_companion` 与 `et_condition`（`excel_js_res.output`/`json_res.output` + `FormatConditions.Add`）。实机「AI 写公式」输出 `=SUM(A1:A10)` 且 `C1=550`（`01_et_formula.png`）；「AI 条件格式」使 `A6:A10` 标红并提示「已完成标记」（`02_et_conditional.png`）。
- **PDF 本地「全文总结」打通与「划选解释」回归**：`pdf-bridge.mjs` + `server.mjs` 实现本地上传链路 `GET /office/v5/ai/generator/document/upload_url_batch` → `PUT /_dsh_upload/pdf/:id`（落盘 `.cache\pdf-uploads\` + 纯 JS PDF 文本提取）→ `POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize` 流式摘要；`stage31_network.js` 补齐 `karticlewebcloudsummary` 白名单。实机「全文总结」（`03_pdf_summarize.png`）与「划选解释」回归（`04_pdf_explain.png`）均由本地模型真实回复。
- **全量回归与回退对照**：9/9 自动化自测全部 PASS；`DSH_ENT_REWRITE=0` 实机复现官方「权益提示」弹窗（`05_rollback_ent_off.png`）；恢复默认开启后 `status-hook.ps1` 全绿、`polluted=0`、零 `wps_sid`/Cookie/prompt/密钥泄漏。详见 `hook\stage47_acceptance.md`、`hook\stage47_diag_report.md`。

### 7.9 Stage 48（2026-12-22，发布冻结 v1.2.0）— 全量回归、默认模式实机复验与快照冻结

- **版本与文档冻结**：`package.json` 升至 **v1.2.0**，`scripts.check` 扩为 33 步 `node --check`（含 `gateway\v2-crypto.mjs`、`gateway\entitlement-stub.mjs`、`gateway\stage46_logging_selftest.mjs`、`gateway\stage46_pdf_local_selftest.mjs`、`gateway\stage47_v2_crypto_selftest.mjs` 及全部自测脚本）；`README.md` 升级为 v1.2.0（2026-12-22，覆盖 stage42–48）；本主文档升级为 v2.2 并新增本节；新增 `hook\stage48_acceptance.md`；`install.bat` 由 LF 转为 CRLF（`.bak-dsh48` 备份）；改动前均已备份 `<file>.bak-dsh48`。
- **快照自包含修复**：`gateway\entitlement-stub.mjs` 在 `.cache` 模板缺失时回退读取随仓库交付的 `gateway\stage42_template\entry_cfg_687822.json`（只读模板，stage48 新增；`.bak-dsh48` 备份），使不含 `.cache` 的发布快照在全新安装下也能返回完整 `function_list` 形状，`stage42_entitlement_selftest.mjs` 在快照目录内 5/5 PASS。
- **静态检查**：34 个 JS 文件 `node --check` 全部通过（`package.json` 33 步 check `FAILED=0`）；`python -m py_compile hook\wps_ai_hook.py` 退出码 0；核心运行脚本（`hook\start-hook.bat`、`hook\status-hook.ps1`、`hook\stop-hook.ps1`、`hook\hook_watchdog.ps1`、`hook\verify-after-upgrade.ps1`、`install.bat`、`scripts\*.ps1`）全部 ASCII-only；全部 `.bat` 为 CRLF（`install.bat` 于本阶段修正）。如实记录：21 个非核心历史探针 `hook\*.ps1` 仍含非 ASCII 注释，`.ps1` 均为 LF 行尾（不参与交付运行路径，未在本阶段改动）。
- **全量回归（14 项隔离自测 + 实机 cowork WS + 安装自测 + 升级三态）**：
  - `gateway\stage42_entitlement_selftest.mjs`：`ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)`（EXIT=0）
  - `gateway\stage43_shim_selftest.mjs`：`ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED`（EXIT=0）
  - `gateway\stage38_excel_selftest.mjs`：`[7/7] Upstream failure graceful degradation OK. ALL CHECKS PASSED!`（EXIT=0）
  - `gateway\stage39_ppt_selftest.mjs`：`[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!`（EXIT=0）
  - `gateway\stage40_pdf_selftest.mjs`：`ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)`（EXIT=0）
  - `gateway\stage46_logging_selftest.mjs`：`ALL 4/4 STAGE46 LOGGING SELFTESTS PASSED`（EXIT=0）
  - `gateway\stage46_pdf_local_selftest.mjs`：`ALL 2/2 STAGE46 PDF LOCAL SELFTESTS PASSED`（EXIT=0）
  - `gateway\stage47_v2_crypto_selftest.mjs`：`ALL 4/4 STAGE47 V2 CRYPTO SELFTESTS PASSED`（EXIT=0）
  - `mcp\stage36_mcp_selftest.mjs`：`[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!`（EXIT=0）
  - `gateway\stage29_history_selftest.mjs`：`[stage29 selftest] 26/26 passed`（EXIT=0）；`gateway\stage35_config_selftest.mjs`：`ALL STAGE35 CONFIG SELFTESTS PASSED (9/9)`（EXIT=0）；`gateway\stage26_docx_selftest.mjs` / `gateway\stage26_tool_selftest.mjs` / `gateway\stage32_stream_selftest.mjs`：EXIT=0（`RESULT trace=true toolStart=true toolType=wps_edit_by_code toolEnd=true written=true finalize=true focus=true runEnds=3 textLen=38`）。
  - `gateway\cowork_ws_selftest.mjs`（实机网关 127.0.0.1:8788）：`RESULT traceInit=true done=true textLen=28`（EXIT=0）。
  - `scripts\stage37_install_selftest.ps1`：`ALL 3 SCENARIOS PASSED!`（EXIT=0；隔离 PATH 便携安装 / 缺 Python-Frida 降级 / 完整卸载，真实 config/Startup/WPS 未改动）。
  - `hook\verify-after-upgrade.ps1`：`SUMMARY: OK=30  RETEST=0  FAIL=0`、`VERDICT: OK`（EXIT=0）。
- **默认模式实机复验（2026-12-23 07:50–08:39 本地时间；清除 `DSH_ENT_DIAG`/`DSH_ENT_DIAG2`/`DSH_ENT_REWRITE`/`DSH_V2_CRYPTO`/`DSH_ENTITLEMENT_STUB` 后启动）**：
  1. **Excel「AI 写公式」✅**：打开 `stage47_test.xlsx` 副本（A1:A10=10..100），WPS AI → AI 写公式 → 输入「求A1到A10的和」提交 → 弹窗显示 `=SUM(A1:A10)`、公式栏 `=SUM(A1:A10)`、A1 求值 `550`；模型调用 `2026-12-22T23:55:23.739Z` `/office/v5/ai/sheetpilot/data_agent/formula_companion` `ok=true ms=7452 replyLen=219`；截图 `hook\stage48_shots\01_et_formula.png`。
  2. **Excel「AI 条件格式」⚠（模型调用 ok=true，客户端未落规则）**：选中 A1:A10 输入「大于50标红」提交，请求序列 `POST /api/v2/session/create` → `POST /privilege_auth/v2/can_use` → `POST /api/v2/chatet/data_structured` → `POST /api/v2/chat/completion` ×2；模型调用均 `ok=true`（如 `2026-12-22T23:57:30.358Z` `/api/v2/chat/completion` `ms=23748 replyLen=1110`；`2026-12-23T00:03:47.491Z` `ms=30265 replyLen=965`；`00:16:44.124Z` `ms=28912 replyLen=628`）。但 COM 读取 `FormatConditions.Count=0`、A6 填充色 `16777215`，界面无「已完成标记」提示；与 `hook\stage47_shots\02_et_conditional.png` 像素一致（stage47 该截图同样未见标红）。stage48 在 `gateway\et-bridge.mjs` 增加 `isValidCondFmtJs()`（拒绝模型偶发的 VBA/非 JS 输出并回退确定性 JS）与 `Macro();` 调用附加（`.bak-dsh48` 备份），复测客户端仍未渲染，列为未决问题（见 `hook\stage48_acceptance.md`）。
  3. **PDF「全文总结」✅**：打开本地 `pdf_test.pdf` 副本 → WPS AI → 全文总结 → 弹出「AI 全文总结」面板显示本地模型中文摘要；请求序列 `can_use` → `sessions/create` → `encryption/info` → `upload_url_batch?count=1` → `PUT /local/pdf-upload/local-pdf-1797986035847-0` → `encryption/info` → `POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`；模型调用 `2026-12-23T00:34:10.885Z` `ok=true ms=13147 replyLen=678`；截图 `hook\stage48_shots\03_pdf_summarize.png`。
  4. **PDF「划选解释」✅**：划选正文标题行 → 浮条「解释」→ 面板显示本地模型中文解释；请求序列 `POST /api/v2/privilege/auth` → `can_use` → `encryption/info` → `sessions/create` → `POST /office/v5/ai/insights/assist_reading/explain`；模型调用 `2026-12-23T00:35:48.586Z` `ok=true ms=18471 replyLen=1161`；截图 `hook\stage48_shots\04_pdf_explain.png`。
- **回退开关复验**：`hook\start-hook.bat stop` → 置 `DSH_ENT_REWRITE=0` 重启（`selfcheck` 中 `ent personalaibus rewrite (stage45)=off`）→ 点击 PDF「全文总结」恢复官方「权益提示 — 开通大会员，解锁AI功能和1T云空间…立即解锁」弹窗（`hook\stage48_shots\05_rollback_ent_off.png`）；清除变量恢复默认重启后 `status-hook.ps1` 全绿：gateway UP (pid 5704)、hook processes 1 (pid 14788)、watchdog 1 (pid 14360)、heartbeat active、attached 9 pid、`P0 hits 578 / P1 0 / P2 0 / polluted 0`、`selfcheck: 7 hook points OK, 0 not hit`、`consistency: OK`。
- **安全/脱敏审计**：`hook\wps_requests.jsonl` 688 行（392 个 Cookie 头均为 `<redacted>`，无明文 `wps_sid`/Cookie/apiKey，`BAD=0`）；`hook\gateway_model_calls.jsonl` 48 行仅含 `{at,degraded,model,ms,ok,path,replyLen}`（`BAD=0`）；README/docs 无真实 `sk-` 密钥、无 `wps_sid` 值、无 Cookie 值；真实 apiKey 仅存在于 `gateway\config.json` 与备份（均排除出快照）。
- **发布快照 `release\v1.2.0-20261222\`**：`docs\`、`gateway\`、`hook\`、`mcp\`、`scripts\`、`install.bat`、`package.json`、`README.md`、`MANIFEST.md`（共 97 个文件，其中交付文件 96 个 + MANIFEST）；严格排除 `gateway\config.json`、`*.bak*`、`*.log`、`*.jsonl`、`.cache`、`__pycache__`、`hook\selfcheck.json`、`hook\hook.pid`、`hook\hook_watchdog.heartbeat`、截图目录、release 目录自身；快照内 `node --check` 35 文件 0 失败，`stage42` 5/5、`stage43` 7/7、`stage46_logging` 4/4、`stage46_pdf_local` 2/2、`stage47_v2_crypto` 4/4、`stage38` 7/7、`stage39` 8/8、`stage40` 8/8 全部 PASS，禁止文件 0（清单与 SHA256 见快照 `MANIFEST.md`）。
- **开关总表**：

| 开关 | 默认 | 作用 | 关闭/回退 |
|---|---|---|---|
| `DSH_V2_CRYPTO` | 开 | `/api/v2/*` AES-256-CBC 透明加解密（`gateway\v2-crypto.mjs`） | `0` 退回明文直通 |
| `DSH_ENT_REWRITE` | 开 | P0 仅对 `kcopilotentrylite.dll` 改写 `personalaibus` → 本地网关 | `0` / `--no-ent-rewrite` 恢复官方权益弹窗 |
| `DSH_ENTITLEMENT_STUB` | 开 | 网关权益桩放行 `/privilege_auth/v2/can_use` 等 | `0` 关闭权益桩（404 走官方） |
| `DSH_ENT_DIAG` / `DSH_ENT_DIAG2` | 关 | 只读权益 / 加密 / 请求探针（常态不设置） | 仅诊断用；`selfcheck` 记 `diag` |
| `DSH_COWORK_WRITE_TOOL` | `native` | Word 写入方式（`native` / `native-stream`） | 实验模式 `native-stream` |
| `DSH_MODEL_CALL_LOG` | `hook\gateway_model_calls.jsonl` | 模型调用脱敏证据日志路径 | 可指向临时文件隔离 |

- **已知限制**：① 扫描版纯图片 PDF（无嵌入文字流）暂不支持 OCR（stage50 §7.11 已支持扫描件 OCR：`gateway\extract-winocr.ps1` 本地离线识别，历史表述按 stage48 当时状态保留）；② WPS 升级若变更 `/api/v2/*` 固定 Key/IV，用 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 重跑 `KAesEncrypt` 只读探针复核并更新 `gateway\v2-crypto.mjs`；③ Excel「AI 条件格式」客户端渲染未闭环（模型调用 ok=true，但 `FormatConditions.Count=0`、无「已完成标记」），待后续定位 `ketaiconditionalformat.dll` 的响应消费路径；其余已知限制同 §5.3 与 README。

### 7.10 Stage 49（42-G，2026-12-23，v1.2.1）— Excel「AI 条件格式」客户端渲染闭环

- **根因定位（`hook\stage49_diag_report.md`）**：`ketaiconditionalformat.dll` 的 `qingqiu_codex` 响应路径为 `resp_handler(0x84290)` → `parse_qingqiu_codex(0x84c60)`（取 `biz_info.data.excel_js_res.output` 写回 `biz_info`）→ 分发回调注册 `handle_qingqiu_result(0x2da00)` → `exec_pending_scripts(0x2e530)`（待执行队列 `self+0x100..0x108`，`str_append(0x2b970)` 拼接 `Macro();`）→ 虚执行器 `vt+0x28 = ketaiconditionalformat+0x2d190`。**执行器仅检查脚本含 `FormatConditions.Add` 后整体 eval，不去围栏、不去尾部 `Macro();`**（围栏正则只存在于 handler-JS 路径 0x3ba10/0x3c0f0，本路径不走）。stage48 版网关返回「```javascript 围栏 + function Macro + 尾部 Macro();」→ 客户端拼成 `围栏+函数+第二个Macro();` 非法 JS，`vcall ret=0`，规则不落表。全部 RVA 由 `hook\stage49_dis.py`（只读 pefile/capstone）定位并经 `DSH_ENT_DIAG2=1` 运行时虚表解析（`fn=base+0x2d190`）证实。
- **修复（`gateway\et-bridge.mjs`，`.bak-dsh49` 备份）**：`condFmtMacroOutput` 改为输出**纯 JS**（`function Macro(){...}`，剥除模型输出中的 ``` 围栏与尾部 `Macro();`，不再自行包裹/附加）；确定性回退脚本与提示词颜色改为 BGR 语义（红底 `Interior.Color=255`、白字 `Font.Color=16777215`；实测证明 13551615 是浅粉 (255,199,206)、Font=255 是红字不可见）。
- **诊断基础设施（`hook\stage24_rewrite.js`，`.bak-dsh49` 备份）**：ENT_DIAG2 新增 `KxLoggerLite::writeInfo/writeError/writeWarning`、`kshell!KxLogger::writeInfo/writeError` 只读探针（过滤放宽至 `kxetaicf/formatcondition/Macro/script/execute` 等）与 `ketaiconditionalformat.dll` 管线 17 点只读探针（含运行时 `vcall_execjs` 子挂钩）；全部 try/catch 只读、上限 220 条、默认模式零行为差异；新增 `hook\stage49_dis.py` 静态分析工具与 `hook\stage49_ui.py` 实机验收驱动。
- **实机闭环证据（`hook\stage49_shots\01_et_conditional.png`、`01b_et_conditional_done.png`）**：修复后 `parse_qingqiu_codex leave out="function Macro() {...}"`（无围栏）→ `vcall_execjs leave ret=1` → `finalize_state leave ret=0` → COM `FormatConditions.Count=1`、`Type=1`、`Operator=5`、`Formula1==50`、`Interior.Color=255`、`Font.Color=16777215`、`AppliesTo=$A$1:$A$10`；A6:A10 渲染红 (230,1,1)、A1:A5 不变；模型调用 `01:18:48.683Z /api/v2/chat/completion ms=35250 ok=true replyLen=1533`；新建空白簿默认模式二次复验同样闭环（规则 1s 内落表）。「已完成标记」提示条在 0.15–1.3s 连拍中未捕获，验收以 COM 为准。
- **回归与发布**：新增 `gateway\stage49_condfmt_selftest.mjs`（5/5：字段位置 `biz_info.qingqiu_codex.data.excel_js_res.output`、纯 JS 无围栏无尾部调用、可编译、VBA 回退、模型日志脱敏）；`package.json` v1.2.1（check 34 步）；全量自测 15/15 EXIT=0；`verify-after-upgrade` `OK=30 RETEST=0 FAIL=0 VERDICT=OK`；`DSH_ENT_REWRITE=0` 官方权益弹窗复现（`hook\stage49_shots\05_rollback_ent_off.png`）、`DSH_V2_CRYPTO=0` 网关冒烟 200；快照 `release\v1.2.1-20261223\`（99 文件）冻结，v1.2.0 快照保留。详见 `hook\stage49_acceptance.md`。

- 后续（遗留待办）：真流式默认化（待停止语义或宿主行为变化）；透传补 `wps_sid` 采官方 WS 帧对齐字段（低优先）。

### 7.11 Stage 50（42-H1/H2，2026-12-23，v1.2.2）— 扫描件本地 OCR、日志落盘与发布快照修正

- **范围与定位**：v1.2.2 = 「发布快照 v1.2.2 修正 + 缺失证据补齐 + 文档对齐」；核心行为不变的唯一能力补充是扫描件 OCR（42-H1）：`gateway\extract-winocr.ps1` 独立脚本（Windows.Media.Ocr 本地离线识别 + **2× 预放大**，3200 长边钳制）+ `gateway\pdf-bridge.mjs` local-upload 分支接入（扫描 PDF 先便携 `runtime\static-python` PyMuPDF 1.5× 逐页栅格化再逐页 OCR；总预算 **20s** `DSH_PDF_OCR_TIMEOUT_MS`、默认前 **6** 页 `DSH_PDF_OCR_MAX_PAGES`、12000 字符封顶、`DSH_PDF_LOCAL_OCR=0` 一键回退 v1.2.1 行为）；OCR 正文进入 `getLatestUploadedPdfText()` 驱动 `kdocs_pdf_docsummerize`「全文总结」。真机修正：PS 5.1 投影 `OcrEngine.RecognitionLanguage` 为 null → 改用 `AvailableRecognizerLanguages`（本机 `en-US,zh-Hans-CN`）+ 显式探针按 tag 去重，逐引擎取最长文本；`GetSoftwareBitmapAsync` 用 5 参重载（`ExifOrientationMode`/`ColorManagementMode`）。
- **日志落盘（42-H2 A/B，均已完成）**：A) `gateway\server.mjs` 支持 `DSH_GATEWAY_LOG`（默认 `hook\gateway.log`）：`console.log/error` 镜像为 `[ISO时间]` 前缀文本行（轻量脱敏 `api_key|token|cookie|authorization|wps_sid=***`），stdout 行为不变；B) OCR 审计日志 `hook\pdf_ocr.log`（`DSH_PDF_OCR_LOG` 可覆盖）：每次本地上传追加 `{at,key,bytes,contentType,kind,textLen,byOcr,langUsed,elapsedMs,pages[],truncated}`，**绝不落 OCR 全文/密钥/Cookie**。两者均不破坏既有 stdout/自测隔离（`DSH_GATEWAY_LOG`/`DSH_PDF_OCR_LOG` 指向临时文件）。
- **证据（`gateway\stage50_ocr_selftest.mjs` 5/5 + `gateway\stage50_gatewaylog_selftest.mjs` PASS）**：直跑 `extract-winocr.ps1`（ok/langUsed/chars 契约）→ 图片上传 OCR（textLen=146，2.4s）→ 扫描 PDF 逐页 OCR（textLen=147，pages=[{page:1,chars:147}]，3.6s，PyMuPDF 无文字层夹具）→ OCR 正文进入本地模型 prompt（断言夹具标记词命中）→ `pdf_ocr.log` 字段齐全且无 OCR 全文/`sk-`/Cookie；网关日志镜像断言「有 listening 行 + ISO 前缀 + 无 apiKey + stdout 不变」。06_whatsnew 弹窗实测：冷启动/主页不自动弹出，入口在主页右上 ⚙ 菜单「**新功能介绍**」，Win32 驱动打开「WPS Office 新变化」版本更新日志页留档 `hook\stage50_shots\06_whatsnew.png`（全屏 146597 字节）。
- **发布**：`package.json` 1.2.2（check **36 步**，新增两个 stage50 自测）；`hook\verify-after-upgrade.ps1` 新增 `ep.upload_url_batch` 与 `gw.ocr-script` 两项（30 → **32**）；全量自测 15/15 EXIT=0；`verify-after-upgrade` `OK=32 RETEST=0 FAIL=0 VERDICT=OK`；`scripts\stage37_install_selftest.ps1` 3/3（WPS 进程集合稳定后复跑 PASS）；快照 `release\v1.2.2-20261223\` 冻结（含 MANIFEST 逐文件 SHA256 与禁止文件计数=0）；v1.2.1 及更早快照原样保留。详见 `hook\stage50_acceptance.md`、`hook\stage50_diag_report.md`。

### 7.12 Stage 52（42-J，2026-12-24，v1.2.3）— kpdfaisearch can_use 定论、扫描件原生 UI 实机复测与新卡点定位

- **范围与定位**：v1.2.3 = 「扫描件原生 WPS 实机闭环复测 + kpdfaisearch can_use 只读定论 + `kdocs_pdf_docsummerize` 真实路径脚本级断言」；无行为变更（stage45 SCOPED_REWRITE 白名单未扩），唯一代码增量为 `hook\stage24_rewrite.js` ENT DIAG2 的 **QtCanUse 只读 body 字段探针**（仅 `DSH_ENT_DIAG2=1` 生效：`/privilege_auth/v2/can_use` 的 QtPost body 按 JSON 白名单字段 `intention_code/csource/ai_theme/ai_type/comp/entryId/position/product_name/privilegeId/mode/is_post_auth_client` 解析（含 600 字节截断括号修复），敏感字段（cookie/token/device_id/hdid/request-id 等）一律脱敏；并入既有 `ent-diag2 probes` selfcheck 条目）。
- **任务 A 定论（kpdfaisearch）**：打开 PDF 窗口即触发的 `[P0 ent-passthru] personalaibus caller=kpdfaisearch.dll+0x5bf3` 对应 QtPost `https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use` **bodyLen=600**，QtCanUse 探针实测字段为 `intention_code=wps_pdf_smartsearch / csource=pc_pdf_aipublic / ai_theme=task_pane / ai_type=pdf_smartsearch / comp=pdf / product_name=wps-pdf-pc / open_position=taskpane` —— **它是 PDF 智能搜索任务窗格的背景权益调用，不是 `wps_pdf_docsummerize`**；按任务书决策树不改写白名单（B4 不适用）。点击「全文总结」的真实 can_use 由 `kcopilotentrylite.dll` 发起（QtPost `http://127.0.0.1:8788/privilege_auth/v2/can_use` **bodyLen=737**，`[P0 ENT REWRITE] caller=kcopilotentrylite.dll+0x1346d`），body 字段 `intention_code=wps_pdf_docsummerize / csource=pc_pdf_ai_docsummerize / ai_type=AI_dialog / comp=pdf / position=wps_pdf_docsummerize_toolbar / privilegeId=aigc_pdf / product_name=wps-pdf-pc / is_post_auth_client=false / payconfig=pc_ai_base`，权益桩放行——**未发生官方拒绝**。
- **任务 B 实机（新窗口 webview 存活，与 stage51 僵死态不同）**：新开夹具窗口 AI 侧栏/面板请求经 shim 正常进网关；「全文总结」面板正常打开。1p/2p 扫描夹具实机序列（wps_requests.jsonl 原文统计）：`can_use×1（wps_pdf_docsummerize）→ /office/v5/ai/ext/file/uploads×1 → ext/file/uploads/parts×2528（1p）/×1378（2p）+ encryption/info×2529/×1379 → Esc 后 uploads/cancel×1`；**无 sessions/create、无 upload_url_batch、无本地 PUT /local/pdf-upload、无 kdocs_pdf_docsummerize**；`pdf_ocr.log` 零新增、`gateway_model_calls.jsonl` 零新增，面板停留「正在解析文章...」直至 Esc（截图 `01_scan_1p_summary.png` / `02_scan_2p_summary.png`）。**新卡点定位（非 stage51 三分类 a/b/c 任何一项）**：扫描件（无文字层 PDF）的「全文总结」前置走 `kaichatclient.DLL` 经 QtPost 的 `/office/v5/ai/ext/file/*` 云端解析上传协议，网关现行降级响应（pdf-bridge §4 兼容降级）不被客户端接受 → 分片循环、无 `uploads/complete`，流程永远到不了 stage48 文本 PDF 的 `sessions/create → upload_url_batch → PUT → docsummerize` 本地路径。`DSH_PDF_LOCAL_OCR=0` 回退对照（03_scan_ocr_off.png）UI 表现与默认完全一致（OCR 阶段未到达）。修复该卡点需实现 `ext/file/uploads` 分片/完成协议模拟并在解析请求处接入本地 OCR 正文，属行为变更，留待操作者决策（本阶段未改）。
- **任务 C（脚本级断言）**：新增 `gateway\stage52_docsummerize_ocr_selftest.mjs`（npm check **37 步**）：隔离网关上传自建无文字层扫描 PDF → `byOcr:true`；`POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize`（无 inlineText，stream:false）→ 响应含本地模型摘要且 OCR 正文经 `getLatestUploadedPdfText()` 进入 prompt；`gateway_model_calls.jsonl` 出现 `kdocs_pdf_docsummerize` 行（ok=true/degraded=false）；`DSH_PDF_LOCAL_OCR=0` 对照 `byOcr:false/textLen:0` 且 prompt 无 OCR 正文。**4/4 PASSED**。
- **发布**：`package.json` 1.2.3；快照 `release\v1.2.3-20261224\` 冻结；全量回归 EXIT=0（stage50_ocr 5/5、stage50_gatewaylog、stage52 4/4、stage42 5/5、stage43 7/7、stage46_logging 4/4、stage46_pdf_local 2/2、stage47 4/4、stage49 5/5、stage38 7/7、stage39 8/8、stage40 8/8、stage36_mcp 6/6）；`verify-after-upgrade` `OK=32 RETEST=0 FAIL=0 VERDICT=OK`；status-hook 全绿（7 hook points OK、consistency OK、polluted=0）。详见 `hook\stage50_acceptance.md` §十。

### 7.13 Stage 53（42-K，2026-12-24，v1.2.4）— ext/file 本地上传协议、扫描件原生 UI 实机闭环与日志降噪

- **范围与定位**：v1.2.4 解决 stage52 定位的扫描件「全文总结」卡点——`kaichatclient.DLL` 经 QtPost 走 `/office/v5/ai/ext/file/*` 云端解析上传协议，旧网关 degraded 兜底不被接受 → 分片循环（1p 2528 片/2p 1378 片、无 complete、面板停留「正在解析文章...」）。本阶段把 `gateway\pdf-bridge.mjs` 的 `/office/v5/ai/ext/file/{uploads, uploads/parts, uploads/complete, info, uploads/cancel}` 实现为真实本地协议（登记 `upload_id`/`chunk_size=4194304`、base64 分片落盘 `.cache\pdf-uploads\ext-<id>\`、complete 按序拼接 → 有文字流走 JS 提取/无文字流走 `extractTextByPageWinOcr` → `recordPdfUpload` + `pdf_ocr.log`（`kind:"ext-upload"`）→ 返回 `upload_file_id/file_id`），并让 summarize/docsummerize 分支按 `upload_file_id/file_id` 从本地索引取 OCR 正文（`findPdfTextById`，30min TTL，`getLatestUploadedPdfText` 兜底）。`DSH_PDF_EXT_UPLOAD=0` 一键回退旧 degraded 兜底。
- **协议实测关键结论（原文见 `hook\stage53_diag_report.md` §二）**：请求 shape 为解密后直出 JSON（`{business_info, ext, file_name, file_scene, md5, session_info, size}`；parts/complete 另带 `chunk_number/data/upload_id`），未出现 event_data 包裹（解析层兼容两种）；**kaichatclient 认 chunk_size**——响应 `chunk_size=4MB` 后 1p 只发 2 片（data base64 长度 5,592,408/1,745,956）、2p 3 片，A4 兜底未触发；complete 后客户端按文本 PDF 同款既有路径 `sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize` 出摘要，**无新端点出现**。
- **实机闭环（本人 Win32 驱动，未让操作者点选）**：1p（`scan_zh_en_1p.pdf`）序列 `can_use → ext/file/uploads → parts×2(聚合 1 条摘要) → complete → sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize ms=11433 ok=true replyLen=654`，面板摘要命中「深水科技公司 2026 年度本地 AI 测试报告 / local-first AI gateway / 隐私保护」（`hook\stage53_shots\01_scan_1p_summary.png`；ext-upload 行 `textLen=248 byOcr=true elapsedMs=2054 chunks=2`）；2p（`scan_zh_en_2p.pdf`）逐页摘要命中「隐私保护与离线部署策略 / 127.0.0.1 本地网关」（`02_scan_2p_summary.png`；`textLen=489 pages=[248,239] chunks=3`、docsummerize `ms=17501 replyLen=1297`）。回退对照：`DSH_PDF_EXT_UPLOAD=0` + hook 挂接下点击 → `can_use×1 → uploads×1(degraded) → 无后续`，面板「服务器异常」（`03_rollback_upload_off.png`；watchdog 抢重启轮次现象已在 diag_report §五如实作废）；文本 PDF 冒烟 `hook\stage47_test.pdf` 正常（`04_text_pdf_regression.png`）。
- **日志降噪（server.mjs）**：`/office/v5/ai/ext/file/uploads/parts` 按 upload_id + 60s 窗口聚合为 1 条摘要（`aggregated:true, parts_count, bytes_total, first_at/last_at`；`DSH_PARTS_AGG_WINDOW_MS` 可调；SIGINT/SIGTERM 冲刷）；一轮实机 jsonl 从 stage52 的 ~5057 行降至 **14 行**；stage52 遗留 56.36MB/45,634 行（parts 22,410）归档 `hook\archive\wps_requests.oversize-20261224.log`（证据未删）。
- **回归与发布**：新增 `gateway\stage53_extfile_upload_selftest.mjs` 6/6（uploads 契约/parts+complete+OCR 日志/file_id 进 prompt/100 次 parts→≤2 条日志/`DSH_PDF_LOCAL_OCR=0` 对照/`DSH_PDF_EXT_UPLOAD=0` 对照）；`package.json` 1.2.4（check **38 步**）；全量回归 EXIT=0（stage50_ocr 5/5、stage50_gatewaylog、stage52 4/4、stage53 6/6、stage42 5/5、stage43 7/7、stage46_logging 4/4、stage46_pdf_local 2/2、stage47 4/4、stage49 5/5、stage38 7/7、stage39 8/8、stage40 8/8、stage36_mcp 6/6；stage40 [5/8] 断言随行为变更同步）；`verify-after-upgrade` `OK=32 RETEST=0 FAIL=0 VERDICT=OK`；status-hook 全绿。快照 `release\v1.2.4-20261224\` 冻结（MANIFEST 单反斜杠路径，禁止文件 0，快照内 node --check 0 失败）。详见 `hook\stage53_acceptance.md`、`hook\stage53_diag_report.md`。

---

## 8. 运维与排障

### 8.1 日常

```bat
hook\start-hook.bat status              :: 一眼看全：网关/进程/计数/告警
hook\start-hook.bat start / stop        :: 启停 hook（WPS 不关）
powershell -File hook\status-hook.ps1   :: status 的实现
```

### 8.2 故障速查

| 现象 | 排查 |
|---|---|
| 面板无回复/回官方 | `status` 看 runnerAlive/attachedWps/selfcheck；看 `hook\stage24_rewrite_*.log` 有无 P0 REWRITE/P0 POLLUTION |
| 历史侧栏「网络异常」 | `--no-shim` 误启？`hook_runner.out.log` 有无 `main-world DOM script eval ok=1` / `mainMarker.replaced182:true`；`wps_requests.jsonl` 有无 xcc=wps 的 sessions/list |
| 网关起不来 | `EADDRINUSE` 会自探测复用 exit(0)；看 `gateway.out.log`/`gateway\config.json` |
| 生成写入失败 | `tool-result` 行 `ok=false`；检查 `WpsExtension.WpsBlankDraft` 是否存在、是否被保护（ProtectionType） |
| 反复崩溃 | 是否并行 unload 了多个 Frida session；是否用 taskkill 停过 runner；看 `hook_runner.exit.log` |
| hook 点失效（升级后） | 跑 `verify-after-upgrade.ps1` 看 RETEST/FAIL；重算 RVA 用 `stage23_foff2rva.py`、mangled 名用 `hook\stage23_util_handler_map.json` |

### 8.3 升级检查清单（WPS 升版本后）

1. `hook\verify-after-upgrade.ps1` → 三态报告；
2. `stage16_grep_endpoints.py` 重新扫 96 条端点是否变化；
3. `stage31_cef_static.py` 复核 libcef 槽位；`stage23_foff2rva.py` 重算 RVA；
4. 冷启动 WPS →「帮我写」→ 看 P0 命中、网关 WS、`tool-result ok=true`、`protFinal=-1`；
5. 历史侧栏重测；6. 回退验证（卸 hook→官方可用）；7. 更新本表与 `release\` MANIFEST。

---

## 9. 资产索引（全部在项目目录）

```
dsh-wps-local-ai\
├─ README.md                    一页说明（能力/启停/排查/限制）
├─ install.bat                  便携一键安装/卸载入口（严格 ASCII-only，转发至 scripts\setup-portable.ps1）
├─ scripts\                     setup-portable.ps1（安装/降级/卸载核心）  autostart-launcher.ps1（用户级 Startup 静默启动器）  stage37_install_selftest.ps1（PATH 隔离 3 场景验收）  install/uninstall-wps-addins.ps1
├─ gateway\                     本地网关（server.mjs 主入口，DSH_GATEWAY_LOG 日志镜像；et-bridge.mjs 表格 AI 路由；wpp-bridge.mjs 演示 AI 路由；pdf-bridge.mjs PDF AI 路由 + 扫描件 OCR 接入；extract-winocr.ps1 本地 OCR；v2-crypto.mjs /api/v2/* AES-256-CBC 加解密；settings-overlay.js；cowork-bridge.mjs；history-store.mjs；ai-encryption.mjs；model-client.mjs；docx-writer.mjs；cowork-passthrough.mjs；helper-client.mjs；config.json）
├─ mcp\                         wps-ai-mcp.mjs（v0.2.0，15 工具）+ stage36_mcp_selftest.mjs + README.md
├─ addins\wps|et|wpp|shared\    加载项（旧 DSH AI 侧边栏方案；默认不注册，仅 --with-addins 启用）
├─ hook\                        全部 hook/探针/自动化脚本 + stage24..40 验收 + selfcheck/watchdog 文件
├─ release\v1.2.5-20261224\     v1.2.5 冻结快照（docs/gateway/hook/mcp/scripts + MANIFEST.md，当前发布）
├─ release\v1.2.4-20261224\     v1.2.4 冻结快照（历史保留）
├─ release\v1.2.2-20261223\     v1.2.2 历史快照 + MANIFEST.md
├─ release\v1.2.1-20261223\     v1.2.1 历史快照 + MANIFEST.md
├─ release\v1.2.0-20261222\     v1.2.0 历史快照 + MANIFEST.md
├─ release\v1.1.0-20261221\     v1.1.0 历史快照 + MANIFEST.md
├─ release\v1.0.0-20261220\     v1.0.0 历史快照（35 文件 + MANIFEST.md）
└─ .cache\                      历史会话库 / RSA 密钥 / 会话缓存
docs\WPS_AI模型接管_方案A_完整文档.md          本文件（优化版）
docs\archive\WPS_AI模型接管_方案A_完整文档_编年版_20261220.md  编年原文（26 章，不删除）
```
