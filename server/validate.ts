import type { ProjectData, ProjectIssue } from './types.ts';

/** 体检工程：结构错误、素材缺失、超出素材时长、同轨重叠、字幕出画/过短、未处理批注等 */
export async function validateProject(_project: ProjectData, _projectDir: string): Promise<ProjectIssue[]> {
  throw new Error('not implemented');
}
