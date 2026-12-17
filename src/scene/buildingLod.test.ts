import { describe, expect, it } from 'vitest';
import {
  BUILDING_FADE_NEAR_M,
  BUILDING_LOD,
  BUILDING_NEAR_EXIT_M,
  BuildingLod,
  buildingNearAlpha,
  buildingTileCol,
  buildingTileRow,
  buildingTileSlotAt,
  createBuildingLodTiles,
  quantizeBuildingAlpha,
  resolveBuildingLevel,
} from './buildingLod';

function cameraAtTile(slot: number, offsetEast = 0, offsetNorth = 0): { east: number; north: number } {
  const tile = createBuildingLodTiles().find((item) => item.slot === slot);
  if (!tile) throw new Error(`瓦片 ${slot} 不存在`);
  return { east: tile.centerEast + offsetEast, north: tile.centerNorth + offsetNorth };
}

describe('建筑 LOD 瓦片分档', () => {
  it('500m 瓦片与地形 LOD 对齐：8×8、中心在 ±1750 起步', () => {
    const tiles = createBuildingLodTiles();
    expect(tiles).toHaveLength(64);
    expect(tiles[0]).toMatchObject({ slot: 0, row: 0, col: 0, centerEast: -1750, centerNorth: 1750 });
    expect(tiles[63]).toMatchObject({ slot: 63, row: 7, col: 7, centerEast: 1750, centerNorth: -1750 });
    expect(tiles[27]).toMatchObject({ row: 3, col: 3, centerEast: -250, centerNorth: 250 });
  });

  it('世界坐标 → 瓦片行列，边界越界夹到 0..7', () => {
    expect(buildingTileCol(-2000)).toBe(0);
    expect(buildingTileCol(-1500.1)).toBe(0);
    expect(buildingTileCol(-1500)).toBe(1);
    expect(buildingTileCol(1999.9)).toBe(7);
    expect(buildingTileCol(5000)).toBe(7);
    expect(buildingTileCol(-5000)).toBe(0);

    // 场景 z 朝南：z = -north
    expect(buildingTileRow(-2000)).toBe(0);
    expect(buildingTileRow(0)).toBe(4);
    expect(buildingTileRow(2000)).toBe(7);

    expect(buildingTileSlotAt(-250, -250)).toBe(27);
    expect(buildingTileSlotAt(2000, 2000)).toBe(63);
  });

  it('阈值：<500m 进近档、>560m 回远档（12% 滞回）', () => {
    expect(BUILDING_NEAR_EXIT_M).toBeCloseTo(560, 6);
    expect(resolveBuildingLevel(499, 'far')).toBe('near');
    expect(resolveBuildingLevel(500, 'far')).toBe('far');
    expect(resolveBuildingLevel(559.9, 'far')).toBe('far');
    expect(resolveBuildingLevel(559.9, 'near')).toBe('near');
    expect(resolveBuildingLevel(560, 'near')).toBe('near');
    expect(resolveBuildingLevel(560.1, 'near')).toBe('far');
    expect(resolveBuildingLevel(Number.NaN, 'near')).toBe('far');
  });

  it('alpha 边界：410m 全近档、560m 全远档、中点 0.5', () => {
    expect(BUILDING_FADE_NEAR_M).toBe(410);
    expect(buildingNearAlpha(300)).toBe(1);
    expect(buildingNearAlpha(BUILDING_FADE_NEAR_M)).toBe(1);
    expect(buildingNearAlpha(485)).toBeCloseTo(0.5, 6);
    expect(buildingNearAlpha(BUILDING_NEAR_EXIT_M)).toBe(0);
    expect(buildingNearAlpha(900)).toBe(0);
    expect(buildingNearAlpha(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('alpha 量化到 64 档，边界值不丢', () => {
    expect(quantizeBuildingAlpha(0)).toBe(0);
    expect(quantizeBuildingAlpha(1)).toBe(1);
    expect(quantizeBuildingAlpha(0.5)).toBe(0.5);
    expect(quantizeBuildingAlpha(0.001)).toBe(0);
    expect(quantizeBuildingAlpha(0.999)).toBe(1);
  });

  it('展示近景放大近档半径：500m 视距下整片近档，阈值同步平移', () => {
    // 750m 半径：进入 750m、退出 840m、过渡带 690–840m
    expect(resolveBuildingLevel(700, 'far', 750)).toBe('near');
    expect(resolveBuildingLevel(750, 'far', 750)).toBe('far');
    expect(resolveBuildingLevel(830, 'near', 750)).toBe('near');
    expect(resolveBuildingLevel(845, 'near', 750)).toBe('far');
    expect(buildingNearAlpha(600, 750)).toBe(1);
    expect(buildingNearAlpha(765, 750)).toBeCloseTo(0.5, 6);
    expect(buildingNearAlpha(840, 750)).toBeCloseTo(0, 6);
  });
});

describe('建筑 LOD 调度器', () => {
  const costs = {
    indexBytes: () => 2000,
    alphaBytes: () => 100,
  };

  it('相机所在瓦片进近档、其余远档，alpha 与成员集合一致', () => {
    const lod = new BuildingLod(createBuildingLodTiles(), costs);
    const camera = cameraAtTile(27);
    const tick = lod.tick(camera.east, camera.north, { now: () => 0 });

    expect(tick.membershipChanged).toBe(true);
    expect(tick.deferred).toBe(0);
    expect(tick.activeNear).toContain(27);
    expect(tick.activeNear).not.toContain(0);
    expect(tick.activeFar).toContain(0);
    expect(tick.activeFar).not.toContain(27);
    expect(lod.alphas[27]).toBe(1);
    expect(lod.alphas[0]).toBe(0);
    // 500m 处的 4 个相邻瓦片 alpha≈0.4，近 / 远两档同时参与绘制（过渡带互补）
    expect(tick.activeNear).toHaveLength(5);
    expect(tick.activeNear).toContain(27);
    expect(tick.activeFar).toHaveLength(63);
    const union = new Set([...tick.activeNear, ...tick.activeFar]);
    expect(union.size).toBe(64);
    // 切档预算内：估算字节不超过 1.5MB
    expect(tick.bytes).toBeLessThanOrEqual(BUILDING_LOD.maxBytesPerFrame);
  });

  it('近档半径可在运行时放大（展示近景），alpha 与成员集合一致', () => {
    const lod = new BuildingLod(createBuildingLodTiles(), costs);
    lod.setNearDistanceMeters(750);
    expect(lod.nearDistance).toBe(750);
    const camera = cameraAtTile(27, 600, 0);
    lod.tick(camera.east, camera.north, { now: () => 0 });
    expect(lod.alphas[27]).toBe(1);
    expect(lod.getActiveNear()).toContain(27);
  });

  it('滞回：近档在 550m 仍是 near，570m 才退出', () => {
    const lod = new BuildingLod(createBuildingLodTiles(), costs);
    const near550 = cameraAtTile(27, 550, 0);
    lod.tick(near550.east, near550.north, { now: () => 0 });
    expect(lod.alphas[27]).toBeGreaterThan(0);
    expect(lod.alphas[27]).toBeLessThan(1);
    // 近档 + 远档同时绘制，保证过渡带不出现空洞
    expect(lod.getActiveNear()).toContain(27);
    expect(lod.getActiveFar()).toContain(27);

    const far570 = cameraAtTile(27, 570, 0);
    lod.tick(far570.east, far570.north, { now: () => 0 });
    expect(lod.alphas[27]).toBe(0);
    expect(lod.getActiveNear()).not.toContain(27);
    expect(lod.getActiveFar()).toContain(27);
  });

  it('预算极小也至少放行 1 次切换，其余推迟', () => {
    const lod = new BuildingLod(createBuildingLodTiles(), costs);
    const camera = cameraAtTile(27);
    const first = lod.tick(camera.east, camera.north, {
      now: () => 0,
      maxBytesPerFrame: 1,
    });
    expect(first.toggled).toBe(1);
    expect(first.deferred).toBeGreaterThan(0);
    expect(first.membershipChanged).toBe(true);

    // 后续帧继续推进，最终全部收敛（相机所在瓦片 + 4 个 500m 邻瓦片在过渡带内）
    for (let i = 0; i < 200; i += 1) {
      lod.tick(camera.east, camera.north, { now: () => 0, maxBytesPerFrame: 1 });
    }
    expect(lod.getActiveNear()).toEqual([19, 26, 27, 28, 35]);
    expect(lod.getActiveFar()).toHaveLength(63);
  });

  it('关闭 LOD：全部瓦片锁近档、alpha 全 1', () => {
    const lod = new BuildingLod(createBuildingLodTiles(), costs);
    lod.setEnabled(false);
    const camera = cameraAtTile(63);
    for (let i = 0; i < 100; i += 1) {
      lod.tick(camera.east, camera.north, { now: () => 0 });
    }
    expect(lod.getActiveNear()).toHaveLength(64);
    expect(lod.getActiveFar()).toHaveLength(0);
    expect(Array.from(lod.alphas).every((value) => value === 1)).toBe(true);
    expect(lod.enabled).toBe(false);
  });

  it('alpha 写入也受每帧预算约束，剩余留到下一帧', () => {
    const lod = new BuildingLod(createBuildingLodTiles(), {
      indexBytes: () => 0,
      alphaBytes: () => 1024 * 1024,
    });
    const camera = cameraAtTile(27);
    const first = lod.tick(camera.east, camera.north, { now: () => 0 });
    // 每片 alpha 1MB，一帧最多写 1 片
    expect(first.alphaSlots).toHaveLength(1);
    const second = lod.tick(camera.east, camera.north, { now: () => 0 });
    expect(second.alphaSlots.length).toBeGreaterThan(0);
  });
});
