import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findBrowser } from '../server/browser.ts';
import { getFfmpegPath } from '../server/ffmpeg.ts';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'index.ts');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-cli-'));
const work = path.join(root, 'work');
const other = path.join(root, 'other');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  JSONCUT_NO_WINDOW: '1',
  JSONCUT_DATA_DIR: path.join(root, 'data'),
  HOME: path.join(root, 'home'),
  USERPROFILE: path.join(root, 'home'),
};
delete env.JSONCUT_PROJECT;
const project = path.join(work, 'clip.jsoncut.json');

function cli(args: string[], cwd = work) {
  const res = spawnSync(process.execPath, ['--experimental-strip-types', CLI, ...args], {
    cwd,
    env,
    encoding: 'utf-8',
    timeout: 30_000,
  });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

function ok(args: string[], cwd = work) {
  const res = cli(args, cwd);
  assert.equal(res.code, 0, `jsoncut ${args.join(' ')}\n${res.err}${res.out}`);
  return res.out;
}

const json = (args: string[], cwd = work) => JSON.parse(cli([...args, '--json'], cwd).out);
const read = (file = project) => JSON.parse(fs.readFileSync(file, 'utf-8'));
const clips = (type: string) => read().tracks.filter((t: any) => t.type === type).flatMap((t: any) => t.clips);

function ffmpeg(args: string[]) {
  const res = spawnSync(getFfmpegPath(), ['-v', 'error', '-y', ...args]);
  assert.equal(res.status, 0, String(res.stderr));
}

function stopServer() {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(env.JSONCUT_DATA_DIR!, 'server.json'), 'utf-8'));
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(info.pid)]);
    else process.kill(info.pid);
  } catch {
    // 没起过服务
  }
  fs.rmSync(path.join(env.JSONCUT_DATA_DIR!, 'server.json'), { force: true });
}

before(() => {
  for (const dir of [work, other, env.HOME!]) fs.mkdirSync(dir, { recursive: true });
  // Windows 按 USERPROFILE 找这两个目录，不存在时 Edge 会卡在启动
  for (const sub of ['Local', 'Roaming']) fs.mkdirSync(path.join(env.HOME!, 'AppData', sub), { recursive: true });
  ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=25:d=2',
    '-f', 'lavfi', '-i', 'anullsrc', '-shortest', '-pix_fmt', 'yuv420p', path.join(work, 'clip.mp4'),
  ]);
  ffmpeg(['-f', 'lavfi', '-i', 'anullsrc', '-t', '1', path.join(work, 'bgm.wav')]);
});

after(() => {
  stopServer();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('jsoncut 命令行', () => {
  test('帮助不超过 40 行，打错命令和选项给建议', () => {
    const help = ok([]);
    assert.ok(help.trimEnd().split('\n').length <= 40);
    assert.match(ok(['set', '--help']), /key=value/);
    assert.match(cli(['exprot']).err, /jsoncut export/);
    assert.match(cli(['add', '--volme', '1']).err, /--volume/);
    assert.equal(cli(['exprot']).code, 1);
  });

  test('没有工程时报错并给出下一步', () => {
    const res = json(['status'], other);
    assert.equal(res.ok, false);
    assert.match(res.hint, /jsoncut new/);
  });

  test('open 素材生成工程，取素材的真实画布', () => {
    const res = json(['open', 'clip.mp4', 'bgm.wav']);
    assert.equal(res.ok, true);
    assert.equal(res.project, project);
    assert.equal(res.window, 'none');
    const data = read();
    assert.deepEqual([data.meta.width, data.meta.height, data.meta.fps], [320, 180, 25]);
    assert.equal(clips('video').length, 1);
    assert.equal(clips('audio').length, 1);
  });

  test('set mask：补全大小、改单项、去掉', () => {
    const id = clips('video')[0].id;
    ok(['set', id, 'mask.type=rect', 'mask.radius=12', 'mask.invert=true', 'keyframes.maskX=0:0 1:50']);
    assert.deepEqual(clips('video')[0].mask, { x: 0, y: 0, width: 192, height: 108, type: 'rect', radius: 12, invert: true });
    ok(['set', id, 'mask.invert=null', 'mask.x=5']);
    assert.deepEqual(clips('video')[0].mask, { x: 5, y: 0, width: 192, height: 108, type: 'rect', radius: 12 });
    ok(['set', id, 'mask=null']);
    assert.equal(clips('video')[0].mask, undefined);
    assert.equal(clips('video')[0].keyframes, undefined);
  });

  test('再次 open 复用工程；素材变长后同步铺满全长的片段', () => {
    const data = read();
    data.meta.title = '手改过';
    fs.writeFileSync(project, JSON.stringify(data));
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=s=320x180:r=25:d=3', '-pix_fmt', 'yuv420p', path.join(work, 'clip.mp4')]);
    const res = json(['open', 'clip.mp4']);
    assert.equal(res.created, false);
    assert.equal(read().meta.title, '手改过');
    assert.ok(Math.abs(clips('video')[0].duration - 3) < 0.1);
  });

  test('text / set / split / rm / status', () => {
    const added = json(['text', '第一行', '--at', '0.5', '--for', '1.5', '--in', 'rise']);
    const id = added.clipIds[0];
    ok(['set', id, 'transform.y=-40', 'style.color=#ff0000', 'text=2024']);
    let clip = clips('text')[0];
    assert.equal(clip.text, '2024');
    assert.equal(clip.style.color, '#ff0000');
    assert.equal(clip.transform.y, -40);
    assert.equal(typeof clip.transform.x, 'number');
    ok(['set', id, 'style.color=null']);
    ok(['set', id, 'keyframes.scale=0:1 1.2:1.6:linear', 'keyframes.x=0:-50']);
    const animated = clips('text')[0];
    assert.deepEqual(animated.keyframes, { scale: [{ t: 0, v: 1 }, { t: 1.2, v: 1.6, ease: 'linear' }], x: [{ t: 0, v: -50 }] });
    ok(['set', id, 'keyframes.x=null']);
    assert.deepEqual(Object.keys(clips('text')[0].keyframes!), ['scale']);
    assert.match(cli(['set', id, 'keyframes.scale=0:big']).err, /缺少数字 t 或 v/);
    assert.match(cli(['set', id, 'mask.type=circle']).err, /只能加在视频和图片上/);
    ok(['set', id, 'keyframes=null']);
    assert.equal(clips('text')[0].keyframes, undefined);
    clip = clips('text')[0];
    assert.equal('color' in clip.style, false);

    assert.match(cli(['set', id, 'volum=1']).err, /volume/);
    assert.match(cli(['set', 'nope', 'volume=1']).err, /没有片段 nope/);
    assert.match(ok(['status']), /2024/);

    ok(['split', clips('video')[0].id, '1']);
    assert.equal(clips('video').length, 2);
    ok(['rm', clips('video')[0].id, '--ripple']);
    assert.equal(clips('video').length, 1);
    assert.equal(clips('video')[0].start, 0);
  });

  test('批注与字幕', () => {
    ok(['notes', 'add', '字太小', '--at', '1']);
    assert.match(ok(['notes']), /字太小/);
    ok(['notes', 'done', 'all']);
    assert.match(ok(['notes']), /没有未处理批注/);
    fs.writeFileSync(path.join(work, 'a.srt'), '1\n00:00:02,000 --> 00:00:02,800\n你好\n');
    ok(['subs', 'import', 'a.srt']);
    assert.match(ok(['subs', 'export']), /你好/);
  });

  test('batch：一次写入、引用新片段、失败和预演都不改工程', () => {
    const file = path.join(work, 'ops.json');
    const batch = (ops: unknown, ...flags: string[]) => {
      fs.writeFileSync(file, JSON.stringify(ops));
      return json(['batch', 'ops.json', ...flags]);
    };
    const before = fs.readFileSync(project, 'utf-8');
    const good = [
      { op: 'text', text: '批量一', at: 0, for: 1, as: '标题' },
      { op: 'set', id: '$标题', values: { 'transform.y': 60, text: '批量 $标题' } },
      { op: 'text', text: '临时', at: 1, duration: 1, as: 'tmp' },
      { op: 'split', id: '$tmp', at: 1.5, as: 'half' },
      { op: 'rm', ids: ['$half.2'] },
    ];

    assert.equal(batch(good, '--dry-run').dryRun, true);
    assert.equal(fs.readFileSync(project, 'utf-8'), before);

    const failed = batch([...good, { op: 'subs_export', output: 'never.srt' }, { op: 'rm', id: 'nope' }]);
    assert.equal(failed.ok, false);
    assert.equal(failed.failedOp, 7);
    assert.match(failed.error, /都没有写入/);
    assert.equal(fs.readFileSync(project, 'utf-8'), before);
    assert.equal(fs.existsSync(path.join(work, 'never.srt')), false);

    assert.match(batch([{ op: 'text', text: 'x', durations: 1 }]).hint, /duration/);
    assert.match(batch([{ op: 'txt' }]).hint, /text/);
    assert.match(batch([{ op: 'rm', id: '$没有' }]).hint, /"as"/);
    assert.equal(batch([]).ok, false);
    assert.equal(fs.readFileSync(project, 'utf-8'), before);

    const res = batch([...good, { op: 'subs_export', output: 'batch.srt' }]);
    assert.equal(res.ok, true, res.error);
    const mine = clips('text').filter((c: any) => c.id === res.results[0].clipIds[0]);
    assert.deepEqual([mine[0].text, mine[0].transform.y], ['批量 $标题', 60]);
    const temp = clips('text').filter((c: any) => c.text === '临时');
    assert.deepEqual(temp.map((c: any) => [c.start, c.duration]), [[1, 0.5]]);
    assert.match(fs.readFileSync(path.join(work, 'batch.srt'), 'utf-8'), /批量/);

    const piped = spawnSync(process.execPath, ['--experimental-strip-types', CLI, 'batch', '-'], {
      cwd: work, env, encoding: 'utf-8', input: JSON.stringify([{ op: 'rm', ids: [mine[0].id, temp[0].id] }]),
    });
    assert.equal(piped.status, 0, piped.stderr);
  });

  test('当前工程：--project、环境变量、正在运行的服务', () => {
    assert.equal(json(['status', '--project', project], other).project, project);
    env.JSONCUT_PROJECT = project;
    assert.equal(json(['status'], other).project, project);
    delete env.JSONCUT_PROJECT;
    // 前面的 open 起过服务，目录里没有工程时就用它开着的那个
    assert.equal(json(['status'], other).project, project);
  });

  test('new 与坏 JSON 的行列提示', () => {
    ok(['new', 'sub', '--size', '9:16'], other);
    const created = read(path.join(other, 'sub', 'project.json'));
    assert.deepEqual([created.meta.width, created.meta.height], [1080, 1920]);
    fs.writeFileSync(path.join(other, 'bad.json'), '{"meta":{},\n "tracks": [,]}');
    const res = json(['status', '--project', 'bad.json'], other);
    assert.equal(res.ok, false);
    assert.equal(res.line, 2);
    assert.equal(res.column, 13);
  });

  test('代码镜头：范本、单帧、加入时间线', { skip: !findBrowser() }, () => {
    const dir = path.join(other, 'scenes');
    ok(['new', dir, '--size', '320x180'], other);
    ok(['scene', 'new', 'intro'], dir);
    const single = json(['scene', 'frame', 'intro.html', '0.2'], dir);
    assert.equal(single.ok, true, single.error);
    assert.ok(fs.statSync(single.images[0]).size > 100);
    const sheet = json(['scene', 'frame', 'intro.html', '0,0.4'], dir);
    assert.deepEqual([sheet.times, sheet.images.length], [[0, 0.4], 1]);
    const added = json(['scene', 'add', 'intro.html', '--for', '0.4', '--props', '{"title":"嗨"}'], dir);
    assert.equal(added.ok, true, added.error);
    const data = read(path.join(dir, 'project.json'));
    assert.equal(data.assets[added.assetId].scene.src, './intro.html');
    assert.ok(fs.existsSync(path.join(dir, data.assets[added.assetId].src)));
    assert.match(cli(['scene', 'add', 'template:nope'], dir).err, /可用模板/);

    // 插到最前面，原来的镜头后移；删掉的镜头不再渲染
    const first = json(['scene', 'add', 'intro.html', '--for', '0.2', '--name', '片头', '--at', '0', '--insert'], dir);
    assert.equal(first.ok, true, first.error);
    const starts = () => Object.fromEntries(read(path.join(dir, 'project.json')).tracks[0].clips.map((c: any) => [c.id, c.start]));
    assert.deepEqual(starts(), { [first.clipId]: 0, [added.clipId]: 0.2 });
    ok(['set', first.clipId, 'duration=0.3', '--ripple'], dir);
    assert.deepEqual(starts(), { [first.clipId]: 0, [added.clipId]: 0.3 });
    ok(['rm', added.clipId], dir);
    assert.deepEqual(json(['scene', 'render'], dir).rendered, [first.assetId]);
    assert.match(cli(['scene', 'add', 'intro.html', '--insert'], dir).err, /--at/);

    // 横竖两个工程在同一目录，各渲各的
    ok(['reframe', '180x320', '-o', 'v.json'], dir);
    assert.deepEqual(json(['scene', 'render', '--project', 'v.json'], dir).rendered, [first.assetId]);
    assert.deepEqual(json(['scene', 'render'], dir).rendered, []);
  });

  test('setup 预演不落盘', () => {
    fs.mkdirSync(path.join(env.HOME!, '.codex'), { recursive: true });
    const out = ok(['setup', '--dry-run', '--mcp']);
    assert.match(out, /mcp_servers\.jsoncut/);
    assert.equal(fs.existsSync(path.join(env.HOME!, '.codex', 'AGENTS.md')), false);
  });

  test('check 与 frame', () => {
    assert.match(ok(['check']), /体检/);
    const res = json(['frame', '0.6']);
    assert.ok(fs.statSync(res.images[0]).size > 100);
  });

  test('export', () => {
    const res = json(['export', '-o', 'out.mp4', '--preset', 'draft']);
    assert.equal(res.ok, true, res.error);
    assert.ok(res.duration > 1);
  });
});

/** 按行收发 JSON-RPC */
function startMcp() {
  const child = spawn(process.execPath, ['--experimental-strip-types', CLI, 'mcp'], { cwd: other, env });
  const waiting = new Map<number, (msg: any) => void>();
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      // stdout 上出现任何非协议内容都会让客户端断开
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  return {
    child,
    request(method: string, params: object = {}): Promise<any> {
      const mine = ++id;
      const reply = new Promise((resolve) => waiting.set(mine, resolve));
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n');
      return reply;
    },
    notify(method: string) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
    },
  };
}

test('MCP：握手、列工具、调用与批量回滚', { timeout: 30_000 }, async () => {
  const mcp = startMcp();
  try {
    const init = await mcp.request('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    assert.equal(init.result.protocolVersion, '2024-11-05');
    assert.equal(init.result.serverInfo.name, 'jsoncut');
    mcp.notify('notifications/initialized');
    assert.deepEqual((await mcp.request('ping')).result, {});
    const { tools } = (await mcp.request('tools/list')).result;
    assert.ok(tools.length >= 8 && tools.length <= 12);

    const call = async (name: string, args: object) => (await mcp.request('tools/call', { name, arguments: args })).result;
    const status = await call('jsoncut_status', { project });
    assert.equal(status.isError, false);
    assert.match(status.content[0].text, /320x180/);

    const before = fs.readFileSync(project, 'utf-8');
    const bad = await call('jsoncut_edit', {
      project,
      ops: [{ op: 'text', text: '会被撤销' }, { op: 'rm', id: 'nope' }],
    });
    assert.equal(bad.isError, true);
    assert.equal(fs.readFileSync(project, 'utf-8'), before);

    const edited = await call('jsoncut_edit', { project, ops: [{ op: 'text', text: 'MCP 标题', at: 0 }] });
    assert.equal(edited.isError, false, edited.content[0].text);
    assert.match(fs.readFileSync(project, 'utf-8'), /MCP 标题/);

    const frame = await call('jsoncut_frame', { project, times: [0.5] });
    assert.equal(frame.content[1].type, 'image', frame.content[0].text);
    assert.equal((await mcp.request('nope')).error.code, -32601);
  } finally {
    const exited = new Promise((resolve) => mcp.child.once('exit', resolve));
    mcp.child.stdin.end();
    await exited;
  }
});
