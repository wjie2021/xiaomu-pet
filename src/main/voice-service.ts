/**
 * 语音服务（W-17 / W-18）：按住说话的转写入口 + 回复的分句播报队列。
 *
 * 边界（PRD §4.2 / ADR-0008）：
 * - 原始音频只在这一次调用里存在：不落盘、不进日志、不进入上下文；
 * - 转写文本才进入对话；空录音不触发任何请求；
 * - 播报按句合成、逐句播放，停止/抢话/静音/暂停都会清空队列并释放音频；
 * - 合成失败降级为字幕（气泡里已有完整文本）。
 */
import type { AudioClip, SpeechToText, TextToSpeech } from '../core/adapters/speech.ts';
import { MIN_AUDIO_BYTES, SpeechError, splitSentences } from '../core/adapters/speech.ts';
import type { Logger } from '../core/safety/log.ts';
import { nullLogger } from '../core/safety/log.ts';
import { PROTOCOL_VERSION, type XmCommand } from '../shared/protocol.ts';
import type { VoiceStatus } from '../shared/voice.ts';
import type { PetService } from './pet-service.ts';
import type { ConversationService } from './conversation-service.ts';

export interface VoiceServiceOptions {
  pet: PetService;
  conversation: ConversationService;
  stt: SpeechToText;
  tts: TextToSpeech;
  logger?: Logger;
  muted: () => boolean;
  paused: () => boolean;
  onStatusChanged?: () => void;
  /** 单句播放的最长等待：渲染进程没回报时强制推进，避免卡死。 */
  sentenceWaitMs?: number;
  transcribeTimeoutMs?: number;
  /** 分句播报的最大句数（CHAR-01 按表达风格调整长度）。 */
  maxSentences?: () => number;
  /** 语音说「帮我看看…」时打开截图预览（AUD-01 语音触发看屏幕）；不自动发送。 */
  onScreenIntent?: () => { ok: boolean; error?: string };
  /** 测试替身：直接给出转写文本（模拟服务下用于冒烟）。 */
  transcriptOverride?: () => string | null;
}

/** 语音意图：看屏幕（只打开预览，等待用户确认来源与裁剪）。 */
export const SCREEN_INTENT_PATTERN =
  /(帮我)?(看看|看一下|看下|看屏幕|看一眼|这个页面|这个界面|屏幕上|这是什么页面|长什么样)/;

export type VoiceCancelReason = 'user' | 'pause' | 'mute' | 'new-turn' | 'shutdown' | 'lock';

interface CurrentSentence {
  audioRef: string;
  sentence: string;
}

export interface TranscriptResult {
  ok: boolean;
  reason?: string;
  message?: string;
  text?: string;
  /** 识别为「看屏幕」意图：已打开预览，不自动发送。 */
  screenRequest?: boolean;
}

export class VoiceService {
  private readonly pet: PetService;
  private readonly conversation: ConversationService;
  private stt: SpeechToText;
  private tts: TextToSpeech;
  private readonly logger: Logger;
  private readonly muted: () => boolean;
  private readonly paused: () => boolean;
  private readonly onStatusChanged: () => void;
  private readonly sentenceWaitMs: number;
  private readonly transcribeTimeoutMs: number;
  private readonly maxSentences: () => number;
  private readonly onScreenIntent: (() => { ok: boolean; error?: string }) | null;
  private readonly transcriptOverride: (() => string | null) | null;

  private queue: string[] = [];
  private current: CurrentSentence | null = null;
  private audioStore = new Map<string, { dataUrl: string; mime: string }>();
  private waitTimer: NodeJS.Timeout | null = null;
  private synthAbort: AbortController | null = null;
  private counter = 0;
  private transcribed = 0;
  private synthesized = 0;
  private lastError: string | null = null;
  /** 每次取消递增，异步合成返回后据此丢弃结果。 */
  private generation = 0;

  constructor(options: VoiceServiceOptions) {
    this.pet = options.pet;
    this.conversation = options.conversation;
    this.stt = options.stt;
    this.tts = options.tts;
    this.logger = options.logger ?? nullLogger;
    this.muted = options.muted;
    this.paused = options.paused;
    this.onStatusChanged = options.onStatusChanged ?? (() => undefined);
    this.sentenceWaitMs = options.sentenceWaitMs ?? 4_000;
    this.transcribeTimeoutMs = options.transcribeTimeoutMs ?? 10_000;
    this.maxSentences = options.maxSentences ?? (() => 6);
    this.onScreenIntent = options.onScreenIntent ?? null;
    this.transcriptOverride = options.transcriptOverride ?? null;
  }

  // ------------------------------------------------------------------ 转写

  /** 把一段录音转写成文字并提交为一轮问题。 */
  async handleClip(clip: AudioClip): Promise<TranscriptResult> {
    if (this.paused()) {
      return { ok: false, reason: 'paused', message: '已暂停，恢复后才能说话' };
    }
    if (clip.data.byteLength < MIN_AUDIO_BYTES) {
      this.logger.info('voice.empty_clip', { bytes: clip.data.byteLength });
      return { ok: false, reason: 'empty', message: '没有录到声音，可以改用文字输入' };
    }

    this.cancelSpeaking('new-turn'); // 抢话：先停旧播报再采集/转写
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.transcribeTimeoutMs);
    try {
      const override = this.transcriptOverride?.() ?? null;
      const result = override
        ? { text: override, usage: {} }
        : await this.stt.transcribe(clip, { signal: controller.signal });
      const text = result.text.trim();
      if (!text) return { ok: false, reason: 'no_speech', message: '没有识别到文字' };
      this.transcribed += 1;
      // 只记录长度，不记录转写文本（治理 P3）。
      this.logger.info('voice.transcribed', { chars: text.length, modelId: this.stt.id });
      // AUD-01：语音说「帮我看看…」→ 打开截图预览并等待确认，不自动发送。
      if (SCREEN_INTENT_PATTERN.test(text)) {
        const opened = this.onScreenIntent?.() ?? { ok: false, error: '看屏幕暂不可用' };
        this.lastError = opened.ok ? null : opened.error ?? null;
        this.logger.info('voice.screen_intent', { opened: opened.ok });
        this.onStatusChanged();
        return {
          ok: true,
          text,
          screenRequest: true,
          ...(opened.ok ? {} : { message: opened.error ?? '看屏幕暂不可用' }),
        };
      }
      const sent = this.conversation.send(text);
      this.lastError = null;
      this.onStatusChanged();
      if (!sent.ok) return { ok: false, reason: sent.reason ?? 'send_failed', message: '暂时无法发送' };
      return { ok: true, text };
    } catch (error) {
      const code = error instanceof SpeechError ? error.code : 'unknown';
      const message = speechMessage(error, code);
      this.lastError = message;
      this.logger.warn('voice.transcribe_failed', { errorCode: code, retryable: error instanceof SpeechError ? error.retryable : true });
      this.onStatusChanged();
      return { ok: false, reason: code, message };
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------------ 播报

  /** 一轮回答完成后调用：分句播报；静音/暂停时只留字幕。 */
  speakReply(text: string): void {
    if (this.muted() || this.paused()) return;
    const sentences = splitSentences(text, Math.max(1, this.maxSentences()));
    if (sentences.length === 0) return;
    this.cancelSpeaking('new-turn');
    this.queue = sentences;
    this.logger.info('voice.speak_start', { count: sentences.length });
    void this.playNext(this.generation);
    this.onStatusChanged();
  }

  /** 渲染进程回报一句播完。 */
  onSpeechEnded(audioRef: string): void {
    if (!this.current || this.current.audioRef !== audioRef) return;
    this.clearWait();
    this.current = null;
    this.playNext(this.generation);
  }

  /** 播报音频（只在内存里；渲染进程按 audioRef 取用）。 */
  getAudio(audioRef: string): { dataUrl: string; mime: string } | null {
    return this.audioStore.get(audioRef) ?? null;
  }

  stopSpeaking(reason: VoiceCancelReason = 'user'): void {
    const wasSpeaking = this.current !== null || this.queue.length > 0;
    this.cancelSpeaking(reason);
    if (wasSpeaking) this.logger.info('voice.stopped', { reason });
    this.onStatusChanged();
  }

  status(): VoiceStatus {
    return {
      speaking: this.current !== null,
      queued: this.queue.length,
      lastError: this.lastError,
      transcribed: this.transcribed,
      synthesized: this.synthesized,
      sttId: this.stt.id,
      ttsId: this.tts.id,
      isMock: this.stt.id.startsWith('mock') || this.tts.id.startsWith('mock'),
    };
  }

  /** 冒烟/配置用：替换适配器（真实服务接入点）。 */
  configure(adapters: { stt?: SpeechToText; tts?: TextToSpeech }): void {
    if (adapters.stt) this.stt = adapters.stt;
    if (adapters.tts) this.tts = adapters.tts;
    this.onStatusChanged();
  }

  clearError(): void {
    this.lastError = null;
    this.onStatusChanged();
  }

  // ------------------------------------------------------------------ 内部

  private async playNext(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    const sentence = this.queue.shift();
    if (!sentence) {
      this.current = null;
      this.onStatusChanged();
      return;
    }
    const abort = new AbortController();
    this.synthAbort = abort;
    try {
      const synthesized = await this.tts.synthesize(sentence, { signal: abort.signal });
      if (generation !== this.generation || abort.signal.aborted) return;
      const audioRef = `voice-${++this.counter}`;
      this.audioStore.set(audioRef, {
        dataUrl: `data:${synthesized.mime};base64,${Buffer.from(synthesized.audio).toString('base64')}`,
        mime: synthesized.mime,
      });
      this.current = { audioRef, sentence };
      this.synthesized += 1;
      this.logger.info('voice.speak_sentence', {
        durationMs: synthesized.durationMs,
        chars: sentence.length,
        modelId: this.tts.id,
      });
      this.dispatch('speak', { audioRef, sentence });
      this.startWait(audioRef);
      this.onStatusChanged();
    } catch (error) {
      if (generation !== this.generation) return;
      const code = error instanceof SpeechError ? error.code : 'unknown';
      this.lastError = speechMessage(error, code);
      // 合成失败：不再继续播报，但字幕已完整显示（降级路径）。
      this.queue = [];
      this.current = null;
      this.logger.warn('voice.tts_failed', { errorCode: code });
      this.onStatusChanged();
    } finally {
      if (this.synthAbort === abort) this.synthAbort = null;
    }
  }

  private startWait(audioRef: string): void {
    this.clearWait();
    this.waitTimer = setTimeout(() => {
      // 渲染进程没有回报（例如没有音频设备）：强制推进，避免整条队列卡住。
      if (this.current?.audioRef === audioRef) {
        this.logger.warn('voice.ack_timeout', {});
        this.current = null;
        this.playNext(this.generation);
      }
    }, this.sentenceWaitMs);
  }

  private clearWait(): void {
    if (this.waitTimer) {
      clearTimeout(this.waitTimer);
      this.waitTimer = null;
    }
  }

  private cancelSpeaking(reason: VoiceCancelReason): void {
    this.generation += 1;
    this.queue = [];
    this.clearWait();
    this.synthAbort?.abort();
    this.synthAbort = null;
    const hadAudio = this.current !== null;
    this.current = null;
    this.audioStore.clear();
    if (hadAudio) {
      this.dispatch('stop', { reason: reason === 'pause' ? 'pause' : reason === 'shutdown' ? 'shutdown' : 'turn-cancelled' });
    }
  }

  private dispatch(type: 'speak' | 'stop', payload: Record<string, unknown>): void {
    const command = {
      version: PROTOCOL_VERSION,
      commandId: `voice-${++this.counter}`,
      turnId: 'voice',
      type,
      payload,
    } as unknown as XmCommand;
    this.pet.dispatch(command);
  }
}

function speechMessage(error: unknown, code: string): string {
  if (error instanceof SpeechError) {
    switch (code) {
      case 'auth':
        return '语音服务鉴权失败，请检查密钥';
      case 'rate_limit':
        return '语音服务限流，请稍后再试';
      case 'network':
        return '网络不可用，语音暂时不可用';
      case 'timeout':
        return '语音服务超时，请重试';
      case 'empty_audio':
        return '没有识别到语音内容';
      default:
        return error.message;
    }
  }
  return `语音处理失败：${(error as Error).message}`;
}
