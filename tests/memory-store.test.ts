import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, MemoryValidationError } from '../src/core/memory/store.ts';

const now = new Date('2026-12-14T05:00:00.000Z');

function store(): MemoryStore {
  let counter = 0;
  return new MemoryStore(null, { now: () => now, newId: () => `mem-${++counter}` });
}

function reject(code: string, action: () => unknown): void {
  assert.throws(
    action,
    (error: unknown) => error instanceof MemoryValidationError && error.code === code,
  );
}

test('MEM-02 只有确认后才写入；拒绝 / 校验失败不产生条目', () => {
  const s = store();
  s.propose('preference', '以后先给结论');
  assert.equal(s.list().length, 0, '仅提议不写入');

  const entry = s.add({ kind: 'preference', content: '以后先给结论' });
  assert.equal(s.list().length, 1);
  assert.equal(entry.source, 'user-confirmed');
  assert.equal(entry.kind, 'preference');
  assert.equal(entry.enabled, true);
});

test('MEM-02 校验：空内容、过长、口令/支付/证件、重复', () => {
  const s = store();
  reject('empty', () => s.propose('fact', '   '));
  reject('too_long', () => s.propose('fact', 'a'.repeat(201)));
  for (const secret of ['我的密码是 abc123', '银行卡号 6222 0000 0000 0000', '身份证 110101199001011234']) {
    reject('secret', () => s.propose('fact', secret));
  }
  s.add({ kind: 'preference', content: '先给结论' });
  reject('duplicate', () => s.propose('preference', '先给结论'));
});

test('MEM-03 相关性选取：最多 3 条，跳过停用与到期', () => {
  const s = store();
  s.add({ kind: 'preference', content: '回答先给结论' });
  s.add({ kind: 'goal', content: '本周学会导出视频' });
  s.add({ kind: 'fact', content: '使用编辑器 VS Code' });
  s.add({ kind: 'nickname', content: '叫我小明' });

  const relevant = s.relevant('导出视频怎么弄', 3);
  assert.equal(relevant.length, 3);
  assert.equal(relevant[0]?.content, '本周学会导出视频', '最相关排前面');

  const goal = s.list().find((entry) => entry.kind === 'goal')!;
  s.setActive(goal.id, false);
  const afterDisable = s.relevant('导出视频时先给结论', 3);
  assert.equal(afterDisable.some((entry) => entry.content === '本周学会导出视频'), false);

  // 到期：不会参与
  const expired = s.add({ kind: 'fact', content: '截止到今天的临时目标：导出视频' });
  const state = s.toJSON();
  const target = state.entries.find((entry) => entry.id === expired.id)!;
  target.expiresAt = '2026-12-13T00:00:00.000Z';
  s.load(state);
  assert.equal(s.relevant('导出视频', 3).some((entry) => entry.id === expired.id), false);
});

test('MEM-03 全局关闭后既不读取也不新增', () => {
  const s = store();
  s.add({ kind: 'preference', content: '先给结论' });
  s.setEnabled(false);
  assert.deepEqual(s.relevant('先给结论'), []);
  assert.equal(s.active().length, 0);
  reject('disabled', () => s.propose('preference', '新的偏好'));
});

test('MEM-02 冲突检测：同类相似内容可替换，不同类型不算冲突', () => {
  const s = store();
  const oldEntry = s.add({ kind: 'preference', content: '以后回答先给结论' });
  const conflict = s.findConflict('preference', '以后回答先给结论，再给理由');
  assert.equal(conflict?.id, oldEntry.id, '一方包含另一方视为冲突');

  const similar = s.findConflict('preference', '回答先给结论再补充理由');
  assert.equal(similar?.id, oldEntry.id, '关键词重叠也视为冲突');

  assert.equal(s.findConflict('goal', '以后回答先给结论'), null, '不同类型不替换');
  assert.equal(s.findConflict('preference', '喜欢深色主题'), null, '不相关内容不算冲突');
});

test('MEM-03 更新 / 停用 / 删除 / 清空', () => {
  const s = store();
  const entry = s.add({ kind: 'preference', content: '先给结论' });
  const updated = s.update(entry.id, '先给结论，再给两个选项');
  assert.equal(updated.content, '先给结论，再给两个选项');
  reject('duplicate', () => {
    const other = s.add({ kind: 'fact', content: '喜欢深色主题' });
    s.update(other.id, '先给结论，再给两个选项');
  });

  s.setActive(entry.id, false);
  assert.equal(s.active().length, 1, '另一条（喜欢深色主题）仍然启用');
  s.setActive(entry.id, true);
  assert.equal(s.active().length, 2);

  assert.equal(s.remove(entry.id), true);
  assert.equal(s.remove(entry.id), false);
  const count = s.clear();
  assert.equal(count, 1, '清空返回删除条数（上一次重复校验时又写入了一条）');
  assert.equal(s.list().length, 0);
});

test('序列化/恢复：过滤非法条目，恢复后内容一致', () => {
  const s = store();
  s.add({ kind: 'nickname', content: '叫我小明' });
  const state = s.toJSON();
  const restored = new MemoryStore(
    { ...state, entries: [...state.entries, { bogus: true } as never] },
    { now: () => now },
  );
  assert.equal(restored.list().length, 1);
  assert.equal(restored.list()[0]?.content, '叫我小明');
  // list 返回副本，外部修改不影响内部
  const copy = restored.list();
  copy[0]!.content = '被外部篡改';
  assert.equal(restored.list()[0]?.content, '叫我小明');
});
