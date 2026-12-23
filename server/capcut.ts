import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Clip, ProjectData } from './types.ts';
import { MASK_PARAMS, bakeMotion, paramAt, transformAt } from '../src/utils/keyframes.ts';
import { pictureSize } from '../src/utils/mask.ts';
import { draftKeyframes, draftMask, draftTransition } from './draft-parts.ts';
import { probeHasAudio, probeMedia, renderClipProxy } from './ffmpeg.ts';
import { isMoving } from './keyframe-expr.ts';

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

function parseRgbFloat(color: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!color) return fallback;
  const hex = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const rgb = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255];
  }
  return fallback;
}

/** 静音轨上的音量关键帧不能带过去，否则一动起来就有声了 */
function muted(clip: Clip): Clip {
  return clip.keyframes?.volume ? { ...clip, keyframes: { ...clip.keyframes, volume: undefined } } : clip;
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
  const draftName = `${safeTitle}_JsonCut_${tag}`;
  const draftDir = path.join(target.rootDir, draftName);
  fs.mkdirSync(draftDir, { recursive: true });

  const { width, height, fps } = project.meta;
  let totalSec = 0;
  for (const t of project.tracks) {
    if (t.hidden) continue;
    for (const c of t.clips) {
      totalSec = Math.max(totalSec, c.start + c.duration);
    }
  }
  if (totalSec <= 0) totalSec = 1;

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

  const capTracks: unknown[] = [];
  const metaVideoFiles: unknown[] = [];
  const metaAudioFiles: unknown[] = [];
  let renderIndexCounter = 0;

  /** 带不过去、要告诉用户的 */
  const notes: string[] = [];
  const nameOf = (clip: Clip) => `「${clip.name || clip.text || clip.id}」`;
  let movingMasks = 0;
  let textAnimations = 0;
  // 画布底色只对最底下的视频轨起作用；不写就是黑的
  const bottom = project.tracks.find((t) => t.type === 'video' && !t.hidden);
  const [r, g, b] = parseRgbFloat(project.meta.background, [0, 0, 0]).map((v) => Math.round(v * 255).toString(16).padStart(2, '0'));

  // Build CapCut tracks (video -> audio -> text)
  for (const track of project.tracks) {
    if (track.hidden) continue;
    const segments: unknown[] = [];
    /** 同轨上一个片段：转场要挂在它身上 */
    let previous: { end: number; duration: number; refs: string[] } | null = null;

    for (const source of [...track.clips].sort((a, b) => a.start - b.start)) {
      const clip = bakeMotion(source);
      const speedVal = Math.max(0.25, Math.min(4, clip.speed ?? 1));
      const speedId = uid();
      materials.speeds.push({
        id: speedId,
        type: 'speed',
        mode: 0,
        speed: speedVal,
        curve_speed: null,
      });

      const extraRefs: string[] = [speedId];
      const start = transformAt(clip, 0);
      const normX = start.x / Math.max(1, width / 2);
      const normY = -start.y / Math.max(1, height / 2);
      const scaleVal = start.scale;
      const alphaVal = start.opacity;
      const volumeVal = paramAt(clip, 'volume', 0);

      if (track.type === 'video' && clip.assetId) {
        const asset = project.assets[clip.assetId];
        if (!asset) continue;
        let absSrc = path.isAbsolute(asset.src) ? asset.src : path.resolve(projectDir, asset.src);
        if (!fs.existsSync(absSrc)) continue;

        let srcStartSec = asset.type === 'image' ? 0 : Math.max(0, clip.trimStart ?? 0);
        let srcDurSec = asset.type === 'image' ? clip.duration : clip.duration * speedVal;
        let appliedSpeed = speedVal;

        // Bake ffmpegFilter into a cached proxy so AI's custom FFmpeg effects survive into CapCut!
        if (asset.type === 'video' && clip.ffmpegFilter?.trim()) {
          absSrc = await renderClipProxy({
            absSrc,
            trimStart: srcStartSec,
            duration: clip.duration,
            speed: speedVal,
            ffmpegFilter: clip.ffmpegFilter,
          });
          srcStartSec = 0;
          srcDurSec = clip.duration;
          appliedSpeed = 1;
        }

        const info = await probeMedia(absSrc);
        const matWidth = info.width || asset.width || width;
        const matHeight = info.height || asset.height || height;
        const hasAudio = asset.type === 'video' && (await probeHasAudio(absSrc));

        const fade = { in: Math.max(0, clip.fadeIn ?? 0), out: Math.max(0, clip.fadeOut ?? 0) };
        const type = clip.transitionIn?.type ?? 'none';
        const length = Math.min(clip.duration, Math.max(0, clip.transitionIn?.duration ?? 0));
        if (type !== 'none' && length > 0.01) {
          const joined = previous && Math.abs(previous.end - clip.start) <= 0.06 ? previous : null;
          const transition = joined && draftTransition(target.id, type, Math.min(length, joined.duration));
          if (type !== 'flash') fade.in = transition ? 0 : length;
          if (transition) {
            materials.transitions.push(transition);
            joined.refs.push(transition.id);
          } else if (type === 'flash') notes.push(`${nameOf(clip)}开头的白闪带不过去：前面没有紧挨着的片段`);
          else if (type === 'fadeblack') notes.push(`${nameOf(clip)}的「从黑场出现」换成了淡入`);
        }
        if (hasAudio && ((clip.fadeIn ?? 0) > 0 || (clip.fadeOut ?? 0) > 0)) {
          const id = upperUuid();
          materials.audio_fades.push({ id, type: 'audio_fade', fade_type: 0, fade_in_duration: us(clip.fadeIn ?? 0), fade_out_duration: us(clip.fadeOut ?? 0) });
          extraRefs.push(id);
        }
        if (track === bottom && (r + g + b) !== '000000') {
          const id = uid();
          materials.canvases.push({ id, type: 'canvas_color', blur: 0, color: `#${r}${g}${b}FF`.toUpperCase(), source_platform: 0 });
          extraRefs.push(id);
        }
        const mask = draftMask(clip, pictureSize({ width, height }, { width: matWidth, height: matHeight }));
        if (mask) {
          materials.masks.push(mask.old);
          materials.common_mask.push(mask.common);
          extraRefs.push(mask.id);
          if (MASK_PARAMS.some((p) => isMoving(clip, p))) movingMasks++;
        }

        const matId = uid();
        const matDurUs = us(Math.max(asset.duration || clip.duration, srcStartSec + srcDurSec));
        const matName = path.basename(absSrc);

        materials.videos.push({
          id: matId,
          type: asset.type === 'image' ? 'photo' : 'video',
          duration: matDurUs,
          path: absSrc,
          media_path: '',
          local_id: '',
          has_audio: hasAudio,
          reverse_path: '',
          intensifies_path: '',
          reverse_intensifies_path: '',
          intensifies_audio_path: '',
          cartoon_path: '',
          width: matWidth,
          height: matHeight,
          category_id: '',
          category_name: 'local',
          material_name: matName,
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

        metaVideoFiles.push({
          create_time: Math.floor(Date.now() / 1000),
          duration: matDurUs,
          extra_info: matName,
          file_Path: absSrc.replace(/\\/g, '/'),
          height: matHeight,
          id: upperUuid(),
          import_time: Math.floor(Date.now() / 1000),
          import_time_ms: Date.now() * 1000,
          metetype: asset.type === 'image' ? 'photo' : 'video',
          roughcut_time_range: { duration: -1, start: -1 },
          sub_time_range: { duration: -1, start: -1 },
          type: 0,
          width: matWidth,
        });

        segments.push({
          id: uid(),
          material_id: matId,
          source_timerange: { start: us(srcStartSec), duration: us(srcDurSec) },
          target_timerange: { start: us(clip.start), duration: us(clip.duration) },
          render_timerange: { start: 0, duration: 0 },
          desc: '',
          state: 0,
          speed: appliedSpeed,
          is_loop: false,
          is_tone_modify: false,
          reverse: false,
          intensifies_audio: false,
          cartoon: false,
          volume: track.muted ? 0 : volumeVal,
          last_nonzero_volume: volumeVal || 1,
          clip: {
            scale: { x: scaleVal, y: scaleVal },
            rotation: start.rotation,
            transform: { x: normX, y: normY },
            flip: { vertical: false, horizontal: false },
            alpha: alphaVal,
          },
          uniform_scale: { on: true, value: 1 },
          extra_material_refs: extraRefs,
          render_index: renderIndexCounter++,
          keyframe_refs: [],
          enable_lut: true,
          enable_adjust: true,
          enable_hsl: true,
          visible: true,
          group_id: '',
          common_keyframes: draftKeyframes(track.muted ? muted(clip) : clip, project.meta, 'video', fade),
          ...(mask && { enable_video_mask: true }),
          source: 'segmentsourcenormal',
        });
        previous = { end: clip.start + clip.duration, duration: clip.duration, refs: extraRefs };
      } else if (track.type === 'audio' && clip.assetId) {
        const asset = project.assets[clip.assetId];
        if (!asset) continue;
        const absSrc = path.isAbsolute(asset.src) ? asset.src : path.resolve(projectDir, asset.src);
        if (!fs.existsSync(absSrc)) continue;

        const matId = uid();
        const srcStartSec = Math.max(0, clip.trimStart ?? 0);
        const srcDurSec = clip.duration * speedVal;
        const matDurUs = us(Math.max(asset.duration || clip.duration, srcStartSec + srcDurSec));
        const matName = path.basename(absSrc);

        materials.audios.push({
          id: matId,
          type: 'extract_music',
          name: matName,
          duration: matDurUs,
          path: absSrc,
          category_name: 'local',
          wave_points: [],
          music_id: matId,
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

        metaAudioFiles.push({
          create_time: Math.floor(Date.now() / 1000),
          duration: matDurUs,
          extra_info: matName,
          file_Path: absSrc.replace(/\\/g, '/'),
          height: 0,
          id: upperUuid(),
          import_time: Math.floor(Date.now() / 1000),
          import_time_ms: Date.now() * 1000,
          metetype: 'music',
          roughcut_time_range: { duration: -1, start: -1 },
          sub_time_range: { duration: -1, start: -1 },
          type: 0,
          width: 0,
        });

        if ((clip.fadeIn && clip.fadeIn > 0) || (clip.fadeOut && clip.fadeOut > 0)) {
          const fadeId = upperUuid();
          materials.audio_fades.push({
            id: fadeId,
            type: 'audio_fade',
            fade_type: 0,
            fade_in_duration: us(clip.fadeIn ?? 0),
            fade_out_duration: us(clip.fadeOut ?? 0),
          });
          extraRefs.push(fadeId);
        }

        segments.push({
          id: uid(),
          material_id: matId,
          source_timerange: { start: us(srcStartSec), duration: us(srcDurSec) },
          target_timerange: { start: us(clip.start), duration: us(clip.duration) },
          render_timerange: { start: 0, duration: 0 },
          desc: '',
          state: 0,
          speed: speedVal,
          is_loop: false,
          is_tone_modify: false,
          reverse: false,
          intensifies_audio: false,
          cartoon: false,
          volume: track.muted ? 0 : volumeVal,
          last_nonzero_volume: volumeVal || 1,
          clip: null,
          uniform_scale: null,
          extra_material_refs: extraRefs,
          render_index: 0,
          keyframe_refs: [],
          visible: true,
          group_id: '',
          common_keyframes: draftKeyframes(track.muted ? muted(clip) : clip, project.meta, 'audio'),
          source: 'segmentsourcenormal',
        });
      } else if (track.type === 'text' && clip.text) {
        if (['in', 'out'].some((side) => (clip.animation?.[side as 'in' | 'out'] ?? 'none') !== 'none')) textAnimations++;
        const matId = uid();
        const text = clip.text;
        const textColor = parseRgbFloat(clip.style?.color, [1, 1, 1]);
        const fontSizePt = Math.max(8, Math.round(((clip.style?.fontSize ?? 42) / 42) * 14));
        const strokes =
          clip.style?.strokeWidth && clip.style.strokeWidth > 0
            ? [
                {
                  content: {
                    solid: {
                      alpha: 1,
                      color: parseRgbFloat(clip.style?.strokeColor, [0, 0, 0]),
                    },
                  },
                  width: Math.min(0.25, clip.style.strokeWidth * 0.02),
                },
              ]
            : [];

        const richContent = JSON.stringify({
          text,
          styles: [
            {
              fill: {
                alpha: 1,
                content: {
                  render_type: 'solid',
                  solid: { alpha: 1, color: textColor },
                },
              },
              range: [0, text.length],
              size: fontSizePt,
              bold: Number(clip.style?.fontWeight ?? 600) >= 600,
              italic: false,
              underline: false,
              strokes,
            },
          ],
        });

        materials.texts.push({
          id: matId,
          type: 'text',
          name: clip.name || '',
          content: richContent,
          alignment: clip.style?.align === 'left' ? 0 : clip.style?.align === 'right' ? 2 : 1,
          global_alpha: alphaVal,
          recognize_task_id: '',
          recognize_text: '',
          recognize_model: '',
          punc_model: '',
        });

        segments.push({
          id: uid(),
          material_id: matId,
          source_timerange: null,
          target_timerange: { start: us(clip.start), duration: us(clip.duration) },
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
          clip: {
            scale: { x: scaleVal, y: scaleVal },
            rotation: start.rotation,
            transform: { x: normX, y: normY },
            flip: { vertical: false, horizontal: false },
            alpha: alphaVal,
          },
          uniform_scale: { on: true, value: 1 },
          extra_material_refs: extraRefs,
          render_index: 14000 + renderIndexCounter++,
          keyframe_refs: [],
          visible: true,
          group_id: '',
          common_keyframes: draftKeyframes(clip, project.meta, 'text'),
          source: 'segmentsourcenormal',
        });
      }
    }

    if (segments.length > 0) {
      capTracks.push({
        id: uid(),
        type: track.type,
        flag: 0,
        attribute: track.muted ? 1 : 0,
        is_default_name: false,
        name: track.name,
        segments,
      });
    }
  }

  if (movingMasks) notes.push(`${movingMasks} 个会动的蒙版放成了固定的（停在片段开头的样子），动画要在 ${target.name} 里补`);
  if (textAnimations) notes.push(`${textAnimations} 条字幕的入场 / 出场动画没有带过去`);

  const draftId = upperUuid();
  const nowSec = Math.floor(Date.now() / 1000);
  const nowUs = Date.now() * 1000;
  const durationUs = us(totalSec);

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
      maintrack_adsorb: true,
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
      { type: 0, value: metaVideoFiles },
      { type: 1, value: [] },
      { type: 2, value: [] },
      { type: 3, value: [] },
      { type: 6, value: metaAudioFiles },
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

  fs.writeFileSync(path.join(draftDir, 'draft_content.json'), JSON.stringify(draftContent, null, 2), 'utf-8');
  fs.writeFileSync(path.join(draftDir, 'draft_meta_info.json'), JSON.stringify(draftMeta, null, 2), 'utf-8');

  return {
    draftPath: draftDir,
    draftName,
    targetName: target.name,
    notes,
  };
}
