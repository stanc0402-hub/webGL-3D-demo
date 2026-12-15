import { describe, expect, it } from 'vitest';
import { createMockBuildings, createMockDem, loadMockAssets } from './mock';
import { parseBuildings, parseDemTile } from './readers';
import { BUILDING_RECORD_BYTES, DEM_GRID_SIZE, DEM_HEADER_BYTES } from './schema';

describe('建筑二进制读取', () => {
  it('32 字节定长记录能逐字段还原', () => {
    const buffer = createMockBuildings(64);
    expect(buffer.byteLength).toBe(64 * BUILDING_RECORD_BYTES);

    const chunk = parseBuildings(buffer);
    expect(chunk.count).toBe(64);
    expect(chunk.byteLength).toBe(2048);

    const first = chunk.records[0];
    const view = new DataView(buffer);
    expect(first.x).toBeCloseTo(view.getFloat32(0, true), 5);
    expect(first.z).toBeCloseTo(view.getFloat32(4, true), 5);
    expect(first.width).toBeCloseTo(view.getFloat32(8, true), 5);
    expect(first.depth).toBeCloseTo(view.getFloat32(12, true), 5);
    expect(first.height).toBeCloseTo(view.getFloat32(16, true), 5);
    expect(first.rotation).toBeCloseTo(view.getFloat32(20, true), 5);
    expect(first.materialId).toBe(view.getUint16(24, true));
    expect(first.flags).toBe(view.getUint16(26, true));
    expect(view.getUint32(28, true)).toBe(0);
  });

  it('记录落在 500m 半径内，且高度为正', () => {
    const chunk = parseBuildings(createMockBuildings(300));
    for (const record of chunk.records) {
      expect(Math.hypot(record.x, record.z)).toBeLessThan(500);
      expect(record.height).toBeGreaterThan(0);
      expect(record.width).toBeGreaterThan(0);
      expect(record.depth).toBeGreaterThan(0);
      expect(record.materialId).toBeGreaterThanOrEqual(0);
      expect(record.materialId).toBeLessThan(4);
    }
  });

  it('长度不是 32B 整数倍时报错，而不是静默错位', () => {
    expect(() => parseBuildings(new ArrayBuffer(33))).toThrow(/整数倍/);
  });
});

describe('DEM 读取', () => {
  it('近档 33×33、远档 17×17 两套分辨率都能解析', () => {
    const near = parseDemTile(createMockDem('near'));
    const far = parseDemTile(createMockDem('far'));

    expect(near.level).toBe('near');
    expect(near.gridSize).toBe(DEM_GRID_SIZE.near);
    expect(near.heights.length).toBe(33 * 33);
    expect(near.byteLength).toBe(DEM_HEADER_BYTES + 33 * 33 * 4);

    expect(far.level).toBe('far');
    expect(far.gridSize).toBe(DEM_GRID_SIZE.far);
    expect(far.heights.length).toBe(17 * 17);

    expect(near.minHeight).toBeGreaterThanOrEqual(0);
    expect(near.maxHeight).toBeGreaterThan(near.minHeight);
    expect(far.spacing).toBe(near.spacing * 2);
  });

  it('魔数错误 / 数据截断会报错', () => {
    const bad = new Uint8Array(createMockDem('near'));
    bad[0] = 0;
    expect(() => parseDemTile(bad.buffer)).toThrow(/魔数/);

    const truncated = createMockDem('near').slice(0, 100);
    expect(() => parseDemTile(truncated)).toThrow(/截断/);
  });
});

describe('假数据读取链路', () => {
  it('loadMockAssets 走完整 reader 流程并产出汇总所需的计数', async () => {
    const bundle = await loadMockAssets();
    expect(bundle.buildings.count).toBeGreaterThan(0);
    expect(bundle.demByLevel.near.gridSize).toBe(33);
    expect(bundle.demByLevel.far.gridSize).toBe(17);
    expect(bundle.bytes.buildings).toBe(bundle.buildings.count * BUILDING_RECORD_BYTES);
  });
});
