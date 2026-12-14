/**
 * 语音适配器接口与模拟实现（W-18）。
 *
 * 边界（PRD §4.2 / ADR-0008）：
 * - 录音只在按住说话期间存在；松手后转写，原始音频不落盘、不进日志；
 * - 转写文本才进入对话上下文；
 * - 播报音频由宿主分配 `audioRef`，只在本轮有效，停止即释放。
 */
export interface AudioClip {
  data: ArrayBuffer;
  mime: string;
  /** 采样时长（毫秒），未知时不填。 */
  durationMs?: number;
}

export interface Transcription {
  text: string;
  confidence?: number;
}

export type SpeechErrorCode =
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'auth'
  | 'server'
  | 'bad_audio'
  | 'bad_response'
  | 'empty_audio'
  | 'aborted'
  | 'unknown';

export class SpeechError extends Error {
  readonly code: SpeechErrorCode;
  readonly retryable: boolean;

  constructor(code: SpeechErrorCode, message: string, retryable = true) {
    super(message);
    this.name = 'SpeechError';
    this.code = code;
    this.retryable = retryable;
  }
}

/** 低于该字节数视为空录音：不触发转写与模型请求（AUD-01）。 */
export const MIN_AUDIO_BYTES = 1_500;

export interface SpeechToText {
  readonly id: string;
  transcribe(clip: AudioClip, options: { signal: AbortSignal }): Promise<Transcription>;
}

export interface SynthesizedSpeech {
  audio: ArrayBuffer;
  mime: string;
  durationMs: number;
}

export interface TextToSpeech {
  readonly id: string;
  synthesize(text: string, options: { signal: AbortSignal }): Promise<SynthesizedSpeech>;
}

/** 中文分句：按句末标点切分，过滤空白，最多保留 max 句。 */
export function splitSentences(text: string, max = 6): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const parts = normalized
    .split(/(?<=[。！？!?；;])/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.slice(0, max);
}

/**
 * 生成一段等幅 PCM16 单声道 WAV（模拟播报音）。
 * 纯函数：不依赖 DOM/Node，便于测试与在模拟服务里使用。
 */
export function wavTone(durationMs: number, frequency = 440, sampleRate = 16_000): ArrayBuffer {
  const samples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const dataBytes = samples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < samples; index += 1) {
    const t = index / sampleRate;
    const envelope = Math.min(1, t / 0.01, (durationMs / 1000 - t) / 0.02);
    const value = Math.round(6000 * Math.max(0, envelope) * Math.sin(2 * Math.PI * frequency * t));
    view.setInt16(44 + index * 2, value, true);
  }
  return buffer;
}

export interface MockSpeechToTextOptions {
  text?: string;
  failWith?: { code: SpeechErrorCode; message: string; retryable?: boolean };
  delayMs?: number;
  minBytes?: number;
}

export class MockSpeechToText implements SpeechToText {
  readonly id: string;
  private options: MockSpeechToTextOptions;
  private readonly defaultText = '（模拟转写）看看这个页面上应该选哪个导出选项？';

  constructor(options: MockSpeechToTextOptions = {}) {
    this.options = options;
    this.id = 'mock:stt';
  }

  setOptions(options: MockSpeechToTextOptions): void {
    this.options = options;
  }

  async transcribe(clip: AudioClip, { signal }: { signal: AbortSignal }): Promise<Transcription> {
    if (this.options.delayMs) await delay(this.options.delayMs, signal);
    if (signal.aborted) throw new SpeechError('aborted', '转写已取消', false);
    if (this.options.failWith) {
      throw new SpeechError(
        this.options.failWith.code,
        this.options.failWith.message,
        this.options.failWith.retryable ?? true,
      );
    }
    if (clip.data.byteLength < (this.options.minBytes ?? MIN_AUDIO_BYTES)) {
      throw new SpeechError('empty_audio', '没有识别到语音内容', false);
    }
    return { text: this.options.text ?? this.defaultText, confidence: 0.9 };
  }
}

export interface MockTextToSpeechOptions {
  failWith?: { code: SpeechErrorCode; message: string; retryable?: boolean };
  delayMs?: number;
  /** 每秒字符数换算出的模拟时长上限。 */
  maxDurationMs?: number;
}

export class MockTextToSpeech implements TextToSpeech {
  readonly id: string;
  private options: MockTextToSpeechOptions;

  constructor(options: MockTextToSpeechOptions = {}) {
    this.options = options;
    this.id = 'mock:tts';
  }

  setOptions(options: MockTextToSpeechOptions): void {
    this.options = options;
  }

  async synthesize(text: string, { signal }: { signal: AbortSignal }): Promise<SynthesizedSpeech> {
    if (this.options.delayMs) await delay(this.options.delayMs, signal);
    if (signal.aborted) throw new SpeechError('aborted', '播报合成已取消', false);
    if (this.options.failWith) {
      throw new SpeechError(
        this.options.failWith.code,
        this.options.failWith.message,
        this.options.failWith.retryable ?? true,
      );
    }
    const durationMs = Math.min(this.options.maxDurationMs ?? 1200, 220 * Math.max(1, Math.ceil(text.length / 12)));
    return { audio: wavTone(durationMs), mime: 'audio/wav', durationMs };
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new SpeechError('aborted', '已取消', false));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new SpeechError('aborted', '已取消', false));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
