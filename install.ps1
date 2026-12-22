# JsonCut 安装脚本（Windows PowerShell 5.1 及以上）
#
#   在线安装：iex (irm https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.ps1).TrimStart([char]0xFEFF)
#   本地运行：powershell -ExecutionPolicy Bypass -File install.ps1 [-Dir <目录>] [-Source <目录或zip>] [-NoSetup] [-NoShortcut] [-Uninstall]
#   在线方式没法传参数，用环境变量 JSONCUT_INSTALL_DIR、JSONCUT_SOURCE 代替。
param(
  [string]$Dir,
  [string]$Source,
  [switch]$NoSetup,
  [switch]$NoShortcut,
  [switch]$Uninstall
)

$jcState = @{ Code = 0 }

# 整段放进子作用域：经 iex 运行时不改用户会话里的偏好变量
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  } catch { }

  $repo = 'https://github.com/zhangpl666ya/jsoncut'
  # 装在安装目录里、但属于用户的内容：升级和卸载都不能丢
  $userDirs = @('projects', 'demo/exports', 'demo/recordings')
  $marker = '.jsoncut-userdata'

  function Say($text) { Write-Host $text }
  function Warn($text) { Write-Host $text -ForegroundColor Yellow }

  # npm、node 往 stderr 写提示时，PowerShell 5.1 在 Stop 模式下可能当成异常
  function Invoke-Tool([string]$file, [string[]]$arguments) {
    $ErrorActionPreference = 'Continue'
    & $file @arguments | Out-Host
    return $LASTEXITCODE
  }

  function Test-JsonCutDir($path) {
    $pkg = Join-Path $path 'package.json'
    if (-not (Test-Path -LiteralPath $pkg)) { return $false }
    try {
      return (Get-Content -LiteralPath $pkg -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq 'jsoncut'
    } catch { return $false }
  }

  function Test-HasFiles($path) {
    foreach ($rel in $userDirs) {
      $p = Join-Path $path $rel
      if ((Test-Path -LiteralPath $p) -and (Get-ChildItem -LiteralPath $p -Recurse -Force | Where-Object { -not $_.PSIsContainer } | Select-Object -First 1)) {
        return $true
      }
    }
    return $false
  }

  # 把用户内容从旧目录搬到新目录；同名的不覆盖，留在旧目录里
  function Move-UserData($from, $to) {
    foreach ($rel in $userDirs) {
      $s = Join-Path $from $rel
      if (-not (Test-Path -LiteralPath $s)) { continue }
      $d = Join-Path $to $rel
      if (-not (Test-Path -LiteralPath $d)) {
        New-Item -ItemType Directory -Force -Path (Split-Path $d) | Out-Null
        [IO.Directory]::Move($s, $d)
        continue
      }
      foreach ($item in @(Get-ChildItem -LiteralPath $s -Force)) {
        if (-not (Test-Path -LiteralPath (Join-Path $d $item.Name))) {
          Move-Item -LiteralPath $item.FullName -Destination $d
        }
      }
    }
  }

  function Remove-OldDir($old) {
    if (Test-HasFiles $old) {
      Warn "有同名文件没有合并，旧目录保留在 $old ，确认不需要后手动删除。"
      return
    }
    try { Remove-Item -LiteralPath $old -Recurse -Force } catch { Warn "旧版本没能删干净，可手动删除：$old" }
  }

  function Get-RunningJsonCut($path) {
    if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { return @() }
    $prefix = $path + '\'
    $ignore = [StringComparison]::OrdinalIgnoreCase
    @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
      ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, $ignore)) -or
      ($_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($prefix + 'dist-server\index.mjs', $ignore) -ge 0)
    })
  }

  function Assert-NotRunning($path) {
    $running = @(Get-RunningJsonCut $path)
    if ($running.Count -gt 0) {
      $list = ($running | ForEach-Object { "$($_.Name)（PID $($_.ProcessId)）" }) -join '、'
      throw "JsonCut 正在运行：$list。请关闭 JsonCut 窗口、停止录屏后重试。"
    }
  }

  function Rename-Aside($from, $to) {
    try { [IO.Directory]::Move($from, $to) }
    catch {
      throw "无法改动 $from ：有文件正被占用。请关闭 JsonCut 窗口、正在用它的 AI 程序，以及停在该目录里的终端后重试。原有内容没有改动。"
    }
  }

  # ---- 用户 PATH ----
  function Test-SameDir($a, $b) {
    [Environment]::ExpandEnvironmentVariables($a).Trim().TrimEnd('\') -ieq $b.TrimEnd('\')
  }
  function Add-PathEntry([string]$raw, [string]$entry) {
    foreach ($item in ($raw -split ';')) {
      if ($item -and (Test-SameDir $item $entry)) { return $raw }
    }
    if (-not $raw) { return $entry }
    # 保持原值结尾有没有分号，卸载后才能一字不差地还原
    if ($raw.EndsWith(';')) { return $raw + $entry + ';' }
    return $raw + ';' + $entry
  }
  function Remove-PathEntry([string]$raw, [string]$entry) {
    (@($raw -split ';' | Where-Object { -not ($_ -and (Test-SameDir $_ $entry)) }) -join ';')
  }
  function Update-UserPath([string]$entry, [switch]$Remove) {
    # 直接读写注册表原值：用 SetEnvironmentVariable 会把 PATH 里的 %变量% 展开后写死
    $key = Get-Item -LiteralPath 'HKCU:\Environment'
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    if ($Remove) { $next = Remove-PathEntry $raw $entry } else { $next = Add-PathEntry $raw $entry }
    if ($next -ceq $raw) { return }
    New-ItemProperty -LiteralPath 'HKCU:\Environment' -Name Path -Value $next -PropertyType ExpandString -Force | Out-Null
    # 改一个临时变量会广播“环境变量已更新”，之后新开的终端就能看到新 PATH
    [Environment]::SetEnvironmentVariable('JSONCUT_PATH_REFRESH', '1', 'User')
    [Environment]::SetEnvironmentVariable('JSONCUT_PATH_REFRESH', $null, 'User')
  }

  # ---- 快捷方式 ----
  function Get-ShortcutPaths {
    foreach ($folder in @('Programs', 'Desktop')) {
      $d = [Environment]::GetFolderPath($folder)
      if ($d) { Join-Path $d 'JsonCut.lnk' }
    }
  }
  function New-Shortcuts($path) {
    $exe = Join-Path $path 'app\JsonCut.exe'
    if (-not (Test-Path -LiteralPath $exe)) { return }
    try {
      $shell = New-Object -ComObject WScript.Shell
      foreach ($lnk in @(Get-ShortcutPaths)) {
        $s = $shell.CreateShortcut($lnk)
        $s.TargetPath = $exe
        $s.WorkingDirectory = Join-Path $path 'app'
        $s.Description = 'JsonCut'
        $s.Save()
        Say "快捷方式：$lnk"
      }
    } catch { Warn "快捷方式没建成（不影响使用）：$($_.Exception.Message)" }
  }
  function Remove-Shortcuts($path) {
    try {
      $shell = New-Object -ComObject WScript.Shell
      foreach ($lnk in @(Get-ShortcutPaths)) {
        if (-not (Test-Path -LiteralPath $lnk)) { continue }
        # 只删指向本安装目录的，避免删掉另一份安装的快捷方式
        if ($shell.CreateShortcut($lnk).TargetPath.StartsWith($path + '\', [StringComparison]::OrdinalIgnoreCase)) {
          Remove-Item -LiteralPath $lnk -Force
        }
      }
    } catch { Warn "快捷方式请手动删除：$($_.Exception.Message)" }
  }

  # ---- 取得安装包 ----
  function Get-ProjectRoot($path) {
    if (Test-Path -LiteralPath (Join-Path $path 'package.json')) { return $path }
    $sub = @(Get-ChildItem -LiteralPath $path -Directory)
    if ($sub.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $sub[0].FullName 'package.json'))) { return $sub[0].FullName }
    throw "$path 里没有找到 JsonCut（缺 package.json）。"
  }

  function Expand-Zip($zip, $to) {
    Unblock-File -LiteralPath $zip -ErrorAction SilentlyContinue
    Expand-Archive -LiteralPath $zip -DestinationPath $to -Force
  }

  function Get-Download($work) {
    $zip = Join-Path $work 'release.zip'
    try {
      Say '下载最新发行版……'
      Invoke-WebRequest -Uri "$repo/releases/latest/download/JsonCut-win32-x64.zip" -OutFile $zip -UseBasicParsing
    } catch {
      Say '没有可用的发行版，改为下载源码在本机构建（需要几分钟）……'
      $zip = Join-Path $work 'source.zip'
      try { Invoke-WebRequest -Uri "$repo/archive/refs/heads/main.zip" -OutFile $zip -UseBasicParsing }
      catch { throw "下载失败：$($_.Exception.Message)。检查网络或代理后重试，也可以手动下载仓库后用 -Source 指定。" }
    }
    $out = Join-Path $work 'download'
    Expand-Zip $zip $out
    return $out
  }

  function Build-FromSource($src, $work, $node) {
    $npm = (Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $npm) { throw '没有找到 npm。重新安装 Node.js LTS：winget install OpenJS.NodeJS.LTS' }
    $build = Join-Path $work 'build'
    New-Item -ItemType Directory -Force -Path $build | Out-Null
    $skip = @('node_modules', '.git', 'projects', 'release', 'dist', 'dist-server')
    foreach ($item in @(Get-ChildItem -LiteralPath $src -Force | Where-Object { $skip -notcontains $_.Name })) {
      Copy-Item -LiteralPath $item.FullName -Destination $build -Recurse -Force
    }
    Push-Location -LiteralPath $build
    try {
      Say '安装依赖……'
      if ((Invoke-Tool $npm @('ci', '--no-audit', '--no-fund')) -ne 0) {
        Say '换 npm 官方源再试一次……'
        $code = Invoke-Tool $npm @('ci', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', '--replace-registry-host=always')
        if ($code -ne 0) { throw '依赖安装失败，见上面的 npm 输出。' }
      }
      Say '构建……'
      # 优先连桌面壳一起编译；编译器不可用时用仓库里带的 JsonCut.exe
      $built = $false
      if (Test-Path -LiteralPath 'app\build-app.ps1') {
        $built = (Invoke-Tool 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'app\build-app.ps1')) -eq 0
      }
      if (-not $built -and (Invoke-Tool $npm @('run', 'build:all')) -ne 0) { throw '构建失败，见上面的输出。' }
      if (Test-Path -LiteralPath 'recorder\build.ps1') {
        if ((Invoke-Tool 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'recorder\build.ps1')) -ne 0) {
          Warn '录屏组件这次没编译成功，首次录屏时会再试。'
        }
      }
      $pkg = Join-Path $work 'pkg'
      if ((Invoke-Tool $node @('scripts/package.mjs', '--out', $pkg, '--no-archive')) -ne 0) { throw '打包失败，见上面的输出。' }
      return (Join-Path $pkg 'JsonCut')
    } finally { Pop-Location }
  }

  function Install-JsonCut($target, $node) {
    $stage = "$target.new"
    $old = "$target.old"

    # 上次升级中途断掉时，先把旧目录里的东西接回来
    if (Test-Path -LiteralPath $old) {
      if (Test-Path -LiteralPath $target) { Move-UserData $old $target; Remove-OldDir $old }
      else { [IO.Directory]::Move($old, $target) }
      if (Test-Path -LiteralPath $old) { throw "请先处理掉 $old（里面有未合并的文件），再运行安装。" }
    }

    if ((Test-Path -LiteralPath $target) -and @(Get-ChildItem -LiteralPath $target -Force).Count -gt 0) {
      if (Test-Path -LiteralPath (Join-Path $target '.git')) { throw "$target 是一个源码仓库，换个 -Dir 安装目录。" }
      if (-not (Test-JsonCutDir $target) -and -not (Test-Path -LiteralPath (Join-Path $target $marker))) {
        throw "$target 里有别的文件，为避免误删请换一个空目录（-Dir）。"
      }
    }
    Assert-NotRunning $target

    $work = Join-Path ([IO.Path]::GetTempPath()) ('jsoncut-install-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    try {
      $from = $Source
      if (-not $from) { $from = $env:JSONCUT_SOURCE }
      if ($from) {
        $from = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($from)
        if (-not (Test-Path -LiteralPath $from)) { throw "-Source 指向的路径不存在：$from" }
        if (Test-Path -LiteralPath $from -PathType Leaf) {
          $unzipped = Join-Path $work 'source'
          Expand-Zip $from $unzipped
          $from = $unzipped
        }
      } else {
        $from = Get-Download $work
      }
      $root = Get-ProjectRoot $from
      if (Test-Path -LiteralPath (Join-Path $root 'src')) { $root = Build-FromSource $root $work $node }
      foreach ($need in @('dist-server\index.mjs', 'bin\jsoncut.mjs', 'node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe')) {
        if (-not (Test-Path -LiteralPath (Join-Path $root $need))) { throw "安装包不完整，缺少 $need 。" }
      }

      if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
      New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
      Copy-Item -LiteralPath $root -Destination $stage -Recurse -Force
      # 带“来自网络”标记的 DLL 会被 .NET 拒绝加载
      if (Get-Command Unblock-File -ErrorAction SilentlyContinue) {
        Get-ChildItem -LiteralPath $stage -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
      }

      Assert-NotRunning $target
      $hadOld = Test-Path -LiteralPath $target
      if ($hadOld) { Rename-Aside $target $old }
      try { [IO.Directory]::Move($stage, $target) }
      catch {
        if ($hadOld) { [IO.Directory]::Move($old, $target) }
        throw
      }
      if ($hadOld) {
        Move-UserData $old $target
        Remove-OldDir $old
      }
    } finally {
      Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
      if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    }
  }

  function Uninstall-JsonCut($target, $node) {
    if (-not (Test-JsonCutDir $target)) { throw "$target 里没有装 JsonCut。装在别处的话用 -Dir 指定。" }
    if (Test-Path -LiteralPath (Join-Path $target '.git')) { throw "$target 是一个源码仓库，不会删除。" }
    Assert-NotRunning $target
    $cli = Join-Path $target 'bin\jsoncut.mjs'
    if ($node -and (Invoke-Tool $node @($cli, 'uninstall')) -eq 0) {
      Say '已从 AI 的记忆里移除 JsonCut。'
    } else {
      Warn 'AI 记忆里的 JsonCut 段落没能自动移除，请在记忆文件（如 ~\.claude\CLAUDE.md）里手动删掉。'
    }
    $old = "$target.old"
    if (Test-Path -LiteralPath $old) { throw "请先处理掉 $old ，再卸载。" }
    Rename-Aside $target $old
    Update-UserPath (Join-Path $target 'bin') -Remove
    Remove-Shortcuts $target
    if (Test-HasFiles $old) {
      New-Item -ItemType Directory -Force -Path $target | Out-Null
      Move-UserData $old $target
      Set-Content -LiteralPath (Join-Path $target $marker) -Value 'JsonCut 已卸载，这里只剩你的工程。' -Encoding UTF8
      Say "你的工程还在：$target"
    }
    Remove-OldDir $old
    Say 'JsonCut 已卸载。最近打开记录等数据在 %LOCALAPPDATA%\JsonCut ，不需要可以手动删除。'
  }

  try {
    $target = $Dir
    if (-not $target) { $target = $env:JSONCUT_INSTALL_DIR }
    if (-not $target) { $target = Join-Path $env:LOCALAPPDATA 'Programs\JsonCut' }
    $target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($target).TrimEnd('\', '/')

    $node = (Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source

    if ($Uninstall) {
      Uninstall-JsonCut $target $node
      return
    }

    $hint = '请先运行：winget install OpenJS.NodeJS.LTS ，装好后重新打开终端，再运行本脚本。'
    if (-not $node) { throw "没有找到 Node.js。$hint" }
    $version = [string](& $node -p 'process.versions.node')
    if ([int]($version.Split('.')[0]) -lt 20) { throw "JsonCut 需要 Node.js 20 或更高版本，当前是 $version 。$hint" }
    if ((& $node -p 'process.arch') -ne 'x64') { throw '目前只支持 x64 版的 Node.js（ARM 电脑上也请装 x64 版）。' }

    Say "安装到 $target"
    Install-JsonCut $target $node

    $bin = Join-Path $target 'bin'
    Update-UserPath $bin
    $env:Path = Add-PathEntry $env:Path $bin
    if (-not $NoShortcut) { New-Shortcuts $target }

    $cli = Join-Path $bin 'jsoncut.mjs'
    if (-not $NoSetup) {
      Say ''
      Say '把 JsonCut 的用法写进本机 AI 的记忆：'
      if ((Invoke-Tool $node @($cli, 'setup')) -ne 0) { Warn '记忆没有写成功，稍后可以手动运行：jsoncut setup' }
    }
    Say ''
    if ((Invoke-Tool $node @($cli, 'doctor')) -ne 0) { Warn '自检有问题，按上面的提示处理后运行 jsoncut doctor 复查。' }
    Say ''
    Say "JsonCut 装好了。命令：jsoncut（其他终端需要重开一次）。卸载：powershell -ExecutionPolicy Bypass -File `"$target\install.ps1`" -Uninstall"
  } catch {
    Write-Host "没有完成：$($_.Exception.Message)" -ForegroundColor Red
    $jcState.Code = 1
  }
}

# 经 iex 运行时 $PSCommandPath 为空，此时 exit 会关掉用户的窗口
if ($PSCommandPath) { exit $jcState.Code }
