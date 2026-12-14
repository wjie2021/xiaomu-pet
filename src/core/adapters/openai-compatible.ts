/**
 * OpenAI 兼容协议的流式模型适配器（ADR-0004）。
 *
 * 只发文字（V0.1）：`POST {baseUrl}/chat/completions`，`stream: true`，解析 SSE 增量。
 * 密钥由主进程注入，不进渲染进程、不进日志；此文件不发任何请求，除非上层调用 stream()。
 */
import type { ChatImage, ChatMessage } from './types.ts';
import {
  classifyHttpStatus,
  type ChatModel,
  type ChatStreamRequest,
  type ModelDelta,
  type ModelError,
  type ModelUsage,
} from './types.ts';

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  body:
    | AsyncIterable<Uint8Array>
    | { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; releaseLock?(): void } }
    | null;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<HttpResponseLike>;

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
  /** 用于测试注入；生产用单次请求的超时由对话编排的 AbortSignal 控制。 */
  streamOptions?: { includeUsage?: boolean };
}

export class OpenAiCompatibleModel implements ChatModel {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: FetchLike;
  private readonly includeUsage: boolean;

  constructor(options: OpenAiCompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(this.baseUrl)) {
      throw new Error('baseUrl 必须是 http(s) 地址');
    }
    if (!options.apiKey) throw new Error('缺少 API 密钥');
    if (!options.model) throw new Error('缺少模型 ID');
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.fetchImpl = options.fetchImpl ?? defaultFetch();
    this.includeUsage = options.streamOptions?.includeUsage ?? true;
    this.id = `openai-compatible:${options.model}`;
  }

  async *stream(request: ChatStreamRequest): AsyncIterable<ModelDelta> {
    let response: HttpResponseLike;
    try {
      response = await this.fetchImpl(`${this.endpoint()}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: buildWireMessages(request.messages, request.image),
          stream: true,
          ...(this.includeUsage ? { stream_options: { include_usage: true } } : {}),
        }),
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal.aborted) return;
      const message = (error as Error).message;
      yield { type: 'finish', reason: 'error', error: networkError(message) };
      return;
    }

    if (!response.ok) {
      const detail = await safeText(response);
      const error = classifyHttpStatus(response.status);
      yield {
        type: 'finish',
        reason: 'error',
        error: { ...error, message: `${error.message}：${truncate(detail)}` },
      };
      return;
    }

    if (!response.body) {
      yield { type: 'finish', reason: 'error', error: { code: 'bad_response', message: '响应没有内容流', retryable: true } };
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let finishReason: 'stop' | 'length' | null = null;

    for await (const chunk of bodyToChunks(response.body)) {
      buffer += decoder.decode(chunk, { stream: true });
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf('\n');
        if (!line) continue;
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          yield { type: 'finish', reason: finishReason ?? 'stop' };
          return;
        }
        const parsed = parseSsePayload(payload);
        if (parsed === 'invalid') {
          yield { type: 'finish', reason: 'error', error: { code: 'bad_response', message: '无法解析服务返回的数据块', retryable: false } };
          return;
        }
        if (parsed.text) yield { type: 'text', text: parsed.text };
        if (parsed.usage) yield { type: 'usage', usage: parsed.usage };
        if (parsed.finishReason) finishReason = parsed.finishReason;
      }
    }

    // 流结束但没有收到 [DONE]：按当前 finishReason 收尾，避免界面卡在「正在思考」。
    if (request.signal.aborted) return;
    yield { type: 'finish', reason: finishReason ?? 'stop' };
  }

  private endpoint(): string {
    return this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
  }
}

interface ParsedChunk {
  text?: string;
  usage?: ModelUsage;
  finishReason?: 'stop' | 'length';
}

type WireContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/**
 * 组装请求消息：只有最后一条 user 消息附图，把文字与图片拆成 content parts。
 * 历史消息永远只有文字——原图不会重传（VIS-03）。
 */
export function buildWireMessages(
  messages: ChatMessage[],
  image?: ChatImage,
): Array<{ role: string; content: string | WireContentPart[] }> {
  return messages.map((message, index) => {
    const isLast = index === messages.length - 1;
    if (image && isLast && message.role === 'user') {
      const parts: WireContentPart[] = [
        { type: 'text', text: message.content },
        { type: 'image_url', image_url: { url: image.dataUrl } },
      ];
      return { role: message.role, content: parts };
    }
    return { role: message.role, content: message.content };
  });
}

function parseSsePayload(payload: string): ParsedChunk | 'invalid' {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return 'invalid';
  }
  if (typeof json !== 'object' || json === null) return 'invalid';
  const record = json as Record<string, unknown>;

  const parsed: ParsedChunk = {};
  const choices = record.choices;
  if (Array.isArray(choices)) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const delta = first?.delta as Record<string, unknown> | undefined;
    if (typeof delta?.content === 'string' && delta.content.length > 0) parsed.text = delta.content;
    const reason = first?.finish_reason;
    if (reason === 'stop' || reason === 'length') parsed.finishReason = reason;
  }

  const usage = record.usage as Record<string, unknown> | undefined;
  if (usage) {
    const modelUsage: ModelUsage = {};
    if (typeof usage.prompt_tokens === 'number') modelUsage.inputTokens = usage.prompt_tokens;
    if (typeof usage.completion_tokens === 'number') modelUsage.outputTokens = usage.completion_tokens;
    if (typeof usage.total_tokens === 'number') modelUsage.totalTokens = usage.total_tokens;
    if (Object.keys(modelUsage).length > 0) parsed.usage = modelUsage;
  }
  return parsed;
}

async function* bodyToChunks(
  body: HttpResponseLike['body'] & {},
): AsyncIterable<Uint8Array> {
  if (Symbol.asyncIterator in body) {
    yield* body as AsyncIterable<Uint8Array>;
    return;
  }
  const reader = (body as { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; releaseLock?(): void } }).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) yield value;
    }
  } finally {
    reader.releaseLock?.();
  }
}

function networkError(message: string): ModelError {
  return { code: 'network', message: `网络请求失败：${message}`, retryable: true };
}

async function safeText(response: HttpResponseLike): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function truncate(text: string, max = 160): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact || '（无详情）';
}

function defaultFetch(): FetchLike {
  return (url, init) => fetch(url, init) as unknown as Promise<HttpResponseLike>;
}
