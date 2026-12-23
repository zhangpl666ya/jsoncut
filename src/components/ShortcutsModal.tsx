import { useEffect } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus.ts';
import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

type Row = [label: string, keys: string];

const GROUPS: Array<{ title: string; rows: Row[] }> = [
  {
    title: '播放',
    rows: [
      ['播放 / 暂停', 'Space'],
      ['倒放 / 停 / 快进（多按加速）', 'J / K / L'],
      ['逐帧后退 / 前进', '← / →'],
      ['后退 / 前进 10 帧', 'Shift+← / Shift+→'],
    ],
  },
  {
    title: '剪辑',
    rows: [
      ['在播放头处切断', 'S'],
      ['复制 / 粘贴片段', 'Ctrl+C / Ctrl+V'],
      ['删除选中片段（先点菱形则只删关键帧）', 'Delete'],
      ['撤销 / 重做', 'Ctrl+Z / Ctrl+Y'],
    ],
  },
  {
    title: '录屏',
    rows: [
      ['打开录屏 / 停止录制', 'R'],
      ['录制中随处可用：停止', 'Ctrl+Shift+F9'],
      ['录制中随处可用：暂停 / 继续', 'Ctrl+Shift+F10'],
    ],
  },
  {
    title: '时间轴',
    rows: [
      ['缩放时间轴', 'Ctrl+滚轮'],
      ['多选 / 取消选择片段', 'Ctrl+点击'],
      ['框选多个片段', 'Shift+拖空白处'],
      ['拖动时暂时关闭磁吸', 'Alt+拖'],
    ],
  },
  {
    title: '批注',
    rows: [
      ['打开 AI 批注面板', 'M'],
      ['在画面上点选位置留批注', 'P'],
      ['提交批注', 'Ctrl+Enter'],
    ],
  },
  {
    title: '其他',
    rows: [
      ['切换工程', 'Ctrl+O'],
      ['查看快捷键', '?'],
    ],
  },
];

function Keys({ combo }: { combo: string }) {
  const alts = combo.split(' / ');
  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      {alts.map((alt, i) => (
        <span key={alt} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-gray-400 text-xs">/</span>}
          {alt.split('+').map((k, j) => (
            <span key={k} className="inline-flex items-center gap-1">
              {j > 0 && <span className="text-gray-400 text-xs">+</span>}
              <kbd className="jt-kbd">{k}</kbd>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const dialogRef = useDialogFocus(open, onClose);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '?') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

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
        aria-label="快捷键"
        className="outline-none w-full max-w-md bg-white rounded-2xl border border-gray-200/90 shadow-[0_24px_60px_rgba(15,23,42,0.14)] overflow-hidden flex flex-col max-h-[84vh] jt-dialog-in"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-gray-100 text-gray-800 flex items-center justify-center">
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-900">快捷键</div>
              <div className="text-xs text-gray-600">在输入框外按下即可生效</div>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="关闭快捷键面板"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 overflow-y-auto space-y-3">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <div className="text-xs font-semibold text-gray-500 tracking-wide mb-1">{g.title}</div>
              <div className="divide-y divide-gray-100">
                {g.rows.map(([label, keys]) => (
                  <div key={label} className="flex items-center justify-between gap-4 py-1.5 text-[13px] text-gray-800">
                    <span>{label}</span>
                    <Keys combo={keys} />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>

        <div className="px-5 py-2.5 border-t border-gray-100 bg-gray-50/70 text-xs text-gray-600 text-center">
          拖片段边缘裁切 · 拖相邻切点做滚动编辑 · 拖空白处移动播放头
        </div>
      </div>
    </div>
  );
}
