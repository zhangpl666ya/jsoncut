// 用源码里的 JsonCut 把三个工程渲成参考成片（三个编码器并行）。
//   node scripts/capcut-lab/render-reference.mjs <工作目录> [16x9 9x16 1x1]
// 产物：<工作目录>/<画幅>/reference.mp4
import fs from 'node:fs';
import path from 'node:path';
import { CANVASES, pool, root, run, seconds, workDirArg } from './common.mjs';

const work = workDirArg('用法：node scripts/capcut-lab/render-reference.mjs <工作目录> [16x9 9x16 1x1]');
const wanted = process.argv.slice(3);
const names = CANVASES.map((c) => c.name).filter((n) => !wanted.length || wanted.includes(n));
if (!names.length) {
  console.error(`没有这个画幅：${wanted.join(' ')}，可用 ${CANVASES.map((c) => c.name).join('、')}`);
  process.exit(2);
}
// 不碰用户自己的最近工程和缓存
const env = { ...process.env, JSONCUT_DATA_DIR: path.join(work, 'data'), JSONCUT_NO_WINDOW: '1' };
delete env.JSONCUT_PROJECT;

const began = performance.now();
await pool(names, 3, async (name) => {
  const from = performance.now();
  const dir = path.join(work, name);
  const output = path.join(dir, 'reference.mp4');
  await run(
    ['--experimental-strip-types', '--no-warnings', path.join(root, 'cli', 'index.ts'), 'export', '--project', path.join(dir, 'project.json'), '-o', output, '--preset', 'high'],
    { bin: process.execPath, cwd: dir, env }
  );
  console.log(`${output}  ${(fs.statSync(output).size / 1e6).toFixed(1)} MB，${seconds(from)} 秒`);
});
console.log(`参考成片已生成，用时 ${seconds(began)} 秒`);
