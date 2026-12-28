# stage66 (E-06) et-write-range.ps1 - write parsed batch-generate values into the
# current WPS ET selection via COM. Binds the already-open workbook from the
# Running Object Table (GetActiveObject is not registered by et.exe in this host).
# stdin : {"values":["..."],"force":bool}   (a value containing a TAB expands columns)
# stdout: single-line JSON
#   {"ok":true,"written":N,"target":"J2:J9","sheet":"...","path":"..."}
#   {"ok":false,"needConfirm":true,"target":"J2:J9","nonEmpty":8,"preview":[".."]}
#   {"ok":false,"error":"reason"}
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public class EtRotBind {
  [DllImport("ole32.dll")] public static extern int CreateBindCtx(int reserved, out IBindCtx ppbc);
  [DllImport("ole32.dll")] public static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable pprot);
  public static object BindWorkbookBySuffix(string suffix) {
    IBindCtx bc; CreateBindCtx(0, out bc);
    IRunningObjectTable rot; GetRunningObjectTable(0, out rot);
    IEnumMoniker e; rot.EnumRunning(out e);
    IMoniker[] mon = new IMoniker[1];
    Guid iid = new Guid("00020400-0000-0000-C000-000000000046");
    while (e.Next(1, mon, IntPtr.Zero) == 0) {
      string name; mon[0].GetDisplayName(bc, null, out name);
      if (name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) {
        object obj; mon[0].BindToObject(bc, null, ref iid, out obj);
        return obj;
      }
    }
    return null;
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
  Write-Output ($o | ConvertTo-Json -Compress -Depth 4)
}

try {
  # force UTF-8 both ways: Node pipes UTF-8 JSON in and decodes UTF-8 out
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $stdinStream = [Console]::OpenStandardInput()
  $ms = New-Object System.IO.MemoryStream
  $stdinStream.CopyTo($ms)
  $raw = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
  $req = $raw | ConvertFrom-Json
} catch {
  Out-Js @{ ok = $false; error = 'stdin JSON 解析失败: ' + $_.Exception.Message }
  exit 0
}
$values = @()
if ($req.values) { foreach ($v in @($req.values)) { $values += [string]$v } }
$force = [bool]$req.force
if ($values.Count -eq 0) { Out-Js @{ ok = $false; error = 'values 为空' }; exit 0 }

$suffixes = @('.xlsx', '.et', '.xlsm', '.csv')
$wb = $null
foreach ($sfx in $suffixes) {
  try { $wb = [EtRotBind]::BindWorkbookBySuffix($sfx) } catch { $wb = $null }
  if ($wb) { break }
}
if (-not $wb) {
  Out-Js @{ ok = $false; error = '未找到正在运行的 WPS 表格工作簿（请先打开目标表格再点「写入选区」）' }
  exit 0
}
try {
  $app = $wb.Application
  $ws = $wb.ActiveSheet
  if ($wb.ReadOnly) {
    Out-Js @{ ok = $false; error = '当前工作簿为只读模式，无法写入选区' }
    exit 0
  }
  if ($ws.ProtectContents) {
    Out-Js @{ ok = $false; error = '当前工作表受保护（只读），无法写入选区' }
    exit 0
  }
  $win = $app.ActiveWindow
  if (-not $win) {
    Out-Js @{ ok = $false; error = '当前无活动表格窗口，请先切换到目标表格' }
    exit 0
  }
  $sel = $win.RangeSelection
  if (-not $sel) {
    Out-Js @{ ok = $false; error = '当前无有效选区，请先在表格中选中目标单元格' }
    exit 0
  }
  $r0 = [int]$sel.Row
  $c0 = [int]$sel.Column
  if ($r0 -lt 1) { $r0 = 1 }
  if ($c0 -lt 1) { $c0 = 1 }
  # normalize: rows of columns (TAB expands horizontally)
  $grid = New-Object 'System.Collections.Generic.List[System.Collections.Generic.List[string]]'
  $maxCols = 1
  foreach ($v in $values) {
    $cells = New-Object 'System.Collections.Generic.List[string]'
    foreach ($part in ($v -split "`t")) { $cells.Add($part) }
    if ($cells.Count -gt $maxCols) { $maxCols = $cells.Count }
    $grid.Add($cells)
  }
  $rows = $grid.Count
  $target = $ws.Cells.Item($r0, $c0).Resize($rows, $maxCols)

  if (-not $force) {
    $nonEmpty = 0
    $preview = New-Object 'System.Collections.Generic.List[string]'
    for ($r = 1; $r -le $rows; $r++) {
      for ($c = 1; $c -le $maxCols; $c++) {
        $val = ''
        try { $val = [string]$target.Cells.Item($r, $c).Value2 } catch { $val = '' }
        if ($val -ne '' -and $null -ne $val) {
          $nonEmpty++
          if ($preview.Count -lt 4) { $preview.Add($val) }
        }
      }
    }
    if ($nonEmpty -gt 0) {
      $addr = (Col-Letter $c0) + $r0 + ':' + (Col-Letter ($c0 + $maxCols - 1)) + ($r0 + $rows - 1)
      Out-Js @{ ok = $false; needConfirm = $true; target = $addr; nonEmpty = $nonEmpty; preview = $preview.ToArray() }
      exit 0
    }
  }

  $data = New-Object 'object[,]' $rows, $maxCols
  for ($r = 1; $r -le $rows; $r++) {
    for ($c = 1; $c -le $maxCols; $c++) {
      if ($c -le $grid[$r - 1].Count) { $data[($r - 1), ($c - 1)] = [string]$grid[$r - 1][$c - 1] }
      else { $data[($r - 1), ($c - 1)] = '' }
    }
  }
  $target.Value2 = $data
  $addr2 = (Col-Letter $c0) + $r0 + ':' + (Col-Letter ($c0 + $maxCols - 1)) + ($r0 + $rows - 1)
  Out-Js @{ ok = $true; written = ($rows * $maxCols); rows = $rows; target = $addr2; sheet = [string]$ws.Name; path = [string]$wb.FullName }
} catch {
  Out-Js @{ ok = $false; error = 'COM 写入失败: ' + $_.Exception.Message }
}
