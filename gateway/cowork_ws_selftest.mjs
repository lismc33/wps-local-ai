// cowork_ws_selftest.mjs — 用 Node 内置 WebSocket（Node 22）验证网关 cowork WS 协议
// 用法: node cowork_ws_selftest.mjs [prompt]
import { randomUUID } from "node:crypto";

const BASE = process.env.GW || "http://127.0.0.1:8788";
const WS = BASE.replace(/^http/, "ws");
const prompt = process.argv[2] || "写一句关于雨天的中文短诗";

const r = await fetch(`${BASE}/office/v5/ai/cowork/sessions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ session_type: "cowork_wps_agent_local", component_type: "wps", file_source: "local" })
});
const j = await r.json();
const sid = j?.data?.session_id;
console.log("[selftest] session_id =", sid);
if (!sid) { console.error("no session_id"); process.exit(1); }

const url = `${WS}/office/v5/ai/cowork/sessions/${encodeURIComponent(sid)}/completions/ws?trace_init=1&X-Client-Component=wps`;
const ws = new WebSocket(url);

let text = "";
let gotTraceInit = false;
let done = false;

ws.addEventListener("open", () => {
  console.log("[selftest] ws open -> send user.input");
  ws.send(JSON.stringify({
    event: "user.input",
    data: { agent: "wps-agent", headers: {}, agent_input: { text: prompt } },
    prompt,
    refs: [],
    session_id: sid,
    client_ingress: "pc_plugin"
  }));
});

ws.addEventListener("message", (e) => {
  let m;
  try { m = JSON.parse(e.data); } catch { console.log("[raw]", e.data); return; }
  const ev = m.event;
  if (ev === "trace_init") { gotTraceInit = true; console.log("[ev] trace_init", JSON.stringify(m.data)); return; }
  if (ev === "component.content") { text += (m.data?.delta ?? ""); process.stdout.write(m.data?.delta ?? ""); return; }
  if (ev === "component.end") { text = m.data?.full_content ?? text; console.log("\n[ev] component.end full_content len=", (m.data?.full_content || "").length); return; }
  if (ev === "run.end") {
    done = true;
    console.log("[ev] run.end", JSON.stringify(m.data));
    // 服务端保持连接（供后续 resume / 再次 send），这里由客户端主动关闭
    setTimeout(() => { try { ws.close(1000, "client done"); } catch { /* ignore */ } }, 200);
    return;
  }
  if (ev === "error") { console.log("[ev] error", JSON.stringify(m.data)); return; }
  console.log("[ev]", ev, JSON.stringify(m.data).slice(0, 200));
});

ws.addEventListener("close", (e) => {
  console.log(`[selftest] close code=${e.code} reason='${e.reason}'`);
  console.log(`[selftest] RESULT traceInit=${gotTraceInit} done=${done} textLen=${text.length}`);
  console.log("[selftest] TEXT:", text);
  process.exit(gotTraceInit && done && text.length > 0 ? 0 : 2);
});

ws.addEventListener("error", (e) => { console.error("[selftest] ws error", e?.message || e); });

setTimeout(() => { console.error("[selftest] TIMEOUT"); process.exit(3); }, 60000);
