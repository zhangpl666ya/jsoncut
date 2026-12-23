import type { Asset, Clip, Track } from '../types.ts';

export interface CopiedClipItem {
  trackId: string;
  trackType: Track['type'];
  clip: Clip;
}

const TRACK_TYPE_ORDER: Record<Track['type'], number> = {
  video: 0,
  text: 1,
  audio: 2,
};

function cloneClip(clip: Clip): Clip {
  return {
    ...clip,
    transform: clip.transform ? { ...clip.transform } : undefined,
    style: clip.style ? { ...clip.style } : undefined,
    animation: clip.animation ? { ...clip.animation } : undefined,
    transitionIn: clip.transitionIn ? { ...clip.transitionIn } : undefined,
    motion: clip.motion
      ? {
          ...clip.motion,
          from: clip.motion.from ? { ...clip.motion.from } : undefined,
          to: clip.motion.to ? { ...clip.motion.to } : undefined,
        }
      : undefined,
    keyframes: clip.keyframes ? structuredClone(clip.keyframes) : undefined,
    mask: clip.mask ? { ...clip.mask } : undefined,
  };
}

export function insertTrackInGroup(tracks: Track[], newTrack: Track): Track[] {
  const rank = TRACK_TYPE_ORDER[newTrack.type];
  let idx = tracks.length;
  for (let i = 0; i < tracks.length; i++) {
    if (TRACK_TYPE_ORDER[tracks[i].type] > rank) {
      idx = i;
      break;
    }
  }
  const next = [...tracks];
  next.splice(idx, 0, newTrack);
  return next;
}

/**
 * Find the nearest non-overlapping start time (>= 0) for a clip of `duration`
 * relative to `others` on the same track.
 */
export function resolveNonOverlappingStart(
  others: readonly Clip[],
  desiredStart: number,
  duration: number
): number {
  const sorted = [...others].sort((a, b) => a.start - b.start);
  const clamped = Math.max(0, Number(desiredStart.toFixed(2)));
  const end = clamped + duration;

  const overlaps = (s: number) =>
    sorted.some((o) => s < o.start + o.duration - 0.01 && s + duration > o.start + 0.01);

  if (!overlaps(clamped)) return clamped;

  const candidates: number[] = [];
  for (const o of sorted) {
    if (clamped < o.start + o.duration && end > o.start) {
      const before = Number((o.start - duration).toFixed(2));
      const after = Number((o.start + o.duration).toFixed(2));
      if (before >= 0 && !overlaps(before)) candidates.push(before);
      if (!overlaps(after)) candidates.push(after);
    }
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => Math.abs(a - clamped) - Math.abs(b - clamped));
    return candidates[0];
  }
  const maxEnd = sorted.reduce((m, o) => Math.max(m, o.start + o.duration), 0);
  return Number(maxEnd.toFixed(2));
}

/**
 * Snapshot selected clips (deep-cloned) along with their track metadata for clipboard copy.
 */
export function collectSelectedClipsForCopy(
  tracks: readonly Track[],
  selectedIds: ReadonlySet<string>
): CopiedClipItem[] {
  if (selectedIds.size === 0) return [];
  const items: CopiedClipItem[] = [];
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (selectedIds.has(clip.id)) {
        items.push({
          trackId: track.id,
          trackType: track.type,
          clip: cloneClip(clip),
        });
      }
    }
  }
  items.sort((a, b) => a.clip.start - b.clip.start);
  return items;
}

/**
 * Paste copied clips near `anchorTime` (preserving relative offsets when multiple clips are pasted)
 * using non-overlapping placement via `resolveNonOverlappingStart`.
 */
export function pasteCopiedClips(
  tracks: readonly Track[],
  copied: readonly CopiedClipItem[],
  anchorTime: number,
  generateId?: (baseId: string, index: number) => string
): { tracks: Track[]; pastedIds: string[] } {
  if (copied.length === 0) {
    return { tracks: [...tracks], pastedIds: [] };
  }

  let nextTracks: Track[] = tracks.map((t) => ({ ...t, clips: [...t.clips] }));
  const usedIds = new Set<string>();
  for (const t of nextTracks) {
    for (const c of t.clips) usedIds.add(c.id);
  }

  const ordered = [...copied].sort((a, b) => a.clip.start - b.clip.start);
  const minStart = ordered[0].clip.start;
  const baseAnchor = Math.max(0, Number(anchorTime.toFixed(2)));
  const pastedIds: string[] = [];
  const stamp = Date.now().toString(36).slice(-4);

  const trackLabelMap: Record<Track['type'], string> = {
    video: '视频轨',
    text: '字幕轨',
    audio: '音频轨',
  };

  ordered.forEach((item, index) => {
    let targetTrack =
      nextTracks.find((t) => t.id === item.trackId && t.type === item.trackType) ||
      nextTracks.find((t) => t.type === item.trackType);

    if (!targetTrack) {
      const count = nextTracks.filter((t) => t.type === item.trackType).length;
      const newTrack: Track = {
        id: `track_${item.trackType}_${stamp}_${index}`,
        type: item.trackType,
        name: `${trackLabelMap[item.trackType]} ${count + 1}`,
        clips: [],
      };
      nextTracks = insertTrackInGroup(nextTracks, newTrack);
      targetTrack = newTrack;
    }

    const offset = Math.max(0, item.clip.start - minStart);
    const desiredStart = Number((baseAnchor + offset).toFixed(2));
    const safeStart = resolveNonOverlappingStart(targetTrack.clips, desiredStart, item.clip.duration);

    let newId = generateId
      ? generateId(item.clip.id, index)
      : `${item.clip.id}_copy_${stamp}${index > 0 ? `_${index}` : ''}`;
    let dedupe = 1;
    while (usedIds.has(newId)) {
      newId = `${item.clip.id}_copy_${stamp}_${index}_${dedupe++}`;
    }
    usedIds.add(newId);

    const cloned = cloneClip(item.clip);
    const pastedClip: Clip = {
      ...cloned,
      id: newId,
      name: cloned.name
        ? cloned.name.endsWith('(副本)')
          ? cloned.name
          : `${cloned.name} (副本)`
        : undefined,
      start: safeStart,
    };

    targetTrack.clips.push(pastedClip);
    targetTrack.clips.sort((a, b) => a.start - b.start);
    pastedIds.push(newId);
  });

  return { tracks: nextTracks, pastedIds };
}

const overlaps = (clips: readonly Clip[], start: number, end: number) =>
  clips.some((c) => c.start < end - 0.02 && start < c.start + c.duration - 0.02);

/** 放一个新片段：优先指定的轨道，那里已被占用就找同类空闲轨道，都没有则新建一条 */
export function placeNewClip(tracks: readonly Track[], type: Track['type'], clip: Clip, preferTrackId?: string): Track[] {
  const end = clip.start + clip.duration;
  const free = (t: Track) => t.type === type && !t.locked && !overlaps(t.clips, clip.start, end);
  const target = tracks.find((t) => t.id === preferTrackId && free(t)) ?? tracks.find(free);
  if (target) {
    return tracks.map((t) =>
      t === target ? { ...t, clips: [...t.clips, clip].sort((a, b) => a.start - b.start) } : t
    );
  }
  const label = { video: '视频轨', text: '字幕轨', audio: '音频轨' }[type];
  const count = tracks.filter((t) => t.type === type).length;
  return insertTrackInGroup([...tracks], {
    id: `track_${type}_${Date.now().toString(36).slice(-4)}`,
    type,
    name: `${label} ${count + 1}`,
    clips: [clip],
  });
}

/** 素材第一次放上时间轴的默认时长 */
export const defaultClipDuration = (asset: Asset) => asset.duration || (asset.type === 'image' ? 4 : 5);
