import { useCallback, useLayoutEffect, useRef } from 'react';
import type { Clip } from '../types.ts';
import { maskAt, maskGeometry } from '../utils/mask.ts';

export const maskUrl = (clipId: string) => `url("#mask-${CSS.escape(clipId)}")`;

export interface MaskPainter {
  /** 按片段内时刻摆好蒙版；stage 是图层大小（屏幕像素），scale 是工程像素 → 屏幕像素 */
  paint: (clip: Clip, t: number, stage: { width: number; height: number }, scale: number) => void;
}

/** 预览用的蒙版：形状与羽化都从 maskGeometry 来，和成片同一套公式。逐帧更新只改属性，不经过 React */
export function ClipMaskSvg({ clipId, register }: { clipId: string; register: (clipId: string, painter: MaskPainter | null) => void }) {
  const maskRef = useRef<SVGMaskElement>(null);
  const filterRef = useRef<SVGFilterElement>(null);
  const blurRef = useRef<SVGFEGaussianBlurElement>(null);
  const backRef = useRef<SVGRectElement>(null);
  const shapeRef = useRef<SVGRectElement>(null);
  const softRef = useRef<SVGGElement>(null);
  const id = `mask-${clipId}`;

  const paint = useCallback<MaskPainter['paint']>((clip, t, stage, scale) => {
    const state = maskAt(clip, t);
    if (!state || !shapeRef.current) return;
    const g = maskGeometry(state, scale, stage.width + stage.height);
    const set = (el: Element | null, attrs: Record<string, string | number>) => {
      for (const [k, v] of Object.entries(attrs)) {
        const next = typeof v === 'number' ? v.toFixed(3) : v;
        if (el && el.getAttribute(k) !== next) el.setAttribute(k, next);
      }
    };
    const cx = stage.width / 2 + g.cx;
    const cy = stage.height / 2 + g.cy;
    set(shapeRef.current, {
      x: -g.hx,
      y: -g.hy,
      width: g.hx * 2,
      height: g.hy * 2,
      rx: g.rx,
      ry: g.ry,
      fill: g.invert ? '#000' : '#fff',
      transform: `translate(${cx.toFixed(3)} ${cy.toFixed(3)}) rotate(${state.rotation})`,
    });
    set(backRef.current, { width: stage.width, height: stage.height, fill: g.invert ? '#fff' : '#000' });
    set(maskRef.current, { x: 0, y: 0, width: stage.width, height: stage.height });
    // 模糊区域往外扩，画面边上的羽化才不会被截断
    const pad = g.sigma * 4;
    set(filterRef.current, { x: -pad, y: -pad, width: stage.width + pad * 2, height: stage.height + pad * 2 });
    set(blurRef.current, { stdDeviation: Math.max(0.01, g.sigma) });
    if (g.sigma > 0.05) set(softRef.current, { filter: `url(#${CSS.escape(`${id}-soft`)})` });
    else softRef.current?.removeAttribute('filter');
  }, [id]);

  useLayoutEffect(() => {
    register(clipId, { paint });
    return () => register(clipId, null);
  }, [clipId, paint, register]);

  return (
    <svg aria-hidden width="0" height="0" className="absolute pointer-events-none">
      <defs>
        <filter ref={filterRef} id={`${id}-soft`} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feGaussianBlur ref={blurRef} />
        </filter>
        <mask ref={maskRef} id={id} maskUnits="userSpaceOnUse">
          <rect ref={backRef} />
          <g ref={softRef}>
            <rect ref={shapeRef} />
          </g>
        </mask>
      </defs>
    </svg>
  );
}
