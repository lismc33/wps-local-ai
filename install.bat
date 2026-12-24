@echo off
rem install.bat - Portable installer / uninstaller entry for DSH WPS Local AI.
rem Strictly ASCII-only for Windows PowerShell 5.1 / multi-codepage compatibility.
setlocal
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\setup-portable.ps1" %*
set "RC=%ERRORLEVEL%"

rem Pause only when double-clicked from Explorer with no arguments
if "%~1"=="" (
  echo %CMDCMDLINE% | find /i "/c" >nul 2>&1
  if not errorlevel 1 pause
)

exit /b %RC%
