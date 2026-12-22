import type { ProjectData } from './types.ts';

export interface FrameOptions {
  /** 输出宽度，默认取工程宽度；高度按比例 */
  width?: number;
  signal?: AbortSignal;
}

/** 用与成片导出完全相同的滤镜图渲染某一时刻的画面，返回 PNG。只解码该时刻涉及的素材。 */
export async function renderProjectFrame(
  _project: ProjectData,
  _projectDir: string,
  _time: number,
  _opts?: FrameOptions
): Promise<Buffer> {
  throw new Error('not implemented');
}

export interface ContactSheetOptions {
  /** 抽帧数量，默认 12；与 times 二选一 */
  count?: number;
  times?: number[];
  /** 每格宽度，默认 480 */
  cellWidth?: number;
  columns?: number;
  signal?: AbortSignal;
}

/** 一张图看完整条时间线：每格左上角标注时间码 */
export async function renderContactSheet(
  _project: ProjectData,
  _projectDir: string,
  _opts?: ContactSheetOptions
): Promise<{ png: Buffer; times: number[] }> {
  throw new Error('not implemented');
}
