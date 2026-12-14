import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCommand, type PetEvent } from '../src/shared/protocol.ts';
import { PetRuntime } from '../src/core/pet/runtime.ts';
import { makeRegistry } from './helpers/skins.ts';

let counter = 0;
function cid(): string {
  counter += 1;
  return `cmd-${counter}`;
}

function setup(currentSkin = 'xiaomu-test-a') {
  let now = 1000;
  const registry = makeRegistry(currentSkin);
  const runtime = new PetRuntime({ skins: registry, now: () => now });
  const events: PetEvent[] = [];
  runtime.subscribe((event) => events.push(event));
  return {
    runtime,
    registry,
    events,
    clock: {
      get: () => now,
      tick: (ms: number) => {
        now += ms;
        runtime.advance(now);
      },
    },
  };
}

test('C-01 重复 commandId 不重复发声（A02 音效只响一次）', () => {
  const { runtime, events } = setup();
  runtime.beginTurn('turn-1');
  const command = makeCommand('playSound', 'turn-1', 'cmd-sound', { soundId: 'tap' });
  const first = runtime.applyCommand(command);
  const second = runtime.applyCommand(command);

  assert.equal(first.filter((e) => e.type === 'soundPlayed').length, 1);
  assert.equal(second.length, 1);
  assert.equal(second[0]!.type, 'failed');
  if (second[0]!.type === 'failed') assert.equal(second[0]!.code, 'duplicate_command');
  assert.equal(events.filter((e) => e.type === 'soundPlayed').length, 1);
});

test('C-02 外观缺 nod 时回退 idle 并上报 unsupported_action（A02 缺动作）', () => {
  const { runtime, events } = setup('xiaomu-test-b');
  runtime.beginTurn('turn-1');
  const produced = runtime.applyCommand(
    makeCommand('playAction', 'turn-1', cid(), { name: 'nod', priority: 'normal' }),
  );

  const failed = produced.filter((e) => e.type === 'failed');
  assert.equal(failed.length, 1);
  if (failed[0]!.type === 'failed') {
    assert.equal(failed[0]!.code, 'unsupported_action');
    assert.equal(failed[0]!.detail, 'nod');
  }
  const started = produced.filter((e) => e.type === 'actionStarted');
  assert.deepEqual(started, [{ type: 'actionStarted', turnId: 'turn-1', action: 'idle' }]);

  // 气泡照常显示：缺动作不影响文字
  runtime.applyCommand(makeCommand('showBubble', 'turn-1', cid(), { text: '我在', sequence: 1, final: true }));
  assert.equal(runtime.snapshot().bubble?.text, '我在');
  assert.equal(events.some((e) => e.type === 'bubbleUpdated'), true);
});

test('C-04 停止后旧轮次的 speak 被拒绝（A03 迟到隔离）', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('speak', 'turn-1', cid(), { audioRef: 'audio-old' }));

  runtime.applyCommand(makeCommand('stop', 'turn-1', cid(), { reason: 'user' }));
  runtime.beginTurn('turn-2');

  const produced = runtime.applyCommand(
    makeCommand('speak', 'turn-1', cid(), { audioRef: 'audio-old-late' }),
  );
  assert.equal(produced.some((e) => e.type === 'speechStarted'), false);
  const failed = produced.find((e) => e.type === 'failed');
  assert.ok(failed && failed.type === 'failed' && failed.code === 'stale_turn');
});

test('C-05 气泡乱序片段被忽略，不覆盖新文本', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('showBubble', 'turn-1', cid(), { text: '先给结论', sequence: 3, final: false }));
  const produced = runtime.applyCommand(
    makeCommand('showBubble', 'turn-1', cid(), { text: '旧片段', sequence: 2, final: false }),
  );
  assert.equal(produced.some((e) => e.type === 'bubbleUpdated'), false);
  assert.equal(runtime.snapshot().bubble?.text, '先给结论');
});

test('C-06 暂停中拒绝 playAction / speak，且不产生动作与声音', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  runtime.setPaused(true);
  const action = runtime.applyCommand(makeCommand('playAction', 'turn-1', cid(), { name: 'nod' }));
  const speak = runtime.applyCommand(makeCommand('speak', 'turn-1', cid(), { audioRef: 'a1' }));
  for (const produced of [action, speak]) {
    const failed = produced.find((e) => e.type === 'failed');
    assert.ok(failed && failed.type === 'failed' && failed.code === 'paused');
  }
  assert.equal(runtime.snapshot().speaking, null);
});

test('C-07 契约版本不匹配被拒绝', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  const produced = runtime.applyCommand({
    version: 2,
    commandId: cid(),
    turnId: 'turn-1',
    type: 'playAction',
    payload: { name: 'nod' },
  });
  assert.equal(produced[0]!.type, 'failed');
  if (produced[0]!.type === 'failed') assert.equal(produced[0]!.code, 'unsupported_version');
});

test('C-08 未知外观加载失败，旧外观保持不变', () => {
  const { runtime, registry } = setup();
  const before = runtime.getCapabilities();
  const produced = runtime.applyCommand(makeCommand('loadSkin', 'turn-1', cid(), { validatedSkinId: 'nope' }));
  const failed = produced.find((e) => e.type === 'failed');
  assert.ok(failed && failed.type === 'failed' && failed.code === 'skin_load_failed');
  assert.equal(runtime.getCapabilities().skinId, before.skinId);
  assert.equal(registry.currentId(), before.skinId);
});

test('换肤成功后能力报告随外观变化（缺 nod 的 B）', () => {
  const { runtime } = setup('xiaomu-test-a');
  const produced = runtime.applyCommand(
    makeCommand('loadSkin', 'turn-1', cid(), { validatedSkinId: 'xiaomu-test-b' }),
  );
  assert.equal(produced.some((e) => e.type === 'skinLoaded'), true);
  const capabilities = runtime.getCapabilities();
  assert.equal(capabilities.skinId, 'xiaomu-test-b');
  assert.equal(capabilities.actions.includes('nod'), false);
  assert.equal(capabilities.supportsSound, false);
});

test('C-09 静音时 speak / playSound 降级为 muted，气泡不受影响', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  runtime.setMuted(true);
  const speak = runtime.applyCommand(makeCommand('speak', 'turn-1', cid(), { audioRef: 'a1' }));
  const sound = runtime.applyCommand(makeCommand('playSound', 'turn-1', cid(), { soundId: 'tap' }));
  for (const produced of [speak, sound]) {
    const failed = produced.find((e) => e.type === 'failed');
    assert.ok(failed && failed.type === 'failed' && failed.code === 'muted');
  }
  runtime.applyCommand(makeCommand('showBubble', 'turn-1', cid(), { text: '只显示字幕', sequence: 1, final: true }));
  assert.equal(runtime.snapshot().bubble?.text, '只显示字幕');
});

test('C-10 同一 audioRef 重复 speak 不重复发声', () => {
  const { runtime, events } = setup();
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('speak', 'turn-1', cid(), { audioRef: 'audio-1' }));
  runtime.applyCommand(makeCommand('speak', 'turn-1', cid(), { audioRef: 'audio-1' }));
  assert.equal(events.filter((e) => e.type === 'speechStarted').length, 1);
});

test('动画时间轴：once 动作播完发 actionFinished 并回 idle', () => {
  const { runtime, clock } = setup();
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('playAction', 'turn-1', cid(), { name: 'nod' }));
  assert.equal(runtime.snapshot().action, 'nod');
  runtime.advance(clock.get());
  runtime.advance(clock.get() + 400); // nod 2 帧 @8fps = 250ms
  assert.equal(runtime.snapshot().action, 'idle');
});

test('动画时间轴：hold 动作停在最后一帧', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('playAction', 'turn-1', cid(), { name: 'error' }));
  runtime.advance(1000);
  const snapshot = runtime.snapshot();
  assert.equal(snapshot.action, 'error');
  assert.equal(snapshot.frame?.frameIndex, 0);
});

test('暂停会停止当前语音并清空队列，恢复后不补播', () => {
  const { runtime } = setup();
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('speak', 'turn-1', cid(), { audioRef: 'audio-1' }));
  runtime.applyCommand(makeCommand('playAction', 'turn-1', cid(), { name: 'nod' }));
  const events = runtime.setPaused(true);
  assert.equal(events.some((e) => e.type === 'speechEnded'), true);
  assert.equal(runtime.snapshot().speaking, null);

  runtime.setPaused(false);
  runtime.advance(runtime.snapshot() ? 5000 : 5000);
  assert.equal(runtime.snapshot().action, 'idle');
  assert.equal(runtime.snapshot().speaking, null);
});

test('点击事件只回报给宿主，不自行打开任何能力', () => {
  const { runtime } = setup();
  const events = runtime.notifyClicked();
  assert.deepEqual(events, [{ type: 'clicked', turnId: null }]);
});

test('幂等记录有上限，超限后最早 commandId 可再次执行', () => {
  const registry = makeRegistry();
  const runtime = new PetRuntime({ skins: registry, seenCommandLimit: 2 });
  runtime.beginTurn('turn-1');
  runtime.applyCommand(makeCommand('showBubble', 'turn-1', 'c1', { text: '1', sequence: 1, final: false }));
  runtime.applyCommand(makeCommand('showBubble', 'turn-1', 'c2', { text: '2', sequence: 2, final: false }));
  runtime.applyCommand(makeCommand('showBubble', 'turn-1', 'c3', { text: '3', sequence: 3, final: false }));
  const produced = runtime.applyCommand(
    makeCommand('showBubble', 'turn-1', 'c1', { text: '1-again', sequence: 4, final: false }),
  );
  assert.equal(produced.some((e) => e.type === 'bubbleUpdated'), true);
});

test('能力报告包含动作与音效清单', () => {
  const { runtime } = setup();
  const capabilities = runtime.getCapabilities();
  assert.equal(capabilities.version, 1);
  assert.deepEqual(
    capabilities.actions.sort(),
    ['error', 'idle', 'listen', 'look', 'nod', 'rest', 'speak', 'stretch', 'think'].sort(),
  );
  assert.deepEqual(capabilities.sounds, ['tap']);
  assert.equal(capabilities.supportsLipSync, false);
  assert.equal(capabilities.framesPerAction.nod, 2);
});
