import { describe, expect, it } from 'vitest';
import {
  BOUNDS_MARGIN_M,
  CAMERA_LIMIT_M,
  MIN_TERRAIN_CLEARANCE_M,
  WORLD_HALF_EXTENT_M,
  ZOOM_LIMITS,
  applyCameraConstraints,
  clampCamera,
  clampDistance,
  clampHorizontal,
  clampTarget,
} from './cameraBounds';

describe('相机边界常量', () => {
  it('4×4km 留 100m 余量后是 ±1900m', () => {
    expect(WORLD_HALF_EXTENT_M).toBe(2000);
    expect(BOUNDS_MARGIN_M).toBe(100);
    expect(CAMERA_LIMIT_M).toBe(1900);
  });
});

describe('水平 clamp', () => {
  it('把越界坐标夹到 ±1900', () => {
    expect(clampHorizontal(2500)).toBe(1900);
    expect(clampHorizontal(-2500)).toBe(-1900);
    expect(clampHorizontal(1200)).toBe(1200);
  });

  it('非有限值回落到 0，不把 NaN 传进相机', () => {
    expect(clampHorizontal(Number.NaN)).toBe(0);
    expect(clampHorizontal(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('clampTarget 返回是否发生夹取', () => {
    const target = { x: 2600, z: -2100 };
    expect(clampTarget(target)).toBe(true);
    expect(target.x).toBe(1900);
    expect(target.z).toBe(-1900);

    const inside = { x: 100, z: 200 };
    expect(clampTarget(inside)).toBe(false);
  });

  it('clampCamera 夹取相机自身坐标', () => {
    const camera = { x: -1901, z: 1901 };
    expect(clampCamera(camera)).toBe(true);
    expect(camera).toEqual({ x: -1900, z: 1900 });
  });
});

describe('缩放距离 clamp', () => {
  it('限制在 60–3200m', () => {
    expect(ZOOM_LIMITS).toEqual({ min: 60, max: 3200 });
    expect(clampDistance(10)).toBe(60);
    expect(clampDistance(99999)).toBe(3200);
    expect(clampDistance(1000)).toBe(1000);
    expect(clampDistance(Number.NaN)).toBe(60);
  });
});

describe('applyCameraConstraints', () => {
  it('相机拖到 3000m 时被夹回 1900m', () => {
    const camera = { x: 3000, y: 600, z: 0 };
    const target = { x: 0, y: 55, z: 0 };
    const report = applyCameraConstraints(camera, target, () => 30);

    expect(camera.x).toBe(1900);
    expect(report.clampedHorizontal).toBe(true);
    expect(report.raisedFromTerrain).toBe(false);
  });

  it('目标点也被夹在范围内', () => {
    const camera = { x: 0, y: 600, z: 4000 };
    const target = { x: 0, y: 55, z: 5000 };
    applyCameraConstraints(camera, target, () => 30);

    expect(target.z).toBe(1900);
    expect(camera.z).toBe(1900);
  });

  it('相机不允许钻到地形以下', () => {
    const camera = { x: 0, y: 10, z: 0 };
    const target = { x: 0, y: 55, z: 0 };
    const report = applyCameraConstraints(camera, target, () => 40);

    expect(report.raisedFromTerrain).toBe(true);
    expect(camera.y).toBe(40 + MIN_TERRAIN_CLEARANCE_M);
  });

  it('超出最大缩放距离时沿视线方向拉回 3200m', () => {
    const camera = { x: 0, y: 5000, z: 0 };
    const target = { x: 0, y: 55, z: 0 };
    const report = applyCameraConstraints(camera, target, () => 30);

    expect(report.distance).toBeCloseTo(3200, 6);
    expect(camera.y).toBeCloseTo(55 + 3200, 6);
  });

  it('展示模式：跳过 ±1900m 水平夹取，使用自定义缩放范围', () => {
    // 展示机位在板外约 6–9km，相机水平坐标远超 1900m，不能被夹回板内
    const camera = { x: -4200, y: 5600, z: 6800 };
    const target = { x: 0, y: -45, z: 0 };
    const report = applyCameraConstraints(camera, target, () => 60, {
      skipHorizontal: true,
      minDistance: 6000,
      maxDistance: 10000,
      clearance: 40,
    });

    expect(report.clampedHorizontal).toBe(false);
    expect(camera.x).toBeCloseTo(-4200, 6);
    expect(camera.z).toBeCloseTo(6800, 6);
    expect(report.distance).toBeGreaterThan(6000);
    expect(report.distance).toBeLessThanOrEqual(10000);
  });

  it('展示模式：距离超出上限时沿视线拉回，水平坐标不成比例夹取', () => {
    const camera = { x: -4200, y: 5600, z: 6800 };
    const target = { x: 0, y: -45, z: 0 };
    const report = applyCameraConstraints(camera, target, () => 60, {
      skipHorizontal: true,
      minDistance: 6000,
      maxDistance: 9000,
    });

    expect(report.distance).toBeCloseTo(9000, 4);
    expect(camera.x).toBeLessThan(0);
    expect(camera.z).toBeGreaterThan(0);
  });
});
