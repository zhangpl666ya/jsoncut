import type { Clip, MotionPoint } from '../types.ts';
import { pruneKeyframes, shiftKeyframes } from './keyframes.ts';

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 预览里运镜用的缓动，切开时按它算出切点处的画面状态 */
function motionAt(clip: Clip, localT: number): Required<MotionPoint> {
  const p = Math.max(0, Math.min(1, localT / clip.duration));
  const e = clip.motion?.easing === 'linear' ? p : p * p * (3 - 2 * p);
  const from = clip.motion?.from ?? {};
  const to = clip.motion?.to ?? {};
  const base = clip.transform?.scale ?? 1;
  const fs0 = from.scale ?? base;
  const fx = from.x ?? 0;
  const fy = from.y ?? 0;
  const lerp = (a: number, b: number) => Math.round((a + (b - a) * e) * 1000) / 1000;
  return { scale: lerp(fs0, to.scale ?? fs0), x: lerp(fx, to.x ?? fx), y: lerp(fy, to.y ?? fy) };
}

/**
 * 取片段内 [from, to]（相对片段起点的时间线秒）这一段。
 * 入场类效果只留给开头那段，出场类只留给结尾那段。
 */
export function sliceClip(clip: Clip, from: number, to: number, isFirst: boolean, isLast: boolean, hasSource: boolean): Clip {
  const part = structuredClone(clip);
  part.start = r2(clip.start + from);
  part.duration = r2(to - from);
  if (hasSource) part.trimStart = r2((clip.trimStart ?? 0) + from * (clip.speed ?? 1));
  if (!isFirst) {
    delete part.fadeIn;
    delete part.transitionIn;
    delete part.animation?.in;
  } else {
    if (part.fadeIn) part.fadeIn = Math.min(part.fadeIn, part.duration);
    if (part.transitionIn) part.transitionIn.duration = Math.min(part.transitionIn.duration, part.duration);
  }
  if (!isLast) {
    delete part.fadeOut;
    delete part.animation?.out;
  } else if (part.fadeOut) {
    part.fadeOut = Math.min(part.fadeOut, part.duration);
  }
  if (part.animation && !part.animation.in && !part.animation.out) delete part.animation;
  if (clip.motion) {
    part.motion = { ...part.motion, from: motionAt(clip, from), to: motionAt(clip, to) };
  }
  return pruneKeyframes(shiftKeyframes(part, from));
}
