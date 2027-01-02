# JsonCut 使用说明（给 AI）

你用命令或直接改 `project.json` 来剪，用户在 JsonCut 窗口里看、留批注。改文件后窗口自动热更新。
每个命令都有 `--help`，加 `--json` 得到结构化输出。

当前工程的认定顺序：`--project <文件>` > 环境变量 `JSONCUT_PROJECT` > 当前目录的 `project.json` 或唯一的 `*.jsoncut.json` > 窗口里打开的工程。
你的终端不保留目录时，每条命令都带 `--project`。

## 只是要给用户看一个视频

```sh
jsoncut open out.mp4                    # 自动在旁边建工程并打开窗口
jsoncut open intro.mp4 main.mp4 bgm.mp3 # 按顺序拼起来
```

别的工具（Manim、Remotion、FFmpeg 脚本等）生成的视频，也用这条命令交给用户看。

## 标准工作流

```sh
jsoncut new promo --size 16:9                     # 也可 9:16、1:1、4:5、1920x1080
cd promo
jsoncut scene add template:title --for 4          # 代码镜头
jsoncut add ../demo.mp4 --trim 2 --for 8          # 实拍、录屏、图片，默认接在末尾
jsoncut add ../bgm.mp3 --at 0 --for 12 --volume 0.3  # 配乐截到画面总长
jsoncut text "三步装好" --at 4.5 --for 2.5 --in rise --out fade
jsoncut check                                     # 体检，有错误时退出码 1
jsoncut sheet                                     # 出联系表图片，用读图工具亲自看
jsoncut frame 1,4.5 --width 960                   # 看某几帧的细节
jsoncut open .                                    # 打开窗口给用户
jsoncut notes                                     # 用户留的批注
jsoncut notes done all                            # 改完后标记
jsoncut export                                    # 成片在 exports/ 下；用户想精修时，让他在窗口顶栏「导出」里生成剪映 / CapCut 草稿
```

要点：
- `check` 通过不代表好看。交给用户前一定看 `sheet`：字有没有压住主体、有没有黑帧、版式是否一致。
- 打开窗口后告诉用户可以在画面或时间轴上点选留批注；之后每轮先看 `jsoncut notes`。
- `add` 和 `text` 会返回新片段的 id；随时 `jsoncut status` 看时间线。

## 一堆素材先粗剪

```sh
jsoncut rough setup                              # 第一次用之前装组件，约 700 MB，先问用户
jsoncut rough ./素材 --story 故事.txt --detach    # 放到后台；没有故事就不写 --story
jsoncut rough status ./素材-粗剪                  # 看进度；cancel 停止
```

- 默认全部保留，只拿走确定的废片；拿走的在输出目录的 `removed-project.json`。没有用户的故事时可以问一句，但不要替用户编。
- 名字由用户给：素材文件夹里放 `名单.txt`（或 `--names`），每行 `正确写法 = 误写1、误写2`，误写可省。程序不猜谁是谁，你也不要从长相、声音推断；报告里列出几种写法时，去问用户哪个对。
- 一小时素材大约要几分钟到半小时。你的命令有时限就用 `--detach`；前台命令被打断了也没关系，引擎还在跑，原样再运行一次会接着等。
- 看画面、检查字幕要用 AI：有 Claude Code 就自动用它，会把字幕文字和小图发给它；`--ai files` 由你来答，适合任何 AI。
- 退出码 3 表示等你回答：`--json` 的 `questions` 里每项有 `request`（要求和图片路径）和 `answer`（答案写到哪）。全部写完再跑同一条命令，通常要四五轮。答案不合格时，问题文件末尾会写明哪里不对。
- 做完先看 `report.md`：改了哪些字幕、哪些拿不准、故事里哪些没拍到。如实告诉用户，再 `jsoncut open`。

## 常用编辑

id 从 `jsoncut status` 里抄，下面的 `<id>` 换成真实值：

```sh
jsoncut set <id> start=2 duration=3 volume=0.5
jsoncut set <id> duration=4.5 --ripple # 改时长，后面所有轨道跟着挪；代码镜头会按新时长重渲
jsoncut add intro.mp4 --at 0 --insert  # 插到 0 秒处，后面整体后移；scene add 也支持
jsoncut set <id> transform.scale=1.2 transform.x=-200
jsoncut set <id> transitionIn.type=dissolve transitionIn.duration=0.4
jsoncut set <id> keyframes.scale="0:1 4:1.12"            # 慢推；秒从片段开头算，不是时间线时间
jsoncut set <id> keyframes.scale="2:1 2.6:1.8 6:1.8 6.6:1" keyframes.x="2:0 2.6:-400 6:-400 6.6:0"  # 推近看细节再拉回
jsoncut set <id> mask.type=circle mask.width=600 mask.height=600 mask.feather=40   # 圆形画中画；mask=null 去掉
jsoncut set <id> ffmpegFilter="eq=contrast=1.1:saturation=1.15"
jsoncut split <id> 6.5                 # 时间线上的绝对秒数
jsoncut rm <id> --ripple               # 删掉并让后面的前移
jsoncut silence <id> --dry-run         # 口播去静音：先看能剪多少，再去掉 --dry-run
jsoncut subs import captions.srt       # 支持 srt / vtt；subs export -o out.srt
jsoncut reframe 9:16 -o vertical.json  # 另存竖版；不带 -o 会改当前工程。改完看 sheet
```

一次要改好几处时用 `batch`，别一条条跑：全部成功才写入，有一个失败就什么都不改，用户撤销一次就全部退回。把修改写成 UTF-8 的 JSON 文件：

```json
[
  {"op": "add", "files": ["b.mp4"], "duration": 4, "as": "b"},
  {"op": "set", "id": "$b", "values": {"volume": 0.5, "transform.scale": 1.1}},
  {"op": "text", "text": "第二步", "at": 4, "duration": 2},
  {"op": "rm", "ids": ["clip_2"], "ripple": true}
]
```

```sh
jsoncut batch ops.json --dry-run       # 只试算，不写
jsoncut batch ops.json
```

`as` 给新片段起个临时名字，同一批后面用 `$名字` 指它。全部写法见 `jsoncut batch --help`。

`reframe` 默认把视频和图片裁切铺满，图表、代码、录屏的两侧会被裁掉：这类内容用 `--mode fit` 完整保留，或按新画幅重新生成。代码镜头会按新画幅重渲，不用管。

`jsoncut text` 的样式 `--preset`：`clean` 白底深字（默认）、`dark` 深底白字、`bold` 短视频粗描边、`title` 居中大标题、`minimal` 细字无底。
位置用 `--x/--y`。同一时间点已有字幕时会自动放到另一条轨。

## project.json 速查

命令覆盖不到的改动，直接改文件。

- 时间单位秒；坐标以画布中心为 (0,0)，y 向下，单位是工程像素。
- 结构：`meta{title,width,height,fps,background}`、`assets{id:{type,src,duration}}`、`tracks[{id,type,name,clips[]}]`、`annotations[]`。
- 轨道 `type`：`video`（视频和图片）、`text`、`audio`。多条视频轨后者盖前者，字幕在最上层。
- 片段：`id start duration`，素材类另有 `assetId trimStart speed(0.25-4) volume(0-1.5) fadeIn fadeOut`。用 `jsoncut set` 改 `speed` 时，时长和关键帧跟着缩放；直接改文件要自己算。
- `transform {x,y,scale,rotation,opacity}`：视频 `scale:1` 是完整放进画布。
- `transitionIn {type: dissolve|flash|fadeblack, duration}`。
- `keyframes {scale:[{t,v,ease}], x, y, rotation, opacity, volume}`：`t` 是片段内的秒，`ease` 说的是怎么走到这个点（`easeInOut` 默认、`linear`、`hold` 突变）。写了关键帧的参数不再看 `transform` / `volume`。放大到 k 倍并让画面里 (px,py) 处居中：`x=-px*k`，`y=-py*k`。
- `mask {type: linear|mirror|circle|rect, x, y, width, height, rotation, feather, radius, invert}`：只露出画面的一部分，坐标从片段自己的画面中心算起；关键帧参数名是 `maskX maskY maskWidth maskHeight maskRotation maskFeather`。
- `motion {from:{scale,x,y}, to:{...}, easing}`：整段从头推到尾的简写，会随片段时长伸缩。
- 字幕：`text`、`style {fontSize,fontWeight,color,backgroundColor,strokeColor,strokeWidth,padding,borderRadius,align,fontFamily}`。
- 字幕动画：`animation {in,out,duration}`，取值 `none fade rise drop slide-left slide-right pop`。

```json
{ "id": "t1", "text": "一行说清楚", "start": 1, "duration": 2.5,
  "transform": { "x": 0, "y": 400, "scale": 1 },
  "style": { "fontSize": 48, "color": "#FFFFFF", "backgroundColor": "rgba(17,24,39,0.78)", "padding": 20 },
  "animation": { "in": "rise", "out": "fade" } }
```

## 代码镜头：用 HTML 做画面

标题卡、代码演示、终端、数据动画，写网页比写滤镜快得多。渲染逐帧推进虚拟时钟，结果与机器快慢无关。

```sh
jsoncut scene list                        # 内置模板和各自的参数示例，照抄再改
jsoncut scene add template:terminal       # 先用模板自带的示例参数
jsoncut scene new intro.html              # 生成可运行的范本，改它
jsoncut scene frame intro.html 0,1.5,4    # 截几帧拼成一张图自查，比整段渲染快
jsoncut scene add intro.html --for 5
jsoncut scene render                      # 改完 HTML 后重渲（窗口开着时会自动重渲）
```

参数写进文件，避免命令行引号问题：新建 `props.json`，内容如 `{"title":"发布日","subtitle":"v2 上线"}`，然后
`jsoncut scene add template:title --props-file props.json`。加入前想先看：`jsoncut scene frame template:title 0,2 --props-file props.json`。
改已有镜头的参数：改工程里 `assets.<id>.scene.props` 再 `jsoncut scene render`。

内置模板的 `accent` 参数控制强调色（十六进制）。同一支片子里所有镜头保持同一个 `accent`。

页面约定：
- 读 `window.JSONCUT`：`{ props, width, height, fps, duration }`。
- 画布就是视口，用 `vw/vh/vmin` 排版，换画幅不用重写。
- 动画可直接用 CSS animation / transition、Web Animations、`requestAnimationFrame`、定时器、GSAP，它们都跟随虚拟时钟。
- 需要逐帧精确控制时定义 `window.seek(t)`（t 为镜头内秒数）。它必须是**纯函数**：只由 t 决定画面，不依赖上一次调用，因为帧是跳着并行渲的。
- 异步加载数据时设 `window.JSONCUT_READY = 一个 Promise`。
- 镜头只有画面，没有声音；配乐和音效放音频轨。
- 依赖（库、图片、字体）放在工程目录里用相对路径引用，离线也能渲。多个镜头可以共用 `common.css`、`common.js`，改了它们，用到的镜头都会重渲。不要写 `file://`；工程目录外的脚本和数据读不到。

## 录屏

```sh
jsoncut windows                             # 列出可录的窗口
jsoncut record --window "记事本" --for 20   # 录 20 秒，放进素材库
jsoncut record --screen --for 10 --at end   # 整个屏幕；给了 --at 才同时放上时间线
jsoncut record --window "Terminal"          # 不带 --for：后台开录
jsoncut record pause                        # 暂停；resume 继续（仅 Windows）
jsoncut record stop                         # 停止并放进素材库
```

`--window` 是标题的一部分，不区分大小写。Windows 上用户也可以用悬浮球或热键自己控制（Ctrl+Shift+F9 停止，Ctrl+Shift+F10 暂停 / 继续），停止之后仍运行一次 `jsoncut record stop` 完成导入。
录完默认只进素材库，由用户挑着用；你要接着剪这段时用 `--at`，或录完再 `jsoncut add <文件> --at <秒>`。
Windows 上默认录下系统正在播放的全部声音，不只是那个窗口的；不要声音用 `--no-audio`，要人声解说加 `--mic`；没加也行，用户录制中可以在悬浮球上随时开关麦克风。其他系统录出来没有声音。
开录前跟用户说一声要录哪个窗口、录多久、录不录声音，里面可能有隐私内容。返回里的 `note` 是录制中的问题（例如麦克风没有权限），要转告用户。
用户说录出来卡、点不动窗口时，看 `jsoncut record status`：「画面」有抓图方式、补帧数和耗时，「焦点」有开录前后的窗口切换。
本机是否支持按窗口录制看 `jsoncut doctor`；不支持时让用户在 JsonCut 窗口里点录屏。

## 与 JsonSound 联动（配乐、卡点）

- 已有谱面：在音频素材上写 `sheetSrc`（`.谱.json`）或 `scoreSrc`（`编曲.json`），时间轴自动出现节拍线，剪切点对齐它。
- 请 JsonSound 配乐：`jsoncut open . --no-window --json` 取返回的 `url`，再 `POST <url>/api/jsonsound/send`，会导出无声参考视频、动作点和初始编曲。

## 剪出好片子

- 开头 3 秒就亮出结果或问题，不要从标题慢慢淡入开始。
- 每 2-5 秒有一次画面变化（换镜头、推近、新元素）。静止超过 6 秒会掉注意力。
- 一屏一个信息。字幕按每秒 4-6 个汉字估时长，最短 1.2 秒；一条不超过两行。
- 文字离左右边缘至少 5%、上下至少 8%；竖屏底部约五分之一、右侧约八分之一会被平台按钮盖住。
- 转场多数直接切；全片只用一两种转场和一套字体配色。
- 配乐音量 0.2-0.35，让人声清楚；结尾淡出。剪切点尽量落在节拍上。
- 录屏素材用 `keyframes` 推近正在操作的区域，手机上才看得清，操作完再拉回；等待和打字过程剪掉或 `speed=2`。

## 出问题时

| 现象 | 处理 |
|---|---|
| 找不到 `jsoncut` 命令 | 用安装目录里的 `node bin/jsoncut.mjs`，记忆片段里有完整路径 |
| 环境类报错 | `jsoncut doctor`，按给出的修法做 |
| 找不到浏览器内核 | 装 Edge 或 Chrome，或设 `JSONCUT_BROWSER` |
| 找不到当前工程 | 加 `--project <工程.json>` |
| JSON 语法错误 | 按报错的行列号改；不能有注释和多余逗号 |
| 镜头渲染报错 | 看报错，改 HTML，`jsoncut scene render`；不要重复 `scene add` |
| 导出被体检拦下 | 按提示修；确认无碍才用 `--force` |
| 滤镜导出失败 | 换常见滤镜（`eq`、`gblur`、`hue`、`crop`），自带 FFmpeg 可能较老 |
| 窗口没弹出 | 看输出里的地址，让用户在浏览器打开 |

完整字段说明见安装目录的 `SPEC.md`。
