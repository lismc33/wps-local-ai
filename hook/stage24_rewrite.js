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
 * stage24 / stage45 修正：
 *   P0  sret = a[1]；service 精确白名单：
 *       1) 无条件白名单：aiapichatserver / aiapichatserverv5 -> http://127.0.0.1:8788；
 *       2) stage45 调用方限定白名单（ENT_REWRITE，默认开启，可通过 --no-ent-rewrite / DSH_ENT_REWRITE=0 关闭）：
 *          personalaibus / personalaibuskdocs 仅在 caller == kcopilotentrylite.dll 时改写到网关，
 *          其它调用方原样透传（记 [P0 ent-passthru]），绝不污染 account / drivekdocscn。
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
var SCOPED_REWRITE_SERVICES = { 'personalaibus': 1, 'personalaibuskdocs': 1, 'vas': 1, 'vaf': 1 };
/* stage59：校对插件（kproofreadcmd*.dll 公文/英文校对 /api/v2/proofread/ai/stream、
 * kwpsaiwritingsuggest.dll 基础校对 /office/v5/ai/aigc/text/correct 经 kaichatclient 的
 * personalaibus 域调用）同样限定调用方白名单后改写到网关；account / drivekdocscn 污染守卫不变。
 * stage59-B：vaf（https://vaf.wps.cn/proxy -> /doc-inspect/api/v2/proofread/*）仅对 kproofread*.dll 改写。 */
var SCOPED_REWRITE_CALLERS = { 'kcopilotentrylite.dll': 1, 'kproofreadcmd.dll': 1, 'kproofreadcmdwps.dll': 1, 'kproofreadcmdpdf.dll': 1, 'kproofreadcmdwpp.dll': 1, 'kproofreadcmdet.dll': 1, 'kproofread.dll': 1, 'kwpsaiwritingsuggest.dll': 1 };
var VAF_REWRITE_CALLERS = { 'kproofreadcmd.dll': 1, 'kproofreadcmdwps.dll': 1, 'kproofreadcmdpdf.dll': 1, 'kproofreadcmdwpp.dll': 1, 'kproofreadcmdet.dll': 1, 'kproofread.dll': 1 };
var SCOPED_REWRITE_CALLER = 'kcopilotentrylite.dll';

var OFFICIAL_AI_URLS = {
    'https://api.wps.cn': 1,
    'https://copilot-api.wps.cn': 1,
    'https://personal-aibus.wps.cn': 1,
    'https://copilot-api-b.wps.cn': 1
};

var P1_ENABLED = /*__P1_ENABLED__*/ true /*__END__*/;
var ENT_REWRITE = /*__ENT_REWRITE__*/ true /*__END__*/;

/* stage42 权益前置诊断开关（占位）：runner --ent-diag（或 DSH_ENT_DIAG=1）替换为 true。
 * 为 true 时在 install() 成功、ksolite.dll 就绪后，对 5 个权益相关导出做「只读」
 * Interceptor.attach（onEnter 计数；onLeave 读 retval.toInt32() 记前 20 次；
 * Thread.backtrace 取调用者模块名）。绝不 retval.replace、绝不改参数、不改变 WPS 行为。 */
var ENT_DIAG = /*__ENT_DIAG__*/ false /*__END__*/;
var ENT_DIAG2 = /*__ENT_DIAG2__*/ false /*__END__*/;

var ENT_DIAG_FNS = [
    { short: 'CheckAIPrivilegeForbid', exp: '?CheckAIPrivilegeForbid@KPrivilegeResource@@YA_NAEBV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@@Z', ret: true },
    { short: 'canOpenUnifyVipDlg', exp: '?canOpenUnifyVipDlg@KAccountSdkProxy@kacctoutsdk@@QEAA_NXZ', ret: true },
    { short: 'hasCoworkEntrancePrivilege', exp: '?hasCoworkEntrancePrivilege@KCoworkDockPanelUtil@@YA_NAEBVQString@kso_qt@@@Z', ret: true },
    { short: 'isPrivilegedAccount', exp: '?isPrivilegedAccount@KPluginAuth@@SA_NXZ', ret: true },
    { short: 'isVip@KCloudSvrProxy', exp: '?isVip@KCloudSvrProxy@@UEAA_NW4VipType@1@@Z', ret: false } // 只记计数，不记返回值
];

function installEntDiag(KS) {
    try {
        var diag = { hooks: [] };
        ENT_DIAG_FNS.forEach(function (item) {
            try {
                var addr = KS.getExportByName(item.exp);
                if (!addr) throw new Error('export not found');
                var state = { count: 0, logged: 0 };
                Interceptor.attach(addr, {
                    onEnter: function () {
                        state.count++;
                        this.__entCtx = this.context;
                    },
                    onLeave: function (retval) {
                        if (!item.ret) return;                       // isVip 只记计数
                        if (state.logged >= 20) return;              // 前 20 次
                        state.logged++;
                        var caller = '<unknown>';
                        try {
                            var bt = Thread.backtrace(this.__entCtx, Backtracer.ACCURATE);
                            for (var i = 0; i < bt.length; i++) {
                                var m = Process.findModuleByAddress(bt[i]);
                                if (m) {
                                    caller = m.name + '+0x' + bt[i].sub(m.base).toString(16);
                                    break;
                                }
                            }
                        } catch (e) { caller = '<bt-err>' }
                        var ret;
                        try { ret = retval.toInt32() ? 1 : 0; } catch (e) { ret = '?'; }
                        log('[ENT DIAG] fn=' + item.short + ' ret=' + ret + ' caller=' + caller + ' count=' + state.count);
                    }
                });
                diag.hooks.push(item.short);
                log('[ENT DIAG] attached (read-only) ' + item.short);
            } catch (e) {
                log('[ENT DIAG] attach fail ' + item.short + ': ' + e.message);
            }
        });
        entDiagOk = diag.hooks.length > 0 ? 'diag' : null;
        log('[ENT DIAG] installed, hooked=' + diag.hooks.length + '/5');
    } catch (e) {
        log('[ENT DIAG] install error: ' + e.message);
    }
}

/* stage44 ENT DIAG2：只读原生诊断（getDomainFromUrl / Qt5NetworkKso::post / kcopilotentrylite 导出）。
 * 绝不 retval.replace、绝不改参数、绝不改 URL；全部 try/catch 保护。 */
function fmtEntBt(ctx, maxFrames) {
    try {
        var bt = Thread.backtrace(ctx, Backtracer.ACCURATE);
        var out = [];
        for (var i = 0; i < bt.length && out.length < (maxFrames || 4); i++) {
            var m = Process.findModuleByAddress(bt[i]);
            if (m) out.push(m.name + '+0x' + bt[i].sub(m.base).toString(16));
        }
        return out.length ? out.join(' <- ') : '<unknown>';
    } catch (e) { return '<bt-err>'; }
}

function readQByteArrayLen(p) {
    try {
        if (!p || p.isNull()) return -1;
        var d = p.readPointer();
        if (d.isNull()) return -1;
        var sz = d.add(4).readS32();
        if (sz < 0 || sz > 64 * 1024 * 1024) return -1;
        return sz;
    } catch (e) { return -1; }
}

function readQByteArrayInfo(p, maxBytes) {
    try {
        if (!p || p.isNull()) return { len: -1, hex: '', preview: '' };
        var d = p.readPointer();
        if (d.isNull()) return { len: -1, hex: '', preview: '' };
        var sz = d.add(4).readS32();
        if (sz < 0 || sz > 64 * 1024 * 1024) return { len: -1, hex: '', preview: '' };
        if (sz === 0) return { len: 0, hex: '', preview: '' };
        var off = d.add(0x10).readS32();
        if (off < 0x10 || off > 0x1000) return { len: sz, hex: '<bad-off>', preview: '' };
        var n = Math.min(sz, maxBytes || 80);
        var buf = d.add(off).readByteArray(n);
        if (!buf) return { len: sz, hex: '<unreadable>', preview: '' };
        var u8 = new Uint8Array(buf);
        var hx = [];
        var chars = [];
        for (var i = 0; i < u8.length; i++) {
            hx.push(('0' + u8[i].toString(16)).slice(-2));
            chars.push((u8[i] >= 0x20 && u8[i] < 0x7f) ? String.fromCharCode(u8[i]) : '.');
        }
        return { len: sz, hex: hx.join(''), preview: chars.join('') };
    } catch (e) { return { len: -1, hex: '<err>', preview: '' }; }
}

/* stage52 (任务 A1)：can_use 请求体只读解析辅助（仅 DSH_ENT_DIAG2=1 时随 QtPost 探针启用）。
 * readQByteArrayUtf8：按字节读 QByteArray 前 maxBytes 字节转 latin1 字符串（can_use 白名单字段值均为
 * ASCII；非 ASCII 内容只会出现在未解析 raw 预览中且经 redactEntBody 脱敏）。 */
function readQByteArrayUtf8(p, maxBytes) {
    try {
        if (!p || p.isNull()) return null;
        var d = p.readPointer();
        if (d.isNull()) return null;
        var sz = d.add(4).readS32();
        if (sz < 0 || sz > 64 * 1024 * 1024) return null;
        if (sz === 0) return '';
        var off = d.add(0x10).readS32();
        if (off < 0x10 || off > 0x1000) return null;
        var n = Math.min(sz, maxBytes || 600);
        var buf = d.add(off).readByteArray(n);
        if (!buf) return null;
        var u8 = new Uint8Array(buf);
        var s = '';
        for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
        return s;
    } catch (e) { return null; }
}

/* 只提取白名单安全字段（intention_code/csource/ai_theme/ai_type/comp/entryId/position/
 * product_name/privilegeId/mode/is_post_auth_client）；每个值截断 120 字符。
 * 未解析成功时只保留经 redactEntBody 脱敏的前 600 字节预览。 */
function parseCanUseFieldsSafe(raw, maxLen) {
    var out = { parsed: false, fields: null, raw: '' };
    if (!raw || typeof raw !== 'string') return out;
    var text = String(raw).slice(0, maxLen || 600);
    var obj = null;
    try {
        var start = text.indexOf('{');
        var end = text.lastIndexOf('}');
        if (start >= 0 && end > start) obj = JSON.parse(text.slice(start, end + 1));
        else obj = JSON.parse(text);
    } catch (e) { obj = null; }
    if (!obj) {
        /* 截断修复（stage52 A2 实测：bodyLen=737 > 600 截断导致 JSON 未闭合）：去尾部悬空逗号/空白
         * 后按未闭合 '{' 数补齐 '}' 重试；仍失败则保持 unparsed 路径（脱敏 raw 预览）。 */
        try {
            var start2 = text.indexOf('{');
            if (start2 >= 0) {
                var opens = 0, closes = 0;
                for (var ci = start2; ci < text.length; ci++) {
                    if (text.charAt(ci) === '{') opens++;
                    else if (text.charAt(ci) === '}') closes++;
                }
                if (opens > closes) {
                    var frag = text.slice(start2).replace(/[\s,]+$/, '');
                    obj = JSON.parse(frag + Array(opens - closes + 1).join('}'));
                }
            }
        } catch (e2) { obj = null; }
    }
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        var keys = ['intention_code', 'csource', 'ai_theme', 'ai_type', 'comp', 'entryId', 'position',
            'product_name', 'privilegeId', 'mode', 'is_post_auth_client'];
        var fields = {};
        var hit = 0;
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== null && obj[k] !== undefined) {
                var v = obj[k];
                var t = (typeof v === 'object') ? JSON.stringify(v) : String(v);
                fields[k] = t.slice(0, 120);
                hit++;
            }
        }
        if (hit > 0) {
            out.parsed = true;
            out.fields = fields;
            out.raw = redactEntBody(text);
            return out;
        }
    }
    out.raw = redactEntBody(text);
    return out;
}

/* 脱敏：绝不记录 cookie/token/device_id/hdid/request-id/wps_sid/authorization 等值 */
function redactEntBody(text) {
    var s = String(text || '');
    s = s.replace(/("(?:cookie|token|device_id|hdid|request-id|requestid|wps_sid|authorization|secret|api_key|password)"\s*:\s*")[^"]*(")/gi, '$1***$2');
    s = s.replace(/((?:cookie|token|device_id|hdid|request-id|requestid|wps_sid|authorization|secret|api_key|password)\s*=\s*)[^&;\s"]+/gi, '$1***');
    return s.replace(/[\r\n\t]/g, ' ');
}

function findExportByNameOrSubstr(mod, exactName, substr) {
    try {
        var addr = mod.findExportByName(exactName);
        if (addr) return addr;
    } catch (e) {}
    try {
        var exps = mod.enumerateExports();
        for (var i = 0; i < exps.length; i++) {
            if (exps[i].name && exps[i].name.indexOf(substr) >= 0) return exps[i].address;
        }
    } catch (e) {}
    return null;
}

function hexPreview(p, n) {
    try {
        if (!p || p.isNull()) return '<null>';
        var buf = p.readByteArray(n || 64);
        if (!buf) return '<unreadable>';
        var u8 = new Uint8Array(buf);
        var s = [];
        for (var i = 0; i < u8.length; i++) s.push(('0' + u8[i].toString(16)).slice(-2));
        return s.join('');
    } catch (e) { return '<err:' + e.message + '>'; }
}

var _entDiag2Done = { gdUrl: false, qtPost: false, qtCreateReq: false, copilot: false, aesCbc: false, canUseBody: false, kxLog: false, kxErr: false, kxWarn: false, kxShell: false, kxShellErr: false, ketaicf: false };

function installEntDiag2(KS) {
    var hookedCount = 0;
    try {
        // 2a. ksolite!getDomainFromUrl (free fn returning QString: sret=a[0], in=a[1])
        if (!_entDiag2Done.gdUrl && KS) {
            try {
                var gdUrlAddr = KS.findExportByName('?getDomainFromUrl@ksolite@@YA?AVQString@kso_qt@@AEBV23@@Z');
                if (gdUrlAddr) {
                    var gdState = { count: 0, logged: 0 };
                    Interceptor.attach(gdUrlAddr, {
                        onEnter: function (a) {
                            this.__sret = a[0];
                            this.__arg = readQStr(a[1]);
                        },
                        onLeave: function () {
                            try {
                                gdState.count++;
                                if (gdState.logged < 30) {
                                    gdState.logged++;
                                    log('[ENT DIAG2] getDomainFromUrl in=' + JSON.stringify(this.__arg) + ' out=' + JSON.stringify(readQStr(this.__sret)) + ' count=' + gdState.count);
                                }
                            } catch (e) {}
                        }
                    });
                    _entDiag2Done.gdUrl = true;
                    hookedCount++;
                    log('[ENT DIAG2] attached (read-only) ksolite!getDomainFromUrl');
                }
            } catch (e) { log('[ENT DIAG2] getDomainFromUrl attach fail: ' + e.message); }
        }

        // 2b. Qt5NetworkKso.dll!QNetworkAccessManager::post + createRequest (stage47: GET/POST/PUT/DELETE/CUSTOM)
        if (!_entDiag2Done.qtPost || !_entDiag2Done.qtCreateReq) {
            try {
                var qtNet = Process.findModuleByName('Qt5NetworkKso.dll');
                if (qtNet) {
                    var reqUrlAddr = qtNet.findExportByName('?url@QNetworkRequest@kso_qt@@QEBA?AVQUrl@2@XZ');
                    var qtCore = Process.findModuleByName('Qt5CoreKso.dll');
                    var toStrAddr = qtCore ? qtCore.findExportByName('?toString@QUrl@kso_qt@@QEBA?AVQString@2@V?$QUrlTwoFlags@W4UrlFormattingOption@QUrl@kso_qt@@W4ComponentFormattingOption@23@@2@@Z') : null;
                    var dtorQUrlAddr = qtCore ? qtCore.findExportByName('??1QUrl@kso_qt@@QEAA@XZ') : null;
                    var dtorQStrAddr = qtCore ? qtCore.findExportByName('??1QString@kso_qt@@QEAA@XZ') : null;
                    var fnReqUrl = reqUrlAddr ? new NativeFunction(reqUrlAddr, 'pointer', ['pointer', 'pointer']) : null;
                    var fnToStr = toStrAddr ? new NativeFunction(toStrAddr, 'pointer', ['pointer', 'pointer', 'int']) : null;
                    var fnDtorQUrl = dtorQUrlAddr ? new NativeFunction(dtorQUrlAddr, 'void', ['pointer']) : null;
                    var fnDtorQStr = dtorQStrAddr ? new NativeFunction(dtorQStrAddr, 'void', ['pointer']) : null;

                    var readReqUrlSafe = function (reqPtr) {
                        if (!fnReqUrl || !fnToStr || !reqPtr || reqPtr.isNull()) return null;
                        var qurlBuf = Memory.alloc(16);
                        var qstrBuf = Memory.alloc(16);
                        qurlBuf.writeU64(0); qurlBuf.add(8).writeU64(0);
                        qstrBuf.writeU64(0); qstrBuf.add(8).writeU64(0);
                        fnReqUrl(reqPtr, qurlBuf);
                        fnToStr(qurlBuf, qstrBuf, 0);
                        var s = readQStr(qstrBuf);
                        if (fnDtorQStr) fnDtorQStr(qstrBuf);
                        if (fnDtorQUrl) fnDtorQUrl(qurlBuf);
                        return s;
                    };

                    if (!_entDiag2Done.qtPost) {
                        var postAddr = qtNet.findExportByName('?post@QNetworkAccessManager@kso_qt@@QEAAPEAVQNetworkReply@2@AEBVQNetworkRequest@2@AEBVQByteArray@2@@Z');
                        if (postAddr) {
                    var qtState = { total: 0, logged: 0, urlFailed: false, canUseBodyLogged: 0, canUseBodyFailed: false };
                            Interceptor.attach(postAddr, {
                                onEnter: function (a) {
                                    try {
                                        qtState.total++;
                                        var reqPtr = a[1];
                                        var bodyLen = readQByteArrayLen(a[2]);
                                        var urlStr = null;
                                        if (!qtState.urlFailed) {
                                            try {
                                                urlStr = readReqUrlSafe(reqPtr);
                                            } catch (ue) {
                                                qtState.urlFailed = true;
                                                if (qtState.logged < 60) {
                                                    qtState.logged++;
                                                    log('[ENT DIAG2] QtPost url-read fallback err=' + ue.message + ' bodyLen=' + bodyLen + ' req64=' + hexPreview(reqPtr, 64) + ' bt=' + fmtEntBt(this.context, 5));
                                                }
                                                return;
                                            }
                                        }
                                        if (urlStr !== null) {
                                            if (urlStr.indexOf('/privilege_auth/') >= 0 || urlStr.indexOf('/can_use') >= 0 || urlStr.indexOf('/vas_user_credit/') >= 0 || urlStr.indexOf('127.0.0.1') >= 0) {
                                                if (qtState.logged < 60) {
                                                    qtState.logged++;
                                                    var safeUrl = urlStr.replace(/\?.*$/, '');
                                                    log('[ENT DIAG2] QtPost url=' + safeUrl + ' bodyLen=' + bodyLen + ' total=' + qtState.total + ' caller=' + fmtEntBt(this.context, 5));
                                                }
                                                /* stage52 A1：can_use 请求体只读字段解析（不改任何参数/返回值；
                                                 * 仅白名单安全字段 + 脱敏预览，最多记 12 次）。 */
                                                if (urlStr.indexOf('/privilege_auth/v2/can_use') >= 0 && qtState.canUseBodyLogged < 12 && !qtState.canUseBodyFailed) {
                                                    var cuRaw = null;
                                                    try { cuRaw = readQByteArrayUtf8(a[2], 600); } catch (cuErr) { cuRaw = null; }
                                                    if (cuRaw === null) {
                                                        qtState.canUseBodyFailed = true;
                                                        log('[ENT DIAG2] QtCanUse body read failed (unreadable QByteArray) bodyLen=' + bodyLen);
                                                    } else {
                                                        qtState.canUseBodyLogged++;
                                                        _entDiag2Done.canUseBody = true;
                                                        var cuInfo = parseCanUseFieldsSafe(cuRaw, 600);
                                                        var cuUrlHost = '';
                                                        try {
                                                            var cuM = /^https?:\/\/([^\/?#]+)/.exec(urlStr);
                                                            if (cuM) cuUrlHost = cuM[1];
                                                        } catch (cuHerr) {}
                                                        if (cuInfo.parsed) {
                                                            var cuParts = [];
                                                            for (var cuK in cuInfo.fields) {
                                                                if (Object.prototype.hasOwnProperty.call(cuInfo.fields, cuK)) {
                                                                    cuParts.push(cuK + '=' + cuInfo.fields[cuK]);
                                                                }
                                                            }
                                                            log('[ENT DIAG2] QtCanUse body host=' + cuUrlHost + ' bodyLen=' + bodyLen +
                                                                ' fields ' + (cuParts.length ? cuParts.join(' ') : '(no whitelisted fields)') +
                                                                ' raw600=' + JSON.stringify(cuInfo.raw) + ' caller=' + fmtEntBt(this.context, 3));
                                                        } else {
                                                            log('[ENT DIAG2] QtCanUse body host=' + cuUrlHost + ' bodyLen=' + bodyLen +
                                                                ' unparsed raw600=' + JSON.stringify(cuInfo.raw) + ' caller=' + fmtEntBt(this.context, 3));
                                                        }
                                                    }
                                                }
                                            } else if (qtState.total <= 5 && qtState.logged < 60) {
                                                qtState.logged++;
                                                var hostOnly = urlStr.replace(/\?.*$/, '').slice(0, 120);
                                                log('[ENT DIAG2] QtPost other=' + hostOnly + ' bodyLen=' + bodyLen + ' total=' + qtState.total);
                                            }
                                        } else if (qtState.logged < 60) {
                                            qtState.logged++;
                                            log('[ENT DIAG2] QtPost raw bodyLen=' + bodyLen + ' total=' + qtState.total + ' req64=' + hexPreview(reqPtr, 64) + ' caller=' + fmtEntBt(this.context, 5));
                                        }
                                    } catch (e) {}
                                }
                            });
                            _entDiag2Done.qtPost = true;
                            hookedCount++;
                            log('[ENT DIAG2] attached (read-only) Qt5NetworkKso!QNetworkAccessManager::post urlHelper=' + (!!(fnReqUrl && fnToStr)));
                        }
                    }

                    if (!_entDiag2Done.qtCreateReq) {
                        var crAddr = qtNet.findExportByName('?createRequest@QNetworkAccessManager@kso_qt@@MEAAPEAVQNetworkReply@2@W4Operation@12@AEBVQNetworkRequest@2@PEAVQIODevice@2@@Z');
                        if (crAddr) {
                            var opNames = { 1: 'HEAD', 2: 'GET', 3: 'PUT', 4: 'POST', 5: 'DELETE', 6: 'CUSTOM' };
                            var crState = { total: 0, logged: 0, urlFailed: false };
                            Interceptor.attach(crAddr, {
                                onEnter: function (a) {
                                    try {
                                        crState.total++;
                                        var op = a[1].toInt32();
                                        var opName = opNames[op] || ('OP' + op);
                                        var reqPtr = a[2];
                                        var urlStr = null;
                                        if (!crState.urlFailed) {
                                            try { urlStr = readReqUrlSafe(reqPtr); } catch (ue) { crState.urlFailed = true; return; }
                                        }
                                        if (!urlStr) return;
                                        var safeUrl = urlStr.replace(/\?.*$/, '');
                                        var interesting = (
                                            safeUrl.indexOf('127.0.0.1') >= 0 ||
                                            safeUrl.indexOf('/office/v5/ai/') >= 0 ||
                                            safeUrl.indexOf('/api/v2/') >= 0 ||
                                            safeUrl.indexOf('/privilege_auth/') >= 0 ||
                                            safeUrl.indexOf('/uploads') >= 0 ||
                                            safeUrl.indexOf('/file/upload') >= 0 ||
                                            safeUrl.indexOf('/sc/v2/') >= 0 ||
                                            safeUrl.indexOf('ai') >= 0 ||
                                            safeUrl.indexOf('upload') >= 0 ||
                                            safeUrl.indexOf('drive') >= 0
                                        );
                                        if (interesting && crState.logged < 120) {
                                            crState.logged++;
                                            log('[ENT DIAG2] QtReq method=' + opName + ' url=' + safeUrl.slice(0, 180) + ' total=' + crState.total + ' caller=' + fmtEntBt(this.context, 5));
                                        }
                                    } catch (e) {}
                                }
                            });
                            _entDiag2Done.qtCreateReq = true;
                            hookedCount++;
                            log('[ENT DIAG2] attached (read-only) Qt5NetworkKso!QNetworkAccessManager::createRequest');
                        }
                    }
                }
            } catch (e) { log('[ENT DIAG2] QtPost/createRequest attach fail: ' + e.message); }
        }

        // 2d. stage47 A1: ksolite.dll!KAesEncrypt::aesEncryptCBCMode & aesDecryptCBCMode (read-only)
        if (!_entDiag2Done.aesCbc && KS) {
            try {
                var encAddr = findExportByNameOrSubstr(
                    KS,
                    '?aesEncryptCBCMode@KAesEncrypt@@SA_NAEBVQByteArray@kso_qt@@00AEAVQString@3@@Z',
                    'aesEncryptCBCMode@KAesEncrypt'
                );
                var decAddr = findExportByNameOrSubstr(
                    KS,
                    '?aesDecryptCBCMode@KAesEncrypt@@SA_NAEBVQByteArray@kso_qt@@0AEBVQString@3@AEAV23@@Z',
                    'aesDecryptCBCMode@KAesEncrypt'
                );
                var aesHooked = 0;
                if (encAddr) {
                    var encSt = { count: 0 };
                    Interceptor.attach(encAddr, {
                        onEnter: function (a) {
                            try {
                                encSt.count++;
                                this.__log = encSt.count <= 10;
                                if (!this.__log) return;
                                this.__idx = encSt.count;
                                this.__key = readQByteArrayInfo(a[0], 64);
                                this.__iv = readQByteArrayInfo(a[1], 64);
                                this.__plain = readQByteArrayInfo(a[2], 80);
                                this.__outPtr = a[3];
                                this.__bt = fmtEntBt(this.context, 4);
                            } catch (e) {}
                        },
                        onLeave: function (retval) {
                            try {
                                if (!this.__log) return;
                                var outStr = readQStr(this.__outPtr) || '';
                                log('[ENT DIAG2] KAesEncrypt::aesEncryptCBCMode #' + this.__idx +
                                    ' ret=' + (retval.toInt32() ? 1 : 0) +
                                    ' keyLen=' + this.__key.len + ' keyHex=' + this.__key.hex +
                                    ' ivLen=' + this.__iv.len + ' ivHex=' + this.__iv.hex +
                                    ' plainLen=' + this.__plain.len + ' plain80=' + JSON.stringify(this.__plain.preview) +
                                    ' outLen=' + outStr.length + ' out80=' + JSON.stringify(outStr.slice(0, 80)) +
                                    ' caller=' + this.__bt);
                            } catch (e) {}
                        }
                    });
                    aesHooked++;
                    log('[ENT DIAG2] attached (read-only) ksolite!KAesEncrypt::aesEncryptCBCMode');
                }
                if (decAddr) {
                    var decSt = { count: 0 };
                    Interceptor.attach(decAddr, {
                        onEnter: function (a) {
                            try {
                                decSt.count++;
                                this.__log = decSt.count <= 10;
                                if (!this.__log) return;
                                this.__idx = decSt.count;
                                this.__key = readQByteArrayInfo(a[0], 64);
                                this.__iv = readQByteArrayInfo(a[1], 64);
                                this.__inStr = readQStr(a[2]) || '';
                                this.__outPtr = a[3];
                                this.__bt = fmtEntBt(this.context, 4);
                            } catch (e) {}
                        },
                        onLeave: function (retval) {
                            try {
                                if (!this.__log) return;
                                var outInfo = readQByteArrayInfo(this.__outPtr, 120);
                                log('[ENT DIAG2] KAesEncrypt::aesDecryptCBCMode #' + this.__idx +
                                    ' ret=' + (retval.toInt32() ? 1 : 0) +
                                    ' keyLen=' + this.__key.len + ' keyHex=' + this.__key.hex +
                                    ' ivLen=' + this.__iv.len + ' ivHex=' + this.__iv.hex +
                                    ' inLen=' + this.__inStr.length + ' in80=' + JSON.stringify(this.__inStr.slice(0, 80)) +
                                    ' outLen=' + outInfo.len + ' out120=' + JSON.stringify(outInfo.preview) +
                                    ' caller=' + this.__bt);
                            } catch (e) {}
                        }
                    });
                    aesHooked++;
                    log('[ENT DIAG2] attached (read-only) ksolite!KAesEncrypt::aesDecryptCBCMode');
                }
                if (aesHooked > 0) {
                    _entDiag2Done.aesCbc = true;
                    hookedCount++;
                }
            } catch (e) { log('[ENT DIAG2] KAesEncrypt attach fail: ' + e.message); }
        }

        // 2e. stage47/49 read-only logger probe: ksolite!KxLoggerLite::writeInfo / writeError / writeWarning
        // stage49: widened filter to capture ketaiconditionalformat (AICF / formatcondition / Macro / jsExec) lines.
        if ((!_entDiag2Done.kxLog || !_entDiag2Done.kxErr || !_entDiag2Done.kxWarn) && KS) {
            try {
                var readStdWStr = function (p) {
                    if (!p || p.isNull()) return '';
                    try {
                        var len = p.add(16).readU64().toNumber();
                        var cap = p.add(24).readU64().toNumber();
                        if (len <= 0 || len > 4000 || cap < len) return '';
                        var buf = cap >= 8 ? p.readPointer() : p;
                        if (!buf || buf.isNull()) return '';
                        return buf.readUtf16String(Math.min(len, 600)) || '';
                    } catch (e) { return ''; }
                };
                var KXLOG_RE = /(KSessionManager|KAiChatClient|KAIRSAManager|KPdf|KEtWpsFormula|decrypt|parseSession|upload|formula|summary|formatcondition|FormatCondition|AiFormat|AICF|ketaiconditionalformat|jsExec|Macro|macro|script|Script|execute|exception|invalidParam|noRuleApplied|jsInvalid|otherAiExecuting|handleNotFound|pc_js|pc_execute|formatCount|formatItems|marking|handle_qingqiu|qingqiu_codex)/;
                var attachKxLog = function (doneKey, exactName, substr, label, maxLog) {
                    if (_entDiag2Done[doneKey]) return;
                    var addr = findExportByNameOrSubstr(KS, exactName, substr);
                    if (!addr) return;
                    var logSt = { logged: 0 };
                    Interceptor.attach(addr, {
                        onEnter: function (a) {
                            try {
                                if (logSt.logged >= maxLog) return;
                                var tag = readStdWStr(a[0]);
                                var msg = readStdWStr(a[1]);
                                var combined = tag + ' ' + msg;
                                if (!KXLOG_RE.test(combined)) return;
                                if (/(wps_sid|cookie|authorization|x-pop-token|password|secret)/i.test(combined)) return;
                                logSt.logged++;
                                log('[ENT DIAG2] ' + label + ' [' + tag.slice(0, 60) + '] ' + msg.slice(0, 420));
                            } catch (e) {}
                        }
                    });
                    _entDiag2Done[doneKey] = true;
                    hookedCount++;
                    log('[ENT DIAG2] attached (read-only) ksolite!KxLoggerLite::' + substr);
                };
                attachKxLog('kxLog', '?writeInfo@KxLoggerLite@@SAXAEBV?$basic_string@_WU?$char_traits@_W@std@@V?$allocator@_W@2@@std@@0@Z', 'writeInfo@KxLoggerLite', 'KxLog', 200);
                attachKxLog('kxErr', '?writeError@KxLoggerLite@@SAXAEBV?$basic_string@_WU?$char_traits@_W@std@@V?$allocator@_W@2@@std@@0@Z', 'writeError@KxLoggerLite', 'KxErr', 200);
                attachKxLog('kxWarn', '?writeWarning@KxLoggerLite@@SAXAEBV?$basic_string@_WU?$char_traits@_W@std@@V?$allocator@_W@2@@std@@0@Z', 'writeWarning@KxLoggerLite', 'KxWarn', 200);
            } catch (e) { log('[ENT DIAG2] KxLoggerLite attach fail: ' + e.message); }
        }

        // 2f. stage49 read-only diagnostic: ketaiconditionalformat.dll AI conditional-format pipeline.
        // Addresses are module-base + RVA (WPS 12.1.0.30323, static analysis hook\stage49_dis.py); never modified.
        if (!_entDiag2Done.ketaicf) {
            try {
                var kcfMod = Process.findModuleByName('ketaiconditionalformat.dll');
                if (kcfMod) {
                    log('[ENT DIAG2] ketaiconditionalformat.dll loaded pid=' + Process.id + ' base=' + kcfMod.base);
                    var kcfState = { logged: 0 };
                    var kcfVcall = { hooked: false, fn: null };
                    var kcfHook = function (rva, name, kind) {
                        try {
                            var st = { count: 0 };
                            Interceptor.attach(kcfMod.base.add(rva), {
                                onEnter: function (a) {
                                    try {
                                        st.count++;
                                        if (kcfState.logged >= 220) return;
                                        kcfState.logged++;
                                        var extra = '';
                                        if (kind === 'valid') { this.__s = readQStr(a[0]); }
                                        else if (kind === 'wrap') { this.__s = readQStr(a[1]); }
                                        else if (kind === 'handler') { this.__s = readQStr(a[2]); }
                                        else if (kind === 'parse') { this.__out = a[1]; }
                                        else if (kind === 'execjs') {
                                            // stage49: resolve the virtual JS executor ([this+0x10]->vtable[0x28]) at runtime and log it read-only
                                            try {
                                                var selfObj = a[0];
                                                var vt = selfObj.add(0x10).readPointer();
                                                var fn = vt.add(0x28).readPointer();
                                                var fm = Process.findModuleByAddress(fn);
                                                var vb = selfObj.add(0x100).readPointer();
                                                var ve = selfObj.add(0x108).readPointer();
                                                var vcnt = ve.sub(vb).toInt32() / 8;
                                                extra = ' self=' + selfObj + ' vt=' + vt + ' fn=' + fn + ' mod=' + (fm ? (fm.name + '+0x' + fn.sub(fm.base).toString(16)) : '?') + ' pendingVecCount=' + vcnt;
                                                if (!kcfVcall.hooked && fn && !fn.isNull()) {
                                                    kcfVcall.hooked = true;
                                                    kcfVcall.fn = fn;
                                                    var vst = { count: 0 };
                                                    Interceptor.attach(fn, {
                                                        onEnter: function (va) {
                                                            try {
                                                                vst.count++;
                                                                var vs = readQStr(va[1]);
                                                                log('[ENT DIAG2] ketaicf!vcall_execjs enter #' + vst.count + ' obj=' + va[0] + ' arg1=' + JSON.stringify(String(vs || '').slice(0, 260)));
                                                                this.__vs = vs;
                                                            } catch (ve) {}
                                                        },
                                                        onLeave: function (rv) {
                                                            try {
                                                                log('[ENT DIAG2] ketaicf!vcall_execjs leave #' + vst.count + ' ret=' + rv.toInt32() + ' arg1=' + JSON.stringify(String(this.__vs || '').slice(0, 160)));
                                                            } catch (ve2) {}
                                                        }
                                                    });
                                                    log('[ENT DIAG2] attached (read-only) dynamic vcall execjs fn=' + fn);
                                                }
                                            } catch (ve3) { extra = ' vcall-resolve-err=' + ve3.message; }
                                        }
                                        if (this.__s !== undefined) extra = ' scriptLen=' + (this.__s ? this.__s.length : -1) + ' script=' + JSON.stringify(String(this.__s || '').slice(0, 220));
                                        log('[ENT DIAG2] ketaicf!' + name + ' enter #' + st.count + extra);
                                    } catch (e) {}
                                },
                                onLeave: function (retval) {
                                    try {
                                        if (kcfState.logged >= 220) return;
                                        kcfState.logged++;
                                        if (kind === 'valid') {
                                            log('[ENT DIAG2] ketaicf!' + name + ' leave ret=' + retval.toInt32() + ' script=' + JSON.stringify(String(this.__s || '').slice(0, 220)));
                                        } else if (kind === 'wrap') {
                                            log('[ENT DIAG2] ketaicf!' + name + ' leave ret=' + retval.toInt32());
                                        } else if (kind === 'parse') {
                                            var out = this.__out ? readQStr(this.__out) : null;
                                            log('[ENT DIAG2] ketaicf!' + name + ' leave out=' + JSON.stringify(String(out || '').slice(0, 260)));
                                        } else if (kind === 'handler') {
                                            var msg = '';
                                            try { msg = readQStr(retval) || ''; } catch (e2) {}
                                            log('[ENT DIAG2] ketaicf!' + name + ' leave str=' + JSON.stringify(String(msg).slice(0, 160)));
                                        } else if (kind === 'plain') {
                                            log('[ENT DIAG2] ketaicf!' + name + ' leave ret=' + retval.toInt32());
                                        } else if (kind === 'execjs') {
                                            log('[ENT DIAG2] ketaicf!' + name + ' leave ret=' + retval.toInt32());
                                        }
                                    } catch (e) {}
                                }
                            });
                            log('[ENT DIAG2] attached (read-only) ketaiconditionalformat+0x' + rva.toString(16) + ' ' + name);
                            return true;
                        } catch (e) { log('[ENT DIAG2] ketaicf!' + name + ' attach fail: ' + e.message); return false; }
                    };
                    var okN = 0;
                    if (kcfHook(0x84290, 'resp_handler', 'plain')) okN++;
                    if (kcfHook(0x84c60, 'parse_qingqiu_codex', 'parse')) okN++;
                    if (kcfHook(0x801b0, 'emit_script_sig_a', 'plain')) okN++;
                    if (kcfHook(0x80150, 'emit_script_sig_b', 'plain')) okN++;
                    if (kcfHook(0x2da00, 'handle_qingqiu_result', 'plain')) okN++;
                    if (kcfHook(0x2e530, 'exec_pending_scripts', 'execjs')) okN++;
                    if (kcfHook(0x384d0, 'exec_js_handler', 'handler')) okN++;
                    if (kcfHook(0x3ba10, 'wrap_and_exec', 'wrap')) okN++;
                    if (kcfHook(0x3c0f0, 'is_valid_js', 'valid')) okN++;
                    if (kcfHook(0x3c2c0, 'check_js', 'plain')) okN++;
                    if (kcfHook(0x2c830, 'pending_erase', 'plain')) okN++;
                    if (kcfHook(0x2e160, 'else_parse_result', 'plain')) okN++;
                    if (kcfHook(0x2b7f0, 'build_script_str', 'plain')) okN++;
                    if (kcfHook(0x2cbe0, 'else_exec', 'plain')) okN++;
                    if (kcfHook(0x3c00, 'emit_state_a', 'plain')) okN++;
                    if (kcfHook(0x3c70, 'finalize_state', 'plain')) okN++;
                    if (kcfHook(0x2a4d0, 'ui_msg', 'plain')) okN++;
                    if (kcfHook(0x2b970, 'str_append', 'plain')) okN++;
                    if (okN > 0) { _entDiag2Done.ketaicf = true; hookedCount++; }
                }
            } catch (e) { log('[ENT DIAG2] ketaicf attach error: ' + e.message); }
        }

        // 2g. stage49 read-only logger probe: kshell!KxLogger::writeInfo / writeError (QString args, filtered)
        if (!_entDiag2Done.kxShell || !_entDiag2Done.kxShellErr) {
            try {
                var kshellMod = Process.findModuleByName('kshell.dll');
                if (kshellMod) {
                    var kxShellHook = function (doneKey, exactName, substr, label) {
                        if (_entDiag2Done[doneKey]) return;
                        var addr = kshellMod.findExportByName(exactName);
                        if (!addr) return;
                        var st = { logged: 0 };
                        Interceptor.attach(addr, {
                            onEnter: function (a) {
                                try {
                                    if (st.logged >= 200) return;
                                    var tag = readQStr(a[0]) || '';
                                    var msg = readQStr(a[1]) || '';
                                    var combined = tag + ' ' + msg;
                                    if (!KXLOG_RE.test(combined)) return;
                                    if (/(wps_sid|cookie|authorization|x-pop-token|password|secret)/i.test(combined)) return;
                                    st.logged++;
                                    log('[ENT DIAG2] ' + label + ' [' + tag.slice(0, 60) + '] ' + msg.slice(0, 420));
                                } catch (e) {}
                            }
                        });
                        _entDiag2Done[doneKey] = true;
                        hookedCount++;
                        log('[ENT DIAG2] attached (read-only) kshell!KxLogger::' + substr);
                    };
                    kxShellHook('kxShell', '?writeInfo@KxLogger@@SAXAEBVQString@kso_qt@@0@Z', 'writeInfo@KxLogger', 'KxSLog');
                    kxShellHook('kxShellErr', '?writeError@KxLogger@@SAXAEBVQString@kso_qt@@0@Z', 'writeError@KxLogger', 'KxSErr');
                }
            } catch (e) { log('[ENT DIAG2] kshell logger attach fail: ' + e.message); }
        }

        // 2c. kcopilotentrylite.dll exports
        if (!_entDiag2Done.copilot) {
            try {
                var kc = Process.findModuleByName('kcopilotentrylite.dll');
                if (kc) {
                    log('[ENT DIAG2] kcopilotentrylite.dll loaded in pid=' + Process.id + ' base=' + kc.base);
                    var kcHooked = 0;
                    ['GetCopilotNInOne', 'InitCopilotEntry', 'getCopilotEntryObject'].forEach(function (name) {
                        try {
                            var fnAddr = kc.findExportByName(name);
                            if (!fnAddr) return;
                            var st = { count: 0, logged: 0 };
                            Interceptor.attach(fnAddr, {
                                onEnter: function () {
                                    st.count++;
                                    if (st.logged < 10) {
                                        st.logged++;
                                        log('[ENT DIAG2] kcopilotentrylite!' + name + ' count=' + st.count + ' caller=' + fmtEntBt(this.context, 4));
                                    }
                                }
                            });
                            kcHooked++;
                            log('[ENT DIAG2] attached (read-only) kcopilotentrylite!' + name);
                        } catch (e) { log('[ENT DIAG2] kcopilotentrylite!' + name + ' attach fail: ' + e.message); }
                    });
                    _entDiag2Done.copilot = true;
                    if (kcHooked > 0) hookedCount++;
                }
            } catch (e) { log('[ENT DIAG2] kcopilotentrylite attach fail: ' + e.message); }
        }

        if (_entDiag2Done.gdUrl || _entDiag2Done.qtPost || _entDiag2Done.qtCreateReq || _entDiag2Done.copilot || _entDiag2Done.aesCbc) {
            entDiag2Ok = 'diag';
        }
        log('[ENT DIAG2] pass done hooked=' + hookedCount + ' gdUrl=' + _entDiag2Done.gdUrl + ' qtPost=' + _entDiag2Done.qtPost + ' qtCreateReq=' + _entDiag2Done.qtCreateReq + ' aesCbc=' + _entDiag2Done.aesCbc + ' canUseBody=' + _entDiag2Done.canUseBody + ' copilot=' + _entDiag2Done.copilot);
    } catch (e) {
        log('[ENT DIAG2] install error: ' + e.message);
    }
}

function log(m) { send({ type: 'log', msg: String(m) }); }

/* ---------------- P2：宿主 httpRequest 精确白名单（只换 origin） ---------------- */
var P2_PATH_PREFIXES = [
    '/office/v5/ai/sessions/list',
    '/office/v5/ai/sessions/history/list',
    '/office/v5/ai/sessions/create',
    '/office/v5/ai/sessions/close',
    '/office/v5/ai/sessions/',            // {sid}/history/{hid}/feedback | delete（下方再按正则收紧）
    '/office/v5/commons/security/encryption/info',
    '/office/v5/ai/aigc/text/correct',    // stage59：基础校对（kwpsaiwritingsuggest → kaichatclient）
    '/office/v5/ai/aigc/text/proofread',  // stage59：分句校对
    '/office/v5/ai/aigc/completions/correct', // stage59：AI 校对面板逐段校对（校对意图）
    '/office/v5/ai/aigc/completions/decision', // stage59：面板会话收尾
    '/api/v2/proofread/ai/stream',        // stage59：公文/英文校对原生 SSE
    '/api/v2/proofread/ai/cancel',
    '/api/v2/proofread/ai/explain',
    '/api/v2/proofread/search',
    '/api/v2/proofread/update',
    '/api/v2/proofread/words',
    '/api/v2/proofread/default-config',
    '/api/v2/proofread/feedback',
    '/privilege_auth/v2/auth_query',       // stage59：校对权益查询（kproofreadcmd*）
    '/vas_user_trial/v1/deliver',          // stage59：校对试用发放（点「开始修改」时的 deliverUserTrial）
    '/vas_user_trial/v1/check'             // stage59：试用可用性查询（queryTrialAvailable）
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

/* ---------------- stage59-B：kproofreadcmd.dll 本地校对权益 / tiance 放行 ----------------
 * 仅在 ENT_REWRITE=true 且目标进程加载 kproofreadcmd.dll 时挂载，不影响 WPS 其它模块/插件。
 * - KProofreadAuth::hasDocCheckPrivilege (RVA 0xc3610)：start_fix (0xcfe60)、getPayModel (0xc70d0)、
 *   isFeatureEnabled (0x8e170) 等 20 处主判定门控，放行返回 1（走本地校对/Rights，不再弹「权益提示」）。
 * - KProofreadPayModelManager::isTrialPayModel (RVA 0xc7360)：Qt metacall 判定，放行返回 1（Trial 档，
 *   绕过 tiance 无本地数据时的 all-front-pay 兜底）。
 * 先校验 prologue + 关键特征字节，若小版本偏移微调则自动在 kproofreadcmd.dll 内 pattern 扫描定位。 */
var _proofreadBypass = { installed: false, hasPriv: false, isTrial: false, privHits: 0, trialHits: 0 };

function matchBytesAt(addr, expected) {
    try {
        var buf = addr.readByteArray(expected.length);
        if (!buf) return false;
        var u8 = new Uint8Array(buf);
        for (var i = 0; i < expected.length; i++) {
            if (u8[i] !== expected[i]) return false;
        }
        return true;
    } catch (e) { return false; }
}

function findProofreadFn(mod, rva, headBytes, tailOff, tailBytes, scanPattern) {
    try {
        var cand = mod.base.add(rva);
        if (matchBytesAt(cand, headBytes) && matchBytesAt(cand.add(tailOff), tailBytes)) {
            return { addr: cand, via: 'rva+0x' + rva.toString(16) };
        }
    } catch (e) {}
    try {
        var hits = Memory.scanSync(mod.base, mod.size, scanPattern);
        if (hits && hits.length > 0) {
            return { addr: hits[0].address, via: 'scan+0x' + hits[0].address.sub(mod.base).toString(16) };
        }
    } catch (e) {}
    return null;
}

function installProofreadPrivilegeBypass() {
    if (!ENT_REWRITE || _proofreadBypass.installed) return _proofreadBypass.installed;
    var mod = null;
    try { mod = Process.findModuleByName('kproofreadcmd.dll'); } catch (e) {}
    if (!mod) return false;
    _proofreadBypass.installed = true;

    try {
        var privFn = findProofreadFn(
            mod, 0xc3610,
            [0x40, 0x53, 0x48, 0x83, 0xec, 0x20, 0x48, 0x8b, 0xd9, 0xe8],
            0x0e, [0x83, 0xf8, 0x01, 0x75, 0x06],
            '40 53 48 83 ec 20 48 8b d9 e8 ?? ?? ?? ?? 83 f8 01 75 06 48 83 c4 20 5b c3 ba 09 00 00 00 48 8d'
        );
        if (privFn) {
            Interceptor.attach(privFn.addr, {
                onLeave: function (retval) {
                    try {
                        var orig = retval.toInt32() & 0xff;
                        retval.replace(ptr(1));
                        _proofreadBypass.privHits++;
                        if (_proofreadBypass.privHits <= 40 || (_proofreadBypass.privHits % 50) === 0) {
                            log('[P0 PROOFREAD-ENT] hasDocCheckPrivilege orig=' + orig + ' -> 1 (hit=' + _proofreadBypass.privHits + ')');
                        }
                    } catch (e) {}
                }
            });
            _proofreadBypass.hasPriv = true;
            log('[P0 PROOFREAD-TIANCE] hooked kproofreadcmd.dll!hasDocCheckPrivilege (' + privFn.via + ')');
        } else {
            log('[P0 PROOFREAD-TIANCE] hasDocCheckPrivilege signature not found in kproofreadcmd.dll');
        }
    } catch (e) {
        log('[P0 PROOFREAD-TIANCE] hasDocCheckPrivilege attach fail: ' + e.message);
    }

    try {
        var trialFn = findProofreadFn(
            mod, 0xc7360,
            [0x48, 0x83, 0xec, 0x28, 0x48, 0x8b, 0x49, 0x10, 0xe8],
            0x1a, [0xb9, 0x38, 0x6e, 0x00, 0x00],
            '48 83 ec 28 48 8b 49 10 e8 ?? ?? ?? ?? 48 85 c0 74 19 8b 40 20 83 f8 0e 77 11 b9 38 6e 00 00'
        );
        if (trialFn) {
            Interceptor.attach(trialFn.addr, {
                onLeave: function (retval) {
                    try {
                        var orig = retval.toInt32() & 0xff;
                        retval.replace(ptr(1));
                        _proofreadBypass.trialHits++;
                        if (_proofreadBypass.trialHits <= 40 || (_proofreadBypass.trialHits % 50) === 0) {
                            log('[P0 PROOFREAD-TIANCE] isTrialPayModel orig=' + orig + ' -> 1 (hit=' + _proofreadBypass.trialHits + ')');
                        }
                    } catch (e) {}
                }
            });
            _proofreadBypass.isTrial = true;
            log('[P0 PROOFREAD-TIANCE] hooked kproofreadcmd.dll!isTrialPayModel (' + trialFn.via + ')');
        } else {
            log('[P0 PROOFREAD-TIANCE] isTrialPayModel signature not found in kproofreadcmd.dll');
        }
    } catch (e) {
        log('[P0 PROOFREAD-TIANCE] isTrialPayModel attach fail: ' + e.message);
    }

    try {
        var decFn = findProofreadFn(
            mod, 0xa18b0,
            [0x48, 0x89, 0x5c, 0x24, 0x10, 0x55, 0x56, 0x57, 0x48, 0x83, 0xec, 0x20],
            0x0c, [0x49, 0x8b, 0xe8, 0x48, 0x8b, 0xf2, 0x48, 0x8b, 0xf9],
            '48 89 5c 24 10 55 56 57 48 83 ec 20 49 8b e8 48 8b f2 48 8b f9 48 8d 4c 24 40 ff 15'
        );
        if (decFn) {
            var decHits = 0;
            Interceptor.attach(decFn.addr, {
                onEnter: function (a) {
                    try {
                        this.__inStr = readQStr(a[1]);
                        this.__outPtr = a[2];
                    } catch (e) { this.__inStr = null; this.__outPtr = null; }
                },
                onLeave: function (retval) {
                    try {
                        if ((retval.toInt32() & 0xff) !== 0) return;
                        var s = this.__inStr;
                        if (!s || (s.charAt(0) !== '{' && s.charAt(0) !== '[')) return;
                        if (this.__outPtr && safeRewrite(this.__outPtr, s)) {
                            retval.replace(ptr(1));
                            decHits++;
                            if (decHits <= 30) log('[P0 PROOFREAD-CRYPTO] plaintext JSON passthru len=' + s.length + ' (hit=' + decHits + ')');
                        }
                    } catch (e) {}
                }
            });
            log('[P0 PROOFREAD-TIANCE] hooked kproofreadcmd.dll!decryptData (' + decFn.via + ')');
        }
    } catch (e) {
        log('[P0 PROOFREAD-TIANCE] decryptData attach fail: ' + e.message);
    }

    /* stage59-C：消除校对面板逐条会员遮罩（hm-lead-card / paster showMask / tips-bar / 一键修正 VIP）。
     * kproofread 前端 index.js + paster.js 均通过 kproofreadcmd.dll 导出的
     * isFeatureEnabled("ValueAdded") / isFeatureSupported("ValueAdded") 读取 isValueAddedSupported；
     * 仅对 feature === "ValueAdded" 返回 0，其余所有校对特性（AI/公文/英文/深度解释等）原样透传。 */
    var featExports = [
        { short: 'isFeatureEnabled', exp: '?isFeatureEnabled@KProofreadCmdInterface@@YA_NAEBVQString@kso_qt@@@Z' },
        { short: 'isFeatureSupported', exp: '?isFeatureSupported@KProofreadCmdInterface@@YA_NAEBVQString@kso_qt@@@Z' }
    ];
    for (var fi = 0; fi < featExports.length; fi++) {
        (function (spec) {
            try {
                var expAddr = mod.findExportByName(spec.exp);
                if (!expAddr) return;
                var target = expAddr;
                try {
                    if (expAddr.readU8() === 0xe9) {
                        target = expAddr.add(5).add(expAddr.add(1).readS32());
                    }
                } catch (e) {}
                var vaHits = 0;
                Interceptor.attach(target, {
                    onEnter: function (a) {
                        try { this.__feat = readQStr(a[0]); } catch (e) { this.__feat = null; }
                    },
                    onLeave: function (retval) {
                        try {
                            if (this.__feat === 'ValueAdded') {
                                var orig = retval.toInt32() & 0xff;
                                retval.replace(ptr(0));
                                vaHits++;
                                if (vaHits <= 40 || (vaHits % 50) === 0) {
                                    log('[P0 PROOFREAD-ENT] ' + spec.short + '(ValueAdded) orig=' + orig + ' -> 0 (hit=' + vaHits + ')');
                                }
                            }
                        } catch (e) {}
                    }
                });
                log('[P0 PROOFREAD-TIANCE] hooked kproofreadcmd.dll!' + spec.short + ' (export+0x' + target.sub(mod.base).toString(16) + ')');
            } catch (e) {
                log('[P0 PROOFREAD-TIANCE] ' + spec.short + ' attach fail: ' + e.message);
            }
        })(featExports[fi]);
    }

    return _proofreadBypass.hasPriv || _proofreadBypass.isTrial;
}

/* ---------------- 安装 ---------------- */
var hitCount = 0;
var logCount = 0;
var entPassthruLogCount = 0;
var installed = false;
var selfcheck = null;
var entDiagOk = null; // stage42：'diag'=已挂只读探针；null=未启用/全部失败
var entDiag2Ok = null; // stage44：'diag'=已挂 ENT DIAG2 只读探针；null=未启用/模块未加载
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
            this.retMod = '';
            this.retOff = '';
            if (this.svc && SCOPED_REWRITE_SERVICES[this.svc] === 1) {
                try {
                    if (this.returnAddress) {
                        var rm = Process.findModuleByAddress(this.returnAddress);
                        if (rm) {
                            this.retMod = String(rm.name).toLowerCase();
                            this.retOff = this.returnAddress.sub(rm.base).toString(16);
                        }
                    }
                    if (!this.retMod || this.retMod === 'ksolite.dll') {
                        var bt = Thread.backtrace(this.context, Backtracer.ACCURATE);
                        for (var bi = 0; bi < bt.length; bi++) {
                            var bm = Process.findModuleByAddress(bt[bi]);
                            if (bm && String(bm.name).toLowerCase() !== 'ksolite.dll') {
                                this.retMod = String(bm.name).toLowerCase();
                                this.retOff = bt[bi].sub(bm.base).toString(16);
                                break;
                            }
                        }
                    }
                } catch (e) {}
                if (ENT_REWRITE && !_proofreadBypass.installed && this.retMod && this.retMod.indexOf('kproofread') === 0) {
                    installProofreadPrivilegeBypass();
                }
            }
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
                } else if (ENT_REWRITE && svc && SCOPED_REWRITE_SERVICES[svc] === 1 && this.retMod && (svc === 'vaf' ? VAF_REWRITE_CALLERS[this.retMod] === 1 : SCOPED_REWRITE_CALLERS[this.retMod] === 1)) {
                    var entHow = safeRewrite(this.sret, GATEWAY);
                    if (entHow) {
                        hitCount++;
                        log('[P0 ENT REWRITE] ' + svc + ' -> ' + GATEWAY + ' caller=' + this.retMod + '+0x' + this.retOff + ' (' + entHow + ', hit=' + hitCount + ')');
                    } else {
                        log('[P0 ENT REWRITE-FAIL] ' + svc + ' caller=' + this.retMod + '+0x' + this.retOff + ' 保留原值');
                    }
                } else if (svc === 'account' || svc === 'drivekdocscn') {
                    /* 污染守卫：这两个服务的返回值绝不能是网关 */
                    var val = readQStr(this.sret) || '';
                    if (val.indexOf('127.0.0.1') >= 0 || val.indexOf(GATEWAY) === 0) {
                        p0Polluted[svc] = true;
                        log('[P0 POLLUTION] ' + svc + ' resolved to ' + GATEWAY + ' (must never happen)');
                    }
                } else if (svc && SCOPED_REWRITE_SERVICES[svc] === 1) {
                    entPassthruLogCount++;
                    if (entPassthruLogCount <= 20) {
                        log('[P0 ent-passthru] ' + svc + ' caller=' + (this.retMod || '<unknown>') + '+0x' + (this.retOff || '0'));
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

    /* stage59-B：kproofreadcmd.dll 懒加载监听（校对权益 / tiance 放行） */
    if (ENT_REWRITE) {
        if (!installProofreadPrivilegeBypass()) {
            var prTimer = setInterval(function () {
                try {
                    if (_proofreadBypass.installed || installProofreadPrivilegeBypass()) clearInterval(prTimer);
                } catch (e) {}
            }, 1000);
        }
    }

    /* stage42/44 ENT DIAG：只读诊断（不改 WPS 行为；安装在 ksolite 就绪后的 install() 内部） */
    if (ENT_DIAG) installEntDiag(KS);
    if (ENT_DIAG2) {
        installEntDiag2(KS);
        if (!_entDiag2Done.qtPost || !_entDiag2Done.copilot || !_entDiag2Done.ketaicf) {
            var d2Tries = 0;
            var d2Timer = setInterval(function () {
                d2Tries++;
                try {
                    var kcfModNow = Process.findModuleByName('ketaiconditionalformat.dll');
                    var needKcf = !!kcfModNow && !_entDiag2Done.ketaicf;
                    if (!_entDiag2Done.qtPost || !_entDiag2Done.copilot || needKcf) installEntDiag2(KS);
                    var maxTries = kcfModNow ? 150 : 10;
                    if ((_entDiag2Done.qtPost && _entDiag2Done.copilot && !needKcf) || d2Tries >= maxTries) clearInterval(d2Timer);
                } catch (e) {}
            }, 2000);
        }
    }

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
        'ucrtbase!malloc (QString alloc)': !!mallocFn,
        'ent-diag probes (stage42, read-only)': ENT_DIAG ? (entDiagOk === 'diag' ? 'diag' : true) : 'off',
        'ent-diag2 probes (stage44, read-only)': ENT_DIAG2 ? (entDiag2Ok === 'diag' ? 'diag' : 'n/a') : 'off',
        'ent personalaibus rewrite (stage45)': ENT_REWRITE ? (p0ok ? true : false) : 'off'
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
