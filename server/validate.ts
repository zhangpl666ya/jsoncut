import fs from 'node:fs';
import path from 'node:path';
import { parseColor } from './color.ts';
import { probeMedia } from './ffmpeg.ts';
import { ROOT_DIR } from './paths.ts';
import { MASK_PARAMS, parseKeyframes } from '../src/utils/keyframes.ts';
import { assertMask } from '../src/utils/mask.ts';
import type { ProjectData, ProjectIssue } from './types.ts';

type Obj = Record<string, unknown>;
type Add = (
  level: ProjectIssue['level'],
  code: string,
  message: string,
  fix: string,
  extra?: Partial<ProjectIssue>
) => void;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sec = (t: number) => `${Number(t.toFixed(2))} 秒`;

/** 阅读字幕大致需要的秒数 */
function readingSeconds(text: string): number {
  const wide = (text.match(/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z0-9]/g) ?? []).length;
  return wide / 7 + latin / 15;
}

/** 按字符宽度估算字幕框尺寸，只用于判断是否出画 */
function textBox(text: string, style: Obj, canvasWidth: number): { w: number; h: number } {
  const size = isNum(style.fontSize) ? style.fontSize : 42;
  const pad = isNum(style.padding) ? style.padding : 14;
  const inner = Math.max(size, canvasWidth * 0.88 - pad * 2.2);
  let widest = 0;
  let lines = 0;
  for (const line of text.split('\n')) {
    let w = 0;
    for (const ch of line) w += (ch.codePointAt(0)! >= 0x2e80 ? 1 : ch === ' ' ? 0.3 : 0.55) * size;
    lines += Math.max(1, Math.ceil(w / inner));
    widest = Math.max(widest, Math.min(w, inner));
  }
  return { w: widest + pad * 2.2, h: lines * size * 1.25 + pad * 1.3 };
}

/** 体检工程：结构错误、素材缺失、超出素材时长、同轨重叠、字幕出画/过短、未处理批注等 */
export async function validateProject(project: ProjectData, projectDir: string): Promise<ProjectIssue[]> {
  const issues: ProjectIssue[] = [];
  const add: Add = (level, code, message, fix, extra = {}) => issues.push({ level, code, message, fix, ...extra });
  try {
    await inspect(project as unknown, projectDir, add);
  } catch (err) {
    add('error', 'invalid-project', `工程内容无法解析：${(err as Error).message}`, '对照 SPEC.md 检查 project.json 的结构');
  }
  const rank = { error: 0, warn: 1, info: 2 };
  return issues.sort((a, b) => rank[a.level] - rank[b.level] || (a.time ?? 0) - (b.time ?? 0));
}

async function inspect(project: unknown, projectDir: string, add: Add): Promise<void> {
  if (!isObj(project)) {
    add('error', 'invalid-project', 'project.json 顶层不是对象', '写成 { "version", "meta", "assets", "tracks", "annotations" }');
    return;
  }
  const meta = isObj(project.meta) ? project.meta : {};
  for (const key of ['width', 'height', 'fps']) {
    if (!isNum(meta[key]) || (meta[key] as number) <= 0) {
      add('error', 'invalid-meta', `meta.${key} 缺失或不是正数`, '在 meta 里补上，例如 "width":1920,"height":1080,"fps":30');
    }
  }
  const width = isNum(meta.width) && meta.width > 0 ? meta.width : 1920;
  const height = isNum(meta.height) && meta.height > 0 ? meta.height : 1080;
  const fps = isNum(meta.fps) && meta.fps > 0 ? meta.fps : 30;

  if (meta.background !== undefined && (typeof meta.background !== 'string' || !parseColor(meta.background))) {
    add('warn', 'invalid-background', `画布背景色「${String(meta.background)}」无法识别，导出时会用白色`, '写成 "#0f172a" 这样的十六进制颜色');
  }

  const assets = isObj(project.assets) ? project.assets : {};
  if (!isObj(project.assets)) add('error', 'invalid-assets', 'assets 缺失或不是对象', '写成 "assets": { "素材id": { "type", "src" } }');

  const durations = new Map<string, number>();
  for (const [id, asset] of Object.entries(assets)) {
    if (!isObj(asset) || !['video', 'audio', 'image'].includes(asset.type as string) || typeof asset.src !== 'string' || !asset.src) {
      add('error', 'invalid-asset', `素材「${id}」缺少 type 或 src`, 'type 填 video / audio / image，src 填文件路径');
      continue;
    }
    const scene = isObj(asset.scene) ? asset.scene : null;
    if (scene) {
      const src = typeof scene.src === 'string' ? scene.src : '';
      const html = src.startsWith('template:')
        ? path.join(ROOT_DIR, 'templates', 'scenes', `${src.slice(9)}.html`)
        : path.resolve(projectDir, src);
      if (!src || !fs.existsSync(html)) {
        add('error', 'scene-html-missing', `代码镜头「${id}」找不到 HTML：${src || '(未填)'}`, '写好该 HTML 文件，或把 scene.src 改成内置模板 template:<名称>');
      }
    }
    const abs = path.resolve(projectDir, asset.src);
    if (!fs.existsSync(abs)) {
      if (scene) add('warn', 'scene-not-rendered', `代码镜头「${id}」还没渲染出视频`, '打开工程让 JsonCut 渲染，或调用 POST /api/scenes/render');
      else add('error', 'media-missing', `素材文件不存在：${asset.src}`, `把文件放到该位置，或修改素材「${id}」的 src`);
      continue;
    }
    // 静图和 GIF 可以任意拉长，不做时长检查
    if (asset.type !== 'image' && !/\.gif$/i.test(abs)) {
      const { duration } = await probeMedia(abs);
      if (duration > 0) durations.set(id, duration);
      else add('error', 'media-unreadable', `素材无法解码：${asset.src}`, '确认文件完整，是常见的视频 / 音频格式');
    }
  }

  if (!Array.isArray(project.tracks)) {
    add('error', 'invalid-tracks', 'tracks 缺失或不是数组', '写成 "tracks": [ { "id", "type", "name", "clips": [] } ]');
    return;
  }

  const seen = new Set<string>();
  const claim = (id: unknown, what: string) => {
    if (typeof id !== 'string' || !id) {
      add('error', 'missing-id', `${what}缺少 id`, '给它一个全工程唯一的字符串 id');
    } else if (seen.has(id)) {
      add('error', 'duplicate-id', `id「${id}」重复`, '改成全工程唯一的 id', { clipId: id });
    } else seen.add(id);
  };

  const videoSpans: Array<[number, number]> = [];
  let total = 0;
  for (const [ti, track] of project.tracks.entries()) {
    if (!isObj(track) || !['video', 'audio', 'text'].includes(track.type as string) || !Array.isArray(track.clips)) {
      add('error', 'invalid-track', `第 ${ti + 1} 条轨道缺少 type 或 clips`, 'type 填 video / audio / text，clips 填数组');
      continue;
    }
    claim(track.id, `第 ${ti + 1} 条轨道`);
    const trackId = String(track.id ?? '');
    const spans: Array<{ id: string; start: number; end: number }> = [];

    for (const [ci, clip] of track.clips.entries()) {
      if (!isObj(clip)) {
        add('error', 'invalid-clip', `轨道「${trackId}」第 ${ci + 1} 个片段不是对象`, '删掉它或按 SPEC.md 填写', { trackId });
        continue;
      }
      claim(clip.id, `轨道「${trackId}」第 ${ci + 1} 个片段`);
      const id = String(clip.id ?? `#${ci + 1}`);
      const at = { clipId: id, trackId, time: isNum(clip.start) ? clip.start : 0 };
      if (!isNum(clip.start) || clip.start < 0) {
        add('error', 'invalid-start', `片段「${id}」的 start 缺失或为负数`, 'start 填从 0 起的秒数', at);
        continue;
      }
      if (!isNum(clip.duration) || clip.duration <= 0) {
        add('error', 'invalid-duration', `片段「${id}」时长为零、负数或缺失`, 'duration 填大于 0 的秒数，或删掉这个片段', at);
        continue;
      }
      const start = clip.start;
      const end = start + clip.duration;
      spans.push({ id, start, end });
      if (!track.hidden) total = Math.max(total, end);

      if (isNum(clip.volume) && clip.volume > 1.5) {
        add('warn', 'volume-too-high', `片段「${id}」音量 ${clip.volume} 超过上限 1.5`, '把 volume 改到 0～1.5', at);
      }
      if (clip.keyframes !== undefined) {
        const groups = isObj(clip.keyframes) ? Object.entries(clip.keyframes) : [['', clip.keyframes] as const];
        const outside: string[] = [];
        for (const [param, list] of groups) {
          try {
            if (!param) throw new Error('keyframes 要写成 { 参数名: 关键帧列表 }。');
            const parsed = parseKeyframes(param, list);
            if (!Array.isArray(list)) throw new Error(`keyframes.${param} 在文件里要写成数组 ${JSON.stringify(parsed)}，简写只能用在 jsoncut set 里。`);
            // 切开片段会在边界外留一个关键帧，有别的在片段里就不用管
            if (parsed.length > 1 && parsed[parsed.length - 1].t > clip.duration + 0.05 && parsed[0].t >= 0) outside.push(param);
          } catch (err) {
            add('error', 'keyframes-invalid', `片段「${id}」的关键帧有误：${(err as Error).message}`, '按 SPEC.md「keyframes」一节改正', at);
          }
        }
        if (outside.length) {
          add('info', 'keyframe-outside', `片段「${id}」的 ${outside.join('、')} 关键帧排到了片段结束之后，动画放不完`, `t 从片段开头算起，不是时间线时间；这个片段只有 ${sec(clip.duration)}`, at);
        }
      }
      if (clip.mask !== undefined) {
        if (track.type !== 'video') {
          add('warn', 'mask-ignored', `片段「${id}」的蒙版不起作用`, '蒙版只能加在视频和图片上，删掉 mask', at);
        } else {
          try {
            assertMask(clip.mask);
          } catch (err) {
            add('error', 'mask-invalid', `片段「${id}」的蒙版有误：${(err as Error).message}`, '按 SPEC.md「mask」一节改正', at);
          }
        }
      } else if (isObj(clip.keyframes) && MASK_PARAMS.some((p) => p in (clip.keyframes as object))) {
        add('warn', 'mask-missing', `片段「${id}」有蒙版关键帧，但没有蒙版`, '补上 mask，或删掉 keyframes 里 mask 开头的项', at);
      }
      if (isNum(clip.speed) && (clip.speed < 0.25 || clip.speed > 4)) {
        add('warn', 'speed-out-of-range', `片段「${id}」倍速 ${clip.speed} 超出 0.25～4`, '改到范围内，导出时会被截断', at);
      }

      if (track.type === 'text') {
        const text = typeof clip.text === 'string' ? clip.text : '';
        if (!text.trim()) {
          add('warn', 'empty-subtitle', `字幕「${id}」没有文字`, '补上 text，或删掉这个片段', at);
          continue;
        }
        const need = readingSeconds(text);
        if (clip.duration < need - 0.05 || clip.duration < 0.5) {
          const want = Math.max(1, Math.ceil(need * 10) / 10);
          add('warn', 'subtitle-too-short', `字幕「${id}」只显示 ${sec(clip.duration)}，读不完`, `把 duration 加到至少 ${want} 秒，或精简文字 / 拆成两条`, at);
        }
        // 用关键帧从画面外飞进来是正常写法，不判断出画
        if (isObj(clip.keyframes)) continue;
        const tr = isObj(clip.transform) ? clip.transform : {};
        const scale = isNum(tr.scale) ? tr.scale : 1;
        const box = textBox(text, isObj(clip.style) ? clip.style : {}, width);
        const x = isNum(tr.x) ? tr.x : 0;
        const y = isNum(tr.y) ? tr.y : 0;
        if (Math.abs(x) + (box.w * scale) / 2 > width / 2 + 2 || Math.abs(y) + (box.h * scale) / 2 > height / 2 + 2) {
          const maxY = Math.max(0, Math.floor(height / 2 - (box.h * scale) / 2 - 20));
          add('warn', 'subtitle-offscreen', `字幕「${id}」超出画面`, `transform 改成 x:0、|y| ≤ ${maxY}，或调小 fontSize / scale`, at);
        }
        continue;
      }

      const assetId = typeof clip.assetId === 'string' ? clip.assetId : '';
      if (!assetId || !Object.hasOwn(assets, assetId)) {
        add('error', 'unknown-asset', `片段「${id}」引用了不存在的素材「${assetId || '(未填)'}」`, '在 assets 里登记该素材，或改用已有的 assetId', at);
        continue;
      }
      const asset = assets[assetId];
      if (track.type === 'video' && !track.hidden && isObj(asset) && asset.type !== 'audio') videoSpans.push([start, end]);
      const length = durations.get(assetId);
      if (length) {
        const speed = isNum(clip.speed) ? Math.max(0.25, Math.min(4, clip.speed)) : 1;
        const trim = isNum(clip.trimStart) ? Math.max(0, clip.trimStart) : 0;
        if (trim + clip.duration * speed > length + 0.1) {
          const max = Math.max(0, Math.floor(((length - trim) / speed) * 100) / 100);
          add(
            'error',
            'exceeds-source',
            `片段「${id}」取到素材第 ${sec(trim + clip.duration * speed)}，但素材只有 ${sec(length)}`,
            max > 0 ? `把 duration 改为不超过 ${max}，或减小 trimStart` : `trimStart 必须小于 ${Number(length.toFixed(2))}`,
            at
          );
        }
      }
    }

    spans.sort((a, b) => a.start - b.start);
    let prev: (typeof spans)[number] | null = null;
    for (const cur of spans) {
      if (prev && cur.start < prev.end - 0.02) {
        add(
          track.type === 'video' ? 'error' : 'warn',
          'overlap',
          `轨道「${trackId}」上「${prev.id}」与「${cur.id}」重叠 ${sec(prev.end - cur.start)}`,
          `把「${cur.id}」的 start 改为 ${Number(prev.end.toFixed(3))}，或放到另一条轨道`,
          { clipId: cur.id, trackId, time: cur.start }
        );
      }
      if (!prev || cur.end > prev.end) prev = cur;
    }
  }

  videoSpans.sort((a, b) => a[0] - b[0]);
  if (videoSpans.length) {
    let covered = 0;
    for (const [start, end] of [...videoSpans, [total, total] as [number, number]]) {
      if (start - covered > 1.5 / fps) {
        add('warn', 'video-gap', `${sec(covered)} 到 ${sec(start)} 没有画面，会露出背景色`, '延长前一个片段、把后面的片段前移，或补一段画面', { time: covered });
      }
      covered = Math.max(covered, end);
    }
  }

  if (Array.isArray(project.annotations)) {
    for (const note of project.annotations) {
      if (!isObj(note)) continue;
      claim(note.id, '批注');
      if (!isNum(note.time) || note.time < 0) add('error', 'invalid-annotation', `批注「${String(note.id ?? note.text ?? '')}」缺少 time`, 'time 填从 0 起的秒数');
      if (!note.resolved) {
        add('info', 'open-annotation', `未处理批注：${String(note.text ?? '')}`, `改完后运行 jsoncut notes done ${note.id}（或把它的 resolved 设为 true）`, {
          time: isNum(note.time) ? note.time : 0,
          ...(typeof note.clipId === 'string' ? { clipId: note.clipId } : {}),
        });
      }
    }
  }
}
