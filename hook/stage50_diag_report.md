# Stage 50（42-H1/H2，v1.2.2）诊断报告 — 扫描件 OCR 与日志落盘

- 日期：2026-12-23/24（本地时间）
- 范围：v1.2.2 =「发布快照修正 + 缺失证据补齐 + 文档对齐」，不改核心行为；OCR 为本版本唯一核心能力补充（stage50，任务书 42-H1 要求项）。
- 结论：**扫描件 OCR 全链路打通 ✅（图片页 / 扫描 PDF 逐页 / OCR 正文进入本地模型）+ 网关控制台日志落盘 ✅ + OCR 审计日志 ✅ + stage50 OCR 自测 5/5 + 网关日志镜像自测 PASS + 全量回归 15/15 EXIT=0 + verify-after-upgrade `OK=30 RETEST=0 FAIL=0` + status-hook 全绿。**

---

## 一、背景与目标

v1.2.1 已知限制 8：扫描版纯图片 PDF（无嵌入文字流）纯 JS 文本提取拿不到正文，「全文总结」降级。42-H1 任务书要求：
1. 新增 `gateway\extract-winocr.ps1`（独立脚本，非 `-Command` 内联），Windows.Media.Ocr 本地离线 OCR，2× 预放大；
2. `pdf-bridge.mjs` local-upload 分支对扫描 PDF/图片走 OCR，OCR 正文进入 `getLatestUploadedPdfText()` 供 `docsummerize` 使用；
3. 总超时 20s（`DSH_PDF_OCR_TIMEOUT_MS`），失败/超时优雅回退（`byOcr:false`）；
4. OCR 审计日志 `hook\pdf_ocr.log`（`DSH_PDF_OCR_LOG` 可覆盖）；
5. 网关控制台日志落盘 `DSH_GATEWAY_LOG`（默认 `hook\gateway.log`）；
6. 新增 `gateway\stage50_ocr_selftest.mjs`（≥4 项断言，隔离环境变量）。

## 二、实现要点与真机修正

### 2.1 `gateway\extract-winocr.ps1`（新增，纯 ASCII，UTF-8 无 BOM）

- 入参 `-ImagePath`（必填）、`-MaxDim`（默认 3200，2× 放大后长边钳制）。
- WinRT 投影：`Add-Type System.Runtime.WindowsRuntime` + 反射 `AsTask` 泛型包装（与 v1.2.1 内联片段同源）；`BitmapDecoder.GetSoftwareBitmapAsync` 使用 **5 参重载** `(Bgra8, Premultiplied, BitmapTransform, ExifOrientationMode.RespectExifOrientation, ColorManagementMode.DoNotColorManage)`。
- **2× 预放大**：`BitmapTransform.ScaledWidth/ScaledHeight`（3200 钳制）；transform 路径不可用时回退 0 参原始解码。
- 引擎挑选（真机修正）：本机 PS 5.1 投影下 `OcrEngine.RecognitionLanguage` 属性为 null，`TryCreateFromUserProfileLanguages` 的语言 tag 不可读；改为从 `AvailableRecognizerLanguages`（`Language.LanguageTag` 可读，本机实测 `en-US,zh-Hans-CN`）+ 显式 `zh-Hans-CN` / `en-US` 探针构造候选，按 tag 去重后逐引擎识别取**最长文本**；`langUsed` 恒为非空字符串（多引擎全失败时 `ok:false`）。
- 输出**单行紧凑 JSON**：`{ok, langUsed, lines, chars, width, height, text}`；无字/失败输出 `{ok:false,error,...}` 且 exit 1/2；不输出任何 Cookie/token。
- 真机冒烟：760×300 中英混排文本图 → 1520×600（2×）→ 2.4s 识别成功（`langUsed=zh-Hans-CN`，chars=159）。

### 2.2 `gateway\pdf-bridge.mjs`（.bak-dsh51 备份）

- 原 8s `-Command` 内联 OCR 片段（无放大、无语言优选、无逐页）替换为 `extractTextByPageWinOcr(savedPath, isPdf)`：
  - 图片：直接 `runWinOcrOnImage()`（`powershell.exe -File extract-winocr.ps1`，单页 8s）；
  - 扫描 PDF：便携 `runtime\static-python\python.exe`（`DSH_PDF_OCR_PYTHON` 可覆盖；回退 runtime\python / PATH python）+ PyMuPDF 1.5× 栅格化（`page-%04d.png`，3200 钳制）→ 逐页 OCR；默认前 6 页（`DSH_PDF_OCR_MAX_PAGES`），总预算 20s（`DSH_PDF_OCR_TIMEOUT_MS`），超时/超页 `truncated:true`；临时 PNG 用 `mkdtemp` + finally 清理；
  - 多页语言取众数 `langUsed`；全文 12000 字符封顶；`byOcr = text.length>0`。
- local-upload 分支追加 `appendPdfOcrLog()`：`{at, key, bytes, contentType, kind, textLen, byOcr, langUsed, elapsedMs, pages[], truncated[, error]}` → `DSH_PDF_OCR_LOG`（默认 `hook\pdf_ocr.log`），**绝不落 OCR 全文/Cookie/token**；日志失败不影响上传响应。
- stdout 行升级：`[pdf-bridge] local-upload key=... textLen=... byOcr=true langUsed=zh-Hans-CN elapsedMs=3646`。
- 开关回退：`DSH_PDF_LOCAL_OCR=0` 完全关闭 OCR（回退 v1.2.1 行为：扫描件返回降级提示）。

### 2.3 `gateway\server.mjs`（.bak-dsh51 备份）

- `DSH_GATEWAY_LOG`（默认 `<DSH_HOOK_DIR|ROOT>\hook\gateway.log`）：包装 `console.log/console.error` 镜像文本行（`[ISO时间] 前缀`），stdout/stderr 行为不变；写盘走 promise 链防交错；轻量脱敏正则（`api_key|token|cookie|authorization|wps_sid = 值 → ***`）；自测可用 `DSH_GATEWAY_LOG` 指向临时文件。

## 三、真机 OCR 证据（冒烟 + 自测夹具）

| 项 | 结果 |
|---|---|
| 引擎可用性（PS 5.1 子进程） | `AvailableRecognizerLanguages = en-US,zh-Hans-CN`；两引擎均可创建 |
| 冒烟图（760×300 中英混排） | `{"ok":true,"langUsed":"zh-Hans-CN","chars":159,...}`，2.4s |
| 自测夹具（820×420 GDI+ 文本图 → PyMuPDF 无文字层 PDF） | 图片 textLen=146（2.4s）；扫描 PDF textLen=147、pages=[{page:1,chars:147}]（3.6s） |
| 误字率观察（合成清晰文本） | OCR 结果含字符切分/替换噪声（如 `DSH5OCR→DSH50CR`、`0 n`），已在验收「已知限制」如实记录；对 LLM 摘要场景可用性经 [4/5] 断言证实 |
| OCR 全文去向 | 仅 `recordPdfUpload` 内存（5min TTL、12 页、12000 字符）与模型 prompt，不落任何磁盘日志 |

## 四、问题与修正记录

1. `BitmapOutputOption` 类型不存在 → 真机反射确认 5 参重载后改用 `ExifOrientationMode`/`ColorManagementMode`。
2. `RecognitionLanguage.LanguageTag` 投影为 null → 改用 `AvailableRecognizerLanguages` + 显式探针（见 2.1）。
3. 便携 `runtime\python` 无 PIL → `stage50_ui.py` 截图改为纯 GDI32（CreateDIBSection + GetDIBits + zlib PNG 编码），并补 `windows/find/focus` 窗口枚举子命令。
4. `wintypes.BITMAPINFO` 在便携 Python 缺失 → 脚本内自定义 ctypes 结构体。
5. 06_whatsnew 弹窗：冷启动/主页未自动弹出「新特性」，入口在主页右上 ⚙ 菜单「新功能介绍」（见验收 §截图）。

## 五、遗留

- OCR 误字率对低质量扫描件（倾斜/低对比/手写）无改进手段（不引入第三方 OCR 引擎，保持零依赖）；
- `wpp`/`et` 图片类上传不走本 OCR（仅 PDF AI local-upload 分支）；
- PyMuPDF 栅格化 15s 与 OCR 总预算 20s 并行约束：超大扫描件（>6 页）只会前 6 页入正文（`truncated:true` 如实标注）。
