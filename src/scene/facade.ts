import { FACADE } from './palette';

/**
 * 建筑立面窗格的纯数学部分（与 GLSL 中的公式保持一致，便于单测）。
 *
 * 关键约束：
 * - v 用「世界高度 / 层高」计算，因此同一栋楼上下层对齐，矮楼不会被压扁、高楼不会被拉伸；
 * - u 用「世界坐标沿立面切向的投影 / 横向窗格周期」计算，因此相邻建筑窗格连续；
 * - 远景与摩尔纹都用 footprint（像素在窗格坐标里的尺寸）驱动淡出，不做整面贴图。
 */

/** 世界高度 → 行坐标（层号，浮点） */
export function facadeRow(worldY: number, floorHeight: number = FACADE.floorHeight): number {
  if (!Number.isFinite(worldY) || floorHeight <= 0) return 0;
  return worldY / floorHeight;
}

/** 世界横向坐标 → 列坐标（窗格号，浮点） */
export function facadeColumn(worldU: number): number {
  const period = FACADE.windowWidth + FACADE.pierWidth;
  if (!Number.isFinite(worldU) || period <= 0) return 0;
  return worldU / period;
}

/** 格内归一化坐标 → 窗洞遮罩（0/1，不含抗锯齿） */
export function windowMask(fx: number, fy: number): number {
  const margin = FACADE.windowMargin;
  const halfGap = (1 - FACADE.windowHeightRatio) / 2;
  const insideX = fx > margin && fx < 1 - margin;
  const insideY = fy > halfGap && fy < 1 - halfGap;
  return insideX && insideY ? 1 : 0;
}

/** 距离淡出：fadeStart 内为 1，fadeEnd 外为 0，中间平滑过渡 */
export function facadeDistanceFade(distance: number): number {
  if (!Number.isFinite(distance)) return 0;
  return 1 - smoothstep(FACADE.fadeStartMeters, FACADE.fadeEndMeters, distance);
}

/** 摩尔纹抑制：footprint 越大，窗格越接近平均色 */
export function facadeMoireFade(footprint: number): number {
  return 1 - smoothstep(FACADE.footprintStart, FACADE.footprintEnd, footprint);
}

/** 综合淡出系数（与 shader 一致：远景淡出 × 摩尔纹淡出） */
export function facadePatternWeight(distance: number, footprint: number): number {
  return facadeDistanceFade(distance) * facadeMoireFade(footprint);
}

/** low 档单层暗窗带遮罩 */
export function lowBandMask(localRow: number): number {
  const start = smoothstep(FACADE.lowBandStart, FACADE.lowBandStart + 0.04, localRow);
  const end = 1 - smoothstep(FACADE.lowBandEnd - 0.04, FACADE.lowBandEnd, localRow);
  return Math.max(0, Math.min(1, start * end));
}

/** GLSL smoothstep 等价实现 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 裙房遮罩：localH < podiumHeight 为 1（0 = 无裙房类型恒为 0） */
export function podiumMask(localH: number, podiumHeight: number): number {
  if (!(podiumHeight > 0) || !Number.isFinite(localH)) return 0;
  return 1 - smoothstep(podiumHeight - 0.35, podiumHeight, localH);
}

/** 楼层线遮罩：格内行坐标靠近 0/1 时为 1（与 shader 的 lineMask 一致） */
export function floorLineMask(localRow: number, width = 0.035): number {
  if (!Number.isFinite(localRow)) return 0;
  const edge = Math.min(localRow, 1 - localRow);
  return 1 - smoothstep(0, width, edge);
}

/** 裙房店面玻璃遮罩（更宽更矮的窗洞） */
export function shopWindowMask(fx: number, fy: number, margin: number, heightRatio: number): number {
  const halfGap = (1 - heightRatio) / 2;
  const insideX = fx > margin && fx < 1 - margin;
  const insideY = fy > halfGap && fy < 1 - halfGap;
  return insideX && insideY ? 1 : 0;
}

/** 逐窗明暗系数：cellRandom ∈ [0,1]，variation 为风格强度 */
export function windowShade(
  cellRandom: number,
  variation: number,
  darkest = 0.86,
  brightest = 1.14,
): number {
  const clamped = Math.max(0, Math.min(1, cellRandom));
  return 1 + (darkest + (brightest - darkest) * clamped - 1) * variation;
}
