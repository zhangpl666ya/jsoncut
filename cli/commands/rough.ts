import path from 'node:path';
import {
  RoughError,
  cancelRough,
  defaultOutput,
  getRoughSupport,
  readRoughState,
  setupRough,
  startRough,
  startRoughVoice,
} from '../../server/rough.ts';
import type { RoughAi } from '../../server/rough.ts';
import type { RoughState } from '../../src/types.ts';
import { currentStage } from '../../src/utils/roughStages.ts';
import { CliError } from '../types.ts';
import type { Command, Input, Output } from '../types.ts';
import { bool, didYouMean, num, requireFile, resolvePath, str } from '../util.ts';

const EXIT = { running: 0, done: 0, failed: 1, interrupted: 1, waiting: 3, cancelled: 130 } as const;
const AIS: RoughAi[] = ['claude', 'files', 'off'];

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;

/** 下一步该做什么，写得让没看过说明的 AI 也能照做 */
function nextStep(s: RoughState): string {
  switch (s.status) {
    case 'waiting':
      return `逐个打开 questions 里的 request 文件，看完里面的要求和图片，把 JSON 答案写到对应的 answer 路径；全部写完后，原样再运行一次刚才的 jsoncut rough 命令（可能要来回几轮）`;
    case 'running':
      return `过一会儿运行 jsoncut rough status "${s.output}"；停止用 jsoncut rough cancel "${s.output}"`;
    case 'done':
      return `看一遍报告 ${s.report ?? path.join(s.output, 'report.md')}，再用 jsoncut open "${s.project}" 给用户看`;
    default:
      return '原样再运行一次刚才的 jsoncut rough 命令，会从停下的地方接着做';
  }
}

function output(s: RoughState): Output {
  const head = {
    running: `正在粗剪：${currentStage(s)}（已用 ${clock(s.elapsedSec)}）${s.detail ? `\n${s.detail}` : ''}`,
    waiting: `等你回答 ${s.questions.length} 个问题`,
    done: `粗剪完成，用时 ${clock(s.elapsedSec)}`,
    failed: `没有做完：${s.message}`,
    cancelled: '已取消，做完的步骤都留着',
    interrupted: '引擎中途退出了，做完的步骤都留着',
  }[s.status];
  const lines = [head];
  if (s.status === 'done' && s.keptSec !== undefined && s.footageSec) lines.push(`保留 ${clock(s.keptSec)} / 素材 ${clock(s.footageSec)}`);
  if (s.status === 'done') lines.push(`工程 ${s.project}`, `报告 ${s.report}`, ...(s.warnings.length ? [`体检有 ${s.warnings.length}${s.warnings.length >= 20 ? ' 条以上' : ' 条'}提醒，列在报告里`] : []));
  for (const q of s.questions) lines.push(`问题 ${q.request}\n  答案写到 ${q.answer}`);
  const next = nextStep(s);
  return { data: { ...s, next }, text: [...lines, `下一步：${next}`].join('\n'), exitCode: EXIT[s.status] };
}

/** 等到有结果。Ctrl+C 算取消；进程被别人关掉时引擎不受影响。 */
async function follow(input: Input, s: RoughState): Promise<RoughState> {
  let cancelling = false;
  const onInterrupt = () => {
    if (cancelling) return;
    cancelling = true;
    input.progress('正在停止…');
    void cancelRough(s.output).catch(() => {});
  };
  process.on('SIGINT', onInterrupt);
  try {
    let shown = '';
    for (;;) {
      const now = readRoughState(s.output) ?? s;
      if (now.status !== 'running') return now;
      const line = `${currentStage(now)}  ${now.detail}`;
      if (line !== shown) input.progress((shown = line));
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally {
    process.off('SIGINT', onInterrupt);
  }
}

function pickAi(input: Input): RoughAi {
  const ai = str(input, 'ai');
  if (ai === undefined) return getRoughSupport().claude ? 'claude' : 'files';
  if (!AIS.includes(ai as RoughAi)) throw new CliError(`--ai 不能是 ${ai}`, didYouMean(ai, AIS));
  return ai as RoughAi;
}

/** 像文件名的就必须存在，否则会把打错的路径当成正文 */
function textOrFile(input: Input, name: string): string | undefined {
  const value = str(input, name);
  return value && /\.(txt|md|m4a|mp3|wav|aac|flac|ogg|opus|wma)$/i.test(value.trim()) ? requireFile(input, value) : value;
}

async function go(input: Input): Promise<Output> {
  const [first, ...rest] = input.pos;
  if (!first) throw new CliError('要指定素材文件夹', '例：jsoncut rough ./素材 --story 故事.txt');

  if (first === 'setup') {
    if (rest.length) throw new CliError('setup 后面不用写别的');
    await setupRough((line) => input.progress(line));
    const support = getRoughSupport();
    return {
      data: { ...support },
      text: `粗剪组件已装好\n${support.claude ? '找到 Claude Code，默认由它看画面、检查字幕' : '没有找到 Claude Code，默认由执行命令的 AI 回答问题（--ai files）'}`,
    };
  }

  if (first === 'status' || first === 'cancel') {
    if (rest.length !== 1) throw new CliError(`用法：jsoncut rough ${first} <输出目录>`);
    const dir = resolvePath(input, rest[0]);
    const state = first === 'cancel' ? await cancelRough(dir) : readRoughState(dir);
    if (!state) throw new CliError(`${dir} 里没有粗剪`, '这里要写输出目录，默认是「素材文件夹-粗剪」');
    const result = output(state);
    // 取消成功就是成功
    return first === 'cancel' && state.status === 'cancelled' ? { ...result, exitCode: 0 } : result;
  }

  const wait = async (s: RoughState) => output(bool(input, 'detach') ? s : await follow(input, s));

  if (first === 'voice') {
    if (rest.length < 2) throw new CliError('用法：jsoncut rough voice <输出目录> <录音...>');
    const [dir, ...files] = rest;
    const project = str(input, 'project');
    return wait(
      await startRoughVoice(resolvePath(input, dir), files.map((f) => requireFile(input, f)), {
        project: project && requireFile(input, project),
        preview: !bool(input, 'no-preview'),
      })
    );
  }

  if (rest.length) throw new CliError(`多余的参数：${rest.join(' ')}`, '含空格的路径要加引号；故事用 --story');
  const folder = requireFile(input, first);
  const out = str(input, 'output');
  const target = out ? resolvePath(input, out) : defaultOutput(folder);
  const running = readRoughState(target);
  if (running?.status === 'running') {
    input.progress('这个文件夹已经在粗剪，接着等它');
    return wait(running);
  }
  return wait(
    await startRough({
      folder,
      output: target,
      story: textOrFile(input, 'story'),
      names: textOrFile(input, 'names'),
      ai: pickAi(input),
      lightModel: str(input, 'light-model'),
      strongModel: str(input, 'strong-model'),
      minutes: num(input, 'minutes', { min: 0.2 }),
      captionCheck: !bool(input, 'no-caption-check'),
      preview: !bool(input, 'no-preview'),
    })
  );
}

export const rough: Command = async (input) => {
  try {
    return await go(input);
  } catch (err) {
    throw err instanceof RoughError ? new CliError(err.message, err.hint) : err;
  }
};
