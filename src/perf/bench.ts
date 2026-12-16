/**
 * 基准模式（?bench=1）的纯逻辑：固定机位时间线 + 帧时间统计 + 结果装配。
 *
 * 与渲染解耦，方便单测：
 * - 3 个固定机位（近 / 中 / 远），每个机位先静止一段时间（让阴影贴图复用生效），
 *   再用 smoothstep 平滑移动到下一个机位；
 * - 采集到的帧时间序列在这里做 P50 / P95 / P99 / 卡顿帧 / 最长帧统计，
 *   并拆成 raw（全部帧）与 steady（排除预热帧）两份；
 * - 结果装配（buildBenchResult）也是纯函数，方便断言字段齐全。
 */

import type { QualityTier } from '../quality/quality';
import { budgetsPass, evaluateBudgets, type BudgetCheck } from './budget';
import type { TierChangeEvent } from './tierEvents';

export const BENCH_VERSION = 'm0-bench-2';

/**
 * 预热帧数：默认排除前 120 帧（约 2s @60fps）。
 * 首帧着色器 / 材质编译尖峰、纹理与阴影贴图上传都落在这段里，不计入 steady。
 */
export const DEFAULT_WARMUP_FRAMES = 120;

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

/** 采集时的画布与 DPR：用来判断三次之间有没有改窗口大小 / 换屏幕 */
export interface BenchViewport {
  /** CSS 像素宽高 */
  width: number;
  height: number;
  /** 物理像素宽高（canvas.width / canvas.height） */
  canvasWidth: number;
  canvasHeight: number;
  /** 实际渲染像素比（受档位上限与 2 倍硬上限约束） */
  renderPixelRatio: number;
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

/** 预热段统计：首帧编译尖峰单独留档，不进 P95 */
export interface WarmupStats {
  frames: number;
  totalMs: number;
  maxFrameMs: number;
}

export interface BenchStatsBundle {
  /** 全部帧 */
  raw: BenchStats;
  /** 排除预热帧后的稳态统计（对预算用这份） */
  steady: BenchStats;
  /** 被排除的预热帧 */
  warmup: WarmupStats;
}

export interface RendererSummary {
  avgDrawCalls: number;
  maxDrawCalls: number;
  avgTriangles: number;
  maxTriangles: number;
}

export interface BenchBudgetReport {
  tier: QualityTier;
  /** 预算判定用的 draw call（steady 峰值） */
  drawCalls: number;
  /** 预算判定用的三角形（steady 峰值） */
  triangles: number;
  pass: boolean;
  checks: BudgetCheck[];
}

export interface BenchResult {
  version: typeof BENCH_VERSION;
  startedAt: string;
  /** URL / 初始入口指定的档位 */
  tier: QualityTier;
  /** 真正开始采集那一刻的档位 */
  tierAtStart: QualityTier;
  tierAtEnd: QualityTier;
  durationSeconds: number;
  stats: BenchStatsBundle;
  /** draw call / 三角形：steady 一份用于对预算 */
  rendererStats: RendererSummary;
  /** draw call / 三角形：全部帧，方便和旧数据对比 */
  rendererStatsRaw: RendererSummary;
  /** steady 峰值对预算的判定结果 */
  budget: BenchBudgetReport;
  /** JS heap（Chrome 才有 performance.memory） */
  heapUsedMB: number | null;
  gpu: { vendor: string; renderer: string };
  userAgent: string;
  hardwareConcurrency: number | null;
  firstInteractiveMs: number | null;
  /** 采集前的预编译 + 静默预热耗时（毫秒） */
  prewarmMs: number;
  /** 手动切档 + 看门狗降档（按发生顺序） */
  downgrades: TierChangeEvent[];
  assetsBytes: number;
  poses: number;
  viewport: BenchViewport;
  /** window.devicePixelRatio（系统像素比，与档位无关） */
  devicePixelRatio: number;
  /** GPU 是软件光栅（SwiftShader / llvmpipe）时为 true */
  softwareRasterizer: boolean;
  /** 实际 renderer 描述（不再写死 SwiftShader 文案） */
  note: string;
  /** 原始帧时间序列（毫秒），raw 口径 */
  framesMs: number[];
  /** 与 framesMs 一一对应的逐帧档位 */
  framesTier: QualityTier[];
}

export interface BenchFrame {
  timestampMs: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  tier: QualityTier;
  /** 预热帧：首帧编译 / 切档后的第一帧，只进 raw，不进 steady */
  warmup: boolean;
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

/**
 * raw / steady 双统计：
 * - 前 warmupFrames 帧（默认 120）与标记为 warmup 的帧（切档后第一帧）被排除在 steady 外；
 * - 被排除的帧单独汇总成 warmup（帧数 / 总耗时 / 最长帧），首帧编译尖峰留档但污染不到 P95。
 */
export function splitBenchStats(
  frames: readonly BenchFrame[],
  warmupFrames = DEFAULT_WARMUP_FRAMES,
): BenchStatsBundle {
  const head = Math.max(0, Math.min(warmupFrames, frames.length));
  const warmupSlice = frames.slice(0, head);
  const rest = frames.slice(head).filter((frame) => !frame.warmup);

  return {
    raw: benchStats(frames),
    steady: benchStats(rest),
    warmup: {
      frames: frames.length - rest.length,
      totalMs: round(warmupSlice.reduce((sum, frame) => sum + frame.frameMs, 0)),
      maxFrameMs: round(
        [...warmupSlice, ...frames.slice(head).filter((frame) => frame.warmup)].reduce(
          (max, frame) => Math.max(max, frame.frameMs),
          0,
        ),
      ),
    },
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

export function summarizeRenderer(frames: readonly BenchFrame[]): RendererSummary {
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

/** renderer 字符串里带这些关键字就是软件光栅，数字只能做同环境前后对比 */
const SOFTWARE_RENDERER_PATTERN = /swiftshader|software|llvmpipe|mesa offscreen|basic render/i;

export function describeRenderer(gpu: { vendor: string; renderer: string }): {
  softwareRasterizer: boolean;
  note: string;
} {
  const softwareRasterizer = SOFTWARE_RENDERER_PATTERN.test(`${gpu.vendor} ${gpu.renderer}`);
  const label = `${gpu.vendor} · ${gpu.renderer}`;
  return {
    softwareRasterizer,
    note: softwareRasterizer
      ? `软件光栅（${label}）：数字仅用于同环境回归对比，不能作为真机验收依据。`
      : `硬件渲染（${label}）：可作为该机型的验收数据。`,
  };
}

export interface BenchBuildInput {
  startedAt: string;
  tier: QualityTier;
  tierAtStart: QualityTier;
  tierAtEnd: QualityTier;
  durationSeconds: number;
  frames: readonly BenchFrame[];
  warmupFrames?: number;
  viewport: BenchViewport;
  devicePixelRatio: number;
  gpu: { vendor: string; renderer: string };
  userAgent: string;
  hardwareConcurrency: number | null;
  firstInteractiveMs: number | null;
  prewarmMs: number;
  downgrades: readonly TierChangeEvent[];
  assetsBytes: number;
  heapUsedMB: number | null;
  poses: number;
}

/**
 * 结果装配（纯函数）：把采集到的帧序列 + 环境信息拼成 BenchResult。
 * 抽成纯函数是为了单测能覆盖预热排除、DPR / 画布字段、逐帧档位长度等。
 */
export function buildBenchResult(input: BenchBuildInput): BenchResult {
  const warmupFrames = input.warmupFrames ?? DEFAULT_WARMUP_FRAMES;
  const stats = splitBenchStats(input.frames, warmupFrames);
  const steadyFrames = input.frames
    .slice(Math.max(0, Math.min(warmupFrames, input.frames.length)))
    .filter((frame) => !frame.warmup);
  const rendererStats = summarizeRenderer(steadyFrames);
  const checks = evaluateBudgets({
    drawCalls: rendererStats.maxDrawCalls,
    triangles: rendererStats.maxTriangles,
    tier: input.tierAtEnd,
    totalBytes: input.assetsBytes,
  });
  const renderer = describeRenderer(input.gpu);

  return {
    version: BENCH_VERSION,
    startedAt: input.startedAt,
    tier: input.tier,
    tierAtStart: input.tierAtStart,
    tierAtEnd: input.tierAtEnd,
    durationSeconds: input.durationSeconds,
    stats,
    rendererStats,
    rendererStatsRaw: summarizeRenderer(input.frames),
    budget: {
      tier: input.tierAtEnd,
      drawCalls: rendererStats.maxDrawCalls,
      triangles: rendererStats.maxTriangles,
      pass: budgetsPass(checks),
      checks,
    },
    heapUsedMB: input.heapUsedMB,
    gpu: input.gpu,
    userAgent: input.userAgent,
    hardwareConcurrency: input.hardwareConcurrency,
    firstInteractiveMs: input.firstInteractiveMs,
    prewarmMs: input.prewarmMs,
    downgrades: input.downgrades.map((event) => ({ ...event })),
    assetsBytes: input.assetsBytes,
    poses: input.poses,
    viewport: { ...input.viewport },
    devicePixelRatio: input.devicePixelRatio,
    softwareRasterizer: renderer.softwareRasterizer,
    note: renderer.note,
    framesMs: input.frames.map((frame) => Math.round(frame.frameMs * 100) / 100),
    framesTier: input.frames.map((frame) => frame.tier),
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
