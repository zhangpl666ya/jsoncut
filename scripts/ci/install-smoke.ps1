# 在临时用户目录里跑一遍：安装 → 写记忆 → 出图导出 → 升级 → 卸载。-Source 给发行包 zip 或仓库目录。
# 会真实改动当前用户的 PATH 和开始菜单，结束时由卸载步骤还原。
#   powershell -ExecutionPolicy Bypass -File scripts/ci/install-smoke.ps1 -Source release/JsonCut-win32-x64.zip
param([Parameter(Mandatory = $true)][string]$Source)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$src = (Resolve-Path $Source).Path
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('jsoncut-inst-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$app = Join-Path $tmp 'app'
$env:USERPROFILE = Join-Path $tmp 'home'
$env:JSONCUT_DATA_DIR = Join-Path $tmp 'data'
$memory = Join-Path $env:USERPROFILE '.claude\CLAUDE.md'
# Edge 按 USERPROFILE 找 AppData，不存在时会卡在启动
New-Item -ItemType Directory -Force -Path (Split-Path $memory), "$env:USERPROFILE\AppData\Local", "$env:USERPROFILE\AppData\Roaming" | Out-Null
Set-Content -LiteralPath $memory -Value 'keep-this-line' -Encoding UTF8

function Assert($ok, $what) { if (-not $ok) { throw "检查失败：$what" } }
function Get-UserPath { [string](Get-Item HKCU:\Environment).GetValue('Path', '', 'DoNotExpandEnvironmentNames') }
function Install([string]$installer, [string[]]$extra) {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer -Dir $app @extra
  Assert ($LASTEXITCODE -eq 0) "$installer $extra 退出码 $LASTEXITCODE"
}
$installer = Join-Path $root 'install.ps1'
$pathBefore = Get-UserPath

Install $installer @('-Source', $src, '-NoShortcut')
$cli = Join-Path $app 'bin\jsoncut.mjs'
Assert (Test-Path $cli) '命令没装上'
Assert (Test-Path (Join-Path $app 'app\JsonCut.exe')) '缺 JsonCut.exe'
$text = Get-Content -LiteralPath $memory -Raw -Encoding UTF8
Assert ($text -match 'keep-this-line') '原有记忆丢了'
Assert ($text -match 'JsonCut') '没有写入记忆'
Assert ((Get-UserPath).Contains((Join-Path $app 'bin'))) 'PATH 没有加上'

& node $cli doctor
Assert ($LASTEXITCODE -eq 0) 'doctor 有必需项没通过'
$project = Join-Path $tmp 'demo\project.json'
& node $cli new (Split-Path $project)
& node $cli text '安装冒烟' --at 0 --for 2 --project $project
& node $cli frame 1 --output (Join-Path $tmp 'frame.png') --project $project
Assert ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $tmp 'frame.png'))) '出图失败'
& node $cli export --output (Join-Path $tmp 'out.mp4') --project $project
Assert ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $tmp 'out.mp4'))) '导出失败'

# 上面的命令可能拉起了后台服务，不关掉的话升级会被（正确地）拒绝
$runtime = Join-Path $env:JSONCUT_DATA_DIR 'server.json'
if (Test-Path $runtime) {
  Stop-Process -Id (Get-Content $runtime -Raw | ConvertFrom-Json).pid -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

$keep = Join-Path $app 'projects\keep\project.json'
New-Item -ItemType Directory -Force -Path (Split-Path $keep) | Out-Null
Set-Content -LiteralPath $keep -Value '{}'
Install $installer @('-Source', $src, '-NoSetup', '-NoShortcut')
Assert (Test-Path $keep) '升级丢了工程'
Assert (-not (Test-Path "$app.old")) '旧版本没清理'

Install (Join-Path $app 'install.ps1') @('-Uninstall')
Assert (Test-Path $keep) '卸载删了工程'
Assert (-not (Test-Path (Join-Path $app 'bin'))) '程序没删掉'
$text = Get-Content -LiteralPath $memory -Raw -Encoding UTF8
Assert ($text -match 'keep-this-line') '卸载弄丢了原有记忆'
Assert ($text -notmatch 'JsonCut') '记忆里还有 JsonCut'
Assert ((Get-UserPath) -ceq $pathBefore) "PATH 没有还原：$(Get-UserPath)"

# README 里的在线安装写法：下载下来的文本带 BOM，经 iex 执行
$port = 8765
$server = Start-Process node -PassThru -WindowStyle Hidden -ArgumentList '-e', "`"require('http').createServer((q,r)=>{r.setHeader('content-type','text/plain; charset=utf-8');r.end(require('fs').readFileSync('install.ps1'))}).listen($port,'127.0.0.1')`"" -WorkingDirectory $root
try {
  Start-Sleep -Seconds 2
  $env:JSONCUT_SOURCE = $src
  $env:JSONCUT_INSTALL_DIR = Join-Path $tmp 'iex'
  & powershell.exe -NoProfile -Command "iex (irm http://127.0.0.1:$port/install.ps1).TrimStart([char]0xFEFF)"
  Assert (Test-Path (Join-Path $env:JSONCUT_INSTALL_DIR 'bin\jsoncut.mjs')) 'iex 方式没装上'
} finally {
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
}
$app = $env:JSONCUT_INSTALL_DIR
Install (Join-Path $app 'install.ps1') @('-Uninstall')
Assert ((Get-UserPath) -ceq $pathBefore) 'iex 安装卸载后 PATH 没有还原'
Remove-Item Env:JSONCUT_SOURCE, Env:JSONCUT_INSTALL_DIR

Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
Write-Host '安装冒烟通过'
exit 0
