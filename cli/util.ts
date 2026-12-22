import fs from 'node:fs';
import path from 'node:path';
import { CliError } from './types.ts';
import type { Input } from './types.ts';

export function str(input: Input, name: string): string | undefined {
  const v = input.flags[name];
  return typeof v === 'string' ? v : undefined;
}

export function bool(input: Input, name: string): boolean {
  const v = input.flags[name];
  return v === true || v === 'true';
}

/** 支持 12.5 与 1:02.5 两种写法 */
export function parseSeconds(raw: string, label: string): number {
  const parts = raw.trim().replace(/s$/i, '').split(':');
  let total = 0;
  for (const part of parts) {
    const n = Number(part);
    if (part === '' || !Number.isFinite(n)) {
      throw new CliError(`${label} 需要是秒数，收到「${raw}」`, '例如 12.5 或 1:02.5');
    }
    total = total * 60 + n;
  }
  return total;
}

export function num(input: Input, name: string, opts: { min?: number; max?: number; time?: boolean } = {}): number | undefined {
  const raw = str(input, name);
  if (raw === undefined) return undefined;
  const n = opts.time ? parseSeconds(raw, `--${name}`) : Number(raw);
  if (raw.trim() === '' || !Number.isFinite(n)) throw new CliError(`--${name} 需要是数字，收到「${raw}」`);
  if (opts.min !== undefined && n < opts.min) throw new CliError(`--${name} 不能小于 ${opts.min}，收到 ${raw}`);
  if (opts.max !== undefined && n > opts.max) throw new CliError(`--${name} 不能大于 ${opts.max}，收到 ${raw}`);
  return n;
}

/** --insert 要知道插在哪；返回是否插入 */
export function insertFlag(input: Input, at: number | undefined): boolean {
  const insert = bool(input, 'insert');
  if (insert && at === undefined) throw new CliError('--insert 需要 --at 秒', '例如 --at 0 --insert 插到最前面');
  return insert;
}

export function resolvePath(input: Input, p: string): string {
  return path.resolve(input.cwd, p);
}

export function requireFile(input: Input, p: string): string {
  const abs = resolvePath(input, p);
  if (!fs.existsSync(abs)) throw new CliError(`文件不存在：${abs}`, '检查路径拼写，含空格的路径要加引号');
  return abs;
}

export function fmtSec(n: number): string {
  return `${Number(n.toFixed(2))}s`;
}

export function fmtSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/** 打错时给出最接近的一个候选；差得太远就不瞎猜 */
export function closest(word: string, candidates: string[]): string | null {
  const w = word.toLowerCase();
  let best: string | null = null;
  let bestScore = Math.max(2, Math.floor(w.length / 2)) + 1;
  for (const c of candidates) {
    const lc = c.toLowerCase();
    const score = lc.startsWith(w) || w.startsWith(lc) ? 1 : distance(w, lc);
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

export function didYouMean(word: string, candidates: string[], wrap = (s: string) => s): string {
  const hit = closest(word, candidates);
  return hit ? `你是不是想用 ${wrap(hit)}？` : `可用：${candidates.join('、')}`;
}
