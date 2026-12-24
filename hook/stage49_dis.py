# stage49_dis.py -- read-only static helper for ketaiconditionalformat.dll (stage 49)
# usage: python hook\stage49_dis.py func 0x84290 | strings 0x84290 | xref <str>
import struct, sys, pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_64

P = r"D:\Users\WPS Office\12.1.0.30323\office6\addons\ketaiconditionalformat\ketaiconditionalformat.dll"
pe = pefile.PE(P)
raw = open(P, "rb").read()
txt = [s for s in pe.sections if s.Name.startswith(b".text")][0]
tdata = txt.get_data(); tva = txt.VirtualAddress

NAMED = {
    0x2da00: "handle_qingqiu_result", 0x2e530: "exec_pending_scripts",
    0x384d0: "exec_js_handler", 0x3ba10: "wrap_and_exec", 0x3c0f0: "is_valid_js",
    0x84c60: "parse_qingqiu_codex", 0x3b2d0: "set_state", 0x3c00: "emit_state?",
    0x2e160: "parse_js_result?", 0x3c2c0: "check_js?", 0x2b970: "str_append",
    0x25c50: "is_busy?", 0x3c70: "finalize?",
}

def cstr(rva):
    try: off = pe.get_offset_from_rva(rva)
    except Exception: return None
    e = raw.find(b"\0", off, off + 200)
    if e <= off: return None
    s = raw[off:e]
    if len(s) < 2: return None
    if all(32 <= b < 127 or b in (9, 10, 13) for b in s):
        return s.decode("ascii", "replace")
    return None

def find_xrefs(rva_target):
    out = []
    for i in range(len(tdata) - 7):
        if tdata[i] in (0x48, 0x4c) and tdata[i+1] == 0x8d and (tdata[i+2] & 0xc7) == 0x05:
            d = struct.unpack_from("<i", tdata, i + 3)[0]
            if tva + i + 7 + d == rva_target:
                out.append(tva + i)
    return out

def func_bounds(addr):
    for e in pe.DIRECTORY_ENTRY_EXCEPTION:
        s, en = e.struct.BeginAddress, e.struct.EndAddress
        if s <= addr < en:
            return s, en
    return addr - 0x200, addr + 0x600

def disasm(s, e):
    md = Cs(CS_ARCH_X86, CS_MODE_64); md.detail = False
    off = s - tva
    for ins in md.disasm(tdata[off:e - tva], s):
        note = ""
        if ins.mnemonic == "lea" and "rip" in ins.op_str:
            try:
                d = struct.unpack_from("<i", tdata, ins.address - tva + ins.size - 4)[0]
                t = ins.address + ins.size + d
                c = cstr(t)
                if c: note = "   ; \"%s\"" % c
                elif t in NAMED: note = "   ; &" + NAMED[t]
            except Exception: pass
        elif ins.mnemonic == "call":
            try:
                t = int(ins.op_str, 16)
                if t in NAMED: note = "   ; " + NAMED[t]
            except Exception: pass
        print("%x: %s %s%s" % (ins.address, ins.mnemonic, ins.op_str, note))

if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "xref":
        key = sys.argv[2].encode() + b"\0"
        pos = 0
        while True:
            i = raw.find(key, pos)
            if i < 0: break
            rva = pe.get_rva_from_offset(i)
            print("str %s rva=%x xrefs=%s" % (sys.argv[2], rva, [hex(x) for x in find_xrefs(rva)]))
            pos = i + 1
    elif mode == "func":
        a = int(sys.argv[2], 16)
        s, e = func_bounds(a)
        print("func %x-%x" % (s, e))
        disasm(s, e)
    elif mode == "strings":
        a = int(sys.argv[2], 16)
        s, e = func_bounds(a)
        print("func %x-%x" % (s, e))
        md = Cs(CS_ARCH_X86, CS_MODE_64)
        for ins in md.disasm(tdata[s - tva:e - tva], s):
            if ins.mnemonic == "lea" and "rip" in ins.op_str:
                d = struct.unpack_from("<i", tdata, ins.address - tva + ins.size - 4)[0]
                c = cstr(ins.address + ins.size + d)
                if c: print("%x %s" % (ins.address, c))
    elif mode == "callers":
        t = int(sys.argv[2], 16)
        out = []
        for i in range(len(tdata) - 5):
            if tdata[i] == 0xE8:
                d = struct.unpack_from("<i", tdata, i + 1)[0]
                if tva + i + 5 + d == t: out.append(hex(tva + i))
        print("callers of %x: %s" % (t, out))
