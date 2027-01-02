import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { getVersion } from '../server/paths.ts';
import { OPS_HELP, runBatch } from './commands/batch.ts';
import { COMMANDS } from './commands/registry.ts';
import { resolveProjectPath } from './project-file.ts';
import { CliError } from './types.ts';
import type { Input, Output } from './types.ts';

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Args = Record<string, any>;
type Progress = Input['progress'];

interface Ctx {
  project?: string;
  progress: Progress;
}

const S = { type: 'string' };
const N = { type: 'number' };
const B = { type: 'boolean' };
const PROJECT = { type: 'string', description: '工程 .json 绝对路径；省略 = 窗口里正打开的工程' };

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });

/** 把一次命令调用翻译成与命令行相同的输入，逻辑只写在命令里 */
function run(name: string, pos: unknown[], flags: Args, ctx: Ctx): Promise<Output> {
  const clean: Input['flags'] = {};
  for (const [k, v] of Object.entries(flags)) {
    if (v === undefined || v === null || v === false) continue;
    clean[k] = v === true ? true : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  if (ctx.project) clean.project = ctx.project;
  // 有工程时相对路径按工程目录解析，MCP 进程自己的 cwd 对用户没有意义
  const cwd = ctx.project ? path.dirname(path.resolve(ctx.project)) : process.cwd();
  return COMMANDS[name].run({
    pos: pos.filter((p) => p !== undefined && p !== null).map(String),
    flags: clean,
    cwd,
    useCwdProject: false,
    progress: ctx.progress,
  });
}

async function edit(args: Args, ctx: Ctx): Promise<Output> {
  const project = await resolveProjectPath({ pos: [], flags: ctx.project ? { project: ctx.project } : {}, cwd: process.cwd(), useCwdProject: false, progress: ctx.progress });
  return runBatch(args.ops, { project, cwd: path.dirname(project), dryRun: args.dryRun === true, progress: ctx.progress });
}

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
  call(args: Args, ctx: Ctx): Promise<Output>;
}

const TOOLS: Tool[] = [
  {
    name: 'jsoncut_open',
    description: '打开 JsonCut 窗口给用户看。传工程 .json，或视频/音频/图片（自动生成工程）。做完任何视频任务都要调用。',
    inputSchema: schema({ paths: { type: 'array', items: S, description: '绝对路径' }, window: { type: 'boolean', description: 'false = 不弹窗口' } }, ['paths']),
    call: (a, ctx) => run('open', [].concat(a.paths ?? []), { 'no-window': a.window === false }, { ...ctx, project: undefined }),
  },
  {
    name: 'jsoncut_new',
    description: '新建空工程。path 是目录或 .json 绝对路径；size 如 16:9、9:16、1920x1080。',
    inputSchema: schema({ path: S, title: S, size: S, fps: N, background: S, open: B }, ['path']),
    call: (a, ctx) =>
      run('new', [a.path], { title: a.title, size: a.size, fps: a.fps, bg: a.background, open: a.open }, { ...ctx, project: undefined }),
  },
  {
    name: 'jsoncut_rough',
    description:
      '把一个文件夹的素材粗剪成工程，在后台跑。action: start（默认；folder, story? 文字或文件, names? 名单（每行「正确写法 = 误写」）, output?, ai?: claude|files|off）| status | cancel（output = 输出目录）。返回里的 next 写明下一步；status 为 waiting 时按 questions 回答后再 start 一次。',
    inputSchema: schema({ action: { type: 'string', enum: ['start', 'status', 'cancel'] }, folder: S, story: S, names: S, output: S, ai: S }),
    call: (a, ctx) =>
      a.action === 'status' || a.action === 'cancel'
        ? run('rough', [a.action, a.output], {}, { ...ctx, project: undefined })
        : run('rough', [a.folder], { story: a.story, names: a.names, output: a.output, ai: a.ai, detach: true }, { ...ctx, project: undefined }),
  },
  {
    name: 'jsoncut_status',
    description: '时间线概览：轨道、片段 id、起点时长、内容。改之前先看。',
    inputSchema: schema({ project: PROJECT }),
    call: (_a, ctx) => run('status', [], {}, ctx),
  },
  {
    name: 'jsoncut_edit',
    description: `批量编辑：全部成功才写入，用户在窗口里撤销一次就全部退回。ops 每项是下面一种（? 可省）：
${OPS_HELP}`,
    inputSchema: schema({ project: PROJECT, dryRun: B, ops: { type: 'array', items: { type: 'object', properties: { op: S }, required: ['op'] } } }, ['ops']),
    call: edit,
  },
  {
    name: 'jsoncut_frame',
    description: '返回画面图片供你自查：times 指定时刻（秒），或 sheet=true 一张图看整条时间线。',
    inputSchema: schema({ project: PROJECT, times: { type: 'array', items: N }, sheet: B, count: N, width: N }),
    call: (a, ctx) =>
      a.sheet || !a.times?.length
        ? run('sheet', [], { count: a.count }, ctx)
        : run('frame', [a.times.join(',')], { width: a.width ?? 960 }, ctx),
  },
  {
    name: 'jsoncut_check',
    description: '体检工程：缺素材、重叠、字幕出画、未处理批注等。交付前调用。',
    inputSchema: schema({ project: PROJECT }),
    call: (_a, ctx) => run('check', [], {}, ctx),
  },
  {
    name: 'jsoncut_notes',
    description: '用户在画面上留的批注。action: list（默认）| done（ids，可传 ["all"]）| add（text, at）。',
    inputSchema: schema({ project: PROJECT, action: { type: 'string', enum: ['list', 'done', 'add'] }, ids: { type: 'array', items: S }, text: S, at: N }),
    call: (a, ctx) => {
      if (a.action === 'done') return run('notes', ['done', ...[].concat(a.ids ?? [])], {}, ctx);
      if (a.action === 'add') return run('notes', ['add', a.text], { at: a.at }, ctx);
      return run('notes', [], {}, ctx);
    },
  },
  {
    name: 'jsoncut_scene',
    description:
      '代码镜头（HTML 渲成视频）。action: list 模板 | add（src=HTML 绝对路径或 template:名字，duration?, props?, at?, insert?）| new（src=要生成的 .html 范本）| render（assetId?, force?）| frame（src 或 assetId, times 秒数组，多个拼成一张图）。',
    inputSchema: schema(
      { project: PROJECT, action: { type: 'string', enum: ['list', 'add', 'new', 'render', 'frame'] }, src: S, assetId: S, duration: N, props: { type: 'object' }, at: N, insert: B, name: S, times: { type: 'array', items: N }, force: B },
      ['action']
    ),
    call: (a, ctx) => {
      const flags = { for: a.duration, props: a.props, at: a.at, insert: a.insert, name: a.name, force: a.force };
      if (a.action === 'render') return run('scene', ['render', a.assetId], { force: a.force }, ctx);
      if (a.action === 'frame') return run('scene', ['frame', a.assetId ?? a.src, (a.times ?? [0]).join(',')], { for: a.duration, props: a.props }, ctx);
      return run('scene', [a.action, a.src], flags, ctx);
    },
  },
  {
    name: 'jsoncut_record',
    description: '录屏。action: windows 列窗口 | start（window=标题片段 或 screen=true；seconds 给了就录完返回；Windows 默认录系统声音，audio=false 关，mic=true 加麦克风；录完进素材库，给了 at 才放上时间线）| pause | resume | stop | status。',
    inputSchema: schema(
      { project: PROJECT, action: { type: 'string', enum: ['windows', 'start', 'pause', 'resume', 'stop', 'status'] }, window: S, screen: B, seconds: N, at: { type: ['number', 'string'], description: "秒，或 'end' 接在末尾" }, output: S, audio: B, mic: B },
      ['action']
    ),
    call: (a, ctx) => {
      if (a.action === 'windows') return run('windows', [], {}, ctx);
      if (a.action === 'start') return run('record', [], { window: a.window, screen: a.screen, for: a.seconds, at: a.at, output: a.output, 'no-audio': a.audio === false, mic: a.mic }, ctx);
      return run('record', [a.action], {}, ctx);
    },
  },
  {
    name: 'jsoncut_export',
    description: '导出成片 MP4，阻塞到完成。preset: draft|standard|high。',
    inputSchema: schema({ project: PROJECT, output: S, preset: { type: 'string', enum: ['draft', 'standard', 'high'] }, force: B }),
    call: (a, ctx) => run('export', [], { output: a.output, preset: a.preset, force: a.force }, ctx),
  },
];

const INSTRUCTIONS =
  '本机视频剪辑器。流程：jsoncut_new 或 jsoncut_open → jsoncut_edit / jsoncut_scene → jsoncut_frame 自查 → jsoncut_open 给用户看 → 按需 jsoncut_notes、jsoncut_export。';

async function callTool(params: Args, progress: Progress): Promise<object> {
  const tool = TOOLS.find((t) => t.name === params?.name)!;
  const args: Args = params.arguments ?? {};
  try {
    const project = typeof args.project === 'string' && args.project ? args.project : undefined;
    const output = await tool.call(args, { project, progress });
    const content: object[] = [{ type: 'text', text: output.text }];
    for (const file of output.images ?? []) {
      content.push({ type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: 'image/png' });
    }
    return { content, isError: false };
  } catch (err) {
    const e = err as CliError;
    return { content: [{ type: 'text', text: `错误：${e.message}${e.hint ? `\n→ ${e.hint}` : ''}` }], isError: true };
  }
}

export function runMcp(): Promise<void> {
  const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const reply = (id: unknown, result: object) => send({ jsonrpc: '2.0', id, result });
  const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: '2.0', id, error: { code, message } });
  // 工具串行执行（它们读改写同一个工程）；ping 等不排队，长导出时客户端仍能探活
  let queue: Promise<void> = Promise.resolve();

  const handle = (msg: any) => {
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
      // 客户端对服务端请求的应答不需要处理
      if (msg?.result === undefined && msg?.error === undefined) fail(msg?.id ?? null, -32600, '无效请求');
      return;
    }
    const { id, method, params } = msg;
    if (id === undefined) return;
    if (method === 'initialize') {
      const asked = params?.protocolVersion;
      reply(id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'jsoncut', version: getVersion() },
        instructions: INSTRUCTIONS,
      });
    } else if (method === 'ping') {
      reply(id, {});
    } else if (method === 'tools/list') {
      reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    } else if (method === 'tools/call') {
      if (!TOOLS.some((t) => t.name === params?.name)) {
        fail(id, -32602, `没有工具 ${params?.name}`);
        return;
      }
      const token = params._meta?.progressToken;
      let step = 0;
      const progress: Progress = (message) => {
        process.stderr.write(`${message}\n`);
        if (token !== undefined) {
          send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++step, message } });
        }
      };
      queue = queue.then(async () => {
        reply(id, await callTool(params, progress));
      });
    } else {
      fail(id, -32601, `不支持的方法 ${method}`);
    }
  };

  return new Promise((resolve) => {
    const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      let data: unknown;
      try {
        data = JSON.parse(line);
      } catch {
        fail(null, -32700, 'JSON 解析失败');
        return;
      }
      for (const msg of Array.isArray(data) ? data : [data]) handle(msg);
    });
    lines.on('close', () => void queue.then(() => resolve()));
  });
}
