import fs from 'node:fs';
import path from 'node:path';
import {
  CAPTION_PRESETS,
  addMedia,
  addText,
  exportSrt,
  importSubtitles,
  parseSize,
  reframe as reframeProject,
  removeClips,
  removeSilence,
  splitClip,
  updateClip,
} from '../../server/project-ops.ts';
import type { CaptionPreset, OpResult } from '../../server/project-ops.ts';
import { writeFileAtomic } from '../../server/paths.ts';
import { KEYFRAME_PARAMS, parseKeyframes } from '../../src/utils/keyframes.ts';
import type { Annotation, Clip, ProjectData, TextAnimationType } from '../../src/types.ts';
import { samePath } from '../client.ts';
import { loadCurrent, saveProject } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command, Input, Output } from '../types.ts';
import { bool, didYouMean, fmtSec, insertFlag, num, parseSeconds, requireFile, resolvePath, str } from '../util.ts';

function written(projectPath: string, result: OpResult, extra: Record<string, unknown> = {}): Output {
  return {
    data: { project: projectPath, clipIds: result.clipIds, summary: result.summary, ...extra },
    text: `${result.summary}${result.clipIds.length ? `（${result.clipIds.join(', ')}）` : ''}\n已写入 ${projectPath}`,
  };
}

function allClips(project: ProjectData): Clip[] {
  return project.tracks.flatMap((t) => t.clips);
}

export function findClip(project: ProjectData, id: string): Clip {
  const clip = allClips(project).find((c) => c.id === id);
  if (clip) return clip;
  const ids = allClips(project).map((c) => c.id);
  throw new CliError(
    `没有片段 ${id}`,
    ids.length ? `${didYouMean(id, ids.slice(0, 30))}（jsoncut status 看全部）` : '时间线还是空的，先 jsoncut add 或 text'
  );
}

export const add: Command = async (input) => {
  if (!input.pos.length) throw new CliError('缺少素材文件', '例如 jsoncut add bgm.mp3 --volume 0.4');
  const loaded = await loadCurrent(input);
  const files = input.pos.map((p) => requireFile(input, p));
  const atRaw = str(input, 'at');
  let at = atRaw === undefined || atRaw === 'end' ? undefined : parseSeconds(atRaw, '--at');
  const duration = num(input, 'for', { min: 0.05, time: true });
  const insert = insertFlag(input, at);
  const trimStart = num(input, 'trim', { min: 0, time: true });
  const volume = num(input, 'volume', { min: 0, max: 1.5 });

  let project = loaded.project;
  const clipIds: string[] = [];
  const summaries: string[] = [];
  for (const filePath of files) {
    const result = await addMedia(project, {
      filePath,
      projectDir: loaded.dir,
      at: at ?? 'end',
      insert,
      duration,
      trimStart,
      volume,
      track: str(input, 'track'),
    });
    project = result.project;
    clipIds.push(...result.clipIds);
    summaries.push(result.summary);
    // 指定了起点又给了多个文件时，依次首尾相接
    if (at !== undefined) {
      const added = findClip(project, result.clipIds[0]);
      at = added.start + added.duration;
    }
  }
  saveProject(loaded.path, project);
  return written(loaded.path, { project, clipIds, summary: summaries.join('；') });
};

const ANIMATIONS = ['none', 'fade', 'rise', 'drop', 'slide-left', 'slide-right', 'pop'];

function preset(input: Input): CaptionPreset | undefined {
  const name = str(input, 'preset');
  if (name === undefined) return undefined;
  const names = Object.keys(CAPTION_PRESETS);
  if (!names.includes(name)) throw new CliError(`没有字幕样式 ${name}`, didYouMean(name, names));
  return name as CaptionPreset;
}

function animationName(input: Input, flag: string): TextAnimationType | undefined {
  const name = str(input, flag);
  if (name === undefined) return undefined;
  if (!ANIMATIONS.includes(name)) throw new CliError(`--${flag} 没有动画 ${name}`, didYouMean(name, ANIMATIONS));
  return name as TextAnimationType;
}

export const text: Command = async (input) => {
  const content = input.pos.join(' ').replace(/\\n/g, '\n');
  if (!content.trim()) throw new CliError('缺少文字内容', '例如 jsoncut text "第一步" --at 2 --for 3');
  const inName = animationName(input, 'in');
  const outName = animationName(input, 'out');
  const loaded = await loadCurrent(input);
  const result = addText(loaded.project, {
    text: content,
    at: num(input, 'at', { min: 0, time: true }),
    duration: num(input, 'for', { min: 0.05, time: true }),
    preset: preset(input),
    x: num(input, 'x'),
    y: num(input, 'y'),
    animation: inName || outName ? { in: inName, out: outName } : undefined,
    track: str(input, 'track'),
  });
  saveProject(loaded.path, result.project);
  return written(loaded.path, result);
};

const NUMBER_KEYS = [
  'start', 'duration', 'trimStart', 'speed', 'volume', 'fadeIn', 'fadeOut',
  'transform.x', 'transform.y', 'transform.scale', 'transform.rotation', 'transform.opacity',
  'style.fontSize', 'style.strokeWidth', 'style.padding', 'style.borderRadius',
  'animation.duration', 'transitionIn.duration',
  'mask.x', 'mask.y', 'mask.width', 'mask.height', 'mask.rotation', 'mask.feather', 'mask.radius',
  'motion.from.scale', 'motion.from.x', 'motion.from.y', 'motion.to.scale', 'motion.to.x', 'motion.to.y',
];
const STRING_KEYS = [
  'text', 'name', 'assetId', 'ffmpegFilter',
  'style.fontFamily', 'style.color', 'style.backgroundColor', 'style.strokeColor', 'style.align',
  'animation.in', 'animation.out', 'transitionIn.type', 'motion.easing', 'mask.type',
];
const KEYFRAME_KEYS = KEYFRAME_PARAMS.map((p) => `keyframes.${p}`);
const OTHER_KEYS = ['style.fontWeight', 'transform', 'style', 'animation', 'transitionIn', 'motion', 'mask', 'mask.invert', 'keyframes', ...KEYFRAME_KEYS];
const SET_KEYS = [...NUMBER_KEYS, ...STRING_KEYS, ...OTHER_KEYS];

function parseAssignment(arg: string): { key: string; value: unknown } {
  const eq = arg.indexOf('=');
  if (eq <= 0) throw new CliError(`「${arg}」不是 key=value`, '例如 start=1.2 transform.scale=1.1 text="新文字"');
  const key = arg.slice(0, eq);
  const raw = arg.slice(eq + 1);
  if (!SET_KEYS.includes(key)) throw new CliError(`没有属性 ${key}`, didYouMean(key, SET_KEYS));
  let value: unknown = raw;
  try {
    value = JSON.parse(raw);
  } catch {
    // 不是 JSON 就按字符串用，省得给颜色和文字加引号
  }
  if (value === null) return { key, value };
  if (KEYFRAME_KEYS.includes(key)) return { key, value: parseKeyframes(key.slice(10), typeof value === 'number' ? raw : value) };
  if (STRING_KEYS.includes(key)) {
    // text=2024 这种不能变成数字
    value = typeof value === 'string' ? value : raw;
    if (key === 'text') value = (value as string).replace(/\\n/g, '\n');
  }
  if (NUMBER_KEYS.includes(key) && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new CliError(`${key} 需要是数字，收到「${raw}」`);
  }
  return { key, value };
}

export const set: Command = async (input) => {
  const [clipId, ...pairs] = input.pos;
  if (!clipId || !pairs.length) throw new CliError('用法：jsoncut set <clipId> key=value...', '例如 jsoncut set clip_1 volume=0.5');
  const assignments = pairs.map(parseAssignment);
  const loaded = await loadCurrent(input);
  const clip = findClip(loaded.project, clipId);

  // 嵌套字段先并到原对象上再整体提交，避免改一个 scale 把 x/y 弄丢
  const patch: Record<string, any> = {};
  for (const { key, value } of assignments) {
    const parts = key.split('.');
    const top = parts[0];
    if (parts.length === 1) {
      patch[top] = value;
      continue;
    }
    const base = top === 'transform' ? { x: 0, y: 0, scale: 1 } : {};
    patch[top] ??= { ...base, ...structuredClone((clip as any)[top] ?? {}) };
    let node = patch[top];
    for (const part of parts.slice(1, -1)) node = node[part] ??= {};
    const last = parts[parts.length - 1];
    // updateClip 按层合并对象，删键要显式写 undefined 才能盖掉原值
    // 蒙版整体提交时会自己去掉空项
    node[last] = value === null ? (top === 'mask' ? null : undefined) : value;
  }
  const result = updateClip(loaded.project, clipId, patch as Partial<Clip>, { ripple: bool(input, 'ripple') });
  saveProject(loaded.path, result.project);
  return written(loaded.path, result);
};

export const rm: Command = async (input) => {
  if (!input.pos.length) throw new CliError('缺少片段 id', '例如 jsoncut rm clip_1 --ripple');
  const loaded = await loadCurrent(input);
  input.pos.forEach((id) => findClip(loaded.project, id));
  const result = removeClips(loaded.project, input.pos, { ripple: bool(input, 'ripple') });
  saveProject(loaded.path, result.project);
  return written(loaded.path, result);
};

export const split: Command = async (input) => {
  const [clipId, at] = input.pos;
  if (!clipId || at === undefined) throw new CliError('用法：jsoncut split <clipId> <秒>', '秒是时间线上的绝对时间');
  const time = parseSeconds(at, '切分时间');
  const loaded = await loadCurrent(input);
  const clip = findClip(loaded.project, clipId);
  if (time <= clip.start || time >= clip.start + clip.duration) {
    throw new CliError(
      `${fmtSec(time)} 不在片段 ${clipId} 内部`,
      `它占时间线 ${fmtSec(clip.start)} ~ ${fmtSec(clip.start + clip.duration)}`
    );
  }
  const result = splitClip(loaded.project, clipId, time);
  saveProject(loaded.path, result.project);
  return written(loaded.path, result);
};

export const notes: Command = async (input) => {
  const [action, ...rest] = input.pos;
  if (action && action !== 'done' && action !== 'add') {
    throw new CliError(`notes 没有子命令 ${action}`, didYouMean(action, ['done', 'add']));
  }
  const loaded = await loadCurrent(input);
  const { project } = loaded;

  if (action === 'done') {
    const open = project.annotations.filter((a) => !a.resolved);
    const ids = rest.includes('all') ? open.map((a) => a.id) : rest;
    if (!rest.length) throw new CliError('缺少批注 id', 'jsoncut notes done <id...|all>');
    for (const id of ids) {
      const note = project.annotations.find((a) => a.id === id);
      if (!note) throw new CliError(`没有批注 ${id}`, didYouMean(id, open.map((a) => a.id)));
      note.resolved = true;
    }
    saveProject(loaded.path, project);
    return { data: { project: loaded.path, resolved: ids }, text: `已标记 ${ids.length} 条批注为已处理\n已写入 ${loaded.path}` };
  }

  if (action === 'add') {
    const content = rest.join(' ').trim();
    const time = num(input, 'at', { min: 0, time: true });
    if (!content || time === undefined) throw new CliError('用法：jsoncut notes add "<文字>" --at 秒');
    const note: Annotation = {
      id: `note_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      time,
      text: content,
      resolved: false,
    };
    project.annotations.push(note);
    saveProject(loaded.path, project);
    return { data: { project: loaded.path, id: note.id }, text: `已添加批注 ${note.id} @${fmtSec(time)}\n已写入 ${loaded.path}` };
  }

  const open = project.annotations.filter((a) => !a.resolved).sort((a, b) => a.time - b.time);
  const lines = open.map((a) => {
    const at = a.endTime === undefined ? fmtSec(a.time) : `${fmtSec(a.time)}~${fmtSec(a.endTime)}`;
    const pos = a.x === undefined || a.y === undefined ? '' : ` 画面(${Math.round(a.x)},${Math.round(a.y)})`;
    return `${a.id} @${at}${a.clipId ? ` 片段 ${a.clipId}` : ''}${pos}：${a.text}`;
  });
  return {
    data: { project: loaded.path, notes: open },
    text: open.length
      ? [`未处理批注 ${open.length} 条（${loaded.path}）`, ...lines, '改完后：jsoncut notes done <id|all>'].join('\n')
      : `没有未处理批注（${loaded.path}）`,
  };
};

export const subs: Command = async (input) => {
  const [action, file] = input.pos;
  if (action === 'import') {
    if (!file) throw new CliError('缺少字幕文件', 'jsoncut subs import captions.srt');
    const content = fs.readFileSync(requireFile(input, file), 'utf-8').replace(/^\uFEFF/, '');
    const loaded = await loadCurrent(input);
    const result = importSubtitles(loaded.project, content, {
      preset: preset(input),
      offset: num(input, 'offset'),
      track: str(input, 'track'),
    });
    saveProject(loaded.path, result.project);
    const out = written(loaded.path, result);
    // 一次导入几十上百条字幕时，逐个列 id 只会浪费上下文
    out.text = `${result.summary}\n已写入 ${loaded.path}`;
    return out;
  }
  if (action === 'export') {
    const loaded = await loadCurrent(input);
    const srt = exportSrt(loaded.project);
    const output = str(input, 'output');
    if (!output) return { data: { project: loaded.path, srt }, text: srt };
    const abs = resolvePath(input, output);
    writeFileAtomic(abs, srt);
    return { data: { project: loaded.path, output: abs }, text: `字幕已导出 ${abs}` };
  }
  throw new CliError(action ? `subs 没有子命令 ${action}` : '缺少子命令', action ? didYouMean(action, ['import', 'export']) : 'subs import <srt|vtt> 或 subs export');
};

export const silence: Command = async (input) => {
  const [clipId] = input.pos;
  if (!clipId) throw new CliError('缺少片段 id', 'jsoncut silence <clipId> [--dry-run]');
  const loaded = await loadCurrent(input);
  findClip(loaded.project, clipId);
  const result = await removeSilence(loaded.project, {
    clipId,
    projectDir: loaded.dir,
    thresholdDb: num(input, 'threshold', { max: 0 }),
    minSilence: num(input, 'min', { min: 0.05 }),
    padding: num(input, 'padding', { min: 0 }),
  });
  const extra = { removedSec: result.removedSec, cuts: result.cuts };
  if (bool(input, 'dry-run')) {
    return {
      data: { project: loaded.path, dryRun: true, ...extra },
      text: `预演：将剪掉 ${result.cuts} 段静音，共 ${fmtSec(result.removedSec)}（未写盘）`,
    };
  }
  saveProject(loaded.path, result.project);
  return written(loaded.path, result, extra);
};

/** 工程另存到别处时，原来的相对路径要重新指向同一批文件 */
function rebase(project: ProjectData, fromDir: string, toDir: string): ProjectData {
  if (samePath(fromDir, toDir)) return project;
  const next = structuredClone(project);
  const move = (p: string) => {
    if (p.startsWith('template:') || path.isAbsolute(p)) return p;
    const abs = path.resolve(fromDir, p);
    const rel = path.relative(toDir, abs);
    return rel.startsWith('..') || path.isAbsolute(rel) ? abs : `./${rel.split(path.sep).join('/')}`;
  };
  for (const asset of Object.values(next.assets)) {
    asset.src = move(asset.src);
    if (asset.sheetSrc) asset.sheetSrc = move(asset.sheetSrc);
    if (asset.scoreSrc) asset.scoreSrc = move(asset.scoreSrc);
    if (asset.scene) asset.scene.src = move(asset.scene.src);
  }
  return next;
}

export const reframe: Command = async (input) => {
  const [size] = input.pos;
  if (!size) throw new CliError('缺少画幅', 'jsoncut reframe 9:16 -o vertical.json');
  const mode = str(input, 'mode');
  if (mode !== undefined && mode !== 'fill' && mode !== 'fit') throw new CliError(`--mode 只能是 fill 或 fit，收到 ${mode}`);
  const loaded = await loadCurrent(input);
  const result = reframeProject(loaded.project, parseSize(size), mode);
  const output = str(input, 'output');
  const target = output ? resolvePath(input, output) : loaded.path;
  saveProject(target, rebase(result.project, loaded.dir, path.dirname(target)));
  const out = written(target, result, output ? { source: loaded.path } : {});
  // 图表、代码、录屏裁掉两侧就看不懂了，提醒一句比事后返工便宜
  const { tracks, assets } = result.project;
  const cropped = tracks.some(
    (t) => t.type === 'video' && t.clips.some((c) => !assets[c.assetId ?? '']?.scene && (c.transform?.scale ?? 1) > 1.3)
  );
  if (mode !== 'fit' && cropped) out.text += '\n注意：视频和图片被裁掉了边缘，先 jsoncut sheet 看看；内容不能裁时改用 --mode fit';
  return out;
};
