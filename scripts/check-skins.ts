/**
 * 检查磁盘上的皮肤包是否通过校验（W-05）。
 * 用法：node --import tsx scripts/check-skins.ts
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { validateSkin } from '../src/shared/skin.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const skinsDir = path.join(repoRoot, 'skins');

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

let failures = 0;
const manifests: string[] = [];
for (const skinId of readdirSync(skinsDir)) {
  const dir = path.join(skinsDir, skinId);
  if (!statSync(dir).isDirectory()) continue;
  const file = path.join(dir, 'manifest.json');
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const rootDir = `skins/${skinId}`;
    const availableFiles = new Set(walk(dir).map((rel) => `${rootDir}/${rel}`));
    const result = validateSkin(raw, { rootDir, availableFiles });
    if (!result.ok) {
      failures += 1;
      console.error(`[check-skins] ${skinId}: ${result.code} — ${result.detail}`);
    } else {
      manifests.push(skinId);
      console.log(
        `[check-skins] ${skinId}: ok (${result.skin.actions.length} actions, missing recommended: ${
          result.skin.missingRecommended.join(', ') || 'none'
        })`,
      );
    }
  } catch (error) {
    failures += 1;
    console.error(`[check-skins] ${skinId}: ${(error as Error).message}`);
  }
}

if (manifests.length < 2) {
  console.error(`[check-skins] expected at least 2 skins, found ${manifests.length}`);
  failures += 1;
}
if (failures > 0) {
  console.error(`[check-skins] FAILED: ${failures} problem(s)`);
  process.exit(1);
}
console.log('[check-skins] ok');
