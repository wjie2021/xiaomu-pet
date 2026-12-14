/**
 * 本地设置（窗口位置、缩放、置顶、静音、暂停、当前外观）。
 *
 * 纯函数：把磁盘上任意 JSON 规范化为受约束的设置对象（缺字段补默认、非法值丢弃）。
 * 设置文件由宿主维护，不允许出现凭据（凭据走系统凭据存储，见 ADR-0004）。
 */
import type { AppSettings, SavedBounds } from '../../shared/state.ts';

export type { AppSettings, SavedBounds } from '../../shared/state.ts';

export const SETTINGS_VERSION = 1;
export const MIN_SCALE = 0.5;
export const MAX_SCALE = 2;
export const DEFAULT_SCALE = 1;

const FORBIDDEN_KEYS = ['apiKey', 'token', 'secret', 'password', 'authorization'];

export function defaultSettings(): AppSettings {
  return {
    version: SETTINGS_VERSION,
    skinId: null,
    scale: DEFAULT_SCALE,
    alwaysOnTop: true,
    muted: false,
    paused: false,
    bounds: null,
    bubbleOpen: false,
    modelBaseUrl: null,
    modelName: null,
    tokenBudget: null,
    sttModel: null,
    ttsModel: null,
    ttsVoice: null,
    memoryEnabled: true,
    personaStyle: 'concise',
    life: { familiarity: 0, interactions: 0 },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseBounds(value: unknown): SavedBounds | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  for (const n of [x, y, width, height]) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  }
  const w = width as number;
  const h = height as number;
  if (w <= 0 || h <= 0) return null;
  return { x: Math.round(x as number), y: Math.round(y as number), width: Math.round(w), height: Math.round(h) };
}

/**
 * 规范化设置。未知字段丢弃；出现凭据类字段时直接丢弃该字段并在返回值里标记，
 * 避免有人误把密钥写进设置文件（ADR-0004 / 治理 P6）。
 */
export function sanitizeSettings(raw: unknown): { settings: AppSettings; droppedCredentialKeys: string[] } {
  const base = defaultSettings();
  if (!isRecord(raw)) return { settings: base, droppedCredentialKeys: [] };

  const knownKeys = new Set(Object.keys(base));
  const droppedCredentialKeys = Object.keys(raw).filter(
    (key) =>
      !knownKeys.has(key) &&
      FORBIDDEN_KEYS.some((forbidden) => key.toLowerCase().includes(forbidden.toLowerCase())),
  );

  const settings: AppSettings = {
    version: SETTINGS_VERSION,
    skinId: typeof raw.skinId === 'string' && raw.skinId.length > 0 ? raw.skinId : null,
    scale: clampNumber(raw.scale, MIN_SCALE, MAX_SCALE, DEFAULT_SCALE),
    alwaysOnTop: typeof raw.alwaysOnTop === 'boolean' ? raw.alwaysOnTop : base.alwaysOnTop,
    muted: typeof raw.muted === 'boolean' ? raw.muted : base.muted,
    paused: typeof raw.paused === 'boolean' ? raw.paused : base.paused,
    bounds: parseBounds(raw.bounds),
    bubbleOpen: typeof raw.bubbleOpen === 'boolean' ? raw.bubbleOpen : base.bubbleOpen,
    modelBaseUrl: parseHttpUrl(raw.modelBaseUrl),
    modelName: typeof raw.modelName === 'string' && raw.modelName.length > 0 ? raw.modelName : null,
    tokenBudget: parseBudget(raw.tokenBudget),
    sttModel: parseOptionalString(raw.sttModel, 64),
    ttsModel: parseOptionalString(raw.ttsModel, 64),
    ttsVoice: parseOptionalString(raw.ttsVoice, 64),
    memoryEnabled: typeof raw.memoryEnabled === 'boolean' ? raw.memoryEnabled : base.memoryEnabled,
    personaStyle: raw.personaStyle === 'warm' ? 'warm' : 'concise',
    life: sanitizeLife(raw.life),
  };
  return { settings, droppedCredentialKeys };
}

function sanitizeLife(raw: unknown): { familiarity: number; interactions: number } {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const familiarity = Number(source.familiarity);
  const interactions = Number(source.interactions);
  return {
    familiarity: Number.isFinite(familiarity) ? Math.min(100, Math.max(0, Math.round(familiarity))) : 0,
    interactions: Number.isFinite(interactions) ? Math.min(1_000_000, Math.max(0, Math.floor(interactions))) : 0,
  };
}

function parseOptionalString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function parseBudget(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const budget = Math.floor(value);
  return budget > 0 ? budget : null;
}

function parseHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  return value.replace(/\/+$/, '');
}

/** 窗口尺寸 = 皮肤帧尺寸 × 缩放，四舍五入并限制在合理范围内。 */
export function windowSize(frame: { width: number; height: number }, scale: number): { width: number; height: number } {
  const safeScale = clampNumber(scale, MIN_SCALE, MAX_SCALE, DEFAULT_SCALE);
  return {
    width: Math.max(1, Math.round(frame.width * safeScale)),
    height: Math.max(1, Math.round(frame.height * safeScale)),
  };
}
