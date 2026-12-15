import type { AssetSummary } from '../assets/schema';
import type { QualityProfile, QualityTier } from '../quality/quality';
import type { PerfReport } from './perfMonitor';

/** 脚本可读的完整快照：帧时间统计 + 质量档位 + 资产概况 */
export interface PerfSnapshot extends PerfReport {
  tier: QualityTier;
  dpr: number;
  shadowMapSize: number;
  labelMax: number;
  renderedBuildings: number;
  assets: AssetSummary;
  ready: boolean;
}

/**
 * 脚本出口。页面初始化后挂在 window.__PERF_API__ 上，
 * 冒烟脚本 / 控制台都通过它取 60 秒窗口的基线。
 */
export interface PerfApi {
  version: string;
  ready: boolean;
  getReport(): PerfSnapshot;
  reset(): void;
  setQuality(tier: QualityTier): QualityProfile;
  getQualityProfile(): QualityProfile;
}

declare global {
  interface Window {
    __PERF_API__?: PerfApi;
  }
}

export function installPerfApi(api: PerfApi): void {
  if (typeof window !== 'undefined') {
    window.__PERF_API__ = api;
  }
}

export function getPerfApi(): PerfApi | undefined {
  return typeof window === 'undefined' ? undefined : window.__PERF_API__;
}
