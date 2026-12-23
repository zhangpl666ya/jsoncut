import { useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Copy,
  ExternalLink,
  RotateCcw,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import type { Asset, Clip, KeyframeParam, ProjectData, TextStyle, Track } from '../types.ts';
import { useContinuousEdit, type UpdateClip } from '../hooks/useContinuousEdit.ts';
import { useLocalTime } from '../hooks/useLocalTime.ts';
import type { PlaybackClock } from '../hooks/usePlaybackClock.ts';
import { FILTER_PRESETS, isMotionPreset, MOTION_PRESETS, TRANSITION_DURATIONS, TRANSITION_PRESETS } from '../utils/effects.ts';
import {
  clearKeyframes,
  hasKeyframes,
  KEYFRAME_PARAMS,
  keyframeTimes,
  localTime,
  paramAt,
  setParams,
  stretchKeyframes,
  TRANSFORM_PARAMS,
  transformAt,
} from '../utils/keyframes.ts';
import { pictureSize } from '../utils/mask.ts';
import { CaptionAnimation, CaptionPresets } from './CaptionControls.tsx';
import { ColorField, NumField, Pills, Row, Section, Slider } from './fields.tsx';
import { EaseRow, KeyframeButton, type KeyframeEditing } from './KeyframeControls.tsx';
import { MaskSection } from './MaskSection.tsx';
import { SceneSection } from './SceneSection.tsx';
import { SilenceMessage, SilenceSection, type SilenceResult } from './SilenceSection.tsx';

const SPEED_PRESETS = [0.5, 0.75, 1, 1.5, 2] as const;

const FONT_WEIGHT_OPTIONS = [
  { value: 400, label: '常规' },
  { value: 500, label: '中等' },
  { value: 600, label: '半粗' },
  { value: 700, label: '粗' },
  { value: 800, label: '特粗' },
  { value: 900, label: '黑' },
];

function normalizeFontWeight(w: string | number | undefined): number {
  if (typeof w === 'number' && Number.isFinite(w)) return w;
  if (typeof w === 'string') {
    const low = w.trim().toLowerCase();
    if (low === 'normal') return 400;
    if (low === 'medium') return 500;
    if (low === 'semibold') return 600;
    if (low === 'bold') return 700;
    const n = Number(low);
    if (Number.isFinite(n)) return n;
  }
  return 600;
}

function parseBgColor(bg?: string): { hex: string; alpha: number; isTransparent: boolean } {
  const raw = (bg || '').trim();
  if (!raw) return { hex: '#ffffff', alpha: 0.88, isTransparent: false };
  if (raw.toLowerCase() === 'transparent') {
    return { hex: '#ffffff', alpha: 0, isTransparent: true };
  }
  const hex6 = raw.match(/^#([0-9a-f]{6})$/i);
  if (hex6) return { hex: `#${hex6[1].toLowerCase()}`, alpha: 1, isTransparent: false };
  const hex3 = raw.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (hex3) {
    return {
      hex: `#${hex3[1]}${hex3[1]}${hex3[2]}${hex3[2]}${hex3[3]}${hex3[3]}`.toLowerCase(),
      alpha: 1,
      isTransparent: false,
    };
  }
  const rgba = raw.match(
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i
  );
  if (rgba) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    const hex = `#${toHex(rgba[1])}${toHex(rgba[2])}${toHex(rgba[3])}`;
    const alpha = rgba[4] !== undefined ? Math.max(0, Math.min(1, Number(rgba[4]))) : 1;
    return { hex, alpha, isTransparent: alpha <= 0.01 };
  }
  return { hex: '#ffffff', alpha: 0.88, isTransparent: false };
}

function formatBgColor(hex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, Number(alpha.toFixed(2))));
  if (clamped <= 0.01) return 'transparent';
  const cleanHex = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#ffffff';
  if (clamped >= 0.99) return cleanHex;
  const r = parseInt(cleanHex.slice(1, 3), 16);
  const g = parseInt(cleanHex.slice(3, 5), 16);
  const b = parseInt(cleanHex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${clamped})`;
}

type Kind = 'video' | 'image' | 'scene' | 'audio' | 'text';
export type InspectorTab = 'scene' | 'text' | 'picture' | 'mask' | 'anim' | 'sound' | 'speed';

const TAB_LABEL: Record<InspectorTab, string> = {
  scene: '镜头',
  text: '文字',
  picture: '画面',
  mask: '蒙版',
  anim: '动画',
  sound: '声音',
  speed: '速度',
};

const TABS: Record<Kind, InspectorTab[]> = {
  video: ['picture', 'mask', 'sound', 'speed'],
  image: ['picture', 'mask'],
  scene: ['scene', 'picture', 'mask', 'speed'],
  text: ['text', 'picture', 'anim'],
  audio: ['sound', 'speed'],
};

function clipKind(track: Track, asset: Asset | undefined): Kind {
  if (track.type !== 'video') return track.type;
  if (asset?.scene) return 'scene';
  return asset?.type === 'image' ? 'image' : 'video';
}

interface InspectorProps {
  project: ProjectData;
  projectPath: string;
  totalDuration: number;
  selectedClipId: string | null;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  clock: PlaybackClock;
  onSeek: (time: number) => void;
  onUpdateClip: UpdateClip;
  onDeleteClip: (clipId: string) => void;
  onCopyContext: (text: string) => void;
  onOpenInJsonSound: (path: string) => Promise<void>;
  onOpenProjectSettings: () => void;
}

/** 右栏只管选中的片段；加东西、批注都在左栏 */
export function Inspector({
  project,
  projectPath,
  totalDuration,
  selectedClipId,
  tab: lastTab,
  onTabChange,
  clock,
  onSeek,
  onUpdateClip,
  onDeleteClip,
  onCopyContext,
  onOpenInJsonSound,
  onOpenProjectSettings,
}: InspectorProps) {
  const [openingJsonSound, setOpeningJsonSound] = useState(false);
  // 剪静音后原片段可能被拆分换号，结果要留在属性栏层面才看得到
  const [silence, setSilence] = useState<{ clipId: string; result: SilenceResult } | null>(null);
  const { update, end, startDrag } = useContinuousEdit(selectedClipId, onUpdateClip);

  const track = project.tracks.find((t) => t.clips.some((c) => c.id === selectedClipId));
  const clip = track?.clips.find((c) => c.id === selectedClipId);

  const localT = useLocalTime(clock, clip, project.meta.fps);

  if (!track || !clip) {
    const { meta } = project;
    return (
      <Shell>
        <div className="p-4 space-y-4">
          <div className="text-[13px] font-semibold text-gray-900 truncate" title={meta.title}>
            {meta.title}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
            {(
              [
                ['画幅', `${meta.width} × ${meta.height}`],
                ['帧率', `${meta.fps} fps`],
                ['总长', `${totalDuration.toFixed(1)} 秒`],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-gray-600">{k}</dt>
                <dd className="text-right font-mono-num text-gray-900">{v}</dd>
              </div>
            ))}
          </dl>
          <button
            onClick={onOpenProjectSettings}
            className="w-full h-8 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs font-medium text-gray-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5" />
            改画幅、帧率、背景
          </button>
          {silence && silence.clipId === selectedClipId && <SilenceMessage result={silence.result} />}
          <p className="pt-3 border-t border-gray-100 text-xs text-gray-600 leading-relaxed">
            点画面里的元素或时间轴上的片段，在这里微调它。
          </p>
        </div>
      </Shell>
    );
  }

  const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
  const kind = clipKind(track, asset);
  const tabs = TABS[kind];
  const tab = tabs.includes(lastTab) ? lastTab : tabs[0];

  const copyContext = () =>
    onCopyContext(
      `[${clip.id} | ${track.name} @ ${clip.start.toFixed(2)}s-${(clip.start + clip.duration).toFixed(2)}s] ${
        clip.text ? `text="${clip.text}"` : `asset=${clip.assetId || 'none'}`
      }`
    );

  const fps = project.meta.fps;
  const transform = transformAt(clip, localT);
  /** 播放头不在片段里时，先移进来再改，不然看不到自己改了什么 */
  const enter = () => {
    const time = clock.getTime();
    const t = localTime(clip, time, fps);
    if (time < clip.start - 0.5 / fps || time >= clip.start + clip.duration) onSeek(clip.start + t);
    return t;
  };
  const keyframes: KeyframeEditing = {
    clip,
    fps,
    t: localT,
    edit: (updater) => {
      const t = enter();
      onUpdateClip(clip.id, (c) => updater(c, t));
    },
    jump: (t) => onSeek(clip.start + Math.min(t, Math.max(0, clip.duration - 1 / fps))),
  };
  const setParam = (patch: Partial<Record<KeyframeParam, number>>) => {
    const params = Object.keys(patch) as KeyframeParam[];
    const t = hasKeyframes(clip, params) || clip.motion ? enter() : localT;
    update(`param.${params.join()}`, (c) => setParams(c, patch, t, fps));
  };
  const moved =
    hasKeyframes(clip, TRANSFORM_PARAMS) ||
    transform.x !== 0 || transform.y !== 0 || transform.scale !== 1 || transform.rotation !== 0 || transform.opacity !== 1;
  const ease = <EaseRow ctx={keyframes} />;
  const volume = paramAt(clip, 'volume', localT);

  const style = clip.style ?? {};
  const setStyle = (patch: Partial<TextStyle>) =>
    update(`style.${Object.keys(patch).join()}`, (c) => ({ ...c, style: { ...c.style, ...patch } }));

  const setSpeed = (speed: number) =>
    update('speed', (c) => {
      const duration = Math.max(0.2, Number((c.duration * ((c.speed ?? 1) / speed)).toFixed(2)));
      return stretchKeyframes({ ...c, speed, duration }, duration / c.duration);
    });

  const picture = (
    <>
      <Section
        title="位置与大小"
        extra={
          moved && (
            <button
              onClick={() =>
                onUpdateClip(clip.id, (c) => ({ ...clearKeyframes(c, TRANSFORM_PARAMS, 0), transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 } }))
              }
              className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-900 cursor-pointer"
              title="位置、缩放、旋转、不透明度全部还原，关键帧一起去掉"
            >
              <RotateCcw className="w-3 h-3" />
              还原
            </button>
          )
        }
      >
        <Row label="位置" extra={<KeyframeButton ctx={keyframes} params={['x', 'y']} label="位置" />}>
          <NumField label="水平位置" prefix="X" value={transform.x} onChange={(x) => setParam({ x })} onDone={end} className="flex-1" />
          <NumField label="垂直位置" prefix="Y" value={transform.y} onChange={(y) => setParam({ y })} onDone={end} className="flex-1" />
        </Row>
        <Row label="缩放" extra={<KeyframeButton ctx={keyframes} params={['scale']} label="缩放" />}>
          <Slider label="缩放" min={0.1} max={3} step={0.01} center={1} value={transform.scale} onStart={startDrag} onChange={(scale) => setParam({ scale })} onDone={end} />
          <NumField label="缩放百分比" suffix="%" min={5} max={1000} value={transform.scale * 100} onChange={(v) => setParam({ scale: v / 100 })} onDone={end} className="w-16" />
        </Row>
        <Row label="旋转" extra={<KeyframeButton ctx={keyframes} params={['rotation']} label="旋转" />}>
          <Slider label="旋转" min={-180} max={180} step={1} center={0} value={transform.rotation} onStart={startDrag} onChange={(rotation) => setParam({ rotation })} onDone={end} />
          <NumField label="旋转角度" suffix="°" min={-3600} max={3600} value={transform.rotation} onChange={(rotation) => setParam({ rotation })} onDone={end} className="w-16" />
        </Row>
        <Row label="不透明度" extra={<KeyframeButton ctx={keyframes} params={['opacity']} label="不透明度" />}>
          <Slider label="不透明度" min={0} max={1} step={0.01} value={transform.opacity} onStart={startDrag} onChange={(opacity) => setParam({ opacity })} onDone={end} />
          <NumField label="不透明度百分比" suffix="%" min={0} max={100} value={transform.opacity * 100} onChange={(v) => setParam({ opacity: v / 100 })} onDone={end} className="w-16" />
        </Row>
        {ease}
        {kind !== 'text' && <Fades clip={clip} update={update} end={end} />}
      </Section>
      {kind !== 'text' && <AppliedEffects clip={clip} fps={fps} localT={localT} onUpdateClip={onUpdateClip} />}
    </>
  );

  const sound = (
    <>
      <Section title="音量">
        <Row label="音量" extra={<KeyframeButton ctx={keyframes} params={['volume']} label="音量" />}>
          <Slider label="音量" min={0} max={1.5} step={0.01} center={1} value={volume} onStart={startDrag} onChange={(v) => setParam({ volume: v })} onDone={end} />
          <NumField label="音量百分比" suffix="%" min={0} max={150} value={volume * 100} onChange={(v) => setParam({ volume: v / 100 })} onDone={end} className="w-16" />
        </Row>
        {ease}
        {kind === 'audio' && <Fades clip={clip} update={update} end={end} />}
      </Section>
      {asset && (
        <SilenceSection
          key={clip.id}
          clipId={clip.id}
          result={silence?.clipId === clip.id ? silence.result : null}
          onResult={(result) => setSilence(result && { clipId: clip.id, result })}
        />
      )}
      {kind === 'audio' && (asset?.scoreSrc || asset?.sheetSrc) && (
        <Section title="JsonSound">
          <button
            type="button"
            disabled={openingJsonSound}
            onClick={async () => {
              setOpeningJsonSound(true);
              await onOpenInJsonSound((asset.scoreSrc || asset.sheetSrc)!);
              setOpeningJsonSound(false);
            }}
            className="w-full h-8 rounded-lg border border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100/80 disabled:opacity-50 text-emerald-900 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {openingJsonSound ? '正在打开…' : asset.scoreSrc ? '在 JsonSound 里改编曲' : '在 JsonSound 里打开'}
          </button>
        </Section>
      )}
    </>
  );

  const speed = (
    <Section title="播放速度">
      <Row label="倍速">
        <Pills
          label="常用倍速"
          value={clip.speed ?? 1}
          items={SPEED_PRESETS.map((v) => ({ value: v as number, label: `${v}×` }))}
          onChange={(v) => {
            setSpeed(v);
            end();
          }}
        />
      </Row>
      <Row label="自定义">
        <NumField label="自定义倍速" suffix="×" min={0.25} max={4} step={0.05} digits={2} value={clip.speed ?? 1} onChange={setSpeed} onDone={end} className="flex-1" />
      </Row>
      <p className="text-xs text-gray-600 leading-relaxed">变速后片段会跟着变长或变短，后面的片段不动。</p>
    </Section>
  );

  const bg = parseBgColor(style.backgroundColor);
  const text = (
    <>
      <textarea
        rows={2}
        aria-label="文字内容"
        value={clip.text ?? ''}
        onChange={(e) => {
          const value = e.target.value;
          update('text', (c) => ({ ...c, text: value }));
        }}
        onBlur={end}
        className="w-full px-2.5 py-2 rounded-lg border border-gray-200 text-xs text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none resize-y"
      />
      <CaptionPresets project={project} track={track} clip={clip} onUpdateClip={onUpdateClip} />
      <Section title="细调">
        <Row label="字号">
          <NumField label="字号" min={8} max={400} value={style.fontSize ?? 42} onChange={(fontSize) => setStyle({ fontSize })} onDone={end} className="flex-1" />
          <ColorField label="文字颜色" value={parseBgColor(style.color ?? '#111827').hex} onChange={(color) => setStyle({ color })} onDone={end} />
        </Row>
        <Row label="字重">
          <Pills label="字重" value={normalizeFontWeight(style.fontWeight)} items={FONT_WEIGHT_OPTIONS} onChange={(fontWeight) => setStyle({ fontWeight })} />
        </Row>
        <Row label="对齐">
          <Pills
            label="对齐"
            value={style.align ?? 'center'}
            items={[
              { value: 'left', label: <AlignLeft className="w-3.5 h-3.5" />, title: '左对齐' },
              { value: 'center', label: <AlignCenter className="w-3.5 h-3.5" />, title: '居中' },
              { value: 'right', label: <AlignRight className="w-3.5 h-3.5" />, title: '右对齐' },
            ]}
            onChange={(align) => setStyle({ align })}
          />
        </Row>
        <Row label="描边">
          <NumField label="描边宽度" min={0} max={40} step={0.5} digits={1} value={style.strokeWidth ?? 0} onChange={(strokeWidth) => setStyle({ strokeWidth })} onDone={end} className="flex-1" />
          <ColorField label="描边颜色" value={parseBgColor(style.strokeColor ?? '#000000').hex} onChange={(strokeColor) => setStyle({ strokeColor })} onDone={end} />
        </Row>
        <Row label="底框">
          <Slider
            label="底框不透明度"
            min={0}
            max={1}
            step={0.02}
            value={bg.alpha}
            onStart={startDrag}
            onChange={(alpha) => setStyle({ backgroundColor: formatBgColor(bg.hex, alpha) })}
            onDone={end}
          />
          <span className="w-9 text-right text-xs font-mono-num text-gray-600">{Math.round(bg.alpha * 100)}%</span>
          <ColorField label="底框颜色" value={bg.hex} onChange={(hex) => setStyle({ backgroundColor: formatBgColor(hex, bg.alpha || 0.88) })} onDone={end} />
        </Row>
        <Row label="边距圆角">
          <NumField label="底框内边距" min={0} max={200} value={style.padding ?? 14} onChange={(padding) => setStyle({ padding })} onDone={end} className="flex-1" />
          <NumField label="底框圆角" min={0} max={200} value={style.borderRadius ?? 10} onChange={(borderRadius) => setStyle({ borderRadius })} onDone={end} className="flex-1" />
        </Row>
      </Section>
    </>
  );

  return (
    <Shell>
      <div className="px-3.5 pt-3 pb-2.5 border-b border-gray-100 space-y-2.5">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1 text-[13px] font-semibold text-gray-900 truncate" title={`${clip.name || clip.text || ''}\n${clip.id}`}>
            {clip.name || clip.text || clip.id}
          </div>
          <button
            onClick={copyContext}
            aria-label="复制片段信息给 AI"
            title="复制片段信息，粘贴给 AI 说明要改哪段"
            className="w-7 h-7 shrink-0 rounded-lg text-gray-600 hover:bg-gray-100 hover:text-gray-900 flex items-center justify-center cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onDeleteClip(clip.id)}
            aria-label="删除当前片段"
            title="删除片段（Delete）"
            className="w-7 h-7 shrink-0 rounded-lg text-gray-600 hover:bg-red-50 hover:text-red-600 flex items-center justify-center cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="flex gap-2">
          <Timing label="起点" value={clip.start} onChange={(start) => update('start', (c) => ({ ...c, start }))} onDone={end} />
          <Timing label="时长" min={0.1} value={clip.duration} onChange={(duration) => update('duration', (c) => ({ ...c, duration }))} onDone={end} />
          {(kind === 'video' || kind === 'audio' || kind === 'scene') && (
            <Timing label="素材入点" value={clip.trimStart ?? 0} onChange={(trimStart) => update('trimStart', (c) => ({ ...c, trimStart }))} onDone={end} />
          )}
        </div>
      </div>

      {tabs.length > 1 && (
        <div role="tablist" aria-label="片段属性" className="shrink-0 px-3.5 flex gap-4 border-b border-gray-100">
          {tabs.map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => onTabChange(id)}
              className={`h-9 -mb-px border-b-2 text-xs transition-colors cursor-pointer ${
                tab === id ? 'border-gray-900 text-gray-900 font-semibold' : 'border-transparent text-gray-600 hover:text-gray-900'
              }`}
            >
              {TAB_LABEL[id]}
              {id === 'mask' && clip.mask && <span aria-hidden className="inline-block w-1.5 h-1.5 ml-1 mb-0.5 rounded-full bg-blue-600" />}
            </button>
          ))}
        </div>
      )}

      <div role="tabpanel" className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3.5">
        {tab === 'scene' && <SceneSection key={clip.assetId} assetId={clip.assetId!} asset={asset!} projectPath={projectPath} />}
        {tab === 'text' && text}
        {tab === 'picture' && picture}
        {tab === 'mask' && (
          <MaskSection
            clip={clip}
            picture={pictureSize(project.meta, asset)}
            keyframes={keyframes}
            setParam={setParam}
            update={update}
            onUpdateClip={onUpdateClip}
            startDrag={startDrag}
            end={end}
          />
        )}
        {tab === 'anim' && <CaptionAnimation clip={clip} onUpdateClip={onUpdateClip} />}
        {tab === 'sound' && sound}
        {tab === 'speed' && speed}
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <aside aria-label="属性" className="w-75 shrink-0 bg-white border-l border-gray-200/90 flex flex-col min-h-0 select-none">
      {children}
    </aside>
  );
}

function Timing({ label, value, min = 0, onChange, onDone }: {
  label: string;
  value: number;
  min?: number;
  onChange: (v: number) => void;
  onDone: () => void;
}) {
  return (
    <div className="flex-1 min-w-0 space-y-1">
      <span className="block text-xs text-gray-600">{label}</span>
      <NumField label={`${label}（秒）`} suffix="s" min={min} step={0.1} digits={2} value={value} onChange={onChange} onDone={onDone} />
    </div>
  );
}

function Fades({ clip, update, end }: {
  clip: Clip;
  update: (field: string, updater: (clip: Clip) => Clip) => void;
  end: () => void;
}) {
  return (
    <Row label="淡入 / 出">
      <NumField label="淡入（秒）" suffix="s" min={0} max={30} step={0.1} digits={2} value={clip.fadeIn ?? 0} onChange={(fadeIn) => update('fadeIn', (c) => ({ ...c, fadeIn }))} onDone={end} className="flex-1" />
      <NumField label="淡出（秒）" suffix="s" min={0} max={30} step={0.1} digits={2} value={clip.fadeOut ?? 0} onChange={(fadeOut) => update('fadeOut', (c) => ({ ...c, fadeOut }))} onDone={end} className="flex-1" />
    </Row>
  );
}

/** 已经套上的效果：看得到、摘得掉；要加新的去左栏「效果」 */
function AppliedEffects({ clip, fps, localT, onUpdateClip }: { clip: Clip; fps: number; localT: number; onUpdateClip: UpdateClip }) {
  const patch = (p: Partial<Clip>) => onUpdateClip(clip.id, (c) => ({ ...c, ...p }));
  const transition = clip.transitionIn && clip.transitionIn.type !== 'none' ? clip.transitionIn : undefined;
  const filter = clip.ffmpegFilter?.trim();
  const filterName = FILTER_PRESETS.find((f) => f.filter === filter)?.name;
  const motionName = MOTION_PRESETS.find((m) => isMotionPreset(clip, m))?.name;
  const animated = hasKeyframes(clip) || Boolean(clip.motion);
  if (!transition && !filter && !animated) return null;

  return (
    <Section title="已加的效果">
      {transition && (
        <Applied
          label={`转场 · ${TRANSITION_PRESETS.find((t) => t.id === transition.type)?.name ?? transition.type}`}
          onRemove={() => patch({ transitionIn: undefined })}
        >
          <Pills
            label="转场时长"
            value={transition.duration}
            items={TRANSITION_DURATIONS.map((d) => ({ value: d as number, label: `${d}s` }))}
            onChange={(duration) => patch({ transitionIn: { ...transition, duration } })}
          />
        </Applied>
      )}
      {animated && (
        <Applied
          label={motionName ? `运镜 · ${motionName}` : hasKeyframes(clip) ? `关键帧 · ${keyframeTimes(clip, fps).length} 处` : '运镜 · 自定义'}
          onRemove={() => onUpdateClip(clip.id, (c) => ({ ...clearKeyframes(c, KEYFRAME_PARAMS, localT), motion: undefined }))}
        />
      )}
      {filter && (
        <Applied label={`滤镜 · ${filterName ?? 'AI 自定义'}`} onRemove={() => patch({ ffmpegFilter: undefined })}>
          {!filterName && <div className="text-xs font-mono-num text-gray-600 break-all leading-relaxed">{filter}</div>}
        </Applied>
      )}
    </Section>
  );
}

function Applied({ label, onRemove, children }: { label: string; onRemove: () => void; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50/70 px-2.5 py-1.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-gray-900">{label}</span>
        <button
          onClick={onRemove}
          aria-label={`去掉${label}`}
          title="去掉"
          className="w-5 h-5 shrink-0 rounded text-gray-500 hover:text-red-600 hover:bg-red-50 inline-flex items-center justify-center cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      {children}
    </div>
  );
}
