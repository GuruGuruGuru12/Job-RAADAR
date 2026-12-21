Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class W {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
}
"@
$exe = "E:\JobScraper\target\debug\cl-job-radar.exe"
$p = Start-Process -FilePath $exe -ArgumentList "--mock-ai","--db","research\smoke.db" -WorkingDirectory "E:\JobScraper" -PassThru
try {
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Seconds 1
    $p.Refresh()
    $h = $p.MainWindowHandle
    $line = "t=${i}s exited=$($p.HasExited) hwnd=$h"
    if ($h -ne [IntPtr]::Zero) {
      $cr = New-Object W+RECT; $wr = New-Object W+RECT
      [W]::GetClientRect($h, [ref]$cr) | Out-Null
      [W]::GetWindowRect($h, [ref]$wr) | Out-Null
      $sb = New-Object System.Text.StringBuilder 256
      [W]::GetWindowText($h, $sb, 256) | Out-Null
      $line += " title='$($sb.ToString())' visible=$([W]::IsWindowVisible($h)) iconic=$([W]::IsIconic($h)) client=$($cr.Right - $cr.Left)x$($cr.Bottom - $cr.Top) win=$($wr.Left),$($wr.Top),$($wr.Right),$($wr.Bottom)"
    }
    Write-Output $line
  }
} finally {
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
}
