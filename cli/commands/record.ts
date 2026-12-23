import fs from 'node:fs';
import path from 'node:path';
import { addMedia, registerAsset } from '../../server/project-ops.ts';
import {
  claimRecordingImport,
  getRecordingImport,
  getRecordingSession,
  getRecordingState,
  listWindows,
  pauseRecording,
  releaseRecordingImport,
  setRecordingImportResult,
  startRecording,
  stopRecording,
  waitForRecording,
} from '../../server/recorder.ts';
import type { RecordingImport, RecordingSession } from '../../server/recorder.ts';
import type { RecordingState } from '../../src/types.ts';
import { loadCurrent, loadProject, resolveProjectPath, saveProject } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command, Input, Output } from '../types.ts';
import { bool, didYouMean, fmtSec, num, parseSeconds, resolvePath, str } from '../util.ts';

export const windows: Command = async () => {
  const list = await listWindows();
  return {
    data: { windows: list },
    text: list.length
      ? [
          ...list.map((w) => `${w.title}  [${w.process}] ${w.width}x${w.height}${w.minimized ? ' (已最小化)' : ''}`),
          '录制：jsoncut record --window "<标题片段>" --for 秒',
        ].join('\n')
      : '没有找到可录制的窗口（可以用 jsoncut record --screen 录整屏）',
  };
};

/**
 * 把成片放进素材库（指定了 --at 才放上时间线）。窗口开着时服务端也在盯着同一场录制，
 * 靠录屏模块的认领标记保证只导入一次。
 */
async function importOnce(session: RecordingSession, projectPath: string): Promise<RecordingImport> {
  const id = session.recordingId;
  if (!claimRecordingImport(id)) {
    // 被服务端抢先认领了，等它写下结果
    for (let i = 0; i < 100; i++) {
      const result = getRecordingImport(id);
      if (result?.assetId || result?.error) return result;
      await new Promise((r) => setTimeout(r, 100));
    }
    return {};
  }
  try {
    const loaded = loadProject(projectPath);
    const file = { filePath: session.outputPath, projectDir: loaded.dir };
    const placed =
      session.at === undefined
        ? undefined
        : await addMedia(loaded.project, { ...file, at: session.at, name: path.parse(session.outputPath).name });
    const { project, assetId } = await registerAsset(placed?.project ?? loaded.project, file);
    saveProject(projectPath, project);
    const done = { assetId, clipId: placed?.clipIds[0] };
    setRecordingImportResult(id, done);
    return done;
  } catch (err) {
    releaseRecordingImport(id);
    return { error: (err as Error).message };
  }
}

async function finish(state: RecordingState, projectPath: string | null, wantImport: boolean): Promise<Output> {
  if (state.status === 'error') throw new CliError(`录制失败：${state.error || '原因未知'}`, '用 jsoncut doctor 检查录屏组件');
  const session = getRecordingSession();
  const imported = wantImport && projectPath && session ? await importOnce(session, projectPath) : {};
  if (imported.error) {
    throw new CliError(`录好了，但放进素材库失败：${imported.error}`, `文件在 ${state.outputPath}，用 jsoncut add 手动加入`, {
      output: state.outputPath,
    });
  }
  const lines = [`录制完成 ${state.outputPath}${state.durationSec ? `（${fmtSec(state.durationSec)}）` : ''}`];
  if (state.note) lines.push(state.note);
  if (imported.clipId) lines.push(`已作为 ${imported.clipId} 加到时间线\n已写入 ${projectPath}`);
  else if (imported.assetId) lines.push(`已放进素材库：${imported.assetId}（放上时间线：jsoncut add "${state.outputPath}" --at <秒>）\n已写入 ${projectPath}`);
  else if (wantImport) lines.push('当前没有工程，未放进素材库（jsoncut open <该文件> 可直接打开）');
  return {
    data: { output: state.outputPath, duration: state.durationSec, assetId: imported.assetId, clipId: imported.clipId, project: projectPath },
    text: lines.join('\n'),
  };
}

const SOUND: Record<string, string> = { system: '系统声音', mic: '麦克风', 'system+mic': '系统声音 + 麦克风' };

export const record: Command = async (input: Input) => {
  const [action] = input.pos;

  if (action === 'status') {
    const state = getRecordingState();
    const label = { idle: '没有在录制', recording: '录制中', finishing: '正在封装', done: '上一段已完成', error: '上一段失败' }[state.status];
    return {
      data: { state },
      text: [
        state.paused ? '已暂停（jsoncut record resume 继续）' : label,
        state.targetTitle ? `目标：${state.targetTitle}` : '',
        state.status === 'recording' && state.elapsedSec !== undefined ? `已录 ${fmtSec(state.elapsedSec)}` : '',
        SOUND[state.audio ?? ''] ? `声音：${SOUND[state.audio ?? '']}${state.status === 'recording' && state.mic ? '（正在收麦克风）' : ''}` : '',
        state.outputPath ? `文件：${state.outputPath}` : '',
        state.focus ? `焦点：${state.focus}` : '',
        state.capture ? `画面：${state.capture}` : '',
        state.note ?? '',
        state.error ? `错误：${state.error}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  if (action === 'pause' || action === 'resume') {
    if (getRecordingState().status !== 'recording') throw new CliError('没有在录制', '用 jsoncut record --window "<标题>" 开始');
    const state = await pauseRecording(action === 'pause');
    return {
      data: { state },
      text: `${state.paused ? '已暂停' : '已继续录制'}，已录 ${fmtSec(state.elapsedSec ?? 0)}`,
    };
  }

  if (action === 'stop') {
    const current = getRecordingState();
    const session = getRecordingSession();
    const active = current.status === 'recording' || current.status === 'finishing';
    // 定时录制可能已经自己结束了，这时仍要把成片导进工程
    const unclaimed = current.status === 'done' && session?.autoImport && !getRecordingImport(session.recordingId);
    if (!active && !unclaimed) throw new CliError('没有在录制', '用 jsoncut record --window "<标题>" 开始');
    const skip = bool(input, 'no-import');
    const state = await stopRecording({ import: !skip });
    const projectPath = session?.projectPath ?? (await resolveProjectPath(input).catch(() => null));
    return finish(state, projectPath, !skip && session?.autoImport !== false);
  }

  if (action) throw new CliError(`record 没有子命令 ${action}`, didYouMean(action, ['stop', 'pause', 'resume', 'status']));

  const windowTitle = str(input, 'window');
  const screen = bool(input, 'screen');
  if (!windowTitle && !screen) throw new CliError('要指定录什么', '--window "<标题片段>"（jsoncut windows 查看）或 --screen');
  if (windowTitle && screen) throw new CliError('--window 和 --screen 只能选一个');
  const durationSec = num(input, 'for', { min: 0.5, time: true });
  const fps = num(input, 'fps', { min: 1, max: 60 });
  const atRaw = str(input, 'at');
  const at = atRaw === undefined || atRaw === 'end' ? atRaw : parseSeconds(atRaw, '--at');

  const wantImport = !bool(input, 'no-import');
  let project: string | null = null;
  try {
    project = (await loadCurrent(input)).path;
  } catch (err) {
    // 显式指定的工程有问题必须报出来；只是没有工程则照常录
    if (str(input, 'project')) throw err;
  }
  const baseDir = project ? path.dirname(project) : input.cwd;
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace(/[-:]/g, '')
    .replace('T', '_');
  const output = str(input, 'output');
  const outputPath = output ? resolvePath(input, output) : path.join(baseDir, 'recordings', `录屏_${stamp}.mp4`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const started = await startRecording({
    windowTitle,
    screen: screen || undefined,
    outputPath,
    durationSec,
    fps,
    cursor: !bool(input, 'no-cursor'),
    audio: !bool(input, 'no-audio'),
    mic: bool(input, 'mic'),
    ball: !bool(input, 'no-ball'),
    autoImport: wantImport && Boolean(project),
    at,
    projectPath: project ?? undefined,
  });
  if (started.status === 'error') throw new CliError(`无法开始录制：${started.error || '原因未知'}`, 'jsoncut windows 查看可录窗口');

  if (durationSec === undefined) {
    return {
      data: { state: started, project },
      text: [
        `已开始录制${started.targetTitle ? `「${started.targetTitle}」` : ''}`,
        SOUND[started.audio ?? ''] ? `声音：${SOUND[started.audio ?? '']}` : '',
        started.note ?? '',
        `停止：jsoncut record stop（${process.platform === 'win32' ? '暂停：pause，继续：resume，' : ''}状态：status）`,
        `输出 ${outputPath}`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  let shown = -5;
  const state = await waitForRecording((tick) => {
    const elapsed = tick.elapsedSec ?? 0;
    if (elapsed < shown + 5) return;
    shown = elapsed;
    input.progress(`录制中 ${Math.round(elapsed)}/${durationSec}s`, (elapsed / durationSec) * 100);
  });
  return finish(state, project, wantImport);
};
