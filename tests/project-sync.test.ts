import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { readProject } from '../server/load-project.ts';
import { keepOriginal, versionOf } from '../server/project-store.ts';
import { mergeProject } from '../src/utils/mergeProject.ts';
import { ProjectSaver, type PutResult } from '../src/utils/projectSaver.ts';
import type { ProjectData } from '../src/types.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-sync-'));
const root = path.resolve(import.meta.dirname, '..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (p: unknown) => JSON.stringify(p, null, 2) + '\n';

const good = (): ProjectData => ({
  version: '1.0',
  meta: { title: '同步', width: 320, height: 180, fps: 30, background: '#000000' },
  assets: { a: { type: 'video', src: './a.mp4' } },
  tracks: [
    { id: 'v', type: 'video', name: '画面', clips: [{ id: 'c1', assetId: 'a', start: 0, duration: 2 }, { id: 'c2', assetId: 'a', start: 2, duration: 2 }] },
    { id: 't', type: 'text', name: '字幕', clips: [{ id: 't1', text: '旧字幕', start: 0, duration: 2 }] },
  ],
  annotations: [{ id: 'n1', time: 1, text: '字太小', resolved: false }],
});
const edit = (p: ProjectData, change: (p: any) => void): ProjectData => {
  const next = structuredClone(p);
  change(next);
  return next;
};

// ---------------------------------------------------------------- 真的服务

let server: ChildProcess;
let url = '';
const file = path.join(dir, 'project.json');
const disk = () => JSON.parse(fs.readFileSync(file, 'utf-8'));

before(async () => {
  fs.writeFileSync(file, text(good()));
  server = spawn(process.execPath, ['server/index.ts', '--port', '0', '--project', file], {
    cwd: root,
    env: { ...process.env, JSONCUT_DATA_DIR: path.join(dir, 'data') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  url = await new Promise<string>((resolve, reject) => {
    const seen = (chunk: Buffer) => {
      log += chunk;
      const hit = /http:\/\/127\.0\.0\.1:\d+/.exec(log)?.[0];
      if (hit) resolve(hit);
    };
    server.stdout!.on('data', seen);
    server.stderr!.on('data', seen);
    server.on('exit', () => reject(new Error(log)));
    setTimeout(() => reject(new Error(`服务没有起来：${log}`)), 20000).unref();
  });
});
after(async () => {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const get = async () => (await (await fetch(`${url}/api/project`)).json()) as { project: ProjectData; version: string; problems: string[] };
const put = async (target: string, project: ProjectData, base: string): Promise<PutResult & { backup?: string | null }> => {
  const res = await fetch(`${url}/api/project?path=${encodeURIComponent(target)}&base=${base}`, { method: 'PUT', body: JSON.stringify(project) });
  const data = (await res.json()) as any;
  if (res.status === 409) return { newer: data };
  assert.equal(res.status, 200, data.error);
  return data;
};
/** 让服务重新打开这份内容 */
async function load(content: string) {
  fs.writeFileSync(file, content);
  const res = await fetch(`${url}/api/project/open`, { method: 'POST', body: JSON.stringify({ path: file }) });
  assert.equal(res.status, 200);
  return get();
}

// ---------------------------------------------------------------- 第 1 条

const broken = () => {
  const p: any = good();
  p.assets = [{ id: 'a', type: 'video', src: './a.mp4' }];
  p.tracks[0].clips = { c1: { assetId: 'a', start: 0, duration: 2 } };
  p.annotations = { n1: { time: 1, text: '字太小' } };
  return p;
};

test('结构写错的工程：打开时说清哪里错，保存前备份，原来的内容一个不少', async () => {
  const original = text(broken());
  const opened = await load(original);
  assert.equal(opened.problems.length, 3);
  assert.match(opened.problems.join('；'), /assets 要是对象.*tracks\[0\] 的 clips 要是数组.*批注.*要是数组/);

  const saved = await put(file, edit(opened.project, (p) => (p.meta.title = '改了标题')), opened.version);
  assert.ok('version' in saved && saved.backup);
  assert.equal(disk().meta.title, '改了标题');
  assert.equal(fs.readFileSync(saved.backup, 'utf-8'), original, '备份和原文件逐字相同');

  // 已经是好的了，再存不会继续堆备份
  const again = await put(file, edit(opened.project, (p) => (p.meta.title = '再改')), saved.version);
  assert.ok('version' in again && again.backup === null);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.bak')), ['project.json.bak']);
});

test('哪些算没读进来：值被丢掉才算，补默认值、数字写成字符串、重复 id 改名都不算', () => {
  const problems = (change: (p: any) => void) => readProject(text(edit(good(), change))).problems;
  assert.deepEqual(problems(() => {}), []);
  assert.deepEqual(problems((p) => { delete p.meta; delete p.annotations; p.tracks[0].clips[0].start = '1.5'; p.tracks[0].clips[1].id = 'c1'; p.markers = []; }), []);
  assert.deepEqual(problems((p) => { p.annotations = {}; p.tracks[0].clips = null; }), []);
  assert.deepEqual(problems((p) => { p.tracks[0].clips[1].transform = '放大'; }), ['tracks[0].clips[1].transform 写法不对']);
  assert.deepEqual(problems((p) => { p.tracks[0].clips.splice(1, 0, '占位'); p.tracks[1].clips[0].duration = '两秒'; }), ['tracks[0].clips[1] 写法不对', 'tracks[1].clips[0].duration 写法不对']);
  assert.deepEqual(problems((p) => { p.assets.b = './b.mp4'; }), ['assets.b 写法不对']);
});

test('备份不覆盖以前的备份；整个文件写坏时也留底', () => {
  const target = path.join(dir, 'other.json');
  fs.writeFileSync(target, '{ 写到一半');
  assert.equal(keepOriginal(target, text(good())), `${target}.bak`);
  assert.equal(keepOriginal(target, text(good())), `${target}.bak`, '内容相同就不再存一份');
  fs.writeFileSync(target, text(broken()));
  assert.equal(keepOriginal(target, text(good())), `${target}.2.bak`);
  assert.equal(fs.readFileSync(`${target}.bak`, 'utf-8'), '{ 写到一半');
  assert.equal(keepOriginal(target, text(broken())), null, '写回的就是原样，不用备份');
  fs.writeFileSync(target, text(good()));
  assert.equal(keepOriginal(target, text(broken())), null, '原文件没问题，不用备份');
});

// ---------------------------------------------------------------- 第 2 条

const hideTrack = (p: any) => (p.tracks[0].hidden = true);
const aiEdit = (p: any) => {
  p.tracks[1].clips[0].text = 'AI 改的字幕';
  p.annotations[0].resolved = true;
};

test('磁盘上的工程变了：拒绝保存并给出最新的；不带版本的旧调用照常写', async () => {
  const opened = await load(text(good()));
  const theirs = text(edit(good(), aiEdit));
  fs.writeFileSync(file, theirs);
  const refused = await put(file, edit(opened.project, hideTrack), opened.version);
  assert.ok('newer' in refused);
  assert.equal(refused.newer.version, versionOf(theirs));
  assert.equal(refused.newer.project.tracks[1].clips[0].text, 'AI 改的字幕');
  assert.equal(fs.readFileSync(file, 'utf-8'), theirs, '文件没有被动过');
  assert.equal((await fetch(`${url}/api/project`, { method: 'PUT', body: JSON.stringify(good()) })).status, 200);
});

test('界面点一下的同时 AI 写了工程：不管谁先谁后，两边的改动都在', async () => {
  // AI 写入相对点击的时刻（毫秒），覆盖复查时丢改动的整个区间
  for (const lag of [-90, -40, 0, 40, 90, 130, 160, 175, 220, 300]) {
    const opened = await load(text(good()));
    let shown = opened.project;
    const errors: Error[] = [];
    const saver = new ProjectSaver({ put, onMerged: (p) => (shown = p), onResult: (e) => e && errors.push(e) });
    saver.open(file, opened);
    const socket = new WebSocket(`${url.replace('http', 'ws')}/ws`);
    socket.onmessage = (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.type === 'project:external-update') saver.receive(msg);
    };
    await new Promise((r) => (socket.onopen = r));

    const click = async () => {
      await sleep(Math.max(0, -lag));
      shown = edit(saver.current!, hideTrack);
      saver.change(shown);
    };
    const ai = async () => {
      await sleep(Math.max(0, lag));
      // AI 读一遍、改、写回去，中间不停
      fs.writeFileSync(file, text(edit(disk(), aiEdit)));
    };
    await Promise.all([click(), ai()]);
    await sleep(450);
    await saver.flush();
    socket.close();

    const now = disk();
    const at = `AI 晚 ${lag} 毫秒`;
    assert.deepEqual(errors, [], at);
    assert.equal(now.tracks[0].hidden, true, `${at}：界面的改动`);
    assert.equal(now.tracks[1].clips[0].text, 'AI 改的字幕', `${at}：AI 改的字幕`);
    assert.equal(now.annotations[0].resolved, true, `${at}：AI 标的已处理`);
    assert.deepEqual(shown, now, `${at}：窗口里看到的和文件一致`);
  }
});

test('AI 先读了工程，等界面存完才写回来：界面的改动不会被旧内容盖掉', async () => {
  const setup = async () => {
    const opened = await load(text(good()));
    const saver = new ProjectSaver({ put, onMerged: () => {}, delay: 5 });
    saver.open(file, opened);
    const write = (p: ProjectData) => {
      fs.writeFileSync(file, text(p));
      saver.receive({ project: p, version: versionOf(text(p)) });
    };
    return { saver, write };
  };
  const a = await setup();
  const old = disk();
  a.saver.change(edit(a.saver.current!, hideTrack));
  await a.saver.flush();
  a.saver.change(edit(a.saver.current!, (p) => (p.meta.title = '第二次')));
  await a.saver.flush();
  assert.equal(disk().tracks[0].hidden, true);
  a.write(edit(old, aiEdit));
  await a.saver.flush();
  assert.deepEqual(disk(), edit(good(), (p) => { hideTrack(p); aiEdit(p); p.meta.title = '第二次'; }));

  // AI 看过界面的改动之后再改同一处，听 AI 的
  const b = await setup();
  b.saver.change(edit(b.saver.current!, (p) => { p.tracks[0].clips[0].start = 1; p.tracks[0].clips.push({ id: 'mine', assetId: 'a', start: 5, duration: 1 }); }));
  await b.saver.flush();
  b.write(edit(disk(), (p) => { p.tracks[0].clips[0].start = 0; p.tracks[0].clips[2].start = 7; }));
  await b.saver.flush();
  assert.deepEqual(disk().tracks[0].clips.map((c: any) => c.start), [0, 2, 7]);
});

test('AI 的文件写到一半时界面正好保存：等它写完再合并，不当成写坏的', async () => {
  const opened = await load(text(good()));
  const theirs = text(edit(good(), aiEdit));
  fs.writeFileSync(file, theirs.slice(0, 300));
  setTimeout(() => fs.writeFileSync(file, theirs), 80);
  const refused = await put(file, edit(opened.project, hideTrack), opened.version);
  assert.ok('newer' in refused);
  assert.equal(refused.newer.version, versionOf(theirs));
  assert.equal(fs.readFileSync(file, 'utf-8'), theirs);
});

test('保存途中又改、又被别处改，最后都落到文件里；切走后旧工程的改动存回旧文件', async () => {
  const files: Record<string, { project: ProjectData; version: string }> = { a: { project: good(), version: 'v0' }, b: { project: good(), version: 'v0' } };
  let n = 0;
  const write = (name: string, project: ProjectData) => (files[name] = { project, version: `v${++n}` });
  let during: (() => void) | undefined;
  const saver = new ProjectSaver({
    delay: 5,
    onMerged: () => {},
    put: async (name, project, base) => {
      await sleep(5);
      if (files[name].version !== base) return { newer: files[name] };
      const { version } = write(name, project);
      during?.();
      during = undefined;
      await sleep(5);
      return { version };
    },
  });
  saver.open('a', files.a);
  // 存完还没收到回应：AI 又写了一版，界面也又点了一下
  during = () => {
    write('a', edit(files.a.project, aiEdit));
    saver.receive(files.a);
    saver.change(edit(saver.current!, (p) => (p.meta.title = '第二下')));
  };
  saver.change(edit(saver.current!, hideTrack));
  saver.change(edit(saver.current!, (p) => (p.tracks[0].clips[0].start = 1)));
  await sleep(80);
  assert.deepEqual(files.a.project, edit(good(), (p) => { hideTrack(p); aiEdit(p); p.meta.title = '第二下'; p.tracks[0].clips[0].start = 1; }));

  saver.change(edit(saver.current!, (p) => (p.meta.title = '切走前')));
  saver.open('b', files.b);
  await sleep(40);
  assert.equal(files.a.project.meta.title, '切走前');
  assert.deepEqual(files.b.project, good());
});

test('合并：按 id 对应，同一处两边都改以界面为准', () => {
  const both = (mine: (p: any) => void, theirs: (p: any) => void) => mergeProject(good(), edit(good(), mine), edit(good(), theirs));
  const clipsOf = (p: ProjectData, i = 0) => p.tracks[i].clips.map((c) => c.id);

  const same = both((p) => (p.meta.title = '我'), (p) => { p.meta.title = '它'; p.meta.fps = 60; });
  assert.deepEqual([same.meta.title, same.meta.fps], ['我', 60]);

  // 同一个片段：我改位置，它改时长和加关键帧
  const clip = both((p) => (p.tracks[0].clips[0].transform = { x: 5 }), (p) => Object.assign(p.tracks[0].clips[0], { duration: 1, keyframes: { x: [{ t: 0, v: 1 }] } })).tracks[0].clips[0];
  assert.deepEqual([clip.transform?.x, clip.duration, clip.keyframes?.x?.length], [5, 1, 1]);

  // 各加各的、各删各的
  const added = both((p) => p.tracks[0].clips.push({ id: 'mine', start: 4, duration: 1 }), (p) => { p.tracks[0].clips.splice(1, 1, { id: 'ai', start: 2, duration: 1 }); p.annotations = []; });
  assert.deepEqual([...clipsOf(added)].sort(), ['ai', 'c1', 'mine']);
  assert.deepEqual(added.annotations, []);
  // 它删掉的片段我刚改过：留着；我删掉的它改过：删掉
  assert.deepEqual(clipsOf(both((p) => (p.tracks[0].clips[0].start = 1), (p) => p.tracks[0].clips.shift())), ['c1', 'c2']);
  assert.deepEqual(clipsOf(both((p) => p.tracks[0].clips.shift(), (p) => (p.tracks[0].clips[0].start = 1))), ['c2']);

  // 我把片段拖到新轨道，它同时改了这个片段
  const moved = both(
    (p) => p.tracks.unshift({ id: 'v2', type: 'video', name: '新', clips: [p.tracks[0].clips.pop()] }),
    (p) => (p.tracks[0].clips[1].speed = 2)
  );
  assert.deepEqual(moved.tracks.map((t) => [t.id, ...t.clips.map((c) => c.id)]), [['v2', 'c2'], ['v', 'c1'], ['t', 't1']]);
  assert.equal(moved.tracks[0].clips[0].speed, 2);

  // 我删了整条轨道，它往里加了一段：轨道留下，只剩新加的
  const kept = both((p) => p.tracks.splice(0, 1), (p) => p.tracks[0].clips.push({ id: 'ai', start: 4, duration: 1 }));
  assert.deepEqual(clipsOf(kept, kept.tracks.findIndex((t) => t.id === 'v')), ['ai']);

  const base = good();
  const mine = edit(base, hideTrack);
  assert.equal(mergeProject(base, mine, good()), mine, '别处没改');
  const theirs = edit(base, aiEdit);
  assert.equal(mergeProject(base, base, theirs), theirs, '界面没改');
});
