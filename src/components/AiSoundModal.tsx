import { useEffect, useState } from 'react';
import { AudioLines, Check, Music, RefreshCw, Sparkles, X } from 'lucide-react';
import type { JsonSoundItem } from '../types.ts';

interface AiSoundModalProps {
  open: boolean;
  getCurrentTime: () => number;
  onClose: () => void;
  onImported: (info: { name: string; clipId: string; markerCount: number }) => void;
}

export function AiSoundModal({ open, getCurrentTime, onClose, onImported }: AiSoundModalProps) {
  const [items, setItems] = useState<JsonSoundItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'编曲' | '听音'>('编曲');
  const [insertAt, setInsertAt] = useState<'zero' | 'playhead'>('zero');
  const [includeMarkers, setIncludeMarkers] = useState(true);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [manualPath, setManualPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [playheadTime, setPlayheadTime] = useState(0);

  const loadList = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/jsonsound/list');
      const data = await res.json();
      const list: JsonSoundItem[] = data.items || [];
      setItems(list);
      // Auto-select tab that has available items
      const hasArr = list.some((i) => i.kind === '编曲' && i.exists);
      const hasListen = list.some((i) => i.kind === '听音' && i.exists);
      if (!hasArr && hasListen) setTab('听音');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setPlayheadTime(getCurrentTime());
      void loadList();
    }
  }, [open, getCurrentTime]);

  // Esc closes the dialog (same as 工程设置)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const filtered = items.filter((i) => i.kind === tab);

  const doImport = async (payload: {
    key: string;
    name?: string;
    sourcePath?: string;
    audioPath?: string | null;
    sheetPath?: string | null;
  }) => {
    setImportingId(payload.key);
    setError(null);
    try {
      const res = await fetch('/api/jsonsound/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: payload.name,
          sourcePath: payload.sourcePath,
          audioPath: payload.audioPath,
          sheetPath: payload.sheetPath,
          start: insertAt === 'playhead' ? playheadTime : 0,
          includeMarkers,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || '导入失败');
        return;
      }
      onImported({
        name: payload.name || 'JsonSound 音频',
        clipId: data.clipId,
        markerCount: data.markerCount || 0,
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImportingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px] flex items-center justify-center p-6 select-none jt-backdrop-in"
      onPointerDown={onClose}
    >
      <div
        className="w-full max-w-xl bg-white rounded-2xl border border-gray-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.14)] overflow-hidden flex flex-col max-h-[80vh] jt-dialog-in"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
              <AudioLines className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-900">从 JsonSound 导入</div>
              <div className="text-xs text-gray-600">
                自动读取桌面「JsonSound」的听音与编曲成品，自动分轨防重叠并关联拍点
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => void loadList()}
              aria-label="刷新 JsonSound 列表"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer"
              title="刷新列表"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              aria-label="关闭弹窗"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Controls Bar */}
        <div className="px-5 py-3 bg-[#F8FAFC] border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex bg-gray-200/70 p-0.5 rounded-lg text-xs font-medium">
            {(['编曲', '听音'] as const).map((k) => {
              const count = items.filter((i) => i.kind === k && i.exists).length;
              return (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className={`px-3 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1.5 ${
                    tab === k
                      ? 'bg-white text-gray-900 shadow-xs'
                      : 'text-gray-500 hover:text-gray-800'
                  }`}
                >
                  <span>{k}</span>
                  <span className="text-xs font-mono-num text-gray-600">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3 text-xs text-gray-700">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setInsertAt('zero')}
                className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                  insertAt === 'zero'
                    ? 'bg-white border-gray-300 text-gray-900 font-medium'
                    : 'border-transparent text-gray-600 hover:text-gray-900'
                }`}
              >
                放在 0s
              </button>
              <button
                onClick={() => setInsertAt('playhead')}
                className={`px-2.5 py-1 rounded-md border cursor-pointer font-mono-num ${
                  insertAt === 'playhead'
                    ? 'bg-white border-gray-300 text-gray-900 font-medium'
                    : 'border-transparent text-gray-600 hover:text-gray-900'
                }`}
              >
                播放头 {playheadTime.toFixed(1)}s
              </button>
            </div>

            <label className="flex items-center gap-1.5 cursor-pointer text-gray-600">
              <input
                type="checkbox"
                checked={includeMarkers}
                onChange={(e) => setIncludeMarkers(e.target.checked)}
                className="accent-blue-600 rounded"
              />
              <span>带入拍点/段落</span>
            </label>
          </div>
        </div>

        {/* Items List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {error && (
            <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-gray-600">
              {loading ? '正在扫描 JsonSound 记录...' : `暂无「${tab}」记录`}
            </div>
          ) : (
            filtered.map((item) => {
              const isBusy = importingId === item.sourcePath;
              return (
                <div
                  key={item.sourcePath}
                  className={`p-3 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                    item.exists
                      ? 'bg-white border-gray-200/90 hover:border-gray-300'
                      : 'bg-gray-50/60 border-gray-100 opacity-55'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        item.kind === '编曲'
                          ? 'bg-emerald-50 text-emerald-600'
                          : 'bg-blue-50 text-blue-600'
                      }`}
                    >
                      <Music className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-gray-900 truncate">
                          {item.name}
                        </span>
                        {item.hasMarkers && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-medium shrink-0">
                            <Sparkles className="w-3 h-3" />
                            含拍点
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-gray-600 truncate mt-0.5">
                        {item.summary}
                      </div>
                    </div>
                  </div>

                  <button
                    disabled={!item.exists || isBusy}
                    onClick={() =>
                      void doImport({
                        key: item.sourcePath,
                        name: item.name,
                        sourcePath: item.sourcePath,
                        audioPath: item.audioPath,
                        sheetPath: item.sheetPath,
                      })
                    }
                    className="shrink-0 h-8 px-3 rounded-lg bg-[#111827] hover:bg-[#1F2937] disabled:bg-gray-200 disabled:text-gray-500 text-white text-xs font-medium transition-colors cursor-pointer flex items-center gap-1"
                  >
                    {isBusy ? (
                      <span>导入中...</span>
                    ) : !item.exists ? (
                      <span>文件不在</span>
                    ) : (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>导入音轨</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Footer: Direct Local Path Import */}
        <div className="px-4 py-3 border-t border-gray-200 bg-[#F8FAFC] flex items-center gap-2">
          <input
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && manualPath.trim()) {
                void doImport({ key: 'manual', sourcePath: manualPath.trim() });
              }
            }}
            placeholder="或直接粘贴本地音频 / 编曲.json / .谱.json 路径..."
            className="flex-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-mono-num focus:outline-none focus:border-blue-400"
          />
          <button
            disabled={!manualPath.trim() || importingId === 'manual'}
            onClick={() => void doImport({ key: 'manual', sourcePath: manualPath.trim() })}
            className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-100 disabled:opacity-40 text-xs font-medium text-gray-700 cursor-pointer"
          >
            导入路径
          </button>
        </div>
      </div>
    </div>
  );
}
