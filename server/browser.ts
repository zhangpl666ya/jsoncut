import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

/**
 * 极简 CDP 客户端：复用系统自带的 Edge / Chrome 无头渲染 HTML，
 * 避免为代码镜头和字幕渲染引入几百 MB 的浏览器依赖。
 */

export class BrowserNotFoundError extends Error {
  constructor() {
    super(
      '找不到可用的浏览器内核。请安装 Microsoft Edge 或 Google Chrome，或用环境变量 JSONCUT_BROWSER 指定可执行文件路径。'
    );
    this.name = 'BrowserNotFoundError';
  }
}

export function findBrowser(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.JSONCUT_BROWSER?.trim();
  if (explicit) return fs.existsSync(explicit) ? explicit : null;

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(
      (r): r is string => Boolean(r)
    );
    for (const root of roots) candidates.push(path.join(root, 'Microsoft/Edge/Application/msedge.exe'));
    for (const root of roots) candidates.push(path.join(root, 'Google/Chrome/Application/chrome.exe'));
  } else if (process.platform === 'darwin') {
    for (const app of ['Google Chrome', 'Microsoft Edge', 'Chromium']) {
      candidates.push(`/Applications/${app}.app/Contents/MacOS/${app}`);
    }
  } else {
    const names = ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium', 'chromium-browser'];
    for (const dir of (env.PATH || '').split(path.delimiter)) {
      for (const name of names) if (dir) candidates.push(path.join(dir, name));
    }
  }
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

interface Pending {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

class BrowserConnection {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<string, Set<(params: any) => void>>();
  private readonly ws: WebSocket;
  private readonly proc: ChildProcess;
  private readonly userDataDir: string;
  closed = false;
  private disposing: Promise<void> | null = null;

  constructor(ws: WebSocket, proc: ChildProcess, userDataDir: string) {
    this.ws = ws;
    this.proc = proc;
    this.userDataDir = userDataDir;
    ws.on('message', (raw) => this.onMessage(raw.toString()));
    ws.on('close', () => void this.dispose());
    ws.on('error', () => void this.dispose());
    proc.on('exit', () => void this.dispose());
  }

  private onMessage(raw: string) {
    const msg = JSON.parse(raw);
    if (msg.id) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message}${msg.error.data ? `: ${msg.error.data}` : ''}`));
      else p.resolve(msg.result);
      return;
    }
    const set = this.listeners.get(`${msg.sessionId ?? ''}:${msg.method}`);
    if (set) for (const fn of [...set]) fn(msg.params);
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    if (this.closed) return Promise.reject(new Error('浏览器内核已退出'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  on(sessionId: string, method: string, fn: (params: any) => void): () => void {
    const key = `${sessionId}:${method}`;
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** 结束内核并删除临时用户目录；可重复调用 */
  dispose(): Promise<void> {
    this.disposing ??= this.shutdown();
    return this.disposing;
  }

  private async shutdown(): Promise<void> {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error('浏览器内核已退出'));
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // ignore
    }
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      const exited = new Promise<void>((resolve) => this.proc.once('exit', () => resolve()));
      this.proc.kill();
      await exited;
    }
    // 主进程退出后子进程可能还在落盘，稍等重试；实在删不掉就留给系统清理临时目录
    for (let i = 0; i < 8; i++) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 120));
      }
    }
  }
}

export interface ScreenshotOptions {
  format: 'png' | 'jpeg';
  /** jpeg 质量，默认 92 */
  quality?: number;
  clip?: { x: number; y: number; width: number; height: number };
}

export interface BrowserPage {
  setViewport(opts: { width: number; height: number; transparent?: boolean }): Promise<void>;
  /** 必须在 goto 之前调用；脚本会先于页面自身脚本执行 */
  addInitScript(source: string): Promise<void>;
  /** 等待 load 事件与 document.fonts.ready */
  goto(url: string): Promise<void>;
  /** 执行表达式，自动 await Promise，返回可 JSON 序列化的值；页面抛错会转成 Error */
  evaluate<T = unknown>(expression: string): Promise<T>;
  screenshot(opts: ScreenshotOptions): Promise<Buffer>;
  /** 直接发送 CDP 命令 */
  send(method: string, params?: object): Promise<any>;
  /** 页面内未捕获异常与 console.error，供报错时附带 */
  readonly errors: string[];
  close(): Promise<void>;
}

async function launch(): Promise<BrowserConnection> {
  const exe = findBrowser();
  if (!exe) throw new BrowserNotFoundError();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-browser-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required',
    '--force-device-scale-factor=1',
    '--force-color-profile=srgb',
    '--font-render-hinting=none',
    '--hide-scrollbars',
    '--mute-audio',
  ];
  if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox');
  args.push('about:blank');

  const proc = spawn(exe, args, { windowsHide: true, stdio: 'ignore' });
  liveProc = proc;
  let spawnError: Error | null = null;
  proc.on('error', (err) => (spawnError = err));

  // 内核就绪后会把端口与路径写进该文件（比解析 stderr 更稳，Windows GUI 程序没有控制台输出）
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + 20_000;
  let endpoint = '';
  while (!endpoint) {
    if (spawnError) throw spawnError;
    if (proc.exitCode !== null) throw new Error(`浏览器内核启动失败（退出码 ${proc.exitCode}）：${exe}`);
    if (Date.now() > deadline) {
      proc.kill();
      throw new Error(`浏览器内核启动超时：${exe}`);
    }
    try {
      const [port, wsPath] = fs.readFileSync(portFile, 'utf-8').split('\n');
      if (port && wsPath) endpoint = `ws://127.0.0.1:${port.trim()}${wsPath.trim()}`;
    } catch {
      // 尚未写出
    }
    if (!endpoint) await new Promise((r) => setTimeout(r, 40));
  }

  const ws = new WebSocket(endpoint, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return new BrowserConnection(ws, proc, userDataDir);
}

let current: Promise<BrowserConnection> | null = null;
let liveProc: ChildProcess | null = null;
let openPages = 0;
let idleTimer: NodeJS.Timeout | null = null;
const IDLE_CLOSE_MS = 15_000;

function acquire(): Promise<BrowserConnection> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!current) {
    current = launch();
    current.catch(() => (current = null));
    process.once('exit', closeBrowserSync);
  }
  return current.then((conn) => {
    if (!conn.closed) return conn;
    current = null;
    return acquire();
  });
}

// 'exit' 事件里只能做同步操作：直接结束内核进程，避免留下孤儿进程
function closeBrowserSync() {
  liveProc?.kill();
}

/** 立即关闭共享内核。CLI 一次性命令结束前调用，否则进程要等空闲计时器。 */
export async function closeBrowser(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const pending = current;
  current = null;
  process.removeListener('exit', closeBrowserSync);
  const conn = await pending?.catch(() => null);
  await conn?.dispose();
}

/** 打开一个新标签页。多个页面共享同一个内核进程，最后一个关闭 15 秒后内核自动退出。 */
export async function openPage(): Promise<BrowserPage> {
  const conn = await acquire();
  openPages++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    openPages--;
    if (openPages === 0) {
      idleTimer = setTimeout(() => void closeBrowser(), IDLE_CLOSE_MS);
      idleTimer.unref();
    }
  };

  try {
    const { targetId } = await conn.send('Target.createTarget', {
      url: 'about:blank',
      // 共用窗口时只有前台标签页在出帧，多页并行截图会互相等
      newWindow: true,
    });
    const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method: string, params: object = {}) => conn.send(method, params, sessionId);
    const errors: string[] = [];

    conn.on(sessionId, 'Runtime.exceptionThrown', (p) => {
      errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '未知页面错误');
    });
    conn.on(sessionId, 'Runtime.consoleAPICalled', (p) => {
      if (p.type !== 'error') return;
      errors.push(p.args.map((a: any) => a.value ?? a.description ?? '').join(' '));
    });
    await Promise.all([send('Page.enable'), send('Runtime.enable')]);

    const evaluate = async <T>(expression: string): Promise<T> => {
      const res = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        throw new Error(d.exception?.description || d.text || '页面脚本执行失败');
      }
      return res.result?.value as T;
    };

    return {
      errors,
      send,
      evaluate,
      async setViewport({ width, height, transparent }) {
        await send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await send(
          'Emulation.setDefaultBackgroundColorOverride',
          transparent ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {}
        );
      },
      async addInitScript(source) {
        await send('Page.addScriptToEvaluateOnNewDocument', { source });
      },
      async goto(url) {
        const loaded = new Promise<void>((resolve) => {
          const off = conn.on(sessionId, 'Page.loadEventFired', () => {
            off();
            resolve();
          });
        });
        const res = await send('Page.navigate', { url });
        if (res.errorText) throw new Error(`无法打开页面 ${url}：${res.errorText}`);
        await loaded;
        await evaluate('document.fonts.ready.then(() => true)');
      },
      async screenshot({ format, quality = 92, clip }) {
        const res = await send('Page.captureScreenshot', {
          format,
          ...(format === 'jpeg' ? { quality } : {}),
          ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
          optimizeForSpeed: true,
        });
        return Buffer.from(res.data, 'base64');
      },
      async close() {
        if (released) return;
        try {
          await conn.send('Target.closeTarget', { targetId });
        } catch {
          // 内核可能已退出
        }
        release();
      },
    };
  } catch (err) {
    release();
    throw err;
  }
}
