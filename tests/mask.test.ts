import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { exportProjectToMp4, getFfmpegPath } from '../server/ffmpeg.ts';
import { describeProject, reframe, splitClip, updateClip } from '../server/project-ops.ts';
import { renderProjectFrame } from '../server/render-frame.ts';
import { validateProject } from '../server/validate.ts';
import { defaultMask, maskAt, maskGeometry, rasterMask, withMask } from '../src/utils/mask.ts';
import { setParams, toggleKeyframes } from '../src/utils/keyframes.ts';
import type { Clip, ClipMask, ProjectData } from '../src/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-mask-test-'));
process.env.JSONCUT_DATA_DIR = path.join(dir, 'data');
const W = 640;
const H = 360;
const FPS = 30;

function ffmpeg(args: string[], input?: Buffer): Buffer {
  const res = spawnSync(getFfmpegPath(), ['-v', 'error', '-y', ...args], { input, cwd: dir, maxBuffer: 1 << 28 });
  assert.equal(res.status, 0, String(res.stderr));
  return res.stdout;
}
const clip = (extra: Partial<Clip> = {}): Clip => ({ id: 'a', assetId: 'white', start: 0, duration: 1, ...extra });
const project = (...clips: Clip[]): ProjectData => ({
  version: '1.0',
  meta: { title: '测试', width: W, height: H, fps: FPS, background: '#000000' },
  assets: {
    white: { type: 'image', src: './white.png', width: W, height: H },
    square: { type: 'image', src: './square.png', width: 100, height: 100 },
    half: { type: 'image', src: './half.png', width: W, height: H },
    film: { type: 'video', src: './film.mp4', width: W, height: H, duration: 2 },
  },
  tracks: [{ id: 'v', type: 'video', name: 'v', clips }],
  annotations: [],
});
const gray = (buf: Buffer, frame: number) => buf.subarray(frame * W * H, (frame + 1) * W * H);
const at = (img: Uint8Array, x: number, y: number) => img[Math.round(H / 2 + y) * W + Math.round(W / 2 + x)];
async function exported(p: ProjectData): Promise<Buffer> {
  const out = path.join(dir, 'out.mp4');
  await exportProjectToMp4(p, dir, out, undefined, 'high');
  return ffmpeg(['-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
}
const still = async (p: ProjectData, t: number) =>
  ffmpeg(['-i', '-', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], await renderProjectFrame(p, dir, t));
const raster = (mask: ClipMask, scale = 1, w = W, h = H) => rasterMask(maskGeometry(maskAt(clip({ mask }), 0)!, scale), w, h);
/** 两张图平均差多少、差得多的像素占几成 */
function compare(a: Uint8Array, b: Uint8Array) {
  let sum = 0;
  let far = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    sum += d;
    if (d > 40) far++;
  }
  return { mean: sum / a.length, far: far / a.length };
}

before(() => {
  ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H}`, '-frames:v', '1', 'white.png']);
  ffmpeg(['-f', 'lavfi', '-i', 'color=white:s=100x100', '-frames:v', '1', 'square.png']);
  // 左半边透明
  ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H},format=rgba,geq=r=255:g=255:b=255:a='if(lt(X,W/2),0,255)'`, '-frames:v', '1', 'half.png']);
  // 每帧亮度不同，帧率与工程不一样
  ffmpeg(['-f', 'lavfi', '-i', `color=black:s=${W}x${H}:r=24:d=2,format=gray,geq=lum='100+N*3'`, '-pix_fmt', 'yuv420p', 'film.mp4']);
});
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

test('四种形状：里外、方向、反转、羽化宽度', () => {
  const linear = raster({ type: 'linear', y: 20 });
  assert.deepEqual([at(linear, 0, 10), at(linear, -300, -170), at(linear, 0, 30)], [255, 255, 0]);
  // 顺时针转 90 度后留右边
  const turned = raster({ type: 'linear', rotation: 90 });
  assert.deepEqual([at(turned, 50, 0), at(turned, -50, 0)], [255, 0]);
  const mirror = raster({ type: 'mirror', height: 100 });
  assert.deepEqual([at(mirror, 300, 45), at(mirror, 0, 55), at(mirror, 0, -55)], [255, 0, 0]);
  const circle = raster({ type: 'circle', x: 40, width: 300, height: 100 });
  assert.deepEqual([at(circle, 40 + 145, 0), at(circle, 40 + 155, 0), at(circle, 40, 45), at(circle, 40, 55), at(circle, 40 + 120, 40)], [255, 0, 255, 0, 0]);
  const rect = raster({ type: 'rect', width: 300, height: 100, radius: 40 });
  assert.deepEqual([at(rect, 145, 0), at(rect, 147, 47), at(rect, 100, 47)], [255, 0, 255]);
  const invert = raster({ type: 'rect', width: 300, height: 100, radius: 40, invert: true });
  assert.ok(rect.every((v, i) => v + invert[i] === 255));
  // 羽化 80：边线上一半，往里往外各 40 基本到头
  const soft = raster({ type: 'mirror', height: 200, feather: 80 });
  const edge = [60, 80, 100, 120, 140].map((y) => (at(soft, 0, y - 1) + at(soft, 0, y)) / 2);
  assert.ok(edge[0] > 245 && Math.abs(edge[2] - 127.5) < 2 && edge[4] < 10, edge.join());
  assert.ok(Math.abs(edge[1] + edge[3] - 255) < 3);
});

test('整块填充与逐像素计算结果一致；羽化等于高斯模糊', () => {
  // 同一形状错开几个像素，分块位置就不同
  for (const mask of [
    { type: 'circle', width: 251, height: 133, rotation: 33, feather: 12 },
    { type: 'rect', width: 301, height: 77, radius: 30, rotation: -20, feather: 0 },
    { type: 'rect', width: 20, height: 20, feather: 100 },
  ] satisfies ClipMask[]) {
    const a = raster(mask);
    const b = raster({ ...mask, x: 5, y: 7 });
    for (let y = -150; y < 150; y++) for (let x = -250; x < 250; x++) assert.ok(Math.abs(at(a, x, y) - at(b, x + 5, y + 7)) <= 1, `${mask.type} ${x},${y}`);
  }
  const shape: ClipMask = { type: 'rect', width: 220, height: 120, radius: 40 };
  fs.writeFileSync(path.join(dir, 'hard.gray'), raster(shape));
  const blurred = ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-i', 'hard.gray', '-vf', 'gblur=sigma=15:steps=6', '-f', 'rawvideo', '-']);
  const diff = compare(raster({ ...shape, feather: 60 }), blurred);
  assert.ok(diff.mean < 1, JSON.stringify(diff));
});

test('成片：蒙版盖在画面自己身上，随画面移动、缩放、旋转', async () => {
  const mask: ClipMask = { type: 'rect', x: 40, y: -20, width: 200, height: 100, rotation: 10, feather: 0, radius: 20 };
  const plain = await exported(project(clip({ mask })));
  assert.equal(plain.length, W * H * FPS);
  for (const k of [0, 15, 29]) {
    const d = compare(gray(plain, k), raster(mask));
    assert.ok(d.mean < 1.5 && d.far < 0.004, `第 ${k} 帧 ${JSON.stringify(d)}`);
  }
  // 画面缩到一半、右移 60、转 90 度：蒙版中心 (40,-20)/2 转 90 度 → (10,20)，再右移
  const transform = { x: 60, y: 0, scale: 0.5, rotation: 90 };
  const expected = raster({ type: 'rect', x: 70, y: 20, width: 100, height: 50, rotation: 100, radius: 10 });
  const fixed = compare(gray(await exported(project(clip({ mask, transform }))), 10), expected);
  assert.ok(fixed.mean < 1.5 && fixed.far < 0.006, JSON.stringify(fixed));
  // 换成走逐帧路径，结果一样
  const keyframes = { x: [{ t: 0, v: 60 }, { t: 0.5, v: 60 }, { t: 1, v: 160 }] };
  const moving = await exported(project(clip({ mask, transform, keyframes })));
  const d = compare(gray(moving, 10), expected);
  assert.ok(d.mean < 1.5 && d.far < 0.006, JSON.stringify(d));
});

test('成片：素材比画幅小、自带透明、和不透明度动画叠在一起', async () => {
  // 100×100 的图放进 640×360 画布会放大到 360×360，两侧空着
  const wide = gray(await exported(project(clip({ assetId: 'square', mask: { type: 'mirror', height: 100 } }))), 5);
  assert.ok(at(wide, 170, 0) > 250 && at(wide, 190, 0) < 5 && at(wide, 0, 60) < 5);
  const half = gray(await exported(project(clip({ assetId: 'half', mask: { type: 'circle', width: 200, height: 200 } }))), 5);
  assert.ok(at(half, 50, 0) > 250 && at(half, -50, 0) < 5 && at(half, 150, 0) < 5);
  const fade = await exported(
    project(clip({ mask: { type: 'circle', width: 200, height: 200 }, keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1, ease: 'linear' }] } }))
  );
  assert.ok(Math.abs(at(gray(fade, 15), 0, 0) - 128) < 6 && at(gray(fade, 15), 150, 0) < 5);
});

test('蒙版关键帧：逐帧位置正确，画面帧不错位，单帧预览一致', async () => {
  const mask: ClipMask = { type: 'circle', width: 100, height: 100 };
  const keyframes: Clip['keyframes'] = {
    maskX: [{ t: 0, v: -200 }, { t: 1, v: 200, ease: 'linear' }],
    maskWidth: [{ t: 0, v: 100 }, { t: 0.5, v: 200, ease: 'hold' }],
  };
  const p = project(clip({ assetId: 'film', mask, keyframes }));
  const film = await exported(p);
  assert.equal(film.length, W * H * FPS);
  for (const k of [0, 7, 14, 15, 29]) {
    const f = gray(film, k);
    const lit = [...Array(W).keys()].filter((x) => f[(H / 2) * W + x] > 50);
    const center = (lit[0] + lit[lit.length - 1] + 1) / 2 - W / 2;
    assert.ok(Math.abs(center - (-200 + (400 * k) / 30)) < 1.6, `第 ${k} 帧中心 ${center}`);
    assert.ok(Math.abs(lit.length - (k < 15 ? 100 : 200)) < 4, `第 ${k} 帧宽 ${lit.length}`);
    // 24 帧素材放进 30 帧工程：取到的是当时那一帧
    const shown = at(f, center, 0);
    const wanted = 100 + Math.floor((k / 30) * 24 + 1e-6) * 3;
    assert.ok(Math.abs(shown - wanted) < 7, `第 ${k} 帧亮度 ${shown}，应为 ${wanted}`);
  }
  for (const k of [7, 20]) {
    const d = compare(await still(p, k / FPS), gray(film, k));
    assert.ok(d.mean < 1.5 && d.far < 0.004, `单帧 ${k}：${JSON.stringify(d)}`);
  }
});

test('叠化时上一段停在末帧，蒙版也停住', async () => {
  const mask: ClipMask = { type: 'rect', width: 100, height: 360 };
  const a = clip({ mask, keyframes: { maskX: [{ t: 0, v: -200 }, { t: 1, v: -100, ease: 'linear' }] } });
  const b = clip({ id: 'b', start: 1, transitionIn: { type: 'dissolve', duration: 0.6 }, mask: { type: 'rect', x: 200, width: 100, height: 360 } });
  const f = gray(await exported(project(a, b)), 36);
  assert.ok(at(f, -103, 0) > 240, String(at(f, -103, 0)));
  assert.ok(at(f, 200, 0) > 50 && at(f, 200, 0) < 130 && at(f, 60, 0) < 5);
});

test('编辑：换形状留住位置，去掉时清关键帧，切开、改画幅后不走样', () => {
  const base = clip({ mask: { type: 'circle', x: 30, width: 120, height: 80, feather: 10 } });
  assert.deepEqual(defaultMask('rect', { width: W, height: H }, base.mask), { type: 'rect', x: 30, y: 0, width: 120, height: 80, feather: 10 });
  const animated = setParams(toggleKeyframes(base, ['maskX', 'maskY'], 0, FPS), { maskX: 90 }, 0.5, FPS);
  assert.deepEqual(animated.keyframes?.maskX, [{ t: 0, v: 30 }, { t: 0.5, v: 90 }]);
  const cleared = withMask(animated, undefined);
  assert.ok(!cleared.mask && !cleared.keyframes);
  // 没有关键帧的参数直接改在 mask 上
  assert.equal(setParams(animated, { maskFeather: 40 }, 0.5, FPS).mask?.feather, 40);

  const parts = splitClip(project(animated), 'a', 0.25).project.tracks[0].clips;
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(maskAt(parts[1], 0)!.x - maskAt(animated, 0.25)!.x) < 0.11);

  // 640×360 → 360×640：画面缩到 360/640，蒙版跟着缩
  const small = reframe(project(animated), { width: 360, height: 640 }, 'fit').project.tracks[0].clips[0];
  assert.deepEqual([small.mask!.width, small.mask!.height, small.mask!.feather], [67.5, 45, 5.6]);
  assert.deepEqual(small.keyframes?.maskX?.map((k) => k.v), [16.9, 50.6]);
});

test('命令写法：补全默认大小，挡住写错的值', async () => {
  const p = project(clip());
  const set = (patch: Record<string, unknown>) => updateClip(p, 'a', patch as Partial<Clip>).project;
  const made = set({ mask: { type: 'circle' } });
  assert.deepEqual(made.tracks[0].clips[0].mask, { type: 'circle', x: 0, y: 0, width: 216, height: 216 });
  assert.match(describeProject(made, 'x.json'), /蒙版=圆形/);
  const moved = updateClip(made, 'a', { mask: { feather: 30 } } as Partial<Clip>).project.tracks[0].clips[0];
  assert.deepEqual([moved.mask?.type, moved.mask?.width, moved.mask?.feather], ['circle', 216, 30]);
  assert.throws(() => set({ mask: { type: 'heart' } }), /linear.*rect/);
  assert.throws(() => set({ mask: { type: 'circle', width: -5 } }), /width/);
  assert.throws(() => set({ mask: { x: 5 } }), /type/);
  assert.equal(updateClip(made, 'a', { mask: null } as unknown as Partial<Clip>).project.tracks[0].clips[0].mask, undefined);

  const codes = async (mask: unknown, keyframes?: Clip['keyframes']) => {
    const bad = project(clip({ mask: mask as ClipMask, keyframes }));
    return (await validateProject(bad, dir)).map((i) => i.code);
  };
  assert.ok(!(await codes({ type: 'rect', width: 10, height: 10 })).some((c) => c.startsWith('mask')));
  assert.ok((await codes({ type: 'star' })).includes('mask-invalid'));
  assert.ok((await codes({ type: 'rect', feather: 'big' })).includes('mask-invalid'));
  assert.ok((await codes(undefined, { maskX: [{ t: 0, v: 1 }, { t: 1, v: 5 }] })).includes('mask-missing'));
});
