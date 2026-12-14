/**
 * Electron 主进程入口：单实例、生命周期、冒烟模式。
 * 具体窗口与业务在 PetApp 里，便于冒烟脚本复用同一套真实装配。
 */
import { app } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { PetApp } from './app.ts';
import { runSmoke } from './smoke.ts';
import { runRealModelCheck, configureModelFromEnv } from './real-check.ts';

const smoke = process.argv.includes('--smoke');
const lab = process.argv.includes('--lab');
const realCheck = process.argv.includes('--real-check');
const configureModel = process.argv.includes('--configure-model');
const toolMode = realCheck || configureModel;

// 2D 小窗口不需要 GPU：关闭硬件加速与 GPU 合成，避免常驻 GPU 进程占用（R-04 / 300MB 门槛）。
// 代价是软件光栅化；对 192×192、8fps 的透明窗可以忽略。V0.5 若引入骨骼动画再重新评估。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('in-process-gpu');

if (smoke) {
  // 冒烟不碰用户真实设置：用临时 userData。
  app.setPath('userData', path.join(os.tmpdir(), `xiaomu-smoke-${process.pid}`));
}

if (!toolMode && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let petApp: PetApp | null = null;

  app.on('second-instance', () => {
    petApp?.openBubble();
  });

  app.whenReady().then(async () => {
    // 真实模型验收/配置工具：不创建窗口，跑完即退出。
    if (toolMode) {
      try {
        const code = configureModel ? configureModelFromEnv() : await runRealModelCheck();
        app.exit(code);
      } catch (error) {
        console.log(JSON.stringify({ mode: realCheck ? 'real-check' : 'configure-model', ok: false, error: (error as Error).message }));
        app.exit(1);
      }
      return;
    }
    app.setAppUserModelId('com.xiaomu.pet');
    try {
      petApp = new PetApp({ smoke });
      await petApp.start();
    } catch (error) {
      console.error(`[xiaomu] 启动失败：${(error as Error).message}`);
      app.exit(1);
      return;
    }
    if (lab) petApp.openLab();
    if (smoke) {
      const code = await runSmoke(petApp, app.getPath('userData'));
      app.exit(code);
    }
  });

  // 有托盘/桌宠常驻，不因窗口全部关闭而退出（冒烟模式除外）。
  app.on('window-all-closed', () => {
    if (smoke) app.quit();
  });

  app.on('before-quit', () => {
    void petApp?.shutdown();
  });
}
