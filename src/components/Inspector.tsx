import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Copy,
  MapPin,
  MessageSquare,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  Annotation,
  Clip,
  ClipMotion,
  ProjectData,
  TimelineMarker,
  Track,
  TransitionType,
} from '../types.ts';

const FILTER_PRESETS = [
  { id: 'none', name: '原片', swatch: 'bg-gray-300', filter: '' },
  {
    id: 'cinema',
    name: '电影质感',
    swatch: 'bg-slate-800',
    filter: 'eq=contrast=1.18:saturation=1.12:brightness=-0.02',
  },
  {
    id: 'warm',
    name: '暖色胶片',
    swatch: 'bg-amber-400',
    filter: 'colorbalance=rs=0.08:gs=0.02:bs=-0.08,eq=contrast=1.08:saturation=1.1',
  },
  {
    id: 'cool',
    name: '冷调清透',
    swatch: 'bg-sky-400',
    filter: 'colorbalance=rs=-0.07:gs=0.01:bs=0.09,eq=contrast=1.06',
  },
  {
    id: 'bw',
    name: '黑白胶片',
    swatch: 'bg-neutral-600',
    filter: 'hue=s=0,eq=contrast=1.22',
  },
  {
    id: 'blur',
    name: '柔焦虚化',
    swatch: 'bg-indigo-400',
    filter: 'gblur=sigma=5',
  },
  {
    id: 'sharp',
    name: '通透锐化',
    swatch: 'bg-emerald-500',
    filter: 'unsharp=5:5:1.1:5:5:0.0',
  },
  {
    id: 'vignette',
    name: '暗角聚焦',
    swatch: 'bg-zinc-800',
    filter: 'vignette=PI/4',
  },
] as const;

const SPEED_PRESETS = [0.5, 0.75, 1, 1.5, 2] as const;

// Every transition's default duration maps directly onto TRANSITION_DURATIONS for 100% highlight parity
const TRANSITION_PRESETS: Array<{ id: TransitionType; name: string; defaultDur: number }> = [
  { id: 'none', name: '硬切', defaultDur: 0 },
  { id: 'dissolve', name: '叠化', defaultDur: 0.35 },
  { id: 'flash', name: '白闪', defaultDur: 0.2 },
  { id: 'fadeblack', name: '黑场', defaultDur: 0.5 },
];

const TRANSITION_DURATIONS = [0.2, 0.35, 0.5, 0.8] as const;

const MOTION_PRESETS: Array<{ id: string; name: string; motion: ClipMotion | undefined }> = [
  { id: 'static', name: '静止', motion: undefined },
  {
    id: 'push',
    name: '缓推',
    motion: { from: { scale: 1, x: 0, y: 0 }, to: { scale: 1.08, x: 0, y: 0 }, easing: 'easeInOut' },
  },
  {
    id: 'pull',
    name: '缓拉',
    motion: { from: { scale: 1.08, x: 0, y: 0 }, to: { scale: 1, x: 0, y: 0 }, easing: 'easeInOut' },
  },
  {
    id: 'panL',
    name: '左移',
    motion: { from: { scale: 1.08, x: 40, y: 0 }, to: { scale: 1.08, x: -40, y: 0 }, easing: 'easeInOut' },
  },
  {
    id: 'panR',
    name: '右移',
    motion: { from: { scale: 1.08, x: -40, y: 0 }, to: { scale: 1.08, x: 40, y: 0 }, easing: 'easeInOut' },
  },
];

function formatTc(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function summarizeMotion(m?: ClipMotion): string {
  if (!m?.from && !m?.to) return '静止';
  const s0 = m.from?.scale ?? 1;
  const s1 = m.to?.scale ?? s0;
  const x0 = m.from?.x ?? 0;
  const x1 = m.to?.x ?? x0;
  const y0 = m.from?.y ?? 0;
  const y1 = m.to?.y ?? y0;
  const parts: string[] = [];
  if (Math.abs(s1 - s0) > 0.005) parts.push(`${s0.toFixed(2)}×→${s1.toFixed(2)}×`);
  if (Math.abs(x1 - x0) > 1 || Math.abs(y1 - y0) > 1) parts.push(`位移 (${x0}→${x1})`);
  return parts.length ? parts.join(' · ') : `缩放 ${s0.toFixed(2)}×`;
}

interface InspectorProps {
  project: ProjectData;
  projectPath: string;
  totalDuration: number;
  liveMarkers: TimelineMarker[];
  selectedClipId: string | null;
  activeTab: 'inspector' | 'notes';
  onTabChange: (tab: 'inspector' | 'notes') => void;
  onUpdateClip: (clipId: string, updater: (clip: Clip) => Clip) => void;
  onDeleteClip: (clipId: string) => void;
  onAddAnnotation: (text: string) => void;
  onToggleAnnotation: (id: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onSeek: (time: number) => void;
  onCopyContext: (text: string) => void;
}

export function Inspector({
  project,
  projectPath,
  totalDuration,
  liveMarkers,
  selectedClipId,
  activeTab,
  onTabChange,
  onUpdateClip,
  onDeleteClip,
  onAddAnnotation,
  onToggleAnnotation,
  onDeleteAnnotation,
  onSeek,
  onCopyContext,
}: InspectorProps) {
  const [noteInput, setNoteInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showMotionDetail, setShowMotionDetail] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [justCopiedNotes, setJustCopiedNotes] = useState(false);

  let selectedEntry: { track: Track; clip: Clip } | null = null;
  if (selectedClipId) {
    for (const track of project.tracks) {
      const clip = track.clips.find((c) => c.id === selectedClipId);
      if (clip) {
        selectedEntry = { track, clip };
        break;
      }
    }
  }

  const copySelectedClipContext = () => {
    if (!selectedEntry) return;
    const { track, clip } = selectedEntry;
    const end = (clip.start + clip.duration).toFixed(2);
    const summary = `[${clip.id} | ${track.name} @ ${clip.start.toFixed(2)}s-${end}s] ${
      clip.text ? `text="${clip.text}"` : `asset=${clip.assetId || 'none'}`
    }`;
    onCopyContext(summary);
  };

  const copyAllUnresolvedNotes = () => {
    const unresolved = [...project.annotations]
      .filter((a) => !a.resolved)
      .sort((a, b) => a.time - b.time);
    if (unresolved.length === 0) return;

    const clipMap = new Map<string, { clip: Clip; track: Track }>();
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        clipMap.set(clip.id, { clip, track });
      }
    }

    const findNearestBeat = (t: number): string => {
      if (!liveMarkers.length) return '';
      let best: TimelineMarker | null = null;
      let bestDist = 0.35;
      for (const m of liveMarkers) {
        const d = Math.abs(m.time - t);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
      return best?.label ? ` · 拍点 ${best.label}` : '';
    };

    const lines = unresolved.map((a, idx) => {
      const clipEntry = a.clipId ? clipMap.get(a.clipId) : undefined;
      const clipTag = clipEntry
        ? ` · 片段 \`${clipEntry.clip.id}\`（${clipEntry.clip.name || clipEntry.clip.text || clipEntry.track.name}）`
        : a.clipId
          ? ` · 片段 \`${a.clipId}\``
          : '';
      const posTag =
        a.x !== undefined && a.y !== undefined
          ? ` · 画面锚点 (${a.x}, ${a.y}) [中心原点 ${project.meta.width}×${project.meta.height}]`
          : '';
      const beatTag = findNearestBeat(a.time);
      return `${idx + 1}. \`[${formatTc(a.time)} | ${a.time.toFixed(2)}s${beatTag}]\` (\`${a.id}\`)${clipTag}${posTag}\n   > ${a.text}`;
    });

    const header = [
      '# JsonCut AI 修改清单',
      `- 工程：${project.meta.title}${projectPath ? ` (\`${projectPath}\`)` : ''}`,
      `- 画布：${project.meta.width}×${project.meta.height} @ ${project.meta.fps}fps · 总长 ${totalDuration.toFixed(2)}s`,
      '',
      `## 待处理批注（${unresolved.length} 条）`,
      ...lines,
      '',
      '请直接修改对应 JSON 文件并在完成后将已处理的批注标记为 `resolved: true`。',
    ].join('\n');

    onCopyContext(header);
    setJustCopiedNotes(true);
    window.setTimeout(() => setJustCopiedNotes(false), 1800);
  };

  const unresolvedCount = project.annotations.filter((a) => !a.resolved).length;
  const inputCls =
    'w-full px-2.5 py-1.5 rounded-lg border border-gray-200 text-xs font-mono-num text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none transition-colors';

  return (
    <aside className="w-80 shrink-0 bg-white border-l border-gray-200/90 flex flex-col select-none">
      {/* Clean Segmented Tabs */}
      <div className="p-2.5 border-b border-gray-100">
        <div className="grid grid-cols-2 bg-gray-100 p-1 rounded-lg text-xs font-medium" role="tablist">
          <button
            role="tab"
            aria-selected={activeTab === 'inspector'}
            onClick={() => onTabChange('inspector')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-md transition-all cursor-pointer ${
              activeTab === 'inspector'
                ? 'bg-white text-gray-900 font-semibold shadow-xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>属性微调</span>
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'notes'}
            onClick={() => onTabChange('notes')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-md transition-all cursor-pointer ${
              activeTab === 'notes'
                ? 'bg-white text-gray-900 font-semibold shadow-xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>AI 批注</span>
            {unresolvedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-blue-600 text-white text-[11px] font-mono-num font-semibold">
                {unresolvedCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === 'inspector' ? (
          selectedEntry ? (
            <div className="space-y-5">
              {/* Header + Copy Context for AI */}
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-gray-100">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-gray-900 truncate">
                    {selectedEntry.clip.name || selectedEntry.clip.id}
                  </div>
                  <div className="text-xs font-mono-num text-gray-500 mt-0.5 truncate">
                    {selectedEntry.clip.id}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={copySelectedClipContext}
                    aria-label="复制片段信息给 AI"
                    className="w-7 h-7 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-gray-900 flex items-center justify-center cursor-pointer"
                    title="复制片段上下文发给 AI"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => onDeleteClip(selectedEntry!.clip.id)}
                    aria-label="删除当前片段"
                    className="w-7 h-7 rounded-lg border border-gray-200 text-gray-600 hover:bg-red-50 hover:text-red-600 hover:border-red-200 flex items-center justify-center cursor-pointer"
                    title="删除此片段"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Timing Section — Pure Chinese + Clear Visual Hierarchy */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-gray-900">时间位置</div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-xs text-gray-600">起点 (秒)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      value={selectedEntry.clip.start}
                      onChange={(e) => {
                        const v = Math.max(0, Number(e.target.value) || 0);
                        onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, start: v }));
                      }}
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-gray-600">时长 (秒)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0.1}
                      value={selectedEntry.clip.duration}
                      onChange={(e) => {
                        const v = Math.max(0.1, Number(e.target.value) || 0.1);
                        onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, duration: v }));
                      }}
                      className={inputCls}
                    />
                  </label>
                </div>

                {selectedEntry.track.type !== 'text' && (
                  <label className="block space-y-1">
                    <span className="text-xs text-gray-600">素材入点 (秒)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      value={selectedEntry.clip.trimStart ?? 0}
                      onChange={(e) => {
                        const v = Math.max(0, Number(e.target.value) || 0);
                        onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, trimStart: v }));
                      }}
                      className={inputCls}
                    />
                  </label>
                )}
              </div>

              {/* Text Properties */}
              {selectedEntry.track.type === 'text' && (
                <div className="space-y-3 pt-4 border-t border-gray-100">
                  <div className="text-xs font-semibold text-gray-900">字幕与样式</div>
                  <textarea
                    rows={2}
                    value={selectedEntry.clip.text ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, text: val }));
                    }}
                    className="w-full px-2.5 py-2 rounded-lg border border-gray-200 text-xs text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none resize-none"
                  />
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-xs text-gray-600">字号</span>
                      <input
                        type="number"
                        min={12}
                        max={160}
                        value={selectedEntry.clip.style?.fontSize ?? 42}
                        onChange={(e) => {
                          const v = Math.max(12, Number(e.target.value) || 42);
                          onUpdateClip(selectedEntry!.clip.id, (c) => ({
                            ...c,
                            style: { ...c.style, fontSize: v },
                          }));
                        }}
                        className={inputCls}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-xs text-gray-600">文字颜色</span>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={selectedEntry.clip.style?.color ?? '#111827'}
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateClip(selectedEntry!.clip.id, (c) => ({
                              ...c,
                              style: { ...c.style, color: val },
                            }));
                          }}
                          className="w-7 h-7 rounded-md border border-gray-200 cursor-pointer bg-white"
                        />
                        <span className="text-xs font-mono-num text-gray-600">
                          {selectedEntry.clip.style?.color ?? '#111827'}
                        </span>
                      </div>
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-xs text-gray-600">描边宽度</span>
                      <input
                        type="number"
                        min={0}
                        max={12}
                        step={0.5}
                        value={selectedEntry.clip.style?.strokeWidth ?? 0}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          onUpdateClip(selectedEntry!.clip.id, (c) => ({
                            ...c,
                            style: { ...c.style, strokeWidth: v },
                          }));
                        }}
                        className={inputCls}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-xs text-gray-600">描边颜色</span>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={selectedEntry.clip.style?.strokeColor ?? '#000000'}
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateClip(selectedEntry!.clip.id, (c) => ({
                              ...c,
                              style: { ...c.style, strokeColor: val },
                            }));
                          }}
                          className="w-7 h-7 rounded-md border border-gray-200 cursor-pointer bg-white"
                        />
                        <span className="text-xs font-mono-num text-gray-600">
                          {selectedEntry.clip.style?.strokeColor ?? '#000000'}
                        </span>
                      </div>
                    </label>
                  </div>
                </div>
              )}

              {/* Video Transitions + Prominent 2-Point Motion (Always Discoverable!) */}
              {selectedEntry.track.type === 'video' && (
                <>
                  {/* 4 Lightweight JSON-Native Entry Transitions */}
                  <div className="space-y-2.5 pt-4 border-t border-gray-100">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-900">入场转场</span>
                      {selectedEntry.clip.transitionIn && selectedEntry.clip.transitionIn.type !== 'none' && (
                        <span className="text-xs font-mono-num text-blue-700 font-medium">
                          {selectedEntry.clip.transitionIn.duration.toFixed(2)} 秒
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {TRANSITION_PRESETS.map((tr) => {
                        const curType = selectedEntry!.clip.transitionIn?.type ?? 'none';
                        const active = curType === tr.id;
                        return (
                          <button
                            key={tr.id}
                            onClick={() =>
                              onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                ...c,
                                transitionIn:
                                  tr.id === 'none'
                                    ? undefined
                                    : {
                                        type: tr.id,
                                        duration: tr.defaultDur,
                                      },
                              }))
                            }
                            className={`h-8 rounded-lg text-xs border transition-colors cursor-pointer ${
                              active
                                ? 'bg-gray-900 border-gray-900 text-white font-medium'
                                : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                            }`}
                          >
                            {tr.name}
                          </button>
                        );
                      })}
                    </div>
                    {selectedEntry.clip.transitionIn && selectedEntry.clip.transitionIn.type !== 'none' && (
                      <div className="grid grid-cols-4 gap-1.5">
                        {TRANSITION_DURATIONS.map((d) => {
                          const curDur = selectedEntry!.clip.transitionIn?.duration ?? 0.35;
                          const active = Math.abs(curDur - d) < 0.02;
                          return (
                            <button
                              key={d}
                              onClick={() =>
                                onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                  ...c,
                                  transitionIn: {
                                    type: c.transitionIn?.type ?? 'dissolve',
                                    duration: d,
                                  },
                                }))
                              }
                              className={`h-7 rounded-md text-xs font-mono-num border transition-colors cursor-pointer ${
                                active
                                  ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                                  : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                              }`}
                            >
                              {d}s
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Prominent 2-Point Motion Keyframes (Always Visible Presets + Live Status Badge) */}
                  <div className="space-y-2.5 pt-4 border-t border-gray-100">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-gray-900">运镜推拉</span>
                      <span
                        className={`text-xs font-mono-num px-2 py-0.5 rounded-full ${
                          selectedEntry.clip.motion
                            ? 'bg-blue-50 text-blue-700 font-medium'
                            : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {summarizeMotion(selectedEntry.clip.motion)}
                      </span>
                    </div>

                    <div className="grid grid-cols-5 gap-1">
                      {MOTION_PRESETS.map((mp) => {
                        const cur = selectedEntry!.clip.motion;
                        const isStatic = !cur?.from && !cur?.to;
                        const active =
                          mp.id === 'static'
                            ? isStatic
                            : !isStatic &&
                              JSON.stringify(cur?.from) === JSON.stringify(mp.motion?.from) &&
                              JSON.stringify(cur?.to) === JSON.stringify(mp.motion?.to);
                        return (
                          <button
                            key={mp.id}
                            onClick={() =>
                              onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                ...c,
                                motion: mp.motion
                                  ? {
                                      from: { ...mp.motion.from },
                                      to: { ...mp.motion.to },
                                      easing: mp.motion.easing,
                                    }
                                  : undefined,
                              }))
                            }
                            className={`h-8 rounded-lg text-xs border transition-colors cursor-pointer ${
                              active
                                ? 'bg-gray-900 border-gray-900 text-white font-medium'
                                : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                            }`}
                          >
                            {mp.name}
                          </button>
                        );
                      })}
                    </div>

                    {selectedEntry.clip.motion && (
                      <div className="space-y-2.5 pt-1">
                        <button
                          onClick={() => setShowMotionDetail((v) => !v)}
                          className="w-full flex items-center justify-between text-xs text-gray-600 hover:text-gray-900 py-0.5 cursor-pointer"
                        >
                          <span>起点 / 终点参数精调</span>
                          <ChevronDown
                            className={`w-3.5 h-3.5 transition-transform ${showMotionDetail ? '' : '-rotate-90'}`}
                          />
                        </button>
                        {showMotionDetail && (
                          <div className="space-y-2.5 p-3 rounded-xl bg-gray-50 border border-gray-200/80">
                            <div className="grid grid-cols-2 gap-2">
                              <label className="space-y-1">
                                <span className="text-xs text-gray-600">起点缩放</span>
                                <input
                                  type="number"
                                  step={0.02}
                                  min={0.5}
                                  max={2.5}
                                  value={selectedEntry.clip.motion.from?.scale ?? 1}
                                  onChange={(e) => {
                                    const v = Math.max(0.5, Number(e.target.value) || 1);
                                    onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                      ...c,
                                      motion: {
                                        ...c.motion,
                                        from: { ...c.motion?.from, scale: v },
                                      },
                                    }));
                                  }}
                                  className="w-full px-2 py-1.5 rounded-md border border-gray-200 text-xs font-mono-num bg-white focus:border-blue-500 focus:outline-none"
                                />
                              </label>
                              <label className="space-y-1">
                                <span className="text-xs text-gray-600">终点缩放</span>
                                <input
                                  type="number"
                                  step={0.02}
                                  min={0.5}
                                  max={2.5}
                                  value={selectedEntry.clip.motion.to?.scale ?? 1}
                                  onChange={(e) => {
                                    const v = Math.max(0.5, Number(e.target.value) || 1);
                                    onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                      ...c,
                                      motion: {
                                        ...c.motion,
                                        to: { ...c.motion?.to, scale: v },
                                      },
                                    }));
                                  }}
                                  className="w-full px-2 py-1.5 rounded-md border border-gray-200 text-xs font-mono-num bg-white focus:border-blue-500 focus:outline-none"
                                />
                              </label>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <span className="text-xs text-gray-600">水平位移 (起→终)</span>
                                <div className="grid grid-cols-2 gap-1">
                                  <input
                                    type="number"
                                    step={10}
                                    aria-label="运镜起点水平位置"
                                    value={selectedEntry.clip.motion.from?.x ?? 0}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0;
                                      onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                        ...c,
                                        motion: { ...c.motion, from: { ...c.motion?.from, x: v } },
                                      }));
                                    }}
                                    className="w-full px-1.5 py-1.5 rounded-md border border-gray-200 text-xs font-mono-num bg-white focus:border-blue-500 focus:outline-none"
                                  />
                                  <input
                                    type="number"
                                    step={10}
                                    aria-label="运镜终点水平位置"
                                    value={selectedEntry.clip.motion.to?.x ?? 0}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0;
                                      onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                        ...c,
                                        motion: { ...c.motion, to: { ...c.motion?.to, x: v } },
                                      }));
                                    }}
                                    className="w-full px-1.5 py-1.5 rounded-md border border-gray-200 text-xs font-mono-num bg-white focus:border-blue-500 focus:outline-none"
                                  />
                                </div>
                              </div>
                              <div className="space-y-1">
                                <span className="text-xs text-gray-600">垂直位移 (起→终)</span>
                                <div className="grid grid-cols-2 gap-1">
                                  <input
                                    type="number"
                                    step={10}
                                    aria-label="运镜起点垂直位置"
                                    value={selectedEntry.clip.motion.from?.y ?? 0}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0;
                                      onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                        ...c,
                                        motion: { ...c.motion, from: { ...c.motion?.from, y: v } },
                                      }));
                                    }}
                                    className="w-full px-1.5 py-1.5 rounded-md border border-gray-200 text-xs font-mono-num bg-white focus:border-blue-500 focus:outline-none"
                                  />
                                  <input
                                    type="number"
                                    step={10}
                                    aria-label="运镜终点垂直位置"
                                    value={selectedEntry.clip.motion.to?.y ?? 0}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0;
                                      onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                        ...c,
                                        motion: { ...c.motion, to: { ...c.motion?.to, y: v } },
                                      }));
                                    }}
                                    className="w-full px-1.5 py-1.5 rounded-md border border-gray-200 text-xs font-mono-num bg-white focus:border-blue-500 focus:outline-none"
                                  />
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center justify-between pt-1">
                              <span className="text-xs text-gray-600">节奏曲线</span>
                              <div className="inline-flex rounded-md border border-gray-200 bg-white p-0.5 text-xs">
                                {(
                                  [
                                    ['easeInOut', '柔和缓动'],
                                    ['linear', '匀速'],
                                  ] as const
                                ).map(([ek, elabel]) => {
                                  const active = (selectedEntry!.clip.motion?.easing ?? 'easeInOut') === ek;
                                  return (
                                    <button
                                      key={ek}
                                      onClick={() =>
                                        onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                          ...c,
                                          motion: { ...c.motion, easing: ek },
                                        }))
                                      }
                                      className={`px-2.5 py-0.5 rounded cursor-pointer ${
                                        active ? 'bg-gray-900 text-white font-medium' : 'text-gray-600'
                                      }`}
                                    >
                                      {elabel}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Speed, Fade & Audio Volume */}
              {selectedEntry.track.type !== 'text' && (
                <div className="space-y-3 pt-4 border-t border-gray-100">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-900">倍速与淡入淡出</span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        step={0.05}
                        min={0.25}
                        max={4}
                        aria-label="自定义倍速"
                        value={Number((selectedEntry.clip.speed ?? 1).toFixed(2))}
                        onChange={(e) => {
                          const raw = Number(e.target.value);
                          if (!Number.isFinite(raw) || raw < 0.25 || raw > 4) return;
                          const nextSpeed = Number(raw.toFixed(2));
                          onUpdateClip(selectedEntry!.clip.id, (c) => {
                            const oldSpeed = c.speed ?? 1;
                            const nextDur = Math.max(
                              0.2,
                              Number((c.duration * (oldSpeed / nextSpeed)).toFixed(2))
                            );
                            return { ...c, speed: nextSpeed, duration: nextDur };
                          });
                        }}
                        className="w-16 px-2 py-1 rounded-md border border-gray-200 text-xs font-mono-num text-right text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none"
                        title="自定义精确倍速（支持任意小数，0.25~4）"
                      />
                      <span className="text-xs font-mono-num text-gray-600">×</span>
                    </div>
                  </div>

                  {/* Tactile Speed Pills */}
                  <div className="grid grid-cols-5 gap-1">
                    {SPEED_PRESETS.map((sp) => {
                      const currentSpeed = selectedEntry!.clip.speed ?? 1;
                      const active = Math.abs(currentSpeed - sp) < 0.01;
                      return (
                        <button
                          key={sp}
                          onClick={() => {
                            onUpdateClip(selectedEntry!.clip.id, (c) => {
                              const oldSpeed = c.speed ?? 1;
                              const nextDur = Math.max(
                                0.2,
                                Number((c.duration * (oldSpeed / sp)).toFixed(2))
                              );
                              return { ...c, speed: sp, duration: nextDur };
                            });
                          }}
                          className={`h-8 rounded-lg text-xs font-mono-num border transition-colors cursor-pointer ${
                            active
                              ? 'bg-gray-900 border-gray-900 text-white font-medium'
                              : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                          }`}
                        >
                          {sp}×
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-xs text-gray-600">淡入 (秒)</span>
                      <input
                        type="number"
                        step={0.1}
                        min={0}
                        max={5}
                        value={selectedEntry.clip.fadeIn ?? 0}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, fadeIn: v }));
                        }}
                        className={inputCls}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-xs text-gray-600">淡出 (秒)</span>
                      <input
                        type="number"
                        step={0.1}
                        min={0}
                        max={5}
                        value={selectedEntry.clip.fadeOut ?? 0}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, fadeOut: v }));
                        }}
                        className={inputCls}
                      />
                    </label>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-gray-600">音量</span>
                      <span className="font-mono-num text-gray-800 font-medium">
                        {Math.round((selectedEntry.clip.volume ?? 1) * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      aria-label="片段音量"
                      value={selectedEntry.clip.volume ?? 1}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        onUpdateClip(selectedEntry!.clip.id, (c) => ({ ...c, volume: v }));
                      }}
                      className="w-full accent-gray-900 h-1.5 cursor-pointer"
                    />
                  </div>
                </div>
              )}

              {/* Visual Filter Cards */}
              {selectedEntry.track.type === 'video' && (
                <div className="space-y-2.5 pt-4 border-t border-gray-100">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-gray-900">画面滤镜</span>
                  </div>

                  {(() => {
                    const currentFilter = (selectedEntry!.clip.ffmpegFilter || '').trim();
                    const matchedPreset = FILTER_PRESETS.find((p) => p.filter === currentFilter);
                    const hasCustomAiFilter = Boolean(currentFilter && !matchedPreset);

                    return (
                      <>
                        {hasCustomAiFilter && (
                          <div className="p-2.5 rounded-xl bg-blue-50/70 border border-blue-200/80 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
                                <Sparkles className="w-3.5 h-3.5" />
                                AI 自定义滤镜生效中
                              </span>
                              <button
                                onClick={() =>
                                  onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                    ...c,
                                    ffmpegFilter: '',
                                  }))
                                }
                                className="text-xs text-blue-700 hover:underline cursor-pointer"
                              >
                                还原原片
                              </button>
                            </div>
                            <div className="text-xs font-mono-num text-blue-900/80 break-all leading-relaxed">
                              {currentFilter}
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-1.5">
                          {FILTER_PRESETS.map((p) => {
                            const active = currentFilter === p.filter;
                            return (
                              <button
                                key={p.id}
                                onClick={() =>
                                  onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                    ...c,
                                    ffmpegFilter: p.filter,
                                  }))
                                }
                                className={`px-2.5 py-2 rounded-lg border text-left transition-all flex items-center gap-2 cursor-pointer ${
                                  active
                                    ? 'bg-gray-900 border-gray-900 text-white shadow-2xs'
                                    : 'bg-white border-gray-200 text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                                }`}
                              >
                                <span
                                  className={`w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-black/15 ${p.swatch}`}
                                />
                                <span className="text-xs font-medium truncate">{p.name}</span>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {/* Collapsible Spatial Transform (Position / Scale / Opacity) */}
              {selectedEntry.track.type !== 'audio' && (
                <div className="pt-3.5 border-t border-gray-100">
                  <button
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="w-full flex items-center justify-between text-xs font-semibold text-gray-900 hover:text-blue-700 py-1 cursor-pointer"
                  >
                    <span>位置、缩放与透明度</span>
                    <ChevronDown
                      className={`w-4 h-4 text-gray-500 transition-transform ${showAdvanced ? '' : '-rotate-90'}`}
                    />
                  </button>
                  {showAdvanced && (
                    <div className="space-y-2.5 mt-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="space-y-1">
                          <span className="text-xs text-gray-600">水平偏移</span>
                          <input
                            type="number"
                            value={Math.round(selectedEntry.clip.transform?.x ?? 0)}
                            onChange={(e) => {
                              const v = Number(e.target.value) || 0;
                              onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                ...c,
                                transform: { scale: 1, y: 0, ...c.transform, x: v },
                              }));
                            }}
                            className={inputCls}
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-xs text-gray-600">垂直偏移</span>
                          <input
                            type="number"
                            value={Math.round(selectedEntry.clip.transform?.y ?? 0)}
                            onChange={(e) => {
                              const v = Number(e.target.value) || 0;
                              onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                ...c,
                                transform: { scale: 1, x: 0, ...c.transform, y: v },
                              }));
                            }}
                            className={inputCls}
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="space-y-1">
                          <span className="text-xs text-gray-600">缩放比例</span>
                          <input
                            type="number"
                            step={0.05}
                            min={0.1}
                            max={3}
                            value={selectedEntry.clip.transform?.scale ?? 1}
                            onChange={(e) => {
                              const v = Math.max(0.1, Number(e.target.value) || 1);
                              onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                ...c,
                                transform: { x: 0, y: 0, ...c.transform, scale: v },
                              }));
                            }}
                            className={inputCls}
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-xs text-gray-600">不透明度</span>
                          <input
                            type="number"
                            step={0.05}
                            min={0}
                            max={1}
                            value={selectedEntry.clip.transform?.opacity ?? 1}
                            onChange={(e) => {
                              const v = Math.max(0, Math.min(1, Number(e.target.value)));
                              onUpdateClip(selectedEntry!.clip.id, (c) => ({
                                ...c,
                                transform: { x: 0, y: 0, scale: 1, ...c.transform, opacity: v },
                              }));
                            }}
                            className={inputCls}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center px-4 py-12">
              <div className="w-10 h-10 rounded-xl bg-gray-100 text-gray-500 flex items-center justify-center mb-3">
                <SlidersHorizontal className="w-5 h-5" />
              </div>
              <div className="text-xs font-semibold text-gray-800">未选中片段</div>
              <p className="text-xs text-gray-600 mt-1.5 leading-relaxed">
                点击画布元素或时间轴片段即可微调参数，修改会实时写回本地 JSON。
              </p>
            </div>
          )
        ) : (
          /* AI Annotations Tab */
          <div className="space-y-4">
            <div className="space-y-2.5">
              <textarea
                rows={3}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && noteInput.trim()) {
                    onAddAnnotation(noteInput.trim());
                    setNoteInput('');
                  }
                }}
                placeholder="在当前时间点给 AI 留一条修改意见（Ctrl + Enter 提交）…"
                className="w-full px-3 py-2 rounded-lg border border-gray-200 text-xs text-gray-900 placeholder:text-gray-500 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none resize-none leading-relaxed"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  onClick={() => {
                    if (!noteInput.trim()) return;
                    onAddAnnotation(noteInput.trim());
                    setNoteInput('');
                  }}
                  disabled={!noteInput.trim()}
                  className="h-8 px-3.5 rounded-lg bg-[#111827] hover:bg-[#1F2937] disabled:opacity-40 text-white text-xs font-medium cursor-pointer"
                >
                  写入批注
                </button>
                {unresolvedCount > 0 && (
                  <button
                    onClick={copyAllUnresolvedNotes}
                    className={`flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      justCopiedNotes
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                        : 'border-gray-200 hover:bg-gray-50 text-gray-800'
                    }`}
                    title="一键打包未解决批注（含时间码、片段 ID、拍点与画面坐标）发给 AI"
                  >
                    {justCopiedNotes ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>已复制清单</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制给 AI</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2.5 pt-3 border-t border-gray-100">
              {(() => {
                const openNotes = project.annotations.filter((n) => !n.resolved);
                const doneNotes = project.annotations.filter((n) => n.resolved);
                const renderNote = (note: Annotation) => (
                  <div
                    key={note.id}
                    className={`p-3 rounded-xl border transition-colors ${
                      note.resolved
                        ? 'bg-gray-50/80 border-gray-200/70 opacity-75'
                        : 'bg-white border-gray-200 hover:border-blue-300 shadow-2xs'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <button
                        onClick={() => onSeek(note.time)}
                        className="text-xs font-mono-num font-semibold text-blue-700 hover:underline cursor-pointer text-left truncate"
                      >
                        @{note.time.toFixed(2)}s
                        {note.x !== undefined && note.y !== undefined ? ` · (${note.x}, ${note.y})` : ''}
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => onToggleAnnotation(note.id)}
                          aria-label={note.resolved ? '标为未解决' : '标为已解决'}
                          className="w-7 h-7 rounded-md flex items-center justify-center text-gray-500 hover:text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                          title={note.resolved ? '标为未解决' : '标为已解决'}
                        >
                          {note.resolved ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <Circle className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          onClick={() => onDeleteAnnotation(note.id)}
                          aria-label="删除批注"
                          className="w-7 h-7 rounded-md flex items-center justify-center text-gray-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                          title="删除批注"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-gray-800 leading-relaxed">{note.text}</p>
                  </div>
                );

                return (
                  <>
                    {openNotes.length === 0 && doneNotes.length === 0 && (
                      <div className="rounded-xl border border-dashed border-gray-200 bg-gray-50/70 p-5 text-center space-y-2.5">
                        <div className="w-9 h-9 rounded-xl bg-white border border-gray-200/80 text-blue-600 flex items-center justify-center mx-auto shadow-2xs">
                          <MessageSquare className="w-4 h-4" />
                        </div>
                        <div className="text-xs font-semibold text-gray-900">还没有 AI 批注</div>
                        <p className="text-xs text-gray-600 leading-relaxed">
                          拖动播放头到想改的地方直接留言，或按 <span className="font-mono-num font-semibold text-gray-800">P</span> 键在画面上插针标出坐标，改完一键复制给 AI。
                        </p>
                        <div className="inline-flex items-center gap-1.5 text-xs text-gray-600 bg-white border border-gray-200/80 rounded-full px-3 py-1">
                          <MapPin className="w-3.5 h-3.5 text-blue-600" />
                          <span>支持画面坐标锚点与拍点自动关联</span>
                        </div>
                      </div>
                    )}
                    {openNotes.length === 0 && doneNotes.length > 0 && (
                      <div className="rounded-xl bg-emerald-50/60 border border-emerald-200/70 py-4 px-3 text-center text-xs font-medium text-emerald-800">
                        当前待处理批注已全部解决
                      </div>
                    )}
                    {openNotes.map(renderNote)}
                    {doneNotes.length > 0 && (
                      <div className="pt-2">
                        <button
                          onClick={() => setShowResolved((v) => !v)}
                          className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-50 cursor-pointer"
                        >
                          <span>已解决 ({doneNotes.length})</span>
                          <ChevronDown
                            className={`w-4 h-4 transition-transform ${showResolved ? '' : '-rotate-90'}`}
                          />
                        </button>
                        {showResolved && <div className="space-y-2 mt-2">{doneNotes.map(renderNote)}</div>}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
