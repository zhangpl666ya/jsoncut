// 逐窗口比较 JsonCut 参考成片和 CapCut 导出的成片。
//   node scripts/capcut-lab/compare.mjs <reference.mp4> <capcut.mp4> <manifest.json> [--out 目录]
// 产物：results.json、sheets/*.jpg（左参考、中 CapCut、右差异×4），表格打到 stdout。比完就返回 0，合不合格看表。
// 正负号统一：时移为正 = CapCut 晚；缩放、位置、角度为正 = CapCut 更大、更靠右下、更偏顺时针。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { keyframesOf, paramAt } from '../../src/utils/keyframes.ts';
import { CARD, ffmpeg, pool, readJson, run, seconds, writeJson } from './common.mjs';
import { alphaDifference, difference, meanOf, measureAudio, measureCaption, measureCard, measureMask, median } from './measure.mjs';

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const outArg = outAt >= 0 ? args.splice(outAt, 2)[1] : null;
const [refFile, capFile, manifestFile] = args;
if (!refFile || !capFile || !manifestFile || (outAt >= 0 && !outArg)) {
  console.error('用法：node scripts/capcut-lab/compare.mjs <reference.mp4> <capcut.mp4> <manifest.json> [--out 目录]');
  process.exit(2);
}
for (const f of [refFile, capFile, manifestFile]) {
  if (!fs.existsSync(f)) {
    console.error(`文件不存在：${f}`);
    process.exit(2);
  }
}
const began = performance.now();
const manifest = readJson(manifestFile);
const { width: W, height: H, fps: FPS } = manifest;
const out = path.resolve(outArg ?? path.join(path.dirname(path.resolve(capFile)), 'compare'));
fs.rmSync(path.join(out, 'sheets'), { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'sheets'), { recursive: true });

/** 合格线。会动的参数另外放宽「差一帧」对应的变化量，时间上差一帧不会被算成缩放错 */
const LIMITS = {
  pose: { late: 1, keyLate: 1.5, curve: 2.5, scale: 0.5, position: 2, rotation: 0.3, opacity: 0.03, mad: 4 },
  mask: { edge: 2.5, area: 2, softPx: 4, angle: 0.5, mad: 4 },
  transition: { centre: 1.5, span: 3, peak: 12 },
  // 小字按百分比算太严，差 2 px 以内也放行
  caption: { position: 4, size: 3, px: 2, angle: 0.5, level: 8 },
  audio: { lagMs: 40, gainDb: 1, shapeDb: 1.5, pitch: 2 },
  color: { grey: 3, color: 8 },
  gap: { level: 3 },
};

// ---------------------------------------------------------------- 读视频

/** 实际解码一遍，记下每一帧的时间；取帧按时间找，不假设两边帧率、帧数相同 */
async function probe(file) {
  const [{ err }, header] = await Promise.all([
    run(['-hide_banner', '-nostats', '-i', file, '-map', '0:v:0', '-vf', 'scale=16:16:flags=neighbor,showinfo', '-vsync', '0', '-f', 'null', '-']),
    run(['-hide_banner', '-i', file, '-f', 'null', '-t', '0', '-']).catch((e) => ({ err: String(e) })),
  ]);
  const times = [...err.matchAll(/\bn:\s*\d+ pts:\s*\S+ pts_time:(\S+)/g)].map((m) => Number(m[1]));
  if (!times.length) throw new Error(`读不出画面：${file}`);
  const video = header.err.match(/Stream #\d+:\d+.*Video:.*/)?.[0] ?? '';
  const size = video.match(/,\s*(\d{2,5})x(\d{2,5})/);
  return {
    file: path.resolve(file), times, frames: times.length,
    width: Number(size?.[1] ?? W), height: Number(size?.[2] ?? H),
    fps: Number(video.match(/([\d.]+) fps/)?.[1] ?? 0),
    first: times[0], last: times.at(-1),
    duration: Number(header.err.match(/Duration:\s*\d+:(\d+):([\d.]+)/)?.slice(1).reduce((s, v) => s * 60 + Number(v), 0) ?? 0),
    tagged: video.match(/yuvj?\d+p\w*(\([^)]*\))?/)?.[0] ?? '',
    audio: /Stream #\d+:\d+.*Audio:/.test(header.err),
  };
}

/** t 时刻屏幕上停着的那一帧 */
function frameAt(times, t) {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t + 1e-4) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 只把要用的帧按顺序解出来，统一到工程尺寸的 yuv420p */
async function* readFrames(info, indexes) {
  const size = (W * H * 3) / 2;
  // 相加的项太多时表达式会递归很深，按两层分组
  const terms = indexes.map((n) => `eq(n,${n})`);
  const groups = [];
  for (let i = 0; i < terms.length; i += 20) groups.push(`(${terms.slice(i, i + 20).join('+')})`);
  const scale = info.width === W && info.height === H ? '' : `,scale=${W}:${H}:flags=bicubic+accurate_rnd`;
  const p = spawn(ffmpeg, ['-v', 'error', '-i', info.file, '-map', '0:v:0', '-vf', `select='${groups.join('+')}'${scale},format=yuv420p`, '-vsync', '0', '-f', 'rawvideo', '-'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let err = '';
  p.stderr.on('data', (c) => (err += c));
  const closed = new Promise((r) => p.on('close', r));
  let frame = Buffer.allocUnsafe(size);
  let filled = 0;
  let count = 0;
  for await (const chunk of p.stdout) {
    for (let o = 0; o < chunk.length; ) {
      const n = Math.min(size - filled, chunk.length - o);
      chunk.copy(frame, filled, o, o + n);
      filled += n;
      o += n;
      if (filled === size) {
        count++;
        yield frame;
        frame = Buffer.allocUnsafe(size);
        filled = 0;
      }
    }
  }
  await closed;
  if (count !== indexes.length) throw new Error(`${info.file} 应取出 ${indexes.length} 帧，实际 ${count} 帧。${err.trim()}`);
}

async function readAudio(info) {
  if (!info.audio) return new Float32Array(0);
  const { out: pcm } = await run(['-v', 'error', '-i', info.file, '-map', '0:a:0', '-af', 'aresample=48000:async=1:first_pts=0', '-ac', '1', '-f', 'f32le', '-']);
  return new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~3)));
}

const [ref, cap] = await Promise.all([probe(refFile), probe(capFile)]);
const audioReady = Promise.all([readAudio(ref), readAudio(cap)]);
const samples = manifest.windows.flatMap((w) => w.sampleTimes.map((t, i) => ({ w, i, t }))).sort((a, b) => a.t - b.t);
for (const s of samples) (s.ri = frameAt(ref.times, s.t)), (s.ci = frameAt(cap.times, s.t));
const uniq = (key) => [...new Set(samples.map((s) => s[key]))];

// ---------------------------------------------------------------- 颜色

const patchBox = (picture, i) => {
  const w = picture.width / 6;
  const h = picture.height / 2;
  const even = (v) => Math.round(v / 2) * 2;
  return {
    x: even((W - picture.width) / 2 + ((i % 6) + 0.3) * w), y: even((H - picture.height) / 2 + (Math.floor(i / 6) + 0.3) * h),
    width: even(w * 0.4), height: even(h * 0.4),
  };
};
const half = ({ x, y, width, height }) => ({ x: x / 2, y: y / 2, width: width / 2, height: height / 2 });
const planes = (f) => ({ Y: f.subarray(0, W * H), U: f.subarray(W * H, (W * H * 5) / 4), V: f.subarray((W * H * 5) / 4) });
const patchYuv = (p, box) => [meanOf(p.Y, W, box), meanOf(p.U, W / 2, half(box)), meanOf(p.V, W / 2, half(box))];

const MATRICES = { bt601: [0.299, 0.114], bt709: [0.2126, 0.0722] };
function toYuv([r, g, b], matrix, full) {
  const [kr, kb] = MATRICES[matrix];
  const y = (kr * r + (1 - kr - kb) * g + kb * b) / 255;
  const cy = full ? 255 : 219;
  const cc = full ? 255 : 224;
  return [(full ? 0 : 16) + cy * y, 128 + (cc * (b / 255 - y)) / (2 * (1 - kb)), 128 + (cc * (r / 255 - y)) / (2 * (1 - kr))];
}
/** 已知色块的 RGB，看哪种矩阵和范围最说得通 */
function guessColour(patches, seen) {
  let best = null;
  for (const matrix of Object.keys(MATRICES)) {
    for (const full of [false, true]) {
      const err = patches.reduce((s, rgb, i) => s + toYuv(rgb, matrix, full).reduce((q, v, j) => q + Math.abs(v - seen[i][j]), 0), 0) / patches.length / 3;
      if (!best || err < best.err) best = { matrix, range: full ? 'full' : 'limited', err };
    }
  }
  return { ...best, err: Number(best.err.toFixed(2)) };
}

/** CapCut 亮度 → 参考亮度：从灰阶色块拟合，抵消范围不同 */
const colour = { gain: 1, offset: 0, fitted: false, ref: null, cap: null };
let lut = null;
function calibrate(w, r, c) {
  const { patches, picture } = w.expectations;
  const seen = [r, c].map((p) => patches.map((_, i) => patchYuv(p, patchBox(picture, i))));
  const greys = patches.map((p, i) => (p[0] === p[1] && p[1] === p[2] ? i : -1)).filter((i) => i >= 0);
  const x = greys.map((i) => seen[1][i][0]);
  const y = greys.map((i) => seen[0][i][0]);
  const mx = x.reduce((a, b) => a + b) / x.length;
  const my = y.reduce((a, b) => a + b) / y.length;
  const gain = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / x.reduce((s, v) => s + (v - mx) ** 2, 1e-9);
  const residual = Math.max(...x.map((v, i) => Math.abs(my + gain * (v - mx) - y[i])));
  // 全范围和有限范围互换是 0.86 或 1.16 倍；差得更多说明这一段画面根本不对，不能拿来校正
  if (gain > 0.8 && gain < 1.25 && residual < 5) {
    Object.assign(colour, { gain, offset: my - gain * mx, fitted: true });
    if (Math.abs(gain - 1) > 0.004 || Math.abs(colour.offset) > 0.6) lut = Uint8Array.from({ length: 256 }, (_, v) => Math.max(0, Math.min(255, Math.round(gain * v + colour.offset))));
  }
  colour.ref = guessColour(patches, seen[0]);
  colour.cap = guessColour(patches, seen[1]);
  const delta = patches.map((_, i) => [Math.round((gain * seen[1][i][0] + my - gain * mx - seen[0][i][0]) * 10) / 10, ...[1, 2].map((j) => Math.round((seen[1][i][j] - seen[0][i][j]) * 10) / 10)]);
  // 两边编码用的矩阵可能不同（JsonCut 是 bt601，CapCut 是 bt709），各按自己的矩阵和原色块比，差的才是颜色真变了
  const off = [colour.ref, colour.cap].map((g, k) =>
    patches.map((rgb, i) => toYuv(rgb, g.matrix, g.range === 'full').map((v, j) => seen[k][i][j] - v))
  );
  const color = Math.max(...off[1].flatMap((d, i) => d.map((v, j) => Math.abs(v - off[0][i][j]))));
  return { ref: seen[0], cap: seen[1], delta, grey: Math.max(...greys.map((i) => Math.abs(delta[i][0]))), color: Math.round(color * 10) / 10 };
}

// ---------------------------------------------------------------- 联系表

const shrink = Math.max(2, Math.round(Math.max(W, H) / 480 / 2) * 2);
const TW = Math.floor(W / shrink);
const TH = Math.floor(H / shrink);
const LABEL = 24;
const GUTTER = 6;
const SW = Math.ceil((TW * 3 + GUTTER * 2) / 2) * 2;
/** 按播放器的惯例用 bt709 还原颜色 */
function thumb(Y, U, V) {
  const rgb = Buffer.allocUnsafe(TW * TH * 3);
  const area = shrink * shrink;
  for (let ty = 0, o = 0; ty < TH; ty++) {
    for (let tx = 0; tx < TW; tx++) {
      let y = 0;
      for (let j = 0; j < shrink; j++) for (let i = 0, k = (ty * shrink + j) * W + tx * shrink; i < shrink; i++) y += Y[k + i];
      const c = ((ty * shrink) >> 1) * (W / 2) + ((tx * shrink) >> 1);
      const l = 1.1644 * (y / area - 16);
      const u = U[c] - 128;
      const v = V[c] - 128;
      for (const q of [l + 1.7927 * v, l - 0.2132 * u - 0.5329 * v, l + 2.1124 * u]) rgb[o++] = Math.max(0, Math.min(255, q));
    }
  }
  return rgb;
}
function thumbDiff(A, B) {
  const rgb = Buffer.allocUnsafe(TW * TH * 3);
  for (let ty = 0, o = 0; ty < TH; ty++) {
    for (let tx = 0; tx < TW; tx++) {
      let d = 0;
      for (let j = 0; j < shrink; j++) for (let i = 0, k = (ty * shrink + j) * W + tx * shrink; i < shrink; i++) d += Math.abs(A[k + i] - B[k + i]);
      const v = Math.min(255, (d * 4) / (shrink * shrink));
      rgb[o++] = v, (rgb[o++] = v), (rgb[o++] = v);
    }
  }
  return rgb;
}
const font = ['C:/Windows/Fonts/arial.ttf', '/System/Library/Fonts/Helvetica.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find((f) => fs.existsSync(f));
function writeSheet(file, rows) {
  const rowH = TH + LABEL;
  const height = Math.ceil((rowH * rows.length) / 2) * 2;
  const buf = Buffer.alloc(SW * height * 3, 24);
  rows.forEach((row, n) =>
    row.cells.forEach((cell, k) => {
      for (let y = 0; y < TH; y++) cell.copy(buf, ((n * rowH + LABEL + y) * SW + k * (TW + GUTTER)) * 3, y * TW * 3, (y + 1) * TW * 3);
    })
  );
  const labels = font ? rows.map((r, n) => `drawtext=fontfile='${font.replace(':', '\\:')}':expansion=none:text='${r.label.replace(/[^\w .+()-]/g, ' ')}':x=6:y=${n * rowH + 5}:fontsize=15:fontcolor=white`) : [];
  return run(['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${SW}x${height}`, '-i', '-', '-vf', [...labels, 'format=yuvj420p'].join(','), '-frames:v', '1', '-q:v', '3', file], { input: buf });
}
/** 每个窗口最多挑 6 帧进联系表 */
const chosen = new Set();
for (const w of manifest.windows) {
  const n = w.sampleTimes.length;
  const take = Math.min(6, n);
  for (let i = 0; i < take; i++) chosen.add(`${w.name}:${take === 1 ? Math.floor(n / 2) : Math.round((i * (n - 1)) / (take - 1))}`);
}

// ---------------------------------------------------------------- 逐帧测量

const level = { ref: {}, cap: {} };
function measureFrame(w, i, Y, side, full) {
  const e = w.expectations;
  if (w.kind === 'pose') {
    const m = measureCard(Y, W, H);
    if (!m) return null;
    const fit = e.fit;
    return {
      sourceFrame: e.samples[i].sourceFrame === null ? null : m.frame,
      scale: Math.sqrt((m.w * m.h) / (CARD.width * CARD.height)) / fit,
      scaleX: m.w / CARD.width / fit, scaleY: m.h / CARD.height / fit,
      x: m.cx - W / 2, y: m.cy - H / 2, rotation: m.angle, contrast: m.contrast, edges: m.edges,
    };
  }
  if (w.kind === 'mask') return measureMask(Y, W, H, level[side].background ?? 57, full);
  if (w.kind === 'transition') return { level: meanOf(Y, W, e.patch) };
  if (w.kind === 'caption') return measureCaption(Y, W, H, level[side].plate ?? 112);
  return null;
}
/** 画面里最亮的一大片：蒙版窗口里就是没被遮住的底色 */
function brightest(Y) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < Y.length; i += 5) hist[Y[i]]++, n++;
  let v = 255;
  for (let left = n * 0.01; v > 0 && (left -= hist[v]) > 0; ) v--;
  return v;
}

const refIndexes = uniq('ri');
const capIndexes = uniq('ci');
const refFrames = readFrames(ref, refIndexes);
const capFrames = readFrames(cap, capIndexes);
const cursor = { ref: { i: -1 }, cap: { i: -1 } };
async function frameOf(side, stream, list, index) {
  const c = cursor[side];
  while (c.i < 0 || list[c.i] !== index) {
    const { value, done } = await stream.next();
    if (done) throw new Error(`${side} 的画面提前结束`);
    c.i++;
    const p = planes(value);
    // 亮度统一到参考的范围；色块窗口在校正之前读
    c.raw = p;
    c.p = side === 'cap' && lut ? { ...p, Y: p.Y.map((v) => lut[v]) } : p;
  }
  return c;
}

const rows = new Map(manifest.windows.map((w) => [w.name, []]));
const sheets = new Map();
for (const s of samples) {
  const { w, i } = s;
  const r = await frameOf('ref', refFrames, refIndexes, s.ri);
  const c = await frameOf('cap', capFrames, capIndexes, s.ci);
  const row = { t: s.t, refFrame: s.ri, capFrame: s.ci };
  if (w.kind === 'color') {
    row.patches = calibrate(w, r.p, c.raw);
    if (lut) c.p = { ...c.raw, Y: c.raw.Y.map((v) => lut[v]) };
  } else if (w.kind === 'gap') {
    const all = { x: 0, y: 0, width: W, height: H };
    row.ref = patchYuv(r.p, all);
    row.cap = patchYuv(c.p, all);
  } else {
    if (w.kind === 'pose' && !w.expectations.animated.length) {
      // 没有动画的窗口顺带记下底色：画布角上和测试卡旁边
      const corner = { x: 8, y: 8, width: 16, height: 16 };
      const side = { x: Math.round(W * 0.17), y: Math.round(H * 0.45), width: Math.round(W * 0.1), height: Math.round(H * 0.1) };
      for (const [k, f] of [['ref', r], ['cap', c]]) {
        if (w.name === 'static-classic') level[k].background ??= meanOf(f.p.Y, W, corner);
        if (w.name === 'static-wide') level[k].plate ??= meanOf(f.p.Y, W, side);
      }
    }
    const still = w.kind === 'mask' && w.expectations.clip.assetId === 'light';
    const full = (k, f) => (w.kind !== 'mask' ? 0 : still ? brightest(f.p.Y) : level[k].plate);
    row.ref = measureFrame(w, i, r.p.Y, 'ref', full('ref', r));
    row.cap = measureFrame(w, i, c.p.Y, 'cap', full('cap', c));
    if (w.kind === 'mask') {
      if (row.ref && row.cap) row.alphaDiff = alphaDifference(row.ref.alpha, row.cap.alpha);
      delete row.ref?.alpha;
      delete row.cap?.alpha;
    }
  }
  Object.assign(row, difference(r.p.Y, c.p.Y, W, H));
  rows.get(w.name).push(row);
  if (chosen.has(`${w.name}:${i}`)) {
    const list = sheets.get(w.name) ?? [];
    list.push({ t: s.t, row, cells: [thumb(r.p.Y, r.p.U, r.p.V), thumb(c.p.Y, c.p.U, c.p.V), thumbDiff(r.p.Y, c.p.Y)] });
    sheets.set(w.name, list);
  }
}

// ---------------------------------------------------------------- 汇总

const worst = (list) => list.filter((v) => v !== null && Number.isFinite(v)).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
const some = (list) => list.some((v) => v !== null && Number.isFinite(v));
const f = (v, d, sign = true) => (v === null || v === undefined || !Number.isFinite(v) ? '-' : `${sign && Number(v.toFixed(d)) > 0 ? '+' : ''}${Number(v.toFixed(d)) === 0 ? (0).toFixed(d) : v.toFixed(d)}`);

/** 一项指标：value 给表格看，ok 由各取样点自己的放宽量算出 */
const metric = (label, value, digits, unit, ok, extra) => ({ label, value: value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toFixed(4)), text: `${label} ${f(value, digits)}${unit}${extra ?? ''}`, ok });

/**
 * 关键帧整体早了还是晚了：把公式曲线前后移动，找和实测最贴的位置。
 * 同时允许一个小的整体倍率（或偏移），曲线是一条直线、两者分不开时优先算成时移。
 */
function keyframeLag(clip, params, points) {
  const series = params
    .map((p) => {
      const values = keyframesOf(clip, p).map((k) => k.v);
      const range = Math.max(...values) - Math.min(...values);
      return { p, range, ratio: p === 'scale' || p === 'opacity', data: points.filter((q) => q[p] !== null && Number.isFinite(q[p])).map((q) => [q.local, q[p]]) };
    })
    .filter((s) => s.range > 0 && s.data.length >= 3);
  if (!series.length) return null;
  const cost = (lag) => {
    let total = 0;
    for (const { p, range, ratio, data } of series) {
      const pairs = data.map(([t, v]) => [paramAt(clip, p, t - lag / FPS), v]);
      if (ratio) {
        const pull = 1e-3;
        const g = (pairs.reduce((s, [e, v]) => s + e * v, 0) + pull) / (pairs.reduce((s, [e]) => s + e * e, 0) + pull);
        total += (pairs.reduce((s, [e, v]) => s + (v - g * e) ** 2, 0) + pull * (g - 1) ** 2) / range ** 2 / pairs.length;
      } else {
        const pull = 0.05;
        const c = pairs.reduce((s, [e, v]) => s + v - e, 0) / (pairs.length + pull);
        total += (pairs.reduce((s, [e, v]) => s + (v - e - c) ** 2, 0) + pull * c * c) / range ** 2 / pairs.length;
      }
    }
    return total;
  };
  let best = { lag: 0, cost: cost(0) };
  for (let l = -60; l <= 60; l += 0.5) {
    const q = cost(l);
    if (q < best.cost * 0.999) best = { lag: l, cost: q };
  }
  const fine = Array.from({ length: 61 }, (_, i) => best.lag + (i - 30) * 0.05).map((lag) => ({ lag, cost: cost(lag) }));
  const low = fine.reduce((a, b) => (b.cost < a.cost ? b : a));
  // 突变的曲线在一帧之内怎么移都一样贴，取这一段的中点
  const same = fine.filter((q) => q.cost <= low.cost * 1.0001 + 1e-15);
  return { lag: (same[0].lag + same.at(-1).lag) / 2, residual: Math.sqrt(low.cost / series.length) };
}

/** 怎么前后移都贴不上，说明变化的幅度或走法本身不同，这时报「滞后几帧」会误导人 */
function lagMetric(lr, lc) {
  const off = lc.residual * 100;
  if (off > LIMITS.pose.curve) return { label: '关键帧曲线', value: Number(off.toFixed(2)), text: `关键帧曲线走法不同(偏差 ${off.toFixed(1)}%)`, ok: false, fit: { ref: lr, cap: lc } };
  const late = lc.lag - lr.lag;
  return { ...metric('关键帧滞后', late, 1, '帧', Math.abs(late) <= LIMITS.pose.keyLate), fit: { ref: lr, cap: lc } };
}

function summarizePose(w, list) {
  const L = LIMITS.pose;
  const { clip, animated } = w.expectations;
  const speed = clip.speed ?? 1;
  const ok = list.filter((r) => r.ref && r.cap);
  const missing = list.length - ok.length;
  // 透明度用卡片黑白之间的反差来量，以各自「没有动画」那段的反差为 1
  for (const r of ok) for (const k of ['ref', 'cap']) r[k].opacity = r[k].contrast === null || !level[k].contrast ? null : r[k].contrast / level[k].contrast;
  const near = (p, t) => {
    const mid = paramAt(clip, p, t);
    return Math.max(...[-1, 1].map((d) => Math.abs(paramAt(clip, p, t + d / FPS) - mid)));
  };
  const localOf = (r) => w.expectations.samples[list.indexOf(r)].local;
  const params = animated.filter((p) => p !== 'volume');
  const lagOf = (k) => (params.length ? keyframeLag(clip, params, ok.map((r) => ({ local: localOf(r), ...r[k] }))) : null);
  const lr = lagOf('ref');
  const lc = lagOf('cap');
  const key = lr && lc ? lagMetric(lr, lc) : null;
  const lateOf = (r) => (r.ref.sourceFrame !== null && r.cap.sourceFrame !== null ? (r.ref.sourceFrame - r.cap.sourceFrame) / speed : null);
  // 变速时取哪一个源帧有半帧左右的抖动，拟合成直线再拿去对齐；图片没有帧号，用关键帧的滞后代替
  const timed = ok.map((r) => [localOf(r), lateOf(r)]).filter(([, v]) => v !== null);
  const mt = timed.reduce((s, [t]) => s + t, 0) / (timed.length || 1);
  const ml = timed.reduce((s, [, v]) => s + v, 0) / (timed.length || 1);
  const drift = timed.length > 3 ? timed.reduce((s, [t, v]) => s + (t - mt) * (v - ml), 0) / timed.reduce((s, [t]) => s + (t - mt) ** 2, 1e-9) : 0;
  const smooth = (t) => (timed.length ? ml + drift * (t - mt) : key?.label === '关键帧滞后' ? key.value : 0);
  for (const r of ok) {
    const local = localOf(r);
    const late = lateOf(r);
    const shifted = local - smooth(local) / FPS;
    const moved = (p) => paramAt(clip, p, shifted) - paramAt(clip, p, local);
    const d = (p) => r.cap[p] - r.ref[p];
    r.error = {
      late,
      scalePct: (r.cap.scale / r.ref.scale - 1) * 100,
      // 去掉「内容晚了几帧」带来的部分，剩下的才是缩放本身的误差
      scalePctAligned: (r.cap.scale / r.ref.scale / (paramAt(clip, 'scale', shifted) / paramAt(clip, 'scale', local)) - 1) * 100,
      x: d('x'), y: d('y'), xAligned: d('x') - moved('x'), yAligned: d('y') - moved('y'),
      rotation: d('rotation'), opacity: r.cap.opacity === null || r.ref.opacity === null ? null : d('opacity'),
    };
    r.pass = {
      // 慢放时差一个源帧就是好几个时间线帧，那只是取整不同
      late: late === null || Math.abs(late) <= Math.max(L.late, 1 / speed) + 1e-6,
      scale: Math.abs(r.error.scalePct) <= L.scale + (near('scale', local) / paramAt(clip, 'scale', local)) * 100,
      position: Math.hypot(r.error.x, r.error.y) <= L.position + Math.hypot(near('x', local), near('y', local)),
      rotation: Math.abs(r.error.rotation) <= L.rotation + near('rotation', local),
      opacity: r.error.opacity === null || Math.abs(r.error.opacity) <= L.opacity + near('opacity', local),
    };
  }
  const every = (k) => ok.every((r) => r.pass[k]);
  const pick = (k) => worst(ok.map((r) => r.error[k]));
  const mad = ok.length ? list.reduce((s, r) => s + r.mad, 0) / list.length : null;
  const out = [];
  if (missing) out.push({ label: '认不出测试卡', value: missing, text: `${missing}/${list.length} 帧认不出测试卡`, ok: false });
  if (ok.length) {
    const lates = ok.map((r) => r.error.late);
    const mid = median(lates.filter((v) => v !== null));
    if (some(lates)) out.push({ ...metric('时移', worst(lates), 2, '帧', every('late')), median: mid, text: `时移 ${f(mid, 2)}帧${Math.abs(worst(lates) - mid) > 0.01 ? `(最大 ${f(worst(lates), 2)})` : ''}` });
    else if (w.expectations.samples[0].sourceFrame !== null) out.push({ label: '时移', value: null, text: '时移 读不出帧号', ok: false });
    // 内容晚、关键帧没晚的时候，去时移只会越去越偏，不显示
    const aligned = pick('scalePctAligned');
    const helps = animated.includes('scale') && Math.max(...ok.map((r) => Math.abs(r.error.scalePctAligned - r.error.scalePct))) > 0.05 && Math.abs(aligned) < Math.abs(pick('scalePct')) + 1;
    out.push(metric('缩放', pick('scalePct'), 2, '%', every('scale'), helps ? `(去时移 ${f(aligned, 2)}%)` : ''));
    out.push({ ...metric('位置', Math.hypot(pick('x'), pick('y')), 1, 'px', every('position')), text: `位置 ${f(pick('x'), 1)},${f(pick('y'), 1)}px`, x: pick('x'), y: pick('y') });
    out.push(metric('旋转', pick('rotation'), 2, '°', every('rotation')));
    out.push(metric('不透明度', pick('opacity'), 3, '', every('opacity')));
    if (key) out.push(key);
  }
  const all = mad ?? median(list.map((r) => r.mad));
  out.push({ label: 'MAD', value: all, text: `MAD ${all.toFixed(2)}`, ok: all <= L.mad });
  return out;
}

function summarizeMask(w, list) {
  const L = LIMITS.mask;
  const { clip } = w.expectations;
  const ok = list.filter((r) => r.ref && r.cap);
  const out = [];
  if (ok.length < list.length) out.push({ label: '看不到画面', value: list.length - ok.length, text: `${list.length - ok.length}/${list.length} 帧看不到画面`, ok: false });
  if (!ok.length) return out;
  const moving = Boolean(clip.keyframes);
  for (const r of ok) {
    const e = Object.fromEntries(['left', 'top', 'right', 'bottom'].map((k) => [k, r.cap[k] - r.ref[k]]));
    r.error = {
      ...e, area: (r.cap.area / r.ref.area - 1) * 100, soft: r.cap.soft - r.ref.soft,
      angle: r.ref.angle !== null && r.cap.angle !== null ? ((r.cap.angle - r.ref.angle + 270) % 180) - 90 : null, alpha: (r.alphaDiff ?? 0) * 100,
    };
    const local = r.t - 0.5 / FPS - clip.start;
    const step = moving ? Math.max(...['maskX', 'maskY'].map((p) => Math.max(...[-1, 1].map((d) => Math.abs(paramAt(clip, p, local + d / FPS) - paramAt(clip, p, local)))))) : 0;
    r.allow = L.edge + step;
  }
  const pick = (k) => worst(ok.map((r) => r.error[k]));
  const edges = ['left', 'top', 'right', 'bottom'];
  out.push({
    label: '外框', value: worst(edges.map(pick)), text: `外框 左${f(pick('left'), 0)} 上${f(pick('top'), 0)} 右${f(pick('right'), 0)} 下${f(pick('bottom'), 0)}px`,
    ok: ok.every((r) => edges.every((k) => Math.abs(r.error[k]) <= r.allow)),
  });
  out.push(metric('面积', pick('area'), 2, '%', Math.abs(pick('area')) <= L.area));
  const soft = ok[0];
  out.push({ label: '边缘过渡', value: pick('soft'), text: `边缘过渡 ${soft.ref.soft.toFixed(1)}→${soft.cap.soft.toFixed(1)}px`, ok: Math.abs(pick('soft')) <= L.softPx });
  if (clip.mask.rotation) out.push(metric('角度', pick('angle'), 2, '°', Math.abs(pick('angle')) <= L.angle && some(ok.map((r) => r.error.angle))));
  if (moving) {
    const points = (k) => ok.map((r) => ({ local: r.t - 0.5 / FPS - clip.start, maskX: (r[k].left + r[k].right) / 2 - W / 2 }));
    const [lr, lc] = [keyframeLag(clip, ['maskX'], points('ref')), keyframeLag(clip, ['maskX'], points('cap'))];
    if (lr && lc) out.push(lagMetric(lr, lc));
  }
  const mad = list.reduce((s, r) => s + r.mad, 0) / list.length;
  out.push({ label: 'MAD', value: mad, text: `MAD ${mad.toFixed(2)}`, ok: mad <= L.mad });
  return out;
}

/** 曲线变化的重心（什么时候在变）、10%–90% 的跨度（变了多久）和极值 */
function shapeOf(curve) {
  const steps = curve.slice(1).map((v, i) => Math.max(0, Math.abs(v - curve[i]) - 0.4));
  const total = steps.reduce((a, b) => a + b, 0);
  if (total < 5) return null;
  const crossing = (share) => {
    let sum = 0;
    for (let i = 0; i < steps.length; i++) {
      if (sum + steps[i] >= share * total) return i + (share * total - sum) / steps[i];
      sum += steps[i];
    }
    return steps.length;
  };
  return { centre: steps.reduce((s, v, i) => s + v * (i + 0.5), 0) / total, span: crossing(0.9) - crossing(0.1), max: Math.max(...curve), min: Math.min(...curve) };
}
function summarizeTransition(w, list) {
  const L = LIMITS.transition;
  const [r, c] = ['ref', 'cap'].map((k) => shapeOf(list.map((s) => s[k].level)));
  if (!r || !c) return [{ label: '转场', value: null, text: `${r ? 'CapCut' : '参考'}里看不出转场`, ok: false }];
  const at = (s) => f((s.centre + w.from * FPS - w.expectations.cut * FPS) / FPS, 2);
  const peak = w.expectations.type === 'flash' ? c.max - r.max : w.expectations.type === 'fadeblack' ? c.min - r.min : 0;
  const diff = Math.max(...list.map((s) => Math.abs(s.ref.level - s.cap.level)));
  return [
    { ...metric('重心', c.centre - r.centre, 1, '帧', Math.abs(c.centre - r.centre) <= L.centre), text: `重心 ${f(c.centre - r.centre, 1)}帧(距切点 ${at(r)}→${at(c)}秒)` },
    { ...metric('跨度', c.span - r.span, 1, '帧', Math.abs(c.span - r.span) <= L.span), text: `跨度 ${r.span.toFixed(1)}→${c.span.toFixed(1)}帧` },
    metric('极值', peak, 0, '级', Math.abs(peak) <= L.peak),
    { ...metric('曲线最大差', diff, 0, '级', true), info: true },
  ];
}

function summarizeCaption(w, list) {
  const L = LIMITS.caption;
  const { ref: r, cap: c } = list[0];
  if (!r || !c) return [{ label: '字幕', value: null, text: `${r ? 'CapCut' : '参考'}里看不到字幕`, ok: false }];
  const out = [];
  const same = Boolean(r.box) === Boolean(c.box);
  if (!same) out.push({ label: '底色', value: null, text: `底色 ${r.box ? '有→无' : '无→有'}`, ok: false });
  const boxed = r.box && c.box;
  const [a, b] = boxed ? [r.box, c.box] : [r.bounds, c.bounds];
  const size = (k) => { const v = boxed ? k.w : k.width; const h = boxed ? k.h : k.height; return [v, h]; };
  const [[aw, ah], [bw, bh]] = [size(a), size(b)];
  const pct = (p, q) => (q / p - 1) * 100;
  const sameSize = (p, q) => Math.abs(q - p) <= L.px || Math.abs(pct(p, q)) <= L.size;
  const where = boxed ? '框' : '外框';
  out.push({ label: `${where}位置`, value: Math.hypot(b.cx - a.cx, b.cy - a.cy), x: b.cx - a.cx, y: b.cy - a.cy, text: `${where}位置 ${f(b.cx - a.cx, 1)},${f(b.cy - a.cy, 1)}px`, ok: Math.hypot(b.cx - a.cx, b.cy - a.cy) <= L.position });
  out.push({ label: `${where}大小`, value: worst([pct(aw, bw), pct(ah, bh)]), w: pct(aw, bw), h: pct(ah, bh), text: `${where} ${aw.toFixed(0)}x${ah.toFixed(0)}→${bw.toFixed(0)}x${bh.toFixed(0)}`, ok: sameSize(aw, bw) && sameSize(ah, bh) });
  if (boxed) {
    out.push(metric('角度', b.angle - a.angle, 2, '°', Math.abs(b.angle - a.angle) <= L.angle));
    out.push(metric('底色深浅', b.contrast - a.contrast, 0, '级', Math.abs(b.contrast - a.contrast) <= L.level));
  }
  if (r.text && c.text) {
    const tw = pct(r.text.width, c.text.width);
    const th = pct(r.text.height, c.text.height);
    out.push({ label: '文字大小', value: worst([tw, th]), w: tw, h: th, text: `文字 宽${f(tw, 1)}% 高${f(th, 1)}%`, ok: sameSize(r.text.width, c.text.width) && sameSize(r.text.height, c.text.height) });
    out.push({ label: '行数', value: c.text.lines.length - r.text.lines.length, text: `行数 ${r.text.lines.length}→${c.text.lines.length}`, ok: r.text.lines.length === c.text.lines.length });
    const edge = (t) => {
      if (t.lines.length < 2) return null;
      const spread = (k) => Math.max(...t.lines.map((l) => l[k])) - Math.min(...t.lines.map((l) => l[k]));
      const middle = Math.max(...t.lines.map((l) => l.left + l.right)) - Math.min(...t.lines.map((l) => l.left + l.right));
      const list = [['左', spread('left')], ['中', middle / 2], ['右', spread('right')]];
      return list.sort((p, q) => p[1] - q[1])[0][0];
    };
    const [er, ec] = [edge(r.text), edge(c.text)];
    if (er && ec) out.push({ label: '对齐', value: null, text: `对齐 ${er}→${ec}`, ok: er === ec });
  } else out.push({ label: '文字', value: null, text: `${r.text ? 'CapCut' : '参考'}的字读不出来`, ok: false });
  out.push({ ...metric('SSIM', list[0].ssim, 3, '', true), text: `SSIM ${list[0].ssim.toFixed(3)}`, info: true });
  return out;
}

function summarizeAudio(m, w) {
  const L = LIMITS.audio;
  if (!m) return [{ label: '声音', value: null, text: '参考里没有声音', ok: false }];
  if (m.silent || !Number.isFinite(m.gainDb)) return [{ label: '声音', value: null, text: 'CapCut 里没有声音', ok: false }];
  const out = [];
  if (m.lost) out.push({ label: '时移', value: null, text: '时移 对不上(超出 ±0.3 秒，或包络本身不同)', ok: false });
  else if (m.lagMs !== null) out.push(metric('时移', m.lagMs, 0, '毫秒', Math.abs(m.lagMs) <= L.lagMs));
  out.push(metric('音量', m.gainDb, 2, 'dB', Math.abs(m.gainDb) <= L.gainDb));
  out.push({ ...metric('包络差', m.shapeDb, 2, 'dB', m.shapeDb <= L.shapeDb), text: `包络差 平均${m.shapeDb.toFixed(2)} 95%内${m.shapeP95Db.toFixed(2)}dB` });
  const drift = m.refHz && m.capHz ? (m.capHz / m.refHz - 1) * 100 : null;
  out.push({ label: '音高', value: drift, text: `音高 ${m.refHz?.toFixed(0) ?? '-'}→${m.capHz?.toFixed(0) ?? '-'}Hz`, ok: drift !== null && Math.abs(drift) <= L.pitch });
  return out;
}

// 透明度的基准：各自「没有动画」的第一段
for (const k of ['ref', 'cap']) level[k].contrast = rows.get('static-wide')?.find((r) => r[k]?.contrast)?.[k].contrast ?? null;

const [refPcm, capPcm] = await audioReady;
const audioAt = measureAudio(refPcm, capPcm);
const results = manifest.windows.map((w) => {
  const list = rows.get(w.name);
  let extra = {};
  let metrics;
  const ended = list.filter((r) => r.t > cap.last + 2 / FPS).length;
  // 成片已经放完，取到的只是最后一帧，量出来的数没有意义
  if (ended) metrics = [{ label: '成片太短', value: ended, text: `CapCut 成片在 ${cap.last.toFixed(1)} 秒就结束了`, ok: false }];
  else if (w.kind === 'pose') metrics = summarizePose(w, list);
  else if (w.kind === 'mask') metrics = summarizeMask(w, list);
  else if (w.kind === 'transition') metrics = summarizeTransition(w, list);
  else if (w.kind === 'caption') metrics = summarizeCaption(w, list);
  else if (w.kind === 'audio') metrics = summarizeAudio((extra.audio = audioAt(w)), w);
  else if (w.kind === 'color') {
    const p = list[0].patches;
    metrics = [metric('灰阶', p.grey, 1, '级', p.grey <= LIMITS.color.grey), metric('彩色', p.color, 1, '级', p.color <= LIMITS.color.color)];
  } else {
    const d = worst(list[0].cap.map((v, i) => v - list[0].ref[i]));
    metrics = [{ ...metric('底色', d, 1, '级', Math.abs(d) <= LIMITS.gap.level), text: `底色亮度 ${list[0].ref[0].toFixed(0)}→${list[0].cap[0].toFixed(0)}` }];
  }
  const failed = metrics.filter((m) => !m.ok).map((m) => m.label);
  return { name: w.name, kind: w.kind, from: w.from, to: w.to, pass: !failed.length, failed, metrics, ...extra, samples: list };
});

// ---------------------------------------------------------------- 输出

const sheetJobs = [...sheets].map(([name, list]) => ({
  file: path.join(out, 'sheets', `${String(manifest.windows.findIndex((w) => w.name === name) + 1).padStart(2, '0')}-${name}.jpg`),
  rows: list.map((s) => ({ cells: s.cells, label: `${name}  ${s.t.toFixed(3)} s   left JsonCut   middle CapCut   right diff x4   MAD ${s.row.mad.toFixed(2)}   SSIM ${s.row.ssim.toFixed(3)}` })),
}));
const visual = results.filter((r) => sheets.has(r.name));
for (let i = 0; i < visual.length; i += 8) {
  sheetJobs.push({
    file: path.join(out, 'sheets', `overview-${i / 8 + 1}.jpg`),
    rows: visual.slice(i, i + 8).map((r) => {
      const s = sheets.get(r.name).reduce((a, b) => (b.row.mad > a.row.mad ? b : a));
      return { cells: s.cells, label: `${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  ${s.t.toFixed(3)} s   MAD ${s.row.mad.toFixed(2)}   SSIM ${s.row.ssim.toFixed(3)}` };
    }),
  });
}
await pool(sheetJobs, 3, (j) => writeSheet(j.file, j.rows));

const brief = ({ times, ...rest }) => rest;
const lates = results.filter((r) => r.kind === 'pose').flatMap((r) => r.samples.map((s) => s.error?.late)).filter((v) => v !== null && v !== undefined);
const summary = { windows: results.length, failed: results.filter((r) => !r.pass).map((r) => r.name), medianLateFrames: lates.length ? median(lates) : null };
writeJson(path.join(out, 'results.json'), { manifest: path.resolve(manifestFile), reference: brief(ref), capcut: brief(cap), colour, levels: level, limits: LIMITS, summary, windows: results });

const line = (label, i) => `${label}  ${i.width}x${i.height}  ${i.fps} fps  ${i.frames} 帧  ${i.duration} 秒  首帧 ${i.first.toFixed(3)}  ${i.tagged}${i.audio ? '' : '  没有声音'}`;
console.log(line('参考  ', ref));
console.log(line('CapCut', cap));
if (Math.abs(cap.width / cap.height / (W / H) - 1) > 0.005) console.log('注意：CapCut 成片的画幅和工程不同，已硬拉到工程尺寸再比');
if (colour.ref) {
  const say = (c) => `${c.matrix}/${c.range}（误差 ${c.err}）`;
  console.log(`色彩    参考 ${say(colour.ref)}，CapCut ${say(colour.cap)}，亮度校正 ${colour.fitted ? `×${colour.gain.toFixed(3)} ${f(colour.offset, 1)}` : '没做：灰阶对不上'}`);
}
console.log('');
const nameW = Math.max(...results.map((r) => r.name.length));
for (const r of results) {
  console.log(`${r.pass ? '通过  ' : '不合格'}  ${r.name.padEnd(nameW)}  ${r.from.toFixed(1).padStart(4)}–${r.to.toFixed(1).padEnd(4)}  ${r.metrics.map((m) => (m.ok ? m.text : `[${m.text}]`)).join('  ')}`);
}
console.log(`
合格线（方括号里是超出的项；会动的参数另外放宽一帧的变化量）
  pose        时移 ≤${LIMITS.pose.late}帧  关键帧滞后 ≤${LIMITS.pose.keyLate}帧  曲线偏差 ≤${LIMITS.pose.curve}%  缩放 ≤${LIMITS.pose.scale}%  位置 ≤${LIMITS.pose.position}px  旋转 ≤${LIMITS.pose.rotation}°  不透明度 ≤${LIMITS.pose.opacity}  MAD ≤${LIMITS.pose.mad}
  mask        外框 ≤${LIMITS.mask.edge}px  面积 ≤${LIMITS.mask.area}%  边缘过渡 ≤${LIMITS.mask.softPx}px  角度 ≤${LIMITS.mask.angle}°  关键帧同 pose  MAD ≤${LIMITS.mask.mad}
  transition  重心 ≤${LIMITS.transition.centre}帧  跨度 ≤${LIMITS.transition.span}帧  极值 ≤${LIMITS.transition.peak}级
  caption     位置 ≤${LIMITS.caption.position}px  框和文字大小 ≤${LIMITS.caption.size}% 或 ${LIMITS.caption.px}px  角度 ≤${LIMITS.caption.angle}°  底色 ≤${LIMITS.caption.level}级  行数、对齐、有无底色一致
  audio       时移 ≤${LIMITS.audio.lagMs}毫秒  音量 ≤${LIMITS.audio.gainDb}dB  包络差 ≤${LIMITS.audio.shapeDb}dB  音高 ≤${LIMITS.audio.pitch}%
  color       灰阶 ≤${LIMITS.color.grey}级  彩色 ≤${LIMITS.color.color}级（各按自己的矩阵换算后）    gap  底色 ≤${LIMITS.gap.level}级`);
console.log(`\n${results.length - summary.failed.length}/${results.length} 个窗口合格，画面时移中位数 ${f(summary.medianLateFrames, 2)} 帧，用时 ${seconds(began)} 秒\n${path.join(out, 'results.json')}\n${path.join(out, 'sheets')}`);
