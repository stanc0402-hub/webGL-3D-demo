/**
 * 资产二进制 schema（M0 先用假数据跑通读取链路，真实数据后续按同一 schema 接入）。
 *
 * 通用约定：
 * - 全部小端序（little-endian），与 GPU / 浏览器 / 常规 GIS 导出工具一致。
 * - 长度单位一律米，角度单位一律弧度。
 * - 平面坐标使用「以城市中心为原点的局部 ENU」派生坐标：
 *   x = ENU 东向（米），z = -ENU 北向（米，即场景 z 轴朝南），与 three.js 右手系一致。
 */

/** 每栋建筑的定长记录字节数 */
export const BUILDING_RECORD_BYTES = 32;

/** 字段类型（DataView 读取方式） */
export type ScalarType = 'f32' | 'u16' | 'u32';

export interface FieldSpec {
  name: string;
  /** 相对记录起始的字节偏移 */
  offset: number;
  /** 占用字节数 */
  bytes: number;
  type: ScalarType;
  unit: string;
  note: string;
}

/**
 * 建筑记录布局（32 B，定长）。
 *
 * | 偏移 | 字节 | 类型 | 字段         | 说明                                   |
 * |------|------|------|--------------|----------------------------------------|
 * | 0    | 4    | f32  | x            | ENU 东向偏移，米                       |
 * | 4    | 4    | f32  | z            | -ENU 北向偏移，米（场景 z 轴朝南）     |
 * | 8    | 4    | f32  | w            | 东西向宽度，米                         |
 * | 12   | 4    | f32  | d            | 南北向进深，米                         |
 * | 16   | 4    | f32  | h            | 建筑高度，米（从地面起）               |
 * | 20   | 4    | f32  | rotation     | 绕 +Y 轴偏航角，弧度，逆时针为正       |
 * | 24   | 2    | u16  | materialId   | 材质/配色索引，0 起                    |
 * | 26   | 2    | u16  | flags        | 位标记，见 BUILDING_FLAGS              |
 * | 28   | 4    | u32  | reserved     | 预留，写 0，读取时忽略                 |
 */
export const BUILDING_LAYOUT: readonly FieldSpec[] = [
  { name: 'x', offset: 0, bytes: 4, type: 'f32', unit: 'm', note: 'ENU 东向偏移' },
  { name: 'z', offset: 4, bytes: 4, type: 'f32', unit: 'm', note: '-ENU 北向偏移（场景 z 轴朝南）' },
  { name: 'w', offset: 8, bytes: 4, type: 'f32', unit: 'm', note: '东西向宽度' },
  { name: 'd', offset: 12, bytes: 4, type: 'f32', unit: 'm', note: '南北向进深' },
  { name: 'h', offset: 16, bytes: 4, type: 'f32', unit: 'm', note: '建筑高度' },
  { name: 'rotation', offset: 20, bytes: 4, type: 'f32', unit: 'rad', note: '绕 +Y 偏航角' },
  { name: 'materialId', offset: 24, bytes: 2, type: 'u16', unit: '-', note: '材质索引' },
  { name: 'flags', offset: 26, bytes: 2, type: 'u16', unit: 'bit', note: '位标记' },
  { name: 'reserved', offset: 28, bytes: 4, type: 'u32', unit: '-', note: '预留，读 0' },
] as const;

/** 建筑 flags 位定义 */
export const BUILDING_FLAGS = {
  /** bit0：投射阴影 */
  CAST_SHADOW: 1 << 0,
  /** bit1：接收阴影 */
  RECEIVE_SHADOW: 1 << 1,
  /** bit2：地标建筑（后续用于标签/描边） */
  LANDMARK: 1 << 2,
  /** bit3：地下结构（不参与地面阴影） */
  UNDERGROUND: 1 << 3,
} as const;

/** 单栋建筑（读取后的强类型形态） */
export interface BuildingRecord {
  /** ENU 东向，米 */
  x: number;
  /** -ENU 北向，米 */
  z: number;
  /** 东西向宽度，米 */
  width: number;
  /** 南北向进深，米 */
  depth: number;
  /** 高度，米 */
  height: number;
  /** 偏航角，弧度 */
  rotation: number;
  materialId: number;
  flags: number;
}

/** DEM 层级：近档 33×33、远档 17×17 */
export type DemLevel = 'near' | 'far';

export const DEM_GRID_SIZE: Readonly<Record<DemLevel, number>> = {
  near: 33,
  far: 17,
} as const;

/** DEM 头字节数 */
export const DEM_HEADER_BYTES = 32;

/** DEM 文件魔数（ASCII 'DEM1'） */
export const DEM_MAGIC = 0x44454d31;

/**
 * DEM 头布局（32 B）。头后面紧跟 `sampleCount` 个 f32 高程值：
 * 按行主序存放，行方向从北到南，列方向从西到东，共 gridSize × gridSize 个采样点。
 *
 * | 偏移 | 字节 | 类型 | 字段        | 说明                        |
 * |------|------|------|-------------|-----------------------------|
 * | 0    | 4    | u32  | magic       | 'DEM1' = 0x44454d31         |
 * | 4    | 2    | u16  | version     | schema 版本，当前 1         |
 * | 6    | 2    | u16  | gridSize    | 33（近档）或 17（远档）     |
 * | 8    | 4    | f32  | originEast  | 首采样点 ENU 东向，米       |
 * | 12   | 4    | f32  | originNorth | 首采样点 ENU 北向，米       |
 * | 16   | 4    | f32  | spacing     | 采样间距，米                |
 * | 20   | 2    | u16  | level       | 0=近档 33×33，1=远档 17×17  |
 * | 22   | 2    | u16  | flags       | 位标记，暂为 0             |
 * | 24   | 4    | u32  | sampleCount | 采样点总数 = gridSize²      |
 * | 28   | 4    | u32  | reserved    | 预留，写 0                  |
 */
export const DEM_HEADER_LAYOUT: readonly FieldSpec[] = [
  { name: 'magic', offset: 0, bytes: 4, type: 'u32', unit: '-', note: "'DEM1'" },
  { name: 'version', offset: 4, bytes: 2, type: 'u16', unit: '-', note: 'schema 版本' },
  { name: 'gridSize', offset: 6, bytes: 2, type: 'u16', unit: '点', note: '33 或 17' },
  { name: 'originEast', offset: 8, bytes: 4, type: 'f32', unit: 'm', note: '首采样点东向' },
  { name: 'originNorth', offset: 12, bytes: 4, type: 'f32', unit: 'm', note: '首采样点北向' },
  { name: 'spacing', offset: 16, bytes: 4, type: 'f32', unit: 'm', note: '采样间距' },
  { name: 'level', offset: 20, bytes: 2, type: 'u16', unit: '-', note: '0=近档，1=远档' },
  { name: 'flags', offset: 22, bytes: 2, type: 'u16', unit: 'bit', note: '预留位标记' },
  { name: 'sampleCount', offset: 24, bytes: 4, type: 'u32', unit: '个', note: 'gridSize²' },
  { name: 'reserved', offset: 28, bytes: 4, type: 'u32', unit: '-', note: '预留' },
] as const;

/** DEM level → 编号（写入二进制用） */
export const DEM_LEVEL_CODE: Readonly<Record<DemLevel, number>> = { near: 0, far: 1 } as const;

/** DEM 编号 → level */
export function demLevelFromCode(code: number): DemLevel {
  if (code === 0) return 'near';
  if (code === 1) return 'far';
  throw new Error(`DEM: 未知 level 编号 ${code}`);
}

/** 解析后的 DEM 瓦片 */
export interface DemTile {
  level: DemLevel;
  gridSize: number;
  /** 首采样点（西北角）ENU 东向，米 */
  originEast: number;
  /** 首采样点（西北角）ENU 北向，米 */
  originNorth: number;
  /** 采样间距，米 */
  spacing: number;
  /** 行主序高程，长度 = gridSize²，行从北到南 */
  heights: Float32Array;
  /** 高程范围，米 */
  minHeight: number;
  maxHeight: number;
  /** 原始字节数 */
  byteLength: number;
}

/** 建筑块（一个 .bin 文件解析结果） */
export interface BuildingChunk {
  count: number;
  records: BuildingRecord[];
  byteLength: number;
}

/** 资产读取汇总，供 HUD / 脚本读取 */
export interface AssetSummary {
  buildingCount: number;
  buildingBytes: number;
  activeDemLevel: DemLevel;
  dem: Record<DemLevel, { gridSize: number; spacing: number; samples: number; minHeight: number; maxHeight: number }>;
}
