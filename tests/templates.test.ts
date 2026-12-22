import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser, openPage, closeBrowser } from '../server/browser.ts';
import type { BrowserPage } from '../server/browser.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';
import type { SceneTemplate } from '../server/scenes.ts';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'scenes');
const INDEX: SceneTemplate[] = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf-8'));
const NAMES = ['code', 'terminal', 'title', 'bullets', 'compare', 'browser', 'stat', 'outro'];
const SIZES = [
  [960, 540],
  [540, 960],
  [720, 720],
] as const;

const LONG = '这是一个非常非常长的标题，需要自动缩小并换行 Supercalifragilisticexpialidocious_without_any_spaces';
const CODE = Array.from(
  { length: 30 },
  (_, i) => `const value${i} = await fetchSomething("https://example.com/api/v1/items/${i}"); // 第 ${i} 行`
).join('\n');

const EXTREME: Record<string, Record<string, unknown>> = {
  code: { code: CODE, filename: 'a/very/long/path/to/a/deeply/nested/module/name.ts', language: 'js', highlight: [1, 30, 99] },
  terminal: { title: LONG, lines: [{ cmd: 'echo ' + 'x'.repeat(90) }, ...Array(30).fill({ out: '输出一行' }), { err: LONG }] },
  title: { title: LONG, subtitle: LONG + LONG, kicker: LONG },
  bullets: { title: LONG, items: Array(6).fill({ title: LONG, desc: LONG }) },
  compare: { language: 'py', before: { label: LONG, code: CODE }, after: { label: LONG, code: 'x = 1' } },
  browser: { url: 'example.com/' + 'a'.repeat(120), image: '/不存在的图片.png', zoom: { x: 9, y: -1, scale: 99 }, caption: LONG },
  stat: { label: LONG, value: 123456789.25, from: -5, prefix: '¥', suffix: ' 万次请求', note: LONG },
  outro: { title: LONG, subtitle: LONG, links: [{ label: LONG, url: LONG }, ...Array(5).fill('example.com/' + 'b'.repeat(60))] },
};
const EMPTY: Record<string, Record<string, unknown>> = {
  code: { code: '', highlight: [] },
  terminal: { lines: [] },
  title: {},
  bullets: { items: [] },
  compare: {},
  browser: {},
  stat: {},
  outro: { links: [] },
};

/** 停稳画面里：主体框不出画布，可见文字不出画布、也不被裁掉（可滚动区域只查左右） */
const LAYOUT_CHECK = `(() => {
  const bad = [];
  const tol = 2;
  const outside = (r, box, vertical) =>
    r.left < box.left - tol || r.right > box.right + tol ||
    (vertical && (r.top < box.top - tol || r.bottom > box.bottom + tol));
  const canvas = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (const n of document.querySelectorAll('[data-box]')) {
    const r = n.getBoundingClientRect();
    if (r.width && outside(r, canvas, true)) bad.push('框出画: ' + n.className);
  }
  const walker = document.createTreeWalker(document.querySelector('.stage'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const host = node.parentElement;
    if (!node.textContent.trim() || host.closest('.mock') || !host.checkVisibility({ visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const scroller = host.closest('[data-scroll]');
    for (const r of range.getClientRects()) {
      let clipped = false;
      let ellipsis = false;
      for (let a = host; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.textOverflow === 'ellipsis') { ellipsis = true; break; }
        if (s.overflowX === 'hidden' && a !== scroller && outside(r, a.getBoundingClientRect(), false)) clipped = true;
      }
      if (ellipsis) break;
      if (clipped || outside(r, scroller ? scroller.getBoundingClientRect() : canvas, !scroller)) {
        bad.push('文字溢出: ' + node.textContent.slice(0, 30));
        break;
      }
    }
  }
  return bad.slice(0, 5);
})()`;

async function withPage(
  name: string,
  size: readonly [number, number],
  props: Record<string, unknown> | undefined,
  duration: number,
  run: (page: BrowserPage) => Promise<void>
) {
  const page = await openPage();
  try {
    const [width, height] = size;
    await page.setViewport({ width, height });
    await page.addInitScript(`window.JSONCUT=${JSON.stringify({ props, width, height, fps: 30, duration })}`);
    await page.goto(pathToFileURL(path.join(DIR, `${name}.html`)).href);
    await run(page);
    assert.deepEqual(page.errors, [], `${name} ${width}×${height} 有页面错误`);
  } finally {
    await page.close();
  }
}
const shot = (page: BrowserPage) => page.screenshot({ format: 'png' });

/** 两张截图最大的通道差。文字边缘的抗锯齿舍入会有十几的浮动，看不出来；状态错了会差很多 */
function maxDiff(a: Buffer, b: Buffer): number {
  if (a.equals(b)) return 0;
  const [x, y] = [a, b].map(
    (input) =>
      spawnSync(getFfmpegPath(), ['-v', 'error', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input, maxBuffer: 1 << 28 }).stdout
  );
  assert.ok(x.length > 0 && x.length === y.length, '截图解码失败');
  let max = 0;
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i] - y[i]));
  return max;
}

test('模板清单完整，参数都有说明', () => {
  assert.deepEqual(INDEX.map((t) => t.name), NAMES);
  for (const t of INDEX) {
    assert.ok(t.title && t.description && t.duration > 0, t.name);
    assert.deepEqual(Object.keys(t.propsHelp).sort(), Object.keys(t.props).sort(), t.name);
  }
});

test('单文件自包含：不引用任何外部资源，预览参数与清单一致', () => {
  for (const t of INDEX) {
    const html = fs.readFileSync(path.join(DIR, `${t.name}.html`), 'utf-8');
    assert.doesNotMatch(html, /<link\b|<script[^>]+src=|@import|url\(\s*['"]?https?:|\bfetch\(|XMLHttpRequest|WebSocket/, t.name);
    const sample = html.match(/const SAMPLE = (\{[\s\S]*?\n\});/);
    assert.ok(sample, t.name);
    assert.deepEqual(JSON.parse(sample[1]), { duration: t.duration, props: t.props }, t.name);
  }
});

describe('浏览器渲染', { skip: findBrowser() ? false : '找不到浏览器内核', concurrency: 4 }, () => {
  after(() => closeBrowser());

  test('直接打开模板即可预览', async () => {
    for (const t of INDEX) {
      const page = await openPage();
      try {
        await page.goto(pathToFileURL(path.join(DIR, `${t.name}.html`)).href);
        assert.equal(await page.evaluate('typeof window.seek'), 'function', t.name);
        assert.deepEqual(page.errors, [], t.name);
      } finally {
        await page.close();
      }
    }
  });

  for (const t of INDEX) {
    test(`${t.name}：同一时刻画面一致，与跳转顺序无关`, async () => {
      const mid = t.duration * 0.43;
      let first: Buffer | undefined;
      await withPage(t.name, SIZES[0], t.props, t.duration, async (page) => {
        await page.evaluate(`window.seek(${mid})`);
        first = await shot(page);
        for (const at of [t.duration, 0, t.duration * 0.8]) await page.evaluate(`window.seek(${at})`);
        await page.evaluate(`window.seek(${mid})`);
        const diff = maxDiff(first, await shot(page));
        assert.ok(diff <= 24, `来回跳转后画面变了，最大差 ${diff}`);
      });
      await withPage(t.name, SIZES[0], t.props, t.duration, async (page) => {
        await page.evaluate(`window.seek(${mid})`);
        assert.ok(first!.equals(await shot(page)), '重新打开后画面变了');
      });
    });

    test(`${t.name}：各画幅下示例、极端、空参数都不溢出不报错`, async () => {
      const cases = [
        ['示例', t.props, t.duration],
        ['极端', EXTREME[t.name], t.duration],
        ['空参数', EMPTY[t.name], 1],
        ['缺参数', undefined, 0.4],
      ] as const;
      for (const [label, props, duration] of cases) {
        for (const size of SIZES) {
          await withPage(t.name, size, props, duration, async (page) => {
            for (const at of [0, duration / 2, duration]) await page.evaluate(`window.seek(${at})`);
            assert.deepEqual(await page.evaluate(LAYOUT_CHECK), [], `${t.name} ${label} ${size.join('×')}`);
          });
        }
      }
    });
  }
});
