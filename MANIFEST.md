# MANIFEST — dsh-wps-local-ai release/v1.0.0-20261220

> 冻结时间：2026-12-20 21:50 (Asia/Hong_Kong)　阶段：stage33 收官加固
> 目标宿主：WPS Office **12,1,0,30323**（文件日期 2026-12-18），安装目录 `D:\Users\WPS Office\12.1.0.30323`（本项目不改该目录任何文件）
> 运行时：Node v24.22.1（D:\nodejs）、Python 3.12.14 + Frida 17.32.1（D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\python312）
> 12 项验收：**11/1**（#8 复制为宿主模式限制）；stage33 新增：自检收敛 / watchdog 自愈 / 停止草稿 DIAG13 结论 / 升级演练脚本

## 一、文件清单

| 文件 | 行数 | 字节 | 说明 |
|---|---:|---:|---|
| `gateway\ai-encryption.mjs` | 172 | 7856 |  |
| `gateway\config.example.json` | 24 | 488 |  |
| `gateway\conversation-store.mjs` | 43 | 1360 |  |
| `gateway\cowork_ws_selftest.mjs` | 66 | 2833 |  |
| `gateway\cowork-bridge.mjs` | 2104 | 114408 |  |
| `gateway\cowork-passthrough.mjs` | 317 | 11574 |  |
| `gateway\docx-writer.mjs` | 182 | 7048 |  |
| `gateway\helper-client.mjs` | 168 | 5227 |  |
| `gateway\history-store.mjs` | 422 | 16673 |  |
| `gateway\model-client.mjs` | 136 | 5138 |  |
| `gateway\server.mjs` | 1217 | 56502 |  |
| `gateway\stage29_history_selftest.mjs` | 271 | 16015 |  |
| `gateway\stage32_stream_selftest.mjs` | 67 | 3607 |  |
| `hook\abort-persist-watcher.ps1` | 143 | 5910 |  |
| `hook\hook_watchdog.ps1` | 142 | 7190 |  |
| `hook\stage24_rewrite.js` | 381 | 18985 |  |
| `hook\stage28_ui.ps1` | 191 | 7618 |  |
| `hook\stage30_cleanup.ps1` | 82 | 5564 |  |
| `hook\stage31_network.js` | 188 | 13260 |  |
| `hook\stage32_cold.ps1` | 94 | 4775 |  |
| `hook\stage32_stopconfirm.ps1` | 54 | 2982 |  |
| `hook\stage33_diag13_flow.ps1` | 137 | 9427 |  |
| `hook\start-hook.bat` | 78 | 4534 |  |
| `hook\status_tool_result.py` | 70 | 2230 |  |
| `hook\status-hook.ps1` | 183 | 9947 |  |
| `hook\stop-hook.ps1` | 52 | 2026 |  |
| `hook\verify_after_upgrade_pe.py` | 175 | 8527 | pefile 只读解析 hook 点导出/RVA（被 verify-after-upgrade.ps1 调用） |
| `hook\verify-after-upgrade.ps1` | 127 | 9225 | 升级后一键三态报告（静态 PE + 端点 + WS 握手 + 实时状态） |
| `hook\wps_ai_hook.py` | 470 | 21446 |  |
| `mcp\README.md` | 106 | 5239 |  |
| `mcp\wps-ai-mcp.mjs` | 334 | 12282 |  |
| `package.json` | 15 | 572 |  |
| `README.md` | 82 | 8470 |  |
| **合计（33 个文件）** | **8293** | **408938** | |

## 二、Hook 点清单（运行时按「模块基址 + 导出名 / RVA」解析，禁止硬编码绝对地址）

| 层 | 模块 | 定位 | 用途 | 失效表现 / 降级 |
|---|---|---|---|---|
| P0 | ksolite.dll | 导出 ``?getDomainUrl@KDomainMgr@@QEBA?AVQString@kso_qt@@AEBV23@@Z``（sret=a[1], svc=a[2]） | ``aiapichatserver`` / ``aiapichatserverv5`` → ``http://127.0.0.1:8788`` | 导出缺失 → giveup；布局变 → REWRITE-FAIL 保留原 URL → 官方 |
| P1 | kbasewebapi.dll | 基址 + RVA ``0x442f0``（retVal=a[1]） | Util.getDomainUrl handler 严格 URL 白名单 | try/catch；``--no-p1`` 可关 |
| P2a | ksolite.dll | 导出 ``?httpPost/Get/Put/Delete/Patch@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z``（url=a[2]） | 宿主 httpRequest 精确路径白名单（待命，hits=0） | 导出缺失 → p2a<5，不影响 P0/P1 |
| P2 遥测 | ksolite.dll | 导出 ``?httpRequest/httpRequestQing@KxJSApiNetworkHandler@@UEAAXAEAVKxWebViewJSContext@@@Z`` | 只读遥测 | 无影响 |
| P2b | kbasewebapi.dll | 基址 + RVA ``0x76cb0`` | Network.httpRequest 子 handler 只读遥测 | 无影响 |
| P2c | ksolitejsapi.dll | 基址 + RVA ``0x33d40``（DLL 存在才挂） | WpsExtension.Network.httpRequest 只读遥测 | 无影响 |
| V8 注入 | libcef.dll | 导出 ``cef_v8value_create_string`` / ``cef_v8context_get_current_context``（RVA 0x6409e40）；结构槽 ``cef_v8context_t.eval +0x68``、``get_string_value +0xc8`` | 主世界 eval + DOM script 安装 shim | 导出缺失 → shim 不装 → 侧栏官方链路 |
| 只读 | libcef.dll | 导出 ``cef_add_js_inject_info``（RVA 0x25e660）/ ``cef_sync_js_inject_info``（RVA 0x25e8a0） | 遥测 | 无影响 |
| 工具 | ucrtbase.dll | 导出 ``malloc`` | 安全 QString 分配 | ``malloc=MISSING`` → 只能原地改写 |
| 前端 | kwpsblankgenerate | ``WpsBlankDraft.onAIReply / onAIReplyFinished / notifyVisibleState / onDecision / setRestrictUserInteraction`` | 原生写入 / 面板收尾 | 记录 ok=false，不破坏文档 |
| 前端 | kwebaihistorysession | ``webpackChunkkwebai_history_session`` → ``require(6521)`` / ``require(182)`` | 历史侧栏请求层替换 | MODULE_ERR → 原函数回退 |

## 三、升级后必做

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File hook\verify-after-upgrade.ps1   # 输出 可用 / 需重测 / 已失效 三态报告
```

升级后任何 P0/P1/V8 项为「已失效」时：先 ``start-hook.bat stop``，按 `hook\verify-after-upgrade.ps1` 提示重跑 ``stage23_foff2rva.py`` / ``stage31_cef_static.py`` 重新定位，再 ``start-hook.bat start``；期间 AI 自动回退官方云。
