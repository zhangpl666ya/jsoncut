import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  ensureDemoProject,
  extractSingleFrameJpeg,
  extractVideoThumbnails,
  extractWaveformPeaks,
  renderClipProxy,
} from './ffmpeg.ts';
import {
  ExportConflictError,
  cancelExportJob,
  getActiveExportJob,
  getExportJob,
  getLatestExportJob,
  startExportJob,
} from './export-manager.ts';
import {
  extractMarkersFromSheet,
  importJsonSoundIntoProject,
  listJsonSoundItems,
  openInJsonSound,
  resolveArrangementScoreForAudio,
} from './aisound.ts';
import { detectCapCutTargets, exportProjectToCapCutDraft } from './capcut.ts';
import { exportScorePackageToJsonSound } from './jsonsound-export.ts';
import { ROOT_DIR, clearRuntimeInfo, getDataDir, getVersion, writeRuntimeInfo } from './paths.ts';
import { addMedia, createProject } from './project-ops.ts';
import type { RouteContext, RouteHandler } from './routes/context.ts';
import { handleRecordRoutes, isRecordingActive, resumeRecording } from './routes/record.ts';
import { handleSceneRoutes, isSceneRendering, settleScenes, watchScenes } from './routes/scenes.ts';
import { handleAiRoutes } from './routes/ai.ts';
import type { ExportPreset, ProjectData, RecentProjectItem } from './types.ts';

const DEMO_DIR = path.join(ROOT_DIR, 'demo');
const PROJECTS_DIR = path.join(ROOT_DIR, 'projects');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DATA_DIR = getDataDir();
const VERSION = getVersion();
const STARTED_AT = Date.now();
const RECENT_FILE = path.join(DATA_DIR, 'recent.json');

// Parse CLI args: --port <num> [--project <path>] [--idle-exit <minutes>] or positional <path.json>
let requestedPort = Number(process.env.PORT ?? 4173);
let requestedProject = process.env.JSONCUT_PROJECT || '';
// CLI 在后台拉起服务时带上：没有任何界面连接超过 N 分钟就自行退出，不留常驻进程
let idleExitMinutes = 0;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--port' && argv[i + 1]) {
    requestedPort = Number(argv[++i]);
  } else if (argv[i] === '--project' && argv[i + 1]) {
    requestedProject = argv[++i];
  } else if (argv[i] === '--idle-exit' && argv[i + 1]) {
    idleExitMinutes = Number(argv[++i]) || 0;
  } else if (!argv[i].startsWith('-') && argv[i].toLowerCase().endsWith('.json')) {
    requestedProject = argv[i];
  }
}

let activeProjectPath = path.join(DEMO_DIR, 'project.json');
let lastWrittenContent = '';
let hasProjectParseError = false;
let watcher: fs.FSWatcher | null = null;
let watchDebounce: NodeJS.Timeout | null = null;
const mediaDirWatchers = new Map<string, fs.FSWatcher>();
let mediaWatchDebounce: NodeJS.Timeout | null = null;
let lastMediaVersions: Record<string, number> = {};

function resolveAssetAbsPath(src: string, projectDir = path.dirname(activeProjectPath)): string {
  return path.isAbsolute(src) ? src : path.resolve(projectDir, src);
}

function inspectProjectMedia(project: ProjectData, projectDir = path.dirname(activeProjectPath)): {
  mediaVersions: Record<string, number>;
  autoScores: Record<string, string>;
  sheetMarkers: Record<string, import('./types.ts').TimelineMarker[]>;
  watchDirs: Set<string>;
  jsonSoundFiles: Set<string>;
} {
  const mediaVersions: Record<string, number> = {};
  const autoScores: Record<string, string> = {};
  const sheetMarkers: Record<string, import('./types.ts').TimelineMarker[]> = {};
  const watchDirs = new Set<string>();
  const jsonSoundFiles = new Set<string>();

  const recordFile = (key: string, absPath: string, isJsonSound = false) => {
    try {
      const dir = path.dirname(absPath);
      if (fs.existsSync(dir)) watchDirs.add(dir);
      if (fs.existsSync(absPath)) {
        const stat = fs.statSync(absPath);
        if (stat.size > 0) {
          mediaVersions[key] = Math.round(stat.mtimeMs);
        }
      }
      if (isJsonSound) jsonSoundFiles.add(key);
    } catch {
      // ignore inaccessible files
    }
  };

  for (const [assetId, asset] of Object.entries(project.assets || {})) {
    if (!asset?.src) continue;
    const absSrc = resolveAssetAbsPath(asset.src, projectDir);
    const detectedScore =
      asset.scoreSrc
        ? resolveAssetAbsPath(asset.scoreSrc, projectDir)
        : asset.type === 'audio'
          ? resolveArrangementScoreForAudio(absSrc)
          : null;

    const isJsAudio = Boolean(detectedScore || asset.sheetSrc);
    recordFile(asset.src, absSrc, isJsAudio);

    if (asset.sheetSrc) {
      const absSheet = resolveAssetAbsPath(asset.sheetSrc, projectDir);
      recordFile(asset.sheetSrc, absSheet, true);
      sheetMarkers[asset.sheetSrc] = extractMarkersFromSheet(absSheet);
    }
    if (detectedScore) {
      autoScores[assetId] = detectedScore;
      recordFile(detectedScore, detectedScore, true);
      sheetMarkers[detectedScore] = extractMarkersFromSheet(detectedScore);
    }
  }

  return { mediaVersions, autoScores, sheetMarkers, watchDirs, jsonSoundFiles };
}

function attachMediaWatchers(project?: ProjectData) {
  const proj = project ?? (() => {
    try {
      return readActiveProject();
    } catch {
      return null;
    }
  })();
  if (!proj) return;

  watchScenes(proj, routeContext);

  const { mediaVersions, watchDirs } = inspectProjectMedia(proj);
  lastMediaVersions = mediaVersions;

  // Close stale directory watchers
  for (const [dir, w] of mediaDirWatchers.entries()) {
    if (!watchDirs.has(dir)) {
      try {
        w.close();
      } catch {
        // ignore
      }
      mediaDirWatchers.delete(dir);
    }
  }

  // Attach watchers for all asset & linked JsonSound directories
  for (const dir of watchDirs) {
    if (mediaDirWatchers.has(dir)) continue;
    try {
      const w = fs.watch(dir, () => {
        if (mediaWatchDebounce) clearTimeout(mediaWatchDebounce);
        mediaWatchDebounce = setTimeout(() => {
          try {
            const current = readActiveProject();
            const next = inspectProjectMedia(current);
            const changedSources: string[] = [];
            let fromJsonSound = false;

            for (const [key, mtime] of Object.entries(next.mediaVersions)) {
              if (lastMediaVersions[key] !== mtime) {
                changedSources.push(key);
                if (next.jsonSoundFiles.has(key)) fromJsonSound = true;
              }
            }

            if (changedSources.length > 0) {
              lastMediaVersions = next.mediaVersions;
              console.log(
                `[JsonCut] Media hot-reload (${fromJsonSound ? 'JsonSound' : 'asset'}): ${changedSources.join(', ')}`
              );
              broadcast({
                type: 'media:updated',
                mediaVersions: next.mediaVersions,
                autoScores: next.autoScores,
                sheetMarkers: next.sheetMarkers,
                changedSources,
                fromJsonSound,
                timestamp: Date.now(),
              });
            }
          } catch {
            // ignore transient file lock while FFmpeg / JsonSound writes
          }
        }, 280);
      });
      w.on('error', () => {
        try {
          w.close();
        } catch {
          // ignore
        }
        mediaDirWatchers.delete(dir);
      });
      mediaDirWatchers.set(dir, w);
    } catch {
      // ignore unwatchable dir
    }
  }
}

const clients = new Set<WebSocket>();

function broadcast(payload: unknown) {
  const msg = JSON.stringify(payload);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

function readActiveProject(): ProjectData {
  const raw = fs.readFileSync(activeProjectPath, 'utf-8');
  return JSON.parse(raw) as ProjectData;
}

function writeActiveProject(data: ProjectData): string {
  const formatted = JSON.stringify(data, null, 2) + '\n';
  lastWrittenContent = formatted;
  hasProjectParseError = false;
  fs.writeFileSync(activeProjectPath, formatted, 'utf-8');
  touchRecentProject(activeProjectPath, data);
  return formatted;
}

function broadcastProject(project: ProjectData, mediaState = inspectProjectMedia(project)) {
  broadcast({
    type: 'project:external-update',
    project,
    path: activeProjectPath,
    mediaVersions: mediaState.mediaVersions,
    autoScores: mediaState.autoScores,
    sheetMarkers: mediaState.sheetMarkers,
    timestamp: Date.now(),
  });
}

function openProject(absPath: string) {
  const content = fs.readFileSync(absPath, 'utf-8');
  const project = JSON.parse(content) as ProjectData;
  activeProjectPath = absPath;
  lastWrittenContent = content;
  hasProjectParseError = false;
  touchRecentProject(activeProjectPath, project);
  attachWatcher();
  attachMediaWatchers(project);
  publishRuntimeInfo();
  const mediaState = inspectProjectMedia(project);
  broadcastProject(project, mediaState);
  return { project, mediaState };
}

let listeningPort = 0;

function publishRuntimeInfo() {
  if (!listeningPort) return;
  writeRuntimeInfo({
    app: 'jsoncut',
    pid: process.pid,
    port: listeningPort,
    url: `http://127.0.0.1:${listeningPort}`,
    projectPath: activeProjectPath,
    version: VERSION,
    startedAt: STARTED_AT,
  });
}

function readRecentProjectsRaw(): Array<{ path: string; updatedAt: number }> {
  try {
    if (!fs.existsSync(RECENT_FILE)) return [];
    const arr = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf-8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function touchRecentProject(projectPath: string, _data?: ProjectData) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const abs = path.resolve(projectPath);
    const list = readRecentProjectsRaw().filter(
      (x) => x.path.toLowerCase() !== abs.toLowerCase()
    );
    list.unshift({ path: abs, updatedAt: Date.now() });
    fs.writeFileSync(RECENT_FILE, JSON.stringify(list.slice(0, 30), null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

function listRecentProjects(): RecentProjectItem[] {
  const raw = readRecentProjectsRaw();
  // Always ensure current active project is included
  if (
    activeProjectPath &&
    !raw.some((r) => r.path.toLowerCase() === activeProjectPath.toLowerCase())
  ) {
    raw.unshift({ path: activeProjectPath, updatedAt: Date.now() });
  }

  return raw.map((item) => {
    const exists = fs.existsSync(item.path);
    if (!exists) {
      return {
        path: item.path,
        title: path.basename(path.dirname(item.path)) || path.basename(item.path),
        width: 1920,
        height: 1080,
        fps: 30,
        clipCount: 0,
        updatedAt: item.updatedAt,
        exists: false,
      };
    }
    try {
      const p = JSON.parse(fs.readFileSync(item.path, 'utf-8')) as ProjectData;
      const clipCount = Array.isArray(p.tracks)
        ? p.tracks.reduce((acc, t) => acc + (t.clips?.length || 0), 0)
        : 0;
      return {
        path: item.path,
        title: p.meta?.title || path.basename(item.path, '.json'),
        width: p.meta?.width || 1920,
        height: p.meta?.height || 1080,
        fps: p.meta?.fps || 30,
        clipCount,
        updatedAt: item.updatedAt,
        exists: true,
      };
    } catch {
      return {
        path: item.path,
        title: path.basename(item.path),
        width: 1920,
        height: 1080,
        fps: 30,
        clipCount: 0,
        updatedAt: item.updatedAt,
        exists: true,
      };
    }
  });
}

function attachWatcher() {
  if (watcher) {
    watcher.close();
    watcher = null;
  }
  const dir = path.dirname(activeProjectPath);
  const targetName = path.basename(activeProjectPath);

  watcher = fs.watch(dir, (_eventType, filename) => {
    if (filename && filename.toLowerCase() !== targetName.toLowerCase()) return;
    if (watchDebounce) clearTimeout(watchDebounce);
    watchDebounce = setTimeout(() => {
      try {
        if (!fs.existsSync(activeProjectPath)) return;
        const content = fs.readFileSync(activeProjectPath, 'utf-8');
        if (content === lastWrittenContent) {
          if (hasProjectParseError) {
            hasProjectParseError = false;
            broadcast({
              type: 'project:error',
              path: activeProjectPath,
              error: null,
              timestamp: Date.now(),
            });
          }
          return;
        }
        let project: ProjectData;
        try {
          project = JSON.parse(content) as ProjectData;
        } catch (parseErr) {
          hasProjectParseError = true;
          const message = (parseErr as Error).message || 'Invalid JSON';
          console.warn('[JsonCut] Invalid project.json:', message);
          broadcast({
            type: 'project:error',
            path: activeProjectPath,
            error: message,
            timestamp: Date.now(),
          });
          return;
        }
        hasProjectParseError = false;
        lastWrittenContent = content;
        attachMediaWatchers(project);
        const mediaState = inspectProjectMedia(project);
        console.log(`[JsonCut] External edit detected -> hot reloading ${targetName}`);
        broadcast({
          type: 'project:external-update',
          project,
          path: activeProjectPath,
          mediaVersions: mediaState.mediaVersions,
          autoScores: mediaState.autoScores,
          sheetMarkers: mediaState.sheetMarkers,
          timestamp: Date.now(),
        });
      } catch (err) {
        console.warn('[JsonCut] Watcher read error:', (err as Error).message);
      }
    }, 90);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(data));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

const routeContext: RouteContext = {
  getProjectPath: () => activeProjectPath,
  readProject: readActiveProject,
  commitProject(project) {
    writeActiveProject(project);
    attachMediaWatchers(project);
    broadcastProject(project);
  },
  openProject(absPath) {
    openProject(absPath);
  },
  broadcast,
  sendJson,
  async readJson<T>(req: http.IncomingMessage) {
    const raw = await readBody(req);
    return (raw.trim() ? JSON.parse(raw) : {}) as T;
  },
  resolveSrc: (src) => resolveAssetAbsPath(src),
};

const FEATURE_ROUTES: RouteHandler[] = [handleRecordRoutes, handleSceneRoutes, handleAiRoutes];

/** npm run dev 时界面由 Vite 提供，经代理转发到本服务 */
const DEV_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);
const RUNNING_FROM_SOURCE = import.meta.url.endsWith('.ts');
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLocalUrl(value: string): boolean {
  try {
    return LOCAL_HOSTNAMES.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * 服务能读本机文件、录屏、写工程，所以只接受本机页面与本机程序的请求：
 * 挡掉用户浏览器里其他网站发来的跨站请求，以及把域名解析到 127.0.0.1 的 DNS 重绑定。
 */
function isTrustedRequest(req: http.IncomingMessage): boolean {
  if (!isLocalUrl(`http://${req.headers.host ?? ''}`)) return false;
  // 用户从别的网页点开 JsonCut 的地址：只放行整页打开首页，不含任何数据
  if (req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-dest'] === 'document') return true;
  const { origin } = req.headers;
  // 其他端口上的本机页面也不可信：代码镜头里的页面就跑在本机的另一个端口上
  if (origin && origin !== `http://${req.headers.host}` && !(DEV_ORIGINS.has(origin) && RUNNING_FROM_SOURCE)) return false;
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
  };
  return map[ext] || 'application/octet-stream';
}

function serveMedia(req: http.IncomingMessage, res: http.ServerResponse, srcParam: string) {
  const projectDir = path.dirname(activeProjectPath);
  const absPath = path.isAbsolute(srcParam) ? srcParam : path.resolve(projectDir, srcParam);

  if (!fs.existsSync(absPath)) {
    res.writeHead(404);
    res.end('Media file not found');
    return;
  }

  const stat = fs.statSync(absPath);
  const fileSize = stat.size;
  const contentType = getMimeType(absPath);
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    const chunkSize = end - start + 1;

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(absPath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(absPath).pipe(res);
  }
}

function serveStaticFrontend(pathname: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) return false;

  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  let target = path.resolve(DIST_DIR, rel);
  if (!target.startsWith(DIST_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(DIST_DIR, 'index.html');
  }

  const buf = fs.readFileSync(target);
  res.writeHead(200, {
    'Content-Type': getMimeType(target),
    'Content-Length': buf.length,
  });
  res.end(buf);
  return true;
}

async function start() {
  const defaultDemo = await ensureDemoProject(DEMO_DIR);
  if (requestedProject && fs.existsSync(path.resolve(requestedProject))) {
    activeProjectPath = path.resolve(requestedProject);
  } else {
    activeProjectPath = defaultDemo;
  }
  lastWrittenContent = fs.readFileSync(activeProjectPath, 'utf-8');
  touchRecentProject(activeProjectPath);
  attachWatcher();
  attachMediaWatchers();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (!isTrustedRequest(req)) {
      sendJson(res, 403, { error: '仅允许本机访问' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,PUT,POST,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    try {
      if (url.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          app: 'jsoncut',
          version: VERSION,
          pid: process.pid,
          projectPath: activeProjectPath,
          clients: clients.size,
          appDir: ROOT_DIR,
        });
        return;
      }

      // 桌面壳是单实例：不带参数再运行一次，只会把已有窗口恢复到前台
      if (url.pathname === '/api/app/focus' && req.method === 'POST') {
        const exe = path.join(ROOT_DIR, 'app', 'JsonCut.exe');
        const ok = process.platform === 'win32' && fs.existsSync(exe);
        if (ok) {
          const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
          child.on('error', () => {});
          child.unref();
        }
        sendJson(res, 200, { ok });
        return;
      }

      if (url.pathname === '/api/project' && req.method === 'GET') {
        const project = readActiveProject();
        const mediaState = inspectProjectMedia(project);
        sendJson(res, 200, {
          project,
          path: activeProjectPath,
          mediaVersions: mediaState.mediaVersions,
          autoScores: mediaState.autoScores,
          sheetMarkers: mediaState.sheetMarkers,
        });
        return;
      }

      if (url.pathname === '/api/media/versions' && req.method === 'GET') {
        const project = readActiveProject();
        const mediaState = inspectProjectMedia(project);
        sendJson(res, 200, {
          mediaVersions: mediaState.mediaVersions,
          autoScores: mediaState.autoScores,
          sheetMarkers: mediaState.sheetMarkers,
        });
        return;
      }

      if (url.pathname === '/api/project' && req.method === 'PUT') {
        const raw = await readBody(req);
        const parsed = JSON.parse(raw) as ProjectData;
        writeActiveProject(parsed);
        attachMediaWatchers(parsed);
        sendJson(res, 200, { ok: true, path: activeProjectPath });
        return;
      }

      if (url.pathname === '/api/project/open' && req.method === 'POST') {
        const raw = await readBody(req);
        const { path: nextPath } = JSON.parse(raw) as { path: string };
        const resolved = path.resolve(nextPath);
        if (!fs.existsSync(resolved)) {
          sendJson(res, 404, { error: `文件不存在: ${resolved}` });
          return;
        }
        const { project, mediaState } = openProject(resolved);
        sendJson(res, 200, {
          project,
          path: activeProjectPath,
          mediaVersions: mediaState.mediaVersions,
          autoScores: mediaState.autoScores,
          sheetMarkers: mediaState.sheetMarkers,
        });
        return;
      }

      if (url.pathname === '/api/projects/recent' && req.method === 'GET') {
        sendJson(res, 200, { items: listRecentProjects(), activePath: activeProjectPath });
        return;
      }

      if (url.pathname === '/api/projects/recent/remove' && req.method === 'POST') {
        const raw = await readBody(req);
        const { path: targetPath } = JSON.parse(raw) as { path: string };
        const filtered = readRecentProjectsRaw().filter(
          (x) => x.path.toLowerCase() !== path.resolve(targetPath).toLowerCase()
        );
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(RECENT_FILE, JSON.stringify(filtered, null, 2), 'utf-8');
        sendJson(res, 200, { ok: true, items: listRecentProjects() });
        return;
      }

      if (url.pathname === '/api/project/create' && req.method === 'POST') {
        const raw = await readBody(req);
        const body = JSON.parse(raw) as {
          title?: string;
          width?: number;
          height?: number;
          fps?: number;
        };
        const title = (body.title || '未命名工程').trim() || '未命名工程';
        const safeDirName =
          title.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_').slice(0, 40) +
          '_' +
          Date.now().toString(36).slice(-4);
        const projDir = path.join(PROJECTS_DIR, safeDirName);
        fs.mkdirSync(path.join(projDir, 'media'), { recursive: true });
        const projPath = path.join(projDir, 'project.json');
        const blank = createProject({ title, width: body.width, height: body.height, fps: body.fps });
        const formatted = JSON.stringify(blank, null, 2) + '\n';
        fs.writeFileSync(projPath, formatted, 'utf-8');
        openProject(projPath);
        sendJson(res, 200, { ok: true, project: blank, path: activeProjectPath });
        return;
      }

      if (url.pathname === '/api/frame' && req.method === 'GET') {
        const src = url.searchParams.get('src');
        const t = Math.max(0, Number(url.searchParams.get('t') || 0) || 0);
        if (!src) {
          res.writeHead(400);
          res.end('Missing src');
          return;
        }
        const projectDir = path.dirname(activeProjectPath);
        const absPath = path.isAbsolute(src) ? src : path.resolve(projectDir, src);
        if (!fs.existsSync(absPath)) {
          res.writeHead(404);
          res.end('File not found');
          return;
        }
        const buf = await extractSingleFrameJpeg(absPath, t);
        if (!buf.length) {
          res.writeHead(404);
          res.end('Unable to extract frame');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(buf);
        return;
      }

      if (url.pathname === '/api/thumbnails' && req.method === 'GET') {
        const src = url.searchParams.get('src');
        const count = Math.max(4, Math.min(18, Number(url.searchParams.get('count') || 10)));
        if (!src) {
          sendJson(res, 400, { error: 'Missing src' });
          return;
        }
        const projectDir = path.dirname(activeProjectPath);
        const absPath = path.isAbsolute(src) ? src : path.resolve(projectDir, src);
        if (!fs.existsSync(absPath)) {
          sendJson(res, 404, { error: 'File not found' });
          return;
        }
        const result = await extractVideoThumbnails(absPath, count);
        sendJson(res, 200, result);
        return;
      }

      if (url.pathname === '/api/assets/status' && req.method === 'GET') {
        const project = readActiveProject();
        const projectDir = path.dirname(activeProjectPath);
        const status: Record<string, boolean> = {};
        for (const [id, asset] of Object.entries(project.assets || {})) {
          const abs = path.isAbsolute(asset.src)
            ? asset.src
            : path.resolve(projectDir, asset.src);
          status[id] = fs.existsSync(abs);
        }
        sendJson(res, 200, { status });
        return;
      }

      if (url.pathname === '/api/assets/prune' && req.method === 'POST') {
        const project = readActiveProject();
        const usedIds = new Set<string>();
        for (const t of project.tracks) {
          for (const c of t.clips) {
            if (c.assetId) usedIds.add(c.assetId);
          }
        }
        const nextAssets: ProjectData['assets'] = {};
        let removed = 0;
        for (const [id, asset] of Object.entries(project.assets)) {
          if (usedIds.has(id)) nextAssets[id] = asset;
          else removed++;
        }
        const nextProject: ProjectData = { ...project, assets: nextAssets };
        writeActiveProject(nextProject);
        broadcast({
          type: 'project:external-update',
          project: nextProject,
          path: activeProjectPath,
          timestamp: Date.now(),
        });
        sendJson(res, 200, { ok: true, removed, project: nextProject });
        return;
      }

      if ((url.pathname === '/api/jsonsound/list' || url.pathname === '/api/aisound/list') && req.method === 'GET') {
        const items = listJsonSoundItems();
        sendJson(res, 200, { items });
        return;
      }

      if ((url.pathname === '/api/jsonsound/import' || url.pathname === '/api/aisound/import') && req.method === 'POST') {
        const raw = await readBody(req);
        const opts = JSON.parse(raw);
        const current = readActiveProject();
        const result = await importJsonSoundIntoProject(current, opts);
        writeActiveProject(result.project);
        attachMediaWatchers(result.project);
        const mediaState = inspectProjectMedia(result.project);
        broadcast({
          type: 'project:external-update',
          project: result.project,
          path: activeProjectPath,
          mediaVersions: mediaState.mediaVersions,
          autoScores: mediaState.autoScores,
          sheetMarkers: mediaState.sheetMarkers,
          timestamp: Date.now(),
        });
        sendJson(res, 200, {
          ok: true,
          project: result.project,
          clipId: result.clipId,
          markerCount: result.markerCount,
          duration: result.duration,
        });
        return;
      }

      if (url.pathname === '/api/jsonsound/sheet' && req.method === 'GET') {
        const src = url.searchParams.get('src');
        if (!src) {
          sendJson(res, 200, { markers: [] });
          return;
        }
        const projectDir = path.dirname(activeProjectPath);
        const absPath = path.isAbsolute(src) ? src : path.resolve(projectDir, src);
        const markers = extractMarkersFromSheet(absPath);
        sendJson(res, 200, { markers });
        return;
      }

      if (url.pathname === '/api/waveform' && req.method === 'GET') {
        const src = url.searchParams.get('src');
        const buckets = Math.max(60, Math.min(800, Number(url.searchParams.get('buckets') || 320)));
        if (!src) {
          sendJson(res, 400, { error: 'Missing src' });
          return;
        }
        const projectDir = path.dirname(activeProjectPath);
        const absPath = path.isAbsolute(src) ? src : path.resolve(projectDir, src);
        if (!fs.existsSync(absPath)) {
          sendJson(res, 404, { error: 'File not found' });
          return;
        }
        const result = await extractWaveformPeaks(absPath, buckets);
        sendJson(res, 200, result);
        return;
      }

      if (url.pathname === '/api/media/import' && req.method === 'POST') {
        const raw = await readBody(req);
        const opts = JSON.parse(raw) as { filePath: string; start?: number };
        const current = readActiveProject();
        const result = await addMedia(current, {
          filePath: opts.filePath,
          projectDir: path.dirname(activeProjectPath),
          at: opts.start,
        });
        routeContext.commitProject(result.project);
        const clipId = result.clipIds[0];
        const clip = result.project.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
        sendJson(res, 200, {
          ok: true,
          project: result.project,
          clipId,
          kind: result.project.assets[clip?.assetId ?? '']?.type,
        });
        return;
      }

      if (url.pathname === '/api/media' && req.method === 'GET') {
        const src = url.searchParams.get('src');
        if (!src) {
          res.writeHead(400);
          res.end('Missing src');
          return;
        }
        serveMedia(req, res, src);
        return;
      }

      if (url.pathname === '/api/proxy' && req.method === 'POST') {
        const raw = await readBody(req);
        const body = JSON.parse(raw) as {
          src: string;
          trimStart?: number;
          duration: number;
          speed?: number;
          ffmpegFilter?: string;
        };
        const projectDir = path.dirname(activeProjectPath);
        const absSrc = path.isAbsolute(body.src) ? body.src : path.resolve(projectDir, body.src);
        if (!fs.existsSync(absSrc)) {
          sendJson(res, 404, { error: 'Source file not found' });
          return;
        }
        const proxyPath = await renderClipProxy({
          absSrc,
          trimStart: body.trimStart ?? 0,
          duration: body.duration,
          speed: body.speed ?? 1,
          ffmpegFilter: body.ffmpegFilter ?? '',
        });
        sendJson(res, 200, {
          ok: true,
          proxyPath,
          proxyUrl: `/api/media?src=${encodeURIComponent(proxyPath)}`,
        });
        return;
      }

      if (url.pathname === '/api/jsonsound/send' && req.method === 'POST') {
        const project = readActiveProject();
        const projectDir = path.dirname(activeProjectPath);
        const result = await exportScorePackageToJsonSound(project, projectDir);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (url.pathname === '/api/jsonsound/open' && req.method === 'POST') {
        const raw = await readBody(req);
        const body = raw ? (JSON.parse(raw) as { path?: string }) : {};
        if (!body.path || !body.path.trim()) {
          sendJson(res, 400, { ok: false, error: '缺少目标文件路径 (path)' });
          return;
        }
        try {
          const projectDir = path.dirname(activeProjectPath);
          const result = openInJsonSound(body.path, projectDir);
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, 404, { ok: false, error: (err as Error).message });
        }
        return;
      }

      if (url.pathname === '/api/capcut/targets' && req.method === 'GET') {
        sendJson(res, 200, { targets: detectCapCutTargets() });
        return;
      }

      if (url.pathname === '/api/capcut/export' && req.method === 'POST') {
        const raw = await readBody(req);
        const body = raw ? (JSON.parse(raw) as { target?: 'capcut' | 'jianying' }) : {};
        const project = readActiveProject();
        const projectDir = path.dirname(activeProjectPath);
        const result = await exportProjectToCapCutDraft(
          project,
          projectDir,
          body.target || 'capcut'
        );
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (url.pathname === '/api/reveal' && req.method === 'POST') {
        const raw = await readBody(req);
        const { path: targetPath } = JSON.parse(raw) as { path: string };
        if (targetPath && fs.existsSync(targetPath)) {
          const isDir = fs.statSync(targetPath).isDirectory();
          const args = isDir ? [targetPath] : [`/select,${targetPath}`];
          spawn('explorer.exe', args, { detached: true, stdio: 'ignore' }).unref();
          sendJson(res, 200, { ok: true });
        } else {
          sendJson(res, 404, { error: '路径不存在' });
        }
        return;
      }

      if (url.pathname === '/api/export' && req.method === 'POST') {
        const activeJob = getActiveExportJob();
        if (activeJob) {
          sendJson(res, 409, { error: '已有导出任务正在进行', job: activeJob });
          return;
        }
        const raw = await readBody(req);
        const body = raw ? (JSON.parse(raw) as { preset?: ExportPreset }) : {};
        const preset: ExportPreset = body.preset || 'standard';
        const project = readActiveProject();
        const projectDir = path.dirname(activeProjectPath);
        const safeTitle = (project.meta.title || 'export').replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const outputPath = path.join(projectDir, 'exports', `${safeTitle}_${preset}_${stamp}.mp4`);

        try {
          const job = startExportJob(project, projectDir, outputPath, preset, broadcast, (signal, onProgress) =>
            settleScenes(routeContext, signal, onProgress)
          );
          sendJson(res, 202, {
            ok: true,
            async: true,
            jobId: job.jobId,
            status: job.status,
            stage: job.stage,
            stageLabel: job.stageLabel,
            percent: job.percent,
            outputPath: job.outputPath,
            job,
          });
        } catch (err) {
          if (err instanceof ExportConflictError) {
            sendJson(res, 409, { error: err.message, job: err.activeJob });
            return;
          }
          throw err;
        }
        return;
      }

      if (url.pathname === '/api/export/status' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, job: getLatestExportJob() });
        return;
      }

      if (url.pathname === '/api/export/cancel' && req.method === 'POST') {
        const result = cancelExportJob(undefined, broadcast);
        if (!result.found || !result.job) {
          sendJson(res, 404, { error: '当前没有正在进行的导出任务' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          jobId: result.job.jobId,
          status: result.job.status,
          job: result.job,
        });
        return;
      }

      const exportCancelMatch = url.pathname.match(/^\/api\/export\/([^/]+)\/cancel$/);
      if (exportCancelMatch && req.method === 'POST') {
        const jobId = decodeURIComponent(exportCancelMatch[1]);
        const result = cancelExportJob(jobId, broadcast);
        if (!result.found || !result.job) {
          sendJson(res, 404, { error: '导出任务不存在' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          jobId: result.job.jobId,
          status: result.job.status,
          job: result.job,
        });
        return;
      }

      const exportIdMatch = url.pathname.match(/^\/api\/export\/([^/]+)$/);
      if (exportIdMatch && req.method === 'GET') {
        const jobId = decodeURIComponent(exportIdMatch[1]);
        const job = getExportJob(jobId);
        if (!job) {
          sendJson(res, 404, { error: '导出任务不存在' });
          return;
        }
        sendJson(res, 200, { ok: true, job });
        return;
      }

      if (exportIdMatch && req.method === 'DELETE') {
        const jobId = decodeURIComponent(exportIdMatch[1]);
        const result = cancelExportJob(jobId, broadcast);
        if (!result.found || !result.job) {
          sendJson(res, 404, { error: '导出任务不存在' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          jobId: result.job.jobId,
          status: result.job.status,
          job: result.job,
        });
        return;
      }

      for (const handle of FEATURE_ROUTES) {
        if (await handle(req, res, url, routeContext)) return;
      }

      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        if (serveStaticFrontend(url.pathname, res)) return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      console.error('[JsonCut Server Error]', err);
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: (err as Error).message });
    }
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ req }: { req: http.IncomingMessage }) => isTrustedRequest(req),
  });
  let lastClientAt = Date.now();
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => {
      clients.delete(ws);
      lastClientAt = Date.now();
    });
  });

  if (idleExitMinutes > 0) {
    setInterval(() => {
      const busy = clients.size > 0 || getActiveExportJob() !== null || isRecordingActive() || isSceneRendering();
      if (busy) lastClientAt = Date.now();
      else if (Date.now() - lastClientAt > idleExitMinutes * 60_000) process.exit(0);
    }, 15_000).unref();
  }

  server.listen(requestedPort, '127.0.0.1', () => {
    const addr = server.address() as AddressInfo;
    const actualUrl = `http://127.0.0.1:${addr.port}`;
    listeningPort = addr.port;
    publishRuntimeInfo();
    console.log(`JSONCUT_READY ${actualUrl}`);
    console.log(`[JsonCut] Bridge server running at ${actualUrl}`);
    console.log(`[JsonCut] Watching project: ${activeProjectPath}`);
    resumeRecording(routeContext);
  });
}

process.on('exit', () => clearRuntimeInfo(process.pid));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => process.exit(0));
}

start().catch((err) => {
  console.error('[JsonCut] Failed to start:', err);
  process.exit(1);
});
