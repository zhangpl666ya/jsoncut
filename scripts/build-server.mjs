import fs from 'node:fs';
import { build } from 'esbuild';

// 上次的公共部分文件名带哈希，不清会越积越多
fs.rmSync('dist-server', { recursive: true, force: true });

// 服务端与 CLI 各一个入口，两边共用的代码单独一份；运行时只依赖 Node 与 FFmpeg 二进制
await build({
  entryPoints: { index: 'server/index.ts', cli: 'cli/index.ts' },
  outdir: 'dist-server',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  splitting: true,
  chunkNames: 'shared-[hash]',
  external: ['@ffmpeg-installer/ffmpeg'],
  banner: {
    js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
  },
});
