param(
  [string]$Gateway = 'http://127.0.0.1:8788',
  [string]$HookDir = $PSScriptRoot
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $HookDir

function Write-Status([string]$Text) {
  Write-Output ("[status] " + $Text)
}
function Write-Warn([string]$Text) {
  # stage29 / task 4.1: a missing hook silently falls back to the official cloud, so make it loud.
  $line = "[status] WARNING: " + $Text
  try { Write-Host $line -ForegroundColor Yellow } catch { Write-Output $line }
}

# ---- gateway ----
$gatewayUp = $false
try {
  $resp = Invoke-WebRequest -Uri ($Gateway + '/v1/models') -TimeoutSec 5 -UseBasicParsing
  $gatewayUp = $resp.StatusCode -eq 200
} catch { $gatewayUp = $false }
if ($gatewayUp) { Write-Status ("gateway: UP   (" + $Gateway + ")") }
else { Write-Warn ("gateway: DOWN - AI panel cannot reach the local model; run start-hook.bat start") }

$gatewayProc = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*gateway*server.mjs*' -or $_.CommandLine -like '*server.mjs*' })
if ($gatewayProc.Count -gt 0) {
  Write-Status ("gateway processes: " + (($gatewayProc | ForEach-Object { $_.ProcessId }) -join ','))
} else {
  Write-Status "gateway processes: 0"
}

# ---- resident hook + watchdog heartbeat + WPS gating standby (stage34/44) ----
$wpsProc = @(Get-Process -Name 'wps','et','wpspdf','wpp' -ErrorAction SilentlyContinue)
$aliveWps = @($wpsProc | ForEach-Object { $_.Id })

$hbPath = Join-Path $HookDir 'hook_watchdog.heartbeat'
$watchProc = @()
$hb = $null
$hbAlive = $false
$hbAge = $null
$hbFresh = $false
$hbMode = 'unknown'
$hbWpsRunning = $null
$hbRunnerPid = 0
$hbReadError = $null
# stage33: the watchdog is identified by the pid inside the heartbeat file (CommandLine matching
# would count host sub-shells whose command line merely contains the script path).
if (Test-Path -LiteralPath $hbPath) {
  try {
    $hb = Get-Content -LiteralPath $hbPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($hb.pid) {
      $wp = Get-Process -Id ([int]$hb.pid) -ErrorAction SilentlyContinue
      if ($wp -and $wp.Id -ne $PID) {
        $watchProc = @($wp)
        $hbAlive = $true
      } elseif ($wp) {
        $hbAlive = $true
      }
    }
    # tsUtc is an ISO-8601 UTC string; DateTimeOffset parses the offset correctly (a bare [datetime] cast
    # would treat it as local time and produce an 8h-negative age).
    $hbTs = [DateTimeOffset]::Parse([string]$hb.tsUtc).UtcDateTime
    $hbAge = [int]((Get-Date).ToUniversalTime() - $hbTs).TotalSeconds
    $hbFresh = ($hbAge -ge -5 -and $hbAge -le 60)
    if ($hb.PSObject.Properties['mode'] -and $hb.mode) { $hbMode = [string]$hb.mode }
    if ($hb.PSObject.Properties['wpsRunning']) { $hbWpsRunning = $hb.wpsRunning }
    if ($hb.PSObject.Properties['runnerPid'] -and $null -ne $hb.runnerPid) { $hbRunnerPid = [int]$hb.runnerPid }
  } catch { $hbReadError = $_.Exception.Message }
}
$standby = ($hbAlive -and $hbFresh -and ($hbMode -eq 'idle-no-wps') -and ($wpsProc.Count -eq 0))

$hookProc = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' })
Write-Status ("hook processes: " + $hookProc.Count +
  $(if ($hookProc.Count) { " pids=" + (($hookProc | ForEach-Object { $_.ProcessId }) -join ',') } else { "" }))
if ($hookProc.Count -eq 0) {
  if ($standby) {
    Write-Status "standby: mode=idle-no-wps (no WPS process wps/et/wpspdf/wpp running; runner intentionally paused, gateway stays UP for MCP)"
  } else {
    Write-Warn "hook processes: 0 - stage24 hook is NOT running; new AI webviews will resolve to the OFFICIAL cloud. Run start-hook.bat start (or wait for the watchdog)."
  }
}

Write-Status ("watchdog processes: " + $watchProc.Count +
  $(if ($watchProc.Count) { " pids=" + (($watchProc | ForEach-Object { $_.Id }) -join ',') } else { "" }))
if ($watchProc.Count -eq 0) {
  Write-Warn "watchdog processes: 0 - nobody will relaunch the hook automatically."
}
# ---- stage33/34: watchdog heartbeat file (pid + timestamp + mode + wpsRunning + runnerPid); stale > 60s => yellow ----
if (Test-Path -LiteralPath $hbPath) {
  if ($hbReadError) {
    Write-Warn ("watchdog heartbeat unreadable: " + $hbReadError)
  } else {
    Write-Status ("watchdog heartbeat: pid={0} age={1}s alive={2} mode={3} wpsRunning={4} runnerPid={5}" -f $hb.pid, $hbAge, $hbAlive, $hbMode, $hbWpsRunning, $hbRunnerPid)
    if (-not $hbAlive) { Write-Warn ("watchdog heartbeat pid {0} is gone (age {1}s) - watchdog NOT running" -f $hb.pid, $hbAge) }
    elseif ($hbAge -gt 60) { Write-Warn ("watchdog heartbeat stale: {0}s > 60s (watchdog hung or stopped)" -f $hbAge) }
  }
} elseif ($watchProc.Count -gt 0) {
  Write-Warn "watchdog heartbeat file missing (old watchdog script? restart via start-hook.bat start)"
}

# ---- last runner exit reason (stage29: hook_runner.exit.log) ----
$exitLog = Join-Path $HookDir 'hook_runner.exit.log'
if (Test-Path -LiteralPath $exitLog) {
  $lastExit = Get-Content -LiteralPath $exitLog -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ } | Select-Object -Last 1
  if ($lastExit) { Write-Status ("last runner exit: " + $lastExit) }
} else {
  Write-Status "last runner exit: none (hook_runner.exit.log not created yet)"
}

$attached = @()
foreach ($p in $wpsProc) {
  $log = Join-Path $HookDir ("stage24_rewrite_{0}.log" -f $p.Id)
  if (Test-Path -LiteralPath $log) {
    $attached += [pscustomobject]@{ Pid = $p.Id; Log = [System.IO.Path]::GetFileName($log) }
  }
}
$attachedPids = @($attached | ForEach-Object { $_.Pid })
if ($attached.Count -gt 0) {
  Write-Status ("attached WPS: " + (($attached | ForEach-Object { "{0}:{1}" -f $_.Pid, $_.Log }) -join ', '))
} else {
  Write-Status ("attached WPS: 0 (running WPS=" + $wpsProc.Count + ")")
}

# ---- P0/P1 hits + non-whitelist pollution ----
$logs = @(Get-ChildItem -LiteralPath $HookDir -Filter 'stage24_rewrite_*.log' -File -ErrorAction SilentlyContinue)
$p0 = 0
$p1 = 0
$p2 = 0
$p2pol = 0
$p2blocked = 0
$polluted = 0
foreach ($file in $logs) {
  foreach ($line in (Get-Content -LiteralPath $file.FullName -ErrorAction SilentlyContinue)) {
    if ($line.Contains('[P0 REWRITE]')) { $p0++ }
    if ($line.Contains('[P1 REWRITE]')) { $p1++ }
    if ($line.Contains('[P2 HOST REWRITE]')) { $p2++ }
    if ($line.Contains('[P2 HOST REWRITE]') -and -not ($line -match '/office/v5/(ai/sessions|commons/security/encryption/info)')) { $p2pol++ }
    if ($line.Contains('[P2 blocked]')) { $p2blocked++ }
    if ($line.Contains('passthru') -and $line.Contains('127.0.0.1')) { $polluted++ }
  }
}
Write-Status ("P0 hits: {0}   P1 hits: {1}   P2 hits: {2}   non-whitelist polluted: {3}   P2 polluted: {4}" -f $p0, $p1, $p2, $polluted, $p2pol)
Write-Status ("P2 blocked: {0}   P2 polluted: {1}" -f $p2blocked, $p2pol)

# ---- stage32 startup self-check (hook points resolved after attach) ----
# Source of truth: hook\selfcheck.json written by the runner; also exposed via gateway /api/hook-status
# so MCP wps_ai_status and this script share one view. Any hook point not hit => yellow warning.
$selfcheckPath = Join-Path $HookDir 'selfcheck.json'
$sc = $null
if (Test-Path -LiteralPath $selfcheckPath) {
  try { $sc = Get-Content -LiteralPath $selfcheckPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $sc = $null }
}
if ($null -eq $sc) {
  if ($standby) {
    Write-Status "selfcheck: standby (no WPS process wps/et/wpspdf/wpp running yet)"
  } else {
    Write-Warn "selfcheck: missing (runner has not completed startup self-check; hook points unverified)"
  }
} else {
  $hookItems = @()
  foreach ($prop in $sc.hooks.PSObject.Properties) { $hookItems += [pscustomobject]@{ Name = $prop.Name; Value = $prop.Value } }
  # stage42: 'diag' (read-only entitlement probes attached) and 'off' (diag disabled) are valid states, never failures.
  $bad = @($hookItems | Where-Object { "$($_.Value)" -ne 'True' -and "$($_.Value)" -ne 'n/a' -and "$($_.Value)" -ne 'diag' -and "$($_.Value)" -ne 'off' })
  $good = @($hookItems | Where-Object { $_.Value -eq $true })
  Write-Status ("selfcheck: {0} hook points OK, {1} not hit (pid={2}, at={3}, shim={4}, stalePids={5})" -f $good.Count, $bad.Count, ($sc.pids -join ','), $sc.at, $sc.shimEnabled, ($sc.stalePids -join ','))
  foreach ($b in $bad) { Write-Warn ("selfcheck: hook point NOT hit -> {0} = {1}  (WPS upgrade / layout change? re-run probes; AI falls back to official cloud)" -f $b.Name, $b.Value) }
  if ($sc.accountPolluted -eq $true) { Write-Warn "selfcheck: account service was rewritten to the gateway (P0 whitelist leak)" }
  if ($sc.drivekdocscnPolluted -eq $true) { Write-Warn "selfcheck: drivekdocscn service was rewritten to the gateway (P0 whitelist leak)" }
  # ---- stage33 consistency: selfcheck.pids must be a subset of attached WPS, and both must be alive ----
  # v1.1.1: in standby mode (idle-no-wps with no live wps.exe), downgrade historical pid mismatch to info.
  $scPids = @($sc.pids | ForEach-Object { [int]$_ })
  $deadInSc = @($scPids | Where-Object { $aliveWps -notcontains $_ })
  $notAttached = @($scPids | Where-Object { $aliveWps -contains $_ -and $attachedPids -notcontains $_ })
  $missingFromSc = @($attachedPids | Where-Object { $scPids -notcontains $_ })
  if ($standby) {
    Write-Status "consistency: standby (no WPS process wps/et/wpspdf/wpp running; will converge on next WPS launch)"
  } else {
    if ($deadInSc.Count -gt 0) { Write-Warn ("consistency: selfcheck.pids has dead pid(s) {0} - runner self-check is stale (restart runner via start-hook.bat start)" -f ($deadInSc -join ',')) }
    if ($notAttached.Count -gt 0) { Write-Warn ("consistency: selfcheck pid(s) {0} are alive but have no attach log - inconsistent hook state" -f ($notAttached -join ',')) }
    if ($missingFromSc.Count -gt 0) { Write-Warn ("consistency: attached pid(s) {0} not yet in selfcheck.pids - hook points unverified for them (WPS upgrade?)" -f ($missingFromSc -join ',')) }
    if ($deadInSc.Count -eq 0 -and $notAttached.Count -eq 0 -and $missingFromSc.Count -eq 0 -and $scPids.Count -gt 0) {
      Write-Status ("consistency: OK (selfcheck.pids == attachedWps == {0})" -f ($scPids -join ','))
    }
  }
}

# ---- latest tool-result evidence ----
$wsLog = $env:DSH_COWORK_WS_LOG
if ([string]::IsNullOrWhiteSpace($wsLog)) {
  $wsLog = Join-Path $HookDir 'cowork_ws.jsonl'
}
if (-not (Test-Path -LiteralPath $wsLog)) {
  Write-Status ("latest tool-result: none (log missing: " + $wsLog + ")")
  exit 0
}

$py = Join-Path $root 'runtime\python\python.exe'
if (-not (Test-Path -LiteralPath $py)) { $py = Join-Path $env:APPDATA 'uv\python\cpython-3.12.14-windows-x86_64-none\python.exe' }
if (-not (Test-Path -LiteralPath $py)) { $py = 'python' }
$summaryScript = Join-Path $HookDir 'status_tool_result.py'
$summaryRaw = & $py $summaryScript $wsLog 2>$null
try { $summary = $summaryRaw | ConvertFrom-Json } catch { $summary = $null }

if ($null -eq $summary -or $summary.found -ne $true) {
  Write-Status ("latest tool-result: none (log=" + $wsLog + ")")
  exit 0
}

Write-Status ("latest tool-result: at={0} session={1} tool={2} ok={3} len={4}/{5}/{6} orderOk={7} newOnly={8} protFinal={9} method={10}" -f
  $summary.at, $summary.sessionId, $summary.toolName, $summary.ok,
  $summary.len0, $summary.len1, $summary.len2,
  $summary.orderOk, $summary.newOnly, $summary.protFinal, $summary.method)
if ($summary.tail) { Write-Status ("latest tail: " + $summary.tail) }
