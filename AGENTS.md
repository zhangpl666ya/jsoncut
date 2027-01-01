# JsonCut — 给 AI Agent 的说明 (`AGENTS.md`)

JsonCut 是本地的 JSON 驱动视频剪辑器：AI 写 `project.json`（或用 `jsoncut` 命令），用户在窗口里审片、微调、留批注。

先看你是哪种情况：

- **用户让你安装或使用 JsonCut** → 看「一、AI 首次安装」，装完按 `jsoncut guide` 干活，后面的开发内容不用读。
- **用户让你看代码、改功能** → 直接看「二、开发」。**不要运行 `jsoncut setup` 或安装脚本**，它们会改用户的 AI 记忆。

---

## 一、AI 首次安装

需要 Node.js 20+。代码镜头和字幕渲染需要本机有 Edge 或 Chrome（Windows 自带 Edge）。

**安装前先告诉用户**：脚本除了装程序和 `jsoncut` 命令（Windows 还有开始菜单与桌面快捷方式），还会自动运行 `jsoncut setup`，在检测到的 AI 记忆文件里加一段「视频默认用 JsonCut」（Claude Code 另加一个技能）。可能改动的文件：`~/.claude/CLAUDE.md`、`~/.claude/skills/jsoncut/SKILL.md`、`~/.codex/AGENTS.md`、`~/.gemini/GEMINI.md`、`~/.qwen/QWEN.md`、`~/.config/opencode/AGENTS.md`、`~/.codeium/windsurf/memories/global_rules.md`。只动自己那一段，改前备份为 `*.jsoncut.bak`；撤销用 `jsoncut uninstall`。

### 1. 安装

Windows（PowerShell）。`.TrimStart([char]0xFEFF)` 不能省，脚本带 BOM，直接 `iex` 会报错：

```powershell
iex (irm https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.ps1).TrimStart([char]0xFEFF)
```

你在 bash 或 cmd 里时包一层：

```sh
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex (irm https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.ps1).TrimStart([char]0xFEFF)"
```

macOS / Linux：

```sh
curl -fsSL https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.sh | sh
```

仓库已经克隆在本地时，在仓库根目录：

```sh
npm ci
npm run build:all
node bin/jsoncut.mjs setup
```

### 2. 自检

```sh
jsoncut doctor
```

按它给出的修法处理。当前终端还找不到 `jsoncut`（PATH 没刷新）时，用 `node <安装目录>/bin/jsoncut.mjs` 代替；默认安装目录是 Windows 的 `%LOCALAPPDATA%\Programs\JsonCut`、macOS / Linux 的 `~/.local/share/jsoncut-app`。

### 3. 确认记忆已写入

- `setup` 会列出改了哪些文件，**如实转告用户**，并说明撤销方法。
- 你这个 AI 不在上面的列表里：把安装目录 `agent/memory.md` 的内容写进你自己的长期记忆，其中 `{{BIN}}` 换成 `bin/jsoncut.mjs` 的完整路径；同样告诉用户写在了哪。
- Cursor 没有可写的全局记忆文件：`jsoncut setup --mcp` 注册工具，或 `jsoncut setup --project <项目目录>` 写进项目的 `AGENTS.md`。

### 4. 干活

`jsoncut guide` 是完整工作流；字段细节看 [SPEC.md](./SPEC.md)。做完任何视频都用 `jsoncut open <文件>` 让用户在窗口里看到。

---

## 二、开发

### 架构

```
 AI ── jsoncut CLI / MCP (cli/) ──┐
                                  ├─▶ project.json（唯一数据源）
 AI ── 直接改文件 ────────────────┘          │ fs.watch
                                             ▼
 桌面壳 app/JsonCut.exe ─┐     本机服务 server/（HTTP + /ws，127.0.0.1）
 或系统浏览器 ───────────┴──▶  ├─ 前端 SPA src/（React 19 + Vite + Tailwind v4）
                               ├─ FFmpeg：预览代理、单帧、导出
                               ├─ 无头 Edge/Chrome（server/browser.ts）：代码镜头、字幕渲染
                               └─ app/JsonCutRec.exe：Windows 按窗口录屏
```

- 桌面壳以 `--port 0` 拉起服务，读到 stdout 的 `JSONCUT_READY <url>` 后导航；壳是单实例，再次带路径启动即切换工程。
- CLI 通过数据目录里的 `server.json` 找运行中的服务；没有且需要开窗口时自己后台拉起（`--idle-exit 30`）。
- 不带服务也能编辑、出帧、导出：CLI 直接读写工程文件。
- 保持轻量：**不新增 npm 运行时依赖**。

### 文件地图

| 路径 | 职责 |
|---|---|
| `src/types.ts` | 工程与接口的全部类型 |
| `src/App.tsx` | 顶层状态、播放驱动、全局快捷键、桌面壳消息 |
| `src/hooks/usePlaybackClock.ts` | ref + 订阅时钟、±10s 挂载窗口、Web Audio 增益、A/V 纠偏 |
| `src/hooks/useProjectSync.ts` | HTTP/WS 同步、撤销栈、AI 改动摘要、导出状态；保存与合并在 `src/utils/projectSaver.ts`、`mergeProject.ts` |
| `src/components/` | TopBar、ProjectMenu（切换工程）、LeftPanel（素材 / 镜头 / 文字 / 效果 / 批注各一个面板）、PreviewCanvas、Inspector（只管选中片段，控件在 `fields.tsx`）、Timeline 与各弹窗 |
| `src/utils/` | 时间轴纯函数；关键帧取值与编辑（`keyframes.ts`）、蒙版形状（`mask.ts`）、切片段（`clipSlice.ts`）；淡入淡出（`fades.ts`）；字幕样式与动画公式（`captionPresets.ts`、`captionStyle.ts`、`textAnimation.ts`）。服务端也引用 |
| `server/index.ts` | HTTP + `/ws`、工程与素材监听、本机访问守卫、挂载功能路由 |
| `server/load-project.ts`、`project-store.ts` | 读工程给界面用：补好写坏的字段，免得窗口打不开，并列出没读进来的内容；保存时的版本检查与备份 |
| `server/recent.ts` | 最近工程列表：封面、改名、复制 |
| `server/routes/` | `record.ts`、`scenes.ts`、`ai.ts`、`rough.ts`，约定见 `context.ts` |
| `server/project-ops.ts` | 编辑纯函数（CLI / MCP / HTTP 共用） |
| `server/ffmpeg.ts`、`keyframe-expr.ts`、`mask-image.ts`、`export-manager.ts` | 滤镜图与导出；逐帧动画的表达式；把蒙版画成灰度图；异步任务与取消 |
| `server/render-frame.ts`、`validate.ts` | 单帧与联系表；工程体检 |
| `server/text-render.ts` | 字幕用无头浏览器画成透明图层再叠加 |
| `server/scenes.ts`、`scene-host.ts`、`templates/scenes/` | 代码镜头引擎（虚拟时钟、缓存）、给镜头页面供文件的本机小服务、内置模板 |
| `server/recorder.ts`、`recorder/` | 录屏接口；Windows 录屏器源码与构建脚本 |
| `server/rough.ts`、`rough/` | 粗剪：启动、安装、读进度；Python 引擎（可选组件）和它的测试。设计见 `docs/rough-cut.md` |
| `server/browser.ts`、`paths.ts` | 无头浏览器 CDP 客户端；目录、版本、`server.json` |
| `server/aisound.ts`、`jsonsound-export.ts` | JsonSound 双向联动 |
| `server/capcut.ts`、`draft-parts.ts`、`draft-text.ts` | 剪映 / CapCut 草稿；其中的关键帧、蒙版、转场；字幕。字段对应和已知差别见 `docs/capcut-draft.md` |
| `server/color.ts` | CSS 颜色解析，成片和草稿共用 |
| `cli/index.ts`、`commands/`、`help.ts` | 命令解析、各命令、帮助文案 |
| `cli/mcp.ts`、`client.ts`、`project-file.ts` | MCP stdio 服务；连接/拉起服务与开窗；找工程与读写 |
| `cli/agents.ts`、`agent/` | 写入各 AI 记忆；`memory.md`、`SKILL.md`、`guide.md` |
| `app/JsonCut.cs`、`build-app.ps1` | WinForms + WebView2 桌面壳 |
| `install.ps1`、`install.sh`、`scripts/package.mjs` | 安装与发行打包 |
| `scripts/exe-stamp.mjs`、`scripts/capcut-lab/` | 核对 `app/` 里的 exe 和源码是否一致；在 CapCut 里实测草稿的工具 |

改命令时同步 `cli/help.ts`、`agent/guide.md`，常用命令变了还要改 `agent/memory.md`（保持 15 行内，它每次对话都占上下文）。

### HTTP / WS 接口

JSON，失败返回 4xx/5xx + `{ error }`。

- WS `/ws`：`project:external-update`、`project:error`、`project:backup`、`media:updated`、`export:progress`、`record:state`、`scene:state`
- 工程：`GET /api/health`、`GET|PUT /api/project`、`POST /api/project/open|create`、`GET /api/projects/recent`、`POST /api/projects/recent/remove`、`POST /api/projects/rename|duplicate`、`GET /api/project/check`
- 保存：`PUT /api/project?path=&base=<版本>`，磁盘上已经是别的版本时回 409 和最新的工程，由界面合并后重存；不带 `base` 就直接写。别处 3 秒内写回一份完全不含界面刚存改动的内容，按“它读的是旧文件”处理，界面的改动会补回去（`src/utils/projectSaver.ts` 的 `baseOf`）
- 素材：`GET /api/media`、`GET /api/media/versions`、`POST /api/media/import`、`GET /api/frame|thumbnails|waveform`、`POST /api/proxy`、`GET /api/assets/status`、`POST /api/assets/prune`
- 编辑：`POST /api/ops/subtitles|silence|reframe`、`GET /api/ops/srt`
- 渲染自查：`GET /api/render/frame?t=&w=`、`GET /api/render/sheet?count=`
- 代码镜头：`GET /api/scenes/templates|state`、`POST /api/scenes/add|update|render`
- 录屏：`GET /api/record/support|windows|thumb|state`、`POST /api/record/start|pause|stop|upload`
- 导出：`POST /api/export`（202 + `jobId`，已有任务时 409）、`GET /api/export/status`、`GET|DELETE /api/export/:id`、`POST /api/export/cancel`、`POST /api/export/:id/cancel`、`GET /api/capcut/targets`、`POST /api/capcut/export`
- 粗剪：`GET /api/rough/state`、`POST /api/rough/setup|pick|start|resume|cancel|forget`
- JsonSound：`GET /api/jsonsound/list|sheet`、`POST /api/jsonsound/import|send|open`
- 其他：`GET /api/agents`、`POST /api/agents/setup`、`POST /api/reveal`

### 构建与测试

```sh
npm ci
npm run dev                  # Vite :5173 + 服务 :4173
npm run build:all            # dist/ 与 dist-server/{index,cli}.mjs
npm run typecheck
npm test                     # node --test tests/*.test.ts（直接跑 TS 要 Node 22.18+）
node --experimental-strip-types cli/index.ts <命令>   # 不构建直接跑 CLI
powershell -ExecutionPolicy Bypass -File app/build-app.ps1     # Windows：桌面壳
powershell -ExecutionPolicy Bypass -File recorder/build.ps1    # Windows：app/JsonCutRec.exe
```

### 注意事项

- **类型剥离**：`server/`、`cli/`、以及被它们引用的 `src/` 文件会被 Node 直接运行。禁用 `enum`、`namespace`、构造函数参数属性、`import =`；类型导入写 `import type`；相对导入带 `.ts` 后缀。
- `bin/jsoncut.mjs` 与 `JsonCut.exe` 跑的是 `dist-server/`：改了 `server/` 或 `cli/` 要 `npm run build:server` 才生效。
- **本机访问守卫**：服务只监听 127.0.0.1，并校验 `Host`、`Origin`（必须同端口）、`Sec-Fetch-Site`（`/ws` 同样）。新接口不要绕过它；用脚本请求时 Host 必须是本机名，带代理的环境记得对本机不走代理。
- **工程可能写坏**：AI 会直接改文件。片段、素材上新增必填或会参与计算的字段时，在 `load-project.ts` 里补默认值，在 `validate.ts` 里报出来；界面最外层还有 `CrashGuard` 兜底。
- 写工程文件用 `writeFileAtomic`，避免监听方读到半截 JSON。CLI 命令写文件走 `cli/project-file.ts` 的 `writeFile` / `saveProject`，`batch` 才能攒到最后一次写；新编辑命令要支持成批时在 `cli/commands/batch.ts` 的 `OPS` 登记。界面改工程只走 `useProjectSync`，不要另写保存：AI 可能正在改同一个文件。
- **`app/` 里的 exe 是编译好放进仓库的**：改了 `app/JsonCut.cs` 或 `recorder/JsonCutRec.cs` 要重新编译并一起提交，否则测试和打包会报「对不上」。
- **FFmpeg 可能很旧**（Windows 附带版本约 2018 年）：不用 `xfade`、`amix normalize`、`-fps_mode` 这类新特性，用前先确认版本。
- **预览与导出要一致**：字幕样式与动画两边共用 `src/utils/`；关键帧（和 motion）取值只在 `src/utils/keyframes.ts`，成片用 `server/keyframe-expr.ts` 把同一公式写成 FFmpeg 表达式，改一边必须改另一边；蒙版两边都从 `src/utils/mask.ts` 的 `maskGeometry` 来；淡入淡出只在 `fades.ts`；转场的公式在 `PreviewCanvas.tsx` 和 `server/ffmpeg.ts` 各有一份，同理。单帧、联系表与成片走同一个 `buildComposition`。
- **剪映 / CapCut 草稿**：定位是「看和微调」，精修交给剪映，所以片段上新增任何属性都要考虑怎么带进草稿，带不过去的写进导出结果的 `notes`。格式没有官方文档，改之前先看 `docs/capcut-draft.md`；拿不准的写法用 `scripts/capcut-lab/` 在 CapCut 里量，不要硬猜。
- **字幕回退**：没有可用浏览器时改用 FFmpeg `drawtext`，圆角、对齐等与预览有差异。
- **代码镜头不可信**：打开工程就会运行里面的 HTML，工程可能来自别人。页面只经 `scene-host.ts` 取文件（工程目录、HTML 所在目录，别处只放行图片、音视频与字体）；不要改回 `file://` 或给浏览器加放宽文件访问的参数。
- **代码镜头**：时间只由渲染器推进；`window.seek(t)` 会被多页并行、跳帧调用，必须是纯函数。渲染行为变化时递增 `ENGINE_VERSION` 让缓存失效。
- **录屏器**（`recorder/JsonCutRec.cs`）：画面和声音都按同一个 `RecClock` 定位，暂停时它停走，不要另起计时。窗口画面优先用 Graphics Capture（C# 5 没有 WinRT 投影，按函数表序号调用，改动前先对照官方接口定义），失败退回 PrintWindow、屏幕拷贝；抓图和写管道在两个线程，抓图循环里不要做慢操作。悬浮球不能抢焦点（`WS_EX_NOACTIVATE`），也不能被录进去。开录要先收起 JsonCut、再切到被录窗口。必须能用系统自带的 C# 5 编译器编译。
- **录屏器收音**：声音按时间戳落位都在 `AudioSource.Place`。声卡采样钟和电脑的总有偏差，靠把一段拉长或缩短一个采样慢慢追，不要改回差多了再跳（会「咔」）；麦克风断开的地方要渐出渐入，系统声音必须原样。改动后跑 `tests/recorder-audio.test.ts`（用假声卡跑原样代码，只在 Windows 上跑）。云端虚拟声卡自己会给出 1–2 毫秒的碎片，`record-win-smoke.mjs` 用另一路独立录音区分是谁造成的；录没录进麦克风看提示音的能量，不要改回比长短。
- **预览跟时钟**：播放中误差在 0.2 秒内只微调倍速（`planForwardSync`），不要改回重设 `currentTime`，会看到画面回跳。改动后跑 `node scripts/ci/preview-smoke.mjs`。
- **Web Audio**：每个媒体元素只能 `createMediaElementSource` 一次；素材须走同源 `/api/media` 且带 CORS 头，否则静音输出。
- **Windows 取消 FFmpeg**：`taskkill` 后输出文件句柄要到进程 `close` 才释放，清理半成品要等它并对 `EBUSY`/`EPERM` 重试。
- **粗剪引擎**：只通过 `<输出>/.nightcut/run.json` 说话，命令行、MCP、窗口都读它，不要另开通道；要问 AI 的地方一律走 `llm.py` 的 `ask()`，不写死哪一家。原素材只读。改了 `rough/` 就跑 `python -m unittest discover tests`（在 `rough/` 里，用装了 `requirements.txt` 的 Python）。
- 测试和手动试跑用 `JSONCUT_DATA_DIR` 指向临时目录；涉及用户主目录的一律用临时目录。
- 不写死本机绝对路径。

### 数据位置与环境变量

- 数据目录（Windows `%LOCALAPPDATA%\JsonCut`，macOS `~/Library/Application Support/JsonCut`，Linux `~/.local/share/JsonCut`）：`recent.json`、`server.json`、`server.log`、`recording.json`、`recording/`、`rough/`（粗剪的 Python 环境和语音模型）、`proxy-cache/`、`thumb-cache/`、`webview-cache/`、`window.txt`。
- 工程目录里：`.jsoncut/scenes/`（镜头产物）、`.jsoncut/preview/`（自查图片）、`recordings/`、`exports/`。
- 环境变量：`JSONCUT_DATA_DIR`、`JSONCUT_PROJECT`、`JSONCUT_BROWSER`、`JSONCUT_NO_WINDOW=1`、`JSONCUT_SCENE_WORKERS`、`JSONCUT_ROUGH_PYTHON`（用自己备好的 Python 跑粗剪）、`FFMPEG_PATH`、`JSONSOUND_EXE` / `JSONSOUND_DIR` / `JSONSOUND_APP_DIR`。
