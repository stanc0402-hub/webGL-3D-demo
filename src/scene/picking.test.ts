import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  HIGHLIGHT_BOOST,
  brightenColor,
  buildPickTiles,
  isHighlighted,
  queryPickCandidates,
  resolveInstanceId,
  screenToNdc,
  tileKeyAt,
  type PickableBuilding,
} from './picking';

function building(overrides: Partial<PickableBuilding> = {}): PickableBuilding {
  return {
    id: 0,
    x: 0,
    z: 0,
    width: 10,
    depth: 10,
    height: 20,
    rotation: 0,
    baseY: 55,
    ...overrides,
  };
}

describe('屏幕坐标反查 NDC', () => {
  const rect = { left: 100, top: 50, width: 800, height: 600 };

  it('画布中心映射到 (0,0)', () => {
    const point = screenToNdc(500, 350, rect);
    expect(point.x).toBeCloseTo(0, 12);
    expect(point.y).toBeCloseTo(0, 12);
  });

  it('四角映射到 ±1，且 y 轴向上', () => {
    expect(screenToNdc(100, 50, rect)).toEqual({ x: -1, y: 1 });
    expect(screenToNdc(900, 650, rect)).toEqual({ x: 1, y: -1 });
  });

  it('画布有偏移时先减掉 left/top', () => {
    const point = screenToNdc(500, 350, { left: 0, top: 0, width: 800, height: 600 });
    expect(point.x).toBeCloseTo(0.25, 10);
    expect(point.y).toBeCloseTo(-1 / 6, 10);
  });

  it('画布外返回超界值，由调用方丢弃', () => {
    const point = screenToNdc(1000, 350, rect);
    expect(point.x).toBeGreaterThan(1);
  });

  it('宽高为 0 时不会除零', () => {
    const point = screenToNdc(10, 10, { left: 0, top: 0, width: 0, height: 0 });
    expect(Number.isFinite(point.x)).toBe(true);
    expect(Number.isFinite(point.y)).toBe(true);
  });
});

describe('500m 瓦片键', () => {
  it('正负坐标都能落到稳定瓦片', () => {
    expect(tileKeyAt(0, 0)).toBe('0:0');
    expect(tileKeyAt(499, 499)).toBe('0:0');
    expect(tileKeyAt(-1, 0)).toBe('-1:0');
    expect(tileKeyAt(500, 500)).toBe('1:1');
    expect(tileKeyAt(-500, -500)).toBe('-1:-1');
    expect(tileKeyAt(1500, -1500)).toBe('3:-3');
  });
});

describe('瓦片 AABB 粗筛', () => {
  const buildings = [
    building({ id: 7, x: 10, z: 10 }),
    building({ id: 3, x: 20, z: 20 }),
    building({ id: 9, x: 600, z: 600, baseY: 62 }),
  ];
  const tiles = buildPickTiles(buildings);

  it('同瓦片建筑分到一组，不同瓦片各自成组', () => {
    const zero = tiles.find((tile) => tile.key === '0:0');
    expect(zero?.ids.sort()).toEqual([3, 7]);
    expect(tiles.find((tile) => tile.key === '1:1')?.ids).toEqual([9]);
  });

  it('瓦片 AABB 覆盖基底与屋顶', () => {
    const zero = tiles.find((tile) => tile.key === '0:0');
    expect(zero?.box.min.y).toBe(55);
    expect(zero?.box.max.y).toBe(55 + 20 + 1);
    expect(zero?.box.min.x).toBeLessThanOrEqual(5);
    expect(zero?.box.max.x).toBeGreaterThanOrEqual(25);
  });

  it('旋转后的角点也被 AABB 包住', () => {
    const rotated = buildPickTiles([building({ id: 1, rotation: Math.PI / 4 })]);
    // 10×10 旋转 45° 后半宽 ≈ 7.07，AABB 从 ±5 扩张到 ±7.07
    expect(rotated[0].box.max.x).toBeGreaterThan(6.9);
    expect(rotated[0].box.min.x).toBeLessThan(-6.9);
    expect(rotated[0].box.min.z).toBeLessThan(-6.9);
  });

  it('竖直射线穿过某瓦片时只返回该瓦片内的建筑', () => {
    const ray = new THREE.Ray(new THREE.Vector3(10, 1000, 10), new THREE.Vector3(0, -1, 0));
    const candidates = queryPickCandidates(tiles, ray);
    expect([...candidates].sort()).toEqual([3, 7]);
  });

  it('射线落在瓦片外时候选为空，可直接跳过 raycast', () => {
    const ray = new THREE.Ray(new THREE.Vector3(1800, 1000, 1800), new THREE.Vector3(0, -1, 0));
    expect(queryPickCandidates(tiles, ray).size).toBe(0);
  });

  it('候选集合可复用，每次查询先清空', () => {
    const out = new Set<number>([99]);
    const hit = new THREE.Ray(new THREE.Vector3(600, 1000, 600), new THREE.Vector3(0, -1, 0));
    queryPickCandidates(tiles, hit, out);
    expect([...out]).toEqual([9]);
    queryPickCandidates(
      tiles,
      new THREE.Ray(new THREE.Vector3(1800, 1000, 1800), new THREE.Vector3(0, -1, 0)),
      out,
    );
    expect(out.size).toBe(0);
  });
});

describe('instanceId → 建筑记录下标', () => {
  const ids = [5, 2, 9];

  it('合批后实例顺序与记录顺序不同，必须经 ids 反查', () => {
    expect(resolveInstanceId(0, ids, 3)).toBe(5);
    expect(resolveInstanceId(1, ids, 3)).toBe(2);
    expect(resolveInstanceId(2, ids, 3)).toBe(9);
  });

  it('档位降载后 count 之外的实例不可拾取', () => {
    expect(resolveInstanceId(2, ids, 2)).toBeNull();
  });

  it('非法 instanceId 返回 null', () => {
    expect(resolveInstanceId(undefined, ids, 3)).toBeNull();
    expect(resolveInstanceId(-1, ids, 3)).toBeNull();
    expect(resolveInstanceId(1.5, ids, 3)).toBeNull();
    expect(resolveInstanceId(3, ids, 3)).toBeNull();
  });
});

describe('高亮提亮与开关', () => {
  it('提亮倍数生效并 clamp 到 1', () => {
    expect(brightenColor({ r: 0.2, g: 0.4, b: 0.5 })).toEqual({
      r: 0.2 * HIGHLIGHT_BOOST,
      g: Math.min(1, 0.4 * HIGHLIGHT_BOOST),
      b: Math.min(1, 0.5 * HIGHLIGHT_BOOST),
    });
    expect(brightenColor({ r: 0.9, g: 0.9, b: 0.9 }).r).toBe(1);
  });

  it('关闭高亮后任何建筑都不亮；开启时只亮选中的那栋', () => {
    expect(isHighlighted(true, 12, 12)).toBe(true);
    expect(isHighlighted(true, 12, 13)).toBe(false);
    expect(isHighlighted(false, 12, 12)).toBe(false);
    expect(isHighlighted(true, null, 12)).toBe(false);
  });
});
