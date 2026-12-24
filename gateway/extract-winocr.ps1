# extract-winocr.ps1 -- stage50 (42-H1/v1.2.2) local OCR helper for scanned PDF pages.
# Reads one image file (PNG/JPG/BMP from the pdf page raster), runs Windows.Media.Ocr
# with a 2x pre-upscale (BitmapTransform), and prints ONE compact JSON line:
#   {"ok":true,"langUsed":"zh-Hans-CN","lines":12,"chars":345,"text":"..."}
# Notes:
#   - ASCII-only source (PS 5.1 reads .ps1 by ANSI; keep it pure ASCII).
#   - No text beyond OCR result is emitted; no cookies/tokens ever touch this file.
#   - Caller (gateway\pdf-bridge.mjs) enforces the overall 20s budget via timeout.
param(
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [int]$MaxDim = 3200
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Fail([string]$msg) {
  $out = @{ ok = $false; error = $msg; text = '' }
  [Console]::Out.Write((ConvertTo-Json $out -Compress))
  exit 1
}

if (-not (Test-Path -LiteralPath $ImagePath)) { Fail "image not found: $ImagePath" }

try { Add-Type -AssemblyName System.Runtime.WindowsRuntime } catch { Fail "Add-Type failed: $($_.Exception.Message)" }

# WinRT IAsyncOperation -> Task helper (same pattern as the pre-stage50 inline snippet)
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
if (-not $asTaskGeneric) { Fail 'AsTask generic method not found' }
function Await($op, $t) {
  $m = $asTaskGeneric.MakeGenericMethod($t)
  $task = $m.Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.ExifOrientationMode, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.ColorManagementMode, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null

try {
  $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
  $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
} catch { Fail "decode open failed: $($_.Exception.Message)" }

$pw = [int]$decoder.PixelWidth
$ph = [int]$decoder.PixelHeight
if ($pw -le 0 -or $ph -le 0) { Fail "bad bitmap size ${pw}x${ph}" }

# stage50: 2x pre-upscale for small scanned glyphs; clamp to MaxDim on the long edge.
$scale = 2.0
if ([Math]::Max($pw, $ph) * $scale -gt $MaxDim) { $scale = $MaxDim / [Math]::Max($pw, $ph) }
$sw = [Math]::Max(1, [int][Math]::Round($pw * $scale))
$sh = [Math]::Max(1, [int][Math]::Round($ph * $scale))

try {
  $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
  $transform.ScaledWidth = [uint32]$sw
  $transform.ScaledHeight = [uint32]$sh
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
      $transform,
      [Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation,
      [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
} catch {
  # Fallback: no upscale if the transform path is unavailable (older builds).
  try {
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $sw = $pw; $sh = $ph
  } catch { Fail "software bitmap failed: $($_.Exception.Message)" }
}

# Engine pick: OS preferred recognizer languages first (LanguageTag is readable on
# Language objects; OcrEngine.RecognitionLanguage projects as null on PS 5.1), then
# explicit zh-Hans-CN / en-US probes, deduped by tag.
$candidateTags = @()
try {
  $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
  foreach ($l in $avail) {
    $t = ''
    try { $t = [string]$l.LanguageTag } catch { }
    if ($t -and $candidateTags -notcontains $t) { $candidateTags += $t }
  }
} catch { }
foreach ($t in @('zh-Hans-CN', 'en-US')) {
  if ($candidateTags -notcontains $t) { $candidateTags += $t }
}
$engines = @()
foreach ($tag in $candidateTags) {
  try {
    $lang = New-Object Windows.Globalization.Language $tag
    $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    if ($e) { $engines += @{ engine = $e; tag = $tag } }
  } catch { }
}
if (-not $engines.Count) {
  try {
    $e = [Windows.Media.Ocr.OcrEngine]::MaxAvailableDimension()
    if ($e) { $engines += @{ engine = $e; tag = 'max-available' } } else { Fail 'no OCR engine available' }
  } catch { Fail "no OCR engine available: $($_.Exception.Message)" }
}

$bestText = ''
$bestLang = ''
foreach ($it in $engines) {
  try {
    $result = Await ($it.engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $t = [string]$result.Text
    if ($t.Length -gt $bestText.Length) { $bestText = $t; $bestLang = [string]$it.tag }
    if ($bestText.Length -ge 12000) { break }
  } catch { }
}

$bestText = $bestText.Trim()
if ($bestText.Length -gt 12000) { $bestText = $bestText.Substring(0, 12000) }
$lines = 0
if ($bestText) { $lines = ([regex]::Matches($bestText, "`n")).Count + 1 }
$out = @{ ok = [bool]$bestText; langUsed = $bestLang; lines = $lines; chars = $bestText.Length; width = $sw; height = $sh; text = $bestText }
[Console]::Out.Write((ConvertTo-Json $out -Compress))
if ($bestText) { exit 0 } else { exit 2 }
