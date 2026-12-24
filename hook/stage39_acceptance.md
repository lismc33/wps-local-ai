# Stage 39 验收记录 — Step 5B：多组件接管（PPT 演示 AI）

- 日期：2026-12-21
- 目标：先只读探测 WPS 12.1.0.30323 演示（WPP / PPT）AI 真实前端资源、DLL、服务名与协议结构，再以最小增量实现 Hook/浮层适配与 `gateway\wpp-bridge.mjs` 模块化接管，并完成全隔离自测。

---

## 一、静态探测结论（只读扫描，零改动 WPS 安装目录）

1. **定位到的演示 AI 插件与前端页面**（`D:\Users\WPS Office\12.1.0.30323\office6\addons\`）：
   - `kwppcopilot\`：`index.html`、`generateppt\entry\index.html`、`generateppt\entry\popup.html`、`generateppt\entry\vendors.173781d0.js`、`generateppt\entry\common\{mainEntry, outline, OutlineChat, single, generateNote, check, chunk-0f2d89a8, text2img}.*.chunk.js`、`kwppcopilot.dll`
   - `kwebwppaioutline\`：`index.html`、`entry\index.html`、`entry\index.js`、`entry\vendors.js`
   - `kwppaiquoteppt\`：`entry\index.html`、`entry\popup.html`、`entry\index.js`、`entry\vendors.js`、`kwppaiquoteppt.dll`
   - `kaiwpp\`：`kaiwpp.dll`、`res\fulltextbeautify\index.html`、`res\newslide\index.html`、`res\smartdiagram\index.html`、`res\wpp-text-to-card\index.html`
   - `kwppcopilotentry\`：`kwppcopilotentry.dll`
2. **`getDomainUrl` 服务名**：
   - `kwppcopilot\generateppt\entry\vendors.173781d0.js`（@1989274 / @2086874）与 `kwppaiquoteppt\entry\vendors.js`（@122112）均按版本查询 `aiapichatserverv5`（V5）或 `aiapichatserver`（V3）——**已被 `hook\stage24_rewrite.js` 的 P0 精确白名单覆盖，无需修改 P0 白名单，污染计数恒为 0**。
   - 其它扫描到的服务名（`docerapiwps` 模板商城、`tiance` 埋点）属于非 AI 域，严格不加入白名单。
3. **实测确认的核心端点、加密头与前端解析字段**：
   - **V5 透明加解密**：`kwppcopilot` / `kwppaiquoteppt` / `kaiwpp` 均包含 `WpsEncryptRequestImpl` / `x-encryption-algorithm`，`wpp-bridge.mjs` 与 `apiWpsCompose` 均透明复用 `gateway\ai-encryption.mjs` 的 `decryptRequest` / `encryptResponse`。
   - `POST /office/v5/ai/generator/slides/outline/contents`（`mainEntry` @870151，SSE）：`isFinish` 判 `e.data.stream_status === "finish"`（`u.J$.Finish = "finish"`），读取 `code === 0 && data.message_data.content.full`、`data.session_data.session_id`、`data.message_data.id`。
   - `POST /office/v5/ai/generator/slides/outline/lingxi/generate`（`outline` @110226 / @111441，SSE）：按 `e.event` 分发（`I.Nf` 枚举：`ppt_outline_start` / `ppt_outline_processing` / `ppt_outline_end` / `ppt_chapter_*` / `finish` / `error`），`onGetL1L2Otl` 调用 `X(e.data.delta, e.data.index)` 解析 Markdown 标题层级。
   - `POST /office/v5/ai/generator/slides/outline/async_tasks/{create, {id}/query, {id}/cancel}`（`vendors` @2208752、`outline` @86872）：`I.e1` 枚举（`Enqueued=1, Running=2, Succeeded=3, Failed=4, Stopped=5, Streaming=8`），`getOulinesFromList` 逐项读取 `data.outline_data.outline_list[]` 中的 `{ position, content, outline_type }` 与 `topic`。
   - `POST /office/v5/ai/generator/slides/agent/style/generate`（`outline` @22739，SSE）：`onMessage` 判 `0 === e.code && e.data` 即 resolve。
   - `POST /office/v5/ai/generator/slides/gen_html`（`chunk-0f2d89a8` @44010，SSE）：`isFinish` 判 `e.action === "finish"`（事件序列 `gen_html_start` → `gen_html_processing` → `gen_html_end` → `finish`）。
   - `POST /office/v5/ai/aigc/completions/compose`（`mainEntry` @867624，用于 PPT 对话/演讲备注/润色，SSE/JSON）：`isFinish` 判 `"done" === e.data.stream_status`，读取 `data.message_data.content.full`、`data.session_data.session_id`、`data.message_data.id`。
   - `POST /office/v5/ai/slides/text/proof` & `/office/v5/ai/slides/font_color_recommand`（`mainEntry` @964471 / @965473，JSON + V5 加密）：返回 `{ code: 0, data: ... }`。
   - `POST /office/v5/ai/slides/content/{analysis, search, aisearch, recall}`（`kwppaiquoteppt\entry\index.js` @102274~112207）：`analysis` 走本地模型意图分析；`search`/`aisearch`/`recall` 为云文档素材检索，返回空列表兼容降级。
   - `POST /office/v5/ai/generator/slides/{gen_slide, gen_tpl_from_ppt}`、`POST /office/v5/ai/slides/theme_tpl/list`、`GET /office/v5/ai/slides/{theme_tpl/config, layout/options}`：强依赖官方云端模板库/PPTX 渲染引擎，返回 `code: 0` 兼容降级结构与中文提示，绝不崩溃或白屏。

---

## 二、改动与新增文件清单

| 文件 | 变更类型 | 核心内容 |
|---|---|---|
| `gateway\wpp-bridge.mjs` | 新增 | 独立演示 AI 路由处理模块：`isWppAiPath`、`handleWppAi`、异步大纲任务缓存、Markdown→`outline_list` 转换、`ai-encryption.mjs` 透明加解密、同源 `getModel()`+`callModel()`、云端模板/渲染降级与上游异常优雅降级 |
| `gateway\server.mjs` | 修改 | 引入并注册 `isWppAiPath`/`handleWppAi`（支持 `COWORK_PASSTHROUGH=1` 透传开关）；升级 `apiWpsCompose` 支持 `selectedModel()` 同源热重载、V5 透明加解密、SSE 流式与 `stream_status: "done"` / `session_data` / `message_data.id` |
| `hook\stage31_network.js` | 修改 | 双层设置浮层白名单（`isSettingsWhitelistHref` + `settingsLoader`）增量加入 `kwppcopilot`、`kwebwppaioutline`、`kwppaiquoteppt`、`kaiwpp` 面板页面 |
| `gateway\stage39_ppt_selftest.mjs` | 新增 | 全隔离演示 AI 路由自测脚本（临时配置/端口/密钥/Mock 上游，覆盖 8 组端点、真实 V5 AESCBC+RSA 加密往返、云端降级与上游 500 降级） |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 修改 | 更新 §7.5 PPT 演示接管状态与端点摘要、§9 资产索引 |
| `README.md` | 修改 | 更新能力表「演示 AI（PPT）」条目与目录清单 |
| `hook\stage39_acceptance.md` | 新增 | 本验收记录 |

---

## 三、静态检查与隔离自测输出

```text
> .\runtime\node.exe --check gateway\wpp-bridge.mjs gateway\server.mjs hook\stage31_network.js gateway\stage39_ppt_selftest.mjs
SYNTAX_ALL_OK

> .\runtime\node.exe gateway\stage39_ppt_selftest.mjs
[1/8] Isolated gateway healthy on http://127.0.0.1:49792
[2/8] outline/contents (SSE + JSON) OK
[3/8] outline/lingxi/generate SSE OK
[4/8] outline/async_tasks create/query/cancel OK -> 8 nodes
[5/8] agent/style/generate & gen_html SSE OK
[6/8] slides/text/proof (V5 AESCBC+RSA encrypted) + font_color_recommand + content/analysis OK
[7/8] aigc/completions/compose (PPT SSE + JSON) OK
[8/8] Cloud template degradation + upstream failure graceful degradation OK. ALL CHECKS PASSED!

> .\runtime\node.exe gateway\stage38_excel_selftest.mjs
[1/7]..[7/7] ALL CHECKS PASSED!
```

---

## 四、状态核验、实机验证指引与已知限制

- **污染与整洁核验**：`probe_*.mjs` 残留数为 `0`；`hook\status-hook.ps1` 显示 `P0 hits: 330`、`non-whitelist polluted: 0`、`P2 polluted: 0`（当前网关/hook 处于停止态）。
- **实机点选复核（2 步）**：
  1. 在终端执行 `hook\start-hook.bat start` 启动最新网关与 Hook；
  2. 打开空白 WPS 演示，点击顶部或右侧 **「WPS AI → AI 生成大纲 / 单页生成 / 生成演讲备注 / 文本校对」** 任一入口触发 1 次请求，即可看到本地模型返回并在 `hook\wps_requests.jsonl` 查到 `x-client-component: wpp` 流量；面板右上角同样挂载 `⚙ 本地模型` 浮层。
- **已知限制 / 边界**：
  - 官方「一键套用云端美化模板生成完整 `.pptx` 文件」（`gen_slide` / `gen_tpl_from_ppt` / `theme_tpl/list`）与「文生图」（`text2img`）强依赖 WPS 云端模板库与出图服务，本地模型模式下已做兼容降级（返回友好提示不白屏）；若需通过本地模型直接创建/修改幻灯片页面与备注，可配合 MCP 工具 `wps_ppt_ops` 使用。
  - 执行 `hook\start-hook.bat stop` 即可完整回退官方演示 AI。

---

## 五、实机测试记录（2026-12-21 09:41–09:57，WPS 12.1.0.30323 演示真机）

1. **守护与挂接状态**：
   - `gateway: UP (127.0.0.1:8788)`、`hook runner: active`、`watchdog: active (mode=active wpsRunning=True)`；
   - `attached WPS` 自动覆盖新建演示主进程（PID `21732`）与 `kwppcopilot` CEF 渲染进程（PID `16928`），共 12 个进程，`selfcheck: 6 hook points OK, 0 not hit`，`consistency: OK`，`non-whitelist polluted: 0`，`P2 polluted: 0`，全程 0 崩溃。
2. **原生 WPS 演示 AI 面板内嵌设置浮层（✅ 实机通过）**：
   - 打开「AI 演讲稿」「AI 检查校对」「AI 生成单页」后，`hook\stage31_network.js` 精准命中 `https://personal.local.wps.cn/addons/kwppcopilot/generateppt/entry/index.html` 与 `popup.html`（`settings-ui loader eval ok=1`，`settingsUi: "mounted"`）；
   - 右上角实机挂载 `⚙ 本地模型` 浮层按钮，无遮挡；点击后成功弹出设置面板，实时连通 `127.0.0.1:8788` 并显示脱敏 API Key、MCP 一键复制 JSON、运行状态摘要（`网关在线 / Hook active / 已挂接 WPS 11/11 / P0 命中 7 / 污染 0`）。
3. **实机流量链路定位发现（重要真机结论）**：
   - 实机依次点选了「AI 演讲稿 → 开始生成」「AI 检查校对 → 开始检查」「文本框 → 帮我写 → 扩写」「AI 生成 PPT」「AI 生成单页 → 立即生成」，均正常出结果且无崩溃，但 `hook\wps_requests.jsonl` 未新增 WPP 请求。
   - **真机根因定位**（已对照前端 bundle 实证）：
     1. 个人版 WPS（`isIntranetV7 === false`）中，`kwppcopilot\generateppt\entry\common\mainEntry.35d2ef52.chunk.js`（@884143）硬编码返回 `"https://api.wps.cn"` 而**不调用 `KDomainMgr::getDomainUrl("aiapichatserverv5")`**，因此 P0 域名改写不会被该面板触发；
     2. 「AI 演讲稿」（`generateNote`）走 `KdocsApiWpp` 域的 `/api/v3/office/outline/create`，「AI 生成 PPT」跳转外站 `https://aippt.wps.cn/aippt-chat/`；
     3. 已向 `hook\stage31_network.js` 增量补充 `wppMainShim`（实机验证 `wpp main-world shim eval ok=1`，`fetch: true / xhr: true`），但 `kwppcopilot` 的实际 HTTP 通道走的是懒加载的 `WpsRequestImpl` / `WpsEncryptRequestImpl`（通过宿主 `Extention.Network.httpRequest` 转发，初始扫描 `wpReq.c` 时该模块尚未实例化，`wpsReq: 0, wpsEnc: 0`）。
   - **后续优化方向**：若需在个人版 WPS 演示中把 `kwppcopilot` 的实时流量也经主世界 shim 劫持到 `gateway\wpp-bridge.mjs`，需像 `kwebaihistorysession` 一样按 `vendors.173781d0.js` 的确切模块 ID（延迟 `require(id)` 或挂钩 `webpackChunkkwebwppai_generateppt.push`）拦截 `WpsRequestImpl` / `WpsEncryptRequestImpl`。

---

## 六、Step 5B 小迭代：个人版 WPS 演示（`kwppcopilot`）真机闭环打通（2026-12-21 10:15–10:56）

1. **精确定位的 Webpack 模块号**（只读扫描，无临时探针残留）：
   - 安装目录捆绑版 `D:\Users\WPS Office\12.1.0.30323\office6\addons\kwppcopilot\generateppt\entry\vendors.173781d0.js`：
     - `WpsRequestImpl`：`22888`（`@2139126`）
     - `WpsEncryptRequestImpl`：`57300`（`@2113339`）
     - `LoadRequest`：`38454`（`@2124252`，`CommonEncryptV5RequestImpl` / `CommonEncryptStreamV5Impl` 的底层请求器）
   - 运行时热更新池 `%APPDATA%\kingsoft\wps\addons\pool\win-x64\kwppcopilot_3.1.0.19778\generateppt\entry\vendors.8603ba3d.js`（真机实际加载版本）：
     - `WpsRequestImpl`：`11757`
     - `WpsEncryptRequestImpl`：`49035`
     - `LoadRequest`：`10229`
2. **关键改造内容**：
   - `hook\stage31_network.js`（`wppMainShim` L109–L270、L396）：
     - 主动 `require(id)` 优先按已知模块号（`[11757, 22888]` / `[49035, 57300]` / `[10229, 38454]`）加载，缺失时扫描 `wpReq.m` 工厂源码自动兼容热更新，替换 `WpsRequestImpl.prototype.request`、`WpsEncryptRequestImpl.prototype.request` / `requestCancelable` 与 `LoadRequest.prototype.load`；
     - 补齐个人版真实 V5 域名 `personal-ai-bus.kdocs.cn` / `personal-ai-bus.wps.cn` / `copilot-api.kdocs.cn`；
     - 严格白名单仅转发 `/office/v5/ai/generator/slides/*`、`/office/v5/ai/slides/*`、`/office/v5/ai/wpp/proof/*`、`/office/v5/ai/aigc/completions/compose`、`/office/v5/commons/security/encryption/info` 到 `http://127.0.0.1:8788` 并补齐 `x-client-component: wpp`，兼容 SSE 与 JSON，非白名单原样回退原函数；全量 `try/catch`，`--no-shim` 时不注入。
   - `gateway\ai-encryption.mjs`（L108–L114）：修复 16 字节 ASCII IV 在 `Buffer.from(iv, "base64").length === 12` 时被误判为 base64 导致 `AESCBC decrypt failed: Invalid initialization vector` 的真机加解密 Bug（优先匹配 16 字节 base64，其次保留 16 字节 UTF-8 原值）。
   - `gateway\wpp-bridge.mjs`（L181–L188、L417–L473）与 `gateway\server.mjs`（L438）：
     - 修复 `finishJson` 加密信封格式为 WPS `LoadRequest.parseToObj` 真实协议 `{ code: 0, result: "success", msg: "", data: "<AESCBC base64>" }`；
     - 补齐 `/office/v5/ai/slides/text/proof` 真实前端字段 `has_privilege: true` 与 `text_proof_result[]`（含 `text_id`、`proof_results.proof_result[]`）；
     - `CORS_ALLOW_HEADERS` 增补 `x-encryption-public-key`。
   - `gateway\stage39_ppt_selftest.mjs`（L287–L293）：同步校验真实 V5 JSON 加密信封。
3. **真机实测与回归验收证据**：
   - `stage24_rewrite_16928.log` 确认 `wppMainShim` V6 成功替换全部 3 类模块：`{"page":"/addons/kwppcopilot/generateppt/entry/index.html","ver":6,"fetch":true,"xhr":true,"wpsReqId":11757,"wpsEncId":49035,"loadReqId":10229,"wpsReq":true,"wpsEnc":true,"wpsEncCancel":true,"loadReq":true}`；
   - `hook\wps_requests.jsonl` 命中真实 `x-client-component: wpp` 流量（`origin: https://personal.local.wps.cn`、`WpsOfficeApp/12.1.0.30323 (per,windows)`）：
     - `2026-12-21T02:42:51.453Z` `GET /office/v5/commons/security/encryption/info?app_key=ai`
     - `2026-12-21T02:55:32.366Z` `POST /office/v5/ai/slides/text/proof`（`x-encryption-algorithm: AESCBC`，真实解密为 `{"texts":[{"text_id":"150995200_2","text":"..."}]}`，经 `gateway\wpp-bridge.mjs` 调本地模型并加密回传）；
   - 原生 WPS 演示「AI 检查校对」面板正常渲染绿色完成态（「未发现任何问题 / 重新校对 / 我知道了」），全程 0 崩溃；
   - 回归自测全部 PASS：`node --check` 5 文件 `SYNTAX_ALL_OK`、`stage39_ppt_selftest.mjs` 8/8 PASS、`stage38_excel_selftest.mjs` 7/7 PASS；
   - `hook\status-hook.ps1`：`gateway: UP`、`selfcheck: 6 hook points OK, 0 not hit`、`consistency: OK`、`non-whitelist polluted: 0`、`P2 polluted: 0`。
