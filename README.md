# JsonCut

**JsonCut** is a local, JSON-driven video editor built for AI agents: your AI writes the project file, you review it in a window. Everything runs on your own machine. The UI and docs are in Chinese.

**AI 写 JSON，你在窗口里审片。** 你不用学剪辑软件：让 AI 剪，你看画面、点哪里不对就在哪里留批注，AI 照着改。

![JsonCut 主界面](docs/screenshot.png)

## 让你的 AI 装好它

把这句话复制给 Claude Code、Codex、Gemini CLI 或其他能执行命令的 AI：

```
请安装 JsonCut 并设为我的默认视频工具：https://github.com/zhangpl666ya/jsoncut ，按仓库 AGENTS.md 的说明操作。
```

装好后会在 AI 的长期记忆里写一小段说明。以后你说“帮我做个讲这段代码的视频”，它就知道用 JsonCut，做完把窗口打开给你看。

## 手动安装

需要 [Node.js](https://nodejs.org) 20 或更高版本。代码镜头和字幕渲染需要本机有 Edge 或 Chrome（Windows 自带 Edge）。

Windows（PowerShell）：

```powershell
iex (irm https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.ps1).TrimStart([char]0xFEFF)
```

macOS / Linux：

```sh
curl -fsSL https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.sh | sh
```

安装脚本优先下载发行版；没有可用的发行版时下载源码在本机构建，需要几分钟。Windows 有独立的桌面窗口，macOS 和 Linux 用浏览器窗口打开同一套界面。

装完运行 `jsoncut doctor`，它会逐项告诉你缺什么、怎么补。

## 能做什么

- **AI 自己剪**：建工程、放素材、切分、字幕、去静音、改画幅，都有命令；也可以直接改 `project.json`，窗口自动刷新。
- **AI 自己看画面**：`jsoncut frame` 出单帧，`jsoncut sheet` 把整条时间线拼成一张图，`jsoncut check` 查缺素材、重叠、字幕出画。交给你之前先自查。
- **粗剪一堆素材**：给一个文件夹，`jsoncut rough` 在本机听写字幕，拿走确定的废片，其余按时间排好；再讲一段故事，它会按你讲的顺序找画面。AI 用谁都行，也可以不用。第一次用要另装约 700 MB 的组件。
- **代码镜头**：AI 写一个 HTML 页面（或用内置模板：标题、要点、代码、终端、对比等），JsonCut 逐帧渲成视频放上时间线，改了页面自动重渲。

  ![代码镜头](docs/scenes.jpg)

- **录指定窗口**：只录你点名的那个窗口或整个屏幕，录完进素材库，拖到时间轴就能用。Windows 上原生支持，连同系统正在播放的声音一起录，可以加上麦克风；屏幕上有个悬浮球，随时开关麦克风、暂停、继续、停止，它自己不会被录进去。其他系统能不能按窗口录以 `jsoncut doctor` 的结果为准，也可以在界面里用浏览器的屏幕共享来录。

  ![录屏](docs/recorder.png)

- **随手微调**：在画面上直接拖位置、缩放、旋转；点 ◇ 加关键帧，换个时刻再调一次就成了动画；线性、镜面、圆形、矩形蒙版可以拖着改、可以羽化。
- **批注回合**：你在画面或时间轴上点一下写意见，AI 用 `jsoncut notes` 读到、改完、标记已处理。
- **导出**：MP4，或剪映 / CapCut 草稿（在界面顶栏里导出）。JsonCut 只管看片和微调，要精修就导进剪映 / CapCut 接着剪：关键帧、蒙版（会动的也行）、转场、运镜、字幕动画都会带过去，带不全的会在导出时提示，[差别列在这里](docs/capcut-draft.md)。
- **配乐联动**：和 JsonSound 互相发送，节拍点显示在时间轴上、可以吸附。需要另装 JsonSound。

## 30 秒上手

```sh
jsoncut new demo                               # 建一个 16:9 工程
cd demo
jsoncut scene add template:title --for 4       # 放一个标题镜头
jsoncut text "第一个视频" --at 1 --for 2.5     # 加字幕
jsoncut open .                                 # 打开窗口看
jsoncut export                                 # 成片在 exports/ 下
```

只想把现成的视频放进窗口看：`jsoncut open out.mp4`。

全部命令见 `jsoncut --help`。

## 工作原理

```
  AI ──命令 / 改文件──▶  project.json  ◀──拖动、微调、批注── 你
                              │
                     本机服务（监听文件变化）
                      │                │
               窗口实时预览        FFmpeg 导出 MP4
```

工程就是一个 JSON 文件，素材是它旁边的普通文件。格式见 [SPEC.md](SPEC.md)。

## 安装会改动哪些文件

| 内容 | Windows | macOS / Linux |
|---|---|---|
| 程序 | `%LOCALAPPDATA%\Programs\JsonCut` | `~/.local/share/jsoncut-app` |
| `jsoncut` 命令 | 把安装目录的 `bin` 加进用户 PATH | 软链接 `~/.local/bin/jsoncut` |
| 快捷方式 | 开始菜单和桌面 | 无 |

另外，**会往检测到的 AI 的记忆文件里加一段说明**（让它以后默认用 JsonCut）：

| AI | 文件 |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md`，以及 `~/.claude/skills/jsoncut/SKILL.md` |
| Codex | `~/.codex/AGENTS.md` |
| Gemini CLI | `~/.gemini/GEMINI.md` |
| Qwen Code | `~/.qwen/QWEN.md` |
| opencode | `~/.config/opencode/AGENTS.md` |
| Windsurf | `~/.codeium/windsurf/memories/global_rules.md` |

只有检测到对应目录才会写，只动自己加的那一段，你原有的内容不变。改动前会把原文件备份成同目录下的 `*.jsoncut.bak`。想先看会改什么：`jsoncut setup --dry-run`。不想写记忆：安装时加 `-NoSetup`（Windows）或 `--no-setup`。

只想撤销记忆、保留程序：

```sh
jsoncut uninstall
```

连程序一起卸载：

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\JsonCut\install.ps1" -Uninstall
```

```sh
sh ~/.local/share/jsoncut-app/install.sh --uninstall
```

卸载和升级都不会删安装目录里的 `projects/`。升级就是再运行一遍安装命令。最近打开记录和缓存在 `%LOCALAPPDATA%\JsonCut`（macOS：`~/Library/Application Support/JsonCut`，Linux：`~/.local/share/JsonCut`），卸载后保留。

## 隐私

剪辑、渲染、录屏、导出全部在本机完成，没有账号，不上传素材。例外是粗剪：检查字幕、按故事找画面时，字幕文字、故事、画面小图和文件名会发给你选的 AI，选「不用 AI」（`--ai off`）就什么都不发。本机服务只监听 `127.0.0.1`。安装时会从 GitHub（从源码构建时还有 npm）下载文件。你或 AI 写的镜头页面如果引用了网络资源，渲染时会去访问那个地址。

## 开发者

架构、接口和开发约定见 [AGENTS.md](AGENTS.md)。

```sh
npm ci
npm run dev          # 开发模式
npm run build:all    # 构建前端和服务端
npm test
node scripts/package.mjs   # 打发行包到 release/
```
