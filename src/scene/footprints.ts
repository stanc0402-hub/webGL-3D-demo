import { BUILDING_FLAGS, type BuildingRecord, type FootprintRecord } from '../assets/schema';
import { assignBuildingMaterials, buildingTint, styleIndexFor } from './buildingStyles';
import { BUILDING_STYLES, FACADE_TYPES, ROOF_TYPES } from './palette';

/**
 * OSM 真实 footprint → 合并立面几何 + 地形贴合（纯函数，便于单测）。
 *
 * 坐标系：场景 x=东、y=高程、z=南；footprints.bin 里存的是相对记录中心的局部 (x,z)。
 * 环已由构建脚本归一化为「俯视顺时针（x/z 面积 < 0）」，因此 x/z 平面里
 * 三角形 (a,b,c) 的法线朝 +Y，可直接做屋顶；墙体沿边的外法线为 (-dz, 0, dx)。
 */

/** Copernicus GLO-30 是 DSM：建成区屋顶/树冠会把地面抬高，按 3m 经验值折回 */
export const DSM_URBAN_OFFSET_M = 3;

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

/**
 * 把 OSM footprint 合并成一个 BufferGeometry 的数据：
 * 屋顶（三角化）+ 墙体（含向下裙边），每个面独立顶点以获得硬边法线。
 * 顶点色 = 逐栋色调 × 「底暗顶亮」，与 InstancedMesh 的观感一致。
 */
export function buildOsmGeometry(
  footprints: readonly FootprintRecord[],
  records: readonly BuildingRecord[],
  heightAt: (x: number, z: number) => number,
  dsmOffset = DSM_URBAN_OFFSET_M,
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

  for (const footprint of footprints) {
    const record = records[footprint.buildingId];
    if (!record) continue;
    const ring = normalizeRingCw(footprint.vertices);
    const fit = fitFootprint(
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
    ): number => {
      positions.push(x, y, z);
      normals.push(nx, ny, nz);
      const shade = shadeAt(y);
      colors.push(tr * shade, tg * shade, tb * shade);
      baseYs.push(baseY);
      facadeTypes.push(material.facadeIndex);
      roofTypes.push(material.roofIndex);
      return positions.length / 3 - 1;
    };

    // 墙体 + 向下裙边：每个环边一个四边形
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const ax = record.x + a.x;
      const az = record.z + a.z;
      const bx = record.x + b.x;
      const bz = record.z + b.z;
      const dx = bx - ax;
      const dz = bz - az;
      const length = Math.hypot(dx, dz);
      if (length < 1e-6) continue;
      const nx = -dz / length;
      const nz = dx / length;

      const i0 = pushVertex(ax, wallBottom, az, nx, 0, nz);
      const i1 = pushVertex(bx, wallBottom, bz, nx, 0, nz);
      const i2 = pushVertex(ax, topY, az, nx, 0, nz);
      const i3 = pushVertex(bx, topY, bz, nx, 0, nz);
      indices.push(i0, i1, i2, i1, i3, i2);
      triangleBuildingIds.push(footprint.buildingId, footprint.buildingId);
      triangleCount += 2;
    }

    // 屋顶：三角化（顺时针环 → +Y）
    const roofTriangles = triangulateFootprint(footprint.vertices);
    for (let i = 0; i < roofTriangles.length; i += 3) {
      const a = ring[roofTriangles[i]];
      const b = ring[roofTriangles[i + 1]];
      const c = ring[roofTriangles[i + 2]];
      const ia = pushVertex(record.x + a.x, topY, record.z + a.z, 0, 1, 0);
      const ib = pushVertex(record.x + b.x, topY, record.z + b.z, 0, 1, 0);
      const ic = pushVertex(record.x + c.x, topY, record.z + c.z, 0, 1, 0);
      indices.push(ia, ib, ic);
      triangleBuildingIds.push(footprint.buildingId);
      triangleCount += 1;
    }

    vertexRanges.set(footprint.buildingId, {
      start: vertexStart,
      count: positions.length / 3 - vertexStart,
    });
    entries.push({
      buildingId: footprint.buildingId,
      vertexStart,
      vertexCount: positions.length / 3 - vertexStart,
      indexStart,
      indexCount: indices.length - indexStart,
    });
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
