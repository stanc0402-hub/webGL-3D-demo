/**
 * 公园景观布局（纯逻辑，不依赖 three）。
 *
 * 输入 parks.json 的公园面（按道路走廊裁剪后的多面）、roads.json、water.json
 * 与建筑记录，输出确定性的「主草坪 / 斑块 / 园路 / 入口广场 / 乔木」布局。
 * 所有随机数来自固定种子（城市 + 公园下标 + 名称），重复构建结果一致。
 *
 * 坐标系与资产一致：东 = +x，北 = +y（扁平数组 [east, north, ...]）。
 */

export interface ParkPoint {
  east: number;
  north: number;
}

export interface BuildingObstacle {
  east: number;
  north: number;
  width: number;
  depth: number;
  /** 绕 Y 轴偏航角（弧度） */
  rotation: number;
}

export interface RoadObstacle {
  /** 扁平折线 [east, north, ...] */
  path: readonly number[];
  /** 路面总宽（米） */
  width: number;
  roadClass: string;
}

export interface WaterPolygon {
  /** 扁平闭合环 [east, north, ...]（首尾可重复） */
  ring: readonly number[];
  name?: string | null;
  type?: string | null;
}

export interface ParkInput {
  name: string | null;
  /** 主环（兼容旧格式） */
  ring: readonly number[];
  /** 裁剪后的全部面；缺省时回退到 ring */
  rings?: readonly (readonly number[])[];
}

export type TreeSpecies = 0 | 1 | 2;

export interface ParkTreePlan {
  east: number;
  north: number;
  /** 0 阔叶 / 1 针叶 / 2 柱状 */
  species: TreeSpecies;
  /** 高度倍率 0.82–1.22 */
  height: number;
  /** 冠幅倍率 0.78–1.24 */
  crown: number;
  /** 绕 Y 轴朝向（弧度） */
  rotation: number;
  /** 明度倍率 0.86–1.1 */
  tint: number;
  /** 所在面下标 */
  fragment: number;
}

export interface ParkPathPlan {
  points: ParkPoint[];
  /** 园路外缘总宽（米，3–5） */
  width: number;
  kind: 'loop' | 'branch';
}

export interface ParkPlazaPlan {
  center: ParkPoint;
  radius: number;
  /** 12 边铺装轮廓（顶点在圆周上，带轻微不规则） */
  points: ParkPoint[];
}

export interface ParkFragmentPlan {
  ring: ParkPoint[];
  /** 内缩后的主草坪轮廓（空数组 = 该面太小，只保留底色） */
  lawn: ParkPoint[];
  /** 深浅斑块（每块一个环） */
  patches: ParkPoint[][];
  treeCount: number;
}

export interface ParkEntrancePlan {
  boundary: ParkPoint;
  road: ParkPoint;
  roadDistance: number;
  roadClass: string;
  pathWidth: number;
}

export interface ParkPlan {
  index: number;
  name: string;
  /** 32 位种子（十六进制字符串，便于报告 / 复现） */
  seed: string;
  fragments: ParkFragmentPlan[];
  paths: ParkPathPlan[];
  plazas: ParkPlazaPlan[];
  entrances: ParkEntrancePlan[];
  trees: ParkTreePlan[];
  /** 主环内缩距离（米），主环路沿该轮廓生成 */
  loopInset: number;
}

export interface WaterRevetmentPlan {
  name: string | null;
  type: string | null;
  /** 水面原始岸线（内缘） */
  inner: ParkPoint[];
  /** 向陆地偏移后的外缘 */
  outer: ParkPoint[];
  width: number;
}

export interface ParkLayout {
  cityId: string;
  parks: ParkPlan[];
  revetments: WaterRevetmentPlan[];
  treeCount: number;
  pathCount: number;
  plazaCount: number;
  patchCount: number;
  /** 布局签名：树坐标 + 物种 + 尺寸的 FNV-1a 哈希 */
  signature: string;
}

export interface ParkLayoutOptions {
  cityId: string;
  buildings?: readonly BuildingObstacle[];
  roads?: readonly RoadObstacle[];
  water?: readonly WaterPolygon[];
  /** 每园最少 / 最多乔木（默认 40 / 150） */
  minTrees?: number;
  maxTrees?: number;
  /** 驳岸外扩宽度（米，默认 4） */
  revetmentWidth?: number;
  /** 4km 地形半宽，超出范围的水面不生成驳岸（默认 2000） */
  halfExtent?: number;
}

const TREE_MIN_DISTANCE = 2.8;
const TREE_BOUNDARY_INSET = 6.5;
const TREE_PATH_CLEARANCE = 1.4;
const TREE_BUILDING_MARGIN = 2.2;
const TREE_WATER_CLEARANCE = 2.0;
const LOOP_MIN_INSET = 8;
const LOOP_MAX_INSET = 30;
/** 入口支路只连接 50m 内的外部道路；更远的公园退回无接口支路 */
const ROAD_INTERFACE_MAX_M = 50;

/* ----------------------------- 基础几何 ----------------------------- */

export function hashString(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** mulberry32：固定种子、32 位状态、跨平台一致 */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function flatToPoints(flat: readonly number[]): ParkPoint[] {
  const points: ParkPoint[] = [];
  for (let index = 0; index + 1 < flat.length; index += 2) {
    points.push({ east: flat[index], north: flat[index + 1] });
  }
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (Math.hypot(first.east - last.east, first.north - last.north) < 1e-6) points.pop();
  }
  return points;
}

export function pointsToFlat(points: readonly ParkPoint[]): number[] {
  const flat: number[] = [];
  for (const point of points) flat.push(point.east, point.north);
  return flat;
}

/** 有向面积：逆时针为正（以 east=x、north=y 的常规平面） */
export function signedArea(points: readonly ParkPoint[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area += current.east * next.north - next.east * current.north;
  }
  return area / 2;
}

export function ensureCounterClockwise(points: readonly ParkPoint[]): ParkPoint[] {
  const copy = points.map((point) => ({ ...point }));
  return signedArea(copy) < 0 ? copy.reverse() : copy;
}

export function pointInPolygon(point: ParkPoint, ring: readonly ParkPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if (a.north > point.north !== b.north > point.north) {
      const x = ((b.east - a.east) * (point.north - a.north)) / (b.north - a.north) + a.east;
      if (point.east < x) inside = !inside;
    }
  }
  return inside;
}

export function pointInAnyPolygon(point: ParkPoint, rings: readonly (readonly ParkPoint[])[]): boolean {
  for (const ring of rings) {
    if (pointInPolygon(point, ring)) return true;
  }
  return false;
}

export function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export function distanceToRing(point: ParkPoint, ring: readonly ParkPoint[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index];
    const b = ring[(index + 1) % ring.length];
    const distance = distancePointToSegment(point.east, point.north, a.east, a.north, b.east, b.north);
    if (distance < best) best = distance;
  }
  return best;
}

/** 点到折线集合的最短距离（开放折线） */
export function distanceToPolyline(
  point: ParkPoint,
  points: readonly ParkPoint[],
): number {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = points[index];
    const b = points[index + 1];
    const distance = distancePointToSegment(point.east, point.north, a.east, a.north, b.east, b.north);
    if (distance < best) best = distance;
  }
  return best;
}

interface SegmentHit {
  distance: number;
  boundary: ParkPoint;
  road: ParkPoint;
}

/** 两条线段的最近点对（用于公园边界 ↔ 道路中心线接口） */
function closestSegmentPair(
  a0: ParkPoint,
  a1: ParkPoint,
  b0: ParkPoint,
  b1: ParkPoint,
): { distance: number; a: ParkPoint; b: ParkPoint } {
  const ux = a1.east - a0.east;
  const uy = a1.north - a0.north;
  const vx = b1.east - b0.east;
  const vy = b1.north - b0.north;
  const wx = a0.east - b0.east;
  const wy = a0.north - b0.north;
  const uu = ux * ux + uy * uy;
  const vv = vx * vx + vy * vy;
  const uv = ux * vx + uy * vy;
  const uw = ux * wx + uy * wy;
  const vw = vx * wx + vy * wy;
  const denominator = uu * vv - uv * uv;

  let s: number;
  let t: number;
  if (denominator < 1e-9 || uu < 1e-9 || vv < 1e-9) {
    s = 0;
    t = vv > 0 ? vw / vv : 0;
  } else {
    s = (uv * vw - vv * uw) / denominator;
    t = (uu * vw - uv * uw) / denominator;
  }
  s = Math.max(0, Math.min(1, s));
  t = Math.max(0, Math.min(1, t));
  // 用固定 s 重新求 t、再用 t 重新求 s，提升端点附近精度
  t = vv > 0 ? Math.max(0, Math.min(1, (vw + s * uv) / vv)) : 0;
  s = uu > 0 ? Math.max(0, Math.min(1, (s * uu + uw - t * uv) / uu)) : 0;

  const a = { east: a0.east + ux * s, north: a0.north + uy * s };
  const b = { east: b0.east + vx * t, north: b0.north + vy * t };
  return { distance: Math.hypot(a.east - b.east, a.north - b.north), a, b };
}

function segmentsIntersect(a0: ParkPoint, a1: ParkPoint, b0: ParkPoint, b1: ParkPoint): boolean {
  const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d1 = cross(b0.east, b0.north, b1.east, b1.north, a0.east, a0.north);
  const d2 = cross(b0.east, b0.north, b1.east, b1.north, a1.east, a1.north);
  const d3 = cross(a0.east, a0.north, a1.east, a1.north, b0.east, b0.north);
  const d4 = cross(a0.east, a0.north, a1.east, a1.north, b1.east, b1.north);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function isSimplePolygon(points: readonly ParkPoint[]): boolean {
  const count = points.length;
  if (count < 3) return false;
  for (let i = 0; i < count; i += 1) {
    const a0 = points[i];
    const a1 = points[(i + 1) % count];
    for (let j = i + 2; j < count; j += 1) {
      if (i === 0 && j === count - 1) continue;
      const b0 = points[j];
      const b1 = points[(j + 1) % count];
      if (segmentsIntersect(a0, a1, b0, b1)) return false;
    }
  }
  return true;
}

function scaleRing(points: readonly ParkPoint[], distance: number): ParkPoint[] {
  let cx = 0;
  let cy = 0;
  for (const point of points) {
    cx += point.east;
    cy += point.north;
  }
  cx /= points.length;
  cy /= points.length;
  let radius = 1;
  for (const point of points) radius = Math.max(radius, Math.hypot(point.east - cx, point.north - cy));
  const factor = Math.max(0.3, 1 - distance / radius);
  return points.map((point) => ({
    east: cx + (point.east - cx) * factor,
    north: cy + (point.north - cy) * factor,
  }));
}

/**
 * 多边形等距内缩（斜接偏移）。
 * 凹多边形可能自交，失败时退回按质心等比缩放——保证仍是一个可用轮廓。
 */
export function offsetRingInward(
  ring: readonly ParkPoint[],
  distance: number,
): ParkPoint[] {
  if (ring.length < 3 || distance <= 0) return ensureCounterClockwise(ring);
  const points = ensureCounterClockwise(ring);
  const originalArea = Math.abs(signedArea(points));
  const projected: { a: ParkPoint; b: ParkPoint }[] = [];

  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const dx = next.east - current.east;
    const dy = next.north - current.north;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) continue;
    // 逆时针多边形的内法线在边左侧
    const nx = -dy / length;
    const ny = dx / length;
    projected.push({
      a: { east: current.east + nx * distance, north: current.north + ny * distance },
      b: { east: next.east + nx * distance, north: next.north + ny * distance },
    });
  }
  if (projected.length < 3) return scaleRing(points, distance);

  const result: ParkPoint[] = [];
  for (let index = 0; index < projected.length; index += 1) {
    const previous = projected[(index - 1 + projected.length) % projected.length];
    const current = projected[index];
    const p1 = previous.a;
    const p2 = previous.b;
    const p3 = current.a;
    const p4 = current.b;
    const denominator = (p1.east - p2.east) * (p3.north - p4.north) - (p1.north - p2.north) * (p3.east - p4.east);
    let intersection: ParkPoint;
    if (Math.abs(denominator) < 1e-9) {
      // 近平行：取两条偏移线端点的中点
      intersection = { east: (p2.east + p3.east) / 2, north: (p2.north + p3.north) / 2 };
    } else {
      const determinant1 = p1.east * p2.north - p1.north * p2.east;
      const determinant2 = p3.east * p4.north - p3.north * p4.east;
      intersection = {
        east: (determinant1 * (p3.east - p4.east) - (p1.east - p2.east) * determinant2) / denominator,
        north: (determinant1 * (p3.north - p4.north) - (p1.north - p2.north) * determinant2) / denominator,
      };
    }
    // 斜接长度封顶，避免尖角飞出
    const source = points[index];
    if (Math.hypot(intersection.east - source.east, intersection.north - source.north) > distance * 3.2) {
      const previousEdge = projected[(index - 1 + projected.length) % projected.length];
      intersection = {
        east: (previousEdge.b.east + current.a.east) / 2,
        north: (previousEdge.b.north + current.a.north) / 2,
      };
    }
    const last = result[result.length - 1];
    if (!last || Math.hypot(last.east - intersection.east, last.north - intersection.north) > 0.05) {
      result.push(intersection);
    }
  }

  const valid =
    result.length >= 3 &&
    Math.abs(signedArea(result)) > originalArea * 0.08 &&
    isSimplePolygon(result) &&
    result.every((point) => pointInPolygon(point, points));
  if (!valid) return scaleRing(points, distance);
  return result;
}

/** 闭合折线等距采样：段长超过 maxSegment 时插点 */
export function resampleClosed(points: readonly ParkPoint[], maxSegment: number): ParkPoint[] {
  if (points.length < 2) return points.map((point) => ({ ...point }));
  const result: ParkPoint[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const distance = Math.hypot(next.east - current.east, next.north - current.north);
    const steps = Math.max(1, Math.ceil(distance / maxSegment));
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      result.push({
        east: current.east + (next.east - current.east) * t,
        north: current.north + (next.north - current.north) * t,
      });
    }
  }
  return result;
}

/** Chaikin 圆角（闭合），只做一次，避免环路过小 */
function chaikinClosed(points: readonly ParkPoint[], iterations: number): ParkPoint[] {
  let current = points.map((point) => ({ ...point }));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next: ParkPoint[] = [];
    for (let index = 0; index < current.length; index += 1) {
      const a = current[index];
      const b = current[(index + 1) % current.length];
      next.push(
        { east: a.east * 0.75 + b.east * 0.25, north: a.north * 0.75 + b.north * 0.25 },
        { east: a.east * 0.25 + b.east * 0.75, north: a.north * 0.25 + b.north * 0.75 },
      );
    }
    current = next;
  }
  return current;
}

function bboxOf(points: readonly ParkPoint[]): { minEast: number; minNorth: number; maxEast: number; maxNorth: number } {
  let minEast = Number.POSITIVE_INFINITY;
  let minNorth = Number.POSITIVE_INFINITY;
  let maxEast = Number.NEGATIVE_INFINITY;
  let maxNorth = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minEast = Math.min(minEast, point.east);
    maxEast = Math.max(maxEast, point.east);
    minNorth = Math.min(minNorth, point.north);
    maxNorth = Math.max(maxNorth, point.north);
  }
  return { minEast, minNorth, maxEast, maxNorth };
}

function ringArea(points: readonly ParkPoint[]): number {
  return Math.abs(signedArea(points));
}

function makeCircle(
  center: ParkPoint,
  radius: number,
  sides: number,
  rng: () => number,
  irregularity = 0,
): ParkPoint[] {
  const points: ParkPoint[] = [];
  const phase = rng() * Math.PI * 2;
  for (let index = 0; index < sides; index += 1) {
    const angle = phase + (index / sides) * Math.PI * 2;
    const r = radius * (1 + (rng() * 2 - 1) * irregularity);
    points.push({ east: center.east + Math.cos(angle) * r, north: center.north + Math.sin(angle) * r });
  }
  return points;
}

/* ----------------------------- 入口 / 园路 ----------------------------- */

interface RoadSegment {
  a: ParkPoint;
  b: ParkPoint;
  width: number;
  roadClass: string;
}

function buildRoadSegments(roads: readonly RoadObstacle[]): RoadSegment[] {
  const segments: RoadSegment[] = [];
  for (const road of roads) {
    for (let index = 0; index + 3 < road.path.length; index += 2) {
      segments.push({
        a: { east: road.path[index], north: road.path[index + 1] },
        b: { east: road.path[index + 2], north: road.path[index + 3] },
        width: road.width,
        roadClass: road.roadClass,
      });
    }
  }
  return segments;
}

function collectEntranceHits(
  boundary: readonly ParkPoint[],
  segments: readonly RoadSegment[],
): SegmentHit[] {
  const box = bboxOf(boundary);
  const nearby = segments.filter((segment) => {
    const segmentBox = bboxOf([segment.a, segment.b]);
    return !(
      segmentBox.maxEast < box.minEast - ROAD_INTERFACE_MAX_M ||
      segmentBox.minEast > box.maxEast + ROAD_INTERFACE_MAX_M ||
      segmentBox.maxNorth < box.minNorth - ROAD_INTERFACE_MAX_M ||
      segmentBox.minNorth > box.maxNorth + ROAD_INTERFACE_MAX_M
    );
  });

  const hits: SegmentHit[] = [];
  for (let index = 0; index < boundary.length; index += 1) {
    const a0 = boundary[index];
    const a1 = boundary[(index + 1) % boundary.length];
    let best: SegmentHit | null = null;
    for (const segment of nearby) {
      const pair = closestSegmentPair(a0, a1, segment.a, segment.b);
      if (pair.distance > ROAD_INTERFACE_MAX_M) continue;
      if (!best || pair.distance < best.distance) {
        best = { distance: pair.distance, boundary: pair.a, road: pair.b };
      }
    }
    if (best) hits.push(best);
  }

  // 沿边界去重：相隔不足 45m 的接口只保留最近的一个
  hits.sort((left, right) => left.distance - right.distance);
  const deduped: SegmentHit[] = [];
  for (const hit of hits) {
    const tooClose = deduped.some(
      (existing) =>
        Math.hypot(existing.boundary.east - hit.boundary.east, existing.boundary.north - hit.boundary.north) < 45,
    );
    if (!tooClose) deduped.push(hit);
  }
  return deduped;
}

function entranceClassAt(
  point: ParkPoint,
  segments: readonly RoadSegment[],
): { roadClass: string; width: number } {
  let best = { roadClass: 'unknown', width: 9, distance: Number.POSITIVE_INFINITY };
  for (const segment of segments) {
    const distance = distancePointToSegment(
      point.east,
      point.north,
      segment.a.east,
      segment.a.north,
      segment.b.east,
      segment.b.north,
    );
    if (distance < best.distance) best = { roadClass: segment.roadClass, width: segment.width, distance };
  }
  return { roadClass: best.roadClass, width: best.width };
}

function nearestPoint(points: readonly ParkPoint[], target: ParkPoint): ParkPoint {
  let best = points[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const point of points) {
    const distance = Math.hypot(point.east - target.east, point.north - target.north);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = point;
    }
  }
  return best;
}

function sampleCurve(
  start: ParkPoint,
  end: ParkPoint,
  bow: number,
  spacing: number,
): ParkPoint[] {
  const dx = end.east - start.east;
  const dy = end.north - start.north;
  const length = Math.hypot(dx, dy);
  if (length < 1e-3) return [start, end];
  const nx = -dy / length;
  const ny = dx / length;
  const control = {
    east: (start.east + end.east) / 2 + nx * bow,
    north: (start.north + end.north) / 2 + ny * bow,
  };
  const steps = Math.max(2, Math.ceil(length / spacing));
  const points: ParkPoint[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const one = 1 - t;
    points.push({
      east: one * one * start.east + 2 * one * t * control.east + t * t * end.east,
      north: one * one * start.north + 2 * one * t * control.north + t * t * end.north,
    });
  }
  return points;
}

function buildEntrance(
  hit: SegmentHit,
  loop: readonly ParkPoint[],
  segments: readonly RoadSegment[],
  rng: () => number,
): { entrance: ParkEntrancePlan; branch: ParkPathPlan; plaza: ParkPlazaPlan | null } {
  const loopPoint = nearestPoint(loop, hit.boundary);
  const directionLength = Math.hypot(loopPoint.east - hit.boundary.east, loopPoint.north - hit.boundary.north);
  const inward =
    directionLength > 1e-3
      ? {
          east: (loopPoint.east - hit.boundary.east) / directionLength,
          north: (loopPoint.north - hit.boundary.north) / directionLength,
        }
      : { east: 0, north: 0 };
  const bow = (rng() * 2 - 1) * Math.min(10, directionLength * 0.22);
  const curve = sampleCurve(loopPoint, hit.boundary, bow, 7);
  // 支路穿过公园边界后接到外部道路中心线，接口对得上
  const roadExtension =
    Math.hypot(hit.road.east - hit.boundary.east, hit.road.north - hit.boundary.north) > 0.5;
  const points = roadExtension ? [...curve, hit.road] : curve;
  const width = 4.0 + rng() * 1.0;
  const info = entranceClassAt(hit.road, segments);

  const radius = 7.5 + rng() * 3.5;
  const plazaCenter = {
    east: hit.boundary.east + inward.east * (radius + 2.5),
    north: hit.boundary.north + inward.north * (radius + 2.5),
  };
  const plaza: ParkPlazaPlan = {
    center: plazaCenter,
    radius,
    points: makeCircle(plazaCenter, radius, 12, rng, 0.06),
  };

  return {
    entrance: {
      boundary: hit.boundary,
      road: hit.road,
      roadDistance: hit.distance,
      roadClass: info.roadClass,
      pathWidth: width,
    },
    branch: { points, width, kind: 'branch' },
    plaza,
  };
}

/* ----------------------------- 斑块 / 乔木 ----------------------------- */

function buildPatches(
  lawn: readonly ParkPoint[],
  count: number,
  rng: () => number,
  pathLines: readonly (readonly ParkPoint[])[],
  plazas: readonly ParkPlazaPlan[],
  water: readonly (readonly ParkPoint[])[],
  buildings: readonly BuildingObstacle[],
): ParkPoint[][] {
  if (lawn.length < 3 || count <= 0) return [];
  const box = bboxOf(lawn);
  const patches: ParkPoint[][] = [];
  const scale = Math.min(box.maxEast - box.minEast, box.maxNorth - box.minNorth);
  for (let attempt = 0; attempt < count * 14 && patches.length < count; attempt += 1) {
    const candidate = {
      east: box.minEast + rng() * (box.maxEast - box.minEast),
      north: box.minNorth + rng() * (box.maxNorth - box.minNorth),
    };
    if (!pointInPolygon(candidate, lawn)) continue;
    if (distanceToRing(candidate, lawn) < 3) continue;
    if (pathLines.some((path) => distanceToPolyline(candidate, path) < 5)) continue;
    if (plazas.some((plaza) => Math.hypot(candidate.east - plaza.center.east, candidate.north - plaza.center.north) < plaza.radius + 3)) {
      continue;
    }
    if (water.some((ring) => pointInPolygon(candidate, ring) || distanceToRing(candidate, ring) < 8)) {
      continue;
    }
    if (buildings.length > 0 && distanceToBuildings(candidate, buildings) < 4) continue;
    let radius = Math.min(30, Math.max(7, scale * (0.06 + rng() * 0.1)));
    let polygon = makeCircle(candidate, radius, 9 + Math.floor(rng() * 4), rng, 0.28);
    for (let shrink = 0; shrink < 4; shrink += 1) {
      if (polygon.every((point) => pointInPolygon(point, lawn) && distanceToRing(point, lawn) > 1.2)) break;
      radius *= 0.78;
      polygon = makeCircle(candidate, radius, 9 + Math.floor(rng() * 4), rng, 0.24);
    }
    if (radius < 5) continue;
    const overlaps = patches.some((existing) => {
      const a = bboxOf(existing);
      const b = bboxOf(polygon);
      return !(b.maxEast < a.minEast || b.minEast > a.maxEast || b.maxNorth < a.minNorth || b.minNorth > a.maxNorth);
    });
    if (overlaps) continue;
    patches.push(polygon);
  }
  return patches;
}

interface TreeContext {
  ring: readonly ParkPoint[];
  paths: readonly { points: readonly ParkPoint[]; width: number }[];
  plazas: readonly ParkPlazaPlan[];
  buildings: readonly BuildingObstacle[];
  water: readonly ParkPoint[][];
  waterReach: number;
  roads: readonly RoadSegment[];
}

function roadsNearRing(
  ring: readonly ParkPoint[],
  segments: readonly RoadSegment[],
  margin = 30,
): RoadSegment[] {
  const box = bboxOf(ring);
  return segments.filter((segment) => {
    const segmentBox = bboxOf([segment.a, segment.b]);
    return !(
      segmentBox.maxEast < box.minEast - margin ||
      segmentBox.minEast > box.maxEast + margin ||
      segmentBox.maxNorth < box.minNorth - margin ||
      segmentBox.minNorth > box.maxNorth + margin
    );
  });
}

function distanceToBuildings(point: ParkPoint, buildings: readonly BuildingObstacle[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const building of buildings) {
    const dx = point.east - building.east;
    const dy = point.north - building.north;
    const cos = Math.cos(-building.rotation);
    const sin = Math.sin(-building.rotation);
    const localX = dx * cos - dy * sin;
    const localY = dx * sin + dy * cos;
    const outsideX = Math.max(0, Math.abs(localX) - building.width / 2);
    const outsideY = Math.max(0, Math.abs(localY) - building.depth / 2);
    best = Math.min(best, Math.hypot(outsideX, outsideY));
  }
  return best;
}

function isTreePositionValid(point: ParkPoint, context: TreeContext): boolean {
  if (!pointInPolygon(point, context.ring)) return false;
  if (distanceToRing(point, context.ring) < TREE_BOUNDARY_INSET) return false;
  for (const path of context.paths) {
    if (distanceToPolyline(point, path.points) < path.width / 2 + TREE_PATH_CLEARANCE) return false;
  }
  for (const plaza of context.plazas) {
    if (Math.hypot(point.east - plaza.center.east, point.north - plaza.center.north) < plaza.radius + 2) {
      return false;
    }
  }
  if (context.buildings.length > 0 && distanceToBuildings(point, context.buildings) < TREE_BUILDING_MARGIN) {
    return false;
  }
  for (const water of context.water) {
    if (pointInPolygon(point, water)) return false;
    if (distanceToRing(point, water) < context.waterReach + TREE_WATER_CLEARANCE) return false;
  }
  for (const road of context.roads) {
    if (
      distancePointToSegment(point.east, point.north, road.a.east, road.a.north, road.b.east, road.b.north) <
      road.width / 2 + 1.2
    ) {
      return false;
    }
  }
  return true;
}

function buildClusterTrees(
  context: TreeContext,
  target: number,
  rng: () => number,
  placed: ParkTreePlan[],
  fragmentIndex: number,
): void {
  const box = bboxOf(context.ring);
  // 每簇 8–12 棵；簇心按网格分层，避免随机点全挤在公园一角
  const clusterCount = Math.max(1, Math.ceil(target / 9));
  const columns = Math.max(1, Math.ceil(Math.sqrt(clusterCount)));
  const rows = Math.max(1, Math.ceil(clusterCount / columns));
  const cells: { column: number; row: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) cells.push({ column, row });
  }
  for (let index = cells.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rng() * (index + 1));
    [cells[index], cells[swap]] = [cells[swap], cells[index]];
  }
  let remaining = target;

  for (let cluster = 0; cluster < clusterCount && remaining > 0; cluster += 1) {
    const cell = cells[cluster % cells.length];
    const cellWidth = (box.maxEast - box.minEast) / columns;
    const cellHeight = (box.maxNorth - box.minNorth) / rows;
    let center: ParkPoint | null = null;
    for (let attempt = 0; attempt < 70 && !center; attempt += 1) {
      const candidate =
        attempt < 55
          ? {
              east: box.minEast + (cell.column + 0.15 + rng() * 0.7) * cellWidth,
              north: box.minNorth + (cell.row + 0.15 + rng() * 0.7) * cellHeight,
            }
          : {
              east: box.minEast + rng() * (box.maxEast - box.minEast),
              north: box.minNorth + rng() * (box.maxNorth - box.minNorth),
            };
      if (!isTreePositionValid(candidate, context)) continue;
      if (placed.some((tree) => Math.hypot(tree.east - candidate.east, tree.north - candidate.north) < 12)) continue;
      center = candidate;
    }
    if (!center) continue;

    const wanted = Math.min(remaining, 6 + Math.floor(rng() * 7));
    let added = 0;
    for (let attempt = 0; attempt < wanted * 16 && added < wanted; attempt += 1) {
      const angle = rng() * Math.PI * 2;
      const radius = 2.2 + Math.pow(rng(), 0.7) * 9.2;
      const candidate = {
        east: center.east + Math.cos(angle) * radius,
        north: center.north + Math.sin(angle) * radius,
      };
      if (!isTreePositionValid(candidate, context)) continue;
      if (placed.some((tree) => Math.hypot(tree.east - candidate.east, tree.north - candidate.north) < TREE_MIN_DISTANCE)) {
        continue;
      }
      placed.push(makeTree(candidate, rng, fragmentIndex));
      added += 1;
    }
    remaining -= added;
  }
}

function makeTree(point: ParkPoint, rng: () => number, fragmentIndex: number): ParkTreePlan {
  const roll = rng();
  const species: TreeSpecies = roll < 0.5 ? 0 : roll < 0.8 ? 1 : 2;
  return {
    east: point.east,
    north: point.north,
    species,
    height: 0.88 + rng() * 0.4,
    crown: 0.82 + rng() * 0.42,
    rotation: rng() * Math.PI * 2,
    tint: 0.86 + rng() * 0.24,
    fragment: fragmentIndex,
  };
}

/* ----------------------------- 驳岸 ----------------------------- */

function buildRevetment(
  water: WaterPolygon,
  width: number,
  halfExtent: number,
): WaterRevetmentPlan | null {
  const ring = flatToPoints(water.ring);
  if (ring.length < 3) return null;
  // 跨越沙盘边界的水面（长沙湘江）直接跳过：裁一条直边会把弯曲岸线切成直角
  if (ring.some((point) => Math.abs(point.east) > halfExtent - 8 || Math.abs(point.north) > halfExtent - 8)) {
    return null;
  }
  const counterClockwise = signedArea(ring) > 0;
  const inner: ParkPoint[] = [];
  const outer: ParkPoint[] = [];
  for (let index = 0; index < ring.length; index += 1) {
    const previous = ring[(index - 1 + ring.length) % ring.length];
    const current = ring[index];
    const next = ring[(index + 1) % ring.length];
    const inDx = current.east - previous.east;
    const inDy = current.north - previous.north;
    const outDx = next.east - current.east;
    const outDy = next.north - current.north;
    const inLength = Math.hypot(inDx, inDy);
    const outLength = Math.hypot(outDx, outDy);
    if (inLength < 1e-6 || outLength < 1e-6) continue;
    // 外法线（远离水体）：逆时针环的外侧在边右侧
    const n1x = counterClockwise ? inDy / inLength : -inDy / inLength;
    const n1y = counterClockwise ? -inDx / inLength : inDx / inLength;
    const n2x = counterClockwise ? outDy / outLength : -outDy / outLength;
    const n2y = counterClockwise ? -outDx / outLength : outDx / outLength;
    let nx = n1x + n2x;
    let ny = n1y + n2y;
    const normalLength = Math.hypot(nx, ny);
    if (normalLength < 1e-6) continue;
    nx /= normalLength;
    ny /= normalLength;
    inner.push(current);
    outer.push({ east: current.east + nx * width, north: current.north + ny * width });
  }
  if (inner.length < 3) return null;
  return {
    name: water.name ?? null,
    type: water.type ?? null,
    inner,
    outer,
    width,
  };
}

/* ----------------------------- 主流程 ----------------------------- */

export function buildParkLayout(
  inputs: readonly ParkInput[],
  options: ParkLayoutOptions,
): ParkLayout {
  const minTrees = options.minTrees ?? 40;
  const maxTrees = options.maxTrees ?? 150;
  const revetmentWidth = options.revetmentWidth ?? 4;
  const halfExtent = options.halfExtent ?? 2000;
  const buildings = options.buildings ?? [];
  const roadSegments = buildRoadSegments(options.roads ?? []);
  const waterRings = (options.water ?? [])
    .map((water) => flatToPoints(water.ring))
    .filter((ring) => ring.length >= 3);

  const parks: ParkPlan[] = [];
  let treeTotal = 0;
  let pathTotal = 0;
  let plazaTotal = 0;
  let patchTotal = 0;
  const signatureParts: string[] = [];

  inputs.forEach((input, parkIndex) => {
    const layoutName = input.name ?? `程序化公园 P${String(parkIndex + 1).padStart(2, '0')}`;
    const seedText = `${options.cityId}|${parkIndex}|${layoutName}`;
    const seed = hashString(seedText);
    const rng = createRng(seed);
    const rawRings = (input.rings && input.rings.length > 0 ? input.rings : [input.ring])
      .map((flat) => flatToPoints(flat))
      .filter((ring) => ring.length >= 3);
    const rings = rawRings.map((ring) => ensureCounterClockwise(ring));
    const fragments: ParkFragmentPlan[] = rings.map((ring) => ({
      ring,
      lawn: [],
      patches: [],
      treeCount: 0,
    }));

    // 主面：面积最大的一块，主环路 / 入口 / 广场都放这里
    let mainFragmentIndex = 0;
    for (let index = 1; index < fragments.length; index += 1) {
      if (ringArea(fragments[index].ring) > ringArea(fragments[mainFragmentIndex].ring)) {
        mainFragmentIndex = index;
      }
    }
    const mainRing = fragments[mainFragmentIndex]?.ring ?? [];
    const mainBox = bboxOf(mainRing);
    const minDimension = Math.min(mainBox.maxEast - mainBox.minEast, mainBox.maxNorth - mainBox.minNorth);
    const loopInset = Math.min(LOOP_MAX_INSET, Math.max(LOOP_MIN_INSET, minDimension * 0.15));
    let loop = offsetRingInward(mainRing, loopInset);
    loop = chaikinClosed(resampleClosed(loop, 20), 1);
    const insideCheck = (point: ParkPoint): boolean =>
      pointInPolygon(point, mainRing) && distanceToRing(point, mainRing) > 2;
    if (loop.length < 3 || !loop.every(insideCheck)) {
      loop = offsetRingInward(mainRing, loopInset * 0.75);
    }
    if (loop.length < 3) loop = scaleRing(mainRing, Math.max(6, loopInset * 0.6));

    const paths: ParkPathPlan[] = [];
    const plazas: ParkPlazaPlan[] = [];
    const entrances: ParkEntrancePlan[] = [];
    let loopWidth = 4.8 + rng() * 0.2;
    const hits = collectEntranceHits(mainRing, roadSegments);
    let chosen = hits.slice(0, 4);
    if (chosen.length === 0) {
      // 附近没有道路接口：仍给 2 条朝向边界内侧的支路，保证园区有路网
      const fallbackCount = 2;
      const step = Math.max(1, Math.floor(mainRing.length / fallbackCount));
      for (let index = 0; index < fallbackCount; index += 1) {
        const boundary = mainRing[(index * step) % mainRing.length];
        const nearest = nearestPoint(loop, boundary);
        const curve = sampleCurve(nearest, boundary, (rng() * 2 - 1) * 5, 8);
        const width = 4.0 + rng() * 1.0;
        paths.push({ points: curve, width, kind: 'branch' });
        entrances.push({
          boundary,
          road: boundary,
          roadDistance: 0,
          roadClass: 'none',
          pathWidth: width,
        });
        if (index < 2) {
          const radius = 7.5 + rng() * 3.5;
          const length = Math.hypot(nearest.east - boundary.east, nearest.north - boundary.north) || 1;
          const inward = {
            east: (nearest.east - boundary.east) / length,
            north: (nearest.north - boundary.north) / length,
          };
          const center = {
            east: boundary.east + inward.east * (radius + 2.5),
            north: boundary.north + inward.north * (radius + 2.5),
          };
          plazas.push({ center, radius, points: makeCircle(center, radius, 12, rng, 0.06) });
        }
      }
    } else {
      // 2–4 条：优先保留最近的，再按方位补足，避免支路挤在同一侧
      const selected: SegmentHit[] = [chosen[0]];
      for (const hit of chosen.slice(1)) {
        const spread = selected.every(
          (existing) =>
            Math.hypot(existing.boundary.east - hit.boundary.east, existing.boundary.north - hit.boundary.north) > 55,
        );
        if (spread) selected.push(hit);
        if (selected.length >= 4) break;
      }
      chosen = selected;
      if (chosen.length < 2 && hits.length > 1) {
        const far = hits[hits.length - 1];
        if (!chosen.includes(far)) chosen.push(far);
      }
      // 只有一侧临路时补一条园内支路：每园至少 2 条支路，仍不与外部道路冲突
      if (chosen.length < 2) {
        let fallback: ParkPoint | null = null;
        let fallbackGap = 0;
        for (const boundary of mainRing) {
          const gap = chosen.reduce(
            (min, hit) =>
              Math.min(
                min,
                Math.hypot(hit.boundary.east - boundary.east, hit.boundary.north - boundary.north),
              ),
            Number.POSITIVE_INFINITY,
          );
          if (gap > fallbackGap) {
            fallbackGap = gap;
            fallback = boundary;
          }
        }
        if (fallback) {
          chosen.push({ distance: 0, boundary: fallback, road: fallback });
        }
      }
      chosen.forEach((hit, index) => {
        const built = buildEntrance(hit, loop, roadSegments, rng);
        paths.push(built.branch);
        entrances.push(built.entrance);
        // 1–2 处入口广场：前两个入口各配一块，其余只做支路
        if (index < 2 && built.plaza) plazas.push(built.plaza);
      });
    }

    paths.unshift({ points: [...loop, loop[0]], width: loopWidth, kind: 'loop' });
    pathTotal += paths.length;

    const pathLines = paths.map((path) => path.points);
    const targetTrees = Math.max(
      minTrees,
      Math.min(maxTrees, Math.round(rings.reduce((sum, ring) => sum + ringArea(ring), 0) / 650)),
    );
    const fragmentWeights = fragments.map((fragment) => (ringArea(fragment.ring) >= 700 ? ringArea(fragment.ring) : 0));
    const weightTotal = fragmentWeights.reduce((sum, value) => sum + value, 0) || 1;

    const parkBuildings = buildings.filter((building) => {
      const parkBox = bboxOf(mainRing);
      return (
        building.east > parkBox.minEast - 40 &&
        building.east < parkBox.maxEast + 40 &&
        building.north > parkBox.minNorth - 40 &&
        building.north < parkBox.maxNorth + 40
      );
    });

    const trees: ParkTreePlan[] = [];
    fragments.forEach((fragment, fragmentIndex) => {
      const area = ringArea(fragment.ring);
      if (area < 700) return;
      const lawnInset = Math.min(14, Math.max(3, Math.sqrt(area) * 0.035));
      let lawn = offsetRingInward(fragment.ring, lawnInset);
      if (lawn.length < 3) lawn = [];
      fragment.lawn = lawn;

      const target = Math.max(
        0,
        Math.round((targetTrees * fragmentWeights[fragmentIndex]) / weightTotal),
      );
      if (target === 0) return;

      const fragmentPaths =
        fragmentIndex === mainFragmentIndex
          ? pathLines
          : [];
      const fragmentPlazas = fragmentIndex === mainFragmentIndex ? plazas : [];
      const context: TreeContext = {
        ring: fragment.ring,
        paths: fragmentPaths.map((points, index) => ({
          points,
          width: paths[index]?.width ?? 4,
        })),
        plazas: fragmentPlazas,
        buildings: parkBuildings,
        water: waterRings,
        waterReach: revetmentWidth,
        roads: roadsNearRing(fragment.ring, roadSegments),
      };
      buildClusterTrees(context, target, createRng(seed ^ (fragmentIndex + 1) * 0x9e3779b9), trees, fragmentIndex);
      fragment.treeCount = trees.filter((tree) => tree.fragment === fragmentIndex).length;
    });

    // 现场不足时在主面补种（仍走成组分布，不做均匀撒点）
    if (trees.length < minTrees && fragments[mainFragmentIndex]) {
      const fragment = fragments[mainFragmentIndex];
      const context: TreeContext = {
        ring: fragment.ring,
        paths: pathLines.map((points, index) => ({ points, width: paths[index]?.width ?? 4 })),
        plazas,
        buildings: parkBuildings,
        water: waterRings,
        waterReach: revetmentWidth,
        roads: roadsNearRing(fragment.ring, roadSegments),
      };
      buildClusterTrees(context, minTrees - trees.length, createRng(seed ^ 0x51ed270b), trees, mainFragmentIndex);
      fragment.treeCount = trees.filter((tree) => tree.fragment === mainFragmentIndex).length;
    }
    if (trees.length > maxTrees) trees.length = maxTrees;
    treeTotal += trees.length;

    // 斑块：主面最多 10 块，其余面 1–3 块，形成「主草坪 + 深浅斑块」层次
    fragments.forEach((fragment, fragmentIndex) => {
      if (fragment.lawn.length < 3) return;
      const area = ringArea(fragment.ring);
      const isMain = fragmentIndex === mainFragmentIndex;
      const count = isMain ? 10 + Math.floor(rng() * 6) : area > 2500 ? 2 : 1;
      const fragmentPaths = isMain ? pathLines : [];
      const patches = buildPatches(
        fragment.lawn,
        count,
        createRng(seed ^ (fragmentIndex + 1) * 0x85ebca6b),
        fragmentPaths,
        isMain ? plazas : [],
        waterRings,
        parkBuildings,
      );
      fragment.patches = patches;
      patchTotal += patches.length;
    });
    plazaTotal += plazas.length;

    for (const tree of trees) {
      signatureParts.push(
        `${tree.east.toFixed(2)},${tree.north.toFixed(2)},${tree.species},${tree.height.toFixed(3)},${tree.crown.toFixed(3)},${tree.tint.toFixed(3)}`,
      );
    }

    parks.push({
      index: parkIndex,
      name: layoutName,
      seed: seed.toString(16),
      fragments,
      paths,
      plazas,
      entrances,
      trees,
      loopInset,
    });
  });

  const revetments: WaterRevetmentPlan[] = [];
  for (const water of options.water ?? []) {
    const revetment = buildRevetment(water, revetmentWidth, halfExtent);
    if (revetment) revetments.push(revetment);
  }

  return {
    cityId: options.cityId,
    parks,
    revetments,
    treeCount: treeTotal,
    pathCount: pathTotal,
    plazaCount: plazaTotal,
    patchCount: patchTotal,
    signature: hashString(signatureParts.join('|')).toString(16),
  };
}
