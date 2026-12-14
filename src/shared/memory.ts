/**
 * 长期记忆的跨进程 DTO（W-21）。
 * 只包含结构化事实；不包含截图、音频、原始对话或凭据。
 */
export type MemoryKind = 'nickname' | 'preference' | 'goal' | 'fact';

export const MEMORY_KINDS: MemoryKind[] = ['nickname', 'preference', 'goal', 'fact'];

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  nickname: '称呼',
  preference: '表达偏好',
  goal: '持续目标',
  fact: '其他事实',
};

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  content: string;
  /** 来源类型：只接受用户确认过的记忆（V0.4）。 */
  source: 'user-confirmed';
  createdAt: string;
  updatedAt: string;
  /** 可选到期时间（ISO）；到期后不再使用。 */
  expiresAt?: string;
  enabled: boolean;
}

/** 待用户确认的记忆卡片（此时还没有写入长期记忆）。 */
export interface MemoryProposal {
  kind: MemoryKind;
  content: string;
  /** 触发这句话的来源（只存用户原话的短标签，不存整句上下文）。 */
  hint?: string;
  /** 与已有记忆冲突时，确认后替换旧条目（展示前后差异，MEM-02）。 */
  replaces?: { id: string; content: string };
}

export interface MemoryStatus {
  enabled: boolean;
  total: number;
  active: number;
  pending: MemoryProposal | null;
  /** 加密存储是否可用；不可用时长期记忆只在本次会话有效。 */
  storageEncrypted: boolean;
}

/** 记忆校验失败原因（直接映射成可读提示）。 */
export type MemoryRejectCode =
  | 'empty'
  | 'too_long'
  | 'secret'
  | 'duplicate'
  | 'disabled'
  | 'not_found';

export const MEMORY_CONTENT_MAX = 200;
