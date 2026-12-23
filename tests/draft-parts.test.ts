import assert from 'node:assert/strict';
import test from 'node:test';
import { draftKeyframes, draftMask, draftMaskKeyframes } from '../server/draft-parts.ts';
import type { DraftApp, SourceTiming } from '../server/draft-parts.ts';
import { paramAt } from '../src/utils/keyframes.ts';
import { maskAt } from '../src/utils/mask.ts';
import { computeTextAnimation, resolveAnimationDurations } from '../src/utils/textAnimation.ts';
import type { Clip, Keyframe, KeyframeEase, KeyframeParam, MaskType, TextAnimationType } from '../src/types.ts';

const FPS = 30;
const canvas = { width: 1920, height: 1080, fps: FPS };
const picture = { width: 1440, height: 1080 };
const NONE = { in: 0, out: 0 };
const clip = (extra: Partial<Clip> = {}): Clip => ({ id: 'a', assetId: 'a', start: 0, duration: 4, ...extra });

type Frames = ReturnType<typeof draftKeyframes>;
const keysOf = (frames: Frames, property: string) => {
  const list = frames.find((f) => f.property_type === property)?.keyframe_list;
  assert.ok(list, `没有 ${property}`);
  return list;
};
const timesOf = (frames: Frames, property: string) => keysOf(frames, property).map((k) => k.time_offset);

/** 草稿里某个属性在素材时间 x 微秒处的值。只看草稿字段：两头是关键帧，中间两个控制点是手柄，先由 x 反求曲线参数 */
function valueIn(frames: Frames, property: string, x: number): number {
  const list = keysOf(frames, property);
  if (x <= list[0].time_offset) return list[0].values[0];
  const i = list.findIndex((k) => k.time_offset >= x);
  if (i < 0) return list[list.length - 1].values[0];
  const [a, b] = [list[i - 1], list[i]];
  const span = b.time_offset - a.time_offset;
  if (a.curveType === 'Line') return a.values[0] + ((b.values[0] - a.values[0]) * (x - a.time_offset)) / span;
  const bezier = (p0: number, p1: number, p2: number, p3: number, s: number) =>
    (1 - s) ** 3 * p0 + 3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s ** 2 * p2 + s ** 3 * p3;
  let [lo, hi] = [0, 1];
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2;
    if (bezier(0, a.right_control.x, span + b.left_control.x, span, mid) < x - a.time_offset) lo = mid;
    else hi = mid;
  }
  return bezier(a.values[0], a.values[0] + a.right_control.y, b.values[0] + b.left_control.y, b.values[0], lo);
}

/** 整个片段逐点比较；突变前一帧以内允许过渡，跳过 */
function assertFollows(frames: Frames, property: string, want: (t: number) => number, duration: number, tolerance: number, timing: SourceTiming, holds: number[] = []) {
  for (let i = 0; i <= 400; i++) {
    const t = (duration * i) / 400;
    if (holds.some((h) => t > h - 1.6 / FPS && t < h + 1e-6)) continue;
    const got = valueIn(frames, property, (timing.sourceStart + t * timing.speed) * 1e6);
    assert.ok(Math.abs(got - want(t)) <= tolerance, `${property}@${t}：${got}，应为 ${want(t)}`);
  }
}

function assertWellFormed(frames: Frames, duration: number, { sourceStart, speed }: SourceTiming) {
  const start = Math.round(sourceStart * 1e6);
  const end = start + Math.round(duration * speed * 1e6);
  for (const { property_type, keyframe_list: list } of frames) {
    assert.ok(list.length >= 2, property_type);
    list.forEach((k, i) => {
      assert.ok(Number.isInteger(k.time_offset) && k.time_offset >= start && k.time_offset <= end, `${property_type} 超出素材范围：${k.time_offset}`);
      assert.ok(i === 0 || k.time_offset > list[i - 1].time_offset, `${property_type} 时间没有递增`);
      assert.equal(k.curveType, list[0].curveType);
      assert.ok([...k.values, k.left_control.x, k.left_control.y, k.right_control.x, k.right_control.y].every(Number.isFinite));
    });
    assert.deepEqual([list[0].left_control, list[list.length - 1].right_control], [{ x: 0, y: 0 }, { x: 0, y: 0 }], '两端朝外的手柄是空的');
  }
}

const ORIGIN: SourceTiming = { sourceStart: 0, speed: 1 };

test('时间从素材开头数：裁掉开头、变速都要换算', () => {
  const c = clip({ trimStart: 1, keyframes: { scale: [{ t: 0, v: 1 }, { t: 3.8, v: 1.14, ease: 'linear' }] } });
  assert.deepEqual(timesOf(draftKeyframes(c, canvas, 'video', NONE, { sourceStart: 1, speed: 1 }), 'KFTypeScaleX'), [1_000_000, 4_800_000]);
  assert.deepEqual(timesOf(draftKeyframes(c, canvas, 'text'), 'KFTypeScaleX'), [0, 3_800_000], '字幕没有素材，从 0 数');

  const eased = clip({ keyframes: { scale: [{ t: 1, v: 1 }, { t: 4, v: 2 }], volume: [{ t: 0, v: 1 }, { t: 4, v: 0 }] } });
  for (const speed of [2, 0.5]) {
    const timing = { sourceStart: 1.5, speed };
    const frames = draftKeyframes(eased, canvas, 'video', NONE, timing);
    assert.deepEqual(timesOf(frames, 'KFTypeScaleX'), [1_500_000 + speed * 1e6, 1_500_000 + speed * 4e6]);
    assert.equal(keysOf(frames, 'KFTypeScaleX')[0].right_control.x, speed * 1e6, '手柄和 time_offset 用同一种时间');
    assertFollows(frames, 'KFTypeScaleX', (t) => paramAt(eased, 'scale', t), 4, 1e-5, timing);
    assertFollows(frames, 'KFTypeVolume', (t) => paramAt(eased, 'volume', t), 4, 1e-5, timing);
    assertWellFormed(frames, 4, timing);
  }
});

test('缓动是两头平的贝塞尔曲线，只有原来的两个关键帧', () => {
  const c = clip({
    keyframes: {
      scale: [{ t: 0.5, v: 1 }, { t: 3.5, v: 2 }],
      x: [{ t: 0, v: -960 }, { t: 4, v: 960 }],
      rotation: [{ t: 0, v: 0 }, { t: 2, v: 90 }, { t: 4, v: -30 }],
    },
  });
  const frames = draftKeyframes(c, canvas, 'video');
  assert.deepEqual(
    keysOf(frames, 'KFTypeScaleX').map(({ curveType, graphID, time_offset, values, left_control, right_control }) => ({ curveType, graphID, time_offset, values, left_control, right_control })),
    [
      { curveType: 'FreeCurveInOut', graphID: '', time_offset: 500_000, values: [1], left_control: { x: 0, y: 0 }, right_control: { x: 1e6, y: 0 } },
      { curveType: 'FreeCurveInOut', graphID: '', time_offset: 3_500_000, values: [2], left_control: { x: -1e6, y: 0 }, right_control: { x: 0, y: 0 } },
    ]
  );
  assert.equal(keysOf(frames, 'KFTypeRotation').length, 3);
  assertFollows(frames, 'KFTypeScaleX', (t) => paramAt(c, 'scale', t), 4, 1e-5, ORIGIN);
  assertFollows(frames, 'KFTypePositionX', (t) => paramAt(c, 'x', t) / 960, 4, 1e-5, ORIGIN);
  assertFollows(frames, 'KFTypeRotation', (t) => paramAt(c, 'rotation', t), 4, 1e-4, ORIGIN);
});

test('全是匀速写成 Line；匀速、缓动、突变混在一起时各走各的', () => {
  const straight = draftKeyframes(clip({ keyframes: { scale: [{ t: 0, v: 1 }, { t: 1, v: 2, ease: 'linear' }, { t: 2, v: 1.5, ease: 'hold' }] } }), canvas, 'video');
  const line = keysOf(straight, 'KFTypeScaleX');
  assert.ok(line.every((k) => k.curveType === 'Line' && k.left_control.x === 0 && k.right_control.x === 0));
  assert.deepEqual(line.map((k) => [k.time_offset, k.values[0]]), [[0, 1], [1_000_000, 2], [1_966_667, 2], [2_000_000, 1.5]], '突变前一帧垫一个点');

  const list: Keyframe[] = [{ t: 0, v: 1 }, { t: 1, v: 2, ease: 'linear' }, { t: 2, v: 0.5, ease: 'easeInOut' }, { t: 3, v: 3, ease: 'hold' }, { t: 4, v: 1 }];
  const c = clip({ keyframes: { scale: list } });
  const frames = draftKeyframes(c, canvas, 'video');
  const keys = keysOf(frames, 'KFTypeScaleX');
  assert.equal(keys.length, 6);
  assert.ok(keys.every((k) => k.curveType === 'FreeCurveInOut'));
  assert.deepEqual([keys[0].right_control, keys[1].left_control], [{ x: 333333.333333, y: 0.333333 }, { x: -333333.333333, y: -0.333333 }], '匀速段的手柄在直线上');
  assertFollows(frames, 'KFTypeScaleX', (t) => paramAt(c, 'scale', t), 4, 1e-5, ORIGIN, [3]);
  assert.equal(valueIn(frames, 'KFTypeScaleX', (3 - 1 / FPS) * 1e6 - 1), 0.5, '跳变前一直不动');
  assertWellFormed(frames, 4, ORIGIN);
});

test('关键帧在片段外：截出来的一截与原曲线相同，看不到变化时不写', () => {
  for (const ease of ['easeInOut', 'linear'] as const) {
    const c = clip({ keyframes: { scale: [{ t: -1, v: 1 }, { t: 7, v: 3, ease }] } });
    const frames = draftKeyframes(c, canvas, 'video');
    assert.equal(keysOf(frames, 'KFTypeScaleX').length, 2);
    assertFollows(frames, 'KFTypeScaleX', (t) => paramAt(c, 'scale', t), 4, 1e-5, ORIGIN);
    assertWellFormed(frames, 4, ORIGIN);
  }
  const both = clip({ keyframes: { x: [{ t: -2, v: 0 }, { t: 1, v: 500 }, { t: 6, v: -500 }] } });
  const frames = draftKeyframes(both, canvas, 'video');
  assert.deepEqual(timesOf(frames, 'KFTypePositionX'), [0, 1_000_000, 4_000_000]);
  assertFollows(frames, 'KFTypePositionX', (t) => paramAt(both, 'x', t) / 960, 4, 1e-5, ORIGIN);

  for (const scale of [
    [{ t: -2, v: 1 }, { t: -1, v: 2 }],
    [{ t: 5, v: 1 }, { t: 6, v: 2 }],
    [{ t: 0, v: 1 }, { t: 5, v: 2, ease: 'hold' as const }],
  ]) assert.deepEqual(draftKeyframes(clip({ keyframes: { scale } }), canvas, 'video'), []);
});

test('位置的 X 和 Y 成对出现，时刻相同', () => {
  const c = clip({ transform: { x: 0, y: 270, scale: 1 }, keyframes: { x: [{ t: 0, v: 0 }, { t: 2, v: 192 }] } });
  const frames = draftKeyframes(c, canvas, 'text');
  assert.deepEqual(frames.map((f) => f.property_type), ['KFTypePositionX', 'KFTypePositionY']);
  assert.deepEqual(timesOf(frames, 'KFTypePositionX'), timesOf(frames, 'KFTypePositionY'));
  assert.deepEqual(keysOf(frames, 'KFTypePositionY').map((k) => k.values[0]), [-0.5, -0.5]);

  const mixed = clip({ keyframes: { x: [{ t: 0, v: 0 }, { t: 4, v: 960 }], y: [{ t: 1, v: 0 }, { t: 3, v: 540, ease: 'hold' }] } });
  const pair = draftKeyframes(mixed, canvas, 'video');
  assert.deepEqual(timesOf(pair, 'KFTypePositionX'), [0, 1e6, 2_966_667, 3e6, 4e6]);
  assert.deepEqual(timesOf(pair, 'KFTypePositionY'), timesOf(pair, 'KFTypePositionX'));
  assertFollows(pair, 'KFTypePositionX', (t) => paramAt(mixed, 'x', t) / 960, 4, 1e-5, ORIGIN);
  assertFollows(pair, 'KFTypePositionY', (t) => -paramAt(mixed, 'y', t) / 540, 4, 1e-5, ORIGIN, [3]);
});

test('淡入淡出，以及它和不透明度动画相乘', () => {
  const level = (t: number, fade: { in: number; out: number }, d: number) =>
    (fade.in ? Math.min(1, t / fade.in) : 1) * (fade.out ? Math.min(1, (d - t) / fade.out) : 1);
  const plain = draftKeyframes(clip({ transform: { x: 0, y: 0, scale: 1, opacity: 0.8 } }), canvas, 'video', { in: 0.5, out: 1 }, { sourceStart: 1, speed: 1 });
  assert.deepEqual(keysOf(plain, 'KFTypeAlpha').map((k) => [k.curveType, k.time_offset, k.values[0]]), [
    ['Line', 1_000_000, 0], ['Line', 1_500_000, 0.8], ['Line', 4_000_000, 0.8], ['Line', 5_000_000, 0],
  ]);
  const moves: Keyframe[][] = [
    [{ t: 0, v: 0.5 }, { t: 4, v: 1, ease: 'linear' }],
    [{ t: 0, v: 1 }, { t: 4, v: 0.2 }],
    [{ t: 0.3, v: 0 }, { t: 1, v: 1 }, { t: 2, v: 0.4, ease: 'hold' }, { t: 3.8, v: 1 }],
    [{ t: -1, v: 0 }, { t: 6, v: 1 }],
  ];
  for (const opacity of moves) {
    for (const fade of [{ in: 0.5, out: 0.4 }, { in: 4, out: 0 }, { in: 3, out: 3 }, { in: 4, out: 4 }]) {
      const c = clip({ keyframes: { opacity } });
      const frames = draftKeyframes(c, canvas, 'video', fade);
      assertFollows(frames, 'KFTypeAlpha', (t) => paramAt(c, 'opacity', t) * level(t, fade, 4), 4, 0.004, ORIGIN, opacity.filter((k) => k.ease === 'hold').map((k) => k.t));
      assertWellFormed(frames, 4, ORIGIN);
    }
  }
});

test('随机的关键帧：时间递增、在素材范围内、曲线对得上', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const eases: Array<KeyframeEase | undefined> = ['linear', 'easeInOut', 'hold', undefined];
  for (let n = 0; n < 200; n++) {
    const duration = Number((0.2 + random() * 5).toFixed(4));
    const times = [...new Set(Array.from({ length: 2 + Math.floor(random() * 5) }, () => Number((random() * (duration + 2) - 1).toFixed(3))))].sort((a, b) => a - b);
    const scale: Keyframe[] = times.map((t) => ({ t, v: Number((0.5 + random() * 2).toFixed(3)), ease: eases[Math.floor(random() * 4)] }));
    const timing = { sourceStart: random() * 10, speed: [0.25, 0.7, 1, 1.5, 4][n % 5] };
    const c = clip({ duration, keyframes: { scale, opacity: scale.map((k) => ({ ...k, v: k.v / 3 })) } });
    const frames = draftKeyframes(c, canvas, 'video', { in: random() * 0.4, out: random() * 0.4 }, timing);
    assertWellFormed(frames, duration, timing);
    if (!frames.some((f) => f.property_type === 'KFTypeScaleX')) continue;
    // time_offset 取整到微秒，变化快的地方会差一点点
    assertFollows(frames, 'KFTypeScaleX', (t) => paramAt(c, 'scale', t), duration, 2.5e-3, timing, scale.filter((k) => k.ease === 'hold').map((k) => k.t));
  }
});

test('字幕：不透明度用 KFTypeGlobalAlpha，偏移只加在会动的位置上', () => {
  const c = clip({ keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }], x: [{ t: 0, v: 0 }, { t: 1, v: 96 }] } });
  assert.deepEqual(draftKeyframes(c, canvas, 'text').map((f) => f.property_type), ['KFTypePositionX', 'KFTypePositionY', 'KFTypeGlobalAlpha']);
  assert.deepEqual(draftKeyframes(c, canvas, 'video').map((f) => f.property_type), ['KFTypePositionX', 'KFTypePositionY', 'KFTypeAlpha']);
  const shifted = draftKeyframes(c, canvas, 'text', NONE, ORIGIN, { x: 48, y: 54 });
  assert.deepEqual(keysOf(shifted, 'KFTypePositionX').map((k) => k.values[0]), [0.05, 0.15]);
  assert.deepEqual(keysOf(shifted, 'KFTypePositionY').map((k) => k.values[0]), [-0.1, -0.1]);
  assert.deepEqual(draftKeyframes(clip({ transform: { x: 5, y: 5, scale: 1 } }), canvas, 'text', NONE, ORIGIN, { x: 48, y: 54 }), [], '位置不动就不写');
  assert.deepEqual(draftKeyframes(clip({ animation: { in: 'rise' } }), canvas, 'video'), [], '只有字幕有入场动画');
});

const MOVES: TextAnimationType[] = ['fade', 'rise', 'drop', 'slide-left', 'slide-right', 'pop'];

test('字幕入场、出场动画：没有自己的关键帧时只要两头的点', () => {
  const property = (type: TextAnimationType) => (type === 'fade' ? [] : type === 'pop' ? ['KFTypeScaleX'] : ['KFTypePositionX', 'KFTypePositionY']);
  for (const type of MOVES) {
    const both = draftKeyframes(clip({ animation: { in: type, out: type, duration: 0.5 } }), canvas, 'text');
    assert.deepEqual(both.map((f) => f.property_type), [...property(type), 'KFTypeGlobalAlpha'], type);
    for (const { property_type } of both) assert.deepEqual(timesOf(both, property_type), [0, 500_000, 3_500_000, 4_000_000]);
    assert.deepEqual(keysOf(both, 'KFTypeGlobalAlpha').map((k) => [k.curveType, k.values[0]]), [['Line', 0], ['Line', 1], ['Line', 1], ['Line', 0]]);
  }
  const mixed = draftKeyframes(clip({ animation: { in: 'pop', out: 'rise' } }), canvas, 'text');
  assert.deepEqual(timesOf(mixed, 'KFTypeScaleX'), [0, 350_000]);
  assert.deepEqual(timesOf(mixed, 'KFTypePositionY'), [3_650_000, 4_000_000]);
  assert.deepEqual(keysOf(mixed, 'KFTypeScaleX').map((k) => k.values[0]), [0.82, 1]);
  assert.deepEqual(keysOf(mixed, 'KFTypePositionY').map((k) => k.values[0]), [0, -0.074074]);
});

test('字幕入场、出场动画：每一刻都与预览的公式一致，和自己的关键帧叠在一起也一样', () => {
  const own: Array<Partial<Record<KeyframeParam, Keyframe[]>>> = [
    {},
    { x: [{ t: 0, v: -300 }, { t: 1, v: 200 }], y: [{ t: 0.1, v: 0 }, { t: 0.4, v: 90, ease: 'linear' }] },
    { opacity: [{ t: 0, v: 0.3 }, { t: 0.4, v: 1 }, { t: 2.8, v: 0.5, ease: 'linear' }], scale: [{ t: -0.2, v: 0.5 }, { t: 0.3, v: 2 }, { t: 3, v: 1 }] },
    { x: [{ t: 0, v: 0 }, { t: 0.2, v: 300, ease: 'hold' }], scale: [{ t: 0, v: 1 }, { t: 0.2, v: 1.5, ease: 'hold' }] },
  ];
  const sides = [{ in: true }, { out: true }, { in: true, out: true }];
  const shift = { x: 12, y: -7 };
  for (const type of MOVES) {
    for (const side of sides) {
      for (const [duration, seconds] of [[3, undefined], [3, 1], [0.6, 0.5], [0.2, undefined], [0.5, 0.5]] as const) {
        for (const keyframes of own) {
          const other: TextAnimationType = type === 'pop' ? 'slide-left' : 'pop';
          const c = clip({
            assetId: undefined, text: '你好', start: 7.3, duration, transform: { x: 40, y: 200, scale: 1.2, opacity: 0.9 }, keyframes,
            animation: { in: 'in' in side ? type : 'none', out: 'out' in side ? ('in' in side ? other : type) : 'none', duration: seconds },
          });
          const frames = draftKeyframes(c, canvas, 'text', NONE, ORIGIN, shift);
          assertWellFormed(frames, duration, ORIGIN);
          const anim = (t: number) => computeTextAnimation({ ...c, start: 0 }, t);
          const wants: Record<string, [(t: number) => number, number]> = {
            KFTypePositionX: [(t) => (paramAt(c, 'x', t) + shift.x + anim(t).translateX) / 960, 2e-5],
            KFTypePositionY: [(t) => -(paramAt(c, 'y', t) + shift.y + anim(t).translateY) / 540, 2e-5],
            KFTypeScaleX: [(t) => paramAt(c, 'scale', t) * anim(t).scale, 0.004],
            KFTypeGlobalAlpha: [(t) => paramAt(c, 'opacity', t) * anim(t).opacity, 0.004],
          };
          const holds = keyframes.x?.some((k) => k.ease === 'hold') ? [0.2] : [];
          for (const [property, [want, tolerance]] of Object.entries(wants)) {
            const moves = Array.from({ length: 101 }, (_, i) => want((duration * i) / 100)).some((v, _, all) => Math.abs(v - all[0]) > 1e-6);
            assert.equal(frames.some((f) => f.property_type === property), moves || (property.startsWith('KFTypePosition') && frames.some((f) => f.property_type === 'KFTypePositionX')), `${type} ${property}`);
            if (moves) assertFollows(frames, property, want, duration, tolerance, ORIGIN, holds);
          }
          const alpha = keysOf(frames, 'KFTypeGlobalAlpha');
          const { inSec, outSec } = resolveAnimationDurations(c);
          if (inSec) assert.deepEqual([alpha[0].time_offset, alpha[0].values[0]], [0, 0], '第一帧完全看不见');
          if (outSec) assert.deepEqual([alpha.at(-1)!.time_offset, alpha.at(-1)!.values[0]], [Math.round(duration * 1e6), 0]);
        }
      }
    }
  }
});

const TYPES: MaskType[] = ['linear', 'mirror', 'circle', 'rect'];
const pick = (frames: Frames) => frames.map((f) => f.property_type.replace('KFTypeCommonMask', ''));

test('蒙版动画：每种形状写该有的属性，成对且与固定值同一个单位', () => {
  const keyframes: Partial<Record<KeyframeParam, Keyframe[]>> = {
    maskX: [{ t: 0, v: -720 }, { t: 2, v: 360 }],
    maskWidth: [{ t: 0, v: 100 }, { t: 3, v: 1440 }],
    maskHeight: [{ t: 1, v: 270 }, { t: 4, v: 1080, ease: 'linear' }],
    maskRotation: [{ t: 0, v: 0 }, { t: 4, v: 90 }],
    maskFeather: [{ t: 0, v: 0 }, { t: 4, v: 54 }],
  };
  const expected: Record<MaskType, string[]> = {
    linear: ['PositionX', 'PositionY', 'Rotation', 'Feather'],
    mirror: ['PositionX', 'PositionY', 'SizeWidth', 'SizeHeight', 'Rotation', 'Feather'],
    circle: ['PositionX', 'PositionY', 'SizeWidth', 'SizeHeight', 'Rotation', 'Feather'],
    rect: ['PositionX', 'PositionY', 'SizeWidth', 'SizeHeight', 'Rotation', 'Feather'],
  };
  const timing = { sourceStart: 2, speed: 1.5 };
  for (const type of TYPES) {
    const c = clip({ mask: { type, y: 270 }, keyframes });
    const frames = draftMaskKeyframes(c, picture, FPS, timing);
    const follow = (name: string, want: (t: number) => number, tolerance = 1e-5) => assertFollows(frames, `KFTypeCommonMask${name}`, want, 4, tolerance, timing);
    assert.deepEqual(pick(frames), expected[type], type);
    assertWellFormed(frames, 4, timing);
    assert.deepEqual(timesOf(frames, 'KFTypeCommonMaskPositionX'), timesOf(frames, 'KFTypeCommonMaskPositionY'));
    follow('PositionX', (t) => maskAt(c, t)!.x / 720);
    follow('PositionY', () => -0.5);
    follow('Rotation', (t) => maskAt(c, t)!.rotation, 1e-4);
    if (type !== 'linear') {
      assert.deepEqual(timesOf(frames, 'KFTypeCommonMaskSizeWidth'), timesOf(frames, 'KFTypeCommonMaskSizeHeight'));
      follow('SizeHeight', (t) => maskAt(c, t)!.height / 1080);
      follow('SizeWidth', (t) => maskAt(c, t)![type === 'mirror' ? 'height' : 'width'] / 1440);
    }
    const { config } = draftMask(c, picture, 'capcut')!.common;
    const first = (name: string) => keysOf(frames, `KFTypeCommonMask${name}`)[0].values[0];
    assert.deepEqual([first('PositionX'), first('PositionY'), first('Rotation'), first('Feather')], [config.centerX, config.centerY, config.rotation, config.feather], '固定值就是第一个关键帧');
    if (type !== 'linear') assert.deepEqual([first('SizeWidth'), first('SizeHeight')], [config.width, config.height]);
  }
});

/** 羽化存的是过渡带宽度的平方根，两个关键帧之间却按宽度插值：换回宽度，手柄占变化量的比例不变 */
function asWidth(keys: ReturnType<typeof keysOf>) {
  const lift = (y: number, a: number, b: number) => (a === b ? 0 : (y / (b - a)) * (b * b - a * a));
  const list = keys.map((k, i) => ({
    ...k,
    values: [k.values[0] ** 2],
    left_control: { ...k.left_control, y: i ? lift(k.left_control.y, keys[i - 1].values[0], k.values[0]) : 0 },
    right_control: { ...k.right_control, y: i < keys.length - 1 ? lift(k.right_control.y, k.values[0], keys[i + 1].values[0]) : 0 },
  }));
  return { id: '', material_id: '', property_type: 'KFTypeCommonMaskFeather', keyframe_list: list };
}

test('羽化：每一刻都等于按当时的羽化和大小写成固定值，超过上限按上限算', () => {
  for (const type of TYPES) {
    const c = clip({
      mask: { type },
      keyframes: { maskFeather: [{ t: 0, v: 20 }, { t: 2, v: 90 }, { t: 4, v: 2000 }], maskWidth: [{ t: 0, v: 300 }, { t: 3, v: 900 }], maskHeight: [{ t: 1, v: 300 }, { t: 4, v: 600 }] },
    });
    const still = (t: number) => {
      const { width, height, feather } = maskAt(c, t)!;
      return draftMask(clip({ mask: { type, width, height, feather } }), picture, 'capcut')!.common.config.feather;
    };
    const frames = draftMaskKeyframes(c, picture, FPS);
    assertFollows([asWidth(keysOf(frames, 'KFTypeCommonMaskFeather'))], 'KFTypeCommonMaskFeather', (t) => still(t) ** 2, 4, 0.004, ORIGIN);
    assert.equal(keysOf(frames, 'KFTypeCommonMaskFeather').at(-1)!.values[0], still(4));
    assertWellFormed(frames, 4, ORIGIN);
  }
});

test('矩形大小在动时，圆角的比例跟着变，半径不变', () => {
  const grow = (radius: number, ease?: KeyframeEase): Clip =>
    clip({ mask: { type: 'rect', radius, height: 500 }, keyframes: { maskWidth: [{ t: 0.5, v: 100 }, { t: 3.5, v: 900, ease }] } });
  for (const ease of ['easeInOut', 'linear'] as const) {
    const c = grow(120, ease);
    const frames = draftMaskKeyframes(c, picture, FPS, { sourceStart: 1, speed: 2 });
    assert.deepEqual(pick(frames), ['SizeWidth', 'SizeHeight', 'RoundCorner']);
    assertWellFormed(frames, 4, { sourceStart: 1, speed: 2 });
    const want = (t: number) => Math.min(1, 120 / (Math.min(maskAt(c, t)!.width, 500) / 2));
    // 误差出现在比例刚离开 1 的折点上，0.025 相当于半径差 3 像素
    assertFollows(frames, 'KFTypeCommonMaskRoundCorner', want, 4, 0.025, { sourceStart: 1, speed: 2 });
    const corner = keysOf(frames, 'KFTypeCommonMaskRoundCorner');
    assert.ok(corner.every((k) => Math.max(k.values[0] + k.left_control.y, k.values[0] + k.right_control.y) <= 1 + 1e-6), '比例不超过 1');
    assert.equal(corner[0].values[0], draftMask(c, picture)!.common.config.roundCorner);
  }
  assert.deepEqual(pick(draftMaskKeyframes(grow(0), picture, FPS)), ['SizeWidth', 'SizeHeight'], '直角不用写');
  const jump = draftMaskKeyframes(grow(120, 'hold'), picture, FPS);
  assert.deepEqual(keysOf(jump, 'KFTypeCommonMaskRoundCorner').at(-1)!.values[0], 0.48);
  assert.equal(valueIn(jump, 'KFTypeCommonMaskRoundCorner', 3.4e6), 1);
});

test('不动的蒙版不写关键帧；线性、镜面用不到的宽高动了也不写', () => {
  assert.deepEqual(draftMaskKeyframes(clip(), picture, FPS), []);
  assert.deepEqual(draftMaskKeyframes(clip({ mask: { type: 'circle', x: 10 } }), picture, FPS), []);
  const maskWidth: Keyframe[] = [{ t: 0, v: 10 }, { t: 1, v: 500 }];
  for (const type of ['linear', 'mirror'] as const) assert.deepEqual(draftMaskKeyframes(clip({ mask: { type }, keyframes: { maskWidth } }), picture, FPS), []);
  const grow = draftMaskKeyframes(clip({ mask: { type: 'circle', height: 540 }, keyframes: { maskWidth } }), picture, FPS);
  assert.deepEqual(pick(grow), ['SizeWidth', 'SizeHeight'], '只动宽时高也要写');
  assert.deepEqual(keysOf(grow, 'KFTypeCommonMaskSizeHeight').map((k) => k.values[0]), [0.5, 0.5]);
});

test('蒙版素材编号跟着软件走', () => {
  const ids = (app?: DraftApp) => TYPES.map((type) => draftMask(clip({ mask: { type } }), picture, app)!.common.resource_id);
  assert.deepEqual(ids('capcut'), ['7374020197990011409', '7374021024985125377', '7374021188315517456', '7374021450748924432']);
  assert.deepEqual(ids('jianying'), ['6791652175668843016', '6791699060140020232', '6791700663249146381', '6791700809454195207']);
  assert.deepEqual(ids(), ids('jianying'));
  const { config } = draftMask(clip({ mask: { type: 'linear' } }), picture, 'capcut')!.common;
  assert.deepEqual([config.width, config.height], [0.28, 0]);
  // 9:16 画面上的正圆：宽高各自除以画面的宽高
  const round = draftMask(clip({ mask: { type: 'circle', width: 7680, height: 7680 } }), { width: 1080, height: 1920 }, 'capcut')!.common.config;
  assert.deepEqual([round.width, round.height], [7.111111, 4]);
});
