import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Clip, KeyframeParam } from '../types.ts';
import { setParams } from '../utils/keyframes.ts';
import { maskAt } from '../utils/mask.ts';

interface MaskBoxProps {
  clip: Clip;
  fps: number;
  /** 工程像素 → 屏幕像素（画面 100% 时） */
  stageScale: number;
  getLayer: () => HTMLElement | undefined;
  /** 播放头在片段内的时刻 */
  getTime: () => number;
  syncRef: RefObject<(() => void) | null>;
  onGrab: () => number;
  onChange: (updater: (clip: Clip) => Clip, first: boolean) => void;
}

/** 线性、镜面的线往两头画多长（屏幕像素） */
const LINE = 1600;
const deg = (rad: number) => (rad * 180) / Math.PI;

/** 图层此刻的位置、缩放和角度 */
function layerFrame(layer: HTMLElement) {
  const m = new DOMMatrix(getComputedStyle(layer).transform);
  return {
    x: layer.offsetLeft + layer.offsetWidth / 2 + m.e,
    y: layer.offsetTop + layer.offsetHeight / 2 + m.f,
    scale: Math.hypot(m.a, m.b),
    angle: Math.atan2(m.b, m.a),
  };
}

type Handle = 'move' | 'rotate' | 'feather' | 'left' | 'right' | 'top' | 'bottom';

/** 蒙版的外框与手柄：四边改大小、上方旋转、下方羽化，框内拖动移位。虚线是羽化的外缘 */
export function MaskBox({ clip, fps, stageScale, getLayer, getTime, syncRef, onGrab, onChange }: MaskBoxProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const softRef = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  const type = clip.mask!.type;
  const line = type === 'linear' || type === 'mirror';

  const sync = useCallback(() => {
    const box = boxRef.current;
    const layer = getLayer();
    const mask = maskAt(clip, getTime());
    if (!box) return;
    const visible = mask && layer && layer.style.visibility !== 'hidden';
    box.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    const f = layerFrame(layer);
    const k = f.scale * stageScale;
    const x = f.x + (mask.x * Math.cos(f.angle) - mask.y * Math.sin(f.angle)) * k;
    const y = f.y + (mask.x * Math.sin(f.angle) + mask.y * Math.cos(f.angle)) * k;
    const w = line ? LINE : mask.width * k;
    const h = type === 'linear' ? 0 : mask.height * k;
    const soft = (mask.feather / 2) * k;
    const radius = type === 'circle' ? '50%' : `${type === 'rect' ? Math.min(mask.radius * k, w / 2, h / 2) : 0}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    box.style.borderRadius = radius;
    box.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px) rotate(${deg(f.angle) + mask.rotation}deg)`;
    box.style.setProperty('--soft', `${soft}px`);
    const outline = softRef.current!;
    outline.style.display = soft > 1.5 ? 'block' : 'none';
    outline.style.borderRadius = type === 'circle' ? '50%' : type === 'rect' ? `${parseFloat(radius) + soft}px` : '0';
  }, [clip, getLayer, getTime, line, stageScale, type]);

  useLayoutEffect(() => {
    syncRef.current = sync;
    sync();
    return () => {
      syncRef.current = null;
    };
  });

  const grab = (e: ReactPointerEvent, handle: Handle) => {
    const layer = getLayer();
    if (e.button !== 0 || !layer) return;
    e.stopPropagation();
    e.preventDefault();
    const t = onGrab();
    const from = maskAt(clip, t)!;
    const f = layerFrame(layer);
    const k = f.scale * stageScale;
    const own = f.angle + (from.rotation * Math.PI) / 180;
    const rect = boxRef.current!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let angle = Math.atan2(e.clientY - cy, e.clientX - cx);
    let turned = 0;
    let first = true;
    const px = (v: number) => Math.round(v);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - e.clientX;
      const dy = ev.clientY - e.clientY;
      if (first && Math.hypot(dx, dy) < 2) return;
      /** 屏幕位移换到转了 a 角的坐标系里，单位是工程像素 */
      const along = (a: number) => ({ x: (dx * Math.cos(a) + dy * Math.sin(a)) / k, y: (dy * Math.cos(a) - dx * Math.sin(a)) / k });
      let patch: Partial<Record<KeyframeParam, number>>;
      if (handle === 'move') {
        const d = along(f.angle);
        let x = px(from.x + d.x);
        let y = px(from.y + d.y);
        if (Math.abs(x) * k < 5) x = 0;
        if (Math.abs(y) * k < 5) y = 0;
        patch = { maskX: x, maskY: y };
        setHint(`${x}, ${y}`);
      } else if (handle === 'rotate') {
        const now = Math.atan2(ev.clientY - cy, ev.clientX - cx);
        let d = now - angle;
        if (d > Math.PI) d -= 2 * Math.PI;
        if (d < -Math.PI) d += 2 * Math.PI;
        angle = now;
        turned += deg(d);
        let rotation = from.rotation + turned;
        const near = Math.round(rotation / (ev.shiftKey ? 15 : 90)) * (ev.shiftKey ? 15 : 90);
        if (ev.shiftKey || Math.abs(rotation - near) < 3) rotation = near;
        patch = { maskRotation: px(rotation) };
        setHint(`${px(rotation)}°`);
      } else if (handle === 'feather') {
        const feather = Math.max(0, Math.min(5000, px(from.feather + along(own).y * 2)));
        patch = { maskFeather: feather };
        setHint(`羽化 ${feather}`);
      } else {
        // 对着中心改大小：一边动多少，另一边跟着动多少
        const d = along(own);
        const grow = 2 * (handle === 'left' ? -d.x : handle === 'right' ? d.x : handle === 'top' ? -d.y : d.y);
        const wide = handle === 'left' || handle === 'right';
        const size = Math.max(4, (wide ? from.width : from.height) + grow);
        const ratio = size / (wide ? from.width : from.height);
        if (type === 'mirror') patch = { maskHeight: px(size) };
        else if (ev.shiftKey) patch = { maskWidth: px(from.width * ratio), maskHeight: px(from.height * ratio) };
        else patch = wide ? { maskWidth: px(size) } : { maskHeight: px(size) };
        setHint(type === 'mirror' ? `${px(size)}` : `${patch.maskWidth ?? px(from.width)} × ${patch.maskHeight ?? px(from.height)}`);
      }
      onChange((c) => setParams(c, patch, t, fps), first);
      first = false;
    };
    const onUp = () => {
      setHint(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const square = 'pointer-events-auto absolute w-3 h-3 -translate-x-1/2 -translate-y-1/2 rounded-[3px] bg-white border-2 border-blue-600 shadow after:absolute after:-inset-1.5';
  const round = 'pointer-events-auto absolute left-1/2 w-6 h-6 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white text-blue-700 shadow-md ring-1 ring-black/5 inline-flex items-center justify-center';
  const edges = line ? 'border-y-2 border-blue-500' : 'ring-2 ring-blue-500';

  return (
    <div ref={boxRef} data-mask-box={type} className={`absolute left-0 top-0 z-30 pointer-events-none ${type === 'linear' ? 'border-t-2 border-blue-500' : edges}`}>
      <div ref={softRef} style={{ inset: 'calc(var(--soft) * -1)' }} className={`absolute border-dashed border-blue-400 ${line ? 'border-y' : 'border'}`} />
      <div
        onPointerDown={(e) => grab(e, 'move')}
        title="拖动蒙版"
        className={`pointer-events-auto absolute inset-x-0 cursor-move rounded-[inherit] ${line ? '-inset-y-2' : 'inset-y-0'}`}
      />
      {!line && (
        <>
          <span role="button" aria-label="蒙版左边" title="拖动改宽（按住 Shift 等比）" onPointerDown={(e) => grab(e, 'left')} className={`${square} left-0 top-1/2 cursor-ew-resize`} />
          <span role="button" aria-label="蒙版右边" title="拖动改宽（按住 Shift 等比）" onPointerDown={(e) => grab(e, 'right')} className={`${square} left-full top-1/2 cursor-ew-resize`} />
        </>
      )}
      {type !== 'linear' && (
        <>
          <span role="button" aria-label="蒙版上边" title="拖动改高" onPointerDown={(e) => grab(e, 'top')} className={`${square} left-1/2 top-0 cursor-ns-resize`} />
          <span role="button" aria-label="蒙版下边" title="拖动改高" onPointerDown={(e) => grab(e, 'bottom')} className={`${square} left-1/2 top-full cursor-ns-resize`} />
        </>
      )}
      <span
        role="button"
        aria-label="旋转蒙版"
        title="拖动旋转（按住 Shift 每次 15°）"
        onPointerDown={(e) => grab(e, 'rotate')}
        style={{ top: 'calc(var(--soft) * -1 - 26px)' }}
        className={`${round} cursor-grab active:cursor-grabbing`}
      >
        <svg viewBox="0 0 16 16" aria-hidden className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 8a5 5 0 1 1-1.6-3.7M13.2 2v2.8h-2.8" />
        </svg>
      </span>
      <span
        role="button"
        aria-label="羽化蒙版"
        title="往外拖，边缘更柔"
        onPointerDown={(e) => grab(e, 'feather')}
        style={{ top: 'calc(100% + var(--soft) + 26px)' }}
        className={`${round} cursor-ns-resize`}
      >
        <svg viewBox="0 0 16 16" aria-hidden className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="m4.5 4 3.5 3.5L11.5 4M4.5 8.5 8 12l3.5-3.5" />
        </svg>
      </span>
      {hint && (
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-md bg-gray-900/85 text-white text-xs font-mono-num whitespace-nowrap">
          {hint}
        </span>
      )}
    </div>
  );
}
