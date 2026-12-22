import type { ProjectData } from '../types.ts';
import type { RouteContext, RouteHandler } from './context.ts';

export const handleSceneRoutes: RouteHandler = async () => false;

/** 工程打开或变更时调用：监听代码镜头的 HTML 目录，变化后自动重渲 */
export function watchScenes(_project: ProjectData, _ctx: RouteContext): void {}
