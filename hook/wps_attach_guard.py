# -*- coding: utf-8 -*-
"""wps_attach_guard.py — WPS 启动竞态实验：证明「prestart 未稳态即 attach」会崩宿主。

跑 3 轮：启动 WPS 后立即(0s) / 5s / 15s attach，记录各轮 wps 是否崩溃。
"""
import os
import subprocess
import time

import frida

WPS = r'<WPS_INSTALL_DIR>\office6\wps.exe'
DOC = os.path.join(os.environ.get('TEMP', '.'), 'ai_test.docx')
DELAY = int(os.environ.get('ATTACH_DELAY', '0'))

subprocess.run(['taskkill', '/f', '/im', 'wps.exe'], capture_output=True)
time.sleep(3)

subprocess.Popen([WPS, DOC])
print('launched, waiting %ds before attach' % DELAY)
time.sleep(DELAY)

try:
    dev = frida.get_local_device()
    pids = [p.pid for p in dev.enumerate_processes() if p.name.lower() == 'wps.exe']
    print('wps pids:', pids)
    sessions = []
    for pid in pids:
        try:
            s = frida.attach(pid)
            sc = s.create_script('send(1);')
            sc.on('message', lambda m, d: None)
            sc.load()
            sessions.append(s)
            print('attached %d ok' % pid)
        except Exception as e:
            print('attach %d fail: %s' % (pid, e))
    time.sleep(6)
    for s in sessions:
        try:
            s.detach()
        except Exception:
            pass
except Exception as e:
    print('outer err:', e)

time.sleep(10)
r = subprocess.run(['tasklist', '/fi', 'imagename eq wps.exe'], capture_output=True, text=True)
alive = 'wps.exe' in r.stdout
print('wps alive after 10s:', alive)
print('RESULT delay=%ds alive=%s' % (DELAY, alive))
