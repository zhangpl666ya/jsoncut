import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 安装根目录。源码 server/*.ts 与打包后的 dist-server/*.mjs 都在根目录下一层。 */
export const ROOT_DIR = path.resolve(HERE, '..');

/**
 * 本机数据目录。Windows 固定 %LOCALAPPDATA%\JsonCut（与桌面壳一致）；
 * 设了 LOCALAPPDATA 的其他系统也照用（测试隔离依赖这一点）。
 */
export function getDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.JSONCUT_DATA_DIR?.trim()) return path.resolve(env.JSONCUT_DATA_DIR.trim());
  if (env.LOCALAPPDATA?.trim()) return path.join(env.LOCALAPPDATA.trim(), 'JsonCut');
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'JsonCut');
  }
  const xdg = env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'JsonCut');
}

export function getVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** 正在运行的 JsonCut 服务登记在这里，CLI 靠它找到端口和当前工程。 */
export interface RuntimeInfo {
  app: 'jsoncut';
  pid: number;
  port: number;
  url: string;
  projectPath: string;
  version: string;
  startedAt: number;
}

export function getRuntimeFile(): string {
  return path.join(getDataDir(), 'server.json');
}

export function readRuntimeInfo(): RuntimeInfo | null {
  try {
    const info = JSON.parse(fs.readFileSync(getRuntimeFile(), 'utf-8')) as RuntimeInfo;
    return info?.app === 'jsoncut' && Number.isInteger(info.port) ? info : null;
  } catch {
    return null;
  }
}

export function writeRuntimeInfo(info: RuntimeInfo): void {
  try {
    writeFileAtomic(getRuntimeFile(), JSON.stringify(info, null, 2) + '\n');
  } catch {
    // 登记失败不影响剪辑本身
  }
}

export function clearRuntimeInfo(pid: number): void {
  try {
    if (readRuntimeInfo()?.pid === pid) fs.unlinkSync(getRuntimeFile());
  } catch {
    // ignore
  }
}

/** 先写同目录临时文件再改名，避免监听方读到半截 JSON。 */
export function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, content, 'utf-8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    // Windows 上目标被占用时 rename 会失败，退回直接覆盖
    fs.writeFileSync(filePath, content, 'utf-8');
    fs.rmSync(tmp, { force: true });
  }
}
