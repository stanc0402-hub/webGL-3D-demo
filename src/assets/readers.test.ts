import { describe, expect, it } from 'vitest';
import { parseBuildings, parseDemTile } from './readers';
import {
  BUILDING_FLAGS,
  BUILDING_RECORD_BYTES,
  DEM_GRID_SIZE,
  DEM_HEADER_BYTES,
  DEM_MAGIC,
  DEM_SCALE,
  DEM_VERSION,
} from './schema';

/** 造一条建筑记录，字段值便于断言 */
function buildingBuffer(records: number[][]): ArrayBuffer {
  const buffer = new ArrayBuffer(records.length * BUILDING_RECORD_BYTES);
  const view = new DataView(buffer);
  records.forEach((record, index) => {
    const base = index * BUILDING_RECORD_BYTES;
    view.setFloat32(base + 0, record[0], true);
    view.setFloat32(base + 4, record[1], true);
    view.setFloat32(base + 8, record[2], true);
    view.setFloat32(base + 12, record[3], true);
    view.setFloat32(base + 16, record[4], true);
    view.setFloat32(base + 20, record[5], true);
    view.setUint16(base + 24, record[6], true);
    view.setUint16(base + 26, record[7], true);
    view.setUint32(base + 28, 0, true);
  });
  return buffer;
}

/** 造一块 DEM2 瓦片，高程按线性函数填充 */
function demBuffer(
  level: 'near' | 'far',
  sampler: (row: number, col: number) => number,
  overrides: { magic?: number; version?: number; gridSize?: number; truncate?: number } = {},
): ArrayBuffer {
  const gridSize = overrides.gridSize ?? DEM_GRID_SIZE[level];
  const sampleCount = gridSize * gridSize;
  const buffer = new ArrayBuffer(DEM_HEADER_BYTES + sampleCount * 2);
  const view = new DataView(buffer);

  view.setUint32(0, overrides.magic ?? DEM_MAGIC, true);
  view.setUint16(4, overrides.version ?? DEM_VERSION, true);
  view.setUint16(6, gridSize, true);
  view.setFloat32(8, -250, true);
  view.setFloat32(12, 250, true);
  view.setFloat32(16, level === 'near' ? 15.625 : 31.25, true);
  view.setUint16(20, level === 'near' ? 0 : 1, true);
  view.setUint16(22, 0, true);
  view.setUint32(24, sampleCount, true);
  view.setUint32(28, 0, true);

  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      view.setUint16(DEM_HEADER_BYTES + (row * gridSize + col) * 2, sampler(row, col), true);
    }
  }

  return overrides.truncate ? buffer.slice(0, overrides.truncate) : buffer;
}

describe('建筑二进制读取', () => {
  it('32 字节定长记录逐字段还原，并统计 materialId / OSM 来源', () => {
    const buffer = buildingBuffer([
      [12.5, -30.25, 18, 12, 24, 0.25, 0, BUILDING_FLAGS.CAST_SHADOW | BUILDING_FLAGS.RECEIVE_SHADOW],
      [-8, 4, 9, 7, 60, 0, 1, BUILDING_FLAGS.SOURCE_OSM],
      [100, 200, 5, 5, 80, 0, 3, 0],
    ]);

    const chunk = parseBuildings(buffer);
    expect(chunk.count).toBe(3);
    expect(chunk.byteLength).toBe(96);
    expect(chunk.records[0]).toEqual({
      x: 12.5,
      z: -30.25,
      width: 18,
      depth: 12,
      height: 24,
      rotation: 0.25,
      materialId: 0,
      flags: 3,
    });
    expect(chunk.byMaterial[0]).toBe(1);
    expect(chunk.byMaterial[1]).toBe(1);
    expect(chunk.byMaterial[3]).toBe(1);
    expect(chunk.osmCount).toBe(1);
  });

  it('长度不是 32B 整数倍时报错，而不是静默错位', () => {
    expect(() => parseBuildings(new ArrayBuffer(33))).toThrow(/整数倍/);
  });
});

describe('DEM 瓦片读取（uint16 / 0.1m）', () => {
  it('近档 33×33 与远档 17×17 都能解析，高程按 0.1m 还原', () => {
    const near = parseDemTile(
      demBuffer('near', (row, col) => Math.round((30 + row * 0.5 + col * 0.25) * DEM_SCALE)),
    );
    const far = parseDemTile(demBuffer('far', (row) => Math.round((10 + row * 2) * DEM_SCALE)));

    expect(near.level).toBe('near');
    expect(near.gridSize).toBe(33);
    expect(near.heights.length).toBe(33 * 33);
    expect(near.heights[0]).toBe(300);
    expect(near.minHeight).toBe(30);
    expect(near.maxHeight).toBe(30 + 32 * 0.5 + 32 * 0.25);
    expect(near.byteLength).toBe(DEM_HEADER_BYTES + 33 * 33 * 2);

    expect(far.level).toBe('far');
    expect(far.gridSize).toBe(17);
    expect(far.spacing).toBe(31.25);
    expect(far.maxHeight).toBe(10 + 16 * 2);
  });

  it('魔数 / 版本 / gridSize / 截断都会报错', () => {
    expect(() => parseDemTile(demBuffer('near', () => 1, { magic: 0x44454d31 }))).toThrow(/魔数/);
    expect(() => parseDemTile(demBuffer('near', () => 1, { version: 1 }))).toThrow(/版本/);
    expect(() => parseDemTile(demBuffer('far', () => 1, { gridSize: 33 }))).toThrow(/gridSize/);
    expect(() => parseDemTile(demBuffer('near', () => 1, { truncate: 100 }))).toThrow(/截断/);
  });
});
