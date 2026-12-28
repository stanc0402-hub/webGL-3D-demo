/**
 * 展示模式道路标线（M9）。
 *
 * 目标：近景路面不再是一片纯色。所有标线合并成 **每城 1 个网格 / 1 个 draw call**：
 * - 车道线：按道路等级确定车道数，中心双黄实线（对向分隔），同向车道白虚线（4m 划线 + 6m 间隔），线宽 0.15m；
 *   单车道支路只画中心白虚线。
 * - 斑马线：路口外侧 3m 宽带，条纹 0.45m / 间隔 0.6m（用片元着色器按横向坐标裁切，不按条纹拆三角形）。
 * - 停止线：进入路口前 0.4m 横线，只画在主干 / 次干方向。
 * - 路口范围内车道线断开，不穿过路口；地标桥（株洲大桥 / 天元大桥 / 橘子洲大桥）所在道路不生成标线。
 *
 * 虚线 / 斑马线不按几何拆段，而是给顶点写 (弧长, 模式)，在片元里 `discard`
 * 裁出 4m/6m 虚线与 0.45m/0.6m 斑马纹。这样三角形只跟道路段数相关，
 * 两城标线总量稳定落在 30k 预算内，也不需要新增任何纹理。
 *
 * 所有输入顺序、排序、四舍五入都只依赖 roads 数组本身，重复构建结果完全一致。
 */

import { roadWidthForClass } from './roadWidth';

/** 标线几何与视觉常量（单位：米） */
export const ROAD_MARKING = {
  /** 车道线 / 中心线线宽 */
  lineWidth: 0.15,
  /** 白虚线划线长度 */
  dashLength: 4,
  /** 白虚线周期（划线 + 间隔） */
  dashCycle: 10,
  /** 双黄线两条实线之间的缝隙 */
  centerGap: 0.15,
  /** 斑马线带宽（沿道路方向） */
  crosswalkDepth: 3,
  /** 斑马线条纹宽 */
  crosswalkStripe: 0.45,
  /** 斑马线条纹间隔 */
  crosswalkGap: 0.6,
  /** 停止线宽 */
  stopLineWidth: 0.4,
  /** 斑马线内缘离路口边缘的余量 */
  crosswalkInset: 0.25,
  /** 停止线与斑马线之间的余量 */
  stopLineGap: 0.15,
  /** 斑马线两侧离路缘的余量 */
  edgeInset: 0.6,
  /** 无斑马线的普通路口，车道线断开余量 */
  plainIntersectionMargin: 0.4,
  /** 道路带剔除地形的基准半宽（与 roadRibbon 的 baseHalf 一致） */
  baseHalfWidth: 13,
  /** 展示道路核心面相对地形的高差（与 roadRibbon 核心 pass 的 yOffset 一致） */
  surfaceOffset: 2.1,
  /** 标线相对道路核心面的贴地偏移（要求 ≥0.06） */
  lift: 0.1,
} as const;

/** 展示道路带宽（与 createScene 的道路带 pass 宽度一致） */
export const DISPLAY_ROAD_BASE_WIDTH = 26;
export const DISPLAY_ROAD_CORE_WIDTH = 14.6;

/** 地标精模桥：桥面范围内不生成标线，避免与桥面精模冲突 */
export const LANDMARK_BRIDGE_NAMES = ['株洲大桥', '天元大桥', '橘子洲大桥'] as const;

/** 标线随相机距离淡出：≤1000m 全显，≥1500m 完全隐藏 */
export const MARKING_FADE = {
  fullMeters: 1000,
  hiddenMeters: 1500,
} as const;

export interface MarkingRoad {
  name: string | null;
  class: string;
  /** ENU 折线：x 东、y 北，扁平数组 */
  path: number[];
}

export interface RoadMarkingMetrics {
  /** 展示模式实际画出的路面宽（米），车道线按它排布 */
  width: number;
  /** 地形横向采样半宽（米），与 roadRibbon 的 sampleHalf 一致 */
  sampleHalf: number;
}

/** 道路等级 → 展示模式路面宽与地形采样半宽 */
export function markingMetricsForClass(roadClass: string): RoadMarkingMetrics {
  const real = roadWidthForClass(roadClass);
  return {
    width: DISPLAY_ROAD_CORE_WIDTH * Math.min(1, real / DISPLAY_ROAD_BASE_WIDTH),
    sampleHalf: Math.min(real / 2, ROAD_MARKING.baseHalfWidth),
  };
}

/**
 * 车道数（双向合计）。
 * 主干 4（motorway / trunk 6）、次干 4、支路 2；不可画标线的等级返回 0。
 */
export function laneCountForClass(roadClass: string): number {
  switch (roadClass) {
    case 'motorway':
    case 'trunk':
      return 6;
    case 'primary':
    case 'secondary':
      return 4;
    case 'tertiary':
    case 'residential':
    case 'living_street':
    case 'unclassified':
    case 'road':
      return 2;
    default:
      // 匝道 / 人行道 / 自行车道 / 台阶 / 服务道等不画标线
      return 0;
  }
}

/** 主干 / 次干：有信号含义，可画停止线 */
export function isSignalRoadClass(roadClass: string): boolean {
  return (
    roadClass === 'motorway' ||
    roadClass === 'trunk' ||
    roadClass === 'primary' ||
    roadClass === 'secondary'
  );
}

export function isExcludedBridgeRoad(name: string | null): boolean {
  if (!name) return false;
  return LANDMARK_BRIDGE_NAMES.some((bridge) => name.includes(bridge));
}

/** 标线淡出系数：1 = 全显，0 = 隐藏 */
export function markingFadeForDistance(distance: number): number {
  if (!Number.isFinite(distance)) return 0;
  if (distance <= MARKING_FADE.fullMeters) return 1;
  if (distance >= MARKING_FADE.hiddenMeters) return 0;
  const t =
    (distance - MARKING_FADE.fullMeters) /
    (MARKING_FADE.hiddenMeters - MARKING_FADE.fullMeters);
  return 1 - t * t * (3 - 2 * t);
}

/**
 * 片元裁切 GLSL：模式 1 = 白虚线（4m + 6m），模式 2 = 斑马线（0.45m + 0.6m），
 * 其余模式（0）为实线，不裁切。
 */
export function markingPatternGlsl(): string {
  const cycle = ROAD_MARKING.dashCycle;
  const on = ROAD_MARKING.dashLength;
  const stripeCycle = ROAD_MARKING.crosswalkStripe + ROAD_MARKING.crosswalkGap;
  const stripeRatio = ROAD_MARKING.crosswalkStripe / stripeCycle;
  return [
    'float markingPhase = vMarking.x;',
    'if ( vMarking.y > 1.5 ) {',
    `  if ( fract( markingPhase / ${stripeCycle.toFixed(4)} ) > ${stripeRatio.toFixed(6)} ) discard;`,
    '} else if ( vMarking.y > 0.5 ) {',
    `  if ( fract( markingPhase / ${cycle.toFixed(4)} ) > ${(on / cycle).toFixed(6)} ) discard;`,
    '}',
  ].join('\n');
}

export interface RoadMarkingStats {
  /** 实际生成标线的道路数 */
  roads: number;
  /** 去重后的路网交点数 */
  intersections: number;
  /** 斑马线条数（每条路口外侧一条） */
  crosswalks: number;
  /** 停止线条数 */
  stopLines: number;
  /** 车道线条带数（双黄 / 白虚线 / 支路中心虚线） */
  laneLines: number;
  vertices: number;
  triangles: number;
}

export interface RoadMarkingGeometry {
  positions: Float32Array;
  colors: Float32Array;
  /** 每顶点 (沿线条带的弧长 / 横向坐标, 模式 0/1/2) */
  markings: Float32Array;
  indices: Uint32Array;
  triangles: number;
  stats: RoadMarkingStats;
}

export interface RoadMarkingOptions {
  /** 道路等级 → 展示路面宽与地形采样半宽 */
  metricsForClass?: (roadClass: string) => RoadMarkingMetrics;
  /** 地形高程采样（ENU：东 / 北） */
  heightAt: (east: number, north: number) => number;
  /** 配色（线性空间 RGB 0..1） */
  white?: readonly [number, number, number];
  yellow?: readonly [number, number, number];
  /** 与路面的贴地偏移（米），缺省 ROAD_MARKING.lift */
  lift?: number;
}

interface PathSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  dx: number;
  dz: number;
  length: number;
  nx: number;
  nz: number;
  s0: number;
  center0: number;
  slope0: number;
  center1: number;
  slope1: number;
}

interface Crossing {
  /** 本道路在路口范围内的弧长区间（双幅 / 多路段路口会展开成一段） */
  sMin: number;
  sMax: number;
  /** 沿本道路从交点中心到相交道路铺装边缘的距离（斜交时按 1/sinθ 放大） */
  clearance: number;
  signal: boolean;
  hasCrosswalk: boolean;
}

interface RoadBuild {
  road: MarkingRoad;
  class: string;
  lanes: number;
  width: number;
  half: number;
  sampleHalf: number;
  segments: PathSegment[];
  length: number;
  crossings: Crossing[];
}

const WHITE_DEFAULT: readonly [number, number, number] = [0.93, 0.9, 0.82];
const YELLOW_DEFAULT: readonly [number, number, number] = [0.86, 0.62, 0.16];

/** 与线段求交（ENU 平面），返回两条线段上的参数 */
function intersectSegments(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): { t: number; u: number; x: number; z: number; angleSin: number } | null {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const denom = rx * sz - rz * sx;
  const lenR = Math.hypot(rx, rz);
  const lenS = Math.hypot(sx, sz);
  if (lenR < 1e-6 || lenS < 1e-6) return null;
  const angleSin = Math.abs(denom) / (lenR * lenS);
  // 近平行的重叠道路不当作路口，避免重复断线 / 斑马线
  if (angleSin < 0.12) return null;
  const qx = cx - ax;
  const qz = cz - az;
  if (Math.abs(denom) < 1e-9) return null;
  const t = (qx * sz - qz * sx) / denom;
  const u = (qx * rz - qz * rx) / denom;
  const eps = 1e-6;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  return {
    t,
    u,
    x: ax + rx * t,
    z: az + rz * t,
    angleSin,
  };
}

function buildRoad(
  road: MarkingRoad,
  metricsForClass: (roadClass: string) => RoadMarkingMetrics,
  heightAt: (east: number, north: number) => number,
): RoadBuild | null {
  const lanes = laneCountForClass(road.class);
  if (lanes === 0) return null;
  if (road.path.length < 4) return null;
  const metrics = metricsForClass(road.class);
  if (!(metrics.width > 0)) return null;
  const sampleHalf = Math.max(0.5, metrics.sampleHalf);
  const segments: PathSegment[] = [];
  let s = 0;
  for (let i = 0; i + 3 < road.path.length; i += 2) {
    const ax = road.path[i];
    const az = road.path[i + 1];
    const bx = road.path[i + 2];
    const bz = road.path[i + 3];
    const dx = bx - ax;
    const dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length < 1e-3) continue;
    const nx = -dz / length;
    const nz = dx / length;
    const hL0 = heightAt(ax + nx * sampleHalf, az + nz * sampleHalf);
    const hR0 = heightAt(ax - nx * sampleHalf, az - nz * sampleHalf);
    const hL1 = heightAt(bx + nx * sampleHalf, bz + nz * sampleHalf);
    const hR1 = heightAt(bx - nx * sampleHalf, bz - nz * sampleHalf);
    segments.push({
      ax,
      az,
      bx,
      bz,
      dx,
      dz,
      length,
      nx,
      nz,
      s0: s,
      center0: (hL0 + hR0) / 2,
      slope0: (hL0 - hR0) / 2,
      center1: (hL1 + hR1) / 2,
      slope1: (hL1 - hR1) / 2,
    });
    s += length;
  }
  if (segments.length === 0 || s < 1) return null;
  return {
    road,
    class: road.class,
    lanes,
    width: metrics.width,
    half: metrics.width / 2,
    sampleHalf,
    segments,
    length: s,
    crossings: [],
  };
}

/**
 * 空间网格：只对相邻格子里的线段做求交，两城 5k 段也在毫秒级。
 * 交点先按 18m 半径聚类成「一个路口」，再逐路生成断线区间与斑马线，
 * 多路交汇 / 双幅道路不会重复堆出 10 多条互相穿插的斑马线。
 */
function findCrossings(roads: RoadBuild[]): number {
  const CELL = 64;
  const buckets = new Map<string, number[]>();
  const segmentRoad: number[] = [];
  const segmentIndex: number[] = [];

  roads.forEach((road, roadIndex) => {
    road.segments.forEach((segment, index) => {
      const id = segmentRoad.length;
      segmentRoad.push(roadIndex);
      segmentIndex.push(index);
      const minX = Math.min(segment.ax, segment.bx);
      const maxX = Math.max(segment.ax, segment.bx);
      const minZ = Math.min(segment.az, segment.bz);
      const maxZ = Math.max(segment.az, segment.bz);
      const c0x = Math.floor(minX / CELL);
      const c1x = Math.floor(maxX / CELL);
      const c0z = Math.floor(minZ / CELL);
      const c1z = Math.floor(maxZ / CELL);
      for (let cx = c0x; cx <= c1x; cx += 1) {
        for (let cz = c0z; cz <= c1z; cz += 1) {
          const key = `${cx},${cz}`;
          const bucket = buckets.get(key);
          if (bucket) bucket.push(id);
          else buckets.set(key, [id]);
        }
      }
    });
  });

  interface RawHit {
    roadA: number;
    roadB: number;
    sA: number;
    sB: number;
    x: number;
    z: number;
    angleSin: number;
  }

  const hits: RawHit[] = [];
  /** 同一条路 / 已处理过的道路对只保留一个交点 */
  const seenPairs = new Map<string, { x: number; z: number }[]>();

  const consider = (idA: number, idB: number): void => {
    if (idA >= idB) return;
    const roadAIndex = segmentRoad[idA];
    const roadBIndex = segmentRoad[idB];
    if (roadAIndex === roadBIndex) return;
    const roadA = roads[roadAIndex];
    const roadB = roads[roadBIndex];
    // 同名道路通常是同一条街被切成多段，共端点不算路口
    if (roadA.road.name && roadA.road.name === roadB.road.name) return;
    const segA = roadA.segments[segmentIndex[idA]];
    const segB = roadB.segments[segmentIndex[idB]];
    const hit = intersectSegments(
      segA.ax,
      segA.az,
      segA.bx,
      segA.bz,
      segB.ax,
      segB.az,
      segB.bx,
      segB.bz,
    );
    if (!hit) return;
    const pairKey = `${roadAIndex}:${roadBIndex}`;
    const points = seenPairs.get(pairKey) ?? [];
    if (points.some((point) => Math.hypot(point.x - hit.x, point.z - hit.z) < 2.5)) return;
    points.push({ x: hit.x, z: hit.z });
    seenPairs.set(pairKey, points);
    hits.push({
      roadA: roadAIndex,
      roadB: roadBIndex,
      sA: segA.s0 + segA.length * hit.t,
      sB: segB.s0 + segB.length * hit.u,
      x: hit.x,
      z: hit.z,
      angleSin: hit.angleSin,
    });
  };

  const checked = new Set<string>();
  for (const [, bucket] of buckets) {
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        const idA = Math.min(bucket[i], bucket[j]);
        const idB = Math.max(bucket[i], bucket[j]);
        const key = `${idA}:${idB}`;
        if (checked.has(key)) continue;
        checked.add(key);
        consider(idA, idB);
      }
    }
  }

  // 交点聚类：并查集 + 40m 网格，避免 O(n²)。
  // 32m 半径把双幅道路 / 同一路口拆成多条路段的交点并成一个。
  const CLUSTER = 32;
  const CLUSTER_CELL = 40;
  const parent = hits.map((_, index) => index);
  const findRoot = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== index) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const hitGrid = new Map<string, number[]>();
  hits.forEach((hit, index) => {
    const cx = Math.floor(hit.x / CLUSTER_CELL);
    const cz = Math.floor(hit.z / CLUSTER_CELL);
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oz = -1; oz <= 1; oz += 1) {
        const key = `${cx + ox},${cz + oz}`;
        const list = hitGrid.get(key);
        if (list) {
          for (const other of list) {
            if (Math.hypot(hits[other].x - hit.x, hits[other].z - hit.z) <= CLUSTER) {
              union(index, other);
            }
          }
        }
      }
    }
    const own = `${cx},${cz}`;
    const list = hitGrid.get(own);
    if (list) list.push(index);
    else hitGrid.set(own, [index]);
  });

  const groups = new Map<number, RawHit[]>();
  hits.forEach((hit, index) => {
    const root = findRoot(index);
    const group = groups.get(root);
    if (group) group.push(hit);
    else groups.set(root, [hit]);
  });

  interface InvolvedRoad {
    roadIndex: number;
    sMin: number;
    sMax: number;
    clearance: number;
    signal: boolean;
  }

  for (const group of groups.values()) {
    let maxAngle = 0;
    let anySignal = false;
    for (const hit of group) {
      maxAngle = Math.max(maxAngle, hit.angleSin);
      anySignal =
        anySignal ||
        isSignalRoadClass(roads[hit.roadA].class) ||
        isSignalRoadClass(roads[hit.roadB].class);
    }

    // 按道路条目统计路口沿本道路展开的弧长区间；双幅道路各自保留自己的横断面
    const involved = new Map<number, InvolvedRoad>();
    const register = (roadIndex: number, s: number, clearance: number): void => {
      const road = roads[roadIndex];
      const current = involved.get(roadIndex);
      if (current) {
        current.sMin = Math.min(current.sMin, s);
        current.sMax = Math.max(current.sMax, s);
        current.clearance = Math.max(current.clearance, clearance);
        return;
      }
      involved.set(roadIndex, {
        roadIndex,
        sMin: s,
        sMax: s,
        clearance,
        signal: isSignalRoadClass(road.class),
      });
    };
    for (const hit of group) {
      const sin = Math.max(0.3, hit.angleSin);
      register(hit.roadA, hit.sA, roads[hit.roadB].half / sin);
      register(hit.roadB, hit.sB, roads[hit.roadA].half / sin);
    }
    if (involved.size < 2) continue;
    const entries = Array.from(involved.values());
    const hasCrosswalk = maxAngle >= 0.5 && anySignal;
    for (const entry of entries) {
      roads[entry.roadIndex].crossings.push({
        sMin: entry.sMin,
        sMax: entry.sMax,
        clearance: entry.clearance,
        signal: entry.signal,
        hasCrosswalk,
      });
    }
  }

  for (const road of roads) {
    road.crossings.sort((a, b) => a.sMin - b.sMin || a.sMax - b.sMax || a.clearance - b.clearance);
  }
  return groups.size;
}

/** 合并后的断线区间（已排序、无重叠） */
function mergeIntervals(
  intervals: readonly { from: number; to: number }[],
  length: number,
): { from: number; to: number }[] {
  const sorted = intervals
    .map((item) => ({
      from: Math.max(0, Math.min(length, item.from)),
      to: Math.max(0, Math.min(length, item.to)),
    }))
    .filter((item) => item.to > item.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: { from: number; to: number }[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.from <= last.to + 1e-6) {
      last.to = Math.max(last.to, interval.to);
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

function subtractIntervals(
  length: number,
  blocked: readonly { from: number; to: number }[],
): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  let cursor = 0;
  for (const interval of blocked) {
    if (interval.from > cursor + 1e-6) spans.push({ from: cursor, to: interval.from });
    cursor = Math.max(cursor, interval.to);
  }
  if (cursor < length - 1e-6) spans.push({ from: cursor, to: length });
  return spans;
}

function segmentAt(road: RoadBuild, s: number): { segment: PathSegment; t: number } {
  const clamped = Math.max(0, Math.min(road.length, s));
  let lo = 0;
  let hi = road.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (road.segments[mid].s0 <= clamped) lo = mid;
    else hi = mid - 1;
  }
  const segment = road.segments[lo];
  const t = Math.max(0, Math.min(1, (clamped - segment.s0) / segment.length));
  return { segment, t };
}

export function buildRoadMarkingGeometry(
  roads: readonly MarkingRoad[],
  options: RoadMarkingOptions,
): RoadMarkingGeometry {
  const metricsForClass =
    options.metricsForClass ?? ((roadClass: string) => markingMetricsForClass(roadClass));
  const heightAt = options.heightAt;
  const white = options.white ?? WHITE_DEFAULT;
  const yellow = options.yellow ?? YELLOW_DEFAULT;
  const lift = options.lift !== undefined && options.lift >= 0 ? options.lift : ROAD_MARKING.lift;
  const surfaceOffset = ROAD_MARKING.surfaceOffset + lift;

  const builds: RoadBuild[] = [];
  for (const road of roads) {
    if (isExcludedBridgeRoad(road.name)) continue;
    const build = buildRoad(road, metricsForClass, heightAt);
    if (build) builds.push(build);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const markings: number[] = [];
  const indices: number[] = [];
  let crosswalkCount = 0;
  let stopLineCount = 0;
  let laneLineCount = 0;

  const pushVertex = (
    east: number,
    north: number,
    y: number,
    color: readonly [number, number, number],
    u: number,
    mode: number,
  ): number => {
    const index = positions.length / 3;
    positions.push(east, y, -north);
    colors.push(color[0], color[1], color[2]);
    markings.push(u, mode);
    return index;
  };

  const pushQuad = (
    a0: { east: number; north: number; y: number; u: number },
    a1: { east: number; north: number; y: number; u: number },
    b0: { east: number; north: number; y: number; u: number },
    b1: { east: number; north: number; y: number; u: number },
    color: readonly [number, number, number],
    mode: number,
  ): void => {
    const i0 = pushVertex(a0.east, a0.north, a0.y, color, a0.u, mode);
    const i1 = pushVertex(a1.east, a1.north, a1.y, color, a1.u, mode);
    const i2 = pushVertex(b0.east, b0.north, b0.y, color, b0.u, mode);
    const i3 = pushVertex(b1.east, b1.north, b1.y, color, b1.u, mode);
    indices.push(i0, i2, i1, i2, i3, i1);
  };

  /** 路段内 (s, 横向偏移) 的三维点；高程与 roadRibbon 的横断面模型一致 */
  const surfaceAt = (
    segment: PathSegment,
    t: number,
    lateral: number,
    baseHalf: number,
  ): { east: number; north: number; y: number } => {
    const east = segment.ax + segment.dx * t + segment.nx * lateral;
    const north = segment.az + segment.dz * t + segment.nz * lateral;
    const center = segment.center0 + (segment.center1 - segment.center0) * t;
    const slope = segment.slope0 + (segment.slope1 - segment.slope0) * t;
    return {
      east,
      north,
      y: center + slope * (lateral / baseHalf) + surfaceOffset,
    };
  };

  /** 沿线生成一条等宽条带（实线 / 虚线共用；虚线由片元裁切） */
  const pushStrip = (
    road: RoadBuild,
    span: { from: number; to: number },
    lateral: number,
    width: number,
    color: readonly [number, number, number],
    mode: number,
  ): void => {
    const lo = lateral - width / 2;
    const hi = lateral + width / 2;
    const baseHalf = ROAD_MARKING.baseHalfWidth;
    for (const segment of road.segments) {
      const from = Math.max(span.from, segment.s0);
      const to = Math.min(span.to, segment.s0 + segment.length);
      if (to - from < 1e-4) continue;
      const t0 = (from - segment.s0) / segment.length;
      const t1 = (to - segment.s0) / segment.length;
      const p0lo = surfaceAt(segment, t0, lo, baseHalf);
      const p0hi = surfaceAt(segment, t0, hi, baseHalf);
      const p1lo = surfaceAt(segment, t1, lo, baseHalf);
      const p1hi = surfaceAt(segment, t1, hi, baseHalf);
      pushQuad(
        { ...p0lo, u: from },
        { ...p0hi, u: from },
        { ...p1lo, u: to },
        { ...p1hi, u: to },
        color,
        mode,
      );
    }
  };

  /** 沿 s 区间生成一条横向带（斑马线 / 停止线） */
  const pushBand = (
    road: RoadBuild,
    from: number,
    to: number,
    lateralFrom: number,
    lateralTo: number,
    color: readonly [number, number, number],
    mode: number,
    striped: boolean,
  ): void => {
    if (to - from < 1e-4 || lateralTo - lateralFrom < 1e-4) return;
    const baseHalf = ROAD_MARKING.baseHalfWidth;
    const a = segmentAt(road, from);
    const b = segmentAt(road, to);
    const pa0 = surfaceAt(a.segment, a.t, lateralFrom, baseHalf);
    const pa1 = surfaceAt(a.segment, a.t, lateralTo, baseHalf);
    const pb0 = surfaceAt(b.segment, b.t, lateralFrom, baseHalf);
    const pb1 = surfaceAt(b.segment, b.t, lateralTo, baseHalf);
    const bandWidth = lateralTo - lateralFrom;
    pushQuad(
      { ...pa0, u: 0 },
      { ...pa1, u: striped ? bandWidth : 0 },
      { ...pb0, u: 0 },
      { ...pb1, u: striped ? bandWidth : 0 },
      color,
      mode,
    );
  };

  const intersectionCount = findCrossings(builds);

  for (const road of builds) {
    // 每条路的断线区间：斑马线 + 停止线 + 路口余量
    const blocked = mergeIntervals(
      road.crossings.map((crossing) => {
        const tail = crossing.hasCrosswalk
          ? ROAD_MARKING.crosswalkInset +
            ROAD_MARKING.crosswalkDepth +
            ROAD_MARKING.stopLineGap +
            ROAD_MARKING.stopLineWidth +
            0.2
          : ROAD_MARKING.plainIntersectionMargin;
        return {
          from: crossing.sMin - crossing.clearance - tail,
          to: crossing.sMax + crossing.clearance + tail,
        };
      }),
      road.length,
    );
    const spans = subtractIntervals(road.length, blocked);

    // 车道线：4/6 车道 → 中心双黄 + 同向白虚线；2 车道 → 中心白虚线
    const laneLines: { offset: number; color: readonly [number, number, number]; mode: number }[] = [];
    if (road.lanes <= 2) {
      laneLines.push({ offset: 0, color: white, mode: 1 });
    } else {
      const lineGapCenter = ROAD_MARKING.lineWidth / 2 + ROAD_MARKING.centerGap / 2;
      laneLines.push({ offset: -lineGapCenter, color: yellow, mode: 0 });
      laneLines.push({ offset: lineGapCenter, color: yellow, mode: 0 });
      const laneWidth = road.width / road.lanes;
      const halfLanes = road.lanes / 2;
      for (let lane = 1; lane < halfLanes; lane += 1) {
        laneLines.push({ offset: -lane * laneWidth, color: white, mode: 1 });
        laneLines.push({ offset: lane * laneWidth, color: white, mode: 1 });
      }
    }
    laneLineCount += laneLines.length;
    for (const span of spans) {
      for (const line of laneLines) {
        pushStrip(road, span, line.offset, ROAD_MARKING.lineWidth, line.color, line.mode);
      }
    }

    // 斑马线与停止线只画在路口外侧
    for (const crossing of road.crossings) {
      if (!crossing.hasCrosswalk) continue;
      const bandHalf = Math.max(1, road.half - ROAD_MARKING.edgeInset);
      const inner = crossing.clearance + ROAD_MARKING.crosswalkInset;
      const depth = ROAD_MARKING.crosswalkDepth;
      // 负向（s 更小）外侧
      if (crossing.sMin - inner - depth >= 0) {
        pushBand(
          road,
          crossing.sMin - inner - depth,
          crossing.sMin - inner,
          -bandHalf,
          bandHalf,
          white,
          2,
          true,
        );
        crosswalkCount += 1;
        if (crossing.signal) {
          const stopOuter = crossing.sMin - inner - depth;
          const stopFrom = stopOuter - ROAD_MARKING.stopLineGap - ROAD_MARKING.stopLineWidth;
          if (stopFrom >= 0) {
            pushBand(
              road,
              stopFrom,
              stopOuter - ROAD_MARKING.stopLineGap,
              -bandHalf,
              0,
              white,
              0,
              false,
            );
            stopLineCount += 1;
          }
        }
      }
      // 正向（s 更大）外侧
      if (crossing.sMax + inner + depth <= road.length) {
        pushBand(
          road,
          crossing.sMax + inner,
          crossing.sMax + inner + depth,
          -bandHalf,
          bandHalf,
          white,
          2,
          true,
        );
        crosswalkCount += 1;
        if (crossing.signal) {
          const stopInner = crossing.sMax + inner + depth;
          const stopTo = stopInner + ROAD_MARKING.stopLineGap + ROAD_MARKING.stopLineWidth;
          if (stopTo <= road.length) {
            pushBand(
              road,
              stopInner + ROAD_MARKING.stopLineGap,
              stopTo,
              0,
              bandHalf,
              white,
              0,
              false,
            );
            stopLineCount += 1;
          }
        }
      }
    }
  }

  const triangles = indices.length / 3;
  return {
    positions: new Float32Array(positions),
    colors: new Float32Array(colors),
    markings: new Float32Array(markings),
    indices: new Uint32Array(indices),
    triangles,
    stats: {
      roads: builds.length,
      intersections: intersectionCount,
      crosswalks: crosswalkCount,
      stopLines: stopLineCount,
      laneLines: laneLineCount,
      vertices: positions.length / 3,
      triangles,
    },
  };
}

/** 空统计，便于 HUD / 切城复位 */
export const EMPTY_ROAD_MARKING_STATS: RoadMarkingStats = {
  roads: 0,
  intersections: 0,
  crosswalks: 0,
  stopLines: 0,
  laneLines: 0,
  vertices: 0,
  triangles: 0,
};
