/**
 * 从磁盘加载并校验皮肤包（W-05 校验器 + ADR-0003）。
 * 单个皮肤损坏不影响其他皮肤；全部损坏时启动失败并给出明确原因。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { validateSkin, type ValidatedSkin } from '../shared/skin.ts';
import { skinsDir } from './paths.ts';

export interface SkinLoadError {
  skinId: string;
  code: string;
  detail: string;
}

export interface SkinLoadResult {
  skins: ValidatedSkin[];
  errors: SkinLoadError[];
}

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

export function loadSkins(dir: string = skinsDir): SkinLoadResult {
  const skins: ValidatedSkin[] = [];
  const errors: SkinLoadError[] = [];
  if (!existsSync(dir)) {
    return { skins, errors: [{ skinId: '(root)', code: 'manifest_unreadable', detail: `skin dir missing: ${dir}` }] };
  }

  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    if (!existsSync(path.join(full, 'manifest.json'))) continue;
    try {
      const raw: unknown = JSON.parse(readFileSync(path.join(full, 'manifest.json'), 'utf8'));
      const rootDir = `skins/${name}`;
      const availableFiles = new Set(walk(full).map((rel) => `${rootDir}/${rel}`));
      const result = validateSkin(raw, { rootDir, availableFiles });
      if (result.ok) skins.push(result.skin);
      else errors.push({ skinId: name, code: result.code, detail: result.detail });
    } catch (error) {
      errors.push({ skinId: name, code: 'manifest_unreadable', detail: (error as Error).message });
    }
  }
  return { skins, errors };
}
