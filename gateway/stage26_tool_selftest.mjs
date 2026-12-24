// stage26_tool_selftest.mjs — 验证 cowork 网关的「写文档工具通道」协议闭环。
// 不依赖 WPS / 外部模型：本地起最小 HTTP+WS 服务，callModel 返回固定正文，
// 测试客户端收到 client.operation.start 后回 client.operation.result。
//
// 重要：自测帧一律写到临时日志（DSH_COWORK_WS_LOG），绝不污染 hook/cowork_ws.jsonl
// 这份真实 WPS 面板的证据日志。
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DSH_COWORK_WS_LOG = join(tmpdir(), "dsh-stage26-selftest-ws.jsonl");
process.env.DSH_COWORK_WRITE_TOOL = process.env.DSH_COWORK_WRITE_TOOL || "native";
process.env.DSH_COWORK_AUTO_COMPLETE = "1";
process.env.DSH_COWORK_AUTO_COMPLETE_DELAY_MS = "10";

const { createCoworkSession, handleCoworkWs } = await import("./cowork-bridge.mjs");

const deps = {
  config: { model: { name: "stage26-mock" } },
  withResolvedApiKey: (m) => m,
  callModel: async () => ({ reply: "雨把城市洗成一枚透明的贝壳，行人撑着傍晚慢慢回家。" })
};

const server = createServer(async (req, res) => {
  if (req.url === "/office/v5/ai/cowork/sessions" && req.method === "POST") {
    const id = createCoworkSession();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { session_id: id } }));
    return;
  }
  res.writeHead(404); res.end();
});

server.on("upgrade", (req, socket, head) => {
  handleCoworkWs(req, socket, head, deps).catch(() => {});
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const resp = await fetch(`${base}/office/v5/ai/cowork/sessions`, {
  method: "POST", headers: { "content-type": "application/json" }, body: "{}"
});
const sid = (await resp.json())?.data?.session_id;
if (!sid) { console.error("[stage26] no session_id"); process.exit(1); }

const ws = new WebSocket(`ws://127.0.0.1:${port}/office/v5/ai/cowork/sessions/${sid}/completions/ws?trace_init=1`);
let gotTrace = false;
let gotToolStart = false;
let gotToolEnd = false;
let gotToolDone = false;
let gotFinalizeStart = false;
let gotFinalizeEnd = false;
let gotFocusStart = false;
let gotFocusEnd = false;
let runEndCount = 0;
let lastToolKind = "";
let text = "";
let toolType = "";

const timer = setTimeout(() => {
  console.error("[stage26] TIMEOUT");
  try { ws.close(); } catch { /* ignore */ }
  process.exit(3);
}, 15000);

ws.addEventListener("open", () => {
  ws.send(JSON.stringify({
    event: "user.input",
    data: { agent: "wps-agent", headers: {}, agent_input: { text: "写一句关于雨天的中文短诗" } },
    prompt: "写一句关于雨天的中文短诗", refs: [], session_id: sid, client_ingress: "pc_plugin"
  }));
});

ws.addEventListener("message", (e) => {
  let m;
  try { m = JSON.parse(e.data); } catch { return; }
  const ev = m.event;
  const d = m.data || {};
  if (ev === "trace_init") { gotTrace = true; return; }
  if (ev === "component.content") { text += d.delta || ""; return; }
  if (ev === "component.end") { text = d.full_content || text; return; }
  if (ev === "client.operation.start") {
    const code = String(d.payload?.code || "");
    const finalize = code.includes("DSH_PANEL_FINALIZE");
    const focus = code.includes("DSH_PANEL_FOCUS");
    lastToolKind = focus ? "focus" : finalize ? "finalize" : "write";
    if (focus) {
      gotFocusStart = true;
      console.log("[stage26] focus.start id=" + d.id + " codeLen=" + code.length);
      ws.send(JSON.stringify({
        event: "client.operation.result",
        data: {
          id: d.id, type: d.type,
          payload: {
            result: true,
            message: JSON.stringify({ ok: true, editorFocused: true, selector: "[data-lexical-editor=true]" })
          }
        }
      }));
      return;
    }
    if (finalize) {
      gotFinalizeStart = true;
      console.log("[stage26] finalize.start id=" + d.id + " codeLen=" + code.length);
      ws.send(JSON.stringify({
        event: "client.operation.result",
        data: {
          id: d.id, type: d.type,
          payload: {
            result: true,
            message: JSON.stringify({ ok: true, protBefore: 3, protFinal: -1, method: "mock-decision-complete" })
          }
        }
      }));
      return;
    }
    gotToolStart = true;
    toolType = d.type;
    console.log("[stage26] tool.start id=" + d.id + " type=" + d.type + " codeLen=" + code.length);
    // 模拟客户端执行结果：native 通道回 ok:true；其余按各自形态回
    const msg = process.env.DSH_COWORK_WRITE_TOOL === "native"
      ? JSON.stringify({ ok: true, len0: 1, len2: 40, sent: 1, orderOk: true, newOnly: true, protBefore: 3, protAfterWrite: 3 })
      : JSON.stringify({ ok: true, name: "stage26.docx", filepath: "C:\\stage26.docx" });
    ws.send(JSON.stringify({
      event: "client.operation.result",
      data: { id: d.id, type: d.type, payload: { result: true, message: msg } }
    }));
    return;
  }
  if (ev === "client.operation.end") {
    if (lastToolKind === "focus") {
      gotFocusEnd = true;
      console.log("[stage26] focus.end");
    } else if (lastToolKind === "finalize") {
      gotFinalizeEnd = true;
      console.log("[stage26] finalize.end");
    } else {
      gotToolEnd = true;
      console.log("[stage26] tool.end");
    }
    return;
  }
  if (ev === "run.end") {
    runEndCount++;
    gotToolDone = text.includes("内容已写入当前文档");
    console.log("[stage26] run.end#" + runEndCount + " textLen=" + text.length + " written=" + gotToolDone);
    if (process.env.DSH_COWORK_AUTO_COMPLETE !== "1" || runEndCount >= 3) {
      setTimeout(() => ws.close(1000, "stage26 done"), 100);
    }
    return;
  }
  if (ev === "error") console.log("[stage26] error " + JSON.stringify(d));
});

ws.addEventListener("close", () => {
  clearTimeout(timer);
  server.close();
  const ok = gotTrace && gotToolStart && gotToolEnd && gotToolDone && text.length > 0
    && gotFinalizeStart && gotFinalizeEnd && gotFocusStart && gotFocusEnd && runEndCount >= 3;
  console.log(`[stage26] RESULT trace=${gotTrace} toolStart=${gotToolStart} toolType=${toolType} toolEnd=${gotToolEnd} written=${gotToolDone} finalize=${gotFinalizeStart && gotFinalizeEnd} focus=${gotFocusStart && gotFocusEnd} runEnds=${runEndCount} textLen=${text.length}`);
  process.exit(ok ? 0 : 2);
});

ws.addEventListener("error", (e) => { console.error("[stage26] ws error", e?.message || e); });
