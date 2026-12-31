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
  /** 道路名（桥名用于桥头衔接） */
  name?: string | null;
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

/** 0 阔叶球冠 / 1 塔形针叶 / 2 伞状 / 3 柱形 / 4 矮灌木 */
export type TreeSpecies = 0 | 1 | 2 | 3 | 4;

export interface ParkTreePlan {
  east: number;
  north: number;
  species: TreeSpecies;
  /** 高度倍率 0.85–1.25 */
  height: number;
  /** 冠幅倍率 0.85–1.25 */
  crown: number;
  /** 绕 Y 轴朝向（弧度） */
  rotation: number;
  /** 明度倍率 0.88–1.06 */
  tint: number;
  /** 色相偏移 −1..1（渲染时换算成红/蓝通道微调） */
  hue: number;
  /** 所在面下标 */
  fragment: number;
}

/** 灌木层（沿园路 / 水岸成带，或作为第 5 类「矮灌木」成丛点缀） */
export interface ParkShrubPlan {
  east: number;
  north: number;
  /** 丛幅倍率 0.8–1.4 */
  width: number;
  /** 株高倍率 0.75–1.35 */
  height: number;
  rotation: number;
  tint: number;
  hue: number;
  /** band 沿路 / 驳岸成带，form 第 5 类树型的成丛矮灌木 */
  kind: 'band' | 'form';
}

export interface ParkPathPlan {
  points: ParkPoint[];
  /** 园路外缘总宽（米，3–5） */
  width: number;
  /** loop 主环 / branch 支路 / connector 水岸步道接驳段 */
  kind: 'loop' | 'branch' | 'connector';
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
  /** 逐顶点朝陆地的单位法线（步道 / 平台继续外扩用） */
  normals: ParkPoint[];
  /** 沙盘边界裁剪点：该处不生成驳岸，避免沿方框边缘立一堵墙 */
  clipped: boolean[];
}

/** 水岸芦苇丛（单丛：位置 + 高度 + 朝向 + 尺度） */
export interface ReedPlan {
  east: number;
  north: number;
  height: number;
  rotation: number;
  scale: number;
}

/** 亲水平台（铺装轮廓，向水面外挑） */
export interface WaterPlatformPlan {
  center: ParkPoint;
  /** 平台铺装多边形（首尾不重复） */
  points: ParkPoint[];
  /** 临水三边的栏杆折线（p0→p1→p2→p3，靠岸一侧留出入口） */
  rail: ParkPoint[];
}

/** 水岸步道：沿水面多边形的 2.5m 步道环 + 芦苇 + 亲水平台 + 栏杆 */
export interface WaterfrontPlan {
  name: string | null;
  type: string | null;
  /** 步道内缘（贴驳岸外缘） */
  inner: ParkPoint[];
  /** 步道外缘 */
  outer: ParkPoint[];
  width: number;
  /** 逐顶点可铺：false 表示被道路 / 建筑 / 沙盘边界占用，跳过该段 */
  enabled: boolean[];
  reeds: ReedPlan[];
  platforms: WaterPlatformPlan[];
  /** 栏杆折线：江岸步道靠水一侧 + 亲水平台临水三边 */
  railings: WaterRailingPlan[];
}

/** 栏杆高度（米）：扶手顶到地面 */
export const RAILING_HEIGHT_M = 1.06;
/** 水岸步道铺装相对地面的抬高（米）：栏杆基线同步抬高，否则会埋进步道下面 */
export const WALKWAY_OFFSET_M = 0.9;
/** 亲水平台铺装相对地面的抬高（米） */
export const PLATFORM_DECK_OFFSET_M = 0.55;

/** 一段栏杆：走向折线 + 相对地面的基线抬高（步道 / 平台 / 桥头铺装各不相同） */
export interface WaterRailingPlan {
  points: ParkPoint[];
  offset: number;
}

/** 桥头铺装相对地面的抬高（米） */
export const BRIDGE_HEAD_OFFSET_M = 0.62;

/**
 * 桥头与江岸步道的衔接点。
 * 桥面是精模，这里只补桥头铺装 + 到滨江步道的接驳，避免桥头「悬在空中」。
 */
export interface BridgeHeadPlan {
  /** 桥名（与 roads.json 同名） */
  name: string;
  /** 桥头铺装中心（岸上） */
  center: ParkPoint;
  /** 8 边铺装轮廓 */
  points: ParkPoint[];
  /** 铺装临水一侧的栏杆折线（可为空） */
  railing: WaterRailingPlan | null;
}

export interface ParkLayout {
  cityId: string;
  parks: ParkPlan[];
  revetments: WaterRevetmentPlan[];
  waterfronts: WaterfrontPlan[];
  /** 水岸步道接驳段（步道 ↔ 园路 / 外部道路 / 桥头） */
  connectors: ParkPathPlan[];
  /** 桥头铺装与滨江步道的衔接点（跨江桥两端各一个） */
  bridgeHeads: BridgeHeadPlan[];
  /** 灌木层（沿园路 / 水岸成带 + 第 5 类矮灌木） */
  shrubs: ParkShrubPlan[];
  treeCount: number;
  /** 灌木层总数（沿路 / 水岸成带 + 第 5 类矮灌木） */
  shrubCount: number;
  /** 5 类树型的数量 [阔叶, 针叶, 伞状, 柱形, 矮灌木] */
  speciesCounts: number[];
  pathCount: number;
  plazaCount: number;
  patchCount: number;
  /** 水岸步道环数 / 总长（米）/ 芦苇丛数 / 亲水平台数 */
  walkwayCount: number;
  walkwayMeters: number;
  reedCount: number;
  platformCount: number;
  /** 栏杆折线条数 / 总长（米） */
  railingCount: number;
  railingMeters: number;
  /** 布局签名：树坐标 + 物种 + 尺寸的 FNV-1a 哈希 */
  signature: string;
}

export interface ParkLayoutOptions {
  cityId: string;
  buildings?: readonly BuildingObstacle[];
  roads?: readonly RoadObstacle[];
  water?: readonly WaterPolygon[];
  /** 每园最少 / 最多乔木（默认 60 / 230） */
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
/** 园路每平方米配置的乔木数（约 1 棵 / 430㎡），密度较上一轮 +50% */
const TREE_AREA_PER_TREE = 430;
/** 水岸步道宽度（米） */
const WALKWAY_WIDTH = 2.5;
/** 步道 / 平台与道路、建筑的净距（米） */
const WALKWAY_CLEARANCE = 1.0;
/** 低于该面积的水面不做步道环（避免小水塘重复铺装） */
const WATERFRONT_MIN_AREA = 3000;
/** 水岸步道接园路的最大距离（米） */
const WALKWAY_TO_PARK_MAX_M = 150;
/** 水岸步道接外部道路的最大距离（米） */
const WALKWAY_TO_ROAD_MAX_M = 40;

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

/** 多边形包围盒缓存：江面环有 700+ 个顶点，逐点做奇偶判定前先用包围盒挡掉绝大多数环 */
const ringBoxCache = new WeakMap<readonly ParkPoint[], Box>();

function ringBox(ring: readonly ParkPoint[]): Box {
  const cached = ringBoxCache.get(ring);
  if (cached) return cached;
  const box = bboxOf(ring);
  ringBoxCache.set(ring, box);
  return box;
}

export function pointInAnyPolygon(point: ParkPoint, rings: readonly (readonly ParkPoint[])[]): boolean {
  for (const ring of rings) {
    const box = ringBox(ring);
    if (
      point.east < box.minEast ||
      point.east > box.maxEast ||
      point.north < box.minNorth ||
      point.north > box.maxNorth
    ) {
      continue;
    }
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

/**
 * 闭合折线的大窗口平滑（5 抽头二项式核）：7m 重采样后连做几轮，
 * 直角 / 短折线会被抹成半径 30m 以上的圆弧，且点数不膨胀。
 */
export function smoothClosedRing(
  points: readonly ParkPoint[],
  passes: number,
): ParkPoint[] {
  let current = points.map((point) => ({ ...point }));
  if (current.length < 5) return current;
  for (let pass = 0; pass < passes; pass += 1) {
    const count = current.length;
    const next: ParkPoint[] = new Array(count);
    for (let index = 0; index < count; index += 1) {
      const a = current[(index - 2 + count) % count];
      const b = current[(index - 1 + count) % count];
      const c = current[index];
      const d = current[(index + 1) % count];
      const e = current[(index + 2) % count];
      next[index] = {
        east: (a.east + 2 * b.east + 3 * c.east + 2 * d.east + e.east) / 9,
        north: (a.north + 2 * b.north + 3 * c.north + 2 * d.north + e.north) / 9,
      };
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

function normalizeDirection(dx: number, dy: number): ParkPoint {
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return { east: 0, north: 0 };
  return { east: dx / length, north: dy / length };
}

function nearestPointIndex(points: readonly ParkPoint[], target: ParkPoint): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < points.length; index += 1) {
    const distance = Math.hypot(points[index].east - target.east, points[index].north - target.north);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

/** 折线在第 index 点的单位切线（闭合折线） */
function tangentAtIndex(points: readonly ParkPoint[], index: number): ParkPoint {
  const count = points.length;
  if (count < 2) return { east: 1, north: 0 };
  const previous = points[(index - 1 + count) % count];
  const next = points[(index + 1) % count];
  return normalizeDirection(next.east - previous.east, next.north - previous.north);
}

/**
 * 三次 Hermite 曲线：给定两端点与两端切线，天然进出平滑，
 * 支路从主环切出、再垂直接到外部道路时都不会出现直角折返。
 */
function hermiteCurve(
  start: ParkPoint,
  startDirection: ParkPoint,
  end: ParkPoint,
  endDirection: ParkPoint,
  spacing: number,
  tension = 0.42,
): ParkPoint[] {
  const chord = normalizeDirection(end.east - start.east, end.north - start.north);
  const length = Math.hypot(end.east - start.east, end.north - start.north);
  if (length < 1e-3) return [{ ...start }, { ...end }];
  // 切线统一成「从起点指向终点」的方向，避免出现回头弯
  const startTangent =
    startDirection.east * chord.east + startDirection.north * chord.north > 0
      ? startDirection
      : { east: -startDirection.east, north: -startDirection.north };
  const endTangent =
    endDirection.east * chord.east + endDirection.north * chord.north > 0
      ? endDirection
      : { east: -endDirection.east, north: -endDirection.north };
  const m0 = length * tension;
  const m1 = length * tension;
  const steps = Math.max(4, Math.ceil(length / spacing));
  const points: ParkPoint[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    points.push({
      east:
        h00 * start.east + h10 * m0 * startTangent.east + h01 * end.east + h11 * m1 * endTangent.east,
      north:
        h00 * start.north + h10 * m0 * startTangent.north + h01 * end.north + h11 * m1 * endTangent.north,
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
  const loopIndex = nearestPointIndex(loop, hit.boundary);
  const loopPoint = loop[loopIndex];
  const loopTangent = tangentAtIndex(loop, loopIndex);
  const directionLength = Math.hypot(loopPoint.east - hit.boundary.east, loopPoint.north - hit.boundary.north);
  const inward =
    directionLength > 1e-3
      ? {
          east: (loopPoint.east - hit.boundary.east) / directionLength,
          north: (loopPoint.north - hit.boundary.north) / directionLength,
        }
      : { east: loopTangent.east, north: loopTangent.north };
  // 支路穿过公园边界后接到外部道路中心线，接口对得上
  const roadExtension =
    Math.hypot(hit.road.east - hit.boundary.east, hit.road.north - hit.boundary.north) > 0.5;
  // 抵达端切线：有外部道路时沿「边界 → 道路」方向平滑出园，否则沿内法线
  const endDirection = roadExtension
    ? normalizeDirection(hit.road.east - hit.boundary.east, hit.road.north - hit.boundary.north)
    : { east: -inward.east, north: -inward.north };
  const curve = hermiteCurve(loopPoint, loopTangent, hit.boundary, endDirection, 7);
  const points = roadExtension ? [...curve, hit.road] : curve;
  const width = 4.0 + rng() * 1.0;
  const info = entranceClassAt(hit.road, segments);
  // 广场放在入口内侧，半径与支路宽度匹配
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
    if (buildings.length > 0 && distanceToBuildings(candidate, buildings, 4) < 4) continue;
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

/* ----------------------------- 空间索引 ----------------------------- */

/**
 * 岸线逐点避让要反复问「附近有没有道路 / 建筑」。
 * M10 之后江面岸线有 1000+ 个点，逐点全量遍历 8000 条道路线段会让切城同步耗时翻倍，
 * 因此按 64m 均匀网格给道路线段与建筑分桶，查询只看 3×3 个格子。
 */
const GRID_CELL_M = 64;
/** 道路线段进网格前的最大切块长度（米）：长直路否则会把包围盒覆盖的上百个格子都塞一遍 */
const GRID_ROAD_CHUNK_M = 32;

interface GridIndex<T> {
  cell: number;
  buckets: Map<string, T[]>;
}

interface Box {
  minEast: number;
  minNorth: number;
  maxEast: number;
  maxNorth: number;
}

function gridKey(ix: number, iy: number): string {
  return `${ix}:${iy}`;
}

function buildGrid<T>(items: readonly T[], bounds: (item: T) => Box, cell = GRID_CELL_M): GridIndex<T> {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const box = bounds(item);
    const startX = Math.floor(box.minEast / cell);
    const endX = Math.floor(box.maxEast / cell);
    const startY = Math.floor(box.minNorth / cell);
    const endY = Math.floor(box.maxNorth / cell);
    for (let ix = startX; ix <= endX; ix += 1) {
      for (let iy = startY; iy <= endY; iy += 1) {
        const key = gridKey(ix, iy);
        const bucket = buckets.get(key);
        if (bucket) bucket.push(item);
        else buckets.set(key, [item]);
      }
    }
  }
  return { cell, buckets };
}

/** 半径内的候选（可能重复，调用方只做「有没有 / 最小距离」，重复不影响结果） */
function queryGrid<T>(index: GridIndex<T>, point: ParkPoint, radius: number): T[] {
  const found: T[] = [];
  const startX = Math.floor((point.east - radius) / index.cell);
  const endX = Math.floor((point.east + radius) / index.cell);
  const startY = Math.floor((point.north - radius) / index.cell);
  const endY = Math.floor((point.north + radius) / index.cell);
  for (let ix = startX; ix <= endX; ix += 1) {
    for (let iy = startY; iy <= endY; iy += 1) {
      const bucket = index.buckets.get(gridKey(ix, iy));
      if (bucket) for (const item of bucket) found.push(item);
    }
  }
  return found;
}

interface RoadGrid {
  index: GridIndex<RoadSegment>;
  maxHalfWidth: number;
}

const roadGridCache = new WeakMap<readonly RoadSegment[], RoadGrid>();
const buildingGridCache = new WeakMap<readonly BuildingObstacle[], GridIndex<BuildingObstacle>>();

/** 道路线段按 32m 切块后入网格；`maxHalfWidth` 决定查询半径的下限 */
function roadGridFor(roads: readonly RoadSegment[]): RoadGrid {
  const cached = roadGridCache.get(roads);
  if (cached) return cached;
  const chunks: RoadSegment[] = [];
  let maxHalfWidth = 0;
  for (const road of roads) {
    maxHalfWidth = Math.max(maxHalfWidth, road.width / 2);
    const length = Math.hypot(road.b.east - road.a.east, road.b.north - road.a.north);
    const steps = Math.max(1, Math.ceil(length / GRID_ROAD_CHUNK_M));
    for (let step = 0; step < steps; step += 1) {
      const from = step / steps;
      const to = (step + 1) / steps;
      chunks.push({
        a: {
          east: road.a.east + (road.b.east - road.a.east) * from,
          north: road.a.north + (road.b.north - road.a.north) * from,
        },
        b: {
          east: road.a.east + (road.b.east - road.a.east) * to,
          north: road.a.north + (road.b.north - road.a.north) * to,
        },
        width: road.width,
        roadClass: road.roadClass,
      });
    }
  }
  const grid: RoadGrid = {
    index: buildGrid(chunks, (chunk) => ({
      minEast: Math.min(chunk.a.east, chunk.b.east),
      maxEast: Math.max(chunk.a.east, chunk.b.east),
      minNorth: Math.min(chunk.a.north, chunk.b.north),
      maxNorth: Math.max(chunk.a.north, chunk.b.north),
    })),
    maxHalfWidth,
  };
  roadGridCache.set(roads, grid);
  return grid;
}

function buildingGridFor(buildings: readonly BuildingObstacle[]): GridIndex<BuildingObstacle> {
  const cached = buildingGridCache.get(buildings);
  if (cached) return cached;
  const grid = buildGrid(buildings, (building) => {
    const radius = Math.hypot(building.width, building.depth) / 2;
    return {
      minEast: building.east - radius,
      maxEast: building.east + radius,
      minNorth: building.north - radius,
      maxNorth: building.north + radius,
    };
  });
  buildingGridCache.set(buildings, grid);
  return grid;
}

/** 点周围 32m 内的道路线段（连接段找最近道路用；返回值与全量遍历等价） */
function nearbyRoadSegments(
  roads: readonly RoadSegment[],
  point: ParkPoint,
  radius: number,
): readonly RoadSegment[] {
  if (roads.length < 64) return roads;
  const grid = roadGridFor(roads);
  return queryGrid(grid.index, point, radius + grid.maxHalfWidth);
}

function distanceToBuildings(
  point: ParkPoint,
  buildings: readonly BuildingObstacle[],
  limit = 8,
): number {
  let best = limit;
  const candidates =
    buildings.length >= 32 ? queryGrid(buildingGridFor(buildings), point, limit) : buildings;
  for (const building of candidates) {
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
  if (context.buildings.length > 0 && distanceToBuildings(point, context.buildings, TREE_BUILDING_MARGIN) < TREE_BUILDING_MARGIN) {
    return false;
  }
  const treeWaterReach = context.waterReach + TREE_WATER_CLEARANCE;
  for (const water of context.water) {
    // 包围盒 + 避让半径先挡掉远处的湖面，江面环有上千个顶点，逐个算距离太贵
    const box = ringBox(water);
    if (
      point.east < box.minEast - treeWaterReach ||
      point.east > box.maxEast + treeWaterReach ||
      point.north < box.minNorth - treeWaterReach ||
      point.north > box.maxNorth + treeWaterReach
    ) {
      continue;
    }
    if (pointInPolygon(point, water)) return false;
    if (distanceToRing(point, water) < treeWaterReach) return false;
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
  const clusterCount = Math.max(1, Math.ceil(target / 6.8));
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

    // 密度分层：林荫区（密、紧凑）与草坪孤植区（疏、铺开）交替出现
    const dense = rng() < 0.58;
    const wanted = Math.min(remaining, dense ? 9 + Math.floor(rng() * 7) : 2 + Math.floor(rng() * 3));
    const spreadBase = dense ? 1.6 : 5.5;
    const spreadRange = dense ? 4.8 : 12;
    let added = 0;
    for (let attempt = 0; attempt < wanted * 18 && added < wanted; attempt += 1) {
      const angle = rng() * Math.PI * 2;
      const radius = spreadBase + Math.pow(rng(), 0.7) * spreadRange;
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

  // 收尾：被道路 / 水面切掉的角落用稀疏补植兜底，保证每园下限
  let guard = 0;
  while (remaining > 0 && guard < remaining * 60) {
    guard += 1;
    const candidate = {
      east: box.minEast + rng() * (box.maxEast - box.minEast),
      north: box.minNorth + rng() * (box.maxNorth - box.minNorth),
    };
    if (!isTreePositionValid(candidate, context)) continue;
    if (placed.some((tree) => Math.hypot(tree.east - candidate.east, tree.north - candidate.north) < TREE_MIN_DISTANCE)) {
      continue;
    }
    placed.push(makeTree(candidate, rng, fragmentIndex));
    remaining -= 1;
  }
}

function makeTree(point: ParkPoint, rng: () => number, fragmentIndex: number): ParkTreePlan {
  const roll = rng();
  // 阔叶 32% / 针叶 22% / 伞状 18% / 柱形 15% / 矮灌木 13%
  const species: TreeSpecies = roll < 0.32 ? 0 : roll < 0.54 ? 1 : roll < 0.72 ? 2 : roll < 0.87 ? 3 : 4;
  return {
    east: point.east,
    north: point.north,
    species,
    height: 0.85 + rng() * 0.4,
    crown: 0.85 + rng() * 0.4,
    rotation: rng() * Math.PI * 2,
    tint: 0.88 + rng() * 0.18,
    hue: rng() * 2 - 1,
    fragment: fragmentIndex,
  };
}

/* ----------------------------- 灌木层 ----------------------------- */

const SHRUB_BAND_SPACING = 4.8;
const SHRUB_BOUNDARY_INSET = 4.5;

interface ShrubContext {
  ring: readonly ParkPoint[] | null;
  paths: readonly { points: readonly ParkPoint[]; width: number }[];
  plazas: readonly ParkPlazaPlan[];
  buildings: readonly BuildingObstacle[];
  water: readonly ParkPoint[][];
  waterReach: number;
  roads: readonly RoadSegment[];
}

function isShrubPositionValid(point: ParkPoint, context: ShrubContext): boolean {
  if (context.ring) {
    if (!pointInPolygon(point, context.ring)) return false;
    if (distanceToRing(point, context.ring) < SHRUB_BOUNDARY_INSET) return false;
  }
  for (const path of context.paths) {
    if (distanceToPolyline(point, path.points) < path.width / 2 + 0.45) return false;
  }
  for (const plaza of context.plazas) {
    if (Math.hypot(point.east - plaza.center.east, point.north - plaza.center.north) < plaza.radius + 1.2) {
      return false;
    }
  }
  if (context.buildings.length > 0 && distanceToBuildings(point, context.buildings, 1.8) < 1.8) return false;
  const shrubWaterReach = context.waterReach + 0.4;
  for (const water of context.water) {
    const box = ringBox(water);
    if (
      point.east < box.minEast - shrubWaterReach ||
      point.east > box.maxEast + shrubWaterReach ||
      point.north < box.minNorth - shrubWaterReach ||
      point.north > box.maxNorth + shrubWaterReach
    ) {
      continue;
    }
    if (pointInPolygon(point, water)) return false;
    if (distanceToRing(point, water) < shrubWaterReach) return false;
  }
  for (const road of context.roads) {
    if (
      distancePointToSegment(point.east, point.north, road.a.east, road.a.north, road.b.east, road.b.north) <
      road.width / 2 + 0.8
    ) {
      return false;
    }
  }
  return true;
}

function makeShrub(
  point: ParkPoint,
  rng: () => number,
  kind: ParkShrubPlan['kind'],
): ParkShrubPlan {
  return {
    east: point.east,
    north: point.north,
    width: 0.8 + rng() * 0.6,
    height: 0.75 + rng() * 0.6,
    rotation: rng() * Math.PI * 2,
    tint: 0.9 + rng() * 0.16,
    hue: rng() * 2 - 1,
    kind,
  };
}

/** 沿园路两侧成带布置灌木，间距 2.6–4.2m、两侧不同步，避免完全对称 */
function buildPathShrubs(
  context: ShrubContext,
  shrubs: ParkShrubPlan[],
  rng: () => number,
): void {
  for (const path of context.paths) {
    const points = path.points;
    for (let index = 0; index + 1 < points.length; index += 1) {
      const a = points[index];
      const b = points[index + 1];
      const length = Math.hypot(b.east - a.east, b.north - a.north);
      if (length < 1e-6) continue;
      const tangent = { east: (b.east - a.east) / length, north: (b.north - a.north) / length };
      const normal = { east: tangent.north, north: -tangent.east };
      let travelled = 0;
      while (travelled < length) {
        travelled += SHRUB_BAND_SPACING * (0.76 + rng() * 0.5);
        if (travelled >= length) break;
        const t = travelled / length;
        const base = { east: a.east + (b.east - a.east) * t, north: a.north + (b.north - a.north) * t };
        for (const side of [1, -1]) {
          // 两侧不同步：一侧密、一侧稀，留出草坪视野
          if (rng() < (side > 0 ? 0.42 : 0.62)) continue;
          const offset = path.width / 2 + 0.75 + rng() * 1.35;
          const candidate = {
            east: base.east + normal.east * side * offset,
            north: base.north + normal.north * side * offset,
          };
          if (!isShrubPositionValid(candidate, context)) continue;
          shrubs.push(makeShrub(candidate, rng, 'band'));
        }
      }
    }
  }
}

/** 沿水岸步道靠陆一侧成带布置灌木；不进水、不压步道 */
function buildWaterfrontShrubs(
  waterfront: WaterfrontPlan,
  context: Omit<ShrubContext, 'ring' | 'plazas' | 'paths'>,
  shrubs: ParkShrubPlan[],
  rng: () => number,
): void {
  const ring = waterfront.inner;
  if (ring.length < 3) return;
  let cx = 0;
  let cy = 0;
  for (const point of ring) {
    cx += point.east;
    cy += point.north;
  }
  cx /= ring.length;
  cy /= ring.length;
  for (let index = 0; index < ring.length; index += 1) {
    const next = (index + 1) % ring.length;
    if (!waterfront.enabled[index] || !waterfront.enabled[next]) continue;
    const a = ring[index];
    const b = ring[next];
    const length = Math.hypot(b.east - a.east, b.north - a.north);
    if (length < 1e-6) continue;
    const tangent = { east: (b.east - a.east) / length, north: (b.north - a.north) / length };
    let normal = { east: tangent.north, north: -tangent.east };
    const mid = { east: (a.east + b.east) / 2, north: (a.north + b.north) / 2 };
    // 法线朝向远离水体中心的一侧（陆侧）
    if (normal.east * (mid.east - cx) + normal.north * (mid.north - cy) < 0) {
      normal = { east: -normal.east, north: -normal.north };
    }
    let travelled = SHRUB_BAND_SPACING * 0.5;
    while (travelled < length) {
      const t = travelled / length;
      const base = { east: a.east + (b.east - a.east) * t, north: a.north + (b.north - a.north) * t };
      const offset = WALKWAY_WIDTH * 1.5 + 0.55 + rng() * 1.5;
      const candidate = { east: base.east + normal.east * offset, north: base.north + normal.north * offset };
      if (rng() > 0.45 && isShrubPositionValid(candidate, { ...context, ring: null, plazas: [], paths: [] })) {
        shrubs.push(makeShrub(candidate, rng, 'band'));
      }
      travelled += SHRUB_BAND_SPACING * (0.78 + rng() * 0.5);
    }
  }
}

/* ----------------------------- 岸线裁剪 ----------------------------- */

/** 顶点落在沙盘边界上的判定容限（米） */
const BOUNDARY_EPSILON = 1e-3;
/** 江面多边形重采样间距（米）：粗粒度岸线按此细分后驳岸 / 步道才能贴住地形 */
const RIVER_RESAMPLE_M = 12;

/**
 * Sutherland–Hodgman：把闭合环裁到 ±half 方框内。
 * 输出 `clipped` 标记落在方框边界上的顶点——这些点来自「假岸线」（江面被沙盘切断），
 * 驳岸与步道在这些点处断开，避免沿方框边缘立一堵墙。
 */
export function clipRingToBox(
  ring: readonly ParkPoint[],
  half: number,
): { points: ParkPoint[]; clipped: boolean[] } {
  const planes = [
    { key: 'east' as const, boundary: -half, sign: 1 },
    { key: 'east' as const, boundary: half, sign: -1 },
    { key: 'north' as const, boundary: -half, sign: 1 },
    { key: 'north' as const, boundary: half, sign: -1 },
  ];
  let points = ring.map((point) => ({ east: point.east, north: point.north }));
  let clipped = points.map(() => false);
  for (const plane of planes) {
    if (points.length === 0) break;
    const inside = (point: ParkPoint): boolean => (point[plane.key] - plane.boundary) * plane.sign >= 0;
    const nextPoints: ParkPoint[] = [];
    const nextClipped: boolean[] = [];
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const previous = points[(index - 1 + points.length) % points.length];
      const currentInside = inside(current);
      const previousInside = inside(previous);
      if (currentInside !== previousInside) {
        const from = previous[plane.key];
        const to = current[plane.key];
        const t = Math.abs(to - from) < 1e-9 ? 0 : (plane.boundary - from) / (to - from);
        nextPoints.push({
          east: previous.east + (current.east - previous.east) * t,
          north: previous.north + (current.north - previous.north) * t,
        });
        nextClipped.push(true);
      }
      if (currentInside) {
        nextPoints.push(current);
        nextClipped.push(clipped[index]);
      }
    }
    points = nextPoints;
    clipped = nextClipped;
  }
  // 原始顶点也可能正好压在方框边上（湘江沿 y=±2000 进出场），统一标记为裁剪点
  for (let index = 0; index < points.length; index += 1) {
    if (
      Math.abs(points[index].east) >= half - BOUNDARY_EPSILON ||
      Math.abs(points[index].north) >= half - BOUNDARY_EPSILON
    ) {
      clipped[index] = true;
    }
  }
  // 去掉连续重复点（裁剪后相邻边会产生重合顶点）
  const uniquePoints: ParkPoint[] = [];
  const uniqueClipped: boolean[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    const previous = uniquePoints[uniquePoints.length - 1];
    if (previous && Math.hypot(previous.east - point.east, previous.north - point.north) < 1e-6) {
      uniqueClipped[uniqueClipped.length - 1] = uniqueClipped[uniqueClipped.length - 1] || clipped[index];
      continue;
    }
    uniquePoints.push(point);
    uniqueClipped.push(clipped[index]);
  }
  while (uniquePoints.length > 1) {
    const first = uniquePoints[0];
    const last = uniquePoints[uniquePoints.length - 1];
    if (Math.hypot(first.east - last.east, first.north - last.north) >= 1e-6) break;
    uniquePoints.pop();
    uniqueClipped.pop();
  }
  return { points: uniquePoints, clipped: uniqueClipped };
}

/** 边长超过 maxSegment 的岸段等分加密；落在方框边界上的加密点继承裁剪标记 */
export function densifyRing(
  points: readonly ParkPoint[],
  clipped: readonly boolean[],
  maxSegment: number,
): { points: ParkPoint[]; clipped: boolean[] } {
  if (points.length < 3) return { points: [...points], clipped: [...clipped] };
  const outPoints: ParkPoint[] = [];
  const outClipped: boolean[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    outPoints.push({ east: current.east, north: current.north });
    outClipped.push(clipped[index]);
    const length = Math.hypot(next.east - current.east, next.north - current.north);
    if (length <= maxSegment) continue;
    const steps = Math.ceil(length / maxSegment);
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps;
      outPoints.push({
        east: current.east + (next.east - current.east) * t,
        north: current.north + (next.north - current.north) * t,
      });
      outClipped.push(clipped[index] && clipped[(index + 1) % points.length]);
    }
  }
  return { points: outPoints, clipped: outClipped };
}

/* ----------------------------- 驳岸 ----------------------------- */

function buildRevetment(
  water: WaterPolygon,
  width: number,
  halfExtent: number,
): WaterRevetmentPlan | null {
  const raw = flatToPoints(water.ring);
  if (raw.length < 3) return null;
  // 跨越沙盘边界的水面（湘江 / 咸嘉湖）先裁到方框内：假岸线标记为 clipped，
  // 渲染时在那一段断开，既不立墙也不把弯曲岸线切成直角
  const crossesBoundary = raw.some(
    (point) => Math.abs(point.east) > halfExtent - 8 || Math.abs(point.north) > halfExtent - 8,
  );
  let ring = raw;
  let clipped = raw.map(() => false);
  if (crossesBoundary) {
    const clippedRing = clipRingToBox(raw, halfExtent - 6);
    if (clippedRing.points.length < 4) return null;
    const densified = densifyRing(clippedRing.points, clippedRing.clipped, RIVER_RESAMPLE_M);
    ring = densified.points;
    clipped = densified.clipped;
  }
  const counterClockwise = signedArea(ring) > 0;
  const inner: ParkPoint[] = [];
  const outer: ParkPoint[] = [];
  const normals: ParkPoint[] = [];
  const keptClipped: boolean[] = [];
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
    normals.push({ east: nx, north: ny });
    keptClipped.push(clipped[index]);
  }
  if (inner.length < 3) return null;
  return {
    name: water.name ?? null,
    type: water.type ?? null,
    inner,
    outer,
    width,
    normals,
    clipped: keptClipped,
  };
}

/* ----------------------------- 水岸步道 ----------------------------- */

interface WaterfrontContext {
  roads: readonly RoadSegment[];
  buildings: readonly BuildingObstacle[];
  waterRings: readonly ParkPoint[][];
  halfExtent: number;
}

function isRoadClear(point: ParkPoint, roads: readonly RoadSegment[], clearance: number): boolean {
  // 道路多时走网格索引：查询半径盖住最宽道路的半宽 + 避让距离
  const candidates = nearbyRoadSegments(roads, point, clearance);
  for (const road of candidates) {
    if (
      distancePointToSegment(point.east, point.north, road.a.east, road.a.north, road.b.east, road.b.north) <
      road.width / 2 + clearance
    ) {
      return false;
    }
  }
  return true;
}

/** 步道 / 平台 / 芦苇的通用避让：道路、建筑、沙盘边界、其他水面 */
function isWaterfrontPointClear(
  point: ParkPoint,
  context: WaterfrontContext,
  options: { allowWater?: boolean; buildingMargin?: number; skipRoads?: boolean } = {},
): boolean {
  if (
    Math.abs(point.east) > context.halfExtent - 6 ||
    Math.abs(point.north) > context.halfExtent - 6
  ) {
    return false;
  }
  if (!options.skipRoads && !isRoadClear(point, context.roads, WALKWAY_CLEARANCE)) return false;
  if (distanceToBuildings(point, context.buildings, options.buildingMargin ?? WALKWAY_CLEARANCE) < (options.buildingMargin ?? WALKWAY_CLEARANCE)) {
    return false;
  }
  if (!options.allowWater) {
    if (pointInAnyPolygon(point, context.waterRings)) return false;
  }
  return true;
}

function buildWaterfront(
  water: WaterPolygon,
  revetment: WaterRevetmentPlan,
  context: WaterfrontContext,
  rng: () => number,
): WaterfrontPlan | null {
  const ring = flatToPoints(water.ring);
  if (ring.length < 3 || ringArea(ring) < WATERFRONT_MIN_AREA) return null;
  const inner = revetment.outer;
  const normals = revetment.normals.map((normal) => normalizeDirection(normal.east, normal.north));
  if (inner.length !== normals.length || inner.length < 3) return null;

  const outer = inner.map((point, index) => ({
    east: point.east + normals[index].east * WALKWAY_WIDTH,
    north: point.north + normals[index].north * WALKWAY_WIDTH,
  }));

  // 逐顶点判定可铺：道路 / 建筑 / 沙盘边界 / 水面遮挡处跳过，形成自然断口
  const enabled = outer.map((point, index) => {
    if (revetment.clipped[index]) return false;
    const mid = {
      east: point.east - normals[index].east * (WALKWAY_WIDTH / 2),
      north: point.north - normals[index].north * (WALKWAY_WIDTH / 2),
    };
    if (!isWaterfrontPointClear(point, context)) return false;
    if (!isWaterfrontPointClear(mid, context)) return false;
    // 岸线急折处内外缘会翻转，避免步道自交
    const previous = normals[(index - 1 + normals.length) % normals.length];
    const next = normals[(index + 1) % normals.length];
    if (previous.east * next.east + previous.north * next.north < 0.2) return false;
    return true;
  });

  if (!enabled.some(Boolean)) return null;
  // 栏杆只在江岸（river）布置：湖岸公园用石质压边，加栏杆会挡住亲水视线
  const railings: WaterRailingPlan[] = collectRailingRuns(inner, enabled, water.type === 'river').map(
    (points) => ({ points, offset: WALKWAY_OFFSET_M }),
  );
  const platforms: WaterPlatformPlan[] = [];
  const runs: { start: number; length: number }[] = [];
  const count = enabled.length;
  const anyDisabled = enabled.some((value) => !value);
  let index = 0;
  while (index < count) {
    if (!enabled[index]) {
      index += 1;
      continue;
    }
    if (anyDisabled && enabled[(index - 1 + count) % count]) {
      index += 1;
      continue;
    }
    let length = 0;
    while (length < count && enabled[(index + length) % count]) length += 1;
    runs.push({ start: index, length });
    index += length;
  }
  runs.sort((left, right) => right.length - left.length || left.start - right.start);

  for (const run of runs) {
    if (platforms.length >= 2) break;
    if (run.length < 2) continue;
    const centerIndex = (run.start + Math.floor(run.length / 2)) % count;
    const shore = inner[centerIndex];
    if (
      platforms.some(
        (platform) => Math.hypot(platform.center.east - shore.east, platform.center.north - shore.north) < 70,
      )
    ) {
      continue;
    }
    const normal = normals[centerIndex];
    const tangent = tangentAtIndex(inner, centerIndex);
    const landEdge = {
      east: shore.east + normal.east * WALKWAY_WIDTH,
      north: shore.north + normal.north * WALKWAY_WIDTH,
    };
    const waterEdge = {
      east: shore.east - normal.east * 5.8,
      north: shore.north - normal.north * 5.8,
    };
    const halfLength = 4.4;
    const points = [
      { east: landEdge.east + tangent.east * halfLength, north: landEdge.north + tangent.north * halfLength },
      { east: waterEdge.east + tangent.east * halfLength, north: waterEdge.north + tangent.north * halfLength },
      { east: waterEdge.east - tangent.east * halfLength, north: waterEdge.north - tangent.north * halfLength },
      { east: landEdge.east - tangent.east * halfLength, north: landEdge.north - tangent.north * halfLength },
    ];
    if (!points.every((point) => isWaterfrontPointClear(point, context, { allowWater: true }))) continue;
    // 平台必须真的探出水面，否则退化成岸边铺装
    const overWater = {
      east: waterEdge.east,
      north: waterEdge.north,
    };
    if (!pointInAnyPolygon(overWater, context.waterRings)) continue;
    platforms.push({
      center: { east: shore.east, north: shore.north },
      points,
      // 临水三边（p0→p1→p2→p3）拉栏杆，p3→p0 是靠岸一侧，留出入口
      rail: [points[0], points[1], points[2], points[3]],
    });
  }

  // 芦苇：沿可铺岸段成组分布，落在浅水区（水面内、离岸 0.6–5m）
  const reeds: ReedPlan[] = [];
  const shoreSamples: { point: ParkPoint; normal: ParkPoint; index: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    if (!enabled[i] || !enabled[(i + 1) % count]) continue;
    const nextIndex = (i + 1) % count;
    const a = inner[i];
    const b = inner[nextIndex];
    const segmentLength = Math.hypot(b.east - a.east, b.north - a.north);
    const steps = Math.max(1, Math.round(segmentLength / 6));
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      shoreSamples.push({
        point: { east: a.east + (b.east - a.east) * t, north: a.north + (b.north - a.north) * t },
        normal: {
          east: normals[i].east + (normals[nextIndex].east - normals[i].east) * t,
          north: normals[i].north + (normals[nextIndex].north - normals[i].north) * t,
        },
        index: i,
      });
    }
  }
  if (shoreSamples.length > 0) {
    // 每约 90m 岸线一组芦苇；大水面最多 14 组，平台旁再补一组
    const enabledLength = inner.reduce((total, point, index) => {
      const nextIndex = (index + 1) % count;
      if (!enabled[index] || !enabled[nextIndex]) return total;
      const next = inner[nextIndex];
      return total + Math.hypot(next.east - point.east, next.north - point.north);
    }, 0);
    const clusterCount = Math.max(1, Math.min(14, Math.round(enabledLength / 90)));
    const bases: { point: ParkPoint; normal: ParkPoint }[] = [];
    for (let cluster = 0; cluster < clusterCount; cluster += 1) {
      bases.push(shoreSamples[Math.floor(rng() * shoreSamples.length)]);
    }
    // 亲水平台两侧一定有芦苇，近景才成组
    for (const platform of platforms) {
      const shoreIndex = nearestPointIndex(inner, platform.center);
      bases.push({ point: inner[shoreIndex], normal: normals[shoreIndex] });
    }
    for (const base of bases) {
      const normal = normalizeDirection(base.normal.east, base.normal.north);
      const tangent = normalizeDirection(normal.north, -normal.east);
      const clumps = 10 + Math.floor(rng() * 8);
      for (let clump = 0; clump < clumps; clump += 1) {
        const along = (rng() * 2 - 1) * 7;
        // 从步道内缘（离岸 revetmentWidth）继续向水面推进 0.8–4m
        const outward = revetment.width + 0.8 + Math.pow(rng(), 0.8) * 3.2;
        const candidate = {
          east: base.point.east - normal.east * outward + tangent.east * along,
          north: base.point.north - normal.north * outward + tangent.north * along,
        };
        if (!pointInPolygon(candidate, ring)) continue;
        if (distanceToRing(candidate, ring) < 0.5) continue;
        if (!isWaterfrontPointClear(candidate, context, { allowWater: true, buildingMargin: 1.5 })) continue;
        reeds.push({
          east: candidate.east,
          north: candidate.north,
          height: 1.3 + rng() * 1.2,
          rotation: rng() * Math.PI,
          scale: 1.0 + rng() * 0.7,
        });
      }
    }
  }

  // 亲水平台栏杆跟着平台铺装走（基线与铺装同高），所以挂在平台计划里，由渲染侧按平台标高拉起来
  return {
    name: water.name ?? null,
    type: water.type ?? null,
    inner,
    outer,
    width: WALKWAY_WIDTH,
    enabled,
    reeds,
    platforms,
    railings,
  };
}

/**
 * 栏杆走向：把「连续可铺」的岸段串成折线（步道靠水一侧）。
 * 只有一整圈都可铺时首尾相接，否则在断口处断开，栏杆不会横穿路口。
 */
function collectRailingRuns(
  inner: readonly ParkPoint[],
  enabled: readonly boolean[],
  wanted: boolean,
): ParkPoint[][] {
  const runs: ParkPoint[][] = [];
  const count = Math.min(inner.length, enabled.length);
  if (!wanted || count < 3) return runs;
  const passable = (index: number): boolean => enabled[index] && enabled[(index + 1) % count];
  let start = -1;
  for (let index = 0; index < count; index += 1) {
    if (passable(index) && !passable((index - 1 + count) % count)) {
      start = index;
      break;
    }
  }
  if (start < 0) start = passable(0) ? 0 : -1;
  if (start < 0) return runs;
  let run: ParkPoint[] = [];
  for (let step = 0; step < count; step += 1) {
    const index = (start + step) % count;
    if (!passable(index)) {
      if (run.length > 1 && polylineLength(run) >= 12) runs.push(run);
      run = [];
      continue;
    }
    if (run.length === 0) run.push(inner[index]);
    run.push(inner[(index + 1) % count]);
  }
  if (run.length > 1 && polylineLength(run) >= 12) runs.push(run);
  return runs;
}

/** 步道接驳：优先接园路，其次接 40m 内的外部道路 */
function buildWaterfrontConnectors(
  waterfronts: readonly WaterfrontPlan[],
  parkPaths: readonly { points: readonly ParkPoint[] }[],
  context: WaterfrontContext,
  rng: () => number,
): ParkPathPlan[] {
  const connectors: ParkPathPlan[] = [];
  for (const waterfront of waterfronts) {
    const candidates = waterfront.inner
      .map((point, index) => ({ point, index }))
      .filter((entry) => waterfront.enabled[entry.index]);
    if (candidates.length === 0) continue;

    let best: { point: ParkPoint; target: ParkPoint; targetTangent: ParkPoint; distance: number } | null = null;
    for (const candidate of candidates) {
      for (const path of parkPaths) {
        const targetIndex = nearestPointIndex(path.points, candidate.point);
        const target = path.points[targetIndex];
        const distance = Math.hypot(target.east - candidate.point.east, target.north - candidate.point.north);
        if (distance < 6 || distance > WALKWAY_TO_PARK_MAX_M) continue;
        if (best && distance >= best.distance) continue;
        best = {
          point: candidate.point,
          target,
          targetTangent: tangentAtIndex(path.points, targetIndex),
          distance,
        };
      }
    }

    if (!best) {
      // 没有园路可接：接到最近的外部道路（环湖步道通常自带 footway）
      for (const candidate of candidates) {
        // 道路线段走网格索引：江岸 700+ 个候选点 × 8000 条线段是切城超时的主要来源
        for (const road of nearbyRoadSegments(context.roads, candidate.point, WALKWAY_TO_ROAD_MAX_M)) {
          const pair = closestSegmentPair(
            candidate.point,
            candidate.point,
            road.a,
            road.b,
          );
          const distance = Math.hypot(pair.b.east - candidate.point.east, pair.b.north - candidate.point.north);
          if (distance < 2 || distance > WALKWAY_TO_ROAD_MAX_M) continue;
          if (best && distance >= best.distance) continue;
          best = {
            point: candidate.point,
            target: pair.b,
            targetTangent: normalizeDirection(road.b.east - road.a.east, road.b.north - road.a.north),
            distance,
          };
        }
      }
    }
    if (!best) continue;

    const startIndex = nearestPointIndex(waterfront.inner, best.point);
    const curve = hermiteCurve(
      best.point,
      tangentAtIndex(waterfront.inner, startIndex),
      best.target,
      best.targetTangent,
      6,
      0.36,
    );
    // 长接驳段要求全程避开水面与建筑；短接口（<20m）由两端可铺点决定
    if (
      best.distance > 20 &&
      !curve.every(
        (point, index) =>
          index === 0 ||
          index === curve.length - 1 ||
          isWaterfrontPointClear(point, context, {
            allowWater: false,
            buildingMargin: 0,
            skipRoads: true,
          }),
      )
    ) {
      continue;
    }
    connectors.push({ points: curve, width: 3.2 + rng() * 0.6, kind: 'connector' });
  }
  return connectors;
}

/* ----------------------------- 桥头衔接 ----------------------------- */

/** 只有面积够大的水面才按「江」处理桥头（小水塘不接桥） */
const BRIDGE_WATER_MIN_AREA = 20000;
/** 参与桥头衔接的道路等级：主干 / 次干（支路桥没有桥头广场） */
const BRIDGE_ROAD_CLASSES = new Set(['primary', 'secondary']);
/** 桥梁跨越宽度下限（米）：低于此值视为路口压到水面，不做桥头 */
const BRIDGE_MIN_SPAN_M = 40;
/** 两端桥头去重距离（米）：同名道路常有正反两段 */
const BRIDGE_HEAD_DEDUPE_M = 30;
/** 桥头铺装半径（米） */
const BRIDGE_HEAD_RADIUS_M = 6.2;
/** 桥头到滨江步道的最大接驳距离（米） */
const BRIDGE_HEAD_TO_WALKWAY_M = 110;

/** 折线两端各沿切线延长 extra 米（桥面数据常常止于水面，要靠延长线找岸） */
function extendPolyline(points: readonly ParkPoint[], extra: number): ParkPoint[] {
  const copies = points.map((point) => ({ east: point.east, north: point.north }));
  if (copies.length < 2) return copies;
  const start = copies[0];
  const second = copies[1];
  const end = copies[copies.length - 1];
  const previous = copies[copies.length - 2];
  const startDirection = normalizeDirection(start.east - second.east, start.north - second.north);
  const endDirection = normalizeDirection(end.east - previous.east, end.north - previous.north);
  return [
    { east: start.east + startDirection.east * extra, north: start.north + startDirection.north * extra },
    ...copies,
    { east: end.east + endDirection.east * extra, north: end.north + endDirection.north * extra },
  ];
}

/** 两条线段的交点（不含平行 / 端点外的情形） */
function segmentIntersection(
  a0: ParkPoint,
  a1: ParkPoint,
  b0: ParkPoint,
  b1: ParkPoint,
): ParkPoint | null {
  const rx = a1.east - a0.east;
  const ry = a1.north - a0.north;
  const sx = b1.east - b0.east;
  const sy = b1.north - b0.north;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-9) return null;
  const t = ((b0.east - a0.east) * sy - (b0.north - a0.north) * sx) / denominator;
  const u = ((b0.east - a0.east) * ry - (b0.north - a0.north) * rx) / denominator;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { east: a0.east + rx * t, north: a0.north + ry * t };
}

/**
 * 折线与闭合水面的交点，按路径顺序返回。
 * 用线段求交而不是顶点内外翻转：桥面道路常是一条两点直线，两端都在岸上，
 * 翻转法根本采不到中间的过江段（株洲大桥 / 天元大桥就是这样）。
 */
function ringCrossings(points: readonly ParkPoint[], ring: readonly ParkPoint[]): ParkPoint[] {
  const crossings: ParkPoint[] = [];
  if (points.length < 2 || ring.length < 3) return crossings;
  for (let index = 0; index + 1 < points.length; index += 1) {
    for (let edge = 0; edge < ring.length; edge += 1) {
      const hit = segmentIntersection(
        points[index],
        points[index + 1],
        ring[edge],
        ring[(edge + 1) % ring.length],
      );
      if (!hit) continue;
      // 经过岸线顶点时相邻两条边会撞出同一个交点，按 1m 去重
      if (crossings.some((item) => Math.hypot(item.east - hit.east, item.north - hit.north) < 1)) continue;
      crossings.push(hit);
      if (crossings.length >= 4) return crossings;
    }
  }
  return crossings;
}

/**
 * 桥头衔接：跨江主 / 次干桥的两端各补一块桥头铺装，并用一条接驳段连到最近的滨江步道点。
 * 桥面本身是精模，这里只负责「桥头落地 + 步道接入」，不加任何新 draw call。
 */
function buildBridgeHeads(
  roads: readonly RoadObstacle[],
  waterRings: readonly ParkPoint[][],
  waterfronts: readonly WaterfrontPlan[],
  context: WaterfrontContext,
  connectors: ParkPathPlan[],
): BridgeHeadPlan[] {
  const heads: BridgeHeadPlan[] = [];
  const bigRings = waterRings.filter((ring) => ringArea(ring) >= BRIDGE_WATER_MIN_AREA);
  if (bigRings.length === 0 || waterfronts.length === 0) return heads;

  for (const road of roads) {
    if (!road.name || !road.name.includes('桥')) continue;
    if (!BRIDGE_ROAD_CLASSES.has(road.roadClass)) continue;
    const path = flatToPoints(road.path);
    if (path.length < 2) continue;
    const extended = extendPolyline(path, 600);
    for (const ring of bigRings) {
      const crossings = ringCrossings(extended, ring);
      if (crossings.length !== 2) continue;
      const span = Math.hypot(
        crossings[1].east - crossings[0].east,
        crossings[1].north - crossings[0].north,
      );
      if (span < BRIDGE_MIN_SPAN_M) continue;
      crossings.forEach((crossing, crossingIndex) => {
        const other = crossings[1 - crossingIndex];
        const outward = normalizeDirection(crossing.east - other.east, crossing.north - other.north);
        const center = {
          east: crossing.east + outward.east * (road.width / 2 + 3.4),
          north: crossing.north + outward.north * (road.width / 2 + 3.4),
        };
        const duplicated = heads.some(
          (head) =>
            Math.hypot(head.center.east - center.east, head.center.north - center.north) < BRIDGE_HEAD_DEDUPE_M,
        );
        if (duplicated) return;
        const rng = createRng(hashString(`bridge-head|${road.name}|${crossingIndex}|${Math.round(crossing.east)}`));
        const points = makeCircle(center, BRIDGE_HEAD_RADIUS_M, 8, rng, 0.05);
        // 桥头铺装必须整体落在岸上：不进水面、不压建筑、不出沙盘
        const onLand = points.every((point) => {
          if (Math.abs(point.east) > context.halfExtent - 10 || Math.abs(point.north) > context.halfExtent - 10) {
            return false;
          }
          if (pointInAnyPolygon(point, context.waterRings)) return false;
          // distanceToBuildings 在给定上限内返回最小距离（没有邻近建筑时返回上限值），这里用 >= 判定
          return distanceToBuildings(point, context.buildings, 1.2) >= 1.2;
        });
        if (!onLand) return;

        // 接驳段：桥头铺装 → 最近的滨江步道点
        let best: { waterfront: WaterfrontPlan; index: number; distance: number } | null = null;
        for (const waterfront of waterfronts) {
          for (let index = 0; index < waterfront.inner.length; index += 1) {
            if (!waterfront.enabled[index]) continue;
            const target = waterfront.inner[index];
            const distance = Math.hypot(target.east - center.east, target.north - center.north);
            if (distance < 3 || distance > BRIDGE_HEAD_TO_WALKWAY_M) continue;
            if (best && distance >= best.distance) continue;
            best = { waterfront, index, distance };
          }
        }
        let railingPlan: WaterRailingPlan | null = null;
        if (best) {
          const target = best.waterfront.inner[best.index];
          const curve = hermiteCurve(
            center,
            outward,
            target,
            tangentAtIndex(best.waterfront.inner, best.index),
            6,
            0.32,
          );
          const clear = curve.every(
            (point, index) =>
              index === 0 ||
              index === curve.length - 1 ||
              isWaterfrontPointClear(point, context, {
                allowWater: false,
                buildingMargin: 0,
                skipRoads: true,
              }),
          );
          if (clear) {
            connectors.push({ points: curve, width: 3.4, kind: 'connector' });
            // 桥头临水一侧（铺装靠水半圈顶点）拉栏杆
            const waterSide: number[] = [];
            points.forEach((point, index) => {
              const along =
                (point.east - center.east) * outward.east + (point.north - center.north) * outward.north;
              if (along < -BRIDGE_HEAD_RADIUS_M * 0.25) waterSide.push(index);
            });
            if (waterSide.length > 1) {
              // 取连续弧：从最大缺口之后开始，避免折线横跨铺装
              const sides = points.length;
              let startAt = 0;
              let largestGap = -1;
              for (let index = 0; index < waterSide.length; index += 1) {
                const gap =
                  (waterSide[(index + 1) % waterSide.length] - waterSide[index] + sides) % sides;
                if (gap > largestGap) {
                  largestGap = gap;
                  startAt = (index + 1) % waterSide.length;
                }
              }
              const ordered = waterSide
                .slice(startAt)
                .concat(waterSide.slice(0, startAt))
                .map((index) => points[index]);
              railingPlan = { points: ordered, offset: BRIDGE_HEAD_OFFSET_M };
            }
          }
        }
        heads.push({ name: road.name ?? '', center, points, railing: railingPlan });
      });
    }
  }
  return heads;
}


function polylineLength(points: readonly ParkPoint[]): number {
  let total = 0;
  for (let index = 0; index + 1 < points.length; index += 1) {
    total += Math.hypot(points[index + 1].east - points[index].east, points[index + 1].north - points[index].north);
  }
  return total;
}

/**
 * 支路分叉：从最长支路中段再分出一条岔路，终点落在离所有入口最远的边界点，
 * 形成自然的路网树状结构（而不是每条支路都从主环垂直长出来）。
 */
function buildForkBranch(
  mainRing: readonly ParkPoint[],
  loop: readonly ParkPoint[],
  paths: readonly ParkPathPlan[],
  entrances: readonly ParkEntrancePlan[],
  waterRings: readonly ParkPoint[][],
  buildings: readonly BuildingObstacle[],
  roads: readonly RoadSegment[],
  rng: () => number,
): ParkPathPlan | null {
  const parents = paths.filter((path) => path.kind === 'branch' && path.points.length >= 6);
  if (parents.length === 0) return null;
  let parent = parents[0];
  let parentLength = 0;
  for (const candidate of parents) {
    const length = polylineLength(candidate.points);
    if (length > parentLength) {
      parentLength = length;
      parent = candidate;
    }
  }
  if (parentLength < 70) return null;

  const forkIndex = Math.max(1, Math.min(parent.points.length - 2, Math.round((parent.points.length - 1) * 0.55)));
  const fork = parent.points[forkIndex];
  const forkTangent = normalizeDirection(
    parent.points[forkIndex + 1].east - parent.points[forkIndex - 1].east,
    parent.points[forkIndex + 1].north - parent.points[forkIndex - 1].north,
  );

  let boundary: ParkPoint | null = null;
  let best = 0;
  for (const candidate of mainRing) {
    const gap = entrances.reduce(
      (min, entrance) =>
        Math.min(
          min,
          Math.hypot(entrance.boundary.east - candidate.east, entrance.boundary.north - candidate.north),
        ),
      Number.POSITIVE_INFINITY,
    );
    if (gap < 50) continue;
    const distance = Math.hypot(candidate.east - fork.east, candidate.north - fork.north);
    if (distance > best) {
      best = distance;
      boundary = candidate;
    }
  }
  if (!boundary || best < 40) return null;

  const loopPoint = loop[nearestPointIndex(loop, boundary)];
  const endDirection = normalizeDirection(boundary.east - loopPoint.east, boundary.north - loopPoint.north);
  const curve = hermiteCurve(fork, forkTangent, boundary, endDirection, 7, 0.4);
  const valid = curve.every((point, index) => {
    // 终点落在公园边界上，pointInPolygon 不可靠：改用「离边界 < 0.5m」判定
    const onBoundary = index === curve.length - 1 && distanceToRing(point, mainRing) < 0.5;
    if (!onBoundary && !pointInPolygon(point, mainRing)) return false;
    if (pointInAnyPolygon(point, waterRings)) return false;
    if (buildings.length > 0 && distanceToBuildings(point, buildings, TREE_BUILDING_MARGIN) < TREE_BUILDING_MARGIN) return false;
    if (!isRoadClear(point, roads, 1.0)) return false;
    return true;
  });
  if (!valid) return null;
  return { points: curve, width: 3.1 + rng() * 1.2, kind: 'branch' };
}

/* ----------------------------- 主流程 ----------------------------- */

export function buildParkLayout(
  inputs: readonly ParkInput[],
  options: ParkLayoutOptions,
): ParkLayout {
  const minTrees = options.minTrees ?? 60;
  const maxTrees = options.maxTrees ?? 230;
  const revetmentWidth = options.revetmentWidth ?? 4;
  const halfExtent = options.halfExtent ?? 2000;
  const buildings = options.buildings ?? [];
  const roadSegments = buildRoadSegments(options.roads ?? []);
  const waterRings = (options.water ?? [])
    .map((water) => flatToPoints(water.ring))
    .filter((ring) => ring.length >= 3);

  const parks: ParkPlan[] = [];
  const shrubs: ParkShrubPlan[] = [];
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
    // 7m 重采样 + 4 轮大窗口平滑：直角折返被抹成连续圆弧
    loop = smoothClosedRing(resampleClosed(loop, 7), 4);
    const insideCheck = (point: ParkPoint): boolean =>
      pointInPolygon(point, mainRing) && distanceToRing(point, mainRing) > 1.5;
    if (loop.length < 3 || !loop.every(insideCheck)) {
      // 深凹角可能被平滑推进邻面：退回两轮 Chaikin 的保守版本
      loop = chaikinClosed(resampleClosed(offsetRingInward(mainRing, loopInset * 0.9), 10), 2);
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
        const loopIndex = nearestPointIndex(loop, boundary);
        const nearest = loop[loopIndex];
        const outward = normalizeDirection(boundary.east - nearest.east, boundary.north - nearest.north);
        const curve = hermiteCurve(nearest, tangentAtIndex(loop, loopIndex), boundary, outward, 8);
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
          const inward = { east: -outward.east, north: -outward.north };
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
    const parkBuildings = buildings.filter((building) => {
      const parkBox = bboxOf(mainRing);
      return (
        building.east > parkBox.minEast - 40 &&
        building.east < parkBox.maxEast + 40 &&
        building.north > parkBox.minNorth - 40 &&
        building.north < parkBox.maxNorth + 40
      );
    });
    // 一棵支路再分叉，路网从「主环 + 放射支路」长成树状
    const fork = buildForkBranch(
      mainRing,
      loop,
      paths,
      entrances,
      waterRings,
      parkBuildings,
      roadsNearRing(mainRing, roadSegments, 40),
      rng,
    );
    if (fork) paths.push(fork);
    pathTotal += paths.length;

    const pathLines = paths.map((path) => path.points);
    const targetTrees = Math.max(
      minTrees,
      Math.min(
        maxTrees,
        Math.round(rings.reduce((sum, ring) => sum + ringArea(ring), 0) / TREE_AREA_PER_TREE),
      ),
    );
    const fragmentWeights = fragments.map((fragment) => (ringArea(fragment.ring) >= 700 ? ringArea(fragment.ring) : 0));
    const weightTotal = fragmentWeights.reduce((sum, value) => sum + value, 0) || 1;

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
        waterReach: revetmentWidth + WALKWAY_WIDTH,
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
        waterReach: revetmentWidth + WALKWAY_WIDTH,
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

    // 灌木带：只贴主环路与支路两侧，草坪中间留空
    buildPathShrubs(
      {
        ring: mainRing,
        paths: paths.map((path) => ({ points: path.points, width: path.width })),
        plazas,
        buildings: parkBuildings,
        water: waterRings,
        waterReach: revetmentWidth + WALKWAY_WIDTH,
        roads: roadsNearRing(mainRing, roadSegments),
      },
      shrubs,
      createRng(seed ^ 0x3c6ef372),
    );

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
  const waterfronts: WaterfrontPlan[] = [];
  const waterfrontContext: WaterfrontContext = {
    roads: roadSegments,
    buildings,
    waterRings,
    halfExtent,
  };
  (options.water ?? []).forEach((water, index) => {
    const revetment = buildRevetment(water, revetmentWidth, halfExtent);
    if (!revetment) return;
    revetments.push(revetment);
    const waterfront = buildWaterfront(
      water,
      revetment,
      waterfrontContext,
      createRng(hashString(`water|${options.cityId}|${index}|${water.name ?? ''}`)),
    );
    if (waterfront) waterfronts.push(waterfront);
  });

  const parkPaths = parks.flatMap((park) => park.paths.map((path) => ({ points: path.points })));
  // 灌木带：水岸步道靠陆一侧
  waterfronts.forEach((waterfront, index) => {
    buildWaterfrontShrubs(
      waterfront,
      {
        buildings,
        water: waterRings,
        waterReach: revetmentWidth + WALKWAY_WIDTH,
        roads: roadSegments,
      },
      shrubs,
      createRng(hashString(`water-shrub|${options.cityId}|${index}`)),
    );
  });
  const connectors = buildWaterfrontConnectors(
    waterfronts,
    parkPaths,
    waterfrontContext,
    createRng(hashString(`water-connector|${options.cityId}`)),
  );
  // 桥头：跨江桥两端补铺装，并把桥头接进滨江步道（接驳段写回 connectors）
  const bridgeHeads = buildBridgeHeads(
    options.roads ?? [],
    waterRings,
    waterfronts,
    waterfrontContext,
    connectors,
  );

  let walkwayMeters = 0;
  let platformTotal = 0;
  let reedTotal = 0;
  for (const waterfront of waterfronts) {
    for (let index = 0; index < waterfront.inner.length; index += 1) {
      if (!waterfront.enabled[index] || !waterfront.enabled[(index + 1) % waterfront.inner.length]) continue;
      const current = waterfront.inner[index];
      const next = waterfront.inner[(index + 1) % waterfront.inner.length];
      walkwayMeters += Math.hypot(next.east - current.east, next.north - current.north);
    }
    platformTotal += waterfront.platforms.length;
    reedTotal += waterfront.reeds.length;
  }

  let railingCount = 0;
  let railingMeters = 0;
  for (const waterfront of waterfronts) {
    for (const run of waterfront.railings) {
      railingCount += 1;
      railingMeters += polylineLength(run.points);
    }
    for (const platform of waterfront.platforms) {
      if (platform.rail.length < 2) continue;
      railingCount += 1;
      railingMeters += polylineLength(platform.rail);
    }
  }
  for (const head of bridgeHeads) {
    if (!head.railing || head.railing.points.length < 2) continue;
    railingCount += 1;
    railingMeters += polylineLength(head.railing.points);
  }

  const speciesCounts = [0, 0, 0, 0, 0];
  for (const park of parks) {
    for (const tree of park.trees) speciesCounts[tree.species] += 1;
  }
  // 第 5 类矮灌木既是树型也是灌木层实例，计入灌木总数
  const shrubCount = shrubs.reduce((sum, shrub) => sum + (shrub.kind === 'band' ? 1 : 0), 0) + speciesCounts[4];

  return {
    cityId: options.cityId,
    parks,
    revetments,
    waterfronts,
    connectors,
    bridgeHeads,
    shrubs,
    treeCount: treeTotal,
    shrubCount,
    speciesCounts,
    pathCount: pathTotal,
    plazaCount: plazaTotal,
    patchCount: patchTotal,
    walkwayCount: waterfronts.length,
    walkwayMeters,
    reedCount: reedTotal,
    platformCount: platformTotal,
    railingCount,
    railingMeters,
    signature: hashString(
      [
        ...signatureParts,
        ...waterfronts.map((item) => `${item.name ?? 'water'}:${item.enabled.filter(Boolean).length}`),
        `bridge:${bridgeHeads.length}:rail:${Math.round(railingMeters)}`,
      ]
        .join('|'),
    ).toString(16),
  };
}
