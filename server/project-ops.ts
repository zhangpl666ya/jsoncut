import type { Clip, ProjectData, TextAnimation, TextStyle, Track } from './types.ts';

/**
 * 工程编辑的纯函数集合：输入 ProjectData，返回新的 ProjectData（不改动入参、不写盘）。
 * CLI、MCP、HTTP 路由共用，保证三条入口行为一致。
 */

export interface OpResult {
  project: ProjectData;
  /** 本次新增或改动的片段 id */
  clipIds: string[];
  /** 一句话中文说明，直接展示给用户 */
  summary: string;
}

export function createProject(_opts: { title: string; width?: number; height?: number; fps?: number; background?: string }): ProjectData {
  throw new Error('not implemented');
}
/** "1920x1080" / "16:9" / "9:16" / "1:1" / "4:5" → 宽高；无法识别时抛出可读错误 */
export function parseSize(_input: string): { width: number; height: number } {
  throw new Error('not implemented');
}
export function projectDuration(_project: ProjectData): number {
  throw new Error('not implemented');
}
/** 按类型/轨道 id/轨道名找轨道，没有则按 video→text→audio 的顺序新建 */
export function ensureTrack(_project: ProjectData, _type: Track['type'], _idOrName?: string): { project: ProjectData; trackId: string } {
  throw new Error('not implemented');
}

export interface AddMediaOptions {
  /** 绝对路径；写入工程时若位于工程目录内则转成 ./ 相对路径 */
  filePath: string;
  projectDir: string;
  /** 秒；省略或 'end' = 接在同类轨道末尾 */
  at?: number | 'end';
  duration?: number;
  trimStart?: number;
  track?: string;
  volume?: number;
  name?: string;
}
/** 已存在同一文件的素材时复用 assetId */
export async function addMedia(_project: ProjectData, _opts: AddMediaOptions): Promise<OpResult> {
  throw new Error('not implemented');
}

export type CaptionPreset = 'clean' | 'dark' | 'bold' | 'title' | 'minimal';
export const CAPTION_PRESETS: Record<CaptionPreset, { label: string; style: TextStyle; y: number }> = {} as never;

export interface AddTextOptions {
  text: string;
  at?: number;
  duration?: number;
  preset?: CaptionPreset;
  style?: TextStyle;
  x?: number;
  y?: number;
  animation?: TextAnimation;
  track?: string;
}
export function addText(_project: ProjectData, _opts: AddTextOptions): OpResult {
  throw new Error('not implemented');
}

export function updateClip(_project: ProjectData, _clipId: string, _patch: Partial<Clip>): OpResult {
  throw new Error('not implemented');
}
/** ripple=true 时同轨后续片段前移补上空隙 */
export function removeClips(_project: ProjectData, _clipIds: string[], _opts?: { ripple?: boolean }): OpResult {
  throw new Error('not implemented');
}
export function splitClip(_project: ProjectData, _clipId: string, _time: number): OpResult {
  throw new Error('not implemented');
}

/** 解析 SRT / VTT 并写成字幕片段 */
export function importSubtitles(_project: ProjectData, _content: string, _opts?: { preset?: CaptionPreset; offset?: number; track?: string }): OpResult {
  throw new Error('not implemented');
}
export function exportSrt(_project: ProjectData): string {
  throw new Error('not implemented');
}

export interface SilenceOptions {
  clipId: string;
  projectDir: string;
  /** 低于该音量视为静音，默认 -35 dB */
  thresholdDb?: number;
  /** 至少静音多久才剪，默认 0.6 秒 */
  minSilence?: number;
  /** 切口两侧保留的余量，默认 0.12 秒 */
  padding?: number;
}
/** 剪掉片段里的静音段并把后续内容前移（同一时刻的其他轨道保持同步前移） */
export async function removeSilence(_project: ProjectData, _opts: SilenceOptions): Promise<OpResult & { removedSec: number; cuts: number }> {
  throw new Error('not implemented');
}

/** 改画幅：mode=fill 裁切铺满，fit 完整保留；字幕按比例缩放并留在安全区内 */
export function reframe(_project: ProjectData, _size: { width: number; height: number }, _mode?: 'fill' | 'fit'): OpResult {
  throw new Error('not implemented');
}

/** 给 AI 看的紧凑时间线文本（省 token）：每轨一段，每片段一行 */
export function describeProject(_project: ProjectData, _projectPath: string): string {
  throw new Error('not implemented');
}
