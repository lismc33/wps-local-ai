# scripts\install.ps1 - Single-entry one-click installer and uninstaller for WPS Local AI.
# Strictly ASCII-only + CRLF for Windows PowerShell 5.1 compatibility across all code pages.
param(
  [switch]$Uninstall,
  [switch]$NonInteractive,
  [switch]$NoStartup,
  [switch]$NoBrowser,
  [switch]$NoVerify,
  [string]$Config = '',
  [int]$Port = 0,
  [string]$StartupDir = '',
  [string]$Python = '',
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$hookDir = Join-Path $root 'hook'
$shortcutName = 'WPS-Local-AI.lnk'

# Normalize POSIX-style / positional flags for convenience
if ($ExtraArgs) {
  for ($i = 0; $i -lt $ExtraArgs.Count; $i++) {
    $a = [string]$ExtraArgs[$i]
    if (-not $a) { continue }
    $l = $a.ToLowerInvariant()
    if ($l -eq 'uninstall' -or $l -eq '--uninstall') { $Uninstall = $true }
    elseif ($l -eq '--non-interactive') { $NonInteractive = $true }
    elseif ($l -eq '--no-startup' -or $l -eq '--startup=no') { $NoStartup = $true }
    elseif ($l -eq '--startup=yes') { $NoStartup = $false }
    elseif ($l -eq '--no-browser') { $NoBrowser = $true }
    elseif ($l -eq '--no-verify' -or $l -eq '-skipverify' -or $l -eq '--skip-verify') { $NoVerify = $true }
    elseif ($l -eq '--help' -or $l -eq '-h' -or $l -eq '/?') {
      Write-Output 'Usage: scripts\install.cmd [-Uninstall] [-NonInteractive] [-NoStartup] [-NoBrowser] [-NoVerify] [-Config <path>] [-Port <num>] [-StartupDir <path>] [-Python <path>]'
      exit 0
    } else {
      Write-Output ("[WARN] Unknown argument ignored: {0}" -f $a)
    }
  }
}

if (-not $Config -and $env:DSH_GATEWAY_CONFIG) { $Config = $env:DSH_GATEWAY_CONFIG }
if (-not $StartupDir -and $env:DSH_STARTUP_DIR) { $StartupDir = $env:DSH_STARTUP_DIR }
if ($Port -le 0 -and $env:GATEWAY_PORT -and ($env:GATEWAY_PORT -match '^\d+$')) { $Port = [int]$env:GATEWAY_PORT }

$defaultStartupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$effectiveStartupDir = if ($StartupDir) { $StartupDir } else { $defaultStartupDir }
$effectiveConfigPath = if ($Config) { $Config } else { Join-Path $root 'gateway\config.json' }
$isIsolatedRun = ($Port -gt 0 -and $Port -ne 8788) -or ($Config.Length -gt 0) -or ($StartupDir.Length -gt 0)

function Mask-ApiKey([string]$raw) {
  if (-not $raw) { return '(empty)' }
  $s = $raw.Trim()
  if ($s.Length -le 4) { return '****' }
  if ($s.Length -le 8) { return ($s.Substring(0, 2) + '***' + $s.Substring($s.Length - 2)) }
  if ($s.StartsWith('sk-')) { return ('sk-***' + $s.Substring($s.Length - 4)) }
  return ($s.Substring(0, 3) + '***' + $s.Substring($s.Length - 4))
}

function Test-KeyConfigured([string]$raw) {
  if (-not $raw) { return $false }
  $s = $raw.Trim()
  if ($s.Length -eq 0) { return $false }
  if ($s -match '^(REPLACE_ME|YOUR_API_KEY|sk-replace-me|sk-your.*|sk-xxx.*|<.*>)$') { return $false }
  return $true
}

function Resolve-NodeInfo {
  $portable = Join-Path $root 'runtime\node.exe'
  $exe = $null
  if (Test-Path -LiteralPath $portable) {
    $exe = $portable
  } else {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $exe = $cmd.Source }
  }
  if (-not $exe) { return $null }
  $verStr = (& $exe -v 2>$null)
  $major = 0
  if ($verStr -match '^v?(\d+)') { $major = [int]$Matches[1] }
  return @{ Path = $exe; Version = ([string]$verStr).Trim(); Major = $major }
}

function Resolve-PythonWithFrida([string]$overridePy) {
  $pyPathDir = Join-Path $root 'runtime\python312'
  $candidates = @()
  if ($overridePy) {
    $candidates += $overridePy
  } else {
    $candidates += (Join-Path $root 'runtime\python\python.exe')
    $candidates += (Join-Path $root 'runtime\static-python\python.exe')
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
      $psi.Arguments = '-c "import frida; print(frida.__version__)"'
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      if (Test-Path -LiteralPath $pyPathDir) {
        $psi.EnvironmentVariables['PYTHONPATH'] = $pyPathDir
      }
      $p = [System.Diagnostics.Process]::Start($psi)
      $out = $p.StandardOutput.ReadToEnd().Trim()
      if ($p.WaitForExit(10000) -and $p.ExitCode -eq 0) {
        return @{ Path = $cand; FridaVersion = $out }
      }
    } catch { }
  }
  return $null
}

function Get-EffectivePort([string]$cfgPath, [int]$overrideP) {
  if ($overrideP -gt 0) { return $overrideP }
  if (Test-Path -LiteralPath $cfgPath) {
    try {
      $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($cfg.port -and [int]$cfg.port -gt 0) { return [int]$cfg.port }
    } catch { }
  }
  return 8788
}

function Test-GatewayHealth([int]$gwPort) {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/health" -f $gwPort) -UseBasicParsing -TimeoutSec 3
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Get-PortOwner([int]$gwPort) {
  $owners = @()
  try {
    $conns = @(Get-NetTCPConnection -LocalPort $gwPort -State Listen -ErrorAction SilentlyContinue)
    $pids = @($conns | ForEach-Object { [int]$_.OwningProcess } | Where-Object { $_ -gt 0 } | Select-Object -Unique)
    foreach ($pidItem in $pids) {
      $wmi = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $pidItem) -ErrorAction SilentlyContinue
      $name = if ($wmi) { [string]$wmi.Name } else { 'unknown' }
      $cmd = if ($wmi) { [string]$wmi.CommandLine } else { '' }
      $isProjectGw = ($name.ToLowerInvariant() -eq 'node.exe' -and ($cmd -like '*gateway*server.mjs*' -or $cmd -like '*server.mjs*'))
      $owners += [pscustomobject]@{ Pid = $pidItem; Name = $name; CommandLine = $cmd; IsProjectGateway = $isProjectGw }
    }
  } catch { }
  return $owners
}

function Stop-ProjectGatewayOnPort([int]$gwPort) {
  $stopped = @()
  $owners = @(Get-PortOwner $gwPort)
  foreach ($o in $owners) {
    if ($o.IsProjectGateway) {
      Stop-Process -Id $o.Pid -Force -ErrorAction SilentlyContinue
      $stopped += $o.Pid
    }
  }
  return $stopped
}

function Protect-ConfigAcl([string]$cfgPath) {
  if (-not (Test-Path -LiteralPath $cfgPath)) { return $false }
  try {
    $user = $env:USERNAME
    if ($env:USERDOMAIN) { $user = "$($env:USERDOMAIN)\$($env:USERNAME)" }
    $icaclsExe = Join-Path $env:SystemRoot 'System32\icacls.exe'
    $args = @($cfgPath, '/inheritance:r', '/grant:r', "${user}:(F)", 'NT AUTHORITY\SYSTEM:(F)')
    $out = & $icaclsExe @args 2>&1
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

function Detect-WpsInstall {
  $wpsRoot = ''
  $running = @(Get-Process -Name 'wps','et','wpspdf','wpp' -ErrorAction SilentlyContinue)
  if ($running.Count -gt 0 -and $running[0].Path) {
    try {
      $wpsRoot = Split-Path -Parent (Split-Path -Parent $running[0].Path)
    } catch { }
  }
  if (-not $wpsRoot) {
    try {
      $wpsRoot = (Get-ItemProperty 'HKCU:\Software\Kingsoft\Office\6.0\Common' -ErrorAction Stop).InstallRoot
    } catch { }
  }
  $ver = ''
  if ($wpsRoot) {
    $wpsExe = Join-Path $wpsRoot 'office6\wps.exe'
    if (Test-Path -LiteralPath $wpsExe) {
      try { $ver = ((Get-Item -LiteralPath $wpsExe).VersionInfo.FileVersion -replace ',\s*', '.').Trim() } catch { }
    }
  }
  return @{ Root = $wpsRoot; Version = $ver; RunningCount = $running.Count }
}

function Fail-WithRollback([string]$reason) {
  Write-Output ''
  Write-Output ("[FAIL] Installation aborted: {0}" -f $reason)
  Write-Output '       Rollback / cleanup command: scripts\install.cmd -Uninstall'
  exit 1
}

# ===================== UNINSTALL =====================
if ($Uninstall) {
  Write-Output '=================================================='
  Write-Output ' WPS Local AI - Uninstall'
  Write-Output '=================================================='
  $gwPort = Get-EffectivePort $effectiveConfigPath $Port

  if (-not $isIsolatedRun) {
    $stopScript = Join-Path $hookDir 'stop-hook.ps1'
    if (Test-Path -LiteralPath $stopScript) {
      Write-Output '[1/4] Stopping hook runner and watchdog gracefully...'
      & $stopScript -HookDir $hookDir -TimeoutSeconds 20
    }
  } else {
    Write-Output ('[1/4] Isolated uninstall (port={0}) -> skipped global hook stop.' -f $gwPort)
  }

  Write-Output ('[2/4] Stopping local gateway on port {0}...' -f $gwPort)
  $stopped = @(Stop-ProjectGatewayOnPort $gwPort)
  if ($stopped.Count -gt 0) {
    Write-Output ('      [OK] Stopped gateway PID(s): {0}' -f ($stopped -join ', '))
  } else {
    Write-Output '      [OK] No project gateway running on this port.'
  }

  $lnkPath = Join-Path $effectiveStartupDir $shortcutName
  Write-Output ('[3/4] Removing Startup shortcut: {0}' -f $lnkPath)
  if (Test-Path -LiteralPath $lnkPath) {
    Remove-Item -LiteralPath $lnkPath -Force
    Write-Output '      [OK] Startup shortcut removed.'
  } else {
    Write-Output '      [OK] Startup shortcut not present.'
  }

  if (-not $isIsolatedRun) {
    Write-Output '[4/4] Cleaning legacy WPS add-in entries (if any)...'
    $uninstAddins = Join-Path $root 'scripts\uninstall-wps-addins.ps1'
    if (Test-Path -LiteralPath $uninstAddins) { & $uninstAddins | Out-Null }
    Write-Output '      [OK] Legacy add-in cleanup checked.'
  } else {
    Write-Output '[4/4] Isolated uninstall -> skipped legacy publish.xml cleanup.'
  }

  Write-Output ''
  Write-Output ('[OK] Uninstall completed. Config preserved at: {0}' -f $effectiveConfigPath)
  Write-Output '     Delete that file manually if you also want to erase your API key.'
  exit 0
}

# ===================== INSTALL =====================
Write-Output '=================================================='
Write-Output ' WPS Local AI - One-Click Installer (v1.2.5)'
Write-Output '=================================================='
Write-Output ('Project Root : {0}' -f $root)
Write-Output ''
Write-Output '--- [1/7] Environment Preflight ---'

# 1a. PowerShell
$psVer = $PSVersionTable.PSVersion
if ($psVer.Major -ge 5) {
  Write-Output ('[OK]   PowerShell : {0} (ExecutionPolicy bypassed by install.cmd)' -f $psVer)
} else {
  Write-Output ('[FAIL] PowerShell : {0} (requires >= 5.1)' -f $psVer)
  Fail-WithRollback 'PowerShell 5.1+ is required.'
}

# 1b. Node.js >= 20
$nodeInfo = Resolve-NodeInfo
if (-not $nodeInfo) {
  Write-Output '[FAIL] Node.js    : not found. Install Node.js >= 20 from https://nodejs.org/'
  Fail-WithRollback 'Node.js >= 20 not found.'
} elseif ($nodeInfo.Major -lt 20) {
  Write-Output ('[FAIL] Node.js    : {0} at {1} (requires >= 20). Upgrade Node.js from https://nodejs.org/' -f $nodeInfo.Version, $nodeInfo.Path)
  Fail-WithRollback ('Node.js version too old: ' + $nodeInfo.Version)
} else {
  Write-Output ('[OK]   Node.js    : {0} ({1})' -f $nodeInfo.Version, $nodeInfo.Path)
}

# 1c. Python + Frida (optional for native WPS panel hook)
$pyInfo = Resolve-PythonWithFrida $Python
$hookAvailable = ($null -ne $pyInfo)
if ($hookAvailable) {
  Write-Output ('[OK]   Python/Frida: {0} (frida {1})' -f $pyInfo.Path, $pyInfo.FridaVersion)
} else {
  Write-Output '[WARN] Python/Frida: not found -> native WPS AI panel hook will be skipped (Gateway + MCP mode still works).'
  Write-Output '       Fix tip: install Python 3.11+ and run: python -m pip install frida pefile'
}

# 1d. WPS Office
$wpsInfo = Detect-WpsInstall
if ($wpsInfo.Root) {
  $verNote = if ($wpsInfo.Version) { $wpsInfo.Version } else { 'unknown' }
  if ($verNote -eq '12.1.0.30323') {
    Write-Output ('[OK]   WPS Office : {0} (tested baseline, running={1})' -f $verNote, $wpsInfo.RunningCount)
  } else {
    Write-Output ('[WARN] WPS Office : {0} (tested baseline is 12.1.0.30323; running={1}). Run hook\verify-after-upgrade.ps1 to confirm.' -f $verNote, $wpsInfo.RunningCount)
  }
} else {
  Write-Output '[WARN] WPS Office : installation not detected in registry or running processes.'
  Write-Output '       Fix tip: install WPS Office x64 (Windows) before using the native AI panel.'
}

# 1e. Port check
$gwPort = Get-EffectivePort $effectiveConfigPath $Port
$gwUrl = "http://127.0.0.1:$gwPort"
$owners = @(Get-PortOwner $gwPort)
$foreignOwners = @($owners | Where-Object { -not $_.IsProjectGateway })
if ($foreignOwners.Count -gt 0) {
  $desc = ($foreignOwners | ForEach-Object { "{0} (PID {1})" -f $_.Name, $_.Pid }) -join ', '
  Write-Output ('[FAIL] Port {0}  : occupied by another process: {1}' -f $gwPort, $desc)
  Write-Output '       Fix tip: stop the conflicting process or change "port" in gateway\config.json.'
  Fail-WithRollback ("Port $gwPort is occupied by $desc")
} elseif ($owners.Count -gt 0) {
  Write-Output ('[OK]   Port {0}  : already served by wps-local-ai gateway (will reuse)' -f $gwPort)
} else {
  Write-Output ('[OK]   Port {0}  : available' -f $gwPort)
}

# --- [2/7] Dependencies ---
Write-Output ''
Write-Output '--- [2/7] Dependencies ---'
$pkgPath = Join-Path $root 'package.json'
$needNpmInstall = $false
if (Test-Path -LiteralPath $pkgPath) {
  try {
    $pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pkg.dependencies -and @($pkg.dependencies.PSObject.Properties).Count -gt 0) {
      if (-not (Test-Path -LiteralPath (Join-Path $root 'node_modules'))) {
        $needNpmInstall = $true
      }
    }
  } catch { }
}
if ($needNpmInstall) {
  Write-Output 'Running npm install...'
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
  if (-not $npmCmd) { Fail-WithRollback 'npm not found in PATH while dependencies are declared.' }
  & $npmCmd.Source install --prefix $root
  if ($LASTEXITCODE -ne 0) { Fail-WithRollback 'npm install failed.' }
  Write-Output '[OK]   Dependencies: npm install completed.'
} else {
  Write-Output '[OK]   Dependencies: zero npm dependencies (no npm install required).'
}

# --- [3/7] Config Initialization & ACL Hardening ---
Write-Output ''
Write-Output '--- [3/7] Config Initialization & Permissions ---'
$exampleConfig = Join-Path $root 'gateway\config.example.json'
if (-not (Test-Path -LiteralPath $effectiveConfigPath)) {
  if (-not (Test-Path -LiteralPath $exampleConfig)) {
    Fail-WithRollback ("Missing config template: $exampleConfig")
  }
  $cfgDir = Split-Path -Parent $effectiveConfigPath
  if ($cfgDir -and (-not (Test-Path -LiteralPath $cfgDir))) {
    New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null
  }
  Copy-Item -LiteralPath $exampleConfig -Destination $effectiveConfigPath -Force
  Write-Output ('[OK]   Config     : created from template at {0}' -f $effectiveConfigPath)
} else {
  Write-Output ('[OK]   Config     : preserved existing file at {0} (idempotent)' -f $effectiveConfigPath)
}

if (Protect-ConfigAcl $effectiveConfigPath) {
  Write-Output '[OK]   Config ACL : restricted to current user + SYSTEM (removed Users/Authenticated Users).'
} else {
  Write-Output '[WARN] Config ACL : could not tighten ACL automatically; check icacls manually.'
}

# --- [4/7] Start Gateway & Hook ---
Write-Output ''
Write-Output '--- [4/7] Start Gateway & Hook ---'
if (-not $isIsolatedRun) {
  $startBat = Join-Path $hookDir 'start-hook.bat'
  if (-not (Test-Path -LiteralPath $startBat)) {
    Fail-WithRollback ("Missing launcher: $startBat")
  }
  & $startBat 'start'
  if ($LASTEXITCODE -ne 0) {
    Fail-WithRollback ("hook\start-hook.bat start exited with code $LASTEXITCODE")
  }
} else {
  if (-not (Test-GatewayHealth $gwPort)) {
    $prevCfg = $env:DSH_GATEWAY_CONFIG
    $prevPort = $env:GATEWAY_PORT
    try {
      if ($Config) { $env:DSH_GATEWAY_CONFIG = $effectiveConfigPath }
      if ($Port -gt 0) { $env:GATEWAY_PORT = [string]$Port }
      Start-Process -FilePath $nodeInfo.Path -ArgumentList ('"{0}"' -f (Join-Path $root 'gateway\server.mjs')) -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    } finally {
      if ($null -eq $prevCfg) { Remove-Item Env:DSH_GATEWAY_CONFIG -ErrorAction SilentlyContinue } else { $env:DSH_GATEWAY_CONFIG = $prevCfg }
      if ($null -eq $prevPort) { Remove-Item Env:GATEWAY_PORT -ErrorAction SilentlyContinue } else { $env:GATEWAY_PORT = $prevPort }
    }
  }
}

$gwReady = $false
for ($i = 0; $i -lt 30; $i++) {
  if (Test-GatewayHealth $gwPort) { $gwReady = $true; break }
  Start-Sleep -Milliseconds 500
}
if (-not $gwReady) {
  Fail-WithRollback ("Gateway failed to become healthy at $gwUrl/api/health")
}
Write-Output ('[OK]   Gateway    : UP at {0}' -f $gwUrl)

if (-not $isIsolatedRun -and $hookAvailable -and $wpsInfo.RunningCount -gt 0) {
  # Give hook runner a brief moment to complete initial attach + selfcheck
  for ($i = 0; $i -lt 15; $i++) {
    try {
      $hs = Invoke-RestMethod -Uri "$gwUrl/api/hook-status" -TimeoutSec 3
      if ($hs.runnerAlive -and $hs.consistency -and $hs.consistency.consistent) { break }
    } catch { }
    Start-Sleep -Seconds 1
  }
  Write-Output '[OK]   Hook/Watchdog: launched via hook\start-hook.bat (WPS running).'
} elseif (-not $isIsolatedRun -and $hookAvailable) {
  Write-Output '[OK]   Hook/Watchdog: watchdog in standby (will auto-attach when WPS starts).'
} elseif ($isIsolatedRun) {
  Write-Output '[OK]   Hook/Watchdog: skipped in isolated run.'
} else {
  Write-Output '[WARN] Hook/Watchdog: skipped (Python/Frida unavailable; MCP-only mode).'
}

# --- [5/7] First-time API Key Guidance ---
Write-Output ''
Write-Output '--- [5/7] Model / API Key Configuration ---'
$cfgObj = $null
try { $cfgObj = Get-Content -LiteralPath $effectiveConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { }
$curKey = ''
if ($cfgObj) {
  if ($cfgObj.modelProfiles -and $cfgObj.modelProfiles.api -and $cfgObj.modelProfiles.api.apiKey) {
    $curKey = [string]$cfgObj.modelProfiles.api.apiKey
  } elseif ($cfgObj.model -and $cfgObj.model.apiKey) {
    $curKey = [string]$cfgObj.model.apiKey
  }
}

$configUiUrl = "$gwUrl/api/ui/config"
if (Test-KeyConfigured $curKey) {
  Write-Output ('[OK]   API Key    : configured ({0})' -f (Mask-ApiKey $curKey))
} else {
  Write-Output '[WARN] API Key    : not configured yet.'
  Write-Output ('       Configure Base URL / API Key / Model at: {0}' -f $configUiUrl)
  Write-Output '       Or open WPS AI panel -> top blue banner / bottom-right API Settings button.'
  if (-not $NonInteractive -and -not $NoBrowser -and -not $isIsolatedRun) {
    Write-Output '       Opening configuration page in your default browser...'
    try { Start-Process $configUiUrl | Out-Null } catch { }
  }
}

# --- [6/7] Autostart Registration ---
Write-Output ''
Write-Output '--- [6/7] Autostart Registration ---'
$lnkPath = Join-Path $effectiveStartupDir $shortcutName
if (-not $NoStartup) {
  if (-not (Test-Path -LiteralPath $effectiveStartupDir)) {
    New-Item -ItemType Directory -Path $effectiveStartupDir -Force | Out-Null
  }
  $launcher = Join-Path $root 'scripts\autostart-launcher.ps1'
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = $psExe
  $sc.Arguments = ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $launcher)
  $sc.WorkingDirectory = $root
  $sc.WindowStyle = 7
  $sc.Description = 'WPS Local AI (Gateway + WPS-gated Watchdog)'
  $sc.Save()
  Write-Output ('[OK]   Autostart  : registered user Startup shortcut (no admin required): {0}' -f $lnkPath)
} else {
  Write-Output '[OK]   Autostart  : skipped (-NoStartup).'
}

# --- [7/7] Post-Install Verification ---
Write-Output ''
Write-Output '--- [7/7] Post-Install Verification ---'
if ($NoVerify) {
  Write-Output '[OK]   Verify     : skipped (-NoVerify).'
} elseif ($isIsolatedRun) {
  $vOk = $true
  foreach ($ep in @('/api/health', '/v1/models', '/api/config', '/api/ui/config')) {
    try {
      $r = Invoke-WebRequest -Uri ($gwUrl + $ep) -UseBasicParsing -TimeoutSec 5
      if ($r.StatusCode -eq 200) {
        Write-Output ('[OK]   Endpoint   : GET {0} -> HTTP 200' -f $ep)
      } else {
        Write-Output ('[FAIL] Endpoint   : GET {0} -> HTTP {1}' -f $ep, $r.StatusCode)
        $vOk = $false
      }
    } catch {
      Write-Output ('[FAIL] Endpoint   : GET {0} -> {1}' -f $ep, $_.Exception.Message)
      $vOk = $false
    }
  }
  if ($vOk) {
    Write-Output 'VERDICT: OK (isolated install verified)'
  } else {
    Fail-WithRollback 'Isolated endpoint verification failed.'
  }
} else {
  $verifyScript = Join-Path $hookDir 'verify-after-upgrade.ps1'
  if (Test-Path -LiteralPath $verifyScript) {
    & $verifyScript -Gateway $gwUrl
    $vrc = $LASTEXITCODE
    if ($vrc -eq 0) {
      Write-Output '[OK]   Verify     : verify-after-upgrade VERDICT=OK'
    } elseif ($vrc -eq 1) {
      Write-Output '[WARN] Verify     : verify-after-upgrade VERDICT=RETEST (open WPS or check details above)'
    } else {
      Write-Output '[WARN] Verify     : verify-after-upgrade VERDICT=FAIL (see details above; rollback: scripts\install.cmd -Uninstall)'
    }
  } else {
    Write-Output '[WARN] Verify     : hook\verify-after-upgrade.ps1 not found.'
  }
}

Write-Output ''
Write-Output '=================================================='
Write-Output ('[OK] WPS Local AI install finished. Settings UI: {0}' -f $configUiUrl)
Write-Output '     Rollback / Uninstall: scripts\install.cmd -Uninstall'
Write-Output '=================================================='
exit 0
