import { BUILDING_STYLES, type BuildingArchetype } from './palette';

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
