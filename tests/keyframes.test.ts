import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { closeBrowser, findBrowser } from '../server/browser.ts';
import { exportProjectToMp4, getFfmpegPath } from '../server/ffmpeg.ts';
import { describeProject, reframe, splitClip, updateClip } from '../server/project-ops.ts';
import { renderProjectFrame } from '../server/render-frame.ts';
import { validateProject } from '../server/validate.ts';
import {
  bakeMotion,
  easeOfTime,
  keyframeTimes,
  moveKeyframes,
  paramAt,
  parseKeyframes,
  removeKeyframes,
  setEase,
  setParams,
  shiftKeyframes,
  stretchKeyframes,
  toggleKeyframes,
  transformAt,
} from '../src/utils/keyframes.ts';
import type { Clip, ProjectData, Track } from '../src/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-keyframes-test-'));
process.env.JSONCUT_DATA_DIR = path.join(dir, 'data');
const needsBrowser = findBrowser() ? false : '本机没有 Chrome / Edge';
const W = 640;
const H = 360;
const FPS = 30;

function ffmpeg(args: string[], input?: Buffer): Buffer {
  const res = spawnSync(getFfmpegPath(), ['-v', 'error', '-y', ...args], { input, cwd: dir, maxBuffer: 1 << 28 });
  assert.equal(res.status, 0, String(res.stderr));
  return res.stdout;
}

const clip = (extra: Partial<Clip> = {}): Clip => ({ id: 'a', start: 0, duration: 2, ...extra });
function project(clips: Clip[], type: Track['type'] = 'video'): ProjectData {
  return {
    version: '1.0',
    meta: { title: '测试', width: W, height: H, fps: FPS, background: '#000000' },
    assets: {
      white: { type: 'image', src: './white.png', width: W, height: H },
      square: { type: 'image', src: './square.png', width: 100, height: 100 },
      tone: { type: 'audio', src: './tone.wav', duration: 4 },
    },
    tracks: [{ id: type, type, name: type, clips }],
    annotations: [],
  };
}

/** 灰度画面里亮区的外接框、重心，以及重心处的亮度 */
function measure(gray: Buffer) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1, sx = 0, sy = 0, sum = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = gray[y * W + x];
      if (v < 5) continue;
      sx += (x + 0.5) * v;
      sy += (y + 0.5) * v;
      sum += v;
      if (v < 60) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  const at = Math.round(sy / sum) * W + Math.round(sx / sum);
  return { w: x1 - x0 + 1, h: y1 - y0 + 1, cx: sx / sum - W / 2, cy: sy / sum - H / 2, light: gray[at] };
}

async function exportFrames(p: ProjectData, name: string): Promise<(n: number) => Buffer> {
  const out = path.join(dir, name);
  await exportProjectToMp4(p, dir, out, undefined, 'high');
  const raw = ffmpeg(['-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  return (n) => raw.subarray(n * W * H, (n + 1) * W * H);
}
const grayOf = (png: Buffer) => ffmpeg(['-i', '-', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], png);
const close = (actual: number, expected: number, tolerance: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}：实际 ${actual.toFixed(2)}，应接近 ${expected.toFixed(2)}`);

before(() => {
  ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H}`, '-frames:v', '1', 'white.png']);
  ffmpeg(['-f', 'lavfi', '-i', 'color=white:s=100x100', '-frames:v', '1', 'square.png']);
  ffmpeg(['-f', 'lavfi', '-i', 'aevalsrc=0.5*sin(2*PI*440*t):d=4:s=44100', 'tone.wav']);
});

after(async () => {
  await closeBrowser();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('取值：匀速、缓动、突变，首尾之外保持不变', () => {
  const c = clip({
    keyframes: {
      x: [{ t: 0, v: 0 }, { t: 1, v: 100, ease: 'linear' }, { t: 2, v: 300 }],
      opacity: [{ t: 1.5, v: 0, ease: 'hold' }, { t: 0.5, v: 1 }],
    },
  });
  assert.equal(paramAt(c, 'x', -1), 0);
  assert.equal(paramAt(c, 'x', 0.25), 25);
  assert.equal(paramAt(c, 'x', 1.25), 100 + 200 * (0.25 * 0.25 * (3 - 0.5)));
  assert.equal(paramAt(c, 'x', 9), 300);
  assert.equal(paramAt(c, 'opacity', 1.49), 1, '乱序也能用；突变之前不动');
  assert.equal(paramAt(c, 'opacity', 1.5), 0);
});

test('◇ 开关、改值自动记关键帧、挪动与删除', () => {
  let c = clip({ transform: { x: 10, y: 0, scale: 1.2 } });
  c = toggleKeyframes(c, ['x', 'y'], 0.5, FPS);
  assert.deepEqual(c.keyframes, { x: [{ t: 0.5, v: 10 }], y: [{ t: 0.5, v: 0 }] });
  c = setParams(c, { x: 60, scale: 2 }, 1.5, FPS);
  assert.deepEqual(c.keyframes!.x, [{ t: 0.5, v: 10 }, { t: 1.5, v: 60 }]);
  assert.equal(c.transform!.scale, 2, '没有关键帧的参数直接改固定值');
  c = setParams(c, { x: 80 }, 1.51, FPS);
  assert.equal(c.keyframes!.x!.length, 2, '半帧以内算同一个关键帧');
  assert.deepEqual(keyframeTimes(c, FPS), [0.5, 1.5]);

  c = setEase(c, 1.5, 'linear', FPS);
  assert.equal(easeOfTime(c, 1.5, FPS), 'linear');
  assert.equal(easeOfTime(c, 0.5, FPS), undefined, '第一个关键帧没有来路');
  c = toggleKeyframes(c, ['x'], 1, FPS);
  assert.deepEqual(c.keyframes!.x![1], { t: 1, v: 45, ease: 'linear' }, '中途加点取当前值，走法不变');
  c = moveKeyframes(c, 0.5, 0.2, FPS);
  assert.deepEqual([c.keyframes!.x![0].t, c.keyframes!.y![0].t], [0.2, 0.2], '同一时刻的参数一起挪');
  c = removeKeyframes(c, 0.2, FPS);
  assert.equal(c.keyframes!.y, undefined);
  assert.equal(c.keyframes!.x!.length, 2);
  c = toggleKeyframes(toggleKeyframes(c, ['x'], 1, FPS), ['x'], 1.5, FPS);
  assert.equal(c.keyframes, undefined, '最后一个去掉后不留空壳');
  assert.equal(c.transform!.x, 80, '停在最后那个关键帧的值');

  const end = clip({ keyframes: { scale: [{ t: 0, v: 1 }, { t: 2, v: 2 }] } });
  assert.deepEqual(setParams(end, { scale: 3 }, 2 - 1 / FPS, FPS).keyframes!.scale![1], { t: 2, v: 3 }, '停在末帧时改的是片尾那个');
});

test('旧写法 motion：取值不变，改缩放时自动换成关键帧', () => {
  const c = clip({ transform: { x: 20, y: 5, scale: 1 }, motion: { from: { scale: 1, x: 0 }, to: { scale: 2, x: 100 }, easing: 'linear' } });
  const baked = bakeMotion(c);
  for (const t of [0, 0.4, 1, 1.7, 2]) assert.deepEqual(transformAt(baked, t), transformAt(c, t), `${t} 秒`);
  assert.equal(baked.motion, undefined);
  const edited = setParams(c, { scale: 3 }, 1, FPS);
  assert.deepEqual(edited.keyframes!.scale!.map((k) => k.v), [1, 3, 2]);
  assert.equal(setParams(c, { x: 170 }, 1, FPS).transform!.x, 120, '拖动位置时整条路径一起平移');
});

test('切开、拖左边缘、变速后画面连续', () => {
  const c = clip({
    assetId: 'white',
    start: 1,
    duration: 4,
    keyframes: { scale: [{ t: 0.5, v: 1 }, { t: 3.5, v: 2 }], opacity: [{ t: 0, v: 0.2 }, { t: 1, v: 1 }] },
  });
  const { project: out } = splitClip(project([c]), 'a', 3);
  const [head, tail] = out.tracks[0].clips;
  for (const t of [0, 0.7, 1.4, 2]) {
    assert.deepEqual(transformAt(head, t), transformAt(c, t), `前半 ${t}`);
    assert.deepEqual(transformAt(tail, t), transformAt(c, t + 2), `后半 ${t}`);
  }
  assert.equal(tail.keyframes!.opacity, undefined, '后半段已经不变的参数还原成固定值');
  assert.equal(tail.transform!.opacity, 1);
  assert.equal(paramAt(shiftKeyframes(c, 1), 'scale', 1), paramAt(c, 'scale', 2));
  assert.equal(paramAt(stretchKeyframes(c, 0.5), 'scale', 1), paramAt(c, 'scale', 2));
});

test('命令写法：简写、合并、删除，写错时说清怎么改', () => {
  assert.deepEqual(parseKeyframes('scale', '1.2:1.6:linear 0:1'), [{ t: 0, v: 1 }, { t: 1.2, v: 1.6, ease: 'linear' }]);
  const p = project([clip({ assetId: 'white', keyframes: { x: [{ t: 0, v: 1 }, { t: 1, v: 2 }] } })]);
  const next = updateClip(p, 'a', { keyframes: { scale: '0:1 1:2' as never } }).project;
  assert.deepEqual(Object.keys(next.tracks[0].clips[0].keyframes!), ['x', 'scale']);
  assert.match(describeProject(next, 'p.json'), /关键帧=x×2,scale×2/);
  const cleared = updateClip(next, 'a', { keyframes: { x: null as never, scale: [] } }).project;
  assert.equal(cleared.tracks[0].clips[0].keyframes, undefined);
  assert.throws(() => updateClip(p, 'a', { keyframes: { zoom: [] } as never }), /可用：x、y、scale/);
  assert.throws(() => parseKeyframes('opacity', '0:0 1:100'), /超出 0～1/);
  assert.throws(() => parseKeyframes('x', [{ t: 0 }]), /缺少数字 t 或 v/);
  assert.throws(() => parseKeyframes('x', '0:1:bounce'), /linear、easeInOut、hold/);
});

test('改画幅：位置和缩放关键帧一起换算', () => {
  const p = project([clip({ assetId: 'white', keyframes: { x: [{ t: 0, v: 64 }, { t: 1, v: 0 }], scale: [{ t: 0, v: 1 }, { t: 1, v: 1.5 }] } })]);
  const c = reframe(p, { width: 360, height: 640 }, 'fill').project.tracks[0].clips[0];
  assert.equal(c.keyframes!.x![0].v, 36);
  const ratio = c.transform!.scale;
  assert.ok(ratio > 3);
  close(c.keyframes!.scale![1].v, 1.5 * ratio, 0.002, '缩放');
});

test('体检：认出写坏的关键帧', async () => {
  const bad = project([clip({ assetId: 'white', keyframes: { scale: [{ t: 0, v: 'big' }], zoom: [{ t: 0, v: 1 }], opacity: [{ t: 5, v: 1 }, { t: 0, v: 0 }] } as never })]);
  const issues = await validateProject(bad, dir);
  assert.deepEqual(issues.filter((i) => i.code.startsWith('keyframe')).map((i) => i.code).sort(), ['keyframe-outside', 'keyframes-invalid', 'keyframes-invalid']);
  const good = project([clip({ assetId: 'white', keyframes: { scale: [{ t: 0, v: 1 }, { t: 2, v: 2 }] } })]);
  assert.deepEqual((await validateProject(good, dir)).filter((i) => i.code.startsWith('keyframe')), []);
});

test('成片：位移、缩放、旋转、不透明度逐帧都在算出来的位置，单帧与成片一致', async () => {
  const c = clip({
    assetId: 'white',
    keyframes: {
      x: [{ t: 0, v: -120 }, { t: 2, v: 130, ease: 'linear' }],
      y: [{ t: 0.5, v: 30 }, { t: 1.5, v: -15 }],
      scale: [{ t: 0, v: 0.2 }, { t: 1, v: 0.5 }, { t: 1.6, v: 0.3, ease: 'hold' }],
      rotation: [{ t: 1, v: 0 }, { t: 1.5, v: 90, ease: 'linear' }],
      opacity: [{ t: 0, v: 1 }, { t: 1.7, v: 1 }, { t: 2, v: 0.4, ease: 'linear' }],
    },
  });
  const p = project([c]);
  const frame = await exportFrames(p, 'moving.mp4');
  for (const n of [0, 7, 15, 29, 30, 47, 48, 51, 58]) {
    const s = transformAt(c, n / FPS);
    const m = measure(frame(n));
    close(m.cx, s.x, 0.6, `第 ${n} 帧水平位置`);
    close(m.cy, s.y, 0.6, `第 ${n} 帧垂直位置`);
    const rad = (s.rotation * Math.PI) / 180;
    close(m.w, (W * Math.cos(rad) + H * Math.sin(rad)) * s.scale, 2.5, `第 ${n} 帧宽`);
    close(m.h, (W * Math.sin(rad) + H * Math.cos(rad)) * s.scale, 2.5, `第 ${n} 帧高`);
    close(m.light, 255 * s.opacity, 4, `第 ${n} 帧亮度`);
  }
  await Promise.all(
    [0, 29, 47, 58].map(async (n) => {
      const a = measure(grayOf(await renderProjectFrame(p, dir, n / FPS)));
      const b = measure(frame(n));
      for (const key of ['w', 'h', 'cx', 'cy'] as const) close(a[key], b[key], 1, `第 ${n} 帧单帧与成片的 ${key}`);
      close(a.light, b.light, 4, `第 ${n} 帧单帧与成片的亮度`);
    })
  );
});

test('成片：慢推时每帧都在动，不会整像素跳', async () => {
  const c = clip({ assetId: 'square', transform: { x: 0, y: 0, scale: 0.5 }, keyframes: { x: [{ t: 0, v: 0 }, { t: 2, v: 12, ease: 'linear' }] } });
  const frame = await exportFrames(project([c]), 'slow.mp4');
  const xs = [10, 11, 12, 13, 14, 15].map((n) => measure(frame(n)).cx);
  for (let i = 1; i < xs.length; i++) close(xs[i] - xs[i - 1], 0.2, 0.12, `第 ${10 + i} 帧位移`);
});

test('成片：音量关键帧', async () => {
  const p = project([clip({ assetId: 'tone', duration: 3, keyframes: { volume: [{ t: 0, v: 1 }, { t: 1, v: 1 }, { t: 2, v: 0.2, ease: 'linear' }] } })], 'audio');
  const out = path.join(dir, 'volume.mp4');
  await exportProjectToMp4(p, dir, out, undefined, 'draft');
  const pcm = ffmpeg(['-i', out, '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  const peak = (from: number, to: number) => {
    let v = 0;
    for (let i = Math.floor(from * 8000); i < to * 8000; i++) v = Math.max(v, Math.abs(pcm.readInt16LE(i * 2)));
    return v / 32768;
  };
  const base = peak(0.3, 0.9);
  close(peak(1.49, 1.52) / base, 0.6, 0.06, '中途');
  close(peak(2.2, 2.8) / base, 0.2, 0.04, '变小之后');
});

test('字幕关键帧：位置、缩放、旋转逐帧画出来', { skip: needsBrowser }, async () => {
  const c = clip({
    text: '█████',
    style: { fontSize: 40, color: '#FFFFFF', backgroundColor: '#FFFFFF', padding: 10, borderRadius: 0 },
    duration: 1,
    keyframes: {
      x: [{ t: 0, v: -100 }, { t: 0.5, v: 100, ease: 'linear' }],
      scale: [{ t: 0, v: 1 }, { t: 0.5, v: 0.5, ease: 'linear' }],
    },
  });
  const p = project([c], 'text');
  const frame = await exportFrames(p, 'text.mp4');
  const first = measure(frame(0));
  for (const n of [0, 6, 10, 20]) {
    const s = transformAt(c, n / FPS);
    const m = measure(frame(n));
    close(m.cx, s.x, 1.2, `第 ${n} 帧位置`);
    close(m.w, first.w * s.scale, 3, `第 ${n} 帧宽`);
  }
  close(measure(grayOf(await renderProjectFrame(p, dir, 10 / FPS))).cx, measure(frame(10)).cx, 1.2, '单帧与成片');
});
