/** 预览画布登记播放时钟，让不持有时钟的面板也能拿到播放头位置（无需层层传参） */
let reader: (() => number) | null = null;

export function registerPlayhead(getTime: () => number): () => void {
  reader = getTime;
  return () => {
    if (reader === getTime) reader = null;
  };
}

export function readPlayhead(): number | undefined {
  return reader ? Number(reader().toFixed(2)) : undefined;
}
