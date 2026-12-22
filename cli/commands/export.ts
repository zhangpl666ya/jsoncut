import fs from 'node:fs';
import path from 'node:path';
import { exportProjectToMp4, probeDurationSeconds } from '../../server/ffmpeg.ts';
import { validateProject } from '../../server/validate.ts';
import type { ExportPreset } from '../../src/types.ts';
import { loadCurrent } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command } from '../types.ts';
import { bool, didYouMean, fmtSec, fmtSize, resolvePath, str } from '../util.ts';
import { ensureScenes } from './scene.ts';

const PRESETS = ['draft', 'standard', 'high'];

export const exportVideo: Command = async (input) => {
  if (input.pos.length) throw new CliError(`多余的参数：${input.pos.join(' ')}`, '输出路径用 -o <文件>');
  const presetName = str(input, 'preset') || 'standard';
  if (!PRESETS.includes(presetName)) throw new CliError(`没有导出档位 ${presetName}`, didYouMean(presetName, PRESETS));
  const loaded = await loadCurrent(input);
  const { project, dir } = loaded;
  if (!project.tracks.some((t) => !t.hidden && t.clips.length)) throw new CliError('时间线是空的，没东西可导出', '先 jsoncut add 素材');

  const title = (project.meta.title || 'video').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 60);
  const output = str(input, 'output');
  const outputPath = output ? resolvePath(input, output) : path.join(dir, 'exports', `${title}.mp4`);
  if (path.extname(outputPath).toLowerCase() !== '.mp4') throw new CliError(`输出文件要以 .mp4 结尾：${outputPath}`);
  const clash = Object.values(project.assets).find((a) => path.resolve(dir, a.src) === outputPath);
  if (clash) throw new CliError(`输出会覆盖正在使用的素材：${outputPath}`, '换一个 -o 路径');

  // 先渲镜头再体检，否则还没渲出来的镜头会被报成素材缺失
  await ensureScenes(loaded, input);
  if (!bool(input, 'force')) {
    const errors = (await validateProject(project, dir)).filter((i) => i.level === 'error');
    if (errors.length) {
      throw new CliError(
        `体检有 ${errors.length} 个错误，未导出：\n${errors.map((e) => `- ${e.message}${e.fix ? ` → ${e.fix}` : ''}`).join('\n')}`,
        '修好后重试，或加 --force 强行导出',
        { issues: errors }
      );
    }
  }

  let shown = -10;
  await exportProjectToMp4(
    project,
    dir,
    outputPath,
    (percent) => {
      if (percent < shown + 10 && percent < 100) return;
      shown = percent;
      input.progress(`导出 ${Math.round(percent)}%`, percent);
    },
    presetName as ExportPreset
  );
  const duration = await probeDurationSeconds(outputPath);
  const size = fs.statSync(outputPath).size;
  return {
    data: { project: loaded.path, output: outputPath, duration, size, preset: presetName },
    text: `导出完成 ${outputPath}\n时长 ${fmtSec(duration)}，大小 ${fmtSize(size)}，档位 ${presetName}`,
  };
};
