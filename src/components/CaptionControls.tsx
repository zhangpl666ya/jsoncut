import { Play } from 'lucide-react';
import type { Clip, ProjectData, TextAnimation, TextAnimationType, Track } from '../types.ts';
import { captionBoxStyle } from '../utils/captionStyle.ts';
import { CAPTION_PRESETS, captionLayout, type CaptionPreset } from '../utils/captionPresets.ts';
import {
  DEFAULT_ANIMATION_DURATION,
  PREVIEW_ANIMATION_EVENT,
  TEXT_ANIMATION_OPTIONS,
} from '../utils/textAnimation.ts';

type UpdateClip = (
  clipId: string,
  updater: (clip: Clip) => Clip,
  options?: { recordHistory?: boolean }
) => void;

/** 按钮下方放不下样式全名，全名留在悬停提示里 */
const SHORT_LABELS: Record<CaptionPreset, string> = {
  clean: '白底',
  dark: '深底',
  bold: '粗描边',
  title: '大标题',
  minimal: '细字',
};

const ANIMATION_DURATIONS = [0.2, 0.35, 0.5, 0.8] as const;

const chipCls = (active: boolean) =>
  `h-7 rounded-md text-xs border transition-colors cursor-pointer ${
    active
      ? 'bg-gray-900 border-gray-900 text-white font-medium'
      : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
  }`;

export function CaptionPresets({
  project,
  track,
  clip,
  onUpdateClip,
}: {
  project: ProjectData;
  track: Track;
  clip: Clip;
  onUpdateClip: UpdateClip;
}) {
  const applyPreset = (id: CaptionPreset) => {
    const family = clip.style?.fontFamily;
    const { style, y } = captionLayout(
      project.meta,
      clip.text ?? '',
      id,
      family ? { fontFamily: family } : undefined
    );
    onUpdateClip(clip.id, (c) => ({
      ...c,
      style,
      transform: { ...c.transform, scale: 1, x: 0, y },
    }));
  };

  const others = track.clips.filter((c) => c.id !== clip.id);
  const applyToTrack = () => {
    others.forEach((other, i) => {
      onUpdateClip(
        other.id,
        (c) => ({
          ...c,
          style: clip.style ? { ...clip.style } : undefined,
          animation: clip.animation ? { ...clip.animation } : undefined,
          transform: clip.transform ? { ...clip.transform } : undefined,
        }),
        // 整批只记一次撤销
        { recordHistory: i === 0 }
      );
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs text-gray-600">一键样式</span>
        {others.length > 0 && (
          <button
            type="button"
            onClick={applyToTrack}
            className="text-xs text-blue-700 hover:underline cursor-pointer"
            title="把当前字幕的样式、位置和动画复制给本轨其他字幕（可撤销）"
          >
            应用到本轨全部字幕
          </button>
        )}
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {(Object.keys(CAPTION_PRESETS) as CaptionPreset[]).map((id) => {
          const { label, style } = CAPTION_PRESETS[id];
          const k = id === 'title' ? 0.15 : id === 'bold' ? 0.21 : 0.27;
          return (
            <button
              key={id}
              type="button"
              onClick={() => applyPreset(id)}
              aria-label={`应用字幕样式：${label}`}
              title={label}
              className="group flex flex-col items-center cursor-pointer"
            >
              <span className="w-full h-10 rounded-lg border border-gray-200 group-hover:border-blue-500 bg-linear-to-br from-slate-300 to-slate-500 flex items-center justify-center overflow-hidden">
                <span
                  className="whitespace-nowrap"
                  style={{ ...captionBoxStyle(style, k), padding: '1px 5px' }}
                >
                  字幕
                </span>
              </span>
              <span className="mt-1 text-xs text-gray-600 group-hover:text-gray-900 whitespace-nowrap">
                {SHORT_LABELS[id]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CaptionAnimation({ clip, onUpdateClip }: { clip: Clip; onUpdateClip: UpdateClip }) {
  const anim = clip.animation;
  const duration = anim?.duration ?? DEFAULT_ANIMATION_DURATION;
  const hasAny = Boolean((anim?.in && anim.in !== 'none') || (anim?.out && anim.out !== 'none'));

  const preview = (phase: 'in' | 'out') => {
    // 等这次改动渲染进画布再开演
    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent(PREVIEW_ANIMATION_EVENT, { detail: { clipId: clip.id, phase } })
      );
    }, 30);
  };

  const update = (patch: Partial<TextAnimation>, phase: 'in' | 'out') => {
    onUpdateClip(clip.id, (c) => {
      const next: TextAnimation = { ...c.animation, ...patch };
      const empty = (!next.in || next.in === 'none') && (!next.out || next.out === 'none');
      return { ...c, animation: empty ? undefined : next };
    });
    preview(phase);
  };

  const row = (phase: 'in' | 'out', title: string) => {
    const current: TextAnimationType = anim?.[phase] ?? 'none';
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-600">{title}</span>
          {current !== 'none' && (
            <button
              type="button"
              onClick={() => preview(phase)}
              aria-label={`预览${title}动画`}
              className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-900 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              预览
            </button>
          )}
        </div>
        <div className="grid grid-cols-4 gap-1" role="group" aria-label={`${title}动画`}>
          {TEXT_ANIMATION_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={current === opt.id}
              onClick={() => update({ [phase]: opt.id }, phase)}
              className={chipCls(current === opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-2.5 pt-4 border-t border-gray-100">
      <div className="text-xs font-semibold text-gray-900">动画</div>
      {row('in', '入场')}
      {row('out', '出场')}
      {hasAny && (
        <div className="flex items-center gap-1">
          <span className="text-xs text-gray-600 mr-auto">时长</span>
          {ANIMATION_DURATIONS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={Math.abs(duration - d) < 0.01}
              onClick={() =>
                update({ duration: d }, anim?.in && anim.in !== 'none' ? 'in' : 'out')
              }
              className={`h-6 px-2 rounded-md font-mono-num text-xs border cursor-pointer ${
                Math.abs(duration - d) < 0.01
                  ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                  : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
              }`}
            >
              {d}s
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
