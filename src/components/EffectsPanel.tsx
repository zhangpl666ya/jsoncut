import type { ReactNode } from 'react';
import type { Clip } from '../types.ts';
import type { UpdateClip } from '../hooks/useContinuousEdit.ts';
import { FILTER_PRESETS, isMotionPreset, MOTION_PRESETS, toggleMotionPreset, TRANSITION_PRESETS } from '../utils/effects.ts';

const TRANSITION_ART = {
  dissolve: 'linear-gradient(100deg,#94a3b8 20%,#3b82f6 80%)',
  flash: 'linear-gradient(90deg,#94a3b8 30%,#fff 48%,#fff 52%,#3b82f6 70%)',
  fadeblack: 'linear-gradient(90deg,#94a3b8 15%,#000 45%,#000 55%,#3b82f6 90%)',
} as const;

const MOTION_ART: Record<string, string> = { push: '⤢', pull: '⤡', panL: '←', panR: '→' };

function Tile({ name, hint, active, disabled, onClick, children }: {
  name: string;
  hint?: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      title={hint ? `${name}：${hint}` : name}
      className="group min-w-0 cursor-pointer disabled:cursor-default disabled:opacity-45"
    >
      <span
        className={`block h-11 rounded-lg overflow-hidden border ${
          active ? 'border-blue-600 ring-2 ring-blue-500/30' : 'border-gray-200 group-enabled:group-hover:border-blue-400'
        }`}
      >
        {children}
      </span>
      <span className={`mt-1 block truncate text-center text-xs ${active ? 'text-blue-700 font-medium' : 'text-gray-600'}`}>
        {name}
      </span>
    </button>
  );
}

/** 点一下套到选中的视频片段，再点一下取消 */
export function EffectsPanel({ clips, onUpdateClip }: { clips: Clip[]; onUpdateClip: UpdateClip }) {
  const none = clips.length === 0;
  const apply = (patch: Partial<Clip>) =>
    clips.forEach((c, i) => onUpdateClip(c.id, (cur) => ({ ...cur, ...patch }), { recordHistory: i === 0 }));
  const every = (test: (c: Clip) => boolean) => !none && clips.every(test);

  const group = (title: string, tiles: ReactNode, cols = 'grid-cols-3') => (
    <section className="space-y-2">
      <h3 className="px-0.5 text-xs font-semibold text-gray-900">{title}</h3>
      <div className={`grid ${cols} gap-2`}>{tiles}</div>
    </section>
  );

  return (
    <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
      <p
        className={`px-2.5 py-2 rounded-lg text-xs leading-relaxed ${
          none ? 'bg-amber-50 text-amber-900' : 'bg-gray-50 text-gray-600'
        }`}
      >
        {none ? '先在时间轴选中视频片段，再点下面的效果。' : `套到${clips.length > 1 ? `选中的 ${clips.length} 个片段` : `「${clips[0].name || clips[0].id}」`}，再点一次取消。`}
      </p>
      {group(
        '入场转场',
        TRANSITION_PRESETS.map((t) => {
          const active = every((c) => c.transitionIn?.type === t.id);
          return (
            <Tile key={t.id} name={t.name} hint={t.hint} active={active} disabled={none}
              onClick={() => apply({ transitionIn: active ? undefined : { type: t.id, duration: t.duration } })}>
              <span className="block h-full" style={{ background: TRANSITION_ART[t.id] }} />
            </Tile>
          );
        })
      )}
      {group(
        '运镜',
        MOTION_PRESETS.map((m) => {
          const active = every((c) => isMotionPreset(c, m));
          return (
            <Tile key={m.id} name={m.name} hint={m.hint} active={active} disabled={none}
              onClick={() => clips.forEach((c, i) => onUpdateClip(c.id, (cur) => toggleMotionPreset(cur, m, active), { recordHistory: i === 0 }))}>
              <span className="h-full flex items-center justify-center bg-gray-100 text-lg text-gray-700">{MOTION_ART[m.id]}</span>
            </Tile>
          );
        }),
        'grid-cols-4'
      )}
      {group(
        '滤镜',
        FILTER_PRESETS.map((f) => {
          const active = every((c) => c.ffmpegFilter?.trim() === f.filter);
          return (
            <Tile key={f.id} name={f.name} active={active} disabled={none}
              onClick={() => apply({ ffmpegFilter: active ? undefined : f.filter })}>
              <span className={`block h-full bg-linear-to-br ${f.swatch}`} />
            </Tile>
          );
        })
      )}
    </div>
  );
}
