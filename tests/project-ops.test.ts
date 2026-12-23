import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CAPTION_PRESETS,
  addMedia,
  addText,
  createProject,
  describeProject,
  ensureTrack,
  exportSrt,
  importSubtitles,
  parseSize,
  projectDuration,
  reframe,
  removeClips,
  removeSilence,
  splitClip,
  updateClip,
} from '../server/project-ops.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';
import type { Clip, ProjectData } from '../src/types.ts';
import { withSpeed } from '../src/utils/keyframes.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-ops-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const ff = (...args: string[]) => execFileSync(getFfmpegPath(), ['-v', 'error', '-y', ...args]);
const voice = path.join(tmp, 'voice.wav');
// 0-2 秒有声，2-5 秒静音，5-7 秒有声
ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=7', '-af', "volume=enable='between(t,2,5)':volume=0", voice);
const video = path.join(tmp, 'media', '开场 Intro.mp4');
fs.mkdirSync(path.dirname(video));
ff('-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=3:r=10', '-pix_fmt', 'yuv420p', video);
const image = path.join(tmp, 'pic.png');
ff('-f', 'lavfi', '-i', 'color=c=blue:s=400x400', '-frames:v', '1', image);

const clips = (p: ProjectData) => p.tracks.flatMap((t) => t.clips);
const byId = (p: ProjectData, id: string) => clips(p).find((c) => c.id === id) as Clip;

test('createProject / parseSize / ensureTrack', () => {
  const p = createProject({ title: ' ' });
  assert.deepEqual(p.meta, { title: '未命名工程', width: 1920, height: 1080, fps: 30, background: '#000000' });
  assert.deepEqual(p.tracks.map((t) => t.type), ['video', 'text', 'audio']);
  assert.deepEqual(parseSize('9:16'), { width: 1080, height: 1920 });
  assert.deepEqual(parseSize('1920×1080'), { width: 1920, height: 1080 });
  assert.deepEqual(parseSize('21:9'), { width: 2560, height: 1080 });
  assert.throws(() => parseSize('1921x1080'), /偶数/);
  assert.throws(() => parseSize('很大'), /无法识别/);
  const r = ensureTrack(p, 'video', '画中画');
  assert.deepEqual(r.project.tracks.map((t) => t.type), ['video', 'video', 'text', 'audio']);
  assert.equal(p.tracks.length, 3);
});

test('addMedia：相对路径、可读 id、复用素材、避免重叠', async () => {
  const p0 = createProject({ title: 't' });
  const frozen = JSON.stringify(p0);
  const a = await addMedia(p0, { filePath: video, projectDir: tmp });
  assert.equal(JSON.stringify(p0), frozen);
  assert.equal(a.project.assets['开场_intro'].src, './media/开场 Intro.mp4');
  assert.equal(a.project.assets['开场_intro'].width, 640);
  assert.equal(byId(a.project, '开场_intro').duration, 3);
  const b = await addMedia(a.project, { filePath: video, projectDir: tmp, trimStart: 1, duration: 10 });
  assert.equal(Object.keys(b.project.assets).length, 1);
  assert.equal(byId(b.project, '开场_intro_2').start, 3);
  assert.equal(byId(b.project, '开场_intro_2').duration, 2);
  const c = await addMedia(b.project, { filePath: image, projectDir: path.join(tmp, 'media'), at: 1 });
  assert.equal(c.project.assets.pic.src, image);
  assert.equal(byId(c.project, 'pic').duration, 4);
  // 没指定轨道：时间点不变，叠到上层视频轨（B-roll / 画中画）
  assert.equal(byId(c.project, 'pic').start, 1);
  assert.match(c.summary, /上层轨道/);
  const videoTracks = c.project.tracks.filter((t) => t.type === 'video');
  assert.deepEqual(videoTracks.map((t) => t.clips.length), [2, 1]);
  const pinned = await addMedia(b.project, { filePath: image, projectDir: tmp, at: 1, track: 'track_video_1' });
  assert.equal(byId(pinned.project, 'pic').start, 5);
  assert.match(pinned.summary, /挪到/);
  await assert.rejects(addMedia(p0, { filePath: 'nope.mp4', projectDir: tmp }), /找不到/);
});

test('addText：预设按画幅换算并留在安全区', () => {
  assert.equal(Object.keys(CAPTION_PRESETS).length, 5);
  const wide = addText(createProject({ title: 't' }), { text: '你好世界' });
  assert.equal(clips(wide.project)[0].style?.fontSize, 48);
  assert.equal(clips(wide.project)[0].transform?.y, 400);
  const tall = addText(createProject({ title: 't', width: 1080, height: 1920 }), { text: '竖屏' });
  assert.equal(clips(tall.project)[0].style?.fontSize, 48);
  assert.ok(clips(tall.project)[0].transform!.y <= 1920 * 0.26);
  const small = addText(createProject({ title: 't', width: 1280, height: 720 }), { text: '长'.repeat(80) });
  const c = clips(small.project)[0];
  assert.equal(c.style?.fontSize, 32);
  assert.ok(c.transform!.y < 267, '多行长字幕应上移');
  const stacked = addText(wide.project, { text: '标题', at: 0, preset: 'title' });
  assert.equal(stacked.project.tracks.filter((t) => t.type === 'text').length, 2);
  assert.equal(byId(stacked.project, '标题').start, 0);
});

test('importSubtitles 兼容 SRT / VTT，exportSrt 往返', () => {
  const srt = '\uFEFF1\r\n00:00:01,100 --> 00:00:02,300\r\n<i>第一句</i>\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\n第二句\r\n3\r\n00:00:04,000 --> 00:00:05,000\r\n\r\n00:00:06,000 --> 00:00:07,000\r\n第四句';
  const a = importSubtitles(createProject({ title: 't' }), srt);
  assert.deepEqual(clips(a.project).map((c) => [c.text, c.start, c.duration]), [
    ['第一句', 1.1, 0.9],
    ['第二句', 2, 1],
    ['第四句', 6, 1],
  ]);
  const vtt = 'WEBVTT\n\nNOTE 说明\n\nintro\n00:01.000 --> 00:02.500 position:50% align:center\n<c.yellow>A &amp; B</c>\n';
  const b = importSubtitles(a.project, vtt, { offset: 0.2 });
  assert.equal(b.clipIds.length, 1);
  assert.equal(byId(b.project, b.clipIds[0]).text, 'A & B');
  assert.equal(byId(b.project, b.clipIds[0]).start, 1.2);
  assert.match(b.summary, /新轨道/);
  assert.equal(exportSrt(a.project).split('\n\n')[0], '1\n00:00:01,100 --> 00:00:02,000\n第一句');
  assert.throws(() => importSubtitles(a.project, '随便一段话'), /认不出/);
});

function sample(): ProjectData {
  const p = createProject({ title: 't' });
  p.assets.v = { type: 'video', src: './v.mp4', duration: 30, width: 1920, height: 1080 };
  p.tracks[0].clips = [
    {
      id: 'a', assetId: 'v', start: 0, duration: 4, trimStart: 1, speed: 2, fadeIn: 0.5, fadeOut: 0.5,
      transitionIn: { type: 'dissolve', duration: 0.5 },
      transform: { x: 100, y: 0, scale: 1 },
    },
    { id: 'b', assetId: 'v', start: 4, duration: 2 },
  ];
  p.tracks[1].clips = [{ id: 's', text: 'x', start: 1, duration: 2, animation: { in: 'pop', out: 'fade' }, transform: { x: 900, y: 500, scale: 1 } }];
  return p;
}

test('插入与改时长：所有轨道和批注一起挪', async () => {
  const p = sample();
  p.annotations = [{ id: 'n', time: 4.5, text: '慢一点' }];
  const r = await addMedia(p, { filePath: video, projectDir: tmp, at: 0, insert: true });
  assert.deepEqual(['a', 'b', 's'].map((id) => byId(r.project, id).start), [3, 7, 4]);
  assert.deepEqual([byId(r.project, r.clipIds[0]).start, r.project.annotations[0].time], [0, 7.5]);
  assert.equal(r.project.tracks.length, p.tracks.length, '腾出空间后不必另开轨道');
  await assert.rejects(addMedia(p, { filePath: video, projectDir: tmp, at: 2, insert: true }), /「a」跨过 2 秒/);

  const u = updateClip(sample(), 'a', { duration: 5.5 }, { ripple: true });
  assert.deepEqual([byId(u.project, 'b').start, byId(u.project, 's').start], [5.5, 1]);
  assert.equal(byId(updateClip(sample(), 'a', { duration: 3 }, { ripple: true }).project, 'b').start, 3);
});

test('代码镜头：改片段时长即改镜头时长；改画幅后产物不与原工程共用', () => {
  const p = sample();
  p.assets.sc = { type: 'video', src: './.jsoncut/scenes/sc.mp4', duration: 4, scene: { src: 'a.html', duration: 4 } };
  p.tracks[0].clips[0] = { id: 'a', assetId: 'sc', start: 0, duration: 4 };
  const longer = updateClip(p, 'a', { duration: 5 }).project;
  assert.deepEqual([byId(longer, 'a').duration, longer.assets.sc.scene!.duration, longer.assets.sc.duration], [5, 5, 5]);
  assert.equal(updateClip(p, 'a', { duration: 3 }).project.assets.sc.scene!.duration, 3);
  const shared = structuredClone(p);
  shared.tracks[0].clips.push({ id: 'c', assetId: 'sc', start: 10, duration: 4 });
  assert.equal(updateClip(shared, 'a', { duration: 3 }).project.assets.sc.scene!.duration, 4, '别处还在用整段，不能缩短');

  const vertical = reframe(p, parseSize('9:16')).project;
  assert.equal(vertical.assets.sc.src, './.jsoncut/scenes/sc_1080x1920.mp4');
  assert.equal(reframe(vertical, parseSize('1:1')).project.assets.sc.src, './.jsoncut/scenes/sc_1080x1080.mp4');
});

test('改速度：时长和关键帧一起缩放，和界面里改速度一样', () => {
  const p = sample();
  const zoom = { scale: [{ t: 0, v: 1 }, { t: 4, v: 2 }] };
  p.tracks[0].clips = [{ id: 'c1', assetId: 'v', start: 0, duration: 4, keyframes: zoom }, { id: 'c2', assetId: 'v', start: 4, duration: 2 }];
  const times = (c: Clip) => c.keyframes?.scale?.map((k) => k.t);
  const fast = updateClip(p, 'c1', { speed: 2 });
  assert.deepEqual([byId(fast.project, 'c1').duration, times(byId(fast.project, 'c1'))], [2, [0, 2]]);
  assert.deepEqual(byId(fast.project, 'c1'), withSpeed(p.tracks[0].clips[0], 2), '和界面用的是同一个函数');
  assert.match(fast.summary, /时长随速度变为 2 秒/);
  assert.equal(byId(updateClip(p, 'c1', { speed: 2 }, { ripple: true }).project, 'c2').start, 2, '后面的跟着挪');

  // 改回原速就回到原样
  assert.deepEqual(byId(updateClip(fast.project, 'c1', { speed: null } as never).project, 'c1'), p.tracks[0].clips[0]);
  // 放慢后压到后一段要提示
  assert.match(updateClip(p, 'c1', { speed: 0.5 }).summary, /与同轨片段「c2」时间重叠/);
  // 同时写明的时长、关键帧照写的来；只写时长时关键帧仍跟着画面
  assert.deepEqual([byId(updateClip(p, 'c1', { speed: 2, duration: 3 }).project, 'c1')].map((c) => [c.duration, times(c)]), [[3, [0, 2]]]);
  const own = byId(updateClip(p, 'c1', { speed: 2, keyframes: { scale: [{ t: 1.5, v: 3 }] } }).project, 'c1');
  assert.deepEqual([own.duration, times(own)], [2, [1.5]]);
  assert.deepEqual(byId(updateClip(p, 'c1', { speed: 1 }).project, 'c1').duration, 4);
  assert.throws(() => updateClip(p, 'c1', { speed: 0 }), /speed/);
});

test('splitClip / updateClip / removeClips', () => {
  const s = splitClip(sample(), 'a', 1.5);
  const [head, tail] = s.clipIds.map((id) => byId(s.project, id));
  assert.deepEqual([head.duration, head.fadeIn, head.fadeOut], [1.5, 0.5, undefined]);
  assert.deepEqual([tail.start, tail.duration, tail.trimStart, tail.fadeIn, tail.fadeOut, tail.transitionIn], [1.5, 2.5, 4, undefined, 0.5, undefined]);
  const t = splitClip(sample(), 's', 2);
  assert.deepEqual(byId(t.project, 's').animation, { in: 'pop' });
  assert.deepEqual(byId(t.project, 's_2').animation, { out: 'fade' });
  assert.throws(() => splitClip(sample(), 'a', 4), /内部/);

  const u = updateClip(sample(), 'b', { duration: 100, transform: { scale: 2 } as never });
  assert.equal(byId(u.project, 'b').duration, 30);
  assert.throws(() => updateClip(sample(), 'b', { speed: 9 }), /speed/);

  const d = removeClips(sample(), ['a'], { ripple: true });
  assert.equal(byId(d.project, 'b').start, 0);
  assert.equal(byId(removeClips(sample(), ['a']).project, 'b').start, 4);
  assert.throws(() => removeClips(sample(), ['zz']), /找不到/);
  assert.equal(projectDuration(sample()), 6);
});

test('removeSilence：真实切点与多轨同步', async () => {
  let p = createProject({ title: 't' });
  p = (await addMedia(p, { filePath: voice, projectDir: tmp })).project;
  p.assets.bgm = { type: 'audio', src: './bgm.mp3', duration: 60 };
  p.tracks.push({ id: 'bg', type: 'audio', name: '配乐', locked: true, clips: [{ id: 'music', assetId: 'bgm', start: 0, duration: 9 }] });
  p.tracks[1].clips = [
    { id: 'early', text: '前', start: 0.5, duration: 1 },
    { id: 'gone', text: '静音里', start: 2.5, duration: 1 },
    { id: 'late', text: '后', start: 5.5, duration: 1 },
  ];
  p.tracks[0].clips = [{ id: 'mid', assetId: 'bgm', start: 3, duration: 4, trimStart: 1 }];
  p.annotations = [{ id: 'n', time: 6, text: '看这里', clipId: 'voice' }];
  p.markers = [{ time: 3 }, { time: 6 }];
  const frozen = JSON.stringify(p);

  const r = await removeSilence(p, { clipId: 'voice', projectDir: tmp });
  assert.equal(JSON.stringify(p), frozen);
  assert.equal(r.cuts, 1);
  assert.ok(Math.abs(r.removedSec - 2.76) < 0.1, `removed ${r.removedSec}`);
  const [a, b] = r.clipIds.map((id) => byId(r.project, id));
  assert.ok(Math.abs(a.duration - 2.12) < 0.05);
  assert.equal(b.start, a.duration);
  assert.ok(Math.abs(b.trimStart! - 4.88) < 0.05);
  assert.equal(b.fadeIn, undefined);
  const R = r.removedSec;
  const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 0.011, `${x} != ${y}`);
  assert.equal(byId(r.project, 'early').start, 0.5);
  assert.equal(byId(r.project, 'gone'), undefined);
  near(byId(r.project, 'late').start, 5.5 - R);
  near(byId(r.project, 'music').duration, 9 - R);
  near(byId(r.project, 'mid').start, a.duration);
  near(byId(r.project, 'mid').trimStart!, 1 + (a.duration + R - 3));
  near(r.project.annotations[0].time, 6 - R);
  assert.equal(r.project.annotations[0].clipId, b.id);
  assert.equal(r.project.markers!.length, 1);
  for (const c of clips(r.project)) assert.equal(c.start, Math.round(c.start * 100) / 100);

  const none = await removeSilence(p, { clipId: 'voice', projectDir: tmp, minSilence: 5 });
  assert.equal(none.cuts, 0);
  assert.deepEqual(none.project, p);
  await assert.rejects(removeSilence(p, { clipId: 'early', projectDir: tmp }), /视频或音频/);
});

test('reframe：铺满 / 完整保留，字幕进安全区', () => {
  const r = reframe(sample(), parseSize('9:16'));
  const a = byId(r.project, 'a');
  assert.ok(Math.abs(a.transform!.scale - (1920 / 1080) ** 2) < 0.001);
  assert.equal(a.transform!.x, 56);
  const s = byId(r.project, 's');
  assert.ok(s.transform!.x <= 1080 * 0.45 && s.transform!.y <= 1920 * 0.42);
  assert.equal(s.style?.fontSize, 42);
  const back = reframe(r.project, parseSize('16:9'));
  assert.equal(byId(back.project, 'a').transform!.scale, 1);
  assert.equal(byId(reframe(sample(), parseSize('1:1'), 'fit').project, 'a').transform!.scale, 1);
});

test('describeProject 紧凑且长轨道省略', () => {
  const p = sample();
  p.annotations = [{ id: 'n1', time: 2, text: '太快了' }, { id: 'n2', time: 3, text: '好了', resolved: true }];
  p.tracks[2].clips = Array.from({ length: 80 }, (_, i) => ({ id: `k${i}`, assetId: 'v', start: i, duration: 1 }));
  const text = describeProject(p, '/x/project.json');
  assert.match(text.split('\n')[0], /《t》 1920x1080 30fps 总时长 80s {2}\/x\/project\.json/);
  assert.match(text, /a {2}0\.00-4\.00 .*speed=2/);
  assert.match(text, /省略 30 个片段/);
  assert.match(text, /太快了/);
  assert.doesNotMatch(text, /n2/);
});
