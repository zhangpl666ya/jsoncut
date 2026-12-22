import type { TextStyle } from '../types.ts';

/**
 * 字幕样式与排版的唯一数据源：界面的一键样式和 CLI / MCP 的 addText 共用。
 * 保持纯函数、无 node 依赖，浏览器与服务端都能直接引用。
 */

export type CaptionPreset = 'clean' | 'dark' | 'bold' | 'title' | 'minimal';

/** 数值按 1080p 画面给出，addText 会换算到工程尺寸 */
export const CAPTION_PRESETS: Record<CaptionPreset, { label: string; style: TextStyle; y: number }> = {
  clean: {
    label: '白底深字',
    y: 400,
    style: {
      fontSize: 48, fontWeight: 600, color: '#111827', backgroundColor: 'rgba(255,255,255,0.94)',
      padding: 20, borderRadius: 16, strokeWidth: 0, align: 'center',
    },
  },
  dark: {
    label: '深色底白字',
    y: 400,
    style: {
      fontSize: 48, fontWeight: 600, color: '#FFFFFF', backgroundColor: 'rgba(17,24,39,0.78)',
      padding: 20, borderRadius: 14, strokeWidth: 0, align: 'center',
    },
  },
  bold: {
    label: '短视频粗描边',
    y: 300,
    // 描边居中于字形且被填充盖住一半，实际可见约一半宽度
    style: {
      fontSize: 72, fontWeight: 900, color: '#FFFFFF', backgroundColor: 'transparent',
      strokeColor: '#000000', strokeWidth: 10, padding: 8, borderRadius: 0, align: 'center',
    },
  },
  title: {
    label: '居中大标题',
    y: 0,
    style: {
      fontSize: 104, fontWeight: 800, color: '#FFFFFF', backgroundColor: 'transparent',
      strokeColor: '#000000', strokeWidth: 6, padding: 12, borderRadius: 0, align: 'center',
    },
  },
  minimal: {
    label: '细字无底',
    y: 420,
    // 没有底色时靠一圈淡描边保证亮背景上也看得清
    style: {
      fontSize: 40, fontWeight: 400, color: '#FFFFFF', backgroundColor: 'transparent',
      strokeColor: 'rgba(0,0,0,0.6)', strokeWidth: 3, padding: 6, borderRadius: 0, align: 'center',
    },
  },
};

export function scaleStyle(style: TextStyle, k: number): TextStyle {
  const next: TextStyle = { ...style };
  // 缺省值与预览一致，不显式写出来就没法跟着画幅缩放
  next.fontSize = Math.max(8, Math.round((style.fontSize ?? 42) * k));
  next.padding = Math.round((style.padding ?? 14) * k);
  next.borderRadius = Math.round((style.borderRadius ?? 10) * k);
  if (style.strokeWidth) next.strokeWidth = Math.round(style.strokeWidth * k * 10) / 10;
  return next;
}

/** 按预览的排版规则（最宽 88%、行高 1.25、内边距 0.65/1.1）估算字幕框大小 */
export function estimateTextBox(text: string, style: TextStyle, canvasWidth: number): { width: number; height: number } {
  const size = style.fontSize ?? 42;
  const pad = style.padding ?? 14;
  const inner = Math.max(size, canvasWidth * 0.88 - pad * 2.2);
  let lines = 0;
  let widest = 0;
  for (const line of text.split('\n')) {
    let w = 0;
    for (const ch of line) w += ch.codePointAt(0)! > 0x2e7f ? size : size * 0.56;
    lines += Math.max(1, Math.ceil(w / inner));
    widest = Math.max(widest, Math.min(w, inner));
  }
  return { width: widest + pad * 2.2, height: lines * size * 1.25 + pad * 1.3 };
}

/** 让字幕框留在左右 5%、上下 8% 的安全区内；框比安全区还大时居中 */
export function keepInSafeArea(
  meta: { width: number; height: number },
  text: string,
  style: TextStyle,
  x: number,
  y: number,
  scale = 1
): { x: number; y: number } {
  const box = estimateTextBox(text, style, meta.width);
  const limX = Math.max(0, meta.width * 0.45 - (box.width * scale) / 2);
  const limY = Math.max(0, meta.height * 0.42 - (box.height * scale) / 2);
  return {
    x: Math.round(Math.max(-limX, Math.min(limX, x))),
    y: Math.round(Math.max(-limY, Math.min(limY, y))),
  };
}

export function captionLayout(
  meta: { width: number; height: number },
  text: string,
  preset: CaptionPreset,
  override?: TextStyle
): { style: TextStyle; y: number } {
  const def = CAPTION_PRESETS[preset];
  if (!def) throw new Error(`没有「${preset}」字幕样式，可选：${Object.keys(CAPTION_PRESETS).join(' / ')}。`);
  const style = { ...scaleStyle(def.style, Math.min(meta.width, meta.height) / 1080), ...override };
  let y = (def.y * meta.height) / 1080;
  // 竖屏短视频底部约五分之一会被平台按钮和文案盖住
  if (meta.height > meta.width) y = Math.min(y, meta.height * 0.26);
  return { style, y: keepInSafeArea(meta, text, style, 0, y).y };
}
