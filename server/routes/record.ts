import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { RouteContext, RouteHandler } from './context.ts';
import { getFfmpegPath } from '../ffmpeg.ts';
import { writeFileAtomic } from '../paths.ts';
import { addMedia, registerAsset } from '../project-ops.ts';
import {
  RecorderBusyError,
  captureWindowThumbnail,
  claimRecordingImport,
  getRecorderSupport,
  getRecordingImport,
  getRecordingSession,
  getRecordingState,
  isExternallyStopped,
  listWindows,
  pauseRecording,
  releaseRecordingImport,
  salvageRecording,
  setRecordingImportResult,
  startRecording,
  stopRecording,
} from '../recorder.ts';
import type { RecordingImport, RecordingSession } from '../recorder.ts';
import type { ProjectData, RecordingState } from '../types.ts';

type ClientState = RecordingState & RecordingImport;

let mediaAdder: typeof addMedia = addMedia;
/** 测试用：替换写时间线的实现 */
export function setMediaAdder(fn: typeof addMedia | null): void {
  mediaAdder = fn ?? addMedia;
}

/** 进行中的导入，让热键收尾与 /stop 请求共用同一个结果 */
const importing = new Map<string, Promise<RecordingImport>>();
/** 正由 /stop 请求收尾的录制，监视器不插手 */
const stopping = new Set<string>();

/** 默认只进素材库；指定了 at 才放上时间线 */
async function addToProject(ctx: RouteContext, file: string, projectPath: string, at?: number | 'end'): Promise<RecordingImport> {
  const dir = path.dirname(projectPath);
  const read = (): ProjectData =>
    path.resolve(ctx.getProjectPath()) === projectPath ? ctx.readProject() : JSON.parse(fs.readFileSync(projectPath, 'utf-8'));
  for (let attempt = 0; ; attempt++) {
    const project = read();
    const snapshot = JSON.stringify(project);
    let next: ProjectData;
    let clipId: string | undefined;
    if (at === undefined) {
      next = (await registerAsset(project, { filePath: file, projectDir: dir })).project;
    } else {
      const existing = Object.keys(project.assets).find((id) => path.resolve(dir, project.assets[id].src) === file);
      const placed = existing && project.tracks.flatMap((t) => t.clips).find((c) => c.assetId === existing);
      if (placed) return { assetId: existing, clipId: placed.id };
      const result = await mediaAdder(project, { filePath: file, projectDir: dir, at, name: path.parse(file).name });
      next = result.project;
      clipId = result.clipIds[0];
    }
    const assetId = Object.keys(next.assets).find((id) => path.resolve(dir, next.assets[id].src) === file);
    // 读取素材时长期间工程被改过就重来，避免覆盖掉别人的编辑
    if (attempt < 3 && JSON.stringify(read()) !== snapshot) continue;
    if (path.resolve(ctx.getProjectPath()) === projectPath) ctx.commitProject(next);
    else writeFileAtomic(projectPath, JSON.stringify(next, null, 2));
    return { assetId, clipId };
  }
}

/** 一场录制只导入一次：内存里合并并发请求，磁盘标记挡住其他进程和重启 */
function importOnce(ctx: RouteContext, s: RecordingSession, at?: number | 'end'): Promise<RecordingImport> {
  const running = importing.get(s.recordingId);
  if (running) return running;
  if (!claimRecordingImport(s.recordingId)) return Promise.resolve(getRecordingImport(s.recordingId) ?? {});
  const projectPath = path.resolve(s.projectPath ?? ctx.getProjectPath());
  const job: Promise<RecordingImport> = addToProject(ctx, s.outputPath, projectPath, at ?? s.at)
    .catch((err) => ({ error: `录好了，但放进素材库失败：${err instanceof Error ? err.message : err}。文件在 ${s.outputPath}` }))
    .then((result) => {
      setRecordingImportResult(s.recordingId, result);
      importing.delete(s.recordingId);
      return result;
    });
  importing.set(s.recordingId, job);
  return job;
}

/** 录完但还没进素材库时，对界面仍算「收尾中」 */
function clientState(): ClientState {
  const state = getRecordingState();
  const s = getRecordingSession();
  if (!s || state.status !== 'done' || s.recordingId !== state.recordingId) return state;
  const result = getRecordingImport(s.recordingId);
  if (importing.has(s.recordingId) || (s.autoImport && !result)) return { ...state, status: 'finishing' };
  return { ...state, ...result };
}

export function isRecordingActive(): boolean {
  const { status } = clientState();
  return status === 'recording' || status === 'finishing';
}

let monitor: NodeJS.Timeout | null = null;
let lastSent = '';
let ticking = false;
let externalStopSeenAt = 0;

function publish(ctx: RouteContext, state: ClientState): void {
  const key = `${state.recordingId}:${state.status}:${state.paused}:${Math.floor(state.elapsedSec ?? 0)}:${state.assetId ?? ''}`;
  if (key === lastSent) return;
  lastSent = key;
  ctx.broadcast({ type: 'record:state', state });
}

function stopMonitor(): void {
  if (monitor) clearInterval(monitor);
  monitor = null;
}

async function tick(ctx: RouteContext): Promise<void> {
  let state = getRecordingState();
  if (state.status === 'error') state = await salvageRecording();
  const s = getRecordingSession();
  const ended = state.status !== 'recording' && state.status !== 'finishing';
  if (ended && s && state.status === 'done' && s.autoImport) {
    if (stopping.has(s.recordingId)) return;
    if (!getRecordingImport(s.recordingId) || importing.has(s.recordingId)) {
      publish(ctx, clientState());
      // 别的进程（CLI）停的录制，给它一点时间自己认领
      if (isExternallyStopped(s.recordingId) && !importing.has(s.recordingId)) {
        externalStopSeenAt ||= Date.now();
        if (Date.now() - externalStopSeenAt < 1500) return;
      }
      await importOnce(ctx, s);
    }
  }
  publish(ctx, clientState());
  if (ended) {
    externalStopSeenAt = 0;
    stopMonitor();
  }
}

/** 录制被强杀（关掉 JsonCut 窗口会连带结束录屏器）但留下了残片，还没进素材库 */
function hasUnfinishedImport(): boolean {
  const s = getRecordingSession();
  return Boolean(
    s?.autoImport &&
      Date.now() - s.startedAt < 7 * 86400000 &&
      !getRecordingImport(s.recordingId) &&
      getRecordingState().status === 'error' &&
      fs.existsSync(`${s.outputPath}.part.mp4`)
  );
}

/** 服务启动时调用：接着盯还在进行的录制，并救回上次被打断的那场 */
export function resumeRecording(ctx: RouteContext): void {
  if (hasUnfinishedImport()) {
    void tick(ctx).catch((err) => console.error('[JsonCut] 找回录制失败:', err));
  } else {
    ensureMonitor(ctx);
  }
}

/** 录制可能由热键、到时、关窗或 CLI 结束，服务端靠轮询发现 */
function ensureMonitor(ctx: RouteContext): void {
  if (monitor || !isRecordingActive()) return;
  monitor = setInterval(() => {
    if (ticking) return;
    ticking = true;
    tick(ctx)
      .catch((err) => console.error('[JsonCut] 录制收尾失败:', err))
      .finally(() => (ticking = false));
  }, 400);
  monitor.unref();
}

function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function newOutputPath(projectPath: string): string {
  const dir = path.join(path.dirname(projectPath), 'recordings');
  fs.mkdirSync(dir, { recursive: true });
  const base = `录屏_${timestamp()}`;
  let file = path.join(dir, `${base}.mp4`);
  for (let i = 2; fs.existsSync(file) || fs.existsSync(`${file}.part.mp4`); i++) file = path.join(dir, `${base}_${i}.mp4`);
  return file;
}

function runTool(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString()).slice(-20000)));
    proc.on('error', (err) => resolve({ code: -1, stderr: err.message }));
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** MediaRecorder 的 webm 没有时长、帧率不固定，分辨率还可能中途变化：统一转成固定尺寸的 30fps MP4 */
export async function convertToCfrMp4(input: string, output: string): Promise<void> {
  // 只读文件头拿首帧尺寸；ffmpeg 不带输出时退出码非 0 属正常
  const probe = await runTool(['-hide_banner', '-i', input]);
  const size = probe.stderr.match(/Video:.*?[ ,](\d{2,5})x(\d{2,5})/);
  if (!size) throw new Error('上传的内容里没有可用的视频画面');
  const w = Number(size[1]) & ~1;
  const h = Number(size[2]) & ~1;
  const res = await runTool([
    '-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-fflags', '+genpts', '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
    '-vsync', 'cfr', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-af', 'aresample=async=1', '-movflags', '+faststart', output,
  ]);
  if (res.code !== 0) {
    fs.rmSync(output, { force: true });
    throw new Error(`转成 MP4 失败：${res.stderr.trim().slice(-400)}`);
  }
}

async function handleUpload(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: RouteContext) {
  const ext = (url.searchParams.get('ext') || 'webm').toLowerCase();
  if (!['webm', 'mp4', 'mkv', 'mov'].includes(ext)) {
    req.resume();
    return ctx.sendJson(res, 400, { error: `不支持的录制格式 .${ext}，请用 webm 或 mp4` });
  }
  const projectPath = path.resolve(ctx.getProjectPath());
  const output = newOutputPath(projectPath);
  const temp = `${output}.upload.${ext}`;
  // 先占住文件名，同一秒的另一次上传会另起名字
  fs.writeFileSync(output, '');
  try {
    await pipeline(req, fs.createWriteStream(temp));
    if (!fs.statSync(temp).size) throw new Error('没有收到录制内容');
    await convertToCfrMp4(temp, output);
  } catch (err) {
    fs.rmSync(output, { force: true });
    return ctx.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  } finally {
    fs.rmSync(temp, { force: true });
  }
  if (url.searchParams.get('import') === '0') return ctx.sendJson(res, 200, { outputPath: output });
  try {
    const added = await addToProject(ctx, output, projectPath, position(url.searchParams.get('at') ?? undefined));
    ctx.sendJson(res, 200, { outputPath: output, ...added });
  } catch (err) {
    ctx.sendJson(res, 500, {
      error: `录好了，但放进素材库失败：${err instanceof Error ? err.message : err}。文件在 ${output}`,
      outputPath: output,
    });
  }
}

const seconds = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
/** 时间线位置：秒或 'end'；其余一律当作没指定 */
const position = (v: unknown): number | 'end' | undefined =>
  v === 'end' ? 'end' : seconds(typeof v === 'string' && v.trim() ? Number(v) : v);

export const handleRecordRoutes: RouteHandler = async (req, res, url, ctx) => {
  if (!url.pathname.startsWith('/api/record/')) return false;
  const route = `${req.method} ${url.pathname.slice('/api/record/'.length)}`;
  ensureMonitor(ctx);

  if (route === 'GET support') {
    ctx.sendJson(res, 200, await getRecorderSupport());
  } else if (route === 'GET windows') {
    try {
      ctx.sendJson(res, 200, { windows: await listWindows() });
    } catch (err) {
      ctx.sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  } else if (route === 'GET thumb') {
    const jpeg = await captureWindowThumbnail(url.searchParams.get('id') ?? '', Number(url.searchParams.get('max')) || undefined);
    if (!jpeg) ctx.sendJson(res, 404, { error: '拿不到这个窗口的画面（可能已最小化或关闭）' });
    else {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length, 'Cache-Control': 'no-store' });
      res.end(jpeg);
    }
  } else if (route === 'GET state') {
    ctx.sendJson(res, 200, clientState());
  } else if (route === 'POST start') {
    const body = await ctx.readJson<Record<string, unknown>>(req);
    // 上一场还没进素材库就先收尾，否则会被新的会话盖掉
    const prev = getRecordingSession();
    if (prev?.autoImport && getRecordingState().status === 'done') await importOnce(ctx, prev);
    const projectPath = path.resolve(ctx.getProjectPath());
    try {
      await startRecording({
        windowId: body.windowId ? String(body.windowId) : undefined,
        windowTitle: body.windowTitle ? String(body.windowTitle) : undefined,
        screen: body.screen === true,
        outputPath: newOutputPath(projectPath),
        fps: seconds(body.fps),
        durationSec: seconds(body.durationSec),
        cursor: body.cursor !== false,
        focus: body.focus !== false,
        audio: body.audio !== false,
        mic: body.mic === true,
        ball: body.ball !== false,
        autoImport: body.import !== false,
        at: position(body.at),
        projectPath,
      });
    } catch (err) {
      if (err instanceof RecorderBusyError) ctx.sendJson(res, 409, { error: err.message, state: err.state });
      else ctx.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      return true;
    }
    const state = clientState();
    publish(ctx, state);
    ensureMonitor(ctx);
    ctx.sendJson(res, 200, state);
  } else if (route === 'POST pause') {
    const body = await ctx.readJson<{ paused?: boolean }>(req);
    try {
      await pauseRecording(typeof body.paused === 'boolean' ? body.paused : undefined);
      const state = clientState();
      publish(ctx, state);
      ctx.sendJson(res, 200, state);
    } catch (err) {
      ctx.sendJson(res, 409, { error: err instanceof Error ? err.message : String(err), state: clientState() });
    }
  } else if (route === 'POST stop') {
    const body = await ctx.readJson<{ import?: boolean; at?: number | 'end' }>(req);
    const before = getRecordingState();
    const s = getRecordingSession();
    const wasActive = before.status === 'recording' || before.status === 'finishing';
    const want = body.import ?? s?.autoImport !== false;
    if (s) stopping.add(s.recordingId);
    let error: string | undefined;
    try {
      const state = await stopRecording({ import: want });
      let added: RecordingImport = {};
      // 闲置时点停止：只补导入本该自动导入的那场，不把很早以前的成片塞进当前工程
      if (s && state.status === 'done' && state.recordingId === s.recordingId) {
        if (want && (wasActive || s.autoImport)) {
          const prior = getRecordingImport(s.recordingId);
          if (prior?.error && !importing.has(s.recordingId)) releaseRecordingImport(s.recordingId);
          ({ error, ...added } = await importOnce(ctx, s, position(body.at)));
        } else {
          const { error: _, ...prior } = getRecordingImport(s.recordingId) ?? {};
          added = prior;
        }
      }
      const shown = clientState();
      publish(ctx, shown);
      if (error) ctx.sendJson(res, 500, { error, state: shown });
      else ctx.sendJson(res, 200, { state: shown, ...added });
    } catch (err) {
      ctx.sendJson(res, 500, { error: err instanceof Error ? err.message : String(err), state: clientState() });
    } finally {
      if (s) stopping.delete(s.recordingId);
    }
  } else if (route === 'POST upload') {
    await handleUpload(req, res, url, ctx);
  } else {
    return false;
  }
  return true;
};
