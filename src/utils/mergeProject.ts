/**
 * 三方合并：base 是上次和磁盘一致时的工程，mine 是界面上还没存的改动，theirs 是别处（AI、命令行）刚写的。
 * 各改各的都留下；同一个字段两边都改了，以界面为准，因为那是用户刚动手做的。
 * 片段、轨道、批注按 id 对应；没有 id 的列表（关键帧、标记）当成一个整体。
 */
import type { Clip, ProjectData, Track } from '../types.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => sameValue(a[k], b[k]));
}

type WithId = { id: string };
const hasIds = (v: unknown): v is WithId[] => Array.isArray(v) && v.length > 0 && v.every((o) => isObj(o) && typeof o.id === 'string');

function merge<T>(base: T | undefined, mine: T | undefined, theirs: T | undefined): T | undefined {
  if (sameValue(mine, base)) return theirs;
  if (sameValue(theirs, base) || sameValue(theirs, mine)) return mine;
  if (isObj(mine) && isObj(theirs)) {
    const from = (isObj(base) ? base : {}) as Obj;
    const out: Obj = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge(from[key], mine[key], theirs[key]);
      if (value !== undefined) out[key] = value;
    }
    return out as T;
  }
  if (hasIds(mine) && hasIds(theirs)) return mergeList((base ?? []) as unknown as WithId[], mine, theirs) as unknown as T;
  return mine;
}

/** 一项还在不在：界面删掉的就是删了；别处删掉的，界面没动过才算 */
const survives = (b: unknown, m: unknown, t: unknown) => !(b && !m) && !(b && !t && sameValue(b, m));

/** 两边的顺序：谁动过听谁的，对方新加的插在它原来的邻居后面 */
function mergeOrder(base: string[], mine: string[], theirs: string[]): string[] {
  const common = (a: string[], b: string[]) => a.filter((id) => b.includes(id));
  const [lead, other] = sameValue(common(theirs, base), common(base, theirs)) ? [mine, theirs] : [theirs, mine];
  const out = [...lead];
  other.forEach((id, i) => {
    if (!out.includes(id)) out.splice(i ? out.indexOf(other[i - 1]) + 1 : 0, 0, id);
  });
  return out;
}

const ids = (list: readonly WithId[]) => list.map((o) => o.id);

function mergeList<T extends WithId>(base: T[], mine: T[], theirs: T[]): T[] {
  const find = (list: T[], id: string) => list.find((o) => o.id === id);
  return mergeOrder(ids(base), ids(mine), ids(theirs)).flatMap((id) => {
    const [b, m, t] = [find(base, id), find(mine, id), find(theirs, id)];
    return survives(b, m, t) ? [merge(b, m, t)!] : [];
  });
}

type Placed = { track: string; clip: Clip };

/** 片段可能被一边挪到别的轨道、另一边改了内容，所以先不分轨道地合并，再放回各自的轨道 */
function mergeTracks(base: Track[], mine: Track[], theirs: Track[]): Track[] {
  const where = (tracks: Track[]) => new Map(tracks.flatMap((track) => track.clips.map((clip): [string, Placed] => [clip.id, { track: track.id, clip }])));
  const [inBase, inMine, inTheirs] = [where(base), where(mine), where(theirs)];
  const placed = new Map<string, Placed>();
  for (const id of new Set([...inTheirs.keys(), ...inMine.keys()])) {
    const [b, m, t] = [inBase.get(id), inMine.get(id), inTheirs.get(id)];
    if (!survives(b, m, t)) continue;
    const track = m && m.track !== b?.track ? m.track : (t ?? m)!.track;
    placed.set(id, { track, clip: merge(b?.clip, m?.clip, t?.clip)! });
  }

  const find = (tracks: Track[], id: string) => tracks.find((t) => t.id === id);
  const shell = (track: Track | undefined) => track && { ...track, clips: [] };
  return mergeOrder(ids(base), ids(mine), ids(theirs)).flatMap((id) => {
    const [b, m, t] = [find(base, id), find(mine, id), find(theirs, id)];
    const here = [...placed].filter(([, p]) => p.track === id).map(([clipId]) => clipId);
    // 轨道被一边删了，但另一边刚往里放了东西：轨道留着，别让新内容跟着消失
    if (!here.length && !survives(shell(b), shell(m), shell(t))) return [];
    const order = mergeOrder(ids(b?.clips ?? []), ids(m?.clips ?? []), ids(t?.clips ?? [])).filter((clipId) => here.includes(clipId));
    const rest = here.filter((clipId) => !order.includes(clipId));
    const track = merge(shell(b), shell(m), shell(t)) ?? shell(m ?? t)!;
    return [{ ...track, clips: [...order, ...rest].map((clipId) => placed.get(clipId)!.clip) }];
  });
}

/** 界面没有未保存的改动时原样返回 theirs，别处没有改动时原样返回 mine */
export function mergeProject(base: ProjectData, mine: ProjectData, theirs: ProjectData): ProjectData {
  if (mine === base || sameValue(mine, base)) return theirs;
  if (sameValue(theirs, base)) return mine;
  const { tracks: a, ...restBase } = base;
  const { tracks: b, ...restMine } = mine;
  const { tracks: c, ...restTheirs } = theirs;
  const rest = merge<Omit<ProjectData, 'tracks'>>(restBase, restMine, restTheirs)!;
  const tracks = mergeTracks(a, b, c);
  // 字段顺序照磁盘上的来，免得每次合并都让整个文件变样
  return Object.fromEntries(
    [...new Set([...Object.keys(theirs), ...Object.keys(rest)])].flatMap((key) =>
      key === 'tracks' ? [[key, tracks]] : key in rest ? [[key, (rest as Obj)[key]]] : []
    )
  ) as unknown as ProjectData;
}
