# -*- coding: utf-8 -*-
"""stage42_scan_root_and_imports.py — 只读扫描安装根目录 DLL/EXE 导出表 + 关键 DLL 导入表（零改动）。"""
import os
import struct

INSTALL_ROOT = r"D:\Users\WPS Office\12.1.0.30323"
OFFICE6 = os.path.join(INSTALL_ROOT, "office6")
SYMBOLS = [
    "?CheckAIPrivilegeForbid@KPrivilegeResource@@YA_NAEBV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@@Z",
    "?canOpenUnifyVipDlg@KAccountSdkProxy@kacctoutsdk@@QEAA_NXZ",
    "?hasCoworkEntrancePrivilege@KCoworkDockPanelUtil@@YA_NAEBVQString@kso_qt@@@Z",
    "?isPrivilegedAccount@KPluginAuth@@SA_NXZ",
    "?isVip@KCloudSvrProxy@@UEAA_NW4VipType@1@@Z",
]
SHORT = ["CheckAIPrivilegeForbid", "canOpenUnifyVipDlg", "hasCoworkEntrancePrivilege", "isPrivilegedAccount", "isVip@KCloudSvrProxy"]


def parse_pe(path):
    try:
        with open(path, "rb") as f:
            data = f.read()
        if data[:2] != b"MZ":
            return None
        pe_off = struct.unpack_from("<I", data, 0x3C)[0]
        if data[pe_off:pe_off + 4] != b"PE\0\0":
            return None
        machine = struct.unpack_from("<H", data, pe_off + 4)[0]
        num_sections = struct.unpack_from("<H", data, pe_off + 6)[0]
        opt_size = struct.unpack_from("<H", data, pe_off + 20)[0]
        opt_off = pe_off + 24
        magic = struct.unpack_from("<H", data, opt_off)[0]
        if machine == 0x8664 and magic == 0x20B:
            dd_off = opt_off + 112
        elif machine == 0x14C and magic == 0x10B:
            dd_off = opt_off + 96
        else:
            return None
        exp_rva, exp_size = struct.unpack_from("<II", data, dd_off)
        imp_rva, imp_size = struct.unpack_from("<II", data, dd_off + 8)
        sec_off = opt_off + opt_size
        sections = []
        for i in range(num_sections):
            s = sec_off + i * 40
            va = struct.unpack_from("<I", data, s + 12)[0]
            vsz = struct.unpack_from("<I", data, s + 8)[0]
            raw = struct.unpack_from("<I", data, s + 20)[0]
            rawsz = struct.unpack_from("<I", data, s + 16)[0]
            sections.append((va, vsz, raw, rawsz))

        def rva2off(rva):
            for va, vsz, raw, rawsz in sections:
                if va <= rva < va + max(vsz, rawsz):
                    return raw + (rva - va)
            return None

        exports = set()
        if exp_rva:
            eo = rva2off(exp_rva)
            if eo is not None:
                nnames = struct.unpack_from("<I", data, eo + 28)[0]
                names_rva = struct.unpack_from("<I", data, eo + 32)[0]
                no = rva2off(names_rva)
                if no is not None:
                    for i in range(nnames):
                        rva = struct.unpack_from("<I", data, no + i * 4)[0]
                        off = rva2off(rva)
                        if off is None:
                            continue
                        end = data.find(b"\0", off)
                        exports.add(data[off:end].decode("latin1", errors="replace"))
        imports = set()
        if imp_rva:
            io = rva2off(imp_rva)
            if io is not None:
                while True:
                    if io + 20 > len(data):
                        break
                    oft, ts, fw, name_rva, fthunk = struct.unpack_from("<IIIII", data, io)
                    if name_rva == 0:
                        break
                    no = rva2off(name_rva)
                    dll_name = ""
                    if no is not None:
                        end = data.find(b"\0", no)
                        dll_name = data[no:end].decode("latin1", errors="replace")
                    thunk_rva = oft or fthunk
                    to = rva2off(thunk_rva) if thunk_rva else None
                    if to is not None:
                        while True:
                            val = struct.unpack_from("<Q", data, to)[0] if machine == 0x8664 else struct.unpack_from("<I", data, to)[0]
                            if val == 0:
                                break
                            if machine == 0x8664:
                                if not (val & 0x8000000000000000):
                                    hint_off = rva2off(val & 0x7FFFFFFFFFFFFFFF)
                                    if hint_off is not None:
                                        end = data.find(b"\0", hint_off + 2)
                                        if end > 0:
                                            imports.add((dll_name, data[hint_off + 2:end].decode("latin1", errors="replace")))
                            else:
                                if not (val & 0x80000000):
                                    hint_off = rva2off(val & 0x7FFFFFFF)
                                    if hint_off is not None:
                                        end = data.find(b"\0", hint_off + 2)
                                        if end > 0:
                                            imports.add((dll_name, data[hint_off + 2:end].decode("latin1", errors="replace")))
                            to += 8 if machine == 0x8664 else 4
                    io += 20
        return exports, imports
    except Exception:
        return None


def main():
    print("== root dir (non-office6) export scan ==")
    for fn in sorted(os.listdir(INSTALL_ROOT)):
        p = os.path.join(INSTALL_ROOT, fn)
        if not os.path.isfile(p) or not fn.lower().endswith((".dll", ".exe")):
            continue
        r = parse_pe(p)
        if not r:
            continue
        exports, imports = r
        for i, sym in enumerate(SYMBOLS):
            if sym in exports:
                print(fn, "EXPORTS", SHORT[i])
    print()
    print("== import scan: who imports the five symbols ==")
    targets = [os.path.join(OFFICE6, "ksolite.dll"), os.path.join(OFFICE6, "kprometheus.dll"),
               os.path.join(OFFICE6, "kshell.dll"),
               os.path.join(OFFICE6, "addons", "kcopilotentrylite", "kcopilotentrylite.dll"),
               os.path.join(OFFICE6, "addons", "kpdfcopilot", "kpdfcopilot.dll"),
               os.path.join(OFFICE6, "addons", "kpdfaigcbox", "kpdfaigcbox.dll"),
               os.path.join(OFFICE6, "addons", "kwpsaigc", "kwpsaigc.dll"),
               os.path.join(OFFICE6, "addons", "ketcopilot", "ketcopilot.dll"),
               os.path.join(OFFICE6, "addons", "kwppcopilot", "kwppcopilot.dll"),
               os.path.join(OFFICE6, "addons", "ketaidataanalysis", "ketaidataanalysis.dll"),
               os.path.join(OFFICE6, "addons", "kappentryobject", "kappentryobject.dll"),
               os.path.join(OFFICE6, "addons", "kappessframework", "kappessframework.dll"),
               os.path.join(OFFICE6, "addons", "kstartpage", "kstartpage.dll")]
    import os as _os
    for p in targets:
        if not _os.path.isfile(p):
            print(_os.path.basename(p), "MISSING")
            continue
        r = parse_pe(p)
        if not r:
            continue
        exports, imports = r
        found = []
        for (dll, name) in imports:
            for i, sym in enumerate(SYMBOLS):
                if name == sym:
                    found.append("%s <- %s" % (SHORT[i], dll))
        if found:
            print(_os.path.basename(p), "->", "; ".join(found))
        else:
            print(_os.path.basename(p), "no matching imports")


if __name__ == "__main__":
    main()
