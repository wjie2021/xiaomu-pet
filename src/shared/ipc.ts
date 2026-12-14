/**
 * 宿主与渲染进程之间的 IPC 契约（preload 白名单）。
 *
 * 渲染进程拿不到 Node / Electron 能力，只能调用这里声明的方法；
 * 方法名与 payload 同时供主进程 handler 使用，避免两边字符串漂移。
 */
import type { Capabilities, PetEvent, XmCommand } from './protocol.ts';
import type { AppSettings, PetSnapshot } from './state.ts';
import type { ChatStatus, ModelConfigInput, ModelConfigView } from './chat.ts';
import type { VoiceStatus } from './voice.ts';
import type { MemoryStatus } from './memory.ts';
import type { MemoryEntry } from './memory.ts';
import type { PersonaStyle } from './persona.ts';
import type { SkinLibraryEntry } from './skin.ts';
import type { LifeStatus } from './life.ts';

export type { SkinLibraryEntry } from './skin.ts';

export type { AppSettings, PetSnapshot } from './state.ts';
export type { ChatStatus, ModelConfigInput, ModelConfigView, TranscriptEntry, TranscriptRole, ImageAttachment } from './chat.ts';
export type { VoiceStatus } from './voice.ts';
export type { MemoryStatus, MemoryEntry, MemoryProposal, MemoryKind } from './memory.ts';

export const IPC = {
  petReady: 'pet:ready',
  petState: 'pet:state',
  petSetIgnoreMouse: 'pet:set-ignore-mouse',
  petDrag: 'pet:drag',
  petHover: 'pet:hover',
  petClicked: 'pet:clicked',
  hostGetState: 'host:get-state',
  hostStatus: 'host:status',
  hostCommand: 'host:command',
  hostSetMuted: 'host:set-muted',
  hostSetPaused: 'host:set-paused',
  hostToggleTop: 'host:toggle-top',
  hostSetScale: 'host:set-scale',
  hostSwitchSkin: 'host:switch-skin',
  hostOpenBubble: 'host:open-bubble',
  hostCloseBubble: 'host:close-bubble',
  hostRecover: 'host:recover',
  hostDemo: 'host:demo',
  hostOpenLab: 'host:open-lab',
  hostQuit: 'host:quit',
  displayList: 'display:list',
  chatSend: 'chat:send',
  chatStop: 'chat:stop',
  chatRetry: 'chat:retry',
  chatNew: 'chat:new',
  modelGetConfig: 'model:get-config',
  modelSetConfig: 'model:set-config',
  modelClearConfig: 'model:clear-config',
  hostSetBudget: 'host:set-budget',
  captureOpen: 'capture:open',
  captureListSources: 'capture:list-sources',
  captureTake: 'capture:take',
  captureConfirm: 'capture:confirm',
  captureCancel: 'capture:cancel',
  chatClearImage: 'chat:clear-image',
  voiceSubmitClip: 'voice:submit-clip',
  voiceGetAudio: 'voice:get-audio',
  voiceStop: 'voice:stop',
  petSpeechEnded: 'pet:speech-ended',
  hostSetSpeechConfig: 'host:set-speech-config',
  memoryList: 'memory:list',
  memoryConfirm: 'memory:confirm',
  memoryReject: 'memory:reject',
  memoryUpdate: 'memory:update',
  memoryRemove: 'memory:remove',
  memoryClear: 'memory:clear',
  memorySetActive: 'memory:set-active',
  memorySetEnabled: 'memory:set-enabled',
  hostSetPersonaStyle: 'host:set-persona-style',
  skinList: 'skin:list',
  skinPreview: 'skin:preview',
  skinImport: 'skin:import',
  skinDelete: 'skin:delete',
  labListSources: 'lab:list-sources',
  labCapture: 'lab:capture',
  labRecordSent: 'lab:record-sent',
  labRecordCancelled: 'lab:record-cancelled',
  labStats: 'lab:stats',
} as const;

export interface DisplayInfo {
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  primary: boolean;
}

export interface HostStatus {
  snapshot: PetSnapshot;
  settings: AppSettings;
  capabilities: Capabilities;
  skins: string[];
  displays: DisplayInfo[];
  /** 当前帧的绝对 file:// URL，渲染进程直接加载；null 表示暂无帧。 */
  frameUrl: string | null;
  /** 全局快捷键是否注册成功（PRD §3：冲突时提示重设）。 */
  shortcutOk: boolean;
  /** 滚动窗口位置是否被纠正（例如副屏被拔掉后回到主屏）。 */
  recovered: boolean;
  /** 对话与模型服务状态（W-07）。 */
  chat: ChatStatus;
  /** 语音状态（W-17/W-18）：播报队列与最近错误，不含音频数据。 */
  voice: VoiceStatus;
  /** 长期记忆状态（W-21）：条目计数、待确认卡片与加密可用性。 */
  memory: MemoryStatus;
  /** 表达风格（CHAR-01）。 */
  personaStyle: PersonaStyle;
  /** 生命状态（ADR-0012）：活动/心情/精力/熟悉度，不含内容。 */
  life: LifeStatus;
}

export interface DragPayload {
  phase: 'start' | 'move' | 'end';
  screenX: number;
  screenY: number;
}

export interface CaptureSourceInfo {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnail: string;
}

export interface CaptureResult {
  sourceId: string;
  width: number;
  height: number;
  /** data:image/png;base64,... —— 只存在于内存与 IPC，不落盘（PRD §6）。 */
  dataUrl: string;
}

/** 截图预览：确认前只在内存里，取消即丢弃。 */
export interface CapturePreview extends CaptureResult {
  capturedAt: string;
  sourceLabel: string;
}

export interface LabStats {
  captured: number;
  sent: number;
  cancelled: number;
  permissionDenials: string[];
}

/** preload 暴露到 window.xiaomu 的 API（渲染进程唯一能力来源）。 */
export interface XiaomuApi {
  pet: {
    ready(): void;
    onState(callback: (status: HostStatus) => void): () => void;
    setIgnoreMouse(ignore: boolean): void;
    drag(payload: DragPayload): void;
    /** 鼠标进入/离开宠物本体（生命系统「看过来」；不做全局钩子）。 */
    hover(entering: boolean): void;
    clicked(): void;
    /** 播放结束回报（含被停止、失败、无音频设备）。 */
    speechEnded(audioRef: string): void;
  };
  voice: {
    /** 提交一段录音（ArrayBuffer 走 IPC 结构化克隆）；主进程转写后作为一轮问题提交。 */
    submitClip(data: ArrayBuffer, mime: string): Promise<{
      ok: boolean;
      reason?: string;
      message?: string;
      text?: string;
      /** 识别为「看屏幕」意图：已打开预览，不自动发送（AUD-01）。 */
      screenRequest?: boolean;
    }>;
    /** 取播报音频（只在内存里，按 audioRef 一次性使用）。 */
    getAudio(audioRef: string): Promise<{ dataUrl: string; mime: string } | null>;
    stop(): Promise<HostStatus>;
  };
  memory: {
    list(): Promise<MemoryEntry[]>;
    /** 确认待处理卡片（可带用户编辑后的内容）。 */
    confirm(input: { content: string; kind: string }): Promise<{ ok: boolean; error?: string }>;
    reject(): Promise<void>;
    update(input: { id: string; content: string }): Promise<{ ok: boolean; error?: string }>;
    remove(id: string): Promise<{ ok: boolean }>;
    clear(): Promise<{ ok: boolean; removed: number }>;
    setActive(id: string, active: boolean): Promise<{ ok: boolean }>;
    setEnabled(enabled: boolean): Promise<HostStatus>;
  };
  host: {
    getState(): Promise<HostStatus>;
    send(command: XmCommand): Promise<PetEvent[]>;
    setMuted(muted: boolean): Promise<HostStatus>;
    setPaused(paused: boolean): Promise<HostStatus>;
    toggleAlwaysOnTop(): Promise<HostStatus>;
    setScale(scale: number): Promise<HostStatus>;
    switchSkin(skinId: string): Promise<HostStatus>;
    openBubble(): Promise<void>;
    closeBubble(): Promise<void>;
    recover(): Promise<HostStatus>;
    demo(): Promise<{ events: PetEvent[] }>;
    openLab(): Promise<void>;
    quit(): void;
    onStatus(callback: (status: HostStatus) => void): () => void;
  };
  displays: {
    list(): Promise<DisplayInfo[]>;
  };
  chat: {
    send(text: string): Promise<{ ok: boolean; reason?: string }>;
    stop(): Promise<void>;
    retry(): Promise<{ ok: boolean; reason?: string }>;
    newSession(): Promise<void>;
    getModelConfig(): Promise<ModelConfigView>;
    setModelConfig(config: ModelConfigInput): Promise<{ ok: boolean; error?: string }>;
    clearModelConfig(): Promise<{ ok: boolean }>;
    /** 移除待发送的截图（不发送、不保留）。 */
    clearImage(): Promise<HostStatus>;
  };
  capture: {
    /** 打开截图选择窗口；暂停状态下拒绝。 */
    open(): Promise<{ ok: boolean; error?: string }>;
    listSources(): Promise<CaptureSourceInfo[]>;
    /** 捕获所选来源到内存并返回预览（不发送、不落盘）。 */
    take(sourceId: string): Promise<CapturePreview>;
    /** 确认使用这张截图；可带用户裁剪后的 PNG（区域裁剪，VIS-01）。 */
    confirm(input?: { dataUrl: string; width: number; height: number }): Promise<HostStatus>;
    /** 取消并丢弃预览。 */
    cancel(): Promise<void>;
  };
  settings: {
    /** 本地每日 token 预算；null 表示不限制。 */
    setTokenBudget(budget: number | null): Promise<HostStatus>;
    /** 真实语音服务的模型名与音色；空字符串表示使用默认值。 */
    setSpeechConfig(input: { sttModel: string; ttsModel: string; ttsVoice: string }): Promise<HostStatus>;
    /** 表达风格（CHAR-01）。 */
    setPersonaStyle(style: PersonaStyle): Promise<HostStatus>;
  };
  skin: {
    list(): Promise<SkinLibraryEntry[]>;
    /** 预览图（data URL，按需取；没有预览时返回 null）。 */
    preview(id: string): Promise<string | null>;
    /** 打开目录选择器并导入用户外观；失败返回可读原因。 */
    importDialog(): Promise<{ ok: boolean; skinId?: string; error?: string }>;
    /** 删除用户导入的外观（内置外观不可删）。 */
    delete(id: string): Promise<{ ok: boolean; error?: string }>;
  };
  lab: {
    listSources(): Promise<CaptureSourceInfo[]>;
    capture(sourceId: string): Promise<CaptureResult>;
    recordSent(): Promise<LabStats>;
    recordCancelled(): Promise<LabStats>;
    stats(): Promise<LabStats>;
  };
}
