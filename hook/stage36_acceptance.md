# Stage 36 验收记录 — Step 3：独立 MCP 产品化与文档操作完备化

- 日期：2026-12-21
- 目标：将 `mcp\wps-ai-mcp.mjs` 升级至 `v0.2.0`（零依赖 stdio JSON-RPC 2.0），补全配置/模型与高频 Word/Excel/PPT/PDF 文档操作工具，加固网关离线体验与参数校验，并完成全隔离端到端及真机文档操作自测。

---

## 一、改动与新增文件清单

| 文件 | 变更类型 | 核心内容 |
|---|---|---|
| `mcp\wps-ai-mcp.mjs` | 修改 | 升级至 `v0.2.0`；保持零 npm 依赖与 `stdout` 纯净；保留原 8 个工具并新增 7 个一等工具（共 15 个）；新增 `formatGatewayError` 离线/超时友好提示、`scrubSecret` 明文 Key 二次防泄漏、`normalizeApp` 应用映射与参数校验 |
| `mcp\stage36_mcp_selftest.mjs` | 新增 | 全隔离端到端 MCP 自测脚本（临时 `DSH_GATEWAY_CONFIG` + 临时网关端口 + Mock 上游 + 空端口离线测试 + 静默临时 Word 文档读写/替换/导出 PDF 闭环） |
| `mcp\README.md` | 修改 | 全面更新 v0.2.0 协议与安全边界、15 工具完整说明与 `OfficeHelper` 映射、推荐便携 `runtime\node.exe` 配置及新自测命令 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 修改 | 同步 §3.8 MCP v0.2.0 15 工具清单；§7.3 标明已完成（stage36） |
| `README.md` | 修改 | 同步 MCP v0.2.0 工具能力边界与目录索引 |
| `hook\stage36_acceptance.md` | 新增 | 本验收记录 |

> 注：经排查 `gateway\helper\OfficeHelper.cs`（L1101-L1144 `SaveAs` / `Save`），`OfficeHelper` 已完整实现 Word `ExportAsFixedFormat(path, 17)`、Excel `ExportAsFixedFormat(0, path)` 与 PPT `SaveAs(path, 32)` 的 PDF 导出能力，因此本次直接复用 `save` 命令，无需改动 `OfficeHelper.cs`。

---

## 二、MCP 工具清单与 `OfficeHelper` 命令映射

| 工具名 | 类别 | 后端映射 |
|---|---|---|
| `wps_ai_status` | 状态 | `GET /api/health`, `/api/models`, `/api/diag`, `/api/ai-bridge/status`, `/api/hook-status`（新增 `standby`/`mode` 透出） |
| `wps_ai_settings` | 配置（新增） | `action=get` → `GET /api/config`；`update` → `POST /api/config`；`test` → `POST /api/config/test`（全程不回显明文 `apiKey`） |
| `wps_ai_models` | 模型（新增） | `GET /api/models`；`fetchUpstream=true` 时联动 `POST /api/config/test` |
| `wps_ai_chat` | 对话（保留） | `POST /api/ai-bridge/chat` |
| `lingxi_chat` | 灵犀（保留） | `POST /api/lingxi/chat` |
| `lingxi_models` | 灵犀（保留） | `GET /api/lingxi/models` |
| `lingxi_balance` | 灵犀（保留） | `GET /api/lingxi/balance` |
| `api_chat` | 对话（保留） | `POST /api/chat`（SSE） |
| `wps_doc_status` | 文档（保留） | `GET /api/status` → `OfficeHelper: status` |
| `wps_doc_read` | 文档（新增） | `POST /api/office` → `OfficeHelper: read`（`WordRead` / `ExcelRead` / `PptRead`，支持 `from`/`count`/`table`/`sheet`/`range`/`slide`/`full`） |
| `wps_doc_write` | 文档（新增） | `POST /api/office` → `OfficeHelper: edit`（`WordOp`: `insert_paragraphs` / `replace_text`）+ 可选 `save` |
| `wps_sheet_ops` | 表格（新增） | `POST /api/office` → `OfficeHelper: read` / `edit`（`ExcelOp`: `write_range` / `add_sheet` / `rename_sheet` / `delete_sheet` / `insert_rows` / `delete_rows` / `autofit` / `format_range`）+ 可选 `save` |
| `wps_ppt_ops` | 演示（新增） | `POST /api/office` → `OfficeHelper: read` / `edit`（`PptOp`: `add_slide` / `set_text` / `add_textbox` / `set_notes` / `delete_slide` / `duplicate_slide`）+ 可选 `save` |
| `wps_doc_export_pdf` | PDF 导出（新增） | `POST /api/office` → `OfficeHelper: save`（校验绝对路径且 `.pdf` 结尾，触发 Word/Excel/PPT 原生 PDF 导出） |
| `wps_doc_command` | 兜底（保留） | `POST /api/office` → 透传任意 `OfficeHelper` 命令（description 已列出 `ping`/`status`/`open`/`read`/`edit`/`render`/`save`/`close`/`undo`/`view`/`settle`/`quit`/`card`） |

---

## 三、静态检查与编译验证输出

```text
> .\runtime\node.exe --check mcp\wps-ai-mcp.mjs
SYNTAX_OK

> .\runtime\node.exe -e "import('./gateway/helper-client.mjs').then(async (m) => { const exe = await m.ensureHelperExe(); console.log('HELPER_EXE:', exe); })"
HELPER_EXE: D:\AI agent\WPS AI\dsh-wps-local-ai\.cache\helper\helper-1933c1024383\office-helper.exe
```

---

## 四、独立 MCP 客户端端到端与真机文档实测输出

```text
> .\runtime\node.exe --check mcp\stage36_mcp_selftest.mjs
> .\runtime\node.exe mcp\stage36_mcp_selftest.mjs
[1/6] Isolated gateway healthy on http://127.0.0.1:54728
[2/6] initialize (v0.2.0) + ping + tools/list (15 tools) OK
[3/6] wps_ai_status + wps_ai_settings (get/update/test, zero plaintext key) + wps_ai_models OK
[4/6] Offline gateway friendly error verified (no crash): 工具 wps_ai_status 失败: 无法连接本地网关 (http://127.0.0.1:54729)：服务未启动或端口不可达。请先运行 hook\start-hook.bat start（或单独启动 runtime\node.exe gateway\server.mjs）后重试。
[5/6] Real WPS doc lifecycle OK: status -> open(silent) -> write(append+replace) -> read -> export_pdf (57202 bytes, header=%PDF-)
[6/6] stdout JSON-RPC purity verified (0 stray lines). ALL CHECKS PASSED!
```

验证确认：
- 未修改正式 `gateway\config.json`、未写入 `hook\cowork_ws.jsonl` / `hook\wps_requests.jsonl`、未触碰用户原有 WPS 文档；
- 临时 `.docx` 与 `.pdf` 在测试 `finally` 阶段已自动关闭隐藏实例并删除清理。
