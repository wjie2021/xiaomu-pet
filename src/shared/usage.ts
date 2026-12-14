/** 用量 DTO：宿主与渲染进程共享（不含正文，只有计数）。 */
export interface DailyUsage {
  /** 本地日期 YYYY-MM-DD。 */
  date: string;
  calls: number;
  successes: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** 返回里没有用量的成功调用次数（未知，不当作 0）。 */
  unknownUsageCalls: number;
}
