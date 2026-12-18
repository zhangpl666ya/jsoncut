import { useEffect, useState } from 'react';
import { Check, FolderOpen, FolderPlus, LayoutGrid, Trash2, X } from 'lucide-react';
import type { RecentProjectItem } from '../types.ts';

interface ProjectHubModalProps {
  open: boolean;
  activePath: string;
  onClose: () => void;
  onOpenProject: (path: string) => Promise<boolean>;
  onRequestNativeOpen?: () => void;
  onCreated: (title: string) => void;
}

const PRESETS = [
  { label: '16:9 横屏', width: 1920, height: 1080 },
  { label: '9:16 竖屏', width: 1080, height: 1920 },
  { label: '1:1 方形', width: 1080, height: 1080 },
] as const;

export function ProjectHubModal({
  open,
  activePath,
  onClose,
  onOpenProject,
  onRequestNativeOpen,
  onCreated,
}: ProjectHubModalProps) {
  const [items, setItems] = useState<RecentProjectItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState('');
  const [presetIdx, setPresetIdx] = useState(0);
  const [creating, setCreating] = useState(false);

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

  const loadRecent = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/projects/recent');
      const data = await res.json();
      setItems(data.items || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void loadRecent();
  }, [open]);

  if (!open) return null;

  const handleCreate = async () => {
    const preset = PRESETS[presetIdx];
    setCreating(true);
    try {
      const res = await fetch('/api/project/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || '新建视频工程',
          width: preset.width,
          height: preset.height,
          fps: 30,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        onCreated(data.project?.meta?.title || title || '新建视频工程');
        setTitle('');
        onClose();
      }
    } finally {
      setCreating(false);
    }
  };

  const handleRemove = async (e: React.MouseEvent, targetPath: string) => {
    e.stopPropagation();
    const res = await fetch('/api/projects/recent/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: targetPath }),
    });
    const data = await res.json();
    if (res.ok) setItems(data.items || []);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px] flex items-center justify-center p-6 select-none jt-backdrop-in"
      onPointerDown={onClose}
    >
      <div
        className="w-full max-w-xl bg-white rounded-2xl border border-gray-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.14)] overflow-hidden flex flex-col max-h-[82vh] jt-dialog-in"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-gray-100 text-gray-800 flex items-center justify-center">
              <LayoutGrid className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-900">工程管理</div>
              <div className="text-xs text-gray-600">快速切换最近打开的 JSON 工程，或新建空白工程</div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {onRequestNativeOpen && window.chrome?.webview && (
              <button
                onClick={() => {
                  onClose();
                  onRequestNativeOpen();
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-gray-500" />
                <span>打开本地 JSON</span>
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="关闭工程管理弹窗"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* New Blank Project Creator */}
        <div className="px-5 py-4 bg-[#F8FAFC] border-b border-gray-200 space-y-3">
          <div className="flex items-center gap-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreate();
              }}
              placeholder="输入新工程名称（如：产品宣传片 v1）..."
              className="flex-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-xs focus:outline-none focus:border-blue-400"
            />
            <button
              onClick={() => void handleCreate()}
              disabled={creating}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#111827] hover:bg-[#1F2937] disabled:opacity-50 text-white text-xs font-medium cursor-pointer shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>{creating ? '创建中...' : '新建工程'}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-600">画幅预设：</span>
            {PRESETS.map((p, idx) => (
              <button
                key={p.label}
                onClick={() => setPresetIdx(idx)}
                className={`px-2.5 py-1 rounded-md text-xs border transition-colors cursor-pointer ${
                  presetIdx === idx
                    ? 'bg-white border-gray-900 text-gray-900 font-medium shadow-2xs'
                    : 'bg-transparent border-gray-200 text-gray-600 hover:text-gray-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Recent Projects List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          <div className="px-1 text-xs font-semibold text-gray-700">
            最近打开 ({items.length})
          </div>

          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-600">
              {loading ? '正在读取最近工程...' : '暂无工程记录'}
            </div>
          ) : (
            items.map((item) => {
              const isCurrent = item.path.toLowerCase() === activePath.toLowerCase();
              return (
                <div
                  key={item.path}
                  onClick={() => {
                    if (!item.exists || isCurrent) return;
                    void onOpenProject(item.path).then((ok) => ok && onClose());
                  }}
                  className={`group p-3 rounded-xl border transition-all flex items-center justify-between gap-3 ${
                    isCurrent
                      ? 'bg-blue-50/40 border-blue-200'
                      : item.exists
                      ? 'bg-white border-gray-200/90 hover:border-gray-300 cursor-pointer'
                      : 'bg-gray-50/60 border-gray-100 opacity-55'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-gray-900 truncate">
                        {item.title}
                      </span>
                      {isCurrent && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-600 text-white text-xs font-medium shrink-0">
                          <Check className="w-3 h-3" />
                          当前
                        </span>
                      )}
                      {!item.exists && (
                        <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-xs font-medium shrink-0">
                          文件已移动
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-1 text-xs text-gray-600 font-mono-num">
                      <span>
                        {item.width}×{item.height} · {item.fps}fps
                      </span>
                      <span>·</span>
                      <span>{item.clipCount} 片段</span>
                    </div>
                    <div className="text-xs text-gray-600 font-mono-num truncate mt-0.5">
                      {item.path}
                    </div>
                  </div>

                  {!isCurrent && (
                    <button
                      onClick={(e) => void handleRemove(e, item.path)}
                      aria-label={`从列表移除 ${item.title}`}
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-500 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer shrink-0"
                      title="从最近列表中移除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
