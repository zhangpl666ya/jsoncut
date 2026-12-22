/** 命令行与 MCP 共用的调用约定：命令只返回结果，由各自的入口决定怎么呈现。 */
export interface Input {
  pos: string[];
  flags: Record<string, string | boolean>;
  /** 相对路径的基准目录 */
  cwd: string;
  /** MCP 没有「当前目录」的概念，找工程时要跳过它 */
  useCwdProject: boolean;
  progress(message: string, percent?: number): void;
}

export interface Output {
  /** --json 时原样输出的字段 */
  data: Record<string, unknown>;
  /** 给人和 AI 看的短文本 */
  text: string;
  /** 默认 0；体检发现错误时为 1 */
  exitCode?: number;
  /** 生成的图片绝对路径，MCP 直接内嵌返回 */
  images?: string[];
}

export type Command = (input: Input) => Promise<Output>;

export class CliError extends Error {
  hint?: string;
  data?: Record<string, unknown>;
  constructor(message: string, hint?: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'CliError';
    this.hint = hint;
    this.data = data;
  }
}
