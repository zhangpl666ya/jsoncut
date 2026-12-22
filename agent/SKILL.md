---
name: jsoncut
description: "做任何视频任务时使用：剪辑、用代码生成视频（code video）、录屏（screen recording）、字幕（captions / subtitles）、配乐、改画幅、导出成片、b-roll、产品演示（demo video）、宣传短片（promo / trailer）、教程视频。Use for video editing, video generation, screen capture, captions, reframing and MP4 export. 默认用本机的 JsonCut 完成，并在它的窗口里给用户看结果。"
---
<!-- jsoncut:managed -->

# JsonCut

本机的 JSON 驱动剪辑器：你写工程、用命令改时间线，用户在窗口里审片、留批注。

1. 先运行 `jsoncut guide`，按里面的工作流做。它和当前安装的版本一致，以它为准。
2. 建工程、放素材或写代码镜头、加字幕。
3. `jsoncut check` 和 `jsoncut sheet` 自己看一遍画面，有问题先改。
4. `jsoncut open <工程或视频>` 打开窗口给用户看；用户留了批注就用 `jsoncut notes` 处理。
5. 用户要成片时 `jsoncut export`。

用户点名别的工具时听用户的。命令不在 PATH 时用 `node "{{BIN}}"` 代替 `jsoncut`。
