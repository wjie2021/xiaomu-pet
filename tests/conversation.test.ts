import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConversationSession, type SessionEvent } from '../src/core/conversation/session.ts';
import { MockChatModel } from '../src/core/adapters/mock-model.ts';
import { ManualScheduler, ScriptedModel, tick } from './helpers/conversation.ts';

interface Harness {
  session: ConversationSession;
  scheduler: ManualScheduler;
  model: ScriptedModel;
  events: SessionEvent[];
  clock: { now: number; advance(ms: number): void };
}

function harness(options: { maxContextTurns?: number; maxContextChars?: number } = {}): Harness {
  const scheduler = new ManualScheduler();
  const model = new ScriptedModel();
  const events: SessionEvent[] = [];
  const clock = {
    now: 1_000_000,
    advance(ms: number) {
      this.now += ms;
      scheduler.advance(ms);
    },
  };
  let counter = 0;
  const session = new ConversationSession({
    model,
    onEvent: (event) => events.push(event),
    scheduler,
    now: () => clock.now,
    newId: () => `turn-${++counter}`,
    config: {
      ...(options.maxContextTurns !== undefined ? { maxContextTurns: options.maxContextTurns } : {}),
      ...(options.maxContextChars !== undefined ? { maxContextChars: options.maxContextChars } : {}),
    },
  });
  return { session, scheduler, model, events, clock };
}

async function finishTurn(h: Harness, userText: string, reply: string): Promise<void> {
  h.session.submit(userText);
  await tick();
  h.model.last.push({ type: 'text', text: reply });
  await tick();
  h.model.last.finish();
  await tick();
}

test('A03-0 正常一轮：流式文本 → 完成 → 上下文与用量更新', async () => {
  const h = harness();
  h.session.submit('该选哪个导出？');
  await tick();
  h.model.last.push({ type: 'text', text: '先给结论：' });
  h.model.last.push({ type: 'text', text: '选仅预览。' });
  h.model.last.push({ type: 'usage', usage: { inputTokens: 10, outputTokens: 6, totalTokens: 16 } });
  h.model.last.finish();
  await tick();
  await tick();

  const types = h.events.map((event) => event.type);
  assert.deepEqual(types, ['turnStarted', 'turnText', 'turnText', 'usage', 'turnFinished']);
  const finished = h.events.find((event) => event.type === 'turnFinished');
  assert.ok(finished && finished.type === 'turnFinished');
  if (finished?.type === 'turnFinished') {
    assert.equal(finished.text, '先给结论：选仅预览。');
    assert.equal(finished.modelId, 'test:scripted');
    assert.equal(finished.usage.totalTokens, 16);
  }
  const status = h.session.status();
  assert.equal(status.contextTurns, 1);
  assert.equal(status.active, false);
  assert.equal(status.lastError, null);
});

test('A03-1 停止后旧文本不再追加，迟到增量被丢弃', async () => {
  const h = harness();
  h.session.submit('写一段长回答');
  await tick();
  h.model.last.push({ type: 'text', text: '第一段' });
  await tick();
  h.session.stop();
  const eventCountAtStop = h.events.length;

  h.model.last.push({ type: 'text', text: '迟到内容' });
  h.model.last.push({ type: 'finish', reason: 'stop' });
  await tick();
  await tick();

  const stopped = h.events.find((event) => event.type === 'turnStopped');
  assert.ok(stopped && stopped.type === 'turnStopped' && stopped.reason === 'user');
  const late = h.events
    .slice(eventCountAtStop)
    .filter((event) => event.type === 'turnText' || event.type === 'turnFinished');
  assert.deepEqual(late, [], '停止之后不应再出现文本或完成事件');
  assert.equal(h.session.status().contextTurns, 0, '被停止的轮次不进入上下文');
});

test('A03-2 新问题取消旧轮：旧流与旧动作都被隔离', async () => {
  const h = harness();
  h.session.submit('第一个问题');
  await tick();
  const firstStream = h.model.last;
  firstStream.push({ type: 'text', text: '旧回答' });
  await tick();

  h.session.submit('第二个问题');
  await tick();
  const stopped = h.events.filter((event) => event.type === 'turnStopped');
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0]?.type === 'turnStopped' ? stopped[0].reason : '', 'new-turn');

  firstStream.push({ type: 'text', text: '旧回答的迟到段落' });
  await tick();
  const textsAfterSecond = h.events
    .filter((event) => event.type === 'turnText')
    .map((event) => (event.type === 'turnText' ? event.text : ''));
  assert.equal(textsAfterSecond.some((text) => text.includes('迟到')), false);

  h.model.last.push({ type: 'text', text: '新回答' });
  await tick();
  h.model.last.finish();
  await tick();
  const finished = h.events.filter((event) => event.type === 'turnFinished');
  assert.equal(finished.length, 1);
  assert.equal(finished[0]?.type === 'turnFinished' ? finished[0].text : '', '新回答');
});

test('A03-3 首段 15 秒超时：明确失败并允许手动重试', async () => {
  const h = harness();
  h.session.submit('慢服务问题');
  await tick();
  assert.equal(h.events.filter((event) => event.type === 'turnStarted').length, 1);

  h.clock.advance(15_000);
  const failed = h.events.find((event) => event.type === 'turnFailed');
  assert.ok(failed && failed.type === 'turnFailed');
  if (failed?.type === 'turnFailed') {
    assert.equal(failed.code, 'timeout');
    assert.equal(failed.retryable, true);
    assert.match(failed.message, /15 秒/);
  }
  assert.equal(h.session.status().active, false);

  const retry = h.session.retry();
  assert.equal(retry.ok, true);
  await tick();
  h.model.last.push({ type: 'text', text: '这次很快' });
  h.model.last.finish();
  await tick();
  assert.equal(h.events.filter((event) => event.type === 'turnStarted').length, 2);
  assert.equal(h.events.filter((event) => event.type === 'turnFinished').length, 1);
});

test('A03-4 失败不伪装成正常回答：只有 turnFailed，没有 turnFinished', async () => {
  const h = harness();
  h.session.submit('会失败的问题');
  await tick();
  h.model.last.push({
    type: 'finish',
    reason: 'error',
    error: { code: 'auth', message: '密钥无效', retryable: false },
  });
  await tick();

  assert.equal(h.events.some((event) => event.type === 'turnFinished'), false);
  const failed = h.events.find((event) => event.type === 'turnFailed');
  assert.ok(failed && failed.type === 'turnFailed' && failed.code === 'auth');
  assert.equal(h.session.status().contextTurns, 0);
  const status = h.session.status();
  assert.equal(status.lastError?.code, 'auth');
  assert.equal(status.canRetry, true);
});

test('SAFE-01 暂停：进行中的轮次立刻停止，暂停期间拒绝新问题', async () => {
  const h = harness();
  h.session.submit('正在回答的问题');
  await tick();
  h.model.last.push({ type: 'text', text: '答了一半' });
  await tick();

  h.session.pause();
  const stopped = h.events.find((event) => event.type === 'turnStopped');
  assert.ok(stopped && stopped.type === 'turnStopped' && stopped.reason === 'pause');

  h.model.last.push({ type: 'text', text: '暂停后的迟到内容' });
  await tick();
  assert.equal(
    h.events.filter((event) => event.type === 'turnText').some((event) => event.type === 'turnText' && event.text.includes('迟到')),
    false,
  );

  const rejected = h.session.submit('暂停时提问');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'paused');
  const pausedFailure = h.events.find((event) => event.type === 'turnFailed' && event.code === 'paused');
  assert.ok(pausedFailure);

  h.session.resume();
  assert.equal(h.session.submit('恢复后提问').ok, true);
});

test('A03-5 新会话清空短期上下文；空闲到期同样清空', async () => {
  const h = harness();
  await finishTurn(h, '问题一', '回答一');
  assert.equal(h.session.status().contextTurns, 1);

  h.session.newSession();
  const cleared = h.events.find((event) => event.type === 'contextCleared');
  assert.ok(cleared && cleared.type === 'contextCleared' && cleared.reason === 'new-session');
  assert.equal(h.session.status().contextTurns, 0);

  await finishTurn(h, '问题二', '回答二');
  assert.equal(h.session.status().contextTurns, 1);
  h.clock.now += 31 * 60 * 1000;
  assert.equal(h.session.expireIfIdle(), true);
  const expired = h.events.filter((event) => event.type === 'contextCleared');
  assert.equal(expired.at(-1)?.type === 'contextCleared' ? expired.at(-1)!.reason : '', 'idle-expiry');
  assert.equal(h.session.status().contextTurns, 0);
  assert.equal(h.session.expireIfIdle(), false, '已清空后不重复触发');
});

test('上下文预算：超过轮数上限时丢弃最早轮次并标注省略', async () => {
  const h = harness({ maxContextTurns: 2 });
  for (const index of [1, 2, 3]) {
    await finishTurn(h, `问题${index}`, `回答${index}`);
  }
  const status = h.session.status();
  assert.equal(status.contextTurns, 2);
  assert.equal(status.omittedTurns, 1);

  const messages = h.session.debugMessages('新问题');
  assert.equal(messages[0]?.role, 'system');
  assert.ok(messages.some((message) => message.role === 'system' && /已省略更早的/.test(message.content)));
  const summaryMessage = messages.find((message) => message.content.startsWith('（更早对话摘要：'));
  assert.ok(summaryMessage, '被裁掉的更早内容应进入摘要');
  assert.match(summaryMessage.content, /问题1/, '摘要包含更早的用户短句');
  assert.equal(messages.at(-1)?.content, '新问题');
  // 摘要只保留用户短句，不保留最早一轮的完整回答
  assert.equal(JSON.stringify(messages).includes('回答1'), false, '最早一轮的完整回答不再进入请求');
});

test('上下文预算：字符上限同样生效', async () => {
  const h = harness({ maxContextTurns: 8, maxContextChars: 10 });
  await finishTurn(h, '短问题', '这是一段明显超过十个字符的回答内容');
  const status = h.session.status();
  assert.equal(status.contextTurns, 0, '超出字符预算的轮次被丢弃');
  assert.equal(status.omittedTurns, 1);
});

test('空问题不发起请求；重试需要已有问题', async () => {
  const h = harness();
  const empty = h.session.submit('   ');
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty');
  assert.equal(h.model.requests.length, 0);
  assert.equal(h.session.retry().ok, false);
});

test('系统提示包含「没有截图不得声称看到屏幕」的约束', () => {
  const h = harness();
  const messages = h.session.debugMessages('随便问问');
  assert.equal(messages[0]?.role, 'system');
  assert.match(messages[0]?.content ?? '', /没有截图时/);
  assert.match(messages[0]?.content ?? '', /不能扩大你的权限|无法操作用户的电脑/);
});

test('V0.2 图片轮：请求携带图片与截图时间提示，原图不进入历史，重试被拒绝', async () => {
  const h = harness();
  const image = {
    dataUrl: 'data:image/png;base64,AAAA',
    mime: 'image/png',
    capturedAt: '2026-12-14T04:20:00.000Z',
  };
  h.session.submit('这张图里有什么？', { image });
  await tick();
  assert.equal(h.model.handles.length, 1);
  const messages = h.model.requests[0] ?? [];
  assert.ok(
    messages.some((message) => message.role === 'system' && message.content.includes('捕获时间 2026-12-14T04:20:00.000Z')),
    '应附带截图时间提示',
  );
  assert.equal(h.session.status().lastTurnHadImage, true);

  h.model.last.push({ type: 'text', text: '截图里有一个导出按钮。' });
  h.model.last.finish();
  await tick();

  const nextRequest = h.session.debugMessages('那第二个呢？');
  assert.equal(JSON.stringify(nextRequest).includes('data:image'), false, '原图不得进入历史上下文');
  assert.ok(
    nextRequest.some((message) => message.content.includes('本轮附带截图，捕获时间')),
    '历史里只保留带时间的文字说明',
  );

  const retry = h.session.retry();
  assert.equal(retry.ok, false);
  assert.equal(retry.reason, 'requires-image', '图片轮重试必须重新预览确认');

  // 纯文字轮之后可以正常重试
  h.session.submit('那第二个呢？');
  await tick();
  h.model.last.push({ type: 'text', text: '第二个是「仅预览」。' });
  h.model.last.finish();
  await tick();
  assert.equal(h.session.status().lastTurnHadImage, false);
  assert.equal(h.session.retry().ok, true);
});

test('V0.2 画面摘要：图片轮提炼摘要，后续追问注入摘要；问「现在呢」要求重截；新会话清空', async () => {
  const h = harness();
  const image = {
    dataUrl: 'data:image/png;base64,AAAA',
    mime: 'image/png',
    capturedAt: '2026-12-14T04:20:00.000Z',
    sourceLabel: '整个屏幕',
  };
  h.session.submit('这张图里有什么？', { image });
  await tick();
  h.model.last.push({
    type: 'text',
    text: '先给结论：有两个导出选项。\n\n画面摘要：右上角有两个按钮：导出、仅预览。',
  });
  h.model.last.finish();
  await tick();

  const status = h.session.status();
  assert.equal(status.visionSummary?.capturedAt, '2026-12-14T04:20:00.000Z');
  assert.match(status.visionSummary?.text ?? '', /两个按钮/);
  assert.equal(status.lastRequest?.hasImage, true);

  // 普通追问：注入带时间的摘要，且不带图
  const followUp = h.session.debugMessages('刚才第二项呢？');
  assert.ok(
    followUp.some(
      (message) => message.content.includes('上一张截图捕获于') && message.content.includes('摘要：右上角有两个按钮'),
    ),
  );
  assert.ok(followUp.some((message) => message.content.includes('原图没有随本轮发送')));

  // 问「现在呢」：额外注入「不能假装看到现在」的约束
  const nowAsk = h.session.debugMessages('现在呢？');
  assert.ok(nowAsk.some((message) => message.content.includes('请用户重新截图')));
  assert.equal(nowAsk.filter((message) => message.role === 'system').length >= 3, true);

  // 新会话清空摘要（A06：新会话无旧图信息）
  h.session.newSession();
  assert.equal(h.session.status().visionSummary, null);
  const afterNew = h.session.debugMessages('现在呢？');
  assert.equal(afterNew.some((message) => message.content.includes('上一张截图')), false);
});

test('V0.2 画面摘要：模型没给摘要标记时退化为回答文本截断', async () => {
  const h = harness();
  const image = { dataUrl: 'data:image/png;base64,AAAA', mime: 'image/png', capturedAt: '2026-12-14T04:21:00.000Z' };
  h.session.submit('看看这个', { image });
  await tick();
  h.model.last.push({ type: 'text', text: '这是一段没有摘要标记的普通回答，内容足够长以便截断。' });
  h.model.last.finish();
  await tick();
  const summary = h.session.status().visionSummary;
  assert.equal(summary?.capturedAt, '2026-12-14T04:21:00.000Z');
  assert.ok((summary?.text.length ?? 0) > 0);
  assert.equal((summary?.text.length ?? 0) <= 120, true);
});

test('模拟模型可完整驱动一轮（演示路径不依赖网络）', async () => {
  const events: SessionEvent[] = [];
  const session = new ConversationSession({
    model: new MockChatModel({ reply: '先给结论：没问题。', chunkSize: 4, chunkDelayMs: 0 }),
    onEvent: (event) => events.push(event),
  });
  session.submit('你好');
  for (let index = 0; index < 20 && !events.some((event) => event.type === 'turnFinished'); index += 1) {
    await tick();
  }
  const finished = events.find((event) => event.type === 'turnFinished');
  assert.ok(finished && finished.type === 'turnFinished');
  if (finished?.type === 'turnFinished') assert.equal(finished.text, '先给结论：没问题。');
});
