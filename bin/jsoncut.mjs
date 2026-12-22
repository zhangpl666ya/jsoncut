#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = path.join(root, 'dist-server', 'cli.mjs');

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error(`JsonCut 需要 Node.js 20 或更高版本，当前是 ${process.versions.node}。下载：https://nodejs.org`);
  process.exit(1);
}
if (!fs.existsSync(bundle)) {
  console.error(`JsonCut 尚未构建。请先运行：\n  cd "${root}"\n  npm ci\n  npm run build:all`);
  process.exit(1);
}
await import(pathToFileURL(bundle).href);
