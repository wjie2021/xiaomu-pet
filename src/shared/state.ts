/**
 * 跨模块共享的状态 DTO（宿主设置、宠物快照）。
 *
 * 放在 shared 是为了让 IPC 契约不必反向依赖 core；core 与 main 都向这一层看。
 */

export interface SavedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AppSettings {
  version: number;
  skinId: string | null;
  scale: number;
  alwaysOnTop: boolean;
  muted: boolean;
  paused: boolean;
  bounds: SavedBounds | null;
  bubbleOpen: boolean;
  /** 模型服务地址与模型名（非机密，可进设置文件）；密钥不放这里。 */
  modelBaseUrl: string | null;
  modelName: string | null;
  /** 本地每日 token 预算；null 表示不限制（PRD §6.3）。 */
  tokenBudget: number | null;
  /** 真实语音服务的模型名与音色（非机密；空表示用默认值）。 */
  sttModel: string | null;
  ttsModel: string | null;
  ttsVoice: string | null;
  /** 长期记忆总开关；关闭后不读取也不新增（MEM-03）。 */
  memoryEnabled: boolean;
  /** 表达风格（CHAR-01）：只改语气与动作强度，不改事实与权限。 */
  personaStyle: 'concise' | 'warm';
  /** 生命状态的持久化部分（熟悉度/互动计数）；不含任何对话内容（ADR-0012）。 */
  life: { familiarity: number; interactions: number };
}

export type PetVisualState = 'idle' | 'listen' | 'think' | 'speak' | 'error';

export interface BubbleState {
  text: string;
  sequence: number;
  final: boolean;
}

export interface FrameSnapshot {
  file: string;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  action: string;
  frameIndex: number;
  frameCount: number;
}

export interface PetSnapshot {
  skinId: string;
  action: string;
  frame: FrameSnapshot | null;
  bubble: BubbleState | null;
  state: PetVisualState;
  muted: boolean;
  paused: boolean;
  speaking: { audioRef: string } | null;
  turnId: string | null;
}
