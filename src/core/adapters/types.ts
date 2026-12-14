/**
 * 模型适配器接口（W-07）。
 *
 * 目标：模拟服务与真实服务同构（ADR-0002/0004），上层对话编排只认这里的类型，
 * 见 docs/protocol-v1.md 与 ADR-0004 的「外发边界」。
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/** 本轮附带的截图（仅内存，只对本轮有效；不写盘、不进入历史上下文）。 */
export interface ChatImage {
  dataUrl: string;
  mime: string;
  /** ISO 时间，用于在提示与界面里标注「截图时间」。 */
  capturedAt: string;
  /** 来源描述（显示器/窗口名称），仅用于提示与界面展示。 */
  sourceLabel?: string;
}

export interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export type ModelErrorCode =
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'auth'
  | 'server'
  | 'bad_response'
  | 'aborted'
  | 'unknown';

export interface ModelError {
  code: ModelErrorCode;
  message: string;
  retryable: boolean;
}

export type ModelDelta =
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: ModelUsage }
  | { type: 'finish'; reason: 'stop' | 'length' | 'error'; error?: ModelError };

export interface ChatStreamRequest {
  messages: ChatMessage[];
  signal: AbortSignal;
  /** 本轮截图；不提供时为纯文字请求。 */
  image?: ChatImage;
}

export interface ChatModel {
  /** 供 UI 展示的服务标识，不含密钥。 */
  readonly id: string;
  stream(request: ChatStreamRequest): AsyncIterable<ModelDelta>;
}

/** 错误是否值得让用户手动重试（不自动重发，避免重复计费）。 */
export function isRetryable(error: ModelError): boolean {
  return error.retryable;
}

export function mergeUsage(base: ModelUsage, next: ModelUsage): ModelUsage {
  const merged: ModelUsage = { ...base };
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens'] as const) {
    const value = next[key];
    if (value === undefined) continue;
    merged[key] = (merged[key] ?? 0) + value;
  }
  return merged;
}

export function classifyHttpStatus(status: number): ModelError {
  if (status === 401 || status === 403) {
    return { code: 'auth', message: `服务鉴权失败（HTTP ${status}），请检查密钥`, retryable: false };
  }
  if (status === 429) {
    return { code: 'rate_limit', message: '服务限流（HTTP 429），请稍后再试', retryable: true };
  }
  if (status >= 500) {
    return { code: 'server', message: `服务端错误（HTTP ${status}）`, retryable: true };
  }
  return { code: 'bad_response', message: `服务返回异常（HTTP ${status}）`, retryable: false };
}
