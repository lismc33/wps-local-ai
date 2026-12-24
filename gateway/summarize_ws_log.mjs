// summarize cowork_ws.jsonl / wps_requests.jsonl without blowing up the console
import { readFileSync } from "node:fs";
const f = process.argv[2];
const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
for (const [i, ln] of lines.entries()) {
  let o;
  try { o = JSON.parse(ln); } catch (e) { console.log(i, "BAD JSON", ln.slice(0, 120)); continue; }
  if (o.dir) {
    const m = o.msg;
    let brief = "";
    if (m?.event) {
      const d = m.data ?? {};
      const txt = d.agent_input?.text ?? d.delta ?? d.full_content ?? "";
      brief = `event=${m.event} id=${d.id ?? ""} gid=${d.group_id ?? ""} type=${d.type ?? ""} ` +
        `len=${typeof txt === "string" ? txt.length : 0} txt=${JSON.stringify(String(txt).slice(0, 40))}`;
    } else if (o.event) {
      brief = `event=${o.event} bytes=${o.bytes ?? ""} drained=${o.drained ?? ""}`;
    } else if (o.err) {
      brief = `err=${o.err}`;
    } else if (o.hadError !== undefined) {
      brief = `hadError=${o.hadError}`;
    }
    console.log(`${i} [${o.at}] dir=${o.dir} sid=${(o.sessionId || "").slice(0, 13)} ${brief}`);
  } else {
    console.log(`${i} [${o.at}] ${o.method} ${o.url}`);
  }
}
