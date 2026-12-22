# 用 Windows 自带 C# 编译器把录屏器编译到 app/JsonCutRec.exe
$ErrorActionPreference = "Stop"
$here = Split-Path $MyInvocation.MyCommand.Path
$app = Join-Path (Split-Path $here) "app"
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

& $csc /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ `
  "/out:$app\JsonCutRec.exe" `
  "/win32icon:$app\JsonCut.ico" `
  /r:System.Drawing.dll /r:System.Windows.Forms.dll `
  "$here\JsonCutRec.cs"

if ($LASTEXITCODE -ne 0) { exit 1 }
Write-Output "BUILD_EXE_OK: $app\JsonCutRec.exe"
