/**
 * 设置文件读写（主进程唯一碰文件系统的地方之一）。
 * 读取时规范化为受约束设置；写入用临时文件 + rename，避免半截文件。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sanitizeSettings, type AppSettings } from '../core/host/settings.ts';

export class SettingsStore {
  private readonly file: string;
  private current: AppSettings;
  private droppedCredentialKeys: string[] = [];

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'settings.json');
    this.current = this.load();
  }

  get filePath(): string {
    return this.file;
  }

  get(): AppSettings {
    return { ...this.current };
  }

  /** 记录本次加载时被丢弃的凭据字段，宿主可提示用户不要把密钥写进设置文件。 */
  get droppedCredentials(): string[] {
    return [...this.droppedCredentialKeys];
  }

  patch(partial: Partial<AppSettings>): AppSettings {
    const merged = sanitizeSettings({ ...this.current, ...partial }).settings;
    this.current = merged;
    this.save();
    return this.get();
  }

  save(): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.current, null, 2)}\n`, 'utf8');
    renameSync(temp, this.file);
  }

  private load(): AppSettings {
    if (!existsSync(this.file)) return sanitizeSettings(null).settings;
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      const { settings, droppedCredentialKeys } = sanitizeSettings(raw);
      this.droppedCredentialKeys = droppedCredentialKeys;
      return settings;
    } catch (error) {
      // 设置文件损坏：用默认值继续启动，不阻断用户使用桌宠。
      console.warn(`[settings] 读取失败，改用默认设置：${(error as Error).message}`);
      return sanitizeSettings(null).settings;
    }
  }
}
