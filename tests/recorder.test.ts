import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { getFfmpegPath, probeDurationSeconds } from '../server/ffmpeg.ts';
import { isBuiltFrom, staleExes, stampOf } from '../scripts/exe-stamp.mjs';
import * as rec from '../server/recorder.ts';
import { handleRecordRoutes, isRecordingActive, resumeRecording, setMediaAdder } from '../server/routes/record.ts';
import type { RouteContext } from '../server/routes/context.ts';
import type { ProjectData } from '../server/types.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-rec-'));
process.env.JSONCUT_DATA_DIR = path.join(tmp, 'data');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------- 假的工程上下文 ----------------
const projectPath = path.join(tmp, '工程 目录', 'project.json');
const emptyProject = (): ProjectData =>
  ({ title: 't', width: 640, height: 360, fps: 30, background: '#000', assets: {}, tracks: [], annotations: [] }) as unknown as ProjectData;
fs.mkdirSync(path.dirname(projectPath), { recursive: true });
let project = emptyProject();
const broadcasts: any[] = [];
const adds: Array<{ filePath: string; at?: number | 'end' }> = [];

setMediaAdder(async (p, o) => {
  adds.push({ filePath: o.filePath, at: o.at });
  await sleep(100);
  const n = adds.length;
  return {
    project: {
      ...p,
      assets: { ...p.assets, [`a${n}`]: { type: 'video', src: o.filePath } },
      tracks: [...p.tracks, { id: `t${n}`, type: 'video', clips: [{ id: `clip${n}`, assetId: `a${n}` }] }],
    } as ProjectData,
    clipIds: [`clip${n}`],
    summary: '',
  };
});

const ctx: RouteContext = {
  getProjectPath: () => projectPath,
  readProject: () => structuredClone(project),
  commitProject: (p) => void (project = p),
  openProject: () => {},
  broadcast: (m) => broadcasts.push(m),
  sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  },
  async readJson<T>(req: http.IncomingMessage) {
    let raw = '';
    for await (const c of req) raw += c;
    return (raw ? JSON.parse(raw) : {}) as T;
  },
  resolveSrc: (s) => path.resolve(path.dirname(projectPath), s),
};

let server: http.Server;
let base = '';
before(async () => {
  server = http.createServer((req, res) => {
    handleRecordRoutes(req, res, new URL(req.url!, 'http://127.0.0.1'), ctx).catch((e) => ctx.sendJson(res, 500, { error: e.message }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/record`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  setMediaAdder(null);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const post = async (route: string, body?: unknown) => {
  const res = await fetch(`${base}/${route}`, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as any };
};

// ---------------- 纯逻辑 ----------------
const win = (id: string, title: string) => ({ id, title, process: 'p', width: 100, height: 100, minimized: false });

test('标题匹配：不区分大小写，多个取最前面，找不到时列出可录窗口', () => {
  const list = [win('2', 'Notes - Chrome'), win('1', 'chrome devtools')];
  assert.deepEqual(rec.matchWindow(list, 'CHROME'), { window: list[0], count: 2 });
  assert.throws(() => rec.matchWindow(list, 'vim'), /找不到.*「Notes - Chrome」、「chrome devtools」/);
  assert.throws(() => rec.matchWindow(list, '  '), /找不到/);
});

test('xprop 标题解析：转义、未转义的引号、Latin-1 里的 UTF-8 字节', () => {
  assert.equal(rec.parseXpropName('"say \\"hi\\" \\\\o/ 中文"'), 'say "hi" \\o/ 中文');
  assert.equal(rec.parseXpropName('"é\\302\\222\\302\\237 "A""', true), '钟 "A"');
  assert.equal(rec.parseXpropName('"café"', true), 'café');
  assert.equal(rec.parseXpropName(''), '');
});

function writeSession(extra: Partial<rec.RecordingSession>): rec.RecordingSession {
  const s: rec.RecordingSession = {
    recordingId: `rec_${Math.random().toString(36).slice(2)}`,
    engine: 'native',
    pid: process.pid,
    outputPath: path.join(tmp, 'x.mp4'),
    targetTitle: '窗口',
    startedAt: Date.now() - 2000,
    ...extra,
  };
  fs.mkdirSync(path.join(tmp, 'data', 'recording'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'data', 'recording.json'), JSON.stringify(s));
  return s;
}
const statusFile = (id: string) => path.join(tmp, 'data', 'recording', `${id}.status`);
const deadPid = () => {
  const out = execFileSync(process.execPath, ['-e', 'console.log(process.pid)']);
  return Number(out.toString());
};

test('没有录制时是 idle', () => {
  assert.deepEqual(rec.getRecordingState(), { status: 'idle' });
});

test('状态文件：录制中、完成、出错', () => {
  let s = writeSession({});
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"recording","elapsedSec":1.5}');
  assert.equal(rec.getRecordingState().status, 'recording');
  assert.equal(rec.getRecordingState().elapsedSec, 1.5);
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"done","elapsedSec":3,"durationSec":3}');
  assert.equal(rec.getRecordingState().durationSec, 3);
  s = writeSession({});
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"error","error":"磁盘满了"}');
  assert.equal(rec.getRecordingState().error, '磁盘满了');
});

test('录制进程死掉或心跳停了（PID 被复用）判为 error', () => {
  let s = writeSession({ pid: deadPid() });
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"recording"}');
  assert.match(rec.getRecordingState().error!, /意外退出/);
  s = writeSession({});
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"recording"}');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(statusFile(s.recordingId), old, old);
  assert.equal(rec.getRecordingState().status, 'error');
  writeSession({ engine: 'x11', pid: deadPid() });
  assert.equal(rec.getRecordingState().status, 'error');
});

test('进程被强杀后能从分片文件救回成片', async () => {
  const outputPath = path.join(tmp, 'salvage.mp4');
  execFileSync(getFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+frag_keyframe+empty_moov', `${outputPath}.part.mp4`]);
  writeSession({ pid: deadPid(), outputPath });
  const state = await rec.salvageRecording();
  assert.equal(state.status, 'done');
  assert.ok(Math.abs(state.durationSec! - 2) <= 0.15, String(state.durationSec));
  assert.equal(rec.getRecordingState().status, 'done');
  assert.ok(!fs.existsSync(`${outputPath}.part.mp4`));
});

test('救回成片时把已录下的声音一起合进去；声音文件坏了也不影响画面', async () => {
  const make = (outputPath: string) =>
    execFileSync(getFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+frag_keyframe+empty_moov', `${outputPath}.part.mp4`]);
  const info = (file: string) => {
    try {
      execFileSync(getFfmpegPath(), ['-hide_banner', '-i', file], { stdio: 'pipe' });
    } catch (err) {
      return String((err as { stderr: Buffer }).stderr);
    }
    return '';
  };
  const good = path.join(tmp, 'sound.mp4');
  make(good);
  execFileSync(getFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=440:r=48000:d=2', '-ac', '2', '-c:a', 'aac', '-f', 'adts', `${good}.part.aac`]);
  writeSession({ pid: deadPid(), outputPath: good });
  assert.equal((await rec.salvageRecording()).status, 'done');
  assert.match(info(good), /Audio: aac.*48000 Hz, stereo/);
  assert.ok(!fs.existsSync(`${good}.part.aac`));

  const bad = path.join(tmp, 'badsound.mp4');
  make(bad);
  fs.writeFileSync(`${bad}.part.aac`, 'not aac');
  writeSession({ pid: deadPid(), outputPath: bad });
  assert.equal((await rec.salvageRecording()).status, 'done');
  assert.match(info(bad), /Video: h264/);
});

test('录到一半编码失败、但录像已经封装好：照常进素材库，并注明只有前几秒', async () => {
  project = emptyProject();
  const outputPath = path.join(path.dirname(projectPath), 'recordings', 'diskfull.mp4');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  // 录屏器在磁盘写满时留下的样子：成片在，残片已删，状态是出错
  execFileSync(getFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outputPath]);
  const s = writeSession({ autoImport: true, projectPath, outputPath, startedAt: Date.now() - 3000 });
  fs.writeFileSync(statusFile(s.recordingId), JSON.stringify({ status: 'error', error: 'FFmpeg 编码失败：No space left on device' }));
  const { status, data } = await post('stop', {});
  assert.equal(status, 200, data.error);
  assert.equal(data.state.status, 'done');
  assert.match(data.state.note, /录制中断，只有前 2 秒（FFmpeg 编码失败：No space left on device）/);
  assert.deepEqual(Object.values(project.assets).map((a) => a.src), ['./recordings/diskfull.mp4']);

  // 早先录的同名文件不能冒充这一场
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(outputPath, old, old);
  const next = writeSession({ outputPath, startedAt: Date.now() - 3000 });
  fs.writeFileSync(statusFile(next.recordingId), '{"status":"error","error":"磁盘满了"}');
  assert.deepEqual([(await rec.salvageRecording()).status, rec.getRecordingState().error], ['error', '磁盘满了']);
});

test('暂停和继续：等录制器生效后才返回；声音与提示透传给界面', async () => {
  assert.equal((await post('pause')).status, 409);
  const s = writeSession({ note: '会话提示' });
  const pauseFile = path.join(tmp, 'data', 'recording', `${s.recordingId}.pause`);
  const write = (paused: boolean) =>
    fs.writeFileSync(statusFile(s.recordingId), JSON.stringify({ status: 'recording', elapsedSec: 4, paused, audio: 'system', note: '麦克风没有权限' }));
  write(false);
  // 冒充录制器：跟着暂停文件走
  const timer = setInterval(() => write(fs.existsSync(pauseFile)), 30);
  try {
    const paused = await post('pause', { paused: true });
    assert.equal(paused.status, 200);
    assert.equal(paused.data.paused, true);
    assert.equal(paused.data.status, 'recording');
    assert.equal(paused.data.audio, 'system');
    assert.equal(paused.data.note, '会话提示；麦克风没有权限');
    assert.equal((await post('pause', { paused: true })).data.paused, true);
    assert.equal((await post('pause')).data.paused, false);
    assert.ok(!fs.existsSync(pauseFile));
  } finally {
    clearInterval(timer);
  }
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"done","elapsedSec":4,"durationSec":4}');
  assert.match((await post('pause')).data.error, /没有在录制/);
});

test('窗口关闭打断的录制，下次启动时自动救回并进时间线，只做一次', async () => {
  adds.length = 0;
  project = emptyProject();
  const outputPath = path.join(tmp, 'killed.mp4');
  execFileSync(getFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+frag_keyframe+empty_moov', `${outputPath}.part.mp4`]);
  writeSession({ pid: deadPid(), outputPath, autoImport: true, at: 3, projectPath });
  resumeRecording(ctx);
  for (let i = 0; i < 40 && project.tracks.length === 0; i++) await sleep(50);
  assert.deepEqual(adds, [{ filePath: outputPath, at: 3 }]);
  resumeRecording(ctx);
  await sleep(200);
  assert.equal(adds.length, 1);
});

test('导入认领只有一次', () => {
  assert.equal(rec.claimRecordingImport('abc'), true);
  assert.equal(rec.claimRecordingImport('abc'), false);
  rec.setRecordingImportResult('abc', { clipId: 'c1' });
  assert.equal(rec.getRecordingImport('abc')?.clipId, 'c1');
});

test('服务端录的场次自行结束后按 at 导入，晚到的 stop 拿到同一个 clipId', async () => {
  adds.length = 0;
  project = emptyProject();
  const outputPath = path.join(tmp, 'auto.mp4');
  fs.writeFileSync(outputPath, 'x');
  const s = writeSession({ autoImport: true, at: 7, projectPath, outputPath });
  fs.writeFileSync(statusFile(s.recordingId), '{"status":"done","elapsedSec":3,"durationSec":3}');
  assert.equal(((await (await fetch(`${base}/state`)).json()) as any).status, 'finishing');
  assert.equal(isRecordingActive(), true);
  const [a, b] = await Promise.all([post('stop', {}), post('stop', { at: 9 })]);
  await sleep(700);
  assert.equal(a.status, 200);
  assert.equal(a.data.clipId, 'clip1');
  assert.equal(b.data.clipId, 'clip1');
  assert.equal(a.data.state.status, 'done');
  assert.equal(adds.length, 1);
  assert.equal((await post('stop', {})).data.clipId, 'clip1');
  assert.equal(isRecordingActive(), false);
});

test('没指定位置：只进素材库，不碰时间线，重复导入不重复登记', async () => {
  adds.length = 0;
  project = emptyProject();
  const file = path.join(tmp, 'lib.webm');
  execFileSync(getFfmpegPath(), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=160x120:r=10:d=1', '-c:v', 'libvpx', file]);
  const res = await fetch(`${base}/upload?ext=webm&import=1`, { method: 'POST', body: fs.readFileSync(file) });
  const data = (await res.json()) as any;
  assert.equal(res.status, 200, data.error);
  assert.equal(data.clipId, undefined);
  assert.equal(adds.length, 0);
  assert.deepEqual(project.tracks, []);
  assert.deepEqual(Object.keys(project.assets), [data.assetId]);
  assert.match(project.assets[data.assetId].src, /^\.\/recordings\//);
  assert.ok(project.assets[data.assetId].duration! > 0.8);
});

test('上传浏览器录制：转成 30fps 恒定帧率 MP4、奇数尺寸取偶、按 at 导入', async () => {
  adds.length = 0;
  project = emptyProject();
  const webm = path.join(tmp, 'in.webm');
  execFileSync(getFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=321x201:r=12:d=2',
    '-f', 'lavfi', '-i', 'anullsrc', '-shortest', '-c:v', 'libvpx', '-c:a', 'libvorbis', webm]);
  const res = await fetch(`${base}/upload?ext=webm&import=1&at=4`, { method: 'POST', body: fs.readFileSync(webm) });
  const data = (await res.json()) as any;
  assert.equal(res.status, 200, data.error);
  assert.equal(data.clipId, 'clip1');
  assert.equal(adds[0].at, 4);
  assert.equal(path.dirname(data.outputPath), path.join(path.dirname(projectPath), 'recordings'));
  let info = '';
  try {
    execFileSync(getFfmpegPath(), ['-hide_banner', '-i', data.outputPath], { stdio: 'pipe' });
  } catch (e) {
    info = String((e as any).stderr);
  }
  assert.match(info, /320x200.*30 fps/);
  assert.match(info, /Audio: aac/);
  assert.ok(Math.abs((await probeDurationSeconds(data.outputPath)) - 2) < 0.3);
  assert.deepEqual(fs.readdirSync(path.dirname(data.outputPath)).filter((f) => f.includes('upload')), []);
});

test('上传的不是视频时报中文错误且不留垃圾文件', async () => {
  const dir = path.join(path.dirname(projectPath), 'recordings');
  const count = fs.readdirSync(dir).length;
  const res = await fetch(`${base}/upload?ext=webm`, { method: 'POST', body: 'not a video' });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as any).error, /没有可用的视频/);
  assert.equal(fs.readdirSync(dir).length, count);
});

// ---------------- 仓库里的 exe ----------------
test('app/ 里的 exe 是用现在的源码编译的；改了源码忘记重编能查出来', () => {
  const root = path.resolve(import.meta.dirname, '..');
  assert.deepEqual(staleExes(root), []);

  const [exe, source] = [path.join(tmp, 'x.exe'), path.join(tmp, 'x.cs')];
  fs.writeFileSync(source, 'class A {\n}\n');
  fs.writeFileSync(exe, `MZ...${stampOf(source)}...`);
  assert.equal(isBuiltFrom(exe, source), true);
  fs.writeFileSync(source, 'class A {\r\n}\r\n');
  assert.equal(isBuiltFrom(exe, source), true, '只是换行符不同');
  fs.writeFileSync(source, 'class B {\n}\n');
  assert.equal(isBuiltFrom(exe, source), false);
});

test('传给录屏器的参数它都认识', { skip: !fs.existsSync(path.resolve(import.meta.dirname, '..', 'app', 'JsonCutRec.exe')) && '没有 exe' }, () => {
  const root = path.resolve(import.meta.dirname, '..');
  const exe = fs.readFileSync(path.join(root, 'app', 'JsonCutRec.exe'));
  const code = fs.readFileSync(path.join(root, 'server', 'recorder.ts'), 'utf-8');
  const block = code.slice(code.indexOf("'record', ...(windowId"), code.indexOf("child = spawn(await getNativeRecorder()"));
  const flags = [...new Set([...block.matchAll(/'(--[a-z-]+)'/g)].map((m) => m[1]))];
  assert.ok(flags.length >= 12, flags.join());
  assert.deepEqual(flags.filter((f) => !exe.includes(Buffer.from(f, 'utf16le'))), []);
});

// ---------------- 真 X11 ----------------
function hasX11(): boolean {
  const has = (bin: string) => (process.env.PATH ?? '').split(':').some((d) => fs.existsSync(path.join(d, bin)));
  if (process.platform !== 'linux' || !['Xvfb', 'openbox', 'xclock', 'xprop', 'xwininfo'].every(has)) return false;
  return [getFfmpegPath(), 'ffmpeg'].some((bin) => {
    try {
      return execFileSync(bin, ['-hide_banner', '-devices'], { stdio: 'pipe' }).includes('x11grab');
    } catch {
      return false;
    }
  });
}

describe('X11 实录', { skip: !hasX11() && '没有 Xvfb/openbox/x11grab' }, () => {
  const procs: ChildProcess[] = [];
  const clock = (title: string, geometry: string) => {
    const p = spawn('xclock', ['-title', title, '-geometry', geometry, '-update', '1'], { stdio: 'ignore' });
    procs.push(p);
    return p;
  };
  const saved = { ...process.env };

  before(async () => {
    const xvfb = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '800x600x24'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
    procs.push(xvfb);
    const display = await new Promise<string>((r) => xvfb.stdio[3]!.once('data', (d) => r(String(d).trim())));
    process.env.DISPLAY = `:${display}`;
    delete process.env.WAYLAND_DISPLAY;
    delete process.env.XDG_SESSION_TYPE;
    procs.push(spawn('openbox', [], { stdio: 'ignore' }));
    await sleep(600);
    clock('钟 "甲"', '301x201+20+40');
    await sleep(200);
    clock('钟 乙', '240x180+400+100');
    await sleep(600);
  });
  after(async () => {
    await rec.stopRecording({ import: false }).catch(() => {});
    for (const p of procs.reverse()) p.kill();
    process.env = saved;
  });

  test('列窗口、缩略图', async () => {
    assert.equal((await rec.getRecorderSupport()).native, true);
    const list = await rec.listWindows();
    assert.equal(list.length, 2);
    const a = list.find((w) => w.title === '钟 "甲"')!;
    assert.equal(a.process, 'xclock');
    assert.deepEqual([a.width, a.height], [301, 201]);
    const jpg = await rec.captureWindowThumbnail(a.id, 100);
    assert.deepEqual([jpg![0], jpg![1]], [0xff, 0xd8]);
    assert.equal(await rec.captureWindowThumbnail('123456789'), null);
  });

  test('多个窗口匹配时录最前面的；手动停止后成片完整；并发开始返回 409', async () => {
    project = emptyProject();
    adds.length = 0;
    const started = await post('start', { windowTitle: '钟', at: 1, focus: false });
    assert.equal(started.status, 200, started.data.error);
    assert.equal(started.data.status, 'recording');
    assert.match(started.data.note, /2 个窗口匹配/);
    const busy = await post('start', { screen: true });
    assert.equal(busy.status, 409);
    assert.equal(busy.data.state.status, 'recording');
    await sleep(1500);
    const { data } = await post('stop', { at: 2.5 });
    assert.equal(data.state.status, 'done', data.state.error);
    assert.equal(data.clipId, 'clip1');
    assert.deepEqual(adds.map((a) => a.at), [2.5]);
    assert.ok(data.state.durationSec > 0.8 && data.state.durationSec < 4, String(data.state.durationSec));
    assert.ok(Math.abs((await probeDurationSeconds(data.state.outputPath)) - data.state.durationSec) < 0.2);
    assert.ok(!fs.existsSync(`${data.state.outputPath}.part.mp4`));
    assert.ok(broadcasts.some((b) => b.type === 'record:state' && b.state.status === 'done'));
  });

  test('定时录制：时长准确，服务端自动按 at 导入一次', async () => {
    project = emptyProject();
    adds.length = 0;
    broadcasts.length = 0;
    await post('start', { windowTitle: '乙', durationSec: 2, at: 3 });
    for (let i = 0; i < 60 && !broadcasts.some((b) => b.state.status === 'done'); i++) await sleep(150);
    const done = broadcasts.find((b) => b.state.status === 'done').state;
    assert.equal(done.clipId, 'clip1');
    assert.equal(await probeDurationSeconds(done.outputPath), 2);
    assert.equal(done.durationSec, 2);
    assert.deepEqual(adds.map((a) => a.at), [3]);
    assert.ok(broadcasts.some((b) => b.state.status === 'finishing'));
  });

  test('CLI 式录制（不带 autoImport）与 import:false 都不进时间线；目标窗口关闭自动收尾', async () => {
    adds.length = 0;
    const target = clock('要关掉的钟', '200x160+100+350');
    await sleep(700);
    await rec.startRecording({ windowTitle: '要关掉', outputPath: path.join(tmp, "it's out.mp4") });
    await sleep(800);
    target.kill();
    const state = await rec.waitForRecording();
    assert.equal(state.status, 'done', state.error);
    await post('stop', { import: false });
    await post('start', { screen: true, import: false });
    await sleep(500);
    const res = await post('stop', {});
    assert.equal(res.data.state.status, 'done', res.data.state.error);
    assert.equal(res.data.clipId, undefined);
    assert.equal(adds.length, 0);
  });
});
