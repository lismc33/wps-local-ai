@echo off
rem start-hook.bat - WPS AI hook launcher (stage24 + stage29 watchdog). ASCII-only on purpose:
rem the console code page may be 65001, so any GBK literal would be mangled.
rem All paths are derived from %~dp0 / %APPDATA% at run time.
setlocal enabledelayedexpansion
set "HOOK=%~dp0"
set "ROOT=%HOOK%.."
set "PY=%APPDATA%\uv\python\cpython-3.12.14-windows-x86_64-none\python.exe"
set "PYTHONPATH=D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\python312"
set "NODE=D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\node.exe"
set "GATEWAY=http://127.0.0.1:8788"
set "PIDFILE=%HOOK%hook.pid"
set "STOPFILE=%HOOK%hook.stop"

if "%1"=="" goto usage
if /i "%1"=="start"  goto do_start
if /i "%1"=="status" goto do_status
if /i "%1"=="stop"   goto do_stop
goto usage

:usage
echo usage: %~nx0 {start^|status^|stop}
echo   start  - probe gateway /v1/models first, reuse if up, then run stage24 hook + watchdog (both idempotent)
echo   status - gateway + hook/watchdog heartbeat/attached PIDs + P0/P1/pollution + selfcheck consistency (yellow = warning)
echo   stop   - stop watchdog first, then unload hook (WPS itself is untouched)
exit /b 1

:probe_gateway
rem stage29: retry 3 times - Windows PowerShell 5.1 cold start + Invoke-WebRequest can exceed the
rem timeout once; a false DOWN would spawn a redundant node (harmless: server.mjs exits 0 on
rem EADDRINUSE, but noisy).
set "GW_UP=0"
for /l %%i in (1,1,3) do (
  if "!GW_UP!"=="0" (
    powershell -NoProfile -Command "try{$r=Invoke-WebRequest -Uri '%GATEWAY%/v1/models' -TimeoutSec 8 -UseBasicParsing; if($r.StatusCode -eq 200){exit 0}else{exit 1}}catch{exit 1}"
    if not errorlevel 1 set "GW_UP=1"
  )
)
goto :eof

:do_start
if exist "%STOPFILE%" del /q "%STOPFILE%"
call :probe_gateway
if "%GW_UP%"=="1" (
  echo [start] gateway already UP ^(%GATEWAY%^) - reusing, not restarting
) else (
  echo [start] gateway DOWN, launching node gateway\server.mjs ...
  if not exist "%NODE%" set "NODE=node"
  start "dsh-wps-gateway" /min "%NODE%" "%ROOT%\gateway\server.mjs"
  ping -n 4 127.0.0.1 >nul
  call :probe_gateway
  if "%GW_UP%"=="1" (echo [start] gateway started) else (echo [start] gateway FAILED to start, check gateway\config.json)
)
if not exist "%PY%" (
  echo [start] python not found at %PY% - falling back to "python" on PATH
  set "PY=python"
)
echo [start] launching stage24 hook (resident, waits for wps.exe / generation webview) ...
rem runner tees its own stdout/stderr to hook_runner.out/err/exit.log (stage29).
rem Never start a second runner: a second runner would hook every wps.exe twice.
powershell -NoProfile -Command "$r=@(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' }); if($r.Count -eq 0){ Start-Process -FilePath '%PY%' -ArgumentList @('%HOOK%wps_ai_hook.py') -WorkingDirectory '%HOOK%' -WindowStyle Minimized; Write-Output '[start] hook runner launched' } else { Write-Output ('[start] hook runner already running pid=' + ($r.ProcessId -join ',') + ' - not starting a second one') }"
ping -n 4 127.0.0.1 >nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' } | ForEach-Object { Set-Content -Path '%PIDFILE%' -Value $_.ProcessId; Write-Output ('[start] hook pid=' + $_.ProcessId) }"
rem stage29/stage33: watchdog relaunches hook/gateway if they die (stop kills it first);
rem watchdog itself has a single-instance guard, so a redundant launch is harmless.
powershell -NoProfile -Command "$hb='%HOOK%hook_watchdog.heartbeat'; $w=$null; if(Test-Path -LiteralPath $hb){ try { $h=Get-Content -LiteralPath $hb -Raw -Encoding UTF8 | ConvertFrom-Json; if($h.pid){ $w=Get-Process -Id ([int]$h.pid) -ErrorAction SilentlyContinue; if($w -and $w.Id -eq $PID){ $w=$null } } } catch {} }; if(-not $w){ Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%HOOK%hook_watchdog.ps1\"' -WindowStyle Minimized; Write-Output '[start] watchdog launched' } else { Write-Output ('[start] watchdog already running pid=' + $w.Id) }"
echo [start] done. run "%~nx0 status" to inspect.
exit /b 0

:do_status
powershell -NoProfile -ExecutionPolicy Bypass -File "%HOOK%status-hook.ps1" -Gateway "%GATEWAY%"
exit /b %errorlevel%

:do_stop
echo [stop] signalling watchdog and runner; waiting for serial script.unload/session.detach ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%HOOK%stop-hook.ps1" -TimeoutSeconds 20
exit /b %errorlevel%
