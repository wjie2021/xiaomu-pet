import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings, sanitizeSettings } from '../src/core/host/settings.ts';

test('A15 旧版本设置（V0.1/V0.4 时代）能升级读取，缺字段用默认值', () => {
  const legacy = {
    version: 1,
    skinId: 'xiaomu-test-a',
    scale: 1.25,
    alwaysOnTop: false,
    muted: true,
    paused: false,
    bounds: { x: 100, y: 200, width: 240, height: 240 },
    bubbleOpen: false,
  };
  const { settings } = sanitizeSettings(legacy);
  const defaults = defaultSettings();
  assert.equal(settings.skinId, 'xiaomu-test-a');
  assert.equal(settings.scale, 1.25);
  assert.equal(settings.alwaysOnTop, false);
  assert.equal(settings.muted, true);
  assert.deepEqual(settings.bounds, legacy.bounds);
  // 新增字段用默认值，而不是把旧设置整份丢掉
  assert.equal(settings.modelBaseUrl, defaults.modelBaseUrl);
  assert.equal(settings.tokenBudget, defaults.tokenBudget);
  assert.equal(settings.memoryEnabled, defaults.memoryEnabled);
  assert.equal(settings.personaStyle, defaults.personaStyle);
  assert.equal(settings.sttModel, defaults.sttModel);
});

test('A15 未来版本多出来的字段被忽略，不导致读取失败', () => {
  const future = {
    ...defaultSettings(),
    experimentalFeature: true,
    nested: { a: 1 },
    personaStyle: 'warm',
    memoryEnabled: false,
  };
  const { settings, droppedCredentialKeys } = sanitizeSettings(future);
  assert.equal(settings.personaStyle, 'warm');
  assert.equal(settings.memoryEnabled, false);
  assert.equal('experimentalFeature' in settings, false);
  assert.equal('nested' in settings, false);
  assert.deepEqual(droppedCredentialKeys, []);
});

test('A15 回退到旧版本时，新字段会被旧版本忽略（模拟旧版读取同一份文件）', () => {
  // 旧版本只认识这些字段；新字段不会让旧版的校验抛错或丢数据
  const current = sanitizeSettings({
    ...defaultSettings(),
    skinId: 'xiaomu-example',
    personaStyle: 'warm',
    memoryEnabled: false,
    sttModel: 'whisper-1',
  }).settings;
  const legacyKnown = ['version', 'skinId', 'scale', 'alwaysOnTop', 'muted', 'paused', 'bounds', 'bubbleOpen'];
  const legacyView: Record<string, unknown> = {};
  for (const key of legacyKnown) legacyView[key] = (current as unknown as Record<string, unknown>)[key];
  const { settings } = sanitizeSettings(legacyView);
  assert.equal(settings.skinId, 'xiaomu-example');
  assert.equal(settings.scale, current.scale);
});

test('A15 损坏的设置文件等价于空文件（默认值启动）', () => {
  for (const broken of [null, 'not an object', 42, [], { bounds: 'bad', scale: NaN }]) {
    const { settings } = sanitizeSettings(broken);
    const defaults = defaultSettings();
    assert.equal(settings.skinId, defaults.skinId);
    assert.equal(settings.scale, defaults.scale);
    assert.equal(settings.bounds, null);
  }
});
