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
    var lastV8Result = '';
    var v8LastEval = 0;
    var v8LastHref = '';
    var v8HrefCounts = new Map();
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
    var wppMainShim = [
        "(function(){",
        "try{",
        "  if(!/^\\/addons\\/kwppcopilot\\/generateppt\\/entry\\/(?:index|popup)\\.html$/i.test(location.pathname))return;",
        "  if(window.__DSH_WPP_SHIM_V7__)return;",
        "  window.__DSH_WPP_SHIM_V7__=1;",
        "  var gateway='http://127.0.0.1:8788';",
        "  var official={'api.wps.cn':1,'copilot-api.wps.cn':1,'copilot-api-b.wps.cn':1,'copilot-api.kdocs.cn':1,'personal-aibus.wps.cn':1,'personal-ai-bus.wps.cn':1,'personal-ai-bus.kdocs.cn':1,'docer-api.wps.cn':1,'docer-api.kdocs.cn':1,'vas.wps.cn':1,'kvas-api.wps.cn':1,'ippt.wps.cn':1};",
        "  function allowed(path){return path.indexOf('/office/v5/ai/generator/slides/')===0||path.indexOf('/office/v5/ai/slides/')===0||path.indexOf('/office/v5/ai/wpp/proof/')===0||path.indexOf('/office/v5/ai/sessions/')===0||path.indexOf('/office/v5/ai/aigc/completions/compose')===0||path.indexOf('/privilege_auth/')===0||path.indexOf('/office/v5/ai/ingress/privilege/')===0||path.indexOf('/download/beautify/v2/delay/')===0||path==='/office/v5/commons/security/encryption/info'||path==='/ai_entry/v3/encrypted/info'}",
        "  var marker={page:location.pathname,ver:7,fetch:false,xhr:false,wpsReqId:null,wpsEncId:null,loadReqId:null,wpsReq:false,wpsEnc:false,wpsEncCancel:false,loadReq:false};",
        "  function saveMarker(){try{document.documentElement.setAttribute('data-dsh-wpp-shim',JSON.stringify(marker))}catch(x){}}",
        "  var seenUrls=[];",
        "  function noteSeen(tag,raw){try{var u=new URL(String(raw||''),location.href);var s=tag+':'+u.host+u.pathname;seenUrls.push(s);if(seenUrls.length>6)seenUrls.shift();document.documentElement.setAttribute('data-dsh-wpp-last',seenUrls.join(' | '))}catch(x){}}",
        "  window.__DSH_WPP_NOTE__=noteSeen;",
        "  function rewriteUrl(raw){try{var u=new URL(String(raw||''),location.href);if((official[u.hostname]||u.origin===gateway)&&allowed(u.pathname))return gateway+u.pathname+u.search}catch(x){}return null}",
        "  window.__DSH_WPP_REWRITE__=rewriteUrl;",
        "  var nativeFetch=window.__DSH_WPP_NATIVE_FETCH__||(typeof window.fetch==='function'?window.fetch.bind(window):null);",
        "  if(nativeFetch&&!window.__DSH_WPP_NATIVE_FETCH__)window.__DSH_WPP_NATIVE_FETCH__=nativeFetch;",
        "  if(nativeFetch){",
        "    window.__DSH_WPP_FETCH_WRAPPED__=6;",
        "    window.fetch=function(input,init){",
        "      try{",
        "        var urlStr=typeof input==='string'?input:(input&&input.url?input.url:'');",
        "        if(window.__DSH_WPP_NOTE__)window.__DSH_WPP_NOTE__('F',urlStr);",
        "        var rw=window.__DSH_WPP_REWRITE__||rewriteUrl;",
        "        var target=rw(urlStr);",
        "        if(target){",
        "          var nextInit=Object.assign({},init||{});",
        "          if(input&&typeof input==='object'&&!nextInit.method&&input.method)nextInit.method=input.method;",
        "          var hdrs=new Headers(nextInit.headers||(input&&input.headers)||undefined);",
        "          if(!hdrs.has('x-client-component'))hdrs.set('x-client-component','wpp');",
        "          nextInit.headers=hdrs;nextInit.credentials='omit';",
        "          if(window.__DSH_WPP_NOTE__)window.__DSH_WPP_NOTE__('F->GW',target);",
        "          return nativeFetch(target,nextInit);",
        "        }",
        "      }catch(x){}",
        "      return nativeFetch(input,init);",
        "    };",
        "  }",
        "  marker.fetch=!!window.__DSH_WPP_FETCH_WRAPPED__;",
        "  if(window.XMLHttpRequest&&window.XMLHttpRequest.prototype&&!window.__DSH_WPP_XHR_WRAPPED__){",
        "    window.__DSH_WPP_XHR_WRAPPED__=1;",
        "    var origOpen=window.XMLHttpRequest.prototype.open;",
        "    var origSetHdr=window.XMLHttpRequest.prototype.setRequestHeader;",
        "    var origSend=window.XMLHttpRequest.prototype.send;",
        "    window.XMLHttpRequest.prototype.open=function(method,url){",
        "      try{var rw=window.__DSH_WPP_REWRITE__||rewriteUrl;var target=rw(url);if(target){arguments[1]=target;this.__dshWpp=target;this.__dshWppCompHdr=false;try{document.documentElement.setAttribute('data-dsh-wpp-last',target)}catch(x){}}}catch(x){}",
        "      return origOpen.apply(this,arguments);",
        "    };",
        "    window.XMLHttpRequest.prototype.setRequestHeader=function(k,v){",
        "      try{if(this.__dshWpp&&String(k||'').toLowerCase()==='x-client-component')this.__dshWppCompHdr=true}catch(x){}",
        "      return origSetHdr.apply(this,arguments);",
        "    };",
        "    window.XMLHttpRequest.prototype.send=function(){",
        "      try{if(this.__dshWpp&&!this.__dshWppCompHdr){this.__dshWppCompHdr=true;origSetHdr.call(this,'x-client-component','wpp')}}catch(x){}",
        "      return origSend.apply(this,arguments);",
        "    };",
        "  }",
        "  marker.xhr=!!window.__DSH_WPP_XHR_WRAPPED__;",
        "  function buildGatewayRequest(e,signal){",
        "    var u=null;try{u=new URL(String(e&&e.url||''),gateway)}catch(x){}",
        "    if(!u||!allowed(u.pathname)||!(official[u.hostname]||u.origin===gateway))return null;",
        "    var target=u.origin===gateway?u.href:gateway+u.pathname+u.search;",
        "    var method=String((e&&(e.method||e.type))||'POST').toUpperCase();",
        "    var headers=Object.assign({},(e&&e.headers)||{});",
        "    var ct=headers.contentType;delete headers.contentType;",
        "    if(ct&&!Object.keys(headers).some(function(k){return k.toLowerCase()==='content-type'}))headers['Content-Type']=ct;",
        "    if(!Object.keys(headers).some(function(k){return k.toLowerCase()==='x-client-component'}))headers['x-client-component']='wpp';",
        "    if(method!=='GET'&&method!=='HEAD'&&!Object.keys(headers).some(function(k){return k.toLowerCase()==='content-type'}))headers['Content-Type']='application/json';",
        "    var init={method:method,headers:headers,credentials:'omit',cache:'no-store'};",
        "    if(signal)init.signal=signal;",
        "    if(method!=='GET'&&method!=='HEAD'){var rawData=e&&typeof e.data!=='undefined'?e.data:(e&&typeof e.body!=='undefined'?e.body:{});init.body=typeof rawData==='string'?rawData:JSON.stringify(rawData||{});}",
        "    return {target:target,pathname:u.pathname,init:init};",
        "  }",
        "  function runGatewayFetch(e,reqInfo){",
        "    try{document.documentElement.setAttribute('data-dsh-wpp-last',reqInfo.target)}catch(x){}",
        "    var fetchFn=nativeFetch||window.fetch;",
        "    return new Promise(function(resolve,reject){",
        "      var done=false;var ms=(e&&Number(e.timeout)>0)?Number(e.timeout):60000;",
        "      var timer=setTimeout(function(){if(done)return;done=true;reject({code:-2,msg:'timeout',data:null})},ms);",
        "      try{",
        "        fetchFn(reqInfo.target,reqInfo.init).then(function(r){",
        "          var ct=String((r.headers&&r.headers.get('content-type'))||'').toLowerCase();",
        "          if(ct.indexOf('text/event-stream')>=0&&r.body&&typeof r.body.getReader==='function'&&e&&typeof e.onMessage==='function'){",
        "            var reader=r.body.getReader();var dec=new TextDecoder('utf-8');var buf='';var lastObj=null;",
        "            function pump(){",
        "              reader.read().then(function(ch){",
        "                if(ch.done){if(!done){clearTimeout(timer);done=true;resolve(lastObj||{code:0,data:null})}return}",
        "                buf+=dec.decode(ch.value,{stream:true});var lines=buf.split(/\\r?\\n/);buf=lines.pop()||'';",
        "                for(var i=0;i<lines.length;i++){var ln=lines[i].trim();if(ln.indexOf('data:')===0){var raw=ln.slice(5).trim();if(!raw||raw==='[DONE]')continue;try{var obj=JSON.parse(raw);lastObj=obj;e.onMessage(obj)}catch(ex){}}}",
        "                pump();",
        "              }).catch(function(err){if(!done){clearTimeout(timer);done=true;reject({code:-1,msg:String(err&&err.message||err),data:null})}});",
        "            }",
        "            pump();return;",
        "          }",
        "          return r.text().then(function(txt){",
        "            if(done)return;clearTimeout(timer);",
        "            if(!r.ok){done=true;reject({code:r.status,msg:'HTTP '+r.status,data:null});return}",
        "            try{done=true;resolve(JSON.parse(txt))}catch(err){done=true;resolve(txt)}",
        "          });",
        "        }).catch(function(err){if(done)return;clearTimeout(timer);done=true;reject({code:-1,msg:String(err&&err.message||err),data:null})});",
        "      }catch(err){if(!done){clearTimeout(timer);done=true;reject(err)}}",
        "    });",
        "  }",
        "  function findModuleId(wpReq,knownIds,sig){",
        "    var mods=wpReq&&wpReq.m;",
        "    if(!mods)return null;",
        "    for(var i=0;i<knownIds.length;i++){if(typeof mods[knownIds[i]]==='function')return knownIds[i]}",
        "    var keys=Object.keys(mods);",
        "    for(var j=0;j<keys.length;j++){",
        "      var k=keys[j];var fn=mods[k];",
        "      if(typeof fn==='function'){try{var src=Function.prototype.toString.call(fn);if(src.indexOf(sig)>=0)return Number(k)||k}catch(x){}}",
        "    }",
        "    return null;",
        "  }",
        "  function patchWppModules(attempt){",
        "    try{",
        "      var chunks=self.webpackChunkkwebwppai_generateppt;",
        "      if(!chunks){if(attempt<10)setTimeout(function(){patchWppModules(attempt+1)},300);return}",
        "      var wpReq=null;try{chunks.push([['dsh-wpp-shim-'+Date.now()+'-'+attempt],{},function(r){wpReq=r}])}catch(x){}",
        "      if(!wpReq){if(attempt<10)setTimeout(function(){patchWppModules(attempt+1)},300);return}",
        "      if(!marker.wpsReq){",
        "        try{",
        "          var reqId=findModuleId(wpReq,[11757,22888],'.WpsRequestImpl=');",
        "          if(reqId!==null){",
        "            var expReq=wpReq(reqId);var Cls=expReq&&expReq.WpsRequestImpl;",
        "            if(Cls&&Cls.prototype&&typeof Cls.prototype.request==='function'){",
        "              if(!Cls.prototype.request.__dshWppWrapped){",
        "                var origReq=Cls.prototype.request;",
        "                var wrappedReq=function(e){",
        "                  var reqInfo=buildGatewayRequest(e,null);",
        "                  if(!reqInfo)return origReq.apply(this,arguments);",
        "                  return runGatewayFetch(e,reqInfo);",
        "                };",
        "                wrappedReq.__dshWppWrapped=true;",
        "                Cls.prototype.request=wrappedReq;",
        "              }",
        "              marker.wpsReqId=reqId;marker.wpsReq=true;",
        "            }",
        "          }",
        "        }catch(x){marker.errReq=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      if(!marker.wpsEnc){",
        "        try{",
        "          var encId=findModuleId(wpReq,[49035,57300],'.WpsEncryptRequestImpl=');",
        "          if(encId!==null){",
        "            var expEnc=wpReq(encId);var Enc=expEnc&&expEnc.WpsEncryptRequestImpl;",
        "            if(Enc&&Enc.prototype&&typeof Enc.prototype.request==='function'){",
        "              if(!Enc.prototype.request.__dshWppWrapped){",
        "                var origEnc=Enc.prototype.request;",
        "                var wrappedEnc=function(e){",
        "                  var reqInfo=buildGatewayRequest(e,null);",
        "                  if(!reqInfo)return origEnc.apply(this,arguments);",
        "                  return runGatewayFetch(e,reqInfo);",
        "                };",
        "                wrappedEnc.__dshWppWrapped=true;",
        "                Enc.prototype.request=wrappedEnc;",
        "              }",
        "              marker.wpsEncId=encId;marker.wpsEnc=true;",
        "              if(typeof Enc.prototype.requestCancelable==='function'){",
        "                if(!Enc.prototype.requestCancelable.__dshWppWrapped){",
        "                  var origEncC=Enc.prototype.requestCancelable;",
        "                  var wrappedEncC=function(e){",
        "                    var ac=typeof AbortController==='function'?new AbortController():null;",
        "                    var reqInfo=buildGatewayRequest(e,ac?ac.signal:null);",
        "                    if(!reqInfo)return origEncC.apply(this,arguments);",
        "                    var p=runGatewayFetch(e,reqInfo);",
        "                    return [p,function(){try{if(ac)ac.abort()}catch(x){}}];",
        "                  };",
        "                  wrappedEncC.__dshWppWrapped=true;",
        "                  Enc.prototype.requestCancelable=wrappedEncC;",
        "                }",
        "                marker.wpsEncCancel=true;",
        "              }",
        "            }",
        "          }",
        "        }catch(x){marker.errEnc=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      if(!marker.loadReq){",
        "        try{",
        "          var loadId=findModuleId(wpReq,[10229,38454],'.LoadRequest=');",
        "          if(loadId!==null){",
        "            var expLoad=wpReq(loadId);var LCls=expLoad&&expLoad.LoadRequest;",
        "            if(LCls&&LCls.prototype&&typeof LCls.prototype.load==='function'){",
        "              if(!LCls.prototype.load.__dshWppWrapped){",
        "                var origLoad=LCls.prototype.load;",
        "                var wrappedLoad=function(e,t,n){",
        "                  try{",
        "                    if(e&&e.url){",
        "                      if(window.__DSH_WPP_NOTE__)window.__DSH_WPP_NOTE__('L',e.url);",
        "                      var rw=window.__DSH_WPP_REWRITE__||rewriteUrl;",
        "                      var target=rw(e.url);",
        "                      if(target){",
        "                        var nextE=Object.assign({},e,{url:target});",
        "                        var hdrs=Object.assign({},e.headers||{});",
        "                        if(!Object.keys(hdrs).some(function(k){return k.toLowerCase()==='x-client-component'}))hdrs['x-client-component']='wpp';",
        "                        nextE.headers=hdrs;",
        "                        if(window.__DSH_WPP_NOTE__)window.__DSH_WPP_NOTE__('L->GW',target);",
        "                        return origLoad.call(this,nextE,t,n);",
        "                      }",
        "                    }",
        "                  }catch(x){}",
        "                  return origLoad.apply(this,arguments);",
        "                };",
        "                wrappedLoad.__dshWppWrapped=true;",
        "                LCls.prototype.load=wrappedLoad;",
        "              }",
        "              marker.loadReqId=loadId;marker.loadReq=true;",
        "            }",
        "          }",
        "        }catch(x){marker.errLoad=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      saveMarker();",
        "      if((!marker.wpsReq||!marker.wpsEnc||!marker.loadReq)&&attempt<10)setTimeout(function(){patchWppModules(attempt+1)},300);",
        "    }catch(x){marker.patchErr=String(x&&x.message||x).slice(0,80);saveMarker()}",
        "  }",
        "  saveMarker();",
        "  patchWppModules(0);",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-wpp-shim','ERR:'+String(e&&e.message||e))}catch(x){}}",
        "})()"
    ].join("\n");
    var pdfMainShim = [
        "(function(){",
        "try{",
        "  var p=String(location.pathname||'');",
        "  var isPdfPage=/\\/addons\\/kwebaipdfinsight\\/(?:entry|index)\\.html$/i.test(p)||/\\/addons\\/(?:kpdfaigcbox|kpubaigcbox|kmultcatalog)\\/res\\/dist\\/(?:entry|index)\\.html$/i.test(p)||/\\/addons\\/pool\\/[^\\/]+\\/(?:kpdfaigcbox|kpubaigcbox|kmultcatalog)_[^\\/]+\\/res\\/dist\\/(?:entry|index)\\.html$/i.test(p)||/\\/addons\\/(?:pool\\/[^\\/]+\\/)?karticlewebcloudsummary(?:_[^\\/]+)?\\/mui\\/dist\\/(?:entry|index)\\.html$/i.test(p);",
        "  if(!isPdfPage)return;",
        "  if(window.__DSH_PDF_SHIM_V1__)return;",
        "  window.__DSH_PDF_SHIM_V1__=1;",
        "  var gateway='http://127.0.0.1:8788';",
        "  var official={'api.wps.cn':1,'copilot-api.wps.cn':1,'copilot-api-b.wps.cn':1,'copilot-api.kdocs.cn':1,'personal-aibus.wps.cn':1,'personal-ai-bus.wps.cn':1,'personal-ai-bus.kdocs.cn':1};",
        "  function allowed(path){return path.indexOf('/office/v5/ai/insights/')===0||path.indexOf('/office/v5/ai/aigc/completions/compose')===0||path.indexOf('/office/v5/ai/aigc/completions/correct')===0||path.indexOf('/office/v5/ai/sessions/')===0||path==='/office/v5/ai/ext/config/function_list'||path.indexOf('/office/v5/ai/ext/file/')===0||path.indexOf('/office/v5/ai/generator/document/')===0||path==='/office/v5/commons/security/encryption/info'||path==='/ai_entry/v3/encrypted/info'||path.indexOf('/privilege_auth/')===0}",
        "  var marker={page:p,ver:1,fetch:false,xhr:false,wpsReqId:null,wpsEncId:null,loadReqId:null,wpsReq:false,wpsEnc:false,wpsEncCancel:false,loadReq:false};",
        "  function saveMarker(){try{document.documentElement.setAttribute('data-dsh-pdf-shim',JSON.stringify(marker))}catch(x){}}",
        "  var seenUrls=[];",
        "  window.__DSH_PDF_NOTESEEN__=function(tag,raw){try{noteSeen(tag,raw)}catch(x){}};",
        "  function noteSeen(tag,raw){try{var u=new URL(String(raw||''),location.href);var s=tag+':'+u.host+u.pathname;seenUrls.push(s);if(seenUrls.length>6)seenUrls.shift();document.documentElement.setAttribute('data-dsh-pdf-last',seenUrls.join(' | '))}catch(x){}}",
        "  function rewriteUrl(raw){try{var u=new URL(String(raw||''),location.href);if((official[u.hostname]||u.origin===gateway)&&allowed(u.pathname))return gateway+u.pathname+u.search}catch(x){}return null}",
        "  var nativeFetch=window.__DSH_PDF_NATIVE_FETCH__||(typeof window.fetch==='function'?window.fetch.bind(window):null);",
        "  if(nativeFetch&&!window.__DSH_PDF_NATIVE_FETCH__)window.__DSH_PDF_NATIVE_FETCH__=nativeFetch;",
        "  if(nativeFetch){",
        "    window.__DSH_PDF_FETCH_WRAPPED__=1;",
        "    window.fetch=function(input,init){",
        "      try{",
        "        var urlStr=typeof input==='string'?input:(input&&input.url?input.url:'');",
        "        noteSeen('F',urlStr);",
        "        try{var __pu=new URL(String(urlStr||''),location.href);if(__pu.pathname.indexOf('/privilege_auth/')===0){document.documentElement.setAttribute('data-dsh-pdf-priv','1:'+__pu.host+__pu.pathname);window.__DSH_PDF_NOTESEEN__('P',__pu.href)}}catch(x){}",
        "        var target=rewriteUrl(urlStr);",
        "        if(target){",
        "          var nextInit=Object.assign({},init||{});",
        "          if(input&&typeof input==='object'&&!nextInit.method&&input.method)nextInit.method=input.method;",
        "          var hdrs=new Headers(nextInit.headers||(input&&input.headers)||undefined);",
        "          ['cookie','authorization','x-pop-token','x-user-token','x-csrftoken'].forEach(function(k){hdrs.delete(k)});",
        "          if(!hdrs.has('x-client-component'))hdrs.set('x-client-component','pdf');",
        "          nextInit.headers=hdrs;nextInit.credentials='omit';",
        "          noteSeen('F->GW',target);",
        "          return nativeFetch(target,nextInit);",
        "        }",
        "      }catch(x){}",
        "      return nativeFetch(input,init);",
        "    };",
        "  }",
        "  marker.fetch=!!window.__DSH_PDF_FETCH_WRAPPED__;",
        "  if(window.XMLHttpRequest&&window.XMLHttpRequest.prototype&&!window.__DSH_PDF_XHR_WRAPPED__){",
        "    window.__DSH_PDF_XHR_WRAPPED__=1;",
        "    var origOpen=window.XMLHttpRequest.prototype.open;",
        "    var origSetHdr=window.XMLHttpRequest.prototype.setRequestHeader;",
        "    var origSend=window.XMLHttpRequest.prototype.send;",
        "    window.XMLHttpRequest.prototype.open=function(method,url){",
        "      try{var target=rewriteUrl(url);if(target){arguments[1]=target;this.__dshPdf=target;this.__dshPdfCompHdr=false;this.withCredentials=false;noteSeen('X->GW',target)}}catch(x){}",
        "      return origOpen.apply(this,arguments);",
        "    };",
        "    window.XMLHttpRequest.prototype.setRequestHeader=function(k,v){",
        "      try{var lk=String(k||'').toLowerCase();if(this.__dshPdf){if(/^(cookie|authorization|x-pop-token|x-user-token|x-csrftoken)$/i.test(lk))return;if(lk==='x-client-component')this.__dshPdfCompHdr=true;}}catch(x){}",
        "      return origSetHdr.apply(this,arguments);",
        "    };",
        "    window.XMLHttpRequest.prototype.send=function(){",
        "      try{if(this.__dshPdf){this.withCredentials=false;if(!this.__dshPdfCompHdr){this.__dshPdfCompHdr=true;origSetHdr.call(this,'x-client-component','pdf')}}}catch(x){}",
        "      return origSend.apply(this,arguments);",
        "    };",
        "  }",
        "  marker.xhr=!!window.__DSH_PDF_XHR_WRAPPED__;",
        "  function buildGatewayRequest(e,signal){",
        "    var u=null;try{u=new URL(String(e&&e.url||''),gateway)}catch(x){}",
        "    if(!u||!allowed(u.pathname)||!(official[u.hostname]||u.origin===gateway))return null;",
        "    var target=u.origin===gateway?u.href:gateway+u.pathname+u.search;",
        "    var method=String((e&&(e.method||e.type))||'POST').toUpperCase();",
        "    var headers=Object.assign({},(e&&e.headers)||{});",
        "    var ct=headers.contentType;delete headers.contentType;",
        "    if(ct&&!Object.keys(headers).some(function(k){return k.toLowerCase()==='content-type'}))headers['Content-Type']=ct;",
        "    var drop=/^(cookie|authorization|x-pop-token|x-user-token|x-csrftoken)$/i;Object.keys(headers).forEach(function(k){if(drop.test(k))delete headers[k]});if(!Object.keys(headers).some(function(k){return k.toLowerCase()==='x-client-component'}))headers['x-client-component']='pdf';",
        "    if(method!=='GET'&&method!=='HEAD'&&!Object.keys(headers).some(function(k){return k.toLowerCase()==='content-type'}))headers['Content-Type']='application/json';",
        "    var init={method:method,headers:headers,credentials:'omit',cache:'no-store'};",
        "    if(signal)init.signal=signal;",
        "    if(method!=='GET'&&method!=='HEAD'){var rawData=e&&typeof e.data!=='undefined'?e.data:(e&&typeof e.body!=='undefined'?e.body:{});init.body=typeof rawData==='string'?rawData:JSON.stringify(rawData||{});}",
        "    return {target:target,pathname:u.pathname,init:init};",
        "  }",
        "  function runGatewayFetch(e,reqInfo){",
        "    noteSeen('M->GW',reqInfo.target);",
        "    var fetchFn=nativeFetch||window.fetch;",
        "    return new Promise(function(resolve,reject){",
        "      var done=false;var ms=(e&&Number(e.timeout)>0)?Number(e.timeout):120000;",
        "      var timer=setTimeout(function(){if(done)return;done=true;reject({code:-2,msg:'timeout',data:null})},ms);",
        "      try{",
        "        fetchFn(reqInfo.target,reqInfo.init).then(function(r){",
        "          var ct=String((r.headers&&r.headers.get('content-type'))||'').toLowerCase();",
        "          if(ct.indexOf('text/event-stream')>=0&&r.body&&typeof r.body.getReader==='function'){",
        "            clearTimeout(timer);",
        "            var reader=r.body.getReader();var dec=new TextDecoder('utf-8');var buf='';",
        "            if(e&&typeof e.onMessage==='function'){",
        "              var lastObj=null;",
        "              function pump(){reader.read().then(function(ch){if(ch.done){if(!done){done=true;resolve(lastObj||{code:0,data:null})}return}buf+=dec.decode(ch.value,{stream:true});var lines=buf.split(/\\r?\\n/);buf=lines.pop()||'';for(var i=0;i<lines.length;i++){var ln=lines[i].trim();if(ln.indexOf('data:')===0){var raw=ln.slice(5).trim();if(!raw||raw==='[DONE]')continue;try{var obj=JSON.parse(raw);lastObj=obj;e.onMessage(obj)}catch(ex){}}}pump()}).catch(function(err){if(!done){done=true;reject({code:-1,msg:String(err&&err.message||err),data:null})}})}",
        "              pump();return;",
        "            }",
        "            done=true;",
        "            resolve({reader:reader,getStream:function(){return reader.read().then(function(ch){if(ch.done){var tail=[];if(buf.trim().indexOf('data:')===0){try{tail.push(JSON.parse(buf.trim().slice(5).trim()))}catch(ex){}}buf='';return {done:true,record:tail}}buf+=dec.decode(ch.value,{stream:true});var lines=buf.split(/\\r?\\n/);buf=lines.pop()||'';var recs=[];for(var i=0;i<lines.length;i++){var ln=lines[i].trim();if(ln.indexOf('data:')===0){var raw=ln.slice(5).trim();if(!raw||raw==='[DONE]')continue;try{recs.push(JSON.parse(raw))}catch(ex){}}}return {done:false,record:recs}}).catch(function(err){if(err&&err.name==='AbortError')return {done:true,error:{type:'AbortError',msg:String(err.message||'aborted')}};throw err})}});",
        "            return;",
        "          }",
        "          return r.text().then(function(txt){",
        "            if(done)return;clearTimeout(timer);",
        "            if(!r.ok){done=true;reject({code:r.status,msg:'HTTP '+r.status,data:null});return}",
        "            try{done=true;resolve(JSON.parse(txt))}catch(err){done=true;resolve(txt)}",
        "          });",
        "        }).catch(function(err){if(done)return;clearTimeout(timer);done=true;reject({code:-1,msg:String(err&&err.message||err),data:null})});",
        "      }catch(err){if(!done){clearTimeout(timer);done=true;reject(err)}}",
        "    });",
        "  }",
        "  function findModuleId(wpReq,knownIds,sig){",
        "    var mods=wpReq&&wpReq.m;if(!mods)return null;",
        "    for(var i=0;i<knownIds.length;i++){if(typeof mods[knownIds[i]]==='function')return knownIds[i]}",
        "    var keys=Object.keys(mods);",
        "    for(var j=0;j<keys.length;j++){var k=keys[j];var fn=mods[k];if(typeof fn==='function'){try{if(Function.prototype.toString.call(fn).indexOf(sig)>=0)return Number(k)||k}catch(x){}}}",
        "    return null;",
        "  }",
        "  function patchPdfModules(attempt){",
        "    try{",
        "      var chunks=self.webpackChunkindex;",
        "      if(!chunks){if(attempt<10)setTimeout(function(){patchPdfModules(attempt+1)},300);return}",
        "      var wpReq=null;try{chunks.push([['dsh-pdf-shim-'+Date.now()+'-'+attempt],{},function(r){wpReq=r}])}catch(x){}",
        "      if(!wpReq){if(attempt<10)setTimeout(function(){patchPdfModules(attempt+1)},300);return}",
        "      if(!marker.wpsReq){",
        "        try{",
        "          var reqId=findModuleId(wpReq,[8510],'.WpsRequestImpl=');",
        "          if(reqId!==null){",
        "            var expReq=wpReq(reqId);var Cls=expReq&&expReq.WpsRequestImpl;",
        "            if(Cls&&Cls.prototype&&typeof Cls.prototype.request==='function'){",
        "              if(!Cls.prototype.request.__dshPdfWrapped){",
        "                var origReq=Cls.prototype.request;",
        "                var wrappedReq=function(e){var reqInfo=buildGatewayRequest(e,null);if(!reqInfo)return origReq.apply(this,arguments);return runGatewayFetch(e,reqInfo)};",
        "                wrappedReq.__dshPdfWrapped=true;Cls.prototype.request=wrappedReq;",
        "              }",
        "              marker.wpsReqId=reqId;marker.wpsReq=true;",
        "            }",
        "          }",
        "        }catch(x){marker.errReq=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      if(!marker.wpsEnc){",
        "        try{",
        "          var encId=findModuleId(wpReq,[6574],'.WpsEncryptRequestImpl=');",
        "          if(encId!==null){",
        "            var expEnc=wpReq(encId);var Enc=expEnc&&expEnc.WpsEncryptRequestImpl;",
        "            if(Enc&&Enc.prototype&&typeof Enc.prototype.request==='function'){",
        "              if(!Enc.prototype.request.__dshPdfWrapped){",
        "                var origEnc=Enc.prototype.request;",
        "                var wrappedEnc=function(e){var reqInfo=buildGatewayRequest(e,null);if(!reqInfo)return origEnc.apply(this,arguments);return runGatewayFetch(e,reqInfo)};",
        "                wrappedEnc.__dshPdfWrapped=true;Enc.prototype.request=wrappedEnc;",
        "              }",
        "              marker.wpsEncId=encId;marker.wpsEnc=true;",
        "              if(typeof Enc.prototype.requestCancelable==='function'){",
        "                if(!Enc.prototype.requestCancelable.__dshPdfWrapped){",
        "                  var origEncC=Enc.prototype.requestCancelable;",
        "                  var wrappedEncC=function(e){var ac=typeof AbortController==='function'?new AbortController():null;var reqInfo=buildGatewayRequest(e,ac?ac.signal:null);if(!reqInfo)return origEncC.apply(this,arguments);var p=runGatewayFetch(e,reqInfo);return [p,function(){try{if(ac)ac.abort()}catch(x){}}]};",
        "                  wrappedEncC.__dshPdfWrapped=true;Enc.prototype.requestCancelable=wrappedEncC;",
        "                }",
        "                marker.wpsEncCancel=true;",
        "              }",
        "            }",
        "          }",
        "        }catch(x){marker.errEnc=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      if(!marker.loadReq){",
        "        try{",
        "          var loadId=findModuleId(wpReq,[3740],'.LoadRequest=');",
        "          if(loadId!==null){",
        "            var expLoad=wpReq(loadId);var LCls=expLoad&&expLoad.LoadRequest;",
        "            if(LCls&&LCls.prototype&&typeof LCls.prototype.load==='function'){",
        "              if(!LCls.prototype.load.__dshPdfWrapped){",
        "                var origLoad=LCls.prototype.load;",
        "                var wrappedLoad=function(e,t,n){",
        "                  try{if(e&&e.url){var __lu=new URL(String(e.url||''),location.href);if(__lu.pathname.indexOf('/privilege_auth/')===0){document.documentElement.setAttribute('data-dsh-pdf-priv','1:'+__lu.host+__lu.pathname);window.__DSH_PDF_NOTESEEN__('P',__lu.href)}}}catch(x){}",
        "                  try{if(e&&e.url){noteSeen('L',e.url);var target=rewriteUrl(e.url);if(target){var nextE=Object.assign({},e,{url:target});var hdrs=Object.assign({},e.headers||{});var drop2=/^(cookie|authorization|x-pop-token|x-user-token|x-csrftoken)$/i;Object.keys(hdrs).forEach(function(k){if(drop2.test(k))delete hdrs[k]});if(!Object.keys(hdrs).some(function(k){return k.toLowerCase()==='x-client-component'}))hdrs['x-client-component']='pdf';nextE.headers=hdrs;noteSeen('L->GW',target);return origLoad.call(this,nextE,t,n)}}}catch(x){}",
        "                  return origLoad.apply(this,arguments);",
        "                };",
        "                wrappedLoad.__dshPdfWrapped=true;LCls.prototype.load=wrappedLoad;",
        "              }",
        "              marker.loadReqId=loadId;marker.loadReq=true;",
        "            }",
        "          }",
        "        }catch(x){marker.errLoad=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      saveMarker();",
        "      if((!marker.wpsReq||!marker.wpsEnc||!marker.loadReq)&&attempt<10)setTimeout(function(){patchPdfModules(attempt+1)},300);",
        "    }catch(x){marker.patchErr=String(x&&x.message||x).slice(0,80);saveMarker()}",
        "  }",
        "  saveMarker();",
        "  patchPdfModules(0);",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-pdf-shim','ERR:'+String(e&&e.message||e))}catch(x){}}",
        "})()"
    ].join("\n");
    var etEntShim = [
        "(function(){",
        "try{",
        "  var p=String(location.pathname||'');var pr=String(location.protocol||'');var o=String(location.origin||'');",
        "  var etRe=/\\/addons\\/(?:pool\\/[^\\/]+\\/)?(?:ketaitoolbox(?:_[^\\/]+)?\\/(?:entry|index|popup|customDialog)\\.html|ketaidataanalysis(?:_[^\\/]+)?\\/webview\\/(?:entry|widget|dialog)\\.html|ketaiconditionalformat(?:_[^\\/]+)?\\/webview\\/entry\\.html)$/i;",
        "  var isEtPage=(pr==='file:'||/^https:\\/\\/[a-z0-9-]+\\.local\\.wps\\.cn$/i.test(o))&&etRe.test(p);",
        "  if(!isEtPage)return;",
        "  if(window.__DSH_ET_ENT_SHIM_V2__)return;",
        "  window.__DSH_ET_ENT_SHIM_V2__=1;",
        "  var gateway='http://127.0.0.1:8788';",
        "  var dropRe=/^(cookie|authorization|x-pop-token|x-user-token|x-csrftoken)$/i;",
        "  var dropList=['cookie','authorization','x-pop-token','x-user-token','x-csrftoken'];",
        "  var marker={page:p,ver:2,transport:'fetch+xhr',fetch:false,xhr:false,wpsReq:false,wpsReqId:null,wpsEnc:false,wpsEncId:null,loadReq:false,loadReqId:null,toolboxBridge:false,err:''};",
        "  function saveMarker(){try{document.documentElement.setAttribute('data-dsh-et-ent-shim',JSON.stringify(marker))}catch(x){}}",
        "  function normPrivPath(u){try{if(!u)return '';var p=String(u.pathname||'');if(u.protocol==='file:')p=p.replace(/^\\/[A-Za-z]:(?=\\/)/,'');return p;}catch(x){return ''}}",
        "  function isPrivPath(u){var np=normPrivPath(u);return np.indexOf('/privilege_auth/')===0||np==='/ai_entry/v3/encrypted/info'||np==='/office/v5/ai/aigc/completions/intention'}",
        "  function rewrite(raw){try{var s=String(raw||'');if(s.indexOf('/privilege_auth/')===0||s==='/ai_entry/v3/encrypted/info'||s==='/office/v5/ai/aigc/completions/intention')return gateway+s;var u=new URL(s,location.href);var np=normPrivPath(u);if(np.indexOf('/privilege_auth/')!==0&&np!=='/ai_entry/v3/encrypted/info'&&np!=='/office/v5/ai/aigc/completions/intention')return null;return gateway+np+u.search}catch(x){return null}}",
        "  function stripObj(h){var out={};try{var raw=h||{};var keys=Object.keys(raw);for(var i=0;i<keys.length;i++){var k=keys[i];if(dropRe.test(k))continue;out[k]=raw[k];}}catch(x){}return out;}",
        "  var nativeFetch=window.__DSH_ET_NATIVE_FETCH__||(typeof window.fetch==='function'?window.fetch.bind(window):null);",
        "  if(nativeFetch&&!window.__DSH_ET_NATIVE_FETCH__)window.__DSH_ET_NATIVE_FETCH__=nativeFetch;",
        "  if(nativeFetch){",
        "    window.__DSH_ET_FETCH_WRAPPED__=1;",
        "    window.fetch=function(input,init){",
        "      var target=null;try{var us=typeof input==='string'?input:(input&&input.url?input.url:'');target=rewrite(us);}catch(x){}",
        "      if(!target)return nativeFetch(input,init);",
        "      try{",
        "        var nextInit=Object.assign({},init||{});",
        "        if(input&&typeof input==='object'&&!nextInit.method&&input.method)nextInit.method=input.method;",
        "        var hdrs=new Headers(nextInit.headers||(input&&input.headers)||undefined);",
        "        dropList.forEach(function(k){hdrs.delete(k)});",
        "        if(!hdrs.has('x-client-component'))hdrs.set('x-client-component','et');",
        "        nextInit.headers=hdrs;nextInit.credentials='omit';",
        "        marker.last=target;saveMarker();",
        "        return nativeFetch(target,nextInit);",
        "      }catch(x){marker.err=String(x&&x.message||x).slice(0,80);saveMarker();return nativeFetch(input,init);}",
        "    };",
        "  }",
        "  marker.fetch=!!window.__DSH_ET_FETCH_WRAPPED__;",
        "  if(window.XMLHttpRequest&&window.XMLHttpRequest.prototype&&!window.__DSH_ET_XHR_WRAPPED__){",
        "    window.__DSH_ET_XHR_WRAPPED__=1;",
        "    var origOpen=window.XMLHttpRequest.prototype.open;var origSetHdr=window.XMLHttpRequest.prototype.setRequestHeader;var origSend=window.XMLHttpRequest.prototype.send;",
        "    window.XMLHttpRequest.prototype.open=function(method,url){",
        "      try{var target=rewrite(url);if(target){arguments[1]=target;this.__dshEt=target;this.__dshEtComp=false;this.withCredentials=false;marker.last=target;saveMarker();}}catch(x){}",
        "      return origOpen.apply(this,arguments);",
        "    };",
        "    window.XMLHttpRequest.prototype.setRequestHeader=function(k,v){",
        "      try{var lk=String(k||'').toLowerCase();if(this.__dshEt){if(dropRe.test(lk))return;if(lk==='x-client-component')this.__dshEtComp=true;}}catch(x){}",
        "      return origSetHdr.apply(this,arguments);",
        "    };",
        "    window.XMLHttpRequest.prototype.send=function(){",
        "      try{if(this.__dshEt){this.withCredentials=false;if(!this.__dshEtComp){this.__dshEtComp=true;origSetHdr.call(this,'x-client-component','et')}}}catch(x){}",
        "      return origSend.apply(this,arguments);",
        "    };",
        "  }",
        "  marker.xhr=!!window.__DSH_ET_XHR_WRAPPED__;",
        "  function findModuleId(wpReq,knownIds,sig){var mods=wpReq&&wpReq.m;if(!mods)return null;for(var i=0;i<knownIds.length;i++){if(typeof mods[knownIds[i]]==='function')return knownIds[i]}var keys=Object.keys(mods);for(var j=0;j<keys.length;j++){var k=keys[j];var fn=mods[k];if(typeof fn==='function'){try{if(Function.prototype.toString.call(fn).indexOf(sig)>=0)return Number(k)||k}catch(x){}}}return null}",
        "  function patchEtReqArg(e){try{var target=rewrite(e&&e.url);if(!target)return null;var nextE=Object.assign({},e,{url:target});var hdrs=stripObj(e&&e.headers);if(!Object.keys(hdrs).some(function(k){return k.toLowerCase()==='x-client-component'}))hdrs['x-client-component']='et';nextE.headers=hdrs;nextE.withCredentials=false;marker.last=target;saveMarker();return nextE;}catch(x){return null}}",
        "  function patchEtModules(attempt){",
        "    try{",
        "      var chunks=self.webpackChunkindex;",
        "      if(!chunks){if(attempt<6)setTimeout(function(){patchEtModules(attempt+1)},300);return}",
        "      var wpReq=null;try{chunks.push([['dsh-et-ent-shim-'+Date.now()+'-'+attempt],{},function(r){wpReq=r}])}catch(x){}",
        "      if(!wpReq){if(attempt<6)setTimeout(function(){patchEtModules(attempt+1)},300);return}",
        "      if(!marker.wpsReq){",
        "        try{var reqId=findModuleId(wpReq,[48510],'.WpsRequestImpl=');if(reqId!==null){var expReq=wpReq(reqId);var Cls=expReq&&expReq.WpsRequestImpl;if(Cls&&Cls.prototype&&typeof Cls.prototype.request==='function'){if(!Cls.prototype.request.__dshEtWrapped){var origReq=Cls.prototype.request;var wrappedReq=function(e){var ne=patchEtReqArg(e);if(ne)return origReq.call(this,ne);return origReq.apply(this,arguments)};wrappedReq.__dshEtWrapped=true;Cls.prototype.request=wrappedReq;}marker.wpsReqId=reqId;marker.wpsReq=true;}}}catch(x){marker.err=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      if(!marker.wpsEnc){",
        "        try{var encId=findModuleId(wpReq,[27487],'.WpsEncryptRequestImpl=');if(encId!==null){var expEnc=wpReq(encId);var Enc=expEnc&&expEnc.WpsEncryptRequestImpl;if(Enc&&Enc.prototype&&typeof Enc.prototype.request==='function'){if(!Enc.prototype.request.__dshEtWrapped){var origEnc=Enc.prototype.request;var wrappedEnc=function(e){var ne=patchEtReqArg(e);if(ne)return origEnc.call(this,ne);return origEnc.apply(this,arguments)};wrappedEnc.__dshEtWrapped=true;Enc.prototype.request=wrappedEnc;}marker.wpsEncId=encId;marker.wpsEnc=true;}}}catch(x){marker.err=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      if(!marker.loadReq){",
        "        try{var loadId=findModuleId(wpReq,[33740],'.LoadRequest=');if(loadId!==null){var expLoad=wpReq(loadId);var LCls=expLoad&&expLoad.LoadRequest;if(LCls&&LCls.prototype&&typeof LCls.prototype.load==='function'){if(!LCls.prototype.load.__dshEtWrapped){var origLoad=LCls.prototype.load;var wrappedLoad=function(e,t,n){var ne=patchEtReqArg(e);if(ne)return origLoad.call(this,ne,t,n);return origLoad.apply(this,arguments)};wrappedLoad.__dshEtWrapped=true;LCls.prototype.load=wrappedLoad;}marker.loadReqId=loadId;marker.loadReq=true;}}}catch(x){marker.err=String(x&&x.message||x).slice(0,80)}",
        "      }",
        "      saveMarker();",
        "      if((!marker.wpsReq||!marker.wpsEnc||!marker.loadReq)&&attempt<6)setTimeout(function(){patchEtModules(attempt+1)},300);",
        "    }catch(x){marker.err=String(x&&x.message||x).slice(0,80);saveMarker()}",
        "  }",
        "  saveMarker();",
        "  patchEtModules(0);",
        "  /* stage63: AI 表格助手 / 快速问答 / 深度思考 本地模型执行桥接（ketaitoolbox entry/popup） */",
        "  if(/\\/ketaitoolbox(?:_[^\\/]+)?\\/(?:entry|popup)\\.html$/i.test(p)&&nativeFetch&&!window.__DSH_ET_TOOLBOX_BRIDGE__){",
        "    window.__DSH_ET_TOOLBOX_BRIDGE__=1;marker.toolboxBridge=true;saveMarker();",
        "    var tbBusy=false,tbLastPrompt='',tbLastAt=0,tbHistory=[];",
        "    function readTbPrompt(){",
        "      try{",
        "        var els=document.querySelectorAll('textarea,input[type=\"text\"],[contenteditable=\"true\"]');",
        "        for(var i=els.length-1;i>=0;i--){",
        "          var el=els[i];if(!el||el.closest('#dsh-et-toolbox-result')||el.closest('#dsh-local-ai-settings-root'))continue;",
        "          var v=String(el.value!==undefined?el.value:(el.innerText||'')).replace(/AI\\s*快速问答/g,'').trim();",
        "          if(v.length>=2&&v.length<=800)return v;",
        "        }",
        "      }catch(e){}",
        "      return '';",
        "    }",
        "    function isTbQuickQa(){try{return /AI\\s*快速问答/.test(String(document.body&&document.body.innerText||''));}catch(e){return false;}}",
        "    function isTbDeepThink(){try{var els=document.querySelectorAll('button,[role=\"button\"],div,span');for(var i=0;i<els.length;i++){var t=String(els[i].innerText||'').trim();if(t!=='深度思考')continue;var cls=String(els[i].className||'')+' '+String((els[i].parentElement&&els[i].parentElement.className)||'');if(els[i].getAttribute('aria-pressed')==='true'||/active|selected|checked|primary|on|purple|open/i.test(cls))return true;var cs=window.getComputedStyle?window.getComputedStyle(els[i]):null;if(cs&&/rgb\\((?:1[0-4]\\d|[6-9]\\d),\\s*(?:[3-9]\\d|1[0-2]\\d),\\s*(?:2[0-5]\\d|1[89]\\d)/i.test(String(cs.color||'')+' '+String(cs.backgroundColor||'')))return true;}}catch(e){}return false;}",
        "    function ensureTbPanel(){",
        "      var box=document.getElementById('dsh-et-toolbox-result');",
        "      if(!box){",
        "        box=document.createElement('div');box.id='dsh-et-toolbox-result';",
        "        box.style.cssText='position:fixed;left:14px;right:14px;bottom:14px;max-height:215px;overflow-y:auto;z-index:2147483000;background:#f8fafc;border:1px solid #bfdbfe;border-radius:10px;padding:10px 12px;box-shadow:0 6px 20px rgba(15,23,42,0.14);color:#0f172a;font-size:12.5px;line-height:1.6;font-family:\"Microsoft YaHei\",sans-serif;';",
        "        (document.body||document.documentElement).appendChild(box);",
        "      }",
        "      box.style.display='block';",
        "      return box;",
        "    }",
        "    function renderTbPanel(state,text,modelName,meta,retryFn){",
        "      var box=ensureTbPanel();box.innerHTML='';",
        "      var hdr=document.createElement('div');hdr.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;font-size:11px;color:#475569;';",
        "      var left=document.createElement('div');left.style.cssText='display:flex;align-items:center;gap:6px;flex-wrap:wrap;';",
        "      var b=document.createElement('span');b.style.cssText='font-weight:600;color:'+(state==='err'?'#dc2626':'#1d4ed8')+';';",
        "      b.textContent=state==='loading'?'本地模型正在分析表格数据…':(state==='err'?'本地模型调用失败':'本地模型 · '+(modelName||'local'));",
        "      left.appendChild(b);",
        "      if(meta&&meta.quickQa){var qTag=document.createElement('span');qTag.textContent='快速问答';qTag.style.cssText='padding:1px 6px;border-radius:4px;background:#e0e7ff;color:#4338ca;font-size:10px;';left.appendChild(qTag);}",
        "      if(meta&&meta.deepThink){var dTag=document.createElement('span');dTag.textContent='深度思考';dTag.style.cssText='padding:1px 6px;border-radius:4px;background:#f3e8ff;color:#7e22ce;font-size:10px;';left.appendChild(dTag);}",
        "      hdr.appendChild(left);",
        "      var act=document.createElement('div');act.style.cssText='display:flex;gap:5px;flex-shrink:0;';",
        "      if(state==='ok'){var cp=document.createElement('button');cp.type='button';cp.textContent='复制';cp.style.cssText='padding:1px 7px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:11px;cursor:pointer;';cp.onclick=function(){try{if(navigator.clipboard)navigator.clipboard.writeText(text);cp.textContent='已复制';setTimeout(function(){cp.textContent='复制'},1200);}catch(e){}};act.appendChild(cp);}",
        "      var rb=document.createElement('button');rb.type='button';rb.textContent='重试';rb.style.cssText='padding:1px 7px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:11px;cursor:pointer;';rb.onclick=retryFn;act.appendChild(rb);",
        "      var cl=document.createElement('button');cl.type='button';cl.textContent='收起';cl.style.cssText='padding:1px 7px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#64748b;font-size:11px;cursor:pointer;';cl.onclick=function(){box.style.display='none';};act.appendChild(cl);",
        "      hdr.appendChild(act);box.appendChild(hdr);",
        "      var bd=document.createElement('div');bd.style.cssText='white-space:pre-wrap;word-break:break-word;color:'+(state==='err'?'#b91c1c':'#1e293b')+';';bd.textContent=text;box.appendChild(bd);",
        "    }",
        "    function runTbLocalQuery(prompt){",
        "      var q=String(prompt||'').trim();if(!q||tbBusy)return;",
        "      var now=Date.now();if(q===tbLastPrompt&&now-tbLastAt<2500)return;",
        "      tbBusy=true;tbLastPrompt=q;tbLastAt=now;",
        "      var quickQa=isTbQuickQa();var deepThink=isTbDeepThink();",
        "      var meta={quickQa:quickQa,deepThink:deepThink};",
        "      renderTbPanel('loading','正在读取当前工作表并调用本地模型分析，请稍候…','',meta,function(){tbLastAt=0;runTbLocalQuery(q);});",
        "      setTimeout(function(){",
        "        var payload={stream:false,chat_sess_id:'et-tb-'+Date.now(),msg_body:{message:{role:'user',content:q,content_type:'text'}},biz_body:{function_code:quickQa?'DATA_ANALYSIS':'CHAT',switch_thinking:deepThink,billing_data:{intention_code:quickQa?'wps_et_assistant_dataanalysis':'wps_et_assistant_chat'}},history:tbHistory.slice(-8)};",
        "        nativeFetch(gateway+'/api/v2/chat/completion',{method:'POST',headers:{'content-type':'application/json','x-client-component':'et'},credentials:'omit',body:JSON.stringify(payload)}).then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j};});}).then(function(res){",
        "          tbBusy=false;",
        "          var d=res&&res.j&&res.j.data;",
        "          var reply=String((d&&(d.content||d.text||(d.msg_body&&d.msg_body.message&&d.msg_body.message.content)))||'').trim();",
        "          var model=String((d&&d.model)||'local-model');",
        "          if(res.ok&&reply){tbHistory.push({role:'user',content:q});tbHistory.push({role:'assistant',content:reply.slice(0,1200)});if(tbHistory.length>10)tbHistory=tbHistory.slice(-10);renderTbPanel('ok',reply,model,meta,function(){tbLastAt=0;runTbLocalQuery(q);});}",
        "          else{renderTbPanel('err',(res&&res.j&&res.j.msg)||'本地模型未返回内容',model,meta,function(){tbLastAt=0;runTbLocalQuery(q);});}",
        "        }).catch(function(err){tbBusy=false;renderTbPanel('err','调用本地网关失败：'+String(err&&err.message||err),'',meta,function(){tbLastAt=0;runTbLocalQuery(q);});});",
        "      },700);",
        "    }",
        "    document.addEventListener('keydown',function(ev){try{if(ev&&ev.key==='Enter'&&!ev.shiftKey&&!ev.isComposing){var q=readTbPrompt();if(q)runTbLocalQuery(q);}}catch(e){}},true);",
        "    document.addEventListener('click',function(ev){try{var tgt=ev&&ev.target;if(!tgt||tgt.closest('#dsh-et-toolbox-result')||tgt.closest('#dsh-local-ai-settings-root'))return;var btn=tgt.closest?tgt.closest('button,[role=\"button\"],svg,span,div'):null;var q=readTbPrompt();if(q&&btn){var rect=btn.getBoundingClientRect?btn.getBoundingClientRect():null;if(rect&&rect.width<=48&&rect.height<=48&&rect.right>window.innerWidth-80){runTbLocalQuery(q);}}}catch(e){}},true);",
        "  }",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-et-ent-shim','ERR:'+String(e&&e.message||e))}catch(x){}}",
        "})()"
    ].join("\n");
    function isSettingsWhitelistHref(href) {
        var s = String(href || '');
        if (/^file:\/\/\/.*\/addons\/kwpsblankgenerate\/res\/dist\/(?:entry|webview)\.html$/i.test(s)) return true;
        if (s === 'https://personal.local.wps.cn/addons/kwebaihistorysession/entry.html') return true;
        if (/^file:\/\/\/.*\/addons\/pool\/[^\/]+\/kwpsaigc_[^\/]+\/mui\/[^\/]+\/distv2\/index\.html$/i.test(s)) return true;
        if (/^file:\/\/\/.*\/addons\/kwpsaigc\/[^?#]+\.html$/i.test(s)) return true;
        if (/^(?:file:\/\/\/.*|https:\/\/personal\.local\.wps\.cn)\/addons\/(?:kwebwpscopilot|kwpscopilot)\/[^?#]+\.html$/i.test(s)) return true;
        if (/^(?:file:\/\/\/.*|https:\/\/personal\.local\.wps\.cn)\/addons\/(?:pool\/[^\/]+\/)?kproofread(?:_[^\/]+)?\/mui\/[^\/]+\/html\/(?:index|check|review)\.html$/i.test(s)) return true;
        if (/^(?:file:\/\/\/.*|https:\/\/[a-z0-9-]+\.local\.wps\.cn)\/addons\/(?:ketaitoolbox\/(?:entry|index|popup|customDialog)\.html|ketaidataanalysis\/webview\/(?:entry|widget|dialog)\.html|ketaiconditionalformat\/webview\/entry\.html)$/i.test(s)) return true;
        if (/^(?:file:\/\/\/.*|https:\/\/personal\.local\.wps\.cn)\/addons\/(?:kwppcopilot\/(?:index|generateppt\/entry\/(?:index|popup))\.html|kwebwppaioutline\/(?:index|entry\/index)\.html|kwppaiquoteppt\/entry\/(?:index|popup)\.html|kaiwpp\/res\/(?:fulltextbeautify|newslide|smartdiagram|wpp-text-to-card)\/index\.html)$/i.test(s)) return true;
        if (/^(?:file:\/\/\/.*|https:\/\/personal\.local\.wps\.cn)\/addons\/(?:kwebaipdfinsight\/(?:entry|index)\.html|(?:kpdfaigcbox|kpubaigcbox)\/res\/dist\/(?:entry|index)\.html|pool\/[^\/]+\/(?:kpdfaigcbox|kpubaigcbox)_[^\/]+\/res\/dist\/(?:entry|index)\.html|(?:pool\/[^\/]+\/)?karticlewebcloudsummary(?:_[^\/]+)?\/mui\/dist\/(?:entry|index)\.html)$/i.test(s)) return true;
        /* stage55: 灵犀 WPS AI 面板（lingxi.wps.cn，截图中的右侧「WPS AI 帮你创作」）与 aippt 页面也注入「⚙ API 设置」入口 */
        if (/^https:\/\/lingxi\.wps\.cn(?:\/|$)/i.test(s)) return true;
        if (/^https:\/\/aippt\.wps\.cn(?:\/|$)/i.test(s)) return true;
        return false;
    }
    var settingsLoader = [
        "(function(){",
        "try{",
        "  var p=String(location.pathname||'');var pr=String(location.protocol||'');var o=String(location.origin||'');",
        "  var ok=(pr==='file:'&&(/\\/addons\\/kwpsblankgenerate\\/res\\/dist\\/(?:entry|webview)\\.html$/i.test(p)||/\\/addons\\/pool\\/[^\\/]+\\/kwpsaigc_[^\\/]+\\/mui\\/[^\\/]+\\/distv2\\/index\\.html$/i.test(p)||/\\/addons\\/kwpsaigc\\/[^?#]+\\.html$/i.test(p)||/\\/addons\\/(?:kwebwpscopilot|kwpscopilot)\\/[^?#]+\\.html$/i.test(p)||/\\/addons\\/(?:pool\\/[^\\/]+\\/)?kproofread(?:_[^\\/]+)?\\/mui\\/[^\\/]+\\/html\\/(?:index|check|review)\\.html$/i.test(p)||/\\/addons\\/(?:ketaitoolbox\\/(?:entry|index|popup|customDialog)\\.html|ketaidataanalysis\\/webview\\/(?:entry|widget|dialog)\\.html|ketaiconditionalformat\\/webview\\/entry\\.html)$/i.test(p)||/\\/addons\\/(?:kwppcopilot\\/(?:index|generateppt\\/entry\\/(?:index|popup))\\.html|kwebwppaioutline\\/(?:index|entry\\/index)\\.html|kwppaiquoteppt\\/entry\\/(?:index|popup)\\.html|kaiwpp\\/res\\/(?:fulltextbeautify|newslide|smartdiagram|wpp-text-to-card)\\/index\\.html)$/i.test(p)||/\\/addons\\/(?:kwebaipdfinsight\\/(?:entry|index)\\.html|(?:kpdfaigcbox|kpubaigcbox)\\/res\\/dist\\/(?:entry|index)\\.html|pool\\/[^\\/]+\\/(?:kpdfaigcbox|kpubaigcbox)_[^\\/]+\\/res\\/dist\\/(?:entry|index)\\.html|(?:pool\\/[^\\/]+\\/)?karticlewebcloudsummary(?:_[^\\/]+)?\\/mui\\/dist\\/(?:entry|index)\\.html)$/i.test(p)))||(/^https:\\/\\/[a-z0-9-]+\\.local\\.wps\\.cn$/i.test(o)&&/^\\/addons\\/(?:ketaitoolbox\\/(?:entry|index|popup|customDialog)\\.html|ketaidataanalysis\\/webview\\/(?:entry|widget|dialog)\\.html|ketaiconditionalformat\\/webview\\/entry\\.html)$/i.test(p))||(o==='https://personal.local.wps.cn'&&(p==='/addons/kwebaihistorysession/entry.html'||/^\\/addons\\/(?:kwebwpscopilot|kwpscopilot)\\/[^?#]+\\.html$/i.test(p)||/^\\/addons\\/(?:pool\\/[^\\/]+\\/)?kproofread(?:_[^\\/]+)?\\/mui\\/[^\\/]+\\/html\\/(?:index|check|review)\\.html$/i.test(p)||/^\\/addons\\/(?:kwppcopilot\\/(?:index|generateppt\\/entry\\/(?:index|popup))\\.html|kwebwppaioutline\\/(?:index|entry\\/index)\\.html|kwppaiquoteppt\\/entry\\/(?:index|popup)\\.html|kaiwpp\\/res\\/(?:fulltextbeautify|newslide|smartdiagram|wpp-text-to-card)\\/index\\.html)$/i.test(p)||/^\\/addons\\/(?:kwebaipdfinsight\\/(?:entry|index)\\.html|(?:kpdfaigcbox|kpubaigcbox)\\/res\\/dist\\/(?:entry|index)\\.html|pool\\/[^\\/]+\\/(?:kpdfaigcbox|kpubaigcbox)_[^\\/]+\\/res\\/dist\\/(?:entry|index)\\.html|(?:pool\\/[^\\/]+\\/)?karticlewebcloudsummary(?:_[^\\/]+)?\\/mui\\/dist\\/(?:entry|index)\\.html)$/i.test(p)))||(/^https:\\/\\/lingxi\\.wps\\.cn(?:\\/|$)/i.test(o))||(/^https:\\/\\/aippt\\.wps\\.cn(?:\\/|$)/i.test(o));",
        "  if(!ok)return;",
        "  if(document.getElementById('dsh-local-ai-settings-root')||window.__DSH_SETTINGS_LOADER_RUN__)return;",
        "  window.__DSH_SETTINGS_LOADER_RUN__=1;",
        "  document.documentElement.setAttribute('data-dsh-settings-ui','loading');",
        "  var s=document.createElement('script');",
        "  s.id='dsh-local-ai-settings-script';",
        "  s.src='http://127.0.0.1:8788/api/ui/settings-overlay.js?v='+Date.now();",
        "  s.async=true;",
        "  s.onerror=function(){try{document.documentElement.setAttribute('data-dsh-settings-ui','gateway-unreachable');window.__DSH_SETTINGS_LOADER_RUN__=0;}catch(x){}};",
        "  (document.head||document.documentElement).appendChild(s);",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-settings-ui','loader-err:'+String(e&&e.message||e).slice(0,80));}catch(x){}}",
        "})()"
    ].join("\n");
    /* stage55-B / stage58: CSP 严格的页面（lingxi.wps.cn / aippt.wps.cn）script-src 禁止外部 127.0.0.1 脚本，
     * connect-src/混合内容拦截页面 fetch 与 ws://127.0.0.1:8788，但 frame-src * 允许嵌入
     * http://127.0.0.1:8788/api/ui/config?embed=1（iframe 内同源直连本地网关，零 CSP/CORS/混合内容问题）。
     * stage58 统一收拢：去掉顶部蓝色提示条，仅保留底部 32px 专用安全区状态栏（含模型状态点 + 📋 复制 + ⚙ API 设置 + 收起按钮）
     * 与浮动 iframe 弹窗，并在小窗口/弹窗形态自动隐藏。 */
    var cspSettingsLoader = [
        "(function(){",
        "try{",
        "  if(window.self!==window.top){try{document.documentElement.setAttribute('data-dsh-settings-ui','subframe-skip');}catch(x){}return;}",
        "  var o=String(location.origin||'');",
        "  if(!/^https:\\/\\/(?:lingxi\\.wps\\.cn|aippt\\.wps\\.cn)$/i.test(o))return;",
        "  var ROOT_ID='dsh-local-ai-settings-root';",
        "  var existingHost=document.getElementById(ROOT_ID);",
        "  if(existingHost&&document.documentElement.getAttribute('data-dsh-settings-v')==='62'){document.documentElement.setAttribute('data-dsh-settings-ui','mounted');return;}",
        "  if(existingHost){try{existingHost.remove();}catch(x){}}",
        "  var parent=document.body||document.documentElement;if(!parent)return;",
        "  var GATEWAY='http://127.0.0.1:8788';",
        "  var isLingxi=/^https:\\/\\/lingxi\\.wps\\.cn$/i.test(o);",
        "  var barId='csp-'+(isLingxi?'lingxi':'aippt')+'-'+Date.now()+'-'+Math.random().toString(36).slice(2,7);",
        "  var barPriority=isLingxi?100:10;",
        "  var barRole=isLingxi?'lingxi':'aippt';",
        "  var isLeader=isLingxi;",
        "  if(!document.getElementById('dsh-local-ai-dock-style')){",
        "    var ds=document.createElement('style');ds.id='dsh-local-ai-dock-style';",
        "    ds.textContent=[",
        "      'html[data-dsh-dock=\"bottom\"] { height:calc(100vh - 32px) !important; max-height:calc(100vh - 32px) !important; box-sizing:border-box !important; }',",
        "      'html[data-dsh-dock=\"bottom\"] > body { height:100% !important; max-height:100% !important; min-height:0 !important; box-sizing:border-box !important; }',",
        "      'html[data-dsh-dock=\"bottom\"] > body > #app, html[data-dsh-dock=\"bottom\"] > body > #root { height:100% !important; max-height:calc(100vh - 32px) !important; min-height:0 !important; box-sizing:border-box !important; }'",
        "    ].join('\\n');",
        "    (document.head||document.documentElement).appendChild(ds);",
        "  }",
        "  var host=document.createElement('div');",
        "  host.id=ROOT_ID;",
        "  host.style.cssText='position:fixed;top:0;left:0;width:0;height:0;z-index:2147483640;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"Microsoft YaHei\",sans-serif;';",
        "  parent.appendChild(host);",
        "  var shadow=host.attachShadow?host.attachShadow({mode:'open'}):host;",
        "  var st=document.createElement('style');",
        "  st.textContent=[",
        "    ':host,* { box-sizing:border-box; font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"Microsoft YaHei\",sans-serif; }',",
        "    '.dsh-bottom-bar { position:fixed; left:0; right:0; bottom:0; height:32px; z-index:2147483641; pointer-events:auto; display:flex; align-items:center; justify-content:flex-end; gap:6px; padding:0 10px; background:rgba(248,250,252,0.96); border-top:1px solid #e2e8f0; backdrop-filter:blur(6px); user-select:none; }',",
        "    '.dsh-bottom-bar.hidden-compact, .dsh-bottom-bar.hidden-dup { display:none !important; }',",
        "    '.dsh-bottom-bar.collapsed { left:auto; background:transparent; border-top:none; backdrop-filter:none; padding:0 8px 4px 0; height:28px; }',",
        "    '.dsh-status-pill { margin-right:auto; display:inline-flex; align-items:center; gap:5px; font-size:11px; color:#64748b; max-width:150px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',",
        "    '.dsh-status-dot { width:6px; height:6px; border-radius:3px; background:#94a3b8; flex-shrink:0; }',",
        "    '.dsh-status-dot.ok { background:#10b981; }',",
        "    '.dsh-status-dot.warn { background:#f59e0b; }',",
        "    '.dsh-status-text { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',",
        "    '.dsh-bottom-bar.collapsed .dsh-status-pill { display:none; }',",
        "    '.dsh-fab { display:inline-flex; align-items:center; gap:4px; height:22px; padding:0 9px; border-radius:11px; border:1px solid rgba(37,99,235,0.28); background:#ffffff; color:#1e3a8a; font-size:11px; font-weight:600; cursor:pointer; user-select:none; white-space:nowrap; flex-shrink:0; }',",
        "    '.dsh-fab.collapsed { padding:0 7px; }',",
        "    '.dsh-fab-btn { background:#2563eb; border-color:#2563eb; color:#ffffff; }',",
        "    '.dsh-fab-btn:hover { background:#1d4ed8; }',",
        "    '.dsh-fab-btn.warn { background:#d97706; border-color:#d97706; color:#ffffff; }',",
        "    '.dsh-fab-btn.warn:hover { background:#b45309; }',",
        "    '.dsh-fab-copy { border-color:rgba(16,185,129,0.35); color:#065f46; }',",
        "    '.dsh-fab-copy:hover { background:#ecfdf5; border-color:#10b981; }',",
        "    '.dsh-fab-min { width:20px; height:20px; border-radius:10px; border:1px solid rgba(148,163,184,0.45); background:rgba(255,255,255,0.92); color:#64748b; font-size:11px; line-height:18px; text-align:center; cursor:pointer; padding:0; flex-shrink:0; }',",
        "    '.dsh-backdrop { position:fixed; inset:0; background:rgba(15,23,42,0.32); z-index:2147483642; pointer-events:auto; display:none; align-items:flex-start; justify-content:center; padding:20px 8px 42px 8px; }',",
        "    '.dsh-backdrop.open { display:flex; }',",
        "    '.dsh-frame-box { width:min(396px, calc(100vw - 16px)); height:min(680px, calc(100vh - 64px)); background:#ffffff; border-radius:12px; border:1px solid #e2e8f0; box-shadow:0 12px 32px rgba(15,23,42,0.24); overflow:hidden; }',",
        "    '.dsh-frame { width:100%; height:100%; border:0; display:block; background:#ffffff; }'",
        "  ].join('\\n');",
        "  shadow.appendChild(st);",
        "  var wrap=document.createElement('div');",
        "  wrap.innerHTML=[",
        "    '<div class=\"dsh-bottom-bar\" id=\"dsh-bottom-bar\">',",
        "    '  <span class=\"dsh-status-pill\" id=\"dsh-status-pill\" title=\"当前本地模型状态\"><span class=\"dsh-status-dot\" id=\"dsh-status-dot\"></span><span class=\"dsh-status-text\" id=\"dsh-status-text\">本地模型</span></span>',",
        "    '  <button type=\"button\" class=\"dsh-fab dsh-fab-copy\" id=\"dsh-fab-copy\" title=\"一键复制最近一次本地模型生成结果\">📋 <span id=\"dsh-fab-copy-label\">复制</span></button>',",
        "    '  <button type=\"button\" class=\"dsh-fab dsh-fab-btn\" id=\"dsh-fab-btn\" title=\"打开本地模型 API 设置\">⚙ <span id=\"dsh-fab-label\">API 设置</span></button>',",
        "    '  <button type=\"button\" class=\"dsh-fab-min\" id=\"dsh-fab-min\" title=\"收起/展开底栏\">‹</button>',",
        "    '</div>',",
        "    '<div class=\"dsh-backdrop\" id=\"dsh-backdrop\">',",
        "    '  <div class=\"dsh-frame-box\"><iframe class=\"dsh-frame\" id=\"dsh-cfg-frame\" src=\"'+GATEWAY+'/api/ui/config?embed=1&v62=1\"></iframe></div>',",
        "    '</div>'",
        "  ].join('');",
        "  shadow.appendChild(wrap);",
        "  var $=function(id){return shadow.getElementById(id);};",
        "  var bottomBar=$('dsh-bottom-bar'),statusPill=$('dsh-status-pill'),statusDot=$('dsh-status-dot'),statusText=$('dsh-status-text');",
        "  var fabCopy=$('dsh-fab-copy'),fabCopyLabel=$('dsh-fab-copy-label'),fabBtn=$('dsh-fab-btn'),fabLabel=$('dsh-fab-label'),fabMin=$('dsh-fab-min');",
        "  var backdrop=$('dsh-backdrop'),frame=$('dsh-cfg-frame');",
        "  var collapsed=false,copyTimer=null,resizeTimer=null;",
        "  function isCompact(){var w=window.innerWidth||0,h=window.innerHeight||0;return (w>0&&h>0&&(h<540||w<240));}",
        "  function sendLease(action){",
        "    try{",
        "      if(!frame||!frame.contentWindow)return;",
        "      var act=action||((isCompact()||document.hidden)?'release':'claim');",
        "      frame.contentWindow.postMessage({type:'dsh-bar-lease',id:barId,role:barRole,priority:barPriority,action:act,focused:!!(document.hasFocus&&document.hasFocus())},GATEWAY);",
        "    }catch(e){}",
        "  }",
        "  function updateDock(){",
        "    if(isCompact()){bottomBar.classList.add('hidden-compact');bottomBar.classList.remove('hidden-dup');document.documentElement.removeAttribute('data-dsh-dock');document.documentElement.setAttribute('data-dsh-settings-mode','hidden-compact');return;}",
        "    bottomBar.classList.remove('hidden-compact');",
        "    if(!isLeader){bottomBar.classList.add('hidden-dup');document.documentElement.removeAttribute('data-dsh-dock');document.documentElement.setAttribute('data-dsh-settings-mode','hidden-dup');return;}",
        "    bottomBar.classList.remove('hidden-dup');",
        "    if(collapsed){bottomBar.classList.add('collapsed');document.documentElement.removeAttribute('data-dsh-dock');document.documentElement.setAttribute('data-dsh-settings-mode','collapsed');}",
        "    else{bottomBar.classList.remove('collapsed');document.documentElement.setAttribute('data-dsh-dock','bottom');document.documentElement.setAttribute('data-dsh-settings-mode','dock-bottom');}",
        "    if(statusPill)statusPill.style.display=(!collapsed&&(window.innerWidth||0)>=330)?'inline-flex':'none';",
        "  }",
        "  function openModal(){",
        "    backdrop.classList.add('open');",
        "    try{if(frame&&frame.contentWindow)frame.contentWindow.postMessage({type:'dsh-config-refresh'},GATEWAY);}catch(e){}",
        "  }",
        "  function closeModal(){backdrop.classList.remove('open');}",
        "  fabBtn.addEventListener('click',openModal);",
        "  fabCopy.addEventListener('click',function(){try{if(frame&&frame.contentWindow)frame.contentWindow.postMessage({type:'dsh-copy-last-reply'},GATEWAY);}catch(e){}});",
        "  fabMin.addEventListener('click',function(){collapsed=!collapsed;fabLabel.style.display=collapsed?'none':'';fabCopy.style.display=collapsed?'none':'';fabBtn.classList.toggle('collapsed',collapsed);fabMin.textContent=collapsed?'›':'‹';updateDock();});",
        "  backdrop.addEventListener('click',function(ev){if(ev.target===backdrop)closeModal();});",
        "  window.addEventListener('keydown',function(ev){if(ev.key==='Escape'&&backdrop.classList.contains('open'))closeModal();});",
        "  window.addEventListener('resize',function(){if(resizeTimer)clearTimeout(resizeTimer);resizeTimer=setTimeout(function(){updateDock();sendLease();},100);});",
        "  window.addEventListener('focus',function(){sendLease();});",
        "  document.addEventListener('visibilitychange',function(){sendLease();});",
        "  window.addEventListener('pagehide',function(){sendLease('release');});",
        "  window.addEventListener('beforeunload',function(){sendLease('release');});",
        "  frame.addEventListener('load',function(){sendLease();});",
        "  setInterval(function(){if(host.isConnected)sendLease();},1500);",
        "  window.addEventListener('message',function(ev){",
        "    if(!ev||ev.origin!==GATEWAY)return;",
        "    var d=ev.data;if(!d||typeof d!=='object')return;",
        "    if(d.type==='dsh-bar-lease-result'&&String(d.id||'')===barId){",
        "      isLeader=!!d.isLeader;",
        "      updateDock();",
        "      return;",
        "    }",
        "    if(d.type==='dsh-config-close'){closeModal();return;}",
        "    if(d.type==='dsh-config-state'){",
        "      if(d.ready){",
        "        statusDot.className='dsh-status-dot ok';",
        "        statusText.textContent=String(d.modelName||'本地模型')+(d.hasApiKey?'':' · 无 Key');",
        "        fabBtn.classList.remove('warn');",
        "        fabBtn.title='本地模型 API 设置：'+String(d.modelName||'本地模型');",
        "      }else{",
        "        statusDot.className='dsh-status-dot warn';",
        "        statusText.textContent=d.online?'未配置本地模型':'本地网关未响应';",
        "        fabBtn.classList.add('warn');",
        "        fabBtn.title=d.online?'尚未配置本地模型 API — 点此设置':'本地网关未响应 — 点此查看';",
        "      }",
        "      return;",
        "    }",
        "    if(d.type==='dsh-copy-result'){",
        "      fabCopyLabel.textContent=d.ok?'已复制':(d.empty?'暂无':'失败');",
        "      if(copyTimer)clearTimeout(copyTimer);",
        "      copyTimer=setTimeout(function(){fabCopyLabel.textContent='复制';},1600);",
        "    }",
        "  });",
        "  updateDock();",
        "  document.documentElement.setAttribute('data-dsh-settings-v','62');",
        "  document.documentElement.setAttribute('data-dsh-settings-ui','mounted');",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-settings-ui','outer-err:'+String(e&&e.message||e).slice(0,80));}catch(x){}}",
        "})()"
    ].join("\n");
    /* stage57 / stage62: lingxi.wps.cn 面板本地模型桥接。
     * 根因：WPS 原生侧经 P0 把 /office/v5/ai/ext/file/uploads 与 /api/v2/chatet/data_structured
     * 路由到本地网关后返回本地 dsh-file-* ID，但 lingxi.wps.cn 页面因 CSP 仍直连云端，云端拒收本地 ID
     * 返回 400（面板显示「服务异常，请稍后重试 (400)」）。
     * stage62 修复：
     *   1. 禁止对 <style>/<script>/<svg>/隐藏节点取 textContent，仅提取真实可见用户气泡或输入；
     *   2. 过滤 CSS/HTML 特征（--kd-/.kd-/stroke-width/<body/data-id= 等）；
     *   3. 渲染前校验 reply 非 CSS/HTML 乱码，并清理原生橙色 ⓘ 与原生重试残留。 */
    var lingxiLocalBridge = [
        "(function(){",
        "try{",
        "  if(!/^https:\\/\\/lingxi\\.wps\\.cn$/i.test(String(location.origin||'')))return;",
        "  if(window.__DSH_LX_BRIDGE_V5__)return;",
        "  window.__DSH_LX_BRIDGE_V5__=1;",
        "  window.__DSH_LX_BRIDGE_V4__=1;",
        "  var GATEWAY='http://127.0.0.1:8788';",
        "  var pending=new Map();",
        "  var seq=0;",
        "  var bridgeFrame=null,bridgeReady=false,bridgeQueue=[];",
        "  var lastInput={text:'',at:0,src:''};",
        "  var chatHistory=[];var historyPath=String(location.pathname||'');",
        "  function syncHistoryPath(){var cur=String(location.pathname||'');if(cur!==historyPath){historyPath=cur;chatHistory=[];}}",
        "  var SKIP_TAGS={STYLE:1,SCRIPT:1,NOSCRIPT:1,SVG:1,TEMPLATE:1,LINK:1,META:1,IFRAME:1,HEAD:1,CANVAS:1,IMG:1};",
        "  function isGarbledText(s){",
        "    var t=String(s||'').trim();",
        "    if(!t)return true;",
        "    if(/--kd-|\\.kd-stroke-width|\\.kd-color-icon|stroke-width\\s*:\\s*var\\(|fill\\s*:\\s*var\\(--kd-/i.test(t))return true;",
        "    if(/^\\s*```(?:css|html)\\b[\\s\\S]*(?:\\.kd-|--kd-|<body|data-id=)/i.test(t))return true;",
        "    if(/<\\/?(?:body|html|style|script|h1\\s+data-id|span\\s+data-id)\\b/i.test(t))return true;",
        "    if(/data-id\\s*=\\s*[\"']\\d+-\\d+[\"']/i.test(t))return true;",
        "    var rules=t.match(/\\.[a-z0-9_-]+\\s*\\{[^}]{4,}\\}/gi);",
        "    if(rules&&rules.length>=2)return true;",
        "    if(t.length>500&&/[{};]{4,}/.test(t)&&!/[\\u4e00-\\u9fa5]{8,}/.test(t))return true;",
        "    return false;",
        "  }",
        "  function isNoiseUiText(t){",
        "    return /^(?:服务异常|请稍后重试|网络异常|API 设置|本地模型|正在生成|重试|复制|已复制|WPS AI|内容由\\s*AI\\s*生成|技能|发送|停止|新建对话|历史会话|展开|收起|试试以下技能|深度思考|联网搜索)/.test(t)||/(?:服务异常.*请稍后重试|网络异常.*请稍后重试)/.test(t);",
        "  }",
        "  function isNodeHidden(el){",
        "    if(!el||el.nodeType!==1)return true;",
        "    if(SKIP_TAGS[el.tagName])return true;",
        "    if(el.hidden||el.getAttribute('aria-hidden')==='true')return true;",
        "    if(el.id==='dsh-local-ai-settings-root'||el.hasAttribute('data-dsh-lx-card'))return true;",
        "    try{",
        "      var cs=window.getComputedStyle?window.getComputedStyle(el):null;",
        "      if(cs&&(cs.display==='none'||cs.visibility==='hidden'||cs.opacity==='0'))return true;",
        "    }catch(e){}",
        "    return false;",
        "  }",
        "  function getVisibleText(root){",
        "    if(!root||isNodeHidden(root))return '';",
        "    var parts=[];",
        "    function walk(node){",
        "      if(!node)return;",
        "      if(node.nodeType===3){",
        "        var v=String(node.nodeValue||'').replace(/\\s+/g,' ').trim();",
        "        if(v)parts.push(v);",
        "        return;",
        "      }",
        "      if(node.nodeType!==1)return;",
        "      if(isNodeHidden(node))return;",
        "      var ch=node.childNodes;",
        "      for(var i=0;i<ch.length;i++)walk(ch[i]);",
        "    }",
        "    walk(root);",
        "    return parts.join(' ').replace(/\\s+/g,' ').trim();",
        "  }",
        "  function recordUserInput(raw,src){",
        "    var t=String(raw||'').replace(/\\s+/g,' ').trim();",
        "    if(t.length>=2&&t.length<=600&&!isGarbledText(t)&&!isNoiseUiText(t)){",
        "      lastInput={text:t,at:Date.now(),src:src||'input'};",
        "    }",
        "  }",
        "  function readComposerText(){",
        "    try{",
        "      var els=document.querySelectorAll('textarea,input[type=\"text\"],[contenteditable=\"true\"]');",
        "      for(var i=els.length-1;i>=0;i--){",
        "        var el=els[i];",
        "        if(isNodeHidden(el)||el.closest('#dsh-local-ai-settings-root'))continue;",
        "        var v=String(el.value!==undefined?el.value:getVisibleText(el)).trim();",
        "        if(v.length>=2&&v.length<=600&&!isGarbledText(v)&&!isNoiseUiText(v))return v;",
        "      }",
        "    }catch(e){}",
        "    return '';",
        "  }",
        "  document.addEventListener('keydown',function(ev){",
        "    try{",
        "      if(ev&&ev.key==='Enter'&&!ev.shiftKey&&!ev.isComposing){",
        "        var v=readComposerText();",
        "        if(v)recordUserInput(v,'enter');",
        "      }",
        "    }catch(e){}",
        "  },true);",
        "  document.addEventListener('click',function(ev){",
        "    try{",
        "      var v=readComposerText();",
        "      if(v){recordUserInput(v,'click-send');return;}",
        "      var tgt=ev&&ev.target&&ev.target.closest?ev.target.closest('button,[role=\"button\"],li,div'):null;",
        "      if(tgt&&!tgt.closest('#dsh-local-ai-settings-root')&&!tgt.closest('[data-dsh-lx-card]')){",
        "        var txt=getVisibleText(tgt);",
        "        if(txt.length>=4&&txt.length<=80&&/摘要|总结|大纲|脑图|翻译|分析|检查|生成/.test(txt)&&!isNoiseUiText(txt)&&!isGarbledText(txt)){",
        "          recordUserInput(txt,'skill-click');",
        "        }",
        "      }",
        "    }catch(e){}",
        "  },true);",
        "  function ensureBridgeFrame(){",
        "    if(bridgeFrame&&bridgeFrame.isConnected)return bridgeFrame;",
        "    bridgeFrame=document.getElementById('dsh-lx-bridge-frame');",
        "    if(!bridgeFrame){",
        "      bridgeFrame=document.createElement('iframe');",
        "      bridgeFrame.id='dsh-lx-bridge-frame';",
        "      bridgeFrame.src=GATEWAY+'/api/ui/config?embed=1&v63=1';",
        "      bridgeFrame.style.cssText='position:fixed;bottom:0;right:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;z-index:-1;';",
        "      bridgeFrame.addEventListener('load',function(){",
        "        bridgeReady=true;",
        "        while(bridgeQueue.length){var m=bridgeQueue.shift();try{bridgeFrame.contentWindow.postMessage(m,GATEWAY);}catch(e){}}",
        "      });",
        "      (document.body||document.documentElement).appendChild(bridgeFrame);",
        "    }else{bridgeReady=true;}",
        "    return bridgeFrame;",
        "  }",
        "  function postToBridge(msg){",
        "    var f=ensureBridgeFrame();",
        "    if(bridgeReady&&f&&f.contentWindow){try{f.contentWindow.postMessage(msg,GATEWAY);}catch(e){}}else{bridgeQueue.push(msg);}",
        "  }",
        "  function findUserPrompt(errEl){",
        "    try{",
        "      var preferred='';",
        "      var general='';",
        "      var cur=errEl;",
        "      for(var up=0;up<10&&cur&&cur.parentElement;up++){",
        "        var prev=cur.previousElementSibling;",
        "        while(prev){",
        "          if(!isNodeHidden(prev)){",
        "            var t=getVisibleText(prev);",
        "            if(t.length>=2&&t.length<=600&&!isNoiseUiText(t)&&!isGarbledText(t)){",
        "              var meta=String((prev.className||'')+' '+(prev.getAttribute('data-role')||'')+' '+(prev.getAttribute('data-sender')||''));",
        "              if(/user|question|query|prompt|human|ask|sender|self|right/i.test(meta)){preferred=t;break;}",
        "              if(!general)general=t;",
        "            }",
        "          }",
        "          prev=prev.previousElementSibling;",
        "        }",
        "        if(preferred)break;",
        "        cur=cur.parentElement;",
        "      }",
        "      if(preferred)return {prompt:preferred,src:'bubble-user'};",
        "      if(general)return {prompt:general,src:'bubble-prev'};",
        "      if(lastInput.text&&Date.now()-lastInput.at<=120000)return {prompt:lastInput.text,src:lastInput.src};",
        "      var comp=readComposerText();",
        "      if(comp)return {prompt:comp,src:'composer'};",
        "    }catch(e){}",
        "    return {prompt:'请解读并总结当前文档的核心内容',src:'fallback'};",
        "  }",
        "  function cleanupNativeErrorRow(errEl){",
        "    try{",
        "      errEl.style.display='none';",
        "      var p=errEl.parentElement;",
        "      for(var up=0;up<3&&p&&p!==document.body;up++){",
        "        if(p.children&&p.children.length<=5){",
        "          for(var i=0;i<p.children.length;i++){",
        "            var sib=p.children[i];",
        "            if(!sib||sib===errEl||sib.hasAttribute('data-dsh-lx-card'))continue;",
        "            var st=getVisibleText(sib);",
        "            if((st===''&&sib.querySelector&&sib.querySelector('svg'))||/^(?:重试|重新生成|刷新)$/.test(st)){",
        "              sib.style.display='none';",
        "            }",
        "          }",
        "        }",
        "        p=p.parentElement;",
        "      }",
        "    }catch(e){}",
        "  }",
        "  function renderCard(box,state,text,modelName,prompt,retryFn){",
        "    box.innerHTML='';",
        "    box.style.cssText='margin:8px 0;padding:12px 14px;border-radius:10px;background:#f8fafc;border:1px solid '+(state==='err'?'#fca5a5':'#dbeafe')+';color:#0f172a;font-size:13px;line-height:1.65;word-break:break-word;';",
        "    var hdr=document.createElement('div');",
        "    hdr.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;font-size:11px;color:#475569;';",
        "    var badge=document.createElement('span');",
        "    badge.style.cssText='font-weight:600;color:'+(state==='err'?'#dc2626':'#1d4ed8')+';';",
        "    badge.textContent=state==='loading'?'本地模型正在生成回答…':(state==='err'?'本地模型调用失败':'本地模型 · '+(modelName||'local'));",
        "    hdr.appendChild(badge);",
        "    var act=document.createElement('div');",
        "    act.style.cssText='display:flex;gap:6px;flex-shrink:0;';",
        "    if(state==='ok'){",
        "      var cp=document.createElement('button');",
        "      cp.type='button';cp.textContent='复制';",
        "      cp.style.cssText='padding:2px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:11px;cursor:pointer;';",
        "      cp.onclick=function(){try{if(navigator.clipboard)navigator.clipboard.writeText(text);cp.textContent='已复制';setTimeout(function(){cp.textContent='复制'},1200);}catch(e){}};",
        "      act.appendChild(cp);",
        "    }",
        "    var rb=document.createElement('button');",
        "    rb.type='button';rb.textContent='重试';",
        "    rb.style.cssText='padding:2px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:11px;cursor:pointer;';",
        "    rb.onclick=retryFn;",
        "    act.appendChild(rb);",
        "    hdr.appendChild(act);",
        "    box.appendChild(hdr);",
        "    var body=document.createElement('div');",
        "    body.style.cssText='white-space:pre-wrap;color:'+(state==='err'?'#b91c1c':'#1e293b')+';';",
        "    body.textContent=text;",
        "    box.appendChild(body);",
        "  }",
        "  function isDeepThinkActive(){try{var els=document.querySelectorAll('button,[role=button],[class*=think],[class*=deep]');for(var i=0;i<els.length;i++){var t=getVisibleText(els[i]);if(!/深度思考/.test(t)||t.length>16)continue;var cls=String(els[i].className||'');if(els[i].getAttribute('aria-pressed')==='true'||/active|selected|checked|primary|on/i.test(cls))return true;}}catch(e){}return false;}",
        "  function dispatchLocal(box,prompt,promptSrc){",
        "    syncHistoryPath();",
        "    var reqId='lx-'+Date.now()+'-'+(++seq);",
        "    var histSnap=chatHistory.slice(-10);",
        "    var dt=isDeepThinkActive();",
        "    try{document.documentElement.setAttribute('data-dsh-lx-last-prompt',JSON.stringify({src:promptSrc||'',len:String(prompt||'').length,hist:histSnap.length,deep:dt,preview:String(prompt||'').slice(0,60)}));}catch(e){}",
        "    renderCard(box,'loading','正在调用本地模型分析当前文档，请稍候…','',prompt,function(){dispatchLocal(box,prompt,promptSrc);});",
        "    pending.set(reqId,{box:box,prompt:prompt,promptSrc:promptSrc});",
        "    postToBridge({type:'dsh-lingxi-local-chat',reqId:reqId,prompt:prompt,promptSrc:promptSrc||'',contextHint:location.pathname,history:histSnap,deepThink:dt});",
        "  }",
        "  window.addEventListener('message',function(ev){",
        "    if(!ev||ev.origin!==GATEWAY)return;",
        "    var d=ev.data;if(!d||d.type!=='dsh-lingxi-local-reply')return;",
        "    var item=pending.get(String(d.reqId||''));",
        "    if(!item)return;",
        "    pending.delete(String(d.reqId||''));",
        "    if(d.ok&&d.reply){",
        "      if(isGarbledText(d.reply)){",
        "        renderCard(item.box,'err','本地模型返回内容异常（疑似样式或标记片段），请点击「重试」重新生成。',d.model,item.prompt,function(){dispatchLocal(item.box,item.prompt,item.promptSrc);});",
        "      }else{",
        "        syncHistoryPath();",
        "        chatHistory.push({role:'user',content:String(item.prompt||'').slice(0,1500)});",
        "        chatHistory.push({role:'assistant',content:String(d.reply||'').slice(0,1500)});",
        "        if(chatHistory.length>12)chatHistory=chatHistory.slice(-12);",
        "        renderCard(item.box,'ok',d.reply,d.model,item.prompt,function(){dispatchLocal(item.box,item.prompt,item.promptSrc);});",
        "      }",
        "    }else{",
        "      renderCard(item.box,'err',d.error||'本地模型未返回内容',d.model,item.prompt,function(){dispatchLocal(item.box,item.prompt,item.promptSrc);});",
        "    }",
        "  });",
        "  function scanErrors(){",
        "    try{",
        "      var nodes=document.querySelectorAll('div,span,p');",
        "      for(var i=0;i<nodes.length;i++){",
        "        var el=nodes[i];",
        "        if(!el||el.dataset.dshLxHandled==='1'||el.closest('#dsh-local-ai-settings-root')||el.closest('[data-dsh-lx-card]'))continue;",
        "        if(el.children.length>3)continue;",
        "        var txt=getVisibleText(el);",
        "        if(txt.length<6||txt.length>60)continue;",
        "        if(!/(?:服务异常.*请稍后重试|网络异常.*请稍后重试|已停止内容生成|内容生成已停止|生成失败.*请稍后重试)/.test(txt))continue;",
        "        var hasChildMatch=false;",
        "        for(var c=0;c<el.children.length;c++){if(/(?:服务异常.*请稍后重试|网络异常.*请稍后重试|已停止内容生成|内容生成已停止|生成失败.*请稍后重试)/.test(getVisibleText(el.children[c]))){hasChildMatch=true;break;}}",
        "        if(hasChildMatch)continue;",
        "        el.dataset.dshLxHandled='1';",
        "        var found=findUserPrompt(el);",
        "        var card=document.createElement('div');",
        "        card.setAttribute('data-dsh-lx-card','1');",
        "        cleanupNativeErrorRow(el);",
        "        if(el.parentElement)el.parentElement.insertBefore(card,el.nextSibling);",
        "        dispatchLocal(card,found.prompt,found.src);",
        "      }",
        "    }catch(e){}",
        "  }",
        "  var timer=null;",
        "  function scheduleScan(){if(timer)clearTimeout(timer);timer=setTimeout(scanErrors,220);}",
        "  var mo=new MutationObserver(scheduleScan);",
        "  if(document.body)mo.observe(document.body,{childList:true,subtree:true,characterData:true});",
        "  ensureBridgeFrame();",
        "  setTimeout(scanErrors,300);",
        "  document.documentElement.setAttribute('data-dsh-lx-bridge','6');",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-lx-bridge','err:'+String(e&&e.message||e).slice(0,60));}catch(x){}}",
        "})()"
    ].join("\n");
    var mindmapLocalShim = [
        "(function(){",
        "try{",
        "  if(!/\\/addons\\/(?:pool\\/[^\\/]+\\/)?kwebaimindmapguide(?:_[^\\/]+)?\\/entry\\.html$/i.test(String(location.pathname||'')))return;",
        "  if(window.__DSH_MINDMAP_SHIM_V2__)return;",
        "  window.__DSH_MINDMAP_SHIM_V2__=1;",
        "  var GATEWAY='http://127.0.0.1:8788';",
        "  var lastData=null;var viewMode='svg';var zoom=1;var busy=false;var autoTriggered=false;",
        "  function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}",
        "  function detectApp(){",
        "    try{var info=window.Extention&&window.Extention.AppFrameWork&&window.Extention.AppFrameWork.Application&&window.Extention.AppFrameWork.Application.appStartInfo?window.Extention.AppFrameWork.Application.appStartInfo():null;var s=JSON.stringify(info||'').toLowerCase();if(s.indexOf('pdf')>=0)return 'pdf';if(s.indexOf('wps')>=0)return 'wps';}catch(e){}",
        "    try{var t=String(document.body&&document.body.innerText||'');if(t.indexOf('书签生成')>=0)return 'pdf';}catch(e){}",
        "    return 'wps';",
        "  }",
        "  function readDocContext(){",
        "    var title='';var text='';var docPath='';",
        "    try{var app=window.Application;if(app&&app.ActiveDocument){title=String(app.ActiveDocument.Name||'');docPath=String(app.ActiveDocument.FullName||'');if(app.ActiveDocument.Content&&typeof app.ActiveDocument.Content.Text==='string')text=app.ActiveDocument.Content.Text;}}catch(e){}",
        "    if(!text){try{var ext=window.Extention&&window.Extention.VasDoc&&window.Extention.VasDoc.PluginPaneDocument;if(ext&&typeof ext.getDocumentText==='function'){var r=ext.getDocumentText();if(typeof r==='string')text=r;else if(r&&r.result)text=String(r.result);}}catch(e){}}",
        "    if(!docPath){try{var extp=window.Extention&&window.Extention.VasDoc&&window.Extention.VasDoc.PluginPaneDocument;if(extp&&typeof extp.getDocumentPath==='function'){var rp=extp.getDocumentPath();if(typeof rp==='string')docPath=rp;else if(rp&&rp.result)docPath=String(rp.result);}}catch(e){}}",
        "    if(!text){try{var ext2=window.Extention&&window.Extention.VasDoc&&window.Extention.VasDoc.PluginPaneDocument;if(ext2&&typeof ext2.extractTableOfContents==='function'){var toc=ext2.extractTableOfContents();if(toc&&typeof toc==='string')text=toc;else if(toc&&toc.result)text=JSON.stringify(toc.result);}}catch(e){}}",
        "    return {title:title.slice(0,120),docPath:docPath.slice(0,500),text:String(text||'').trim().slice(0,10000)};",
        "  }",
        "  function readOptions(){",
        "    var txt=String(document.body&&document.body.innerText||'');",
        "    var depth=/精简/.test(txt)&&!/深入/.test(txt)?'精简':'深入';",
        "    var language=/英文/.test(txt)&&!/中文/.test(txt)?'英文':'中文';",
        "    var scope='全文生成';",
        "    try{var checked=document.querySelector('input[type=radio]:checked');if(checked&&checked.parentElement)scope=String(checked.parentElement.innerText||scope).trim();}catch(e){}",
        "    return {depth:depth,language:language,scope:scope};",
        "  }",
        "  function ensureHost(){",
        "    var host=document.getElementById('dsh-mindmap-host');",
        "    if(host)return host;",
        "    host=document.createElement('div');",
        "    host.id='dsh-mindmap-host';",
        "    host.style.cssText='position:fixed;left:12px;right:12px;top:56px;bottom:16px;z-index:9999;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;display:flex;flex-direction:column;box-shadow:0 6px 24px rgba(15,23,42,.10);font-family:system-ui,-apple-system,Segoe UI,Microsoft YaHei,sans-serif;overflow:hidden;';",
        "    document.body.appendChild(host);",
        "    return host;",
        "  }",
        "  function layoutTree(root){",
        "    var nodes=[];var edges=[];var yCursor=30;var rowH=44;var colW=220;",
        "    function walk(node,depth){",
        "      var kids=Array.isArray(node.children)?node.children:[];",
        "      var x=24+depth*colW;",
        "      var y=yCursor;",
        "      var item={title:String(node.title||''),depth:depth,x:x,y:0,w:Math.min(196,Math.max(84,String(node.title||'').length*13+24)),h:30};",
        "      if(!kids.length){item.y=yCursor;yCursor+=rowH;nodes.push(item);return item;}",
        "      var childItems=[];",
        "      for(var i=0;i<kids.length;i++)childItems.push(walk(kids[i],depth+1));",
        "      item.y=(childItems[0].y+childItems[childItems.length-1].y)/2;",
        "      nodes.push(item);",
        "      for(var j=0;j<childItems.length;j++)edges.push({from:item,to:childItems[j]});",
        "      return item;",
        "    }",
        "    walk(root,0);",
        "    var maxX=0,maxY=0;",
        "    for(var k=0;k<nodes.length;k++){if(nodes[k].x+nodes[k].w>maxX)maxX=nodes[k].x+nodes[k].w;if(nodes[k].y+nodes[k].h>maxY)maxY=nodes[k].y+nodes[k].h;}",
        "    return {nodes:nodes,edges:edges,width:Math.max(520,maxX+40),height:Math.max(300,maxY+40)};",
        "  }",
        "  function buildSvg(tree){",
        "    var g=layoutTree(tree);",
        "    var fills=['#4f46e5','#eef2ff','#ecfeff','#f0fdf4','#fefce8'];",
        "    var strokes=['#4338ca','#818cf8','#22d3ee','#4ade80','#facc15'];",
        "    var texts=['#ffffff','#1e1b4b','#164e63','#14532d','#713f12'];",
        "    var parts=['<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"'+Math.round(g.width*zoom)+'\" height=\"'+Math.round(g.height*zoom)+'\" viewBox=\"0 0 '+g.width+' '+g.height+'\">'];",
        "    for(var i=0;i<g.edges.length;i++){",
        "      var e=g.edges[i];var x1=e.from.x+e.from.w;var y1=e.from.y+e.from.h/2;var x2=e.to.x;var y2=e.to.y+e.to.h/2;var mx=(x1+x2)/2;",
        "      parts.push('<path d=\"M'+x1+','+y1+' C'+mx+','+y1+' '+mx+','+y2+' '+x2+','+y2+'\" fill=\"none\" stroke=\"#94a3b8\" stroke-width=\"1.6\"/>');",
        "    }",
        "    for(var j=0;j<g.nodes.length;j++){",
        "      var n=g.nodes[j];var lv=Math.min(n.depth,4);",
        "      var label=n.title.length>15?n.title.slice(0,14)+'…':n.title;",
        "      parts.push('<g><rect x=\"'+n.x+'\" y=\"'+n.y+'\" width=\"'+n.w+'\" height=\"'+n.h+'\" rx=\"7\" fill=\"'+fills[lv]+'\" stroke=\"'+strokes[lv]+'\" stroke-width=\"1.2\"/><title>'+esc(n.title)+'</title><text x=\"'+(n.x+10)+'\" y=\"'+(n.y+20)+'\" font-size=\"12\" font-weight=\"'+(lv===0?'600':'400')+'\" fill=\"'+texts[lv]+'\">'+esc(label)+'</text></g>');",
        "    }",
        "    parts.push('</svg>');",
        "    return parts.join('');",
        "  }",
        "  function render(state,msg){",
        "    var host=ensureHost();",
        "    host.innerHTML='';",
        "    var bar=document.createElement('div');",
        "    bar.style.cssText='display:flex;align-items:center;gap:6px;padding:8px 12px;background:#ffffff;border-bottom:1px solid #e2e8f0;font-size:12px;color:#334155;flex-shrink:0;';",
        "    var titleEl=document.createElement('span');",
        "    titleEl.style.cssText='font-weight:600;color:#4f46e5;margin-right:auto;';",
        "    titleEl.textContent=state==='loading'?'AI 文档脑图（本地生成中…）':(state==='ok'?'AI 文档脑图 · 本地模型（'+(lastData&&lastData.nodeCount||0)+' 节点）':'AI 文档脑图（本地）');",
        "    bar.appendChild(titleEl);",
        "    function mkBtn(txt,fn){var b=document.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:5px;padding:2px 8px;font-size:12px;cursor:pointer;';b.onclick=fn;return b;}",
        "    if(state==='ok'&&lastData){",
        "      bar.appendChild(mkBtn(viewMode==='svg'?'大纲视图':'脑图视图',function(){viewMode=viewMode==='svg'?'md':'svg';render('ok');}));",
        "      if(viewMode==='svg'){",
        "        bar.appendChild(mkBtn('+',function(){zoom=Math.min(1.8,zoom+0.15);render('ok');}));",
        "        bar.appendChild(mkBtn('-',function(){zoom=Math.max(0.55,zoom-0.15);render('ok');}));",
        "      }",
        "      bar.appendChild(mkBtn('复制大纲',function(){try{navigator.clipboard.writeText(lastData.markdown||'');titleEl.textContent='已复制 Markdown 大纲';}catch(e){}}));",
        "      bar.appendChild(mkBtn('重新生成',function(){runGenerate();}));",
        "    }",
        "    bar.appendChild(mkBtn('关闭',function(){host.remove();}));",
        "    host.appendChild(bar);",
        "    var body=document.createElement('div');",
        "    body.style.cssText='flex:1;overflow:auto;padding:12px;';",
        "    if(state==='loading'){",
        "      body.innerHTML='<div style=\"padding:40px 16px;text-align:center;color:#475569;font-size:13px;\">正在调用本地模型解析当前文档并生成结构化脑图，请稍候…</div>';",
        "    }else if(state==='err'){",
        "      body.innerHTML='<div style=\"padding:24px 16px;color:#b91c1c;font-size:13px;\">'+esc(msg||'生成失败')+'</div>';",
        "    }else if(lastData){",
        "      if(viewMode==='svg'){body.innerHTML=buildSvg(lastData.tree);}",
        "      else{var pre=document.createElement('pre');pre.style.cssText='margin:0;white-space:pre-wrap;font-size:13px;line-height:1.7;color:#0f172a;font-family:inherit;';pre.textContent=lastData.markdown||'';body.appendChild(pre);}",
        "    }",
        "    host.appendChild(body);",
        "  }",
        "  function runGenerate(){",
        "    if(busy)return;",
        "    busy=true;",
        "    render('loading');",
        "    var ctx=readDocContext();var opts=readOptions();var appName=detectApp();",
        "    try{document.documentElement.setAttribute('data-dsh-mindmap-state','loading:'+appName+':'+ctx.text.length);}catch(e){}",
        "    fetch(GATEWAY+'/api/mindmap/generate',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',body:JSON.stringify({docText:ctx.text,docPath:ctx.docPath,title:ctx.title,appName:appName,depth:opts.depth,language:opts.language,scope:opts.scope})})",
        "      .then(function(r){return r.json();})",
        "      .then(function(j){busy=false;if(j&&j.ok&&j.tree){lastData=j;try{document.documentElement.setAttribute('data-dsh-mindmap-state','ok:'+j.nodeCount+':'+j.appName);}catch(e){}render('ok');}else{try{document.documentElement.setAttribute('data-dsh-mindmap-state','err');}catch(e){}render('err',(j&&j.error)||'本地模型未返回有效脑图结构');}})",
        "      .catch(function(err){busy=false;try{document.documentElement.setAttribute('data-dsh-mindmap-state','err');}catch(e){}render('err','请求本地网关失败：'+String(err&&err.message||err));});",
        "  }",
        "  document.addEventListener('click',function(ev){",
        "    try{",
        "      var t=ev.target;if(!t||t.closest('#dsh-mindmap-host'))return;",
        "      var btn=t.closest('button,[role=button],.kd-button,.el-button')||t;",
        "      var txt=String(btn.innerText||btn.textContent||'').replace(/\\s+/g,'').trim();",
        "      if(txt==='立即生成'||txt==='重新生成'||txt==='刷新重试'||txt==='生成'){ev.preventDefault();ev.stopPropagation();if(ev.stopImmediatePropagation)ev.stopImmediatePropagation();runGenerate();}",
        "    }catch(e){}",
        "  },true);",
        "  function checkAutoTrigger(){",
        "    if(autoTriggered||busy||lastData)return;",
        "    try{",
        "      var t=String(document.body&&document.body.innerText||'');",
        "      if(/内容生成失败|刷新重试|加载失败|网络异常/.test(t)){autoTriggered=true;runGenerate();}",
        "    }catch(e){}",
        "  }",
        "  try{var mo=new MutationObserver(function(){checkAutoTrigger();});if(document.body)mo.observe(document.body,{childList:true,subtree:true,characterData:true});}catch(e){}",
        "  setTimeout(checkAutoTrigger,500);",
        "  setTimeout(checkAutoTrigger,1800);",
        "  document.documentElement.setAttribute('data-dsh-mindmap-shim','2');",
        "}catch(e){try{document.documentElement.setAttribute('data-dsh-mindmap-shim','err:'+String(e&&e.message||e).slice(0,50));}catch(x){}}",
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
            var pj = null;
            var probeHref = '';
            try { pj = JSON.parse(result); if (pj && pj.href) probeHref = String(pj.href); } catch (e) {}
            var hrefKey = probeHref || 'unknown';
            if (hrefKey !== v8LastHref) {
                v8LastHref = hrefKey;
                v8HrefCounts.set(hrefKey, 0);
            }
            var evalCount = v8HrefCounts.get(hrefKey) || 0;
            if (evalCount >= 15) { return { ok: !!ok, result: result, exception: out.add(8).readPointer() }; }
            v8HrefCounts.set(hrefKey, evalCount + 1);
            var etShimReady = !!(pj && pj.etEntShim && String(pj.etEntShim).indexOf('"ver":2') >= 0);
            var wppShimReady = !!(pj && pj.wppShim && String(pj.wppShim).indexOf('"ver":7') >= 0);
            if (pj && pj.settingsUi === 'mounted' && (pj.mainMarker || wppShimReady || pj.pdfShim || etShimReady)) {
                return { ok: !!ok, result: result, exception: out.add(8).readPointer() };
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
            if (ok && SHIM_ENABLED && result && (result.indexOf('/addons/kwppcopilot/generateppt/entry/index.html') >= 0 || result.indexOf('/addons/kwppcopilot/generateppt/entry/popup.html') >= 0) && (result.indexOf('\"wppShim\":null') >= 0 || result.indexOf('loadReqId') < 0 || result.indexOf('\\"ver\\":7') < 0)) {
                var wppRet = NULL;
                try {
                    var wppDomCode = "(function(){try{var s=document.createElement('script');s.textContent=" + JSON.stringify(wppMainShim) + ";(document.head||document.documentElement).appendChild(s);s.remove();return 'wpp-shim-ok'}catch(e){return 'wpp-shim-err:'+String(e&&e.message)}})()";
                    var wppOut = Memory.alloc(16);
                    wppOut.writePointer(NULL); wppOut.add(8).writePointer(NULL);
                    var wppOk = evalFn(ctx, makeCefString(wppDomCode), makeCefString('dsh-stage39-wpp-shim.js'), 1, wppOut, wppOut.add(8));
                    wppRet = wppOut.readPointer();
                    slog('wpp main-world shim eval ok=' + wppOk);
                } catch (e) { slog('wpp main-world shim skipped: ' + e.message); }
                releaseCef(wppRet);
            }
            if (ok && SHIM_ENABLED && result && (result.indexOf('/addons/kwebaipdfinsight/') >= 0 || result.indexOf('/addons/kpdfaigcbox/res/dist/') >= 0 || result.indexOf('/addons/kpubaigcbox/res/dist/') >= 0 || result.indexOf('/addons/kmultcatalog/res/dist/') >= 0 || result.indexOf('/addons/karticlewebcloudsummary/mui/dist/') >= 0 || /\/addons\/pool\/[^\/]+\/(?:kpdfaigcbox|kpubaigcbox|kmultcatalog|karticlewebcloudsummary)_[^\/]+\/(?:res|mui)\/dist\//i.test(result)) && (result.indexOf('\"pdfShim\":null') >= 0 || result.indexOf('\"loadReqId\":') < 0)) {
                var pdfRet = NULL;
                try {
                    var pdfDomCode = "(function(){try{var s=document.createElement('script');s.textContent=" + JSON.stringify(pdfMainShim) + ";(document.head||document.documentElement).appendChild(s);s.remove();return 'pdf-shim-ok'}catch(e){return 'pdf-shim-err:'+String(e&&e.message)}})()";
                    var pdfOut = Memory.alloc(16);
                    pdfOut.writePointer(NULL); pdfOut.add(8).writePointer(NULL);
                    var pdfOk = evalFn(ctx, makeCefString(pdfDomCode), makeCefString('dsh-stage40-pdf-shim.js'), 1, pdfOut, pdfOut.add(8));
                    pdfRet = pdfOut.readPointer();
                    slog('pdf main-world shim eval ok=' + pdfOk);
                } catch (e) { slog('pdf main-world shim skipped: ' + e.message); }
                releaseCef(pdfRet);
            }
            if (ok && SHIM_ENABLED && result && /\/addons\/(?:pool\/[^\/]+\/)?(?:ketaitoolbox(?:_[^\/]+)?\/(?:entry|index|popup|customDialog)\.html|ketaidataanalysis(?:_[^\/]+)?\/webview\/(?:entry|widget|dialog)\.html|ketaiconditionalformat(?:_[^\/]+)?\/webview\/entry\.html)/i.test(probeHref || result) && (!pj || !pj.etEntShim || String(pj.etEntShim).indexOf('"ver":2') < 0)) {
                var etRet = NULL;
                try {
                    var etDomCode = "(function(){try{var s=document.createElement('script');s.textContent=" + JSON.stringify(etEntShim) + ";(document.head||document.documentElement).appendChild(s);s.remove();return 'et-shim-ok'}catch(e){return 'et-shim-err:'+String(e&&e.message)}})()";
                    var etOut = Memory.alloc(16);
                    etOut.writePointer(NULL); etOut.add(8).writePointer(NULL);
                    var etOk = evalFn(ctx, makeCefString(etDomCode), makeCefString('dsh-stage43-et-ent-shim.js'), 1, etOut, etOut.add(8));
                    etRet = etOut.readPointer();
                    slog('et-ent shim eval ok=' + etOk);
                } catch (e) { slog('et-ent shim skipped: ' + e.message); }
                releaseCef(etRet);
            }
            if (ok && SHIM_ENABLED && result && /\/addons\/(?:pool\/[^\/]+\/)?kwebaimindmapguide(?:_[^\/]+)?\/entry\.html/i.test(probeHref || result) && (!pj || pj.mindmapShim !== '2')) {
                var mmRet = NULL;
                try {
                    var mmOut = Memory.alloc(16);
                    mmOut.writePointer(NULL); mmOut.add(8).writePointer(NULL);
                    var mmOk = evalFn(ctx, makeCefString(mindmapLocalShim), makeCefString('dsh-stage64-mindmap-shim.js'), 1, mmOut, mmOut.add(8));
                    mmRet = mmOut.readPointer();
                    slog('mindmap local shim eval ok=' + mmOk + ' href=' + probeHref);
                } catch (e) { slog('mindmap local shim skipped: ' + e.message); }
                releaseCef(mmRet);
            }
            if (ok && SHIM_ENABLED && result) {
                var parsedProbe = null;
                try { parsedProbe = JSON.parse(result); } catch (e) {}
                if (parsedProbe && /^https:\/\/lingxi\.wps\.cn(?:\/|$)/i.test(String(parsedProbe.href || '')) && parsedProbe.lxBridge !== '6') {
                    var lxRet = NULL;
                    try {
                        var lxOut = Memory.alloc(16);
                        lxOut.writePointer(NULL); lxOut.add(8).writePointer(NULL);
                        var lxOk = evalFn(ctx, makeCefString(lingxiLocalBridge), makeCefString('dsh-stage63-lx-bridge.js'), 1, lxOut, lxOut.add(8));
                        lxRet = lxOut.readPointer();
                        slog('lingxi local bridge eval ok=' + lxOk + ' href=' + parsedProbe.href);
                    } catch (e) { slog('lingxi local bridge skipped: ' + e.message); }
                    releaseCef(lxRet);
                }
                var isCspHost = parsedProbe && /^https:\/\/(?:lingxi\.wps\.cn|aippt\.wps\.cn)(?:\/|$)/i.test(String(parsedProbe.href || ''));
                if (parsedProbe && isSettingsWhitelistHref(parsedProbe.href) && parsedProbe.settingsUi !== 'loading' && parsedProbe.settingsUi !== 'subframe-skip' && (parsedProbe.settingsUi !== 'mounted' || (isCspHost && parsedProbe.settingsV !== '62'))) {
                    var uiRet = NULL;
                    try {
                        var uiDomCode = isCspHost
                            ? cspSettingsLoader
                            : "(function(){try{var s=document.createElement('script');s.textContent=" + JSON.stringify(settingsLoader) + ";(document.head||document.documentElement).appendChild(s);s.remove();return 'settings-loader-ok'}catch(e){return 'settings-loader-error:'+String(e&&e.message)}})()";
                        var uiOut = Memory.alloc(16);
                        uiOut.writePointer(NULL); uiOut.add(8).writePointer(NULL);
                        var uiOk = evalFn(ctx, makeCefString(uiDomCode), makeCefString('dsh-stage35-settings-loader.js'), 1, uiOut, uiOut.add(8));
                        uiRet = uiOut.readPointer();
                        slog('settings-ui loader eval ok=' + uiOk + ' href=' + parsedProbe.href);
                    } catch (e) { slog('settings-ui loader skipped: ' + e.message); }
                    releaseCef(uiRet);
                }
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
                var nowMs = Date.now();
                if (v8Busy || (v8LastEval && nowMs - v8LastEval < 400)) return;
                if (v8HrefCounts.size >= 512) v8HrefCounts.clear();
                v8Busy = true;
                v8LastEval = nowMs;
                try {
                    var code = "(function(){try{var n=window.Extention&&window.Extention.Network;return JSON.stringify({href:location.origin+location.pathname,network:typeof n,httpRequest:typeof(n&&n.httpRequest),mainMarker:document.documentElement.getAttribute('data-dsh-stage31-main'),wppShim:document.documentElement.getAttribute('data-dsh-wpp-shim'),wppLast:document.documentElement.getAttribute('data-dsh-wpp-last'),pdfShim:document.documentElement.getAttribute('data-dsh-pdf-shim'),pdfLast:document.documentElement.getAttribute('data-dsh-pdf-last'),pdfPriv:document.documentElement.getAttribute('data-dsh-pdf-priv'),etEntShim:document.documentElement.getAttribute('data-dsh-et-ent-shim'),mindmapShim:document.documentElement.getAttribute('data-dsh-mindmap-shim'),settingsUi:document.documentElement.getAttribute('data-dsh-settings-ui'),settingsV:document.documentElement.getAttribute('data-dsh-settings-v'),lxBridge:document.documentElement.getAttribute('data-dsh-lx-bridge'),last:document.documentElement.getAttribute('data-dsh-stage31-last'),request:document.documentElement.getAttribute('data-dsh-stage31-request'),diag:!!document.getElementById('dsh-stage31-diag')})}catch(e){return JSON.stringify({error:String(e&&e.message)})}})()";
                    var mainProbe = SHIM_ENABLED ? mainShim : null;
                    var r = evalCurrent(code, mainProbe);
                    if (r.result && r.result !== lastV8Result) { lastV8Result = r.result; slog('V8 probe ' + clean(r.result)); }
                    else { slog('V8 probe no result: ok=' + r.ok + ' error=' + (r.error || '') + ' exception=' + (r.exception || '')); }
                    if (!SHIM_ENABLED) slog('shim DISABLED by runner flag (dual-path attribution run): read-only probe only');
                } catch (e) { slog('V8 probe error: ' + e.message); }
                v8Busy = false;
            }
        });
        slog('hooked libcef!cef_v8value_create_string for same-thread read-only V8 eval');
    } catch (e) { slog('V8 hook skipped: ' + e.message); }
})();
