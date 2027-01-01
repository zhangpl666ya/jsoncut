// 真 Windows 上的录屏检验，需先编译 app/*.exe。
//   node scripts/ci/record-win-smoke.mjs focus      在桌面窗口里用真实鼠标开录，被录窗口要能立刻收到点击
//   node scripts/ci/record-win-smoke.mjs controls   悬浮球（含麦克风开关）、暂停、声音与音画同步
//   node scripts/ci/record-win-smoke.mjs rate       录 60 fps 的运动画面，数一数成片里真正不同的画面有多少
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
/** 录像里的每一声：开始时刻（秒）、长度（毫秒）和中段能量（太短的没有）；停不到 30 毫秒算同一声 */
function sounds(file) {
  const pcm = decode(['-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le']);
  const out = [];
  let from = -1, last = 0;
  for (let i = 0; i <= pcm.length / 2; i++) {
    if (i < pcm.length / 2 && Math.abs(pcm.readInt16LE(i * 2)) > 1500) {
      if (from < 0) from = i;
      last = i;
    } else if (from >= 0 && (i - last > 1440 || i === pcm.length / 2)) {
      let power = 0;
      const a = from + 2880, b = from + 11520;    // 第 60–240 毫秒，两份声音都在响
      if (last > b) for (let k = a; k < b; k++) power += pcm.readInt16LE(k * 2) ** 2 / (b - a);
      out.push({ at: from / 48000, ms: (last - from) / 48, power });
      from = -1;
    }
  }
  return out;
}
/** 对照录音（WindowProbe 的 mictap）听到的每一声，时刻是本机毫秒 */
const heard = (text) => [...text.matchAll(/^(转换|原始) 响 ([\d.]+) ([\d.]+)/gm)].map(([, kind, at, ms]) => ({ kind, at: Number(at), ms: Number(ms) }));
/**
 * 收音期间比一声提示音短得多的碎片，是谁给的。zero：成片第 0 秒大约是本机哪一刻，误差要在 1 秒内；
 * 先用两边都有的提示音对准，再看对照录音在同一刻有没有响过。没响过的就是录屏器自己多出来的
 */
function blame(bits, long, tap, zero) {
  const ends = tap.filter((s) => s.kind === '转换' && s.ms > 100).map((s) => s.at + s.ms);
  const shifts = long.flatMap((s) => ends.map((e) => e - (s.at * 1000 + s.ms) - zero)).sort((a, b) => Math.abs(a) - Math.abs(b));
  if (!shifts.length || Math.abs(shifts[0]) > 1000) return null;
  return bits.map((s) => {
    const at = s.at * 1000 + zero + shifts[0];
    return { ...s, device: tap.some((h) => at + s.ms > h.at - 40 && at < h.at + h.ms + 40) };
  });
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
function checkSync(name, file, crop, expectAudio, pausedAt, zeros, before = Infinity, skip = [-9, -9]) {
  if (!expectAudio) return check(audioInfo(file) === '', `${name}：没有播放设备时成片不带空音轨`);
  // 离开头和暂停点太近的可能被截掉一半，不算
  const f = flashes(file, crop).filter((t) => t > 0.4 && t < before && (t < skip[0] - 0.8 || t > skip[1] + 0.8) && Math.abs(t - pausedAt) > 0.5);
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
    return { x: Math.round(x + w / 2), y: Math.round(y + 36 * scale), mic: Math.round(50 * scale), stop: Math.round(94 * scale) };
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

  // ---- 窗口：用热键暂停和停止，中途在悬浮球上开关麦克风
  const win = path.join(samples, 'record-window.mp4');
  const second = cli('record', '--window', TITLE, '--no-import', '-o', win).state;
  console.log(`声音：${second.audio ?? '无'}；提示：${second.note ?? '无'}；焦点：${second.focus}`);
  check(second.audio === first.audio && !second.mic, '开录时没选麦克风，就没有在收音');
  // 提示音每 2 秒一次：开麦克风前至少要完整录到一次，音画同步和「关着时」才有得比
  await sleep(2500);
  let micSpan = null, unplug = null, lateFrom = Infinity;
  const tapLog = path.join(tmp, 'mictap.log');
  if (hasAudio) {
    b = await ball();
    // 离屏幕右边不够远时，按键从左边出来
    const side = b.x + b.stop + 24 > Number(run('screen').split(' ')[0]) ? -1 : 1;
    const toggle = async (on) => {
      run('move', b.x, b.y);
      await sleep(200);
      run('click', b.x + side * b.mic, b.y);
      const st = await until(on ? '麦克风打开' : '麦克风关闭', () => (Boolean(status().mic) === on ? status() : null), 6000);
      run('move', 420, 300);
      return st;
    };
    const tap = start(probe, ['mictap', tapLog]);
    const on = await toggle(true);
    check(on.audio === 'system+mic' && !on.paused && run('fg').includes(TITLE), `录制中打开麦克风：${on.audio}，录制没停，前台仍是被录窗口`);
    await sleep(2600);
    micSpan = [on.elapsedSec];
    const off = await toggle(false);
    micSpan.push(off.elapsedSec);
    tap.kill();
    check(!off.mic && !off.paused, `再点一下停止收音（第 ${micSpan.join('–')} 秒收过）`);
    // 正在收音时设备没了：自动变回关闭；再点也打不开，不能显示成正在收音
    unplug = async () => {
      if (!process.env.CI) return;
      await toggle(true);
      const micId = run('mic', 'off');
      check(await until('自动停止收音', () => !status().mic, 6000).then(() => true, () => false), '收音时麦克风断开，自动变回关闭');
      run('move', b.x, b.y);
      await sleep(200);
      run('click', b.x + side * b.mic, b.y);
      await sleep(1200);
      const st = status();
      check(!st.mic && st.status === 'recording' && !st.paused, '麦克风断开后再点开关：不会假装在收音，录制照常');
      run('mic', 'on', micId);
      run('move', 420, 300);
    };
  }
  await sleep(1500);
  const zeros2 = [zeroTime()];
  run('hotkey', 0x79);
  const held = await until('热键暂停', () => (status().paused ? status() : null), 5000);
  await sleep(2000);
  run('hotkey', 0x79);
  await until('热键继续', () => status().paused === false, 5000);
  await sleep(4200);
  zeros2.push(zeroTime());
  if (unplug) {
    lateFrom = status().elapsedSec;
    await unplug().catch((err) => check(false, `麦克风断开的检验：${err.message}`));
  }
  run('hotkey', 0x78);
  const done = await until('热键停止', () => (status().status === 'done' ? status() : null), 30000);
  check(done.durationSec > 7 && done.durationSec < 90, `热键暂停、继续、停止；成片 ${done.durationSec} 秒`);
  checkSync('窗口', win, '60:60:40:480', Boolean(second.audio), held.elapsedSec, zeros2, lateFrom - 0.5, micSpan ?? undefined);
  if (micSpan) {
    // 虚拟声卡的麦克风收到的就是系统声音，晚到几毫秒到几十毫秒：开着时录到两份，能量约是一份的 2 倍。
    // 以从没开过麦克风的整屏录像为准，不看一声有多长：两份错开多少每次都不一样，少的时候看不出变长
    const all = sounds(win);
    const during = (s) => s.at > micSpan[0] - 0.1 && s.at < micSpan[1] + 0.6;
    const clean = (s) => s.at < micSpan[0] - 0.8 || (s.at > micSpan[1] + 0.8 && s.at < lateFrom - 0.8 && Math.abs(s.at - held.elapsedSec) > 0.8);
    const inside = all.filter((s) => s.ms > 100 && s.at > micSpan[0] + 0.2 && s.at < micSpan[1] - 0.8);
    const outside = all.filter((s) => s.ms > 100 && clean(s));
    const powers = sounds(screen).map((s) => s.power).filter(Boolean).sort((p, q) => p - q);
    const single = powers[powers.length >> 1];
    const times = (s) => s.power / single;
    const list = (v) => v.map((s) => `${times(s).toFixed(2)}（${Math.round(s.ms)} 毫秒）`).join('、') || '没有';
    check(inside.length > 0 && inside.every((s) => times(s) > 1.4), `开着麦克风时录进了麦克风：每声能量是没开时的 ${list(inside)} 倍`);
    check(outside.some((s) => s.at < micSpan[0]) && outside.some((s) => s.at > micSpan[1]) && outside.every((s) => times(s) > 0.8 && times(s) < 1.2),
      `关着麦克风时没有录进麦克风：每声能量是没开时的 ${list(outside)} 倍`);
    // 提示音之外的零碎声响。虚拟声卡自己会给出 1–2 毫秒的碎片，和录屏器造成的要分开
    const tapText = fs.existsSync(tapLog) ? fs.readFileSync(tapLog, 'utf8') : '';
    const bits = all.filter((s) => s.ms < 100 && during(s));
    const stray = all.filter((s) => s.ms < 100 && s.at > 0.4 && clean(s));     // 开头可能正好截到半声
    const say = (v) => v.map((s) => `${s.at.toFixed(3)} 秒（${s.ms.toFixed(1)} 毫秒${s.device ? '，声卡给的' : ''}）`).join('、') || '没有';
    const judged = blame(bits, inside, heard(tapText), zeros2[0]);
    check(stray.length === 0, `没开麦克风时没有杂音：${say(stray)}`);
    check(judged !== null && judged.every((s) => s.device), judged === null
      ? `收音时的杂音没法对照，对照录音里找不到提示音；录像里的碎片：${say(bits)}` : `收音时录屏器没有多出杂音：${say(judged)}`);
    console.log(`对照录音：\n${tapText.trim().replace(/^/gm, '        ')}`);
  }

  console.log(`现场：\n${(fs.readFileSync(log, 'utf8').match(/.* beep .*/g) ?? []).join('\n').replace(/^/gm, '        ')}`);
  for (const [name, file] of [['SCREEN', screen], ['WINDOW', win]]) {
    const jpg = decode(['-ss', '1.2', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-f', 'mjpeg', '-q:v', '8']);
    console.log(`${name}JPG ${jpg.toString('base64')}`);
  }
}

// ---------------- 实际帧率 ----------------
/** 读出每一帧左上角的编号，返回画面变化的情况 */
function countFrames(file) {
  const raw = decode(['-i', file, '-vf', 'crop=480:20:40:50,scale=12:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'gray']);
  const ids = [];
  for (let i = 0; i + 12 <= raw.length; i += 12) {
    let n = 0;
    for (let k = 0; k < 12; k++) if (raw[i + k] > 128) n |= 1 << k;
    for (let s = n >> 1; s; s >>= 1) n ^= s;
    ids.push(n);
  }
  let run = 1, longest = 1, fresh = 0;
  for (let i = 1; i < ids.length; i++) {
    run = ids[i] === ids[i - 1] ? run + 1 : 1;
    if (run === 1) fresh++;
    longest = Math.max(longest, run);
  }
  return { frames: ids.length, fresh, longest };
}

async function rate() {
  const exe = path.join(root, 'app', 'JsonCutRec.exe');
  console.log(`屏幕 ${run('screen')}`);
  for (const [w, h] of [[1920, 1080], [2560, 1600]]) {
    fs.writeFileSync(log, '');
    const title = `jsoncutmotion${w}`;
    const game = start(probe, ['motion', title, log, w, h]);
    await sleep(1500);
    for (const [engine, fps] of [['wgc', 30], ['printwindow', 30], ['wgc', 60]]) {
      const name = `rate-${w}-${engine}-${fps}`;
      const out = path.join(tmp, `${name}.mp4`), st = path.join(tmp, `${name}.json`);
      const r = spawnSync(exe, ['record', '--title', title, '--out', out, '--ffmpeg', ffmpeg, '--status-file', st, '--stop-file', path.join(tmp, 'never'),
        '--fps', String(fps), '--duration', '5', '--engine', engine], { encoding: 'utf8' });
      const s = JSON.parse(fs.readFileSync(st, 'utf8'));
      const label = `${w}×${h} ${engine} ${fps} fps`;
      if (r.status !== 0) {
        check(false, `${label}：${s.error}`);
        continue;
      }
      const c = countFrames(out);
      const text = `${label}：录到 ${s.width}×${s.height} ${s.engine}${s.engineNote ? `（${s.engineNote}）` : ''}，${c.frames} 帧里画面变化 ${c.fresh} 次（每秒 ${(c.fresh / 5).toFixed(1)}），最长连续 ${c.longest} 帧相同；补 ${s.repeatedFrames} 帧，抓图 ${s.grabMs} 毫秒，写入 ${s.writeMs} 毫秒，送帧延迟 ${s.lagMs} 毫秒`;
      // 成片总帧数必须正好是 5 秒
      if (c.frames !== fps * 5) check(false, `${label}：应有 ${fps * 5} 帧，实际 ${c.frames} 帧`);
      if (engine === 'wgc' && fps === 30) check(s.engine === 'wgc' && s.width === w && c.fresh >= c.frames * 0.9, text);
      else console.log(`参考  ${text}`);
    }
    console.log(`        测试画面自己每秒更新：${(fs.readFileSync(log, 'utf8').match(/\d+/g) ?? []).join(' ')}`);
    game.kill();
    await sleep(500);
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
  else if (mode === 'rate') await rate();
  else throw new Error('用法：record-win-smoke.mjs focus|controls|rate');
} catch (err) {
  failed++;
  console.error(err);
} finally {
  for (const c of children) c.kill();
  await sleep(1000);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
