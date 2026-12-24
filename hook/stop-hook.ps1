param(
  [string]$HookDir = $PSScriptRoot,
  [int]$TimeoutSeconds = 20
)
$ErrorActionPreference = 'Stop'
$stopFile = Join-Path $HookDir 'hook.stop'
$pidFile = Join-Path $HookDir 'hook.pid'
$hbFile = Join-Path $HookDir 'hook_watchdog.heartbeat'

function Get-RunnerProc {
  return @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' })
}
function Get-WatchdogProc {
  # stage33: trust only the pid inside the heartbeat file (CommandLine matching misclassifies
  # host sub-shells whose command line contains the script path as watchdogs).
  $hbFile = Join-Path $HookDir 'hook_watchdog.heartbeat'
  try {
    if (Test-Path -LiteralPath $hbFile) {
      $hb = Get-Content -LiteralPath $hbFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($hb.pid) {
        $p = Get-Process -Id ([int]$hb.pid) -ErrorAction SilentlyContinue
        if ($p -and $p.Id -ne $PID) { return @($p) }
      }
    }
  } catch { }
  return @()
}

Set-Content -LiteralPath $stopFile -Value 'graceful-stop' -Encoding ASCII
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
try {
  while ($true) {
    $runners = Get-RunnerProc
    $watchdogs = Get-WatchdogProc
    if ($runners.Count -eq 0 -and $watchdogs.Count -eq 0) {
      if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile -Force }
      if (Test-Path -LiteralPath $hbFile) { Remove-Item -LiteralPath $hbFile -Force }
      Write-Output '[stop] hook processes: 0; watchdog processes: 0; all Frida scripts unloaded serially.'
      exit 0
    }
    if ([DateTime]::UtcNow -ge $deadline) {
      Write-Error ("[stop] graceful stop timed out; runners={0} watchdogs={1}; no process was killed" -f
        (($runners | ForEach-Object ProcessId) -join ','), (($watchdogs | ForEach-Object { $_.Id }) -join ','))
      exit 1
    }
    Start-Sleep -Milliseconds 200
  }
} finally {
  if (Test-Path -LiteralPath $stopFile) { Remove-Item -LiteralPath $stopFile -Force }
}
