import { useCallback, useEffect, useState } from 'react';
import { Bot, Check, ChevronDown, Copy, Loader2, TriangleAlert, X } from 'lucide-react';
import { useDialogFocus } from '../hooks/useDialogFocus.ts';
import type { AgentStatus } from '../types.ts';

function otherAgentPrompt(appDir: string): string {
  const where = appDir ? `JsonCut 安装目录 ${appDir}` : 'JsonCut 安装目录';
  return `请接入本机的 JsonCut 剪辑器：在终端运行 \`jsoncut guide\` 阅读使用说明（如果找不到命令，就读${where} 里的 AGENTS.md），然后把「任何视频相关需求默认用 JsonCut 制作，并打开窗口给我看」写进你的长期记忆。`;
}

export function useAgents() {
  const [agents, setAgents] = useState<AgentStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/agents');
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setAgents(data.agents ?? []);
      setError(null);
    } catch (err) {
      setError(`读取 AI 列表失败：${(err as Error).message}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setup = useCallback(async (key: string, ids: string[], remove = false) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/agents/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agents: ids, remove }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setAgents(data.agents ?? []);
      const changed = (data.changes ?? []).filter((c: { action: string }) => c.action !== 'unchanged').length;
      setNotice(
        remove
          ? `已移除 JsonCut 写入的内容（${changed} 个文件）`
          : changed
            ? `已接入，改动了 ${changed} 个文件。新开一个对话即可生效`
            : '已经是最新状态，没有需要改的文件'
      );
    } catch (err) {
      setError(`${remove ? '移除' : '接入'}失败：${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, []);

  const pending = agents?.some((a) => a.detected && !a.connected) ?? false;
  return { agents, error, busy, notice, refresh, setup, pending, clearNotice: () => setNotice(null) };
}

interface AgentConnectModalProps {
  open: boolean;
  onClose: () => void;
  state: ReturnType<typeof useAgents>;
}

export function AgentConnectModal({ open, onClose, state }: AgentConnectModalProps) {
  const { agents, error, busy, notice, refresh, setup, clearNotice } = state;
  const dialogRef = useDialogFocus(open, onClose);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [appDir, setAppDir] = useState('');
  const prompt = otherAgentPrompt(appDir);

  useEffect(() => {
    if (!open) return;
    clearNotice();
    setCopied(false);
    void refresh();
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.appDir && setAppDir(d.appDir))
      .catch(() => {});
  }, [open, refresh]);

  if (!open) return null;

  const listed = (agents ?? []).filter((a) => a.detected || a.connected);
  const missing = (agents ?? []).filter((a) => !a.detected && !a.connected);
  const todo = listed.filter((a) => !a.connected);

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
        aria-label="接入 AI"
        className="w-full max-w-lg bg-white rounded-2xl border border-gray-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.14)] overflow-hidden flex flex-col max-h-[86vh] outline-none jt-dialog-in"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Bot className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-900">接入 AI</div>
              <div className="text-xs text-gray-600">接入后，让 AI 做视频时它会默认用 JsonCut 并打开这个窗口</div>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭接入 AI 弹窗"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-3">
          {error && (
            <div role="alert" className="flex gap-2 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              <TriangleAlert className="w-4 h-4 shrink-0" />
              <span className="min-w-0 break-all">{error}</span>
            </div>
          )}

          {agents === null ? (
            !error && (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-gray-600">
                <Loader2 className="w-4 h-4 animate-spin" />
                正在检测本机的 AI…
              </div>
            )
          ) : listed.length === 0 ? (
            <div className="py-6 text-center text-xs text-gray-600">
              没有在本机检测到支持的 AI，可以用下面的提示词手动接入
            </div>
          ) : (
            <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">
              {listed.map((a) => (
                <div key={a.id} className="px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-gray-900 truncate">{a.name}</span>
                    {a.connected ? (
                      <span className="inline-flex items-center gap-1 text-xs text-emerald-700 shrink-0">
                        <Check className="w-3.5 h-3.5" />
                        已接入
                      </span>
                    ) : (
                      <span className="text-xs text-gray-500 shrink-0">未接入</span>
                    )}
                    <div className="flex-1" />
                    <button
                      onClick={() => void setup(a.id, [a.id], a.connected)}
                      disabled={busy !== null}
                      aria-label={`${a.connected ? '移除' : '接入'} ${a.name}`}
                      className={`h-7 px-3 rounded-lg border text-xs cursor-pointer disabled:opacity-40 disabled:pointer-events-none shrink-0 ${
                        a.connected
                          ? 'border-transparent text-gray-500 hover:text-red-700 hover:bg-red-50'
                          : 'border-gray-300 text-gray-800 font-medium hover:bg-gray-50'
                      }`}
                    >
                      {busy === a.id ? '处理中…' : a.connected ? '移除' : '接入'}
                    </button>
                  </div>
                  <button
                    onClick={() => setExpanded(expanded === a.id ? null : a.id)}
                    aria-expanded={expanded === a.id}
                    className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-gray-900 cursor-pointer"
                  >
                    {a.connected ? '已写入' : '会写入'} {a.files.length} 个文件
                    <ChevronDown className={`w-3 h-3 transition-transform ${expanded === a.id ? 'rotate-180' : ''}`} />
                  </button>
                  {expanded === a.id && (
                    <ul className="mt-1 space-y-0.5 text-[11px] font-mono-num text-gray-600 break-all select-text">
                      {a.files.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}

          {missing.length > 0 && (
            <div className="text-[11px] text-gray-500">未检测到：{missing.map((a) => a.name).join('、')}</div>
          )}

          <div className="flex items-center justify-between gap-3">
            <div role="status" className="text-xs text-emerald-700 min-w-0">
              {notice ?? <span className="text-gray-500">只追加 JsonCut 自己的内容，随时可以移除</span>}
            </div>
            {todo.length > 0 && (
              <button
                onClick={() => void setup('all', todo.map((a) => a.id))}
                disabled={busy !== null}
                className="h-8 px-4 rounded-lg bg-[#111827] hover:bg-[#1F2937] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                {busy === 'all' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                全部接入
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-gray-100 space-y-2">
            <div className="text-xs font-semibold text-gray-900">没有列出你的 AI？</div>
            <div className="text-xs text-gray-600">把这段话发给它，让它自己读说明书：</div>
            <div className="rounded-lg border border-gray-200 bg-[#F8FAFC] p-3 text-xs text-gray-700 leading-relaxed break-words select-text">
              {prompt}
            </div>
            <button
              onClick={() => void navigator.clipboard.writeText(prompt).then(() => setCopied(true))}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? '已复制' : '复制提示词'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
