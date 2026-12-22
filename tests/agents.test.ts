import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listAgents, removeAgents, setupAgents } from '../cli/agents.ts';

// 所有用例都显式传临时 home：此时模块忽略 CLAUDE_CONFIG_DIR 等环境变量，碰不到真实主目录
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-agents-'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const at = (...p: string[]) => path.join(home, ...p);
const read = (...p: string[]) => fs.readFileSync(at(...p), 'utf-8');
const exists = (...p: string[]) => fs.existsSync(at(...p));
function put(rel: string, content: string | Buffer): string {
  const file = at(rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
const mkdir = (rel: string) => fs.mkdirSync(at(rel), { recursive: true });

function snapshot(dir = home): string[] {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

describe('检测与创建', () => {
  it('没装任何 AI 时什么都不创建', () => {
    assert.deepEqual(setupAgents({ mcp: true }, home), []);
    assert.deepEqual(removeAgents({}, home), []);
    assert.deepEqual(snapshot(), []);
    assert.ok(listAgents(home).every((a) => !a.detected && !a.connected));
  });

  it('只给检测到的 AI 写记忆，Claude 额外写技能', () => {
    mkdir('.claude');
    mkdir('.gemini');
    mkdir('.codeium/windsurf');
    mkdir('.config/opencode');
    const changes = setupAgents({}, home);
    assert.ok(changes.every((c) => c.action === 'create'));
    assert.match(read('.claude/CLAUDE.md'), /^<!-- jsoncut:start -->\n[\s\S]*jsoncut open[\s\S]*<!-- jsoncut:end -->\n$/);
    assert.match(read('.claude/skills/jsoncut/SKILL.md'), /^---\nname: jsoncut\ndescription: /);
    assert.ok(exists('.gemini/GEMINI.md'));
    assert.ok(exists('.codeium/windsurf/memories/global_rules.md'));
    assert.ok(exists('.config/opencode/AGENTS.md'));
    assert.ok(!exists('.codex'));
    assert.ok(!exists('.qwen'));
    const claude = listAgents(home).find((a) => a.id === 'claude')!;
    assert.ok(claude.detected && claude.connected);
    assert.equal(claude.files.length, 2);
  });

  it('记忆片段够短，且不残留占位符', () => {
    mkdir('.claude');
    setupAgents({}, home);
    const memory = read('.claude/CLAUDE.md');
    assert.ok(memory.trimEnd().split('\n').length <= 16);
    assert.ok(!memory.includes('{{'));
    assert.ok(!read('.claude/skills/jsoncut/SKILL.md').includes('{{'));
    assert.match(memory, /node ".*jsoncut\.mjs"/);
  });

  it('点名未检测到的 AI 时才创建目录，支持别名', () => {
    setupAgents({ agents: ['antigravity', 'qwen'] }, home);
    assert.ok(exists('.gemini/GEMINI.md'));
    assert.ok(exists('.qwen/QWEN.md'));
    assert.ok(!exists('.claude'));
    assert.throws(() => setupAgents({ agents: ['nope'] }, home), /不认识的 AI/);
  });

  it('dryRun 只报告不落盘', () => {
    put('.claude/CLAUDE.md', '原有内容\n');
    mkdir('.cursor');
    const before = snapshot();
    const changes = setupAgents({ dryRun: true, mcp: true }, home);
    assert.ok(changes.some((c) => c.action === 'update'));
    assert.ok(changes.some((c) => c.action === 'create'));
    assert.deepEqual(snapshot(), before);
    assert.equal(read('.claude/CLAUDE.md'), '原有内容\n');

    setupAgents({ mcp: true }, home);
    const installed = snapshot();
    assert.ok(removeAgents({ dryRun: true }, home).some((c) => c.action === 'remove'));
    assert.deepEqual(snapshot(), installed);
  });
});

describe('受管区块', () => {
  const originals: Record<string, string> = {
    '结尾有换行': '# 我的规则\n用中文回答。\n',
    '结尾无换行': '# 我的规则\n用中文回答。',
    '结尾多空行': '# 我的规则\n\n\n',
    'CRLF': '# 我的规则\r\n用中文回答。\r\n',
    'CRLF 无换行': '# 我的规则\r\n用中文回答。',
    'BOM': '\uFEFF# 我的规则\n',
    '空文件': '',
    '只有换行': '\n',
  };
  for (const [name, original] of Object.entries(originals)) {
    it(`安装后移除逐字节复原：${name}`, () => {
      put('.codex/AGENTS.md', original);
      setupAgents({}, home);
      assert.ok(read('.codex/AGENTS.md').startsWith(original));
      removeAgents({}, home);
      assert.equal(read('.codex/AGENTS.md'), original);
    });
  }

  it('CRLF 文件里插入的内容也用 CRLF', () => {
    put('.codex/AGENTS.md', 'a\r\nb\r\n');
    setupAgents({}, home);
    assert.ok(!/(^|[^\r])\n/.test(read('.codex/AGENTS.md')));
    assert.equal(setupAgents({}, home)[0].action, 'unchanged');
  });

  it('重复安装不改动，旧版区块原地升级，前后内容保留', () => {
    mkdir('.codex');
    put('.codex/AGENTS.md', '前\n\n<!-- jsoncut:start -->\n旧说明\n<!-- jsoncut:end -->\n\n后\n');
    assert.equal(setupAgents({}, home)[0].action, 'update');
    const text = read('.codex/AGENTS.md');
    assert.ok(text.startsWith('前\n\n<!-- jsoncut:start -->\n'));
    assert.ok(text.endsWith('<!-- jsoncut:end -->\n\n后\n'));
    assert.ok(!text.includes('旧说明'));
    assert.equal(setupAgents({}, home)[0].action, 'unchanged');
    assert.equal(read('.codex/AGENTS.md'), text);
    // 升级时改的是我们自己的内容，不产生备份
    assert.ok(!exists('.codex/AGENTS.md.jsoncut.bak'));
  });

  it('首次修改已有文件前备份，且只备份一次', () => {
    put('.codex/AGENTS.md', '第一版\n');
    setupAgents({}, home);
    assert.equal(read('.codex/AGENTS.md.jsoncut.bak'), '第一版\n');
    removeAgents({}, home);
    put('.codex/AGENTS.md', '第二版\n');
    setupAgents({}, home);
    assert.equal(read('.codex/AGENTS.md.jsoncut.bak'), '第一版\n');
  });

  it('自己新建的文件移除后删掉，用户后来加了内容则保留', () => {
    mkdir('.claude');
    mkdir('.qwen');
    setupAgents({}, home);
    setupAgents({}, home);
    fs.appendFileSync(at('.qwen/QWEN.md'), '我后来加的\n');
    removeAgents({}, home);
    assert.ok(!exists('.claude/CLAUDE.md'));
    assert.ok(!exists('.claude/skills/jsoncut'));
    assert.match(read('.qwen/QWEN.md'), /我后来加的/);
    assert.ok(!read('.qwen/QWEN.md').includes('jsoncut'));
  });

  for (const [name, original] of [
    ['只有 start', '前\n<!-- jsoncut:start -->\n用户的重要内容\n'],
    ['只有 end', '前\n<!-- jsoncut:end -->\n用户的重要内容\n'],
  ]) {
    it(`残缺标记不吞用户内容：${name}`, () => {
      put('.codex/AGENTS.md', original);
      const [change] = setupAgents({}, home);
      assert.equal(change.action, 'update');
      assert.match(change.note!, /不成对/);
      assert.ok(read('.codex/AGENTS.md').startsWith(original));
      assert.equal(setupAgents({}, home)[0].action, 'unchanged');
      removeAgents({}, home);
      assert.equal(read('.codex/AGENTS.md'), original);
    });
  }

  it('句子里提到标记不算区块', () => {
    const original = '区块用 `<!-- jsoncut:start -->` 与 `<!-- jsoncut:end -->` 包裹。\n';
    put('.codex/AGENTS.md', original);
    setupAgents({}, home);
    removeAgents({}, home);
    assert.equal(read('.codex/AGENTS.md'), original);
  });

  it('非 UTF-8 文件原样跳过', () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]);
    put('.codex/AGENTS.md', gbk);
    mkdir('.qwen');
    const changes = setupAgents({}, home);
    assert.match(changes.find((c) => c.agent === 'codex')!.note!, /UTF-8/);
    assert.equal(changes.find((c) => c.agent === 'qwen')!.action, 'create');
    assert.deepEqual(fs.readFileSync(at('.codex/AGENTS.md')), gbk);
  });

  it('软链接写到真实目标，链接本身保留', (t) => {
    const real = put('dotfiles/CLAUDE.md', '我的\n');
    mkdir('.claude');
    try {
      fs.symlinkSync(real, at('.claude/CLAUDE.md'));
    } catch {
      return t.skip('当前系统不允许创建软链接');
    }
    setupAgents({}, home);
    assert.ok(fs.lstatSync(at('.claude/CLAUDE.md')).isSymbolicLink());
    assert.match(read('dotfiles/CLAUDE.md'), /jsoncut:start/);
    removeAgents({}, home);
    assert.ok(fs.lstatSync(at('.claude/CLAUDE.md')).isSymbolicLink());
    assert.equal(read('dotfiles/CLAUDE.md'), '我的\n');
  });

  it('Codex 优先写非空的 override 文件', () => {
    put('.codex/AGENTS.override.md', '覆盖规则\n');
    setupAgents({}, home);
    assert.match(read('.codex/AGENTS.override.md'), /jsoncut:start/);
    assert.ok(!exists('.codex/AGENTS.md'));
    removeAgents({}, home);
    assert.equal(read('.codex/AGENTS.override.md'), '覆盖规则\n');
  });

  it('不覆盖、不删除用户自己写的同名技能', () => {
    put('.claude/skills/jsoncut/SKILL.md', '我自己的技能\n');
    const skill = setupAgents({}, home).find((c) => c.file.endsWith('SKILL.md'))!;
    assert.equal(skill.action, 'unchanged');
    removeAgents({}, home);
    assert.equal(read('.claude/skills/jsoncut/SKILL.md'), '我自己的技能\n');
  });
});

describe('项目模式与 MCP', () => {
  it('projectDir 写项目 AGENTS.md，可撤销', () => {
    mkdir('proj');
    mkdir('.cursor');
    const changes = setupAgents({ projectDir: at('proj') }, home);
    assert.deepEqual(changes.map((c) => c.agent), ['project']);
    assert.match(read('proj/AGENTS.md'), /jsoncut open/);
    removeAgents({ projectDir: at('proj') }, home);
    assert.ok(!exists('proj/AGENTS.md'));
    assert.throws(() => setupAgents({ projectDir: at('没有这个目录') }, home), /不存在/);
  });

  it('不带 --mcp 时提示 Cursor 需要怎么做', () => {
    mkdir('.cursor');
    const [change] = setupAgents({}, home);
    assert.match(change.note!, /--mcp/);
    assert.ok(!exists('.cursor/mcp.json'));
  });

  it('写入 Cursor / Gemini 的 JSON，保留其他配置，可撤销', () => {
    mkdir('.cursor');
    put('.gemini/settings.json', '{\r\n    "theme": "dark",\r\n    "mcpServers": { "other": { "command": "x" } }\r\n}\r\n');
    setupAgents({ mcp: true }, home);
    const cursor = JSON.parse(read('.cursor/mcp.json'));
    assert.equal(cursor.mcpServers.jsoncut.command, 'node');
    assert.equal(cursor.mcpServers.jsoncut.args[1], 'mcp');
    const gemini = read('.gemini/settings.json');
    assert.match(gemini, /\r\n    "theme"/);
    assert.equal(JSON.parse(gemini).mcpServers.other.command, 'x');
    assert.ok(exists('.gemini/settings.json.jsoncut.bak'));
    assert.ok(listAgents(home).find((a) => a.id === 'cursor')!.connected);
    assert.ok(setupAgents({ mcp: true }, home).every((c) => c.action === 'unchanged'));

    removeAgents({}, home);
    assert.ok(!exists('.cursor/mcp.json'));
    const after = JSON.parse(read('.gemini/settings.json'));
    assert.deepEqual(after, { theme: 'dark', mcpServers: { other: { command: 'x' } } });
  });

  it('JSON 损坏时不动原文件并说明原因', () => {
    const broken = '{ // 注释\n  "mcpServers": {} }\n';
    put('.cursor/mcp.json', broken);
    const [change] = setupAgents({ mcp: true }, home);
    assert.equal(change.action, 'unchanged');
    assert.match(change.note!, /JSON/);
    assert.equal(read('.cursor/mcp.json'), broken);
    assert.doesNotThrow(() => removeAgents({}, home));
    assert.equal(read('.cursor/mcp.json'), broken);
  });

  it('Claude 与 Codex 只给出命令，不改它们的配置', () => {
    put('.claude.json', '{"numStartups":3}');
    mkdir('.claude');
    put('.codex/config.toml', 'model = "x"\n');
    const changes = setupAgents({ mcp: true }, home);
    assert.match(changes.find((c) => c.file.endsWith('.claude.json'))!.note!, /claude mcp add --scope user jsoncut/);
    assert.match(changes.find((c) => c.file.endsWith('config.toml'))!.note!, /\[mcp_servers\.jsoncut\]/);
    assert.equal(read('.claude.json'), '{"numStartups":3}');
    assert.equal(read('.codex/config.toml'), 'model = "x"\n');
  });
});
