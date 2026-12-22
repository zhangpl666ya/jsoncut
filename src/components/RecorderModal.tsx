import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, Loader2, Mic, Monitor, Pause, Play, TriangleAlert, Video, Volume2, X } from 'lucide-react';
import { useDialogFocus } from '../hooks/useDialogFocus.ts';
import type { ActiveRecording, RecordOptions, RecordTarget } from '../hooks/useRecorder.ts';
import type { RecordableWindow, RecorderSupport } from '../types.ts';

export const RECORD_HOTKEY = 'Ctrl+Shift+F9';
const PAUSE_HOTKEY = 'Ctrl+Shift+F10';
const isWindows = () => /Windows/i.test(navigator.userAgent);

/** 缩略图先在后台加载好再替换，刷新时不闪；只加载滚动到可见区域的卡片 */
function WindowThumb({ id, tick, minimized }: { id: string; tick: number; minimized: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '80px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || loadingRef.current) return;
    loadingRef.current = true;
    const url = `/api/record/thumb?id=${encodeURIComponent(id)}&v=${tick}`;
    const img = new window.Image();
    img.onload = () => {
      loadingRef.current = false;
      setSrc(url);
      setFailed(false);
    };
    img.onerror = () => {
      loadingRef.current = false;
      setFailed(true);
    };
    img.src = url;
  }, [id, tick, visible]);

  return (
    <div ref={boxRef} className="aspect-video bg-gray-100 flex items-center justify-center overflow-hidden">
      {src ? (
        <img src={src} alt="" className="w-full h-full object-contain" />
      ) : (
        <div className="flex flex-col items-center gap-1 text-gray-400">
          <AppWindow className="w-6 h-6" />
          {failed && <span className="text-[11px] text-gray-500">{minimized ? '已最小化' : '暂无预览'}</span>}
        </div>
      )}
    </div>
  );
}

function Segmented<T extends string | number>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex bg-gray-100 p-0.5 rounded-lg text-xs shrink-0">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          aria-pressed={value === item.value}
          onClick={() => onChange(item.value)}
          className={`h-7 px-2.5 rounded-md whitespace-nowrap cursor-pointer transition-colors ${
            value === item.value ? 'bg-white text-gray-900 font-medium shadow-xs' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function CheckOption({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-gray-700 cursor-pointer whitespace-nowrap">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-3.5 h-3.5 accent-[#111827]"
      />
      {children}
    </label>
  );
}

interface RecorderModalProps {
  open: boolean;
  support: RecorderSupport | null;
  options: RecordOptions;
  onOptions: (patch: Partial<RecordOptions>) => void;
  onClose: () => void;
  onStartNative: (target: RecordTarget) => void;
  onStartBrowser: () => void;
}

export function RecorderModal({
  open,
  support,
  options,
  onOptions,
  onClose,
  onStartNative,
  onStartBrowser,
}: RecorderModalProps) {
  const dialogRef = useDialogFocus(open, onClose);
  const [mode, setMode] = useState<'window' | 'screen'>('window');
  const [viaBrowser, setViaBrowser] = useState(false);
  const [windows, setWindows] = useState<RecordableWindow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);

  const useBrowser = support !== null && (!support.native || viaBrowser);
  const listing = open && support !== null && !useBrowser && mode === 'window';

  useEffect(() => {
    if (!open) return;
    setViaBrowser(false);
    setQuery('');
  }, [open]);

  const loadWindows = useCallback(async () => {
    try {
      const res = await fetch('/api/record/windows');
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const next: RecordableWindow[] = data.windows ?? [];
      // 按原有顺序合并：系统返回的层级顺序一直在变，卡片不能跟着跳
      setWindows((prev) => {
        const byId = new Map(next.map((w) => [w.id, w]));
        const kept = (prev ?? []).flatMap((w) => byId.get(w.id) ?? []);
        const keptIds = new Set(kept.map((w) => w.id));
        return [...kept, ...next.filter((w) => !keptIds.has(w.id))];
      });
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!listing) return;
    let stopped = false;
    let timer = 0;
    let count = 0;
    const loop = async () => {
      await loadWindows();
      if (stopped) return;
      count += 1;
      // 抓图比列窗口贵得多，缩略图每 6 秒换一次
      setTick(Math.floor(count / 3));
      timer = window.setTimeout(() => void loop(), 2000);
    };
    void loop();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [listing, loadWindows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (windows ?? []).filter((w) => !q || `${w.title} ${w.process}`.toLowerCase().includes(q));
  }, [windows, query]);

  const selected = windows?.find((w) => w.id === selectedId) ?? null;
  const canStart = support !== null && (useBrowser || mode === 'screen' || selected !== null);

  if (!open) return null;

  const start = (target?: RecordTarget) => {
    onClose();
    if (useBrowser) onStartBrowser();
    else if (target) onStartNative(target);
    else if (mode === 'screen') onStartNative({ screen: true });
    else if (selected) onStartNative({ windowId: selected.id, title: selected.title });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px] flex items-center justify-center p-6 select-none jt-backdrop-in"
      onPointerDown={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="录屏"
        className="w-full max-w-3xl bg-white rounded-2xl border border-gray-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.14)] overflow-hidden flex flex-col max-h-[86vh] outline-none jt-dialog-in"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-red-50 text-red-600 flex items-center justify-center shrink-0">
              <Video className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-gray-900">录屏</div>
              <div className="text-xs text-gray-600 truncate">录完自动放进时间线</div>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭录屏弹窗"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {support === null ? (
          <div className="h-72 flex items-center justify-center gap-2 text-xs text-gray-600">
            <Loader2 className="w-4 h-4 animate-spin" />
            正在检查录屏能力…
          </div>
        ) : useBrowser ? (
          <div className="p-5 space-y-3.5">
            {!support.native && support.reason && (
              <div className="flex gap-2 px-3 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
                <TriangleAlert className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{support.reason}</span>
              </div>
            )}
            <div className="rounded-xl border border-gray-200 bg-[#F8FAFC] px-5 py-6 text-center space-y-1.5">
              <Monitor className="w-7 h-7 mx-auto text-gray-500" />
              <div className="text-[13px] font-semibold text-gray-900">用浏览器录制</div>
              <div className="text-xs text-gray-600">点「选择画面并录制」后，在系统弹窗里挑窗口、标签页或整个屏幕</div>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <CheckOption checked={options.systemAudio} onChange={(systemAudio) => onOptions({ systemAudio })}>
                <Volume2 className="w-3.5 h-3.5 text-gray-500" />
                系统声音
              </CheckOption>
              <CheckOption checked={options.mic} onChange={(mic) => onOptions({ mic })}>
                <Mic className="w-3.5 h-3.5 text-gray-500" />
                麦克风
              </CheckOption>
            </div>
            <div className="text-xs text-gray-500">系统声音需要在系统弹窗里同时勾选「分享音频」，部分窗口不支持。</div>
          </div>
        ) : (
          <>
            <div className="px-5 py-2.5 border-b border-gray-100 flex items-center justify-between gap-3">
              <Segmented
                label="录制范围"
                value={mode}
                onChange={setMode}
                items={[
                  { value: 'window', label: '窗口' },
                  { value: 'screen', label: '整个屏幕' },
                ]}
              />
              {mode === 'window' && (
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="搜索窗口"
                  placeholder="搜索窗口标题或程序名"
                  className="w-60 h-8 px-3 rounded-lg border border-gray-200 bg-gray-50/70 text-xs focus:bg-white focus:border-blue-500 focus:outline-none"
                />
              )}
            </div>
            <div className="h-[22rem] min-h-40 shrink overflow-y-auto p-4 bg-[#F8FAFC]">
              {mode === 'screen' ? (
                <div className="h-full rounded-xl border border-gray-200 bg-white flex flex-col items-center justify-center gap-2 text-center px-4">
                  <Monitor className="w-9 h-9 text-gray-500" />
                  <div className="text-[13px] font-semibold text-gray-900">录制主屏幕</div>
                  <div className="text-xs text-gray-600">屏幕上看得到的一切都会录进去，开始前请关掉不想出镜的内容</div>
                </div>
              ) : windows === null ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-gray-600">
                  {error ? (
                    <>
                      <span role="alert" className="text-red-700 text-center max-w-sm">读取窗口列表失败：{error}</span>
                      <button
                        onClick={() => void loadWindows()}
                        className="h-8 px-3 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 cursor-pointer"
                      >
                        重试
                      </button>
                    </>
                  ) : (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      正在查找可录制的窗口…
                    </>
                  )}
                </div>
              ) : filtered.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-gray-600">
                  {query ? '没有匹配的窗口，换个关键词试试' : '没有找到可录制的窗口，打开要录的程序后会自动出现'}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-3">
                  {filtered.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      aria-pressed={w.id === selectedId}
                      onClick={() => setSelectedId(w.id)}
                      onDoubleClick={() => start({ windowId: w.id, title: w.title })}
                      title={w.title}
                      className={`text-left rounded-xl border bg-white overflow-hidden cursor-pointer transition-shadow ${
                        w.id === selectedId
                          ? 'border-gray-900 ring-2 ring-gray-900'
                          : 'border-gray-200 hover:border-gray-400'
                      }`}
                    >
                      <WindowThumb id={w.id} tick={tick} minimized={w.minimized} />
                      <div className="px-2.5 py-2 border-t border-gray-100">
                        <div className="text-xs font-medium text-gray-900 truncate">{w.title}</div>
                        <div className="text-[11px] text-gray-500 truncate">
                          {w.process}
                          {w.minimized ? ' · 已最小化' : ` · ${w.width}×${w.height}`}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        <div className="px-5 py-3 border-t border-gray-200 space-y-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="flex items-center gap-2 text-xs text-gray-600">
              帧率
              <Segmented
                label="帧率"
                value={options.fps}
                onChange={(fps) => onOptions({ fps })}
                items={[
                  { value: 30 as const, label: '30' },
                  { value: 60 as const, label: '60' },
                ]}
              />
            </div>
            <div className="flex items-center gap-2 text-xs text-gray-600">
              录完放到
              <Segmented
                label="录完放到"
                value={options.insertAt}
                onChange={(insertAt) => onOptions({ insertAt })}
                items={[
                  { value: 'playhead' as const, label: '播放头' },
                  { value: 'end' as const, label: '时间线末尾' },
                ]}
              />
            </div>
            <CheckOption checked={options.cursor} onChange={(cursor) => onOptions({ cursor })}>
              录入鼠标
            </CheckOption>
            {!useBrowser && support?.extras && (
              <>
                <CheckOption checked={options.systemAudio} onChange={(systemAudio) => onOptions({ systemAudio })}>
                  <Volume2 className="w-3.5 h-3.5 text-gray-500" />
                  系统声音
                </CheckOption>
                <CheckOption checked={options.mic} onChange={(mic) => onOptions({ mic })}>
                  <Mic className="w-3.5 h-3.5 text-gray-500" />
                  麦克风
                </CheckOption>
                <CheckOption checked={options.ball} onChange={(ball) => onOptions({ ball })}>
                  悬浮球
                </CheckOption>
              </>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs text-gray-500 min-w-0">
              {support?.native && !viaBrowser ? (
                <>
                  {isWindows() && (
                    <span>
                      {RECORD_HOTKEY} 停止，{PAUSE_HOTKEY} 暂停 / 继续
                      {support.extras && options.ball && '，录制中可在悬浮球上开关麦克风'} ·{' '}
                    </span>
                  )}
                  <button
                    onClick={() => setViaBrowser(true)}
                    className="text-blue-700 hover:underline cursor-pointer"
                  >
                    {support.extras ? '录不到画面？改用浏览器方式' : '带声音录制（浏览器方式）'}
                  </button>
                </>
              ) : support?.native ? (
                <button onClick={() => setViaBrowser(false)} className="text-blue-700 hover:underline cursor-pointer">
                  返回窗口录制
                </button>
              ) : null}
            </div>
            <button
              onClick={() => start()}
              disabled={!canStart}
              className="h-9 px-4 rounded-lg bg-[#111827] hover:bg-[#1F2937] disabled:opacity-40 disabled:pointer-events-none text-white text-xs font-medium flex items-center gap-2 shrink-0 cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-red-500" />
              {useBrowser ? '选择画面并录制' : '开始录制'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function RecordCountdown({ value, onCancel }: { value: number; onCancel: () => void }) {
  const ref = useDialogFocus(true, onCancel);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alertdialog"
      aria-label="即将开始录制"
      className="fixed inset-0 z-[70] bg-[#111827]/55 flex flex-col items-center justify-center gap-6 select-none outline-none jt-backdrop-in"
    >
      <div
        key={value}
        aria-live="assertive"
        className="w-32 h-32 rounded-full bg-white text-gray-900 text-6xl font-semibold font-mono-num flex items-center justify-center shadow-2xl jt-dialog-in"
      >
        {value}
      </div>
      <button
        onClick={onCancel}
        className="h-9 px-4 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium cursor-pointer"
      >
        取消（Esc）
      </button>
    </div>
  );
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  return `${mm}:${String(total % 60).padStart(2, '0')}`;
}

/** 顶栏里的录制状态条。计时放在这里走，避免每半秒重渲染整个编辑器 */
export function RecordingPill({
  recording,
  onPause,
  onStop,
}: {
  recording: ActiveRecording;
  onPause: () => void;
  onStop: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const saving = recording.phase === 'saving';
  const { paused } = recording;
  const hotkey = recording.native && isWindows();
  const elapsed = recording.elapsedSec * 1000 + (paused ? 0 : Math.max(0, now - recording.since));

  return (
    <div
      data-no-drag
      className={`flex items-center gap-2 h-8 pl-3 pr-1 rounded-full border text-xs min-w-0 jt-backdrop-in ${
        paused && !saving ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-red-50 border-red-200 text-red-900'
      }`}
      title={`${paused ? '已暂停' : '正在录制'}：${recording.title}${
        hotkey ? `\n${RECORD_HOTKEY} 停止，${PAUSE_HOTKEY} 暂停 / 继续` : ''
      }`}
    >
      {saving ? (
        <>
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span role="status" className="pr-2 whitespace-nowrap">正在保存录屏…</span>
        </>
      ) : (
        <>
          <span className={`w-2 h-2 rounded-full shrink-0 ${paused ? 'bg-amber-500' : 'bg-red-600 animate-pulse'}`} />
          <span className={paused ? 'whitespace-nowrap' : 'sr-only'} role="status">
            {paused ? '已暂停' : '正在录制'}
          </span>
          <span className="font-mono-num font-semibold tabular-nums">{formatElapsed(elapsed)}</span>
          <span className="truncate min-w-0 max-w-[200px] opacity-85 hidden lg:block">{recording.title}</span>
          {hotkey && <span className="hidden 2xl:block whitespace-nowrap opacity-75">{RECORD_HOTKEY}</span>}
          {recording.canPause && (
            <button
              onClick={onPause}
              className="h-6 px-2.5 rounded-full bg-white border border-gray-300 hover:bg-gray-50 text-gray-800 text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              {paused ? '继续' : '暂停'}
            </button>
          )}
          <button
            onClick={onStop}
            aria-label="停止录制"
            className="h-6 px-2.5 rounded-full bg-red-600 hover:bg-red-700 text-white text-[11px] font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <span className="w-2 h-2 rounded-[2px] bg-white" />
            停止
          </button>
        </>
      )}
    </div>
  );
}
