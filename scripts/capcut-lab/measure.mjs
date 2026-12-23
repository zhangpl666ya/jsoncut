// 从一帧亮度图里量东西。坐标是连续的：像素 i 占 [i, i+1]，画布中心就是 W/2、H/2。
import { CARD, CELLS, codeOf } from './common.mjs';

export const median = (list) => {
  if (!list.length) return NaN;
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 双线性取值；出了画面返回 NaN */
function at(L, W, H, x, y) {
  const fx = x - 0.5;
  const fy = y - 0.5;
  if (fx < 0 || fy < 0 || fx > W - 1 || fy > H - 1) return NaN;
  const x0 = Math.min(W - 2, fx | 0);
  const y0 = Math.min(H - 2, fy | 0);
  const u = fx - x0;
  const v = fy - y0;
  const i = y0 * W + x0;
  return (L[i] * (1 - u) + L[i + 1] * u) * (1 - v) + (L[i + W] * (1 - u) + L[i + W + 1] * u) * v;
}

// ---------------------------------------------------------------- 找矩形

const STEP = 4;

/** 每 4 个像素取一点，找出满足条件的最大连通块 */
function largestBlob(L, W, H, hit) {
  const w = Math.floor(W / STEP);
  const h = Math.floor(H / STEP);
  const mark = new Uint8Array(w * h);
  let total = 0;
  for (let y = 0; y < h; y++) {
    const row = (y * STEP + (STEP >> 1)) * W + (STEP >> 1);
    for (let x = 0; x < w; x++) if (hit(L[row + x * STEP])) mark[y * w + x] = 1, total++;
  }
  let best = null;
  const queue = new Int32Array(w * h);
  for (let s = 0; s < mark.length; s++) {
    if (mark[s] !== 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    mark[s] = 2;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < mark.length && mark[j] === 1) mark[j] = 2, (queue[tail++] = j);
      }
    }
    if (!best || tail > best.length) best = queue.slice(0, tail);
  }
  return { cells: best, total, w, h };
}

/** 逐行填满后算二阶矩：矩形里挖了字或方格也不影响 */
function momentsRect({ cells, w }) {
  const rows = new Map();
  for (const i of cells) {
    const y = Math.floor(i / w);
    const x = i % w;
    const r = rows.get(y);
    if (!r) rows.set(y, [x, x]);
    else if (x < r[0]) r[0] = x;
    else if (x > r[1]) r[1] = x;
  }
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const [y, [a, b]] of rows) {
    for (let x = a; x <= b; x++) n++, (sx += x), (sy += y), (sxx += x * x), (syy += y * y), (sxy += x * y);
  }
  const cx = sx / n;
  const cy = sy / n;
  const uu = sxx / n - cx * cx + 1 / 12;
  const vv = syy / n - cy * cy + 1 / 12;
  const uv = sxy / n - cx * cy;
  const angle = 0.5 * Math.atan2(2 * uv, uu - vv);
  const mid = (uu + vv) / 2;
  const dif = Math.hypot((uu - vv) / 2, uv);
  return {
    cx: (cx + 0.5) * STEP, cy: (cy + 0.5) * STEP, angle,
    w: Math.sqrt(12 * (mid + dif)) * STEP, h: Math.sqrt(12 * Math.max(0, mid - dif)) * STEP, filled: n,
  };
}

/** 直线拟合 v = a + b*s，反复去掉离群点 */
function fitLine(points) {
  let list = points;
  let line = null;
  for (let round = 0; round < 3; round++) {
    if (list.length < 6) return null;
    let n = 0, s = 0, v = 0, ss = 0, sv = 0;
    for (const p of list) n++, (s += p[0]), (v += p[1]), (ss += p[0] * p[0]), (sv += p[0] * p[1]);
    const b = (n * sv - s * v) / (n * ss - s * s || 1);
    line = { a: (v - b * s) / n, b, n };
    const limit = Math.max(0.35, 3 * median(list.map((p) => Math.abs(p[1] - line.a - b * p[0]))));
    list = list.filter((p) => Math.abs(p[1] - line.a - b * p[0]) <= limit);
  }
  return line;
}

/**
 * 从粗略位置出发，沿四条边的法线找明暗交界，亚像素拟合。
 * reach：法线方向最多看多远；span：每条边只用中间这一截（圆角不算）。边出了画面就标成缺失。
 */
function refine(L, W, H, start, { reach, span, aspect }) {
  let r = { ...start };
  let edges = 4;
  let contrast = 0;
  for (let round = 0; round < 4; round++) {
    const R = Math.max(3, reach(r) / (round ? 1.6 : 1));
    const c = Math.cos(r.angle);
    const s = Math.sin(r.angle);
    const point = (u, v) => at(L, W, H, r.cx + u * c - v * s, r.cy + u * s + v * c);
    const sides = [
      { half: r.w / 2, len: r.h, sign: 1, get: (d, q) => point(d, q) },
      { half: r.w / 2, len: r.h, sign: -1, get: (d, q) => point(-d, q) },
      { half: r.h / 2, len: r.w, sign: 1, get: (d, q) => point(q, d) },
      { half: r.h / 2, len: r.w, sign: -1, get: (d, q) => point(q, -d) },
    ];
    const N = 80;
    const along = (side, i) => ((i + 0.5) / N - 0.5) * side.len * span;
    const inner = [];
    const outer = [];
    for (const side of sides) {
      for (let i = 0; i < N; i += 4) {
        const a = side.get(side.half - R, along(side, i));
        const b = side.get(side.half + R, along(side, i));
        if (!Number.isNaN(a) && !Number.isNaN(b)) inner.push(a), outer.push(b);
      }
    }
    const lo = median(outer);
    const hi = median(inner);
    contrast = hi - lo;
    if (!(Math.abs(contrast) > 3)) return null;
    const mid = (lo + hi) / 2;
    const sign = Math.sign(contrast);
    const lines = sides.map((side) => {
      const points = [];
      for (let i = 0; i < N; i++) {
        const q = along(side, i);
        let before = side.get(side.half - R, q);
        for (let d = -R + 0.5; d <= R; d += 0.5) {
          const now = side.get(side.half + d, q);
          if (Number.isNaN(now)) break;
          if ((before - mid) * sign > 0 && (now - mid) * sign <= 0) {
            points.push([q, side.sign * (side.half + d - 0.5 + (0.5 * (before - mid)) / (before - now))]);
            break;
          }
          before = now;
        }
      }
      return points.length >= N * 0.4 ? fitLine(points) : null;
    });
    const [right, left, bottom, top] = lines;
    edges = lines.filter(Boolean).length;
    if (edges < 2) return null;
    let turn = 0;
    let weight = 0;
    for (const [line, len, dir] of [[right, r.h, -1], [left, r.h, -1], [bottom, r.w, 1], [top, r.w, 1]]) {
      if (line) (turn += dir * line.b * len * len), (weight += len * len);
    }
    turn /= weight;
    let w = right && left ? right.a - left.a : null;
    let h = bottom && top ? bottom.a - top.a : null;
    if (w === null && h === null) return null;
    // 有一边出了画面：按已知的长宽比补
    if (w === null) w = aspect ? h * aspect : r.w;
    if (h === null) h = aspect ? w / aspect : r.h;
    const du = right && left ? (right.a + left.a) / 2 : right ? right.a - w / 2 : left ? left.a + w / 2 : 0;
    const dv = bottom && top ? (bottom.a + top.a) / 2 : bottom ? bottom.a - h / 2 : top ? top.a + h / 2 : 0;
    r = { ...r, cx: r.cx + du * c - dv * s, cy: r.cy + du * s + dv * c, w, h, angle: r.angle + turn };
  }
  return { cx: r.cx, cy: r.cy, w: r.w, h: r.h, angle: (r.angle * 180) / Math.PI, edges, contrast };
}

// ---------------------------------------------------------------- 测试卡

/** 帧号：把 12 个方格当成第 n 帧和第 n+1 帧的混合来解，叠帧时得到小数 */
function readCode(L, W, H, pose) {
  const k = pose.w / CARD.width;
  const ky = pose.h / CARD.height;
  const c = Math.cos((pose.angle * Math.PI) / 180);
  const s = Math.sin((pose.angle * Math.PI) / 180);
  const seen = CELLS.map((cell) => {
    let sum = 0;
    for (let j = 0; j < 7; j++) {
      for (let i = 0; i < 7; i++) {
        const u = (cell.x + CARD.cellW * (0.2 + 0.1 * i) - CARD.width / 2) * k;
        const v = (cell.y + CARD.cellH * (0.2 + 0.1 * j) - CARD.height / 2) * ky;
        sum += at(L, W, H, pose.cx + u * c - v * s, pose.cy + u * s + v * c);
      }
    }
    return sum / 49;
  });
  const white = Math.max(...seen);
  const black = Math.min(...seen);
  if (!(white - black > 4)) return null;
  const v = seen.map((x) => (white - x) / (white - black));
  let best = null;
  for (let n = 0; n < 1023; n++) {
    const a = codeOf(n);
    const b = codeOf(n + 1);
    let dot = 0, len = 0;
    for (let i = 0; i < 12; i++) (dot += (v[i] - a[i]) * (b[i] - a[i])), (len += (b[i] - a[i]) ** 2);
    const f = Math.max(0, Math.min(1, dot / len));
    let err = 0;
    for (let i = 0; i < 12; i++) err += (v[i] - a[i] - f * (b[i] - a[i])) ** 2;
    if (!best || err < best.err) best = { n, f, err };
  }
  if (Math.sqrt(best.err / 12) > 0.15) return null;
  const f = best.f < 0.15 ? 0 : best.f > 0.85 ? 1 : Number(best.f.toFixed(2));
  return { frame: best.n + f, contrast: white - black };
}

/** 白卡片是画面里最亮的一块；找不到时返回 null */
export function measureCard(L, W, H) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < L.length; i += 7) hist[L[i]]++, n++;
  let hi = 255;
  for (let left = n * 0.003; hi > 0 && (left -= hist[hi]) > 0; ) hi--;
  let mode = 0;
  for (let i = 1; i < 256; i++) if (hist[i] > hist[mode]) mode = i;
  if (hi - mode < 8) return null;
  const threshold = hi - 0.35 * (hi - mode);
  const blob = largestBlob(L, W, H, (v) => v > threshold);
  if (!blob.cells || blob.cells.length < 60) return null;
  const aspect = CARD.width / CARD.height;
  const pose = refine(L, W, H, momentsRect(blob), { reach: (r) => Math.min(12, r.h * 0.1), span: 0.84, aspect });
  if (!pose) return null;
  const code = readCode(L, W, H, pose);
  return { ...pose, frame: code?.frame ?? null, contrast: code?.contrast ?? null };
}

// ---------------------------------------------------------------- 蒙版

/** 把画面还原成透明度，再算面积、重心、外框、边缘宽度和朝向 */
export function measureMask(L, W, H, background, full) {
  const alpha = new Float32Array(W * H);
  const table = Float32Array.from({ length: 256 }, (_, v) => Math.min(1, Math.abs(v - background) / Math.max(1, Math.abs(full - background))));
  let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, soft = 0, slope = 0;
  let x0 = W, x1 = -1, y0 = H, y1 = -1;
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      const a = table[L[i]];
      alpha[i] = a;
      if (a < 0.04) continue;
      area += a;
      sx += a * x, sy += a * y, sxx += a * x * x, syy += a * y * y, sxy += a * x * y;
      if (a > 0.1 && a < 0.9) soft++;
      if (a >= 0.5) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (area < 100 || x1 < 0) return null;
  // 透明度的总变差等于轮廓长度，过渡带的像素数除以它就是过渡带的宽度
  for (let y = 1; y < H - 1; y++) {
    for (let i = y * W + 1; i < y * W + W - 1; i++) {
      const gx = alpha[i + 1] - alpha[i - 1];
      const gy = alpha[i + W] - alpha[i - W];
      if (gx || gy) slope += Math.hypot(gx, gy) / 2;
    }
  }
  const cx = sx / area;
  const cy = sy / area;
  const uu = sxx / area - cx * cx;
  const vv = syy / area - cy * cy;
  const uv = sxy / area - cx * cy;
  const long = Math.hypot((uu - vv) / 2, uv) / ((uu + vv) / 2);
  return {
    alpha,
    area, cx: cx + 0.5, cy: cy + 0.5,
    left: x0, top: y0, right: x1 + 1, bottom: y1 + 1,
    soft: slope > 1 ? soft / slope : 0,
    // 接近圆或正方形时没有朝向可言
    angle: long > 0.1 ? (0.5 * Math.atan2(2 * uv, uu - vv) * 180) / Math.PI : null,
  };
}

export function alphaDifference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// ---------------------------------------------------------------- 字幕

/** 一块区域里文字的外框和分行。origin 是区域中心，u、v 沿字幕自己的横竖方向 */
function textRows(L, W, H, area, base, corner = 0) {
  const c = Math.cos((area.angle * Math.PI) / 180);
  const s = Math.sin((area.angle * Math.PI) / 180);
  const w = Math.max(1, Math.floor(area.w));
  const h = Math.max(1, Math.floor(area.h));
  const ink = new Float32Array(w * h);
  let peak = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x + 0.5 - w / 2;
      const v = y + 0.5 - h / 2;
      // 圆角外面露出的底图不是文字
      if (w / 2 - Math.abs(u) + h / 2 - Math.abs(v) < corner) continue;
      const d = Math.abs(at(L, W, H, area.cx + u * c - v * s, area.cy + u * s + v * c) - base) || 0;
      ink[y * w + x] = d;
      if (d > peak) peak = d;
    }
  }
  const limit = Math.max(12, peak * 0.4);
  const lines = [];
  let open = null;
  for (let y = 0; y <= h; y++) {
    let a = -1;
    let b = -1;
    if (y < h) for (let x = 0; x < w; x++) if (ink[y * w + x] > limit) (a = a < 0 ? x : a), (b = x);
    if (a >= 0) {
      open ??= { top: y, bottom: y, left: a, right: b };
      open.bottom = y;
      open.left = Math.min(open.left, a);
      open.right = Math.max(open.right, b);
    } else if (open) lines.push(open), (open = null);
  }
  if (!lines.length) return null;
  // 笔画之间偶尔整行断开（例如「二」），把太薄的一截并进相邻的行
  const tallest = Math.max(...lines.map((l) => l.bottom - l.top + 1));
  const merged = [];
  for (const l of lines) {
    const last = merged.at(-1);
    const thin = (q) => q.bottom - q.top + 1 < tallest * 0.45;
    if (last && (thin(l) || thin(last)) && l.bottom - last.top + 1 <= tallest * 1.15) {
      last.bottom = l.bottom;
      last.left = Math.min(last.left, l.left);
      last.right = Math.max(last.right, l.right);
    } else merged.push({ ...l });
  }
  const box = {
    left: Math.min(...merged.map((l) => l.left)) - w / 2,
    right: Math.max(...merged.map((l) => l.right)) + 1 - w / 2,
    top: merged[0].top - h / 2,
    bottom: merged.at(-1).bottom + 1 - h / 2,
  };
  return {
    width: box.right - box.left, height: box.bottom - box.top,
    dx: (box.left + box.right) / 2, dy: (box.top + box.bottom) / 2,
    lines: merged.map((l) => ({ left: l.left - w / 2, right: l.right + 1 - w / 2, top: l.top - h / 2, bottom: l.bottom + 1 - h / 2 })),
  };
}

/** 真的底框紧贴边缘的一圈颜色均匀；粗描边的字连成一片时不是 */
function evenRim(L, W, H, box, base) {
  const c = Math.cos((box.angle * Math.PI) / 180);
  const s = Math.sin((box.angle * Math.PI) / 180);
  let good = 0;
  let n = 0;
  for (let i = 0; i < 60; i++) {
    const q = (i + 0.5) / 60 - 0.5;
    for (const [u, v] of [[q * 0.6 * box.w, box.h / 2 - 4], [q * 0.6 * box.w, 4 - box.h / 2], [box.w / 2 - 4, q * 0.4 * box.h], [4 - box.w / 2, q * 0.4 * box.h]]) {
      n++;
      if (Math.abs(at(L, W, H, box.cx + u * c - v * s, box.cy + u * s + v * c) - base) < Math.abs(box.contrast) * 0.25) good++;
    }
  }
  return good > n * 0.9;
}

export function measureCaption(L, W, H, plate) {
  let peak = 0;
  const hist = new Uint32Array(256);
  for (let i = 0; i < L.length; i += 3) hist[Math.min(255, Math.round(Math.abs(L[i] - plate)))]++;
  for (let v = 255, left = 40; v > 0; v--) if ((left -= hist[v]) <= 0) { peak = v; break; }
  if (peak < 15) return null;
  const limit = Math.max(10, peak * 0.3);
  const rows = new Uint32Array(H);
  const cols = new Uint32Array(W);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) if (Math.abs(L[i] - plate) > limit) rows[y]++, cols[x]++;
  const first = (list) => list.findIndex((n) => n >= 2);
  const last = (list) => list.findLastIndex((n) => n >= 2);
  const left = first(cols), right = last(cols) + 1, top = first(rows), bottom = last(rows) + 1;
  if (left < 0 || top < 0) return null;
  const bounds = { left, top, right, bottom, width: right - left, height: bottom - top, cx: (left + right) / 2, cy: (top + bottom) / 2 };

  // 有底色时整条字幕是一个实心块；没有底色时最大的连通块只是一个字
  const blob = largestBlob(L, W, H, (v) => Math.abs(v - plate) > limit);
  const rough = blob.cells && momentsRect(blob);
  const solid = rough && blob.cells.length > 0.9 * blob.total && blob.total > 0.7 * rough.filled && rough.filled * STEP * STEP > 0.8 * rough.w * rough.h;
  let box = solid ? refine(L, W, H, rough, { reach: (r) => Math.min(7, r.h * 0.1), span: 0.5 }) : null;
  if (box && !evenRim(L, W, H, box, plate + box.contrast)) box = null;
  if (!box) return { bounds, box: null, text: textRows(L, W, H, { cx: bounds.cx, cy: bounds.cy, w: bounds.width + 4, h: bounds.height + 4, angle: 0 }, plate) };
  const base = plate + box.contrast;
  // 往里收一点，边框和圆角不算进文字
  return { bounds, box, text: textRows(L, W, H, { ...box, w: box.w - 8, h: box.h - 6 }, base, Math.min(36, box.h * 0.3)) };
}

// ---------------------------------------------------------------- 整帧差异

/** 平均绝对差、差得明显的像素占比、SSIM（8x8 窗口、步长 4，与 FFmpeg 的 ssim 滤镜同一算法，只看亮度） */
export function difference(A, B, W, H) {
  const bw = W >> 2;
  const bh = H >> 2;
  const sums = new Float64Array(bw * bh * 5);
  let abs = 0;
  let bad = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let a = 0, b = 0, aa = 0, bb = 0, ab = 0;
      for (let y = 0; y < 4; y++) {
        let i = (by * 4 + y) * W + bx * 4;
        for (let x = 0; x < 4; x++, i++) {
          const p = A[i];
          const q = B[i];
          const d = p > q ? p - q : q - p;
          abs += d;
          if (d > 20) bad++;
          a += p, b += q, aa += p * p, bb += q * q, ab += p * q;
        }
      }
      const k = (by * bw + bx) * 5;
      sums[k] = a, (sums[k + 1] = b), (sums[k + 2] = aa), (sums[k + 3] = bb), (sums[k + 4] = ab);
    }
  }
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  let ssim = 0;
  for (let y = 0; y < bh - 1; y++) {
    for (let x = 0; x < bw - 1; x++) {
      const k = (y * bw + x) * 5;
      const d = k + bw * 5;
      const block = (j) => (sums[k + j] + sums[k + 5 + j] + sums[d + j] + sums[d + 5 + j]) / 64;
      const ma = block(0);
      const mb = block(1);
      const va = block(2) - ma * ma;
      const vb = block(3) - mb * mb;
      const cov = block(4) - ma * mb;
      ssim += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
    }
  }
  const pixels = bw * bh * 16;
  return { mad: abs / pixels, bad: bad / pixels, ssim: ssim / ((bw - 1) * (bh - 1)) };
}

export function meanOf(P, stride, { x, y, width, height }) {
  let sum = 0;
  for (let j = y; j < y + height; j++) for (let i = x; i < x + width; i++) sum += P[j * stride + i];
  return sum / (width * height);
}

// ---------------------------------------------------------------- 声音

const RATE = 48000;
const HOP = 240;
const FLOOR = -60;

/** 每 5 毫秒一个点的响度（20 毫秒窗口） */
function envelope(pcm) {
  const n = Math.floor(pcm.length / HOP);
  const power = new Float64Array(n);
  for (let k = 0; k < n; k++) for (let i = k * HOP; i < (k + 1) * HOP; i++) power[k] += pcm[i] * pcm[i];
  return Float64Array.from({ length: n }, (_, k) => {
    let sum = 0, c = 0;
    for (let j = Math.max(0, k - 2); j < Math.min(n, k + 2); j++) (sum += power[j]), c++;
    return Math.max(FLOOR, 10 * Math.log10(sum / (c * HOP) + 1e-12));
  });
}

/** 上行过零点间隔的中位数 → 主频；开头混进一小段静音噪声也不受影响 */
function pitch(pcm, from, to) {
  let last = -1;
  const gaps = [];
  for (let i = Math.max(1, Math.round(from * RATE)); i < Math.min(pcm.length, to * RATE); i++) {
    if (pcm[i - 1] < 0 && pcm[i] >= 0) {
      const t = i - pcm[i] / (pcm[i] - pcm[i - 1]);
      if (last >= 0) gaps.push(t - last);
      last = t;
    }
  }
  return gaps.length > 10 ? RATE / median(gaps) : null;
}

export function measureAudio(refPcm, capPcm) {
  const refEnv = envelope(refPcm);
  const capEnv = envelope(capPcm);
  const get = (env, k) => (k >= 0 && k < env.length ? env[k] : FLOOR);
  return ({ from, to }) => {
    const step = HOP / RATE;
    let a = Math.round((from + 0.03) / step);
    let b = Math.round((to - 0.03) / step);
    const ref = Array.from({ length: b - a }, (_, i) => get(refEnv, a + i));
    const curve = { step: 0.05, ref: ref.filter((_, i) => i % 10 === 0).map((v) => +v.toFixed(1)), cap: ref.map((_, i) => get(capEnv, a + i)).filter((_, i) => i % 10 === 0).map((v) => +v.toFixed(1)) };
    const heard = ref.filter((v) => v > FLOOR + 5);
    if (!heard.length) return null;
    if (Math.max(...Array.from({ length: b - a }, (_, i) => get(capEnv, a + i))) < FLOOR + 5) return { silent: true, lagMs: null, gainDb: null, envelope: curve };
    // 响度一直不变的窗口量不出早晚；两头多让一点，免得把前后的静音算进来
    const varies = Math.max(...heard) - Math.min(...heard) > 3;
    if (!varies) (a += 16), (b -= 16);
    const compare = (lag) => {
      const diffs = [];
      for (let k = Math.max(a, a - lag); k < Math.min(b, b - lag); k++) {
        const x = get(refEnv, k);
        const y = get(capEnv, k + lag);
        // 太轻的地方两边都只剩编码噪声
        if (Math.max(x, y) > -45) diffs.push(y - x);
      }
      const gain = median(diffs);
      const rest = diffs.map((d) => Math.abs(d - gain)).sort((p, q) => p - q);
      return { gain, mean: rest.reduce((p, q) => p + q, 0) / (rest.length || 1), p95: rest[Math.floor(rest.length * 0.95)] ?? 0 };
    };
    let lag = 0;
    let lost = false;
    if (varies) {
      const reach = Math.round(Math.min(0.3, (to - from) * 0.3) / step);
      let best = Infinity;
      for (let s = -reach; s <= reach; s++) {
        const cost = compare(s).mean + Math.abs(s) * 1e-6;
        if (cost < best) (best = cost), (lag = s);
      }
      // 顶到搜索范围的边上，说明没找到真正对得上的位置
      if (Math.abs(lag) === reach) (lost = true), (lag = 0);
    }
    const { gain, mean, p95 } = compare(lag);
    return {
      lagMs: varies && !lost ? lag * step * 1000 : null, lost, gainDb: gain, shapeDb: mean, shapeP95Db: p95,
      refHz: pitch(refPcm, from + 0.05, to - 0.05), capHz: pitch(capPcm, from + 0.05, to - 0.05),
      envelope: curve,
    };
  };
}
