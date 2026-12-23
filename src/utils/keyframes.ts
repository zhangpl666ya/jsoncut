/**
 * 关键帧：预览、属性栏、编辑命令、成片与剪映草稿都从这里取值，保证各处看到的是同一个画面。
 * t 是相对片段起点的时间线秒；切开或拖短片段后，允许有关键帧落在片段之外，它们仍参与插值。
 */
import type { Clip, ClipKeyframes, ClipMask, Keyframe, KeyframeEase, KeyframeParam, Transform } from '../types.ts';

export const TRANSFORM_PARAMS = ['x', 'y', 'scale', 'rotation', 'opacity'] as const satisfies readonly KeyframeParam[];
const MASK_KEYS = {
  maskX: 'x',
  maskY: 'y',
  maskWidth: 'width',
  maskHeight: 'height',
  maskRotation: 'rotation',
  maskFeather: 'feather',
} as const satisfies Partial<Record<KeyframeParam, keyof ClipMask>>;
type MaskParam = keyof typeof MASK_KEYS;
const isMaskParam = (p: KeyframeParam): p is MaskParam => Object.hasOwn(MASK_KEYS, p);
export const MASK_PARAMS = Object.keys(MASK_KEYS) as MaskParam[];
/** 没写宽高的蒙版按这个大小 */
export const MASK_SIZE = 400;
export const KEYFRAME_PARAMS: readonly KeyframeParam[] = [...TRANSFORM_PARAMS, 'volume', ...MASK_PARAMS];
export const EASES: ReadonlyArray<{ value: KeyframeEase; label: string; title: string }> = [
  { value: 'linear', label: '匀速', title: '从上一个关键帧匀速变到这里' },
  { value: 'easeInOut', label: '缓动', title: '起步和停下时放慢' },
  { value: 'hold', label: '突变', title: '保持上一个值，到这里直接跳变' },
];

const LIMITS: Record<KeyframeParam, { min: number; max: number; digits: number }> = {
  x: { min: -100000, max: 100000, digits: 1 },
  y: { min: -100000, max: 100000, digits: 1 },
  scale: { min: 0.01, max: 20, digits: 3 },
  rotation: { min: -36000, max: 36000, digits: 1 },
  opacity: { min: 0, max: 1, digits: 3 },
  volume: { min: 0, max: 1.5, digits: 3 },
  maskX: { min: -100000, max: 100000, digits: 1 },
  maskY: { min: -100000, max: 100000, digits: 1 },
  maskWidth: { min: 1, max: 100000, digits: 1 },
  maskHeight: { min: 1, max: 100000, digits: 1 },
  maskRotation: { min: -36000, max: 36000, digits: 1 },
  maskFeather: { min: 0, max: 5000, digits: 1 },
};

const round = (v: number, digits: number) => Number(v.toFixed(digits));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const clampParam = (param: KeyframeParam, v: number) => {
  const { min, max, digits } = LIMITS[param];
  return round(Math.max(min, Math.min(max, v)), digits);
};

// ---------------------------------------------------------------- 取值

const sorted = new WeakMap<object, Keyframe[]>();

/** 该参数的关键帧（按时间排好、去掉写坏的）；没有时返回 null */
export function keyframesOf(clip: Clip, param: KeyframeParam): Keyframe[] | null {
  const raw = clip.keyframes?.[param];
  if (!Array.isArray(raw) || !raw.length) return null;
  let list = sorted.get(raw);
  if (!list) {
    list = raw.filter((k) => k && isNum(k.t) && isNum(k.v)).sort((a, b) => a.t - b.t);
    sorted.set(raw, list);
  }
  return list.length ? list : null;
}

export const isKeyframed = (clip: Clip, param: KeyframeParam) => keyframesOf(clip, param) !== null;
export const hasKeyframes = (clip: Clip, params: readonly KeyframeParam[] = KEYFRAME_PARAMS) =>
  params.some((p) => isKeyframed(clip, p));

/** 段内进度 0→1；ease 写在后一个关键帧上，表示「怎么走到这里」 */
export function easeAt(p: number, ease: KeyframeEase | undefined): number {
  if (ease === 'hold') return p >= 1 ? 1 : 0;
  return ease === 'linear' ? p : p * p * (3 - 2 * p);
}

export function valueAt(list: readonly Keyframe[], t: number): number {
  if (t <= list[0].t) return list[0].v;
  for (let i = 1; i < list.length; i++) {
    const b = list[i];
    if (t >= b.t) continue;
    const a = list[i - 1];
    return a.v + (b.v - a.v) * easeAt((t - a.t) / (b.t - a.t), b.ease);
  }
  return list[list.length - 1].v;
}

/** 旧写法 motion（整段从 A 到 B）在某一刻的值；没写的项返回 undefined */
function motionValue(clip: Clip, key: 'x' | 'y' | 'scale', t: number): number | undefined {
  const from = clip.motion?.from?.[key];
  const to = clip.motion?.to?.[key];
  if (from === undefined && to === undefined) return undefined;
  const a = from ?? (key === 'scale' ? (clip.transform?.scale ?? 1) : 0);
  const b = to ?? a;
  const p = clip.duration > 0 ? Math.max(0, Math.min(1, t / clip.duration)) : 0;
  return a + (b - a) * easeAt(p, clip.motion?.easing);
}

function staticValue(clip: Clip, param: KeyframeParam): number {
  if (param === 'volume') return clip.volume ?? 1;
  if (isMaskParam(param)) return clip.mask?.[MASK_KEYS[param]] ?? (param === 'maskWidth' || param === 'maskHeight' ? MASK_SIZE : 0);
  return clip.transform?.[param] ?? (param === 'scale' || param === 'opacity' ? 1 : 0);
}

/** 片段内 t 秒时该参数的实际值 */
export function paramAt(clip: Clip, param: KeyframeParam, t: number): number {
  const list = keyframesOf(clip, param);
  if (list) return valueAt(list, t);
  const base = staticValue(clip, param);
  if (!clip.motion) return base;
  if (param === 'scale') return motionValue(clip, 'scale', t) ?? base;
  if (param === 'x' || param === 'y') return base + (motionValue(clip, param, t) ?? 0);
  return base;
}

export function transformAt(clip: Clip, t: number): Required<Transform> {
  return {
    x: paramAt(clip, 'x', t),
    y: paramAt(clip, 'y', t),
    scale: paramAt(clip, 'scale', t),
    rotation: paramAt(clip, 'rotation', t),
    opacity: paramAt(clip, 'opacity', t),
  };
}

// ---------------------------------------------------------------- 改值

function withKeyframes(clip: Clip, patch: Partial<Record<KeyframeParam, Keyframe[] | undefined>>): Clip {
  const merged: ClipKeyframes = {};
  for (const [key, list] of Object.entries({ ...clip.keyframes, ...patch })) {
    if (list?.length) merged[key as KeyframeParam] = list;
  }
  const next: Clip = { ...clip, keyframes: merged };
  if (!Object.keys(merged).length) delete next.keyframes;
  return next;
}

function withStatic(clip: Clip, param: KeyframeParam, v: number): Clip {
  if (param === 'volume') return { ...clip, volume: v };
  if (isMaskParam(param)) return clip.mask ? { ...clip, mask: { ...clip.mask, [MASK_KEYS[param]]: v } } : clip;
  return { ...clip, transform: { x: 0, y: 0, scale: 1, ...clip.transform, [param]: v } };
}

/** 播放头停在末帧时，认得出写在片段结尾那一刻的关键帧 */
function indexAt(clip: Clip, list: readonly Keyframe[], t: number, fps: number): number {
  const tol = 0.5 / fps + 1e-4;
  const near = list.findIndex((k) => Math.abs(k.t - t) <= tol);
  if (near >= 0 || t < clip.duration - 1.5 / fps) return near;
  return list.findIndex((k) => k.t >= t && k.t <= clip.duration + tol);
}

export function hasKeyframeAt(clip: Clip, param: KeyframeParam, t: number, fps: number): boolean {
  const list = keyframesOf(clip, param);
  return list !== null && indexAt(clip, list, t, fps) >= 0;
}

function upsert(clip: Clip, param: KeyframeParam, t: number, v: number, fps: number): Clip {
  const list = [...(keyframesOf(clip, param) ?? [])];
  const i = indexAt(clip, list, t, fps);
  if (i >= 0) list[i] = { ...list[i], v };
  else {
    // 在匀速或突变的中途加点不改变原来的走法
    const ease = list.find((k) => k.t > t)?.ease;
    list.push({ t: round(t, 3), v, ...(ease && { ease }) });
    list.sort((a, b) => a.t - b.t);
  }
  return withKeyframes(clip, { [param]: list });
}

/** 把 motion 换成等价的关键帧，方便单独修改 */
export function bakeMotion(clip: Clip): Clip {
  if (!clip.motion) return clip;
  let next: Clip = { ...clip };
  delete next.motion;
  for (const param of ['x', 'y', 'scale'] as const) {
    if (isKeyframed(clip, param) || motionValue(clip, param, 0) === undefined) continue;
    const a = clampParam(param, paramAt(clip, param, 0));
    const b = clampParam(param, paramAt(clip, param, clip.duration));
    next = withStatic(next, param, a);
    if (a !== b) {
      const ease = clip.motion.easing ?? 'easeInOut';
      next = withKeyframes(next, { [param]: [{ t: 0, v: a }, { t: round(clip.duration, 3), v: b, ease }] });
    }
  }
  return next;
}

/** 在片段内 t 秒处改参数：有关键帧的参数写到这一刻的关键帧上，没有的直接改固定值 */
export function setParams(clip: Clip, patch: Partial<Record<KeyframeParam, number>>, t: number, fps: number): Clip {
  // motion 管着缩放时，改固定值看不出变化
  let next = patch.scale !== undefined && motionValue(clip, 'scale', 0) !== undefined ? bakeMotion(clip) : clip;
  for (const [key, value] of Object.entries(patch)) {
    const param = key as KeyframeParam;
    if (!isNum(value)) continue;
    if (isKeyframed(next, param)) next = upsert(next, param, t, clampParam(param, value), fps);
    else {
      const offset = param === 'x' || param === 'y' ? (motionValue(next, param, t) ?? 0) : 0;
      next = withStatic(next, param, clampParam(param, value - offset));
    }
  }
  return next;
}

/** 点 ◇：这一刻都有关键帧就去掉，否则按当前值补上 */
export function toggleKeyframes(clip: Clip, params: readonly KeyframeParam[], t: number, fps: number): Clip {
  let next = params.some((p) => p === 'x' || p === 'y' || p === 'scale') ? bakeMotion(clip) : clip;
  const remove = params.every((p) => hasKeyframeAt(next, p, t, fps));
  for (const p of params) next = remove ? dropAt(next, p, t, fps) : upsert(next, p, t, clampParam(p, paramAt(next, p, t)), fps);
  return next;
}

function dropAt(clip: Clip, param: KeyframeParam, t: number, fps: number): Clip {
  const list = keyframesOf(clip, param);
  const i = list ? indexAt(clip, list, t, fps) : -1;
  if (!list || i < 0) return clip;
  const rest = list.filter((_, n) => n !== i);
  // 片段里一个都看不到了，就当作没有动画，停在刚才的值
  if (rest.some((k) => k.t >= 0 && k.t <= clip.duration)) return withKeyframes(clip, { [param]: rest });
  return withKeyframes(withStatic(clip, param, list[i].v), { [param]: undefined });
}

/** 去掉这些参数的全部关键帧，停在 t 时刻的值 */
export function clearKeyframes(clip: Clip, params: readonly KeyframeParam[], t: number): Clip {
  let next = clip;
  for (const p of params) {
    if (isKeyframed(next, p)) next = withKeyframes(withStatic(next, p, clampParam(p, paramAt(next, p, t))), { [p]: undefined });
  }
  return next;
}

// ---------------------------------------------------------------- 按时间点整体操作（时间轴上的菱形）

/** 片段内能看到的关键帧时刻，同一时刻的多个参数合成一个 */
export function keyframeTimes(clip: Clip, fps: number, params: readonly KeyframeParam[] = KEYFRAME_PARAMS): number[] {
  const tol = 0.5 / fps;
  const all = params
    .flatMap((p) => keyframesOf(clip, p) ?? [])
    .map((k) => k.t)
    .filter((t) => t >= -tol && t <= clip.duration + tol)
    .sort((a, b) => a - b);
  return all.filter((t, i) => i === 0 || t - all[i - 1] > tol);
}

function mapAt(clip: Clip, t: number, fps: number, fn: (list: Keyframe[], i: number) => Keyframe[]): Clip {
  let next = clip;
  for (const p of KEYFRAME_PARAMS) {
    const list = keyframesOf(clip, p);
    const i = list ? indexAt(clip, list, t, fps) : -1;
    if (list && i >= 0) next = withKeyframes(next, { [p]: fn(list, i) });
  }
  return next;
}

export function moveKeyframes(clip: Clip, from: number, to: number, fps: number): Clip {
  const t = round(Math.max(0, Math.min(clip.duration, to)), 3);
  return mapAt(clip, from, fps, (list, i) =>
    [...list.filter((k, n) => n !== i && Math.abs(k.t - t) > 0.5 / fps), { ...list[i], t }].sort((a, b) => a.t - b.t)
  );
}

export function removeKeyframes(clip: Clip, t: number, fps: number): Clip {
  return KEYFRAME_PARAMS.reduce((c, p) => dropAt(c, p, t, fps), clip);
}

export function setEase(clip: Clip, t: number, ease: KeyframeEase, fps: number): Clip {
  return mapAt(clip, t, fps, (list, i) => list.map((k, n) => (n === i ? { ...k, ease } : k)));
}

/** 这一刻的关键帧怎么走过来；各参数不一致时返回 null，都是第一个关键帧（没有来路）时返回 undefined */
export function easeOfTime(clip: Clip, t: number, fps: number): KeyframeEase | null | undefined {
  const found = new Set<KeyframeEase>();
  for (const p of KEYFRAME_PARAMS) {
    const list = keyframesOf(clip, p);
    const i = list ? indexAt(clip, list, t, fps) : -1;
    if (list && i > 0) found.add(list[i].ease ?? 'easeInOut');
  }
  return found.size > 1 ? null : [...found][0];
}

/** 逐个改写关键帧（换算时间或数值） */
export function transformKeyframes(clip: Clip, fn: (k: Keyframe, param: KeyframeParam) => Keyframe): Clip {
  if (!clip.keyframes) return clip;
  return withKeyframes(
    clip,
    Object.fromEntries(
      KEYFRAME_PARAMS.map((p) => [
        p,
        keyframesOf(clip, p)?.map((k) => {
          const next = fn(k, p);
          return { ...next, t: round(next.t, 3), v: clampParam(p, next.v) };
        }),
      ])
    )
  );
}

/** 片段起点往后挪了 delta 秒而画面内容不动（拖左边缘、切开）：关键帧跟着画面走 */
export const shiftKeyframes = (clip: Clip, delta: number) => (delta ? transformKeyframes(clip, (k) => ({ ...k, t: k.t - delta })) : clip);
/** 变速后片段变长或变短，关键帧按比例跟上 */
export const stretchKeyframes = (clip: Clip, ratio: number) => (ratio === 1 ? clip : transformKeyframes(clip, (k) => ({ ...k, t: k.t * ratio })));

/** 改速度：播放的内容不变，片段变短或变长，关键帧跟着画面走。界面和命令行都用它 */
export function withSpeed(clip: Clip, speed: number): Clip {
  const duration = Math.max(0.2, Number((clip.duration * ((clip.speed ?? 1) / speed)).toFixed(2)));
  return stretchKeyframes({ ...clip, speed, duration }, duration / clip.duration);
}

/** 只留下 [0, 片段时长] 用得到的：两侧各保留最近的一个，值不受影响 */
export function pruneKeyframes(clip: Clip): Clip {
  if (!clip.keyframes) return clip;
  const patch: Partial<Record<KeyframeParam, Keyframe[] | undefined>> = {};
  let next = clip;
  for (const p of KEYFRAME_PARAMS) {
    const list = keyframesOf(clip, p);
    if (!list) continue;
    const first = Math.max(0, list.filter((k) => k.t <= 0).length - 1);
    const after = list.findIndex((k) => k.t >= clip.duration);
    const kept = list.slice(first, after < 0 ? undefined : after + 1);
    if (kept.every((k) => k.v === kept[0].v)) {
      next = withStatic(next, p, kept[0].v);
      patch[p] = undefined;
    } else patch[p] = kept;
  }
  return withKeyframes(next, patch);
}

// ---------------------------------------------------------------- 读入外部写法（命令行、MCP、直接改文件）

const EASE_NAMES: Record<string, KeyframeEase> = {
  linear: 'linear',
  easeInOut: 'easeInOut',
  ease: 'easeInOut',
  hold: 'hold',
};

/** 「0:1 1.2:1.6:linear」＝ 0 秒为 1，1.2 秒匀速变到 1.6；也接受 [{t,v,ease}]。写错时抛出带改法的错误 */
export function parseKeyframes(param: string, raw: unknown): Keyframe[] {
  if (!(KEYFRAME_PARAMS as readonly string[]).includes(param)) {
    throw new Error(`没有可加关键帧的参数「${param}」，可用：${KEYFRAME_PARAMS.join('、')}。`);
  }
  const { min, max } = LIMITS[param as KeyframeParam];
  const items = typeof raw === 'string' ? raw.trim().split(/[\s,;]+/).filter(Boolean) : raw;
  if (!Array.isArray(items)) throw new Error(`keyframes.${param} 要写成 [{ "t": 秒, "v": 值 }]，或简写 "0:1 1.2:1.6"。`);
  const list = items.map((item): Keyframe => {
    const [t, v, ease] =
      typeof item === 'string'
        ? item.split(':').map((s, i) => (i < 2 ? (s.trim() ? Number(s) : NaN) : s))
        : [item?.t, item?.v, item?.ease];
    if (!isNum(t) || !isNum(v)) throw new Error(`keyframes.${param} 里有一个关键帧缺少数字 t 或 v：${JSON.stringify(item)}。`);
    if (v < min || v > max) throw new Error(`keyframes.${param} 的值 ${v} 超出 ${min}～${max}。`);
    if (ease !== undefined && !Object.hasOwn(EASE_NAMES, String(ease))) {
      throw new Error(`keyframes.${param} 的 ease「${String(ease)}」无效，可用 linear、easeInOut、hold。`);
    }
    return { t: round(t, 3), v: clampParam(param as KeyframeParam, v), ...(ease !== undefined && { ease: EASE_NAMES[String(ease)] }) };
  });
  list.sort((a, b) => a.t - b.t);
  const dup = list.find((k, i) => i > 0 && k.t === list[i - 1].t);
  if (dup) throw new Error(`keyframes.${param} 在 ${dup.t} 秒有两个关键帧，只留一个。`);
  return list;
}

// ---------------------------------------------------------------- 界面用

/** 播放头在片段内的秒数，对齐到成片的帧；播放头在片段外时取最近的一端 */
export function localTime(clip: Clip, time: number, fps: number): number {
  const onFrame = Math.round(time * fps) / fps - clip.start;
  return round(Math.max(0, Math.min(Math.max(0, clip.duration - 1 / fps), onFrame)), 3);
}

/** 时间轴「关键帧」按钮和「位置与大小」的总 ◇：这一刻有关键帧就整个去掉，没有就补上 */
export function toggleMoment(clip: Clip, isAudio: boolean, t: number, fps: number): Clip {
  if (KEYFRAME_PARAMS.some((p) => hasKeyframeAt(clip, p, t, fps))) return removeKeyframes(clip, t, fps);
  const defaults: KeyframeParam[] = isAudio ? ['volume'] : ['x', 'y', 'scale', 'rotation'];
  const used = KEYFRAME_PARAMS.filter((p) => isKeyframed(clip, p));
  return toggleKeyframes(clip, used.length ? used : defaults, t, fps);
}
