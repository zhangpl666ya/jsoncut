# 编译原生轻量桌面应用 JsonCut.exe（使用 Windows 自带 C# 编译器 + WebView2）
$ErrorActionPreference = "Stop"
$here = Split-Path $MyInvocation.MyCommand.Path
$root = Split-Path $here
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

# 确保 WebView2 运行时 DLL 在 app 目录内（自包含，不依赖外部目录；优先使用环境变量或同级 JsonSound 目录）
$jsonSoundAppCandidates = @()
if ($env:JSONSOUND_APP_DIR) { $jsonSoundAppCandidates += $env:JSONSOUND_APP_DIR }
if ($env:JSONSOUND_DIR) { $jsonSoundAppCandidates += (Join-Path $env:JSONSOUND_DIR "程序") }
$jsonSoundAppCandidates += (Join-Path (Split-Path $root) "JsonSound\程序")

foreach ($dll in @("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll")) {
  $dst = Join-Path $here $dll
  if (-not (Test-Path $dst)) {
    foreach ($candidateDir in $jsonSoundAppCandidates) {
      if (-not $candidateDir) { continue }
      $src = Join-Path $candidateDir $dll
      if (Test-Path $src) {
        Copy-Item $src $dst -Force
        break
      }
    }
  }
  if (-not (Test-Path $dst)) {
    Write-Error "Missing WebView2 runtime DLL: $dst (set JSONSOUND_APP_DIR or place sibling JsonSound\程序)"
    exit 1
  }
}

# 构建前端和后端单文件 bundle
Push-Location $root
npm run build
if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
npm run build:server
if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
Pop-Location

# 把源码的指纹编进 exe，之后能查出 exe 是不是旧的（scripts/exe-stamp.mjs）
$stamp = Join-Path ([IO.Path]::GetTempPath()) "JsonCut-stamp-$PID.cs"
node (Join-Path $root "scripts\exe-stamp.mjs") "$here\JsonCut.cs" $stamp
if ($LASTEXITCODE -ne 0) { exit 1 }

# 编译 JsonCut.exe 并嵌入新图标
& $csc /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ `
  "/out:$here\JsonCut.exe" `
  "/win32icon:$here\JsonCut.ico" `
  "/r:$here\Microsoft.Web.WebView2.Core.dll" `
  "/r:$here\Microsoft.Web.WebView2.WinForms.dll" `
  /r:System.Windows.Forms.dll `
  /r:System.Drawing.dll `
  /r:System.Web.Extensions.dll `
  "$here\JsonCut.cs" $stamp
$code = $LASTEXITCODE
Remove-Item $stamp -Force

if ($code -ne 0) { exit 1 }
Write-Output "BUILD_EXE_OK: $here\JsonCut.exe"
