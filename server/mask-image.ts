/** 把蒙版画成灰度图或灰度视频，交给 FFmpeg 乘进画面的透明度（老版 geq 逐像素算太慢，多线程下还会算错） */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { MASK_PARAMS } from '../src/utils/keyframes.ts';
import { maskAt, maskGeometry, rasterMask } from '../src/utils/mask.ts';
import { isMoving } from './keyframe-expr.ts';
import type { Clip } from './types.ts';

export interface MaskImage {
  file: string;
  /** true = 逐帧变化的视频，第 k 帧是片段内第 k/fps 秒；false = 一张图 */
  animated: boolean;
}

interface MaskRequest {
  /** 画面所在的框，蒙版图铺满它 */
  width: number;
  height: number;
  /** 工程像素 → 框里的像素 */
  scale: number;
  fps: number;
  /** 只要这一刻（片段内秒数） */
  at?: number;
  /** 输出路径，不含扩展名 */
  output: string;
  ffmpeg: string;
  signal?: AbortSignal;
}

export async function drawMask(clip: Clip, req: MaskRequest): Promise<MaskImage | null> {
  if (!maskAt(clip, 0)) return null;
  const animated = req.at === undefined && MASK_PARAMS.some((p) => isMoving(clip, p));
  const { width: w, height: h, scale } = req;
  const draw = (t: number) => Buffer.from(rasterMask(maskGeometry(maskAt(clip, t)!, scale), w, h).buffer);

  if (!animated) {
    const file = `${req.output}.pgm`;
    await fs.promises.writeFile(file, Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), draw(req.at ?? 0)]));
    return { file, animated };
  }

  const file = `${req.output}.nut`;
  const proc = spawn(
    req.ffmpeg,
    ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-r', String(req.fps), '-i', '-', '-c:v', 'ffv1', path.basename(file)],
    { windowsHide: true, cwd: path.dirname(file), stdio: ['pipe', 'ignore', 'pipe'] }
  );
  let err = '';
  proc.stderr.on('data', (c: Buffer) => (err = (err + c).slice(-2000)));
  const closed = new Promise<number | null>((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', resolve);
  });
  closed.catch(() => {});
  // FFmpeg 提前退出时写入会报 EPIPE，真正的原因在 stderr 里
  let broken = false;
  proc.stdin.on('error', () => (broken = true));

  let key = '';
  let frame: Buffer | null = null;
  const frames = Math.ceil(clip.duration * req.fps) + 1;
  for (let k = 0; k < frames && !broken; k++) {
    if (req.signal?.aborted) {
      proc.kill('SIGKILL');
      await closed;
      throw Object.assign(new Error('Export cancelled'), { name: 'AbortError' });
    }
    const t = k / req.fps;
    const now = JSON.stringify(maskAt(clip, t));
    // 没变的帧重复用；写出去的缓冲区还在排队，不能就地改
    if (!frame || now !== key) frame = draw(t);
    key = now;
    if (!proc.stdin.write(frame)) {
      await Promise.race([new Promise((r) => proc.stdin.once('drain', r)), closed]);
    }
  }
  proc.stdin.end();
  const code = await closed;
  if (code !== 0) throw new Error(`画蒙版失败：${err.trim() || `FFmpeg 退出码 ${code}`}`);
  return { file, animated };
}
