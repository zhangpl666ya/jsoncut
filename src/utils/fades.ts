// 淡入淡出的长度和倍率。预览、成片、CapCut / 剪映草稿共用，三处的画面和声音才一致
import type { Clip } from '../types.ts';

type Fading = Pick<Clip, 'duration' | 'fadeIn' | 'fadeOut' | 'transitionIn'>;

export interface Fades {
  in: number;
  out: number;
}

/** 淡入淡出各有多少秒，最长到整个片段：再长也要在片段结束前完全出现 */
export function fadesOf(clip: Fading): Fades {
  const within = (v: number | undefined) => Math.min(clip.duration, Math.max(0, Number(v) || 0));
  return { in: within(clip.fadeIn), out: within(clip.fadeOut) };
}

/** 画面的淡入淡出：开头有叠化或黑场时由它代替淡入；白闪盖在画面上，两样都有 */
export function pictureFadesOf(clip: Fading): Fades {
  const type = clip.transitionIn?.type ?? 'none';
  const replaced = (type === 'dissolve' || type === 'fadeblack') && Math.min(clip.duration, clip.transitionIn!.duration ?? 0) > 0.01;
  return replaced ? { ...fadesOf(clip), in: 0 } : fadesOf(clip);
}

/** 片段第 t 秒的倍率，0–1 */
export function fadeLevel(fades: Fades, duration: number, t: number): number {
  const ramp = (passed: number, length: number) => (length > 0 ? Math.min(1, Math.max(0, passed / length)) : 1);
  return ramp(t, fades.in) * ramp(duration - t, fades.out);
}
