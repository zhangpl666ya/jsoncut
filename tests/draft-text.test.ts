import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { closeBrowser, findBrowser } from '../server/browser.ts';
import { hexOf, parseColor, parseColorToFfmpeg } from '../server/color.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';
import {
  draftText,
  draftTexts,
  fontRuns,
  fontTable,
  matchWeight,
  parseFamilies,
  parseWeight,
  readFontFile,
  type DraftCanvas,
  type DraftFace,
  type DraftFonts,
} from '../server/draft-text.ts';
import { measureCaptions, type CaptionLayout } from '../server/text-render.ts';
import type { Clip, TextStyle } from '../src/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-draft-text-test-'));
process.env.JSONCUT_DATA_DIR = path.join(dir, 'data');
const needsBrowser = findBrowser() ? false : '本机没有 Chrome / Edge';
after(async () => {
  await closeBrowser();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const latin = (cp: number) => cp >= 0x20 && cp < 0x2000;
const cjk = (cp: number) => latin(cp) || (cp >= 0x3000 && cp <= 0x9fff) || (cp >= 0xff00 && cp <= 0xffef);
const SEGOE = { typo: { ascent: 0.728, descent: 0.21 }, hhea: { ascent: 1.079, descent: 0.251 } };
const YAHEI = { typo: { ascent: 0.812, descent: 0.253 }, hhea: { ascent: 1.058, descent: 0.262 } };
const face = (file: string, families: string[], weight: number, covers = latin, extra: Partial<DraftFace> = {}): DraftFace => ({
  path: `C:\\F\\${file}`, families, weight, italic: false, width: 5, covers, ...(covers === latin ? SEGOE : YAHEI), ...extra,
});

const segoe = [
  face('segoeui.ttf', ['Segoe UI'], 400),
  face('seguisb.ttf', ['Segoe UI Semibold', 'Segoe UI'], 600),
  face('seguisbi.ttf', ['Segoe UI Semibold', 'Segoe UI'], 600, latin, { italic: true }),
  face('segoeuib.ttf', ['Segoe UI'], 700),
  face('seguibl.ttf', ['Segoe UI Black', 'Segoe UI'], 900),
];
const yahei = [
  face('msyh.ttc', ['Microsoft YaHei UI', '微软雅黑'], 400, cjk),
  face('msyhbd.ttc', ['Microsoft YaHei UI', '微软雅黑'], 700, cjk),
];
const all = [...segoe, face('SegUIVar.ttf', ['Segoe UI Variable'], 400), ...yahei, face('simhei.ttf', ['SimHei', '黑体'], 400, cjk)];
const fonts = fontTable(all);
const FHD = { width: 1920, height: 1080 };
const CANVASES = [FHD, { width: 1080, height: 1920 }, { width: 1080, height: 1080 }];

/** 造一份浏览器会给出的排版。wrapped 表示折过行：底框占满最大宽度 */
function layoutOf(lines: string[], style: TextStyle = {}, canvas: DraftCanvas = FHD, wrapped = false): CaptionLayout {
  const size = style.fontSize ?? 42;
  const pad = style.padding ?? 14;
  const textWidth = Math.max(...lines.map((l) => [...l].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e7f ? size : size * 0.55), 0)));
  return {
    lines,
    textWidth,
    width: wrapped ? canvas.width * 0.88 : textWidth + pad * 2.2,
    height: lines.length * size * 1.25 + pad * 1.3,
    baseline: size * 0.41 - ((lines.length - 1) * size * 1.25) / 2,
    inkTop: 0,
    inkBottom: 0,
  };
}

function run(text: string, style?: TextStyle, canvas: DraftCanvas = FHD, options: { fonts?: DraftFonts; layout?: CaptionLayout | null; opacity?: number } = {}) {
  const layout = options.layout === undefined ? layoutOf(text.split('\n'), style, canvas) : options.layout;
  const out = draftText({ text, style }, canvas, { fonts, ...options, layout });
  const material = out.material as Record<string, any>;
  const content = JSON.parse(material.content) as { text: string; styles: any[] };
  const parts = content.styles.map((s) => [content.text.slice(...(s.range as [number, number])), s.font.path.split('/').pop(), s.bold]);
  return { ...out, material, content, parts, layout };
}
const near = (a: number, b: number, eps = 1e-3, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} 应接近 ${b}`);

/** 按 CapCut 实测的排版规则，从写出的数值反推画面；原点是 JsonCut 的底框中心，y 向下 */
function capcut(out: ReturnType<typeof run>, canvas: DraftCanvas, textWidth: number, faces: DraftFace[] = all) {
  const { material: m, content, shiftX, shiftY } = out;
  const L = (s: any) => (s.size * canvas.width) / 172.8;
  const metrics = (s: any) => {
    const f = faces.find((x) => x.path.replace(/\\/g, '/') === s.font.path)!;
    const em = L(s) / (f.typo.ascent + f.typo.descent);
    return { em, up: f.typo.ascent * em, down: f.typo.descent * em };
  };
  const styleAt = (i: number) => content.styles.find((s) => i >= s.range[0] && i < s.range[1]);
  const lineStyles: any[][] = [];
  let at = 0;
  for (const line of content.text.split('\n')) {
    lineStyles.push([...new Set(Array.from({ length: Math.max(1, line.length) }, (_, i) => styleAt(at + i)))]);
    at += line.length + 1;
  }
  const big = Math.max(...content.styles.map(L));
  const pitch = big * (1 + m.line_spacing);
  const up = Math.max(out.layout?.inkTop ?? 0, ...lineStyles[0].map((s) => metrics(s).up));
  const down = Math.max(out.layout?.inkBottom ?? 0, ...lineStyles.at(-1)!.map((s) => metrics(s).down));
  const blockH = up + (lineStyles.length - 1) * pitch + down;
  const boxW = textWidth + 0.4 * big + 2 * big * m.background_width;
  const boxH = blockH + 0.4 * big + 2 * big * m.background_height;
  return {
    ems: content.styles.map((s) => metrics(s).em),
    pitch,
    baseline: shiftY - blockH / 2 + up,
    textLeft: shiftX - textWidth / 2,
    boxW,
    boxH,
    boxX: shiftX + m.background_horizontal_offset * boxW,
    boxY: shiftY - m.background_vertical_offset * boxH,
    radius: (m.background_round_radius * Math.min(boxW, boxH)) / 2,
    strokes: content.styles.map((s) => (s.strokes[0]?.width ?? 0) * L(s)),
  };
}

test('在 CapCut 里的字号、行距、基线、底框与 JsonCut 一致', () => {
  const cases: Array<[string[], TextStyle, boolean?]> = [
    [['字幕'], {}],
    [['JsonCut'], {}],
    [['AI 写 JSON，你来微调'], {}],
    [['只有中文', 'only Latin'], { fontSize: 60, padding: 30 }],
    [['only Latin', '中文 mixed', 'gy'], { fontSize: 60, padding: 30, borderRadius: 24 }],
    [['第一行', '', '第三行'], { fontSize: 48, padding: 20, borderRadius: 16 }],
    [['折行的字幕', '第二行 ok'], { fontSize: 72, padding: 30 }, true],
    [['折行的字幕', '第二行 ok'], { fontSize: 72, padding: 30, align: 'left' }, true],
    [['折行的字幕', '第二行 ok'], { fontSize: 72, padding: 30, align: 'right' }, true],
  ];
  for (const canvas of CANVASES) {
    for (const [lines, style, wrapped] of cases) {
      const layout = layoutOf(lines, style, canvas, wrapped);
      const out = run(lines.join(wrapped ? '' : '\n'), style, canvas, { layout });
      const got = capcut(out, canvas, layout.textWidth);
      const what = `${canvas.width}x${canvas.height} ${lines.join('/')} ${style.align ?? ''}`;
      const size = style.fontSize ?? 42;
      const padX = (style.padding ?? 14) * 1.1;
      got.ems.forEach((em) => near(em, size, 0.01, `${what} 字号`));
      near(got.pitch, size * 1.25, 0.01, `${what} 行距`);
      near(got.baseline, layout.baseline, 0.01, `${what} 基线`);
      near(got.boxW, layout.width, 0.01, `${what} 底框宽`);
      near(got.boxH, layout.height, 0.01, `${what} 底框高`);
      near(got.boxX, 0, 0.01, `${what} 底框左右`);
      near(got.boxY, 0, 0.01, `${what} 底框上下`);
      near(got.radius, style.borderRadius ?? 10, 0.01, `${what} 圆角`);
      const left = { left: -layout.width / 2 + padX, right: layout.width / 2 - padX - layout.textWidth, center: -layout.textWidth / 2 }[style.align ?? 'center'];
      near(got.textLeft, left, 0.01, `${what} 文字左边`);
      assert.deepEqual(out.notes, [], what);
      assert.equal(out.material.type, 'text');
    }
  }
});

test('底框比 CapCut 的最小留白还紧时取最小，差得明显才说明', () => {
  const tight = run('字幕', { fontSize: 72, padding: 0 });
  assert.deepEqual([tight.material.background_width, tight.material.background_height], [0, 0]);
  assert.ok(tight.notes.some((n) => n.includes('底框')));
  const got = capcut(tight, FHD, tight.layout!.textWidth);
  near(got.boxY, 0, 0.01);
  near(got.baseline, tight.layout!.baseline, 0.01);
  assert.deepEqual(run('字幕', { fontSize: 72, padding: 0, backgroundColor: 'transparent' }).notes, []);
});

test('笔画高出字体升降部时，底框和基线跟着修正', () => {
  for (const lines of [['默认'], ['Åg'], ['默认', 'Åg']]) {
    const layout = { ...layoutOf(lines, { fontSize: 60, padding: 30 }, FHD), inkTop: 62, inkBottom: 18 };
    const out = run(lines.join('\n'), { fontSize: 60, padding: 30 }, FHD, { layout });
    const got = capcut(out, FHD, layout.textWidth);
    near(got.boxH, layout.height, 0.01, '框高');
    near(got.boxY, 0, 0.01, '框位置');
    near(got.baseline, layout.baseline, 0.01, '基线');
  }
});

test('没写样式时用 JsonCut 的默认外观', () => {
  const { material, content } = run('字幕');
  assert.equal(material.id, undefined);
  assert.equal(material.text_color, '#111827');
  assert.deepEqual([material.background_style, material.background_color, material.background_alpha], [1, '#ffffff', 0.88]);
  assert.equal(material.check_flag, 7 | 16);
  assert.equal(material.is_rich_text, false);
  assert.equal(material.force_apply_line_max_width, false);
  assert.deepEqual(content.styles[0].strokes, []);
  near(content.styles[0].fill.content.solid.color[2], 0x27 / 255);
});

test('透明底不写底框，文字位置照样对准', () => {
  for (const backgroundColor of ['transparent', 'rgba(255,0,0,0)', '#ff000000']) {
    const out = run('字幕', { backgroundColor });
    const { material: m } = out;
    assert.deepEqual([m.background_style, m.background_color, m.check_flag, m.background_vertical_offset], [0, '', 7, 0], backgroundColor);
    near(capcut(out, FHD, out.layout!.textWidth).baseline, out.layout!.baseline, 0.01);
  }
});

test('颜色的不透明度只写一处，片段的不透明度写 global_alpha', () => {
  const { material, content } = run('字幕', {
    color: 'rgba(255, 0, 0, 0.5)', strokeColor: 'rgb(0 0 255 / 25%)', strokeWidth: 4, backgroundColor: '#00ff0080',
  }, FHD, { opacity: 0.4 });
  const [s] = content.styles;
  assert.deepEqual([s.fill.alpha, s.fill.content.solid.alpha], [1, 0.5]);
  assert.deepEqual(s.fill.content.solid.color, [1, 0, 0]);
  assert.deepEqual([material.text_color, material.text_alpha], ['#ff0000', 0.5]);
  assert.deepEqual(s.strokes[0].content.solid, { alpha: 0.25, color: [0, 0, 1] });
  assert.deepEqual([material.border_color, material.border_alpha], ['#0000ff', 0.25]);
  assert.equal(material.background_color, '#00ff00');
  near(material.background_alpha, 128 / 255);
  assert.equal(material.global_alpha, 0.4);
  assert.equal(run('字幕').material.global_alpha, 1);
});

test('颜色解析', () => {
  const list: Array<[string, number[] | null]> = [
    ['#f00', [255, 0, 0, 1]],
    ['#F008', [255, 0, 0, 0x88 / 255]],
    ['#112233', [17, 34, 51, 1]],
    ['#11223380', [17, 34, 51, 128 / 255]],
    ['rgb(1,2,3)', [1, 2, 3, 1]],
    ['RGBA(1, 2, 3, .4)', [1, 2, 3, 0.4]],
    ['rgb(100% 0% 50% / 40%)', [255, 0, 127.5, 0.4]],
    ['rgba(300,-5,0,2)', [255, 0, 0, 1]],
    ['hsl(120, 100%, 50%)', [0, 255, 0, 1]],
    ['hsla(-120deg 100% 50% / 0.3)', [0, 0, 255, 0.3]],
    [' White ', [255, 255, 255, 1]],
    ['transparent', [0, 0, 0, 0]],
    ['#12345', null],
    ['rgb(1,2)', null],
    ['rgb(a,b,c)', null],
    ['constructor', null],
    ['', null],
  ];
  for (const [css, want] of list) {
    const got = parseColor(css);
    if (!want) assert.equal(got, null, css);
    else [got!.r * 255, got!.g * 255, got!.b * 255, got!.a].forEach((v, i) => near(v, want[i], 1e-3, css));
  }
  assert.equal(parseColor(undefined), null);
  const { material, notes } = run('字幕', { color: 'nocolor' });
  assert.equal(material.text_color, '#111827');
  assert.ok(notes.some((n) => n.includes('nocolor')));
});

test('同一个颜色写法，成片和草稿画出来是同一个颜色；颜色名和 FFmpeg 的一致', () => {
  const paint = (css: string) => {
    const res = spawnSync(getFfmpegPath(), ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${parseColorToFfmpeg(css, '')}:s=2x2:d=1,format=rgba`, '-frames:v', '1', '-f', 'rawvideo', '-']);
    assert.equal(res.status, 0, `${css}: ${res.stderr}`);
    return [...res.stdout.subarray(0, 4)];
  };
  for (const css of ['#000', '#F08', '#0008', 'rgb(100% 0% 50% / 40%)', 'hsl(120, 100%, 25%)', 'RebeccaPurple', 'transparent']) {
    const c = parseColor(css)!;
    [c.r, c.g, c.b, c.a].forEach((v, i) => near(paint(css)[i], v * 255, 2, css));
  }
  assert.equal(parseColorToFfmpeg('linear-gradient(red, blue)', '0xFFFFFF'), '0xFFFFFF');
  assert.equal(parseColorToFfmpeg(undefined, 'white'), 'white');
  const names = String(spawnSync(getFfmpegPath(), ['-hide_banner', '-colors']).stdout).matchAll(/^(\w+)\s+#([0-9a-f]{6})/gim);
  let n = 0;
  for (const [, name, hex] of names) {
    const c = parseColor(name);
    assert.ok(c, name);
    // FFmpeg 的表里这两个和 CSS 标准不同，以预览（CSS）为准
    if (['MediumPurple', 'PaleVioletRed'].includes(name)) continue;
    assert.equal(hexOf(c!).slice(1), hex.toLowerCase(), name);
    n++;
  }
  assert.ok(n > 130, String(n));
});

test('短颜色、颜色名写的底框和文字都带进草稿', () => {
  const { material, notes } = run('字幕', { color: '#fff', backgroundColor: '#000', strokeColor: 'navy', strokeWidth: 2 });
  assert.deepEqual([material.text_color, material.background_color, material.background_alpha, material.background_style, material.border_color], ['#ffffff', '#000000', 1, 1, '#000080']);
  assert.deepEqual(notes.filter((n) => n.includes('颜色')), []);
});

test('描边露在字外的宽度与 JsonCut 一致，中英文一样粗；太粗时封顶并说明', () => {
  for (const canvas of CANVASES) {
    const out = run('描边 stroke', { fontSize: 100, strokeWidth: 10, strokeColor: '#000', backgroundColor: 'transparent' }, canvas);
    capcut(out, canvas, 0).strokes.forEach((w) => near(w, 5, 0.01));
    assert.equal(out.content.styles.length, 2);
    assert.equal(out.material.check_flag & 8, 8);
    assert.deepEqual(out.notes, []);
  }
  const thick = run('字幕', { fontSize: 20, strokeWidth: 60 });
  assert.equal(thick.content.styles[0].strokes[0].width, 0.18);
  assert.ok(thick.notes.some((n) => n.includes('描边')));
  assert.deepEqual(run('字幕', { strokeWidth: 5, strokeColor: 'transparent' }).content.styles[0].strokes, []);
});

test('中英文各用各的字体，区间首尾相接', () => {
  const text = '  AI 写 JSON，你来微调 ok ';
  const { parts, content } = run(text);
  assert.deepEqual(parts, [
    ['  AI ', 'seguisb.ttf', false],
    ['写 ', 'msyhbd.ttc', false],
    ['JSON', 'seguisb.ttf', false],
    ['，你来微调 ', 'msyhbd.ttc', false],
    ['ok ', 'seguisb.ttf', false],
  ]);
  let at = 0;
  for (const s of content.styles) {
    assert.equal(s.range[0], at);
    assert.ok(s.range[1] > at);
    at = s.range[1];
  }
  assert.equal(at, text.length);
});

test('表情不会被切开，也不单独成段', () => {
  const text = '好👨‍👩‍👧 ok😀！';
  const { parts, content, notes } = run(text);
  assert.equal(content.text, text);
  assert.deepEqual(parts.map((p) => p[0]), ['好👨‍👩‍👧 ', 'ok😀', '！']);
  assert.equal(content.styles.at(-1).range[1], text.length);
  assert.ok(notes.some((n) => n.includes('表情')));
  assert.deepEqual(run('😀').parts, [['😀', 'seguisb.ttf', false]]);
  assert.deepEqual(fontRuns(' \n ', [segoe[0]]), { runs: [{ face: segoe[0], start: 0, end: 3 }], missing: false });
});

test('量到断行就写死换行；没量到就估算，换行交给剪映', () => {
  const long = '这是一条很长的字幕'.repeat(12);
  const lines = [long.slice(0, 54), long.slice(54)];
  const fixed = run(long, {}, FHD, { layout: layoutOf(lines, {}, FHD, true) });
  assert.equal(fixed.content.text, lines.join('\n'));
  assert.equal(fixed.content.styles.at(-1).range[1], long.length + 1);

  const free = run(long, {}, FHD, { layout: null });
  assert.equal(free.content.text, long);
  assert.equal(free.material.type, 'subtitle');
  near(free.material.line_max_width, 0.88 - (14 * 2.2) / 1920);
  assert.ok(free.notes.some((n) => n.includes('换行')));

  // 估算的高度、基线与浏览器的规则一致
  const short = run('短句\r\n第二行\n', {}, FHD, { layout: null });
  assert.equal(short.content.text, '短句\n第二行');
  const got = capcut(short, FHD, 126);
  near(got.boxH, 2 * 52.5 + 18.2, 0.01);
  near(got.boxW, 126 + 30.8, 0.01);
  near(got.baseline, 42 * 0.414 - 26.25, 0.01);
});

test('对齐', () => {
  const of = (align?: TextStyle['align']) => run('字', { align }).material.alignment;
  assert.deepEqual([of('left'), of('center'), of('right'), of()], [0, 1, 2, 1]);
  // 没折行的底框贴着文字，靠左靠右都不用挪
  near(run('一', { align: 'left' }).shiftX, 0);
});

test('字重按 CSS 规则匹配', () => {
  const pick = (weights: number[], want: number) => matchWeight(weights.map((w) => face(`${w}.ttf`, ['x'], w)), want)?.weight;
  assert.equal(pick([300, 400, 700], 600), 700);
  assert.equal(pick([300, 400], 600), 400);
  assert.equal(pick([300, 500, 700], 400), 500);
  assert.equal(pick([300, 700], 400), 300);
  assert.equal(pick([600, 700], 450), 600);
  assert.equal(pick([200, 400], 300), 200);
  assert.equal(pick([400, 700], 300), 400);
  assert.equal(pick([], 400), undefined);
  assert.equal(matchWeight([face('n.ttf', ['x'], 600, latin, { width: 3 }), face('r.ttf', ['x'], 400)], 600)?.weight, 400);
  assert.deepEqual([undefined, 'bold', 'normal', '700', 650, 'x'].map(parseWeight), [400, 700, 400, 700, 650, 400]);
});

test('默认字体栈最粗到 700，点名 Segoe UI 才有 Black；没有粗体文件时才人工加粗', () => {
  assert.deepEqual(run('Hi 你', { fontWeight: 900 }).parts, [['Hi ', 'segoeuib.ttf', false], ['你', 'msyhbd.ttc', false]]);
  assert.equal(run('Hi', { fontWeight: 900, fontFamily: 'Segoe UI' }).parts[0][1], 'seguibl.ttf');
  assert.equal(run('Hi', { fontWeight: 400 }).parts[0][1], 'segoeui.ttf');
  assert.equal(run('Hi', { fontWeight: 900 }, FHD, { fonts: fontTable([...segoe, ...yahei]) }).parts[0][1], 'seguibl.ttf');
  assert.deepEqual(run('Hi 你', { fontWeight: 700, fontFamily: '黑体' }).parts, [['Hi 你', 'simhei.ttf', true]]);
});

test('指定的字体、没装的字体、一款都没有', () => {
  assert.deepEqual(parseFamilies(`"A B", 'C, D', E F , serif`), ['A B', 'C, D', 'E F', 'serif']);
  const known = run('Hi 你', { fontFamily: '微软雅黑' });
  assert.deepEqual([known.parts, known.notes], [[['Hi 你', 'msyhbd.ttc', false]], []]);
  assert.deepEqual(run('Hi', { fontFamily: "NoSuch, 'SimHei'" }).notes, []);
  const unknown = run('Hi 你', { fontFamily: 'NoSuch' });
  assert.deepEqual(unknown.parts, run('Hi 你').parts);
  assert.ok(unknown.notes.some((n) => n.includes('NoSuch')));
  const none = run('Hi 你', {}, FHD, { fonts: fontTable([]) });
  assert.deepEqual(none.parts, [['Hi 你', '', true]]);
  // CapCut 自带的 en.ttf 升降部之和是 1
  near(none.content.styles[0].size, (42 * 172.8) / 1920);
  assert.ok(none.notes.some((n) => n.includes('字体')));
});

/** 只有几张必需表的字体集：第一款用格式 4 的字表，第二款用格式 12 */
function fakeCollection(): Buffer {
  const u16 = (...v: number[]) => Buffer.from(v.flatMap((x) => [(x >> 8) & 255, x & 255]));
  const u32 = (...v: number[]) => Buffer.concat(v.map((x) => u16(x >>> 16, x & 0xffff)));
  // A–C 有字；a–b 靠下标表取字，其中 b 指向空字形
  const f4 = u16(4, 0, 0, 6, 0, 0, 0, 0x43, 0x62, 0xffff, 0, 0x41, 0x61, 0xffff, (1 - 0x41) & 0xffff, 0, 1, 0, 4, 0, 5, 0);
  const f12 = Buffer.concat([u16(12, 0), u32(28, 0, 1, 0x1f600, 0x1f601, 7)]);
  const faces = [
    { names: [[1, 'Fake'], [4, 'Fake Regular']], weight: 400, flags: 0, cmap: Buffer.concat([u16(0, 1, 3, 1), u32(12), f4]), ascent: 900 },
    { names: [[1, 'Fake Heavy'], [16, '假体']], weight: 900, flags: 1, cmap: Buffer.concat([u16(0, 1, 3, 10), u32(12), f12]), ascent: 2000 },
  ].map(({ names, weight, flags, cmap, ascent }) => {
    const strings = names.map(([, s]) => Buffer.from(String(s), 'utf16le').swap16());
    let at = 0;
    const records = names.map(([id], i) => {
      const rec = u16(3, 1, 0x409, Number(id), strings[i].length, at);
      at += strings[i].length;
      return rec;
    });
    const os2 = Buffer.alloc(78);
    os2.writeUInt16BE(weight, 4);
    os2.writeUInt16BE(5, 6);
    os2.writeUInt16BE(flags, 62);
    os2.writeInt16BE(ascent - 150, 68);
    os2.writeInt16BE(-250, 70);
    const head = Buffer.alloc(54);
    head.writeUInt16BE(1000, 18);
    return { 'OS/2': os2, cmap, head, hhea: u16(1, 0, ascent, -200 & 0xffff, 100), name: Buffer.concat([u16(0, names.length, 6 + names.length * 12), ...records, ...strings]) };
  });
  const dirSize = 12 + 5 * 16;
  let data = 20 + faces.length * dirSize;
  const dirs: Buffer[] = [];
  const bodies: Buffer[] = [];
  for (const tables of faces) {
    dirs.push(u32(0x10000), u16(5, 0, 0, 0));
    for (const [tag, body] of Object.entries(tables)) {
      dirs.push(Buffer.from(tag, 'latin1'), u32(0, data, body.length));
      bodies.push(body);
      data += body.length;
    }
  }
  return Buffer.concat([Buffer.from('ttcf'), u32(0x10000, 2, 20, 20 + dirSize), ...dirs, ...bodies]);
}

test('读字体文件：族名、字重、字表、升降部', () => {
  const file = path.join(dir, 'fake.ttc');
  fs.writeFileSync(file, fakeCollection());
  const [a, b] = readFontFile(file);
  assert.deepEqual([a.families, a.weight, a.width, a.italic], [['Fake'], 400, 5, false]);
  assert.deepEqual([b.families, b.weight, b.italic], [['Fake Heavy', '假体'], 900, true]);
  assert.deepEqual([a.typo, a.hhea], [{ ascent: 0.75, descent: 0.25 }, { ascent: 0.9, descent: 0.2 }]);
  // 字体集按路径载入的是第一款
  assert.deepEqual(b.typo, a.typo);
  assert.deepEqual([...'@ABCD`abc😀'].map((c) => a.covers(c.codePointAt(0)!)), [false, true, true, true, false, false, true, false, false, false]);
  // 把第二款提成唯一的一款，读到的就是格式 12 的字表
  const second = fakeCollection();
  second.writeUInt32BE(1, 8);
  second.copy(second, 12, 16, 20);
  fs.writeFileSync(path.join(dir, 'second.ttc'), second);
  const [only] = readFontFile(path.join(dir, 'second.ttc'));
  assert.deepEqual([only.typo.ascent, only.covers(0x1f600), only.covers(0x1f601), only.covers(0x1f602), only.covers(0x41)], [1.85, true, true, false, false]);
  fs.writeFileSync(path.join(dir, 'broken.ttf'), 'not a font');
  assert.throws(() => readFontFile(path.join(dir, 'broken.ttf')));
});

test('浏览器量字幕：断行、尺寸、基线，并整批换成草稿', { skip: needsBrowser }, async () => {
  const items: Array<{ text: string; style?: TextStyle }> = [
    { text: 'JsonCut 字幕' },
    { text: '第一行\n\nthird  \n' },
    { text: '\r\n空行开头' },
    { text: '这是一条很长的字幕，用来看怎么换行 and some English words too，后面还有内容', style: { fontSize: 72, align: 'left' } },
    { text: 'Superlongwordwithoutanyspacesatallthatmustbreaksomewhere', style: { fontSize: 80, padding: 0 } },
    { text: '👨‍👩‍👧😀'.repeat(12), style: { fontSize: 90 } },
  ];
  const first = await measureCaptions(items, 1080);
  assert.ok(first);
  assert.deepEqual(first.map((l) => l.lines.length > 1), [false, true, true, true, true, true]);
  assert.deepEqual(first[0].lines, ['JsonCut 字幕']);
  assert.deepEqual(first[1].lines, ['第一行', '', 'third  ']);
  assert.deepEqual(first[2].lines, ['', '空行开头']);
  first.forEach((l, i) => {
    const { text, style = {} } = items[i];
    const size = style.fontSize ?? 42;
    const pad = style.padding ?? 14;
    const squash = (s: string) => s.replace(/\s+/g, '');
    assert.equal(squash(l.lines.join('')), squash(text));
    near(l.height, l.lines.length * size * 1.25 + pad * 1.3, 0.1, text);
    if (i > 2) near(l.width, 1080 * 0.88, 0.1, text);
    else near(l.width, l.textWidth + pad * 2.2, 0.1, text);
    assert.ok(l.textWidth + pad * 2.2 <= l.width + 0.1, text);
    // 首行的基线在行中线以下
    const inLine = l.baseline + ((l.lines.length - 1) * size * 1.25) / 2;
    assert.ok(inLine > size * 0.2 && inLine < size * 0.6, `${text} 基线 ${inLine}`);
    assert.ok(l.inkTop >= 0 && l.inkTop < size * 1.2 && l.inkBottom >= 0 && l.inkBottom < size * 0.5, `${text} 笔画 ${l.inkTop} ${l.inkBottom}`);
  });
  // Å 的圆圈比 H 高，g 的尾巴在基线下面
  const [plain, tall] = (await measureCaptions([{ text: 'H', style: { fontSize: 100 } }, { text: 'Åg', style: { fontSize: 100 } }], 1080))!;
  assert.ok(plain.inkTop > 60 && plain.inkTop < 80 && plain.inkBottom < 2, `H ${plain.inkTop} ${plain.inkBottom}`);
  assert.ok(tall.inkTop > plain.inkTop + 5 && tall.inkBottom > 12, `Åg ${tall.inkTop} ${tall.inkBottom}`);
  assert.deepEqual(await measureCaptions(items, 1080), first, '第二次来自缓存');
  assert.deepEqual(await measureCaptions([], 1080), []);

  const clips: Clip[] = [
    { id: 'a', start: 0, duration: 2, text: items[3].text, style: items[3].style, transform: { opacity: 0.5 } },
    { id: 'a', start: 2, duration: 2, text: '字幕' },
    { id: 'c', start: 4, duration: 2 },
  ];
  const { texts, notes } = await draftTexts(clips, { width: 1080, height: 1920 }, { fonts });
  assert.equal(texts.size, 2);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /半透明字幕/);
  const long = texts.get(clips[0])!;
  assert.equal(JSON.parse(long.material.content as string).text, first[3].lines.join('\n'));
  assert.equal(long.material.global_alpha, 0.5);
  near(long.shiftX, (first[3].textWidth - first[3].width) / 2 + 14 * 1.1, 0.01);
});
