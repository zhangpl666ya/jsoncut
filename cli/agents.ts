import type { AgentStatus } from '../src/types.ts';

export interface SetupOptions {
  /** 只处理这些 agent id；省略 = 所有检测到的 */
  agents?: string[];
  /** 只报告将写入什么，不落盘 */
  dryRun?: boolean;
  /** 同时注册 MCP 服务 */
  mcp?: boolean;
  /** 另外把说明写进该目录的 AGENTS.md（用于没有全局记忆文件的 AI） */
  projectDir?: string;
}

export interface SetupChange {
  agent: string;
  file: string;
  action: 'create' | 'update' | 'unchanged' | 'remove';
}

export function listAgents(_home?: string): AgentStatus[] {
  throw new Error('not implemented');
}
export function setupAgents(_opts?: SetupOptions, _home?: string): SetupChange[] {
  throw new Error('not implemented');
}
/** 只移除 JsonCut 自己写入的内容，用户原有内容原样保留 */
export function removeAgents(_opts?: SetupOptions, _home?: string): SetupChange[] {
  throw new Error('not implemented');
}
