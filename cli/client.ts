import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT_DIR, getDataDir, readRuntimeInfo } from '../server/paths.ts';
import { CliError } from './types.ts';

export interface RunningServer {
  url: string;
  pid: number;
  projectPath: string;
  clients: number;
}

export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

export function request<T = any>(url: string, method = 'GET', body?: unknown, timeoutMs = 15_000): Promise<T> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        agent: false,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          let data: any;
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          } catch {
            reject(new CliError(`JsonCut 服务返回了无法解析的内容（HTTP ${res.statusCode}）`));
            return;
          }
          if ((res.statusCode ?? 500) >= 400) reject(new CliError(data?.error || `JsonCut 服务报错 HTTP ${res.statusCode}`));
          else resolve(data as T);
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new CliError('JsonCut 服务响应超时')));
    req.on('error', reject);
    req.end(payload);
  });
}

/** server.json 可能是进程异常退出后的残留，必须探活才算数 */
export async function getRunningServer(): Promise<RunningServer | null> {
  const info = readRuntimeInfo();
  if (!info) return null;
  const url = `http://127.0.0.1:${info.port}`;
  try {
    const health = await request<any>(`${url}/api/health`, 'GET', undefined, 1500);
    if (health?.app !== 'jsoncut') return null;
    return { url, pid: health.pid, projectPath: health.projectPath, clients: health.clients ?? 0 };
  } catch {
    return null;
  }
}

/** 运行中且正打开着这个工程的服务；写盘后的刷新、镜头渲染都归它管 */
export async function getServerFor(projectPath: string): Promise<RunningServer | null> {
  const server = await getRunningServer();
  return server && samePath(server.projectPath, projectPath) ? server : null;
}

function serverCommand(): string[] {
  // 从源码运行时必须起源码版服务，否则用到的会是上一次构建的旧产物
  if (import.meta.url.endsWith('.ts')) return ['--experimental-strip-types', path.join(ROOT_DIR, 'server', 'index.ts')];
  return [path.join(ROOT_DIR, 'dist-server', 'index.mjs')];
}

async function startServer(projectPath: string): Promise<RunningServer> {
  const logFile = path.join(getDataDir(), 'server.log');
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  // 输出必须落到文件：接管道的话，本进程一退出服务再打日志就会崩
  const fd = fs.openSync(logFile, 'w');
  const child = spawn(
    process.execPath,
    [...serverCommand(), '--port', '0', '--idle-exit', '30', '--project', projectPath],
    { cwd: ROOT_DIR, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] }
  );
  fs.closeSync(fd);
  let exited = false;
  child.on('exit', () => (exited = true));
  child.on('error', () => (exited = true));
  child.unref();

  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline && !exited) {
    const server = await getRunningServer();
    if (server && server.pid === child.pid) return server;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!exited) child.kill();
  let tail = '';
  try {
    tail = fs.readFileSync(logFile, 'utf-8').trim().split('\n').slice(-6).join('\n');
  } catch {
    // 日志读不到就只报启动失败
  }
  throw new CliError(`JsonCut 本地服务启动失败${tail ? `：\n${tail}` : ''}`, `运行 jsoncut doctor 检查环境，日志在 ${logFile}`);
}

/** hidden 只给 cmd 这类中转命令用：对窗口程序会让它的主窗口也一起隐藏 */
function launch(command: string, args: string[], hidden = false): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: hidden });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

function openBrowser(url: string): Promise<boolean> {
  if (process.platform === 'win32') return launch('cmd', ['/c', 'start', '', url], true);
  if (process.platform === 'darwin') return launch('open', [url]);
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return Promise.resolve(false);
  return launch('xdg-open', [url]);
}

export interface ShowResult {
  /** app=桌面窗口；browser=新开了浏览器；existing=已打开的界面切到了该工程；none=没有打开任何界面 */
  window: 'app' | 'browser' | 'existing' | 'none';
  url?: string;
}

export function windowText(shown: ShowResult): string {
  if (shown.window === 'app') return '窗口：已打开 JsonCut 桌面窗口';
  if (shown.window === 'browser') return `窗口：已在浏览器打开 ${shown.url}`;
  if (shown.window === 'existing') return `窗口：已打开的界面切换到了本工程（${shown.url}）`;
  return `窗口：未打开${shown.url ? `（服务已就绪，让用户访问 ${shown.url}）` : ''}`;
}

/** 让用户看到这个工程 */
export async function showProject(projectPath: string, opts: { noWindow?: boolean } = {}): Promise<ShowResult> {
  const noWindow = opts.noWindow || process.env.JSONCUT_NO_WINDOW === '1';
  const exe = path.join(ROOT_DIR, 'app', 'JsonCut.exe');
  // 桌面壳是单实例的：再次带路径启动就是「切到该工程并置前」
  if (!noWindow && process.platform === 'win32' && fs.existsSync(exe) && (await launch(exe, [projectPath]))) {
    return { window: 'app' };
  }
  let server = await getRunningServer();
  if (server) await request(`${server.url}/api/project/open`, 'POST', { path: projectPath });
  else server = await startServer(projectPath);
  if (noWindow) return { window: 'none', url: server.url };
  if (server.clients > 0) return { window: 'existing', url: server.url };
  return { window: (await openBrowser(server.url)) ? 'browser' : 'none', url: server.url };
}
