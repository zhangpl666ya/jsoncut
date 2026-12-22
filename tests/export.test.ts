import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { getFfmpegPath, probeDurationSeconds } from '../server/ffmpeg.ts';
import type { ProjectData } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function killProcessTree(proc: ChildProcess): void {
  if (!proc.pid || proc.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(proc.pid)], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } else {
    proc.kill('SIGKILL');
  }
}

function createSilentMp4(outPath: string, durationSec: number): void {
  const ffmpeg = getFfmpegPath();
  const res = spawnSync(
    ffmpeg,
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=#182436:s=320x180:d=${durationSec}:r=24`,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-t',
      String(durationSec),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      outPath,
    ],
    { windowsHide: true, encoding: 'utf8' }
  );
  assert.equal(res.status, 0, `Failed to create silent MP4 fixture: ${res.stderr}`);
}

async function startTempServer(projectPath: string, localAppDataDir: string): Promise<{
  baseUrl: string;
  proc: ChildProcess;
}> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [path.join(ROOT, 'server/index.ts'), '--port', '0', '--project', projectPath],
      {
        cwd: ROOT,
        windowsHide: true,
        env: {
          ...process.env,
          LOCALAPPDATA: localAppDataDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let settled = false;
    let stderr = '';
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        killProcessTree(proc);
        reject(new Error(`Timed out waiting for JSONCUT_READY. stderr:\n${stderr}`));
      }
    }, 15000);

    let stdoutBuf = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const m = line.match(/^JSONCUT_READY\s+(http:\/\/127\.0\.0\.1:\d+)/);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ baseUrl: m[1], proc });
          return;
        }
      }
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    proc.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}. stderr:\n${stderr}`));
      }
    });
  });
}

function connectWs(wsUrl: string): Promise<{
  ws: WebSocket;
  events: Array<Record<string, unknown>>;
  waitForEvent: (pred: (ev: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const events: Array<Record<string, unknown>> = [];
    const waiters: Array<{
      pred: (ev: Record<string, unknown>) => boolean;
      resolve: (ev: Record<string, unknown>) => void;
    }> = [];

    ws.on('open', () => {
      resolve({
        ws,
        events,
        waitForEvent(pred, timeoutMs = 30000) {
          const existing = events.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const tm = setTimeout(() => {
              rej(new Error(`Timed out waiting for WS event. Received: ${JSON.stringify(events)}`));
            }, timeoutMs);
            waiters.push({
              pred,
              resolve: (ev) => {
                clearTimeout(tm);
                res(ev);
              },
            });
          });
        },
      });
    });

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        events.push(parsed);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].pred(parsed)) {
            const w = waiters.splice(i, 1)[0];
            w.resolve(parsed);
          }
        }
      } catch {
        // ignore non-JSON messages
      }
    });

    ws.on('error', reject);
  });
}

test('M2 async MP4 export returns 202 immediately, rejects concurrent 409, streams stages, and outputs valid silent MP4', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-export-test-'));
  const localAppData = path.join(tmpDir, 'appdata');
  fs.mkdirSync(localAppData, { recursive: true });

  const mediaPath = path.join(tmpDir, 'silent_clip.mp4');
  createSilentMp4(mediaPath, 3);

  const projectPath = path.join(tmpDir, 'project.json');
  const project: ProjectData = {
    version: '1.0',
    meta: { title: 'SilentExportTest', width: 320, height: 180, fps: 24, background: '#000000' },
    assets: {
      a1: { type: 'video', src: 'silent_clip.mp4', duration: 3, width: 320, height: 180 },
    },
    tracks: [
      {
        id: 't1',
        type: 'video',
        name: 'Video 1',
        clips: [{ id: 'c1', assetId: 'a1', start: 0, duration: 3, volume: 1 }],
      },
    ],
    annotations: [],
  };
  fs.writeFileSync(projectPath, JSON.stringify(project, null, 2), 'utf8');

  let proc: ChildProcess | null = null;
  let ws: WebSocket | null = null;
  try {
    const srv = await startTempServer(projectPath, localAppData);
    proc = srv.proc;
    const wsClient = await connectWs(srv.baseUrl.replace('http://', 'ws://') + '/ws');
    ws = wsClient.ws;

    const t0 = Date.now();
    const res1 = await fetch(`${srv.baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'draft' }),
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(res1.status, 202, 'POST /api/export must return HTTP 202 immediately');
    assert.ok(elapsedMs < 2000, `POST /api/export took ${elapsedMs}ms (expected async immediate return)`);

    const body1 = (await res1.json()) as {
      ok: boolean;
      async: boolean;
      jobId: string;
      status: string;
      outputPath: string;
    };
    assert.equal(body1.ok, true);
    assert.equal(body1.async, true);
    assert.ok(body1.jobId);
    assert.equal(body1.status, 'running');

    // Concurrent export while running must return HTTP 409 Conflict
    const res2 = await fetch(`${srv.baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'draft' }),
    });
    assert.equal(res2.status, 409, 'Concurrent export while running must return HTTP 409');

    // Status endpoints report active job
    const statusRes = await fetch(`${srv.baseUrl}/api/export/${encodeURIComponent(body1.jobId)}`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { ok: boolean; job: { jobId: string } };
    assert.equal(statusJson.job.jobId, body1.jobId);

    // Wait for WS completion
    const doneEv = await wsClient.waitForEvent(
      (ev) => ev.type === 'export:progress' && ev.jobId === body1.jobId && ev.status === 'done',
      30000
    );
    assert.equal(doneEv.percent, 100);
    assert.equal(doneEv.outputPath, body1.outputPath);

    const progressStages = wsClient.events
      .filter((ev) => ev.type === 'export:progress' && ev.jobId === body1.jobId)
      .map((ev) => ev.stage);
    assert.ok(progressStages.includes('preparing'), `Expected preparing stage in ${JSON.stringify(progressStages)}`);
    assert.ok(progressStages.includes('rendering'), `Expected rendering stage in ${JSON.stringify(progressStages)}`);
    assert.ok(progressStages.includes('finalizing'), `Expected finalizing stage in ${JSON.stringify(progressStages)}`);
    assert.ok(progressStages.includes('done'), `Expected done stage in ${JSON.stringify(progressStages)}`);

    assert.ok(fs.existsSync(body1.outputPath), 'Exported MP4 should exist on disk');
    assert.ok(fs.statSync(body1.outputPath).size > 1000, 'Exported MP4 should be non-empty');
    const outDuration = await probeDurationSeconds(body1.outputPath);
    assert.ok(outDuration >= 2.5 && outDuration <= 3.5, `Expected ~3s MP4, got ${outDuration}s`);

    // Verify /api/jsonsound/open validates missing path and nonexistent target gracefully without launching GUI
    const openMissingPath = await fetch(`${srv.baseUrl}/api/jsonsound/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(openMissingPath.status, 400);

    const openMissingFile = await fetch(`${srv.baseUrl}/api/jsonsound/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path.join(tmpDir, 'does_not_exist.json') }),
    });
    assert.equal(openMissingFile.status, 404);
    const openMissingJson = (await openMissingFile.json()) as { ok: boolean; error: string };
    assert.equal(openMissingJson.ok, false);
    assert.ok(openMissingJson.error.length > 0);
  } finally {
    try {
      ws?.close();
    } catch {}
    if (proc) killProcessTree(proc);
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('M2 POST /api/export/cancel terminates FFmpeg cleanly, cleans partial output, and unlocks next export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-cancel-test-'));
  const localAppData = path.join(tmpDir, 'appdata');
  fs.mkdirSync(localAppData, { recursive: true });

  const mediaPath = path.join(tmpDir, 'silent_long.mp4');
  createSilentMp4(mediaPath, 15);

  const projectPath = path.join(tmpDir, 'project.json');
  const project: ProjectData = {
    version: '1.0',
    meta: { title: 'CancelExportTest', width: 640, height: 360, fps: 30, background: '#000000' },
    assets: {
      a1: { type: 'video', src: 'silent_long.mp4', duration: 15, width: 320, height: 180 },
    },
    tracks: [
      {
        id: 't1',
        type: 'video',
        name: 'Video 1',
        clips: [{ id: 'c1', assetId: 'a1', start: 0, duration: 15, volume: 1 }],
      },
    ],
    annotations: [],
  };
  fs.writeFileSync(projectPath, JSON.stringify(project, null, 2), 'utf8');

  let proc: ChildProcess | null = null;
  let ws: WebSocket | null = null;
  try {
    const srv = await startTempServer(projectPath, localAppData);
    proc = srv.proc;
    const wsClient = await connectWs(srv.baseUrl.replace('http://', 'ws://') + '/ws');
    ws = wsClient.ws;

    const res1 = await fetch(`${srv.baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'high' }),
    });
    assert.equal(res1.status, 202);
    const body1 = (await res1.json()) as { jobId: string; outputPath: string };

    // Wait until FFmpeg enters rendering stage before cancelling
    await wsClient.waitForEvent(
      (ev) => ev.type === 'export:progress' && ev.jobId === body1.jobId && ev.stage === 'rendering',
      15000
    );

    const cancelRes = await fetch(`${srv.baseUrl}/api/export/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);
    const cancelBody = (await cancelRes.json()) as { ok: boolean; jobId: string; status: string };
    assert.equal(cancelBody.ok, true);
    assert.equal(cancelBody.status, 'cancelled');

    await wsClient.waitForEvent(
      (ev) => ev.type === 'export:progress' && ev.jobId === body1.jobId && ev.status === 'cancelled',
      10000
    );

    // Wait briefly for post-close partial file unlink on Windows
    let partialExists = true;
    for (let i = 0; i < 20; i++) {
      partialExists = fs.readdirSync(path.dirname(body1.outputPath)).length > 0;
      if (!partialExists) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(partialExists, false, 'Partial output MP4 must be deleted after FFmpeg close');

    // Confirm another export can immediately start after cancellation (not stuck in 409)
    const resNext = await fetch(`${srv.baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'draft' }),
    });
    assert.equal(resNext.status, 202, 'Server must allow new export after cancellation');
    const bodyNext = (await resNext.json()) as { jobId: string };
    await fetch(`${srv.baseUrl}/api/export/${encodeURIComponent(bodyNext.jobId)}/cancel`, {
      method: 'POST',
    });
    await wsClient.waitForEvent(
      (ev) => ev.type === 'export:progress' && ev.jobId === bodyNext.jobId && ev.status === 'cancelled',
      10000
    );
  } finally {
    try {
      ws?.close();
    } catch {}
    if (proc) killProcessTree(proc);
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
