import { describe, expect, it } from 'vitest';
import {
  AO_GRID_SIZE,
  AO_HEADER_BYTES,
  AO_MAGIC,
  AO_VERSION,
  parseBakedAO,
  sampleGroundAO,
} from './ao';

/** 造一份 AOB1：默认 2 栋、整张地面一个值 */
function aoBuffer(
  options: {
    buildings?: number[];
    gridValue?: (row: number, col: number) => number;
    magic?: number;
    version?: number;
    gridSize?: number;
    truncate?: number;
  } = {},
): ArrayBuffer {
  const buildings = options.buildings ?? [255, 128];
  const gridSize = options.gridSize ?? AO_GRID_SIZE;
  const buffer = new ArrayBuffer(AO_HEADER_BYTES + buildings.length + gridSize * gridSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setUint32(0, options.magic ?? AO_MAGIC, true);
  view.setUint16(4, options.version ?? AO_VERSION, true);
  view.setUint16(6, gridSize, true);
  view.setFloat32(8, -2000, true);
  view.setFloat32(12, -2000, true);
  view.setFloat32(16, 4000 / gridSize, true);
  view.setUint32(20, buildings.length, true);
  view.setUint32(24, AO_HEADER_BYTES, true);
  view.setUint32(28, AO_HEADER_BYTES + buildings.length, true);

  buildings.forEach((value, index) => {
    bytes[AO_HEADER_BYTES + index] = value;
  });
  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      const value = options.gridValue ? options.gridValue(row, col) : 255;
      bytes[AO_HEADER_BYTES + buildings.length + row * gridSize + col] = value;
    }
  }

  return options.truncate ? buffer.slice(0, options.truncate) : buffer;
}

describe('烘焙 AO 资产解析', () => {
  it('32B 头 + 逐栋立面 u8 + 地面网格 u8，归一化到 0..1', () => {
    const ao = parseBakedAO(aoBuffer());

    expect(ao.gridSize).toBe(AO_GRID_SIZE);
    expect(ao.minX).toBe(-2000);
    expect(ao.minZ).toBe(-2000);
    expect(ao.cellSize).toBeCloseTo(15.625, 6);
    expect(ao.buildingAO).toHaveLength(2);
    expect(ao.buildingAO[0]).toBe(1);
    expect(ao.buildingAO[1]).toBeCloseTo(128 / 255, 6);
    expect(ao.ground).toHaveLength(AO_GRID_SIZE * AO_GRID_SIZE);
    expect(ao.ground.every((value) => value === 1)).toBe(true);
    expect(ao.byteLength).toBe(AO_HEADER_BYTES + 2 + AO_GRID_SIZE * AO_GRID_SIZE);
  });

  it('魔数 / 版本 / 网格尺寸 / 长度不匹配时抛错', () => {
    expect(() => parseBakedAO(aoBuffer({ magic: 0x12345678 }))).toThrow(/魔数/);
    expect(() => parseBakedAO(aoBuffer({ version: 2 }))).toThrow(/版本/);
    expect(() => parseBakedAO(aoBuffer({ gridSize: 128 }))).toThrow(/gridSize/);
    expect(() => parseBakedAO(aoBuffer({ truncate: 64 }))).toThrow(/长度\/偏移|不足/);
  });

  it('地面 AO 双线性采样：格心精确、格间插值、越界夹取', () => {
    const ao = parseBakedAO(
      aoBuffer({
        gridValue: (row, col) => (row === 10 && col === 20 ? 200 : 0),
      }),
    );

    // 格心 (col 20, row 10) 精确取到 200
    const centerX = ao.minX + ao.cellSize * 20.5;
    const centerZ = ao.minZ + ao.cellSize * 10.5;
    expect(sampleGroundAO(ao, centerX, centerZ)).toBeCloseTo(200 / 255, 6);

    // 相邻格心之间线性插值
    const mid = sampleGroundAO(ao, centerX + ao.cellSize * 0.5, centerZ);
    expect(mid).toBeCloseTo(100 / 255, 3);

    // 远超出方框时夹到边缘：边缘全 0
    expect(sampleGroundAO(ao, 99999, -99999)).toBe(0);
  });
});
