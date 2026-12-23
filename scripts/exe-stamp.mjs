#!/usr/bin/env node
// app/ 里的两个 exe 是编译好放进仓库的，源码改了忘记重编就会带着旧功能发出去。
// 编译时把源码的指纹写进 exe，之后随时能核对：
//   node scripts/exe-stamp.mjs                          核对，对不上时退出码为 1
//   node scripts/exe-stamp.mjs <源码.cs> <输出.cs>      生成要一起编译的指纹文件（两个 build 脚本会调用）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** exe → 源码和重新编译的命令，路径相对仓库根目录 */
export const EXES = {
  'app/JsonCut.exe': { source: 'app/JsonCut.cs', build: 'powershell -ExecutionPolicy Bypass -File app/build-app.ps1' },
  'app/JsonCutRec.exe': { source: 'recorder/JsonCutRec.cs', build: 'powershell -ExecutionPolicy Bypass -File recorder/build.ps1' },
};

/** 换行符不算改动：检出时可能被 Git 换过 */
export function stampOf(source) {
  const code = fs.readFileSync(source, 'latin1').replace(/\r\n/g, '\n');
  return `jsoncut-src:${crypto.createHash('sha256').update(code, 'latin1').digest('hex')}`;
}

/** exe 是不是由这份源码编译出来的 */
export const isBuiltFrom = (exe, source) => fs.readFileSync(exe).includes(stampOf(source));

/** 对不上的 exe，每个一句话 */
export function staleExes(root) {
  return Object.entries(EXES).flatMap(([exe, { source, build }]) => {
    if (!fs.existsSync(path.join(root, exe))) return [];
    return isBuiltFrom(path.join(root, exe), path.join(root, source)) ? [] : [`${exe} 和 ${source} 对不上，重新编译：${build}`];
  });
}

// 服务端会把这个文件打包进去，那时 import.meta.url 是别的文件，所以按文件名判断是不是直接运行
if (path.basename(process.argv[1] ?? '') === 'exe-stamp.mjs') {
  const [source, out] = process.argv.slice(2);
  if (source && out) {
    fs.writeFileSync(out, `[assembly: System.Reflection.AssemblyInformationalVersion("${stampOf(source)}")]\n`);
  } else {
    const stale = staleExes(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    console.log(stale.length ? stale.join('\n') : 'app/ 里的 exe 和源码一致');
    process.exitCode = stale.length ? 1 : 0;
  }
}
