import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Clip } from '../types.ts';
import { paramAt, setParams } from '../utils/keyframes.ts';

const CORNERS = [
  { x: 0, y: 0, cursor: 'cursor-nwse-resize' },
  { x: 1, y: 0, cursor: 'cursor-nesw-resize' },
  { x: 0, y: 1, cursor: 'cursor-nesw-resize' },
  { x: 1, y: 1, cursor: 'cursor-nwse-resize' },
];

interface TransformBoxProps {
  clip: Clip;
  fps: number;
  /** 画面里被选中的那一层 */
  getLayer: () => HTMLElement | undefined;
  /** 图层里内容的原始大小（屏幕像素，未算图层自身的缩放） */
  getSize: (layer: HTMLElement) => { width: number; height: number };
  /** PreviewCanvas 每次摆好图层后调用，框就不会慢一拍 */
  syncRef: RefObject<(() => void) | null>;
  /** 按下手柄：返回片段内时刻 */
  onGrab: () => number;
  onChange: (updater: (clip: Clip) => Clip, first: boolean) => void;
}

/** 选中框：四角缩放、上方旋转。手柄大小固定，不随画面缩放 */
export function TransformBox({ clip, fps, getLayer, getSize, syncRef, onGrab, onChange }: TransformBoxProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState<string | null>(null);

  const sync = useCallback(() => {
    const box = boxRef.current;
    const layer = getLayer();
    if (!box) return;
    const visible = layer && layer.style.visibility !== 'hidden';
    box.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    // 直接读图层此刻的变换，字幕入场动画、关键帧都不用再算一遍
    const m = new DOMMatrix(getComputedStyle(layer).transform);
    const scale = Math.hypot(m.a, m.b);
    const { width, height } = getSize(layer);
    const cx = layer.offsetLeft + layer.offsetWidth / 2 + m.e;
    const cy = layer.offsetTop + layer.offsetHeight / 2 + m.f;
    box.style.width = `${width * scale}px`;
    box.style.height = `${height * scale}px`;
    box.style.transform = `translate(${cx - (width * scale) / 2}px, ${cy - (height * scale) / 2}px) rotate(${(Math.atan2(m.b, m.a) * 180) / Math.PI}deg)`;
  }, [getLayer, getSize]);

  useLayoutEffect(() => {
    syncRef.current = sync;
    sync();
    return () => {
      syncRef.current = null;
    };
  });

  const grab = (e: ReactPointerEvent, kind: 'scale' | 'rotate') => {
    e.stopPropagation();
    e.preventDefault();
    const rect = boxRef.current!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const t = onGrab();
    const from = { scale: paramAt(clip, 'scale', t), rotation: paramAt(clip, 'rotation', t) };
    const dist0 = Math.max(4, Math.hypot(e.clientX - cx, e.clientY - cy));
    let angle = Math.atan2(e.clientY - cy, e.clientX - cx);
    let turned = 0;
    let first = true;

    const onMove = (ev: PointerEvent) => {
      if (first && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 2) return;
      let patch: { scale: number } | { rotation: number };
      if (kind === 'scale') {
        let scale = from.scale * (Math.hypot(ev.clientX - cx, ev.clientY - cy) / dist0);
        if (Math.abs(scale - 1) < 0.015) scale = 1;
        patch = { scale: Math.max(0.05, Math.min(10, Number(scale.toFixed(3)))) };
        setHint(`${Math.round(patch.scale * 100)}%`);
      } else {
        // 逐次累加，转过 180° 也不会突然反向
        const now = Math.atan2(ev.clientY - cy, ev.clientX - cx);
        let d = now - angle;
        if (d > Math.PI) d -= 2 * Math.PI;
        if (d < -Math.PI) d += 2 * Math.PI;
        angle = now;
        turned += (d * 180) / Math.PI;
        let rotation = from.rotation + turned;
        const grid = ev.shiftKey ? 15 : 90;
        const near = Math.round(rotation / grid) * grid;
        if (ev.shiftKey || Math.abs(rotation - near) < 3) rotation = near;
        patch = { rotation: Math.round(rotation) };
        setHint(`${patch.rotation}°`);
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

  return (
    <div ref={boxRef} data-transform-box className="absolute left-0 top-0 z-30 pointer-events-none ring-2 ring-blue-500">
      <span className="absolute left-1/2 -top-5 h-5 w-0.5 -translate-x-1/2 bg-blue-500" />
      <span
        role="button"
        aria-label="拖动旋转"
        title="拖动旋转（按住 Shift 每次 15°）"
        onPointerDown={(e) => grab(e, 'rotate')}
        className="pointer-events-auto absolute left-1/2 -top-5 w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white border-2 border-blue-600 shadow cursor-grab active:cursor-grabbing after:absolute after:-inset-2"
      />
      {CORNERS.map((c) => (
        <span
          key={`${c.x}${c.y}`}
          role="button"
          aria-label="拖动缩放"
          title="拖动缩放"
          onPointerDown={(e) => grab(e, 'scale')}
          style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }}
          className={`pointer-events-auto absolute w-3 h-3 -translate-x-1/2 -translate-y-1/2 rounded-[3px] bg-white border-2 border-blue-600 shadow after:absolute after:-inset-1.5 ${c.cursor}`}
        />
      ))}
      {hint && (
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-md bg-gray-900/85 text-white text-xs font-mono-num whitespace-nowrap">
          {hint}
        </span>
      )}
    </div>
  );
}
