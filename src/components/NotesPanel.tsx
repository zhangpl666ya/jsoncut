import { useState } from 'react';
import { Check, CheckCircle2, ChevronDown, Circle, Copy, MapPin, MessageSquare, Trash2 } from 'lucide-react';
import type { Annotation, Clip, ProjectData, TimelineMarker, Track } from '../types.ts';

function formatTc(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

interface NotesPanelProps {
  project: ProjectData;
  projectPath: string;
  totalDuration: number;
  liveMarkers: TimelineMarker[];
  onAddAnnotation: (text: string) => void;
  onToggleAnnotation: (id: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onSeek: (time: number) => void;
  onCopyContext: (text: string) => void;
}

/** 给 AI 的批注：放在左栏，这样能和右边的片段属性同时看 */
export function NotesPanel({
  project,
  projectPath,
  totalDuration,
  liveMarkers,
  onAddAnnotation,
  onToggleAnnotation,
  onDeleteAnnotation,
  onSeek,
  onCopyContext,
}: NotesPanelProps) {
  const [noteInput, setNoteInput] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [justCopiedNotes, setJustCopiedNotes] = useState(false);
  const unresolvedCount = project.annotations.filter((a) => !a.resolved).length;

  const copyAllUnresolvedNotes = () => {
    const unresolved = [...project.annotations]
      .filter((a) => !a.resolved)
      .sort((a, b) => a.time - b.time);
    if (unresolved.length === 0) return;

    const clipMap = new Map<string, { clip: Clip; track: Track }>();
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        clipMap.set(clip.id, { clip, track });
      }
    }

    const findNearestBeat = (t: number): string => {
      if (!liveMarkers.length) return '';
      let best: TimelineMarker | null = null;
      let bestDist = 0.35;
      for (const m of liveMarkers) {
        const d = Math.abs(m.time - t);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
      return best?.label ? ` · 拍点 ${best.label}` : '';
    };

    const lines = unresolved.map((a, idx) => {
      const clipEntry = a.clipId ? clipMap.get(a.clipId) : undefined;
      const clipTag = clipEntry
        ? ` · 片段 \`${clipEntry.clip.id}\`（${clipEntry.clip.name || clipEntry.clip.text || clipEntry.track.name}）`
        : a.clipId
          ? ` · 片段 \`${a.clipId}\``
          : '';
      const posTag =
        a.x !== undefined && a.y !== undefined
          ? ` · 画面锚点 (${a.x}, ${a.y}) [中心原点 ${project.meta.width}×${project.meta.height}]`
          : '';
      const beatTag = findNearestBeat(a.time);
      return `${idx + 1}. \`[${formatTc(a.time)} | ${a.time.toFixed(2)}s${beatTag}]\` (\`${a.id}\`)${clipTag}${posTag}\n   > ${a.text}`;
    });

    const header = [
      '# JsonCut AI 修改清单',
      `- 工程：${project.meta.title}${projectPath ? ` (\`${projectPath}\`)` : ''}`,
      `- 画布：${project.meta.width}×${project.meta.height} @ ${project.meta.fps}fps · 总长 ${totalDuration.toFixed(2)}s`,
      '',
      `## 待处理批注（${unresolved.length} 条）`,
      ...lines,
      '',
      '请直接修改对应 JSON 文件并在完成后将已处理的批注标记为 `resolved: true`。',
    ].join('\n');

    onCopyContext(header);
    setJustCopiedNotes(true);
    window.setTimeout(() => setJustCopiedNotes(false), 1800);
  };

  return (
    <div className="flex-1 overflow-y-auto p-3">
      <div className="space-y-4">
        <div className="space-y-2.5">
          <textarea
            rows={3}
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && noteInput.trim()) {
                onAddAnnotation(noteInput.trim());
                setNoteInput('');
              }
            }}
            placeholder="在当前时间点给 AI 留一条修改意见（Ctrl + Enter 提交）…"
            className="w-full px-3 py-2 rounded-lg border border-gray-200 text-xs text-gray-900 placeholder:text-gray-500 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none resize-none leading-relaxed"
          />
          <div className="flex items-center justify-between gap-2">
            <button
              onClick={() => {
                if (!noteInput.trim()) return;
                onAddAnnotation(noteInput.trim());
                setNoteInput('');
              }}
              disabled={!noteInput.trim()}
              className="h-8 px-3.5 rounded-lg bg-[#111827] hover:bg-[#1F2937] disabled:opacity-40 text-white text-xs font-medium cursor-pointer"
            >
              写入批注
            </button>
            {unresolvedCount > 0 && (
              <button
                onClick={copyAllUnresolvedNotes}
                className={`flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  justCopiedNotes
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                    : 'border-gray-200 hover:bg-gray-50 text-gray-800'
                }`}
                title="一键打包未解决批注（含时间码、片段 ID、拍点与画面坐标）发给 AI"
              >
                {justCopiedNotes ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>已复制清单</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>复制给 AI</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5 pt-3 border-t border-gray-100">
          {(() => {
            const openNotes = project.annotations.filter((n) => !n.resolved);
            const doneNotes = project.annotations.filter((n) => n.resolved);
            const renderNote = (note: Annotation) => (
              <div
                key={note.id}
                className={`p-3 rounded-xl border transition-colors ${
                  note.resolved
                    ? 'bg-gray-50/80 border-gray-200/70 opacity-75'
                    : 'bg-white border-gray-200 hover:border-blue-300 shadow-2xs'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <button
                    onClick={() => onSeek(note.time)}
                    className="text-xs font-mono-num font-semibold text-blue-700 hover:underline cursor-pointer text-left truncate"
                  >
                    @{note.time.toFixed(2)}s
                    {note.x !== undefined && note.y !== undefined ? ` · (${note.x}, ${note.y})` : ''}
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => onToggleAnnotation(note.id)}
                      aria-label={note.resolved ? '标为未解决' : '标为已解决'}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-gray-500 hover:text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                      title={note.resolved ? '标为未解决' : '标为已解决'}
                    >
                      {note.resolved ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <Circle className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      onClick={() => onDeleteAnnotation(note.id)}
                      aria-label="删除批注"
                      className="w-7 h-7 rounded-md flex items-center justify-center text-gray-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                      title="删除批注"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <p className="text-xs text-gray-800 leading-relaxed">{note.text}</p>
              </div>
            );

            return (
              <>
                {openNotes.length === 0 && doneNotes.length === 0 && (
                  <div className="rounded-xl border border-dashed border-gray-200 bg-gray-50/70 p-5 text-center space-y-2.5">
                    <div className="w-9 h-9 rounded-xl bg-white border border-gray-200/80 text-blue-600 flex items-center justify-center mx-auto shadow-2xs">
                      <MessageSquare className="w-4 h-4" />
                    </div>
                    <div className="text-xs font-semibold text-gray-900">还没有 AI 批注</div>
                    <p className="text-xs text-gray-600 leading-relaxed">
                      拖动播放头到想改的地方直接留言，或按 <span className="font-mono-num font-semibold text-gray-800">P</span> 键在画面上插针标出坐标，改完一键复制给 AI。
                    </p>
                    <div className="inline-flex items-center gap-1.5 text-xs text-gray-600 bg-white border border-gray-200/80 rounded-full px-3 py-1">
                      <MapPin className="w-3.5 h-3.5 text-blue-600" />
                      <span>支持画面坐标锚点与拍点自动关联</span>
                    </div>
                  </div>
                )}
                {openNotes.length === 0 && doneNotes.length > 0 && (
                  <div className="rounded-xl bg-emerald-50/60 border border-emerald-200/70 py-4 px-3 text-center text-xs font-medium text-emerald-800">
                    当前待处理批注已全部解决
                  </div>
                )}
                {openNotes.map(renderNote)}
                {doneNotes.length > 0 && (
                  <div className="pt-2">
                    <button
                      onClick={() => setShowResolved((v) => !v)}
                      className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-medium text-gray-600 hover:text-gray-900 hover:bg-gray-50 cursor-pointer"
                    >
                      <span>已解决 ({doneNotes.length})</span>
                      <ChevronDown
                        className={`w-4 h-4 transition-transform ${showResolved ? '' : '-rotate-90'}`}
                      />
                    </button>
                    {showResolved && <div className="space-y-2 mt-2">{doneNotes.map(renderNote)}</div>}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
