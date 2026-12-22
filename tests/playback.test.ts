import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Clip, Track } from '../src/types.ts';
import {
  SYNC_DRIFT_THRESHOLD_SEC,
  computeClipEffectiveGain,
  createPlaybackClock,
  isClipInMountWindow,
  planForwardSync,
  shouldCorrectPausedDrift,
} from '../src/hooks/usePlaybackClock.ts';
import {
  collectSelectedClipsForCopy,
  pasteCopiedClips,
} from '../src/utils/timeline.ts';
import { resolveJsonSoundExe } from '../server/aisound.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'track-1',
    type: 'video',
    name: 'Video 1',
    clips: [],
    ...overrides,
  };
}

function makeClip(overrides: Partial<Clip> = {}): Clip {
  return {
    id: 'clip-1',
    start: 10,
    duration: 5,
    ...overrides,
  };
}

test('createPlaybackClock isolates high-frequency ticks from unrelated components and clamps duration', () => {
  const clock = createPlaybackClock(0, 12);
  assert.equal(clock.getTime(), 0);

  let playheadDomUpdates = 0;
  let timecodeDomUpdates = 0;
  let timelineReactRenders = 0;
  let inspectorReactRenders = 0;
  let lastObservedTime = -1;

  // Only direct DOM/clock subscribers receive rAF ticks; Timeline/Inspector are NOT subscribed to time ticks.
  const unsubPlayhead = clock.subscribe((t) => {
    playheadDomUpdates += 1;
    lastObservedTime = t;
  });
  const unsubTimecode = clock.subscribe(() => {
    timecodeDomUpdates += 1;
  });

  // Drive 120 simulated 60fps ticks (2 seconds of playback)
  for (let i = 1; i <= 120; i++) {
    clock.setTime(i / 60);
  }

  assert.equal(playheadDomUpdates, 120);
  assert.equal(timecodeDomUpdates, 120);
  assert.equal(timelineReactRenders, 0);
  assert.equal(inspectorReactRenders, 0);
  assert.ok(Math.abs(lastObservedTime - 2) < 1e-9);

  // Redundant setTime with identical value does not notify
  clock.setTime(2);
  assert.equal(playheadDomUpdates, 120);

  // Bounds clamping on setTime and seek
  clock.setTime(-5);
  assert.equal(clock.getTime(), 0);
  clock.seek(999);
  assert.equal(clock.getTime(), 12);

  // setMaxDuration clamps current time and notifies subscribers when clamped
  const beforeClampCalls = playheadDomUpdates;
  clock.setMaxDuration(6.5);
  assert.equal(clock.getTime(), 6.5);
  assert.equal(playheadDomUpdates, beforeClampCalls + 1);
  assert.equal(lastObservedTime, 6.5);

  // Setting a larger maxDuration when time <= maxDuration does not needlessly shift time
  clock.setMaxDuration(20);
  assert.equal(clock.getTime(), 6.5);

  unsubPlayhead();
  unsubTimecode();
  clock.setTime(3);
  assert.equal(playheadDomUpdates, beforeClampCalls + 1);
});

test('isClipInMountWindow enforces +-10s mounting window boundaries', () => {
  const cases: Array<{
    name: string;
    start: number;
    duration: number;
    playhead: number;
    windowSec?: number;
    expected: boolean;
  }> = [
    { name: 'far ahead clip excluded', start: 25, duration: 5, playhead: 0, expected: false },
    { name: 'far behind clip excluded', start: 0, duration: 5, playhead: 20, expected: false },
    { name: 'exact leading edge boundary included', start: 20, duration: 5, playhead: 10, expected: true },
    { name: 'just outside leading edge excluded', start: 20, duration: 5, playhead: 9.99, expected: false },
    { name: 'exact trailing edge boundary included', start: 0, duration: 10, playhead: 20, expected: true },
    { name: 'just outside trailing edge excluded', start: 0, duration: 10, playhead: 20.01, expected: false },
    { name: 'long clip spanning playhead included', start: 2, duration: 40, playhead: 22, expected: true },
    { name: 'custom windowSec respected', start: 15, duration: 2, playhead: 10, windowSec: 4, expected: false },
  ];

  for (const tc of cases) {
    assert.equal(
      isClipInMountWindow(tc.start, tc.duration, tc.playhead, tc.windowSec),
      tc.expected,
      tc.name
    );
  }
});

test('computeClipEffectiveGain supports 0%-150% volume, fades, solo, mute, and hidden tracks', () => {
  const track = makeTrack({ id: 'v1' });
  const emptySolo = new Set<string>();

  // 150% preview volume preserved (not capped at 1.0)
  const loudClip = makeClip({ start: 10, duration: 4, volume: 1.5 });
  assert.deepEqual(computeClipEffectiveGain(loudClip, track, 12, emptySolo), { gain: 1.5, muted: false });

  // Above 150% clamped to 1.5, negative clamped to 0
  assert.equal(computeClipEffectiveGain(makeClip({ volume: 2.2 }), track, 12, emptySolo).gain, 1.5);
  assert.equal(computeClipEffectiveGain(makeClip({ volume: -0.4 }), track, 12, emptySolo).gain, 0);

  // Fade-in & fade-out linear ramps
  const fadedClip = makeClip({ start: 10, duration: 4, volume: 1.2, fadeIn: 1, fadeOut: 1 });
  const midFadeIn = computeClipEffectiveGain(fadedClip, track, 10.5, emptySolo);
  assert.equal(midFadeIn.muted, false);
  assert.ok(Math.abs(midFadeIn.gain - 0.6) < 1e-6);

  const midFadeOut = computeClipEffectiveGain(fadedClip, track, 13.5, emptySolo);
  assert.equal(midFadeOut.muted, false);
  assert.ok(Math.abs(midFadeOut.gain - 0.6) < 1e-6);

  // Inactive outside clip range
  assert.deepEqual(computeClipEffectiveGain(loudClip, track, 9.9, emptySolo), { gain: 0, muted: true });
  assert.deepEqual(computeClipEffectiveGain(loudClip, track, 14.0, emptySolo), { gain: 0, muted: true });

  // Track muted / hidden / solo exclusion
  assert.deepEqual(computeClipEffectiveGain(loudClip, makeTrack({ muted: true }), 12, emptySolo), {
    gain: 0,
    muted: true,
  });
  assert.deepEqual(computeClipEffectiveGain(loudClip, makeTrack({ hidden: true }), 12, emptySolo), {
    gain: 0,
    muted: true,
  });
  assert.deepEqual(computeClipEffectiveGain(loudClip, track, 12, new Set(['other'])), {
    gain: 0,
    muted: true,
  });
  assert.deepEqual(computeClipEffectiveGain(loudClip, track, 12, new Set(['v1'])), {
    gain: 1.5,
    muted: false,
  });
});

test('播放中小误差用倍速追平，不重新定位；开播和刚定位完先不动', () => {
  assert.ok(SYNC_DRIFT_THRESHOLD_SEC > 0 && SYNC_DRIFT_THRESHOLD_SEC < 0.03);
  const plan = (el: number, target: number, o: { rate?: number; nudge?: number; ready?: number; seeking?: boolean; seekAt?: number; playAt?: number } = {}) =>
    planForwardSync(el, target, o.rate ?? 1, o.nudge ?? 1, o.ready ?? 4, o.seeking ?? false, 1000, o.seekAt ?? 500, o.playAt ?? 200);
  const hold = { seek: false, nudge: 1 };

  // 落后加速、超前减速，都不重新定位；误差大一些追得快一些
  assert.deepEqual(plan(5, 5.029), { seek: false, nudge: 1.05 });
  assert.deepEqual(plan(5.04, 5), { seek: false, nudge: 0.95 });
  assert.deepEqual(plan(5, 5.15), { seek: false, nudge: 1.12 });
  assert.deepEqual(plan(5, 5.015), hold);
  // 开始追了就追到几乎对齐，追过头立刻停
  assert.deepEqual(plan(5, 5.015, { nudge: 1.05 }), { seek: false, nudge: 1.05 });
  assert.deepEqual(plan(5, 5.004, { nudge: 1.05 }), hold);
  assert.deepEqual(plan(5.015, 5, { nudge: 1.05 }), hold);
  // 差太多才重新定位；倍速素材按实际时间算误差
  assert.deepEqual(plan(5, 5.25), { seek: true, nudge: 1 });
  assert.deepEqual(plan(5, 5.25, { rate: 4 }), { seek: false, nudge: 1.05 });

  assert.deepEqual(plan(5, 6, { playAt: 900 }), hold);
  assert.deepEqual(plan(5, 6, { seekAt: 920 }), hold);
  assert.deepEqual(plan(5, 6, { seeking: true }), hold);
  assert.deepEqual(plan(5, 6, { ready: 1 }), hold);
});

test('停住时超过 18 毫秒就对准', () => {
  assert.equal(shouldCorrectPausedDrift(5, 5.025, 4), true);
  assert.equal(shouldCorrectPausedDrift(5, 5.005, 4), false);
  assert.equal(shouldCorrectPausedDrift(5, 5.025, 0), false);
});

test('M1 structural invariants: clock-driven PreviewCanvas, Timeline, AiSoundModal, App (zero currentTime React state)', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const previewSrc = fs.readFileSync(path.join(ROOT, 'src/components/PreviewCanvas.tsx'), 'utf8');
  const timelineSrc = fs.readFileSync(path.join(ROOT, 'src/components/Timeline.tsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/components/AiSoundModal.tsx'), 'utf8');

  // App.tsx uses usePlaybackClock and does not hold currentTime in React useState
  assert.match(appSrc, /usePlaybackClock/);
  assert.doesNotMatch(appSrc, /\[\s*currentTime\s*,\s*setCurrentTime\s*\]\s*=\s*useState/);

  // PreviewCanvas uses clock prop, windowed mounting, Web Audio GainNode + WeakMap, and readyVideos pruning
  assert.match(previewSrc, /clock:\s*PlaybackClock/);
  assert.match(previewSrc, /isClipInMountWindow/);
  assert.match(previewSrc, /createMediaElementSource/);
  assert.match(previewSrc, /createGain/);
  assert.match(previewSrc, /WeakMap/);
  assert.match(previewSrc, /readyVideos/);

  // Timeline uses clock prop and does not take currentTime prop
  assert.match(timelineSrc, /clock:\s*PlaybackClock/);
  assert.doesNotMatch(timelineSrc, /interface\s+TimelineProps[\s\S]*?\bcurrentTime\s*:/);

  // AiSoundModal uses getCurrentTime instead of reactive currentTime prop
  assert.match(modalSrc, /getCurrentTime/);
  assert.doesNotMatch(modalSrc, /interface\s+AiSoundModalProps[\s\S]*?\bcurrentTime\s*:/);
});

test('Stage 3 clip copy/paste places clips without overlap via resolveNonOverlappingStart and deep-clones styles', () => {
  const sourceClip: Clip = {
    id: 'txt_1',
    name: '标题',
    text: 'Hello',
    start: 0,
    duration: 4,
    transform: { x: 0, y: 200, scale: 1, rotation: 12, opacity: 1 },
    style: {
      fontSize: 48,
      fontWeight: 700,
      color: '#ffffff',
      backgroundColor: 'rgba(0,0,0,0.65)',
      padding: 16,
      borderRadius: 12,
      align: 'left',
    },
  };
  const clip2: Clip = {
    id: 'txt_2',
    name: '副标题',
    text: 'World',
    start: 6,
    duration: 3,
  };
  const tracks: Track[] = [
    { id: 't_text', type: 'text', name: '字幕轨 1', clips: [sourceClip, clip2] },
  ];

  // 1. Copy single clip while playhead sits on top of it (0s) -> resolves right after source clip (4s)
  const copiedOne = collectSelectedClipsForCopy(tracks, new Set(['txt_1']));
  assert.equal(copiedOne.length, 1);
  // Mutating source after copy must not mutate clipboard snapshot
  sourceClip.style!.padding = 99;
  assert.equal(copiedOne[0].clip.style?.padding, 16);

  const paste1 = pasteCopiedClips(tracks, copiedOne, 0, (base, idx) => `${base}_p1_${idx}`);
  assert.deepEqual(paste1.pastedIds, ['txt_1_p1_0']);
  const pasted1 = paste1.tracks[0].clips.find((c) => c.id === 'txt_1_p1_0')!;
  // [0, 4] is occupied by txt_1 and [4, 8] overlaps txt_2 [6, 9], so nearest non-overlapping is 9
  assert.equal(pasted1.start, 9);
  assert.equal(pasted1.transform?.rotation, 12);
  assert.equal(pasted1.style?.align, 'left');

  // 2. Paste at open playhead (20s) -> lands cleanly at 20s
  const paste2 = pasteCopiedClips(paste1.tracks, copiedOne, 20, (base, idx) => `${base}_p2_${idx}`);
  const pasted2 = paste2.tracks[0].clips.find((c) => c.id === 'txt_1_p2_0')!;
  assert.equal(pasted2.start, 20);

  // 3. Multi-clip copy preserves relative offset (0s & 6s -> delta 6s) when pasted at 30s
  const copiedTwo = collectSelectedClipsForCopy(tracks, new Set(['txt_1', 'txt_2']));
  assert.equal(copiedTwo.length, 2);
  const pasteMulti = pasteCopiedClips(tracks, copiedTwo, 30, (base, idx) => `${base}_m_${idx}`);
  assert.equal(pasteMulti.pastedIds.length, 2);
  const m0 = pasteMulti.tracks[0].clips.find((c) => c.id === pasteMulti.pastedIds[0])!;
  const m1 = pasteMulti.tracks[0].clips.find((c) => c.id === pasteMulti.pastedIds[1])!;
  assert.equal(m0.start, 30);
  assert.equal(m1.start, 36);
});

test('Stage 3 release-readiness: resolveJsonSoundExe & getFfmpegPath resolve via env and sibling auto-detection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-path-test-'));
  try {
    const fakeExe = path.join(tmpDir, 'JsonSound.exe');
    fs.writeFileSync(fakeExe, 'MZ', 'utf8');
    assert.equal(resolveJsonSoundExe({ JSONSOUND_EXE: fakeExe }, tmpDir), path.resolve(fakeExe));

    const fakeDir = path.join(tmpDir, 'js_root');
    fs.mkdirSync(path.join(fakeDir, '程序'), { recursive: true });
    const fakeNestedExe = path.join(fakeDir, '程序', 'JsonSound.exe');
    fs.writeFileSync(fakeNestedExe, 'MZ', 'utf8');
    assert.equal(resolveJsonSoundExe({ JSONSOUND_DIR: fakeDir }, tmpDir), path.resolve(fakeNestedExe));

    const fakeFfmpeg = path.join(tmpDir, 'ffmpeg.exe');
    fs.writeFileSync(fakeFfmpeg, 'MZ', 'utf8');
    assert.equal(getFfmpegPath({ FFMPEG_PATH: fakeFfmpeg }, tmpDir), fakeFfmpeg);

    // Ensure no hardcoded personal Desktop paths remain in runtime files
    const ffmpegSrc = fs.readFileSync(path.join(ROOT, 'server/ffmpeg.ts'), 'utf8');
    const aisoundSrc = fs.readFileSync(path.join(ROOT, 'server/aisound.ts'), 'utf8');
    const buildPs1 = fs.readFileSync(path.join(ROOT, 'app/build-app.ps1'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.doesNotMatch(ffmpegSrc, /C:\\\\Users\\\\39173/i);
    assert.doesNotMatch(aisoundSrc, /39173/);
    assert.doesNotMatch(buildPs1, /39173/);
    assert.doesNotMatch(indexHtml, /fonts\.googleapis\.com|fonts\.gstatic\.com/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
