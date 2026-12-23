/**
 * 把界面上的工程存回磁盘，同时不盖掉别处的改动。每次保存带上所依据的版本；
 * 服务端说磁盘已经变了，就把本地还没存的改动并进最新的工程再存。不依赖 React，便于测试。
 */
import type { ProjectData } from '../types.ts';
import { mergeProject, sameValue } from './mergeProject.ts';

export interface DiskProject {
  project: ProjectData;
  version: string;
}

/** 保存成功给出新版本；磁盘已变给出磁盘上的工程；其他失败直接抛错 */
export type PutResult = { version: string } | { newer: DiskProject };

interface Doc {
  path: string;
  /** 上次和磁盘一致时的样子 */
  disk: DiskProject;
  current: ProjectData;
  timer?: ReturnType<typeof setTimeout>;
  /** 刚被自己的保存换下来的几版，从旧到新 */
  replaced: Array<{ project: ProjectData; at: number }>;
  /** 正在进行的保存；同一个文件一次只存一份 */
  saving: Promise<void>;
}

export interface SaverOptions {
  put: (path: string, project: ProjectData, base: string) => Promise<PutResult>;
  /** 别处的改动已经并进来：merged 是现在的工程，before 是并之前界面上的 */
  onMerged: (merged: ProjectData, before: ProjectData) => void;
  onSaving?: (busy: boolean) => void;
  /** 每次保存的结果；成功时 error 为 null */
  onResult?: (error: Error | null) => void;
  delay?: number;
}

/** 连续这么多次都赶上别人在写，就先停下，等下一次改动再存 */
const MAX_TRIES = 8;
/** 别处从读工程到写回最多花这么久（毫秒）；再久就当它是看过界面的改动之后才写的 */
const REWRITE_WINDOW = 3000;

export class ProjectSaver {
  private doc: Doc | null = null;
  private readonly options: SaverOptions;

  constructor(options: SaverOptions) {
    this.options = options;
  }

  get current(): ProjectData | null {
    return this.doc?.current ?? null;
  }

  get path(): string {
    return this.doc?.path ?? '';
  }

  get version(): string {
    return this.doc?.disk.version ?? '';
  }

  /** 换了工程文件。旧文件上还没存的改动照样会存回旧文件 */
  open(path: string, disk: DiskProject): void {
    this.doc = { path, disk, current: disk.project, replaced: [], saving: Promise.resolve() };
  }

  /** 界面改了工程 */
  change(next: ProjectData, immediate = false): void {
    const doc = this.doc;
    if (!doc) return;
    doc.current = next;
    if (immediate) void this.save(doc);
    else this.schedule(doc);
  }

  /** 收到同一个文件的外部更新。已经并过的版本返回 false */
  receive(disk: DiskProject): boolean {
    return this.doc !== null && this.adopt(this.doc, disk);
  }

  /** 立刻存下还没落盘的改动，并等它存完 */
  async flush(): Promise<void> {
    if (this.doc) await this.save(this.doc);
  }

  private schedule(doc: Doc): void {
    clearTimeout(doc.timer);
    doc.timer = setTimeout(() => void this.save(doc), this.options.delay ?? 180);
  }

  private save(doc: Doc): Promise<void> {
    clearTimeout(doc.timer);
    doc.timer = undefined;
    return (doc.saving = doc.saving.then(() => this.write(doc)));
  }

  private async write(doc: Doc): Promise<void> {
    if (doc.current === doc.disk.project) return;
    this.options.onSaving?.(true);
    try {
      for (let i = 0; i < MAX_TRIES && doc.current !== doc.disk.project; i++) {
        const sent = doc.current;
        const base = doc.disk;
        const result = await this.options.put(doc.path, sent, base.version);
        if ('newer' in result) {
          this.adopt(doc, result.newer);
          continue;
        }
        // 等回应时又收到了更新的外部版本：那份才是磁盘上的样子，没存进去的改动已经并好并排了下一次保存
        if (doc.disk === base) {
          doc.disk = { project: sent, version: result.version };
          doc.replaced.push({ project: base.project, at: Date.now() });
        }
        this.options.onResult?.(null);
        return;
      }
      if (doc.current !== doc.disk.project) throw new Error('别处一直在改这个工程，还没轮到保存');
      this.options.onResult?.(null);
    } catch (err) {
      this.options.onResult?.(err as Error);
    } finally {
      this.options.onSaving?.(false);
    }
  }

  /**
   * 别处写来的 theirs 是在哪一版上改的。它可能在界面保存之前就读了文件、保存之后才写回来，
   * 界面刚存的改动就从磁盘上消失了。认法：界面那次改动在 theirs 里一处都没有。
   */
  private baseOf(doc: Doc, theirs: ProjectData): ProjectData {
    const mine = doc.disk.project;
    doc.replaced = doc.replaced.filter(({ at }) => Date.now() - at < REWRITE_WINDOW);
    const stale = doc.replaced.find(({ project }) => !sameValue(project, mine) && sameValue(mergeProject(mine, project, theirs), theirs));
    return stale?.project ?? mine;
  }

  private adopt(doc: Doc, disk: DiskProject): boolean {
    if (disk.version === doc.disk.version) return false;
    const before = doc.current;
    doc.current = mergeProject(this.baseOf(doc, disk.project), before, disk.project);
    doc.disk = disk;
    if (doc === this.doc) this.options.onMerged(doc.current, before);
    if (doc.current !== disk.project) this.schedule(doc);
    return true;
  }
}
