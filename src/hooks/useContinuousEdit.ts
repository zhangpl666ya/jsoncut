import { useCallback, useEffect, useRef } from 'react';
import type { Clip } from '../types.ts';

export type UpdateClip = (
  clipId: string,
  updater: (clip: Clip) => Clip,
  options?: { recordHistory?: boolean }
) => void;

/** 连续改同一个字段（拖滑块、连续敲数字）只记一次撤销 */
export function useContinuousEdit(clipId: string | null, onUpdateClip: UpdateClip) {
  const sessionRef = useRef<{ key: string; timer: number | null } | null>(null);
  const draggingRef = useRef(false);

  const end = useCallback(() => {
    if (sessionRef.current?.timer) window.clearTimeout(sessionRef.current.timer);
    sessionRef.current = null;
  }, []);

  useEffect(() => end, [clipId, end]);

  const update = useCallback(
    (field: string, updater: (clip: Clip) => Clip) => {
      if (!clipId) return;
      const key = `${clipId}:${field}`;
      const same = sessionRef.current?.key === key;
      if (sessionRef.current?.timer) window.clearTimeout(sessionRef.current.timer);
      onUpdateClip(clipId, updater, { recordHistory: !same });
      const timer = draggingRef.current
        ? null
        : window.setTimeout(() => {
            if (sessionRef.current?.key === key) sessionRef.current = null;
          }, 700);
      sessionRef.current = { key, timer };
    },
    [clipId, onUpdateClip]
  );

  const startDrag = useCallback(() => {
    end();
    draggingRef.current = true;
    const onUp = () => {
      draggingRef.current = false;
      end();
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [end]);

  return { update, end, startDrag };
}
