import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, writeFileAtomic } from './paths.ts';
import type { ProjectData, RecentProjectItem } from '../src/types.ts';

/** 最近工程列表，以及在列表里直接改名、复制 */
const MAX_RECENT = 30;
const recentFile = () => path.join(getDataDir(), 'recent.json');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface RecentEntry {
  path: string;
  updatedAt: number;
}

function readRecent(): RecentEntry[] {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf-8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeRecent(list: RecentEntry[]): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
  writeFileAtomic(recentFile(), JSON.stringify(list.slice(0, MAX_RECENT), null, 2));
}

export function touchRecentProject(projectPath: string): void {
  const abs = path.resolve(projectPath);
  try {
    writeRecent([{ path: abs, updatedAt: Date.now() }, ...readRecent().filter((x) => !same(x.path, abs))]);
  } catch {
    // 记不住最近工程不影响剪辑
  }
}

export function removeRecentProject(projectPath: string): void {
  const abs = path.resolve(projectPath);
  writeRecent(readRecent().filter((x) => !same(x.path, abs)));
}

export const isRecentProject = (projectPath: string) => readRecent().some((x) => same(x.path, path.resolve(projectPath)));

/** 封面取时间线上第一个看得见的画面 */
function findCover(project: ProjectData, dir: string): RecentProjectItem['cover'] {
  const clips = (project.tracks ?? [])
    .filter((t) => t.type === 'video' && !t.hidden)
    .flatMap((t) => t.clips ?? [])
    .sort((a, b) => a.start - b.start);
  for (const clip of clips) {
    const asset = clip.assetId ? project.assets?.[clip.assetId] : undefined;
    if (!asset?.src) continue;
    const src = path.resolve(dir, asset.src);
    if (!fs.existsSync(src)) continue;
    // 开头常是黑场或入场动画，往里取一点
    const t = asset.type === 'image' ? 0 : (clip.trimStart ?? 0) + Math.min(1.5, clip.duration / 2) * (clip.speed ?? 1);
    return { src, t: Number(t.toFixed(2)) };
  }
  return undefined;
}

export function listRecentProjects(activePath: string): RecentProjectItem[] {
  const list = readRecent();
  if (activePath && !list.some((r) => same(r.path, activePath))) list.unshift({ path: activePath, updatedAt: Date.now() });
  return list.map(({ path: file, updatedAt }) => {
    const base = { path: file, width: 1920, height: 1080, fps: 30, clipCount: 0, durationSec: 0, updatedAt };
    if (!fs.existsSync(file)) {
      return { ...base, title: path.basename(path.dirname(file)) || path.basename(file), exists: false };
    }
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf-8')) as ProjectData;
      const clips = (p.tracks ?? []).flatMap((t) => t.clips ?? []);
      return {
        ...base,
        title: p.meta?.title || path.basename(file, '.json'),
        width: p.meta?.width || base.width,
        height: p.meta?.height || base.height,
        fps: p.meta?.fps || base.fps,
        clipCount: clips.length,
        durationSec: clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0),
        cover: findCover(p, path.dirname(file)),
        exists: true,
      };
    } catch {
      return { ...base, title: path.basename(file), exists: true };
    }
  });
}

const readProjectFile = (file: string): ProjectData => {
  if (!fs.existsSync(file)) throw new Error(`找不到工程文件：${file}。它可能被移走或删除了。`);
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as ProjectData;
};
const serialize = (p: ProjectData) => JSON.stringify(p, null, 2) + '\n';

export function renameProjectFile(file: string, title: string): ProjectData {
  const name = title.trim();
  if (!name) throw new Error('工程名不能为空。');
  const project = readProjectFile(file);
  const next = { ...project, meta: { ...project.meta, title: name } };
  writeFileAtomic(file, serialize(next));
  return next;
}

/** 复制到原工程旁边，素材共用；代码镜头的产物各存一份，两边改参数互不影响 */
export function duplicateProjectFile(file: string): string {
  const project = structuredClone(readProjectFile(file));
  const dir = path.dirname(file);
  const base = path.basename(file, '.json').replace(/-副本\d*$/, '');
  let target = '';
  let n = 1;
  do target = path.join(dir, `${base}-副本${n > 1 ? n : ''}.json`);
  while (fs.existsSync(target) && ++n);

  for (const asset of Object.values(project.assets ?? {})) {
    if (!asset.scene) continue;
    const from = path.resolve(dir, asset.src);
    const src = asset.src.replace(/\.mp4$/i, `-副本${n > 1 ? n : ''}.mp4`);
    const to = path.resolve(dir, src);
    if (fs.existsSync(to)) continue;
    asset.src = src;
    for (const ext of ['', '.json']) {
      if (fs.existsSync(from + ext)) fs.copyFileSync(from + ext, to + ext);
    }
  }
  project.meta = { ...project.meta, title: `${(project.meta?.title || base).replace(/ 副本\d*$/, '')} 副本${n > 1 ? n : ''}` };
  writeFileAtomic(target, serialize(project));
  touchRecentProject(target);
  return target;
}
