/**
 * W-03 构建脚本：把无 DOM 的核心包打成可分发的 ESM 产物。
 *
 * W-08 之后会在这里补充 Electron 主进程 / preload / renderer 的 bundle。
 * 构建只做打包与产物检查，不修改源码、不联网。
 */
import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });

const entries = [
  { entry: 'src/shared/protocol.ts', out: 'shared/protocol.mjs' },
  { entry: 'src/shared/skin.ts', out: 'shared/skin.mjs' },
  { entry: 'src/core/pet/registry.ts', out: 'core/pet/registry.mjs' },
  { entry: 'src/core/pet/runtime.ts', out: 'core/pet/runtime.mjs' },
];

for (const { entry, out } of entries) {
  const entryPath = path.join(root, entry);
  if (!existsSync(entryPath)) {
    console.error(`[build] missing entry: ${entry}`);
    process.exit(1);
  }
  await build({
    entryPoints: [entryPath],
    outfile: path.join(outDir, out),
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    sourcemap: false,
    logLevel: 'warning',
  });
  console.log(`[build] ${entry} -> dist/${out}`);
}

// 产物自检：核心产物不得把 Node 内置模块或 Electron 打进去（core 必须能脱离宿主复用）。
const forbidden = [/from\s*['"]node:/, /require\(['"]node:/, /from\s*['"]electron['"]/];
let violations = 0;
for (const full of walk(outDir)) {
  const text = readFileSync(full, 'utf8');
  for (const pattern of forbidden) {
    if (pattern.test(text)) {
      console.error(`[build] forbidden import in ${path.relative(root, full)}: ${pattern}`);
      violations += 1;
    }
  }
}

if (violations > 0) {
  console.error(`[build] FAILED: ${violations} boundary violation(s) in bundle output`);
  process.exit(1);
}
console.log('[build] ok');

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (full.endsWith('.mjs')) files.push(full);
  }
  return files;
}
