/**
 * 剪映 / CapCut 草稿里的关键帧、蒙版和转场。官方没有公开格式，字段来自社区对真实草稿的整理：
 * - 关键帧只确认了匀速（Line）能稳定生效，缓动用中间多打三个点近似；
 * - 坐标以中心为原点、Y 朝上；统一缩放写在 KFTypeScaleX；
 * - 新版读 materials.common_mask，旧版读 materials.masks，两边都写。
 */
import crypto from 'node:crypto';
import { keyframesOf, paramAt } from '../src/utils/keyframes.ts';
import { maskAt } from '../src/utils/mask.ts';
import type { Clip, Keyframe, KeyframeParam, MaskType, TransitionType } from './types.ts';

export type DraftApp = 'capcut' | 'jianying';

const uid = () => crypto.randomUUID().replace(/-/g, '');
const us = (sec: number) => Math.max(0, Math.round(sec * 1_000_000));
const round = (v: number) => Number(v.toFixed(6));

// ---------------------------------------------------------------- 关键帧

interface Point {
  t: number;
  v: number;
}

/** 折成匀速的点：直线段只留两头，曲线段中间加三个点，突变在前一帧垫一个点 */
function toPoints(at: (t: number) => number, knots: number[], fps: number, shape: (from: number, to: number) => 'line' | 'curve' | 'hold'): Point[] {
  const points: Point[] = [{ t: knots[0], v: at(knots[0]) }];
  for (let i = 1; i < knots.length; i++) {
    const a = knots[i - 1];
    const b = knots[i];
    const kind = shape(a, b);
    if (kind === 'curve') for (const p of [0.25, 0.5, 0.75]) points.push({ t: a + (b - a) * p, v: at(a + (b - a) * p) });
    else if (kind === 'hold' && b - a > 1.5 / fps) points.push({ t: b - 1 / fps, v: at(b - 1 / fps) });
    points.push({ t: b, v: at(b) });
  }
  return points;
}

/** 片段里要打点的时刻：关键帧在片段外时，在边界上补一个 */
function knotsOf(list: readonly Keyframe[], duration: number): number[] {
  const inside = list.map((k) => k.t).filter((t) => t >= 0 && t <= duration);
  if (list[0].t < 0) inside.push(0);
  if (list[list.length - 1].t > duration) inside.push(duration);
  return [...new Set(inside)].sort((a, b) => a - b);
}

const shapeOf = (list: readonly Keyframe[]) => (from: number, to: number) => {
  const i = list.findIndex((k) => k.t > (from + to) / 2);
  if (i <= 0 || list[i].v === list[i - 1].v || list[i].ease === 'linear') return 'line';
  return list[i].ease === 'hold' ? 'hold' : 'curve';
};

function container(property: string, points: Point[]) {
  return {
    id: uid(),
    keyframe_list: points.map(({ t, v }) => ({
      curveType: 'Line',
      graphID: '',
      left_control: { x: 0, y: 0 },
      right_control: { x: 0, y: 0 },
      id: uid(),
      time_offset: us(t),
      values: [round(v)],
    })),
    material_id: '',
    property_type: property,
  };
}

/** 画面渐显渐隐的倍率。fadeIn 含没有上一段可叠的叠化 */
export interface Fade {
  in: number;
  out: number;
}

/** clip 要先经过 bakeMotion */
export function draftKeyframes(clip: Clip, canvas: { width: number; height: number; fps: number }, kind: 'video' | 'text' | 'audio', fade: Fade = { in: 0, out: 0 }) {
  const { duration } = clip;
  const { fps } = canvas;
  const out: Array<ReturnType<typeof container>> = [];
  const add = (param: KeyframeParam, property: string, factor: number) => {
    const list = keyframesOf(clip, param);
    if (!list || list.every((k) => k.v === list[0].v)) return;
    const points = toPoints((t) => paramAt(clip, param, t), knotsOf(list, duration), fps, shapeOf(list));
    out.push(container(property, points.map((p) => ({ ...p, v: p.v * factor }))));
  };
  if (kind !== 'audio') {
    add('x', 'KFTypePositionX', 2 / canvas.width);
    add('y', 'KFTypePositionY', -2 / canvas.height);
    add('scale', 'KFTypeScaleX', 1);
    add('rotation', 'KFTypeRotation', 1);
    if (fade.in > 0 || fade.out > 0) {
      const list = keyframesOf(clip, 'opacity');
      const level = (t: number) => {
        const up = fade.in > 0 ? Math.min(1, t / fade.in) : 1;
        const down = fade.out > 0 ? Math.min(1, (duration - t) / fade.out) : 1;
        return Math.max(0, up * down);
      };
      const ramps = [0, fade.in, duration - fade.out, duration].filter((t) => t >= 0 && t <= duration);
      const knots = [...new Set([...ramps, ...(list ? knotsOf(list, duration) : [])].map(round))].sort((a, b) => a - b);
      const own = list ? shapeOf(list) : () => 'line' as const;
      const fading = (a: number, b: number) => a < fade.in || b > duration - fade.out;
      const both = fade.in + fade.out > duration;
      out.push(
        container(
          'KFTypeAlpha',
          toPoints((t) => paramAt(clip, 'opacity', t) * level(t), knots, fps, (a, b) => {
            const shape = own(a, b);
            const moving = Math.abs(paramAt(clip, 'opacity', a) - paramAt(clip, 'opacity', b)) > 1e-6;
            // 两条直线相乘是曲线
            return shape === 'line' && fading(a, b) && (moving || both) ? 'curve' : shape;
          })
        )
      );
    } else add('opacity', 'KFTypeAlpha', 1);
  }
  if (kind !== 'text') add('volume', 'KFTypeVolume', 1);
  return out;
}

// ---------------------------------------------------------------- 蒙版

const MASKS: Record<MaskType, { name: string; resource_type: string; resource_id: string }> = {
  linear: { name: '线性', resource_type: 'line', resource_id: '6791652175668843016' },
  mirror: { name: '镜面', resource_type: 'mirror', resource_id: '6791699060140020232' },
  circle: { name: '圆形', resource_type: 'circle', resource_id: '6791700663249146381' },
  rect: { name: '矩形', resource_type: 'rectangle', resource_id: '6791700809454195207' },
};

/** 片段开头那一刻的蒙版；picture 是画面 100% 时的大小（工程像素） */
export function draftMask(clip: Clip, picture: { width: number; height: number }) {
  const m = maskAt(clip, 0);
  if (!m) return null;
  const height = m.type === 'linear' ? 0.5 : m.height / picture.height;
  const sized = m.type === 'circle' || m.type === 'rect';
  const config = {
    aspectRatio: 1,
    centerX: round(m.x / (picture.width / 2)),
    centerY: round(-m.y / (picture.height / 2)),
    feather: round(Math.min(1, m.feather / Math.min(picture.width, picture.height))),
    height: round(height),
    invert: m.invert,
    rotation: m.rotation,
    roundCorner: m.type === 'rect' ? round(Math.min(1, m.radius / (Math.min(m.width, m.height) / 2))) : 0,
    width: round(sized ? m.width / picture.width : (height * picture.height) / picture.width),
  };
  const base = { config, id: uid(), ...MASKS[m.type], platform: 'all', position_info: '', type: 'mask' };
  return {
    id: base.id,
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

// ---------------------------------------------------------------- 转场

interface TransitionAsset {
  name: string;
  resource_id: string;
  effect_id: string;
  is_overlap: boolean;
}

/** 两个软件的素材库编号不同；CapCut 里没有确认到「闪黑」 */
const TRANSITIONS: Record<DraftApp, Partial<Record<TransitionType, TransitionAsset>>> = {
  jianying: {
    dissolve: { name: '叠化', resource_id: '6724845717472416269', effect_id: '322577', is_overlap: true },
    flash: { name: '闪白', resource_id: '6724845376098013708', effect_id: '322575', is_overlap: false },
    fadeblack: { name: '闪黑', resource_id: '6724239388189921806', effect_id: '321493', is_overlap: false },
  },
  capcut: {
    dissolve: { name: 'Dissolve', resource_id: '6724846004274729480', effect_id: '6724846004274729480', is_overlap: true },
    flash: { name: 'White Flash', resource_id: '7345079500327096833', effect_id: '7345079500327096833', is_overlap: true },
  },
};

/** 转场素材，要挂在前一个片段上；这个软件里没有对应的转场时返回 null */
export function draftTransition(app: DraftApp, type: TransitionType, seconds: number) {
  const asset = TRANSITIONS[app][type];
  return asset ? { category_id: '', category_name: '', duration: us(seconds), id: uid(), platform: 'all', type: 'transition', ...asset } : null;
}
