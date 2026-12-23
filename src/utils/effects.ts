import type { ClipMotion, TransitionType } from '../types.ts';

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

export const MOTION_PRESETS: Array<{ id: string; name: string; hint: string; motion: ClipMotion }> = [
  { id: 'push', name: '缓推', hint: '慢慢放大', motion: { from: { scale: 1, x: 0, y: 0 }, to: { scale: 1.08, x: 0, y: 0 }, easing: 'easeInOut' } },
  { id: 'pull', name: '缓拉', hint: '慢慢缩小', motion: { from: { scale: 1.08, x: 0, y: 0 }, to: { scale: 1, x: 0, y: 0 }, easing: 'easeInOut' } },
  { id: 'panL', name: '左移', hint: '画面缓缓向左', motion: { from: { scale: 1.08, x: 40, y: 0 }, to: { scale: 1.08, x: -40, y: 0 }, easing: 'easeInOut' } },
  { id: 'panR', name: '右移', hint: '画面缓缓向右', motion: { from: { scale: 1.08, x: -40, y: 0 }, to: { scale: 1.08, x: 40, y: 0 }, easing: 'easeInOut' } },
];
