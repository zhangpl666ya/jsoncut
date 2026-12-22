import fs from 'node:fs';
import path from 'node:path';
import { addMedia, createProject, describeProject, parseSize, projectDuration } from '../../server/project-ops.ts';
import { validateProject } from '../../server/validate.ts';
import type { ProjectData } from '../../src/types.ts';
import { samePath, showProject, windowText } from '../client.ts';
import { mediaKind, probeMedia } from '../media.ts';
import { findProjectInDir, listProjectFiles, loadCurrent, loadProject, saveProject } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command, Input, Output } from '../types.ts';
import { bool, fmtSec, num, requireFile, resolvePath, str } from '../util.ts';

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function assetPath(project: ProjectData, assetId: string, dir: string): string {
  return path.resolve(dir, project.assets[assetId].src);
}

/**
 * 素材被重新渲染后同步时长。只动「原本就铺满全长」的片段：
 * 裁过的片段是用户的剪辑决定，不能替他改。
 */
export async function syncDurations(project: ProjectData, dir: string): Promise<string[]> {
  const notes: string[] = [];
  for (const [assetId, asset] of Object.entries(project.assets)) {
    if (asset.type === 'image' || asset.scene || !asset.duration) continue;
    const file = assetPath(project, assetId, dir);
    if (!fs.existsSync(file)) continue;
    const { duration } = await probeMedia(file);
    if (duration <= 0 || Math.abs(duration - asset.duration) < 0.05) continue;
    const old = asset.duration;
    asset.duration = duration;
    let synced = 0;
    for (const track of project.tracks) {
      for (const clip of [...track.clips].sort((a, b) => a.start - b.start)) {
        const full =
          clip.assetId === assetId &&
          (clip.trimStart ?? 0) < 0.05 &&
          (clip.speed ?? 1) === 1 &&
          Math.abs(clip.duration - old) < 0.1;
        if (!full) continue;
        const end = clip.start + clip.duration;
        const delta = duration - clip.duration;
        // 后面紧接着的片段一起平移，否则变长会重叠、变短会留黑
        for (const other of track.clips) {
          if (other !== clip && other.start >= end - 0.001) other.start = Number((other.start + delta).toFixed(3));
        }
        clip.duration = duration;
        synced++;
      }
    }
    notes.push(`${path.basename(file)} 时长 ${fmtSec(old)} → ${fmtSec(duration)}${synced ? `，已同步 ${synced} 个片段` : ''}`);
  }
  return notes;
}

async function projectFromMedia(files: string[], input: Input) {
  const first = files[0];
  const base = path.basename(first, path.extname(first));
  const projectPath = path.join(path.dirname(first), `${base}.jsoncut.json`);
  const dir = path.dirname(projectPath);
  const existed = fs.existsSync(projectPath);
  const notes: string[] = [];
  let project: ProjectData;

  if (existed) {
    project = loadProject(projectPath).project;
    notes.push(...(await syncDurations(project, dir)));
  } else {
    const infos = await Promise.all(files.map(async (f) => ({ kind: mediaKind(f), info: await probeMedia(f) })));
    const canvas =
      infos.find((i) => i.kind === 'video' && i.info.width) ?? infos.find((i) => i.kind === 'image' && i.info.width);
    project = createProject({
      title: base,
      width: canvas?.info.width ? even(canvas.info.width) : undefined,
      height: canvas?.info.height ? even(canvas.info.height) : undefined,
      fps: canvas?.kind === 'video' ? canvas.info.fps : undefined,
    });
  }

  const present = Object.keys(project.assets).map((id) => assetPath(project, id, dir));
  const missing = files.filter((f) => !present.some((p) => samePath(p, f)));
  for (const file of missing) {
    input.progress(`加入素材 ${path.basename(file)}`);
    project = (await addMedia(project, { filePath: file, projectDir: dir })).project;
  }
  if (existed && missing.length) notes.push(`追加了 ${missing.length} 个新素材`);
  if (!existed || missing.length || notes.length) saveProject(projectPath, project);
  return { projectPath, project, existed, notes };
}

function openResult(projectPath: string, project: ProjectData, head: string, extra: string[], window: string, data: Record<string, unknown>): Output {
  const duration = projectDuration(project);
  return {
    data: { project: projectPath, duration, ...data },
    text: [
      `${head}：${projectPath}`,
      `画布 ${project.meta.width}x${project.meta.height} ${project.meta.fps}fps，时长 ${fmtSec(duration)}`,
      ...extra,
      window,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export const open: Command = async (input) => {
  if (!input.pos.length) throw new CliError('缺少要打开的文件', '例如 jsoncut open out.mp4 或 jsoncut open project.json');
  const paths = input.pos.map((p) => requireFile(input, p));
  const noWindow = bool(input, 'no-window');
  let projectPath: string;
  let project: ProjectData;
  let created = false;
  let notes: string[] = [];

  const single = paths.length === 1 ? paths[0] : null;
  if (single && fs.statSync(single).isDirectory()) {
    const found = findProjectInDir(single);
    if (!found) {
      const media = fs.readdirSync(single).filter((n) => mediaKind(n)).sort();
      const projects = listProjectFiles(single);
      throw new CliError(
        projects.length ? `目录里有多个工程：${projects.join('、')}` : `目录里没有 JsonCut 工程：${single}`,
        projects.length
          ? '指定其中一个：jsoncut open <工程.json>'
          : media.length
            ? `直接打开素材：jsoncut open ${media.slice(0, 3).map((m) => `"${path.join(single, m)}"`).join(' ')}`
            : `新建：jsoncut new "${single}"`
      );
    }
    projectPath = found;
    project = loadProject(found).project;
  } else if (single && single.toLowerCase().endsWith('.json')) {
    projectPath = single;
    project = loadProject(single).project;
  } else {
    for (const p of paths) {
      if (!mediaKind(p)) throw new CliError(`不认识的素材类型：${p}`, '支持常见的视频、音频、图片；工程文件要单独打开');
    }
    const result = await projectFromMedia(paths, input);
    projectPath = result.projectPath;
    project = result.project;
    created = !result.existed;
    notes = result.existed ? ['已复用现有工程，原有编辑保留', ...result.notes] : [];
  }

  input.progress('打开窗口…');
  const shown = await showProject(projectPath, { noWindow });
  return openResult(projectPath, project, created ? '已生成并打开工程' : '已打开工程', notes, windowText(shown), {
    created,
    notes,
    window: shown.window,
    url: shown.url,
  });
};

export const newProject: Command = async (input) => {
  const target = input.pos[0];
  if (!target) throw new CliError('缺少目录或工程文件名', '例如 jsoncut new ./demo --size 9:16');
  const abs = resolvePath(input, target);
  const projectPath = abs.toLowerCase().endsWith('.json') ? abs : path.join(abs, 'project.json');
  if (fs.existsSync(projectPath) && !bool(input, 'force')) {
    throw new CliError(`工程已存在：${projectPath}`, `打开它：jsoncut open "${projectPath}"；确定覆盖加 --force`);
  }
  const size = str(input, 'size');
  const parsed = size ? parseSize(size) : undefined;
  const fileBase = path.basename(projectPath).replace(/(\.jsoncut)?\.json$/i, '');
  const project = createProject({
    title: str(input, 'title') || (fileBase === 'project' ? path.basename(path.dirname(projectPath)) : fileBase),
    width: parsed?.width,
    height: parsed?.height,
    fps: num(input, 'fps', { min: 1, max: 120 }),
    background: str(input, 'bg'),
  });
  saveProject(projectPath, project);

  const shown = bool(input, 'open') ? await showProject(projectPath, { noWindow: bool(input, 'no-window') }) : null;
  return openResult(
    projectPath,
    project,
    '已新建工程',
    ['下一步：jsoncut add <素材> / text "<文字>" / scene add <镜头>，加 --project 或先 cd 到该目录'],
    shown ? windowText(shown) : '',
    { created: true, window: shown?.window ?? 'none', url: shown?.url }
  );
};

export const status: Command = async (input) => {
  const { path: projectPath, project } = await loadCurrent(input);
  const notes = project.annotations.filter((a) => !a.resolved);
  return {
    data: {
      project: projectPath,
      meta: project.meta,
      duration: projectDuration(project),
      tracks: project.tracks.map((t) => ({
        id: t.id,
        type: t.type,
        name: t.name,
        clips: t.clips.map((c) => ({
          id: c.id,
          start: c.start,
          duration: c.duration,
          name: c.name,
          text: c.text,
          asset: c.assetId ? project.assets[c.assetId]?.src : undefined,
        })),
      })),
      openNotes: notes.length,
    },
    text: describeProject(project, projectPath),
  };
};

export const check: Command = async (input) => {
  const { path: projectPath, dir, project } = await loadCurrent(input);
  const issues = await validateProject(project, dir);
  const errors = issues.filter((i) => i.level === 'error').length;
  const lines = issues.map((i) => {
    const where = [i.clipId, i.time === undefined ? '' : `@${fmtSec(i.time)}`].filter(Boolean).join(' ');
    return `[${i.level}] ${where ? `${where} ` : ''}${i.message}${i.fix ? ` → ${i.fix}` : ''}`;
  });
  return {
    data: { project: projectPath, errors, issues },
    text: [`体检 ${projectPath}`, ...lines, issues.length ? `共 ${issues.length} 项，其中错误 ${errors}` : '没有发现问题'].join('\n'),
    exitCode: errors ? 1 : 0,
  };
};
