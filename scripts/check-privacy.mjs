/**
 * 隐私与安全静态检查（W-10 / 治理 §8 P1–P8）。
 * 与 check-boundaries 互补：这里检查「能力只允许出现在指定模块」，不检查依赖方向。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const srcDir = path.join(root, 'src');

/** @type {{id:string, describe:string, test:(rel:string,text:string)=>string[]}[]} */
const rules = [
  {
    id: 'P-CRED',
    describe: 'safeStorage 只允许出现在主进程的凭据/记忆加密模块',
    test: (rel, text) => {
      if (rel === 'main/credentials.ts' || rel === 'main/memory-repository.ts') return [];
      return text.includes('safeStorage') ? ['safeStorage'] : [];
    },
  },
  {
    id: 'P-NET',
    describe: '网络请求只允许出现在 core/adapters/（其余模块必须走适配器接口）',
    test: (rel, text) => {
      if (rel.startsWith('core/adapters/')) return [];
      const hits = [];
      const patterns = [/\bfetch\s*\(/g, /\bXMLHttpRequest\b/g, /\bnet\.request\b/g];
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) hits.push(match[0]);
      }
      return hits;
    },
  },
  {
    id: 'P-CAPTURE',
    describe: 'desktopCapturer 只允许出现在 src/main/app.ts',
    test: (rel, text) => {
      if (rel === 'main/app.ts') return [];
      return text.includes('desktopCapturer') ? ['desktopCapturer'] : [];
    },
  },
  {
    id: 'P-MEDIA',
    describe: 'getUserMedia 只允许出现在对话面板（按住说话）与平台样机页面',
    test: (rel, text) => {
      if (rel.startsWith('renderer/bubble/') || rel.startsWith('renderer/lab/')) return [];
      return text.includes('getUserMedia') ? ['getUserMedia'] : [];
    },
  },
  {
    id: 'P-CLIP',
    describe: '不读取剪贴板（PRD §6 最少采集）',
    test: (rel, text) => {
      const hits = [];
      for (const match of text.matchAll(/(?:navigator\.)?clipboard\s*\.|readText\s*\(|readHTML\s*\(/g)) {
        hits.push(match[0]);
      }
      return hits;
    },
  },
  {
    id: 'P-AUTH',
    describe: 'authorization 鉴权头只允许出现在模型适配器里',
    test: (rel, text) => {
      if (rel.startsWith('core/adapters/')) return [];
      const hits = [];
      for (const match of text.matchAll(/authorization['"]?\s*:/gi)) hits.push(match[0]);
      return hits;
    },
  },
];

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (full.endsWith('.ts') || full.endsWith('.tsx')) files.push(full);
  }
  return files;
}

let violations = 0;
const files = walk(srcDir);
for (const file of files) {
  const rel = path.relative(srcDir, file).split(path.sep).join('/');
  const text = readFileSync(file, 'utf8');
  for (const rule of rules) {
    for (const hit of rule.test(rel, text)) {
      violations += 1;
      console.error(`[privacy] ${rule.id} ${rel}: ${rule.describe} -> ${hit}`);
    }
  }
}

if (violations > 0) {
  console.error(`[privacy] FAILED: ${violations} violation(s) in ${files.length} file(s)`);
  process.exit(1);
}
console.log(`[privacy] ok (${files.length} files, ${rules.length} rules)`);
