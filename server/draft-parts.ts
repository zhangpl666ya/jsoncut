/**
 * 剪映 / CapCut 草稿里的关键帧、蒙版和转场。官方没有公开格式，字段来自社区整理，以及 CapCut 8.1.1 自己存的草稿和它导出的画面：
 * - 关键帧的 time_offset 从素材开头数；匀速写 Line，有缓动时整条写 FreeCurveInOut，手柄是三次贝塞尔的控制点；
 * - 坐标以中心为原点、Y 朝上；统一缩放写在 KFTypeScaleX；
 * - 新版读 materials.common_mask，旧版读 materials.masks，两边都写。
 * 每个数是怎么量出来的、哪些没核对过，见 docs/capcut-draft.md。
 */
import crypto from 'node:crypto';
import { fadeLevel, fadesOf, type Fades } from '../src/utils/fades.ts';
import { keyframesOf, paramAt } from '../src/utils/keyframes.ts';
import { maskAt, type MaskState } from '../src/utils/mask.ts';
import { computeTextAnimation, resolveAnimationDurations, type TextAnimationState } from '../src/utils/textAnimation.ts';
import type { Clip, Keyframe, KeyframeParam, MaskType } from './types.ts';

export type DraftApp = 'capcut' | 'jianying';

const uid = () => crypto.randomUUID().replace(/-/g, '');
const us = (sec: number) => Math.max(0, Math.round(sec * 1_000_000));
/** 加 0 是为了去掉 -0 */
const round = (v: number) => Number(v.toFixed(6)) + 0;

// ---------------------------------------------------------------- 关键帧

/** 片段用的是素材的哪一截：从第几秒开始、播放速度。字幕没有素材，用默认值 */
export interface SourceTiming {
  sourceStart: number;
  speed: number;
}
const FROM_ZERO: SourceTiming = { sourceStart: 0, speed: 1 };

/** 片段内第 t 秒对应的 time_offset。它按素材的时间记，不是从片段开头数；换算只在这一处 */
const offsetOf = (t: number, { sourceStart, speed }: SourceTiming) => us(sourceStart) + us(t * speed);

/** 要写成关键帧的一个属性，at 给出片段内 t 秒的值（草稿的单位） */
interface Track {
  property: string;
  /** 牵动它的关键帧 */
  lists: ReadonlyArray<readonly Keyframe[]>;
  at: (t: number) => number;
  /** 曲线中途也不能超过的值 */
  max?: number;
  /** 草稿里存的数和画面不成正比时，把 at 的值换成要存的数；两个关键帧之间，剪映按画面的变化插值 */
  store?: (v: number) => number;
}

interface Clock {
  duration: number;
  fps: number;
  timing: SourceTiming;
}

/** 一段三次曲线的四个控制值。中间两个控制点固定在时间的 1/3 和 2/3，这样进度与时间成正比，和 easeAt 一致 */
interface Span {
  from: number;
  to: number;
  p: readonly [number, number, number, number];
}

const listsOf = (clip: Clip, params: readonly KeyframeParam[]) => params.map((p) => keyframesOf(clip, p)).filter((list) => list !== null);
const jumps = (list: readonly Keyframe[], i: number) => i > 0 && list[i].ease === 'hold' && list[i].v !== list[i - 1].v;
const sorted = (times: readonly number[]) => [...new Set(times)].sort((a, b) => a - b);

/** 片段里要打点的时刻：关键帧在片段外时在边界上补一个，突变在前一帧垫一个 */
function knotsOf(tracks: readonly Track[], { duration, fps }: Clock): number[] {
  const knots = tracks.flatMap(({ lists }) => lists).flatMap((list) => {
    const times = list.map((k) => k.t);
    if (list[0].t < 0) times.push(0);
    if (list[list.length - 1].t > duration) times.push(duration);
    list.forEach((k, i) => {
      if (jumps(list, i) && k.t <= duration && k.t - Math.max(0, list[i - 1].t) > 1.5 / fps) times.push(k.t - 1 / fps);
    });
    return times;
  });
  return knots.filter((t) => t >= 0 && t <= duration);
}

/** 两个时刻之间的曲线。过四个等分点的三次曲线只有一条，所以匀速、缓动以及它们被片段边界截出的一截都原样得到 */
function spanOf({ lists, at, max = Infinity }: Track, from: number, to: number): Span {
  const a = at(from);
  const d = at(to);
  if (lists.some((list) => list.some((k, i) => k.t === to && jumps(list, i)))) return { from, to, p: [a, a + (d - a) / 3, d - (d - a) / 3, d] };
  const b = at(from + (to - from) / 3);
  const c = at(to - (to - from) / 3);
  return { from, to, p: [a, Math.min(max, (-5 * a + 18 * b - 9 * c + 2 * d) / 6), Math.min(max, (2 * a - 9 * b + 18 * c - 5 * d) / 6), d] };
}

const TOLERANCE = 0.002;

/** 几条曲线相乘会超过三次，一段写不准：从中间分开，直到够准或者不足两帧 */
function refine(tracks: readonly Track[], knots: readonly number[], fps: number): number[] {
  const rough = (track: Track, from: number, to: number) => {
    const { p } = spanOf(track, from, to);
    return [1 / 6, 1 / 2, 5 / 6].some((s) => {
      const curve = (1 - s) ** 3 * p[0] + 3 * (1 - s) ** 2 * s * p[1] + 3 * (1 - s) * s ** 2 * p[2] + s ** 3 * p[3];
      return Math.abs(curve - track.at(from + (to - from) * s)) > TOLERANCE;
    });
  };
  const split = (from: number, to: number): number[] => {
    if (to - from < 2 / fps - 1e-6 || !tracks.some((track) => rough(track, from, to))) return [to];
    const mid = (from + to) / 2;
    return [...split(from, mid), ...split(mid, to)];
  };
  return knots.flatMap((to, i) => (i ? split(knots[i - 1], to) : [to]));
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const isStraight = ({ p: [a, b, c, d] }: Span) => same(b, a + (d - a) / 3) && same(c, d - (d - a) / 3);

/**
 * 一组属性写成关键帧，都不变时不写。X 和 Y、宽和高在原生草稿里总是成对，时刻和曲线类型也相同，所以同组一起打点。
 * extra 是关键帧之外还要打点的时刻
 */
function containers(tracks: readonly Track[], clock: Clock, extra: readonly number[] = []) {
  const offset = (t: number) => offsetOf(t, clock.timing);
  const knots = refine(tracks, sorted([...extra, ...knotsOf(tracks, clock)]), clock.fps);
  const rows = tracks.map((track) => ({
    track,
    spans: knots.slice(1).map((to, i) => spanOf(track, knots[i], to)).filter((s) => offset(s.to) > offset(s.from)),
  }));
  if (rows.every(({ spans }) => spans.every((s) => s.p.every((v) => same(v, spans[0].p[0]))))) return [];
  const curved = rows.some(({ spans }) => !spans.every(isStraight));

  const key = (store: (v: number) => number, t: number, v: number, before?: Span, after?: Span) => {
    const third = (s: Span) => (offset(s.to) - offset(s.from)) / 3;
    /** 手柄的高度，占这一段变化量的比例不变 */
    const lift = ({ p: [a, , , d] }: Span, dy: number) => round(same(a, d) ? dy : (dy / (d - a)) * (store(d) - store(a)));
    return {
      curveType: curved ? 'FreeCurveInOut' : 'Line',
      graphID: '',
      left_control: curved && before ? { x: round(-third(before)), y: lift(before, before.p[2] - before.p[3]) } : { x: 0, y: 0 },
      right_control: curved && after ? { x: round(third(after)), y: lift(after, after.p[1] - after.p[0]) } : { x: 0, y: 0 },
      id: uid(),
      time_offset: offset(t),
      values: [round(store(v))],
    };
  };
  return rows.map(({ track, spans }) => {
    const last = spans[spans.length - 1];
    const store = track.store ?? ((v: number) => v);
    return {
      id: uid(),
      keyframe_list: [...spans.map((s, i) => key(store, s.from, s.p[0], spans[i - 1], s)), key(store, last.to, last.p[3], last)],
      material_id: '',
      property_type: track.property,
    };
  });
}

/**
 * 声音的淡入淡出能不能用剪映自己的 audio_fade。CapCut 8.1.1 实测：挂在视频片段上的会被丢掉；
 * 音频片段的淡入和淡出加起来超过片段时长时，淡出不起作用。不能用的写成音量关键帧。
 */
export function nativeAudioFade(clip: Clip, kind: 'video' | 'audio'): boolean {
  const fades = fadesOf(clip);
  return kind === 'audio' && fades.in + fades.out <= clip.duration + 1e-6;
}

/**
 * clip 要先经过 bakeMotion。fade 是画面的渐显渐隐，in 含没有上一段可叠的叠化。字幕的入场、出场动画也写成关键帧，和预览一样叠在片段自己的位置、缩放、不透明度上。
 * shift 加在位置关键帧上（工程像素，y 朝下）；位置不动时不写关键帧，要由调用方加进片段的固定位置。
 */
export function draftKeyframes(
  clip: Clip,
  canvas: { width: number; height: number; fps: number },
  kind: 'video' | 'text' | 'audio',
  fade: Fades = { in: 0, out: 0 },
  timing: SourceTiming = FROM_ZERO,
  shift: { x: number; y: number } = { x: 0, y: 0 }
) {
  const { duration } = clip;
  const clock: Clock = { duration, fps: canvas.fps, timing };
  /** 淡入淡出的转折点 */
  const rampsOf = (f: Fades) => (f.in > 0 || f.out > 0 ? [0, f.in, duration - f.out, duration].filter((t) => t >= 0 && t <= duration) : []);
  const track = (param: KeyframeParam, property: string, at = (t: number) => paramAt(clip, param, t)): Track => ({ property, lists: listsOf(clip, [param]), at });
  const out: ReturnType<typeof containers> = [];
  if (kind !== 'audio') {
    const caption = { start: 0, duration, animation: kind === 'text' ? clip.animation : undefined };
    const anim = (t: number) => computeTextAnimation(caption, t);
    const { inSec, outSec } = resolveAnimationDurations(caption);
    /** 入场、出场动画改动了 pick 选中的项时，那一段的两头 */
    const during = (pick: (s: TextAnimationState) => boolean) => [
      ...(inSec > 0 && pick(anim(0)) ? [0, inSec] : []),
      ...(outSec > 0 && pick(anim(duration)) ? [duration - outSec, duration] : []),
    ];
    const place = [
      track('x', 'KFTypePositionX', (t) => (paramAt(clip, 'x', t) + shift.x + anim(t).translateX) / (canvas.width / 2)),
      track('y', 'KFTypePositionY', (t) => -(paramAt(clip, 'y', t) + shift.y + anim(t).translateY) / (canvas.height / 2)),
    ];
    // KFTypeAlpha 对字幕不起作用
    const alpha = track('opacity', kind === 'text' ? 'KFTypeGlobalAlpha' : 'KFTypeAlpha', (t) => paramAt(clip, 'opacity', t) * fadeLevel(fade, duration, t) * anim(t).opacity);
    out.push(
      ...containers(place, clock, during((s) => s.translateX !== 0 || s.translateY !== 0)),
      ...containers([track('scale', 'KFTypeScaleX', (t) => paramAt(clip, 'scale', t) * anim(t).scale)], clock, during((s) => s.scale !== 1)),
      ...containers([track('rotation', 'KFTypeRotation')], clock),
      ...containers([alpha], clock, [...rampsOf(fade), ...during((s) => s.opacity !== 1)])
    );
  }
  if (kind !== 'text') {
    const sound = nativeAudioFade(clip, kind) ? { in: 0, out: 0 } : fadesOf(clip);
    out.push(...containers([track('volume', 'KFTypeVolume', (t) => paramAt(clip, 'volume', t) * fadeLevel(sound, duration, t))], clock, rampsOf(sound)));
  }
  return out;
}

// ---------------------------------------------------------------- 蒙版

/** 两个软件的素材库编号不同。CapCut 的四个来自它自己的素材目录 */
const MASKS: Record<MaskType, { name: string; resource_type: string; ids: Record<DraftApp, string> }> = {
  linear: { name: '线性', resource_type: 'line', ids: { jianying: '6791652175668843016', capcut: '7374020197990011409' } },
  mirror: { name: '镜面', resource_type: 'mirror', ids: { jianying: '6791699060140020232', capcut: '7374021024985125377' } },
  circle: { name: '圆形', resource_type: 'circle', ids: { jianying: '6791700663249146381', capcut: '7374021188315517456' } },
  rect: { name: '矩形', resource_type: 'rectangle', ids: { jianying: '6791700809454195207', capcut: '7374021450748924432' } },
};

type Size = { width: number; height: number };

/**
 * 羽化的宽度，过渡带 10%–90% 那一段对齐。草稿里存的 feather 是它的平方根。
 * CapCut 的过渡带：矩形 6·feather²·边长（横竖各按各的边长算），圆形 7.5·feather²·直径，线性和镜面 feather²·画面高度；
 * JsonCut 的过渡带是高斯的，四周一样宽，所以边长取宽高的几何平均。
 */
function featherLevel(m: MaskState, picture: Size): number {
  const side = Math.max(1, m.type === 'rect' || m.type === 'circle' ? Math.sqrt(m.width * m.height) : picture.height);
  const spread = { rect: 6, circle: 7.5, linear: 1, mirror: 1 }[m.type];
  return (Math.max(0, m.feather) * (0.6408 / 0.6084)) / (spread * side);
}

/** 羽化差到看得出来：蒙版太扁时横竖两个方向不一样宽，太宽时超过剪映的上限 */
function featherIsRough(m: MaskState, picture: Size): boolean {
  const ratio = m.type === 'rect' || m.type === 'circle' ? Math.max(m.width, m.height) / Math.max(1, Math.min(m.width, m.height)) : 1;
  return featherLevel(m, picture) > 1 || m.feather * (Math.sqrt(ratio) - 1) > 12;
}

/** 圆角半径 → 草稿里的 roundCorner：相对短边一半的比例 */
const cornerOf = (m: { radius: number; width: number; height: number }) => Math.min(1, m.radius / (Math.min(m.width, m.height) / 2));

/** 片段开头那一刻的蒙版；picture 是画面 100% 时的大小（工程像素） */
export function draftMask(clip: Clip, picture: Size, app: DraftApp = 'jianying') {
  const m = maskAt(clip, 0);
  if (!m) return null;
  const sized = m.type === 'circle' || m.type === 'rect';
  // 线性只看位置和角度；CapCut 自己存的是 0.28 和 0
  const line = app === 'capcut' ? { width: 0.28, height: 0 } : { width: (0.5 * picture.height) / picture.width, height: 0.5 };
  const size = m.type === 'linear' ? line : { width: (sized ? m.width : m.height) / picture.width, height: m.height / picture.height };
  const config = {
    aspectRatio: 1,
    centerX: round(m.x / (picture.width / 2)),
    centerY: round(-m.y / (picture.height / 2)),
    feather: round(Math.sqrt(Math.min(1, featherLevel(m, picture)))),
    height: round(size.height),
    invert: m.invert,
    rotation: m.rotation,
    roundCorner: m.type === 'rect' ? round(cornerOf(m)) : 0,
    width: round(size.width),
  };
  const { ids, ...asset } = MASKS[m.type];
  const base = { config, id: uid(), ...asset, resource_id: ids[app], platform: 'all', position_info: '', type: 'mask' };
  return {
    id: base.id,
    /** 羽化只能做到差不多 */
    rough: featherIsRough(m, picture),
    old: base,
    common: {
      ...base,
      config: { ...config, expansion: 0 },
      category: 'video',
      category_id: 'jichu',
      category_name: '基础',
      is_old_version: false,
      loader_work_space: '',
      panel: '',
      source_platform: 0,
      track_segment: '',
      text_config: {
        align_type: 15,
        bold_width: 0,
        char_spacing: 0,
        content: '',
        font_name: '',
        font_path: '',
        font_resource_id: '',
        font_size: 15,
        has_underline: false,
        italic_degree: 0,
        line_gap: 0,
        scale: 1,
      },
    },
  };
}

/**
 * 会动的蒙版，和 draftKeyframes 的结果一起放进片段的 common_keyframes；picture 与 draftMask 相同。
 * 数值单位与 common_mask 的 config 一样。属性名在 CapCut 8.1.1 里逐个试过；剪映的草稿是加密的，没有核对。
 */
export function draftMaskKeyframes(clip: Clip, picture: Size, fps: number, timing: SourceTiming = FROM_ZERO) {
  const type = maskAt(clip, 0)?.type;
  if (!type) return [];
  const clock: Clock = { duration: clip.duration, fps, timing };
  const track = (property: string, params: KeyframeParam[], value: (m: MaskState) => number, rest: Pick<Track, 'max' | 'store'> = {}): Track => ({
    property: `KFTypeCommonMask${property}`,
    lists: listsOf(clip, params),
    at: (t) => value(maskAt(clip, t)!),
    ...rest,
  });
  const size: KeyframeParam[] = type === 'linear' ? [] : type === 'mirror' ? ['maskHeight'] : ['maskWidth', 'maskHeight'];
  const groups = [
    [
      track('PositionX', ['maskX'], (m) => m.x / (picture.width / 2)),
      track('PositionY', ['maskY'], (m) => -m.y / (picture.height / 2)),
    ],
    // 镜面只有间距，宽跟着它走，与 draftMask 写的一致
    size.length
      ? [
          track('SizeWidth', size, (m) => (type === 'mirror' ? m.height : m.width) / picture.width),
          track('SizeHeight', size, (m) => m.height / picture.height),
        ]
      : [],
    type === 'rect' ? [track('RoundCorner', size, cornerOf, { max: 1 })] : [],
    [track('Rotation', ['maskRotation'], (m) => m.rotation)],
    [track('Feather', ['maskFeather', ...size], (m) => Math.min(1, featherLevel(m, picture)), { max: 1, store: Math.sqrt })],
  ];
  return groups.flatMap((tracks) => containers(tracks, clock));
}

// ---------------------------------------------------------------- 转场

/** 「叠化」在两个软件的素材库里是同一个 */
const DISSOLVE = '6724845717472416269';

/**
 * 叠化，要挂在前一个片段上。它以剪接点为中心，前后各占一半；JsonCut 的从剪接点才开始。
 * 闪白和闪黑不用剪映自带的：那两个在剪接点之前就开始变白、变黑，由 capcut.ts 用纯色片段和不透明度关键帧还原。
 */
export function draftDissolve(app: DraftApp, seconds: number) {
  return {
    id: uid(),
    type: 'transition',
    name: '叠化',
    resource_id: DISSOLVE,
    effect_id: app === 'capcut' ? DISSOLVE : '322577',
    duration: us(seconds),
    is_overlap: true,
    platform: 'all',
    category_id: '',
    category_name: '',
  };
}
