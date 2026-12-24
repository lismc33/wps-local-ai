# stage28_ui.ps1 - self-locating UI automation for cowork panel regressions.
# Modes:
#   send  : locate white input card, paste prompt, click active send button,
#           then wait for the dark stop button and report its coordinates.
#   stop  : locate dark circular button (stop) and click it.
#   probe : only report located geometry (card rect / dark button).
# ASCII-only source.
param(
  [string]$Mode = 'probe',
  [string]$Prompt = 'stage28 probe',
  [int]$GenWaitSeconds = 12,
  [string]$Tag = 'stage28'
)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
$src = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public class S28Scan {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  public static Bitmap Snap(IntPtr hwnd, out RECT r) {
    GetWindowRect(hwnd, out r);
    int w = r.R - r.L, h = r.B - r.T;
    Bitmap bm = new Bitmap(w, h);
    using (Graphics g = Graphics.FromImage(bm)) {
      g.CopyFromScreen(r.L, r.T, 0, 0, bm.Size);
    }
    return bm;
  }

  static bool IsDark(Color c) { return c.R < 110 && c.G < 110 && c.B < 110; }
  static bool IsWhite(Color c) { return c.R > 238 && c.G > 238 && c.B > 238; }

  // find rows with a long horizontal run of dark pixels; return bounding box of the best cluster
  public static string FindDarkButton(Bitmap bm) {
    int bestLen = 0; int bx0 = 0, by0 = 0;
    for (int y = 170; y < bm.Height - 10; y++) {
      int run = 0;
      for (int x = 330; x < bm.Width - 20; x++) {
        if (IsDark(bm.GetPixel(x, y))) {
          run++;
          if (run > bestLen) { bestLen = run; bx0 = x - run + 1; by0 = y; }
        } else run = 0;
      }
    }
    if (bestLen < 16) return "NONE";
    // vertical extent around (bx0,by0): rows with dark run >= bestLen/2 near same x band
    int top = by0, bot = by0;
    for (int y = by0; y > 170; y--) {
      bool ok = false;
      for (int x = bx0; x < bx0 + bestLen; x++) if (IsDark(bm.GetPixel(x, y))) { ok = true; break; }
      if (!ok) break; top = y;
    }
    for (int y = by0; y < bm.Height - 10; y++) {
      bool ok = false;
      for (int x = bx0; x < bx0 + bestLen; x++) if (IsDark(bm.GetPixel(x, y))) { ok = true; break; }
      if (!ok) break; bot = y;
    }
    return string.Format("{0},{1}", bx0 + bestLen / 2, (top + bot) / 2);
  }

  // find white card: rows in x band with long white run
  public static string FindWhiteCard(Bitmap bm) {
    int minx = int.MaxValue, maxx = -1, miny = int.MaxValue, maxy = -1, bestLen = 0;
    for (int y = 170; y < bm.Height - 10; y++) {
      int run = 0, rs = 0;
      for (int x = 340; x < 980; x++) {
        if (IsWhite(bm.GetPixel(x, y))) {
          if (run == 0) rs = x;
          run++;
          if (run > bestLen) { bestLen = run; minx = rs; maxx = rs + run - 1; }
        } else run = 0;
      }
    }
    if (bestLen < 400) return "NOCARD";
    // vertical extent: rows whose overlap with [minx,maxx] is mostly white
    for (int y = 170; y < bm.Height - 10; y++) {
      int cnt = 0;
      for (int x = minx; x <= maxx; x += 4) if (IsWhite(bm.GetPixel(x, y))) cnt++;
      if (cnt >= (maxx - minx) / 4 * 3 / 4) { if (y < miny) miny = y; if (y > maxy) maxy = y; }
    }
    return string.Format("{0},{1},{2},{3}", (minx + maxx) / 2, miny, maxx - minx, maxy - miny);
  }

  public static void Click(int x, int y) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(220);
    mouse_event(0x02, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(110);
    mouse_event(0x04, 0, 0, 0, UIntPtr.Zero);
  }
  public static void Key(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(70);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
  public static void CtrlKey(byte vk) {
    keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(90);
    keybd_event(vk, 0, 2, UIntPtr.Zero); keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
'@
Add-Type -TypeDefinition $src -Language CSharp -ReferencedAssemblies System.Drawing

$wps = Get-Process wps -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $wps) { Write-Output 'NO_WPS_WINDOW'; exit 1 }
$hwnd = $wps.MainWindowHandle
[S28Scan]::BringWindowToTop($hwnd) | Out-Null
[S28Scan]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 450

function SnapBitmap { $r = New-Object S28Scan+RECT; $bm = [S28Scan]::Snap($hwnd, [ref]$r); @{bm=$bm; rect=$r} }

if ($Mode -eq 'probe') {
  $s = SnapBitmap
  Write-Output ("CARD=" + [S28Scan]::FindWhiteCard($s.bm))
  Write-Output ("DARKBTN=" + [S28Scan]::FindDarkButton($s.bm))
  $s.bm.Dispose()
  exit 0
}

if ($Mode -eq 'stop') {
  $s = SnapBitmap
  $btn = [S28Scan]::FindDarkButton($s.bm)
  $s.bm.Dispose()
  if ($btn -eq 'NONE') { Write-Output 'STOP_BTN_NOT_FOUND'; exit 2 }
  $p = $btn.Split(','); $x = [int]$p[0]; $y = [int]$p[1]
  [S28Scan]::Click(($s.rect.L + $x), ($s.rect.T + $y))
  Write-Output ("STOP_CLICKED at {0},{1}" -f $x, $y)
  Start-Sleep -Milliseconds 2500
  $s2 = SnapBitmap
  $after = [S28Scan]::FindDarkButton($s2.bm)
  $s2.bm.Dispose()
  Write-Output ("AFTER=" + $after)
  exit 0
}

if ($Mode -eq 'send') {
  Set-Clipboard -Value $Prompt
  Start-Sleep -Milliseconds 250
  $sent = $false
  for ($attempt = 1; $attempt -le 3 -and -not $sent; $attempt++) {
    $s = SnapBitmap
    $card = [S28Scan]::FindWhiteCard($s.bm)
    $s.bm.Dispose()
    if ($card -eq 'NOCARD') { Write-Output "ATTEMPT$attempt NOCARD"; Start-Sleep -Seconds 1; continue }
    $c = $card.Split(',')
    $cx = [int]$c[0]; $cy = [int]$c[1]; $cw = [int]$c[2]; $ch = [int]$c[3]
    Write-Output ("ATTEMPT$attempt CARD center=($cx,$cy) size=${cw}x${ch}")
    # click into the textarea (upper part of the card)
    [S28Scan]::Click(($s.rect.L + $cx), ($s.rect.T + $cy + 22))
    Start-Sleep -Milliseconds 350
    [S28Scan]::CtrlKey(0x41); Start-Sleep -Milliseconds 200
    [S28Scan]::Key(0x2E); Start-Sleep -Milliseconds 250
    [S28Scan]::CtrlKey(0x56); Start-Sleep -Milliseconds 900
    # look for the active (dark) send button inside the card
    $s2 = SnapBitmap
    $btn = [S28Scan]::FindDarkButton($s2.bm)
    $s2.bm.Dispose()
    if ($btn -ne 'NONE') {
      $p = $btn.Split(','); $x = [int]$p[0]; $y = [int]$p[1]
      [S28Scan]::Click(($s2.rect.L + $x), ($s2.rect.T + $y))
      Write-Output ("SEND_CLICKED at {0},{1}" -f $x, $y)
      $sent = $true
    } else {
      Write-Output "ATTEMPT$attempt SEND_BTN_NOT_FOUND (paste may have failed)"
    }
  }
  if (-not $sent) { Write-Output 'SEND_FAIL'; exit 3 }
  # wait for the generation stop button to appear
  $deadline = (Get-Date).AddSeconds($GenWaitSeconds)
  $stopPos = 'NONE'
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 900
    $s3 = SnapBitmap
    $btn2 = [S28Scan]::FindDarkButton($s3.bm)
    $s3.bm.Dispose()
    if ($btn2 -ne 'NONE') { $stopPos = $btn2; break }
  }
  Write-Output ("STOPBTN=" + $stopPos)
  exit 0
}
Write-Output 'UNKNOWN_MODE'
