/**
 * 模拟模型适配器：可脚本化流式输出，支持首段延迟、分块延迟、失败注入与用量上报。
 * 只用于测试、演示与「未配置真实服务」时的本地体验；结果不得标为真实服务实测（R-07）。
 */
import type { ChatModel, ChatStreamRequest, ModelDelta, ModelError, ModelUsage } from './types.ts';

export interface MockModelOptions {
  /** 固定回答，或按请求生成回答。 */
  reply?: string | ((request: ChatStreamRequest) => string);
  /** 首段延迟（毫秒），用于验证 15 秒首段超时前的体验。 */
  firstChunkDelayMs?: number;
  /** 每个分块之间的延迟（毫秒）。 */
  chunkDelayMs?: number;
  /** 每个分块的字符数。 */
  chunkSize?: number;
  /** 注入错误：直接以 finish/error 结束，不产出正文。 */
  failWith?: ModelError;
  usage?: ModelUsage;
  id?: string;
}

const DEFAULT_REPLY =
  '先给结论：这是模拟服务返回的示例回答。\n\n' +
  '真实模型接入后，这里会显示模型的实际流式输出；当前结果只用于验证界面与轮次控制。';

const IMAGE_REPLY =
  '先给结论：这是一张模拟视觉输出——截图里能看到的主要区域在画面中央。\n\n' +
  '当前是本地模拟服务：它不会真的理解图像内容。接入支持图像输入的真实模型后，这里会给出基于截图的判断。\n\n' +
  '画面摘要：画面中央有内容区域，右侧有两个按钮（模拟）。';

export class MockChatModel implements ChatModel {
  readonly id: string;
  private readonly options: MockModelOptions;

  constructor(options: MockModelOptions = {}) {
    this.options = options;
    this.id = options.id ?? 'mock:demo';
  }

  async *stream(request: ChatStreamRequest): AsyncIterable<ModelDelta> {
    const { signal } = request;
    const firstDelay = this.options.firstChunkDelayMs ?? 0;
    if (firstDelay > 0) {
      await sleep(firstDelay, signal).catch(() => undefined);
      if (signal.aborted) return;
    }

    if (this.options.failWith) {
      yield { type: 'finish', reason: 'error', error: this.options.failWith };
      return;
    }

    const reply = this.options.reply;
    const text =
      typeof reply === 'function'
        ? reply(request)
        : typeof reply === 'string'
          ? reply
          : request.image
            ? IMAGE_REPLY
            : DEFAULT_REPLY;
    const chunkSize = Math.max(1, this.options.chunkSize ?? 8);
    const chunkDelay = this.options.chunkDelayMs ?? 30;

    for (let index = 0; index < text.length; index += chunkSize) {
      if (signal.aborted) return;
      const chunk = text.slice(index, index + chunkSize);
      yield { type: 'text', text: chunk };
      if (chunkDelay > 0) {
        await sleep(chunkDelay, signal).catch(() => undefined);
        if (signal.aborted) return;
      }
    }

    if (this.options.usage) {
      yield { type: 'usage', usage: this.options.usage };
    }
    yield { type: 'finish', reason: 'stop' };
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
