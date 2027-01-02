import { Bot, Clapperboard, Upload, Video } from 'lucide-react';

interface EmptyStateProps {
  onImport: () => void;
  onRecord: () => void;
  onRoughCut: () => void;
  onCopyPrompt: () => void;
}

export function EmptyState({ onImport, onRecord, onRoughCut, onCopyPrompt }: EmptyStateProps) {
  const actions = [
    { icon: Upload, label: '导入素材', hint: '视频、图片、音频', onClick: onImport },
    { icon: Video, label: '录屏', hint: '快捷键 R', onClick: onRecord },
    { icon: Clapperboard, label: '粗剪', hint: '整个文件夹', onClick: onRoughCut },
    { icon: Bot, label: '让 AI 来做', hint: '复制提示词', onClick: onCopyPrompt },
  ];
  return (
    // 底部让出播放条；外层不接收指针事件，只有卡片本身可点
    <div className="absolute inset-x-0 top-0 bottom-16 z-20 flex items-center justify-center p-6 pointer-events-none">
      <section
        aria-label="开始制作"
        className="pointer-events-auto w-full max-w-md rounded-2xl bg-white border border-gray-200 shadow-[0_14px_40px_rgba(15,23,42,0.10)] p-5 space-y-4 text-center select-none jt-backdrop-in"
      >
        <div className="space-y-1">
          <div className="text-[13px] font-semibold text-gray-900">这个工程还是空的</div>
          <div className="text-xs text-gray-600">放入素材、录一段屏幕、粗剪一批素材，或直接交给 AI</div>
        </div>
        <div className="grid grid-cols-4 gap-2">
          {actions.map(({ icon: Icon, label, hint, onClick }) => (
            <button
              key={label}
              onClick={onClick}
              className="flex flex-col items-center gap-1.5 py-3 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 cursor-pointer"
            >
              <Icon className="w-4.5 h-4.5 text-gray-700" />
              <span className="text-xs font-medium text-gray-900">{label}</span>
              <span className="text-[11px] text-gray-500">{hint}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
