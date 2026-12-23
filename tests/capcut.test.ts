import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { exportProjectToCapCutDraft } from '../server/capcut.ts';
import { draftKeyframes } from '../server/draft-parts.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';
import { bakeMotion, paramAt } from '../src/utils/keyframes.ts';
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
after(() => {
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
/** 草稿里某个属性在 t 秒的值（匀速插值） */
function valueIn(frames: any[], property: string, t: number): number {
  const list = frames.find((k) => k.property_type === property)?.keyframe_list;
  assert.ok(list, `没有 ${property}`);
  const x = t * 1e6;
  if (x <= list[0].time_offset) return list[0].values[0];
  for (let i = 1; i < list.length; i++) {
    const [a, b] = [list[i - 1], list[i]];
    if (x <= b.time_offset) return a.values[0] + ((b.values[0] - a.values[0]) * (x - a.time_offset)) / (b.time_offset - a.time_offset);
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
    assert.ok(Math.abs(valueIn(frames, 'KFTypeRotation', t) - paramAt(c, 'rotation', t)) < 90 * 0.05, `rotation@${t}`);
  }
  for (const f of frames) {
    const times = f.keyframe_list.map((k) => k.time_offset);
    assert.ok(times.every((t, i) => t >= 0 && t <= 2e6 && (i === 0 || t > times[i - 1])), `${f.property_type} 时间要递增且在片段内`);
    assert.ok(f.keyframe_list.every((k) => k.curveType === 'Line' && k.values.length === 1));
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
  assert.deepEqual(old[0].config, { aspectRatio: 1, centerX: 0.2, centerY: -0.2, feather: 0.1, height: 0.25, invert: true, rotation: 30, roundCorner: 0.5, width: 0.5 });
  assert.deepEqual([old[0].resource_type, old[1].resource_type], ['rectangle', 'mirror']);
  assert.deepEqual([old[1].config.centerY, old[1].config.height], [-0.5, 0.5], '会动的蒙版停在开头');
  assert.ok(notes.some((n) => /蒙版/.test(n)));
  old.forEach((m: any, i: number) => {
    assert.equal(common[i].id, m.id);
    assert.ok(segments[i].extra_material_refs.includes(m.id) && segments[i].enable_video_mask);
  });
  assert.equal(segments[2].enable_video_mask, undefined);
  assert.deepEqual([data.materials.videos[0].width, data.materials.videos[0].height], [320, 240], '没写尺寸时读素材本身');
  assert.equal(data.materials.canvases[0].color, '#FFFFFFFF');
});

test('转场挂在前一个片段上；没有前一个时改成淡入', async () => {
  const p = project([
    clip('a', 0, { transitionIn: { type: 'dissolve', duration: 0.5 } }),
    clip('b', 2, { transitionIn: { type: 'dissolve', duration: 0.4 } }),
    clip('c', 4, { transitionIn: { type: 'fadeblack', duration: 0.3 }, fadeOut: 0.5 }),
    clip('d', 8, { assetId: 'silent', fadeOut: 0.5, transitionIn: { type: 'flash', duration: 0.3 } }),
  ]);
  const jy = await draft(p);
  const { transitions } = jy.data.materials;
  assert.deepEqual(transitions.map((t: any) => [t.name, t.duration]), [['叠化', 400000], ['闪黑', 300000]]);
  assert.ok(jy.segments[0].extra_material_refs.includes(transitions[0].id) && jy.segments[1].extra_material_refs.includes(transitions[1].id));
  assert.equal(valueIn(jy.segments[0].common_keyframes, 'KFTypeAlpha', 0.25), 0.5, '第一段前面没东西可叠，变成淡入');
  assert.deepEqual(jy.segments[1].common_keyframes, []);
  assert.equal(valueIn(jy.segments[2].common_keyframes, 'KFTypeAlpha', 0), 1);
  assert.equal(valueIn(jy.segments[2].common_keyframes, 'KFTypeAlpha', 1.75), 0.5);
  assert.equal(jy.data.materials.audio_fades.length, 1, '没声音的素材不加声音淡出');
  assert.ok(jy.notes.some((n) => /白闪/.test(n)));

  const cc = await draft(p, 'capcut');
  assert.deepEqual(cc.data.materials.transitions.map((t: any) => t.name), ['Dissolve']);
  assert.equal(valueIn(cc.segments[2].common_keyframes, 'KFTypeAlpha', 0.15), 0.5);
  assert.ok(cc.notes.some((n) => /黑场/.test(n)));
});

test('静音轨的音量动画不带过去；字幕带位置动画并提示入场动画', async () => {
  const p = project([clip('a', 0, { keyframes: { volume: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } })], [
    { id: 't', type: 'text', name: 't', clips: [{ id: 't1', text: '你好', start: 0, duration: 2, animation: { in: 'rise' }, keyframes: { x: [{ t: 0, v: 0 }, { t: 1, v: 192 }] } }] },
  ]);
  p.tracks[0].muted = true;
  const { segments, data, notes } = await draft(p);
  assert.deepEqual([segments[0].volume, segments[0].common_keyframes.length], [0, 0]);
  assert.equal(valueIn(data.tracks[1].segments[0].common_keyframes, 'KFTypePositionX', 1), 0.2);
  assert.ok(notes.some((n) => /字幕/.test(n)));
  p.tracks[0].muted = false;
  assert.equal((await draft(p)).segments[0].common_keyframes[0].property_type, 'KFTypeVolume');
});
