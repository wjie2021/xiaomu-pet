/**
 * 桌宠宿主（W-08）：窗口、托盘、快捷键、位置记忆、暂停与 IPC 接线。
 *
 * 职责边界（PRD §5）：
 * - 宿主负责窗口/托盘/权限/快捷键/生命周期，不生成对话；
 * - 决策全部在 PetService（表现层运行时）里，渲染进程只负责画。
 */
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
  session,
  type MenuItemConstructorOptions,
} from 'electron';
import path from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  IPC,
  type CapturePreview,
  type CaptureResult,
  type CaptureSourceInfo,
  type DisplayInfo,
  type DragPayload,
  type HostStatus,
  type LabStats,
} from '../shared/ipc.ts';
import type { PetEvent, XmCommand } from '../shared/protocol.ts';
import { validateCommand, PROTOCOL_VERSION } from '../shared/protocol.ts';
import {
  centerOnDisplay,
  clampWithin,
  recoverBounds,
  unionWorkArea,
  type DisplayLike,
  type Rect,
} from '../core/host/position.ts';
import { windowSize } from '../core/host/settings.ts';
import { isReasonableCroppedImage } from '../core/pet/crop.ts';
import type { ValidatedSkin, SkinLibraryEntry } from '../shared/skin.ts';
import { PetService } from './pet-service.ts';
import { SettingsStore } from './settings-store.ts';
import { loadSkins } from './skin-loader.ts';
import { importSkinDir, deleteUserSkin } from './skin-importer.ts';
import { ConversationService } from './conversation-service.ts';
import { CredentialStore } from './credentials.ts';
import { createFileLogger, type FileLogSink } from './logger.ts';
import { UsageStore } from './usage-store.ts';
import { VoiceService } from './voice-service.ts';
import { MemoryStore } from '../core/memory/store.ts';
import { MemoryRepository } from './memory-repository.ts';
import { LifeSystem, type LifeBehavior } from '../core/pet/life/life.ts';
import type { LifeStatus } from '../shared/life.ts';
import type { MemoryEntry, MemoryStatus } from '../shared/memory.ts';
import { MockSpeechToText, MockTextToSpeech, wavTone } from '../core/adapters/speech.ts';
import { OpenAiCompatibleSpeechToText, OpenAiCompatibleTextToSpeech } from '../core/adapters/openai-speech.ts';
import { createEmptyVoiceStatus, type VoiceStatus } from '../shared/voice.ts';
import type { Logger } from '../core/safety/log.ts';
import { createEmptyChatStatus, type ChatStatus, type ModelConfigInput, type ModelConfigView } from '../shared/chat.ts';
import type { DailyUsage } from '../shared/usage.ts';
import { distDir, iconPath, rendererFile, skinFileUrl, skinsDir, userSkinsDir } from './paths.ts';
import { isPersonaStyle, type PersonaStyle } from '../shared/persona.ts';

export interface PetAppOptions {
  smoke: boolean;
}

interface DragState {
  startX: number;
  startY: number;
  bounds: Rect;
}

const COMPACT_CODES = 'CommandOrControl+Alt+X';
const BUBBLE_WIDTH = 420;
const BUBBLE_HEIGHT = 560;
const LAB_WIDTH = 820;
const LAB_HEIGHT = 700;

export class PetApp {
  readonly smoke: boolean;
  private readonly store: SettingsStore;
  private readonly service: PetService;
  private skins: ValidatedSkin[];
  private readonly skinErrors: string[];
  private readonly credentials: CredentialStore;
  private readonly logger: Logger;
  private readonly logSink: FileLogSink;
  private readonly usageStore: UsageStore;
  private readonly memoryStore: MemoryStore;
  private readonly memoryRepository: MemoryRepository;
  private conversation: ConversationService | null = null;
  private voice: VoiceService | null = null;
  private readyForBroadcast = false;

  private petWin: BrowserWindow | null = null;
  private bubbleWin: BrowserWindow | null = null;
  private labWin: BrowserWindow | null = null;
  private captureWin: BrowserWindow | null = null;
  private tray: Tray | null = null;

  /** 截图预览：确认前只在内存里，取消即丢弃（PRD §6）。 */
  private pendingPreview: (CapturePreview & { mime: string }) | null = null;

  /** 冒烟替身：直接给定转写文本（模拟服务下验证语音意图，不依赖真实 STT）。 */
  private voiceTextOverride: string | null = null;

  private ignoreMouse = true;
  private dragState: DragState | null = null;
  private ticker: NodeJS.Timeout | null = null;
  private lastSnapshotJson = '';
  private shortcutOk = false;
  private recovered = false;
  private quitting = false;
  private demoRunning = false;

  private readonly stats: LabStats = { captured: 0, sent: 0, cancelled: 0, permissionDenials: [] };
  private readonly eventLog: PetEvent[] = [];
  private life: LifeSystem | null = null;
  private lifeTimer: ReturnType<typeof setInterval> | null = null;
  private lifeSeq = 0;
  private lifeBubbleSeq = 0;

  constructor(options: PetAppOptions) {
    this.smoke = options.smoke;
    const result = loadSkins([skinsDir, userSkinsDir]);
    this.skinErrors = result.errors.map((error) => `${error.skinId}: ${error.code} ${error.detail}`);
    if (result.skins.length === 0) {
      throw new Error(`没有可用的外观包：${this.skinErrors.join('; ') || 'skins/ 为空'}`);
    }
    this.skins = result.skins;

    this.store = new SettingsStore(app.getPath('userData'));
    this.credentials = new CredentialStore(app.getPath('userData'));
    const logging = createFileLogger(path.join(app.getPath('userData'), 'logs'));
    this.logger = logging.logger;
    this.logSink = logging.sink;
    this.usageStore = new UsageStore(app.getPath('userData'));
    this.memoryRepository = new MemoryRepository(app.getPath('userData'));
    this.memoryStore = new MemoryStore(this.memoryRepository.load());
    const droppedCredentials = this.store.droppedCredentials;
    if (droppedCredentials.length > 0) {
      this.logger.warn('settings.credentials_dropped', { count: droppedCredentials.length });
    }
    const saved = this.store.get();
    this.memoryStore.setEnabled(saved.memoryEnabled);
    // 默认形象优先级链：像素 Q 版 > 人形外观 > 第一个可用皮肤；用户已保存的 skinId 仍然优先。
    // 测试外观只用于回归与验收。
    const defaultSkinId =
      ['xiaomu-pixel', 'xiaomu-human'].find((id) => this.skins.some((skin) => skin.manifest.id === id)) ??
      this.skins[0]!.manifest.id;
    const currentSkinId =
      saved.skinId && this.skins.some((skin) => skin.manifest.id === saved.skinId)
        ? saved.skinId
        : defaultSkinId;
    this.service = new PetService({ skins: this.skins, currentSkinId });
    if (saved.muted) this.service.setMuted(true);
    if (saved.paused) this.service.setPaused(true);

    this.conversation = new ConversationService({
      pet: this.service,
      store: this.store,
      credentials: this.credentials,
      usage: this.usageStore,
      memory: this.memoryStore,
      memoryStorageEncrypted: () => this.memoryRepository.encryptionAvailable(),
      onMemoryChanged: () => this.persistMemory(),
      onTurnStarted: () => this.life?.onInteraction('chat'),
      logger: this.logger,
      forceMock: this.smoke,
      mockChunkDelayMs: this.smoke ? 8 : 25,
      onStatusChanged: () => {
        if (this.readyForBroadcast) this.broadcast();
      },
      onPetEvent: (events) => {
        this.eventLog.push(...events);
        if (this.eventLog.length > 500) this.eventLog.splice(0, this.eventLog.length - 500);
      },
    });
    this.readyForBroadcast = true;
    // ADR-0012：生命行为系统（本地状态机，不调用模型、不采集）。
    this.life = new LifeSystem({
      onBehavior: (behavior) => this.applyLifeBehavior(behavior),
      initial: this.store.get().life,
      onPersist: (snapshot) => {
        this.store.patch({ life: snapshot });
      },
    });
    this.life.setPaused(this.store.get().paused);
    this.voice = new VoiceService({
      pet: this.service,
      conversation: this.conversation,
      stt: new MockSpeechToText(),
      tts: new MockTextToSpeech(),
      logger: this.logger,
      muted: () => this.store.get().muted,
      paused: () => this.store.get().paused,
      maxSentences: () => (this.store.get().personaStyle === 'warm' ? 5 : 3),
      onScreenIntent: () => this.openCapture(),
      transcriptOverride: () => this.voiceTextOverride,
      onStatusChanged: () => {
        if (this.readyForBroadcast) this.broadcast();
      },
    });
    this.conversation.setLifecycleListeners({
      onReply: (text) => this.voice?.speakReply(text),
      onTurnStarted: () => {
        this.voice?.stopSpeaking('new-turn');
        this.life?.onInteraction('chat');
      },
    });
    this.service.runtime.subscribe((event) => {
      if (event.type === 'speechEnded') this.voice?.onSpeechEnded(event.audioRef);
    });
    this.rebuildVoiceAdapters();
    this.logger.info('app.start', {
      version: app.getVersion(),
      skinCount: this.skins.length,
      mode: this.smoke ? 'smoke' : 'normal',
      displayCount: screen.getAllDisplays().length,
    });

    this.registerIpc();
  }

  // ---------------------------------------------------------------- 生命周期

  async start(): Promise<void> {
    this.createPetWindow();
    if (!this.smoke) {
      this.createTray();
      this.registerShortcut();
      this.registerDisplayListeners();
      this.registerPermissionPolicy();
      this.registerLockHandling();
    }
    // 对话面板按需创建：待机时只有一个宠物窗口，减少常驻内存（R-04）。
    if (this.store.get().bubbleOpen) {
      setTimeout(() => this.openBubble(), 300);
    }
    this.startTicker();
    // 生命系统：启动问候 + 每分钟一次状态 tick（本地，不联网）。
    if (!this.smoke) {
      setTimeout(() => this.life?.greet(), 1200);
    }
    this.lifeTimer = setInterval(() => this.life?.onTick(), 60_000);
    this.broadcast();
  }

  async shutdown(): Promise<void> {
    this.quitting = true;
    this.logger.info('app.quit', { version: app.getVersion() });
    this.voice?.stopSpeaking('shutdown');
    this.voice = null;
    this.conversation?.dispose();
    this.conversation = null;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    if (this.lifeTimer) clearInterval(this.lifeTimer);
    this.lifeTimer = null;
    globalShortcut.unregisterAll();
    this.persistPetBounds();
    this.tray?.destroy();
    this.tray = null;
  }

  get webContentsReady(): { pet: boolean; bubble: boolean; lab: boolean } {
    return {
      pet: !!this.petWin && !this.petWin.webContents.isDestroyed(),
      bubble: !!this.bubbleWin && !this.bubbleWin.webContents.isDestroyed(),
      lab: !!this.labWin && !this.labWin.webContents.isDestroyed(),
    };
  }

  get windows(): { pet: BrowserWindow | null; bubble: BrowserWindow | null; lab: BrowserWindow | null; capture: BrowserWindow | null } {
    return { pet: this.petWin, bubble: this.bubbleWin, lab: this.labWin, capture: this.captureWin };
  }

  get diagnostics(): {
    ignoreMouse: boolean;
    shortcutOk: boolean;
    recovered: boolean;
    skinErrors: string[];
    stats: LabStats;
    events: PetEvent[];
    logFile: string;
    usageFile: string;
    today: DailyUsage;
    pendingCapture: boolean;
    chatPendingImage: boolean;
    voice: VoiceStatus;
    memory: MemoryStatus;
    memoryFile: string;
  } {
    return {
      ignoreMouse: this.ignoreMouse,
      shortcutOk: this.shortcutOk,
      recovered: this.recovered,
      skinErrors: this.skinErrors,
      stats: { ...this.stats },
      events: [...this.eventLog],
      logFile: this.logSink.filePath,
      usageFile: this.usageStore.filePath,
      today: this.usageStore.today(),
      pendingCapture: this.pendingPreview !== null,
      chatPendingImage: this.conversation?.hasPendingImage() ?? false,
      voice: this.voiceStatus(),
      memory: this.memoryStatus(),
      memoryFile: this.memoryRepository.filePath,
    };
  }

  // -------------------------------------------------------------------- 状态

  status(): HostStatus {
    const snapshot = this.service.snapshot();
    const frame = snapshot.frame;
    return {
      snapshot,
      settings: this.store.get(),
      capabilities: this.service.capabilities(),
      skins: this.service.skins().map((skin) => skin.manifest.id),
      displays: this.displayInfos(),
      frameUrl: frame ? skinFileUrl(this.service.currentSkin().rootDir, frame.file) : null,
      shortcutOk: this.shortcutOk,
      recovered: this.recovered,
      chat: this.chatStatus(),
      voice: this.voiceStatus(),
      memory: this.memoryStatus(),
      personaStyle: this.store.get().personaStyle,
      life: this.life?.status() ?? {
        activity: 'idle',
        mood: 'calm',
        energy: 70,
        familiarity: 0,
        interactions: 0,
        night: false,
        paused: this.store.get().paused,
        lastBehavior: null,
      },
    };
  }

  private memoryStatus(): MemoryStatus {
    return (
      this.conversation?.memoryStatus() ?? {
        enabled: this.memoryStore.isEnabled(),
        total: this.memoryStore.list().length,
        active: this.memoryStore.active().length,
        pending: null,
        storageEncrypted: this.memoryRepository.encryptionAvailable(),
      }
    );
  }

  private persistMemory(): void {
    const saved = this.memoryRepository.save(this.memoryStore.toJSON());
    if (!saved) {
      this.logger.warn('memory.persist_failed', { stage: 'encryption_unavailable' });
    }
    this.broadcast();
  }

  listMemories(): MemoryEntry[] {
    return this.conversation?.listMemories() ?? this.memoryStore.list();
  }

  confirmMemory(input: { content: string; kind: string }): { ok: boolean; error?: string } {
    const result = this.conversation?.confirmMemory(input) ?? { ok: false, error: '记忆服务未就绪' };
    this.broadcast();
    return result;
  }

  rejectMemory(): void {
    this.conversation?.rejectMemory();
    this.broadcast();
  }

  updateMemory(input: { id: string; content: string }): { ok: boolean; error?: string } {
    const result = this.conversation?.updateMemory(input.id, input.content) ?? { ok: false, error: '记忆服务未就绪' };
    this.broadcast();
    return result;
  }

  removeMemory(id: string): { ok: boolean } {
    const removed = this.conversation?.removeMemory(id) ?? false;
    this.broadcast();
    return { ok: removed };
  }

  clearMemories(): { ok: boolean; removed: number } {
    const removed = this.conversation?.clearMemories() ?? 0;
    this.broadcast();
    return { ok: true, removed };
  }

  setMemoryActive(id: string, active: boolean): { ok: boolean } {
    const ok = this.conversation?.setMemoryActive(id, active) ?? false;
    this.broadcast();
    return { ok };
  }

  /** 生命行为 → 既有表现层命令（playAction / showBubble），不新增通道（ADR-0012）。 */
  private applyLifeBehavior(behavior: LifeBehavior): void {
    if (behavior.action) {
      this.dispatch({
        version: PROTOCOL_VERSION,
        id: `life-${++this.lifeSeq}`,
        turnId: 'host',
        type: 'playAction',
        payload: { name: behavior.action, priority: 'low' },
      });
    }
    if (behavior.bubble) {
      this.dispatch({
        version: PROTOCOL_VERSION,
        id: `life-${++this.lifeSeq}`,
        turnId: 'host',
        type: 'showBubble',
        payload: { text: behavior.bubble, sequence: ++this.lifeBubbleSeq, final: true },
      });
    }
    this.logger.info('life.behavior', { tag: behavior.tag, action: behavior.action ?? null });
    this.broadcast();
  }

  /** 冒烟/测试：推进生命时钟并触发一次 tick。 */
  simulateLifeAdvance(ms: number): LifeStatus {
    this.life?.advance(ms);
    this.broadcast();
    return this.status().life;
  }

  /** 冒烟/测试：模拟鼠标靠近宠物。 */
  simulateLifeHover(): LifeStatus {
    this.life?.onHover();
    this.broadcast();
    return this.status().life;
  }

  /** 冒烟/测试：模拟拖动开始/结束。 */
  simulateLifeDrag(phase: 'start' | 'end'): LifeStatus {
    if (phase === 'start') this.life?.onDragStart();
    else this.life?.onDragEnd();
    this.broadcast();
    return this.status().life;
  }

  /** 冒烟/测试：模拟启动问候。 */
  simulateLifeGreet(): LifeStatus {
    this.life?.greet();
    this.broadcast();
    return this.status().life;
  }

  /** 冒烟/测试：模拟 30 分钟空闲到期，清空短期上下文。 */
  simulateIdleExpiry(): boolean {
    const cleared = this.conversation?.expireIdleNow() ?? false;
    this.broadcast();
    return cleared;
  }

  /** 冒烟/测试：从磁盘重新读取记忆（等价于重启后的加载路径）。 */
  reloadMemoryFromDisk(): { entries: number; contents: string[] } {
    const state = this.memoryRepository.load();
    const entries = Array.isArray(state?.entries) ? state!.entries : [];
    return { entries: entries.length, contents: entries.map((entry) => entry.content) };
  }

  // -------------------------------------------------------------------- 外观与人格

  skinLibrary(): SkinLibraryEntry[] {
    const builtinRoot = path.resolve(skinsDir);
    return this.skins.map((skin) => ({
      id: skin.manifest.id,
      name: skin.manifest.name,
      author: skin.manifest.author,
      license: skin.manifest.license,
      builtin: path.resolve(skin.rootDir).startsWith(`${builtinRoot}${path.sep}`),
    }));
  }

  /** 预览图按需读取，返回 data URL（只在面板里显示，不落盘）。 */
  skinPreview(skinId: string): string | null {
    const skin = this.skins.find((item) => item.manifest.id === skinId);
    if (!skin) return null;
    const file = path.join(skin.rootDir, skin.manifest.preview);
    if (!existsSync(file)) return null;
    const mime = file.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png';
    return `data:${mime};base64,${readFileSync(file).toString('base64')}`;
  }

  importSkinFromPath(sourceDir: string): { ok: boolean; skinId?: string; error?: string } {
    const existing = new Set(this.skins.map((skin) => skin.manifest.id));
    const result = importSkinDir(sourceDir, userSkinsDir, existing);
    if (!result.ok) {
      this.logger.warn('skin.import_failed', { code: result.code });
      return { ok: false, error: `${result.code}：${result.detail}` };
    }
    this.skins = [...this.skins, result.skin];
    const added = this.service.addSkin(result.skin);
    if (!added) {
      this.skins = this.skins.filter((skin) => skin.manifest.id !== result.skin.manifest.id);
      return { ok: false, error: '外观 ID 冲突' };
    }
    this.logger.info('skin.imported', { skinId: result.skin.manifest.id });
    this.broadcast();
    return { ok: true, skinId: result.skin.manifest.id };
  }

  async importSkinDialog(): Promise<{ ok: boolean; skinId?: string; error?: string }> {
    const picked = await dialog.showOpenDialog({
      title: '选择外观包目录（包含 manifest.json）',
      properties: ['openDirectory'],
    });
    const dir = picked.filePaths[0];
    if (picked.canceled || !dir) return { ok: false, error: '已取消导入' };
    return this.importSkinFromPath(dir);
  }

  deleteSkin(skinId: string): { ok: boolean; error?: string } {
    const skin = this.skins.find((item) => item.manifest.id === skinId);
    if (!skin) return { ok: false, error: '外观不存在' };
    const userRoot = path.resolve(userSkinsDir);
    if (!path.resolve(skin.rootDir).startsWith(`${userRoot}${path.sep}`)) {
      return { ok: false, error: '内置外观不可删除' };
    }
    if (this.service.currentSkin().manifest.id === skinId) {
      const fallback = this.skins.find(
        (item) => path.resolve(item.rootDir).startsWith(`${path.resolve(skinsDir)}${path.sep}`),
      );
      if (fallback) this.switchSkin(fallback.manifest.id);
    }
    const result = deleteUserSkin(userSkinsDir, skinId);
    if (!result.ok) return { ok: false, error: result.error };
    this.service.removeSkin(skinId);
    this.skins = this.skins.filter((item) => item.manifest.id !== skinId);
    if (this.store.get().skinId === skinId) {
      this.store.patch({ skinId: this.service.currentSkin().manifest.id });
    }
    this.logger.info('skin.deleted', { skinId });
    this.broadcast();
    return { ok: true };
  }

  setPersonaStyle(style: PersonaStyle): HostStatus {
    const next = isPersonaStyle(style) ? style : 'concise';
    this.store.patch({ personaStyle: next });
    this.logger.info('persona.style_changed', { style: next });
    this.broadcast();
    return this.status();
  }

  setMemoryEnabledGlobal(enabled: boolean): HostStatus {    this.conversation?.setMemoryEnabled(enabled);
    this.store.patch({ memoryEnabled: enabled });
    this.logger.info('memory.enabled_changed', { ok: enabled });
    this.memoryRepository.save(this.memoryStore.toJSON());
    this.broadcast();
    return this.status();
  }

  private chatStatus(): ChatStatus {
    return this.conversation ? this.conversation.status() : createEmptyChatStatus();
  }

  private voiceStatus(): VoiceStatus {
    return this.voice ? this.voice.status() : createEmptyVoiceStatus();
  }

  chat(): ConversationService | null {
    return this.conversation;
  }

  broadcast(status: HostStatus = this.status()): void {
    const json = JSON.stringify(status.snapshot);
    if (json !== this.lastSnapshotJson) this.lastSnapshotJson = json;
    this.send(this.petWin, IPC.petState, status);
    this.send(this.bubbleWin, IPC.hostStatus, status);
    this.send(this.labWin, IPC.hostStatus, status);
  }

  // -------------------------------------------------------------------- 窗口

  private createPetWindow(): void {
    const settings = this.store.get();
    const skin = this.service.currentSkin();
    const size = windowSize(skin.manifest.frameSize, settings.scale);
    const displays = this.displayLikes();
    const saved = settings.bounds ?? centerOnDisplay(size, this.primaryDisplayLike());
    const recovered = recoverBounds(saved, displays, size);
    this.recovered = recovered.shifted;

    const win = new BrowserWindow({
      x: recovered.bounds.x,
      y: recovered.bounds.y,
      width: size.width,
      height: size.height,
      title: '小沐',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: settings.alwaysOnTop,
      webPreferences: {
        preload: path.join(distDir, 'preload', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // 待机动画需要持续刷新，禁止后台降频（性能门槛另由 W-04 量测）。
        backgroundThrottling: false,
      },
    });
    this.petWin = win;
    win.setAlwaysOnTop(settings.alwaysOnTop, 'floating');
    win.setIgnoreMouseEvents(true, { forward: true });
    this.ignoreMouse = true;

    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.once('ready-to-show', () => {
      win.showInactive();
      this.broadcast();
    });
    win.on('moved', () => this.persistPetBounds());
    win.on('closed', () => {
      this.petWin = null;
    });
    void win.loadFile(rendererFile('pet'));
    if (this.recovered) {
      this.store.patch({ bounds: recovered.bounds });
    }
  }

  private createBubbleWindow(): void {
    const win = new BrowserWindow({
      width: BUBBLE_WIDTH,
      height: BUBBLE_HEIGHT,
      minWidth: 360,
      minHeight: 420,
      title: '小沐 · 对话',
      show: false,
      skipTaskbar: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(distDir, 'preload', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.bubbleWin = win;
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('close', (event) => {
      if (this.quitting) return;
      event.preventDefault();
      win.hide();
      this.store.patch({ bubbleOpen: false });
    });
    void win.loadFile(rendererFile('bubble'));
  }

  openBubble(): void {
    if (!this.bubbleWin || this.bubbleWin.isDestroyed()) {
      this.createBubbleWindow();
    }
    this.positionBubble();
    this.bubbleWin?.show();
    this.bubbleWin?.focus();
    this.store.patch({ bubbleOpen: true });
    this.broadcast();
  }

  closeBubble(): void {
    this.bubbleWin?.hide();
    this.store.patch({ bubbleOpen: false });
  }

  private positionBubble(): void {
    if (!this.bubbleWin || !this.petWin) return;
    const pet = this.petWin.getBounds();
    const displays = this.displayLikes();
    const target = displays.find(
      (display) =>
        pet.x >= display.workArea.x &&
        pet.x < display.workArea.x + display.workArea.width &&
        pet.y >= display.workArea.y &&
        pet.y < display.workArea.y + display.workArea.height,
    ) ?? this.primaryDisplayLike();
    const area = target.workArea;
    const bubbleSize = this.bubbleWin.getBounds();
    const width = Math.min(bubbleSize.width, area.width);
    const height = Math.min(bubbleSize.height, area.height);

    let x = pet.x + pet.width + 8;
    if (x + width > area.x + area.width) x = pet.x - width - 8;
    const y = pet.y + pet.height - height;
    const clamped = clampWithin({ x, y, width, height }, area);
    this.bubbleWin.setBounds(clamped);
  }

  // -------------------------------------------------------------------- 托盘

  private createTray(): void {
    const icon = nativeImage.createFromPath(iconPath('tray.png'));
    this.tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
    this.tray.setToolTip('小沐 · 桌面伙伴');
    this.tray.on('click', () => this.openBubble());
    this.refreshTray();
  }

  private refreshTray(): void {
    if (!this.tray) return;
    const settings = this.store.get();
    const currentSkin = this.status().snapshot.skinId;
    const skinItems: MenuItemConstructorOptions[] = this.service.skins().map((skin) => ({
      label: skin.manifest.name,
      type: 'radio',
      checked: skin.manifest.id === currentSkin,
      click: () => this.switchSkin(skin.manifest.id),
    }));
    const scaleItems: MenuItemConstructorOptions[] = [0.75, 1, 1.25, 1.5].map((value) => ({
      label: `${value}×`,
      type: 'radio',
      checked: Math.abs(settings.scale - value) < 0.01,
      click: () => this.setScale(value),
    }));

    const template: MenuItemConstructorOptions[] = [
      { label: settings.paused ? '继续运行（恢复采集与演出）' : '暂停（立即静默）', click: () => this.setPaused(!settings.paused) },
      { label: '打开对话面板', click: () => this.openBubble() },
      { label: '把宠物找回主屏', click: () => void this.recover() },
      { type: 'separator' },
      { label: '外观', submenu: skinItems },
      { label: '缩放', submenu: scaleItems },
      { type: 'separator' },
      { label: '静音演出', type: 'checkbox', checked: settings.muted, click: () => this.setMuted(!settings.muted) },
      { label: '始终置顶', type: 'checkbox', checked: settings.alwaysOnTop, click: () => void this.toggleAlwaysOnTop() },
      { type: 'separator' },
      { label: '打开平台风险样机（截图 / 录音）', click: () => this.openLab() },
      {
        label: this.shortcutOk ? `${COMPACT_CODES} 打开对话` : '快捷键注册失败，需重设',
        enabled: false,
      },
      { type: 'separator' },
      { label: '退出小沐', click: () => void this.quit() },
    ];
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  private registerShortcut(): void {
    try {
      this.shortcutOk = globalShortcut.register(COMPACT_CODES, () => {
        if (this.bubbleWin?.isVisible()) this.closeBubble();
        else this.openBubble();
      });
    } catch {
      this.shortcutOk = false;
    }
    if (!this.shortcutOk) {
      // PRD §3：快捷键冲突时提示重设，而不是静默失效。
      console.warn(`[shortcut] ${COMPACT_CODES} 注册失败：可能与其他应用冲突`);
    }
  }

  private registerDisplayListeners(): void {
    const onChange = () => void this.recover();
    screen.on('display-added', onChange);
    screen.on('display-removed', onChange);
    screen.on('display-metrics-changed', onChange);
  }

  private registerPermissionPolicy(): void {
    // 默认拒绝；只允许对话面板（按住说话）与平台样机申请麦克风（SAFE-01）。
    const isVoiceWindow = (contents: Electron.WebContents | null): boolean => {
      if (!contents) return false;
      return (
        (!!this.bubbleWin && contents === this.bubbleWin.webContents) ||
        (!!this.labWin && contents === this.labWin.webContents)
      );
    };
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      const allowed = permission === 'media' && isVoiceWindow(webContents);
      if (!allowed) this.stats.permissionDenials.push(permission);
      this.logger.info('permission.decision', { permission, ok: allowed });
      callback(allowed);
    });
    session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
      return permission === 'media' && isVoiceWindow(webContents);
    });
  }

  // -------------------------------------------------------------------- 时间轴

  private startTicker(): void {
    this.ticker = setInterval(() => {
      const events = this.service.advance();
      if (events.length > 0) {
        this.eventLog.push(...events);
        if (this.eventLog.length > 500) this.eventLog.splice(0, this.eventLog.length - 500);
      }
      const status = this.status();
      const json = JSON.stringify(status.snapshot);
      if (events.length > 0 || json !== this.lastSnapshotJson) {
        this.lastSnapshotJson = json;
        this.broadcast(status);
      }
    }, 33);
  }

  // -------------------------------------------------------------------- 操作

  dispatch(raw: unknown): PetEvent[] {
    const validation = validateCommand(raw);
    if (!validation.ok) {
      return [{ type: 'failed', turnId: null, code: validation.code, detail: validation.detail }];
    }
    const events = this.service.dispatch(validation.command);
    this.eventLog.push(...events);
    this.broadcast();
    return events;
  }

  setMuted(muted: boolean): HostStatus {
    const events = this.service.setMuted(muted);
    this.eventLog.push(...events);
    this.store.patch({ muted });
    if (muted) this.voice?.stopSpeaking('mute');
    this.broadcast();
    this.refreshTray();
    return this.status();
  }

  setPaused(paused: boolean): HostStatus {
    const events = this.service.setPaused(paused);
    this.eventLog.push(...events);
    this.life?.setPaused(paused);
    if (paused) this.conversation?.pause();
    else this.conversation?.resume();
    this.store.patch({ paused });
    if (paused) {
      this.closeBubble();
      this.voice?.stopSpeaking('pause');
    }
    if (paused) {
      this.pendingPreview = null;
      if (this.captureWin && !this.captureWin.isDestroyed()) this.captureWin.close();
    }
    this.logger.info('host.paused', { paused });
    this.broadcast();
    this.refreshTray();
    return this.status();
  }

  setTokenBudget(budget: number | null): HostStatus {
    const settings = this.store.patch({ tokenBudget: budget });
    this.logger.info('usage.budget_set', { budgetTokens: settings.tokenBudget ?? 0 });
    this.broadcast();
    return this.status();
  }

  /** 真实语音服务配置（模型名/音色）。空值表示使用默认模型。 */
  setSpeechConfig(input: { sttModel: string; ttsModel: string; ttsVoice: string }): HostStatus {
    this.store.patch({
      sttModel: input.sttModel.trim() || null,
      ttsModel: input.ttsModel.trim() || null,
      ttsVoice: input.ttsVoice.trim() || null,
    });
    this.rebuildVoiceAdapters();
    this.logger.info('voice.config_saved', {
      sttModel: this.store.get().sttModel ?? 'default',
      ttsModel: this.store.get().ttsModel ?? 'default',
    });
    this.broadcast();
    return this.status();
  }

  /**
   * 按当前配置选择语音适配器：有真实服务地址 + 密钥时走 OpenAI 兼容音频接口，
   * 否则退回模拟服务（冒烟模式强制模拟）。
   */
  private rebuildVoiceAdapters(): void {
    if (!this.voice) return;
    if (!this.smoke) {
      const settings = this.store.get();
      const apiKey = this.credentials.getApiKey();
      if (settings.modelBaseUrl && apiKey) {
        try {
          this.voice.configure({
            stt: new OpenAiCompatibleSpeechToText({
              baseUrl: settings.modelBaseUrl,
              apiKey,
              ...(settings.sttModel ? { model: settings.sttModel } : {}),
            }),
            tts: new OpenAiCompatibleTextToSpeech({
              baseUrl: settings.modelBaseUrl,
              apiKey,
              ...(settings.ttsModel ? { model: settings.ttsModel } : {}),
              ...(settings.ttsVoice ? { voice: settings.ttsVoice } : {}),
            }),
          });
          this.logger.info('voice.configured', { mode: 'real' });
          return;
        } catch (error) {
          this.logger.warn('voice.configure_failed', { stage: 'real' });
        }
      }
    }
    this.voice.configure({ stt: new MockSpeechToText(), tts: new MockTextToSpeech() });
    this.logger.info('voice.configured', { mode: 'mock' });
  }

  toggleAlwaysOnTop(): HostStatus {
    const next = !this.store.get().alwaysOnTop;
    this.petWin?.setAlwaysOnTop(next, next ? 'floating' : undefined);
    this.store.patch({ alwaysOnTop: next });
    this.broadcast();
    this.refreshTray();
    return this.status();
  }

  setScale(scale: number): HostStatus {
    const settings = this.store.patch({ scale });
    const skin = this.service.currentSkin();
    const size = windowSize(skin.manifest.frameSize, settings.scale);
    if (this.petWin) {
      const current = this.petWin.getBounds();
      const next = {
        x: Math.round(current.x + (current.width - size.width) / 2),
        y: Math.round(current.y + (current.height - size.height) / 2),
        ...size,
      };
      const area = unionWorkArea(this.displayLikes());
      this.petWin.setBounds(area ? clampWithin(next, area) : next);
      this.persistPetBounds();
    }
    this.broadcast();
    this.refreshTray();
    return this.status();
  }

  switchSkin(skinId: string): HostStatus {
    const result = this.service.switchSkin(skinId);
    this.eventLog.push(...result.events);
    if (!result.ok) {
      this.logger.warn('skin.switch_failed', { skinId });
      console.warn(`[skin] 切换到 ${skinId} 失败：${result.events.find((e) => e.type === 'failed')?.detail ?? 'unknown'}`);
      this.broadcast();
      return this.status();
    }
    this.store.patch({ skinId });
    this.logger.info('skin.switched', { skinId });
    this.setScale(this.store.get().scale); // 触发尺寸、广播与托盘刷新
    return this.status();
  }

  modelConfig(): ModelConfigView {
    return (
      this.conversation?.getModelConfig() ?? {
        baseUrl: null,
        model: null,
        hasApiKey: false,
        encryptionAvailable: false,
      }
    );
  }

  setModelConfig(input: ModelConfigInput): { ok: boolean; error?: string } {
    const result = this.conversation?.setModelConfig(input) ?? { ok: false, error: '对话服务未就绪' };
    if (result.ok) this.rebuildVoiceAdapters();
    return result;
  }

  clearModelConfig(): { ok: boolean } {
    const result = this.conversation?.clearModelConfig() ?? { ok: false };
    this.rebuildVoiceAdapters();
    return result;
  }

  /** 冒烟用：直接驱动一轮对话，绕过渲染进程输入框。 */
  sendChat(text: string): { ok: boolean; reason?: string } {
    return this.conversation?.send(text) ?? { ok: false, reason: 'unavailable' };
  }

  stopChat(): void {
    this.conversation?.stop();
  }

  /** 冒烟/联调：提交一段录音（ArrayBuffer）走与麦克风相同的转写链路。 */
  async submitVoiceClip(
    data: ArrayBuffer,
    mime = 'audio/wav',
  ): Promise<{ ok: boolean; reason?: string; message?: string; text?: string; screenRequest?: boolean }> {
    const result = (await this.voice?.handleClip({ data, mime })) ?? { ok: false, reason: 'unavailable' };
    if (result.screenRequest) {
      this.conversation?.addSystemNote(
        '已识别为「看屏幕」：请选择来源、预览并确认；截图只随下一条消息发送一次。',
      );
    }
    return result;
  }

  /** 冒烟：设置/清除转写替身（只影响模拟服务下的测试路径）。 */
  setVoiceTextOverride(text: string | null): void {
    this.voiceTextOverride = text;
  }

  /** 冒烟：生成一段模拟录音（PCM16 WAV）。 */
  sampleVoiceClip(durationMs = 150): ArrayBuffer {
    return wavTone(durationMs);
  }

  /** 冒烟/配置：把转写替换成失败注入版本（传 null 恢复模拟服务）。 */
  configureVoiceFailure(mode: 'network' | null): void {
    this.voice?.configure({
      stt: mode
        ? new MockSpeechToText({ failWith: { code: mode, message: '模拟语音服务故障' } })
        : new MockSpeechToText(),
    });
  }

  /** 冒烟/配置：把合成替换成失败注入版本（验证「合成失败降级为字幕」）。 */
  configureVoiceTtsFailure(mode: 'server' | null): void {
    this.voice?.configure({
      tts: mode
        ? new MockTextToSpeech({ failWith: { code: mode, message: '模拟合成服务故障' } })
        : new MockTextToSpeech(),
    });
  }

  stopSpeech(): HostStatus {
    this.voice?.stopSpeaking('user');
    this.broadcast();
    return this.status();
  }

  async recover(): Promise<HostStatus> {
    const settings = this.store.get();
    const size = windowSize(this.service.currentSkin().manifest.frameSize, settings.scale);
    const saved = settings.bounds ?? centerOnDisplay(size, this.primaryDisplayLike());
    const result = recoverBounds(saved, this.displayLikes(), size);
    if (this.petWin) this.petWin.setBounds(result.bounds);
    this.store.patch({ bounds: result.bounds });
    this.recovered = result.shifted;
    this.broadcast();
    return this.status();
  }

  /**
   * 仅冒烟测试使用：模拟「保存的位置已经不在任何显示器上」（例如副屏被拔掉），
   * 验证找回路径确实会移动窗口并写回设置。生产路径由 recover() 与 display 事件触发。
   */
  async simulateLostWindow(): Promise<HostStatus> {
    const area = unionWorkArea(this.displayLikes());
    const x = (area ? area.x + area.width : 10000) + 1000;
    const settings = this.store.get();
    this.store.patch({
      bounds: { x, y: 100, width: Math.round(192 * settings.scale), height: Math.round(192 * settings.scale) },
    });
    return this.recover();
  }

  openLab(): void {
    if (this.labWin && !this.labWin.isDestroyed()) {
      this.labWin.show();
      this.labWin.focus();
      return;
    }
    const win = new BrowserWindow({
      width: LAB_WIDTH,
      height: LAB_HEIGHT,
      title: '小沐 · 平台风险样机（M0）',
      show: false,
      webPreferences: {
        preload: path.join(distDir, 'preload', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.labWin = win;
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      this.labWin = null;
    });
    win.once('ready-to-show', () => win.show());
    void win.loadFile(rendererFile('lab'));
  }

  async quit(): Promise<void> {
    this.persistPetBounds();
    app.quit();
  }

  // -------------------------------------------------------------------- 拖动

  private handleDrag(payload: DragPayload): void {
    if (!this.petWin) return;
    if (payload.phase === 'start') {
      this.life?.onDragStart();
      this.dragState = {
        startX: payload.screenX,
        startY: payload.screenY,
        bounds: this.petWin.getBounds(),
      };
      return;
    }
    if (payload.phase === 'move' && this.dragState) {
      const start = this.dragState;
      const target: Rect = {
        ...start.bounds,
        x: start.bounds.x + (payload.screenX - start.startX),
        y: start.bounds.y + (payload.screenY - start.startY),
      };
      const area = unionWorkArea(this.displayLikes());
      const clamped = area ? clampWithin(target, area) : target;
      this.petWin.setPosition(clamped.x, clamped.y);
      return;
    }
    if (payload.phase === 'end') {
      this.dragState = null;
      this.life?.onDragEnd();
      this.persistPetBounds();
    }
  }

  private setIgnoreMouse(ignore: boolean): void {
    if (this.ignoreMouse === ignore) return;
    this.ignoreMouse = ignore;
    this.petWin?.setIgnoreMouseEvents(ignore, { forward: true });
  }

  private persistPetBounds(): void {
    if (!this.petWin) return;
    const bounds = this.petWin.getBounds();
    this.store.patch({
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    });
  }

  // -------------------------------------------------------------------- 屏幕

  private displayLikes(): DisplayLike[] {
    return screen.getAllDisplays().map((display) => ({
      id: display.id,
      workArea: display.workArea,
      scaleFactor: display.scaleFactor,
    }));
  }

  private primaryDisplayLike(): DisplayLike {
    const primary = screen.getPrimaryDisplay();
    return { id: primary.id, workArea: primary.workArea, scaleFactor: primary.scaleFactor };
  }

  displayInfos(): DisplayInfo[] {
    const primaryId = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((display, index) => ({
      id: display.id,
      label: `显示器 ${index + 1}`,
      bounds: display.bounds,
      workArea: display.workArea,
      scaleFactor: display.scaleFactor,
      primary: display.id === primaryId,
    }));
  }

  // -------------------------------------------------------------------- 样机

  async listCaptureSources(): Promise<CaptureSourceInfo[]> {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 160, height: 90 },
      fetchWindowIcons: false,
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.id.startsWith('screen') ? 'screen' : 'window',
      thumbnail: source.thumbnail.toDataURL(),
    }));
  }

  async captureSource(sourceId: string): Promise<CaptureResult> {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 1920, height: 1080 },
      fetchWindowIcons: false,
    });
    const source = sources.find((item) => item.id === sourceId);
    if (!source) throw new Error(`截图源不存在：${sourceId}`);
    const size = source.thumbnail.getSize();
    this.stats.captured += 1;
    const dataUrl = source.thumbnail.toDataURL();
    this.logger.info('capture.done', {
      sourceKind: source.id.startsWith('screen') ? 'screen' : 'window',
      width: size.width,
      height: size.height,
      bytes: dataUrl.length,
    });
    return {
      sourceId,
      width: size.width,
      height: size.height,
      dataUrl,
    };
  }

  recordSent(): LabStats {
    this.stats.sent += 1;
    return { ...this.stats };
  }

  recordCancelled(): LabStats {
    this.stats.cancelled += 1;
    return { ...this.stats };
  }

  labStats(): LabStats {
    return {
      ...this.stats,
      permissionDenials: [...this.stats.permissionDenials],
    };
  }

  // -------------------------------------------------------------------- 截图

  openCapture(): { ok: boolean; error?: string } {
    if (this.store.get().paused) return { ok: false, error: '已暂停：恢复后才能截图' };
    if (this.captureWin && !this.captureWin.isDestroyed()) {
      this.captureWin.show();
      this.captureWin.focus();
      return { ok: true };
    }
    const win = new BrowserWindow({
      width: 840,
      height: 700,
      title: '小沐 · 看屏幕（预览确认）',
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(distDir, 'preload', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.captureWin = win;
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      this.captureWin = null;
      this.pendingPreview = null;
    });
    win.once('ready-to-show', () => win.show());
    void win.loadFile(rendererFile('capture'));
    return { ok: true };
  }

  /** 允许用户选择的来源：排除小沐自己的窗口（VIS-01「排除桌宠自身」）。 */
  async listChatCaptureSources(): Promise<CaptureSourceInfo[]> {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 240, height: 135 },
      fetchWindowIcons: false,
    });
    return sources
      .filter((source) => !/小沐|xiaomu/i.test(source.name))
      .map((source) => ({
        id: source.id,
        name: source.name,
        kind: source.id.startsWith('screen') ? 'screen' : 'window',
        thumbnail: source.thumbnail.toDataURL(),
      }));
  }

  async takeCapture(sourceId: string): Promise<CapturePreview> {
    if (this.store.get().paused) throw new Error('已暂停：恢复后才能截图');
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 1920, height: 1080 },
      fetchWindowIcons: false,
    });
    const source = sources.find((item) => item.id === sourceId);
    if (!source) throw new Error(`截图源不存在：${sourceId}`);
    const size = source.thumbnail.getSize();
    const capturedAt = new Date().toISOString();
    const preview: CapturePreview & { mime: string } = {
      sourceId,
      width: size.width,
      height: size.height,
      dataUrl: source.thumbnail.toDataURL(),
      capturedAt,
      sourceLabel: source.name,
      mime: 'image/png',
    };
    this.pendingPreview = preview;
    this.stats.captured += 1;
    this.logger.info('capture.preview', {
      sourceKind: source.id.startsWith('screen') ? 'screen' : 'window',
      width: size.width,
      height: size.height,
    });
    return {
      sourceId,
      width: preview.width,
      height: preview.height,
      dataUrl: preview.dataUrl,
      capturedAt,
      sourceLabel: preview.sourceLabel,
    };
  }

  /** 确认使用这张截图：挂到对话输入上，等待随下一条消息发送。 */
  confirmCapture(input?: { dataUrl?: string; width?: number; height?: number }): HostStatus {
    const preview = this.pendingPreview;
    if (!preview) throw new Error('没有待确认的截图');
    let dataUrl = preview.dataUrl;
    let mime = preview.mime;
    let width = preview.width;
    let height = preview.height;
    if (input?.dataUrl) {
      // 用户裁剪后的 PNG：只接受 data:image/png，尺寸与体积都要在安全范围内（VIS-01）。
      if (!input.dataUrl.startsWith('data:image/png;base64,')) throw new Error('裁剪图像格式不支持');
      if (input.dataUrl.length > 12_000_000) throw new Error('裁剪图像过大');
      if (!isReasonableCroppedImage(input.width ?? 0, input.height ?? 0)) throw new Error('裁剪尺寸不合法');
      dataUrl = input.dataUrl;
      mime = 'image/png';
      width = input.width!;
      height = input.height!;
    }
    this.pendingPreview = null;
    this.conversation?.setPendingImage({
      dataUrl,
      mime,
      capturedAt: preview.capturedAt,
      sourceLabel: width === preview.width && height === preview.height ? preview.sourceLabel : `${preview.sourceLabel}（裁剪 ${width}×${height}）`,
      width,
      height,
    });
    if (this.captureWin && !this.captureWin.isDestroyed()) this.captureWin.close();
    this.openBubble();
    this.broadcast();
    return this.status();
  }

  cancelCapture(): void {
    const had = this.pendingPreview !== null;
    this.pendingPreview = null;
    if (this.captureWin && !this.captureWin.isDestroyed()) this.captureWin.close();
    if (had) this.logger.info('capture.cancelled');
    this.broadcast();
  }

  /** 锁屏 / 休眠：释放缓冲、取消未发送的截图，并停止在途轮次（PRD §6 / SAFE-01）。 */
  handleScreenLock(): void {
    this.pendingPreview = null;
    if (this.captureWin && !this.captureWin.isDestroyed()) this.captureWin.close();
    this.voice?.stopSpeaking('lock');
    this.conversation?.clearPendingImage('pause');
    this.conversation?.stop();
    this.logger.info('host.locked');
  }

  private registerLockHandling(): void {
    powerMonitor.on('lock-screen', () => this.handleScreenLock());
    powerMonitor.on('suspend', () => this.handleScreenLock());
  }

  // -------------------------------------------------------------------- 演示

  /** A02 的窗口内演示：待机 → 思考 → 气泡 → 点头 → 播报 → 停止。 */
  async runDemo(): Promise<{ events: PetEvent[] }> {
    if (this.demoRunning) return { events: [] };
    this.demoRunning = true;
    const turnId = `demo-${Date.now()}`;
    const events: PetEvent[] = [];
    let index = 0;
    const nextId = () => `${turnId}-${++index}`;
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const send = (command: XmCommand) => {
      events.push(...this.service.dispatch(command));
      this.broadcast();
    };

    try {
      this.service.startTurn(turnId);
      send({ version: 1, commandId: nextId(), turnId, type: 'playAction', payload: { name: 'think' } });
      await sleep(400);
      send({ version: 1, commandId: nextId(), turnId, type: 'showBubble', payload: { text: '先给结论：选「仅预览」就行。', sequence: 1, final: false } });
      await sleep(400);
      send({ version: 1, commandId: nextId(), turnId, type: 'showBubble', payload: { text: '先给结论：选「仅预览」就行，导出按钮在右上角。', sequence: 2, final: true } });
      send({ version: 1, commandId: nextId(), turnId, type: 'playSound', payload: { soundId: 'tap' } });
      send({ version: 1, commandId: nextId(), turnId, type: 'playAction', payload: { name: 'nod' } });
      await sleep(700);
      send({ version: 1, commandId: nextId(), turnId, type: 'speak', payload: { audioRef: `${turnId}-audio` } });
      await sleep(900);
      this.service.runtime.notifySpeechEnded(`${turnId}-audio`);
      send({ version: 1, commandId: nextId(), turnId, type: 'stop', payload: { reason: 'user' } });
      this.service.endTurn();
      this.broadcast();
      return { events };
    } finally {
      this.demoRunning = false;
    }
  }

  // ---------------------------------------------------------------------- IPC

  private send(win: BrowserWindow | null, channel: string, payload: unknown): void {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  }

  private registerIpc(): void {
    ipcMain.on(IPC.petReady, () => this.broadcast());
    ipcMain.on(IPC.petSetIgnoreMouse, (_event, ignore: unknown) => this.setIgnoreMouse(ignore === true));
    ipcMain.on(IPC.petDrag, (_event, payload: DragPayload) => this.handleDrag(payload));
    ipcMain.on(IPC.petHover, (_event, entering: unknown) => {
      if (entering === true) this.life?.onHover();
    });
    ipcMain.on(IPC.petClicked, () => this.openBubble());

    ipcMain.handle(IPC.hostGetState, () => this.status());
    ipcMain.handle(IPC.hostCommand, (_event, raw: unknown) => this.dispatch(raw));
    ipcMain.handle(IPC.hostSetMuted, (_event, muted: boolean) => this.setMuted(muted === true));
    ipcMain.handle(IPC.hostSetPaused, (_event, paused: boolean) => this.setPaused(paused === true));
    ipcMain.handle(IPC.hostToggleTop, () => this.toggleAlwaysOnTop());
    ipcMain.handle(IPC.hostSetScale, (_event, scale: number) => this.setScale(Number(scale)));
    ipcMain.handle(IPC.hostSwitchSkin, (_event, skinId: string) => this.switchSkin(String(skinId)));
    ipcMain.handle(IPC.hostOpenBubble, () => this.openBubble());
    ipcMain.handle(IPC.hostCloseBubble, () => this.closeBubble());
    ipcMain.handle(IPC.hostRecover, () => this.recover());
    ipcMain.handle(IPC.hostDemo, () => this.runDemo());
    ipcMain.handle(IPC.hostOpenLab, () => this.openLab());
    ipcMain.handle(IPC.hostQuit, () => void this.quit());
    ipcMain.handle(IPC.displayList, () => this.displayInfos());
    ipcMain.handle(IPC.chatSend, (_event, text: string) => this.conversation?.send(String(text)) ?? { ok: false, reason: 'unavailable' });
    ipcMain.handle(IPC.chatStop, () => this.conversation?.stop());
    ipcMain.handle(IPC.chatRetry, () => this.conversation?.retry() ?? { ok: false, reason: 'unavailable' });
    ipcMain.handle(IPC.chatNew, () => this.conversation?.newSession());
    ipcMain.handle(IPC.modelGetConfig, () => this.modelConfig());
    ipcMain.handle(IPC.modelSetConfig, (_event, input: ModelConfigInput) => this.setModelConfig(input));
    ipcMain.handle(IPC.modelClearConfig, () => this.clearModelConfig());
    ipcMain.handle(IPC.hostSetBudget, (_event, budget: number | null) => this.setTokenBudget(budget === null ? null : Number(budget)));
    ipcMain.handle(IPC.hostSetSpeechConfig, (_event, input: { sttModel?: string; ttsModel?: string; ttsVoice?: string }) =>
      this.setSpeechConfig({
        sttModel: String(input?.sttModel ?? ''),
        ttsModel: String(input?.ttsModel ?? ''),
        ttsVoice: String(input?.ttsVoice ?? ''),
      }),
    );
    ipcMain.handle(IPC.memoryList, () => this.listMemories());
    ipcMain.handle(IPC.memoryConfirm, (_event, input: { content?: string; kind?: string }) =>
      this.confirmMemory({ content: String(input?.content ?? ''), kind: String(input?.kind ?? 'fact') }),
    );
    ipcMain.handle(IPC.memoryReject, () => this.rejectMemory());
    ipcMain.handle(IPC.memoryUpdate, (_event, input: { id?: string; content?: string }) =>
      this.updateMemory({ id: String(input?.id ?? ''), content: String(input?.content ?? '') }),
    );
    ipcMain.handle(IPC.memoryRemove, (_event, id: string) => this.removeMemory(String(id)));
    ipcMain.handle(IPC.memoryClear, () => this.clearMemories());
    ipcMain.handle(IPC.memorySetActive, (_event, id: string, active: boolean) => this.setMemoryActive(String(id), active === true));
    ipcMain.handle(IPC.memorySetEnabled, (_event, enabled: boolean) => this.setMemoryEnabledGlobal(enabled === true));
    ipcMain.handle(IPC.skinList, () => this.skinLibrary());
    ipcMain.handle(IPC.skinPreview, (_event, skinId: string) => this.skinPreview(String(skinId)));
    ipcMain.handle(IPC.skinImport, () => this.importSkinDialog());
    ipcMain.handle(IPC.skinDelete, (_event, skinId: string) => this.deleteSkin(String(skinId)));
    ipcMain.handle(IPC.hostSetPersonaStyle, (_event, style: PersonaStyle) => this.setPersonaStyle(style));
    ipcMain.handle(IPC.chatClearImage, () => {
      this.conversation?.clearPendingImage('user');
      this.broadcast();
      return this.status();
    });
    ipcMain.handle(IPC.captureOpen, () => this.openCapture());
    ipcMain.handle(IPC.captureListSources, () => this.listChatCaptureSources());
    ipcMain.handle(IPC.captureTake, (_event, sourceId: string) => this.takeCapture(String(sourceId)));
    ipcMain.handle(IPC.captureConfirm, (_event, input?: { dataUrl?: string; width?: number; height?: number }) =>
      this.confirmCapture(input),
    );
    ipcMain.handle(IPC.captureCancel, () => this.cancelCapture());
    ipcMain.handle(IPC.voiceSubmitClip, (_event, data: ArrayBuffer, mime: string) =>
      this.submitVoiceClip(data, typeof mime === 'string' && mime.length > 0 ? mime : 'audio/webm'),
    );
    ipcMain.handle(IPC.voiceGetAudio, (_event, audioRef: string) => this.voice?.getAudio(String(audioRef)) ?? null);
    ipcMain.handle(IPC.voiceStop, () => this.stopSpeech());
    ipcMain.on(IPC.petSpeechEnded, (_event, audioRef: string) => {
      // 渲染进程回报播放结束：先让表现层清掉 speaking，再推进播报队列（订阅里处理）。
      this.service.runtime.notifySpeechEnded(String(audioRef));
    });
    ipcMain.handle(IPC.labListSources, () => this.listCaptureSources());
    ipcMain.handle(IPC.labCapture, (_event, sourceId: string) => this.captureSource(String(sourceId)));
    ipcMain.handle(IPC.labRecordSent, () => this.recordSent());
    ipcMain.handle(IPC.labRecordCancelled, () => this.recordCancelled());
    ipcMain.handle(IPC.labStats, () => this.labStats());
  }
}
