import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  Code2,
  Eraser,
  Film,
  FolderPlus,
  Image,
  Loader2,
  Music,
  Plus,
} from 'lucide-react';
import type { Asset, ProjectData } from '../types.ts';
import { defaultClipDuration } from '../utils/timeline.ts';
import { readPlayhead } from '../utils/playhead.ts';
import { ASSET_MIME, setDraggedAsset } from '../utils/assetDrag.ts';
import { postProjectAction } from '../utils/projectAction.ts';
import { isSceneBusy, useSceneStates, useSceneTemplates } from '../utils/sceneStore.ts';

interface AssetsPanelProps {
  project: ProjectData;
  mediaVersions: Record<string, number>;
  onAddAssetToTimeline: (assetId: string, asset: Asset) => void;
  onPickLocalMedia: () => void;
  onPruneUnused: () => Promise<void>;
  /** 刚录好的素材，标出来并滚到眼前 */
  freshAssetId?: string | null;
  /** 可选：从模板新增镜头后回调，供外层选中新片段 */
  onSceneAdded?: (clipId: string) => void;
}

const posterCache = new Map<string, string>();

function SceneTemplates({ onSceneAdded }: { onSceneAdded?: (clipId: string) => void }) {
  const [open, setOpen] = useState(true);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { templates, failed } = useSceneTemplates();

  const add = async (name: string, duration: number) => {
    setAdding(name);
    setError('');
    try {
      const data = await postProjectAction<{ clipId: string }>('/api/scenes/add', {
        src: `template:${name}`,
        duration,
        at: readPlayhead(),
      });
      onSceneAdded?.(data.clipId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className={`shrink-0 border-t border-gray-200/90 flex flex-col min-h-0 ${open ? 'max-h-[45%]' : ''}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="shrink-0 px-3.5 py-2.5 flex items-center gap-1.5 text-xs font-semibold text-gray-900 cursor-pointer"
      >
        <Code2 className="w-3.5 h-3.5 text-blue-600" />
        代码镜头模板
        <ChevronDown
          className={`w-4 h-4 ml-auto text-gray-500 transition-transform ${open ? '' : '-rotate-90'}`}
        />
      </button>
      {open && (
        <div className="overflow-y-auto px-2.5 pb-2.5 space-y-1.5">
          {error && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50/70 px-2.5 py-2 text-xs text-red-700">
              {error}
            </div>
          )}
          {failed && <div className="px-1 text-xs text-gray-500">模板列表读取失败，重开此面板再试。</div>}
          {templates?.map((t) => (
            <button
              key={t.name}
              type="button"
              disabled={adding !== null}
              onClick={() => void add(t.name, t.duration)}
              aria-label={`添加代码镜头：${t.title}`}
              title={`${t.description}（在播放头处添加，约 ${t.duration} 秒）`}
              className="group w-full text-left p-2 rounded-xl border border-gray-200 hover:border-blue-400 hover:bg-blue-50/40 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-gray-900">{t.title}</span>
                {adding === t.name ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-blue-600" />
                ) : (
                  <Plus className="w-3.5 h-3.5 shrink-0 text-gray-400 group-hover:text-blue-600" />
                )}
              </span>
              <span className="mt-0.5 block truncate text-xs text-gray-500">{t.description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AssetThumb({ asset, version }: { asset: Asset; version: number }) {
  const cacheKey = `${asset.src}@${version}`;
  const mediaUrl = `/api/media?src=${encodeURIComponent(asset.src)}&v=${version}`;
  const [poster, setPoster] = useState<string | null>(() =>
    asset.type === 'image' ? mediaUrl : posterCache.get(cacheKey) || null
  );

  useEffect(() => {
    if (asset.type === 'image') {
      setPoster(mediaUrl);
      return;
    }
    if (asset.type !== 'video') return;
    if (posterCache.has(cacheKey)) {
      setPoster(posterCache.get(cacheKey)!);
      return;
    }
    let alive = true;
    fetch(`/api/thumbnails?src=${encodeURIComponent(asset.src)}&count=4&v=${version}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const first = data?.frames?.[0];
        if (alive && first) {
          posterCache.set(cacheKey, first);
          setPoster(first);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [asset.src, asset.type, cacheKey, mediaUrl, version]);

  if (asset.type === 'audio') {
    return (
      <div className="w-11 h-8 rounded-md bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
        <Music className="w-3.5 h-3.5" />
      </div>
    );
  }

  if (poster) {
    return (
      <img
        src={poster}
        alt=""
        className="w-11 h-8 rounded-md object-cover bg-gray-100 border border-gray-200/70 shrink-0"
      />
    );
  }

  return (
    <div className="w-11 h-8 rounded-md bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
      {asset.type === 'image' ? <Image className="w-3.5 h-3.5" /> : <Film className="w-3.5 h-3.5" />}
    </div>
  );
}

const assetLabel = (id: string, asset: Asset) =>
  asset.scene
    ? asset.scene.src.replace(/^template:/, '').split(/[\\/]/).pop() || id
    : asset.src.split(/[\\/]/).pop() || id;

export function AssetsPanel({
  project,
  mediaVersions,
  onAddAssetToTimeline,
  onPickLocalMedia,
  onPruneUnused,
  onSceneAdded,
  freshAssetId,
}: AssetsPanelProps) {
  const sceneSnapshot = useSceneStates();
  const [filter, setFilter] = useState<'all' | 'visual' | 'audio'>('all');
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [statusMap, setStatusMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    fetch('/api/assets/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.status && setStatusMap(d.status))
      .catch(() => {});
  }, [project.assets, sceneSnapshot.revs]);

  const usageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of project.tracks) {
      for (const c of t.clips) {
        if (c.assetId) counts.set(c.assetId, (counts.get(c.assetId) || 0) + 1);
      }
    }
    return counts;
  }, [project.tracks]);

  const entries = useMemo(() => {
    // 新加进来的排在最前面
    return Object.entries(project.assets)
      .reverse()
      .filter(([, asset]) => {
        if (filter === 'visual') return asset.type === 'video' || asset.type === 'image';
        if (filter === 'audio') return asset.type === 'audio';
        return true;
      });
  }, [project.assets, filter]);

  const unused = useMemo(
    () => Object.keys(project.assets).filter((id) => !usageCounts.get(id)),
    [project.assets, usageCounts]
  );

  useEffect(() => {
    if (freshAssetId) setFilter('all');
  }, [freshAssetId]);

  return (
    <aside className="w-62 shrink-0 bg-white border-r border-gray-200/90 flex flex-col select-none">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-gray-100 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-gray-900">
          素材库 <span className="text-gray-500 font-normal font-mono-num">({Object.keys(project.assets).length})</span>
        </span>
        <div className="flex items-center gap-1">
          {unused.length > 0 && (
            <button
              onClick={() => setConfirmPrune((v) => !v)}
              aria-expanded={confirmPrune}
              aria-label={`清理 ${unused.length} 个未上轨素材`}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-600 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer"
              title={`清理 ${unused.length} 个没用上的素材（先列出来给你确认）`}
            >
              <Eraser className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={onPickLocalMedia}
            aria-label="导入本地素材"
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-gray-900 hover:bg-gray-800 text-white text-xs font-medium cursor-pointer"
            title="导入本地视频、图片或音频素材"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>导入</span>
          </button>
        </div>
      </div>

      {confirmPrune && unused.length > 0 && (
        <div role="alertdialog" aria-label="清理没用上的素材" className="px-3.5 py-3 border-b border-amber-200 bg-amber-50/70 space-y-2">
          <div className="text-xs font-semibold text-gray-900">把这 {unused.length} 个从素材库移除？</div>
          <ul className="max-h-24 overflow-y-auto text-xs text-gray-700 space-y-0.5">
            {unused.map((id) => (
              <li key={id} className="truncate" title={project.assets[id].src}>
                {assetLabel(id, project.assets[id])}
              </li>
            ))}
          </ul>
          <div className="text-xs text-gray-600">硬盘上的文件不会删。</div>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setConfirmPrune(false);
                void onPruneUnused();
              }}
              className="h-7 px-3 rounded-lg bg-gray-900 hover:bg-gray-800 text-white text-xs font-medium cursor-pointer"
            >
              移除
            </button>
            <button
              onClick={() => setConfirmPrune(false)}
              className="h-7 px-3 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Filter Pills */}
      <div className="px-3 py-2 border-b border-gray-100">
        <div className="grid grid-cols-3 bg-gray-100 p-0.5 rounded-lg text-xs font-medium">
          {(
            [
              ['all', '全部'],
              ['visual', '视频/图'],
              ['audio', '音频'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`py-1 rounded-md transition-all cursor-pointer ${
                filter === key ? 'bg-white text-gray-900 shadow-2xs font-semibold' : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Asset Cards */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
        {entries.length === 0 ? (
          <div className="py-10 px-3 text-center text-xs text-gray-600 leading-relaxed">
            暂无素材。点击上方「导入」，或直接把视频 / 图片 / 音频拖进窗口。录屏也会放在这里。
          </div>
        ) : (
          entries.map(([id, asset]) => {
            const used = usageCounts.get(id) || 0;
            const exists = statusMap[id] !== false;
            const fileName = assetLabel(id, asset);
            const fresh = id === freshAssetId && used === 0;
            const usable = exists || Boolean(asset.scene);
            const sceneState = asset.scene ? sceneSnapshot.states[id] : undefined;
            const failed = sceneState?.status === 'error';
            const rendering = isSceneBusy(sceneState);
            const missing = !exists && !rendering;
            const problem = failed
              ? '渲染出错，选中片段查看原因'
              : missing
                ? asset.scene
                  ? '还没渲染出画面'
                  : '文件缺失：移回原处或重新导入'
                : '';

            return (
              <div
                key={id}
                ref={fresh ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                draggable={usable}
                onDragStart={(e) => {
                  e.dataTransfer.setData(ASSET_MIME, id);
                  e.dataTransfer.effectAllowed = 'copy';
                  setDraggedAsset({
                    assetId: id,
                    type: asset.type === 'audio' ? 'audio' : 'video',
                    duration: defaultClipDuration(asset),
                  });
                }}
                onDragEnd={() => setDraggedAsset(null)}
                title={usable ? '拖到时间轴' : undefined}
                className={`group p-2 rounded-xl border transition-colors flex items-center gap-2.5 ${
                  usable ? 'cursor-grab active:cursor-grabbing' : ''
                } ${
                  problem
                    ? 'bg-red-50/40 border-red-200'
                    : fresh
                      ? 'bg-blue-50/50 border-blue-400 ring-2 ring-blue-500/15'
                      : 'bg-white border-gray-200 hover:border-gray-300'
                }`}
              >
                <AssetThumb
                  asset={asset}
                  version={(mediaVersions[asset.src] || 0) + (asset.scene ? (sceneSnapshot.revs[id] ?? 0) : 0)}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-medium text-gray-900 truncate" title={asset.src}>
                      {fileName}
                    </span>
                    {asset.scene && <Code2 className="w-3 h-3 text-blue-600 shrink-0" />}
                    {problem && (
                      <span title={problem}>
                        <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 text-xs font-mono-num text-gray-600">
                    {asset.duration ? <span>{asset.duration.toFixed(1)}s</span> : null}
                    <span>·</span>
                    <span className={used > 0 || fresh ? 'text-blue-700 font-medium' : 'text-gray-500'}>
                      {used > 0 ? `已用 ${used}` : fresh ? '刚录好' : '未用'}
                    </span>
                  </div>
                  {(problem || rendering) && (
                    <div className={`mt-0.5 text-xs leading-snug ${problem ? 'text-red-600' : 'text-blue-700'}`}>
                      {problem || `渲染中 ${Math.round(sceneState!.percent)}%`}
                    </div>
                  )}
                </div>

                <button
                  disabled={!usable}
                  aria-label={`添加 ${fileName} 到时间轴`}
                  onClick={() => onAddAssetToTimeline(id, asset)}
                  className="w-7 h-7 rounded-lg border border-gray-200 bg-white hover:bg-blue-600 hover:border-blue-600 hover:text-white text-gray-700 disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                  title="在播放头位置添加到时间轴"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      <SceneTemplates onSceneAdded={onSceneAdded} />
    </aside>
  );
}
