# WPS AI 模型接管（方案 A）— 完整项目文档（优化版）

> 版本：v2.1（2026-12-21 v1.1.0 收官同步；编年原文见 `docs\archive\WPS_AI模型接管_方案A_完整文档_编年版_20261220.md`）
> 目标宿主：WPS Office 12.1.0.30323 个人版 x64（安装目录 `D:\Users\WPS Office\12.1.0.30323`）
> 项目目录：`D:\AI agent\WPS AI\dsh-wps-local-ai`
> 冻结版本：`release\v1.1.0-20261221`（MANIFEST 见目录内；前序快照 `release\v1.0.0-20261220`）

---

## 0. 一页速览（先读这里）

### 0.1 项目是什么

**换脑不换脸**：保留 WPS 原生 AI 界面（右侧 WPS AI 面板、菜单栏 AI 工具条、历史会话侧栏），
把背后的模型调用替换为本地 OpenAI 兼容网关（`http://127.0.0.1:8788`，模型 `api`），
回复按 WPS 期望的流式格式注回；同时通过 **MCP**（`mcp\wps-ai-mcp.mjs`）让外部 Agent（DSH / WorkBuddy / ZCode 等）
使用同一能力读写 WPS 文档。

### 0.2 当前状态（2026-12-21 v1.1.0 冻结）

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
| 稳定性与已知限制 | ✅ 全程 `0xc0000409` 0 次；已知限制：① #8 复制（cowork 宿主限制，v1.1.1 已通过右上角设置浮层「复制本次结果」按钮缓解）；② 停止生成时宿主丢弃未完成草稿（DIAG13） |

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
| 行为 | 精确白名单 `aiapichatserverv5` / `aiapichatserver`（拼串后）→ onLeave 把 sret 替换为 **ref=-1 静态 QArrayData** 指向 `http://127.0.0.1:8788`；其余 service 原样透传 |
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
- **WPS PDF AI（`kwebaipdfinsight` / `kpdfaigcbox`）主世界 shim（stage40 / Step 5C）**：PDF 伴读与悬浮框面板在 `getDomainUrl("aiapichatserverv5")` 之外同时存在 `api.wps.cn` / `copilot-api.wps.cn` / `personal-ai-bus.{wps,kdocs}.cn` 兜底及 `CopilotIpcClient` 原生 IPC 分支；`stage31_network.js` 的 `pdfMainShim` 在 `kwebaipdfinsight/{entry,index}.html` 与 `kpdfaigcbox/res/dist/{entry,index}.html`（含热更新池 `pool/*/kpdfaigcbox_*/res/dist/{entry,index}.html`）主世界中主动替换 `webpackChunkindex` 的 `WpsRequestImpl`（`8510`）、`WpsEncryptRequestImpl`（`6574`，含 `requestCancelable` 并为 SSE 返回 `{reader, getStream}`）与 `LoadRequest`（`3740`），并包装 `fetch`/`XHR`，仅对 PDF AI 白名单路径转发至 `http://127.0.0.1:8788`（补齐 `x-client-component: pdf`），非白名单原样回退，`--no-shim` 不注入。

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
| `wps_ai_hook.py` | 常驻 attach（1s 轮询）；只 attach 加载 kbasewebapi 的稳态进程 + 临时生成 webview；stop 文件协议 → 按 pid 串行 `script.unload()` → `session.detach()`；**无 WPS 宽限退出**（`--idle-exit-seconds`，默认 `60`，`0` 禁用）：连续无存活 `wps.exe` 达宽限后优雅退出（写 `exit reason=idle-no-wps`、清 `hook.pid`、刷 `selfcheck.json`，不写 `hook.stop` 不杀 watchdog）；selfcheck 按存活进程收敛（5s 节拍 + `stalePids` FIFO 上限 50）；写 `hook.pid`；`--no-shim` / `--p2-selftest` |
| `hook_watchdog.ps1` | 15s 轮询，**WPS 门控**：无存活 `wps.exe` 时进入 `mode="idle-no-wps"` 待机（不拉起 runner，仅状态切换写日志）；**网关保活不受门控影响**（MCP 随时可用）；检测到 `wps.exe` 时切回 `mode="active"` 自动拉起 runner；每 ~5s 写心跳 `{pid,tsUtc,runnerPid,wpsRunning,mode,interval}`（`runnerPid` 准确回填存活 PID，无则 `0`）；`$node` 改为相对路径 `Join-Path $root 'runtime\node.exe'`；单实例看心跳 pid；STOP 文件响应不复活 |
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
hook\wps_requests.jsonl            网关全量 HTTP 请求（脱敏）        → WPS 源过滤 x-client-component
hook\cowork_ws.jsonl               WS 双向帧（真实流量）
hook\stage32_stream_ws.jsonl       真流式回归证据（隔离）
hook\stage33_diag13.jsonl          停止草稿 DIAG13 证据
hook\stage24_rewrite_*.log         P0/P1/P2 命中/污染/自检
hook\selfcheck.json                最新自检（按存活 pid）
hook\hook_watchdog.heartbeat       看门狗心跳 {pid,tsUtc,runnerPid,interval}
hook\hook_runner.out/err/exit.log  runner 日志与退出原因
hook\stage24..33_acceptance.md     每阶段验收记录
hook\verify-after-upgrade.ps1      升级后三态验证
release\v1.0.0-20261220\           冻结包 + MANIFEST.md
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
- 真流式默认化（待停止语义或宿主行为变化）；
- 透传补 `wps_sid` 采官方 WS 帧对齐字段（低优先）。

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
├─ gateway\                     本地网关（server.mjs 主入口；et-bridge.mjs 表格 AI 路由；wpp-bridge.mjs 演示 AI 路由；pdf-bridge.mjs PDF AI 路由；settings-overlay.js；cowork-bridge.mjs；history-store.mjs；ai-encryption.mjs；model-client.mjs；docx-writer.mjs；cowork-passthrough.mjs；helper-client.mjs；config.json）
├─ mcp\                         wps-ai-mcp.mjs（v0.2.0，15 工具）+ stage36_mcp_selftest.mjs + README.md
├─ addins\wps|et|wpp|shared\    加载项（旧 DSH AI 侧边栏方案；默认不注册，仅 --with-addins 启用）
├─ hook\                        全部 hook/探针/自动化脚本 + stage24..40 验收 + selfcheck/watchdog 文件
├─ release\v1.0.0-20261220\     冻结包（35 文件 + MANIFEST.md）
└─ .cache\                      历史会话库 / RSA 密钥 / 会话缓存
docs\WPS_AI模型接管_方案A_完整文档.md          本文件（优化版）
docs\archive\WPS_AI模型接管_方案A_完整文档_编年版_20261220.md  编年原文（26 章，不删除）
```
