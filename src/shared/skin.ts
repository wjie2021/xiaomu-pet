/**
 * 皮肤包规格与校验（W-05，规则见 PRD §5 与 ADR-0003）。
 *
 * 只做声明式资源校验：清单 + 相对路径 PNG 序列，不允许脚本、远程 URL、绝对路径。
 */
export type SkinLoop = 'loop' | 'once' | 'hold';

export interface SkinAction {
  frames: string[];
  /** 单动作覆盖清单级 fps。 */
  fps?: number;
  /** 单动作覆盖循环规则；缺省 loop。 */
  loop?: SkinLoop;
}

export interface SkinSound {
  file: string;
}

export interface SkinManifest {
  skinVersion: number;
  id: string;
  name: string;
  author: string;
  license: string;
  preview: string;
  frameSize: { width: number; height: number };
  anchor: { x: number; y: number };
  fps: number;
  scale?: number;
  actions: Record<string, SkinAction>;
  sounds?: Record<string, SkinSound>;
}

export interface ValidatedSkin {
  manifest: SkinManifest;
  /** 规范化后的资源根目录（由调用方提供，core 不读盘）。 */
  rootDir: string;
  actions: string[];
  missingRecommended: string[];
}

export const SKIN_VERSION = 1;
export const SUPPORTED_SKIN_VERSIONS = [1] as const;
export const REQUIRED_ACTIONS = ['idle'] as const;
export const RECOMMENDED_ACTIONS = [
  'listen',
  'think',
  'speak',
  'nod',
  'error',
  'rest',
  'stretch',
  'look',
] as const;

export const SKIN_LIMITS = {
  maxManifestBytes: 256 * 1024,
  maxFramesPerAction: 600,
  maxTotalFrames: 2000,
  maxFrameBytes: 2 * 1024 * 1024,
  maxDimension: 4096,
} as const;

/** 首页/设置里列出的外观条目（不含预览图数据，按需单独取）。 */
export interface SkinLibraryEntry {
  id: string;
  name: string;
  author: string;
  license: string;
  builtin: boolean;
}

export type SkinErrorCode =
  | 'manifest_unreadable'
  | 'manifest_invalid'
  | 'skin_version_unsupported'
  | 'missing_required_action'
  | 'no_frames'
  | 'frame_limit_exceeded'
  | 'unsafe_asset_path'
  | 'unsupported_asset_type'
  | 'asset_missing'
  | 'asset_too_large';

export interface SkinValidationFailure {
  ok: false;
  code: SkinErrorCode;
  detail: string;
}

export interface SkinValidationSuccess {
  ok: true;
  skin: ValidatedSkin;
}

export type SkinValidationResult = SkinValidationFailure | SkinValidationSuccess;

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_ACTION = /^[a-z][a-z0-9_]{0,31}$/;
const SAFE_FILE = /^[A-Za-z0-9._\-/]+$/;
const IMAGE_EXT = /\.(png|webp)$/i;
const AUDIO_EXT = /\.(wav|ogg|mp3)$/i;

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && Number.isInteger(value)
    ? value
    : null;
}

function normalizeRelative(dir: string, rel: string): string {
  return `${dir.replace(/[\\/]+$/, '')}/${rel}`.replace(/\\/g, '/');
}

/**
 * 校验并规范化皮肤清单。
 * `availableFiles` 提供资源存在性检查（导入流程与测试用）；缺省时只做结构、路径与版本校验。
 */
export function validateSkin(
  raw: unknown,
  options: { rootDir?: string; availableFiles?: Set<string> } = {},
): SkinValidationResult {
  const root = options.rootDir ?? '.';
  const manifest = asObject(raw);
  if (!manifest) {
    return { ok: false, code: 'manifest_invalid', detail: 'manifest must be an object' };
  }

  const skinVersion = asPositiveInt(manifest.skinVersion);
  if (skinVersion === null) {
    return { ok: false, code: 'manifest_invalid', detail: 'skinVersion must be a positive integer' };
  }
  if (!(SUPPORTED_SKIN_VERSIONS as readonly number[]).includes(skinVersion)) {
    return {
      ok: false,
      code: 'skin_version_unsupported',
      detail: `skinVersion ${skinVersion} is not supported (expect ${SKIN_VERSION})`,
    };
  }

  const id = asString(manifest.id);
  if (!id || !SAFE_ID.test(id)) {
    return { ok: false, code: 'manifest_invalid', detail: 'id must match ^[a-z0-9][a-z0-9._-]{0,63}$' };
  }
  for (const key of ['name', 'author', 'license', 'preview'] as const) {
    if (!asString(manifest[key])) {
      return { ok: false, code: 'manifest_invalid', detail: `${key} is required` };
    }
  }

  const frameSize = asObject(manifest.frameSize);
  const width = asPositiveInt(frameSize?.width);
  const height = asPositiveInt(frameSize?.height);
  if (width === null || height === null || width > SKIN_LIMITS.maxDimension || height > SKIN_LIMITS.maxDimension) {
    return {
      ok: false,
      code: 'manifest_invalid',
      detail: `frameSize.width/height must be positive integers within ${SKIN_LIMITS.maxDimension}`,
    };
  }
  const anchor = asObject(manifest.anchor);
  const anchorX = typeof anchor?.x === 'number' ? anchor.x : null;
  const anchorY = typeof anchor?.y === 'number' ? anchor.y : null;
  if (anchorX === null || anchorY === null) {
    return { ok: false, code: 'manifest_invalid', detail: 'anchor.x/anchor.y must be numbers' };
  }

  const fps = asPositiveInt(manifest.fps);
  if (fps === null || fps > 60) {
    return { ok: false, code: 'manifest_invalid', detail: 'fps must be an integer in 1..60' };
  }

  const previewRel = asString(manifest.preview)!;
  const previewProblem = checkAssetPath(previewRel);
  if (previewProblem) {
    return { ok: false, code: previewProblem.code, detail: `preview: ${previewProblem.detail}` };
  }
  if (options.availableFiles && !options.availableFiles.has(normalizeRelative(root, previewRel))) {
    return { ok: false, code: 'asset_missing', detail: `missing preview asset: ${previewRel}` };
  }

  const actionsRaw = asObject(manifest.actions);
  if (!actionsRaw) {
    return { ok: false, code: 'manifest_invalid', detail: 'actions must be an object' };
  }

  const actions: Record<string, SkinAction> = {};
  let totalFrames = 0;
  for (const [name, value] of Object.entries(actionsRaw)) {
    if (!SAFE_ACTION.test(name)) {
      return { ok: false, code: 'manifest_invalid', detail: `unsafe action name: ${name}` };
    }
    const action = asObject(value);
    const framesRaw = action?.frames;
    if (!Array.isArray(framesRaw) || framesRaw.length === 0) {
      return { ok: false, code: 'no_frames', detail: `action "${name}" needs at least one frame` };
    }
    if (framesRaw.length > SKIN_LIMITS.maxFramesPerAction) {
      return {
        ok: false,
        code: 'frame_limit_exceeded',
        detail: `action "${name}" exceeds ${SKIN_LIMITS.maxFramesPerAction} frames`,
      };
    }
    const frames: string[] = [];
    for (const frame of framesRaw) {
      const rel = asString(frame);
      if (!rel) {
        return { ok: false, code: 'manifest_invalid', detail: `action "${name}" has a non-string frame` };
      }
      const problem = checkAssetPath(rel);
      if (problem) {
        return { ok: false, code: problem.code, detail: `action "${name}": ${problem.detail}` };
      }
      if (options.availableFiles && !options.availableFiles.has(normalizeRelative(root, rel))) {
        return { ok: false, code: 'asset_missing', detail: `missing frame asset: ${rel}` };
      }
      frames.push(rel);
      totalFrames += 1;
    }
    const actionFpsRaw = action?.fps;
    let actionFps: number | undefined;
    if (actionFpsRaw !== undefined) {
      const parsed = asPositiveInt(actionFpsRaw);
      if (parsed === null || parsed > 60) {
        return { ok: false, code: 'manifest_invalid', detail: `action "${name}" fps is invalid` };
      }
      actionFps = parsed;
    }
    const loopRaw = action?.loop;
    if (loopRaw !== undefined && !['loop', 'once', 'hold'].includes(String(loopRaw))) {
      return { ok: false, code: 'manifest_invalid', detail: `action "${name}" loop is invalid` };
    }
    actions[name] = {
      frames,
      ...(actionFps !== undefined ? { fps: actionFps } : {}),
      ...(loopRaw !== undefined ? { loop: String(loopRaw) as SkinLoop } : {}),
    };
  }

  if (totalFrames > SKIN_LIMITS.maxTotalFrames) {
    return {
      ok: false,
      code: 'frame_limit_exceeded',
      detail: `skin has ${totalFrames} frames, limit is ${SKIN_LIMITS.maxTotalFrames}`,
    };
  }

  const missingRequired = (REQUIRED_ACTIONS as readonly string[]).filter((a) => !(a in actions));
  if (missingRequired.length > 0) {
    return {
      ok: false,
      code: 'missing_required_action',
      detail: `missing required action(s): ${missingRequired.join(', ')}`,
    };
  }

  const soundsRaw = manifest.sounds === undefined ? {} : asObject(manifest.sounds);
  if (soundsRaw === null) {
    return { ok: false, code: 'manifest_invalid', detail: 'sounds must be an object' };
  }
  const sounds: Record<string, SkinSound> = {};
  for (const [name, value] of Object.entries(soundsRaw ?? {})) {
    if (!SAFE_ACTION.test(name)) {
      return { ok: false, code: 'manifest_invalid', detail: `unsafe sound name: ${name}` };
    }
    const rel = asString(asObject(value)?.file);
    if (!rel) {
      return { ok: false, code: 'manifest_invalid', detail: `sound "${name}" needs a file` };
    }
    const problem = checkAssetPath(rel, { allowAudio: true });
    if (problem) {
      return { ok: false, code: problem.code, detail: `sound "${name}": ${problem.detail}` };
    }
    if (options.availableFiles && !options.availableFiles.has(normalizeRelative(root, rel))) {
      return { ok: false, code: 'asset_missing', detail: `missing sound asset: ${rel}` };
    }
    sounds[name] = { file: rel };
  }

  const normalized: SkinManifest = {
    skinVersion,
    id,
    name: asString(manifest.name)!,
    author: asString(manifest.author)!,
    license: asString(manifest.license)!,
    preview: previewRel,
    frameSize: { width, height },
    anchor: { x: anchorX, y: anchorY },
    fps,
    ...(typeof manifest.scale === 'number' && manifest.scale > 0 ? { scale: manifest.scale } : {}),
    actions,
    ...(Object.keys(sounds).length > 0 ? { sounds } : {}),
  };

  return {
    ok: true,
    skin: {
      manifest: normalized,
      rootDir: root,
      actions: Object.keys(actions),
      missingRecommended: (RECOMMENDED_ACTIONS as readonly string[]).filter((a) => !(a in actions)),
    },
  };
}

function checkAssetPath(
  rel: string,
  opts: { allowAudio?: boolean } = {},
): { code: SkinErrorCode; detail: string } | null {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel)) {
    return { code: 'unsafe_asset_path', detail: 'remote or absolute URLs are not allowed' };
  }
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) {
    return { code: 'unsafe_asset_path', detail: 'absolute paths are not allowed' };
  }
  if (rel.split(/[\\/]/).includes('..')) {
    return { code: 'unsafe_asset_path', detail: 'parent traversal is not allowed' };
  }
  if (!SAFE_FILE.test(rel)) {
    return { code: 'unsafe_asset_path', detail: 'path contains unsupported characters' };
  }
  const okExt = opts.allowAudio ? IMAGE_EXT.test(rel) || AUDIO_EXT.test(rel) : IMAGE_EXT.test(rel);
  if (!okExt) {
    return {
      code: 'unsupported_asset_type',
      detail: opts.allowAudio ? 'audio must be .wav/.ogg/.mp3' : 'frames must be .png or .webp',
    };
  }
  return null;
}

/** 缺失动作时的回退目标：idle；若连 idle 都没有，返回 null（调用方报错）。 */
export function resolveActionFallback(skin: ValidatedSkin, requested: string): string | null {
  if (skin.actions.includes(requested)) return requested;
  return skin.actions.includes('idle') ? 'idle' : null;
}
