import type { Clip, ClipKeyframes, ClipMotion, Keyframe, TransitionType } from '../types.ts';

/** 「效果」面板与属性面板共用的预设 */
export const FILTER_PRESETS = [
  { id: 'cinema', name: '电影质感', swatch: 'from-slate-600 to-slate-900', filter: 'eq=contrast=1.18:saturation=1.12:brightness=-0.02' },
  { id: 'warm', name: '暖色胶片', swatch: 'from-amber-200 to-orange-500', filter: 'colorbalance=rs=0.08:gs=0.02:bs=-0.08,eq=contrast=1.08:saturation=1.1' },
  { id: 'cool', name: '冷调清透', swatch: 'from-sky-200 to-sky-500', filter: 'colorbalance=rs=-0.07:gs=0.01:bs=0.09,eq=contrast=1.06' },
  { id: 'bw', name: '黑白胶片', swatch: 'from-neutral-200 to-neutral-800', filter: 'hue=s=0,eq=contrast=1.22' },
  { id: 'blur', name: '柔焦虚化', swatch: 'from-indigo-100 to-indigo-300', filter: 'gblur=sigma=5' },
  { id: 'sharp', name: '通透锐化', swatch: 'from-emerald-200 to-emerald-600', filter: 'unsharp=5:5:1.1:5:5:0.0' },
  { id: 'vignette', name: '暗角聚焦', swatch: 'from-zinc-500 to-black', filter: 'vignette=PI/4' },
] as const;

export const TRANSITION_PRESETS: Array<{ id: Exclude<TransitionType, 'none'>; name: string; hint: string; duration: number }> = [
  { id: 'dissolve', name: '叠化', hint: '和上一个片段渐变交替', duration: 0.35 },
  { id: 'flash', name: '白闪', hint: '闪一下白再进入', duration: 0.2 },
  { id: 'fadeblack', name: '黑场', hint: '从黑色里浮现', duration: 0.5 },
];

export const TRANSITION_DURATIONS = [0.2, 0.35, 0.5, 0.8] as const;

interface MotionPreset {
  id: string;
  name: string;
  hint: string;
  /** 从 A 到 B：缩放是倍数，位置是偏移，都叠加在片段原来的摆放上 */
  from: { scale: number; x: number };
  to: { scale: number; x: number };
}

export const MOTION_PRESETS: MotionPreset[] = [
  { id: 'push', name: '缓推', hint: '慢慢放大', from: { scale: 1, x: 0 }, to: { scale: 1.08, x: 0 } },
  { id: 'pull', name: '缓拉', hint: '慢慢缩小', from: { scale: 1.08, x: 0 }, to: { scale: 1, x: 0 } },
  { id: 'panL', name: '左移', hint: '画面缓缓向左', from: { scale: 1.08, x: 40 }, to: { scale: 1.08, x: -40 } },
  { id: 'panR', name: '右移', hint: '画面缓缓向右', from: { scale: 1.08, x: -40 }, to: { scale: 1.08, x: 40 } },
];

function presetKeyframes(clip: Clip, m: MotionPreset): ClipKeyframes {
  const scale = clip.transform?.scale ?? 1;
  const x = clip.transform?.x ?? 0;
  const line = (a: number, b: number): Keyframe[] =>
    a === b ? [{ t: 0, v: a }] : [{ t: 0, v: a }, { t: clip.duration, v: b, ease: 'easeInOut' }];
  const times = (k: number) => Number((scale * k).toFixed(3));
  return {
    scale: line(times(m.from.scale), times(m.to.scale)),
    ...(m.from.x !== m.to.x && { x: line(x + m.from.x, x + m.to.x) }),
  };
}

const LEGACY_EASING: ClipMotion['easing'] = 'easeInOut';

/** 片段上现在的运镜就是这个预设（旧工程里写成 motion 的也认） */
export function isMotionPreset(clip: Clip, m: MotionPreset): boolean {
  if (clip.motion) {
    const legacy: ClipMotion = { from: { ...m.from, y: 0 }, to: { ...m.to, y: 0 }, easing: LEGACY_EASING };
    return JSON.stringify(clip.motion) === JSON.stringify(legacy);
  }
  const want = presetKeyframes(clip, m);
  return (['scale', 'x', 'y'] as const).every((p) => JSON.stringify(clip.keyframes?.[p]) === JSON.stringify(want[p]));
}

/** 写成关键帧，套上以后可以在时间轴上接着调；再点一次去掉 */
export function toggleMotionPreset(clip: Clip, m: MotionPreset, remove: boolean): Clip {
  const next: Clip = { ...clip };
  const keyframes: ClipKeyframes = { ...clip.keyframes };
  delete next.motion;
  for (const p of ['scale', 'x', 'y'] as const) delete keyframes[p];
  Object.assign(keyframes, remove ? {} : presetKeyframes(clip, m));
  if (Object.keys(keyframes).length) next.keyframes = keyframes;
  else delete next.keyframes;
  return next;
}
