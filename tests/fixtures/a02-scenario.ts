/**
 * A02 验收入口：同一组事件序列驱动两套外观。
 *
 * 这是交付计划 §3 提到的最低成本演示：
 * 「待机 → 思考 → 显示一句话 → 点头 → 停止」，在第二套形象上重复，故意去掉点头动作；
 * 两次文字必须一致，缺动作时回退待机；重复音效只响一次。
 */
import { makeCommand, type PetEvent, type XmCommand } from '../../src/shared/protocol.ts';
import { PetRuntime } from '../../src/core/pet/runtime.ts';
import { makeRegistry } from '../helpers/skins.ts';

export interface StepLog {
  label: string;
  command: XmCommand | null;
  events: PetEvent[];
}

export interface A02Trace {
  skinId: string;
  steps: StepLog[];
  events: PetEvent[];
  bubbleText: string | null;
  actionAtEnd: string;
}

const TURN = 'turn-a02';

export function runA02Scenario(skinId: string): A02Trace {
  const registry = makeRegistry(skinId);
  let now = 1_000;
  const runtime = new PetRuntime({ skins: registry, now: () => now });
  const steps: StepLog[] = [];
  const events: PetEvent[] = [];
  runtime.subscribe((event) => events.push(event));

  let seq = 0;
  const nextCommandId = () => `${skinId}-cmd-${++seq}`;

  const send = (label: string, command: XmCommand): PetEvent[] => {
    const produced = runtime.applyCommand(command);
    steps.push({ label, command, events: produced });
    return produced;
  };
  const advance = (label: string, ms: number) => {
    now += ms;
    const produced = runtime.advance(now);
    steps.push({ label, command: null, events: produced });
    return produced;
  };

  runtime.beginTurn(TURN);

  // 1. 待机
  advance('待机', 120);

  // 2. 思考
  send('思考', makeCommand('playAction', TURN, nextCommandId(), { name: 'think', priority: 'normal' }));
  advance('思考动画', 300);

  // 3. 第一条气泡（未完成）
  const partial = '先给结论：点右上角的「导出」';
  send('气泡片段 1', makeCommand('showBubble', TURN, nextCommandId(), { text: partial, sequence: 1, final: false }));

  // 4. 音效，故意用同一个 commandId 发两次：只应响一次
  const soundCommand = makeCommand('playSound', TURN, nextCommandId(), { soundId: 'tap' });
  send('音效（第 1 次）', soundCommand);
  send('音效（重复 commandId）', soundCommand);

  // 5. 气泡完成
  const full = '先给结论：点右上角的「导出」，再选「仅预览」。';
  send('气泡片段 2（final）', makeCommand('showBubble', TURN, nextCommandId(), { text: full, sequence: 2, final: true }));
  const bubbleText = runtime.snapshot().bubble?.text ?? null;

  // 6. 点头（皮肤 B 没有这个动作）
  send('点头', makeCommand('playAction', TURN, nextCommandId(), { name: 'nod', priority: 'normal' }));
  advance('点头动画', 400);

  // 7. 播报 + 正常结束
  send('播报', makeCommand('speak', TURN, nextCommandId(), { audioRef: `${skinId}-audio-1` }));
  advance('播报中', 600);
  runtime.notifySpeechEnded(`${skinId}-audio-1`);
  steps.push({ label: '播报结束', command: null, events: [{ type: 'speechEnded', turnId: TURN, audioRef: `${skinId}-audio-1` }] });

  // 8. 停止
  send('停止', makeCommand('stop', TURN, nextCommandId(), { reason: 'user' }));

  // 9. 新一轮开始后，旧轮次的命令必须被隔离
  runtime.beginTurn('turn-a02-next');
  send('旧轮次迟到命令', makeCommand('playAction', TURN, nextCommandId(), { name: 'nod' }));

  return {
    skinId,
    steps,
    events,
    bubbleText,
    actionAtEnd: runtime.snapshot().action,
  };
}
