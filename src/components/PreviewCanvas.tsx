import { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Pause, Play } from 'lucide-react';
import type { Annotation, Clip, ProjectData, Track } from '../types.ts';

interface PreviewCanvasProps {
  project: ProjectData;
  mediaVersions: Record<string, number>;
  soloTrackIds: Set<string>;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  playbackRate: number;
  selectedClipId: string | null;
  pinMode: boolean;
  onTogglePinMode: () => void;
  onAddSpatialAnnotation: (payload: { x: number; y: number; text: string }) => void;
  onSelectAnnotationPin: (note: Annotation) => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSelectClip: (clipId: string | null) => void;
  onUpdateClip: (clipId: string, updater: (clip: Clip) => Clip, options?: { recordHistory?: boolean }) => void;
}

function easeProgress(p: number, easing: 'linear' | 'easeInOut' = 'easeInOut'): number {
  const clamped = Math.max(0, Math.min(1, p));
  if (easing === 'linear') return clamped;
  return clamped * clamped * (3 - 2 * clamped);
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

export function PreviewCanvas({
  project,
  mediaVersions,
  soloTrackIds,
  currentTime,
  totalDuration,
  isPlaying,
  playbackRate,
  selectedClipId,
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
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [snapGuide, setSnapGuide] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const [draftPin, setDraftPin] = useState<{ x: number; y: number; text: string } | null>(null);
  const [scrubHoverSec, setScrubHoverSec] = useState<number | null>(null);
  const scrubTrackRef = useRef<HTMLDivElement>(null);

  const handlePreviewScrubDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrubTrackRef.current;
    if (!el || totalDuration <= 0) return;
    e.preventDefault();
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

  const mediaRefs = useRef<Map<string, HTMLMediaElement>>(new Map());
  const [readyVideos, setReadyVideos] = useState<Set<string>>(() => new Set());
  const [proxyMap, setProxyMap] = useState<Record<string, string>>({});
  const [inflightKeys, setInflightKeys] = useState<Set<string>>(new Set());
  const [proxyError, setProxyError] = useState<string | null>(null);
  const proxyCacheRef = useRef<Map<string, string>>(new Map());
  const proxyInflightRef = useRef<Set<string>>(new Set());

  // Fit 16:9 (or custom aspect ratio) stage cleanly inside available center workspace
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const padX = 48;
      const padY = 40;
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

  // Gather all media clips (video + image + audio), swapping in FFmpeg proxy when ffmpegFilter or speed !== 1
  const mediaClips = useMemo(() => {
    const list: Array<{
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
    }> = [];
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
        const mediaVer = mediaVersions[asset.src] || 0;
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
  }, [project, mediaVersions, proxyMap]);

  // Identify outgoing clips that must stay visible underneath an active incoming dissolve transition
  const dissolveUnderlayIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of mediaClips) {
      if (item.track.type !== 'video' || item.track.hidden) continue;
      const { clip, prevButtClipId } = item;
      if (!prevButtClipId) continue;
      const tr = clip.transitionIn;
      if (tr?.type === 'dissolve' && tr.duration > 0.01) {
        if (currentTime >= clip.start && currentTime < clip.start + Math.min(clip.duration, tr.duration)) {
          ids.add(prevButtClipId);
        }
      }
    }
    return ids;
  }, [mediaClips, currentTime]);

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

  // Synchronize HTMLVideoElement & HTMLAudioElement playback/seeking with timeline clock
  useEffect(() => {
    for (const { track, clip, isProxied } of mediaClips) {
      const el = mediaRefs.current.get(clip.id);
      if (!el) continue;

      const isUnderlay = dissolveUnderlayIds.has(clip.id);
      const isActive =
        !track.hidden && currentTime >= clip.start && currentTime < clip.start + clip.duration;
      const clipSpeed = isProxied ? 1 : Math.max(0.25, Math.min(4, clip.speed ?? 1));
      const rawTargetTime = isUnderlay
        ? isProxied
          ? Math.max(0, clip.duration - 0.04)
          : Math.max(0, (clip.trimStart ?? 0) + Math.max(0, clip.duration - 0.04) * clipSpeed)
        : isProxied
          ? Math.max(0, currentTime - clip.start)
          : Math.max(0, (clip.trimStart ?? 0) + (currentTime - clip.start) * clipSpeed);
      // At paused t=0, nudge 40ms into frame 1 so Chromium/WebView2 paints a crisp real frame immediately
      const targetTime =
        !isPlaying && track.type === 'video' && rawTargetTime < 0.04 ? 0.04 : rawTargetTime;

      // Volume + solo + fade calculation
      const isMutedBySolo = soloTrackIds.size > 0 && !soloTrackIds.has(track.id);
      const effectiveMuted = track.muted === true || isMutedBySolo;
      let vol = effectiveMuted || isUnderlay ? 0 : (clip.volume ?? 1);
      if (isActive && vol > 0) {
        const localT = currentTime - clip.start;
        if (clip.fadeIn && localT < clip.fadeIn) {
          vol *= Math.max(0, localT / clip.fadeIn);
        }
        if (clip.fadeOut && clip.duration - localT < clip.fadeOut) {
          vol *= Math.max(0, (clip.duration - localT) / clip.fadeOut);
        }
      }
      el.volume = Math.max(0, Math.min(1, vol));
      el.muted = !isActive || effectiveMuted;

      if (isUnderlay) {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - targetTime) > 0.06) {
          try {
            el.currentTime = targetTime;
          } catch {
            // ignore before metadata loaded
          }
        }
      } else if (isActive) {
        const isForward = isPlaying && playbackRate > 0;
        const absRate = Math.max(0.25, Math.min(4, Math.abs(playbackRate) * clipSpeed));
        if (isForward && Math.abs(el.playbackRate - absRate) > 0.05) {
          el.playbackRate = absRate;
        }
        const drift = Math.abs(el.currentTime - targetTime);
        if ((!isForward && (drift > 0.02 || el.readyState >= 2 && rawTargetTime === 0 && el.currentTime === 0)) || drift > 0.25) {
          try {
            el.currentTime = targetTime;
          } catch {
            // ignore before metadata loaded
          }
        }
        if (isForward && el.paused) {
          el.play().catch(() => {});
        } else if (!isForward && !el.paused) {
          el.pause();
        }
      } else {
        if (!el.paused) el.pause();
      }
    }
  }, [mediaClips, dissolveUnderlayIds, currentTime, isPlaying, playbackRate, soloTrackIds]);

  // Direct drag-to-move on canvas
  const startDragMove = (e: React.PointerEvent, clip: Clip) => {
    if (editingTextId === clip.id) return;
    e.stopPropagation();
    onSelectClip(clip.id);

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const origX = clip.transform?.x ?? 0;
    const origY = clip.transform?.y ?? 0;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startClientX) / stageScale;
      const dy = (ev.clientY - startClientY) / stageScale;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      const isFirstMove = !moved;
      moved = true;

      let nextX = Math.round(origX + dx);
      let nextY = Math.round(origY + dy);
      const snapX = Math.abs(nextX) < 12;
      const snapY = Math.abs(nextY) < 12;
      if (snapX) nextX = 0;
      if (snapY) nextY = 0;
      setSnapGuide({ x: snapX, y: snapY });

      onUpdateClip(
        clip.id,
        (c) => ({
          ...c,
          transform: {
            scale: c.transform?.scale ?? 1,
            rotation: c.transform?.rotation ?? 0,
            opacity: c.transform?.opacity ?? 1,
            ...c.transform,
            x: nextX,
            y: nextY,
          },
        }),
        { recordHistory: isFirstMove }
      );
    };

    const onUp = () => {
      setSnapGuide({ x: false, y: false });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Direct corner drag-to-scale on canvas
  const startDragScale = (e: React.PointerEvent, clip: Clip) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origScale = clip.transform?.scale ?? 1;

    const onMove = (ev: PointerEvent) => {
      const delta = (ev.clientX - startX) / 220;
      const nextScale = Math.max(0.15, Math.min(3, Number((origScale + delta).toFixed(2))));
      onUpdateClip(
        clip.id,
        (c) => ({
          ...c,
          transform: {
            x: c.transform?.x ?? 0,
            y: c.transform?.y ?? 0,
            rotation: c.transform?.rotation ?? 0,
            opacity: c.transform?.opacity ?? 1,
            ...c.transform,
            scale: nextScale,
          },
        }),
        { recordHistory: false }
      );
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const activeTextClips = useMemo(() => {
    const list: Array<{ track: Track; clip: Clip }> = [];
    for (const track of project.tracks) {
      if (track.type !== 'text' || track.hidden) continue;
      for (const clip of track.clips) {
        if (currentTime >= clip.start && currentTime < clip.start + clip.duration) {
          list.push({ track, clip });
        }
      }
    }
    return list;
  }, [project, currentTime]);

  const visibleSpatialNotes = useMemo(() => {
    return (project.annotations || []).filter(
      (n) =>
        !n.resolved &&
        n.x !== undefined &&
        n.y !== undefined &&
        Math.abs(n.time - currentTime) <= 1.2
    );
  }, [project.annotations, currentTime]);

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
    setDraftPin({ x, y, text: '' });
  };

  return (
    <div className="flex-1 flex flex-col bg-[#F5F6F8] min-w-0 min-h-0 relative select-none">
      {/* Centered Preview Stage */}
      <div
        ref={containerRef}
        className="flex-1 flex items-center justify-center overflow-hidden p-5"
        onPointerDown={() => {
          if (!pinMode) {
            onSelectClip(null);
            setEditingTextId(null);
          }
          setDraftPin(null);
        }}
      >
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
          {/* Hidden Audio Elements */}
          {mediaClips
            .filter((item) => item.track.type === 'audio')
            .map(({ clip, src }) => (
              <audio
                key={`${clip.id}:${src}`}
                src={src}
                preload="auto"
                ref={(el) => {
                  if (el) mediaRefs.current.set(clip.id, el);
                  else mediaRefs.current.delete(clip.id);
                }}
              />
            ))}

          {/* Video & Image Layers (with real-time 2-point motion & true cross-dissolve / flash / fadeblack) */}
          {mediaClips
            .filter((item) => item.track.type === 'video')
            .map(({ track, clip, src, posterUrl, tailPosterUrl, assetType, isProxied, prevButtClipId }) => {
              const isUnderlay = dissolveUnderlayIds.has(clip.id);
              const isActive =
                !track.hidden && currentTime >= clip.start && currentTime < clip.start + clip.duration;
              const isVisible = isActive || isUnderlay;
              const isSelected = selectedClipId === clip.id;
              const localT = isUnderlay ? clip.duration : Math.max(0, currentTime - clip.start);
              const progress = clip.duration > 0 ? easeProgress(localT / clip.duration, clip.motion?.easing ?? 'easeInOut') : 0;

              const baseX = clip.transform?.x ?? 0;
              const baseY = clip.transform?.y ?? 0;
              const baseScale = clip.transform?.scale ?? 1;
              const mFromX = clip.motion?.from?.x ?? 0;
              const mToX = clip.motion?.to?.x ?? mFromX;
              const mFromY = clip.motion?.from?.y ?? 0;
              const mToY = clip.motion?.to?.y ?? mFromY;
              const mFromScale = clip.motion?.from?.scale ?? baseScale;
              const mToScale = clip.motion?.to?.scale ?? mFromScale;

              const x = (baseX + mFromX + (mToX - mFromX) * progress) * stageScale;
              const y = (baseY + mFromY + (mToY - mFromY) * progress) * stageScale;
              const scale = mFromScale + (mToScale - mFromScale) * progress;
              const rotation = clip.transform?.rotation ?? 0;

              let opacity = clip.transform?.opacity ?? 1;
              let flashOpacity = 0;
              let blackDipOpacity = 0;
              // When paused on the very first frame (t === 0), preserve visible poster frame even if clip has fadeIn/transitionIn
              const isInitialPosterFrame = !isPlaying && currentTime < 0.005 && localT < 0.005;
              if (isActive && !isInitialPosterFrame) {
                const transType = clip.transitionIn?.type ?? 'none';
                const transDur = Math.min(clip.duration, Math.max(0, clip.transitionIn?.duration ?? 0));
                if (transType === 'dissolve' && transDur > 0.01 && localT < transDur) {
                  const ratio = Math.max(0, Math.min(1, localT / transDur));
                  // If butt-joined over an outgoing clip, cross-dissolve smoothly 0->1 over the outgoing clip;
                  // if standalone with no outgoing clip and paused right at t=start, keep faint preview (0.2) so canvas never looks broken.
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

              const videoRenderKey = `${clip.id}:${src}`;
              const isVideoReady = readyVideos.has(videoRenderKey);
              const activePoster = isUnderlay ? tailPosterUrl || posterUrl : posterUrl;

              return (
                <div key={clip.id} className="contents">
                  <div
                    onPointerDown={(e) => isActive && startDragMove(e, clip)}
                    className={`absolute inset-0 flex items-center justify-center ${
                      isActive ? 'pointer-events-auto cursor-move' : 'pointer-events-none'
                    }`}
                    style={{
                      visibility: isVisible ? 'visible' : 'hidden',
                      zIndex: isUnderlay ? 1 : isActive ? 2 : 0,
                      transform: `translate(${x}px, ${y}px) scale(${scale}) rotate(${rotation}deg)`,
                      opacity: isVisible ? opacity : 0,
                    }}
                  >
                    {assetType === 'image' ? (
                      <img
                        src={src}
                        alt={clip.name || clip.id}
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
                        <video
                          key={videoRenderKey}
                          src={src}
                          poster={activePoster}
                          playsInline
                          muted={track.muted === true || (soloTrackIds.size > 0 && !soloTrackIds.has(track.id))}
                          preload="auto"
                          onLoadedMetadata={(e) => {
                            const v = e.currentTarget;
                            const rawInit = isProxied
                              ? Math.max(0, currentTime - clip.start)
                              : Math.max(0, (clip.trimStart ?? 0) + Math.max(0, currentTime - clip.start) * (clip.speed ?? 1));
                            const initT = rawInit < 0.04 ? 0.04 : rawInit;
                            try {
                              v.currentTime = Math.min(v.duration || initT, initT);
                            } catch {
                              // ignore
                            }
                          }}
                          onLoadedData={() => {
                            setReadyVideos((prev) => {
                              if (prev.has(videoRenderKey)) return prev;
                              const next = new Set(prev);
                              next.add(videoRenderKey);
                              return next;
                            });
                          }}
                          onCanPlay={() => {
                            setReadyVideos((prev) => {
                              if (prev.has(videoRenderKey)) return prev;
                              const next = new Set(prev);
                              next.add(videoRenderKey);
                              return next;
                            });
                          }}
                          onSeeked={() => {
                            setReadyVideos((prev) => {
                              if (prev.has(videoRenderKey)) return prev;
                              const next = new Set(prev);
                              next.add(videoRenderKey);
                              return next;
                            });
                          }}
                          className={`w-full h-full object-contain pointer-events-none transition-opacity duration-150 ${
                            isVideoReady ? 'opacity-100' : 'opacity-0'
                          }`}
                          ref={(el) => {
                            if (el) mediaRefs.current.set(clip.id, el);
                            else mediaRefs.current.delete(clip.id);
                          }}
                        />
                      </>
                    )}
                    {isActive && isSelected && (
                      <div className="absolute inset-0 ring-2 ring-blue-500 pointer-events-none">
                        <div
                          onPointerDown={(e) => startDragScale(e, clip)}
                          className="pointer-events-auto absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
                          title="拖动缩放画面"
                        />
                      </div>
                    )}
                  </div>
                  {isActive && blackDipOpacity > 0.005 && (
                    <div
                      className="pointer-events-none absolute inset-0 bg-black z-10"
                      style={{ opacity: blackDipOpacity }}
                    />
                  )}
                  {isActive && flashOpacity > 0.005 && (
                    <div
                      className="pointer-events-none absolute inset-0 bg-white z-10"
                      style={{ opacity: flashOpacity }}
                    />
                  )}
                </div>
              );
            })}

          {/* Text / Subtitle Layers */}
          {activeTextClips.map(({ clip }) => {
            const isSelected = selectedClipId === clip.id;
            const isEditing = editingTextId === clip.id;
            const x = (clip.transform?.x ?? 0) * stageScale;
            const y = (clip.transform?.y ?? 0) * stageScale;
            const scale = clip.transform?.scale ?? 1;
            const opacity = clip.transform?.opacity ?? 1;
            const fontSize = (clip.style?.fontSize ?? 42) * stageScale;
            const padding = (clip.style?.padding ?? 14) * stageScale;
            const borderRadius = (clip.style?.borderRadius ?? 10) * stageScale;

            return (
              <div
                key={clip.id}
                onPointerDown={(e) => startDragMove(e, clip)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onSelectClip(clip.id);
                  setEditingTextId(clip.id);
                }}
                className="absolute left-1/2 top-1/2 cursor-move z-20"
                style={{
                  transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale})`,
                  opacity,
                }}
              >
                <div
                  className={`relative whitespace-pre-wrap [text-wrap:balance] transition-shadow ${
                    isSelected ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-transparent' : ''
                  }`}
                  style={{
                    fontSize,
                    fontWeight: clip.style?.fontWeight ?? 600,
                    color: clip.style?.color ?? '#111827',
                    backgroundColor: clip.style?.backgroundColor ?? 'rgba(255,255,255,0.88)',
                    padding: `${padding * 0.65}px ${padding * 1.1}px`,
                    borderRadius,
                    textAlign: clip.style?.align ?? 'center',
                    lineHeight: 1.25,
                    maxWidth: stageSize.width * 0.88,
                    WebkitTextStroke:
                      clip.style?.strokeWidth && clip.style.strokeWidth > 0
                        ? `${Math.max(0.5, clip.style.strokeWidth * stageScale)}px ${clip.style.strokeColor || '#000000'}`
                        : undefined,
                    paintOrder: 'stroke fill',
                  }}
                >
                  {isEditing ? (
                    <input
                      value={clip.text ?? ''}
                      autoFocus
                      onChange={(e) => {
                        const val = e.target.value;
                        onUpdateClip(clip.id, (c) => ({ ...c, text: val }), { recordHistory: false });
                      }}
                      onBlur={() => setEditingTextId(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Escape') setEditingTextId(null);
                      }}
                      className="bg-transparent outline-none text-center min-w-[120px]"
                      style={{
                        color: clip.style?.color ?? '#111827',
                        fontSize,
                        fontWeight: clip.style?.fontWeight ?? 600,
                      }}
                    />
                  ) : (
                    <span>{clip.text}</span>
                  )}

                  {isSelected && !isEditing && (
                    <div
                      onPointerDown={(e) => startDragScale(e, clip)}
                      className="absolute -right-2 -bottom-2 w-3.5 h-3.5 rounded-full bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
                      title="拖动缩放文字"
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
                    @{currentTime.toFixed(2)}s · ({draftPin.x}, {draftPin.y})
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
      </div>

      {/* Zen Integrated Transport & Wide Scrubber Bar */}
      <div className="h-14 shrink-0 flex items-center justify-center px-6 pb-3">
        <div
          style={{ width: Math.min(Math.max(stageSize.width, 460), 700) }}
          className="flex items-center gap-3 bg-white border border-gray-200/90 rounded-full px-3.5 py-1.5 shadow-xs"
        >
          <button
            onClick={onTogglePlay}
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
                className="h-full bg-[#DC2626] rounded-full"
                style={{
                  width: `${totalDuration > 0 ? Math.min(100, (currentTime / totalDuration) * 100) : 0}%`,
                }}
              />
            </div>
            {/* Grab Knob */}
            <div
              className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-[#DC2626] ring-2 ring-white shadow-sm opacity-95 group-hover:scale-115 transition-transform"
              style={{
                left: `${totalDuration > 0 ? Math.min(100, (currentTime / totalDuration) * 100) : 0}%`,
              }}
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
            <span className="text-gray-900 font-semibold">{formatTimecode(currentTime)}</span>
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
