import type { XiaomuApi } from '../shared/ipc.ts';

declare global {
  interface Window {
    xiaomu: XiaomuApi;
  }
}

export {};
