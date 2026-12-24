# Stage 44（阶段 42-C1）4 入口原生权益链路诊断报告

- **日期**：2026-12-22 09:48–09:52
- **运行配置**：`DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1`（全只读，零返回值/参数/URL 修改），挂接进程含 `et.exe`（pid `23888`）、`wpspdf.exe`（pid `23436`）及全部 7 个 `wps.exe` 进程。

---

## 1. 4 入口原生链路定论（铁证汇总）

| 维度 | 实机结论 |
|---|---|
| **谁发起 `can_use`** | **4/4 入口完全一致**：均由 `et.exe`（Excel）或 `wpspdf.exe`（PDF）进程内的 **`kcopilotentrylite.dll`** 经 **`Qt5NetworkKso.dll!QNetworkAccessManager::post`** 发出 `POST https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use`。 |
| **统一调用栈** | `kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207`（4 个入口分毫不差）。 |
| **是否走 `KDomainMgr::getDomainUrl`（P0）** | **是（100% 必经）**。4/4 入口在发起 `QtPost .../privilege_auth/v2/can_use` 前，紧挨着均先调用 `KDomainMgr::getDomainUrl("personalaibus")` → `[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn`。 |
| **`CheckAIPrivilegeForbid` 等 5 个 `[ENT DIAG]` 探针** | 在 `et.exe`（23888）与 `wpspdf.exe`（23436）均 5/5 挂接成功，4 入口触发次数均为 **0**（说明 4 入口不走 `CheckAIPrivilegeForbid`）。 |
| **`ksolite!getDomainFromUrl`** | 挂接成功，4 入口触发次数为 **0**。 |
| **`kcopilotentrylite.dll` 导出** | 仅加载于 `et.exe`（23888）与 `wpspdf.exe`（23436）（基址 `0x7ffa9c280000`）；`GetCopilotNInOne` / `InitCopilotEntry` / `getCopilotEntryObject` 在点击期间触发次数为 **0**（初始化阶段一次性获取对象，业务点击直接走内部成员方法）。 |
| **Webview B 类白名单修复验证** | `etEntShim` 在 `https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html` 已成功挂载（`etEntShim != null`）；`pdfMainShim` 在 `https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html` 已成功挂载（`pdfShim != null`, `wpsReqId=8510, wpsEncId=6574, loadReqId=3740`）。 |
| **`Qt5NetworkKso` 对本地 HTTP 兼容性** | 已实证兼容：`et.exe` 中 P0 改写 `aiapichatserver -> http://127.0.0.1:8788` 后，`Qt5NetworkKso!QNetworkAccessManager::post` 直接向 `http://127.0.0.1:8788/api/v2/session/create` 与 `/api/v2/session/message/list` 发起 HTTP 请求（无 HTTPS 强制拒连）。 |

---

## 2. 4 入口实机证据摘录

### 2.1 Excel · AI 写公式（`et.exe` pid `23888`，09:52:18）
```text
[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn
[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=772 total=6 caller=kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207
```

### 2.2 Excel · AI 条件格式（`et.exe` pid `23888` + CEF `wps.exe` pid `1240`，09:52:25）
```text
# stage24_rewrite_1240.log (V8 probe)
[stage31] et-ent shim eval ok=1
[stage31] settings-ui loader eval ok=1 href=https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html
[stage31] V8 probe {"href":"https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html",...,"etEntShim":"{\"page\":\"/addons/ketaiconditionalformat/webview/entry.html\",\"ver\":1,\"transport\":\"fetch+xhr\",\"fetch\":true,\"xhr\":true,..."}

# stage24_rewrite_23888.log (et.exe)
[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn
[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=931 total=8 caller=kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207
```

### 2.3 PDF · 全文总结（`wpspdf.exe` pid `23436`，09:49:00）
```text
[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn
[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=737 total=1 caller=kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207
```

### 2.4 PDF · 划选「解释」（`wpspdf.exe` pid `23436` + CEF `wps.exe` pid `1240`，09:49:45）
```text
# stage24_rewrite_1240.log (V8 probe)
[stage31] pdf main-world shim eval ok=1
[stage31] settings-ui loader eval ok=1 href=https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html
[stage31] V8 probe {"href":"https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html",...,"pdfShim":"{\"page\":\"/addons/kpubaigcbox/res/dist/entry.html\",\"ver\":1,\"fetch\":true,\"xhr\":true,\"wpsReqId\":8510,\"wpsEncId\":6574,\"loadReqId\":3740,\"wpsReq\":true,..."}

# stage24_rewrite_23436.log (wpspdf.exe)
[P0 passthru] personalaibus -> https://personal-ai-bus.wps.cn
[ENT DIAG2] QtPost url=https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use bodyLen=796 total=3 caller=kcopilotentrylite.DLL+0x26e0f <- kcopilotentrylite.DLL+0x24703 <- kcopilotentrylite.DLL+0x11777 <- kcopilotentrylite.DLL+0x3a689 <- kcopilotentrylite.DLL+0x5207
```

---

## 3. 给 42-C2 的最小修改建议（三选一评估）

| 方案 | 可行性与风险评估 | 建议 |
|---|---|---|
| **方案 1：P0 白名单加入 `personalaibus`（及 `personalaibuskdocs`）** | **最小改动（1 行配置）**，零新 hook 点、零 RVA 依赖、零 Qt 内存风险；已实证 `Qt5NetworkKso` 直接接受 `http://127.0.0.1:8788` 且 4/4 入口 `can_use` 均先解析 `personalaibus`。唯一需关注的是 `personalaibus` 上是否有除 `/privilege_auth/v2/*` 外的其它接口（如未覆盖路径可由网关按需放行或透传）。 | **首选推荐**（配合网关侧非白名单路径透传或兼容兜底，1 行即可闭环 4 入口） |
| **方案 2：Hook `CheckAIPrivilegeForbid` 返回 0** | **已证伪**。4/4 入口在 `et.exe` / `wpspdf.exe` 中 `CheckAIPrivilegeForbid` 触发次数均为 **0**，改此函数对 4 入口无效。 | **排除** |
| **方案 3：在 `Qt5NetworkKso!QNetworkAccessManager::post` 仅按路径重定向 `/privilege_auth/v2/*` 到网关** | 粒度最细（只改 `/privilege_auth/v2/*`，完全不影响 `personalaibus` 其它路径），但需在 `onEnter` 构造 `QUrl` 并调用 `QNetworkRequest::setUrl` 修改 `a[1]`（或克隆 `QNetworkRequest`），引入 Qt 对象构造/生命周期管理风险，实现复杂度与升级维护成本高于方案 1。 | **备选（若方案 1 暴露 `personalaibus` 其它路径冲突时启用）** |
