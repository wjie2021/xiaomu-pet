/**
 * 启动 Electron 的小包装：确保 ELECTRON_RUN_AS_NODE 不会把应用当成 Node 跑。
 *
 * 某些开发环境（含 DSH 终端）会设置 ELECTRON_RUN_AS_NODE=1，这会让
 * `electron .` 以 Node 模式启动，require('electron').app 为 undefined。
 * 这里显式清掉该变量再拉起 Electron，并把退出码透传出去。
 */
import { spawn } from 'node:child_process';
import electron from 'electron';

const args = ['.', ...process.argv.slice(2)];
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, args, { stdio: 'inherit', env, cwd: process.cwd() });
child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 1);
});
