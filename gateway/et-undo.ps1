# stage66-D (A3) et-undo.ps1 - undo last writeback via Application.Undo or snapshot restore
# stdin : {"snapshotPath":"...","snapshotId":"..."}
# stdout: single-line UTF-8 JSON
#   {"ok":true,"mode":"app|snapshot","target":"J2:J9","snapshotId":"..."}
#   {"ok":false,"error":"reason"}
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public class EtRotUndoBind {
  [DllImport("ole32.dll")] public static extern int CreateBindCtx(int reserved, out IBindCtx ppbc);
  [DllImport("ole32.dll")] public static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable pprot);
  public static List<object> BindWorkbooksBySuffixes(string[] suffixes) {
    var list = new List<object>();
    IBindCtx bc; CreateBindCtx(0, out bc);
    IRunningObjectTable rot; GetRunningObjectTable(0, out rot);
    IEnumMoniker e; rot.EnumRunning(out e);
    IMoniker[] mon = new IMoniker[1];
    Guid iid = new Guid("00020400-0000-0000-C000-000000000046");
    while (e.Next(1, mon, IntPtr.Zero) == 0) {
      string name = "";
      try { mon[0].GetDisplayName(bc, null, out name); } catch { continue; }
      foreach (var sfx in suffixes) {
        if (name.EndsWith(sfx, StringComparison.OrdinalIgnoreCase)) {
          try {
            object obj; mon[0].BindToObject(bc, null, ref iid, out obj);
            if (obj != null) list.Add(obj);
          } catch {}
          break;
        }
      }
    }
    return list;
  }
}
'@
Add-Type -TypeDefinition $src

function Out-Js([object]$o) {
  Write-Output ($o | ConvertTo-Json -Compress -Depth 6)
}

[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

try {
  $stdinStream = [Console]::OpenStandardInput()
  $ms = New-Object System.IO.MemoryStream
  $stdinStream.CopyTo($ms)
  $raw = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
  $req = if ($raw.Trim()) { $raw | ConvertFrom-Json } else { @{} }
} catch {
  Out-Js @{ ok = $false; error = ('stdin JSON parse failed: ' + $_.Exception.Message) }
  exit 0
}

$snapPath = if ($req.snapshotPath) { [string]$req.snapshotPath } else { '' }
$snapId = if ($req.snapshotId) { [string]$req.snapshotId } else { '' }
$snap = $null
if ($snapPath -and (Test-Path -LiteralPath $snapPath)) {
  try {
    $snapRaw = [System.IO.File]::ReadAllText($snapPath, [System.Text.Encoding]::UTF8)
    $snap = $snapRaw | ConvertFrom-Json
    if (-not $snapId -and $snap.snapshotId) { $snapId = [string]$snap.snapshotId }
  } catch {
    $snap = $null
  }
}

try {
  $suffixes = [string[]]@('.xlsx', '.et', '.xlsm', '.csv')
  $wbs = [EtRotUndoBind]::BindWorkbooksBySuffixes($suffixes)
  if (-not $wbs -or $wbs.Count -eq 0) {
    Out-Js @{ ok = $false; error = 'no active WPS Spreadsheets workbook found' }
    exit 0
  }

  $wb = $null
  $app = $null
  foreach ($cand in $wbs) {
    try {
      if ($snap -and $snap.path -and ([string]$cand.FullName -eq [string]$snap.path)) {
        $wb = $cand
        $app = $cand.Application
        break
      }
    } catch {}
  }
  if (-not $wb) {
    foreach ($cand in $wbs) {
      try {
        if ($cand.Application -and $cand.Application.ActiveWorkbook) {
          $app = $cand.Application
          $wb = $app.ActiveWorkbook
          break
        }
      } catch {}
    }
  }
  if (-not $wb) {
    $wb = $wbs[0]
    $app = $wb.Application
  }

  $ws = $null
  if ($snap -and $snap.sheet) {
    try { $ws = $wb.Worksheets.Item([string]$snap.sheet) } catch { $ws = $null }
  }
  if (-not $ws) {
    $ws = $wb.ActiveSheet
  }

  # 1) Try Application.Undo first
  $appUndoWorked = $false
  try {
    $app.Undo()
    if ($snap -and $snap.row0 -and $snap.col0 -and $snap.rows -and $snap.cols) {
      # Verify whether Application.Undo actually restored the snapshot values
      $r0 = [int]$snap.row0
      $c0 = [int]$snap.col0
      $rows = [int]$snap.rows
      $cols = [int]$snap.cols
      $tgt = $ws.Cells.Item($r0, $c0).Resize($rows, $cols)
      $allMatch = $true
      for ($r = 1; $r -le $rows; $r++) {
        $snapRow = $snap.values[$r - 1]
        for ($c = 1; $c -le $cols; $c++) {
          $curVal = ''
          try { $curVal = [string]$tgt.Cells.Item($r, $c).Value2 } catch { $curVal = '' }
          if ($null -eq $curVal) { $curVal = '' }
          $expVal = ''
          if ($snapRow -is [System.Array] -and $c -le $snapRow.Count -and $null -ne $snapRow[$c - 1]) {
            $expVal = [string]$snapRow[$c - 1]
          } elseif (-not ($snapRow -is [System.Array]) -and $c -eq 1 -and $null -ne $snapRow) {
            $expVal = [string]$snapRow
          }
          if ($curVal -ne $expVal) { $allMatch = $false; break }
        }
        if (-not $allMatch) { break }
      }
      if ($allMatch) { $appUndoWorked = $true }
    } else {
      $appUndoWorked = $true
    }
  } catch {
    $appUndoWorked = $false
  }

  if ($appUndoWorked) {
    Out-Js @{
      ok = $true
      mode = 'app'
      target = if ($snap -and $snap.target) { [string]$snap.target } else { '' }
      snapshotId = $snapId
    }
    exit 0
  }

  # 2) Fallback: restore snapshot values directly
  if (-not $snap -or -not $snap.row0 -or -not $snap.col0 -or -not $snap.rows -or -not $snap.cols) {
    Out-Js @{ ok = $false; error = 'Application.Undo unavailable and no snapshot found' }
    exit 0
  }
  $r0 = [int]$snap.row0
  $c0 = [int]$snap.col0
  $rows = [int]$snap.rows
  $cols = [int]$snap.cols
  $tgt = $ws.Cells.Item($r0, $c0).Resize($rows, $cols)
  $data = New-Object 'object[,]' $rows, $cols
  for ($r = 1; $r -le $rows; $r++) {
    $snapRow = $snap.values[$r - 1]
    for ($c = 1; $c -le $cols; $c++) {
      $v = ''
      if ($snapRow -is [System.Array] -and $c -le $snapRow.Count -and $null -ne $snapRow[$c - 1]) {
        $v = [string]$snapRow[$c - 1]
      } elseif (-not ($snapRow -is [System.Array]) -and $c -eq 1 -and $null -ne $snapRow) {
        $v = [string]$snapRow
      }
      $data[($r - 1), ($c - 1)] = $v
    }
  }
  $tgt.Value2 = $data
  Out-Js @{
    ok = $true
    mode = 'snapshot'
    target = [string]$snap.target
    rows = $rows
    cols = $cols
    snapshotId = $snapId
  }
} catch {
  Out-Js @{ ok = $false; error = ('COM undo failed: ' + $_.Exception.Message) }
}
