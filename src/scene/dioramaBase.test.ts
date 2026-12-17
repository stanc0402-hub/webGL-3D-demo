import { describe, expect, it } from 'vitest';
import { roundedRectPath } from './dioramaBase';
import { DIORAMA } from './palette';

describe('悬浮沙盘厚板', () => {
  it('板深在 -180～-220m 之间', () => {
    expect(DIORAMA.baseY).toBeLessThanOrEqual(-180);
    expect(DIORAMA.baseY).toBeGreaterThanOrEqual(-220);
  });

  it('外沿 4.5km、四角圆角（拐角顶点都落在半径 260m 的圆弧上）', () => {
    const points = roundedRectPath(DIORAMA.outerHalfExtent, DIORAMA.cornerRadius);
    expect(Math.max(...points.map((point) => Math.abs(point.x)))).toBeCloseTo(
      DIORAMA.outerHalfExtent,
      6,
    );
    expect(Math.max(...points.map((point) => Math.abs(point.z)))).toBeCloseTo(
      DIORAMA.outerHalfExtent,
      6,
    );

    // 圆角区：|x| 与 |z| 都超过直边半长 h 的点必须在圆弧上（到角心距离 = 半径），
    // 不存在直角顶点 (h+260, h+260)
    const h = DIORAMA.outerHalfExtent - DIORAMA.cornerRadius;
    const cornerPoints = points.filter(
      (point) => Math.abs(point.x) > h + 1e-6 && Math.abs(point.z) > h + 1e-6,
    );
    expect(cornerPoints.length).toBeGreaterThan(0);
    for (const point of cornerPoints) {
      const distance = Math.hypot(Math.abs(point.x) - h, Math.abs(point.z) - h);
      expect(distance).toBeCloseTo(DIORAMA.cornerRadius, 3);
    }
  });
});
