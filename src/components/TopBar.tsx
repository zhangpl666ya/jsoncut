import { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Bot,
  Captions,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  Keyboard,
  PanelLeft,
  Redo2,
  Settings2,
  Sparkles,
  Undo2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { RecordingPill } from './RecorderModal.tsx';
import type { ActiveRecording } from '../hooks/useRecorder.ts';
import type { ExportJobState, ExportPreset, ProjectData } from '../types.ts';

interface CapCutTarget {
  id: 'capcut' | 'jianying';
  name: string;
  rootDir: string;
  exists: boolean;
}

interface TopBarProps {
  project: ProjectData;
  projectPath: string;
  connected: boolean;
  saving: boolean;
  exportProgress: number | null;
  exportJob?: ExportJobState | null;
  lastExportPath: string | null;
  canUndo: boolean;
  canRedo: boolean;
  isMaximized?: boolean;
  assetsOpen: boolean;
  onToggleAssets: () => void;
  onOpenProjectHub: () => void;
  onOpenProjectSettings: () => void;
  onOpenShortcuts?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenPath: (path: string) => Promise<boolean>;
  onRequestNativeOpen?: () => void;
  onExportMp4: (preset: ExportPreset) => void;
  onCancelExport?: () => void;
  onExportCapCut: (target: 'capcut' | 'jianying') => void;
  onSendToJsonSound: () => void;
  onRevealPath: (path: string) => void;
  recording: ActiveRecording | null;
  onOpenRecorder: () => void;
  onPauseRecording: () => void;
  onStopRecording: () => void;
  agentsPending: boolean;
  onOpenAgents: () => void;
  onImportSubtitles: (file: File) => void;
  onExportSrt: () => void;
}

const EXPORT_PRESETS: Array<{ id: ExportPreset; label: string; desc: string }> = [
  { id: 'draft', label: '草稿快出', desc: '720p · 极速编码' },
  { id: 'standard', label: '标准成片', desc: '原分辨率 · 均衡画质' },
  { id: 'high', label: '高画质', desc: '原分辨率 · CRF 16' },
];

export function TopBar({
  project,
  projectPath,
  connected,
  saving,
  exportProgress,
  exportJob,
  lastExportPath,
  canUndo,
  canRedo,
  isMaximized = false,
  assetsOpen,
  onToggleAssets,
  onOpenProjectHub,
  onOpenProjectSettings,
  onOpenShortcuts,
  onUndo,
  onRedo,
  onOpenPath,
  onRequestNativeOpen,
  onExportMp4,
  onCancelExport,
  onExportCapCut,
  onSendToJsonSound,
  onRevealPath,
  recording,
  onOpenRecorder,
  onPauseRecording,
  onStopRecording,
  agentsPending,
  onOpenAgents,
  onImportSubtitles,
  onExportSrt,
}: TopBarProps) {
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(projectPath);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [preset, setPreset] = useState<ExportPreset>('standard');
  const [capCutTargets, setCapCutTargets] = useState<CapCutTarget[]>([]);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const isDesktop = Boolean(window.chrome?.webview);
  void onRequestNativeOpen;

  const isExporting = exportJob ? exportJob.status === 'running' : exportProgress !== null;
  const activePercent = Math.max(
    0,
    Math.min(100, Math.round(exportJob?.percent ?? exportProgress ?? 0))
  );
  const activeStageLabel = exportJob?.stageLabel || '渲染编码 MP4';

  useEffect(() => {
    if (isExporting && exportMenuOpen) {
      setExportMenuOpen(false);
    }
  }, [isExporting, exportMenuOpen]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    fetch('/api/capcut/targets')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.targets && setCapCutTargets(d.targets))
      .catch(() => {});

    const onOutside = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onOutside);
    return () => window.removeEventListener('pointerdown', onOutside);
  }, [exportMenuOpen]);

  const submitPath = async () => {
    if (!pathDraft.trim()) {
      setEditingPath(false);
      return;
    }
    const ok = await onOpenPath(pathDraft.trim());
    if (ok) setEditingPath(false);
  };

  const handleTitlebarPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!isDesktop || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, a, [data-no-drag]')) return;

    if (e.detail === 2) {
      window.chrome?.webview?.postMessage({ type: 'window-maximize' });
    } else {
      window.chrome?.webview?.postMessage({ type: 'window-drag' });
    }
  };

  return (
    <header
      onPointerDown={handleTitlebarPointerDown}
      // 录制中顶栏要盖在任何弹窗之上，停止按钮随时点得到
      className={`h-12 shrink-0 bg-white border-b border-gray-200/85 pl-4 pr-2.5 flex items-center justify-between gap-2 lg:gap-4 select-none relative ${
        recording ? 'z-[60]' : 'z-40'
      }`}
    >
      {/* Left: Zen Brand + Project Switcher + Subtle Sync Dot */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          onClick={onOpenProjectHub}
          aria-label="切换或管理工程"
          className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-gray-100/90 transition-colors min-w-0 cursor-pointer"
          title={`切换或新建工程\n当前文件: ${projectPath}\n规格: ${project.meta.width}×${project.meta.height} · ${project.meta.fps}fps`}
        >
          <img
            src="/icon.png"
            alt="JsonCut"
            className="w-6 h-6 rounded-md shadow-xs border border-gray-200/80 object-cover pointer-events-none shrink-0"
          />
          <span className="font-semibold text-[13px] tracking-tight text-gray-900 truncate max-w-[130px] lg:max-w-[260px]">
            {project.meta.title || 'JsonCut'}
          </span>
          <span
            className={`w-2 h-2 rounded-full shrink-0 transition-colors ${
              !connected ? 'bg-gray-400' : saving ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
            }`}
            title={!connected ? '重连中' : saving ? '同步中' : '实时热同步已连接'}
          />
          <ChevronDown className="w-3.5 h-3.5 text-gray-500 shrink-0" />
        </button>

        <button
          onClick={onToggleAssets}
          aria-label={assetsOpen ? '收起素材库' : '展开素材库'}
          aria-pressed={assetsOpen}
          className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
            assetsOpen
              ? 'bg-gray-900 text-white'
              : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
          }`}
          title="展开 / 收起左侧素材库"
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <button
          onClick={onOpenProjectSettings}
          aria-label="工程设置"
          className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors shrink-0 cursor-pointer"
          title={`工程设置 (${project.meta.width}×${project.meta.height} · ${project.meta.fps}fps)`}
        >
          <Settings2 className="w-3.5 h-3.5" />
          <span className="hidden xl:inline font-mono-num text-[11px]">
            {project.meta.width}×{project.meta.height} · {project.meta.fps}fps
          </span>
        </button>

        {editingPath && (
          <div className="flex items-center gap-1.5" data-no-drag>
            <input
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitPath();
                if (e.key === 'Escape') setEditingPath(false);
              }}
              placeholder="输入本地 project.json 路径..."
              autoFocus
              className="w-72 text-xs font-mono-num px-2.5 py-1 rounded-md border border-blue-400 bg-white focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <button
              onClick={() => void submitPath()}
              className="p-1 rounded-md bg-gray-900 text-white hover:bg-gray-800 cursor-pointer"
              title="打开"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setEditingPath(false)}
              className="p-1 rounded-md text-gray-500 hover:bg-gray-100 cursor-pointer"
              title="取消"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Center: Clean Draggable Whitespace（录制中显示状态条） */}
      <div className="flex-1 flex justify-center min-w-0">
        {recording && <RecordingPill recording={recording} onPause={onPauseRecording} onStop={onStopRecording} />}
      </div>

      {/* Right: Undo/Redo + Export Popover + Frameless Window Controls */}
      <div className="flex items-center gap-1 shrink-0">
        {onOpenShortcuts && (
          <button
            onClick={onOpenShortcuts}
            aria-label="查看快捷键"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer"
            title="快捷键 (?)"
          >
            <Keyboard className="w-4 h-4" />
          </button>
        )}
        <button
          onClick={onOpenAgents}
          aria-label={agentsPending ? '接入 AI（检测到尚未接入的 AI）' : '接入 AI'}
          className="relative w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer"
          title={agentsPending ? '接入 AI：检测到尚未接入的 AI' : '接入 AI'}
        >
          <Bot className="w-4 h-4" />
          {agentsPending && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white" />
          )}
        </button>
        <button
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="撤销"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          title="撤销 (Ctrl+Z)"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="重做"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        <div className="h-4 w-px bg-gray-200 mx-1" />

        {!recording && (
          <button
            onClick={onOpenRecorder}
            className="h-8 px-3 mr-1 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 text-xs font-medium text-gray-800 flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
            title="录屏 (R)"
          >
            <Video className="w-3.5 h-3.5" />
            <span>录屏</span>
          </button>
        )}

        {/* Sleek Export Status Pill or Popover Trigger */}
        <div className="relative" ref={exportMenuRef} data-no-drag>
          {isExporting ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 h-8 pl-3 pr-1.5 rounded-lg bg-[#111827] text-white text-xs shadow-xs"
            >
              <span className={`text-[11px] font-medium text-gray-200 whitespace-nowrap ${recording ? 'hidden xl:inline' : ''}`}>
                {activeStageLabel}
              </span>
              <div
                className="w-20 h-1.5 rounded-full bg-white/20 overflow-hidden shrink-0"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={activePercent}
              >
                <div
                  className="h-full bg-emerald-400 rounded-full transition-[width] duration-200 ease-out"
                  style={{ width: `${activePercent}%` }}
                />
              </div>
              <span className="font-mono-num tabular-nums text-[11px] font-semibold min-w-[30px] text-right">
                {activePercent}%
              </span>
              <button
                type="button"
                onClick={onCancelExport}
                aria-label="取消导出"
                title="取消导出"
                className="h-6 px-2 rounded-md bg-white/12 hover:bg-red-500 text-white text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
                <span>取消</span>
              </button>
            </div>
          ) : (
            <button
              onClick={() => setExportMenuOpen((o) => !o)}
              aria-label="打开导出菜单"
              aria-expanded={exportMenuOpen}
              className="flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#111827] hover:bg-[#1F2937] text-white text-xs font-medium shadow-xs transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
          )}

          <input
            ref={subtitleInputRef}
            type="file"
            accept=".srt,.vtt"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              setExportMenuOpen(false);
              if (file) onImportSubtitles(file);
            }}
          />

          {exportMenuOpen && (
            <div className="absolute right-0 top-10 w-72 bg-white rounded-xl border border-gray-200/95 shadow-[0_16px_44px_rgba(15,23,42,0.14)] p-3.5 space-y-3.5 z-50 max-h-[calc(100vh-4rem)] overflow-y-auto jt-pop-in">
              {/* MP4 Export Section */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-gray-900">
                  渲染导出 MP4
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {EXPORT_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setPreset(p.id)}
                      className={`px-2 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        preset === p.id
                          ? 'bg-gray-900 border-gray-900 text-white'
                          : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                      }`}
                    >
                      <div className="text-xs font-medium">{p.label}</div>
                      <div
                        className={`text-xs mt-0.5 ${
                          preset === p.id ? 'text-gray-200' : 'text-gray-600'
                        }`}
                      >
                        {p.desc.split(' · ')[0]}
                      </div>
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExportMp4(preset);
                  }}
                  className="w-full py-2 rounded-lg bg-[#111827] hover:bg-[#1F2937] text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>开始渲染 MP4</span>
                </button>
              </div>

              {/* 字幕文件 */}
              <div className="pt-3 border-t border-gray-100 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
                  <Captions className="w-3.5 h-3.5 text-amber-600" />
                  <span>字幕文件</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => {
                      setExportMenuOpen(false);
                      onExportSrt();
                    }}
                    className="px-2 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出字幕 SRT
                  </button>
                  <button
                    onClick={() => subtitleInputRef.current?.click()}
                    className="px-2 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    导入 SRT / VTT
                  </button>
                </div>
              </div>

              {/* CapCut / Jianying Draft Bridge */}
              <div className="pt-3 border-t border-gray-100 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
                  <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                  <span>导入到 CapCut 精修</span>
                </div>
                <div className="space-y-1.5">
                  {capCutTargets.length === 0 ? (
                    <div className="px-2.5 py-2 rounded-lg bg-gray-50 text-xs text-gray-600 text-center">
                      未检测到本机 CapCut 草稿目录
                    </div>
                  ) : (
                    capCutTargets.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => {
                          setExportMenuOpen(false);
                          onExportCapCut(t.id);
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-xs font-medium text-gray-700 flex items-center justify-between transition-colors cursor-pointer"
                      >
                        <span>生成 {t.name} 多轨草稿</span>
                        <span className="text-xs text-emerald-700 font-medium">已就绪</span>
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* Reverse Bridge: JsonCut -> JsonSound Original Scoring */}
              <div className="pt-3 border-t border-gray-100 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
                  <AudioLines className="w-3.5 h-3.5 text-emerald-600" />
                  <span>反向协同 JsonSound</span>
                </div>
                <button
                  onClick={() => {
                    setExportMenuOpen(false);
                    onSendToJsonSound();
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white hover:bg-emerald-50 hover:border-emerald-200 hover:text-emerald-800 text-xs font-medium text-gray-700 flex items-center justify-between transition-colors cursor-pointer"
                >
                  <span>发给 JsonSound 踩点编曲</span>
                  <span className="text-xs text-gray-500">出动作点</span>
                </button>
              </div>

              {/* Quick Reveal Last Export */}
              {lastExportPath && (
                <div className="pt-2.5 border-t border-gray-100">
                  <button
                    onClick={() => {
                      onRevealPath(lastExportPath);
                      setExportMenuOpen(false);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs text-blue-700 hover:bg-blue-50 flex items-center justify-center gap-1.5 font-medium cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>打开上次导出位置</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {isDesktop && (
          <>
            <div className="h-4 w-px bg-gray-200 ml-2 mr-1" />
            <div className="flex items-center gap-0.5" data-no-drag>
              <button
                onClick={() => window.chrome?.webview?.postMessage({ type: 'window-minimize' })}
                aria-label="最小化窗口"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer"
                title="最小化"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M1.5 5H8.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
                </svg>
              </button>
              <button
                onClick={() => window.chrome?.webview?.postMessage({ type: 'window-maximize' })}
                aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer"
                title={isMaximized ? '还原窗口' : '最大化'}
              >
                {isMaximized ? (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <rect x="1.5" y="3" width="5.5" height="5.5" rx="1" stroke="currentColor" strokeWidth="1.15" />
                    <path d="M3.5 3V2.2C3.5 1.81 3.81 1.5 4.2 1.5H7.8C8.19 1.5 8.5 1.81 8.5 2.2V5.8C8.5 6.19 8.19 6.5 7.8 6.5H7" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <rect x="1.75" y="1.75" width="6.5" height="6.5" rx="1.2" stroke="currentColor" strokeWidth="1.2" />
                  </svg>
                )}
              </button>
              <button
                onClick={() => window.chrome?.webview?.postMessage({ type: 'window-close' })}
                aria-label="关闭窗口"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-white hover:bg-red-500 transition-colors cursor-pointer"
                title="关闭"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M2 2L8 8M8 2L2 8" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
