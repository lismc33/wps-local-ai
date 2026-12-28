#!/usr/bin/env node
// stage66d_selftest.mjs — Stage 66-D 隔离自测（不连真实 COM，用 mock stdin/stdout JSON）
// 覆盖：
//   1. 选区约束 prompt 组装（单列 values / 多列 matrix / refColumns / 无选区回退）
//   2. 严格 JSON 解析 / TSV 回退 / 单列禁 Markdown 表格解析
//   3. 行数校验：多则截断提示、少则报错不写
//   4. handleEtAi: /api/et/selection, /api/et/write-selection (mode=selection&strict, dryRun), /api/et/undo (app / snapshot), /api/v2/chat/completion (selection -> system prompt + expected)
//   5. 自动填入开关、单次写回与 auto/undone 状态机、双 submit 去重
//   6. PS1 脚本 ASCII-only + CRLF 静态契约

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { handleEtAi, isEtAiPath, buildSelectionSystemPrompt } from "./et-bridge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
let failures = 0;
let checks = 0;

function assert(cond, label) {
  checks++;
  if (cond) {
    console.log(`PASS ${label}`);
  } else {
    failures++;
    console.error(`FAIL ${label}`);
  }
}

function extractBlock(source, startMarker, endMarker) {
  const s = source.indexOf(startMarker);
  const e = source.indexOf(endMarker, s);
  if (s < 0 || e < 0) return null;
  return source.slice(s, e + endMarker.length);
}

function extractVarJoined(source, varName) {
  const start = source.indexOf(`var ${varName} = [`);
  if (start < 0) return null;
  const end = source.indexOf('].join("\\n");', start);
  if (end < 0) return null;
  const expr = source.slice(start, end + '].join("\\n");'.length);
  return new Function(`${expr} return ${varName};`)();
}

function makeMockReqRes(bodyObj) {
  const req = { headers: {} };
  let statusCode = 200;
  let outBody = null;
  const res = {
    writeHead(st) { statusCode = st; },
    end(txt) {
      try { outBody = JSON.parse(txt); } catch { outBody = txt; }
    }
  };
  const deps = {
    readText: async () => (bodyObj ? JSON.stringify(bodyObj) : ""),
    sendJson: (_res, st, obj) => { statusCode = st; outBody = obj; },
    config: {},
    getModel: () => ({ name: "mock-66d-model" }),
    callModel: async (_cfg, msgs) => {
      deps._lastMessages = msgs;
      return { reply: JSON.stringify({ summary: "已生成8条卖点", values: ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8"] }) };
    }
  };
  return { req, res, deps, getResult: () => ({ statusCode, outBody }) };
}

const hookJs = readFileSync(join(ROOT, "hook", "stage31_network.js"), "utf8");
const et = extractVarJoined(hookJs, "etEntShim");
assert(typeof et === "string" && et.length > 5000, "S1 etEntShim 提取成功");

const buildPromptFn = new Function(`return (${extractBlock(et, "/* dsh-e06-prompt:start */", "/* dsh-e06-prompt:end */").replace(/\/\*[\s\S]*?\*\//g, "").trim()})`)();
const parseFn = new Function(`return (${extractBlock(et, "/* dsh-e06-parse:start */", "/* dsh-e06-parse:end */").replace(/\/\*[\s\S]*?\*\//g, "").trim()})`)();
const validateFn = new Function(`return (${extractBlock(et, "/* dsh-e06-validate:start */", "/* dsh-e06-validate:end */").replace(/\/\*[\s\S]*?\*\//g, "").trim()})`)();
const dedupFn = new Function(`return (${extractBlock(et, "/* dsh-e06-submit:start */", "/* dsh-e06-submit:end */").replace(/\/\*[\s\S]*?\*\//g, "").trim()})`)();
const smFn = new Function(`return (${extractBlock(et, "/* dsh-e06-sm:start */", "/* dsh-e06-sm:end */").replace(/\/\*[\s\S]*?\*\//g, "").trim()})`)();
const afBlock = extractBlock(et, "/* dsh-e06-autofill:start */", "/* dsh-e06-autofill:end */").replace(/\/\*[\s\S]*?\*\//g, "").trim();
const { isE06AutoFillEnabled, setE06AutoFillEnabled } = new Function(`${afBlock}; return { isE06AutoFillEnabled, setE06AutoFillEnabled };`)();

/* ---------- 1. 选区约束 Prompt 组装 ---------- */
const sel1 = {
  ok: true,
  sheet: "销售数据",
  address: "J2:J9",
  row0: 2,
  col0: 10,
  rows: 8,
  cols: 1,
  isEmpty: true,
  refColumns: [{ col: "C", header: "产品名称", samples: ["智能网关标准版", "智能网关专业版", "文档解析插件", "智能网关专业版", "离线OCR组件", "文档解析插件", "智能网关标准版", "智能网关专业版"] }]
};
const p1 = buildPromptFn("为每个产品生成一句不超过 20 字的中文卖点", sel1);
assert(
  p1.includes("J2:J9") && p1.includes("共 8 行 1 列") && p1.includes("参考列 C（产品名称）") &&
  p1.includes("智能网关标准版") && p1.includes('"values"') && p1.includes("正好 8 项") && p1.includes("禁止 Markdown"),
  "S2 单列选区约束 prompt 组装（含 refColumns 与 rows=8 锁死）"
);

const sel2 = { ok: true, sheet: "销售数据", address: "J2:K5", row0: 2, col0: 10, rows: 4, cols: 2, isEmpty: true, refColumns: [] };
const p2 = buildPromptFn("生成卖点与标签", sel2);
assert(
  p2.includes("J2:K5") && p2.includes("共 4 行 2 列") && p2.includes('"matrix"') && p2.includes("正好 4 行、每行正好 2 列"),
  "S3 多列选区约束 prompt 组装（matrix 二维数组契约）"
);

const pNoSel = buildPromptFn("为每个产品生成卖点", { ok: false, error: "no selection" });
assert(pNoSel === "为每个产品生成卖点", "S4 无选区时退回原始 prompt");

/* ---------- 2. 严格 JSON 解析 / TSV 回退 / 单列禁 Markdown ---------- */
const j1 = parseFn('{"summary":"已生成","values":["卖点1","卖点2","卖点3"]}', "", sel1);
assert(Array.isArray(j1) && j1.length === 3 && j1[0] === "卖点1" && j1[2] === "卖点3", "S5 严格 JSON values 解析优先");

const j2 = parseFn('```json\n{"summary":"多列","matrix":[["卖点A","高毛利"],["卖点B","稳定"]]}\n```', "", sel2);
assert(Array.isArray(j2) && j2.length === 2 && j2[0] === "卖点A\t高毛利" && j2[1] === "卖点B\t稳定", "S6 严格 JSON matrix 解析（多列 TAB 归一）");

const tsvFallback = parseFn("1. 稳定接入低成本\n2. 高并发高扩展\n3. 本地离线安全", "", sel1);
assert(Array.isArray(tsvFallback) && tsvFallback.length === 3 && tsvFallback[0] === "稳定接入低成本", "S7 非 JSON 时逐行回退解析");

const mdOnSingleCol = parseFn(
  "| 产品名称 | 卖点 |\n| --- | --- |\n| 网关标准版 | 稳定接入 |\n| 网关专业版 | 高并发 |\n| 解析插件 | 精准提取 |\n| OCR组件 | 本地离线 |",
  "生成卖点",
  sel1
);
assert(
  Array.isArray(mdOnSingleCol) && mdOnSingleCol.length === 0 && mdOnSingleCol.every((x) => !x.includes("\t")),
  "S8 单列选区(cols===1)禁止 Markdown 表格解析（彻底消除 4行2列 溢列根因）"
);

/* ---------- 3. 行数校验：多则截断、少则报错不写 ---------- */
const vTrunc = validateFn(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10"], sel1);
assert(vTrunc.ok === true && vTrunc.values.length === 8 && vTrunc.truncated === 2 && vTrunc.error === "", "S9 行数多于选区时截断并记录 truncated=2");

const vShort = validateFn(["a1", "a2", "a3", "a4", "a5"], sel1);
assert(vShort.ok === false && vShort.values.length === 0 && vShort.error === "行数不足 expected=8 got=5", "S10 行数少于选区时报错不写（expected=8 got=5）");

const vExact = validateFn(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"], sel1);
assert(vExact.ok === true && vExact.values.length === 8 && vExact.truncated === 0 && vExact.error === "", "S11 行数与选区一致时正常通过");

/* ---------- 4. 网关端点：/api/et/selection, write-selection (strict/dryRun), undo (app/snapshot), completion (expected) ---------- */
assert(isEtAiPath("/api/et/selection") && isEtAiPath("/api/et/undo"), "S12 isEtAiPath 路由表包含 /api/et/selection 与 /api/et/undo");

{
  const { req, res, deps, getResult } = makeMockReqRes(null);
  deps.runEtSelectionInfo = async () => sel1;
  await handleEtAi(req, res, "/api/et/selection", deps);
  const { outBody } = getResult();
  assert(outBody.ok === true && outBody.address === "J2:J9" && outBody.rows === 8 && outBody.cols === 1 && outBody.isEmpty === true, "S13 GET /api/et/selection 返回选区只读信息");
}

{
  let capturedStdin = null;
  const { req, res, deps, getResult } = makeMockReqRes({
    values: ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8"],
    force: false,
    mode: "selection",
    rows: 8,
    cols: 1,
    strict: true
  });
  deps.runEtWriteRange = async (payloadStr) => {
    capturedStdin = JSON.parse(payloadStr);
    return { ok: true, written: 8, rows: 8, cols: 1, target: "J2:J9", mode: "selection", strict: true, snapshotId: "snap-test-1" };
  };
  await handleEtAi(req, res, "/api/et/write-selection", deps);
  const { outBody } = getResult();
  assert(
    capturedStdin && capturedStdin.mode === "selection" && capturedStdin.strict === true &&
    capturedStdin.rows === 8 && capturedStdin.cols === 1 &&
    outBody.ok === true && outBody.target === "J2:J9" && outBody.written === 8 && outBody.snapshotId === "snap-test-1",
    "S14 POST /api/et/write-selection 透传 mode=selection&strict&rows=8&cols=1 并返回 snapshotId"
  );
}

{
  let capturedDry = null;
  const { req, res, deps, getResult } = makeMockReqRes({
    values: ["v1", "v2"],
    mode: "selection",
    rows: 2,
    cols: 1,
    strict: true,
    dryRun: true
  });
  deps.runEtWriteRange = async (payloadStr) => {
    capturedDry = JSON.parse(payloadStr);
    return { ok: true, dryRun: true, mode: "selection", strict: true, rows: 2, cols: 1, target: "J2:J3", matrix: [["v1"], ["v2"]] };
  };
  await handleEtAi(req, res, "/api/et/write-selection", deps);
  const { outBody } = getResult();
  assert(
    capturedDry && capturedDry.dryRun === true && outBody.ok === true && outBody.dryRun === true && Array.isArray(outBody.matrix) && outBody.matrix.length === 2,
    "S15 POST /api/et/write-selection dryRun 只返回预览矩阵不落表"
  );
}

{
  // Undo path 1: Application.Undo succeeds
  const { req, res, deps, getResult } = makeMockReqRes({ snapshotId: "snap-test-1" });
  deps.runEtUndo = async (payloadStr) => {
    const p = JSON.parse(payloadStr);
    assert(p.snapshotId === "snap-test-1" && p.snapshotPath.includes("snap-test-1.json"), "S16a /api/et/undo 传入 snapshotId 与 snapshotPath");
    return { ok: true, mode: "app", target: "J2:J9", snapshotId: "snap-test-1" };
  };
  await handleEtAi(req, res, "/api/et/undo", deps);
  const { outBody } = getResult();
  assert(outBody.ok === true && outBody.mode === "app" && outBody.target === "J2:J9", "S16b /api/et/undo 路径 1（Application.Undo 成功）");
}

{
  // Undo path 2: snapshot fallback
  const { req, res, deps, getResult } = makeMockReqRes({ snapshotId: "snap-test-2" });
  deps.runEtUndo = async () => ({ ok: true, mode: "snapshot", target: "J2:J9", rows: 8, cols: 1, snapshotId: "snap-test-2" });
  await handleEtAi(req, res, "/api/et/undo", deps);
  const { outBody } = getResult();
  assert(outBody.ok === true && outBody.mode === "snapshot" && outBody.target === "J2:J9", "S17 /api/et/undo 路径 2（snapshot 回退成功）");
}

{
  // /api/v2/chat/completion with selection -> strong system prompt + expected:{rows,cols}
  const { req, res, deps, getResult } = makeMockReqRes({
    submit_src: "enter",
    selection: { rows: 8, cols: 1, address: "J2:J9" },
    msg_body: { message: { role: "user", content: "生成卖点", content_type: "text" } },
    biz_body: { function_code: "CHAT", billing_data: { intention_code: "wps_et_assistant_chat" } }
  });
  await handleEtAi(req, res, "/api/v2/chat/completion", deps);
  const { outBody } = getResult();
  const sysMsg = deps._lastMessages && deps._lastMessages[0] && deps._lastMessages[0].content || "";
  assert(
    sysMsg.includes("共 8 行 1 列") && sysMsg.includes("严格合法的 JSON") &&
    outBody?.data?.expected?.rows === 8 && outBody?.data?.expected?.cols === 1,
    "S18 /api/v2/chat/completion 带 selection 时注入强约束系统提示并回带 expected:{rows,cols}"
  );
}

assert(buildSelectionSystemPrompt({ rows: 4, cols: 2, address: "J2:K5" }).includes("matrix"), "S19 buildSelectionSystemPrompt 多列使用 matrix 契约");

/* ---------- 5. 自动填入开关 + 状态机（auto/written/undone） + 双 submit 去重 ---------- */
{
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v))
  };
  assert(isE06AutoFillEnabled(mockStorage) === true, "S20 自动填入开关默认开启");
  setE06AutoFillEnabled(mockStorage, false);
  assert(isE06AutoFillEnabled(mockStorage) === false, "S21 自动填入开关可关闭并持久化");
  setE06AutoFillEnabled(mockStorage, true);
  assert(isE06AutoFillEnabled(mockStorage) === true, "S22 自动填入开关可重新开启");
}

{
  // State machine: auto -> written -> undone, single-shot guard
  const states = [];
  const calls = [];
  const wb = { values: ["v1", "v2"], status: "ready", selection: { ok: true, rows: 2, cols: 1, address: "J2:J3" } };
  const ctrl = smFn(
    (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/api/et/undo")) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, mode: "snapshot", target: "J2:J3" }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, target: "J2:J3", written: 2, snapshotId: "snap-99" }) });
    },
    "http://127.0.0.1:8788",
    (w) => states.push(w.status)
  );
  await ctrl(wb, false, { auto: true });
  const dup = await ctrl(wb, false, { auto: true });
  await ctrl.undo(wb);
  assert(
    states.join("->") === "auto->written->undone" &&
    dup.ignored === true &&
    calls.length === 2 &&
    calls[0].body.mode === "selection" && calls[0].body.strict === true && calls[0].body.rows === 2 && calls[0].body.cols === 1 &&
    calls[1].url.endsWith("/api/et/undo") && calls[1].body.snapshotId === "snap-99",
    "S23 写回状态机：auto -> written -> undone 单次写回与撤销完整闭环"
  );
}

{
  // Double submit dedup (enter + button within window or while busy)
  const dedup = dedupFn(3000);
  const r1 = dedup.tryAcquire("生成卖点", "enter", 1000);
  const r2 = dedup.tryAcquire("生成卖点", "button", 1050);
  dedup.release();
  const r3 = dedup.tryAcquire("生成卖点", "button", 1500);
  const r4 = dedup.tryAcquire("生成卖点", "enter", 4500);
  assert(
    r1.ok === true && r1.src === "enter" &&
    r2.ok === false && r2.reason === "busy" &&
    r3.ok === false && r3.reason === "duplicate" &&
    r4.ok === true && r4.src === "enter",
    "S24 双 submit 去重（Enter 与 button 并发/窗口内仅放行一次）"
  );
}

/* ---------- 6. 静态契约：UI 文案与 PS1 ASCII-only + CRLF ---------- */
assert(
  et.includes("全部接受") && et.includes("放弃") && et.includes("撤销") &&
  et.includes("未获取到选区，将按文本行数写入") && et.includes("已按选区行数截断") &&
  et.includes("data-dsh-e06-preview") && et.includes("data-dsh-e06-undo"),
  "S25 浮窗内联预览、全部接受/放弃、撤销与提示文案完整"
);

for (const rel of ["gateway/et-selection-info.ps1", "gateway/et-write-range.ps1", "gateway/et-undo.ps1"]) {
  const full = join(ROOT, rel);
  const okExists = existsSync(full);
  const buf = okExists ? readFileSync(full) : Buffer.alloc(0);
  let nonAscii = 0;
  for (const b of buf) if (b > 127) nonAscii++;
  const txt = buf.toString("ascii");
  const hasLfOnly = /(^|[^\r])\n/.test(txt);
  assert(okExists && nonAscii === 0 && !hasLfOnly, `S26 ${rel} 存在且为 ASCII-only + CRLF`);
}

console.log(`\nSTAGE66D SELFTEST: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
console.log("ALL STAGE66D SELFTEST CHECKS PASSED");
