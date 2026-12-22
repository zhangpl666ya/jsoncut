import crypto from 'node:crypto';
import { exportProjectToMp4 } from './ffmpeg.ts';
import type { ExportJobState, ExportPreset, ExportStage, ProjectData } from './types.ts';

export type ExportJob = ExportJobState;

interface InternalExportJob extends ExportJobState {
  controller: AbortController;
}

export class ExportConflictError extends Error {
  readonly activeJob: ExportJob;
  constructor(activeJob: ExportJob) {
    super('已有导出任务正在进行');
    this.name = 'ExportConflictError';
    this.activeJob = activeJob;
  }
}

const MAX_JOB_HISTORY = 30;
const jobs = new Map<string, InternalExportJob>();
let activeJobId: string | null = null;
let latestJobId: string | null = null;

function toPublicJob(job: InternalExportJob): ExportJob {
  const { controller: _controller, ...pub } = job;
  return { ...pub };
}

function pruneOldJobs(): void {
  if (jobs.size <= MAX_JOB_HISTORY) return;
  for (const [id, job] of jobs.entries()) {
    if (jobs.size <= MAX_JOB_HISTORY) break;
    if (job.status !== 'running' && id !== latestJobId) {
      jobs.delete(id);
    }
  }
}

function makeProgressEvent(job: ExportJob) {
  return {
    type: 'export:progress' as const,
    jobId: job.jobId,
    status: job.status,
    stage: job.stage,
    stageLabel: job.stageLabel,
    percent: job.percent,
    outputPath: job.outputPath,
    durationMs: job.durationMs,
    error: job.error,
  };
}

export function getActiveExportJob(): ExportJob | null {
  if (!activeJobId) return null;
  const job = jobs.get(activeJobId);
  if (!job || job.status !== 'running') {
    activeJobId = null;
    return null;
  }
  return toPublicJob(job);
}

export function getExportJob(jobId: string): ExportJob | null {
  const job = jobs.get(jobId);
  return job ? toPublicJob(job) : null;
}

export function getLatestExportJob(): ExportJob | null {
  const active = getActiveExportJob();
  if (active) return active;
  if (!latestJobId) return null;
  const job = jobs.get(latestJobId);
  return job ? toPublicJob(job) : null;
}

export function startExportJob(
  project: ProjectData,
  projectDir: string,
  outputPath: string,
  preset: ExportPreset,
  broadcast: (payload: unknown) => void,
  /** 导出前的准备（等代码镜头渲完），返回实际要导出的工程 */
  prepare?: (signal: AbortSignal, onProgress: (percent: number) => void) => Promise<ProjectData>
): ExportJob {
  const existingActive = getActiveExportJob();
  if (existingActive) {
    throw new ExportConflictError(existingActive);
  }

  const jobId = `exp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const controller = new AbortController();
  const startedAt = Date.now();

  const job: InternalExportJob = {
    jobId,
    status: 'running',
    stage: 'preparing',
    stageLabel: '准备工程与音轨',
    percent: 1,
    outputPath,
    preset,
    startedAt,
    controller,
  };

  jobs.set(jobId, job);
  activeJobId = jobId;
  latestJobId = jobId;
  pruneOldJobs();

  broadcast(makeProgressEvent(toPublicJob(job)));

  let lastBroadcastStage: ExportStage = job.stage;
  let lastBroadcastPercent = job.percent;

  const onStage = (stage: ExportStage, stageLabel: string, percent: number) => {
    if (job.status !== 'running' || controller.signal.aborted) return;
    job.stage = stage;
    job.stageLabel = stageLabel;
    job.percent = percent;
    if (stage !== lastBroadcastStage || percent !== lastBroadcastPercent) {
      lastBroadcastStage = stage;
      lastBroadcastPercent = percent;
      broadcast(makeProgressEvent(toPublicJob(job)));
    }
  };

  void Promise.resolve(
    prepare?.(controller.signal, (p) => onStage('preparing', `先渲完代码镜头 ${Math.round(p)}%`, 1)) ?? project
  )
    .then((latest) =>
      exportProjectToMp4(latest, projectDir, outputPath, undefined, preset, { signal: controller.signal, onStage })
    )
    .then(() => {
      if (job.status !== 'running' || controller.signal.aborted) return;
      const finishedAt = Date.now();
      job.status = 'done';
      job.stage = 'done';
      job.stageLabel = '导出完成';
      job.percent = 100;
      job.finishedAt = finishedAt;
      job.durationMs = finishedAt - startedAt;
      if (activeJobId === jobId) activeJobId = null;
      broadcast(makeProgressEvent(toPublicJob(job)));
    })
    .catch((err: unknown) => {
      if (activeJobId === jobId) activeJobId = null;
      const isAbort =
        job.status === 'cancelled' ||
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');

      if (isAbort) {
        const alreadyCancelled = job.status === 'cancelled';
        const finishedAt = job.finishedAt ?? Date.now();
        job.status = 'cancelled';
        job.stage = 'cancelled';
        job.stageLabel = '已取消导出';
        job.percent = 0;
        job.finishedAt = finishedAt;
        job.durationMs = finishedAt - startedAt;
        if (!alreadyCancelled) {
          broadcast(makeProgressEvent(toPublicJob(job)));
        }
        return;
      }

      const finishedAt = Date.now();
      job.status = 'error';
      job.stage = 'error';
      job.stageLabel = '导出失败';
      job.percent = 0;
      job.finishedAt = finishedAt;
      job.durationMs = finishedAt - startedAt;
      job.error = err instanceof Error ? err.message : String(err);
      broadcast(makeProgressEvent(toPublicJob(job)));
    });

  return toPublicJob(job);
}

export function cancelExportJob(
  jobId: string | undefined,
  broadcast: (payload: unknown) => void
): { found: boolean; cancelled: boolean; job: ExportJob | null } {
  const targetId = jobId || activeJobId;
  if (!targetId) {
    return { found: false, cancelled: false, job: null };
  }
  const job = jobs.get(targetId);
  if (!job) {
    return { found: false, cancelled: false, job: null };
  }

  if (job.status !== 'running') {
    return { found: true, cancelled: false, job: toPublicJob(job) };
  }

  const finishedAt = Date.now();
  job.status = 'cancelled';
  job.stage = 'cancelled';
  job.stageLabel = '已取消导出';
  job.percent = 0;
  job.finishedAt = finishedAt;
  job.durationMs = finishedAt - (job.startedAt ?? finishedAt);
  if (activeJobId === job.jobId) activeJobId = null;

  // Abort FFmpeg process tree; post-close cleanup in exportProjectToMp4 unlinks outputPath safely.
  job.controller.abort();

  const pub = toPublicJob(job);
  broadcast(makeProgressEvent(pub));
  return { found: true, cancelled: true, job: pub };
}
