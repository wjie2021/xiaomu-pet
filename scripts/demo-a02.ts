/**
 * A02 演示脚本（I2 迭代证据）。
 *
 * 用同一组事件序列驱动两套外观，打印事件轨迹并落盘到 artifacts/<日期>/a02/。
 * 断言失败即退出非零——演示不能靠人工肉眼判断通过。
 *
 * 用法：npm run demo:a02
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runA02Scenario } from '../tests/fixtures/a02-scenario.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const now = new Date();
const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const outDir = path.join(repoRoot, 'artifacts', day, 'a02');
mkdirSync(outDir, { recursive: true });

const traces = ['xiaomu-test-a', 'xiaomu-test-b'].map(runA02Scenario);
const [a, b] = traces;
if (!a || !b) throw new Error('missing traces');

const problems: string[] = [];
const bubble = (trace: (typeof traces)[number]) =>
  trace.events.filter((e) => e.type === 'bubbleUpdated').map((e) => (e.type === 'bubbleUpdated' ? `${e.sequence}:${e.text}` : ''));
if (JSON.stringify(bubble(a)) !== JSON.stringify(bubble(b))) {
  problems.push('两套外观的气泡事件不一致');
}
const failureCodes = (trace: (typeof traces)[number]) =>
  trace.events.filter((e) => e.type === 'failed').map((e) => (e.type === 'failed' ? e.code : ''));
if (JSON.stringify(failureCodes(a)) !== JSON.stringify(['duplicate_command', 'stale_turn'])) {
  problems.push(`皮肤 A 失败事件应为 [duplicate_command, stale_turn]，实际：${failureCodes(a).join(',') || '无'}`);
}
if (a.events.filter((e) => e.type === 'soundPlayed').length !== 1) problems.push('皮肤 A 音效次数不是 1');
if (!a.events.some((e) => e.type === 'failed' && e.code === 'duplicate_command')) {
  problems.push('缺少 duplicate_command（幂等未生效）');
}
if (!b.events.some((e) => e.type === 'failed' && e.code === 'unsupported_action')) {
  problems.push('皮肤 B 缺少 unsupported_action（缺动作未回退）');
}
if (!b.events.some((e) => e.type === 'failed' && e.code === 'audio_unavailable')) {
  problems.push('皮肤 B 缺少 audio_unavailable');
}
for (const trace of traces) {
  if (trace.actionAtEnd !== 'idle') problems.push(`${trace.skinId} 结束时不在 idle`);
  if (!trace.events.some((e) => e.type === 'failed' && e.code === 'stale_turn')) {
    problems.push(`${trace.skinId} 旧轮次命令未被隔离`);
  }
}

function padLabel(label: string): string {
  let width = 0;
  for (const ch of label) {
    width += /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  }
  return `${label}${' '.repeat(Math.max(1, 22 - width))}`;
}

for (const trace of traces) {
  console.log(`\n=== ${trace.skinId} ===`);
  for (const step of trace.steps) {
    const kinds = step.events.map((event) => {
      switch (event.type) {
        case 'actionStarted':
          return `actionStarted(${event.action})`;
        case 'actionFinished':
          return `actionFinished(${event.action})`;
        case 'bubbleUpdated':
          return `bubble(${event.sequence}${event.final ? ',final' : ''})`;
        case 'speechStarted':
          return 'speechStarted';
        case 'speechEnded':
          return 'speechEnded';
        case 'soundPlayed':
          return `sound(${event.soundId})`;
        case 'stopped':
          return `stopped(${event.reason})`;
        case 'failed':
          return `failed(${event.code})`;
        case 'skinLoaded':
          return `skinLoaded(${event.skinId})`;
        case 'clicked':
          return 'clicked';
        case 'capabilities':
          return 'capabilities';
        default:
          return 'event';
      }
    });
    console.log(`  ${padLabel(step.label)} → ${kinds.length > 0 ? kinds.join(', ') : '(无事件)'}`);
  }
  writeFileSync(path.join(outDir, `events-${trace.skinId}.json`), JSON.stringify(trace, null, 2) + '\n', 'utf8');
}

const summary = {
  generatedAt: now.toISOString(),
  scenario: 'A02 · 待机 → 思考 → 气泡 → 音效（重复 commandId）→ 气泡完成 → 点头 → 播报 → 停止 → 旧轮次隔离',
  skins: traces.map((trace) => ({
    skinId: trace.skinId,
    bubbleText: trace.bubbleText,
    actionAtEnd: trace.actionAtEnd,
    eventCount: trace.events.length,
    failures: trace.events.filter((e) => e.type === 'failed').map((e) => (e.type === 'failed' ? e.code : '')),
  })),
  problems,
  passed: problems.length === 0,
};
writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

console.log(`\n[bubble] ${a.bubbleText}`);
console.log(`[evidence] ${path.relative(repoRoot, outDir)}/summary.json`);
if (problems.length > 0) {
  console.error(`\n[demo:a02] FAILED`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log('[demo:a02] passed');
