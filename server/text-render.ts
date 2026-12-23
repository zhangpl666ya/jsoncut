/**
 * 字幕像素级渲染：用无头浏览器按预览的同一份样式（src/utils/captionStyle.ts）把字幕画成透明 PNG，
 * 再交给 FFmpeg 叠加。
 *
 * 动画与 src/utils/textAnimation.ts 同一套公式：透明度线性，位移与缩放按 1-(1-p)^3 缓出。
 * FFmpeg 的 fade 没有时间开关，合并图层里用不了，所以用 geq 生成随时间变化的 alpha 蒙版。
 * 老版 FFmpeg 的 scale 表达式读不到时间，pop 缩放改为由浏览器逐帧画好各个尺寸。
 *
 * 为了几百条字幕也只占很少几路输入：互不重叠的字幕拼成一条「图层」（concat 图片序列），
 * 位移与透明度写成该图层上的时间表达式。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { captionBoxStyle } from '../src/utils/captionStyle.ts';
import { computeTextAnimation, resolveAnimationDurations } from '../src/utils/textAnimation.ts';
import { hasKeyframes, TRANSFORM_PARAMS, transformAt } from '../src/utils/keyframes.ts';
import { findBrowser, openPage, type BrowserPage } from './browser.ts';
import { getDataDir } from './paths.ts';
import type { Clip, TextAnimationType, TextStyle } from './types.ts';

const RENDER_VERSION = 1;
/** 字幕底框最宽占画面宽度的比例，与预览一致 */
export const CAPTION_MAX_WIDTH = 0.88;
/** 时间边界统一提前半毫秒，避免浮点误差让某一帧多出或缺失 */
export const TIME_EPS = 0.0005;

export interface FilterGraph {
  inputs: string[];
  inputCount: number;
  filters: string[];
  /** 当前画面标签 */
  video: string;
  seq: number;
}

export interface SubtitleItem {
  clip: Clip;
  trackIndex: number;
}

export interface SubtitleRenderOptions {
  width: number;
  height: number;
  projectWidth: number;
  projectHeight: number;
  fps: number;
  workDir: string;
  /** 只渲染这一时刻（单帧预览）；省略则生成整条时间线的图层 */
  frameTime?: number;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------- 动画

const OFFSETS: Record<string, [number, number]> = {
  rise: [0, 40],
  drop: [0, -40],
  'slide-left': [120, 0],
  'slide-right': [-120, 0],
};

interface AnimSide {
  type: TextAnimationType;
  /** 生效时间窗 [from, to) */
  from: number;
  to: number;
  /** 进度 0→1 的参照点与方向 */
  origin: number;
  dir: 1 | -1;
  d: number;
}

function animSides(clip: Clip): AnimSide[] {
  const { inSec, outSec } = resolveAnimationDurations(clip);
  const start = clip.start;
  const end = clip.start + clip.duration;
  const sides: AnimSide[] = [];
  if (inSec > 0) sides.push({ type: clip.animation!.in!, from: start, to: start + inSec, origin: start, dir: 1, d: inSec });
  if (outSec > 0) sides.push({ type: clip.animation!.out!, from: end - outSec, to: end, origin: end, dir: -1, d: outSec });
  return sides;
}

export interface Term {
  /** 生效时间窗的起点 */
  from: number;
  expr: string;
}

/** 预览里动画的 FFmpeg 表达式版本；每项只在自己的时间窗内非零 */
export function animationTerms(clip: Clip, timeVar: string) {
  const terms = { fade: [] as Term[], dx: [] as Term[], dy: [] as Term[] };
  for (const s of animSides(clip)) {
    const rel =
      s.dir === 1
        ? `(${timeVar}-${s.origin.toFixed(4)})`
        : `(${s.origin.toFixed(4)}-${timeVar})`;
    const rest = `(1-clip(${rel}/${s.d.toFixed(4)},0,1))`;
    const win = `gte(${timeVar},${(s.from - TIME_EPS).toFixed(4)})*lt(${timeVar},${(s.to - TIME_EPS).toFixed(4)})`;
    const add = (list: Term[], value: string) => list.push({ from: s.from - TIME_EPS, expr: `${win}*${value}` });
    add(terms.fade, rest);
    const off = OFFSETS[s.type];
    if (off?.[0]) add(terms.dx, `${off[0]}*pow(${rest},3)`);
    if (off?.[1]) add(terms.dy, `${off[1]}*pow(${rest},3)`);
  }
  return terms;
}

/** 互不重叠的时间窗合成一个表达式：按时间二分，每帧只算几项，几百条字幕也不拖慢编码 */
export function termTree(terms: Term[], timeVar: string): string {
  if (!terms.length) return '0';
  const sorted = [...terms].sort((a, b) => a.from - b.from);
  const build = (lo: number, hi: number): string => {
    if (hi - lo === 1) return sorted[lo].expr;
    const mid = (lo + hi) >> 1;
    return `if(lt(${timeVar},${sorted[mid].from.toFixed(4)}),${build(lo, mid)},${build(mid, hi)})`;
  };
  return build(0, sorted.length);
}

// ---------------------------------------------------------------- 样式与布局

interface Look {
  text: string;
  box: ReturnType<typeof captionBoxStyle>;
  maxWidth: number;
  strokeWidth: number;
}

function lookOf(text: string, style: TextStyle | undefined, maxWidth: number): Look {
  return {
    text,
    box: captionBoxStyle(style, 1),
    maxWidth,
    strokeWidth: Math.max(0, Number(style?.strokeWidth) || 0),
  };
}

interface Placed {
  item: SubtitleItem;
  look: Look;
  /** 元素中心（输出像素） */
  cx: number;
  cy: number;
  k: number;
  rotation: number;
  opacity: number;
  /** 外接矩形（含描边余量），边界取偶数：yuv420 叠加会把奇数坐标挪一像素 */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 关键帧动画：每次变化各一份，外接矩形是全程的并集 */
  frames?: Array<{ from: number; p: Placed }>;
}

interface Rect {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

const PAGE_SETUP = `(() => {
  document.documentElement.lang = 'zh-CN';
  const css = document.createElement('style');
  css.textContent = '*{box-sizing:border-box;margin:0;padding:0}html,body{background:transparent;overflow:hidden;-webkit-font-smoothing:antialiased}'
    + '.w{position:absolute;width:max-content}.b{white-space:pre-wrap;overflow-wrap:break-word;text-wrap:balance}';
  document.head.appendChild(css);
  window.__make = (look) => {
    const w = document.createElement('div');
    w.className = 'w';
    const b = document.createElement('div');
    b.className = 'b';
    for (const [key, value] of Object.entries(look.box)) {
      b.style[key] = typeof value === 'number' && (key === 'fontSize' || key === 'borderRadius') ? value + 'px' : value;
    }
    b.style.maxWidth = look.maxWidth + 'px';
    const span = document.createElement('span');
    span.textContent = look.text;
    b.appendChild(span);
    w.appendChild(b);
    return w;
  };
  return true;
})()`;

async function newTextPage(): Promise<BrowserPage> {
  const page = await openPage();
  try {
    await page.setViewport({ width: 320, height: 180, transparent: true });
    await page.evaluate(PAGE_SETUP);
    return page;
  } catch (err) {
    await page.close();
    throw err;
  }
}

function hashOf(value: unknown): string {
  return crypto.createHash('md5').update(JSON.stringify([RENDER_VERSION, value])).digest('hex').slice(0, 20);
}

let pruned = false;

function cacheDir(): string {
  const dir = path.join(getDataDir(), 'text-cache');
  fs.mkdirSync(dir, { recursive: true });
  if (!pruned) {
    pruned = true;
    pruneCache(dir);
  }
  return dir;
}

/** 每个进程清一次一个月前的缓存；重画一条字幕只要几十毫秒，删错了也无妨 */
function pruneCache(dir: string): void {
  const expired = Date.now() - 30 * 86_400_000;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).mtimeMs < expired) fs.rmSync(file, { force: true });
    } catch {
      // 可能正被另一个进程清理
    }
  }
}

function writeCacheFile(file: string, data: Buffer | string): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
    if (!fs.existsSync(file)) throw new Error(`无法写入字幕缓存：${file}`);
  }
}

function checkAbort(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const err = new Error('Export cancelled');
  err.name = 'AbortError';
  throw err;
}

/** 浏览器页面池：全部命中缓存时根本不启动内核 */
class Pages {
  private readonly all: Promise<BrowserPage>[] = [];
  get(i = 0): Promise<BrowserPage> {
    return (this.all[i] ??= newTextPage());
  }
  async close(): Promise<void> {
    await Promise.all(this.all.map((p) => p.then((page) => page.close()).catch(() => {})));
  }
}

/** 在页面里量每条字幕，结果按 ext 分开缓存。read 是页面里的函数：(外层元素, look) => 可序列化的结果 */
async function measureWith<T>(looks: Look[], pages: Pages, ext: string, read: string): Promise<T[]> {
  const dir = cacheDir();
  const files = looks.map((l) => path.join(dir, `${hashOf(l)}.${ext}`));
  const results = files.map((f) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf-8')) as T;
    } catch {
      return null;
    }
  });
  const missing = results.map((r, i) => (r ? -1 : i)).filter((i) => i >= 0);
  if (missing.length) {
    const page = await pages.get();
    const got = await page.evaluate<T[]>(`(() => {
      const looks = ${JSON.stringify(missing.map((i) => looks[i]))};
      const els = looks.map((l) => document.body.appendChild(window.__make(l)));
      const out = els.map((el, i) => (${read})(el, looks[i]));
      els.forEach((el) => el.remove());
      return out;
    })()`);
    missing.forEach((i, n) => {
      results[i] = got[n];
      writeCacheFile(files[i], JSON.stringify(got[n]));
    });
  }
  return results as T[];
}

function measure(looks: Look[], pages: Pages): Promise<Array<[number, number]>> {
  return measureWith(looks, pages, 'size', '(el) => { const r = el.firstChild.getBoundingClientRect(); return [r.width, r.height]; }');
}

/** 一条字幕实际排出来的样子，单位是工程像素，不含片段的缩放和旋转 */
export interface CaptionLayout {
  /** 整个底框，含内边距。折行后宽度总是最大宽度，不贴着文字 */
  width: number;
  height: number;
  lines: string[];
  /** 最宽一行的字宽合计 */
  textWidth: number;
  /** 第一行基线相对底框中心，向下为正 */
  baseline: number;
  /** 第一行笔画最高处到基线、最后一行笔画最低处到基线的距离 */
  inkTop: number;
  inkBottom: number;
}

/** 改了 READ_LAYOUT 的结果就换扩展名，旧缓存自然作废 */
const LAYOUT_EXT = 'layout2';

/**
 * 逐字量位置还原断行。基线靠零尺寸的行内块，它的下边就落在基线上；
 * 要跟在首行文字后面单独量：放进原文会多出断行机会，独占一行时又没有行高。
 */
const READ_LAYOUT = `(el, look) => {
  const b = el.firstChild;
  const span = b.firstChild;
  const box = b.getBoundingClientRect();
  const lines = [''];
  let textWidth = 0;
  const node = span.firstChild;
  if (node) {
    const range = document.createRange();
    let top = null, left = 0, right = 0, inked = 0, at = 0;
    const end = (edge) => { if (top !== null) textWidth = Math.max(textWidth, edge - left); top = null; };
    for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(look.text)) {
      const from = at;
      at += segment.length;
      if (segment === '\\n' || segment === '\\r\\n') { end(right); lines.push(''); continue; }
      range.setStart(node, from);
      range.setEnd(node, at);
      const r = range.getBoundingClientRect();
      if (r.width || r.height) {
        if (top !== null && r.top - top > look.box.fontSize / 2) {
          end(inked);
          lines[lines.length - 1] = lines[lines.length - 1].trimEnd();
          lines.push('');
        }
        if (top === null) { top = r.top; left = r.left; right = inked = r.left; }
        right = Math.max(right, r.right);
        if (segment.trim()) inked = right;
      }
      lines[lines.length - 1] += segment;
    }
    end(right);
    // 末尾的换行不另起一行
    if (lines.length > 1 && /\\n$/.test(look.text)) lines.pop();
  }
  const probe = document.createElement('i');
  probe.style.cssText = 'display:inline-block;width:0;height:0';
  b.style.maxWidth = 'none';
  span.textContent = lines[0] || 'x';
  span.appendChild(probe);
  const baseline = probe.getBoundingClientRect().bottom - b.getBoundingClientRect().top - box.height / 2;
  // 用大字号量再缩回来，免得外框被取整
  const css = getComputedStyle(span);
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = css.fontWeight + ' 1000px ' + css.fontFamily;
  const ink = (line, side) => Math.max(0, pen.measureText(line)[side]) * look.box.fontSize / 1000;
  const inkTop = ink(lines[0], 'actualBoundingBoxAscent');
  const inkBottom = ink(lines[lines.length - 1], 'actualBoundingBoxDescent');
  return { width: box.width, height: box.height, lines, textWidth, baseline, inkTop, inkBottom };
}`;

/** 量出每条字幕的断行、尺寸和基线，与成片用的排版相同。没有可用浏览器或测量失败时返回 null */
export async function measureCaptions(
  items: ReadonlyArray<{ text?: string; style?: TextStyle }>,
  projectWidth: number
): Promise<CaptionLayout[] | null> {
  if (!items.length) return [];
  if (!findBrowser()) return null;
  const pages = new Pages();
  try {
    const looks = items.map((i) => lookOf(i.text ?? '', i.style, projectWidth * CAPTION_MAX_WIDTH));
    return await measureWith<CaptionLayout>(looks, pages, LAYOUT_EXT, READ_LAYOUT);
  } catch {
    return null;
  } finally {
    await pages.close();
  }
}

function pngPath(p: Placed, rect: Rect): string {
  return path.join(cacheDir(), `${hashOf([p.look, p.k, p.rotation, p.opacity, p.cx - rect.x0, p.cy - rect.y0, rect.w, rect.h])}.png`);
}

/** 把缺失的 PNG 画出来。多页并行，同尺寸不反复改视口 */
async function renderPngs(
  jobs: Array<{ p: Placed; rect: Rect; file: string }>,
  pages: Pages,
  signal?: AbortSignal
): Promise<void> {
  const todo = [...new Map(jobs.filter((j) => !fs.existsSync(j.file)).map((j) => [j.file, j])).values()];
  if (!todo.length) return;
  let next = 0;
  const workers = Math.min(4, Math.ceil(todo.length / 8));
  await Promise.all(
    Array.from({ length: workers }, async (_, w) => {
      const page = await pages.get(w);
      let size = '';
      while (next < todo.length) {
        checkAbort(signal);
        const { p, rect, file } = todo[next++];
        if (size !== `${rect.w}x${rect.h}`) {
          size = `${rect.w}x${rect.h}`;
          await page.setViewport({ width: rect.w, height: rect.h, transparent: true });
        }
        await page.evaluate(`(() => {
          document.body.textContent = '';
          const el = document.body.appendChild(window.__make(${JSON.stringify(p.look)}));
          el.style.left = '${p.cx - rect.x0}px';
          el.style.top = '${p.cy - rect.y0}px';
          el.style.transform = 'translate(-50%,-50%) scale(${p.k}) rotate(${p.rotation}deg)';
          el.style.opacity = '${p.opacity}';
          return el.offsetHeight;
        })()`);
        writeCacheFile(file, await page.screenshot({ format: 'png' }));
      }
    })
  );
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** 图层里字幕之间的空白帧，尺寸与格式必须和字幕 PNG 相同 */
function transparentPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(Buffer.alloc((width * 4 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** local 是片段内秒数。带关键帧的字幕逐帧摆放，坐标不取整才不会一跳一跳 */
function placeAt(item: SubtitleItem, look: Look, [w, h]: [number, number], opts: SubtitleRenderOptions, local: number, snap: boolean): Placed {
  const sfx = opts.width / opts.projectWidth;
  const sfy = opts.height / opts.projectHeight;
  const evenDown = (v: number) => Math.floor(v / 2) * 2;
  const evenUp = (v: number) => Math.ceil(v / 2) * 2;
  const tr = transformAt(item.clip, local);
  const k = Number((sfy * Math.min(20, Math.max(0.01, tr.scale))).toFixed(5));
  const rotation = Number(tr.rotation.toFixed(3));
  const rad = (rotation * Math.PI) / 180;
  const margin = Math.ceil(look.strokeWidth * k) + 4;
  // 超大字号也不能让画布无限大
  const halfW = Math.min(opts.width, ((Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))) * k) / 2) + margin;
  const halfH = Math.min(opts.height, ((Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad))) * k) / 2) + margin;
  const at = (v: number) => (snap ? Math.round(v) : Number(v.toFixed(2)));
  const cx = at(opts.width / 2 + tr.x * sfx);
  const cy = at(opts.height / 2 + tr.y * sfy);
  return {
    item,
    look,
    cx,
    cy,
    k,
    rotation,
    opacity: Number(Math.max(0, Math.min(1, tr.opacity)).toFixed(3)),
    x0: evenDown(cx - halfW),
    y0: evenDown(cy - halfH),
    x1: evenUp(cx + halfW),
    y1: evenUp(cy + halfH),
  };
}

function place(items: SubtitleItem[], sizes: Array<[number, number]>, looks: Look[], opts: SubtitleRenderOptions): Placed[] {
  return items.map((item, i) => {
    const { clip } = item;
    if (!hasKeyframes(clip, TRANSFORM_PARAMS)) return placeAt(item, looks[i], sizes[i], opts, 0, true);
    if (opts.frameTime !== undefined) return placeAt(item, looks[i], sizes[i], opts, opts.frameTime - clip.start, false);
    const frames: Array<{ from: number; p: Placed }> = [];
    let last = '';
    for (const t of frameTimes(clip, opts.fps)) {
      const p = placeAt(item, looks[i], sizes[i], opts, t - clip.start, false);
      const key = [p.cx, p.cy, p.k, p.rotation, p.opacity].join();
      if (key !== last) frames.push({ from: t, p });
      last = key;
    }
    if (!frames.length) return placeAt(item, looks[i], sizes[i], opts, 0, false);
    const { x0, y0, w, h } = unionRect(frames.map((f) => f.p));
    return { ...frames[0].p, x0, y0, x1: x0 + w, y1: y0 + h, frames };
  });
}

/** 片段覆盖到的输出帧时刻 */
function frameTimes(clip: Clip, fps: number): number[] {
  const out: number[] = [];
  const end = clip.start + clip.duration - TIME_EPS;
  for (let n = Math.ceil((clip.start - TIME_EPS) * fps); n / fps < end; n++) out.push(n / fps);
  return out;
}

function unionRect(list: Placed[]): Rect {
  const x0 = Math.min(...list.map((p) => p.x0));
  const y0 = Math.min(...list.map((p) => p.y0));
  return { x0, y0, w: Math.max(...list.map((p) => p.x1)) - x0, h: Math.max(...list.map((p) => p.y1)) - y0 };
}

interface Lane {
  trackIndex: number;
  animated: boolean;
  key: string;
  items: Placed[];
  end: number;
}

/** 互不重叠的字幕归到同一图层；位置太分散时放宽到只按轨道分，避免图层数失控 */
function buildLanes(placed: Placed[]): Lane[] {
  const sorted = [...placed].sort((a, b) => a.item.clip.start - b.item.clip.start);
  const pack = (byPosition: boolean) => {
    const lanes: Lane[] = [];
    for (const p of sorted) {
      // 没有动画的图层省掉蒙版处理，单独归组
      const animated = animSides(p.item.clip).length > 0;
      const key = `${p.item.trackIndex}|${animated}|${byPosition ? `${p.cx},${p.cy}` : ''}|${p.frames ? p.item.clip.id : ''}`;
      const start = p.item.clip.start;
      let lane = lanes.find((l) => l.key === key && l.end <= start + TIME_EPS);
      if (!lane) lanes.push((lane = { trackIndex: p.item.trackIndex, animated, key, items: [], end: 0 }));
      lane.items.push(p);
      lane.end = start + p.item.clip.duration;
    }
    return lanes;
  };
  let lanes = pack(true);
  if (lanes.length > 6) lanes = pack(false);
  return lanes.sort((a, b) => a.trackIndex - b.trackIndex);
}

function scaled(p: Placed, scale: number): Placed {
  return scale === 1 ? p : { ...p, k: Number((p.k * scale).toFixed(5)) };
}

/** 一条字幕按时间切成若干张图：只有 pop 的过渡帧和关键帧动画需要逐帧画 */
function segments(p: Placed, fps: number): Array<{ from: number; p: Placed }> {
  const { clip } = p.item;
  const base = p.frames ?? [{ from: clip.start, p }];
  if (!animSides(clip).some((s) => s.type === 'pop')) return base;
  const out: Array<{ from: number; p: Placed }> = [];
  let lastScale = -1;
  let lastFrame = -1;
  let i = 0;
  for (const t of frameTimes(clip, fps)) {
    while (i + 1 < base.length && base[i + 1].from <= t + TIME_EPS) i++;
    const scale = Math.round(computeTextAnimation(clip, t).scale * 500) / 500;
    if (scale === lastScale && i === lastFrame) continue;
    lastScale = scale;
    lastFrame = i;
    out.push({ from: t, p: scaled(base[i].p, scale) });
  }
  return out;
}

function concatQuote(file: string): string {
  return `'${file.replace(/'/g, "'\\''")}'`;
}

/** 图层时间放大 1000 倍写进 concat：图片流时间基只有 1/25 秒，放大后误差可忽略 */
function writeLaneList(lane: Lane, rect: Rect, fps: number, workDir: string, name: string): string {
  const blank = path.join(workDir, `${name}_blank.png`);
  fs.writeFileSync(blank, transparentPng(rect.w, rect.h));
  const lines = ['ffconcat version 1.0'];
  let now = 0;
  const push = (file: string, until: number) => {
    const ms = Math.round((until - now) * 1000 * 1000) / 1000;
    if (ms <= 0) return;
    lines.push(`file ${concatQuote(file)}`, `duration ${ms.toFixed(3)}`);
    now = until;
  };
  for (const p of lane.items) {
    const { start, duration } = p.item.clip;
    push(blank, Math.max(0, start - TIME_EPS));
    const parts = segments(p, fps);
    parts.forEach((part, i) => {
      push(pngPath(part.p, rect), (parts[i + 1]?.from ?? start + duration) - TIME_EPS);
    });
  }
  lines.push(`file ${concatQuote(blank)}`);
  const listFile = path.join(workDir, `${name}.ffconcat`);
  fs.writeFileSync(listFile, lines.join('\n') + '\n');
  return listFile;
}

function moved(base: number, terms: Term[], factor: number): string {
  return terms.length ? `'${base}+${factor.toFixed(5)}*${termTree(terms, 't')}'` : String(base);
}

function appendLane(graph: FilterGraph, lane: Lane, index: number, opts: SubtitleRenderOptions): void {
  const rect = unionRect(lane.items);
  const listFile = writeLaneList(lane, rect, opts.fps, opts.workDir, `lane${index}`);
  const input = graph.inputCount++;
  graph.inputs.push('-f', 'concat', '-safe', '0', '-i', listFile);

  const sfx = opts.width / opts.projectWidth;
  const sfy = opts.height / opts.projectHeight;
  const xTerms: Term[] = [];
  const yTerms: Term[] = [];
  const fadeTerms: Term[] = [];
  for (const p of lane.items) {
    const t = animationTerms(p.item.clip, 't');
    xTerms.push(...t.dx);
    yTerms.push(...t.dy);
    fadeTerms.push(...animationTerms(p.item.clip, 'T').fade);
  }

  const n = graph.seq++;
  const head = `[${input}:v]settb=AVTB,setpts=PTS/1000,format=rgba`;
  const label = `sub${n}`;
  if (!lane.animated) {
    graph.filters.push(`${head}[${label}]`);
  } else {
    const end = (lane.end + 1).toFixed(3);
    // 蒙版整帧与字幕层相乘（颜色乘 1，alpha 乘动画值）；不用 alphamerge，老版 FFmpeg 里它不按时间戳配对
    graph.filters.push(`${head},fps=${opts.fps}:round=up,format=gbrap[subc${n}]`);
    graph.filters.push(
      `color=c=black:s=2x2:r=${opts.fps}:d=${end},format=gbrap,geq=r=255:g=255:b=255:a='255*(1-${termTree(fadeTerms, 'T')})',scale=${rect.w}:${rect.h}:flags=neighbor,format=gbrap[subm${n}]`
    );
    graph.filters.push(`[subc${n}][subm${n}]blend=all_mode=multiply,format=rgba[${label}]`);
  }
  const out = `vsub${n}`;
  graph.filters.push(`[${graph.video}][${label}]overlay=x=${moved(rect.x0, xTerms, sfx)}:y=${moved(rect.y0, yTerms, sfy)}[${out}]`);
  graph.video = out;
}

function still(p: Placed, t: number) {
  const anim = computeTextAnimation(p.item.clip, t);
  const rect = unionRect([p]);
  const shown = scaled(p, Math.round(anim.scale * 500) / 500);
  return { p: shown, rect, file: pngPath(shown, rect), anim };
}

function appendStill(graph: FilterGraph, item: ReturnType<typeof still>, opts: SubtitleRenderOptions): void {
  const { anim, rect, file } = item;
  if (anim.opacity < 0.004) return;
  const input = graph.inputCount++;
  graph.inputs.push('-i', file);
  const n = graph.seq++;
  const fade = anim.opacity < 0.999 ? `,colorchannelmixer=aa=${anim.opacity.toFixed(4)}` : '';
  const x = rect.x0 + anim.translateX * (opts.width / opts.projectWidth);
  const y = rect.y0 + anim.translateY * (opts.height / opts.projectHeight);
  graph.filters.push(`[${input}:v]format=rgba${fade}[sub${n}]`);
  const out = `vsub${n}`;
  graph.filters.push(`[${graph.video}][sub${n}]overlay=x=${x.toFixed(3)}:y=${y.toFixed(3)}[${out}]`);
  graph.video = out;
}

let warned = false;

/**
 * 把字幕叠到滤镜图上。返回 false 表示没有可用浏览器或渲染失败（graph 未改动），调用方改用 drawtext。
 */
export async function appendSubtitleLayers(
  graph: FilterGraph,
  items: SubtitleItem[],
  opts: SubtitleRenderOptions
): Promise<boolean> {
  if (!items.length) return true;
  const warn = (reason: string) => {
    if (warned) return;
    warned = true;
    console.warn(`字幕改用 FFmpeg drawtext 绘制（圆角、对齐等与预览略有差异）：${reason}`);
  };
  if (!findBrowser()) {
    warn('找不到 Edge / Chrome，可用环境变量 JSONCUT_BROWSER 指定');
    return false;
  }
  const pages = new Pages();
  try {
    const looks = items.map((i) => lookOf(i.clip.text ?? '', i.clip.style, opts.projectWidth * CAPTION_MAX_WIDTH));
    const placed = place(items, await measure(looks, pages), looks, opts);
    checkAbort(opts.signal);
    if (opts.frameTime !== undefined) {
      const stills = placed.map((p) => still(p, opts.frameTime!));
      await renderPngs(stills, pages, opts.signal);
      for (const item of stills) appendStill(graph, item, opts);
    } else {
      const lanes = buildLanes(placed);
      await renderPngs(
        lanes.flatMap((lane) => {
          const rect = unionRect(lane.items);
          return lane.items.flatMap((p) =>
            segments(p, opts.fps).map((part) => ({ p: part.p, rect, file: pngPath(part.p, rect) }))
          );
        }),
        pages,
        opts.signal
      );
      lanes.forEach((lane, i) => appendLane(graph, lane, i, opts));
    }
    return true;
  } catch (err) {
    checkAbort(opts.signal);
    warn((err as Error).message);
    return false;
  } finally {
    await pages.close();
  }
}

/** 画一组小标签（联系表时间码）。没有浏览器时返回 null */
export async function renderLabels(
  texts: string[],
  fontSize: number,
  signal?: AbortSignal
): Promise<string[] | null> {
  if (!findBrowser() || !texts.length) return null;
  const style: TextStyle = {
    fontSize,
    fontWeight: 600,
    color: '#FFFFFF',
    backgroundColor: 'rgba(0,0,0,0.68)',
    padding: Math.round(fontSize * 0.4),
    borderRadius: Math.round(fontSize * 0.3),
  };
  const pages = new Pages();
  try {
    const looks = texts.map((t) => lookOf(t, style, 2000));
    const sizes = await measure(looks, pages);
    const jobs = looks.map((look, i) => {
      const w = Math.ceil(sizes[i][0] / 2) * 2;
      const h = Math.ceil(sizes[i][1] / 2) * 2;
      const p = { look, k: 1, rotation: 0, opacity: 1, cx: w / 2, cy: h / 2 } as Placed;
      const rect = { x0: 0, y0: 0, w, h };
      return { p, rect, file: pngPath(p, rect) };
    });
    await renderPngs(jobs, pages, signal);
    return jobs.map((j) => j.file);
  } catch {
    checkAbort(signal);
    return null;
  } finally {
    await pages.close();
  }
}
