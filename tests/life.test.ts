import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LifeSystem, type LifeBehavior } from '../src/core/pet/life/life.ts';

function setup(options: { hour?: number; familiarity?: number; interactions?: number } = {}) {
  let now = 0;
  let hour = options.hour ?? 12;
  const behaviors: LifeBehavior[] = [];
  const persisted: Array<{ familiarity: number; interactions: number }> = [];
  const life = new LifeSystem({
    onBehavior: (behavior) => behaviors.push(behavior),
    now: () => now,
    hour: () => hour,
    initial: { familiarity: options.familiarity ?? 0, interactions: options.interactions ?? 0 },
    onPersist: (snapshot) => persisted.push(snapshot),
  });
  return {
    life,
    behaviors,
    persisted,
    tick: (ms: number) => {
      now += ms;
      life.onTick();
    },
    setHour: (value: number) => {
      hour = value;
    },
  };
}

test('LIFE-01 启动问候只发生一次，且带动作与本地文案', () => {
  const { life, behaviors } = setup();
  life.greet();
  life.greet();
  assert.equal(behaviors.length, 1);
  assert.equal(behaviors[0]?.tag, 'greet');
  assert.equal(behaviors[0]?.action, 'nod');
  assert.match(behaviors[0]?.bubble ?? '', /回来啦/);
  assert.equal(life.status().activity, 'greet');
});

test('LIFE-02 互动只增加熟悉度与精力，不惩罚；休息中互动会醒来', () => {
  const { life, behaviors } = setup({ familiarity: 10 });
  const start = life.status().familiarity;
  life.onInteraction('chat');
  assert.ok(life.status().familiarity > start, '聊天提升熟悉度');
  assert.ok(life.status().interactions === 1);

  const { life: resting, behaviors: restBehaviors } = setup();
  resting.advance(6 * 60_000);
  assert.equal(resting.status().activity, 'rest');
  const before = restBehaviors.length;
  resting.onInteraction('chat');
  assert.equal(resting.status().activity, 'idle');
  assert.equal(restBehaviors.length, before + 1, '醒来有反馈');
  assert.equal(restBehaviors.at(-1)?.tag, 'wake');
  assert.equal(restBehaviors.length, before + 1);
  assert.equal(behaviors.filter((behavior) => behavior.tag === 'wake').length, 0);
});

test('LIFE-03 鼠标靠近：休息中会抬头；普通状态有冷却', () => {
  const { life, behaviors } = setup();
  life.onHover();
  assert.equal(life.status().lastBehavior, 'look');
  assert.equal(behaviors.length, 1);
  life.onHover();
  assert.equal(behaviors.length, 1, '20 秒冷却内不重复');

  const { life: rested, behaviors: restBehaviors } = setup();
  rested.advance(6 * 60_000);
  assert.equal(rested.status().activity, 'rest');
  rested.onHover();
  assert.equal(rested.status().activity, 'idle');
  assert.equal(restBehaviors.at(-1)?.tag, 'look');
});

test('LIFE-04 拖动：拎起时伸懒腰并说话，放下后看过来并增加熟悉度', () => {
  const { life, behaviors } = setup({ familiarity: 20 });
  life.onDragStart();
  assert.equal(behaviors.at(-1)?.tag, 'stretch');
  assert.equal(behaviors.at(-1)?.action, 'stretch');
  assert.match(behaviors.at(-1)?.bubble ?? '', /轻点拎/);
  const before = life.status().familiarity;
  life.onDragEnd();
  assert.equal(behaviors.at(-1)?.tag, 'look');
  assert.ok(life.status().familiarity > before);
});

test('LIFE-05 长时间无互动会休息；夜里更快犯困', () => {
  const day = setup({ hour: 14 });
  day.tick(4 * 60_000);
  assert.equal(day.life.status().activity, 'idle');
  day.tick(2 * 60_000);
  assert.equal(day.life.status().activity, 'rest');

  const night = setup({ hour: 23 });
  assert.equal(night.life.status().night, true);
  night.tick(2 * 60_000);
  assert.equal(night.life.status().activity, 'rest');
  assert.equal(night.behaviors.at(-1)?.action, 'rest');
});

test('LIFE-06 暂停/勿扰期间不产生任何动作或气泡，也不累计互动', () => {
  const { life, behaviors } = setup();
  life.setPaused(true);
  life.greet();
  life.onHover();
  life.onDragStart();
  life.advance(30 * 60_000);
  life.onInteraction('chat');
  assert.equal(behaviors.length, 0, '暂停期间零行为');

  life.setPaused(false);
  life.advance(30 * 60_000);
  assert.ok(behaviors.length >= 1, '恢复后可以休息');
});

test('LIFE-07 状态快照可持久化，熟悉度封顶 100', () => {
  const { life, persisted } = setup({ familiarity: 99 });
  life.onInteraction('chat');
  life.onInteraction('chat');
  assert.equal(life.status().familiarity, 100);
  const snapshot = life.snapshot();
  assert.deepEqual(snapshot, { familiarity: 100, interactions: 2 });
  assert.equal(persisted.length >= 1, true);

  const restored = new LifeSystem({
    onBehavior: () => undefined,
    initial: snapshot,
  });
  assert.equal(restored.status().familiarity, 100);
});
