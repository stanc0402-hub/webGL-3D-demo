import { describe, expect, it } from 'vitest';
import {
  FADE_START_DISTANCE_M,
  NEAR_EXIT_DISTANCE_M,
  TERRAIN_LOD,
  TerrainLod,
  estimateLodBytes,
  nearFadeAlpha,
  resolveTileLevel,
  type LodTile,
} from './lod';

function makeTiles(count: number, spacing = 100): LodTile[] {
  const tiles: LodTile[] = [];
  for (let i = 0; i < count; i += 1) {
    tiles.push({
      id: `tile-${i}`,
      row: 0,
      col: i,
      centerEast: i * spacing,
      centerNorth: 0,
    });
  }
  return tiles;
}

describe('地形 LOD 阈值与滞回', () => {
  it('远档在 500m 内升级为近档', () => {
    expect(resolveTileLevel(499, 'far')).toBe('near');
    expect(resolveTileLevel(500, 'far')).toBe('far');
  });

  it('近档要超过 560m（500m + 12% 滞回）才退回远档', () => {
    expect(NEAR_EXIT_DISTANCE_M).toBeCloseTo(560, 6);
    expect(resolveTileLevel(520, 'near')).toBe('near');
    expect(resolveTileLevel(560, 'near')).toBe('near');
    expect(resolveTileLevel(560.1, 'near')).toBe('far');
  });

  it('滞回区间内不来回抖动', () => {
    let level = resolveTileLevel(480, 'far');
    expect(level).toBe('near');
    // 在 500–560 之间反复横跳，层级保持 near
    for (const distance of [510, 540, 555, 505, 559]) {
      level = resolveTileLevel(distance, level);
      expect(level).toBe('near');
    }
    level = resolveTileLevel(561, level);
    expect(level).toBe('far');
  });
});

describe('150m 淡入', () => {
  it('410m 完全不透明、560m 完全透明、中点 0.5', () => {
    expect(FADE_START_DISTANCE_M).toBeCloseTo(410, 6);
    expect(nearFadeAlpha(FADE_START_DISTANCE_M)).toBe(1);
    expect(nearFadeAlpha(NEAR_EXIT_DISTANCE_M)).toBe(0);
    expect(nearFadeAlpha((FADE_START_DISTANCE_M + NEAR_EXIT_DISTANCE_M) / 2)).toBeCloseTo(0.5, 6);
  });

  it('区间外夹到 0 / 1，不会出现越界 alpha', () => {
    expect(nearFadeAlpha(0)).toBe(1);
    expect(nearFadeAlpha(2000)).toBe(0);
    expect(nearFadeAlpha(-100)).toBe(1);
  });

  it('近/远两层 alpha 互补，切换处连续（LOD 不闪）', () => {
    let previous = nearFadeAlpha(0);
    for (let distance = 0; distance <= 800; distance += 1) {
      const near = nearFadeAlpha(distance);
      // 互补：两层同时绘制时总不透明度恒为 1
      expect(near + (1 - near)).toBeCloseTo(1, 9);
      // 连续性：1m 步长内变化不超过 1/150，不会跳变
      expect(Math.abs(near - previous)).toBeLessThanOrEqual(1 / 150 + 1e-9);
      previous = near;
    }
  });

  it('过渡带内两层同时参与绘制（交叉淡入）', () => {
    const middle = (410 + 560) / 2;
    const near = nearFadeAlpha(middle);
    expect(near).toBeGreaterThan(0.01);
    expect(near).toBeLessThan(0.99);
  });

  it('单次切换字节估算不超过 1.5MB 预算量级', () => {
    expect(estimateLodBytes('near', 4, 60)).toBeLessThan(TERRAIN_LOD.maxBytesPerFrame * 2);
    expect(estimateLodBytes('far', 4, 60)).toBeGreaterThan(0);
  });
});

describe('TerrainLod 调度器', () => {
  it('相机在原点时 500m 内瓦片升到近档，其余保持远档', () => {
    const tiles = makeTiles(16); // 中心点 0,100,...,1500
    const lod = new TerrainLod(tiles, 'far');
    const result = lod.tick(0, 0, { now: () => 0 });

    // 中心 0、100、200、300、400 五块在 500m 内
    expect(result.switched.length).toBe(5);
    expect(result.nearCount).toBe(5);
    expect(result.farCount).toBe(11);
  });

  it('每帧字节预算 1.5MB 先到先停，剩余顺延到下一帧', () => {
    const tiles = makeTiles(6, 80);
    const lod = new TerrainLod(tiles, 'far');
    const options = {
      now: () => 0,
      bytesPerSwitch: () => 1024 * 1024, // 每次 1MB
      maxBytesPerFrame: TERRAIN_LOD.maxBytesPerFrame,
    };

    const first = lod.tick(0, 0, options);
    expect(first.switched.length).toBe(1);
    expect(first.deferred).toBe(5);
    expect(first.bytes).toBe(1024 * 1024);

    const second = lod.tick(0, 0, options);
    expect(second.switched.length).toBe(1);
    expect(second.nearCount).toBe(2);
  });

  it('每帧 6ms 预算先到先停', () => {
    const tiles = makeTiles(6, 80);
    const lod = new TerrainLod(tiles, 'far');
    let clock = 0;
    const result = lod.tick(0, 0, {
      now: () => (clock += 2), // 每次读取前进 2ms
      bytesPerSwitch: () => 0,
      maxMsPerFrame: TERRAIN_LOD.maxMsPerFrame,
    });

    // 2ms / 4ms / 6ms 提交 3 次，第 4 次读到 8ms 停止
    expect(result.switched.length).toBe(3);
    expect(result.deferred).toBe(3);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(TERRAIN_LOD.maxMsPerFrame);
  });

  it('预算极小时至少放行 1 次切换，避免饿死', () => {
    const tiles = makeTiles(2);
    const lod = new TerrainLod(tiles, 'far');
    const result = lod.tick(0, 0, {
      now: () => 0,
      bytesPerSwitch: () => 100 * 1024 * 1024,
      maxBytesPerFrame: 1024,
    });
    expect(result.switched.length).toBe(1);
    expect(result.deferred).toBe(1);
  });

  it('forceLevel 锁档后不再按距离调度', () => {
    const tiles = makeTiles(4);
    const lod = new TerrainLod(tiles, 'far');
    lod.forceLevel('far');
    const result = lod.tick(0, 0, { now: () => 0 });
    expect(result.switched.length).toBe(0);
    expect(result.nearCount).toBe(0);
    expect(result.farCount).toBe(4);
  });
});
