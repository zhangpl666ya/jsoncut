import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-recent-'));
process.env.JSONCUT_DATA_DIR = path.join(tmp, 'data');
const recent = await import('../server/recent.ts');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const dir = path.join(tmp, 'demo');
const file = path.join(dir, 'project.json');
fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
fs.mkdirSync(path.join(dir, '.jsoncut', 'scenes'), { recursive: true });
fs.writeFileSync(path.join(dir, 'media', 'a.mp4'), 'video');
fs.writeFileSync(path.join(dir, '.jsoncut', 'scenes', 's.mp4'), 'scene');
fs.writeFileSync(path.join(dir, '.jsoncut', 'scenes', 's.mp4.json'), '{}');
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf-8'));
fs.writeFileSync(
  file,
  JSON.stringify({
    version: '1.0',
    meta: { title: '演示', width: 1080, height: 1920, fps: 30 },
    assets: {
      gone: { type: 'video', src: './media/gone.mp4' },
      a: { type: 'video', src: './media/a.mp4', duration: 9 },
      s: { type: 'video', src: './.jsoncut/scenes/s.mp4', scene: { src: 'template:title', duration: 3 } },
    },
    tracks: [
      { id: 'h', type: 'video', name: '藏', hidden: true, clips: [{ id: 'c0', assetId: 's', start: 0, duration: 1 }] },
      {
        id: 'v', type: 'video', name: '主',
        clips: [
          { id: 'c2', assetId: 'a', start: 2, duration: 5, trimStart: 1 },
          { id: 'c1', assetId: 'gone', start: 0, duration: 2 },
        ],
      },
    ],
    annotations: [],
  })
);

test('列表带总长与封面：跳过隐藏轨道和丢失的素材', () => {
  recent.touchRecentProject(path.join(tmp, 'missing', 'project.json'));
  recent.touchRecentProject(file);
  const [first, second] = recent.listRecentProjects(file);
  assert.equal(first.title, '演示');
  assert.equal(first.durationSec, 7);
  assert.deepEqual(first.cover, { src: path.join(dir, 'media', 'a.mp4'), t: 2.5 });
  assert.equal(second.exists, false);
  assert.equal(second.title, 'missing');
});

test('改名只改标题；空名报错', () => {
  recent.renameProjectFile(file, '  新名字 ');
  assert.equal(read(file).meta.title, '新名字');
  assert.equal(read(file).tracks.length, 2);
  assert.throws(() => recent.renameProjectFile(file, ' '), /不能为空/);
});

test('复制：素材共用，代码镜头产物各存一份，连续复制不重名', () => {
  const one = recent.duplicateProjectFile(file);
  const two = recent.duplicateProjectFile(one);
  assert.deepEqual([path.basename(one), path.basename(two)], ['project-副本.json', 'project-副本2.json']);
  assert.equal(read(one).meta.title, '新名字 副本');
  assert.equal(read(two).meta.title, '新名字 副本2');
  assert.equal(read(one).assets.a.src, './media/a.mp4');
  const scene = path.resolve(dir, read(one).assets.s.src);
  assert.notEqual(read(one).assets.s.src, read(file).assets.s.src);
  assert.notEqual(read(two).assets.s.src, read(one).assets.s.src);
  assert.equal(fs.readFileSync(scene, 'utf-8'), 'scene');
  assert.ok(fs.existsSync(`${scene}.json`));
  assert.equal(recent.listRecentProjects(file)[0].path, two);
  recent.removeRecentProject(two);
  assert.equal(recent.isRecentProject(two), false);
  assert.ok(fs.existsSync(two), '从列表移除不删文件');
});
