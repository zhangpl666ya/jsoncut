#!/usr/bin/env node
// 打发行包：只带运行需要的文件。用法：
//   node scripts/package.mjs [--platform win32-x64|darwin-arm64|darwin-x64|linux-x64] [--out <目录>] [--no-archive]
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { staleExes } from './exe-stamp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fail = (msg) => {
  console.error(`打包失败：${msg}`);
  process.exit(1);
};

const opts = { platform: `${process.platform}-${process.arch}`, out: path.join(root, 'release'), archive: true };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--platform' && argv[i + 1]) opts.platform = argv[++i];
  else if (argv[i] === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
  else if (argv[i] === '--no-archive') opts.archive = false;
  else fail(`不认识的参数 ${argv[i]}`);
}

const ffmpegRoot = path.join(root, 'node_modules', '@ffmpeg-installer');
const ffmpegMeta = path.join(ffmpegRoot, 'ffmpeg', 'package.json');
if (!fs.existsSync(ffmpegMeta)) fail('缺少依赖，请先运行 npm ci');
const platforms = JSON.parse(fs.readFileSync(ffmpegMeta, 'utf-8')).optionalDependencies;
const ffmpegVersion = platforms[`@ffmpeg-installer/${opts.platform}`];
if (!ffmpegVersion) fail(`FFmpeg 没有 ${opts.platform} 版本`);
for (const need of ['dist/index.html', 'dist-server/index.mjs', 'dist-server/cli.mjs']) {
  if (!fs.existsSync(path.join(root, need))) fail(`缺少 ${need}，请先运行 npm run build:all`);
}

if (opts.platform.startsWith('win32')) {
  const stale = staleExes(root);
  if (stale.length) fail(stale.join('\n'));
}

const stage = path.join(opts.out, 'JsonCut');
if (fs.existsSync(stage) && fs.readdirSync(stage).length && !fs.existsSync(path.join(stage, 'dist-server'))) {
  fail(`${stage} 里有别的内容，换一个 --out 目录`);
}
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

const isWin = opts.platform.startsWith('win32');
const junk = (name) =>
  name.endsWith('~') || name.endsWith('.map') || ['.DS_Store', 'Thumbs.db', 'Desktop.ini', 'node_modules'].includes(name);

function copy(from, to = from, keep = () => true) {
  const src = path.resolve(root, from);
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, path.join(stage, to), {
    recursive: true,
    filter: (p) => p === src || (!junk(path.basename(p)) && keep(path.basename(p))),
  });
}

for (const dir of ['dist', 'dist-server', 'bin', 'templates', 'agent']) copy(dir);
// 粗剪引擎只带源码，依赖在第一次用时装进数据目录
copy('rough/nightcut', 'rough/nightcut', (name) => name !== '__pycache__');
copy('rough/requirements.txt');
// 录屏器只在 Windows 上有可执行文件，源码一起带上，缺 exe 时现场编译
copy('recorder/JsonCutRec.cs');
// 桌面壳只有 Windows 能用；源码和构建脚本不进包
if (isWin) copy('app', 'app', (name) => /\.(exe|dll|ico)$/i.test(name));
for (const file of ['demo/project.json', 'AGENTS.md', 'SPEC.md', 'README.md', 'LICENSE', 'package.json', 'install.ps1', 'install.sh']) {
  copy(file);
}
copy('node_modules/@ffmpeg-installer/ffmpeg');

const platformDir = path.join(ffmpegRoot, opts.platform);
const ffmpegTarget = path.join(stage, 'node_modules', '@ffmpeg-installer', opts.platform);
if (fs.existsSync(platformDir)) {
  copy(`node_modules/@ffmpeg-installer/${opts.platform}`);
} else {
  // 跨平台打包时本机没装目标平台的二进制，从 npm 源取
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-pack-'));
  try {
    execSync(`npm pack @ffmpeg-installer/${opts.platform}@${ffmpegVersion}`, { cwd: tmp, stdio: 'inherit' });
    const tgz = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
    // 用相对路径：GNU tar 会把 C:\ 开头的路径当成远程主机
    execFileSync('tar', ['-xzf', tgz], { cwd: tmp });
    fs.cpSync(path.join(tmp, 'package'), ffmpegTarget, { recursive: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const ffmpegBin = path.join(ffmpegTarget, isWin ? 'ffmpeg.exe' : 'ffmpeg');
if (!fs.existsSync(ffmpegBin)) fail(`没拿到 ${opts.platform} 的 FFmpeg`);
if (!isWin) {
  fs.chmodSync(ffmpegBin, 0o755);
  fs.chmodSync(path.join(stage, 'bin', 'jsoncut.mjs'), 0o755);
}

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(full, base);
    return [{ full, rel: path.relative(base, full).split(path.sep).join('/'), size: fs.statSync(full).size }];
  });
}

const files = listFiles(stage);
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
const groups = new Map();
for (const f of files) {
  const top = f.rel.startsWith('node_modules/') ? 'node_modules（FFmpeg）' : f.rel.split('/')[0];
  groups.set(top, (groups.get(top) || 0) + f.size);
}
console.log(`\n${opts.platform} 体积明细：`);
for (const [name, size] of [...groups].sort((a, b) => b[1] - a[1])) console.log(`  ${mb(size).padStart(10)}  ${name}`);
const own = files.filter((f) => !f.rel.startsWith('node_modules/')).reduce((s, f) => s + f.size, 0);
console.log(`  ${mb(own).padStart(10)}  合计（不含 FFmpeg）`);
if (own > 3 * 1024 * 1024) fail('不含 FFmpeg 已超过 3 MB，检查是否混进了多余文件');

// 自己写 zip：PowerShell 5.1 的 Compress-Archive 用反斜杠当分隔符，各系统的 tar 对中文名处理也不一致
function writeZip(zipPath) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const fd = fs.openSync(zipPath, 'w');
  const central = [];
  let offset = 0;
  const write = (buf) => {
    fs.writeSync(fd, buf);
    offset += buf.length;
  };
  for (const f of files) {
    const data = fs.readFileSync(f.full);
    const packed = deflateRawSync(data, { level: 9 });
    const name = Buffer.from(`JsonCut/${f.rel}`, 'utf-8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2); // 文件名按 UTF-8
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(time, 6);
    common.writeUInt16LE(date, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    common.copy(head, 6);
    head.writeUInt32LE(offset, 42);
    central.push(head, name);
    write(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, name, packed]));
  }
  const start = offset;
  for (const buf of central) write(buf);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(offset - start, 12);
  end.writeUInt32LE(start, 16);
  write(end);
  fs.closeSync(fd);
}

if (opts.archive) {
  const archive = path.join(opts.out, `JsonCut-${opts.platform}.${isWin ? 'zip' : 'tar.gz'}`);
  fs.rmSync(archive, { force: true });
  if (isWin) {
    writeZip(archive);
  } else {
    execFileSync('tar', ['-czf', path.basename(archive), 'JsonCut'], {
      cwd: opts.out,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
  }
  console.log(`\n${archive}（${mb(fs.statSync(archive).size)}）`);
} else {
  console.log(`\n${stage}`);
}
