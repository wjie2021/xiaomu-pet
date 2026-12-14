/**
 * OpenAI 兼容的语音适配器（W-18 真实服务接入）。
 *
 * - 转写：`POST {baseUrl}/audio/transcriptions`，multipart/form-data（file + model）；
 * - 合成：`POST {baseUrl}/audio/speech`，返回音频字节（默认 wav）；
 * - 密钥由主进程注入，日志与界面都不接触音频内容与密钥。
 */
import type { AudioClip, SpeechToText, SynthesizedSpeech, TextToSpeech, Transcription } from './speech.ts';
import { SpeechError } from './speech.ts';

export interface SpeechHttpResponse {
  ok: boolean;
  status: number;
  json?(): Promise<unknown>;
  arrayBuffer?(): Promise<ArrayBuffer>;
  text?(): Promise<string>;
}

export type SpeechFetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string | Uint8Array; signal: AbortSignal },
) => Promise<SpeechHttpResponse>;

const BOUNDARY = '----xiaomu-speech-boundary';

/** 构造 multipart/form-data 请求体（纯函数，便于测试）。 */
export function buildMultipartBody(
  fields: Record<string, string>,
  file: { field: string; filename: string; mime: string; data: Uint8Array },
): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const pushText = (text: string): void => {
    parts.push(encoder.encode(text));
  };
  for (const [name, value] of Object.entries(fields)) {
    pushText(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  }
  pushText(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\n` +
      `Content-Type: ${file.mime}\r\n\r\n`,
  );
  parts.push(file.data);
  pushText(`\r\n--${BOUNDARY}--\r\n`);
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return body;
}

export function multipartContentType(): string {
  return `multipart/form-data; boundary=${BOUNDARY}`;
}

export interface OpenAiSpeechToTextOptions {
  baseUrl: string;
  apiKey: string;
  model?: string;
  language?: string;
  fetchImpl?: SpeechFetchLike;
}

export class OpenAiCompatibleSpeechToText implements SpeechToText {
  readonly id: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly language?: string;
  private readonly fetchImpl: SpeechFetchLike;

  constructor(options: OpenAiSpeechToTextOptions) {
    this.endpoint = endpointFor(options.baseUrl, 'audio/transcriptions');
    if (!options.apiKey) throw new Error('缺少语音服务密钥');
    this.apiKey = options.apiKey;
    this.model = options.model ?? 'whisper-1';
    this.language = options.language;
    this.fetchImpl = options.fetchImpl ?? defaultFetch();
    this.id = `openai:${this.model}`;
  }

  async transcribe(clip: AudioClip, { signal }: { signal: AbortSignal }): Promise<Transcription> {
    const filename = clip.mime.includes('wav') ? 'clip.wav' : clip.mime.includes('mp3') ? 'clip.mp3' : 'clip.webm';
    const fields: Record<string, string> = { model: this.model, response_format: 'json' };
    if (this.language) fields.language = this.language;
    const body = buildMultipartBody(fields, {
      field: 'file',
      filename,
      mime: clip.mime || 'audio/webm',
      data: new Uint8Array(clip.data),
    });

    let response: SpeechHttpResponse;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': multipartContentType() },
        body,
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new SpeechError('aborted', '转写已取消', false);
      throw new SpeechError('network', `语音服务请求失败：${(error as Error).message}`);
    }

    if (!response.ok) throw httpError(response.status);
    let payload: unknown;
    try {
      payload = (await response.json?.()) ?? null;
    } catch {
      throw new SpeechError('bad_response', '语音服务返回了无法解析的结果', false);
    }
    const text = (payload as { text?: unknown } | null)?.text;
    if (typeof text !== 'string') throw new SpeechError('bad_response', '语音服务没有返回文字', false);
    return { text };
  }
}

export interface OpenAiTextToSpeechOptions {
  baseUrl: string;
  apiKey: string;
  model?: string;
  voice?: string;
  fetchImpl?: SpeechFetchLike;
}

export class OpenAiCompatibleTextToSpeech implements TextToSpeech {
  readonly id: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly voice: string;
  private readonly fetchImpl: SpeechFetchLike;

  constructor(options: OpenAiTextToSpeechOptions) {
    this.endpoint = endpointFor(options.baseUrl, 'audio/speech');
    if (!options.apiKey) throw new Error('缺少语音服务密钥');
    this.apiKey = options.apiKey;
    this.model = options.model ?? 'tts-1';
    this.voice = options.voice ?? 'alloy';
    this.fetchImpl = options.fetchImpl ?? defaultFetch();
    this.id = `openai:${this.model}`;
  }

  async synthesize(text: string, { signal }: { signal: AbortSignal }): Promise<SynthesizedSpeech> {
    let response: SpeechHttpResponse;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          voice: this.voice,
          input: text,
          response_format: 'wav',
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new SpeechError('aborted', '合成已取消', false);
      throw new SpeechError('network', `语音服务请求失败：${(error as Error).message}`);
    }

    if (!response.ok) throw httpError(response.status);
    if (!response.arrayBuffer) throw new SpeechError('bad_response', '语音服务没有返回音频', false);
    let audio: ArrayBuffer;
    try {
      audio = await response.arrayBuffer();
    } catch {
      throw new SpeechError('bad_response', '无法读取语音服务返回的音频', false);
    }
    if (audio.byteLength === 0) throw new SpeechError('bad_response', '语音服务返回了空音频', false);
    const durationMs = wavDurationMs(audio) ?? Math.round((audio.byteLength / 32_000) * 1000);
    return { audio, mime: 'audio/wav', durationMs };
  }
}

/** 解析 WAV 时长；不是合法 WAV 时返回 null。 */
export function wavDurationMs(input: ArrayBuffer | Uint8Array): number | null {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 44) return null;
  const ascii = (offset: number, length: number): string =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = ascii(offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'fmt ' && offset + 8 + 16 <= bytes.byteLength) {
      byteRate = view.getUint32(offset + 16, true);
    } else if (chunkId === 'data') {
      if (!byteRate) return null;
      return Math.round((chunkSize / byteRate) * 1000);
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return null;
}

function endpointFor(baseUrl: string, path: string): string {
  const normalized = baseUrl.replace(/\/+$/, '');
  if (normalized.endsWith(`/${path}`)) return normalized;
  return `${normalized}/${path}`;
}

function httpError(status: number): SpeechError {
  if (status === 401 || status === 403) return new SpeechError('auth', `语音服务鉴权失败（HTTP ${status}）`, false);
  if (status === 429) return new SpeechError('rate_limit', '语音服务限流（HTTP 429）', true);
  if (status >= 500) return new SpeechError('server', `语音服务错误（HTTP ${status}）`, true);
  return new SpeechError('bad_response', `语音服务返回异常（HTTP ${status}）`, false);
}

function defaultFetch(): SpeechFetchLike {
  return (url, init) => fetch(url, init as RequestInit) as unknown as Promise<SpeechHttpResponse>;
}
