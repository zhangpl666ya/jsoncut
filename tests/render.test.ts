import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { closeBrowser, findBrowser } from '../server/browser.ts';
import { buildComposition, exportProjectToMp4, filterArgs, getFfmpegPath, makeWorkDir } from '../server/ffmpeg.ts';
import { renderContactSheet, renderProjectFrame } from '../server/render-frame.ts';
import { handleAiRoutes } from '../server/routes/ai.ts';
import { validateProject } from '../server/validate.ts';
import { computeClipEffectiveGain } from '../src/hooks/usePlaybackClock.ts';
import type { Clip, ProjectData, Track } from '../src/types.ts';
import { fadeLevel, fadesOf, pictureFadesOf } from '../src/utils/fades.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-render-test-'));
process.env.JSONCUT_DATA_DIR = path.join(dir, 'data');
const needsBrowser = findBrowser() ? false : '本机没有 Chrome / Edge';
const W = 320;
const H = 180;

function ffmpeg(args: string[], input?: Buffer): Buffer {
  const res = spawnSync(getFfmpegPath(), ['-v', 'error', '-y', ...args], { input, cwd: dir, maxBuffer: 1 << 28 });
  assert.equal(res.status, 0, String(res.stderr));
  return res.stdout;
}

const rgb = (png: Buffer) => ffmpeg(['-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], png);
const videoFrame = (file: string, n: number) =>
  ffmpeg(['-i', file, '-vf', `select=eq(n\\,${n})`, '-vsync', '0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
const pixel = (raw: Buffer, x: number, y: number, width = W) => [...raw.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
const meanDiff = (a: Buffer, b: Buffer) => {
  assert.equal(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};
const near = (actual: number[], expected: number[], tolerance: number, message: string) =>
  assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${message}：实际 ${actual}，应接近 ${expected}`);

const clip = (id: string, start: number, duration: number, extra: Partial<Clip> = {}): Clip => ({ id, start, duration, ...extra });
const track = (type: Track['type'], clips: Clip[], id = type as string): Track => ({ id, type, name: id, clips });
function project(tracks: Track[], background = '#000000'): ProjectData {
  return {
    version: '1.0',
    meta: { title: '测试', width: W, height: H, fps: 30, background },
    assets: {
      moving: { type: 'video', src: './moving.mp4' },
      bands: { type: 'video', src: './bands.mp4' },
      red: { type: 'video', src: './red.mp4' },
      blue: { type: 'video', src: './blue.mp4' },
      gif: { type: 'image', src: './anim.gif' },
    },
    tracks,
    annotations: [],
  };
}

async function exportTo(p: ProjectData, name: string): Promise<string> {
  const out = path.join(dir, name);
  await exportProjectToMp4(p, dir, out, undefined, 'high');
  return out;
}

before(() => {
  const encode = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p'];
  ffmpeg(['-f', 'lavfi', '-i', `testsrc2=s=${W}x${H}:r=30:d=12`, ...encode, 'moving.mp4']);
  // 0～3 秒红色无声，3～6 秒绿色带蜂鸣
  ffmpeg([
    '-f', 'lavfi', '-i', `color=red:s=${W}x${H}:r=30:d=3`,
    '-f', 'lavfi', '-i', `color=0x00ff00:s=${W}x${H}:r=30:d=3`,
    '-f', 'lavfi', '-i', 'aevalsrc=sin(2*PI*440*t)*gte(t\\,3):d=6:s=44100',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a', ...encode, '-c:a', 'aac', 'bands.mp4',
  ]);
  ffmpeg(['-f', 'lavfi', '-i', `color=red:s=${W}x${H}:r=30:d=2`, ...encode, 'red.mp4']);
  ffmpeg(['-f', 'lavfi', '-i', `color=blue:s=${W}x${H}:r=30:d=2`, ...encode, 'blue.mp4']);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=s=64x64:r=5:d=1', 'anim.gif']);
});

after(async () => {
  await closeBrowser();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('单帧与成片同一时刻像素一致（裁切、倍速、长偏移、运镜、GIF）', async () => {
  const p = project([
    track('video', [
      clip('a', 0, 3, { assetId: 'moving', trimStart: 2.5 }),
      clip('b', 3, 2, { assetId: 'moving', trimStart: 1, speed: 2 }),
      clip('c', 5, 2, { assetId: 'moving', motion: { from: { scale: 1 }, to: { scale: 1.4 } }, fadeOut: 1 }),
    ]),
    track('video', [clip('g', 1, 5, { assetId: 'gif', transform: { x: 90, y: 40, scale: 0.4 } })], 'over'),
  ]);
  const out = await exportTo(p, 'parity.mp4');
  for (const n of [0, 37, 74, 119, 141, 181, 205]) {
    const frame = rgb(await renderProjectFrame(p, dir, n / 30));
    const diff = meanDiff(frame, videoFrame(out, n));
    // 相邻帧的差异远大于编码损失，错一帧就会超过阈值
    assert.ok(diff < 3, `第 ${n} 帧平均差 ${diff.toFixed(2)}`);
  }
  assert.ok(meanDiff(videoFrame(out, 74), videoFrame(out, 75)) > 3, '素材应逐帧可区分');
  const beyond = rgb(await renderProjectFrame(p, dir, 999));
  const tail = meanDiff(beyond, videoFrame(out, 209));
  assert.ok(tail < 3, `超出总时长应取最后一帧，平均差 ${tail.toFixed(2)}`);
});

test('输入端定位后画面与声音仍然对齐', async () => {
  const p = project([track('video', [clip('a', 1, 2, { assetId: 'bands', trimStart: 2.5 })])]);
  const comp = await buildComposition(p, dir, { width: W, height: H, workDir: dir });
  assert.equal(comp.inputs[comp.inputs.indexOf('-ss') + 1], '2.499000');
  const out = await exportTo(p, 'seek.mp4');
  near(pixel(videoFrame(out, 30), 10, 10), [255, 0, 0], 12, '片段开头是素材第 2.5 秒');
  near(pixel(videoFrame(out, 46), 10, 10), [0, 255, 0], 12, '半秒后变绿');
  const pcm = ffmpeg(['-i', out, '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  const loudness = (from: number, to: number) => {
    let peak = 0;
    for (let i = Math.floor(from * 8000); i < to * 8000; i++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
    return peak;
  };
  assert.ok(loudness(1.05, 1.4) < 1000, '变绿前无声');
  assert.ok(loudness(1.6, 2.9) > 20000, '变绿后有声');
});

test('相接片段叠化时垫着上一段末帧，单独片段仍从背景淡入', async () => {
  const dissolve = { type: 'dissolve' as const, duration: 0.4 };
  const p = project([
    track('video', [
      clip('r', 0, 1, { assetId: 'red' }),
      clip('b', 1, 1, { assetId: 'blue', transitionIn: dissolve }),
      clip('lone', 2.5, 1, { assetId: 'blue', transitionIn: dissolve }),
    ]),
  ]);
  const out = await exportTo(p, 'dissolve.mp4');
  for (const raw of [videoFrame(out, 36), rgb(await renderProjectFrame(p, dir, 1.2))]) {
    near(pixel(raw, 100, 90), [127, 0, 127], 20, '转场中点应是红蓝混合');
  }
  near(pixel(videoFrame(out, 81), 100, 90), [0, 0, 127], 20, '没有相接片段时从背景淡入');
});

test('淡入淡出比片段还长时按片段时长算：成片的画面、预览的画面和声音走同一条线', async () => {
  ffmpeg(['-f', 'lavfi', '-i', `color=white:s=${W}x${H}:r=30:d=2`, '-pix_fmt', 'yuv420p', 'white.mp4']);
  // 接在一起导出一次，每段 2 秒，之间留 1 秒空，叠化才不会叠到上一段
  const cases: Array<Partial<Clip>> = [
    { fadeIn: 5 },
    { fadeOut: 5 },
    { fadeIn: 5, fadeOut: 0.5 },
    // 开头有叠化时由它代替淡入
    { fadeIn: 5, transitionIn: { type: 'dissolve', duration: 0.4 } },
  ];
  const v = track('video', cases.map((extra, i) => clip(`w${i}`, i * 3, 2, { assetId: 'white', ...extra })));
  const p = project([v]);
  p.assets.white = { type: 'video', src: './white.mp4' };
  const out = await exportTo(p, 'long-fades.mp4');
  for (const c of v.clips) {
    for (const frame of [15, 30, 45, 59]) {
      const t = frame / 30;
      const want = fadeLevel(pictureFadesOf(c), c.duration, t) * 255;
      near(pixel(videoFrame(out, c.start * 30 + frame), 100, 90), [want, want, want], 10, `${c.id} 第 ${t.toFixed(2)} 秒`);
      const { gain } = computeClipEffectiveGain(c, v, c.start + t, new Set());
      assert.ok(Math.abs(gain - fadeLevel(fadesOf(c), c.duration, t)) < 1e-9, `${c.id} 的预览音量`);
    }
  }
  assert.equal(fadeLevel(fadesOf(v.clips[0]), 2, 2), 1, '片段结束前要完全出现');
});

test('黑场从全黑里浮现，不会先透出下面的底色', async () => {
  const fade = { transitionIn: { type: 'fadeblack' as const, duration: 0.4 } };
  // 后一段带运镜，走的是另一条滤镜路径
  const p = project([track('video', [clip('r', 0, 1, { assetId: 'red', ...fade }), clip('m', 1, 1, { assetId: 'red', keyframes: { x: [{ t: 0, v: 0 }, { t: 1, v: 20 }] }, ...fade })])], '#FFFFFF');
  const out = await exportTo(p, 'fadeblack.mp4');
  for (const start of [0, 1]) {
    near(pixel(videoFrame(out, start * 30), 100, 90), [0, 0, 0], 12, `${start} 秒：第一帧是黑的`);
    near(pixel(videoFrame(out, start * 30 + 6), 100, 90), [127, 0, 0], 16, `${start} 秒：中点一半亮`);
    near(pixel(rgb(await renderProjectFrame(p, dir, start + 0.2)), 100, 90), [127, 0, 0], 16, `${start} 秒：单帧也一样`);
  }
});

test('字幕 PNG：圆角、对齐背景、动画起止与成片一致', { skip: needsBrowser }, async () => {
  const sub = (id: string, start: number, animation: Clip['animation'], y = 0) =>
    clip(id, start, 2, {
      text: '圆角字幕',
      transform: { x: 0, y, scale: 1 },
      style: { fontSize: 32, color: '#000000', backgroundColor: '#ffffff', padding: 20, borderRadius: 30 },
      animation,
    });
  const p = project([
    track('text', [
      sub('s', 0, { in: 'fade', out: 'fade', duration: 0.5 }),
      sub('r', 2, { in: 'rise', duration: 0.5 }),
      sub('pop', 4, { in: 'pop', duration: 0.5 }),
    ]),
  ]);
  const at = async (t: number) => rgb(await renderProjectFrame(p, dir, t));
  const white = (raw: Buffer) => {
    let x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (pixel(raw, x, y)[0] < 40) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    return { x0, x1, y0, y1 };
  };
  const full = await at(1);
  const box = white(full);
  near(pixel(full, box.x0 + 1, box.y0 + 1), [0, 0, 0], 30, '圆角处应露出背景');
  near(pixel(full, box.x0 + 3, 90), [255, 255, 255], 30, '边中点是底色');

  const left = box.x0 + 8;
  near(pixel(await at(0), left, 90), [0, 0, 0], 6, '入场第一帧不可见');
  near(pixel(await at(7 / 30), left, 90), [119, 119, 119], 14, '透明度线性');
  near(pixel(await at(1.75), left, 90), [128, 128, 128], 20, '出场淡出');
  const rising = white(await at(2 + 5 / 30));
  assert.ok(rising.y0 > box.y0 + 5, '上浮途中位置偏下');
  const popping = white(await at(4 + 3 / 30));
  assert.ok(popping.x1 - popping.x0 < box.x1 - box.x0 - 8, '弹出途中尺寸偏小');

  const out = await exportTo(p, 'subs.mp4');
  for (const n of [0, 7, 30, 52, 65, 75, 123, 150]) {
    const diff = meanDiff(await at(n / 30), videoFrame(out, n));
    assert.ok(diff < 2, `第 ${n} 帧平均差 ${diff.toFixed(2)}`);
  }
});

test('超长滤镜图写入文件，几百条字幕可导出', async () => {
  const work = makeWorkDir();
  const long = Array.from({ length: 400 }, (_, i) => `color=c=black:d=1[x${i}]`);
  assert.equal(filterArgs(long, work)[0], '-filter_complex_script');
  assert.equal(filterArgs(long.slice(0, 2), work)[0], '-filter_complex');
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

  const subs = Array.from({ length: 300 }, (_, i) =>
    clip(`s${i}`, i * 0.02, 0.02, { text: `第 ${i} 条`, animation: { in: 'rise', duration: 0.01 } })
  );
  const p = project([track('video', [clip('v', 0, 6, { assetId: 'moving' })]), track('text', subs)]);
  const out = await exportTo(p, 'many.mp4');
  assert.ok(fs.statSync(out).size > 1000);
});

test('颜色写法：三位简写、带透明度的十六进制、颜色名都能导出，认不出的给体检提示', async () => {
  for (const [background, rgbValue] of [['#f00', [255, 0, 0]], ['#0000ffff', [0, 0, 255]], ['lime', [0, 255, 0]], ['hsl(240 100% 50%)', [0, 0, 255]], ['linear-gradient(red, blue)', [255, 255, 255]]] as const) {
    const p = project([track('text', [clip('t', 0, 0.2, { text: '字', transform: { x: 0, y: 60, scale: 0.4 } })])], background);
    near(pixel(videoFrame(await exportTo(p, 'color.mp4'), 0), 5, 5), [...rgbValue], 12, background);
    const flagged = (await validateProject(p, dir)).some((i) => i.code === 'invalid-background');
    assert.equal(flagged, background.startsWith('linear'), background);
  }
});

test('重新导出失败时保留上一次的成片，也不留临时文件', async () => {
  const good = project([track('video', [clip('a', 0, 0.5, { assetId: 'red' })])]);
  const out = await exportTo(good, 'keep.mp4');
  const before = fs.readFileSync(out);
  const bad = project([track('video', [clip('a', 0, 0.5, { assetId: 'red', ffmpegFilter: 'no_such_filter' })])]);
  await assert.rejects(exportTo(bad, 'keep.mp4'));
  assert.ok(fs.readFileSync(out).equals(before));
  assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.part.')));
});

test('没有浏览器时用 drawtext 导出，特殊字符与透明底色不出错', async () => {
  const saved = process.env.JSONCUT_BROWSER;
  process.env.JSONCUT_BROWSER = path.join(dir, 'no-browser');
  try {
    const p = project([
      track('text', [
        clip('s', 0, 1, {
          text: "it's 100%: \"a\\b\"\n第二行",
          style: { backgroundColor: 'transparent', color: '#ffffff', strokeColor: 'rgba(255, 0, 0, 0.6)', strokeWidth: 0.4 },
          animation: { in: 'slide-left', out: 'pop' },
        }),
      ]),
    ]);
    const out = await exportTo(p, 'drawtext.mp4');
    const frame = videoFrame(out, 15);
    assert.ok(frame.some((v) => v > 200), '应画出文字');
    near(pixel(frame, 2, 2), [0, 0, 0], 6, '透明底色不应铺底');
  } finally {
    if (saved === undefined) delete process.env.JSONCUT_BROWSER;
    else process.env.JSONCUT_BROWSER = saved;
  }
});

test('联系表：均匀取样并避开切换瞬间', async () => {
  const p = project([
    track('video', [clip('a', 0, 2, { assetId: 'red' }), clip('b', 2, 2, { assetId: 'blue' })]),
  ]);
  const { png, times } = await renderContactSheet(p, dir, { count: 4, cellWidth: 160 });
  assert.equal(times.length, 4);
  assert.ok(times.every((t, i) => t > i && t < i + 1 && Math.abs(t - 2) > 0.1), String(times));
  assert.equal(png.readUInt32BE(16), 2 * 168 + 8);
  assert.equal(png.readUInt32BE(20), 2 * 98 + 8);
});

test('体检：各类问题都有修法，畸形输入不抛异常', async () => {
  for (const bad of [null, 42, 'x', [], {}, { tracks: {} }, { meta: null, assets: [], tracks: [null, 5, { clips: 3 }] }]) {
    const issues = await validateProject(bad as unknown as ProjectData, dir);
    assert.ok(issues.some((i) => i.level === 'error'), JSON.stringify(bad));
  }
  const p = project([
    track('video', [
      clip('a', 0, 3, { assetId: 'red' }),
      clip('a', 2, 1, { assetId: 'nope' }),
      clip('n', 6, -1, { assetId: 'red' }),
      clip('late', 5, 1, { assetId: 'blue', volume: 2 }),
    ]),
    track('text', [
      clip('t', 0, 0.3, { text: '这句话很长零点三秒根本读不完', transform: { x: 0, y: 200, scale: 1 } }),
    ]),
  ]);
  p.assets.gone = { type: 'video', src: './gone.mp4' };
  p.assets.code = { type: 'video', src: './.jsoncut/code.mp4', scene: { src: './missing.html', duration: 2 } };
  p.annotations = [{ id: 'note', time: 1, text: '改一下' }];
  const issues = await validateProject(p, dir);
  const codes = new Set(issues.map((i) => i.code));
  for (const code of [
    'duplicate-id', 'unknown-asset', 'media-missing', 'exceeds-source', 'overlap', 'invalid-duration',
    'subtitle-too-short', 'subtitle-offscreen', 'video-gap', 'volume-too-high', 'scene-html-missing', 'open-annotation',
  ]) {
    assert.ok(codes.has(code), `缺少 ${code}：${[...codes].join(',')}`);
  }
  assert.ok(issues.every((i) => i.fix));
  const rank = { error: 0, warn: 1, info: 2 };
  assert.deepEqual(issues.map((i) => rank[i.level]), issues.map((i) => rank[i.level]).sort());
});

test('HTTP：参数错误回 400，单帧返回 PNG，体检返回清单', async () => {
  const p = project([track('video', [clip('a', 0, 1, { assetId: 'red' })])]);
  const server = http.createServer((req, res) => {
    void handleAiRoutes(req, res, new URL(req.url!, 'http://x'), {
      getProjectPath: () => path.join(dir, 'project.json'),
      readProject: () => p,
      commitProject: () => {},
      openProject: () => {},
      broadcast: () => {},
      resolveSrc: (src) => path.resolve(dir, src),
      sendJson: (r, status, data) => {
        r.writeHead(status, { 'Content-Type': 'application/json' });
        r.end(JSON.stringify(data));
      },
      readJson: async (r) => {
        let text = '';
        for await (const chunk of r) text += chunk;
        return text ? JSON.parse(text) : {};
      },
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const frame = await fetch(`${base}/api/render/frame?t=0.5&w=160`);
    assert.equal(frame.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await frame.arrayBuffer()).readUInt32BE(16), 160);
    const check = (await (await fetch(`${base}/api/project/check`)).json()) as { issues: unknown[] };
    assert.ok(Array.isArray(check.issues));
    for (const [url, body] of [
      ['/api/render/frame?t=abc'],
      ['/api/ops/subtitles', '{}'],
      ['/api/ops/silence', '[1]'],
      ['/api/ops/reframe', '{"size":"9:16","mode":"zoom"}'],
      ['/api/agents/setup', '{bad'],
    ]) {
      const res = await fetch(base + url, body === undefined ? {} : { method: 'POST', body });
      assert.equal(res.status, 400, url);
      assert.match(((await res.json()) as { error: string }).error, /[\u4e00-\u9fff]/);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
