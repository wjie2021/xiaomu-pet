import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, redactValue, sanitizeString, type LogRecord } from '../src/core/safety/log.ts';

function capture(): { records: LogRecord[]; logger: ReturnType<typeof createLogger> } {
  const records: LogRecord[] = [];
  const logger = createLogger({
    sink: { write: (record) => records.push(record) },
    now: () => new Date('2026-12-14T04:00:00.000Z'),
  });
  return { records, logger };
}

test('正文、密钥等敏感字段被替换', () => {
  const redacted = redactValue({
    message: '用户的原话',
    prompt: '系统提示',
    apiKey: 'sk-123',
    authorization: 'Bearer sk-123',
    image: { dataUrl: 'data:image/png;base64,AAA' },
    audioRef: 'audio-1',
  }) as Record<string, unknown>;
  assert.equal(redacted.message, '[redacted]');
  assert.equal(redacted.prompt, '[redacted]');
  assert.equal(redacted.apiKey, '[redacted]');
  assert.equal(redacted.authorization, '[redacted]');
  assert.equal(redacted.image, '[redacted]');
  assert.equal(redacted.audioRef, '[redacted]');
});

test('白名单里的数值统计保留（用量不能因为名字含 token 被吞掉）', () => {
  const redacted = redactValue({
    inputTokens: 12,
    outputTokens: 34,
    totalTokens: 46,
    unknownUsage: 1,
    durationMs: 321,
    errorCode: 'timeout',
  }) as Record<string, unknown>;
  assert.equal(redacted.inputTokens, 12);
  assert.equal(redacted.outputTokens, 34);
  assert.equal(redacted.totalTokens, 46);
  assert.equal(redacted.unknownUsage, 1);
  assert.equal(redacted.durationMs, 321);
  assert.equal(redacted.errorCode, 'timeout');
});

test('字符串去掉绝对路径并截断', () => {
  const windowsPath = sanitizeString('failed to open C:\\Users\\alice\\AppData\\secret.txt');
  assert.equal(windowsPath.includes('C:\\'), false);
  assert.match(windowsPath, /<path>/);

  const unixPath = sanitizeString('open /home/alice/.config/token');
  assert.equal(unixPath.includes('/home/alice'), false);

  const long = sanitizeString('x'.repeat(500));
  assert.equal(long.length <= 121, true);
});

test('嵌套对象限制深度与数组长度', () => {
  const deep = { a: { b: { c: { d: 'too-deep-content' } } } };
  const redacted = redactValue(deep) as Record<string, unknown>;
  assert.equal(JSON.stringify(redacted).includes('too-deep-content'), false);

  const array = redactValue(Array.from({ length: 50 }, (_, index) => index)) as unknown[];
  assert.equal(array.length, 10);
});

test('Error 只保留类型名，不保留可能含正文的消息', () => {
  const redacted = redactValue(new Error('请求失败：{"error":"your key sk-123"}')) as Record<string, unknown>;
  assert.deepEqual(redacted, { name: 'Error' });
  assert.equal(JSON.stringify(redacted).includes('sk-123'), false);
});

test('日志记录包含时间、级别与事件名，字段已脱敏', () => {
  const { records, logger } = capture();
  logger.info('model.call', {
    modelId: 'openai-compatible:demo',
    durationMs: 1234,
    message: '不应该出现的正文',
    apiKey: 'sk-123',
  });
  assert.equal(records.length, 1);
  const record = records[0]!;
  assert.equal(record.ts, '2026-12-14T04:00:00.000Z');
  assert.equal(record.level, 'info');
  assert.equal(record.event, 'model.call');
  assert.equal(record.fields?.modelId, 'openai-compatible:demo');
  assert.equal(record.fields?.durationMs, 1234);
  assert.equal(JSON.stringify(record).includes('不应该出现的正文'), false);
  assert.equal(JSON.stringify(record).includes('sk-123'), false);
});

test('没有字段时不写 fields', () => {
  const { records, logger } = capture();
  logger.warn('pause');
  assert.equal(records[0]?.fields, undefined);
});
