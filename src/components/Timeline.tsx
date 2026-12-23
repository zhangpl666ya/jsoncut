import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Eye,
  EyeOff,
  Film,
  Maximize2,
  MessageSquare,
  Music,
  Plus,
  Rows3,
  Scissors,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Annotation, Clip, ProjectData, TimelineMarker, Track } from '../types.ts';
import type { PlaybackClock } from '../hooks/usePlaybackClock.ts';
import { ASSET_MIME, getDraggedAsset } from '../utils/assetDrag.ts';
import { shiftKeyframes } from '../utils/keyframes.ts';
import { KeyframeMarks, KeyframeToolButton } from './KeyframeControls.tsx';
import { resolveNonOverlappingStart } from '../utils/timeline.ts';
import { loadView, saveView } from '../utils/viewState.ts';
import { isSceneBusy, refreshSceneStates, useSceneStates } from '../utils/sceneStore.ts';

interface TimelineProps {
  project: ProjectData;
  projectPath: string;
  mediaVersions: Record<string, number>;
  autoScores: Record<string, string>;
  sheetMarkers: Record<string, TimelineMarker[]>;
  soloTrackIds: Set<string>;
  clock: PlaybackClock;
  totalDuration: number;
  isPlaying: boolean;
  selectedClipIds: Set<string>;
  changedClipIds: Set<string>;
  onSeek: (time: number) => void;
  onSelectClips: (ids: Set<string>) => void;
  onUpdateClip: (
    clipId: string,
    updater: (clip: Clip) => Clip,
    options?: { recordHistory?: boolean }
  ) => void;
  onMoveClipToTrack: (
    clipId: string,
    targetTrackId: string,
    nextStart: number,
    options?: { recordHistory?: boolean }
  ) => void;
  onBatchMoveClips: (
    updates: Record<string, number>,
    options?: { recordHistory?: boolean }
  ) => void;
  onRollSeam: (
    leftClipId: string,
    rightClipId: string,
    nextSeamTime: number,
    options?: { recordHistory?: boolean }
  ) => void;
  onSplitClip: () => void;
  onAddSubtitle: () => void;
  onAddTrack: (type: Track['type']) => void;
  onDeleteTrack: (trackId: string) => void;
  onToggleTrackFlag: (trackId: string, flag: 'muted' | 'hidden') => void;
  onToggleTrackSolo: (trackId: string) => void;
  onMarkersChange?: (markers: TimelineMarker[]) => void;
  onSelectAnnotation: (note: Annotation) => void;
  /** 从素材库拖进来；没落在同类轨道上时不带 trackId */
  onDropAsset: (assetId: string, time: number, trackId?: string) => void;
}

const TRACK_HEADER_W = 264;
/** 按下后移动不到这么多像素算点击，避免手抖把片段挪走 */
const DRAG_THRESHOLD_PX = 3;
const SNAP_THRESHOLD_PX = 8;
const TRACK_ORDER: Record<Track['type'], number> = { video: 0, text: 1, audio: 2 };

interface WaveformData {
  peaks: number[];
  duration: number;
}

interface ThumbData {
  frames: string[];
  duration: number;
}

const waveformMemoryCache = new Map<string, WaveformData>();
const waveformInflight = new Map<string, Promise<WaveformData | null>>();

function fetchWaveform(src: string, version: number): Promise<WaveformData | null> {
  const key = `${src}@${version}`;
  const cached = waveformMemoryCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = waveformInflight.get(key);
  if (existing) return existing;

  const promise = fetch(`/api/waveform?src=${encodeURIComponent(src)}&buckets=480&v=${version}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.peaks) {
        waveformMemoryCache.set(key, data);
        return data as WaveformData;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => waveformInflight.delete(key));

  waveformInflight.set(key, promise);
  return promise;
}

const thumbMemoryCache = new Map<string, ThumbData>();
const thumbInflight = new Map<string, Promise<ThumbData | null>>();

function fetchThumbnails(src: string, version: number): Promise<ThumbData | null> {
  const key = `${src}@${version}`;
  const cached = thumbMemoryCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = thumbInflight.get(key);
  if (existing) return existing;

  const promise = fetch(`/api/thumbnails?src=${encodeURIComponent(src)}&count=10&v=${version}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data?.frames) {
        thumbMemoryCache.set(key, data);
        return data as ThumbData;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => thumbInflight.delete(key));

  thumbInflight.set(key, promise);
  return promise;
}

const sheetMemoryCache = new Map<string, TimelineMarker[]>();
const sheetInflight = new Map<string, Promise<TimelineMarker[]>>();

function fetchSheetMarkers(src: string, version: number): Promise<TimelineMarker[]> {
  const key = `${src}@${version}`;
  const cached = sheetMemoryCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = sheetInflight.get(key);
  if (existing) return existing;

  const promise = fetch(`/api/jsonsound/sheet?src=${encodeURIComponent(src)}&v=${version}`)
    .then((r) => (r.ok ? r.json() : { markers: [] }))
    .then((data) => {
      const list: TimelineMarker[] = Array.isArray(data?.markers) ? data.markers : [];
      sheetMemoryCache.set(key, list);
      return list;
    })
    .catch(() => [])
    .finally(() => sheetInflight.delete(key));

  sheetInflight.set(key, promise);
  return promise;
}

function VideoFilmstrip({
  src,
  version,
  assetType,
  trimStart,
  duration,
  assetDuration,
  width,
}: {
  src: string;
  version: number;
  assetType: 'video' | 'image' | 'audio';
  trimStart: number;
  duration: number;
  assetDuration?: number;
  width: number;
}) {
  const cacheKey = `${src}@${version}`;
  const [data, setData] = useState<ThumbData | null>(() =>
    assetType === 'video' ? thumbMemoryCache.get(cacheKey) || null : null
  );

  useEffect(() => {
    if (assetType !== 'video') return;
    let active = true;
    if (!thumbMemoryCache.has(cacheKey)) {
      fetchThumbnails(src, version).then((d) => {
        if (active && d) setData(d);
      });
    } else {
      setData(thumbMemoryCache.get(cacheKey) || null);
    }
    return () => {
      active = false;
    };
  }, [src, version, cacheKey, assetType]);

  const tileCount = Math.max(1, Math.min(14, Math.ceil(width / 64)));

  if (assetType === 'image') {
    const imgUrl = `/api/media?src=${encodeURIComponent(src)}&v=${version}`;
    return (
      <div className="absolute inset-0 left-1 flex overflow-hidden opacity-45 pointer-events-none">
        {Array.from({ length: tileCount }).map((_, idx) => (
          <img
            key={idx}
            src={imgUrl}
            alt=""
            className="h-full flex-1 object-cover min-w-0 border-r border-white/40 last:border-r-0"
          />
        ))}
      </div>
    );
  }

  if (!data || data.frames.length === 0) return null;

  const totalDur = data.duration || assetDuration || duration || 1;
  const startFrac = Math.max(0, Math.min(0.99, trimStart / totalDur));
  const endFrac = Math.max(startFrac + 0.01, Math.min(1, (trimStart + duration) / totalDur));

  const pickedFrames: string[] = [];
  for (let i = 0; i < tileCount; i++) {
    const f = startFrac + ((i + 0.5) / tileCount) * (endFrac - startFrac);
    const frameIdx = Math.min(data.frames.length - 1, Math.max(0, Math.floor(f * data.frames.length)));
    pickedFrames.push(data.frames[frameIdx]);
  }

  return (
    <div className="absolute inset-0 left-1 flex overflow-hidden opacity-55 pointer-events-none">
      {pickedFrames.map((frame, idx) => (
        <img
          key={idx}
          src={frame}
          alt=""
          className="h-full flex-1 object-cover min-w-0 border-r border-white/30 last:border-r-0"
        />
      ))}
    </div>
  );
}

/**
 * Crisp single-path SVG waveform: stays razor-sharp at any zoom level and never stretches into fat bars.
 */
function RealWaveform({
  src,
  version,
  trimStart,
  duration,
  assetDuration,
  width,
  compact,
}: {
  src: string;
  version: number;
  trimStart: number;
  duration: number;
  assetDuration?: number;
  width: number;
  compact: boolean;
}) {
  const cacheKey = `${src}@${version}`;
  const [wf, setWf] = useState<WaveformData | null>(() => waveformMemoryCache.get(cacheKey) || null);

  useEffect(() => {
    let active = true;
    if (!waveformMemoryCache.has(cacheKey)) {
      fetchWaveform(src, version).then((data) => {
        if (active && data) setWf(data);
      });
    } else {
      setWf(waveformMemoryCache.get(cacheKey) || null);
    }
    return () => {
      active = false;
    };
  }, [src, version, cacheKey]);

  const height = compact ? 10 : 18;
  const innerWidth = Math.max(12, Math.round(width - 14));

  const pathD = useMemo(() => {
    const stepPx = Math.max(3.5, innerWidth / 1200);
    const count = Math.max(4, Math.floor(innerWidth / stepPx));
    const totalDur = wf?.duration || assetDuration || duration || 1;
    const startFrac = Math.max(0, Math.min(1, trimStart / totalDur));
    const endFrac = Math.max(startFrac + 0.001, Math.min(1, (trimStart + duration) / totalDur));

    const parts: string[] = [];
    if (!wf || wf.peaks.length === 0) {
      for (let i = 0; i < count; i++) {
        const x = (i * stepPx + 1).toFixed(1);
        const h = Math.max(2, height * 0.25);
        parts.push(`M${x} ${height}V${(height - h).toFixed(1)}`);
      }
      return parts.join(' ');
    }

    const len = wf.peaks.length;
    for (let i = 0; i < count; i++) {
      const f0 = startFrac + (i / count) * (endFrac - startFrac);
      const f1 = startFrac + ((i + 1) / count) * (endFrac - startFrac);
      const a = Math.min(len - 1, Math.floor(f0 * len));
      const b = Math.min(len, Math.max(a + 1, Math.ceil(f1 * len)));
      let peak = 0;
      for (let j = a; j < b; j++) {
        if (wf.peaks[j] > peak) peak = wf.peaks[j];
      }
      const x = (i * stepPx + 1).toFixed(1);
      const barH = Math.max(2, peak * height);
      parts.push(`M${x} ${height}V${(height - barH).toFixed(1)}`);
    }
    return parts.join(' ');
  }, [wf, trimStart, duration, assetDuration, innerWidth, height]);

  return (
    <svg
      width={innerWidth}
      height={height}
      viewBox={`0 0 ${innerWidth} ${height}`}
      className="absolute left-2 bottom-1 opacity-45 pointer-events-none"
    >
      <path d={pathD} stroke="#059669" strokeWidth={1.6} strokeLinecap="round" fill="none" />
    </svg>
  );
}

const SplitClipButton = memo(function SplitClipButton({
  clock,
  orderedTracks,
  selectedClipIds,
  onSplitClip,
}: {
  clock: PlaybackClock;
  orderedTracks: Track[];
  selectedClipIds: Set<string>;
  onSplitClip: () => void;
}) {
  const computeCanSplit = useCallback(
    (t: number) => {
      for (const tr of orderedTracks) {
        for (const c of tr.clips) {
          if (selectedClipIds.size > 0 && !selectedClipIds.has(c.id)) continue;
          if (t > c.start + 0.15 && t < c.start + c.duration - 0.15) {
            return true;
          }
        }
      }
      return false;
    },
    [orderedTracks, selectedClipIds]
  );

  const [canSplit, setCanSplit] = useState(() => computeCanSplit(clock.getTime()));

  useEffect(() => {
    setCanSplit(computeCanSplit(clock.getTime()));
    return clock.subscribe((t) => {
      const next = computeCanSplit(t);
      setCanSplit((prev) => (prev === next ? prev : next));
    });
  }, [clock, computeCanSplit]);

  return (
    <button
      onClick={onSplitClip}
      disabled={!canSplit}
      aria-label="在播放头位置切断片段"
      className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg hover:bg-gray-100 disabled:opacity-35 disabled:pointer-events-none text-xs font-medium text-gray-700 hover:text-gray-900 transition-colors cursor-pointer"
      title="在播放头位置一刀切断 (快捷键 S)"
    >
      <Scissors className="w-3.5 h-3.5" />
      <span>切断</span>
    </button>
  );
});

export function Timeline({
  project,
  projectPath,
  mediaVersions,
  autoScores,
  sheetMarkers,
  soloTrackIds,
  clock,
  totalDuration,
  isPlaying,
  selectedClipIds,
  changedClipIds,
  onSeek,
  onSelectClips,
  onUpdateClip,
  onMoveClipToTrack,
  onBatchMoveClips,
  onRollSeam,
  onSplitClip,
  onAddSubtitle,
  onAddTrack,
  onDeleteTrack,
  onToggleTrackFlag,
  onToggleTrackSolo,
  onMarkersChange,
  onSelectAnnotation,
  onDropAsset,
}: TimelineProps) {
  const [pxPerSec, setPxPerSec] = useState(96);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [panelHeight, setPanelHeight] = useState(252);
  const [compact, setCompact] = useState(false);
  const [openClusterKey, setOpenClusterKey] = useState<string | null>(null);
  const [snapLine, setSnapLine] = useState<{
    time: number;
    kind: 'clip' | 'beat';
    label?: string;
  } | null>(null);
  const [hoverTrackId, setHoverTrackId] = useState<string | null>(null);
  const [dropGhost, setDropGhost] = useState<{ trackId?: string; start: number; duration: number } | null>(null);
  const [addTrackMenuOpen, setAddTrackMenuOpen] = useState(false);
  const [sheetTickVersion, setSheetTickVersion] = useState(0);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const sceneSnapshot = useSceneStates();
  useEffect(() => {
    void refreshSceneStates();
  }, [projectPath]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const tracksContainerRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const playheadHandleRef = useRef<HTMLDivElement>(null);
  const playheadLeft = (t: number, px: number) => `${TRACK_HEADER_W + t * px - 7}px`;
  const syncPlayheadDom = useCallback(() => {
    const left = playheadLeft(clock.getTime(), pxPerSecRef.current);
    if (playheadRef.current) playheadRef.current.style.left = left;
    if (playheadHandleRef.current) playheadHandleRef.current.style.left = left;
  }, [clock]);
  const laneRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const userResizedRef = useRef(false);
  const lastAutoFitPathRef = useRef<string | null>(null);
  const zoomedRef = useRef(false);
  const pendingZoomScrollRef = useRef<number | null>(null);
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const wasPlayingRef = useRef(false);
  const prevPlaybackTimeRef = useRef(clock.getTime());

  const orderedTracks = useMemo(() => {
    return [...project.tracks].sort((a, b) => TRACK_ORDER[a.type] - TRACK_ORDER[b.type]);
  }, [project.tracks]);

  const tracksRef = useRef<Track[]>(orderedTracks);
  tracksRef.current = orderedTracks;

  // Adapt panel height tightly to track count unless user manually dragged the splitter
  useEffect(() => {
    if (userResizedRef.current) return;
    const rowPx = compact ? 36 : 56;
    const ideal = Math.min(320, Math.max(196, 86 + orderedTracks.length * rowPx));
    setPanelHeight(ideal);
  }, [orderedTracks.length, compact]);

  // Auto-fit timeline zoom cleanly only on initial load or when switching to a different project path
  useEffect(() => {
    if (lastAutoFitPathRef.current === projectPath) return;
    const scroller = scrollRef.current;
    if (!scroller || totalDuration <= 0) return;
    const saved = loadView(projectPath);
    const avail = Math.max(360, scroller.clientWidth - TRACK_HEADER_W - 44);
    const px = saved?.pxPerSec ?? Math.max(24, Math.min(180, Math.floor(avail / Math.max(totalDuration + 0.5, 4))));
    const scrollLeft = saved?.scrollLeft ?? 0;
    pendingZoomScrollRef.current = scrollLeft;
    pxPerSecRef.current = px;
    setPxPerSec(px);
    scroller.scrollLeft = scrollLeft;
    lastAutoFitPathRef.current = projectPath;
  }, [projectPath, totalDuration]);

  // 离开这个工程（或关窗）时记住缩放和滚动位置；从没动过缩放的工程仍然自动适应窗口
  useEffect(() => {
    const save = () => {
      if (lastAutoFitPathRef.current !== projectPath || !zoomedRef.current) return;
      saveView(projectPath, { pxPerSec: pxPerSecRef.current, scrollLeft: Math.round(scrollRef.current?.scrollLeft ?? 0) });
    };
    zoomedRef.current = loadView(projectPath)?.pxPerSec !== undefined;
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [projectPath]);

  // Apply anchored zoom scrollLeft synchronously after DOM width reflects new pxPerSec
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || pendingZoomScrollRef.current === null) return;
    scroller.scrollLeft = Math.max(0, pendingZoomScrollRef.current);
    pendingZoomScrollRef.current = null;
  }, [pxPerSec]);

  const zoomTo = (
    computeNextPx: (cur: number) => number,
    anchor: 'cursor' | 'playhead',
    clientX?: number
  ) => {
    const scroller = scrollRef.current;
    const oldPx = pxPerSecRef.current;
    const newPx = Math.max(8, Math.min(240, Math.round(computeNextPx(oldPx))));
    if (newPx === oldPx) return;
    zoomedRef.current = true;
    if (scroller) {
      const laneWidth = Math.max(100, scroller.clientWidth - TRACK_HEADER_W);
      const curScrollLeft =
        pendingZoomScrollRef.current !== null ? pendingZoomScrollRef.current : scroller.scrollLeft;
      let anchorTime: number;
      let targetLaneX: number;
      if (anchor === 'cursor' && clientX !== undefined) {
        const rect = scroller.getBoundingClientRect();
        const rawLaneX = clientX - rect.left - TRACK_HEADER_W;
        targetLaneX = Math.max(0, Math.min(laneWidth, rawLaneX));
        anchorTime = (curScrollLeft + targetLaneX) / oldPx;
      } else {
        anchorTime = clock.getTime();
        const curLaneX = anchorTime * oldPx - curScrollLeft;
        targetLaneX = curLaneX >= 0 && curLaneX <= laneWidth ? curLaneX : laneWidth * 0.5;
      }
      pendingZoomScrollRef.current = Math.max(0, anchorTime * newPx - targetLaneX);
    }
    pxPerSecRef.current = newPx;
    setPxPerSec(newPx);
  };

  const zoomToRef = useRef(zoomTo);
  zoomToRef.current = zoomTo;

  // Non-passive wheel listener so Ctrl/Cmd+Wheel zooms cleanly around cursor without zooming the browser viewport
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 0.85;
        zoomToRef.current((z) => z * factor, 'cursor', e.clientX);
      }
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, []);

  // Direct DOM playhead update & horizontal auto-scroll via clock subscription (zero React re-renders during playback)
  useEffect(() => {
    syncPlayheadDom();

    return clock.subscribe((t) => {
      syncPlayheadDom();
      const scroller = scrollRef.current;
      const prevTime = prevPlaybackTimeRef.current;
      prevPlaybackTimeRef.current = t;

      if (!isPlayingRef.current || !scroller) return;
      const laneWidth = scroller.clientWidth - TRACK_HEADER_W;
      if (laneWidth <= 40 || scroller.scrollWidth <= scroller.clientWidth) return;

      const margin = Math.min(48, laneWidth * 0.12);
      const visibleLeft = scroller.scrollLeft;
      const visibleRight = visibleLeft + laneWidth;
      const px = pxPerSecRef.current;
      const playheadX = t * px;
      const prevX = prevTime * px;

      if (prevX < visibleRight - margin && playheadX >= visibleRight - margin) {
        scroller.scrollLeft = Math.max(0, playheadX - Math.min(80, laneWidth * 0.15));
      } else if (
        t < prevTime &&
        prevX > visibleLeft + margin &&
        playheadX <= visibleLeft + margin
      ) {
        scroller.scrollLeft = Math.max(0, playheadX - laneWidth + Math.min(80, laneWidth * 0.15));
      }
    });
  }, [clock, syncPlayheadDom]);

  // Re-sync playhead DOM synchronously after React re-renders (zoom, project edits)
  useLayoutEffect(() => {
    syncPlayheadDom();
  }, [syncPlayheadDom, pxPerSec, project]);

  // Scroll playhead into view when playback starts
  useEffect(() => {
    const prevPlaying = wasPlayingRef.current;
    wasPlayingRef.current = isPlaying;
    const t = clock.getTime();
    prevPlaybackTimeRef.current = t;

    const scroller = scrollRef.current;
    if (!isPlaying || prevPlaying || !scroller) return;
    const laneWidth = scroller.clientWidth - TRACK_HEADER_W;
    if (laneWidth <= 40 || scroller.scrollWidth <= scroller.clientWidth) return;

    const margin = Math.min(48, laneWidth * 0.12);
    const visibleLeft = scroller.scrollLeft;
    const visibleRight = visibleLeft + laneWidth;
    const playheadX = t * pxPerSecRef.current;

    if (playheadX < visibleLeft || playheadX >= visibleRight - margin) {
      scroller.scrollLeft = Math.max(0, playheadX - Math.min(80, laneWidth * 0.15));
    }
  }, [isPlaying, clock]);

  const startResizeTimeline = (e: React.PointerEvent) => {
    e.preventDefault();
    userResizedRef.current = true;
    const startY = e.clientY;
    const origH = panelHeight;
    const maxH = Math.max(320, Math.round(window.innerHeight * 0.65));

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(176, Math.min(maxH, Math.round(origH + (startY - ev.clientY))));
      setPanelHeight(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    const sheetPaths = new Set<string>();
    for (const [assetId, asset] of Object.entries(project.assets)) {
      const linked = asset.sheetSrc || asset.scoreSrc || autoScores[assetId];
      if (linked) sheetPaths.add(linked);
    }
    let cancelled = false;
    for (const s of sheetPaths) {
      const ver = mediaVersions[s] || 0;
      const key = `${s}@${ver}`;
      if (sheetMarkers[s]) {
        sheetMemoryCache.set(key, sheetMarkers[s]);
        continue;
      }
      if (!sheetMemoryCache.has(key)) {
        fetchSheetMarkers(s, ver).then(() => {
          if (!cancelled) setSheetTickVersion((v) => v + 1);
        });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [project.assets, autoScores, mediaVersions, sheetMarkers]);

  const liveMarkers = useMemo(() => {
    const list: TimelineMarker[] = [];
    if (project.markers?.length) {
      list.push(...project.markers);
    }
    for (const track of orderedTracks) {
      if (track.hidden || track.muted) continue;
      for (const clip of track.clips) {
        if (!clip.assetId) continue;
        const asset = project.assets[clip.assetId];
        const linkedSheet = asset?.sheetSrc || asset?.scoreSrc || autoScores[clip.assetId];
        if (!linkedSheet) continue;
        const ver = mediaVersions[linkedSheet] || 0;
        const raw = sheetMarkers[linkedSheet] || sheetMemoryCache.get(`${linkedSheet}@${ver}`);
        if (!raw) continue;
        const trim = clip.trimStart ?? 0;
        const clipEndInSrc = trim + clip.duration;
        for (const m of raw) {
          if (m.time >= trim - 0.01 && m.time <= clipEndInSrc + 0.01) {
            list.push({
              ...m,
              time: Number((clip.start + (m.time - trim)).toFixed(2)),
            });
          }
        }
      }
    }
    return list.slice(0, 320);
  }, [orderedTracks, project.assets, project.markers, autoScores, mediaVersions, sheetMarkers, sheetTickVersion]);

  useEffect(() => {
    onMarkersChange?.(liveMarkers);
  }, [liveMarkers, onMarkersChange]);

  const timelineSeconds = Math.max(totalDuration + 0.8, 5);
  const timelineWidth = Math.round(timelineSeconds * pxPerSec);

  // Cluster nearby annotations on the ruler so overlapping notes merge into crisp numbered pills
  const annotationClusters = useMemo(() => {
    const sorted = [...project.annotations].sort((a, b) => a.time - b.time);
    const clusters: Array<{
      key: string;
      time: number;
      notes: Annotation[];
      hasUnresolved: boolean;
    }> = [];
    const mergeSec = 24 / Math.max(12, pxPerSec);
    for (const note of sorted) {
      const last = clusters[clusters.length - 1];
      if (last && note.time - last.time <= mergeSec) {
        last.notes.push(note);
        if (!note.resolved) last.hasUnresolved = true;
      } else {
        clusters.push({
          key: note.id,
          time: note.time,
          notes: [note],
          hasUnresolved: !note.resolved,
        });
      }
    }
    return clusters;
  }, [project.annotations, pxPerSec]);

  const fitToView = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const avail = Math.max(300, scroller.clientWidth - TRACK_HEADER_W - 60);
    const nextPx = Math.max(8, Math.min(240, Math.floor(avail / Math.max(totalDuration + 1, 4))));
    pendingZoomScrollRef.current = 0;
    pxPerSecRef.current = nextPx;
    setPxPerSec(nextPx);
    scroller.scrollLeft = 0;
  };

  interface SnapTarget {
    time: number;
    kind: 'clip' | 'beat';
    priority: number;
    label?: string;
  }

  const getSnapTargets = (excludeIds: Set<string>): SnapTarget[] => {
    const targets: SnapTarget[] = [
      { time: 0, kind: 'clip', priority: 2 },
      { time: clock.getTime(), kind: 'clip', priority: 2 },
    ];
    for (const t of tracksRef.current) {
      for (const c of t.clips) {
        if (excludeIds.has(c.id)) continue;
        targets.push(
          { time: c.start, kind: 'clip', priority: 2 },
          { time: c.start + c.duration, kind: 'clip', priority: 2 }
        );
      }
    }
    for (const m of liveMarkers) {
      const priority = m.kind === 'section' ? 3 : m.kind === 'downbeat' || m.kind === 'hit' ? 2.5 : 1;
      targets.push({ time: m.time, kind: 'beat', priority, label: m.label });
    }
    return targets;
  };

  const applySnap = (rawTime: number, excludeIds: Set<string>, bypass = false): number => {
    if (bypass) {
      setSnapLine(null);
      return Math.max(0, Number(rawTime.toFixed(2)));
    }
    const thresholdSec = SNAP_THRESHOLD_PX / pxPerSec;
    const targets = getSnapTargets(excludeIds);
    let bestTarget: SnapTarget | null = null;
    let bestScore = Infinity;

    for (const target of targets) {
      const d = Math.abs(target.time - rawTime);
      const effectiveLimit = target.priority >= 2.5 ? thresholdSec * 1.25 : thresholdSec;
      if (d < effectiveLimit) {
        // Favor higher-priority downbeats/sections when two targets are equally close
        const score = d - target.priority * 0.002;
        if (score < bestScore) {
          bestScore = score;
          bestTarget = target;
        }
      }
    }

    if (bestTarget) {
      setSnapLine({ time: bestTarget.time, kind: bestTarget.kind, label: bestTarget.label });
      return Math.max(0, Number(bestTarget.time.toFixed(2)));
    }
    setSnapLine(null);
    return Math.max(0, Number(rawTime.toFixed(2)));
  };

  const seekFromClientX = (clientX: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const x = clientX - rect.left + scroller.scrollLeft - TRACK_HEADER_W;
    const t = Math.max(0, Math.min(timelineSeconds, x / pxPerSec));
    onSeek(Number(t.toFixed(2)));
  };

  const startPlayheadScrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    seekFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => seekFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleRulerPointerDown = (e: React.PointerEvent) => {
    startPlayheadScrub(e);
  };

  // Click/drag anywhere on empty track space = immediate effortless playhead scrub!
  // Hold Shift + drag on empty lane to marquee multi-select clips.
  const handleLaneMarqueeDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (!e.shiftKey) {
      onSelectClips(new Set());
      startPlayheadScrub(e);
      return;
    }
    const container = tracksContainerRef.current;
    if (!container) return;

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const baseRect = container.getBoundingClientRect();
    const startX = startClientX - baseRect.left;
    const startY = startClientY - baseRect.top;
    let dragged = false;

    const onMove = (ev: PointerEvent) => {
      const curX = ev.clientX - baseRect.left;
      const curY = ev.clientY - baseRect.top;
      if (!dragged && Math.hypot(curX - startX, curY - startY) < 5) return;
      dragged = true;

      const x = Math.min(startX, curX);
      const y = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.abs(curY - startY);
      setMarquee({ x, y, w, h });

      const selLeft = Math.min(startClientX, ev.clientX);
      const selRight = Math.max(startClientX, ev.clientX);
      const selTop = Math.min(startClientY, ev.clientY);
      const selBottom = Math.max(startClientY, ev.clientY);

      const hit = new Set<string>();
      for (const track of tracksRef.current) {
        const laneEl = laneRefs.current.get(track.id);
        if (!laneEl) continue;
        const lr = laneEl.getBoundingClientRect();
        if (lr.bottom < selTop || lr.top > selBottom) continue;
        for (const clip of track.clips) {
          const clipLeft = lr.left + clip.start * pxPerSec;
          const clipRight = clipLeft + Math.max(26, clip.duration * pxPerSec);
          if (clipRight >= selLeft && clipLeft <= selRight) {
            hit.add(clip.id);
          }
        }
      }
      onSelectClips(hit);
    };

    const onUp = () => {
      if (!dragged) {
        onSelectClips(new Set());
      }
      setMarquee(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const findTrackUnderPointer = (clientY: number, requiredType: Track['type']): Track | null => {
    for (const t of tracksRef.current) {
      if (t.type !== requiredType) continue;
      const el = laneRefs.current.get(t.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) {
        return t;
      }
    }
    return null;
  };

  const assetDropTarget = (e: React.DragEvent) => {
    const scroller = scrollRef.current;
    const dragged = getDraggedAsset();
    if (!scroller || !dragged) return null;
    const x = e.clientX - scroller.getBoundingClientRect().left + scroller.scrollLeft - TRACK_HEADER_W;
    const track = findTrackUnderPointer(e.clientY, dragged.type);
    const wanted = applySnap(Math.max(0, x / pxPerSec), new Set(), e.altKey);
    const start = track ? resolveNonOverlappingStart(track.clips, wanted, dragged.duration) : wanted;
    if (start !== wanted) setSnapLine(null);
    return { trackId: track?.id, start, duration: dragged.duration };
  };

  const endAssetDrag = () => {
    setDropGhost(null);
    setSnapLine(null);
    setHoverTrackId(null);
  };

  const assetDropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(ASSET_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      const target = assetDropTarget(e);
      setDropGhost(target);
      setHoverTrackId(target?.trackId ?? null);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) endAssetDrag();
    },
    onDrop: (e: React.DragEvent) => {
      const assetId = e.dataTransfer.getData(ASSET_MIME);
      if (!assetId) return;
      e.preventDefault();
      e.stopPropagation();
      const target = assetDropTarget(e);
      endAssetDrag();
      if (target) onDropAsset(assetId, target.start, target.trackId);
    },
  };

  const startClipDrag = (
    e: React.PointerEvent,
    track: Track,
    clip: Clip,
    mode: 'move' | 'trim-left' | 'trim-right'
  ) => {
    e.stopPropagation();

    // Multi-select toggle with Ctrl/Cmd/Shift
    let activeSelection = new Set(selectedClipIds);
    if (mode === 'move' && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      if (activeSelection.has(clip.id)) activeSelection.delete(clip.id);
      else activeSelection.add(clip.id);
      onSelectClips(activeSelection);
      return;
    }

    if (!activeSelection.has(clip.id) || mode !== 'move') {
      activeSelection = new Set([clip.id]);
      onSelectClips(activeSelection);
    }

    const startClientX = e.clientX;
    const origStart = clip.start;
    const origDur = clip.duration;
    const origEnd = Number((origStart + origDur).toFixed(2));
    const origTrimStart = clip.trimStart ?? 0;
    let currentTrackId = track.id;
    let recorded = false;

    // Multi-clip batch drag snapshot
    const isMultiMove = mode === 'move' && activeSelection.size > 1;
    const batchOrigins = new Map<string, number>();
    let minOrigStart = Infinity;
    if (isMultiMove) {
      for (const t of tracksRef.current) {
        for (const c of t.clips) {
          if (activeSelection.has(c.id)) {
            batchOrigins.set(c.id, c.start);
            if (c.start < minOrigStart) minOrigStart = c.start;
          }
        }
      }
    }

    const otherClipsOnTrack = track.clips.filter((c) => c.id !== clip.id);
    const leftLimit = otherClipsOnTrack.reduce((maxEnd, c) => {
      const cEnd = Number((c.start + c.duration).toFixed(2));
      return cEnd <= origStart + 0.02 ? Math.max(maxEnd, cEnd) : maxEnd;
    }, 0);
    const rightLimit = otherClipsOnTrack.reduce((minStart, c) => {
      return c.start >= origEnd - 0.02 ? Math.min(minStart, c.start) : minStart;
    }, Infinity);

    const clipAsset = clip.assetId ? project.assets[clip.assetId] : undefined;
    const clipSpeed = clip.speed ?? 1;
    const hasMediaTrim = clip.assetId !== undefined && clipAsset?.type !== 'image';
    const isMediaWithDur =
      (clipAsset?.type === 'video' || clipAsset?.type === 'audio') &&
      typeof clipAsset.duration === 'number' &&
      clipAsset.duration > 0;
    const maxMediaDur = isMediaWithDur
      ? Math.max(0.2, (clipAsset!.duration! - origTrimStart) / clipSpeed)
      : Infinity;

    const startClientY = e.clientY;

    const onMove = (ev: PointerEvent) => {
      if (
        !recorded &&
        Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      const dxSec = (ev.clientX - startClientX) / pxPerSec;
      const shouldRecord = !recorded;
      recorded = true;

      if (isMultiMove) {
        const clampedDx = Math.max(-minOrigStart, dxSec);
        const snappedLead = applySnap(Math.max(0, origStart + clampedDx), activeSelection, ev.altKey);
        const effectiveDx = Math.max(-minOrigStart, snappedLead - origStart);
        const updates: Record<string, number> = {};
        for (const [id, s] of batchOrigins.entries()) {
          updates[id] = Math.max(0, Number((s + effectiveDx).toFixed(2)));
        }
        onBatchMoveClips(updates, { recordHistory: shouldRecord });
        return;
      }

      const excludeSingle = new Set([clip.id]);

      if (mode === 'move') {
        const snappedStart = applySnap(Math.max(0, origStart + dxSec), excludeSingle, ev.altKey);
        const liveCurrentTrack =
          tracksRef.current.find((t) => t.id === currentTrackId) || track;
        const hoveredTrack = findTrackUnderPointer(ev.clientY, track.type) || liveCurrentTrack;
        setHoverTrackId(hoveredTrack.id !== currentTrackId ? hoveredTrack.id : null);

        const safeStart = resolveNonOverlappingStart(
          hoveredTrack.clips.filter((c) => c.id !== clip.id),
          snappedStart,
          origDur
        );

        if (hoveredTrack.id !== currentTrackId) {
          currentTrackId = hoveredTrack.id;
          onMoveClipToTrack(clip.id, hoveredTrack.id, safeStart, { recordHistory: shouldRecord });
        } else {
          onUpdateClip(clip.id, (c) => ({ ...c, start: safeStart }), {
            recordHistory: shouldRecord,
          });
        }
      } else if (mode === 'trim-left') {
        const minAllowedStart = hasMediaTrim
          ? Math.max(leftLimit, Number((origStart - origTrimStart / clipSpeed).toFixed(2)))
          : leftLimit;
        const maxAllowedStart = Number((origEnd - 0.2).toFixed(2));
        const rawStart = Math.max(minAllowedStart, Math.min(maxAllowedStart, origStart + dxSec));
        const snappedStart = Math.max(
          minAllowedStart,
          Math.min(maxAllowedStart, applySnap(rawStart, excludeSingle, ev.altKey))
        );
        const actualDx = snappedStart - origStart;
        const nextDur = Math.max(0.2, Number((origDur - actualDx).toFixed(2)));
        const nextTrim = hasMediaTrim
          ? Math.max(0, Number((origTrimStart + actualDx * clipSpeed).toFixed(2)))
          : origTrimStart;
        onUpdateClip(
          clip.id,
          // 从拖动前的关键帧算起，来回拖不会累积误差
          (c) => shiftKeyframes({ ...c, start: snappedStart, duration: nextDur, trimStart: nextTrim, keyframes: clip.keyframes }, actualDx),
          { recordHistory: shouldRecord }
        );
      } else if (mode === 'trim-right') {
        const minAllowedEnd = Number((origStart + 0.2).toFixed(2));
        const maxAllowedEnd = Math.max(
          minAllowedEnd,
          Math.min(rightLimit, Number((origStart + maxMediaDur).toFixed(2)))
        );
        const rawEnd = Math.max(minAllowedEnd, Math.min(maxAllowedEnd, origEnd + dxSec));
        const snappedEnd = Math.max(
          minAllowedEnd,
          Math.min(maxAllowedEnd, applySnap(rawEnd, excludeSingle, ev.altKey))
        );
        const nextDur = Math.max(0.2, Number((snappedEnd - origStart).toFixed(2)));
        onUpdateClip(clip.id, (c) => ({ ...c, duration: nextDur }), {
          recordHistory: shouldRecord,
        });
      }
    };

    const onUp = () => {
      setSnapLine(null);
      setHoverTrackId(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Rolling Edit: slide the shared seam between two butt-joined clips simultaneously!
  const startRollSeam = (e: React.PointerEvent, leftClip: Clip, rightClip: Clip) => {
    e.stopPropagation();
    const startClientX = e.clientX;
    const origSeam = rightClip.start;
    const leftAsset = leftClip.assetId ? project.assets[leftClip.assetId] : undefined;
    const rightAsset = rightClip.assetId ? project.assets[rightClip.assetId] : undefined;
    const leftSpeed = leftClip.speed ?? 1;
    const rightSpeed = rightClip.speed ?? 1;
    const rightTrimAvail =
      rightClip.assetId !== undefined && rightAsset?.type !== 'image'
        ? (rightClip.trimStart ?? 0) / rightSpeed
        : Infinity;
    const minSeam = Math.max(
      leftClip.start + 0.2,
      Number((origSeam - rightTrimAvail).toFixed(2))
    );
    const leftAssetMaxEnd =
      (leftAsset?.type === 'video' || leftAsset?.type === 'audio') &&
      typeof leftAsset.duration === 'number' &&
      leftAsset.duration > 0
        ? Math.max(
            origSeam,
            leftClip.start + (leftAsset.duration - (leftClip.trimStart ?? 0)) / leftSpeed
          )
        : Infinity;
    const maxSeam = Math.max(
      minSeam,
      Math.min(
        Number((rightClip.start + rightClip.duration - 0.2).toFixed(2)),
        Number(leftAssetMaxEnd.toFixed(2))
      )
    );
    const excludeBoth = new Set([leftClip.id, rightClip.id]);
    let recorded = false;

    const onMove = (ev: PointerEvent) => {
      if (!recorded && Math.abs(ev.clientX - startClientX) < DRAG_THRESHOLD_PX) return;
      const dxSec = (ev.clientX - startClientX) / pxPerSec;
      const rawSeam = Math.max(minSeam, Math.min(maxSeam, origSeam + dxSec));
      const snappedSeam = Math.max(
        minSeam,
        Math.min(maxSeam, applySnap(rawSeam, excludeBoth, ev.altKey))
      );
      const shouldRecord = !recorded;
      recorded = true;
      onRollSeam(leftClip.id, rightClip.id, Number(snappedSeam.toFixed(2)), {
        recordHistory: shouldRecord,
      });
    };

    const onUp = () => {
      setSnapLine(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const tickStep =
    pxPerSec >= 120 ? 0.5 : pxPerSec >= 55 ? 1 : pxPerSec >= 25 ? 2 : pxPerSec >= 12 ? 5 : 10;
  const ticks: number[] = [];
  for (let t = 0; t <= timelineSeconds; t = Number((t + tickStep).toFixed(2))) {
    ticks.push(t);
  }

  const getTrackAccent = (type: Track['type']) => {
    if (type === 'video') return { bar: 'bg-blue-600', icon: Film, iconColor: 'text-blue-600' };
    if (type === 'text') return { bar: 'bg-amber-500', icon: Type, iconColor: 'text-amber-600' };
    return { bar: 'bg-emerald-500', icon: Music, iconColor: 'text-emerald-600' };
  };

  const rowHeightClass = compact ? 'h-9' : 'h-14';

  const soloId = selectedClipIds.size === 1 ? [...selectedClipIds][0] : null;
  const soloTrack = soloId ? project.tracks.find((t) => t.clips.some((c) => c.id === soloId)) : undefined;
  const soloClip = soloTrack?.clips.find((c) => c.id === soloId);

  return (
    <section
      style={{ height: panelHeight }}
      className="shrink-0 bg-white border-t border-gray-200/90 flex flex-col select-none relative"
    >
      {/* Vertical Resize Splitter */}
      <div
        onPointerDown={startResizeTimeline}
        className="group absolute -top-1.5 left-0 right-0 h-3 cursor-ns-resize z-40 flex items-center justify-center"
        title="上下拖动调节时间轴高度"
      >
        <div className="w-12 h-1 rounded-full bg-gray-300/0 group-hover:bg-blue-500/70 transition-colors" />
      </div>

      {/* Zen Minimalist Timeline Sub-toolbar */}
      <div className="h-10 shrink-0 px-3 border-b border-gray-100 flex items-center justify-between text-xs text-gray-700">
        <div className="flex items-center gap-1">
          <SplitClipButton
            clock={clock}
            orderedTracks={orderedTracks}
            selectedClipIds={selectedClipIds}
            onSplitClip={onSplitClip}
          />

          <button
            onClick={onAddSubtitle}
            aria-label="添加文字"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg hover:bg-gray-100 text-xs font-medium text-gray-700 hover:text-gray-900 transition-colors cursor-pointer"
            title="在播放头处加一条文字"
          >
            <Type className="w-3.5 h-3.5 text-amber-600" />
            <span>文字</span>
          </button>

          {/* Add Track Mini Menu */}
          <div className="relative">
            <button
              onClick={() => setAddTrackMenuOpen((o) => !o)}
              aria-label="新建轨道"
              aria-expanded={addTrackMenuOpen}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg hover:bg-gray-100 text-xs font-medium text-gray-700 hover:text-gray-900 transition-colors cursor-pointer"
              title="新建轨道（视频 / 字幕 / 音频）"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>轨道</span>
            </button>
            {addTrackMenuOpen && (
              <div
                className="absolute left-0 bottom-9 z-50 w-36 bg-white rounded-xl border border-gray-200 shadow-lg py-1 text-xs"
                onMouseLeave={() => setAddTrackMenuOpen(false)}
              >
                <button
                  onClick={() => {
                    onAddTrack('video');
                    setAddTrackMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-gray-50 flex items-center gap-2 text-gray-800 cursor-pointer"
                >
                  <Film className="w-3.5 h-3.5 text-blue-600" />
                  <span>视频轨</span>
                </button>
                <button
                  onClick={() => {
                    onAddTrack('text');
                    setAddTrackMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-gray-50 flex items-center gap-2 text-gray-800 cursor-pointer"
                >
                  <Type className="w-3.5 h-3.5 text-amber-600" />
                  <span>字幕轨</span>
                </button>
                <button
                  onClick={() => {
                    onAddTrack('audio');
                    setAddTrackMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-gray-50 flex items-center gap-2 text-gray-800 cursor-pointer"
                >
                  <Music className="w-3.5 h-3.5 text-emerald-600" />
                  <span>音频轨</span>
                </button>
              </div>
            )}
          </div>

          <KeyframeToolButton
            clip={soloClip}
            isAudio={soloTrack?.type === 'audio'}
            clock={clock}
            fps={project.meta.fps}
            onSeek={onSeek}
            onUpdateClip={onUpdateClip}
          />

          {selectedClipIds.size > 1 && (
            <span className="ml-1 px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-medium">
              已选 {selectedClipIds.size} 个片段
            </span>
          )}
        </div>

        {/* Right Minimalist View Controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setCompact((c) => !c)}
            aria-label={compact ? '切换为标准轨道高度' : '切换为紧凑轨道高度'}
            aria-pressed={compact}
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
              compact
                ? 'bg-gray-900 text-white'
                : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
            title={compact ? '切换为标准轨道高度' : '切换为紧凑轨道高度'}
          >
            <Rows3 className="w-4 h-4" />
          </button>

          <button
            onClick={fitToView}
            aria-label="一键缩放适配全长"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:bg-gray-100 hover:text-gray-900 transition-colors cursor-pointer"
            title="一键缩放适配全长"
          >
            <Maximize2 className="w-4 h-4" />
          </button>

          <div className="h-4 w-px bg-gray-200 mx-1" />

          <button
            onClick={() => zoomTo((z) => z * 0.75, 'playhead')}
            aria-label="缩小时间轴"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-gray-100 text-gray-600 hover:text-gray-900 cursor-pointer"
            title="缩小时间轴"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <input
            type="range"
            min={8}
            max={240}
            aria-label="时间轴缩放滑块"
            value={pxPerSec}
            onChange={(e) => zoomTo(() => Number(e.target.value), 'playhead')}
            className="w-20 accent-gray-800 h-1.5 cursor-pointer"
          />
          <button
            onClick={() => zoomTo((z) => z * 1.3, 'playhead')}
            aria-label="放大时间轴"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-gray-100 text-gray-600 hover:text-gray-900 cursor-pointer"
            title="放大时间轴"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Tracks Area */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto relative"
        {...assetDropProps}
      >
        <div
          ref={tracksContainerRef}
          className="relative min-h-full flex flex-col"
          style={{ width: TRACK_HEADER_W + timelineWidth + 40 }}
          onPointerMove={(e) => {
            const scroller = scrollRef.current;
            if (!scroller) return;
            const rect = scroller.getBoundingClientRect();
            const x = e.clientX - rect.left + scroller.scrollLeft - TRACK_HEADER_W;
            if (x >= 0 && x <= timelineWidth) {
              setHoverTime(Math.max(0, Math.min(timelineSeconds, x / pxPerSec)));
            } else {
              setHoverTime(null);
            }
          }}
          onPointerLeave={() => setHoverTime(null)}
        >
          {/* Generous 36px Scrub Ruler Row (Section badges on top, clean second ticks & beat dots below) */}
          <div className="sticky top-0 z-30 h-9 shrink-0 flex bg-[#F8FAFC] border-b border-gray-200">
            <div
              className="sticky left-0 z-40 shrink-0 bg-[#F8FAFC] border-r border-b -mb-px border-gray-200 px-2.5 flex items-center text-xs font-medium text-gray-600"
              style={{ width: TRACK_HEADER_W }}
            >
              <span className="font-mono-num text-xs text-gray-600">
                {orderedTracks.length} 条轨道
              </span>
            </div>
            <div
              className="relative flex-1 cursor-ew-resize overflow-hidden"
              onPointerDown={handleRulerPointerDown}
              title="点按或左右拖动移动播放头（轨道空白处也可直接拖）"
            >
              {ticks.map((t) => {
                const isMajor = tickStep < 1 ? Math.abs(t - Math.round(t)) < 0.01 : true;
                return (
                  <div
                    key={t}
                    className="absolute top-0 bottom-0 flex flex-col justify-end pointer-events-none"
                    style={{ left: t * pxPerSec }}
                  >
                    {isMajor && (
                      <span className="text-xs font-mono-num text-gray-600 pl-1 pb-0.5">
                        {t}s
                      </span>
                    )}
                    <div
                      className={`w-px ${isMajor ? 'h-2.5 bg-gray-400/85' : 'h-1.5 bg-gray-300'}`}
                    />
                  </div>
                );
              })}

              {liveMarkers.map((m, idx) => {
                const isSection = m.kind === 'section';
                const isStrong = isSection || m.kind === 'downbeat' || m.kind === 'hit';
                const isSubBeat = m.kind === 'beat';
                if (isSubBeat && pxPerSec < 50) return null;
                return (
                  <div
                    key={`${m.time}-${idx}`}
                    style={{ left: m.time * pxPerSec }}
                    className="pointer-events-none absolute top-0 bottom-0 flex flex-col justify-end items-start"
                    title={m.label ? `${m.label} @ ${m.time.toFixed(2)}s` : `${m.time.toFixed(2)}s`}
                  >
                    {isSection && m.label && pxPerSec >= 34 && (
                      <span className="absolute top-0.5 left-1 px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-300/80 text-xs font-medium text-emerald-800 whitespace-nowrap leading-tight">
                        {m.label.replace(/\s*\(\d+\.\d+\)$/, '')}
                      </span>
                    )}
                    <div
                      className={`-translate-x-1/2 flex flex-col items-center ${
                        isStrong ? '' : 'opacity-50'
                      }`}
                    >
                      {isStrong && (
                        <div
                          className={`rounded-full mb-0.5 ${
                            isSection
                              ? 'w-1.5 h-1.5 bg-emerald-600'
                              : 'w-1 h-1 bg-emerald-500'
                          }`}
                        />
                      )}
                      <div
                        className={`w-px ${
                          isSection
                            ? 'h-2.5 bg-emerald-600'
                            : isStrong
                              ? 'h-2 bg-emerald-500/80'
                              : 'h-1.5 bg-emerald-400/60'
                        }`}
                      />
                    </div>
                  </div>
                );
              })}

              {annotationClusters.map((cluster) => {
                const isMulti = cluster.notes.length > 1;
                const first = cluster.notes[0];
                const isOpen = openClusterKey === cluster.key;
                const badgeCls = cluster.hasUnresolved
                  ? 'bg-blue-600 text-white border border-blue-700/40'
                  : 'bg-white text-emerald-700 border border-emerald-500';
                return (
                  <div
                    key={cluster.key}
                    style={{ left: cluster.time * pxPerSec }}
                    className="absolute top-1.5 -translate-x-1/2 z-20"
                  >
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isMulti) {
                          setOpenClusterKey((prev) => (prev === cluster.key ? null : cluster.key));
                          onSeek(first.time);
                        } else {
                          setOpenClusterKey(null);
                          onSeek(first.time);
                          onSelectAnnotation(first);
                        }
                      }}
                      aria-label={
                        isMulti
                          ? `查看 ${cluster.time.toFixed(2)}秒附近的 ${cluster.notes.length} 条批注`
                          : `跳转到${first.resolved ? '已解决' : '未解决'}批注 ${first.time.toFixed(2)}秒`
                      }
                      className={`h-5 ${
                        isMulti ? 'min-w-6 px-1.5' : 'w-5'
                      } rounded-full shadow-sm ring-2 ring-white flex items-center justify-center gap-0.5 text-xs font-mono-num font-semibold transition-transform hover:scale-110 cursor-pointer ${badgeCls}`}
                      title={
                        isMulti
                          ? `${cluster.notes.length} 条批注（点击展开选择）`
                          : `${first.resolved ? '[已解决] ' : '[待处理] '}@${first.time.toFixed(2)}s: ${first.text}`
                      }
                    >
                      {isMulti ? (
                        <span>{cluster.notes.length}</span>
                      ) : cluster.hasUnresolved ? (
                        <MessageSquare className="w-3 h-3" />
                      ) : (
                        <Check className="w-3 h-3 stroke-[2.5]" />
                      )}
                    </button>

                    {isMulti && isOpen && (
                      <div
                        onPointerDown={(e) => e.stopPropagation()}
                        onMouseLeave={() => setOpenClusterKey(null)}
                        className="absolute left-1/2 -translate-x-1/2 top-6 z-50 w-64 bg-white rounded-xl border border-gray-200 shadow-lg p-1.5 space-y-1"
                      >
                        {cluster.notes.map((n) => (
                          <button
                            key={n.id}
                            onClick={() => {
                              setOpenClusterKey(null);
                              onSeek(n.time);
                              onSelectAnnotation(n);
                            }}
                            className="w-full px-2 py-1.5 rounded-lg hover:bg-gray-50 text-left flex items-start gap-2 cursor-pointer"
                          >
                            <span
                              className={`mt-0.5 w-4 h-4 rounded-full shrink-0 flex items-center justify-center ${
                                n.resolved
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-400'
                                  : 'bg-blue-600 text-white'
                              }`}
                            >
                              {n.resolved ? (
                                <Check className="w-2.5 h-2.5 stroke-[2.5]" />
                              ) : (
                                <MessageSquare className="w-2.5 h-2.5" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-mono-num font-medium text-gray-900">
                                @{n.time.toFixed(2)}s{' '}
                                <span className={n.resolved ? 'text-emerald-700' : 'text-blue-700'}>
                                  {n.resolved ? '已解决' : '待处理'}
                                </span>
                              </div>
                              <div className="text-xs text-gray-600 truncate">{n.text}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div
              ref={playheadHandleRef}
              onPointerDown={startPlayheadScrub}
              className="group/ph absolute top-0 bottom-0 z-35 cursor-grab active:cursor-grabbing"
              style={{ left: playheadLeft(clock.getTime(), pxPerSec), width: 14 }}
              title="左右拖动播放头"
            >
              <div className="mx-auto w-3.5 h-3.5 bg-[#EF4444] rounded-b-md shadow-sm ring-2 ring-white/90 group-hover/ph:scale-115 transition-transform" />
              <div className="absolute left-[7px] top-3 -bottom-px w-[1.5px] bg-[#EF4444]" />
            </div>
          </div>

          {/* Tracks (Video -> Text -> Audio) */}
          <div>
            {orderedTracks.map((track, idx) => {
              const accent = getTrackAccent(track.type);
              const Icon = accent.icon;
              const isDropHighlight = hoverTrackId === track.id;
              const prevTrack = idx > 0 ? orderedTracks[idx - 1] : null;
              const isNewGroup = prevTrack && prevTrack.type !== track.type;

              return (
                <div
                  key={track.id}
                  className={`${rowHeightClass} flex items-stretch relative group/track border-b border-gray-100 ${
                    isNewGroup ? 'border-t border-t-gray-200/90' : ''
                  }`}
                >
                  {/* Sticky Track Header — 264px wide; hover buttons never squeeze or cover common track names */}
                  <div
                    className={`sticky left-0 z-30 shrink-0 bg-white border-r border-r-gray-200 border-b border-b-gray-100 -mb-px px-2.5 flex items-center justify-between gap-1.5 ${
                      isNewGroup ? 'border-t border-t-gray-200/90 -mt-px' : ''
                    }`}
                    style={{ width: TRACK_HEADER_W }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <Icon className={`w-3.5 h-3.5 shrink-0 ${accent.iconColor}`} />
                      <span className="text-xs font-medium text-gray-900 truncate" title={track.name}>
                        {track.name}
                      </span>
                    </div>
                    <div className="flex items-center justify-end gap-0.5 shrink-0">
                      {track.clips.length === 0 && (
                        <button
                          onClick={() => onDeleteTrack(track.id)}
                          aria-label={`删除空轨道 ${track.name}`}
                          className="w-6 h-6 rounded-md items-center justify-center hover:bg-red-50 text-gray-500 hover:text-red-600 hidden group-hover/track:inline-flex focus-visible:inline-flex transition-colors cursor-pointer"
                          title="删除空轨道"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {track.type !== 'audio' && (
                        <button
                          onClick={() => onToggleTrackFlag(track.id, 'hidden')}
                          aria-label={track.hidden ? `显示轨道 ${track.name}` : `隐藏轨道 ${track.name}`}
                          aria-pressed={Boolean(track.hidden)}
                          className={`w-6 h-6 rounded-md items-center justify-center hover:bg-gray-100 transition-colors cursor-pointer ${
                            track.hidden
                              ? 'inline-flex text-amber-700 bg-amber-50'
                              : 'hidden group-hover/track:inline-flex focus-visible:inline-flex text-gray-600 hover:text-gray-900'
                          }`}
                          title={track.hidden ? '显示轨道' : '隐藏轨道'}
                        >
                          {track.hidden ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      {track.type !== 'text' && (
                        <>
                          <button
                            onClick={() => onToggleTrackSolo(track.id)}
                            aria-label={soloTrackIds.has(track.id) ? `取消独奏 ${track.name}` : `独奏 ${track.name}`}
                            aria-pressed={soloTrackIds.has(track.id)}
                            className={`w-6 h-6 rounded-md text-xs font-bold items-center justify-center transition-colors cursor-pointer ${
                              soloTrackIds.has(track.id)
                                ? 'inline-flex bg-amber-600 text-white shadow-2xs'
                                : 'hidden group-hover/track:inline-flex focus-visible:inline-flex text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                            }`}
                            title={soloTrackIds.has(track.id) ? '取消独奏' : '独奏此轨声音'}
                          >
                            S
                          </button>
                          <button
                            onClick={() => onToggleTrackFlag(track.id, 'muted')}
                            aria-label={track.muted ? `取消静音 ${track.name}` : `静音 ${track.name}`}
                            aria-pressed={Boolean(track.muted)}
                            className={`w-6 h-6 rounded-md items-center justify-center hover:bg-gray-100 transition-colors cursor-pointer ${
                              track.muted
                                ? 'inline-flex text-red-600 bg-red-50'
                                : 'hidden group-hover/track:inline-flex focus-visible:inline-flex text-gray-600 hover:text-gray-900'
                            }`}
                            title={track.muted ? '取消静音' : '静音'}
                          >
                            {track.muted ? (
                              <VolumeX className="w-3.5 h-3.5" />
                            ) : (
                              <Volume2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Clips Lane */}
                  <div
                    ref={(el) => {
                      if (el) laneRefs.current.set(track.id, el);
                      else laneRefs.current.delete(track.id);
                    }}
                    className={`relative flex-1 overflow-hidden z-0 transition-colors ${
                      isDropHighlight ? 'bg-blue-50/70' : 'bg-[#FCFCFD]'
                    } ${
                      track.hidden ||
                      (track.type === 'audio' && soloTrackIds.size > 0 && !soloTrackIds.has(track.id))
                        ? 'opacity-40'
                        : ''
                    }`}
                    onPointerDown={handleLaneMarqueeDown}
                  >
                    {track.clips.map((clip) => {
                      const left = clip.start * pxPerSec;
                      const width = Math.max(26, clip.duration * pxPerSec);
                      const isSelected = selectedClipIds.has(clip.id);
                      const isAiChanged = changedClipIds.has(clip.id);
                      const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
                      const sceneState = asset?.scene ? sceneSnapshot.states[clip.assetId!] : undefined;
                      const sceneRev = asset?.scene ? (sceneSnapshot.revs[clip.assetId!] ?? 0) : 0;

                      return (
                        <div
                          key={clip.id}
                          onPointerDown={(e) => startClipDrag(e, track, clip, 'move')}
                          style={{ left, width }}
                          className={`group absolute ${compact ? 'top-1 bottom-1' : 'top-2 bottom-2'} rounded-lg bg-white border transition-shadow cursor-grab active:cursor-grabbing overflow-hidden ${
                            isSelected
                              ? 'border-blue-500 ring-2 ring-blue-500/25 shadow-sm z-10'
                              : 'border-gray-200/95 hover:border-gray-300 shadow-[0_1px_2px_rgba(0,0,0,0.03)] z-0'
                          } ${isAiChanged ? 'animate-ai-pulse border-blue-500' : ''}`}
                        >
                          {/* Video / Image Filmstrip Thumbnails */}
                          {track.type === 'video' && asset?.src && !compact && (
                            <VideoFilmstrip
                              src={asset.src}
                              version={(mediaVersions[asset.src] || 0) + sceneRev}
                              assetType={asset.type}
                              trimStart={clip.trimStart ?? 0}
                              duration={clip.duration}
                              assetDuration={asset.duration}
                              width={width}
                            />
                          )}

                          {/* Subtle Left Color Bar */}
                          <div className={`absolute left-0 top-0 bottom-0 w-1 z-10 ${accent.bar}`} />

                          {asset?.scene && isSceneBusy(sceneState) && (
                            <div
                              role="progressbar"
                              aria-label="代码镜头渲染进度"
                              aria-valuenow={Math.round(sceneState!.percent)}
                              className="absolute left-0 right-0 bottom-0 h-[3px] bg-blue-100 z-20 pointer-events-none"
                            >
                              <div
                                className={`h-full bg-blue-600 transition-[width] duration-300 ${
                                  sceneState!.status === 'queued' ? 'animate-pulse' : ''
                                }`}
                                style={{ width: `${Math.max(4, sceneState!.percent)}%` }}
                              />
                            </div>
                          )}

                          {/* Left Trim Handle */}
                          <div
                            onPointerDown={(e) => startClipDrag(e, track, clip, 'trim-left')}
                            className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-blue-500/20 z-20"
                            title="拖拽裁切入点"
                          />

                          {/* Clip Label */}
                          <div
                            className={`px-2.5 ${compact ? 'py-0.5' : 'py-1'} flex items-center justify-between gap-1.5 pointer-events-none relative z-10 ${
                              track.type === 'video' && !compact
                                ? 'bg-gradient-to-b from-white/90 via-white/75 to-transparent'
                                : ''
                            }`}
                          >
                            <span className="text-xs font-medium text-gray-900 truncate flex items-center gap-1.5">
                              {(Boolean(clip.ffmpegFilter?.trim()) ||
                                Math.abs((clip.speed ?? 1) - 1) > 0.005 ||
                                Boolean(clip.motion?.from || clip.motion?.to)) && (
                                <span className="px-1.5 py-0 rounded bg-blue-600 text-white text-xs font-mono-num font-semibold shrink-0 leading-4">
                                  FX
                                </span>
                              )}
                              {clip.transitionIn && clip.transitionIn.type !== 'none' && (
                                <span
                                  className="px-1.5 py-0 rounded bg-gray-900 text-white text-xs font-medium shrink-0 leading-4"
                                  title={`入场转场：${clip.transitionIn.type} (${clip.transitionIn.duration}s)`}
                                >
                                  {clip.transitionIn.type === 'flash'
                                    ? '白闪'
                                    : clip.transitionIn.type === 'fadeblack'
                                      ? '黑场'
                                      : '叠化'}
                                </span>
                              )}
                              {asset?.scene && (
                                <span
                                  className={`inline-flex shrink-0 ${
                                    sceneState?.status === 'error' ? 'text-red-600' : 'text-blue-700'
                                  }`}
                                  title={
                                    sceneState?.status === 'error'
                                      ? '代码镜头渲染出错，选中查看原因'
                                      : '代码镜头（HTML 渲染）'
                                  }
                                >
                                  <Code2 className="w-3 h-3" />
                                </span>
                              )}
                              <span className="truncate">{clip.name || clip.text || clip.id}</span>
                            </span>
                            <span className="text-xs font-mono-num text-gray-600 shrink-0">
                              {clip.duration.toFixed(1)}s
                            </span>
                          </div>

                          {/* Subtitle preview: show what the caption actually says under its name */}
                          {track.type === 'text' &&
                            !compact &&
                            clip.name &&
                            clip.text &&
                            clip.text.trim() !== clip.name.trim() &&
                            width > 90 && (
                              <div
                                className="px-2.5 -mt-1 text-[11px] leading-4 text-gray-500 truncate pointer-events-none relative z-10"
                                title={clip.text}
                              >
                                {clip.text}
                              </div>
                            )}

                          {/* Crisp Real Audio SVG Waveform */}
                          {track.type === 'audio' && asset?.src && (
                            <RealWaveform
                              src={asset.src}
                              version={mediaVersions[asset.src] || 0}
                              trimStart={clip.trimStart ?? 0}
                              duration={clip.duration}
                              assetDuration={asset.duration}
                              width={width}
                              compact={compact}
                            />
                          )}

                          <KeyframeMarks
                            clip={clip}
                            fps={project.meta.fps}
                            pxPerSec={pxPerSec}
                            width={width}
                            selected={isSelected}
                            clock={clock}
                            onSelect={() => onSelectClips(new Set([clip.id]))}
                            onSeek={onSeek}
                            onUpdateClip={onUpdateClip}
                          />

                          {/* Right Trim Handle */}
                          <div
                            onPointerDown={(e) => startClipDrag(e, track, clip, 'trim-right')}
                            className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-blue-500/20 z-20"
                            title="拖拽裁切出点"
                          />
                        </div>
                      );
                    })}

                    {dropGhost?.trackId === track.id && (
                      <div
                        className="absolute top-1 bottom-1 rounded-lg border-2 border-dashed border-blue-500 bg-blue-500/12 z-20 pointer-events-none"
                        style={{ left: dropGhost.start * pxPerSec, width: Math.max(26, dropGhost.duration * pxPerSec) }}
                      />
                    )}

                    {/* Rolling Edit Seam Handles between butt-joined adjacent clips */}
                    {(() => {
                      const sorted = [...track.clips].sort((a, b) => a.start - b.start);
                      const seams: Array<{ left: Clip; right: Clip }> = [];
                      for (let i = 0; i < sorted.length - 1; i++) {
                        const a = sorted[i];
                        const b = sorted[i + 1];
                        if (Math.abs(a.start + a.duration - b.start) <= 0.035) {
                          seams.push({ left: a, right: b });
                        }
                      }
                      return seams.map(({ left, right }) => (
                        <div
                          key={`seam-${left.id}-${right.id}`}
                          onPointerDown={(e) => startRollSeam(e, left, right)}
                          style={{ left: right.start * pxPerSec }}
                          className="group/seam absolute top-1 bottom-1 w-3 -translate-x-1/2 z-25 cursor-col-resize flex items-center justify-center"
                          title="按住左右拖动：同步调整相邻切点（滚动编辑）"
                        >
                          <div className="w-[3px] h-5 rounded-full bg-blue-600/0 group-hover/seam:bg-blue-600 transition-colors shadow-xs" />
                        </div>
                      ));
                    })()}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 轨道下方的空白处也要挡住滚到左侧的播放头 */}
          <div className="flex-1 flex">
            <div className="sticky left-0 z-30 bg-white" style={{ width: TRACK_HEADER_W }} />
          </div>

          {/* Marquee Selection Box */}
          {marquee && (
            <div
              className="pointer-events-none absolute border border-blue-500 bg-blue-500/12 rounded-sm z-25"
              style={{
                left: marquee.x,
                top: marquee.y,
                width: marquee.w,
                height: marquee.h,
              }}
            />
          )}

          {/* Magnetic Snap Guide Line (Emerald for JsonSound Beat Snap, Blue for Clip Edge Snap) */}
          {snapLine !== null && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 z-25"
              style={{ left: TRACK_HEADER_W + snapLine.time * pxPerSec }}
            >
              {snapLine.kind === 'beat' && (
                <div className="px-2 py-0.5 -translate-x-1/2 rounded bg-emerald-700 text-white text-xs font-medium whitespace-nowrap shadow-xs">
                  ♩ {snapLine.label || `${snapLine.time.toFixed(2)}s`}
                </div>
              )}
              <div
                className={`w-px h-full ${
                  snapLine.kind === 'beat' ? 'bg-emerald-500' : 'bg-blue-500'
                }`}
              />
            </div>
          )}

          {/* Subtle Hover Ghost Scrub Hairline + Timecode Preview */}
          {hoverTime !== null && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 z-15"
              style={{ left: TRACK_HEADER_W + hoverTime * pxPerSec }}
            >
              <div className="px-2 py-0.5 -translate-x-1/2 rounded bg-gray-900 text-white text-xs font-mono-num shadow-xs">
                {hoverTime.toFixed(2)}s
              </div>
              <div className="w-px -translate-x-1/2 bg-gray-400/50 h-full" />
            </div>
          )}

          {/* 播放头红线：层级低于固定的轨道名称栏（z-30），横向滚过去时被它盖住 */}
          <div
            ref={playheadRef}
            onPointerDown={startPlayheadScrub}
            className="group/ph absolute top-0 bottom-0 z-25 cursor-grab active:cursor-grabbing"
            style={{ left: playheadLeft(clock.getTime(), pxPerSec), width: 14 }}
            title="按住红线任意位置左右拖动播放头"
          >
            <div className="ml-[7px] w-[1.5px] group-hover/ph:w-[2.5px] bg-[#EF4444] h-full transition-all" />
          </div>
        </div>
      </div>
    </section>
  );
}
