import type http from 'node:http';
import type { ProjectData } from '../types.ts';

/** index.ts 交给各功能路由的能力集合；路由模块不要直接碰 index.ts 的内部状态。 */
export interface RouteContext {
  getProjectPath(): string;
  readProject(): ProjectData;
  /** 写回当前工程、刷新素材监听，并通过 WS 通知界面 */
  commitProject(project: ProjectData): void;
  /** 切换当前工程（等价于 POST /api/project/open） */
  openProject(absPath: string): void;
  broadcast(payload: unknown): void;
  sendJson(res: http.ServerResponse, status: number, data: unknown): void;
  /** 解析 JSON 请求体；空请求体返回 {} */
  readJson<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T>;
  /** 相对路径按当前工程目录解析 */
  resolveSrc(src: string): string;
}

/** 处理了请求返回 true；不归自己管返回 false。抛错由 index.ts 统一转成 500。 */
export type RouteHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: RouteContext
) => Promise<boolean>;
