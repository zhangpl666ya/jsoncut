import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import { bakeMotion, keyframesOf, MASK_PARAMS, paramAt, transformAt } from '../src/utils/keyframes.ts';
import { isMoving, movingFilter, paramExpr } from './keyframe-expr.ts';
import { drawMask } from './mask-image.ts';
import { getDataDir } from './paths.ts';
import {
  TIME_EPS,
  animationTerms,
  appendSubtitleLayers,
  termTree,
  type FilterGraph,
  type SubtitleItem,
  type Term,
} from './text-render.ts';
import type { Clip, ExportPreset, ExportStage, ProjectData } from './types.ts';

export type { ExportStage };

export interface ExportProjectOptions {
  signal?: AbortSignal;
  onStage?: (stage: ExportStage, label: string, percent: number) => void;
}

function createAbortError(message = 'Export cancelled'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function killProcessTree(proc: ReturnType<typeof spawn>): void {
  if (!proc.pid) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
    return;
  }
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(proc.pid)], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      });
      killer.on('close', (code) => {
        if (code !== 0) {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      });
      return;
    } catch {
      // fall through to proc.kill
    }
  }
  try {
    proc.kill('SIGKILL');
  } catch {
    // ignore
  }
}

async function unlinkWithRetry(filePath: string, maxAttempts = 5, delayMs = 60): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      if (!fs.existsSync(filePath)) return;
      await fs.promises.unlink(filePath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') return;
      if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      return;
    }
  }
}

/** Windows 上目标文件可能正被播放器或杀毒软件占用，稍等重试 */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(code)) throw err;
      if (attempt >= 20) {
        throw new Error(`导出文件正被其他程序占用，无法覆盖：${to}。关掉正在播放它的程序，或换个文件名再导出`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function getFfmpegPath(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): string {
  const candidates: Array<string | undefined> = [
    env.FFMPEG_PATH?.trim(),
    ffmpegInstaller?.path,
    path.resolve(__dirname, '../node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe'),
    path.resolve(cwd, 'node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe'),
    env.JSONSOUND_DIR?.trim()
      ? path.join(env.JSONSOUND_DIR.trim(), '环境', 'ffmpeg', 'ffmpeg.exe')
      : undefined,
    env.JSONSOUND_HOME?.trim()
      ? path.join(env.JSONSOUND_HOME.trim(), '环境', 'ffmpeg', 'ffmpeg.exe')
      : undefined,
    path.resolve(__dirname, '../../JsonSound/环境/ffmpeg/ffmpeg.exe'),
    path.resolve(cwd, '../JsonSound/环境/ffmpeg/ffmpeg.exe'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'ffmpeg';
}

const amixNormalizeCache = new Map<string, boolean>();

function supportsAmixNormalize(binPath: string): boolean {
  const cached = amixNormalizeCache.get(binPath);
  if (cached !== undefined) return cached;
  let supported = false;
  try {
    const res = spawnSync(binPath, ['-h', 'filter=amix'], {
      windowsHide: true,
      encoding: 'utf8',
    });
    const out = `${res.stdout || ''}\n${res.stderr || ''}`;
    supported = /\bnormalize\b/.test(out);
  } catch {
    supported = false;
  }
  amixNormalizeCache.set(binPath, supported);
  return supported;
}

export function probeDurationSeconds(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    const bin = getFfmpegPath();
    const proc = spawn(bin, ['-i', filePath], { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on('error', () => resolve(0));
    proc.on('close', () => {
      const m = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      if (m) {
        const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        resolve(Number(secs.toFixed(2)));
      } else {
        resolve(0);
      }
    });
  });
}

export interface MediaInfo {
  duration: number;
  /** 视频帧率；拿不到为 0 */
  fps: number;
  width?: number;
  height?: number;
}

const mediaInfoCache = new Map<string, { stamp: string; info: Promise<MediaInfo> }>();

/** 读一次素材头信息，按修改时间缓存 */
export function probeMedia(filePath: string): Promise<MediaInfo> {
  let stamp = '';
  try {
    const st = fs.statSync(filePath);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {
    return Promise.resolve({ duration: 0, fps: 0 });
  }
  const cached = mediaInfoCache.get(filePath);
  if (cached?.stamp === stamp) return cached.info;
  const info = new Promise<MediaInfo>((resolve) => {
    const proc = spawn(getFfmpegPath(), ['-i', filePath], { windowsHide: true });
    let err = '';
    proc.stderr.on('data', (c: Buffer) => (err += c.toString()));
    proc.on('error', () => resolve({ duration: 0, fps: 0 }));
    proc.on('close', () => {
      const d = err.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      const video = err.match(/Stream\s+#\d+:\d+.*Video:.*/)?.[0] ?? '';
      let fps = Number(video.match(/([\d.]+) fps/)?.[1] ?? 0);
      // 29.97 之类只显示两位小数，还原成精确分数
      if (fps % 1 !== 0 && Math.abs(fps * 1.001 - Math.round(fps * 1.001)) < 0.005) {
        fps = Math.round(fps * 1.001) / 1.001;
      }
      const size = video.match(/,\s*(\d{2,5})x(\d{2,5})/);
      resolve({
        duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
        fps,
        ...(size && { width: Number(size[1]), height: Number(size[2]) }),
      });
    });
  });
  mediaInfoCache.set(filePath, { stamp, info });
  return info;
}

const waveformCache = new Map<string, { mtimeMs: number; peaks: number[]; duration: number }>();

export async function extractWaveformPeaks(
  filePath: string,
  buckets = 360
): Promise<{ peaks: number[]; duration: number }> {
  const stat = fs.statSync(filePath);
  const cacheKey = `${filePath}:${buckets}`;
  const cached = waveformCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return { peaks: cached.peaks, duration: cached.duration };
  }

  const duration = await probeDurationSeconds(filePath);
  const sampleRate = 800;

  const pcm = await new Promise<Buffer>((resolve, reject) => {
    const bin = getFfmpegPath();
    const proc = spawn(
      bin,
      ['-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', '-'],
      { windowsHide: true }
    );
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.on('error', reject);
    proc.on('close', () => resolve(Buffer.concat(chunks)));
  });

  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) {
    return { peaks: Array(buckets).fill(0.08), duration };
  }

  const rawPeaks: number[] = new Array(buckets).fill(0);
  const step = Math.max(1, sampleCount / buckets);
  let maxVal = 1;

  for (let b = 0; b < buckets; b++) {
    const startIdx = Math.floor(b * step);
    const endIdx = Math.min(sampleCount, Math.floor((b + 1) * step));
    let peak = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const sample = Math.abs(pcm.readInt16LE(i * 2));
      if (sample > peak) peak = sample;
    }
    rawPeaks[b] = peak;
    if (peak > maxVal) maxVal = peak;
  }

  const peaks = rawPeaks.map((v) => Number(Math.max(0.05, Math.min(1, v / maxVal)).toFixed(3)));
  const finalDuration = duration > 0 ? duration : Number((sampleCount / sampleRate).toFixed(2));
  waveformCache.set(cacheKey, { mtimeMs: stat.mtimeMs, peaks, duration: finalDuration });
  return { peaks, duration: finalDuration };
}

const frameJpegCache = new Map<string, { mtimeMs: number; buf: Buffer }>();

export async function extractSingleFrameJpeg(filePath: string, timeSec = 0): Promise<Buffer> {
  const stat = fs.statSync(filePath);
  const safeT = Math.max(0, Number(timeSec.toFixed(2)));
  const cacheKey = `${filePath}:${safeT}`;
  const cached = frameJpegCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.buf;
  }

  const runExtract = (seekSec: number) =>
    new Promise<Buffer>((resolve, reject) => {
      const bin = getFfmpegPath();
      const args = [
        '-v', 'error',
        '-ss', seekSec.toFixed(3),
        '-i', filePath,
        '-frames:v', '1',
        '-q:v', '4',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-',
      ];
      const proc = spawn(bin, args, { windowsHide: true });
      const chunks: Buffer[] = [];
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.on('error', reject);
      proc.on('close', () => resolve(Buffer.concat(chunks)));
    });

  let buf = await runExtract(safeT);
  if (buf.length < 100 && safeT > 0) {
    buf = await runExtract(0);
  }
  if (buf.length > 0) {
    if (frameJpegCache.size > 160) {
      const firstKey = frameJpegCache.keys().next().value;
      if (firstKey) frameJpegCache.delete(firstKey);
    }
    frameJpegCache.set(cacheKey, { mtimeMs: stat.mtimeMs, buf });
  }
  return buf;
}

const thumbMemoryCache = new Map<string, { mtimeMs: number; frames: string[]; duration: number }>();

export async function extractVideoThumbnails(
  filePath: string,
  count = 10
): Promise<{ frames: string[]; duration: number }> {
  const stat = fs.statSync(filePath);
  const cacheKey = `${filePath}:${count}`;
  const mem = thumbMemoryCache.get(cacheKey);
  if (mem && mem.mtimeMs === stat.mtimeMs) {
    return { frames: mem.frames, duration: mem.duration };
  }

  const duration = (await probeDurationSeconds(filePath)) || 5;
  const hash = crypto
    .createHash('md5')
    .update(`${filePath}:${stat.mtimeMs}:${count}`)
    .digest('hex')
    .slice(0, 14);
  const thumbDir = path.join(getDataDir(), 'thumb-cache', hash);
  fs.mkdirSync(thumbDir, { recursive: true });

  const existingFiles = fs
    .readdirSync(thumbDir)
    .filter((f) => f.endsWith('.jpg'))
    .sort();

  if (existingFiles.length === 0) {
    const fpsExpr = (count / Math.max(0.5, duration)).toFixed(4);
    const outPattern = path.join(thumbDir, 'f_%03d.jpg');
    await runFfmpeg([
      '-y',
      '-v', 'error',
      '-i', filePath,
      '-vf', `fps=${fpsExpr},scale=128:-2`,
      '-frames:v', String(count),
      '-q:v', '6',
      outPattern,
    ]);
  }

  const files = fs
    .readdirSync(thumbDir)
    .filter((f) => f.endsWith('.jpg'))
    .sort();

  const frames = files.map((f) => {
    const buf = fs.readFileSync(path.join(thumbDir, f));
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  });

  thumbMemoryCache.set(cacheKey, { mtimeMs: stat.mtimeMs, frames, duration });
  return { frames, duration };
}

export function probeHasAudio(filePath: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const bin = getFfmpegPath();
    const proc = spawn(bin, ['-i', filePath], { windowsHide: true });
    let stderr = '';
    let aborted = false;
    let settled = false;

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      aborted = true;
      killProcessTree(proc);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on('error', () => {
      if (proc.pid === undefined && !settled) {
        settled = true;
        cleanup();
        if (aborted || signal?.aborted) reject(createAbortError());
        else resolve(false);
      }
    });
    proc.on('close', () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted || signal?.aborted) {
        reject(createAbortError());
      } else {
        resolve(/Stream\s+#\d+:\d+.*Audio:/i.test(stderr));
      }
    });
  });
}

function buildAtempoChain(speed: number): string {
  const clamped = Math.max(0.25, Math.min(4, speed));
  const parts: string[] = [];
  let rem = clamped;
  while (rem > 2.0) {
    parts.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    parts.push('atempo=0.5');
    rem /= 0.5;
  }
  parts.push(`atempo=${rem.toFixed(3)}`);
  return parts.join(',');
}

const proxyInflight = new Map<string, Promise<string>>();

/**
 * Render and hash-cache a single clip proxy when it uses custom ffmpegFilter or non-1x speed.
 */
export async function renderClipProxy(opts: {
  absSrc: string;
  trimStart: number;
  duration: number;
  speed: number;
  ffmpegFilter: string;
}): Promise<string> {
  const stat = fs.statSync(opts.absSrc);
  const speed = Math.max(0.25, Math.min(4, opts.speed || 1));
  const trimStart = Math.max(0, opts.trimStart || 0);
  const duration = Math.max(0.1, opts.duration || 1);
  const filter = (opts.ffmpegFilter || '').trim();

  const key = crypto
    .createHash('md5')
    .update(JSON.stringify([opts.absSrc, stat.mtimeMs, trimStart, duration, speed, filter]))
    .digest('hex')
    .slice(0, 16);

  const proxyDir = path.join(getDataDir(), 'proxy-cache');
  fs.mkdirSync(proxyDir, { recursive: true });
  const outPath = path.join(proxyDir, `${key}.mp4`);

  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 512) {
    return outPath;
  }

  const inflight = proxyInflight.get(key);
  if (inflight) return inflight;

  const job = (async () => {
    const srcDuration = Number((duration * speed).toFixed(3));
    const hasAudio = await probeHasAudio(opts.absSrc);
    const vfParts: string[] = [];
    if (Math.abs(speed - 1) > 0.005) {
      vfParts.push(`setpts=PTS/${speed.toFixed(4)}`);
    }
    if (filter) {
      vfParts.push(filter);
    }
    const vf = vfParts.length ? vfParts.join(',') : 'null';

    const args = [
      '-y',
      '-v', 'error',
      '-ss', trimStart.toFixed(3),
      '-t', srcDuration.toFixed(3),
      '-i', opts.absSrc,
      '-vf', vf,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'ultrafast',
      '-crf', '22',
    ];

    if (hasAudio) {
      if (Math.abs(speed - 1) > 0.005) {
        args.push('-af', buildAtempoChain(speed));
      }
      args.push('-c:a', 'aac', '-b:a', '128k');
    } else {
      args.push('-an');
    }

    args.push('-t', duration.toFixed(3), outPath);
    await runFfmpeg(args);
    return outPath;
  })().finally(() => proxyInflight.delete(key));

  proxyInflight.set(key, job);
  return job;
}

export function runFfmpeg(
  args: string[],
  onStderr?: (line: string) => void,
  signal?: AbortSignal,
  cwd?: string
): Promise<Buffer> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const bin = getFfmpegPath();
    const proc = spawn(bin, args, { windowsHide: true, cwd });
    const outChunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => outChunks.push(c));
    let errBuf = '';
    let aborted = false;
    let settled = false;
    let spawnErr: Error | null = null;

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      aborted = true;
      killProcessTree(proc);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      // 长时间导出的进度行会一直累积，只留末尾用于报错
      errBuf = (errBuf + text).slice(-4000);
      if (onStderr) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onStderr(line);
        }
      }
    });

    proc.on('error', (err) => {
      spawnErr = err;
      if (proc.pid === undefined && !settled) {
        settled = true;
        cleanup();
        reject(aborted || signal?.aborted ? createAbortError() : err);
      }
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted || signal?.aborted) {
        reject(createAbortError());
      } else if (spawnErr) {
        reject(spawnErr);
      } else if (code === 0) {
        resolve(Buffer.concat(outChunks));
      } else {
        reject(new Error(`FFmpeg exited with code ${code}:\n${errBuf.slice(-1200)}`));
      }
    });
  });
}

export async function ensureDemoProject(demoDir: string): Promise<string> {
  const mediaDir = path.join(demoDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const clipA = path.join(mediaDir, 'scene_intro.mp4');
  const clipB = path.join(mediaDir, 'scene_detail.mp4');
  const bgm = path.join(mediaDir, 'ambient_bgm.mp3');
  const projectJson = path.join(demoDir, 'project.json');

  // Generate clean, minimalist demo video clips if missing
  if (!fs.existsSync(clipA)) {
    await runFfmpeg([
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=#E8EEF5:s=1280x720:d=5:r=30',
      '-f', 'lavfi',
      '-i', 'sine=frequency=440:duration=5:sample_rate=44100',
      '-vf', "drawbox=x='100+t*140':y=220:w=280:h=280:color=#2563EB@0.85:t=fill,drawbox=x='860-t*90':y=160:w=180:h=180:color=#111827@0.12:t=fill",
      '-af', 'volume=0.06,afade=t=in:st=0:d=0.4,afade=t=out:st=4.4:d=0.6',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'ultrafast',
      '-c:a', 'aac',
      '-shortest',
      clipA,
    ]);
  }

  if (!fs.existsSync(clipB)) {
    await runFfmpeg([
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=#F3EFEA:s=1280x720:d=5:r=30',
      '-f', 'lavfi',
      '-i', 'sine=frequency=523.25:duration=5:sample_rate=44100',
      '-vf', "drawbox=x='200+t*80':y=180:w=360:h=200:color=#0F766E@0.8:t=fill,drawbox=x='640-t*60':y=340:w=220:h=220:color=#EA580C@0.75:t=fill",
      '-af', 'volume=0.06,afade=t=in:st=0:d=0.4,afade=t=out:st=4.4:d=0.6',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'ultrafast',
      '-c:a', 'aac',
      '-shortest',
      clipB,
    ]);
  }

  if (!fs.existsSync(bgm)) {
    await runFfmpeg([
      '-y',
      '-f', 'lavfi',
      '-i', 'sine=frequency=261.63:duration=10:sample_rate=44100',
      '-af', 'volume=0.08,tremolo=f=2:d=0.3,afade=t=in:st=0:d=0.8,afade=t=out:st=8.8:d=1.2',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      bgm,
    ]);
  }

  if (!fs.existsSync(projectJson)) {
    const sample: ProjectData = {
      version: '1.0',
      meta: {
        title: 'JsonCut Demo Cut',
        width: 1280,
        height: 720,
        fps: 30,
        background: '#FFFFFF',
      },
      assets: {
        scene_intro: {
          type: 'video',
          src: './media/scene_intro.mp4',
          duration: 5,
          width: 1280,
          height: 720,
        },
        scene_detail: {
          type: 'video',
          src: './media/scene_detail.mp4',
          duration: 5,
          width: 1280,
          height: 720,
        },
        ambient_bgm: {
          type: 'audio',
          src: './media/ambient_bgm.mp3',
          duration: 10,
        },
      },
      tracks: [
        {
          id: 'track_video_1',
          type: 'video',
          name: '主视频轨',
          clips: [
            {
              id: 'clip_intro',
              name: '开场画面',
              assetId: 'scene_intro',
              start: 0,
              duration: 4.2,
              trimStart: 0.2,
              volume: 0.8,
              transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
            },
            {
              id: 'clip_detail',
              name: '细节展示',
              assetId: 'scene_detail',
              start: 4.2,
              duration: 4.5,
              trimStart: 0,
              volume: 0.8,
              transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
            },
          ],
        },
        {
          id: 'track_text_1',
          type: 'text',
          name: '字幕轨',
          clips: [
            {
              id: 'txt_title',
              name: '主标题',
              text: 'AI 写 JSON，你来随手微调',
              start: 0.4,
              duration: 3.4,
              transform: { x: 0, y: 220, scale: 1, opacity: 1 },
              style: {
                fontSize: 44,
                fontWeight: 600,
                color: '#111827',
                backgroundColor: 'rgba(255,255,255,0.88)',
                padding: 16,
                borderRadius: 12,
                align: 'center',
              },
            },
            {
              id: 'txt_second',
              name: '副标题',
              text: '双击文字直接改，拖时间轴立刻写回 JSON',
              start: 4.6,
              duration: 3.6,
              transform: { x: 0, y: 220, scale: 1, opacity: 1 },
              style: {
                fontSize: 38,
                fontWeight: 500,
                color: '#FFFFFF',
                backgroundColor: 'rgba(17,24,39,0.82)',
                padding: 14,
                borderRadius: 12,
                align: 'center',
              },
            },
          ],
        },
        {
          id: 'track_audio_1',
          type: 'audio',
          name: '背景音乐',
          clips: [
            {
              id: 'bgm_main',
              name: 'Ambient BGM',
              assetId: 'ambient_bgm',
              start: 0,
              duration: 8.7,
              trimStart: 0,
              volume: 0.5,
              fadeIn: 0.5,
              fadeOut: 1.0,
            },
          ],
        },
      ],
      annotations: [
        {
          id: 'note_1',
          time: 4.2,
          clipId: 'clip_detail',
          text: '两个片段切换处有点生硬，可让 AI 调整节奏或缩短前段 0.3s',
          resolved: false,
        },
      ],
    };
    fs.writeFileSync(projectJson, JSON.stringify(sample, null, 2), 'utf-8');
  }

  return projectJson;
}

function isWideChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x1f300
  );
}

function estimateCharWidth(ch: string, fontSize: number): number {
  if (isWideChar(ch)) return fontSize;
  if (ch === ' ' || ch === '\t') return fontSize * 0.3;
  if ("ilI1.,:;'!|`".includes(ch)) return fontSize * 0.34;
  if ('WMmw@%&'.includes(ch)) return fontSize * 0.82;
  if (ch >= 'A' && ch <= 'Z') return fontSize * 0.65;
  return fontSize * 0.55;
}

function wrapDrawtextText(
  text: string,
  canvasWidth: number,
  fontSize: number,
  boxBorder: number
): string {
  const maxWidth = Math.max(fontSize * 2, canvasWidth * 0.86 - boxBorder * 2);
  const paragraphs = text.split(/\r?\n/);
  const resultLines: string[] = [];

  for (const paragraph of paragraphs) {
    if (!paragraph) {
      resultLines.push('');
      continue;
    }

    // Split into CJK/wide single-char tokens, whitespace runs, and ASCII word runs
    const tokens: string[] = [];
    let buf = '';
    let bufKind: 'space' | 'word' | null = null;
    for (const ch of paragraph) {
      if (isWideChar(ch)) {
        if (buf) {
          tokens.push(buf);
          buf = '';
          bufKind = null;
        }
        tokens.push(ch);
      } else if (/\s/.test(ch)) {
        if (bufKind !== 'space' && buf) {
          tokens.push(buf);
          buf = '';
        }
        buf += ch;
        bufKind = 'space';
      } else {
        if (bufKind !== 'word' && buf) {
          tokens.push(buf);
          buf = '';
        }
        buf += ch;
        bufKind = 'word';
      }
    }
    if (buf) tokens.push(buf);

    let curLine = '';
    let curWidth = 0;

    const pushCurrentLine = () => {
      resultLines.push(curLine.trimEnd());
      curLine = '';
      curWidth = 0;
    };

    for (const token of tokens) {
      let tokenWidth = 0;
      for (const ch of token) tokenWidth += estimateCharWidth(ch, fontSize);

      const isSpaceToken = /^\s+$/.test(token);
      if (curLine === '' && isSpaceToken) continue;

      if (curWidth + tokenWidth <= maxWidth + 0.01) {
        curLine += token;
        curWidth += tokenWidth;
        continue;
      }

      if (curLine.length > 0) {
        pushCurrentLine();
      }
      if (isSpaceToken) continue;

      if (tokenWidth > maxWidth) {
        // Hard-wrap an exceptionally long unbroken token character by character
        for (const ch of token) {
          const cw = estimateCharWidth(ch, fontSize);
          if (curLine.length > 0 && curWidth + cw > maxWidth + 0.01) {
            pushCurrentLine();
          }
          curLine += ch;
          curWidth += cw;
        }
      } else {
        curLine = token;
        curWidth = tokenWidth;
      }
    }

    if (curLine.length > 0) {
      resultLines.push(curLine.trimEnd());
    }
  }

  return resultLines.join('\n');
}

export function parseColorToFfmpeg(color: string | undefined, fallback = 'white'): string {
  if (!color) return fallback;
  if (color === 'transparent') return 'black@0.0';
  const rgba = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (rgba) {
    const hex = [rgba[1], rgba[2], rgba[3]]
      .map((n) => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0'))
      .join('');
    const alpha = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    return `0x${hex}@${alpha.toFixed(2)}`;
  }
  const hex = color.trim().match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
  // FFmpeg 不认 #000 这样的简写
  if (hex) return `0x${hex.length < 6 ? hex.replace(/./g, '$&$&') : hex}`;
  // 剩下的只放行颜色名；渐变、hsl() 等写法交给 FFmpeg 会让整个导出失败
  return /^[a-z]+$/i.test(color.trim()) ? color.trim() : fallback;
}

function findSystemFont(): string {
  const candidates = [
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/msyhbd.ttc',
    'C:/Windows/Fonts/simhei.ttf',
    'C:/Windows/Fonts/arial.ttf',
  ];
  for (const font of candidates) {
    if (fs.existsSync(font)) {
      return font.replace(/:/g, '\\:');
    }
  }
  return '';
}

export function timelineDuration(project: ProjectData): number {
  let total = 0;
  for (const track of project.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) total = Math.max(total, clip.start + clip.duration);
  }
  return total > 0 ? total : 1;
}

/** libx264 的 yuv420p 要求宽高为偶数 */
export function evenSize(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

export interface Composition {
  inputs: string[];
  filters: string[];
  videoLabel: string;
  audioLabels: string[];
  totalDuration: number;
}

export interface CompositionOptions {
  width: number;
  height: number;
  /** 放临时文件的目录，调用方负责删除 */
  workDir: string;
  /** 只合成这一时刻的画面（须对齐到帧），省略则合成整条时间线 */
  frameTime?: number;
  signal?: AbortSignal;
}

/** 单帧模式下在目标时刻之前多解码这么多素材秒数，保证能取到「当时停留的那一帧」 */
const FRAME_PREROLL = 0.5;

/** 成片导出与单帧预览共用的滤镜图，两者画面因此一致。素材用相对路径时以 projectDir 为工作目录 */
export async function buildComposition(
  project: ProjectData,
  projectDir: string,
  opts: CompositionOptions
): Promise<Composition> {
  const { width, height, signal, frameTime } = opts;
  const { fps, background } = project.meta;
  const scaleFactorX = width / project.meta.width;
  const scaleFactorY = height / project.meta.height;
  const totalDuration = timelineDuration(project);
  const isFrame = frameTime !== undefined;
  const throwIfAborted = () => {
    if (signal?.aborted) throw createAbortError();
  };
  const isLive = (start: number, length: number) =>
    !isFrame || (frameTime >= start - TIME_EPS && frameTime < start + length - TIME_EPS);
  const between = (start: number, end: number) =>
    `gte(t,${(start - TIME_EPS).toFixed(4)})*lt(t,${(end - TIME_EPS).toFixed(4)})`;
  // 单帧模式只合成此刻在场的内容，不需要再按时间开关；老版 FFmpeg 的 overlay 在末帧上会误判 enable
  const during = (start: number, end: number) => (isFrame ? '' : `:enable='${between(start, end)}'`);
  // 工程目录内的素材用相对路径：片段很多时命令行也不会超过 Windows 上限
  const inputPath = (abs: string) => {
    const rel = path.relative(projectDir, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `.${path.sep}${rel}` : abs;
  };

  // 叠化时上一片段的末帧要垫在下面（判定与预览一致：同轨相接、间隔不超过 0.06 秒），否则会从背景色闪一下
  const videoClips = project.tracks
    .filter((t) => t.type === 'video' && !t.hidden)
    .flatMap((track) => {
      const sorted = [...track.clips].sort((a, b) => a.start - b.start);
      return sorted.map((clip, i) => {
        const next = sorted[i + 1];
        const dissolve = next?.transitionIn?.type === 'dissolve' ? Math.min(next.duration, next.transitionIn.duration) : 0;
        const joined = dissolve > 0.01 && Math.abs(clip.start + clip.duration - next.start) <= 0.06;
        return { track, clip, holdUntil: joined ? next.start + dissolve : 0 };
      });
    })
    .filter(({ clip, holdUntil }) =>
      clip.duration > 0 && isLive(clip.start, Math.max(clip.duration, holdUntil - clip.start))
    );
  // 解码线程按输入数成倍占内存
  const threadArgs = videoClips.length > 16 ? ['-threads', '1'] : [];

  const graph: FilterGraph = { inputs: [], inputCount: 0, filters: [], video: 'vbase', seq: 0 };
  const audioLabels: string[] = [];
  const bgHex = parseColorToFfmpeg(background, '0xFFFFFF');
  graph.filters.push(
    isFrame
      ? `color=c=${bgHex}:s=${width}x${height}:d=${(2 / fps).toFixed(4)}:r=${fps},settb=AVTB,setpts=PTS+${frameTime.toFixed(6)}/TB[vbase]`
      : `color=c=${bgHex}:s=${width}x${height}:d=${totalDuration.toFixed(3)}:r=${fps}[vbase]`
  );

  // 1. 视频与图片轨（含视频自带声音）
  for (const { track, clip: source, holdUntil } of videoClips) {
    // 旧写法 motion 换成等价的关键帧，后面只有一条路径
    const clip = bakeMotion(source);
    throwIfAborted();
    if (!clip.assetId) continue;
    const asset = project.assets[clip.assetId];
    if (!asset?.src) continue;
    const absSrc = path.resolve(projectDir, asset.src);
    if (!fs.existsSync(absSrc)) continue;

    // GIF 走动图解复用器：不认 -loop，也没有自带声音
    const isGif = /\.gif$/i.test(absSrc);
    const isStill = asset.type === 'image' && !isGif;
    const isImage = asset.type === 'image' || isGif;
    const speed = isImage ? 1 : Math.max(0.25, Math.min(4, clip.speed ?? 1));
    const trimStart = isImage ? 0 : Math.max(0, clip.trimStart ?? 0);
    // 停留在末帧的阶段，单帧只需要解出最后那一帧
    const offset = isFrame ? Math.max(0, Math.min(frameTime - clip.start, clip.duration - 1e-4)) : 0;
    // 提前 1ms，避免小数误差把起点那一帧丢掉
    const seek = trimStart > 0.001 ? trimStart - 0.001 : 0;
    /** 本路输入第一帧对应的片段内时间（秒） */
    let firstLocal = 0;
    let timing = 'setpts=PTS-STARTPTS';
    const inputIndex = graph.inputCount++;

    if (isStill) {
      let length = clip.duration;
      if (isFrame) {
        firstLocal = Math.floor(offset * fps + 1e-6) / fps;
        // fps 滤镜会吞掉最后一帧，多给两帧
        length = 4 / fps;
        timing = `setpts=PTS-STARTPTS+${firstLocal.toFixed(6)}/TB`;
      }
      graph.inputs.push('-loop', '1', '-framerate', String(fps), '-t', length.toFixed(3), '-i', inputPath(absSrc));
    } else if (isGif) {
      // 帧间隔不固定，单帧也从头解到目标时刻
      const length = isFrame ? offset + FRAME_PREROLL : clip.duration;
      graph.inputs.push('-ignore_loop', '0', '-t', length.toFixed(3), '-i', inputPath(absSrc));
    } else {
      let from = seek;
      let length = clip.duration * speed + 0.5;
      const srcFps = isFrame && offset * speed > FRAME_PREROLL * 2 ? (await probeMedia(absSrc)).fps : 0;
      if (srcFps > 0) {
        // 对齐到素材帧网格再跳，时间轴与从片段开头解码完全一致
        const f0 = Math.ceil(seek * srcFps - 1e-4) / srcFps;
        const s = f0 + Math.floor((offset * speed - FRAME_PREROLL) * srcFps) / srcFps;
        from = s - 0.001;
        length = FRAME_PREROLL * 2;
        firstLocal = (s - f0) / speed;
        timing = `setpts=PTS+${(s - f0 - 0.001).toFixed(6)}/TB`;
      } else if (isFrame) {
        length = offset * speed + FRAME_PREROLL;
      }
      graph.inputs.push(
        ...threadArgs,
        ...(from > 0 ? ['-ss', from.toFixed(6)] : []),
        '-t', length.toFixed(3),
        '-i', inputPath(absSrc)
      );
    }

    const speedPart = Math.abs(speed - 1) > 0.005 ? `,setpts=PTS/${speed.toFixed(4)}` : '';
    const extraFilter = clip.ffmpegFilter?.trim() ? `,${clip.ffmpegFilter.trim()}` : '';
    const n = graph.seq++;
    const firstFrame = Math.round(firstLocal * fps);
    // 逐帧变化的片段先对齐到帧网格，第 k 帧就是片段内第 k/fps 秒
    const onGrid = `,fps=${fps}:start_time=${(firstFrame / fps).toFixed(6)}`;
    const moving = (['x', 'y', 'scale', 'rotation'] as const).some((p) => isMoving(clip, p));
    const fading = isMoving(clip, 'opacity');
    const maskMoving = MASK_PARAMS.some((p) => isMoving(clip, p));
    const { x, y, scale, rotation, opacity } = transformAt(clip, 0);

    /** 缩放到位、还没移动和旋转的画面；蒙版在这一步盖上去 */
    let fit: string;
    /** 之后的移动、旋转、透明度 */
    let place = '';
    let box: { width: number; height: number; scale: number };
    let overlayX = '(W-w)/2';
    let overlayY = '(H-h)/2';
    if (moving) {
      const scales = keyframesOf(clip, 'scale')?.map((k) => k.v) ?? [scale];
      const maxScale = Math.max(...scales);
      // 放大时保留素材自己多出来的清晰度，不做无用的提前放大
      const info = await probeMedia(absSrc);
      const spare = info.width && info.height ? Math.max(info.width / width, info.height / height) : 1;
      const pictureScale = Math.max(0.01, Math.min(maxScale, Math.max(1, Math.min(2, spare))));
      const frameW = evenSize(width * Math.max(1, pictureScale)) + 4;
      const frameH = evenSize(height * Math.max(1, pictureScale)) + 4;
      // 四周留一圈透明边：perspective 会把最外一圈像素拖成长条
      fit =
        `${onGrid},scale=${evenSize(width * pictureScale)}:${evenSize(height * pictureScale)}:force_original_aspect_ratio=decrease,format=yuva420p` +
        `,pad=${frameW}:${frameH}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
      place = `,${movingFilter(clip, { pictureScale, kx: scaleFactorX, ky: scaleFactorY, fps, firstFrame })}`;
      box = { width: frameW, height: frameH, scale: pictureScale * scaleFactorX };
    } else {
      const normDeg = ((rotation % 360) + 360) % 360;
      const rad = ((rotation * Math.PI) / 180).toFixed(6);
      box = { width: evenSize(width * scale), height: evenSize(height * scale), scale: scale * scaleFactorX };
      fit =
        `${fading || maskMoving ? onGrid : ''},scale=${box.width}:${box.height}:force_original_aspect_ratio=decrease,format=rgba` +
        (clip.mask ? `,pad=${box.width}:${box.height}:(ow-iw)/2:(oh-ih)/2:color=0x00000000` : '');
      if (normDeg > 0.01 && normDeg < 359.99) place = `,rotate=a=${rad}:ow='rotw(${rad})':oh='roth(${rad})':fillcolor=0x00000000`;
      overlayX += `+(${Math.round(x * scaleFactorX)})`;
      overlayY += `+(${Math.round(y * scaleFactorY)})`;
    }
    if (!fading && opacity < 0.999) place += `,format=rgba,colorchannelmixer=aa=${opacity.toFixed(2)}`;

    const vFades: string[] = [];
    const transType = clip.transitionIn?.type ?? 'none';
    const transDur = Math.min(clip.duration, Math.max(0, clip.transitionIn?.duration ?? 0));
    if (transType === 'dissolve' && transDur > 0.01) {
      vFades.push(`fade=t=in:st=0:d=${transDur.toFixed(3)}:alpha=1`);
    } else if (transType === 'fadeblack' && transDur > 0.01) {
      vFades.push(`fade=t=in:st=0:d=${transDur.toFixed(3)}:color=black`);
    } else if (clip.fadeIn && clip.fadeIn > 0) {
      vFades.push(`fade=t=in:st=0:d=${Math.min(clip.duration, clip.fadeIn).toFixed(3)}:alpha=1`);
    }
    if (clip.fadeOut && clip.fadeOut > 0) {
      const outSt = Math.max(0, clip.duration - clip.fadeOut);
      vFades.push(
        `fade=t=out:st=${outSt.toFixed(3)}:d=${Math.min(clip.duration, clip.fadeOut).toFixed(3)}:alpha=1`
      );
    }
    const vFadeStr = vFades.length ? `,${vFades.join(',')}` : '';

    // 要停在末帧的片段先截到自身时长，免得多解码出来的画面继续走
    const holdTrim = holdUntil ? `,trim=end=${(clip.duration - TIME_EPS).toFixed(4)}` : '';
    // 整体提前 0.1 毫秒：时间戳取整误差不能让正好落在帧点上的画面晚一帧
    let picture = `[${inputIndex}:v]settb=AVTB,${timing}${speedPart}${extraFilter}${fit}`;
    const mask = await drawMask(clip, {
      ...box,
      fps,
      at: isFrame ? Math.floor(offset * fps + 1e-6) / fps : undefined,
      output: path.join(opts.workDir, `mask${n}`),
      ffmpeg: getFfmpegPath(),
      signal,
    });
    if (mask) {
      const maskIndex = graph.inputCount++;
      graph.inputs.push('-i', mask.file);
      picture = multiplyAlpha(graph, picture, `mask${n}`, {
        // 蒙版早四分之一帧，时间戳取整后也不会配到前一帧；只有一张图时一直沿用
        source: `[${maskIndex}:v]${mask.animated ? `settb=1/${fps * 4},setpts=N*4-1,` : ''}format=gray`,
      });
    }
    picture += place;
    if (fading) {
      const seconds = (isFrame ? offset - firstLocal : clip.duration) + 1;
      picture = multiplyAlpha(graph, picture, `alpha${n}`, {
        // 早两帧开始，配对时不会缺第一帧
        source: `color=c=black:s=16x16:r=${fps}:d=${seconds.toFixed(3)},setpts=PTS+(${firstFrame - 2}),format=gray,geq=lum='255*${paramExpr(clip, 'opacity', 'T')}'`,
        flags: 'neighbor',
      });
    }
    graph.filters.push(
      `${picture}${vFadeStr}${holdTrim},settb=AVTB,setpts=PTS+${(clip.start - 0.0001).toFixed(6)}/TB[vc${n}]`
    );
    graph.filters.push(
      `[${graph.video}][vc${n}]overlay=x=${overlayX}:y=${overlayY}${during(clip.start, holdUntil || clip.start + clip.duration)}:eof_action=${holdUntil ? 'repeat' : 'pass'}[vout${n}]`
    );
    graph.video = `vout${n}`;

    if (transType === 'flash' && transDur > 0.01 && isLive(clip.start, transDur)) {
      const f = graph.seq++;
      graph.filters.push(
        `color=c=white:s=${width}x${height}:d=${transDur.toFixed(3)}:r=${fps},format=rgba,fade=t=out:st=0:d=${transDur.toFixed(3)}:alpha=1,settb=AVTB,setpts=PTS+${clip.start.toFixed(6)}/TB[fl${f}]`
      );
      graph.filters.push(
        `[${graph.video}][fl${f}]overlay=x=0:y=0${during(clip.start, clip.start + transDur)}:eof_action=pass[vfl${f}]`
      );
      graph.video = `vfl${f}`;
    }

    if (!isFrame && asset.type === 'video' && !isGif && !track.muted && isAudible(clip)) {
      throwIfAborted();
      const hasAudio = await probeHasAudio(absSrc, signal);
      throwIfAborted();
      if (hasAudio) audioLabels.push(audioChain(graph, inputIndex, clip, speed));
    }
  }

  // 2. 字幕轨
  const subtitles: SubtitleItem[] = project.tracks
    .filter((t) => t.type === 'text' && !t.hidden)
    .flatMap((track, trackIndex) => track.clips.map((clip) => ({ clip, trackIndex })))
    .filter(({ clip }) => clip.text && clip.duration > 0 && isLive(clip.start, clip.duration));
  throwIfAborted();
  const rendered = await appendSubtitleLayers(graph, subtitles, {
    width,
    height,
    projectWidth: project.meta.width,
    projectHeight: project.meta.height,
    fps,
    workDir: opts.workDir,
    frameTime,
    signal,
  });
  if (!rendered) appendDrawtext(graph, subtitles, project, opts, between);

  // 3. 音频轨
  const audioTracks = isFrame ? [] : project.tracks.filter((t) => t.type === 'audio' && !t.muted && !t.hidden);
  for (const track of audioTracks) {
    for (const clip of track.clips) {
      throwIfAborted();
      if (!clip.assetId || !(clip.duration > 0)) continue;
      const asset = project.assets[clip.assetId];
      if (!asset?.src) continue;
      const absSrc = path.resolve(projectDir, asset.src);
      if (!fs.existsSync(absSrc)) continue;

      const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      const trimStart = Math.max(0, clip.trimStart ?? 0);
      const inputIndex = graph.inputCount++;
      graph.inputs.push(
        ...(trimStart > 0.001 ? ['-ss', (trimStart - 0.001).toFixed(6)] : []),
        '-t', (clip.duration * speed + 0.5).toFixed(3),
        '-i', inputPath(absSrc)
      );
      audioLabels.push(audioChain(graph, inputIndex, clip, speed));
    }
  }
  throwIfAborted();

  graph.filters.push(`[${graph.video}]format=yuv420p[vfinal]`);
  return { inputs: graph.inputs, filters: graph.filters, videoLabel: '[vfinal]', audioLabels, totalDuration };
}

const isAudible = (clip: Clip) => isMoving(clip, 'volume') || paramAt(clip, 'volume', 0) > 0.001;

/** 把画面已有的透明度乘上一张灰度图（素材自带的透明部分要保留）。返回未收尾的滤镜链 */
function multiplyAlpha(graph: FilterGraph, picture: string, id: string, mask: { source: string; flags?: string }): string {
  graph.filters.push(`${picture},format=yuva420p,split[${id}a][${id}b]`);
  graph.filters.push(`[${id}b]alphaextract,format=gray[${id}c]`);
  graph.filters.push(`${mask.source}[${id}m]`);
  if (mask.flags) {
    // scale2ref 让灰度图跟上画面的实际尺寸
    graph.filters.push(`[${id}m][${id}c]scale2ref=flags=${mask.flags}[${id}n][${id}d]`);
    graph.filters.push(`[${id}d][${id}n]blend=all_mode=multiply:shortest=1[${id}e]`);
  } else {
    graph.filters.push(`[${id}c][${id}m]blend=all_mode=multiply[${id}e]`);
  }
  return `[${id}a][${id}e]alphamerge`;
}

function audioChain(graph: FilterGraph, inputIndex: number, clip: Clip, speed: number): string {
  const delayMs = Math.max(0, Math.round(clip.start * 1000));
  const label = `ac${graph.seq++}`;
  const tempoPart = Math.abs(speed - 1) > 0.005 ? `,${buildAtempoChain(speed)}` : '';
  const fades: string[] = [];
  if (clip.fadeIn && clip.fadeIn > 0) {
    fades.push(`afade=t=in:st=0:d=${Math.min(clip.duration, clip.fadeIn).toFixed(3)}`);
  }
  if (clip.fadeOut && clip.fadeOut > 0) {
    const outStart = Math.max(0, clip.duration - clip.fadeOut);
    fades.push(`afade=t=out:st=${outStart.toFixed(3)}:d=${Math.min(clip.duration, clip.fadeOut).toFixed(3)}`);
  }
  const fadeStr = fades.length ? `,${fades.join(',')}` : '';
  // 音量逐块计算，块切小一点听不出台阶
  const volumePart = isMoving(clip, 'volume')
    ? `asetnsamples=n=256:p=0,volume=volume='${paramExpr(clip, 'volume', 't')}':eval=frame`
    : `volume=${paramAt(clip, 'volume', 0).toFixed(3)}`;
  graph.filters.push(
    `[${inputIndex}:a]atrim=end=${(clip.duration * speed).toFixed(3)},asetpts=PTS-STARTPTS${tempoPart},${volumePart}${fadeStr},adelay=${delayMs}|${delayMs}[${label}]`
  );
  return `[${label}]`;
}

/** 没有浏览器时的字幕绘制：样式从简，动画只保留透明度与位移 */
function appendDrawtext(
  graph: FilterGraph,
  items: SubtitleItem[],
  project: ProjectData,
  opts: CompositionOptions,
  between: (start: number, end: number) => string
): void {
  const scaleFactorX = opts.width / project.meta.width;
  const scaleFactorY = opts.height / project.meta.height;
  const fontFile = findSystemFont();
  // 路径里的冒号是滤镜参数分隔符
  const filterPath = (p: string) => p.replace(/\\/g, '/').replace(/:/g, '\\:');
  for (const { clip } of items) {
    const n = graph.seq++;
    const fontSize = Math.max(
      1,
      Math.round((clip.style?.fontSize ?? 42) * paramAt(clip, 'scale', 0) * scaleFactorY)
    );
    const fontColor = parseColorToFfmpeg(clip.style?.color, '0x111827');
    const boxColor = parseColorToFfmpeg(clip.style?.backgroundColor, '0xFFFFFF@0.88');
    const boxBorder = Math.round((clip.style?.padding ?? 14) * scaleFactorY);
    const local = `(t-${clip.start.toFixed(4)})`;
    const place = (param: 'x' | 'y', factor: number) =>
      isMoving(clip, param)
        ? `(${paramExpr(clip, param, local)})*${factor.toFixed(5)}`
        : String(Math.round(paramAt(clip, param, 0) * factor));
    const fontPart = fontFile ? `fontfile='${fontFile}':` : '';
    const hasBg = clip.style?.backgroundColor !== 'transparent';
    // 文字走文件且关闭展开：引号、百分号、换行都不用转义
    const textFile = path.join(opts.workDir, `text${n}.txt`);
    fs.writeFileSync(textFile, wrapDrawtextText(clip.text ?? '', opts.width, fontSize, hasBg ? boxBorder : 0), 'utf-8');
    const boxPart = hasBg ? `:box=1:boxcolor=${boxColor}:boxborderw=${boxBorder}` : '';
    const rawStroke = (clip.style?.strokeWidth ?? 0) * scaleFactorY;
    // drawtext 只收整数描边，细描边不能被舍成 0
    const strokePart =
      rawStroke > 0
        ? `:borderw=${Math.max(1, Math.round(rawStroke))}:bordercolor=${parseColorToFfmpeg(clip.style?.strokeColor, '0x000000')}`
        : '';
    const anim = animationTerms(clip, 't');
    const move = (terms: Term[], factor: number) =>
      terms.length ? `+${termTree(terms, 't')}*${factor.toFixed(5)}` : '';
    const opacity = isMoving(clip, 'opacity') ? `(${paramExpr(clip, 'opacity', local)})` : paramAt(clip, 'opacity', 0);
    const alphaPart =
      anim.fade.length || typeof opacity === 'string' || opacity < 0.999
        ? `:alpha='${opacity}*(1-${termTree(anim.fade, 't')})'`
        : '';
    graph.filters.push(
      `[${graph.video}]drawtext=${fontPart}textfile='${filterPath(textFile)}':expansion=none:fontsize=${fontSize}:fontcolor=${fontColor}${boxPart}${strokePart}${alphaPart}:x='(w-text_w)/2+(${place('x', scaleFactorX)})${move(anim.dx, scaleFactorX)}':y='(h-text_h)/2+(${place('y', scaleFactorY)})${move(anim.dy, scaleFactorY)}':enable='${between(clip.start, clip.start + clip.duration)}'[vdt${n}]`
    );
    graph.video = `vdt${n}`;
  }
}

/** Windows 命令行上限约 32K，滤镜图过长时改从文件读取 */
export function filterArgs(filters: string[], workDir: string): string[] {
  const graph = filters.join(';');
  if (graph.length <= 8000) return ['-filter_complex', graph];
  const file = path.join(workDir, 'filters.txt');
  fs.writeFileSync(file, filters.join(';\n'), 'utf-8');
  return ['-filter_complex_script', file];
}

export function makeWorkDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-render-'));
}

/** 字幕图层用放大过的时间戳拼接，默认的时间戳纠错会把长间隔当成损坏丢掉 */
export const GLOBAL_ARGS = ['-dts_error_threshold', '1000000000'];

export async function exportProjectToMp4(
  project: ProjectData,
  projectDir: string,
  outputPath: string,
  onProgress?: (percent: number) => void,
  preset: ExportPreset = 'standard',
  options?: ExportProjectOptions
): Promise<void> {
  const signal = options?.signal;
  const emitStage = (stage: ExportStage, label: string, percent: number) => {
    options?.onStage?.(stage, label, percent);
    onProgress?.(percent);
  };

  if (signal?.aborted) {
    throw createAbortError();
  }

  let width = project.meta.width;
  let height = project.meta.height;
  if (preset === 'draft' && Math.max(width, height) > 1280) {
    const ratio = 1280 / Math.max(width, height);
    width *= ratio;
    height *= ratio;
  }
  width = evenSize(width);
  height = evenSize(height);
  const totalDuration = timelineDuration(project);
  const target = path.resolve(outputPath);
  // 先写到旁边的临时文件：取消或失败时，上一次导出的成片不受影响
  const partial = `${target.replace(/\.mp4$/i, '')}.part.mp4`;
  const cwd = path.resolve(projectDir);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  emitStage('preparing', '准备工程与音轨', 2);

  const workDir = makeWorkDir();
  try {
    const comp = await buildComposition(project, cwd, { width, height, workDir, signal });
    const filterParts = comp.filters;
    const audioLabels = comp.audioLabels;
    const args: string[] = ['-y', ...GLOBAL_ARGS, ...comp.inputs];
    let mapArgs: string[];

    if (audioLabels.length === 1) {
      mapArgs = ['-map', comp.videoLabel, '-map', audioLabels[0], '-c:a', 'aac', '-b:a', '192k'];
    } else if (audioLabels.length > 1) {
      if (supportsAmixNormalize(getFfmpegPath())) {
        filterParts.push(
          `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:normalize=0[aout]`
        );
      } else {
        // FFmpeg <4.4 lacks amix normalize=0; pad inputs beyond totalDuration so amix scales constantly by 1/N, then restore with volume=N
        const wholeLen = Math.ceil((totalDuration + 0.5) * 44100);
        const paddedLabels: string[] = [];
        for (let i = 0; i < audioLabels.length; i++) {
          const pLabel = `ap${i}`;
          filterParts.push(
            `${audioLabels[i]}aresample=44100,apad=whole_len=${wholeLen}[${pLabel}]`
          );
          paddedLabels.push(`[${pLabel}]`);
        }
        filterParts.push(
          `${paddedLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest,volume=${audioLabels.length}[aout]`
        );
      }
      mapArgs = ['-map', comp.videoLabel, '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'];
    } else {
      mapArgs = ['-map', comp.videoLabel, '-an'];
    }

    const x264Preset = preset === 'draft' ? 'ultrafast' : preset === 'high' ? 'medium' : 'fast';
    const crf = preset === 'draft' ? '25' : preset === 'high' ? '16' : '20';

    args.push(
      ...filterArgs(filterParts, workDir),
      ...mapArgs,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      x264Preset,
      '-crf',
      crf,
      '-movflags',
      '+faststart',
      '-t',
      totalDuration.toFixed(3),
      partial
    );

    emitStage('rendering', '渲染编码 MP4', 5);

    await runFfmpeg(
      args,
      (line) => {
        const match = line.match(/time=(\d+):(\d+):([\d.]+)/);
        if (match) {
          const secs = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
          const pct = Math.min(98, Math.max(5, Math.round(5 + (secs / totalDuration) * 93)));
          emitStage('rendering', '渲染编码 MP4', pct);
        }
      },
      signal,
      cwd
    );

    if (signal?.aborted) {
      throw createAbortError();
    }

    await replaceFile(partial, target);
    emitStage('finalizing', '写入封装完成', 99);
    if (onProgress) onProgress(100);
  } catch (err) {
    await unlinkWithRetry(partial);
    throw err;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
