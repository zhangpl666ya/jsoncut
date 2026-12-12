import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Eraser,
  Film,
  FolderPlus,
  Image,
  Music,
  Plus,
} from 'lucide-react';
import type { Asset, ProjectData } from '../types.ts';

interface AssetsPanelProps {
  project: ProjectData;
  mediaVersions: Record<string, number>;
  onAddAssetToTimeline: (assetId: string, asset: Asset) => void;
  onPickLocalMedia: () => void;
  onPruneUnused: () => void;
}

const posterCache = new Map<string, string>();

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

export function AssetsPanel({
  project,
  mediaVersions,
  onAddAssetToTimeline,
  onPickLocalMedia,
  onPruneUnused,
}: AssetsPanelProps) {
  const [filter, setFilter] = useState<'all' | 'visual' | 'audio'>('all');
  const [statusMap, setStatusMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    fetch('/api/assets/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.status && setStatusMap(d.status))
      .catch(() => {});
  }, [project.assets]);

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
    return Object.entries(project.assets).filter(([, asset]) => {
      if (filter === 'visual') return asset.type === 'video' || asset.type === 'image';
      if (filter === 'audio') return asset.type === 'audio';
      return true;
    });
  }, [project.assets, filter]);

  const unusedCount = useMemo(() => {
    return Object.keys(project.assets).filter((id) => !usageCounts.get(id)).length;
  }, [project.assets, usageCounts]);

  return (
    <aside className="w-62 shrink-0 bg-white border-r border-gray-200/90 flex flex-col select-none">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-gray-100 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-gray-900">
          素材库 <span className="text-gray-500 font-normal font-mono-num">({Object.keys(project.assets).length})</span>
        </span>
        <div className="flex items-center gap-1">
          {unusedCount > 0 && (
            <button
              onClick={onPruneUnused}
              aria-label={`清理 ${unusedCount} 个未上轨素材`}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-600 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer"
              title={`清理 ${unusedCount} 个未上轨的冗余素材引用`}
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
            暂无素材。点击上方「导入」，或直接把视频 / 图片 / 音频拖进窗口。
          </div>
        ) : (
          entries.map(([id, asset]) => {
            const used = usageCounts.get(id) || 0;
            const exists = statusMap[id] !== false;
            const fileName = asset.src.split(/[\\/]/).pop() || id;

            return (
              <div
                key={id}
                className={`group p-2 rounded-xl border transition-colors flex items-center gap-2.5 ${
                  exists
                    ? 'bg-white border-gray-200 hover:border-gray-300'
                    : 'bg-red-50/40 border-red-200'
                }`}
              >
                <AssetThumb asset={asset} version={mediaVersions[asset.src] || 0} />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-medium text-gray-900 truncate" title={asset.src}>
                      {fileName}
                    </span>
                    {!exists && (
                      <span title="本地文件不存在或已移动">
                        <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 text-[11px] font-mono-num text-gray-600">
                    {asset.duration ? <span>{asset.duration.toFixed(1)}s</span> : null}
                    <span>·</span>
                    <span className={used > 0 ? 'text-blue-700 font-medium' : 'text-gray-500'}>
                      {used > 0 ? `已用 ${used}` : '未用'}
                    </span>
                  </div>
                </div>

                <button
                  disabled={!exists}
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
    </aside>
  );
}
