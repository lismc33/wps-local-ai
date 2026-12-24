# -*- coding: utf-8 -*-
"""wps_ai_hook.py — WPS AI 换脑 Hook 启动器（stage24 定稿版；stage29 加固：自日志 + 退出原因 + 容错）。

相对 stage23 的关键修正：
  * 加载 hook\\stage24_rewrite.js（sret=a[1]、service 精确白名单、非白名单零接触）。
    stage23 的 wps_ai_hook.js / stage23_rewrite.js 会把网关指针写进 KDomainMgr 单例
    （把 a[0] 误当 sret），导致 account / drivekdocscn 全部被改写成 127.0.0.1 —— 已废弃。
  * 挂接策略：轮询所有 wps.exe，**每个 pid 只 attach 一次**（不做 attach/detach 探测，
    避免启动竞态把 WPS 打成 0xc0000409）；脚本内部自带 ksolite 轮询，
    因此「生成 webview 临时进程」创建后 1 秒内即可挂上，稳态主程序同时挂接。
  * 无目标进程时打印明确等待提示并持续等待，**绝不静默退出**。
  * 死进程自动 detach + 关闭日志句柄。

stage29 加固（stage28 两次「静默退出、无 stderr」的排障结论）：
  * stdout/stderr 同时 Tee 到 hook\\hook_runner.out.log / hook_runner.err.log（2 MB × 3 轮转）；
  * 任何未捕获异常 / 退出都在 hook\\hook_runner.exit.log 写明时间、类型、原因、traceback；
  * frida enumerate_processes 瞬时错误不再杀死 runner：记录并 2s 后重试；
  * 向已关闭控制台 print 失败（OSError/ValueError）不再抛出。

用法:
  python wps_ai_hook.py [--seconds 0] [--no-p1] [--only-pid N]
日志: hook\\stage24_rewrite_<pid>.log（注入脚本） / hook_runner.*.log（runner 自身）
"""
import argparse
import atexit
import json
import os
import sys
import time
import traceback

import os as _dsh_os
sys.path.insert(0, _dsh_os.path.join(_dsh_os.path.dirname(_dsh_os.path.dirname(_dsh_os.path.abspath(__file__))), 'runtime', 'python312'))
if not _dsh_os.path.isdir(sys.path[0]):
    sys.path.insert(0, r'D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\python312')
import frida  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
JS = os.path.join(HERE, 'stage24_rewrite.js')
STAGE31_JS = os.path.join(HERE, 'stage31_network.js')
WD_HEARTBEAT = os.path.join(HERE, 'hook_watchdog.heartbeat')
WD_SCRIPT = os.path.join(HERE, 'hook_watchdog.ps1')
LOG_PREFIX = 'stage24_rewrite_'
OUT_LOG = os.path.join(HERE, 'hook_runner.out.log')
ERR_LOG = os.path.join(HERE, 'hook_runner.err.log')
EXIT_LOG = os.path.join(HERE, 'hook_runner.exit.log')
PID_FILE = os.path.join(HERE, 'hook.pid')
DEFAULT_STOP_FILE = os.path.join(HERE, 'hook.stop')
SELFCHECK_PATH = os.path.join(HERE, 'selfcheck.json')
TARGETS = {'wps.exe', 'et.exe', 'wpspdf.exe', 'wpp.exe'}
MAX_LOG_BYTES = 2 * 1024 * 1024
MAX_LOG_KEEP = 3
MAX_STALE_PIDS = 50
selfchecks = {}  # pid -> hooks dict（stage32 启动自检汇总）
attached_pids = set()  # stage33：当前已 attach 的 pid 集合（write_selfcheck 据此收敛）
shim_enabled = True  # main() 中按 --no-shim / DSH_SHIM_DISABLE 更新
pollution = {'account': False, 'drivekdocscn': False}
stale_pids = []  # stage33/34：被剔除出 selfcheck 的历史 pid（FIFO 上限 MAX_STALE_PIDS，不参与判定）
_exit_logged = False


def pid_alive(pid):
    """Windows 下零依赖的存活探测：OpenProcess 成功且退出码仍为 STILL_ACTIVE(259)。"""
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        h = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not h:
            return False
        try:
            code = ctypes.c_ulong(0)
            if not k32.GetExitCodeProcess(h, ctypes.byref(code)):
                return False
            return code.value == 259
        finally:
            k32.CloseHandle(h)
    except Exception:
        return True  # 探测失败按存活处理，宁可多报不误删


def write_selfcheck():
    """把各 pid 的 hook 点自检结果汇总为 hook\\selfcheck.json（/api/hook-status 读取）。

    stage33 收敛规则（修「自检永久 OK」盲点）：
      * pids 只保留 **当前 attached 且存活** 的 pid；死 pid 移入 stalePids，不再参与判定；
      * hooks[k] = 任一存活 pid 命中即 true；全部 n/a 才记 n/a；否则 false；
      * 每次 attach/detach/selfcheck/pollution 事件都重算，不累积历史。
    """
    try:
        stopping = os.path.exists(DEFAULT_STOP_FILE)
        for pid in list(selfchecks):
            # attached_pids 在 script.load() 之前就已加入（见 main），因此这里只需判存活；
            # 若 pid 尚未登记（极端竞态），同样视为陈旧，下一轮 attach 会重新上报。
            # 优雅停止时 finally 已清空 attached_pids：这不是「陈旧」，不写入 stalePids。
            if stopping:
                selfchecks.pop(pid, None)
                continue
            if pid not in attached_pids or not pid_alive(pid):
                selfchecks.pop(pid, None)
                if pid not in stale_pids:
                    stale_pids.append(pid)
        stale_pids[:] = [p for p in stale_pids if not (p in attached_pids and pid_alive(p))]
        if len(stale_pids) > MAX_STALE_PIDS:
            del stale_pids[:-MAX_STALE_PIDS]
        keys = []
        for pid in sorted(selfchecks):
            for k in selfchecks[pid]:
                if k not in keys:
                    keys.append(k)
        merged = {}
        for k in keys:
            if not selfchecks:
                merged[k] = 'n/a'   # 没有任何存活挂接进程：无法判定
                continue
            vals = [selfchecks[pid].get(k) for pid in selfchecks]
            non_na = [v for v in vals if v is not None and v != 'n/a']
            if not non_na:
                merged[k] = 'n/a'
            elif any(v is False for v in non_na):
                merged[k] = False
            elif any(v is True or (isinstance(v, int) and not isinstance(v, bool) and v > 0) for v in non_na):
                merged[k] = True
            elif all(v == 'diag' for v in non_na):
                merged[k] = 'diag'  # stage42/44：只读权益诊断探针已挂（合法态，不算失败）
            elif all(v == 'off' for v in non_na):
                merged[k] = 'off'   # stage42/44：诊断开关关闭（合法态，不算失败）
            elif any(v == 'diag' for v in non_na) and all(v in ('diag', 'off') for v in non_na):
                merged[k] = 'diag'
            else:
                merged[k] = False
        payload = {
            'at': time.strftime('%Y-%m-%dT%H:%M:%S'),
            'pids': sorted(selfchecks),
            'stalePids': list(stale_pids),
            'hooks': merged,
            'perPid': {str(pid): selfchecks[pid] for pid in sorted(selfchecks)},
            'accountPolluted': pollution['account'],
            'drivekdocscnPolluted': pollution['drivekdocscn'],
            'shimEnabled': shim_enabled,
            'converged': True,
        }
        with open(SELFCHECK_PATH, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
    except Exception as e:
        try:
            print('[wps_ai_hook] selfcheck write failed: %s' % e, flush=True)
        except Exception:
            pass


# ------------------------------------------------------------------
# runner 自日志
# ------------------------------------------------------------------
def _rotate(path):
    try:
        if not os.path.exists(path) or os.path.getsize(path) < MAX_LOG_BYTES:
            return
        for i in range(MAX_LOG_KEEP - 1, 0, -1):
            src = '%s.%d' % (path, i)
            dst = '%s.%d' % (path, i + 1)
            if os.path.exists(src):
                if i + 1 > MAX_LOG_KEEP:
                    os.remove(src)
                else:
                    os.replace(src, dst)
        os.replace(path, '%s.1' % path)
    except Exception:
        pass


class _Tee(object):
    """把写入同时送到控制台与滚动文件；控制台已关闭时静默忽略。"""

    def __init__(self, console, path):
        self._console = console
        self._path = path
        self._fh = open(path, 'a', encoding='utf-8', buffering=1)

    def write(self, s):
        try:
            if self._console is not None:
                try:
                    self._console.write(s)
                    self._console.flush()
                except (OSError, ValueError, AttributeError):
                    self._console = None
            self._fh.write(s)
        except (OSError, ValueError):
            pass

    def flush(self):
        for h in (self._console, self._fh):
            try:
                if h is not None:
                    h.flush()
            except (OSError, ValueError, AttributeError):
                pass

    def fileno(self):
        return self._fh.fileno()

    def isatty(self):
        try:
            return bool(self._console is not None and self._console.isatty())
        except Exception:
            return False


def write_exit(reason, exc=None):
    """退出原因落盘：stage28 的「无 stderr」排障点由这里闭合。"""
    global _exit_logged
    _exit_logged = True
    line = '%s exit reason=%s' % (time.strftime('%Y-%m-%d %H:%M:%S'), reason)
    if exc is not None:
        line += ' type=%s msg=%s' % (type(exc).__name__, str(exc)[:300])
        tb = traceback.format_exc()
        if tb and tb.strip() != 'NoneType: None':
            line += '\n' + tb
    try:
        with open(EXIT_LOG, 'a', encoding='utf-8') as f:
            f.write(line.rstrip() + '\n')
    except Exception:
        pass
    try:
        print('[wps_ai_hook] ' + line.split('\n')[0], flush=True)
    except Exception:
        pass


def register_pid():
    """stage33：runner 自己登记 hook.pid（原先只由 watchdog 通过 WMI 回填，有数秒延迟/漏写）。"""
    try:
        with open(PID_FILE, 'w', encoding='ascii') as f:
            f.write('%d\n' % os.getpid())
    except Exception as e:
        print('[wps_ai_hook] hook.pid write failed: %s' % e, flush=True)


def cleanup_pid():
    """stage34：优雅退出时清理 hook.pid（仅删除本进程登记的 PID，避免残留死 PID）。"""
    try:
        if os.path.exists(PID_FILE):
            with open(PID_FILE, 'r', encoding='ascii', errors='ignore') as f:
                raw = f.read().strip()
            if not raw or raw == str(os.getpid()):
                os.remove(PID_FILE)
    except Exception:
        pass


def heartbeat_dead():
    """心跳文件存在但 pid 已死，或文件不存在/不可读 → True。"""
    if os.path.exists(DEFAULT_STOP_FILE):
        return False
    try:
        with open(WD_HEARTBEAT, 'r', encoding='utf-8-sig') as f:
            hb = json.load(f)
        pid = int(hb.get('pid') or 0) or None
        return not (pid and pid_alive(pid))
    except Exception:
        return True


def ensure_watchdog():
    """stage33 双保险：runner 启动时检查 watchdog 心跳；pid 已死且无 stop 文件 → 重新拉起 watchdog。
    这样 runner/watchdog 互为守护，任一方被 kill 都能在下一次轮询内恢复（显式 stop 除外）。"""
    try:
        if os.path.exists(DEFAULT_STOP_FILE):
            return 'stop-file-present'
        if not heartbeat_dead():
            return 'alive'
        pid = None
        ts = None
        try:
            with open(WD_HEARTBEAT, 'r', encoding='utf-8-sig') as f:
                hb = json.load(f)
            pid = int(hb.get('pid') or 0) or None
            ts = hb.get('tsUtc')
        except Exception:
            pid = None
        if pid and pid_alive(pid):
            return 'alive pid=%s ts=%s' % (pid, ts)
        if os.name != 'nt':
            return 'skipped (not windows)'
        print('[wps_ai_hook] watchdog heartbeat missing/dead (pid=%s ts=%s) -> relaunching hook_watchdog.ps1'
              % (pid, ts), flush=True)
        import subprocess
        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = 7  # SW_SHOWMINNOACTIVE
        subprocess.Popen(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                          '-File', WD_SCRIPT], cwd=HERE, startupinfo=startup,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        return 'relaunched'
    except Exception as e:
        print('[wps_ai_hook] ensure_watchdog failed: %s' % e, flush=True)
        return 'error: %s' % e


def main():
    global shim_enabled
    ap = argparse.ArgumentParser()
    ap.add_argument('--seconds', type=int, default=0, help='0 = 常驻直到 Ctrl+C')
    ap.add_argument('--no-p1', action='store_true', help='关闭 kbasewebapi+0x442f0 层')
    ap.add_argument('--only-pid', type=int, default=0, help='只挂指定 pid（调试用）')
    ap.add_argument('--stop-file', default=DEFAULT_STOP_FILE, help='存在即优雅卸载并退出')
    ap.add_argument('--p2-selftest', action='store_true', help='隔离构造一条非白名单 URL，验证 blocked 计数')
    ap.add_argument('--no-shim', action='store_true',
                    help='stage32 归因实验：不安装 stage31 主世界 fetch shim（也可用 DSH_SHIM_DISABLE=1）')
    ap.add_argument('--ent-diag', action='store_true',
                    help='stage42/44 只读权益诊断：对 ksolite 5 个权益导出及 ENT DIAG2 探针做只读 attach（也可用 DSH_ENT_DIAG=1）')
    ap.add_argument('--ent-diag2', action='store_true',
                    help='stage44 只读权益诊断2：仅启用 getDomainFromUrl/QtPost/kcopilotentrylite 探针（也可用 DSH_ENT_DIAG2=1）')
    ap.add_argument('--no-ent-rewrite', action='store_true',
                    help='stage45：关闭 P0 personalaibus 调用方限定改写（也可用 DSH_ENT_REWRITE=0）')
    ap.add_argument('--idle-exit-seconds', type=int, default=60,
                    help='stage34/44：连续无存活 WPS 进程(wps/et/wpspdf/wpp)达到该秒数后优雅退出交由 watchdog 待机（默认 60；0 表示禁用）')
    args = ap.parse_args()

    with open(JS, 'r', encoding='utf-8') as f:
        source = f.read()
    if os.path.exists(STAGE31_JS):
        with open(STAGE31_JS, 'r', encoding='utf-8') as f:
            source += '\n;\n/* stage31: same Frida script/session, no parallel probe attach. */\n' + f.read()
    source = source.replace('/*__P1_ENABLED__*/ true /*__END__*/',
                            '/*__P1_ENABLED__*/ %s /*__END__*/' % ('false' if args.no_p1 else 'true'))
    source = source.replace('/*__P2_SELFTEST__*/ false /*__END__*/',
                            '/*__P2_SELFTEST__*/ %s /*__END__*/' % ('true' if args.p2_selftest else 'false'))
    shim_enabled = not (args.no_shim or os.environ.get('DSH_SHIM_DISABLE') == '1')
    ent_rewrite = not (args.no_ent_rewrite or os.environ.get('DSH_ENT_REWRITE') == '0')
    ent_diag = bool(args.ent_diag or os.environ.get('DSH_ENT_DIAG') == '1')
    ent_diag2 = bool(ent_diag or args.ent_diag2 or os.environ.get('DSH_ENT_DIAG2') == '1')
    source = source.replace('/*__SHIM_ENABLED__*/ true /*__END__*/',
                            '/*__SHIM_ENABLED__*/ %s /*__END__*/' % ('true' if shim_enabled else 'false'))
    source = source.replace('/*__ENT_REWRITE__*/ true /*__END__*/',
                            '/*__ENT_REWRITE__*/ %s /*__END__*/' % ('true' if ent_rewrite else 'false'))
    source = source.replace('/*__ENT_DIAG__*/ false /*__END__*/',
                            '/*__ENT_DIAG__*/ %s /*__END__*/' % ('true' if ent_diag else 'false'))
    source = source.replace('/*__ENT_DIAG2__*/ false /*__END__*/',
                            '/*__ENT_DIAG2__*/ %s /*__END__*/' % ('true' if ent_diag2 else 'false'))

    dev = frida.get_local_device()
    attached = {}
    deadline = time.time() + args.seconds if args.seconds > 0 else None
    announced_no_target = False
    last_wait_print = 0.0
    enum_failures = 0
    last_converge = 0.0

    def wps_pids():
        nonlocal enum_failures
        try:
            pids = {p.pid for p in dev.enumerate_processes() if p.name.lower() in TARGETS}
            enum_failures = 0
            return pids
        except Exception as e:  # frida 瞬时错误（设备忙 / 目标退出竞态）不应杀死 runner
            enum_failures += 1
            print('[wps_ai_hook] enumerate_processes failed (%d): %s' % (enum_failures, e), flush=True)
            return None

    def make_handler(lf):
        def on_message(m, d):
            try:
                if m.get('type') == 'send':
                    p = m.get('payload')
                    if isinstance(p, dict) and p.get('type') == 'selfcheck':
                        sc = p.get('selfcheck') or {}
                        hooks = sc.get('hooks') or {}
                        bad = [k for k, v in hooks.items() if v is False]
                        selfchecks[int(p.get('pid') or 0)] = hooks
                        lf.write('[selfcheck] pid=%s bad=%s\n' % (p.get('pid'), bad or 'none'))
                        print('[selfcheck] pid=%s hooks=%d bad=%s'
                              % (p.get('pid'), len(hooks), bad or 'none'), flush=True)
                        write_selfcheck()
                    elif isinstance(p, dict) and p.get('type') == 'log':
                        msg = str(p.get('msg'))
                        lf.write('%s\n' % msg)
                        if '[P0 POLLUTION]' in msg:
                            if 'account=' in msg:
                                pollution['account'] = True
                            if 'drivekdocscn=' in msg:
                                pollution['drivekdocscn'] = True
                            write_selfcheck()
                            print('[wps_ai_hook] WARNING: %s' % msg, flush=True)
                    else:
                        lf.write('[msg] %s\n' % json.dumps(p, ensure_ascii=False, default=str)[:400])
                elif m.get('type') == 'error':
                    lf.write('[script-error] %s\n' % m.get('stack', m))
            except Exception as e:
                try:
                    lf.write('[log-error] %s\n' % e)
                except Exception:
                    pass
        return on_message

    print('[wps_ai_hook] stage24 启动：P0=getDomainUrl(sret=a[1], 精确白名单) P1=%s shim=%s ent_rewrite=%s idle_exit=%s pid=%d'
          % ('off' if args.no_p1 else 'on', 'on' if shim_enabled else 'OFF',
             'on' if ent_rewrite else 'OFF',
             ('%ds' % args.idle_exit_seconds) if args.idle_exit_seconds > 0 else 'off', os.getpid()), flush=True)
    if ent_diag:
        print('[wps_ai_hook] stage42 ENT DIAG=ON: read-only privilege probes on ksolite exports (no retval/param mutation)', flush=True)
    if ent_diag2:
        print('[wps_ai_hook] stage44 ENT DIAG2=ON: read-only probes on getDomainFromUrl/QtPost/kcopilotentrylite (no retval/param mutation)', flush=True)
    if args.idle_exit_seconds > 0:
        print('[wps_ai_hook] 等待 WPS 进程（wps.exe/et.exe/wpspdf.exe/wpp.exe，含生成 webview）… 连续 %ds 无 WPS 将优雅退出交由 watchdog 待机'
              % args.idle_exit_seconds, flush=True)
    else:
        print('[wps_ai_hook] 等待 WPS 进程（wps.exe/et.exe/wpspdf.exe/wpp.exe，含生成 webview）… 无目标时持续等待，不会退出', flush=True)
    register_pid()
    print('[wps_ai_hook] watchdog check: %s' % ensure_watchdog(), flush=True)
    last_wd_check = time.time()
    wd_dead_ticks = 0
    no_wps_since = None
    exited_by = None

    try:
        while deadline is None or time.time() < deadline:
            if os.path.exists(args.stop_file):
                print('[wps_ai_hook] 收到 stop 文件，开始逐个 script.unload/session.detach: %s'
                      % args.stop_file, flush=True)
                exited_by = 'stop'
                write_exit('graceful stop file: %s' % args.stop_file)
                break
            raw_pids = wps_pids()
            if raw_pids is None:
                time.sleep(2.0)
                continue
            if not raw_pids:
                now = time.time()
                if no_wps_since is None:
                    no_wps_since = now
                elif args.idle_exit_seconds > 0 and (now - no_wps_since) >= args.idle_exit_seconds:
                    idle_elapsed = now - no_wps_since
                    print('[wps_ai_hook] 连续 %.1fs 无存活 WPS 进程(wps/et/wpspdf/wpp)（>= idle-exit-seconds=%d），优雅退出交由 watchdog 待机'
                          % (idle_elapsed, args.idle_exit_seconds), flush=True)
                    exited_by = 'idle-no-wps'
                    write_exit('idle-no-wps (no live wps/et/wpspdf/wpp for %.1fs >= %ds)'
                               % (idle_elapsed, args.idle_exit_seconds))
                    break
            else:
                no_wps_since = None

            pids = {p for p in raw_pids if p == args.only_pid} if args.only_pid else raw_pids

            if not pids:
                now = time.time()
                if not announced_no_target or (now - last_wait_print) > 30:
                    print('[wps_ai_hook] 当前没有 WPS 进程（wps/et/wpspdf/wpp）运行 —— 请打开 WPS（打开任意文档/表格/演示/PDF）。'
                          '持续等待中…', flush=True)
                    announced_no_target = True
                    last_wait_print = now
            else:
                announced_no_target = False
                for pid in pids:
                    if pid in attached:
                        continue
                    try:
                        session = frida.attach(pid)
                        log_path = os.path.join(HERE, '%s%d.log' % (LOG_PREFIX, pid))
                        logf = open(log_path, 'a', encoding='utf-8', buffering=1)
                        logf.write('\n===== attach %d %s =====\n'
                                   % (pid, time.strftime('%Y-%m-%d %H:%M:%S')))
                        script = session.create_script(source)
                        script.on('message', make_handler(logf))
                        attached_pids.add(pid)   # 必须先于 script.load()：脚本加载期同步上报 selfcheck
                        script.load()
                        attached[pid] = (session, script, logf)
                        print('[attached+hooked] pid=%d -> %s'
                              % (pid, os.path.basename(log_path)), flush=True)
                        write_selfcheck()
                    except Exception as e:
                        attached_pids.discard(pid)
                        print('[attach fail] pid=%d: %s' % (pid, e), flush=True)

            alive = wps_pids()
            if alive is not None:
                for pid in list(attached):
                    if pid not in alive:
                        session, script, logf = attached.pop(pid)
                        for closer in (script.unload, session.detach, logf.close):
                            try:
                                closer()
                            except Exception:
                                pass
                        attached_pids.discard(pid)
                        print('[detached] dead pid=%d' % pid, flush=True)
                        write_selfcheck()
            # stage33：即使没有 attach/detach，也每 5s 做一次存活收敛（kill 子进程后下一轮询内 selfcheck 收敛）
            now = time.time()
            if now - last_converge >= 5.0:
                last_converge = now
                if selfchecks and (len(selfchecks) != len(attached_pids)
                                   or any(not pid_alive(p) for p in selfchecks)):
                    write_selfcheck()
            # stage33 双保险：watchdog 被 kill 后，runner 在下一次 5s 节拍内重新拉起（显式 stop 除外）
            if now - last_wd_check >= 5.0:
                last_wd_check = now
                # 连续两个 5s 节拍都判定心跳死亡才重启，避免「新 watchdog 尚未写心跳」窗口内重复拉起
                if heartbeat_dead():
                    wd_dead_ticks += 1
                else:
                    wd_dead_ticks = 0
                r = ensure_watchdog() if wd_dead_ticks >= 2 else 'alive'
                if r == 'relaunched':
                    wd_dead_ticks = 0
                    print('[wps_ai_hook] watchdog was dead -> relaunched (periodic check)', flush=True)
            time.sleep(1.0)
        if exited_by is None:
            write_exit('normal: --seconds %d elapsed' % args.seconds)
    except KeyboardInterrupt:
        print('[wps_ai_hook] 收到 Ctrl+C，正在卸载 Hook…', flush=True)
        write_exit('KeyboardInterrupt (Ctrl+C / console closed)')
    except BaseException as e:  # SystemExit / frida.TransportError / 任何未预期异常
        write_exit('unexpected exception', e)
        raise
    finally:
        for pid, (session, script, logf) in list(attached.items()):
            print('[unloading] pid=%d script.unload -> session.detach' % pid, flush=True)
            for name, closer in (('script.unload', script.unload),
                                 ('session.detach', session.detach),
                                 ('log.close', logf.close)):
                try:
                    closer()
                except Exception as e:
                    print('[unload warning] pid=%d %s: %s' % (pid, name, e), flush=True)
            attached.pop(pid, None)
            attached_pids.discard(pid)
            print('[unloaded] pid=%d' % pid, flush=True)
        cleanup_pid()
    write_selfcheck()
    print('[wps_ai_hook] done（已挂接 %d 个进程已全部卸载）' % len(attached), flush=True)


if __name__ == '__main__':
    _rotate(OUT_LOG)
    _rotate(ERR_LOG)
    sys.stdout = _Tee(sys.__stdout__, OUT_LOG)
    sys.stderr = _Tee(sys.__stderr__, ERR_LOG)
    atexit.register(lambda: (None if _exit_logged else write_exit(
        'process exit (atexit) code=%s' % getattr(sys, 'exit_code', lambda: 'n/a')())))
    try:
        main()
    except SystemExit as e:
        write_exit('SystemExit code=%s' % e.code)
        raise
