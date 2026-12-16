import { describe, expect, it } from 'vitest';
import { lightSpaceBasis, snapResidual, snapShadowCenter, texelWorldSize } from './shadowSnap';

const LIGHT = { x: 320, y: 520, z: -180 };
const WORLD_SIZE = 1000; // 阴影相机覆盖 2×500m
const MAP_SIZE = 2048;

describe('阴影 texel 尺寸', () => {
  it('= 阴影相机宽度 / 贴图边长', () => {
    expect(texelWorldSize({ worldSize: WORLD_SIZE, mapSize: MAP_SIZE })).toBeCloseTo(
      1000 / 2048,
      9,
    );
    expect(texelWorldSize({ worldSize: 1000, mapSize: 0 })).toBe(1);
  });
});

describe('阴影中心 texel snapping', () => {
  const texel = texelWorldSize({ worldSize: WORLD_SIZE, mapSize: MAP_SIZE });

  it('吸附后落在光空间 texel 网格上（残差 < 0.5 texel）', () => {
    for (const target of [
      { x: 0, y: 55, z: 0 },
      { x: 137.3, y: 61, z: -512.8 },
      { x: -1899, y: 40, z: 1900 },
    ]) {
      const snapped = snapShadowCenter(target, LIGHT, texel);
      expect(snapResidual(snapped, LIGHT, texel)).toBeLessThan(0.5);
    }
  });

  it('吸附偏移不超过半个 texel 对角线', () => {
    const target = { x: 123.4, y: 55.6, z: -78.9 };
    const snapped = snapShadowCenter(target, LIGHT, texel);
    const delta = Math.hypot(snapped.x - target.x, snapped.y - target.y, snapped.z - target.z);
    expect(delta).toBeLessThanOrEqual(texel * Math.SQRT1_2 + 1e-6);
  });

  it('同一 texel 内的微小移动只沿光方向变化，横向完全不变（不闪烁）', () => {
    const { right, up } = lightSpaceBasis(LIGHT);
    const lateral = (p: { x: number; y: number; z: number }): [number, number] => [
      p.x * right.x + p.y * right.y + p.z * right.z,
      p.x * up.x + p.y * up.y + p.z * up.z,
    ];

    const anchor = snapShadowCenter({ x: 500, y: 55, z: 300 }, LIGHT, texel);
    const [aRight, aUp] = lateral(anchor);

    for (const jitter of [texel * 0.1, -texel * 0.1, texel * 0.15]) {
      const snapped = snapShadowCenter({ ...anchor, x: anchor.x + jitter }, LIGHT, texel);
      const [bRight, bUp] = lateral(snapped);
      expect(bRight).toBeCloseTo(aRight, 9);
      expect(bUp).toBeCloseTo(aUp, 9);
    }
  });

  it('沿光方向移动相机不会改变吸附结果', () => {
    const { dir } = lightSpaceBasis(LIGHT);
    const base = { x: 120, y: 55, z: -60 };
    const snappedBase = snapShadowCenter(base, LIGHT, texel);
    const moved = {
      x: base.x + dir.x * 3,
      y: base.y + dir.y * 3,
      z: base.z + dir.z * 3,
    };
    const snappedMoved = snapShadowCenter(moved, LIGHT, texel);
    const { right, up } = lightSpaceBasis(LIGHT);
    const lateral = (p: { x: number; y: number; z: number }): [number, number] => [
      p.x * right.x + p.y * right.y + p.z * right.z,
      p.x * up.x + p.y * up.y + p.z * up.z,
    ];
    const [aRight, aUp] = lateral(snappedBase);
    const [bRight, bUp] = lateral(snappedMoved);
    expect(bRight).toBeCloseTo(aRight, 9);
    expect(bUp).toBeCloseTo(aUp, 9);
  });

  it('幂等：重复吸附不再改变位置', () => {
    const once = snapShadowCenter({ x: 42.42, y: 55, z: -17.17 }, LIGHT, texel);
    const twice = snapShadowCenter(once, LIGHT, texel);
    expect(twice.x).toBeCloseTo(once.x, 9);
    expect(twice.y).toBeCloseTo(once.y, 9);
    expect(twice.z).toBeCloseTo(once.z, 9);
  });

  it('跨 texel 移动时会步进到下一个网格点', () => {
    const base = { x: 0, y: 55, z: 0 };
    const snappedBase = snapShadowCenter(base, LIGHT, texel);
    const far = snapShadowCenter({ x: 0, y: 55, z: 3 }, LIGHT, texel);
    expect(Math.hypot(far.x - snappedBase.x, far.z - snappedBase.z)).toBeGreaterThan(0);
  });

  it('texel 非正时原样返回，不产生 NaN', () => {
    const target = { x: 1, y: 2, z: 3 };
    expect(snapShadowCenter(target, LIGHT, 0)).toEqual(target);
  });
});
