import { closeBrowser } from '../server/browser.ts';
import { COMMANDS } from './commands/registry.ts';
import type { CommandSpec } from './commands/registry.ts';
import { HELP, OVERVIEW } from './help.ts';
import { runMcp } from './mcp.ts';
import { CliError } from './types.ts';
import type { Input } from './types.ts';
import { closest, didYouMean } from './util.ts';

const ALIASES: Record<string, string> = { o: 'output', h: 'help', p: 'project', v: 'version' };

function parseArgs(argv: string[], spec: CommandSpec): { pos: string[]; flags: Input['flags'] } {
  const values = new Set(['project', ...(spec.values ?? [])]);
  const bools = new Set(['json', 'help', ...(spec.bools ?? [])]);
  const pos: string[] = [];
  const flags: Input['flags'] = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    // 单横线后面跟数字的是负数，不是选项
    if (!/^--?[a-zA-Z]/.test(arg)) {
      pos.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    let name = (eq < 0 ? arg : arg.slice(0, eq)).replace(/^--?/, '');
    if (!arg.startsWith('--')) name = ALIASES[name] ?? name;
    // text 的 --out 是出场动画；其他命令里 --out 当作 --output
    if (name === 'out' && !values.has('out') && values.has('output')) name = 'output';
    if (bools.has(name)) {
      flags[name] = eq < 0 ? true : arg.slice(eq + 1);
    } else if (values.has(name)) {
      const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined) throw new CliError(`--${name} 后面缺少值`);
      flags[name] = value;
    } else {
      const hit = closest(name, [...values, ...bools]);
      throw new CliError(`不认识的选项 ${arg}`, hit ? `你是不是想用 --${hit}？` : '用 --help 查看可用选项');
    }
  }
  return { pos, flags };
}

function print(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes('--json');
  // 依赖模块的日志不能混进结果里
  if (json || argv[0] === 'mcp') console.log = console.info = console.debug = console.error.bind(console);

  let name = '';
  try {
    const index = argv.findIndex((a) => !a.startsWith('-'));
    if (index < 0 && (argv.includes('--version') || argv.includes('-v'))) return main(json ? ['version', '--json'] : ['version']);
    if (index < 0) {
      const stray = argv.find((a) => !['--help', '-h', '--json'].includes(a));
      if (stray) throw new CliError(`不认识的选项 ${stray}`, '运行 jsoncut --help 查看命令');
      print(json ? JSON.stringify({ ok: true, help: OVERVIEW }) : OVERVIEW);
      return 0;
    }
    name = argv[index];
    const rest = [...argv.slice(0, index), ...argv.slice(index + 1)];

    if (name === 'help') {
      const topic = rest.find((a) => !a.startsWith('-'));
      const text = (topic && HELP[topic]) || OVERVIEW;
      print(json ? JSON.stringify({ ok: true, help: text }) : text);
      return 0;
    }
    if (name === 'mcp') {
      if (rest.includes('--help') || rest.includes('-h')) {
        print(HELP.mcp);
        return 0;
      }
      await runMcp();
      return 0;
    }
    const spec = COMMANDS[name];
    if (!spec) {
      const names = [...Object.keys(COMMANDS), 'mcp'];
      throw new CliError(`没有命令 ${name}`, didYouMean(name, names, (s) => `jsoncut ${s}`));
    }
    if (rest.includes('--help') || rest.includes('-h')) {
      print(json ? JSON.stringify({ ok: true, help: HELP[name] }) : HELP[name]);
      return 0;
    }
    const { pos, flags } = parseArgs(rest, spec);
    if (spec.maxPos !== undefined && pos.length > spec.maxPos) {
      throw new CliError(`多余的参数：${pos.slice(spec.maxPos).join(' ')}`, `含空格的值要加引号；用法见 jsoncut ${name} --help`);
    }
    const output = await spec.run({
      pos,
      flags,
      cwd: process.cwd(),
      useCwdProject: true,
      progress: (message) => process.stderr.write(`${message}\n`),
    });
    const code = output.exitCode ?? 0;
    print(json ? JSON.stringify({ ok: code === 0, ...output.data }) : output.text);
    return code;
  } catch (err) {
    const e = err as CliError;
    const hint = e.hint ?? (HELP[name] ? `用法见 jsoncut ${name} --help` : undefined);
    if (json) print(JSON.stringify({ ok: false, error: e.message, hint, ...e.data }));
    else process.stderr.write(`错误：${e.message}\n${hint ? `→ ${hint}\n` : ''}`);
    return 1;
  }
}

const code = await main(process.argv.slice(2));
await closeBrowser();
// 依赖模块可能留着定时器或监听，输出写完就直接结束
process.stdout.write('', () => process.exit(code));
