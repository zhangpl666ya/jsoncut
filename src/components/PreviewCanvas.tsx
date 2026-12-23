import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Pause, Play } from 'lucide-react';
import type { Annotation, Clip, ProjectData, Track } from '../types.ts';
import {
  computeClipEffectiveGain,
  isClipInMountWindow,
  FIRST_FRAME_SEC,
  planForwardSync,
  shouldCorrectPausedDrift,
  type PlaybackClock,
} from '../hooks/usePlaybackClock.ts';
import { captionBoxStyle } from '../utils/captionStyle.ts';
import { localTime, paramAt, setParams, transformAt } from '../utils/keyframes.ts';
import { registerPlayhead } from '../utils/playhead.ts';
import { isSceneBusy, useSceneStates } from '../utils/sceneStore.ts';
import {
  IDENTITY_ANIMATION,
  PREVIEW_ANIMATION_EVENT,
  computeTextAnimation,
  resolveAnimationDurations,
} from '../utils/textAnimation.ts';

import { ClipMaskSvg, maskUrl, type MaskPainter } from './ClipMaskSvg.tsx';
import { MaskBox } from './MaskBox.tsx';
import { TransformBox } from './TransformBox.tsx';

interface PreviewCanvasProps {
  project: ProjectData;
  mediaVersions: Record<string, number>;
  soloTrackIds: Set<string>;
  clock: PlaybackClock;
  totalDuration: number;
  isPlaying: boolean;
  playbackRate: number;
  selectedClipId: string | null;
  /** 右栏停在「蒙版」页：画面上的拖动只改选中片段的蒙版 */
  maskMode: boolean;
  pinMode: boolean;
  onTogglePinMode: () => void;
  onAddSpatialAnnotation: (payload: { x: number; y: number; text: string; time?: number }) => void;
  onSelectAnnotationPin: (note: Annotation) => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSelectClip: (clipId: string | null) => void;
  onUpdateClip: (clipId: string, updater: (clip: Clip) => Clip, options?: { recordHistory?: boolean }) => void;
}

interface MediaClipEntry {
  track: Track;
  clip: Clip;
  src: string;
  rawSrc: string;
  posterUrl?: string;
  tailPosterUrl?: string;
  assetType: 'video' | 'audio' | 'image';
  isProxied: boolean;
  proxyKey: string | null;
  prevButtClipId?: string;
}

interface BoundaryState {
  key: string;
  activeVideoIds: Set<string>;
  underlayIds: Set<string>;
  activeTextIds: Set<string>;
  visiblePinIds: Set<string>;
  mountedMediaIds: Set<string>;
}

interface MediaSyncEntry {
  isSeeking: boolean;
  lastSeekMs: number;
  playStartedAtMs: number;
  /** 正在用的追赶系数，见 planForwardSync */
  nudge: number;
  pendingSeekTime: number | null;
}

interface WebAudioRoute {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  gainNode: GainNode;
  connected: boolean;
}

let sharedAudioCtx: AudioContext | null = null;
const mediaAudioRoutes = new WeakMap<HTMLMediaElement, WebAudioRoute>();

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioCtx) return sharedAudioCtx;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function resumeAudioContextIfNeeded() {
  try {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  } catch {
    // ignore in headless/restricted environments
  }
}

function ensureMediaAudioRoute(el: HTMLMediaElement): WebAudioRoute | null {
  const existing = mediaAudioRoutes.get(el);
  if (existing) {
    if (!existing.connected) {
      try {
        existing.source.connect(existing.gainNode);
        existing.gainNode.connect(existing.ctx.destination);
        existing.connected = true;
      } catch {
        return null;
      }
    }
    return existing;
  }

  const ctx = getOrCreateAudioContext();
  if (!ctx) return null;
  try {
    const source = ctx.createMediaElementSource(el);
    const gainNode = ctx.createGain();
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    const route: WebAudioRoute = { ctx, source, gainNode, connected: true };
    mediaAudioRoutes.set(el, route);
    return route;
  } catch {
    return null;
  }
}

function disconnectMediaAudioRoute(el: HTMLMediaElement) {
  const route = mediaAudioRoutes.get(el);
  if (!route || !route.connected) return;
  try {
    route.gainNode.disconnect();
  } catch {
    // ignore
  }
  try {
    route.source.disconnect();
  } catch {
    // ignore
  }
  route.connected = false;
}

function serializeSet(set: Set<string>): string {
  if (set.size === 0) return '';
  return [...set].sort().join(',');
}

function computeBoundaryState(
  project: ProjectData,
  mediaClips: MediaClipEntry[],
  t: number
): BoundaryState {
  const activeVideoIds = new Set<string>();
  const underlayIds = new Set<string>();
  const activeTextIds = new Set<string>();
  const visiblePinIds = new Set<string>();
  const mountedMediaIds = new Set<string>();

  for (const item of mediaClips) {
    if (item.track.type !== 'video' || item.track.hidden) continue;
    const { clip, prevButtClipId } = item;
    if (t >= clip.start && t < clip.start + clip.duration) {
      activeVideoIds.add(clip.id);
    }
    if (prevButtClipId) {
      const tr = clip.transitionIn;
      if (tr?.type === 'dissolve' && tr.duration > 0.01) {
        if (t >= clip.start && t < clip.start + Math.min(clip.duration, tr.duration)) {
          underlayIds.add(prevButtClipId);
        }
      }
    }
  }

  for (const track of project.tracks) {
    if (track.type !== 'text' || track.hidden) continue;
    for (const clip of track.clips) {
      if (t >= clip.start && t < clip.start + clip.duration) {
        activeTextIds.add(clip.id);
      }
    }
  }

  for (const n of project.annotations || []) {
    if (!n.resolved && n.x !== undefined && n.y !== undefined && Math.abs(n.time - t) <= 1.2) {
      visiblePinIds.add(n.id);
    }
  }

  for (const item of mediaClips) {
    if (item.track.type !== 'audio' && item.assetType !== 'video') continue;
    if (
      isClipInMountWindow(item.clip.start, item.clip.duration, t, 10) ||
      underlayIds.has(item.clip.id)
    ) {
      mountedMediaIds.add(item.clip.id);
    }
  }

  const key = [
    serializeSet(activeVideoIds),
    serializeSet(underlayIds),
    serializeSet(activeTextIds),
    serializeSet(visiblePinIds),
    serializeSet(mountedMediaIds),
  ].join('|');

  return {
    key,
    activeVideoIds,
    underlayIds,
    activeTextIds,
    visiblePinIds,
    mountedMediaIds,
  };
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function computeClipVisualStyle(
  item: MediaClipEntry,
  t: number,
  isPlaying: boolean,
  stageScale: number,
  isUnderlay: boolean
) {
  const { track, clip, prevButtClipId } = item;
  const isActive = !track.hidden && t >= clip.start && t < clip.start + clip.duration;
  const isVisible = isActive || isUnderlay;
  const localT = isUnderlay ? clip.duration : Math.max(0, t - clip.start);
  const state = transformAt(clip, localT);
  const x = state.x * stageScale;
  const y = state.y * stageScale;
  const { scale, rotation } = state;

  let opacity = state.opacity;
  let flashOpacity = 0;
  let blackDipOpacity = 0;
  const isInitialPosterFrame = !isPlaying && t < 0.005 && localT < 0.005;
  if (isActive && !isInitialPosterFrame) {
    const transType = clip.transitionIn?.type ?? 'none';
    const transDur = Math.min(clip.duration, Math.max(0, clip.transitionIn?.duration ?? 0));
    if (transType === 'dissolve' && transDur > 0.01 && localT < transDur) {
      const ratio = Math.max(0, Math.min(1, localT / transDur));
      opacity *= !prevButtClipId && !isPlaying && ratio < 0.05 ? 0.2 : ratio;
    } else if (transType === 'fadeblack' && transDur > 0.01 && localT < transDur) {
      blackDipOpacity = Math.max(0, (1 - localT / transDur) * 0.9);
    } else if (transType === 'flash' && transDur > 0.01 && localT < transDur) {
      flashOpacity = Math.max(0, (1 - localT / transDur) * 0.85);
    } else if (clip.fadeIn && clip.fadeIn > 0 && localT < clip.fadeIn) {
      opacity *= Math.max(0, localT / clip.fadeIn);
    }
    if (clip.fadeOut && clip.fadeOut > 0 && clip.duration - localT < clip.fadeOut) {
      opacity *= Math.max(0, (clip.duration - localT) / clip.fadeOut);
    }
  }

  return {
    isActive,
    isVisible,
    x,
    y,
    scale,
    rotation,
    opacity,
    flashOpacity,
    blackDipOpacity,
  };
}

interface AnimationPreview {
  clipId: string;
  phase: 'in' | 'out';
  startedAt: number;
}

const MountedAudio = memo(function MountedAudio({
  clipId,
  src,
  onRegisterMedia,
  onUnregisterMedia,
  onAudioLoadedMetadata,
  onMediaSeeked,
}: {
  clipId: string;
  src: string;
  onRegisterMedia: (clipId: string, el: HTMLMediaElement) => void;
  onUnregisterMedia: (clipId: string, el: HTMLMediaElement, videoRenderKey?: string) => void;
  onAudioLoadedMetadata: (clipId: string, el: HTMLAudioElement) => void;
  onMediaSeeked: (el: HTMLMediaElement, videoRenderKey?: string) => void;
}) {
  const refCb = useCallback(
    (el: HTMLAudioElement | null) => {
      if (!el) return;
      onRegisterMedia(clipId, el);
      return () => {
        onUnregisterMedia(clipId, el);
      };
    },
    [clipId, onRegisterMedia, onUnregisterMedia]
  );

  return (
    <audio
      src={src}
      preload="auto"
      onLoadedMetadata={(e) => onAudioLoadedMetadata(clipId, e.currentTarget)}
      onSeeked={(e) => onMediaSeeked(e.currentTarget)}
      ref={refCb}
    />
  );
});

const MountedVideo = memo(function MountedVideo({
  clipId,
  src,
  videoRenderKey,
  activePoster,
  defaultMuted,
  isVideoReady,
  onRegisterMedia,
  onUnregisterMedia,
  onVideoLoadedMetadata,
  onMarkVideoReady,
  onMediaSeeked,
}: {
  clipId: string;
  src: string;
  videoRenderKey: string;
  activePoster?: string;
  defaultMuted: boolean;
  isVideoReady: boolean;
  onRegisterMedia: (clipId: string, el: HTMLMediaElement, videoRenderKey?: string) => void;
  onUnregisterMedia: (clipId: string, el: HTMLMediaElement, videoRenderKey?: string) => void;
  onVideoLoadedMetadata: (clipId: string, el: HTMLVideoElement) => void;
  onMarkVideoReady: (videoRenderKey: string) => void;
  onMediaSeeked: (el: HTMLMediaElement, videoRenderKey?: string) => void;
}) {
  const refCb = useCallback(
    (el: HTMLVideoElement | null) => {
      if (!el) return;
      onRegisterMedia(clipId, el, videoRenderKey);
      return () => {
        onUnregisterMedia(clipId, el, videoRenderKey);
      };
    },
    [clipId, videoRenderKey, onRegisterMedia, onUnregisterMedia]
  );

  return (
    <video
      src={src}
      poster={activePoster}
      playsInline
      muted={defaultMuted}
      preload="auto"
      onLoadedMetadata={(e) => onVideoLoadedMetadata(clipId, e.currentTarget)}
      onLoadedData={() => onMarkVideoReady(videoRenderKey)}
      onCanPlay={() => onMarkVideoReady(videoRenderKey)}
      onSeeked={(e) => onMediaSeeked(e.currentTarget, videoRenderKey)}
      className={`w-full h-full object-contain pointer-events-none transition-opacity duration-150 ${
        isVideoReady ? 'opacity-100' : 'opacity-0'
      }`}
      ref={refCb}
    />
  );
});

export function PreviewCanvas({
  project,
  mediaVersions,
  soloTrackIds,
  clock,
  totalDuration,
  isPlaying,
  playbackRate,
  selectedClipId,
  maskMode,
  pinMode,
  onTogglePinMode,
  onAddSpatialAnnotation,
  onSelectAnnotationPin,
  onTogglePlay,
  onSeek,
  onSelectClip,
  onUpdateClip,
}: PreviewCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 640, height: 360 });
  const [editing, setEditing] = useState<{ id: string; draft: string; original: string } | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const editingTextId = editing?.id ?? null;
  const textLayerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const draggingTextRef = useRef<string | null>(null);
  const previewRef = useRef<AnimationPreview | null>(null);
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);
  const selectedClipIdRef = useRef(selectedClipId);
  selectedClipIdRef.current = selectedClipId;
  const sceneSnapshot = useSceneStates();
  const [snapGuide, setSnapGuide] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const [draftPin, setDraftPin] = useState<{ x: number; y: number; time: number; text: string } | null>(
    null
  );
  const [scrubHoverSec, setScrubHoverSec] = useState<number | null>(null);
  const scrubTrackRef = useRef<HTMLDivElement>(null);
  const scrubFillRef = useRef<HTMLDivElement>(null);
  const scrubKnobRef = useRef<HTMLDivElement>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);

  const mediaRefs = useRef<Map<string, HTMLMediaElement>>(new Map());
  const mediaSyncRef = useRef<WeakMap<HTMLMediaElement, MediaSyncEntry>>(new WeakMap());
  const videoLayerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const blackDipRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const flashRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const [readyVideos, setReadyVideos] = useState<Set<string>>(() => new Set());
  const [proxyMap, setProxyMap] = useState<Record<string, string>>({});
  const [inflightKeys, setInflightKeys] = useState<Set<string>>(new Set());
  const [proxyError, setProxyError] = useState<string | null>(null);
  const proxyCacheRef = useRef<Map<string, string>>(new Map());
  const proxyInflightRef = useRef<Set<string>>(new Set());

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const totalDurationRef = useRef(totalDuration);
  totalDurationRef.current = totalDuration;
  const soloTrackIdsRef = useRef(soloTrackIds);
  soloTrackIdsRef.current = soloTrackIds;

  // Fit 16:9 (or custom aspect ratio) stage cleanly inside available center workspace
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const padX = 48;
      const padY = 60;
      const availW = Math.max(240, el.clientWidth - padX);
      const availH = Math.max(160, el.clientHeight - padY);
      const aspect = project.meta.width / project.meta.height;
      let w = availW;
      let h = w / aspect;
      if (h > availH) {
        h = availH;
        w = h * aspect;
      }
      setStageSize({ width: Math.round(w), height: Math.round(h) });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.meta.width, project.meta.height]);

  const stageScale = stageSize.width / project.meta.width;
  const stageScaleRef = useRef(stageScale);
  stageScaleRef.current = stageScale;

  // Gather all media clips (video + image + audio), swapping in FFmpeg proxy when ffmpegFilter or speed !== 1
  const mediaClips = useMemo(() => {
    const list: MediaClipEntry[] = [];
    for (const track of project.tracks) {
      if (track.type !== 'video' && track.type !== 'audio') continue;
      const sortedClips = [...track.clips].sort((a, b) => a.start - b.start);
      for (let idx = 0; idx < sortedClips.length; idx++) {
        const clip = sortedClips[idx];
        if (!clip.assetId) continue;
        const asset = project.assets[clip.assetId];
        if (!asset) continue;
        const prevClip = idx > 0 ? sortedClips[idx - 1] : undefined;
        const isButtJoined =
          prevClip && Math.abs(prevClip.start + prevClip.duration - clip.start) <= 0.06;
        const sceneRev = asset.scene ? (sceneSnapshot.revs[clip.assetId] ?? 0) : 0;
        const mediaVer = (mediaVersions[asset.src] || 0) + sceneRev;
        const needsProxy =
          asset.type === 'video' &&
          (Boolean(clip.ffmpegFilter?.trim()) || Math.abs((clip.speed ?? 1) - 1) > 0.005);
        const proxyKey = needsProxy
          ? JSON.stringify([
              asset.src,
              mediaVer,
              clip.trimStart ?? 0,
              clip.duration,
              clip.speed ?? 1,
              clip.ffmpegFilter?.trim() || '',
            ])
          : null;
        const proxiedUrl = proxyKey ? proxyMap[proxyKey] : undefined;
        const posterTime = Math.max(0.05, clip.trimStart ?? 0);
        const tailTime = Math.max(
          0.05,
          (clip.trimStart ?? 0) + Math.max(0, clip.duration - 0.06) * (clip.speed ?? 1)
        );
        list.push({
          track,
          clip,
          rawSrc: asset.src,
          src: proxiedUrl || `/api/media?src=${encodeURIComponent(asset.src)}&v=${mediaVer}`,
          posterUrl:
            asset.type === 'video'
              ? `/api/frame?src=${encodeURIComponent(asset.src)}&t=${posterTime.toFixed(2)}&v=${mediaVer}`
              : undefined,
          tailPosterUrl:
            asset.type === 'video'
              ? `/api/frame?src=${encodeURIComponent(asset.src)}&t=${tailTime.toFixed(2)}&v=${mediaVer}`
              : undefined,
          assetType: asset.type,
          isProxied: Boolean(proxiedUrl),
          proxyKey,
          prevButtClipId: isButtJoined ? prevClip.id : undefined,
        });
      }
    }
    return list;
  }, [project, mediaVersions, proxyMap, sceneSnapshot.revs]);

  const mediaClipsRef = useRef(mediaClips);
  mediaClipsRef.current = mediaClips;
  const mediaClipByIdRef = useRef<Map<string, MediaClipEntry>>(new Map());
  mediaClipByIdRef.current = useMemo(() => {
    const map = new Map<string, MediaClipEntry>();
    for (const item of mediaClips) map.set(item.clip.id, item);
    return map;
  }, [mediaClips]);

  const boxSyncRef = useRef<(() => void) | null>(null);
  const maskPaintersRef = useRef<Map<string, MaskPainter>>(new Map());
  const registerMask = useCallback((clipId: string, painter: MaskPainter | null) => {
    if (painter) maskPaintersRef.current.set(clipId, painter);
    else maskPaintersRef.current.delete(clipId);
  }, []);
  const projectRef = useRef(project);
  projectRef.current = project;

  const [boundaryState, setBoundaryState] = useState<BoundaryState>(() =>
    computeBoundaryState(project, mediaClips, clock.getTime())
  );
  const boundaryKeyRef = useRef(boundaryState.key);
  const boundaryStateRef = useRef(boundaryState);
  boundaryStateRef.current = boundaryState;

  // Recompute boundary memberships immediately if project or mediaClips change
  useLayoutEffect(() => {
    const next = computeBoundaryState(project, mediaClips, clock.getTime());
    if (next.key !== boundaryKeyRef.current) {
      boundaryKeyRef.current = next.key;
      setBoundaryState(next);
    }
  }, [project, mediaClips, clock]);

  // Prune readyVideos whenever mounted video keys change (e.g. exiting +-10s or src swap)
  const mountedVideoKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of mediaClips) {
      if (item.track.type !== 'video' || item.assetType !== 'video') continue;
      if (boundaryState.mountedMediaIds.has(item.clip.id)) {
        keys.add(`${item.clip.id}:${item.src}`);
      }
    }
    return keys;
  }, [mediaClips, boundaryState.mountedMediaIds]);

  useEffect(() => {
    setReadyVideos((prev) => {
      let changed = false;
      for (const key of prev) {
        if (!mountedVideoKeys.has(key)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const key of prev) {
        if (mountedVideoKeys.has(key)) next.add(key);
      }
      return next;
    });
  }, [mountedVideoKeys]);

  // Request FFmpeg single-clip proxy lazily (debounced 280ms) whenever a clip has ffmpegFilter or custom speed
  useEffect(() => {
    const needed = mediaClips.filter((item) => {
      if (!item.proxyKey) return false;
      const key = item.proxyKey;
      if (proxyCacheRef.current.has(key)) {
        if (!proxyMap[key]) {
          setProxyMap((prev) => ({ ...prev, [key]: proxyCacheRef.current.get(key)! }));
        }
        return false;
      }
      return !proxyInflightRef.current.has(key);
    });

    if (needed.length === 0) return;

    const timer = window.setTimeout(() => {
      for (const item of needed) {
        const key = item.proxyKey!;
        if (proxyCacheRef.current.has(key) || proxyInflightRef.current.has(key)) continue;

        proxyInflightRef.current.add(key);
        setInflightKeys(new Set(proxyInflightRef.current));
        setProxyError(null);

        fetch('/api/proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            src: item.rawSrc,
            trimStart: item.clip.trimStart ?? 0,
            duration: item.clip.duration,
            speed: item.clip.speed ?? 1,
            ffmpegFilter: item.clip.ffmpegFilter ?? '',
          }),
        })
          .then(async (r) => {
            const data = await r.json().catch(() => null);
            if (!r.ok || !data?.proxyUrl) {
              throw new Error(data?.error || '滤镜代理生成失败');
            }
            proxyCacheRef.current.set(key, data.proxyUrl);
            setProxyMap((prev) => ({ ...prev, [key]: data.proxyUrl }));
          })
          .catch(() => {
            setProxyError('滤镜效果生成失败，请检查参数');
            window.setTimeout(() => setProxyError(null), 3000);
          })
          .finally(() => {
            proxyInflightRef.current.delete(key);
            setInflightKeys(new Set(proxyInflightRef.current));
          });
      }
    }, 280);

    return () => window.clearTimeout(timer);
  }, [mediaClips, proxyMap]);

  const isProxyBusy = useMemo(
    () => mediaClips.some((m) => m.proxyKey && inflightKeys.has(m.proxyKey)),
    [mediaClips, inflightKeys]
  );

  const markVideoReady = useCallback((videoRenderKey: string) => {
    setReadyVideos((prev) => {
      if (prev.has(videoRenderKey)) return prev;
      const next = new Set(prev);
      next.add(videoRenderKey);
      return next;
    });
  }, []);

  const registerMedia = useCallback(
    (clipId: string, el: HTMLMediaElement, videoRenderKey?: string) => {
      mediaRefs.current.set(clipId, el);
      if (!mediaSyncRef.current.has(el)) {
        mediaSyncRef.current.set(el, {
          isSeeking: false,
          lastSeekMs: 0,
          playStartedAtMs: 0,
          nudge: 1,
          pendingSeekTime: null,
        });
      }
      if (videoRenderKey && el.readyState >= 2) {
        markVideoReady(videoRenderKey);
      }
    },
    [markVideoReady]
  );

  const unregisterMedia = useCallback(
    (clipId: string, el: HTMLMediaElement, videoRenderKey?: string) => {
      try {
        el.pause();
      } catch {
        // ignore
      }
      disconnectMediaAudioRoute(el);
      if (mediaRefs.current.get(clipId) === el) {
        mediaRefs.current.delete(clipId);
      }
      mediaSyncRef.current.delete(el);
      if (videoRenderKey) {
        setReadyVideos((prev) => {
          if (!prev.has(videoRenderKey)) return prev;
          const next = new Set(prev);
          next.delete(videoRenderKey);
          return next;
        });
      }
    },
    []
  );

  const handleVideoLoadedMetadata = useCallback(
    (clipId: string, v: HTMLVideoElement) => {
      const item = mediaClipByIdRef.current.get(clipId);
      if (!item) return;
      const t = clock.getTime();
      const clipSpeed = item.isProxied ? 1 : Math.max(0.25, Math.min(4, item.clip.speed ?? 1));
      const rawInit = item.isProxied
        ? Math.max(0, t - item.clip.start)
        : Math.max(0, (item.clip.trimStart ?? 0) + Math.max(0, t - item.clip.start) * clipSpeed);
      const initT = Math.max(FIRST_FRAME_SEC, rawInit);
      try {
        v.currentTime = Math.min(v.duration || initT, initT);
      } catch {
        // ignore
      }
    },
    [clock]
  );

  const handleAudioLoadedMetadata = useCallback(
    (clipId: string, a: HTMLAudioElement) => {
      const item = mediaClipByIdRef.current.get(clipId);
      if (!item) return;
      const t = clock.getTime();
      const clipSpeed = item.isProxied ? 1 : Math.max(0.25, Math.min(4, item.clip.speed ?? 1));
      const initT = Math.max(
        0,
        (item.clip.trimStart ?? 0) + Math.max(0, t - item.clip.start) * clipSpeed
      );
      try {
        a.currentTime = Math.min(a.duration || initT, initT);
      } catch {
        // ignore
      }
    },
    [clock]
  );

  const handleMediaSeeked = useCallback(
    (el: HTMLMediaElement, videoRenderKey?: string) => {
      if (videoRenderKey) {
        markVideoReady(videoRenderKey);
      }
      const syncState = mediaSyncRef.current.get(el);
      if (!syncState) return;
      syncState.isSeeking = false;
      if (syncState.pendingSeekTime !== null) {
        const nextTarget = syncState.pendingSeekTime;
        syncState.pendingSeekTime = null;
        if (Math.abs(el.currentTime - nextTarget) > 0.005) {
          syncState.isSeeking = true;
          syncState.lastSeekMs = performance.now();
          try {
            el.currentTime = nextTarget;
            if (el.seeking === false) {
              syncState.isSeeking = false;
            }
          } catch {
            syncState.isSeeking = false;
          }
        }
      }
    },
    [markVideoReady]
  );

  const applyTextStyle = useCallback((clip: Clip, el: HTMLDivElement, t: number) => {
    const scale = stageScaleRef.current;
    const playing = isPlayingRef.current;
    const preview = previewRef.current?.clipId === clip.id ? previewRef.current : null;
    let time = t;
    if (preview) {
      const { inSec, outSec } = resolveAnimationDurations(clip);
      const elapsed = (performance.now() - preview.startedAt) / 1000;
      time =
        preview.phase === 'in'
          ? clip.start + Math.min(elapsed, inSec)
          : clip.start + clip.duration - outSec + Math.min(elapsed, outSec);
    }
    // 编辑和拖动时必须看得清、抓得住；首帧与视频层一致显示完整画面
    const full =
      !preview &&
      (editingRef.current?.id === clip.id ||
        draggingTextRef.current === clip.id ||
        (!playing && t < 0.005 && clip.start < 0.005));
    const anim = full ? IDENTITY_ANIMATION : computeTextAnimation(clip, time);
    let opacity = anim.opacity;
    // 暂停时选中的字幕保留一层淡影，否则停在入场首帧会「选中了却看不见」
    if (!playing && !preview && selectedClipIdRef.current === clip.id) {
      opacity = Math.max(opacity, 0.35);
    }
    const state = transformAt(clip, time - clip.start);
    const x = (state.x + anim.translateX) * scale;
    const y = (state.y + anim.translateY) * scale;
    el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${state.scale * anim.scale * scale}) rotate(${state.rotation}deg)`;
    el.style.opacity = String(state.opacity * opacity);
  }, []);

  const syncTextLayers = useCallback(
    (t: number) => {
      if (textLayerRefs.current.size === 0) return;
      for (const track of projectRef.current.tracks) {
        if (track.type !== 'text') continue;
        for (const clip of track.clips) {
          const el = textLayerRefs.current.get(clip.id);
          if (el) applyTextStyle(clip, el, t);
        }
      }
    },
    [applyTextStyle]
  );

  // Direct DOM + Media sync function (runs on 60fps clock ticks AND synchronously after React renders)
  const syncAtTime = useCallback(
    (t: number, allowBoundaryUpdate: boolean) => {
      const curProject = projectRef.current;
      const curMediaClips = mediaClipsRef.current;
      const curPlaying = isPlayingRef.current;
      const curRate = playbackRateRef.current;
      const curTotalDur = totalDurationRef.current;
      const curScale = stageScaleRef.current;
      const curSolo = soloTrackIdsRef.current;

      const nextBoundary = computeBoundaryState(curProject, curMediaClips, t);
      if (allowBoundaryUpdate && nextBoundary.key !== boundaryKeyRef.current) {
        boundaryKeyRef.current = nextBoundary.key;
        boundaryStateRef.current = nextBoundary;
        setBoundaryState(nextBoundary);
      }

      // 1. Update timecode & scrubber bar directly in DOM
      if (timecodeRef.current) {
        timecodeRef.current.textContent = formatTimecode(t);
      }
      const pct = curTotalDur > 0 ? Math.min(100, Math.max(0, (t / curTotalDur) * 100)) : 0;
      if (scrubFillRef.current) {
        scrubFillRef.current.style.width = `${pct}%`;
      }
      if (scrubKnobRef.current) {
        scrubKnobRef.current.style.left = `${pct}%`;
      }

      syncTextLayers(t);

      const nowMs = performance.now();
      const isForward = curPlaying && curRate > 0;
      if (curPlaying) {
        resumeAudioContextIfNeeded();
      }

      // 2. Update video/image layer transforms, opacity, overlays, and audio/video playback
      for (const item of curMediaClips) {
        const { track, clip, isProxied } = item;
        const isUnderlay = nextBoundary.underlayIds.has(clip.id);

        if (track.type === 'video') {
          const layerEl = videoLayerRefs.current.get(clip.id);
          const vis = computeClipVisualStyle(item, t, curPlaying, curScale, isUnderlay);
          if (layerEl) {
            layerEl.style.visibility = vis.isVisible ? 'visible' : 'hidden';
            layerEl.style.zIndex = isUnderlay ? '1' : vis.isActive ? '2' : '0';
            layerEl.style.transform = `translate(${vis.x}px, ${vis.y}px) scale(${vis.scale}) rotate(${vis.rotation}deg)`;
            layerEl.style.opacity = vis.isVisible ? String(vis.opacity) : '0';
            layerEl.style.pointerEvents = vis.isActive ? 'auto' : 'none';
            layerEl.style.cursor = vis.isActive ? 'move' : 'default';
            if (clip.mask && vis.isVisible) {
              const localT = isUnderlay ? clip.duration : Math.max(0, t - clip.start);
              maskPaintersRef.current.get(clip.id)?.paint(clip, localT, { width: layerEl.offsetWidth, height: layerEl.offsetHeight }, curScale);
            }
          }
          const blackEl = blackDipRefs.current.get(clip.id);
          if (blackEl) {
            const showBlack = vis.isActive && vis.blackDipOpacity > 0.005;
            blackEl.style.display = showBlack ? 'block' : 'none';
            if (showBlack) blackEl.style.opacity = String(vis.blackDipOpacity);
          }
          const flashEl = flashRefs.current.get(clip.id);
          if (flashEl) {
            const showFlash = vis.isActive && vis.flashOpacity > 0.005;
            flashEl.style.display = showFlash ? 'block' : 'none';
            if (showFlash) flashEl.style.opacity = String(vis.flashOpacity);
          }
        }

        const el = mediaRefs.current.get(clip.id);
        if (!el) continue;

        let syncState = mediaSyncRef.current.get(el);
        if (!syncState) {
          syncState = {
            isSeeking: false,
            lastSeekMs: 0,
            playStartedAtMs: 0,
            nudge: 1,
            pendingSeekTime: null,
          };
          mediaSyncRef.current.set(el, syncState);
        }

        const isActive = !track.hidden && t >= clip.start && t < clip.start + clip.duration;
        const clipSpeed = isProxied ? 1 : Math.max(0.25, Math.min(4, clip.speed ?? 1));
        const rawTargetTime = isUnderlay
          ? isProxied
            ? Math.max(0, clip.duration - 0.04)
            : Math.max(0, (clip.trimStart ?? 0) + Math.max(0, clip.duration - 0.04) * clipSpeed)
          : isProxied
            ? Math.max(0, t - clip.start)
            : Math.max(0, (clip.trimStart ?? 0) + (t - clip.start) * clipSpeed);
        const targetTime =
          !curPlaying && track.type === 'video' ? Math.max(FIRST_FRAME_SEC, rawTargetTime) : rawTargetTime;

        const { gain, muted } = computeClipEffectiveGain(clip, track, t, curSolo, isUnderlay);
        const route = ensureMediaAudioRoute(el);
        if (route) {
          el.volume = 1;
          el.muted = muted;
          route.gainNode.gain.value = muted ? 0 : gain;
        } else {
          el.volume = Math.max(0, Math.min(1, gain));
          el.muted = muted;
        }

        const seekingNow = Boolean(el.seeking || syncState.isSeeking);

        if (isUnderlay) {
          if (!el.paused) el.pause();
          if (shouldCorrectPausedDrift(el.currentTime, targetTime, el.readyState)) {
            if (seekingNow) {
              syncState.pendingSeekTime = targetTime;
            } else {
              syncState.lastSeekMs = nowMs;
              syncState.isSeeking = true;
              syncState.pendingSeekTime = null;
              try {
                el.currentTime = targetTime;
                if (el.seeking === false) syncState.isSeeking = false;
              } catch {
                syncState.isSeeking = false;
              }
            }
          }
        } else if (isActive) {
          const absRate = Math.max(0.25, Math.min(4, Math.abs(curRate) * clipSpeed));
          const sync = isForward
            ? planForwardSync(el.currentTime, targetTime, absRate, syncState.nudge, el.readyState, seekingNow, nowMs, syncState.lastSeekMs, syncState.playStartedAtMs)
            : { seek: shouldCorrectPausedDrift(el.currentTime, targetTime, el.readyState), nudge: 1 };
          syncState.nudge = sync.nudge;
          if (isForward && Math.abs(el.playbackRate - absRate * sync.nudge) > 0.001) {
            el.playbackRate = absRate * sync.nudge;
          }

          if (isForward && el.paused) {
            syncState.playStartedAtMs = nowMs;
            el.play().catch(() => {});
          } else if (!isForward && !el.paused) {
            el.pause();
          }

          if (sync.seek) {
            if (!isForward && seekingNow) {
              syncState.pendingSeekTime = targetTime;
            } else {
              syncState.lastSeekMs = nowMs;
              syncState.isSeeking = true;
              syncState.pendingSeekTime = null;
              try {
                el.currentTime = targetTime;
                if (el.seeking === false) syncState.isSeeking = false;
              } catch {
                syncState.isSeeking = false;
              }
            }
          }
        } else {
          if (!el.paused) el.pause();
          // Pre-seek upcoming clips inside +-10s window so frame-0 is ready before entry
          if (t < clip.start && el.readyState >= 1 && !seekingNow) {
            const entryTime = isProxied ? 0 : Math.max(0, clip.trimStart ?? 0);
            const preTarget = track.type === 'video' ? Math.max(FIRST_FRAME_SEC, entryTime) : entryTime;
            if (Math.abs(el.currentTime - preTarget) > 0.01) {
              syncState.lastSeekMs = nowMs;
              syncState.isSeeking = true;
              try {
                el.currentTime = preTarget;
                if (el.seeking === false) syncState.isSeeking = false;
              } catch {
                syncState.isSeeking = false;
              }
            }
          }
        }
      }
      boxSyncRef.current?.();
    },
    [syncTextLayers]
  );

  // Subscribe to playback clock (0 React re-renders per 60fps tick except at clip/window boundaries)
  useEffect(() => {
    syncAtTime(clock.getTime(), true);
    return clock.subscribe((t) => {
      syncAtTime(t, true);
    });
  }, [clock, syncAtTime]);

  // Synchronously re-sync DOM styles & media after any React re-render
  useLayoutEffect(() => {
    syncAtTime(clock.getTime(), false);
  }, [clock, syncAtTime, project, mediaClips, boundaryState, stageScale, totalDuration, isPlaying, playbackRate, soloTrackIds]);

  // 字幕样式只走 DOM，任何一次 React 渲染后都要补写
  useLayoutEffect(() => {
    syncTextLayers(clock.getTime());
    boxSyncRef.current?.();
  });

  useEffect(() => registerPlayhead(clock.getTime), [clock]);

  useEffect(() => {
    let raf = 0;
    const stop = () => {
      cancelAnimationFrame(raf);
      if (!previewRef.current) return;
      previewRef.current = null;
      setPreviewClipId(null);
      syncTextLayers(clock.getTime());
    };
    const onPreview = (e: Event) => {
      const { clipId, phase } = (e as CustomEvent<{ clipId: string; phase: 'in' | 'out' }>).detail;
      cancelAnimationFrame(raf);
      if (isPlayingRef.current) return;
      previewRef.current = { clipId, phase, startedAt: performance.now() };
      setPreviewClipId(clipId);
      const step = () => {
        const current = previewRef.current;
        const el = textLayerRefs.current.get(clipId);
        const clip = projectRef.current.tracks.flatMap((tr) => tr.clips).find((c) => c.id === clipId);
        if (!current || !clip) return stop();
        const { inSec, outSec } = resolveAnimationDurations(clip);
        const total = (current.phase === 'in' ? inSec : outSec) + 0.35;
        if ((performance.now() - current.startedAt) / 1000 > total) return stop();
        if (el) applyTextStyle(clip, el, clock.getTime());
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    window.addEventListener(PREVIEW_ANIMATION_EVENT, onPreview);
    const unsubscribe = clock.subscribe(stop);
    return () => {
      cancelAnimationFrame(raf);
      unsubscribe();
      window.removeEventListener(PREVIEW_ANIMATION_EVENT, onPreview);
    };
  }, [clock, applyTextStyle, syncTextLayers]);

  const commitTextEdit = useCallback(() => {
    const current = editingRef.current;
    if (!current) return;
    editingRef.current = null;
    setEditing(null);
    if (current.draft !== current.original && current.draft.trim()) {
      onUpdateClip(current.id, (c) => ({ ...c, text: current.draft }), { recordHistory: true });
    }
  }, [onUpdateClip]);

  const cancelTextEdit = () => {
    editingRef.current = null;
    setEditing(null);
  };

  const handlePreviewScrubDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrubTrackRef.current;
    if (!el || totalDuration <= 0) return;
    e.preventDefault();
    resumeAudioContextIfNeeded();
    const seekAt = (clientX: number) => {
      const rect = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      onSeek(Number((frac * totalDuration).toFixed(2)));
    };
    seekAt(e.clientX);
    const onMove = (ev: PointerEvent) => seekAt(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Direct drag-to-move on canvas
  const startDragMove = (e: React.PointerEvent, clip: Clip) => {
    if (editingTextId === clip.id) return;
    e.stopPropagation();
    onSelectClip(clip.id);

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const at = grabClip(clip);
    const onMask = clip.id === maskClip?.id;
    const from = transformAt(clip, at);
    const origX = onMask ? paramAt(clip, 'maskX', at) : from.x;
    const origY = onMask ? paramAt(clip, 'maskY', at) : from.y;
    // 蒙版的坐标在画面自己身上，画面缩放、旋转过要换算回去
    const zoom = stageScale * (onMask ? from.scale : 1);
    const turn = onMask ? (from.rotation * Math.PI) / 180 : 0;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const sx = (ev.clientX - startClientX) / zoom;
      const sy = (ev.clientY - startClientY) / zoom;
      const dx = sx * Math.cos(turn) + sy * Math.sin(turn);
      const dy = sy * Math.cos(turn) - sx * Math.sin(turn);
      if (!moved && Math.hypot(dx, dy) < 2) return;
      const isFirstMove = !moved;
      moved = true;
      draggingTextRef.current = clip.id;

      let nextX = Math.round(origX + dx);
      let nextY = Math.round(origY + dy);
      const snapX = Math.abs(nextX) < 12;
      const snapY = Math.abs(nextY) < 12;
      if (snapX) nextX = 0;
      if (snapY) nextY = 0;
      if (!onMask) setSnapGuide({ x: snapX, y: snapY });

      onUpdateClip(
        clip.id,
        (c) => setParams(c, onMask ? { maskX: nextX, maskY: nextY } : { x: nextX, y: nextY }, at, project.meta.fps),
        { recordHistory: isFirstMove }
      );
    };

    const onUp = () => {
      setSnapGuide({ x: false, y: false });
      draggingTextRef.current = null;
      syncTextLayers(clock.getTime());
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /** 开始在画面上改片段：返回片段内时刻。带动画的片段边播边改会写到别的时刻，先停住 */
  const grabClip = (clip: Clip) => {
    if (isPlaying && (clip.keyframes || clip.motion)) onTogglePlay();
    return localTime(clip, clock.getTime(), project.meta.fps);
  };

  const boxClip = useMemo(() => {
    if (!selectedClipId || pinMode) return undefined;
    const track = project.tracks.find((t) => t.clips.some((c) => c.id === selectedClipId));
    if (!track || track.type === 'audio' || track.hidden) return undefined;
    return track.clips.find((c) => c.id === selectedClipId);
  }, [project, selectedClipId, pinMode]);
  const maskClip = maskMode && boxClip?.mask ? boxClip : undefined;
  const getBoxLayer = useCallback(() => {
    if (!boxClip) return undefined;
    return textLayerRefs.current.get(boxClip.id) ?? videoLayerRefs.current.get(boxClip.id);
  }, [boxClip]);
  const boxAsset = boxClip?.assetId ? project.assets[boxClip.assetId] : undefined;
  const getBoxSize = useCallback(
    (layer: HTMLElement) => {
      const full = { width: layer.offsetWidth, height: layer.offsetHeight };
      const media = layer.querySelector<HTMLVideoElement | HTMLImageElement>('video, img');
      if (!media) return full;
      const [w, h] = media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight] : [media.naturalWidth, media.naturalHeight];
      const mw = w || boxAsset?.width || full.width;
      const mh = h || boxAsset?.height || full.height;
      const fit = Math.min(full.width / mw, full.height / mh);
      return { width: mw * fit, height: mh * fit };
    },
    [boxAsset]
  );

  const activeTextClips = useMemo(() => {
    const list: Array<{ track: Track; clip: Clip }> = [];
    for (const track of project.tracks) {
      if (track.type !== 'text' || track.hidden) continue;
      for (const clip of track.clips) {
        if (
          boundaryState.activeTextIds.has(clip.id) ||
          clip.id === editingTextId ||
          clip.id === previewClipId
        ) {
          list.push({ track, clip });
        }
      }
    }
    return list;
  }, [project, boundaryState.activeTextIds, editingTextId, previewClipId]);

  const visibleSpatialNotes = useMemo(() => {
    return (project.annotations || []).filter((n) => boundaryState.visiblePinIds.has(n.id));
  }, [project.annotations, boundaryState.visiblePinIds]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pinMode) return;
    e.stopPropagation();
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const px = e.clientX - rect.left - rect.width / 2;
    const py = e.clientY - rect.top - rect.height / 2;
    const x = Math.round(px / stageScale);
    const y = Math.round(py / stageScale);
    setDraftPin({ x, y, time: clock.getTime(), text: '' });
  };

  const renderTime = clock.getTime();
  const initialScrubPct =
    totalDuration > 0 ? Math.min(100, Math.max(0, (renderTime / totalDuration) * 100)) : 0;

  return (
    <div className="flex-1 flex flex-col bg-[#F5F6F8] min-w-0 min-h-0 relative select-none">
      {/* Centered Preview Stage */}
      <div
        ref={containerRef}
        className="flex-1 flex items-center justify-center overflow-hidden p-5"
        onPointerDown={() => {
          if (!pinMode) {
            onSelectClip(null);
            commitTextEdit();
          }
          setDraftPin(null);
        }}
      >
        {/* 选中框画在舞台外层：手柄贴着画面边缘时不会被裁掉 */}
        <div className="relative shrink-0" style={{ width: stageSize.width, height: stageSize.height }}>
        <div
          ref={stageRef}
          onPointerDown={handleStagePointerDown}
          className={`relative overflow-hidden rounded-xl ring-1 ring-black/8 shadow-[0_14px_40px_rgba(15,23,42,0.08)] ${
            pinMode ? 'cursor-crosshair ring-2 ring-blue-500/60' : ''
          }`}
          style={{
            width: stageSize.width,
            height: stageSize.height,
            backgroundColor: project.meta.background || '#FFFFFF',
          }}
        >
          {/* Windowed Audio Elements (+-10s around playhead) */}
          {mediaClips
            .filter(
              (item) =>
                item.track.type === 'audio' && boundaryState.mountedMediaIds.has(item.clip.id)
            )
            .map(({ clip, src }) => (
              <MountedAudio
                key={`${clip.id}:${src}`}
                clipId={clip.id}
                src={src}
                onRegisterMedia={registerMedia}
                onUnregisterMedia={unregisterMedia}
                onAudioLoadedMetadata={handleAudioLoadedMetadata}
                onMediaSeeked={handleMediaSeeked}
              />
            ))}

          {/* Windowed Video (+-10s or dissolve underlay) & Image Layers */}
          {mediaClips
            .filter(
              (item) =>
                item.track.type === 'video' &&
                (item.assetType === 'image' || boundaryState.mountedMediaIds.has(item.clip.id))
            )
            .map((item) => {
              const { track, clip, src, posterUrl, tailPosterUrl, assetType } = item;
              const isUnderlay = boundaryState.underlayIds.has(clip.id);
              const vis = computeClipVisualStyle(item, renderTime, isPlaying, stageScale, isUnderlay);

              const videoRenderKey = `${clip.id}:${src}`;
              const isVideoReady = readyVideos.has(videoRenderKey);
              const activePoster = isUnderlay ? tailPosterUrl || posterUrl : posterUrl;
              const defaultMuted =
                track.muted === true || (soloTrackIds.size > 0 && !soloTrackIds.has(track.id));

              return (
                <div key={clip.id} className="contents">
                  <div
                    ref={(el) => {
                      if (el) videoLayerRefs.current.set(clip.id, el);
                      else videoLayerRefs.current.delete(clip.id);
                    }}
                    onPointerDown={(e) => {
                      if (
                        !track.hidden &&
                        clock.getTime() >= clip.start &&
                        clock.getTime() < clip.start + clip.duration
                      ) {
                        startDragMove(e, clip);
                      }
                    }}
                    className="absolute inset-0 flex items-center justify-center"
                    style={{
                      visibility: vis.isVisible ? 'visible' : 'hidden',
                      zIndex: isUnderlay ? 1 : vis.isActive ? 2 : 0,
                      transform: `translate(${vis.x}px, ${vis.y}px) scale(${vis.scale}) rotate(${vis.rotation}deg)`,
                      opacity: vis.isVisible ? vis.opacity : 0,
                      pointerEvents: vis.isActive ? 'auto' : 'none',
                      cursor: vis.isActive ? 'move' : 'default',
                      mask: clip.mask ? maskUrl(clip.id) : undefined,
                    }}
                  >
                    {clip.mask && <ClipMaskSvg clipId={clip.id} register={registerMask} />}
                    {assetType === 'image' ? (
                      <img
                        src={src}
                        alt={clip.name || clip.id}
                        onLoad={() => boxSyncRef.current?.()}
                        className="w-full h-full object-contain pointer-events-none"
                      />
                    ) : (
                      <>
                        {activePoster && !isVideoReady && (
                          <img
                            src={activePoster}
                            alt=""
                            className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                          />
                        )}
                        <MountedVideo
                          key={videoRenderKey}
                          clipId={clip.id}
                          src={src}
                          videoRenderKey={videoRenderKey}
                          activePoster={activePoster}
                          defaultMuted={defaultMuted}
                          isVideoReady={isVideoReady}
                          onRegisterMedia={registerMedia}
                          onUnregisterMedia={unregisterMedia}
                          onVideoLoadedMetadata={handleVideoLoadedMetadata}
                          onMarkVideoReady={markVideoReady}
                          onMediaSeeked={handleMediaSeeked}
                        />
                      </>
                    )}
                    {(() => {
                      const assetId = clip.assetId!;
                      if (!project.assets[assetId]?.scene) return null;
                      const state = sceneSnapshot.states[assetId];
                      const failed = state?.status === 'error';
                      if (!failed && !(isSceneBusy(state) && !isVideoReady)) return null;
                      return (
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                          <span
                            className={`px-3 py-1.5 rounded-full text-xs font-medium border bg-white/95 ${
                              failed ? 'border-red-200 text-red-700' : 'border-gray-200 text-gray-700'
                            }`}
                          >
                            {failed
                              ? '代码镜头渲染出错，选中片段查看原因'
                              : `代码镜头渲染中 ${Math.round(state!.percent)}%`}
                          </span>
                        </div>
                      );
                    })()}
                  </div>
                  {clip.transitionIn?.type === 'fadeblack' && (
                    <div
                      ref={(el) => {
                        if (el) blackDipRefs.current.set(clip.id, el);
                        else blackDipRefs.current.delete(clip.id);
                      }}
                      className="pointer-events-none absolute inset-0 bg-black z-10"
                      style={{
                        display: vis.isActive && vis.blackDipOpacity > 0.005 ? 'block' : 'none',
                        opacity: vis.blackDipOpacity,
                      }}
                    />
                  )}
                  {clip.transitionIn?.type === 'flash' && (
                    <div
                      ref={(el) => {
                        if (el) flashRefs.current.set(clip.id, el);
                        else flashRefs.current.delete(clip.id);
                      }}
                      className="pointer-events-none absolute inset-0 bg-white z-10"
                      style={{
                        display: vis.isActive && vis.flashOpacity > 0.005 ? 'block' : 'none',
                        opacity: vis.flashOpacity,
                      }}
                    />
                  )}
                </div>
              );
            })}

          {/* Text / Subtitle Layers */}
          {activeTextClips.map(({ clip }) => {
            const isEditing = editing?.id === clip.id;

            return (
              <div
                key={clip.id}
                ref={(el) => {
                  if (el) textLayerRefs.current.set(clip.id, el);
                  else textLayerRefs.current.delete(clip.id);
                }}
                onPointerDown={(e) => startDragMove(e, clip)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onSelectClip(clip.id);
                  if (!isEditing) {
                    commitTextEdit();
                    setEditing({ id: clip.id, draft: clip.text ?? '', original: clip.text ?? '' });
                  }
                }}
                // w-max：否则绝对定位在 50% 处的盒子最多只有半个画面宽，换行与成片对不上
                className="absolute left-1/2 top-1/2 w-max cursor-move z-20"
              >
                <div
                  data-caption={clip.id}
                  className="relative whitespace-pre-wrap break-words [text-wrap:balance]"
                  // 按工程像素排版再整体缩放（见 applyTextStyle），断行才会与成片一字不差，也不随窗口大小变
                  style={{
                    ...captionBoxStyle(clip.style, 1),
                    maxWidth: project.meta.width * 0.88,
                  }}
                >
                  {/* 编辑时文字仍在流里撑开盒子，textarea 盖在上面，所见即成片 */}
                  <span className={isEditing ? 'invisible' : undefined}>
                    {isEditing ? `${editing.draft}\u200b` : clip.text}
                  </span>
                  {isEditing && (
                    <textarea
                      value={editing.draft}
                      autoFocus
                      aria-label="编辑字幕文字（Enter 完成，Shift+Enter 换行，Esc 取消）"
                      onFocus={(e) => e.currentTarget.select()}
                      onPointerDown={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditing({ ...editing, draft: e.target.value })}
                      onBlur={commitTextEdit}
                      onKeyDown={(e) => {
                        // 中文输入法选词时的回车不能当作提交
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelTextEdit();
                        } else if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          commitTextEdit();
                        }
                      }}
                      className="absolute inset-0 w-full h-full resize-none overflow-hidden bg-transparent border-0 m-0 cursor-text select-text break-words [text-wrap:balance] focus-visible:outline-none"
                      style={{
                        padding: 'inherit',
                        font: 'inherit',
                        lineHeight: 'inherit',
                        textAlign: 'inherit',
                        color: 'inherit',
                        caretColor: 'currentColor',
                        outline: 'none',
                      }}
                    />
                  )}
                </div>
              </div>
            );
          })}

          {/* Center Alignment Snap Guides */}
          {snapGuide.x && (
            <div className="pointer-events-none absolute top-0 bottom-0 left-1/2 w-px bg-blue-500/70" />
          )}
          {snapGuide.y && (
            <div className="pointer-events-none absolute left-0 right-0 top-1/2 h-px bg-blue-500/70" />
          )}

          {/* Existing Spatial Annotation Pins near currentTime */}
          {visibleSpatialNotes.map((note, idx) => (
            <button
              key={note.id}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelectAnnotationPin(note);
              }}
              style={{
                left: stageSize.width / 2 + (note.x ?? 0) * stageScale,
                top: stageSize.height / 2 + (note.y ?? 0) * stageScale,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-30 w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-mono-num font-semibold shadow-md ring-2 ring-white hover:scale-110 transition-transform flex items-center justify-center cursor-pointer"
              title={`@${note.time.toFixed(2)}s (${note.x}, ${note.y}): ${note.text}`}
            >
              {idx + 1}
            </button>
          ))}

          {/* Draft Spatial Pin Inline Popover */}
          {draftPin && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                left: Math.max(
                  110,
                  Math.min(stageSize.width - 110, stageSize.width / 2 + draftPin.x * stageScale)
                ),
                top: Math.max(
                  52,
                  Math.min(stageSize.height - 60, stageSize.height / 2 + draftPin.y * stageScale)
                ),
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-40"
            >
              <div className="w-3 h-3 rounded-full bg-blue-600 ring-2 ring-white shadow mx-auto mb-1.5" />
              <div className="w-60 bg-white rounded-xl border border-gray-200 shadow-xl p-2.5 space-y-2">
                <div className="text-xs font-mono-num text-gray-600 flex items-center justify-between">
                  <span>
                    @{draftPin.time.toFixed(2)}s · ({draftPin.x}, {draftPin.y})
                  </span>
                  <button
                    onClick={() => setDraftPin(null)}
                    aria-label="取消插针"
                    className="w-6 h-6 rounded-md flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                <input
                  value={draftPin.text}
                  autoFocus
                  onChange={(e) => setDraftPin({ ...draftPin, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && draftPin.text.trim()) {
                      onAddSpatialAnnotation({
                        x: draftPin.x,
                        y: draftPin.y,
                        time: draftPin.time,
                        text: draftPin.text.trim(),
                      });
                      setDraftPin(null);
                      onTogglePinMode();
                    } else if (e.key === 'Escape') {
                      setDraftPin(null);
                    }
                  }}
                  placeholder="告诉 AI 这里怎么改，回车保存..."
                  className="w-full px-2 py-1 rounded-md border border-gray-200 text-xs focus:outline-none focus:border-blue-400"
                />
              </div>
            </div>
          )}

          {/* Subtle FFmpeg Proxy Indicator */}
          {isProxyBusy && (
            <div className="pointer-events-none absolute top-3 right-3 px-3 py-1 rounded-full bg-white/95 border border-gray-200 shadow-xs text-xs text-blue-700 font-medium flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
              <span>生成滤镜代理中…</span>
            </div>
          )}
          {!isProxyBusy && proxyError && (
            <div className="pointer-events-none absolute top-3 right-3 px-3 py-1 rounded-full bg-red-50/95 border border-red-200 shadow-xs text-xs text-red-700 font-medium">
              {proxyError}
            </div>
          )}
        </div>
        {maskClip && (
          <MaskBox
            clip={maskClip}
            fps={project.meta.fps}
            stageScale={stageScale}
            getLayer={getBoxLayer}
            getTime={() => clock.getTime() - maskClip.start}
            syncRef={boxSyncRef}
            onGrab={() => grabClip(maskClip)}
            onChange={(updater, first) => onUpdateClip(maskClip.id, updater, { recordHistory: first })}
          />
        )}
        {boxClip && !maskClip && editingTextId !== boxClip.id && (
          <TransformBox
            clip={boxClip}
            fps={project.meta.fps}
            getLayer={getBoxLayer}
            getSize={getBoxSize}
            syncRef={boxSyncRef}
            onGrab={() => grabClip(boxClip)}
            onChange={(updater, first) => onUpdateClip(boxClip.id, updater, { recordHistory: first })}
          />
        )}
        </div>
      </div>

      {/* Zen Integrated Transport & Wide Scrubber Bar */}
      <div className="h-14 shrink-0 flex items-center justify-center px-6 pb-3">
        <div
          style={{ width: Math.min(Math.max(stageSize.width, 460), 700) }}
          className="flex items-center gap-3 bg-white border border-gray-200/90 rounded-full px-3.5 py-1.5 shadow-xs"
        >
          <button
            onClick={() => {
              resumeAudioContextIfNeeded();
              onTogglePlay();
            }}
            aria-label={isPlaying ? '暂停播放' : '开始播放'}
            className="w-8 h-8 shrink-0 rounded-full bg-[#111827] hover:bg-[#1F2937] text-white flex items-center justify-center transition-colors cursor-pointer"
            title="播放 / 暂停 (空格)"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>

          {/* Wide Effortless Progress Scrubber */}
          <div
            ref={scrubTrackRef}
            onPointerDown={handlePreviewScrubDown}
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              setScrubHoverSec(frac * totalDuration);
            }}
            onPointerLeave={() => setScrubHoverSec(null)}
            className="group relative flex-1 h-7 flex items-center cursor-pointer select-none"
            title="按住任意位置左右拖动进度"
          >
            <div className="w-full h-1.5 group-hover:h-2 rounded-full bg-gray-200 overflow-hidden transition-all">
              <div
                ref={scrubFillRef}
                className="h-full bg-[#DC2626] rounded-full"
                style={{ width: `${initialScrubPct}%` }}
              />
            </div>
            {/* Grab Knob */}
            <div
              ref={scrubKnobRef}
              className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-[#DC2626] ring-2 ring-white shadow-sm opacity-95 group-hover:scale-115 transition-transform"
              style={{ left: `${initialScrubPct}%` }}
            />
            {/* Hover Ghost Preview + Timecode */}
            {scrubHoverSec !== null && totalDuration > 0 && (
              <div
                className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded bg-gray-900 text-white text-xs font-mono-num shadow-xs"
                style={{ left: `${Math.min(100, Math.max(0, (scrubHoverSec / totalDuration) * 100))}%` }}
              >
                {formatTimecode(scrubHoverSec)}
              </div>
            )}
          </div>

          <div className="shrink-0 flex items-center gap-1 text-xs font-mono-num text-gray-600">
            <span ref={timecodeRef} className="text-gray-900 font-semibold">
              {formatTimecode(renderTime)}
            </span>
            <span className="text-gray-500">/</span>
            <span>{formatTimecode(totalDuration)}</span>
            {isPlaying && playbackRate !== 1 && (
              <span className="ml-1 px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold">
                {playbackRate}×
              </span>
            )}
          </div>

          <button
            onClick={onTogglePinMode}
            aria-label={pinMode ? '退出画面插针批注模式' : '点击画面插针留批注'}
            className={`shrink-0 inline-flex items-center gap-1 px-2.5 h-7 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              pinMode
                ? 'bg-blue-600 text-white'
                : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
            }`}
            title="点画面插针留批注（快捷键 P）"
          >
            <MapPin className="w-3.5 h-3.5" />
            {pinMode && <span>点击画面…</span>}
          </button>
        </div>
      </div>
    </div>
  );
}
