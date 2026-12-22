/**
 * 给镜头页面供文件的本机小服务。
 *
 * 打开工程就会运行里面的 HTML，而工程可能来自别人。用 file:// 打开页面时，它能经由
 * fetch、iframe、弹窗、Worker 读到本机任何文件；改走 http 后浏览器禁止碰 file://，
 * 能读什么只由这里的 allowed() 决定：工程目录、镜头所在目录、模板目录，别处只放行图片、音视频与字体。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

/** 图片、音视频、字体：放在工程外也允许引用 */
export const MEDIA_FILE = /\.(png|jpe?g|gif|webp|avif|bmp|mp4|m4v|mov|webm|mp3|wav|m4a|ogg|woff2?|ttf|otf)$/i;

export interface SceneHost {
  /** 本机文件对应的页面地址；相对引用按目录结构自然解析 */
  url(file: string): string;
  /** 页面请求过的本机文件（含不存在的），即这个镜头的依赖 */
  readonly files: Set<string>;
  /** 因为在工程之外而拒绝的文件 */
  readonly denied: Set<string>;
  /** 把报错里的内部地址换回文件路径 */
  readable(text: string): string;
  close(): void;
}

interface Session {
  /** 允许读取的目录，前一半是原样路径，后一半是真实路径 */
  roots: string[];
  files: Set<string>;
  denied: Set<string>;
}

const sessions = new Map<string, Session>();
let server: Promise<number> | null = null;

function realPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    // 文件不存在：目录部分仍要还原（Windows 短文件名、macOS 的 /var），否则工程里缺的文件会被当成在工程外
    const dir = path.dirname(file);
    return dir === file ? file : path.join(realPath(dir), path.basename(file));
  }
}

function allowed(session: Session, file: string): boolean {
  const inside = (p: string) => session.roots.some((r) => p.startsWith(r));
  // 网络共享路径一碰就会让 Windows 带着登录凭据去连对方，不在允许目录里的直接拒绝
  if (file.startsWith('\\\\') && !inside(file)) return false;
  // 按真实路径判断，工程里的符号链接带不出去
  const real = realPath(file);
  return inside(real) || MEDIA_FILE.test(real);
}

const toUrlPath = (file: string) =>
  file
    .replace(/^\//, '')
    .split(path.sep)
    .map((s) => encodeURIComponent(s).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`))
    .join('/');

function fromUrlPath(urlPath: string): string | null {
  try {
    const parts = urlPath.split('/').map(decodeURIComponent);
    if (parts.some((p) => /[\\/\0]/.test(p))) return null;
    return path.resolve((path.sep === '/' ? '/' : '') + parts.join(path.sep));
  } catch {
    return null;
  }
}

function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
  const fail = (status: number) => {
    res.writeHead(status, { 'Cache-Control': 'no-store' });
    res.end();
  };
  const [, token, rest] = /^\/([0-9a-f]{32})\/([^?#]*)/.exec(req.url ?? '') ?? [];
  const session = sessions.get(token);
  const file = session && fromUrlPath(rest);
  if (!session || !file || (req.method !== 'GET' && req.method !== 'HEAD')) return fail(404);
  if (!allowed(session, file)) {
    session.denied.add(file);
    return fail(403);
  }
  session.files.add(file);
  let size: number;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return fail(404);
    size = stat.size;
  } catch {
    return fail(404);
  }

  const headers: http.OutgoingHttpHeaders = {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    // 改了 HTML 或素材马上重渲，不能吃到旧缓存
    'Cache-Control': 'no-store',
  };
  // 视频按帧定位依赖分段请求
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1);
  res.writeHead(range && headers['Content-Range'] ? 206 : 200, headers);
  if (req.method === 'HEAD' || size === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function listen(): Promise<number> {
  server ??= new Promise<number>((resolve, reject) => {
    const s = http.createServer(serve);
    s.once('error', (err) => {
      server = null;
      reject(err);
    });
    s.listen(0, '127.0.0.1', () => {
      // 不挡进程退出
      s.unref();
      resolve((s.address() as AddressInfo).port);
    });
  });
  return server;
}

/** 为一次渲染开一个会话；地址里的随机令牌让其他网页猜不到 */
export async function openSceneHost(roots: string[]): Promise<SceneHost> {
  const port = await listen();
  const token = crypto.randomBytes(16).toString('hex');
  const base = `http://127.0.0.1:${port}/${token}/`;
  const session: Session = {
    roots: [...roots.map((r) => path.resolve(r)), ...roots.map(realPath)].map((r) => r.replace(/[\\/]+$/, '') + path.sep),
    files: new Set(),
    denied: new Set(),
  };
  sessions.set(token, session);
  return {
    url: (file) => base + toUrlPath(path.resolve(file)),
    files: session.files,
    denied: session.denied,
    readable: (text) =>
      text.replace(new RegExp(`${base}([^\\s)'"]*)`, 'g'), (_m, p: string) => {
        try {
          return (path.sep === '/' ? '/' : '') + decodeURIComponent(p);
        } catch {
          return p;
        }
      }),
    close: () => void sessions.delete(token),
  };
}
