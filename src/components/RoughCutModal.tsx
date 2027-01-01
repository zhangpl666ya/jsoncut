import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Circle, Clapperboard, Copy, FolderOpen, Loader2, TriangleAlert, X } from 'lucide-react';
import { useDialogFocus } from '../hooks/useDialogFocus.ts';
import type { RoughState, RoughSupport } from '../types.ts';
import { stageLabel } from '../utils/roughStages.ts';

interface Snapshot {
  support: RoughSupport;
  setup: { detail: string; error: string };
  state: RoughState | null;
  canPick: boolean;
}

type Ai = 'claude' | 'files' | 'off';

interface RoughCutModalProps {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onOpenProject: (path: string) => Promise<boolean>;
  onReveal: (path: string) => void;
  showToast: (msg: string, duration?: number) => void;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const nameOf = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const AI_CHOICES: Array<{ value: Ai; label: string; hint: string }> = [
  { value: 'claude', label: 'Claude Code', hint: '自动检查字幕、对故事。字幕文字和小图会发给它' },
  { value: 'files', label: '我自己的 AI', hint: '程序把问题写成文件，你让任意一个能执行命令的 AI 来答' },
  { value: 'off', label: '不用 AI', hint: '什么都不发送。字幕不检查错字，也不能按故事排' },
];

const primary =
  'h-9 px-4 rounded-lg bg-gray-900 hover:bg-gray-800 disabled:opacity-40 disabled:cursor-default text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer';
const secondary =
  'h-9 px-3 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap';
const field =
  'w-full rounded-lg border border-gray-200 bg-white px-2.5 text-xs text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/40';

/** 交给外部 AI 的一段话：窗口里不放对话，只说清要它运行什么 */
function aiPrompt(s: RoughState): string {
  return [
    `JsonCut 正在粗剪一批素材，有 ${s.questions.length} 个问题等你回答。`,
    `1. 运行 jsoncut rough status "${s.output}" --json，打开 questions 里每个 request 文件，照里面的要求看图、把 JSON 答案写到 answer 路径。`,
    `2. 全部写完后告诉我，我在 JsonCut 窗口里点「继续」。通常要来回四五轮。`,
  ].join('\n');
}

export function RoughCutModal({ open, onOpen, onClose, onOpenProject, onReveal, showToast }: RoughCutModalProps) {
  const dialogRef = useDialogFocus(open, onClose);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [folder, setFolder] = useState('');
  const [story, setStory] = useState('');
  const [names, setNames] = useState('');
  const [ai, setAi] = useState<Ai | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const watched = useRef('');
  const openRef = useRef(open);
  openRef.current = open;

  const call = useCallback(async (action: string, body?: unknown): Promise<any> => {
    const res = await fetch(`/api/rough/${action}`, {
      method: action === 'state' ? 'GET' : 'POST',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '请求失败');
    if (data.support) setSnap(data);
    return data;
  }, []);

  const act = async (action: string, body?: unknown) => {
    setBusy(true);
    setError('');
    try {
      return await call(action, body);
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const active = snap?.state?.status === 'running' || snap?.support.installing;
  // 弹窗关着时，只有还在跑才接着看，好在做完时说一声
  useEffect(() => {
    if (!open && !active) return;
    let stop = false;
    let timer = 0;
    const tick = async () => {
      await call('state').catch(() => {});
      if (!stop) timer = window.setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [open, active, call]);

  const state = snap?.state ?? null;
  useEffect(() => {
    if (!state) return;
    if (state.status === 'running') watched.current = state.run;
    else if (watched.current === state.run) {
      watched.current = '';
      if (openRef.current) return;
      showToast({ done: '粗剪完成', waiting: '粗剪在等 AI 回答' }[state.status as string] ?? '粗剪停下来了', 4000);
      onOpen();
    }
  }, [state, showToast, onOpen]);

  if (!open) return null;

  const chosen: Ai = ai ?? (snap?.support.claude ? 'claude' : 'off');
  const start = () => act('start', { folder, story: chosen === 'off' ? '' : story, names, ai: chosen });
  const pick = async () => {
    const data = await act('pick');
    if (data?.folder) setFolder(data.folder);
  };

  const view = !snap
    ? 'loading'
    : snap.support.installing
      ? 'installing'
      : !snap.support.ready
        ? 'install'
        : state
          ? state.status
          : 'form';

  return (
    <div className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px] flex items-center justify-center p-6 jt-backdrop-in" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rough-title"
        className="w-full max-w-lg max-h-full flex flex-col bg-white rounded-2xl border border-gray-200 shadow-[0_24px_60px_rgba(15,23,42,0.20)] focus:outline-none jt-pop-in"
      >
        <header className="flex items-center gap-2 px-5 pt-4 pb-3">
          <Clapperboard className="w-4 h-4 text-gray-700" />
          <h2 id="rough-title" className="text-sm font-semibold text-gray-900 flex-1 truncate">
            {state && view !== 'form' ? `粗剪 · ${nameOf(state.footage)}` : '粗剪素材'}
          </h2>
          <button onClick={onClose} aria-label="关闭" className="w-7 h-7 rounded-lg hover:bg-gray-100 inline-flex items-center justify-center text-gray-500 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="px-5 pb-5 overflow-y-auto space-y-4 text-xs text-gray-700">
          {view === 'loading' && <Loader2 className="w-4 h-4 animate-spin text-gray-500" />}

          {view === 'install' && (
            <>
              <p className="leading-relaxed">
                第一次用要装一个组件：Python 库和语音识别模型，约 700 MB，只装一次，放在 JsonCut 的数据目录里。装好后听写在本机完成。
              </p>
              {snap!.setup.error && <Problem text={snap!.setup.error} />}
              <div className="flex justify-end">
                <button className={primary} disabled={busy} onClick={() => void act('setup')}>
                  {snap!.setup.error ? '再试一次' : '下载并安装'}
                </button>
              </div>
            </>
          )}

          {view === 'installing' && (
            <>
              <div className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-gray-500 shrink-0" />
                <span>正在安装，通常几分钟</span>
              </div>
              <p className="text-gray-500 truncate">{snap!.setup.detail}</p>
              <div className="flex justify-end">
                <button className={secondary} onClick={() => void act('cancel')}>取消</button>
              </div>
            </>
          )}

          {view === 'form' && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (folder.trim()) void start();
              }}
            >
              <p className="leading-relaxed">全部素材按时间排好，只拿走确定的废片，原文件不动。</p>
              <div className="space-y-1.5">
                <label htmlFor="rough-folder" className="block font-medium text-gray-900">素材文件夹</label>
                <div className="flex gap-2">
                  <input id="rough-folder" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="选择，或粘贴路径" className={`${field} h-9`} />
                  {snap!.canPick && (
                    <button type="button" className={secondary} disabled={busy} onClick={() => void pick()}>
                      <FolderOpen className="w-3.5 h-3.5" />
                      选择…
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rough-story" className="block font-medium text-gray-900">
                  故事 <span className="font-normal text-gray-500">可不填</span>
                </label>
                <textarea
                  id="rough-story"
                  value={story}
                  disabled={chosen === 'off'}
                  onChange={(e) => setStory(e.target.value)}
                  rows={4}
                  placeholder={chosen === 'off' ? '按故事排需要 AI' : '按顺序讲讲发生了什么，画面会照你讲的顺序排'}
                  className={`${field} py-2 resize-y leading-relaxed disabled:bg-gray-50`}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="rough-names" className="block font-medium text-gray-900">
                  人名、地名 <span className="font-normal text-gray-500">可不填，每行一个，误写写在等号后面</span>
                </label>
                <textarea
                  id="rough-names"
                  value={names}
                  onChange={(e) => setNames(e.target.value)}
                  rows={2}
                  placeholder={'林小满 = 林晓曼、林满\n浅草寺'}
                  className={`${field} py-2 resize-y leading-relaxed`}
                />
              </div>
              <fieldset className="space-y-1.5">
                <legend className="font-medium text-gray-900 mb-1.5">谁来看画面、检查字幕</legend>
                <div className="grid grid-cols-3 gap-2">
                  {AI_CHOICES.map((c) => {
                    const missing = c.value === 'claude' && !snap!.support.claude;
                    return (
                      <button
                        key={c.value}
                        type="button"
                        aria-pressed={chosen === c.value}
                        disabled={missing}
                        onClick={() => setAi(c.value)}
                        className={`h-9 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-default ${
                          chosen === c.value ? 'border-gray-900 text-gray-900' : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                        }`}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-gray-500 leading-relaxed">
                  {AI_CHOICES.find((c) => c.value === chosen)!.hint}
                  {!snap!.support.claude && '（本机没有找到 Claude Code）'}
                </p>
              </fieldset>
              {error && <Problem text={error} />}
              <div className="flex justify-end">
                <button type="submit" className={primary} disabled={busy || !folder.trim()}>
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  开始粗剪
                </button>
              </div>
            </form>
          )}

          {state && ['running', 'waiting', 'done', 'failed', 'cancelled', 'interrupted'].includes(view) && (
            <>
              <ul className="space-y-1.5" aria-label="进度">
                {state.stages.map((s) => (
                  <li key={s.name} className="flex items-center gap-2">
                    {s.seconds !== undefined ? (
                      <Check className="w-3.5 h-3.5 text-gray-500" />
                    ) : view === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-gray-700" />
                    ) : (
                      <Circle className="w-3.5 h-3.5 text-gray-400" />
                    )}
                    <span className={s.seconds === undefined ? 'font-medium text-gray-900' : ''}>{stageLabel(s.name)}</span>
                  </li>
                ))}
              </ul>
              {view === 'running' && <p className="text-gray-500 truncate">已用 {clock(state.elapsedSec)}　{state.detail}</p>}
              {view === 'waiting' && (
                <p className="leading-relaxed">有 {state.questions.length} 个问题等你的 AI 回答。把提示词发给它，它写完答案后点「继续」。</p>
              )}
              {view === 'done' && (
                <p className="leading-relaxed">
                  做完了{state.keptSec !== undefined && state.footageSec ? `，${clock(state.footageSec)} 的素材保留了 ${clock(state.keptSec)}` : ''}。改了哪些字幕、哪些拿不准，都写在报告里。
                </p>
              )}
              {view === 'failed' && <Problem text={state.message} />}
              {view === 'cancelled' && <p>已取消。做完的步骤都留着，继续时不用重来。</p>}
              {view === 'interrupted' && <p>中途退出了。做完的步骤都留着，继续时不用重来。</p>}
              {error && <Problem text={error} />}
              <div className="flex flex-wrap justify-end gap-2">
                {view === 'running' ? (
                  <button className={secondary} disabled={busy} onClick={() => void act('cancel')}>
                    {busy ? '正在停止…' : '取消'}
                  </button>
                ) : (
                  <button className={`${secondary} mr-auto`} onClick={() => void act('forget')}>粗剪另一批</button>
                )}
                {view === 'waiting' && (
                  <button
                    className={secondary}
                    onClick={() => void navigator.clipboard.writeText(aiPrompt(state)).then(() => showToast('已复制，发给你的 AI'), () => setError('复制不了，请手动运行 jsoncut rough status'))}
                  >
                    <Copy className="w-3.5 h-3.5" />
                    复制给 AI
                  </button>
                )}
                {view === 'done' && state.report && (
                  <button className={secondary} onClick={() => onReveal(state.report!)}>报告在哪</button>
                )}
                {view === 'done' && state.project && (
                  <button className={primary} onClick={() => void onOpenProject(state.project!).then((ok) => ok && onClose())}>打开工程</button>
                )}
                {['waiting', 'failed', 'cancelled', 'interrupted'].includes(view) && (
                  <button className={primary} disabled={busy} onClick={() => void act('resume')}>继续</button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded-lg bg-gray-50 border border-gray-200 p-2.5">
      <TriangleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" />
      <p className="whitespace-pre-wrap break-words min-w-0 leading-relaxed">{text}</p>
    </div>
  );
}
