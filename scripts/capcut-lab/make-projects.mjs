// 生成对照实验的素材和三个内容相同、画幅不同的工程，每个 29.8 秒，一个时间窗口只测一件事。
//   node scripts/capcut-lab/make-projects.mjs <工作目录>
// 产物：<工作目录>/media/*，<工作目录>/{16x9,9x16,1x1}/project.json 和 manifest.json
// manifest：{ name, width, height, fps, duration, windows: [{ name, kind, from, to, sampleTimes, expectations }] }，时间都是时间线秒。
//   pose        expectations.samples 与 sampleTimes 一一对应：{ local, sourceFrame, x, y, scale, rotation, opacity }，另有 clip、fit、animated
//   mask        samples 是 maskAt 的结果，另有 clip、picture        transition  cut、duration、type、patch（取平均亮度的区域）
//   caption     text、box、align、x、y、scale、rotation              audio       hz；取整个窗口的包络，没有 sampleTimes
//   color       patches（RGB）、picture                              gap         background
import fs from 'node:fs';
import path from 'node:path';
import { keyframesOf, paramAt, transformAt } from '../../src/utils/keyframes.ts';
import { maskAt, pictureSize } from '../../src/utils/mask.ts';
import { CANVASES, CARD, CELLS, FPS, GREY, PATCHES, pool, run, seconds, workDirArg, writeJson } from './common.mjs';

const work = workDirArg('用法：node scripts/capcut-lab/make-projects.mjs <工作目录>');
const media = path.join(work, 'media');
fs.mkdirSync(media, { recursive: true });
const began = performance.now();
const r6 = (v) => Number(v.toFixed(6));
const hex = (c) => c.replace('#', '0x');

// ---------------------------------------------------------------- 素材

const SHAPES = { wide: [1920, 1080], classic: [1440, 1080], tall: [1080, 1920] };
const SOURCE_SEC = 8;

/** 测试卡画成 drawbox；n 是帧号的表达式，方格用 enable 开关 */
function cardFilters(w, h, n) {
  const x0 = (w - CARD.width) / 2;
  const y0 = (h - CARD.height) / 2;
  const box = (x, y, bw, bh, color, enable) => `drawbox=x=${x}:y=${y}:w=${bw}:h=${bh}:color=${hex(color)}:t=fill${enable ? `:enable='${enable}'` : ''}`;
  const bit = (k) => `mod(floor(${n}/${2 ** k}),2)`;
  const on = (i) =>
    i < 10 ? `mod(${bit(i)}+${bit(i + 1)},2)` : i === 10 ? bit(0) : `1-${bit(0)}`;
  return [box(x0, y0, CARD.width, CARD.height, GREY.card), ...CELLS.map((c, i) => box(x0 + c.x, y0 + c.y, CARD.cellW, CARD.cellH, GREY.ink, on(i)))].join(',');
}
const flat = (w, h, color) => ['-f', 'lavfi', '-i', `color=c=${hex(color)}:s=${w}x${h}:r=${FPS}:d=${SOURCE_SEC}`];

const jobs = [
  ...Object.entries(SHAPES).map(([name, [w, h]]) => [
    ...flat(w, h, GREY.plate),
    // 440 Hz，每半秒音量减半一次又恢复：起点偏了能从包络上量出来
    '-f', 'lavfi', '-i', `aevalsrc='(0.25-0.125*mod(floor(t*2),2))*sin(2*PI*440*t)':s=48000:d=${SOURCE_SEC}`,
    '-vf', `format=yuv420p,${cardFilters(w, h, 'n')}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '10', '-g', String(FPS), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', path.join(media, `${name}.mp4`),
  ]),
  [...flat(1920, 1080, GREY.plate), '-vf', `format=yuv444p,${cardFilters(1920, 1080, '777')},format=rgb24`, '-frames:v', '1', path.join(media, 'card.png')],
  [...flat(1440, 1080, GREY.light), '-vf', 'format=rgb24', '-frames:v', '1', path.join(media, 'light.png')],
  ...CANVASES.map((c) => [...flat(c.width, c.height, GREY.plate), '-vf', 'format=rgb24', '-frames:v', '1', path.join(media, `plate-${c.name}.png`)]),
  // 恒定振幅 1000 Hz，用来量音量和淡入淡出
  ['-f', 'lavfi', '-i', `aevalsrc='0.25*sin(2*PI*1000*t)':s=48000:d=${SOURCE_SEC}`, '-c:a', 'pcm_s16le', path.join(media, 'tone.wav')],
];
await pool(jobs, 3, (args) => run(['-y', '-v', 'error', ...args]));
// 色块按 RGB 原值写成图片，不经过 YUV
const patchPpm = Buffer.alloc(1920 * 1080 * 3);
for (let y = 0; y < 1080; y++) {
  for (let x = 0; x < 1920; x++) patchPpm.set(PATCHES[Math.floor(y / 540) * 6 + Math.floor(x / 320)], (y * 1920 + x) * 3);
}
await run(['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '1920x1080', '-i', '-', '-frames:v', '1', path.join(media, 'colors.png')], { input: patchPpm });

// ---------------------------------------------------------------- 工程

function build(canvas) {
  const { width: W, height: H } = canvas;
  const assets = {
    ...Object.fromEntries(Object.entries(SHAPES).map(([n, [width, height]]) => [n, { type: 'video', src: `../media/${n}.mp4`, duration: SOURCE_SEC, width, height }])),
    card: { type: 'image', src: '../media/card.png', width: 1920, height: 1080 },
    colors: { type: 'image', src: '../media/colors.png', width: 1920, height: 1080 },
    light: { type: 'image', src: '../media/light.png', width: 1440, height: 1080 },
    plate: { type: 'image', src: `../media/plate-${canvas.name}.png`, width: W, height: H },
    tone: { type: 'audio', src: '../media/tone.wav', duration: SOURCE_SEC },
  };
  const main = [];
  const over = [];
  const text = [];
  const audio = [];
  const windows = [];
  let at = 0;

  const frames = (from, to, step) => {
    const list = [];
    // 取帧中点，读到哪一帧不受时间戳取整影响
    for (let k = Math.round(from * FPS); k < Math.round(to * FPS); k += step) list.push(r6((k + 0.5) / FPS));
    return list;
  };
  const add = (name, kind, from, to, sampleTimes, expectations) => windows.push({ name, from: r6(from), to: r6(to), kind, sampleTimes, expectations });

  /** 测试卡在每个取样时刻应有的样子，公式与预览、成片同源 */
  function poseExpectations(clip, asset, times) {
    const fit = Math.min(W / asset.width, H / asset.height);
    const speed = clip.speed ?? 1;
    const animated = Object.keys(clip.keyframes ?? {}).filter((p) => keyframesOf(clip, p)?.some((k, _, l) => k.v !== l[0].v));
    return {
      clip,
      fit: r6(fit),
      animated,
      samples: times.map((t) => {
        const local = Math.floor(t * FPS) / FPS - clip.start;
        const at = transformAt(clip, local);
        return {
          local: r6(local),
          sourceFrame: asset.type === 'video' ? Math.floor(((clip.trimStart ?? 0) + local * speed) * FPS + 1e-3) : null,
          ...Object.fromEntries(Object.entries(at).map(([k, v]) => [k, r6(v)])),
        };
      }),
    };
  }

  /** 主轨首尾相接地放一段 */
  function put(name, kind, assetId, duration, props = {}, { step = 4, edge = 3, track = main } = {}) {
    const clip = { id: name, name, assetId, start: r6(at), duration, ...props };
    track.push(clip);
    const from = at;
    at = r6(at + duration);
    if (!kind) return clip;
    const times = step ? frames(from + edge / FPS, at - edge / FPS + (step === 1 ? 0 : 1e-6), step) : [r6((Math.floor((from + duration / 2) * FPS) + 0.5) / FPS)];
    const asset = assets[assetId];
    const expectations =
      kind === 'color'
        ? { patches: PATCHES, picture: pictureSize(canvas, asset) }
        : kind === 'mask'
          ? { clip, picture: pictureSize(canvas, asset), samples: times.map((t) => maskAt(clip, Math.floor(t * FPS) / FPS - clip.start)) }
          : poseExpectations(clip, asset, times);
    add(name, kind, from, at, times, expectations);
    return clip;
  }
  const lin = (...points) => points.map(([t, v], i) => (i ? { t, v, ease: 'linear' } : { t, v }));

  // 0–8 秒：不裁开头的基本项
  put('color', 'color', 'colors', 0.8, {}, { step: 0 });
  put('static-wide', 'pose', 'wide', 0.6, {}, { step: 6, edge: 4 });
  put('static-classic', 'pose', 'classic', 0.6, {}, { step: 6, edge: 4 });
  put('static-tall', 'pose', 'tall', 0.6, {}, { step: 6, edge: 4 });
  put('position-ease', 'pose', 'wide', 1.4, {
    keyframes: {
      x: [{ t: 0.1, v: Math.round(-W * 0.15) }, { t: 1.2, v: Math.round(W * 0.15), ease: 'easeInOut' }],
      y: [{ t: 0.1, v: Math.round(H * 0.1) }, { t: 1.2, v: Math.round(-H * 0.1), ease: 'easeInOut' }],
    },
  });
  put('hold', 'pose', 'wide', 1, { keyframes: { scale: [{ t: 0, v: 1 }, { t: 0.4, v: 1.3, ease: 'hold' }, { t: 0.7, v: 0.8, ease: 'hold' }] } }, { step: 1 });
  put('rotation', 'pose', 'wide', 1.2, { keyframes: { rotation: lin([0, 0], [1, 30]) } });
  put('opacity', 'pose', 'wide', 1, { keyframes: { opacity: lin([0, 1], [0.8, 0.2]) } });
  put('still-scale', 'pose', 'card', 0.8, { keyframes: { scale: lin([0, 0.8], [0.6, 1.2]) } });

  // 8 秒起：裁过开头的素材 + 匀速缩放。第一段就是用户报的写法
  const zoom = (last) => ({ keyframes: { scale: lin([0, 1], [last, 1.5]) } });
  const sound = (name) => add(`sound-${name}`, 'audio', main.at(-1).start, at, [], { hz: 440 });
  put('trim-scale', 'pose', 'wide', 4, { trimStart: 1, ...zoom(3.8) }, { step: 6 });
  sound('trim');
  put('trim-scale-x2', 'pose', 'wide', 1.5, { trimStart: 1, speed: 2, ...zoom(1.2) });
  sound('x2');
  put('trim-scale-x05', 'pose', 'wide', 2, { trimStart: 1, speed: 0.5, ...zoom(1.6) });
  sound('x05');
  put('keys-outside', 'pose', 'wide', 1, { trimStart: 1.5, keyframes: { scale: lin([-1, 1], [2, 1.6]) } });

  // 第二条视频轨
  const overlayFrom = at;
  put('overlay-base', null, 'plate', 1);
  at = overlayFrom;
  put('overlay', 'pose', 'wide', 1, { transform: { x: Math.round(W * 0.22), y: Math.round(-H * 0.2), scale: 0.5 } }, { step: 6, edge: 4, track: over });

  // 蒙版：静态的放在 4:3 的纯色图上，透明度可以逐像素读出来
  const P = pictureSize(canvas, assets.light);
  const px = (v) => Math.round(v);
  const mask = (name, m, duration = 0.4) => put(name, 'mask', 'light', duration, { mask: m }, { step: 0 });
  mask('mask-rect-feather', { type: 'rect', x: 0, y: 0, width: px(P.width * 0.5), height: px(P.height * 0.4), feather: 60 });
  mask('mask-circle', { type: 'circle', x: px(P.width * 0.1), y: px(-P.height * 0.08), width: px(P.height * 0.6), height: px(P.height * 0.6) });
  mask('mask-mirror', { type: 'mirror', x: 0, y: px(P.height * 0.1), height: px(P.height * 0.3) });
  mask('mask-linear', { type: 'linear', x: 0, y: px(P.height * 0.12) });
  mask('mask-invert', { type: 'circle', x: 0, y: 0, width: px(P.height * 0.5), height: px(P.height * 0.5), invert: true });
  mask('mask-rotated', { type: 'rect', x: 0, y: 0, width: px(P.width * 0.55), height: px(P.height * 0.3), rotation: 30 });
  const V = pictureSize(canvas, assets.wide);
  put('mask-moving', 'mask', 'wide', 1.2, {
    mask: { type: 'rect', x: 0, y: 0, width: px(V.width * 0.3), height: px(V.height * 0.6) },
    keyframes: { maskX: lin([0, px(-V.width * 0.25)], [1, px(V.width * 0.25)]) },
  });

  // 转场：在深、浅两种底色之间切，看测试卡旁边一块纯色怎么变
  put('cut-lead', null, 'wide', 0.6);
  for (const [name, type, assetId] of [['dissolve', 'dissolve', 'light'], ['flash', 'flash', 'wide'], ['fadeblack', 'fadeblack', 'light']]) {
    const cut = at;
    put(name, null, assetId, 1, { transitionIn: { type, duration: 0.5 } });
    add(name, 'transition', cut - 0.3, cut + 0.7, frames(cut - 0.3, cut + 0.7, 1), {
      cut: r6(cut), duration: 0.5, type,
      patch: { x: px(W * 0.17), y: px(H * 0.45), width: px(W * 0.13), height: px(H * 0.1) },
    });
  }

  // 字幕：铺满画布的纯色底图上，每条单独一个窗口
  const captionsFrom = at;
  const caption = (name, body, style, transform, extra = {}) => {
    const clip = { id: name, name, text: body, start: at, duration: 0.5, ...(style && { style }), ...(transform && { transform: { x: 0, y: 0, scale: 1, ...transform } }) };
    text.push(clip);
    const from = at;
    at = r6(at + 0.5);
    add(name, 'caption', from, at, [r6((Math.round(from * FPS) + 7.5) / FPS)], {
      text: body, box: true, x: 0, y: 0, scale: 1, rotation: 0, align: style?.align ?? 'center', ...transform, ...extra,
    });
  };
  const LONG = '这是一条很长的字幕，用来检查自动换行的位置是不是一致：每一行放多少个字、一共排成几行、行距多高，都应该和 JsonCut 里看到的一样，不能多也不能少。';
  caption('cap-default', '默认样式的字幕');
  caption('cap-box', '自定义底色与圆角', { fontSize: 64, color: '#FFFFFF', backgroundColor: '#181818', padding: 30, borderRadius: 24 });
  caption('cap-stroke', '只有描边没有底色', { fontSize: 72, color: '#FFFFFF', backgroundColor: 'transparent', strokeColor: '#000000', strokeWidth: 8 }, undefined, { box: false });
  caption('cap-wrap', LONG);
  caption('cap-mixed', '中英混排 JsonCut 2026 版 Hello World', { fontSize: 48 });
  caption('cap-left', '左对齐\n第二行比第一行长不少\n第三行', { align: 'left' });
  caption('cap-scaled', '放大到一点五倍', undefined, { scale: 1.5 });
  caption('cap-rotated', '顺时针转十五度的字幕', undefined, { rotation: 15 });
  caption('cap-moved', '挪到右下方', undefined, { x: px(W * 0.2), y: px(H * 0.3) });
  main.push({ id: 'caption-base', name: 'caption-base', assetId: 'plate', start: captionsFrom, duration: r6(at - captionsFrom) });

  // 声音放在字幕那一段下面：底图没有声音，两边互不影响
  let a = captionsFrom;
  const tone = (name, duration, props) => {
    audio.push({ id: name, name, assetId: 'tone', start: r6(a), duration, ...props });
    add(name, 'audio', a, a + duration, [], { hz: 1000 });
    a = r6(a + duration);
  };
  tone('volume-keys', 1.7, { keyframes: { volume: [{ t: 0.2, v: 0.2 }, { t: 0.9, v: 1, ease: 'linear' }, { t: 1.5, v: 0.4, ease: 'easeInOut' }] } });
  tone('fade-in-out', 1.6, { fadeIn: 0.5, fadeOut: 0.5 });
  tone('volume-half', 1.2, { trimStart: 1, volume: 0.5 });

  // 主轨空一小段看露出什么底色。放在最后：剪辑软件要是把空档合上，不会连累前面的窗口
  add('gap', 'gap', at, at + 0.3, [r6((Math.round(at * FPS) + 4.5) / FPS)], { background: GREY.background });
  at = r6(at + 0.3);
  put('tail', 'pose', 'wide', 0.3, {}, { step: 0 });

  windows.sort((p, q) => p.from - q.from);
  return {
    project: {
      version: '1.0',
      meta: { title: `lab-${canvas.name}`, width: W, height: H, fps: FPS, background: GREY.background },
      assets,
      tracks: [
        { id: 'v1', type: 'video', name: '主轨', clips: main },
        { id: 'v2', type: 'video', name: '叠加轨', clips: over },
        { id: 't1', type: 'text', name: '字幕', clips: text },
        { id: 'a1', type: 'audio', name: '声音', clips: audio },
      ],
      annotations: [],
    },
    manifest: { version: 1, name: canvas.name, width: W, height: H, fps: FPS, duration: at, windows },
  };
}

for (const canvas of CANVASES) {
  const dir = path.join(work, canvas.name);
  fs.mkdirSync(dir, { recursive: true });
  const { project, manifest } = build(canvas);
  writeJson(path.join(dir, 'project.json'), project);
  writeJson(path.join(dir, 'manifest.json'), manifest);
  const samples = manifest.windows.reduce((n, w) => n + w.sampleTimes.length, 0);
  console.log(`${path.join(dir, 'project.json')}  ${manifest.duration} 秒，${manifest.windows.length} 个窗口，${samples} 个取样点`);
}
console.log(`素材和工程已生成，用时 ${seconds(began)} 秒`);
