export type ScenePropKind = 'text' | 'multiline' | 'number' | 'boolean' | 'color' | 'json';

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** 按参数当前值决定用什么控件编辑 */
export function scenePropKind(value: unknown): ScenePropKind {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') {
    if (HEX_COLOR.test(value)) return 'color';
    return value.includes('\n') || value.length > 26 ? 'multiline' : 'text';
  }
  return 'json';
}

/** <input type="color"> 只认 6 位写法 */
export function toHex6(value: string): string {
  if (!HEX_COLOR.test(value)) return '#000000';
  if (value.length === 7) return value.toLowerCase();
  return `#${[...value.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
}

export function sceneHtmlPath(src: string, projectPath: string): string {
  if (src.startsWith('template:') || /^([a-z]:[\\/]|[\\/])/i.test(src) || !projectPath) return src;
  const sep = projectPath.includes('\\') ? '\\' : '/';
  const dir = projectPath.slice(0, projectPath.lastIndexOf(sep));
  return `${dir}${sep}${src.replace(/^\.[\\/]/, '').replace(/[\\/]/g, sep)}`;
}
