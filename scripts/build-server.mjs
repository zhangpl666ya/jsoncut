import { build } from 'esbuild';

// 服务端与 CLI 各打成一个文件，运行时只依赖 Node 与 FFmpeg 二进制
await build({
  entryPoints: { index: 'server/index.ts', cli: 'cli/index.ts' },
  outdir: 'dist-server',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  external: ['@ffmpeg-installer/ffmpeg'],
  banner: {
    js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
  },
});
