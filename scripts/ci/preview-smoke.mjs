// 预览检验：从片段前面开始连续播放，切入片段后画面只能往前走，不能无操作回跳，并且跟得上时钟。
//   node scripts/ci/preview-smoke.mjs [轮数]     需要先 npm run build:all；浏览器用本机的 Edge / Chrome
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { closeBrowser, openPage } from '../../server/browser.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const ffmpeg = createRequire(path.join(root, 'package.json'))('@ffmpeg-installer/ffmpeg').path;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-preview-'));
const rounds = Number(process.argv[2] || 2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`${ok ? '通过' : '失败'}  ${text}`);
};

const page = await openPage();
// 开源版 Chromium 放不了 H.264，换成 WebM
const h264 = await page.evaluate(`document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"') !== ''`);
const file = h264 ? 'src.mp4' : 'src.webm';
execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=30:d=8', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=8',
  ...(h264 ? ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac'] : ['-c:v', 'libvpx', '-b:v', '1M', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus']),
  '-g', '60', path.join(dir, file)]);

// 从头开始、裁掉开头、紧挨着上一段：三种切入方式
const clips = [
  { id: 'c1', assetId: 'src', start: 0.8, duration: 2.6, trimStart: 0 },
  { id: 'c2', assetId: 'src', start: 3.8, duration: 2.4, trimStart: 1.5 },
  { id: 'c3', assetId: 'src', start: 6.2, duration: 2.4, trimStart: 0 },
];
const project = path.join(dir, 'project.json');
fs.writeFileSync(project, JSON.stringify({
  version: '1.0',
  meta: { title: 'preview', width: 640, height: 360, fps: 30, background: '#000000' },
  assets: { src: { type: 'video', src: file } },
  annotations: [],
  tracks: [{ id: 'v1', type: 'video', name: '视频', clips }],
}));

const server = spawn(process.execPath, [path.join(root, 'dist-server', 'index.mjs'), '--port', '0', '--project', project], {
  env: { ...process.env, JSONCUT_DATA_DIR: path.join(dir, 'data'), JSONCUT_NO_WINDOW: '1' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
try {
  const url = await new Promise((resolve, reject) => {
    let out = '';
    server.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/JSONCUT_READY (\S+)/);
      if (m) resolve(m[1]);
    });
    server.on('exit', () => reject(new Error(`服务没起来：${out}`)));
  });
  await page.setViewport({ width: 1280, height: 800 });
  // 只看开播之后：seeking 就是预览自己在重新定位
  await page.addInitScript(`(() => {
    // 每轮都从头放：不要恢复上一轮停下的播放头
    localStorage.removeItem('jsoncut.view');
    const runs = (window.__runs = []);
    const live = new Map();
    document.addEventListener('play', (e) => {
      const el = e.target;
      if (!(el instanceof HTMLVideoElement)) return;
      const run = { at: performance.now(), seeks: [], frames: [], dropped: el.getVideoPlaybackQuality().droppedVideoFrames };
      runs.push(run);
      live.set(el, run);
      const step = (now, meta) => {
        if (live.get(el) !== run) return;
        run.frames.push([Math.round(meta.expectedDisplayTime - run.at), +meta.mediaTime.toFixed(3)]);
        el.requestVideoFrameCallback(step);
      };
      el.requestVideoFrameCallback(step);
    }, true);
    document.addEventListener('seeking', (e) => live.get(e.target)?.seeks.push([Math.round(performance.now() - live.get(e.target).at), +e.target.currentTime.toFixed(3)]), true);
    document.addEventListener('pause', (e) => {
      const run = live.get(e.target);
      if (run) run.dropped = e.target.getVideoPlaybackQuality().droppedVideoFrames - run.dropped;
      live.delete(e.target);
    }, true);
  })()`);
  const key = async (k, code, vk) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk });
  };
  const runs = [];
  for (let i = 0; i <= rounds; i++) {
    await page.goto(url);
    await sleep(2000);
    // 最后一轮故意让每段晚 90 毫秒才开播：要靠微调倍速追上，不许重新定位
    if (i === rounds) await page.evaluate(`{ const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { return new Promise((r) => setTimeout(r, 90)).then(() => play.call(this)); }; }`);
    await key(' ', 'Space', 32);
    await sleep(9000);
    runs.push(...(await page.evaluate('window.__runs')));
  }
  check(runs.length === (rounds + 1) * clips.length, `播放了 ${runs.length} 段（${file}）`);
  runs.forEach((r, i) => {
    const clip = clips[i % clips.length];
    const late = i >= rounds * clips.length;
    const back = r.frames.filter((f, k) => k && f[1] < r.frames[k - 1][1] - 0.001);
    // 切入那一刻时钟在 clip.start，之后每毫秒走一毫秒；画面晚于时钟为正
    const lag = r.frames.map(([ms, t]) => Math.round(ms - (t - clip.trimStart) * 1000) + (late ? 90 : 0));
    const settled = lag.filter((_, k) => r.frames[k][0] > 1700);
    const worst = settled.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
    check(r.seeks.length === 0 && back.length === 0 && Math.abs(worst) < 45,
      `${late ? '开播慢 90 毫秒' : `第 ${Math.floor(i / clips.length) + 1} 轮`} ${clip.id}：重新定位 ${r.seeks.length} 次${r.seeks.length ? ` ${JSON.stringify(r.seeks)}` : ''}，回跳 ${back.length} 次，丢帧 ${r.dropped}，画面比时钟晚：开头 ${lag.slice(0, 4).join('、')}，1.7 秒后最多 ${worst} 毫秒`);
  });
  if (page.errors.length) check(false, `页面报错：${page.errors.slice(0, 3).join('；')}`);
} finally {
  server.kill();
  await closeBrowser();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
