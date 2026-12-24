# Stage 42 验收记录 — 网关统一权益桩 + 只读权益诊断遥测（42-A）

> 日期：2026-12-21
> 前置版本：v1.1.0（`hook\stage41_release_v1.1.0_acceptance.md`）
> 范围：任务 1（网关权益桩）+ 任务 2（只读诊断遥测）+ 任务 3（隔离自测与回归）+ 任务 5（文档）；
> 实机 4 入口点选诊断（任务 4）因本会话无物理输入能力（`systemInput: false`）未完成点选，
> 详见 `hook\stage42_diag_report.md` 的点选清单。
> 硬约束遵守：不改 WPS 安装目录；不动 hosts / 证书 / 系统代理；不读不传 wps_sid / Cookie；
> 不改 stage31 转发白名单（can_use 未加入 allowed）；不改任何原生函数返回值；零 taskkill；备份 `.bak-dsh`。

---

## 一、静态探测结论（只读，写桩的依据）

1. **can_use 前端消费点**（`updateCheckAiAccessRes` + `reason_code < 2000` 放行）：
   - `kpdfaigcbox\res\dist\entry.js` @258989 / `kwebaipdfinsight\entry.js` @163712：
     `ai_available && reason_code<2000 ? notifyResult(...) : renderDialog()`（权益 iframe）；
     读取字段：`ai_available / reason_code / limit_code / last_reason_code / is_sign_privacy /
     company_id / is_post_auth / check_flow_ext.tiance / msg`；
   - `ketaiconditionalformat\webview\static\js\index.js` @398193：同一 `can_use` 调用器（AI 条件格式）；
   - `ketaitoolbox\toolbox-common.js` @1067526 `[checkAtomicPrivilege]`：
     `v = !!ai_available && !!reason_code && reason_code < 2000`（AI 写公式/工具箱，域名取
     `PersonalAiBusWps` / `window.APP.getConfig("personalaibusDomain")` / `PersonalAiBusKdocs` 兜底）。
   - 私有环境短路：`isPrivateEnv()` 为 true 时函数直接 `return true`——网关桩对「前端 JS 判定层」等价。
2. **function_list 前端解析**：`code === 0 ? data : null`，消费 `data.list`（嵌套 category/function 树 +
   `list_view_rule_configs` + `i18n` + `conf_source_info`）。样本请求体
   `{"conf_symbol":"pc_wps_decision","conf_filters":{"conf_version":"1"}}`；PDF 侧 `pc_pdf_decision`。
   **权威形状来源**：`kpdfaigcbox entry.js` @687822 内嵌默认模板
   `JSON.parse('{"p":{"list":[...decision_bar...],"list_view_rule_configs":[...],"conf_source_info":{...},"i18n":{...}}}')`，
   已用只读脚本 `hook\stage42_probe_extract.py` 提取到 `gateway\.cache\stage42\entry_cfg_687822.json`
   （19,075 字符，zh-CN 等 21 语言 i18n）。前端对 `is_open`/`has_privilege`/`vip`/`need_pay` 无解析点
   （实测 0 引用），桩按任务规范补充这些字段（`functions` 逐项 `is_open:true, has_privilege:true`，
   data 级 `vip:false, need_pay:false`），兼容无害。
3. **ENT DIAG 五符号模块定位**（`hook\stage42_scan_exports3.py`，修正版导出表解析
   `IMAGE_EXPORT_DIRECTORY.NumberOfNames@+24`）：五个 mangled 导出**全部位于 `ksolite.dll`**
   （15,068 导出，与 P0 同模块，运行时按导出名解析，无硬编码 RVA）：
   - `?CheckAIPrivilegeForbid@KPrivilegeResource@@YA_N...`
   - `?canOpenUnifyVipDlg@KAccountSdkProxy@kacctoutsdk@@QEAA_NXZ`
   - `?hasCoworkEntrancePrivilege@KCoworkDockPanelUtil@@YA_NAEBVQString@kso_qt@@@Z`
   - `?isPrivilegedAccount@KPluginAuth@@SA_NXZ`
   - `?isVip@KCloudSvrProxy@@UEAA_NW4VipType@1@@Z`
   - 交叉验证：`kpdfaigcbox.dll` / `ketaidataanalysis.dll` 静态导入表引用 `ksolite!CheckAIPrivilegeForbid`
     （PDF/ET AI 权益前置确实从这两个原生 DLL 调入 ksolite）。
4. **stage31 现状复核**：`pdfMainShim.allowed()` 本来就含 `function_list`（stage40 已加），
   不含也不含 `can_use`（本阶段按要求**未改**）；fetch wrapper `noteSeen('F', urlStr)` 已具备，
   本阶段只补探针字段（`pdfPriv`）。

---

## 二、改动与新增文件清单

| 文件 | 类型 | 关键内容 |
|---|---|---|
| `gateway\entitlement-stub.mjs` | 新增 | 统一权益桩：`isEntitlementPath()` / `handleEntitlement(req,res,pathname,deps)`。can_use 全字段放行档位；`/privilege_auth/v2/*` 兼容档位 + `unhandledPrivilegePath` 日志；`/office/v5/ai/ingress/privilege/*` 与 et-bridge 字段一致；function_list 内嵌模板 `data.list` + `functions[]`（is_open/has_privilege）+ `vip:false` + `need_pay:false` + conf_symbol/conf_filters 回显 + `i18n_lang`；`preference_settings/list` code:0 空对象。x-encryption-* 兼容（解密失败回落明文，绝不 500）；模板缺失降级最小结构；异常兜底 code:0 |
| `gateway\server.mjs` | 修改 | import 桩 + `const ENTITLEMENT_STUB = process.env.DSH_ENTITLEMENT_STUB !== "0"`；分发点位于 `encryption/info` 之后、`isEtAiPath` / `isWppAiPath` / `isPdfAiPath` 与 PASSTHROUGH 兜底之前；selfcheck 合法态 `'diag'`/`'off'` 不再触发黄色告警 |
| `gateway\pdf-bridge.mjs` | 修改 | `isPdfAiPath` 移除 `function_list`；删除旧空 `functions:[]` 分支（让位统一桩，避免重复响应） |
| `hook\stage24_rewrite.js` | 修改 | 占位 `/*__ENT_DIAG__*/ false /*__END__*/` + `ENT_DIAG_FNS`（5 个 ksolite 导出名）+ `installEntDiag(KS)`（只读 attach：onEnter 计数，onLeave 前 20 次记 `ret=<0|1> caller=<模块+偏移> count=<n>`，isVip 只记计数；绝不 retval.replace / 改参数）；selfcheck 增加 `ent-diag probes (stage42, read-only)`（`'diag'`/`true`/`'off'`） |
| `hook\wps_ai_hook.py` | 修改 | `--ent-diag` 参数 + `DSH_ENT_DIAG=1` 环境变量替换占位；write_selfcheck 合并逻辑保留 `'diag'`/`'off'` 字符串态 |
| `hook\stage31_network.js` | 修改 | pdfMainShim 增量：`__DSH_PDF_NOTESEEN__` 暴露 + fetch/XHR(LoadRequest) 侧 `/privilege_auth/` 路径命中写 `data-dsh-pdf-priv="1:<host><path>"` 属性并 noteSeen('P',...)（纯只读；`allowed()` 未改，can_use 仍不放行）；V8 probe JSON 增加 `pdfPriv` 字段 |
| `hook\status-hook.ps1` | 修改 | selfcheck 合法态白名单扩展：`'diag'`/`'off'` 不算 NOT hit（备份 `.bak-dsh`） |
| `gateway\stage42_entitlement_selftest.mjs` | 新增 | 全隔离 5 项自测（临时 config/随机端口/临时请求日志/Mock 上游） |
| `hook\stage42_probe_extract.py` / `stage42_scan_exports.py` / `stage42_scan_exports2.py` / `stage42_scan_exports3.py` / `stage42_find_symbol_dlls.py` / `stage42_scan_root_and_imports.py` | 新增 | 只读静态探测工具（模板提取 / 导出表与导入表扫描；不改动 WPS） |
| `gateway\.cache\stage42\entry_cfg_687822.json` | 新增 | function_list 权威形状模板（自 kpdfaigcbox 内嵌默认配置提取） |
| `hook\stage42_acceptance.md` / `hook\stage42_diag_report.md` | 新增 | 本验收记录 / 诊断报告 |
| `README.md` / `docs\WPS_AI模型接管_方案A_完整文档.md` | 修改 | 能力表、故障排查、§3.6 路由表、§7.6 stage42 小节、§6.4 日志清单 |
| 备份 | — | `gateway\server.mjs.bak-dsh`、`gateway\pdf-bridge.mjs.bak-dsh`、`hook\stage24_rewrite.js.bak-dsh`、`hook\wps_ai_hook.py.bak-dsh`、`hook\status-hook.ps1.bak-dsh`、`README.md.bak-dsh42`、`docs\WPS_AI模型接管_方案A_完整文档.md.bak-dsh42`（README/文档另有更早阶段 `.bak-dsh` 保留） |

**未改动（硬约束红线）**：`hook\stage31_network.js` 的 `pdfMainShim.allowed()` / 各 shim 转发白名单
（can_use 未放行）；stage24 P0/P1/P2 全部改写逻辑与计数；一切原生函数返回值与 out-param。

---

## 三、静态检查、隔离自测与回归输出（原文摘录）

### 1. 语法与编码检查
```text
runtime\node.exe --check entitlement-stub.mjs / server.mjs / pdf-bridge.mjs /
  stage42_entitlement_selftest.mjs / stage24_rewrite.js / stage31_network.js  → 6/6 SYNTAX OK
runtime\python\python.exe -m py_compile wps_ai_hook.py（+ stage42 探针脚本）   → PYCOMPILE OK
status-hook.ps1: parseErrors=0, nonAsciiBytes=0
```

### 2. stage42 权益桩隔离自测（`gateway\stage42_entitlement_selftest.mjs`）
```text
[1/5] Isolated gateway (stub ON) healthy on http://127.0.0.1:55495
[2/5] POST /privilege_auth/v2/can_use grant OK (ai_available=true, reason_code=0, can_continue=true)
[3/5] Cookie request handled locally; log has can_use record with cookie redacted, no leak
[4/5] ingress/privilege/auth fields complete; unknown /privilege_auth/v2/* compat OK
[5/5a] function_list (stub ON) OK: list=1 functions=9, vip=false, need_pay=false, conf_symbol echoed
ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub ON phase)
STAGE42-MARKER stub_on_ok upstream_calls=0          ← Mock 上游 0 次调用：桩完全本地化
STAGE42-MARKER stub_off_ok status=404 (fallback path, stub not hit)
ALL 5/5 STAGE42 ENTITLEMENT STUB SELFTESTS PASSED (stub OFF fallback verified)
```
（DSH_ENTITLEMENT_STUB=0 时 can_use 不再 200 放行档位 → serveStatic 404 兜底，回退对照成立。）

### 3. 回归矩阵
```text
gateway\stage38_excel_selftest.mjs  → [7/7] ... ALL CHECKS PASSED!
gateway\stage39_ppt_selftest.mjs    → [8/8] ... ALL CHECKS PASSED!
gateway\stage40_pdf_selftest.mjs    → ALL 8/8 STAGE40 PDF AI SELFTESTS PASSED (mock upstream calls=9)
```
（stage40 用例 7 中 function_list 断言仍通过——桩接管后 `data.list` 结构与旧桩兼容。）

### 4. 实机热重启与运行状态（2026-12-21 22:15-22:23，全程零 taskkill）
- `stop-hook.ps1` 优雅卸载 → watchdog/runner 串行退出（`exit reason=graceful stop file`）→
  带 `$env:DSH_ENT_DIAG='1'` 重启 watchdog → 自动拉起 runner（pid 3516，ENT DIAG=ON）→ 网关重启加载新桩。
- runner 启动行（原文）：`[wps_ai_hook] stage42 ENT DIAG=ON: read-only privilege probes on ksolite exports (no retval/param mutation)`
- 各 attach 日志：`[ENT DIAG] attached (read-only) ... ×5` + `[ENT DIAG] installed, hooked=5/5`
- `status-hook.ps1`：`consistency: OK (selfcheck.pids == attachedWps == ...)`、
  `selfcheck: N hook points OK, 0 not hit`（ent-diag 计 `'diag'` 合法态，不误报黄色）、
  `P0 hits: 344  non-whitelist polluted: 0  P2 polluted: 0`、`gateway: UP`。
- 真网关冒烟（非隔离）：`POST /privilege_auth/v2/can_use` → 200 全字段放行档位；
  `POST /office/v5/ai/ext/config/function_list`（样本 body）→ `code=0 list=1 functions=9 vip=False need_pay=False sym=pc_wps_decision`；
  `hook\wps_requests.jsonl` 已记录 can_use / function_list（`cookie` 头为空/`<redacted>`，无 sid 明文）。
- ENT DIAG 原生探针观测：本会话窗口内 5 个权益导出暂无调用记录（用户未触达 4 入口，
  4 入口点选因本会话 `systemInput: false` 无法执行，见 diag report）；
  `stage24_rewrite_8896.log` 显示 AI 相关 webview 拉起时 `tiance` / `aiapichatserverv5` 域名解析正常
  （P0 命中 5 次，无污染）。

---

## 四、回退方法

1. **网关桩整体关闭（不改代码）**：设环境变量 `DSH_ENTITLEMENT_STUB=0` 后重启网关
   （`hook\start-hook.bat stop` → 删除 `hook.stop` → `hook\start-hook.bat start`；
   注意 watchdog 需在设置了该变量的会话内重启才能继承）。关闭后 `/privilege_auth/v2/*` 与
   `function_list` 走原逻辑（404 / et-bridge），即可对照官方权益拦截行为。
2. **代码回退**：将上表所列 `.bak-dsh` / `.bak-dsh42` 覆盖回原文件（本机无 git，备份即回滚点），
   重启网关与 runner 即恢复 v1.1.0 行为。
3. **诊断关闭**：不带 `--ent-diag` 且不设 `DSH_ENT_DIAG` 即为默认关闭
   （selfcheck 中显示 `off`，不产生任何额外 Interceptor.attach）。
4. **回退官方 AI**：与既往阶段一致——`hook\start-hook.bat stop` + 停网关即可，
   官方权益拦截与官方 AI 全量恢复（桩只存在于本地网关进程内，WPS 侧零改动）。

---

## 五、遗留与后续（42-B 建议）

1. 4 入口实机点选诊断待物理输入（清单见 `hook\stage42_diag_report.md`）；
   点选后按 `[ENT DIAG] fn=... ret=... caller=...` 与 `wps_requests.jsonl` 的
   `/privilege_auth` 记录即可判 A/B/C/D 四类结论。
2. 若点选证实 Excel/PDF 部分入口为**原生前置拦截**（C 类：`CheckAIPrivilegeForbid` 返回 0 且未发
   can_use 即弹窗），则下一阶段需评估原生只读→改写链路（当前阶段未动任何原生返回值）。
3. `gateway\.cache\stage42\entry_cfg_687822.json` 为 PDF decision 模板；Excel/AI 工具箱若出现
   `pc_et_*` 类 conf_symbol 且前端渲染异常，按同样方法从对应 bundle 提取模板并经
   `DSH_ENTITLEMENT_TEMPLATE` 指定。
