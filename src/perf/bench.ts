/**
 * 基准模式（?bench=1）的纯逻辑：固定机位时间线 + 帧时间统计。
 *
 * 与渲染解耦，方便单测：
 * - 3 个固定机位（近 / 中 / 远），每个机位先静止一段时间（让阴影贴图复用生效），
 *   再用 smoothstep 平滑移动到下一个机位；
 * - 采集到的帧时间序列在这里做 P50 / P95 / P99 / 卡顿帧 / 最长帧统计。
 */

import type { DowngradeEvent } from './watchdog';
import type { QualityTier } from '../quality/quality';

export interface BenchPose {
  east: number;
  north: number;
  distance: number;
}

/** 近 → 中 → 远，覆盖标签分层与地形 LOD 的三个典型层级 */
export const BENCH_POSES: readonly BenchPose[] = [
  { east: 120, north: 220, distance: 340 },
  { east: 0, north: 0, distance: 1250 },
  { east: 300, north: 300, distance: 2900 },
];

export interface BenchEnvironment {
  /** WebGL vendor 字符串（SwiftShader 会显示 Google Inc.） */
  vendor: string;
  renderer: string;
  userAgent: string;
  hardwareConcurrency: number | null;
}

export interface BenchResult {
  version: 'm0-bench-1';
  startedAt: string;
  tier: QualityTier;
  tierAtEnd: QualityTier;
  durationSeconds: number;
  stats: BenchStats;
  rendererStats: ReturnType<typeof summarizeRenderer>;
  /** JS heap（Chrome 才有 performance.memory） */
  heapUsedMB: number | null;
  gpu: { vendor: string; renderer: string };
  userAgent: string;
  hardwareConcurrency: number | null;
  firstInteractiveMs: number | null;
  /** 看门狗降档事件（只降不升） */
  downgrades: DowngradeEvent[];
  assetsBytes: number;
  poses: number;
  /** 原始帧时间序列（毫秒），方便自己再算分位 */
  framesMs: number[];
  note: string;
}

export interface BenchFrame {
  timestampMs: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
}

export interface BenchStats {
  frames: number;
  /** 帧时间分位（毫秒） */
  p50: number;
  p95: number;
  p99: number;
  max: number;
  avg: number;
  avgFps: number;
  /** > 100ms 的卡顿帧数 */
  longFrames: number;
}

export const LONG_FRAME_MS = 100;

/** 最近秩分位（与 PerfMonitor 一致） */
export function percentile(sortedValues: readonly number[], ratio: number): number {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(ratio * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

export function benchStats(frames: readonly BenchFrame[]): BenchStats {
  if (frames.length === 0) {
    return { frames: 0, p50: 0, p95: 0, p99: 0, max: 0, avg: 0, avgFps: 0, longFrames: 0 };
  }
  const durations = frames.map((frame) => frame.frameMs);
  const sorted = [...durations].sort((a, b) => a - b);
  const total = durations.reduce((sum, value) => sum + value, 0);
  const avg = total / durations.length;

  return {
    frames: durations.length,
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1]),
    avg: round(avg),
    avgFps: round(1000 / Math.max(avg, 0.001), 1),
    longFrames: durations.filter((value) => value > LONG_FRAME_MS).length,
  };
}

/** 固定机位时间线：静止 → 平滑移动 → 静止 → … */
export class BenchTimeline {
  readonly durationMs: number;
  private readonly poses: readonly BenchPose[];
  private readonly holdMs: number;
  private readonly moveMs: number;

  constructor(options: { seconds: number; poses?: readonly BenchPose[] }) {
    this.poses = options.poses ?? BENCH_POSES;
    this.durationMs = Math.max(1000, options.seconds * 1000);
    const moves = this.poses.length - 1;
    this.moveMs = moves > 0 ? Math.min(4000, Math.max(800, this.durationMs * 0.06)) : 0;
    this.holdMs = Math.max(100, (this.durationMs - this.moveMs * moves) / this.poses.length);
  }

  get totalMs(): number {
    return this.holdMs * this.poses.length + this.moveMs * (this.poses.length - 1);
  }

  poseAt(elapsedMs: number): BenchPose {
    const elapsed = Math.max(0, Math.min(this.totalMs, elapsedMs));
    let cursor = 0;
    for (let i = 0; i < this.poses.length; i += 1) {
      if (elapsed < cursor + this.holdMs) return this.poses[i];
      cursor += this.holdMs;
      if (i < this.poses.length - 1) {
        if (elapsed < cursor + this.moveMs) {
          const t = smoothstep((elapsed - cursor) / this.moveMs);
          return lerpPose(this.poses[i], this.poses[i + 1], t);
        }
        cursor += this.moveMs;
      }
    }
    return this.poses[this.poses.length - 1];
  }

  /** 0..1 进度 */
  progress(elapsedMs: number): number {
    return Math.max(0, Math.min(1, elapsedMs / this.totalMs));
  }
}

/** 按真实耗时判断是否采满（不用帧数，避免低帧率机器少采） */
export function isBenchComplete(elapsedMs: number, durationMs: number): boolean {
  return elapsedMs >= durationMs;
}

export function summarizeRenderer(frames: readonly BenchFrame[]): {
  avgDrawCalls: number;
  maxDrawCalls: number;
  avgTriangles: number;
  maxTriangles: number;
} {
  if (frames.length === 0) {
    return { avgDrawCalls: 0, maxDrawCalls: 0, avgTriangles: 0, maxTriangles: 0 };
  }
  let calls = 0;
  let tris = 0;
  let maxCalls = 0;
  let maxTris = 0;
  for (const frame of frames) {
    calls += frame.drawCalls;
    tris += frame.triangles;
    if (frame.drawCalls > maxCalls) maxCalls = frame.drawCalls;
    if (frame.triangles > maxTris) maxTris = frame.triangles;
  }
  return {
    avgDrawCalls: round(calls / frames.length, 1),
    maxDrawCalls: maxCalls,
    avgTriangles: Math.round(tris / frames.length),
    maxTriangles: maxTris,
  };
}

function lerpPose(a: BenchPose, b: BenchPose, t: number): BenchPose {
  return {
    east: a.east + (b.east - a.east) * t,
    north: a.north + (b.north - a.north) * t,
    distance: a.distance + (b.distance - a.distance) * t,
  };
}

function smoothstep(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * (3 - 2 * clamped);
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
