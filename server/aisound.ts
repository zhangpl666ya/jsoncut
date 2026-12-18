import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Clip, JsonSoundItem, ProjectData, TimelineMarker, Track } from './types.ts';
import { probeDurationSeconds } from './ffmpeg.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolve JsonSound.exe via JSONSOUND_EXE / JSONSOUND_DIR env vars or sibling directory auto-detection.
 */
export function resolveJsonSoundExe(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): string | null {
  const candidates: string[] = [];

  const exeEnv = env.JSONSOUND_EXE?.trim();
  if (exeEnv) {
    candidates.push(exeEnv);
    candidates.push(path.join(exeEnv, 'JsonSound.exe'));
    candidates.push(path.join(exeEnv, '程序', 'JsonSound.exe'));
  }

  for (const dirEnv of [env.JSONSOUND_DIR?.trim(), env.JSONSOUND_HOME?.trim()]) {
    if (!dirEnv) continue;
    candidates.push(path.join(dirEnv, '程序', 'JsonSound.exe'));
    candidates.push(path.join(dirEnv, 'JsonSound.exe'));
  }

  // Sibling auto-detection works for both server/*.ts and dist-server/index.mjs
  const repoSibling = path.resolve(__dirname, '..', '..', 'JsonSound');
  candidates.push(path.join(repoSibling, '程序', 'JsonSound.exe'));
  candidates.push(path.join(repoSibling, 'JsonSound.exe'));

  const cwdSibling = path.resolve(cwd, '..', 'JsonSound');
  candidates.push(path.join(cwdSibling, '程序', 'JsonSound.exe'));
  candidates.push(path.join(cwdSibling, 'JsonSound.exe'));

  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return path.resolve(c);
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return null;
}

/**
 * Launch JsonSound.exe via single-instance CLI (`JsonSound.exe "<absPath>"`).
 */
export function openInJsonSound(
  targetPath: string,
  projectDir: string
): { exePath: string; targetPath: string } {
  const trimmed = targetPath.trim();
  if (!trimmed) {
    throw new Error('缺少目标文件路径 (path)');
  }
  const absTarget = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(projectDir, trimmed);
  if (!fs.existsSync(absTarget)) {
    throw new Error(`找不到目标编曲或谱面文件: ${absTarget}`);
  }

  const exePath = resolveJsonSoundExe();
  if (!exePath) {
    throw new Error(
      '未找到 JsonSound.exe，请将 JsonSound 放在同级目录或设置环境变量 JSONSOUND_EXE'
    );
  }

  const child = spawn(exePath, [absTarget], {
    detached: true,
    windowsHide: false,
    stdio: 'ignore',
  });
  child.unref();

  return { exePath, targetPath: absTarget };
}

interface RawRecentEntry {
  路径: string;
  时?: number;
  说?: string;
  认?: string | null;
}

function getJsonSoundDataDirs(): string[] {
  const localAppData = process.env.LOCALAPPDATA || '';
  return [
    path.join(localAppData, 'JsonSound'),
    path.join(localAppData, '听音改片'),
  ];
}

function readRecentList(kind: '听音' | '编曲'): RawRecentEntry[] {
  const seen = new Set<string>();
  const merged: RawRecentEntry[] = [];

  for (const dir of getJsonSoundDataDirs()) {
    const file = path.join(dir, `${kind}.最近.json`);
    if (!fs.existsSync(file)) continue;
    try {
      const raw = fs.readFileSync(file, 'utf-8');
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) continue;
      for (const entry of arr as RawRecentEntry[]) {
        if (!entry?.路径) continue;
        const key = entry.路径.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(entry);
      }
    } catch {
      // ignore malformed history file
    }
  }

  merged.sort((a, b) => (b.时 || 0) - (a.时 || 0));
  return merged;
}

function resolveArrangementAudio(jsonPath: string): string | null {
  const dir = path.dirname(jsonPath);
  const outDir = path.join(dir, '出');
  if (!fs.existsSync(outDir)) return null;

  const resultJson = path.join(outDir, '结果.json');
  if (fs.existsSync(resultJson)) {
    try {
      const res = JSON.parse(fs.readFileSync(resultJson, 'utf-8'));
      const steps = res?.['步'];
      if (steps) {
        for (const k of ['5', '4', '3', '2']) {
          if (typeof steps[k] === 'string') {
            const candidate = path.resolve(outDir, steps[k]);
            if (fs.existsSync(candidate)) return candidate;
          }
        }
      }
    } catch {
      // fallback to direct filenames
    }
  }

  for (const name of ['成品.wav', '成品.mp3', '4_点缀.wav', '3_排段落.wav', '2_旋律.wav']) {
    const candidate = path.join(outDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveListeningFiles(sourcePath: string): { audioPath: string | null; sheetPath: string | null } {
  const lower = sourcePath.toLowerCase();
  if (lower.endsWith('.谱.json')) {
    const sheetPath = fs.existsSync(sourcePath) ? sourcePath : null;
    const base = sourcePath.slice(0, -'.谱.json'.length);
    for (const ext of ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']) {
      if (fs.existsSync(base + ext)) {
        return { audioPath: base + ext, sheetPath };
      }
    }
    return { audioPath: null, sheetPath };
  }

  const audioPath = fs.existsSync(sourcePath) ? sourcePath : null;
  const parsed = path.parse(sourcePath);
  const siblingSheet = path.join(parsed.dir, `${parsed.name}.谱.json`);
  const sheetPath = fs.existsSync(siblingSheet) ? siblingSheet : null;
  return { audioPath, sheetPath };
}

export function resolveArrangementScoreForAudio(audioAbsPath: string): string | null {
  try {
    const dir = path.dirname(audioAbsPath);
    const parent = path.dirname(dir);
    // Pattern 1: <scoreDir>/出/成品.wav -> <scoreDir>/编曲.json
    if (path.basename(dir) === '出') {
      const candidate = path.join(parent, '编曲.json');
      if (fs.existsSync(candidate)) return candidate;
    }
    // Pattern 2: <scoreDir>/成品.wav -> <scoreDir>/编曲.json
    const sibling = path.join(dir, '编曲.json');
    if (fs.existsSync(sibling)) return sibling;
  } catch {
    // ignore
  }
  return null;
}

export function listJsonSoundItems(): JsonSoundItem[] {
  const items: JsonSoundItem[] = [];

  for (const entry of readRecentList('编曲')) {
    const audioPath = resolveArrangementAudio(entry.路径);
    const parentName = path.basename(path.dirname(entry.路径)) || path.basename(entry.路径, '.json');
    const scoreExists = fs.existsSync(entry.路径);
    items.push({
      kind: '编曲',
      name: parentName,
      sourcePath: entry.路径,
      audioPath,
      sheetPath: scoreExists ? entry.路径 : null,
      summary: entry.说 || 'JsonSound 编曲工程',
      timestamp: entry.时 || 0,
      exists: Boolean(audioPath && fs.existsSync(audioPath)),
      hasMarkers: scoreExists,
    });
  }

  for (const entry of readRecentList('听音')) {
    const { audioPath, sheetPath } = resolveListeningFiles(entry.路径);
    const name = path.basename(entry.路径, path.extname(entry.路径)).replace(/\.谱$/, '');
    items.push({
      kind: '听音',
      name,
      sourcePath: entry.路径,
      audioPath,
      sheetPath,
      summary: entry.说 || 'JsonSound 听音音频',
      timestamp: entry.时 || 0,
      exists: Boolean(audioPath && fs.existsSync(audioPath)),
      hasMarkers: Boolean(sheetPath),
    });
  }

  return items;
}

const sheetCache = new Map<string, { mtimeMs: number; markers: TimelineMarker[] }>();

function extractMarkersFromArrangementJson(score: Record<string, unknown>): TimelineMarker[] {
  const bpm = Number(score['速度'] ?? 120);
  if (!Number.isFinite(bpm) || bpm <= 0) return [];
  const beatsPerBar = Math.max(1, Number(score['每小节拍'] ?? 4) || 4);
  const leadIn = Math.max(0, Number(score['开头空'] ?? 0) || 0);
  const beatSec = 60 / bpm;
  const barSec = beatSec * beatsPerBar;

  const sectionsRaw = Array.isArray(score['段落'])
    ? (score['段落'] as Array<Record<string, unknown>>)
    : score['循环'] && typeof score['循环'] === 'object'
      ? [
          {
            名: '循环',
            小节: Number((score['循环'] as Record<string, unknown>)['小节'] ?? 4) || 4,
          },
        ]
      : [];

  if (sectionsRaw.length === 0) return [];

  const totalBars = sectionsRaw.reduce((acc, s) => acc + Math.max(1, Number(s['小节'] ?? 1) || 1), 0);
  const includeSubBeats = totalBars <= 48;
  const markers: TimelineMarker[] = [];

  let barCursor = 0;
  for (const sec of sectionsRaw) {
    const nBars = Math.max(1, Number(sec['小节'] ?? 1) || 1);
    const secName = typeof sec['名'] === 'string' && sec['名'].trim() ? sec['名'].trim() : `段落 ${barCursor + 1}`;

    for (let bi = 0; bi < nBars; bi++) {
      const barNum = barCursor + bi + 1;
      const barTime = Number((leadIn + (barCursor + bi) * barSec).toFixed(3));
      if (bi === 0) {
        markers.push({
          time: barTime,
          label: `${secName} (${barNum}.1)`,
          strength: 9,
          source: 'JsonSound',
          kind: 'section',
        });
      } else {
        markers.push({
          time: barTime,
          label: `第${barNum}小节 (${barNum}.1)`,
          strength: 6,
          source: 'JsonSound',
          kind: 'downbeat',
        });
      }

      if (includeSubBeats) {
        for (let k = 1; k < beatsPerBar; k++) {
          const bt = Number((barTime + k * beatSec).toFixed(3));
          markers.push({
            time: bt,
            label: `${barNum}.${k + 1}`,
            strength: 3,
            source: 'JsonSound',
            kind: 'beat',
          });
        }
      }
    }
    barCursor += nBars;
  }

  return markers;
}

export function extractMarkersFromSheet(sheetPath: string | null): TimelineMarker[] {
  if (!sheetPath || !fs.existsSync(sheetPath)) return [];
  try {
    const stat = fs.statSync(sheetPath);
    const cached = sheetCache.get(sheetPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.markers;
    }

    const sheet = JSON.parse(fs.readFileSync(sheetPath, 'utf-8'));

    // Support direct JsonSound 编曲.json (bars, beats & section names — zero manual export needed!)
    if (sheet && typeof sheet === 'object' && ('速度' in sheet || '段落' in sheet || '层' in sheet) && !('重点' in sheet)) {
      const arrMarkers = extractMarkersFromArrangementJson(sheet as Record<string, unknown>);
      sheetCache.set(sheetPath, { mtimeMs: stat.mtimeMs, markers: arrMarkers });
      return arrMarkers;
    }

    const markers: TimelineMarker[] = [];

    if (Array.isArray(sheet['重点'])) {
      for (const h of sheet['重点']) {
        const sec = Number(h['秒']);
        const strength = Number(h['该多大'] ?? h['抢'] ?? 0);
        if (!Number.isFinite(sec) || strength < 3.5) continue;
        markers.push({
          time: Number(sec.toFixed(2)),
          label: h['位置'] ? `${h['位置']} ${h['谁'] || ''}`.trim() : '重音',
          strength: Number(strength.toFixed(1)),
          source: 'JsonSound',
          kind: 'hit',
        });
      }
    }

    if (markers.length === 0 && Array.isArray(sheet['小节'])) {
      for (const bar of sheet['小节']) {
        const sec = Number(bar['起']);
        if (!Number.isFinite(sec)) continue;
        markers.push({
          time: Number(sec.toFixed(2)),
          label: `第${bar['号'] ?? ''}小节`,
          strength: 6,
          source: 'JsonSound',
          kind: 'downbeat',
        });
      }
    }

    markers.sort((a, b) => a.time - b.time);
    const filtered: TimelineMarker[] = [];
    for (const m of markers) {
      if (filtered.length === 0 || m.time - filtered[filtered.length - 1].time >= 0.12) {
        filtered.push(m);
      }
    }
    sheetCache.set(sheetPath, { mtimeMs: stat.mtimeMs, markers: filtered });
    return filtered;
  } catch {
    return [];
  }
}

function hasOverlap(track: Track, start: number, duration: number): boolean {
  const end = start + duration;
  return track.clips.some((c) => c.start < end - 0.02 && start < c.start + c.duration - 0.02);
}

const TRACK_TYPE_ORDER: Record<Track['type'], number> = {
  video: 0,
  text: 1,
  audio: 2,
};

function insertTrackInGroup(tracks: Track[], newTrack: Track): Track[] {
  const targetRank = TRACK_TYPE_ORDER[newTrack.type];
  let insertIdx = tracks.length;
  for (let i = 0; i < tracks.length; i++) {
    if (TRACK_TYPE_ORDER[tracks[i].type] > targetRank) {
      insertIdx = i;
      break;
    }
  }
  const next = [...tracks];
  next.splice(insertIdx, 0, newTrack);
  return next;
}

let uniqueIdCounter = 0;

function nextIdSuffix(): string {
  uniqueIdCounter = (uniqueIdCounter + 1) % 1296;
  return `${Date.now().toString(36).slice(-4)}${uniqueIdCounter.toString(36).padStart(2, '0')}`;
}

/**
 * Find a compatible track without time overlap; if all overlap, create a new dedicated track in its type group.
 */
function placeClipWithoutOverlap(
  tracks: Track[],
  type: Track['type'],
  clip: Clip,
  preferredNamePrefix: string
): Track[] {
  const nextTracks = tracks.map((t) => ({ ...t, clips: [...t.clips] }));

  // Prefer an existing track of the same type that has zero overlap in this interval
  const freeTrack = nextTracks.find(
    (t) => t.type === type && !hasOverlap(t, clip.start, clip.duration)
  );
  if (freeTrack) {
    freeTrack.clips.push(clip);
    freeTrack.clips.sort((a, b) => a.start - b.start);
    return nextTracks;
  }

  // Otherwise create a brand new track grouped with same type (video -> text -> audio)
  const existingCount = nextTracks.filter((t) => t.type === type).length;
  const newTrack: Track = {
    id: `track_${type}_${nextIdSuffix()}`,
    type,
    name: `${preferredNamePrefix} ${existingCount + 1}`,
    clips: [clip],
  };
  return insertTrackInGroup(nextTracks, newTrack);
}

export async function importJsonSoundIntoProject(
  project: ProjectData,
  opts: {
    sourcePath?: string;
    audioPath?: string | null;
    sheetPath?: string | null;
    name?: string;
    start?: number;
    includeMarkers?: boolean;
  }
): Promise<{ project: ProjectData; clipId: string; markerCount: number; duration: number }> {
  let audioPath = opts.audioPath || null;
  let sheetPath = opts.sheetPath || null;
  let scorePath: string | null = null;

  if (opts.sourcePath && opts.sourcePath.toLowerCase().endsWith('编曲.json')) {
    scorePath = opts.sourcePath;
    if (!audioPath) audioPath = resolveArrangementAudio(opts.sourcePath);
    if (!sheetPath) sheetPath = opts.sourcePath;
  } else if (!audioPath && opts.sourcePath) {
    const resolved = resolveListeningFiles(opts.sourcePath);
    audioPath = resolved.audioPath;
    sheetPath = sheetPath || resolved.sheetPath;
  }

  if (audioPath && !scorePath) {
    scorePath = resolveArrangementScoreForAudio(audioPath);
    if (scorePath && !sheetPath) sheetPath = scorePath;
  }

  if (!audioPath || !fs.existsSync(audioPath)) {
    throw new Error('未找到对应的音频文件，请确认 JsonSound 已完成渲染或原音频仍在原路径。');
  }

  const probedDuration = await probeDurationSeconds(audioPath);
  const duration = probedDuration > 0 ? probedDuration : 15;
  const baseName = opts.name?.trim() || path.basename(audioPath, path.extname(audioPath));

  const suffix = nextIdSuffix();
  const assetId = `jsonsound_${suffix}`;
  const clipId = `clip_jsonsound_${suffix}`;
  const start = Math.max(0, Number((opts.start ?? 0).toFixed(2)));

  const attachedSheet = opts.includeMarkers !== false && sheetPath && fs.existsSync(sheetPath) ? sheetPath : undefined;
  const attachedScore = scorePath && fs.existsSync(scorePath) ? scorePath : undefined;
  const markerCount = attachedSheet ? extractMarkersFromSheet(attachedSheet).length : 0;

  const nextAssets = {
    ...project.assets,
    [assetId]: {
      type: 'audio' as const,
      src: audioPath,
      duration,
      ...(attachedSheet ? { sheetSrc: attachedSheet } : {}),
      ...(attachedScore ? { scoreSrc: attachedScore } : {}),
    },
  };

  const newClip: Clip = {
    id: clipId,
    name: `[JsonSound] ${baseName}`,
    assetId,
    start,
    duration,
    trimStart: 0,
    volume: 0.85,
    fadeIn: 0.2,
    fadeOut: 0.5,
  };

  const nextTracks = placeClipWithoutOverlap(project.tracks, 'audio', newClip, 'JsonSound 轨');

  const nextProject: ProjectData = {
    ...project,
    assets: nextAssets,
    tracks: nextTracks,
  };

  return { project: nextProject, clipId, markerCount, duration };
}

export async function importLocalMediaIntoProject(
  project: ProjectData,
  opts: { filePath: string; start?: number }
): Promise<{ project: ProjectData; clipId: string; kind: 'video' | 'image' | 'audio' }> {
  const absPath = path.resolve(opts.filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`找不到本地素材: ${absPath}`);
  }

  const ext = path.extname(absPath).toLowerCase();
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  const isAudio = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'].includes(ext);
  const isVideo = ['.mp4', '.mov', '.webm', '.mkv'].includes(ext);

  if (!isImage && !isAudio && !isVideo) {
    throw new Error(`暂不支持该素材格式: ${ext}`);
  }

  const kind: 'video' | 'image' | 'audio' = isImage ? 'image' : isAudio ? 'audio' : 'video';
  const duration = isImage ? 4 : (await probeDurationSeconds(absPath)) || 5;
  const baseName = path.basename(absPath, ext);
  const suffix = nextIdSuffix();
  const assetId = `${kind}_${suffix}`;
  const clipId = `clip_${suffix}`;
  const start = Math.max(0, Number((opts.start ?? 0).toFixed(2)));

  const nextAssets = {
    ...project.assets,
    [assetId]: {
      type: kind,
      src: absPath,
      duration,
    },
  };

  const newClip: Clip =
    kind === 'audio'
      ? {
          id: clipId,
          name: baseName,
          assetId,
          start,
          duration,
          trimStart: 0,
          volume: 0.9,
          fadeIn: 0.1,
          fadeOut: 0.3,
        }
      : {
          id: clipId,
          name: baseName,
          assetId,
          start,
          duration,
          trimStart: 0,
          volume: kind === 'video' ? 1 : undefined,
          transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
        };

  const trackType: Track['type'] = kind === 'audio' ? 'audio' : 'video';
  const nextTracks = placeClipWithoutOverlap(
    project.tracks,
    trackType,
    newClip,
    trackType === 'audio' ? '音轨' : '视频轨'
  );

  return {
    project: {
      ...project,
      assets: nextAssets,
      tracks: nextTracks,
    },
    clipId,
    kind,
  };
}
