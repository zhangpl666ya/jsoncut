import { useState } from 'react';
import { Loader2, Scissors } from 'lucide-react';
import { postProjectAction } from '../utils/projectAction.ts';

const LEVELS = [
  { label: '保守', hint: '只剪明显的长停顿', thresholdDb: -40, minSilence: 0.9 },
  { label: '标准', hint: '适合大多数口播', thresholdDb: -35, minSilence: 0.6 },
  { label: '紧凑', hint: '节奏最快', thresholdDb: -30, minSilence: 0.35 },
] as const;

export interface SilenceResult {
  text: string;
  failed: boolean;
}

export function SilenceSection({
  clipId,
  result,
  onResult,
}: {
  clipId: string;
  result: SilenceResult | null;
  onResult: (result: SilenceResult | null) => void;
}) {
  const [running, setRunning] = useState<string | null>(null);

  const run = async (level: (typeof LEVELS)[number]) => {
    setRunning(level.label);
    onResult(null);
    try {
      // 界面改动 180ms 后才落盘，服务端要读到最新工程
      await new Promise((r) => window.setTimeout(r, 300));
      const data = await postProjectAction<{ cuts: number; removedSec: number }>('/api/ops/silence', {
        clipId,
        thresholdDb: level.thresholdDb,
        minSilence: level.minSilence,
      });
      onResult({
        failed: false,
        text: data.cuts
          ? `剪掉 ${data.cuts} 处，共 ${data.removedSec.toFixed(1)} 秒（Ctrl+Z 可撤销）`
          : '没找到可剪的静音，换「紧凑」再试试',
      });
    } catch (err) {
      onResult({ failed: true, text: (err as Error).message });
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="space-y-2 pt-3.5 border-t border-gray-100">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
        <Scissors className="w-3.5 h-3.5" />
        剪掉静音
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {LEVELS.map((level) => (
          <button
            key={level.label}
            type="button"
            disabled={running !== null}
            onClick={() => void run(level)}
            title={`${level.hint}：低于 ${level.thresholdDb}dB 超过 ${level.minSilence} 秒`}
            className="h-8 rounded-lg text-xs border bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100 disabled:opacity-50 inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            {running === level.label && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {level.label}
          </button>
        ))}
      </div>
      {result && <SilenceMessage result={result} />}
    </div>
  );
}

export function SilenceMessage({ result }: { result: SilenceResult }) {
  return (
    <div
      role="status"
      className={`rounded-lg border px-2.5 py-2 text-xs leading-relaxed ${
        result.failed
          ? 'border-red-200 bg-red-50/70 text-red-700'
          : 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
      }`}
    >
      {result.text}
    </div>
  );
}
