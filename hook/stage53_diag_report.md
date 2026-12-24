# Stage 53 诊断报告（42-K，2026-12-24，v1.2.4）

## 一、目标与结论

- 目标：解决 stage52 定位的扫描件「全文总结」卡点——`kaichatclient.DLL` 经 QtPost 走 `/office/v5/ai/ext/file/*` 云端解析上传协议，旧网关 degraded 兜底不被客户端接受 → 分片循环（1p 2528 片 / 2p 1378 片）且无 `uploads/complete`，流程永远到不了本地 OCR/摘要路径。
- 结论：**已解决并实机闭环**。网关实现真实 ext/file 本地上传协议（uploads → parts → complete → info/cancel），客户端完整走通分片上传并进入 complete，随后按文本 PDF 同款路径 `sessions/create → upload_url_batch → PUT → kdocs_pdf_docsummerize` 出摘要。1p/2p 扫描夹具面板摘要均命中夹具正文关键词。

## 二、协议实测字段（关键发现，全部来自本阶段实机原文）

### 2.1 请求 shape（解密后顶层字段，gateway.log `[pdf-bridge] ext-file shape` 原文）

- `uploads`：`keys/len=[business_info:object, ext:3, file_name:13, file_scene:0, md5:32, session_info:object, size:number]`（AESGCM 解密后的直出 JSON；**未出现 event_data/action 包裹**，但解析层兼容两种 shape）。
- `parts`：`keys/len=[business_info:object, chunk_number:number, data:<base64len>, session_info:object, upload_id:30]`（upload_id 30 字符，如 `dsh-ext-1798086596578-6cnxjyy2`）。
- `complete`：与 parts 同构（upload_id + business_info/session_info）。
- 请求头：`x-encryption-algorithm: AESGCM`；uploads bodyLen=548、parts bodyLen=484~488（头/壳开销）。

### 2.2 分片行为（A4 兜底未被触发的实证）

- 网关在 uploads 响应返回 `data:{upload_id, chunk_size:4194304}` 后，**kaichatclient 认 chunk_size**：1p 实测 2 片（base64 data 长度 5,592,408 / 1,745,956 字符 ≈ 4.19MB+1.31MB 原始字节），2p 实测 3 片；**不再出现 2528/1378 次循环**。
- complete 后客户端立即进入既有文本 PDF 路径（`sessions/create → upload_url_batch → PUT /local/pdf-upload → kdocs_pdf_docsummerize`），未出现新的未知端点（A2 的「补新路由」未需要）。
- 网关响应字段以客户端实际消费为准的验证方式：`gateway.log` shape 行 + `wps_requests.jsonl` 序列 + KxSLog（`DSH_ENT_DIAG2=1` 可开，本阶段默认模式闭环未依赖该诊断）。

### 2.3 响应契约（本实现）

| 端点 | 响应 data |
|---|---|
| POST uploads | `{upload_id:"dsh-ext-<ts>-<rand>", chunk_size:4194304}`（不回 upload_file_id，防止客户端跳过分片） |
| POST uploads/parts | `{chunk_number:<n>}` |
| POST uploads/complete | `{upload_file_id:"dsh-file-<ts>-<rand>", file_id:同, upload_id, name, ext, size}` |
| GET info?upload_file_id= | `{name, ext, size, url:""}` |
| POST uploads/cancel | `{}` |

## 三、日志降噪实测对比（parts）

- 归档前（stage52 遗留 jsonl）：56.36MB / 45,634 行，其中 parts 22,410 行（扫描统计：uploads=8、parts=22410、complete=0、cancel=0）。
- 本阶段默认模式一轮 1p 点击：parts **2 片 → 1 条聚合摘要**（`aggregated:true, upload_id:"unknown"（body AESGCM 加密，明文 upload_id 不可解析，如实记录）, parts_count:2, first_at/last_at`）；2p：3 片 → 1 条摘要。本轮全程 `wps_requests.jsonl` 仅 14 行（对照 stage52 同场景 ~5057 行）。
- 聚合实现：`gateway\server.mjs` 同 upload_id 60s 窗口合并（`DSH_PARTS_AGG_WINDOW_MS` 可调）；SIGINT/SIGTERM 时冲刷。
- 归档：`hook\archive\wps_requests.oversize-20261224.log`（59,093,872 B = 56.36MB，45,634 行，扫描核验）；新文件从 0 开始。证据未删除，仅移动。

## 四、实机序列原文（默认模式）

1p（04:29:55–04:30:12）：
```
POST /privilege_auth/v2/can_use
GET  /office/v5/commons/security/encryption/info?app_key=ai
POST /office/v5/ai/ext/file/uploads
GET  encryption/info ×3
POST /office/v5/ai/ext/file/uploads/complete        ← stage52 卡点解除点
POST /office/v5/ai/sessions/create
GET  /office/v5/ai/generator/document/upload_url_batch?count=1
PUT  /local/pdf-upload/local-pdf-1798086599218-0
POST /office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize
```
gateway.log 关键行：
```
[pdf-bridge] ext-file shape uploads keys/len=[business_info:object,ext:3,file_name:13,file_scene:0,md5:32,session_info:object,size:number]
[pdf-bridge] ext-file uploads ok upload_id=dsh-ext-1798086596578-6cnxjyy2 file=scan_zh_en_1p ext=pdf declaredBytes=5503771
[pdf-bridge] ext-file shape parts keys/len=[business_info:object,chunk_number:number,data:5592408,session_info:object,upload_id:30]
[pdf-bridge] ext-file shape parts keys/len=[business_info:object,chunk_number:number,data:1745956,session_info:object,upload_id:30]
[pdf-bridge] ext-file complete ok upload=dsh-ext-1798086596578-6cnxjyy2 chunks=2 bytes=5503771 textLen=248 byOcr=true file_id=dsh-file-1798086599170-lxutbatw
```
pdf_ocr.log 新增行（1p）：
```
{"at":"2026-12-24T04:29:59.170Z","key":"ext-dsh-ext-1798086596578-6cnxjyy2","bytes":5503771,"contentType":"application/pdf","kind":"ext-upload","textLen":248,"byOcr":true,"langUsed":"zh-Hans-CN","elapsedMs":2054,"pages":[{"page":1,"chars":248}],"truncated":false,"chunks":2,"file_id":"dsh-file-1798086599170-lxutbatw"}
```
model_calls 新增（1p）：`{"at":"2026-12-24T04:30:12.566Z","path":"/office/v5/ai/aigc/completions/compose/kdocs-pdf/kdocs_pdf_docsummerize","model":"hy4flash-free[WorkBuddy,WorkBuddyIntl]","ms":11433,"ok":true,"degraded":false,"replyLen":654}`

2p（04:32:49–04:33:15）：ext-upload 行 `textLen=489, pages=[{page:1,chars:248},{page:2,chars:239}], chunks=3, elapsedMs=3700`；docsummerize `ms=17501 ok=true replyLen=1297`。

## 五、回退对照（03 截图轮次说明）

- 轮次 1（12:35:45）：watchdog 把带 `DSH_PDF_EXT_UPLOAD=0` 的意图改成了默认网关重启（父进程=watchdog）——**该轮实际跑的是默认网关，仍出摘要**；期间现象（面板仍摘要）如实说明根因，不作回退证据。
- 轮次 2（12:39，hook 全停）：点击后 delta=0，出现**官方权益弹窗**（`hook\stage53_shots\_probe_03_rollback_panelclosed.png` 后续帧 `_probe_04_entitlement_dialog`）——hook 停止即回官方的既有行为佐证。
- 轮次 3（12:41，hook 挂接 + 网关 pid 15396 带 `DSH_PDF_EXT_UPLOAD=0`，probe 实测返回旧 degraded 信封）：点击后序列 `can_use×1 → ext/file/uploads×1`（degraded）→ 无后续请求，面板「**服务器异常，请稍后重试**」——截图 `hook\stage53_shots\03_rollback_upload_off.png`，即任务书要求的回退对照。
- 恢复：默认环境重启（gateway 19644）+ `start-hook.bat start` → status 全绿；文本 PDF（stage47_test.pdf）冒烟通过（04_text_pdf_regression.png，replyLen=432 ok=true）。

## 六、已实现 / 未实现与边界

- 已实现：A1 uploads/parts/complete/info/cancel；A2 complete 后按文本 PDF 同款既有路径闭环（无需新增端点）；extractPdfContext/`findPdfTextById` 按 upload_file_id/file_id 取 OCR 正文（自测 [3/6] promptHasOcr=true）；B1 聚合；B2 归档；B3 自测 6/6；开关 `DSH_PDF_EXT_UPLOAD=0` 回退旧兜底。
- 边界/未决：
  1. 聚合摘要的 `upload_id` 在 AESGCM 加密 body 下解析为 `unknown`（除非后续在 shouldLog 处解密，收益低未做）。
  2. uploads/complete 的双路由现象：ext complete 后客户端仍走 PUT /local/pdf-upload 重新上传同一 PDF（两次本地 OCR：ext-upload 2054ms + local-upload 1690ms）；这是客户端官方路径固有形态，OCR 结果一致，未拦截优化（如需可后续把 PUT 路径在 ext 缓存命中时短路）。
  3. `getLatestUploadedPdfText` 兜底在双上传下以最近一次（PUT 版本）为准，与 ext file_id 文本一致。
  4. kaichatclient 未发过 cancel（Esc 后面板直接关闭）；cancel 分支已实现并有脚本级覆盖路径。
  5. MANIFEST 快照排除 `hook\archive\`（*.log 规则已覆盖）。
