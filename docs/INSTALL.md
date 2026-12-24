# 安装、首次配置与卸载指南

本指南面向首次使用 **wps-local-ai** 的终端用户。只需做一次「一键安装 + 填一次 API Key」，之后开机登录自动在后台待命，打开 WPS 直接出字，无需再打开任何终端。

## 1. 系统要求

| 项目 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 10 / 11 (x64) | 依赖 Windows PowerShell 5.1+（系统自带） |
| Node.js | **>= 20** | 零 npm 依赖，安装后无需 `npm install` |
| WPS Office | 个人版 x64（实测基线 **12.1.0.30323**） | 升级后运行自检脚本核对即可 |
| Python + Frida | Python 3.11+，`pip install frida pefile` | **仅原生 WPS AI 面板 Hook 需要**；缺失时自动降级为 Gateway + MCP 模式 |
| 管理员权限 | **不需要** | 全程用户级操作，不改系统目录/hosts/证书/代理 |

## 2. 一键安装

打开任意终端（PowerShell 或 CMD）：

```bat
git clone https://github.com/lismc33/wps-local-ai.git
cd wps-local-ai
scripts\install.cmd
```

> 便携入口 `install.bat` 同样可用（支持 `--non-interactive`、`--startup=yes|no` 等参数）。

`scripts\install.cmd` 会按顺序自动完成以下 7 步：
1. **环境预检**：逐项检查 PowerShell、Node.js 版本、Python/Frida、WPS 安装与进程、8788 端口占用，输出 `[OK]` / `[WARN]` / `[FAIL]` 及修复建议。
2. **依赖检查**：检测 `package.json`（当前零 npm 依赖，自动跳过 `npm install`）。
3. **配置初始化与权限收紧**：首次自动从 `gateway/config.example.json` 生成 `gateway/config.json`（重复运行绝不覆盖已有配置与密钥），并用 `icacls` 将权限收紧为仅当前用户与 SYSTEM 可读。
4. **启动网关与 Hook**：调用 `hook/start-hook.bat start` 启动本机网关（`127.0.0.1:8788`）与 WPS 门控守护进程（watchdog）。
5. **首次配置引导**：若尚未填写 API Key，自动在浏览器打开 `http://127.0.0.1:8788/api/ui/config`。
6. **注册开机自启**：在用户级启动目录（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`）创建 `WPS-Local-AI.lnk`（免管理员权限，不写计划任务）。
7. **安装后自检**：运行 `hook/verify-after-upgrade.ps1` 并输出 `VERDICT`。

### 常用参数

```bat
scripts\install.cmd                     :: 标准一键安装（含开机自启与首次配置引导）
scripts\install.cmd -NoStartup          :: 安装但不注册开机自启
scripts\install.cmd -NonInteractive     :: 静默安装（不自动弹浏览器）
scripts\install.cmd -Uninstall          :: 卸载（停进程、删自启项、保留 config.json）
```

## 3. 首次配置 API Key（只需一次）

支持任意 **OpenAI 兼容接口**（Ollama、vLLM、LM Studio、DeepSeek、OpenAI、One-API / New-API 等）。

以下 **3 个入口** 完全等价，任选其一：

1. **普通原生 WPS AI 面板（Word / Excel / PPT / PDF）**：
   - 打开任意 WPS AI 面板（如 Word「帮我写」、Excel「AI 写公式」、PPT 演示 AI、PDF「全文总结」）。
   - 点击面板**顶部蓝色提示条** `⚙ API 设置：<模型名>`（未配置时为橙色提示条），或点击面板**右下角蓝色 `⚙ API 设置` 按钮**。
2. **新版右侧「WPS AI 帮你创作」（`lingxi.wps.cn`）**：
   - 同样在面板**顶部蓝色提示条**或**右下角蓝色 `⚙ API 设置` 按钮**进入设置弹窗。
3. **浏览器独立设置页**（不依赖打开 WPS）：
   - 直接访问 `http://127.0.0.1:8788/api/ui/config`，或双击运行 `scripts\open-model-settings.cmd`。

在设置界面中依次填写：
- **API Base URL**：例如 `http://127.0.0.1:11434/v1`（Ollama）或 `https://api.deepseek.com/v1`
- **API Key**：本地无鉴权模型可填任意非空占位符（如 `ollama`），云端模型填你的密钥
- **模型名**：点「测试连接」可自动拉取可用模型列表并选择
- 点击 **「保存并立即生效」**（热重载写入 `gateway/config.json`，无需重启网关或 WPS）。

## 4. 确认安装成功

在项目根目录执行两条命令：

```bat
hook\start-hook.bat status
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1
```

预期输出：
- `start-hook.bat status`：**0 黄色告警**，显示 gateway UP；未开 WPS 时显示 `standby: mode=idle-no-wps`（正常），打开 WPS 后显示 `consistency: OK`。
- `verify-after-upgrade.ps1`：末行输出 `VERDICT: OK`。

## 5. 开机自启与日常使用

- 登录后系统自动运行 `WPS-Local-AI.lnk` → `scripts\autostart-launcher.ps1`（隐藏窗口，无黑框）：
  - 启动本机网关 `127.0.0.1:8788`（供原生面板与 MCP 随时调用）。
  - 启动门控 `hook_watchdog.ps1`：未开 WPS 时处于 `idle-no-wps` 零打扰待机；一旦打开 WPS（Word/Excel/PPT/PDF），watchdog 自动拉起 hook 并挂接，异常退出自动恢复。
- **什么时候需要你手动做一次？**
  - **WPS 大版本升级后**：建议运行一次 `powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1`。若输出 `VERDICT: OK` 则继续正常使用；若输出 `RETEST` / `FAIL`，期间 WPS AI 会自动回退官方云 AI，按脚本提示更新适配即可。

## 6. 卸载与回退

```bat
scripts\install.cmd -Uninstall
```

卸载会：
1. 优雅卸载 Frida Hook 与停止 watchdog（不杀 WPS 进程，不关闭你的文档）。
2. 停止本机 `127.0.0.1:8788` 网关。
3. 删除用户启动目录的 `WPS-Local-AI.lnk`。
4. 保留 `gateway/config.json`（如需彻底删除密钥，手动删除该文件即可）。

卸载后 WPS 立即恢复使用官方云 AI，不留任何系统级残留。
