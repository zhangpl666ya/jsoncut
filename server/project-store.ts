/**
 * 工程文件的版本与覆盖。界面、AI、命令行会同时改同一个 project.json：
 * 版本是内容的指纹，保存前对不上就说明别人先写了；覆盖前要是原文件里有读不进来的内容，先另存一份。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readProject, type LoadedProject } from './load-project.ts';
import type { ProjectData } from './types.ts';

export interface StoredProject extends LoadedProject {
  version: string;
}

export const versionOf = (content: string): string => crypto.createHash('sha1').update(content).digest('hex').slice(0, 16);

export const loadStored = (content: string): StoredProject => ({ ...readProject(content), version: versionOf(content) });

export const formatProject = (project: ProjectData): string => JSON.stringify(project, null, 2) + '\n';

const readText = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null);

/** 磁盘上的工程和保存所依据的版本不同时，返回磁盘上的；相同、文件没了或写坏了返回 null */
export async function newerOnDisk(file: string, base: string | null): Promise<StoredProject | null> {
  for (let tries = 0; ; tries++) {
    const content = base ? readText(file) : null;
    if (content === null || versionOf(content) === base) return null;
    try {
      return loadStored(content);
    } catch {
      // 多半是别人写到一半，等它写完；一直读不了才是真写坏了：照常保存，原文件由 keepOriginal 留底
      if (tries >= 6) return null;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

/** 要用 next 覆盖 file 之前调用。原文件里有读不进来、会被丢掉的内容时另存一份，返回备份的路径 */
export function keepOriginal(file: string, next: string): string | null {
  const content = readText(file);
  if (!content?.trim() || content === next) return null;
  try {
    if (!readProject(content).problems.length) return null;
  } catch {
    // 整个文件都读不进来
  }
  for (let n = 1; ; n++) {
    const backup = `${file}${n > 1 ? `.${n}` : ''}.bak`;
    const existing = readText(backup);
    if (existing === content) return backup;
    if (existing !== null) continue;
    fs.writeFileSync(backup, content, { encoding: 'utf-8', flag: 'wx' });
    return backup;
  }
}

/** 覆盖工程文件。backup 是原文件的备份（没有要保住的内容时为 null） */
export function saveProject(file: string, project: ProjectData, write: (file: string, content: string) => void): { version: string; content: string; backup: string | null } {
  const content = formatProject(project);
  const backup = keepOriginal(file, content);
  write(file, content);
  return { version: versionOf(content), content, backup: backup && path.resolve(backup) };
}
