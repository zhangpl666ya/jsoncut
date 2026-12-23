import type { ReactNode } from 'react';
import { Code2, FolderOpen, MessageSquare, Sparkles, Type } from 'lucide-react';

export type LeftTab = 'assets' | 'scenes' | 'text' | 'effects' | 'notes';

const TABS: Array<{ id: LeftTab; label: string; title: string; Icon: typeof Type }> = [
  { id: 'assets', label: '素材', title: '素材库', Icon: FolderOpen },
  { id: 'scenes', label: '镜头', title: '代码镜头', Icon: Code2 },
  { id: 'text', label: '文字', title: '文字与字幕', Icon: Type },
  { id: 'effects', label: '效果', title: '转场、运镜与滤镜', Icon: Sparkles },
  { id: 'notes', label: '批注', title: '给 AI 的批注', Icon: MessageSquare },
];

/** 左栏：找东西、加东西的地方。再点一次当前图标收起，给画面让位 */
export function LeftPanel({
  tab,
  onTab,
  noteCount,
  children,
}: {
  tab: LeftTab | null;
  onTab: (tab: LeftTab | null) => void;
  noteCount: number;
  children: ReactNode;
}) {
  const active = TABS.find((t) => t.id === tab);
  return (
    <div className="shrink-0 flex select-none">
      <nav aria-label="左侧工具栏" className="w-14 shrink-0 bg-white border-r border-gray-200/90 flex flex-col items-center gap-1 py-2">
        {TABS.map(({ id, label, title, Icon }) => (
          <button
            key={id}
            onClick={() => onTab(tab === id ? null : id)}
            aria-pressed={tab === id}
            title={tab === id ? `收起${title}` : id === 'notes' ? `${title}（M）` : title}
            className={`relative w-11 h-12 rounded-lg flex flex-col items-center justify-center gap-0.5 text-xs transition-colors cursor-pointer ${
              tab === id ? 'bg-gray-100 text-gray-900 font-medium' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
            }`}
          >
            <Icon className="w-4.5 h-4.5" />
            {label}
            {id === 'notes' && noteCount > 0 && (
              <span className="absolute top-0.5 right-0.5 min-w-4 h-4 px-1 rounded-full bg-blue-600 text-white text-[10px] leading-4 text-center font-mono-num">
                {noteCount}
              </span>
            )}
          </button>
        ))}
      </nav>
      {active && (
        <aside aria-label={active.title} className="w-64 bg-white border-r border-gray-200/90 flex flex-col min-h-0">
          {tab !== 'assets' && (
            <h2 className="shrink-0 h-12 px-3.5 border-b border-gray-100 flex items-center text-xs font-semibold text-gray-900">
              {active.title}
            </h2>
          )}
          {children}
        </aside>
      )}
    </div>
  );
}
