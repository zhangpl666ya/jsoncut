import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { loadProject, saveProject, writeOnce } from '../cli/project-file.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-batch-'));
const file = path.join(dir, 'project.json');
const write = (title: string, tracks: unknown[] = []) => fs.writeFileSync(file, JSON.stringify({ meta: { title }, assets: {}, tracks }));
const title = () => JSON.parse(fs.readFileSync(file, 'utf-8')).meta.title;
const append = (s: string) => {
  const { project } = loadProject(file);
  project.meta.title += s;
  saveProject(file, project);
};

after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('后一步读得到前一步的结果，做完之前磁盘不变', async () => {
  write('a');
  await writeOnce(async () => {
    append('b');
    append('c');
    assert.equal(title(), 'a');
  });
  assert.equal(title(), 'abc');
});

test('中途被别处改过：按新内容重算，两边的修改都在', async () => {
  write('a');
  let runs = 0;
  await writeOnce(async () => {
    append('+AI');
    if (++runs === 1) write('用户');
  });
  assert.equal(runs, 2);
  assert.equal(title(), '用户+AI');
});

test('一直被改就放弃，不盖掉别人的内容', async () => {
  write('a');
  let n = 0;
  await assert.rejects(writeOnce(async () => {
    append('+AI');
    write(`用户${++n}`);
  }), /没有写入/);
  assert.equal(title(), '用户3');
});

test('出错后恢复正常写盘', async () => {
  write('a');
  await assert.rejects(writeOnce(async () => {
    append('b');
    throw new Error('x');
  }));
  assert.equal(title(), 'a');
  append('c');
  assert.equal(title(), 'ac');
});
