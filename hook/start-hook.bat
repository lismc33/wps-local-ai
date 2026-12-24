@echo off
rem start-hook.bat - WPS AI hook launcher (stage24 + stage29 watchdog + stage34 WPS gating + stage37 portable fallback).
rem Strictly ASCII-only: all paths are derived dynamically from %~dp0 / %APPDATA%.
setlocal enabledelayedexpansion
set "HOOK=%~dp0"
set "ROOT=%HOOK%.."
set "PY=%ROOT%\runtime\python\python.exe"
if not exist "%PY%" set "PY=%APPDATA%\uv\python\cpython-3.12.14-windows-x86_64-none\python.exe"
if not exist "%PY%" set "PY=python"
set "PYTHONPATH=%ROOT%\runtime\python312"
set "NODE=%ROOT%\runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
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
echo   start  - ensure gateway is UP, then launch WPS-gated watchdog (and runner if wps/et/wpspdf/wpp is running)
echo   status - gateway + hook/watchdog heartbeat/attached PIDs + P0/P1/pollution + selfcheck consistency (yellow = warning)
echo   stop   - stop watchdog first, then unload hook serially (WPS itself is untouched)
exit /b 1

:probe_gateway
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
  start "wps-local-ai-gateway" /min "%NODE%" "%ROOT%\gateway\server.mjs"
  ping -n 4 127.0.0.1 >nul
  call :probe_gateway
  if "%GW_UP%"=="1" (echo [start] gateway started) else (echo [start] gateway FAILED to start, check gateway\config.json)
)

rem Verify Python + Frida availability; degrade gracefully to Gateway+MCP if absent.
"%PY%" -c "import frida" >nul 2>nul
if errorlevel 1 (
  echo [start] [WARN] Python/Frida unavailable - native WPS AI panel hook skipped; Gateway + MCP mode is ready.
  exit /b 0
)

rem Stage34/37/44 WPS gating: if no WPS process (wps/et/wpspdf/wpp) is running, only launch watchdog (mode=idle-no-wps) instead of spawning an idle runner.
set "WPS_RUNNING=0"
for %%P in (wps.exe et.exe wpspdf.exe wpp.exe) do (
  if "!WPS_RUNNING!"=="0" (
    tasklist /FI "IMAGENAME eq %%P" /NH 2>nul | find /i "%%P" >nul
    if not errorlevel 1 set "WPS_RUNNING=1"
  )
)
if "!WPS_RUNNING!"=="0" (
  echo [start] no WPS process ^(wps/et/wpspdf/wpp^) running - skipping immediate runner launch; watchdog will stay in idle-no-wps standby until WPS starts.
) else (
  echo [start] WPS process detected ^(wps/et/wpspdf/wpp^) - ensuring stage24 hook runner is running ...
  powershell -NoProfile -Command "$r=@(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' }); if($r.Count -eq 0){ Start-Process -FilePath '%PY%' -ArgumentList @('%HOOK%wps_ai_hook.py') -WorkingDirectory '%HOOK%' -WindowStyle Minimized; Write-Output '[start] hook runner launched' } else { Write-Output ('[start] hook runner already running pid=' + ($r.ProcessId -join ',') + ' - not starting a second one') }"
  ping -n 4 127.0.0.1 >nul
  powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' } | ForEach-Object { Set-Content -Path '%PIDFILE%' -Value $_.ProcessId; Write-Output ('[start] hook pid=' + $_.ProcessId) }"
)

rem Watchdog relaunches hook/gateway if needed and enforces WPS gating (single-instance guard built in).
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
