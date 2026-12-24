# DEPRECATED (stage55): the legacy DSH AI ribbon add-in was removed.
# This script is kept for historical reference only; do not run it.
# Use the native WPS AI panel entry or http://127.0.0.1:8788/api/ui/config instead.
$ErrorActionPreference = "Stop"

$GatewayHost = "127.0.0.1"
$GatewayPort = 8788
$Base = "http://$GatewayHost`:$GatewayPort/addins"
$PublishDir = Join-Path $env:APPDATA "kingsoft\wps\jsaddons"
$PublishPath = Join-Path $PublishDir "publish.xml"

if (-not (Test-Path $PublishDir)) {
  New-Item -ItemType Directory -Path $PublishDir -Force | Out-Null
}

$entries = @(
  ('<jspluginonline name="dsh-local-ai-wps" type="wps" url="' + $Base + '/wps/" enable="true" install="null"/>'),
  ('<jspluginonline name="dsh-local-ai-et" type="et" url="' + $Base + '/et/" enable="true" install="null"/>'),
  ('<jspluginonline name="dsh-local-ai-wpp" type="wpp" url="' + $Base + '/wpp/" enable="true" install="null"/>')
)

if (Test-Path $PublishPath) {
  $lines = Get-Content -LiteralPath $PublishPath
  $lines = $lines | Where-Object {
    $_ -notmatch 'dsh-local-ai-wps' -and $_ -notmatch 'dsh-local-ai-et' -and $_ -notmatch 'dsh-local-ai-wpp'
  }
} else {
  $lines = @('<?xml version="1.0" encoding="UTF-8"?>', '<jsplugins>', '</jsplugins>')
}

$insertAt = -1
for ($i = 0; $i -lt $lines.Count; $i++) {
  if ($lines[$i] -match '</jsplugins>') {
    $insertAt = $i
    break
  }
}

if ($insertAt -lt 0) {
  $lines += '<jsplugins>'
  $lines += '</jsplugins>'
  $insertAt = $lines.Count - 1
}

$newLines = @()
$newLines += $lines[0..($insertAt - 1)]
$newLines += $entries
$newLines += $lines[$insertAt..($lines.Count - 1)]

$backup = "$PublishPath.bak.dsh-local-ai"
Copy-Item -LiteralPath $PublishPath -Destination $backup -Force -ErrorAction SilentlyContinue
Set-Content -LiteralPath $PublishPath -Value ($newLines -join "`r`n") -Encoding UTF8

Write-Output "Installed WPS add-in entries into:"
Write-Output $PublishPath
Write-Output "Backup:"
Write-Output $backup
$entries | ForEach-Object { Write-Output $_ }
