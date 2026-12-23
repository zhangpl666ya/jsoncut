/** 每个工程各记各的播放头与时间轴缩放，换工程再回来还在原处。只存在本机界面里，不写进工程文件 */
export interface ViewState {
  time?: number;
  pxPerSec?: number;
  scrollLeft?: number;
}

const KEY = 'jsoncut.view';
const MAX = 40;

function readAll(): Record<string, ViewState> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
}

export const loadView = (path: string): ViewState | undefined => readAll()[path.toLowerCase()];

export function saveView(path: string, patch: ViewState): void {
  if (!path) return;
  const key = path.toLowerCase();
  const { [key]: old, ...rest } = readAll();
  // 最近用的放最后，超出数量时丢掉最旧的
  const entries = [...Object.entries(rest), [key, { ...old, ...patch }] as const].slice(-MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 存不了只是下次从头开始
  }
}
