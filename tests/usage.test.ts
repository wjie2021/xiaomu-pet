import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  budgetHint,
  emptyUsage,
  isOverBudget,
  localDateKey,
  recordUsage,
} from '../src/core/safety/usage.ts';

const day = new Date('2026-12-14T10:00:00');

test('成功调用累计 token；没有用量时记为未知而不是零', () => {
  let usage = emptyUsage(localDateKey(day));
  usage = recordUsage(usage, { ok: true, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }, day);
  usage = recordUsage(usage, { ok: true }, day);
  usage = recordUsage(usage, { ok: false }, day);

  assert.equal(usage.calls, 3);
  assert.equal(usage.successes, 2);
  assert.equal(usage.failures, 1);
  assert.equal(usage.inputTokens, 10);
  assert.equal(usage.outputTokens, 5);
  assert.equal(usage.totalTokens, 15);
  assert.equal(usage.unknownUsageCalls, 1);
});

test('只有部分用量字段时按可用字段累加', () => {
  let usage = emptyUsage(localDateKey(day));
  usage = recordUsage(usage, { ok: true, usage: { inputTokens: 7 } }, day);
  assert.equal(usage.inputTokens, 7);
  assert.equal(usage.totalTokens, 7);
  assert.equal(usage.unknownUsageCalls, 0);
});

test('跨天自动归零，当天的调用重新累计', () => {
  let usage = recordUsage(emptyUsage('2026-12-13'), { ok: true, usage: { totalTokens: 100 } }, day);
  assert.equal(usage.date, '2026-12-14');
  assert.equal(usage.totalTokens, 100, '新一天从零开始，只计当天这次调用');
  assert.equal(usage.calls, 1);
  usage = recordUsage(usage, { ok: true, usage: { totalTokens: 20 } }, day);
  assert.equal(usage.totalTokens, 120);
  assert.equal(usage.calls, 2);
});

test('预算闸门：未设置上限不拦截，达到上限即拦截', () => {
  const usage = { ...emptyUsage(localDateKey(day)), totalTokens: 500 };
  assert.equal(isOverBudget(usage, null), false);
  assert.equal(isOverBudget(usage, 1000), false);
  assert.equal(isOverBudget(usage, 500), true);
  assert.equal(isOverBudget(usage, 200), true);
  assert.equal(isOverBudget(usage, 0), false, '0/负数视为未设置');
});

test('预算提示不猜单价，只报 token 与未知次数', () => {
  const usage = { ...emptyUsage(localDateKey(day)), totalTokens: 300, unknownUsageCalls: 2 };
  assert.equal(budgetHint(usage, null), '未设置用量上限');
  assert.match(budgetHint(usage, 1000), /剩余预算 700 tokens/);
  assert.match(budgetHint(usage, 1000), /2 次用量未知/);
});
