# stage32_cold.ps1 - cold-start helpers (ASCII-only source).
#   -Action exit    : Alt+F4 on the WPS main window (home page), wait until no wps.exe remains
#   -Action launch  : start wps.exe cold, wait for main window, Ctrl+N -> blank doc, return title/pid
#   -Action history : click WPS AI tab then "history sessions" (window-relative, measured 2026-12-20:
#                     AI tab (1287,55), history entry (1133,107)); re-measure after WPS upgrade/DPI change
#   -Action shot    : screenshot main window
param([string]$Action = 'list', [string]$Path = 'C:\Users\Public\stage32_cold.png', [int]$X = 0, [int]$Y = 0)
$ErrorActionPreference = 'Continue'
$sig = @'
using System;
using System.Runtime.InteropServices;
public struct RECT32 { public int L, T, R, B; }
public class FW32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT32 r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void LeftClick(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(250); mouse_event(0x02,0,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(120); mouse_event(0x04,0,0,0,UIntPtr.Zero); }
  public static void Key(byte vk) { keybd_event(vk,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(60); keybd_event(vk,0,2,UIntPtr.Zero); }
  public static void Combo(byte mod, byte vk) { keybd_event(mod,0,0,UIntPtr.Zero); Key(vk); keybd_event(mod,0,2,UIntPtr.Zero); }
}
'@
Add-Type -TypeDefinition $sig -Language CSharp
Add-Type -AssemblyName System.Drawing

function Get-Main { return Get-Process wps -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }

if ($Action -eq 'exit') {
  $m = Get-Main
  if ($m) {
    $h = [IntPtr]$m.MainWindowHandle
    [FW32]::BringWindowToTop($h) | Out-Null; [FW32]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 700
    [FW32]::Combo(0x12, 0x73)   # Alt+F4
  }
  for ($i = 0; $i -lt 20; $i++) { if (@(Get-Process wps -ErrorAction SilentlyContinue).Count -eq 0) { break }; Start-Sleep -Milliseconds 500 }
  Write-Output ("wps procs after exit=" + @(Get-Process wps -ErrorAction SilentlyContinue).Count)
  exit 0
}

if ($Action -eq 'launch') {
  $exe = 'D:\Users\WPS Office\12.1.0.30323\office6\wps.exe'
  Start-Process -FilePath $exe | Out-Null
  $m = $null
  for ($i = 0; $i -lt 40; $i++) { $m = Get-Main; if ($m -and $m.MainWindowTitle) { break }; Start-Sleep -Milliseconds 500 }
  if (-not $m) { Write-Output 'NO_MAIN'; exit 1 }
  Start-Sleep -Seconds 3
  $h = [IntPtr]$m.MainWindowHandle
  [FW32]::BringWindowToTop($h) | Out-Null; [FW32]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 800
  [FW32]::Key(0x1B); Start-Sleep -Milliseconds 300
  [FW32]::Combo(0x11, 0x4E)   # Ctrl+N blank doc
  Start-Sleep -Seconds 5
  $m2 = Get-Main
  Write-Output ("launched pid={0} hwnd={1} title='{2}'" -f $m2.Id, $m2.MainWindowHandle, $m2.MainWindowTitle)
  exit 0
}

$m = Get-Main
if (-not $m) { Write-Output 'NO_MAIN'; exit 1 }
$h = [IntPtr]$m.MainWindowHandle
$r = New-Object RECT32; [FW32]::GetWindowRect($h, [ref]$r) | Out-Null
[FW32]::BringWindowToTop($h) | Out-Null; [FW32]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 700

if ($Action -eq 'history') {
  [FW32]::LeftClick($r.L + 910, $r.T + 55)     # WPS AI tab (measured 2026-12-20 on 1315x1040 maximized window)
  Start-Sleep -Milliseconds 1800
  [FW32]::LeftClick($r.L + 1155, $r.T + 107)   # history sessions (ribbon icon)
  Start-Sleep -Seconds 4
  Write-Output 'HISTORY_CLICKED'
  exit 0
}
if ($Action -eq 'aipanel') {
  [FW32]::LeftClick($r.L + 910, $r.T + 55)     # WPS AI tab
  Start-Sleep -Milliseconds 1800
  [FW32]::LeftClick($r.L + 47, $r.T + 105)     # help-me-write (帮我写)
  Start-Sleep -Seconds 6
  Write-Output 'AIPANEL_CLICKED'
  exit 0
}
if ($Action -eq 'click') {
  $x = $X; $y = $Y
  [FW32]::LeftClick($r.L + $x, $r.T + $y)
  Write-Output ("CLICKED window-relative ({0},{1})" -f $x, $y)
  exit 0
}
if ($Action -eq 'shot') {
  $bm = New-Object System.Drawing.Bitmap(($r.R - $r.L), ($r.B - $r.T)); $g = [System.Drawing.Graphics]::FromImage($bm)
  $g.CopyFromScreen($r.L, $r.T, 0, 0, $bm.Size); $g.Dispose(); $bm.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png); $bm.Dispose()
  Write-Output ("shot " + $Path + " title=" + $m.MainWindowTitle)
  exit 0
}
Write-Output 'UNKNOWN_ACTION'; exit 1
