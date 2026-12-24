$ErrorActionPreference = "Stop"
$PublishPath = Join-Path $env:APPDATA "kingsoft\wps\jsaddons\publish.xml"

if (-not (Test-Path $PublishPath)) {
  Write-Output "Nothing to uninstall: $PublishPath"
  exit 0
}

$lines = Get-Content -LiteralPath $PublishPath
$lines = $lines | Where-Object {
  $_ -notmatch 'dsh-local-ai-wps' -and $_ -notmatch 'dsh-local-ai-et' -and $_ -notmatch 'dsh-local-ai-wpp'
}

Set-Content -LiteralPath $PublishPath -Value $lines -Encoding UTF8
Write-Output "Removed dsh-local-ai entries from:"
Write-Output $PublishPath
