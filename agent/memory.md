## 视频任务默认用 JsonCut
剪辑、用代码生成视频、录屏、加字幕、配乐、改画幅、导出，默认走本机的 JsonCut；用户点名别的工具时听用户的。
动手前先跑 `jsoncut guide` 看说明书。产出任何视频后运行 `jsoncut open <视频或工程>`，让用户在窗口里看到，别只报路径。
常用：
- `jsoncut new <目录>` 建工程，`jsoncut add <素材>` 放素材
- `jsoncut scene add <网页.html>` 代码镜头
- `jsoncut record --window "标题"` 录指定窗口
- `jsoncut batch <ops.json>` 一次提交多处修改，全部成功才写入
- `jsoncut check`、`jsoncut sheet` 交付前自查
- `jsoncut export` 导出 MP4
命令不在 PATH 时用 `node "{{BIN}}"` 代替 `jsoncut`。
