"""Stage47 live driver: real Win32 mouse clicks + full-screen screenshot.
usage: python hook\stage47_live_click.py <shot_name> <wait_s> <x,y> [<x,y> ...]
Each click is followed by 1s. After the last click waits up to <wait_s> for a new
line in hook\gateway_model_calls.jsonl, then +3s, then saves hook\stage47_shots\<shot_name>.png
"""
import ctypes, os, sys, time
from PIL import ImageGrab

ctypes.windll.user32.SetProcessDPIAware()
u32 = ctypes.windll.user32
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG = os.path.join(ROOT, "hook", "gateway_model_calls.jsonl")


def n_lines():
    return len(open(LOG, encoding="utf-8").readlines()) if os.path.exists(LOG) else 0


def click(x, y):
    u32.SetCursorPos(int(x), int(y))
    time.sleep(0.12)
    u32.mouse_event(2, 0, 0, 0, 0)
    time.sleep(0.05)
    u32.mouse_event(4, 0, 0, 0, 0)
    time.sleep(1.0)


name, wait = sys.argv[1], int(sys.argv[2])
pts = [tuple(int(v) for v in a.split(",")) for a in sys.argv[3:]]
before = n_lines()
for p in pts:
    click(*p)
done = False
for i in range(wait):
    time.sleep(1)
    if n_lines() > before:
        print("model call logged after %ds" % (i + 1))
        done = True
        break
time.sleep(3 if done else 0)
os.makedirs(os.path.join(ROOT, "hook", "stage47_shots"), exist_ok=True)
out = os.path.join(ROOT, "hook", "stage47_shots", name + ".png")
ImageGrab.grab().save(out)
print("saved", out, "new_calls=%d" % (n_lines() - before))
