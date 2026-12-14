/** 生命行为系统的对外状态（渲染层/设置面板展示用，ADR-0012）。 */
export type LifeActivity = 'idle' | 'greet' | 'rest' | 'stretch' | 'look' | 'chat';

export type LifeMood = 'calm' | 'happy' | 'tired' | 'curious';

export interface LifeStatus {
  activity: LifeActivity;
  mood: LifeMood;
  /** 0–100，越低越容易休息。 */
  energy: number;
  /** 0–100，随互动缓慢增长，只用于称呼与亲近表达，不设惩罚。 */
  familiarity: number;
  interactions: number;
  night: boolean;
  paused: boolean;
  lastBehavior: string | null;
}

export const LIFE_ACTIVITY_LABEL: Record<LifeActivity, string> = {
  idle: '待机',
  greet: '打招呼',
  rest: '休息',
  stretch: '伸懒腰',
  look: '看过来',
  chat: '聊天中',
};

export const LIFE_MOOD_LABEL: Record<LifeMood, string> = {
  calm: '平静',
  happy: '开心',
  tired: '犯困',
  curious: '好奇',
};
