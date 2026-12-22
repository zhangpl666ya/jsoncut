import { useState } from 'react';
import { Check, Code2, Copy, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import type { Asset, SceneRenderState } from '../types.ts';
import { postProjectAction } from '../utils/projectAction.ts';
import { sceneHtmlPath, scenePropKind, toHex6 } from '../utils/sceneProps.ts';
import { isSceneBusy, useSceneStates, useSceneTemplates } from '../utils/sceneStore.ts';

const fieldCls =
  'w-full px-2.5 py-1.5 rounded-lg border border-gray-200 text-xs text-gray-900 bg-gray-50/70 focus:bg-white focus:border-blue-500 focus:outline-none transition-colors';

interface SceneSectionProps {
  assetId: string;
  asset: Asset;
  projectPath: string;
}

function StatusLine({ state }: { state: SceneRenderState | undefined }) {
  if (state && isSceneBusy(state)) {
    const percent = Math.round(state.percent);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs text-blue-700">
          <span className="inline-flex items-center gap-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {state.status === 'queued' ? '排队等待渲染' : '正在渲染'}
          </span>
          <span className="font-mono-num">{percent}%</span>
        </div>
        <div className="h-1 rounded-full bg-blue-100 overflow-hidden">
          <div className="h-full bg-blue-600 transition-[width] duration-300" style={{ width: `${percent}%` }} />
        </div>
      </div>
    );
  }
  if (state?.status === 'error') return null;
  return (
    <div className="inline-flex items-center gap-1.5 text-xs text-emerald-700">
      <Check className="w-3.5 h-3.5" />
      画面已是最新，改 HTML 后会自动重渲
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      aria-label={label}
      title={label}
      className="shrink-0 w-7 h-7 rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 hover:text-gray-900 flex items-center justify-center cursor-pointer"
    >
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );
}

/** 以素材当前内容为 key 重建：AI 或别处改了参数时，表单直接跟上最新值 */
function SceneForm({ assetId, asset, projectPath }: SceneSectionProps) {
  const scene = asset.scene!;
  const { templates } = useSceneTemplates();
  const template = scene.src.startsWith('template:')
    ? templates?.find((t) => `template:${t.name}` === scene.src)
    : undefined;

  const saved: Record<string, unknown> = scene.props ?? {};
  // 模板参数即使没写进工程也列出来，用户才知道能改什么
  const base: Record<string, unknown> = { ...template?.props, ...saved };

  const [edits, setEdits] = useState<Record<string, string | boolean>>({});
  const [duration, setDuration] = useState(String(scene.duration));
  const [submitting, setSubmitting] = useState(false);
  const [requestError, setRequestError] = useState('');
  const state = useSceneStates().states[assetId];
  const busy = submitting || isSceneBusy(state);

  const changed: Record<string, unknown> = {};
  const invalid: Record<string, string> = {};
  for (const [key, raw] of Object.entries(edits)) {
    const kind = scenePropKind(base[key]);
    let value: unknown = raw;
    if (kind === 'number') {
      value = Number(raw);
      if (String(raw).trim() === '' || !Number.isFinite(value)) invalid[key] = '请填一个数字';
    } else if (kind === 'json') {
      try {
        value = JSON.parse(String(raw));
      } catch {
        invalid[key] = 'JSON 格式不对，检查引号、逗号和括号';
      }
    }
    if (!(key in invalid) && JSON.stringify(value) !== JSON.stringify(base[key])) changed[key] = value;
  }
  const seconds = Number(duration);
  const durationOk = Number.isFinite(seconds) && seconds > 0;
  const durationChanged = durationOk && Math.abs(seconds - scene.duration) > 0.001;
  const dirty = durationChanged || Object.keys(changed).length > 0;
  const canApply = dirty && durationOk && Object.keys(invalid).length === 0 && !submitting;

  const send = async (url: string, body: unknown) => {
    setSubmitting(true);
    setRequestError('');
    try {
      await postProjectAction(url, body, { commits: url !== '/api/scenes/render' });
    } catch (err) {
      setRequestError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const apply = () => {
    if (!canApply) return;
    void send('/api/scenes/update', {
      assetId,
      ...(durationChanged ? { duration: seconds } : {}),
      ...(Object.keys(changed).length ? { props: { ...saved, ...changed } } : {}),
    });
  };

  const htmlPath = sceneHtmlPath(scene.src, projectPath);
  const fileName = scene.src.startsWith('template:')
    ? `内置模板 · ${template?.title ?? scene.src.slice('template:'.length)}`
    : scene.src.split(/[\\/]/).pop();
  const errorText = state?.status === 'error' ? state.error || '渲染失败' : requestError;

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          apply();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs font-mono-num text-gray-700" title={htmlPath}>
          {fileName}
        </span>
        <CopyButton text={htmlPath} label="复制 HTML 完整路径" />
      </div>

      <StatusLine state={state} />

      {errorText && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50/70 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
              <TriangleAlert className="w-3.5 h-3.5" />
              {state?.status === 'error' ? '渲染出错' : '没提交成功'}
            </span>
            <CopyButton
              text={`代码镜头 ${assetId}（${htmlPath}）渲染出错，请修复：\n${errorText}`}
              label="复制错误给 AI"
            />
          </div>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono-num text-xs leading-relaxed text-red-900 select-text">
            {errorText}
          </pre>
        </div>
      )}

      {Object.keys(base).map((key) => {
        const value = base[key];
        const kind = scenePropKind(value);
        const initial =
          kind === 'json' ? JSON.stringify(value, null, 2) : kind === 'boolean' ? Boolean(value) : String(value);
        const current = edits[key] ?? initial;
        const help = template?.propsHelp?.[key];
        const set = (v: string | boolean) => setEdits((prev) => ({ ...prev, [key]: v }));
        const label = `参数 ${key}`;
        return (
          <div key={key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs text-gray-600 font-mono-num">{key}</span>
              {help && (
                <span className="min-w-0 truncate text-xs text-gray-400" title={help}>
                  {help}
                </span>
              )}
            </div>
            {kind === 'boolean' ? (
              <label className="inline-flex items-center gap-2 text-xs text-gray-800 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label={label}
                  checked={Boolean(current)}
                  onChange={(e) => set(e.target.checked)}
                  className="w-3.5 h-3.5 accent-gray-900"
                />
                {current ? '开' : '关'}
              </label>
            ) : kind === 'color' ? (
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label={`${label} 取色`}
                  value={toHex6(String(current))}
                  onChange={(e) => set(e.target.value)}
                  className="w-8 h-8 shrink-0 rounded-md border border-gray-200 bg-white cursor-pointer"
                />
                <input
                  type="text"
                  aria-label={label}
                  value={String(current)}
                  onChange={(e) => set(e.target.value)}
                  className={`${fieldCls} font-mono-num`}
                />
              </div>
            ) : kind === 'multiline' || kind === 'json' ? (
              <textarea
                aria-label={label}
                aria-invalid={Boolean(invalid[key])}
                rows={Math.min(8, Math.max(2, String(current).split('\n').length))}
                value={String(current)}
                onChange={(e) => set(e.target.value)}
                spellCheck={false}
                className={`${fieldCls} resize-y ${kind === 'json' ? 'font-mono-num' : ''} ${
                  invalid[key] ? 'border-red-400' : ''
                }`}
              />
            ) : (
              <input
                type={kind === 'number' ? 'number' : 'text'}
                step="any"
                aria-label={label}
                value={String(current)}
                onChange={(e) => set(e.target.value)}
                className={`${fieldCls} ${kind === 'number' ? 'font-mono-num' : ''}`}
              />
            )}
            {invalid[key] && <div className="text-xs text-red-600">{invalid[key]}</div>}
          </div>
        );
      })}

      <label className="block space-y-1">
        <span className="text-xs text-gray-600">镜头时长 (秒)</span>
        <input
          type="number"
          step="any"
          min={0.1}
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          className={`${fieldCls} font-mono-num`}
        />
      </label>

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={!canApply}
          className="flex-1 h-8 rounded-lg bg-gray-900 hover:bg-gray-800 disabled:opacity-35 disabled:pointer-events-none text-white text-xs font-medium cursor-pointer"
          title="Ctrl+Enter"
        >
          {submitting ? '提交中…' : '应用修改'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void send('/api/scenes/render', { assetId, force: true })}
          className="h-8 px-2.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-35 disabled:pointer-events-none inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          重新渲染
        </button>
      </div>
    </form>
  );
}

export function SceneSection(props: SceneSectionProps) {
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900">
        <Code2 className="w-3.5 h-3.5 text-blue-600" />
        代码镜头
      </div>
      <SceneForm key={`${props.assetId}:${JSON.stringify(props.asset.scene)}`} {...props} />
    </div>
  );
}
