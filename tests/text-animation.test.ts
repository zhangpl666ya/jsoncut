import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeTextAnimation,
  resolveAnimationDurations,
} from '../src/utils/textAnimation.ts';
import { CAPTION_PRESETS, captionLayout, type CaptionPreset } from '../src/utils/captionPresets.ts';
import { sceneHtmlPath, scenePropKind, toHex6 } from '../src/utils/sceneProps.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`);
const clip = (animation: object | undefined, duration = 3) => ({ start: 10, duration, animation });

test('没有动画时恒为完整状态', () => {
  assert.deepEqual(computeTextAnimation(clip(undefined), 10), {
    opacity: 1,
    translateX: 0,
    translateY: 0,
    scale: 1,
  });
});

test('入场：位移缓出、透明度线性', () => {
  const c = clip({ in: 'rise', duration: 0.4 });
  near(computeTextAnimation(c, 10).translateY, 40);
  near(computeTextAnimation(c, 10).opacity, 0);
  near(computeTextAnimation(c, 10.2).translateY, 5); // 40 × (1-0.5)^3
  near(computeTextAnimation(c, 10.2).opacity, 0.5);
  near(computeTextAnimation(c, 10.4).translateY, 0);
  near(computeTextAnimation(c, 12).opacity, 1);
});

test('各类型的起始偏移与缩放', () => {
  const from = (type: string) => computeTextAnimation(clip({ in: type }), 10);
  near(from('drop').translateY, -40);
  near(from('slide-left').translateX, 120);
  near(from('slide-right').translateX, -120);
  near(from('pop').scale, 0.82);
  near(from('fade').translateX, 0);
  near(from('fade').opacity, 0);
});

test('出场是同一动画的倒放', () => {
  const c = clip({ out: 'slide-left', duration: 0.5 });
  near(computeTextAnimation(c, 12).translateX, 0);
  near(computeTextAnimation(c, 12.75).translateX, 15);
  near(computeTextAnimation(c, 12.75).opacity, 0.5);
  near(computeTextAnimation(c, 13).translateX, 120);
});

test('两侧时长之和超过片段时按比例缩短', () => {
  const c = clip({ in: 'fade', out: 'fade', duration: 0.8 }, 1);
  assert.deepEqual(resolveAnimationDurations(c), { inSec: 0.5, outSec: 0.5 });
  near(computeTextAnimation(c, 10.5).opacity, 1);
  assert.deepEqual(resolveAnimationDurations(clip({ in: 'fade', duration: 2 }, 1)), {
    inSec: 1,
    outSec: 0,
  });
});

test('字幕样式按画幅换算，竖屏避开底部遮挡区', () => {
  const wide = captionLayout({ width: 1920, height: 1080 }, '你好', 'clean');
  assert.equal(wide.style.fontSize, 48);
  const small = captionLayout({ width: 1280, height: 720 }, '你好', 'clean');
  assert.equal(small.style.fontSize, 32);
  const tall = captionLayout({ width: 1080, height: 1920 }, '你好', 'clean');
  assert.ok(tall.y <= 1920 * 0.26);
  for (const id of Object.keys(CAPTION_PRESETS) as CaptionPreset[]) {
    const { y } = captionLayout({ width: 1280, height: 720 }, '一行字幕', id);
    assert.ok(Math.abs(y) <= 360 * 0.84);
  }
});

test('代码镜头参数的控件类型与路径', () => {
  assert.equal(scenePropKind('#ff0'), 'color');
  assert.equal(scenePropKind('标题'), 'text');
  assert.equal(scenePropKind('a\nb'), 'multiline');
  assert.equal(scenePropKind(3), 'number');
  assert.equal(scenePropKind(false), 'boolean');
  assert.equal(scenePropKind(['a']), 'json');
  assert.equal(toHex6('#F0a'), '#ff00aa');
  assert.equal(sceneHtmlPath('./scenes/a.html', 'D:\\p\\project.json'), 'D:\\p\\scenes\\a.html');
  assert.equal(sceneHtmlPath('template:title', '/p/project.json'), 'template:title');
});
