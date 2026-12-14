/**
 * 模型密钥存储（ADR-0004 / 治理 P6）。
 *
 * - 密钥只经 Electron `safeStorage` 加密后落盘，文件里只有密文；
 * - 系统不支持加密时**拒绝保存**，绝不退化为明文；
 * - 密钥不进设置文件、不进日志、不进渲染进程；渲染进程只能看到「有没有密钥」。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';

interface StoredSecret {
  version: 1;
  kind: 'safeStorage';
  data: string;
}

export class CredentialStore {
  private readonly file: string;
  private cached: string | null | undefined;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'credential.bin');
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

  hasApiKey(): boolean {
    return this.getApiKey() !== null;
  }

  getApiKey(): string | null {
    if (this.cached !== undefined) return this.cached;
    this.cached = this.load();
    return this.cached;
  }

  setApiKey(apiKey: string): void {
    if (!apiKey) throw new Error('密钥为空');
    if (!this.encryptionAvailable()) {
      throw new Error('系统凭据存储不可用，拒绝以明文保存密钥');
    }
    const data = safeStorage.encryptString(apiKey).toString('base64');
    const secret: StoredSecret = { version: 1, kind: 'safeStorage', data };
    writeFileSync(this.file, `${JSON.stringify(secret)}\n`, 'utf8');
    this.cached = apiKey;
  }

  clear(): void {
    this.cached = null;
    if (existsSync(this.file)) rmSync(this.file, { force: true });
  }

  private load(): string | null {
    if (!existsSync(this.file)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredSecret>;
      if (raw.version !== 1 || raw.kind !== 'safeStorage' || typeof raw.data !== 'string') return null;
      return safeStorage.decryptString(Buffer.from(raw.data, 'base64'));
    } catch (error) {
      // 密文损坏或换机后无法解密：当作「没有密钥」，不阻断启动，也不退回明文。
      console.warn(`[credentials] 无法解密已保存的密钥：${(error as Error).message}`);
      return null;
    }
  }
}
