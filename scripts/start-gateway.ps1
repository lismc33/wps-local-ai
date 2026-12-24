$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Gateway = Join-Path $Root "gateway\server.mjs"

$proc = Start-Process -FilePath "node" -ArgumentList @($Gateway) -WorkingDirectory $Root -WindowStyle Hidden -PassThru
Write-Output "Started gateway PID=$($proc.Id)"
Write-Output "Health: http://127.0.0.1:8788/api/health"
