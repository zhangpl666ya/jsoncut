// 画面对照实验的公共部分：测试卡的几何、调用 FFmpeg、限量并行
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '..', '..');
export const ffmpeg =
  process.env.FFMPEG_PATH?.trim() || createRequire(path.join(root, 'package.json'))('@ffmpeg-installer/ffmpeg').path;

export const FPS = 30;
export const CANVASES = [
  { name: '16x9', width: 1920, height: 1080 },
  { name: '9x16', width: 1080, height: 1920 },
  { name: '1x1', width: 1080, height: 1080 },
];

/** 只用中性灰：两边的 YUV 矩阵不同时，几何测量不受影响。颜色差异单独由 color 窗口量 */
export const GREY = { background: '#303030', plate: '#707070', card: '#F0F0F0', ink: '#101010', light: '#C0C0C0' };

/**
 * 测试卡：白色矩形放在素材正中，里面 2×6 个方格写帧号。
 * 尺寸按素材短边 1080 写死（三种素材的短边都是 1080），坐标全用偶数，边缘不会落在半个色度像素上。
 */
export const CARD = { width: 648, height: 388, margin: 48, cols: 6, rows: 2, pitchX: 92, pitchY: 146, cellW: 72, cellH: 110, padX: 10, padY: 18 };
export const CELLS = Array.from({ length: CARD.cols * CARD.rows }, (_, i) => ({
  x: CARD.margin + (i % CARD.cols) * CARD.pitchX + CARD.padX,
  y: CARD.margin + Math.floor(i / CARD.cols) * CARD.pitchY + CARD.padY,
}));
/** 前 10 格是帧号的格雷码（相邻两帧只差一格，叠帧时也认得出），后 2 格是帧号奇偶和它的反相，保证总有一黑一白 */
export const codeOf = (n) => {
  const gray = n ^ (n >> 1);
  return [...Array.from({ length: 10 }, (_, k) => (gray >> k) & 1), n & 1, 1 - (n & 1)];
};

/** color 窗口的色块，6 列 2 行铺满 1920x1080 */
export const PATCHES = [
  [0, 0, 0], [64, 64, 64], [128, 128, 128], [192, 192, 192], [255, 255, 255], [96, 96, 96],
  [220, 40, 40], [40, 200, 60], [50, 70, 220], [220, 210, 50], [40, 200, 210], [210, 60, 200],
];

export function run(args, { cwd, bin = ffmpeg, env, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, cwd, env, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => (err += c));
    p.on('error', reject);
    p.on('close', (code) =>
      code === 0 ? resolve({ out: Buffer.concat(out), err }) : reject(new Error(`${path.basename(bin)} 退出码 ${code}：${err.trim().slice(-1500)}`))
    );
    if (input) {
      p.stdin.on('error', () => {});
      p.stdin.end(input);
    }
  });
}

/** 同时最多跑 limit 个 */
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    })
  );
  return results;
}

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
export const seconds = (from) => ((performance.now() - from) / 1000).toFixed(1);

/** 产物不许落进仓库 */
export function workDirArg(usage) {
  const arg = process.argv[2];
  if (!arg || arg.startsWith('-')) {
    console.error(usage);
    process.exit(2);
  }
  const dir = path.resolve(arg);
  const rel = path.relative(root, dir);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    console.error(`工作目录不能放在仓库里：${dir}`);
    process.exit(2);
  }
  return dir;
}
