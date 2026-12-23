import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProject } from '../server/load-project.ts';
import { validateProject } from '../server/validate.ts';

const good = () => ({
  version: '1.0',
  meta: { title: 't', width: 1920, height: 1080, fps: 30, background: '#000', extra: 1 },
  assets: { s: { type: 'video', src: './s.mp4', duration: 4, scene: { src: 'template:title', duration: 4, props: { title: 'a' } } } },
  tracks: [
    { id: 'v', type: 'video', name: '主', clips: [{ id: 'c1', assetId: 's', start: 0, duration: 4, transform: { scale: 1.2 }, mask: { type: 'circle' }, keyframes: { x: [{ t: 0, v: 1 }] }, note: '自定义' }] },
    { id: 't', type: 'text', name: '字', clips: [{ id: 't1', text: '你好', start: 0, duration: 2, style: { fontSize: 40, color: '#fff' }, animation: { in: 'rise' } }] },
  ],
  annotations: [{ id: 'n1', time: 1, text: '改', resolved: false }],
  markers: [{ time: 1 }],
});

test('写对的工程原样保留，包括不认识的字段；带 BOM 也能读', () => {
  assert.deepEqual(parseProject(JSON.stringify(good())), good());
  assert.deepEqual(parseProject('\uFEFF' + JSON.stringify(good())), good());
});

test('写坏任意一个字段都读得进来，时间都是能用的数字', () => {
  const visit = (o: any, path: string[]): string[][] =>
    Object.keys(o).flatMap((k) => [[...path, k], ...(o[k] && typeof o[k] === 'object' ? visit(o[k], [...path, k]) : [])]);
  let refused = 0;
  for (const path of visit(good(), [])) {
    for (const bad of [undefined, null, '坏', -1, {}, [1]]) {
      const p: any = good();
      let o = p;
      for (const k of path.slice(0, -1)) o = o[k];
      o[path.at(-1)!] = bad;
      let read;
      try {
        read = parseProject(JSON.stringify(p));
      } catch (err) {
        assert.match((err as Error).message, /tracks 要是数组/, path.join('.'));
        refused++;
        continue;
      }
      const at = `${path.join('.')} = ${JSON.stringify(bad)}`;
      assert.ok(read.meta.width > 0 && read.meta.fps > 0, at);
      for (const c of read.tracks.flatMap((t) => t.clips)) assert.ok(c.id && c.start >= 0 && c.duration > 0, at);
      for (const n of read.annotations) assert.ok(n.id && n.time >= 0 && typeof n.text === 'string', at);
    }
  }
  assert.equal(refused, 4, '只有 tracks 不是数组时才拒绝');
});

test('同类 id 重复时后一个改名，不同类互不影响', () => {
  const p: any = good();
  p.tracks[1].clips.push({ ...p.tracks[1].clips[0] });
  p.tracks[1].clips[0].id = 'v';
  p.tracks[1].clips[1].id = 'v';
  assert.deepEqual(parseProject(JSON.stringify(p)).tracks[1].clips.map((c) => c.id), ['v', 'v_2']);
});

test('体检报出批注缺时间、文件里误用关键帧简写', async () => {
  const p: any = good();
  p.annotations[0] = { id: 'n1', timestamp: 1, text: '改' };
  p.tracks[0].clips[0].keyframes = { scale: '0:1 3:1.2' };
  const codes = (await validateProject(p, '/nowhere')).map((i) => i.code);
  assert.ok(codes.includes('invalid-annotation') && codes.includes('keyframes-invalid'));
});
