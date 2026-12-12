# 编译原生轻量桌面应用 JsonCut.exe（使用 Windows 自带 C# 编译器 + WebView2）
$ErrorActionPreference = "Stop"
$here = Split-Path $MyInvocation.MyCommand.Path
$root = Split-Path $here
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

# 确保 WebView2 运行时 DLL 在 app 目录内（自包含，不依赖外部目录）
$aiSoundApp = "C:\Users\39173\Desktop\JsonSound\程序"
foreach ($dll in @("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll")) {
  $dst = Join-Path $here $dll
  if (-not (Test-Path $dst)) {
    $src = Join-Path $aiSoundApp $dll
    if (Test-Path $src) {
      Copy-Item $src $dst -Force
    }
  }
}

# 构建前端和后端单文件 bundle
Push-Location $root
npm run build
if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
npm run build:server
if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
Pop-Location

# 编译 JsonCut.exe 并嵌入新图标
& $csc /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ `
  "/out:$here\JsonCut.exe" `
  "/win32icon:$here\JsonCut.ico" `
  "/r:$here\Microsoft.Web.WebView2.Core.dll" `
  "/r:$here\Microsoft.Web.WebView2.WinForms.dll" `
  /r:System.Windows.Forms.dll `
  /r:System.Drawing.dll `
  /r:System.Web.Extensions.dll `
  "$here\JsonCut.cs"

if ($LASTEXITCODE -ne 0) { exit 1 }
Write-Output "BUILD_EXE_OK: $here\JsonCut.exe"
