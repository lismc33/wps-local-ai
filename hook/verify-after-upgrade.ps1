# verify-after-upgrade.ps1 - post-upgrade verifier for wps-local-ai (stage33, ASCII-only).
# Run after any WPS update. Produces a three-state report per hook point / endpoint:
#   OK      - still resolves (export present / RVA inside an executable section / endpoint answers)
#   RETEST  - cannot decide statically or module optional; re-run the named probe
#   FAIL    - export missing or RVA invalid; AI falls back to the official cloud until fixed
# This script never attaches Frida and never touches the WPS install directory.
param(
  [string]$WpsRoot = '',
  [string]$Gateway = 'http://127.0.0.1:8788',
  [string]$Py = '',
  [string]$ReportPath = (Join-Path $env:TEMP 'dsh-verify-after-upgrade.json')
)
$ErrorActionPreference = 'Continue'
$hook = $PSScriptRoot
$root = Split-Path -Parent $hook
if (-not $Py -or -not (Test-Path -LiteralPath $Py)) {
  $pyCandidates = @(
    (Join-Path $root 'runtime\static-python\python.exe'),
    (Join-Path $root 'runtime\python\python.exe'),
    'python'
  )
  $Py = 'python'
  foreach ($cand in $pyCandidates) {
    if ($cand -eq 'python' -or (Test-Path -LiteralPath $cand)) {
      try {
        & $cand -c "import pefile" 2>$null
        if ($LASTEXITCODE -eq 0) { $Py = $cand; break }
      } catch { }
    }
  }
}
if (-not $WpsRoot -or -not (Test-Path -LiteralPath $WpsRoot)) {
  # auto-detect from running WPS process first, then registry
  try {
    $wpsProc = Get-Process -Name 'wps','et','wpspdf','wpp' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($wpsProc -and $wpsProc.Path) {
      $WpsRoot = Split-Path -Parent (Split-Path -Parent $wpsProc.Path)
    }
  } catch { }
}
if (-not $WpsRoot -or -not (Test-Path -LiteralPath $WpsRoot)) {
  try { $WpsRoot = (Get-ItemProperty 'HKCU:\Software\Kingsoft\Office\6.0\Common' -ErrorAction Stop).InstallRoot } catch { }
}
if (-not (Test-Path -LiteralPath $WpsRoot)) { Write-Output "[verify] FAIL: WPS install root not found ($WpsRoot)"; exit 1 }

function Row([string]$status, [string]$id, [string]$detail) {
  $tag = switch ($status) { 'OK' { '  OK  ' } 'RETEST' { 'RETEST' } default { 'FAIL  ' } }
  $color = switch ($status) { 'OK' { 'Green' } 'RETEST' { 'Yellow' } default { 'Red' } }
  $line = "[$tag] $id  $detail"
  try { Write-Host $line -ForegroundColor $color } catch { Write-Output $line }
  return [pscustomobject]@{ Status = $status; Id = $id; Detail = $detail }
}

Write-Host ("=== wps-local-ai verify-after-upgrade  WPS root: {0} ===" -f $WpsRoot) -ForegroundColor Cyan
$rows = @()

# ---- 1. static PE check (exports / RVAs) ----
$peOut = Join-Path $env:TEMP 'dsh-verify-pe.json'
& $Py (Join-Path $hook 'verify_after_upgrade_pe.py') $WpsRoot $peOut 2>&1 | ForEach-Object { if ($_ -match '"worst"') { Write-Host ("[pe] {0}" -f $_) } }
$pe = $null
try { $pe = Get-Content -LiteralPath $peOut -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $pe = $null }
if ($null -eq $pe) {
  $rows += Row 'FAIL' 'static-pe' 'verify_after_upgrade_pe.py produced no JSON (pefile missing? install: python -m pip install pefile)'
} else {
  Write-Host ("[pe] WPS FileVersion={0}  testedVersion={1}  match={2}" -f $pe.wpsVersion, $pe.testedVersion, $pe.versionMatches) -ForegroundColor $(if ($pe.versionMatches) { 'Gray' } else { 'Yellow' })
  if (-not $pe.versionMatches) { $rows += Row 'RETEST' 'wps.version' ("WPS is {0}, hooks were validated on {1}; treat every OK as provisional and re-run the live probes" -f $pe.wpsVersion, $pe.testedVersion) }
  foreach ($h in $pe.hooks) {
    $st = switch ($h.status) { 'ok' { 'OK' } 'retest' { 'RETEST' } default { 'FAIL' } }
    $hint = switch ($h.layer) {
      'P0'  { if ($st -eq 'FAIL') { ' => re-locate KDomainMgr::getDomainUrl (hook\stage24_svc_probe.js); AI currently falls back to official cloud' } else { '' } }
      'P1'  { if ($st -ne 'OK') { ' => re-run hook\stage23_foff2rva.py to recompute the RVA (or start with --no-p1)' } else { '' } }
      'V8'  { if ($st -ne 'OK') { ' => re-run hook\stage31_cef_static.py; history sidebar will stay on the official path until fixed' } else { '' } }
      'P2c' { if ($st -eq 'RETEST') { ' (optional module: only relevant when the sidebar host loads ksolitejsapi.dll)' } else { '' } }
      default { '' }
    }
    $rows += Row $st ("static.{0}.{1}" -f $h.layer, $h.id) ("{0}{1}" -f $h.detail, $hint)
  }
}

# ---- 2. gateway endpoints (the local side never changes with WPS, but the client paths do) ----
$eps = @(
  @{ Id = 'gw.health';            Method = 'GET';  Path = '/api/health'; Body = $null; Expect = 'product' },
  @{ Id = 'gw.models';            Method = 'GET';  Path = '/v1/models'; Body = $null; Expect = 'data' },
  @{ Id = 'gw.config';            Method = 'GET';  Path = '/api/config'; Body = $null; Expect = 'profiles' },
  @{ Id = 'gw.settings-overlay';  Method = 'GET';  Path = '/api/ui/settings-overlay.js'; Body = $null; Expect = 'dsh-local-ai-settings-root' },
  @{ Id = 'ep.encryption/info';   Method = 'GET';  Path = '/office/v5/commons/security/encryption/info?app_key=ai'; Body = $null; Expect = 'public_key' },
  @{ Id = 'ep.sessions/list';     Method = 'POST'; Path = '/office/v5/ai/sessions/list'; Body = '{"offset":0,"limit":5}'; Expect = 'data' },
  @{ Id = 'ep.history/list';      Method = 'POST'; Path = '/office/v5/ai/sessions/history/list'; Body = '{"session_ids":[]}'; Expect = 'data' },
  @{ Id = 'ep.sessions/create';   Method = 'POST'; Path = '/office/v5/ai/sessions/create'; Body = '{"filter":{"product":"wps","component":"wps","client_type":"wps","entry":"history","carrier":"wps"},"scene":{"type":1,"id":"history","symbol":"history"}}'; Expect = 'session_id' },
  @{ Id = 'ep.upload_url_batch';  Method = 'GET';  Path = '/office/v5/ai/generator/document/upload_url_batch?count=1'; Body = $null; Expect = 'ks3_link' },
  @{ Id = 'gw.hook-status';       Method = 'GET';  Path = '/api/hook-status'; Body = $null; Expect = 'attachedWps' }
)
foreach ($e in $eps) {
  try {
    $p = @{ Uri = ($Gateway + $e.Path); Method = $e.Method; TimeoutSec = 8; UseBasicParsing = $true }
    if ($e.Body) { $p.Body = $e.Body; $p.ContentType = 'application/json' }
    $resp = Invoke-WebRequest @p
    $txt = [string]$resp.Content
    if ($txt -like ('*' + $e.Expect + '*')) { $rows += Row 'OK' $e.Id ("HTTP {0}, has '{1}'" -f $resp.StatusCode, $e.Expect) }
    else { $rows += Row 'RETEST' $e.Id ("HTTP {0} but body lacks '{1}'" -f $resp.StatusCode, $e.Expect) }
  } catch {
    $rows += Row 'FAIL' $e.Id ("gateway unreachable or error: {0} (start-hook.bat start)" -f $_.Exception.Message)
  }
}

# ---- 2b. stage50 OCR asset (gateway\extract-winocr.ps1 must exist next to pdf-bridge.mjs) ----
$ocrScript = Join-Path (Split-Path $hook -Parent) 'gateway\extract-winocr.ps1'
if (Test-Path -LiteralPath $ocrScript) {
  $bytes = (Get-Item -LiteralPath $ocrScript).Length
  if ($bytes -gt 2000) { $rows += Row 'OK' 'gw.ocr-script' ("extract-winocr.ps1 present, {0} bytes" -f $bytes) }
  else { $rows += Row 'RETEST' 'gw.ocr-script' ("extract-winocr.ps1 suspiciously small ({0} bytes)" -f $bytes) }
} else {
  $rows += Row 'FAIL' 'gw.ocr-script' 'gateway\extract-winocr.ps1 missing (stage50 OCR disabled / broken install)'
}

# ---- 3. cowork WebSocket handshake (raw TCP + HTTP upgrade; no WS library needed) ----
try {
  $u = [Uri]$Gateway
  $sid = 'verify-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
  $tcp = New-Object System.Net.Sockets.TcpClient
  $tcp.Connect($u.Host, $u.Port)
  $stream = $tcp.GetStream()
  $key = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes(('1234567890123456')))
  $req = "GET /office/v5/ai/cowork/sessions/$sid/completions/ws?trace_init=1 HTTP/1.1`r`nHost: $($u.Host):$($u.Port)`r`nUpgrade: websocket`r`nConnection: Upgrade`r`nSec-WebSocket-Key: $key`r`nSec-WebSocket-Version: 13`r`n`r`n"
  $bytes = [Text.Encoding]::ASCII.GetBytes($req)
  $stream.Write($bytes, 0, $bytes.Length)
  $buf = New-Object byte[] 2048
  $stream.ReadTimeout = 5000
  $n = $stream.Read($buf, 0, $buf.Length)
  $head = [Text.Encoding]::ASCII.GetString($buf, 0, $n)
  $tcp.Close()
  if ($head -like '*101 Switching Protocols*' -and $head -like '*Sec-WebSocket-Accept:*') { $rows += Row 'OK' 'ws.cowork-handshake' 'HTTP 101 + Sec-WebSocket-Accept' }
  else { $rows += Row 'FAIL' 'ws.cowork-handshake' ("unexpected reply: " + ($head -split "`r`n")[0]) }
} catch { $rows += Row 'FAIL' 'ws.cowork-handshake' $_.Exception.Message }

# ---- 4. live hook state (only meaningful when the runner is running) ----
try {
  $hs = Invoke-RestMethod -Uri ($Gateway + '/api/hook-status') -TimeoutSec 8
  if ($hs.runnerAlive) {
    $rows += Row 'OK' 'live.runner' ("pid={0} attachedWps={1}" -f $hs.runnerPid, ($hs.attachedWps -join ','))
    if ($hs.consistency -and $hs.consistency.consistent) { $rows += Row 'OK' 'live.consistency' 'selfcheck.pids == attachedWps == alive wps' } else { $rows += Row 'RETEST' 'live.consistency' 'selfcheck/attached/alive mismatch (see /api/hook-status.consistency)' }
    foreach ($w in @($hs.warnings)) { if ($w -match 'NOT hit|pollut|leak') { $rows += Row 'FAIL' 'live.selfcheck' $w } elseif ($w) { $rows += Row 'RETEST' 'live.warnings' $w } }
    if (-not @($hs.warnings).Count) { $rows += Row 'OK' 'live.warnings' 'none' }
    if ([string]$hs.watchdog -like 'running*') { $rows += Row 'OK' 'live.watchdog' ([string]$hs.watchdog) } else { $rows += Row 'RETEST' 'live.watchdog' ([string]$hs.watchdog) }
  } elseif ($hs.standby) {
    $rows += Row 'OK' 'live.runner' ("standby (mode={0}, no wps.exe running)" -f $hs.mode)
    $badWarns = @($hs.warnings | Where-Object { $_ -and ($_ -notmatch 'selfcheck\.pids contains dead pid') })
    foreach ($w in $badWarns) { if ($w -match 'NOT hit|pollut|leak') { $rows += Row 'FAIL' 'live.selfcheck' $w } else { $rows += Row 'RETEST' 'live.warnings' $w } }
    if (-not $badWarns.Count) { $rows += Row 'OK' 'live.warnings' 'none (standby)' }
    if ([string]$hs.watchdog -like 'running*') { $rows += Row 'OK' 'live.watchdog' ([string]$hs.watchdog) } else { $rows += Row 'RETEST' 'live.watchdog' ([string]$hs.watchdog) }
  } else {
    $rows += Row 'RETEST' 'live.runner' 'runner not running: start-hook.bat start, then open a doc and re-run verify-after-upgrade for live confirmation'
  }
} catch { $rows += Row 'RETEST' 'live.runner' 'hook-status unavailable' }

# ---- summary ----
$ok = @($rows | Where-Object Status -eq 'OK').Count
$re = @($rows | Where-Object Status -eq 'RETEST').Count
$fa = @($rows | Where-Object Status -eq 'FAIL').Count
Write-Host ''
Write-Host ("=== SUMMARY: OK={0}  RETEST={1}  FAIL={2} ===" -f $ok, $re, $fa) -ForegroundColor $(if ($fa) { 'Red' } elseif ($re) { 'Yellow' } else { 'Green' })
$verdict = if ($fa) { 'FAIL' } elseif ($re) { 'RETEST' } else { 'OK' }
Write-Host ("VERDICT: {0}" -f $verdict) -ForegroundColor $(if ($fa) { 'Red' } elseif ($re) { 'Yellow' } else { 'Green' })
if ($fa) { Write-Host 'Action: start-hook.bat stop  -> fix FAIL items (re-locate exports/RVAs with the named probes)  -> start-hook.bat start' -ForegroundColor Yellow }
elseif ($re) { Write-Host 'Action: treat OK items as provisional; run the RETEST probes / open a doc so the live self-check can confirm' -ForegroundColor Yellow }
else { Write-Host 'Action: none. Run hook\start-hook.bat status once and keep using the official UI.' -ForegroundColor Green }
$report = [ordered]@{ at = (Get-Date).ToString('o'); wpsRoot = $WpsRoot; verdict = $verdict; ok = $ok; retest = $re; fail = $fa; rows = $rows }
try { $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ReportPath -Encoding UTF8; Write-Host ("report: " + $ReportPath) } catch { }
if ($fa) { exit 2 } elseif ($re) { exit 1 } else { exit 0 }
