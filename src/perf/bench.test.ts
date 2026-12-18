import { describe, expect, it } from 'vitest';
import {
  BENCH_POSES,
  BENCH_VERSION,
  BenchTimeline,
  CYCLE_TIERS,
  DEFAULT_WARMUP_FRAMES,
  DISPLAY_PHASE_LABELS,
  LONG_BUCKET_MS,
  SWITCH_TIERS,
  benchStats,
  buildBenchResult,
  buildBuckets,
  buildCyclePlan,
  buildDisplayPlan,
  buildEventSegments,
  buildSegmentResults,
  cycleSegmentAt,
  describeRenderer,
  detectP95Drift,
  heapSlopeMBPerMinute,
  isBenchComplete,
  parseBenchMode,
  percentile,
  splitBenchStats,
  summarizeHeap,
  summarizeRenderer,
  type BenchBuildInput,
  type BenchFrame,
  type HeapSample,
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
  tierEvents: [],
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
    // bench-3 新增字段：pose 模式下 segments / buckets 为空，但字段必须存在
    expect(result.mode).toBe('pose');
    expect(result.segments).toEqual([]);
    expect(result.buckets).toEqual([]);
    expect(result.drift).toBeNull();
    expect(result.heapSeries).toEqual([]);
    expect(result.heapSummary).toBeNull();
    expect(result.tierEvents).toEqual([]);
    expect(result.watchdogEnabled).toBe(true);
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

  it('档位事件原样带出（manual / watchdog / bench 都保留）', () => {
    const result = buildBenchResult(
      buildInput(Array.from({ length: 130 }, () => frame(16.7)), {
        tierAtEnd: 'low',
        tierEvents: [
          { source: 'manual', atMs: 1000, from: 'high', to: 'mid', windowP95: 17.6, windowIndex: null, budgetMs: null },
          { source: 'watchdog', atMs: 5000, from: 'mid', to: 'low', windowP95: 24.3, windowIndex: 4, budgetMs: 25 },
          { source: 'bench', atMs: 6000, from: 'low', to: 'high', windowP95: null, windowIndex: null, budgetMs: null },
        ],
      }),
    );
    expect(result.tierEvents).toHaveLength(3);
    expect(result.tierEvents[0].source).toBe('manual');
    expect(result.tierEvents[1].source).toBe('watchdog');
    expect(result.tierEvents[2].source).toBe('bench');
    expect(result.tierEvents[1].windowP95).toBe(24.3);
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

describe('bench 模式解析', () => {
  it('cycle / long / entry / manual / switch / display 显式识别，其它回落到 pose', () => {
    expect(parseBenchMode('cycle')).toBe('cycle');
    expect(parseBenchMode('long')).toBe('long');
    expect(parseBenchMode('entry')).toBe('entry');
    expect(parseBenchMode('manual')).toBe('manual');
    expect(parseBenchMode('switch')).toBe('switch');
    expect(parseBenchMode('display')).toBe('display');
    expect(parseBenchMode('pose')).toBe('pose');
    expect(parseBenchMode(null)).toBe('pose');
    expect(parseBenchMode('unknown')).toBe('pose');
  });
});

describe('cycle 分段', () => {
  it('180s 均分 4 段：high → mid → low → high，每段 45s、切档后 2s 稳定', () => {
    const plan = buildCyclePlan({ seconds: 180 });
    expect(plan.map((segment) => segment.tier)).toEqual([...CYCLE_TIERS]);
    expect(plan.map((segment) => segment.startMs)).toEqual([0, 45_000, 90_000, 135_000]);
    expect(plan.map((segment) => segment.endMs)).toEqual([45_000, 90_000, 135_000, 180_000]);
    expect(plan.map((segment) => segment.settleMs)).toEqual([0, 2_000, 2_000, 2_000]);
    expect(plan.map((segment) => segment.measureStartMs)).toEqual([
      0, 47_000, 92_000, 137_000,
    ]);
  });

  it('5s 短跑自动压缩 settle，保证每段仍有测量窗口', () => {
    const plan = buildCyclePlan({ seconds: 5 });
    expect(plan).toHaveLength(4);
    expect(plan[0].endMs).toBeCloseTo(1_250, 6);
    // settle 压到段长的 1/4
    expect(plan[1].settleMs).toBeCloseTo(312.5, 6);
    expect(plan[1].measureStartMs).toBeLessThan(plan[1].endMs);
  });

  it('分段边界归属与 settling 标记', () => {
    const plan = buildCyclePlan({ seconds: 180 });
    expect(cycleSegmentAt(plan, 0)).toEqual({ segment: plan[0], settling: false });
    expect(cycleSegmentAt(plan, 44_999).segment.index).toBe(0);
    expect(cycleSegmentAt(plan, 45_000)).toEqual({ segment: plan[1], settling: true });
    expect(cycleSegmentAt(plan, 47_000)).toEqual({ segment: plan[1], settling: false });
    expect(cycleSegmentAt(plan, 179_999).segment.index).toBe(3);
    // 超出终点仍落到最后一段，不越界
    expect(cycleSegmentAt(plan, 200_000).segment.index).toBe(3);
  });

  const cycleFrame = (
    timestampMs: number,
    tier: BenchFrame['tier'],
    warmup = false,
  ): BenchFrame => ({
    timestampMs,
    frameMs: 16.7,
    drawCalls: 20,
    triangles: 80_000,
    tier,
    warmup,
  });

  it('分段统计：切档首帧 + 段首 2s 稳定帧不进 steady，切档耗时带出', () => {
    const plan = buildCyclePlan({ seconds: 180 });
    const startAtMs = 1_000;
    const frames: BenchFrame[] = [];
    const tierByIndex = ['high', 'mid', 'low', 'high'] as const;
    for (let i = 0; i < 180; i += 1) {
      const tier = tierByIndex[Math.floor(i / 45)];
      // 切档发生在第 45/90/135 秒后的第一帧；随后 2s 也是 settle
      const warmup = [45, 46, 90, 91, 135, 136].includes(i);
      frames.push(cycleFrame(startAtMs + i * 1000, tier, warmup));
    }
    const switches = [
      { atMs: startAtMs + 45_000, from: 'high' as const, to: 'mid' as const, applyMs: 3.5 },
      { atMs: startAtMs + 90_000, from: 'mid' as const, to: 'low' as const, applyMs: 4.2 },
      { atMs: startAtMs + 135_000, from: 'low' as const, to: 'high' as const, applyMs: 5.1 },
    ];
    const result = buildBenchResult(
      buildInput(frames, {
        mode: 'cycle',
        durationSeconds: 180,
        warmupFrames: 0,
        startAtMs,
        cyclePlan: plan,
        switches,
        tierAtEnd: 'high',
        watchdogEnabled: false,
      }),
    );

    expect(result.mode).toBe('cycle');
    expect(result.segments).toHaveLength(4);
    expect(result.segments.map((segment) => segment.tier)).toEqual([...CYCLE_TIERS]);
    // 分段不重叠：raw 帧数正好铺满 180 帧
    expect(result.segments.reduce((sum, segment) => sum + segment.stats.raw.frames, 0)).toBe(180);
    // 第一段没有切档，steady 覆盖整段 45 帧
    expect(result.segments[0].switch).toBeNull();
    expect(result.segments[0].stats.steady.frames).toBe(45);
    // 后三段各有 2 帧 settle 预热被排除
    expect(result.segments[1].stats.raw.frames).toBe(45);
    expect(result.segments[1].stats.steady.frames).toBe(43);
    expect(result.segments[1].switch).toEqual({
      from: 'high',
      to: 'mid',
      applyMs: 3.5,
      firstFrameMs: 16.7,
    });
    expect(result.segments[2].switch?.applyMs).toBe(4.2);
    expect(result.segments[3].switch?.to).toBe('high');
    expect(result.segments[1].stats.steady.p95).toBe(16.7);
    // 其它模式的字段保持为空
    expect(result.buckets).toEqual([]);
    expect(result.drift).toBeNull();
  });

  it('buildSegmentResults 可直接对帧序列切片（不依赖 buildBenchResult）', () => {
    const plan = buildCyclePlan({ seconds: 4 });
    const frames = [
      cycleFrame(0, 'high'),
      cycleFrame(500, 'high'),
      cycleFrame(1000, 'mid', true),
      cycleFrame(1500, 'mid'),
      cycleFrame(2000, 'low'),
      cycleFrame(2500, 'low'),
      cycleFrame(3000, 'high'),
      cycleFrame(3500, 'high'),
    ];
    const segments = buildSegmentResults(frames, plan, 0);
    expect(segments.map((segment) => segment.stats.raw.frames)).toEqual([2, 2, 2, 2]);
    expect(segments[1].stats.steady.frames).toBe(1);
  });
});

describe('switch / manual / display 场景', () => {
  const sceneFrame = (
    timestampMs: number,
    tier: BenchFrame['tier'],
    warmup = false,
  ): BenchFrame => ({
    timestampMs,
    frameMs: 16.7,
    drawCalls: 20,
    triangles: 80_000,
    tier,
    warmup,
  });

  it('switch：90s 均分 6 段，low 起、反复升到 high', () => {
    const plan = buildCyclePlan({ seconds: 90, tiers: SWITCH_TIERS });
    expect(plan).toHaveLength(6);
    expect(plan.map((segment) => segment.tier)).toEqual([...SWITCH_TIERS]);
    expect(plan[0].startMs).toBe(0);
    expect(plan[0].endMs).toBe(15_000);
    expect(plan[5].startMs).toBe(75_000);
    expect(plan[5].endMs).toBe(90_000);
    // 段首 2s 稳定窗口只进 raw
    expect(plan[1].settleMs).toBe(2_000);
    expect(plan[0].settleMs).toBe(0);
  });

  it('manual：按实际切档切段，段首切档带 applyMs 与首帧', () => {
    const startAtMs = 1_000;
    const frames: BenchFrame[] = [];
    for (let i = 0; i < 20; i += 1) {
      const at = startAtMs + i * 1_000;
      const tier = at < 6_000 ? 'high' : at < 11_000 ? 'mid' : 'low';
      frames.push(sceneFrame(at, tier, at === 6_000 || at === 11_000));
    }
    const switches = [
      { atMs: 6_000, from: 'high' as const, to: 'mid' as const, applyMs: 12.5 },
      { atMs: 11_000, from: 'mid' as const, to: 'low' as const, applyMs: 18.2 },
    ];
    const segments = buildEventSegments(frames, switches, startAtMs, 20_000);

    expect(segments).toHaveLength(3);
    expect(segments.map((segment) => segment.tier)).toEqual(['high', 'mid', 'low']);
    expect(segments.map((segment) => segment.stats.raw.frames)).toEqual([5, 5, 10]);
    expect(segments[0].switch).toBeNull();
    expect(segments[1].switch).toEqual({
      from: 'high',
      to: 'mid',
      applyMs: 12.5,
      firstFrameMs: 16.7,
    });
    expect(segments[2].switch?.to).toBe('low');
    // 切档当帧标记为 warmup，不进 steady
    expect(segments[1].stats.steady.frames).toBe(4);
    expect(segments[2].stats.steady.frames).toBe(9);
  });

  it('display：75s 五阶段等分，带阶段标签；进入 / 退出耗时从入参带出', () => {
    const plan = buildDisplayPlan({ seconds: 75, tier: 'high' });
    expect(plan.map((segment) => segment.label)).toEqual([...DISPLAY_PHASE_LABELS]);
    expect(plan).toHaveLength(5);
    expect(plan[0].startMs).toBe(0);
    expect(plan[2].startMs).toBe(30_000);
    expect(plan[2].endMs).toBe(45_000);
    expect(plan[4].endMs).toBe(75_000);

    const frames = Array.from({ length: 80 }, (_, index) =>
      sceneFrame(index * 1_000, 'high'),
    );
    const result = buildBenchResult(
      buildInput(frames, {
        mode: 'display',
        durationSeconds: 75,
        warmupFrames: 0,
        cyclePlan: plan,
        phaseTransitions: [null, 26.4, 8.1, 7.5, 31.2],
        watchdogEnabled: false,
      }),
    );

    expect(result.segments).toHaveLength(5);
    expect(result.segments[2].label).toBe('display-closeup-500m');
    expect(result.segments[1].transitionMs).toBe(26.4);
    expect(result.segments[4].transitionMs).toBe(31.2);
    expect(result.segments[0].transitionMs).toBeUndefined();
    expect(result.segments[0].switch).toBeNull();
    expect(result.segments[2].stats.raw.frames).toBe(15);
  });

  it('manual 结果装配：mode=manual 时分段走事件、不做 60s 桶', () => {
    const frames = Array.from({ length: 21 }, (_, index) =>
      sceneFrame(index * 1_000, index < 7 ? 'high' : index < 14 ? 'mid' : 'low'),
    );
    const switches = [
      { atMs: 7_000, from: 'high' as const, to: 'mid' as const, applyMs: 11.1 },
      { atMs: 14_000, from: 'mid' as const, to: 'low' as const, applyMs: 21.9 },
    ];
    const result = buildBenchResult(
      buildInput(frames, {
        mode: 'manual',
        durationSeconds: 21,
        warmupFrames: 0,
        switches,
        watchdogEnabled: false,
      }),
    );

    expect(result.mode).toBe('manual');
    expect(result.segments.map((segment) => segment.tier)).toEqual(['high', 'mid', 'low']);
    expect(result.segments[1].switch?.applyMs).toBe(11.1);
    expect(result.buckets).toEqual([]);
    expect(result.drift).toBeNull();
  });
});

describe('long 桶与 heap', () => {
  const longFrame = (timestampMs: number, frameMs = 10): BenchFrame => ({
    timestampMs,
    frameMs,
    drawCalls: 20,
    triangles: 80_000,
    tier: 'high',
    warmup: false,
  });

  it('600s 按 60s 切成 10 个桶，边界与帧归属正确', () => {
    const frames = Array.from({ length: 600 }, (_, index) => longFrame(index * 1000));
    const buckets = buildBuckets(frames, LONG_BUCKET_MS, 600_000, 0);

    expect(buckets).toHaveLength(10);
    expect(buckets[0].startMs).toBe(0);
    expect(buckets[0].endMs).toBe(60_000);
    expect(buckets[9].startMs).toBe(540_000);
    expect(buckets[9].endMs).toBe(600_000);
    expect(buckets.reduce((sum, bucket) => sum + bucket.stats.frames, 0)).toBe(600);
    expect(buckets[0].stats.p95).toBe(10);
  });

  it('5s 短跑只有 1 个桶，endMs 按实际时长截断', () => {
    const frames = Array.from({ length: 5 }, (_, index) => longFrame(index * 1000));
    const buckets = buildBuckets(frames, LONG_BUCKET_MS, 5_000, 0);
    expect(buckets).toHaveLength(1);
    expect(buckets[0].startMs).toBe(0);
    expect(buckets[0].endMs).toBe(5_000);
    expect(buckets[0].stats.frames).toBe(5);
  });

  it('最长帧与 >100ms 帧落在对应桶里', () => {
    const frames = Array.from({ length: 600 }, (_, index) =>
      longFrame(index * 1000, index === 300 ? 150 : 10),
    );
    const buckets = buildBuckets(frames, LONG_BUCKET_MS, 600_000, 0);
    expect(buckets[5].stats.max).toBe(150);
    expect(buckets[5].stats.longFrames).toBe(1);
    expect(buckets[0].stats.longFrames).toBe(0);
  });

  it('heap 斜率：线性增长 1MB/min，首尾差与样本数正确', () => {
    const samples: HeapSample[] = [
      { atMs: 0, usedMB: 20 },
      { atMs: 60_000, usedMB: 21 },
      { atMs: 120_000, usedMB: 22 },
    ];
    expect(heapSlopeMBPerMinute(samples)).toBe(1);
    const summary = summarizeHeap(samples);
    expect(summary).toEqual({
      samples: 3,
      firstMB: 20,
      lastMB: 22,
      deltaMB: 2,
      slopeMBPerMinute: 1,
    });
    expect(heapSlopeMBPerMinute([{ atMs: 0, usedMB: 20 }])).toBeNull();
    expect(heapSlopeMBPerMinute([])).toBeNull();
    expect(summarizeHeap([])).toBeNull();
    // 完全持平的序列斜率为 0，而不是 null
    expect(
      heapSlopeMBPerMinute([
        { atMs: 0, usedMB: 20 },
        { atMs: 60_000, usedMB: 20 },
      ]),
    ).toBe(0);
  });

  it('P95 桶漂移：末桶超过首桶 15% 且 >2ms 才判漂移', () => {
    const bucket = (p95: number, frames = 10) => ({
      index: 0,
      startMs: 0,
      endMs: 60_000,
      stats: {
        frames,
        p50: p95,
        p95,
        p99: p95,
        max: p95,
        avg: p95,
        avgFps: 60,
        longFrames: 0,
      },
      rendererStats: {
        avgDrawCalls: 20,
        maxDrawCalls: 20,
        avgTriangles: 80_000,
        maxTriangles: 80_000,
      },
    });
    expect(detectP95Drift([bucket(20), bucket(30)])?.drifted).toBe(true);
    expect(detectP95Drift([bucket(20), bucket(23)])?.drifted).toBe(false);
    expect(detectP95Drift([bucket(20)])).toBeNull();
    // 空桶不参与漂移判断
    expect(detectP95Drift([bucket(20), bucket(0, 0), bucket(21)])?.lastP95).toBe(21);
  });

  it('long 结果带 buckets / heapSeries / drift / tierEvents', () => {
    const frames = Array.from({ length: 600 }, (_, index) => longFrame(index * 1000));
    const heapSeries: HeapSample[] = Array.from({ length: 11 }, (_, index) => ({
      atMs: index * 60_000,
      usedMB: 30 + index * 0.5,
    }));
    const result = buildBenchResult(
      buildInput(frames, {
        mode: 'long',
        durationSeconds: 600,
        warmupFrames: 0,
        startAtMs: 0,
        heapSeries,
        tierAtEnd: 'high',
      }),
    );

    expect(result.mode).toBe('long');
    expect(result.segments).toEqual([]);
    expect(result.buckets).toHaveLength(10);
    expect(result.drift?.firstP95).toBe(10);
    expect(result.drift?.drifted).toBe(false);
    expect(result.heapSeries).toHaveLength(11);
    expect(result.heapSummary?.slopeMBPerMinute).toBe(0.5);
    expect(result.tierEvents).toEqual([]);
    expect(result.watchdogEnabled).toBe(true);
    expect(result.stats.raw.max).toBe(10);
  });
});
