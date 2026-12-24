@echo off
setlocal
set "GW=http://127.0.0.1:8788"
powershell -NoProfile -Command "try{$r=Invoke-WebRequest -Uri '%GW%/api/health' -UseBasicParsing -TimeoutSec 3; if($r.StatusCode -eq 200){exit 0}else{exit 1}}catch{exit 1}"
if errorlevel 1 (
  echo [wps-local-ai] gateway is not running. Start it first: hook\start-hook.bat start
  pause
  exit /b 1
)
start "" "%GW%/api/ui/config"
exit /b 0
