import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { closeBrowser } from '../server/browser.ts';
import { exportProjectToCapCutDraft, solidPng } from '../server/capcut.ts';
import { draftKeyframes } from '../server/draft-parts.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';
import { bakeMotion, paramAt, withSpeed } from '../src/utils/keyframes.ts';
import type { Clip, ProjectData, Track } from '../src/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-capcut-test-'));
process.env.JSONCUT_DATA_DIR = path.join(dir, 'data');
const oldLocal = process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA = path.join(dir, 'local');
const canvas = { width: 1920, height: 1080, fps: 30 };

before(() => {
  for (const app of ['CapCut', 'JianyingPro']) {
    fs.mkdirSync(path.join(dir, 'local', app, 'User Data', 'Projects', 'com.lveditor.draft'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'local', app, 'Apps'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'local', app, 'Apps', `${app}.exe`), '');
  }
  const make = (args: string[]) => assert.equal(spawnSync(getFfmpegPath(), ['-v', 'error', '-y', ...args], { cwd: dir }).status, 0);
  // 4:3 素材，工程里没写尺寸
  make(['-f', 'lavfi', '-i', 'testsrc=s=320x240:r=30:d=4', '-f', 'lavfi', '-i', 'sine=d=4', '-pix_fmt', 'yuv420p', 'a.mp4']);
  make(['-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=4', '-pix_fmt', 'yuv420p', 'silent.mp4']);
});
after(async () => {
  await closeBrowser();
  if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = oldLocal;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const clip = (id: string, start: number, extra: Partial<Clip> = {}): Clip => ({ id, assetId: 'a', start, duration: 2, ...extra });
const project = (clips: Clip[], extra: Track[] = []): ProjectData => ({
  version: '1.0',
  meta: { title: '草稿', background: '#FFFFFF', ...canvas },
  assets: { a: { type: 'video', src: './a.mp4', duration: 4 }, silent: { type: 'video', src: './silent.mp4', duration: 4 } },
  tracks: [{ id: 'v', type: 'video', name: 'v', clips }, ...extra],
  annotations: [],
});
async function draft(p: ProjectData, app: 'capcut' | 'jianying' = 'jianying') {
  const res = await exportProjectToCapCutDraft(p, dir, app);
  const data = JSON.parse(fs.readFileSync(path.join(res.draftPath, 'draft_content.json'), 'utf-8'));
  fs.rmSync(res.draftPath, { recursive: true });
  return { ...res, data, segments: data.tracks[0].segments as any[] };
}
/** 草稿里某个属性在素材第 t 秒的值。手柄都在时间的 1/3 处，所以曲线参数就是时间进度 */
function valueIn(frames: any[], property: string, t: number): number {
  const list = frames.find((k) => k.property_type === property)?.keyframe_list;
  assert.ok(list, `没有 ${property}`);
  const x = t * 1e6;
  if (x <= list[0].time_offset) return list[0].values[0];
  for (let i = 1; i < list.length; i++) {
    const [a, b] = [list[i - 1], list[i]];
    if (x > b.time_offset) continue;
    const s = (x - a.time_offset) / (b.time_offset - a.time_offset);
    const [from, to] = [a.values[0], b.values[0]];
    if (a.curveType === 'Line') return from + (to - from) * s;
    return (1 - s) ** 3 * from + 3 * (1 - s) ** 2 * s * (from + a.right_control.y) + 3 * (1 - s) * s ** 2 * (to + b.left_control.y) + s ** 3 * to;
  }
  return list.at(-1).values[0];
}

test('关键帧：换算单位和方向，缓动误差小，突变不拖泥带水', () => {
  const c = clip('a', 0, {
    keyframes: {
      x: [{ t: 0, v: 0 }, { t: 1, v: 960, ease: 'linear' }],
      y: [{ t: 0, v: -540 }, { t: 1, v: 540 }],
      scale: [{ t: 0, v: 1 }, { t: 1, v: 2, ease: 'hold' }],
      rotation: [{ t: 0.5, v: 0 }, { t: 1.5, v: 90 }],
      volume: [{ t: 0, v: 1 }, { t: 2, v: 0, ease: 'linear' }],
      opacity: [{ t: 0, v: 1 }, { t: 1, v: 1 }],
    },
  });
  const frames = draftKeyframes(c, canvas, 'video');
  assert.deepEqual(frames.map((f) => f.property_type), ['KFTypePositionX', 'KFTypePositionY', 'KFTypeScaleX', 'KFTypeRotation', 'KFTypeVolume'], '一直不变的不用写');
  assert.equal(valueIn(frames, 'KFTypePositionX', 1), 1, '半个画布宽记作 1');
  assert.equal(frames[0].keyframe_list.length, 2, '匀速只要两头');
  assert.deepEqual([valueIn(frames, 'KFTypePositionY', 0), valueIn(frames, 'KFTypePositionY', 1)], [1, -1], 'Y 朝上');
  assert.ok(valueIn(frames, 'KFTypeScaleX', 0.95) < 1.001 && valueIn(frames, 'KFTypeScaleX', 1) === 2);
  for (let t = 0; t <= 2; t += 0.05) {
    assert.ok(Math.abs(valueIn(frames, 'KFTypeRotation', t) - paramAt(c, 'rotation', t)) < 1e-3, `rotation@${t}`);
  }
  for (const f of frames) {
    const times = f.keyframe_list.map((k) => k.time_offset);
    assert.ok(times.every((t, i) => t >= 0 && t <= 2e6 && (i === 0 || t > times[i - 1])), `${f.property_type} 时间要递增且在片段内`);
    assert.ok(f.keyframe_list.every((k) => k.curveType === f.keyframe_list[0].curveType && k.values.length === 1));
  }
});

test('关键帧落在片段外：边界补点；淡入淡出与不透明度动画相乘', () => {
  const cut = clip('a', 0, { keyframes: { scale: [{ t: -1, v: 1 }, { t: 3, v: 2 }], opacity: [{ t: 0, v: 0.5 }, { t: 2, v: 1, ease: 'linear' }] } });
  const frames = draftKeyframes(cut, canvas, 'video', { in: 0.5, out: 0.4 });
  for (const t of [0, 1, 2]) assert.ok(Math.abs(valueIn(frames, 'KFTypeScaleX', t) - paramAt(cut, 'scale', t)) < 1e-3);
  const wanted = (t: number) => paramAt(cut, 'opacity', t) * Math.min(1, t / 0.5) * Math.min(1, (2 - t) / 0.4);
  for (let t = 0; t <= 2; t += 0.05) assert.ok(Math.abs(valueIn(frames, 'KFTypeAlpha', t) - wanted(t)) < 0.01, `alpha@${t}`);
  // 旧写法 motion 换成关键帧后一样带过去
  const old = bakeMotion(clip('m', 0, { motion: { from: { scale: 1 }, to: { scale: 1.2, x: 96 }, easing: 'linear' } }));
  const moved = draftKeyframes(old, canvas, 'video');
  assert.deepEqual([valueIn(moved, 'KFTypeScaleX', 2), valueIn(moved, 'KFTypePositionX', 2)], [1.2, 0.1]);
});

test('蒙版：按画面大小换算，两处素材表同一个 id，挂在片段上', async () => {
  // 320×240 放进 1920×1080 是 1440×1080
  const { data, segments, notes } = await draft(
    project([
      clip('a', 0, { mask: { type: 'rect', x: 144, y: 108, width: 720, height: 270, rotation: 30, feather: 108, radius: 67.5, invert: true } }),
      clip('b', 2, { mask: { type: 'mirror', height: 540 }, keyframes: { maskY: [{ t: 0, v: 270 }, { t: 1, v: 0 }] } }),
      clip('c', 4),
    ])
  );
  const [old, common] = [data.materials.masks, data.materials.common_mask];
  assert.equal(old.length, 2);
  assert.deepEqual(old[0].config, { aspectRatio: 1, centerX: 0.2, centerY: -0.2, feather: 0.207362, height: 0.25, invert: true, rotation: 30, roundCorner: 0.5, width: 0.5 });
  assert.deepEqual([old[0].resource_type, old[1].resource_type], ['rectangle', 'mirror']);
  assert.deepEqual([old[1].config.centerY, old[1].config.height], [-0.5, 0.5], '固定值是开头那一刻');
  assert.deepEqual(notes.filter((n) => /蒙版/.test(n)).length, 1, '横竖羽化不一样宽，只有第一个要提示');
  assert.deepEqual([0, 0.5, 1].map((t) => valueIn(segments[1].common_keyframes, 'KFTypeCommonMaskPositionY', t)), [-0.5, -0.25, 0], '会动的蒙版写成关键帧');
  old.forEach((m: any, i: number) => {
    assert.equal(common[i].id, m.id);
    assert.ok(segments[i].extra_material_refs.includes(m.id) && segments[i].enable_video_mask);
  });
  assert.equal(segments[2].enable_video_mask, undefined);
  assert.deepEqual([data.materials.videos[0].width, data.materials.videos[0].height], [320, 240], '没写尺寸时读素材本身');
  assert.equal(data.materials.canvases[0].color, '#FFFFFFFF');
});

const RATIOS = [['16:9', 1920, 1080], ['9:16', 1080, 1920], ['1:1', 1080, 1080]] as const;
const at = (s: any) => [s.target_timerange.start / 1e6, (s.target_timerange.start + s.target_timerange.duration) / 1e6];
const materialOf = (data: any, s: any) => data.materials.videos.find((v: any) => v.id === s.material_id);

test('裁掉开头、变速的片段：关键帧按素材时间写，三种画幅都一样', async () => {
  for (const [name, width, height] of RATIOS) {
    // 用户报的那一例：片段从第 8 秒开始，入点 1 秒，末帧在片段内 3.8 秒，画面上应当是第 11.8 秒
    const zoom = { scale: [{ t: 0, v: 1 }, { t: 3.8, v: 1.5 }] };
    const p = project([
      clip('a', 8, { trimStart: 1, duration: 4, keyframes: zoom }),
      clip('b', 12, { trimStart: 0.5, duration: 1, speed: 2, keyframes: { x: [{ t: 0, v: 0 }, { t: 1, v: width / 4, ease: 'linear' }] } }),
    ]);
    Object.assign(p.meta, { width, height });
    const { segments } = await draft(p, 'capcut');
    const [a, b] = segments.filter((s) => s.common_keyframes.length);
    const onTimeline = (s: any, k: any) => (s.target_timerange.start + (k.time_offset - s.source_timerange.start) / s.speed) / 1e6;
    assert.deepEqual(a.common_keyframes[0].keyframe_list.map((k: any) => onTimeline(a, k)), [8, 11.8], name);
    assert.deepEqual(b.common_keyframes[0].keyframe_list.map((k: any) => k.time_offset), [500_000, 2_500_000], name);
    assert.equal(b.common_keyframes[0].keyframe_list[1].values[0], 0.5, `${name}：位置以半个画布宽为 1`);
    assert.deepEqual(b.source_timerange, { start: 500_000, duration: 2_000_000 });
  }
});

test('叠化用原生转场，挂在前一个片段上；前面没有紧挨着的就从透明出现', async () => {
  const { data, segments, notes } = await draft(
    project([
      clip('a', 0, { transitionIn: { type: 'dissolve', duration: 0.5 } }),
      clip('b', 2.04, { transitionIn: { type: 'dissolve', duration: 0.4 }, fadeOut: 0.5 }),
      clip('c', 6, { transitionIn: { type: 'dissolve', duration: 0.4 } }),
    ]),
    'capcut'
  );
  const clips = segments.filter((s) => materialOf(data, s).type === 'video');
  assert.deepEqual(data.materials.transitions.map((t: any) => [t.effect_id, t.duration, t.is_overlap]), [['6724845717472416269', 400000, true]]);
  assert.ok(clips[0].extra_material_refs.includes(data.materials.transitions[0].id));
  assert.deepEqual(at(clips[0]), [0, 2.04], '差一帧的缝补上，不然转场会丢');
  for (const s of [clips[0], clips[2]]) assert.ok(Math.abs(valueIn(s.common_keyframes, 'KFTypeAlpha', 0.2) - 0.2 / (s === clips[0] ? 0.5 : 0.4)) < 1e-6);
  assert.deepEqual([valueIn(clips[1].common_keyframes, 'KFTypeAlpha', 0), valueIn(clips[1].common_keyframes, 'KFTypeAlpha', 1.75)], [1, 0.5]);
  assert.ok(notes.some((n) => /叠化.*早半个/.test(n)) && !notes.some((n) => /缩短/.test(n)));

  const short = await draft(project([clip('a', 0, { duration: 0.6 }), clip('b', 0.6, { transitionIn: { type: 'dissolve', duration: 0.5 } })]), 'capcut');
  assert.equal(short.data.materials.transitions[0].duration, 300000, '最长到较短片段的一半');
  assert.ok(short.notes.some((n) => /「b」.*缩短/.test(n)));
});

test('白闪和黑场：盖一段渐渐消失的纯色片段；黑底主轨上的黑场就是淡入', async () => {
  const p = project([
    clip('a', 0),
    clip('b', 2, { transitionIn: { type: 'flash', duration: 0.3 } }),
    clip('c', 4, { transitionIn: { type: 'fadeblack', duration: 0.4 }, transform: { x: 96, y: 0, scale: 0.5, rotation: 10, opacity: 1 }, keyframes: { volume: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } }),
    clip('d', 6, { assetId: 'silent', fadeOut: 0.5, transitionIn: { type: 'flash', duration: 0.3 } }),
  ]);
  for (const app of ['capcut', 'jianying'] as const) {
    p.meta.background = '#FFFFFF';
    const { data } = await draft(p, app);
    assert.deepEqual(data.materials.transitions, []);
    assert.equal(data.materials.audio_fades.length, 0, '没声音的素材不加声音淡出');
    assert.deepEqual(data.tracks.map((t: any) => [t.type, t.flag, t.segments.length]), [['video', 0, 4], ['video', 2, 3]]);
    const covers = data.tracks[1].segments;
    assert.deepEqual(covers.map(at), [[2, 2.3], [4, 4.4], [6, 6.3]]);
    assert.deepEqual(covers.map((s: any) => materialOf(data, s).material_name), ['白闪', '黑场', '白闪']);
    for (const s of covers) {
      const end = s.target_timerange.duration / 1e6;
      assert.deepEqual([0, end / 2, end].map((t) => Number(valueIn(s.common_keyframes, 'KFTypeAlpha', t).toFixed(6))), [1, 0.5, 0]);
      assert.deepEqual(s.common_keyframes.map((k: any) => k.property_type), ['KFTypeAlpha'], '不带声音的动画');
    }
    const [white, black] = covers;
    assert.deepEqual([materialOf(data, white).width, materialOf(data, white).height, white.clip.scale.x], [1920, 1080, 1], '白闪盖满画布');
    assert.deepEqual([materialOf(data, black).width, materialOf(data, black).height], [320, 240], '黑场和画面一样大');
    assert.deepEqual(black.clip, data.tracks[0].segments[2].clip, '黑场跟着画面走');

    p.meta.background = '#000';
    const dark = await draft(p, app);
    assert.equal(dark.data.tracks[1].segments.length, 2);
    assert.equal(valueIn(dark.segments[2].common_keyframes, 'KFTypeAlpha', 0.2), 0.5);
  }
});

test('主轨的空隙：黑底时关掉自动吸附，别的底色用同色片段填上', async () => {
  const p = project([clip('a', 1), clip('b', 5)], [{ id: 'v2', type: 'video', name: 'v2', clips: [clip('c', 6, { duration: 3 })] }]);
  p.meta.background = '#3060C0';
  const blue = await draft(p);
  assert.equal(blue.data.config.maintrack_adsorb, true);
  assert.deepEqual(blue.segments.map(at), [[0, 1], [1, 3], [3, 5], [5, 7], [7, 9]]);
  assert.deepEqual(blue.segments.map((s) => materialOf(blue.data, s).type), ['photo', 'video', 'photo', 'video', 'photo']);
  assert.deepEqual(blue.data.materials.canvases.map((c: any) => c.color), ['#3060C0FF', '#3060C0FF'], '只有主轨的画面要写底色');
  p.meta.background = '#000000';
  const black = await draft(p);
  assert.equal(black.data.config.maintrack_adsorb, false);
  assert.deepEqual(black.segments.map(at), [[1, 3], [5, 7]]);
  p.tracks[0].clips = [clip('a', 0), clip('b', 2)];
  assert.equal((await draft(p)).data.config.maintrack_adsorb, true, '没有空隙就保持默认');
  // 只有字幕：底色也要有
  p.meta.background = undefined as any;
  p.tracks = [{ id: 't', type: 'text', name: 't', clips: [{ id: 't1', text: '你好', start: 1, duration: 2 }] }];
  const only = await draft(p);
  assert.deepEqual(only.data.tracks.map((t: any) => t.type), ['video', 'text']);
  assert.deepEqual(at(only.segments[0]), [0, 3]);
});

test('纯色图片是能解码的 PNG', () => {
  const file = path.join(dir, 'solid.png');
  fs.writeFileSync(file, solidPng(33, 7, [0x30, 0x60, 0xc0]));
  const out = spawnSync(getFfmpegPath(), ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.equal(out.stderr.toString(), '');
  assert.equal(out.stdout.length, 33 * 7 * 3);
  assert.ok(out.stdout.every((v, i) => v === [0x30, 0x60, 0xc0][i % 3]));
});

test('同一条轨道上重叠的片段分到上一层；视频在前、字幕在中、声音在后', async () => {
  const p = project([clip('a', 0, { duration: 3 }), clip('b', 2), clip('c', 4)], [
    { id: 's', type: 'audio', name: 's', clips: [clip('s1', 0), clip('s2', 1)] },
    { id: 't', type: 'text', name: 't', clips: [{ id: 't1', text: '一', start: 0, duration: 2 }, { id: 't2', text: '二', start: 1, duration: 2 }] },
  ]);
  const { data } = await draft(p);
  assert.deepEqual(data.tracks.map((t: any) => t.type), ['video', 'video', 'text', 'text', 'audio', 'audio']);
  assert.deepEqual(data.tracks[0].segments.map(at), [[0, 3], [3, 4], [4, 6]]);
  assert.deepEqual(data.tracks[1].segments.map(at), [[2, 4]]);
  for (const t of data.tracks) t.segments.forEach((s: any, i: number) => assert.ok(!i || at(t.segments[i - 1])[1] <= at(s)[0], '一条轨道里不能重叠'));
  assert.deepEqual(data.tracks.slice(0, 4).map((t: any) => t.segments[0].render_index), [0, 1, 14002, 14003], '越靠上的越后画');
});

test('字幕：每种画幅都按底框中心对齐，入场动画写成关键帧，不透明度写在素材上', async () => {
  for (const [name, width, height] of RATIOS) {
    const text = { text: '你好 JsonCut', duration: 2, style: { fontSize: 60, backgroundColor: 'rgba(0,0,0,0.6)', strokeWidth: 2 } };
    const p = project([clip('a', 0, { duration: 4 })], [
      {
        id: 't', type: 'text', name: 't',
        clips: [
          { id: 't1', start: 0, ...text, animation: { in: 'fade' }, transform: { x: 0, y: height / 4, scale: 1, rotation: 0, opacity: 0.8 } },
          { id: 't2', start: 2, ...text, transform: { x: 0, y: height / 4, scale: 2, rotation: 90, opacity: 0.5 } },
        ],
      },
    ]);
    Object.assign(p.meta, { width, height });
    const { data, notes } = await draft(p, 'capcut');
    const [a, b] = data.tracks[1].segments;
    const [material] = data.materials.texts;
    const { styles, text: content } = JSON.parse(material.content);
    assert.equal(content, '你好 JsonCut', name);
    // size 换回像素要和字号对得上：雅黑、Segoe 的升降部之和在 0.9–1.4 之间
    const px = (styles[0].size * width) / 172.8;
    assert.ok(px > 60 * 0.9 && px < 60 * 1.4, `${name}：字号 ${px}`);
    assert.deepEqual([material.background_style, material.background_alpha, material.check_flag & 24], [1, 0.6, 24], `${name}：底框和描边`);
    // 有不透明度关键帧时 global_alpha 是 1，免得乘两遍；没有时它就是字幕的不透明度
    assert.deepEqual(data.materials.texts.map((m: any) => m.global_alpha), [1, 0.5]);
    assert.deepEqual([a.clip.alpha, b.clip.alpha], [1, 1]);
    const alpha = a.common_keyframes.find((k: any) => k.property_type === 'KFTypeGlobalAlpha');
    assert.deepEqual([alpha.keyframe_list[0].values[0], alpha.keyframe_list.at(-1).values[0]], [0, 0.8]);
    // 转了 90 度，竖直方向的偏移就到了水平方向
    const drop = (-a.clip.transform.y - 0.5) * (height / 2);
    assert.ok(Math.abs(drop) > 1 && Math.abs(drop) < 20, `${name}：${drop}`);
    assert.ok(Math.abs(-b.clip.transform.x * (width / 2) - 2 * drop) < 0.01 && Math.abs(b.clip.transform.y + 0.5) < 1e-6, name);
    assert.ok(!notes.some((n) => /动画/.test(n)), '动画带得过去，不用提示');
  }
});

test('从 0 渐显的字幕：不透明度只写在关键帧里，不会和固定值相乘成一直看不见', async () => {
  const words = (id: string, start: number, extra: Partial<Clip>): Clip => ({ id, start, duration: 2, text: '字', ...extra });
  const at = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 0.5 };
  const { data } = await draft(project([clip('a', 0, { duration: 4 })], [
    { id: 't', type: 'text', name: 't', clips: [
      words('in', 0, { keyframes: { opacity: [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 1 }] } }),
      words('half', 2, { transform: at }),
    ] },
  ]), 'capcut');
  const [fadeIn, half] = data.tracks[1].segments;
  const [m1, m2] = data.materials.texts;
  assert.deepEqual([m1.global_alpha, fadeIn.clip.alpha], [1, 1]);
  for (const [t, want] of [[0, 0], [0.5, 0.5], [1, 1], [1.8, 1]]) assert.ok(Math.abs(valueIn(fadeIn.common_keyframes, 'KFTypeGlobalAlpha', t) - want) < 0.01, `${t}`);
  // 一直半透明的只写 global_alpha：CapCut 里字幕的 clip.alpha 不起作用
  assert.deepEqual([m2.global_alpha, half.clip.alpha, half.common_keyframes], [0.5, 1, []]);
});

test('放慢片段后压到后一段：后一段挪到新轨道，时长和内容都不少', async () => {
  const slow = withSpeed(clip('a', 0), 0.5);
  assert.equal(slow.duration, 4);
  const { data } = await draft(project([slow, clip('b', 2)]), 'capcut');
  const ranges = data.tracks.filter((t: any) => t.type === 'video').map((t: any) => t.segments.map((s: any) => [s.target_timerange.start / 1e6, s.target_timerange.duration / 1e6, s.speed]));
  assert.deepEqual(ranges, [[[0, 4, 0.5]], [[2, 2, 1]]]);
});

test('淡入淡出比片段还长：按片段时长算，画面和声音在草稿里都能完全出现', async () => {
  const { data, segments } = await draft(project([clip('a', 0, { fadeIn: 5, volume: 0.8 }), clip('b', 2, { fadeOut: 9, fadeIn: -1 })], [
    { id: 's', type: 'audio', name: 's', clips: [clip('s', 0, { fadeIn: 5, fadeOut: 0.5 }), clip('s2', 2, { fadeIn: 0.5, fadeOut: 1.5 })] },
    { id: 'm', type: 'video', name: 'm', muted: true, clips: [clip('m', 0, { fadeIn: 1 })] },
  ]), 'capcut');
  const alpha = (i: number, t: number) => valueIn(segments[i].common_keyframes, 'KFTypeAlpha', t);
  assert.ok(Math.abs(alpha(0, 1) - 0.5) < 0.01 && Math.abs(alpha(0, 2) - 1) < 0.01, `${alpha(0, 1)} ${alpha(0, 2)}`);
  assert.ok(Math.abs(alpha(1, 0) - 1) < 0.01 && Math.abs(alpha(1, 1) - 0.5) < 0.01);
  // CapCut 会丢掉视频片段上的 audio_fade，音频片段的淡入淡出加起来超长时它也只做淡入：这两种写成音量关键帧
  const volume = (s: any, t: number) => valueIn(s.common_keyframes, 'KFTypeVolume', t);
  for (const [t, want] of [[0, 0], [1, 0.4], [2, 0.8]]) assert.ok(Math.abs(volume(segments[0], t) - want) < 0.01, `视频自带的声音第 ${t} 秒`);
  const [long, native] = data.tracks.find((t: any) => t.type === 'audio').segments;
  for (const [t, want] of [[0, 0], [1, 0.5], [1.5, 0.75], [1.75, 0.4375], [2, 0]]) assert.ok(Math.abs(volume(long, t) - want) < 0.01, `音频第 ${t} 秒`);
  assert.deepEqual(data.materials.audio_fades.map((f: any) => [f.fade_in_duration, f.fade_out_duration]), [[5e5, 15e5]]);
  assert.ok(native.extra_material_refs.includes(data.materials.audio_fades[0].id) && !native.common_keyframes.length);
  const silent = data.tracks.at(-2).segments[0];
  assert.ok(silent.volume === 0 && !silent.common_keyframes.some((k: any) => k.property_type === 'KFTypeVolume'), '静音轨不能因为淡入又有了声音');
});

test('静音轨的音量动画不带过去；图片不看入点和速度；带不过去的都有提示', async () => {
  fs.copyFileSync(path.join(dir, 'solid.png'), path.join(dir, 'still.png'));
  const p = project([
    clip('a', 0, { keyframes: { volume: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } }),
    clip('i', 2, { assetId: 'still', speed: 2, trimStart: 1, ffmpegFilter: 'negate', name: '图' }),
    clip('x', 4, { assetId: 'gone', name: '丢了的' }),
  ]);
  p.assets.still = { type: 'image', src: './still.png' };
  p.assets.gone = { type: 'video', src: './gone.mp4' };
  p.tracks[0].muted = true;
  const { segments, data, notes } = await draft(p);
  assert.deepEqual([segments[0].volume, segments[0].common_keyframes.length], [0, 0]);
  assert.deepEqual([segments[1].speed, segments[1].source_timerange], [1, { start: 0, duration: 2_000_000 }]);
  const speeds = new Map(data.materials.speeds.map((s: any) => [s.id, s.speed]));
  for (const s of segments) assert.equal(speeds.get(s.extra_material_refs[0]), s.speed, '速度写了两处，要一致');
  assert.ok(notes.some((n) => /「图」.*滤镜/.test(n)) && notes.some((n) => /「丢了的」.*找不到/.test(n)));
  p.tracks[0].muted = false;
  assert.equal((await draft(p)).segments[0].common_keyframes[0].property_type, 'KFTypeVolume');
});

test('自定义滤镜先渲染进画面，变速不会算两遍', async () => {
  const { segments, data } = await draft(project([clip('a', 0, { trimStart: 0.5, speed: 2, duration: 1, ffmpegFilter: 'negate', keyframes: { scale: [{ t: 0, v: 1 }, { t: 1, v: 2 }] } })]));
  const [s] = segments;
  assert.deepEqual([s.speed, s.source_timerange], [1, { start: 0, duration: 1_000_000 }]);
  assert.equal(data.materials.speeds.find((v: any) => v.id === s.extra_material_refs[0]).speed, 1);
  assert.deepEqual(s.common_keyframes[0].keyframe_list.map((k: any) => k.time_offset), [0, 1_000_000]);
});

test('连着导出两次也不会写进同一个草稿', async () => {
  const p = project([clip('a', 0)]);
  const results = await Promise.all([1, 2, 3].map(() => exportProjectToCapCutDraft(p, dir, 'capcut')));
  assert.equal(new Set(results.map((r) => r.draftPath)).size, 3);
  for (const r of results) assert.equal(JSON.parse(fs.readFileSync(path.join(r.draftPath, 'draft_meta_info.json'), 'utf-8')).draft_name, r.draftName);
});
