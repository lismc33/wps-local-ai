/*
 * stage31_network.js - same-session read-only probe for WPS-private CEF JS injection.
 * This first revision deliberately does not call cef_add_js_inject_info: five real argument
 * strings must be observed before constructing a shim registration.
 */
'use strict';
(function stage31CefProbe() {
    function slog(m) { try { log('[stage31] ' + m); } catch (e) {} }
    function cefString(p) {
        try {
            if (!p || p.isNull()) return '<null>';
            var s = p.readPointer();
            var n = p.add(8).readU64().toNumber();
            if (s.isNull() || n === 0) return '';
            if (n < 0 || n > 262144) return '<invalid-length:' + n + '>';
            return s.readUtf16String(Math.min(n, 4096)) || '';
        } catch (e) { return '<unreadable:' + e.message + '>'; }
    }
    function clean(s) {
        return String(s).replace(/(cookie\s*:\s*)[^"\r\n]+/ig, '$1<redacted>')
            .replace(/(wps_sid=)[^&\s"\\]+/ig, '$1<redacted>')
            .replace(/(authorization\s*:\s*)[^"\r\n]+/ig, '$1<redacted>');
    }
    function caller(ctx) {
        try {
            return Thread.backtrace(ctx, Backtracer.ACCURATE).slice(1, 5).map(function (a) {
                var m = Process.findModuleByAddress(a);
                return m ? m.name + '+0x' + a.sub(m.base).toString(16) : String(a);
            }).join(' <- ');
        } catch (e) { return '<bt:' + e.message + '>'; }
    }
    var cef = null;
    try { cef = Process.findModuleByName('libcef.dll'); } catch (e) {}
    if (!cef) { slog('libcef not loaded in pid=' + Process.id + '; probe skipped'); return; }
    try {
        var add = cef.findExportByName('cef_add_js_inject_info');
        Interceptor.attach(add, {
            onEnter: function (a) {
                try {
                    var parts = [];
                    for (var i = 0; i < 5; i++) parts.push('a' + i + '=' + JSON.stringify(clean(cefString(a[i])).slice(0, 1600)));
                    slog('cef_add_js_inject_info ' + parts.join(' ') + ' bt=' + caller(this.context));
                } catch (e) { slog('add probe error: ' + e.message); }
            }
        });
        slog('hooked libcef!cef_add_js_inject_info (export RVA 0x25e660; five cef_string_t*; read-only)');
    } catch (e) { slog('add hook skipped: ' + e.message); }
    try {
        var sync = cef.findExportByName('cef_sync_js_inject_info');
        Interceptor.attach(sync, {
            onEnter: function () { try { slog('cef_sync_js_inject_info() bt=' + caller(this.context)); } catch (e) {} }
        });
        slog('hooked libcef!cef_sync_js_inject_info (export RVA 0x25e8a0; void; read-only)');
    } catch (e) { slog('sync hook skipped: ' + e.message); }

    /*
     * Candidate 4, read-only first: cef_v8value_create_string runs on a thread with an entered
     * V8 context. Evaluate a JSON.stringify expression in that current context, then read the
     * returned cef_v8value_t string. cef_v8context_t layout in this libcef:
     *   base=0x28; get_task_runner=0x28 ... eval=0x68.
     * eval(self, code, script_url, start_line, &retval, &exception) -> int.
     * cef_v8value_t: base=0x28; get_string_value=0xc8.
     */
    var v8Busy = false;
    var v8Attempts = 0;
    var lastV8Result = '';
    /* stage32 双通路归因开关：runner --no-shim（或 DSH_SHIM_DISABLE=1）时为 false，
     * 只保留只读 V8 probe，不向主世界安装 WpsRequestImpl/WpsEncryptRequestImpl fetch shim。
     * 用于验证「原生 Extention.Network.httpRequest 路径」是否能独立到达网关。 */
    var SHIM_ENABLED = /*__SHIM_ENABLED__*/ true /*__END__*/;
    var mainShim = [
        "(function(){",
        "try{",
        "  if(location.pathname!=='/addons/kwebaihistorysession/entry.html')return;",
        "  var oldDiag=document.getElementById('dsh-stage31-diag');if(oldDiag)oldDiag.remove();document.documentElement.removeAttribute('data-dsh-stage31-errors');document.documentElement.removeAttribute('data-dsh-stage31-shim-list');",
        "  var gateway='http://127.0.0.1:8788';",
        "  var official={'api.wps.cn':1,'copilot-api.wps.cn':1,'copilot-api-b.wps.cn':1,'personal-aibus.wps.cn':1};",
        "  function allowed(path){return path==='/office/v5/ai/sessions/list'||path==='/office/v5/ai/sessions/history/list'||path==='/office/v5/ai/sessions/create'||path==='/office/v5/ai/sessions/close'||path==='/office/v5/commons/security/encryption/info'||/^\\/office\\/v5\\/ai\\/sessions\\/[^\\/?#]+\\/history\\/[^\\/?#]+\\/(feedback|delete)$/.test(path)}",
        "  var chunks=self.webpackChunkkwebai_history_session;var req=null;var marker={chunk:!!chunks};",
        "  if(!chunks)throw new Error('webpackChunkkwebai_history_session missing');",
        "  chunks.push([['dsh-stage31-'+Date.now()],{},function(r){req=r}]);",
        "  marker.require=!!req;marker.cached=!!(req&&req.c&&req.c[6521]);",
        "  var exports6521=null;try{exports6521=req&&req(6521)}catch(x){marker.requireError=String(x&&x.message||x)}var Cls=exports6521&&exports6521.WpsRequestImpl;",
        "  if(!Cls)throw new Error('WpsRequestImpl cache missing');",
        "  var original=Cls.prototype.request;var Enc=null;var original182=null;",
        "  var replacement=function(e){",
        "    try{document.documentElement.setAttribute('data-dsh-stage31-request',String(e&&e.url||''))}catch(x){}",
        "    var self=this;var u=null;try{u=new URL(String(e&&e.url||''),gateway)}catch(x){}",
        "    if(!u||!allowed(u.pathname)||!(official[u.hostname]||u.origin===gateway)){var fallback=(Enc&&self instanceof Enc)?original182:original;return fallback.apply(self,arguments)}",
        "    return new Promise(function(resolve,reject){",
        "      var target=u.origin===gateway?u.href:gateway+u.pathname+u.search;var done=false;",
        "      function mark(v){try{document.documentElement.setAttribute('data-dsh-stage31-last',JSON.stringify(v))}catch(x){}}",
        "      try{",
        "        var method=String(e.method||'POST').toUpperCase();var headers=Object.assign({},e.headers||{});var ct=headers.contentType;delete headers.contentType;if(!Object.keys(headers).some(function(k){return k.toLowerCase()==='x-client-component'}))headers['x-client-component']='wps';",
        "        if(ct&&!Object.keys(headers).some(function(k){return k.toLowerCase()==='content-type'}))headers['Content-Type']=ct;",
        "        var init={method:method,headers:headers,credentials:'omit',cache:'no-store'};",
        "        if(method!=='GET'&&method!=='HEAD')init.body=JSON.stringify(e.data||{});",
        "        var timer=setTimeout(function(){if(done)return;done=true;mark({path:u.pathname,timeout:true});reject({code:-2,msg:'timeout',data:null})},15000);",
        "        fetch(target,init).then(function(r){return r.text().then(function(text){if(done)return;clearTimeout(timer);mark({path:u.pathname,status:r.status,ok:r.ok});if(!r.ok){done=true;reject({code:r.status,msg:'HTTP '+r.status,data:null});return}try{var json=JSON.parse(text);done=true;resolve(json)}catch(x){done=true;reject({code:-3,msg:String(x&&x.message||x),data:null})}})}).catch(function(x){if(done)return;clearTimeout(timer);done=true;mark({path:u.pathname,error:String(x&&x.message||x)});reject({code:-1,msg:String(x&&x.message||x),data:null})});",
        "      }catch(x){if(!done){done=true;reject(x)}}",
        "    });",
        "  };",
        "  Cls.prototype.request=replacement;marker.replaced=Cls.prototype.request===replacement;",
        "  var exports182=req(182);Enc=exports182&&exports182.WpsEncryptRequestImpl;if(!Enc)throw new Error('WpsEncryptRequestImpl missing');original182=Enc.prototype.request;Enc.prototype.request=replacement;marker.replaced182=Enc.prototype.request===replacement;",
        "  document.documentElement.setAttribute('data-dsh-stage31-main',JSON.stringify(marker));",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-stage31-main','MODULE_ERR:'+String(e&&e.message))}catch(x){}}",
        "})()"
    ].join("\n");
    function makeCefString(s) {
        var text = String(s);
        var mem = Memory.alloc(24 + (text.length + 1) * 2);
        var data = mem.add(24);
        for (var i = 0; i < text.length; i++) data.add(i * 2).writeU16(text.charCodeAt(i));
        data.add(text.length * 2).writeU16(0);
        mem.writePointer(data);
        mem.add(8).writeU64(text.length);
        mem.add(16).writePointer(NULL);
        return mem;
    }
    function releaseCef(o) {
        try { if (o && !o.isNull()) new NativeFunction(o.add(0x30).readPointer(), 'int', ['pointer'])(o); } catch (e) {}
    }
    function evalCurrent(code, mainWorldProbe) {
        var ctx = NULL, retval = NULL;
        try {
            var getCurrent = new NativeFunction(cef.findExportByName('cef_v8context_get_current_context'), 'pointer', []);
            ctx = getCurrent();
            if (ctx.isNull()) return { ok: false, error: 'no-current-context' };
            var evalFn = new NativeFunction(ctx.add(0x68).readPointer(), 'int', ['pointer', 'pointer', 'pointer', 'int', 'pointer', 'pointer']);
            var out = Memory.alloc(16);
            out.writePointer(NULL); out.add(8).writePointer(NULL);
            var ok = evalFn(ctx, makeCefString(code), makeCefString('dsh-stage31-probe.js'), 1, out, out.add(8));
            retval = out.readPointer();
            var result = '';
            if (ok && !retval.isNull()) {
                var getString = new NativeFunction(retval.add(0xc8).readPointer(), 'pointer', ['pointer']);
                var str = getString(retval);
                result = cefString(str);
                try {
                    var freeStr = new NativeFunction(cef.findExportByName('cef_string_userfree_utf16_free'), 'void', ['pointer']);
                    freeStr(str);
                } catch (e) {}
            }
            if (ok && mainWorldProbe && result.indexOf('/addons/kwebaihistorysession/entry.html') >= 0 && (result.indexOf('replaced182') < 0 || result.indexOf('\"diag\":true') >= 0)) {
                var mainRet = NULL;
                try {
                    // The current WPS context is an isolated world with a full native Network object.
                    // A script DOM element executes in the page's main world and shares documentElement,
                    // so the next read-only eval can prove the main-world state without frame pointers.
                    var domCode = "(function(){try{var s=document.createElement('script');s.textContent=" + JSON.stringify(mainWorldProbe) + ";(document.head||document.documentElement).appendChild(s);s.remove();return 'dom-script-ok'}catch(e){return 'dom-script-error:'+String(e&&e.message)}})()";
                    var mainOut = Memory.alloc(16);
                    mainOut.writePointer(NULL); mainOut.add(8).writePointer(NULL);
                    var mainOk = evalFn(ctx, makeCefString(domCode), makeCefString('dsh-stage31-dom-probe.js'), 1, mainOut, mainOut.add(8));
                    mainRet = mainOut.readPointer();
                    slog('main-world DOM script eval ok=' + mainOk + ' (WpsRequestImpl/WpsEncryptRequestImpl fetch shim)');
                } catch (e) { slog('main-world probe skipped: ' + e.message); }
                releaseCef(mainRet);
            }
            return { ok: !!ok, result: result, exception: out.add(8).readPointer() };
        } catch (e) {
            return { ok: false, error: e.message };
        } finally {
            releaseCef(retval);
            releaseCef(ctx);
        }
    }
    try {
        var createString = cef.findExportByName('cef_v8value_create_string');
        Interceptor.attach(createString, {
            onEnter: function () {
                if (v8Busy || v8Attempts >= 80) return;
                v8Busy = true;
                v8Attempts++;
                try {
                    var code = "(function(){try{var n=window.Extention&&window.Extention.Network;return JSON.stringify({href:location.origin+location.pathname,network:typeof n,httpRequest:typeof(n&&n.httpRequest),mainMarker:document.documentElement.getAttribute('data-dsh-stage31-main'),last:document.documentElement.getAttribute('data-dsh-stage31-last'),request:document.documentElement.getAttribute('data-dsh-stage31-request'),diag:!!document.getElementById('dsh-stage31-diag')})}catch(e){return JSON.stringify({error:String(e&&e.message)})}})()";
                    var mainProbe = SHIM_ENABLED ? mainShim : null;
                    var r = evalCurrent(code, mainProbe);
                    if (r.result && r.result !== lastV8Result) { lastV8Result = r.result; slog('V8 probe ' + clean(r.result)); }
                    else if (v8Attempts <= 2) slog('V8 probe no result: ok=' + r.ok + ' error=' + (r.error || '') + ' exception=' + (r.exception || ''));
                    if (!SHIM_ENABLED && v8Attempts === 1) slog('shim DISABLED by runner flag (dual-path attribution run): read-only probe only');
                } catch (e) { slog('V8 probe error: ' + e.message); }
                v8Busy = false;
            }
        });
        slog('hooked libcef!cef_v8value_create_string for same-thread read-only V8 eval');
    } catch (e) { slog('V8 hook skipped: ' + e.message); }
})();
