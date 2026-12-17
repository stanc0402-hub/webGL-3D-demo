import { describe, expect, it } from 'vitest';
import { CLOUD_FIELD, cloudPlacements, cloudPositionAt } from './clouds';
import { DIORAMA } from './palette';

describe('展示模式云数量与分布', () => {
  it('默认 8–12 组，且全部在板缘外侧', () => {
    const placements = cloudPlacements();
    expect(placements.length).toBeGreaterThanOrEqual(8);
    expect(placements.length).toBeLessThanOrEqual(12);
    expect(CLOUD_FIELD.count).toBeGreaterThanOrEqual(8);
    expect(CLOUD_FIELD.count).toBeLessThanOrEqual(12);

    for (const placement of placements) {
      expect(placement.radius).toBeGreaterThan(DIORAMA.outerHalfExtent);
      expect(placement.width).toBeGreaterThan(0);
      expect(placement.height).toBeGreaterThan(0);
      expect(placement.driftDegPerSec).toBeGreaterThan(0);
    }
  });

  it('绕板分布：四个方位角区间都有云', () => {
    const quadrants = new Set(
      cloudPlacements().map((placement) => Math.floor(((placement.angleDeg % 360) + 360) % 360 / 90)),
    );
    expect(quadrants.size).toBe(4);
  });

  it('布置是确定性的（刷新 / 切城不跳变）', () => {
    expect(cloudPlacements()).toEqual(cloudPlacements());
  });
});

describe('云朵缓慢漂移', () => {
  it('120s 内角度增量 ≤ 90°，水平半径不变，上下浮动 ≤ 20m', () => {
    for (const placement of cloudPlacements()) {
      const start = cloudPositionAt(placement, 0);
      const later = cloudPositionAt(placement, 120);
      expect(Math.hypot(start.x, start.z)).toBeCloseTo(placement.radius, 6);
      expect(Math.hypot(later.x, later.z)).toBeCloseTo(placement.radius, 6);

      const startAngle = Math.atan2(start.z, start.x);
      const laterAngle = Math.atan2(later.z, later.x);
      const deltaDeg = Math.abs(
        ((((laterAngle - startAngle) * 180) / Math.PI + 540) % 360) - 180,
      );
      expect(deltaDeg).toBeLessThanOrEqual(90);
      expect(Math.abs(later.y - placement.y)).toBeLessThanOrEqual(CLOUD_FIELD.bobMeters + 1e-6);
    }
  });
});
