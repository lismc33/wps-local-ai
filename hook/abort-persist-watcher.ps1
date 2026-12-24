# abort-persist-watcher.ps1
# WPS AI「停止生成」时，把服务端已流式显示但尚未落盘的正文追加到当前文档。
# 该进程应由与 WPS 同完整性级别的 PowerShell 启动；所有 COM 操作均 try/catch。

param(
  [string]$RequestDir = (Join-Path $PSScriptRoot '..\.cache\abort-requests'),
  [int]$PollMs = 100
)

$ErrorActionPreference = 'Continue'

Add-Type -ReferencedAssemblies @('Microsoft.CSharp.dll') -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DshAbortNativeOm {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr state);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr state);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr state);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("oleacc.dll")] public static extern int AccessibleObjectFromWindow(
    IntPtr hWnd, uint objectId, ref Guid iid,
    [MarshalAs(UnmanagedType.Interface)] out object result);

  public static object FindWordApplication() {
    object application = null;
    Guid iid = new Guid("00020400-0000-0000-C000-000000000046");
    EnumWindows(delegate(IntPtr top, IntPtr unused) {
      if (!IsWindowVisible(top)) return true;
      EnumChildWindows(top, delegate(IntPtr child, IntPtr alsoUnused) {
        StringBuilder name = new StringBuilder(64);
        GetClassName(child, name, name.Capacity);
        if (name.ToString() != "_WwG") return true;
        try {
          object document = null;
          int hr = AccessibleObjectFromWindow(child, 0xFFFFFFF0u, ref iid, out document);
          if (hr == 0 && document != null) {
            dynamic candidate = ((dynamic)document).Application;
            string path = "";
            try { path = Convert.ToString(candidate.Path); } catch (Exception) { }
            if (path.IndexOf("WPS Office", StringComparison.OrdinalIgnoreCase) >= 0 ||
                path.IndexOf("Kingsoft", StringComparison.OrdinalIgnoreCase) >= 0) {
              application = candidate;
            }
          }
        } catch (Exception) { }
        return application == null;
      }, IntPtr.Zero);
      return application == null;
    }, IntPtr.Zero);
    return application;
  }
}
'@

function Write-Response([string]$Path, [object]$Value) {
  $tmp = "$Path.tmp"
  try {
    $Value | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $tmp -Encoding UTF8
    Move-Item -LiteralPath $tmp -Destination $Path -Force
  } catch {
    try { Set-Content -LiteralPath $Path -Value '{"ok":false,"error":"response write failed"}' -Encoding UTF8 } catch { }
  }
}

function Append-Text([string]$Text) {
  $out = [ordered]@{ ok = $false; method = 'nativeOM-range-text'; chars = 0 }
  try {
    $app = [DshAbortNativeOm]::FindWordApplication()
    if (-not $app) { $out.error = 'WPS native object model unavailable'; return $out }
    $doc = $app.ActiveDocument
    if (-not $doc) { $out.error = 'no active document'; return $out }

    $wordText = $Text.Replace("`r`n", "`r").Replace("`n", "`r")
    if (-not $wordText.EndsWith("`r")) { $wordText += "`r" }

    # 面板内的「停止即解锁」观察器每 200ms 检查一次。stage32：官方 stop 会先弹「停止确认」对话框，
    # 解锁发生在用户点击「继续停止」之后，因此等待窗口放宽到 30s（150 x 200ms），覆盖人工确认耗时。
    $protection = -1
    for ($attempt = 0; $attempt -lt 150; $attempt++) {
      try { $protection = [int]$doc.ProtectionType } catch { }
      if ($protection -eq -1) { break }
      Start-Sleep -Milliseconds 200
    }
    if ($protection -ne -1) { $out.error = 'document is protected'; return $out }

    # native writer 若已完整落盘，停止回滚后仍可能保留同一正文；用尾部指纹避免重复追加。
    $currentText = ''
    try { $currentText = [string]$doc.Content.Text } catch { }
    $trimmed = $wordText.TrimEnd("`r")
    if ($trimmed.Length -gt 0) {
      $probeLength = [Math]::Min(80, $trimmed.Length)
      $probe = $trimmed.Substring($trimmed.Length - $probeLength, $probeLength)
      if ($currentText.Contains($probe)) {
        $out.ok = $true
        $out.skipped = 'already-present'
        $out.chars = $trimmed.Length
        return $out
      }
    }

    $end = [int]$doc.Content.End - 1
    if ($end -lt 0) { $end = 0 }
    $range = $doc.Range($end, $end)
    $range.Text = $wordText

    $out.ok = $true
    $out.chars = $wordText.Length
    try { $out.doc = [string]$doc.Name } catch { }
    $out.protectionBefore = $protection
    return $out
  } catch {
    $out.error = [string]$_.Exception.Message
    return $out
  }
}

New-Item -ItemType Directory -Path $RequestDir -Force | Out-Null
Write-Output ("[abort-watcher] started dir=" + $RequestDir)

while ($true) {
  try {
    $requests = Get-ChildItem -LiteralPath $RequestDir -Filter '*.request.json' -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime
    foreach ($request in $requests) {
      $responsePath = Join-Path $RequestDir ($request.BaseName -replace '\.request$', '.response.json')
      try {
        $raw = Get-Content -LiteralPath $request.FullName -Raw -Encoding UTF8
        $payload = $raw | ConvertFrom-Json
        $result = Append-Text ([string]$payload.text)
        $result.id = [string]$payload.id
        Write-Response $responsePath $result
      } catch {
        Write-Response $responsePath ([ordered]@{ ok = $false; error = [string]$_.Exception.Message })
      } finally {
        try { Remove-Item -LiteralPath $request.FullName -Force } catch { }
      }
    }
  } catch { }
  Start-Sleep -Milliseconds $PollMs
}
