import { describe, expect, it } from 'vitest';
import { buildRoadRibbonGeometry } from './roadRibbon';

describe('展示模式道路带', () => {
  const paths = [
    [0, 0, 1000, 0, 1000, 1000],
    [200, 200, 300, 300],
  ];
  const heightAt = () => 50;

  it('两段折线 × 两次 pass 生成正确的三角形数，顶点贴地抬高', () => {
    const data = buildRoadRibbonGeometry(paths, heightAt, [
      { width: 26, yOffset: 0.9, color: [1, 1, 1] },
      { width: 14, yOffset: 1.15, color: [0.9, 0.6, 0.3] },
    ], { maxSubdivisions: 0 });
    // 3 个路段 × 2 个 pass × 2 个三角形
    expect(data.triangles).toBe(3 * 2 * 2);
    expect(data.indices.length).toBe(data.triangles * 3);
    expect(data.positions.length / 3).toBe(3 * 2 * 4);
    // 所有顶点都在地面 + 抬高之上
    for (let i = 1; i < data.positions.length; i += 3) {
      expect(data.positions[i]).toBeGreaterThan(50);
    }
  });

  it('沿路自适应细分：平路保持整段，起伏路段二分贴合地形', () => {
    const flat = buildRoadRibbonGeometry([[0, 0, 190, 0]], heightAt, [
      { width: 26, yOffset: 1.5, color: [1, 1, 1] },
    ], { maxSubdivisions: 4 });
    expect(flat.triangles).toBe(2);

    // 中间隆起 3m：必须细分才能贴住地形
    const hill = (east: number): number =>
      50 + 3 * Math.sin((Math.min(190, Math.max(0, east)) / 190) * Math.PI);
    const bumpy = buildRoadRibbonGeometry([[0, 0, 190, 0]], hill, [
      { width: 26, yOffset: 1.5, color: [1, 1, 1] },
    ], { maxSubdivisions: 4 });
    expect(bumpy.triangles).toBeGreaterThan(flat.triangles);
  });

  it('描边先画、核心后画，颜色按 pass 写入顶点色', () => {
    const data = buildRoadRibbonGeometry([[0, 0, 100, 0]], heightAt, [
      { width: 26, yOffset: 0.9, color: [1, 0.98, 0.9] },
      { width: 14, yOffset: 1.15, color: [0.9, 0.6, 0.3] },
    ], { maxSubdivisions: 0 });
    expect(data.triangles).toBe(4);
    // 前 4 个顶点是描边，后 4 个是核心
    expect(data.colors[0]).toBeCloseTo(1, 6);
    expect(data.colors[3 * 4 + 1]).toBeCloseTo(0.6, 6);
  });

  it('空心描边只生成左右两条，核心仍是一整条', () => {
    const data = buildRoadRibbonGeometry([[0, 0, 100, 0]], heightAt, [
      { width: 26, innerWidth: 14.2, yOffset: 1.2, color: [1, 1, 1] },
      { width: 14.6, yOffset: 1.8, color: [0.9, 0.6, 0.3] },
    ], { maxSubdivisions: 0 });
    // 描边 2 条 × 2 三角形 + 核心 2 三角形
    expect(data.triangles).toBe(6);
    expect(data.positions.length / 3).toBe(12);
  });

  it('空折线不生成几何', () => {
    const data = buildRoadRibbonGeometry([], heightAt, [
      { width: 26, yOffset: 0.9, color: [1, 1, 1] },
    ]);
    expect(data.triangles).toBe(0);
    expect(data.positions.length).toBe(0);
  });

  it('横坡上核心与描边共面：核心整体高出 yOffset 差值，不会被奶油描边穿透', () => {
    // 6% 横坡：宽 26m 的描边两角高差约 1.56m，窄核心若单独采样会被盖住
    const slope = (east: number): number => 50 + east * 0.06;
    const data = buildRoadRibbonGeometry([[0, 0, 100, 0]], slope, [
      { width: 26, yOffset: 0.9, color: [1, 1, 1] },
      { width: 14, yOffset: 1.5, color: [0.9, 0.6, 0.3] },
    ], { maxSubdivisions: 0 });
    const yAt = (index: number): number => data.positions[index * 3 + 1];
    const average = (from: number, count: number): number => {
      let sum = 0;
      for (let i = from; i < from + count; i += 1) sum += yAt(i);
      return sum / count;
    };
    expect(average(4, 4) - average(0, 4)).toBeCloseTo(0.6, 4);
  });
});
