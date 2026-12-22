# 开一个窗口，录 3 秒，检查时长和画面。本机复现：
#   powershell -ExecutionPolicy Bypass -File scripts/ci/record-smoke.ps1 -Target notepad -OutDir samples
param(
  [ValidateSet('notepad', 'edge')][string]$Target = 'notepad',
  [string]$OutDir = 'samples',
  # 不定时录制，3 秒后模拟按下 Ctrl+Shift+F9，验证全局热键能停止
  [switch]$Hotkey
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$cli = Join-Path $root 'bin\jsoncut.mjs'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('jsoncut-rec-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmp, $OutDir | Out-Null
$out = Join-Path (Resolve-Path $OutDir).Path "record-$Target$(if ($Hotkey) { '-hotkey' }).mp4"
$env:JSONCUT_DATA_DIR = Join-Path $tmp 'data'
$marker = "jsoncutsmoke$Target"

$proc = $null
try {
  if ($Target -eq 'notepad') {
    $file = Join-Path $tmp "$marker.txt"
    Set-Content -LiteralPath $file -Value (@('JsonCut recorder smoke test ################') * 30) -Encoding ASCII
    $proc = Start-Process notepad.exe -ArgumentList "`"$file`"" -PassThru
  } else {
    $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
      Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $edge) { throw '没有找到 Edge' }
    $page = Join-Path $tmp 'page.html'
    Set-Content -LiteralPath $page -Encoding ASCII -Value "<title>$marker</title><style>body{margin:0;background:#2563eb;color:#fff;font:64px sans-serif}div{width:200px;height:200px;background:#fde047;animation:m 1s linear infinite alternate}@keyframes m{to{transform:translateX(500px)}}</style><h1>JsonCut</h1><div></div>"
    $proc = Start-Process $edge -PassThru -ArgumentList "--user-data-dir=`"$tmp\edge`"", '--no-first-run', '--no-default-browser-check', '--window-size=900,600', "`"$(([Uri]$page).AbsoluteUri)`""
  }

  $found = $false
  for ($i = 0; $i -lt 30 -and -not $found; $i++) {
    Start-Sleep -Seconds 1
    $json = (& node $cli windows --json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "jsoncut windows 失败：$json" }
    $found = @(($json | ConvertFrom-Json).windows | Where-Object { $_.title -like "*$marker*" }).Count -gt 0
  }
  if (-not $found) { throw "窗口列表里没有 $marker ：$json" }
  Start-Sleep -Seconds 2

  Push-Location $tmp
  try {
    if ($Hotkey) {
      & node $cli record --window $marker --output $out --no-import
      if ($LASTEXITCODE -ne 0) { throw '录制失败' }
      Start-Sleep -Seconds 3
      Add-Type -Namespace Smoke -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);'
      foreach ($k in 0x11, 0x10, 0x78) { [Smoke.Keys]::keybd_event($k, 0, 0, [UIntPtr]::Zero) }
      Start-Sleep -Milliseconds 80
      foreach ($k in 0x78, 0x10, 0x11) { [Smoke.Keys]::keybd_event($k, 0, 2, [UIntPtr]::Zero) }
      $status = ''
      for ($i = 0; $i -lt 20 -and $status -ne 'done'; $i++) {
        Start-Sleep -Milliseconds 500
        $status = ((& node $cli record status --json) -join "`n" | ConvertFrom-Json).state.status
      }
      if ($status -ne 'done') { throw "按热键后录制没有结束，状态：$status" }
    } else {
      & node $cli record --window $marker --for 3 --output $out --no-import
      if ($LASTEXITCODE -ne 0) { throw '录制失败' }
    }
  } finally { Pop-Location }
  if (-not (Test-Path -LiteralPath $out)) { throw "没有生成 $out" }

  Push-Location $root
  try { $ffmpeg = & node -p "require('@ffmpeg-installer/ffmpeg').path" } finally { Pop-Location }

  # ffmpeg 把信息写到 stderr，PowerShell 5.1 在 Stop 模式下会当成异常
  $ErrorActionPreference = 'Continue'
  $info = (& $ffmpeg -hide_banner -i $out 2>&1 | ForEach-Object { "$_" }) -join "`n"
  $raw = Join-Path $tmp 'frame.raw'
  & $ffmpeg -v error -y -ss 1.5 -i $out -frames:v 1 -vf scale=64:36 -f rawvideo -pix_fmt gray $raw
  $ErrorActionPreference = 'Stop'

  if ($info -notmatch 'Duration:\s*(\d+):(\d+):([\d.]+)') { throw "读不到时长：$info" }
  $sec = [int]$Matches[1] * 3600 + [int]$Matches[2] * 60 + [double]::Parse($Matches[3], [Globalization.CultureInfo]::InvariantCulture)
  $bytes = [IO.File]::ReadAllBytes($raw)
  $stat = $bytes | Measure-Object -Average -Minimum -Maximum
  Write-Host ("{0}: 时长 {1:N2} 秒，亮度均值 {2:N0}，范围 {3}-{4}" -f $Target, $sec, $stat.Average, $stat.Minimum, $stat.Maximum)
  if ($sec -lt 2.0 -or $sec -gt 6.0) { throw "时长不对：$sec 秒（应约 3 秒）" }
  if ($stat.Average -lt 16 -or ($stat.Maximum - $stat.Minimum) -lt 20) { throw '画面是黑的或纯色，没有录到窗口内容' }
} finally {
  if ($Target -eq 'edge') {
    Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains("$tmp\edge") } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } elseif ($proc) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
