import { describe, expect, it } from 'vitest';
import {
  BENCH_POSES,
  BenchTimeline,
  benchStats,
  isBenchComplete,
  percentile,
  summarizeRenderer,
  type BenchFrame,
} from './bench';

const frame = (frameMs: number, calls = 20, triangles = 80_000): BenchFrame => ({
  timestampMs: 0,
  frameMs,
  drawCalls: calls,
  triangles,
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
