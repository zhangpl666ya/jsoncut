# JsonCut `project.json` 协议规范 (v1.0)

本文档供外部 AI（AGY / Claude Code / Cursor 等）直接阅读。
直接修改本地 `project.json` 并保存，JsonCut 浏览器界面会在 100ms 内自动热更新预览，并高亮发生变化的片段。

## 顶层结构

```json
{
  "version": "1.0",
  "meta": {
    "title": "视频标题",
    "width": 1280,
    "height": 720,
    "fps": 30,
    "background": "#FFFFFF"
  },
  "assets": {
    "asset_id": {
      "type": "video | audio | image",
      "src": "./media/example.mp4",
      "duration": 10.0
    }
  },
  "tracks": [ ... ],
  "annotations": [ ... ]
}
```

## 轨道与片段 (`tracks` / `clips`)

- `tracks` 支持三种 `type`：`"video"`、`"text"`、`"audio"`。
- 坐标规范：**画布中心为 `(0, 0)`**，单位为工程分辨率像素（例如 1280×720 画布中，字幕通常放在 `x: 0, y: 220`）。
- 时间规范：所有 `start`、`duration`、`trimStart`、`fadeIn`、`fadeOut` 单位均为**秒（number）**。

### 视频片段 (`type: "video"`)
```json
{
  "id": "clip_01",
  "name": "开场镜头",
  "assetId": "scene_intro",
  "start": 0,
  "duration": 4.2,
  "trimStart": 0.2,
  "speed": 1.0,
  "volume": 0.8,
  "fadeIn": 0.3,
  "fadeOut": 0.3,
  "transform": { "x": 0, "y": 0, "scale": 1, "rotation": 0, "opacity": 1 },
  "ffmpegFilter": ""
}
```
> 提示：写入 `ffmpegFilter`（如 `eq=contrast=1.15:saturation=1.2`、`gblur=sigma=4`）或非 `1.0` 倍速 `speed` 时，JsonCut 后台会自动按参数 Hash 单独渲染该片段代理缓存，实现实时预览所见即所得；导出 MP4 或导出到 CapCut 草稿时也会自动保留效果。

### 字幕片段 (`type: "text"`)
```json
{
  "id": "txt_01",
  "name": "主标题",
  "text": "要显示的字幕内容（支持 \\n 换行）",
  "start": 0.4,
  "duration": 3.4,
  "transform": { "x": 0, "y": 220, "scale": 1, "opacity": 1 },
  "style": {
    "fontSize": 44,
    "fontWeight": 600,
    "color": "#111827",
    "backgroundColor": "rgba(255,255,255,0.88)",
    "strokeColor": "#000000",
    "strokeWidth": 0,
    "padding": 16,
    "borderRadius": 12,
    "align": "center"
  }
}
```

### 音频片段 (`type: "audio"`)
```json
{
  "id": "bgm_01",
  "name": "背景音乐",
  "assetId": "ambient_bgm",
  "start": 0,
  "duration": 8.7,
  "trimStart": 0,
  "volume": 0.5,
  "fadeIn": 0.5,
  "fadeOut": 1.0
}
```

## 节拍 / 卡点关联（与 `JsonSound` 联动，零膨胀）

从桌面 **`JsonSound`** 导入带 `.谱.json` 的音频时，不会往 `project.json` 塞入几百行原始卡点，而是只在对应音频 `assets` 里写一行 `sheetSrc`：
```json
"jsonsound_5obx": {
  "type": "audio",
  "src": "C:\\Users\\39173\\Downloads\\After Hours - The Weeknd.mp3",
  "duration": 361.06,
  "sheetSrc": "C:\\Users\\39173\\Downloads\\After Hours - The Weeknd.谱.json"
}
```
JsonCut 会按音频片段的 `start / trimStart / duration` 动态映射蓝色节拍刻度并支持磁吸对齐；拖动、裁切、按 `S` 切断时卡点会自动跟随。如需手写自定义标记，仍可使用可选的 `markers: [{ "time": 1.24, "label": "高潮" }]`。

## 人机协作批注 (`annotations`)

用户在 JsonCut 界面（时间轴或**预览画面直接点选锚点**）留下的修改意见会写入 `annotations`：
```json
{
  "id": "pin_a1b2",
  "time": 4.2,
  "clipId": "clip_detail",
  "x": 180,
  "y": -140,
  "text": "右上角这个字幕太靠边了，往里收 40px",
  "resolved": false
}
```
> 坐标 `(x, y)` 同样采用**画布中心原点**。当用户让你“处理 `project.json` 里的批注”时，请逐条解决 `resolved: false` 的条目，并在完成后将其改为 `resolved: true`。JsonCut 会自动弹出改动摘要浮窗供用户验收或一键回滚。

## 交付铁律：AI 必须主动导入并在 JsonCut 中打开工程（供主人直接审片）

**严禁只把视频文件或 `project.json` 路径留在硬盘上让主人自己找！** 每当 AI 新建工程、生成/替换视频素材，或完成一轮剪辑交付前，**必须主动完成以下三步**：

1. **写入标准 `project.json`**：将所有视频片段（或整段成片 MP4）、字幕与配乐（含 `sheetSrc` / `scoreSrc` 关联 JsonSound）完整写入工程的 `project.json`。
2. **置顶登记到 JsonCut 最近项目列表**：把该 `project.json` 的绝对路径写入 `%LOCALAPPDATA%\JsonCut\recent.json` 数组首位（`{"path": "<绝对路径>", "updatedAt": <毫秒时间戳>}`），确保主人在 JsonCut 顶部项目中心一眼可见。
3. **主动拉起或切换 JsonCut 窗口加载该工程**：
   - 若 JsonCut 未打开（或新建了独立工程）：直接执行命令行启动加载：
     ```powershell
     Start-Process -FilePath "C:\Users\39173\Desktop\jsoncut\app\JsonCut.exe" -ArgumentList '"<project.json绝对路径>"'
     ```
   - 若 JsonCut 服务已在运行且已知端口，也可调用 `POST http://127.0.0.1:<port>/api/project/open`（Body：`{"path": "<project.json绝对路径>"}`）无缝热切。
   - 若只是修改了当前已打开工程的 `project.json`，保存即可在 100ms 内自动热更新预览，无需重复启动新窗口。
