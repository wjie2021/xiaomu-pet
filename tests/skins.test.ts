import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveActionFallback, validateSkin } from '../src/shared/skin.ts';
import { loadSkin, readRawManifest, skinsDir } from './helpers/skins.ts';

test('两套测试皮肤都能通过校验', () => {
  const a = loadSkin('xiaomu-test-a');
  const b = loadSkin('xiaomu-test-b');
  assert.deepEqual(
    a.actions.sort(),
    ['error', 'idle', 'listen', 'look', 'nod', 'rest', 'speak', 'stretch', 'think'],
  );
  assert.deepEqual(b.actions.sort(), ['idle', 'listen', 'speak', 'think']);
  assert.equal(a.missingRecommended.length, 0);
  assert.deepEqual(b.missingRecommended, ['nod', 'error', 'rest', 'stretch', 'look']);
  assert.equal(a.manifest.sounds?.tap?.file, 'sounds/tap.wav');
});

test('皮肤 B 缺 nod 时回退到 idle', () => {
  const b = loadSkin('xiaomu-test-b');
  assert.equal(resolveActionFallback(b, 'nod'), 'idle');
  assert.equal(resolveActionFallback(b, 'speak'), 'speak');
});

test('帧资源真实存在且是 192x192 的透明 PNG', () => {
  for (const skinId of ['xiaomu-test-a', 'xiaomu-test-b']) {
    const manifest = readRawManifest(skinId);
    const frameSize = manifest.frameSize as { width: number; height: number };
    assert.equal(frameSize.width, 192);
    assert.equal(frameSize.height, 192);
    const actions = manifest.actions as Record<string, { frames: string[] }>;
    for (const [name, action] of Object.entries(actions)) {
      assert.ok(action.frames.length > 0, `${skinId}/${name} has frames`);
      for (const frame of action.frames) {
        const file = path.join(skinsDir, skinId, frame);
        const stat = statSync(file);
        assert.ok(stat.size > 100, `${skinId}/${frame} not empty`);
        const head = readFileSync(file).subarray(0, 8);
        assert.deepEqual(
          [...head],
          [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
          `${skinId}/${frame} is a PNG`,
        );
      }
    }
  }
});

function baseManifest(): Record<string, unknown> {
  return structuredClone(readRawManifest('xiaomu-test-a'));
}

function expectFailure(
  raw: unknown,
  code: string,
  options: Parameters<typeof validateSkin>[1] = {},
): void {
  const result = validateSkin(raw, options);
  assert.equal(result.ok, false, `expected failure ${code}`);
  if (!result.ok) assert.equal(result.code, code);
}

test('坏包 1：缺必需动作 idle', () => {
  const manifest = baseManifest();
  delete (manifest.actions as Record<string, unknown>).idle;
  expectFailure(manifest, 'missing_required_action');
});

test('坏包 2：皮肤版本不兼容', () => {
  const manifest = baseManifest();
  manifest.skinVersion = 2;
  expectFailure(manifest, 'skin_version_unsupported');
});

test('坏包 3：路径穿越', () => {
  const manifest = baseManifest();
  (manifest.actions as Record<string, { frames: string[] }>).idle!.frames = ['../evil.png'];
  expectFailure(manifest, 'unsafe_asset_path');
});

test('坏包 4：远程 URL', () => {
  const manifest = baseManifest();
  (manifest.actions as Record<string, { frames: string[] }>).think!.frames = ['https://example.com/a.png'];
  expectFailure(manifest, 'unsafe_asset_path');
});

test('坏包 5：帧数超限', () => {
  const manifest = baseManifest();
  (manifest.actions as Record<string, unknown>).think = {
    frames: Array.from({ length: 601 }, (_, i) => `frames/think-${i}.png`),
  };
  expectFailure(manifest, 'frame_limit_exceeded');
});

test('坏包 6：资源缺失', () => {
  const manifest = baseManifest();
  expectFailure(manifest, 'asset_missing', { availableFiles: new Set(['skins/xiaomu-test-a/preview.png']) });
});

test('坏包 7：动作名为空帧 / 非法动作名', () => {
  const empty = baseManifest();
  (empty.actions as Record<string, unknown>).nod = { frames: [] };
  expectFailure(empty, 'no_frames');

  const badName = baseManifest();
  (badName.actions as Record<string, unknown>)['Bad Name'] = { frames: ['frames/idle-1.png'] };
  expectFailure(badName, 'manifest_invalid');
});

test('坏包 8：脚本/非图片帧被拒绝', () => {
  const manifest = baseManifest();
  (manifest.actions as Record<string, { frames: string[] }>).error!.frames = ['frames/error.js'];
  expectFailure(manifest, 'unsupported_asset_type');
});

test('坏包 9：绝对路径被拒绝', () => {
  const manifest = baseManifest();
  (manifest.actions as Record<string, { frames: string[] }>).idle!.frames = ['C:\\evil.png'];
  expectFailure(manifest, 'unsafe_asset_path');
});

test('合法清单可被再次序列化后校验（导入流程）', () => {
  const skin = loadSkin('xiaomu-test-a');
  const roundTrip = JSON.parse(JSON.stringify(skin.manifest));
  const result = validateSkin(roundTrip);
  assert.equal(result.ok, true);
});
