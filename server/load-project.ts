/**
 * 读工程给界面用：AI 直接改文件难免写错字段，不能因此整个窗口打不开。
 * 只补会让界面出错的地方，写对的原样保留；哪里写错由体检（validate.ts）报给 AI。
 * 写错的内容读不进来，界面一保存就会从文件里消失，所以把它们列在 problems 里，由 project-store.ts 在覆盖前备份。
 */
import type { ProjectData } from './types.ts';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** 必填的数字：能转成数字就转，否则用默认值 */
function need(o: Obj, key: string, fallback: number, min = -Infinity) {
  const v = typeof o[key] === 'string' && o[key].trim() ? Number(o[key]) : o[key];
  o[key] = typeof v === 'number' && Number.isFinite(v) && v >= min ? v : fallback;
}

/** 可省略的数字：转不成就当没写 */
function maybe(o: unknown, keys: string[]) {
  if (!isObj(o)) return;
  for (const key of keys) {
    if (o[key] === undefined) continue;
    need(o, key, NaN);
    if (Number.isNaN(o[key])) delete o[key];
  }
}

function text(o: Obj, key: string, fallback: string) {
  if (typeof o[key] !== 'string') o[key] = o[key] === undefined || o[key] === null || typeof o[key] === 'object' ? fallback : String(o[key]);
}

export interface LoadedProject {
  project: ProjectData;
  /** 文件里有、但没能读进来的内容，一条一句话 */
  problems: string[];
}

const SHAPES: Array<[RegExp, string]> = [
  [/^assets$/, 'assets 要是对象，写成 { "id": { "type", "src" } }'],
  [/^annotations$/, 'annotations（批注）要是数组'],
  [/^markers$/, 'markers 要是数组'],
  [/^meta$/, 'meta 要是对象'],
  [/^tracks\[\d+\]\.clips$/, 'clips 要是数组'],
];

const empty = (v: unknown) => v === undefined || v === null || v === '' || (typeof v === 'object' && Object.keys(v as object).length === 0);

/** 原文 before 里有、读进来的 after 里没有的内容；at 是它在文件里的位置 */
function dropped(before: unknown, after: unknown, at = ''): string[] {
  if (empty(before)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    // 列表里只会整项去掉不是对象的
    const whole = before.length === after.length;
    const rest = whole ? before : before.filter(isObj);
    const gone = whole ? [] : before.flatMap((v, i) => (isObj(v) || empty(v) ? [] : [`${at}[${i}]`]));
    return [...gone, ...rest.flatMap((v) => dropped(v, after[rest.indexOf(v)], `${at}[${before.indexOf(v)}]`))];
  }
  if (isObj(before) && isObj(after)) {
    // id 重复时会改名，不算丢
    return Object.keys(before).flatMap((k) => (k === 'id' && !empty(after.id) ? [] : dropped(before[k], after[k], at ? `${at}.${k}` : k)));
  }
  if (typeof before === 'object' || typeof after === 'object') return [at];
  return before === after || String(before).trim() === String(after) || Number(before) === after ? [] : [at];
}

export function readProject(raw: string): LoadedProject {
  const project = parseProject(raw);
  const before = JSON.parse(raw.replace(/^\uFEFF/, '')) as Obj;
  const problems = dropped(before, project).map((at) => {
    const shape = SHAPES.find(([where]) => where.test(at))?.[1];
    if (!shape) return `${at} 写法不对`;
    return at.includes('.') ? `${at.slice(0, at.lastIndexOf('.'))} 的 ${shape}` : shape;
  });
  return { project, problems };
}

export function parseProject(raw: string): ProjectData {
  const p: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!isObj(p)) throw new Error('project.json 顶层要是一个对象，写成 { "meta", "assets", "tracks" }');
  if (p.tracks !== undefined && !Array.isArray(p.tracks)) throw new Error('tracks 要是数组，写成 [ { "id", "type", "name", "clips": [] } ]');

  if (!isObj(p.meta)) p.meta = {};
  text(p.meta, 'title', '未命名工程');
  need(p.meta, 'width', 1920, 1);
  need(p.meta, 'height', 1080, 1);
  need(p.meta, 'fps', 30, 1);
  if (p.meta.background !== undefined) text(p.meta, 'background', '#000000');

  if (!isObj(p.assets)) p.assets = {};
  for (const [id, asset] of Object.entries(p.assets as Obj)) {
    if (!isObj(asset)) {
      delete p.assets[id];
      continue;
    }
    text(asset, 'src', '');
    text(asset, 'type', 'video');
    maybe(asset, ['duration', 'width', 'height']);
    // 不成样子的镜头当普通视频显示
    if (asset.scene !== undefined && !(isObj(asset.scene) && typeof asset.scene.src === 'string' && asset.scene.src)) delete asset.scene;
    if (asset.scene) {
      need(asset.scene, 'duration', 5, 0.001);
      maybe(asset.scene, ['fps', 'width', 'height']);
      if (asset.scene.props !== undefined && !isObj(asset.scene.props)) delete asset.scene.props;
    }
  }

  // 同类里 id 重复时，后一个改名：否则点一个会选中两个
  const used = { track: new Set<string>(), clip: new Set<string>(), note: new Set<string>() };
  const claim = (kind: keyof typeof used, o: Obj, fallback: string) => {
    text(o, 'id', fallback);
    const base = o.id || fallback;
    let id = base;
    for (let n = 2; used[kind].has(id); n++) id = `${base}_${n}`;
    used[kind].add(id);
    o.id = id;
  };
  p.tracks = ((p.tracks ?? []) as unknown[]).filter(isObj);
  for (const [ti, track] of (p.tracks as Obj[]).entries()) {
    claim('track', track, `track_${ti + 1}`);
    if (!['video', 'audio', 'text'].includes(track.type)) track.type = 'video';
    text(track, 'name', track.id);
    track.clips = (Array.isArray(track.clips) ? track.clips : []).filter(isObj);
    for (const [ci, clip] of (track.clips as Obj[]).entries()) {
      claim('clip', clip, `${track.id}_${ci + 1}`);
      need(clip, 'start', 0, 0);
      need(clip, 'duration', 1, 0.001);
      maybe(clip, ['trimStart', 'speed', 'volume', 'fadeIn', 'fadeOut']);
      if (clip.speed <= 0) delete clip.speed;
      for (const key of ['name', 'text', 'assetId', 'ffmpegFilter']) if (clip[key] !== undefined) text(clip, key, '');
      if (track.type === 'text') text(clip, 'text', '');
      for (const key of ['transform', 'style', 'transitionIn', 'motion', 'keyframes', 'mask', 'animation']) {
        if (clip[key] !== undefined && !isObj(clip[key])) delete clip[key];
      }
      maybe(clip.transform, ['x', 'y', 'scale', 'rotation', 'opacity']);
      maybe(clip.style, ['fontSize', 'strokeWidth', 'borderRadius', 'padding']);
      for (const key of ['fontFamily', 'color', 'backgroundColor', 'strokeColor']) {
        if (isObj(clip.style) && clip.style[key] !== undefined && typeof clip.style[key] !== 'string') delete clip.style[key];
      }
      maybe(clip.transitionIn, ['duration']);
      maybe(clip.animation, ['duration']);
      for (const side of ['from', 'to']) maybe(clip.motion?.[side], ['x', 'y', 'scale']);
    }
  }

  p.annotations = (Array.isArray(p.annotations) ? p.annotations : []).filter(isObj);
  for (const [i, note] of (p.annotations as Obj[]).entries()) {
    claim('note', note, `note_${i + 1}`);
    need(note, 'time', 0, 0);
    text(note, 'text', '');
    maybe(note, ['endTime', 'x', 'y']);
  }
  if (p.markers !== undefined) {
    p.markers = (Array.isArray(p.markers) ? p.markers : []).filter((m: unknown) => isObj(m) && Number.isFinite(m.time));
  }
  return p as unknown as ProjectData;
}
