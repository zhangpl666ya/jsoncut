param()
# Real-desktop automation helpers: physical-pixel mouse + gdigrab recording with JsonCut's bundled ffmpeg.
$ErrorActionPreference = 'Stop'
if (-not ('Rig' -as [type])) {
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Rig {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct POINT { public int X; public int Y; }
  public struct RECT { public int L; public int T; public int R; public int B; }
}
"@
}
[Rig]::SetProcessDPIAware() | Out-Null
$global:FF = 'C:\Users\39173\Desktop\jsoncut\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe'

function Ease([double]$t) { if ($t -lt 0.5) { 4*$t*$t*$t } else { 1 - [Math]::Pow(-2*$t+2,3)/2 } }
function Move-To([int]$x, [int]$y, [double]$sec = 0.8) {
  $p = New-Object Rig+POINT; [Rig]::GetCursorPos([ref]$p) | Out-Null
  $n = [Math]::Max(2, [int]($sec * 90)); $x0 = $p.X; $y0 = $p.Y
  # slight arc for natural motion
  $mx = ($x0 + $x)/2 + ($y - $y0) * 0.08; $my = ($y0 + $y)/2 - ($x - $x0) * 0.08
  for ($i = 1; $i -le $n; $i++) {
    $t = Ease ($i / $n); $u = 1 - $t
    $cx = $u*$u*$x0 + 2*$u*$t*$mx + $t*$t*$x; $cy = $u*$u*$y0 + 2*$u*$t*$my + $t*$t*$y
    [Rig]::SetCursorPos([int]$cx, [int]$cy) | Out-Null
    Start-Sleep -Milliseconds 11
  }
}
function Click([int]$x, [int]$y, [double]$sec = 0.7) { Move-To $x $y $sec; Start-Sleep -Milliseconds 120; [Rig]::mouse_event(2,0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 70; [Rig]::mouse_event(4,0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 150 }
function Drag([int]$x0, [int]$y0, [int]$x1, [int]$y1, [double]$sec = 1.0) { Move-To $x0 $y0 0.6; Start-Sleep -Milliseconds 120; [Rig]::mouse_event(2,0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 120; Move-To $x1 $y1 $sec; Start-Sleep -Milliseconds 120; [Rig]::mouse_event(4,0,0,0,[IntPtr]::Zero) }
function Wheel([int]$delta) { [Rig]::mouse_event(0x0800,0,0,$delta,[IntPtr]::Zero) }
function Key([byte]$vk) { [Rig]::keybd_event($vk,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 40; [Rig]::keybd_event($vk,0,2,[IntPtr]::Zero) }

function Start-Rec([string]$out, [int]$fps = 30) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $global:FF
  $psi.Arguments = "-hide_banner -loglevel error -y -f gdigrab -framerate $fps -draw_mouse 1 -i desktop -c:v libx264 -preset ultrafast -crf 14 -pix_fmt yuv420p `"$out`""
  $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.CreateNoWindow = $true
  $global:REC = [System.Diagnostics.Process]::Start($psi)
  Start-Sleep -Milliseconds 900
}
function Stop-Rec() { if ($global:REC) { $global:REC.StandardInput.Write('q'); $global:REC.StandardInput.Flush(); $global:REC.WaitForExit(20000) | Out-Null; $global:REC = $null } }
function Snap([string]$out) { & $global:FF -hide_banner -loglevel error -y -f gdigrab -framerate 1 -i desktop -frames:v 1 $out }
function Focus-Window([string]$titleLike) {
  $p = Get-Process | Where-Object { $_.MainWindowTitle -like $titleLike } | Select-Object -First 1
  if ($p) {
    $h = $p.MainWindowHandle
    [Rig]::keybd_event(0x12,0,0,[IntPtr]::Zero); [Rig]::keybd_event(0x12,0,2,[IntPtr]::Zero)
    [Rig]::ShowWindow($h, 9) | Out-Null; Start-Sleep -Milliseconds 200
    [Rig]::ShowWindow($h, 3) | Out-Null
    [Rig]::keybd_event(0x12,0,0,[IntPtr]::Zero); [Rig]::SetForegroundWindow($h) | Out-Null; [Rig]::keybd_event(0x12,0,2,[IntPtr]::Zero)
  }
  return $p
}
