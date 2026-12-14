import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MockChatModel } from '../src/core/adapters/mock-model.ts';
import {
  OpenAiCompatibleModel,
  type FetchLike,
  type HttpResponseLike,
} from '../src/core/adapters/openai-compatible.ts';
import type { ChatModel, ChatStreamRequest, ModelDelta } from '../src/core/adapters/types.ts';

function request(): ChatStreamRequest {
  return {
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '你好' },
    ],
    signal: new AbortController().signal,
  };
}

function responseWith(chunks: string[], status = 200): HttpResponseLike {
  const encoder = new TextEncoder();
  return {
    ok: status >= 200 && status < 300,
    status,
    body: (async function* () {
      for (const chunk of chunks) yield encoder.encode(chunk);
    })(),
    text: async () => chunks.join(''),
  };
}

async function collect(model: ChatModel, req: ChatStreamRequest = request()): Promise<ModelDelta[]> {
  const deltas: ModelDelta[] = [];
  for await (const delta of model.stream(req)) deltas.push(delta);
  return deltas;
}

test('SSE 增量被正确拼接，并解析 finish_reason 与用量', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":2,"total_tokens":14}}\n\n',
    'data: [DONE]\n\n',
  ];
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    fetchImpl: async () => responseWith(sse),
  });
  const deltas = await collect(model);
  const text = deltas.filter((delta) => delta.type === 'text').map((delta) => (delta.type === 'text' ? delta.text : '')).join('');
  assert.equal(text, '你好');
  const usage = deltas.find((delta) => delta.type === 'usage');
  assert.ok(usage && usage.type === 'usage');
  if (usage?.type === 'usage') {
    assert.equal(usage.usage.inputTokens, 12);
    assert.equal(usage.usage.totalTokens, 14);
  }
  const finish = deltas.at(-1);
  assert.ok(finish && finish.type === 'finish' && finish.reason === 'stop');
});

test('数据块跨网络分片时仍能解析（真实流式场景）', async () => {
  const payload = 'data: {"choices":[{"delta":{"content":"分割"}}]}\n\ndata: [DONE]\n\n';
  const pieces = [payload.slice(0, 7), payload.slice(7, 19), payload.slice(19)];
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    fetchImpl: async () => responseWith(pieces),
  });
  const deltas = await collect(model);
  const text = deltas
    .filter((delta) => delta.type === 'text')
    .map((delta) => (delta.type === 'text' ? delta.text : ''))
    .join('');
  assert.equal(text, '分割');
});

test('HTTP 401 → auth 错误，不可重试', async () => {
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    fetchImpl: async () => responseWith(['{"error":"bad key"}'], 401),
  });
  const deltas = await collect(model);
  const finish = deltas.at(-1);
  assert.ok(finish && finish.type === 'finish' && finish.reason === 'error');
  if (finish?.type === 'finish' && finish.error) {
    assert.equal(finish.error.code, 'auth');
    assert.equal(finish.error.retryable, false);
  }
});

test('HTTP 429 → rate_limit，可重试；HTTP 500 → server，可重试', async () => {
  for (const [status, code] of [
    [429, 'rate_limit'],
    [500, 'server'],
  ] as const) {
    const model = new OpenAiCompatibleModel({
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-test',
      model: 'demo',
      fetchImpl: async () => responseWith(['busy'], status),
    });
    const finish = (await collect(model)).at(-1);
    if (finish?.type === 'finish' && finish.error) {
      assert.equal(finish.error.code, code);
      assert.equal(finish.error.retryable, true);
    } else {
      assert.fail('expected error finish');
    }
  }
});

test('网络异常 → network 错误，可重试', async () => {
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    fetchImpl: (async () => {
      throw new Error('ECONNRESET');
    }) as FetchLike,
  });
  const finish = (await collect(model)).at(-1);
  assert.ok(finish && finish.type === 'finish' && finish.error?.code === 'network');
});

test('请求构造：只带文字消息、包含模型与鉴权头、不含其他敏感字段', async () => {
  let captured: { url?: string; body?: string; headers?: Record<string, string> } = {};
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1/',
    apiKey: 'sk-secret',
    model: 'demo',
    fetchImpl: async (url, init) => {
      captured = { url, body: init.body, headers: init.headers };
      return responseWith(['data: [DONE]\n\n']);
    },
  });
  await collect(model);
  assert.equal(captured.url, 'https://example.com/v1/chat/completions');
  assert.equal(captured.headers?.authorization, 'Bearer sk-secret');
  const body = JSON.parse(captured.body ?? '{}') as Record<string, unknown>;
  assert.equal(body.model, 'demo');
  assert.equal(body.stream, true);
  const messages = body.messages as Array<{ role: string; content: string }>;
  assert.deepEqual(messages.map((message) => message.role), ['system', 'user']);
  assert.equal(JSON.stringify(body).includes('image'), false);
});

test('构造参数校验：非法 baseUrl / 缺密钥 / 缺模型', () => {
  assert.throws(() => new OpenAiCompatibleModel({ baseUrl: 'ftp://x', apiKey: 'k', model: 'm' }));
  assert.throws(() => new OpenAiCompatibleModel({ baseUrl: 'https://x', apiKey: '', model: 'm' }));
  assert.throws(() => new OpenAiCompatibleModel({ baseUrl: 'https://x', apiKey: 'k', model: '' }));
});

test('中止后不再产出、不抛错（AbortSignal 生效）', async () => {
  const controller = new AbortController();
  controller.abort();
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-test',
    model: 'demo',
    fetchImpl: async () => {
      controller.abort();
      return responseWith(['data: [DONE]\n\n']);
    },
  });
  const deltas: ModelDelta[] = [];
  for await (const delta of model.stream({ ...request(), signal: controller.signal })) deltas.push(delta);
  assert.equal(deltas.some((delta) => delta.type === 'text'), false);
});

test('带图请求：只有最后一条 user 消息拆成 text + image_url，历史仍为纯文本', async () => {
  let captured: Record<string, unknown> = {};
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-secret',
    model: 'vision-demo',
    fetchImpl: async (_url, init) => {
      captured = JSON.parse(init.body) as Record<string, unknown>;
      return responseWith(['data: [DONE]\n\n']);
    },
  });
  const image = {
    dataUrl: 'data:image/png;base64,AAAA',
    mime: 'image/png',
    capturedAt: '2026-12-14T04:20:00.000Z',
  };
  await collect(model, {
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '上一轮问题' },
      { role: 'assistant', content: '上一轮回答' },
      { role: 'user', content: '这张图里是什么？' },
    ],
    signal: new AbortController().signal,
    image,
  });

  const messages = captured.messages as Array<{ role: string; content: unknown }>;
  assert.equal(messages.length, 4);
  assert.equal(typeof messages[1]?.content, 'string', '历史消息保持纯文本');
  const last = messages[3] as { role: string; content: Array<{ type: string; text?: string; image_url?: { url: string } }> };
  assert.equal(last.role, 'user');
  assert.equal(last.content.length, 2);
  assert.equal(last.content[0]?.type, 'text');
  assert.equal(last.content[0]?.text, '这张图里是什么？');
  assert.equal(last.content[1]?.type, 'image_url');
  assert.equal(last.content[1]?.image_url?.url, image.dataUrl);
});

test('纯文字请求不产生 image_url 片段', async () => {
  let captured: Record<string, unknown> = {};
  const model = new OpenAiCompatibleModel({
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-secret',
    model: 'demo',
    fetchImpl: async (_url, init) => {
      captured = JSON.parse(init.body) as Record<string, unknown>;
      return responseWith(['data: [DONE]\n\n']);
    },
  });
  await collect(model);
  const messages = captured.messages as Array<{ content: unknown }>;
  assert.equal(messages.every((message) => typeof message.content === 'string'), true);
  assert.equal(JSON.stringify(captured).includes('image_url'), false);
});

test('模拟模型在带图时给出视觉演示回答，并遵守中止信号', async () => {
  const model = new MockChatModel({ reply: undefined, chunkSize: 20, chunkDelayMs: 0 });
  const deltas = await collect(model, {
    ...request(),
    image: { dataUrl: 'data:image/png;base64,AAAA', mime: 'image/png', capturedAt: '2026-12-14T04:20:00.000Z' },
  });
  const text = deltas
    .filter((delta) => delta.type === 'text')
    .map((delta) => (delta.type === 'text' ? delta.text : ''))
    .join('');
  assert.match(text, /模拟视觉输出/);
});

test('模拟模型：流式分块、用量与 finish', async () => {
  const model = new MockChatModel({
    reply: '先给结论：好。',
    chunkSize: 2,
    chunkDelayMs: 0,
    usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
  });
  const deltas = await collect(model);
  const text = deltas
    .filter((delta) => delta.type === 'text')
    .map((delta) => (delta.type === 'text' ? delta.text : ''))
    .join('');
  assert.equal(text, '先给结论：好。');
  assert.ok(deltas.some((delta) => delta.type === 'usage'));
  assert.deepEqual(deltas.at(-1), { type: 'finish', reason: 'stop' });
});

test('模拟模型：注入失败时只产出错误 finish', async () => {
  const model = new MockChatModel({
    failWith: { code: 'server', message: '模拟服务故障', retryable: true },
  });
  const deltas = await collect(model);
  assert.equal(deltas.length, 1);
  assert.deepEqual(deltas[0], {
    type: 'finish',
    reason: 'error',
    error: { code: 'server', message: '模拟服务故障', retryable: true },
  });
});
