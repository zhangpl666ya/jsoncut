import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isBuiltFrom } from '../scripts/exe-stamp.mjs';
import { getFfmpegPath, probeDurationSeconds } from './ffmpeg.ts';
import { ROOT_DIR, getDataDir, writeFileAtomic } from './paths.ts';
import type { RecordableWindow, RecorderSupport, RecordingState } from './types.ts';

export interface StartRecordingOptions {
  /** 三选一：窗口 id、窗口标题（不区分大小写的包含匹配）、整屏 */
  windowId?: string;
  windowTitle?: string;
  screen?: boolean;
  /** 输出 MP4 绝对路径 */
  outputPath: string;
  fps?: number;
  /** 到时自动停止；不传则一直录到 stopRecording */
  durationSec?: number;
  /** 默认 true */
  cursor?: boolean;
  /** 录制前把目标窗口切到前台，默认 true */
  focus?: boolean;
  /** 录系统正在播放的声音，默认 true；仅 Windows */
  audio?: boolean;
  /** 同时录麦克风，默认 false；仅 Windows */
  mic?: boolean;
  /** 录制时显示可暂停、停止的悬浮球，默认 true；仅 Windows */
  ball?: boolean;
  /** true=录完由 JsonCut 服务放进素材库（热键、到时、关窗结束也算）；false=明确不导入 */
  autoImport?: boolean;
  /** 指定后还会放上时间线：秒数或 'end'；不传就只进素材库 */
  at?: number | 'end';
  /** 导入到哪个工程；录制中途切换工程时仍回到原工程 */
  projectPath?: string;
}

/** 成片进工程的结果；没要求放上时间线时没有 clipId */
export interface RecordingImport {
  assetId?: string;
  clipId?: string;
  error?: string;
}

/** 落盘的录制会话，CLI 与服务端共享 */
export interface RecordingSession {
  recordingId: string;
  engine: 'native' | 'x11';
  pid: number;
  outputPath: string;
  targetTitle: string;
  startedAt: number;
  fps?: number;
  durationSec?: number;
  autoImport?: boolean;
  at?: number | 'end';
  projectPath?: string;
  note?: string;
  /** 终态；写下后不再重新推断 */
  final?: RecordingState;
}

export class RecorderBusyError extends Error {
  state: RecordingState;
  constructor(state: RecordingState) {
    super(`正在录制「${state.targetTitle ?? ''}」，先停止当前录制再开始`);
    this.state = state;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function recDir(): string {
  return path.join(getDataDir(), 'recording');
}
function sessionFile(): string {
  return path.join(getDataDir(), 'recording.json');
}
function sidecar(id: string, ext: 'status' | 'stop' | 'pause' | 'log' | 'exit' | 'ffpid' | 'imported'): string {
  return path.join(recDir(), `${id}.${ext}`);
}
const partFile = (outputPath: string) => `${outputPath}.part.mp4`;
const audioPartFile = (outputPath: string) => `${outputPath}.part.aac`;

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

export function getRecordingSession(): RecordingSession | null {
  try {
    const s = JSON.parse(fs.readFileSync(sessionFile(), 'utf-8')) as RecordingSession;
    return typeof s?.recordingId === 'string' ? s : null;
  } catch {
    return null;
  }
}

function saveSession(s: RecordingSession): void {
  writeFileAtomic(sessionFile(), JSON.stringify(s, null, 2));
}

// ---------------- 导入标记（一场录制只导入一次） ----------------

export function claimRecordingImport(recordingId: string): boolean {
  try {
    fs.mkdirSync(recDir(), { recursive: true });
    fs.writeFileSync(sidecar(recordingId, 'imported'), '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}
export function releaseRecordingImport(recordingId: string): void {
  fs.rmSync(sidecar(recordingId, 'imported'), { force: true });
}
export function setRecordingImportResult(recordingId: string, result: RecordingImport): void {
  writeFileAtomic(sidecar(recordingId, 'imported'), JSON.stringify(result));
}
/** 没有任何一方认领过导入时返回 null */
export function getRecordingImport(recordingId: string): RecordingImport | null {
  const text = readText(sidecar(recordingId, 'imported'));
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
export function isExternallyStopped(recordingId: string): boolean {
  return fs.existsSync(sidecar(recordingId, 'stop'));
}

// ---------------- 通用 ----------------

function run(bin: string, args: string[], timeout = 15000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 23, env: { ...process.env, LC_ALL: 'C.UTF-8' } },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr || err?.message || '') })
    );
  });
}

function which(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const file = path.join(dir, name);
    if (dir && fs.existsSync(file)) return file;
  }
  return null;
}

function isAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  // 僵尸进程也能收到信号 0
  const stat = process.platform === 'linux' ? readText(`/proc/${pid}/stat`) : null;
  return !stat || stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
}

export function matchWindow(windows: RecordableWindow[], query: string): { window: RecordableWindow; count: number } {
  const q = query.trim().toLowerCase();
  const hits = q ? windows.filter((w) => w.title.toLowerCase().includes(q)) : [];
  if (!hits.length) {
    const titles = windows.map((w) => `「${w.title}」`).join('、') || '（没有可录的窗口）';
    throw new Error(`找不到标题包含「${query}」的窗口。当前可录：${titles}`);
  }
  // windows 按 Z 序排列，第一个就是最前面的
  return { window: hits[0], count: hits.length };
}

// ---------------- Windows ----------------

const CSC_DIR = () => path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');

async function getNativeRecorder(): Promise<string> {
  const shipped = path.join(ROOT_DIR, 'app', 'JsonCutRec.exe');
  const source = path.join(ROOT_DIR, 'recorder', 'JsonCutRec.cs');
  // 旧的 exe 会悄悄忽略它不认识的参数（录不到声音、不能暂停），所以和源码对不上就现场编译
  if (fs.existsSync(shipped) && (!fs.existsSync(source) || isBuiltFrom(shipped, source))) return shipped;
  const hash = crypto.createHash('md5').update(fs.readFileSync(source)).digest('hex').slice(0, 10);
  const exe = path.join(getDataDir(), 'bin', `JsonCutRec-${hash}.exe`);
  if (fs.existsSync(exe)) return exe;
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const tmp = `${exe}.${process.pid}.exe`;
  const res = await run(
    path.join(CSC_DIR(), 'csc.exe'),
    ['/nologo', '/codepage:65001', '/target:winexe', '/platform:x64', '/optimize+', `/out:${tmp}`, '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', source],
    120000
  );
  if (!res.ok) throw new Error(`编译录屏器失败：${(res.stdout || res.stderr).slice(-600)}`);
  fs.renameSync(tmp, exe);
  return exe;
}

// ---------------- Linux / X11 ----------------

let grabFfmpeg: string | null = null;

async function getX11Ffmpeg(): Promise<string | null> {
  if (grabFfmpeg) return grabFfmpeg;
  for (const bin of [getFfmpegPath(), 'ffmpeg']) {
    const res = await run(bin, ['-hide_banner', '-devices']);
    if (/\bx11grab\b/.test(res.stdout + res.stderr)) return (grabFfmpeg = bin);
  }
  return null;
}

/** xprop 把不可打印字节写成 \\ooo */
function unescapeXprop(raw: string): string {
  return raw.replace(/(?:\\[0-7]{3})+|\\(.)/g, (seq, c) => {
    if (c !== undefined) return c === 'n' ? '\n' : c === 't' ? '\t' : c;
    return Buffer.from(seq.split('\\').slice(1).map((o) => parseInt(o, 8))).toString('utf8');
  });
}

/**
 * 解析 xprop 的单个字符串（窗口标题）。取首尾引号之间的全部内容：部分版本不转义标题里的引号。
 * 老程序把 UTF-8 字节塞进 Latin-1 的 WM_NAME（latin1=true），需要按 UTF-8 重新解读。
 */
export function parseXpropName(value: string, latin1 = false): string {
  const text = unescapeXprop(value.match(/^"(.*)"$/)?.[1] ?? '');
  if (!latin1 || /[^\x00-\xff]/.test(text)) return text;
  const utf8 = Buffer.from(text, 'latin1').toString('utf8');
  return utf8.includes('\ufffd') ? text : utf8;
}

interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
  mapped: boolean;
}

async function getGeometry(id: string | null): Promise<Geometry | null> {
  if (which('xwininfo')) {
    const res = await run('xwininfo', id ? ['-id', id] : ['-root']);
    const num = (re: RegExp) => Number(res.stdout.match(re)?.[1] ?? NaN);
    const geo = {
      x: num(/Absolute upper-left X:\s*(-?\d+)/),
      y: num(/Absolute upper-left Y:\s*(-?\d+)/),
      width: num(/Width:\s*(\d+)/),
      height: num(/Height:\s*(\d+)/),
      mapped: /Map State:\s*IsViewable/.test(res.stdout),
    };
    return res.ok && Number.isFinite(geo.width) ? geo : null;
  }
  const res = await run('wmctrl', id ? ['-l', '-G'] : ['-d']);
  if (!id) {
    const m = res.stdout.match(/DG:\s*(\d+)x(\d+)/);
    return m ? { x: 0, y: 0, width: Number(m[1]), height: Number(m[2]), mapped: true } : null;
  }
  for (const line of res.stdout.split('\n')) {
    const [hex, , x, y, width, height] = line.trim().split(/\s+/);
    if (Number(hex) === Number(id)) {
      return { x: Number(x), y: Number(y), width: Number(width), height: Number(height), mapped: true };
    }
  }
  return null;
}

async function listX11Windows(): Promise<RecordableWindow[]> {
  let ids: number[] = [];
  if (which('xprop')) {
    for (const atom of ['_NET_CLIENT_LIST_STACKING', '_NET_CLIENT_LIST']) {
      const res = await run('xprop', ['-root', atom]);
      ids = (res.stdout.split('#')[1]?.match(/0x[0-9a-f]+/gi) ?? []).map(Number).reverse();
      if (ids.length) break;
    }
  }
  if (!ids.length && which('wmctrl')) {
    const res = await run('wmctrl', ['-l']);
    ids = (res.stdout.match(/^0x[0-9a-f]+/gim) ?? []).map(Number).reverse();
  }
  const list = await Promise.all(
    ids.map(async (num): Promise<RecordableWindow | null> => {
      const id = String(num);
      const geo = await getGeometry(id);
      if (!geo || geo.width <= 80 || geo.height <= 60) return null;
      let title = '';
      let cls = '';
      let pid: number | undefined;
      let hidden = !geo.mapped;
      if (which('xprop')) {
        const res = await run('xprop', ['-id', id, '_NET_WM_NAME', 'WM_NAME', '_NET_WM_PID', '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE', 'WM_CLASS']);
        const value = (name: string) => res.stdout.match(new RegExp(`^${name}\\(.*?\\) = (.*)$`, 'm'))?.[1] ?? '';
        if (/_NET_WM_WINDOW_TYPE_(DOCK|DESKTOP)/.test(res.stdout)) return null;
        title =
          parseXpropName(value('_NET_WM_NAME')) ||
          parseXpropName(value('WM_NAME'), /^WM_NAME\(STRING\)/m.test(res.stdout));
        cls = value('WM_CLASS').match(/"([^"]*)"$/)?.[1] ?? '';
        pid = Number(res.stdout.match(/^_NET_WM_PID\(.*?\) = (\d+)/m)?.[1]) || undefined;
        hidden ||= /_NET_WM_STATE_HIDDEN/.test(res.stdout);
      } else {
        const res = await run('wmctrl', ['-l']);
        const line = res.stdout.split('\n').find((l) => Number(l.split(/\s+/)[0]) === num);
        title = line?.replace(/^\S+\s+\S+\s+\S+\s+/, '') ?? '';
      }
      if (!title.trim()) return null;
      const comm = pid ? readText(`/proc/${pid}/comm`)?.trim() : '';
      return { id, title, process: comm || cls, pid, width: geo.width, height: geo.height, minimized: hidden };
    })
  );
  return list.filter((w): w is RecordableWindow => w !== null);
}

/** 窗口矩形裁进屏幕范围并取偶数（yuv420p 要求） */
async function captureRegion(id: string | null): Promise<{ x: number; y: number; width: number; height: number }> {
  const screen = await getGeometry(null);
  const geo = id ? await getGeometry(id) : screen;
  if (!screen || !geo) throw new Error('窗口不存在，可能已经关闭；请重新选择');
  const x = Math.max(0, geo.x);
  const y = Math.max(0, geo.y);
  const width = (Math.min(screen.width, geo.x + geo.width) - x) & ~1;
  const height = (Math.min(screen.height, geo.y + geo.height) - y) & ~1;
  if (width < 2 || height < 2) throw new Error('窗口在屏幕之外，拖回屏幕内再录');
  return { x, y, width, height };
}

// ---------------- 对外接口 ----------------

export async function getRecorderSupport(): Promise<RecorderSupport> {
  const no = (reason: string): RecorderSupport => ({ native: false, engine: 'none', reason: `${reason}请改用界面里的「浏览器录制」。` });
  if (process.platform === 'win32') {
    const ready = fs.existsSync(path.join(ROOT_DIR, 'app', 'JsonCutRec.exe')) || fs.existsSync(path.join(CSC_DIR(), 'csc.exe'));
    return ready ? { native: true, engine: 'Graphics Capture + FFmpeg', extras: true } : no('缺少 app/JsonCutRec.exe，且系统没有 .NET Framework 4 编译器。');
  }
  if (process.platform !== 'linux') return no('这个系统还没有原生窗口录制。');
  if (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland') {
    return no('Wayland 不允许程序直接抓取其他窗口。');
  }
  if (!process.env.DISPLAY) return no('当前没有图形界面（DISPLAY 未设置）。');
  if (!which('wmctrl') && !(which('xprop') && which('xwininfo'))) {
    return no('缺少窗口查询工具，安装 x11-utils 或 wmctrl 即可。');
  }
  if (!(await getX11Ffmpeg())) return no('FFmpeg 不支持 x11grab，安装系统自带的 ffmpeg 即可。');
  return { native: true, engine: 'FFmpeg x11grab' };
}

async function requireSupport(): Promise<void> {
  const support = await getRecorderSupport();
  if (!support.native) throw new Error(support.reason);
}

export async function listWindows(): Promise<RecordableWindow[]> {
  await requireSupport();
  if (process.platform !== 'win32') return listX11Windows();
  const res = await run(await getNativeRecorder(), ['list']);
  if (!res.ok) throw new Error(`列出窗口失败：${res.stderr.slice(-300)}`);
  return JSON.parse(res.stdout) as RecordableWindow[];
}

/** 返回 JPEG；拿不到画面返回 null */
export async function captureWindowThumbnail(windowId: string, maxSize = 360): Promise<Buffer | null> {
  if (!/^\d+$/.test(windowId)) return null;
  const max = Math.round(Math.min(1920, Math.max(32, maxSize || 360)));
  try {
    await requireSupport();
    fs.mkdirSync(recDir(), { recursive: true });
    const out = path.join(recDir(), `thumb_${process.pid}_${crypto.randomBytes(4).toString('hex')}.jpg`);
    try {
      if (process.platform === 'win32') {
        const res = await run(await getNativeRecorder(), ['thumb', '--hwnd', windowId, '--out', out, '--max', String(max)]);
        if (!res.ok) return null;
      } else {
        const geo = await getGeometry(windowId);
        if (!geo?.mapped) return null;
        const r = await captureRegion(windowId);
        const res = await run((await getX11Ffmpeg())!, [
          '-nostdin', '-y', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '0',
          '-video_size', `${r.width}x${r.height}`, '-i', `${process.env.DISPLAY}+${r.x},${r.y}`,
          '-frames:v', '1', '-vf', `scale=${max}:${max}:force_original_aspect_ratio=decrease`, out,
        ]);
        if (!res.ok) return null;
      }
      return fs.readFileSync(out);
    } finally {
      fs.rmSync(out, { force: true });
    }
  } catch {
    return null;
  }
}

function lockStart(): () => void {
  const lock = path.join(recDir(), 'start.lock');
  fs.mkdirSync(recDir(), { recursive: true });
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > 60000) fs.rmSync(lock, { force: true });
  } catch {
    // 没有锁文件
  }
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch {
    throw new RecorderBusyError({ status: 'recording', targetTitle: '另一场正在启动的录制' });
  }
  return () => fs.rmSync(lock, { force: true });
}

function pruneOldFiles(): void {
  for (const name of fs.readdirSync(recDir())) {
    const file = path.join(recDir(), name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > 86400000) fs.rmSync(file, { force: true });
    } catch {
      // 别的进程刚删掉
    }
  }
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Linux 录制进程是一个小 shell：录分片 MP4（中途被杀也能救回）→ 转 faststart → 写退出码。
 * 它独立于发起方，谁都能通过 ffpid 停止。
 */
export function buildX11Script(o: {
  ffmpeg: string;
  args: string[];
  outputPath: string;
  id: string;
  windowId?: string;
}): string {
  const ff = shQuote(o.ffmpeg);
  const part = shQuote(partFile(o.outputPath));
  const log = shQuote(sidecar(o.id, 'log'));
  const watch = o.windowId && which('xwininfo')
    ? `(while kill -0 $P 2>/dev/null; do xwininfo -id ${o.windowId} >/dev/null 2>&1 || { kill -INT $P; break; }; sleep 1; done) &`
    : '';
  return [
    `${ff} ${[...o.args, partFile(o.outputPath)].map(shQuote).join(' ')} 2>>${log} &`,
    'P=$!',
    `echo $P > ${shQuote(sidecar(o.id, 'ffpid'))}`,
    watch,
    'wait $P',
    `if [ -s ${part} ]; then ${ff} -nostdin -y -i ${part} -c copy -movflags +faststart ${shQuote(o.outputPath)} 2>>${log} && rm -f ${part}; else false; fi`,
    `echo $? > ${shQuote(sidecar(o.id, 'exit'))}`,
  ].join('\n');
}

/** 录制进程独立于调用方存活，因此 CLI 与服务端看到的是同一场录制 */
export async function startRecording(opts: StartRecordingOptions): Promise<RecordingState> {
  if ([opts.windowId, opts.windowTitle, opts.screen].filter(Boolean).length !== 1) {
    throw new Error('请指定要录的内容：窗口 id、窗口标题、整个屏幕三选一');
  }
  if (opts.windowId && !/^\d+$/.test(opts.windowId)) throw new Error('窗口 id 应为数字');
  await requireSupport();
  const unlock = lockStart();
  try {
    let current = getRecordingState();
    if (current.status === 'recording' || current.status === 'finishing') throw new RecorderBusyError(current);
    if (current.status === 'error') await salvageRecording();
    pruneOldFiles();

    const fps = Math.round(Math.min(60, Math.max(1, Number(opts.fps) || 30)));
    const duration = Number(opts.durationSec) > 0 ? Number(opts.durationSec) : undefined;
    const outputPath = path.resolve(opts.outputPath);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });

    let windowId = opts.windowId;
    let targetTitle = '整个屏幕';
    let note: string | undefined;
    if (!opts.screen) {
      const windows = await listWindows();
      if (opts.windowTitle) {
        const { window, count } = matchWindow(windows, opts.windowTitle);
        windowId = window.id;
        targetTitle = window.title;
        if (count > 1) note = `有 ${count} 个窗口匹配「${opts.windowTitle}」，录的是最前面的「${window.title}」`;
      } else {
        const found = windows.find((w) => w.id === windowId);
        if (!found) throw new Error('窗口不存在，可能已经关闭；请重新选择');
        targetTitle = found.title;
      }
    }

    const id = `rec_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const native = process.platform === 'win32';
    let child;
    if (native) {
      const args = [
        'record', ...(windowId ? ['--hwnd', windowId] : ['--screen']),
        '--out', outputPath, '--ffmpeg', getFfmpegPath(), '--fps', String(fps),
        '--stop-file', sidecar(id, 'stop'), '--pause-file', sidecar(id, 'pause'), '--status-file', sidecar(id, 'status'),
        ...(duration ? ['--duration', String(duration)] : []),
        ...(opts.cursor === false ? ['--no-cursor'] : []),
        ...(opts.focus === false ? ['--no-focus'] : []),
        ...(opts.audio === false ? [] : ['--audio']),
        ...(opts.mic ? ['--mic'] : []),
        ...(opts.ball === false ? [] : ['--ball']),
      ];
      child = spawn(await getNativeRecorder(), args, { detached: true, stdio: 'ignore', windowsHide: true });
    } else {
      if (opts.mic) note = [note, '这个系统上的窗口录制还不能录声音，成片是无声的'].filter(Boolean).join('；');
      if (windowId && opts.focus !== false) {
        if (which('xdotool')) await run('xdotool', ['windowactivate', '--sync', windowId], 2000);
        else await run('wmctrl', ['-i', '-a', windowId], 2000);
        await sleep(250);
      }
      const r = await captureRegion(windowId ?? null);
      const script = buildX11Script({
        ffmpeg: (await getX11Ffmpeg())!,
        args: [
          '-nostdin', '-y', '-hide_banner',
          '-f', 'x11grab', '-draw_mouse', opts.cursor === false ? '0' : '1',
          '-framerate', String(fps), '-video_size', `${r.width}x${r.height}`,
          '-i', `${process.env.DISPLAY}+${r.x},${r.y}`,
          ...(duration ? ['-t', String(duration)] : []),
          '-vsync', 'cfr', '-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
          '-pix_fmt', 'yuv420p', '-g', String(fps * 2), '-movflags', '+frag_keyframe+empty_moov', '-f', 'mp4',
        ],
        outputPath,
        id,
        windowId,
      });
      child = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' });
    }
    let spawnError = '';
    child.on('error', (err) => (spawnError = err.message));
    child.unref();
    await sleep(0);
    if (!child.pid) throw new Error(`无法启动录制进程：${spawnError || '未知原因'}`);

    const session: RecordingSession = {
      recordingId: id,
      engine: native ? 'native' : 'x11',
      pid: child.pid,
      outputPath,
      targetTitle,
      startedAt: Date.now(),
      fps,
      durationSec: duration,
      autoImport: opts.autoImport,
      at: opts.at,
      projectPath: opts.projectPath,
      note,
    };
    saveSession(session);

    // 等到真正开始出画面再返回，启动失败能当场报给用户
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      current = getRecordingState();
      if (current.status === 'error') throw new Error(current.error);
      if (current.status === 'done') return current;
      const started = native
        ? /"status":"(recording|finishing)"/.test(readText(sidecar(id, 'status')) ?? '')
        : /Output #0/.test(readText(sidecar(id, 'log')) ?? '') && fs.existsSync(sidecar(id, 'ffpid'));
      if (started) break;
      await sleep(80);
    }
    current = getRecordingState();
    return current;
  } finally {
    unlock();
  }
}

function baseState(s: RecordingSession, status: RecordingState['status']): RecordingState {
  return {
    status,
    recordingId: s.recordingId,
    targetTitle: s.targetTitle,
    outputPath: s.outputPath,
    startedAt: s.startedAt,
    elapsedSec: Math.max(0, Number(((Date.now() - s.startedAt) / 1000).toFixed(1))),
    ...(s.note ? { note: s.note } : {}),
  };
}

const errorState = (s: RecordingSession, error: string): RecordingState => ({ ...baseState(s, 'error'), error });

function nativeState(s: RecordingSession): RecordingState {
  const file = sidecar(s.recordingId, 'status');
  const read = () => {
    try {
      return { data: JSON.parse(fs.readFileSync(file, 'utf-8')), age: Date.now() - fs.statSync(file).mtimeMs };
    } catch {
      return null;
    }
  };
  let st = read();
  const ended = () => st?.data.status === 'done' || st?.data.status === 'error';
  if (!ended()) {
    // 心跳超时用来识别 PID 被别的进程复用
    const alive = isAlive(s.pid) && (st ? st.age < 20000 : Date.now() - s.startedAt < 30000);
    if (alive) {
      const stopping = fs.existsSync(sidecar(s.recordingId, 'stop')) || st?.data.status === 'finishing';
      const state = baseState(s, stopping ? 'finishing' : 'recording');
      if (typeof st?.data.elapsedSec === 'number') state.elapsedSec = st.data.elapsedSec;
      if (state.status === 'recording') state.paused = st?.data.paused === true;
      return { ...state, ...extraInfo(s, st?.data) };
    }
    st = read();
    if (!ended()) return errorState(s, '录制进程意外退出');
  }
  if (st!.data.status === 'error') return errorState(s, st!.data.error || '录制失败');
  return { ...baseState(s, 'done'), elapsedSec: st!.data.elapsedSec, durationSec: st!.data.durationSec, ...extraInfo(s, st!.data) };
}

const CAPTURE: Record<string, string> = {
  wgc: 'Graphics Capture',
  printwindow: 'PrintWindow',
  screen: '屏幕拷贝',
  'screen-region': '屏幕拷贝（窗口区域）',
};

interface NativeExtra {
  audio?: string;
  mic?: boolean;
  note?: string;
  focus?: string;
  engine?: string;
  engineNote?: string;
  width?: number;
  height?: number;
  fps?: number;
  frames?: number;
  repeatedFrames?: number;
  grabMs?: number;
  writeMs?: number;
}

function captureInfo(d: NativeExtra): string {
  const how = CAPTURE[d.engine ?? ''];
  if (!how || !d.frames) return '';
  return `${how}${d.engineNote ? `（Graphics Capture 不可用：${d.engineNote}）` : ''}，${d.width}×${d.height}，${d.fps} fps，${d.frames} 帧里有 ${d.repeatedFrames ?? 0} 帧没赶上（用上一帧补）；平均每帧抓图 ${d.grabMs} 毫秒、写入 ${d.writeMs} 毫秒`;
}

function extraInfo(s: RecordingSession, data?: NativeExtra): Pick<RecordingState, 'audio' | 'mic' | 'capture' | 'note' | 'focus'> {
  const capture = data ? captureInfo(data) : '';
  const note = [s.note, data?.note].filter(Boolean).join('；');
  return {
    ...(data?.audio ? { audio: data.audio as RecordingState['audio'] } : {}),
    ...(data?.mic ? { mic: true } : {}),
    ...(capture ? { capture } : {}),
    ...(data?.focus ? { focus: data.focus } : {}),
    ...(note ? { note } : {}),
  };
}

function x11State(s: RecordingSession): RecordingState {
  const exit = () => readText(sidecar(s.recordingId, 'exit'))?.trim();
  let code = exit();
  if (!code) {
    const cmdline = readText(`/proc/${s.pid}/cmdline`);
    if (isAlive(s.pid) && (cmdline === null || cmdline.includes(s.recordingId))) {
      const ffpid = Number(readText(sidecar(s.recordingId, 'ffpid')));
      const stopping = fs.existsSync(sidecar(s.recordingId, 'stop')) || (ffpid > 0 && !isAlive(ffpid));
      return baseState(s, stopping ? 'finishing' : 'recording');
    }
    code = exit();
    if (!code) return errorState(s, '录制进程意外退出');
  }
  const log = readText(sidecar(s.recordingId, 'log')) ?? '';
  if (code !== '0' || !fs.existsSync(s.outputPath)) {
    return errorState(s, `FFmpeg 录制失败：${log.trim().split(/[\r\n]+/).slice(-4).join(' | ')}`);
  }
  // 用帧数算时长：旧版 FFmpeg 的 time= 是最后一帧的起点，会少一帧多
  const frames = Number([...log.matchAll(/frame=\s*(\d+)/g)].pop()?.[1]);
  const durationSec = frames > 0 ? Number((frames / (s.fps ?? 30)).toFixed(2)) : undefined;
  return { ...baseState(s, 'done'), elapsedSec: durationSec, durationSec };
}

export function getRecordingState(): RecordingState {
  const s = getRecordingSession();
  if (!s) return { status: 'idle' };
  if (s.final) return s.final;
  try {
    const state = s.engine === 'native' ? nativeState(s) : x11State(s);
    if ((state.status === 'done' || state.status === 'error') && getRecordingSession()?.recordingId === s.recordingId) {
      saveSession({ ...s, final: state });
    }
    return state;
  } catch (err) {
    return errorState(s, err instanceof Error ? err.message : String(err));
  }
}

/** 录制进程自己把残片封装好了才报错（例如磁盘写满）时，成片已经在那里；早先的同名文件不算 */
const finishedBeforeFailing = (s: RecordingSession) => fs.existsSync(s.outputPath) && fs.statSync(s.outputPath).mtimeMs >= s.startedAt;

/** 录制中断（被强杀、编码失败）时，把已经录下的救成可用的 MP4，当作录完了，并注明只有前面一段 */
export async function salvageRecording(): Promise<RecordingState> {
  const state = getRecordingState();
  const s = getRecordingSession();
  if (!s || state.status !== 'error') return state;
  const durationSec = (await remuxPart(s)) || (finishedBeforeFailing(s) ? await probeDurationSeconds(s.outputPath) : 0);
  if (!durationSec) return state;
  const reason = state.error ? `（${state.error.replace(/\s+/g, ' ').slice(0, 120)}）` : '';
  const note = [state.note, `录制中断，只有前 ${Number(durationSec.toFixed(1))} 秒${reason}`].filter(Boolean).join('；');
  const done: RecordingState = { ...baseState(s, 'done'), elapsedSec: durationSec, durationSec, note };
  saveSession({ ...s, final: done });
  return done;
}

/** 把残片封装成成片，返回时长；没有残片或封装不了返回 0 */
async function remuxPart(s: RecordingSession): Promise<number> {
  const part = partFile(s.outputPath);
  if (!fs.existsSync(part) || fs.statSync(part).size < 1024) return 0;
  const audio = audioPartFile(s.outputPath);
  const remux = (sound: string[]) =>
    run(getFfmpegPath(), ['-nostdin', '-y', '-loglevel', 'error', '-i', part, ...sound, '-c', 'copy', '-movflags', '+faststart', s.outputPath], 120000);
  let res = { ok: false };
  if (fs.existsSync(audio) && fs.statSync(audio).size > 0) {
    res = await remux(['-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-bsf:a', 'aac_adtstoasc']);
  }
  if (!res.ok) res = await remux([]);
  const durationSec = res.ok ? await probeDurationSeconds(s.outputPath) : 0;
  if (!durationSec) return 0;
  fs.rmSync(part, { force: true });
  fs.rmSync(audio, { force: true });
  return durationSec;
}

async function waitUntilEnded(timeoutMs: number, onTick?: (state: RecordingState) => void): Promise<RecordingState> {
  const deadline = Date.now() + timeoutMs;
  let lastTick = 0;
  for (;;) {
    const state = getRecordingState();
    if (state.status !== 'recording' && state.status !== 'finishing') return state;
    if (onTick && Date.now() - lastTick >= 1000) {
      lastTick = Date.now();
      onTick(state);
    }
    if (Date.now() > deadline) return state;
    await sleep(100);
  }
}

/** 暂停或继续；不传则切换。等录制器真正生效后返回 */
export async function pauseRecording(paused?: boolean): Promise<RecordingState> {
  const s = getRecordingSession();
  const state = getRecordingState();
  if (!s || state.status !== 'recording') throw new Error('没有在录制');
  if (s.engine !== 'native') throw new Error('这个系统上的录制还不支持暂停');
  const want = paused ?? !state.paused;
  if (want) fs.writeFileSync(sidecar(s.recordingId, 'pause'), '');
  else fs.rmSync(sidecar(s.recordingId, 'pause'), { force: true, maxRetries: 5 });
  for (let i = 0; i < 40; i++) {
    const now = getRecordingState();
    if (now.status !== 'recording' || now.paused === want) return now;
    await sleep(50);
  }
  throw new Error(want ? '录制器没有响应暂停' : '录制器没有响应继续');
}

/** 停止并等待成片封装完成；import:false 表示这场录制不要进时间线 */
export async function stopRecording(opts: { import?: boolean } = {}): Promise<RecordingState> {
  const s = getRecordingSession();
  const state = getRecordingState();
  if (s && opts.import === false) claimRecordingImport(s.recordingId);
  if (s && (state.status === 'recording' || state.status === 'finishing')) {
    fs.mkdirSync(recDir(), { recursive: true });
    fs.writeFileSync(sidecar(s.recordingId, 'stop'), '');
    if (s.engine === 'x11') {
      const ffpid = Number(readText(sidecar(s.recordingId, 'ffpid')));
      // 只打断录制那个 FFmpeg：shell 还要接着做封装
      if (ffpid > 0 && (readText(`/proc/${ffpid}/cmdline`) ?? '').includes('x11grab')) {
        try {
          process.kill(ffpid, 'SIGINT');
        } catch {
          // 已经自己结束了
        }
      }
    }
    const end = await waitUntilEnded(180000);
    if (end.status === 'recording' || end.status === 'finishing') {
      throw new Error('录制进程迟迟没有结束，请稍后再查询状态');
    }
  }
  return salvageRecording();
}

/** 等到当前录制结束（用于定时录制） */
export async function waitForRecording(onTick?: (state: RecordingState) => void): Promise<RecordingState> {
  await waitUntilEnded(Number.MAX_SAFE_INTEGER, onTick);
  return salvageRecording();
}
