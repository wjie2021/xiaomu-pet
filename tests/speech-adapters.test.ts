import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_AUDIO_BYTES,
  MockSpeechToText,
  MockTextToSpeech,
  SpeechError,
  splitSentences,
  wavTone,
} from '../src/core/adapters/speech.ts';

function validClip(bytes = 4000): { data: ArrayBuffer; mime: string } {
  return { data: new ArrayBuffer(bytes), mime: 'audio/webm' };
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

test('WAV 生成：RIFF 头正确、长度与采样一致', () => {
  const buffer = wavTone(100, 440, 16_000);
  const view = new DataView(buffer);
  assert.equal(String.fromCharCode(...new Uint8Array(buffer, 0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...new Uint8Array(buffer, 8, 4)), 'WAVE');
  assert.equal(String.fromCharCode(...new Uint8Array(buffer, 12, 4)), 'fmt ');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16_000);
  const expectedSamples = Math.round(0.1 * 16_000);
  assert.equal(view.getUint32(40, true), expectedSamples * 2);
  assert.equal(buffer.byteLength, 44 + expectedSamples * 2);
});

test('中文分句：按句末标点切分并限流', () => {
  assert.deepEqual(splitSentences('第一句。第二句！第三句？'), ['第一句。', '第二句！', '第三句？']);
  assert.deepEqual(splitSentences('   '), []);
  const many = splitSentences('一。二。三。四。五。六。七。', 3);
  assert.equal(many.length, 3);
});

test('模拟转写：正常返回文本；空音频与失败注入抛 SpeechError', async () => {
  const stt = new MockSpeechToText({ text: '把窗口切到编辑器' });
  const result = await stt.transcribe(validClip(), { signal: signal() });
  assert.equal(result.text, '把窗口切到编辑器');
  assert.equal(result.confidence, 0.9);

  await assert.rejects(
    () => stt.transcribe(validClip(MIN_AUDIO_BYTES - 1), { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'empty_audio',
  );

  stt.setOptions({ failWith: { code: 'network', message: '断网' } });
  await assert.rejects(
    () => stt.transcribe(validClip(), { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'network' && error.retryable,
  );
});

test('模拟转写：已取消时抛 aborted', async () => {
  const controller = new AbortController();
  controller.abort();
  const stt = new MockSpeechToText();
  await assert.rejects(
    () => stt.transcribe(validClip(), { signal: controller.signal }),
    (error: unknown) => error instanceof SpeechError && error.code === 'aborted',
  );
});

test('模拟合成：返回 WAV、时长与文本长度相关；失败注入可读', async () => {
  const tts = new MockTextToSpeech();
  const short = await tts.synthesize('你好。', { signal: signal() });
  assert.equal(short.mime, 'audio/wav');
  assert.ok(short.durationMs > 0);
  assert.equal(short.audio.byteLength, 44 + Math.round((short.durationMs / 1000) * 16_000) * 2);

  const long = await tts.synthesize('这是一段明显更长的句子，用来比较模拟时长的变化。', { signal: signal() });
  assert.ok(long.durationMs >= short.durationMs);

  tts.setOptions({ failWith: { code: 'server', message: '合成服务故障' } });
  await assert.rejects(
    () => tts.synthesize('你好。', { signal: signal() }),
    (error: unknown) => error instanceof SpeechError && error.code === 'server',
  );
});
