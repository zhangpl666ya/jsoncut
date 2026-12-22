import fs from 'node:fs';
import path from 'node:path';
import { ensureTrack, openGap, projectDuration } from '../../server/project-ops.ts';
import { composeGrid } from '../../server/render-frame.ts';
import {
  assertSceneOutput,
  listSceneTemplates,
  readSceneErrors,
  renderScene,
  renderSceneFrames,
  resolveSceneHtml,
} from '../../server/scenes.ts';
import type { ProjectData, SceneRenderState, SceneSpec } from '../../src/types.ts';
import { getServerFor, request } from '../client.ts';
import type { RunningServer } from '../client.ts';
import { loadCurrent, parseJson, saveProject } from '../project-file.ts';
import type { Loaded } from '../project-file.ts';
import { CliError } from '../types.ts';
import type { Command, Input, Output } from '../types.ts';
import { bool, didYouMean, fmtSec, insertFlag, num, parseSeconds, requireFile, resolvePath, str } from '../util.ts';

const sceneIds = (project: ProjectData) => Object.keys(project.assets).filter((id) => project.assets[id].scene);

/** 时间线上用到的镜头；删掉片段后留在素材库里的不必再渲 */
function usedSceneIds(project: ProjectData): string[] {
  const used = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  return sceneIds(project).filter((id) => used.has(id));
}

/** 服务开着这个工程时由它渲染，两边同时渲同一个产物会互相覆盖 */
async function renderViaServer(server: RunningServer, loaded: Loaded, ids: string[], input: Input, force: boolean): Promise<void> {
  for (const assetId of ids) {
    await request(`${server.url}/api/scenes/render`, 'POST', { assetId, force });
  }
  await waitForServer(server, loaded, ids, input);
}

async function waitForServer(server: RunningServer, loaded: Loaded, ids: string[], input: Input): Promise<void> {
  const deadline = Date.now() + 30 * 60_000;
  let shown = '';
  for (;;) {
    const { scenes } = await request<{ scenes: SceneRenderState[] }>(`${server.url}/api/scenes/state`);
    const mine = scenes.filter((s) => ids.includes(s.assetId));
    const failed = mine.filter((s) => s.status === 'error');
    if (failed.length) {
      throw new CliError(
        `代码镜头渲染失败\n${failed.map((s) => `${s.assetId}：${s.error}`).join('\n')}`,
        '改好 HTML 后运行 jsoncut scene render'
      );
    }
    const busy = mine.filter((s) => s.status === 'queued' || s.status === 'rendering');
    const missing = ids.filter((id) => !fs.existsSync(path.resolve(loaded.dir, loaded.project.assets[id].src)));
    if (!busy.length && !missing.length) return;
    if (Date.now() > deadline) throw new CliError('等待镜头渲染超时', '查看 jsoncut scene render 的输出或重启 JsonCut');
    const line = busy.map((s) => `${s.assetId} ${Math.round(s.percent / 25) * 25}%`).join(' ');
    if (line && line !== shown) input.progress(`渲染镜头 ${line}`, busy[0].percent);
    shown = line;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function renderLocally(loaded: Loaded, ids: string[], input: Input, force: boolean): Promise<string[]> {
  const rendered: string[] = [];
  const failed: string[] = [];
  for (const assetId of ids) {
    const asset = loaded.project.assets[assetId];
    const outputPath = path.resolve(loaded.dir, asset.src);
    let shown = -25;
    try {
      assertSceneOutput(outputPath);
      const { cached } = await renderScene({
        spec: asset.scene!,
        projectDir: loaded.dir,
        meta: loaded.project.meta,
        outputPath,
        force,
        onProgress: (p) => {
          if (p < shown + 25 || p >= 100) return;
          shown = p;
          input.progress(`渲染镜头 ${assetId} ${Math.round(p)}%`, p);
        },
      });
      if (!cached) rendered.push(assetId);
    } catch (err) {
      failed.push(`${assetId}：${(err as Error).message}`);
    }
  }
  if (failed.length) throw new CliError(`代码镜头渲染失败\n${failed.join('\n')}`, '改好 HTML 后运行 jsoncut scene render');
  return rendered;
}

/** 返回前保证所有（或指定）代码镜头的产物是最新的 */
export async function ensureScenes(
  loaded: Loaded,
  input: Input,
  opts: { assetId?: string; force?: boolean } = {}
): Promise<string[]> {
  const ids = opts.assetId ? [opts.assetId] : usedSceneIds(loaded.project);
  if (!ids.length) return [];
  const server = await getServerFor(loaded.path);
  if (!server) return renderLocally(loaded, ids, input, Boolean(opts.force));
  await renderViaServer(server, loaded, ids, input, Boolean(opts.force));
  return ids;
}

function pageWarnings(loaded: Loaded, ids: string[]): string[] {
  return ids.flatMap((id) =>
    readSceneErrors(path.resolve(loaded.dir, loaded.project.assets[id].src))
      .slice(0, 3)
      .map((e) => `页面报错 ${id}：${e.split('\n')[0]}`)
  );
}

function readProps(input: Input): Record<string, unknown> | undefined {
  const inline = str(input, 'props');
  const file = str(input, 'props-file');
  if (inline === undefined && file === undefined) return undefined;
  const text = inline ?? fs.readFileSync(requireFile(input, file!), 'utf-8');
  const props = parseJson<unknown>(text, inline === undefined ? file! : '--props');
  if (!props || typeof props !== 'object' || Array.isArray(props)) throw new CliError('镜头参数要是一个 JSON 对象', `例如 --props '{"title":"标题"}'`);
  return props as Record<string, unknown>;
}

/** template: 前缀原样保留；文件路径尽量存成相对工程目录，工程整个挪走还能用 */
function sceneSrc(input: Input, raw: string, projectDir: string): string {
  if (raw.startsWith('template:')) return raw;
  const abs = resolvePath(input, raw);
  if (!fs.existsSync(abs)) {
    const names = listSceneTemplates().map((t) => t.name);
    if (names.includes(raw)) return `template:${raw}`;
    throw new CliError(`找不到镜头 HTML：${abs}`, `新建范本：jsoncut scene new ${raw}；或用内置模板 template:<名字>（jsoncut scene list）`);
  }
  const rel = path.relative(projectDir, abs);
  return rel.startsWith('..') || path.isAbsolute(rel) ? abs : `./${rel.split(path.sep).join('/')}`;
}

function templateOf(src: string) {
  return src.startsWith('template:') ? listSceneTemplates().find((t) => t.name === src.slice('template:'.length)) : undefined;
}

async function sceneList(): Promise<Output> {
  const templates = listSceneTemplates();
  const lines = templates.flatMap((t) => [
    `template:${t.name}（${t.duration}s）${t.title}：${t.description}`,
    `  参数示例 ${JSON.stringify(t.props)}`,
    ...Object.entries(t.propsHelp ?? {}).map(([k, v]) => `  - ${k}：${v}`),
  ]);
  return {
    data: { templates },
    text: templates.length
      ? [...lines, "用法：jsoncut scene add template:<名字> --props '<json>'"].join('\n')
      : '没有内置模板。用 jsoncut scene new <名字>.html 生成范本自己写',
  };
}

async function sceneAdd(input: Input, raw: string | undefined): Promise<Output> {
  if (!raw) throw new CliError('缺少镜头', 'jsoncut scene add intro.html 或 template:<名字>');
  const loaded = await loadCurrent(input);
  const src = sceneSrc(input, raw, loaded.dir);
  resolveSceneHtml({ src, duration: 1 }, loaded.dir);
  const duration = num(input, 'for', { min: 0.1, max: 600, time: true }) ?? templateOf(src)?.duration ?? 4;
  const atRaw = str(input, 'at');
  const at = atRaw === undefined || atRaw === 'end' ? undefined : parseSeconds(atRaw, '--at');
  const insert = insertFlag(input, at);
  const props = readProps(input) ?? templateOf(src)?.props;
  const name = str(input, 'name') || path.basename(src.replace(/^template:/, ''), '.html');

  const server = await getServerFor(loaded.path);
  let assetId: string;
  let clipId: string;
  let current: Loaded;
  if (server) {
    ({ assetId, clipId } = await request(`${server.url}/api/scenes/add`, 'POST', { src, duration, props, at, insert, name }));
    current = await loadCurrent({ ...input, flags: { ...input.flags, project: loaded.path } });
  } else {
    const slug = name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40) || 'scene';
    assetId = `scene_${slug}`;
    for (let i = 2; loaded.project.assets[assetId]; i++) assetId = `scene_${slug}_${i}`;
    const base = insert ? openGap(loaded.project, at!, duration).project : loaded.project;
    const videos = base.tracks.filter((t) => t.type === 'video');
    // 与窗口开着时服务端的放法一致：指定的时间被占了就叠到新轨道
    const free = (at === undefined ? videos.slice(0, 1) : videos).find(
      (t) => at === undefined || t.clips.every((c) => at + duration <= c.start + 0.001 || at >= c.start + c.duration - 0.001)
    );
    const ensured = ensureTrack(base, 'video', free?.id ?? (videos.length ? `视频 ${videos.length + 1}` : undefined));
    const project = ensured.project;
    const track = project.tracks.find((t) => t.id === ensured.trackId)!;
    const ids = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
    clipId = `clip_${assetId}`;
    for (let i = 2; ids.has(clipId); i++) clipId = `clip_${assetId}_${i}`;
    const spec: SceneSpec = { src, duration, ...(props ? { props } : {}) };
    project.assets[assetId] = { type: 'video', src: `./.jsoncut/scenes/${assetId}.mp4`, duration, scene: spec };
    const start = at ?? track.clips.reduce((end, c) => Math.max(end, c.start + c.duration), 0);
    track.clips.push({ id: clipId, name, assetId, start, duration });
    track.clips.sort((a, b) => a.start - b.start);
    saveProject(loaded.path, project);
    current = { ...loaded, project };
  }

  try {
    if (server) await waitForServer(server, current, [assetId], input);
    else await renderLocally(current, [assetId], input, false);
  } catch (err) {
    // 片段已经在时间线上，改 HTML 即可，重复 add 只会多出一个
    const e = err as CliError;
    throw new CliError(e.message, `片段 ${clipId} 已在时间线上；改好 HTML 后运行 jsoncut scene render ${assetId}，不要重复 add`, {
      assetId,
      clipId,
    });
  }
  const warnings = pageWarnings(current, [assetId]);
  return {
    data: { project: loaded.path, assetId, clipId, duration, total: projectDuration(current.project), warnings },
    text: [`已加入镜头 ${clipId}（素材 ${assetId}，${fmtSec(duration)}）并渲染完成`, ...warnings, `已写入 ${loaded.path}`].join('\n'),
  };
}

const SCENE_STARTER = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<style>
  /* 画布就是视口：用 100vw/100vh 和相对单位，换画幅不用重写 */
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
  body {
    display: flex; align-items: center; justify-content: center;
    background: #0f172a; color: #f8fafc;
    font-family: 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif;
  }
  /* CSS 动画与 transition 跟随渲染时钟，可以直接用 */
  h1 { font-size: 9vmin; animation: rise 0.8s cubic-bezier(.2,.8,.2,1) both; }
  @keyframes rise { from { opacity: 0; transform: translateY(6vmin); } }
  #bar { position: fixed; left: 0; bottom: 0; height: 1.2vmin; background: #38bdf8; }
</style>
</head>
<body>
<h1 id="title">标题</h1>
<div id="bar"></div>
<script>
  // 渲染器注入 window.JSONCUT = { props, width, height, fps, duration }
  const { props = {}, duration = 4 } = window.JSONCUT || {};
  if (props.title) document.getElementById('title').textContent = props.title;

  // 可选：需要逐帧精确控制时定义 window.seek(t)，t 是镜头内的秒数
  window.seek = (t) => {
    document.getElementById('bar').style.width = Math.min(1, t / duration) * 100 + '%';
  };
</script>
</body>
</html>
`;

async function sceneNew(input: Input, raw: string | undefined): Promise<Output> {
  if (!raw) throw new CliError('缺少文件名', 'jsoncut scene new intro.html');
  const file = resolvePath(input, raw.toLowerCase().endsWith('.html') ? raw : `${raw}.html`);
  if (fs.existsSync(file) && !bool(input, 'force')) throw new CliError(`文件已存在：${file}`, '换个名字，或加 --force 覆盖');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, SCENE_STARTER, 'utf-8');
  return {
    data: { file },
    text: `已生成 ${file}\n改完后自查：jsoncut scene frame "${file}" 1\n放进时间线：jsoncut scene add "${file}" --for 4`,
  };
}

async function sceneRender(input: Input, assetId: string | undefined): Promise<Output> {
  const loaded = await loadCurrent(input);
  const all = sceneIds(loaded.project);
  if (assetId && !all.includes(assetId)) {
    throw new CliError(`没有代码镜头 ${assetId}`, all.length ? didYouMean(assetId, all) : '工程里还没有代码镜头');
  }
  const rendered = await ensureScenes(loaded, input, { assetId, force: bool(input, 'force') });
  const ids = assetId ? [assetId] : usedSceneIds(loaded.project);
  const warnings = pageWarnings(loaded, ids);
  const fresh = ids.filter((id) => !rendered.includes(id));
  const lines = [
    rendered.length ? `重渲了 ${rendered.length} 个：${rendered.join(', ')}` : '',
    fresh.length ? `${fresh.length} 个没有改动，不用重渲：${fresh.join(', ')}` : '',
  ].filter(Boolean);
  return {
    data: { project: loaded.path, rendered, scenes: ids, warnings },
    text: [...(ids.length ? lines : ['工程里没有代码镜头']), ...warnings].join('\n'),
  };
}

async function sceneFrame(input: Input, target: string | undefined, time: string | undefined): Promise<Output> {
  const times = (time ?? '').split(',').filter((v) => v.trim()).map((v) => parseSeconds(v.trim(), '时间'));
  if (!target || !times.length) throw new CliError('用法：jsoncut scene frame <html|assetId> <秒[,秒...]>');
  let loaded: Loaded | null = null;
  try {
    loaded = await loadCurrent(input);
  } catch (err) {
    // 单独调一个 HTML 时不需要工程
    if (str(input, 'project')) throw err;
  }
  const asset = loaded?.project.assets[target];
  const projectDir = loaded?.dir ?? input.cwd;
  const src = asset?.scene ? asset.scene.src : sceneSrc(input, target, projectDir);
  const spec: SceneSpec = {
    ...(asset?.scene ?? { src, duration: num(input, 'for', { min: 0.1, time: true }) ?? templateOf(src)?.duration ?? Math.max(4, Math.max(...times) + 1) }),
  };
  const props = readProps(input) ?? spec.props ?? templateOf(src)?.props;
  if (props) spec.props = props;
  const meta = loaded?.project.meta ?? { title: 'preview', width: 1920, height: 1080, fps: 30, background: '#000000' };
  const shots = await renderSceneFrames({ spec, projectDir, meta, times });
  const cellW = meta.height > meta.width ? 360 : 640;
  const cellH = Math.round((cellW * meta.height) / meta.width / 2) * 2;
  const png = shots.length > 1 ? await composeGrid(shots, times, { cellW, cellH }) : shots[0];

  const output = str(input, 'output');
  const label = path.basename(asset ? target : src.replace(/^template:/, ''), '.html');
  const file = output ? resolvePath(input, output) : path.join(projectDir, '.jsoncut', 'preview', `scene_${label}_${times.length > 1 ? 'sheet' : `${times[0].toFixed(2)}s`}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
  return { data: { images: [file], times }, text: `${times.map(fmtSec).join(' ')} → ${file}\n用读图工具查看`, images: [file] };
}

export const scene: Command = async (input) => {
  const [action, first, second] = input.pos;
  if (action === 'list') return sceneList();
  if (action === 'add') return sceneAdd(input, first);
  if (action === 'new') return sceneNew(input, first);
  if (action === 'render') return sceneRender(input, first);
  if (action === 'frame') return sceneFrame(input, first, second);
  const actions = ['list', 'add', 'new', 'render', 'frame'];
  throw new CliError(action ? `scene 没有子命令 ${action}` : '缺少子命令', action ? didYouMean(action, actions) : `可用：${actions.join('、')}`);
};
