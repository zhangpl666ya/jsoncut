import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import type { ExportPreset, ExportStage, ProjectData } from './types.ts';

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
  const localAppData = process.env.LOCALAPPDATA || os.tmpdir();
  const hash = crypto
    .createHash('md5')
    .update(`${filePath}:${stat.mtimeMs}:${count}`)
    .digest('hex')
    .slice(0, 14);
  const thumbDir = path.join(localAppData, 'JsonCut', 'thumb-cache', hash);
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

  const localAppData = process.env.LOCALAPPDATA || os.tmpdir();
  const proxyDir = path.join(localAppData, 'JsonCut', 'proxy-cache');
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

function runFfmpeg(
  args: string[],
  onStderr?: (line: string) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const bin = getFfmpegPath();
    const proc = spawn(bin, args, { windowsHide: true });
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
      errBuf += text;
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
        resolve();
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

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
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

function parseColorToFfmpeg(color: string | undefined, fallback = 'white'): string {
  if (!color) return fallback;
  const rgba = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (rgba) {
    const hex = [rgba[1], rgba[2], rgba[3]]
      .map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'))
      .join('');
    const alpha = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    return `0x${hex}@${alpha.toFixed(2)}`;
  }
  if (color.startsWith('#')) {
    return `0x${color.slice(1)}`;
  }
  return color;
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

  const { fps, background } = project.meta;
  let width = project.meta.width;
  let height = project.meta.height;
  if (preset === 'draft' && Math.max(width, height) > 1280) {
    const ratio = 1280 / Math.max(width, height);
    width = Math.max(2, Math.round((width * ratio) / 2) * 2);
    height = Math.max(2, Math.round((height * ratio) / 2) * 2);
  }
  const scaleFactorX = width / project.meta.width;
  const scaleFactorY = height / project.meta.height;

  let totalDuration = 0;
  for (const track of project.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) {
      totalDuration = Math.max(totalDuration, clip.start + clip.duration);
    }
  }
  if (totalDuration <= 0) totalDuration = 1;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  emitStage('preparing', '准备工程与音轨', 2);

  try {
    const inputs: string[] = [];
    let inputCount = 0;
    const filterParts: string[] = [];
    const audioLabels: string[] = [];

    const bgHex = parseColorToFfmpeg(background, '0xFFFFFF');
    filterParts.push(
      `color=c=${bgHex}:s=${width}x${height}:d=${totalDuration.toFixed(3)}:r=${fps}[vbase]`
    );
    let currentVideo = 'vbase';
    let stepIdx = 0;

    // 1. Video & Image tracks (with speed, ffmpegFilter, fadeIn/fadeOut, and native video audio mixing!)
    const videoTracks = project.tracks.filter((t) => t.type === 'video' && !t.hidden);
    for (const track of videoTracks) {
      for (const clip of track.clips) {
        if (signal?.aborted) throw createAbortError();
        if (!clip.assetId) continue;
        const asset = project.assets[clip.assetId];
        if (!asset) continue;
        const absSrc = path.isAbsolute(asset.src)
          ? asset.src
          : path.resolve(projectDir, asset.src);
        if (!fs.existsSync(absSrc)) continue;

        const inputIndex = inputCount++;
        if (asset.type === 'image') {
          inputs.push('-loop', '1', '-t', clip.duration.toFixed(3), '-i', absSrc);
        } else {
          inputs.push('-i', absSrc);
        }

        const speed = asset.type === 'image' ? 1 : Math.max(0.25, Math.min(4, clip.speed ?? 1));
        const trimStart = asset.type === 'image' ? 0 : Math.max(0, clip.trimStart ?? 0);
        const trimEnd = trimStart + clip.duration * speed;
        const baseScale = clip.transform?.scale ?? 1;
        const baseX = (clip.transform?.x ?? 0) * scaleFactorX;
        const baseY = (clip.transform?.y ?? 0) * scaleFactorY;

        const motionFromScale = clip.motion?.from?.scale ?? baseScale;
        const motionToScale = clip.motion?.to?.scale ?? motionFromScale;
        const motionFromX = ((clip.motion?.from?.x ?? 0) * scaleFactorX) + baseX;
        const motionToX = ((clip.motion?.to?.x ?? (clip.motion?.from?.x ?? 0)) * scaleFactorX) + baseX;
        const motionFromY = ((clip.motion?.from?.y ?? 0) * scaleFactorY) + baseY;
        const motionToY = ((clip.motion?.to?.y ?? (clip.motion?.from?.y ?? 0)) * scaleFactorY) + baseY;

        const hasScaleAnim = Math.abs(motionToScale - motionFromScale) > 0.002;
        const hasPanAnim =
          Math.abs(motionToX - motionFromX) > 0.5 || Math.abs(motionToY - motionFromY) > 0.5;
        const useEase = (clip.motion?.easing ?? 'easeInOut') === 'easeInOut';

        const staticScale = hasScaleAnim ? Math.min(motionFromScale, motionToScale) : motionFromScale;
        const scaledW = Math.max(2, Math.round((width * staticScale) / 2) * 2);
        const scaledH = Math.max(2, Math.round((height * staticScale) / 2) * 2);
        const opacity = clip.transform?.opacity ?? 1;
        const rotationDeg = clip.transform?.rotation ?? 0;
        const normDeg = ((rotationDeg % 360) + 360) % 360;
        const hasRotation = normDeg > 0.01 && normDeg < 359.99;
        const rotationRad = (rotationDeg * Math.PI) / 180;
        const rotateFilter = hasRotation
          ? `,rotate=a=${rotationRad.toFixed(6)}:ow='rotw(${rotationRad.toFixed(6)})':oh='roth(${rotationRad.toFixed(6)})':fillcolor=0x00000000`
          : '';
        const xOffset = Math.round(motionFromX);
        const yOffset = Math.round(motionFromY);

        const clipLabel = `vc${stepIdx}`;
        const nextVideo = `vout${stepIdx}`;
        stepIdx++;

        const ptsSpeed =
          Math.abs(speed - 1) > 0.005 ? `(PTS-STARTPTS)/${speed.toFixed(4)}` : 'PTS-STARTPTS';
        const extraFilter = clip.ffmpegFilter?.trim() ? `,${clip.ffmpegFilter.trim()}` : '';
        const alphaFilter =
          opacity < 0.999 ? `,format=rgba,colorchannelmixer=aa=${opacity.toFixed(2)}` : ',format=rgba';

        // Build smooth zoompan filter chain when start/end scale differ
        let scaleOrZoomPart = `,scale=${scaledW}:${scaledH}:force_original_aspect_ratio=decrease`;
        if (hasScaleAnim) {
          const totalFrames = Math.max(2, Math.round(clip.duration * fps));
          const z0 = Math.max(1, motionFromScale / Math.max(0.1, staticScale));
          const z1 = Math.max(1, motionToScale / Math.max(0.1, staticScale));
          const pExpr = `min(max(in/${totalFrames},0),1)`;
          const eExpr = useEase ? `(${pExpr}*${pExpr}*(3-2*${pExpr}))` : pExpr;
          const zExpr = `${z0.toFixed(4)}+(${(z1 - z0).toFixed(4)})*${eExpr}`;
          const upW = Math.max(2, Math.round((scaledW * 2) / 2) * 2);
          const upH = Math.max(2, Math.round((scaledH * 2) / 2) * 2);
          scaleOrZoomPart = `,fps=${fps},scale=${upW}:${upH}:force_original_aspect_ratio=decrease,pad=${upW}:${upH}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,zoompan=z='${zExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${scaledW}x${scaledH}:fps=${fps}`;
        }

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

        let overlayXExpr = `(W-w)/2+(${xOffset})`;
        let overlayYExpr = `(H-h)/2+(${yOffset})`;
        if (hasPanAnim) {
          const durSafe = Math.max(0.05, clip.duration).toFixed(3);
          const pT = `clip((t-${clip.start.toFixed(3)})/${durSafe},0,1)`;
          const eT = useEase ? `(${pT}*${pT}*(3-2*${pT}))` : pT;
          overlayXExpr = `'(W-w)/2+(${motionFromX.toFixed(1)}+(${(motionToX - motionFromX).toFixed(1)})*${eT})'`;
          overlayYExpr = `'(H-h)/2+(${motionFromY.toFixed(1)}+(${(motionToY - motionFromY).toFixed(1)})*${eT})'`;
        }

        filterParts.push(
          `[${inputIndex}:v]trim=start=${trimStart.toFixed(3)}:end=${trimEnd.toFixed(3)},setpts=${ptsSpeed}${extraFilter}${scaleOrZoomPart}${alphaFilter}${rotateFilter}${vFadeStr},setpts=PTS+${clip.start.toFixed(3)}/TB[${clipLabel}]`
        );
        filterParts.push(
          `[${currentVideo}][${clipLabel}]overlay=x=${overlayXExpr}:y=${overlayYExpr}:enable='between(t,${clip.start.toFixed(3)},${(clip.start + clip.duration).toFixed(3)})':eof_action=pass[${nextVideo}]`
        );
        currentVideo = nextVideo;

        if (transType === 'flash' && transDur > 0.01) {
          const flLabel = `fl${stepIdx}`;
          const flOut = `vfl${stepIdx}`;
          stepIdx++;
          filterParts.push(
            `color=c=white:s=${width}x${height}:d=${transDur.toFixed(3)}:r=${fps},format=rgba,fade=t=out:st=0:d=${transDur.toFixed(3)}:alpha=1,setpts=PTS+${clip.start.toFixed(3)}/TB[${flLabel}]`
          );
          filterParts.push(
            `[${currentVideo}][${flLabel}]overlay=x=0:y=0:enable='between(t,${clip.start.toFixed(3)},${(clip.start + transDur).toFixed(3)})':eof_action=pass[${flOut}]`
          );
          currentVideo = flOut;
        }

        // Mix video clip's own audio track if present and not muted (Preview-Export Parity!)
        if (asset.type === 'video' && !track.muted && (clip.volume ?? 1) > 0.001) {
          if (signal?.aborted) throw createAbortError();
          const hasAudio = await probeHasAudio(absSrc, signal);
          if (signal?.aborted) throw createAbortError();
          if (hasAudio) {
            const vol = clip.volume ?? 1;
            const delayMs = Math.max(0, Math.round(clip.start * 1000));
            const aLabel = `vac${stepIdx++}`;
            const tempoPart = Math.abs(speed - 1) > 0.005 ? `,${buildAtempoChain(speed)}` : '';
            const aFades: string[] = [];
            if (clip.fadeIn && clip.fadeIn > 0) {
              aFades.push(`afade=t=in:st=0:d=${Math.min(clip.duration, clip.fadeIn).toFixed(3)}`);
            }
            if (clip.fadeOut && clip.fadeOut > 0) {
              const outSt = Math.max(0, clip.duration - clip.fadeOut);
              aFades.push(
                `afade=t=out:st=${outSt.toFixed(3)}:d=${Math.min(clip.duration, clip.fadeOut).toFixed(3)}`
              );
            }
            const aFadeStr = aFades.length ? `,${aFades.join(',')}` : '';
            filterParts.push(
              `[${inputIndex}:a]atrim=start=${trimStart.toFixed(3)}:end=${trimEnd.toFixed(3)},asetpts=PTS-STARTPTS${tempoPart},volume=${vol.toFixed(3)}${aFadeStr},adelay=${delayMs}|${delayMs}[${aLabel}]`
            );
            audioLabels.push(`[${aLabel}]`);
          }
        }
      }
    }

    // 2. Text tracks (with stroke & multi-line support)
    const fontFile = findSystemFont();
    const textTracks = project.tracks.filter((t) => t.type === 'text' && !t.hidden);
    for (const track of textTracks) {
      for (const clip of track.clips) {
        if (signal?.aborted) throw createAbortError();
        if (!clip.text) continue;
        const nextVideo = `vout${stepIdx++}`;
        const fontSize = Math.round(
          (clip.style?.fontSize ?? 42) * (clip.transform?.scale ?? 1) * scaleFactorY
        );
        const fontColor = parseColorToFfmpeg(clip.style?.color, '0x111827');
        const boxColor = parseColorToFfmpeg(clip.style?.backgroundColor, '0xFFFFFF@0.85');
        const boxBorder = Math.round((clip.style?.padding ?? 12) * scaleFactorY);
        const xOffset = Math.round((clip.transform?.x ?? 0) * scaleFactorX);
        const yOffset = Math.round((clip.transform?.y ?? 0) * scaleFactorY);
        const fontPart = fontFile ? `fontfile='${fontFile}':` : '';
        const hasBg = Boolean(
          clip.style?.backgroundColor && clip.style.backgroundColor !== 'transparent'
        );
        const wrappedText = wrapDrawtextText(clip.text, width, fontSize, hasBg ? boxBorder : 0);
        const escapedText = escapeDrawtext(wrappedText).replace(/\r?\n/g, '\\n');
        const boxPart = hasBg ? `:box=1:boxcolor=${boxColor}:boxborderw=${boxBorder}` : '';
        const strokeW = Math.round((clip.style?.strokeWidth ?? 0) * scaleFactorY);
        const strokePart =
          strokeW > 0
            ? `:borderw=${strokeW}:bordercolor=${parseColorToFfmpeg(clip.style?.strokeColor, '0x000000')}`
            : '';

        filterParts.push(
          `[${currentVideo}]drawtext=${fontPart}text='${escapedText}':fontsize=${fontSize}:fontcolor=${fontColor}${boxPart}${strokePart}:x=(w-text_w)/2+(${xOffset}):y=(h-text_h)/2+(${yOffset}):enable='between(t,${clip.start.toFixed(3)},${(clip.start + clip.duration).toFixed(3)})'[${nextVideo}]`
        );
        currentVideo = nextVideo;
      }
    }

    // 3. Audio tracks (with speed + fadeIn/fadeOut)
    const audioTracks = project.tracks.filter((t) => t.type === 'audio' && !t.muted && !t.hidden);
    for (const track of audioTracks) {
      for (const clip of track.clips) {
        if (signal?.aborted) throw createAbortError();
        if (!clip.assetId) continue;
        const asset = project.assets[clip.assetId];
        if (!asset) continue;
        const absSrc = path.isAbsolute(asset.src)
          ? asset.src
          : path.resolve(projectDir, asset.src);
        if (!fs.existsSync(absSrc)) continue;

        const inputIndex = inputCount++;
        inputs.push('-i', absSrc);

        const speed = Math.max(0.25, Math.min(4, clip.speed ?? 1));
        const trimStart = Math.max(0, clip.trimStart ?? 0);
        const trimEnd = trimStart + clip.duration * speed;
        const vol = clip.volume ?? 1;
        const delayMs = Math.max(0, Math.round(clip.start * 1000));
        const aLabel = `ac${stepIdx++}`;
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

        filterParts.push(
          `[${inputIndex}:a]atrim=start=${trimStart.toFixed(3)}:end=${trimEnd.toFixed(3)},asetpts=PTS-STARTPTS${tempoPart},volume=${vol.toFixed(3)}${fadeStr},adelay=${delayMs}|${delayMs}[${aLabel}]`
        );
        audioLabels.push(`[${aLabel}]`);
      }
    }

    if (signal?.aborted) throw createAbortError();

    const args: string[] = ['-y', ...inputs];
    let mapArgs: string[];

    if (audioLabels.length === 1) {
      mapArgs = ['-map', `[${currentVideo}]`, '-map', audioLabels[0], '-c:a', 'aac', '-b:a', '192k'];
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
      mapArgs = ['-map', `[${currentVideo}]`, '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'];
    } else {
      mapArgs = ['-map', `[${currentVideo}]`, '-an'];
    }

    const x264Preset = preset === 'draft' ? 'ultrafast' : preset === 'high' ? 'medium' : 'fast';
    const crf = preset === 'draft' ? '25' : preset === 'high' ? '16' : '20';

    args.push(
      '-filter_complex',
      filterParts.join(';'),
      ...mapArgs,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      x264Preset,
      '-crf',
      crf,
      '-t',
      totalDuration.toFixed(3),
      outputPath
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
      signal
    );

    if (signal?.aborted) {
      throw createAbortError();
    }

    emitStage('finalizing', '写入封装完成', 99);
    if (onProgress) onProgress(100);
  } catch (err) {
    await unlinkWithRetry(outputPath);
    throw err;
  }
}
