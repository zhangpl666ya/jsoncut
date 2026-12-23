import { useEffect, useReducer } from 'react';
import type { Clip } from '../types.ts';
import { localTime } from '../utils/keyframes.ts';
import type { PlaybackClock } from './usePlaybackClock.ts';

/** 播放头在片段内的时刻。只有片段带动画时才跟着播放头刷新，每秒最多十几次 */
export function useLocalTime(clock: PlaybackClock, clip: Clip | undefined, fps: number): number {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const live = Boolean(clip?.keyframes || clip?.motion);
  useEffect(() => {
    if (!live || !clip) return;
    let timer = 0;
    let last = localTime(clip, clock.getTime(), fps);
    const unsubscribe = clock.subscribe(() => {
      timer ||= window.setTimeout(() => {
        timer = 0;
        const now = localTime(clip, clock.getTime(), fps);
        if (now === last) return;
        last = now;
        refresh();
      }, 60);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [live, clip, clock, fps]);
  return clip ? localTime(clip, clock.getTime(), fps) : 0;
}
