# hook_watchdog.ps1 - keep the stage24 hook runner (wps_ai_hook.py) and the local gateway alive.
# Stage29 / task 4.2: stage28 saw the runner exit silently twice; without it new AI webviews
# resolve aiapichatserverv5 to the official cloud. This watchdog polls every N seconds and
# relaunches whatever is missing. It never touches WPS itself.
#
# Stage33 (self-healing, "double insurance"):
#   * every tick writes hook\hook_watchdog.heartbeat = {pid, tsUtc, runnerPid, interval}
#     -> status-hook.ps1 / /api/hook-status treat age > 60s or dead pid as YELLOW warning;
#   * wps_ai_hook.py checks the heartbeat at startup and relaunches the watchdog if it is gone
#     (so either side can resurrect the other; only an explicit hook.stop keeps both down);
#   * single-instance guard: if another live watchdog is detected this one exits immediately
#     (prevents duplicate relaunch storms after a manual `start` while one is already running).
#
# Lifecycle: start-hook.bat start  -> launches this script (minimized) if not already running
#            start-hook.bat stop   -> writes hook.stop; watchdog and runner exit without taskkill
# Log: hook\hook_watchdog.log (state transitions only; no cookies / tokens ever written here)
param(
  [int]$IntervalSeconds = 15,
  [string]$Gateway = 'http://127.0.0.1:8788'
)
$ErrorActionPreference = 'Continue'
$hook = $PSScriptRoot
$root = Split-Path -Parent $hook
$py = Join-Path $env:APPDATA 'uv\python\cpython-3.12.14-windows-x86_64-none\python.exe'
if (-not (Test-Path -LiteralPath $py)) { $py = 'python' }
$node = 'D:\AI agent\WPS AI\dsh-wps-local-ai\runtime\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = 'node' }
$log = Join-Path $hook 'hook_watchdog.log'
$pidFile = Join-Path $hook 'hook.pid'
$stopFile = Join-Path $hook 'hook.stop'
$hbFile = Join-Path $hook 'hook_watchdog.heartbeat'

function Wd-Log([string]$msg) {
  $line = ("{0} [watchdog] {1} - pid={2}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg, $PID)
  Write-Output $line
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch { }
}

function Get-HookProc {
  return @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' })
}
function Get-GatewayProc {
  return @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*gateway*server.mjs*' -or $_.CommandLine -like '*server.mjs*' })
}
function Get-OtherWatchdog {
  # stage33: trust the pid inside the heartbeat file. Hosts such as DSH start powershell
  # children whose command line also contains this script path; matching on CommandLine would
  # misclassify them as watchdogs (single-instance guard exits / stop times out).
  $others = @()
  try {
    if (Test-Path -LiteralPath $hbFile) {
      $hb = Get-Content -LiteralPath $hbFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($hb.pid -and [int]$hb.pid -ne $PID) {
        $p = Get-Process -Id ([int]$hb.pid) -ErrorAction SilentlyContinue
        if ($p) { $others = @($p) }
      }
    }
  } catch { }
  return $others
}
function Test-Gateway {
  try {
    $r = Invoke-WebRequest -Uri ($Gateway + '/v1/models') -TimeoutSec 5 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}
function Write-Heartbeat([int]$runnerPid) {
  try {
    $obj = [ordered]@{ pid = $PID; tsUtc = (Get-Date).ToUniversalTime().ToString('o'); runnerPid = $runnerPid; interval = $IntervalSeconds }
    $tmp = $hbFile + '.tmp'
    Set-Content -LiteralPath $tmp -Value ($obj | ConvertTo-Json -Compress) -Encoding UTF8
    Move-Item -LiteralPath $tmp -Destination $hbFile -Force
  } catch { }
}

# ---- single-instance guard: a live sibling watchdog owns the job, exit quietly ----
$siblings = Get-OtherWatchdog
if ($siblings.Count -gt 0) {
  Wd-Log ("another watchdog is already running pid=" + (($siblings | ForEach-Object ProcessId) -join ',') + " -> exiting (no duplicate)")
  exit 0
}

Wd-Log ("started pid={0} interval={1}s" -f $PID, $IntervalSeconds)
$lastRunnerPid = 0
Write-Heartbeat 0   # immediately: the runner's 5s periodic check must see this pid, not a dead one
while ($true) {
  if (Test-Path -LiteralPath $stopFile) { Wd-Log 'stop file present -> watchdog exiting without relaunch'; break }
  try {
    # ---- hook runner ----
    $hookProc = Get-HookProc
    if ($hookProc.Count -eq 0) {
      if (Test-Path -LiteralPath $stopFile) { Wd-Log 'stop requested before runner relaunch'; break }
      Wd-Log 'hook runner MISSING -> relaunching wps_ai_hook.py (runner logs: hook_runner.out/err/exit.log)'
      Start-Process -FilePath $py -ArgumentList ('"' + (Join-Path $hook 'wps_ai_hook.py') + '"') -WorkingDirectory $hook -WindowStyle Minimized | Out-Null
      # frida import + first enumerate can take several seconds on a cold start, and WMI lags the
      # process table by a few seconds: poll up to ~20s before declaring a relaunch failure.
      $hookProc = @()
      for ($i = 0; $i -lt 10 -and $hookProc.Count -eq 0; $i++) {
        if (Test-Path -LiteralPath $stopFile) { break }
        Start-Sleep -Seconds 2
        $hookProc = Get-HookProc
      }
      if (Test-Path -LiteralPath $stopFile) { Wd-Log 'stop requested during runner startup'; break }
      if ($hookProc.Count -gt 0) {
        try { Set-Content -Path $pidFile -Value $hookProc[0].ProcessId } catch { }
        Wd-Log ("hook runner relaunched pid={0}" -f $hookProc[0].ProcessId)
      } else {
        Wd-Log 'hook runner relaunch FAILED (check hook_runner.exit.log / err.log)'
      }
    }
    if ($hookProc.Count -gt 0) { $lastRunnerPid = [int]$hookProc[0].ProcessId }

    # ---- gateway (only when health check fails AND no server process exists; server.mjs itself
    #      exits 0 on EADDRINUSE, so a race cannot produce two gateways) ----
    if ((Test-Path -LiteralPath $stopFile)) { Wd-Log 'stop requested before gateway check'; break }
    if (-not (Test-Gateway)) {
      $gw = Get-GatewayProc
      if ($gw.Count -eq 0) {
        Wd-Log 'gateway DOWN and no server process -> launching node gateway\server.mjs'
        Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $root 'gateway\server.mjs') + '"') -WorkingDirectory (Join-Path $root 'gateway') -WindowStyle Minimized | Out-Null
        Start-Sleep -Seconds 3
        if (Test-Gateway) { Wd-Log 'gateway relaunched OK' } else { Wd-Log 'gateway relaunch FAILED (check gateway\config.json)' }
      } else {
        Wd-Log ("gateway health check failed but {0} server process(es) present (port busy / starting) - not touching" -f $gw.Count)
      }
    }
  } catch {
    Wd-Log ("loop error: {0}" -f $_.Exception.Message)
  }
  # ---- heartbeat every ~5s so status can detect a dead/hung watchdog within 60s ----
  Write-Heartbeat $lastRunnerPid
  for ($i = 0; $i -lt ($IntervalSeconds * 4); $i++) {
    if (Test-Path -LiteralPath $stopFile) { break }
    if (($i % 20) -eq 10) { Write-Heartbeat $lastRunnerPid }   # every ~5s inside the sleep window
    Start-Sleep -Milliseconds 250
  }
}
try { Remove-Item -LiteralPath $hbFile -Force -ErrorAction SilentlyContinue } catch { }
Wd-Log ("stopped pid={0}" -f $PID)
