# stage49_ui.py -- real Win32 mouse/keyboard driver + full-screen screenshot helper (stage 49)
# usage:
#   python hook\stage49_ui.py click <x> <y>
#   python hook\stage49_ui.py dclick <x> <y>
#   python hook\stage49_ui.py move <x> <y>
#   python hook\stage49_ui.py key <vk_hex> [<vk_hex> ...]        (press+release sequence)
#   python hook\stage49_ui.py combo ctrl <vk_hex>                (hold ctrl, press vk, release)
#   python hook\stage49_ui.py paste <text>                       (clipboard + Ctrl+V)
#   python hook\stage49_ui.py type <text>                        (unicode keybd_event per char)
#   python hook\stage49_ui.py drag <x1> <y1> <x2> <y2>
#   python hook\stage49_ui.py shot <path.png>
#   python hook\stage49_ui.py scroll <delta>                     (negative = down)
import ctypes, sys, time, os
from ctypes import wintypes

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
user32.SetProcessDPIAware()

KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004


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


def drag(x1, y1, x2, y2):
    user32.SetCursorPos(int(x1), int(y1))
    time.sleep(0.15)
    user32.mouse_event(0x0002, 0, 0, 0, 0)
    time.sleep(0.1)
    steps = 12
    for i in range(1, steps + 1):
        x = int(x1 + (x2 - x1) * i / steps)
        y = int(y1 + (y2 - y1) * i / steps)
        user32.SetCursorPos(x, y)
        time.sleep(0.03)
    time.sleep(0.1)
    user32.mouse_event(0x0004, 0, 0, 0, 0)
    time.sleep(0.1)


def shot(path):
    from PIL import ImageGrab
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    ImageGrab.grab().save(path)
    print("SHOT", path)


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "click":
        click(int(sys.argv[2]), int(sys.argv[3]))
    elif cmd == "dclick":
        click(int(sys.argv[2]), int(sys.argv[3]), True)
    elif cmd == "move":
        user32.SetCursorPos(int(sys.argv[2]), int(sys.argv[3]))
    elif cmd == "key":
        for a in sys.argv[2:]:
            key(int(a, 16))
    elif cmd == "combo":
        modmap = {"ctrl": 0x11, "shift": 0x10, "alt": 0x12}
        mods = [modmap[m] for m in sys.argv[2].split("+")]
        combo(mods, int(sys.argv[3], 16))
    elif cmd == "paste":
        set_clipboard(sys.argv[2])
        time.sleep(0.2)
        combo([0x11], 0x56)
    elif cmd == "type":
        type_unicode(sys.argv[2])
    elif cmd == "drag":
        drag(int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]))
    elif cmd == "shot":
        shot(sys.argv[2])
    elif cmd == "scroll":
        user32.mouse_event(0x0800, 0, 0, int(sys.argv[2]), 0)
    print("OK", cmd)
