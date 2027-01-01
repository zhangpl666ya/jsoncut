import type { Command } from '../types.ts';
import { batch } from './batch.ts';
import { add, notes, reframe, rm, set, silence, split, subs, text } from './edit.ts';
import { exportVideo } from './export.ts';
import { check, newProject, open, status } from './project.ts';
import { record, windows } from './record.ts';
import { rough } from './rough.ts';
import { scene } from './scene.ts';
import { doctor, guide, setup, uninstall, version } from './system.ts';
import { frame, sheet } from './view.ts';

export interface CommandSpec {
  run: Command;
  /** 要带值的选项 */
  values?: string[];
  /** 开关型选项 */
  bools?: string[];
  /** 最多接受的位置参数个数，省略 = 不限 */
  maxPos?: number;
}

export const COMMANDS: Record<string, CommandSpec> = {
  open: { run: open, bools: ['no-window'] },
  new: { run: newProject, values: ['title', 'size', 'fps', 'bg'], bools: ['open', 'force', 'no-window'], maxPos: 1 },
  add: { run: add, values: ['at', 'for', 'trim', 'track', 'volume'], bools: ['insert'] },
  text: { run: text, values: ['at', 'for', 'preset', 'x', 'y', 'in', 'out', 'track'] },
  set: { run: set, bools: ['ripple'] },
  rm: { run: rm, bools: ['ripple'] },
  split: { run: split, maxPos: 2 },
  batch: { run: batch, bools: ['dry-run'], maxPos: 1 },
  status: { run: status, maxPos: 0 },
  check: { run: check, maxPos: 0 },
  frame: { run: frame, values: ['output', 'width'] },
  sheet: { run: sheet, values: ['count', 'output'], maxPos: 0 },
  notes: { run: notes, values: ['at'] },
  scene: { run: scene, values: ['for', 'at', 'props', 'props-file', 'name', 'output'], bools: ['force', 'insert'], maxPos: 3 },
  subs: { run: subs, values: ['preset', 'offset', 'track', 'output'], maxPos: 2 },
  silence: { run: silence, values: ['threshold', 'min', 'padding'], bools: ['dry-run'], maxPos: 1 },
  reframe: { run: reframe, values: ['mode', 'output'], maxPos: 1 },
  windows: { run: windows, maxPos: 0 },
  record: { run: record, values: ['window', 'for', 'at', 'output', 'fps'], bools: ['screen', 'no-import', 'no-cursor', 'no-audio', 'mic', 'no-ball'], maxPos: 1 },
  rough: { run: rough, values: ['output', 'story', 'names', 'ai', 'light-model', 'strong-model', 'minutes'], bools: ['detach', 'no-caption-check', 'no-preview'] },
  export: { run: exportVideo, values: ['output', 'preset'], bools: ['force'] },
  setup: { run: setup, values: ['agent'], bools: ['dry-run', 'mcp'], maxPos: 0 },
  uninstall: { run: uninstall, values: ['agent'], bools: ['dry-run', 'mcp'], maxPos: 0 },
  doctor: { run: doctor, maxPos: 0 },
  guide: { run: guide, maxPos: 0 },
  version: { run: version, maxPos: 0 },
};
