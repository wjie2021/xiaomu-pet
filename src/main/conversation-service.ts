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
import { composeSystemPrompt } from '../core/conversation/prompt.ts';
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
import { MemoryStore, MemoryValidationError } from '../core/memory/store.ts';
import type { MemoryEntry, MemoryKind, MemoryProposal, MemoryStatus } from '../shared/memory.ts';
import { MEMORY_KIND_LABEL, MEMORY_KINDS } from '../shared/memory.ts';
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
  memory: MemoryStore;
  memoryStorageEncrypted: () => boolean;
  logger?: Logger;
  onStatusChanged: () => void;
  onPetEvent?: (events: PetEvent[]) => void;
  /** 记忆变化后由宿主落盘并广播。 */
  onMemoryChanged?: () => void;
  /** 一轮问题被接收时通知宿主（生命系统用来累计熟悉度，不传正文）。 */
  onTurnStarted?: () => void;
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
  private readonly memory: MemoryStore;
  private readonly memoryStorageEncrypted: () => boolean;
  private readonly onMemoryChanged: () => void;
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
  private pendingProposal: MemoryProposal | null = null;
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
    this.memory = options.memory;
    this.memoryStorageEncrypted = options.memoryStorageEncrypted;
    this.onMemoryChanged = options.onMemoryChanged ?? (() => undefined);
    this.onTurnStarted = options.onTurnStarted ?? null;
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

    const memoryNotes = this.memory.relevant(text).map((entry) => `${MEMORY_KIND_LABEL[entry.kind]}：${entry.content}`);
    const result = this.session.submit(text, {
      ...(this.pendingImage
        ? {
            image: {
              dataUrl: this.pendingImage.dataUrl,
              mime: this.pendingImage.mime,
              capturedAt: this.pendingImage.capturedAt,
              sourceLabel: this.pendingImage.sourceLabel,
            },
          }
        : {}),
      memoryNotes,
    });
    if (result.ok) {
      // 截图只随这一轮发送：提交成功后立刻从待发送状态移除（VIS-01 一次性授权）。
      this.lastSubmittedImage = this.pendingImage;
      this.pendingImage = null;
      this.maybeProposeMemory(text);
      this.onStatusChanged();
    }
    return result;
  }

  /** 用户明确说「记住…」时生成待确认卡片；不直接写入（MEM-02）。 */
  private maybeProposeMemory(userText: string): void {
    const extracted = extractRememberRequest(userText);
    if (!extracted) return;
    try {
      const conflict = this.memory.findConflict(extracted.kind, extracted.content);
      this.pendingProposal = {
        ...this.memory.propose(extracted.kind, extracted.content, userText.slice(0, 40)),
        ...(conflict ? { replaces: { id: conflict.id, content: conflict.content } } : {}),
      };
      this.pushTranscript({
        role: 'system',
        text: conflict
          ? `要替换旧记忆吗？确认后会把「${conflict.content}」改为「${this.pendingProposal.content}」。`
          : `想记住这条吗？确认后才会保存：「${this.pendingProposal.content}」（可以先修改内容）。`,
        turnId: 'memory',
        final: true,
      });
      this.logger.info('memory.proposed', {
        kind: this.pendingProposal.kind,
        replaced: conflict !== null,
      });
    } catch (error) {
      const message = error instanceof MemoryValidationError ? error.message : '这条内容无法保存为记忆';
      this.pendingProposal = null;
      this.pushTranscript({ role: 'error', text: message, turnId: 'memory', final: true, errorCode: 'memory_rejected', retryable: false });
      this.logger.info('memory.proposal_rejected', {
        errorCode: error instanceof MemoryValidationError ? error.code : 'unknown',
      });
    }
    this.onStatusChanged();
  }

  memoryStatus(): MemoryStatus {
    return {
      enabled: this.memory.isEnabled(),
      total: this.memory.list().length,
      active: this.memory.active().length,
      pending: this.pendingProposal ? { ...this.pendingProposal } : null,
      storageEncrypted: this.memoryStorageEncrypted(),
    };
  }

  listMemories(): MemoryEntry[] {
    return this.memory.list();
  }

  /** 确认待处理卡片（content 为用户在卡片里编辑后的内容）。 */
  confirmMemory(input: { content: string; kind: string }): { ok: boolean; error?: string } {
    if (!this.pendingProposal) return { ok: false, error: '没有待确认的记忆' };
    try {
      const kind = (MEMORY_KINDS as readonly string[]).includes(input.kind)
        ? (input.kind as MemoryKind)
        : this.pendingProposal.kind;
      const replaces = this.pendingProposal.replaces;
      // 替换时先移除旧条目，保证「同一偏好只有一条」；失败会抛出，不会留下半截状态。
      const entry = this.memory.add({ kind, content: input.content, ...(this.pendingProposal.hint ? { hint: this.pendingProposal.hint } : {}) });
      if (replaces) this.memory.remove(replaces.id);
      this.pendingProposal = null;
      this.onMemoryChanged();
      this.pushTranscript({
        role: 'system',
        text: replaces
          ? `已替换记忆：「${replaces.content}」→「${entry.content}」`
          : `已保存记忆：${MEMORY_KIND_LABEL[entry.kind]}：${entry.content}`,
        turnId: 'memory',
        final: true,
      });
      this.logger.info('memory.confirmed', { kind: entry.kind, replaced: replaces !== undefined });
      this.onStatusChanged();
      return { ok: true };
    } catch (error) {
      const message = error instanceof MemoryValidationError ? error.message : '保存失败';
      this.logger.info('memory.confirm_failed', {
        errorCode: error instanceof MemoryValidationError ? error.code : 'unknown',
      });
      return { ok: false, error: message };
    }
  }

  rejectMemory(): void {
    if (!this.pendingProposal) return;
    this.pendingProposal = null;
    this.pushTranscript({ role: 'system', text: '已放弃这条记忆，不会保存。', turnId: 'memory', final: true });
    this.logger.info('memory.rejected');
    this.onStatusChanged();
  }

  updateMemory(id: string, content: string): { ok: boolean; error?: string } {
    try {
      this.memory.update(id, content);
      this.onMemoryChanged();
      this.onStatusChanged();
      return { ok: true };
    } catch (error) {
      const message = error instanceof MemoryValidationError ? error.message : '更新失败';
      return { ok: false, error: message };
    }
  }

  removeMemory(id: string): boolean {
    const removed = this.memory.remove(id);
    if (removed) {
      // 删除传播：让短期上下文失效，下一次请求不再注入已删内容（MEM-03）。
      this.session.clearForMemoryChange();
      this.onMemoryChanged();
      this.pushTranscript({ role: 'system', text: '已删除这条记忆，相关的短期上下文也已清空。', turnId: 'memory', final: true });
      this.logger.info('memory.removed');
      this.onStatusChanged();
    }
    return removed;
  }

  clearMemories(): number {
    const removed = this.memory.clear();
    this.session.clearForMemoryChange();
    this.onMemoryChanged();
    this.pushTranscript({ role: 'system', text: `已清空 ${removed} 条长期记忆，短期上下文也已清空。`, turnId: 'memory', final: true });
    this.logger.info('memory.cleared', { count: removed });
    this.onStatusChanged();
    return removed;
  }

  setMemoryActive(id: string, active: boolean): boolean {
    try {
      this.memory.setActive(id, active);
      this.onMemoryChanged();
      this.logger.info('memory.set_active', { ok: active });
      this.onStatusChanged();
      return true;
    } catch {
      return false;
    }
  }

  /** 宿主/测试触发空闲到期（生产由 30 分钟定时器判断）。 */
  expireIdleNow(): boolean {
    const cleared = this.session.expireIdleNow();
    if (cleared) {
      this.pushTranscript({
        role: 'system',
        text: '30 分钟没有互动：短期上下文已自动清空。',
        turnId: 'system',
        final: true,
      });
      this.onStatusChanged();
    }
    return cleared;
  }

  /** 宿主追加一条系统提示（例如语音触发了看屏幕预览）。 */
  addSystemNote(text: string): void {
    this.pushTranscript({ role: 'system', text, turnId: 'system', final: true });
    this.onStatusChanged();
  }

  setMemoryEnabled(enabled: boolean): void {    this.memory.setEnabled(enabled);
    if (!enabled) {
      this.pendingProposal = null;
      this.session.clearForMemoryChange();
      this.pushTranscript({ role: 'system', text: '长期记忆已关闭：不再读取也不再新增；已有条目仍保存在本机。', turnId: 'memory', final: true });
    }
    this.onMemoryChanged();
    this.logger.info('memory.enabled_changed', { ok: enabled });
    this.onStatusChanged();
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
      contextSummary: session.contextSummary,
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
      getSystemPrompt: () => composeSystemPrompt(this.store.get().personaStyle),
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
        if (this.store.get().personaStyle === 'warm') {
          // 温暖风格动作更丰富：完成时多一个说话动作（CHAR-01 动作强度）。
          this.apply('playAction', { name: 'speak', priority: 'low' });
        }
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

/**
 * 规则式提取「记住…」请求（V0.4 基线）。
 * 只处理用户明确说记住的句子；模型主动建议记忆留到后续版本。
 */
export function extractRememberRequest(userText: string): { kind: MemoryKind; content: string } | null {
  const match = /(?:请)?(?:帮我)?(?:记住|记一下|记下)(?:这点|这个|一下)?[：:，,\s]*(.+)$/.exec(userText.trim());
  if (!match?.[1]) return null;
  const content = match[1].replace(/^(这点|这个)[：:，,\s]*/, '').trim();
  if (!content) return null;
  const kind: MemoryKind = /称呼|叫我|我的名字/.test(content)
    ? 'nickname'
    : /以后|每次|都|先给|风格|偏好/.test(content)
      ? 'preference'
      : /目标|计划|每天|本周|这周|坚持/.test(content)
        ? 'goal'
        : 'fact';
  return { kind, content };
}
