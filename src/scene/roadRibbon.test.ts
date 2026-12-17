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
    ]);
    // 3 个路段 × 2 个 pass × 2 个三角形
    expect(data.triangles).toBe(3 * 2 * 2);
    expect(data.indices.length).toBe(data.triangles * 3);
    expect(data.positions.length / 3).toBe(3 * 2 * 4);
    // 所有顶点都在地面 + 抬高之上
    for (let i = 1; i < data.positions.length; i += 3) {
      expect(data.positions[i]).toBeGreaterThan(50);
    }
  });

  it('描边先画、核心后画，颜色按 pass 写入顶点色', () => {
    const data = buildRoadRibbonGeometry([[0, 0, 100, 0]], heightAt, [
      { width: 26, yOffset: 0.9, color: [1, 0.98, 0.9] },
      { width: 14, yOffset: 1.15, color: [0.9, 0.6, 0.3] },
    ]);
    expect(data.triangles).toBe(4);
    // 前 4 个顶点是描边，后 4 个是核心
    expect(data.colors[0]).toBeCloseTo(1, 6);
    expect(data.colors[3 * 4 + 1]).toBeCloseTo(0.6, 6);
  });

  it('空折线不生成几何', () => {
    const data = buildRoadRibbonGeometry([], heightAt, [
      { width: 26, yOffset: 0.9, color: [1, 1, 1] },
    ]);
    expect(data.triangles).toBe(0);
    expect(data.positions.length).toBe(0);
  });
});
