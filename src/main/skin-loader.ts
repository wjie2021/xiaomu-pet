/**
 * 从磁盘加载并校验皮肤包（W-05 校验器 + ADR-0003 / ADR-0010）。
 *
 * 支持多个目录（内置外观 + 用户导入外观）；单个皮肤损坏不影响其他皮肤；
 * 全部损坏时启动失败并给出明确原因。`rootDir` 使用绝对路径，便于文件加载与删除。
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

export function loadSkins(dirs: string | string[] = skinsDir): SkinLoadResult {
  const roots = Array.isArray(dirs) ? dirs : [dirs];
  const skins: ValidatedSkin[] = [];
  const errors: SkinLoadError[] = [];
  const seen = new Set<string>();

  for (const dir of roots) {
    if (!existsSync(dir)) {
      if (dir === roots[0]) {
        errors.push({ skinId: '(root)', code: 'manifest_unreadable', detail: `skin dir missing: ${dir}` });
      }
      continue;
    }
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (!statSync(full).isDirectory()) continue;
      if (!existsSync(path.join(full, 'manifest.json'))) continue;
      try {
        const raw: unknown = JSON.parse(readFileSync(path.join(full, 'manifest.json'), 'utf8'));
        const normalizedRoot = full.replace(/[\\/]+$/, '').replace(/\\/g, '/');
        const availableFiles = new Set(walk(full).map((rel) => `${normalizedRoot}/${rel}`));
        const result = validateSkin(raw, { rootDir: full, availableFiles });
        if (result.ok) {
          if (seen.has(result.skin.manifest.id)) {
            errors.push({
              skinId: result.skin.manifest.id,
              code: 'duplicate_id',
              detail: `皮肤 ID 与已加载外观重复，已跳过：${result.skin.manifest.id}`,
            });
            continue;
          }
          seen.add(result.skin.manifest.id);
          skins.push(result.skin);
        } else {
          errors.push({ skinId: name, code: result.code, detail: result.detail });
        }
      } catch (error) {
        errors.push({ skinId: name, code: 'manifest_unreadable', detail: (error as Error).message });
      }
    }
  }
  return { skins, errors };
}
