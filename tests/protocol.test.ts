import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeCommand,
  PROTOCOL_VERSION,
  validateCommand,
} from '../src/shared/protocol.ts';

test('C-01 合法 playAction 通过校验', () => {
  const command = makeCommand('playAction', 'turn-1', 'cmd-1', { name: 'nod', priority: 'normal' });
  const result = validateCommand(command);
  assert.equal(result.ok, true);
});

test('C-07 版本不匹配返回 unsupported_version', () => {
  const result = validateCommand({
    version: 2,
    commandId: 'cmd-1',
    turnId: 'turn-1',
    type: 'playAction',
    payload: { name: 'nod' },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'unsupported_version');
});

test('未知命令类型返回 invalid_payload', () => {
  const result = validateCommand({
    version: PROTOCOL_VERSION,
    commandId: 'cmd-1',
    turnId: 'turn-1',
    type: 'teleport',
    payload: {},
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'invalid_payload');
});

test('缺少 commandId / turnId 返回 invalid_payload', () => {
  for (const raw of [
    { version: 1, turnId: 't', type: 'playAction', payload: { name: 'nod' } },
    { version: 1, commandId: 'c', type: 'playAction', payload: { name: 'nod' } },
    { version: 1, commandId: 'c', turnId: 't', type: 'playAction', payload: null },
  ]) {
    const result = validateCommand(raw);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, 'invalid_payload');
  }
});

test('playAction 优先级非法被拒绝', () => {
  const result = validateCommand({
    version: 1,
    commandId: 'c',
    turnId: 't',
    type: 'playAction',
    payload: { name: 'nod', priority: 'urgent' },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'invalid_payload');
});

test('showBubble 字段类型严格校验', () => {
  const bad = [
    { text: 42, sequence: 1, final: true },
    { text: '你好', sequence: 1.5, final: true },
    { text: '你好', sequence: 1, final: 'yes' },
  ];
  for (const payload of bad) {
    const result = validateCommand({ version: 1, commandId: 'c', turnId: 't', type: 'showBubble', payload });
    assert.equal(result.ok, false);
  }
  const good = validateCommand({
    version: 1,
    commandId: 'c',
    turnId: 't',
    type: 'showBubble',
    payload: { text: '你好', sequence: 1, final: true },
  });
  assert.equal(good.ok, true);
});

test('stop / speak / playSound / loadSkin 的必填字段', () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['stop', { reason: 'unknown' }, 'invalid_payload'],
    ['speak', { audioRef: '' }, 'invalid_payload'],
    ['playSound', {}, 'invalid_payload'],
    ['loadSkin', { validatedSkinId: '' }, 'invalid_payload'],
  ];
  for (const [type, payload, code] of cases) {
    const result = validateCommand({ version: 1, commandId: 'c', turnId: 't', type, payload });
    assert.equal(result.ok, false, `${type} should fail`);
    if (!result.ok) assert.equal(result.code, code, `${type} error code`);
  }
});

test('可选字段被正确保留（speak.sentence / playAction.priority）', () => {
  const speak = validateCommand({
    version: 1,
    commandId: 'c',
    turnId: 't',
    type: 'speak',
    payload: { audioRef: 'audio-1', sentence: 2 },
  });
  assert.equal(speak.ok, true);
  if (speak.ok && speak.command.type === 'speak') {
    assert.equal(speak.command.payload.sentence, 2);
  }
});
