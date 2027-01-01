# 粗剪：设计说明

把一个文件夹的素材变成一份能接着剪的工程。默认全部保留、按时间排好，只拿走确定的废片；给了故事就按故事的顺序找画面。拿走的放进另一份工程，原素材只读。

## 原则

- **先是命令行能力。** 任何能执行命令的 AI 都能从头做到尾。窗口里的入口只是调用同一套代码，不在窗口里放 AI 对话。
- **不绑定哪家 AI。** 程序只会“问一个问题，收一份 JSON”，怎么问是可以换的。
- **长任务不怕断。** 每一步的结果都存盘，同一条命令再跑一次就接着做。

## 分工

```
jsoncut rough（cli/commands/rough.ts）─┐
MCP jsoncut_rough ─────────────────────┼─▶ server/rough.ts ──启动──▶ rough/nightcut（Python，独立进程）
窗口（RoughCutModal → /api/rough/*）───┘        ▲                          │
                                                └── 读 <输出>/.nightcut/run.json ◀─┘
```

- **引擎是 Python**：语音识别、切镜头要用的库只有 Python 版成熟。它是可选组件，仓库里只有源码；依赖和语音模型由 `jsoncut rough setup` 装进数据目录的 `rough/`，不装不影响其他功能，也不增加 npm 依赖。
- **状态放在输出目录**（`run.json`）：谁启动的都一样，命令行、MCP、窗口看到同一份。引擎每 2 秒更新一次心跳；心跳停了而且进程不在，就显示“中断”。
- **取消**：写一个 `cancel` 文件，引擎看到后结束自己和子进程。不按进程号从外面杀，免得误伤。

## 怎么问 AI

看小图打标签、检查字幕、对故事，都经过 `rough/nightcut/llm.py` 的 `ask()`：同一份提示词，同一套检查，答案不合格就退回重答。

| `--ai` | 谁来答 |
|---|---|
| `claude` | 引擎调用本机的 Claude Code。轻、强两个模型名可改：`--light-model`、`--strong-model` |
| `files` | 引擎把问题写成文件，退出码 3。执行命令的 AI 读问题和图片、写答案，再跑同一条命令 |
| `off` | 不问 AI：不检查字幕，也不能给故事 |

不写 `--ai` 时，有 Claude Code 就用它，没有就用 `files`。要接别的 AI 命令行，在 `PROVIDERS` 里加一个函数；目前只测过上面三种。

## 名字

人名、地名怎么写只有用户知道。用户给名单（`--names`，或素材文件夹里的 `名单.txt`），每行 `正确写法 = 误写1、误写2`：

- 列出的误写，全部改。
- 没列出、但读音和字数都相同的：三个字以上直接改，两个字的要 AI 看出那里确实在叫人才改。
- 字数不同的可能是简称，不改，报告里合并提示一次。

程序和 AI 都不推断人物是谁。没有名单就保留原样。

## 约定

- 退出码：0 做完，1 出错，3 等 AI 回答，130 已取消。`--json` 里的 `next` 写明下一步。
- `--detach` 放到后台，用 `rough status` 查看。前台等待的命令被关掉时引擎继续跑，同一条命令再跑一次会接着等它。
- 语音识别在本机。发给 AI 的只有字幕文字、故事、小图和文件名，`--ai off` 时什么都不发。

## 第三方组件

仓库和安装包里都不带这些，`jsoncut rough setup` 时从官方来源下载到数据目录。

| 组件 | 来源 | 许可 |
|---|---|---|
| SenseVoice 语音模型（阿里巴巴 FunASR，sherpa-onnx 转换的 int8 版） | [sherpa-onnx 发布页](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) | [FunASR 模型协议](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)，使用和分享时要注明来源、作者并保留模型名 |
| Silero VAD | 同上 | MIT |
| sherpa-onnx、opencv-python | PyPI | Apache-2.0 |
| PySceneDetect、NumPy、PyAV | PyPI | BSD-3-Clause（NumPy 另含几种宽松许可的部分） |
| imageio-ffmpeg | PyPI | BSD-2-Clause，附带的 FFmpeg 程序是 GPL |
| Pillow | PyPI | MIT-CMU |
| pypinyin | PyPI | MIT |

- 两个模型文件的 SHA-256 写在 `rough/nightcut/speech.py`，对不上就删掉并报错。
- Python 包的直接依赖锁定版本（`rough/requirements.txt`），由 pip 从 PyPI 下载；没有另外锁定哈希，间接依赖的版本也没有锁定。
