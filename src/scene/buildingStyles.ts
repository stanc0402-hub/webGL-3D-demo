import {
  BUILDING_STYLES,
  FACADE_TYPE_IDS,
  ROOF_TYPE_IDS,
  type BuildingArchetype,
  type FacadeType,
  type RoofType,
} from './palette';

/**
 * 建筑原型判定与批次选择（纯函数，便于单测）。
 *
 * 输入用建筑的真实尺寸（米），输出原型与 0..7 的材质批次号：
 * - 板楼 slab：进深小、面宽大，常见 6–8 层；
 * - 塔楼 tower：占地小、高度大；
 * - 厂房 industrial：占地很大、高度很低；
 * - 街区 block：其余多高层。
 *
 * 同一原型内按几何哈希再分冷暖两档，因此同屏不会有「一栋楼一个材质」的 draw call 膨胀。
 */

export interface BuildingShape {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
}

/** 分类阈值集中在这里，改风格时只动这一处 */
export const ARCHETYPE_RULES = {
  /** 厂房：高度 ≤ 14m 且最长边 ≥ 42m */
  industrialMaxHeight: 14,
  industrialMinLongSide: 42,
  /** 塔楼：高度 ≥ 42m，或占地 ≤ 24m 且高度 ≥ 30m */
  towerMinHeight: 42,
  towerThinSide: 24,
  towerThinMinHeight: 30,
  /** 板楼：长宽比 ≥ 1.7 且最长边 ≥ 26m */
  slabMinAspect: 1.7,
  slabMinLongSide: 26,
} as const;

export function classifyBuilding(shape: BuildingShape): BuildingArchetype {
  const longSide = Math.max(shape.width, shape.depth);
  const shortSide = Math.max(1, Math.min(shape.width, shape.depth));
  const aspect = longSide / shortSide;

  if (
    shape.height <= ARCHETYPE_RULES.industrialMaxHeight &&
    longSide >= ARCHETYPE_RULES.industrialMinLongSide
  ) {
    return 'industrial';
  }
  if (
    shape.height >= ARCHETYPE_RULES.towerMinHeight ||
    (shortSide <= ARCHETYPE_RULES.towerThinSide && shape.height >= ARCHETYPE_RULES.towerThinMinHeight)
  ) {
    return 'tower';
  }
  if (aspect >= ARCHETYPE_RULES.slabMinAspect && longSide >= ARCHETYPE_RULES.slabMinLongSide) {
    return 'slab';
  }
  return 'block';
}

/** 稳定的几何哈希，0..1；同一栋楼每次启动结果一致 */
export function shapeHash(shape: BuildingShape): number {
  const raw =
    Math.sin(
      shape.x * 12.9898 + shape.z * 78.233 + shape.width * 37.719 + shape.depth * 4.581 + shape.height * 1.13,
    ) * 43758.5453;
  return raw - Math.floor(raw);
}

/** 该建筑使用的材质批次号（0..BUILDING_STYLES.length-1） */
export function styleIndexFor(shape: BuildingShape): number {
  const archetype = classifyBuilding(shape);
  // 街区类归入板楼批次：多高层体块的层高 / 窗格与板楼最接近，合并可少一半 draw call
  const batchArchetype = archetype === 'block' ? 'slab' : archetype;
  const candidates: number[] = [];
  BUILDING_STYLES.forEach((style, index) => {
    if (style.archetype === batchArchetype) candidates.push(index);
  });
  if (candidates.length === 0) return 0;
  const hash = shapeHash(shape);
  return candidates[Math.min(candidates.length - 1, Math.floor(hash * candidates.length))];
}

/** 逐栋色调微差（乘到实例色上），范围约 0.94–1.04，带一点冷暖偏移 */
export function buildingTint(shape: BuildingShape): [number, number, number] {
  const hash = shapeHash(shape);
  const second = (hash * 7.31) % 1;
  const value = 0.94 + hash * 0.1;
  const warm = second - 0.5;
  return [value * (1 + warm * 0.04), value, value * (1 - warm * 0.05)];
}

/* ------------------------------------------------------------------ *
 * 建筑材质层（M4）：按高度 / 类型 / 区位分配立面与屋顶材质
 * ------------------------------------------------------------------ */

/** 带语义类型（materialId）的建筑尺寸；OSM / 程序化记录都满足 */
export interface BuildingShapeWithMaterial extends BuildingShape {
  /** schema 语义：0 core / 1 residential / 2 industrial / 3 other */
  materialId?: number;
}

export const MATERIAL_ASSIGN = {
  /** 距城市中心 ≤ 该半径视为 CBD（区位核心） */
  coreRadiusM: 900,
  lowRiseHeightM: 24,
  /** 塔楼起始高度（与 ARCHETYPE_RULES.towerMinHeight 对齐） */
  towerHeightM: 42,
  /** ≥ 该高度直接判玻璃幕墙 */
  defaultGlassHeightM: 60,
  /** 核心区内 42–60m 塔楼的玻璃概率 */
  glassChanceCore: 0.85,
  /** 核心区外 42–60m 塔楼的玻璃概率（高楼簇仍以玻璃为主） */
  glassChanceOuter: 0.62,
  /** 住宅类低层（老城肌理）的砖混概率 */
  brickChanceResidential: 0.72,
  /** 住宅类 24–36m 中层的砖混概率（低于低层，仍以石材为主） */
  brickChanceResidentialMid: 0.28,
  /** 核心区低层的砖混概率（老城肌理只占少数） */
  brickChanceCore: 0.12,
  /** 屋面绿化：低层 / 中层的概率，保持「少量」 */
  greenRoofChanceLow: 0.24,
  greenRoofChanceMid: 0.1,
  /** 玻璃塔楼金属屋面的概率 */
  metalRoofChance: 0.62,
  /** 屋面绿化只给不超过该高度的建筑 */
  greenRoofMaxHeightM: 36,
} as const;

/** 与 shapeHash 独立的第二路哈希，屋顶分配不受立面哈希影响 */
function shapeHash2(shape: BuildingShape): number {
  const raw =
    Math.sin(
      shape.x * 4.123 + shape.z * 9.771 + shape.width * 61.37 + shape.depth * 18.29 + shape.height * 3.71,
    ) * 24634.6345;
  return raw - Math.floor(raw);
}

function isCoreDistrict(shape: BuildingShape): boolean {
  return Math.hypot(shape.x, shape.z) <= MATERIAL_ASSIGN.coreRadiusM;
}

/**
 * 立面材质分配（确定性纯函数）：
 * - 地标与 ≥60m 高楼 → 玻璃幕墙；
 * - 42–60m 塔楼 → 核心区大概率玻璃，外围高楼簇略降；
 * - 厂房 / 其他中低层 → 石材涂料；
 * - 核心区外低层（老城）→ 砖混为主；住宅类中低层补一部分砖混。
 */
export function facadeTypeFor(shape: BuildingShapeWithMaterial, landmark = false): FacadeType {
  if (landmark) return 'glass';
  const height = shape.height;
  const archetype = classifyBuilding(shape);
  const hash = shapeHash(shape);

  if (height >= MATERIAL_ASSIGN.defaultGlassHeightM) return 'glass';

  if (archetype === 'tower') {
    const chance = isCoreDistrict(shape)
      ? MATERIAL_ASSIGN.glassChanceCore
      : MATERIAL_ASSIGN.glassChanceOuter;
    return hash < chance ? 'glass' : 'stone';
  }

  // 厂房是低矮大跨的涂料 / 石材立面，不做玻璃幕墙
  if (archetype === 'industrial') return 'stone';

  if (height <= MATERIAL_ASSIGN.lowRiseHeightM) {
    // 住宅低层 = 老城肌理，砖混为主；商业核心低层仍以石材涂料为主
    if (shape.materialId === 1) {
      return hash < MATERIAL_ASSIGN.brickChanceResidential ? 'brick' : 'stone';
    }
    if (isCoreDistrict(shape)) {
      return hash < MATERIAL_ASSIGN.brickChanceCore ? 'brick' : 'stone';
    }
    return 'stone';
  }

  if (shape.materialId === 1 && height <= MATERIAL_ASSIGN.greenRoofMaxHeightM) {
    return hash < MATERIAL_ASSIGN.brickChanceResidentialMid ? 'brick' : 'stone';
  }
  return 'stone';
}

/**
 * 屋顶材质分配（确定性纯函数）：玻璃塔楼偏金属屋面，低层少量做屋面绿化，
 * 其余为混凝土屋面。绿化只落在 ≤36m 的建筑上，避免高层出现整块绿地。
 */
export function roofTypeFor(shape: BuildingShapeWithMaterial, facade: FacadeType): RoofType {
  const hash = shapeHash2(shape);
  if (facade === 'glass') {
    return shape.height >= MATERIAL_ASSIGN.towerHeightM && hash < MATERIAL_ASSIGN.metalRoofChance
      ? 'metal'
      : 'concrete';
  }
  if (shape.height <= MATERIAL_ASSIGN.greenRoofMaxHeightM) {
    return hash < MATERIAL_ASSIGN.greenRoofChanceLow ? 'green' : 'concrete';
  }
  return hash < MATERIAL_ASSIGN.greenRoofChanceMid ? 'green' : 'concrete';
}

export interface BuildingMaterialAssignment {
  facade: FacadeType;
  /** shader 属性 aFacadeType 的取值（0/1/2） */
  facadeIndex: number;
  roof: RoofType;
  /** shader 属性 aRoofType 的取值（0/1/2） */
  roofIndex: number;
}

/** 一次算完立面 + 屋顶，供合并几何 / 实例属性直接写入 */
export function assignBuildingMaterials(
  shape: BuildingShapeWithMaterial,
  options: { landmark?: boolean } = {},
): BuildingMaterialAssignment {
  const facade = facadeTypeFor(shape, options.landmark === true);
  const roof = roofTypeFor(shape, facade);
  return {
    facade,
    facadeIndex: FACADE_TYPE_IDS.indexOf(facade),
    roof,
    roofIndex: ROOF_TYPE_IDS.indexOf(roof),
  };
}
