# -*- coding: utf-8 -*-
"""stage42_scan_exports3.py — 只读扫描（修正版）：IMAGE_EXPORT_DIRECTORY 正确偏移（NumberOfNames@+24）。"""
import os
import struct

OFFICE6 = r"D:\Users\WPS Office\12.1.0.30323\office6"
SYMBOLS = [
    "?CheckAIPrivilegeForbid@KPrivilegeResource@@YA_NAEBV?$QMap@VQString@kso_qt@@VQVariant@2@@kso_qt@@@Z",
    "?canOpenUnifyVipDlg@KAccountSdkProxy@kacctoutsdk@@QEAA_NXZ",
    "?hasCoworkEntrancePrivilege@KCoworkDockPanelUtil@@YA_NAEBVQString@kso_qt@@@Z",
    "?isPrivilegedAccount@KPluginAuth@@SA_NXZ",
    "?isVip@KCloudSvrProxy@@UEAA_NW4VipType@1@@Z",
]
SHORT = ["CheckAIPrivilegeForbid", "canOpenUnifyVipDlg", "hasCoworkEntrancePrivilege", "isPrivilegedAccount", "isVip@KCloudSvrProxy"]


def read_export_names(path):
    try:
        with open(path, "rb") as f:
            data = f.read()
        if data[:2] != b"MZ":
            return []
        pe_off = struct.unpack_from("<I", data, 0x3C)[0]
        if data[pe_off:pe_off + 4] != b"PE\0\0":
            return []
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
            return []
        exp_rva = struct.unpack_from("<I", data, dd_off)[0]
        if not exp_rva:
            return []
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

        eo = rva2off(exp_rva)
        if eo is None:
            return []
        nnames = struct.unpack_from("<I", data, eo + 24)[0]      # NumberOfNames
        names_rva = struct.unpack_from("<I", data, eo + 32)[0]   # AddressOfNames
        no = rva2off(names_rva)
        if no is None or nnames == 0 or nnames > 200000:
            return []
        names = []
        for i in range(nnames):
            rva = struct.unpack_from("<I", data, no + i * 4)[0]
            off = rva2off(rva)
            if off is None:
                continue
            end = data.find(b"\0", off, off + 4096)
            if end < 0:
                continue
            names.append(data[off:end].decode("latin1", errors="replace"))
        return names
    except Exception:
        return []


def main():
    hits = {}
    targets = [os.path.join(OFFICE6, "ksolite.dll"), os.path.join(OFFICE6, "kprometheus.dll"),
               os.path.join(OFFICE6, "kshell.dll")]
    addon_names = ["kappentryobject", "kappessframework", "kstartpage", "ketcopilot",
                   "kcopilotentrylite", "kpdfcopilot", "kpdfaigcbox", "kwpsaigc",
                   "kwpscopilot", "kwppcopilot", "ketaidataanalysis", "ketaiformula"]
    for name in addon_names:
        p = os.path.join(OFFICE6, "addons", name, name + ".dll")
        if os.path.isfile(p):
            targets.append(p)
    for p in targets:
        if not os.path.isfile(p):
            print(os.path.basename(p), "MISSING")
            continue
        names = read_export_names(p)
        found = []
        for i, sym in enumerate(SYMBOLS):
            if sym in names:
                found.append(SHORT[i])
        total = len(names)
        print("%-28s exports=%-6d %s" % (os.path.basename(p), total, (",".join(found) if found else "-")))
        if found:
            hits[os.path.basename(p)] = found
    print()
    print("HITS:", hits if hits else "none")


if __name__ == "__main__":
    main()
