import { test } from 'node:test';
import assert from 'node:assert/strict';
import { containedRect, isReasonableCroppedImage, selectionToImageRect } from '../src/core/pet/crop.ts';

const box = { x: 100, y: 50, width: 800, height: 400 };

test('contain 布局：等比缩放并居中（左右留黑边）', () => {
  const shown = containedRect(box, 1920, 1080);
  assert.equal(shown.height, 400);
  assert.equal(Math.round(shown.width), Math.round((1080 / 1080) * 400 * (1920 / 1080)));
  assert.ok(shown.x > box.x, '左右有黑边时水平居中');
  assert.equal(shown.y, box.y);
});

test('拖拽选择换算为原图像素', () => {
  // 1920x1080 在 800x400 容器里按高度缩放：显示尺寸 711.1x400，x 偏移约 144.4
  const fit = { box, imageWidth: 1920, imageHeight: 1080 };
  const shown = containedRect(box, 1920, 1080);
  const start = { x: shown.x + shown.width / 4, y: shown.y + shown.height / 4 };
  const end = { x: shown.x + shown.width / 2, y: shown.y + shown.height / 2 };
  const rect = selectionToImageRect(start, end, fit);
  assert.ok(rect);
  assert.equal(rect!.x, 480);
  assert.equal(rect!.y, 270);
  assert.equal(rect!.width, 480);
  assert.equal(rect!.height, 270);
});

test('反向拖拽同样得到正向矩形；过小选择返回 null', () => {
  const fit = { box, imageWidth: 800, imageHeight: 400 };
  const reversed = selectionToImageRect({ x: 500, y: 300 }, { x: 300, y: 150 }, fit);
  assert.ok(reversed);
  assert.deepEqual(reversed, { x: 200, y: 100, width: 200, height: 150 });
  assert.equal(selectionToImageRect({ x: 300, y: 150 }, { x: 303, y: 152 }, fit), null);
});

test('选择超出预览区域时被裁到图片范围', () => {
  const fit = { box, imageWidth: 800, imageHeight: 400 };
  const rect = selectionToImageRect({ x: 0, y: 0 }, { x: 2000, y: 2000 }, fit);
  assert.deepEqual(rect, { x: 0, y: 0, width: 800, height: 400 });
});

test('非法尺寸与异常裁剪尺寸被拒绝', () => {
  assert.equal(containedRect(box, 0, 100).width, 0);
  assert.equal(isReasonableCroppedImage(800, 400), true);
  assert.equal(isReasonableCroppedImage(0, 400), false);
  assert.equal(isReasonableCroppedImage(800, 5000), false);
  assert.equal(isReasonableCroppedImage(800.5, 400), false);
});
