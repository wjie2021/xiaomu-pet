/**
 * 构建脚本：核心库（ESM）+ Electron 主进程/preload（CJS）+ 渲染进程（IIFE）+ 页面静态文件。
 *
 * 自检：
 * - 核心产物不得包含 Node 内置模块或 Electron；
 * - 渲染产物不得包含 Node 内置模块、Electron 或 CommonJS require；
 * - 页面 HTML 必须存在，否则启动会白屏。
 */
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });

/** @type {{entry:string,out:string,format:'esm'|'cjs'|'iife',platform:'neutral'|'node'|'browser',external?:string[],kind:'core'|'main'|'renderer'}[]} */
const targets = [
  { entry: 'src/shared/protocol.ts', out: 'shared/protocol.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/shared/skin.ts', out: 'shared/skin.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/shared/state.ts', out: 'shared/state.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/shared/ipc.ts', out: 'shared/ipc.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/core/pet/registry.ts', out: 'core/pet/registry.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/core/pet/runtime.ts', out: 'core/pet/runtime.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/core/pet/hit-test.ts', out: 'core/pet/hit-test.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/core/host/position.ts', out: 'core/host/position.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  { entry: 'src/core/host/settings.ts', out: 'core/host/settings.mjs', format: 'esm', platform: 'neutral', kind: 'core' },
  {
    entry: 'src/main/main.ts',
    out: 'main/main.cjs',
    format: 'cjs',
    platform: 'node',
    external: ['electron'],
    kind: 'main',
  },
  {
    entry: 'src/preload/preload.ts',
    out: 'preload/preload.cjs',
    format: 'cjs',
    platform: 'node',
    external: ['electron'],
    kind: 'main',
  },
  { entry: 'src/renderer/pet/pet.ts', out: 'renderer/pet/pet.js', format: 'iife', platform: 'browser', kind: 'renderer' },
  { entry: 'src/renderer/bubble/bubble.ts', out: 'renderer/bubble/bubble.js', format: 'iife', platform: 'browser', kind: 'renderer' },
  { entry: 'src/renderer/lab/lab.ts', out: 'renderer/lab/lab.js', format: 'iife', platform: 'browser', kind: 'renderer' },
  { entry: 'src/renderer/capture/capture.ts', out: 'renderer/capture/capture.js', format: 'iife', platform: 'browser', kind: 'renderer' },
];

const forbidden = {
  core: [/from\s*['"]node:/, /require\(['"]node:/, /from\s*['"]electron['"]/],
  renderer: [/from\s*['"]node:/, /require\(['"]node:/, /from\s*['"]electron['"]/, /\brequire\(\s*['"]/],
  main: [/from\s*['"](?!electron)[a-z@][^'"]*['"]/], // 主进程只允许 electron 之外的相对/内置导入由类型检查保障
};

for (const target of targets) {
  const entryPath = path.join(root, target.entry);
  if (!existsSync(entryPath)) {
    console.error(`[build] missing entry: ${target.entry}`);
    process.exit(1);
  }
  await build({
    entryPoints: [entryPath],
    outfile: path.join(outDir, target.out),
    bundle: true,
    format: target.format,
    platform: target.platform,
    target: target.platform === 'browser' ? 'es2022' : 'node20',
    external: target.external ?? [],
    sourcemap: false,
    logLevel: 'warning',
    legalComments: 'none',
  });
  console.log(`[build] ${target.entry} -> dist/${target.out}`);
}

// 复制页面与样式（页面是静态文件，不进 bundle）。
const pages = [
  ['src/renderer/pet/index.html', 'renderer/pet/index.html'],
  ['src/renderer/bubble/index.html', 'renderer/bubble/index.html'],
  ['src/renderer/lab/index.html', 'renderer/lab/index.html'],
  ['src/renderer/capture/index.html', 'renderer/capture/index.html'],
];
for (const [from, to] of pages) {
  const target = path.join(outDir, to);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(path.join(root, from), target);
  console.log(`[build] ${from} -> dist/${to}`);
}

// 产物自检
let violations = 0;
for (const target of targets) {
  const file = path.join(outDir, target.out);
  const text = readFileSync(file, 'utf8');
  const patterns = target.kind === 'core' ? forbidden.core : target.kind === 'renderer' ? forbidden.renderer : [];
  for (const pattern of patterns) {
    if (pattern.test(text)) {
      console.error(`[build] forbidden pattern in dist/${target.out}: ${pattern}`);
      violations += 1;
    }
  }
}
for (const [, to] of pages) {
  const file = path.join(outDir, to);
  if (!existsSync(file) || statSync(file).size < 100) {
    console.error(`[build] page not copied: dist/${to}`);
    violations += 1;
  }
}
if (violations > 0) {
  console.error(`[build] FAILED: ${violations} problem(s)`);
  process.exit(1);
}
console.log('[build] ok');

// 保持 walk 可复用（打包资源时使用）
export function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}
