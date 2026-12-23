import { useState } from 'react';
import { Loader2, Plus } from 'lucide-react';
import { readPlayhead } from '../utils/playhead.ts';
import { postProjectAction } from '../utils/projectAction.ts';
import { useSceneTemplates } from '../utils/sceneStore.ts';

/** 代码镜头模板：点一下加到播放头处 */
export function ScenesPanel({ onSceneAdded }: { onSceneAdded: (clipId: string) => void }) {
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
      onSceneAdded(data.clipId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
      <p className="px-1 pb-1 text-xs text-gray-600 leading-relaxed">点一下加到播放头处，文字和颜色在右边改。</p>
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
          title={`${t.description}（约 ${t.duration} 秒）`}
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
          <span className="mt-0.5 block text-xs text-gray-500 leading-snug line-clamp-2">{t.description}</span>
        </button>
      ))}
    </div>
  );
}
