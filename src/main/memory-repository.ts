/**
 * 长期记忆的加密持久化（MEM-02/03）。
 *
 * - 只有用户确认的条目才会被写入；
 * - 使用 Electron safeStorage 加密后落盘（memory.bin），文件中没有明文内容；
 * - 系统不支持加密时拒绝写入，长期记忆只在本会话生效（宿主提示用户）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { MemoryStoreState } from '../core/memory/store.ts';

interface StoredMemoryFile {
  version: 1;
  kind: 'safeStorage';
  data: string;
}

export class MemoryRepository {
  private readonly file: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'memory.bin');
  }

  get filePath(): string {
    return this.file;
  }

  encryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  load(): MemoryStoreState | null {
    if (!existsSync(this.file)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredMemoryFile>;
      if (raw.version !== 1 || raw.kind !== 'safeStorage' || typeof raw.data !== 'string') return null;
      const plain = safeStorage.decryptString(Buffer.from(raw.data, 'base64'));
      const parsed = JSON.parse(plain) as Partial<MemoryStoreState>;
      return Array.isArray(parsed.entries) ? { version: 1, entries: parsed.entries } : null;
    } catch (error) {
      console.warn(`[memory] 读取失败（按空记忆处理）：${(error as Error).message}`);
      return null;
    }
  }

  /** 返回是否写入成功；加密不可用时返回 false，不落明文。 */
  save(state: MemoryStoreState): boolean {
    if (!this.encryptionAvailable()) return false;
    const encrypted = safeStorage.encryptString(JSON.stringify(state)).toString('base64');
    const payload: StoredMemoryFile = { version: 1, kind: 'safeStorage', data: encrypted };
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, `${JSON.stringify(payload)}\n`, 'utf8');
    renameSync(temp, this.file);
    return true;
  }

  clear(): void {
    if (existsSync(this.file)) writeFileSync(this.file, '', 'utf8');
  }
}
