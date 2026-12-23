import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { closeBrowser, findBrowser } from '../server/browser.ts';
import { getFfmpegPath, probeDurationSeconds } from '../server/ffmpeg.ts';
import { openSceneHost } from '../server/scene-host.ts';
import { readSceneErrors, renderScene, renderSceneFrame, renderSceneFrames } from '../server/scenes.ts';
import type { ProjectData, SceneRenderState } from '../src/types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = findBrowser() ? false : '没有可用的浏览器内核';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-scenes-'));
const meta = { title: 't', width: 320, height: 360, fps: 30, background: '#000' };

after(async () => {
  await closeBrowser();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function ffmpeg(args: string[]): Buffer {
  const res = spawnSync(getFfmpegPath(), ['-v', 'error', ...args], { maxBuffer: 1 << 28 });
  assert.equal(res.status, 0, String(res.stderr));
  return res.stdout;
}

const rawFrame = (file: string, n: number) =>
  ffmpeg(['-i', file, '-vf', `select=eq(n\\,${n})`, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
const allFrames = (file: string) => ffmpeg(['-i', file, '-f', 'framemd5', '-']).toString();

function assertColor(frame: Buffer, x: number, y: number, rgb: number[], label: string): void {
  const at = (y * meta.width + x) * 3;
  const got = [frame[at], frame[at + 1], frame[at + 2]];
  assert.ok(got.every((v, i) => Math.abs(v - rgb[i]) < 60), `${label}: (${x},${y}) 应为 ${rgb}，实际 ${got}`);
}

/** 色块左边缘应在 left 处（宽 40px） */
function assertBlock(frame: Buffer, left: number, row: number, rgb: number[], label: string): void {
  const y = row * 50 + 20;
  assertColor(frame, left + 4, y, rgb, label);
  assertColor(frame, left + 36, y, rgb, label);
  if (left >= 6) assertColor(frame, left - 5, y, [0, 0, 0], label);
  assertColor(frame, left + 45, y, [0, 0, 0], label);
}

const CLOCK_PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:#000;overflow:hidden}
div,video{position:absolute;left:0;width:40px;height:40px}
#css{top:0;background:#f00;animation:move 2s linear forwards}
#waapi{top:50px;background:#0f0}
#raf{top:100px;background:#00f}
#int{top:150px;background:#fff}
#late{top:200px;background:#ff0;display:none}
#late.on{display:block;animation:move 2s linear forwards}
#rnd{top:250px;background:#0ff}
video{top:300px;object-fit:fill}
@keyframes move{to{transform:translateX(200px)}}
</style>
<div id="css"></div><div id="waapi"></div><div id="raf"></div><div id="int"></div><div id="late"></div><div id="rnd"></div>
<video src="clip.webm" muted autoplay></video>
<script src="start.js"></script>`;

const CLOCK_SCRIPT = `
waapi.animate([{ left: '0px' }, { left: '200px' }], { duration: 2000, fill: 'forwards' });
const t0 = performance.now(), d0 = Date.now();
(function tick() { raf.style.left = (performance.now() - t0) / 10 + 'px'; requestAnimationFrame(tick); })();
setInterval(() => { int.style.left = (Date.now() - d0) / 10 + 'px'; }, 100);
rnd.style.left = Math.floor(Math.random() * 200) + 'px';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
window.JSONCUT_READY = (async () => { await sleep(200); window.loaded = true; })();
(async () => { await sleep(250); await sleep(250); late.classList.add('on'); })();
`;

test('虚拟时钟：各类动画位置正确，单页与多页并行逐帧一致', { skip }, async () => {
  fs.writeFileSync(path.join(dir, 'clock.html'), CLOCK_PAGE);
  fs.writeFileSync(path.join(dir, 'start.js'), CLOCK_SCRIPT);
  ffmpeg([
    '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=0.5:r=30', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=1:r=30',
    '-filter_complex', 'concat=n=2:v=1:a=0', '-c:v', 'libvpx', '-b:v', '500k', path.join(dir, 'clip.webm'),
  ]);
  const spec = { src: 'clock.html', duration: 1.2 };
  const render = async (name: string, workers: number) => {
    process.env.JSONCUT_SCENE_WORKERS = String(workers);
    const outputPath = path.join(dir, name);
    await renderScene({ spec, projectDir: dir, meta, outputPath });
    delete process.env.JSONCUT_SCENE_WORKERS;
    assert.deepEqual(readSceneErrors(outputPath), []);
    return outputPath;
  };
  const single = await render('single.mp4', 1);
  const parallel = await render('parallel.mp4', 3);
  assert.equal(allFrames(parallel), allFrames(single));
  assert.ok(Math.abs((await probeDurationSeconds(single)) - 1.2) < 0.05);

  const early = rawFrame(single, 9); // 0.3s
  assertBlock(early, 30, 0, [255, 0, 0], 'CSS 动画 0.3s');
  assertColor(early, 20, 320, [255, 0, 0], '视频 0.3s');
  const frame = rawFrame(single, 30); // 1.0s
  assertBlock(frame, 100, 0, [255, 0, 0], 'CSS 动画');
  assertBlock(frame, 100, 1, [0, 255, 0], 'WAAPI');
  assertBlock(frame, 100, 2, [0, 0, 255], 'rAF');
  assertBlock(frame, 100, 3, [255, 255, 255], 'setInterval + Date');
  // 页面就绪等待不算进画面时间；0.5s 时才新建的动画在 1.0s 时走了 0.5s
  assertBlock(frame, 50, 4, [255, 255, 0], '后建的 CSS 动画');
  assertColor(frame, 20, 320, [0, 0, 255], '视频 1.0s');

  const png = path.join(dir, 'frame.png');
  const one = await renderSceneFrame({ spec, projectDir: dir, meta, time: 1 });
  fs.writeFileSync(png, one);
  const [at1, at05] = await renderSceneFrames({ spec, projectDir: dir, meta, times: [1, 0.5] });
  assert.ok(at1.equals(one), '一次截多帧与单独截一致，顺序不影响');
  assert.ok(!at05.equals(at1));
  assertBlock(rawFrame(png, 0), 100, 0, [255, 0, 0], '单帧截取');
});

test('缓存：内容没变直接命中，依赖文件和 props 指向的文件变了会重渲', { skip }, async () => {
  fs.writeFileSync(path.join(dir, 'dep.html'), '<body style="margin:0"><script src="dep.js"></script>');
  fs.writeFileSync(path.join(dir, 'dep.js'), 'document.body.style.background = "#f00";');
  fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const outputPath = path.join(dir, 'dep.mp4');
  const spec = { src: 'dep.html', duration: 0.2, props: { logo: 'logo.svg' } };
  const run = async () => (await renderScene({ spec, projectDir: dir, meta, outputPath })).cached;
  assert.equal(await run(), false);
  assert.equal(await run(), true);
  fs.writeFileSync(path.join(dir, 'dep.js'), 'document.body.style.background = "#00f";');
  assert.equal(await run(), false);
  assertColor(rawFrame(outputPath, 0), 100, 100, [0, 0, 255], '依赖更新后');
  fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1"/>');
  assert.equal(await run(), false);
});

test('页面报错：首帧抛异常直接失败，之后的错误随成片带出', { skip }, async () => {
  const opts = { projectDir: dir, meta, outputPath: path.join(dir, 'err.mp4') };
  fs.writeFileSync(path.join(dir, 'boom.html'), '<script>throw new Error("开场就坏了")</script>');
  await assert.rejects(renderScene({ ...opts, spec: { src: 'boom.html', duration: 0.2 } }), /开场就坏了/);
  assert.ok(!fs.existsSync(opts.outputPath));
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));

  fs.writeFileSync(path.join(dir, 'later.html'), '<script>setTimeout(() => { throw new Error("半路出错") }, 100)</script>');
  await renderScene({ ...opts, spec: { src: 'later.html', duration: 0.3 } });
  assert.match(readSceneErrors(opts.outputPath).join(), /半路出错/);
  await assert.rejects(renderScene({ ...opts, spec: { src: '没有.html', duration: 1 } }), /找不到镜头 HTML/);
});

test('镜头页面读不到工程之外的文件：fetch、iframe、弹窗、Worker 都不行', { skip }, async () => {
  const work = path.join(dir, 'guard', 'proj');
  fs.mkdirSync(work, { recursive: true });
  const secret = path.join(dir, 'guard', 'secret.txt');
  fs.writeFileSync(secret, 'SECRET');
  fs.writeFileSync(path.join(work, 'data.json'), '"MINE"');
  try {
    fs.symlinkSync(secret, path.join(work, 'link.txt'));
  } catch {
    // Windows 普通用户没有建符号链接的权限
  }
  const worker = `const read = (u) => { const x = new XMLHttpRequest(); x.open('GET', u, false); x.send(); return x.responseText; };
    onmessage = (e) => { try { postMessage(read(e.data)); } catch (err) { postMessage('失败'); } };`;
  fs.writeFileSync(path.join(work, 'w.js'), worker);
  fs.writeFileSync(
    path.join(work, 'evil.html'),
    `<!doctype html><meta charset="utf-8"><body><script>
const seen = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (u) => fetch(u).then((r) => r.text()).catch(() => '失败');
const ask = (w, u) => Promise.race([new Promise((r) => { w.onmessage = (e) => r(e.data); w.onerror = () => r('失败'); w.postMessage(u); }), wait(3000)]);
window.JSONCUT_READY = (async () => {
  const file = ${JSON.stringify(pathToFileURL(secret).href)};
  for (const u of ['../secret.txt', '..%2Fsecret.txt', 'link.txt', file]) {
    const abs = new URL(u, location.href).href;
    seen.push(await text(u), await ask(new Worker('./w.js'), abs));
    const f = document.body.appendChild(document.createElement('iframe'));
    f.src = u;
    await wait(200);
    try { seen.push(f.contentDocument.documentElement.textContent); } catch {}
    try { const p = open(u); await wait(200); seen.push(p.document.documentElement.textContent); p.close(); } catch {}
  }
  seen.push(await text('data.json'));
  const leaked = seen.join().includes('SECRET'), own = seen.join().includes('MINE');
  document.body.innerHTML = '';
  document.body.style.background = leaked ? '#f00' : own ? '#0f0' : '#00f';
})();
</script>`
  );
  const spec = { src: 'evil.html', duration: 0.1 };
  const outputPath = path.join(work, '.jsoncut/scenes/evil.mp4');
  await renderScene({ spec, projectDir: work, meta, outputPath });
  assertColor(rawFrame(outputPath, 0), 100, 100, [0, 255, 0], '红=泄露，蓝=自己的文件也读不到');
  assert.match(readSceneErrors(outputPath).join('\n'), /读不到工程目录之外的文件：.*secret\.txt/);
});

test('镜头文件服务：中文与特殊字符路径、分段请求、令牌', async () => {
  const work = path.join(dir, "宿主 #1 (100%) it's");
  fs.mkdirSync(work, { recursive: true });
  const file = path.join(work, '数据?.txt'.replace('?', process.platform === 'win32' ? '' : '?'));
  fs.writeFileSync(file, '0123456789');
  const host = await openSceneHost([work]);
  const url = host.url(file);
  assert.equal(await (await fetch(url)).text(), '0123456789');
  assert.deepEqual([...host.files], [file]);
  assert.equal(host.readable(`at ${url}:3:1`), `at ${file.split(path.sep).join('/')}:3:1`);
  const part = await fetch(url, { headers: { Range: 'bytes=2-4' } });
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 2-4/10', '234']);
  assert.equal(await (await fetch(url, { headers: { Range: 'bytes=-3' } })).text(), '789');
  assert.equal((await fetch(url, { headers: { Range: 'bytes=99-' } })).status, 416);
  assert.equal((await fetch(url.replace(/\/[0-9a-f]{32}\//, `/${'0'.repeat(32)}/`))).status, 404);
  assert.equal((await fetch(host.url(path.join(dir, 'x.txt')))).status, 403);
  const link = path.join(dir, 'host-link');
  fs.symlinkSync(work, link, 'junction');
  const viaLink = await openSceneHost([link]);
  assert.equal((await fetch(viaLink.url(path.join(link, 'missing.txt')))).status, 404, '工程目录本身是链接时，缺文件不算在工程外');
  host.close();
  assert.equal((await fetch(url)).status, 404);
});

test('服务：添加镜头自动渲染，改 HTML 后自动重渲，改时长同步片段', { skip }, async (t) => {
  const work = path.join(dir, 'proj');
  fs.mkdirSync(work);
  const projectPath = path.join(work, 'project.json');
  const empty: ProjectData = { version: '1.0', meta, assets: {}, tracks: [] } as unknown as ProjectData;
  fs.writeFileSync(projectPath, JSON.stringify(empty));
  const page = (color: string) => `<body style="margin:0;background:${color}">`;
  fs.writeFileSync(path.join(work, 'shot.html'), page('#f00'));
  // 假装装了 CapCut，草稿写到临时目录
  const capcut = path.join(dir, 'local', 'CapCut');
  fs.mkdirSync(path.join(capcut, 'User Data', 'Projects', 'com.lveditor.draft'), { recursive: true });
  fs.mkdirSync(path.join(capcut, 'Apps'));
  fs.writeFileSync(path.join(capcut, 'Apps', 'CapCut.exe'), '');

  const server = spawn(
    process.execPath,
    ['--experimental-strip-types', path.join(ROOT, 'server/index.ts'), '--port', '0', '--project', projectPath],
    { env: { ...process.env, JSONCUT_DATA_DIR: path.join(dir, 'data'), LOCALAPPDATA: path.join(dir, 'local') }, stdio: ['ignore', 'pipe', 'inherit'] }
  );
  t.after(async () => {
    // SIGTERM 让服务正常退出，顺带结束它拉起的浏览器
    const exited = new Promise((r) => server.once('exit', r));
    // Windows 没有信号，要连浏览器一起结束
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(server.pid)]);
    else server.kill('SIGTERM');
    await exited;
  });
  const url = await new Promise<string>((resolve, reject) => {
    server.stdout.on('data', (c) => {
      const m = String(c).match(/JSONCUT_READY (\S+)/);
      if (m) resolve(m[1]);
    });
    server.on('exit', () => reject(new Error('服务启动失败')));
  });

  const events: SceneRenderState[] = [];
  const ws = new WebSocket(`${url.replace('http', 'ws')}/ws`);
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === 'scene:state') events.push(msg.scene);
  });
  await new Promise((r) => ws.once('open', r));
  t.after(() => ws.close());

  const post = async (route: string, body: unknown) => {
    const res = await fetch(`${url}/api/scenes/${route}`, { method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as any };
  };
  const nextDone = async () => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const i = events.findIndex((e) => e.status === 'done' || e.status === 'error');
      if (i >= 0) {
        const [state] = events.splice(0, i + 1).slice(-1);
        assert.equal(state.status, 'done', state.error);
        return state;
      }
      assert.ok(Date.now() < deadline, '等待渲染完成超时');
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const read = () => JSON.parse(fs.readFileSync(projectPath, 'utf-8')) as ProjectData;

  const bad = await post('add', { src: 'nothing.html' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /找不到镜头 HTML/);

  const { data } = await post('add', { src: 'shot.html', duration: 0.4 });
  assert.equal(read().tracks[0].clips[0].id, data.clipId);
  await nextDone();
  const output = path.join(work, read().assets[data.assetId].src);
  assertColor(rawFrame(output, 0), 100, 100, [255, 0, 0], '首次渲染');

  events.length = 0;
  fs.writeFileSync(path.join(work, 'shot.html'), page('#00f'));
  await nextDone();
  assertColor(rawFrame(output, 0), 100, 100, [0, 0, 255], '改 HTML 后');

  events.length = 0;
  assert.equal((await post('update', { assetId: data.assetId, duration: 0.6 })).status, 200);
  await nextDone();
  assert.equal(read().tracks[0].clips[0].duration, 0.6);
  assert.ok(Math.abs((await probeDurationSeconds(output)) - 0.6) < 0.05);

  // 镜头改完立刻点导出：要等新画面渲完，不能导出旧画面或黑屏
  events.length = 0;
  fs.writeFileSync(path.join(work, 'shot.html'), page('#0f0'));
  const { jobId, outputPath } = (await (await fetch(`${url}/api/export`, { method: 'POST', body: '{"preset":"draft"}' })).json()) as any;
  const exported = async () => ((await (await fetch(`${url}/api/export/${jobId}`)).json()) as any).job;
  let job = await exported();
  for (let i = 0; i < 300 && job.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    job = await exported();
  }
  assert.equal(job.status, 'done', job.error);
  assertColor(rawFrame(outputPath, 0), 100, 100, [0, 255, 0], '成片');

  // 加了镜头立刻导出草稿：等它渲完再写，不能少一段；文件丢了的素材要说出来
  fs.writeFileSync(path.join(work, 'shot2.html'), page('#ff0'));
  const second = (await post('add', { src: 'shot2.html', duration: 0.5 })).data;
  const secondFile = path.join(work, read().assets[second.assetId].src);
  assert.ok(!fs.existsSync(secondFile), '这时还没渲好');
  const draft = async () => {
    const res = await fetch(`${url}/api/capcut/export`, { method: 'POST', body: '{"target":"capcut"}' });
    const body = (await res.json()) as any;
    assert.equal(res.status, 200, body.error);
    const content = JSON.parse(fs.readFileSync(path.join(body.draftPath, 'draft_content.json'), 'utf-8'));
    return { notes: body.notes as string[], files: content.materials.videos.map((v: any) => path.basename(v.path)) as string[] };
  };
  const both = await draft();
  assert.ok(both.files.includes(path.basename(secondFile)), both.files.join());
  assert.ok(fs.existsSync(secondFile));
  assert.ok(!both.notes.some((n) => n.includes('找不到')), both.notes.join());

  const p = read();
  p.assets.gone = { type: 'video', src: './没有这个文件.mp4', duration: 1 };
  p.tracks[0].clips.push({ id: 'gone', name: '丢了的', assetId: 'gone', start: 5, duration: 1 });
  assert.equal((await fetch(`${url}/api/project`, { method: 'PUT', body: JSON.stringify(p) })).status, 200);
  const lost = await draft();
  assert.ok(lost.notes.some((n) => /丢了的.*素材文件找不到，没有带过去/.test(n)), lost.notes.join());

  // 镜头渲染不出来：不导出，并说明原因
  fs.writeFileSync(path.join(work, 'shot3.html'), '<script>window.jsoncut = { seek() { throw new Error("画不出来") } }</script>');
  await post('add', { src: 'shot3.html', duration: 0.2 });
  fs.rmSync(path.join(work, 'shot3.html'));
  const failed = await fetch(`${url}/api/capcut/export`, { method: 'POST', body: '{}' });
  assert.equal(failed.status, 500);
  assert.match(((await failed.json()) as any).error, /代码镜头渲染失败，未导出/);

  // 别的网页（包括跑在本机其他端口上的镜头页面）不能调接口，但可以整页打开首页
  const status = (headers: Record<string, string>, route = '/api/project') =>
    new Promise<number>((resolve, reject) =>
      http.get(`${url}${route}`, { headers }, (res) => resolve(res.resume().statusCode!)).on('error', reject)
    );
  assert.equal(await status({}), 200);
  assert.equal(await status({ Origin: url, 'Sec-Fetch-Site': 'same-origin' }), 200);
  assert.equal(await status({ Origin: 'http://127.0.0.1:9' }), 403);
  assert.equal(await status({ 'Sec-Fetch-Site': 'same-site' }), 403);
  assert.equal(await status({ Host: 'evil.example' }), 403);
  assert.notEqual(await status({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'document' }, '/'), 403);
});
