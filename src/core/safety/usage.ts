/**
 * 本地用量计数与预算闸门（W-10 / PRD §6.3）。
 *
 * 规则：
 * - 只统计次数与 token 用量，不记录任何正文；
 * - 服务没有返回用量时记「未知次数」，**不记为零**；
 * - 达到本地设定限额后阻止新的付费调用，并明确告知。
 */
import type { ModelUsage } from '../adapters/types.ts';
import type { DailyUsage } from '../../shared/usage.ts';

export type { DailyUsage } from '../../shared/usage.ts';

export function localDateKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function emptyUsage(date: string = localDateKey()): DailyUsage {
  return {
    date,
    calls: 0,
    successes: 0,
    failures: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    unknownUsageCalls: 0,
  };
}

export interface UsageOutcome {
  ok: boolean;
  usage?: ModelUsage;
}

/** 记录一次调用；跨天时自动重置（调用方负责持久化）。 */
export function recordUsage(previous: DailyUsage, outcome: UsageOutcome, now: Date = new Date()): DailyUsage {
  const date = localDateKey(now);
  const usage = previous.date === date ? { ...previous } : emptyUsage(date);
  usage.calls += 1;
  if (outcome.ok) {
    usage.successes += 1;
    const input = outcome.usage?.inputTokens;
    const output = outcome.usage?.outputTokens;
    const total = outcome.usage?.totalTokens;
    const hasAny = input !== undefined || output !== undefined || total !== undefined;
    if (!hasAny) {
      usage.unknownUsageCalls += 1;
      return usage;
    }
    if (input !== undefined) usage.inputTokens += input;
    if (output !== undefined) usage.outputTokens += output;
    usage.totalTokens += total ?? (input ?? 0) + (output ?? 0);
  } else {
    usage.failures += 1;
  }
  return usage;
}

/** 预算判断：未设置上限（null）时永不超过；只看已知的 token 总量。 */
export function isOverBudget(usage: DailyUsage, budgetTokens: number | null): boolean {
  if (budgetTokens === null || !Number.isFinite(budgetTokens) || budgetTokens <= 0) return false;
  return usage.totalTokens >= budgetTokens;
}

/** 预算剩余说明（给 UI 用，不猜单价、不做费用换算）。 */
export function budgetHint(usage: DailyUsage, budgetTokens: number | null): string {
  if (budgetTokens === null) return '未设置用量上限';
  const remaining = Math.max(0, budgetTokens - usage.totalTokens);
  const unknown = usage.unknownUsageCalls > 0 ? `，另有 ${usage.unknownUsageCalls} 次用量未知` : '';
  return `今日剩余预算 ${remaining} tokens（已用 ${usage.totalTokens}）${unknown}`;
}
