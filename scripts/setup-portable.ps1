# setup-portable.ps1 - Portable installer and uninstaller for WPS Local AI.
# Strictly ASCII-only for Windows PowerShell 5.1 compatibility across all code pages.
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$CliArgs
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$hookDir = Join-Path $root 'hook'
$shortcutName = 'WPS-Local-AI.lnk'

# ---- parse CLI flags ----
$mode = 'install'
$withAddins = $false
$nonInteractive = $false
$startupChoice = ''
$startupDir = ''
$configOverride = ''
$portOverride = 0
$pythonOverride = ''

if (-not $CliArgs) { $CliArgs = @() }
for ($i = 0; $i -lt $CliArgs.Count; $i++) {
  $arg = [string]$CliArgs[$i]
  if (-not $arg) { continue }
  $lower = $arg.ToLowerInvariant()
  if ($lower -eq 'uninstall' -or $lower -eq '--uninstall') {
    $mode = 'uninstall'
  } elseif ($lower -eq '--with-addins') {
    $withAddins = $true
  } elseif ($lower -eq '--non-interactive') {
    $nonInteractive = $true
  } elseif ($lower -like '--startup=*') {
    $startupChoice = $arg.Substring(10).Trim().ToLowerInvariant()
  } elseif ($lower -eq '--startup' -and ($i + 1) -lt $CliArgs.Count) {
    $i++; $startupChoice = ([string]$CliArgs[$i]).Trim().ToLowerInvariant()
  } elseif ($lower -like '--startup-dir=*') {
    $startupDir = $arg.Substring(14).Trim()
  } elseif ($lower -eq '--startup-dir' -and ($i + 1) -lt $CliArgs.Count) {
    $i++; $startupDir = ([string]$CliArgs[$i]).Trim()
  } elseif ($lower -like '--config=*') {
    $configOverride = $arg.Substring(9).Trim()
  } elseif ($lower -eq '--config' -and ($i + 1) -lt $CliArgs.Count) {
    $i++; $configOverride = ([string]$CliArgs[$i]).Trim()
  } elseif ($lower -like '--port=*') {
    $portOverride = [int]$arg.Substring(7).Trim()
  } elseif ($lower -eq '--port' -and ($i + 1) -lt $CliArgs.Count) {
    $i++; $portOverride = [int]([string]$CliArgs[$i]).Trim()
  } elseif ($lower -like '--python=*') {
    $pythonOverride = $arg.Substring(9).Trim()
  } elseif ($lower -eq '--python' -and ($i + 1) -lt $CliArgs.Count) {
    $i++; $pythonOverride = ([string]$CliArgs[$i]).Trim()
  } elseif ($lower -eq '--help' -or $lower -eq '-h' -or $lower -eq '/?') {
    Write-Output 'Usage: install.bat [uninstall] [--with-addins] [--non-interactive] [--startup=yes|no] [--startup-dir <path>] [--config <path>] [--port <num>] [--python <path>]'
    exit 0
  } else {
    Write-Output ("[WARN] Unknown argument ignored: {0}" -f $arg)
  }
}

$defaultStartupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$effectiveStartupDir = if ($startupDir) { $startupDir } else { $defaultStartupDir }
$effectiveConfigPath = if ($configOverride) { $configOverride } else { Join-Path $root 'gateway\config.json' }
$isIsolatedRun = ($portOverride -gt 0 -and $portOverride -ne 8788) -or ($configOverride.Length -gt 0) -or ($startupDir.Length -gt 0)

function Mask-ApiKey([string]$raw) {
  if (-not $raw) { return '(empty)' }
  $s = $raw.Trim()
  if ($s.Length -le 4) { return '****' }
  if ($s.Length -le 8) { return ($s.Substring(0, 2) + '***' + $s.Substring($s.Length - 2)) }
  if ($s.StartsWith('sk-')) { return ('sk-***' + $s.Substring($s.Length - 4)) }
  return ($s.Substring(0, 3) + '***' + $s.Substring($s.Length - 4))
}

function Test-HttpUrl([string]$url) {
  if (-not $url) { return $false }
  try {
    $u = [System.Uri]$url
    return (($u.Scheme -eq 'http' -or $u.Scheme -eq 'https') -and $u.Host.Length -gt 0)
  } catch {
    return $false
  }
}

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
      $exited = $p.WaitForExit(10000)
      if ($exited -and $p.ExitCode -eq 0) {
        return @{ Path = $cand; FridaVersion = $out }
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

function Write-JsonAtomic([string]$path, [object]$obj) {
  $dir = Split-Path -Parent $path
  if ($dir -and (-not (Test-Path -LiteralPath $dir))) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  $json = ($obj | ConvertTo-Json -Depth 10) + "`n"
  $tmp = "$path.tmp-$PID-$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($tmp, $json, $utf8NoBom)
  Move-Item -LiteralPath $tmp -Destination $path -Force
}

function Stop-ProjectGatewayOnPort([int]$gwPort) {
  $stopped = @()
  $pids = @()
  try {
    $conns = @(Get-NetTCPConnection -LocalPort $gwPort -State Listen -ErrorAction SilentlyContinue)
    foreach ($c in $conns) {
      if ($c.OwningProcess -gt 0) { $pids += [int]$c.OwningProcess }
    }
  } catch { }
  $pids = @($pids | Select-Object -Unique)
  foreach ($procId in $pids) {
    try {
      $wmi = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $procId) -ErrorAction SilentlyContinue
      if (-not $wmi) { continue }
      $name = ([string]$wmi.Name).ToLowerInvariant()
      $cmd = [string]$wmi.CommandLine
      if ($name -eq 'node.exe' -and ($cmd -like '*gateway*server.mjs*' -or $cmd -like '*server.mjs*')) {
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        $stopped += $procId
      }
    } catch { }
  }
  return $stopped
}

function Get-HookOrWatchdogAlive {
  $runners = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*wps_ai_hook.py*' })
  if ($runners.Count -gt 0) { return $true }
  $hbFile = Join-Path $hookDir 'hook_watchdog.heartbeat'
  if (Test-Path -LiteralPath $hbFile) {
    try {
      $hb = Get-Content -LiteralPath $hbFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($hb.pid) {
        $p = Get-Process -Id ([int]$hb.pid) -ErrorAction SilentlyContinue
        if ($p) { return $true }
      }
    } catch { }
  }
  return $false
}

function Escape-JsonString([string]$s) {
  if ($null -eq $s) { return '' }
  return $s.Replace('\', '\\').Replace('"', '\"')
}

# ===================== UNINSTALL =====================
if ($mode -eq 'uninstall') {
  Write-Output '=================================================='
  Write-Output ' WPS Local AI - Portable Uninstall'
  Write-Output '=================================================='

  $gwPort = Get-EffectivePort $effectiveConfigPath $portOverride

  # 1. Gracefully stop hook / watchdog via stop-hook.ps1 (no taskkill, only on live default port)
  if (-not $isIsolatedRun) {
    if (Get-HookOrWatchdogAlive) {
      Write-Output '[1/4] Stopping hook runner and watchdog gracefully (stop-hook.ps1)...'
      $stopScript = Join-Path $hookDir 'stop-hook.ps1'
      if (Test-Path -LiteralPath $stopScript) {
        & $stopScript -HookDir $hookDir -TimeoutSeconds 20
      }
    } else {
      Write-Output '[1/4] Hook runner / watchdog not running (skipped).'
    }
  } else {
    Write-Output ('[1/4] Isolated uninstall (port={0}) -> skipping global hook stop.' -f $gwPort)
  }

  # 2. Stop project gateway listening on target port
  Write-Output ('[2/4] Stopping local gateway on port {0}...' -f $gwPort)
  $stoppedPids = @(Stop-ProjectGatewayOnPort $gwPort)
  if ($stoppedPids.Count -gt 0) {
    Write-Output ('      Stopped gateway node.exe PID(s): {0}' -f ($stoppedPids -join ', '))
  } else {
    Write-Output '      No project gateway process listening on this port.'
  }

  # 3. Remove user Startup shortcut
  $lnkPath = Join-Path $effectiveStartupDir $shortcutName
  Write-Output ('[3/4] Checking Startup shortcut: {0}' -f $lnkPath)
  if (Test-Path -LiteralPath $lnkPath) {
    Remove-Item -LiteralPath $lnkPath -Force
    Write-Output '      Removed Startup shortcut.'
  } else {
    Write-Output '      Startup shortcut not present.'
  }

  # 4. Clean up legacy WPS add-ins registration (skip in isolated run unless default)
  if (-not $isIsolatedRun) {
    Write-Output '[4/4] Cleaning up legacy WPS add-in entries (if any)...'
    $uninstAddins = Join-Path $root 'scripts\uninstall-wps-addins.ps1'
    if (Test-Path -LiteralPath $uninstAddins) {
      & $uninstAddins
    }
  } else {
    Write-Output '[4/4] Isolated uninstall -> skipping global WPS publish.xml cleanup.'
  }

  Write-Output ''
  Write-Output ('[DONE] Uninstall completed. Config preserved at: {0}' -f $effectiveConfigPath)
  Write-Output '       To remove config completely, delete that file manually.'
  Write-Output '       WPS has been restored to official cloud AI.'
  exit 0
}

# ===================== INSTALL =====================
Write-Output '=================================================='
Write-Output ' WPS Local AI - Portable Setup (Step 4)'
Write-Output '=================================================='
Write-Output ('Root   : {0}' -f $root)

# 1. Runtime detection
$node = Resolve-NodePath
if (-not $node) {
  Write-Error '[ERROR] Node.js not found (checked runtime\node.exe and PATH). Cannot continue.'
  exit 1
}
$nodeVer = (& $node -v 2>$null)
Write-Output ('[1/6] Node.js : {0} ({1})' -f $nodeVer, $node)

$pyInfo = Resolve-PythonWithFrida $pythonOverride
$hookAvailable = ($null -ne $pyInfo)
if ($hookAvailable) {
  Write-Output ('[1/6] Python  : {0} (frida {1}) -> Native WPS AI panel hook available' -f $pyInfo.Path, $pyInfo.FridaVersion)
} else {
  Write-Output '[WARN] Python/Frida unavailable -> Native WPS AI panel hook skipped; Gateway + MCP mode is ready.'
}

# 2. Legacy add-ins (removed since stage55; kept as deprecated no-op)
if ($withAddins) {
  Write-Output '[2/6] [DEPRECATED] --with-addins is no longer supported: legacy DSH AI sidebar was removed (stage55). Use the native WPS AI panel entry or http://127.0.0.1:8788/api/ui/config instead.'
} else {
  Write-Output '[2/6] Legacy WPS add-in sidebar skipped (default; removed since stage55).'
}

# 3. Config initialization and optional interactive model setup
$exampleConfig = Join-Path $root 'gateway\config.example.json'
if (-not (Test-Path -LiteralPath $effectiveConfigPath)) {
  if (-not (Test-Path -LiteralPath $exampleConfig)) {
    Write-Error ('[ERROR] Missing config template: {0}' -f $exampleConfig)
    exit 1
  }
  $cfgDir = Split-Path -Parent $effectiveConfigPath
  if ($cfgDir -and (-not (Test-Path -LiteralPath $cfgDir))) {
    New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null
  }
  Copy-Item -LiteralPath $exampleConfig -Destination $effectiveConfigPath -Force
  Write-Output ('[3/6] Created config from template: {0}' -f $effectiveConfigPath)
} else {
  Write-Output ('[3/6] Using existing config: {0}' -f $effectiveConfigPath)
}

$cfgObj = Get-Content -LiteralPath $effectiveConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $nonInteractive) {
  if (-not $cfgObj.modelProfiles) {
    $cfgObj | Add-Member -MemberType NoteProperty -Name modelProfiles -Value ([pscustomobject]@{}) -Force
  }
  if (-not $cfgObj.modelProfiles.api) {
    $apiInit = [pscustomobject]@{
      label       = 'API'
      provider    = 'openai-compatible'
      baseUrl     = 'http://127.0.0.1:11434/v1'
      apiKey      = ''
      name        = 'qwen2.5:14b'
      temperature = 0.2
    }
    $cfgObj.modelProfiles | Add-Member -MemberType NoteProperty -Name api -Value $apiInit -Force
  }
  $apiProf = $cfgObj.modelProfiles.api
  $curBase = [string]$apiProf.baseUrl
  $curKey = [string]$apiProf.apiKey
  $curName = [string]$apiProf.name

  Write-Output ''
  Write-Output 'Configure modelProfiles.api (press Enter to keep current value):'
  $inBase = Read-Host ("  API Base URL [{0}]" -f $curBase)
  if ($inBase -and $inBase.Trim().Length -gt 0) {
    $trimmedBase = $inBase.Trim().TrimEnd('/')
    if (Test-HttpUrl $trimmedBase) {
      $apiProf.baseUrl = $trimmedBase
    } else {
      Write-Output '  [WARN] Invalid URL (must start with http:// or https://), keeping current value.'
    }
  }

  $secKey = Read-Host ("  API Key [{0}] (hidden input, Enter to keep)" -f (Mask-ApiKey $curKey)) -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secKey)
  try {
    $plainKey = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  if ($plainKey -and $plainKey.Trim().Length -gt 0) {
    $apiProf.apiKey = $plainKey.Trim()
  }

  $inName = Read-Host ("  Model Name [{0}]" -f $curName)
  if ($inName -and $inName.Trim().Length -gt 0) {
    $apiProf.name = $inName.Trim()
  }

  if ($cfgObj.model) {
    $cfgObj.model.baseUrl = $apiProf.baseUrl
    $cfgObj.model.apiKey = $apiProf.apiKey
    $cfgObj.model.name = $apiProf.name
  }
  Write-JsonAtomic $effectiveConfigPath $cfgObj
  Write-Output '      Saved config atomically (apiKey masked).'
}

# 4. Start Gateway + optional WPS-gated Watchdog
$gwPort = Get-EffectivePort $effectiveConfigPath $portOverride
$gwUrl = "http://127.0.0.1:$gwPort"
if (Test-GatewayHealth $gwPort) {
  Write-Output ('[4/6] Gateway already UP at {0} (reusing).' -f $gwUrl)
} else {
  Write-Output ('[4/6] Starting local gateway at {0}...' -f $gwUrl)
  $prevCfg = $env:DSH_GATEWAY_CONFIG
  $prevPort = $env:GATEWAY_PORT
  try {
    if ($configOverride) { $env:DSH_GATEWAY_CONFIG = $effectiveConfigPath }
    if ($portOverride -gt 0) { $env:GATEWAY_PORT = [string]$portOverride }
    Start-Process -FilePath $node -ArgumentList ('"{0}"' -f (Join-Path $root 'gateway\server.mjs')) -WorkingDirectory $root -WindowStyle Hidden | Out-Null
  } finally {
    if ($null -eq $prevCfg) { Remove-Item Env:DSH_GATEWAY_CONFIG -ErrorAction SilentlyContinue } else { $env:DSH_GATEWAY_CONFIG = $prevCfg }
    if ($null -eq $prevPort) { Remove-Item Env:GATEWAY_PORT -ErrorAction SilentlyContinue } else { $env:GATEWAY_PORT = $prevPort }
  }

  $gwReady = $false
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-GatewayHealth $gwPort) { $gwReady = $true; break }
  }
  if (-not $gwReady) {
    Write-Error ('[ERROR] Gateway failed to become healthy at {0}/api/health' -f $gwUrl)
    exit 1
  }
  Write-Output ('      Gateway started and healthy at {0}' -f $gwUrl)
}

if ($hookAvailable) {
  if ($isIsolatedRun) {
    Write-Output ('[4/6] Isolated run (port={0}) -> skipping global hook_watchdog.ps1 launch.' -f $gwPort)
  } else {
    $stopFile = Join-Path $hookDir 'hook.stop'
    if (Test-Path -LiteralPath $stopFile) { Remove-Item -LiteralPath $stopFile -Force -ErrorAction SilentlyContinue }
    $hbFile = Join-Path $hookDir 'hook_watchdog.heartbeat'
    $wdRunning = $false
    if (Test-Path -LiteralPath $hbFile) {
      try {
        $hb = Get-Content -LiteralPath $hbFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($hb.pid -and (Get-Process -Id ([int]$hb.pid) -ErrorAction SilentlyContinue)) { $wdRunning = $true }
      } catch { }
    }
    if (-not $wdRunning) {
      $wdScript = Join-Path $hookDir 'hook_watchdog.ps1'
      $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
      if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
      $wdArgs = ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Gateway "{1}"' -f $wdScript, $gwUrl)
      Start-Process -FilePath $psExe -ArgumentList $wdArgs -WorkingDirectory $hookDir -WindowStyle Hidden | Out-Null
      Write-Output '      Launched WPS-gated hook_watchdog.ps1 (active when wps.exe runs, standby otherwise).'
    } else {
      Write-Output '      WPS-gated hook_watchdog.ps1 already running.'
    }
  }
} else {
  Write-Output '[4/6] Hook watchdog skipped (degraded MCP-only mode).'
}

# 5. User-level Startup shortcut (no admin, no schtasks)
$createShortcut = $false
if ($startupChoice -eq 'yes' -or $startupChoice -eq 'y' -or $startupChoice -eq 'true' -or $startupChoice -eq '1') {
  $createShortcut = $true
} elseif ($startupChoice -eq 'no' -or $startupChoice -eq 'n' -or $startupChoice -eq 'false' -or $startupChoice -eq '0') {
  $createShortcut = $false
} elseif (-not $nonInteractive) {
  $ans = Read-Host 'Create Startup shortcut for Gateway + WPS-gated Watchdog? [Y/n]'
  $createShortcut = (-not $ans) -or ($ans.Trim().ToLowerInvariant().StartsWith('y'))
}

$lnkPath = Join-Path $effectiveStartupDir $shortcutName
if ($createShortcut) {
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
  Write-Output ('[5/6] Created Startup shortcut: {0}' -f $lnkPath)
} else {
  Write-Output '[5/6] Startup shortcut skipped.'
}

# 6. Print integration summary
$modeLabel = if ($hookAvailable) { 'Full (Native WPS AI Panel + MCP)' } else { 'Degraded (MCP-only; Python/Frida unavailable)' }
$mcpScript = Join-Path $root 'mcp\wps-ai-mcp.mjs'
$nodeJson = Escape-JsonString $node
$mcpJson = Escape-JsonString $mcpScript

Write-Output ''
Write-Output '[6/6] Setup Complete'
Write-Output '--------------------------------------------------'
Write-Output ('  Gateway URL : {0}' -f $gwUrl)
Write-Output ('  Mode        : {0}' -f $modeLabel)
Write-Output ('  Config File : {0}' -f $effectiveConfigPath)
Write-Output ''
Write-Output '  MCP Server Config (DSH / WorkBuddy / ZCode / Cursor):'
Write-Output '  {'
Write-Output '    "mcpServers": {'
Write-Output '      "wps-ai": {'
Write-Output ('        "command": "{0}",' -f $nodeJson)
Write-Output ('        "args": ["{0}"],' -f $mcpJson)
Write-Output ('        "env": {{ "WPS_AI_GATEWAY": "{0}" }}' -f $gwUrl)
Write-Output '      }'
Write-Output '    }'
Write-Output '  }'
Write-Output ''
Write-Output '  Tip: Open WPS AI panel and click the top-right settings button anytime to hot-reload model settings.'
Write-Output '--------------------------------------------------'
exit 0
