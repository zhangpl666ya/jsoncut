# 剪映 / CapCut 草稿：字段怎么对应、哪些还原不了

代码在 `server/capcut.ts`（总装）、`draft-parts.ts`（关键帧、蒙版、转场）、`draft-text.ts`（字幕）。格式没有官方文档，下面的数都是在 **Windows、CapCut 8.1.1** 上量出来的：导出草稿 → 在 CapCut 里打开 → 导出 MP4 → 和 JsonCut 的成片逐帧比。

**没核对过的**：剪映专业版。它存在本机的草稿像是加密的，没有去破解；导出到剪映用的是同一套字段，蒙版和转场的编号来自社区整理。CapCut 升级后也要重新量一遍。

## 字段对应

时间单位是微秒，W、H 是画布宽高，坐标以画布中心为原点。

| JsonCut | 草稿 | 说明 |
|---|---|---|
| `start` `duration` | `target_timerange` | |
| `trimStart` `speed` | `source_timerange`、`speed`、`materials.speeds` | 素材用量 = 时长 × 倍速 |
| 关键帧 `t` | `common_keyframes[].keyframe_list[].time_offset` | **从素材开头数**：`trimStart + t × speed`。例：片段内 3.8 秒、入点 8 秒、1 倍速 → 11.8 秒 |
| `linear` / `easeInOut` / `hold` | `Line` / `FreeCurveInOut` / 紧挨着的两个点 | 手柄是三次贝塞尔的控制点，横向在三分之一处；整条线里只要有一段是曲线就全写曲线 |
| `x` `y` | `KFTypePositionX/Y`、`clip.transform` | x ÷ (W/2)，y ÷ (H/2) 再取反（草稿里朝上为正） |
| `scale` `rotation` | `KFTypeScaleX`、`KFTypeRotation` | 1 都是「完整放进画布」；都是顺时针 |
| 画面 `opacity` | `KFTypeAlpha`、`clip.alpha` | 淡入淡出乘进关键帧 |
| 字幕 `opacity` | `KFTypeGlobalAlpha`、素材的 `global_alpha` | **`clip.alpha` 和 `KFTypeAlpha` 对字幕不起作用**。有关键帧时关键帧盖过 `global_alpha`（写 0、0.5、1 画面都一样），所以那时写 1；没有关键帧时只能靠它 |
| `volume` | `volume`、`KFTypeVolume` | 准确 |
| `fadeIn` `fadeOut`（音频片段） | `materials.audio_fades` | 淡入加淡出超过片段时长时，CapCut 会漏掉淡出，改写成音量关键帧 |
| `fadeIn` `fadeOut`（视频自带的声音） | `KFTypeVolume` | **CapCut 会删掉挂在视频片段上的 `audio_fade`** |
| `mask` | `materials.common_mask`（新版读）、`materials.masks`（旧版读） | 位置、大小、旋转、羽化、圆角都能打关键帧（`KFTypeCommonMask…`） |
| `transitionIn: dissolve` | `materials.transitions`，挂在**前一个**片段上 | 前面没有紧挨着的片段时写成从透明出现 |
| `flash` / `fadeblack` | 盖在上面、渐渐消失的白 / 黑图片 | 黑底主轨上的 `fadeblack` 直接写成淡入 |
| `ffmpegFilter` | 先渲染进画面，存成代理素材 | 在剪映里不能再单独调 |
| 画布底色 | `materials.canvases`；空隙用同色图片填 | 黑底时关掉主轨吸附（`maintrack_adsorb: false`），空隙不会被吸掉 |
| 同轨重叠的片段 | 后一段放到上面一条新轨道 | 剪映的一条轨道里不能重叠 |

### 字幕

- 字号：`size` 只跟画布宽度走，`size × W ÷ 172.8` 等于字体 typo 升部与降部之和的像素高，**不是** CSS 的字号，所以每款字体的 `size` 不同。
- 令 `L = size × W ÷ 172.8`。底框宽 = 字宽 + 0.4L + 2L × `background_width`；高 = 首行升部 + 末行降部 + 行距 ×（行数 − 1）+ 0.4L + 2L × `background_height`。升部、降部取「字体标的」和「笔画实际伸到的」里较大的。
- 圆角 1 = 较短边的一半。描边画在字外，粗细到约 0.18 就不再变粗。
- 断行由 JsonCut 用浏览器量好后写死成换行。入场、出场动画写成关键帧。
- 颜色由 `server/color.ts` 解析，成片和草稿共用：`#000`、颜色名、`rgb()`、`hsl()` 都认。

## 还原不了的

标「提示」的会出现在导出结果的 `notes` 里。

| 内容 | 差在哪 | |
|---|---|---|
| 叠化 | CapCut 以剪接点为中心，早半个转场开始；不能超过较短片段的一半 | 提示 |
| 宽高差得多的蒙版加羽化 | CapCut 的羽化跟着宽高走，横竖不一样宽 | 提示 |
| 带底框的半透明字幕 | 文字和底框分别变淡，底框会从字下面透出来一点 | 提示 |
| 太粗的描边、没装的字体、表情 | 封顶、换字体、由剪映自己挑字体 | 提示 |
| 素材文件找不到、没有可用浏览器量字幕 | 跳过、按估算写 | 提示 |
| 音频片段的淡入淡出 | CapCut 用弯的曲线，JsonCut 是直线；平均响 1.2 dB，最多 3.3 dB。保留原生写法，方便在剪映里拖 | |
| 单声道素材 | CapCut 混成立体声，每边低 3 dB；整片都是单声道时会比 JsonCut 的成片轻 | |
| 循环播放的 GIF | 播到第三遍时会快一格 | |

代码镜头没渲完时会等它渲完再导出；渲染失败就不导出，并说明原因。

## 怎么重新量

```sh
node scripts/capcut-lab/make-projects.mjs <目录>        # 三种画幅的测试工程和素材
node scripts/capcut-lab/render-reference.mjs <目录>     # JsonCut 成片
# 导出成草稿，在 CapCut 里打开、导出 MP4（新草稿要重启 CapCut 才出现）
node scripts/capcut-lab/compare.mjs <reference.mp4> <capcut.mp4> <manifest.json> --out <目录>
```

用独立的测试工程，不要改用户的草稿。CapCut 连着导出两三次后可能一直停在「其它草稿导出中」，退出重开即可。

### 最近一次结果（2026-12-23，CapCut 8.1.1）

| 工程 | 合格的窗口 | 不合格的 |
|---|---|---|
| 16:9 | 39 / 41 | 叠化、音频淡入淡出（都是上面列的已知差别） |
| 9:16 | 39 / 41 | 同上 |
| 1:1 | 38 / 41 | 同上；另有「片段外的关键帧」报滞后 2.4 帧，逐帧错开比对后确认是测量误差，对齐时差别最小 |

画面时移的中位数都是 0 帧。
