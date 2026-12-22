// 在桌面窗口里用真实鼠标走一遍「录屏 → 选窗口 → 开始」，确认开录后被录的窗口能收到点击。
// 用法：node scripts/ci/record-focus-smoke.mjs（仅 Windows，需先编译 app/*.exe）
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-focus-'));
const probe = path.join(tmp, 'WindowProbe.exe');
const TITLE = 'jsoncutgameprobe';
const PORT = 9377;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (...args) => execFileSync(probe, args.map(String), { encoding: 'utf8' }).trim();

execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
  '/nologo', '/codepage:65001', '/target:exe', '/platform:x64', `/out:${probe}`,
  '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', path.join(root, 'scripts', 'ci', 'WindowProbe.cs'),
], { stdio: 'inherit' });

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

const project = path.join(tmp, 'demo');
fs.cpSync(path.join(root, 'demo'), project, { recursive: true });
const env = {
  ...process.env,
  JSONCUT_DATA_DIR: path.join(tmp, 'data'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
};
delete env.JSONCUT_NO_WINDOW;
const log = path.join(tmp, 'game.log');
fs.writeFileSync(log, '');
const game = spawn(probe, ['window', TITLE, log], { stdio: 'ignore' });
await sleep(1500);
const app = spawn(path.join(root, 'app', 'JsonCut.exe'), [path.join(project, 'project.json')], { env, stdio: 'ignore' });
let failed = 0;

try {
  const page = await until('桌面窗口里的页面', async () => {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    return list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'));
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
  for (const [i, prep] of ['普通窗口', '普通窗口', '开录前已最小化'].entries()) {
    const round = `第 ${i + 1} 次（${prep}）`;
    const list = (await (await fetch(`${base}/api/record/windows`)).json()).windows;
    const target = list.find((w) => w.title === TITLE);
    if (prep.includes('最小化')) run('minimize', target.id);
    await clickPage('录屏按钮', `(b) => b.textContent.trim() === '录屏'`);
    await clickPage('窗口卡片', `(b) => b.title === ${JSON.stringify(TITLE)}`);
    const watcher = spawn(probe, ['watch', '9000'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let seen = '';
    watcher.stdout.on('data', (c) => (seen += c));
    const watched = new Promise((r) => watcher.on('close', r));
    await clickPage('开始录制', `(b) => b.textContent.includes('开始录制')`);
    await until('录制开始', async () => (await state()).status === 'recording');
    await sleep(2000);
    const before = fs.readFileSync(log, 'utf8').length;
    const fg = run('fg');
    run('click', 420, 300);
    await sleep(700);
    const downs = fs.readFileSync(log, 'utf8').slice(before).match(/down \w+/g) ?? [];
    await watched;
    const ok = fg.split('|')[0] === target.id && downs[0] === 'down foreground';
    if (!ok) failed++;
    console.log(`${ok ? '通过' : '失败'} ${round}：开录 2 秒后前台是 ${fg}；第一次点击收到 ${JSON.stringify(downs)}`);
    console.log(`  前台变化：\n${seen.trim().replace(/^/gm, '    ')}`);
    await fetch(`${base}/api/record/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await until('录制结束', async () => !/recording|finishing/.test((await state()).status));
    await sleep(3500);
  }
  console.log(`被录窗口的事件：\n${fs.readFileSync(log, 'utf8').trim().replace(/^/gm, '    ')}`);
  ws.close();
} finally {
  app.kill();
  game.kill();
  await sleep(1000);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
