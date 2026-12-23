/** 从素材库拖到时间轴。拖动途中浏览器不给读 dataTransfer 的内容，所以另存一份供时间轴画落点 */
export const ASSET_MIME = 'application/x-jsoncut-asset';

let dragging: { assetId: string; type: 'video' | 'audio'; duration: number } | null = null;

export const getDraggedAsset = () => dragging;
export const setDraggedAsset = (next: typeof dragging) => {
  dragging = next;
};
