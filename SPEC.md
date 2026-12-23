# JsonCut `project.json` 协议规范 (v1.0)

字段的完整参考。怎么干活看 `jsoncut guide`，类型定义以 `src/types.ts` 为准。

直接改工程文件并保存即可：正打开它的 JsonCut 窗口约 0.1 秒后热更新，并高亮变化的片段。

## 通用约定

- 时间一律为**秒**（数字）。
- 坐标以**画布中心为 (0, 0)**，x 向右、y 向下，单位是工程分辨率像素。
- 素材路径相对工程文件所在目录，也可以写绝对路径。相对路径更便于整个目录搬走。
- id 在整个工程内唯一。

## 顶层结构

```json
{
  "version": "1.0",
  "meta": { "title": "标题", "width": 1920, "height": 1080, "fps": 30, "background": "#000000" },
  "assets": {},
  "tracks": [],
  "annotations": [],
  "markers": []
}
```

`markers` 可省略，其余必填。

## 素材 `assets.<id>`

| 字段 | 说明 |
|---|---|
| `type` | `video` \| `audio` \| `image` |
| `src` | 文件路径 |
| `duration` / `width` / `height` | 素材本身的时长与尺寸，可省略 |
| `sheetSrc` / `scoreSrc` | JsonSound 的 `.谱.json` / `编曲.json`，见下文 |
| `scene` | 代码镜头，见下 |

### 代码镜头 `asset.scene`

```json
"title": {
  "type": "video",
  "src": "./.jsoncut/scenes/title.mp4",
  "duration": 4,
  "scene": { "src": "./scenes/title.html", "duration": 4, "props": { "title": "发布日" } }
}
```

| 字段 | 说明 |
|---|---|
| `scene.src` | HTML 路径，或内置模板 `template:<name>` |
| `scene.duration` | 渲染时长（秒） |
| `scene.fps` / `width` / `height` | 缺省取 `meta` |
| `scene.props` | 页面里读 `window.JSONCUT.props` |

`asset.type` 固定为 `video`，`asset.src` 固定指向渲染产物 `./.jsoncut/scenes/<assetId>.mp4`。

## 轨道 `tracks[]`

```json
{ "id": "v1", "type": "video", "name": "主视频轨", "muted": false, "hidden": false, "locked": false, "clips": [] }
```

- `type`：`video`（视频与图片）、`text`（字幕）、`audio`。
- 多条视频轨按数组顺序叠放，**后面的盖住前面的**；字幕在所有画面之上。
- `hidden` 不显示也不导出，`muted` 静音。
- 同一轨道内的片段不要重叠。

## 片段 `clips[]`

通用：`id`、`name?`、`start`、`duration`。

| 字段 | 适用 | 说明 |
|---|---|---|
| `assetId` | 视频、音频 | 指向 `assets` |
| `trimStart` | 视频、音频 | 从素材第几秒开始取，默认 0 |
| `speed` | 视频 | 0.25–4，默认 1 |
| `volume` | 视频、音频 | 0–1.5，默认 1 |
| `fadeIn` / `fadeOut` | 视频、音频 | 淡入淡出秒数 |
| `transform` | 视频、字幕 | `{ x, y, scale, rotation?, opacity? }`；视频 `scale: 1` 表示完整放进画布，`rotation` 为角度 |
| `ffmpegFilter` | 视频 | FFmpeg 滤镜串 |
| `transitionIn` | 视频 | `{ type, duration }` |
| `keyframes` | 全部 | 关键帧动画 |
| `mask` | 视频 | 蒙版，只露出画面的一部分 |
| `motion` | 视频 | 整段推拉摇移的简写 |
| `text` | 字幕 | 内容，`\n` 换行 |
| `style` | 字幕 | 见下 |
| `animation` | 字幕 | 入场 / 出场动画 |

### `transitionIn`

`type`：`none` | `dissolve`（淡入叠化）| `flash`（白闪）| `fadeblack`（从黑场出现）。写了 `dissolve` 或 `fadeblack` 时取代 `fadeIn` 的画面效果。

### `motion`

```json
"motion": { "from": { "scale": 1 }, "to": { "scale": 1.12, "x": -40 }, "easing": "easeInOut" }
```

- 在整个片段时长内从 `from` 过渡到 `to`。`easing`：`easeInOut`（默认）| `linear`。
- `scale` 是绝对值，省略时用 `transform.scale`。
- `x` / `y` 是**叠加在** `transform` 上的偏移。`to` 里省略的值沿用 `from`。

### `keyframes`

```json
"keyframes": {
  "scale": [{ "t": 0, "v": 1 }, { "t": 1.2, "v": 1.6 }, { "t": 3, "v": 1.6 }, { "t": 3.6, "v": 1, "ease": "linear" }],
  "x": [{ "t": 0, "v": 0 }, { "t": 1.2, "v": -300 }]
}
```

- 可加关键帧的参数：`x`、`y`、`scale`、`rotation`、`opacity`（视频、图片、字幕），`volume`（视频、音频），`maskX`、`maskY`、`maskWidth`、`maskHeight`、`maskRotation`、`maskFeather`（带蒙版的视频、图片）。取值含义与 `transform`、`volume`、`mask` 里的同名项相同。
- `t` 是**从片段开头算起**的秒数，不是时间线时间。第一个之前、最后一个之后保持不变。
- `ease` 写在后一个关键帧上，表示从上一个点怎么走到这里：`easeInOut`（默认）| `linear` | `hold`（到点直接跳变）。
- 某个参数有了关键帧，`transform` / `volume` / `motion` / `mask` 里的同名值就不再起作用。
- 切开片段会在边界外各留一个关键帧（`t` 为负或超过时长），用来保持画面连续，不用清理。
- 命令行简写：`jsoncut set <id> keyframes.scale="0:1 1.2:1.6 3:1.6 3.6:1:linear"`。

### `mask`

```json
"mask": { "type": "circle", "x": 0, "y": -40, "width": 600, "height": 600, "feather": 60 }
```

- `type`：`linear`（一条线，不转时留上方）| `mirror`（两条平行线，留中间）| `circle`（圆或椭圆）| `rect`（矩形）。
- `x` / `y`：蒙版中心。原点是**片段自己的画面中心**，单位是画面 100% 大小时的工程像素；画面移动、缩放、旋转时蒙版跟着走。
- `width` / `height`：圆形和矩形的宽高；`mirror` 只看 `height`（两条线的间距）；`linear` 都不看。
- `rotation`（角度，顺时针）、`feather`（边缘过渡的宽度，像素）、`radius`（矩形圆角）、`invert`（`true` = 只留外面），都可省略。
- 每个片段一个蒙版，只能加在视频和图片上。
- 命令行：`jsoncut set <id> mask.type=circle mask.feather=60`（宽高省略时按画面大小给），`mask=null` 去掉。

### `ffmpegFilter`

例：`eq=contrast=1.15:saturation=1.2`、`gblur=sigma=4`、`hue=s=0`。用常见的老滤镜即可，新版才有的滤镜在部分机器上不可用。带滤镜或非 1 倍速的片段会在后台渲一份代理用于预览。

### `style`

`fontFamily`、`fontSize`、`fontWeight`、`color`、`backgroundColor`、`strokeColor`、`strokeWidth`、`padding`、`borderRadius`、`align`（`left` | `center` | `right`）。颜色用 CSS 写法。

### `animation`

```json
"animation": { "in": "rise", "out": "fade", "duration": 0.35 }
```

`in` / `out`：`none`、`fade`、`rise`（从下方升起）、`drop`（从上方落下）、`slide-left`（向左滑入）、`slide-right`（向右滑入）、`pop`（放大弹入）。出场是同名动画的倒放。`duration` 是单侧时长，默认 0.35。

## 节拍与卡点（JsonSound）

音频素材写 `sheetSrc` 或 `scoreSrc` 即可，不要把原始节拍抄进工程：

```json
"bgm": { "type": "audio", "src": "./media/bgm.mp3", "duration": 120, "sheetSrc": "./media/bgm.谱.json" }
```

节拍线按片段的 `start` / `trimStart` / `duration` 动态映射，支持磁吸。手写标记用顶层 `markers`：`{ "time": 1.24, "label": "高潮", "kind": "hit" }`。

## 批注 `annotations[]`

用户在时间轴或画面上留下的修改意见。

```json
{ "id": "pin_a1b2", "time": 4.2, "clipId": "clip_detail", "x": 180, "y": -140, "text": "字幕太靠边，往里收 40px", "resolved": false }
```

可选 `endTime` 表示一个时间段。逐条处理 `resolved: false` 的项，改完置为 `true`；窗口会弹出改动摘要，用户可一键回滚。

## 交付

写完或改完工程后运行 `jsoncut open <工程.json 或视频文件>`，让用户在窗口里看到结果，不要只把路径告诉用户。
