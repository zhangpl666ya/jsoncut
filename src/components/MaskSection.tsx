import type { Clip, KeyframeParam, MaskType } from '../types.ts';
import type { UpdateClip } from '../hooks/useContinuousEdit.ts';
import { defaultMask, MASK_TYPES, maskAt, withMask } from '../utils/mask.ts';
import { EaseRow, KeyframeButton, type KeyframeEditing } from './KeyframeControls.tsx';
import { NumField, Row, Slider } from './fields.tsx';

const ICONS: Record<MaskType | 'none', string> = {
  none: 'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8ZM3.6 3.6l8.8 8.8',
  linear: 'M1.5 8h13M4 5V3.2h8V5M4 11v1.8h8V11',
  mirror: 'M1.5 5.5h13M1.5 10.5h13M4 5.5V2.8h8v2.7M4 10.5v2.7h8v-2.7',
  circle: 'M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z',
  rect: 'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z',
};

interface MaskSectionProps {
  clip: Clip;
  /** 画面 100% 时占多大 */
  picture: { width: number; height: number };
  keyframes: KeyframeEditing;
  setParam: (patch: Partial<Record<KeyframeParam, number>>) => void;
  update: (field: string, updater: (clip: Clip) => Clip) => void;
  onUpdateClip: UpdateClip;
  startDrag: () => void;
  end: () => void;
}

export function MaskSection({ clip, picture, keyframes, setParam, update, onUpdateClip, startDrag, end }: MaskSectionProps) {
  const mask = maskAt(clip, keyframes.t);
  const choose = (type: MaskType | 'none') =>
    onUpdateClip(clip.id, (c) => withMask(c, type === 'none' ? undefined : defaultMask(type, picture, c.mask)));
  const key = (params: KeyframeParam[], label: string) => <KeyframeButton ctx={keyframes} params={params} label={label} />;
  const tiles = [{ value: 'none' as const, label: '无', title: '不用蒙版' }, ...MASK_TYPES];
  const featherMax = Math.round(Math.min(picture.width, picture.height) / 2);

  return (
    <>
      <div role="group" aria-label="蒙版形状" className="grid grid-cols-5 gap-1.5">
        {tiles.map((t) => {
          const on = (mask?.type ?? 'none') === t.value;
          return (
            <button
              key={t.value}
              type="button"
              aria-pressed={on}
              title={t.title}
              onClick={() => choose(t.value)}
              className={`h-14 rounded-lg border flex flex-col items-center justify-center gap-1 text-xs cursor-pointer transition-colors ${
                on ? 'border-blue-600 ring-1 ring-blue-600 bg-blue-50 text-blue-700 font-medium' : 'border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              <svg viewBox="0 0 16 16" aria-hidden className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
                <path d={ICONS[t.value]} />
              </svg>
              {t.label}
            </button>
          );
        })}
      </div>
      {mask && (
        <>
          <Row label="位置" extra={key(['maskX', 'maskY'], '蒙版位置')}>
            <NumField label="蒙版水平位置" prefix="X" value={mask.x} onChange={(maskX) => setParam({ maskX })} onDone={end} className="flex-1" />
            <NumField label="蒙版垂直位置" prefix="Y" value={mask.y} onChange={(maskY) => setParam({ maskY })} onDone={end} className="flex-1" />
          </Row>
          {(mask.type === 'circle' || mask.type === 'rect') && (
            <Row label="大小" extra={key(['maskWidth', 'maskHeight'], '蒙版大小')}>
              <NumField label="蒙版宽" prefix="宽" min={1} value={mask.width} onChange={(maskWidth) => setParam({ maskWidth })} onDone={end} className="flex-1" />
              <NumField label="蒙版高" prefix="高" min={1} value={mask.height} onChange={(maskHeight) => setParam({ maskHeight })} onDone={end} className="flex-1" />
            </Row>
          )}
          {mask.type === 'mirror' && (
            <Row label="间距" extra={key(['maskHeight'], '两条线的间距')}>
              <Slider label="两条线的间距" min={1} max={Math.round(picture.height)} step={1} value={mask.height} onStart={startDrag} onChange={(maskHeight) => setParam({ maskHeight })} onDone={end} />
              <NumField label="两条线的间距（像素）" min={1} value={mask.height} onChange={(maskHeight) => setParam({ maskHeight })} onDone={end} className="w-16" />
            </Row>
          )}
          <Row label="旋转" extra={key(['maskRotation'], '蒙版旋转')}>
            <Slider label="蒙版旋转" min={-180} max={180} step={1} center={0} value={mask.rotation} onStart={startDrag} onChange={(maskRotation) => setParam({ maskRotation })} onDone={end} />
            <NumField label="蒙版旋转角度" suffix="°" min={-3600} max={3600} value={mask.rotation} onChange={(maskRotation) => setParam({ maskRotation })} onDone={end} className="w-16" />
          </Row>
          <Row label="羽化" extra={key(['maskFeather'], '羽化')}>
            <Slider label="羽化" min={0} max={featherMax} step={1} value={mask.feather} onStart={startDrag} onChange={(maskFeather) => setParam({ maskFeather })} onDone={end} />
            <NumField label="羽化宽度" min={0} max={5000} value={mask.feather} onChange={(maskFeather) => setParam({ maskFeather })} onDone={end} className="w-16" />
          </Row>
          {mask.type === 'rect' && (
            <Row label="圆角" extra={<span className="w-11 shrink-0" />}>
              <Slider
                label="圆角"
                min={0}
                max={Math.round(Math.min(mask.width, mask.height) / 2)}
                step={1}
                value={mask.radius}
                onStart={startDrag}
                onChange={(radius) => update('mask.radius', (c) => ({ ...c, mask: { ...c.mask!, radius } }))}
                onDone={end}
              />
              <NumField label="圆角半径" min={0} value={mask.radius} onChange={(radius) => update('mask.radius', (c) => ({ ...c, mask: { ...c.mask!, radius } }))} onDone={end} className="w-16" />
            </Row>
          )}
          <EaseRow ctx={keyframes} />
          <Row label="反转">
            <button
              type="button"
              role="switch"
              aria-checked={mask.invert}
              aria-label="反转蒙版"
              title="反过来，只留外面"
              onClick={() => onUpdateClip(clip.id, (c) => ({ ...c, mask: { ...c.mask!, invert: !mask.invert } }))}
              className={`relative w-8 h-[18px] rounded-full transition-colors cursor-pointer ${mask.invert ? 'bg-blue-600' : 'bg-gray-300'}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full bg-white shadow transition-transform ${mask.invert ? 'translate-x-3.5' : ''}`} />
            </button>
          </Row>
          <p className="text-xs text-gray-600 leading-relaxed">停在“蒙版”页时，画面上的控制点只动蒙版，不动画面。</p>
        </>
      )}
      {!mask && <p className="text-xs text-gray-600 leading-relaxed">选一种形状，只露出画面的一部分。</p>}
    </>
  );
}
