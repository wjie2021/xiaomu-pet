/**
 * 小沐表现层命令契约 v1（W-02 产物，文档见 docs/protocol-v1.md）。
 *
 * 约束：
 * - 每条命令都带 version / commandId / turnId / type；
 * - 重复 commandId 不重复执行（幂等）；
 * - 只接受仍有效的轮次，过期轮次的命令被拒绝；
 * - 动作名由外观能力决定，模型建议必须先映射再下发。
 */
export const PROTOCOL_VERSION = 1;

export const COMMAND_TYPES = [
  'getCapabilities',
  'playAction',
  'showBubble',
  'speak',
  'playSound',
  'stop',
  'loadSkin',
] as const;

export type CommandType = (typeof COMMAND_TYPES)[number];

export type ActionPriority = 'low' | 'normal' | 'high';

export interface CommandBase<T extends CommandType, P> {
  version: number;
  commandId: string;
  turnId: string;
  type: T;
  payload: P;
}

export interface GetCapabilitiesPayload {
  skinId?: string;
}

export interface PlayActionPayload {
  name: string;
  priority?: ActionPriority;
}

export interface ShowBubblePayload {
  text: string;
  sequence: number;
  final: boolean;
}

export interface SpeakPayload {
  audioRef: string;
  /** 分句播报时的句子序号，仅用于字幕对齐与调试。 */
  sentence?: number;
}

export interface PlaySoundPayload {
  soundId: string;
}

export type StopReason = 'user' | 'turn-cancelled' | 'pause' | 'shutdown' | 'error';

export interface StopPayload {
  reason: StopReason;
}

export interface LoadSkinPayload {
  validatedSkinId: string;
}

export type XmCommand =
  | CommandBase<'getCapabilities', GetCapabilitiesPayload>
  | CommandBase<'playAction', PlayActionPayload>
  | CommandBase<'showBubble', ShowBubblePayload>
  | CommandBase<'speak', SpeakPayload>
  | CommandBase<'playSound', PlaySoundPayload>
  | CommandBase<'stop', StopPayload>
  | CommandBase<'loadSkin', LoadSkinPayload>;

export type CommandOf<T extends CommandType> = Extract<XmCommand, { type: T }>;

/** 表现层错误码：宿主与对话编排据此降级，不做静默失败。 */
export const ERROR_CODES = [
  'unsupported_action',
  'unknown_action',
  'stale_turn',
  'duplicate_command',
  'invalid_payload',
  'unsupported_version',
  'skin_load_failed',
  'skin_incompatible',
  'audio_unavailable',
  'muted',
  'paused',
  'tick_failed',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface Capabilities {
  version: number;
  skinId: string;
  actions: string[];
  sounds: string[];
  supportsLipSync: boolean;
  supportsSound: boolean;
  framesPerAction: Record<string, number>;
}

export type PetEvent =
  | { type: 'capabilities'; capabilities: Capabilities }
  | { type: 'actionStarted'; turnId: string; action: string }
  | { type: 'actionFinished'; turnId: string; action: string }
  | { type: 'bubbleUpdated'; turnId: string; text: string; sequence: number; final: boolean }
  | { type: 'speechStarted'; turnId: string; audioRef: string }
  | { type: 'speechEnded'; turnId: string; audioRef: string }
  | { type: 'soundPlayed'; turnId: string; soundId: string }
  | { type: 'skinLoaded'; skinId: string; previousSkinId: string | null }
  | { type: 'stopped'; turnId: string; reason: StopReason }
  | { type: 'clicked'; turnId: string | null }
  | { type: 'failed'; turnId: string | null; code: ErrorCode; detail?: string };

export interface ValidationFailure {
  ok: false;
  code: ErrorCode;
  detail: string;
}

export interface ValidationSuccess {
  ok: true;
  command: XmCommand;
}

export type ValidationResult = ValidationSuccess | ValidationFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

const STOP_REASONS: readonly StopReason[] = ['user', 'turn-cancelled', 'pause', 'shutdown', 'error'];
const PRIORITIES: readonly ActionPriority[] = ['low', 'normal', 'high'];

/**
 * 校验一条来自对话编排（或测试替身）的命令。
 * 只做契约层校验，不判断动作是否被当前外观支持——那属于运行时能力检查。
 */
export function validateCommand(raw: unknown): ValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, code: 'invalid_payload', detail: 'command must be an object' };
  }
  const { version, commandId, turnId, type, payload } = raw;
  if (version !== PROTOCOL_VERSION) {
    return { ok: false, code: 'unsupported_version', detail: `expected version ${PROTOCOL_VERSION}` };
  }
  if (!nonEmptyString(commandId) || !nonEmptyString(turnId) || !nonEmptyString(type)) {
    return { ok: false, code: 'invalid_payload', detail: 'commandId / turnId / type are required' };
  }
  if (!COMMAND_TYPES.includes(type as CommandType)) {
    return { ok: false, code: 'invalid_payload', detail: `unknown command type: ${type}` };
  }
  if (!isRecord(payload)) {
    return { ok: false, code: 'invalid_payload', detail: 'payload must be an object' };
  }

  const commandType = type as CommandType;
  switch (commandType) {
    case 'getCapabilities':
      return {
        ok: true,
        command: makeCommand('getCapabilities', turnId, commandId, payload as GetCapabilitiesPayload),
      };
    case 'playAction': {
      if (!nonEmptyString(payload.name)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.name is required' };
      }
      if (payload.priority !== undefined && !PRIORITIES.includes(payload.priority as ActionPriority)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.priority must be low|normal|high' };
      }
      return {
        ok: true,
        command: makeCommand('playAction', turnId, commandId, {
          name: payload.name,
          priority: payload.priority as ActionPriority | undefined,
        }),
      };
    }
    case 'showBubble': {
      if (typeof payload.text !== 'string') {
        return { ok: false, code: 'invalid_payload', detail: 'payload.text must be a string' };
      }
      if (typeof payload.sequence !== 'number' || !Number.isInteger(payload.sequence)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.sequence must be an integer' };
      }
      if (typeof payload.final !== 'boolean') {
        return { ok: false, code: 'invalid_payload', detail: 'payload.final must be a boolean' };
      }
      return {
        ok: true,
        command: makeCommand('showBubble', turnId, commandId, {
          text: payload.text,
          sequence: payload.sequence,
          final: payload.final,
        }),
      };
    }
    case 'speak': {
      if (!nonEmptyString(payload.audioRef)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.audioRef is required' };
      }
      return {
        ok: true,
        command: makeCommand('speak', turnId, commandId, {
          audioRef: payload.audioRef,
          ...(typeof payload.sentence === 'number' ? { sentence: payload.sentence } : {}),
        }),
      };
    }
    case 'playSound': {
      if (!nonEmptyString(payload.soundId)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.soundId is required' };
      }
      return {
        ok: true,
        command: makeCommand('playSound', turnId, commandId, { soundId: payload.soundId }),
      };
    }
    case 'stop': {
      if (!STOP_REASONS.includes(payload.reason as StopReason)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.reason is invalid' };
      }
      return {
        ok: true,
        command: makeCommand('stop', turnId, commandId, { reason: payload.reason as StopReason }),
      };
    }
    case 'loadSkin': {
      if (!nonEmptyString(payload.validatedSkinId)) {
        return { ok: false, code: 'invalid_payload', detail: 'payload.validatedSkinId is required' };
      }
      return {
        ok: true,
        command: makeCommand('loadSkin', turnId, commandId, { validatedSkinId: payload.validatedSkinId }),
      };
    }
    default:
      return { ok: false, code: 'invalid_payload', detail: 'unreachable' };
  }
}

/** 便捷构造函数：测试替身与真实编排都用它生成命令。 */
export function makeCommand<T extends CommandType>(
  type: T,
  turnId: string,
  commandId: string,
  payload: CommandOf<T>['payload'],
): CommandOf<T> {
  return { version: PROTOCOL_VERSION, commandId, turnId, type, payload } as CommandOf<T>;
}
