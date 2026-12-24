# stage33_diag13_flow.ps1 - one-shot DIAG13 stop-confirm capture (ASCII-only source).
# Runs the whole sequence in a single process so the observer's 45s window is not eaten by tool round-trips:
#   1. (doc must already be a fresh blank doc with the inline "help me write" chip visible at the cursor)
#   2. click the inline chip -> cowork card
#   3. paste the __DIAG13__ prompt + click the card's send button (dark active button inside the card)
#   4. wait for the BLACK generation stop button (round dark button in the lower panel, y > 600)
#   5. click it, wait for the native "stop confirm" dialog, raise it, click "continue stop"
#   6. wait for the renderer to POST the trajectory to /api/diag13, then print it
param(
  [string]$Prompt = 'stage33 __DIAG13__ stop-confirm capture',
  [int]$GenWaitSeconds = 12,
  [int]$TrajectoryWaitSeconds = 70,
  [string]$HookDir = $PSScriptRoot
)
$ErrorActionPreference = 'Continue'
$src = @'
using System;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public class D13 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint procId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static void Click(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(220); mouse_event(0x02,0,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(110); mouse_event(0x04,0,0,0,UIntPtr.Zero); }
  public static void Key(byte vk) { keybd_event(vk,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(60); keybd_event(vk,0,2,UIntPtr.Zero); }
  public static void CtrlKey(byte vk) { keybd_event(0x11,0,0,UIntPtr.Zero); keybd_event(vk,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(80); keybd_event(vk,0,2,UIntPtr.Zero); keybd_event(0x11,0,2,UIntPtr.Zero); }
  public static Bitmap Snap(IntPtr hwnd, out RECT r) { GetWindowRect(hwnd, out r); Bitmap bm = new Bitmap(r.R - r.L, r.B - r.T); using (Graphics g = Graphics.FromImage(bm)) { g.CopyFromScreen(r.L, r.T, 0, 0, bm.Size); } return bm; }
  static bool IsDark(Color c) { return c.R < 110 && c.G < 110 && c.B < 110; }
  static bool IsWhite(Color c) { return c.R > 238 && c.G > 238 && c.B > 238; }
  // white input card: long white horizontal run in the right-hand panel band
  public static string FindWhiteCard(Bitmap bm) {
    int minx = int.MaxValue, maxx = -1, miny = int.MaxValue, maxy = -1, bestLen = 0;
    for (int y = 170; y < bm.Height - 10; y++) {
      int run = 0, rs = 0;
      for (int x = 340; x < 980; x++) {
        if (IsWhite(bm.GetPixel(x, y))) { if (run == 0) rs = x; run++; if (run > bestLen) { bestLen = run; minx = rs; maxx = rs + run - 1; } } else run = 0;
      }
    }
    if (bestLen < 400) return "NOCARD";
    for (int y = 170; y < bm.Height - 10; y++) {
      int cnt = 0; for (int x = minx; x <= maxx; x += 4) if (IsWhite(bm.GetPixel(x, y))) cnt++;
      if (cnt >= (maxx - minx) / 4 * 3 / 4) { if (y < miny) miny = y; if (y > maxy) maxy = y; }
    }
    return string.Format("{0},{1},{2},{3}", (minx + maxx) / 2, miny, maxx - minx, maxy - miny);
  }
  // dark round button: dark cluster with both width and height >= 14, searched below a given y (generation stop button)
  public static string FindDarkRoundButton(Bitmap bm, int yMin, int yMax) {
    for (int y = yMin; y < Math.Min(yMax, bm.Height - 10); y++) {
      int run = 0, rs = 0;
      for (int x = 330; x < bm.Width - 20; x++) {
        if (IsDark(bm.GetPixel(x, y))) { if (run == 0) rs = x; run++; } else { if (run >= 14) { int cx = rs + run / 2; int top = y, bot = y; for (int yy = y; yy > yMin; yy--) { if (!IsDark(bm.GetPixel(cx, yy))) break; top = yy; } for (int yy = y; yy < bm.Height - 10; yy++) { if (!IsDark(bm.GetPixel(cx, yy))) break; bot = yy; } if (bot - top >= 14) return string.Format("{0},{1}", cx, (top + bot) / 2); } run = 0; }
      }
    }
    return "NONE";
  }
  public static string FindDialog() {
    string info = "NONE";
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      StringBuilder sb = new StringBuilder(128); GetWindowTextW(h, sb, 128);
      if (sb.ToString().Contains("\u505c\u6b62\u786e\u8ba4") && IsWindowVisible(h)) { RECT r; GetWindowRect(h, out r); info = h + "|" + r.L + "|" + r.T + "|" + r.R + "|" + r.B; }
      return true; }, IntPtr.Zero);
    return info;
  }
}
'@
Add-Type -TypeDefinition $src -Language CSharp -ReferencedAssemblies System.Drawing

$wps = Get-Process wps -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*WPS Office*' } | Select-Object -First 1
if (-not $wps) { Write-Output 'NO_WPS_WINDOW'; exit 1 }
$hwnd = $wps.MainWindowHandle
[D13]::BringWindowToTop($hwnd) | Out-Null; [D13]::SetForegroundWindow($hwnd) | Out-Null; Start-Sleep -Milliseconds 600
$r = New-Object D13+RECT; $bm = [D13]::Snap($hwnd, [ref]$r)

# 1. inline "help me write" chip at the cursor of a fresh doc (window-relative 258,306 measured 2026-12-20)
[D13]::Click($r.L + 258, $r.T + 306); Start-Sleep -Seconds 5
$bm.Dispose(); $bm = [D13]::Snap($hwnd, [ref]$r)
$card = [D13]::FindWhiteCard($bm); $bm.Dispose()
Write-Output ("CARD=" + $card)
if ($card -eq 'NOCARD') { Write-Output 'NO_CARD_AFTER_CHIP'; exit 2 }
$c = $card.Split(','); $cx = [int]$c[0]; $cy = [int]$c[1]
[D13]::Click($r.L + $cx, $r.T + $cy + 22); Start-Sleep -Milliseconds 350
Set-Clipboard -Value $Prompt; Start-Sleep -Milliseconds 250
[D13]::CtrlKey(0x41); Start-Sleep -Milliseconds 150; [D13]::Key(0x2E); Start-Sleep -Milliseconds 200
[D13]::CtrlKey(0x56); Start-Sleep -Milliseconds 1200
# send button = the only dark button inside the card band (y between card top and top+height)
$bm = [D13]::Snap($hwnd, [ref]$r)
$sendBtn = [D13]::FindDarkRoundButton($bm, $cy + 5, $cy + [int]$c[3] - 5); $bm.Dispose()
Write-Output ("SENDBTN=" + $sendBtn)
if ($sendBtn -eq 'NONE') { Write-Output 'SEND_BTN_NOT_FOUND'; exit 3 }
$s = $sendBtn.Split(','); [D13]::Click($r.L + [int]$s[0], $r.T + [int]$s[1])
Write-Output 'SEND_CLICKED'
# 4. wait for the BLACK generation stop button below the card (y >= 600)
$deadline = (Get-Date).AddSeconds($GenWaitSeconds); $stop = 'NONE'
while ((Get-Date) -lt $deadline -and $stop -eq 'NONE') {
  Start-Sleep -Milliseconds 700
  $bm = [D13]::Snap($hwnd, [ref]$r); $stop = [D13]::FindDarkRoundButton($bm, 600, $r.B - $r.T - 10); $bm.Dispose()
}
Write-Output ("STOPBTN=" + $stop)
if ($stop -eq 'NONE') { Write-Output 'STOP_BTN_NOT_FOUND (generation may not have started)'; exit 4 }
$s = $stop.Split(','); $stopAt = Get-Date
[D13]::Click($r.L + [int]$s[0], $r.T + [int]$s[1])
Write-Output ("STOP_CLICKED at {0},{1} t={2}" -f $s[0], $s[1], $stopAt.ToString('HH:mm:ss.fff'))
# 5. native stop-confirm dialog -> "continue stop"
$dlg = 'NONE'; $deadline = (Get-Date).AddSeconds(8)
while ((Get-Date) -lt $deadline -and $dlg -eq 'NONE') { Start-Sleep -Milliseconds 400; $dlg = [D13]::FindDialog() }
Write-Output ("DIALOG=" + $dlg)
if ($dlg -ne 'NONE') {
  $p = $dlg.Split('|'); $l = [int]$p[1]; $t = [int]$p[2]; $rr = [int]$p[3]; $b = [int]$p[4]
  [D13]::SetWindowPos([IntPtr]([long]$p[0]), [IntPtr](-1), 0, 0, 0, 0, 0x0043) | Out-Null; Start-Sleep -Milliseconds 500
  $bx = $l + [int](($rr - $l) * 0.87); $by = $t + [int](($b - $t) * 0.74)
  [D13]::SwitchToThisWindow([IntPtr]([long]$p[0]), $true); Start-Sleep -Milliseconds 400
  [D13]::Click($bx, $by)
  Write-Output ("CONFIRM_CLICKED at {0},{1} t={2}" -f $bx, $by, (Get-Date).ToString('HH:mm:ss.fff'))
} else { Write-Output 'NO_CONFIRM_DIALOG (stop completed without confirm?)' }
# 6. wait for the trajectory POST
$log = Join-Path $HookDir 'stage33_diag13.jsonl'
if (Test-Path -LiteralPath $log) { Remove-Item -LiteralPath $log -Force }
$deadline = (Get-Date).AddSeconds($TrajectoryWaitSeconds)
while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath $log)) { Start-Sleep -Milliseconds 800 }
if (Test-Path -LiteralPath $log) { Write-Output '--- TRAJECTORY ---'; Get-Content -LiteralPath $log -Raw -Encoding UTF8 } else { Write-Output 'TRAJECTORY_MISSING' }
$bm = [D13]::Snap($hwnd, [ref]$r); $bm.Save((Join-Path $env:TEMP 'stage33_d13_final.png'), [System.Drawing.Imaging.ImageFormat]::Png); $bm.Dispose()
Write-Output 'SHOT $env:TEMP\stage33_d13_final.png'
