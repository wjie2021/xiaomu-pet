/**
 * 主进程路径解析：仓库布局在开发期与打包后不同，统一在这里算。
 */
import { app } from 'electron';
import path from 'node:path';

/** 开发期是仓库根目录；打包后是 app.asar 根。 */
export const appRoot = app.getAppPath();

export const skinsDir = path.join(appRoot, 'skins');
export const assetsDir = path.join(appRoot, 'assets');
export const distDir = path.join(appRoot, 'dist');
export const rendererDir = (name: string): string => path.join(distDir, 'renderer', name);

export function rendererFile(name: string, file = 'index.html'): string {
  return path.join(rendererDir(name), file);
}

export function skinDir(skinId: string): string {
  return path.join(skinsDir, skinId);
}

/** 应用/托盘图标（开发期由 scripts/gen_icons.py 生成）。 */
export function iconPath(name: 'app.png' | 'tray.png' | 'tray@2x.png'): string {
  return path.join(assetsDir, 'icons', name);
}

/** 皮肤帧的相对路径 → file:// URL，供 canvas 加载。 */
export function skinFileUrl(skinId: string, relative: string): string {
  const full = path.join(skinDir(skinId), relative);
  return `file://${full.replace(/\\/g, '/')}`;
}
