import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alphaAt, isOpaqueAt, opaqueRatio, type PixelSource } from '../src/core/pet/hit-test.ts';

/** 构造 4x4 图像：左半透明、右半不透明。 */
function halfOpaque(): PixelSource {
  const width = 4;
  const height = 4;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      pixels[index] = 255;
      pixels[index + 1] = 255;
      pixels[index + 2] = 255;
      pixels[index + 3] = x < 2 ? 0 : 255;
    }
  }
  return { pixels, width, height };
}

test('读取 alpha 与越界返回 0', () => {
  const source = halfOpaque();
  assert.equal(alphaAt(source, 0, 0), 0);
  assert.equal(alphaAt(source, 3, 3), 255);
  assert.equal(alphaAt(source, -1, 0), 0);
  assert.equal(alphaAt(source, 4, 0), 0);
  assert.equal(alphaAt(source, 1.5, 0), 0);
});

test('透明区不算宠物，不透明区算点击目标', () => {
  const source = halfOpaque();
  assert.equal(isOpaqueAt(source, 0, 2), false);
  assert.equal(isOpaqueAt(source, 3, 2), true);
});

test('阈值可调，半透明像素按阈值判定', () => {
  const source: PixelSource = {
    pixels: new Uint8ClampedArray([0, 0, 0, 6, 0, 0, 0, 40]),
    width: 2,
    height: 1,
  };
  assert.equal(isOpaqueAt(source, 0, 0), false);
  assert.equal(isOpaqueAt(source, 1, 0), true);
  assert.equal(isOpaqueAt(source, 1, 0, 50), false);
});

test('不透明像素比例用于检查皮肤是否真的画出来', () => {
  const source = halfOpaque();
  assert.equal(opaqueRatio(source), 0.5);
  assert.equal(opaqueRatio({ pixels: new Uint8ClampedArray(16), width: 2, height: 2 }), 0);
});
