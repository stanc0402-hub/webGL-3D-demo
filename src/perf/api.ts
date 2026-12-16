import type { AssetSummary, DemLevel } from '../assets/schema';
import type { QualityProfile, QualityTier } from '../quality/quality';
import type { TerrainLodStats } from '../scene/terrainLodMesh';
import type { LabelStats } from '../ui/labels';
import type { BenchResult } from './bench';
import type { PerfReport } from './perfMonitor';

/** 相机快照（用于冒烟断言边界与分层） */
export interface CameraSnapshot {
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
  pixelsPerMeter: number;
  /** 本帧是否触发 4×4km 边界夹取 */
  clamped: boolean;
  /** 本帧是否被地形顶起 */
  raisedFromTerrain: boolean;
}

/** 脚本可读的完整快照：帧时间统计 + 质量档位 + 资产概况 + 标签 / LOD / 相机 */
export interface PerfSnapshot extends PerfReport {
  tier: QualityTier;
  dpr: number;
  shadowMapSize: number;
  labelMax: number;
  renderedBuildings: number;
  assets: AssetSummary;
  labels: LabelStats;
  lod: TerrainLodStats & { buildingLevel: DemLevel };
  camera: CameraSnapshot;
  card: { open: boolean; lastOpenMs: number | null };
  /** 当前聚焦/开卡的标签 id */
  focus: string | null;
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
  /** 复位视角（清聚焦、清卡片） */
  resetView(): void;
  /** QA / 评审截图：设置目标 ENU 坐标与缩放距离 */
  setView(east: number, north: number, distance: number): void;
  /** 基准模式结果（?bench=1 采满后才有） */
  getBenchResult(): BenchResult | null;
  /** 基准是否还在采集 */
  readonly isBenchRunning: boolean;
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
