/**
 * 烘焙 AO 资产（AOB1）解析。
 *
 * 布局（全部小端序，32B 头）：
 *
 * | 偏移 | 类型 | 字段          | 说明                                      |
 * |------|------|---------------|-------------------------------------------|
 * | 0    | u32  | magic         | 'AOB1' = 0x414f4231                       |
 * | 4    | u16  | version       | 1                                         |
 * | 6    | u16  | gridSize      | 地面 AO 网格边长（256）                   |
 * | 8    | f32  | minX          | 网格西边界（场景 x，米）                  |
 * | 12   | f32  | minZ          | 网格北边界（场景 z，米）                  |
 * | 16   | f32  | cellSize      | 每格米数（4000 / 256 = 15.625）           |
 * | 20   | u32  | buildingCount | 立面 AO 条数（= buildings.bin 记录数）    |
 * | 24   | u32  | buildingOffset| 立面 AO 起点（32）                        |
 * | 28   | u32  | gridOffset    | 地面 AO 起点（32 + buildingCount）        |
 *
 * 数据段：buildingCount × u8（逐栋立面 AO）+ gridSize² × u8（地面天空可见度）。
 * 行主序：row 0 = 北边缘（z = minZ），col 0 = 西边缘（x = minX）；数值越大越亮（AO 越弱）。
 */

export const AO_MAGIC = 0x414f4231;
export const AO_VERSION = 1;
export const AO_HEADER_BYTES = 32;
export const AO_GRID_SIZE = 256;

const LITTLE_ENDIAN = true;

/** 解析后的烘焙 AO：地面可见度 + 逐栋立面系数，统一归一化到 0..1 */
export interface BakedAO {
  gridSize: number;
  minX: number;
  minZ: number;
  cellSize: number;
  /** 建筑记录下标 → 立面 AO（0..1，1 = 无遮蔽） */
  buildingAO: Float32Array;
  /** 地面天空可见度（0..1），行主序北→南 */
  ground: Float32Array;
  /** ao.bin 原始字节数，用于资产体积统计 */
  byteLength: number;
}

export function parseBakedAO(buffer: ArrayBuffer): BakedAO {
  if (buffer.byteLength < AO_HEADER_BYTES) {
    throw new Error(`AO 数据仅 ${buffer.byteLength}B，不足 ${AO_HEADER_BYTES}B 头部`);
  }
  const view = new DataView(buffer);
  const magic = view.getUint32(0, LITTLE_ENDIAN);
  if (magic !== AO_MAGIC) {
    throw new Error(`AO 魔数不匹配：0x${magic.toString(16)}，期望 0x${AO_MAGIC.toString(16)}`);
  }
  const version = view.getUint16(4, LITTLE_ENDIAN);
  if (version !== AO_VERSION) {
    throw new Error(`AO schema 版本 ${version} 不受支持（当前 ${AO_VERSION}）`);
  }
  const gridSize = view.getUint16(6, LITTLE_ENDIAN);
  if (gridSize !== AO_GRID_SIZE) {
    throw new Error(`AO gridSize=${gridSize}，期望 ${AO_GRID_SIZE}`);
  }
  const buildingCount = view.getUint32(20, LITTLE_ENDIAN);
  const buildingOffset = view.getUint32(24, LITTLE_ENDIAN);
  const gridOffset = view.getUint32(28, LITTLE_ENDIAN);
  const expected = AO_HEADER_BYTES + buildingCount + gridSize * gridSize;
  if (
    buildingOffset !== AO_HEADER_BYTES ||
    gridOffset !== AO_HEADER_BYTES + buildingCount ||
    buffer.byteLength !== expected
  ) {
    throw new Error(
      `AO 长度/偏移不匹配：文件 ${buffer.byteLength}B，期望 ${expected}B`,
    );
  }

  const bytes = new Uint8Array(buffer);
  const buildingAO = new Float32Array(buildingCount);
  for (let i = 0; i < buildingCount; i += 1) {
    buildingAO[i] = bytes[buildingOffset + i] / 255;
  }
  const ground = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < ground.length; i += 1) {
    ground[i] = bytes[gridOffset + i] / 255;
  }

  return {
    gridSize,
    minX: view.getFloat32(8, LITTLE_ENDIAN),
    minZ: view.getFloat32(12, LITTLE_ENDIAN),
    cellSize: view.getFloat32(16, LITTLE_ENDIAN),
    buildingAO,
    ground,
    byteLength: buffer.byteLength,
  };
}

/** 双线性采样地面 AO（测试 / 调试用，运行时由 GPU 纹理采样） */
export function sampleGroundAO(
  ao: BakedAO,
  x: number,
  z: number,
): number {
  const size = ao.gridSize;
  const fx = Math.min(size - 1, Math.max(0, (x - ao.minX) / ao.cellSize - 0.5));
  const fz = Math.min(size - 1, Math.max(0, (z - ao.minZ) / ao.cellSize - 0.5));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(size - 1, x0 + 1);
  const z1 = Math.min(size - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const v00 = ao.ground[z0 * size + x0];
  const v10 = ao.ground[z0 * size + x1];
  const v01 = ao.ground[z1 * size + x0];
  const v11 = ao.ground[z1 * size + x1];
  return v00 * (1 - tx) * (1 - tz) + v10 * tx * (1 - tz) + v01 * (1 - tx) * tz + v11 * tx * tz;
}
