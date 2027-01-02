import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, getDataDir, writeFileAtomic } from './paths.ts';
import type { RoughState, RoughSupport } from '../src/types.ts';

/** 粗剪引擎（rough/，Python）的启动、安装和状态。设计见 docs/rough-cut.md */

export type RoughAi = 'claude' | 'files' | 'off';

export interface RoughOptions {
  folder: string;
  output: string;
  /** 故事：文字，或 .txt / .md / 录音的路径 */
  story?: string;
  /** 名单：文字或文件，每行「正确写法 = 误写1、误写2」 */
  names?: string;
  ai: RoughAi;
  lightModel?: string;
  strongModel?: string;
  /** 做成大约这么多分钟的短片，而不是全部保留 */
  minutes?: number;
  captionCheck: boolean;
  preview: boolean;
}

export class RoughError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
  }
}

const ENGINE_DIR = path.join(ROOT_DIR, 'rough');
const WIN = process.platform === 'win32';
const SPEECH_MODEL = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';

const home = () => path.join(getDataDir(), 'rough');
const venv = () => path.join(home(), 'venv');
const cacheOf = (output: string) => path.join(output, '.nightcut');
const stampFile = () => path.join(home(), 'installed.txt');
const lastFile = () => path.join(home(), 'last.json');

/** 依赖清单变了就要补装；换行符随 Git 设置变，不算 */
const requirements = () =>
  createHash('sha1').update(fs.readFileSync(path.join(ENGINE_DIR, 'requirements.txt'), 'utf-8').replace(/\r/g, '')).digest('hex');

/** 自己准备好依赖的 Python 可以用 JSONCUT_ROUGH_PYTHON 指定 */
function python(): string {
  const own = process.env.JSONCUT_ROUGH_PYTHON?.trim();
  return own || path.join(venv(), WIN ? 'Scripts/python.exe' : 'bin/python');
}

function engineEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONPATH: ENGINE_DIR,
    PYTHONUTF8: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    NIGHTCUT_HOME: home(),
    // 引擎要用 JsonCut 自己的体检和导出
    JSONCUT_CLI: JSON.stringify(
      import.meta.url.endsWith('.ts')
        ? [process.execPath, '--experimental-strip-types', path.join(ROOT_DIR, 'cli', 'index.ts')]
        : [process.execPath, path.join(ROOT_DIR, 'bin', 'jsoncut.mjs')]
    ),
    ...extra,
  };
}

function findOnPath(name: string): string | null {
  const exts = WIN ? (process.env.PATHEXT || '.EXE;.CMD').split(';') : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext.toLowerCase());
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

export function getRoughSupport(): RoughSupport {
  const own = Boolean(process.env.JSONCUT_ROUGH_PYTHON?.trim());
  let current = own;
  try {
    current ||= fs.readFileSync(stampFile(), 'utf-8').trim() === requirements();
  } catch {
    // 没装过
  }
  const models = path.join(home(), 'models');
  const model =
    fs.existsSync(path.join(models, 'silero_vad.onnx')) && fs.existsSync(path.join(models, SPEECH_MODEL, 'model.int8.onnx'));
  return { ready: current && fs.existsSync(python()) && model, claude: findOnPath('claude') !== null, installing: setupJob !== null };
}

// ---- 安装

/** 依赖要求 Python 3.12 以上；MSYS2 / Cygwin 的 Python 装不了现成的库，要跳过 */
function findPython(): string[] | null {
  const tries = [
    ...(WIN ? ['3.13', '3.12', '3.14'].map((v) => ['py', `-${v}`]) : ['python3.13', 'python3.12', 'python3.14'].map((v) => [v])),
    ['python3'],
    ['python'],
  ];
  const ok = (cmd: string[]) =>
    spawnSync(cmd[0], [...cmd.slice(1), '-c', 'import sys, venv; sys.exit(sys.version_info < (3, 12) or (sys.platform == "win32" and "MSC" not in sys.version) or sys.platform in ("cygwin", "msys"))'], { windowsHide: true, timeout: 20_000 }).status === 0;
  return tries.find(ok) ?? null;
}

let setupJob: Promise<void> | null = null;
let setupChild: ReturnType<typeof spawn> | null = null;

function runLogged(cmd: string[], onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0], cmd.slice(1), { env: engineEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    setupChild = child;
    const tail: string[] = [];
    const read = (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split(/[\r\n]+/)) {
        if (!line.trim()) continue;
        tail.push(line.trim());
        if (tail.length > 8) tail.shift();
        onLine(line.trim().slice(0, 160));
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (err) => reject(new RoughError(`安装失败：${err.message}`)));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new RoughError(`安装失败：\n${tail.join('\n')}`, '修好后再运行一次 jsoncut rough setup，装好的部分不会重来'))));
  });
}

/** 装进数据目录，不改系统里的 Python；重复运行只补缺的 */
export function setupRough(onLine: (line: string) => void): Promise<void> {
  if (setupJob) return setupJob;
  const job = async () => {
    fs.mkdirSync(home(), { recursive: true });
    if (!process.env.JSONCUT_ROUGH_PYTHON?.trim()) {
      if (!fs.existsSync(python())) {
        const base = findPython();
        const uv = base ? null : findOnPath('uv');
        if (!base && !uv) {
          throw new RoughError('粗剪需要 Python 3.12 或更新的版本，这台电脑上没有找到', WIN ? '安装：winget install Python.Python.3.12，然后再来一次' : '用系统的包管理器安装 python3.12，然后再来一次');
        }
        onLine('准备 Python 环境');
        await runLogged(base ? [...base, '-m', 'venv', '--clear', venv()] : [uv!, 'venv', '--clear', '--seed', '--python', '3.12', venv()], onLine);
      }
      onLine('安装依赖');
      await runLogged([python(), '-m', 'pip', 'install', '--disable-pip-version-check', '--progress-bar', 'off', '-r', path.join(ENGINE_DIR, 'requirements.txt')], onLine);
      fs.writeFileSync(stampFile(), requirements());
    }
    onLine('下载语音模型');
    await runLogged([python(), '-m', 'nightcut', 'setup'], onLine);
  };
  setupJob = job().finally(() => {
    setupJob = null;
    setupChild = null;
  });
  return setupJob;
}

export function cancelSetup(): void {
  if (!setupChild?.pid) return;
  if (WIN) spawnSync('taskkill', ['/T', '/F', '/PID', String(setupChild.pid)], { windowsHide: true });
  else setupChild.kill();
}

// ---- 状态

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 等 AI 回答的问题：写了 request、还没有合格答案的 */
function openQuestions(output: string): RoughState['questions'] {
  const dir = path.join(cacheOf(output), 'answers');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.request.md'))
    .sort()
    .map((f) => ({ request: path.join(dir, f), answer: path.join(dir, f.replace(/\.request\.md$/, '.json')) }));
}

/** 读不到返回 null：这个目录没有跑过粗剪 */
export function readRoughState(output: string): RoughState | null {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(cacheOf(output), 'run.json'), 'utf-8'));
  } catch {
    return null;
  }
  let status: RoughState['status'] = raw.status;
  // 心跳停了还要确认进程不在：电脑睡眠醒来的头几秒心跳也是旧的
  if (status === 'running' && Date.now() / 1000 - raw.beat > 10 && !alive(raw.pid)) status = 'interrupted';
  return {
    run: raw.run ?? '',
    status,
    output,
    footage: raw.footage ?? '',
    started: raw.started,
    elapsedSec: Math.max(0, Math.round((raw.ended ?? (status === 'running' ? Date.now() / 1000 : raw.beat)) - raw.started)),
    stages: Array.isArray(raw.stages) ? raw.stages : [],
    detail: raw.detail ?? '',
    message: raw.message ?? '',
    project: raw.project,
    report: raw.report,
    keptSec: raw.kept,
    footageSec: raw.footage_seconds,
    warnings: raw.warnings ?? [],
    questions: status === 'waiting' ? openQuestions(output) : [],
  };
}

/** 最近一次粗剪用的选项：窗口重开后接着显示它，也能原样继续 */
export function lastRough(): RoughOptions | null {
  try {
    const last = JSON.parse(fs.readFileSync(lastFile(), 'utf-8'));
    return typeof last?.output === 'string' ? last : null;
  } catch {
    return null;
  }
}

export function forgetLastRough(): void {
  fs.rmSync(lastFile(), { force: true });
}

// ---- 启动与取消

export function defaultOutput(folder: string): string {
  const abs = path.resolve(folder);
  return path.join(path.dirname(abs), `${path.basename(abs)}-粗剪`);
}

export function roughArgs(o: RoughOptions): string[] {
  const args = ['-m', 'nightcut', 'run', o.folder, '--out', o.output];
  // 写成一个参数，故事以减号开头也不会被当成选项
  if (o.story) args.push(`--recap=${o.story}`);
  if (o.names) args.push(`--names=${o.names}`);
  if (o.minutes) args.push('--minutes', String(o.minutes));
  else args.push('--keep');
  if (o.ai !== 'off') args.push('--tagger', o.ai, '--planner', o.ai);
  if (o.ai === 'off' || !o.captionCheck) args.push('--no-caption-check');
  if (o.lightModel) args.push('--tag-model', o.lightModel);
  if (o.strongModel) args.push('--plan-model', o.strongModel);
  if (!o.preview) args.push('--no-render');
  return args;
}

/** 启动引擎并等它报到。引擎是独立进程：调用它的命令结束了也接着跑。 */
async function launch(output: string, args: string[]): Promise<RoughState> {
  if (!getRoughSupport().ready) throw new RoughError('粗剪组件还没有安装', '运行 jsoncut rough setup（约 700 MB，只装一次）');
  const cache = cacheOf(output);
  fs.mkdirSync(cache, { recursive: true });
  const run = randomBytes(6).toString('hex');
  const logFile = path.join(cache, 'run.log');
  const fd = fs.openSync(logFile, 'w');
  // pythonw 没有控制台：独立进程用 python.exe 会弹出黑窗口
  const windowless = python().replace(/python\.exe$/i, 'pythonw.exe');
  const child = spawn(WIN && fs.existsSync(windowless) ? windowless : python(), args, {
    cwd: path.dirname(output),
    env: engineEnv({ JSONCUT_ROUGH_RUN: run }),
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  let exited = false;
  child.on('exit', () => (exited = true));
  child.on('error', () => (exited = true));
  child.unref();
  const deadline = Date.now() + 90_000; // 第一次载入 Python 库可能很慢
  while (Date.now() < deadline) {
    const gone = exited;
    const state = readRoughState(output);
    if (state?.run === run) return state;
    if (gone) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const tail = fs.readFileSync(logFile, 'utf-8').trim().split('\n').slice(-6).join('\n');
  throw new RoughError(`粗剪没有启动起来：\n${tail || '没有任何输出'}`, `完整日志：${logFile}`);
}

export async function startRough(o: RoughOptions): Promise<RoughState> {
  const stat = fs.statSync(o.folder, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new RoughError(`素材文件夹不存在：${o.folder}`);
  if (o.ai === 'off' && (o.story || o.minutes)) throw new RoughError('按故事排画面和做短片都需要 AI', '去掉 --ai off，或者不给故事');
  const state = await launch(o.output, roughArgs(o));
  fs.mkdirSync(home(), { recursive: true });
  writeFileAtomic(lastFile(), JSON.stringify(o, null, 2));
  return state;
}

/** 把后录的旁白放进故事留出的空档 */
export function startRoughVoice(output: string, files: string[], opts: { project?: string; preview: boolean }): Promise<RoughState> {
  return launch(output, ['-m', 'nightcut', 'voice', output, ...files, ...(opts.project ? ['--project', opts.project] : []), ...(opts.preview ? [] : ['--no-render'])]);
}

/** 请引擎自己停下来；已经做完的步骤都留着 */
export async function cancelRough(output: string): Promise<RoughState> {
  const state = readRoughState(output);
  if (!state) throw new RoughError(`${output} 里没有粗剪`);
  if (state.status !== 'running') return state;
  fs.writeFileSync(path.join(cacheOf(output), 'cancel'), '');
  for (let i = 0; i < 100; i++) {
    const now = readRoughState(output);
    if (now && now.status !== 'running') return now;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new RoughError('引擎 10 秒内没有停下来', `日志在 ${path.join(cacheOf(output), 'run.log')}`);
}
