/**
 * 生命行为系统（ADR-0012 / W-35 起步版）。
 *
 * 设计边界：
 * - 完全不调用 LLM、不访问网络、不截屏/不录音；
 * - 行为 = 本地时钟/鼠标/拖动/互动事件 × 状态（精力/熟悉度/好奇/夜晚）；
 * - 只通过既有表现层命令（playAction / showBubble）表达，不改事实与权限；
 * - 「勿扰」复用现有暂停：暂停期间不产生任何动作或气泡；不设计惩罚机制。
 */
import type { LifeActivity, LifeMood, LifeStatus } from '../../../shared/life.ts';

export interface LifeBehavior {
  action?: string;
  bubble?: string;
  /** 行为标记，供状态与冒烟诊断（不含用户内容）。 */
  tag: 'greet' | 'rest' | 'wake' | 'look' | 'stretch' | 'idle';
}

export interface LifeSystemOptions {
  onBehavior: (behavior: LifeBehavior) => void;
  now?: () => number;
  hour?: () => number;
  initial?: { familiarity: number; interactions: number };
  onPersist?: (snapshot: { familiarity: number; interactions: number }) => void;
}

const MINUTE = 60_000;
const IDLE_REST_MS = 5 * MINUTE;
const NIGHT_REST_MS = 2 * MINUTE;
const MAX_ENERGY = 100;
const MAX_FAMILIARITY = 100;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class LifeSystem {
  private readonly onBehavior: (behavior: LifeBehavior) => void;
  private readonly now: () => number;
  private readonly hour: () => number;
  private readonly onPersist: ((snapshot: { familiarity: number; interactions: number }) => void) | null;
  private offsetMs = 0;

  private activity: LifeActivity = 'idle';
  private energy = 70;
  private familiarity: number;
  private interactions: number;
  private curiosity = 50;
  private lastInteractionAt: number;
  private lastLookAt = Number.NEGATIVE_INFINITY;
  private paused = false;
  private lastBehavior: string | null = null;
  private greeted = false;

  constructor(options: LifeSystemOptions) {
    this.onBehavior = options.onBehavior;
    this.now = options.now ?? (() => Date.now());
    this.hour = options.hour ?? (() => new Date().getHours());
    this.onPersist = options.onPersist ?? null;
    this.familiarity = clamp(options.initial?.familiarity ?? 0, 0, MAX_FAMILIARITY);
    this.interactions = Math.max(0, options.initial?.interactions ?? 0);
    this.lastInteractionAt = this.currentTime();
  }

  /** 冒烟/测试：推进本地时钟并触发一次 tick。 */
  advance(ms: number): void {
    this.offsetMs += Math.max(0, ms);
    this.onTick();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.activity = 'idle';
      this.lastLookAt = Number.NEGATIVE_INFINITY;
    } else {
      this.lastInteractionAt = this.currentTime();
    }
  }

  /** 启动问候：只发生一次，且不打扰勿扰/暂停。 */
  greet(): void {
    if (this.paused || this.greeted) return;
    this.greeted = true;
    this.activity = 'greet';
    this.lastBehavior = 'greet';
    this.emit({ tag: 'greet', action: 'nod', bubble: '我回来啦，今天也一起加油～' });
  }

  /** 聊天/点击等互动：不惩罚，只缓慢累积熟悉度。 */
  onInteraction(kind: 'chat' | 'click' = 'chat'): void {
    if (this.paused) return;
    this.interactions += 1;
    this.familiarity = clamp(this.familiarity + (kind === 'chat' ? 2 : 1), 0, MAX_FAMILIARITY);
    this.energy = clamp(this.energy + 2, 0, MAX_ENERGY);
    this.lastInteractionAt = this.currentTime();
    this.lastBehavior = 'interaction';
    if (this.activity === 'rest') {
      this.activity = 'idle';
      this.emit({ tag: 'wake', action: 'nod', bubble: '醒啦，我在呢。' });
    }
    this.onPersist?.({ familiarity: this.familiarity, interactions: this.interactions });
  }

  /** 鼠标进入宠物：休息中会抬头，否则 20 秒冷却内只做一次「看过来」。 */
  onHover(): void {
    if (this.paused) return;
    const now = this.currentTime();
    this.lastInteractionAt = now;
    this.curiosity = clamp(this.curiosity + 1, 0, MAX_ENERGY);
    if (this.activity === 'rest') {
      this.activity = 'idle';
      this.lastBehavior = 'look';
      this.emit({ tag: 'look', action: 'look', bubble: '嗯？' });
      this.lastLookAt = now;
      return;
    }
    if (now - this.lastLookAt < 20_000) return;
    this.lastLookAt = now;
    this.lastBehavior = 'look';
    this.emit({ tag: 'look', action: 'look' });
  }

  onDragStart(): void {
    if (this.paused) return;
    this.energy = clamp(this.energy - 3, 0, MAX_ENERGY);
    this.lastInteractionAt = this.currentTime();
    this.activity = 'stretch';
    this.lastBehavior = 'stretch';
    this.emit({ tag: 'stretch', action: 'stretch', bubble: '哇——轻点拎我～' });
  }

  onDragEnd(): void {
    if (this.paused) return;
    this.activity = 'idle';
    this.lastBehavior = 'look';
    this.familiarity = clamp(this.familiarity + 1, 0, MAX_FAMILIARITY);
    this.emit({ tag: 'look', action: 'look' });
    this.onPersist?.({ familiarity: this.familiarity, interactions: this.interactions });
  }

  /** 定时 tick：长时间无互动 → 休息；夜里更快犯困；休息时恢复精力。 */
  onTick(): void {
    if (this.paused) return;
    const now = this.currentTime();
    const night = this.isNight();
    const idleMs = now - this.lastInteractionAt;
    const threshold = night ? NIGHT_REST_MS : IDLE_REST_MS;

    if (this.activity === 'rest') {
      this.energy = clamp(this.energy + 1, 0, MAX_ENERGY);
      return;
    }
    if (idleMs >= threshold) {
      this.activity = 'rest';
      this.lastBehavior = 'rest';
      this.energy = clamp(this.energy + 5, 0, MAX_ENERGY);
      this.emit({
        tag: 'rest',
        action: 'rest',
        bubble: night ? '夜深啦，我先眯一会儿…' : '我先趴一会儿，有事叫我～',
      });
      return;
    }
    if (idleMs >= MINUTE) this.energy = clamp(this.energy - 1, 0, MAX_ENERGY);
  }

  status(): LifeStatus {
    return {
      activity: this.activity,
      mood: this.mood(),
      energy: Math.round(this.energy),
      familiarity: Math.round(this.familiarity),
      interactions: this.interactions,
      night: this.isNight(),
      paused: this.paused,
      lastBehavior: this.lastBehavior,
    };
  }

  snapshot(): { familiarity: number; interactions: number } {
    return { familiarity: Math.round(this.familiarity), interactions: this.interactions };
  }

  private currentTime(): number {
    return this.now() + this.offsetMs;
  }

  private isNight(): boolean {
    const hour = this.hour();
    return hour >= 22 || hour < 6;
  }

  private mood(): LifeMood {
    if (this.isNight() || this.energy < 30) return 'tired';
    if (this.activity === 'rest') return 'tired';
    if (this.activity === 'look' || this.activity === 'greet') return 'curious';
    if (this.familiarity >= 50 && this.energy >= 50) return 'happy';
    return 'calm';
  }

  private emit(behavior: LifeBehavior): void {
    this.onBehavior(behavior);
  }
}
