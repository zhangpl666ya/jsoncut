import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 用假声卡跑录屏器原样的收音代码（tests/recorder-audio.cs）；不碰真的声音设备 */
const csc = path.join(process.env.WINDIR ?? '', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

describe('录屏器收音', { skip: !fs.existsSync(csc) && '需要 Windows 自带的 C# 编译器' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsoncut-audio-'));
  const got: Record<string, number> = {};

  before(() => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'recorder', 'JsonCutRec.cs'), 'utf8');
    const open = source.replace('static class JsonCutRec', 'static partial class JsonCutRec');
    assert.notEqual(open, source);
    fs.writeFileSync(path.join(tmp, 'rec.cs'), open);
    const exe = path.join(tmp, 'audio.exe');
    execFileSync(csc, ['/nologo', '/codepage:65001', '/platform:x64', '/optimize+', '/warn:0', '/main:RecorderAudioTest', `/out:${exe}`,
      '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', path.join(tmp, 'rec.cs'), path.resolve(import.meta.dirname, 'recorder-audio.cs')], { encoding: 'utf8' });
    for (const line of execFileSync(exe, { encoding: 'utf8' }).trim().split(/\r?\n/)) {
      const [name, value] = line.split('=');
      got[name] = Number(value);
    }
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  test('声卡的采样钟和电脑的有偏差：录十分钟没有断口，也不会越录越偏', () => {
    for (const ppm of [0, 50, -50, 300, -300]) {
      assert.equal(got[`采样钟偏${ppm}断口`], 0, `${ppm} ppm`);
      assert.ok(got[`采样钟偏${ppm}偏移`] < 2, `${ppm} ppm 时最多偏 ${got[`采样钟偏${ppm}偏移`]} 毫秒`);
    }
  });

  test('驱动给的时间戳或标记不准：声音照样连着', () => {
    assert.equal(got['时间戳错一次断口'], 0);
    assert.equal(got['每段都标断开断口'], 0);
    assert.equal(got['时间戳不可信断口'], 0);
  });

  test('麦克风真的断过：后面回到正确的位置，断口两头不「咔」，也不会叠出重音', () => {
    for (const flag of [0, 1]) {
      assert.ok(got[`断流后偏移${flag}`] < 0.1, `偏了 ${got[`断流后偏移${flag}`]} 毫秒`);
      assert.equal(got[`断流中响度${flag}`], 0);
    }
    assert.equal(got['断流两头断口'], 0);
    assert.ok(got['时间戳退回响度'] <= 8000, `响度 ${got['时间戳退回响度']}`);
    assert.ok(got['时间戳退回后偏移'] < 2);
    assert.ok(got['断流后旧采样响度'] < 1000, `响度 ${got['断流后旧采样响度']}`);
  });

  test('录制中开关麦克风没有「咔」声，中间的声音不变轻', () => {
    assert.equal(got['开关麦克风断口'], 0);
    assert.equal(got['开关麦克风响度'], 8000);
  });

  test('系统声音一个采样都不改，停顿之后马上归位', () => {
    assert.equal(got['系统声音走样'], 0);
    assert.equal(got['系统声音间隙响度'], 0);
  });
});
