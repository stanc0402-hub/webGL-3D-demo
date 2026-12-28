import { BUILDING_FLAGS, type BuildingRecord, type FootprintRecord } from '../assets/schema';
import { assignBuildingMaterials, buildingTint, styleIndexFor } from './buildingStyles';
import { BUILDING_STYLES, FACADE_TYPES, ROOF_TYPES } from './palette';
import type { ParapetSpec } from './roofDetail';

/**
 * OSM 真实 footprint → 合并立面几何 + 地形贴合（纯函数，便于单测）。
 *
 * 坐标系：场景 x=东、y=高程、z=南；footprints.bin 里存的是相对记录中心的局部 (x,z)。
 * 环已由构建脚本归一化为「俯视顺时针（x/z 面积 < 0）」，因此 x/z 平面里
 * 三角形 (a,b,c) 的法线朝 +Y，可直接做屋顶；墙体沿边的外法线为 (-dz, 0, dx)。
 */

/** Copernicus GLO-30 是 DSM：建成区屋顶/树冠会把地面抬高，按 3m 经验值折回 */
export const DSM_URBAN_OFFSET_M = 3;

/**
 * 女儿墙顶点的 `aFacadeType` 标记。
 * shader 里 `aFacadeType > 2.5` 视为女儿墙：不画窗格、不用屋顶色替换顶点色，
 * 仍保留光照 / 阴影 / 顶点色，因此可以和普通墙体共用同一材质与 draw call。
 */
export const PARAPET_FACADE_TYPE = 3;

/** 裙边：max(2m, 3×局部高差)，封顶 12m */
export const SKIRT_MIN_M = 2;
export const SKIRT_RELIEF_FACTOR = 3;
export const SKIRT_MAX_M = 12;

export interface Point2 {
  x: number;
  z: number;
}

/** 有符号面积 ×2（x/z 平面，>0 为逆时针） */
export function signedArea2(points: readonly Point2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.x * b.z - b.x * a.z;
  }
  return area;
}

/** 多边形面积（平方米，取绝对值） */
export function ringArea(points: readonly Point2[]): number {
  return Math.abs(signedArea2(points)) / 2;
}

/** 点是否在环内（射线法，与绕向无关；边界点结果不保证） */
export function pointInRing(point: Point2, ring: readonly Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if ((a.z > point.z) !== (b.z > point.z)) {
      const x = ((b.x - a.x) * (point.z - a.z)) / (b.z - a.z) + a.x;
      if (point.x < x) inside = !inside;
    }
  }
  return inside;
}

/**
 * 俯视顺时针环（signedArea2 < 0）向内偏移 distance 米。
 *
 * 逐边求内法线，再与相邻偏移边求交得到斜接点。以下情况返回 null：
 * 偏移后面积没有变小、绕向翻转、斜接尖刺过长或顶点跑到原环外（凹多边形自交）。
 * 调用方可以退回 `insetRingOrScale`。
 */
export function insetRing(points: readonly Point2[], distance: number): Point2[] | null {
  if (points.length < 3) return null;
  if (!(distance > 0)) return points.slice();
  if (signedArea2(points) >= 0) return null;

  const count = points.length;
  const normals: Point2[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % count];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-9) return null;
    // 顺时针环的内侧 = (dz, -dx)
    normals.push({ x: dz / length, z: -dx / length });
  }

  const result: Point2[] = [];
  for (let i = 0; i < count; i += 1) {
    const prev = (i + count - 1) % count;
    const p = points[i];
    const n1 = normals[prev];
    const n2 = normals[i];
    const d1 = { x: points[i].x - points[prev].x, z: points[i].z - points[prev].z };
    const d2 = { x: points[(i + 1) % count].x - points[i].x, z: points[(i + 1) % count].z - points[i].z };
    const denom = d1.x * d2.z - d1.z * d2.x;
    let x: number;
    let z: number;
    if (Math.abs(denom) < 1e-9) {
      x = p.x + n2.x * distance;
      z = p.z + n2.z * distance;
    } else {
      const ax = p.x + n1.x * distance;
      const az = p.z + n1.z * distance;
      const t = ((p.x + n2.x * distance - ax) * d2.z - (p.z + n2.z * distance - az) * d2.x) / denom;
      x = ax + d1.x * t;
      z = az + d1.z * t;
    }
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    // 斜接过长说明遇到很尖的凹角，偏移不可靠
    if (Math.hypot(x - p.x, z - p.z) > distance * 6) return null;
    const candidate = { x, z };
    if (!pointInRing(candidate, points)) return null;
    result.push(candidate);
  }

  const area = Math.abs(signedArea2(result)) / 2;
  if (!(area > 0) || area >= ringArea(points)) return null;
  return result;
}

/**
 * 内缩兜底：斜接失败时按质心等比缩放。缩放比例由「平均半径」推算，
 * 保证外轮廓仍向内收进约 distance 米，形状略有变化但不会自交。
 */
export function insetRingOrScale(points: readonly Point2[], distance: number): Point2[] | null {
  const inset = insetRing(points, distance);
  if (inset) return inset;
  if (points.length < 3) return null;
  let cx = 0;
  let cz = 0;
  for (const point of points) {
    cx += point.x;
    cz += point.z;
  }
  cx /= points.length;
  cz /= points.length;
  let meanRadius = 0;
  for (const point of points) meanRadius += Math.hypot(point.x - cx, point.z - cz);
  meanRadius /= points.length;
  if (!(meanRadius > 1e-6)) return null;
  const scale = Math.max(0.12, 1 - distance / meanRadius);
  if (scale >= 1) return null;
  return points.map((point) => ({
    x: cx + (point.x - cx) * scale,
    z: cz + (point.z - cz) * scale,
  }));
}

/** 女儿墙轮廓简化容差：只删接近共线的凸角，误差小于最小内缩量 */
export const PARAPET_SIMPLIFY_TOLERANCE_M = 0.25;

/**
 * 简化屋顶轮廓（只用于女儿墙）：
 * 反复删除「近似共线且是凸角」的顶点。凹角不删，避免连线跨到屋面外；
 * 容差 0.25m 小于女儿墙最小内缩 0.35m，远看形状不变，却能省下约 8% 的边。
 */
export function simplifyRingConvex(points: readonly Point2[], tolerance: number): Point2[] {
  if (points.length <= 4 || !(tolerance > 0)) return points.slice();
  if (signedArea2(points) >= 0) return points.slice();
  const ring = points.slice();
  let changed = true;
  while (changed && ring.length > 4) {
    changed = false;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[(i + ring.length - 1) % ring.length];
      const b = ring[i];
      const c = ring[(i + 1) % ring.length];
      // 顺时针环的凸角 cross2 < 0；共线（≈0）也允许删
      if (cross2(a, b, c) > 1e-9) continue;
      const dx = c.x - a.x;
      const dz = c.z - a.z;
      const length = Math.hypot(dx, dz);
      const distance =
        length < 1e-9
          ? Math.hypot(b.x - a.x, b.z - a.z)
          : Math.abs((b.x - a.x) * dz - (b.z - a.z) * dx) / length;
      if (distance < tolerance) {
        ring.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return ring;
}

/** 点到环各边的最短距离（米），用于校验设备离屋顶边缘的净距 */
export function distanceToRing(point: Point2, ring: readonly Point2[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lengthSq = dx * dx + dz * dz;
    let t = lengthSq > 1e-12 ? ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSq : 0;
    t = Math.max(0, Math.min(1, t));
    const distance = Math.hypot(point.x - (a.x + dx * t), point.z - (a.z + dz * t));
    if (distance < best) best = distance;
  }
  return best;
}

/** 最长边的方向角（用于屋顶设备按建筑朝向做小幅旋转） */
export function dominantRingAngle(points: readonly Point2[]): number {
  let bestLength = -1;
  let angle = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = dx * dx + dz * dz;
    if (length > bestLength) {
      bestLength = length;
      angle = Math.atan2(dz, dx);
    }
  }
  return angle;
}

/** 去掉连续重复点与闭合重复点；不足 3 点抛错 */
export function cleanRing(vertices: Float32Array): Point2[] {
  const points: Point2[] = [];
  for (let i = 0; i < vertices.length; i += 2) {
    const x = vertices[i];
    const z = vertices[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error('footprint 顶点含 NaN');
    const last = points[points.length - 1];
    if (last && Math.abs(last.x - x) < 1e-9 && Math.abs(last.z - z) < 1e-9) continue;
    points.push({ x, z });
  }
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (Math.abs(first.x - last.x) < 1e-9 && Math.abs(first.z - last.z) < 1e-9) points.pop();
  }
  if (points.length < 3) throw new Error(`footprint 顶点数 ${points.length} < 3`);
  return points;
}

/** 归一化为俯视顺时针（面积 < 0），保证屋顶法线朝 +Y */
export function normalizeRingCw(vertices: Float32Array): Point2[] {
  const points = cleanRing(vertices);
  return signedArea2(points) > 0 ? points.reverse() : points;
}

function cross2(a: Point2, b: Point2, c: Point2): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function pointInTriangle(p: Point2, a: Point2, b: Point2, c: Point2): boolean {
  const d1 = cross2(a, b, p);
  const d2 = cross2(b, c, p);
  const d3 = cross2(c, a, p);
  return d1 <= 0 && d2 <= 0 && d3 <= 0;
}

/**
 * 耳切三角化（简单多边形，无洞）。环必须是俯视顺时针（面积 < 0）。
 * 返回的下标指向 `normalizeRingCw(vertices)` 的环（与建墙时用的环一致），
 * 顺序保持环的绕向 → 屋顶法线 +Y。
 */
export function triangulateFootprint(vertices: Float32Array): number[] {
  const points = normalizeRingCw(vertices);
  if (signedArea2(points) === 0) throw new Error('footprint 面积为 0');

  const remaining = points.map((_, index) => index);
  const triangles: number[] = [];
  let guard = 0;

  while (remaining.length > 3) {
    if (guard > points.length * points.length) throw new Error('footprint 三角化失败');
    let clipped = false;
    for (let i = 0; i < remaining.length; i += 1) {
      const ia = remaining[(i + remaining.length - 1) % remaining.length];
      const ib = remaining[i];
      const ic = remaining[(i + 1) % remaining.length];
      const a = points[ia];
      const b = points[ib];
      const c = points[ic];
      if (cross2(a, b, c) >= -1e-9) continue; // 顺时针环的凸耳
      let contains = false;
      for (const other of remaining) {
        if (other === ia || other === ib || other === ic) continue;
        if (pointInTriangle(points[other], a, b, c)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      triangles.push(ia, ib, ic);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    guard += 1;
    if (!clipped) throw new Error('footprint 三角化找不到耳');
  }
  triangles.push(remaining[0], remaining[1], remaining[2]);
  return triangles;
}

/** 裙边高度：3×局部高差，至少 2m，最多 12m */
export function skirtHeight(reliefM: number): number {
  if (!Number.isFinite(reliefM)) return SKIRT_MIN_M;
  return Math.min(SKIRT_MAX_M, Math.max(SKIRT_MIN_M, reliefM * SKIRT_RELIEF_FACTOR));
}

export interface HeightFit {
  /** 采样到的最低地面（已做 DSM 修正） */
  groundY: number;
  /** 局部高差 */
  reliefM: number;
  /** 墙体底（地面向下裙边） */
  baseY: number;
  /** 屋顶 */
  topY: number;
  skirtM: number;
  /** 基座相对最低采样点的间隙，正常应为 0（负数表示嵌入地面） */
  gapM: number;
}

/** 由一组采样高程得到贴合参数：基座取最小高程，裙边向下 */
export function fitHeights(samples: readonly number[], height: number): HeightFit {
  if (samples.length === 0) {
    return {
      groundY: 0,
      reliefM: 0,
      baseY: -SKIRT_MIN_M,
      topY: height,
      skirtM: SKIRT_MIN_M,
      gapM: 0,
    };
  }
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of samples) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const reliefM = max - min;
  const skirtM = skirtHeight(reliefM);
  const groundY = min;
  return {
    groundY,
    reliefM,
    baseY: groundY - skirtM,
    topY: groundY + height,
    skirtM,
    gapM: Math.max(0, groundY - min),
  };
}

/** OSM footprint：采样每个顶点 + 顶点平均中心 */
export function fitFootprint(
  vertices: Float32Array,
  centerX: number,
  centerZ: number,
  height: number,
  heightAt: (x: number, z: number) => number,
  dsmOffset = DSM_URBAN_OFFSET_M,
): HeightFit & { samples: number[] } {
  const samples: number[] = [];
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < vertices.length; i += 2) {
    const x = centerX + vertices[i];
    const z = centerZ + vertices[i + 1];
    samples.push(heightAt(x, z));
    sx += x;
    sz += z;
  }
  const count = vertices.length / 2;
  samples.push(heightAt(sx / count, sz / count));
  const corrected = samples.map((value) => value - dsmOffset);
  return { ...fitHeights(corrected, height), samples };
}

/** 程序化矩形：四角 + 中心（考虑绕 Y 旋转） */
export function fitRectangle(
  record: BuildingRecord,
  heightAt: (x: number, z: number) => number,
  dsmOffset = DSM_URBAN_OFFSET_M,
): HeightFit & { samples: number[] } {
  const cos = Math.cos(record.rotation);
  const sin = Math.sin(record.rotation);
  const halfW = record.width / 2;
  const halfD = record.depth / 2;
  const corners: Array<[number, number]> = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
    [0, 0],
  ];
  const samples = corners.map(([dx, dz]) => {
    const x = record.x + dx * cos + dz * sin;
    const z = record.z - dx * sin + dz * cos;
    return heightAt(x, z) - dsmOffset;
  });
  return { ...fitHeights(samples, record.height), samples };
}

export interface OsmFootprintStats {
  buildings: number;
  vertices: number;
  triangles: number;
  /** 采样到的最大局部高差 */
  maxReliefM: number;
  /** 高差最大的 OSM 建筑，冒烟截图用它定位 */
  slopeBuildingId: number | null;
  slopeEast: number;
  slopeNorth: number;
  slopeReliefM: number;
  /** 全部 OSM 建筑里基座高于最低采样点的最大间隙（应 ≤ 0.2m） */
  maxGapM: number;
  /** 生成女儿墙的建筑数（含程序化盒体；地下 / 地标占位除外） */
  parapetBuildings: number;
  /** 女儿墙三角形数（并入近档合并几何，不新增 draw call） */
  parapetTriangles: number;
}

export interface OsmBuildingRange {
  buildingId: number;
  /** 顶点区间（按瓦片排序后同瓦片的建筑连续） */
  vertexStart: number;
  vertexCount: number;
  /** 索引区间（index 数组下标，不是三角形序号） */
  indexStart: number;
  indexCount: number;
}

export interface OsmGeometry {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  baseYs: Float32Array;
  /** 逐顶点立面材质编号（0 玻璃 / 1 石材涂料 / 2 砖混），shader 的 aFacadeType */
  facadeTypes: Float32Array;
  /** 逐顶点屋顶材质编号（0 混凝土 / 1 绿化 / 2 金属），shader 的 aRoofType */
  roofTypes: Float32Array;
  indices: Uint32Array;
  /** 每个三角形 → buildingId（拾取用） */
  triangleBuildingIds: Uint32Array;
  /** buildingId → 顶点区间（高亮时改顶点色） */
  vertexRanges: Map<number, { start: number; count: number }>;
  /** 逐栋区间（顺序 = 输入 footprint 顺序，按瓦片排序后同瓦片连续） */
  entries: OsmBuildingRange[];
  baseColors: Float32Array;
  stats: OsmFootprintStats;
}

/** sRGB 8bit 通道 → 线性空间（与 three.js 的 vertexColors 取值口径一致） */
function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearHex(hex: number): [number, number, number] {
  return [
    srgbToLinear(((hex >> 16) & 255) / 255),
    srgbToLinear(((hex >> 8) & 255) / 255),
    srgbToLinear((hex & 255) / 255),
  ];
}

/**
 * 远档顶点色 = 近档材质的线性基色 × 逐栋色调 × 立面材质乘子，
 * 保证 LOD 交叉淡入时墙面颜色不跳变（近档由 shader 乘同一套 uTypeTint）。
 */
function farWallColor(
  baseHex: number,
  tint: readonly [number, number, number],
  facadeIndex: number,
  shade: number,
): [number, number, number] {
  const base = linearHex(baseHex);
  const typeTint = FACADE_TYPES[facadeIndex].wallTint;
  return [
    base[0] * tint[0] * typeTint[0] * shade,
    base[1] * tint[1] * typeTint[1] * shade,
    base[2] * tint[2] * typeTint[2] * shade,
  ];
}

export interface OsmGeometryOptions {
  /**
   * 全部非地下建筑下标（按 500m 瓦片排序）。提供时，没有 footprint 的程序化盒体
   * 也会补一圈女儿墙（仍并入同一个近档合并几何）。
   */
  orderedIds?: readonly number[];
  /** 女儿墙尺寸生成器；不传则不生成（保持旧调用行为） */
  parapetSpec?: (record: BuildingRecord) => ParapetSpec;
  /** 不生成女儿墙的建筑（地标占位体块等） */
  excludeParapetIds?: ReadonlySet<number>;
}

/**
 * 把 OSM footprint 合并成一个 BufferGeometry 的数据：
 * 屋顶（三角化）+ 墙体（含向下裙边），每个面独立顶点以获得硬边法线。
 * 顶点色 = 逐栋色调 × 「底暗顶亮」，与 InstancedMesh 的观感一致。
 *
 * 传入 `options.parapetSpec` 时，每栋再补一圈内缩女儿墙（外立面 + 内倾压顶，
 * 4 个三角形 / 边），与墙体共用同一个合并几何 → 不新增 draw call。
 */
export function buildOsmGeometry(
  footprints: readonly FootprintRecord[],
  records: readonly BuildingRecord[],
  heightAt: (x: number, z: number) => number,
  dsmOffset = DSM_URBAN_OFFSET_M,
  options: OsmGeometryOptions = {},
): OsmGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const baseYs: number[] = [];
  const facadeTypes: number[] = [];
  const roofTypes: number[] = [];
  const indices: number[] = [];
  const triangleBuildingIds: number[] = [];
  const vertexRanges = new Map<number, { start: number; count: number }>();
  const entries: OsmBuildingRange[] = [];
  let maxReliefM = -1;
  let slopeBuildingId: number | null = null;
  let slopeEast = 0;
  let slopeNorth = 0;
  let slopeReliefM = 0;
  let maxGapM = 0;
  let triangleCount = 0;
  let parapetBuildings = 0;
  let parapetTriangles = 0;

  const footprintById = new Map(footprints.map((item) => [item.buildingId, item] as const));
  const units: { id: number; footprint: FootprintRecord | null }[] = options.orderedIds
    ? options.orderedIds.map((id) => ({ id, footprint: footprintById.get(id) ?? null }))
    : footprints.map((item) => ({ id: item.buildingId, footprint: item }));

  for (const unit of units) {
    const record = records[unit.id];
    if (!record) continue;
    const footprint = unit.footprint;

    let ring: Point2[];
    let fit: HeightFit;
    if (footprint) {
      ring = normalizeRingCw(footprint.vertices).map((point) => ({
        x: record.x + point.x,
        z: record.z + point.z,
      }));
      fit = fitFootprint(
        footprint.vertices,
        record.x,
        record.z,
        record.height,
        heightAt,
        dsmOffset,
      );
      maxGapM = Math.max(maxGapM, fit.gapM);
      if (fit.reliefM > maxReliefM) {
        maxReliefM = fit.reliefM;
        slopeBuildingId = footprint.buildingId;
        slopeEast = record.x;
        slopeNorth = -record.z;
        slopeReliefM = fit.reliefM;
      }
    } else {
      const cos = Math.cos(record.rotation);
      const sin = Math.sin(record.rotation);
      const halfW = record.width / 2;
      const halfD = record.depth / 2;
      ring = cwRing(
        [
          [-halfW, -halfD],
          [halfW, -halfD],
          [halfW, halfD],
          [-halfW, halfD],
        ].map(([dx, dz]) => ({
          x: record.x + dx * cos + dz * sin,
          z: record.z - dx * sin + dz * cos,
        })),
      );
      fit = fitRectangle(record, heightAt, dsmOffset);
    }

    const [tr, tg, tb] = buildingTint(record);
    const material = assignBuildingMaterials({
      x: record.x,
      z: record.z,
      width: record.width,
      depth: record.depth,
      height: record.height,
      materialId: record.materialId,
    });
    const vertexStart = positions.length / 3;
    const indexStart = indices.length;
    const baseY = fit.groundY;
    const wallBottom = fit.baseY;
    const topY = fit.topY;

    const shadeAt = (y: number): number => {
      const t = Math.max(0, Math.min(1, (y - fit.groundY) / Math.max(record.height, 1)));
      return 0.92 + 0.1 * t;
    };
    const pushVertex = (
      x: number,
      y: number,
      z: number,
      nx: number,
      ny: number,
      nz: number,
      parapet = false,
    ): number => {
      positions.push(x, y, z);
      normals.push(nx, ny, nz);
      // 女儿墙用略亮的混凝土色，shader 里不参与窗格 / 屋顶换色
      const shade = parapet ? 0.93 : shadeAt(y);
      colors.push(tr * shade, tg * shade, tb * shade);
      baseYs.push(baseY);
      facadeTypes.push(parapet ? PARAPET_FACADE_TYPE : material.facadeIndex);
      roofTypes.push(material.roofIndex);
      return positions.length / 3 - 1;
    };

    if (footprint) {
      // 墙体 + 向下裙边：每个环边一个四边形
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const length = Math.hypot(dx, dz);
        if (length < 1e-6) continue;
        const nx = -dz / length;
        const nz = dx / length;

        const i0 = pushVertex(a.x, wallBottom, a.z, nx, 0, nz);
        const i1 = pushVertex(b.x, wallBottom, b.z, nx, 0, nz);
        const i2 = pushVertex(a.x, topY, a.z, nx, 0, nz);
        const i3 = pushVertex(b.x, topY, b.z, nx, 0, nz);
        indices.push(i0, i1, i2, i1, i3, i2);
        triangleBuildingIds.push(unit.id, unit.id);
        triangleCount += 2;
      }

      // 屋顶：三角化（顺时针环 → +Y）
      const roofTriangles = triangulateFootprint(footprint.vertices);
      for (let i = 0; i < roofTriangles.length; i += 3) {
        const a = ring[roofTriangles[i]];
        const b = ring[roofTriangles[i + 1]];
        const c = ring[roofTriangles[i + 2]];
        const ia = pushVertex(a.x, topY, a.z, 0, 1, 0);
        const ib = pushVertex(b.x, topY, b.z, 0, 1, 0);
        const ic = pushVertex(c.x, topY, c.z, 0, 1, 0);
        indices.push(ia, ib, ic);
        triangleBuildingIds.push(unit.id);
        triangleCount += 1;
      }
    }

    // 女儿墙：外轮廓内缩 setback，墙厚 thickness；断面为「外立面 + 内倾压顶」
    const spec = options.parapetSpec?.(record);
    if (spec && !options.excludeParapetIds?.has(unit.id)) {
      const simplified = simplifyRingConvex(ring, PARAPET_SIMPLIFY_TOLERANCE_M);
      const baseRing = simplified.length >= 3 ? simplified : ring;
      const outer = insetRingOrScale(baseRing, spec.setback);
      const inner = outer ? insetRingOrScale(outer, spec.thickness) : null;
      if (outer && inner && outer.length === inner.length && ringArea(inner) > 0.5) {
        const count = outer.length;
        const height = spec.height;
        const upShare = spec.thickness / Math.hypot(height, spec.thickness);
        const outNormals: Point2[] = [];
        const slopeNormals: Point2[] = [];
        for (let i = 0; i < count; i += 1) {
          const prev = (i + count - 1) % count;
          const next = (i + 1) % count;
          const edgeOut = (a: Point2, b: Point2): Point2 => {
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const length = Math.hypot(dx, dz) || 1;
            return { x: -dz / length, z: dx / length };
          };
          const n1 = edgeOut(outer[prev], outer[i]);
          const n2 = edgeOut(outer[i], outer[next]);
          const ox = n1.x + n2.x;
          const oz = n1.z + n2.z;
          const olen = Math.hypot(ox, oz) || 1;
          outNormals.push({ x: ox / olen, z: oz / olen });
          // 压顶朝内上方：水平分量 = -外法线，竖直分量由墙厚 / 墙高决定
          const sx = -ox / olen;
          const sz = -oz / olen;
          slopeNormals.push({ x: sx, z: sz });
        }
        const outerBottom: number[] = [];
        const outerTop: number[] = [];
        const slopeTop: number[] = [];
        const innerBottom: number[] = [];
        for (let i = 0; i < count; i += 1) {
          const out = outNormals[i];
          const slope = slopeNormals[i];
          outerBottom.push(
            pushVertex(outer[i].x, topY, outer[i].z, out.x, 0, out.z, true),
          );
          outerTop.push(
            pushVertex(outer[i].x, topY + height, outer[i].z, out.x, 0, out.z, true),
          );
          slopeTop.push(
            pushVertex(
              outer[i].x,
              topY + height,
              outer[i].z,
              slope.x * Math.sqrt(1 - upShare * upShare),
              upShare,
              slope.z * Math.sqrt(1 - upShare * upShare),
              true,
            ),
          );
          innerBottom.push(
            pushVertex(
              inner[i].x,
              topY,
              inner[i].z,
              slope.x * Math.sqrt(1 - upShare * upShare),
              upShare,
              slope.z * Math.sqrt(1 - upShare * upShare),
              true,
            ),
          );
        }
        for (let i = 0; i < count; i += 1) {
          const j = (i + 1) % count;
          indices.push(
            outerBottom[i],
            outerBottom[j],
            outerTop[i],
            outerBottom[j],
            outerTop[j],
            outerTop[i],
            slopeTop[i],
            slopeTop[j],
            innerBottom[j],
            slopeTop[i],
            innerBottom[j],
            innerBottom[i],
          );
          triangleBuildingIds.push(unit.id, unit.id, unit.id, unit.id);
          triangleCount += 4;
          parapetTriangles += 4;
        }
        parapetBuildings += 1;
      }
    }

    if (positions.length / 3 > vertexStart) {
      vertexRanges.set(unit.id, {
        start: vertexStart,
        count: positions.length / 3 - vertexStart,
      });
      entries.push({
        buildingId: unit.id,
        vertexStart,
        vertexCount: positions.length / 3 - vertexStart,
        indexStart,
        indexCount: indices.length - indexStart,
      });
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    baseYs: new Float32Array(baseYs),
    facadeTypes: new Float32Array(facadeTypes),
    roofTypes: new Float32Array(roofTypes),
    indices: new Uint32Array(indices),
    triangleBuildingIds: new Uint32Array(triangleBuildingIds),
    vertexRanges,
    entries,
    baseColors: new Float32Array(colors),
    stats: {
      buildings: footprints.length,
      vertices: positions.length / 3,
      triangles: triangleCount,
      maxReliefM,
      slopeBuildingId,
      slopeEast,
      slopeNorth,
      slopeReliefM,
      maxGapM,
      parapetBuildings,
      parapetTriangles,
    },
  };
}

/* ------------------------------------------------------------------ *
 * 远档简化体块（建筑 LOD）
 * ------------------------------------------------------------------ */

export interface BuildingFarStats {
  /** 参与远档的建筑数（OSM + 程序化） */
  buildings: number;
  osmBuildings: number;
  proceduralBuildings: number;
  vertices: number;
  triangles: number;
  /** 每栋固定 10 个三角形（4 面墙 × 2 + 屋顶 2，不含底面） */
  trianglesPerBuilding: number;
}

export interface BuildingFarGeometry {
  positions: Float32Array;
  normals: Float32Array;
  /** rgba：alpha 由建筑 LOD 逐帧写入（近档遮住时远档才淡入） */
  colors: Float32Array;
  /** 逐顶点基座高程，烘焙 AO 的立面渐变按它算局部高度 */
  baseYs: Float32Array;
  indices: Uint32Array;
  triangleBuildingIds: Uint32Array;
  vertexRanges: Map<number, { start: number; count: number }>;
  /** 逐栋区间（顺序 = orderedIds，按瓦片排序后同瓦片连续） */
  entries: OsmBuildingRange[];
  baseColors: Float32Array;
  stats: BuildingFarStats;
}

/** 俯视矩形环（x/z）：面积 > 0 时反转为顺时针，保证屋顶法线 +Y */
function cwRing(corners: Point2[]): Point2[] {
  return signedArea2(corners) > 0 ? corners.slice().reverse() : corners;
}

/**
 * 远档合并几何（纯函数、确定性）：每栋一个简化体块。
 *
 * - OSM footprint：取局部顶点的 AABB 外接矩形（保留占地包围、高度不变），
 *   地面高度按 AABB 四角 + 中心重新采样，避免坡地上外扩的角悬空；
 * - 程序化建筑：保留原矩形尺寸与旋转（近档盒体去掉底面）；
 * - 每栋 4 面墙 × 2 + 屋顶 2 = 10 个三角形，不带底面（埋在地下，看不见）；
 * - 顶点色 alpha 初始 0，由 LOD 调度器按瓦片逐帧写 0→1。
 *
 * 顺序由 `orderedIds` 决定（调用方按 500m 瓦片排序），保证同瓦片的
 * 顶点 / 索引区间连续，索引块可以按瓦片整段拷贝。
 */
export function buildBuildingFarGeometry(
  records: readonly BuildingRecord[],
  footprints: ReadonlyMap<number, FootprintRecord>,
  heightAt: (x: number, z: number) => number,
  orderedIds?: readonly number[],
  dsmOffset = DSM_URBAN_OFFSET_M,
): BuildingFarGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const baseYs: number[] = [];
  const indices: number[] = [];
  const triangleBuildingIds: number[] = [];
  const vertexRanges = new Map<number, { start: number; count: number }>();
  const entries: OsmBuildingRange[] = [];
  let osmBuildings = 0;
  let proceduralBuildings = 0;

  const ids = orderedIds ?? records.map((_, index) => index);
  for (const id of ids) {
    const record = records[id];
    if (!record) continue;
    if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) continue;

    const footprint = footprints.get(id);
    let corners: Point2[];
    let fit: HeightFit;
    if (footprint) {
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < footprint.vertices.length; i += 2) {
        const x = footprint.vertices[i];
        const z = footprint.vertices[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      if (!Number.isFinite(minX) || !Number.isFinite(minZ)) continue;
      const cx = record.x + (minX + maxX) / 2;
      const cz = record.z + (minZ + maxZ) / 2;
      const halfW = Math.max(0.5, (maxX - minX) / 2);
      const halfD = Math.max(0.5, (maxZ - minZ) / 2);
      corners = cwRing([
        { x: cx - halfW, z: cz - halfD },
        { x: cx + halfW, z: cz - halfD },
        { x: cx + halfW, z: cz + halfD },
        { x: cx - halfW, z: cz + halfD },
      ]);
      // AABB 比原 footprint 大，外扩的角可能落在更低的地面上：一起采样，避免悬空
      const samples = corners.map((point) => heightAt(point.x, point.z) - dsmOffset);
      samples.push(heightAt(cx, cz) - dsmOffset);
      fit = fitHeights(samples, record.height);
      osmBuildings += 1;
    } else {
      // 程序化矩形：保留尺寸与旋转（与近档 InstancedMesh 完全同体量）
      const cos = Math.cos(record.rotation);
      const sin = Math.sin(record.rotation);
      const halfW = record.width / 2;
      const halfD = record.depth / 2;
      corners = cwRing(
        [
          [-halfW, -halfD],
          [halfW, -halfD],
          [halfW, halfD],
          [-halfW, halfD],
        ].map(([dx, dz]) => ({
          x: record.x + dx * cos + dz * sin,
          z: record.z - dx * sin + dz * cos,
        })),
      );
      fit = fitRectangle(record, heightAt, dsmOffset);
      proceduralBuildings += 1;
    }

    const [tr, tg, tb] = buildingTint(record);
    const shapeWithMaterial = {
      x: record.x,
      z: record.z,
      width: record.width,
      depth: record.depth,
      height: record.height,
      materialId: record.materialId,
    };
    const material = assignBuildingMaterials(shapeWithMaterial);
    // 近档 OSM 合并网格统一用第 0 个批次材质，程序化盒体按原型批次取色；
    // 远档顶点色必须与近档基色 × 材质乘子一致，否则 LOD 交叉淡入会跳色。
    const baseHex = footprint
      ? BUILDING_STYLES[0].color
      : BUILDING_STYLES[styleIndexFor(shapeWithMaterial)].color;
    const roofColor = linearHex(ROOF_TYPES[material.roofIndex].color);
    const vertexStart = positions.length / 3;
    const indexStart = indices.length;
    const topY = fit.topY;

    const pushVertex = (
      x: number,
      y: number,
      z: number,
      nx: number,
      ny: number,
      nz: number,
      roof = false,
    ): number => {
      positions.push(x, y, z);
      normals.push(nx, ny, nz);
      const t = Math.max(0, Math.min(1, (y - fit.groundY) / Math.max(record.height, 1)));
      const shade = 0.92 + 0.1 * t;
      if (roof) {
        colors.push(roofColor[0], roofColor[1], roofColor[2], 0);
      } else {
        const wall = farWallColor(baseHex, [tr, tg, tb], material.facadeIndex, shade);
        colors.push(wall[0], wall[1], wall[2], 0);
      }
      baseYs.push(fit.groundY);
      return positions.length / 3 - 1;
    };

    for (let i = 0; i < corners.length; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % corners.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const length = Math.hypot(dx, dz);
      if (length < 1e-6) continue;
      const nx = -dz / length;
      const nz = dx / length;
      const i0 = pushVertex(a.x, fit.baseY, a.z, nx, 0, nz);
      const i1 = pushVertex(b.x, fit.baseY, b.z, nx, 0, nz);
      const i2 = pushVertex(a.x, topY, a.z, nx, 0, nz);
      const i3 = pushVertex(b.x, topY, b.z, nx, 0, nz);
      indices.push(i0, i1, i2, i1, i3, i2);
      triangleBuildingIds.push(id, id);
    }

    const roofStart = positions.length / 3;
    for (const corner of corners) {
      pushVertex(corner.x, topY, corner.z, 0, 1, 0, true);
    }
    indices.push(roofStart, roofStart + 1, roofStart + 2);
    indices.push(roofStart, roofStart + 2, roofStart + 3);
    triangleBuildingIds.push(id, id);

    vertexRanges.set(id, {
      start: vertexStart,
      count: positions.length / 3 - vertexStart,
    });
    entries.push({
      buildingId: id,
      vertexStart,
      vertexCount: positions.length / 3 - vertexStart,
      indexStart,
      indexCount: indices.length - indexStart,
    });
  }

  const triangleCount = indices.length / 3;
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    baseYs: new Float32Array(baseYs),
    indices: new Uint32Array(indices),
    triangleBuildingIds: new Uint32Array(triangleBuildingIds),
    vertexRanges,
    entries,
    baseColors: new Float32Array(colors),
    stats: {
      buildings: osmBuildings + proceduralBuildings,
      osmBuildings,
      proceduralBuildings,
      vertices: positions.length / 3,
      triangles: triangleCount,
      trianglesPerBuilding: 10,
    },
  };
}
