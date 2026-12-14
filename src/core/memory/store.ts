/**
 * 长期记忆（MEM-02/03）：结构化事实的确认、校验、相关性选取与失效。
 *
 * 纯逻辑、零 I/O：持久化与加密由宿主负责（src/main/memory-repository.ts）。
 * 规则（PRD §4.2）：
 * - 只有用户确认后的内容才写入；
 * - 不保存口令、支付信息、原始媒体与屏幕文字；
 * - 单轮最多注入 3 条，到期与停用不参与；
 * - 删除后不再注入（宿主负责让短期上下文失效）。
 */
import type { MemoryEntry, MemoryKind, MemoryProposal, MemoryRejectCode } from '../../shared/memory.ts';
import { MEMORY_CONTENT_MAX, MEMORY_KINDS } from '../../shared/memory.ts';

export class MemoryValidationError extends Error {
  readonly code: MemoryRejectCode;

  constructor(code: MemoryRejectCode, message: string) {
    super(message);
    this.name = 'MemoryValidationError';
    this.code = code;
  }
}

/** 口令/支付/证件等不应进入长期记忆的内容。 */
const SECRET_PATTERNS: RegExp[] = [
  /(密码|口令|密钥|api\s*key|token|secret|password|passcode)/i,
  /(银行卡|信用卡|借记卡|验证码|身份证|护照号|社保号|信用卡号)/,
  /\b\d{12,}\b/, // 长数字串：卡号/账号
];

export interface MemoryStoreState {
  version: 1;
  entries: MemoryEntry[];
}

export interface MemoryStoreOptions {
  now?: () => Date;
  newId?: () => string;
}

const MAX_ENTRIES = 200;
const DEFAULT_LIMIT = 3;

export class MemoryStore {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private entries: MemoryEntry[];
  private enabled: boolean;

  constructor(state: Partial<MemoryStoreState> | null = null, options: MemoryStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => globalThis.crypto.randomUUID());
    this.entries = Array.isArray(state?.entries) ? state!.entries.filter(isValidEntry) : [];
    this.enabled = true;
  }

  /** 从序列化状态恢复（宿主解密后调用）。 */
  load(state: Partial<MemoryStoreState> | null): void {
    this.entries = Array.isArray(state?.entries) ? state!.entries.filter(isValidEntry) : [];
  }

  toJSON(): MemoryStoreState {
    return { version: 1, entries: this.entries.map((entry) => ({ ...entry })) };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** 校验并生成一条待确认记忆（不写入）。 */
  propose(kind: string, content: string, hint?: string): MemoryProposal {
    const validated = this.validate(kind, content);
    return {
      ...validated,
      ...(hint ? { hint: hint.slice(0, 60) } : {}),
    };
  }

  /**
   * 查找与候选内容冲突的已有记忆（同类、关键词重叠或一方包含另一方）。
   * 确认替换时展示前后差异（MEM-02 冲突处理）。
   */
  findConflict(kind: string, content: string): MemoryEntry | null {
    const normalizedKind = (MEMORY_KINDS as readonly string[]).includes(kind) ? (kind as MemoryKind) : 'fact';
    const candidate = normalizeContent(content);
    if (!candidate) return null;
    const candidateTokens = new Set(tokenize(candidate).filter((token) => token.length >= 2));
    for (const entry of this.entries) {
      if (!entry.enabled || entry.kind !== normalizedKind) continue;
      const existing = normalizeContent(entry.content);
      if (!existing) continue;
      if (existing.includes(candidate) || candidate.includes(existing)) return { ...entry };
      const existingTokens = new Set(tokenize(existing).filter((token) => token.length >= 2));
      if (candidateTokens.size === 0 || existingTokens.size === 0) continue;
      let overlap = 0;
      for (const token of candidateTokens) if (existingTokens.has(token)) overlap += 1;
      const union = candidateTokens.size + existingTokens.size - overlap;
      // 0.4 的阈值：中文二元组对短句足够敏感；误判只会多展示一次「替换确认」，由用户决定。
      if (union > 0 && overlap / union >= 0.4) return { ...entry };
    }
    return null;
  }

  /** 用户确认后写入。 */
  add(proposal: MemoryProposal): MemoryEntry {
    const validated = this.propose(proposal.kind, proposal.content, proposal.hint);
    const now = this.now().toISOString();
    const entry: MemoryEntry = {
      id: this.newId(),
      kind: validated.kind,
      content: validated.content,
      source: 'user-confirmed',
      createdAt: now,
      updatedAt: now,
      enabled: true,
    };
    this.entries = [...this.entries, entry].slice(-MAX_ENTRIES);
    return { ...entry };
  }

  list(): MemoryEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  /** 可用的记忆（启用、未到期、全局开启）。 */
  active(now: Date = this.now()): MemoryEntry[] {
    if (!this.enabled) return [];
    const stamp = now.getTime();
    return this.entries.filter((entry) => {
      if (!entry.enabled) return false;
      if (!entry.expiresAt) return true;
      const expires = Date.parse(entry.expiresAt);
      return Number.isNaN(expires) || expires > stamp;
    });
  }

  /**
   * 按与本轮问题的相关性挑选记忆（单轮最多 limit 条，默认 3）。
   * 简单关键词重叠打分：不依赖外部检索服务，结果可解释。
   */
  relevant(query: string, limit = DEFAULT_LIMIT): MemoryEntry[] {
    const candidates = this.active();
    if (candidates.length === 0) return [];
    const queryTokens = tokenize(query);
    const scored = candidates.map((entry) => ({
      entry,
      score: scoreEntry(entry, queryTokens),
    }));
    scored.sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt));
    return scored.slice(0, Math.max(0, limit)).map((item) => ({ ...item.entry }));
  }

  update(id: string, content: string): MemoryEntry {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) throw new MemoryValidationError('not_found', '记忆不存在');
    const validated = this.validate(entry.kind, content, id);
    entry.content = validated.content;
    entry.updatedAt = this.now().toISOString();
    return { ...entry };
  }

  setActive(id: string, enabled: boolean): MemoryEntry {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) throw new MemoryValidationError('not_found', '记忆不存在');
    entry.enabled = enabled;
    entry.updatedAt = this.now().toISOString();
    return { ...entry };
  }

  remove(id: string): boolean {
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    return this.entries.length !== before;
  }

  clear(): number {
    const count = this.entries.length;
    this.entries = [];
    return count;
  }

  private validate(kind: string, content: string, excludeId?: string): { kind: MemoryKind; content: string } {
    const normalizedKind = (MEMORY_KINDS as readonly string[]).includes(kind) ? (kind as MemoryKind) : 'fact';
    const normalized = normalizeContent(content);
    if (!normalized) throw new MemoryValidationError('empty', '记忆内容不能为空');
    if (normalized.length > MEMORY_CONTENT_MAX) {
      throw new MemoryValidationError('too_long', `记忆内容请控制在 ${MEMORY_CONTENT_MAX} 字以内`);
    }
    if (SECRET_PATTERNS.some((pattern) => pattern.test(normalized))) {
      throw new MemoryValidationError('secret', '这类信息（口令/支付/证件）不会被写入长期记忆');
    }
    if (!this.enabled) throw new MemoryValidationError('disabled', '长期记忆已关闭，先开启再保存');
    if (
      this.entries.some(
        (entry) => entry.id !== excludeId && entry.enabled && normalizeContent(entry.content) === normalized,
      )
    ) {
      throw new MemoryValidationError('duplicate', '已经保存过相同内容');
    }
    return { kind: normalizedKind, content: normalized };
  }
}

function normalizeContent(content: string): string {
  return content.replace(/\s+/g, ' ').trim();
}

function isValidEntry(value: unknown): value is MemoryEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<MemoryEntry>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.content === 'string' &&
    entry.content.length > 0 &&
    entry.content.length <= MEMORY_CONTENT_MAX &&
    typeof entry.kind === 'string' &&
    (MEMORY_KINDS as readonly string[]).includes(entry.kind) &&
    typeof entry.createdAt === 'string' &&
    typeof entry.updatedAt === 'string' &&
    typeof entry.enabled === 'boolean'
  );
}

function tokenize(text: string): string[] {
  const segments = text
    .toLowerCase()
    .split(/[\s，。！？、,.!?；;：:（）()【】\[\]"'“”/\\|-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  const tokens = new Set<string>();
  for (const segment of segments) {
    if (!/[\u4e00-\u9fff]/.test(segment)) {
      if (segment.length >= 2) tokens.add(segment);
      continue;
    }
    // 中文没有空格：同时收集字与二元组，保证「导出视频」这类短语能命中。
    for (const char of segment) tokens.add(char);
    for (let index = 0; index < segment.length - 1; index += 1) {
      tokens.add(segment.slice(index, index + 2));
    }
  }
  return [...tokens];
}

function scoreEntry(entry: MemoryEntry, queryTokens: string[]): number {
  const content = entry.content.toLowerCase();
  let score = 0;
  for (const token of queryTokens) {
    // 单字权重低，二元组/英文词权重高，减少「的/了」这类噪声。
    const weight = token.length >= 2 ? 2 : 0.2;
    if (content.includes(token)) score += weight;
  }
  if (entry.kind === 'preference' || entry.kind === 'nickname') score += 0.5;
  return score;
}
