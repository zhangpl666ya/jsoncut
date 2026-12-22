import type { Clip, TextAnimationType } from '../types.ts';

export const DEFAULT_ANIMATION_DURATION = 0.35;

/** 检查器点选动画后广播，画布在不移动播放头的情况下演一遍；detail: { clipId, phase } */
export const PREVIEW_ANIMATION_EVENT = 'jsoncut:preview-animation';

export const TEXT_ANIMATION_OPTIONS: Array<{ id: TextAnimationType; label: string }> = [
  { id: 'none', label: '无' },
  { id: 'fade', label: '淡化' },
  { id: 'rise', label: '上浮' },
  { id: 'drop', label: '下落' },
  { id: 'slide-left', label: '左滑' },
  { id: 'slide-right', label: '右滑' },
  { id: 'pop', label: '弹出' },
];

export interface TextAnimationState {
  opacity: number;
  translateX: number;
  translateY: number;
  scale: number;
}

export const IDENTITY_ANIMATION: TextAnimationState = {
  opacity: 1,
  translateX: 0,
  translateY: 0,
  scale: 1,
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 入场/出场实际用时：两侧之和超过片段时长时按比例缩短 */
export function resolveAnimationDurations(
  clip: Pick<Clip, 'duration' | 'animation'>
): { inSec: number; outSec: number } {
  const anim = clip.animation;
  const base = Math.max(0, anim?.duration ?? DEFAULT_ANIMATION_DURATION);
  let inSec = anim?.in && anim.in !== 'none' ? base : 0;
  let outSec = anim?.out && anim.out !== 'none' ? base : 0;
  const total = inSec + outSec;
  const len = Math.max(0, clip.duration);
  if (total > len && total > 0) {
    const k = len / total;
    inSec *= k;
    outSec *= k;
  }
  return { inSec, outSec };
}

/** p=0 为完全离场，p=1 为完全到位。位移与缩放缓出，透明度线性（与 FFmpeg fade 一致） */
function sample(type: TextAnimationType, p: number): TextAnimationState {
  const rest = Math.pow(1 - p, 3);
  const state = { ...IDENTITY_ANIMATION, opacity: p };
  if (type === 'rise') state.translateY = 40 * rest;
  else if (type === 'drop') state.translateY = -40 * rest;
  else if (type === 'slide-left') state.translateX = 120 * rest;
  else if (type === 'slide-right') state.translateX = -120 * rest;
  else if (type === 'pop') state.scale = 1 - 0.18 * rest;
  return state;
}

/** 时间线时刻 t 下字幕的动画状态，像素以工程分辨率计 */
export function computeTextAnimation(
  clip: Pick<Clip, 'start' | 'duration' | 'animation'>,
  t: number
): TextAnimationState {
  const anim = clip.animation;
  if (!anim) return IDENTITY_ANIMATION;
  const { inSec, outSec } = resolveAnimationDurations(clip);
  const local = t - clip.start;

  let result = IDENTITY_ANIMATION;
  if (inSec > 0 && local < inSec) {
    result = sample(anim.in!, clamp01(local / inSec));
  }
  const remaining = clip.duration - local;
  if (outSec > 0 && remaining < outSec) {
    const out = sample(anim.out!, clamp01(remaining / outSec));
    result = {
      opacity: result.opacity * out.opacity,
      translateX: result.translateX + out.translateX,
      translateY: result.translateY + out.translateY,
      scale: result.scale * out.scale,
    };
  }
  return result;
}
