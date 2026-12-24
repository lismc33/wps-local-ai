// wps_ai_hook.js — WPS AI 换脑 Hook（stage23 版，已废弃：sret 误判，见第十六章）
// 正式常驻脚本 = hook\\stage24_rewrite.js（由 wps_ai_hook.py 加载）；P0/P1/P2 三层均在该文件，勿再加载本文件。
//
// 换脑两层改写（stage23 实测有效）：
//  P0 ksolite!KDomainMgr::getDomainUrl —— service 白名单 ('aiapichatserver','aiapichatserverv5')
//     onLeave 将 sret QString 的 d 指针替换为预构造 QArrayData（ref=-1 静态串，Qt 不 free）。
//  P1 kbasewebapi+0x442f0（Util.getDomainUrl handler）—— retVal 内 QString 整串白名单
//     （=== 官方 AI 域名）才替换。禁止原地改写共享块（0xc0000409 教训）。
//  其它 service / 解析失败 / 异常 → 原样透传（天然回退官方云）。
//  所有地址运行时按模块基址+导出名/RVA 解析，无硬编码绝对地址。
//
// kso_qt QString 布局（stage23_layout.log 实测）：
//   QString={QArrayData* d, ...}; size=[d+4]; data=d+[d+0x10]; UTF-16LE
//   QArrayData: ref@+0(-1=静态), size@+4, alloc@+8, flags@+0xC, offset@+0x10=0x18
'use strict';

function log(m) { send({ type: 'log', msg: String(m) }); }

var GATEWAY = 'http://127.0.0.1:8788';
var REWRITE_SERVICES = { 'aiapichatserver': 1, 'aiapichatserverv5': 1 };
var OFFICIAL_URLS = {
    'https://copilot-api.wps.cn': 1,
    'https://personal-aibus.wps.cn': 1,
    'https://copilot-api-b.wps.cn': 1
};

function buildQString(utf16str) {
    var n = utf16str.length;
    var buf = Memory.alloc(0x18 + n * 2 + 2);
    buf.writeS32(-1, 0);          // ref=-1: 静态串（Qt 析构不 free，避免堆破坏）
    buf.writeS32(n, 4);           // size
    buf.writeS32(n + 1, 8);       // alloc
    buf.writeS32(0, 0xC);         // flags
    buf.writeS32(0x18, 0x10);     // offset
    for (var i = 0; i < n; i++) buf.add(0x18 + i * 2).writeU16(utf16str.charCodeAt(i));
    buf.add(0x18 + n * 2).writeU16(0);
    return buf;
}

var patched = {};
function gwQString() {
    if (!patched.gw) patched.gw = buildQString(GATEWAY);
    return patched.gw;
}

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

var hitCount = 0;
var KS = null, KB = null;
try { KS = Process.getModuleByName('ksolite.dll'); } catch (e) {}
try { KB = Process.getModuleByName('kbasewebapi.dll'); } catch (e) {}

if (!KB) {
    log('no kbasewebapi.dll in this process — idle');
} else {
    log('kbasewebapi base=' + KB.base);

    // ---- P0: KDomainMgr::getDomainUrl ----
    if (KS) {
        try {
            var gd = KS.getExportByName('?getDomainUrl@KDomainMgr@@QEBA?AVQString@kso_qt@@AEBV23@@Z');
            Interceptor.attach(gd, {
                onEnter: function (a) { this.sret = a[0]; this.svc = readQStr(a[2]); },
                onLeave: function () {
                    try {
                        if (this.svc && REWRITE_SERVICES[this.svc]) {
                            this.sret.writePointer(gwQString());
                            hitCount++;
                            if (hitCount <= 20) log('[REWRITE] ' + this.svc + ' -> ' + GATEWAY + ' (hit ' + hitCount + ')');
                        } else if (this.svc && this.svc.indexOf('ai') === 0 && hitCount < 6) {
                            log('[KDomainMgr] ' + this.svc + ' -> ' + readQStr(this.sret));
                        }
                    } catch (e) { log('rewrite err: ' + e.message); }
                }
            });
            log('hooked KDomainMgr::getDomainUrl (P0 rewrite active)');
        } catch (e) { log('hook KDM fail: ' + e.message); }
    } else {
        log('no ksolite.dll — P0 unavailable');
    }

    // ---- P1: kbasewebapi+0x442f0 retVal（严格整串白名单）----
    try {
        Interceptor.attach(KB.base.add(0x442f0), {
            onEnter: function (a) { this.retVal = a[1]; },
            onLeave: function () {
                try {
                    var d = this.retVal.readPointer();
                    if (d.isNull()) return;
                    var s = readQStr(this.retVal);
                    if (!s || !OFFICIAL_URLS[s]) return;
                    this.retVal.writePointer(buildQString(GATEWAY));
                    hitCount++;
                    if (hitCount <= 40) log('[0x442f0 REWRITE] ' + s + ' -> ' + GATEWAY);
                } catch (e) { log('442f0 err: ' + e.message); }
            }
        });
        log('hooked kbasewebapi+0x442f0 (P1 retVal swap, strict)');
    } catch (e) { log('hook 0x442f0 fail: ' + e.message); }

    // ---- 可观测性：regJSApis 计数 ----
    try {
        Interceptor.attach(KB.getExportByName('regJSApis'), {
            onEnter: function () { log('[regJSApis] called'); }
        });
    } catch (e) {}
}

send({ type: 'ready', pid: Process.id, gateway: GATEWAY });
