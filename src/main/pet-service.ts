/**
 * 主进程的宠物服务：持有表现层运行时，向窗口广播快照。
 * 渲染进程只负责画，所有决策（说什么、做什么动作）都在这里。
 */
import type { Capabilities, PetEvent, XmCommand } from '../shared/protocol.ts';
import type { PetSnapshot } from '../shared/state.ts';
import { PetRuntime } from '../core/pet/runtime.ts';
import { InMemorySkinRegistry } from '../core/pet/registry.ts';
import type { ValidatedSkin } from '../shared/skin.ts';

export interface PetServiceOptions {
  skins: ValidatedSkin[];
  currentSkinId?: string;
}

export class PetService {
  readonly runtime: PetRuntime;
  private readonly registry: InMemorySkinRegistry;

  constructor(options: PetServiceOptions) {
    if (options.skins.length === 0) throw new Error('PetService needs at least one valid skin');
    this.registry = new InMemorySkinRegistry(options.skins, options.currentSkinId);
    this.runtime = new PetRuntime({ skins: this.registry });
  }

  startTurn(turnId: string): void {
    this.runtime.beginTurn(turnId);
  }

  endTurn(): void {
    this.runtime.endTurn();
  }

  dispatch(command: unknown): PetEvent[] {
    return this.runtime.applyCommand(command);
  }

  advance(): PetEvent[] {
    return this.runtime.advance();
  }

  snapshot(): PetSnapshot {
    return this.runtime.snapshot();
  }

  capabilities(): Capabilities {
    return this.runtime.getCapabilities();
  }

  setMuted(muted: boolean): PetEvent[] {
    return this.runtime.setMuted(muted);
  }

  setPaused(paused: boolean): PetEvent[] {
    return this.runtime.setPaused(paused);
  }

  switchSkin(skinId: string): { ok: boolean; events: PetEvent[] } {
    const events = this.runtime.applyCommand({
      version: 1,
      commandId: `skin-${Date.now()}`,
      turnId: this.runtime.currentTurnId() ?? 'host',
      type: 'loadSkin',
      payload: { validatedSkinId: skinId },
    });
    return { ok: events.some((event) => event.type === 'skinLoaded'), events };
  }

  currentSkin(): ValidatedSkin {
    return this.registry.current();
  }

  skins(): ValidatedSkin[] {
    return this.registry.list().map((id) => this.registry.get(id)!);
  }

  /** 运行时加入导入的外观（SKIN-01）。 */
  addSkin(skin: ValidatedSkin): boolean {
    return this.registry.add(skin);
  }

  /** 删除用户外观；当前外观被删时自动切到下一个。 */
  removeSkin(skinId: string): boolean {
    return this.registry.remove(skinId);
  }
}

export type { XmCommand };
