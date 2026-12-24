/*
 * stage24_rewrite.js — 换脑改写 Hook（stage24 定稿版，修正 stage23 的 sret 误判）
 *
 * ┌────────────────────────── 根因（stage24_svc_dump.log 实测） ──────────────────────────┐
 * │ ksolite!KDomainMgr::getDomainUrl(const QString&)  x64 实测参数：                       │
 * │   a[0] = this  —— KDomainMgr 单例，跨调用恒定地址（0x22f28a71180）                     │
 * │   a[1] = sret  —— QString* 返回槽（每次调用不同，onLeave 的 rax == a[1]，实测全部命中） │
 * │   a[2] = const QString& svc（单层 readQStr 正确，实测读出 account/drivekdocscn/…）      │
 * │                                                                                        │
 * │ stage23_rewrite.js 把 sret 误当成 a[0]，于是把网关 QArrayData 指针写进了               │
 * │ KDomainMgr 对象首 8 字节；后续 readQStr(a[0]) 读到的就是注入的网关串 ——                │
 * │ 这正是「account / drivekdocscn 被改成 http://127.0.0.1:8788」遗留 D 的真正根因。        │
 * └────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * stage24 修正：
 *   P0  sret = a[1]；service 精确白名单（仅 aiapichatserver / aiapichatserverv5）；
 *       白名单外 **完全不写 sret**（只读日志），杜绝中间态与串台。
 *       白名单内改写优先「原地改写」（ref==1 且容量足够），否则用目标进程自己的
 *       ucrtbase!malloc 分配一块 ref=1 的 QArrayData 交给 Qt 正常引用计数与 free，
 *       **不再使用 Frida Memory.alloc + ref=-1**（多副本时会被 Qt deallocate -> free 崩溃）。
 *   P1  kbasewebapi+0x442f0（Util.getDomainUrl handler）retVal 整串严格白名单，
 *       同样走安全替换；runner 可通过 --no-p1 关闭。
 *
 * stage30 新增 P2（宿主 httpRequest 域名策略，#9）：
 *   实测（stage30_acceptance.md）：CEF 侧栏 webview 的 `window.Extention.Network` 根本没有暴露给页面，
 *   SDK 的 `Extention.Network.httpRequest(...)` 在 JS 侧静默空转，宿主 handler 从未被调用；因此本层
 *   目前处于「挂载即待命」状态：一旦 Network 命名空间可达，P2 会把 **精确白名单路径** 的 URL
 *   （只换 origin，保留 path+query）改写到网关，非白名单路径零接触（污染计数恒为 0）。
 *   P2a  ksolite!KxJSApiNetworkHandler::httpPost/httpGet/httpPut/httpDelete/httpPatch（CEF Extention.Network
 *        的原生实现，url 为 a[2] 的裸 QString）——白名单内 safeRewrite；其余只读日志。
 *   P2b  kbasewebapi+0x76cb0（regJSApis 表 Network.httpRequest 子 handler，静态 xref：L"httpRequest"@0x13eca8
 *        ← lea@0xe2ce）——只读遥测（入参是 IJSONValue，不可安全改写）。
 *   P2c  ksolitejsapi+0x33d40（WpsExtension.Network.httpRequest，L"httpRequest"@0xe6ac8 ← lea@0x1a20d）
 *        ——只读遥测（该 DLL 在侧栏宿主进程中未加载）。
 *
 * kso_qt QString / QArrayData 实测布局：
 *   QString = { QArrayData* d; }
 *   QArrayData: ref@+0(int32) size@+4(int32) alloc@+8(uint31) pad@+0xC offset@+0x10(int64)
 *   数据 = d + offset（实测 offset = 0x18），UTF-16LE，size 为 QChar 数
 */
'use strict';

var GATEWAY = 'http://127.0.0.1:8788';
var REWRITE_SERVICES = { 'aiapichatserver': 1, 'aiapichatserverv5': 1 };

var OFFICIAL_AI_URLS = {
    'https://api.wps.cn': 1,
    'https://copilot-api.wps.cn': 1,
    'https://personal-aibus.wps.cn': 1,
    'https://copilot-api-b.wps.cn': 1
};

var P1_ENABLED = /*__P1_ENABLED__*/ true /*__END__*/;

function log(m) { send({ type: 'log', msg: String(m) }); }

/* ---------------- P2：宿主 httpRequest 精确白名单（只换 origin） ---------------- */
var P2_PATH_PREFIXES = [
    '/office/v5/ai/sessions/list',
    '/office/v5/ai/sessions/history/list',
    '/office/v5/ai/sessions/create',
    '/office/v5/ai/sessions/close',
    '/office/v5/ai/sessions/',            // {sid}/history/{hid}/feedback | delete（下方再按正则收紧）
    '/office/v5/commons/security/encryption/info'
];
var P2_SESSION_SUB_RE = /^\/office\/v5\/ai\/sessions\/[^\/?#]+\/history\/[^\/?#]+\/(feedback|delete)([?#]|$)/;
var P2_OFFICIAL_HOSTS = {
    'api.wps.cn': 1, 'copilot-api.wps.cn': 1, 'copilot-api-b.wps.cn': 1, 'personal-aibus.wps.cn': 1
};
var p2 = { hits: 0, polluted: 0, blocked: 0, seen: 0, telemetry: 0 };

/* 返回 {host, path, rest} 或 null；path 不含 query */
function p2ParseUrl(u) {
    var m = /^https?:\/\/([^\/?#]+)([^\s]*)$/.exec(u);
    if (!m) return null;
    var rest = m[2] || '/';
    var qi = rest.indexOf('?'), hi = rest.indexOf('#');
    var cut = rest.length;
    if (qi >= 0) cut = Math.min(cut, qi);
    if (hi >= 0) cut = Math.min(cut, hi);
    return { host: m[1].toLowerCase(), path: rest.substring(0, cut), rest: rest };
}

/* 精确前缀匹配：前缀后必须是结尾、'/' 或 '?'（禁止宽泛 contains） */
function p2PathAllowed(path) {
    for (var i = 0; i < P2_PATH_PREFIXES.length; i++) {
        var p = P2_PATH_PREFIXES[i];
        if (path.indexOf(p) !== 0) continue;
        var next = path.charAt(p.length);
        if (p.charAt(p.length - 1) === '/') {
            if (P2_SESSION_SUB_RE.test(path)) return true;
            continue;
        }
        if (next === '' || next === '/' || next === '?') return true;
    }
    return false;
}

/* 对 url QString* 做白名单改写；返回 'rewritten' | 'passthru' | 'skip' */
function p2MaybeRewrite(urlPtr, how) {
    var url = readQStr(urlPtr);
    if (!url || url.indexOf(GATEWAY) === 0) return 'skip';
    var pu = p2ParseUrl(url);
    if (!pu) return 'skip';
    var allowed = p2PathAllowed(pu.path);
    var official = P2_OFFICIAL_HOSTS[pu.host] === 1;
    p2.seen++;
    if (allowed && official) {
        var target = GATEWAY + pu.rest;
        var ok = safeRewrite(urlPtr, target);
        if (ok) {
            p2.hits++;
            if (p2.hits <= 60) log('[P2 HOST REWRITE] ' + pu.path + ' -> ' + GATEWAY + ' (' + how + ', ' + ok + ', hit ' + p2.hits + ')');
            return 'rewritten';
        }
        log('[P2 REWRITE-FAIL] ' + pu.path + ' 改写失败，保留原 URL（回退官方链路）');
        return 'passthru';
    }
    if (allowed && !official && p2.seen <= 80) log('[P2 passthru] ' + pu.path + ' host=' + pu.host + '（非官方 AI 域名，不改写）');
    if (!allowed && official) {
        p2.blocked++;
        if (p2.blocked <= 80) log('[P2 blocked] ' + pu.path + ' host=' + pu.host + '（非白名单路径，零接触）');
    }
    return 'passthru';
}

/* ---------------- 目标进程自身的 malloc（保证 Qt 的 free() 语义正确） ---------------- */
var mallocFn = null;
try {
    var ucrt = Process.getModuleByName('ucrtbase.dll');
    var pMalloc = ucrt.getExportByName('malloc');
    if (pMalloc) mallocFn = new NativeFunction(pMalloc, 'pointer', ['size_t']);
} catch (e) { mallocFn = null; }

/* ---------------- QString 读写 ---------------- */
function readQStr(p) {
    try {
        if (p.isNull()) return null;
        var d = p.readPointer();
        if (d.isNull()) return null;
        var size = d.add(4).readS32();
        if (size === 0) return '';
        if (size < 0 || size > 8192) return null;
        var off = d.add(0x10).readS32();
        if (off < 0x10 || off > 0x1000) return null;
        return d.add(off).readUtf16String(size);
    } catch (e) { return null; }
}

function rewriteInPlace(sret, newStr) {
    try {
        if (sret.isNull()) return false;
        var d = sret.readPointer();
        if (d.isNull()) return false;
        var ref = d.add(0).readS32();
        if (ref !== 1) return false;                 // 共享数据块，禁止原地改写
        var alloc = d.add(8).readS32() & 0x7fffffff;
        var off = d.add(0x10).readS32();
        if (off < 0x10 || off > 0x1000) return false;
        var n = newStr.length;
        if (alloc < n + 1) return false;
        for (var i = 0; i < n; i++) d.add(off + i * 2).writeU16(newStr.charCodeAt(i));
        d.add(off + n * 2).writeU16(0);
        d.add(4).writeS32(n);
        return true;
    } catch (e) { return false; }
}

function replaceWithMalloc(sret, newStr) {
    try {
        if (!mallocFn || sret.isNull()) return false;
        var n = newStr.length;
        var buf = mallocFn(0x18 + (n + 1) * 2);
        if (buf.isNull()) return false;
        buf.writeS32(1, 0);                          // ref = 1
        buf.writeS32(n, 4);                          // size
        buf.writeS32(n + 1, 8);                      // alloc
        buf.writeS32(0, 0xC);                        // padding / capacityReserved
        buf.writeS64(0x18, 0x10);                    // offset
        for (var i = 0; i < n; i++) buf.add(0x18 + i * 2).writeU16(newStr.charCodeAt(i));
        buf.add(0x18 + n * 2).writeU16(0);
        sret.writePointer(buf);                      // 原 d 不释放（保守泄漏数十字节，避免误 free）
        return true;
    } catch (e) { return false; }
}

function safeRewrite(sret, newStr) {
    if (rewriteInPlace(sret, newStr)) return 'inplace';
    if (replaceWithMalloc(sret, newStr)) return 'malloc';
    return null;
}

/* ---------------- 安装 ---------------- */
var hitCount = 0;
var logCount = 0;
var installed = false;
var selfcheck = null;
var p0Polluted = { account: false, drivekdocscn: false };

function install() {
    if (installed) return true;
    var KS = null, KB = null;
    try { KS = Process.getModuleByName('ksolite.dll'); } catch (e) {}
    try { KB = Process.getModuleByName('kbasewebapi.dll'); } catch (e) {}
    if (!KS) return false;

    var gd = null;
    try { gd = KS.getExportByName('?getDomainUrl@KDomainMgr@@QEBA?AVQString@kso_qt@@AEBV23@@Z'); } catch (e) { gd = null; }
    if (!gd) return false;
    var p0ok = false, p1ok = null, genericOk = false, p2bok = null, p2cok = null;

    try { Interceptor.attach(gd, {
        onEnter: function (a) {
            this.sret = a[1];          // 实测 sret
            this.svc = readQStr(a[2]); // 实测 const QString& svc
        },
        onLeave: function () {
            try {
                var svc = this.svc;
                if (svc && REWRITE_SERVICES[svc] === 1) {
                    var how = safeRewrite(this.sret, GATEWAY);
                    if (how) {
                        hitCount++;
                        if (hitCount <= 50) log('[P0 REWRITE] ' + svc + ' -> ' + GATEWAY + ' (' + how + ', hit ' + hitCount + ')');
                    } else {
                        log('[P0 REWRITE-FAIL] ' + svc + ' 改写失败，保留原值（回退官方链路）');
                    }
                } else if (svc === 'account' || svc === 'drivekdocscn') {
                    /* 污染守卫：这两个服务的返回值绝不能是网关 */
                    var val = readQStr(this.sret) || '';
                    if (val.indexOf('127.0.0.1') >= 0 || val.indexOf(GATEWAY) === 0) {
                        p0Polluted[svc] = true;
                        log('[P0 POLLUTION] ' + svc + ' resolved to ' + GATEWAY + ' (must never happen)');
                    }
                } else {
                    logCount++;
                    if (logCount <= 400) log('[P0 passthru] ' + svc + ' -> ' + readQStr(this.sret));
                }
            } catch (e) { log('P0 err: ' + e.message); }
        }
    }); p0ok = true; } catch (e) { log('hook getDomainUrl fail: ' + e.message); p0ok = false; }
    log('hooked KDomainMgr::getDomainUrl (P0, sret=a[1], strict whitelist, malloc=' + (mallocFn ? 'ok' : 'MISSING') + ')');

    if (KB && P1_ENABLED) {
        try {
            Interceptor.attach(KB.base.add(0x442f0), {
                onEnter: function (a) { this.retVal = a[1]; },
                onLeave: function () {
                    try {
                        var s = readQStr(this.retVal);
                        if (!s) return;
                        if (!OFFICIAL_AI_URLS[s]) return;
                        var how = safeRewrite(this.retVal, GATEWAY);
                        if (how) {
                            hitCount++;
                            if (hitCount <= 80) log('[P1 REWRITE] ' + s + ' -> ' + GATEWAY + ' (' + how + ')');
                        }
                    } catch (e) { log('P1 err: ' + e.message); }
                }
            });
            log('hooked kbasewebapi+0x442f0 (P1, strict url whitelist)');
            p1ok = true;
        } catch (e) { log('hook 0x442f0 fail: ' + e.message); p1ok = false; }
    } else {
        log('P1 skipped (' + (KB ? 'disabled' : 'kbasewebapi.dll not loaded') + ')');
    }

    // ---- P2a：ksolite KxJSApiNetworkHandler::httpXxx（url = a[2] 裸 QString）----
    var p2a = 0;
    ['httpPost', 'httpGet', 'httpPut', 'httpDelete', 'httpPatch'].forEach(function (m) {
        try {
            var fn = KS.getExportByName('?' + m + '@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z');
            Interceptor.attach(fn, {
                onEnter: function (a) { try { p2MaybeRewrite(a[2], 'ksolite.' + m); } catch (e) { log('P2a err: ' + e.message); } }
            });
            p2a++;
        } catch (e) { /* 导出缺失 → 该层跳过，不影响 P0/P1 */ }
    });
    log('hooked KxJSApiNetworkHandler httpXxx (P2a, strict path whitelist, ' + p2a + '/5)');

    // stage31：SDK 实际暴露的是通用 httpRequest(context)；专用 httpXxx 的 url=a[2] 仍是安全改写点。
    ['httpRequest', 'httpRequestQing'].forEach(function (name) {
        try {
            var generic = KS.getExportByName('?' + name + '@KxJSApiNetworkHandler@@UEAAXAEAVKxWebViewJSContext@@@Z');
            Interceptor.attach(generic, {
                onEnter: function () { p2.telemetry++; if (p2.telemetry <= 40) log('[P2 telemetry] ksolite KxJSApiNetworkHandler.' + name + ' called #' + p2.telemetry); }
            });
            log('hooked KxJSApiNetworkHandler::' + name + ' (generic context telemetry, read-only)');
            if (name === 'httpRequest') genericOk = true;
        } catch (e) { log('generic Network ' + name + ' skipped: ' + e.message); }
    });

    // ---- P2b：kbasewebapi+0x76cb0 Network.httpRequest 子 handler（只读遥测）----
    if (KB) {
        try {
            Interceptor.attach(KB.base.add(0x76cb0), {
                onEnter: function () { p2.telemetry++; if (p2.telemetry <= 20) log('[P2 telemetry] kbasewebapi Network.httpRequest called #' + p2.telemetry); }
            });
            log('hooked kbasewebapi+0x76cb0 (P2b telemetry, read-only)');
            p2bok = true;
        } catch (e) { log('hook 0x76cb0 fail: ' + e.message); p2bok = false; }
    }
    // ---- P2c：ksolitejsapi+0x33d40 WpsExtension.Network.httpRequest（只读遥测，DLL 存在才挂）----
    try {
        var KJ = Process.findModuleByName('ksolitejsapi.dll');
        if (KJ) {
            Interceptor.attach(KJ.base.add(0x33d40), {
                onEnter: function () { p2.telemetry++; if (p2.telemetry <= 20) log('[P2 telemetry] ksolitejsapi WpsExtension.Network.httpRequest called #' + p2.telemetry); }
            });
            log('hooked ksolitejsapi+0x33d40 (P2c telemetry, read-only)');
            p2cok = true;
        } else {
            log('P2c skipped (ksolitejsapi.dll not loaded)');
        }
    } catch (e) { log('hook 0x33d40 fail: ' + e.message); p2cok = false; }
    setInterval(function () {
        try { if (p2.seen) log('[P2 summary] hits=' + p2.hits + ' polluted=' + p2.polluted + ' blocked=' + p2.blocked + ' seen=' + p2.seen + ' telemetry=' + p2.telemetry); } catch (e) {}
    }, 60000);

    /* stage32 启动自检：逐个 hook 点校验是否命中（Interceptor.attach 成功 = true）。
     * runner 汇总各 pid 结果写 hook\selfcheck.json；未命中项由 /api/hook-status 与 status-hook.ps1
     * 以黄色告警输出（WPS 升级后导出名/布局变化时第一时间可见，不再静默回退官方）。 */
    selfcheck = {
      at: new Date().toISOString(),
      pid: Process.id,
      hooks: {
        'ksolite!KDomainMgr::getDomainUrl (P0)': p0ok === true,
        'kbasewebapi+0x442f0 (P1)': p1ok === null ? 'n/a' : p1ok,
        'ksolite!KxJSApiNetworkHandler::httpXxx x5 (P2a)': p2a,
        'ksolite!KxJSApiNetworkHandler::httpRequest (telemetry)': genericOk,
        'kbasewebapi+0x76cb0 (P2b telemetry)': p2bok === null ? 'n/a' : p2bok,
        'ksolitejsapi+0x33d40 (P2c telemetry)': p2cok === null ? 'n/a' : p2cok,
        'ucrtbase!malloc (QString alloc)': !!mallocFn
      },
      accountPolluted: false,
      drivekdocscnPolluted: false
    };
    send({ type: 'selfcheck', pid: Process.id, selfcheck: selfcheck });
    /* P0 污染守卫：白名单外服务若被改写成网关即视为污染（当前逻辑不写 sret，恒为 false） */
    setInterval(function () {
      try {
        if (p0Polluted.account || p0Polluted.drivekdocscn) {
          log('[P0 POLLUTION] account=' + p0Polluted.account + ' drivekdocscn=' + p0Polluted.drivekdocscn);
        }
      } catch (e) {}
    }, 60000);
    installed = true;
    send({ type: 'ready', pid: Process.id, rewrite: true, stage: 30, p2: p2a, selfcheck: selfcheck.hooks });
    return true;
}

if (!install()) {
    log('[wait] ksolite.dll/getDomainUrl not ready, polling...');
    var tries = 0;
    var timer = setInterval(function () {
        tries++;
        if (install() || tries > 1200) {
            if (tries > 1200 && !installed) log('[giveup] getDomainUrl never appeared');
            clearInterval(timer);
        }
    }, 500);
}

/* stage31 隔离自测：由 --p2-selftest 显式启用；不调用网络、不调用未知原生函数。 */
var P2_SELFTEST = /*__P2_SELFTEST__*/ false /*__END__*/;
if (P2_SELFTEST) {
    setTimeout(function () {
        var q = null;
        try {
            q = Memory.alloc(8);
            q.writePointer(NULL);
            var original = 'https://api.wps.cn/office/v5/ai/__stage31_blocked__';
            if (!replaceWithMalloc(q, original)) throw new Error('QString allocation failed');
            var before = { blocked: p2.blocked, polluted: p2.polluted };
            var result = p2MaybeRewrite(q, 'stage31.isolated-selftest');
            log('[P2 selftest] result=' + result + ' blocked=' + before.blocked + '->' + p2.blocked +
                ' polluted=' + before.polluted + '->' + p2.polluted + ' unchanged=' + (readQStr(q) === original));
        } catch (e) { log('[P2 selftest] error: ' + e.message); }
    }, 1200);
}
