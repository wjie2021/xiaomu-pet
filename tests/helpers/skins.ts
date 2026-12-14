/**
 * 测试辅助：从磁盘加载两套测试皮肤并构建注册表。
 * 只在测试/脚本里使用 node:fs（core 层不允许读盘）。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { validateSkin, type ValidatedSkin } from '../../src/shared/skin.ts';
import { InMemorySkinRegistry } from '../../src/core/pet/registry.ts';

export const repoRoot = path.resolve(import.meta.dirname, '../..');
export const skinsDir = path.join(repoRoot, 'skins');

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

export function loadSkin(skinId: string): ValidatedSkin {
  const dir = path.join(skinsDir, skinId);
  const raw: unknown = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const rootDir = `skins/${skinId}`;
  const availableFiles = new Set(walk(dir).map((rel) => `${rootDir}/${rel}`));
  const result = validateSkin(raw, { rootDir, availableFiles });
  if (!result.ok) {
    throw new Error(`skin ${skinId} invalid: ${result.code} — ${result.detail}`);
  }
  return result.skin;
}

export function readRawManifest(skinId: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(readFileSync(path.join(skinsDir, skinId, 'manifest.json'), 'utf8'));
  if (typeof raw !== 'object' || raw === null) throw new Error(`bad manifest for ${skinId}`);
  return raw as Record<string, unknown>;
}

export function loadAllSkins(): ValidatedSkin[] {
  return readdirSync(skinsDir)
    .filter((name) => statSync(path.join(skinsDir, name)).isDirectory())
    .map(loadSkin);
}

export function makeRegistry(currentId = 'xiaomu-test-a'): InMemorySkinRegistry {
  return new InMemorySkinRegistry(loadAllSkins(), currentId);
}
