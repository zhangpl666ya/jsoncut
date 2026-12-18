import { useEffect, useRef } from 'react';
import type { Clip, Track } from '../types.ts';

export interface PlaybackClock {
  getTime: () => number;
  setTime: (time: number) => void;
  seek: (time: number) => void;
  setMaxDuration: (dur: number) => void;
  subscribe: (listener: (time: number) => void) => () => void;
}

export const SYNC_DRIFT_THRESHOLD_SEC = 0.028;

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
  clip: Pick<Clip, 'start' | 'duration' | 'volume' | 'fadeIn' | 'fadeOut'>,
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

  let gain = Math.max(0, Math.min(1.5, clip.volume ?? 1));
  const localT = timeSec - clip.start;

  if (clip.fadeIn && clip.fadeIn > 0 && localT < clip.fadeIn) {
    gain *= Math.max(0, Math.min(1, localT / clip.fadeIn));
  }
  if (clip.fadeOut && clip.fadeOut > 0 && clip.duration - localT < clip.fadeOut) {
    gain *= Math.max(0, Math.min(1, (clip.duration - localT) / clip.fadeOut));
  }

  gain = Math.max(0, Math.min(1.5, gain));
  return { gain, muted: false };
}

export function shouldCorrectMediaDrift(
  elCurrentTime: number,
  targetTime: number,
  isForward: boolean,
  readyState: number,
  isSeeking: boolean,
  nowMs: number,
  lastSeekMs: number,
  playStartedAtMs: number
): boolean {
  const drift = Math.abs(elCurrentTime - targetTime);

  if (!isForward) {
    if (readyState < 1) return false;
    return drift > PAUSED_SCRUB_DRIFT_THRESHOLD_SEC;
  }

  if (isSeeking) return false;
  if (readyState < 2) return false;
  if (nowMs - playStartedAtMs < PLAY_STARTUP_SETTLE_MS) return false;
  if (nowMs - lastSeekMs < FORWARD_SEEK_COOLDOWN_MS) return false;

  return drift > SYNC_DRIFT_THRESHOLD_SEC;
}
