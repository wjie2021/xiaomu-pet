/**
 * 模块边界与隐私禁项检查（治理文档 §3）。
 * 纯静态扫描，不执行代码；命中任意规则即退出非零。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const srcDir = path.join(root, 'src');

/** @type {{id:string, describe:string, applies:(rel:string)=>boolean, test:(rel:string, text:string)=>string[]}[]} */
const rules = [
  {
    id: 'B1',
    describe: 'shared/ 只能引用 shared/ 内部的相对文件',
    applies: (rel) => rel.startsWith('shared/'),
    test: (rel, text) =>
      collectImports(text).filter((spec) => {
        if (!spec.startsWith('./') && !spec.startsWith('../')) return true;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
        return !resolved.startsWith('shared/');
      }),
  },
  {
    id: 'B2',
    describe: 'core/ 不得依赖 electron、Node 内置模块、main/、renderer/',
    applies: (rel) => rel.startsWith('core/'),
    test: (rel, text) =>
      collectImports(text).filter((spec) => {
        if (spec === 'electron' || spec.startsWith('electron/')) return true;
        if (spec.startsWith('node:')) return true;
        if (['fs', 'path', 'child_process', 'os', 'net', 'http'].includes(spec)) return true;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
        return resolved.startsWith('main/') || resolved.startsWith('renderer/') || resolved.startsWith('preload/');
      }),
  },
  {
    id: 'B3',
    describe: 'renderer/ 不得依赖 Node 内置模块或 Electron 主进程 API',
    applies: (rel) => rel.startsWith('renderer/'),
    test: (rel, text) =>
      collectImports(text).filter((spec) => spec.startsWith('node:') || spec === 'electron' || spec.startsWith('electron/')),
  },
  {
    id: 'B4',
    describe: '不得从环境变量读取模型/服务凭据（凭据只能来自系统凭据存储模块）',
    applies: () => true,
    test: (rel, text) => {
      // 例外：main/real-check.ts 是「--real-check / --configure-model」测试工具，
      // 只在显式工具模式运行（不进入 smoke/正常启动路径），密钥仅从环境变量读入内存、
      // 不写盘；配置 GUI 时仍写入系统凭据存储。
      if (rel === 'main/real-check.ts') return [];
      const hits = [];
      const re = /process\.env\.[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*/g;
      for (const match of text.matchAll(re)) hits.push(match[0]);
      return hits;
    },
  },
  {
    id: 'B5',
    describe: '不得读取剪贴板（PRD §6 最少采集）',
    applies: () => true,
    test: (rel, text) => {
      const hits = [];
      const re = /\b(?:readText|readHTML|clipboard\.read|navigator\.clipboard)/g;
      for (const match of text.matchAll(re)) hits.push(match[0]);
      return hits;
    },
  },
];

function collectImports(text) {
  const specs = [];
  const patterns = [
    /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s*['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) specs.push(match[1]);
  }
  return specs;
}

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (full.endsWith('.ts') || full.endsWith('.mts') || full.endsWith('.tsx')) files.push(full);
  }
  return files;
}

const files = walk(srcDir);
let violations = 0;

for (const file of files) {
  const rel = path.relative(srcDir, file).split(path.sep).join('/');
  const text = readFileSync(file, 'utf8');
  for (const rule of rules) {
    if (!rule.applies(rel)) continue;
    for (const hit of rule.test(rel, text)) {
      violations += 1;
      console.error(`[boundaries] ${rule.id} ${rel}: ${rule.describe} -> ${hit}`);
    }
  }
}

if (violations > 0) {
  console.error(`[boundaries] FAILED: ${violations} violation(s) in ${files.length} file(s)`);
  process.exit(1);
}
console.log(`[boundaries] ok (${files.length} files, ${rules.length} rules)`);
