/**
 * 诊断日志（W-10 / 治理 P3）。
 *
 * 规则（PRD §6.2 / A12）：
 * - 只记录耗时、错误类型、模型标识、用量、事件名与白名单字段；
 * - 正文、媒体、凭据、绝对路径一律不落盘（脱敏后再写）；
 * - 纯逻辑：不读写文件，由宿主注入 sink（便于测试与替换）。
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogRecord {
  ts: string;
  level: LogLevel;
  event: string;
  fields?: Record<string, unknown>;
}

export interface LogSink {
  write(record: LogRecord): void;
}

/** 明确允许保留的字段：数值统计与标识，不含用户内容。 */
const ALLOWED_KEYS = new Set([
  'turnId',
  'commandId',
  'modelId',
  'skinId',
  'durationMs',
  'status',
  'errorCode',
  'retryable',
  'reason',
  'count',
  'ok',
  'attempt',
  'width',
  'height',
  'bytes',
  'tokensIn',
  'tokensOut',
  'totalTokens',
  'inputTokens',
  'outputTokens',
  'unknownUsage',
  'permission',
  'sourceKind',
  'displayCount',
  'windowCount',
  'mode',
  'version',
  'stage',
  'kind',
  'withImage',
  'hasImage',
]);

const SENSITIVE_KEY = /(text|body|content|message|prompt|answer|reply|image|audio|clipboard|key|secret|password|authorization|cookie|credential)/i;
const MAX_STRING = 120;
const MAX_ARRAY = 10;
const MAX_DEPTH = 3;

/** 把任意值变成可安全落盘的诊断字段。 */
export function redactValue(value: unknown, key?: string, depth = 0): unknown {
  if (key && ALLOWED_KEYS.has(key) && (typeof value === 'number' || typeof value === 'boolean')) {
    return value;
  }
  if (key && SENSITIVE_KEY.test(key) && !ALLOWED_KEYS.has(key)) {
    return '[redacted]';
  }
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (value instanceof Error) {
    // 错误消息可能包含服务返回的正文，只保留类型名。
    return { name: value.name };
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return '[array]';
    return value.slice(0, MAX_ARRAY).map((item) => redactValue(item, undefined, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return '[object]';
    const out: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      out[childKey] = redactValue(childValue, childKey, depth + 1);
    }
    return out;
  }
  return '[unserializable]';
}

/** 字符串脱敏：去绝对路径、截断过长内容。 */
export function sanitizeString(value: string): string {
  const withoutPaths = value
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
    .replace(/\/(?:Users|home|tmp|var|private)\/[^\s"']+/g, '<path>');
  return withoutPaths.length > MAX_STRING ? `${withoutPaths.slice(0, MAX_STRING)}…` : withoutPaths;
}

export interface Logger {
  log(level: LogLevel, event: string, fields?: Record<string, unknown>): void;
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export function createLogger(options: { sink: LogSink; now?: () => Date }): Logger {
  const now = options.now ?? (() => new Date());
  const emit = (level: LogLevel, event: string, fields?: Record<string, unknown>): void => {
    const record: LogRecord = {
      ts: now().toISOString(),
      level,
      event: sanitizeString(event),
    };
    if (fields && Object.keys(fields).length > 0) {
      record.fields = redactValue(fields) as Record<string, unknown>;
    }
    options.sink.write(record);
  };
  return {
    log: emit,
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}

/** 空实现：测试或未装配日志时使用，避免各模块做判空。 */
export const nullLogger: Logger = {
  log: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
