Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32 {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
"@

function Click-At([int]$x, [int]$y) {
  [Win32]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 150
  [Win32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [Win32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

function Capture([IntPtr]$h, [string]$path) {
  $po = New-Object Win32+POINT
  [Win32]::ClientToScreen($h, [ref]$po) | Out-Null
  $rc = New-Object Win32+RECT
  [Win32]::GetClientRect($h, [ref]$rc) | Out-Null
  $w = $rc.Right - $rc.Left
  $hgt = $rc.Bottom - $rc.Top
  $bmp = New-Object System.Drawing.Bitmap($w, $hgt)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($po.X, $po.Y, 0, 0, (New-Object System.Drawing.Size($w, $hgt)))
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
  return "$w x $hgt"
}

$exe = "E:\JobScraper\target\debug\cl-job-radar.exe"
$db = "research\smoke.db"
$p = Start-Process -FilePath $exe -ArgumentList "--mock-ai","--db",$db -WorkingDirectory "E:\JobScraper" -PassThru
try {
  $h = [IntPtr]::Zero
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    $p.Refresh()
    $cand = $p.MainWindowHandle
    if ($cand -ne [IntPtr]::Zero) {
      $r = New-Object Win32+RECT
      [Win32]::GetClientRect($cand, [ref]$r) | Out-Null
      if (($r.Right - $r.Left) -gt 500) { $h = $cand; break }
    }
  }
  if ($h -eq [IntPtr]::Zero) { throw "no se encontro la ventana principal" }
  Start-Sleep -Seconds 2
  [Win32]::ShowWindow($h, 9) | Out-Null
  # HWND_TOPMOST + SWP_NOMOVE|SWP_NOSIZE|SWP_SHOWWINDOW para que ningun otro cuadro lo tape
  [Win32]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x0003) | Out-Null
  [Win32]::BringWindowToTop($h) | Out-Null
  [Win32]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 900
  $dpi = [Win32]::GetDpiForWindow($h)
  $scale = $dpi / 96.0
  $po = New-Object Win32+POINT
  [Win32]::ClientToScreen($h, [ref]$po) | Out-Null
  $rc = New-Object Win32+RECT
  [Win32]::GetClientRect($h, [ref]$rc) | Out-Null
  Write-Output "handle=$h dpi=$dpi scale=$scale origin=$($po.X),$($po.Y) client=$($rc.Right - $rc.Left)x$($rc.Bottom - $rc.Top)"

  Write-Output ("tab1 " + (Capture $h "E:\JobScraper\research\gui_tab1.png"))

  $taby = [int]($po.Y + 50 * $scale)
  Click-At ([int]($po.X + 271 * $scale)) $taby
  Start-Sleep -Milliseconds 1200
  Write-Output ("tab2 " + (Capture $h "E:\JobScraper\research\gui_tab2.png"))

  Click-At ([int]($po.X + 469 * $scale)) $taby
  Start-Sleep -Milliseconds 1200
  Write-Output ("tab3 " + (Capture $h "E:\JobScraper\research\gui_tab3.png"))
} finally {
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
}
