/**
 * 目录分发打包（W-11）。
 *
 * 不引入 electron-builder（避免下载器与网络依赖）：直接把本机已安装的 Electron
 * 运行时复制到 release/，再把 dist / skins / assets 放进 resources/app。
 * V0.4 前再决定安装包、签名与更新渠道（见 ADR-0006）。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const electronPkg = JSON.parse(readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8'));

const releaseRoot = path.join(root, 'release');
const dirName = `xiaomu-pet-${version}-win32-x64`;
const target = path.join(releaseRoot, dirName);
const electronDist = path.join(root, 'node_modules/electron/dist');

if (!existsSync(electronDist)) {
  console.error('[package] 找不到 Electron 运行时：先运行 npm install');
  process.exit(1);
}
if (!existsSync(path.join(root, 'dist/main/main.cjs'))) {
  console.error('[package] 找不到构建产物：先运行 npm run build');
  process.exit(1);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });

console.log('[package] 复制 Electron 运行时…');
cpSync(electronDist, target, { recursive: true });

const exePath = path.join(target, 'electron.exe');
const appExePath = path.join(target, 'xiaomu-pet.exe');
if (existsSync(exePath)) renameSync(exePath, appExePath);

// 移除 Electron 自带示例应用，换成我们的 app。
const defaultAppAsar = path.join(target, 'resources', 'default_app.asar');
if (existsSync(defaultAppAsar)) rmSync(defaultAppAsar, { force: true });

const appDir = path.join(target, 'resources', 'app');
mkdirSync(appDir, { recursive: true });
for (const asset of ['dist', 'skins', 'assets']) {
  cpSync(path.join(root, asset), path.join(appDir, asset), { recursive: true });
}
writeFileSync(
  path.join(appDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'xiaomu-pet',
      version,
      private: true,
      description: '小沐 Xiaomu Pet · Windows 透明桌宠',
      main: 'dist/main/main.cjs',
    },
    null,
    2,
  )}\n`,
  'utf8',
);
writeFileSync(
  path.join(target, 'BUILD-INFO.json'),
  `${JSON.stringify(
    {
      name: 'xiaomu-pet',
      version,
      packagedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      electron: electronPkg.version,
      node: process.version,
      mode: 'unpacked-directory',
      notes: [
        '开发期内测用目录分发，未签名、未做安装器。',
        '用户数据在 %APPDATA%/xiaomu-pet（设置、日志、加密后的密钥、用量计数）。',
        '卸载：删除本目录即可；用户数据需在设置里清理，或手动删除上述目录。',
      ],
    },
    null,
    2,
  )}\n`,
  'utf8',
);

function directorySizeMB(dir) {
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    total += stat.isDirectory() ? directorySizeMB(full) : stat.size;
  }
  return total;
}

const sizeMB = (directorySizeMB(target) / (1024 * 1024)).toFixed(0);
console.log(`[package] 完成：release/${dirName}（约 ${sizeMB} MB）`);
console.log(`[package] 启动：release/${dirName}/xiaomu-pet.exe`);
console.log(`[package] 冒烟：release/${dirName}/xiaomu-pet.exe --smoke`);
