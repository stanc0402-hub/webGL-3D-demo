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

export const BENCH_VERSION = 'm0-bench-4';

/**
 * 基准模式：
 * - pose（默认）：三固定机位，兼容 M0 的 60s 基线；
 * - cycle：high → mid → low → high 循环，验证真机切档路径；
 * - long：固定机位 + 固定档位长跑，看 heap / P95 是否漂移；
 * - entry：URL 直进指定档位，固定机位 60s，复核「资产 + 预热后首帧」口径；
 * - manual：固定机位，由操作者手动点 HUD 切档，按事件切段；
 * - switch：固定机位，脚本 low ↔ high 反复切档，每段 15s；
 * - display：标准 → 展示全景 → 500m → 全景 → 标准，复核进入 / 退出与缩放。
 */
export type BenchMode = 'pose' | 'cycle' | 'long' | 'entry' | 'manual' | 'switch' | 'display';

const BENCH_MODES: readonly BenchMode[] = [
  'pose',
  'cycle',
  'long',
  'entry',
  'manual',
  'switch',
  'display',
];

export function parseBenchMode(value: string | null): BenchMode {
  return BENCH_MODES.includes(value as BenchMode) ? (value as BenchMode) : 'pose';
}

/** cycle 固定顺序：high 起、high 收，中间各 45s（180s 总时长下） */
export const CYCLE_TIERS: readonly QualityTier[] = ['high', 'mid', 'low', 'high'];

/** switch 固定顺序：low 起，反复升到 high，再落回 low（90s 下每段 15s） */
export const SWITCH_TIERS: readonly QualityTier[] = ['low', 'high', 'low', 'high', 'low', 'high'];

/** 切档后稳定时长；短跑时按段长自动压缩，避免把整段吃掉 */
export const CYCLE_SETTLE_SECONDS = 2;

/** 展示模式基准的推近目标（米） */
export const DISPLAY_BENCH_CLOSEUP_METERS = 500;

/**
 * display 场景的五个阶段（等分总时长）：
 * 标准 → 展示全景 → 推近 500m → 回到全景 → 退出展示。
 * 阶段边界由 app.ts 执行进入 / 退出 / 推拉，JSON 里按同样边界切段。
 */
export const DISPLAY_PHASE_LABELS = [
  'standard-before',
  'display-panorama',
  'display-closeup-500m',
  'display-panorama-return',
  'standard-after',
] as const;

export type DisplayPhaseLabel = (typeof DISPLAY_PHASE_LABELS)[number];

/** 长跑固定机位：中距离，覆盖标签近层与地形近档 */
export const LONG_BENCH_POSE: BenchPose = { east: 0, north: 0, distance: 1250 };

/** JS heap 采样间隔 */
export const LONG_HEAP_INTERVAL_MS = 10_000;

/** P95 桶宽度 */
export const LONG_BUCKET_MS = 60_000;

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
  mode: BenchMode;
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
  /** JS heap 当前值（采集结束那一刻） */
  heapUsedMB: number | null;
  /** JS heap 序列：每 10s 一次 + 首尾各一次 */
  heapSeries: HeapSample[];
  heapSummary: HeapSummary | null;
  /** cycle：每段 steady 统计 + 切档耗时；其它模式为空数组 */
  segments: BenchSegmentResult[];
  /** long：每 60s 一个 P95 桶；其它模式为空数组 */
  buckets: BenchBucket[];
  /** long：首尾桶 P95 漂移判断；桶不足 2 个时为 null */
  drift: BenchBucketDrift | null;
  gpu: { vendor: string; renderer: string };
  userAgent: string;
  hardwareConcurrency: number | null;
  firstInteractiveMs: number | null;
  /** 采集前的预编译 + 静默预热耗时（毫秒） */
  prewarmMs: number;
  /** 手动切档 / 看门狗降档 / cycle 自动切档（按发生顺序） */
  tierEvents: TierChangeEvent[];
  /** cycle 模式会关掉自适应看门狗，保证档位由脚本控制 */
  watchdogEnabled: boolean;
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
  /** 启动预热帧 / 切档后的第一帧：只进 raw，不进 steady */
  warmup: boolean;
}

export const LONG_FRAME_MS = 100;

/* ----------------------------- cycle 模式 ----------------------------- */

export interface CycleSegmentPlan {
  index: number;
  tier: QualityTier;
  /** 阶段标签：display 用「display-closeup-500m」这类名字，cycle / switch 不写 */
  label?: string;
  /** 段起点（相对采集开始，毫秒） */
  startMs: number;
  /** 段首稳定时长：切档后的这段时间只进 raw，不进 steady */
  settleMs: number;
  measureStartMs: number;
  endMs: number;
}

/**
 * 把总时长均分成若干段（默认 4 段），段首留 settle 给切档后的缓冲重建。
 * 短跑（如冒烟 5s）自动把 settle 压到段长的 1/4，保证每段仍有可测窗口。
 */
export function buildCyclePlan(options: {
  seconds: number;
  settleSeconds?: number;
  tiers?: readonly QualityTier[];
}): CycleSegmentPlan[] {
  const tiers = options.tiers ?? CYCLE_TIERS;
  const totalMs = Math.max(1000, options.seconds * 1000);
  const segmentMs = totalMs / tiers.length;
  const settleMs = Math.min((options.settleSeconds ?? CYCLE_SETTLE_SECONDS) * 1000, segmentMs / 4);

  return tiers.map((tier, index) => {
    const startMs = index * segmentMs;
    // 第一段不需要等切档（初始档位在采集前就设好）
    const settle = index === 0 ? 0 : settleMs;
    return {
      index,
      tier,
      startMs,
      settleMs: settle,
      measureStartMs: startMs + settle,
      endMs: startMs + segmentMs,
    };
  });
}

export function cycleSegmentAt(
  plan: readonly CycleSegmentPlan[],
  elapsedMs: number,
): { segment: CycleSegmentPlan; settling: boolean } {
  let segment = plan[plan.length - 1];
  for (const candidate of plan) {
    if (elapsedMs < candidate.endMs) {
      segment = candidate;
      break;
    }
  }
  return { segment, settling: elapsedMs < segment.measureStartMs };
}

/** 切档耗时：quality.set 的同步耗时 + 切档后首帧帧时间 */
export interface BenchSwitchTiming {
  /** 绝对 rAF 时间戳 */
  atMs: number;
  from: QualityTier;
  to: QualityTier;
  applyMs: number;
}

export interface BenchSwitchCost {
  from: QualityTier;
  to: QualityTier;
  applyMs: number;
  /** 切档后首帧（warmup）的帧时间 */
  firstFrameMs: number | null;
}

export interface BenchSegmentResult {
  index: number;
  tier: QualityTier;
  /** 阶段标签（display 场景）；其它模式不写 */
  label?: string;
  startMs: number;
  endMs: number;
  settleMs: number;
  stats: BenchStatsBundle;
  rendererStats: RendererSummary;
  /** 本段开始时的切档记录；第一段为 null */
  switch: BenchSwitchCost | null;
  /** 展示模式进入 / 退出 / 推拉的同步耗时（毫秒），仅 display 场景 */
  transitionMs?: number;
}

/**
 * 按段切分帧序列：段内 raw 含 settle 帧，steady 只保留非 warmup 帧。
 * 切档记录按「落在段首 settle 窗口内」匹配，低帧率下允许退化到整段查找。
 */
export function buildSegmentResults(
  frames: readonly BenchFrame[],
  plan: readonly CycleSegmentPlan[],
  startAtMs: number,
  switches: readonly BenchSwitchTiming[] = [],
): BenchSegmentResult[] {
  return plan.map((segment) => {
    const from = startAtMs + segment.startMs;
    const to = startAtMs + segment.endMs;
    const segmentFrames = frames.filter(
      (frame) => frame.timestampMs >= from && frame.timestampMs < to,
    );
    const steadyFrames = segmentFrames.filter((frame) => !frame.warmup);
    const switchTiming =
      segment.index === 0
        ? null
        : (switches.find(
            (item) =>
              item.atMs >= from &&
              item.atMs < from + Math.max(segment.settleMs, 1) + LONG_FRAME_MS,
          ) ?? switches.find((item) => item.atMs >= from && item.atMs < to) ?? null);
    const firstFrame = switchTiming
      ? frames.find((frame) => frame.timestampMs >= switchTiming.atMs)
      : null;

    return {
      index: segment.index,
      tier: segment.tier,
      ...(segment.label ? { label: segment.label } : {}),
      startMs: segment.startMs,
      endMs: segment.endMs,
      settleMs: segment.settleMs,
      stats: splitBenchStats(segmentFrames, 0),
      rendererStats: summarizeRenderer(steadyFrames),
      switch: switchTiming
        ? {
            from: switchTiming.from,
            to: switchTiming.to,
            applyMs: switchTiming.applyMs,
            firstFrameMs: firstFrame ? round(firstFrame.frameMs) : null,
          }
        : null,
    };
  });
}

/**
 * manual 场景：没有预设时间线，按实际发生的切档把帧序列切成段。
 * 与 cycle 分段一样，每段带 steady 统计与「段首切档」的 applyMs / 首帧。
 */
export function buildEventSegments(
  frames: readonly BenchFrame[],
  switches: readonly BenchSwitchTiming[],
  startAtMs: number,
  durationMs: number,
): BenchSegmentResult[] {
  if (switches.length === 0) return [];
  const ordered = [...switches].sort((a, b) => a.atMs - b.atMs);
  const endAtMs = startAtMs + Math.max(1000, durationMs);
  const results: BenchSegmentResult[] = [];

  for (let index = 0; index <= ordered.length; index += 1) {
    const boundaryStart = index === 0 ? startAtMs : ordered[index - 1].atMs;
    const boundaryEnd = index === ordered.length ? endAtMs : ordered[index].atMs;
    if (boundaryEnd <= boundaryStart) continue;

    const segmentFrames = frames.filter(
      (frame) => frame.timestampMs >= boundaryStart && frame.timestampMs < boundaryEnd,
    );
    const steadyFrames = segmentFrames.filter((frame) => !frame.warmup);
    const switchTiming = index === 0 ? null : ordered[index - 1];
    const firstFrame = switchTiming
      ? frames.find((frame) => frame.timestampMs >= switchTiming.atMs)
      : null;

    results.push({
      index: results.length,
      tier: index === 0 ? ordered[0].from : ordered[index - 1].to,
      startMs: boundaryStart - startAtMs,
      endMs: boundaryEnd - startAtMs,
      settleMs: 0,
      stats: splitBenchStats(segmentFrames, 0),
      rendererStats: summarizeRenderer(steadyFrames),
      switch: switchTiming
        ? {
            from: switchTiming.from,
            to: switchTiming.to,
            applyMs: switchTiming.applyMs,
            firstFrameMs: firstFrame ? round(firstFrame.frameMs) : null,
          }
        : null,
    });
  }
  return results;
}

/** display 场景：把总时长等分成五个阶段（标准 / 全景 / 500m / 全景 / 标准） */
export function buildDisplayPlan(options: {
  seconds: number;
  tier: QualityTier;
}): CycleSegmentPlan[] {
  const totalMs = Math.max(1000, options.seconds * 1000);
  const segmentMs = totalMs / DISPLAY_PHASE_LABELS.length;
  return DISPLAY_PHASE_LABELS.map((label, index) => ({
    index,
    tier: options.tier,
    label,
    startMs: index * segmentMs,
    endMs: (index + 1) * segmentMs,
    settleMs: 0,
    measureStartMs: index * segmentMs,
  }));
}

/* ------------------------------ long 模式 ------------------------------ */

export interface BenchBucket {
  index: number;
  startMs: number;
  endMs: number;
  stats: BenchStats;
  rendererStats: RendererSummary;
}

/** 每 bucketMs 一个统计桶；最后一桶按 durationMs 截断 */
export function buildBuckets(
  frames: readonly BenchFrame[],
  bucketMs = LONG_BUCKET_MS,
  durationMs = 600_000,
  startAtMs = 0,
): BenchBucket[] {
  const width = Math.max(1000, bucketMs);
  const count = Math.max(1, Math.ceil(durationMs / width));
  const buckets: BenchBucket[] = [];

  for (let index = 0; index < count; index += 1) {
    const startMs = index * width;
    const endMs = Math.min(durationMs, startMs + width);
    const from = startAtMs + startMs;
    const to = startAtMs + endMs;
    const bucketFrames = frames.filter(
      (frame) => frame.timestampMs >= from && frame.timestampMs < to && !frame.warmup,
    );
    buckets.push({
      index,
      startMs,
      endMs,
      stats: benchStats(bucketFrames),
      rendererStats: summarizeRenderer(bucketFrames),
    });
  }
  return buckets;
}

export interface HeapSample {
  /** 相对采集开始的毫秒 */
  atMs: number;
  usedMB: number;
}

export interface HeapSummary {
  samples: number;
  firstMB: number;
  lastMB: number;
  deltaMB: number;
  /** 线性回归斜率，MB / 分钟；少于 2 个样本时为 null */
  slopeMBPerMinute: number | null;
}

export function heapSlopeMBPerMinute(samples: readonly HeapSample[]): number | null {
  if (samples.length < 2) return null;
  const n = samples.length;
  const xs = samples.map((sample) => sample.atMs / 60_000);
  const ys = samples.map((sample) => sample.usedMB);
  const meanX = xs.reduce((sum, value) => sum + value, 0) / n;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / n;
  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < n; i += 1) {
    covariance += (xs[i] - meanX) * (ys[i] - meanY);
    variance += (xs[i] - meanX) ** 2;
  }
  if (variance === 0) return null;
  return round(covariance / variance, 2);
}

export function summarizeHeap(samples: readonly HeapSample[]): HeapSummary | null {
  if (samples.length === 0) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  return {
    samples: samples.length,
    firstMB: round(first.usedMB, 1),
    lastMB: round(last.usedMB, 1),
    deltaMB: round(last.usedMB - first.usedMB, 1),
    slopeMBPerMinute: heapSlopeMBPerMinute(samples),
  };
}

export interface BenchBucketDrift {
  firstP95: number;
  lastP95: number;
  deltaMs: number;
  ratio: number;
  minP95: number;
  maxP95: number;
  /** 末桶 P95 超过首桶 15% 且绝对增量 > 2ms 判为漂移 */
  drifted: boolean;
}

export function detectP95Drift(buckets: readonly BenchBucket[]): BenchBucketDrift | null {
  const valid = buckets.filter((bucket) => bucket.stats.frames > 0);
  if (valid.length < 2) return null;
  const firstP95 = valid[0].stats.p95;
  const lastP95 = valid[valid.length - 1].stats.p95;
  const values = valid.map((bucket) => bucket.stats.p95);
  return {
    firstP95,
    lastP95,
    deltaMs: round(lastP95 - firstP95),
    ratio: firstP95 > 0 ? round(lastP95 / firstP95, 2) : 0,
    minP95: Math.min(...values),
    maxP95: Math.max(...values),
    drifted: lastP95 > firstP95 * 1.15 + 2,
  };
}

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
  mode?: BenchMode;
  tier: QualityTier;
  tierAtStart: QualityTier;
  tierAtEnd: QualityTier;
  durationSeconds: number;
  frames: readonly BenchFrame[];
  warmupFrames?: number;
  /** 采集开始时的 rAF 时间戳：段 / 桶按它换算成绝对时间 */
  startAtMs?: number;
  /** cycle / switch / display：分段计划；manual 不用计划，按实际切档切段 */
  cyclePlan?: readonly CycleSegmentPlan[];
  switches?: readonly BenchSwitchTiming[];
  /** display：各阶段的进入 / 退出 / 推拉同步耗时，下标与分段计划一致 */
  phaseTransitions?: readonly (number | null)[];
  /** long：桶宽，默认 60s */
  bucketMs?: number;
  viewport: BenchViewport;
  devicePixelRatio: number;
  gpu: { vendor: string; renderer: string };
  userAgent: string;
  hardwareConcurrency: number | null;
  firstInteractiveMs: number | null;
  prewarmMs: number;
  tierEvents: readonly TierChangeEvent[];
  watchdogEnabled?: boolean;
  assetsBytes: number;
  heapUsedMB: number | null;
  heapSeries?: readonly HeapSample[];
  poses: number;
}

/**
 * 结果装配（纯函数）：把采集到的帧序列 + 环境信息拼成 BenchResult。
 * 抽成纯函数是为了单测能覆盖预热排除、DPR / 画布字段、逐帧档位长度等。
 */
export function buildBenchResult(input: BenchBuildInput): BenchResult {
  const warmupFrames = input.warmupFrames ?? DEFAULT_WARMUP_FRAMES;
  const mode = input.mode ?? 'pose';
  const startAtMs = input.startAtMs ?? 0;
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
  const segmentPlan = input.cyclePlan;
  const segments: BenchSegmentResult[] =
    (mode === 'cycle' || mode === 'switch' || mode === 'display') && segmentPlan
      ? buildSegmentResults(input.frames, segmentPlan, startAtMs, input.switches ?? [])
      : mode === 'manual'
        ? buildEventSegments(
            input.frames,
            input.switches ?? [],
            startAtMs,
            input.durationSeconds * 1000,
          )
        : [];
  if (mode === 'display' && input.phaseTransitions) {
    for (const segment of segments) {
      const transitionMs = input.phaseTransitions[segment.index];
      if (typeof transitionMs === 'number') segment.transitionMs = transitionMs;
    }
  }
  const buckets =
    mode === 'long'
      ? buildBuckets(
          input.frames,
          input.bucketMs ?? LONG_BUCKET_MS,
          input.durationSeconds * 1000,
          startAtMs,
        )
      : [];
  const heapSeries = [...(input.heapSeries ?? [])];

  return {
    version: BENCH_VERSION,
    mode,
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
    heapSeries,
    heapSummary: summarizeHeap(heapSeries),
    segments,
    buckets,
    drift: buckets.length > 0 ? detectP95Drift(buckets) : null,
    gpu: input.gpu,
    userAgent: input.userAgent,
    hardwareConcurrency: input.hardwareConcurrency,
    firstInteractiveMs: input.firstInteractiveMs,
    prewarmMs: input.prewarmMs,
    tierEvents: input.tierEvents.map((event) => ({ ...event })),
    watchdogEnabled: input.watchdogEnabled ?? true,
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
