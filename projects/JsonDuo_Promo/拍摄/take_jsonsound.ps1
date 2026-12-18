. "$PSScriptRoot\rig.ps1"
# Take JS-A: JsonSound 编曲 window, one continuous real take.
$out = "$PSScriptRoot\..\media\raw_jsonsound_arrange.mp4"
$S = 1.28   # screenshot(2000w) -> physical(2560w)
function P([double]$x, [double]$y) { ,@([int]($x*$S), [int]($y*$S)) }
$p = Focus-Window 'JsonSound*'
Start-Sleep 1.5
$a = P 1500 560; [Rig]::SetCursorPos($a[0], $a[1]) | Out-Null
Start-Sleep 0.5
Start-Rec $out
Start-Sleep 1.2
# 1) glide across section header (tour)                       ~ t=1..5
$a = P 600 258;  Move-To $a[0] $a[1] 1.2
$a = P 1000 258; Move-To $a[0] $a[1] 1.0
$a = P 1450 258; Move-To $a[0] $a[1] 1.0
Start-Sleep 0.6
# 2) hover drum lane names / instrument chips                ~ t=5..8
$a = P 52 391;  Move-To $a[0] $a[1] 1.1
Start-Sleep 0.4
$a = P 100 391; Move-To $a[0] $a[1] 0.5
Start-Sleep 0.4
$a = P 155 391; Move-To $a[0] $a[1] 0.5
Start-Sleep 0.8
# 3) click a grid cell: turn 钢琴和弦 on in 主歌 (UI writes JSON)  ~ t=9..13
$a = P 760 700; Click $a[0] $a[1] 1.2
Start-Sleep 2.5
# 4) drag the drum fader                                     ~ t=13..17
$a = P 337 367; Drag $a[0] $a[1] ($a[0]-60) $a[1] 0.9
Start-Sleep 0.5
$b = P 337 367; Drag ($b[0]-60) $b[1] $b[0] $b[1] 0.7
Start-Sleep 1.0
# 5) press play, follow playhead                             ~ t=18..28
$a = P 55 80; Click $a[0] $a[1] 1.2
Start-Sleep 0.3
$a = P 1200 640; Move-To $a[0] $a[1] 1.5
Start-Sleep 8.5
$a = P 55 80; Click $a[0] $a[1] 1.0
Start-Sleep 1.0
# 6) undo the cell edit                                      ~ t=30..33
$a = P 1938 81; Click $a[0] $a[1] 1.3
Start-Sleep 2.0
Stop-Rec
"done $out"
