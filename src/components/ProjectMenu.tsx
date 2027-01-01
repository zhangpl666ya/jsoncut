import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clapperboard, Copy, Ellipsis, FolderOpen, FolderSearch, ListX, Loader2, PencilLine, Plus, Search } from 'lucide-react';
import type { RecentProjectItem } from '../types.ts';
import { postProjectAction } from '../utils/projectAction.ts';

const SIZE_PRESETS = [
  { label: '横屏', hint: '16:9', width: 1920, height: 1080 },
  { label: '竖屏', hint: '9:16', width: 1080, height: 1920 },
  { label: '方形', hint: '1:1', width: 1080, height: 1080 },
  { label: '竖版', hint: '4:5', width: 1080, height: 1350 },
] as const;

function ago(ms: number): string {
  const min = (Date.now() - ms) / 60000;
  if (min < 1) return '刚刚';
  if (min < 60) return `${Math.floor(min)} 分钟前`;
  if (min < 60 * 24) return `${Math.floor(min / 60)} 小时前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

const clockText = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

interface ProjectMenuProps {
  activePath: string;
  onClose: () => void;
  onOpenProject: (path: string) => Promise<boolean>;
  onCreated: (path: string) => Promise<unknown>;
  onRevealPath: (path: string) => void;
  onRoughCut: () => void;
  showToast: (msg: string, duration?: number) => void;
}

/** 左上角标题下拉：换工程、新建、改名、复制都在这里 */
export function ProjectMenu({ activePath, onClose, onOpenProject, onCreated, onRevealPath, onRoughCut, showToast }: ProjectMenuProps) {
  const [items, setItems] = useState<RecentProjectItem[] | null>(null);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; title: string } | null>(null);
  const [creating, setCreating] = useState<{ title: string; size: number; busy: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const isDesktop = Boolean(window.chrome?.webview);
  const isActive = (p: string) => p.toLowerCase() === activePath.toLowerCase();

  useEffect(() => {
    fetch('/api/projects/recent')
      .then((r) => r.json())
      .then((d) => setItems(d.items ?? []))
      .catch(() => setItems([]));
  }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target as Element;
      if (!rootRef.current?.contains(el) && !el.closest('[data-project-menu-trigger]')) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const typedPath = /\.json"?$/i.test(query.trim()) && /[\\/]/.test(query) ? query.trim().replace(/^"|"$/g, '') : null;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items ?? [];
    return q ? list.filter((it) => `${it.title}\n${it.path}`.toLowerCase().includes(q)) : list;
  }, [items, query]);

  const open = async (path: string) => {
    if (isActive(path)) return onClose();
    setOpening(path);
    if (await onOpenProject(path)) onClose();
    else setOpening(null);
  };

  const act = async (action: 'rename' | 'duplicate' | 'recent/remove', path: string, title?: string) => {
    setMenuFor(null);
    setRenaming(null);
    try {
      const data = await postProjectAction<{ items: RecentProjectItem[]; created?: string }>(
        `/api/projects/${action}`,
        { path, title },
        { commits: action !== 'recent/remove' && isActive(path) }
      );
      setItems(data.items);
      if (action === 'duplicate') showToast('已复制一份，排在列表最前面');
    } catch (err) {
      showToast(`没改成：${(err as Error).message}`, 4000);
    }
  };

  const create = async () => {
    if (!creating || creating.busy) return;
    setCreating({ ...creating, busy: true });
    const { width, height } = SIZE_PRESETS[creating.size];
    try {
      const data = await postProjectAction<{ path: string }>(
        '/api/project/create',
        { title: creating.title.trim() || '新视频', width, height, fps: 30 }
      );
      await onCreated(data.path);
      onClose();
    } catch (err) {
      showToast(`新建失败：${(err as Error).message}`, 4000);
      setCreating((c) => c && { ...c, busy: false });
    }
  };

  const footBtn =
    'flex-1 h-8 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 inline-flex items-center justify-center gap-1.5 cursor-pointer';

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="切换工程"
      data-no-drag
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          if (menuFor || renaming || creating) {
            setMenuFor(null);
            setRenaming(null);
            setCreating(null);
          } else onClose();
        }
      }}
      className="absolute left-3 top-11 z-50 w-104 max-h-[min(600px,calc(100vh-4rem))] flex flex-col bg-white rounded-xl border border-gray-200 shadow-[0_16px_44px_rgba(15,23,42,0.16)] jt-pop-in"
    >
      <label className="m-2.5 h-8 px-2.5 rounded-lg bg-gray-100 flex items-center gap-2 text-gray-500 focus-within:ring-2 focus-within:ring-blue-500/40">
        <Search className="w-3.5 h-3.5 shrink-0" />
        <input
          autoFocus
          value={query}
          aria-label="搜索工程"
          placeholder="搜工程名，或粘贴 project.json 路径"
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setCursor((c) => Math.max(0, Math.min(shown.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              if (typedPath) void open(typedPath);
              else if (shown[cursor]?.exists) void open(shown[cursor].path);
            }
          }}
          className="flex-1 min-w-0 bg-transparent text-xs text-gray-900 placeholder:text-gray-500 focus:outline-none!"
        />
      </label>

      <div className="flex-1 min-h-24 overflow-y-auto px-1.5 pb-1.5">
        {typedPath && (
          <button
            onClick={() => void open(typedPath)}
            className="w-full px-2.5 py-2 rounded-lg hover:bg-gray-50 text-left text-xs text-blue-700 truncate cursor-pointer"
          >
            打开 {typedPath}
          </button>
        )}
        {items === null && <div className="py-8 text-center text-xs text-gray-500">读取中…</div>}
        {items !== null && shown.length === 0 && !typedPath && (
          <div className="py-8 text-center text-xs text-gray-600">没有叫「{query.trim()}」的工程</div>
        )}
        {shown.map((it, i) => (
          <div
            key={it.path}
            ref={i === cursor && query ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
            className={`group rounded-lg flex flex-wrap items-center ${i === cursor && query ? 'bg-gray-100' : 'hover:bg-gray-50'} ${
              it.exists ? '' : 'opacity-60'
            }`}
          >
            {renaming?.path === it.path ? (
              <form
                className="flex-1 flex items-center gap-2 p-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (renaming.title.trim()) void act('rename', it.path, renaming.title);
                }}
              >
                <input
                  autoFocus
                  aria-label="新的工程名"
                  value={renaming.title}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setRenaming({ path: it.path, title: e.target.value })}
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-blue-400 text-xs text-gray-900 focus:outline-none!"
                />
                <button type="submit" className="h-8 px-3 rounded-lg bg-gray-900 text-white text-xs font-medium cursor-pointer">
                  改名
                </button>
              </form>
            ) : (
              <>
                <button
                  disabled={!it.exists || opening !== null}
                  onClick={() => void open(it.path)}
                  title={it.path}
                  aria-current={isActive(it.path)}
                  className="flex-1 min-w-0 flex items-center gap-2.5 p-2 text-left cursor-pointer disabled:cursor-default"
                >
                  <span className="w-16 h-9 shrink-0 rounded-md bg-gray-900 overflow-hidden flex items-center justify-center">
                    {it.cover && (
                      <img
                        loading="lazy"
                        alt=""
                        src={`/api/frame?src=${encodeURIComponent(it.cover.src)}&t=${it.cover.t}`}
                        onError={(e) => (e.currentTarget.style.display = 'none')}
                        className="w-full h-full object-contain"
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-gray-900">{it.title}</span>
                    <span className="mt-0.5 block truncate text-xs text-gray-500">
                      {it.exists ? `${clockText(it.durationSec)} · ${ago(it.updatedAt)} · ${it.width}×${it.height}` : '文件不在了，可能被移走或删除'}
                    </span>
                  </span>
                  {opening === it.path ? (
                    <Loader2 className="w-4 h-4 shrink-0 animate-spin text-blue-600" />
                  ) : (
                    isActive(it.path) && <Check aria-label="当前工程" className="w-4 h-4 shrink-0 text-blue-600" />
                  )}
                </button>
                <button
                  onClick={() => setMenuFor((p) => (p === it.path ? null : it.path))}
                  aria-label={`「${it.title}」的更多操作`}
                  aria-expanded={menuFor === it.path}
                  className={`w-7 h-7 mr-1.5 shrink-0 rounded-md text-gray-600 hover:bg-gray-200/70 flex items-center justify-center cursor-pointer ${
                    menuFor === it.path ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                  }`}
                >
                  <Ellipsis className="w-4 h-4" />
                </button>
                {menuFor === it.path && (
                  <div role="menu" className="w-full flex flex-wrap gap-1 px-2 pb-2">
                    {(
                      [
                        it.exists && ['改名', PencilLine, () => {
                          setMenuFor(null);
                          setRenaming({ path: it.path, title: it.title });
                        }],
                        it.exists && ['复制一份', Copy, () => void act('duplicate', it.path)],
                        it.exists && ['打开文件夹', FolderSearch, () => onRevealPath(it.path)],
                        !isActive(it.path) && ['移出列表', ListX, () => void act('recent/remove', it.path)],
                      ] as Array<false | [string, typeof Copy, () => void]>
                    ).map(
                      (m) =>
                        m && (
                          <button
                            key={m[0]}
                            role="menuitem"
                            onClick={m[2]}
                            className="h-7 px-2 rounded-md border border-gray-200 bg-white hover:bg-gray-100 text-xs text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {(() => {
                              const Icon = m[1];
                              return <Icon className="w-3.5 h-3.5 text-gray-500" />;
                            })()}
                            {m[0]}
                          </button>
                        )
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        ))}
      </div>

      <div className="shrink-0 p-2.5 border-t border-gray-100">
        {creating ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input
              autoFocus
              aria-label="新工程名"
              placeholder="起个名字，例如：产品演示"
              value={creating.title}
              onChange={(e) => setCreating({ ...creating, title: e.target.value })}
              className="w-full h-8 px-2.5 rounded-lg border border-gray-200 text-xs text-gray-900 focus:border-blue-500 focus:outline-none!"
            />
            <div className="grid grid-cols-4 gap-1.5">
              {SIZE_PRESETS.map((p, i) => (
                <button
                  key={p.hint}
                  type="button"
                  aria-pressed={creating.size === i}
                  onClick={() => setCreating({ ...creating, size: i })}
                  className={`h-8 rounded-lg border text-xs cursor-pointer ${
                    creating.size === i ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {p.label} {p.hint}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => setCreating(null)} className={footBtn}>
                取消
              </button>
              <button
                type="submit"
                disabled={creating.busy}
                className="flex-1 h-8 rounded-lg bg-gray-900 hover:bg-gray-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
              >
                创建并打开
              </button>
            </div>
          </form>
        ) : (
          <div className="flex gap-2">
            <button onClick={() => setCreating({ title: '', size: 0, busy: false })} className={footBtn}>
              <Plus className="w-3.5 h-3.5" />
              新建工程
            </button>
            <button
              onClick={() => {
                onClose();
                onRoughCut();
              }}
              className={footBtn}
            >
              <Clapperboard className="w-3.5 h-3.5" />
              粗剪素材
            </button>
            {isDesktop && (
              <button
                onClick={() => {
                  onClose();
                  window.chrome?.webview?.postMessage({ type: 'pick-json' });
                }}
                className={footBtn}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                打开文件…
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
