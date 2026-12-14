/**
 * 测试替身：可控调度器（用于首段超时与空闲到期）与脚本化模型（用于流式/迟到/失败注入）。
 */
import type { Scheduler, TimerHandle } from '../../src/core/conversation/session.ts';
import type { ChatMessage, ChatModel, ChatStreamRequest, ModelDelta } from '../../src/core/adapters/types.ts';

export class ManualScheduler implements Scheduler {
  private clock = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  setTimeout(callback: () => void, ms: number): TimerHandle {
    const id = this.nextId++;
    this.timers.set(id, { at: this.clock + ms, callback });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    if (typeof handle === 'number') this.timers.delete(handle);
  }

  get pending(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    this.clock += ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= this.clock)
        .sort((a, b) => a[1].at - b[1].at);
      if (due.length === 0) return;
      for (const [id, timer] of due) {
        if (!this.timers.has(id)) continue;
        this.timers.delete(id);
        timer.callback();
      }
    }
  }
}

/** 测试用模型：每次 stream() 返回一个由测试手动 push 的流。 */
export class ScriptedModel implements ChatModel {
  readonly id = 'test:scripted';
  readonly requests: ChatMessage[][] = [];
  readonly handles: ScriptedStream[] = [];

  stream(request: ChatStreamRequest): AsyncIterable<ModelDelta> {
    this.requests.push(request.messages);
    const stream = new ScriptedStream();
    this.handles.push(stream);
    return stream;
  }

  get last(): ScriptedStream {
    const stream = this.handles[this.handles.length - 1];
    if (!stream) throw new Error('no stream created yet');
    return stream;
  }
}

export class ScriptedStream implements AsyncIterable<ModelDelta>, AsyncIterator<ModelDelta> {
  private readonly queue: ModelDelta[] = [];
  private readonly waiters: Array<(result: IteratorResult<ModelDelta>) => void> = [];
  private closed = false;

  push(delta: ModelDelta): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: delta, done: false });
    else this.queue.push(delta);
  }

  finish(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  next(): Promise<IteratorResult<ModelDelta>> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve({ value: queued, done: false });
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  return(): Promise<IteratorResult<ModelDelta>> {
    this.closed = true;
    return Promise.resolve({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<ModelDelta> {
    return this;
  }
}

/** 等一轮微任务 + 定时器，让编排里的异步循环推进。 */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
