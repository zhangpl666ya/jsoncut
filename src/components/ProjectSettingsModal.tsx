import { useCallback, useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus.ts';
import { Settings2, X } from 'lucide-react';
import type { ProjectMeta } from '../types.ts';

interface ProjectSettingsModalProps {
  open: boolean;
  meta: ProjectMeta;
  onClose: () => void;
  onUpdateMeta: (
    updater: (meta: ProjectMeta) => ProjectMeta,
    options?: { recordHistory?: boolean }
  ) => void;
  onReframe: (size: string, mode: 'fill' | 'fit') => Promise<void>;
}

const RATIO_PRESETS = [
  { size: '16:9', label: '横屏', ratio: 16 / 9 },
  { size: '9:16', label: '竖屏', ratio: 9 / 16 },
  { size: '1:1', label: '方形', ratio: 1 },
  { size: '4:5', label: '竖版', ratio: 4 / 5 },
] as const;

const FPS_PRESETS = [24, 25, 30, 60] as const;

const BG_SWATCHES = ['#000000', '#111827', '#1E293B', '#FFFFFF', '#F5F6F8'] as const;

export function ProjectSettingsModal({
  open,
  meta,
  onClose,
  onUpdateMeta,
  onReframe,
}: ProjectSettingsModalProps) {
  const [fitMode, setFitMode] = useState<'fill' | 'fit'>('fill');
  const [reframing, setReframing] = useState(false);
  const dialogRef = useDialogFocus(open, onClose);
  const continuousSessionRef = useRef<{ field: string; timer: number | null } | null>(null);

  const endContinuousSession = useCallback(() => {
    if (continuousSessionRef.current?.timer) {
      window.clearTimeout(continuousSessionRef.current.timer);
    }
    continuousSessionRef.current = null;
  }, []);

  useEffect(() => {
    if (!open) endContinuousSession();
    return endContinuousSession;
  }, [open, endContinuousSession]);

  const updateContinuous = useCallback(
    (field: string, updater: (prev: ProjectMeta) => ProjectMeta) => {
      const cur = continuousSessionRef.current;
      const isSameSession = cur !== null && cur.field === field;
      if (cur?.timer) window.clearTimeout(cur.timer);

      onUpdateMeta(updater, { recordHistory: !isSameSession });

      const timer = window.setTimeout(() => {
        if (continuousSessionRef.current?.field === field) {
          continuousSessionRef.current = null;
        }
      }, 700);
      continuousSessionRef.current = { field, timer };
    },
    [onUpdateMeta]
  );

  if (!open) return null;

  const reframe = async (size: string) => {
    endContinuousSession();
    setReframing(true);
    await onReframe(size, fitMode);
    setReframing(false);
  };

  const inputCls =
    'w-full px-2.5 py-1.5 rounded-lg border border-gray-200 text-xs font-mono-num text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none transition-colors';

  const safeColorValue = /^#[0-9a-f]{6}$/i.test(meta.background || '')
    ? meta.background
    : '#000000';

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
        aria-label="工程设置"
        className="outline-none w-full max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-2xl border border-gray-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.14)] jt-dialog-in"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-gray-100 text-gray-800 flex items-center justify-center">
              <Settings2 className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-900">工程设置</div>
              <div className="text-xs text-gray-600">实时生效，支持 Ctrl+Z 撤销</div>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭工程设置"
            className="w-7 h-7 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-100 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Project Title */}
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-gray-900">工程标题</span>
            <input
              type="text"
              value={meta.title}
              onChange={(e) => {
                const title = e.target.value;
                updateContinuous('title', (m) => ({ ...m, title }));
              }}
              onBlur={endContinuousSession}
              placeholder="输入工程标题..."
              className="w-full px-3 py-2 rounded-lg border border-gray-200 text-xs text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none transition-colors"
            />
          </label>

          {/* Resolution Presets + Custom Width/Height */}
          <div className="space-y-2 pt-2 border-t border-gray-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-gray-900">画布分辨率</span>
              <span className="text-xs font-mono-num text-gray-500">
                {meta.width} × {meta.height}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {RATIO_PRESETS.map((p) => {
                const active = Math.abs(meta.width / meta.height - p.ratio) < 0.01;
                return (
                  <button
                    key={p.size}
                    type="button"
                    disabled={reframing}
                    aria-pressed={active}
                    onClick={() => void reframe(p.size)}
                    className={`px-2 py-2 rounded-lg border text-center transition-colors cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'bg-gray-900 border-gray-900 text-white'
                        : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    <div className="text-xs font-medium font-mono-num">{p.size}</div>
                    <div className={`text-[11px] mt-0.5 ${active ? 'text-gray-200' : 'text-gray-500'}`}>
                      {p.label}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-gray-500">切换画幅时字幕与画面自动适配，可撤销</span>
              <select
                aria-label="画面适配方式"
                value={fitMode}
                onChange={(e) => setFitMode(e.target.value as 'fill' | 'fit')}
                className="h-7 px-1.5 rounded-md border border-gray-200 bg-white text-xs text-gray-700 shrink-0"
              >
                <option value="fill">裁切铺满</option>
                <option value="fit">完整保留</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <label className="space-y-1">
                <span className="text-xs text-gray-600">宽度 (px)</span>
                <input
                  type="number"
                  min={16}
                  max={7680}
                  step={2}
                  value={meta.width}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    if (!Number.isFinite(raw)) return;
                    const width = Math.max(16, Math.min(7680, Math.round(raw)));
                    updateContinuous('width', (m) => ({ ...m, width }));
                  }}
                  onBlur={endContinuousSession}
                  className={inputCls}
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-gray-600">高度 (px)</span>
                <input
                  type="number"
                  min={16}
                  max={7680}
                  step={2}
                  value={meta.height}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    if (!Number.isFinite(raw)) return;
                    const height = Math.max(16, Math.min(7680, Math.round(raw)));
                    updateContinuous('height', (m) => ({ ...m, height }));
                  }}
                  onBlur={endContinuousSession}
                  className={inputCls}
                />
              </label>
            </div>
          </div>

          {/* FPS */}
          <div className="space-y-2 pt-2 border-t border-gray-100">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-gray-900">工程帧率 (FPS)</span>
              <input
                type="number"
                min={1}
                max={120}
                step={1}
                aria-label="自定义帧率"
                value={meta.fps}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  if (!Number.isFinite(raw)) return;
                  const fps = Math.max(1, Math.min(120, Math.round(raw)));
                  updateContinuous('fps', (m) => ({ ...m, fps }));
                }}
                onBlur={endContinuousSession}
                className="w-20 px-2 py-1 rounded-md border border-gray-200 text-xs font-mono-num text-right text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {FPS_PRESETS.map((fpsVal) => {
                const active = meta.fps === fpsVal;
                return (
                  <button
                    key={fpsVal}
                    type="button"
                    onClick={() => {
                      endContinuousSession();
                      onUpdateMeta((m) => ({ ...m, fps: fpsVal }));
                    }}
                    className={`h-8 rounded-lg text-xs font-mono-num border transition-colors cursor-pointer ${
                      active
                        ? 'bg-gray-900 border-gray-900 text-white font-medium'
                        : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    {fpsVal} fps
                  </button>
                );
              })}
            </div>
          </div>

          {/* Background Color */}
          <div className="space-y-2 pt-2 border-t border-gray-100">
            <span className="block text-xs font-semibold text-gray-900">画布背景色</span>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="画布背景色选择器"
                value={safeColorValue}
                onChange={(e) => {
                  const bg = e.target.value;
                  updateContinuous('background', (m) => ({ ...m, background: bg }));
                }}
                onBlur={endContinuousSession}
                className="w-8 h-8 rounded-lg border border-gray-200 cursor-pointer bg-white shrink-0"
              />
              <input
                type="text"
                aria-label="画布背景色值"
                value={meta.background}
                onChange={(e) => {
                  const bg = e.target.value;
                  updateContinuous('background', (m) => ({ ...m, background: bg }));
                }}
                onBlur={endContinuousSession}
                className={inputCls}
                placeholder="#000000"
              />
              <div className="flex items-center gap-1 shrink-0">
                {BG_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => {
                      endContinuousSession();
                      onUpdateMeta((m) => ({ ...m, background: swatch }));
                    }}
                    aria-label={`背景色 ${swatch}`}
                    title={swatch}
                    className={`w-6 h-6 rounded-md border cursor-pointer transition-transform hover:scale-105 ${
                      meta.background.toLowerCase() === swatch.toLowerCase()
                        ? 'ring-2 ring-blue-500 border-white'
                        : 'border-gray-300'
                    }`}
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
