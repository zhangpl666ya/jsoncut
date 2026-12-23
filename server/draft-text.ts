/**
 * 剪映 / CapCut 草稿里的字幕：把 JsonCut 的字幕样式换成 materials.texts 里的一项，保持可以直接改字。
 * 外观只认 src/utils/captionStyle.ts，断行和基线由 text-render.ts 的 measureCaptions 量得。
 *
 * 草稿格式没有文档，下面的排版规则是用 CapCut 8.1.1 导出 1920×1080、1080×1080、1080×1920 的画面量出来的：
 * - size 只跟画布宽度走，与字体、画布高度无关；换成像素后等于字体 typo 升部与降部之和，不是字身，
 *   所以同一条字幕里每款字体的 size 都不同；
 * - 行距 = 全条最大的那个「size 像素」×（1 + line_spacing）；整块高度 = 首行升部 + 行距 ×（行数 − 1）+ 末行降部，
 *   按这个高度上下居中，按字宽左右居中；
 * - 底框 = 文字块 + 固定留白 + 可调留白，可调的最小是 0；
 * - 描边画在字外，不吃掉填充；
 * - fill.alpha 与 solid.alpha 相乘；片段的 clip.alpha 对字幕不起作用，不透明度要写 global_alpha。
 *   它对文字和底框分别起作用，所以半透明时底框会从字下面透出来，和 JsonCut 整体变淡略有差别；
 * - type 是 text 时从不自动换行，subtitle 按 line_max_width 换行；range 按 UTF-16 计。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { estimateTextBox } from '../src/utils/captionPresets.ts';
import { captionBoxStyle, captionFontFamily } from '../src/utils/captionStyle.ts';
import { bakeMotion, transformAt } from '../src/utils/keyframes.ts';
import { hexOf, parseColor, type Rgba } from './color.ts';
import { CAPTION_MAX_WIDTH, measureCaptions, type CaptionLayout } from './text-render.ts';
import type { Clip } from './types.ts';

export interface DraftCanvas {
  width: number;
  height: number;
}

// ---------------------------------------------------------------- 换算

/** CapCut 8.1.1 实测值；unit 都指「size 换成的工程像素」，底框的 unit 取全条最大的 */
export const CALIBRATION = {
  /** size 为 1 时的工程像素 */
  unit: (canvas: DraftCanvas) => canvas.width / 172.8,
  /** line_spacing 为 0 时行距正好是 unit */
  lineSpacing: (pitchPx: number, unitPx: number) => pitchPx / unitPx - 1,
  /** 底框两边合计的固定留白，unit 的倍数 */
  backgroundBase: 0.4,
  /** background_width / background_height 每 1 在两边各加一个 unit */
  background: (extraPx: number, unitPx: number) => Math.max(0, extraPx / (2 * unitPx)),
  /** background_round_radius 为 1 时是半圆头 */
  radius: (radiusPx: number, boxW: number, boxH: number) => Math.min(1, radiusPx / (Math.min(boxW, boxH) / 2)),
  /** strokes[].width，超过上限不再变粗 */
  stroke: (outsidePx: number, unitPx: number) => outsidePx / unitPx,
  strokeMax: 0.18,
};

/** 没有字体文件时 CapCut 用自带的 en.ttf，这是它的升部与降部 */
const FALLBACK_METRICS: FaceMetrics = { ascent: 0.795, descent: 0.205 };

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 加 0 去掉负零 */
const round = (v: number) => Number(v.toFixed(6)) + 0;
const rgbOf = (c: Rgba) => [round(c.r), round(c.g), round(c.b)];

// ---------------------------------------------------------------- 字体

/** 基线以上、以下各占字身的多少，都是正数 */
export interface FaceMetrics {
  ascent: number;
  descent: number;
}

export interface DraftFace {
  path: string;
  /** 各语言的族名，含「Segoe UI Semibold」这类把字重写进族名的叫法 */
  families: string[];
  weight: number;
  italic: boolean;
  /** 字宽等级，5 是正常，小于 5 是窄体 */
  width: number;
  /** OS/2 表的 typo 升降部，剪映按它排版 */
  typo: FaceMetrics;
  /** hhea 表的升降部，浏览器按它放基线 */
  hhea: FaceMetrics;
  covers(codePoint: number): boolean;
}

/** 小写族名 → 该族的各个字体文件 */
export type DraftFonts = ReadonlyMap<string, readonly DraftFace[]>;

export function fontTable(faces: readonly DraftFace[]): DraftFonts {
  const table = new Map<string, DraftFace[]>();
  for (const face of faces) {
    for (const family of new Set(face.families.map((f) => f.trim().toLowerCase()))) {
      const list = table.get(family);
      if (list) list.push(face);
      else table.set(family, [face]);
    }
  }
  return table;
}

/** CSS font-family 列表拆成族名 */
export function parseFamilies(list: string): string[] {
  return [...list.matchAll(/"([^"]*)"|'([^']*)'|([^,'"]+)/g)].map((m) => (m[1] ?? m[2] ?? m[3]).trim()).filter(Boolean);
}

export function parseWeight(value: string | number | undefined): number {
  const named: Record<string, number> = { normal: 400, bold: 700, bolder: 700, lighter: 100 };
  const n = named[String(value).trim().toLowerCase()] ?? Number(value);
  return n >= 1 && n <= 1000 ? n : 400;
}

/** CSS 字重匹配：400–500 先往上找到 500，再往下，再往上；更细的先往下，更粗的先往上 */
export function matchWeight(faces: readonly DraftFace[], weight: number): DraftFace | undefined {
  const cost = (w: number) => {
    if (w === weight) return 0;
    if (weight >= 400 && weight <= 500) return w > weight && w <= 500 ? w - weight : w < weight ? 1000 + weight - w : 2000 + w;
    return weight < 400 === w < weight ? Math.abs(w - weight) : 1000 + Math.abs(w - weight);
  };
  // 斜体和窄体只在没有别的可选时用
  const rank = (f: DraftFace) => (f.italic ? 1e6 : 0) + Math.abs(f.width - 5) * 1e4 + cost(f.weight);
  return faces.reduce<DraftFace | undefined>((best, f) => (best && rank(best) <= rank(f) ? best : f), undefined);
}

/** 默认字体栈里的中文字体一款都没装时再试这些 */
const CJK_FALLBACK = ['Noto Sans SC', 'Source Han Sans SC', 'DengXian', 'SimHei'];

/** 按浏览器的顺序列出可用字体：每个字用第一款有它的 */
function fontChain(families: string[], weight: number, fonts: DraftFonts): DraftFace[] {
  const chain: DraftFace[] = [];
  for (const family of families) {
    let key = family.toLowerCase();
    let want = weight;
    // Segoe UI Variable 是可变字体，草稿只能写文件路径、选不了字重；换成字形相同的静态版，它最粗到 700
    if (/^segoe ui variable (text|display|small)$/.test(key) && fonts.has('segoe ui variable')) {
      key = 'segoe ui';
      want = Math.min(700, weight);
    }
    const face = matchWeight(fonts.get(key) ?? [], want);
    if (face && !chain.includes(face)) chain.push(face);
  }
  return chain;
}

export interface FontRun {
  face: DraftFace | null;
  /** UTF-16 下标，[start, end) */
  start: number;
  end: number;
}

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

/** 按字体切段，首尾相接盖住全文。空白和哪款字体都没有的字跟着前一段；missing 表示有后一种 */
export function fontRuns(text: string, chain: readonly DraftFace[]): { runs: FontRun[]; missing: boolean } {
  const runs: FontRun[] = [];
  let missing = false;
  for (const { segment, index } of graphemes.segment(text)) {
    if (/^[\s\p{Cc}\p{Cf}]*$/u.test(segment)) continue;
    const emoji = /\p{Emoji_Presentation}|\uFE0F/u.test(segment);
    const face = emoji ? undefined : chain.find((f) => f.covers(segment.codePointAt(0)!));
    if (!face) {
      missing = true;
      continue;
    }
    const last = runs.at(-1);
    if (last?.face === face) continue;
    if (last) last.end = index;
    runs.push({ face, start: last ? index : 0, end: text.length });
  }
  if (!runs.length) runs.push({ face: chain[0] ?? null, start: 0, end: text.length });
  return { runs, missing };
}

// ---------------------------------------------------------------- 本机字体

type Read = (pos: number, length: number) => Buffer;

function withFile<T>(file: string, use: (read: Read) => T): T {
  const fd = fs.openSync(file, 'r');
  try {
    return use((pos, length) => {
      const buf = Buffer.alloc(length);
      return buf.subarray(0, fs.readSync(fd, buf, 0, length, pos));
    });
  } finally {
    fs.closeSync(fd);
  }
}

/** cmap 表 → 有没有这个字。只认 Unicode 的格式 4 和 12 */
function readCmap(cmap: Buffer): (cp: number) => boolean {
  let best = -1;
  let format = 0;
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const platform = cmap.readUInt16BE(4 + i * 8);
    const encoding = cmap.readUInt16BE(6 + i * 8);
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue;
    const at = cmap.readUInt32BE(8 + i * 8);
    const f = cmap.readUInt16BE(at);
    if ((f === 4 || f === 12) && f > format) [best, format] = [at, f];
  }
  if (best < 0) return () => false;
  const t = cmap.subarray(best);
  const count = format === 12 ? t.readUInt32BE(12) : t.readUInt16BE(6) / 2;
  const endOf = (i: number) => (format === 12 ? t.readUInt32BE(20 + i * 12) : t.readUInt16BE(14 + i * 2));
  return (cp) => {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (endOf(mid) < cp) lo = mid + 1;
      else hi = mid;
    }
    if (lo === count) return false;
    if (format === 12) {
      const from = t.readUInt32BE(16 + lo * 12);
      return cp >= from && t.readUInt32BE(24 + lo * 12) + cp - from !== 0;
    }
    const from = t.readUInt16BE(16 + (count + lo) * 2);
    if (cp < from) return false;
    const delta = t.readUInt16BE(16 + (count * 2 + lo) * 2);
    const slot = 16 + (count * 3 + lo) * 2;
    const offset = t.readUInt16BE(slot);
    const at = slot + offset + (cp - from) * 2;
    if (offset && at + 2 > t.length) return false;
    const glyph = offset ? t.readUInt16BE(at) : cp;
    return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
  };
}

function lazy<T>(make: () => T, fallback: T): () => T {
  let value: T | undefined;
  return () => {
    if (value === undefined) {
      try {
        value = make();
      } catch {
        value = fallback;
      }
    }
    return value;
  };
}

/** 读字体文件里的族名、字重；字表和升降部用到才读 */
export function readFontFile(file: string): DraftFace[] {
  return withFile(file, (read) => {
    const head = read(0, 12);
    let starts = [0];
    if (head.toString('latin1', 0, 4) === 'ttcf') {
      const count = Math.min(64, head.readUInt32BE(8));
      const list = read(12, count * 4);
      starts = Array.from({ length: count }, (_, i) => list.readUInt32BE(i * 4));
    }
    const table = (from: Read, start: number, tag: string) => {
      const dir = from(start + 12, from(start + 4, 2).readUInt16BE(0) * 16);
      for (let o = 0; o < dir.length; o += 16) {
        if (dir.toString('latin1', o, o + 4) === tag) return from(dir.readUInt32BE(o + 8), dir.readUInt32BE(o + 12));
      }
      throw new Error(`${file} 没有 ${tag} 表`);
    };
    // 草稿只写文件路径，字体集载入的是第一款，所以字表和升降部都取第一款的
    const covers = lazy(() => withFile(file, (again) => readCmap(table(again, starts[0], 'cmap'))), () => false);
    const metrics = lazy(() => withFile(file, (again) => {
      const em = table(again, starts[0], 'head').readUInt16BE(18);
      const read2 = (tag: string, at: number, spare: FaceMetrics): FaceMetrics => {
        const t = table(again, starts[0], tag);
        const m = { ascent: t.readInt16BE(at) / em, descent: Math.abs(t.readInt16BE(at + 2)) / em };
        return m.ascent + m.descent > 0 ? m : spare;
      };
      const typo = read2('OS/2', 68, FALLBACK_METRICS);
      return { typo, hhea: read2('hhea', 4, typo) };
    }), { typo: FALLBACK_METRICS, hhea: FALLBACK_METRICS });
    return starts.map((start) => {
      const os2 = table(read, start, 'OS/2');
      const name = table(read, start, 'name');
      const families = new Set<string>();
      const strings = name.readUInt16BE(4);
      for (let i = 0; i < name.readUInt16BE(2); i++) {
        const o = 6 + i * 12;
        // 1 族名，16 排版族名，21 按字重字宽归并的族名
        if (name.readUInt16BE(o) !== 3 || ![1, 16, 21].includes(name.readUInt16BE(o + 6))) continue;
        const at = strings + name.readUInt16BE(o + 10);
        families.add(Buffer.from(name.subarray(at, at + (name.readUInt16BE(o + 8) & ~1))).swap16().toString('utf16le'));
      }
      return {
        path: file,
        families: [...families],
        weight: os2.readUInt16BE(4),
        width: os2.readUInt16BE(6),
        italic: (os2.readUInt16BE(62) & 0x201) !== 0,
        get typo() {
          return metrics().typo;
        },
        get hhea() {
          return metrics().hhea;
        },
        covers: (cp: number) => covers()(cp),
      };
    });
  });
}

/** 装在两个字体目录之外的字体只登记在注册表里 */
function registeredFonts(): string[] {
  const res = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'], { windowsHide: true, timeout: 3000 });
  if (res.status !== 0) return [];
  // 输出用系统代码页；解错的路径不存在，自然被跳过
  const text = new TextDecoder('gb18030').decode(res.stdout);
  return [...text.matchAll(/REG_SZ\s+([a-z]:\\.+?)\s*$/gim)].map((m) => m[1]);
}

let installed: DraftFonts | undefined;

/** 本机装的字体，每个进程只扫一次。非 Windows 返回空表 */
export function installedFonts(env: NodeJS.ProcessEnv = process.env): DraftFonts {
  if (installed) return installed;
  const files = new Map<string, string>();
  if (process.platform === 'win32') {
    const add = (file: string) => {
      if (/\.(ttf|otf|ttc|otc)$/i.test(file)) files.set(path.normalize(file).toLowerCase(), path.normalize(file));
    };
    const dirs = [path.join(env.SystemRoot || 'C:\\Windows', 'Fonts')];
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
    for (const dir of dirs) {
      try {
        for (const name of fs.readdirSync(dir)) add(path.join(dir, name));
      } catch {
        // 没有按用户安装过字体时目录不存在
      }
    }
    registeredFonts().forEach(add);
  }
  const faces: DraftFace[] = [];
  for (const file of files.values()) {
    try {
      faces.push(...readFontFile(file));
    } catch {
      // 损坏或读不到的字体当作没装
    }
  }
  return (installed = fontTable(faces));
}

// ---------------------------------------------------------------- 字幕

export interface DraftTextOptions {
  fonts: DraftFonts;
  /** 浏览器量出的排版，按它写死换行；没有时靠估算，换行交给剪映 */
  layout?: CaptionLayout | null;
  /** 片段开头的不透明度 */
  opacity?: number;
  appName?: string;
}

export interface DraftText {
  /** materials.texts 的一项，缺 id */
  material: Record<string, unknown>;
  /** 带不过去的。同样的问题措辞相同，整批字幕可以直接去重 */
  notes: string[];
  /**
   * 片段位置要加的偏移（工程像素，y 向下，缩放和旋转之前）。JsonCut 的坐标是底框中心，剪映的是文字块中心，
   * 两边基线高低也不同；底框已反向挪回，加上偏移后文字和底框都在原位。
   */
  shiftX: number;
  shiftY: number;
}

/** 底框比 JsonCut 大出多少像素才值得说 */
const VISIBLE = 3;

/** 没有浏览器时按字数估的排版；rows 是估计的行数 */
function estimateLayout(text: string, fontPx: number, lineHeight: number, [padY, padX]: number[], canvas: DraftCanvas, face?: DraftFace): CaptionLayout & { rows: number } {
  const lines = text.replace(/\n$/, '').split('\n');
  const box = estimateTextBox(lines.join('\n'), { fontSize: fontPx, padding: 0 }, canvas.width - (2 * padX) / CAPTION_MAX_WIDTH);
  const rows = Math.max(lines.length, Math.round(box.height / (fontPx * lineHeight)));
  const { ascent, descent } = face?.hhea ?? FALLBACK_METRICS;
  return {
    rows,
    lines,
    textWidth: box.width,
    width: rows > lines.length ? canvas.width * CAPTION_MAX_WIDTH : box.width + 2 * padX,
    height: rows * lineHeight * fontPx + 2 * padY,
    baseline: ((ascent - descent - (rows - 1) * lineHeight) / 2) * fontPx,
    inkTop: 0,
    inkBottom: 0,
  };
}

export function draftText(clip: Pick<Clip, 'text' | 'name' | 'style'>, canvas: DraftCanvas, options: DraftTextOptions): DraftText {
  const { fonts, opacity = 1, appName = 'CapCut' } = options;
  const notes: string[] = [];
  const style = clip.style;
  const box = captionBoxStyle(style, 1);
  const defaults = captionBoxStyle(undefined, 1);
  const fontPx = Number(box.fontSize) > 0 ? Number(box.fontSize) : defaults.fontSize;
  const [padY, padX] = box.padding.split(' ').map((v) => Math.max(0, parseFloat(v) || 0));
  const color = (value: string, fallback: string) => {
    const parsed = parseColor(value);
    if (!parsed && value) notes.push(`认不出字幕颜色「${value}」，换成了默认颜色`);
    return parsed ?? parseColor(fallback)!;
  };

  // 字体与断行
  const asked = style?.fontFamily?.trim() ? parseFamilies(style.fontFamily) : [];
  const weight = parseWeight(box.fontWeight);
  const chain = fontChain([...parseFamilies(captionFontFamily(style?.fontFamily)), ...CJK_FALLBACK], weight, fonts);
  if (!chain.length) notes.push(`没有找到字幕字体的文件，${appName} 会用它自己的默认字体`);
  else if (asked.length && !fontChain(asked, weight, fonts).length) notes.push(`本机没有字幕字体「${asked[0]}」，换成了默认字体`);
  const estimated = options.layout ? null : estimateLayout((clip.text ?? '').replace(/\r\n?/g, '\n'), fontPx, box.lineHeight, [padY, padX], canvas, chain[0]);
  const layout = options.layout ?? estimated!;
  const text = layout.lines.join('\n');
  const rows = estimated?.rows ?? layout.lines.length;
  if (estimated) notes.push(`没能用浏览器量字幕：位置和底框按估算写，太长的由 ${appName} 自己换行，可能和 JsonCut 不同`);
  const { runs, missing } = fontRuns(text, chain);
  if (missing && chain.length) notes.push(`字幕里有表情或所选字体没有的字，由 ${appName} 自己挑字体显示，样子可能不同`);

  // 文字块
  const metricsOf = (run: FontRun) => run.face?.typo ?? FALLBACK_METRICS;
  const unitOf = (run: FontRun) => (metricsOf(run).ascent + metricsOf(run).descent) * fontPx;
  const unit = Math.max(...runs.map(unitOf));
  const pitch = box.lineHeight * fontPx;
  /** 一行里最大的升部或降部；空行算在换行符所在的那段 */
  const extent = (side: keyof FaceMetrics, start: number, end: number) =>
    Math.max(...runs.filter((r) => r.start < Math.max(end, start + 1) && r.end > Math.min(start, text.length - 1)).map((r) => metricsOf(r)[side])) * fontPx;
  // 笔画超出字体升降部时，文字块会被撑高
  const ascent = text ? Math.max(layout.inkTop, extent('ascent', 0, layout.lines[0].length)) : 0;
  const descent = text ? Math.max(layout.inkBottom, extent('descent', text.length - layout.lines.at(-1)!.length, text.length)) : 0;
  const blockH = ascent + (rows - 1) * pitch + descent;

  // 位置：左右靠边的折行字幕，文字块不在底框正中
  const align = box.textAlign === 'left' || box.textAlign === 'right' ? box.textAlign : 'center';
  const slack = (layout.width - layout.textWidth) / 2 - padX;
  const shiftX = align === 'center' ? 0 : align === 'left' ? -slack : slack;
  const shiftY = layout.baseline - (ascent - blockH / 2);

  // 颜色与描边
  const fill = color(box.color, defaults.color);
  const [, strokePx, strokeCss] = /^([\d.]+)px (.*)$/.exec(box.WebkitTextStroke ?? '') ?? [];
  const strokeColor = strokePx ? color(strokeCss, '#000000') : null;
  const stroke = strokeColor && strokeColor.a > 0 ? strokeColor : null;
  // JsonCut 的描边居中于轮廓，里面一半被填充盖住
  const strokeOf = (run: FontRun) => CALIBRATION.stroke(Number(strokePx) / 2, unitOf(run));
  if (stroke && runs.some((r) => strokeOf(r) > CALIBRATION.strokeMax)) notes.push(`字幕描边超过 ${appName} 的上限，会比 JsonCut 细`);
  const strokeWidth = (run: FontRun) => round(Math.min(CALIBRATION.strokeMax, strokeOf(run)));

  // 底框
  const back = color(box.backgroundColor, defaults.backgroundColor);
  const hasBack = back.a > 0;
  if (hasBack && opacity < 0.99) notes.push(`半透明字幕的底框会从字下面透出来一点，和 JsonCut 的整体变淡略有差别`);
  const base = CALIBRATION.backgroundBase * unit;
  const extraX = round(CALIBRATION.background(layout.width - layout.textWidth - base, unit));
  const extraY = round(CALIBRATION.background(layout.height - blockH - base, unit));
  const boxW = layout.textWidth + base + 2 * unit * extraX;
  const boxH = blockH + base + 2 * unit * extraY;
  if (hasBack && Math.max(boxW - layout.width, boxH - layout.height) > VISIBLE) notes.push(`${appName} 的字幕底框有最小留白，部分底框会比 JsonCut 里大一圈`);

  const perUnit = CALIBRATION.unit(canvas);
  const styles = runs.map((run) => ({
    fill: { alpha: 1, content: { render_type: 'solid', solid: { alpha: round(fill.a), color: rgbOf(fill) } } },
    font: { id: '', path: run.face?.path.replace(/\\/g, '/') ?? '' },
    size: round(unitOf(run) / perUnit),
    // 找到真正的粗体文件就不再人工加粗；界线与浏览器相同
    bold: weight >= 600 && (run.face?.weight ?? 400) < 600,
    italic: false,
    underline: false,
    strokes: stroke ? [{ content: { solid: { alpha: round(stroke.a), color: rgbOf(stroke) } }, width: strokeWidth(run) }] : [],
    range: [run.start, run.end],
  }));

  return {
    material: {
      type: estimated ? 'subtitle' : 'text',
      name: clip.name || '',
      content: JSON.stringify({ text, styles }),
      font_size: styles[0].size,
      font_path: styles[0].font.path,
      text_size: 30,
      text_color: hexOf(fill),
      text_alpha: round(fill.a),
      use_effect_default_color: false,
      is_rich_text: false,
      initial_scale: 1,
      global_alpha: round(clamp01(opacity)),
      alignment: { left: 0, center: 1, right: 2 }[align],
      typesetting: 0,
      letter_spacing: 0,
      line_spacing: round(CALIBRATION.lineSpacing(pitch, unit)),
      line_feed: 1,
      line_max_width: estimated ? round(Math.max(0.05, CAPTION_MAX_WIDTH - (2 * padX) / canvas.width)) : 0.82,
      force_apply_line_max_width: false,
      fixed_width: -1,
      fixed_height: -1,
      inner_padding: -1,
      has_shadow: false,
      border_color: stroke ? hexOf(stroke) : '',
      border_alpha: stroke ? round(stroke.a) : 1,
      border_width: stroke ? strokeWidth(runs[0]) : 0.08,
      border_mode: 0,
      background_style: hasBack ? 1 : 0,
      background_color: hasBack ? hexOf(back) : '',
      background_alpha: hasBack ? round(back.a) : 1,
      background_fill: '',
      background_width: hasBack ? extraX : 0.14,
      background_height: hasBack ? extraY : 0.14,
      background_round_radius: hasBack ? round(CALIBRATION.radius(Math.max(0, Number(box.borderRadius) || 0), boxW, boxH)) : 0,
      // 以底框自身的宽高为 1，向右、向上为正
      background_horizontal_offset: hasBack ? round(-shiftX / boxW) : 0,
      background_vertical_offset: hasBack ? round(shiftY / boxH) : 0,
      // 8 描边，16 底框
      check_flag: 7 | (stroke ? 8 : 0) | (hasBack ? 16 : 0),
      recognize_task_id: '',
      recognize_text: '',
      recognize_model: '',
      punc_model: '',
    },
    notes: [...new Set(notes)],
    shiftX: round(shiftX),
    shiftY: round(shiftY),
  };
}

/** 整个工程的字幕一次量完、逐条换算。clips 传工程里的原对象，结果按原对象取；没有文字的跳过 */
export async function draftTexts(
  clips: readonly Clip[],
  canvas: DraftCanvas,
  options: { appName?: string; fonts?: DraftFonts } = {}
): Promise<{ texts: Map<Clip, DraftText>; notes: string[] }> {
  const list = clips.filter((c) => c.text);
  const texts = new Map<Clip, DraftText>();
  if (!list.length) return { texts, notes: [] };
  const layouts = await measureCaptions(list, canvas.width);
  const fonts = options.fonts ?? installedFonts();
  list.forEach((clip, i) => {
    const opacity = transformAt(bakeMotion(clip), 0).opacity;
    texts.set(clip, draftText(clip, canvas, { fonts, layout: layouts?.[i], opacity, appName: options.appName }));
  });
  return { texts, notes: [...new Set([...texts.values()].flatMap((t) => t.notes))] };
}
