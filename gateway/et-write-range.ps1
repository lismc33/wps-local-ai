# stage66/66-D (E-06) et-write-range.ps1 - write parsed batch-generate values into the
# current WPS ET selection via COM (ROT bind).
# stdin : {"values":["..."],"matrix":[[...]],"force":bool,"mode":"selection|grid","rows":int,"cols":int,"strict":bool,"dryRun":bool,"snapshotDir":"..."}
# stdout: single-line UTF-8 JSON
#   {"ok":true,"written":N,"rows":R,"cols":C,"target":"J2:J9","sheet":"...","path":"...","mode":"...","strict":bool,"snapshotId":"..."}
#   {"ok":false,"needConfirm":true,"target":"J2:J9","nonEmpty":8,"preview":[".."]}
#   {"ok":false,"error":"reason"}
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public class EtRotBind {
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

function Col-Letter([int]$col) {
  $s = ''
  while ($col -gt 0) {
    $m = ($col - 1) % 26
    $s = [char](65 + $m) + $s
    $col = [int](($col - $m - 1) / 26)
  }
  return $s
}
function Out-Js([object]$o) {
  Write-Output ($o | ConvertTo-Json -Compress -Depth 6)
}

try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $stdinStream = [Console]::OpenStandardInput()
  $ms = New-Object System.IO.MemoryStream
  $stdinStream.CopyTo($ms)
  $raw = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
  $req = $raw | ConvertFrom-Json
} catch {
  Out-Js @{ ok = $false; error = ('stdin JSON parse failed: ' + $_.Exception.Message) }
  exit 0
}

$mode = if ($req.mode -eq 'selection') { 'selection' } else { 'grid' }
$strict = [bool]$req.strict
$dryRun = [bool]$req.dryRun
$force = [bool]$req.force
$reqRows = if ($req.rows) { [int]$req.rows } else { 0 }
$reqCols = if ($req.cols) { [int]$req.cols } else { 0 }
$snapshotDir = if ($req.snapshotDir) { [string]$req.snapshotDir } else { $env:TEMP }

$grid = New-Object 'System.Collections.Generic.List[System.Collections.Generic.List[string]]'
$maxCols = 1
if ($req.matrix) {
  foreach ($rowItem in @($req.matrix)) {
    $cells = New-Object 'System.Collections.Generic.List[string]'
    if ($rowItem -is [System.Array]) {
      foreach ($cItem in $rowItem) { $cells.Add([string]$cItem) }
    } else {
      $cells.Add([string]$rowItem)
    }
    if ($cells.Count -gt $maxCols) { $maxCols = $cells.Count }
    $grid.Add($cells)
  }
} elseif ($req.values) {
  foreach ($v in @($req.values)) {
    $cells = New-Object 'System.Collections.Generic.List[string]'
    $sv = [string]$v
    if ($mode -eq 'selection' -and $strict -and $reqCols -eq 1) {
      $cells.Add($sv.Replace("`t", ' '))
    } else {
      foreach ($part in ($sv -split "`t")) { $cells.Add($part) }
    }
    if ($cells.Count -gt $maxCols) { $maxCols = $cells.Count }
    $grid.Add($cells)
  }
}
if ($grid.Count -eq 0) { Out-Js @{ ok = $false; error = 'values is empty' }; exit 0 }

$suffixes = [string[]]@('.xlsx', '.et', '.xlsm', '.csv')
$wbs = [EtRotBind]::BindWorkbooksBySuffixes($suffixes)
if (-not $wbs -or $wbs.Count -eq 0) {
  Out-Js @{ ok = $false; error = 'no active WPS Spreadsheets workbook found' }
  exit 0
}
$wb = $null
$app = $null
foreach ($cand in $wbs) {
  try {
    if ($cand.Application -and $cand.Application.ActiveWorkbook) {
      $app = $cand.Application
      $wb = $app.ActiveWorkbook
      break
    }
  } catch {}
}
if (-not $wb) {
  $wb = $wbs[0]
  $app = $wb.Application
}

try {
  $ws = $wb.ActiveSheet
  if ($wb.ReadOnly) {
    Out-Js @{ ok = $false; error = 'active workbook is read-only' }
    exit 0
  }
  if ($ws.ProtectContents) {
    Out-Js @{ ok = $false; error = 'active worksheet is protected' }
    exit 0
  }
  $win = $app.ActiveWindow
  if (-not $win) {
    Out-Js @{ ok = $false; error = 'no active spreadsheet window' }
    exit 0
  }
  $sel = $win.RangeSelection
  if (-not $sel) {
    Out-Js @{ ok = $false; error = 'no active RangeSelection' }
    exit 0
  }
  $r0 = [int]$sel.Row
  $c0 = [int]$sel.Column
  if ($r0 -lt 1) { $r0 = 1 }
  if ($c0 -lt 1) { $c0 = 1 }
  $selRows = [int]$sel.Rows.Count
  $selCols = [int]$sel.Columns.Count

  if ($mode -eq 'selection' -and $strict) {
    if ($reqRows -gt 0 -and $reqRows -ne $selRows) {
      Out-Js @{ ok = $false; error = ('selection rows changed: expected=' + $reqRows + ' got=' + $selRows) }
      exit 0
    }
    if ($reqCols -gt 0 -and $reqCols -ne $selCols) {
      Out-Js @{ ok = $false; error = ('selection cols changed: expected=' + $reqCols + ' got=' + $selCols) }
      exit 0
    }
    if ($grid.Count -lt $selRows) {
      Out-Js @{ ok = $false; error = ('rows insufficient: expected=' + $selRows + ' got=' + $grid.Count) }
      exit 0
    }
    $rows = $selRows
    $cols = $selCols
    # Strict selection mode: never expand beyond selection dimensions
    $target = $sel.Resize($rows, $cols)
  } else {
    $rows = $grid.Count
    $cols = $maxCols
    $target = $ws.Cells.Item($r0, $c0).Resize($rows, $cols)
  }

  $addr = (Col-Letter $c0) + $r0 + ':' + (Col-Letter ($c0 + $cols - 1)) + ($r0 + $rows - 1)

  # Build normalized write matrix (rows x cols)
  $matrixOut = New-Object 'System.Collections.Generic.List[object]'
  $data = New-Object 'object[,]' $rows, $cols
  for ($r = 1; $r -le $rows; $r++) {
    $rowArr = New-Object 'System.Collections.Generic.List[string]'
    for ($c = 1; $c -le $cols; $c++) {
      $cellVal = ''
      if ($c -le $grid[$r - 1].Count) {
        $cellVal = [string]$grid[$r - 1][$c - 1]
      }
      $data[($r - 1), ($c - 1)] = $cellVal
      $rowArr.Add($cellVal)
    }
    $matrixOut.Add($rowArr.ToArray())
  }

  if ($dryRun) {
    Out-Js @{
      ok = $true
      dryRun = $true
      mode = $mode
      strict = $strict
      rows = $rows
      cols = $cols
      target = $addr
      sheet = [string]$ws.Name
      matrix = $matrixOut.ToArray()
    }
    exit 0
  }

  # Read existing values for nonEmpty check + undo snapshot
  $nonEmpty = 0
  $preview = New-Object 'System.Collections.Generic.List[string]'
  $origMatrix = New-Object 'System.Collections.Generic.List[object]'
  for ($r = 1; $r -le $rows; $r++) {
    $origRow = New-Object 'System.Collections.Generic.List[string]'
    for ($c = 1; $c -le $cols; $c++) {
      $val = ''
      try { $val = [string]$target.Cells.Item($r, $c).Value2 } catch { $val = '' }
      if ($null -eq $val) { $val = '' }
      $origRow.Add($val)
      if ($val -ne '') {
        $nonEmpty++
        if ($preview.Count -lt 4) { $preview.Add($val) }
      }
    }
    $origMatrix.Add($origRow.ToArray())
  }

  if (-not $force -and $nonEmpty -gt 0) {
    Out-Js @{
      ok = $false
      needConfirm = $true
      target = $addr
      nonEmpty = $nonEmpty
      preview = $preview.ToArray()
      mode = $mode
      strict = $strict
      rows = $rows
      cols = $cols
    }
    exit 0
  }

  # Save undo snapshot JSON before writing
  $snapshotId = 'snap-' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '-' + (Get-Random -Minimum 1000 -Maximum 9999)
  try {
    if (-not (Test-Path -LiteralPath $snapshotDir)) {
      New-Item -ItemType Directory -Path $snapshotDir -Force | Out-Null
    }
    $snapObj = @{
      snapshotId = $snapshotId
      sheet = [string]$ws.Name
      path = [string]$wb.FullName
      row0 = $r0
      col0 = $c0
      rows = $rows
      cols = $cols
      target = $addr
      values = $origMatrix.ToArray()
      createdAt = [DateTimeOffset]::UtcNow.ToString('o')
    }
    $snapPath = Join-Path $snapshotDir ($snapshotId + '.json')
    $snapJson = $snapObj | ConvertTo-Json -Compress -Depth 6
    [System.IO.File]::WriteAllText($snapPath, $snapJson, (New-Object System.Text.UTF8Encoding($false)))
  } catch {
    $snapshotId = ''
  }

  $target.Value2 = $data
  Out-Js @{
    ok = $true
    written = ($rows * $cols)
    rows = $rows
    cols = $cols
    target = $addr
    sheet = [string]$ws.Name
    path = [string]$wb.FullName
    mode = $mode
    strict = $strict
    snapshotId = $snapshotId
  }
} catch {
  Out-Js @{ ok = $false; error = ('COM write failed: ' + $_.Exception.Message) }
}
