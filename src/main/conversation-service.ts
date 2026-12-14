/**
 * 对话服务（W-07）：把 ConversationSession 的事件翻译成
 * 「宠物表现层命令 + 气泡 UI 状态」，并负责模型选择、密钥与暂停闸门。
 *
 * 外发边界（ADR-0004）：本轮只发送文字问题与已保留的对话上下文；
 * 不发送截图、音频、剪贴板，也不在日志里写请求正文。
 */
import { MockChatModel } from '../core/adapters/mock-model.ts';
import { OpenAiCompatibleModel } from '../core/adapters/openai-compatible.ts';
import type { ChatModel } from '../core/adapters/types.ts';
import { ConversationSession, CURRENT_VIEW_PATTERN, type SessionEvent } from '../core/conversation/session.ts';
import type { PetEvent, XmCommand } from '../shared/protocol.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import type {
  ChatStatus,
  ModelConfigInput,
  ModelConfigView,
  TranscriptEntry,
} from '../shared/chat.ts';
import type { DailyUsage } from '../shared/usage.ts';
import type { ImageAttachment } from '../shared/chat.ts';
import { isOverBudget, type UsageOutcome } from '../core/safety/usage.ts';
import { nullLogger, type Logger } from '../core/safety/log.ts';
import type { PetService } from './pet-service.ts';
import type { SettingsStore } from './settings-store.ts';
import type { CredentialStore } from './credentials.ts';

/** 用量跟踪接口（生产用 UsageStore，测试可注入内存实现）。 */
export interface UsageTracker {
  today(): DailyUsage;
  record(outcome: UsageOutcome): DailyUsage;
}

export interface ConversationServiceOptions {
  pet: PetService;
  store: SettingsStore;
  credentials: CredentialStore;
  usage: UsageTracker;
  logger?: Logger;
  onStatusChanged: () => void;
  onPetEvent?: (events: PetEvent[]) => void;
  /** 冒烟/离线模式：强制模拟服务，不读密钥。 */
  forceMock?: boolean;
  mockChunkDelayMs?: number;
  firstChunkTimeoutMs?: number;
  transcriptLimit?: number;
}

export class ConversationService {
  private readonly pet: PetService;
  private readonly store: SettingsStore;
  private readonly credentials: CredentialStore;
  private readonly usage: UsageTracker;
  private readonly logger: Logger;
  private readonly onStatusChanged: () => void;
  private readonly onPetEvent?: (events: PetEvent[]) => void;
  private readonly forceMock: boolean;
  private readonly mockChunkDelayMs: number;
  private readonly firstChunkTimeoutMs: number;
  private readonly transcriptLimit: number;

  private model!: ChatModel;
  private isMock = true;
  private modelNote: string | null = null;
  private session!: ConversationSession;
  private hasApiKey = false;

  private readonly transcript: TranscriptEntry[] = [];
  private transcriptCounter = 0;
  private streamingEntryId: string | null = null;
  private bubbleSequence = 0;
  private commandCounter = 0;
  private currentTurnId: string | null = null;
  private turnStartedAt = 0;
  private pendingImage: (ImageAttachment & { dataUrl: string; mime: string }) | null = null;
  private lastSubmittedImage: (ImageAttachment & { dataUrl: string; mime: string }) | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private onReply: ((text: string) => void) | null = null;
  private onTurnStarted: (() => void) | null = null;

  constructor(options: ConversationServiceOptions) {
    this.pet = options.pet;
    this.store = options.store;
    this.credentials = options.credentials;
    this.usage = options.usage;
    this.logger = options.logger ?? nullLogger;
    this.onStatusChanged = options.onStatusChanged;
    this.onPetEvent = options.onPetEvent;
    this.forceMock = options.forceMock ?? false;
    this.mockChunkDelayMs = options.mockChunkDelayMs ?? 25;
    this.firstChunkTimeoutMs = options.firstChunkTimeoutMs ?? 15_000;
    this.transcriptLimit = options.transcriptLimit ?? 40;
    this.rebuildModel();
    this.idleTimer = setInterval(() => {
      if (this.session.expireIfIdle()) this.onStatusChanged();
    }, 60_000);
  }

  // ------------------------------------------------------------------ 对外操作

  send(text: string): { ok: boolean; reason?: string } {
    const budget = this.store.get().tokenBudget;
    const today = this.usage.today();
    if (isOverBudget(today, budget)) {
      this.pushTranscript({
        role: 'error',
        text: `今日用量已达本地上限（${budget ?? 0} tokens），已停止新的付费调用。可在设置里提高或清除上限。`,
        turnId: 'budget',
        final: true,
        errorCode: 'budget',
        retryable: false,
      });
      this.logger.warn('chat.budget_blocked', { totalTokens: today.totalTokens, budgetTokens: budget ?? 0 });
      this.onStatusChanged();
      return { ok: false, reason: 'budget' };
    }
    const sessionStatus = this.session.status();
    const askingCurrentView =
      this.pendingImage === null &&
      sessionStatus.visionSummary !== null &&
      CURRENT_VIEW_PATTERN.test(text);
    if (askingCurrentView) {
      // 「现在呢」类问题没有新截图：显式提示重截，不假装看到当前画面（VIS-03 / A06）。
      this.pushTranscript({
        role: 'system',
        text: `你问的是当前画面：小沐只能看到上一张截图（${sessionStatus.visionSummary?.capturedAt ?? ''}），请点 📷 重新截图。`,
        turnId: 'system',
        final: true,
      });
      this.logger.info('chat.fresh_image_hint');
    }

    const result = this.session.submit(
      text,
      this.pendingImage
        ? {
            image: {
              dataUrl: this.pendingImage.dataUrl,
              mime: this.pendingImage.mime,
              capturedAt: this.pendingImage.capturedAt,
              sourceLabel: this.pendingImage.sourceLabel,
            },
          }
        : {},
    );
    if (result.ok) {
      // 截图只随这一轮发送：提交成功后立刻从待发送状态移除（VIS-01 一次性授权）。
      this.lastSubmittedImage = this.pendingImage;
      this.pendingImage = null;
      this.onStatusChanged();
    }
    return result;
  }

  stop(): void {
    this.session.stop();
    this.onStatusChanged();
  }

  retry(): { ok: boolean; reason?: string } {
    const result = this.session.retry();
    if (!result.ok && result.reason === 'requires-image') {
      this.pushTranscript({
        role: 'system',
        text: '这一轮使用了截图：重试需要重新截图并预览确认，不会重发原图。',
        turnId: 'system',
        final: true,
      });
      this.logger.info('chat.retry_blocked', { reason: 'requires-image' });
      this.onStatusChanged();
      return result;
    }
    if (result.ok) this.onStatusChanged();
    return result;
  }

  /** 挂上一张已确认的截图，等待随下一条消息发送。 */
  setPendingImage(image: ImageAttachment & { dataUrl: string; mime: string }): void {
    this.pendingImage = { ...image };
    this.logger.info('capture.attached', {
      sourceKind: image.sourceLabel,
      width: image.width,
      height: image.height,
      withImage: true,
    });
    this.onStatusChanged();
  }

  clearPendingImage(reason: 'user' | 'pause' | 'new-session' | 'turn-done'): void {
    if (!this.pendingImage) return;
    this.pendingImage = null;
    this.logger.info('capture.cleared', { reason, withImage: false });
    this.onStatusChanged();
  }

  hasPendingImage(): boolean {
    return this.pendingImage !== null;
  }

  newSession(): void {
    this.clearPendingImage('new-session');
    this.session.newSession();
    this.onStatusChanged();
  }

  pause(): void {
    this.clearPendingImage('pause');
    this.session.pause();
    this.onStatusChanged();
  }

  resume(): void {
    this.session.resume();
    this.onStatusChanged();
  }

  getModelConfig(): ModelConfigView {
    const settings = this.store.get();
    return {
      baseUrl: settings.modelBaseUrl,
      model: settings.modelName,
      hasApiKey: this.credentials.hasApiKey(),
      encryptionAvailable: this.credentials.encryptionAvailable(),
    };
  }

  setModelConfig(input: ModelConfigInput): { ok: boolean; error?: string } {
    const baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
    const model = input.model.trim();
    const apiKey = input.apiKey.trim();
    if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: '服务地址必须以 http(s):// 开头' };
    if (!model) return { ok: false, error: '请填写模型 ID' };
    try {
      if (apiKey) this.credentials.setApiKey(apiKey);
      if (!this.credentials.hasApiKey()) {
        return { ok: false, error: '还没有可用的密钥：请填写密钥，并确认系统凭据存储可用' };
      }
      this.store.patch({ modelBaseUrl: baseUrl, modelName: model });
      this.rebuildModel();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  clearModelConfig(): { ok: boolean } {
    this.credentials.clear();
    this.store.patch({ modelBaseUrl: null, modelName: null });
    this.rebuildModel();
    return { ok: true };
  }

  status(): ChatStatus {
    const session = this.session.status();
    const settings = this.store.get();
    return {
      modelId: this.model.id,
      isMock: this.isMock,
      modelNote: this.modelNote,
      baseUrl: settings.modelBaseUrl,
      modelName: settings.modelName,
      hasApiKey: this.hasApiKey,
      active: session.active,
      paused: session.paused,
      turnId: session.turnId,
      lastError: session.lastError
        ? {
            code: session.lastError.code,
            message: session.lastError.message,
            retryable: session.lastError.retryable,
          }
        : null,
      usage: session.usage,
      contextTurns: session.contextTurns,
      lastUserText: session.lastUserText,
      canRetry: session.canRetry,
      tokenBudget: settings.tokenBudget,
      today: this.usage.today(),
      pendingImage: this.pendingImage
        ? {
            capturedAt: this.pendingImage.capturedAt,
            sourceLabel: this.pendingImage.sourceLabel,
            width: this.pendingImage.width,
            height: this.pendingImage.height,
          }
        : null,
      lastVisionSummary: session.visionSummary
        ? {
            capturedAt: session.visionSummary.capturedAt,
            sourceLabel: session.visionSummary.sourceLabel,
            text: session.visionSummary.text,
          }
        : null,
      lastRequest: session.lastRequest ? { ...session.lastRequest } : null,
      transcript: this.transcript.map((entry) => ({ ...entry })),
    };
  }

  /** 语音服务等上层监听：回答完成时播报、新一轮开始时停止旧播报。 */
  setLifecycleListeners(listeners: { onReply?: (text: string) => void; onTurnStarted?: () => void }): void {
    if (listeners.onReply) this.onReply = listeners.onReply;
    if (listeners.onTurnStarted) this.onTurnStarted = listeners.onTurnStarted;
  }

  dispose(): void {
    this.disposed = true;
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
    this.session.dispose();
  }

  // ------------------------------------------------------------------ 内部实现

  private rebuildModel(): void {
    const built = this.buildModel();
    this.model = built.model;
    this.isMock = built.isMock;
    this.modelNote = built.note;
    this.hasApiKey = this.credentials.hasApiKey();
    this.session?.dispose();
    this.session = new ConversationSession({
      model: this.model,
      onEvent: (event) => this.handleEvent(event),
      config: { firstChunkTimeoutMs: this.firstChunkTimeoutMs },
    });
    this.currentTurnId = null;
    this.streamingEntryId = null;
    this.onStatusChanged();
  }

  private buildModel(): { model: ChatModel; isMock: boolean; note: string | null } {
    if (this.forceMock) {
      return {
        model: this.mockModel(),
        isMock: true,
        note: '冒烟/离线模式：使用本地模拟服务，回答不是真实模型输出',
      };
    }
    const settings = this.store.get();
    const baseUrl = settings.modelBaseUrl;
    const modelName = settings.modelName;
    const apiKey = this.credentials.getApiKey();
    if (baseUrl && modelName && apiKey) {
      try {
        return { model: new OpenAiCompatibleModel({ baseUrl, apiKey, model: modelName }), isMock: false, note: null };
      } catch (error) {
        return { model: this.mockModel(), isMock: true, note: `真实服务配置无效：${(error as Error).message}` };
      }
    }
    const configured = !!(baseUrl || modelName || apiKey);
    return {
      model: this.mockModel(),
      isMock: true,
      note: configured
        ? '模型配置不完整或密钥不可用，当前使用本地模拟服务'
        : '未配置模型服务：当前使用本地模拟服务，回答不是真实模型输出',
    };
  }

  private mockModel(): ChatModel {
    return new MockChatModel({
      chunkSize: 8,
      chunkDelayMs: this.mockChunkDelayMs,
      usage: { inputTokens: 12, outputTokens: 36, totalTokens: 48 },
    });
  }

  private handleEvent(event: SessionEvent): void {
    switch (event.type) {
      case 'turnStarted': {
        this.onTurnStarted?.();
        this.currentTurnId = event.turnId;
        this.bubbleSequence = 0;
        this.streamingEntryId = null;
        this.turnStartedAt = Date.now();
        this.pet.startTurn(event.turnId);
        this.pushTranscript({
          role: 'user',
          text: event.userText,
          turnId: event.turnId,
          final: true,
          ...(this.lastSubmittedImage
            ? {
                withImage: true,
                imageCapturedAt: this.lastSubmittedImage.capturedAt,
                imageSourceLabel: this.lastSubmittedImage.sourceLabel,
              }
            : {}),
        });
        this.apply('playAction', { name: 'think', priority: 'normal' });
        this.logger.info('turn.started', {
          turnId: event.turnId,
          modelId: this.model.id,
          mode: this.isMock ? 'mock' : 'real',
          withImage: this.lastSubmittedImage !== null,
        });
        break;
      }
      case 'turnText': {
        this.bubbleSequence += 1;
        this.apply('showBubble', { text: event.text, sequence: this.bubbleSequence, final: false });
        if (this.bubbleSequence === 1) this.apply('playAction', { name: 'speak', priority: 'low' });
        this.updateStreamingEntry(event.text, event.turnId, false);
        break;
      }
      case 'turnFinished': {
        this.bubbleSequence += 1;
        this.apply('showBubble', { text: event.text, sequence: this.bubbleSequence, final: true });
        this.apply('playAction', { name: 'nod', priority: 'normal' });
        this.finalizeStreamingEntry(event.text, event.turnId, event.modelId);
        this.pet.endTurn();
        this.currentTurnId = null;
        this.usage.record({ ok: true, usage: event.usage });
        this.logger.info('model.call', {
          modelId: event.modelId,
          durationMs: Date.now() - this.turnStartedAt,
          tokensIn: event.usage.inputTokens ?? 0,
          tokensOut: event.usage.outputTokens ?? 0,
          totalTokens: event.usage.totalTokens ?? 0,
          withImage: this.lastSubmittedImage !== null,
          ok: true,
        });
        this.lastSubmittedImage = null;
        this.onReply?.(event.text);
        break;
      }
      case 'turnFailed': {
        this.apply('playAction', { name: 'error', priority: 'normal' });
        this.finalizeStreamingEntry(undefined, event.turnId);
        this.pushTranscript({
          role: 'error',
          text: event.message,
          turnId: event.turnId,
          final: true,
          errorCode: event.code,
          retryable: event.retryable,
        });
        this.pet.endTurn();
        this.currentTurnId = null;
        this.usage.record({ ok: false });
        this.logger.warn('model.call', {
          modelId: this.model.id,
          durationMs: Date.now() - this.turnStartedAt,
          errorCode: event.code,
          retryable: event.retryable,
          ok: false,
        });
        this.lastSubmittedImage = null;
        break;
      }
      case 'turnStopped': {
        this.apply('stop', {
          reason: event.reason === 'pause' ? 'pause' : event.reason === 'shutdown' ? 'shutdown' : 'turn-cancelled',
        });
        this.finalizeStreamingEntry(undefined, event.turnId);
        this.pet.endTurn();
        this.currentTurnId = null;
        this.usage.record({ ok: false });
        this.logger.info('turn.stopped', {
          reason: event.reason,
          durationMs: Date.now() - this.turnStartedAt,
          turnId: event.turnId,
        });
        this.lastSubmittedImage = null;
        break;
      }
      case 'contextCleared': {
        this.pushTranscript({
          role: 'system',
          text:
            event.reason === 'new-session'
              ? '已开始新会话：短期上下文已清空。'
              : '30 分钟没有互动，短期上下文已自动清空。',
          turnId: 'system',
          final: true,
        });
        break;
      }
      case 'usage':
        break;
      default:
        break;
    }
    this.onStatusChanged();
  }

  private apply(type: XmCommand['type'], payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const turnId = this.currentTurnId ?? 'host';
    const command = {
      version: PROTOCOL_VERSION,
      commandId: `host-${++this.commandCounter}`,
      turnId,
      type,
      payload,
    } as unknown as XmCommand;
    const events = this.pet.dispatch(command);
    if (events.length > 0) this.onPetEvent?.(events);
  }

  private updateStreamingEntry(text: string, turnId: string, final: boolean): void {
    const image = this.lastSubmittedImage;
    if (this.streamingEntryId === null) {
      const entry: TranscriptEntry = {
        id: `entry-${++this.transcriptCounter}`,
        role: 'assistant',
        text,
        turnId,
        final,
        at: Date.now(),
        ...(image
          ? { withImage: true, imageCapturedAt: image.capturedAt, imageSourceLabel: image.sourceLabel }
          : {}),
      };
      this.streamingEntryId = entry.id;
      this.pushTranscriptEntry(entry);
      return;
    }
    const entry = this.transcript.find((item) => item.id === this.streamingEntryId);
    if (entry) {
      entry.text = text;
      entry.final = final;
      if (image) {
        entry.withImage = true;
        entry.imageCapturedAt = image.capturedAt;
        entry.imageSourceLabel = image.sourceLabel;
      }
    }
  }

  private finalizeStreamingEntry(text: string | undefined, turnId: string, modelId?: string): void {
    const image = this.lastSubmittedImage;
    if (this.streamingEntryId === null) {
      if (text) {
        this.pushTranscript({
          role: 'assistant',
          text,
          turnId,
          final: true,
          ...(modelId ? { modelId } : {}),
          ...(image
            ? { withImage: true, imageCapturedAt: image.capturedAt, imageSourceLabel: image.sourceLabel }
            : {}),
        });
      }
      return;
    }
    const entry = this.transcript.find((item) => item.id === this.streamingEntryId);
    if (entry) {
      if (text !== undefined) entry.text = text;
      entry.final = true;
      if (modelId) entry.modelId = modelId;
      if (image) {
        entry.withImage = true;
        entry.imageCapturedAt = image.capturedAt;
        entry.imageSourceLabel = image.sourceLabel;
      }
      if (!entry.text) {
        // 空回答（例如立刻停止）：不留下空气泡。
        const index = this.transcript.indexOf(entry);
        if (index >= 0) this.transcript.splice(index, 1);
      }
    }
    this.streamingEntryId = null;
  }

  private pushTranscript(entry: Omit<TranscriptEntry, 'id' | 'at'>): void {
    this.pushTranscriptEntry({ ...entry, id: `entry-${++this.transcriptCounter}`, at: Date.now() });
  }

  private pushTranscriptEntry(entry: TranscriptEntry): void {
    this.transcript.push(entry);
    if (this.transcript.length > this.transcriptLimit) {
      this.transcript.splice(0, this.transcript.length - this.transcriptLimit);
    }
  }
}
