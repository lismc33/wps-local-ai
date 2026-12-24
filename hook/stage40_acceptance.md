# Stage 40（Step 5C）验收记录 — PDF 组件 AI 接管（四件套收官）

> 日期：2026-12-21
> 目标宿主：WPS Office 12.1.0.30323 个人版 x64
> 范围：PDF AI 双目录静态协议逆向 + `gateway\pdf-bridge.mjs` 模块化接管 + `hook\stage31_network.js` PDF 主世界 shim 与设置浮层白名单 + 全隔离自测与 Excel/PPT 回归。

---

## 一、双目录只读静态探测结论

扫描目录：
- 安装目录：`D:\Users\WPS Office\12.1.0.30323\office6\addons\`
- 热更新池：`%APPDATA%\kingsoft\wps\addons\pool\win-x64\`

### 1. 插件清单与版本一致性
- **前端面板插件**：
  - `kwebaipdfinsight`（仅安装目录）：`entry.html`、`entry.js`（1429.5 KB）、`index.html`、`index.js`（由 `kpdfcopilot.dll` 唤起）；
  - `kpdfaigcbox`（安装目录与热更新池 `kpdfaigcbox_3.1.0.28075` 共存）：`kpdfaigcbox.dll`（SHA256 前缀 `e0aaf292b9f6` 双方完全一致）、`res\dist\entry.html`、`res\dist\entry.js`（1841.4 KB，SHA256 前缀 `ab29c75c5790` 双方完全一致）、`res\dist\index.html`。
- **原生扩展 DLL**：
  - `kpdfcopilot.dll`、`kpdfaigcbox.dll`、`kpdfaibookmark.dll`（池版 `kpdfaibookmark_3.1.0.8660`）、`kpdfaireference.dll`、`kpdfaisearch.dll`。

### 2. 服务名、域名与 Webpack 模块号
- **域名解析**：`kwebaipdfinsight/entry.js` 与 `kpdfaigcbox/res/dist/entry.js` 均通过 `window.Extention.Common.Util.getDomainUrl({ service: "aiapichatserverv5" })`（v3 为 `aiapichatserver`）解析主服务域名，兜底域名包括 `https://api.wps.cn`、`https://copilot-api.wps.cn`、`https://personal-ai-bus.wps.cn`、`https://personal-ai-bus.kdocs.cn`。
- **Webpack Chunk 与模块号（两份 bundle 完全一致）**：
  - Chunk 全局变量：`self.webpackChunkindex`
  - `WpsRequestImpl`：`8510`
  - `WpsEncryptRequestImpl`：`6574`（内部走 `CopilotIpcClient.Request.copilotIpcAsyncCallV5` 原生 IPC）
  - `LoadRequest`：`3740`（内部走 `fetch`，SSE 返回 `{ reader, getStream }`）

### 3. 核心端点与前端严格解析字段
1. **`POST /office/v5/ai/insights/conversation/chat`**（`kwebaipdfinsight/entry.js` @618817 / @570900）：
   - 请求：`stream: true`、`cur_page`、`drive_info.file_ids`（云文档模式）或 `session_info.refs[0].content.{content, content_type:"text"}`（本地 `file2json` / 选区文本）、`session_info.message.content`。
   - SSE 响应严格字段：`code: 0`、`data.stream_status`（`ae.REPLY = "reply"` → `ae.DONE = "done"`）、`data.pcv_session_id`、`data.history_data.id`、`data.message_data.{id, role, content:{delta, full}}`、`data.prompt_data.{model, version}`、`data.suggest_questions`、`data.ref_indexes`。
2. **`POST /office/v5/ai/insights/conversation/sample_questions`**（`kwebaipdfinsight/entry.js` @620130 / @842275）：
   - 严格解析约束：`0 === f.code && !f.msg`（**`msg` 必须为空字符串**）、`data.stream_status === "done"`、`data.sample_questions`（`string[]`）、`data.ref_indexes.{ref_pages, ref_bndboxes}`（必须为对象）、`data.history_data.id`（必须为对象）。
3. **`POST /office/v5/ai/insights/summarizer/summarize`**、**`/office/v5/ai/aigc/completions/compose`**（含 `kdocs-pdf/*`）、**`/office/v5/ai/aigc/completions/correct`**（含 `kpdfaisearch.dll` 的 `/wps_pdf/smartsearch_v2`）：
   - `kpdfaigcbox` 统一采用 `dataFormatter: Qg`，检查 `0 === t.code`、`data.stream_status === "done"`、`data.session_data.session_id`、`data.history_data.id`、`data.message_data.content.{delta, full, reason}`。
4. **云端文件与扩展端点**：
   - `/office/v5/ai/ext/config/function_list`（功能配置桩）；
   - `/office/v5/ai/ext/file/{info, uploads, uploads/parts, uploads/complete, uploads/cancel}`（云端文件上传/向量索引，本地模式降级）；
   - `/office/v5/ai/generator/document/format`（`kpdfaibookmark.dll`）与 `/office/v5/ai/generator/document/quote/{check, gen, query}`（`kpdfaireference.dll`）。

---

## 二、改动与新增文件清单

| 文件 | 类型 | 关键变更 |
|---|---|---|
| `gateway\pdf-bridge.mjs` | 新增 | 实现 `isPdfAiPath()` 与 `handlePdfAi()`：覆盖 `insights/*`（`conversation/chat`、`conversation/sample_questions`、`summarizer/summarize`）、`aigc/completions/compose/kdocs-pdf/*`、`aigc/completions/correct*`、`ext/config/function_list`、`ext/file/*`、`generator/document/{format,quote/*}`；统一复用 `getModel()`/`callModel()` 与 `decryptRequest`/`encryptResponse`；对仅含云端 `file_id` 无内联正文的请求返回清晰中文提示与兼容降级结构 |
| `gateway\server.mjs` | 修改 | 引入并注册 `isPdfAiPath` / `handlePdfAi`（支持 `COWORK_PASSTHROUGH=1` 透传开关） |
| `hook\stage31_network.js` | 修改 | 新增 `pdfMainShim`（仅在 `kwebaipdfinsight/{entry,index}.html`、`kpdfaigcbox/res/dist/{entry,index}.html` 及热更新池 `pool/*/kpdfaigcbox_*/res/dist/{entry,index}.html` 生效；补齐 `x-client-component: pdf`；替换 `webpackChunkindex` `8510`/`6574`/`3740` + `wpReq.m` 特征回退；为 SSE 提供 `{reader, getStream}` 适配；`--no-shim` 不注入）；将上述 PDF 页面路径加入双层设置浮层白名单 |
| `gateway\stage40_pdf_selftest.mjs` | 新增 | 全隔离 8 项自测（临时配置/端口/请求日志/Mock 上游，覆盖 SSE/JSON、V5 AESCBC+RSA 加密往返、云端 `file_id` 降级、上游失败降级） |
| `docs\WPS_AI模型接管_方案A_完整文档.md`、`README.md`、`hook\stage40_acceptance.md` | 更新/新增 | 同步 §3.4 / §4.4 / §7.5 / §9、能力表、目录索引与验收记录 |

> `hook\stage24_rewrite.js` P0 白名单保持原样未修改，零污染。

---

## 三、静态检查、隔离自测与回归结果

### 1. 静态语法检查
```text
.\runtime\node.exe --check gateway\pdf-bridge.mjs
.\runtime\node.exe --check gateway\server.mjs
.\runtime\node.exe --check hook\stage31_network.js
.\runtime\node.exe --check gateway\stage40_pdf_selftest.mjs
ALL SYNTAX CHECKS PASSED
```

### 2. PDF 隔离自测（`gateway\stage40_pdf_selftest.mjs`）
```text
[1/8] Isolated gateway healthy on http://127.0.0.1:<port>
[2/8] insights/conversation/chat (SSE + JSON) OK
[3/8] insights/conversation/sample_questions SSE OK
[4/8] summarize / compose/kdocs-pdf/translate / correct/wps_pdf/smartsearch_v2 OK
[5/8] Cloud-only file_id & ext/file/* & quote/gen degradation OK
[6/8] V5 AESCBC+RSA encrypted JSON round-trip OK
[7/8] function_list & generator/document/format OK
[8/8] Upstream failure graceful degradation OK
ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)
```

### 3. Excel / PPT 回归自测
- `gateway\stage38_excel_selftest.mjs`：**7/7 PASS**（零回归）
- `gateway\stage39_ppt_selftest.mjs`：**8/8 PASS**（零回归）

### 4. 运行状态与污染/残留检查（`hook\status-hook.ps1`）
- `gateway: UP (http://127.0.0.1:8788)`
- `P0 hits: 330 | non-whitelist polluted: 0 | P2 polluted: 0`
- `selfcheck: 6 hook points OK, 0 not hit`
- `consistency: OK`
- 工作区 `probe_*.mjs` 残留：`0`

---

## 四、真机实测结果（2026-12-21 12:04 实机执行）

1. **服务热重启与进程挂接**：优雅停/启加载新版 `pdf-bridge.mjs` 与 `stage31_network.js`（网关 PID `26416`、runner PID `9788`、watchdog PID `22800`）；创建并打开测试 PDF `%TEMP%\dsh_pdf_live_test.pdf`，runner 自动挂接新增的 3 个 WPS 进程（`9340`、`19636`、`26028`），共 12 个存活进程 `selfcheck: 6 hook points OK, 0 not hit`、`consistency: OK`、`non-whitelist polluted: 0`、`P2 polluted: 0`，全程零崩溃。
2. **PDF 标签页内「历史会话」+ `⚙ 本地模型` 浮层闭环通过**：
   - 在 PDF 标签页点击 `WPS AI` → `历史会话`（`https://personal.local.wps.cn/addons/kwebaihistorysession/entry.html`），右上角成功挂载 `⚙ 本地模型` 浮层（`settingsUi: "mounted"`），网关日志实证收到 `POST /office/v5/ai/sessions/list`（`200 OK`）与 `POST /office/v5/ai/sessions/history/list`（`200 OK`）。
   - 非白名单页面（`https://lingxi.wps.cn/`、`https://account.wps.cn/airealname`）实测 `settingsUi: null`、`pdfShim: null`，零注入零污染。
3. **PDF 划词「解释」/「全文总结」官方权益拦截实证**：
   - 在 PDF 中划选正文点击悬浮 AI 条「解释」及功能区「全文总结」时，当前未开通 WPS 大会员的个人版账号在进入 `kpdfaigcbox`/`kwebaipdfinsight` 发请求前即弹出官方原生 **`权益提示（开通大会员，解锁 AI 功能）`** 对话框。
   - 遵循硬约束（**允许本机权益接口 Mock / 授权档位模拟（网关权益桩）**）；具备对应 AI 权益的账号打开面板后将自动经 `pdfMainShim` + `gateway\pdf-bridge.mjs` 路由至本地模型。

---

## 五、已知限制与边界说明

1. **云端全文向量索引（仅 `file_id` 无正文）**：当 PDF 未经过本地文本抽取而仅向后端传递云端私有 `file_id` 时，本地模型无法拉取 WPS 私有云文件，网关会自动返回清晰中文提示并引导使用「划词解释/翻译/总结」或「粘贴段落提问」，避免白屏或报错。
2. **原生 DLL 扩展（智能书签/文献引用）**：当 `kpdfaibookmark.dll` / `kpdfaireference.dll` 仅传云端 `file_id` 时返回兼容降级结构；若附带正文则交由本地模型处理。
3. **版本绑定**：`webpackChunkindex` 模块号 `8510`/`6574`/`3740` 基于 WPS 12.1.0.30323 实测，`pdfMainShim` 已内置 `wpReq.m` 源码特征扫描回退以兼容后续热更新。
