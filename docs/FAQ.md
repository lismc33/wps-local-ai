# 常见问题（FAQ）

> 更多排障条目见 [../README.md](../README.md)「四、故障排查」；配置细节见 [CONFIGURATION.md](CONFIGURATION.md)。

## 安装与运行

**Q1. 支持哪些 WPS 版本？WPS 升级后还能用吗？**
实测基线是 **WPS Office 12.1.0.30323 个人版 x64**。P0/P1 的 RVA、导出名、`/api/v2/*` 固定 AES Key/IV 都绑定该版本。WPS 升级后先运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

输出 `OK / RETEST / FAIL` 三态报告：`OK` 无需操作；`RETEST` 按提示重跑对应探针（`stage23_foff2rva.py`、`stage31_cef_static.py`）或打开文档让实时自检确认；`FAIL` 先 `start-hook.bat stop`，重定位后再 `start`，期间 AI 自动回退官方云。

**Q2. 需要管理员权限吗？会改 WPS 安装目录吗？**
不需要管理员权限，也不修改 `<WPS_INSTALL_DIR>` 下任何文件、hosts、证书、系统代理；不注册 `schtasks`。开机自启仅在用户 Startup 目录创建快捷方式（安装时可选）。

**Q3. 为什么需要 Python / Frida？没有会怎样？**
原生 WPS 面板 Hook 依赖 Frida 注入 `wps/et/wpp/wpspdf` 进程。没有 Python 或 Frida 时，`install.bat` 与 `start-hook.bat start` **不会报错中断**，而是自动降级为 **Gateway + MCP 模式**：WPS 原生面板保持官方行为，外部 Agent 仍可通过 MCP 使用文档操作与本地模型（`api_chat` 等）。

**Q4. 怎么确认安装成功、本地模型真的被调用了？**

```bat
hook\start-hook.bat status
curl http://127.0.0.1:8788/api/health
```

- 状态里 gateway UP、watchdog 心跳正常、无黄色告警；
- 打开 WPS AI 主面板，底部状态栏区域出现统一底栏（左侧模型状态点 + 右侧 `📋 复制` 与蓝色 `⚙ API 设置` 按钮），顶部无遮挡条；
- 触发一次生成后查看 `hook\gateway_model_calls.jsonl`，应出现 `{path, model, ms, ok:true, replyLen}` 新行；
- `hook\wps_requests.jsonl` 能看到对应请求（头部脱敏）。

**Q4b. 顶部「DSH AI」标签去哪了？API 设置到底在哪？**
「DSH AI」是旧版加载项（`publish.xml` + `addins\` 的 Ribbon 侧边栏），自 stage55 起已移除并归档，旧侧边栏从未提供 API 设置。自 stage58 起，所有 WebView 顶部蓝色提示条也已移除，入口统一收拢为 3 个不遮挡的位置（任一即可）：
1. **WPS 原生 AI 主面板底部状态栏**（含右侧「WPS AI 帮你创作」`lingxi.wps.cn`、Word / Excel / PPT / PDF 原生 AI 主面板）：固定在 WebView 底部 32px 安全区右侧的 `⚙ API 设置` 按钮（未配置时呈橙色提醒，支持 `‹` 收起；`lingxi.wps.cn` / `aippt.wps.cn` 通过回环 `iframe` `/api/ui/config?embed=1` 绕过严格 CSP）。为避免遮挡内容与原生底部按钮，浮动小窗口/弹窗（如 Word「AI 全文总结」、Excel「AI 表格助手」浮窗）以及原生 Qt 弹窗（如 Word「AI 校对」窗口）会自动隐藏/不显示该入口，请在主面板底栏或独立设置页打开。
2. **独立设置页**：浏览器打开 `http://127.0.0.1:8788/api/ui/config`，或运行 `scripts\open-model-settings.cmd`（网关未启动时会提示先 `hook\start-hook.bat start`）。
3. **命令行 / MCP**：`POST /api/config`、编辑 `gateway/config.json` 后重启网关，或 MCP 工具 `wps_ai_settings(action="update", ...)`。

**Q5. 端口 8788 被占用怎么办？**
改 `gateway/config.json` 的 `port`（或用环境变量 `GATEWAY_PORT` 临时覆盖），同时确保 `stage24_rewrite.js` 的改写目标端口与之一致（默认 8788）。普通用户场景建议保持默认。

**Q6. 如何开机自启？**
重新运行 `install.bat` 并在询问时选择创建用户级 Startup 快捷方式 `WPS-Local-AI.lnk`（调用 `scripts\autostart-launcher.ps1`）。删除该快捷方式即可取消自启。

**Q7. 支持 macOS / Linux 吗？**
不支持。项目依赖 Windows 进程注入、Windows COM（OfficeHelper）、`Windows.Media.Ocr` 与 PowerShell 脚本。

## 模型配置

**Q8. 支持哪些模型服务？**
任何 **OpenAI 兼容** `/chat/completions` 与 `/models` 接口：Ollama、LM Studio、vLLM、llama.cpp server、以及各类云端 OpenAI 兼容 API。`baseUrl` 以 `/v1` 结尾（如 `http://127.0.0.1:11434/v1`）。`provider: "echo"` 是内置测试桩，不调用上游。

**Q9. 怎么改模型配置？**
推荐在 WPS 原生 AI 主面板底部状态栏的蓝色 `⚙ API 设置` 按钮里修改（Word / Excel / PPT / PDF 主面板与 `lingxi.wps.cn` 位置样式一致），可测试连接、拉取模型列表、保存并立即生效；也可以打开独立设置页 `http://127.0.0.1:8788/api/ui/config`（或运行 `scripts\open-model-settings.cmd`），或用 `POST /api/config`、直接编辑 `gateway/config.json` 后重启网关。热重载无需重启 WPS。

**Q10. 模型回答很慢 / 超时？**
确认上游服务本身可用（`POST /api/config/test` 看 `latencyMs`）；本机小模型建议先测 `GET /v1/chat/completions`；OCR 扫描件总预算 20s、默认前 6 页，可用 `DSH_PDF_OCR_TIMEOUT_MS` / `DSH_PDF_OCR_MAX_PAGES` 调整。

**Q11. 模型返回的不是 JSON，会坏吗？**
不会。`gateway/model-client.mjs` 会剥离 Markdown 围栏并尝试提取 JSON（`{reply, ops, save}`）；解析失败时把整段文本作为 `reply` 返回，`ops` 为空。

**Q12. 面板历史会话和官方云的历史会混在一起吗？**
不会。默认历史会话存储在本机 `.cache/ai-sessions.json`（`history-store.mjs`）；只有显式设置 `DSH_HISTORY_PASSTHROUGH=1` 才会透传官方。

## 能力与限制

**Q13. 为什么 Word 点「停止」后已生成的内容会丢？**
这是 WPS 宿主行为：点「停止」→ 原生「停止确认」→ 点「继续停止」后约 0.6s，宿主在原生层撤销未完成草稿，不经过任何 JS 回调。已实测不可拦截（见 README 已知限制 ②）。建议等生成完成；`native-stream` 为实验模式，默认保持 `native`。

**Q14. Excel 写公式 / 条件格式仍弹「开通大会员」？**
检查 `hook\wps_requests.jsonl` 是否有 `/privilege_auth/v2/can_use`，`hook\stage24_rewrite_*.log` 是否有 `[ENT DIAG]` 与 `etEntShim`；确认 `DSH_ENTITLEMENT_STUB` 与 `DSH_ENT_REWRITE` 未被设为 `0`。需要对照官方行为时再分别关闭这两个开关。

**Q15. Excel 条件格式没有落表？**
v1.2.1 起已修复：网关返回纯 JS `function Macro(){...}`（无围栏、无尾部调用），颜色为 BGR 语义。若仍失败，看 `DSH_ENT_DIAG2=1` 时 `vcall ret` 是否为 1；`ketaiconditionalformat.dll` 的 RVA 绑定 12.1.0.30323，升级后需用 `hook\stage49_dis.py` 重新定位。

**Q16. PDF 扫描件「全文总结」显示「服务器异常」或无摘要？**
确认 `DSH_PDF_EXT_UPLOAD` 与 `DSH_PDF_LOCAL_OCR` 未被设为 `0`；看 `hook\pdf_ocr.log` 是否出现 `kind:"ext-upload"` 行以及 `byOcr/textLen`；确认 `stage31_network.js` 含 `karticlewebcloudsummary` 白名单。OCR 依赖系统 `Windows.Media.Ocr` 语言包（简体中文 / 英文）。

**Q17. 扫描件 OCR 结果有错字？**
正常。OCR 使用系统离线引擎 + 2× 预放大，低质量扫描件（倾斜 / 低对比 / 手写）误字率会显著升高；OCR 正文仅供本地模型摘要参考，不会落盘全文。

**Q18. 为什么 `hook\wps_requests.jsonl` 里 parts 聚合行的 `upload_id` 是 `unknown`？**
日志聚合器不解密 AESGCM 加密的 parts body，只按时间窗统计条数与字节数；不影响业务与 `parts_count/bytes_total` 统计。属已知小项（README 已知限制 10）。

**Q18b. Word「审阅 → 校对 → AI 校对 / 公文校对 / 英文校对」还会弹「权益提示：WPS校对为会员功能」吗？**
stage59-B 起已彻底打通：点「AI 校对 / 公文校对 / 英文校对」及「开始修改 / 修正」均不再弹权益提示，直接由本地模型生成真实校对建议并可逐条写入文档。实现上由 `hook/stage24_rewrite.js` 仅对 `kproofreadcmd.dll` 做进程内最小放行（`hasDocCheckPrivilege` `0xc3610`、`isTrialPayModel` `0xc7360`、`decryptData` `0xa18b0` 及 `vaf` 域限定改写），网关 `gateway/proofread-bridge.mjs` 完整桥接 `/doc-inspect/api/v2/proofread/*`（gzip + Base64 UTF-8 + SSE `ping` 保活）及 `text/correct` / `completions/correct`。排查时看 `hook\stage24_rewrite_<pid>.log` 中 `[P0 PROOFREAD-TIANCE]` / `[P0 PROOFREAD-ENT]` / `[P0 ENT REWRITE] vaf` 行，以及 `hook\gateway.log` 中 `[proofread-bridge]` 与 `hook\gateway_model_calls.jsonl` 里的 `ok:true` 记录。

**Q18c. Word「WPS AI → 全文总结」只返回空白提示模板（要求粘贴正文）怎么办？**
stage60 起已修复：WPS 原生侧会通过 `/office/v5/ai/ext/file/uploads → parts → complete` 上传当前 `.docx` 全文，网关 `gateway/pdf-bridge.mjs` 现内置纯 Node.js 的 OOXML 正文解析（提取 `word/document.xml` 全部段落与表格），自动关联 `session_info.refs[].file.file_id` 并将全文交给本地模型以 6 段结构输出中文摘要（超长文档自动按段落分段 map-reduce 提炼再合并，可通过 `DSH_SUMMARIZE_SINGLE_PASS_CHARS` / `DSH_SUMMARIZE_CHUNK_CHARS` 调整阈值）；同时 `gateway/model-client.mjs` 支持 `rawText` 纯文本模式，避免文档中出现 JSON 配置片段时总结被误截断。排查时查看 `hook\gateway.log` 中 `[pdf-bridge] ext-file complete ok ... textLen=` 与 `[pdf-bridge] summarize ok ... docLen=`。

**Q18d. Word/PDF「文档问答」与 Excel「AI 表格助手 / 快速问答 / AI 数据分析 / 深度思考」怎么用？**
stage63 起已全部打通本地模型：
- **Word / PDF 文档问答**：点击 `WPS AI -> 文档问答` 后直接在右侧面板输入针对当前文档的具体问题（支持多轮上下文追问），网关自动按时间戳关联最近上传的当前文档正文（不会混入之前切换过的旧文档/旧表格）。
- **Excel AI 表格助手 / 快速问答 / 深度思考**：点击 `AI 表格助手` 或 `快速问答`，可选开启浮窗内的「深度思考」开关，发送自然语言汇总/统计问题（如「汇总各区域销售额，哪个部门销售额最高？」），浮窗内直接展示本地模型回答卡片（带模型名、`快速问答`/`深度思考` 徽标与复制/重试按钮），不再停在等待态；显式要求「写公式」时仍自动分流至公式生成链路。
- **Excel AI 数据分析**：点击 `AI 数据分析` 后在右侧面板发送分析问题，网关自动注入当前工作表结构与数据并输出排名、占比与公式建议。
- 已知细节：Word Ribbon 顶部的「深度思考」按钮为原生 Qt 开关，暂未同步状态到右侧 `lingxi` WebView DOM；若需深度思考提示词，请在 Excel 表格助手浮窗或 WebView 内切换深度思考开关。

**Q18e. Word/PDF「AI 文档脑图」、PPT「演讲备注」和 Excel「AI 函数 / 中英互译 / AI 填充 / AI 分列 / 批量生成」支持情况如何？**
stage64 起已打通本地模型桥接：
- **Word / PDF「AI 文档脑图」**：点击 `WPS AI -> AI 文档脑图` →「立即生成」，由本地网关 `/api/mindmap/generate` 读取当前 `.docx`/`.pdf` 正文（PDF 经本地 PyMuPDF 提取）并在面板内渲染多级 SVG 思维导图。
- **PPT「演讲备注」**：点击 `WPS AI -> 演讲备注` 生成当前页中文讲稿，点击「插入到备注」可直接写回幻灯片底部备注区，无会员档位拦截。
- **Excel「AI 函数 / 中英互译 / AI 填充」**：单元格直接输入 `=WPSAI(B4,"提取前两个字")`、`=WPSAI.TRANSLATE(H4,"中文")` 或选中示例区域点击「AI 填充」→「保留 限免」，均由本地模型计算并直接写回单元格。
- **Excel「AI 分列」与「批量生成」（部分支持）**：AI 分列全加密协议已返回 200 与本地模型结果，但 WPS 闭源 `etmain.dll` Qt 预览控件不渲染预览结果，建议改用 WPS 原生「自动分列/自定义分列」或 `=WPSAI()`；批量生成在浮窗输出本地模型文本卡片（原生多格直写未开放），批量写回单元格请使用 `=WPSAI()` 公式下拉或「AI 填充」。

**Q18f. Excel「批量生成」如何自动填入选区 / 如何撤销 / 为什么只写我选中的范围？**
stage66-D 起，Excel「批量生成」已升级为选区感知 + 严格选区落表体验：
- **为什么只写我选中的范围**：发送指令前，浮窗会自动调用本地只读接口 `GET /api/et/selection` 读取当前 WPS Excel 选区（例如 `J2:J9`，8 行 1 列）及左侧相邻参考列，把行数/列数写进强约束 JSON 提示词；落表时 `POST /api/et/write-selection` 使用 `mode=selection&strict=true`，严格按当前选区尺寸写入，绝不因模型输出多列而向右溢出到 K 列。若模型返回行数偏多，会按选区行数截断并提示；若行数不足则直接报错不写。
- **如何自动填入空选区（以及如何关闭）**：当所选区域为空（`isEmpty=true`）且生成行数与选区一致时，卡片展示「行号 / 列 / 将写入值」三列内联预览并在 800ms 后自动填入，随后显示「已自动填入 J2:J9（8 格）· 撤销」。若不希望自动写入，可随时取消卡片上的「自动填入空选区」勾选（保存在浏览器 `localStorage`，下次生效），改由手动点「全部接受」或「写入选区」触发。
- **非空选区保护**：若选区已有内容，系统不会自动写入；点击「全部接受」后会弹出二次覆盖确认，避免误覆盖已有数据。
- **如何撤销**：自动填入或确认写入后，点击卡片上的「撤销」按钮（调用 `POST /api/et/undo`）即可恢复；网关优先尝试 WPS 原生 `Application.Undo`，若宿主不支持则自动按写前保存的单元格快照（`snapshot`）原值回写。

**Q19. 消息「复制」按钮在哪？**
cowork 模式宿主没有原生复制入口（#8）。已通过主面板底部状态栏的 `📋 复制` 按钮（与 `⚙ API 设置` 同一组，位于 32px 底部安全区，不遮挡原生按钮）及 `⚙ API 设置` 浮层内的「复制本次结果」按钮（`GET /api/last-reply`）缓解。

**Q19b. 右侧 lingxi 面板提示「网络异常，请检查网络后重试」或「模型调用失败：fetch failed」怎么办？**
这类提示分两种情况：
- **本地模型上游离线（最常见）**：本机模型代理（如 Agent2API，默认 `http://127.0.0.1:3065`）未启动或上游账号失效时，网关调用上游会报 `fetch failed`，浮窗/卡片显示「网络异常」。自检命令：`POST http://127.0.0.1:8788/api/config/test`（返回 `ok:true` + 模型数即上游在线）；再核对 `gateway\config.json` 的 `model.baseUrl/apiKey/name` 与代理实际监听端口一致。恢复代理后无需重启网关，直接重试即可。
- **上游返回错误**：看 `hook\gateway_model_calls.jsonl` 尾部 `ok:false` 行与 `hook\gateway.log` 尾部错误摘要；`degraded:true` 表示网关降级响应。
- 排查顺序：代理进程在线 → `config/test` 自检 → `config.json` 指向 → `gateway_model_calls.jsonl` 错误详情。

**Q19c. stage65 全量回归命令清单（验收/升级后跑一遍）？**
```bat
npm run check
node gateway\stage35_config_selftest.mjs      & rem 9/9
node gateway\stage43_shim_selftest.mjs        & rem 7/7
node gateway\stage57_lingxi_pdf_selftest.mjs  & rem 7/7
node gateway\stage59_proofread_selftest.mjs   & rem 7/7
node gateway\stage59b_proofread_selftest.mjs  & rem 4/4
node gateway\stage60_word_summary_selftest.mjs& rem 4/4
node gateway\stage62_fix_selftest.mjs         & rem 4/4
node gateway\stage63_qa_et_selftest.mjs       & rem 4/4
node gateway\stage64_tools_selftest.mjs       & rem 7/7
node gateway\stage65_md_render_selftest.mjs   & rem 8 组断言
node gateway\stage42_entitlement_selftest.mjs & rem 5/5
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
hook\start-hook.bat status                     & rem 0 告警 + consistency OK
```

**Q19d. lingxi 本地卡片支持哪些 Markdown？残留的橙色 ⓘ / 原生「重试」还会出现吗？**
stage65 起本地卡片按轻量 Markdown 渲染：`**粗体**`、`#` 标题、`| 表格 |`（含表头）、```` ``` ```` 代码块、有序/无序列表、`>` 引用、行内代码，并自动解码 `&nbsp;` 等实体；渲染前先 HTML 转义防 XSS，解析失败回退纯文本（复制按钮复制的仍是原始文本）。原生错误行（橙色 ⓘ / 原生「重试」）会被卡片就近清扫并周期性清理历史残留；Word 端已实机验证完全清除，Excel 面板因 DOM 层级差异可能残留一处（后续按面板结构定制）。

## 安全与隐私

**Q20. 我的文档内容会离开本机吗？**
只会发送到**你自己配置的模型上游**（`modelProfiles.api.baseUrl`）。网关、OCR、历史会话都在本机；项目不采集遥测。若使用官方加载项桥 / 灵犀通道，请求会发往 WPS 官方服务（与官方 AI 行为一致）。

**Q21. 网关为什么没有鉴权？**
它只监听 `127.0.0.1`，信任边界是本机当前用户。不要改 `host` 为 `0.0.0.0`；多用户共享主机时不要保留网关常驻。详见 [SECURITY.md](SECURITY.md)。

**Q22. 为什么环境变量都叫 `DSH_*`？**
项目曾名 `dsh-wps-local-ai`，`DSH_*` 已成为运行时契约名（脚本、自测、文档都依赖），因此保留；项目名、仓库名、窗口标题、快捷方式名已统一为 `wps-local-ai`。

**Q23. 卸载后如何恢复官方 AI？**

```bat
install.bat uninstall
```

优雅停止 hook / watchdog / 网关并清理快捷方式（保留 `config.json`）；之后 WPS 自动走官方云 AI，本机无残留改动。

**Q24. 如何备份 / 迁移配置？**
备份 `gateway/config.json`（含密钥，注意保管）即可；其余运行时文件（`.cache/`、日志、`hook/*.pid`、`hook/selfcheck.json`）都是可再生的。换机时需重新运行 `install.bat` 并确认 WPS 版本一致。

## MCP 与外部 Agent

**Q25. 原生面板和 MCP 是什么关系？**
共用同一个网关（`127.0.0.1:8788`）与同一份模型配置（`modelProfiles.api`）。原生面板走 WPS 协议链路；MCP 是给外部 Agent 的独立 stdio 工具集（15 个工具），可以只启网关而不装 Hook。

**Q26. 如何在 WorkBuddy / DSH / Cursor / Claude Desktop 中注册？**
见 [../mcp/README.md](../mcp/README.md) §三。最小配置：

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

**Q27. MCP 返回「网关未启动」？**
先运行 `hook\start-hook.bat start` 或 `runtime\node.exe gateway\server.mjs`；MCP 进程本身不会崩溃，网关恢复后重试即可。

**Q28. 外部 Agent 能直接改文档吗？**
可以，通过 `wps_doc_write` / `wps_sheet_ops` / `wps_ppt_ops`（封装 OfficeHelper，COM 操作当前打开的文档）或 `api_chat`（模型返回 `ops` 且 `allowWrite=true`）。注意 MCP 的文档操作只针对**当前已打开**的文档。

## 日志与诊断

**Q29. 日志都在哪？**
`hook\gateway.log`（网关）、`hook\wps_requests.jsonl`（WPS 请求）、`hook\gateway_model_calls.jsonl`（模型调用）、`hook\pdf_ocr.log`（OCR）、`hook\cowork_ws.jsonl`（cowork 帧）、`hook\stage24_rewrite_<pid>.log`（Hook 注入）、`hook\hook_runner.*.log` / `hook_watchdog.log`。字段说明见 [CONFIGURATION.md](CONFIGURATION.md) §3.2。

**Q30. 想采集权益 / 加密 / 上传的诊断数据？**
带 `DSH_ENT_DIAG=1`、`DSH_ENT_DIAG2=1` 启动（只读探针，不改返回值），日志在 `hook\stage24_rewrite_<pid>.log`。排查完请关闭；常态运行不要开。

**Q31. Word「深度思考」与 Excel「批量生成 → 写入选区」如何使用？**
- **Word 深度思考（W-19）**：开启后右侧 lingxi 面板会在请求 `/api/lingxi/local-chat` 时携带 `deepThink: true`，并在本地回答卡片顶部显示「深度思考」徽标；若需通过接口同步状态，可调用 `POST http://127.0.0.1:8788/api/wps/deep-think/set`（`{"word":true/false}`），状态有效窗为 6 小时。
- **Excel 批量生成写入选区（E-06）**：在 Excel 中先选中目标单元格区域（如 `J2:J9`），打开「WPS AI → 批量生成」输入需求；本地回复卡片生成后点击卡片底部「写入选区(N)」按钮即可通过本地 COM 写入当前选区。若选区已有内容，卡片会提示非空单元格数量并给出「确认覆盖」按钮；写回后可直接按 `Ctrl+Z` 撤销。若提示 COM 不可用或无选区，请先点击表格确认有活动选区再重试。
