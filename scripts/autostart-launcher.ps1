# autostart-launcher.ps1 - Silent user-level Startup launcher for WPS Local AI.
# Strictly ASCII-only. Ensures Gateway is up, and launches WPS-gated watchdog if Python+Frida is available.
param(
  [string]$ConfigPath = '',
  [int]$Port = 0,
  [string]$PythonPath = '',
  [switch]$SkipHook
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$hookDir = Join-Path $root 'hook'

function Resolve-NodePath {
  $portable = Join-Path $root 'runtime\node.exe'
  if (Test-Path -LiteralPath $portable) { return $portable }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Resolve-PythonWithFrida([string]$overridePy) {
  $pyPathDir = Join-Path $root 'runtime\python312'
  $candidates = @()
  if ($overridePy) {
    $candidates += $overridePy
  } else {
    $candidates += (Join-Path $root 'runtime\python\python.exe')
    if ($env:APPDATA) {
      $candidates += (Join-Path $env:APPDATA 'uv\python\cpython-3.12.14-windows-x86_64-none\python.exe')
    }
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
  }

  foreach ($cand in $candidates) {
    if (-not $cand) { continue }
    if (($cand -ne 'python') -and (-not (Test-Path -LiteralPath $cand))) { continue }
    try {
      $psi = New-Object System.Diagnostics.ProcessStartInfo
      $psi.FileName = $cand
      $psi.Arguments = '-c "import frida"'
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      if (Test-Path -LiteralPath $pyPathDir) {
        $psi.EnvironmentVariables['PYTHONPATH'] = $pyPathDir
      }
      $p = [System.Diagnostics.Process]::Start($psi)
      if ($p.WaitForExit(8000) -and $p.ExitCode -eq 0) {
        return $cand
      }
    } catch { }
  }
  return $null
}

function Test-GatewayHealth([int]$gwPort) {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/health" -f $gwPort) -UseBasicParsing -TimeoutSec 3
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

$node = Resolve-NodePath
if (-not $node) { exit 1 }

$effectiveConfig = if ($ConfigPath) { $ConfigPath } else { Join-Path $root 'gateway\config.json' }
$effectivePort = $Port
if ($effectivePort -le 0) {
  $effectivePort = 8788
  if (Test-Path -LiteralPath $effectiveConfig) {
    try {
      $cfg = Get-Content -LiteralPath $effectiveConfig -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($cfg.port -and [int]$cfg.port -gt 0) { $effectivePort = [int]$cfg.port }
    } catch { }
  }
}

if (-not (Test-GatewayHealth $effectivePort)) {
  $prevCfg = $env:DSH_GATEWAY_CONFIG
  $prevPort = $env:GATEWAY_PORT
  try {
    if ($ConfigPath) { $env:DSH_GATEWAY_CONFIG = $ConfigPath }
    if ($Port -gt 0) { $env:GATEWAY_PORT = [string]$Port }
    Start-Process -FilePath $node -ArgumentList ('"{0}"' -f (Join-Path $root 'gateway\server.mjs')) -WorkingDirectory $root -WindowStyle Hidden | Out-Null
  } finally {
    if ($null -eq $prevCfg) { Remove-Item Env:DSH_GATEWAY_CONFIG -ErrorAction SilentlyContinue } else { $env:DSH_GATEWAY_CONFIG = $prevCfg }
    if ($null -eq $prevPort) { Remove-Item Env:GATEWAY_PORT -ErrorAction SilentlyContinue } else { $env:GATEWAY_PORT = $prevPort }
  }
  for ($i = 0; $i -lt 16; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-GatewayHealth $effectivePort) { break }
  }
}

if ($SkipHook) { exit 0 }

$stopFile = Join-Path $hookDir 'hook.stop'
if (Test-Path -LiteralPath $stopFile) {
  # Clear stale stop file left by an unexpected crash (>5 minutes old); respect active stop-hook.ps1.
  try {
    $ageSec = ([DateTime]::UtcNow - (Get-Item -LiteralPath $stopFile).LastWriteTimeUtc).TotalSeconds
    if ($ageSec -gt 300) {
      Remove-Item -LiteralPath $stopFile -Force -ErrorAction SilentlyContinue
    } else {
      exit 0
    }
  } catch { exit 0 }
}

$py = Resolve-PythonWithFrida $PythonPath
if (-not $py) { exit 0 }

$pyPathDir = Join-Path $root 'runtime\python312'
if (Test-Path -LiteralPath $pyPathDir) {
  $env:PYTHONPATH = $pyPathDir
}

$hbFile = Join-Path $hookDir 'hook_watchdog.heartbeat'
$wdAlive = $false
if (Test-Path -LiteralPath $hbFile) {
  try {
    $hb = Get-Content -LiteralPath $hbFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($hb.pid) {
      $p = Get-Process -Id ([int]$hb.pid) -ErrorAction SilentlyContinue
      if ($p) { $wdAlive = $true }
    }
  } catch { }
}

if (-not $wdAlive) {
  $wdScript = Join-Path $hookDir 'hook_watchdog.ps1'
  if (Test-Path -LiteralPath $wdScript) {
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
    $gwUrl = "http://127.0.0.1:$effectivePort"
    $wdArgs = ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Gateway "{1}"' -f $wdScript, $gwUrl)
    Start-Process -FilePath $psExe -ArgumentList $wdArgs -WorkingDirectory $hookDir -WindowStyle Hidden | Out-Null
  }
}

exit 0
