# stage30_cleanup.ps1 - field cleanup for stage30 (ASCII-only source): close the history sidebar and the
# test document tabs WITHOUT saving (never touches the user's other documents).
#   -Action list      : list visible wps windows (pid/hwnd/rect/title)
#   -Action sidebar   : click the sidebar close (X) at window-relative (1231,173) of the main window
#   -Action closetab  : Ctrl+W on the active tab of the main window
#   -Action nosave    : find a visible wps dialog (not the main window) and click its "don't save" button
#                       at (0.22w, 0.74h) of the dialog rect (WPS 12.1.0.30323 save-prompt layout; re-measure on upgrade)
#   -Action shot PATH : screenshot the main window
param([string]$Action = 'list', [string]$Path = (Join-Path $env:TEMP 'stage30_cleanup.png'))
$ErrorActionPreference = 'Continue'
$sig = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public struct RECTC { public int L, T, R, B; }
public class FWC {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint procId);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECTC r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void LeftClick(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(250); mouse_event(0x02,0,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(120); mouse_event(0x04,0,0,0,UIntPtr.Zero); }
  public static void Combo(byte mod, byte vk) { keybd_event(mod,0,0,UIntPtr.Zero); keybd_event(vk,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(60); keybd_event(vk,0,2,UIntPtr.Zero); keybd_event(mod,0,2,UIntPtr.Zero); }
  public static System.Collections.Generic.List<string> List(uint[] pids) {
    var o = new System.Collections.Generic.List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, pid) < 0 || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256); GetWindowText(h, sb, 256); RECTC r; GetWindowRect(h, out r);
      if (r.R - r.L < 120 || r.B - r.T < 80) return true;
      o.Add(pid + "|" + h + "|" + r.L + "," + r.T + "," + r.R + "," + r.B + "|" + sb.ToString());
      return true; }, IntPtr.Zero);
    return o;
  }
}
'@
Add-Type -TypeDefinition $sig -Language CSharp
Add-Type -AssemblyName System.Drawing
$pids = @(Get-Process wps -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
$wins = [FWC]::List($pids)
if ($Action -eq 'list') { $wins | ForEach-Object { Write-Output $_ }; exit 0 }
$main = Get-Process wps -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*WPS Office*' } | Select-Object -First 1
if (-not $main) { Write-Output 'NO_MAIN'; exit 1 }
$h = [IntPtr]$main.MainWindowHandle
$r = New-Object RECTC; [FWC]::GetWindowRect($h, [ref]$r) | Out-Null
[FWC]::BringWindowToTop($h) | Out-Null; [FWC]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 600
switch ($Action) {
  'sidebar' { [FWC]::LeftClick($r.L + 1231, $r.T + 173); Write-Output 'SIDEBAR_CLOSE_CLICKED' }
  'closetab' { [FWC]::Combo(0x11, 0x57); Write-Output 'CTRL_W_SENT' }
  'nosave' {
    # stage32: only the real save prompt qualifies (title contains the save text or is a small dialog);
    # the frameless helper window (-17,-10,1318,1050) must never be mistaken for it.
    $dlg = $wins | Where-Object {
      $_ -notmatch ('\|' + $h + '\|') -and $_.Split('|').Count -ge 4 -and $_.Split('|')[3] -ne '' -and
      ($_.Split('|')[3].Length -gt 0)
    } | Select-Object -First 1
    if (-not $dlg) {
      $dlg = $wins | Where-Object {
        $rc = $_.Split('|')[2].Split(',') | ForEach-Object { [int]$_ }
        $_ -notmatch ('\|' + $h + '\|') -and (($rc[2] - $rc[0]) -lt 700) -and (($rc[3] - $rc[1]) -lt 450)
      } | Select-Object -First 1
    }
    if (-not $dlg) { Write-Output 'NO_DIALOG'; exit 1 }
    $p = $dlg.Split('|'); $rc = $p[2].Split(',') | ForEach-Object { [int]$_ }
    $x = $rc[0] + [int](0.63 * ($rc[2] - $rc[0])); $y = $rc[1] + [int](0.67 * ($rc[3] - $rc[1]))   # "???(N)" measured 2026-12-20 (dialog 398,385-882,615 -> 703,538)
    [FWC]::LeftClick($x, $y); Write-Output ("NOSAVE_CLICKED dialog=" + $dlg + " at (" + $x + "," + $y + ")")
  }
  'shot' {
    $bm = New-Object System.Drawing.Bitmap(($r.R - $r.L), ($r.B - $r.T)); $g = [System.Drawing.Graphics]::FromImage($bm)
    $g.CopyFromScreen($r.L, $r.T, 0, 0, $bm.Size); $g.Dispose(); $bm.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png); $bm.Dispose()
    Write-Output ("shot " + $Path + " title=" + $main.MainWindowTitle)
  }
  default { Write-Output 'UNKNOWN_ACTION'; exit 1 }
}
