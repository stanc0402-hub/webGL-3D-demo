import { describe, expect, it } from 'vitest';
import {
  BENCH_POSES,
  BENCH_VERSION,
  BenchTimeline,
  DEFAULT_WARMUP_FRAMES,
  benchStats,
  buildBenchResult,
  describeRenderer,
  isBenchComplete,
  percentile,
  splitBenchStats,
  summarizeRenderer,
  type BenchBuildInput,
  type BenchFrame,
} from './bench';

const frame = (
  frameMs: number,
  calls = 20,
  triangles = 80_000,
  warmup = false,
): BenchFrame => ({
  timestampMs: 0,
  frameMs,
  drawCalls: calls,
  triangles,
  tier: 'high',
  warmup,
});

const buildInput = (frames: BenchFrame[], overrides: Partial<BenchBuildInput> = {}): BenchBuildInput => ({
  startedAt: '2026-12-16T00:00:00.000Z',
  tier: 'high',
  tierAtStart: 'high',
  tierAtEnd: 'high',
  durationSeconds: 60,
  frames,
  viewport: {
    width: 1440,
    height: 900,
    canvasWidth: 2880,
    canvasHeight: 1800,
    renderPixelRatio: 2,
  },
  devicePixelRatio: 2,
  gpu: { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)' },
  userAgent: 'Mozilla/5.0 Chrome/159.0.0.0',
  hardwareConcurrency: 10,
  firstInteractiveMs: 210.5,
  prewarmMs: 820,
  downgrades: [],
  assetsBytes: 282_116,
  heapUsedMB: 26.6,
  poses: 3,
  ...overrides,
});

describe('分位与统计', () => {
  it('最近秩分位：1..100 的 P50/P95/P99', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile(values, 0.99)).toBe(99);
    expect(percentile([], 0.5)).toBe(0);
  });

  it('帧序列统计包含 P50/P95/P99、最长帧、卡顿帧与平均 FPS', () => {
    const frames = [
      ...Array.from({ length: 98 }, () => frame(10)),
      frame(120),
      frame(200),
    ];
    const stats = benchStats(frames);
    expect(stats.frames).toBe(100);
    expect(stats.p50).toBe(10);
    expect(stats.p95).toBe(10);
    expect(stats.max).toBe(200);
    expect(stats.longFrames).toBe(2);
    expect(stats.avgFps).toBeGreaterThan(0);
  });

  it('空序列不产生 NaN', () => {
    const stats = benchStats([]);
    expect(stats.frames).toBe(0);
    expect(stats.p95).toBe(0);
    expect(Number.isNaN(stats.avgFps)).toBe(false);
  });

  it('渲染统计给出平均与峰值 draw call / 三角形', () => {
    const summary = summarizeRenderer([frame(10, 20, 80_000), frame(10, 24, 82_000)]);
    expect(summary.avgDrawCalls).toBe(22);
    expect(summary.maxDrawCalls).toBe(24);
    expect(summary.avgTriangles).toBe(81_000);
    expect(summary.maxTriangles).toBe(82_000);
  });
});

describe('raw / steady 双统计', () => {
  it('默认排除前 120 帧预热，首帧尖峰不进 steady 的 P95', () => {
    const frames = [
      frame(966.6),
      ...Array.from({ length: DEFAULT_WARMUP_FRAMES - 1 }, () => frame(17)),
      ...Array.from({ length: 180 }, () => frame(16.7)),
    ];
    const bundle = splitBenchStats(frames);

    expect(bundle.raw.frames).toBe(DEFAULT_WARMUP_FRAMES + 180);
    expect(bundle.raw.max).toBe(966.6);
    expect(bundle.raw.longFrames).toBe(1);

    expect(bundle.steady.frames).toBe(180);
    expect(bundle.steady.max).toBe(16.7);
    expect(bundle.steady.p95).toBe(16.7);
    expect(bundle.steady.longFrames).toBe(0);

    expect(bundle.warmup.frames).toBe(DEFAULT_WARMUP_FRAMES);
    expect(bundle.warmup.maxFrameMs).toBe(966.6);
    expect(bundle.warmup.totalMs).toBeGreaterThan(966);
  });

  it('标记为 warmup 的切档帧只进 raw，不进 steady', () => {
    const frames = [
      ...Array.from({ length: DEFAULT_WARMUP_FRAMES }, () => frame(16.7)),
      frame(500.1, 20, 80_000, true),
      ...Array.from({ length: 9 }, () => frame(16.7)),
    ];
    const bundle = splitBenchStats(frames);

    expect(bundle.raw.frames).toBe(DEFAULT_WARMUP_FRAMES + 10);
    expect(bundle.raw.max).toBe(500.1);
    expect(bundle.steady.frames).toBe(9);
    expect(bundle.steady.max).toBe(16.7);
    expect(bundle.warmup.frames).toBe(DEFAULT_WARMUP_FRAMES + 1);
    expect(bundle.warmup.maxFrameMs).toBe(500.1);
  });

  it('帧数不足预热窗口时 steady 为空且不产生 NaN', () => {
    const bundle = splitBenchStats(Array.from({ length: 30 }, () => frame(17)));
    expect(bundle.steady.frames).toBe(0);
    expect(bundle.steady.p95).toBe(0);
    expect(bundle.warmup.frames).toBe(30);
    expect(Number.isNaN(bundle.steady.avgFps)).toBe(false);
  });
});

describe('renderer 说明', () => {
  it('软件光栅单独标注，不再写死文案', () => {
    const software = describeRenderer({
      vendor: 'Google Inc.',
      renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)',
    });
    expect(software.softwareRasterizer).toBe(true);
    expect(software.note).toContain('SwiftShader');
    expect(software.note).toContain('软件光栅');
  });

  it('真机 GPU 判为硬件渲染', () => {
    const hardware = describeRenderer({
      vendor: 'Google Inc. (Apple)',
      renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max, Unspecified Version)',
    });
    expect(hardware.softwareRasterizer).toBe(false);
    expect(hardware.note).toContain('Apple M1 Max');
    expect(hardware.note).not.toContain('SwiftShader');
  });
});

describe('结果装配', () => {
  it('画布尺寸 / DPR / 逐帧档位 / 预热帧数齐全', () => {
    const frames = Array.from({ length: 200 }, () => frame(16.7));
    const result = buildBenchResult(buildInput(frames));

    expect(result.version).toBe(BENCH_VERSION);
    expect(result.viewport).toEqual({
      width: 1440,
      height: 900,
      canvasWidth: 2880,
      canvasHeight: 1800,
      renderPixelRatio: 2,
    });
    expect(result.devicePixelRatio).toBe(2);
    expect(result.tierAtStart).toBe('high');
    expect(result.tierAtEnd).toBe('high');
    expect(result.framesMs.length).toBe(200);
    expect(result.framesTier.length).toBe(200);
    expect(result.framesTier.every((tier) => tier === 'high')).toBe(true);
    expect(result.stats.raw.frames).toBe(200);
    expect(result.stats.steady.frames).toBe(200 - DEFAULT_WARMUP_FRAMES);
    expect(result.stats.warmup.frames).toBe(DEFAULT_WARMUP_FRAMES);
    expect(result.prewarmMs).toBe(820);
    expect(result.softwareRasterizer).toBe(false);
    expect(result.note).toContain('Apple M1 Max');
  });

  it('预算用 steady 峰值判定，而不是 raw', () => {
    const frames = [
      frame(900, 40, 900_000), // 预热尖峰：draw call / 三角形都超限
      ...Array.from({ length: 199 }, () => frame(16.7, 18, 62_000)),
    ];
    const result = buildBenchResult(buildInput(frames));

    expect(result.rendererStats.maxDrawCalls).toBe(18);
    expect(result.rendererStatsRaw.maxDrawCalls).toBe(40);
    expect(result.budget.pass).toBe(true);
    expect(result.budget.checks.every((check) => check.pass)).toBe(true);
  });

  it('档位事件原样带出（manual / watchdog 都保留）', () => {
    const result = buildBenchResult(
      buildInput(Array.from({ length: 130 }, () => frame(16.7)), {
        tierAtEnd: 'low',
        downgrades: [
          { source: 'manual', atMs: 1000, from: 'high', to: 'mid', windowP95: 17.6, windowIndex: null, budgetMs: null },
          { source: 'watchdog', atMs: 5000, from: 'mid', to: 'low', windowP95: 24.3, windowIndex: 4, budgetMs: 25 },
        ],
      }),
    );
    expect(result.downgrades).toHaveLength(2);
    expect(result.downgrades[0].source).toBe('manual');
    expect(result.downgrades[1].source).toBe('watchdog');
    expect(result.downgrades[1].windowP95).toBe(24.3);
    expect(result.tierAtEnd).toBe('low');
  });
});

describe('固定机位时间线', () => {
  it('开头停在第一个机位，结尾停在最后一个机位', () => {
    const timeline = new BenchTimeline({ seconds: 60 });
    expect(timeline.poseAt(0)).toEqual(BENCH_POSES[0]);
    expect(timeline.poseAt(timeline.totalMs)).toEqual(BENCH_POSES[BENCH_POSES.length - 1]);
  });

  it('相邻机位之间是连续插值，不跳变', () => {
    const timeline = new BenchTimeline({ seconds: 60 });
    let previous = timeline.poseAt(0);
    for (let t = 0; t <= timeline.totalMs; t += 100) {
      const pose = timeline.poseAt(t);
      // 60s 时间线里每 100ms 的位移上限（含 smoothstep 的 1.5 倍斜率）
      expect(Math.abs(pose.east - previous.east)).toBeLessThan(120);
      expect(Math.abs(pose.distance - previous.distance)).toBeLessThan(120);
      previous = pose;
    }
  });

  it('短时长也能排满 3 个机位（冒烟 3s）', () => {
    const timeline = new BenchTimeline({ seconds: 3 });
    expect(timeline.totalMs).toBeCloseTo(3000, 0);
    expect(timeline.poseAt(0)).toEqual(BENCH_POSES[0]);
    expect(timeline.poseAt(timeline.totalMs)).toEqual(BENCH_POSES[2]);
  });

  it('进度在 0..1 之间', () => {
    const timeline = new BenchTimeline({ seconds: 10 });
    expect(timeline.progress(-5)).toBe(0);
    expect(timeline.progress(timeline.totalMs / 2)).toBeCloseTo(0.5, 2);
    expect(timeline.progress(timeline.totalMs * 2)).toBe(1);
  });
});

describe('采集完成判定', () => {
  it('按真实耗时而不是帧数', () => {
    expect(isBenchComplete(2999, 3000)).toBe(false);
    expect(isBenchComplete(3000, 3000)).toBe(true);
  });
});
