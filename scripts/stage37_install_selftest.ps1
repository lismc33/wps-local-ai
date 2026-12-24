# stage37_install_selftest.ps1 - PATH-isolated 3-scenario acceptance test for Step 4 portable installer.
# Strictly ASCII-only. Does not touch real gateway\config.json, real Startup folder, or live WPS.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$installBat = Join-Path $root 'install.bat'
$realConfig = Join-Path $root 'gateway\config.json'
$realStartupLnk = Join-Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup') 'DSH-WPS-Local-AI.lnk'
$realPublishXml = Join-Path $env:APPDATA 'kingsoft\wps\jsaddons\publish.xml'

function Get-FileHashOrNull([string]$p) {
  if (Test-Path -LiteralPath $p) { return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash }
  return $null
}

function Get-FreePort {
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  $listener.Stop()
  return $port
}

function Test-Health([int]$port) {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/health" -f $port) -UseBasicParsing -TimeoutSec 3
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Invoke-IsolatedInstallBat([string]$argString) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = Join-Path $env:SystemRoot 'System32\cmd.exe'
  $psi.Arguments = ('/c ""{0}" {1}"' -f $installBat, $argString)
  $psi.WorkingDirectory = $root
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  # Shrink PATH so neither system node nor system python is reachable via PATH
  $psi.EnvironmentVariables['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
  $p = [System.Diagnostics.Process]::Start($psi)
  $stdout = $p.StandardOutput.ReadToEnd()
  $stderr = $p.StandardError.ReadToEnd()
  $p.WaitForExit(90000) | Out-Null
  return @{ ExitCode = $p.ExitCode; Stdout = $stdout; Stderr = $stderr }
}

function Assert-True([bool]$cond, [string]$msg) {
  if (-not $cond) { throw ("ASSERTION FAILED: {0}" -f $msg) }
}

# Snapshot real machine state
$origRealCfgHash = Get-FileHashOrNull $realConfig
$origRealLnkExists = Test-Path -LiteralPath $realStartupLnk
$origPublishHash = Get-FileHashOrNull $realPublishXml
$origWpsPids = @(Get-Process -Name 'wps' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id } | Sort-Object)

$tmpRoot = Join-Path $env:TEMP ('dsh-stage37-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$tmpStartup1 = Join-Path $tmpRoot 'Startup1'
$tmpStartup2 = Join-Path $tmpRoot 'Startup2'
$tmpCfg1 = Join-Path $tmpRoot 'config1.json'
$tmpCfg2 = Join-Path $tmpRoot 'config2.json'
$port1 = Get-FreePort
$port2 = Get-FreePort

New-Item -ItemType Directory -Path $tmpRoot -Force | Out-Null

try {
  Write-Output ('[SETUP] Isolated tmp={0} port1={1} port2={2}' -f $tmpRoot, $port1, $port2)

  # ---- Scenario 1: Full portable install + Startup shortcut + default no addins ----
  Write-Output '--- SCENARIO 1: Full portable install (PATH-isolated) ---'
  $r1 = Invoke-IsolatedInstallBat ('--non-interactive --startup=yes --startup-dir "{0}" --config "{1}" --port {2}' -f $tmpStartup1, $tmpCfg1, $port1)
  Write-Output $r1.Stdout.Trim()
  if ($r1.Stderr.Trim()) { Write-Output ('[STDERR] ' + $r1.Stderr.Trim()) }
  Assert-True ($r1.ExitCode -eq 0) ('Scenario 1 exit code expected 0, got ' + $r1.ExitCode)
  Assert-True (Test-Path -LiteralPath $tmpCfg1) 'Scenario 1 did not create temp config.json'
  $cfgParsed = Get-Content -LiteralPath $tmpCfg1 -Raw -Encoding UTF8 | ConvertFrom-Json
  Assert-True ($null -ne $cfgParsed.modelProfiles.api) 'Scenario 1 config missing modelProfiles.api'
  Assert-True (Test-Health $port1) ('Scenario 1 gateway not healthy on port ' + $port1)
  Assert-True ($r1.Stdout -match 'runtime\\\\node\.exe') 'Scenario 1 mcpServers output missing runtime\\node.exe'
  Assert-True ($r1.Stdout -match 'mcp\\\\wps-ai-mcp\.mjs') 'Scenario 1 mcpServers output missing mcp\\wps-ai-mcp.mjs'
  Assert-True ($r1.Stdout -match 'Legacy WPS add-in sidebar skipped') 'Scenario 1 did not skip legacy addins'

  $lnk1 = Join-Path $tmpStartup1 'DSH-WPS-Local-AI.lnk'
  Assert-True (Test-Path -LiteralPath $lnk1) 'Scenario 1 Startup shortcut not created'
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($lnk1)
  Assert-True ($sc.TargetPath -like '*powershell.exe') ('Unexpected shortcut target: ' + $sc.TargetPath)
  Assert-True ($sc.Arguments -like '*autostart-launcher.ps1*') ('Unexpected shortcut args: ' + $sc.Arguments)
  Assert-True ((Get-FileHashOrNull $realPublishXml) -eq $origPublishHash) 'Scenario 1 unexpectedly modified publish.xml'
  Write-Output ('[PASS] Scenario 1 OK: gateway=200 shortcutTarget={0} args={1}' -f $sc.TargetPath, $sc.Arguments)

  # ---- Scenario 2: Missing Python/Frida graceful degradation ----
  Write-Output ''
  Write-Output '--- SCENARIO 2: Missing Python/Frida graceful degradation (PATH-isolated) ---'
  $r2 = Invoke-IsolatedInstallBat ('--non-interactive --startup=no --startup-dir "{0}" --config "{1}" --port {2} --python "C:\nonexistent\python.exe"' -f $tmpStartup2, $tmpCfg2, $port2)
  Write-Output $r2.Stdout.Trim()
  if ($r2.Stderr.Trim()) { Write-Output ('[STDERR] ' + $r2.Stderr.Trim()) }
  Assert-True ($r2.ExitCode -eq 0) ('Scenario 2 exit code expected 0, got ' + $r2.ExitCode)
  Assert-True ($r2.Stdout -match 'Python/Frida unavailable') 'Scenario 2 missing Python/Frida warning'
  Assert-True ($r2.Stdout -match 'Degraded \(MCP-only') 'Scenario 2 missing Degraded (MCP-only) mode indicator'
  Assert-True (Test-Health $port2) ('Scenario 2 gateway not healthy on port ' + $port2)
  Write-Output '[PASS] Scenario 2 OK: degraded gracefully to MCP-only, gateway=200'

  # Clean up port2 gateway before Scenario 3
  $r2u = Invoke-IsolatedInstallBat ('uninstall --config "{0}" --port {1} --startup-dir "{2}"' -f $tmpCfg2, $port2, $tmpStartup2)
  Assert-True ($r2u.ExitCode -eq 0) ('Scenario 2 cleanup uninstall failed: ' + $r2u.ExitCode)

  # ---- Scenario 3: Full uninstall on Scenario 1 isolated environment ----
  Write-Output ''
  Write-Output '--- SCENARIO 3: Full uninstall (PATH-isolated) ---'
  $r3 = Invoke-IsolatedInstallBat ('uninstall --config "{0}" --port {1} --startup-dir "{2}"' -f $tmpCfg1, $port1, $tmpStartup1)
  Write-Output $r3.Stdout.Trim()
  if ($r3.Stderr.Trim()) { Write-Output ('[STDERR] ' + $r3.Stderr.Trim()) }
  Assert-True ($r3.ExitCode -eq 0) ('Scenario 3 exit code expected 0, got ' + $r3.ExitCode)
  Assert-True (-not (Test-Path -LiteralPath $lnk1)) 'Scenario 3 did not remove Startup shortcut'
  Start-Sleep -Milliseconds 500
  Assert-True (-not (Test-Health $port1)) ('Scenario 3 gateway still listening on port ' + $port1)
  Assert-True (Test-Path -LiteralPath $tmpCfg1) 'Scenario 3 should preserve config.json'

  # Verify real machine state untouched
  Assert-True ((Get-FileHashOrNull $realConfig) -eq $origRealCfgHash) 'Real gateway\config.json was modified!'
  Assert-True ((Test-Path -LiteralPath $realStartupLnk) -eq $origRealLnkExists) 'Real Startup shortcut state changed!'
  Assert-True ((Get-FileHashOrNull $realPublishXml) -eq $origPublishHash) 'Real publish.xml was modified!'
  $nowWpsPids = @(Get-Process -Name 'wps' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id } | Sort-Object)
  Assert-True (($origWpsPids -join ',') -eq ($nowWpsPids -join ',')) 'Live wps.exe PIDs changed during test!'

  Write-Output '[PASS] Scenario 3 OK: shortcut removed, temp gateway stopped, real config/Startup/WPS untouched.'
  Write-Output ''
  Write-Output 'ALL 3 SCENARIOS PASSED!'
} finally {
  # Best-effort cleanup of temp gateways & temp dir
  foreach ($p in @($port1, $port2)) {
    try {
      $conns = @(Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
      foreach ($c in $conns) {
        $wmi = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $c.OwningProcess) -ErrorAction SilentlyContinue
        if ($wmi -and $wmi.Name -eq 'node.exe' -and $wmi.CommandLine -like '*server.mjs*') {
          Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
        }
      }
    } catch { }
  }
  Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
}
