/**
 * 截图预览上的裁剪选择 → 原图坐标（VIS-01 区域裁剪）。
 *
 * 预览图按 contain 显示，因此屏幕坐标需要换算回原图像素；纯函数，便于测试。
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 预览元素的显示区域与图片原始尺寸。 */
export interface PreviewFit {
  /** 预览容器（或 img）在页面中的位置与尺寸。 */
  box: Rect;
  imageWidth: number;
  imageHeight: number;
}

/**
 * contain 模式下图片在容器内的实际显示矩形（可能留黑边）。
 */
export function containedRect(box: Rect, imageWidth: number, imageHeight: number): Rect {
  if (imageWidth <= 0 || imageHeight <= 0 || box.width <= 0 || box.height <= 0) {
    return { x: box.x, y: box.y, width: 0, height: 0 };
  }
  const scale = Math.min(box.width / imageWidth, box.height / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

/**
 * 把预览上的拖拽选择换算成原图像素矩形。
 * 返回值已裁到图片范围，最小边长为 1；无有效选择时返回 null。
 */
export function selectionToImageRect(
  start: { x: number; y: number },
  end: { x: number; y: number },
  fit: PreviewFit,
  minSize = 8,
): Rect | null {
  const shown = containedRect(fit.box, fit.imageWidth, fit.imageHeight);
  if (shown.width <= 0 || shown.height <= 0) return null;

  const left = Math.min(start.x, end.x);
  const top = Math.min(start.y, end.y);
  const right = Math.max(start.x, end.x);
  const bottom = Math.max(start.y, end.y);
  if (right - left < minSize || bottom - top < minSize) return null;

  // 裁到显示区域
  const clampedLeft = Math.max(left, shown.x);
  const clampedTop = Math.max(top, shown.y);
  const clampedRight = Math.min(right, shown.x + shown.width);
  const clampedBottom = Math.min(bottom, shown.y + shown.height);
  if (clampedRight - clampedLeft < 1 || clampedBottom - clampedTop < 1) return null;

  const scaleX = fit.imageWidth / shown.width;
  const scaleY = fit.imageHeight / shown.height;
  const sx = Math.floor((clampedLeft - shown.x) * scaleX);
  const sy = Math.floor((clampedTop - shown.y) * scaleY);
  const sw = Math.max(1, Math.round((clampedRight - clampedLeft) * scaleX));
  const sh = Math.max(1, Math.round((clampedBottom - clampedTop) * scaleY));

  return {
    x: sx,
    y: sy,
    width: Math.min(sw, fit.imageWidth - sx),
    height: Math.min(sh, fit.imageHeight - sy),
  };
}

/** 裁剪后的图片是否符合安全上限（防止异常尺寸进入 IPC）。 */
export function isReasonableCroppedImage(width: number, height: number, max = 4096): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width <= max && height <= max;
}
