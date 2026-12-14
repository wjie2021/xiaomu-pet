import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  centerOnDisplay,
  clampToDisplays,
  isVisibleOnAnyDisplay,
  pickDisplay,
  recoverBounds,
  type DisplayLike,
} from '../src/core/host/position.ts';

const primary: DisplayLike = {
  id: 1,
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  scaleFactor: 1,
};
const secondary: DisplayLike = {
  id: 2,
  workArea: { x: 1920, y: 0, width: 2560, height: 1400 },
  scaleFactor: 1.25,
};

test('保存的位置完全可见时原样恢复', () => {
  const saved = { x: 1200, y: 800, width: 192, height: 192 };
  const result = recoverBounds(saved, [primary, secondary]);
  assert.deepEqual(result.bounds, saved);
  assert.equal(result.shifted, false);
  assert.equal(result.reason, 'saved');
});

test('移除副屏后窗口被夹回主屏（A01 的「找回」）', () => {
  const saved = { x: 2600, y: 400, width: 192, height: 192 };
  const result = recoverBounds(saved, [primary]);
  assert.equal(result.shifted, true);
  // 位置非法但尺寸有效时优先夹回最近的边缘，而不是直接丢掉用户的位置习惯。
  assert.equal(result.reason, 'clamped');
  assert.equal(isVisibleOnAnyDisplay(result.bounds, [primary]), true);
  assert.deepEqual(result.bounds, { x: 1720, y: 400, width: 192, height: 192 });
});

test('只露出一像素的窗口会被判定为不可见', () => {
  const saved = { x: 1919, y: 500, width: 192, height: 192 };
  assert.equal(isVisibleOnAnyDisplay(saved, [primary]), false);
});

test('窗口超出右下边界时被夹回最近显示器', () => {
  const saved = { x: 1900, y: 1030, width: 192, height: 192 };
  const clamped = clampToDisplays(saved, [primary], 8);
  assert.deepEqual(clamped, { x: 1720, y: 840, width: 192, height: 192 });
  assert.equal(isVisibleOnAnyDisplay(clamped, [primary]), true);
});

test('混合 DPI 下按工作区坐标（DIP）夹取，不做像素换算', () => {
  const saved = { x: 4400, y: 1300, width: 192, height: 192 };
  const clamped = clampToDisplays(saved, [primary, secondary], 8);
  // 副屏工作区 x=1920..4480，窗口 192 宽 → 最大 x = 4480-192-8 = 4280
  assert.equal(clamped.x, 4280);
  // 副屏工作区 y=0..1400 → 最大 y = 1400-192-8 = 1200
  assert.equal(clamped.y, 1200);
});

test('选择与窗口重叠面积最大的显示器', () => {
  const mostlySecondary = { x: 1900, y: 100, width: 192, height: 192 };
  assert.equal(pickDisplay(mostlySecondary, [primary, secondary]).id, 2);
  const mostlyPrimary = { x: 1800, y: 100, width: 192, height: 192 };
  assert.equal(pickDisplay(mostlyPrimary, [primary, secondary]).id, 1);
});

test('主屏居中用于首次启动', () => {
  assert.deepEqual(centerOnDisplay({ width: 192, height: 192 }, primary), {
    x: 864,
    y: 424,
    width: 192,
    height: 192,
  });
});

test('没有显示器信息时不做变换', () => {
  const saved = { x: 10, y: 20, width: 192, height: 192 };
  const result = recoverBounds(saved, []);
  assert.deepEqual(result.bounds, saved);
  assert.equal(result.reason, 'saved');
});
