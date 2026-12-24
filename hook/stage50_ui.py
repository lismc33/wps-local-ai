# stage50_ui.py -- real Win32 mouse/keyboard driver + full-screen screenshot helper (stage 50)
# usage:
#   python hook\stage50_ui.py click <x> <y>
#   python hook\stage50_ui.py dclick <x> <y>
#   python hook\stage50_ui.py key <vk_hex> [<vk_hex> ...]        (press+release sequence)
#   python hook\stage50_ui.py combo ctrl <vk_hex>                (hold ctrl, press vk, release)
#   python hook\stage50_ui.py paste <text>                       (clipboard + Ctrl+V)
#   python hook\stage50_ui.py type <text>                        (unicode keybd_event per char)
#   python hook\stage50_ui.py drag <x1> <y1> <x2> <y2>
#   python hook\stage50_ui.py shot <path.png>
#   python hook\stage50_ui.py scroll <delta>                     (negative = down)
#   python hook\stage50_ui.py windows                            (enumerate visible top-level windows)
#   python hook\stage50_ui.py find <title-substring>             (print hwnd rect title class for matches)
#   python hook\stage50_ui.py focus <hwnd>                       (SetForegroundWindow)
import ctypes, sys, time, os
from ctypes import wintypes

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
user32.SetProcessDPIAware()

KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", ctypes.c_uint32), ("biWidth", ctypes.c_int32), ("biHeight", ctypes.c_int32),
        ("biPlanes", ctypes.c_uint16), ("biBitCount", ctypes.c_uint16), ("biCompression", ctypes.c_uint32),
        ("biSizeImage", ctypes.c_uint32), ("biXPelsPerMeter", ctypes.c_int32), ("biYPelsPerMeter", ctypes.c_int32),
        ("biClrUsed", ctypes.c_uint32), ("biClrImportant", ctypes.c_uint32),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", ctypes.c_uint32 * 3)]


def click(x, y, double=False):
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.15)
    for _ in range(2 if double else 1):
        user32.mouse_event(0x0002, 0, 0, 0, 0)
        time.sleep(0.06)
        user32.mouse_event(0x0004, 0, 0, 0, 0)
        time.sleep(0.08 if double else 0.0)


def key(vk):
    user32.keybd_event(vk, 0, 0, 0)
    time.sleep(0.04)
    user32.keybd_event(vk, 0, KEYEVENTF_KEYUP, 0)
    time.sleep(0.04)


def combo(mods, vk):
    for m in mods:
        user32.keybd_event(m, 0, 0, 0)
    time.sleep(0.06)
    key(vk)
    for m in reversed(mods):
        user32.keybd_event(m, 0, KEYEVENTF_KEYUP, 0)
    time.sleep(0.06)


def set_clipboard(text):
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE = 0x0002
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    user32.SetClipboardData.argtypes = [wintypes.UINT, ctypes.c_void_p]
    data = ctypes.create_unicode_buffer(text)
    size = ctypes.sizeof(data)
    h = kernel32.GlobalAlloc(GMEM_MOVEABLE, size)
    p = kernel32.GlobalLock(h)
    ctypes.memmove(p, data, size)
    kernel32.GlobalUnlock(h)
    for _ in range(20):
        if user32.OpenClipboard(None):
            break
        time.sleep(0.05)
    user32.EmptyClipboard()
    user32.SetClipboardData(CF_UNICODETEXT, h)
    user32.CloseClipboard()


def type_unicode(text):
    for ch in text:
        for flag in (KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP):
            user32.keybd_event(0, ord(ch), flag, 0)
            time.sleep(0.008)


def shot(path):
    import zlib, struct
    gdi32 = ctypes.windll.gdi32
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    user32.SetProcessDPIAware()
    w = user32.GetSystemMetrics(0)
    h = user32.GetSystemMetrics(1)
    hdc = user32.GetDC(0)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmi = BITMAPINFO()
    bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bmi.bmiHeader.biWidth = w
    bmi.bmiHeader.biHeight = -h
    bmi.bmiHeader.biPlanes = 1
    bmi.bmiHeader.biBitCount = 32
    bmi.bmiHeader.biCompression = 0
    bmi.bmiHeader.biSizeImage = w * h * 4
    buf = ctypes.create_string_buffer(bmi.bmiHeader.biSizeImage)
    bmp = gdi32.CreateDIBSection(hdc, ctypes.byref(bmi), 0, None, None, 0)
    gdi32.SelectObject(mem, bmp)
    gdi32.BitBlt(mem, 0, 0, w, h, hdc, 0, 0, 0x00CC0020)
    gdi32.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(bmi), 0)
    data = bytearray(buf.raw)
    # BGRA -> RGBA
    for i in range(0, len(data), 4):
        data[i], data[i + 2] = data[i + 2], data[i]
    raw = bytes(data)

    def chunk(tag, payload):
        c = struct.pack('>I', len(payload)) + tag + payload
        return c + struct.pack('>I', zlib.crc32(tag + payload) & 0xffffffff)

    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
    rows = b''
    stride = w * 4
    for y in range(h):
        rows += b'\x00' + raw[y * stride:(y + 1) * stride]
    png += chunk(b'IDAT', zlib.compress(rows, 6))
    png += chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(0, hdc)
    print('shot saved:', path, os.path.getsize(path), 'bytes', w, 'x', h)


def enum_windows():
    res = []
    @ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, lparam):
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                cls = ctypes.create_unicode_buffer(256)
                user32.GetClassNameW(hwnd, cls, 256)
                rect = wintypes.RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                res.append((hwnd, buf.value, cls.value, rect.left, rect.top, rect.right, rect.bottom))
        return True
    user32.EnumWindows(cb, 0)
    return res


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'shot':
        shot(sys.argv[2])
    elif cmd == 'click':
        click(int(sys.argv[2]), int(sys.argv[3]))
    elif cmd == 'dclick':
        click(int(sys.argv[2]), int(sys.argv[3]), double=True)
    elif cmd == 'move':
        user32.SetCursorPos(int(sys.argv[2]), int(sys.argv[3]))
    elif cmd == 'key':
        for a in sys.argv[2:]:
            key(int(a, 16))
    elif cmd == 'combo':
        mods = [int(a, 16) for a in sys.argv[2:-1]]
        combo(mods, int(sys.argv[-1], 16))
    elif cmd == 'paste':
        set_clipboard(sys.argv[2])
        time.sleep(0.15)
        combo([0x11], 0x56)
    elif cmd == 'type':
        type_unicode(sys.argv[2])
    elif cmd == 'drag':
        x1, y1, x2, y2 = map(int, sys.argv[2:6])
        user32.SetCursorPos(x1, y1)
        time.sleep(0.12)
        user32.mouse_event(0x0002, 0, 0, 0, 0)
        time.sleep(0.12)
        steps = 12
        for i in range(1, steps + 1):
            user32.SetCursorPos(x1 + (x2 - x1) * i // steps, y1 + (y2 - y1) * i // steps)
            time.sleep(0.03)
        user32.mouse_event(0x0004, 0, 0, 0, 0)
        time.sleep(0.1)
    elif cmd == 'scroll':
        user32.mouse_event(0x0800, 0, 0, int(sys.argv[2]) * 120, 0)
        time.sleep(0.15)
    elif cmd == 'windows':
        for hwnd, title, cls, l, t, r, b in enum_windows():
            print(f'{hwnd}\t[{cls}]\t({l},{t})-({r},{b})\t{title[:80]}')
    elif cmd == 'find':
        needle = sys.argv[2]
        for hwnd, title, cls, l, t, r, b in enum_windows():
            if needle.lower() in title.lower():
                print(f'{hwnd}\t[{cls}]\t({l},{t})-({r},{b})\t{title[:80]}')
    elif cmd == 'focus':
        user32.SetForegroundWindow(int(sys.argv[2]))
        time.sleep(0.3)
    else:
        print('unknown command:', cmd)
        sys.exit(2)


if __name__ == '__main__':
    main()
