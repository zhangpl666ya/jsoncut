import { useRef } from 'react';
import { Download, Upload } from 'lucide-react';
import { CAPTION_PRESETS, type CaptionPreset } from '../utils/captionPresets.ts';
import { captionBoxStyle } from '../utils/captionStyle.ts';

export function TextPanel({
  onAddText,
  onImportSubtitles,
  onExportSrt,
}: {
  onAddText: (preset: CaptionPreset) => void;
  onImportSubtitles: (file: File) => void;
  onExportSrt: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(CAPTION_PRESETS) as CaptionPreset[]).map((id) => {
          const { label, style } = CAPTION_PRESETS[id];
          return (
            <button
              key={id}
              type="button"
              onClick={() => onAddText(id)}
              title={`在播放头处添加：${label}`}
              className="group text-left cursor-pointer"
            >
              <span className="h-16 rounded-lg border border-gray-200 group-hover:border-blue-500 bg-linear-to-br from-slate-300 to-slate-500 flex items-center justify-center overflow-hidden">
                <span className="whitespace-nowrap" style={{ ...captionBoxStyle(style, id === 'title' ? 0.22 : 0.3), padding: '2px 7px' }}>
                  文字
                </span>
              </span>
              <span className="mt-1 block text-center text-xs text-gray-600 group-hover:text-gray-900">{label}</span>
            </button>
          );
        })}
      </div>
      <div className="pt-3 border-t border-gray-100 space-y-1.5">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="w-full h-8 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs text-gray-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Upload className="w-3.5 h-3.5" />
          导入字幕（SRT / VTT）
        </button>
        <button
          type="button"
          onClick={onExportSrt}
          className="w-full h-8 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs text-gray-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          导出字幕 SRT
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".srt,.vtt"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onImportSubtitles(file);
          }}
        />
      </div>
    </div>
  );
}
