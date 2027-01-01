import { OPS_HELP } from './commands/batch.ts';

export const OVERVIEW = `jsoncut — 写工程、看画面、开窗口给用户审片的本地视频剪辑器
用法：jsoncut <命令> [参数]   详情：jsoncut <命令> --help

开始
  open <工程|素材...>          打开窗口；给素材会自动生成工程
  new <目录|xx.json>           新建空工程
  rough <素材文件夹>           大量素材自动粗剪成工程，可以给一段故事
编辑
  add <文件...>                加视频/音频/图片到时间线
  text "<文字>"                加字幕/标题
  set <clipId> key=value...    改片段属性
  rm <clipId...>  |  split <clipId> <秒>
  scene list|add|new|render|frame    代码镜头（HTML 渲成视频）
  subs import|export           字幕文件
  silence <clipId>  |  reframe <画幅>    去静音 / 改画幅
  batch <ops.json|->           一次提交一批修改，全部成功才写入
自查
  status                       时间线概览
  check                        体检
  frame <秒[,秒]>  |  sheet    出图自己看
  notes [done|add]             用户在画面上留的批注
录屏与交付
  windows  |  record           按窗口或整屏录制
  export                       导出 MP4
系统
  setup | uninstall            把 JsonCut 写进/移出 AI 的长期记忆
  doctor | guide | mcp | version

通用：--project <工程.json>  --json
当前工程：--project > JSONCUT_PROJECT > 当前目录的 project.json / 唯一的 *.jsoncut.json > 窗口里打开的工程`;

export const HELP: Record<string, string> = {
  rough: `jsoncut rough <素材文件夹> [--story 文字|文件] [--names 文字|文件] [-o 输出目录] [--ai claude|files|off] [--minutes 分钟] [--detach]
把一个文件夹的素材变成一份工程：听写字幕、检查错字、拿走确定的废片，其余全部保留。原素材只读。
--story         按故事的顺序找画面；对不上的素材排在后面，不丢
--names         名单（文字或 .txt），每行「正确写法 = 误写1、误写2」；素材文件夹里有 名单.txt 会自动用
--ai            claude：调用本机的 Claude Code；files：由执行命令的你来回答；off：不用 AI，也不检查字幕。省略时有 Claude Code 就用它，没有就用 files
--light-model / --strong-model   看图查字幕 / 对故事用的模型名，默认 haiku / opus
--minutes       改成做大约这么长的短片
--no-caption-check  不检查字幕    --no-preview  不渲染预览
--detach        放到后台，立刻返回
其他：rough setup 安装组件（约 700 MB，第一次用之前）；rough status|cancel <输出目录>；rough voice <输出目录> <录音...> 放入后录的旁白
退出码：0 做完，1 出错，3 等你回答问题（照输出里的「下一步」做），130 已取消。中断后原样再跑一次会接着做。
例：jsoncut rough ./素材 --story 故事.txt
    jsoncut rough ./素材 --ai files --json`,
  open: `jsoncut open <project.json | 目录 | 素材...> [--no-window]
给素材时在第一个素材旁生成 <名字>.jsoncut.json（已存在则复用，保留编辑），再打开窗口。
例：jsoncut open out.mp4
    jsoncut open intro.mp4 main.mp4 bgm.mp3`,
  new: `jsoncut new <目录|xx.json> [--title 标题] [--size 16:9|9:16|1920x1080] [--fps 30] [--bg #000000] [--open] [--force]
例：jsoncut new ./promo --size 9:16 --open`,
  add: `jsoncut add <文件...> [--at 秒|end] [--insert] [--for 秒] [--trim 秒] [--track 轨道名] [--volume 0~1.5]
默认接在同类轨道末尾。--at 加 --insert：插进去，后面所有内容后移。
例：jsoncut add demo.mp4 --trim 2 --for 8
    jsoncut add bgm.mp3 --at 0 --volume 0.3`,
  text: `jsoncut text "<文字>" [--at 秒] [--for 秒] [--preset clean|dark|bold|title|minimal] [--x 像素] [--y 像素] [--in 动画] [--out 动画] [--track 名]
坐标以画布中心为 (0,0)；动画：none fade rise drop slide-left slide-right pop；\\n 换行。
例：jsoncut text "第一步：安装" --at 2 --for 3 --in rise --out fade`,
  set: `jsoncut set <clipId> key=value... [--ripple]
--ripple：时长变了，后面所有轨道的内容跟着挪。代码镜头改 duration 会按新时长重渲。
键：start duration trimStart speed volume fadeIn fadeOut text name ffmpegFilter
    transform.{x,y,scale,rotation,opacity} style.{fontSize,color,backgroundColor,...} animation.{in,out,duration}
    transitionIn.{type,duration} motion.{from,to}.{x,y,scale} keyframes.{x,y,scale,rotation,opacity,volume}
    mask.{type,x,y,width,height,rotation,feather,radius,invert} keyframes.mask{X,Y,Width,Height,Rotation,Feather}
蒙版 type：linear mirror circle rect；坐标从画面自己的中心算起，mask=null 去掉。
关键帧写「秒:值」，秒从片段开头算起，第三段可选 linear（匀速）、hold（突变），默认缓动；同名的 transform / volume 不再起作用。
值按 JSON 解析，失败当字符串；value 写 null 删除该属性。
例：jsoncut set clip_1 volume=0.5 transform.scale=1.1
    jsoncut set clip_1 keyframes.scale="2:1 2.6:1.8 6:1.8 6.6:1"    2 秒起推近，6 秒后拉回
    jsoncut set clip_1 mask.type=circle mask.feather=40
    jsoncut set txt_1 text="新标题" style.color=#ff0`,
  rm: `jsoncut rm <clipId...> [--ripple]
--ripple：同轨后面的片段前移补上空隙。`,
  split: `jsoncut split <clipId> <秒>
秒是时间线上的绝对时间。例：jsoncut split clip_1 4.5`,
  status: `jsoncut status
打印画布、轨道、片段（id、起点、时长、内容）。`,
  check: `jsoncut check
检查素材缺失、超时长、重叠、字幕出画、未处理批注等；有错误时退出码 1。`,
  frame: `jsoncut frame <秒[,秒...]> [-o 文件] [--width 像素]
按导出效果渲染指定时刻，默认写到 <工程目录>/.jsoncut/preview/，打印路径后用读图工具看。
例：jsoncut frame 0,2.5,5 --width 640`,
  sheet: `jsoncut sheet [--count 12] [-o 文件]
一张图看完整条时间线（每格带时间码）。`,
  notes: `jsoncut notes                     列出未处理批注
jsoncut notes done <id...|all>    标记已处理
jsoncut notes add "<文字>" --at 秒`,
  scene: `jsoncut scene list                              内置模板与参数
jsoncut scene add <html|template:名字> [--for 秒] [--at 秒|end] [--insert] [--props '<json>' | --props-file f] [--name 名]
jsoncut scene new <名字>.html                   生成可运行的镜头范本
jsoncut scene render [assetId] [--force]        重渲并等到产物就绪
jsoncut scene frame <html|template:名字|assetId> <秒[,秒...]> [--props-file f] [-o]    不进时间线先看几帧，多个时间点拼成一张图
例：jsoncut scene add intro.html --for 5 --props '{"title":"发布会"}'`,
  subs: `jsoncut subs import <srt|vtt> [--preset 样式] [--offset 秒] [--track 名]
jsoncut subs export [-o 文件.srt]`,
  silence: `jsoncut silence <clipId> [--threshold -35] [--min 0.6] [--padding 0.12] [--dry-run]
剪掉片段里的静音并把后续内容前移。先 --dry-run 看能剪多少。`,
  reframe: `jsoncut reframe <画幅> [--mode fill|fit] [-o 新工程.json]
fill（默认）裁切铺满；fit 完整保留、留边。代码镜头不受影响，会按新画幅重渲。
例：jsoncut reframe 9:16 -o vertical.json（不带 -o 会改当前工程）`,
  batch: `jsoncut batch <ops.json | -> [--dry-run]
一次提交一批修改：全部成功才写入工程，有一个失败就什么都不改；用户在窗口里撤销一次就全部退回。
文件是 JSON 数组（UTF-8），按顺序执行，- 表示从标准输入读；--dry-run 只试算不写。每项是下面一种（? 可省）：
${OPS_HELP}
例：[{"op":"text","text":"第一步","at":0,"duration":2,"as":"t1"},
     {"op":"set","id":"$t1","values":{"transform.y":300}},
     {"op":"rm","ids":["clip_2"],"ripple":true}]`,
  windows: `jsoncut windows
列出可录制的窗口。`,
  record: `jsoncut record --window "<标题片段>" | --screen [--for 秒] [--at 秒|end] [-o 文件] [--fps 30] [--no-import] [--no-cursor]
录完放进当前工程的素材库；加 --at 才同时放上时间线。带 --for：录完才返回。不带：后台开录立即返回。
Windows 上默认连同系统正在播放的声音一起录，并显示可暂停、停止、开关麦克风的悬浮球：
  --no-audio 不录声音  |  --mic 同时录麦克风  |  --no-ball 不显示悬浮球
jsoncut record stop [--no-import]     停止并放进素材库
jsoncut record pause | resume         暂停 / 继续（仅 Windows），暂停的部分不进成片
jsoncut record status
例：jsoncut record --window "记事本" --for 20`,
  export: `jsoncut export [-o 文件.mp4] [--preset draft|standard|high] [--force]
默认导出到 <工程目录>/exports/<标题>.mp4。导出前自动体检，有错误则停止（--force 跳过）。`,
  setup: `jsoncut setup [--agent id,id] [--dry-run] [--mcp] [--project 目录]
把「视频任务默认用 JsonCut」写进本机 AI 的记忆/技能。撤销：jsoncut uninstall
--mcp 同时注册 MCP；--project 另写该目录的 AGENTS.md。`,
  uninstall: `jsoncut uninstall [--agent id,id] [--dry-run] [--project 目录]
只移除 JsonCut 写入的内容。`,
  doctor: `jsoncut doctor
逐项检查运行环境与各 AI 接入状态，并给出修法。`,
  guide: `jsoncut guide
打印给 AI 看的完整工作流说明。`,
  mcp: `jsoncut mcp
以 stdio 方式提供 MCP 服务（给没有终端的 AI 客户端用）。`,
  version: `jsoncut version`,
};
