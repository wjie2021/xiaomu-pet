import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runA02Scenario, type A02Trace } from './fixtures/a02-scenario.ts';

const EXPECTED_TEXT = '先给结论：点右上角的「导出」，再选「仅预览」。';

const traces = new Map<string, A02Trace>();
for (const skinId of ['xiaomu-test-a', 'xiaomu-test-b']) {
  traces.set(skinId, runA02Scenario(skinId));
}

function traceOf(skinId: string): A02Trace {
  const trace = traces.get(skinId);
  assert.ok(trace, `missing trace for ${skinId}`);
  return trace;
}

test('A02-1 两套外观气泡文字完全一致（换外观不改变对话行为）', () => {
  const a = traceOf('xiaomu-test-a');
  const b = traceOf('xiaomu-test-b');
  assert.equal(a.bubbleText, EXPECTED_TEXT);
  assert.equal(b.bubbleText, EXPECTED_TEXT);

  const bubbleEvents = (trace: A02Trace) =>
    trace.events.filter((e) => e.type === 'bubbleUpdated').map((e) => (e.type === 'bubbleUpdated' ? [e.text, e.sequence] : null));
  assert.deepEqual(bubbleEvents(a), bubbleEvents(b));
});

test('A02-2 皮肤 A 完整演出：思考 → 点头 → 播报 → 停止', () => {
  const a = traceOf('xiaomu-test-a');
  const started = a.events.filter((e) => e.type === 'actionStarted').map((e) => (e.type === 'actionStarted' ? e.action : ''));
  assert.ok(started.includes('think'), 'think 动作应播过');
  assert.ok(started.includes('nod'), 'nod 动作应播过');
  assert.ok(a.events.some((e) => e.type === 'speechStarted'), '应有播报');
  assert.ok(a.events.some((e) => e.type === 'stopped'), '应收到 stopped');
  const failures = a.events.filter((e) => e.type === 'failed');
  assert.deepEqual(
    failures.map((e) => (e.type === 'failed' ? e.code : '')),
    ['duplicate_command', 'stale_turn'],
    '皮肤 A 的失败事件应只有重复 commandId 与旧轮次隔离两种',
  );
});

test('A02-3 皮肤 B 缺 nod：上报 unsupported_action 并回退 idle，气泡不受影响', () => {
  const b = traceOf('xiaomu-test-b');
  const failures = b.events.filter((e) => e.type === 'failed');
  const nodFailure = failures.find((e) => e.type === 'failed' && e.code === 'unsupported_action');
  assert.ok(nodFailure, '缺 nod 应上报 unsupported_action');
  if (nodFailure.type === 'failed') assert.equal(nodFailure.detail, 'nod');

  // 缺动作那次下发回退到 idle，且只发生一次（不因 idle 重复入队刷屏）
  const fallbackStarts = b.steps
    .filter((step) => step.label === '点头')
    .flatMap((step) => step.events)
    .filter((e) => e.type === 'actionStarted');
  assert.deepEqual(fallbackStarts, [{ type: 'actionStarted', turnId: 'turn-a02', action: 'idle' }]);

  assert.equal(b.bubbleText, EXPECTED_TEXT);
});

test('A02-4 重复 commandId 的音效只响一次', () => {
  const a = traceOf('xiaomu-test-a');
  const soundEvents = a.events.filter((e) => e.type === 'soundPlayed');
  assert.equal(soundEvents.length, 1);
  const duplicate = a.events.find((e) => e.type === 'failed' && e.code === 'duplicate_command');
  assert.ok(duplicate, '第二次同 ID 音效应返回 duplicate_command');
});

test('A02-5 皮肤 B 没有音效时降级 audio_unavailable，不中断演出', () => {
  const b = traceOf('xiaomu-test-b');
  const unavailable = b.events.find((e) => e.type === 'failed' && e.code === 'audio_unavailable');
  assert.ok(unavailable, 'B 皮肤无 tap 音效应上报 audio_unavailable');
  assert.equal(b.bubbleText, EXPECTED_TEXT);
});

test('A02-6 停止后旧轮次命令被隔离，结束时回到待机', () => {
  for (const skinId of ['xiaomu-test-a', 'xiaomu-test-b']) {
    const trace = traceOf(skinId);
    assert.equal(trace.actionAtEnd, 'idle');
    const stale = trace.events.find((e) => e.type === 'failed' && e.code === 'stale_turn');
    assert.ok(stale, `${skinId} 旧轮次命令应返回 stale_turn`);

    const lastNodStart = trace.steps
      .filter((step) => step.label === '旧轮次迟到命令')
      .flatMap((step) => step.events)
      .filter((e) => e.type === 'actionStarted');
    assert.deepEqual(lastNodStart, [], `${skinId} 旧轮次不得产生新动作`);
  }
});
