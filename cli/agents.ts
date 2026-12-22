import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT_DIR, writeFileAtomic } from '../server/paths.ts';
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
  /** 需要转告用户的话：跳过原因、要手动执行的命令。调用方应原样打印。 */
  note?: string;
}

const START = '<!-- jsoncut:start -->';
const END = '<!-- jsoncut:end -->';
/** 区块内的记号：文件是 setup 新建的，撤销后若空了可以删掉 */
const NEW_FILE = '<!-- jsoncut:new-file -->';
const SKILL_MARK = '<!-- jsoncut:managed -->';
const BOM = '\uFEFF';

interface Paths {
  dir: string;
  memory?: string;
  skill?: string;
  /** 本工具会改写的 MCP JSON 配置 */
  mcpJson?: string;
}

interface AgentDef {
  id: string;
  name: string;
  aliases: string[];
  paths(home: string, env: NodeJS.ProcessEnv): Paths;
}

function envDir(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const v = env[key]?.trim();
  return v ? path.resolve(v) : fallback;
}

function hasText(file: string): boolean {
  try {
    return fs.readFileSync(file, 'utf-8').trim().length > 0;
  } catch {
    return false;
  }
}

const AGENTS: AgentDef[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    aliases: ['claude-code'],
    paths(home, env) {
      const dir = envDir(env, 'CLAUDE_CONFIG_DIR', path.join(home, '.claude'));
      return { dir, memory: path.join(dir, 'CLAUDE.md'), skill: path.join(dir, 'skills', 'jsoncut', 'SKILL.md') };
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    aliases: [],
    paths(home, env) {
      const dir = envDir(env, 'CODEX_HOME', path.join(home, '.codex'));
      // 有非空的 AGENTS.override.md 时 Codex 只读它
      const override = path.join(dir, 'AGENTS.override.md');
      return { dir, memory: hasText(override) ? override : path.join(dir, 'AGENTS.md') };
    },
  },
  {
    id: 'gemini',
    name: 'Gemini CLI / Antigravity',
    aliases: ['antigravity', 'gemini-cli'],
    paths(home) {
      const dir = path.join(home, '.gemini');
      return { dir, memory: path.join(dir, 'GEMINI.md'), mcpJson: path.join(dir, 'settings.json') };
    },
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    aliases: ['qwen-code'],
    paths(home) {
      const dir = path.join(home, '.qwen');
      return { dir, memory: path.join(dir, 'QWEN.md') };
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    aliases: [],
    paths(home, env) {
      const dir = path.join(envDir(env, 'XDG_CONFIG_HOME', path.join(home, '.config')), 'opencode');
      return { dir, memory: path.join(dir, 'AGENTS.md') };
    },
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    aliases: [],
    paths(home) {
      const dir = path.join(home, '.codeium', 'windsurf');
      return { dir, memory: path.join(dir, 'memories', 'global_rules.md') };
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    aliases: [],
    paths(home) {
      const dir = path.join(home, '.cursor');
      return { dir, mcpJson: path.join(dir, 'mcp.json') };
    },
  },
];

interface Ctx {
  home: string;
  env: NodeJS.ProcessEnv;
}

/** 显式传入 home（测试、代他人配置）时忽略环境变量，避免写到意料之外的地方 */
function context(home?: string): Ctx {
  return home ? { home, env: {} } : { home: os.homedir(), env: process.env };
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function binPath(): string {
  return path.join(ROOT_DIR, 'bin', 'jsoncut.mjs');
}

function template(name: string): string {
  const text = fs.readFileSync(path.join(ROOT_DIR, 'agent', name), 'utf-8');
  return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replaceAll('{{BIN}}', binPath()).trimEnd();
}

// ---------- 文件读写 ----------

/** 软链接写到真实目标，链接本身保持不动 */
function realTarget(file: string): string {
  let current = file;
  for (let i = 0; i < 16; i++) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return current;
    }
    if (!stat.isSymbolicLink()) return current;
    current = path.resolve(path.dirname(current), fs.readlinkSync(current));
  }
  throw new Error(`软链接层级过深：${file}`);
}

/** 不存在返回 null。非 UTF-8 的文件不碰：按 UTF-8 写回会毁掉原内容。 */
function readText(file: string): string | null {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw new Error('文件不是 UTF-8 编码，已跳过。另存为 UTF-8 后再运行 jsoncut setup。');
  }
}

function write(file: string, content: string): void {
  const target = realTarget(file);
  let mode: number | undefined;
  try {
    mode = fs.statSync(target).mode;
  } catch {
    // 新文件用默认权限
  }
  writeFileAtomic(target, content);
  if (mode !== undefined) fs.chmodSync(target, mode & 0o777);
}

/** 只备份一次：留住改动前的最初版本 */
function backup(file: string): void {
  try {
    fs.copyFileSync(file, `${file}.jsoncut.bak`, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

function deleteOrEmpty(file: string): void {
  if (fs.lstatSync(file).isSymbolicLink()) write(file, '');
  else fs.unlinkSync(file);
}

// ---------- 受管区块 ----------

interface Span {
  start: number;
  /** end 标记行末尾（不含换行） */
  end: number;
}

/** 只认独占一行的标记；缺了一半的标记当普通内容，绝不按它删东西 */
function findBlocks(text: string): { spans: Span[]; broken: boolean } {
  const re = /^\uFEFF?(<!-- jsoncut:(start|end) -->)[ \t]*(?=\r?$)/gm;
  const spans: Span[] = [];
  let open: number | null = null;
  let broken = false;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const at = m.index + m[0].indexOf(m[1]);
    if (m[2] === 'start') {
      if (open !== null) broken = true;
      open = at;
    } else if (open !== null) {
      spans.push({ start: open, end: m.index + m[0].length });
      open = null;
    } else {
      broken = true;
    }
  }
  return { spans, broken: broken || open !== null };
}

function buildBlock(body: string, eol: string, isNewFile: boolean): string {
  const lines = [START, ...(isNewFile ? [NEW_FILE] : []), ...body.split('\n'), END];
  return lines.join(eol);
}

/** 删掉一个区块，连同追加时补的空行，让原文件逐字节复原 */
function cutBlock(text: string, span: Span): string {
  let before = text.slice(0, span.start);
  let after = text.slice(span.end);
  const trailing = /^\r?\n/.exec(after);
  if (trailing) {
    after = after.slice(trailing[0].length);
    if (/(^|\n)\r?\n$/.test(before)) before = before.replace(/\r?\n$/, '');
  } else {
    before = before.replace(/(\r?\n){1,2}$/, '');
  }
  return before + after;
}

const BROKEN_NOTE = `发现不成对的 jsoncut 标记，相关内容原样保留；确认无用后请手动删掉那一行。`;

function upsertBlock(file: string, body: string, dryRun: boolean): Pick<SetupChange, 'action' | 'note'> {
  const raw = readText(file);
  if (raw === null) {
    if (!dryRun) write(file, buildBlock(body, '\n', true) + '\n');
    return { action: 'create' };
  }
  const bom = raw.startsWith(BOM) ? BOM : '';
  const text = raw.slice(bom.length);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const { spans, broken } = findBlocks(text);
  let next: string;
  if (spans.length) {
    next = text;
    for (let i = spans.length - 1; i > 0; i--) next = cutBlock(next, spans[i]);
    const first = spans[0];
    const isNewFile = next.slice(first.start, first.end).includes(NEW_FILE);
    next = next.slice(0, first.start) + buildBlock(body, eol, isNewFile) + next.slice(first.end);
  } else {
    const block = buildBlock(body, eol, false);
    if (!text) next = block + eol;
    else if (text.endsWith('\n')) next = text + eol + block + eol;
    else next = text + eol + eol + block;
  }
  const note = broken ? BROKEN_NOTE : undefined;
  if (next === text) return { action: 'unchanged', note };
  if (!dryRun) {
    if (!spans.length) backup(file);
    write(file, bom + next);
  }
  return { action: 'update', note };
}

function removeBlock(file: string, dryRun: boolean): Pick<SetupChange, 'action' | 'note'> | null {
  const raw = readText(file);
  if (raw === null) return null;
  const bom = raw.startsWith(BOM) ? BOM : '';
  let text = raw.slice(bom.length);
  const { spans, broken } = findBlocks(text);
  if (!spans.length) return broken ? { action: 'unchanged', note: BROKEN_NOTE } : null;
  const createdByUs = spans.some((s) => text.slice(s.start, s.end).includes(NEW_FILE));
  for (let i = spans.length - 1; i >= 0; i--) text = cutBlock(text, spans[i]);
  if (!dryRun) {
    if (createdByUs && !text.trim()) deleteOrEmpty(file);
    else write(file, bom + text);
  }
  return { action: 'remove', note: broken ? BROKEN_NOTE : undefined };
}

// ---------- 技能文件（整份归我们管） ----------

const FOREIGN_SKILL = '已有同名技能且不是 JsonCut 写的，保持原样。';

function upsertSkill(file: string, dryRun: boolean): Pick<SetupChange, 'action' | 'note'> {
  const next = template('SKILL.md') + '\n';
  const current = readText(file);
  if (current !== null && !current.includes(SKILL_MARK)) return { action: 'unchanged', note: FOREIGN_SKILL };
  if (current === next) return { action: 'unchanged' };
  if (!dryRun) write(file, next);
  return { action: current === null ? 'create' : 'update' };
}

function removeSkill(file: string, dryRun: boolean): Pick<SetupChange, 'action' | 'note'> | null {
  const current = readText(file);
  if (current === null || !current.includes(SKILL_MARK)) return null;
  if (!dryRun) {
    deleteOrEmpty(file);
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // 目录里还有用户自己的文件
    }
  }
  return { action: 'remove' };
}

// ---------- MCP 配置 ----------

function mcpServer() {
  return { command: 'node', args: [binPath(), 'mcp'] };
}

interface JsonFile {
  raw: string;
  data: Record<string, any>;
}

function readJsonFile(file: string): JsonFile | null {
  const raw = readText(file);
  if (raw === null) return null;
  const text = raw.replace(/^\uFEFF/, '');
  let data: unknown;
  try {
    data = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('不是合法的 JSON（可能带注释），已跳过以免弄坏。请手动加入 mcpServers.jsoncut。');
  }
  const isObject = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObject(data) || ((data as any).mcpServers !== undefined && !isObject((data as any).mcpServers))) {
    throw new Error('结构不是预期的对象，已跳过。请手动加入 mcpServers.jsoncut。');
  }
  return { raw, data: data as Record<string, any> };
}

function formatJson(data: unknown, raw: string): string {
  const bom = raw.startsWith(BOM) ? BOM : '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const indent = /^([ \t]+)"/m.exec(raw)?.[1] ?? 2;
  const tail = !raw || raw.endsWith('\n') ? eol : '';
  return bom + JSON.stringify(data, null, indent).replace(/\n/g, eol) + tail;
}

/** 认得出是自己写的才删，用户自定义的同名条目不动 */
function isOurServer(entry: unknown): boolean {
  return JSON.stringify(entry ?? '').includes('jsoncut.mjs');
}

function upsertMcp(file: string, dryRun: boolean): Pick<SetupChange, 'action' | 'note'> {
  const current = readJsonFile(file);
  const data = current?.data ?? {};
  const existing = data.mcpServers?.jsoncut;
  if (existing && JSON.stringify(existing) === JSON.stringify(mcpServer())) return { action: 'unchanged' };
  data.mcpServers = { ...data.mcpServers, jsoncut: mcpServer() };
  if (!dryRun) {
    if (current && !existing) backup(file);
    write(file, formatJson(data, current?.raw ?? ''));
  }
  return { action: current ? 'update' : 'create' };
}

function removeMcp(file: string, dryRun: boolean): Pick<SetupChange, 'action' | 'note'> | null {
  // 文件里压根没提到我们就别报解析问题
  if (!readText(file)?.includes('jsoncut')) return null;
  const current = readJsonFile(file);
  if (!current || !isOurServer(current.data.mcpServers?.jsoncut)) return null;
  const data = current.data;
  delete data.mcpServers.jsoncut;
  if (!Object.keys(data.mcpServers).length) delete data.mcpServers;
  if (!dryRun) {
    if (!Object.keys(data).length && !fs.existsSync(`${file}.jsoncut.bak`)) deleteOrEmpty(file);
    else write(file, formatJson(data, current.raw));
  }
  return { action: 'remove' };
}

/** Claude Code 与 Codex 的配置由它们自己频繁读写或是 TOML，只给出要执行的内容 */
function manualMcp(id: string, ctx: Ctx, remove: boolean): SetupChange | null {
  if (id === 'claude') {
    const file = ctx.env.CLAUDE_CONFIG_DIR?.trim()
      ? path.join(path.resolve(ctx.env.CLAUDE_CONFIG_DIR.trim()), '.claude.json')
      : path.join(ctx.home, '.claude.json');
    let registered = false;
    try {
      registered = isOurServer(readJsonFile(file)?.data.mcpServers?.jsoncut);
    } catch {
      // 读不懂就当没注册，命令本身可重复执行
    }
    if (remove) {
      return registered
        ? { agent: id, file, action: 'unchanged', note: '请手动运行：claude mcp remove --scope user jsoncut' }
        : null;
    }
    return {
      agent: id,
      file,
      action: 'unchanged',
      note: registered
        ? 'MCP 已注册。'
        : `注册 MCP 请运行：claude mcp add --scope user jsoncut -- node "${binPath()}" mcp`,
    };
  }
  if (id === 'codex') {
    const file = path.join(envDir(ctx.env, 'CODEX_HOME', path.join(ctx.home, '.codex')), 'config.toml');
    let registered = false;
    try {
      registered = /^\s*\[mcp_servers\.jsoncut\]/m.test(readText(file) ?? '');
    } catch {
      // 同上
    }
    if (remove) {
      return registered
        ? { agent: id, file, action: 'unchanged', note: '请手动删除其中的 [mcp_servers.jsoncut] 段。' }
        : null;
    }
    const toml = `[mcp_servers.jsoncut]\ncommand = "node"\nargs = [${JSON.stringify(binPath())}, "mcp"]`;
    return {
      agent: id,
      file,
      action: 'unchanged',
      note: registered ? 'MCP 已注册。' : `注册 MCP 请把下面几行加进该文件：\n${toml}`,
    };
  }
  return null;
}

// ---------- 对外接口 ----------

function hasBlock(file: string): boolean {
  try {
    return findBlocks(readText(file) ?? '').spans.length > 0;
  } catch {
    return false;
  }
}

function hasMcp(file: string): boolean {
  try {
    return isOurServer(readJsonFile(file)?.data.mcpServers?.jsoncut);
  } catch {
    return false;
  }
}

export function listAgents(home?: string): AgentStatus[] {
  const ctx = context(home);
  return AGENTS.map((def) => {
    const p = def.paths(ctx.home, ctx.env);
    // 有记忆文件的以记忆为准；Cursor 只能靠 MCP
    const connected = p.memory ? hasBlock(p.memory) : hasMcp(p.mcpJson!);
    return {
      id: def.id,
      name: def.name,
      detected: isDir(p.dir),
      connected,
      files: p.memory ? [p.memory, ...(p.skill ? [p.skill] : [])] : [p.mcpJson!],
    };
  });
}

function pick(names: string[]): AgentDef[] {
  const picked = names.map((raw) => {
    const name = raw.trim().toLowerCase();
    const def = AGENTS.find((a) => a.id === name || a.aliases.includes(name));
    if (!def) throw new Error(`不认识的 AI「${raw}」。可选：${AGENTS.map((a) => a.id).join('、')}`);
    return def;
  });
  return [...new Set(picked)];
}

type Step = () => Pick<SetupChange, 'action' | 'note'> | null;

/** 一个文件出问题只记在它头上，不拖累其他 AI */
function attempt(changes: SetupChange[], agent: string, file: string, step: Step): void {
  try {
    const result = step();
    if (!result) return;
    changes.push({ agent, file, action: result.action, ...(result.note ? { note: result.note } : {}) });
  } catch (err) {
    changes.push({ agent, file, action: 'unchanged', note: (err as Error).message });
  }
}

function projectFile(projectDir: string): string {
  const dir = path.resolve(projectDir);
  if (!isDir(dir)) throw new Error(`项目目录不存在：${dir}`);
  return path.join(dir, 'AGENTS.md');
}

export function setupAgents(opts: SetupOptions = {}, home?: string): SetupChange[] {
  const ctx = context(home);
  const dryRun = Boolean(opts.dryRun);
  const project = opts.projectDir ? projectFile(opts.projectDir) : null;
  const targets = opts.agents?.length
    ? pick(opts.agents)
    : AGENTS.filter((a) => isDir(a.paths(ctx.home, ctx.env).dir));
  const body = template('memory.md');
  const changes: SetupChange[] = [];

  for (const def of targets) {
    const p = def.paths(ctx.home, ctx.env);
    if (p.memory) attempt(changes, def.id, p.memory, () => upsertBlock(p.memory!, body, dryRun));
    if (p.skill) attempt(changes, def.id, p.skill, () => upsertSkill(p.skill!, dryRun));
    if (opts.mcp) {
      if (p.mcpJson) attempt(changes, def.id, p.mcpJson, () => upsertMcp(p.mcpJson!, dryRun));
      const manual = manualMcp(def.id, ctx, false);
      if (manual) changes.push(manual);
    } else if (!p.memory && !project) {
      changes.push({
        agent: def.id,
        file: p.mcpJson!,
        action: 'unchanged',
        note: `${def.name} 没有可写的全局记忆文件：加 --mcp 注册工具，或用 --project <目录> 写进项目的 AGENTS.md。`,
      });
    }
  }
  if (project) attempt(changes, 'project', project, () => upsertBlock(project, body, dryRun));
  return changes;
}

/** 只移除 JsonCut 自己写入的内容，用户原有内容原样保留 */
export function removeAgents(opts: SetupOptions = {}, home?: string): SetupChange[] {
  const ctx = context(home);
  const dryRun = Boolean(opts.dryRun);
  // 不点名时全部检查一遍：当初点名装过的 AI 可能并没有被「检测到」
  const targets = opts.agents?.length ? pick(opts.agents) : AGENTS;
  const changes: SetupChange[] = [];

  for (const def of targets) {
    const p = def.paths(ctx.home, ctx.env);
    // Codex 的 override 文件可能是装完之后才出现的，两个都查
    const memories = def.id === 'codex'
      ? [path.join(p.dir, 'AGENTS.md'), path.join(p.dir, 'AGENTS.override.md')]
      : p.memory ? [p.memory] : [];
    for (const file of memories) attempt(changes, def.id, file, () => removeBlock(file, dryRun));
    if (p.skill) attempt(changes, def.id, p.skill, () => removeSkill(p.skill!, dryRun));
    if (p.mcpJson) attempt(changes, def.id, p.mcpJson, () => removeMcp(p.mcpJson!, dryRun));
    const manual = manualMcp(def.id, ctx, true);
    if (manual) changes.push(manual);
  }
  if (opts.projectDir) {
    const project = projectFile(opts.projectDir);
    attempt(changes, 'project', project, () => removeBlock(project, dryRun));
  }
  return changes;
}
