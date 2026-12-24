# -*- coding: utf-8 -*-
"""stage42_find_symbol_dlls.py — 只读二进制搜索 WPS 安装目录下包含 ENT DIAG 符号名的 DLL（零改动）。"""
import os

ROOTS = [
    r"D:\Users\WPS Office\12.1.0.30323\office6",
]
NEEDLES = [
    b"?CheckAIPrivilegeForbid@KPrivilegeResource@@",
    b"?canOpenUnifyVipDlg@KAccountSdkProxy@kacctoutsdk@@",
    b"?hasCoworkEntrancePrivilege@KCoworkDockPanelUtil@@",
    b"?isPrivilegedAccount@KPluginAuth@@",
    b"?isVip@KCloudSvrProxy@@",
]
SHORT = ["CheckAIPrivilegeForbid", "canOpenUnifyVipDlg", "hasCoworkEntrancePrivilege", "isPrivilegedAccount", "isVip@KCloudSvrProxy"]

hits = {}
for root in ROOTS:
    for dirpath, dirnames, filenames in os.walk(root):
        # 只扫 DLL 与体积上限，避免扫到海量资源
        for fn in filenames:
            if not fn.lower().endswith((".dll", ".exe")):
                continue
            p = os.path.join(dirpath, fn)
            try:
                size = os.path.getsize(p)
                if size > 400 * 1024 * 1024:
                    continue
                with open(p, "rb") as f:
                    data = f.read()
            except Exception:
                continue
            found = []
            for i, nd in enumerate(NEEDLES):
                if nd in data:
                    found.append(SHORT[i])
            if found:
                hits[p] = found

for p, found in sorted(hits.items()):
    print(os.path.relpath(p, ROOTS[0]), "->", ",".join(found))
if not hits:
    print("NO BINARY SYMBOL HITS")
