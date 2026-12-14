/**
 * 对话相关的跨进程 DTO（气泡 UI 与宿主共享）。
 * 只放类型：正文只在内存与 IPC 中流转，不落盘、不进日志（治理 P3）。
 */
import type { DailyUsage } from './usage.ts';

export type TranscriptRole = 'user' | 'assistant' | 'error' | 'system';

/** 已确认、等待随下一条消息发送的截图（只在主进程内存里）。 */
export interface ImageAttachment {
  capturedAt: string;
  sourceLabel: string;
  width: number;
  height: number;
}

export interface TranscriptEntry {
  id: string;
  role: TranscriptRole;
  text: string;
  turnId: string;
  final: boolean;
  modelId?: string;
  errorCode?: string;
  retryable?: boolean;
  at: number;
  /** 本轮是否使用了截图，以及截图元数据（不含图像数据）。 */
  withImage?: boolean;
  imageCapturedAt?: string;
  imageSourceLabel?: string;
}

export interface UsageSummary {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface ChatStatus {
  modelId: string;
  /** true 表示当前是本地模拟服务，回答不是真实模型输出（R-07）。 */
  isMock: boolean;
  /** 模拟服务的原因/提示（例如「未配置密钥」），可直接展示给用户。 */
  modelNote: string | null;
  baseUrl: string | null;
  modelName: string | null;
  hasApiKey: boolean;
  active: boolean;
  paused: boolean;
  turnId: string | null;
  lastError: { code: string; message: string; retryable: boolean } | null;
  usage: UsageSummary;
  contextTurns: number;
  lastUserText: string | null;
  canRetry: boolean;
  /** 本地每日预算（null = 不限制）。 */
  tokenBudget: number | null;
  /** 今日累计用量（只含计数，不含正文）。 */
  today: DailyUsage;
  /** 已确认、待随下一条消息发送的截图；null 表示纯文字。 */
  pendingImage: ImageAttachment | null;
  /** 上一张截图的文字摘要（不含图像），新会话/空闲到期后清空。 */
  lastVisionSummary: { capturedAt: string; sourceLabel: string; text: string } | null;
  /** 最近一次请求形状（供诊断与 A12 载荷检查，不含正文）。 */
  lastRequest: { hasImage: boolean; messageCount: number; systemCount: number; memoryCount: number } | null;
  /** 被上下文预算裁掉的更早对话摘要（只含用户短句）。 */
  contextSummary: string;
  transcript: TranscriptEntry[];
}

export interface ModelConfigInput {
  baseUrl: string;
  model: string;
  /** 空字符串表示「不修改已保存的密钥」。 */
  apiKey: string;
}

export interface ModelConfigView {
  baseUrl: string | null;
  model: string | null;
  hasApiKey: boolean;
  encryptionAvailable: boolean;
}

/** 对话服务尚未装配完成时的占位状态（宿主启动早期会用到）。 */
export function createEmptyChatStatus(): ChatStatus {
  return {
    modelId: 'uninitialized',
    isMock: true,
    modelNote: null,
    baseUrl: null,
    modelName: null,
    hasApiKey: false,
    active: false,
    paused: false,
    turnId: null,
    lastError: null,
    usage: {},
    contextTurns: 0,
    lastUserText: null,
    canRetry: false,
    tokenBudget: null,
    today: {
      date: '',
      calls: 0,
      successes: 0,
      failures: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      unknownUsageCalls: 0,
    },
    pendingImage: null,
    lastVisionSummary: null,
    lastRequest: null,
    contextSummary: '',
    transcript: [],
  };
}
