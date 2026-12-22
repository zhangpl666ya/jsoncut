import fs from 'node:fs';
import path from 'node:path';
import {
  GLOBAL_ARGS,
  buildComposition,
  evenSize,
  filterArgs,
  makeWorkDir,
  runFfmpeg,
  timelineDuration,
} from './ffmpeg.ts';
import { renderLabels } from './text-render.ts';
import type { ProjectData } from './types.ts';

export interface FrameOptions {
  /** 输出宽度，默认取工程宽度；高度按比例 */
  width?: number;
  signal?: AbortSignal;
}

/** 用与成片导出完全相同的滤镜图渲染某一时刻的画面，返回 PNG。只解码该时刻涉及的素材。 */
export async function renderProjectFrame(
  project: ProjectData,
  projectDir: string,
  time: number,
  opts?: FrameOptions
): Promise<Buffer> {
  const { fps } = project.meta;
  const width = evenSize(project.meta.width);
  const height = evenSize(project.meta.height);
  // 对齐到成片的帧网格；超出总时长取最后一帧
  const last = Math.max(0, Math.ceil(timelineDuration(project) * fps - 1e-4) - 1);
  const frame = Math.min(last, Math.max(0, Math.floor((Number(time) || 0) * fps + 1e-4)));
  const dir = path.resolve(projectDir);
  const workDir = makeWorkDir();
  try {
    const comp = await buildComposition(project, dir, {
      width,
      height,
      workDir,
      frameTime: frame / fps,
      signal: opts?.signal,
    });
    let label = comp.videoLabel;
    // 先按成片分辨率合成再缩小，缩略图与成片才一致
    if (opts?.width && evenSize(opts.width) !== width) {
      comp.filters.push(`${label}scale=${evenSize(opts.width)}:-2[vsmall]`);
      label = '[vsmall]';
    }
    return await runFfmpeg(
      [
        '-v', 'error',
        ...GLOBAL_ARGS,
        ...comp.inputs,
        ...filterArgs(comp.filters, workDir),
        '-map', label,
        '-frames:v', '1',
        '-f', 'image2pipe',
        '-vcodec', 'png',
        '-',
      ],
      undefined,
      opts?.signal,
      dir
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export interface ContactSheetOptions {
  /** 抽帧数量，默认 12；与 times 二选一 */
  count?: number;
  times?: number[];
  /** 每格宽度，默认 480 */
  cellWidth?: number;
  columns?: number;
  signal?: AbortSignal;
}

/** 均匀覆盖全片，并挪开片段切换与字幕动画的瞬间 */
function pickTimes(project: ProjectData, count: number): number[] {
  const total = timelineDuration(project);
  const { fps } = project.meta;
  const unstable: Array<[number, number]> = [];
  for (const track of project.tracks) {
    if (track.hidden || track.type === 'audio') continue;
    for (const clip of track.clips) {
      const end = clip.start + clip.duration;
      const anim = clip.animation;
      const animLength = anim?.duration ?? 0.35;
      const lead = Math.max(
        0.12,
        clip.transitionIn && clip.transitionIn.type !== 'none' ? clip.transitionIn.duration : 0,
        clip.fadeIn ?? 0,
        anim?.in && anim.in !== 'none' ? animLength : 0
      );
      const trail = Math.max(0.12, clip.fadeOut ?? 0, anim?.out && anim.out !== 'none' ? animLength : 0);
      unstable.push([clip.start - 0.08, clip.start + lead], [end - trail, end + 0.08]);
    }
  }
  const busy = (t: number) => unstable.some(([a, b]) => t > a && t < b);
  const step = total / count;
  return Array.from({ length: count }, (_, i) => {
    const mid = (i + 0.5) * step;
    let t = mid;
    // 在自己的分段内由近及远找稳定时刻
    for (let d = 0.05; busy(t) && d < step / 2; d += 0.05) {
      if (!busy(mid + d)) t = mid + d;
      else if (!busy(mid - d)) t = mid - d;
    }
    return Number((Math.floor(Math.min(t, total - 1 / fps) * fps) / fps).toFixed(3));
  });
}

function timecode(t: number): string {
  const tenths = Math.round(t * 10);
  const m = Math.floor(tenths / 600);
  return `${String(m).padStart(2, '0')}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/** 一张图看完整条时间线：每格左上角标注时间码 */
/** 自动列数：在好认的宽度范围里挑空格子最少的 */
function autoColumns(count: number, portrait: boolean): number {
  const choices = portrait ? (count <= 6 ? [count] : [6, 5, 4]) : count <= 3 ? [count] : count === 4 ? [2] : [4, 3];
  const empty = (c: number) => (c - (count % c)) % c;
  return choices.reduce((best, c) => (empty(c) < empty(best) ? c : best));
}

export async function renderContactSheet(
  project: ProjectData,
  projectDir: string,
  opts?: ContactSheetOptions
): Promise<{ png: Buffer; times: number[] }> {
  const { width, height } = project.meta;
  const times = opts?.times?.length
    ? opts.times
    : pickTimes(project, Math.max(1, Math.min(64, Math.round(opts?.count ?? 12))));
  const portrait = height > width;
  const cellW = evenSize(opts?.cellWidth ?? (portrait ? 270 : 480));
  const cellH = evenSize((cellW * height) / width);
  const cells: Buffer[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, times.length) }, async () => {
      while (next < times.length) {
        const i = next++;
        cells[i] = await renderProjectFrame(project, projectDir, times[i], { width: cellW, signal: opts?.signal });
      }
    })
  );
  return { png: await composeGrid(cells, times, { cellW, cellH, columns: opts?.columns, signal: opts?.signal }), times };
}

/** 把若干画面拼成一张带时间码的图 */
export async function composeGrid(
  cells: Buffer[],
  times: number[],
  opts: { cellW: number; cellH: number; columns?: number; signal?: AbortSignal }
): Promise<Buffer> {
  const { cellW, cellH } = opts;
  const columns = Math.max(1, Math.min(times.length, Math.round(opts.columns ?? autoColumns(times.length, cellH > cellW))));
  const rows = Math.ceil(times.length / columns);
  const gap = 8;
  const fontSize = Math.max(12, Math.round(cellW / 26));

  const workDir = makeWorkDir();
  try {
    cells.forEach((png, i) => fs.writeFileSync(path.join(workDir, `cell${i}.png`), png));
    const texts = times.map(timecode);
    const labels = await renderLabels(texts, fontSize, opts.signal);

    const compose = (mode: 'png' | 'drawtext' | 'none') => {
      const inputs: string[] = [];
      const filters = [
        `color=c=0x1F2937:s=${columns * (cellW + gap) + gap}x${rows * (cellH + gap) + gap}:d=1:r=1[g0]`,
      ];
      let count = 0;
      let step = 0;
      let current = 'g0';
      const chain = (make: (from: string, to: string) => string) => {
        const out = `g${++step}`;
        filters.push(make(current, out));
        current = out;
      };
      const add = (file: string, x: number, y: number, size?: string) => {
        inputs.push('-i', file);
        const index = count++;
        if (size) filters.push(`[${index}:v]scale=${size}[s${index}]`);
        chain((from, to) => `[${from}][${size ? `s${index}` : `${index}:v`}]overlay=${x}:${y}[${to}]`);
      };
      times.forEach((_, i) => {
        const x = gap + (i % columns) * (cellW + gap);
        const y = gap + Math.floor(i / columns) * (cellH + gap);
        add(path.join(workDir, `cell${i}.png`), x, y, `${cellW}:${cellH}`);
        if (mode === 'png') add(labels![i], x + 8, y + 8);
        if (mode === 'drawtext') {
          chain(
            (from, to) =>
              `[${from}]drawtext=text='${texts[i].replace(/:/g, '\\:')}':fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=5:x=${x + 12}:y=${y + 12}[${to}]`
          );
        }
      });
      return runFfmpeg(
        ['-v', 'error', ...inputs, ...filterArgs(filters, workDir), '-map', `[${current}]`, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'],
        undefined,
        opts.signal
      );
    };

    if (labels) return await compose('png');
    // 系统没有任何字体时 drawtext 会失败，宁可不标时间码也要出图
    return await compose('drawtext').catch((err) => {
      if (opts.signal?.aborted) throw err;
      return compose('none');
    });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
