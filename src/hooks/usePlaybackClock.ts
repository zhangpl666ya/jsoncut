import { useEffect, useRef } from 'react';
import type { Clip, Track } from '../types.ts';
import { paramAt } from '../utils/keyframes.ts';

export interface PlaybackClock {
  getTime: () => number;
  setTime: (time: number) => void;
  seek: (time: number) => void;
  setMaxDuration: (dur: number) => void;
  subscribe: (listener: (time: number) => void) => () => void;
}

export const SYNC_DRIFT_THRESHOLD_SEC = 0.028;
/** 播放中误差超过它才重新定位；以内靠微调倍速追平，画面不会来回跳 */
export const SYNC_SEEK_THRESHOLD_SEC = 0.2;
/** 浏览器停在 0 秒时可能不画第一帧，挪一点点触发解码，仍然是第一帧 */
export const FIRST_FRAME_SEC = 0.001;

const PAUSED_SCRUB_DRIFT_THRESHOLD_SEC = 0.018;
const FORWARD_SEEK_COOLDOWN_MS = 120;
const PLAY_STARTUP_SETTLE_MS = 180;

export function createPlaybackClock(initialTime: number, totalDuration: number): PlaybackClock {
  let maxDuration = Number.isFinite(totalDuration) ? Math.max(0, totalDuration) : 0;

  const clampTime = (t: number): number => {
    const safe = Number.isFinite(t) ? t : 0;
    return Math.max(0, Math.min(maxDuration, safe));
  };

  let currentTime = clampTime(initialTime);
  const listeners = new Set<(time: number) => void>();

  const notify = (t: number) => {
    for (const listener of listeners) {
      listener(t);
    }
  };

  return {
    getTime: () => currentTime,
    setTime: (time: number) => {
      const next = clampTime(time);
      if (next === currentTime) return;
      currentTime = next;
      notify(next);
    },
    seek: (time: number) => {
      const next = clampTime(time);
      currentTime = next;
      notify(next);
    },
    setMaxDuration: (dur: number) => {
      maxDuration = Number.isFinite(dur) ? Math.max(0, dur) : 0;
      const clamped = clampTime(currentTime);
      if (clamped !== currentTime) {
        currentTime = clamped;
        notify(clamped);
      }
    },
    subscribe: (listener: (time: number) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function usePlaybackClock(initialTime: number, totalDuration: number): PlaybackClock {
  const clockRef = useRef<PlaybackClock | null>(null);
  if (!clockRef.current) {
    clockRef.current = createPlaybackClock(initialTime, totalDuration);
  }

  useEffect(() => {
    clockRef.current!.setMaxDuration(totalDuration);
  }, [totalDuration]);

  return clockRef.current;
}

export function isClipInMountWindow(
  clipStart: number,
  clipDuration: number,
  playheadTime: number,
  windowSec = 10
): boolean {
  return clipStart + clipDuration >= playheadTime - windowSec && clipStart <= playheadTime + windowSec;
}

export function computeClipEffectiveGain(
  clip: Pick<Clip, 'start' | 'duration' | 'volume' | 'fadeIn' | 'fadeOut' | 'keyframes'>,
  track: Pick<Track, 'id' | 'muted' | 'hidden'>,
  timeSec: number,
  soloTrackIds: Set<string>,
  isUnderlay = false
): { gain: number; muted: boolean } {
  const isMutedBySolo = soloTrackIds.size > 0 && !soloTrackIds.has(track.id);
  const effectiveMuted = track.muted === true || isMutedBySolo || track.hidden === true;
  const isActive = !isUnderlay && timeSec >= clip.start && timeSec < clip.start + clip.duration;

  if (!isActive || effectiveMuted) {
    return { gain: 0, muted: true };
  }

  const localT = timeSec - clip.start;
  let gain = Math.max(0, Math.min(1.5, paramAt(clip as Clip, 'volume', localT)));

  if (clip.fadeIn && clip.fadeIn > 0 && localT < clip.fadeIn) {
    gain *= Math.max(0, Math.min(1, localT / clip.fadeIn));
  }
  if (clip.fadeOut && clip.fadeOut > 0 && clip.duration - localT < clip.fadeOut) {
    gain *= Math.max(0, Math.min(1, (clip.duration - localT) / clip.fadeOut));
  }

  gain = Math.max(0, Math.min(1.5, gain));
  return { gain, muted: false };
}

/** 停住、拖动播放头时：差一点也要对准 */
export function shouldCorrectPausedDrift(elCurrentTime: number, targetTime: number, readyState: number): boolean {
  return readyState >= 1 && Math.abs(elCurrentTime - targetTime) > PAUSED_SCRUB_DRIFT_THRESHOLD_SEC;
}

export interface ForwardSync {
  seek: boolean;
  /** 乘在正常倍速上的系数，1 表示不用追 */
  nudge: number;
}

/** 播放中怎么跟上时钟。rate 是素材的正常倍速，nudge 是此刻正在用的系数 */
export function planForwardSync(
  elCurrentTime: number,
  targetTime: number,
  rate: number,
  nudge: number,
  readyState: number,
  isSeeking: boolean,
  nowMs: number,
  lastSeekMs: number,
  playStartedAtMs: number
): ForwardSync {
  const hold = { seek: false, nudge: 1 };
  if (isSeeking || readyState < 2) return hold;
  if (nowMs - playStartedAtMs < PLAY_STARTUP_SETTLE_MS) return hold;
  if (nowMs - lastSeekMs < FORWARD_SEEK_COOLDOWN_MS) return hold;

  const behind = (targetTime - elCurrentTime) / rate;
  const size = Math.abs(behind);
  if (size > SYNC_SEEK_THRESHOLD_SEC) return { seek: true, nudge: 1 };
  // 追到几乎对齐才停，免得在阈值附近反复切换
  const chasing = nudge !== 1 && nudge > 1 === behind > 0;
  if (size > (chasing ? 0.006 : SYNC_DRIFT_THRESHOLD_SEC)) {
    return { seek: false, nudge: 1 + Math.sign(behind) * (size > 0.08 ? 0.12 : 0.05) };
  }
  return hold;
}
