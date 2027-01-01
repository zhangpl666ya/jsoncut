import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cancelRough, defaultOutput, readRoughState, roughArgs } from '../server/rough.ts';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'index.ts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-rough-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const env: NodeJS.ProcessEnv = { ...process.env, JSONCUT_NO_WINDOW: '1', JSONCUT_DATA_DIR: path.join(root, 'data') };
delete env.JSONCUT_ROUGH_PYTHON;

function cli(...args: string[]) {
  const res = spawnSync(process.execPath, ['--experimental-strip-types', CLI, 'rough', ...args, '--json'], { cwd: root, env, encoding: 'utf-8' });
  return { code: res.status, ...JSON.parse(res.stdout) };
}

/** 造一个引擎留下的状态 */
function place(name: string, state: Record<string, unknown>): string {
  const out = path.join(root, name);
  fs.mkdirSync(path.join(out, '.nightcut', 'answers'), { recursive: true });
  const now = Date.now() / 1000;
  const full = { run: 'r', status: 'running', pid: process.pid, beat: now, started: now - 60, stages: [], detail: '', message: '', ...state };
  fs.writeFileSync(path.join(out, '.nightcut', 'run.json'), JSON.stringify(full));
  return out;
}

const DEAD_PID = 2 ** 30;

test('没装组件时说清下一步，不偷偷下载', () => {
  fs.mkdirSync(path.join(root, '素材'), { recursive: true });
  const res = cli('素材', '--ai', 'off');
  assert.equal(res.code, 1);
  assert.match(res.hint, /rough setup/);
  assert.ok(!fs.existsSync(path.join(root, 'data', 'rough', 'venv')));
});

test('参数写错在启动引擎前就报', () => {
  assert.match(cli('没有这个文件夹').error, /不存在/);
  assert.match(cli('素材', '--ai', 'cloude').hint, /claude/);
  assert.match(cli('素材', '--story', '打错的路径.txt').error, /不存在/);
  assert.match(cli('素材', '--ai', 'off', '--story', '去了海边').error, /需要 AI/);
  assert.match(cli('status', '素材').error, /没有粗剪/);
});

test('退出码和下一步跟着状态走', () => {
  const waiting = place('等回答', { status: 'waiting' });
  const request = path.join(waiting, '.nightcut', 'answers', 'tag-1.request.md');
  fs.writeFileSync(request, '问题');
  const res = cli('status', waiting);
  assert.equal(res.code, 3);
  assert.equal(res.ok, false);
  assert.deepEqual(res.questions, [{ request, answer: request.replace('.request.md', '.json') }]);
  assert.match(res.next, /answer/);

  assert.equal(cli('status', place('做完', { status: 'done', project: 'p.json', report: 'r.md' })).code, 0);
  const failed = cli('status', place('失败', { status: 'failed', message: '磁盘满了' }));
  assert.deepEqual([failed.code, failed.message], [1, '磁盘满了']);
  assert.equal(cli('status', place('取消', { status: 'cancelled' })).code, 130);
});

test('心跳停了而且进程不在才算中断', () => {
  const old = Date.now() / 1000 - 60;
  assert.equal(readRoughState(place('活着', { beat: old }))?.status, 'running');
  assert.equal(readRoughState(place('没了', { beat: old, pid: DEAD_PID }))?.status, 'interrupted');
  assert.equal(readRoughState(place('刚没', { pid: DEAD_PID }))?.status, 'running');
  assert.equal(readRoughState(path.join(root, '没跑过')), null);
});

test('取消是留一个文件，等引擎自己停', async () => {
  const out = place('要取消', {});
  const flag = path.join(out, '.nightcut', 'cancel');
  const engine = setInterval(() => {
    if (fs.existsSync(flag)) place('要取消', { status: 'cancelled' });
  }, 20);
  const state = await cancelRough(out);
  clearInterval(engine);
  assert.equal(state.status, 'cancelled');
});

test('给引擎的参数', () => {
  const base = { folder: 'f', output: 'o', ai: 'files' as const, captionCheck: true, preview: true };
  const args = roughArgs({ ...base, story: '- 先去海边', names: '林小满', lightModel: 'a', strongModel: 'b' });
  assert.ok(args.includes('--recap=- 先去海边'));
  assert.ok(args.includes('--names=林小满'));
  assert.ok(args.includes('--keep'));
  assert.deepEqual(args.slice(args.indexOf('--tagger')), ['--tagger', 'files', '--planner', 'files', '--tag-model', 'a', '--plan-model', 'b']);
  const off = roughArgs({ ...base, ai: 'off', preview: false });
  assert.ok(off.includes('--no-caption-check') && off.includes('--no-render') && !off.includes('--tagger'));
  assert.ok(roughArgs({ ...base, minutes: 2 }).includes('--minutes'));
  assert.equal(path.basename(defaultOutput(path.join(root, '素材'))), '素材-粗剪');
});
