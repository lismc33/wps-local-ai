# wps-local-ai

**保留 WPS 原生 AI 界面，将背后模型一键替换为自己的本地 / OpenAI 兼容模型（换脑不换脸）**，同时提供零依赖 **MCP Server** 供外部 AI Agent 直接读写与操作 WPS 文档。

- **版本**：v1.2.5（WPS Office 12.1.0.30323 个人版 x64 基线）
- **文档导航**：[安装与配置指南](docs/INSTALL.md) · [文档中心](docs/README.md) · [配置参考](docs/CONFIGURATION.md) · [安全与隐私](docs/SECURITY.md) · [常见问题](docs/FAQ.md) · [网关 API](docs/GATEWAY_API.md) · [MCP 工具参考](mcp/README.md) · [变更记录](docs/CHANGELOG.md)

---

## 能做什么

- **Word 文字 AI**：原生「帮我写」生成并直接写入文档、历史会话侧栏。
- **Excel 表格 AI**：原生「AI 写公式」「AI 条件格式」直接落表生效。
- **PPT 演示 AI**：大纲生成、单页正文、演讲备注、AI 检查校对。
- **PDF AI**：全文总结、划选解释；支持**扫描件 PDF 本地离线 OCR**（Windows 内置 OCR，文档内容不出本机）。
- **内置图形化 API 设置**：在 WPS 原生 AI 面板内直接修改 Base URL / API Key / 模型名、测试连接、热重载生效。
- **独立 MCP Server（15 个工具）**：零 npm 依赖，供 Claude Desktop / Cursor / WorkBuddy / ZCode 等外部 Agent 直接调用本地模型与操作 Word/Excel/PPT/PDF。
- **安全可逆**：不修改 WPS 安装目录，不改 hosts / 证书 / 系统代理，卸载即恢复官方 WPS AI。

---

## 系统要求

| 项目 | 要求 | 说明 |
|---|---|---|
| 系统 | Windows 10 / 11 (x64) | 内置 PowerShell 5.1+ |
| Node.js | **>= 20** | 零 npm 依赖，无需 `npm install` |
| WPS Office | 个人版 x64 | 实测基线 **12.1.0.30323** |
| Python + Frida | Python 3.11+，`pip install frida pefile` | 原生 WPS AI 面板 Hook 需要；未安装时自动降级为 **Gateway + MCP 模式** |
| 管理员权限 | **不需要** | 全程用户级运行 |

---

## 一键安装

在终端（PowerShell 或 CMD）执行：

```bat
git clone https://github.com/lismc33/wps-local-ai.git
cd wps-local-ai
scripts\install.cmd
```

安装脚本会自动完成：环境预检（Node / PowerShell / Python+Frida / WPS / 8788 端口）→ 初始化 `gateway/config.json` 并收紧文件权限 → 启动本机网关与门控守护进程 → 引导配置 API Key → 注册用户级开机自启 → 运行安装后自检。

- 重复执行 `scripts\install.cmd` **幂等安全**，不会覆盖已有的 `gateway/config.json` 与 API Key。
- 若无需开机自启：`scripts\install.cmd -NoStartup`。
- 完整参数与排障见 [docs/INSTALL.md](docs/INSTALL.md)。

---

## 首次配置 API Key（只需一次）

支持任意 OpenAI 兼容接口（Ollama、vLLM、LM Studio、DeepSeek、OpenAI、One-API 等）。

以下 **3 个入口** 均可打开设置界面：

1. **普通原生 WPS AI 面板**（Word / Excel / PPT / PDF）：
   - 点击面板 **顶部蓝色提示条** `⚙ API 设置：<模型名>`（未配置时为橙色提示条）；
   - 或点击面板 **右下角蓝色 `⚙ API 设置` 按钮**。
2. **新版右侧「WPS AI 帮你创作」（`lingxi.wps.cn`）**：
   - 同样位置：面板 **顶部蓝色提示条** 或 **右下角蓝色 `⚙ API 设置` 按钮**。
3. **浏览器独立设置页**（无需打开 WPS）：
   - 访问 `http://127.0.0.1:8788/api/ui/config`，或运行 `scripts\open-model-settings.cmd`。

```text
+------------------------------------------------------+
|  ⚙ API 设置：<当前模型名>          (面板顶部蓝色提示条) |
+------------------------------------------------------+
|  ... WPS 原生 AI 对话区 ...                           |
|                                                      |
|                              [ 📋 复制 ] [ ⚙ API 设置 ] |
+------------------------------------------------------+
```

填入 **Base URL**、**API Key**、**模型名** → 点击 **「测试连接」** → 点击 **「保存并立即生效」**（热重载，无需重启 WPS 或网关）。

---

## 如何确认装好了

执行以下两条命令自检：

```bat
hook\start-hook.bat status
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

预期结果：
- `hook\start-hook.bat status`：**0 黄色告警**，网关显示 UP；未开 WPS 时显示 `standby: mode=idle-no-wps`，打开 WPS 后显示 `consistency: OK`。
- `verify-after-upgrade.ps1`：末行显示 **`VERDICT: OK`**。

---

## 日常使用

### 1. WPS 原生 AI（装完即用，无需再管）

安装脚本已在用户启动目录注册 `WPS-Local-AI.lnk`（免管理员权限）。之后每次开机登录会自动在后台静默启动网关与门控 watchdog：
- 未开 WPS 时 watchdog 处于零打扰待机（`idle-no-wps`），网关保持在线供 MCP 使用。
- 打开 WPS（Word / Excel / PPT / PDF）后 watchdog 自动挂接 Hook，直接在原生 AI 面板提问即可出字，无需打开任何终端；如进程意外退出会自动拉起恢复。

### 2. MCP Server（供外部 Agent 调用）

将以下配置加入支持 MCP 的客户端（将 `<PROJECT_DIR>` 替换为你的本地克隆目录）：

```json
{
  "mcpServers": {
    "wps-ai": {
      "command": "node",
      "args": ["<PROJECT_DIR>/mcp/wps-ai-mcp.mjs"],
      "env": {
        "WPS_AI_GATEWAY": "http://127.0.0.1:8788"
      }
    }
  }
}
```

MCP 与 WPS 面板共用 `127.0.0.1:8788` 与同一模型配置；15 个工具详情见 [mcp/README.md](mcp/README.md)。

---

## WPS 升级后怎么办（什么情况下需要你手动做一次）

> **日常使用不需要任何手动操作；仅在 WPS Office 发生版本升级后，建议手动执行一次核验命令：**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

- 输出 **`VERDICT: OK`**：完全兼容，无需任何操作，继续使用即可。
- 输出 **`VERDICT: RETEST`** 或 **`VERDICT: FAIL`**：说明新版 WPS 变更了内部导出名或 RVA；期间 Hook 会安全回退到官方云 AI（不影响 WPS 正常打开与编辑），按脚本提示重新定位或等待仓库适配即可。

---

## 常见问题

遇到面板提示「网络异常」、缺少 Python/Frida、Excel/PDF 权益或 OCR 问题，请查阅：
- [常见问题（docs/FAQ.md）](docs/FAQ.md)
- [安装与排障指南（docs/INSTALL.md）](docs/INSTALL.md)
- [配置与环境变量参考（docs/CONFIGURATION.md）](docs/CONFIGURATION.md)

## 本地支持范围与云端限制（v1.2.5 实测矩阵摘要）

> 权威明细见 `hook/stage61_feature_matrix.md`（56 项四端实机矩阵：PASS 40 / PARTIAL 11 / FAIL 0 / BLOCKED 4，未测 0）。

**本地全量可用（经本机 OpenAI 兼容模型）**：
- Word：AI 校对/公文校对/英文校对、全文总结、文档问答（多轮）、帮我写/帮我改/扩写/续写/缩写/润色/更正式、全文润色、AI 文档脑图、历史会话；
- Excel：AI 表格助手、AI 写公式、AI 条件格式、快速问答、AI 数据分析、`=WPSAI()`/`=WPSAI.TRANSLATE()` 函数、AI 填充、深度思考；
- PPT：帮我写/单页正文、AI 检查校对、演讲备注（写回）、lingxi 大纲生成；
- PDF：全文总结（含扫描件离线 OCR）、AI 目录、AI 关键信息、文档问答、AI 文档脑图、AI 朗读（系统声线）、历史会话；四端 lingxi 面板本地卡片（Markdown 渲染）。

**需云端账号 / 本项目未接管（会跳转或依赖 WPS 官方云服务）**：
- 三端「文档生成 PPT / AI 生成 PPT」（跳转 `aippt.wps.cn` 独立云站点）；Word「AI 排版」一键排版（云端排版引擎）；PDF「全文翻译」（云端翻译权益）；AI 语音笔记（云端 ASR）与 AI 总结生图（云端文生图）；PPT「AI 推荐素材」（需实名认证）。
- **部分支持**：Excel「AI 分列」（本地模型已出结果、WPS 闭源预览控件不渲染，改用原生分列或 `=WPSAI()`）；Excel「批量生成」（浮窗返回本地模型文本卡片，原生多格直写未开放，写回用 `=WPSAI()` 下拉或「AI 填充」）。

**排障速查**：浮窗提示「网络异常，请检查网络后重试」/「模型调用失败：fetch failed」时，先确认本机模型代理（如 Agent2API `127.0.0.1:3065`）在线，自检：`POST http://127.0.0.1:8788/api/config/test` 返回 `ok:true` 即上游可用；详见 [FAQ Q19b](docs/FAQ.md)。

---

## 卸载与回退

```bat
scripts\install.cmd -Uninstall
```

（或 `install.bat uninstall`）

卸载会优雅停止 Hook、watchdog 与本机网关（绝不强杀 WPS 进程），并移除开机自启快捷方式；默认保留 `gateway/config.json`（如需彻底清除密钥可手动删除）。卸载后 WPS 立即恢复官方云 AI。

---

## 安全与隐私

- **仅本机回环**：网关默认绑定 `127.0.0.1:8788`，不对外网开放。
- **密钥仅存本地**：API Key 仅保存在本机 `gateway/config.json`（已加入 `.gitignore`，安装脚本自动收紧 ACL 为仅当前用户与 SYSTEM 可读），`/api/config` 永不返回明文密钥。
- **不改系统与 WPS**：不修改 WPS 安装目录，不修改 `hosts`、根证书或系统代理。
- **零账号凭据读取**：不读取、不转发 `wps_sid` 与 WPS Cookie；本机调试日志均自动脱敏。
- **公开仓库历史脱敏说明**：历史提交（`e46a901` 及更早）仍含旧开发机路径，当前版本已全量脱敏；为保持既有发布标签与克隆兼容性，未做历史强推重写。

详见 [安全与隐私模型（docs/SECURITY.md）](docs/SECURITY.md)。

---

## 目录结构

```text
wps-local-ai/
├── install.bat                 # 便携安装/卸载入口
├── LICENSE                     # MIT 许可证
├── package.json                # Node.js >= 20（零 npm 依赖）
├── scripts/
│   ├── install.cmd             # 一键安装/卸载入口（推荐）
│   ├── install.ps1             # 环境预检、初始化、启动、自启与自检实现
│   ├── autostart-launcher.ps1  # 开机静默自启脚本（网关 + 门控 watchdog）
│   ├── open-model-settings.cmd # 快捷打开浏览器设置页
│   └── setup-portable.ps1      # 便携安装脚本（兼容旧调用）
├── gateway/
│   ├── server.mjs              # 本地 HTTP/WS 网关（127.0.0.1:8788）
│   ├── config.example.json     # 配置模板（config.json 本地生成，不入库）
│   ├── config-ui.html          # 独立与嵌入模式图形化设置页
│   ├── settings-overlay.js     # WPS 原生 AI 面板设置入口浮层
│   ├── cowork-bridge.mjs       # Word 帮我写 / 写入桥接
│   ├── et-bridge.mjs           # Excel 表格 AI 桥接
│   ├── wpp-bridge.mjs          # PPT 演示 AI 桥接
│   ├── pdf-bridge.mjs          # PDF AI 与本地扫描件 OCR 桥接
│   ├── extract-winocr.ps1      # Windows 本地离线 OCR 脚本
│   └── ...                     # 加密、权益桩、历史存储与隔离自测
├── hook/
│   ├── start-hook.bat          # 手动启停与状态检查（start | status | stop）
│   ├── hook_watchdog.ps1       # WPS 门控守护进程与异常自恢复
│   ├── wps_ai_hook.py          # Frida 运行器（按进程自动挂接）
│   ├── stage24_rewrite.js      # P0/P1/P2 本地路由重写
│   ├── stage31_network.js      # 主世界 shim 与设置入口白名单注入
│   └── verify-after-upgrade.ps1# WPS 升级后三态核验脚本
├── mcp/
│   ├── wps-ai-mcp.mjs          # 零依赖 stdio MCP Server（15 个工具）
│   └── README.md               # MCP 工具参考
└── docs/                       # 完整文档（安装、架构、配置、API、安全、FAQ、变更记录）
```

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
