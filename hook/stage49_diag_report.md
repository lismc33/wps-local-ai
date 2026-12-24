# Stage 49（42-G）诊断报告 — Excel「AI 条件格式」客户端渲染闭环

- 日期：2026-12-23
- 基线版本：WPS Office `12.1.0.30323`（`et.exe` pid 16268）
- 探针模式：`DSH_ENT_DIAG=1` + `DSH_ENT_DIAG2=1`（全程只读；地址 = 模块基址 + RVA，来自 `hook\stage49_dis.py` 静态分析）
- 结论先行：**根因已定位并修复**。`ketaiconditionalformat.dll` 的 `qingqiu_codex` 响应路径（RVA `0x2da00` → `0x2e530` → 虚调用 `0x2d190`）**不去除 ``` 代码围栏、且无条件在脚本尾部追加 `Macro();` 后整体执行**。stage48 版网关返回 `\`\`\`javascript\n...\nMacro();\n\`\`\`` 导致客户端执行 `围栏+函数+第二个Macro();` 的非法 JS（`jsInvalid` 分支，返回值 0），规则从未落表。改为返回纯 JS（`function Macro(){...}`，无围栏、无尾部调用）后，`vcall` 返回 1，条件格式真正写入（COM `FormatConditions.Count=1`，A6:A10 标红）。

---

## 一、静态分析（hook\stage49_dis.py，只读）

`ketaiconditionalformat.dll`（1,403,384 B，导出仅 `initPlugin`）关键字符串交叉引用：

| 字符串 | RVA | 交叉引用（RVA） | 所在函数 |
|---|---|---|---|
| `excel_js_res` | 0xfc4d0 | 0x84fbb | `parse_qingqiu_codex`（0x84c60） |
| `qingqiu_codex` | 0xd2a90 | 0x2dae2 / 0x849c9 / 0x84c92 | 响应分发 + 解析 |
| `Macro();` | 0xd2d88 | 0x2e5b5 / 0x3bb15 | 执行器 + 包装器 |
| `\bfunction\s+Macro\s*\(` | 0x2d3xx 引用 | 0x3bcd1 | `wrap_and_exec`（0x3ba10） |
| ` ```.*?\n((?:.|\n)*)``` `（围栏正则） | — | 0x3bd42 / 0x3c25d | 仅 `wrap_and_exec` / `is_valid_js` 使用 |
| `FormatConditions.Add` | 0xd2aa0 | 0x2d1af / 0x3c1b1 | **虚执行器（0x2d190）** 与 `is_valid_js` |
| `jsExecFailed` | 0xd41c0 | 0x38a94 | `exec_js_handler`（0x384d0，handler-JS 路径，本场景不走） |
| `formatcondition_mark` | 0xcf038 | 0x6edc | 提问携带 |
| `formatcondition_decision` | 0xd20c8 | 0x1a011 / 0x2e71e | 决策/状态事件 |

### 1.1 响应消费路径（实机探针逐跳证实）

1. `resp_handler`（0x84290，kaichatclient 回调）：取 `data` → `biz_info` → `model_type`；
   - `model_type == "qingqiu_codex"` → `parse_qingqiu_codex`（0x84c60）；
   - `parse_qingqiu_codex`：取 `biz_info.data` → `excel_js_res` → `output`，把 `output` 写回 `biz_info`（`WScript` 写法：`??4QString` 直接赋值），返回 `[&biz_info]`；
   - `model_type == "minimax"` → 走另一分支（本次未触发）。
2. 分发回调（0x2ea80）注册 `handle_qingqiu_result`（0x2da00）。
3. `handle_qingqiu_result`：比对任务 ID → 0x2e160 解析结果 → `qingqiu_codex` 分支把字符串 push 进待执行队列（0x2db99 `mov rdx,[rbp+6f]`），然后 `exec_pending_scripts`（0x2e530）。
4. `exec_pending_scripts`：`self+0x10` 是虚表（`vt+0x28` = 执行器 0x2d190），取 `self+0x100..0x108` 待执行队列 → `str_append`（0x2b970）拼接 **`Macro();`** → 虚调用执行器 `vt+0x28`（实机解析 `fn=0x7ffbf22cd190 = ketaiconditionalformat+0x2d190`，`pendingVecCount=1`）。
5. **执行器 0x2d190（脚本内嵌 JS 宿主）**：
   - `QString(script).indexOf("FormatConditions.Add") == -1` → 直接返回 false（`jsInvalid` 语义）；
   - 否则 `KxApplication::coreApplication → IKApplication vtbl+0x428 → vtbl+0x100` 拿 JS 运行时对象，`vtbl+0x58` 调用 `eval(utf16(script))`（参数：`(JSObject, scriptPtr, 1, &errorState)`），返回 `errorState >= 0`；
   - **没有任何去围栏 / 提取 `function Macro` 的预处理**（围栏正则只存在于 0x3ba10/0x3c0f0，即 handler-JS 路径，`qingqiu_codex` 路径不走）。
6. 执行成功 → `finalize_state`（0x3c70）+ `emit_state`（0x3c00）+ 面板 `formatcondition_decision` 事件 →「完成」按钮亮起；失败 → `handle_qingqiu_result` 尾部 toast「Conditional format marking failed」（0x2dcf0）。

### 1.2 stage48 失败形态（探针实测原文）

```
ketaicf!parse_qingqiu_codex leave out="```javascript\nfunction Macro() {...}\nMacro();\n```"
ketaicf!exec_pending_scripts enter #1 self=0x1cbfc1f30a0 vt=0x7ffbf2371c50 fn=0x7ffbf22cd190 pendingVecCount=1
ketaicf!vcall_execjs enter #1 arg1="```javascript\nfunction Macro() {...}\nMacro();\n```Macro();"
ketaicf!vcall_execjs leave #1 ret=0          ← 执行失败（含围栏 + 第二个 Macro();）
ketaicf!handle_qingqiu_result leave ret=-1
```

### 1.3 stage49 修复后形态（探针实测原文）

```
ketaicf!parse_qingqiu_codex leave out="function Macro() {\nvar rng = ...Range(\"A1:A10\");\n...Interior.Color = 255;\nfc.Font.Color = 16777215;\n}"
ketaicf!exec_pending_scripts enter #2 self=0x1cbfc1f30a0 ... fn=0x7ffbf22cd190 pendingVecCount=1
ketaicf!vcall_execjs enter #2 arg1="function Macro() {...}\n}Macro();"
ketaicf!vcall_execjs leave #2 ret=1          ← 执行成功
ketaicf!finalize_state enter #1 / leave ret=0
ketaicf!exec_pending_scripts leave ret=0
COM: FormatConditions.Count=1  type=1 op=5 f1==50 interior=255 font=16777215 appliesTo=$A$1:$A$10
```

## 二、WPS JS 宏 API 独立验证（COM 实测）

| 项 | 结论 |
|---|---|
| `Application.ActiveSheet` | 可用（JS 宏作用域内；COM 侧同一对象模型） |
| `Range("A1:A10").FormatConditions.Add(1, 5, "50")` | 可用；`Type 1=xlCellValue`、`Operator 5=xlGreater`、`Formula1="50"`（客户端面板显示 `单元格值 大于 =50`） |
| `Interior.Color` | **BGR 长整型**：红色 = `255`（0x0000FF）。旧值 13551615（0xCEC7FF）实际为浅粉 (255,199,206)，非红色 |
| `Font.Color` | 同为 BGR：白色 = `16777215`；旧值 255 是红字（在红底上不可见） |
| 规则落表证据 | `FormatConditions.Count=1`，`AppliesTo=$A$1:$A$10`，A6/A7/A10 渲染像素 `(230,1,1)`，A1–A5 保持底色 |

## 三、诊断基础设施改动（只读，`DSH_ENT_DIAG2=1` 时生效）

- `hook\stage24_rewrite.js` ENT_DIAG2 扩展：
  - `ksolite!KxLoggerLite::writeInfo/writeError/writeWarning` 全部挂接并放宽过滤（覆盖 `kxetaicf`、`formatcondition`、`Macro`、`script`、`execute` 等）；
  - 新增 `kshell!KxLogger::writeInfo/writeError`（QString 版）只读探针；
  - 新增 `ketaiconditionalformat.dll` 管线 17 点只读探针（`resp_handler` / `parse_qingqiu_codex` / `handle_qingqiu_result` / `exec_pending_scripts`（含运行时虚表解析与 `vcall_execjs` 子挂钩）/ `exec_js_handler` / `wrap_and_exec` / `is_valid_js` / `check_js` / `build_script_str` / `pending_erase` / `else_exec` / `else_parse_result` / `emit_state_a` / `finalize_state` / `ui_msg` / `str_append` 等）；
  - 探针全部 `try/catch` + 只读 + 上限 220 条，不改任何原生返回值；默认模式（无 DIAG 环境变量）零行为差异。
- 新增静态分析工具 `hook\stage49_dis.py`（xref/func/strings/callers，仅读安装目录 DLL 字节）。

## 四、验证矩阵

| 验证 | 结果 |
|---|---|
| 修复前 4 次实机提交（围栏版响应） | `vcall ret=0`，COM `FormatConditions.Count=0`（复现 stage48 未决问题） |
| 修复后实机提交（纯 JS 响应） | `vcall ret=1` → `finalize_state` → COM `Count=1`，A6:A10 标红，弹窗预览面板出现（区域 `$A$1:$A$10` / 规则 `单元格值 大于 =50` / 格式红底白字），点「完成」后规则保留 |
| 新建空白工作簿复验（默认模式） | 模型调用 `ok=true`（35.3s），规则 1s 内落表，`fc=1` |
| 「已完成标记」提示条 | 点「完成」后 0.15–1.3s 内 5 张连拍未捕获到可见提示条（提示条可能极短或位于焦点窗口外）；**验收以 COM 规则实测为准**（任务书允许：如仍不出现，以 COM 规则生效为准并说明） |
| 模型偶发 VBA | `isValidCondFmtJs` 拒绝 → 确定性回退 JS（本阶段已在 `et-bridge.mjs` 修正颜色语义） |
