/**
 * 用户外观导入 / 删除（W-26 / SKIN-01）。
 *
 * - 只接受含 manifest.json 的目录，导入前用同一套校验器（ADR-0003）；
 * - 复制到 `<userData>/skins/<id>/`，与内置外观隔离；
 * - ID 冲突、坏包、路径穿越都会被拒绝，原外观保持不变。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { validateSkin, type ValidatedSkin } from '../shared/skin.ts';

export interface SkinImportFailure {
  ok: false;
  code: string;
  detail: string;
}

export interface SkinImportSuccess {
  ok: true;
  skin: ValidatedSkin;
}

export type SkinImportResult = SkinImportSuccess | SkinImportFailure;

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/** 校验一个外观包目录（不复制）。 */
export function inspectSkinDir(sourceDir: string): SkinImportResult {
  if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
    return { ok: false, code: 'manifest_unreadable', detail: '请选择包含 manifest.json 的外观包目录' };
  }
  const manifestPath = path.join(sourceDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { ok: false, code: 'manifest_unreadable', detail: '目录里没有 manifest.json' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return { ok: false, code: 'manifest_unreadable', detail: `manifest.json 无法解析：${(error as Error).message}` };
  }
  const normalizedRoot = sourceDir.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const availableFiles = new Set(walk(sourceDir).map((rel) => `${normalizedRoot}/${rel}`));
  const result = validateSkin(raw, { rootDir: sourceDir, availableFiles });
  if (!result.ok) return { ok: false, code: result.code, detail: result.detail };
  return { ok: true, skin: result.skin };
}

/** 把外观包复制到用户外观目录；id 冲突时拒绝。 */
export function importSkinDir(sourceDir: string, userSkinsDir: string, existingIds: Set<string>): SkinImportResult {
  const inspected = inspectSkinDir(sourceDir);
  if (!inspected.ok) return inspected;
  const skinId = inspected.skin.manifest.id;
  if (existingIds.has(skinId)) {
    return { ok: false, code: 'duplicate_id', detail: `已经存在同 ID 的外观：${skinId}（请修改 manifest 的 id）` };
  }

  mkdirSync(userSkinsDir, { recursive: true });
  const target = path.join(userSkinsDir, skinId);
  try {
    cpSync(sourceDir, target, { recursive: true, dereference: false });
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    return { ok: false, code: 'copy_failed', detail: `复制外观失败：${(error as Error).message}` };
  }

  // 复制完成后用真实目标路径再校验一次，避免复制过程中资源缺失。
  const revalidated = inspectSkinDir(target);
  if (!revalidated.ok) {
    rmSync(target, { recursive: true, force: true });
    return revalidated;
  }
  return revalidated;
}

/** 删除用户外观（只允许删 userSkinsDir 下的目录）。 */
export function deleteUserSkin(userSkinsDir: string, skinId: string): { ok: boolean; error?: string } {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(skinId)) return { ok: false, error: '外观 ID 不合法' };
  const target = path.join(userSkinsDir, skinId);
  const relative = path.relative(userSkinsDir, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return { ok: false, error: '路径不安全' };
  if (!existsSync(target)) return { ok: false, error: '外观不存在' };
  rmSync(target, { recursive: true, force: true });
  return { ok: true };
}
