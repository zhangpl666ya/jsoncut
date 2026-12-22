// 真 Windows 上的录屏检验，需先编译 app/*.exe。
//   node scripts/ci/record-win-smoke.mjs focus      在桌面窗口里用真实鼠标开录，被录窗口要能立刻收到点击
//   node scripts/ci/record-win-smoke.mjs controls   悬浮球、暂停、声音与音画同步
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const ffmpeg = createRequire(path.join(root, 'package.json'))('@ffmpeg-installer/ffmpeg').path;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-rec-'));
const samples = path.join(root, 'samples');
fs.mkdirSync(samples, { recursive: true });
const probe = path.join(tmp, 'WindowProbe.exe');
const log = path.join(tmp, 'game.log');
const TITLE = 'jsoncutgameprobe';
const BALL = 'JsonCut 录制悬浮球';
const PORT = 9377;
const env = { ...process.env, JSONCUT_DATA_DIR: path.join(tmp, 'data') };
delete env.JSONCUT_NO_WINDOW;
const children = [];
let failed = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (...args) => execFileSync(probe, args.map(String), { encoding: 'utf8' }).trim();
const downs = (from = 0) => fs.readFileSync(log, 'utf8').slice(from).match(/down \w+/g) ?? [];

function check(ok, text) {
  if (!ok) failed++;
  console.log(`${ok ? '通过' : '失败'}  ${text}`);
}
async function until(what, fn, ms = 40000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await sleep(100);
  }
  throw new Error(`等不到：${what}${last ? `（${last.message}）` : ''}`);
}
function start(file, args, opts = {}) {
  const child = spawn(file, args, { stdio: 'ignore', env, ...opts });
  children.push(child);
  return child;
}
/** 测试窗口冒充游戏：不停重画，记录每次点击和前后台变化 */
async function startGame(...extra) {
  fs.writeFileSync(log, '');
  start(probe, ['window', TITLE, log, ...extra]);
  await sleep(1500);
}

// ---------------- 开录后的焦点 ----------------
async function focus() {
  if (process.env.CI) {
    // 管理员身份运行时 WebView2 不认环境变量，只认系统策略
    execFileSync('reg', ['add', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments', '/v', 'JsonCut.exe', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${PORT}`, '/f'], { stdio: 'ignore' });
  }
  const project = path.join(tmp, 'demo');
  fs.cpSync(path.join(root, 'demo'), project, { recursive: true });
  await startGame();
  const app = start(path.join(root, 'app', 'JsonCut.exe'), [path.join(project, 'project.json')], {
    env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  });
  const page = await until('桌面窗口里的页面', async () => {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    return list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'));
  }).catch((err) => {
    console.log(spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | ? { $_.Name -match 'JsonCut|node|msedgewebview2' } | % { $_.Name + ' ' + $_.CommandLine }"], { encoding: 'utf8' }).stdout.slice(0, 4000));
    throw err;
  });
  const base = new URL(page.url).origin;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  const waiting = new Map();
  let seq = 0;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
  };
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, (m) => (m.result?.exceptionDetails ? reject(new Error(m.result.exceptionDetails.text)) : resolve(m.result?.result?.value)));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
  const state = async () => (await fetch(`${base}/api/record/state`)).json();
  /** 用系统鼠标点页面里的按钮，和真人操作走同一条路 */
  async function clickPage(what, finder) {
    const at = await until(what, () =>
      evaluate(`(() => { const e = [...document.querySelectorAll('button')].filter((b) => !b.disabled).find(${finder}); if (!e) return null;
        e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const d = devicePixelRatio;
        return r.width ? [(r.left + r.width / 2) * d, (r.top + r.height / 2) * d] : null; })()`)
    );
    const [x, y] = run('webview', app.pid).split(/\r?\n/)[0].split(' ').map(Number);
    run('click', Math.round(x + at[0]), Math.round(y + at[1]));
    await sleep(300);
  }

  await sleep(2500);
  for (const [i, minimized] of [false, false, true, false].entries()) {
    const { windows } = await (await fetch(`${base}/api/record/windows`)).json();
    const target = windows.find((w) => w.title === TITLE);
    if (minimized) run('minimize', target.id);
    await clickPage('录屏按钮', `(b) => b.textContent.trim() === '录屏'`);
    await clickPage('窗口卡片', `(b) => b.title === ${JSON.stringify(TITLE)}`);
    const watcher = start(probe, ['watch', '8000'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let seen = '';
    watcher.stdout.on('data', (c) => (seen += c));
    const watched = new Promise((r) => watcher.on('close', r));
    await clickPage('开始录制', `(b) => b.textContent.includes('开始录制')`);
    await until('录制开始', async () => (await state()).status === 'recording');
    await sleep(1500);
    const from = fs.readFileSync(log, 'utf8').length;
    const fg = run('fg');
    run('click', 420, 300);
    await sleep(600);
    const got = downs(from);
    await watched;
    check(
      fg.split('|')[0] === target.id && got[0] === 'down foreground',
      `第 ${i + 1} 次开录${minimized ? '（窗口原本最小化）' : ''}：前台是 ${fg}，第一次点击 → ${got[0] ?? '没收到'}`
    );
    console.log(seen.trim().replace(/^/gm, '        '));
    await fetch(`${base}/api/record/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await until('录制结束', async () => !/recording|finishing/.test((await state()).status));
    await sleep(3000);
  }
  console.log(`被录窗口的事件：\n${fs.readFileSync(log, 'utf8').trim().replace(/^/gm, '        ')}`);
  ws.close();
}

const mode = process.argv[2];
try {
  execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
    '/nologo', '/codepage:65001', '/target:exe', '/platform:x64', `/out:${probe}`,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', path.join(root, 'scripts', 'ci', 'WindowProbe.cs'),
  ], { stdio: 'inherit' });
  if (mode === 'focus') await focus();
  else throw new Error('用法：record-win-smoke.mjs focus');
} catch (err) {
  failed++;
  console.error(err);
} finally {
  for (const c of children) c.kill();
  await sleep(1000);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
