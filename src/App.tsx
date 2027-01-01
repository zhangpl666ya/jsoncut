import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Sparkles, Undo2, X } from 'lucide-react';
import { TopBar } from './components/TopBar.tsx';
import { PreviewCanvas } from './components/PreviewCanvas.tsx';
import { Timeline } from './components/Timeline.tsx';
import { Inspector, type InspectorTab } from './components/Inspector.tsx';
import { AiSoundModal } from './components/AiSoundModal.tsx';
import { ProjectMenu } from './components/ProjectMenu.tsx';
import { ProjectSettingsModal } from './components/ProjectSettingsModal.tsx';
import { ShortcutsModal } from './components/ShortcutsModal.tsx';
import { AssetsPanel } from './components/AssetsPanel.tsx';
import { EffectsPanel } from './components/EffectsPanel.tsx';
import { LeftPanel, type LeftTab } from './components/LeftPanel.tsx';
import { NotesPanel } from './components/NotesPanel.tsx';
import { ScenesPanel } from './components/ScenesPanel.tsx';
import { TextPanel } from './components/TextPanel.tsx';
import { RecorderModal, RecordCountdown } from './components/RecorderModal.tsx';
import { AgentConnectModal, useAgents } from './components/AgentConnectModal.tsx';
import { EmptyState } from './components/EmptyState.tsx';
import { RoughCutModal } from './components/RoughCutModal.tsx';
import { useRecorder } from './hooks/useRecorder.ts';
import { useProjectSync } from './hooks/useProjectSync.ts';
import { usePlaybackClock } from './hooks/usePlaybackClock.ts';
import type { Asset, Clip, ProjectMeta, TimelineMarker, Track } from './types.ts';
import {
  collectSelectedClipsForCopy,
  defaultClipDuration,
  insertTrackInGroup,
  pasteCopiedClips,
  placeNewClip,
  resolveNonOverlappingStart,
  type CopiedClipItem,
} from './utils/timeline.ts';
import { sliceClip } from './utils/clipSlice.ts';
import { shiftKeyframes } from './utils/keyframes.ts';
import { loadView, saveView } from './utils/viewState.ts';
import { captionLayout, type CaptionPreset } from './utils/captionPresets.ts';

function toastTone(msg: string): 'error' | 'success' | 'info' {
  if (/失败|错误|无法|不能|出错|找不到|未找到|冲突/.test(msg)) return 'error';
  if (/^已|成功|完成|写入|已复制/.test(msg)) return 'success';
  return 'info';
}

export default function App() {
  const {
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
    fileProblems,
    exportJob,
    exportProgress,
    lastExportPath,
    canUndo,
    canRedo,
    updateProject,
    undo,
    redo,
    revertLastAiEdit,
    dismissAiDiff,
    pauseAiDiffDismiss,
    resumeAiDiffDismiss,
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
    flushSave,
    markLocalAction,
    cancelLocalAction,
    runLocalOp,
  } = useProjectSync();

  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialTime = useMemo(() => {
    const t = Number(urlParams.get('time'));
    return Number.isFinite(t) && t >= 0 ? t : 0;
  }, [urlParams]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [selectedClipIds, setSelectedClipIds] = useState<Set<string>>(() => {
    const s = urlParams.get('select');
    return s ? new Set([s]) : new Set();
  });
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('picture');
  const [leftTab, setLeftTabState] = useState<LeftTab | null>(() => {
    if (urlParams.get('tab') === 'notes') return 'notes';
    const saved = localStorage.getItem('jsoncut.leftTab');
    return saved === '' ? null : ((saved as LeftTab | null) ?? 'assets');
  });
  const setLeftTab = useCallback((tab: LeftTab | null) => {
    setLeftTabState(tab);
    localStorage.setItem('jsoncut.leftTab', tab ?? '');
  }, []);
  const [jsonSoundOpen, setJsonSoundOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const closeProjectMenu = useCallback(() => setProjectMenuOpen(false), []);
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** 刚录好的素材：素材库里标出来，用上或切换工程后消失 */
  const [freshAssetId, setFreshAssetId] = useState<string | null>(null);
  const [recorderOpen, setRecorderOpen] = useState(false);
  const [roughOpen, setRoughOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const agentsState = useAgents();
  const [pinMode, setPinMode] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [soloTrackIds, setSoloTrackIds] = useState<Set<string>>(new Set());
  const [liveMarkers, setLiveMarkers] = useState<TimelineMarker[]>([]);

  const handleToggleTrackSolo = useCallback((trackId: string) => {
    setSoloTrackIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
  }, []);

  useEffect(() => {
    setSelectedClipIds((prev) => (firstPathRef.current ? new Set() : prev));
    setSoloTrackIds(new Set());
    setFreshAssetId(null);
  }, [projectPath]);

  const primarySelectedClipId = useMemo(() => {
    for (const id of selectedClipIds) return id;
    return null;
  }, [selectedClipIds]);

  const setSingleSelectedClip = useCallback((id: string | null) => {
    setSelectedClipIds(id ? new Set([id]) : new Set());
  }, []);

  const totalDuration = useMemo(() => {
    if (!project) return Math.max(10, initialTime);
    let maxT = 0;
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        maxT = Math.max(maxT, clip.start + clip.duration);
      }
    }
    return Math.max(1, Number(maxT.toFixed(2)));
  }, [project, initialTime]);

  const clock = usePlaybackClock(initialTime, totalDuration);

  // 每个工程记住自己的播放头；网址里指定了时间的那次打开听网址的
  const firstPathRef = useRef('');
  useEffect(() => {
    if (!projectPath) return;
    const fromUrl = !firstPathRef.current && urlParams.has('time');
    firstPathRef.current = projectPath;
    setIsPlaying(false);
    if (!fromUrl) clock.seek(loadView(projectPath)?.time ?? 0);
    const save = () => saveView(projectPath, { time: Number(clock.getTime().toFixed(2)) });
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [projectPath, clock, urlParams]);

  const handleSeek = useCallback(
    (t: number) => {
      setIsPlaying(false);
      setPlaybackRate(1);
      clock.seek(t);
    },
    [clock]
  );

  const getCurrentTime = useCallback(() => clock.getTime(), [clock]);

  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);
  const webMessageQueueRef = useRef<Promise<void>>(Promise.resolve());
  const copiedClipsRef = useRef<CopiedClipItem[]>([]);

  const handleRecorded = useCallback((assetId: string) => {
    setLeftTab('assets');
    setFreshAssetId(assetId);
  }, [setLeftTab]);

  const recorder = useRecorder({
    project,
    serverState: recordState,
    setServerState: setRecordState,
    flushSave,
    showToast,
    onImported: handleRecorded,
  });
  const { active: activeRecording, countdown, starting, cancelCountdown, stop: stopRecording } = recorder;

  const toggleRecording = useCallback(() => {
    if (countdown !== null) cancelCountdown();
    else if (activeRecording) void stopRecording();
    else if (!starting) setRecorderOpen(true);
  }, [countdown, starting, activeRecording, cancelCountdown, stopRecording]);

  const handlePickMedia = useCallback(() => {
    if (window.chrome?.webview) {
      window.chrome.webview.postMessage({ type: 'pick-media' });
    } else {
      showToast('请直接将本地视频/图片/音频拖入桌面版 JsonCut 窗口');
    }
  }, [showToast]);

  const handleImportSubtitles = useCallback(
    async (file: File) => {
      try {
        const bytes = await file.arrayBuffer();
        let content: string;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          // 国内不少字幕文件仍是 GBK
          content = new TextDecoder('gb18030').decode(bytes);
        }
        const data = await runLocalOp<{ summary: string }>('/api/ops/subtitles', { content });
        showToast(data.summary ? `已导入字幕：${data.summary}` : '已导入字幕', 3500);
      } catch (err) {
        showToast(`导入字幕失败：${(err as Error).message}`, 5000);
      }
    },
    [runLocalOp, showToast]
  );

  const handleExportSrt = useCallback(async () => {
    try {
      await flushSave();
      const res = await fetch('/api/ops/srt');
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (blob.size === 0) {
        showToast('工程里还没有字幕，无法导出 SRT', 3000);
        return;
      }
      const disposition = res.headers.get('Content-Disposition') || '';
      const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = encoded ? decodeURIComponent(encoded) : plain || `${project?.meta.title || 'subtitles'}.srt`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      showToast('已导出字幕 SRT');
    } catch (err) {
      showToast(`导出字幕失败：${(err as Error).message}`, 5000);
    }
  }, [flushSave, project?.meta.title, showToast]);

  const handleReframe = useCallback(
    async (size: string, mode: 'fill' | 'fit') => {
      try {
        const data = await runLocalOp<{ summary: string }>('/api/ops/reframe', { size, mode });
        showToast(data.summary ? `已改画幅：${data.summary}` : `已改为 ${size}`, 3500);
      } catch (err) {
        showToast(`改画幅失败：${(err as Error).message}`, 5000);
      }
    },
    [runLocalOp, showToast]
  );

  const handleCopyAiPrompt = useCallback(() => {
    if (!project) return;
    const { width, height, fps } = project.meta;
    const text = `请用 JsonCut 帮我做视频。\n当前工程：${projectPath}\n画幅：${width}×${height} · ${fps}fps\n先运行 \`jsoncut guide\` 阅读用法，再直接改这个工程，窗口会实时更新。\n我想做的是：`;
    navigator.clipboard.writeText(text).then(
      () => showToast('已复制提示词，发给你的 AI 并补上想做什么', 3500),
      () => showToast('复制失败，请检查浏览器的剪贴板权限', 3500)
    );
  }, [project, projectPath, showToast]);

  // Listen to native desktop host (JsonCut.exe WebView2) events
  useEffect(() => {
    const wv = window.chrome?.webview;
    if (!wv) return;
    const enqueueTask = (task: () => Promise<void>) => {
      webMessageQueueRef.current = webMessageQueueRef.current.then(task, task);
    };
    const onMessage = (ev: { data: unknown }) => {
      const msg = ev.data as { type?: string; path?: string; maximized?: boolean } | null;
      if (!msg?.type) return;
      if (msg.type === 'window-state') {
        setIsMaximized(Boolean(msg.maximized));
        return;
      }
      if (!msg.path) return;
      const targetPath = msg.path;
      if (msg.type === 'open-project') {
        enqueueTask(async () => {
          setProjectMenuOpen(false);
          setJsonSoundOpen(false);
          await openProjectFile(targetPath);
        });
      } else if (msg.type === 'import-aisound' || msg.type === 'import-jsonsound') {
        enqueueTask(async () => {
          try {
            await flushSave();
            markLocalAction();
            const res = await fetch('/api/jsonsound/import', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sourcePath: targetPath,
                start: clock.getTime(),
                includeMarkers: true,
              }),
            });
            const d = await res.json();
            if (d.ok) {
              setSingleSelectedClip(d.clipId);
              showToast(`已导入 JsonSound 音频${d.markerCount ? `（关联 ${d.markerCount} 个卡点）` : ''}`);
            } else {
              cancelLocalAction();
              showToast(d.error || '导入失败', 3500);
            }
          } catch {
            cancelLocalAction();
            showToast('导入失败', 3000);
          }
        });
      } else if (msg.type === 'import-media') {
        enqueueTask(async () => {
          try {
            await flushSave();
            markLocalAction();
            const res = await fetch('/api/media/import', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filePath: targetPath, start: clock.getTime() }),
            });
            const d = await res.json();
            if (d.ok) {
              setSingleSelectedClip(d.clipId);
              showToast('已导入本地素材到时间轴');
            } else {
              cancelLocalAction();
              showToast(d.error || '导入素材失败', 3500);
            }
          } catch {
            cancelLocalAction();
            showToast('导入素材失败', 3000);
          }
        });
      }
    };
    wv.addEventListener('message', onMessage);
    wv.postMessage({ type: 'web-ready' });
    return () => wv.removeEventListener('message', onMessage);
  }, [openProjectFile, showToast, setSingleSelectedClip, clock, flushSave, markLocalAction, cancelLocalAction]);

  // Smooth requestAnimationFrame playback loop supporting J / K / L shuttle speed (zero React state ticks)
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }

    lastFrameRef.current = performance.now();
    const tick = (now: number) => {
      const dt = ((now - lastFrameRef.current) / 1000) * playbackRate;
      lastFrameRef.current = now;
      const prev = clock.getTime();
      const next = prev + dt;
      if (next >= totalDuration) {
        clock.setTime(totalDuration);
        setIsPlaying(false);
        setPlaybackRate(1);
        return;
      }
      if (next <= 0 && playbackRate < 0) {
        clock.setTime(0);
        setIsPlaying(false);
        setPlaybackRate(1);
        return;
      }
      clock.setTime(Math.max(0, next));
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [isPlaying, playbackRate, totalDuration, clock]);

  const handleUpdateClip = useCallback(
    (clipId: string, updater: (clip: Clip) => Clip, options?: { recordHistory?: boolean }) => {
      updateProject(
        (prev) => ({
          ...prev,
          tracks: prev.tracks.map((track) => ({
            ...track,
            clips: track.clips.map((c) => (c.id === clipId ? updater(c) : c)),
          })),
        }),
        options
      );
    },
    [updateProject]
  );

  const handleUpdateMeta = useCallback(
    (updater: (meta: ProjectMeta) => ProjectMeta, options?: { recordHistory?: boolean }) => {
      updateProject(
        (prev) => ({
          ...prev,
          meta: updater(prev.meta),
        }),
        options
      );
    },
    [updateProject]
  );

  const handleMoveClipToTrack = useCallback(
    (
      clipId: string,
      targetTrackId: string,
      nextStart: number,
      options?: { recordHistory?: boolean }
    ) => {
      updateProject(
        (prev) => {
          let moving: Clip | null = null;
          for (const t of prev.tracks) {
            const found = t.clips.find((c) => c.id === clipId);
            if (found) {
              moving = { ...found, start: nextStart };
              break;
            }
          }
          if (!moving) return prev;
          return {
            ...prev,
            tracks: prev.tracks.map((t) => {
              const without = t.clips.filter((c) => c.id !== clipId);
              if (t.id === targetTrackId) {
                const inserted = [...without, moving!].sort((a, b) => a.start - b.start);
                return { ...t, clips: inserted };
              }
              return { ...t, clips: without };
            }),
          };
        },
        options
      );
    },
    [updateProject]
  );

  const handleBatchMoveClips = useCallback(
    (updates: Record<string, number>, options?: { recordHistory?: boolean }) => {
      updateProject(
        (prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => {
            const moving = t.clips.filter((c) => updates[c.id] !== undefined);
            if (moving.length === 0) return t;
            const staticClips = t.clips.filter((c) => updates[c.id] === undefined);
            const avgDelta =
              moving.reduce((sum, c) => sum + (updates[c.id] - c.start), 0) / moving.length;
            const orderedMoving = [...moving].sort((a, b) =>
              avgDelta > 0 ? updates[b.id] - updates[a.id] : updates[a.id] - updates[b.id]
            );
            const placed = [...staticClips];
            for (const c of orderedMoving) {
              const safeStart = resolveNonOverlappingStart(placed, updates[c.id], c.duration);
              placed.push({ ...c, start: safeStart });
            }
            placed.sort((a, b) => a.start - b.start);
            return { ...t, clips: placed };
          }),
        }),
        options
      );
    },
    [updateProject]
  );

  // Rolling Edit: move the shared cut seam between two butt-joined clips simultaneously
  const handleRollSeam = useCallback(
    (
      leftClipId: string,
      rightClipId: string,
      nextSeamTime: number,
      options?: { recordHistory?: boolean }
    ) => {
      updateProject(
        (prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => ({
            ...t,
            clips: t.clips.map((c) => {
              if (c.id === leftClipId) {
                const nextDur = Math.max(0.2, Number((nextSeamTime - c.start).toFixed(2)));
                return { ...c, duration: nextDur };
              }
              if (c.id === rightClipId) {
                const origEnd = c.start + c.duration;
                const delta = nextSeamTime - c.start;
                const speed = c.speed ?? 1;
                const nextDur = Math.max(0.2, Number((origEnd - nextSeamTime).toFixed(2)));
                const nextTrim =
                  c.assetId !== undefined
                    ? Math.max(0, Number(((c.trimStart ?? 0) + delta * speed).toFixed(3)))
                    : c.trimStart;
                return shiftKeyframes({ ...c, start: nextSeamTime, duration: nextDur, trimStart: nextTrim }, delta);
              }
              return c;
            }),
          })),
        }),
        options
      );
    },
    [updateProject]
  );

  const handleSplitClip = useCallback(() => {
    if (!project) return;
    const curTime = clock.getTime();
    let targetTrackId: string | null = null;
    let targetClip: Clip | null = null;

    for (const track of project.tracks) {
      for (const clip of track.clips) {
        if (selectedClipIds.size > 0 && !selectedClipIds.has(clip.id)) continue;
        if (curTime > clip.start + 0.15 && curTime < clip.start + clip.duration - 0.15) {
          targetTrackId = track.id;
          targetClip = clip;
          break;
        }
      }
      if (targetClip) break;
    }

    if (!targetClip || !targetTrackId) {
      showToast('请将播放头移到片段中间后再按 S 切断', 2000);
      return;
    }

    const cutPoint = Number(curTime.toFixed(2));
    const leftDur = Number((cutPoint - targetClip.start).toFixed(2));
    const suffix = Date.now().toString(36).slice(-3);
    const rightId = `${targetClip.id}_${suffix}`;

    const assetType = targetClip.assetId ? project.assets[targetClip.assetId]?.type : undefined;
    const hasSource = assetType === 'video' || assetType === 'audio';
    const leftClip = sliceClip(targetClip, 0, leftDur, true, false, hasSource);
    const rightClip: Clip = {
      ...sliceClip(targetClip, leftDur, targetClip.duration, false, true, hasSource),
      id: rightId,
      ...(targetClip.name && { name: `${targetClip.name} (2)` }),
    };

    updateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => {
        if (t.id !== targetTrackId) return t;
        const nextClips: Clip[] = [];
        for (const c of t.clips) {
          if (c.id === targetClip!.id) nextClips.push(leftClip, rightClip);
          else nextClips.push(c);
        }
        return { ...t, clips: nextClips };
      }),
    }));
    setSingleSelectedClip(rightId);
    showToast(`已在 ${cutPoint.toFixed(2)}s 切断`, 1600);
  }, [project, selectedClipIds, clock, updateProject, showToast, setSingleSelectedClip]);

  const handleAddText = useCallback(
    (preset: CaptionPreset = 'clean') => {
      const id = `txt_${Date.now().toString(36).slice(-4)}`;
      updateProject((prev) => {
        const text = '双击修改文字';
        const { style, y } = captionLayout(prev.meta, text, preset);
        const clip: Clip = {
          id,
          text,
          start: Number(clock.getTime().toFixed(2)),
          duration: 3,
          transform: { x: 0, y, scale: 1, opacity: 1 },
          style,
        };
        return { ...prev, tracks: placeNewClip(prev.tracks, 'text', clip) };
      });
      setSingleSelectedClip(id);
      showToast('已添加文字，双击画面可直接改', 2000);
    },
    [clock, updateProject, showToast, setSingleSelectedClip]
  );

  const handleAddAssetToTimeline = useCallback(
    (assetId: string, asset: Asset, at?: { time: number; trackId?: string }) => {
      const start = Number((at?.time ?? clock.getTime()).toFixed(2));
      const duration = defaultClipDuration(asset);
      const id = `clip_${Date.now().toString(36).slice(-4)}`;
      const fileName = asset.src.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || assetId;
      const trackType: Track['type'] = asset.type === 'audio' ? 'audio' : 'video';

      const newClip: Clip =
        trackType === 'audio'
          ? {
              id,
              name: fileName,
              assetId,
              start,
              duration,
              trimStart: 0,
              volume: 0.85,
              fadeIn: 0.1,
              fadeOut: 0.3,
            }
          : {
              id,
              name: fileName,
              assetId,
              start,
              duration,
              trimStart: 0,
              volume: asset.type === 'video' ? 1 : undefined,
              transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
            };

      updateProject((prev) => ({ ...prev, tracks: placeNewClip(prev.tracks, trackType, newClip, at?.trackId) }));

      setSingleSelectedClip(id);
      showToast(`已将「${fileName}」添加到时间轴`, 1600);
    },
    [clock, updateProject, showToast, setSingleSelectedClip]
  );

  const handlePruneUnusedAssets = useCallback(async () => {
    try {
      const data = await runLocalOp<{ removed: number }>('/api/assets/prune', {});
      showToast(`已清理 ${data.removed} 个未引用的素材`, 2000);
    } catch (err) {
      showToast(`清理素材失败：${(err as Error).message}`, 3500);
    }
  }, [runLocalOp, showToast]);

  const handleAddTrack = useCallback(
    (type: Track['type']) => {
      const labels: Record<Track['type'], string> = {
        video: '视频轨',
        text: '字幕轨',
        audio: '音频轨',
      };
      updateProject((prev) => {
        const count = prev.tracks.filter((t) => t.type === type).length;
        const newTrack: Track = {
          id: `track_${type}_${Date.now().toString(36).slice(-4)}`,
          type,
          name: `${labels[type]} ${count + 1}`,
          clips: [],
        };
        return {
          ...prev,
          tracks: insertTrackInGroup(prev.tracks, newTrack),
        };
      });
      showToast(`已新建${labels[type]}`, 1400);
    },
    [updateProject, showToast]
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      updateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.filter((t) => t.id !== trackId),
      }));
      showToast('已删除空轨道', 1400);
    },
    [updateProject, showToast]
  );

  const handleDeleteClips = useCallback(
    (ids: Set<string>) => {
      if (ids.size === 0) return;
      updateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((track) => ({
          ...track,
          clips: track.clips.filter((c) => !ids.has(c.id)),
        })),
      }));
      setSelectedClipIds(new Set());
      showToast(ids.size > 1 ? `已删除 ${ids.size} 个片段` : '已删除片段并写回 JSON', 1500);
    },
    [updateProject, showToast]
  );

  const handleCopyClips = useCallback(() => {
    if (!project || selectedClipIds.size === 0) return false;
    const copied = collectSelectedClipsForCopy(project.tracks, selectedClipIds);
    if (copied.length === 0) return false;
    copiedClipsRef.current = copied;
    showToast(
      copied.length > 1 ? `已复制 ${copied.length} 个片段（按 Ctrl+V 粘贴）` : '已复制片段（按 Ctrl+V 粘贴）',
      1600
    );
    return true;
  }, [project, selectedClipIds, showToast]);

  const handlePasteClips = useCallback(() => {
    const copied = copiedClipsRef.current;
    if (!project || copied.length === 0) return false;
    const anchorTime = clock.getTime();
    let pastedIds: string[] = [];
    updateProject((prev) => {
      const res = pasteCopiedClips(prev.tracks, copied, anchorTime);
      pastedIds = res.pastedIds;
      return { ...prev, tracks: res.tracks };
    });
    if (pastedIds.length > 0) {
      setSelectedClipIds(new Set(pastedIds));
      showToast(pastedIds.length > 1 ? `已粘贴 ${pastedIds.length} 个片段` : '已粘贴片段', 1600);
    }
    return true;
  }, [project, clock, updateProject, showToast]);

  const handleOpenInJsonSound = useCallback(
    async (targetPath: string) => {
      try {
        const res = await fetch('/api/jsonsound/open', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: targetPath }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          showToast(data?.error || '打开 JsonSound 失败', 4000);
          return;
        }
        showToast('已在 JsonSound 中打开', 2200);
      } catch (err) {
        showToast(`打开 JsonSound 失败: ${(err as Error).message}`, 4000);
      }
    },
    [showToast]
  );

  const handleToggleTrackFlag = useCallback(
    (trackId: string, flag: 'muted' | 'hidden') => {
      updateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, [flag]: !t[flag] } : t)),
      }));
    },
    [updateProject]
  );

  const handleAddAnnotation = useCallback(
    (text: string) => {
      const id = `note_${Date.now().toString(36).slice(-4)}`;
      updateProject((prev) => ({
        ...prev,
        annotations: [
          ...prev.annotations,
          {
            id,
            time: Number(clock.getTime().toFixed(2)),
            clipId: primarySelectedClipId ?? undefined,
            text,
            resolved: false,
          },
        ],
      }));
      showToast('批注已写入 project.json', 1800);
    },
    [clock, primarySelectedClipId, updateProject, showToast]
  );

  const handleAddSpatialAnnotation = useCallback(
    (payload: { x: number; y: number; text: string; time?: number }) => {
      const id = `pin_${Date.now().toString(36).slice(-4)}`;
      const pinTime = Number((payload.time ?? clock.getTime()).toFixed(2));
      updateProject((prev) => ({
        ...prev,
        annotations: [
          ...prev.annotations,
          {
            id,
            time: pinTime,
            clipId: primarySelectedClipId ?? undefined,
            x: payload.x,
            y: payload.y,
            text: payload.text,
            resolved: false,
          },
        ],
      }));
      setLeftTab('notes');
      showToast(`已在 (${payload.x}, ${payload.y}) 锚定批注并写入 JSON`, 2000);
    },
    [clock, primarySelectedClipId, updateProject, showToast]
  );

  const handleToggleAnnotation = useCallback(
    (id: string) => {
      updateProject((prev) => ({
        ...prev,
        annotations: prev.annotations.map((n) =>
          n.id === id ? { ...n, resolved: !n.resolved } : n
        ),
      }));
    },
    [updateProject]
  );

  const handleDeleteAnnotation = useCallback(
    (id: string) => {
      updateProject((prev) => ({
        ...prev,
        annotations: prev.annotations.filter((n) => n.id !== id),
      }));
    },
    [updateProject]
  );

  const handleCopyContext = useCallback(
    (text: string) => {
      navigator.clipboard.writeText(text).then(() => {
        showToast('已复制上下文，可直接发给 AGY / Claude Code');
      });
    },
    [showToast]
  );

  const anyModalOpen =
    projectMenuOpen ||
    projectSettingsOpen ||
    jsonSoundOpen ||
    shortcutsOpen ||
    recorderOpen ||
    agentsOpen ||
    countdown !== null;

  // Global keyboard shortcuts: Space, J/K/L shuttle, ArrowLeft/Right frame step, S split, Ctrl+C/V copy/paste, Ctrl+Z undo, M note, Delete
  useEffect(() => {
    const fps = project?.meta?.fps || 30;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      // 拖完滑块焦点还在上面：空格、S 等照常用，方向键留给滑块
      const onSlider = tag === 'INPUT' && (target as HTMLInputElement).type === 'range' && !e.key.startsWith('Arrow');
      if ((tag === 'INPUT' && !onSlider) || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      // A dialog is on top: don't let Space / S / Delete act on the timeline hidden behind it
      // (Undo / redo still work, e.g. to step back a live change made in 工程设置.)
      if (anyModalOpen && !((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key))) return;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setProjectMenuOpen(true);
        return;
      }

      if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        setPlaybackRate(1);
        setIsPlaying((p) => !p);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setPlaybackRate(1);
        const frames = e.shiftKey ? 10 : 1;
        // 按帧号走：累加秒数会越按越偏
        const frame = Math.round(clock.getTime() * fps) + (e.key === 'ArrowRight' ? frames : -frames);
        clock.seek(Math.max(0, Math.min(totalDuration, frame / fps)));
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsPlaying(false);
        setPlaybackRate(1);
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setIsPlaying(true);
        setPlaybackRate((r) => (!isPlaying || r <= 0 ? 1 : r < 2 ? 2 : 4));
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setIsPlaying(true);
        setPlaybackRate((r) => (!isPlaying || r >= 0 ? -1 : -2));
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c') {
        if (selectedClipIds.size > 0 && !window.getSelection()?.toString()) {
          e.preventDefault();
          handleCopyClips();
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'v') {
        if (copiedClipsRef.current.length > 0) {
          e.preventDefault();
          handlePasteClips();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSplitClip();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        toggleRecording();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        setLeftTab('notes');
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setPinMode((p) => !p);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedClipIds.size > 0) {
        e.preventDefault();
        handleDeleteClips(selectedClipIds);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [project?.meta?.fps, totalDuration, isPlaying, clock, undo, redo, selectedClipIds, handleDeleteClips, handleSplitClip, handleCopyClips, handlePasteClips, anyModalOpen, toggleRecording]);

  const selectedVideoClips = useMemo(
    () =>
      project?.tracks.filter((t) => t.type === 'video').flatMap((t) => t.clips.filter((c) => selectedClipIds.has(c.id))) ?? [],
    [project, selectedClipIds]
  );

  if (!project) {
    return (
      <div className="h-screen w-screen bg-[#F5F6F8] flex items-center justify-center">
        <div className="text-center space-y-2 max-w-md px-4">
          {syncError ? (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 space-y-1.5"
            >
              <div className="font-semibold flex items-center justify-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-red-600" />
                <span>工程加载失败</span>
              </div>
              <div className="break-all text-red-700">{syncError}</div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 jt-backdrop-in">
              <div className="relative w-12 h-12">
                <img
                  src="/icon.png"
                  alt=""
                  className="w-12 h-12 rounded-xl shadow-sm border border-gray-200/80 object-cover"
                />
                <div className="absolute -inset-1.5 rounded-2xl border-2 border-transparent border-t-gray-900/70 animate-spin" />
              </div>
              <div className="text-[13px] font-semibold text-gray-900 tracking-tight">JsonCut</div>
              <div className="text-xs text-gray-600">正在连接本地服务，马上就好…</div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#F5F6F8] overflow-hidden relative"
      onDragOver={(e) => {
        if (window.chrome?.webview || e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer?.files ?? []);
        const subtitle = files.find((f) => /\.(srt|vtt)$/i.test(f.name));
        if (subtitle) {
          e.preventDefault();
          void handleImportSubtitles(subtitle);
          return;
        }
        if (!window.chrome?.webview && files.length > 0) {
          // 不拦住的话浏览器会直接打开这个文件，编辑器就没了
          e.preventDefault();
          showToast('浏览器里只能拖入 .srt / .vtt 字幕；视频、图片、音频请拖进桌面版 JsonCut');
          return;
        }
        const wv = window.chrome?.webview;
        if (wv?.postMessageWithAdditionalObjects && e.dataTransfer?.files?.length) {
          e.preventDefault();
          wv.postMessageWithAdditionalObjects('drop', e.dataTransfer.files);
        }
      }}
    >
      <TopBar
        project={project}
        projectPath={projectPath}
        connected={connected}
        saving={saving}
        exportProgress={exportProgress}
        exportJob={exportJob}
        lastExportPath={lastExportPath}
        canUndo={canUndo}
        canRedo={canRedo}
        isMaximized={isMaximized}
        projectMenuOpen={projectMenuOpen}
        onToggleProjectMenu={() => setProjectMenuOpen((o) => !o)}
        projectMenu={
          projectMenuOpen && (
            <ProjectMenu
              activePath={projectPath}
              onClose={closeProjectMenu}
              onOpenProject={openProjectFile}
              onCreated={openProjectFile}
              onRevealPath={(p) => void revealInExplorer(p)}
              onRoughCut={() => setRoughOpen(true)}
              showToast={showToast}
            />
          )
        }
        onOpenProjectSettings={() => setProjectSettingsOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onUndo={undo}
        onRedo={redo}
        onExportMp4={(preset) => void exportMp4(preset)}
        onCancelExport={() => void cancelExport()}
        onExportCapCut={(target) => void exportCapCut(target)}
        onSendToJsonSound={() => void sendToJsonSound()}
        onRevealPath={(p) => void revealInExplorer(p)}
        recording={activeRecording}
        onOpenRecorder={() => setRecorderOpen(true)}
        onPauseRecording={() => void recorder.togglePause()}
        onStopRecording={() => void stopRecording()}
        agentsPending={agentsState.pending}
        onOpenAgents={() => setAgentsOpen(true)}
        onExportSrt={() => void handleExportSrt()}
      />

      {syncError && (
        <div
          role="alert"
          className="shrink-0 bg-red-50 border-b border-red-200 px-4 py-2 flex items-center justify-between gap-3 text-xs text-red-800"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span className="font-medium truncate" title={syncError}>
              {syncError}
            </span>
          </div>
          <button
            onClick={dismissSyncError}
            aria-label="关闭错误提示"
            className="p-1 rounded-md text-red-600 hover:bg-red-100 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {fileProblems.length > 0 && (
        <div role="alert" className="shrink-0 bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-start gap-2 text-xs leading-5 text-amber-900">
          <AlertCircle className="w-4 h-4 mt-0.5 text-amber-600 shrink-0" />
          <span className="min-w-0 break-words">
            工程文件里有 {fileProblems.length} 处写法不对，没能读进来：{fileProblems.slice(0, 3).join('；')}
            {fileProblems.length > 3 && ' 等'}。在这里改动并保存时，会先把原文件另存为 .bak。
          </span>
        </div>
      )}

      <main className="flex-1 flex min-h-0 min-w-0">
        <LeftPanel
          tab={leftTab}
          onTab={setLeftTab}
          noteCount={project.annotations.filter((a) => !a.resolved).length}
        >
          {leftTab === 'assets' && (
            <AssetsPanel
              project={project}
              mediaVersions={mediaVersions}
              onAddAssetToTimeline={handleAddAssetToTimeline}
              onPickLocalMedia={handlePickMedia}
              onPruneUnused={handlePruneUnusedAssets}
              onOpenJsonSound={() => setJsonSoundOpen(true)}
              freshAssetId={freshAssetId}
            />
          )}
          {leftTab === 'scenes' && <ScenesPanel onSceneAdded={setSingleSelectedClip} />}
          {leftTab === 'text' && (
            <TextPanel
              onAddText={handleAddText}
              onImportSubtitles={(file) => void handleImportSubtitles(file)}
              onExportSrt={() => void handleExportSrt()}
            />
          )}
          {leftTab === 'effects' && <EffectsPanel clips={selectedVideoClips} onUpdateClip={handleUpdateClip} />}
          {leftTab === 'notes' && (
            <NotesPanel
              project={project}
              projectPath={projectPath}
              totalDuration={totalDuration}
              liveMarkers={liveMarkers}
              onAddAnnotation={handleAddAnnotation}
              onToggleAnnotation={handleToggleAnnotation}
              onDeleteAnnotation={handleDeleteAnnotation}
              onSeek={handleSeek}
              onCopyContext={handleCopyContext}
            />
          )}
        </LeftPanel>

        <div className="flex-1 flex min-w-0 min-h-0 relative">
          <PreviewCanvas
            project={project}
            mediaVersions={mediaVersions}
            soloTrackIds={soloTrackIds}
            clock={clock}
            totalDuration={totalDuration}
            isPlaying={isPlaying}
            playbackRate={playbackRate}
            selectedClipId={primarySelectedClipId}
            maskMode={inspectorTab === 'mask'}
            pinMode={pinMode}
            onTogglePinMode={() => setPinMode((p) => !p)}
            onAddSpatialAnnotation={handleAddSpatialAnnotation}
            onSelectAnnotationPin={() => setLeftTab('notes')}
            onTogglePlay={() => {
              setPlaybackRate(1);
              setIsPlaying((p) => !p);
            }}
            onSeek={handleSeek}
            onSelectClip={setSingleSelectedClip}
            onUpdateClip={handleUpdateClip}
          />
          {!pinMode && project.tracks.every((t) => t.clips.length === 0) && (
            <EmptyState
              onImport={handlePickMedia}
              onRecord={toggleRecording}
              onRoughCut={() => setRoughOpen(true)}
              onCopyPrompt={handleCopyAiPrompt}
            />
          )}
        </div>

        <Inspector
          project={project}
          projectPath={projectPath}
          totalDuration={totalDuration}
          selectedClipId={primarySelectedClipId}
          tab={inspectorTab}
          onTabChange={setInspectorTab}
          clock={clock}
          onSeek={handleSeek}
          onUpdateClip={handleUpdateClip}
          onDeleteClip={(id) => handleDeleteClips(new Set([id]))}
          onCopyContext={handleCopyContext}
          onOpenInJsonSound={handleOpenInJsonSound}
          onOpenProjectSettings={() => setProjectSettingsOpen(true)}
        />
      </main>

      <Timeline
        project={project}
        projectPath={projectPath}
        mediaVersions={mediaVersions}
        autoScores={autoScores}
        sheetMarkers={sheetMarkers}
        soloTrackIds={soloTrackIds}
        clock={clock}
        totalDuration={totalDuration}
        isPlaying={isPlaying}
        selectedClipIds={selectedClipIds}
        changedClipIds={changedClipIds}
        onSeek={handleSeek}
        onSelectClips={setSelectedClipIds}
        onUpdateClip={handleUpdateClip}
        onMoveClipToTrack={handleMoveClipToTrack}
        onBatchMoveClips={handleBatchMoveClips}
        onRollSeam={handleRollSeam}
        onSplitClip={handleSplitClip}
        onAddSubtitle={() => handleAddText()}
        onAddTrack={handleAddTrack}
        onDeleteTrack={handleDeleteTrack}
        onToggleTrackFlag={handleToggleTrackFlag}
        onToggleTrackSolo={handleToggleTrackSolo}
        onMarkersChange={setLiveMarkers}
        onSelectAnnotation={() => setLeftTab('notes')}
        onDropAsset={(assetId, time, trackId) => {
          const asset = project.assets[assetId];
          if (asset) handleAddAssetToTimeline(assetId, asset, { time, trackId });
        }}
      />

      <AiSoundModal
        open={jsonSoundOpen}
        getCurrentTime={getCurrentTime}
        onClose={() => setJsonSoundOpen(false)}
        onImported={({ name, clipId, markerCount }) => {
          setSingleSelectedClip(clipId);
          showToast(
            `已导入「${name}」${markerCount > 0 ? ` · 关联 ${markerCount} 个动态卡点` : ''}`,
            3200
          );
        }}
      />

      <RecorderModal
        open={recorderOpen}
        support={recorder.support}
        options={recorder.options}
        onOptions={recorder.setOptions}
        onClose={() => setRecorderOpen(false)}
        onStartNative={(target) => void recorder.startNative(target)}
        onStartBrowser={() => void recorder.startBrowser()}
      />
      <RoughCutModal
        open={roughOpen}
        onOpen={() => setRoughOpen(true)}
        onClose={() => setRoughOpen(false)}
        onOpenProject={openProjectFile}
        onReveal={(p) => void revealInExplorer(p)}
        showToast={showToast}
      />
      {countdown !== null && <RecordCountdown value={countdown} onCancel={cancelCountdown} />}

      <AgentConnectModal open={agentsOpen} onClose={() => setAgentsOpen(false)} state={agentsState} />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <ProjectSettingsModal
        open={projectSettingsOpen}
        meta={project.meta}
        onClose={() => setProjectSettingsOpen(false)}
        onUpdateMeta={handleUpdateMeta}
        onReframe={handleReframe}
      />

      {/* Lightweight Auto-Applied Live-Sync Notice (changes already live; one-click undo + auto-dismiss) */}
      {aiDiff && (
        <div
          role="status"
          aria-live="polite"
          onMouseEnter={pauseAiDiffDismiss}
          onMouseLeave={() => resumeAiDiffDismiss(4000)}
          className="fixed top-15 right-79 z-40 w-84 bg-white/98 backdrop-blur-md rounded-xl border border-gray-200 shadow-[0_10px_30px_rgba(15,23,42,0.10)] p-3.5 space-y-2.5 select-none jt-slide-in"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
                <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span>已自动同步外部工程改动</span>
              </div>
              <div className="text-xs text-gray-600 mt-0.5">
                预览、时间轴与批注已实时生效
              </div>
            </div>
            <button
              onClick={dismissAiDiff}
              aria-label="关闭同步提示"
              className="p-1 rounded-md text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1 text-xs text-gray-700 max-h-32 overflow-y-auto">
            {aiDiff.addedClips.length > 0 && (
              <div className="text-emerald-700">
                + 新增 {aiDiff.addedClips.length} 个片段：{aiDiff.addedClips.slice(0, 3).join('、')}
              </div>
            )}
            {aiDiff.modifiedClips.slice(0, 4).map((m) => (
              <div key={m.id} className="truncate">
                ~ 修改 <span className="font-medium text-gray-900">{m.name}</span>（
                {m.fields.join('、')}）
              </div>
            ))}
            {aiDiff.modifiedClips.length > 4 && (
              <div className="text-gray-600">… 另有 {aiDiff.modifiedClips.length - 4} 个片段变动</div>
            )}
            {aiDiff.removedClips.length > 0 && (
              <div className="text-red-600">
                − 删除 {aiDiff.removedClips.length} 个片段：{aiDiff.removedClips.slice(0, 3).join('、')}
              </div>
            )}
            {aiDiff.addedNotes > 0 && (
              <div className="text-blue-700">+ 新增 {aiDiff.addedNotes} 条批注</div>
            )}
            {(aiDiff.updatedNotes ?? 0) > 0 && (
              <div className="text-gray-700">~ 更新 {aiDiff.updatedNotes} 条批注</div>
            )}
            {aiDiff.resolvedNotes > 0 && (
              <div className="text-emerald-700">✓ 已标记解决 {aiDiff.resolvedNotes} 条批注</div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-200">
            <span className="text-xs text-gray-600">按 Ctrl+Z 也可随时撤销</span>
            <button
              onClick={revertLastAiEdit}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-gray-300 bg-white hover:bg-red-50 hover:border-red-300 hover:text-red-700 text-xs font-medium text-gray-700 transition-colors cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>撤销此次同步</span>
            </button>
          </div>
        </div>
      )}

      {/* Minimalist Floating Toast (tone inferred from the message: error / success / info) */}
      {toast && (
        <div
          key={toast}
          role="status"
          aria-live="polite"
          className="fixed top-14 left-1/2 z-50 max-w-[min(640px,80vw)] pl-2.5 pr-3.5 py-1.5 rounded-2xl bg-[#111827]/92 text-white text-xs leading-5 shadow-lg backdrop-blur-xs pointer-events-none flex items-start gap-1.5 jt-toast-in"
        >
          {toastTone(toast) === 'error' ? (
            <AlertCircle className="w-3.5 h-3.5 mt-[3px] text-red-400 shrink-0" />
          ) : toastTone(toast) === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 mt-[3px] text-emerald-400 shrink-0" />
          ) : (
            <Info className="w-3.5 h-3.5 mt-[3px] text-blue-300 shrink-0" />
          )}
          <span className="min-w-0 whitespace-pre-line break-words">{toast}</span>
        </div>
      )}
    </div>
  );
}
