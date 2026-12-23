/**
 * 蒙版：预览的 SVG 和成片的灰度图都从 maskGeometry 来，两边形状、羽化一致。
 * 坐标以片段自己的画面中心为原点，单位是工程像素（按画面 100% 大小算），画面移动、缩放、旋转时蒙版跟着走。
 */
import type { Clip, ClipMask, MaskType } from '../types.ts';
import { clearKeyframes, MASK_PARAMS, paramAt } from './keyframes.ts';

export const MASK_TYPES: ReadonlyArray<{ value: MaskType; label: string; title: string }> = [
  { value: 'linear', label: '线性', title: '一条线，只留一侧' },
  { value: 'mirror', label: '镜面', title: '两条平行线，只留中间' },
  { value: 'circle', label: '圆形', title: '圆或椭圆，只留里面' },
  { value: 'rect', label: '矩形', title: '矩形，可以带圆角' },
];

export const isMaskType = (v: unknown): v is MaskType => MASK_TYPES.some((m) => m.value === v);

/** 换成这种形状时的初始大小；已有蒙版只换形状，位置、大小、羽化都留着 */
export function defaultMask(type: MaskType, picture: { width: number; height: number }, current?: ClipMask): ClipMask {
  const side = Math.round(Math.min(picture.width, picture.height) * 0.6);
  const size =
    type === 'rect'
      ? { width: Math.round(picture.width * 0.6), height: side }
      : { width: side, height: type === 'mirror' ? Math.round(picture.height * 0.4) : side };
  return { x: 0, y: 0, ...size, ...current, type };
}

/** 画面放进画布后有多大（缩放 100% 时） */
export function pictureSize(canvas: { width: number; height: number }, asset?: { width?: number; height?: number }) {
  if (!asset?.width || !asset.height) return { width: canvas.width, height: canvas.height };
  const fit = Math.min(canvas.width / asset.width, canvas.height / asset.height);
  return { width: asset.width * fit, height: asset.height * fit };
}

const MASK_NUMBERS = { x: -100000, y: -100000, width: 1, height: 1, rotation: -36000, feather: 0, radius: 0 } as const;

/** 检查外部写进来的蒙版，写错时抛出带改法的错误 */
export function assertMask(mask: unknown): asserts mask is ClipMask {
  const m = mask as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('mask 要写成 { "type": "circle", ... }。');
  if (!isMaskType(m.type)) throw new Error(`mask.type 要填 ${MASK_TYPES.map((t) => t.value).join('、')} 之一。`);
  for (const [key, min] of Object.entries(MASK_NUMBERS)) {
    const v = m[key];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= min)) throw new Error(`mask.${key} 要填${min > -1 ? `不小于 ${min} 的` : ''}数字。`);
  }
  if (m.invert !== undefined && typeof m.invert !== 'boolean') throw new Error('mask.invert 只能是 true 或 false。');
}

/** 去掉或换上蒙版；去掉时蒙版的关键帧一起清掉 */
export function withMask(clip: Clip, mask: ClipMask | undefined): Clip {
  if (mask) return { ...clip, mask };
  const next = { ...clearKeyframes(clip, MASK_PARAMS, 0) };
  delete next.mask;
  return next;
}

export interface MaskState {
  type: MaskType;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 顺时针角度 */
  rotation: number;
  /** 边缘从看得见到看不见的过渡宽度 */
  feather: number;
  radius: number;
  invert: boolean;
}

/** 片段内 t 秒时的蒙版；没有蒙版返回 null */
export function maskAt(clip: Clip, t: number): MaskState | null {
  const mask = clip.mask;
  if (!mask || !isMaskType(mask.type)) return null;
  return {
    type: mask.type,
    x: paramAt(clip, 'maskX', t),
    y: paramAt(clip, 'maskY', t),
    width: paramAt(clip, 'maskWidth', t),
    height: paramAt(clip, 'maskHeight', t),
    rotation: paramAt(clip, 'maskRotation', t),
    feather: paramAt(clip, 'maskFeather', t),
    radius: Math.max(0, mask.radius ?? 0),
    invert: mask.invert === true,
  };
}

/** 四种形状都是同一个「四角可以是椭圆的矩形」：半宽 hx、半高 hy、圆角 rx、ry，先转 angle 再放到 (cx, cy) */
export interface MaskGeometry {
  cx: number;
  cy: number;
  hx: number;
  hy: number;
  rx: number;
  ry: number;
  /** 顺时针弧度 */
  angle: number;
  /** 羽化对应的高斯模糊标准差 */
  sigma: number;
  invert: boolean;
}

/** scale：工程像素 → 目标像素 */
export function maskGeometry(m: MaskState, scale: number, FAR = 20000): MaskGeometry {
  const angle = (m.rotation * Math.PI) / 180;
  let cx = m.x * scale;
  let cy = m.y * scale;
  let hx = Math.max(0.01, (m.width * scale) / 2);
  let hy = Math.max(0.01, (m.height * scale) / 2);
  let rx = 0;
  let ry = 0;
  if (m.type === 'circle') {
    rx = hx;
    ry = hy;
  } else if (m.type === 'rect') {
    rx = ry = Math.min(m.radius * scale, hx, hy);
  } else {
    hx = FAR;
    if (m.type === 'linear') {
      // 不转时留线的上方
      hy = FAR;
      cx += Math.sin(angle) * FAR;
      cy -= Math.cos(angle) * FAR;
    }
  }
  return { cx, cy, hx, hy, rx, ry, angle, sigma: (Math.max(0, m.feather) * scale) / 4, invert: m.invert };
}

// ---------------------------------------------------------------- 画成灰度图（成片用）

const TABLE = 2048;
const REACH = 3.2;
/** 标准正态分布函数，[-REACH, REACH] 查表 */
const PHI = Float32Array.from({ length: TABLE + 1 }, (_, i) => {
  const z = ((i / TABLE) * 2 - 1) * REACH;
  // Abramowitz-Stegun 26.2.17
  const k = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989422804 * Math.exp((-z * z) / 2) * k * (0.31938153 + k * (-0.356563782 + k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
});
const phi = (z: number) => (z <= -REACH ? 0 : z >= REACH ? 1 : PHI[Math.round(((z / REACH + 1) / 2) * TABLE)]);

const STEPS = 9;

/** 画面中心在图片中心的灰度图：255 看得见，0 看不见 */
export function rasterMask(g: MaskGeometry, width: number, height: number, out = new Uint8Array(width * height)): Uint8Array {
  const { hx, hy, rx, ry } = g;
  // 不羽化时也留一点点过渡，边缘才不会有锯齿
  const sigma = Math.max(0.3, g.sigma);
  const reach = REACH * sigma;
  const cos = Math.cos(g.angle);
  const sin = Math.sin(g.angle);
  const cx = width / 2 + g.cx;
  const cy = height / 2 + g.cy;
  const inside = g.invert ? 0 : 255;
  const outside = 255 - inside;

  /** 高度 v 处形状的半宽；超出上下边为 -1 */
  const span = (v: number) => {
    const a = Math.abs(v);
    if (a > hy) return -1;
    const over = a - (hy - ry);
    return over <= 0 || ry <= 0 ? hx : hx - rx + rx * Math.sqrt(Math.max(0, 1 - (over / ry) ** 2));
  };
  /** 形状经高斯模糊后的值：横向有解析解，纵向取几个点相加 */
  const soften = (u: number, v: number) => {
    const straight = hy - ry;
    const a = Math.abs(v);
    const b = Math.abs(u);
    if (b + reach <= span(a + reach)) return 1;
    if (b - reach >= span(Math.max(0, a - reach))) return 0;
    // 碰不到圆角的地方两个方向可以分开算
    if (a + reach <= straight || rx <= 0) {
      return (phi((hx - u) / sigma) - phi((-hx - u) / sigma)) * (phi((hy - v) / sigma) - phi((-hy - v) / sigma));
    }
    const lo = Math.max(-hy, v - reach);
    const hi = Math.min(hy, v + reach);
    if (hi <= lo) return 0;
    const step = (hi - lo) / STEPS;
    let sum = 0;
    let before = phi((lo - v) / sigma);
    for (let i = 0; i < STEPS; i++) {
      const after = phi((lo + step * (i + 1) - v) / sigma);
      const c = span(lo + step * (i + 0.5));
      sum += (after - before) * (phi((c - u) / sigma) - phi((-c - u) / sigma));
      before = after;
    }
    return sum;
  };

  // 大片全里或全外的地方整块填；边缘逐像素算，糊的地方隔几个像素算一次再插值
  const B = 16;
  const step = sigma >= 20 ? 8 : sigma >= 10 ? 4 : sigma >= 5 ? 2 : 1;
  const cells = B / step;
  const grid = new Float32Array((cells + 1) ** 2);
  const value = (x: number, y: number) => {
    const dx = x + 0.5 - cx;
    const dy = y + 0.5 - cy;
    return outside + (inside - outside) * soften(dx * cos + dy * sin, dy * cos - dx * sin);
  };
  const pad = reach + (B / 2) * Math.SQRT2;
  for (let by = 0; by < height; by += B) {
    const y1 = Math.min(height, by + B);
    for (let bx = 0; bx < width; bx += B) {
      const x1 = Math.min(width, bx + B);
      const mx = bx + B / 2 - cx;
      const my = by + B / 2 - cy;
      const u = Math.abs(mx * cos + my * sin);
      const v = Math.abs(my * cos - mx * sin);
      let flat = -1;
      if (u + pad <= span(v + pad)) flat = inside;
      else if (Math.max(0, u - pad) >= span(Math.max(0, v - pad))) flat = outside;
      if (flat >= 0) {
        for (let y = by; y < y1; y++) out.fill(flat, y * width + bx, y * width + x1);
        continue;
      }
      if (step === 1) {
        for (let y = by; y < y1; y++) for (let x = bx; x < x1; x++) out[y * width + x] = value(x, y) + 0.5;
        continue;
      }
      for (let j = 0, n = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) grid[n++] = value(bx + i * step, by + j * step);
      for (let y = by; y < y1; y++) {
        const j = ((y - by) / step) | 0;
        const fy = (y - by) / step - j;
        for (let x = bx; x < x1; x++) {
          const i = ((x - bx) / step) | 0;
          const fx = (x - bx) / step - i;
          const n = j * (cells + 1) + i;
          const top = grid[n] + (grid[n + 1] - grid[n]) * fx;
          const bottom = grid[n + cells + 1] + (grid[n + cells + 2] - grid[n + cells + 1]) * fx;
          out[y * width + x] = top + (bottom - top) * fy + 0.5;
        }
      }
    }
  }
  return out;
}
