import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Clip, ProjectData, Track } from './types.ts';
import { fadesOf, pictureFadesOf, type Fades } from '../src/utils/fades.ts';
import { bakeMotion, paramAt, transformAt } from '../src/utils/keyframes.ts';
import { pictureSize } from '../src/utils/mask.ts';
import { draftDissolve, draftKeyframes, draftMask, draftMaskKeyframes, nativeAudioFade } from './draft-parts.ts';
import { parseColor } from './color.ts';
import { draftTexts } from './draft-text.ts';
import { probeHasAudio, probeMedia, renderClipProxy } from './ffmpeg.ts';

export interface CapCutTarget {
  id: 'capcut' | 'jianying';
  name: string;
  rootDir: string;
  exists: boolean;
}

export function detectCapCutTargets(): CapCutTarget[] {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates: Array<CapCutTarget & { exePath: string }> = [
    {
      id: 'capcut',
      name: 'CapCut',
      rootDir: path.join(localAppData, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft'),
      exePath: path.join(localAppData, 'CapCut', 'Apps', 'CapCut.exe'),
      exists: false,
    },
    {
      id: 'jianying',
      name: '剪映专业版',
      rootDir: path.join(localAppData, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft'),
      exePath: path.join(localAppData, 'JianyingPro', 'Apps', 'JianyingPro.exe'),
      exists: false,
    },
  ];
  return candidates
    .map(({ exePath, ...rest }) => ({
      ...rest,
      exists: fs.existsSync(rest.rootDir) && fs.existsSync(exePath),
    }))
    .filter((t) => t.exists);
}

const us = (sec: number) => Math.max(0, Math.round(sec * 1_000_000));
const uid = () => crypto.randomUUID().replace(/-/g, '').toLowerCase();
const upperUuid = () => crypto.randomUUID().toUpperCase();

/** 没有声音的片段：音量关键帧和淡入淡出不能带过去，否则一动起来就有声了 */
function muted(clip: Clip): Clip {
  return { ...clip, fadeIn: 0, fadeOut: 0, ...(clip.keyframes?.volume && { keyframes: { ...clip.keyframes, volume: undefined } }) };
}

type Rgb = readonly [number, number, number];

function crc32(data: Buffer): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

/** 一张纯色 PNG。白闪、黑场和画布底色在草稿里都是普通的图片片段，用户能接着改 */
export function solidPng(width: number, height: number, [r, g, b]: Rgb): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  // 每行开头一个 0，表示这一行没有做预测
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([r, g, b]))]);
  const pixels = zlib.deflateSync(Buffer.alloc(row.length * height, row));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

interface Segment {
  target_timerange: { start: number; duration: number };
  source_timerange: { start: number; duration: number } | null;
  extra_material_refs: string[];
  [key: string]: unknown;
}

const endOf = ({ target_timerange: t }: Segment) => t.start + t.duration;

/**
 * 剪映的一条轨道上片段不能重叠。JsonCut 的一条轨道摊成从下到上的几层，按画的先后顺序放：
 * 压在别的片段上面的，放到它们的上一层。平常只有一层。
 */
class Lanes {
  readonly list: Segment[][] = [];

  /** [start, end) 这一段能放的最低一层 */
  levelFor(start: number, end: number): number {
    const busy = this.list.map((lane) => lane.some((s) => s.target_timerange.start < end && endOf(s) > start));
    return busy.lastIndexOf(true) + 1;
  }

  add(level: number, segment: Segment) {
    (this.list[level] ??= []).push(segment);
  }
}

/** 一层里没有片段的时段（微秒） */
function gapsIn(lane: readonly Segment[], total: number): Array<{ start: number; end: number }> {
  const gaps: Array<{ start: number; end: number }> = [];
  let at = 0;
  for (const segment of [...lane].sort((a, b) => a.target_timerange.start - b.target_timerange.start)) {
    if (segment.target_timerange.start > at) gaps.push({ start: at, end: segment.target_timerange.start });
    at = Math.max(at, endOf(segment));
  }
  if (at < total) gaps.push({ start: at, end: total });
  return gaps;
}

/** 已经放好的片段，和它所在的层 */
interface Placed {
  clip: Clip;
  segment: Segment;
  level: number;
}

/** 前后两个片段差这么多以内算紧挨着，与成片渲染的判断相同 */
const TOUCHING = 0.06;

/** 每次导出都新建文件夹，绝不写进已有的草稿 */
function createDraftDir(rootDir: string, name: string): { draftName: string; draftDir: string } {
  fs.mkdirSync(rootDir, { recursive: true });
  for (let n = 1; ; n++) {
    const draftName = n === 1 ? name : `${name}_${n}`;
    const draftDir = path.join(rootDir, draftName);
    try {
      fs.mkdirSync(draftDir);
      return { draftName, draftDir };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

export async function exportProjectToCapCutDraft(
  project: ProjectData,
  projectDir: string,
  targetId: 'capcut' | 'jianying'
): Promise<{ draftPath: string; draftName: string; targetName: string; notes: string[] }> {
  const targets = detectCapCutTargets();
  const target = targets.find((t) => t.id === targetId && t.exists) || targets.find((t) => t.exists);
  if (!target) {
    throw new Error('未检测到本机 CapCut 或剪映专业版草稿目录，请先至少打开过一次 CapCut / 剪映。');
  }

  const safeTitle = (project.meta.title || 'JsonCut').replace(/[\\/:*?"<>|]/g, '_').trim() || 'JsonCut';
  const now = new Date();
  const tag = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  const { draftName, draftDir } = createDraftDir(target.rootDir, `${safeTitle}_JsonCut_${tag}`);
  try {
    const { notes, ...files } = await buildDraft(project, projectDir, target, draftName, draftDir);
    fs.writeFileSync(path.join(draftDir, 'draft_content.json'), JSON.stringify(files.content, null, 2), 'utf-8');
    fs.writeFileSync(path.join(draftDir, 'draft_meta_info.json'), JSON.stringify(files.meta, null, 2), 'utf-8');
    return { draftPath: draftDir, draftName, targetName: target.name, notes };
  } catch (err) {
    // 刚建的空壳留着，会在剪映里显示成一个打不开的草稿
    fs.rmSync(draftDir, { recursive: true, force: true });
    throw err;
  }
}

async function buildDraft(project: ProjectData, projectDir: string, target: CapCutTarget, draftName: string, draftDir: string) {
  const { width, height, fps } = project.meta;
  const visible = project.tracks.filter((t) => !t.hidden);
  const totalSec = Math.max(0, ...visible.flatMap((t) => t.clips.map((c) => c.start + c.duration))) || 1;
  const totalUs = us(totalSec);

  const materials: Record<string, unknown[]> = {
    flowers: [],
    videos: [],
    tail_leaders: [],
    audios: [],
    images: [],
    texts: [],
    effects: [],
    stickers: [],
    canvases: [],
    transitions: [],
    audio_effects: [],
    audio_fades: [],
    beats: [],
    material_animations: [],
    placeholders: [],
    placeholder_infos: [],
    speeds: [],
    common_mask: [],
    masks: [],
    chromas: [],
    text_templates: [],
    realtime_denoises: [],
    audio_pannings: [],
    audio_pitch_shifts: [],
    video_trackings: [],
    hsl: [],
    drafts: [],
    color_curves: [],
    hsl_curves: [],
    primary_color_wheels: [],
    log_color_wheels: [],
    video_effects: [],
    audio_balances: [],
    handwrites: [],
    manual_deformations: [],
    manual_beautys: [],
    plugin_effects: [],
    sound_channel_mappings: [],
    green_screens: [],
    shapes: [],
    material_colors: [],
    digital_humans: [],
    digital_human_model_dressing: [],
    smart_crops: [],
    ai_translates: [],
    audio_track_indexes: [],
    loudnesses: [],
    vocal_beautifys: [],
    vocal_separations: [],
    smart_relights: [],
    time_marks: [],
    multi_language_refs: [],
    video_shadows: [],
    video_strokes: [],
    video_radius: [],
  };

  /** 带不过去或者有出入、要告诉用户的 */
  const notes = new Set<string>();
  const nameOf = (clip: Clip) => `「${clip.name || clip.text || clip.id}」`;

  /** 草稿素材库里列出的文件，同一个只列一次 */
  const files = { video: new Map<string, unknown>(), audio: new Map<string, unknown>() };
  const listFile = (kind: 'video' | 'audio', file: string, name: string, metetype: string, duration: number, size: { width: number; height: number }) => {
    if (files[kind].has(file)) return;
    files[kind].set(file, {
      create_time: Math.floor(Date.now() / 1000),
      duration,
      extra_info: name,
      file_Path: file.replace(/\\/g, '/'),
      height: size.height,
      id: upperUuid(),
      import_time: Math.floor(Date.now() / 1000),
      import_time_ms: Date.now() * 1000,
      metetype,
      roughcut_time_range: { duration: -1, start: -1 },
      sub_time_range: { duration: -1, start: -1 },
      type: 0,
      width: size.width,
    });
  };

  /** 片段在时间轴上的起止。终点按「起点 + 时长」整体取整，紧挨着的片段才不会差 1 微秒 */
  const rangeOf = (clip: Clip) => ({ start: us(clip.start), duration: us(clip.start + clip.duration) - us(clip.start) });
  const speedRef = (speed: number) => {
    const id = uid();
    materials.speeds.push({ id, type: 'speed', mode: 0, speed, curve_speed: null });
    return id;
  };
  const audioFadeRefs = (clip: Clip) => {
    const fades = fadesOf(clip);
    if ((!fades.in && !fades.out) || !nativeAudioFade(clip, 'audio')) return [];
    const id = upperUuid();
    materials.audio_fades.push({ id, type: 'audio_fade', fade_type: 0, fade_in_duration: us(fades.in), fade_out_duration: us(fades.out) });
    return [id];
  };

  /** 三种轨道的片段共有的字段。render_index 排好层次后再填 */
  const segmentOf = (clip: Clip, materialId: string, refs: string[], rest: Pick<Segment, 'source_timerange'> & Record<string, unknown>): Segment => ({
    id: uid(),
    material_id: materialId,
    target_timerange: rangeOf(clip),
    render_timerange: { start: 0, duration: 0 },
    desc: '',
    state: 0,
    speed: 1,
    is_loop: false,
    is_tone_modify: false,
    reverse: false,
    intensifies_audio: false,
    cartoon: false,
    volume: 1,
    last_nonzero_volume: 1,
    extra_material_refs: refs,
    render_index: 0,
    keyframe_refs: [],
    visible: true,
    group_id: '',
    source: 'segmentsourcenormal',
    ...rest,
  });
  /** 片段开头那一刻的位置、缩放、旋转；shift 是工程像素 */
  const placement = (clip: Clip, alpha: number, shift = { x: 0, y: 0 }) => {
    const at = transformAt(clip, 0);
    return {
      clip: {
        scale: { x: at.scale, y: at.scale },
        rotation: at.rotation,
        transform: { x: (at.x + shift.x) / Math.max(1, width / 2), y: -(at.y + shift.y) / Math.max(1, height / 2) + 0 },
        flip: { vertical: false, horizontal: false },
        alpha,
      },
      uniform_scale: { on: true, value: 1 },
    };
  };

  interface Media {
    path: string;
    name: string;
    kind: 'photo' | 'video';
    width: number;
    height: number;
    hasAudio: boolean;
    /** 整个素材的长度（秒） */
    duration: number;
  }

  /** 视频轨上的一个片段。clip 已经过 bakeMotion */
  const videoSegment = (clip: Clip, media: Media, use: { sourceStart: number; speed: number; fade: Fades; quiet: boolean }): Segment => {
    const { sourceStart, speed, fade, quiet } = use;
    const sourceDuration = clip.duration * speed;
    const refs = [speedRef(speed)];

    const picture = pictureSize({ width, height }, media);
    const mask = draftMask(clip, picture, target.id);
    if (mask) {
      materials.masks.push(mask.old);
      materials.common_mask.push(mask.common);
      refs.push(mask.id);
      if (mask.rough) notes.add(`${nameOf(clip)}的蒙版羽化和 JsonCut 有出入：${target.name} 的羽化跟着蒙版的宽高走，横竖两边不一样宽`);
    }

    const materialId = uid();
    // 图片没有长度，写成剪映自己用的 3 小时，拉长时不受限制
    const materialDuration = media.kind === 'photo' ? 10_800_000_000 : us(Math.max(media.duration, sourceStart + sourceDuration));
    materials.videos.push({
      id: materialId,
      type: media.kind,
      duration: materialDuration,
      path: media.path,
      media_path: '',
      local_id: '',
      has_audio: media.hasAudio,
      reverse_path: '',
      intensifies_path: '',
      reverse_intensifies_path: '',
      intensifies_audio_path: '',
      cartoon_path: '',
      width: media.width,
      height: media.height,
      category_id: '',
      category_name: 'local',
      material_name: media.name,
      crop: {
        lower_left_x: 0,
        lower_left_y: 1,
        lower_right_x: 1,
        lower_right_y: 1,
        upper_left_x: 0,
        upper_left_y: 0,
        upper_right_x: 1,
        upper_right_y: 0,
      },
      crop_ratio: 'free',
      crop_scale: 1,
    });
    listFile('video', media.path, media.name, media.kind, materialDuration, media);

    const volume = paramAt(clip, 'volume', 0);
    const timing = { sourceStart, speed };
    return segmentOf(clip, materialId, refs, {
      source_timerange: { start: us(sourceStart), duration: us(sourceDuration) },
      speed,
      volume: quiet ? 0 : volume,
      last_nonzero_volume: volume || 1,
      ...placement(clip, transformAt(clip, 0).opacity),
      enable_lut: true,
      enable_adjust: true,
      enable_hsl: true,
      ...(mask && { enable_video_mask: true }),
      common_keyframes: [...draftKeyframes(quiet || !media.hasAudio ? muted(clip) : clip, project.meta, 'video', fade, timing), ...draftMaskKeyframes(clip, picture, fps, timing)],
    });
  };

  const solids = new Map<string, Media>();
  /** 一张纯色图片，存在草稿自己的文件夹里 */
  const solid = (name: string, color: Rgb, size: { width: number; height: number }): Media => {
    const file = `jsoncut-${Buffer.from(color).toString('hex')}-${size.width}x${size.height}.png`;
    const known = solids.get(file + name);
    if (known) return known;
    const folder = path.join(draftDir, 'Resources', 'jsoncut');
    fs.mkdirSync(folder, { recursive: true });
    const media: Media = { path: path.join(folder, file), name, kind: 'photo', ...size, hasAudio: false, duration: 0 };
    fs.writeFileSync(media.path, solidPng(size.width, size.height, color));
    solids.set(file + name, media);
    return media;
  };
  /** 从不透明渐渐消失的纯色片段。like 给出它要跟着走的位置、大小、蒙版和动画 */
  const fadingSolid = (media: Media, start: number, duration: number, like: Partial<Clip> = {}) =>
    videoSegment(muted({ ...like, id: uid(), name: media.name, start, duration }), media, {
      sourceStart: 0,
      speed: 1,
      fade: { in: 0, out: duration },
      quiet: true,
    });

  // 没写底色时成片渲染用白的，这里保持一致
  const background = parseColor(project.meta.background);
  if (!background && project.meta.background) notes.add(`认不出画布底色「${project.meta.background}」，换成了白色`);
  const { r, g, b } = background ?? { r: 1, g: 1, b: 1 };
  const paper: Rgb = [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  const blackPaper = paper.every((v) => v === 0);
  // 画布底色只对主轨（最底下的视频轨）起作用；不写就是黑的
  const bottom = visible.find((t) => t.type === 'video');
  const captions = await draftTexts(
    visible.filter((t) => t.type === 'text').flatMap((t) => t.clips),
    project.meta,
    { appName: target.name }
  );
  captions.notes.forEach((n) => notes.add(n));

  /** 从下到上；第一条视频轨是主轨 */
  const layers: Array<{ track: Track; lanes: Lanes }> = [];
  for (const track of visible) {
    const lanes = new Lanes();
    layers.push({ track, lanes });
    /** 同轨上一个片段：转场要挂在它身上 */
    let previous: Placed | undefined;

    for (const source of [...track.clips].sort((a, b) => a.start - b.start)) {
      if (!(source.duration > 0)) continue;
      const clip = bakeMotion(source);
      const { start, duration } = rangeOf(clip);

      if (track.type === 'text') {
        const caption = captions.texts.get(source);
        if (!caption) continue;
        const id = uid();
        // 两边的定位点不同，偏移要跟着片段缩放、旋转
        const at = transformAt(clip, 0);
        const turn = (at.rotation * Math.PI) / 180;
        const shift = {
          x: at.scale * (caption.shiftX * Math.cos(turn) - caption.shiftY * Math.sin(turn)),
          y: at.scale * (caption.shiftX * Math.sin(turn) + caption.shiftY * Math.cos(turn)),
        };
        // 字幕的不透明度只认素材的 global_alpha，clip.alpha 不起作用；有不透明度关键帧时以关键帧为准，global_alpha 写 1，
        // 免得有的版本把两个乘起来，淡入的字幕就一直看不见
        const frames = draftKeyframes(clip, project.meta, 'text', undefined, undefined, shift);
        const fading = frames.some((k) => k.property_type === 'KFTypeGlobalAlpha');
        materials.texts.push({ id, ...caption.material, ...(fading && { global_alpha: 1 }) });
        const segment = segmentOf(clip, id, [speedRef(1)], { source_timerange: null, ...placement(clip, 1, shift), common_keyframes: frames });
        lanes.add(lanes.levelFor(start, start + duration), segment);
        continue;
      }

      const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
      const original = asset?.src ? path.resolve(projectDir, asset.src) : '';
      if (!asset || !original || !fs.existsSync(original)) {
        notes.add(`${nameOf(clip)}的素材文件找不到，没有带过去`);
        continue;
      }
      const askedSpeed = Math.max(0.25, Math.min(4, clip.speed ?? 1));

      if (track.type === 'audio') {
        const sourceStart = Math.max(0, clip.trimStart ?? 0);
        const sourceDuration = clip.duration * askedSpeed;
        const id = uid();
        const name = path.basename(original);
        const materialDuration = us(Math.max(asset.duration || 0, sourceStart + sourceDuration));
        materials.audios.push({
          id,
          type: 'extract_music',
          name,
          duration: materialDuration,
          path: original,
          category_name: 'local',
          wave_points: [],
          music_id: id,
          app_id: 0,
          text_id: '',
          tone_type: '',
          source_platform: 0,
          video_id: '',
          effect_id: '',
          resource_id: '',
          third_resource_id: '',
          category_id: '',
        });
        listFile('audio', original, name, 'music', materialDuration, { width: 0, height: 0 });
        const volume = paramAt(clip, 'volume', 0);
        const segment = segmentOf(clip, id, [speedRef(askedSpeed), ...audioFadeRefs(clip)], {
          source_timerange: { start: us(sourceStart), duration: us(sourceDuration) },
          speed: askedSpeed,
          volume: track.muted ? 0 : volume,
          last_nonzero_volume: volume || 1,
          clip: null,
          uniform_scale: null,
          common_keyframes: draftKeyframes(track.muted ? muted(clip) : clip, project.meta, 'audio', undefined, { sourceStart, speed: askedSpeed }),
        });
        lanes.add(lanes.levelFor(start, start + duration), segment);
        continue;
      }

      // 图片和动图没有入点和速度，成片渲染时也不看这两项
      const still = asset.type === 'image';
      let file = original;
      let use = { sourceStart: still ? 0 : Math.max(0, clip.trimStart ?? 0), speed: still ? 1 : askedSpeed };
      if (clip.ffmpegFilter?.trim()) {
        if (still) notes.add(`${nameOf(clip)}的自定义滤镜没有带过去：图片只能带原图`);
        else {
          // 自定义滤镜剪映里没有，先渲染进画面；裁剪和变速也一起做完了
          file = await renderClipProxy({ absSrc: original, trimStart: use.sourceStart, duration: clip.duration, speed: use.speed, ffmpegFilter: clip.ffmpegFilter });
          use = { sourceStart: 0, speed: 1 };
        }
      }
      const info = await probeMedia(file);
      const media: Media = {
        path: file,
        name: path.basename(original),
        kind: still ? 'photo' : 'video',
        width: info.width || asset.width || width,
        height: info.height || asset.height || height,
        hasAudio: !still && (await probeHasAudio(file)),
        duration: info.duration || asset.duration || 0,
      };

      // 紧挨着的前一个片段，差几帧以内时把它的结尾对齐到这里
      const touching: Placed | undefined = previous && Math.abs(previous.clip.start + previous.clip.duration - clip.start) <= TOUCHING ? previous : undefined;
      const type = clip.transitionIn?.type ?? 'none';
      const length = Math.min(clip.duration, Math.max(0, clip.transitionIn?.duration ?? 0));
      const switching = type !== 'none' && length > 0.01;
      if (touching && start > touching.segment.target_timerange.start) {
        const drift = start - endOf(touching.segment);
        if (drift <= 1000 || (switching && type === 'dissolve')) {
          touching.segment.target_timerange.duration += drift;
          const speed = touching.segment.speed as number;
          if (touching.segment.source_timerange) touching.segment.source_timerange.duration += Math.round(drift * speed);
        }
      }

      const level = lanes.levelFor(start, start + duration);
      const onPaper = track === bottom && level === 0;
      const fade = pictureFadesOf(clip);
      /** 盖在这个片段上面、渐渐消失的纯色片段 */
      let cover: Segment | null = null;
      if (switching) {
        if (type === 'flash') cover = fadingSolid(solid('白闪', [255, 255, 255], { width, height }), clip.start, length);
        else {
          if (type === 'dissolve' && touching && touching.level === level) {
            // 剪映的转场最长到较短那个片段的一半，超出的它自己也会截掉
            const longest = Math.min(clip.duration, touching.clip.duration) / 2;
            const transition = draftDissolve(target.id, Math.min(length, longest));
            if (length > longest + 1 / fps) notes.add(`${nameOf(clip)}开头的叠化缩短到了 ${longest.toFixed(2)} 秒：${target.name} 的转场不能超过片段的一半`);
            materials.transitions.push(transition);
            touching.segment.extra_material_refs.push(transition.id);
            notes.add(`叠化在 ${target.name} 里以剪接点为中心，会比 JsonCut 早半个转场的时间开始`);
          } else if (type === 'dissolve' || (onPaper && blackPaper)) {
            // 前面没有可叠的，或者下面本来就是黑的：从透明渐渐出现
            fade.in = length;
          } else cover = fadingSolid(solid('黑场', [0, 0, 0], { width: media.width, height: media.height }), clip.start, length, clip);
        }
      }

      const segment = videoSegment(clip, media, { ...use, fade, quiet: !!track.muted });
      if (onPaper && !blackPaper) {
        const id = uid();
        const color = `#${Buffer.from(paper).toString('hex')}FF`.toUpperCase();
        materials.canvases.push({ id, type: 'canvas_color', blur: 0, color, source_platform: 0 });
        segment.extra_material_refs.push(id);
      }
      lanes.add(level, segment);
      if (cover) lanes.add(lanes.levelFor(cover.target_timerange.start, endOf(cover)), cover);
      previous = { clip, segment, level };
    }
  }

  // 主轨上的空隙：剪映默认会把后面的片段往前吸，还只有黑底
  const main = layers.find(({ track }) => track === bottom)?.lanes ?? new Lanes();
  if (!bottom && !blackPaper) layers.unshift({ track: { id: '', type: 'video', name: '画布底色', clips: [] }, lanes: main });
  const gaps = gapsIn(main.list[0] ?? [], totalUs);
  let adsorb = true;
  if (!blackPaper) {
    const media = gaps.length ? solid('画布底色', paper, { width, height }) : null;
    for (const gap of gaps) {
      const clip: Clip = { id: uid(), start: gap.start / 1e6, duration: (gap.end - gap.start) / 1e6 };
      main.add(0, videoSegment(clip, media!, { sourceStart: 0, speed: 1, fade: { in: 0, out: 0 }, quiet: true }));
    }
    main.list[0]?.sort((a, b) => a.target_timerange.start - b.target_timerange.start);
  } else if (gaps.some((gap) => gap.end < totalUs || !main.list[0]?.length)) {
    adsorb = false;
  }

  const order = { video: 0, text: 1, audio: 2 };
  const capTracks = layers
    .filter(({ lanes }) => lanes.list.length > 0)
    .sort((a, b) => order[a.track.type] - order[b.track.type])
    .flatMap(({ track, lanes }) => lanes.list.map((segments, level) => ({ track, segments, level })))
    .map(({ track, segments, level }, index) => {
      const overlay = track.type === 'video' && index > 0;
      const renderIndex = track.type === 'text' ? 14000 + index : overlay ? index : 0;
      return {
        id: uid(),
        type: track.type,
        flag: overlay ? 2 : 0,
        attribute: track.muted ? 1 : 0,
        is_default_name: false,
        name: level ? `${track.name} ${level + 1}` : track.name,
        segments: segments.map((s) => ({ ...s, render_index: renderIndex, track_render_index: index })),
      };
    });

  const draftId = upperUuid();
  const nowSec = Math.floor(Date.now() / 1000);
  const nowUs = Date.now() * 1000;
  const durationUs = totalUs;

  const draftContent = {
    id: draftId,
    version: 360000,
    new_version: '159.0.0',
    name: draftName,
    duration: durationUs,
    create_time: nowSec,
    update_time: nowSec,
    fps: Number(fps),
    is_drop_frame_timecode: false,
    color_space: 0,
    config: {
      adjust_max_index: 1,
      attachment_info: [],
      combination_max_index: 1,
      export_range: null,
      extract_audio_last_index: 1,
      lyrics_recognition_id: '',
      lyrics_sync: true,
      lyrics_taskinfo: [],
      maintrack_adsorb: adsorb,
      material_save_mode: 0,
      multi_language_current: 'none',
      multi_language_list: [],
      multi_language_main: 'none',
      multi_language_mode: 'none',
      original_sound_last_index: 1,
      record_audio_last_index: 1,
      sticker_max_index: 1,
      subtitle_keywords_config: null,
      subtitle_recognition_id: '',
      subtitle_sync: true,
      subtitle_taskinfo: [],
      system_font_list: [],
      use_float_render: false,
      video_mute: false,
      zoom_info_params: null,
    },
    canvas_config: {
      ratio: 'original',
      width,
      height,
      background: null,
    },
    tracks: capTracks,
    group_container: null,
    materials,
    keyframes: {
      adjusts: [],
      audios: [],
      effects: [],
      filters: [],
      handwrites: [],
      stickers: [],
      texts: [],
      videos: [],
    },
    keyframe_graph_list: [],
    platform: {
      app_id: 359289,
      app_source: 'cc',
      app_version: '8.0.0',
      os: 'windows',
    },
    last_modified_platform: {
      app_id: 359289,
      app_source: 'cc',
      app_version: '8.0.0',
      os: 'windows',
    },
    mutable_config: null,
    cover: null,
    retouch_cover: null,
    extra_info: null,
    relationships: [],
    render_index_track_mode_on: false,
    free_render_index_mode_on: false,
    static_cover_image_path: '',
    source: 'default',
    time_marks: null,
    path: '',
    lyrics_effects: [],
    uneven_animation_template_info: { composition: '', content: '', order: '', sub_template_info_list: [] },
    draft_type: 'video',
  };

  const draftMeta = {
    cloud_draft_cover: false,
    cloud_draft_sync: false,
    draft_cover: '',
    draft_fold_path: draftDir.replace(/\\/g, '/'),
    draft_id: draftId,
    draft_is_ai_packaging_used: false,
    draft_is_invisible: false,
    draft_materials: [
      { type: 0, value: [...files.video.values()] },
      { type: 1, value: [] },
      { type: 2, value: [] },
      { type: 3, value: [] },
      { type: 6, value: [...files.audio.values()] },
      { type: 7, value: [] },
      { type: 8, value: [] },
    ],
    draft_materials_copied_info: [],
    draft_name: draftName,
    draft_need_rename_folder: false,
    draft_new_version: '159.0.0',
    draft_removable_storage_device: '',
    draft_root_path: target.rootDir.replace(/\\/g, '/'),
    draft_segment_extra_info: [],
    draft_timeline_materials_size_: 0,
    draft_type: '',
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_draft_removed: 0,
    tm_duration: durationUs,
  };

  return { content: draftContent, meta: draftMeta, notes: [...notes] };
}
