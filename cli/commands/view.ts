import fs from 'node:fs';
import path from 'node:path';
import { projectDuration } from '../../server/project-ops.ts';
import { renderContactSheet, renderProjectFrame } from '../../server/render-frame.ts';
import { loadCurrent } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command } from '../types.ts';
import { fmtSec, num, parseSeconds, resolvePath, str } from '../util.ts';
import { ensureScenes } from './scene.ts';

export function previewDir(projectDir: string): string {
  const dir = path.join(projectDir, '.jsoncut', 'preview');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeImage(file: string, data: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

export const frame: Command = async (input) => {
  const times = input.pos
    .flatMap((p) => p.split(/[,，]/))
    .filter((p) => p.trim())
    .map((p) => parseSeconds(p, '时间'));
  if (!times.length) throw new CliError('缺少时间点', 'jsoncut frame 1.5 或 jsoncut frame 0,3,6');
  if (times.some((t) => t < 0)) throw new CliError('时间不能是负数');
  const width = num(input, 'width', { min: 16, max: 7680 });
  const loaded = await loadCurrent(input);
  const end = projectDuration(loaded.project);
  await ensureScenes(loaded, input);

  const output = str(input, 'output');
  const images: string[] = [];
  const warnings: string[] = [];
  for (const [i, time] of times.entries()) {
    if (time > end) warnings.push(`注意：${fmtSec(time)} 超出时间线总长 ${fmtSec(end)}`);
    let file: string;
    if (output) {
      const abs = resolvePath(input, output);
      const ext = path.extname(abs) || '.png';
      file = times.length === 1 ? abs : `${abs.slice(0, abs.length - path.extname(abs).length)}_${i + 1}${ext}`;
    } else {
      file = path.join(previewDir(loaded.dir), `frame_${time.toFixed(2)}s.png`);
    }
    writeImage(file, await renderProjectFrame(loaded.project, loaded.dir, time, { width }));
    images.push(file);
  }
  return {
    data: { project: loaded.path, images, times, warnings },
    text: [...images.map((f, i) => `${fmtSec(times[i])} → ${f}`), ...warnings, '用读图工具查看上面的图片'].join('\n'),
    images,
  };
};

export const sheet: Command = async (input) => {
  const count = num(input, 'count', { min: 1, max: 60 });
  const loaded = await loadCurrent(input);
  await ensureScenes(loaded, input);
  const { png, times } = await renderContactSheet(loaded.project, loaded.dir, { count: count ? Math.round(count) : 12 });
  const output = str(input, 'output');
  const file = output ? resolvePath(input, output) : path.join(previewDir(loaded.dir), 'sheet.png');
  writeImage(file, png);
  return {
    data: { project: loaded.path, images: [file], times },
    text: `联系表 → ${file}\n时间点：${times.map(fmtSec).join(' ')}\n用读图工具查看`,
    images: [file],
  };
};
