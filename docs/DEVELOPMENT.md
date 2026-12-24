# 开发与自测指南

> 面向维护者与贡献者。先读 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [CONFIGURATION.md](CONFIGURATION.md)。

## 1. 环境与运行时

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | ≥ 20（实测 v24.22.1） | 网关与 MCP **零 npm 依赖**，只用内置模块；优先便携 `runtime\node.exe` |
| Python + Frida | 3.12.14 + 17.32.1 | 仅原生面板 Hook 需要（`runtime\python` + `runtime\python312`） |
| Python（静态分析 / OCR 栅格化） | `runtime\static-python` | pefile / capstone / PyMuPDF，仅供探针与扫描 PDF 栅格化 |
| .NET Framework | 4.x | OfficeHelper 由系统 `csc.exe` 按需编译 |
| WPS Office | 12.1.0.30323 个人版 x64 | 实测基线 |

项目没有 `npm install` 步骤；`package.json` 只提供 `start` 与 `check` 两个脚本。

## 2. 目录规范

```text
gateway/   运行时模块 + 隔离自测（stageNN_*_selftest.mjs）
hook/      runner / watchdog / 注入脚本 / 探针 / 验收报告（stageNN_acceptance.md、stageNN_diag_report.md）
mcp/       wps-ai-mcp.mjs + stage36_mcp_selftest.mjs + README.md
scripts/   setup-portable.ps1 等安装脚本 + stage37_install_selftest.ps1
docs/      文档（见 docs/README.md）
release/   版本冻结快照（不入公开仓库）
runtime/   便携运行时（不入库）
.cache/    运行期缓存（不入库）
```

## 3. 编码约束（必须遵守）

1. **`hook\*.ps1`、`*.bat` 严格 ASCII-only**：Windows PowerShell 5.1 按 ANSI 读取无 BOM UTF-8 会破坏行尾；`.bat` 使用 CRLF。`gateway\extract-winocr.ps1` 同样 ASCII-only。
2. `.mjs` / `.js` / `.md` / `.json` 使用 UTF-8（无 BOM）；`package.json` 的 `scripts.check` 覆盖全部 `.mjs` / `.js`。
3. **地址运行时解析**：按「模块基址 + 导出名 / RVA」计算，禁止硬编码绝对地址。
4. **所有 Hook / 注入 try/catch + 保留原调用回退**；白名单外零接触。
5. **不读不传** `wps_sid` / Cookie 明文；日志只写脱敏字段。
6. **零 `taskkill`**：停止只用 `hook.stop` 文件协议 + 优雅 `script.unload` / `session.detach`；一个 WPS pid 一个 Frida session。
7. 改文件前先备份 `<file>.bak-dshNN`（仅本地，`.gitignore` 已排除，不入库）。
8. 不修改 WPS 安装目录；不动 hosts / 证书 / 系统代理。

## 4. 本地运行与静态检查

```powershell
# 语法检查（38 步 node --check，覆盖 gateway / mcp / hook 的 .mjs/.js）
npm run check
# 或
.\runtime\node.exe --check gateway\server.mjs

# 单独启动网关（不装 Hook；先确保 gateway\config.json 存在）
.\runtime\node.exe gateway\server.mjs

# 健康检查
curl.exe -s http://127.0.0.1:8788/api/health
```

## 5. 自测矩阵（隔离环境，不污染正式配置 / 日志 / 用户文档）

所有自测脚本自行使用临时配置（`DSH_GATEWAY_CONFIG`）、临时端口、临时日志路径与 mock 上游，直接 `node` 运行即可：

| 脚本 | 覆盖 | 冻结基线 |
|---|---|---|
| `gateway/stage26_tool_selftest.mjs` | OfficeHelper 工具层 | PASS |
| `gateway/stage26_docx_selftest.mjs` | docx 写入 | PASS |
| `gateway/stage29_history_selftest.mjs` | 历史会话 V5 端点 / 加密 | PASS |
| `gateway/stage32_stream_selftest.mjs` | 真流式写入（native-stream） | PASS |
| `gateway/stage35_config_selftest.mjs` | `/api/config` 脱敏 / 热重载 / 探活 | 9/9 |
| `gateway/stage38_excel_selftest.mjs` | Excel 表格 AI 路由 | 7/7 |
| `gateway/stage39_ppt_selftest.mjs` | PPT 演示 AI 路由 / 加密 | 8/8 |
| `gateway/stage40_pdf_selftest.mjs` | PDF AI 路由 | 8/8 |
| `gateway/stage42_entitlement_selftest.mjs` | 统一权益桩 | 5/5 |
| `gateway/stage43_shim_selftest.mjs` | Webview shim 契约 | 7/7 |
| `gateway/stage46_logging_selftest.mjs` | 模型调用日志 / shouldLog 白名单 | 4/4 |
| `gateway/stage46_pdf_local_selftest.mjs` | PDF 本地文本直通 | 2/2 |
| `gateway/stage47_v2_crypto_selftest.mjs` | `/api/v2/*` AES-256-CBC 透明加解密 | 4/4 |
| `gateway/stage49_condfmt_selftest.mjs` | 条件格式纯 JS 响应契约 | 5/5 |
| `gateway/stage50_ocr_selftest.mjs` | 本地 OCR 脚本 / 扫描 PDF / 审计 | 5/5 |
| `gateway/stage50_gatewaylog_selftest.mjs` | 网关日志镜像脱敏 | PASS |
| `gateway/stage52_docsummerize_ocr_selftest.mjs` | `kdocs_pdf_docsummerize` 真实路径断言 | 4/4 |
| `gateway/stage53_extfile_upload_selftest.mjs` | ext/file 本地上传协议 / 日志聚合 / 回退对照 | 6/6 |
| `gateway/cowork_ws_selftest.mjs` | cowork WebSocket 协议 | PASS |
| `mcp/stage36_mcp_selftest.mjs` | MCP 端到端（15 工具、离线提示、文档闭环） | 6/6 |
| `scripts/stage37_install_selftest.ps1` | 便携安装 / PATH 隔离 | 3/3 |
| `hook/verify-after-upgrade.ps1` | WPS 升级三态报告 | `OK=32 RETEST=0 FAIL=0` |

运行示例：

```powershell
.\runtime\node.exe gateway\stage53_extfile_upload_selftest.mjs
.\runtime\node.exe mcp\stage36_mcp_selftest.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stage37_install_selftest.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

> 说明：`stage50_ocr_selftest`、`stage52_*`、`stage53_*` 依赖 Windows OCR 语言包与便携 PyMuPDF；在无 OCR 环境的机器上会跳过或失败，属预期。`mcp/stage36_mcp_selftest.mjs` 的真机文档闭环会静默新建 / 关闭临时 `.docx`。

### 5.1 隔离环境变量约定

自测脚本必须把下列变量指向临时路径，避免污染正式证据：

`DSH_GATEWAY_CONFIG`、`DSH_GATEWAY_LOG`、`DSH_WPS_REQ_LOG`、`DSH_MODEL_CALL_LOG`、`DSH_PDF_OCR_LOG`、`DSH_COWORK_WS_LOG`、`DSH_DIAG13_LOG`、`DSH_HOOK_DIR`、`DSH_HISTORY_FILE`、`DSH_PDF_UPLOAD_DIR`、`DSH_COMPOSE_SAMPLES`，以及 `GATEWAY_PORT`（临时端口）。

## 6. 阶段开发与验收规范

每个阶段（stageNN）交付：

1. **代码改动** + 对应隔离自测（`gateway/stageNN_*_selftest.mjs` 或 `hook/stageNN_*.py`）。
2. **`hook/stageNN_acceptance.md`**：改动清单、实机 / 隔离证据原文、回归结果。
3. **`hook/stageNN_diag_report.md`**（涉及实机排障时）：协议 shape 原文、时序、边界与未决问题。
4. **文档同步**：`README.md`（能力表 / 开关总表 / 已知限制 / 故障排查）、`docs/` 对应文档、`docs/WPS_AI模型接管_方案A_完整文档.md`（版本头 + §7.x 新阶段小节）。
5. **回归**：`npm run check`、相关自测全部 EXIT=0、`hook/verify-after-upgrade.ps1` 无 FAIL、`start-hook.bat status` 无黄色告警。

验收证据要求（硬性）：

- **实机**结果必须有 COM 断言 / 网关日志 / `gateway_model_calls.jsonl` / 截图（`hook/stageNN_shots/`）之一或多项佐证；**禁止写未实际发生的结果**。
- 实机 UI 驱动用 Win32 真实鼠标键盘（`hook\stage50_ui.py` 可复用），不让操作者点选。
- 新开关必须默认开启并保留 `=0` 回退；回退对照需在验收中记录。

## 7. 适配新版 WPS 的流程

1. 运行 `hook\verify-after-upgrade.ps1`，记录 `OK / RETEST / FAIL` 列表与 `VERDICT`。
2. `RETEST` 项：
   - P1 / P2b RVA：`hook/stage23_foff2rva.py`（见主设计文档 §4.4）
   - V8 槽位：`hook/stage31_cef_static.py`
   - 或打开文档让 runner 的实时自检确认。
3. `/api/v2/*` 固定 Key/IV：带 `DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1` 启动后触发一次 Excel「AI 写公式」，从 `hook\stage24_rewrite_<et_pid>.log` 读取 `[ENT DIAG2] KAesEncrypt::aesEncryptCBCMode` 输出，与 `gateway/v2-crypto.mjs` 的 `V2_AES_KEY` / `V2_AES_IV` 比对；变化则更新并复跑 `gateway/stage47_v2_crypto_selftest.mjs`。
4. `ketaiconditionalformat.dll`：`hook/stage49_dis.py` 只读静态分析重新定位响应路径 RVA；`DSH_ENT_DIAG2=1` 复验 `vcall ret=1`。
5. 全部通过后更新 `README.md` / 主文档的「目标宿主」版本口径并重新冻结快照。

## 8. 发布流程

1. 更新 `package.json` 版本号与 `scripts.check` 清单；同步 `README.md`、`docs/`、主设计文档版本头。
2. 跑全量回归（`npm run check` + 自测矩阵 + `verify-after-upgrade.ps1`）。
3. 创建冻结快照 `release/vX.Y.Z-YYYYMMDD/`：只含交付文件（`docs/ gateway/ hook/ mcp/ scripts/ install.bat package.json README.md MANIFEST.md`），**排除** `config.json`、`*.bak*`、`*.log`、`*.jsonl`、`*.png`、`.cache`、`runtime`、`release`、截图与临时产物；生成 `MANIFEST.md`（行数 / 字节 / SHA256 / 验证记录 / 安全审计）。
4. 同步公开发布树（`docs/ gateway/ hook/ mcp/ scripts/ install.bat package.json README.md MANIFEST.md .gitattributes .gitignore`）到公开仓库 `lismc33/wps-local-ai`，提交并推送。
5. 打 tag、创建 GitHub Release（版本说明含 WPS 版本声明、双使用方式、MCP 工具列表、已知限制），上传 `wps-local-ai-vX.Y.Z.zip` 资产。
6. 私有全量仓库 `lismc33/wps-local-ai-full` 保留完整工作区（含日志、截图、运行时、历史快照，大文件用 Git LFS）。

> 网络提示：本机访问 GitHub 偶发 DNS 落到不可达 IP；可用本地 CONNECT 代理临时固定到可用 IP（`git config http.proxy http://127.0.0.1:<port>`），推送完成后 `git config --unset http.proxy`。

## 9. 提交与文档风格

- Commit message 采用 `type: 摘要`（如 `feat:`, `fix:`, `docs:`, `chore:`, `release:`），可用中文摘要。
- 文档使用简体中文；命令、路径、字段名保持原文；新增文档需在 `docs/README.md` 文档地图登记。
- 文档中的版本口径以 `package.json` 为准；不确定的事实先查源码 / 日志，不臆测。
