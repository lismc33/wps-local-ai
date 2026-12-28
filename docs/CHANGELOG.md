# 变更记录（CHANGELOG）

> 版本号与 GitHub Releases / `release/v*/MANIFEST.md` 一一对应；每版冻结快照见主工作区 `release/` 目录。
> 详细阶段验收：`hook/stageNN_acceptance.md`；设计演进：`docs/WPS_AI模型接管_方案A_完整文档.md` §7.9–§7.13。

## [未发布] — stage66-D（2026-12-28）

### 升级 / 修复
- **E-06 Excel「批量生成」升级为「选区感知 + 强结构化输出 + 一步落表 + 可撤销 + 浮窗内联预览」**：
  - **选区信息只读端点（A1）**：新增 `gateway/et-selection-info.ps1`（ASCII-only + CRLF）与 `GET /api/et/selection`，只读返回当前活动 WPS ET 选区的 `{ ok, sheet, address, row0, col0, rows, cols, isEmpty, header, refColumns }`（左侧紧邻 1~2 列作参考列、每条截断 40 字、>500 行熔断保护），日志脱敏 `[et-selection] sheet=... addr=... rows=... cols=... empty=...`。
  - **强结构化输出与严格解析（A2）**：`etEntShim` 在批量生成前先拉取 `/api/et/selection`，把选区维度与参考列注入 prompt 并传 `selection: { rows, cols, address, sheet, isEmpty, refColumns }` 给 `/api/v2/chat/completion`，网关侧同步强化系统提示词并回带 `expected: { rows, cols }`；多列契约固定为二维数组 `matrix: [[...]]`（单列 `values: [...]`）；解析顺序调整为「严格 JSON → TSV/逐行 → Markdown 表格」，且 **`cols === 1` 时禁止 Markdown 表格解析**（根除 8 行 1 列误解析为 4 行 2 列外溢 K 列）；行数超出按选区行数截断并提示、行数不足直接报错不写。
  - **严格选区写回与撤销（A3）**：`gateway/et-write-range.ps1` 新增 `mode: "selection"|"grid"`、`rows`、`cols`、`strict`、`dryRun` 与写前 `snapshot`（存 `.cache/et-snapshots/`），`mode=selection && strict` 严格按当前选区尺寸落表绝不外溢；新增 `gateway/et-undo.ps1` 与 `POST /api/et/undo`（优先 `Application.Undo`，失败按 `snapshot` 原值回写，日志 `[et-undo] ok=true mode=app|snapshot`）。
  - **一步落表、内联预览与状态机（A4）**：卡片渲染三列内联预览表（行号 / 列 / 将写入值，最多 10 行 + 共 N 行）与「全部接受」「放弃」「写入选区」按钮及「自动填入空选区」开关（存 `localStorage`）；空选区且行数匹配时生成完成后 800ms 自动 single-shot 落表并展示「撤销」按钮，非空选区不自动写、点「全部接受」走 `needConfirm/force` 覆盖确认；`createE06WriteController` 扩展 `auto` / `undone` 状态并完全兼容 66-B/66-C 的 `data-dsh-e06-btn` 与单次防重入语义。
  - **双 completion 去重与自测（A5）**：`etEntShim` 增加 600ms 提交防抖窗口与 `keydown` `preventDefault`，记录 `[et-toolbox] submit src=enter|button`，消除一次回车/点击触发两条 `/api/v2/chat/completion`；新增 `gateway/stage66d_selftest.mjs`（29/29 PASS，纯 mock stdin/stdout 不连真实 COM），纳入 `npm run check`。
- **实机验证与回归**：在隔离副本 `hook/stage66_shots/stage66d_excel_sales_copy.xlsx` 实机验证 `J2:J9` 空选区 8 格一步落表（K 列 0 写入、COM 读回 8/8 与卡片一致）、一键撤销恢复空、非空选区覆盖确认（`needConfirm=true -> force=true`）；全量回归（`npm run check` 及 13 套专项自测 + `verify-after-upgrade.ps1` `VERDICT: OK` + `start-hook.bat status` 0 告警 `consistency: OK`）全绿。

## [未发布] — stage66-C（2026-12-28）

### 实机闭环与小修
- **E-06 Excel「批量生成」写入选区实机点击闭环与单列精准对齐（升级为 PASS）**：
  - 由操作者在真实 WPS Excel 隔离副本（`stage66c_excel_sales_copy.xlsx`）中打开「批量生成」浮窗并手动点击本地卡片上的「写入选区」按钮，`gateway.log` 实证 `POST /api/et/write-selection -> 200 1787ms` 与 `[et-write-selection] ok=true target=J2:J9 written=8 needConfirm=false force=false`（严格单列精准写入 `J2:J9` 8 格、0 溢出至 K 列、无 `J2=` 前缀），卡片进入 `done` 态且无 loading 重置或重复 `/api/v2/chat/completion`，COM 读回并保存后磁盘复核一致。
  - `hook/stage31_network.js`：`parseE06Values(text, prompt)` 剥离 Markdown 表格/TSV 首列单元格坐标（`J1..J9` / `第N行`）以及 `J1=...` / `J1：...` 等号/冒号坐标前缀（公式 `J2==SUM(...)` 保留首等号）并过滤 `J1` 表头行；单列目标提示下优先代码块并对 2 列汇总表仅取目标列防止向右溢出到 K 列；成功横幅文案修正为「已写入 N 个单元格到 ...（Ctrl+Z 可撤销）」。
  - `gateway/stage66_selftest.mjs`：新增 C7b–C7h 坐标列/等号冒号前缀剥离、表头过滤、公式等号保留与单列防溢出断言（共 50/50 PASS）。
  - 权威矩阵 `hook/stage61_feature_matrix.{md,json}` 升至 **PASS 42 / PARTIAL 9 / FAIL 0 / BLOCKED 4**（未测 0、FAIL 0、P0 0）。

## [未发布] — stage66 / stage66-B（2026-12-28）

### 修复 / 新增
- **lingxi 原生橙色 ⓘ 与原生「重试」残留精确清扫**（`hook/stage31_network.js` `lingxiLocalBridge` v66）：
  - 改为按 `.error--warning` 行级精确隐藏 `BUTTON.error__retry` 与 `span.kd-icon-info` 并打 `dshLxResidueClean` 防重扫标记，移除旧版向上 6 层宽扫 svg 的误伤逻辑；跳过本地卡片内部元素；Word 实机截图确认彻底消失（Excel/PPT/PDF 同源组件代码已覆盖）。
- **W-19 Word「深度思考」跨进程桥接与卡片徽标**（`gateway/server.mjs`、`gateway/config-ui.html`、`hook/stage31_network.js`）：
  - 新增 `GET /api/wps/deep-think` 与 `POST /api/wps/deep-think/set`（写 `hook/deep_think_state.json`，脱敏日志 `[wps-deep-think] word=...`），通过 `config-ui` 桥接 iframe（防缓存 `?v66=1&t=Date.now()`）以 `postMessage(dsh-word-deep-think)` 同步至 `lingxiLocalBridge`（新鲜度窗 6h），卡片渲染透传第 7 参数 `dt` 显示「深度思考」徽标；实机 ON 态 `deep=true` 带徽标、OFF 态 `deep=false` 无徽标。
- **E-06 Excel「批量生成」写入选区加固（如实保持 PARTIAL）**（`hook/stage31_network.js`、`gateway/et-bridge.mjs`、`gateway/et-write-range.ps1`）：
  - `etEntShim` 在批量生成卡片新增带稳定标记 `data-dsh-e06-btn` 的「写入选区(N)」按钮与单次防重入状态机 `createE06WriteController`（`ready -> sending -> confirm / done / error`，写入失败或网络异常明确回传错误原因且不重置为 loading）；
  - 修复 `parseE06Values` 代码块标题行泄漏与 Markdown 表头未剥离；
  - 网关新增 `POST /api/et/write-selection`（`isEtAiPath` 白名单放行）调用 `gateway/et-write-range.ps1` 经 WPS ET COM 写入当前活动选区（修复 PowerShell 5.1 多格 COM Range 展开缺陷，补齐只读工作簿/受保护工作表防卫；非空选区返回 `needConfirm: true` 等待二次确认，确认后 `force: true` 覆盖写入并支持 `Ctrl+Z` 撤销）；
  - 实机经 `POST /api/et/write-selection` 在打开的隔离 Excel 副本上验证 `J2:J9` 8 行写回、非空覆盖确认（`needConfirm=true -> force=true`）及保存后 COM 读回 100% 一致；按钮状态机通过 `stage66_selftest` C16–C22 隔离自测；因 `ketaitoolbox` 浮窗内 V8 eval 自动化触发受阻，矩阵中 `E-06` 如实保持 PARTIAL。
- **本轮顺带修复的 6 个实质缺陷**：
  1. `POST /api/wps/deep-think/set` 缺失 POST 路由导致外部切换返回 404；
  2. `config-ui` 桥接 iframe 被 WebView 强缓存未刷新，改为 `?v66=1&t=Date.now()`；
  3. 深度思考发布态新鲜度窗过短导致状态过早过期，放宽至 6h；
  4. `renderCard` 4 处调用点未透传 `dt` 参数导致 ON 态缺少「深度思考」徽标；
  5. `parseE06Values` 未剥离代码块标题行与 Markdown 表头/分隔行，导致写回污染首行；
  6. 写入选区缺少按钮稳定属性与防重入状态机、`gateway/et-write-range.ps1` PowerShell 5.1 多格 COM Range 展开报错，以及 `stage63`/`stage65` 自测对桥接版本号的精确等值断言，现已补齐并全量自测通过。
- **自测与矩阵**：新增 `gateway/stage66_selftest.mjs`（43/43 PASS，含 A1–A10 残留清理、B1–B11 W-19 桥接、C1–C22 E-06 解析与写回状态机）并纳入 `npm run check`；`stage61_feature_matrix` 升至 **PASS 41 / PARTIAL 10 / FAIL 0 / BLOCKED 4**（未测 0、FAIL 0、P0 0）。

## [未发布] — stage65 发布推送（2026-12-27）

- **发布推送**：`origin/main` `4a0fe35..701470a`（stage57…stage65 共 10 个提交，普通 fast-forward push，无强推、无历史改写）；推送后远端 head `701470a7fcf6a880fecadccd70d62d9eafcfa22e`，api.github.com `pushed_at=2026-12-27T09:17:34Z`（+08:00 17:17:34），`git ls-remote origin main` 与之一致。本节记录提交将使远端 main 再前进一个 docs 提交，属正常。
- **通道说明**：直连推送遇凭据交互阻塞（`Cannot prompt`）改用 GIT_ASKPASS 注入 PAT（凭据仅经进程环境变量 GH_TOKEN，未打印、未落盘）；直连 github.com:443 瞬断后经本机代理 `127.0.0.1:6566` 推送成功。
- **远端复验**（api.github.com 远端树 `recursive=1`，120 blob）：acceptance 报告 / config.json / 日志 / 备份 / 个人路径扫描 **0 命中**；`README.md`、`gateway/server.mjs`、`hook/stage31_network.js`、`gateway/stage57_lingxi_pdf_selftest.mjs` 远端 blob sha 与本地 HEAD 一致（MATCH ×4）。
- **私有仓**（github.com/lismc33/wps-local-ai-full）同步推送 15 个提交至 `0849c6ab3c3f25281d9234c9d62e97324dd5f855`（`60f111f8..0849c6ab`），推送与复验详情见私有仓 `hook/push_record_stage65.md`。

## [未发布] — stage65（2026-12-27）

### 补测 / 复测
- **补测全部 8 项未测项，矩阵未测清零（8 -> 0），FAIL 保持 0，最终 PASS 40 / PARTIAL 11 / BLOCKED 4**（详见 `hook/stage65_acceptance.md` 与 `hook/stage61_feature_matrix.md`）：
  - **PASS**：`W-10`（续写/缩写/润色/更正式/改语风，同源 `text/correct` 3 次真实调用 `ok:true` replyLen=995/1468/1216）、`W-11`（全文润色，进度弹窗 + 2 条修正建议卡 `ok:true` replyLen=1036）；
  - **PARTIAL**：`W-12`（伴写/仿写依赖实时输入态与下拉交互）、`W-16`（法律助手入口自动化受限，底层问答管线 W-06 已本地可用）、`W-17`（AI 讲文档/语音笔记/总结生图强依赖云端 TTS/ASR/生图）、`P-06`（美化助手与 AI 单页排版本地可用、AI 推荐素材需云端实名）、`F-13`（AI 引用开关自动化未生效、总结生图需云端）、`F-14`（划选解释悬浮条坐标自动化不稳定）；
  - **E-06 在线复测**（上游 127.0.0.1:3065 已恢复）：Excel 批量生成浮窗返回本地模型文本卡片（`/api/v2/chat/completion ok:true replyLen=1023`；直连端点 `/api/et/batch-generate ok:true replyLen=548`），不再出现 `fetch failed`；原生 `etagent` 多格直写仍未开放，保持 PARTIAL 并写明差距（卡片输出「J1:J9 可直接粘贴内容」提示粘贴而非写回）。

### 体验小修（P2）
- **lingxi 本地卡片轻量 Markdown 渲染**（`hook/stage31_network.js` `renderCard` v65）：
  - 新增 `escHtml` / `decEnt` / `mdInline` / `mdToHtml` 纯函数渲染器：`**粗体**`、`#` 标题、`| 表格 |`（含表头）、```` ``` ```` 代码块、有序/无序列表、引用、分隔线、行内代码；
  - 先 `escHtml` 转义再渲染防 XSS；`&nbsp;` 等 HTML 实体双重解码后安全显示；解析异常回退纯文本；
  - 新增 `gateway/stage65_md_render_selftest.mjs`（注入 JS 语法解析 + 8 组渲染/XSS 断言），纳入 `npm run check`。
- **原生错误行残留清理增强**：`cleanupNativeErrorRow` 向上 4 层隐藏错误文本/重试按钮/相邻橙色 ⓘ 图标；新增 `hideNativeResidueNear`（卡片渲染成功后清扫前兄弟链）与 `sweepLegacyResidue`（周期清扫历史消息残留，`data-dsh-lx-hidden` 标记防重扫）；Word 实机验证卡片旁无橙色 ⓘ 与原生「重试」残留、表格/粗体/标题/列表正常渲染、无 `**`/`&nbsp;` 原始标记（对照 `stage62_shots/04_word_lingxi_exact.png`）。

### 文档
- `docs/FAQ.md` 新增「网络异常，请检查网络后重试 / 模型调用失败：fetch failed」排障（检查 Agent2API 等本机模型代理是否在线、`POST http://127.0.0.1:8788/api/config/test` 自检）与全量回归命令清单。

## [未发布] — stage64（2026-12-27）

### 修复 / 新增
- **打通 Word / PDF「AI 文档脑图」、PPT「演讲备注」与 Excel 表格工具链（6 项实机 PASS + 2 项如实 PARTIAL，矩阵 FAIL 归零）**：
  - **Word / PDF「AI 文档脑图」（`W-15`、`F-10`）**：
    - `gateway/server.mjs` 新增 `POST /api/mindmap/generate`，支持 inline `docText`（过滤 `{"content":"[]","result":true}` 空噪声）、本地 `.docx`/`.txt`/`.md`（复用 `gateway/pdf-bridge.mjs` 导出的 `extractTextFromUploadedPayload`）与本地 `.pdf`（经 PyMuPDF 提取文本）以及最近上传文档缓存，通过 `callModelLogged` 生成结构化 JSON 树 + Markdown 脑图；
    - `hook/stage31_network.js` 升级 `mindmapLocalShim` 至 v2（直接 `evalFn` 执行绕过 CSP，拦截「立即生成 / 重新生成 / 刷新重试」并自动传递当前活动文档路径，在面板内渲染多级 SVG 思维导图）。
  - **PPT「演讲备注」（`P-03`）**：
    - `gateway/server.mjs` 在 `apiWpsCompose` / `buildComposeMessages` 中补齐 `/office/v5/ai/aigc/completions/compose/wps-wpp/generate_speech`（`ppt_note_type` / `wpp_ppt_single_note*`），按前端协议输出 `<output>...</output>` 包裹与两阶段 SSE（`generating` + `done`）；
    - `gateway/entitlement-stub.mjs` 新增 `/download/beautify/v2/delay/*` 放行桩，配合 `hook/stage31_network.js` `wppMainShim` v7，打通生成讲稿与「插入到备注」真实写回幻灯片底部备注区。
  - **Excel「AI 函数 / 中英互译 / AI 填充 / AI 分列 / 批量生成」（`E-07`、`E-08`、`E-10`、`E-09`、`E-06`）**：
    - `gateway/server.mjs` 补齐 `=WPSAI(...)` / `=WPSAI.TRANSLATE(...)`（`wpsai_functioncode_*` / `wps_et_aifunction_*`）的围栏 JSON `{"0":"..."}` 与 `AESGCM` 外壳封装，并对翻译结果做单行清洗；`apiHistory` 支持 `POST /office/v5/ai/sessions/:sid/close`；
    - `gateway/et-bridge.mjs` 修复 `/api/v2/chatet/data_structured` 返回带 `header_start_point` / `data_start_point` 的 gzip+base64 数组；`/api/v2/chat/completion` 补齐 `et_ai_intelligent_fill` / `wps_et_ai_fill` 返回 `biz_body.biz_info.fill_res.fill_val`；新增 `POST /api/et/batch-generate` 与 `/office/v5/ai/sheetpilot/column_splitting/{detect,extract}`；
    - `gateway/entitlement-stub.mjs` 对 `AESGCM` 及 `/office/v5/ai/ingress/privilege/*` 返回 `{ code:0, result:"ok", msg:"", data: encData }` 单行 JSON 外壳（同时保持 `/privilege_auth/v2/*` 整包 `AESCBC` 兼容 stage42），消除 AI 填充点「保留」时的「权益扣减失败」弹窗。
  - **自测与实机验收**：
    - 新增隔离自测 `gateway/stage64_tools_selftest.mjs`（7/7 PASS），纳入 `npm run check`；
    - 真实 WPS 实机复测 `W-15`、`F-10`、`P-03`、`E-07`、`E-08`、`E-10` 全部 PASS（均含截图 + `gateway_model_calls.jsonl` `ok:true` + 出图/写回复核）；`E-09`（加密接口 200 OK 且模型 `ok:true`，闭源 `etmain.dll` 预览控件未渲染）与 `E-06`（浮窗走本地网关卡片，原生 `etagent` 多格直写未开放）如实标为 PARTIAL 并给出替代能力。

## [未发布] — stage63（2026-12-26）

### 修复 / 新增
- **打通 Word / PDF 文档问答与 Excel 核心问答执行流（6 项 P1 实机 PASS + 1 项联测）**：
  - **Word / PDF「文档问答」（`W-06`、`F-05`）与多轮会话上下文**：
    - `gateway/pdf-bridge.mjs` 新增 `getLatestUploadedDocEntry()`，仅返回最近一次有效上传文档及时间戳，避免跨标签页切换时混入旧文档正文；
    - `gateway/server.mjs` 的 `/api/lingxi/local-chat` 新增跨端时间戳仲裁（按 `etEntry.updatedAt` vs `docEntry.at` 与提示词语义优先注入表格或文档上下文）、支持多轮 `history`（最多 12 条）与 `deepThink` 深度思考系统提示词；
    - `gateway/config-ui.html` 与 `hook/stage31_network.js`（`lingxiLocalBridge` v5/6）补齐多轮对话历史传递、`deepThink` 状态透传，并扩展错误态检测覆盖「已停止内容生成 / 生成失败」提示。
  - **Excel「AI 表格助手 / 快速问答 / AI 数据分析 / 深度思考」（`E-01`、`E-04`、`E-05`、`E-11`）**：
    - `gateway/et-bridge.mjs` 修复 `/api/v2/chatet/data_structured` 回传字段：缓存解压后明文表格供模型读取，同时在 `biz_info.tables` 保持原始 gzip+base64 原样回传以兼容 `ketaitoolbox` 的 `pako.inflate`；
    - `/office/v5/ai/aigc/completions/intention` 区分 `et_assistant` 场景的自然语言汇总问答（路由至 `CHAT`）与显式公式请求（`RANGE_FORMULAS`）；补齐 `/office/v5/ai/et/etagent/api/v1/user/configs` 的 `params.keys -> res` 映射；
    - `/api/v2/chat/completion` 对 `wps_et_assistant_chat` / `wps_et_assistant_dataanalysis` 启用 `rawText: true`、自动回退至 `getLatestEtTableContext()` 缓存表格数据、支持 `history` 与 `switch_thinking` 深度思考模式；
    - `hook/stage31_network.js` 升级 `etEntShim` 至 v2，在 `ketaitoolbox` 浮窗内直连 `/api/v2/chat/completion` 并渲染本地模型回答卡片（含「快速问答 / 深度思考」徽标、复制/重试/收起按钮），消除发送后停留在等待态的问题。
  - **自测与实机验收**：
    - 新增隔离自测 `gateway/stage63_qa_et_selftest.mjs`（4/4 PASS：Word/PDF 多轮+deepThink+最新文档隔离、Excel `data_structured` gzip 回传与意图分流、`/api/v2/chat/completion` 表格缓存与 `switch_thinking`、AI 数据分析跨端仲裁与静态契约），纳入 `npm run check`（46 步 EXIT=0）；
    - 真实 WPS 实机验证 `W-06`、`F-05`、`E-01`、`E-04`、`E-05`、`E-11` 全部 PASS（`gateway_model_calls.jsonl` 新增 5 条真实模型 `ok:true` 记录），`W-19` 联测确认 Ribbon 开关可切换（PARTIAL，跨进程 Qt->WebView 状态未暴露）。

## [未发布] — stage60（2026-12-25）

### 修复 / 新增
- **修复 Word「AI 全文总结」只返回提示模板、未读取文档正文的问题**：
  - 根因实证（`hook/wps_requests.jsonl`、`hook/gateway.log`、`hook/pdf_ocr.log`）：
    1. Word 点「全文总结」后原生侧已通过 `/office/v5/ai/ext/file/uploads → parts → complete` 将完整 `.docx`（ZIP/OOXML 二进制）上传到本地网关，但 `gateway/pdf-bridge.mjs` 的 `extractTextFromUploadedPayload()` 仅处理 JSON / `%PDF-` / 纯文本，未解析 `.docx`（`word/document.xml`），导致 `textLen=0`；
    2. `karticlewebcloudsummary` 浮窗随后请求 `POST /office/v5/ai/insights/summarizer/summarize` 时在 `session_info.refs[0].file.file_id` 携带本地 `dsh-file-*`，但 `extractPdfContext()` 未读取 `r.file.file_id` 且 `looksLikeOpaqueFileId()` 未识别 `dsh-file-*`，导致 `summarizer/summarize` 仅向模型发送 `"请帮我对整篇文章内容进行总结"`（正文为空），模型因此返回「请把文章正文粘贴到下方」的空白提示模板；
    3. `gateway/model-client.mjs` 非流式调用默认附加 `response_format: { type: "json_object" }` 且对回复执行 `extractJson()`，导致文档正文含 JSON 代码块时自由文本总结被截断为单段 JSON 片段。
  - 修复（最小改动，不改 WPS 安装目录，不破坏 stage58 浮窗自动隐藏入口）：
    - `gateway/pdf-bridge.mjs`：新增纯 Node.js（`node:zlib`）OOXML ZIP 正文解析（`.docx` `word/document.xml` 含段落/表格/XML 实体解码，兼顾 `.pptx`/`.xlsx`），存储上限扩至 200,000 字；`extractPdfContext()` 补全 `refs[].file.file_id` 与 `dsh-file-*` / `dsh-ext-*` 识别；`summarizer/summarize` 新增 `summarizeDocumentText()`（短/中文档单次覆盖全文，超长文档按 `DSH_SUMMARIZE_SINGLE_PASS_CHARS` / `DSH_SUMMARIZE_CHUNK_CHARS` 分段 map-reduce 提炼再合并，输出 6 段中文 Markdown 结构）；
    - `gateway/model-client.mjs`：新增 `options.rawText: true` 自由文本模式（跳过 `response_format: json_object` 与 `extractJson()` 截断），供全文总结链路使用。
  - 实机验收（真实 WPS + 真实模型 `hy4flash-free[WorkBuddy,WorkBuddyIntl]`）：13 页 4995 字长文档副本（`textLen=10997`）与 `<500` 字短文档均在浮窗直出基于全文各章节的中文总结，`gateway_model_calls.jsonl` 新增真实模型 `ok:true` 记录，浮窗无 `⚙ API 设置` 入口遮挡。
  - 新增隔离自测 `gateway/stage60_word_summary_selftest.mjs`（4/4：短文单次、长文 map-reduce、6 段结构与 `rawText` 防 JSON 截断、未知云端 `file_id` 降级），纳入 `npm run check`（43 步）。

## [未发布] — stage59-B（2026-12-25）

### 修复 / 新增
- **彻底打通 Word 校对「开始修改」权益拦截与全链路实机本地模型校对**：
  - Frida 进程内最小放行（`hook/stage24_rewrite.js`，仅在目标进程加载 `kproofreadcmd.dll` 且 `ENT_REWRITE=true` 时生效，先校验 prologue 特征字节，支持小版本偏移 pattern 兜底，不影响 WPS 其它模块）：
    - `hasDocCheckPrivilege`（RVA `0xc3610`，20 处主判定门控，含 `start_fix` `0xcfe60`、`getPayModel` `0xc70d0`、`isFeatureEnabled` `0x8e170`）retval 置 `1`，跳过 `0xe150` 权益弹窗直入任务面板；
    - `isTrialPayModel`（RVA `0xc7360`）retval 置 `1`，绕过 tiance 无本地数据时的 all-front-pay 兜底；
    - `decryptData`（RVA `0xa18b0`）对本地网关明文 JSON 字符串透明透传（官方密文原样走 AES 解密）；
    - `SCOPED_REWRITE_SERVICES` 新增 `vaf`（`https://vaf.wps.cn/proxy`），经 `VAF_REWRITE_CALLERS` 严格限定仅 `kproofread*.dll` 改写至本地网关。
  - `gateway/proofread-bridge.mjs` & `gateway/server.mjs` 协议对齐实测修复：
    - 支持 `/doc-inspect/api/v2/proofread/*` 路径归一化与裸 gzip 请求体自动解压（`readBuffer` + `gunzipSync`）；
    - `elements[].text` 自动解码 `kproofreadcmd.dll`（`0xa926c`）发送的 Base64(UTF-8) 正文；
    - `/api/v2/proofread/default-config` 按 `KProofreadSettingsNetwork::onHttpDone`（`0xb73b0`）返回 JSON 字符串 `data`（含 `default_configs`、`consts`、`level_list`、`kproofread.paymodel` Trial 映射）；
    - SSE 帧按 `0xaa2d8..0xaa34b` 实测去掉顶层 `"code"`（避免误入 `0xad69d` 报错分支），顶层放 `event_type` + `data` 并每 3s 发 `event: ping` 保活防止 10s 读超时重试；
    - 增强修订提取（支持单对象与 Markdown 表格兜底）与 `normalizeToNativeItems` 位置自愈。
  - 实机验收（真实模型 `hy4flash-free[WorkBuddy,WorkBuddyIntl]`，新建隔离测试文档 `stage59b_testdoc.docx`）：
    - **AI 校对**：无权益弹窗直出 8 条真实模型校对建议；点击「修正」把「演凑→演出」「做为→作为」「。。→。」实际写入文档，COM 与磁盘 `.docx` 复核均已变更；
    - **公文校对 / 英文校对**：无权益弹窗实测出结果（英文校对面板同屏检出 2 处常规 + 3 处英文 + 3 处公文问题）；
    - **基础校对 `/office/v5/ai/aigc/text/correct`**：实机 `ok:true`；`gateway_model_calls.jsonl` 新增真实模型 `ok:true` 记录（`ai/stream`、`ai/explain`、`text/correct`）；底部 `⚙ API 设置` 状态栏零遮挡。
  - 新增隔离自测 `gateway/stage59b_proofread_selftest.mjs`（4/4），纳入 `npm run check`（42 步）。

## [未发布] — stage59（2026-12-25）

### 新增 / 修复
- **Word 校对功能本地化（审阅 → 校对：AI 校对 / 公文校对 / 英文校对）**：
  - 根因实证：① 基础校对 `POST /office/v5/ai/aigc/text/correct`（kwpsaiwritingsuggest.dll，intention=wps_wps_generate_aispellcheck）网关 404；② AI 校对面板（kproofreadcmd*.dll 原生 Qt）点「开始修改」→ `POST /vas_user_trial/v1/deliver` 404 → refreshPrivilegeAfterDeliver 经 vas 域透传官方云 → `auth_query` 旧桩缺 `data.pay[]`（KProofreadAuthNetwork 判定 `result=="ok"` + pay[privilege_id/value/consumed]）→ 弹「权益提示：WPS校对为会员功能…」。请求体经 AESGCM 离线解密取证（hook/stage59_decrypt_capture.mjs）。
  - 新增 `gateway/proofread-bridge.mjs`：四入口本地桥接 —— `text/correct`（→ `message_data.refined_data.revisions[]`，含原生 `absolute_start/absolute_end/wt/sp` 键）、`text/proofread`（→ `proofread_data.result_list + sentence_list`）、`completions/correct`（doccorrect 意图 → SSE `message_data.content.full` 修订 JSON）、`/api/v2/proofread/ai/stream`（公文/英文校对完整 SSE：analysis_start → analysis_delta → proof_result(24 键 result_list) → proof_finish）；兼容 ai/cancel、ai/explain、words、default-config（kproofread.paymodel Trial 映射）、decision。位置自愈与脱敏日志（不落正文）。
  - `entitlement-stub.mjs`：`/privilege_auth/v2/auth_query` 返回校对权益档（`data.pay` 大额度）；新增 `/vas_user_trial/*` 桩（`result:"ok"` + `code:1000000(0xf4240)` + `data.list[]`，均按 DLL 反汇编实测判定字段定型）。
  - `hook/stage24_rewrite.js`：`SCOPED_REWRITE_SERVICES` 增 `vas`；调用方白名单扩至 `kproofreadcmd{,wps,pdf,wpp,et}.dll / kproofread.dll / kwpsaiwritingsuggest.dll`（实测 `[P0 ENT REWRITE] personalaibus -> http://127.0.0.1:8788 caller=kproofreadcmd.dll+0x9bec6`）；P2 白名单 +9 条校对路径。
  - 实机：测试文档（75 字含故意错别字/标点）点「AI 校对」→ 窗口直接给出「全文共发现4处问题 / 共计2种问题类型」+「开始修改」，**不再弹会员权益提示**；`gateway_model_calls.jsonl` 新增校对路由 `ok:true`（自测隔离环境 5 条）。
  - 已知残留：点「开始修改」后 tiance（官方付费配置 SDK，进程内直读）front-pay 判定仍会弹权益窗——deliver/auth_query 双桩已修，tiance 无网关拦截点，需 stage60 Frida 层（`IKTianceService::getPlan` retval 替换或 `KProofreadPayModelManager::onResult` 兜底 patch），判定函数/键名/偏移已存档于 `hook/stage59_acceptance.md` §一/§五。
  - 自测：新增 `gateway/stage59_proofread_selftest.mjs`（7/7：auth_query pay 档、text/correct 明文+AESGCM 加密往返、completions/correct、ai/stream SSE 全键、model_calls ok:true、回归护栏），加入 `npm run check`（41 步）。

## [未发布] — stage58（2026-12-25）

### 改进 / 修复
- **WPS 原生底部状态栏可行性实查**：
  - 通过 Win32 窗口枚举与 UI Automation 实测确认，WPS 底部状态栏（`MsoCommandBarDock` / `KxWpsStatusBar`，`FrameworkId=Qt`，高度 24px）为纯原生 Qt 控件，不含 CEF/WebView 与 DOM，不具备在不改动 WPS 安装目录前提下原生嵌入 HTML/JS 入口的条件。
- **四端「⚙ API 设置」入口统一收拢至 WebView 底部安全区**：
  - `gateway/settings-overlay.js` 与 `hook/stage31_network.js`（`cspSettingsLoader`）彻底移除所有 WebView 顶部的蓝色提示条（`.dsh-api-banner`），不再在顶部占位或遮挡首行文字。
  - 每端主面板统一仅保留一条 **32px 底部安全区状态栏**（左侧状态点+当前模型名，右侧同一组 `📋 复制` + `⚙ API 设置` + `‹` 收起按钮），并通过 `html[data-dsh-dock="bottom"]` 预留 32px 底部空间，使 `lingxi.wps.cn` 等面板的底部输入框与发送按钮整体上移，零遮挡。
  - 浮动弹窗/小窗口形态（如 Word「AI 全文总结」`karticlewebcloudsummary`、Excel「AI 表格助手」浮窗、`popup/dialog/widget` 或视口 `h < 540 || w < 240`）自动隐藏入口，彻底消除弹窗内双入口与底部按钮遮挡；用户仍可在主面板底栏或独立设置页 `http://127.0.0.1:8788/api/ui/config`（`scripts\open-model-settings.cmd`）打开设置。
  - 白名单补齐 `kproofread` 主页面（`index/check/review.html`），并实机验证 Word / Excel / PPT / PDF 四端主面板、弹窗及设置弹窗测试连接/热重载保存全链路。

---

## [未发布] — stage57（2026-12-25）

### 修复 / 新增
- **定位并修复 `lingxi.wps.cn` 右侧面板「服务异常，请稍后重试 (400)」**：
  - 根因：WPS 原生侧经 P0 将 `/office/v5/ai/ext/file/uploads` 与 `/api/v2/chatet/data_structured` 路由到本地网关并获得本地 `dsh-file-*` ID，而右侧 `https://lingxi.wps.cn/` 面板受严格 CSP 限制仍直连官方云端，云端拒收本地 `dsh-file-*` 返回 400。
  - 修复：网关新增 `POST /api/lingxi/local-chat`（自动关联最近上传的 Excel 表格 JSON / `TABLE_CACHE` 与 PDF OCR 正文并经 `callModelLogged` 调用本地模型）；`gateway/config-ui.html` 复用 `?embed=1` 同源 `iframe` 转发 `dsh-lingxi-local-chat` / `dsh-lingxi-local-reply`；`hook/stage31_network.js` 新增 `lingxiLocalBridge`（独立于 `⚙ API 设置` 入口），通过隐形 1×1 同源桥接 iframe 将 `lingxi.wps.cn` 错误态原地替换为本地模型真实回答。
- **修复 PDF 左侧「AI 导航」（`kmultcatalog` 文档目录 & 关键信息）报错**：
  - 根因：`isPdfAiPath()` 仅精确匹配 `/office/v5/ai/generator/document/format`，导致 `POST /office/v5/ai/generator/document/format/pdf/interactive` 落入 `serveStatic` 返回 404；同时 `GET /office/v5/ai/ext/file/info` 返回空 `url` 阻断 `point/gen`，且 `kmultcatalog` 未纳入 `pdfMainShim`。
  - 修复：`gateway/pdf-bridge.mjs` 完整实现 `/office/v5/ai/generator/document/format/pdf/{interactive,background}`（SSE + `/local/pdf-kdc/<id>.json`）、`/office/v5/ai/generator/document/point/gen`（SSE + `primary_source`）、`/office/v5/ai/generator/document/refresh_ks3link` 及 `/local/pdf-file/<fid>`，并扩展 `extractTextFromJsonNode` 以正确提取 Excel `.json` 表格正文；`hook/stage31_network.js` 将 `kmultcatalog` 纳入 `pdfMainShim`。
- **修复 Excel「AI 表格助手」（`ketaitoolbox`）V3 加密与意图接口 404**：
  - 根因：`GET /ai_entry/v3/encrypted/info` 与 `POST /office/v5/ai/aigc/completions/intention` 未覆盖返回 404，导致表格助手弹出「网络异常，请稍后重试」。
  - 修复：`gateway/server.mjs` 在 V3 加密路径复用 `getEncryptionInfo()`；`gateway/et-bridge.mjs` 新增 `/office/v5/ai/aigc/completions/intention` 并兼容 `tables_encoding="gzip"`；`hook/stage31_network.js` 在 `etEntShim` / `pdfMainShim` / `wppMainShim` 放行对应路径。
- **网关可观测性与 CORS 补强**：
  - `gateway/server.mjs` 新增 `[req] METHOD /path -> STATUS <ms>ms` 脱敏请求状态日志，并在 `CORS_ALLOW_HEADERS` 与 `OPTIONS` 预检中补齐 `x-client-entrance` 等动态请求头。
- **自测与实机验收**：
  - 新增 `gateway/stage57_lingxi_pdf_selftest.mjs`（7/7 PASS，隔离环境变量 + mock 上游）并加入 `npm run check`（39 步 EXIT=0）；真实 WPS 中 Excel `lingxi` 面板、PDF 左侧「AI 导航」（文档目录 + 关键信息）均返回本地模型结果且 `gateway_model_calls.jsonl` 新增 `ok:true` 行，「⚙ API 设置」入口完整保留。

---

## [未发布] — stage56（2026-12-24）

### 新增 / 改进
- **一键安装单入口**（`scripts/install.cmd` + `scripts/install.ps1`）：
  - 集成 7 步流程：环境预检（PowerShell / Node >=20 / Python+Frida / WPS / 8788 端口，逐项 `[OK]`/`[WARN]`/`[FAIL]` 与修复提示）→ 依赖检查 → `gateway/config.json` 幂等初始化与 `icacls` 仅当前用户权限收紧 → 复用 `hook/start-hook.bat start` 启动网关与门控守护 → 未填 Key 时自动引导打开 `http://127.0.0.1:8788/api/ui/config` → 注册用户级 Startup 快捷方式 `WPS-Local-AI.lnk`（免管理员）→ 运行 `hook/verify-after-upgrade.ps1` 输出 `VERDICT`；支持 `-Uninstall` 一键卸载回退。
- **开机自启与路径解耦**：
  - `scripts/autostart-launcher.ps1` 补齐超时残留 `hook.stop` 清理与 `PYTHONPATH` 注入；`hook/verify-after-upgrade.ps1` 与 `hook/wps_ai_hook.py` 移除硬编码个人路径，自动探测 WPS 安装目录与 Python 环境。
- **公开仓库文档与脱敏**：
  - `README.md` 面向终端用户重排（首屏 30 秒看懂定位、安装、首次配置入口、自检、日常使用、升级核验、卸载、安全与许可证）；新增 `docs/INSTALL.md` 与根目录 `LICENSE`（MIT）；全面清理公开仓库跟踪文件中的个人绝对路径与用户名痕迹。

---

## [未发布] — stage55-B（2026-12-24）

### 新增 / 修复
- **新版原生 WPS AI 面板（`https://lingxi.wps.cn/`「WPS AI 帮你创作」）实机挂载闭环**：
  - 根因定位：带日志复测证实 WPS CEF 在 `https://lingxi.wps.cn/` 下不仅拦截页面 `fetch('http://127.0.0.1:8788/...')`，也直接在客户端侧拦截 `ws://127.0.0.1:8788/api/ui/ws`（`settingsUi=ws-error`，网关零 `[ui-ws]` 入站日志）；同时实测 `frame-src *` 允许嵌入 `http://127.0.0.1:8788/api/ui/config`（`iframe: loaded`）。
  - 方案落地：清理未启用的 `gateway/ui-ws.mjs` 桥与 `settings-overlay.js` WS 传输代码，普通白名单页面保持原样 `fetch`；`gateway/config-ui.html` 新增 `?embed=1` 紧凑嵌入模式、「复制本次结果」卡片及 `postMessage` 状态同步协议；`hook/stage31_network.js` 的 `cspSettingsLoader` 在 `lingxi.wps.cn` / `aippt.wps.cn` 直接挂载 Shadow DOM 顶部蓝色提示条 + 右下角 `📋 复制` / `⚙ API 设置` 按钮 + 浮动同源 `iframe` 弹窗。
  - 白名单补齐：`hook/stage31_network.js` 同步补齐 `kwpsblankgenerate/res/dist/webview.html`（Word）与 `settingsLoader` 的 `karticlewebcloudsummary`（PDF），四端（Word/Excel/PPT/PDF）白名单 20/20 单测通过。
- **实机验证与回归**：
  - WPS Excel 右侧 `https://lingxi.wps.cn/` 面板 V8 probe `settingsUi="mounted"`；顶栏显示 `⚙ API 设置：hy4flash-free[WorkBuddy,WorkBuddyIntl]`，点击右下角 `⚙ API 设置` 弹出设置框，点击「测试连接」返回 `连接成功，获取到 249 个模型 · 46ms`（截图见 `hook/stage55_shots/13_lingxi_panel_open.png`、`14_lingxi_modal_open.png`、`15_lingxi_modal_test.png`）。
  - 回归全绿：`npm run check` EXIT=0；`stage35_config_selftest` 9/9；`stage43_shim_selftest` 7/7；`stage36_mcp_selftest` 6/6；`verify-after-upgrade.ps1` `OK=32 RETEST=0 FAIL=0`；`start-hook.bat status` 0 告警。

---

## [未发布] — stage55（2026-12-24）

### 新增 / 改进
- **移除旧版「DSH AI」Ribbon 加载项**：清理 `%APPDATA%\kingsoft\wps\jsaddons\publish.xml` 中三条 `dsh-local-ai-wps/et/wpp` 登记（备份 `publish.xml.bak-dsh55`）；`addins\` 归档至 `legacy\addins-20261224\`，`/addins/*` 返回 404；`install.bat --with-addins` 标记 deprecated。
- **原生面板 API 设置入口重做**（`gateway/settings-overlay.js`）：面板顶部新增蓝色提示条 `⚙ API 设置：<模型名>`（未配置时橙色提醒 `⚠ 尚未配置本地模型 API — 点此设置`，可关闭），右下角新增蓝色 `⚙ API 设置` 按钮；修复原右上角小按钮与原生标题栏图标重叠、不易发现的问题。
- **注入白名单扩展**（`hook/stage31_network.js`）：新增 `https://lingxi.wps.cn/*`（右侧「WPS AI 帮你创作」面板）与 `https://aippt.wps.cn/*`；连同原有白名单，Word / Excel（ketaitoolbox、ketaidataanalysis、ketaiconditionalformat）/ PPT（kwppcopilot、kwebwppaioutline、kwppaiquoteppt、kaiwpp）/ PDF 面板均有入口。
- **独立设置页** `gateway/config-ui.html`（`GET /api/ui/config`，仅回环）：读取脱敏配置、保存热重载、测试连接、拉取模型列表、复制 MCP 配置、运行状态摘要；`scripts/open-model-settings.cmd` 一键打开。
- 自测：`npm run check` EXIT=0；`stage35_config_selftest` 9/9；`stage43_shim_selftest` 7/7；loader 白名单单测覆盖 lingxi/aippt/Excel/PPT/Word/无关页面。

### 说明
- `publish.xml` 清理后需**重启 WPS** 才会移除旧「DSH AI」标签；本阶段执行时无 WPS 文档窗口，重启后自动生效。
- 旧版「DSH AI」侧边栏已废弃，API 设置统一在原生 WPS AI 面板（顶部提示条 / 右下角按钮）或 `/api/ui/config`。

---

## [未发布] — 文档完善（post-v1.2.5）

### 文档
- 新增 `docs/` 文档集：
  - `docs/README.md` 文档中心与阅读路径
  - `docs/ARCHITECTURE.md` 架构总览（进程模型、四条 AI 链路、权益与加密层）
  - `docs/CONFIGURATION.md` 配置参考（`config.json` 字段、全部环境变量、日志与运行时文件）
  - `docs/GATEWAY_API.md` 网关 API 参考（本地管理 API、OpenAI 兼容端点、WPS 协议路由、curl 示例）
  - `docs/SECURITY.md` 安全与隐私模型
  - `docs/FAQ.md` 常见问题
  - `docs/DEVELOPMENT.md` 开发与自测指南
  - `docs/CHANGELOG.md` 本文件
- `README.md`：标题与版本口径修正为「覆盖 stage42–54」；顶部新增「文档导航」；目录树补充 `docs/` 说明；补充「版本历史」链接。
- `docs/WPS_AI模型接管_方案A_完整文档.md`：版本头 / §0.2 口径同步为 stage42–54。

> 本次仅文档变更，无任何行为代码改动；v1.2.5 冻结快照与 Release 资产 `wps-local-ai-v1.2.5.zip` 保持原样。

---

## [1.2.5] — 2026-12-24

**收尾清理版（stage54 / 42-L）——仅文档口径修正与已知限制补录，零行为代码改动。**

### 文档
- `README.md`：标题/首段 v1.2.5；§一标题修正为 v1.2.5 现状口径；目录树 / 开关总表版本标签同步；已知限制新增第 10 条：parts 聚合摘要 `upload_id=unknown`（`gateway/server.mjs` 行为不变）。
- `docs/WPS_AI模型接管_方案A_完整文档.md`：版本头 v2.6；§6.4 / §9 资产索引同步 v1.2.5。
- `hook/stage53_acceptance.md`：新增 §九「Stage 54 收尾」。
- `package.json`：1.2.4 → 1.2.5（`scripts.check` 38 步不变）。

### 验证
- `npm run check` EXIT=0；14 个隔离自测全部 EXIT=0；`verify-after-upgrade.ps1` `OK=32 RETEST=0 FAIL=0`。
- `gateway/`、`hook/`（除 `stage53_acceptance.md`）、`mcp/`、`scripts/` 与 v1.2.4 逐字节一致。

---

## [1.2.4] — 2026-12-24

**扫描件原生 UI「全文总结」实机闭环（stage53 / 42-K）。**

### 新增
- `/office/v5/ai/ext/file/*` 真实本地上传协议（`gateway/pdf-bridge.mjs`）：
  - `uploads` 登记（`chunk_size=4194304`，4MB）→ `uploads/parts` base64 分片落盘 → `uploads/complete` 拼接 → 本地 OCR 或 JS 提取 → `upload_file_id`；`info` / `uploads/cancel`。
  - complete 后正文进入 `sessions/create → upload_url_batch → PUT /local/pdf-upload/:id → kdocs_pdf_docsummerize` 摘要路径；1 页 2 片 / 2 页 3 片，实机面板摘要命中夹具正文。
  - `DSH_PDF_EXT_UPLOAD=0` 回退旧 degraded 行为。
- `hook/stage53_acceptance.md`、`hook/stage53_diag_report.md`、`gateway/stage53_extfile_upload_selftest.mjs`（6/6）。

### 改进
- `gateway/server.mjs`：`ext/file/uploads/parts` 请求日志按 `upload_id + 60s` 窗口聚合为 1 条摘要（`DSH_PARTS_AGG_WINDOW_MS` 可调）；stage52 遗留 56.36MB / 45,634 行历史日志归档到 `hook/archive/wps_requests.oversize-20261224.log`。
- `package.json`：1.2.4；`npm run check` 38 步。

### 已知小项
- parts 聚合摘要 `upload_id` 记为 `unknown`（日志器不解密 AESGCM body；统计不受影响）。
- ext complete 后客户端仍按官方路径重传一次（`PUT /local/pdf-upload`，二次 OCR ~1.7s），结果一致。

---

## [1.2.3] — 2026-12-24

**扫描件卡点定论与路径断言（stage52 / 42-J）。**

### 新增
- `gateway/stage52_docsummerize_ocr_selftest.mjs`：`kdocs_pdf_docsummerize` 真实路径断言 4/4（扫描 PDF 上传 OCR / OCR 正文进入本地模型 prompt / 模型调用证据行 / `DSH_PDF_LOCAL_OCR=0` 降级对照）。
- `hook/stage24_rewrite.js`（仅 `DSH_ENT_DIAG2=1`）：QtPost 探针新增 `/privilege_auth/v2/can_use` body 只读字段解析（QtCanUse，白名单字段、脱敏、最多 12 次）。

### 结论
- `kpdfaisearch.dll` 的 `can_use` 为 `wps_pdf_smartsearch` 背景调用（不改白名单）；`wps_pdf_docsummerize` 的 `can_use` 由 `kcopilotentrylite.dll` 发起并经 P0 改写放行。
- 定位扫描件原生 UI 的新卡点：`/office/v5/ai/ext/file/uploads` 分片循环（v1.2.4 解决）。
- `package.json`：1.2.3；`npm run check` 37 步。

---

## [1.2.2] — 2026-12-23

**扫描件本地离线 OCR 与网关日志落盘（stage50 / 42-H1·H2；stage51 文档收口）。**

### 新增
- `gateway/extract-winocr.ps1`：独立本地 OCR 脚本（Windows.Media.Ocr 离线识别 + 2× 预放大、3200 长边钳制、zh-Hans-CN / en-US 探针、单行 JSON 输出；纯 ASCII）。
- `gateway/pdf-bridge.mjs`：local-upload 接入扫描件 OCR——图片直跑脚本；扫描 PDF 经便携 PyMuPDF 逐页栅格化再 OCR（总预算 20s、默认前 6 页、12000 字符封顶、超时/超页 `truncated:true`、`DSH_PDF_LOCAL_OCR=0` 回退）；新增 OCR 审计日志 `hook/pdf_ocr.log`（只记字段，不落全文）。
- `gateway/server.mjs`：`DSH_GATEWAY_LOG`（默认 `hook/gateway.log`）镜像控制台日志并脱敏。
- `gateway/stage50_ocr_selftest.mjs`（5/5）、`gateway/stage50_gatewaylog_selftest.mjs`。
- `hook/verify-after-upgrade.ps1` 新增 `ep.upload_url_batch` 与 `gw.ocr-script` 两项（SUMMARY 30 → 32）。

### 已知限制
- OCR 误字率随扫描质量下降（倾斜 / 低对比 / 手写显著升高）；OCR 正文仅供本地模型摘要参考。
- `package.json`：1.2.2；`npm run check` 36 步。

---

## [1.2.1] — 2026-12-23

**Excel「AI 条件格式」客户端渲染闭环（stage49 / 42-G）。**

### 修复
- `gateway/et-bridge.mjs`：条件格式响应改为**纯 JS** `function Macro(){...}`（去掉 Markdown 围栏与尾部 `Macro();`），修复 `ketaiconditionalformat.dll` 整体 `eval` 非法 JS（`vcall ret=0`）导致规则从未落表的问题。
- 确定性回退脚本颜色修正为 BGR 语义（红底 `255` / 白字 `16777215`）。

### 新增
- `gateway/stage49_condfmt_selftest.mjs`（5/5）、`hook/stage49_dis.py`（只读静态分析）、`hook/stage49_ui.py`（实机 Win32 驱动）、`hook/stage49_acceptance.md`、`hook/stage49_diag_report.md`。

### 验证
- 实机：`vcall ret=1` → COM `FormatConditions.Count=1`、`AppliesTo=$A$1:$A$10`、`Interior.Color=255`，A6:A10 标红。
- `package.json`：1.2.1；`npm run check` 34 步。

---

## [1.2.0] — 2026-12-22

**权益桩 + Excel 加密信道 + PDF 本地全文总结，全量回归与发布冻结（stage42–48）。**

### 新增
- `gateway/entitlement-stub.mjs`（stage42/43）：统一权益桩——放行 `/privilege_auth/v2/can_use`（`reason_code=1001`）、`/vas_user_credit/*`、`/office/v5/ai/ingress/privilege/*`、`function_list`（模板兜底 `gateway/stage42_template/entry_cfg_687822.json`）；`DSH_ENTITLEMENT_STUB=0` 可关。
- `gateway/v2-crypto.mjs`（stage47）：`/api/v2/*` AES-256-CBC 透明加解密（固定 Key/IV，`Content-MD5`）；`DSH_V2_CRYPTO=0` 可关。
- `gateway/ai-encryption.mjs`（stage47 修复）：原生 V5 SPKI RSA 公钥 + 24 字节 UTF-8 `nonce` 的 AESGCM IV；V5 响应单行紧凑 JSON（消除 60003）。
- `gateway/pdf-bridge.mjs` + `server.mjs`（stage47）：PDF 本地上传会话 `upload_url_batch` + `PUT /local/pdf-upload/:id` + 纯 JS PDF 文本提取 + `kdocs_pdf_docsummerize` 本地模型摘要。
- `hook/gateway_model_calls.jsonl` 脱敏模型调用日志 + `shouldLog` 精细白名单（stage46）。
- `hook/stage24_rewrite.js`（stage45）：P0 对 `kcopilotentrylite.dll` 的 `personalaibus` 调用做本地改写（`DSH_ENT_REWRITE=0` / `--no-ent-rewrite` 可回退）；其余模块 `[P0 ent-passthru]` 零污染。
- 挂接目标扩展至 `wps.exe` / `et.exe` / `wpspdf.exe` / `wpp.exe`（stage44）；`pdfMainShim` / `etEntShim` 扩展（stage43）。
- 自测：`stage42_entitlement_selftest` 5/5、`stage43_shim_selftest` 7/7、`stage46_logging_selftest` 4/4、`stage46_pdf_local_selftest` 2/2、`stage47_v2_crypto_selftest` 4/4。

### 验证
- Excel「AI 写公式」实机闭环：输出 `=SUM(A1:A10)` 并求值 `550`。
- PDF「全文总结」「划选解释」默认模式实机闭环（stage48）。
- `package.json`：1.2.0；`npm run check` 33 步。

---

## [1.1.0] — 2026-12-21

**四件套接管 + 门控待机 + 设置浮层 + 独立 MCP v0.2.0 + 便携安装（stage34–41，含 v1.1.1 补丁）。**

### 新增
- **WPS 门控待机**（stage34）：无 WPS 进程时 watchdog 进入 `idle-no-wps` 待机（不拉起 runner，网关保活供 MCP）；runner 连续无 WPS ≥60s 优雅退出；WPS 启动后自动切回 `active`。
- **配置热重载 + 原生设置浮层**（stage35）：`gateway/settings-overlay.js` + `/api/config`、`/api/config/test`、`/api/ui/settings-overlay.js`；原生 WPS AI 面板右上角 `⚙ 本地模型` 浮层，原子落盘热重载、零明文密钥返回、一键复制 MCP 配置。
- **独立 MCP Server v0.2.0**（stage36）：`mcp/wps-ai-mcp.mjs`，零依赖 stdio JSON-RPC 2.0，15 个工具（配置/模型/状态 + 对话 + Word/Excel/PPT/PDF 文档操作），离线友好提示；自测 6/6。
- **便携一键安装与卸载**（stage37）：`install.bat` → `scripts/setup-portable.ps1`；优先便携 `runtime/`，缺 Python/Frida 自动降级 Gateway + MCP 模式，用户级 Startup 快捷方式零管理员权限；`install.bat uninstall` 零 `taskkill` 优雅卸载。
- **四件套接管**（stage38–40）：`gateway/et-bridge.mjs`（Excel）、`gateway/wpp-bridge.mjs`（PPT，实机「AI 检查校对」闭环）、`gateway/pdf-bridge.mjs`（PDF 伴读/总结/划词翻译/校对）；`stage31_network.js` 增量挂载 `wppMainShim`、`pdfMainShim` 与设置浮层白名单。
- **v1.1.1 补丁**：watchdog 防 PID 复用（`Win32_Process` 命令行校验）；待机态一致性告警降级；`GET /api/last-reply` + 浮层 / 胶囊条一键「复制」（缓解 #8）。

### 验证
- `verify-after-upgrade.ps1` `OK=30 RETEST=0 FAIL=0`；静态 / ASCII / 8 个隔离回归套件 100% PASS。
- `package.json`：1.1.0。

---

## [1.0.0] — 2026-12-20

**首个发布：网关 + Word「帮我写」+ 历史会话 + MCP v0.1.x + 自检收敛 / watchdog 自愈（stage24–33）。**

### 核心能力
- 本地网关 `gateway/server.mjs`（零 npm 依赖，`127.0.0.1:8788`）：Word「帮我写」cowork WebSocket 协议 + 原生 `WpsBlankDraft.onAIReply / onAIReplyFinished` 写入。
- 历史会话侧栏：`/office/v5/ai/sessions/*` + `encryption/info`，经 `stage31_network.js` 主世界 shim 直达网关。
- P0 域名改写 `aiapichatserver` / `aiapichatserverv5`（白名单、非白名单零接触）；P1 写入钩子；P2 宿主层待命。
- 自检按存活进程收敛（`selfcheck.pids == attachedWps == 存活 wps`，`stalePids` FIFO 上限 50）；runner / watchdog 互为守护（心跳 >60s 告警）；`verify-after-upgrade.ps1` 三态升级报告。
- 已知限制：① #8 复制（宿主限制）；② 停止生成时宿主丢弃未完成草稿（DIAG13 定论，不可拦截）；③ P2 hits=0。
- `package.json`：1.0.0。

---

## 版本兼容性

| 项目 | 要求 |
|---|---|
| WPS Office | **12.1.0.30323 个人版 x64**（RVA / 导出名 / 固定 AES Key/IV 均绑定该版本） |
| Node.js | ≥ 20（推荐便携 `runtime\node.exe` v24.22.1） |
| Python + Frida（仅原生面板 Hook 需要） | Python 3.12.14 + Frida 17.32.1（便携 `runtime\python` + `runtime\python312`）；缺失时自动降级为 Gateway + MCP 模式 |
| .NET Framework | 4.x（OfficeHelper 用系统 `csc.exe` 按需编译） |
| 操作系统 | Windows x64（10 / 11） |
| OCR（扫描件） | Windows 10/11 自带 `Windows.Media.Ocr` 语言包（简体中文 / 英文） |
