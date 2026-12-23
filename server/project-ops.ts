import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  CAPTION_PRESETS,
  captionLayout,
  keepInSafeArea,
  scaleStyle,
  type CaptionPreset,
} from '../src/utils/captionPresets.ts';
import { sliceClip } from '../src/utils/clipSlice.ts';
import { hasKeyframes, KEYFRAME_PARAMS, parseKeyframes, transformKeyframes, withSpeed } from '../src/utils/keyframes.ts';
import { assertMask, defaultMask, MASK_TYPES, pictureSize, withMask } from '../src/utils/mask.ts';
import { resolveNonOverlappingStart } from '../src/utils/timeline.ts';
import { getFfmpegPath, probeDurationSeconds } from './ffmpeg.ts';
import type { Asset, Clip, ProjectData, TextAnimation, TextStyle, Track } from './types.ts';

/**
 * 工程编辑的纯函数集合：输入 ProjectData，返回新的 ProjectData（不改动入参、不写盘）。
 * CLI、MCP、HTTP 路由共用，保证三条入口行为一致。
 */

export interface OpResult {
  project: ProjectData;
  /** 本次新增或改动的片段 id */
  clipIds: string[];
  /** 一句话中文说明，直接展示给用户 */
  summary: string;
}

// ---------- 通用小工具 ----------

const r2 = (n: number): number => Math.round(n * 100) / 100 || 0;
const clipEnd = (c: Clip): number => r2(c.start + c.duration);
const TRACK_ORDER: Record<Track['type'], number> = { video: 0, text: 1, audio: 2 };
const TRACK_LABEL: Record<Track['type'], string> = { video: '视频轨', text: '字幕轨', audio: '音频轨' };
const MAIN_TRACK_NAME: Record<Track['type'], string> = { video: '主视频轨', text: '字幕轨', audio: '音频轨' };

function allClips(project: ProjectData): Clip[] {
  return project.tracks.flatMap((t) => t.clips);
}

function uniqueId(base: string, used: Iterable<string>): string {
  const set = new Set(used);
  if (!set.has(base)) return base;
  let n = 2;
  while (set.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

function slugify(text: string, fallback: string, max = 32): string {
  const slug = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\p{Script=Han}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max)
    .replace(/_+$/, '');
  return slug || fallback;
}

function findClip(project: ProjectData, clipId: string): { track: Track; clip: Clip } {
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  throw new Error(`找不到片段「${clipId}」，请先查看时间线确认片段 id。`);
}

function assertUnlocked(track: Track): void {
  if (track.locked) throw new Error(`轨道「${track.name}」已锁定，请先解锁再修改。`);
}

function sortClips(track: Track): void {
  track.clips.sort((a, b) => a.start - b.start);
}

function overlapsAny(clips: readonly Clip[], start: number, duration: number): boolean {
  return clips.some((c) => start < c.start + c.duration - 0.01 && start + duration > c.start + 0.01);
}

function assertSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width % 2 || height % 2) {
    throw new Error(`画面尺寸 ${width}x${height} 不可用：宽高必须是正偶数，例如 1920x1080。`);
  }
}

// ---------- 工程与轨道 ----------

export function createProject(opts: { title: string; width?: number; height?: number; fps?: number; background?: string }): ProjectData {
  const width = opts.width ?? 1920;
  const height = opts.height ?? 1080;
  const fps = opts.fps ?? 30;
  assertSize(width, height);
  if (!Number.isFinite(fps) || fps <= 0 || fps > 120) throw new Error(`帧率 ${fps} 不可用，请使用 1–120 之间的数，例如 30。`);
  return {
    version: '1.0',
    meta: {
      title: opts.title?.trim() || '未命名工程',
      width,
      height,
      fps,
      background: opts.background || '#000000',
    },
    assets: {},
    tracks: [
      { id: 'track_video_1', type: 'video', name: '主视频轨', clips: [] },
      { id: 'track_text_1', type: 'text', name: '字幕轨', clips: [] },
      { id: 'track_audio_1', type: 'audio', name: '音频轨', clips: [] },
    ],
    annotations: [],
  };
}

const SIZE_ALIASES: Record<string, [number, number]> = {
  '16:9': [1920, 1080],
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '4:3': [1440, 1080],
  '3:4': [1080, 1440],
  '21:9': [2560, 1080],
};

/** "1920x1080" / "16:9" / "9:16" / "1:1" / "4:5" → 宽高；无法识别时抛出可读错误 */
export function parseSize(input: string): { width: number; height: number } {
  const text = String(input ?? '').trim().replace(/：/g, ':').replace(/\s+/g, '');
  const alias = SIZE_ALIASES[text];
  if (alias) return { width: alias[0], height: alias[1] };
  const m = text.match(/^(\d+)[x×*](\d+)$/i);
  if (!m) {
    throw new Error(`无法识别画面尺寸「${input}」，请写成 1920x1080，或比例 ${Object.keys(SIZE_ALIASES).join(' / ')}。`);
  }
  const width = Number(m[1]);
  const height = Number(m[2]);
  assertSize(width, height);
  return { width, height };
}

export function projectDuration(project: ProjectData): number {
  return r2(allClips(project).reduce((max, c) => Math.max(max, c.start + c.duration), 0));
}

function addTrack(project: ProjectData, type: Track['type'], name?: string): Track {
  const ids = project.tracks.map((t) => t.id);
  let n = project.tracks.filter((t) => t.type === type).length + 1;
  while (ids.includes(`track_${type}_${n}`)) n++;
  const track: Track = {
    id: `track_${type}_${n}`,
    type,
    name: name || (project.tracks.some((t) => t.type === type) ? `${TRACK_LABEL[type]} ${n}` : MAIN_TRACK_NAME[type]),
    clips: [],
  };
  const idx = project.tracks.findIndex((t) => TRACK_ORDER[t.type] > TRACK_ORDER[type]);
  project.tracks.splice(idx < 0 ? project.tracks.length : idx, 0, track);
  return track;
}

/** 调用方传入的必须是副本：这里直接改它 */
function pickTrack(project: ProjectData, type: Track['type'], idOrName?: string): Track {
  if (idOrName) {
    const found =
      project.tracks.find((t) => t.id === idOrName) ??
      project.tracks.find((t) => t.name === idOrName && t.type === type);
    if (!found) return addTrack(project, type, idOrName);
    if (found.type !== type) {
      throw new Error(`轨道「${idOrName}」是${TRACK_LABEL[found.type]}，这里需要${TRACK_LABEL[type]}。`);
    }
    return found;
  }
  return project.tracks.find((t) => t.type === type && !t.locked) ?? addTrack(project, type);
}

/** 按类型/轨道 id/轨道名找轨道，没有则按 video→text→audio 的顺序新建 */
export function ensureTrack(project: ProjectData, type: Track['type'], idOrName?: string): { project: ProjectData; trackId: string } {
  const next = structuredClone(project);
  const track = pickTrack(next, type, idOrName);
  return { project: next, trackId: track.id };
}

// ---------- 素材 ----------

const MEDIA_EXT: Record<string, Asset['type']> = {
  '.mp4': 'video', '.mov': 'video', '.webm': 'video', '.mkv': 'video',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.aac': 'audio', '.flac': 'audio', '.ogg': 'audio',
};

function runFfmpegCapture(args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(getFfmpegPath(), args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    proc.on('error', (err) => reject(new Error(`无法启动 FFmpeg：${err.message}。请检查安装或设置 FFMPEG_PATH。`)));
    proc.on('close', (code) => resolve({ code, stderr }));
  });
}

async function probeVisualSize(filePath: string): Promise<{ width: number; height: number } | null> {
  const { stderr } = await runFfmpegCapture(['-hide_banner', '-i', filePath]);
  const m = stderr.match(/Stream #[^\n]*Video:[^\n]*?[ ,](\d{2,5})x(\d{2,5})/);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  // 手机竖拍常靠旋转元数据，显示出来的宽高是反的
  const rotated = /rotate\s*:\s*-?(90|270)\b|rotation of -?(90|270)(\.\d+)? degrees/.test(stderr);
  return rotated ? { width: height, height: width } : { width, height };
}

/** 把 at 秒及之后的片段和批注整体挪动，所有轨道保持同步 */
function shiftFrom(project: ProjectData, at: number, delta: number, except?: string): number {
  let moved = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === except || clip.start < at - 0.01) continue;
      assertUnlocked(track);
      clip.start = r2(Math.max(0, clip.start + delta));
      moved++;
    }
    sortClips(track);
  }
  for (const note of project.annotations ?? []) {
    if (note.time < at - 0.01) continue;
    note.time = r2(Math.max(0, note.time + delta));
    if (note.endTime !== undefined) note.endTime = r2(Math.max(0, note.endTime + delta));
  }
  return moved;
}

/** 在 at 处空出一段时间，之后的内容整体后移；配乐、字幕跨过这一点时保持不动 */
export function openGap(project: ProjectData, at: number, duration: number): { project: ProjectData; moved: number } {
  const next = structuredClone(project);
  for (const track of next.tracks) {
    if (track.type !== 'video') continue;
    const crossing = track.clips.find((c) => c.start < at - 0.01 && clipEnd(c) > at + 0.01);
    if (crossing) throw new Error(`片段「${crossing.id}」跨过 ${r2(at)} 秒，先在这里切开再插入。`);
  }
  return { moved: shiftFrom(next, at, duration), project: next };
}

export interface AddMediaOptions {
  /** 绝对路径；写入工程时若位于工程目录内则转成 ./ 相对路径 */
  filePath: string;
  projectDir: string;
  /** 秒；省略或 'end' = 接在同类轨道末尾 */
  at?: number | 'end';
  /** 与数字 at 连用：先把 at 之后的内容整体后移，再放进去 */
  insert?: boolean;
  duration?: number;
  trimStart?: number;
  track?: string;
  volume?: number;
  name?: string;
}

/** 只登记进素材库，不碰时间线；已存在同一文件的素材时复用 assetId */
export async function registerAsset(
  project: ProjectData,
  opts: Pick<AddMediaOptions, 'filePath' | 'projectDir'>
): Promise<{ project: ProjectData; assetId: string }> {
  const abs = path.resolve(opts.projectDir, opts.filePath);
  if (!fs.existsSync(abs)) throw new Error(`找不到素材文件：${abs}。请检查路径。`);
  const ext = path.extname(abs).toLowerCase();
  const kind = MEDIA_EXT[ext];
  if (!kind) {
    throw new Error(`不支持 ${ext || '无扩展名'} 文件，可用格式：${Object.keys(MEDIA_EXT).map((e) => e.slice(1)).join(' / ')}。`);
  }

  const next = structuredClone(project);
  let assetId = Object.keys(next.assets).find((id) => path.resolve(opts.projectDir, next.assets[id].src) === abs);
  if (!assetId) {
    const rel = path.relative(path.resolve(opts.projectDir), abs);
    const inside = rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    const asset: Asset = { type: kind, src: inside ? `./${rel.split(path.sep).join('/')}` : abs };
    if (kind !== 'image') {
      const probed = await probeDurationSeconds(abs);
      if (probed > 0) asset.duration = r2(probed);
    }
    if (kind !== 'audio') Object.assign(asset, await probeVisualSize(abs));
    assetId = uniqueId(slugify(path.basename(abs, path.extname(abs)), kind), Object.keys(next.assets));
    next.assets[assetId] = asset;
  }
  return { project: next, assetId };
}

export async function addMedia(project: ProjectData, opts: AddMediaOptions): Promise<OpResult> {
  const abs = path.resolve(opts.projectDir, opts.filePath);
  const fileName = path.basename(abs, path.extname(abs));
  const registered = await registerAsset(project, opts);
  const { assetId } = registered;
  let next = registered.project;
  const asset = next.assets[assetId];
  const slug = slugify(fileName, asset.type);

  const trimStart = r2(Math.max(0, opts.trimStart ?? 0));
  let duration: number;
  if (asset.type === 'image') {
    duration = opts.duration ?? 4;
  } else if (asset.duration) {
    const available = r2(asset.duration - trimStart);
    if (available <= 0) throw new Error(`裁剪起点 ${trimStart} 秒已超过素材时长 ${asset.duration} 秒，请调小 trimStart。`);
    duration = Math.min(opts.duration ?? available, available);
  } else if (opts.duration) {
    duration = opts.duration;
  } else {
    throw new Error(`读不出「${path.basename(abs)}」的时长，文件可能损坏。请重新导出素材，或指定时长。`);
  }
  duration = r2(duration);
  if (!(duration > 0)) throw new Error('时长必须大于 0 秒。');

  let note = '';
  if (opts.insert && typeof opts.at === 'number') {
    const gap = openGap(next, opts.at, duration);
    next = gap.project;
    if (gap.moved) note = `（后面 ${gap.moved} 个片段后移 ${duration} 秒）`;
  }

  const trackType: Track['type'] = asset.type === 'audio' ? 'audio' : 'video';
  let track = pickTrack(next, trackType, opts.track);
  assertUnlocked(track);

  let start: number;
  if (opts.at === undefined || opts.at === 'end') {
    start = r2(track.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0));
  } else {
    start = r2(Math.max(0, opts.at));
    if (overlapsAny(track.clips, start, duration)) {
      if (opts.track) {
        const wanted = start;
        start = r2(resolveNonOverlappingStart(track.clips, wanted, duration));
        note = `（${wanted} 秒处已有片段，已挪到 ${start} 秒避免重叠）`;
      } else {
        // 没指定轨道时多半是叠加画面或叠加音效，保住时间点，放到上层轨道
        const base = next.tracks.indexOf(track);
        track =
          next.tracks.find((t, i) => i > base && t.type === trackType && !t.locked && !overlapsAny(t.clips, start, duration)) ??
          addTrack(next, trackType);
        note = '（该时间已有片段，已叠放到上层轨道）';
      }
    }
  }

  const id = uniqueId(slug, allClips(next).map((c) => c.id));
  const clip: Clip = { id, name: opts.name?.trim() || fileName, assetId, start, duration };
  if (asset.type !== 'image') {
    clip.trimStart = trimStart;
    clip.volume = Math.max(0, Math.min(1.5, opts.volume ?? (asset.type === 'audio' ? 0.9 : 1)));
  }
  if (asset.type === 'audio') {
    clip.fadeIn = 0.1;
    clip.fadeOut = 0.3;
  } else {
    clip.transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  }
  track.clips.push(clip);
  sortClips(track);

  return {
    project: next,
    clipIds: [id],
    summary: `已添加「${clip.name}」到${track.name}，${start}–${clipEnd(clip)} 秒${note}。`,
  };
}

// ---------- 字幕 ----------

export { CAPTION_PRESETS, type CaptionPreset };

export interface AddTextOptions {
  text: string;
  at?: number;
  duration?: number;
  preset?: CaptionPreset;
  style?: TextStyle;
  x?: number;
  y?: number;
  animation?: TextAnimation;
  track?: string;
}

export function addText(project: ProjectData, opts: AddTextOptions): OpResult {
  const text = opts.text?.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('字幕内容为空，请给出要显示的文字。');
  const next = structuredClone(project);
  const layout = captionLayout(next.meta, text, opts.preset ?? 'clean', opts.style);
  const duration = r2(opts.duration ?? 3);
  if (!(duration > 0)) throw new Error('时长必须大于 0 秒。');

  let track = pickTrack(next, 'text', opts.track);
  assertUnlocked(track);
  const end = r2(track.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0));
  let start = r2(Math.max(0, opts.at ?? end));
  let note = '';
  if (overlapsAny(track.clips, start, duration)) {
    if (opts.track) {
      const wanted = start;
      start = r2(resolveNonOverlappingStart(track.clips, wanted, duration));
      note = `（${wanted} 秒处已有字幕，已挪到 ${start} 秒避免重叠）`;
    } else {
      // 没指定轨道时多半是想叠加显示（标题 + 字幕），保住时间点，换一条轨
      track =
        next.tracks.find((t) => t.type === 'text' && !t.locked && !overlapsAny(t.clips, start, duration)) ??
        addTrack(next, 'text');
      note = '（与已有字幕时间重叠，放到了另一条字幕轨）';
    }
  }

  const id = uniqueId(slugify(text, 'text', 16), allClips(next).map((c) => c.id));
  const clip: Clip = {
    id,
    text,
    start,
    duration,
    transform: { x: opts.x ?? 0, y: opts.y ?? layout.y, scale: 1, rotation: 0, opacity: 1 },
    style: layout.style,
  };
  if (opts.animation) clip.animation = { ...opts.animation };
  track.clips.push(clip);
  sortClips(track);

  return { project: next, clipIds: [id], summary: `已添加字幕「${text.slice(0, 20)}」，${start}–${clipEnd(clip)} 秒${note}。` };
}

interface Cue {
  start: number;
  end: number;
  text: string;
}

const TIMING = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)/;

function parseTime(value: string): number {
  return value.replace(',', '.').split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
}

function cleanCueText(line: string): string {
  return line
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

function parseCues(content: string): Cue[] {
  const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const cues: Cue[] = [];
  let timings = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TIMING);
    if (!m) continue;
    timings++;
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j].trim() && !TIMING.test(lines[j]); j++) body.push(lines[j]);
    // 缺空行时，下一条的序号会粘在本条末尾
    if (j < lines.length && TIMING.test(lines[j]) && body.length && /^\s*\d+\s*$/.test(body[body.length - 1])) body.pop();
    i = j - 1;
    const text = body.map(cleanCueText).filter(Boolean).join('\n');
    if (text) cues.push({ start: parseTime(m[1]), end: parseTime(m[2]), text });
  }
  if (!timings) {
    throw new Error('认不出字幕格式：没有找到「00:00:01,000 --> 00:00:03,000」这样的时间行。请提供 SRT 或 VTT 内容。');
  }
  return cues;
}

/** 解析 SRT / VTT 并写成字幕片段 */
export function importSubtitles(
  project: ProjectData,
  content: string,
  opts: { preset?: CaptionPreset; offset?: number; track?: string } = {}
): OpResult {
  const offset = opts.offset ?? 0;
  const sorted = parseCues(content)
    .map((c) => ({ text: c.text, start: r2(Math.max(0, c.start + offset)), end: r2(c.end + offset) }))
    .filter((c) => c.end - c.start >= 0.05)
    .sort((a, b) => a.start - b.start);

  const cues: Cue[] = [];
  for (const cue of sorted) {
    const prev = cues[cues.length - 1];
    if (prev && cue.start - prev.start < 0.05) {
      // 同一时刻的多条（双语字幕）合成一条，避免互相盖住
      prev.text += `\n${cue.text}`;
      prev.end = Math.max(prev.end, cue.end);
      continue;
    }
    if (prev && prev.end > cue.start) prev.end = cue.start;
    cues.push(cue);
  }
  if (!cues.length) throw new Error('字幕里没有可用的内容（全部为空或时间无效）。请检查文件与偏移量。');

  const next = structuredClone(project);
  const free = (t: Track) => !cues.some((c) => overlapsAny(t.clips, c.start, c.end - c.start));
  let track = opts.track
    ? pickTrack(next, 'text', opts.track)
    : next.tracks.find((t) => t.type === 'text' && !t.locked && free(t));
  let note = '';
  if (track) assertUnlocked(track);
  if (!track || !free(track)) {
    note = next.tracks.some((t) => t.type === 'text') ? '（原字幕轨时间有冲突，放到了新轨道）' : '';
    track = addTrack(next, 'text', next.tracks.some((t) => t.type === 'text') ? '导入字幕' : undefined);
  }

  const used = new Set(allClips(next).map((c) => c.id));
  const ids: string[] = [];
  let serial = 1;
  for (const cue of cues) {
    while (used.has(`sub_${serial}`)) serial++;
    const id = `sub_${serial}`;
    used.add(id);
    const layout = captionLayout(next.meta, cue.text, opts.preset ?? 'clean');
    track.clips.push({
      id,
      text: cue.text,
      start: cue.start,
      duration: r2(cue.end - cue.start),
      transform: { x: 0, y: layout.y, scale: 1, rotation: 0, opacity: 1 },
      style: layout.style,
    });
    ids.push(id);
  }
  sortClips(track);
  return { project: next, clipIds: ids, summary: `已导入 ${ids.length} 条字幕到${track.name}${note}。` };
}

function srtTime(sec: number): string {
  const ms = Math.round(Math.max(0, sec) * 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function exportSrt(project: ProjectData): string {
  return project.tracks
    .filter((t) => t.type === 'text' && !t.hidden)
    .flatMap((t) => t.clips)
    // SRT 里空行代表一条结束，正文中的空行必须去掉
    .map((c) => ({ clip: c, text: (c.text ?? '').split(/\r?\n/).filter((l) => l.trim()).join('\n') }))
    .filter((c) => c.text)
    .sort((a, b) => a.clip.start - b.clip.start)
    .map(({ clip, text }, i) => `${i + 1}\n${srtTime(clip.start)} --> ${srtTime(clipEnd(clip))}\n${text}\n`)
    .join('\n');
}

// ---------- 片段编辑 ----------

/** ripple：片段结尾变动多少，后面所有轨道的内容就跟着挪多少 */
export function updateClip(project: ProjectData, clipId: string, patch: Partial<Clip>, opts: { ripple?: boolean } = {}): OpResult {
  const next = structuredClone(project);
  const { track, clip } = findClip(next, clipId);
  assertUnlocked(track);
  if (patch.id !== undefined && patch.id !== clipId) throw new Error('片段 id 不能修改。');

  const before = { end: clipEnd(clip), duration: clip.duration, source: clip.duration * (clip.speed ?? 1) };
  // 改速度时长和关键帧一起缩放；同一次里写了 duration 或 keyframes 的，下面照写的来
  const speed = patch.speed === null ? 1 : patch.speed;
  if (speed !== undefined && speed >= 0.25 && speed <= 4 && speed !== (clip.speed ?? 1)) Object.assign(clip, withSpeed(clip, speed));
  const target = clip as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) {
      if (key === 'start' || key === 'duration' || key === 'id') throw new Error(`${key} 不能清空。`);
      delete target[key];
      if (key === 'mask' && clip.keyframes) {
        const { keyframes } = withMask(clip, undefined);
        if (keyframes) clip.keyframes = keyframes;
        else delete clip.keyframes;
      }
    } else if (key === 'keyframes') {
      if (typeof value !== 'object' || Array.isArray(value)) throw new Error('keyframes 要写成 { 参数名: 关键帧列表 }。');
      const merged = { ...clip.keyframes } as Record<string, unknown>;
      for (const [param, list] of Object.entries(value)) {
        const parsed = list == null ? [] : parseKeyframes(param, list);
        if (parsed.length) merged[param] = parsed;
        else delete merged[param];
      }
      if (Object.keys(merged).length) target[key] = merged;
      else delete target[key];
    } else if (key === 'mask') {
      if (track.type !== 'video') throw new Error('蒙版只能加在视频和图片上。');
      if (typeof value !== 'object' || Array.isArray(value)) throw new Error('mask 要写成 { type, x, y, width, height, ... }。');
      const merged = { ...clip.mask, ...value } as Record<string, unknown>;
      for (const k of Object.keys(merged)) if (merged[k] == null) delete merged[k];
      assertMask(merged);
      const picture = pictureSize(next.meta, clip.assetId ? next.assets[clip.assetId] : undefined);
      target[key] = defaultMask(merged.type, picture, merged);
    } else if ((key === 'transform' || key === 'style') && typeof value === 'object') {
      target[key] = { ...(target[key] as object | undefined), ...value };
    } else {
      target[key] = structuredClone(value);
    }
  }

  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (!finite(clip.start) || clip.start < 0) throw new Error('start 必须是不小于 0 的秒数。');
  if (!finite(clip.duration) || clip.duration < 0.05) throw new Error('duration 必须是至少 0.05 的秒数。');
  if (clip.trimStart !== undefined && (!finite(clip.trimStart) || clip.trimStart < 0)) throw new Error('trimStart 必须是不小于 0 的秒数。');
  if (clip.speed !== undefined && (!finite(clip.speed) || clip.speed < 0.25 || clip.speed > 4)) throw new Error('speed 只能在 0.25–4 之间。');
  if (clip.volume !== undefined && (!finite(clip.volume) || clip.volume < 0 || clip.volume > 1.5)) throw new Error('volume 只能在 0–1.5 之间。');
  clip.start = r2(clip.start);
  clip.duration = r2(clip.duration);

  const notes: string[] = [];
  if (patch.speed !== undefined && patch.duration === undefined && clip.duration !== before.duration) notes.push(`时长随速度变为 ${clip.duration} 秒`);
  const asset = clip.assetId ? next.assets[clip.assetId] : undefined;
  if (clip.assetId && !asset) throw new Error(`素材「${clip.assetId}」不存在。`);
  if (asset?.scene && patch.duration !== undefined) {
    // 镜头本来就是按时长渲的：改片段时长等于改镜头时长，动画会按新时长重新安排
    const trim = clip.trimStart ?? 0;
    const wanted = r2(trim + clip.duration * (clip.speed ?? 1));
    const alone = allClips(next).filter((c) => c.assetId === clip.assetId).length === 1;
    const whole = alone && trim === 0 && Math.abs(before.source - asset.scene.duration) < 0.05;
    if (wanted > asset.scene.duration + 0.01 || (whole && wanted < asset.scene.duration - 0.01)) {
      asset.scene.duration = asset.duration = wanted;
      notes.push(`代码镜头同步改为 ${wanted} 秒，会重新渲染`);
    }
  }
  if (asset && asset.type !== 'image' && asset.duration) {
    const max = r2((asset.duration - (clip.trimStart ?? 0)) / (clip.speed ?? 1));
    if (max < 0.05) throw new Error(`trimStart 已超过素材时长 ${asset.duration} 秒。`);
    if (clip.duration > max + 0.01) {
      clip.duration = max;
      notes.push(`素材长度不够，时长已收到 ${max} 秒`);
    }
  }
  const delta = r2(clipEnd(clip) - before.end);
  if (opts.ripple && delta) {
    const moved = shiftFrom(next, before.end, delta, clipId);
    if (moved) notes.push(`后面 ${moved} 个片段${delta > 0 ? '后移' : '前移'} ${Math.abs(delta)} 秒`);
  }
  const clash = track.clips.find((c) => c !== clip && overlapsAny([c], clip.start, clip.duration));
  if (clash && (patch.start !== undefined || patch.duration !== undefined || patch.speed !== undefined)) {
    notes.push(`注意：与同轨片段「${clash.id}」时间重叠`);
  }
  sortClips(track);

  return {
    project: next,
    clipIds: [clipId],
    summary: `已修改片段「${clipId}」的 ${Object.keys(patch).join('、')}${notes.length ? `（${notes.join('；')}）` : ''}。`,
  };
}

/** ripple=true 时同轨后续片段前移补上空隙 */
export function removeClips(project: ProjectData, clipIds: string[], opts: { ripple?: boolean } = {}): OpResult {
  if (!clipIds.length) throw new Error('没有指定要删除的片段 id。');
  const next = structuredClone(project);
  const ids = new Set(clipIds);
  for (const id of ids) assertUnlocked(findClip(next, id).track);

  for (const track of next.tracks) {
    const removed = track.clips.filter((c) => ids.has(c.id));
    if (!removed.length) continue;
    track.clips = track.clips.filter((c) => !ids.has(c.id));
    if (!opts.ripple) continue;
    // 只收回删掉后真正空出来的时间：仍被其他片段占着的部分不能挤
    let gaps: Array<[number, number]> = removed.map((c) => [c.start, clipEnd(c)]);
    for (const k of track.clips) {
      gaps = gaps.flatMap(([a, b]) =>
        (
          [
            [a, Math.min(b, k.start)],
            [Math.max(a, clipEnd(k)), b],
          ] as Array<[number, number]>
        ).filter(([x, y]) => y > x)
      );
    }
    const merged = mergeRanges(gaps);
    for (const c of track.clips) {
      const shift = merged.reduce((s, [a, b]) => (b <= c.start + 0.01 ? s + (b - a) : s), 0);
      c.start = r2(Math.max(0, c.start - shift));
    }
  }
  for (const note of next.annotations ?? []) {
    if (note.clipId && ids.has(note.clipId)) delete note.clipId;
  }
  return {
    project: next,
    clipIds: [...ids],
    summary: `已删除 ${ids.size} 个片段${opts.ripple ? '，后续片段已前移补位' : ''}。`,
  };
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function hasSourceTime(project: ProjectData, clip: Clip): boolean {
  const type = clip.assetId ? project.assets[clip.assetId]?.type : undefined;
  return type === 'video' || type === 'audio';
}

export function splitClip(project: ProjectData, clipId: string, time: number): OpResult {
  const next = structuredClone(project);
  const { track, clip } = findClip(next, clipId);
  assertUnlocked(track);
  const at = r2(time);
  if (!(at >= clip.start + 0.05 && at <= clipEnd(clip) - 0.05)) {
    throw new Error(`切点 ${time} 秒不在片段「${clipId}」内部（${clip.start}–${clipEnd(clip)} 秒）。`);
  }
  const local = r2(at - clip.start);
  const source = hasSourceTime(next, clip);
  const head = sliceClip(clip, 0, local, true, false, source);
  const tail = sliceClip(clip, local, clip.duration, false, true, source);
  tail.id = uniqueId(`${clipId}_2`, allClips(next).map((c) => c.id));
  track.clips.splice(track.clips.indexOf(clip), 1, head, tail);
  sortClips(track);
  for (const note of next.annotations ?? []) {
    if (note.clipId === clipId && note.time >= at) note.clipId = tail.id;
  }
  return { project: next, clipIds: [head.id, tail.id], summary: `已在 ${at} 秒处把「${clipId}」切成两段。` };
}

// ---------- 去静音 ----------

export interface SilenceOptions {
  clipId: string;
  projectDir: string;
  /** 低于该音量视为静音，默认 -35 dB */
  thresholdDb?: number;
  /** 至少静音多久才剪，默认 0.6 秒 */
  minSilence?: number;
  /** 切口两侧保留的余量，默认 0.12 秒 */
  padding?: number;
}

/** 返回相对 trimStart 的静音区间（源素材秒） */
async function detectSilence(file: string, start: number, length: number, db: number, minSec: number): Promise<Array<[number, number]>> {
  const { code, stderr } = await runFfmpegCapture([
    '-hide_banner', '-nostats',
    '-ss', start.toFixed(3),
    '-t', length.toFixed(3),
    '-i', file,
    '-vn',
    '-af', `silencedetect=noise=${db}dB:d=${minSec.toFixed(3)}`,
    '-f', 'null', '-',
  ]);
  if (!/Stream #[^\n]*Audio:/.test(stderr)) throw new Error('这个片段没有声音，无法按静音剪辑。');
  if (code !== 0) throw new Error(`分析音频失败：${stderr.trim().split('\n').pop()}`);
  const ranges: Array<[number, number]> = [];
  let open: number | null = null;
  for (const m of stderr.matchAll(/silence_(start|end): (-?[\d.]+(?:e-?\d+)?)/g)) {
    const t = Math.max(0, Math.min(length, Number(m[2])));
    if (m[1] === 'start') open = t;
    else if (open !== null) {
      ranges.push([open, t]);
      open = null;
    }
  }
  // 旧版 FFmpeg 在文件结尾的静音不会打印 silence_end
  if (open !== null) ranges.push([open, length]);
  return ranges;
}

/** 剪掉片段里的静音段并把后续内容前移（同一时刻的其他轨道保持同步前移） */
export async function removeSilence(project: ProjectData, opts: SilenceOptions): Promise<OpResult & { removedSec: number; cuts: number }> {
  const next = structuredClone(project);
  const { track, clip } = findClip(next, opts.clipId);
  assertUnlocked(track);
  const asset = clip.assetId ? next.assets[clip.assetId] : undefined;
  if (!asset || asset.type === 'image') throw new Error('只能对视频或音频片段去静音。');
  const file = path.resolve(opts.projectDir, asset.src);
  if (!fs.existsSync(file)) throw new Error(`找不到素材文件：${file}。请确认素材没有被移动。`);

  const db = opts.thresholdDb ?? -35;
  const minSilence = opts.minSilence ?? 0.6;
  const padding = Math.max(0, opts.padding ?? 0.12);
  if (!(db < 0) || !(minSilence > 0)) throw new Error('静音阈值要小于 0 dB，最短静音时长要大于 0 秒。');
  const speed = clip.speed ?? 1;
  const length = clip.duration * speed;
  const silences = await detectSilence(file, clip.trimStart ?? 0, length, db, minSilence * speed);

  // 换算成时间线上要剪掉的区间；贴着片段两端的静音不需要留余量
  const local: Array<[number, number]> = [];
  for (const [s, e] of silences) {
    const a = s / speed <= 0.05 ? 0 : r2(s / speed + padding);
    const b = e / speed >= clip.duration - 0.05 ? clip.duration : r2(e / speed - padding);
    if (b - a >= 0.1) local.push([a, b]);
  }
  const removed = r2(local.reduce((s, [a, b]) => s + (b - a), 0));
  if (!local.length) {
    return { project: structuredClone(project), clipIds: [], removedSec: 0, cuts: 0, summary: '没有发现需要剪掉的静音，工程未改动。' };
  }
  if (removed >= clip.duration - 0.1) {
    throw new Error(`整段声音都低于 ${db} dB，没有可保留的内容。请调低阈值（例如 ${db - 10}）。`);
  }

  const cuts: Array<[number, number]> = local.map(([a, b]) => [r2(clip.start + a), r2(clip.start + b)]);
  const shift = (t: number) => r2(t - cuts.reduce((s, [a, b]) => s + Math.max(0, Math.min(t, b) - a), 0));

  // 目标片段按保留区间拆开
  const keeps: Array<[number, number]> = [];
  let cursor = 0;
  for (const [a, b] of local) {
    if (a - cursor > 0.01) keeps.push([cursor, a]);
    cursor = b;
  }
  if (clip.duration - cursor > 0.01) keeps.push([cursor, clip.duration]);
  const used = new Set(allClips(next).map((c) => c.id));
  const segments = keeps.map(([a, b], i) => {
    const part = sliceClip(clip, a, b, i === 0, i === keeps.length - 1, true);
    if (i > 0) {
      part.id = uniqueId(`${clip.id}_${i + 1}`, used);
      used.add(part.id);
    }
    const abs = part.start;
    part.start = shift(abs);
    part.duration = r2(shift(clip.start + b) - part.start);
    return part;
  });

  // 其余片段（含锁定轨）跟着同一套时间映射走，否则画面、字幕、配乐会错位
  for (const t of next.tracks) {
    t.clips = t.clips.flatMap((c) => {
      if (c === clip) return segments;
      const start = shift(c.start);
      const duration = r2(shift(clipEnd(c)) - start);
      if (duration <= 0.01) return [];
      const inside = cuts.find(([a, b]) => c.start >= a && c.start < b);
      // 开头落在被剪区间里的素材，源内容也要跳过同样长度才能保持同步
      if (inside && hasSourceTime(next, c)) {
        c.trimStart = r2((c.trimStart ?? 0) + (Math.min(inside[1], clipEnd(c)) - c.start) * (c.speed ?? 1));
      }
      if (c.keyframes) c.keyframes = transformKeyframes(c, (k) => ({ ...k, t: shift(c.start + k.t) - start })).keyframes;
      c.start = start;
      c.duration = duration;
      return [c];
    });
    sortClips(t);
  }

  const alive = new Set(allClips(next).map((c) => c.id));
  for (const note of next.annotations ?? []) {
    note.time = shift(note.time);
    if (note.endTime !== undefined) note.endTime = shift(note.endTime);
    if (note.clipId === clip.id) {
      note.clipId = [...segments].reverse().find((s) => s.start <= note.time + 0.01)?.id ?? clip.id;
    } else if (note.clipId && !alive.has(note.clipId)) {
      delete note.clipId;
    }
  }
  if (next.markers) {
    // 落在剪掉部分里的节拍点已经没有对应声音
    next.markers = next.markers
      .filter((m) => !cuts.some(([a, b]) => m.time > a && m.time < b))
      .map((m) => ({ ...m, time: shift(m.time) }));
  }

  return {
    project: next,
    clipIds: segments.map((s) => s.id),
    removedSec: removed,
    cuts: cuts.length,
    summary: `已剪掉 ${cuts.length} 处静音，共 ${removed} 秒，其他轨道已同步前移。`,
  };
}

// ---------- 改画幅 ----------

/** 改画幅：mode=fill 裁切铺满，fit 完整保留；字幕按比例缩放并留在安全区内 */
export function reframe(project: ProjectData, size: { width: number; height: number }, mode: 'fill' | 'fit' = 'fill'): OpResult {
  assertSize(size.width, size.height);
  const next = structuredClone(project);
  const { width: oldW, height: oldH } = project.meta;
  const { width: W, height: H } = size;
  if (W === oldW && H === oldH && mode === 'fit') {
    return { project: next, clipIds: [], summary: `画幅已经是 ${W}x${H}，未改动。` };
  }
  next.meta.width = W;
  next.meta.height = H;
  for (const asset of Object.values(next.assets)) {
    // 横竖两个工程常放在同一目录，产物分开放，否则会互相覆盖
    if (asset.scene) asset.src = asset.src.replace(/(\.jsoncut\/scenes\/.+?)(_\d+x\d+)?\.mp4$/, `$1_${W}x${H}.mp4`);
  }
  const kx = W / oldW;
  const ky = H / oldH;
  const textScale = Math.min(W, H) / Math.min(oldW, oldH);
  const changed: string[] = [];

  // scale=1 是「完整放进画布」，铺满需要再放大的倍数
  const fillFactor = (aw: number, ah: number, cw: number, ch: number) =>
    Math.max(cw / aw, ch / ah) / Math.min(cw / aw, ch / ah);

  // 铺满之外用户额外放大的部分要保留；取整带来的零头不算，否则来回改画幅会越放越大
  const extraZoom = (z: number) => (z > 1.001 ? z : 1);

  for (const track of next.tracks) {
    for (const clip of track.clips) {
      if (track.type === 'audio') continue;
      const t = { x: 0, y: 0, scale: 1, ...clip.transform };
      if (track.type === 'video') {
        const asset = clip.assetId ? next.assets[clip.assetId] : undefined;
        // 没写死尺寸的代码镜头会按新画幅重新渲染
        const rerenders = asset?.scene && !asset.scene.width && !asset.scene.height;
        const known = !rerenders && asset?.width && asset.height;
        const oldFill = known ? fillFactor(asset.width!, asset.height!, oldW, oldH) : 1;
        const newFill = known ? fillFactor(asset.width!, asset.height!, W, H) : rerenders ? 1 : fillFactor(oldW, oldH, W, H);
        // 缩得比画面小的是画中画，保持相对大小；铺底画面才按新画幅重新适配
        const isMain = t.scale >= 0.95;
        const scale = !isMain
          ? t.scale
          : mode === 'fit'
            ? 1
            : Math.ceil(newFill * extraZoom(t.scale / oldFill) * 10000) / 10000;
        const ratio = scale / t.scale;
        for (const point of [clip.motion?.from, clip.motion?.to]) {
          if (!point) continue;
          if (point.scale !== undefined) point.scale = Math.round(point.scale * ratio * 10000) / 10000;
          if (point.x !== undefined) point.x = Math.round(point.x * kx);
          if (point.y !== undefined) point.y = Math.round(point.y * ky);
        }
        clip.transform = { ...t, x: Math.round(t.x * kx), y: Math.round(t.y * ky), scale };
        // 蒙版跟着画面自己的大小变
        const source = known ? asset : { width: oldW, height: oldH };
        const shrunk = rerenders ? null : pictureSize(size, source!).width / pictureSize({ width: oldW, height: oldH }, source!).width;
        const mx = shrunk ?? kx;
        const my = shrunk ?? ky;
        const both = Math.min(mx, my);
        if (clip.mask) {
          const factor = { x: mx, y: my, width: mx, height: my, feather: both, radius: both };
          for (const key of Object.keys(factor) as Array<keyof typeof factor>) {
            const v = clip.mask[key];
            if (v !== undefined) clip.mask[key] = Math.round(v * factor[key] * 10) / 10;
          }
        }
        if (clip.keyframes) {
          const factor: Partial<Record<string, number>> = {
            x: kx, y: ky, scale: ratio, maskX: mx, maskY: my, maskWidth: mx, maskHeight: my, maskFeather: both,
          };
          clip.keyframes = transformKeyframes(clip, (k, param) => ({ ...k, v: k.v * (factor[param] ?? 1) })).keyframes;
        }
      } else {
        const style = scaleStyle(clip.style ?? {}, textScale);
        const pos = keepInSafeArea(size, clip.text ?? '', style, t.x * kx, t.y * ky, t.scale);
        clip.style = style;
        clip.transform = { ...t, ...pos };
        if (clip.keyframes) {
          // 字幕整体平移到安全区的那段距离，关键帧也要跟着走
          const move: Partial<Record<string, (v: number) => number>> = {
            x: (v) => v * kx + (pos.x - t.x * kx),
            y: (v) => v * ky + (pos.y - t.y * ky),
          };
          clip.keyframes = transformKeyframes(clip, (k, param) => ({ ...k, v: move[param]?.(k.v) ?? k.v })).keyframes;
        }
      }
      changed.push(clip.id);
    }
  }
  for (const note of next.annotations ?? []) {
    if (note.x !== undefined) note.x = Math.round(note.x * kx);
    if (note.y !== undefined) note.y = Math.round(note.y * ky);
  }
  return {
    project: next,
    clipIds: changed,
    summary: `画幅已从 ${oldW}x${oldH} 改为 ${W}x${H}（${mode === 'fill' ? '裁切铺满' : '完整保留'}），调整了 ${changed.length} 个片段。`,
  };
}

// ---------- 给 AI 看的时间线 ----------

const MAX_LINES = 60;

function describeClip(project: ProjectData, clip: Clip): string {
  const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
  const label =
    clip.text !== undefined
      ? `“${clip.text.replace(/\s*\n\s*/g, ' / ').slice(0, 60)}${clip.text.length > 60 ? '…' : ''}”`
      : (clip.name ?? clip.assetId ?? '');
  const attrs: string[] = [];
  if (clip.assetId) {
    if (!asset) attrs.push(`素材缺失=${clip.assetId}`);
    else if (asset.scene) attrs.push(`镜头=${asset.scene.src}`, `asset=${clip.assetId}`);
    else attrs.push(`${asset.type}=${asset.src.split(/[\\/]/).pop()}`);
  }
  if (clip.trimStart) attrs.push(`trim=${clip.trimStart}`);
  if (clip.speed && clip.speed !== 1) attrs.push(`speed=${clip.speed}`);
  if (clip.volume !== undefined && clip.volume !== 1) attrs.push(`vol=${clip.volume}`);
  if (clip.fadeIn) attrs.push(`fadeIn=${clip.fadeIn}`);
  if (clip.fadeOut) attrs.push(`fadeOut=${clip.fadeOut}`);
  const t = clip.transform;
  if (t) {
    if (t.x || t.y) attrs.push(`pos=${t.x},${t.y}`);
    if (t.scale !== undefined && t.scale !== 1) attrs.push(`scale=${t.scale}`);
    if (t.rotation) attrs.push(`rot=${t.rotation}`);
    if (t.opacity !== undefined && t.opacity !== 1) attrs.push(`opacity=${t.opacity}`);
  }
  if (clip.text !== undefined && clip.style?.fontSize) attrs.push(`字号=${clip.style.fontSize}`);
  if (clip.transitionIn && clip.transitionIn.type !== 'none') attrs.push(`转场=${clip.transitionIn.type}`);
  if (clip.animation) attrs.push(`动画=${clip.animation.in ?? 'none'}/${clip.animation.out ?? 'none'}`);
  if (clip.motion) attrs.push('运镜');
  if (hasKeyframes(clip)) attrs.push(`关键帧=${KEYFRAME_PARAMS.filter((p) => clip.keyframes?.[p]?.length).map((p) => `${p}×${clip.keyframes![p]!.length}`).join(',')}`);
  if (clip.mask) attrs.push(`蒙版=${MASK_TYPES.find((m) => m.value === clip.mask!.type)?.label ?? clip.mask.type}`);
  if (clip.ffmpegFilter) attrs.push('滤镜');
  return `  ${clip.id}  ${clip.start.toFixed(2)}-${clipEnd(clip).toFixed(2)}  ${label}  ${attrs.join(' ')}`.trimEnd();
}

/** 给 AI 看的紧凑时间线文本（省 token）：每轨一段，每片段一行 */
export function describeProject(project: ProjectData, projectPath: string): string {
  const { title, width, height, fps } = project.meta;
  const lines = [`《${title}》 ${width}x${height} ${fps}fps 总时长 ${projectDuration(project)}s  ${projectPath}`];
  for (const track of project.tracks) {
    const flags = [track.locked && '锁定', track.muted && '静音', track.hidden && '隐藏'].filter(Boolean).join(' ');
    lines.push(`[${track.type}] ${track.name} (${track.id}) ${track.clips.length} 段${flags ? ` ${flags}` : ''}`);
    const clips = [...track.clips].sort((a, b) => a.start - b.start);
    if (clips.length <= MAX_LINES) {
      lines.push(...clips.map((c) => describeClip(project, c)));
    } else {
      const head = clips.slice(0, 30);
      const tail = clips.slice(-20);
      const middle = clips.slice(30, -20);
      lines.push(
        ...head.map((c) => describeClip(project, c)),
        `  … 省略 ${middle.length} 个片段（${middle[0].start}-${clipEnd(middle[middle.length - 1])}s）`,
        ...tail.map((c) => describeClip(project, c))
      );
    }
  }
  const notes = (project.annotations ?? []).filter((n) => !n.resolved);
  if (notes.length) {
    lines.push(`未处理批注 ${notes.length} 条（改完后 jsoncut notes done <id|all>）：`);
    for (const n of notes) {
      const where = [n.clipId && `片段=${n.clipId}`, n.x !== undefined && `位置=${n.x},${n.y}`].filter(Boolean).join(' ');
      lines.push(`  ${n.id}  ${n.time}${n.endTime !== undefined ? `-${n.endTime}` : ''}s  ${n.text.replace(/\s*\n\s*/g, ' ')}  ${where}`.trimEnd());
    }
  }
  return lines.join('\n');
}
