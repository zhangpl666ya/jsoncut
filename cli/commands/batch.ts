import fs from 'node:fs';
import path from 'node:path';
import { parseJson, resolveProjectPath, writeOnce } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command, Input, Output } from '../types.ts';
import { bool, didYouMean, requireFile } from '../util.ts';
import { add, reframe, rm, set, silence, split, subs, text } from './edit.ts';

type Op = Record<string, any>;

interface OpSpec {
  run: Command;
  pos(op: Op): unknown[];
  /** 字段名 → 命令行选项名 */
  flags?: Record<string, string>;
  /** 选项之外的字段 */
  fields?: string[];
  required?: string[];
}

const list = (value: unknown): unknown[] => [value ?? []].flat();

/** 写惯命令行的 AI 会顺手写 for，两种都认 */
const DURATION = { duration: 'for', for: 'for' };

const OPS: Record<string, OpSpec> = {
  add: {
    run: add,
    pos: (op) => list(op.files ?? op.file),
    fields: ['files', 'file'],
    flags: { at: 'at', insert: 'insert', ...DURATION, trim: 'trim', track: 'track', volume: 'volume' },
  },
  text: {
    run: text,
    pos: (op) => [op.text],
    fields: ['text'],
    flags: { at: 'at', ...DURATION, preset: 'preset', x: 'x', y: 'y', in: 'in', out: 'out', track: 'track' },
    required: ['text'],
  },
  set: {
    run: set,
    pos: (op) => [op.id, ...Object.entries(op.values ?? {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`)],
    fields: ['id', 'values'],
    flags: { ripple: 'ripple' },
    required: ['id', 'values'],
  },
  rm: { run: rm, pos: (op) => list(op.ids ?? op.id), fields: ['ids', 'id'], flags: { ripple: 'ripple' } },
  split: { run: split, pos: (op) => [op.id, op.at], fields: ['id', 'at'], required: ['id', 'at'] },
  subs_import: {
    run: subs,
    pos: (op) => ['import', op.file],
    fields: ['file'],
    flags: { preset: 'preset', offset: 'offset', track: 'track' },
    required: ['file'],
  },
  subs_export: { run: subs, pos: () => ['export'], flags: { output: 'output' } },
  silence: {
    run: silence,
    pos: (op) => [op.id],
    fields: ['id'],
    flags: { threshold: 'threshold', min: 'min', padding: 'padding', dryRun: 'dry-run' },
    required: ['id'],
  },
  reframe: { run: reframe, pos: (op) => [op.size], fields: ['size'], flags: { mode: 'mode', output: 'output' }, required: ['size'] },
};

/** 命令行帮助和 MCP 工具说明共用 */
export const OPS_HELP = `{"op":"add","files":[...],"at"?,"insert"?,"duration"?,"trim"?,"volume"?,"track"?}
{"op":"text","text","at"?,"duration"?,"preset"?,"x"?,"y"?,"in"?,"out"?,"track"?}    preset：clean dark bold title minimal
{"op":"set","id","values":{"transform.scale":1.1,"keyframes.scale":"0:1 1.2:1.6"},"ripple"?}
{"op":"rm","ids":[...],"ripple"?}
{"op":"split","id","at"}
{"op":"silence","id","threshold"?,"min"?,"padding"?}
{"op":"subs_import","file","preset"?,"offset"?,"track"?}  {"op":"subs_export","output"?}
{"op":"reframe","size","mode"?,"output"?}
时间单位秒。任何一项加 "as":"名字"，后面的 id 就能写 "$名字" 指它产生的片段（多个时 "$名字.2" 指第二个）。`;

function checkOp(op: unknown, n: number): void {
  if (!op || typeof op !== 'object' || Array.isArray(op)) throw new CliError(`第 ${n} 个操作不是 JSON 对象`);
  const { op: name, as: alias } = op as Op;
  const spec = Object.hasOwn(OPS, String(name)) ? OPS[name] : undefined;
  if (!spec) throw new CliError(`第 ${n} 个操作：没有操作 ${name}`, didYouMean(String(name), Object.keys(OPS)));
  const known = ['op', 'as', ...(spec.fields ?? []), ...Object.keys(spec.flags ?? {})];
  for (const key of Object.keys(op)) {
    if (!known.includes(key)) throw new CliError(`第 ${n} 个操作（${name}）没有字段 ${key}`, didYouMean(key, known));
  }
  for (const key of spec.required ?? []) {
    if ((op as Op)[key] === undefined || (op as Op)[key] === null) throw new CliError(`第 ${n} 个操作（${name}）缺少 ${key}`);
  }
  if (alias !== undefined && !(typeof alias === 'string' && /^[\p{L}\p{N}_-]+$/u.test(alias))) {
    throw new CliError(`第 ${n} 个操作的 as 只能用文字、数字、_ 和 -，收到「${alias}」`);
  }
}

function resolveRef(id: unknown, names: Map<string, string[]>): unknown {
  if (typeof id !== 'string' || !id.startsWith('$')) return id;
  const [name, nth = '1'] = id.slice(1).split('.');
  const ids = names.get(name);
  if (!ids) throw new CliError(`${id} 没有对应的片段`, `前面的操作要先写 "as":"${name}"`);
  const hit = ids[Number(nth) - 1];
  if (!hit) throw new CliError(`${id} 不存在`, `「${name}」只产生了 ${ids.length} 个片段`);
  return hit;
}

function toInput(spec: OpSpec, op: Op, base: Pick<Input, 'cwd' | 'progress'>, project: string): Input {
  const flags: Input['flags'] = { project };
  for (const [field, flag] of Object.entries(spec.flags ?? {})) {
    const v = op[field];
    if (v === undefined || v === null || v === false) continue;
    flags[flag] = v === true ? true : String(v);
  }
  return { ...base, useCwdProject: false, flags, pos: spec.pos(op).map(String) };
}

/** 一批操作要么全部写入要么什么都不写，省得 AI 猜改到哪一步了 */
export async function runBatch(ops: unknown, ctx: { project: string; cwd: string; dryRun?: boolean; progress: Input['progress'] }): Promise<Output> {
  if (!Array.isArray(ops) || !ops.length) throw new CliError('没有要执行的操作', '需要非空的 JSON 数组，每项形如 {"op":"text","text":"标题","at":0}');
  ops.forEach((op, i) => checkOp(op, i + 1));

  const results = await writeOnce(async () => {
    const outputs: Output[] = [];
    const names = new Map<string, string[]>();
    for (const [i, raw] of (ops as Op[]).entries()) {
      const spec = OPS[raw.op];
      try {
        const op = { ...raw };
        if (op.id !== undefined) op.id = resolveRef(op.id, names);
        if (op.ids !== undefined) op.ids = [op.ids].flat().map((id: unknown) => resolveRef(id, names));
        const output = await spec.run(toInput(spec, op, ctx, ctx.project));
        if (raw.as) names.set(raw.as, (output.data.clipIds as string[] | undefined) ?? []);
        outputs.push(output);
      } catch (err) {
        const e = err as CliError;
        throw new CliError(`第 ${i + 1} 个操作（${raw.op}）失败，这批修改都没有写入：${e.message}`, e.hint, { ...e.data, failedOp: i + 1 });
      }
    }
    return outputs;
  }, { dryRun: ctx.dryRun });

  return {
    data: { project: ctx.project, ...(ctx.dryRun ? { dryRun: true } : {}), results: results.map((r) => r.data) },
    text: [
      // 每步都重复「已写入」没有意义
      ...results.map((r, i) => `${i + 1}. ${r.text.replace(/\n已写入 .*/, '')}`),
      ctx.dryRun ? `预演：${results.length} 个操作都能执行（未写盘，新片段的 id 以正式执行为准）` : `${results.length} 个操作已一次写入 ${ctx.project}`,
    ].join('\n'),
  };
}

export const batch: Command = async (input) => {
  const [file] = input.pos;
  if (!file) throw new CliError('缺少操作文件', 'jsoncut batch ops.json，或用 - 从标准输入读');
  const raw = file === '-' ? fs.readFileSync(0, 'utf-8') : fs.readFileSync(requireFile(input, file), 'utf-8');
  const ops = parseJson<any>(raw, file === '-' ? '标准输入' : path.resolve(input.cwd, file));
  const project = await resolveProjectPath(input);
  return runBatch(Array.isArray(ops) ? ops : ops?.ops, { project, cwd: input.cwd, dryRun: bool(input, 'dry-run'), progress: input.progress });
};
