/**
 * 用量计数持久化（W-10）：只存每日计数与 token 汇总，不存任何正文。
 * 文件：<userData>/usage.json
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  emptyUsage,
  localDateKey,
  recordUsage,
  type DailyUsage,
  type UsageOutcome,
} from '../core/safety/usage.ts';

export class UsageStore {
  private readonly file: string;
  private usage: DailyUsage;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'usage.json');
    this.usage = this.load();
  }

  get filePath(): string {
    return this.file;
  }

  today(): DailyUsage {
    if (this.usage.date !== localDateKey()) {
      this.usage = emptyUsage(localDateKey());
      this.persist();
    }
    return { ...this.usage };
  }

  record(outcome: UsageOutcome): DailyUsage {
    this.usage = recordUsage(this.today(), outcome);
    this.persist();
    return { ...this.usage };
  }

  private load(): DailyUsage {
    if (!existsSync(this.file)) return emptyUsage(localDateKey());
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<DailyUsage>;
      const today = localDateKey();
      if (raw.date !== today) return emptyUsage(today);
      return {
        ...emptyUsage(today),
        ...raw,
        date: today,
      };
    } catch {
      return emptyUsage(localDateKey());
    }
  }

  private persist(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.usage, null, 2)}\n`, 'utf8');
    renameSync(temp, this.file);
  }
}
