/**
 * 多屏坐标与窗口位置（W-04 / PET-01 风险点）。
 *
 * 全部为纯函数：输入显示器工作区与窗口矩形，输出安全的窗口位置。
 * Electron 的 screen 模块只负责提供数据，换算逻辑留在这里以便离线测试（R-02）。
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayLike {
  id: number;
  workArea: Rect;
  scaleFactor: number;
}

export interface SizeLike {
  width: number;
  height: number;
}

/** 至少这么多像素落在某个显示器工作区内，才认为窗口「找得回来」。 */
export const MIN_VISIBLE_PX = 32;

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function intersectionArea(a: Rect, b: Rect): number {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}

export function isVisibleOnAnyDisplay(
  bounds: Rect,
  displays: DisplayLike[],
  minVisiblePx: number = MIN_VISIBLE_PX,
): boolean {
  return displays.some((display) => {
    const area = intersectionArea(bounds, display.workArea);
    return area > 0 && Math.sqrt(area) >= Math.min(minVisiblePx, Math.min(bounds.width, bounds.height));
  });
}

/** 把窗口完全收进最近/面积最大的显示器工作区，留出 margin 边距。 */
export function clampToDisplays(bounds: Rect, displays: DisplayLike[], margin = 0): Rect {
  if (displays.length === 0) return { ...bounds };
  const target = pickDisplay(bounds, displays);
  const area = target.workArea;
  const width = Math.min(bounds.width, Math.max(1, area.width - margin * 2));
  const height = Math.min(bounds.height, Math.max(1, area.height - margin * 2));
  const x = Math.round(Math.min(Math.max(bounds.x, area.x + margin), area.x + area.width - width - margin));
  const y = Math.round(Math.min(Math.max(bounds.y, area.y + margin), area.y + area.height - height - margin));
  return { x, y, width, height };
}

/** 选择与窗口重叠面积最大的显示器；完全不重叠时选主屏（displays[0]）。 */
export function pickDisplay(bounds: Rect, displays: DisplayLike[]): DisplayLike {
  let best = displays[0]!;
  let bestArea = -1;
  for (const display of displays) {
    const area = intersectionArea(bounds, display.workArea);
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  return best;
}

export function centerOnDisplay(size: SizeLike, display: DisplayLike): Rect {
  const area = display.workArea;
  return {
    x: Math.round(area.x + (area.width - size.width) / 2),
    y: Math.round(area.y + (area.height - size.height) / 2),
    width: size.width,
    height: size.height,
  };
}

/** 所有显示器工作区的并集（跨屏拖动时允许窗口骑在两个屏幕之间）。 */
export function unionWorkArea(displays: DisplayLike[]): Rect | null {
  if (displays.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const display of displays) {
    const area = display.workArea;
    minX = Math.min(minX, area.x);
    minY = Math.min(minY, area.y);
    maxX = Math.max(maxX, area.x + area.width);
    maxY = Math.max(maxY, area.y + area.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** 把窗口夹在并集区域内，用于拖动时防止宠物被拖出可见范围。 */
export function clampWithin(bounds: Rect, area: Rect): Rect {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.round(Math.min(Math.max(bounds.x, area.x), area.x + area.width - width)),
    y: Math.round(Math.min(Math.max(bounds.y, area.y), area.y + area.height - height)),
    width,
    height,
  };
}

/** 保存的位置仍可见就用保存值，否则回到主屏居中。 */
export function recoverBounds(
  saved: Rect,
  displays: DisplayLike[],
  fallbackSize?: SizeLike,
): { bounds: Rect; shifted: boolean; reason: 'saved' | 'clamped' | 'recentered' } {
  if (displays.length === 0) {
    return { bounds: { ...saved }, shifted: false, reason: 'saved' };
  }
  if (isVisibleOnAnyDisplay(saved, displays)) {
    return { bounds: { ...saved }, shifted: false, reason: 'saved' };
  }
  const size = fallbackSize ?? { width: saved.width, height: saved.height };
  if (saved.width > 0 && saved.height > 0) {
    const clamped = clampToDisplays({ ...saved, ...size }, displays, 8);
    if (isVisibleOnAnyDisplay(clamped, displays)) {
      return { bounds: clamped, shifted: true, reason: 'clamped' };
    }
  }
  return { bounds: centerOnDisplay(size, displays[0]!), shifted: true, reason: 'recentered' };
}
