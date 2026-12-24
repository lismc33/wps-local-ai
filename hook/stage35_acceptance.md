# Stage 35 验收记录：网关配置热重载 API + 原生 WPS AI 界面「设置」入口

> 验收日期：2026-12-21
> 目标宿主：WPS Office 12.1.0.30323 个人版 x64
> 项目目录：`D:\AI agent\WPS AI\dsh-wps-local-ai`

---

## 1. 改动与新增文件清单

| 文件 | 类型 | 核心变更 |
|---|---|---|
| `gateway\server.mjs` | 修改 | 新增 `maskApiKey` / `validateHttpUrl` / `buildMcpConfig` / `buildSanitizedConfig`、`GET /api/config`（脱敏读取 + 自动生成 `mcpConfig`）、`POST /api/config`（输入校验 + Key 保留语义 + 临时文件 `rename` 原子落盘 + 原地内存热重载）、`POST /api/config/test`（10s 超时优先 `GET /models`、回退 `POST /chat/completions`，不泄露 Key）、`GET /api/ui/settings-overlay.js`（浮层脚本托管） |
| `gateway\settings-overlay.js` | 新增 | 纯原生 HTML/CSS/JS + Shadow DOM 隔离的设置浮层 UI：贴边可收起悬浮按钮 `⚙ 本地模型`、本地 OpenAI 兼容模型表单（Base URL / API Key 脱敏与留空保留 / 模型名 + 拉取模型下拉 / Temperature / 测试连接 / 保存并立即生效）、MCP `mcpServers` JSON 一键复制、`/api/hook-status` 运行状态摘要与告警展示；挂载完成后设置 `data-dsh-settings-ui="mounted"` |
| `hook\stage31_network.js` | 修改 | 复用同一 V8 eval + DOM `<script>` 通道，新增 `isSettingsWhitelistHref()` 双层白名单门控与 `settingsLoader` 幂等加载器（仅在 `SHIM_ENABLED === true` 且命中白名单时加载 `http://127.0.0.1:8788/api/ui/settings-overlay.js`）；V8 probe 增补 `settingsUi` 字段 |
| `gateway\stage35_config_selftest.mjs` | 新增 | 隔离自测脚本（临时 `DSH_GATEWAY_CONFIG` / `GATEWAY_PORT` / `DSH_WPS_REQ_LOG` / `DSH_HOOK_DIR` + 本地 mock 上游），覆盖 8 项断言 |
| `docs\WPS_AI模型接管_方案A_完整文档.md` | 修改 | 更新 §3.4（白名单与注入机制）、§3.6（新增路由）、§7.2（标明已完成及实现方式） |
| `README.md` | 修改 | 补充「原生 WPS AI 界面内置设置入口 + 热重载」能力项、目录说明与使用说明 |
| `hook\stage35_acceptance.md` | 新增 | 本验收记录 |

---

## 2. 静态检查结果

使用工作区 `runtime\node.exe` 执行语法检查，全部通过（退出码 `0`）：

```text
node --check gateway\server.mjs
node --check gateway\settings-overlay.js
node --check gateway\stage35_config_selftest.mjs
node --check hook\stage31_network.js
=> [OK] node --check passed for all 4 JS/MJS files
```

本阶段未修改任何 `.ps1` / `.bat` 文件。

---

## 3. 网关 `/api/config` 与热重载隔离自测结果

执行 `runtime\node.exe gateway\stage35_config_selftest.mjs`（完全隔离于正式 `gateway\config.json` 与真实日志）：

```text
[PASS] 1. GET /api/config sanitized & mcpConfig generated
[PASS] 2. POST /api/config input validation returns 400
[PASS] 3. POST /api/config atomic write + in-memory hot-reload + key preservation
[PASS] 4. POST /api/config/test (/models ok, latency=25ms, models=mock-model-a,mock-model-b)
[PASS] 5. POST /api/config/test fallback to /chat/completions ok (7ms)
[PASS] 6. apiKey rotation & clearApiKey semantics verified
[PASS] 7. Unreachable upstream handled gracefully (ok=false, error=connect ECONNREFUSED 127.0.0.1:57591)
[PASS] 8. GET /api/ui/settings-overlay.js served (22401 bytes)
ALL STAGE35 CONFIG SELFTESTS PASSED (8/8)
```

实测线上网关 `GET http://127.0.0.1:8788/api/config` 返回摘要（脱敏无明文 key）：
- `defaultProfile`: `"api"`
- `profiles.api.hasApiKey`: `true`，`apiKeyMasked`: `"sk-***e896"`
- `mcpConfig.mcpServers["wps-ai"].command`: `D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\node.exe`
- `GET http://127.0.0.1:8788/api/ui/settings-overlay.js`: `HTTP 200`（`22401 bytes`）

---

## 4. 原生 WPS AI 界面页面探测、白名单与挂载验证

### 4.1 探测到的 WPS 12.1.0.30323 页面与白名单划分

| 页面 `location.origin + location.pathname` | 归属 | 白名单策略 | 实测结果 |
|---|---|---|---|
| `file:///.../office6/addons/kwpsblankgenerate/res/dist/entry.html` | 原生 WPS AI「帮我写」面板 | **允许注入** | 命中白名单，`settings-ui loader eval ok=1`，面板右上角成功挂载 `⚙ 本地模型` 悬浮按钮并可展开完整浮层 |
| `https://personal.local.wps.cn/addons/kwebaihistorysession/entry.html` | 原生 WPS AI「历史会话」侧栏 | **允许注入** | 已纳入严格白名单（含双层校验） |
| `file:///.../addons/pool/.../kwpsaigc_.../mui/.../distv2/index.html` / `kwpsaigc/*.html` | 原生 WPS AI AIGC 面板 | **允许注入** | 已纳入严格白名单 |
| `(file:///... \| https://personal.local.wps.cn)/addons/(kwebwpscopilot\|kwpscopilot)/*.html` | 原生 WPS AI Copilot 面板 | **允许注入** | 已纳入严格白名单 |
| `https://personal.local.wps.cn/addons/knewdocs/res/personal/index.html` | 新建文档 / 首页 | **禁止注入** | `settingsUi: null`（零注入） |
| `https://clientweb.docer.wps.cn/docer-member-panel-2023/v3/` | 会员面板 | **禁止注入** | `settingsUi: null`（零注入） |
| `https://lingxi.wps.cn/` | 右侧默认灵犀网页 | **禁止注入** | `settingsUi: null`（零注入） |

### 4.2 实机挂载证据（PID `15476`，`hook\stage24_rewrite_15476.log`）

```text
[stage31] settings-ui loader eval ok=1 href=file:///D:/Users/WPS%20Office/12.1.0.30323/office6/addons/kwpsblankgenerate/res/dist/entry.html
[stage31] V8 probe {"href":"file:///D:/Users/WPS%20Office/12.1.0.30323/office6/addons/kwpsblankgenerate/res/dist/entry.html","network":"object","httpRequest":"function","mainMarker":null,"settingsUi":null,"last":null,"request":null,"diag":false}
[stage31] V8 probe {"href":"file:///D:/Users/WPS%20Office/12.1.0.30323/office6/addons/kwpsblankgenerate/res/dist/entry.html","network":"object","httpRequest":"function","mainMarker":null,"settingsUi":"loading","last":null,"request":null,"diag":false}
```

### 4.3 实机 UI 与状态验证（`status-hook.ps1` + 界面截图）

- 挂载视觉验证：「帮我写」面板右上角正常显示 `⚙ 本地模型` + 收起按钮，不遮挡输入框、发送按钮及「收起」按钮；
- 点击 `⚙ 本地模型` 展开浮层后：
  - 顶部显示 `网关在线`；
  - 模型区回显 `http://127.0.0.1:3065/v1`、`hy4flash-free[WorkBuddy,WorkBuddyIntl]`、`0.2` 及脱敏状态 `已配置 (sk-***e896)`；
  - MCP 区完整展示可直接复制的 `mcpServers` JSON；
  - 运行状态区显示：`网关状态: 在线 (127.0.0.1:8788)`、`Hook 模式: active`、`已挂接 WPS: 7 / 7`、`P0 命中 / 污染: 7 / 0`、绿色提示 `运行正常，0 条告警。`；
- `status-hook.ps1` 一致性校验：`consistency: OK`、`selfcheck: 6 hook points OK, 0 not hit`、`non-whitelist polluted: 0`、`P2 polluted: 0`。

---

## 5. 已知注意点

- `stage31_network.js` 的 `cef_v8value_create_string` 探针有 `v8Attempts < 80` 采样上限；当外部 `<script src=".../settings-overlay.js">` 异步加载完成并写入 `data-dsh-settings-ui="mounted"` 时，若该进程已完成前 80 次字符串创建采样，日志末行会停留在 `"settingsUi":"loading"`，不影响实际挂载与 `data-dsh-settings-ui="mounted"` DOM 标记生效。
- 右侧默认打开的「WPS AI帮你创作」页面实测地址为 `https://lingxi.wps.cn/`（云端灵犀网页），按范围边界保持零注入；设置入口挂载在本地接管的原生 WPS AI 面板（「帮我写」等）内。
