import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../server/paths.ts';
import type { ProjectData } from '../src/types.ts';
import { getRunningServer } from './client.ts';
import { CliError } from './types.ts';
import type { Input } from './types.ts';
import { str } from './util.ts';

export interface Loaded {
  path: string;
  dir: string;
  project: ProjectData;
}

/** 一批修改在内存里攒着的写入。CLI 一次只跑一个命令、MCP 串行执行，所以用模块变量就够 */
interface Staged {
  files: Map<string, { path: string; content: string }>;
  /** 读过的工程当时的原文，写之前用来核对有没有被别处改过 */
  bases: Map<string, { path: string; content: string }>;
}

let staged: Staged | null = null;

const fileKey = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/** 命令写文件都走这里：成批修改时先留在内存里 */
export function writeFile(filePath: string, content: string): void {
  if (staged) staged.files.set(fileKey(filePath), { path: filePath, content });
  else writeFileAtomic(filePath, content);
}

function readText(filePath: string): string {
  const key = fileKey(filePath);
  const pending = staged?.files.get(key);
  if (pending) return pending.content;
  const content = fs.readFileSync(filePath, 'utf-8');
  if (staged && !staged.bases.has(key)) staged.bases.set(key, { path: filePath, content });
  return content;
}

/**
 * 执行 run，期间的写入全部攒到最后一次写盘；run 抛错就什么都不写。
 * 窗口每看到一次写盘就记一步撤销，所以一批修改只能写一次工程。
 * 期间工程被别处改过（用户正在窗口里拖动）就按新内容重算，不盖掉对方。
 */
export async function writeOnce<T>(run: () => Promise<T>, opts: { dryRun?: boolean } = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const batch: Staged = { files: new Map(), bases: new Map() };
    staged = batch;
    let result: T;
    try {
      result = await run();
    } finally {
      staged = null;
    }
    if (opts.dryRun) return result;
    if ([...batch.bases.values()].some((b) => fs.readFileSync(b.path, 'utf-8') !== b.content)) {
      if (attempt < 3) continue;
      throw new CliError('工程一直在被别处修改，这批修改没有写入', '等对方改完再跑一次');
    }
    // 工程放最后写：字幕之类的附带文件写不出来时，工程还是原样
    const order = [...batch.files].sort(([a], [b]) => Number(batch.bases.has(a)) - Number(batch.bases.has(b)));
    for (const [, file] of order) writeFileAtomic(file.path, file.content);
    return result;
  }
}

/**
 * 找出 JSON 语法错误的位置。V8 的报错在不同版本里时有时无行列号，
 * 所以自己扫一遍，让 AI 能直接跳到出错的那一行去改。
 */
export function locateJsonError(text: string): number {
  let i = 0;
  const ws = () => {
    while (i < text.length && ' \t\r\n'.includes(text[i])) i++;
  };
  const token = (re: RegExp) => {
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m) throw i;
    i += m[0].length;
  };
  const string = () => token(/"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y);
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === '{' || c === '[') {
      const end = c === '{' ? '}' : ']';
      i++;
      ws();
      if (text[i] === end) {
        i++;
        return;
      }
      for (;;) {
        if (c === '{') {
          ws();
          string();
          ws();
          if (text[i] !== ':') throw i;
          i++;
        }
        value();
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] !== end) throw i;
        i++;
        return;
      }
    }
    if (c === '"') string();
    else token(/true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y);
  };
  try {
    value();
    ws();
    return i < text.length ? i : -1;
  } catch (at) {
    return typeof at === 'number' ? at : -1;
  }
}

export function parseJson<T>(text: string, label: string): T {
  const clean = text.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(clean) as T;
  } catch (err) {
    const at = locateJsonError(clean);
    if (at < 0) throw new CliError(`${label} 不是合法 JSON：${(err as Error).message}`);
    const before = clean.slice(0, at);
    const line = before.split('\n').length;
    const column = at - before.lastIndexOf('\n');
    const near = clean.slice(Math.max(0, at - 40), at) + '⟨这里⟩' + clean.slice(at, at + 30);
    throw new CliError(
      `${label} 不是合法 JSON：第 ${line} 行第 ${column} 列，附近内容：${near.replace(/\r?\n/g, '↵')}`,
      '常见原因：多余或缺少逗号、引号不成对、写了注释',
      { line, column }
    );
  }
}

export function loadProject(projectPath: string): Loaded {
  let raw: string;
  try {
    raw = readText(projectPath);
  } catch {
    throw new CliError(`读不到工程文件：${projectPath}`, '确认路径存在，或用 jsoncut new 新建');
  }
  const project = parseJson<ProjectData>(raw, projectPath);
  if (!project || typeof project !== 'object' || !project.meta || !Array.isArray(project.tracks)) {
    throw new CliError(`这不是 JsonCut 工程（缺少 meta 或 tracks）：${projectPath}`, '用 jsoncut new 新建一个标准工程');
  }
  for (const track of project.tracks) {
    if (!Array.isArray(track.clips)) throw new CliError(`轨道 ${track.id} 缺少 clips 数组：${projectPath}`);
  }
  project.assets ??= {};
  project.annotations ??= [];
  return { path: projectPath, dir: path.dirname(projectPath), project };
}

export function saveProject(projectPath: string, project: ProjectData): void {
  writeFile(projectPath, JSON.stringify(project, null, 2) + '\n');
}

export function listProjectFiles(dir: string): string[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.toLowerCase().endsWith('.jsoncut.json')).sort();
}

/** 目录里能唯一认定的工程：project.json 优先，否则唯一的 *.jsoncut.json */
export function findProjectInDir(dir: string): string | null {
  const plain = path.join(dir, 'project.json');
  if (fs.existsSync(plain)) {
    try {
      const data = JSON.parse(fs.readFileSync(plain, 'utf-8').replace(/^\uFEFF/, ''));
      // 别的工具也爱用 project.json 这个名字，认结构不认文件名
      if (Array.isArray(data?.tracks)) return plain;
    } catch {
      return plain;
    }
  }
  const named = listProjectFiles(dir);
  return named.length === 1 ? path.join(dir, named[0]) : null;
}

export async function resolveProjectPath(input: Input): Promise<string> {
  const explicit = str(input, 'project') || process.env.JSONCUT_PROJECT?.trim();
  if (explicit) {
    const abs = path.resolve(input.cwd, explicit);
    if (!fs.existsSync(abs)) throw new CliError(`工程不存在：${abs}`, `用 jsoncut new "${abs}" 新建，或改 --project`);
    if (!fs.statSync(abs).isDirectory()) return abs;
    const found = findProjectInDir(abs);
    if (found) return found;
    throw new CliError(`目录里没有可唯一认定的工程：${abs}`, '用 --project 指到具体的 .json 文件');
  }
  if (input.useCwdProject) {
    const found = findProjectInDir(input.cwd);
    if (found) return found;
  }
  const server = await getRunningServer();
  if (server && fs.existsSync(server.projectPath)) return server.projectPath;
  const many = input.useCwdProject ? listProjectFiles(input.cwd) : [];
  throw new CliError(
    many.length > 1 ? `当前目录有多个工程：${many.join('、')}` : '找不到当前工程',
    many.length > 1
      ? '用 --project <文件> 指定其中一个'
      : input.useCwdProject
        ? '用 jsoncut new <目录> 新建、jsoncut open <素材> 生成，或加 --project <工程.json>'
        : '传 project 参数（工程 .json 的绝对路径），或先用 jsoncut_open / jsoncut_new'
  );
}

export async function loadCurrent(input: Input): Promise<Loaded> {
  return loadProject(await resolveProjectPath(input));
}
