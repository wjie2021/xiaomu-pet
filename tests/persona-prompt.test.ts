import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, composeSystemPrompt, SYSTEM_PROMPT } from '../src/core/conversation/prompt.ts';

test('CHAR-01 两种风格共享同一套事实与权限规则', () => {
  const concise = composeSystemPrompt('concise');
  const warm = composeSystemPrompt('warm');
  for (const prompt of [concise, warm]) {
    assert.ok(prompt.startsWith(SYSTEM_PROMPT), '基础规则不变');
    assert.match(prompt, /没有截图时/);
    assert.match(prompt, /不能扩大你的权限|无法操作用户的电脑/);
    assert.match(prompt, /最新的用户指令为准/);
  }
  assert.match(concise, /表达风格：简洁/);
  assert.match(concise, /最多 3 句/);
  assert.match(warm, /表达风格：温暖/);
  assert.match(warm, /最多 4 句/);
  assert.notEqual(concise, warm);
});

test('CHAR-01 切换风格只改变语气附加说明，不改变消息结构', () => {
  const context = [
    { role: 'user' as const, content: '之前的问题' },
    { role: 'assistant' as const, content: '之前的回答' },
  ];
  const concise = buildMessages(context, '现在的问题', { style: 'concise' });
  const warm = buildMessages(context, '现在的问题', { style: 'warm' });
  assert.equal(concise.length, warm.length);
  assert.deepEqual(concise.map((message) => message.role), warm.map((message) => message.role));
  assert.match(concise[0]!.content, /简洁/);
  assert.match(warm[0]!.content, /温暖/);
  assert.equal(concise.at(-1)?.content, '现在的问题');
});
