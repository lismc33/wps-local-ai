# stage66-D (A1) et-selection-info.ps1 - read-only COM probe of current WPS ET selection
# stdout: single-line UTF-8 JSON
#   {"ok":true,"sheet":"...","address":"J2:J9","row0":2,"col0":10,"rows":8,"cols":1,"isEmpty":true,"header":"...","refColumns":[{"col":"C","header":"...","samples":["..."]}]}
#   {"ok":false,"error":"reason"}
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public class EtRotSelBind {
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

function Trunc-Str([string]$s, [int]$maxLen) {
  if ($null -eq $s) { return '' }
  $t = $s.Replace("`r", ' ').Replace("`n", ' ').Trim()
  if ($t.Length -gt $maxLen) { return $t.Substring(0, $maxLen) }
  return $t
}

function Out-Js([object]$o) {
  Write-Output ($o | ConvertTo-Json -Compress -Depth 6)
}

[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

try {
  $suffixes = [string[]]@('.xlsx', '.et', '.xlsm', '.csv')
  $wbs = [EtRotSelBind]::BindWorkbooksBySuffixes($suffixes)
  if (-not $wbs -or $wbs.Count -eq 0) {
    Out-Js @{ ok = $false; error = 'no active WPS Spreadsheets workbook found' }
    exit 0
  }

  $wb = $null
  $app = $null
  foreach ($cand in $wbs) {
    try {
      $cApp = $cand.Application
      if ($cApp -and $cApp.ActiveWorkbook) {
        $app = $cApp
        $wb = $cApp.ActiveWorkbook
        break
      }
    } catch {}
  }
  if (-not $wb) {
    if ($wbs.Count -gt 1) {
      Out-Js @{ ok = $false; error = 'multiple open workbooks and no active window found' }
      exit 0
    }
    $wb = $wbs[0]
    $app = $wb.Application
  }

  $win = $null
  try { $win = $app.ActiveWindow } catch { $win = $null }
  if (-not $win) {
    Out-Js @{ ok = $false; error = 'no active spreadsheet window' }
    exit 0
  }

  $ws = $null
  try { $ws = $wb.ActiveSheet } catch { $ws = $null }
  if (-not $ws) {
    Out-Js @{ ok = $false; error = 'no active worksheet' }
    exit 0
  }

  $sel = $null
  try { $sel = $win.RangeSelection } catch { $sel = $null }
  if (-not $sel) {
    Out-Js @{ ok = $false; error = 'no active RangeSelection' }
    exit 0
  }

  $areasCount = 1
  try { $areasCount = [int]$sel.Areas.Count } catch { $areasCount = 1 }
  if ($areasCount -gt 1) {
    Out-Js @{ ok = $false; error = 'multi-area selection is not supported' }
    exit 0
  }

  $r0 = [int]$sel.Row
  $c0 = [int]$sel.Column
  $rows = [int]$sel.Rows.Count
  $cols = [int]$sel.Columns.Count
  if ($r0 -lt 1) { $r0 = 1 }
  if ($c0 -lt 1) { $c0 = 1 }
  if ($rows -lt 1 -or $cols -lt 1) {
    Out-Js @{ ok = $false; error = 'empty selection dimensions' }
    exit 0
  }
  if ($rows -gt 500) {
    Out-Js @{ ok = $false; error = ('selection rows exceed limit 500 (got ' + $rows + ')') }
    exit 0
  }

  $addr = (Col-Letter $c0) + $r0 + ':' + (Col-Letter ($c0 + $cols - 1)) + ($r0 + $rows - 1)

  # Check if selection is completely empty (read-only)
  $isEmpty = $true
  for ($r = 1; $r -le $rows; $r++) {
    for ($c = 1; $c -le $cols; $c++) {
      $v = ''
      try { $v = [string]$sel.Cells.Item($r, $c).Value2 } catch { $v = '' }
      if ($null -ne $v -and $v.Trim() -ne '') {
        $isEmpty = $false
        break
      }
    }
    if (-not $isEmpty) { break }
  }

  # Read header of selection first column (row 1 or r0-1)
  $header = ''
  if ($r0 -gt 1) {
    try { $header = Trunc-Str ([string]$ws.Cells.Item(1, $c0).Value2) 40 } catch { $header = '' }
    if ($header -eq '' -and $r0 -gt 2) {
      try { $header = Trunc-Str ([string]$ws.Cells.Item($r0 - 1, $c0).Value2) 40 } catch { $header = '' }
    }
  }

  # Read reference columns to the left of selection (up to 2 non-empty columns)
  $leftCols = New-Object 'System.Collections.Generic.List[object]'
  $headerRow = if ($r0 -gt 1) { 1 } else { 1 }
  for ($rc = $c0 - 1; $rc -ge 1; $rc--) {
    $hVal = ''
    if ($r0 -gt 1) {
      try { $hVal = Trunc-Str ([string]$ws.Cells.Item($headerRow, $rc).Value2) 40 } catch { $hVal = '' }
    }
    $samples = New-Object 'System.Collections.Generic.List[string]'
    $hasData = $false
    $textCount = 0
    for ($ri = 0; $ri -lt $rows; $ri++) {
      $sv = ''
      try { $sv = Trunc-Str ([string]$ws.Cells.Item($r0 + $ri, $rc).Value2) 40 } catch { $sv = '' }
      if ($sv -ne '') {
        $hasData = $true
        $numTmp = 0.0
        if (-not [double]::TryParse($sv, [ref]$numTmp)) { $textCount++ }
      }
      $samples.Add($sv)
    }
    if ($hasData -or $hVal -ne '') {
      $leftCols.Add(@{
        colIdx = $rc
        col = (Col-Letter $rc)
        header = $hVal
        samples = $samples.ToArray()
        isText = ($textCount -gt 0)
      })
    }
  }

  # Select default 1..2 left columns; if both nearest are numeric and a text column exists further left, include the nearest text column
  $picked = New-Object 'System.Collections.Generic.List[object]'
  if ($leftCols.Count -gt 0) {
    $picked.Add($leftCols[0])
    if ($leftCols.Count -gt 1) {
      if (-not $leftCols[0].isText -and -not $leftCols[1].isText) {
        $textCol = $null
        for ($k = 2; $k -lt $leftCols.Count; $k++) {
          if ($leftCols[$k].isText) { $textCol = $leftCols[$k]; break }
        }
        if ($textCol) { $picked.Add($textCol) }
        else { $picked.Add($leftCols[1]) }
      } else {
        $picked.Add($leftCols[1])
      }
    }
  }

  # Sort picked columns left-to-right and strip internal keys
  $refOut = New-Object 'System.Collections.Generic.List[object]'
  foreach ($p in ($picked | Sort-Object { $_.colIdx })) {
    $refOut.Add(@{
      col = $p.col
      header = $p.header
      samples = $p.samples
    })
  }

  Out-Js @{
    ok = $true
    sheet = [string]$ws.Name
    address = $addr
    row0 = $r0
    col0 = $c0
    rows = $rows
    cols = $cols
    isEmpty = $isEmpty
    header = $header
    refColumns = $refOut.ToArray()
  }
} catch {
  Out-Js @{ ok = $false; error = ('COM read failed: ' + $_.Exception.Message) }
}
