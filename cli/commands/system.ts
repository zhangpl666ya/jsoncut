import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findBrowser } from '../../server/browser.ts';
import { getFfmpegPath } from '../../server/ffmpeg.ts';
import { ROOT_DIR, getDataDir, getVersion } from '../../server/paths.ts';
import { getRecorderSupport } from '../../server/recorder.ts';
import { listAgents, removeAgents, setupAgents } from '../agents.ts';
import type { SetupChange, SetupOptions } from '../agents.ts';
import { getRunningServer } from '../client.ts';
import { CliError } from '../types.ts';
import type { Command, Input } from '../types.ts';
import { bool, didYouMean, resolvePath, str } from '../util.ts';

function setupOptions(input: Input): SetupOptions {
  const agents = str(input, 'agent')?.split(/[,，]/).map((a) => a.trim()).filter(Boolean);
  const dir = str(input, 'project');
  return {
    agents,
    dryRun: bool(input, 'dry-run'),
    mcp: bool(input, 'mcp'),
    projectDir: dir ? resolvePath(input, dir) : undefined,
  };
}

const ACTION: Record<SetupChange['action'], string> = { create: '新建', update: '更新', unchanged: '无变化', remove: '移除' };

// note 里是跳过原因和需要用户手动执行的命令，必须原样给到
const changeLines = (changes: SetupChange[]) =>
  changes.map((c) => `${c.agent}  ${ACTION[c.action]}  ${c.file}${c.note ? `\n    ${c.note.replace(/\n/g, '\n    ')}` : ''}`);

const changed = (changes: SetupChange[]) => changes.some((c) => c.action !== 'unchanged');

/** 名字和别名由 agents.ts 校验，这里只在它报错时补一个最接近的候选 */
function withSuggestion<T>(options: SetupOptions, run: () => T): T {
  try {
    return run();
  } catch (err) {
    const message = (err as Error).message;
    const known = listAgents().map((a) => a.id);
    const bad = options.agents?.find((a) => message.includes(`「${a}」`));
    throw bad ? new CliError(message, didYouMean(bad, known)) : err;
  }
}

export const setup: Command = async (input) => {
  const options = setupOptions(input);
  const changes = withSuggestion(options, () => setupAgents(options));
  if (!changes.length) {
    return {
      data: { changes, dryRun: options.dryRun },
      text: `没有检测到支持的 AI。用 --agent <id> 指定（${listAgents().map((a) => a.id).join('、')}），或 --project <目录> 写进该目录的 AGENTS.md`,
    };
  }
  return {
    data: { changes, dryRun: options.dryRun },
    text: [
      !changed(changes) ? '没有改动任何文件：' : options.dryRun ? '预演（未写盘），将改动：' : '已接入，改动如下：',
      ...changeLines(changes),
      options.dryRun || !changed(changes) ? '' : '撤销：jsoncut uninstall（只删 JsonCut 写入的内容）。新开的 AI 会话起生效。',
    ]
      .filter(Boolean)
      .join('\n'),
  };
};

export const uninstall: Command = async (input) => {
  const options = setupOptions(input);
  const changes = withSuggestion(options, () => removeAgents(options));
  return {
    data: { changes, dryRun: options.dryRun },
    text: changes.length
      ? [!changed(changes) ? '没有改动任何文件：' : options.dryRun ? '预演（未写盘），将改动：' : '已撤销接入：', ...changeLines(changes)].join('\n')
      : '没有找到 JsonCut 写入过的内容',
  };
};

interface Check {
  name: string;
  ok: boolean;
  /** 缺了也能剪辑导出的项目 */
  optional?: boolean;
  detail: string;
  fix?: string;
}

export const doctor: Command = async () => {
  const checks: Check[] = [];
  const major = Number(process.versions.node.split('.')[0]);
  checks.push({ name: 'Node.js', ok: major >= 20, detail: process.versions.node, fix: '安装 Node 20 或更高版本' });

  const ffmpeg = getFfmpegPath();
  const probe = spawnSync(ffmpeg, ['-version'], { encoding: 'utf-8', windowsHide: true, timeout: 10_000 });
  checks.push({
    name: 'FFmpeg',
    ok: probe.status === 0,
    detail: probe.status === 0 ? ffmpeg : '无法运行',
    fix: `在 ${ROOT_DIR} 运行 npm ci，或设环境变量 FFMPEG_PATH`,
  });

  const browser = findBrowser();
  checks.push({
    name: '浏览器内核',
    ok: Boolean(browser),
    detail: browser || '未找到（代码镜头、字幕渲染不可用）',
    fix: '安装 Edge 或 Chrome，或设环境变量 JSONCUT_BROWSER',
  });

  try {
    const recorder = await getRecorderSupport();
    checks.push({
      name: '录屏',
      ok: recorder.native,
      optional: true,
      detail: recorder.native ? recorder.engine : recorder.reason || '不支持按窗口录制',
      fix: '见上面的原因；界面里仍可用浏览器方式录屏',
    });
  } catch (err) {
    checks.push({ name: '录屏', ok: false, optional: true, detail: (err as Error).message });
  }

  const exe = path.join(ROOT_DIR, 'app', 'JsonCut.exe');
  const hasUi = fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'));
  checks.push({
    name: '窗口程序',
    ok: hasUi,
    detail: !hasUi
      ? '界面尚未构建'
      : process.platform === 'win32' && fs.existsSync(exe)
        ? exe
        : '用系统浏览器打开界面',
    fix: `在 ${ROOT_DIR} 运行 npm run build:all`,
  });

  const dataDir = getDataDir();
  let writable = true;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.accessSync(dataDir, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  checks.push({ name: '数据目录', ok: writable, detail: dataDir, fix: '设环境变量 JSONCUT_DATA_DIR 指向可写目录' });

  const server = await getRunningServer();
  const agents = listAgents();
  const lines = checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.name}：${c.detail}${c.ok || !c.fix ? '' : `\n    修法：${c.fix}`}`);
  lines.push(server ? `✓ 服务运行中：${server.url}（${server.projectPath}）` : '· 服务未运行（需要时自动启动）');
  for (const a of agents.filter((x) => x.detected || x.connected)) {
    lines.push(`${a.connected ? '✓' : '✗'} ${a.name}：${a.connected ? '已接入' : `未接入\n    修法：jsoncut setup --agent ${a.id}`}`);
  }
  return {
    data: { version: getVersion(), checks, server, agents },
    text: lines.join('\n'),
    exitCode: checks.some((c) => !c.ok && !c.optional) ? 1 : 0,
  };
};

export const guide: Command = async () => {
  const file = path.join(ROOT_DIR, 'agent', 'guide.md');
  if (!fs.existsSync(file)) throw new CliError(`缺少说明文件：${file}`, '重新安装 JsonCut');
  const content = fs.readFileSync(file, 'utf-8');
  return { data: { file, guide: content }, text: content };
};

export const version: Command = async () => ({ data: { version: getVersion() }, text: getVersion() });
