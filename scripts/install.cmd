@echo off
rem scripts\install.cmd - Single-entry one-click installer / uninstaller for WPS Local AI.
rem Strictly ASCII-only + CRLF for Windows PowerShell 5.1 compatibility.
setlocal
set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"

set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\install.ps1" %*
set "RC=%ERRORLEVEL%"

if "%~1"=="" (
  echo %CMDCMDLINE% | find /i "/c" >nul 2>&1
  if not errorlevel 1 pause
)

exit /b %RC%
