/**
 * 内存皮肤注册表（core 层，不读盘）。
 * 宿主负责从磁盘加载清单、校验后注入；测试可直接注入内存构造的皮肤。
 */
import type { ValidatedSkin } from '../../shared/skin.ts';

export interface SkinRegistry {
  current(): ValidatedSkin;
  currentId(): string;
  get(skinId: string): ValidatedSkin | undefined;
  setCurrent(skinId: string): boolean;
  list(): string[];
  /** 动态加入导入的外观（宿主在运行时新增）。 */
  add(skin: ValidatedSkin): boolean;
  /** 移除用户外观；不允许移除最后一个外观。 */
  remove(skinId: string): boolean;
}

export class InMemorySkinRegistry implements SkinRegistry {
  private readonly skins = new Map<string, ValidatedSkin>();
  private currentSkinId: string | null = null;

  constructor(skins: ValidatedSkin[], currentId?: string) {
    if (skins.length === 0) {
      throw new Error('skin registry needs at least one skin');
    }
    for (const skin of skins) {
      this.skins.set(skin.manifest.id, skin);
    }
    const preferred = currentId ?? skins[0]!.manifest.id;
    if (!this.skins.has(preferred)) {
      throw new Error(`unknown current skin: ${preferred}`);
    }
    this.currentSkinId = preferred;
  }

  current(): ValidatedSkin {
    const id = this.currentSkinId;
    if (id === null) throw new Error('no current skin');
    const skin = this.skins.get(id);
    if (!skin) throw new Error(`current skin disappeared: ${id}`);
    return skin;
  }

  currentId(): string {
    if (this.currentSkinId === null) throw new Error('no current skin');
    return this.currentSkinId;
  }

  get(skinId: string): ValidatedSkin | undefined {
    return this.skins.get(skinId);
  }

  setCurrent(skinId: string): boolean {
    if (!this.skins.has(skinId)) return false;
    this.currentSkinId = skinId;
    return true;
  }

  add(skin: ValidatedSkin): boolean {
    const id = skin.manifest.id;
    if (this.skins.has(id)) return false;
    this.skins.set(id, skin);
    return true;
  }

  remove(skinId: string): boolean {
    if (this.skins.size <= 1) return false;
    if (!this.skins.has(skinId)) return false;
    this.skins.delete(skinId);
    if (this.currentSkinId === skinId) {
      const fallback = this.skins.keys().next().value;
      if (!fallback) return false;
      this.currentSkinId = fallback;
    }
    return true;
  }

  list(): string[] {
    return [...this.skins.keys()];
  }
}
