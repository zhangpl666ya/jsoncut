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

// ---------------- 悬浮球、暂停、声音 ----------------
function cli(...args) {
  const r = spawnSync(process.execPath, [path.join(root, 'bin', 'jsoncut.mjs'), ...args, '--json'], { cwd: tmp, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`jsoncut ${args.join(' ')}：${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
}
const status = () => cli('record', 'status').state;
const near = (a, b, d) => Math.abs(a - b) <= d;
const decode = (args) => spawnSync(ffmpeg, ['-v', 'error', ...args, '-'], { maxBuffer: 1 << 28 }).stdout;

/** 闪白出现的时刻（秒）；取的是测试窗口左下角的一小块 */
function flashes(file, crop) {
  const luma = decode(['-i', file, '-vf', `crop=${crop},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'gray']);
  return [...luma].flatMap((v, i) => (v > 180 && i > 0 && luma[i - 1] <= 180 ? [i / 30] : []));
}
/** 响声开始的时刻（秒） */
function beeps(file) {
  const pcm = decode(['-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le']);
  const step = 240;
  const loud = [];
  for (let i = 0; i + step * 2 <= pcm.length; i += step * 2) {
    let peak = 0;
    for (let k = 0; k < step; k++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i + k * 2)));
    loud.push(peak > 1500);
  }
  return loud.flatMap((v, i) => (v && !loud.slice(Math.max(0, i - 60), i).includes(true) ? [(i * step) / 48000] : []));
}
const audioInfo = (file) => spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr.match(/Audio: .*/)?.[0] ?? '';

/** 成片第 0 秒对应的本机时刻；暂停过的话，暂停前后各取一次 */
const zeroTime = () => {
  const st = status();
  return Date.now() - st.elapsedSec * 1000;
};
/** 测试窗口量到的：每次闪白的本机时刻，和之后多少毫秒系统给出了声音（按声卡时间戳） */
const realBeeps = () =>
  [...fs.readFileSync(log, 'utf8').matchAll(/^(\d+):(\d+):(\d+)\.(\d+) beep (\d+) 时间戳 (\d+) 读到 (\d+)/gm)].map(([, h, m, s, ms, , stamp, read]) => ({
    at: new Date().setHours(+h, +m, +s, +ms) - read,
    delay: Number(stamp),
  }));

/** 录像里每次闪白到响声的间隔，要和现场量到的一致，暂停前后都是 */
function checkSync(name, file, crop, expectAudio, pausedAt, zeros) {
  if (!expectAudio) return check(audioInfo(file) === '', `${name}：没有播放设备时成片不带空音轨`);
  // 离开头和暂停点太近的可能被截掉一半，不算
  const f = flashes(file, crop).filter((t) => t > 0.4 && Math.abs(t - pausedAt) > 0.5);
  const b = beeps(file);
  const gaps = f.map((t) => b.map((x) => x - t).sort((p, q) => Math.abs(p) - Math.abs(q))[0] ?? 9).map((v) => Math.round(v * 1000));
  const real = realBeeps();
  const truth = f.map((t) => {
    const wall = zeros[t < pausedAt ? 0 : 1] + t * 1000;
    return real.reduce((a, r) => (Math.abs(r.at - wall) < Math.abs(a.at - wall) ? r : a), { at: 0, delay: NaN }).delay;
  });
  const error = gaps.map((g, i) => g - truth[i]);
  // 画面按 30 帧采样，闪白本身就可能晚记 0–33 毫秒
  check(f.some((t) => t < pausedAt) && f.some((t) => t > pausedAt) && error.every((e) => e > -75 && e < 45),
    `${name}：${audioInfo(file).slice(0, 60)}；第 ${f.map((t) => t.toFixed(1)).join('、')} 秒闪白，录像里声音晚 ${gaps.join('、')} 毫秒，现场实际晚 ${truth.join('、')}，误差 ${error.join('、')}（在 ${pausedAt} 秒处暂停过）`);
}

async function controls() {
  const exe = path.join(root, 'app', 'JsonCutRec.exe');
  const ballPng = path.join(samples, 'ball.png');
  run('ballshot', exe, ballPng);
  console.log(`悬浮球样子（PNG base64）：\nBALLPNG ${fs.readFileSync(ballPng).toString('base64')}`);

  await startGame('beep');
  // ---- 整屏：全程用悬浮球操作
  const screen = path.join(samples, 'record-screen.mp4');
  const first = cli('record', '--screen', '--no-import', '-o', screen).state;
  const hasAudio = Boolean(first.audio);
  console.log(`声音：${first.audio ?? '无'}；提示：${first.note ?? '无'}`);
  if (!hasAudio) check(/没有播放设备/.test(first.note ?? ''), '没有声卡时照常录画面，并说明原因');
  const ball = async () => {
    const [x, y, w] = (await until('悬浮球', () => run('find', BALL))).split(' ').map(Number);
    const scale = w / 420;
    return { x: Math.round(x + w / 2), y: Math.round(y + 36 * scale), stop: Math.round(50 * scale) };
  };
  let b = await ball();
  run('click', 420, 520);
  run('drag', b.x, b.y, 700, 480);
  await sleep(300);
  b = await ball();
  check(near(b.x, 700, 3) && near(b.y, 480, 3) && !status().paused, `悬浮球可拖动（现在在 ${b.x},${b.y}），拖动不会误触暂停`);
  await sleep(3000);
  const zeros = [zeroTime()];

  run('click', b.x, b.y);
  const p1 = await until('点悬浮球后暂停', () => (status().paused ? status() : null), 5000);
  const fg = run('fg');
  check(fg.includes(TITLE), `点悬浮球不抢焦点：前台仍是 ${fg.split('|')[3]}`);
  await sleep(2500);
  const p2 = status();
  check(p2.paused && near(p1.elapsedSec, p2.elapsedSec, 0.05), `暂停 2.5 秒，计时停在 ${p1.elapsedSec} → ${p2.elapsedSec}`);
  const before = fs.readFileSync(log, 'utf8').length;
  run('click', 420, 520);
  await sleep(300);
  check(downs(before)[0] === 'down foreground', '悬浮球外的点击照常交给被录窗口');
  run('click', b.x, b.y);
  await until('再点一下继续', () => status().paused === false, 5000);
  await sleep(4500);
  zeros.push(zeroTime());
  run('move', b.x, b.y);
  await sleep(300);
  // 停止键出现在哪边取决于离屏幕右边够不够远；这里够远，在右边
  run('click', b.x + b.stop, b.y);
  const end = await until('点停止键结束', () => (status().status === 'done' ? status() : null), 30000);
  check(end.durationSec < 13 && end.durationSec > 6.5, `停止键结束录制；成片 ${end.durationSec} 秒，不含暂停`);
  check(run('find', BALL) === '', '录完悬浮球消失');
  const at = Math.max(0, end.durationSec - 0.8);
  const px = decode(['-ss', String(at), '-i', screen, '-frames:v', '1', '-vf', `crop=2:2:${b.x - 18}:${b.y - 8},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24']);
  check(px[0] > 200 || (near(px[0], 20, 16) && near(px[1], 60, 16) && near(px[2], 160, 16)), `悬浮球没有录进画面（球的位置录到的颜色是 ${[...px]}）`);
  checkSync('整屏', screen, '60:60:100:540', hasAudio, p1.elapsedSec, zeros);

  // ---- 窗口 + 麦克风：全程用热键操作
  const win = path.join(samples, 'record-window.mp4');
  const second = cli('record', '--window', TITLE, '--mic', '--no-import', '-o', win).state;
  console.log(`声音：${second.audio ?? '无'}；提示：${second.note ?? '无'}；焦点：${second.focus}`);
  if (hasAudio) check(second.audio === 'system+mic', '系统声音和麦克风同时录');
  await sleep(4200);
  const zeros2 = [zeroTime()];
  run('hotkey', 0x79);
  const held = await until('热键暂停', () => (status().paused ? status() : null), 5000);
  await sleep(2000);
  run('hotkey', 0x79);
  await until('热键继续', () => status().paused === false, 5000);
  await sleep(4200);
  zeros2.push(zeroTime());
  run('hotkey', 0x78);
  const done = await until('热键停止', () => (status().status === 'done' ? status() : null), 30000);
  check(done.durationSec > 7 && done.durationSec < 12, `热键暂停、继续、停止；成片 ${done.durationSec} 秒`);
  checkSync('窗口', win, '60:60:40:480', Boolean(second.audio), held.elapsedSec, zeros2);

  console.log(`现场：\n${(fs.readFileSync(log, 'utf8').match(/.* beep .*/g) ?? []).join('\n').replace(/^/gm, '        ')}`);
  for (const [name, file] of [['SCREEN', screen], ['WINDOW', win]]) {
    const jpg = decode(['-ss', '1.2', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-f', 'mjpeg', '-q:v', '8']);
    console.log(`${name}JPG ${jpg.toString('base64')}`);
  }
}

const mode = process.argv[2];
try {
  execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
    '/nologo', '/codepage:65001', '/target:exe', '/platform:x64', `/out:${probe}`,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', path.join(root, 'scripts', 'ci', 'WindowProbe.cs'),
  ], { stdio: 'inherit' });
  if (mode === 'focus') await focus();
  else if (mode === 'controls') await controls();
  else throw new Error('用法：record-win-smoke.mjs focus|controls');
} catch (err) {
  failed++;
  console.error(err);
} finally {
  for (const c of children) c.kill();
  await sleep(1000);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
