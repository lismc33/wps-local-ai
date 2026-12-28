// stage66_selftest.mjs — stage66 三项增强的静态契约与解析逻辑自测
// 覆盖：
//   A. hook/stage31_network.js v66 标记与 lingxi 残留精确选择器（任务一）
//   B. W-19 深度思考桥接链路（config-ui 轮询 → dsh-word-deep-think → deepThink 字段）
//   C. E-06 写入选区链路（parseE06Values 解析 + /api/et/write-selection + COM 脚本）
// 用法：node gateway/stage66_selftest.mjs

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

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
  const fn = new Function(`${expr} return ${varName};`);
  return fn();
}

const hookJs = readFileSync(join(ROOT, "hook", "stage31_network.js"), "utf8");
const configUi = readFileSync(join(ROOT, "gateway", "config-ui.html"), "utf8");
const serverJs = readFileSync(join(ROOT, "gateway", "server.mjs"), "utf8");
const etBridge = readFileSync(join(ROOT, "gateway", "et-bridge.mjs"), "utf8");

/* ---------- A. 任务一：lingxi 残留精确选择器（v66） ---------- */
const lx = extractVarJoined(hookJs, "lingxiLocalBridge");
assert(typeof lx === "string" && lx.length > 5000, "A1 lingxiLocalBridge 提取");
assert(hookJs.includes("__DSH_LX_BRIDGE_V66__"), "A2 __DSH_LX_BRIDGE_V66__ 标记");
assert(lx.includes("data-dsh-lx-bridge','66'") || lx.includes('data-dsh-lx-bridge\',\'66\''), "A3 data-dsh-lx-bridge=66");
assert(lx.includes("querySelectorAll('.error--warning')"), "A4 按 .error--warning 行清扫");
assert(lx.includes("querySelector('.error__retry')"), "A5 精确隐藏 BUTTON.error__retry");
assert(lx.includes("'span.kd-icon-info'"), "A6 精确隐藏 span.kd-icon-info（橙色ⓘ）");
assert(lx.includes("dshLxResidueClean"), "A7 行级防重扫标记 dshLxResidueClean");
assert(!/closest\('\[data-dsh-lx-card\]'\)\|\|el\.dataset\.dshLxHidden/.test(lx) || !lx.includes("up<6&&row&&row!==document.body"), "A8 旧版向上6层找svg容器逻辑已移除");
assert(lx.includes("closest('[data-dsh-lx-card]')continue") || lx.includes(".closest('[data-dsh-lx-card]')"), "A9 跳过本地卡片内部元素");
assert(lx.includes("sweepLegacyResidue();}catch(e){}") && lx.includes("hideNativeResidueNear(box);"), "A10 卡片渲染后调用精确清扫");

/* ---------- B. W-19：深度思考桥接链路 ---------- */
assert(configUi.includes("/api/wps/deep-think"), "B1 config-ui 轮询 /api/wps/deep-think");
assert(configUi.includes("dsh-word-deep-think"), "B2 config-ui 转发 dsh-word-deep-think");
assert(serverJs.includes('"/api/wps/deep-think"') && serverJs.includes("apiWpsDeepThink"), "B3 server 端点 /api/wps/deep-think");
assert(serverJs.includes("[wps-deep-think] word="), "B4 网关脱敏状态日志 [wps-deep-think] word=");
assert(serverJs.includes("deep_think_state.json"), "B5 发布态文件 deep_think_state.json");
assert(lx.includes("dsh-word-deep-think"), "B6 lingxiLocalBridge 接收 dsh-word-deep-think");
assert(lx.includes("__DSH_LX_WORD_DT__") && lx.includes("wordDeepThinkFresh"), "B7 发布态新鲜度窗（wordDeepThinkFresh）");
assert(lx.includes("isDeepThinkActive()||wordDeepThinkFresh()"), "B8 deepThink = 面板内检测 || 发布态");
assert(lx.includes("data-dsh-lx-dt"), "B9 data-dsh-lx-dt 状态属性（验收可见）");
assert(lx.includes("deepThink:dt"), "B10 local-chat 请求携带 deepThink");
assert(serverJs.includes("const deepThink = Boolean(body?.deepThink);"), "B11 /api/lingxi/local-chat 已支持 deepThink（既有契约）");

/* ---------- C. E-06：批量生成写入选区 ---------- */
const et = extractVarJoined(hookJs, "etEntShim");
assert(typeof et === "string" && et.length > 3000, "C1 etEntShim 提取");
const parseBlock = extractBlock(et, "/* dsh-e06-parse:start */", "/* dsh-e06-parse:end */");
assert(Boolean(parseBlock), "C2 parseE06Values 函数存在（标记块）");
let parseFn = null;
try {
  const fnSource = parseBlock.replace("/* dsh-e06-parse:start */", "").replace("/* dsh-e06-parse:end */", "").trim().replace(/,$/, "");
  parseFn = new Function(`return (${fnSource})`)();
  assert(typeof parseFn === "function", "C3 parseE06Values 可构造");
} catch (e) {
  assert(false, "C3 parseE06Values 可构造 (" + e.message + ")");
}
if (typeof parseFn === "function") {
  const t1 = parseFn("解析结果：\n\n```text\n产品卖点\n```\nJ1:J9 可直接粘贴内容\n\n1. 标准化接入本地模型\n2. 数据不出本机\n3. 支持热切换模型");
  assert(Array.isArray(t1) && t1.length === 3 && t1[0] === "标准化接入本地模型" && !JSON.stringify(t1).includes("可直接粘贴"), "C4 序号/代码块/前言过滤");
  const t2 = parseFn("| 项目 | 说明 |\n| --- | --- |\n| 网关 | 本地转发 |\n| 模型 | 热切换 |");
  assert(Array.isArray(t2) && t2.length === 2 && t2[0] === "网关\t本地转发" && t2[1] === "模型\t热切换", "C5 Markdown 表格 → TAB 分列");
  const t3 = parseFn("- 卖点一\n* 卖点二\n• 卖点三\n\n无序列表结束");
  assert(Array.isArray(t3) && t3.length === 4 && t3[0] === "卖点一", "C6 列表符号剥离");
  const t4 = parseFn("");
  assert(Array.isArray(t4) && t4.length === 0, "C7 空输入返回空数组");
  const t5 = parseFn("J1:J9 填入如下：\n```text\n产品卖点\n稳定接入\n```\n| 单元格 | 卖点 |\n| --- | --- |\n| J1 | 产品卖点 |\n| J2 | 稳定接入，低成本快速部署 |\n| J3 | 高性能扩展，适配企业级应用 |");
  assert(Array.isArray(t5) && t5.length === 2 && t5[0] === "稳定接入，低成本快速部署" && t5[1] === "高性能扩展，适配企业级应用" && !JSON.stringify(t5).includes("J1") && !JSON.stringify(t5).includes("J2"), "C7b Markdown 表格首列单元格坐标(J1..J9)剥离且过滤 J1 表头行");
  const t6 = parseFn("J1:J9 填入内容如下（制表符分隔，可直接粘贴到 J1）：\n\n```tsv\n产品卖点\n稳定接入，低成本快速部署\n高性能扩展，支撑关键业务\n多格式精准解析，自动结构化\n高性能扩展，支撑关键业务\n本地离线识别，数据不出域\n多格式精准解析，自动结构化\n稳定接入，低成本快速部署\n高性能扩展，支撑关键业务\n```\n\n| 产品名称 | 产品卖点 |\n| --- | --- |\n| 智能网关标准版 | 稳定接入，低成本快速部署 |\n| 智能网关专业版 | 高性能扩展，支撑关键业务 |\n| 文档解析插件 | 多格式精准解析，自动结构化 |\n| 离线OCR组件 | 本地离线识别，数据不出域 |");
  assert(Array.isArray(t6) && t6.length === 8 && t6[0] === "稳定接入，低成本快速部署" && t6.every((x) => !x.includes("\t")), "C7c 单列 tsv 代码块(8行)不被尾部2列汇总表覆盖且不溢出到 K 列");
  const t7 = parseFn("| 产品名称 | 产品卖点 |\n| --- | --- |\n| 智能网关标准版 | 稳定接入，低成本快速部署 |\n| 智能网关专业版 | 高性能扩展，支撑关键业务 |", "在 J 列生成每个产品的简短中文卖点");
  assert(Array.isArray(t7) && t7.length === 2 && t7[0] === "稳定接入，低成本快速部署" && t7[1] === "高性能扩展，支撑关键业务" && t7.every((x) => !x.includes("\t")), "C7d 单列目标(prompt 含 J 列)下 2 列 Markdown 表仅取目标列，不拼 TAB 溢出");
  const t8 = parseFn("```tsv\nJ1\t产品卖点\nJ2\t稳定接入，低成本快速部署\nJ3\t高性能扩展，支撑关键业务\n```", "填入 J 列");
  assert(Array.isArray(t8) && t8.length === 2 && t8[0] === "稳定接入，低成本快速部署" && t8[1] === "高性能扩展，支撑关键业务" && t8.every((x) => !x.includes("\t")), "C7e tsv 代码块含坐标列时自动剥离并滤除表头，保持单列");
  const t9 = parseFn("J1:J9 填入内容：\n\n```text\nJ1=产品卖点\nJ2=低成本快速部署，稳定连接基础业务\nJ3=高并发高扩展，支撑复杂企业场景\nJ4=快速提取文档内容，结构化处理更高效\nJ5=高并发高扩展，支撑复杂企业场景\nJ6=本地离线识别，数据不出域更安全\nJ7=快速提取文档内容，结构化处理更高效\nJ8=低成本快速部署，稳定连接基础业务\nJ9=高并发高扩展，支撑复杂企业场景\n```", "在 J 列生成每个产品的简短中文卖点");
  assert(Array.isArray(t9) && t9.length === 8 && t9[0] === "低成本快速部署，稳定连接基础业务" && t9[7] === "高并发高扩展，支撑复杂企业场景" && t9.every((x) => !/^J\d+=/.test(x) && !x.includes("\t")), "C7f text 代码块 J1=...~J9=... 剥离坐标等号前缀且滤除 J1 表头，精确返回 8 行对齐 J2:J9");
  const t10 = parseFn("J1：核心卖点\nJ2：稳定接入，低成本快速部署\nJ3：高并发高扩展，支撑复杂企业场景", "在 J 列生成每个产品的简短中文卖点");
  assert(Array.isArray(t10) && t10.length === 2 && t10[0] === "稳定接入，低成本快速部署" && t10[1] === "高并发高扩展，支撑复杂企业场景", "C7g 纯文本无围栏 J1：... 剥离坐标冒号前缀且滤除 J1 表头");
  const t11 = parseFn("```text\nJ2==SUM(E2:G2)\nJ3==SUM(E3:G3)\n```", "填入 J 列");
  assert(Array.isArray(t11) && t11.length === 2 && t11[0] === "=SUM(E2:G2)" && t11[1] === "=SUM(E3:G3)", "C7h 公式 J2==SUM(...) 仅剥离坐标前缀，保留公式首等号");
}
assert(et.includes("写入选区("), "C8 卡片新增「写入选区」按钮（与复制/重试同组）");
assert(et.includes("确认覆盖"), "C9 覆盖确认按钮（needConfirm 流程）");
assert(et.includes("Ctrl+Z 可撤销"), "C10 写入成功提示含撤销说明");
assert(et.includes("/api/et/write-selection"), "C11 客户端调用 /api/et/write-selection");
assert(etBridge.includes('"/api/et/write-selection"') && etBridge.includes("runEtWriteRange"), "C12 网关写回端点 + COM 桥");
assert(etBridge.includes("et-write-range.ps1"), "C13 COM 写回脚本引用");
assert(existsSync(join(ROOT, "gateway", "et-write-range.ps1")), "C14 gateway/et-write-range.ps1 存在");
assert(etBridge.includes('"/api/et/write-selection"') && etBridge.includes('pathname === "/api/et/batch-generate" ||\n    pathname === "/api/et/write-selection"'), "C15 isEtAiPath 白名单含写回端点");
assert(et.includes("data-dsh-e06-btn"), "C16 写入选区按钮带稳定标记 data-dsh-e06-btn");
assert(et.includes("data-dsh-e06-state"), "C17 卡片带状态属性 data-dsh-e06-state");

const smBlock = extractBlock(et, "/* dsh-e06-sm:start */", "/* dsh-e06-sm:end */");
assert(Boolean(smBlock), "C18 createE06WriteController 状态机标记块存在");
let createCtrl = null;
try {
  const smSrc = smBlock.replace("/* dsh-e06-sm:start */", "").replace("/* dsh-e06-sm:end */", "").trim();
  createCtrl = new Function(`return (${smSrc})`)();
  assert(typeof createCtrl === "function", "C19 createE06WriteController 可构造");
} catch (e) {
  assert(false, "C19 createE06WriteController 可构造 (" + e.message + ")");
}

if (typeof createCtrl === "function") {
  // C20: 点击 -> 单次请求 -> 成功 written；sending/written 期间重复触发不发二次请求
  let calls1 = 0;
  let resolveFetch1;
  const states1 = [];
  const wb1 = { values: ["卖点A", "卖点B"], status: "ready", lastText: "1. 卖点A\n2. 卖点B", model: "local", meta: null };
  const send1 = createCtrl(
    () => {
      calls1++;
      return new Promise((r) => { resolveFetch1 = r; });
    },
    "http://127.0.0.1:8788",
    (w) => states1.push(w.status)
  );
  const p1 = send1(wb1, false);
  const p1Dup = send1(wb1, false);
  const dupRes = await p1Dup;
  resolveFetch1({ ok: true, status: 200, json: async () => ({ ok: true, target: "J2:J3", written: 2 }) });
  await p1;
  const p1After = await send1(wb1, false);
  assert(
    calls1 === 1 && dupRes.ignored === true && p1After.ignored === true &&
    states1.join("->") === "sending->written" && wb1.status === "written" && wb1.target === "J2:J3" && wb1.written === 2,
    "C20 写回状态机：点击->单次请求->written 且防重复触发"
  );

  // C21: 已有非空单元格 -> confirm -> 确认覆盖 force=true -> written
  const bodies2 = [];
  const wb2 = { values: ["卖点A"], status: "ready", lastText: "1. 卖点A", model: "local", meta: null };
  const send2 = createCtrl(
    (_u, init) => {
      const b = JSON.parse(init.body);
      bodies2.push(b);
      if (!b.force) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: false, needConfirm: true, target: "J2:J2", nonEmpty: 1, preview: ["旧值"] }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, target: "J2:J2", written: 1 }) });
    },
    "http://127.0.0.1:8788",
    () => {}
  );
  await send2(wb2, false);
  const confirmOk = wb2.status === "confirm" && wb2.nonEmpty === 1 && wb2.target === "J2:J2";
  await send2(wb2, true);
  assert(
    confirmOk && wb2.status === "written" && bodies2.length === 2 && bodies2[0].force === false && bodies2[1].force === true,
    "C21 写回状态机：非空覆盖提示 confirm -> 确认覆盖 written"
  );

  // C22: 写回失败（无选区/只读/COM失败/网络异常）明确回传 error，绝不静默或重置为 loading
  const states3 = [];
  const wb3 = { values: ["卖点A"], status: "ready", lastText: "1. 卖点A", model: "local", meta: null };
  const send3 = createCtrl(
    () => Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: false, error: "当前无有效选区，请先在表格中选中目标单元格" }) }),
    "http://127.0.0.1:8788",
    (w) => states3.push(w.status)
  );
  await send3(wb3, false);
  const err1Ok = wb3.status === "error" && wb3.error.includes("无有效选区") && !states3.includes("loading");

  const wb4 = { values: ["卖点A"], status: "ready", lastText: "1. 卖点A", model: "local", meta: null };
  const send4 = createCtrl(
    () => Promise.reject(new Error("ECONNREFUSED")),
    "http://127.0.0.1:8788",
    () => {}
  );
  await send4(wb4, false);
  const err2Ok = wb4.status === "error" && wb4.error.includes("本地网关不可达") && wb4.error.includes("ECONNREFUSED");
  assert(err1Ok && err2Ok, "C22 写回状态机：失败与网络异常明确回传 error 不重置 loading");
}

console.log(`\nSTAGE66 SELFTEST: ${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  process.exit(1);
}
console.log("ALL STAGE66 SELFTEST CHECKS PASSED (A/B/C)");
