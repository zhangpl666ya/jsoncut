import path from 'node:path';
import type http from 'node:http';
import { listAgents, removeAgents, setupAgents } from '../../cli/agents.ts';
import { exportSrt, importSubtitles, parseSize, reframe, removeSilence, type CaptionPreset } from '../project-ops.ts';
import { renderContactSheet, renderProjectFrame } from '../render-frame.ts';
import { validateProject } from '../validate.ts';
import type { RouteContext, RouteHandler } from './context.ts';

const PRESETS = ['clean', 'dark', 'bold', 'title', 'minimal'];

/** 参数错误，回 400 */
class BadRequest extends Error {}

function numberParam(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new BadRequest(`参数 ${name} 应是 ${min}～${max} 之间的数字`);
  return n;
}

async function body(req: http.IncomingMessage, ctx: RouteContext): Promise<Record<string, unknown>> {
  let data: unknown;
  try {
    data = await ctx.readJson(req);
  } catch {
    throw new BadRequest('请求体不是合法的 JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new BadRequest('请求体应是 JSON 对象');
  return data as Record<string, unknown>;
}

/** 工程编辑抛出的错误基本都是参数问题（片段不存在、尺寸写错等） */
async function op<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new BadRequest((err as Error).message);
  }
}

function sendPng(res: http.ServerResponse, png: Buffer): void {
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'no-store' });
  res.end(png);
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: RouteContext) => Promise<void>;

const projectDir = (ctx: RouteContext) => path.dirname(ctx.getProjectPath());

/** 客户端断开就停掉渲染 */
function abortOnClose(res: http.ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

const ROUTES: Record<string, Handler> = {
  'GET /api/render/frame': async (_req, res, url, ctx) => {
    const t = numberParam(url.searchParams.get('t'), 't', 0, 1e7) ?? 0;
    const width = numberParam(url.searchParams.get('w'), 'w', 16, 7680);
    const signal = abortOnClose(res);
    sendPng(res, await renderProjectFrame(ctx.readProject(), projectDir(ctx), t, { width, signal }));
  },
  'GET /api/render/sheet': async (_req, res, url, ctx) => {
    const count = numberParam(url.searchParams.get('count'), 'count', 1, 64);
    const signal = abortOnClose(res);
    sendPng(res, (await renderContactSheet(ctx.readProject(), projectDir(ctx), { count, signal })).png);
  },
  'GET /api/project/check': async (_req, res, _url, ctx) => {
    ctx.sendJson(res, 200, { issues: await validateProject(ctx.readProject(), projectDir(ctx)) });
  },
  'GET /api/agents': async (_req, res, _url, ctx) => {
    ctx.sendJson(res, 200, { agents: listAgents() });
  },
  'POST /api/agents/setup': async (req, res, _url, ctx) => {
    const { agents, remove } = await body(req, ctx);
    if (agents !== undefined && !(Array.isArray(agents) && agents.every((a) => typeof a === 'string'))) {
      throw new BadRequest('agents 应是 AI 助手 id 的数组');
    }
    const options = { agents: agents as string[] | undefined };
    const changes = await op(() => (remove === true ? removeAgents(options) : setupAgents(options)));
    ctx.sendJson(res, 200, { changes, agents: listAgents() });
  },
  'POST /api/ops/subtitles': async (req, res, _url, ctx) => {
    const { content, preset, offset } = await body(req, ctx);
    if (typeof content !== 'string' || !content.trim()) throw new BadRequest('content 应是 SRT 或 VTT 字幕文本');
    if (preset !== undefined && !PRESETS.includes(preset as string)) {
      throw new BadRequest(`preset 只能是 ${PRESETS.join(' / ')}`);
    }
    const options = { preset: preset as CaptionPreset | undefined, offset: numberParam(offset, 'offset', -1e6, 1e6) };
    const result = await op(() => importSubtitles(ctx.readProject(), content, options));
    ctx.commitProject(result.project);
    ctx.sendJson(res, 200, { summary: result.summary, clipIds: result.clipIds });
  },
  'GET /api/ops/srt': async (_req, res, _url, ctx) => {
    const project = ctx.readProject();
    const text = await op(() => exportSrt(project));
    const name = `${(project.meta?.title || 'subtitles').replace(/[\\/:*?"<>|\r\n]/g, '_')}.srt`;
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="subtitles.srt"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
    res.end(text);
  },
  'POST /api/ops/silence': async (req, res, _url, ctx) => {
    const { clipId, thresholdDb, minSilence, padding } = await body(req, ctx);
    if (typeof clipId !== 'string' || !clipId) throw new BadRequest('请用 clipId 指定要去静音的片段');
    const options = {
      clipId,
      projectDir: projectDir(ctx),
      thresholdDb: numberParam(thresholdDb, 'thresholdDb', -90, 0),
      minSilence: numberParam(minSilence, 'minSilence', 0.05, 60),
      padding: numberParam(padding, 'padding', 0, 5),
    };
    const result = await op(() => removeSilence(ctx.readProject(), options));
    ctx.commitProject(result.project);
    ctx.sendJson(res, 200, { summary: result.summary, removedSec: result.removedSec, cuts: result.cuts });
  },
  'POST /api/ops/reframe': async (req, res, _url, ctx) => {
    const { size, mode } = await body(req, ctx);
    if (typeof size !== 'string' || !size) throw new BadRequest('size 应是画幅，例如 "9:16" 或 "1080x1920"');
    if (mode !== undefined && mode !== 'fill' && mode !== 'fit') throw new BadRequest('mode 只能是 fill 或 fit');
    const result = await op(() => reframe(ctx.readProject(), parseSize(size), mode));
    ctx.commitProject(result.project);
    ctx.sendJson(res, 200, { summary: result.summary });
  },
};

export const handleAiRoutes: RouteHandler = async (req, res, url, ctx) => {
  const handler = ROUTES[`${req.method} ${url.pathname}`];
  if (!handler) return false;
  try {
    await handler(req, res, url, ctx);
  } catch (err) {
    if (!(err instanceof BadRequest)) throw err;
    ctx.sendJson(res, 400, { error: err.message });
  }
  return true;
};
