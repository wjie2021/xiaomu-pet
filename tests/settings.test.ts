import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  defaultSettings,
  sanitizeSettings,
  windowSize,
} from '../src/core/host/settings.ts';

test('空文件得到默认设置', () => {
  const { settings, droppedCredentialKeys } = sanitizeSettings(null);
  assert.deepEqual(settings, defaultSettings());
  assert.deepEqual(droppedCredentialKeys, []);
});

test('缩放被夹在允许区间', () => {
  assert.equal(sanitizeSettings({ scale: 9 }).settings.scale, MAX_SCALE);
  assert.equal(sanitizeSettings({ scale: 0.1 }).settings.scale, MIN_SCALE);
  assert.equal(sanitizeSettings({ scale: 'big' }).settings.scale, DEFAULT_SCALE);
});

test('非法布尔值与未知字段被丢弃', () => {
  const { settings } = sanitizeSettings({ alwaysOnTop: 'yes', muted: 1, unknownField: true });
  assert.equal(settings.alwaysOnTop, true);
  assert.equal(settings.muted, false);
  assert.equal('unknownField' in settings, false);
});

test('位置只在四元组合法时保留', () => {
  assert.deepEqual(
    sanitizeSettings({ bounds: { x: 10, y: 20, width: 192, height: 192 } }).settings.bounds,
    { x: 10, y: 20, width: 192, height: 192 },
  );
  assert.equal(sanitizeSettings({ bounds: { x: 10, y: 20, width: 0, height: 192 } }).settings.bounds, null);
  assert.equal(sanitizeSettings({ bounds: 'x' }).settings.bounds, null);
});

test('凭据类字段被丢弃（ADR-0004 / 治理 P6）', () => {
  const { settings, droppedCredentialKeys } = sanitizeSettings({
    apiKey: 'sk-should-not-be-here',
    baseUrl: 'https://api.example.com/v1',
    modelName: 'demo',
  });
  assert.deepEqual(droppedCredentialKeys, ['apiKey']);
  assert.equal(JSON.stringify(settings).includes('sk-should-not-be-here'), false);
});

test('窗口尺寸按皮肤帧与缩放计算', () => {
  assert.deepEqual(windowSize({ width: 192, height: 192 }, 1), { width: 192, height: 192 });
  assert.deepEqual(windowSize({ width: 192, height: 192 }, 1.5), { width: 288, height: 288 });
  assert.deepEqual(windowSize({ width: 192, height: 192 }, 99), { width: 384, height: 384 });
});
