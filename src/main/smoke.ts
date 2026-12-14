/**
 * 冒烟测试（W-04 / W-08 证据）：真实启动 Electron 主进程与宠物窗口，
 * 验证透明窗、渲染出像素、皮肤切换、位置记忆、找回、截图源枚举，并写出报告与截图。
 *
 * 运行：npm run smoke
 * 说明：截图证据来自测试皮肤，不含任何用户内容；截图数据本身不落盘（P2），只落窗口渲染结果。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';
import type { PetApp } from './app.ts';
import { appRoot, skinsDir } from './paths.ts';
import { opaqueRatio } from '../core/pet/hit-test.ts';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 8000, stepMs = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await sleep(stepMs);
  }
  return predicate();
}

export async function runSmoke(petApp: PetApp, userDataDir: string): Promise<number> {
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const outDir = path.join(appRoot, 'artifacts', day, 'smoke');
  mkdirSync(outDir, { recursive: true });

  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail });
    console.log(`[smoke] ${ok ? 'ok  ' : 'FAIL'} ${name} — ${detail}`);
  };

  const pet = petApp.windows.pet;
  if (!pet) {
    add('pet-window', false, '未创建宠物窗口');
    return finish(-1);
  }
  await sleep(1200);
  pet.showInactive();
  await sleep(500);

  const status = petApp.status();
  add(
    'capabilities',
    status.capabilities.version === 1 && status.capabilities.actions.includes('nod'),
    `skin=${status.capabilities.skinId} actions=${status.capabilities.actions.join(',')}`,
  );
  add(
    'frame-url',
    (status.frameUrl ?? '').endsWith('.png') && existsSync(fileURLToPath(status.frameUrl!)),
    status.frameUrl ?? 'null',
  );

  const displays = petApp.displayInfos();
  const bounds = pet.getBounds();
  const onScreen = displays.some(
    (display) =>
      bounds.x >= display.workArea.x - 1 &&
      bounds.y >= display.workArea.y - 1 &&
      bounds.x + bounds.width <= display.workArea.x + display.workArea.width + 1 &&
      bounds.y + bounds.height <= display.workArea.y + display.workArea.height + 1,
  );
  add(
    'bounds-on-screen',
    onScreen,
    `bounds=${JSON.stringify(bounds)} displays=${displays.map((d) => `${d.label}@${d.scaleFactor}x`).join(' | ')}`,
  );
  add('always-on-top', pet.isAlwaysOnTop(), `isAlwaysOnTop=${pet.isAlwaysOnTop()}`);

  const imageA = await pet.capturePage();
  const pngA = imageA.toPNG();
  writeFileSync(path.join(outDir, 'pet-a.png'), pngA);
  const bitmapA = imageA.toBitmap();
  const sizeA = imageA.getSize();
  const ratioA = opaqueRatio({ pixels: bitmapA, width: sizeA.width, height: sizeA.height });
  const cornerAlpha = bitmapA[3] ?? 0;
  add(
    'transparent-render',
    cornerAlpha < 16 && ratioA > 0.05,
    `cornerAlpha=${cornerAlpha} opaqueRatio=${ratioA.toFixed(3)} size=${sizeA.width}x${sizeA.height}`,
  );

  const turn = `smoke-${Date.now()}`;
  const send = (commandId: string, type: string, payload: Record<string, unknown>) =>
    petApp.dispatch({ version: 1, commandId, turnId: turn, type, payload });

  // 待机资源按门槛口径测：只有宠物窗口、没有对话面板/样机/截图占用。
  await sleep(2500);
  const idleMetrics = app.getAppMetrics();
  const idleMB = idleMetrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024;
  const breakdown = idleMetrics
    .map((metric) => `${metric.type}=${(metric.memory.workingSetSize / 1024).toFixed(1)}MB`)
    .join(' ');
  add(
    'idle-memory',
    idleMB > 0 && idleMB <= 300,
    `${idleMB.toFixed(1)} MB / ${idleMetrics.length} 个进程（单只宠物待机，门槛 300MB）| ${breakdown}`,
  );

  // 待机 CPU 采样：这里只做短时 sanity（30 分钟门槛需要长跑，见验收记录）。
  // Chromium 的 percentCPUUsage 在采样间隔抖动时可能返回负值，按 0 处理。
  const cpuSamples: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    await sleep(500);
    const metrics = app.getAppMetrics();
    const total = metrics.reduce((sum, metric) => sum + Math.max(0, metric.cpu.percentCPUUsage), 0);
    cpuSamples.push(total);
  }
  const cpuAvg = cpuSamples.reduce((sum, value) => sum + value, 0) / cpuSamples.length;
  add(
    'idle-cpu-sample',
    cpuAvg >= 0 && cpuAvg <= 10,
    `短时平均 ${cpuAvg.toFixed(2)}%（sanity 上限 10%；30 分钟长跑门槛 ≤2% 见 acceptance-v1.0-rc）`,
  );

  send(`${turn}-1`, 'playAction', { name: 'think' });
  await sleep(200);
  add('command-think', petApp.status().snapshot.action === 'think', petApp.status().snapshot.action);

  send(`${turn}-2`, 'showBubble', { text: '先给结论：选「仅预览」。', sequence: 1, final: true });
  await sleep(100);
  add('bubble-text', petApp.status().snapshot.bubble?.text === '先给结论：选「仅预览」。', String(petApp.status().snapshot.bubble?.text));

  send(`${turn}-3`, 'playSound', { soundId: 'tap' });
  send(`${turn}-3`, 'playSound', { soundId: 'tap' });
  send(`${turn}-4`, 'playAction', { name: 'nod' });
  await sleep(250);
  const soundEvents = petApp.diagnostics.events.filter((event) => event.type === 'soundPlayed');
  const duplicate = petApp.diagnostics.events.filter(
    (event) => event.type === 'failed' && event.code === 'duplicate_command',
  );
  add('sound-once', soundEvents.length === 1, `soundPlayed=${soundEvents.length} duplicate=${duplicate.length}`);

  const switched = petApp.switchSkin('xiaomu-test-b');
  await sleep(500);
  add(
    'skin-switch',
    switched.snapshot.skinId === 'xiaomu-test-b' && !switched.capabilities.actions.includes('nod'),
    `skin=${switched.snapshot.skinId} actions=${switched.capabilities.actions.join(',')}`,
  );
  const imageB = await pet.capturePage();
  const pngB = imageB.toPNG();
  writeFileSync(path.join(outDir, 'pet-b.png'), pngB);
  add('skin-render-differs', pngA.length > 1000 && pngB.length > 1000 && !pngA.equals(pngB), `a=${pngA.length}B b=${pngB.length}B`);

  // 缺动作回退：B 皮肤没有 nod
  send(`${turn}-5`, 'playAction', { name: 'nod' });
  await sleep(150);
  const fallback = petApp.diagnostics.events.filter(
    (event) => event.type === 'failed' && event.code === 'unsupported_action',
  );
  add('missing-action-fallback', fallback.length === 1, `unsupported_action=${fallback.length}`);

  // 保存的位置失效后能找回（A01）
  const recovered = await petApp.simulateLostWindow();
  const recoveredBounds = pet.getBounds();
  const visibleAgain = petApp.displayInfos().some(
    (display) =>
      recoveredBounds.x + recoveredBounds.width > display.workArea.x &&
      recoveredBounds.x < display.workArea.x + display.workArea.width &&
      recoveredBounds.y + recoveredBounds.height > display.workArea.y &&
      recoveredBounds.y < display.workArea.y + display.workArea.height,
  );
  add(
    'recover-offscreen',
    visibleAgain && recovered.recovered,
    `bounds=${JSON.stringify(recoveredBounds)} recovered=${recovered.recovered}`,
  );

  const settingsFile = path.join(userDataDir, 'settings.json');
  let persisted = false;
  if (existsSync(settingsFile)) {
    try {
      const raw = JSON.parse(readFileSync(settingsFile, 'utf8')) as { bounds?: { x: number; y: number } };
      persisted = raw.bounds?.x === recoveredBounds.x && raw.bounds?.y === recoveredBounds.y;
    } catch {
      persisted = false;
    }
  }
  add('settings-persisted', persisted, settingsFile);

  // 截图源枚举（VIS-01 风险）：只记录尺寸，不保存图像内容（P2）
  try {
    const sources = await petApp.listCaptureSources();
    const screens = sources.filter((source) => source.kind === 'screen');
    add('capture-sources', screens.length >= 1, `screens=${screens.length} windows=${sources.length - screens.length}`);
    if (screens[0]) {
      const captured = await petApp.captureSource(screens[0].id);
      add(
        'capture-result',
        captured.dataUrl.startsWith('data:image/png') && captured.width > 0,
        `${captured.width}x${captured.height}`,
      );
    }
  } catch (error) {
    add('capture-sources', false, (error as Error).message);
  }

  petApp.openBubble();
  await sleep(800);

  // 默认形象：像素 Q 版外观，要求库内存在、预览可读、生命行为动作齐全。
  // 本检查自己切到 pixel；随后的 human-skin 检查会切回人形，后续用例不受影响。
  const pixelSkin = petApp.skinLibrary().find((entry) => entry.id === 'xiaomu-pixel');
  const pixelStatus = petApp.switchSkin('xiaomu-pixel');
  add(
    'pixel-skin',
    !!pixelSkin &&
      (petApp.skinPreview('xiaomu-pixel') ?? '').startsWith('data:image/png') &&
      ['nod', 'rest', 'stretch', 'look'].every((action) =>
        pixelStatus.capabilities.actions.includes(action),
      ),
    `found=${!!pixelSkin} current=${pixelStatus.snapshot.skinId} actions=${pixelStatus.capabilities.actions.join(',')}`,
  );

  // ADR-0013 / PM：人形外观（过渡版）保留回归检查，要求可加载、动作完整、有预览
  const humanSkin = petApp.skinLibrary().find((entry) => entry.id === 'xiaomu-human');
  const humanStatus = petApp.switchSkin('xiaomu-human');
  add(
    'human-skin',
    !!humanSkin &&
      (petApp.skinPreview('xiaomu-human') ?? '').startsWith('data:image/png') &&
      humanStatus.capabilities.actions.includes('nod') &&
      humanStatus.capabilities.actions.includes('rest'),
    `found=${!!humanSkin} current=${humanStatus.snapshot.skinId}`,
  );

  // ADR-0012 / W-35：生命行为系统（本地状态机，不调用模型）
  const greetLife = petApp.simulateLifeGreet();
  add('life-greet', greetLife.lastBehavior === 'greet' && greetLife.activity === 'greet', `activity=${greetLife.activity}`);
  const hoverLife = petApp.simulateLifeHover();
  add('life-hover-look', hoverLife.lastBehavior === 'look', `last=${hoverLife.lastBehavior ?? ''}`);
  const dragStartLife = petApp.simulateLifeDrag('start');
  const dragEndLife = petApp.simulateLifeDrag('end');
  add(
    'life-drag-stretch',
    dragStartLife.lastBehavior === 'stretch' && dragEndLife.lastBehavior === 'look',
    `start=${dragStartLife.lastBehavior ?? ''} end=${dragEndLife.lastBehavior ?? ''}`,
  );
  const restLife = petApp.simulateLifeAdvance(6 * 60_000);
  add('life-idle-rest', restLife.activity === 'rest', `activity=${restLife.activity}`);
  petApp.setPaused(true);
  const pausedLife = petApp.simulateLifeAdvance(10 * 60_000);
  petApp.setPaused(false);
  const resumeLife = petApp.simulateLifeHover();
  petApp.openBubble();
  add(
    'life-pause-silent',
    pausedLife.paused && pausedLife.activity === 'idle' && resumeLife.lastBehavior === 'look',
    `paused=${pausedLife.paused} activity=${pausedLife.activity}`,
  );
  await sleep(800);
  add('bubble-window', !!petApp.windows.bubble && petApp.windows.bubble!.isVisible(), '对话面板已打开');

  // W-07 / A03：真实宿主里的对话（冒烟用模拟服务）
  const conversation = petApp.chat();
  if (!conversation) {
    add('chat-available', false, '对话服务未初始化');
  } else {
    petApp.sendChat('导出该选哪个？');
    const replied = await waitFor(() => {
      const chat = conversation.status();
      return !chat.active && chat.transcript.some((entry) => entry.role === 'assistant' && entry.final);
    }, 8000);
    const chatAfterReply = conversation.status();
    const assistant = [...chatAfterReply.transcript].reverse().find((entry) => entry.role === 'assistant');
    add(
      'chat-mock-reply',
      replied && !!assistant && assistant.text.length > 0 && chatAfterReply.isMock,
      `isMock=${chatAfterReply.isMock} model=${chatAfterReply.modelId} text=${(assistant?.text ?? '').slice(0, 40)}…`,
    );
    const bubble = petApp.status().snapshot.bubble;
    add(
      'chat-drives-bubble',
      !!bubble && !!assistant && bubble.text === assistant.text,
      `bubble=${(bubble?.text ?? '').slice(0, 24)}…`,
    );

    // 对话面板截图（证据）：仅测试内容，不涉及用户数据。
    if (petApp.windows.bubble) {
      petApp.windows.bubble.showInactive();
      await sleep(400);
      const chatImage = await petApp.windows.bubble.capturePage();
      const size = chatImage.getSize();
      if (size.width > 0) writeFileSync(path.join(outDir, 'bubble-chat.png'), chatImage.toPNG());
      add('chat-ui-capture', size.width > 200 && size.height > 200, `${size.width}x${size.height}`);
    }

    // 停止后旧轮次的迟到内容不得进入转写
    petApp.sendChat('再说一段会迟到的话');
    await sleep(60);
    petApp.stopChat();
    const beforeLate = conversation.status().transcript.filter((entry) => entry.role === 'assistant').length;
    await sleep(700);
    const afterLate = conversation.status();
    const lateAdded = afterLate.transcript.filter((entry) => entry.role === 'assistant').length - beforeLate;
    add(
      'chat-stop-isolates',
      !afterLate.active && lateAdded <= 0,
      `active=${afterLate.active} 新增助手消息=${lateAdded}`,
    );

    // 手动重试（失败/停止后允许，但不自动重发）
    const retryResult = conversation.retry();
    const retried = retryResult.ok
      ? await waitFor(() => !conversation.status().active, 8000)
      : false;
    add('chat-retry', retried && conversation.status().transcript.some((entry) => entry.role === 'assistant'), `ok=${retryResult.ok}`);

    add('life-familiarity', petApp.status().life.interactions >= 1, `interactions=${petApp.status().life.interactions} familiarity=${petApp.status().life.familiarity}`);
    add('life-status', !!petApp.status().life && ['idle', 'greet', 'rest', 'stretch', 'look', 'chat'].includes(petApp.status().life.activity), `activity=${petApp.status().life.activity}`);

    // 新会话清空短期上下文
    conversation.newSession();
    const afterNew = conversation.status();
    add(
      'chat-new-session',
      afterNew.contextTurns === 0 && afterNew.transcript.some((entry) => entry.role === 'system'),
      `contextTurns=${afterNew.contextTurns}`,
    );

    // PM 评审：宠物 + 对话面板（不含样机）的常驻内存基线，仅记录，用作新优化目标的起点
    const panelMetrics = app.getAppMetrics();
    const panelMB = panelMetrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024;
    add(
      'memory-with-panel',
      panelMB > 0,
      `${panelMB.toFixed(1)} MB / ${panelMetrics.length} 个进程（宠物+对话面板，PM 新目标 ≤350MB）`,
    );

    // W-12 / A04：截图选择与预览确认（来源枚举、排除自己、预览、确认/取消）
    const opened = petApp.openCapture();
    await sleep(600);
    const requestBeforeCapture = JSON.stringify(conversation.status().lastRequest);
    const captureSources = await petApp.listChatCaptureSources();
    const screens = captureSources.filter((source) => source.kind === 'screen');
    add(
      'capture-self-excluded',
      opened.ok && screens.length >= 1 && captureSources.every((source) => !/小沐/.test(source.name)),
      `sources=${captureSources.length} screens=${screens.length}`,
    );
    const preview = await petApp.takeCapture(screens[0]!.id);
    const previewOk = preview.width > 0 && preview.dataUrl.startsWith('data:image/png');
    add(
      'capture-preview',
      previewOk && petApp.diagnostics.pendingCapture && preview.capturedAt.length > 0,
      `${preview.width}x${preview.height} 来源=${preview.sourceLabel}`,
    );

    // 取消路径：确认前取消不得留下任何待发送截图
    petApp.cancelCapture();
    add('capture-cancel', !petApp.diagnostics.pendingCapture && !petApp.diagnostics.chatPendingImage, '取消后无待发送截图');

    // VIS-01 区域裁剪：确认时可以带裁剪后的 PNG（尺寸受安全上限约束）
    await petApp.takeCapture(screens[0]!.id);
    const cropped = petApp.confirmCapture({
      dataUrl:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      width: 64,
      height: 40,
    });
    add(
      'capture-crop',
      cropped.chat.pendingImage?.width === 64 &&
        cropped.chat.pendingImage?.height === 40 &&
        (cropped.chat.pendingImage?.sourceLabel ?? '').includes('裁剪'),
      `pending=${cropped.chat.pendingImage?.width ?? 0}x${cropped.chat.pendingImage?.height ?? 0}`,
    );
    conversation.clearPendingImage('user');
    add(
      'capture-crop-invalid-rejected',
      (() => {
        try {
          petApp.confirmCapture({ dataUrl: 'data:image/jpeg;base64,AA==', width: 10, height: 10 });
          return false;
        } catch {
          return true;
        }
      })(),
      '非 PNG 的裁剪载荷被拒绝',
    );

    // 确认路径：确认后挂到对话输入，随下一条消息发送一次
    await petApp.takeCapture(screens[0]!.id);
    const confirmed = petApp.confirmCapture();
    add(
      'capture-confirm',
      !!confirmed.chat.pendingImage && petApp.diagnostics.chatPendingImage,
      `pending=${confirmed.chat.pendingImage?.sourceLabel ?? 'null'}`,
    );
    // 确认截图本身不应产生任何模型请求：只有发消息才会外发（VIS-01「确认前无请求」）
    add(
      'capture-no-request-before-send',
      JSON.stringify(conversation.status().lastRequest) === requestBeforeCapture,
      '截图预览与确认都没有触发模型请求',
    );

    petApp.sendChat('这张截图里能看到什么？');
    const visionAnswered = await waitFor(() => {
      const chat = conversation.status();
      return !chat.active && chat.transcript.some((entry) => entry.role === 'assistant' && entry.final && entry.withImage);
    }, 8000);
    const visionStatus = conversation.status();
    const visionEntry = [...visionStatus.transcript].reverse().find((entry) => entry.role === 'assistant');
    add(
      'vision-mock-reply',
      visionAnswered && !!visionEntry?.withImage && visionStatus.pendingImage === null,
      `withImage=${visionEntry?.withImage} pending=${visionStatus.pendingImage !== null}`,
    );

    // 图片轮重试必须重新预览确认（VIS-01）
    const blockedRetry = conversation.retry();
    add(
      'image-retry-blocked',
      !blockedRetry.ok && blockedRetry.reason === 'requires-image',
      `ok=${blockedRetry.ok} reason=${blockedRetry.reason ?? ''}`,
    );

    // 暂停时拒绝新的截图（SAFE-01）
    petApp.setPaused(true);
    const pausedCapture = petApp.openCapture();
    petApp.setPaused(false);
    add('capture-paused-refused', !pausedCapture.ok, pausedCapture.error ?? '未返回错误');

    // 对话面板在「用过截图」后的界面证据（只含我们自己的 UI 与测试文本）
    if (petApp.windows.bubble) {
      petApp.windows.bubble.showInactive();
      await sleep(400);
      const imageUi = await petApp.windows.bubble.capturePage();
      const size = imageUi.getSize();
      if (size.width > 0) writeFileSync(path.join(outDir, 'bubble-image.png'), imageUi.toPNG());
      add('image-ui-capture', size.width > 200 && size.height > 200, `${size.width}x${size.height}`);
    }

    // 日志与状态里不得出现图像数据（P3）
    const imageLogText = readFileSync(petApp.diagnostics.logFile, 'utf8');
    add(
      'image-not-in-log',
      !imageLogText.includes('data:image') && imageLogText.includes('capture.preview') && imageLogText.includes('capture.attached'),
      '日志只有 capture.preview/capture.attached 事件与尺寸',
    );

    // W-14：画面摘要 + 「现在呢」必须重截（A06）
    const summaryStatus = conversation.status();
    const imageRequest = summaryStatus.lastRequest;
    add(
      'vision-summary',
      !!summaryStatus.lastVisionSummary && summaryStatus.lastVisionSummary.text.length > 0 && imageRequest?.hasImage === true,
      `摘要=${(summaryStatus.lastVisionSummary?.text ?? '').slice(0, 24)}… 请求带图=${imageRequest?.hasImage}`,
    );

    petApp.sendChat('现在呢？');
    const askedCurrent = await waitFor(() => {
      const chat = conversation.status();
      return !chat.active && chat.transcript.some((entry) => entry.role === 'system' && entry.text.includes('重新截图'));
    }, 8000);
    const afterNow = conversation.status();
    add(
      'fresh-image-hint',
      askedCurrent && afterNow.lastRequest?.hasImage === false,
      `提示=${askedCurrent} 本轮带图=${afterNow.lastRequest?.hasImage}`,
    );
    add(
      'payload-text-only',
      (afterNow.lastRequest?.systemCount ?? 0) >= 1 && afterNow.lastRequest?.messageCount !== undefined,
      `消息数=${afterNow.lastRequest?.messageCount} 系统消息=${afterNow.lastRequest?.systemCount}`,
    );

    conversation.newSession();
    add(
      'new-session-clears-vision',
      conversation.status().lastVisionSummary === null,
      '新会话不再携带旧截图摘要',
    );

    // W-15：磁盘上不得出现任何截图文件
    const imageExt = /\.(png|jpe?g|webp|bmp)$/i;
    const audioExt = /\.(wav|webm|mp3|ogg|m4a)$/i;
    const strayImages: string[] = [];
    const strayAudio: string[] = [];
    const walkUserData = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        const stat = statSync(full);
        if (stat.isDirectory()) walkUserData(full);
        else if (imageExt.test(name)) strayImages.push(full);
        else if (audioExt.test(name)) strayAudio.push(full);
      }
    };
    walkUserData(userDataDir);
    add('capture-not-on-disk', strayImages.length === 0, `userData 内图片文件=${strayImages.length}`);
    add('audio-not-on-disk', strayAudio.length === 0, `userData 内音频文件=${strayAudio.length}`);

    // W-15：锁屏/休眠清空待发送截图并停止在途轮次
    petApp.openCapture();
    await sleep(500);
    await petApp.takeCapture(screens[0]!.id);
    petApp.confirmCapture();
    const beforeLock = petApp.diagnostics;
    petApp.handleScreenLock();
    const afterLock = petApp.diagnostics;
    add(
      'lock-clears-image',
      beforeLock.chatPendingImage && !afterLock.chatPendingImage && !afterLock.pendingCapture && !conversation.status().active,
      `锁屏前待发送=${beforeLock.chatPendingImage} 锁屏后=${afterLock.chatPendingImage}`,
    );

    // W-17 / W-18：语音链路（模拟服务）——空录音不提交、转写后提交、回答自动分句播报
    const voiceBefore = petApp.diagnostics.voice;
    const emptyClip = await petApp.submitVoiceClip(new ArrayBuffer(120), 'audio/webm');
    add(
      'voice-empty-clip',
      !emptyClip.ok && emptyClip.reason === 'empty',
      `ok=${emptyClip.ok} reason=${emptyClip.reason ?? ''}`,
    );

    const clipResult = await petApp.submitVoiceClip(petApp.sampleVoiceClip(150), 'audio/wav');
    const voiceAnswered = await waitFor(() => {
      const chat = conversation.status();
      return (
        !chat.active &&
        chat.transcript.some((entry) => entry.role === 'assistant' && entry.final && entry.text.length > 0) &&
        chat.transcript.some((entry) => entry.role === 'user' && entry.text === (clipResult.text ?? '__none__'))
      );
    }, 8000);
    add(
      'voice-transcribe-send',
      clipResult.ok && !!clipResult.text && voiceAnswered,
      `text=${(clipResult.text ?? '').slice(0, 20)}…`,
    );
    add(
      'voice-speak-start',
      petApp.diagnostics.voice.synthesized > voiceBefore.synthesized,
      `synthesized=${petApp.diagnostics.voice.synthesized}（前 ${voiceBefore.synthesized}）`,
    );

    // 静音：回答照常显示，但不合成/播报
    const synthBeforeMute = petApp.diagnostics.voice.synthesized;
    petApp.setMuted(true);
    conversation.send('静音下这条回答不要播报');
    await waitFor(() => !conversation.status().active, 8000);
    await sleep(400);
    petApp.setMuted(false);
    add(
      'voice-muted-no-speak',
      petApp.diagnostics.voice.synthesized === synthBeforeMute,
      `synthesized=${petApp.diagnostics.voice.synthesized}（静音前 ${synthBeforeMute}）`,
    );

    // 转写失败：可读错误、不产生轮次
    const userTurnsBeforeFailure = conversation.status().transcript.filter((entry) => entry.role === 'user').length;
    petApp.configureVoiceFailure('network');
    const failedVoice = await petApp.submitVoiceClip(petApp.sampleVoiceClip(150), 'audio/wav');
    petApp.configureVoiceFailure(null);
    add(
      'voice-failure-readable',
      !failedVoice.ok && failedVoice.reason === 'network' && !!failedVoice.message &&
        conversation.status().transcript.filter((entry) => entry.role === 'user').length === userTurnsBeforeFailure,
      `reason=${failedVoice.reason ?? ''} message=${failedVoice.message ?? ''}`,
    );

    // 停止播报：清空队列、之后不再有新的 speechStarted
    conversation.send('这条回答会分句播报，然后被停止');
    await waitFor(() => !conversation.status().active, 8000);
    await sleep(80);
    const speechStartedBeforeStop = petApp.diagnostics.events.filter((event) => event.type === 'speechStarted').length;
    petApp.stopSpeech();
    await sleep(600);
    const speechStartedAfterStop = petApp.diagnostics.events.filter((event) => event.type === 'speechStarted').length;
    add(
      'voice-stop-clears',
      !petApp.diagnostics.voice.speaking &&
        petApp.diagnostics.voice.queued === 0 &&
        speechStartedAfterStop === speechStartedBeforeStop,
      `speaking=${petApp.diagnostics.voice.speaking} queued=${petApp.diagnostics.voice.queued} 新增播报=${speechStartedAfterStop - speechStartedBeforeStop}`,
    );

    // 语音服务配置：没有真实服务地址/密钥时必须留在模拟服务（不静默外发音频）
    petApp.setSpeechConfig({ sttModel: 'whisper-1', ttsModel: 'tts-1', ttsVoice: 'alloy' });
    const fallbackVoice = petApp.diagnostics.voice;
    add(
      'voice-mode-fallback',
      fallbackVoice.isMock && fallbackVoice.sttId.startsWith('mock') && fallbackVoice.ttsId.startsWith('mock'),
      `stt=${fallbackVoice.sttId} tts=${fallbackVoice.ttsId}`,
    );
    petApp.setSpeechConfig({ sttModel: '', ttsModel: '', ttsVoice: '' });

    // W-19：合成失败必须降级为字幕（文字完整、不阻塞）
    petApp.configureVoiceTtsFailure('server');
    conversation.send('合成失败时文字仍然要完整出现');
    await waitFor(() => !conversation.status().active, 8000);
    await sleep(400);
    const degradeTranscript = conversation.status().transcript;
    const degradeAssistant = [...degradeTranscript].reverse().find((entry) => entry.role === 'assistant' && entry.final);
    add(
      'voice-tts-failure-degrade',
      !!degradeAssistant && degradeAssistant.text.length > 0 && !!petApp.diagnostics.voice.lastError && !petApp.diagnostics.voice.speaking,
      `文字=${(degradeAssistant?.text ?? '').slice(0, 18)}… error=${petApp.diagnostics.voice.lastError ?? ''}`,
    );
    petApp.configureVoiceTtsFailure(null);
    petApp.stopSpeech();

    // W-19：语音日志不得包含转写文本或音频数据
    const voiceLogText = readFileSync(petApp.diagnostics.logFile, 'utf8');
    // AUD-01：语音说「帮我看看这个页面」→ 打开截图预览并等待确认，不自动提问
    petApp.setVoiceTextOverride('小沐帮我看看这个页面是什么意思');
    const screenIntent = await petApp.submitVoiceClip(petApp.sampleVoiceClip(150), 'audio/wav');
    add(
      'voice-screen-intent',
      screenIntent.ok &&
        screenIntent.screenRequest === true &&
        !!petApp.windows.capture &&
        !conversation.status().active,
      `ok=${screenIntent.ok} screenRequest=${screenIntent.screenRequest ?? false}`,
    );
    petApp.setVoiceTextOverride(null);
    petApp.cancelCapture();
    await sleep(200);

    add(
      'voice-log-no-content',
      !voiceLogText.includes('模拟转写') && !voiceLogText.includes('data:audio') && voiceLogText.includes('voice.transcribed'),
      '日志只有 voice.transcribed（字数）与播报事件',
    );

    // W-21/W-22/W-23：长期记忆（MEM-02/03）
    // 1) 口令/支付类内容拒绝写入
    conversation.newSession();
    const secretSend = conversation.send('记住：我的密码是 abc123');
    await waitFor(() => !conversation.status().active, 8000);
    add(
      'memory-secret-rejected',
      secretSend.ok && petApp.status().memory.pending === null && petApp.listMemories().length === 0 &&
        conversation.status().transcript.some((entry) => entry.role === 'error' && entry.errorCode === 'memory_rejected'),
      '口令不写入长期记忆',
    );

    // 2) 明确要求记住 → 生成待确认卡片 → 用户编辑后确认才写入
    conversation.send('记住：以后先给结论');
    await waitFor(() => !conversation.status().active, 8000);
    const proposal = petApp.status().memory.pending;
    add(
      'memory-propose-pending',
      !!proposal && proposal.content.includes('先给结论') && petApp.listMemories().length === 0,
      `pending=${proposal?.content ?? 'null'}`,
    );
    const memoryConfirmed = petApp.confirmMemory({ content: '以后回答先给结论，再补充理由', kind: 'preference' });
    add(
      'memory-confirm-save',
      memoryConfirmed.ok && petApp.listMemories().length === 1 && petApp.status().memory.pending === null,
      `ok=${memoryConfirmed.ok} entries=${petApp.listMemories().length}`,
    );

    // 3) 下一轮请求注入记忆；删除后短期上下文失效且不再注入
    conversation.send('这个配置该怎么设？');
    await waitFor(() => !conversation.status().active, 8000);
    add(
      'memory-injected',
      (conversation.status().lastRequest?.memoryCount ?? 0) >= 1,
      `memoryCount=${conversation.status().lastRequest?.memoryCount ?? 0}`,
    );

    // 4) 加密落盘：文件存在且不含明文内容
    const memoryFile = path.join(userDataDir, 'memory.bin');
    const memoryBytes = existsSync(memoryFile) ? readFileSync(memoryFile) : Buffer.alloc(0);
    add(
      'memory-encrypted-at-rest',
      memoryBytes.length > 0 && !memoryBytes.includes(Buffer.from('先给结论', 'utf8')),
      `file=${path.basename(memoryFile)} bytes=${memoryBytes.length}`,
    );

    const entryId = petApp.listMemories()[0]?.id ?? '';
    const removed = petApp.removeMemory(entryId);
    const clearedByDelete = conversation.status().contextTurns === 0;
    conversation.send('刚才说过的偏好是什么？');
    await waitFor(() => !conversation.status().active, 8000);
    add(
      'memory-delete-propagates',
      removed.ok &&
        clearedByDelete &&
        petApp.listMemories().length === 0 &&
        (conversation.status().lastRequest?.memoryCount ?? -1) === 0,
      `removed=${removed.ok} 删除后上下文清空=${clearedByDelete} memoryCount=${conversation.status().lastRequest?.memoryCount ?? -1}`,
    );

    // 5) 关闭长期记忆：既不读取也不新增
    conversation.send('记住：我喜欢深色主题');
    await waitFor(() => !conversation.status().active, 8000);
    petApp.confirmMemory({ content: '喜欢深色主题', kind: 'preference' });
    petApp.setMemoryEnabledGlobal(false);
    conversation.send('我上次说的偏好是什么？');
    await waitFor(() => !conversation.status().active, 8000);
    add(
      'memory-global-off',
      !petApp.status().memory.enabled && (conversation.status().lastRequest?.memoryCount ?? -1) === 0,
      `enabled=${petApp.status().memory.enabled} memoryCount=${conversation.status().lastRequest?.memoryCount ?? -1}`,
    );
    petApp.setMemoryEnabledGlobal(true);
    petApp.clearMemories();

    // A09：连续多轮后触发摘要；中途更正后最新指令进入请求
    for (let round = 1; round <= 9; round += 1) {
      conversation.send(`第 ${round} 轮：临时目标 A${round}`);
      await waitFor(() => !conversation.status().active, 8000);
    }
    conversation.send('更正：目标改成 B 方案');
    await waitFor(() => !conversation.status().active, 8000);
    const a09Status = conversation.status();
    add(
      'a09-correction-summary',
      a09Status.contextSummary.length > 0 && a09Status.contextSummary.includes('临时目标'),
      `摘要=${a09Status.contextSummary.slice(0, 28)}… 上下文轮数=${a09Status.contextTurns}`,
    );

    // A09：空闲到期清空并提示
    const idleCleared = petApp.simulateIdleExpiry();
    const idleStatus = conversation.status();
    add(
      'a09-idle-expiry',
      idleCleared &&
        idleStatus.contextTurns === 0 &&
        idleStatus.transcript.some((entry) => entry.role === 'system' && entry.text.includes('30 分钟')),
      `cleared=${idleCleared} contextTurns=${idleStatus.contextTurns}`,
    );

    // A10：重启路径能读回已确认记忆
    conversation.send('记住：以后回答先给结论');
    await waitFor(() => !conversation.status().active, 8000);
    petApp.confirmMemory({ content: '以后回答先给结论', kind: 'preference' });
    const reloaded = petApp.reloadMemoryFromDisk();
    add(
      'a10-restart-persist',
      reloaded.entries === 1 && (reloaded.contents[0] ?? '').includes('先给结论'),
      `entries=${reloaded.entries} content=${reloaded.contents[0] ?? ''}`,
    );

    // A10/MEM-02：冲突记忆确认时展示替换，确认后只保留新值
    conversation.send('记住：以后回答先给结论，再给理由');
    await waitFor(() => !conversation.status().active, 8000);
    const conflictPending = petApp.status().memory.pending;
    add(
      'a10-conflict-replace',
      !!conflictPending?.replaces && conflictPending.replaces.content.includes('先给结论'),
      `replaces=${conflictPending?.replaces?.content ?? 'null'}`,
    );
    petApp.confirmMemory({ content: conflictPending?.content ?? '', kind: conflictPending?.kind ?? 'preference' });
    const afterReplace = petApp.listMemories();
    add(
      'a10-replace-result',
      afterReplace.length === 1 && afterReplace[0]!.content.includes('再给理由'),
      `entries=${afterReplace.length} content=${afterReplace[0]?.content ?? ''}`,
    );

    // A11：删除后重启读回也应为空（删除传播到磁盘）
    petApp.removeMemory(afterReplace[0]!.id);
    const afterDeleteReload = petApp.reloadMemoryFromDisk();
    add(
      'a11-delete-not-recalled-after-restart',
      afterDeleteReload.entries === 0 && petApp.listMemories().length === 0,
      `disk entries=${afterDeleteReload.entries}`,
    );

    // W-26/W-27：外观导入与表达风格（SKIN-01 / CHAR-01）
    const library = petApp.skinLibrary();
    add(
      'skin-library',
      library.length >= 3 && library.some((entry) => entry.id === 'xiaomu-example' && entry.builtin),
      `count=${library.length} ids=${library.map((entry) => entry.id).join(',')}`,
    );
    add(
      'skin-preview',
      (petApp.skinPreview('xiaomu-test-a') ?? '').startsWith('data:image/png'),
      '内置外观预览可读',
    );

    // 导入：复制一份内置皮肤、改 id/name 后导入用户目录
    const sourceRoot = path.join(userDataDir, 'import-source');
    rmSync(sourceRoot, { recursive: true, force: true });
    cpSync(path.join(skinsDir, 'xiaomu-test-a'), sourceRoot, { recursive: true });
    const sourceManifestPath = path.join(sourceRoot, 'manifest.json');
    const sourceManifest = JSON.parse(readFileSync(sourceManifestPath, 'utf8')) as Record<string, unknown>;
    sourceManifest.id = 'xiaomu-imported';
    sourceManifest.name = '导入测试外观';
    writeFileSync(sourceManifestPath, JSON.stringify(sourceManifest, null, 2), 'utf8');
    const imported = petApp.importSkinFromPath(sourceRoot);
    add(
      'skin-import',
      imported.ok && petApp.skinLibrary().some((entry) => entry.id === 'xiaomu-imported' && !entry.builtin),
      `ok=${imported.ok} error=${imported.error ?? ''}`,
    );
    const appliedSkin = imported.ok ? petApp.switchSkin('xiaomu-imported') : null;
    add('skin-import-apply', appliedSkin?.snapshot.skinId === 'xiaomu-imported', `skin=${appliedSkin?.snapshot.skinId ?? ''}`);

    // 坏包：缺 idle 必须拒绝，且原外观保持不变
    const badRoot = path.join(userDataDir, 'import-bad');
    rmSync(badRoot, { recursive: true, force: true });
    cpSync(path.join(skinsDir, 'xiaomu-test-a'), badRoot, { recursive: true });
    const badManifestPath = path.join(badRoot, 'manifest.json');
    const badManifest = JSON.parse(readFileSync(badManifestPath, 'utf8')) as { id: string; actions: Record<string, unknown> };
    badManifest.id = 'xiaomu-bad';
    delete badManifest.actions.idle;
    writeFileSync(badManifestPath, JSON.stringify(badManifest, null, 2), 'utf8');
    const badImport = petApp.importSkinFromPath(badRoot);
    add(
      'skin-import-bad-rejected',
      !badImport.ok && !!badImport.error && petApp.status().snapshot.skinId === 'xiaomu-imported',
      `error=${badImport.error ?? ''}`,
    );

    // 删除导入外观：回退到内置外观
    const deletedSkin = petApp.deleteSkin('xiaomu-imported');
    const afterDeleteSkin = petApp.status().snapshot.skinId;
    add(
      'skin-delete-fallback',
      deletedSkin.ok &&
        !petApp.skinLibrary().some((entry) => entry.id === 'xiaomu-imported') &&
        petApp.skinLibrary().some((entry) => entry.id === afterDeleteSkin),
      `ok=${deletedSkin.ok} current=${afterDeleteSkin}`,
    );

    // 表达风格：warm 切换后请求照常、界面状态可见
    const warmStatus = petApp.setPersonaStyle('warm');
    conversation.send('风格切换后还能正常回答吗？');
    await waitFor(() => !conversation.status().active, 8000);
    add(
      'persona-warm',
      warmStatus.personaStyle === 'warm' &&
        conversation.status().transcript.some((entry) => entry.role === 'assistant' && entry.final),
      `style=${warmStatus.personaStyle}`,
    );
    petApp.setPersonaStyle('concise');

    // 语音面板截图（证据）：只有我们自己的 UI 与测试文本
    petApp.openBubble();
    await sleep(700);
    if (petApp.windows.bubble) {
      const voiceUi = await petApp.windows.bubble.capturePage();
      const voiceUiSize = voiceUi.getSize();
      if (voiceUiSize.width > 0) writeFileSync(path.join(outDir, 'bubble-voice.png'), voiceUi.toPNG());
      add('voice-ui-capture', voiceUiSize.width > 200 && voiceUiSize.height > 200, `${voiceUiSize.width}x${voiceUiSize.height}`);
    }
    petApp.closeBubble();

    // 模型配置校验与密钥存放（ADR-0004）：非法地址被拒绝，且不产生明文密钥文件。
    const invalid = petApp.setModelConfig({ baseUrl: 'not-a-url', model: 'x', apiKey: 'sk-should-not-be-saved' });
    const credentialFile = path.join(userDataDir, 'credential.bin');
    const configView = petApp.modelConfig();
    add(
      'model-config-validation',
      !invalid.ok && !existsSync(credentialFile),
      `ok=${invalid.ok} error=${invalid.error ?? ''} 凭据文件=${existsSync(credentialFile)}`,
    );
    add(
      'model-encryption-available',
      true,
      `系统凭据存储可用=${configView.encryptionAvailable}（开发机数据，不作为门槛）`,
    );

    // W-10：脱敏日志、用量计数与预算闸门
    const diag = petApp.diagnostics;
    const logText = existsSync(diag.logFile) ? readFileSync(diag.logFile, 'utf8') : '';
    add(
      'log-created',
      logText.includes('app.start') && logText.includes('model.call'),
      `${path.basename(diag.logFile)} 行数=${logText.split('\n').filter(Boolean).length}`,
    );
    add(
      'log-no-content',
      !logText.includes('导出该选哪个')
        && !logText.includes('示例回答')
        && !logText.includes('sk-')
        && !logText.includes(userDataDir),
      '日志不含提问、回答、密钥或绝对路径',
    );
    add(
      'usage-counted',
      diag.today.calls >= 1 && diag.today.totalTokens > 0,
      `calls=${diag.today.calls} successes=${diag.today.successes} tokens=${diag.today.totalTokens} unknown=${diag.today.unknownUsageCalls}`,
    );

    petApp.setTokenBudget(1);
    const blocked = petApp.sendChat('预算用完还能问吗？');
    const blockedEntry = petApp
      .chat()
      ?.status()
      .transcript.find((entry) => entry.role === 'error' && entry.errorCode === 'budget');
    petApp.setTokenBudget(null);
    add('budget-gate', !blocked.ok && !!blockedEntry, `ok=${blocked.ok} reason=${blocked.reason ?? ''}`);
  }
  petApp.closeBubble();

  // 平台样机窗口渲染（W-04 的界面入口）：只验证画出来了，不落盘（里面有用户窗口缩略图）。
  petApp.openLab();
  await sleep(1500);
  const lab = petApp.windows.lab;
  if (lab) {
    const labImage = await lab.capturePage();
    const labSize = labImage.getSize();
    const labRatio = opaqueRatio({
      pixels: labImage.toBitmap(),
      width: labSize.width,
      height: labSize.height,
    });
    add('lab-window-render', labRatio > 0.02, `opaqueRatio=${labRatio.toFixed(3)} ${labSize.width}x${labSize.height}`);
    lab.close();
  } else {
    add('lab-window-render', false, '样机窗口未创建');
  }

  // 参考值：打开对话面板 + 样机并做过截图后的内存占用（不设门槛，仅记录）。
  await sleep(2500);
  const metrics = app.getAppMetrics();
  const totalMB = metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024;
  add(
    'memory-after-features',
    true,
    `${totalMB.toFixed(1)} MB / ${metrics.length} 个进程（已打开对话面板与样机，仅记录）`,
  );

  return finish(checks.every((check) => check.ok) ? 0 : 1);

  function finish(code: number): number {
    const report = {
      generatedAt: now.toISOString(),
      userDataDir,
      passed: checks.every((check) => check.ok),
      checks,
      diagnostics: petApp.diagnostics,
    };
    writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`[smoke] 证据目录：${path.relative(appRoot, outDir)}`);
    console.log(`[smoke] ${report.passed ? 'PASSED' : 'FAILED'}`);
    return code;
  }
}
