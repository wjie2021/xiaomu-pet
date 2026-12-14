/**
 * 文件日志（主进程）：只写脱敏后的 JSONL，按天与大小切分，保留最近 5 个文件。
 * 日志目录：<userData>/logs/app-YYYY-MM-DD.log
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { createLogger, type Logger, type LogRecord, type LogSink } from '../core/safety/log.ts';
import { localDateKey } from '../core/safety/usage.ts';

const MAX_BYTES = 512 * 1024;
const MAX_FILES = 5;

export class FileLogSink implements LogSink {
  private readonly dir: string;
  private readonly now: () => Date;
  private current: string;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true });
    this.current = this.fileFor(now());
    this.prune();
  }

  get filePath(): string {
    return this.current;
  }

  write(record: LogRecord): void {
    try {
      const target = this.fileFor(this.now());
      if (target !== this.current) {
        this.current = target;
        this.prune();
      }
      appendFileSync(this.current, `${JSON.stringify(record)}\n`, 'utf8');
      if (existsSync(this.current) && statSync(this.current).size > MAX_BYTES) this.rotate();
    } catch {
      // 日志失败不影响主流程：磁盘满/权限问题只降级为无日志。
    }
  }

  private fileFor(date: Date): string {
    return path.join(this.dir, `app-${localDateKey(date)}.log`);
  }

  private rotate(): void {
    const stamp = this.now().toISOString().replace(/[:.]/g, '-');
    const rotated = path.join(this.dir, `app-${stamp}.log`);
    try {
      renameSync(this.current, rotated);
    } catch {
      return;
    }
    this.current = this.fileFor(this.now());
    this.prune();
  }

  private prune(): void {
    try {
      const files = readdirSync(this.dir)
        .filter((name) => name.startsWith('app-') && name.endsWith('.log'))
        .map((name) => {
          const full = path.join(this.dir, name);
          return { full, mtime: statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const file of files.slice(MAX_FILES)) {
        try {
          unlinkSync(file.full);
        } catch {
          /* 删除失败不阻断 */
        }
      }
    } catch {
      /* 列举失败不阻断 */
    }
  }
}

export function createFileLogger(dir: string): { logger: Logger; sink: FileLogSink } {
  const sink = new FileLogSink(dir);
  return { logger: createLogger({ sink }), sink };
}
