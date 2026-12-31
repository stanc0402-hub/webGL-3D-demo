import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_ROAD_MARKING_STATS,
  LANDMARK_BRIDGE_NAMES,
  ROAD_MARKING,
  buildRoadMarkingGeometry,
  isExcludedBridgeRoad,
  laneCountForClass,
  markingFadeForDistance,
  markingMetricsForClass,
  type MarkingRoad,
  type RoadMarkingGeometry,
} from './roadMarkings';

const flat = (): number => 50;
const metric = (): { width: number; sampleHalf: number } => ({ width: 14.6, sampleHalf: 13 });

function build(roads: MarkingRoad[], heightAt = flat): RoadMarkingGeometry {
  return buildRoadMarkingGeometry(roads, {
    heightAt,
    metricsForClass: metric,
  });
}

/** 统计某种模式（0 实线 / 1 虚线 / 2 斑马线）的三角形数 */
function trianglesByMode(data: RoadMarkingGeometry): Record<number, number> {
  const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0 };
  for (let i = 0; i < data.indices.length; i += 3) {
    const mode = Math.round(data.markings[data.indices[i] * 2 + 1]);
    counts[mode] = (counts[mode] ?? 0) + 1;
  }
  return counts;
}

describe('道路标线生成', () => {
  it('按道路等级给车道数：主干 4–6、次干 4、支路 2，不可画标线的等级为 0', () => {
    expect(laneCountForClass('motorway')).toBe(6);
    expect(laneCountForClass('trunk')).toBe(6);
    expect(laneCountForClass('primary')).toBe(4);
    expect(laneCountForClass('secondary')).toBe(4);
    expect(laneCountForClass('tertiary')).toBe(2);
    expect(laneCountForClass('residential')).toBe(2);
    expect(laneCountForClass('footway')).toBe(0);
    expect(laneCountForClass('service')).toBe(0);
    expect(laneCountForClass('primary_link')).toBe(0);
  });

  it('单车道支路只画一条中心白虚线，不产生双黄线', () => {
    const data = build([
      { name: '小街', class: 'tertiary', path: [0, 0, 400, 0] },
    ]);
    expect(data.stats.laneLines).toBe(1);
    const modes = trianglesByMode(data);
    expect(modes[0]).toBe(0);
    expect(modes[1]).toBeGreaterThan(0);
    expect(data.stats.crosswalks).toBe(0);
    expect(data.stats.stopLines).toBe(0);
  });

  it('主干 × 次干路口：双黄 + 白虚线、4 条斑马线、4 条停止线，路口内不断线穿行', () => {
    const data = build([
      { name: '主干路', class: 'primary', path: [0, 0, 400, 0] },
      { name: '次干路', class: 'secondary', path: [200, -200, 200, 200] },
    ]);
    expect(data.stats.intersections).toBe(1);
    expect(data.stats.crosswalks).toBe(4);
    expect(data.stats.stopLines).toBe(4);
    const modes = trianglesByMode(data);
    expect(modes[0]).toBeGreaterThan(0);
    expect(modes[1]).toBeGreaterThan(0);
    expect(modes[2]).toBeGreaterThan(0);

    // 虚线 / 实线顶点都必须落在斑马线 + 停止线之外（路面 y 为 50 + 2.1 + 0.1）
    const clear = 5.615 + ROAD_MARKING.crosswalkInset + ROAD_MARKING.crosswalkDepth +
      ROAD_MARKING.stopLineGap + ROAD_MARKING.stopLineWidth + 0.2;
    for (let i = 0; i < data.markings.length; i += 2) {
      const mode = Math.round(data.markings[i + 1]);
      if (mode === 2) continue;
      const east = data.positions[(i / 2) * 3];
      const north = -data.positions[(i / 2) * 3 + 2];
      const onPrimary = Math.abs(north) < 1e-6;
      if (onPrimary) expect(Math.abs(east - 200)).toBeGreaterThan(clear - 1e-6);
    }
  });

  it('地标桥所在道路不生成标线', () => {
    for (const name of LANDMARK_BRIDGE_NAMES) {
      expect(isExcludedBridgeRoad(name)).toBe(true);
      const data = build([{ name, class: 'primary', path: [0, 0, 400, 0] }]);
      expect(data.triangles).toBe(0);
    }
    expect(isExcludedBridgeRoad('普通桥')).toBe(false);
  });

  it('同一输入重复构建结果完全一致（确定性）', () => {
    const roads: MarkingRoad[] = [
      { name: 'A', class: 'primary', path: [0, 0, 300, 0, 300, 300] },
      { name: 'B', class: 'secondary', path: [150, -100, 150, 400] },
      { name: 'C', class: 'tertiary', path: [-80, 120, 500, 120] },
    ];
    const a = build(roads);
    const b = build(roads);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.colors)).toEqual(Array.from(b.colors));
    expect(Array.from(a.markings)).toEqual(Array.from(b.markings));
    expect(Array.from(a.indices)).toEqual(Array.from(b.indices));
    expect(a.stats).toEqual(b.stats);
  });

  it('标线随距离淡出：500m 全显，1500m 起隐藏', () => {
    expect(markingFadeForDistance(500)).toBe(1);
    expect(markingFadeForDistance(1000)).toBe(1);
    expect(markingFadeForDistance(1250)).toBeGreaterThan(0);
    expect(markingFadeForDistance(1250)).toBeLessThan(1);
    expect(markingFadeForDistance(1500)).toBe(0);
    expect(markingFadeForDistance(12000)).toBe(0);
    expect(markingFadeForDistance(Number.NaN)).toBe(0);
  });

  it('展示路面宽与地形采样半宽跟随道路等级', () => {
    const primary = markingMetricsForClass('primary');
    const residential = markingMetricsForClass('residential');
    expect(primary.width).toBeCloseTo(14.6, 5);
    expect(primary.sampleHalf).toBeCloseTo(13, 5);
    expect(residential.width).toBeLessThan(primary.width);
    expect(residential.sampleHalf).toBeCloseTo(4.5, 5);
  });

  it('空统计是稳定的零值', () => {
    expect(EMPTY_ROAD_MARKING_STATS.triangles).toBe(0);
  });
});

describe('真实两城路网标线预算', () => {
  const load = (city: string): MarkingRoad[] => {
    const url = new URL(`../../public/assets/${city}/roads.json`, import.meta.url);
    const parsed = JSON.parse(readFileSync(url, 'utf8')) as { items: MarkingRoad[] };
    return parsed.items;
  };

  it.each(['zhuzhou', 'changsha'])('%s：标线三角形 ≤30k、斑马线 / 停止线存在且构建确定', (city) => {
    const roads = load(city);
    const options = { heightAt: flat, metricsForClass: markingMetricsForClass };
    const started = Date.now();
    const first = buildRoadMarkingGeometry(roads, options);
    const elapsed = Date.now() - started;
    const second = buildRoadMarkingGeometry(roads, options);

    expect(first.triangles).toBeLessThanOrEqual(30_000);
    expect(first.triangles).toBeGreaterThan(0);
    expect(first.stats.crosswalks).toBeGreaterThan(0);
    expect(first.stats.stopLines).toBeGreaterThan(0);
    expect(first.stats.intersections).toBeGreaterThan(0);
    expect(first.stats.intersections).toBeLessThan(3000);
    expect(Array.from(first.positions)).toEqual(Array.from(second.positions));
    expect(Array.from(first.indices)).toEqual(Array.from(second.indices));
    expect(first.stats).toEqual(second.stats);
    // 构建耗时只做上限保护，避免路口网格退化成 O(n²)
    expect(elapsed).toBeLessThan(5000);
  });
});
