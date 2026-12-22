import type { RecordableWindow, RecorderSupport, RecordingState } from './types.ts';

export interface StartRecordingOptions {
  /** 三选一：窗口 id、窗口标题（不区分大小写的包含匹配）、整屏 */
  windowId?: string;
  windowTitle?: string;
  screen?: boolean;
  /** 输出 MP4 绝对路径 */
  outputPath: string;
  fps?: number;
  /** 到时自动停止；不传则一直录到 stopRecording */
  durationSec?: number;
  /** 默认 true */
  cursor?: boolean;
  /** 录制前把目标窗口切到前台，默认 true */
  focus?: boolean;
}

export async function getRecorderSupport(): Promise<RecorderSupport> {
  throw new Error('not implemented');
}
export async function listWindows(): Promise<RecordableWindow[]> {
  throw new Error('not implemented');
}
/** 返回 JPEG；拿不到画面返回 null */
export async function captureWindowThumbnail(_windowId: string, _maxSize?: number): Promise<Buffer | null> {
  throw new Error('not implemented');
}
/** 录制进程独立于调用方存活，因此 CLI 与服务端看到的是同一场录制 */
export async function startRecording(_opts: StartRecordingOptions): Promise<RecordingState> {
  throw new Error('not implemented');
}
/** 停止并等待成片封装完成 */
export async function stopRecording(): Promise<RecordingState> {
  throw new Error('not implemented');
}
export function getRecordingState(): RecordingState {
  return { status: 'idle' };
}
/** 等到当前录制结束（用于定时录制） */
export async function waitForRecording(_onTick?: (state: RecordingState) => void): Promise<RecordingState> {
  throw new Error('not implemented');
}
