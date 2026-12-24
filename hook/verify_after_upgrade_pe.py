# -*- coding: utf-8 -*-
"""verify_after_upgrade_pe.py - static hook-point verifier for dsh-wps-local-ai (stage33).

Reads the installed WPS binaries (NEVER modifies them) and reports, for every hook point the
runtime relies on, whether it still resolves. Pure pefile; no Frida, no process injection.

Usage (called by hook\\verify-after-upgrade.ps1):
  python verify_after_upgrade_pe.py <wps_install_root> <out.json>
Exit code: 0 = all "ok", 2 = at least one "fail", 1 = usage / unreadable install root.
"""
import json
import os
import sys

try:
    import pefile
except ImportError:  # pragma: no cover
    print(json.dumps({"error": "pefile missing: pip install pefile (D:\\Python\\python.exe -m pip install pefile)"}))
    sys.exit(1)

OFFICE6 = "office6"
# Resolved 2026-12-20 on 12.1.0.30323 (runtime finds them by module name; here we need the files)
PATHS = {
    "ksolite": os.path.join(OFFICE6, "ksolite.dll"),
    "kbasewebapi": os.path.join(OFFICE6, "addons", "kbasewebapi", "kbasewebapi.dll"),
    "ksolitejsapi": os.path.join(OFFICE6, "addons", "ksolitejsapi", "ksolitejsapi.dll"),
    "libcef": os.path.join(OFFICE6, "addons", "cef", "libcef.dll"),
    "ucrtbase": os.path.join(OFFICE6, "ucrtbase.dll"),
}
HOOKS = [
    # (id, module relative path, kind, key, layer, description)
    ("P0.getDomainUrl", PATHS["ksolite"], "export",
     "?getDomainUrl@KDomainMgr@@QEBA?AVQString@kso_qt@@AEBV23@@Z", "P0", "KDomainMgr::getDomainUrl sret=a[1]"),
    ("P1.kbasewebapi+0x442f0", PATHS["kbasewebapi"], "rva", 0x442F0, "P1", "Util.getDomainUrl handler"),
    ("P2a.httpPost", PATHS["ksolite"], "export",
     "?httpPost@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z", "P2a", "host httpPost"),
    ("P2a.httpGet", PATHS["ksolite"], "export",
     "?httpGet@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z", "P2a", "host httpGet"),
    ("P2a.httpPut", PATHS["ksolite"], "export",
     "?httpPut@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z", "P2a", "host httpPut"),
    ("P2a.httpDelete", PATHS["ksolite"], "export",
     "?httpDelete@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z", "P2a", "host httpDelete"),
    ("P2a.httpPatch", PATHS["ksolite"], "export",
     "?httpPatch@KxJSApiNetworkHandler@@AEAA?AV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@AEBV23@00_N@Z", "P2a", "host httpPatch"),
    ("P2.httpRequest", PATHS["ksolite"], "export",
     "?httpRequest@KxJSApiNetworkHandler@@UEAAXAEAVKxWebViewJSContext@@@Z", "P2", "generic httpRequest telemetry"),
    ("P2.httpRequestQing", PATHS["ksolite"], "export",
     "?httpRequestQing@KxJSApiNetworkHandler@@UEAAXAEAVKxWebViewJSContext@@@Z", "P2", "httpRequestQing telemetry"),
    ("P2b.kbasewebapi+0x76cb0", PATHS["kbasewebapi"], "rva", 0x76CB0, "P2b", "Network.httpRequest sub handler telemetry"),
    ("P2c.ksolitejsapi+0x33d40", PATHS["ksolitejsapi"], "rva", 0x33D40, "P2c", "WpsExtension.Network.httpRequest telemetry"),
    ("V8.cef_v8value_create_string", PATHS["libcef"], "export", "cef_v8value_create_string", "V8", "injection trigger"),
    ("V8.cef_v8context_get_current_context", PATHS["libcef"], "export", "cef_v8context_get_current_context", "V8", "current context"),
    ("V8.cef_add_js_inject_info", PATHS["libcef"], "export", "cef_add_js_inject_info", "V8", "telemetry"),
    ("V8.cef_sync_js_inject_info", PATHS["libcef"], "export", "cef_sync_js_inject_info", "V8", "telemetry"),
    ("UTIL.ucrtbase!malloc", PATHS["ucrtbase"], "export", "malloc", "UTIL", "safe QString alloc"),
]
# RVAs captured on 12.1.0.30323; used only to say "RVA moved" when the export still exists (informational).
KNOWN_RVA = {
    "V8.cef_v8context_get_current_context": 0x6409E40,
    "V8.cef_add_js_inject_info": 0x25E660,
    "V8.cef_sync_js_inject_info": 0x25E8A0,
}


def module_version(path):
    try:
        pe = pefile.PE(path, fast_load=True)
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_RESOURCE"]])
        info = {}
        for fi in getattr(pe, "FileInfo", []) or []:
            for e in fi:
                if getattr(e, "Key", None) == b"StringFileInfo":
                    for st in e.StringTable:
                        for k, v in st.entries.items():
                            info[k.decode(errors="ignore")] = v.decode(errors="ignore")
        pe.close()
        return info
    except Exception:
        return {}


def main():
    if len(sys.argv) < 3:
        print("usage: verify_after_upgrade_pe.py <wps_install_root> <out.json>")
        sys.exit(1)
    root, out_path = sys.argv[1], sys.argv[2]
    if not os.path.isdir(os.path.join(root, OFFICE6)):
        print(json.dumps({"error": "not a WPS install root (no office6): %s" % root}))
        sys.exit(1)

    wps_exe = os.path.join(root, OFFICE6, "wps.exe")
    wps_ver = module_version(wps_exe)
    cache = {}
    results = []
    worst = "ok"
    for hid, rel, kind, key, layer, desc in HOOKS:
        path = os.path.join(root, rel)
        item = {"id": hid, "layer": layer, "module": rel, "kind": kind, "desc": desc, "status": "ok", "detail": ""}
        if not os.path.isfile(path):
            item["status"] = "retest"
            item["detail"] = "module not found (optional / not loaded on this edition)"
            results.append(item)
            if worst == "ok":
                worst = "retest"
            continue
        try:
            if path not in cache:
                cache[path] = pefile.PE(path, fast_load=True)
                cache[path].parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_EXPORT"]])
            pe = cache[path]
            if kind == "export":
                exp = None
                for e in getattr(pe, "DIRECTORY_ENTRY_EXPORT", type("X", (), {"symbols": []})()).symbols:
                    name = (e.name or b"").decode(errors="ignore")
                    if name == key:
                        exp = e
                        break
                if exp is None:
                    item["status"] = "fail"
                    item["detail"] = "export missing: %s" % key
                else:
                    item["detail"] = "export rva=0x%x" % exp.address
                    if hid in KNOWN_RVA and exp.address != KNOWN_RVA[hid]:
                        item["detail"] += " (moved from 0x%x; runtime resolves by name so this is OK)" % KNOWN_RVA[hid]
            else:  # rva
                size = pe.OPTIONAL_HEADER.SizeOfImage
                if key >= size:
                    item["status"] = "fail"
                    item["detail"] = "rva 0x%x beyond image size 0x%x" % (key, size)
                else:
                    # sanity: must land inside an executable section
                    ok = False
                    for s in pe.sections:
                        start = s.VirtualAddress
                        end = start + max(s.Misc_VirtualSize, s.SizeOfRawData)
                        if start <= key < end and (s.Characteristics & 0x20000000):  # IMAGE_SCN_MEM_EXECUTE
                            ok = True
                            break
                    if not ok:
                        item["status"] = "retest"
                        item["detail"] = "rva 0x%x is not in an executable section (layout changed)" % key
                    else:
                        item["detail"] = "rva 0x%x inside exec section" % key
        except Exception as e:
            item["status"] = "retest"
            item["detail"] = "pe parse error: %s" % e
        results.append(item)
        rank = {"ok": 0, "retest": 1, "fail": 2}
        if rank[item["status"]] > rank[worst]:
            worst = item["status"]

    for pe in cache.values():
        try:
            pe.close()
        except Exception:
            pass
    fv = wps_ver.get("FileVersion", "").replace(",", ".")
    payload = {
        "wpsRoot": root,
        "wpsVersion": fv,
        "wpsProductVersion": wps_ver.get("ProductVersion", "").replace(",", "."),
        "testedVersion": "12.1.0.30323",
        "versionMatches": fv == "12.1.0.30323",
        "worst": worst,
        "hooks": results,
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(json.dumps({"worst": worst, "wpsVersion": payload["wpsVersion"]}))
    sys.exit(0 if worst == "ok" else 2)


if __name__ == "__main__":
    main()
