# JsonCut — AI Agent 使用与开发总览 (`AGENTS.md`)

> 本文档面向外部 AI Agent（Antigravity / Claude Code / Cursor 等），用于**无需通读整个仓库**即可准确使用 JsonCut 进行剪辑交付，或直接参与功能开发与体验优化。
> 如需查看 `project.json` 精简协议示例，可辅读 [SPEC.md](./SPEC.md)；联动音频工具请见 `C:\Users\39173\Desktop\JsonSound\AGENTS.md`。

---

## 一、底层架构速览（3 层结构）

JsonCut 是本地优先的 **JSON 驱动可视化剪辑器**（核心理念：AI 写 `project.json`，人类在 GUI 审片/微调/留批注）。

```
┌──────────────────────────────────────────────────────────────────────┐
│ 1. 桌面壳 app/JsonCut.exe (C# WinForms + Edge WebView2, app/JsonCut.cs)│
│    - 启动时以 --port 0 拉起 node dist-server/index.mjs                 │
│    - 等待 stdout 输出 JSONCUT_READY http://127.0.0.1:<port> 后导航     │
│    - 通过 postMessage 处理原生态选文件/拖拽/窗口最大化最小化            │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ HTTP REST + WebSocket (/ws)
┌───────────────────────────────▼──────────────────────────────────────┐
│ 2. 前端 SPA (src/, React 19 + TS + Vite 6 + Tailwind v4)             │
│    - usePlaybackClock.ts: ref + 订阅时钟（0 React 帧重渲染）、±10s   │
│      窗口化挂载、Web Audio GainNode (100%–150%)、<30ms A/V 同步阈值  │
│    - useProjectSync.ts: 双向同步、180ms 保存防抖、AI diff、异步导出  │
│    - PreviewCanvas.tsx: 窗口化媒体层、DOM 直驱时间码与进度、画面批注 │
│    - Timeline.tsx: 多轨时间轴、DOM 直驱播放头、波形/缩略图、节拍磁吸 │
│    - Inspector.tsx: 属性面板、批注列表、一键复制批注 Markdown           │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ fs.watch + FFmpeg CLI
┌───────────────────────────────▼──────────────────────────────────────┐
│ 3. 本地桥接服务 (server/ → dist-server/index.mjs, Node ESM + ws)      │
│    - index.ts: HTTP/WS 服务、异步导出路由、project.json/素材目录监听 │
│    - export-manager.ts: 内存 ExportJob 管理、409 并发守卫与任务取消  │
│    - ffmpeg.ts: 可取消 FFmpeg（AbortSignal + taskkill）、三档导出    │
│    - aisound.ts & jsonsound-export.ts: 与 JsonSound 双向联动           │
│    - capcut.ts: 导出 CapCut / 剪映 (JianyingPro) 草稿                  │
└──────────────────────────────────────────────────────────────────────┘
```

### 本地数据与缓存位置 (`%LOCALAPPDATA%\JsonCut\`)
- `recent.json`：最近打开项目列表（最多 30 条，`{ path, updatedAt }`）
- `window.txt`：窗口位置与最大化状态
- `proxy-cache/<md5>.mp4`：带 `ffmpegFilter` 或非 `1.0` 倍速片段的代理缓存
- `thumb-cache/<md5>/`：时间轴缩略图缓存
- `webview-cache/`：WebView2 缓存目录

---

## 二、AI 使用与交付指南（执行剪辑任务时）

### 1. `project.json` 核心协议速查
- **坐标原点**：画布中心为 `(0, 0)`，单位为工程像素（1280×720 下常见底部字幕 `x: 0, y: 220`）。
- **时间单位**：全部为**秒**（`start`, `duration`, `trimStart`, `fadeIn`, `fadeOut`）。
- **轨道类型**：`tracks[].type` 支持 `"video"` | `"audio"` | `"text"`。
- **关键片段字段**：
  - 视频：`assetId`, `start`, `duration`, `trimStart`, `speed`(0.25–4.0), `volume`(0–1.5), `fadeIn`, `fadeOut`, `transform` (`x/y/scale/rotation/opacity`), `ffmpegFilter`, `transitionIn` (`none|dissolve|flash|fadeblack`), `motion` (`from/to` 的 `scale/x/y`, `easing`)。
  - 字幕：`text`, `start`, `duration`, `transform`, `style` (`fontFamily/fontSize/fontWeight/color/backgroundColor/strokeColor/strokeWidth/padding/borderRadius/align`)。
  - 音频：`assetId`, `start`, `duration`, `trimStart`, `volume`, `fadeIn`, `fadeOut`。
- **与 JsonSound 联动（零膨胀）**：
  - 在 `assets.<id>` 中写入 `sheetSrc`（指向 `.谱.json` 或 `编曲.json`）和/或 `scoreSrc`（指向 `编曲.json`）。
  - 不要把几百个原始节拍硬编码进 `project.json`；JsonCut 会按音频片段的 `start/trimStart/duration` 动态映射蓝色节拍线并支持磁吸。
  - 反向送去配乐：调用 `POST /api/jsonsound/send`，自动导出 720p 无声参考视频 + `动作点.json` + 初始 `编曲.json` 并登记进 JsonSound。
- **处理人类批注 (`annotations`)**：
  - 字段：`{ id, time, endTime?, clipId?, x?, y?, text, resolved? }`。
  - 处理完某条批注后，务必把 `resolved` 改为 `true`；保存后 UI 会自动弹出改动摘要并支持一键回滚。

### 2. 交付铁律（严禁只把路径扔在硬盘上）
1. **写好 `project.json`**（素材、字幕、配乐及 `sheetSrc`/`scoreSrc` 完整）。
2. **置顶写入 `%LOCALAPPDATA%\JsonCut\recent.json`** 数组首位：`{"path": "<project.json绝对路径>", "updatedAt": <毫秒时间戳>}`。
3. **主动打开或热切窗口**：
   - 未运行或新工程：`Start-Process -FilePath "C:\Users\39173\Desktop\jsoncut\app\JsonCut.exe" -ArgumentList '"<project.json绝对路径>"'`
   - 已知运行中端口：`POST http://127.0.0.1:<port>/api/project/open`，Body `{"path": "<project.json绝对路径>"}`
   - 仅修改当前已打开工程：直接保存 `project.json`，90–100ms 自动热更新。

### 3. 当前已知坑点（AI 写谱/剪辑与开发时注意避让）
- **Stage 2 (P1) 已落地能力**：
  - 预览音量已通过 Web Audio `GainNode` 支持 **100%–150%**（`0.0–1.5`），并与 MP4 导出对齐。
  - 播放引擎已重构为 `ref` + 订阅时钟（`usePlaybackClock.ts`，60fps 播放零 React 整树重渲染）、**±10s 窗口化媒体挂载**（`isClipInMountWindow`）与 **`< 30ms`（`28ms`）A/V 纠偏阈值**。
  - MP4 导出已升级为**异步可取消架构**（`POST /api/export` 立即返回 HTTP `202` + `jobId`，通过 WS `export:progress` 推送 `preparing` → `rendering` → `finalizing` → `done`/`cancelled`）。
- **Stage 3 (P2) 已落地能力**：
  - **高频剪辑控件**：顶栏「工程设置」弹窗（`ProjectSettingsModal.tsx`，实时改 `title/width/height/fps/background` 并支持撤销）、片段复制粘贴（`Ctrl+C` / `Ctrl+V`，非文本焦点生效，通过 `resolveNonOverlappingStart` 自动防重叠并支持撤销）、完整字幕样式面板（`backgroundColor`、`padding`、`borderRadius`、`align`、`fontWeight`、`rotation`）。
  - **一键跳转 JsonSound**：`POST /api/jsonsound/open`（Body `{ path }`）支持环境变量 `JSONSOUND_EXE` / `JSONSOUND_DIR` 与同级目录自动探测，单实例 CLI 拉起 `JsonSound.exe "<absPath>"`；属性面板对带 `scoreSrc` / `sheetSrc` 的音频片段提供「在 JsonSound 中打开编曲」按钮。
  - **发版就绪解耦**：已清除 `server/ffmpeg.ts`、`server/aisound.ts` 与 `app/build-app.ps1` 中的本机绝对硬编码路径（改为环境变量 + 同级相对路径自动探测），并移除 `index.html` 的外部 Google Fonts `<link>`，改用纯离线 Windows CJK + 系统无衬线/等宽字体栈。
- **剩余与新增坑点**：
  - **字幕导出边界**：字幕 `borderRadius` / `align` / `fontWeight` / `rotation` 在预览均已生效，但 **FFmpeg `drawtext` 仍不支持圆角、高级对齐与单字框旋转**（长字幕已自动按画布宽度折行，视频/图片 `rotation` 与多轨 `amix` 音量衰减均已修复）。
  - **Web Audio 单次绑定与同源 CORS 约束**：每个 `<video>` / `<audio>` DOM 实例只能调用一次 `ctx.createMediaElementSource(el)`（已在 `PreviewCanvas.tsx` 中用 `WeakMap` 追踪并在 ±10s 窗口卸载时通过 React 19 ref cleanup 断开）；音频路由依赖同源 `/api/media?src=...` 且服务端必须返回 `Access-Control-Allow-Origin: *`，否则 Web Audio 节点会静默输出。
  - **异步导出并发与 Windows 文件句柄释放**：同一时间仅允许一个活动 MP4 导出任务，并发调用 `POST /api/export` 会返回 **HTTP `409 Conflict`**（前端会抓取 `GET /api/export/status` 并接管当前任务）；在 Windows 上通过 `taskkill /T /F /PID` 取消 FFmpeg 后，`outputPath` 文件句柄会短暂被占用直到进程 `'close'` 事件触发，因此残留半成品清理必须等待 `runFfmpeg` `'close'` 落地（配合 `EBUSY`/`EPERM` 重试）。

---

## 三、开发与维护指南（改造代码时）

### 1. 核心文件地图
| 路径 | 职责 |
|---|---|
| `src/types.ts` | `ProjectData` / `Track` / `Clip` / `Annotation` / `ExportJobState` 全部 TS 类型定义 |
| `src/App.tsx` | 顶层低频状态、rAF 驱动 `clock.setTime()`、全局快捷键（含 `Ctrl+C`/`Ctrl+V` 复制粘贴）、Native IPC 桥接 |
| `src/utils/timeline.ts` | 时间轴防重叠放置（`resolveNonOverlappingStart`）与片段复制粘贴纯函数 |
| `src/hooks/usePlaybackClock.ts` | `ref`+订阅播放时钟、±10s 挂载窗口判断、Web Audio 增益与 `28ms` A/V 纠偏纯函数 |
| `src/hooks/useProjectSync.ts` | HTTP/WS 同步、180ms 保存防抖、50 步撤销栈、`computeAiDiff`、异步导出状态与轮询兜底 |
| `src/components/PreviewCanvas.tsx` | 边界键控渲染、DOM 直驱时间码/转场、±10s 窗口挂载、Web Audio `GainNode` (100%–150%)、`28ms` A/V 同步 |
| `src/components/Timeline.tsx` | 轨道/片段交互、DOM 直驱播放头与自动翻页、磁吸对齐、波形与缩略图、JsonSound 节拍映射 |
| `src/components/Inspector.tsx` | 片段属性编辑（含完整字幕样式与旋转）、一键跳 JsonSound、滤镜/动效/转场、批注列表与 Markdown 导出 |
| `src/components/ProjectSettingsModal.tsx` | 工程设置弹窗（实时修改标题/分辨率/FPS/背景并支持撤销） |
| `src/components/TopBar.tsx` | 项目切换、工程设置入口、JsonSound 导入/发送、MP4 实时阶段进度条与一键取消、CapCut 导出触发 |
| `server/index.ts` | HTTP REST + `/ws` 服务、异步导出接口、`project.json` 与媒体目录监听 |
| `server/export-manager.ts` | 内存 `ExportJob` 状态机、WS `export:progress` 广播、`409 Conflict` 并发守卫与取消 |
| `server/ffmpeg.ts` | 环境变量/同级路径解析 FFmpeg、可取消 `runFfmpeg`/`probeHasAudio` (`AbortSignal` + `taskkill`)、代理缓存、MP4 导出 |
| `server/aisound.ts` | 读取 JsonSound 最近列表、解析 `.谱.json` 与 `编曲.json` 节拍点、解析并单实例拉起 `JsonSound.exe` |
| `server/jsonsound-export.ts` | 导出无声参考视频 + `动作点.json` + 初始 `编曲.json` |
| `server/capcut.ts` | 检测并生成 CapCut / 剪映草稿 (`draft_content.json`) |
| `tests/playback.test.ts` | Node `--test` 无声单测：时钟订阅隔离、±10s 窗口、`GainNode` 150%、`<30ms` A/V 纠偏、复制粘贴与路径解析 |
| `tests/export.test.ts` | Node `--test` 无声集成测（`anullsrc`+`color`）：异步 `202`、`409` 并发、WS 阶段、取消清理与 `/api/jsonsound/open` 校验 |
| `app/JsonCut.cs` | C# WinForms + WebView2 桌面壳源码 |
| `app/build-app.ps1` | 一键打包脚本（构建前后端 + 环境变量/同级探测拷贝 WebView2 DLL + 编译 `app/JsonCut.exe`） |

### 2. 主要 HTTP / WS 接口
- `WS /ws`：推送 `project:external-update`、`media:updated`、`export:progress`（`preparing` → `rendering` → `finalizing` → `done`/`cancelled`/`error`）
- 项目：`GET /api/health`、`GET/PUT /api/project`、`POST /api/project/open`、`POST /api/project/create`、`GET /api/projects/recent`
- 素材：`GET /api/media?src=`、`POST /api/media/import`、`GET /api/frame`、`GET /api/thumbnails`、`GET /api/waveform`、`POST /api/proxy`、`GET /api/assets/status`、`POST /api/assets/prune`
- 联动与导出：`GET /api/jsonsound/list`、`POST /api/jsonsound/import`、`GET /api/jsonsound/sheet`、`POST /api/jsonsound/send`、`POST /api/jsonsound/open`、`GET /api/capcut/targets`、`POST /api/capcut/export`、异步导出（`POST /api/export` 返回 `202` `jobId` / `409` 并发冲突、`GET /api/export/status`、`GET /api/export/:id`、`POST /api/export/cancel`、`POST /api/export/:id/cancel`、`DELETE /api/export/:id`）

### 3. 常用开发与打包命令
```powershell
# 开发模式（Vite :5173 + Node Server :4173）
npm run dev

# 分别/同时构建前端与服务端 bundle
npm run build
npm run build:server
npm run build:all

# 无声自动化测试（Node 24 原生 TS 测试运行器）
node --test "C:\Users\39173\Desktop\jsoncut\tests\playback.test.ts" "C:\Users\39173\Desktop\jsoncut\tests\export.test.ts"

# 完整重编桌面端（前后端 + app/JsonCut.exe）
powershell -ExecutionPolicy Bypass -File "C:\Users\39173\Desktop\jsoncut\app\build-app.ps1"
```

### 4. 修改代码时的注意事项
- 改了 `server/` 后必须跑 `npm run build:server`（或 `build-app.ps1`），因为 `JsonCut.exe` 运行的是 `dist-server/index.mjs` 而非 `server/index.ts`。
- 改了 `app/JsonCut.cs` 后跑 `app/build-app.ps1` 重新编译 `app/JsonCut.exe`。
- 常用环境变量：`FFMPEG_PATH`（覆盖 FFmpeg 路径）、`JSONSOUND_EXE` / `JSONSOUND_DIR` / `JSONSOUND_APP_DIR`（覆盖 JsonSound 可执行文件与 WebView2 DLL 目录；未设置时自动探测同级 `../JsonSound/`）。
