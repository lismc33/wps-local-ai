# stage32_stopconfirm.ps1 - find the native "stop confirm" dialog and answer "continue stop" (ASCII-only).
# Same geometry rule as stage28_stopflow.ps1: "continue stop" center ~= (L + 0.87w, T + 0.74h).
param([int]$WaitSeconds = 10)
$ErrorActionPreference = 'Continue'
$src = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class SCD {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint procId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static string FindDialog() {
    IntPtr best = IntPtr.Zero; string info = "NONE";
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint pid = 0; GetWindowThreadProcessId(h, out pid);
      StringBuilder sb = new StringBuilder(128); GetWindowTextW(h, sb, 128);
      if (sb.ToString().Contains("\u505c\u6b62\u786e\u8ba4") && IsWindowVisible(h)) {
        RECT r; GetWindowRect(h, out r); best = h; info = h + "|" + r.L + "|" + r.T + "|" + r.R + "|" + r.B;
      }
      return true; }, IntPtr.Zero);
    return info;
  }
  public static void Click(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(250); mouse_event(0x02,0,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(120); mouse_event(0x04,0,0,0,UIntPtr.Zero); }
}
'@
Add-Type -TypeDefinition $src -Language CSharp
$dlg = 'NONE'
for ($i = 0; $i -lt ($WaitSeconds * 2); $i++) {
  $dlg = [SCD]::FindDialog()
  if ($dlg -ne 'NONE') { break }
  Start-Sleep -Milliseconds 500
}
Write-Output ("DIALOG=" + $dlg)
if ($dlg -eq 'NONE') { exit 1 }
$p = $dlg.Split('|'); $l = [int]$p[1]; $t = [int]$p[2]; $r = [int]$p[3]; $b = [int]$p[4]
[SCD]::SetWindowPos([IntPtr]([long]$p[0]), [IntPtr](-1), 0, 0, 0, 0, 0x0043) | Out-Null
Start-Sleep -Milliseconds 500
$bx = $l + [int](($r - $l) * 0.87); $by = $t + [int](($b - $t) * 0.74)
[SCD]::SwitchToThisWindow([IntPtr]([long]$p[0]), $true)
Start-Sleep -Milliseconds 400
[SCD]::Click($bx, $by)
Write-Output ("CONFIRM_CLICKED at {0},{1}" -f $bx, $by)
Start-Sleep -Milliseconds 1500
Write-Output ("DIALOG_AFTER=" + [SCD]::FindDialog())
