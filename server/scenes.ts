import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from './browser.ts';
import type { BrowserPage, ScreenshotOptions } from './browser.ts';
import { getFfmpegPath } from './ffmpeg.ts';
import { ROOT_DIR } from './paths.ts';
import { MEDIA_FILE, openSceneHost, type SceneHost } from './scene-host.ts';
import type { ProjectData, SceneSpec } from './types.ts';

export interface SceneTemplate {
  name: string;
  title: string;
  description: string;
  /** 推荐时长（秒） */
  duration: number;
  /** 可直接照抄改写的示例参数 */
  props: Record<string, unknown>;
  /** 参数说明，键与 props 对应 */
  propsHelp: Record<string, string>;
}

export interface RenderSceneOptions {
  spec: SceneSpec;
  projectDir: string;
  /** 工程 meta，补齐 spec 缺省的尺寸与帧率 */
  meta: ProjectData['meta'];
  outputPath: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/** 渲染行为有变化时递增，让旧缓存失效 */
const ENGINE_VERSION = 1;
const MAX_DEPS = 200;
const MAX_HASHED_BYTES = 8 * 1024 * 1024;
const MAX_DURATION = 600;
const STEP_TIMEOUT_MS = 30_000;

const TEMPLATE_DIR = path.join(ROOT_DIR, 'templates', 'scenes');

export function listSceneTemplates(): SceneTemplate[] {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(TEMPLATE_DIR, 'index.json'), 'utf-8');
  } catch {
    return [];
  }
  const list = JSON.parse(raw);
  return Array.isArray(list) ? list : [];
}

/** 把 spec.src（含 template:<name>）解析为 HTML 绝对路径；找不到抛出可读错误 */
export function resolveSceneHtml(spec: SceneSpec, projectDir: string): string {
  const src = spec.src?.trim();
  if (!src) throw new Error('代码镜头缺少 src：请填 HTML 文件路径或 template:<模板名>。');
  if (src.startsWith('template:')) {
    const name = src.slice('template:'.length);
    const file = path.join(TEMPLATE_DIR, `${name}.html`);
    if (/^[\w-]+$/.test(name) && fs.existsSync(file)) return file;
    const names = listSceneTemplates().map((t) => t.name);
    throw new Error(`没有名为「${name}」的镜头模板。可用模板：${names.join('、') || '（暂无）'}`);
  }
  const file = path.resolve(projectDir, src);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`找不到镜头 HTML：${file}。请先写好该文件，或改用 template:<模板名>。`);
  }
  return file;
}

interface Settings {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  props: Record<string, unknown>;
}

function settingsOf(spec: SceneSpec, meta: ProjectData['meta']): Settings {
  const even = (v: number) => Math.max(16, Math.min(7680, Math.round(v / 2) * 2));
  const width = even(Number(spec.width ?? meta.width ?? 1920));
  const height = even(Number(spec.height ?? meta.height ?? 1080));
  const fps = Number(spec.fps ?? meta.fps ?? 30);
  const duration = Number(spec.duration);
  if (!(duration > 0 && duration <= MAX_DURATION)) {
    throw new Error(`镜头时长无效：${spec.duration}。请填 0 到 ${MAX_DURATION} 之间的秒数。`);
  }
  if (!(fps >= 1 && fps <= 120)) throw new Error(`镜头帧率无效：${fps}。请填 1 到 120。`);
  return { width, height, fps, duration, frames: Math.max(1, Math.round(duration * fps)), props: spec.props ?? {} };
}

// ---------------------------------------------------------------- 缓存

interface CacheRecord {
  engine: number;
  key: string;
  /** 页面实际加载过的本地文件 → 指纹；缺失文件记为 missing，补上后会触发重渲 */
  deps: Record<string, string>;
  errors: string[];
}

const sha = (data: crypto.BinaryLike) => crypto.createHash('sha256').update(data).digest('hex');

function fingerprint(file: string): string {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return 'missing';
    return stat.size <= MAX_HASHED_BYTES ? sha(fs.readFileSync(file)) : `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

const ASSET_PATH = /\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|webm|mov|woff2?|ttf|otf|json|css|js)$/i;

/** 把 props 里的一个字符串认作本机文件路径；不像路径返回 null */
function localFile(value: string, baseDir: string): string | null {
  if (value.length > 500 || value.includes('\n')) return null;
  try {
    if (value.startsWith('file:')) return fileURLToPath(value);
  } catch {
    return null;
  }
  if (/^[a-z][\w+.-]+:/i.test(value) || !ASSET_PATH.test(value)) return null;
  return path.resolve(baseDir, value);
}

function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  }
  return value;
}

/**
 * 找出 props 里指向本机文件的值；给了 host 就换成页面能访问的地址。
 * 内置模板住在安装目录，相对路径要按工程目录解析才找得到用户的文件；用户自己的页面里相对路径本来就能用。
 */
function prepareProps(spec: SceneSpec, html: string, projectDir: string, host?: SceneHost) {
  const template = spec.src.trim().startsWith('template:');
  const files = new Set<string>();
  const props = mapStrings(spec.props ?? {}, (value) => {
    const file = localFile(value, template ? projectDir : path.dirname(html));
    if (!file) return value;
    files.add(file);
    // 只换图片、音视频：代码模板里 "app.js" 这样的标题只是文字
    const linkable = template || path.isAbsolute(value) || value.startsWith('file:');
    return host && linkable && MEDIA_FILE.test(file) && fs.existsSync(file) ? host.url(file) : value;
  }) as Record<string, unknown>;
  return { props, files: [...files] };
}

function sceneKey(html: string, spec: SceneSpec, projectDir: string, s: Settings): string {
  const { width, height, fps, duration } = s;
  const files = prepareProps(spec, html, projectDir).files.map((f) => [f, fingerprint(f)]);
  return sha(
    JSON.stringify([ENGINE_VERSION, html, width, height, fps, duration, spec.props ?? {}, files, fs.readFileSync(html, 'utf-8')])
  );
}

function readCache(outputPath: string): CacheRecord | null {
  try {
    const rec = JSON.parse(fs.readFileSync(`${outputPath}.json`, 'utf-8')) as CacheRecord;
    return rec && rec.engine === ENGINE_VERSION && rec.deps ? rec : null;
  } catch {
    return null;
  }
}

function isFresh(cache: CacheRecord | null, key: string, outputPath: string): boolean {
  if (!cache || cache.key !== key || !fs.existsSync(outputPath)) return false;
  return Object.entries(cache.deps).every(([file, print]) => fingerprint(file) === print);
}

/** 渲染指纹（HTML、参数、依赖文件）与产物状态；监听方据此判断要不要重渲 */
export function inspectScene(
  spec: SceneSpec,
  projectDir: string,
  meta: ProjectData['meta'],
  outputPath: string
): { key: string; fresh: boolean; errors: string[]; watchFiles: string[] } {
  const html = resolveSceneHtml(spec, projectDir);
  const settings = settingsOf(spec, meta);
  const base = sceneKey(html, spec, projectDir, settings);
  const cache = readCache(outputPath);
  const deps = Object.keys(cache?.deps ?? {});
  return {
    key: sha(base + deps.map(fingerprint).join()),
    fresh: isFresh(cache, base, outputPath),
    errors: cache?.errors ?? [],
    watchFiles: [html, ...deps, ...prepareProps(spec, html, projectDir).files],
  };
}

/** 上次渲染时页面报的错（渲染本身已完成） */
export function readSceneErrors(outputPath: string): string[] {
  return readCache(outputPath)?.errors ?? [];
}

// ---------------------------------------------------------------- 页面内虚拟时钟

/**
 * 先于页面脚本执行。时间只由渲染器推进：定时器、rAF、Date、CSS/WAAPI 动画、音视频都跟着它走，
 * Math.random 固定种子，保证两次渲染、多页并行都得到同样的画面。
 */
const RUNTIME = String.raw`(() => {
  if (window.top !== window) return;
  const CFG = __CFG__;
  window.JSONCUT = CFG;

  const RealDate = Date;
  const realTimeout = window.setTimeout.bind(window);
  const realRaf = window.requestAnimationFrame.bind(window);
  const realFetch = window.fetch.bind(window);
  const nativePause = HTMLMediaElement.prototype.pause;
  const EPOCH = RealDate.UTC(2025, 0, 1);
  let now = 0;
  // 就绪前画面时间停在 0，loadClock 只用来决定加载期定时器的先后
  let loadClock = 0;
  let started = false;
  let seq = 0;
  let pendingNet = 0;
  const timers = new Map();
  let rafs = new Map();
  const errors = [];
  const fatal = [];

  const channel = new MessageChannel();
  const waiting = [];
  channel.port1.onmessage = () => waiting.shift()();
  const yieldTask = () => new Promise((r) => { waiting.push(r); channel.port2.postMessage(0); });
  const realSleep = (ms) => new Promise((r) => realTimeout(r, ms));
  const paint = () => new Promise((r) => { realRaf(() => realRaf(r)); realTimeout(r, 250); });
  const within = (p, ms) => Promise.race([p, realSleep(ms).then(() => 'timeout')]);

  const describe = (e) => (e && (e.stack || e.message)) || String(e);
  const report = (e) => { errors.push(describe(e)); fatal.push(describe(e)); };
  window.addEventListener('error', (ev) => {
    const el = ev.target;
    if (el && el !== window) {
      const url = el.currentSrc || el.src || el.href;
      if (url) errors.push('资源加载失败：' + url);
      return;
    }
    const msg = ev.error ? describe(ev.error) : ev.message + ' (' + ev.filename + ':' + ev.lineno + ')';
    errors.push(msg);
    fatal.push(msg);
  }, true);
  window.addEventListener('unhandledrejection', (ev) => report(ev.reason));

  const addTimer = (fn, delay, args, repeat) => {
    const id = ++seq;
    const d = Math.max(repeat ? 1 : 0, Number(delay) || 0);
    timers.set(id, { id, at: (started ? now : loadClock) + d, delay: d, every: repeat ? d : 0, fn, args });
    return id;
  };
  window.setTimeout = (fn, delay, ...args) => addTimer(fn, delay, args, false);
  window.setInterval = (fn, delay, ...args) => addTimer(fn, delay, args, true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestIdleCallback = (fn) => addTimer(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1, [], false);
  window.cancelIdleCallback = window.clearTimeout;
  window.requestAnimationFrame = (fn) => { const id = ++seq; rafs.set(id, fn); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });

  function VDate(...args) {
    if (!new.target) return new RealDate(EPOCH + now).toString();
    return Reflect.construct(RealDate, args.length ? args : [EPOCH + now], new.target);
  }
  VDate.prototype = RealDate.prototype;
  VDate.now = () => EPOCH + Math.floor(now);
  VDate.parse = RealDate.parse;
  VDate.UTC = RealDate.UTC;
  window.Date = VDate;

  let seed = 0x2f6b1a35;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  window.fetch = (input, init) => {
    pendingNet++;
    return realFetch(input, init).finally(() => { pendingNet--; });
  };
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    pendingNet++;
    this.addEventListener('loadend', () => { pendingNet--; }, { once: true });
    return xhrSend.call(this, body);
  };

  const media = new WeakMap();
  const mediaState = (el) => {
    let m = media.get(el);
    if (!m) media.set(el, (m = { playing: false, origin: 0, auto: false }));
    return m;
  };
  HTMLMediaElement.prototype.play = function () {
    const m = mediaState(this);
    if (!m.playing) {
      m.playing = true;
      m.auto = true;
      m.origin = now - (this.currentTime * 1000) / (this.playbackRate || 1);
      this.dispatchEvent(new Event('play'));
    }
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function () {
    const m = mediaState(this);
    m.auto = true;
    if (m.playing) { m.playing = false; this.dispatchEvent(new Event('pause')); }
    nativePause.call(this);
  };

  const run = (fn, args) => {
    try {
      if (typeof fn === 'function') fn(...args);
      else (0, eval)(String(fn));
    } catch (e) {
      report(e);
    }
  };

  const anims = new WeakMap();
  const syncAnimations = () => {
    const list = document.getAnimations();
    for (const a of list) {
      const s = anims.get(a);
      if (!s) {
        // 页面自己暂停的动画（手动控制进度）不接管
        const manual = a.playState === 'paused';
        anims.set(a, { origin: now, manual, done: false });
        if (!manual) a.pause();
      } else if (a.playState === 'running') {
        // 页面重新 play() 过：从当前进度继续
        s.origin = now - (Number(a.currentTime) || 0) / (a.playbackRate || 1);
        s.manual = s.done = false;
        a.pause();
      }
    }
    return list;
  };
  const applyAnimations = () => {
    let finished = false;
    for (const a of syncAnimations()) {
      const s = anims.get(a);
      if (s.manual || s.done) continue;
      const t = (now - s.origin) * (a.playbackRate || 1);
      const end = a.effect ? a.effect.getComputedTiming().endTime : Infinity;
      try {
        if (Number.isFinite(end) && t >= end) {
          s.done = finished = true;
          a.finish();
        } else {
          a.currentTime = t;
        }
      } catch (e) {
        report(e);
      }
    }
    return finished;
  };

  const fireTimer = (timer) => {
    if (timer.every) timer.at += timer.every;
    else timers.delete(timer.id);
    run(timer.fn, timer.args);
  };
  const nextTimer = (match) => {
    let next = null;
    for (const t of timers.values()) {
      if (match && !match(t)) continue;
      if (!next || t.at < next.at || (t.at === next.at && t.id < next.id)) next = t;
    }
    return next;
  };
  const advance = async (to) => {
    for (let i = 0; i < 20000; i++) {
      const t = nextTimer();
      if (!t || t.at > to) break;
      now = Math.max(now, t.at);
      fireTimer(t);
      // 让 await 链跑完，使后续定时器以正确的虚拟时间登记
      await yieldTask();
      if (started) syncAnimations();
    }
    now = to;
  };
  const runRafs = () => {
    const batch = rafs;
    rafs = new Map();
    for (const fn of batch.values()) run(fn, [now]);
  };

  const settle = async () => {
    const until = RealDate.now() + 8000;
    while (pendingNet > 0 && RealDate.now() < until) await realSleep(4);
    await yieldTask();
    const imgs = Array.from(document.images).filter((i) => !i.complete);
    if (imgs.length) await within(Promise.all(imgs.map((i) => i.decode().catch(() => {}))), 8000);
    if (document.fonts.status === 'loading') await within(document.fonts.ready, 8000);
  };

  const once = (el, name, ms) => within(new Promise((r) => {
    el.addEventListener(name, r, { once: true });
    el.addEventListener('error', r, { once: true });
  }), ms);
  const seekMedia = async () => {
    let seeked = false;
    for (const el of document.querySelectorAll('video, audio')) {
      const m = mediaState(el);
      if (el.autoplay && !m.auto) { m.auto = true; m.playing = true; m.origin = 0; }
      if (!el.paused) nativePause.call(el);
      if (el.readyState < 1 && !el.error && el.networkState !== 3) await once(el, 'loadedmetadata', 8000);
      if (el.readyState < 1) continue;
      if (m.playing) {
        let target = Math.max(0, ((now - m.origin) / 1000) * (el.playbackRate || 1));
        const dur = el.duration;
        if (Number.isFinite(dur) && dur > 0) target = el.loop ? target % dur : Math.min(target, dur);
        if (Math.abs(el.currentTime - target) > 0.001) {
          const done = once(el, 'seeked', 5000);
          el.currentTime = target;
          await done;
          seeked = true;
        }
      }
      if (el.seeking) { await once(el, 'seeked', 5000); seeked = true; }
      if (el.readyState < 2 && !el.error) await once(el, 'loadeddata', 5000);
    }
    return seeked;
  };

  window.__jc = {
    async prepare() {
      let ready = false;
      const gate = window.JSONCUT_READY;
      if (gate && typeof gate.then === 'function') {
        gate.then(() => { ready = true; }, (e) => { ready = true; report(e); });
        const until = RealDate.now() + 15000;
        await yieldTask();
        // 页面还没就绪时，它等的定时器 / rAF 必须有人推进
        while (!ready && RealDate.now() < until) {
          await realSleep(4);
          if (ready || pendingNet > 0) continue;
          // 优先一次性定时器：页面的动画循环在加载期尽量不空转
          const t = nextTimer((x) => !x.every);
          if (t) {
            loadClock = Math.max(loadClock, t.at);
            fireTimer(t);
            continue;
          }
          const poll = nextTimer();
          if (poll) { loadClock = Math.max(loadClock, poll.at); fireTimer(poll); }
          runRafs();
        }
        if (!ready) errors.push('window.JSONCUT_READY 等了 15 秒仍未完成，已直接开始渲染。');
      }
      await settle();
      // 加载期没走完的定时器，从画面第 0 秒起按原定延迟重新计时
      for (const t of timers.values()) t.at = t.delay;
      started = true;
    },
    async step(t, capture) {
      await advance(t * 1000);
      runRafs();
      await yieldTask();
      syncAnimations();
      if (typeof window.seek === 'function') {
        try {
          if ((await within(Promise.resolve(window.seek(t)), 10000)) === 'timeout') {
            errors.push('window.seek(' + t + ') 超过 10 秒未完成。');
          }
        } catch (e) {
          report(e);
        }
        await yieldTask();
      }
      await settle();
      // animationend / finish 回调在下一次绘制时派发
      if (applyAnimations()) { await paint(); applyAnimations(); }
      if (capture && (await seekMedia())) await paint();
    },
    hasSeek: () => typeof window.seek === 'function',
    report: () => ({ errors: errors.slice(0, 20), fatal: fatal.slice(0, 5) }),
  };
})();`;

// ---------------------------------------------------------------- 页面驱动

function withTimeout<T>(promise: Promise<T>, what: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what}超过 ${STEP_TIMEOUT_MS / 1000} 秒没有响应，请检查页面是否有死循环或加载不到的外链。`)),
      STEP_TIMEOUT_MS
    );
    const onAbort = () => reject(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    });
  });
}

function abortError(): Error {
  const err = new Error('镜头渲染已取消');
  err.name = 'AbortError';
  return err;
}

/**
 * 多标签页时，后台页的截图偶尔会一直等不到新帧；再发一个截图请求就能把它推出来。
 * 补发的请求不能带 clip，否则会改掉前一张的取景。
 */
async function capture(page: BrowserPage, opts: ScreenshotOptions, signal?: AbortSignal): Promise<Buffer> {
  const nudge = setInterval(() => {
    page.screenshot({ format: 'jpeg', quality: 1 }).catch(() => {});
  }, 200);
  try {
    return await withTimeout(page.screenshot(opts), '截图', signal);
  } finally {
    clearInterval(nudge);
  }
}

interface PageReport {
  errors: string[];
  fatal: string[];
}

interface ScenePage {
  page: BrowserPage;
  hasSeek: boolean;
  step(frame: number, capture: boolean): Promise<void>;
  report(): Promise<PageReport>;
}

async function openScene(html: string, host: SceneHost, s: Settings, signal?: AbortSignal): Promise<ScenePage> {
  if (signal?.aborted) throw abortError();
  const page = await openPage();
  try {
    await page.setViewport({ width: s.width, height: s.height });
    // 多标签页并行时，非前台页面会停止出帧导致截图卡死
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    // 冻结文档时间线，加载耗时不会让 CSS 动画提前跑掉
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 0 });
    await page.send('Page.enable');
    const cfg = { props: s.props, width: s.width, height: s.height, fps: s.fps, duration: s.duration };
    await page.addInitScript(RUNTIME.replace('__CFG__', () => JSON.stringify(cfg)));
    await withTimeout(page.goto(host.url(html)), '打开镜头页面', signal);
    await withTimeout(page.evaluate('window.__jc.prepare()'), '等待镜头页面就绪', signal);
    const hasSeek = await page.evaluate<boolean>('window.__jc.hasSeek()');
    return {
      page,
      hasSeek,
      step: (frame, capture) =>
        withTimeout(page.evaluate<void>(`window.__jc.step(${frame / s.fps}, ${capture})`), '渲染镜头帧', signal),
      async report() {
        const { errors, fatal } = await page.evaluate<PageReport>('window.__jc.report()');
        const denied = [...host.denied].map((f) => `镜头读不到工程目录之外的文件：${f}（把它复制到工程目录里）`);
        return { errors: [...denied, ...errors, ...page.errors].map(host.readable), fatal: fatal.map(host.readable) };
      },
    };
  } catch (err) {
    await page.close();
    throw err;
  }
}

const openHost = (html: string, projectDir: string) => openSceneHost([projectDir, path.dirname(html), TEMPLATE_DIR]);

/** 首帧就抛异常说明页面根本没跑起来，出一段空画面没有意义 */
async function assertFirstFrame(scene: ScenePage, html: string): Promise<void> {
  const { fatal } = await scene.report();
  if (!fatal.length) return;
  throw new Error(`镜头页面 ${path.basename(html)} 首帧就报错，请修正后重试：\n${fatal[0]}`);
}

// ---------------------------------------------------------------- 渲染

function startEncoder(tmpPath: string, fps: number) {
  const proc = spawn(
    getFfmpegPath(),
    [
      '-y', '-v', 'error',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(fps), '-i', '-',
      '-an',
      // 截图是全范围 BT.601 的 JPEG，转成播放器默认认定的 BT.709，避免偏色
      '-vf', 'scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-r', String(fps), '-movflags', '+faststart', '-f', 'mp4', tmpPath,
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }
  );
  let stderr = '';
  proc.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString()).slice(-2000)));
  proc.stdin.on('error', () => {});
  const closed = new Promise<void>((resolve, reject) => {
    proc.on('error', (err) => reject(new Error(`无法启动 FFmpeg：${err.message}`)));
    proc.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`FFmpeg 编码镜头失败：${stderr.trim() || `退出码 ${code}`}`))
    );
  });
  closed.catch(() => {});
  return {
    closed,
    async write(frame: Buffer): Promise<void> {
      if (proc.exitCode !== null) await closed;
      if (!proc.stdin.write(frame)) {
        await Promise.race([new Promise((r) => proc.stdin.once('drain', r)), closed]);
      }
    },
    end: () => proc.stdin.end(),
    async kill(): Promise<void> {
      proc.kill('SIGKILL');
      await closed.catch(() => {});
    },
  };
}

async function replaceFile(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      // Windows 上预览正在读旧文件时会短暂占用
      if (i >= 20) throw err;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

/**
 * 多个页面交错出帧（第 i 页截第 i、i+N… 帧），按序喂给同一个编码器。
 * 每页都逐帧推进时钟（定义了 window.seek 的页面直接跳到目标帧），结果与单页一致。
 */
async function renderFrames(
  html: string,
  host: SceneHost,
  s: Settings,
  tmpPath: string,
  workers: number,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<string[]> {
  const local = new AbortController();
  const onAbort = () => local.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) local.abort();

  const encoder = startEncoder(tmpPath, s.fps);
  const scenes: ScenePage[] = [];
  const ready = new Map<number, Buffer>();
  const gates: Array<() => void> = [];
  let next = 0;
  let writing = false;
  let failure: unknown = null;
  const wake = () => gates.splice(0).forEach((r) => r());
  local.signal.addEventListener('abort', wake);

  const flush = async () => {
    if (writing) return;
    writing = true;
    try {
      while (ready.has(next)) {
        const frame = ready.get(next)!;
        ready.delete(next);
        await encoder.write(frame);
        next++;
        onProgress?.(Math.min(99, Math.round((next / s.frames) * 100)));
        wake();
      }
    } finally {
      writing = false;
    }
  };

  const worker = async (index: number) => {
    const scene = await openScene(html, host, s, local.signal);
    scenes[index] = scene;
    let stepped = 0;
    for (let frame = index; frame < s.frames; frame += workers) {
      // 跑得快的页面等一等，避免帧在内存里堆积
      while (frame - next > workers * 6 && !local.signal.aborted) await new Promise<void>((r) => gates.push(r));
      if (local.signal.aborted) throw abortError();
      if (!scene.hasSeek) while (stepped < frame) await scene.step(stepped++, false);
      await scene.step(frame, true);
      stepped = frame + 1;
      if (frame === 0) await assertFirstFrame(scene, html);
      ready.set(frame, await capture(scene.page, { format: 'jpeg', quality: 96 }, local.signal));
      await flush();
    }
  };

  try {
    await Promise.all(
      Array.from({ length: workers }, (_, i) =>
        worker(i).catch((err) => {
          failure ??= err;
          local.abort();
        })
      )
    );
    if (failure) throw failure;
    if (signal?.aborted) throw abortError();
    await flush();
    encoder.end();
    await encoder.closed;

    const errors = new Set<string>();
    for (const scene of scenes) for (const e of (await scene.report()).errors) errors.add(e);
    return [...errors].slice(0, 20);
  } catch (err) {
    await encoder.kill();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // 某个页面还在打开时就失败了，它会自行关闭
    await Promise.all(scenes.filter(Boolean).map((sc) => sc.page.close()));
  }
}

function workerCount(frames: number): number {
  const forced = Number(process.env.JSONCUT_SCENE_WORKERS);
  if (forced >= 1) return Math.min(8, Math.floor(forced), frames);
  // 太短的镜头，多开页面的启动开销大于收益
  return frames < 30 ? 1 : Math.max(2, Math.min(3, os.cpus().length - 1));
}

/** 渲染 HTML 为 MP4；内容未变时直接命中缓存 */
export async function renderScene(
  opts: RenderSceneOptions & { force?: boolean }
): Promise<{ outputPath: string; cached: boolean }> {
  const { spec, projectDir, meta, outputPath, onProgress, signal, force } = opts;
  const html = resolveSceneHtml(spec, projectDir);
  const settings = settingsOf(spec, meta);
  const key = sceneKey(html, spec, projectDir, settings);
  if (!force && isFresh(readCache(outputPath), key, outputPath)) {
    onProgress?.(100);
    return { outputPath, cached: true };
  }
  if (signal?.aborted) throw abortError();

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const tmp = `${outputPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const startedAt = Date.now();
  const host = await openHost(html, projectDir);
  try {
    settings.props = prepareProps(spec, html, projectDir, host).props;
    const errors = await renderFrames(html, host, settings, tmp, workerCount(settings.frames), onProgress, signal);
    const deps = [...host.files].filter((f) => f !== html).slice(0, MAX_DEPS);
    await replaceFile(tmp, outputPath);
    const record: CacheRecord = {
      engine: ENGINE_VERSION,
      key,
      // 渲染途中被改过的依赖记为过期，下次会重渲
      deps: Object.fromEntries(
        deps.map((f) => {
          const changed = fs.existsSync(f) && fs.statSync(f).mtimeMs > startedAt;
          return [f, changed ? 'changed' : fingerprint(f)];
        })
      ),
      errors,
    };
    fs.writeFileSync(`${outputPath}.json`, JSON.stringify(record, null, 2) + '\n', 'utf-8');
  } finally {
    host.close();
    fs.rmSync(tmp, { force: true });
  }
  onProgress?.(100);
  return { outputPath, cached: false };
}

/** 截取镜头某一时刻，供 AI 快速自查，无需整段渲染 */
export async function renderSceneFrame(
  opts: Omit<RenderSceneOptions, 'outputPath' | 'onProgress'> & { time: number }
): Promise<Buffer> {
  return (await renderSceneFrames({ ...opts, times: [opts.time] }))[0];
}

/** 一次截多帧，只开一次页面 */
export async function renderSceneFrames(
  opts: Omit<RenderSceneOptions, 'outputPath' | 'onProgress'> & { times: number[] }
): Promise<Buffer[]> {
  const html = resolveSceneHtml(opts.spec, opts.projectDir);
  const s = settingsOf(opts.spec, opts.meta);
  const wanted = opts.times.map((t) => Math.max(0, Math.min(s.frames - 1, Math.round((Number(t) || 0) * s.fps))));
  const shots = new Map<number, Buffer>();
  const host = await openHost(html, opts.projectDir);
  let scene: ScenePage | null = null;
  try {
    s.props = prepareProps(opts.spec, html, opts.projectDir, host).props;
    scene = await openScene(html, host, s, opts.signal);
    let next = 0;
    for (const frame of [...new Set(wanted)].sort((a, b) => a - b)) {
      if (!scene.hasSeek) for (; next < frame; next++) await scene.step(next, false);
      await scene.step(frame, true);
      next = frame + 1;
      if (frame === 0 || (await scene.report()).fatal.length) await assertFirstFrame(scene, html);
      shots.set(frame, await capture(scene.page, { format: 'png' }, opts.signal));
    }
    return wanted.map((f) => shots.get(f)!);
  } finally {
    await scene?.page.close();
    host.close();
  }
}

/** 代码镜头产物只能覆盖本引擎生成的文件，防止手写工程把 src 指到用户素材上 */
export function assertSceneOutput(outputPath: string): void {
  const ours =
    /\.mp4$/i.test(outputPath) &&
    (!fs.existsSync(outputPath) ||
      fs.existsSync(`${outputPath}.json`) ||
      path.dirname(outputPath).split(path.sep).includes('.jsoncut'));
  if (!ours) {
    throw new Error(`代码镜头的 src 指向了已有文件 ${outputPath}，为避免覆盖素材未渲染。请改为 ./.jsoncut/scenes/<素材名>.mp4。`);
  }
}

/** 渲染工程里所有过期的代码镜头，返回重渲过的 assetId */
export async function renderStaleScenes(
  project: ProjectData,
  projectDir: string,
  onProgress?: (assetId: string, percent: number) => void
): Promise<string[]> {
  const rendered: string[] = [];
  const failed: string[] = [];
  for (const [assetId, asset] of Object.entries(project.assets ?? {})) {
    if (!asset.scene) continue;
    try {
      const outputPath = path.resolve(projectDir, asset.src);
      assertSceneOutput(outputPath);
      const { cached } = await renderScene({
        spec: asset.scene,
        projectDir,
        meta: project.meta,
        outputPath,
        onProgress: (p) => onProgress?.(assetId, p),
      });
      if (!cached) rendered.push(assetId);
    } catch (err) {
      failed.push(`${assetId}：${(err as Error).message}`);
    }
  }
  if (failed.length) throw new Error(`代码镜头渲染失败\n${failed.join('\n')}`);
  return rendered;
}
