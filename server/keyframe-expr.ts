/** 把关键帧写成 FFmpeg 表达式，公式与 src/utils/keyframes.ts 的 valueAt 相同 */
import { keyframesOf, paramAt } from '../src/utils/keyframes.ts';
import type { Clip, Keyframe, KeyframeParam } from './types.ts';

const n = (v: number) => String(Number(v.toFixed(5)));

/** 该参数在片段时长内真的会变 */
export function isMoving(clip: Clip, param: KeyframeParam): boolean {
  const list = keyframesOf(clip, param);
  return list !== null && list.some((k) => k.v !== list[0].v);
}

/** 按时间二分，每帧只算到自己所在的那一段。T 是片段内秒数的表达式；占用寄存器 9 */
export function keyframeExpr(list: readonly Keyframe[], T: string): string {
  const segment = (i: number): string => {
    if (i === 0) return n(list[0].v);
    if (i === list.length) return n(list[i - 1].v);
    const a = list[i - 1];
    const b = list[i];
    if (a.v === b.v || b.ease === 'hold') return n(a.v);
    const p = `(${T}-(${n(a.t)}))/${n(b.t - a.t)}`;
    const eased = b.ease === 'linear' ? p : `(0*st(9,${p})+ld(9)*ld(9)*(3-2*ld(9)))`;
    return `(${n(a.v)}+(${n(b.v - a.v)})*${eased})`;
  };
  const build = (lo: number, hi: number): string => {
    if (lo === hi) return segment(lo);
    const mid = (lo + hi) >> 1;
    return `if(lt(${T},${n(list[mid].t)}),${build(lo, mid)},${build(mid + 1, hi)})`;
  };
  return build(0, list.length);
}

/** 没有关键帧的参数给出固定值；motion 要先换成关键帧（bakeMotion） */
export function paramExpr(clip: Clip, param: KeyframeParam, T: string): string {
  const list = keyframesOf(clip, param);
  return list ? keyframeExpr(list, T) : n(paramAt(clip, param, 0));
}

export interface MovingFrame {
  /** 画面在滤镜输入里已经缩放到多大 */
  pictureScale: number;
  /** 工程像素 → 输出像素 */
  kx: number;
  ky: number;
  fps: number;
  /** 第一帧是片段内第几帧 */
  firstFrame: number;
}

/**
 * 逐帧移动、缩放、旋转：perspective 能亚像素定位，也不挑老版 FFmpeg
 * （老版 scale 不支持逐帧改尺寸，overlay 只能整像素移动，慢推会抖）。
 */
export function movingFilter(clip: Clip, f: MovingFrame): string {
  // 滤镜里的 in 从 1 数起
  const T = 'ld(0)';
  const setup =
    `0*st(0,(in-1+${f.firstFrame})/${n(f.fps)})` +
    `+0*st(1,${paramExpr(clip, 'x', T)})+0*st(2,${paramExpr(clip, 'y', T)})` +
    `+0*st(3,max(0.005,${paramExpr(clip, 'scale', T)})/${n(f.pictureScale)})+0*st(4,(${paramExpr(clip, 'rotation', T)})*PI/180)`;
  const corners = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ].map(([sx, sy], i) => {
    // perspective 的坐标指像素下标，像素中心要差半格，否则缩放、旋转时会整体偏
    const hx = `(${sx}*W/2+0.5)`;
    const hy = `(${sy}*H/2+0.5)`;
    const x = `${setup}+W/2-0.5+ld(1)*${n(f.kx)}+(${hx}*cos(ld(4))-${hy}*sin(ld(4)))*ld(3)`;
    const y = `${setup}+H/2-0.5+ld(2)*${n(f.ky)}+(${hx}*sin(ld(4))+${hy}*cos(ld(4)))*ld(3)`;
    return `x${i}='${x}':y${i}='${y}'`;
  });
  return `perspective=${corners.join(':')}:sense=destination:eval=frame`;
}
