import {
  BUILDING_RECORD_BYTES,
  DEM_GRID_SIZE,
  DEM_HEADER_BYTES,
  DEM_MAGIC,
  demLevelFromCode,
  type BuildingChunk,
  type BuildingRecord,
  type DemTile,
} from './schema';

const DEM_VERSION = 1;
/** 小端序读取，与 schema 约定一致 */
const LITTLE_ENDIAN = true;

/** 解析建筑 .bin：N 条定长 32 字节记录 */
export function parseBuildings(buffer: ArrayBuffer): BuildingChunk {
  if (buffer.byteLength % BUILDING_RECORD_BYTES !== 0) {
    throw new Error(
      `建筑数据长度 ${buffer.byteLength}B 不是 ${BUILDING_RECORD_BYTES}B 的整数倍，schema 不匹配`,
    );
  }

  const count = buffer.byteLength / BUILDING_RECORD_BYTES;
  const view = new DataView(buffer);
  const records: BuildingRecord[] = new Array(count);

  for (let i = 0; i < count; i += 1) {
    const base = i * BUILDING_RECORD_BYTES;
    const record: BuildingRecord = {
      x: view.getFloat32(base + 0, LITTLE_ENDIAN),
      z: view.getFloat32(base + 4, LITTLE_ENDIAN),
      width: view.getFloat32(base + 8, LITTLE_ENDIAN),
      depth: view.getFloat32(base + 12, LITTLE_ENDIAN),
      height: view.getFloat32(base + 16, LITTLE_ENDIAN),
      rotation: view.getFloat32(base + 20, LITTLE_ENDIAN),
      materialId: view.getUint16(base + 24, LITTLE_ENDIAN),
      flags: view.getUint16(base + 26, LITTLE_ENDIAN),
    };

    if (
      !Number.isFinite(record.x) ||
      !Number.isFinite(record.z) ||
      !Number.isFinite(record.width) ||
      !Number.isFinite(record.depth) ||
      !Number.isFinite(record.height) ||
      !Number.isFinite(record.rotation)
    ) {
      throw new Error(`建筑记录 #${i} 含非法数值（NaN/Infinity）`);
    }

    records[i] = record;
  }

  return { count, records, byteLength: buffer.byteLength };
}

/** 解析 DEM 瓦片：32 字节头 + gridSize² 个 f32 高程 */
export function parseDemTile(buffer: ArrayBuffer): DemTile {
  if (buffer.byteLength < DEM_HEADER_BYTES) {
    throw new Error(`DEM 数据仅 ${buffer.byteLength}B，不足 ${DEM_HEADER_BYTES}B 头部`);
  }

  const view = new DataView(buffer);
  const magic = view.getUint32(0, LITTLE_ENDIAN);
  if (magic !== DEM_MAGIC) {
    throw new Error(`DEM 魔数不匹配：0x${magic.toString(16)}，期望 0x${DEM_MAGIC.toString(16)}`);
  }

  const version = view.getUint16(4, LITTLE_ENDIAN);
  if (version !== DEM_VERSION) {
    throw new Error(`DEM schema 版本 ${version} 不受支持（当前仅支持 ${DEM_VERSION}）`);
  }

  const level = demLevelFromCode(view.getUint16(20, LITTLE_ENDIAN));
  const gridSize = view.getUint16(6, LITTLE_ENDIAN);
  if (gridSize !== DEM_GRID_SIZE[level]) {
    throw new Error(
      `DEM gridSize=${gridSize} 与 level=${level} 期望的 ${DEM_GRID_SIZE[level]} 不一致`,
    );
  }

  const sampleCount = view.getUint32(24, LITTLE_ENDIAN);
  if (sampleCount !== gridSize * gridSize) {
    throw new Error(`DEM sampleCount=${sampleCount}，期望 ${gridSize * gridSize}`);
  }

  const expectedBytes = DEM_HEADER_BYTES + sampleCount * 4;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(`DEM 数据截断：${buffer.byteLength}B，期望至少 ${expectedBytes}B`);
  }

  const heights = new Float32Array(sampleCount);
  let minHeight = Number.POSITIVE_INFINITY;
  let maxHeight = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < sampleCount; i += 1) {
    const value = view.getFloat32(DEM_HEADER_BYTES + i * 4, LITTLE_ENDIAN);
    if (!Number.isFinite(value)) {
      throw new Error(`DEM 采样点 #${i} 含非法高程值`);
    }
    heights[i] = value;
    if (value < minHeight) minHeight = value;
    if (value > maxHeight) maxHeight = value;
  }

  return {
    level,
    gridSize,
    originEast: view.getFloat32(8, LITTLE_ENDIAN),
    originNorth: view.getFloat32(12, LITTLE_ENDIAN),
    spacing: view.getFloat32(16, LITTLE_ENDIAN),
    heights,
    minHeight,
    maxHeight,
    byteLength: buffer.byteLength,
  };
}
