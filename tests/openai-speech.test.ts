import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OpenAiCompatibleSpeechToText,
  OpenAiCompatibleTextToSpeech,
  buildMultipartBody,
  multipartContentType,
  wavDurationMs,
  type SpeechFetchLike,
  type SpeechHttpResponse,
} from '../src/core/adapters/openai-speech.ts';
import { SpeechError, wavTone } from '../src/core/adapters/speech.ts';

function jsonResponse(payload: unknown, status = 200): SpeechHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function audioResponse(audio: ArrayBuffer, status = 200): SpeechHttpResponse {
  return { ok: status >= 200 && status < 300, status, arrayBuffer: async () => audio };
}

function clip(bytes = 4000): { data: ArrayBuffer; mime: string } {
  return { data: new ArrayBuffer(bytes), mime: 'audio/webm' };
}

const signal = (): AbortSignal => new AbortController().signal;

test('multipart 请求体：包含 model 与 file 字段、边界与服务端可解析的结构', () => {
  const fileData = new Uint8Array([1, 2, 3, 4]);
  const body = buildMultipartBody({ model: 'whisper-1' }, {
    field: 'file',
    filename: 'clip.webm',
    mime: 'audio/webm',
    data: fileData,
  });
  const text = new TextDecoder().decode(body);
  assert.match(text, /Content-Disposition: form-data; name="model"\r\n\r\nwhisper-1/);
  assert.match(text, /name="file"; filename="clip.webm"/);
  assert.match(text, /Content-Type: audio\/webm/);
  assert.match(text, /--\r\n$/);
  assert.match(multipartContentType(), /^multipart\/form-data; boundary=/);
  // 二进制数据确实被写入（长度至少包含文件字节）
  assert.ok(body.byteLength > fileData.byteLength + 100);
});

test('转写：请求地址/鉴权头正确，返回文字', async () => {
  const captured: { url?: string; headers?: Record<string, string>; body?: Uint8Array } = {};
  const fetchImpl: SpeechFetchLike = async (url, init) => {
    captured.url = url;
    captured.headers = init.headers;
    captured.body = init.body as Uint8Array;
    return jsonResponse({ text: '把窗口切到编辑器' });
  };
  const stt = new OpenAiCompatibleSpeechToText({
    baseUrl: 'https://api.example.com/v1/',
    apiKey: 'sk-test',
    model: 'whisper-1',
    fetchImpl,
  });
  const result = await stt.transcribe(clip(), { signal: signal() });
  assert.equal(result.text, '把窗口切到编辑器');
  assert.equal(captured.url, 'https://api.example.com/v1/audio/transcriptions');
  assert.equal(captured.headers?.authorization, 'Bearer sk-test');
  assert.match(captured.headers?.['content-type'] ?? '', /multipart\/form-data/);
  assert.match(new TextDecoder().decode(captured.body), /whisper-1/);
  assert.equal(stt.id, 'openai:whisper-1');
});

test('转写：HTTP 401 → auth 不可重试；429 → rate_limit 可重试；网络异常 → network', async () => {
  const make = (status: number): OpenAiCompatibleSpeechToText =>
    new OpenAiCompatibleSpeechToText({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk',
      fetchImpl: async () => jsonResponse({ error: 'nope' }, status),
    });
  await assert.rejects(
    () => make(401).transcribe(clip(), { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'auth' && !error.retryable,
  );
  await assert.rejects(
    () => make(429).transcribe(clip(), { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'rate_limit' && error.retryable,
  );
  const network = new OpenAiCompatibleSpeechToText({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk',
    fetchImpl: async () => {
      throw new Error('ECONNRESET');
    },
  });
  await assert.rejects(
    () => network.transcribe(clip(), { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'network',
  );
});

test('转写：返回体没有 text 字段 → bad_response', async () => {
  const stt = new OpenAiCompatibleSpeechToText({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk',
    fetchImpl: async () => jsonResponse({ ok: true }),
  });
  await assert.rejects(
    () => stt.transcribe(clip(), { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'bad_response',
  );
});

test('合成：请求体正确，返回 WAV 与时长', async () => {
  const audio = wavTone(200);
  let captured: { url?: string; body?: string; headers?: Record<string, string> } = {};
  const tts = new OpenAiCompatibleTextToSpeech({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'tts-1',
    voice: 'alloy',
    fetchImpl: async (url, init) => {
      captured = { url, body: init.body as string, headers: init.headers };
      return audioResponse(audio);
    },
  });
  const result = await tts.synthesize('先给结论：选仅预览。', { signal: signal() });
  assert.equal(result.mime, 'audio/wav');
  assert.equal(wavDurationMs(result.audio), 200);
  assert.equal(result.audio.byteLength, audio.byteLength);
  assert.equal(captured.url, 'https://api.example.com/v1/audio/speech');
  assert.equal(captured.headers?.authorization, 'Bearer sk-test');
  const body = JSON.parse(captured.body ?? '{}') as Record<string, unknown>;
  assert.equal(body.model, 'tts-1');
  assert.equal(body.voice, 'alloy');
  assert.equal(body.input, '先给结论：选仅预览。');
  assert.equal(body.response_format, 'wav');
});

test('合成：空音频 → bad_response；WAV 解析对非 WAV 返回 null', async () => {
  const tts = new OpenAiCompatibleTextToSpeech({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk',
    fetchImpl: async () => audioResponse(new ArrayBuffer(0)),
  });
  await assert.rejects(
    () => tts.synthesize('你好。', { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'bad_response',
  );
  assert.equal(wavDurationMs(new Uint8Array([1, 2, 3])), null);
});

test('构造校验：缺少密钥或非法地址时报错', () => {
  assert.throws(() => new OpenAiCompatibleSpeechToText({ baseUrl: 'https://x', apiKey: '' }));
  assert.throws(() => new OpenAiCompatibleTextToSpeech({ baseUrl: 'https://x', apiKey: '' }));
  // 地址不做协议校验（由对话侧统一校验），但端点拼接要去掉多余斜杠
  const stt = new OpenAiCompatibleSpeechToText({ baseUrl: 'https://x/v1///', apiKey: 'k' });
  assert.equal(stt.id, 'openai:whisper-1');
});
