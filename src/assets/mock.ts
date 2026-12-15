import { parseBuildings, parseDemTile } from './readers';
import {
  BUILDING_FLAGS,
  BUILDING_RECORD_BYTES,
  DEM_GRID_SIZE,
  DEM_HEADER_BYTES,
  DEM_LEVEL_CODE,
  DEM_MAGIC,
  type BuildingChunk,
  type DemLevel,
  type DemTile,
} from './schema';

const LITTLE_ENDIAN = true;

/** 确定性伪随机（mulberry32），保证每次刷新的假数据完全一致，性能基线可比 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 生成假建筑块（32B/条），坐标是相对城市中心的 ENU 米制坐标：
 * x = 东向，z = -北向（场景 z 轴朝南）。真实数据接入后替换本函数即可。
 */
export function createMockBuildings(count = 720, spreadMeters = 470, seed = 20260101): ArrayBuffer {
  const random = createRandom(seed);
  const buffer = new ArrayBuffer(count * BUILDING_RECORD_BYTES);
  const view = new DataView(buffer);

  for (let i = 0; i < count; i += 1) {
    const base = i * BUILDING_RECORD_BYTES;

    // 街区式分布：先落在规则网格，再抖动，避免纯随机看着像噪点
    const cellsPerSide = Math.ceil(Math.sqrt(count));
    const cell = spreadMeters * 2 / cellsPerSide;
    const col = i % cellsPerSide;
    const row = Math.floor(i / cellsPerSide);

    const rawX = -spreadMeters + (col + 0.5) * cell + (random() - 0.5) * cell * 0.35;
    const rawNorth = -spreadMeters + (row + 0.5) * cell + (random() - 0.5) * cell * 0.35;

    // 收紧到圆形范围内，避免网格角落溢出 500m 覆盖半径
    const distance = Math.hypot(rawX, rawNorth);
    const shrink = distance > spreadMeters ? spreadMeters / distance : 1;
    const x = rawX * shrink;
    const north = rawNorth * shrink;

    const width = 8 + random() * 22;
    const depth = 8 + random() * 22;
    const height = 6 + random() ** 2.2 * 118;

    view.setFloat32(base + 0, x, LITTLE_ENDIAN);
    view.setFloat32(base + 4, -north, LITTLE_ENDIAN);
    view.setFloat32(base + 8, width, LITTLE_ENDIAN);
    view.setFloat32(base + 12, depth, LITTLE_ENDIAN);
    view.setFloat32(base + 16, height, LITTLE_ENDIAN);
    view.setFloat32(base + 20, (random() - 0.5) * (Math.PI / 6), LITTLE_ENDIAN);
    view.setUint16(base + 24, i % 4, LITTLE_ENDIAN);

    let flags = BUILDING_FLAGS.CAST_SHADOW | BUILDING_FLAGS.RECEIVE_SHADOW;
    if (height > 100) flags |= BUILDING_FLAGS.LANDMARK;
    if (i % 37 === 0) flags = BUILDING_FLAGS.RECEIVE_SHADOW | BUILDING_FLAGS.UNDERGROUND;
    view.setUint16(base + 26, flags, LITTLE_ENDIAN);
    view.setUint32(base + 28, 0, LITTLE_ENDIAN);
  }

  return buffer;
}

/**
 * 生成假 DEM：近档 33×33（30m 间距）、远档 17×17（60m 间距），
 * 两档覆盖同一块 ±480m 区域，方便后续切换时对齐。
 */
export function createMockDem(level: DemLevel, seed = 7717): ArrayBuffer {
  const gridSize = DEM_GRID_SIZE[level];
  const spacing = level === 'near' ? 30 : 60;
  const halfExtent = ((gridSize - 1) * spacing) / 2;
  const sampleCount = gridSize * gridSize;
  const buffer = new ArrayBuffer(DEM_HEADER_BYTES + sampleCount * 4);
  const view = new DataView(buffer);

  view.setUint32(0, DEM_MAGIC, LITTLE_ENDIAN);
  view.setUint16(4, 1, LITTLE_ENDIAN);
  view.setUint16(6, gridSize, LITTLE_ENDIAN);
  view.setFloat32(8, -halfExtent, LITTLE_ENDIAN);
  view.setFloat32(12, halfExtent, LITTLE_ENDIAN);
  view.setFloat32(16, spacing, LITTLE_ENDIAN);
  view.setUint16(20, DEM_LEVEL_CODE[level], LITTLE_ENDIAN);
  view.setUint16(22, 0, LITTLE_ENDIAN);
  view.setUint32(24, sampleCount, LITTLE_ENDIAN);
  view.setUint32(28, 0, LITTLE_ENDIAN);

  // 行主序，行从北到南（第 0 行 north = +halfExtent），列从西到东
  for (let row = 0; row < gridSize; row += 1) {
    const north = halfExtent - row * spacing;
    for (let col = 0; col < gridSize; col += 1) {
      const east = -halfExtent + col * spacing;

      const hills =
        6.5 * Math.sin((east + seed) / 260) * Math.cos((north - seed) / 340) +
        2.2 * Math.sin((east - north) / 95);
      const riverValley = -5.5 * Math.exp(-((east + 120) ** 2 + (north - 60) ** 2) / (2 * 120 ** 2));
      const height = Math.max(0, 12 + hills + riverValley);

      view.setFloat32(DEM_HEADER_BYTES + (row * gridSize + col) * 4, height, LITTLE_ENDIAN);
    }
  }

  return buffer;
}

export interface MockAssetBundle {
  buildings: BuildingChunk;
  demByLevel: Record<DemLevel, DemTile>;
  bytes: { buildings: number; demNear: number; demFar: number };
}

/**
 * 假数据读取链路：生成 ArrayBuffer → 走真实 reader 解析。
 * 真实数据接入时把「生成」换成 fetch/ArrayBuffer 即可，下游解析代码不用改。
 */
export async function loadMockAssets(): Promise<MockAssetBundle> {
  const buildingBuffer = createMockBuildings();
  const demNearBuffer = createMockDem('near');
  const demFarBuffer = createMockDem('far');

  const [buildings, near, far] = await Promise.all([
    Promise.resolve(parseBuildings(buildingBuffer)),
    Promise.resolve(parseDemTile(demNearBuffer)),
    Promise.resolve(parseDemTile(demFarBuffer)),
  ]);

  return {
    buildings,
    demByLevel: { near, far },
    bytes: {
      buildings: buildingBuffer.byteLength,
      demNear: demNearBuffer.byteLength,
      demFar: demFarBuffer.byteLength,
    },
  };
}
