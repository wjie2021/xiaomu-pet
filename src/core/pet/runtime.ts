/**
 * 宠物表现层运行时（W-06）：DOM-free 状态机。
 *
 * 设计目标（PRD §5 / PET-02 / A02）：
 * - 只依赖命令契约，不依赖具体模型、进程或渲染框架；
 * - 幂等：重复 commandId 不重复执行；
 * - 轮次隔离：过期轮次命令被拒绝，不产生新动作或声音；
 * - 缺失动作回退 idle 并上报 unsupported_action；
 * - 断网也能用事件样例驱动，两套外观行为完全一致。
 */
import type {
  Capabilities,
  ErrorCode,
  PetEvent,
  PlayActionPayload,
  PlaySoundPayload,
  ShowBubblePayload,
  StopPayload,
  StopReason,
  XmCommand,
} from '../../shared/protocol.ts';
import { validateCommand } from '../../shared/protocol.ts';
import { resolveActionFallback, type ValidatedSkin } from '../../shared/skin.ts';
import type { SkinRegistry } from './registry.ts';

export type PetVisualState = 'idle' | 'listen' | 'think' | 'speak' | 'error';

export interface BubbleState {
  text: string;
  sequence: number;
  final: boolean;
}

export interface FrameSnapshot {
  file: string;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  action: string;
  frameIndex: number;
  frameCount: number;
}

export interface PetSnapshot {
  skinId: string;
  action: string;
  frame: FrameSnapshot | null;
  bubble: BubbleState | null;
  state: PetVisualState;
  muted: boolean;
  paused: boolean;
  speaking: { audioRef: string } | null;
  turnId: string | null;
}

interface PlayingAction {
  name: string;
  frames: string[];
  fps: number;
  loop: 'loop' | 'once' | 'hold';
  startedAt: number;
  frameIndex: number;
  turnId: string;
}

export interface PetRuntimeOptions {
  skins: SkinRegistry;
  now?: () => number;
  /** 幂等记录上限，超出后按 FIFO 淘汰最旧记录。 */
  seenCommandLimit?: number;
}

export class PetRuntime {
  private readonly skins: SkinRegistry;
  private readonly now: () => number;
  private readonly seenCommandLimit: number;
  private readonly seen: string[] = [];
  private readonly seenSet = new Set<string>();

  private currentAction: PlayingAction | null = null;
  private queue: PlayingAction[] = [];
  private bubble: BubbleState | null = null;
  private muted = false;
  private paused = false;
  private speaking: { audioRef: string; turnId: string } | null = null;
  private turnId: string | null = null;
  private listeners: Array<(event: PetEvent) => void> = [];

  constructor(options: PetRuntimeOptions) {
    this.skins = options.skins;
    this.now = options.now ?? (() => Date.now());
    this.seenCommandLimit = options.seenCommandLimit ?? 512;
  }

  subscribe(listener: (event: PetEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  /** 对话编排开始一轮时调用，之后的命令必须带同一个 turnId。 */
  beginTurn(turnId: string): void {
    this.turnId = turnId;
    this.bubble = null;
  }

  /** 轮次结束（完成/取消）后释放 turnId；已读气泡保留到下一次 beginTurn。 */
  endTurn(): void {
    this.turnId = null;
  }

  currentTurnId(): string | null {
    return this.turnId;
  }

  isMuted(): boolean {
    return this.muted;
  }

  isPaused(): boolean {
    return this.paused;
  }

  getCapabilities(): Capabilities {
    const skin = this.skins.current();
    const framesPerAction: Record<string, number> = {};
    for (const [name, action] of Object.entries(skin.manifest.actions)) {
      framesPerAction[name] = action.frames.length;
    }
    return {
      version: 1,
      skinId: skin.manifest.id,
      actions: [...skin.actions],
      sounds: Object.keys(skin.manifest.sounds ?? {}),
      supportsLipSync: false,
      supportsSound: Object.keys(skin.manifest.sounds ?? {}).length > 0,
      framesPerAction,
    };
  }

  snapshot(): PetSnapshot {
    const skin = this.skins.current();
    const action = this.currentAction;
    const frame: FrameSnapshot | null = action
      ? {
          file: action.frames[action.frameIndex] ?? action.frames[0]!,
          width: skin.manifest.frameSize.width,
          height: skin.manifest.frameSize.height,
          anchorX: skin.manifest.anchor.x,
          anchorY: skin.manifest.anchor.y,
          action: action.name,
          frameIndex: action.frameIndex,
          frameCount: action.frames.length,
        }
      : null;
    return {
      skinId: skin.manifest.id,
      action: action?.name ?? 'idle',
      frame,
      bubble: this.bubble ? { ...this.bubble } : null,
      state: this.deriveState(),
      muted: this.muted,
      paused: this.paused,
      speaking: this.speaking ? { audioRef: this.speaking.audioRef } : null,
      turnId: this.turnId,
    };
  }

  /**
   * 应用一条命令：返回本次产生的事件（同时也广播给订阅者）。
   * 校验失败与能力缺失都会返回 failed 事件，不会静默丢弃。
   */
  applyCommand(raw: unknown): PetEvent[] {
    const events: PetEvent[] = [];
    const push = (event: PetEvent) => {
      events.push(event);
      this.emit(event);
    };

    const validation = validateCommand(raw);
    if (!validation.ok) {
      push({ type: 'failed', turnId: null, code: validation.code, detail: validation.detail });
      return events;
    }
    const command = validation.command;
    const turnId = command.turnId;

    if (this.seenSet.has(command.commandId)) {
      push({ type: 'failed', turnId, code: 'duplicate_command', detail: command.commandId });
      return events;
    }
    this.rememberCommand(command.commandId);

    if (command.type === 'getCapabilities') {
      push({ type: 'capabilities', capabilities: this.getCapabilities() });
      return events;
    }
    if (command.type === 'loadSkin') {
      this.handleLoadSkin(command.payload.validatedSkinId, push);
      return events;
    }
    if (command.type === 'stop') {
      this.handleStop(command.payload, turnId, push);
      return events;
    }

    if (this.paused) {
      push({ type: 'failed', turnId, code: 'paused', detail: command.type });
      return events;
    }
    if (this.turnId !== null && turnId !== this.turnId) {
      push({ type: 'failed', turnId, code: 'stale_turn', detail: `active turn is ${this.turnId}` });
      return events;
    }
    if (this.turnId === null) {
      this.turnId = turnId;
    }

    switch (command.type) {
      case 'playAction':
        this.handlePlayAction(command.payload, turnId, push);
        break;
      case 'showBubble':
        this.handleShowBubble(command.payload, turnId, push);
        break;
      case 'playSound':
        this.handlePlaySound(command.payload, turnId, push);
        break;
      case 'speak':
        this.handleSpeak(command.payload.audioRef, turnId, push);
        break;
      default:
        break;
    }
    return events;
  }

  /** 表现层回报语音播放结束（真实播放器或测试替身都可以调用）。 */
  notifySpeechEnded(audioRef: string): PetEvent[] {
    if (!this.speaking || this.speaking.audioRef !== audioRef) return [];
    const turnId = this.speaking.turnId;
    this.speaking = null;
    const event: PetEvent = { type: 'speechEnded', turnId, audioRef };
    this.emit(event);
    return [event];
  }

  /** 表现层回报用户点击；点击后的下一步由宿主决定（PRD §5）。 */
  notifyClicked(): PetEvent[] {
    const event: PetEvent = { type: 'clicked', turnId: this.turnId };
    this.emit(event);
    return [event];
  }

  /**
   * 推进动画时间轴，返回因时间推进产生的事件。
   * 宿主可用 rAF 驱动；测试用可控时钟驱动，保证 A02 可复现。
   */
  advance(now: number = this.now()): PetEvent[] {
    const events: PetEvent[] = [];
    const push = (event: PetEvent) => {
      events.push(event);
      this.emit(event);
    };

    if (!this.currentAction) {
      const next = this.queue.shift();
      if (next) this.startAction(next, now);
      else this.startIdle(now);
    }

    const action = this.currentAction;
    if (!action) return events;

    const elapsed = now - action.startedAt;
    const frameDuration = 1000 / action.fps;
    const rawIndex = Math.floor(elapsed / frameDuration);

    if (action.loop !== 'loop' && rawIndex >= action.frames.length) {
      push({ type: 'actionFinished', turnId: action.turnId, action: action.name });
      this.currentAction = null;
      const next = this.queue.shift();
      if (next) this.startAction(next, now);
      else this.startIdle(now);
      return events;
    }

    action.frameIndex =
      action.loop === 'hold'
        ? Math.min(action.frames.length - 1, Math.max(0, rawIndex))
        : rawIndex % action.frames.length;
    return events;
  }

  setMuted(muted: boolean): PetEvent[] {
    this.muted = muted;
    if (!muted || !this.speaking) return [];
    const { audioRef, turnId } = this.speaking;
    this.speaking = null;
    const event: PetEvent = { type: 'speechEnded', turnId, audioRef };
    this.emit(event);
    return [event];
  }

  /** 暂停：停止采集之外的一切演出，清空待播队列，且不缓存（SAFE-01）。 */
  setPaused(paused: boolean): PetEvent[] {
    this.paused = paused;
    if (!paused) return [];
    const events: PetEvent[] = [];
    const push = (event: PetEvent) => {
      events.push(event);
      this.emit(event);
    };
    if (this.speaking) {
      const { audioRef, turnId } = this.speaking;
      this.speaking = null;
      push({ type: 'speechEnded', turnId, audioRef });
    }
    this.queue = [];
    this.currentAction = null;
    this.startIdle(this.now());
    push({ type: 'stopped', turnId: this.turnId ?? 'system', reason: 'pause' });
    return events;
  }

  private deriveState(): PetVisualState {
    if (this.paused) return 'idle';
    if (this.speaking) return 'speak';
    return visualStateForAction(this.currentAction?.name ?? 'idle');
  }

  private rememberCommand(commandId: string): void {
    if (this.seenSet.has(commandId)) return;
    this.seenSet.add(commandId);
    this.seen.push(commandId);
    if (this.seen.length > this.seenCommandLimit) {
      const oldest = this.seen.shift()!;
      this.seenSet.delete(oldest);
    }
  }

  private startAction(action: PlayingAction, now: number): void {
    action.startedAt = now;
    action.frameIndex = 0;
    this.currentAction = action;
  }

  private startIdle(now: number): void {
    const skin = this.skins.current();
    const idle = skin.manifest.actions.idle;
    if (!idle) return;
    this.currentAction = {
      name: 'idle',
      frames: idle.frames,
      fps: idle.fps ?? skin.manifest.fps,
      loop: 'loop',
      startedAt: now,
      frameIndex: 0,
      turnId: this.turnId ?? 'system',
    };
  }

  private enqueue(action: PlayingAction, priority: 'low' | 'normal' | 'high'): void {
    if (priority === 'high') this.queue.unshift(action);
    else this.queue.push(action);
  }

  private handlePlayAction(
    payload: PlayActionPayload,
    turnId: string,
    push: (event: PetEvent) => void,
  ): void {
    const skin = this.skins.current();
    const requested = payload.name;
    const fallback = resolveActionFallback(skin, requested);
    if (fallback === null) {
      push({ type: 'failed', turnId, code: 'unknown_action', detail: requested });
      return;
    }
    if (fallback !== requested) {
      push({ type: 'failed', turnId, code: 'unsupported_action', detail: requested });
    }
    const action = skin.manifest.actions[fallback]!;
    const playing: PlayingAction = {
      name: fallback,
      frames: action.frames,
      fps: action.fps ?? skin.manifest.fps,
      loop: action.loop ?? (fallback === 'idle' ? 'loop' : 'once'),
      startedAt: this.now(),
      frameIndex: 0,
      turnId,
    };
    // 回退到 idle 且已经在播 idle 时，不重复入队，只报告能力缺失。
    if (fallback === 'idle' && this.currentAction?.name === 'idle' && this.queue.length === 0) {
      return;
    }
    this.enqueue(playing, payload.priority ?? 'normal');
    if (!this.currentAction) {
      this.startAction(this.queue.shift()!, this.now());
    }
    push({ type: 'actionStarted', turnId, action: fallback });
  }

  private handleShowBubble(
    payload: ShowBubblePayload,
    turnId: string,
    push: (event: PetEvent) => void,
  ): void {
    if (this.bubble && payload.sequence < this.bubble.sequence) {
      push({
        type: 'failed',
        turnId,
        code: 'invalid_payload',
        detail: `out-of-order bubble sequence ${payload.sequence}`,
      });
      return;
    }
    this.bubble = { text: payload.text, sequence: payload.sequence, final: payload.final };
    push({
      type: 'bubbleUpdated',
      turnId,
      text: payload.text,
      sequence: payload.sequence,
      final: payload.final,
    });
  }

  private handlePlaySound(
    payload: PlaySoundPayload,
    turnId: string,
    push: (event: PetEvent) => void,
  ): void {
    const skin = this.skins.current();
    if (!skin.manifest.sounds || !(payload.soundId in skin.manifest.sounds)) {
      push({ type: 'failed', turnId, code: 'audio_unavailable', detail: `unknown sound: ${payload.soundId}` });
      return;
    }
    if (this.muted) {
      push({ type: 'failed', turnId, code: 'muted', detail: payload.soundId });
      return;
    }
    push({ type: 'soundPlayed', turnId, soundId: payload.soundId });
  }

  private handleSpeak(audioRef: string, turnId: string, push: (event: PetEvent) => void): void {
    if (this.muted) {
      push({ type: 'failed', turnId, code: 'muted', detail: audioRef });
      return;
    }
    if (this.speaking) {
      // 同一段音频重复下发（重试路径）不重复发声，也不报错。
      if (this.speaking.audioRef === audioRef) return;
      const previous = this.speaking;
      this.speaking = null;
      push({ type: 'speechEnded', turnId: previous.turnId, audioRef: previous.audioRef });
    }
    this.speaking = { audioRef, turnId };
    push({ type: 'speechStarted', turnId, audioRef });
  }

  private handleStop(payload: StopPayload, turnId: string, push: (event: PetEvent) => void): void {
    const stoppedTurn = this.speaking?.turnId ?? this.turnId ?? turnId;
    if (this.speaking) {
      push({ type: 'speechEnded', turnId: this.speaking.turnId, audioRef: this.speaking.audioRef });
      this.speaking = null;
    }
    this.queue = [];
    this.currentAction = null;
    this.startIdle(this.now());
    push({ type: 'stopped', turnId: stoppedTurn, reason: payload.reason as StopReason });
  }

  private handleLoadSkin(skinId: string, push: (event: PetEvent) => void): void {
    const previous = this.skins.currentId();
    if (!this.skins.setCurrent(skinId)) {
      push({ type: 'failed', turnId: this.turnId, code: 'skin_load_failed', detail: skinId });
      return;
    }
    this.currentAction = null;
    this.queue = [];
    this.startIdle(this.now());
    push({ type: 'skinLoaded', skinId, previousSkinId: previous });
  }

  private emit(event: PetEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

function visualStateForAction(action: string): PetVisualState {
  switch (action) {
    case 'listen':
      return 'listen';
    case 'think':
      return 'think';
    case 'speak':
      return 'speak';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}

/** 无动作可播时的兜底错误事件，供宿主在缺少 idle 的坏皮肤上使用。 */
export function fatalActionEvent(turnId: string | null): PetEvent {
  const code: ErrorCode = 'unknown_action';
  return { type: 'failed', turnId, code, detail: 'skin has no idle action' };
}
