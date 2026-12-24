// stage29_history_selftest.mjs — 阶段 6「历史端点」离线自测（不碰正式配置 / 正式历史库 / 正式证据日志）
//
// 用法: node stage29_history_selftest.mjs
//
// 做什么：
//   1) 以临时 config（echo 模型）、临时 DSH_HISTORY_FILE / DSH_COWORK_WS_LOG / DSH_WPS_REQ_LOG、
//      临时端口 GATEWAY_PORT 启动一个子网关；
//   2) 走真实 cowork 协议（POST sessions → WS user.input ×2，回应 client.operation.* 工具）生成 2 轮；
//   3) 校验 /office/v5/ai/sessions/* 五条端点的 V5 形状、分页 total、filter/scene 匹配、feedback/delete/close；
//   4) 杀掉子网关再重启，校验历史落盘仍在；
//   5) 校验 Cookie/wps_sid 在请求日志中被脱敏；加密体请求不 500。
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_BASE = `ws://127.0.0.1:${PORT}`;
const tmp = await mkdtemp(join(tmpdir(), "dsh-stage29-"));
const cfgPath = join(tmp, "config.json");
const histFile = join(tmp, "ai-sessions.json");
const wsLog = join(tmp, "ws.jsonl");
const reqLog = join(tmp, "req.jsonl");

await writeFile(cfgPath, JSON.stringify({
  port: PORT, host: "127.0.0.1", suite: "wps", allowWrite: true,
  model: { provider: "echo" },
  modelProfiles: { api: { label: "API", provider: "echo" } }
}), "utf8");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let child = null;
function startGateway() {
  child = spawn(process.execPath, [join(HERE, "server.mjs")], {
    env: {
      ...process.env,
      DSH_GATEWAY_CONFIG: cfgPath,
      GATEWAY_PORT: String(PORT),
      DSH_HISTORY_FILE: histFile,
      DSH_COWORK_WS_LOG: wsLog,
      DSH_WPS_REQ_LOG: reqLog,
      DSH_COWORK_TOOL_TIMEOUT_MS: "4000"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", (d) => console.error("[gateway stderr]", String(d).trim()));
}
async function stopGateway() {
  if (!child) return;
  const c = child;
  child = null;
  c.kill();
  await new Promise((r) => { c.on("exit", r); setTimeout(r, 3000); });
}
async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error("gateway did not start");
}
async function post(path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body ?? {})
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { status: r.status, json, text, headers: r.headers };
}

/** 跑一轮 cowork 生成：发 user.input，自动回应所有 client.operation.* 工具，直到最终 run.end。 */
async function coworkTurn(sid, prompt) {
  const ws = new WebSocket(`${WS_BASE}/office/v5/ai/cowork/sessions/${encodeURIComponent(sid)}/completions/ws?trace_init=1&X-Client-Component=wps`);
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ws timeout")), 30000);
    let text = "";
    let runEnds = 0;
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({
        event: "user.input",
        data: { agent: "wps-agent", headers: {}, agent_input: { text: prompt } },
        prompt, refs: [], session_id: sid, client_ingress: "pc_plugin"
      }));
    });
    ws.addEventListener("message", (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.event === "client.operation.start") {
        const d = m.data || {};
        ws.send(JSON.stringify({
          event: "client.operation.result",
          data: { id: d.id, group_id: d.group_id, type: d.type, payload: JSON.stringify({ ok: true, selftest: true }) }
        }));
        return;
      }
      if (m.event === "component.content") text += m.data?.delta ?? "";
      if (m.event === "component.end") text = m.data?.full_content ?? text;
      if (m.event === "run.end") {
        runEnds++;
        // 最终 run.end 在 finalize/focus 工具之后；等待 1.2s 无新工具即认为收尾完成
        setTimeout(() => {
          clearTimeout(timer);
          try { ws.close(1000, "selftest done"); } catch { /* ignore */ }
          resolve({ text, runEnds });
        }, 1200);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("ws error")); });
  });
  const r = await done;
  return r;
}

/* 与 entry.js messageV5ToV3 / sessionV5ToV3 等价的映射，用于证明「前端可完整映射、无 undefined」。 */
function sessionV5ToV3(e) {
  return {
    chat_sess_id: e.session_id,
    basic_info: { app_symbol: e.scene.symbol, file_id: e.scene.id },
    platform_info: { product: e.filter.product, component: e.filter.component, client_type: e.filter.client_type, entry: e.filter.entry, carrier: e.filter.carrier },
    created_at: e.created_at, sess_type: e.scene.type, status: e.status
  };
}
function messageV5ToV3(e) {
  const { session: n, history: r, history_id: o, message_ids: i, parent_message_id: a } = e;
  return {
    chat_sess_id: n.session_id, chat_sess_created_at: n.created_at, history_id: o,
    msg_body: {
      chat_msg_id: i?.[0], content: r.message.content, content_type: r.message.content_type, created_at: r.created_at,
      ext_info: r.attr.metadata, ext_info_type: r.attr.type, ext_info_version: r.attr.version,
      group_id: r.group_id, msg_history_id: "", page_theme: r.theme, parent_chat_msg_id: a, quote_id: r.ref_quotation_id,
      reply_status: r.reply_status, resources: r.refs?.map((x) => ({ basic_info: x.content, ext_info: x.ext, id: x.res_id, type: x.res_type })),
      role: r.message.role, user_history_id: ""
    }
  };
}
function undefinedPaths(obj, prefix = "", out = []) {
  if (obj === undefined) { out.push(prefix || "<root>"); return out; }
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj)) undefinedPaths(v, `${prefix}.${k}`, out);
  return out;
}

try {
  /* ---------- 0. 启动 ---------- */
  startGateway();
  await waitHealth();
  check("gateway starts on temp port", true, String(PORT));

  /* ---------- 1. CORS 预检 ---------- */
  const opt = await fetch(BASE + "/office/v5/ai/sessions/list", {
    method: "OPTIONS",
    headers: {
      origin: "file://",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type,x-client-product,x-client-component,x-client-type,x-client-device-id"
    }
  });
  const allow = String(opt.headers.get("access-control-allow-headers") || "").toLowerCase();
  check("OPTIONS 204 + allow-headers covers x-client-*", opt.status === 204 && ["x-client-product", "x-client-component", "x-client-type", "x-client-device-id"].every((h) => allow.includes(h)));

  /* ---------- 2. sessions/create（真实请求体） ---------- */
  const realCreateBody = { filter: { product: "WPS", component: "wps", client_type: "wps-pc", carrier: "ai_indoc", entry: "ai_indoc" }, scene: { type: 2, id: "601828285203", symbol: "aigc" } };
  const create = await post("/office/v5/ai/sessions/create", realCreateBody, { cookie: "wps_sid=SECRET_SID_VALUE; other=1" });
  check("sessions/create → 200 code=0 data.session_id", create.status === 200 && create.json?.code === 0 && /^dsh-/.test(create.json?.data?.session_id || ""), create.json?.data?.session_id);
  const aigcSid = create.json?.data?.session_id;

  // 加密体（宿主原生路径，x-encryption-algorithm）：不能 500
  const enc = await post("/office/v5/ai/sessions/create", "LAoqhgjnz6RZuN04zBxzjc5PrAjE0bfgto+z6kBem/shK8NVOmT+G+sxDnfJQ", { "x-encryption-algorithm": "AESGCM", "content-type": "application/x-www-form-urlencoded" });
  check("encrypted body sessions/create → 200 (not 500)", enc.status === 200 && enc.json?.code === 0, `status=${enc.status}`);

  const emptyList = await post("/office/v5/ai/sessions/list", { count: 30, offset: 0, filters: realCreateBody.filter ? [{ carrier: "ai_indoc", component: "wps", entry: "ai_indoc" }] : [], scenes: [{ symbol: "aigc" }] });
  check("sessions/list hides sessions without messages", emptyList.status === 200 && emptyList.json?.data?.total === 0 && emptyList.json?.data?.items?.length === 0, `total=${emptyList.json?.data?.total}`);

  /* ---------- 3. cowork 两轮生成 → 入库 ---------- */
  const cs = await post("/office/v5/ai/cowork/sessions", { session_type: "cowork_wps_agent_local", component_type: "wps", file_source: "local" });
  const sid = cs.json?.data?.session_id;
  check("cowork sessions → session_id", /^dsh-/.test(sid || ""), sid);
  const t1 = await coworkTurn(sid, "第一轮：写一句关于雨天的短诗");
  const t2 = await coworkTurn(sid, "第二轮：写一句关于夜晚的短诗");
  check("cowork WS 2 turns completed (run.end received)", t1.runEnds >= 1 && t2.runEnds >= 1 && t1.text.length > 0, `runEnds=${t1.runEnds}/${t2.runEnds} len=${t1.text.length}/${t2.text.length}`);
  await sleep(500); // 等防抖 flush

  const list = await post("/office/v5/ai/sessions/list", { count: 30, offset: 0, filters: [{ carrier: "ai_indoc", component: "wps", entry: "ai_indoc" }], scenes: [{ symbol: "aigc" }] });
  const items = list.json?.data?.items || [];
  check("sessions/list → 200, total=1, item maps via sessionV5ToV3 with no undefined",
    list.status === 200 && list.json?.code === 0 && list.json?.data?.total === 1 && items.length === 1
    && items[0]?.session_id === sid && undefinedPaths(sessionV5ToV3(items[0])).length === 0
    && items[0].scene.symbol === "aigc" && items[0].filter.carrier === "ai_indoc",
    JSON.stringify(items[0] || null).slice(0, 200));
  check("sessions/list also exposes top-level items/total (SDK unwrap hedge)", Array.isArray(list.json?.items) && list.json?.total === 1);

  const hist = await post("/office/v5/ai/sessions/history/list", { session_ids: [sid], count: 50, offset: 0, filters: [{ carrier: "ai_indoc", component: "wps", entry: "ai_indoc" }], scenes: [{ symbol: "aigc" }] });
  const hitems = hist.json?.data?.items || [];
  const mapped = hitems.map(messageV5ToV3);
  const roles = mapped.map((m) => m.msg_body.role);
  check("history/list → 4 items (2 turns × user/assistant), total exact",
    hist.status === 200 && hist.json?.data?.total === 4 && hitems.length === 4, `total=${hist.json?.data?.total} len=${hitems.length}`);
  check("history items map via messageV5ToV3 with no undefined", undefinedPaths(mapped).length === 0, undefinedPaths(mapped).join(","));
  check("history roles alternate user/assistant in created_at order", roles.join(",") === "user,assistant,user,assistant"
    && hitems.every((h, i) => i === 0 || h.history.created_at >= hitems[i - 1].history.created_at), roles.join(","));
  check("assistant content non-empty (not dropped by isEmptyBubble)", mapped.filter((m) => m.msg_body.role === "assistant").every((m) => m.msg_body.content && m.msg_body.content.length > 0));
  check("history_id unique per item (messageMap / feedback path)", new Set(hitems.map((h) => h.history_id)).size === 4 && hitems.every((h) => /^h-/.test(h.history_id)));

  /* ---------- 4. 分页 ---------- */
  const page = await post("/office/v5/ai/sessions/history/list", { session_ids: [sid], offset: 1, count: 2 });
  check("history/list offset=1,count=2 → 2 items, total still 4", page.json?.data?.items?.length === 2 && page.json?.data?.total === 4 && page.json?.data?.items?.[0]?.history_id === hitems[1]?.history_id);
  const pageEnd = await post("/office/v5/ai/sessions/history/list", { session_ids: [sid], offset: 4, count: 2 });
  check("history/list offset=total → empty items, total 4 (loop converges)", pageEnd.json?.data?.items?.length === 0 && pageEnd.json?.data?.total === 4);
  const sPage = await post("/office/v5/ai/sessions/list", { offset: 1, count: 30 });
  check("sessions/list offset=1 → empty, total 1", sPage.json?.data?.items?.length === 0 && sPage.json?.data?.total === 1);
  const unknown = await post("/office/v5/ai/sessions/history/list", { session_ids: ["dsh-not-exist"], offset: 0, count: 50 });
  check("history/list unknown session → items [] total 0", unknown.status === 200 && unknown.json?.data?.total === 0);
  const mismatch = await post("/office/v5/ai/sessions/list", { scenes: [{ symbol: "nope" }] });
  check("sessions/list scene mismatch → total 0", mismatch.json?.data?.total === 0);

  /* ---------- 5. feedback / delete / close ---------- */
  const fb = await post(`/office/v5/ai/sessions/${sid}/history/${hitems[1].history_id}/feedback`, { score: 1, reason: "selftest" });
  check("feedback → 200 code=0", fb.status === 200 && fb.json?.code === 0 && fb.json?.data?.score === 1);
  const del = await post(`/office/v5/ai/sessions/${sid}/history/${hitems[0].history_id}/delete`, {});
  const afterDel = await post("/office/v5/ai/sessions/history/list", { session_ids: [sid] });
  check("history delete → 200, list total 2", del.status === 200 && del.json?.code === 0 && afterDel.json?.data?.total === 2, `total=${afterDel.json?.data?.total}`);
  const del2 = await fetch(`${BASE}/office/v5/ai/cowork/sessions/${sid}/completions`, { method: "DELETE" });
  const close2 = await post("/office/v5/ai/sessions/close", { session_id: sid });
  const statusAfter = (await post("/office/v5/ai/sessions/list", {})).json?.data?.items?.find((x) => x.session_id === sid)?.status;
  check("DELETE cowork completions → 200; sessions/close → 200; status closed", del2.status === 200 && close2.status === 200 && close2.json?.code === 0 && statusAfter === "closed", `status=${statusAfter}`);

  /* ---------- 6. 重启后历史仍在 ---------- */
  await sleep(600); // 等防抖 flush 落盘（Windows 下 kill 不触发 SIGTERM 刷盘钩子）
  await stopGateway();
  startGateway();
  await waitHealth();
  const persisted = JSON.parse(await readFile(histFile, "utf8"));
  const after = await post("/office/v5/ai/sessions/history/list", { session_ids: [sid] });
  const afterList = await post("/office/v5/ai/sessions/list", {});
  check("history file persisted on disk", Array.isArray(persisted?.sessions) && persisted.sessions.some((s) => s.session_id === sid), `${persisted?.sessions?.length} sessions`);
  check("after gateway restart: sessions/list total=1, history/list total=2", afterList.json?.data?.total === 1 && after.json?.data?.total === 2, `list=${afterList.json?.data?.total} hist=${after.json?.data?.total}`);

  /* ---------- 7. 日志脱敏 ---------- */
  await sleep(300);
  const reqText = await readFile(reqLog, "utf8");
  check("request log redacts cookie/wps_sid", reqText.includes("SECRET_SID_VALUE") === false && /cookie":"<redacted>"/.test(reqText));

  /* ---------- 8. /api/history 调试端点 ---------- */
  const dbg = await (await fetch(`${BASE}/api/history/sessions`)).json();
  check("GET /api/history/sessions → ok with records", dbg?.ok === true && Array.isArray(dbg?.sessions) && dbg.sessions.length >= 2, `${dbg?.sessions?.length} records`);
} catch (e) {
  check("selftest ran without exception", false, String(e && e.stack || e));
} finally {
  await stopGateway();
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n[stage29 selftest] ${results.length - failed.length}/${results.length} passed${failed.length ? "  FAILED: " + failed.map((f) => f.name).join(" | ") : ""}`);
process.exit(failed.length ? 1 : 0);
