/** 语音运行状态（宿主 → 渲染进程，不含音频数据）。 */
export interface VoiceStatus {
  speaking: boolean;
  queued: number;
  /** 最近一次语音错误（转写或合成），可直接展示给用户。 */
  lastError: string | null;
  transcribed: number;
  synthesized: number;
  sttId: string;
  ttsId: string;
  /** true 表示当前是模拟语音服务，不是真实转写/合成（R-07 同源风险）。 */
  isMock: boolean;
}

/** 语音服务尚未装配时的占位状态。 */
export function createEmptyVoiceStatus(): VoiceStatus {
  return {
    speaking: false,
    queued: 0,
    lastError: null,
    transcribed: 0,
    synthesized: 0,
    sttId: 'uninitialized',
    ttsId: 'uninitialized',
    isMock: true,
  };
}
