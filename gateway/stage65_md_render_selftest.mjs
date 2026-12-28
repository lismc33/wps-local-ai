// stage65_md_render_selftest.mjs -- stage65: verify lingxi bridge injects valid JS with Markdown renderer
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const netJs = await readFile(join(ROOT, "hook", "stage31_network.js"), "utf8");
assert.ok(netJs.includes("__DSH_LX_BRIDGE_V65__") || netJs.includes("__DSH_LX_BRIDGE_V66__"), "bridge bumped to v65+ marker");
assert.ok(netJs.includes("__DSH_LX_BRIDGE_V4__"), "v62 static contract kept");
assert.ok(netJs.includes("isGarbledText"), "garbled filter kept");
assert.ok(netJs.includes("cleanupNativeErrorRow"), "native error cleanup kept");
assert.ok(netJs.includes("dsh-md-render:start") && netJs.includes("dsh-md-render:end"), "md render block present");

// extract lingxiLocalBridge array literal and eval it to get the injected JS source
const start = netJs.indexOf("var lingxiLocalBridge = [");
assert.ok(start > 0, "lingxiLocalBridge array found");
const end = netJs.indexOf("].join(\"\\n\");", start);
assert.ok(end > start, "array end found");
const arraySrc = netJs.slice(start + "var lingxiLocalBridge = ".length, end + 1);
const sandbox = {};
vm.createContext(sandbox);
const injected = vm.runInContext(arraySrc + ".join(\"\\n\")", sandbox);
assert.ok(injected.includes("function mdToHtml"), "injected JS has mdToHtml");
assert.ok(injected.includes("function escHtml"), "injected JS has escHtml");
assert.ok(injected.includes("function decEnt"), "injected JS has decEnt");
assert.ok(injected.includes("&nbsp;"), "decEnt covers &nbsp;");

// syntax check the injected JS
new vm.Script(injected, { filename: "lingxiLocalBridge-injected.js" });
console.log("[1/2] injected lingxi bridge JS parses OK");

// execute the pure renderer functions from the injected script inside a DOM-less sandbox:
// the IIFE guards itself on origin, so extract just the helper functions by re-declaring them
const fnMatch = injected.match(/\/\* dsh-md-render:start \*\/([\s\S]*?)\/\* dsh-md-render:end \*\//);
assert.ok(fnMatch, "md-render function block extracted");
const helpers = fnMatch[1];
const ctx = vm.createContext({});
const mdToHtmlSrc = helpers + "\nmdToHtml";
const mdToHtml = vm.runInContext(mdToHtmlSrc, ctx);

// [A] bold + entity decode
const a = mdToHtml("含 **关键结论** 与&nbsp;空格");
assert.ok(a.includes("<strong>关键结论</strong>"), "bold rendered");
assert.ok(!a.includes("**"), "no raw ** left");
assert.ok(!a.includes("&nbsp;"), "no &nbsp; left");
console.log("[A] bold+entity OK");

// [B] table
const b = mdToHtml("| 部门 | 销售额 |\n| --- | --- |\n| 华南 | 101200 |\n| 华北 | 88000 |");
assert.ok(b.includes("<table"), "table tag");
assert.ok(b.includes("<th"), "table header th");
assert.ok(b.includes("101200"), "table cell data");
console.log("[B] table OK");

// [C] heading / code block / list
const c = mdToHtml("# 标题一\n\n```js\nconsole.log(1);\n```\n\n- 列表项A\n- 列表项B\n\n1. 有序一\n2. 有序二");
assert.ok(/<h1[^>]*>标题一<\/h1>/.test(c), "h1 rendered");
assert.ok(c.includes("<pre"), "code block pre");
assert.ok(c.includes("<ul"), "ul list");
assert.ok(c.includes("<ol"), "ol list");
console.log("[C] heading/code/list OK");

// [D] XSS escape
const d = mdToHtml("<script>alert(1)</script> **bold**");
assert.ok(!d.includes("<script>"), "script tag escaped");
assert.ok(d.includes("&lt;script&gt;"), "script text escaped");
console.log("[D] XSS escape OK");

// [E] error fallback keeps plain text path (no mdToHtml call for non-ok states is UI-level; verify renderer throws nothing on empty)
const e = mdToHtml("");
assert.ok(typeof e === "string", "empty input returns string");
console.log("[E] empty input OK");

console.log("ALL 2/2 STAGE65 MD RENDER SELFTEST GROUPS PASSED (A-E)");
