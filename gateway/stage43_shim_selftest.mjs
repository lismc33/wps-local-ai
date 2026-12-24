#!/usr/bin/env node
// stage43_shim_selftest.mjs - stage42-B Webview shim isolated Node vm selftest.
// Usage: runtime\node.exe gateway\stage43_shim_selftest.mjs
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "hook", "stage31_network.js"), "utf8");

function extractArray(varName) {
  const decl = "var " + varName + " = [";
  const start = src.indexOf(decl);
  assert.ok(start >= 0, "decl " + varName);
  const close = src.indexOf("].join(\"\\n\");", start);
  assert.ok(close > start, "close " + varName);
  const inner = src.slice(start + decl.length, close);
  return vm.runInNewContext("[" + inner + "].join(\"\\n\")", {}, { timeout: 1000 });
}



function makeGlobals({ href }) {
  const win = {};
  const captured = [];
  class Headers {
    constructor(init) { this._h = new Map(); if (init) this.add(init); }
    add(init) {
      if (!init) return;
      const entries = init instanceof Headers ? Object.fromEntries(init._h) : init;
      for (const [k, v] of Object.entries(entries || {})) this._h.set(String(k).toLowerCase(), v);
    }
    has(k) { return this._h.has(String(k).toLowerCase()); }
    set(k, v) { this._h.set(String(k).toLowerCase(), v); }
    delete(k) { this._h.delete(String(k).toLowerCase()); }
    forEach(fn) { for (const [k, v] of this._h) fn(v, k, this); }
    get(k) { return this._h.get(String(k).toLowerCase()); }
    toObject() { return Object.fromEntries(this._h); }
  }
  const fetchFn = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input?.url || String(input || "");
    captured.push({ kind: "fetch", url, init: { ...init, headers: init?.headers?.toObject ? init.headers.toObject() : (init?.headers || {}) } });
    return { status: 200, ok: true, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ code: 0, data: { ai_available: true, reason_code: 1001, can_continue: true, has_privilege: true } }), json: async () => ({ code: 0 }) };
  };
  class XMLHttpRequest {
    constructor() { this._headers = {}; this.withCredentials = true; }
    open(method, url) { this.method = method; this.url = url; captured.push({ kind: "xhr.open", url, xhr: this, method }); }
    setRequestHeader(k, v) { this._headers[k] = v; captured.push({ kind: "xhr.setHeader", url: this.url, key: k, value: v, xhr: this }); }
    send(body) { const lower = {}; for (const [k, v] of Object.entries(this._headers || {})) lower[String(k).toLowerCase()] = v; this.body = body; captured.push({ kind: "xhr.send", url: this.url, headers: lower, withCredentials: this.withCredentials, body }); }
    getAllResponseHeaders() { return ""; }
  }
  const location = new URL(href, "https://personal.local.wps.cn/");
  const attrs = new Map();
  const document = {
    documentElement: {
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); }
    },
    createElement(tag) { return { tagName: String(tag).toLowerCase(), src: "", textContent: "", async: false, setAttribute() {}, appendChild() {}, remove() {} }; },
    getElementById() { return null; },
    head: { appendChild() {} }
  };
  win.fetch = fetchFn; win.Headers = Headers; win.XMLHttpRequest = XMLHttpRequest; win.location = location; win.document = document; win.self = win; return { location, document, fetch: fetchFn, Headers, XMLHttpRequest, captured, window: win, location, attrs };
}

function runArray(varName, globals) {
  const sandbox = {};
  const code = extractArray(varName);
  Object.assign(sandbox, globals); sandbox.self = globals.window; sandbox.window = globals.window; sandbox.URL = URL; sandbox.JSON = JSON; sandbox.Date = Date; sandbox.Promise = Promise; sandbox.Object = Object; sandbox.String = String; sandbox.Number = Number; sandbox.Boolean = Boolean; sandbox.RegExp = RegExp; sandbox.Map = Map; sandbox.Set = Set; sandbox.setTimeout = function() {}; sandbox.clearTimeout = function() {}; sandbox.TextDecoder = class { decode(v) { return String(v || ""); } }; sandbox.AbortController = class { constructor() { this.signal = {}; } abort() {} };
  vm.runInNewContext(code, sandbox, { timeout: 1000 });
  return sandbox;
}

function main() {
  const pdfCode = extractArray("pdfMainShim");
  const etCode = extractArray("etEntShim");
  assert.ok(pdfCode.includes("/privilege_auth/"), "pdf allowed includes /privilege_auth/");
  assert.ok(pdfCode.includes("x-pop-token") && pdfCode.includes("x-user-token") && pdfCode.includes("x-csrftoken"), "pdf strips login headers");
  assert.ok(etCode.includes("data-dsh-et-ent-shim"), "et shim marker");
  assert.ok(etCode.includes("withCredentials=false"), "et XHR withCredentials=false");
  assert.ok(etCode.includes("/privilege_auth/"), "et path scope");
  console.log("[1/7] source extraction OK");

  const g1 = makeGlobals({ href: "https://personal.local.wps.cn/addons/kwebaipdfinsight/entry.html" });
  runArray("pdfMainShim", g1);
  const req1 = { method: "POST", headers: { "Content-Type": "application/json", "Client-Ver": "202508", "X-Pop-Token": "secret", Cookie: "wps_sid=x" }, credentials: "include", body: "{}" };
  g1.window.fetch("https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use", req1);
  const last1 = g1.captured.at(-1);
  assert.equal(last1.kind, "fetch");
  assert.equal(last1.url, "http://127.0.0.1:8788/privilege_auth/v2/can_use");
  assert.equal(last1.init.credentials, "omit");
  assert.equal(last1.init.headers["x-client-component"], "pdf");
  assert.ok(!("x-pop-token" in last1.init.headers), "no x-pop-token");
  assert.ok(!("cookie" in last1.init.headers), "no cookie");
  assert.ok(!("authorization" in last1.init.headers), "no authorization");
  console.log("[2/7] PDF page fetch rewrite + strip OK");

  for (const href of [
    "https://personal.local.wps.cn/addons/kpdfaigcbox/res/dist/index.html",
    "https://personal.local.wps.cn/addons/kpubaigcbox/res/dist/entry.html",
    "https://personal.local.wps.cn/addons/pool/win-i386/kpubaigcbox_3.1.0.28075/res/dist/entry.html"
  ]) {
    const g2 = makeGlobals({ href });
    runArray("pdfMainShim", g2);
    const pdfMarker2 = JSON.parse(g2.document.documentElement.getAttribute("data-dsh-pdf-shim"));
    assert.equal(pdfMarker2.xhr, true, "xhr wrapped for " + href);
    assert.equal(pdfMarker2.fetch, true, "fetch wrapped for " + href);
    g2.window.fetch("https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Pop-Token": "secret", Cookie: "wps_sid=x" },
      credentials: "include",
      body: "{}"
    });
    const lastF2 = g2.captured.at(-1);
    assert.equal(lastF2.kind, "fetch");
    assert.equal(lastF2.url, "http://127.0.0.1:8788/privilege_auth/v2/can_use");
    assert.equal(lastF2.init.credentials, "omit");
    assert.equal(lastF2.init.headers["x-client-component"], "pdf");
    assert.ok(!("x-pop-token" in lastF2.init.headers), "no x-pop-token");
    assert.ok(!("cookie" in lastF2.init.headers), "no cookie");
    const xhr2 = new g2.window.XMLHttpRequest();
    xhr2.open("POST", "https://personal-ai-bus.wps.cn/privilege_auth/v2/can_use");
    assert.equal(xhr2.url, "http://127.0.0.1:8788/privilege_auth/v2/can_use");
    assert.equal(xhr2.withCredentials, false);
    xhr2.setRequestHeader("Cookie", "wps_sid=secret");
    xhr2.setRequestHeader("x-pop-token", "secret");
    xhr2.setRequestHeader("x-client-component", "pdf");
    xhr2.send("{}");
    const send2 = g2.captured.find((x) => x.kind === "xhr.send");
    const sets2 = g2.captured.filter((x) => x.kind === "xhr.setHeader");
    assert.equal(send2.url, "http://127.0.0.1:8788/privilege_auth/v2/can_use");
    assert.equal(send2.withCredentials, false);
    assert.equal(send2.headers["x-client-component"], "pdf");
    assert.ok(!sets2.some((x) => /^(cookie|x-pop-token|x-user-token|x-csrftoken|authorization)$/i.test(x.key)), "login headers dropped");
    assert.equal(xhr2.__dshPdfCompHdr, true, "component header managed by shim");
  }
  console.log("[3/7] PDF page (kpdfaigcbox + kpubaigcbox + pool) fetch & XHR rewrite + strip OK");

  for (const href of [
    "https://personal.local.wps.cn/addons/ketaitoolbox/entry.html",
    "file:///D:/WPS/addons/ketaiconditionalformat/webview/entry.html",
    "https://et.local.wps.cn/addons/ketaiconditionalformat/webview/entry.html"
  ]) {
    const g = makeGlobals({ href });
    runArray("etEntShim", g);
    const req = { method: "POST", headers: { "Content-Type": "application/json", "Client-Ver": "202508", "X-Pop-Token": "secret", Cookie: "wps_sid=x" }, credentials: "include", body: "{}" };
    g.window.fetch("/privilege_auth/v2/can_use", req);
    const last = g.captured.at(-1);
    assert.equal(last.kind, "fetch");
    assert.equal(last.url, "http://127.0.0.1:8788/privilege_auth/v2/can_use");
    assert.equal(last.init.credentials, "omit");
    assert.equal(last.init.headers["x-client-component"], "et");
    assert.ok(!("x-pop-token" in last.init.headers), "no x-pop-token");
    assert.ok(!("cookie" in last.init.headers), "no cookie");
    const marker = JSON.parse(g.document.documentElement.getAttribute("data-dsh-et-ent-shim"));
    assert.equal(marker.transport, "fetch+xhr");
    assert.equal(marker.xhr, true);
    const xhr = new g.window.XMLHttpRequest();
    xhr.open("POST", "https://personal-ai-bus.kdocs.cn/privilege_auth/v2/can_use");
    assert.equal(xhr.url, "http://127.0.0.1:8788/privilege_auth/v2/can_use");
    assert.equal(xhr.withCredentials, false);
    xhr.withCredentials = true; // simulate axios setting withCredentials after open()
    xhr.setRequestHeader("Cookie", "wps_sid=secret");
    xhr.setRequestHeader("x-user-token", "secret");
    xhr.send("{}");
    const send = g.captured.find((x) => x.kind === "xhr.send");
    const sets = g.captured.filter((x) => x.kind === "xhr.setHeader");
    assert.equal(send.withCredentials, false);
    assert.equal(send.headers["x-client-component"], "et");
    assert.ok(!sets.some((x) => /^(cookie|x-pop-token|x-user-token|x-csrftoken|authorization)$/i.test(x.key)), "login headers dropped");
    assert.equal(xhr.__dshEtComp, true, "component header managed by shim");
  }
  console.log("[4/7] Excel toolbox/conditional (file/personal/et.local.wps.cn) fetch + XHR rewrite OK");

  const g5 = makeGlobals({ href: "https://personal.local.wps.cn/addons/kwebaipdfinsight/entry.html" });
  runArray("pdfMainShim", g5);
  g5.window.fetch("https://account.wps.cn/airealname", { method: "POST", headers: { Cookie: "keep=1" } });
  let last5 = g5.captured.at(-1);
  assert.equal(last5.url, "https://account.wps.cn/airealname");
  assert.equal(last5.init.headers.Cookie || last5.init.headers.cookie, "keep=1");
  g5.window.fetch("https://www.wps.cn/xxx", { method: "GET" });
  last5 = g5.captured.at(-1);
  assert.equal(last5.url, "https://www.wps.cn/xxx");
  console.log("[5/7] non-whitelist URLs untouched OK");

  const disabled = src.replace("/*__SHIM_ENABLED__*/ true /*__END__*/", "/*__SHIM_ENABLED__*/ false /*__END__*/");
  assert.ok(disabled.includes("/*__SHIM_ENABLED__*/ false /*__END__*/"), "SHIM_ENABLED replaced");
  assert.ok(disabled.includes("if (ok && SHIM_ENABLED && result && /\\/addons\\/"), "et branch exists and remains gated");
  console.log("[6/7] SHIM_ENABLED=false semantic gate OK");

  const g7 = makeGlobals({ href: "https://lingxi.wps.cn/" });
  runArray("etEntShim", g7);
  runArray("pdfMainShim", g7);
  assert.equal(g7.document.documentElement.getAttribute("data-dsh-et-ent-shim"), null);
  assert.equal(g7.document.documentElement.getAttribute("data-dsh-pdf-shim"), null);
  console.log("[7/7] non-AI page no shim install OK");

  console.log("ALL 7/7 STAGE43 WEBVIEW SHIM SELFTESTS PASSED");
}

main();
