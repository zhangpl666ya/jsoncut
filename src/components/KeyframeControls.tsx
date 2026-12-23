import type { PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { UpdateClip } from '../hooks/useContinuousEdit.ts';
import { useLocalTime } from '../hooks/useLocalTime.ts';
import type { PlaybackClock } from '../hooks/usePlaybackClock.ts';
import type { Clip, KeyframeParam } from '../types.ts';
import {
  EASES,
  easeOfTime,
  hasKeyframeAt,
  hasKeyframes,
  KEYFRAME_PARAMS,
  keyframeTimes,
  localTime,
  moveKeyframes,
  removeKeyframes,
  setEase,
  toggleKeyframes,
  toggleMoment,
} from '../utils/keyframes.ts';
import { Pills, Row } from './fields.tsx';

export interface KeyframeEditing {
  clip: Clip;
  fps: number;
  /** 播放头在片段内的时刻 */
  t: number;
  /** 改片段；播放头不在片段里时会先移进来，免得改了却看不见 */
  edit: (updater: (clip: Clip, t: number) => Clip) => void;
  /** 跳到片段内某一刻 */
  jump: (t: number) => void;
}

export function Diamond({ filled, className = '' }: { filled: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden className={`w-3 h-3 ${className}`}>
      <path d="M6 1 11 6 6 11 1 6Z" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

const step = 'w-3.5 h-6 inline-flex items-center justify-center rounded text-gray-500 enabled:hover:text-gray-900 enabled:hover:bg-gray-100 disabled:text-gray-300 enabled:cursor-pointer';

/** 参数右边的 ‹ ◇ ›：点 ◇ 在播放头处加或去掉，箭头在关键帧之间跳 */
export function KeyframeButton({ ctx, params, label }: { ctx: KeyframeEditing; params: readonly KeyframeParam[]; label: string }) {
  const { clip, fps, t } = ctx;
  const used = hasKeyframes(clip, params);
  const here = params.every((p) => hasKeyframeAt(clip, p, t, fps));
  const times = used ? keyframeTimes(clip, fps, params) : [];
  const tol = 0.5 / fps + 1e-4;
  const prev = times.filter((k) => k < t - tol).at(-1);
  // 停在末帧时，写在片尾的那个就是当前这个
  const next = t >= clip.duration - 1.5 / fps ? undefined : times.find((k) => k > t + tol);
  return (
    <span className="w-11 shrink-0 inline-flex items-center justify-center">
      {used && (
        <button type="button" className={step} disabled={prev === undefined} onClick={() => ctx.jump(prev!)} aria-label={`${label}：上一个关键帧`} title="上一个关键帧">
          <ChevronLeft className="w-3 h-3" />
        </button>
      )}
      <button
        type="button"
        aria-pressed={here}
        aria-label={here ? `${label}：去掉这里的关键帧` : `${label}：在播放头处加关键帧`}
        title={here ? '去掉这里的关键帧' : '在播放头处加关键帧'}
        onClick={() => ctx.edit((c, at) => toggleKeyframes(c, params, at, fps))}
        className={`w-4 h-6 inline-flex items-center justify-center rounded cursor-pointer ${
          used ? 'text-blue-600 hover:text-blue-800' : 'text-gray-400 hover:text-gray-900'
        }`}
      >
        <Diamond filled={here} />
      </button>
      {used && (
        <button type="button" className={step} disabled={next === undefined} onClick={() => ctx.jump(next!)} aria-label={`${label}：下一个关键帧`} title="下一个关键帧">
          <ChevronRight className="w-3 h-3" />
        </button>
      )}
    </span>
  );
}

/** 播放头停在关键帧上时，选它是怎么走过来的 */
export function EaseRow({ ctx }: { ctx: KeyframeEditing }) {
  const ease = easeOfTime(ctx.clip, ctx.t, ctx.fps);
  if (ease === undefined) return null;
  return (
    <Row label="变化方式">
      <Pills label="从上一个关键帧到这里怎么变" value={ease ?? undefined} items={EASES} onChange={(v) => ctx.edit((c, at) => setEase(c, at, v, ctx.fps))} />
    </Row>
  );
}

/** 时间轴工具条上的「关键帧」：给选中的片段在播放头处打点 / 去点 */
export function KeyframeToolButton({ clip, isAudio, clock, fps, onSeek, onUpdateClip }: {
  clip: Clip | undefined;
  isAudio: boolean;
  clock: PlaybackClock;
  fps: number;
  onSeek: (time: number) => void;
  onUpdateClip: UpdateClip;
}) {
  const t = useLocalTime(clock, clip, fps);
  const here = Boolean(clip && KEYFRAME_PARAMS.some((p) => hasKeyframeAt(clip, p, t, fps)));
  return (
    <button
      type="button"
      disabled={!clip}
      onClick={() => {
        if (!clip) return;
        const time = clock.getTime();
        const at = localTime(clip, time, fps);
        if (time < clip.start - 0.5 / fps || time >= clip.start + clip.duration) onSeek(clip.start + at);
        onUpdateClip(clip.id, (c) => toggleMoment(c, isAudio, at, fps));
      }}
      title={clip ? (here ? '去掉播放头处的关键帧' : '记下此刻的位置、缩放和旋转；之后在别的时刻调整，就会自动形成动画') : '先选中一个片段'}
      className="h-8 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 text-gray-700 enabled:hover:bg-gray-100 enabled:hover:text-gray-900 disabled:opacity-40 enabled:cursor-pointer"
    >
      <Diamond filled={here} className="text-blue-600" />
      关键帧
    </button>
  );
}

/** 片段上的一排菱形：点一下跳过去，左右拖改时刻，按 Delete 去掉 */
export function KeyframeMarks({ clip, fps, pxPerSec, width, selected, clock, onSelect, onSeek, onUpdateClip }: {
  clip: Clip;
  fps: number;
  pxPerSec: number;
  width: number;
  selected: boolean;
  clock: PlaybackClock;
  onSelect: () => void;
  onSeek: (time: number) => void;
  onUpdateClip: UpdateClip;
}) {
  if (!clip.keyframes) return null;
  const last = Math.max(0, clip.duration - 1 / fps);

  const grab = (e: ReactPointerEvent<HTMLButtonElement>, t: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect();
    const startX = e.clientX;
    const playhead = localTime(clip, clock.getTime(), fps);
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      let to = localTime(clip, clip.start + t + (ev.clientX - startX) / pxPerSec, fps);
      if (!ev.altKey && Math.abs(to - playhead) * pxPerSec < 6) to = playhead;
      // 每次都从拖动前的样子算，路过别的关键帧不会把它吞掉
      onUpdateClip(clip.id, () => moveKeyframes(clip, t, to, fps), { recordHistory: !moved });
      moved = true;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved) onSeek(clip.start + Math.min(t, last));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return keyframeTimes(clip, fps).map((t, i) => (
    <button
      key={i}
      type="button"
      data-keyframe={t}
      onPointerDown={(e) => grab(e, t)}
      onKeyDown={(e) => {
        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
        // 焦点在菱形上时只删关键帧，不删片段
        e.preventDefault();
        e.stopPropagation();
        onUpdateClip(clip.id, (c) => removeKeyframes(c, t, fps));
      }}
      aria-label={`关键帧 ${t.toFixed(2)} 秒`}
      title={`关键帧 ${t.toFixed(2)} 秒：点一下跳过去，左右拖改时刻，Delete 去掉`}
      style={{ left: Math.max(7, Math.min(width - 9, t * pxPerSec)) }}
      className={`absolute bottom-0 z-30 w-4 h-4 -translate-x-1/2 inline-flex items-center justify-center rounded cursor-ew-resize hover:scale-125 transition-transform focus-visible:outline-2 focus:text-red-600 ${
        selected ? 'text-blue-600' : 'text-gray-600'
      }`}
    >
      <Diamond filled className="drop-shadow-[0_0_1px_white]" />
    </button>
  ));
}
