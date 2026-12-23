// 检验比较工具本身：拿参考成片和「已知改了多少」的副本比，报出来的误差必须等于改动量。
//   node scripts/capcut-lab/self-check.mjs <工作目录> [16x9 9x16 1x1]     默认只查 16x9；先跑 render-reference.mjs
// 有一项对不上就返回 1。产物在 <工作目录>/<画幅>/self-check/。
import fs from 'node:fs';
import path from 'node:path';
import { CANVASES, FPS, pool, readJson, run, seconds, workDirArg } from './common.mjs';

const work = workDirArg('用法：node scripts/capcut-lab/self-check.mjs <工作目录> [16x9 9x16 1x1]');
const wanted = process.argv.slice(3);
const canvases = CANVASES.filter((c) => (wanted.length ? wanted.includes(c.name) : c.name === '16x9'));
const began = performance.now();
let failed = 0;
const check = (ok, text) => {
  if (!ok) failed++;
  console.log(`  ${ok ? '通过' : '失败'}  ${text}`);
};

/** 整幅画面绕中心缩放、旋转、平移。perspective 的坐标是像素下标，画布中心在 W/2-0.5 */
function warp({ width: W, height: H }, { scale = 1, rotation = 0, x = 0, y = 0 }) {
  const cx = W / 2 - 0.5;
  const cy = H / 2 - 0.5;
  const a = (-rotation * Math.PI) / 180;
  const corners = [[0, 0], [W, 0], [0, H], [W, H]].map(([i, j], n) => {
    const u = (i - cx - x) / scale;
    const v = (j - cy - y) / scale;
    return `x${n}=${(cx + u * Math.cos(a) - v * Math.sin(a)).toFixed(5)}:y${n}=${(cy + u * Math.sin(a) + v * Math.cos(a)).toFixed(5)}`;
  });
  return `perspective=${corners.join(':')}:interpolation=cubic:sense=source`;
}

const CASES = (c) => [
  { name: 'same', title: '同一个文件' },
  {
    name: 'late2-scale2', title: '晚 2 帧，放大 2%；声音晚 67 毫秒、轻 1 dB',
    args: ['-vf', `loop=loop=2:size=1:start=0,setpts=N/${FPS}/TB,${warp(c, { scale: 1.02 })}`, '-af', 'adelay=67|67,volume=-1dB', '-t', '29.8'],
    expect: { late: 2, scale: 2, audio: { lagMs: 67, gainDb: -1 } },
  },
  {
    name: 'move-rotate', title: '右移 12 px、上移 6 px，顺时针转 1.5°',
    args: ['-vf', warp(c, { rotation: 1.5, x: 12, y: -6 }), '-c:a', 'copy'],
    expect: { x: 12, y: -6, rotation: 1.5 },
  },
  {
    name: 'format', title: '尺寸缩到 2/3、全范围亮度、29.97 帧、少最后 3 帧（内容没变，应全部合格）',
    args: ['-vf', `scale=${(c.width * 2) / 3}:${(c.height * 2) / 3}:flags=bicubic,fps=30000/1001,scale=out_range=pc,format=yuvj420p`, '-t', '29.7', '-c:a', 'copy'],
    expect: { format: true },
  },
];

for (const canvas of canvases) {
  const dir = path.join(work, canvas.name);
  const reference = path.join(dir, 'reference.mp4');
  if (!fs.existsSync(reference)) throw new Error(`没有 ${reference}，先运行 render-reference.mjs`);
  const out = path.join(dir, 'self-check');
  fs.mkdirSync(out, { recursive: true });
  const cases = await pool(CASES(canvas), 3, async (c) => {
    let file = reference;
    if (c.args) {
      file = path.join(out, `${c.name}.mp4`);
      await run(['-y', '-v', 'error', '-i', reference, ...c.args, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', ...(c.args.includes('-c:a') ? [] : ['-c:a', 'aac', '-b:a', '192k']), file]);
    }
    return { ...c, file };
  });
  await pool(cases, 2, async (c) => {
    c.log = (await run([path.join(import.meta.dirname, 'compare.mjs'), reference, c.file, path.join(dir, 'manifest.json'), '--out', path.join(out, c.name)], { bin: process.execPath })).out.toString();
    fs.writeFileSync(path.join(out, c.name, 'table.txt'), c.log);
  });

  for (const { name, title, expect = {} } of cases) {
    const { windows, summary } = readJson(path.join(out, name, 'results.json'));
    console.log(`${canvas.name}  ${title}`);
    const poses = windows.filter((w) => w.kind === 'pose');
    const all = (list, key) => list.flatMap((w) => w.samples.map((s) => s.error?.[key])).filter((v) => v !== null && v !== undefined);
    const range = (list) => [Math.min(...list), Math.max(...list)];
    const near = (label, list, want, tol, unit) => {
      const [lo, hi] = range(list);
      check(list.length > 0 && Math.abs(lo - want) <= tol && Math.abs(hi - want) <= tol, `${label} 应为 ${want}${unit}，量到 ${lo.toFixed(3)} ～ ${hi.toFixed(3)}${unit}（${list.length} 个取样点）`);
    };
    const unread = poses.flatMap((w) => w.samples.filter((s) => !s.ref || !s.cap || (s.ref.sourceFrame === null) !== (s.cap.sourceFrame === null)));
    check(!unread.length, `测试卡和帧号全部认出（${unread.length} 帧认不出）`);
    if (expect.format) {
      const late = all(poses, 'late');
      check(late.every((v) => Math.abs(v) <= 1), `时移在 1 帧以内，量到 ${range(late).map((v) => v.toFixed(2)).join(' ～ ')} 帧`);
      near('去时移后的缩放', all(poses, 'scalePctAligned'), 0, 0.15, '%');
      check(!summary.failed.length, `全部窗口合格${summary.failed.length ? `，不合格：${summary.failed.join('、')}` : ''}`);
      continue;
    }
    // 2 倍速那段参考成片自己取源帧就有半帧抖动，单独看中位数
    near('时移', all(poses.filter((w) => w.name !== 'trim-scale-x2'), 'late'), expect.late ?? 0, 0, '帧');
    near('2 倍速窗口的时移中位数', poses.filter((w) => w.name === 'trim-scale-x2').map((w) => w.metrics.find((m) => m.label === '时移').median), expect.late ?? 0, 0, '帧');
    near('去时移后的缩放', all(poses.filter((w) => w.name !== 'still-scale'), 'scalePctAligned'), expect.scale ?? 0, name === 'same' ? 0 : 0.15, '%');
    // 图片没有帧号，对齐靠拟合出来的滞后，拟合差 0.1 帧就是 0.3% 左右
    near('图片去时移后的缩放', all(poses.filter((w) => w.name === 'still-scale'), 'scalePctAligned'), expect.scale ?? 0, name === 'same' ? 0 : 0.3, '%');
    // keys-outside 是一条没有拐点的直线，时移和倍率分不开
    const lags = poses.flatMap((w) => w.metrics.filter((m) => m.label === '关键帧滞后' && w.name !== 'keys-outside').map((m) => m.value));
    near('关键帧滞后', lags, expect.late ?? 0, name === 'same' ? 0 : 0.25, '帧');
    const centred = poses.filter((w) => /^static|^tail$/.test(w.name));
    const tol = name === 'same' ? 0 : 0.15;
    near('居中画面的横向位置', all(centred, 'x'), expect.x ?? 0, tol, 'px');
    near('居中画面的纵向位置', all(centred, 'y'), expect.y ?? 0, tol, 'px');
    near('旋转', all(poses.filter((w) => !expect.late || w.name !== 'rotation'), 'rotation'), expect.rotation ?? 0, name === 'same' ? 0 : 0.05, '°');
    const sound = windows.filter((w) => w.audio);
    near('声音时移', sound.map((w) => w.audio.lagMs).filter((v) => v !== null), expect.audio?.lagMs ?? 0, expect.audio ? 10 : 0, '毫秒');
    near('音量', sound.map((w) => w.audio.gainDb), expect.audio?.gainDb ?? 0, expect.audio ? 0.1 : 0, 'dB');
    if (expect.scale) {
      const boxes = windows.filter((w) => w.kind === 'caption').flatMap((w) => w.metrics.filter((m) => m.label === '框大小').flatMap((m) => [m.w, m.h]));
      near('字幕框宽高', boxes, expect.scale, 0.3, '%');
    }
    if (name === 'same') check(!summary.failed.length && windows.every((w) => w.samples.every((s) => s.mad === 0 && s.ssim === 1)), '每一帧 MAD 为 0、SSIM 为 1，全部窗口合格');
  }
}
console.log(`${failed ? `${failed} 项对不上` : '比较工具自检通过'}，用时 ${seconds(began)} 秒`);
process.exit(failed ? 1 : 0);
