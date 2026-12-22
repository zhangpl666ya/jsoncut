import type { TextStyle } from '../types.ts';

/** 与 index.css 里 body 的字体栈保持一致 */
export const DEFAULT_CAPTION_FONT =
  "'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', system-ui, -apple-system, BlinkMacSystemFont, sans-serif";

export function captionFontFamily(family?: string): string {
  const name = family?.trim();
  if (!name) return DEFAULT_CAPTION_FONT;
  const head = name.includes(',') || /^['"]/.test(name) ? name : `'${name}'`;
  return `${head}, ${DEFAULT_CAPTION_FONT}`;
}

/** 字幕盒子的外观；scale 是「屏幕像素 / 工程像素」，预览、编辑框与样式缩略图共用 */
export function captionBoxStyle(style: TextStyle | undefined, scale: number) {
  const padding = (style?.padding ?? 14) * scale;
  const stroke = style?.strokeWidth ?? 0;
  return {
    fontFamily: captionFontFamily(style?.fontFamily),
    fontSize: (style?.fontSize ?? 42) * scale,
    fontWeight: style?.fontWeight ?? 600,
    color: style?.color ?? '#111827',
    backgroundColor: style?.backgroundColor ?? 'rgba(255,255,255,0.88)',
    padding: `${padding * 0.65}px ${padding * 1.1}px`,
    borderRadius: (style?.borderRadius ?? 10) * scale,
    textAlign: style?.align ?? ('center' as const),
    lineHeight: 1.25,
    WebkitTextStroke:
      stroke > 0 ? `${Math.max(0.5, stroke * scale)}px ${style?.strokeColor || '#000000'}` : undefined,
    paintOrder: 'stroke fill',
  };
}
