import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiDiffSummary,
  Clip,
  ExportJobState,
  ExportPreset,
  ProjectData,
  RecordingState,
  SceneRenderState,
  TimelineMarker,
} from '../types.ts';

function collectClipsMap(project: ProjectData | null): Map<string, Clip> {
  const map = new Map<string, Clip>();
  if (!project) return map;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      map.set(clip.id, clip);
    }
  }
  return map;
}

function diffClipFields(a: Clip, b: Clip): string[] {
  const fields: string[] = [];
  if (a.start !== b.start) fields.push('起点');
  if (a.duration !== b.duration) fields.push('时长');
  if ((a.trimStart ?? 0) !== (b.trimStart ?? 0)) fields.push('入点');
  if ((a.text ?? '') !== (b.text ?? '')) fields.push('字幕');
  if ((a.speed ?? 1) !== (b.speed ?? 1)) fields.push('倍速');
  if ((a.volume ?? 1) !== (b.volume ?? 1)) fields.push('音量');
  if ((a.ffmpegFilter ?? '') !== (b.ffmpegFilter ?? '')) fields.push('滤镜');
  if (JSON.stringify(a.transitionIn ?? null) !== JSON.stringify(b.transitionIn ?? null)) {
    fields.push('转场');
  }
  if (JSON.stringify(a.motion ?? null) !== JSON.stringify(b.motion ?? null)) {
    fields.push('运镜');
  }
  if (JSON.stringify(a.keyframes ?? null) !== JSON.stringify(b.keyframes ?? null)) {
    fields.push('关键帧');
  }
  if (JSON.stringify(a.mask ?? null) !== JSON.stringify(b.mask ?? null)) fields.push('蒙版');
  if ((a.fadeIn ?? 0) !== (b.fadeIn ?? 0) || (a.fadeOut ?? 0) !== (b.fadeOut ?? 0)) {
    fields.push('淡入淡出');
  }
  if (
    (a.transform?.x ?? 0) !== (b.transform?.x ?? 0) ||
    (a.transform?.y ?? 0) !== (b.transform?.y ?? 0)
  ) {
    fields.push('位置');
  }
  if ((a.transform?.scale ?? 1) !== (b.transform?.scale ?? 1)) fields.push('缩放');
  if (JSON.stringify(a.style ?? {}) !== JSON.stringify(b.style ?? {})) fields.push('样式');
  return fields.length ? fields : ['属性'];
}

function computeAiDiff(prev: ProjectData | null, next: ProjectData): {
  summary: AiDiffSummary | null;
  changedIds: Set<string>;
} {
  const changedIds = new Set<string>();
  if (!prev) return { summary: null, changedIds };

  const oldMap = collectClipsMap(prev);
  const newMap = collectClipsMap(next);

  const addedClips: string[] = [];
  const removedClips: string[] = [];
  const modifiedClips: Array<{ id: string; name: string; fields: string[] }> = [];

  for (const [id, clip] of newMap.entries()) {
    const old = oldMap.get(id);
    if (!old) {
      addedClips.push(clip.name || clip.text || id);
      changedIds.add(id);
    } else if (JSON.stringify(old) !== JSON.stringify(clip)) {
      modifiedClips.push({
        id,
        name: clip.name || clip.text || id,
        fields: diffClipFields(old, clip),
      });
      changedIds.add(id);
    }
  }

  for (const [id, clip] of oldMap.entries()) {
    if (!newMap.has(id)) {
      removedClips.push(clip.name || clip.text || id);
    }
  }

  const oldNotes = new Map((prev.annotations || []).map((n) => [n.id, n]));
  let resolvedNotes = 0;
  let addedNotes = 0;
  let updatedNotes = 0;
  for (const n of next.annotations || []) {
    const prevN = oldNotes.get(n.id);
    if (!prevN) addedNotes++;
    else if (!prevN.resolved && n.resolved) resolvedNotes++;
    else if (prevN.text !== n.text || prevN.time !== n.time || prevN.resolved !== n.resolved) {
      updatedNotes++;
    }
  }
  const newNoteIds = new Set((next.annotations || []).map((n) => n.id));
  for (const id of oldNotes.keys()) {
    if (!newNoteIds.has(id)) updatedNotes++;
  }

  const hasAny =
    addedClips.length > 0 ||
    removedClips.length > 0 ||
    modifiedClips.length > 0 ||
    resolvedNotes > 0 ||
    addedNotes > 0 ||
    updatedNotes > 0;

  if (!hasAny) return { summary: null, changedIds };

  return {
    summary: {
      timestamp: Date.now(),
      addedClips,
      removedClips,
      modifiedClips,
      resolvedNotes,
      addedNotes,
      updatedNotes,
    },
    changedIds,
  };
}

/** 录屏导入只是往时间线上放自己刚录的东西，不算需要复核的「外部改动」 */
function isRecordingImport(summary: AiDiffSummary, prev: ProjectData, next: ProjectData): boolean {
  if (summary.modifiedClips.length || summary.removedClips.length) return false;
  if (summary.addedNotes || summary.resolvedNotes || summary.updatedNotes) return false;
  const oldIds = collectClipsMap(prev);
  const added = [...collectClipsMap(next).values()].filter((c) => !oldIds.has(c.id));
  return added.every((c) => /(^|[\\/])recordings[\\/]/.test((c.assetId && next.assets[c.assetId]?.src) || ''));
}

export function useProjectSync() {
  const [project, setProject] = useState<ProjectData | null>(null);
  const [projectPath, setProjectPath] = useState<string>('');
  const [mediaVersions, setMediaVersions] = useState<Record<string, number>>({});
  const [autoScores, setAutoScores] = useState<Record<string, string>>({});
  const [sheetMarkers, setSheetMarkers] = useState<Record<string, TimelineMarker[]>>({});
  const [connected, setConnected] = useState(false);
  const [saving, setSaving] = useState(false);
  const [changedClipIds, setChangedClipIds] = useState<Set<string>>(new Set());
  const [aiDiff, setAiDiff] = useState<AiDiffSummary | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [exportJob, setExportJob] = useState<ExportJobState | null>(null);
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);

  const [recordState, setRecordStateRaw] = useState<RecordingState>({ status: 'idle' });
  const [sceneStates, setSceneStates] = useState<Map<string, SceneRenderState>>(new Map());

  const exportProgress = exportJob?.status === 'running' ? exportJob.percent : null;

  const historyRef = useRef<ProjectData[]>([]);
  const futureRef = useRef<ProjectData[]>([]);
  const projectRef = useRef<ProjectData | null>(null);
  const projectPathRef = useRef<string>('');
  const lastAiBeforeRef = useRef<ProjectData | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const aiDiffTimerRef = useRef<number | null>(null);
  const exportJobRef = useRef<ExportJobState | null>(null);
  const exportPollTimerRef = useRef<number | null>(null);
  const exportPollJobIdRef = useRef<string | null>(null);
  const exportClearTimerRef = useRef<number | null>(null);
  const lastTerminalExportIdRef = useRef<string | null>(null);
  const localMarksRef = useRef<number[]>([]);
  const pendingSaveRef = useRef<(() => Promise<void>) | null>(null);

  const scheduleAiDiffDismiss = useCallback((ms = 6000) => {
    if (aiDiffTimerRef.current) window.clearTimeout(aiDiffTimerRef.current);
    aiDiffTimerRef.current = window.setTimeout(() => setAiDiff(null), ms);
  }, []);

  const pauseAiDiffDismiss = useCallback(() => {
    if (aiDiffTimerRef.current) {
      window.clearTimeout(aiDiffTimerRef.current);
      aiDiffTimerRef.current = null;
    }
  }, []);

  const showToast = useCallback((msg: string, duration = 2600) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), duration);
  }, []);

  const dismissSyncError = useCallback(() => {
    setSyncError(null);
  }, []);

  const persistProject = useCallback((next: ProjectData, immediate = false) => {
    const owner = projectPathRef.current;
    const doSave = async () => {
      setSaving(true);
      try {
        const res = await fetch(`/api/project?path=${encodeURIComponent(owner)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(next),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          throw new Error(errData?.error || `HTTP ${res.status}`);
        }
        setSyncError(null);
      } catch (err) {
        const msg = (err as Error).message || '无法写入工程文件';
        console.error('Failed to save project:', err);
        setSyncError(`保存工程失败：${msg}`);
      } finally {
        setSaving(false);
      }
    };

    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    if (immediate) {
      pendingSaveRef.current = null;
      void doSave();
    } else {
      pendingSaveRef.current = doSave;
      saveTimerRef.current = window.setTimeout(() => {
        pendingSaveRef.current = null;
        void doSave();
      }, 180);
    }
  }, []);

  /** 让服务端在改工程之前拿到界面上还没落盘的编辑，否则会被覆盖掉 */
  const flushSave = useCallback(async () => {
    const save = pendingSaveRef.current;
    if (!save) return;
    pendingSaveRef.current = null;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    await save();
  }, []);

  /** 下一条 project:external-update 是本窗口自己触发的：能撤销，但不弹「AI 改动」摘要 */
  const markLocalAction = useCallback(() => {
    localMarksRef.current.push(Date.now() + 60_000);
  }, []);

  const cancelLocalAction = useCallback(() => {
    localMarksRef.current.pop();
  }, []);

  useEffect(() => {
    const onLocalAction = (e: Event) => {
      markLocalAction();
      const saved = flushSave();
      (e as CustomEvent<{ waitUntil?: (p: Promise<void>) => void } | null>).detail?.waitUntil?.(saved);
    };
    window.addEventListener('jsoncut:local-action', onLocalAction);
    window.addEventListener('jsoncut:local-action-failed', cancelLocalAction);
    return () => {
      window.removeEventListener('jsoncut:local-action', onLocalAction);
      window.removeEventListener('jsoncut:local-action-failed', cancelLocalAction);
    };
  }, [markLocalAction, cancelLocalAction, flushSave]);

  /** 调用会改工程的接口（改画幅、导入字幕等）；失败时抛出服务端给的中文原因 */
  const runLocalOp = useCallback(
    async <T = { summary?: string },>(url: string, body: unknown): Promise<T> => {
      await flushSave();
      markLocalAction();
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        return data as T;
      } catch (err) {
        cancelLocalAction();
        throw err;
      }
    },
    [flushSave, markLocalAction, cancelLocalAction]
  );

  // 计时由界面自己往上走，每秒的心跳不需要触发整页重渲染
  const setRecordState = useCallback((next: RecordingState) => {
    setRecordStateRaw((prev) =>
      prev.status === next.status &&
      prev.recordingId === next.recordingId &&
      prev.outputPath === next.outputPath &&
      prev.targetTitle === next.targetTitle &&
      prev.paused === next.paused &&
      prev.note === next.note &&
      prev.error === next.error
        ? prev
        : next
    );
  }, []);

  const applySceneStates = useCallback((list: SceneRenderState[]) => {
    if (list.length === 0) return;
    setSceneStates((prev) => {
      const next = new Map(prev);
      for (const scene of list) next.set(scene.assetId, scene);
      return next;
    });
    for (const scene of list) {
      window.dispatchEvent(new CustomEvent('jsoncut:scene-state', { detail: scene }));
    }
  }, []);

  /** 断线期间的录屏 / 渲染进度会丢，连上后补拉一次 */
  const refreshLiveStates = useCallback(() => {
    fetch('/api/record/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.status && setRecordState(d as RecordingState))
      .catch(() => {});
    fetch('/api/scenes/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.scenes && applySceneStates(d.scenes))
      .catch(() => {});
  }, [setRecordState, applySceneStates]);

  const updateProject = useCallback(
    (updater: (prev: ProjectData) => ProjectData, options?: { recordHistory?: boolean; immediate?: boolean }) => {
      const recordHistory = options?.recordHistory ?? true;
      setProject((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (recordHistory) {
          historyRef.current = [...historyRef.current.slice(-49), prev];
          futureRef.current = [];
        }
        projectRef.current = next;
        persistProject(next, options?.immediate ?? false);
        return next;
      });
    },
    [persistProject]
  );

  const undo = useCallback(() => {
    const prev = historyRef.current.pop();
    if (!prev || !projectRef.current) return;
    futureRef.current.push(projectRef.current);
    projectRef.current = prev;
    setProject(prev);
    persistProject(prev, true);
    showToast('已撤销', 1200);
  }, [persistProject, showToast]);

  const redo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next || !projectRef.current) return;
    historyRef.current.push(projectRef.current);
    projectRef.current = next;
    setProject(next);
    persistProject(next, true);
    showToast('已重做', 1200);
  }, [persistProject, showToast]);

  const revertLastAiEdit = useCallback(() => {
    const snapshot = lastAiBeforeRef.current;
    if (!snapshot || !projectRef.current) return;
    if (aiDiffTimerRef.current) window.clearTimeout(aiDiffTimerRef.current);
    futureRef.current.push(projectRef.current);
    projectRef.current = snapshot;
    lastAiBeforeRef.current = null;
    setProject(snapshot);
    setAiDiff(null);
    persistProject(snapshot, true);
    showToast('已撤销刚才的外部同步修改', 2200);
  }, [persistProject, showToast]);

  const dismissAiDiff = useCallback(() => {
    if (aiDiffTimerRef.current) window.clearTimeout(aiDiffTimerRef.current);
    setAiDiff(null);
  }, []);

  const openProjectFile = useCallback(
    async (filePath: string) => {
      await flushSave();
      const res = await fetch('/api/project/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || '打开文件失败', 3500);
        return false;
      }
      historyRef.current = [];
      futureRef.current = [];
      lastAiBeforeRef.current = null;
      setAiDiff(null);
      setSyncError(null);
      projectRef.current = data.project;
      projectPathRef.current = data.path;
      setProject(data.project);
      setProjectPath(data.path);
      if (data.mediaVersions) setMediaVersions(data.mediaVersions);
      if (data.autoScores) setAutoScores(data.autoScores);
      if (data.sheetMarkers) setSheetMarkers(data.sheetMarkers);
      return true;
    },
    [showToast, flushSave]
  );

  const stopExportPolling = useCallback(() => {
    if (exportPollTimerRef.current) {
      window.clearInterval(exportPollTimerRef.current);
      exportPollTimerRef.current = null;
    }
    exportPollJobIdRef.current = null;
  }, []);

  const applyExportJobUpdate = useCallback(
    (nextJob: ExportJobState) => {
      const current = exportJobRef.current;
      if (
        current &&
        current.jobId === nextJob.jobId &&
        current.status !== 'running' &&
        nextJob.status === 'running'
      ) {
        return;
      }

      if (exportClearTimerRef.current) {
        window.clearTimeout(exportClearTimerRef.current);
        exportClearTimerRef.current = null;
      }

      exportJobRef.current = nextJob;
      setExportJob(nextJob);

      if (nextJob.status === 'running') {
        if (
          nextJob.jobId &&
          nextJob.jobId !== 'pending' &&
          exportPollJobIdRef.current !== nextJob.jobId
        ) {
          stopExportPolling();
          exportPollJobIdRef.current = nextJob.jobId;
          const targetId = nextJob.jobId;
          exportPollTimerRef.current = window.setInterval(() => {
            void fetch(`/api/export/${encodeURIComponent(targetId)}`)
              .then(async (r) => {
                if (r.status === 404) {
                  stopExportPolling();
                  return null;
                }
                if (!r.ok) return null;
                return (await r.json().catch(() => null)) as { job?: ExportJobState } | null;
              })
              .then((d) => {
                if (d?.job) applyExportJobUpdate(d.job);
              })
              .catch(() => {});
          }, 1500);
        }
        return;
      }

      stopExportPolling();

      if (lastTerminalExportIdRef.current !== nextJob.jobId) {
        lastTerminalExportIdRef.current = nextJob.jobId;
        if (nextJob.status === 'done') {
          if (nextJob.outputPath) setLastExportPath(nextJob.outputPath);
          const durStr =
            typeof nextJob.durationMs === 'number'
              ? ` (${(nextJob.durationMs / 1000).toFixed(1)}s)`
              : '';
          showToast(`MP4 导出完成${durStr}`, 4000);
        } else if (nextJob.status === 'cancelled') {
          showToast('已取消 MP4 导出', 2600);
        } else if (nextJob.status === 'error') {
          showToast(`导出失败: ${nextJob.error || '未知错误'}`, 4500);
        }
      }

      const terminalJobId = nextJob.jobId;
      exportClearTimerRef.current = window.setTimeout(() => {
        if (
          exportJobRef.current?.jobId === terminalJobId &&
          exportJobRef.current?.status !== 'running'
        ) {
          exportJobRef.current = null;
          setExportJob(null);
        }
      }, 600);
    },
    [showToast, stopExportPolling]
  );

  const exportMp4 = useCallback(
    async (preset: ExportPreset = 'standard') => {
      if (exportJobRef.current?.status === 'running') return null;

      applyExportJobUpdate({
        jobId: 'pending',
        status: 'running',
        stage: 'preparing',
        stageLabel: '准备工程与音轨',
        percent: 1,
        preset,
      });

      try {
        const res = await fetch('/api/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preset }),
        });
        const data = await res.json().catch(() => ({}));

        if (res.status === 409) {
          const statusRes = await fetch('/api/export/status').catch(() => null);
          const statusData = statusRes?.ok ? await statusRes.json().catch(() => null) : null;
          if (statusData?.job) {
            applyExportJobUpdate(statusData.job as ExportJobState);
            return (statusData.job as ExportJobState).outputPath ?? null;
          }
          exportJobRef.current = null;
          setExportJob(null);
          showToast(data?.error || '已有导出任务正在进行', 3500);
          return null;
        }

        if (!res.ok) {
          exportJobRef.current = null;
          setExportJob(null);
          showToast(`导出失败: ${data?.error || '未知错误'}`, 4500);
          return null;
        }

        if (data?.async || data?.jobId) {
          const job: ExportJobState = data.job ?? {
            jobId: data.jobId,
            status: data.status || 'running',
            stage: data.stage || 'preparing',
            stageLabel: data.stageLabel || '准备工程与音轨',
            percent: typeof data.percent === 'number' ? data.percent : 1,
            outputPath: data.outputPath,
            preset,
          };
          applyExportJobUpdate(job);
          return job.outputPath ?? null;
        }

        applyExportJobUpdate({
          jobId: 'sync',
          status: 'done',
          stage: 'done',
          stageLabel: '导出完成',
          percent: 100,
          outputPath: data.outputPath,
          durationMs: data.durationMs,
          preset,
        });
        return (data.outputPath as string) ?? null;
      } catch (err) {
        exportJobRef.current = null;
        setExportJob(null);
        showToast(`导出失败: ${(err as Error).message}`, 4500);
        return null;
      }
    },
    [applyExportJobUpdate, showToast]
  );

  const cancelExport = useCallback(async () => {
    const cur = exportJobRef.current;
    const endpoint =
      cur?.jobId && cur.jobId !== 'pending'
        ? `/api/export/${encodeURIComponent(cur.jobId)}/cancel`
        : '/api/export/cancel';
    try {
      const res = await fetch(endpoint, { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.job) {
        applyExportJobUpdate(data.job as ExportJobState);
        return true;
      }
      if (res.status === 404) {
        stopExportPolling();
        exportJobRef.current = null;
        setExportJob(null);
      }
      return false;
    } catch {
      return false;
    }
  }, [applyExportJobUpdate, stopExportPolling]);

  const exportCapCut = useCallback(
    async (target: 'capcut' | 'jianying') => {
      try {
        showToast('正在生成草稿（含滤镜片段代理）...', 2400);
        const res = await fetch('/api/capcut/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target }),
        });
        const data = await res.json();
        if (!res.ok) {
          showToast(`导出草稿失败: ${data.error || '未知错误'}`, 4500);
          return null;
        }
        setLastExportPath(data.draftPath);
        const notes: string[] = data.notes ?? [];
        showToast(`已写入 ${data.targetName} 草稿：${data.draftName}${notes.length ? `。注意：${notes.join('；')}` : ''}`, notes.length ? 12000 : 5000);
        return data as { draftPath: string; draftName: string; targetName: string };
      } catch (err) {
        showToast(`导出草稿失败: ${(err as Error).message}`, 4500);
        return null;
      }
    },
    [showToast]
  );

  const sendToJsonSound = useCallback(async () => {
    try {
      showToast('正在生成无声参考片与动作卡点发给 JsonSound...', 2600);
      const res = await fetch('/api/jsonsound/send', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        showToast(`发送失败: ${data.error || '未知错误'}`, 4500);
        return null;
      }
      setLastExportPath(data.scoreDir);
      showToast(`已发送给 JsonSound 编曲（${data.actionCount} 个画面卡点，已加入编曲列表）`, 5000);
      return data;
    } catch (err) {
      showToast(`发送失败: ${(err as Error).message}`, 4500);
      return null;
    }
  }, [showToast]);

  const revealInExplorer = useCallback(async (targetPath: string) => {
    await fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: targetPath }),
    });
  }, []);

  useEffect(() => {
    fetch('/api/project')
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok || !data?.project) {
          throw new Error(data?.error || `HTTP ${r.status}`);
        }
        return data;
      })
      .then((data) => {
        setSyncError(null);
        projectRef.current = data.project;
        projectPathRef.current = data.path;
        setProject(data.project);
        setProjectPath(data.path);
        if (data.mediaVersions) setMediaVersions(data.mediaVersions);
        if (data.autoScores) setAutoScores(data.autoScores);
        if (data.sheetMarkers) setSheetMarkers(data.sheetMarkers);
      })
      .catch((err) => {
        console.error('Failed to load initial project:', err);
        setSyncError(`读取工程失败：${(err as Error).message}`);
      });

    fetch('/api/export/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.job?.status === 'running') {
          applyExportJobUpdate(d.job as ExportJobState);
        }
      })
      .catch(() => {});
  }, [applyExportJobUpdate]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);

      ws.onopen = () => {
        setConnected(true);
        refreshLiveStates();
      };
      ws.onclose = () => {
        setConnected(false);
        reconnectTimer = window.setTimeout(connect, 1500);
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'project:external-update') {
            const currentPath = projectPathRef.current;
            const sameFile =
              !currentPath ||
              !msg.path ||
              msg.path.toLowerCase() === currentPath.toLowerCase();

            const prevProject = sameFile ? projectRef.current : null;
            const { summary, changedIds } = computeAiDiff(prevProject, msg.project);

            let isLocal = false;
            if (sameFile) {
              const now = Date.now();
              localMarksRef.current = localMarksRef.current.filter((expiry) => expiry > now);
              isLocal = localMarksRef.current.shift() !== undefined;
              if (!isLocal && summary && prevProject) {
                isLocal = isRecordingImport(summary, prevProject, msg.project);
              }
            }

            if (prevProject) {
              historyRef.current = [...historyRef.current.slice(-49), prevProject];
              futureRef.current = [];
              if (isLocal) {
                // 旧摘要里的「撤销此次同步」会连这次自己的操作一起撤掉，收起它
                setAiDiff(null);
              } else if (summary) {
                lastAiBeforeRef.current = prevProject;
                setAiDiff(summary);
                scheduleAiDiffDismiss(6000);
              }
            }
            projectRef.current = msg.project;
            projectPathRef.current = msg.path;
            setSyncError(null);
            setProject(msg.project);
            setProjectPath(msg.path);
            if (msg.mediaVersions) setMediaVersions(msg.mediaVersions);
            if (msg.autoScores) setAutoScores(msg.autoScores);
            if (msg.sheetMarkers) setSheetMarkers(msg.sheetMarkers);

            if (changedIds.size > 0) {
              setChangedClipIds(changedIds);
              window.setTimeout(() => setChangedClipIds(new Set()), 2500);
            }
            if (!summary && !isLocal) {
              showToast('已自动同步外部工程改动');
            }
          } else if (msg.type === 'media:updated') {
            if (msg.mediaVersions) setMediaVersions(msg.mediaVersions);
            if (msg.autoScores) setAutoScores(msg.autoScores);
            if (msg.sheetMarkers) setSheetMarkers(msg.sheetMarkers);
            showToast(
              msg.fromJsonSound
                ? 'JsonSound 音频与拍点已自动同步回流'
                : '本地素材已原地热更新（免清缓存）',
              2600
            );
          } else if (msg.type === 'record:state') {
            if (msg.state) setRecordState(msg.state);
          } else if (msg.type === 'scene:state') {
            if (msg.scene) applySceneStates([msg.scene]);
          } else if (msg.type === 'export:progress') {
            applyExportJobUpdate({
              jobId: msg.jobId || exportJobRef.current?.jobId || 'ws_export',
              status: msg.status || 'running',
              stage: msg.stage || 'rendering',
              stageLabel: msg.stageLabel || '渲染编码 MP4',
              percent: typeof msg.percent === 'number' ? msg.percent : 0,
              outputPath: msg.outputPath,
              durationMs: msg.durationMs,
              error: msg.error,
            });
          } else if (msg.type === 'project:error') {
            if (msg.error) {
              setSyncError(`外部 project.json 解析失败：${msg.error}`);
            } else {
              setSyncError(null);
            }
          }
        } catch {
          // ignore malformed ws message
        }
      };
    };

    connect();
    return () => {
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (aiDiffTimerRef.current) window.clearTimeout(aiDiffTimerRef.current);
      if (exportClearTimerRef.current) window.clearTimeout(exportClearTimerRef.current);
      stopExportPolling();
      ws?.close();
    };
  }, [showToast, scheduleAiDiffDismiss, applyExportJobUpdate, stopExportPolling, setRecordState, applySceneStates, refreshLiveStates]);

  return {
    project,
    projectPath,
    mediaVersions,
    autoScores,
    sheetMarkers,
    connected,
    saving,
    changedClipIds,
    aiDiff,
    toast,
    syncError,
    exportJob,
    exportProgress,
    lastExportPath,
    canUndo: historyRef.current.length > 0,
    canRedo: futureRef.current.length > 0,
    updateProject,
    undo,
    redo,
    revertLastAiEdit,
    dismissAiDiff,
    pauseAiDiffDismiss,
    resumeAiDiffDismiss: scheduleAiDiffDismiss,
    dismissSyncError,
    openProjectFile,
    exportMp4,
    cancelExport,
    exportCapCut,
    sendToJsonSound,
    revealInExplorer,
    showToast,
    recordState,
    setRecordState,
    sceneStates,
    flushSave,
    markLocalAction,
    cancelLocalAction,
    runLocalOp,
  };
}
