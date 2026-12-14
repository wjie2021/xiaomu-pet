/**
 * 透明窗口的像素命中测试（PET-01「空白区域不挡点击」）。
 *
 * 纯函数：把 renderer 取到的 RGBA 像素与坐标放进来判断，方便在 Node 里测，
 * 也避免把「哪块算宠物」的规则散落在渲染代码里。
 */
export interface PixelSource {
  /** 紧密排列的 RGBA 数据，长度 ≥ width * height * 4。 */
  pixels: ArrayLike<number>;
  width: number;
  height: number;
}

export const DEFAULT_ALPHA_THRESHOLD = 8;

/** 读取指定像素的 alpha；越界返回 0（视为透明）。 */
export function alphaAt(source: PixelSource, x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return 0;
  if (x < 0 || y < 0 || x >= source.width || y >= source.height) return 0;
  const index = (y * source.width + x) * 4 + 3;
  return source.pixels[index] ?? 0;
}

/** 判断该点是否属于「宠物本体」：alpha 超过阈值才算点击目标。 */
export function isOpaqueAt(
  source: PixelSource,
  x: number,
  y: number,
  threshold: number = DEFAULT_ALPHA_THRESHOLD,
): boolean {
  return alphaAt(source, x, y) >= threshold;
}

/**
 * 统计不透明像素比例，用于冒烟测试检查「皮肤真的画出来了」，
 * 也用于诊断「窗口全透明导致用户看不见宠物」的情况。
 */
export function opaqueRatio(source: PixelSource, threshold: number = DEFAULT_ALPHA_THRESHOLD): number {
  const total = source.width * source.height;
  if (total === 0) return 0;
  let count = 0;
  for (let i = 3; i < source.pixels.length; i += 4) {
    if ((source.pixels[i] ?? 0) >= threshold) count += 1;
  }
  return count / total;
}
