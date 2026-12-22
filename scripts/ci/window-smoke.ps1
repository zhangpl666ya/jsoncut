# AI 运行 jsoncut open 后，桌面窗口真的弹出来；再打开别的工程或视频时，在同一个窗口里切换。本机复现：
#   powershell -ExecutionPolicy Bypass -File scripts/ci/window-smoke.ps1 -OutDir samples
param([string]$OutDir = 'samples')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if (Get-Process JsonCut -ErrorAction SilentlyContinue) { throw '请先关闭正在运行的 JsonCut' }

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$cli = Join-Path $root 'bin\jsoncut.mjs'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('jsoncut-win-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmp, $OutDir | Out-Null
$shot = Join-Path (Resolve-Path $OutDir).Path 'app-window.png'
$env:JSONCUT_DATA_DIR = Join-Path $tmp 'data'
Remove-Item Env:JSONCUT_NO_WINDOW -ErrorAction SilentlyContinue

function Invoke-Cli {
  $out = (& node $cli @args) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "jsoncut $args 失败：$out" }
  $out
}
# clients 大于 0 说明窗口里的界面已经加载完并连上了服务
function Wait-Showing([string]$match) {
  $last = '服务没有启动'
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $info = Get-Content (Join-Path $env:JSONCUT_DATA_DIR 'server.json') -Raw -Encoding UTF8 | ConvertFrom-Json
      $health = Invoke-RestMethod "$($info.url)/api/health" -TimeoutSec 3
      $last = "$($health.projectPath)，界面连接数 $($health.clients)"
      if ($health.projectPath -like $match -and $health.clients -gt 0) { return $health }
    } catch { $last = "$_" }
  }
  throw "窗口没有显示 $match ，当前：$last"
}
function Get-App {
  $apps = @(Get-Process JsonCut -ErrorAction SilentlyContinue)
  if ($apps.Count -ne 1) { throw "应该只有一个 JsonCut 窗口程序，实际 $($apps.Count) 个" }
  $apps[0]
}

try {
  foreach ($name in 'first', 'second') {
    Invoke-Cli new (Join-Path $tmp $name) --title $name | Out-Null
    Invoke-Cli text "window smoke $name" --at 0 --for 3 --project (Join-Path $tmp "$name\project.json") | Out-Null
  }

  $out = Invoke-Cli open (Join-Path $tmp 'first')
  Write-Host $out
  if ($out -notmatch '桌面窗口') { throw '没有走桌面窗口' }
  $a = Wait-Showing '*\first\project.json'
  $app = Get-App
  if ($app.MainWindowHandle -eq [IntPtr]::Zero) { throw '程序在运行但没有窗口' }
  Write-Host "窗口已打开，标题：$($app.MainWindowTitle)"

  Start-Sleep -Seconds 2
  Add-Type -AssemblyName System.Drawing, System.Windows.Forms
  $area = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object Drawing.Bitmap $area.Width, $area.Height
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
  $bmp.Save($shot, [Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()

  Invoke-Cli open (Join-Path $tmp 'second') | Out-Null
  $b = Wait-Showing '*\second\project.json'
  if ($b.pid -ne $a.pid -or (Get-App).Id -ne $app.Id) { throw '第二个工程没有在原来的窗口里打开' }

  # 别的工具生成的视频，也用同一条命令交给用户看
  Push-Location $root
  try { $ffmpeg = & node -p "require('@ffmpeg-installer/ffmpeg').path" } finally { Pop-Location }
  $video = Join-Path $tmp '成片 1.mp4'
  & $ffmpeg -v error -y -f lavfi -i 'testsrc=s=640x360:d=2:r=30' -pix_fmt yuv420p $video
  Invoke-Cli open $video | Out-Null
  Wait-Showing '*.jsoncut.json' | Out-Null
  if ((Get-App).Id -ne $app.Id) { throw '视频没有在原来的窗口里打开' }

  (Get-App).CloseMainWindow() | Out-Null
  if (-not $app.WaitForExit(15000)) { throw '关窗后程序没有退出' }
  Start-Sleep -Seconds 1
  if (Get-Process -Id $a.pid -ErrorAction SilentlyContinue) { throw '关窗后本机服务还在运行' }
  Write-Host '窗口冒烟通过：弹出、切换工程、打开视频、关闭'
} finally {
  Get-Process JsonCut -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
