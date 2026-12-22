import fs from 'node:fs';
import path from 'node:path';
import {
  assertSceneOutput,
  inspectScene,
  listSceneTemplates,
  readSceneErrors,
  renderScene,
  resolveSceneHtml,
} from '../scenes.ts';
import { openGap } from '../project-ops.ts';
import type { ProjectData, SceneRenderState, SceneSpec, Track } from '../types.ts';
import type { RouteContext, RouteHandler } from './context.ts';

interface Job {
  controller: AbortController;
  key: string;
}

const states = new Map<string, SceneRenderState>();
const jobs = new Map<string, Job>();
/** 渲染失败时的指纹：内容没变就不反复重试 */
const failed = new Map<string, string>();
const durations = new Map<string, number>();
const watchers = new Map<string, fs.FSWatcher>();
let queue: Promise<void> = Promise.resolve();
let activeProject = '';
let checkTimer: NodeJS.Timeout | null = null;

/** 供空闲自动退出判断：有镜头在排队或渲染时服务不应退出 */
export function isSceneRendering(): boolean {
  return jobs.size > 0;
}

function setState(ctx: RouteContext, state: SceneRenderState): void {
  const prev = states.get(state.assetId);
  if (prev && prev.status === state.status && prev.percent === state.percent && prev.error === state.error) return;
  states.set(state.assetId, state);
  ctx.broadcast({ type: 'scene:state', scene: state });
}

function sceneAssets(project: ProjectData) {
  return Object.entries(project.assets ?? {}).filter(([, a]) => a?.scene);
}

/** 时间线上用到的镜头；删掉片段后留在素材库里的不必再渲 */
function usedScenes(project: ProjectData): string[] {
  const used = new Set((project.tracks ?? []).flatMap((t) => t.clips.map((c) => c.assetId)));
  return sceneAssets(project).map(([id]) => id).filter((id) => used.has(id));
}

function cancel(assetId: string): void {
  jobs.get(assetId)?.controller.abort();
  jobs.delete(assetId);
}

function requestRender(ctx: RouteContext, project: ProjectData, assetId: string, force = false): void {
  const asset = project.assets[assetId];
  if (!asset?.scene) return;

  let info: ReturnType<typeof inspectScene>;
  try {
    const outputPath = ctx.resolveSrc(asset.src);
    assertSceneOutput(outputPath);
    info = inspectScene(asset.scene, path.dirname(ctx.getProjectPath()), project.meta, outputPath);
  } catch (err) {
    cancel(assetId);
    const error = (err as Error).message;
    failed.set(assetId, error);
    setState(ctx, { assetId, status: 'error', percent: 0, error });
    return;
  }

  if (!force) {
    if (info.fresh) {
      cancel(assetId);
      failed.delete(assetId);
      setState(ctx, { assetId, status: 'done', percent: 100, error: info.errors.join('\n') || undefined });
      return;
    }
    if (jobs.get(assetId)?.key === info.key || failed.get(assetId) === info.key) return;
  }

  cancel(assetId);
  failed.delete(assetId);
  const job: Job = { controller: new AbortController(), key: info.key };
  jobs.set(assetId, job);
  setState(ctx, { assetId, status: 'queued', percent: 0 });
  queue = queue.then(() => runJob(ctx, assetId, job, force));
}

/** 一次只渲一个镜头（镜头内部已并行），避免多个浏览器页面互相拖慢 */
async function runJob(ctx: RouteContext, assetId: string, job: Job, force: boolean): Promise<void> {
  const { signal } = job.controller;
  if (signal.aborted) return;
  try {
    const project = ctx.readProject();
    const asset = project.assets[assetId];
    if (!asset?.scene) return;
    const outputPath = ctx.resolveSrc(asset.src);
    setState(ctx, { assetId, status: 'rendering', percent: 0 });
    await renderScene({
      spec: asset.scene,
      projectDir: path.dirname(ctx.getProjectPath()),
      meta: project.meta,
      outputPath,
      force,
      signal,
      onProgress: (percent) => {
        if (!signal.aborted) setState(ctx, { assetId, status: 'rendering', percent });
      },
    });
    if (signal.aborted) return;
    const error = readSceneErrors(outputPath).join('\n') || undefined;
    setState(ctx, { assetId, status: 'done', percent: 100, error });
  } catch (err) {
    if (signal.aborted) return;
    const error = (err as Error).message;
    console.warn(`[JsonCut] 代码镜头 ${assetId} 渲染失败: ${error}`);
    failed.set(assetId, job.key);
    setState(ctx, { assetId, status: 'error', percent: 0, error });
  } finally {
    if (jobs.get(assetId) === job) jobs.delete(assetId);
  }
}

/**
 * 成片导出前调用：等排队、过期的镜头全部渲完，返回最新的工程。
 * 导出会跳过缺失的素材，不等就会静默导出黑画面。
 */
export async function settleScenes(
  ctx: RouteContext,
  signal: AbortSignal,
  onProgress: (percent: number) => void
): Promise<ProjectData> {
  const project = ctx.readProject();
  const used = new Set(project.tracks.filter((t) => !t.hidden).flatMap((t) => t.clips.map((c) => c.assetId)));
  const ids = sceneAssets(project).map(([id]) => id).filter((id) => used.has(id));
  if (!ids.length) return project;
  for (const id of ids) requestRender(ctx, project, id);
  while (ids.some((id) => jobs.has(id))) {
    if (signal.aborted) {
      const err = new Error('Export cancelled');
      err.name = 'AbortError';
      throw err;
    }
    onProgress(ids.reduce((sum, id) => sum + (jobs.has(id) ? states.get(id)?.percent ?? 0 : 100), 0) / ids.length);
    await new Promise((r) => setTimeout(r, 150));
  }
  const broken = ids.map((id) => states.get(id)).filter((s) => s?.status === 'error');
  if (broken.length) throw new Error(`代码镜头渲染失败，未导出：\n${broken.map((s) => `${s!.assetId}：${s!.error}`).join('\n')}`);
  return ctx.readProject();
}

/** 时长变化后，原本占满整个镜头的片段跟着变，超出新时长的片段收短 */
function applyDuration(project: ProjectData, assetId: string, previous: number | undefined): boolean {
  const asset = project.assets[assetId];
  if (!asset?.scene) return false;
  const next = asset.scene.duration;
  let changed = asset.duration !== next;
  asset.duration = next;
  if (previous === undefined || previous === next) return changed;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.assetId !== assetId) continue;
      const trim = clip.trimStart ?? 0;
      const speed = clip.speed || 1;
      const full = trim === 0 && Math.abs(clip.duration * speed - previous) < 0.05;
      const limit = Math.max(0.1, (next - trim) / speed);
      const duration = full || clip.duration > limit ? Number(limit.toFixed(3)) : clip.duration;
      if (duration !== clip.duration) {
        clip.duration = duration;
        changed = true;
      }
    }
  }
  return changed;
}

function refreshWatchers(ctx: RouteContext, project: ProjectData): void {
  const projectDir = path.dirname(ctx.getProjectPath());
  const dirs = new Set<string>();
  for (const [, asset] of sceneAssets(project)) {
    let files: string[];
    try {
      files = inspectScene(asset.scene!, projectDir, project.meta, ctx.resolveSrc(asset.src)).watchFiles;
    } catch {
      // HTML 还没写出来：盯住最近的已有目录等它出现
      files = [path.resolve(projectDir, asset.scene!.src || '.')];
    }
    for (const file of files) {
      let dir = path.dirname(file);
      while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
      dirs.add(dir);
    }
  }

  for (const [dir, watcher] of watchers) {
    if (dirs.has(dir)) continue;
    watcher.close();
    watchers.delete(dir);
  }
  for (const dir of dirs) {
    if (watchers.has(dir)) continue;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        const name = String(filename ?? '');
        if (name === '.jsoncut' || name.endsWith('.tmp')) return;
        scheduleCheck(ctx, 300);
      });
      watcher.on('error', () => {
        watcher.close();
        watchers.delete(dir);
      });
      watcher.unref();
      watchers.set(dir, watcher);
    } catch {
      // 目录刚被删除等情况，下次工程变更时再试
    }
  }
}

function scheduleCheck(ctx: RouteContext, delay: number): void {
  if (checkTimer) clearTimeout(checkTimer);
  checkTimer = setTimeout(() => {
    checkTimer = null;
    try {
      const project = ctx.readProject();
      for (const assetId of usedScenes(project)) requestRender(ctx, project, assetId);
      refreshWatchers(ctx, project);
    } catch {
      // project.json 正在写入或暂时不合法，下次变更再检查
    }
  }, delay);
  checkTimer.unref();
}

/** 工程打开或变更时调用：监听代码镜头的 HTML 目录，变化后自动重渲 */
export function watchScenes(project: ProjectData, ctx: RouteContext): void {
  const projectPath = ctx.getProjectPath();
  if (projectPath !== activeProject) {
    for (const assetId of [...jobs.keys()]) cancel(assetId);
    states.clear();
    failed.clear();
    durations.clear();
    activeProject = projectPath;
  }

  const scenes = sceneAssets(project);
  const ids = new Set(scenes.map(([id]) => id));
  for (const assetId of new Set([...states.keys(), ...jobs.keys()])) {
    if (ids.has(assetId)) continue;
    cancel(assetId);
    states.delete(assetId);
    failed.delete(assetId);
    durations.delete(assetId);
  }

  for (const [assetId, asset] of scenes) {
    // 产物目录要赶在 index.ts 挂素材监听之前存在，渲完才能热更新到窗口
    try {
      fs.mkdirSync(path.dirname(ctx.resolveSrc(asset.src)), { recursive: true });
    } catch {
      // 路径不可写时，渲染阶段会给出具体错误
    }
    const previous = durations.get(assetId);
    const next = asset.scene!.duration;
    durations.set(assetId, next);
    if (!(next > 0)) continue;
    if (asset.duration !== next || (previous !== undefined && previous !== next)) {
      // 当前还在 commit 流程里，稍后重新读盘再写回，避免覆盖用户刚做的编辑
      setImmediate(() => {
        if (ctx.getProjectPath() !== projectPath) return;
        try {
          const latest = ctx.readProject();
          if (applyDuration(latest, assetId, previous)) ctx.commitProject(latest);
        } catch {
          // 工程暂时读不了，忽略
        }
      });
    }
  }

  refreshWatchers(ctx, project);
  if (scenes.length) scheduleCheck(ctx, 50);
}

/** 放到视频轨上：未指定时间接在第一条视频轨末尾；指定时间被占用时叠到新轨道 */
function placeClip(project: ProjectData, assetId: string, duration: number, name: string, at?: number): string {
  const videoTracks = project.tracks.filter((t) => t.type === 'video');
  const fits = (t: Track, start: number) =>
    t.clips.every((c) => start + duration <= c.start + 1e-3 || start >= c.start + c.duration - 1e-3);
  let start: number;
  let track: Track | undefined;
  if (at === undefined) {
    track = videoTracks[0];
    start = Number(Math.max(0, ...(track?.clips ?? []).map((c) => c.start + c.duration)).toFixed(3));
  } else {
    start = Math.max(0, at);
    track = videoTracks.find((t) => fits(t, start));
  }
  if (!track) {
    track = { id: `v_${Date.now().toString(36)}`, type: 'video', name: `视频 ${videoTracks.length + 1}`, clips: [] };
    const last = videoTracks[videoTracks.length - 1];
    project.tracks.splice(last ? project.tracks.indexOf(last) + 1 : 0, 0, track);
  }
  const clipId = `clip_${assetId}`;
  track.clips.push({ id: clipId, name, assetId, start, duration, trimStart: 0 });
  return clipId;
}

function checkDuration(value: unknown): number {
  const duration = Number(value);
  if (!(duration > 0 && duration <= 600)) throw new Error('duration 请填 0 到 600 之间的秒数。');
  return duration;
}

function addScene(
  ctx: RouteContext,
  body: { src?: string; duration?: number; props?: Record<string, unknown>; at?: number; insert?: boolean; name?: string }
): { assetId: string; clipId: string } {
  const projectDir = path.dirname(ctx.getProjectPath());
  let src = String(body.src ?? '').trim();
  const template = src.startsWith('template:')
    ? listSceneTemplates().find((t) => t.name === src.slice('template:'.length))
    : undefined;
  const duration = checkDuration(body.duration ?? template?.duration ?? 5);
  const html = resolveSceneHtml({ src, duration }, projectDir);

  if (!src.startsWith('template:') && path.isAbsolute(src)) {
    const rel = path.relative(projectDir, html);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) src = `./${rel.split(path.sep).join('/')}`;
  }

  let project = ctx.readProject();
  if (body.insert && Number.isFinite(body.at)) project = openGap(project, Number(body.at), duration).project;
  const baseName = src.startsWith('template:') ? src.slice('template:'.length) : path.basename(html, path.extname(html));
  const slug = baseName.replace(/[^\w\u4e00-\u9fa5-]/g, '_').slice(0, 24);
  const assetId = `scene_${slug}_${Date.now().toString(36).slice(-5)}`;
  const spec: SceneSpec = { src, duration };
  const props = body.props ?? template?.props;
  if (props) spec.props = props;
  project.assets[assetId] = { type: 'video', src: `./.jsoncut/scenes/${assetId}.mp4`, duration, scene: spec };
  const at = Number.isFinite(body.at) ? Number(body.at) : undefined;
  const clipId = placeClip(project, assetId, duration, body.name || template?.title || baseName, at);
  ctx.commitProject(project);
  return { assetId, clipId };
}

function updateScene(
  ctx: RouteContext,
  body: { assetId?: string; duration?: number; props?: Record<string, unknown> }
): void {
  const project = ctx.readProject();
  const assetId = String(body.assetId ?? '');
  const spec = project.assets[assetId]?.scene;
  if (!spec) throw new Error(`素材「${assetId}」不是代码镜头或不存在。`);
  const previous = spec.duration;
  if (body.duration !== undefined) spec.duration = checkDuration(body.duration);
  if (body.props !== undefined) spec.props = body.props;
  applyDuration(project, assetId, previous);
  durations.set(assetId, spec.duration);
  ctx.commitProject(project);
}

function rerender(ctx: RouteContext, body: { assetId?: string; force?: boolean }): void {
  const project = ctx.readProject();
  if (body.assetId && !project.assets[body.assetId]?.scene) {
    throw new Error(`素材「${body.assetId}」不是代码镜头或不存在。`);
  }
  const ids = body.assetId ? [body.assetId] : usedScenes(project);
  for (const id of ids) {
    // 手动重渲时清掉失败记录，让装好浏览器等外部修复生效
    failed.delete(id);
    requestRender(ctx, project, id, Boolean(body.force));
  }
}

export const handleSceneRoutes: RouteHandler = async (req, res, url, ctx) => {
  if (!url.pathname.startsWith('/api/scenes/')) return false;
  const route = `${req.method} ${url.pathname.slice('/api/scenes/'.length)}`;

  if (route === 'GET templates') {
    ctx.sendJson(res, 200, { templates: listSceneTemplates() });
  } else if (route === 'GET state') {
    ctx.sendJson(res, 200, { scenes: [...states.values()] });
  } else if (route === 'POST add' || route === 'POST update' || route === 'POST render') {
    const body = await ctx.readJson<any>(req);
    try {
      if (route === 'POST add') {
        ctx.sendJson(res, 200, addScene(ctx, body));
      } else {
        if (route === 'POST update') updateScene(ctx, body);
        else rerender(ctx, body);
        ctx.sendJson(res, 200, { ok: true });
      }
    } catch (err) {
      ctx.sendJson(res, 400, { error: (err as Error).message });
    }
  } else {
    return false;
  }
  return true;
};
