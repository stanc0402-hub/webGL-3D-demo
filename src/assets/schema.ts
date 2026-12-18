/**
 * 资产二进制 schema（M0 真实数据版）。
 *
 * 通用约定：
 * - 全部小端序（little-endian）。
 * - 长度单位米，角度单位弧度。
 * - 平面坐标使用以城市中心为原点的局部 ENU 派生坐标：
 *   x = ENU 东向（米），z = -ENU 北向（米，场景 z 轴朝南）。
 *
 * 产物由 scripts/build-assets.mjs 生成到 public/assets，可在 manifest.json 里核对每个文件的
 * 字节数与 sha256。
 */

/** 每栋建筑的定长记录字节数 */
export const BUILDING_RECORD_BYTES = 32;

export type ScalarType = 'f32' | 'u16' | 'u32';

export interface FieldSpec {
  name: string;
  offset: number;
  bytes: number;
  type: ScalarType;
  unit: string;
  note: string;
}

/**
 * 建筑记录布局（32 B，定长）。
 *
 * | 偏移 | 字节 | 类型 | 字段       | 说明                                    |
 * |------|------|------|------------|-----------------------------------------|
 * | 0    | 4    | f32  | x          | ENU 东向偏移，米                        |
 * | 4    | 4    | f32  | z          | -ENU 北向偏移，米（场景 z 轴朝南）      |
 * | 8    | 4    | f32  | w          | 东西向宽度，米                          |
 * | 12   | 4    | f32  | d          | 南北向进深，米                          |
 * | 16   | 4    | f32  | h          | 建筑高度，米                            |
 * | 20   | 4    | f32  | rotation   | 绕 +Y 偏航角，弧度                      |
 * | 24   | 2    | u16  | materialId | 材质索引（core/residential/industrial/其他） |
 * | 26   | 2    | u16  | flags      | 位标记，见 BUILDING_FLAGS               |
 * | 28   | 4    | u32  | reserved   | 预留，写 0                              |
 */
export const BUILDING_LAYOUT: readonly FieldSpec[] = [
  { name: 'x', offset: 0, bytes: 4, type: 'f32', unit: 'm', note: 'ENU 东向偏移' },
  { name: 'z', offset: 4, bytes: 4, type: 'f32', unit: 'm', note: '-ENU 北向偏移' },
  { name: 'w', offset: 8, bytes: 4, type: 'f32', unit: 'm', note: '东西向宽度' },
  { name: 'd', offset: 12, bytes: 4, type: 'f32', unit: 'm', note: '南北向进深' },
  { name: 'h', offset: 16, bytes: 4, type: 'f32', unit: 'm', note: '建筑高度' },
  { name: 'rotation', offset: 20, bytes: 4, type: 'f32', unit: 'rad', note: '绕 +Y 偏航角' },
  { name: 'materialId', offset: 24, bytes: 2, type: 'u16', unit: '-', note: '材质索引' },
  { name: 'flags', offset: 26, bytes: 2, type: 'u16', unit: 'bit', note: '位标记' },
  { name: 'reserved', offset: 28, bytes: 4, type: 'u32', unit: '-', note: '预留' },
] as const;

/** 建筑 flags 位定义 */
export const BUILDING_FLAGS = {
  /** bit0：投射阴影 */
  CAST_SHADOW: 1 << 0,
  /** bit1：接收阴影 */
  RECEIVE_SHADOW: 1 << 1,
  /** bit2：地标建筑 */
  LANDMARK: 1 << 2,
  /** bit3：地下结构 */
  UNDERGROUND: 1 << 3,
  /** bit4：几何来自 OSM 锚点多边形（AABB，rotation=0），否则为 procedural 盒体 */
  SOURCE_OSM: 1 << 4,
} as const;

/** materialId → 语义（与构建脚本 MATERIAL_BY_ZONE 对应） */
export const MATERIAL_LABELS = ['core', 'residential', 'industrial', 'other'] as const;

/** 单栋建筑（读取后的强类型形态） */
export interface BuildingRecord {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  rotation: number;
  materialId: number;
  flags: number;
}

/** 建筑块（buildings.bin 解析结果） */
export interface BuildingChunk {
  count: number;
  records: BuildingRecord[];
  byteLength: number;
  /** 各 materialId 的记录数 */
  byMaterial: number[];
  /** 来自 OSM 的记录数 */
  osmCount: number;
}

/* ------------------------------------------------------------------ *
 * OSM footprint（footprints.bin）
 * ------------------------------------------------------------------ */

/** 魔数 ASCII 'FPT1' */
export const FOOTPRINT_MAGIC = 0x46505431;
export const FOOTPRINT_VERSION = 1;
export const FOOTPRINT_HEADER_BYTES = 32;
export const FOOTPRINT_RECORD_BYTES = 16;

/**
 * footprints.bin 布局（全部小端序）：
 *
 * 头 32B：magic u32 | version u16 | count u16 | vertexTotal u32 |
 *         recordOffset u32 | vertexOffset u32 | reserved u32 ×3
 * 记录 count × 16B：buildingId u32 | vertexCount u16 | materialId u16 |
 *                   height f32 | flags u16 | reserved u16
 * 顶点 vertexTotal × 8B：localX f32 | localZ f32
 *
 * 顶点是相对 buildings.bin 同下标记录 (x,z) 的局部场景坐标（x=东，z=南），
 * 环按逆时针（俯视）存储，运行时用耳切法三角化。
 */
export interface FootprintRecord {
  /** 对应 buildings.bin 排序后的记录下标 */
  buildingId: number;
  /** 局部顶点 [x0,z0,x1,z1,...]（米） */
  vertices: Float32Array;
  height: number;
  materialId: number;
  flags: number;
}

export interface FootprintChunk {
  count: number;
  vertexCount: number;
  byteLength: number;
  records: FootprintRecord[];
}

/** DEM 层级：近档 33×33、远档 17×17 */
export type DemLevel = 'near' | 'far';

export const DEM_GRID_SIZE: Readonly<Record<DemLevel, number>> = { near: 33, far: 17 } as const;

/** DEM 头字节数 */
export const DEM_HEADER_BYTES = 32;

/** DEM 文件魔数（ASCII 'DEM2'） */
export const DEM_MAGIC = 0x44454d32;

/** DEM schema 版本 */
export const DEM_VERSION = 2;

/** uint16 高程量化：值 = round(米 × 10)，即 0.1m 精度 */
export const DEM_SCALE = 10;

/**
 * DEM 瓦片头布局（32 B），头后紧跟 sampleCount 个 uint16（0.1m）。
 * 采样按行主序：行从北到南、列从西到东。
 *
 * | 偏移 | 字节 | 类型 | 字段        | 说明                        |
 * |------|------|------|-------------|-----------------------------|
 * | 0    | 4    | u32  | magic       | 'DEM2' = 0x44454d32         |
 * | 4    | 2    | u16  | version     | 2                           |
 * | 6    | 2    | u16  | gridSize    | 33（近档）或 17（远档）     |
 * | 8    | 4    | f32  | originEast  | 西北角采样点 ENU 东向，米   |
 * | 12   | 4    | f32  | originNorth | 西北角采样点 ENU 北向，米   |
 * | 16   | 4    | f32  | spacing     | 采样间距，米                |
 * | 20   | 2    | u16  | level       | 0=近档，1=远档              |
 * | 22   | 2    | u16  | flags       | 预留                        |
 * | 24   | 4    | u32  | sampleCount | gridSize²                   |
 * | 28   | 4    | u32  | reserved    | 预留                        |
 */
export const DEM_HEADER_LAYOUT: readonly FieldSpec[] = [
  { name: 'magic', offset: 0, bytes: 4, type: 'u32', unit: '-', note: "'DEM2'" },
  { name: 'version', offset: 4, bytes: 2, type: 'u16', unit: '-', note: 'schema 版本' },
  { name: 'gridSize', offset: 6, bytes: 2, type: 'u16', unit: '点', note: '33 或 17' },
  { name: 'originEast', offset: 8, bytes: 4, type: 'f32', unit: 'm', note: '西北角东向' },
  { name: 'originNorth', offset: 12, bytes: 4, type: 'f32', unit: 'm', note: '西北角北向' },
  { name: 'spacing', offset: 16, bytes: 4, type: 'f32', unit: 'm', note: '采样间距' },
  { name: 'level', offset: 20, bytes: 2, type: 'u16', unit: '-', note: '0=近档，1=远档' },
  { name: 'flags', offset: 22, bytes: 2, type: 'u16', unit: 'bit', note: '预留' },
  { name: 'sampleCount', offset: 24, bytes: 4, type: 'u32', unit: '个', note: 'gridSize²' },
  { name: 'reserved', offset: 28, bytes: 4, type: 'u32', unit: '-', note: '预留' },
] as const;

/** DEM level → 编号 */
export const DEM_LEVEL_CODE: Readonly<Record<DemLevel, number>> = { near: 0, far: 1 } as const;

export function demLevelFromCode(code: number): DemLevel {
  if (code === 0) return 'near';
  if (code === 1) return 'far';
  throw new Error(`DEM: 未知 level 编号 ${code}`);
}

/** 解析后的 DEM 瓦片 */
export interface DemTile {
  level: DemLevel;
  gridSize: number;
  /** 西北角 ENU 东向，米 */
  originEast: number;
  /** 西北角 ENU 北向，米 */
  originNorth: number;
  spacing: number;
  /** 行主序量化高程（0.1m），行北→南 */
  heights: Uint16Array;
  minHeight: number;
  maxHeight: number;
  byteLength: number;
}

/** manifest 里的单块瓦片元信息 */
export interface DemTileMeta {
  id: string;
  level: DemLevel;
  row: number;
  col: number;
  gridSize: number;
  spacing: number;
  originEast: number;
  originNorth: number;
  file: string;
}

/** manifest 里的资产条目 */
export interface AssetFileMeta {
  path: string;
  bytes: number;
  sha256: string;
  kind: 'buildings' | 'footprints' | 'pois' | 'dem-tile' | 'parks' | 'roads' | 'water' | 'ao';
  count?: number;
  recordBytes?: number;
  level?: DemLevel;
  row?: number;
  col?: number;
  /** 烘焙 AO 的地面网格边长（仅 kind='ao'） */
  gridSize?: number;
}

export interface DatasetMeta {
  label: string;
  origin: { lon: number; lat: number; height: number };
  sideMeters: number;
  enuOriginOffset: { east: number; north: number };
  dem: {
    source: string;
    masterNodes: number;
    masterSpacing: number;
    scale: number;
    tileSize: number;
    tilesPerSide: number;
    nearNodes: number;
    farNodes: number;
  };
  heightRange: { min: number; max: number };
}

/** public/assets/manifest.json */
export interface CityManifestMeta {
  id: string;
  nameZh: string;
  nameEn: string;
  center: { lon: number; lat: number; height: number };
  edgeMeters: number;
  tile: { sizeMeters: number; tilesPerSide: number; nearNodes: number; farNodes: number };
  density: { buildings: number; clusters: number; parks: number };
  rules: { cluster: string; park: string };
  poiFile: string | null;
  crs: string;
  attribution: string;
}

export interface AssetManifest {
  version: number;
  city: CityManifestMeta | null;
  dataset: DatasetMeta;
  terrain: { tiles: DemTileMeta[] };
  assets: AssetFileMeta[];
  totals: { files: number; bytes: number; budgetBytes: number };
}

/** 公园 / 道路 / 水系 JSON 的通用形状（坐标为扁平 [x0,y0,x1,y1,...]，x=东 y=北） */
export interface GeoJsonLayer<T> {
  version: number;
  units: string;
  frame: string;
  items: T[];
}

export interface ParkFeature {
  name: string | null;
  type: string;
  source: string;
  /** 最大的公园面（兼容旧格式；labels / AO 只需一个代表环） */
  ring: number[];
  /**
   * 按道路走廊裁剪后的全部面（MultiPolygon）。
   * 缺省时运行时回退到 `ring`；道路把公园切开时每个剩余面各占一个环。
   */
  rings?: number[][];
}

export interface RoadFeature {
  name: string | null;
  class: string;
  path: number[];
}

export interface WaterFeature {
  name: string | null;
  type: string;
  ring?: number[];
  path?: number[];
}

export interface WaterLayer {
  version: number;
  units: string;
  frame: string;
  areas: WaterFeature[];
  lines: WaterFeature[];
}

/** 运行时资产概况，供 HUD / 脚本读取 */
export interface AssetSummary {
  buildingCount: number;
  buildingBytes: number;
  totalBytes: number;
  activeDemLevel: DemLevel;
  dem: Record<
    DemLevel,
    {
      gridSize: number;
      spacing: number;
      samples: number;
      tiles: number;
      minHeight: number;
      maxHeight: number;
    }
  >;
  layers: { parks: number; roads: number; waterAreas: number; waterLines: number };
}
