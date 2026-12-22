import type { ProjectData, SceneSpec } from './types.ts';

export interface SceneTemplate {
  name: string;
  title: string;
  description: string;
  /** 推荐时长（秒） */
  duration: number;
  /** 可直接照抄改写的示例参数 */
  props: Record<string, unknown>;
  /** 参数说明，键与 props 对应 */
  propsHelp: Record<string, string>;
}

export interface RenderSceneOptions {
  spec: SceneSpec;
  projectDir: string;
  /** 工程 meta，补齐 spec 缺省的尺寸与帧率 */
  meta: ProjectData['meta'];
  outputPath: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export function listSceneTemplates(): SceneTemplate[] {
  throw new Error('not implemented');
}
/** 把 spec.src（含 template:<name>）解析为 HTML 绝对路径；找不到抛出可读错误 */
export function resolveSceneHtml(_spec: SceneSpec, _projectDir: string): string {
  throw new Error('not implemented');
}
/** 渲染 HTML 为 MP4；内容未变时直接命中缓存 */
export async function renderScene(_opts: RenderSceneOptions): Promise<{ outputPath: string; cached: boolean }> {
  throw new Error('not implemented');
}
/** 截取镜头某一时刻，供 AI 快速自查，无需整段渲染 */
export async function renderSceneFrame(
  _opts: Omit<RenderSceneOptions, 'outputPath' | 'onProgress'> & { time: number }
): Promise<Buffer> {
  throw new Error('not implemented');
}
/** 渲染工程里所有过期的代码镜头，返回重渲过的 assetId */
export async function renderStaleScenes(
  _project: ProjectData,
  _projectDir: string,
  _onProgress?: (assetId: string, percent: number) => void
): Promise<string[]> {
  throw new Error('not implemented');
}
