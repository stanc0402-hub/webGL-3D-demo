import * as THREE from 'three';
import { BUILDING_FLAGS, type BuildingRecord, type RoadFeature } from '../assets/schema';
import type { CityId } from '../cities';
import type { LocalEnuFrame } from '../geo/enu';
import type { PoiFileEntry } from '../poi/poiFile';
import {
  BUILDING_LOD,
  buildingNearAlpha,
  quantizeBuildingAlpha,
} from './buildingLod';
import { WATER_LEVEL_M } from './palette';

/**
 * 两城地标精模（程序化生成，不引入外部模型文件）。
 *
 * 设计约束：
 * - 展示模式地标常驻可见（远档也保持不透明，占位体块让位，不出现透明消失）；
 *   标准模式仍按 410–560m 近档曲线淡入，远档用建筑数据里的占位体块。
 * - 同城全部地标合并成 1 个 BufferGeometry / 1 次 draw call，逐地标 alpha 写顶点色 A 通道。
 * - 顶点色 rgba，A 通道由场景每帧按「相机到地标（桥取线段）距离」写 64 档量化 alpha。
 * - 塔高 293m（神农塔，含塔身分层 / 塔檐 / 185m 观景层 / 塔刹）；
 *   桥型按真实结构区分：株洲大桥双箱连续梁、天元大桥三塔部分斜拉、橘子洲大桥双曲拱。
 */

export type LandmarkKind = 'tower' | 'bridge' | 'pavilion';
export type BridgeVariant = 'girder' | 'cable' | 'arch';

export interface LandmarkDefinition {
  id: string;
  kind: LandmarkKind;
  titleZh: string;
  /** ENU 东向 / 北向锚点（桥为跨度中点） */
  east: number;
  north: number;
  /** 绕 +Y 偏航角：局部 +X 指向桥轴，塔 / 楼阁用于摆正朝向 */
  yaw: number;
  /** 桥长（局部 +X），米 */
  length?: number;
  /** 桥面全宽，米 */
  width?: number;
  /** 桥面顶高程（绝对 Y），米 */
  deckTopY?: number;
  variant?: BridgeVariant;
  /** 近档距离按线段而不是单点计算（长桥用） */
  segment?: { eastA: number; northA: number; eastB: number; northB: number };
  /** 近档时要隐藏的占位建筑记录下标 */
  placeholderBuildingId?: number | null;
  /** 塔 / 楼阁总高，米 */
  height?: number;
}

export interface LandmarkBuildInput {
  cityId: CityId;
  roads: readonly RoadFeature[];
  buildings: readonly BuildingRecord[];
  poiFile: readonly PoiFileEntry[] | null;
  frame: Pick<LocalEnuFrame, 'toEnu'>;
  /** 场景坐标（x=东，z=南）处地形高程 */
  heightAt: (x: number, z: number) => number;
  landmarkBuildingId: number | null;
}

export interface LandmarkRange {
  id: string;
  /** 起始顶点（不是 float 下标） */
  start: number;
  count: number;
  /** 该地标在索引缓冲里的起始下标（拾取时用 drawRange 限定求交范围） */
  indexStart: number;
  indexCount: number;
}

export interface LandmarkGeometryResult {
  geometry: THREE.BufferGeometry;
  ranges: LandmarkRange[];
  vertices: number;
  triangles: number;
}

export interface LandmarkItemStats {
  id: string;
  kind: LandmarkKind;
  distance: number;
  alpha: number;
  visible: boolean;
}

export interface LandmarkStats {
  count: number;
  visible: number;
  drawCalls: number;
  /** 合并几何总三角形数（近档全景时 1 次 draw call 的全部三角形） */
  triangles: number;
  maxAlpha: number;
  hiddenPlaceholders: number;
  items: LandmarkItemStats[];
}

export const EMPTY_LANDMARK_STATS: LandmarkStats = {
  count: 0,
  visible: 0,
  drawCalls: 0,
  triangles: 0,
  maxAlpha: 0,
  hiddenPlaceholders: 0,
  items: [],
};

/* ------------------------------------------------------------------ *
 * 定义派生：只使用现有资产（道路折线 / POI 文件 / 建筑记录）
 * ------------------------------------------------------------------ */

interface Point2 {
  east: number;
  north: number;
}

function distance(a: Point2, b: Point2): number {
  return Math.hypot(a.east - b.east, a.north - b.north);
}

function pathLength(path: readonly number[]): number {
  let total = 0;
  for (let i = 0; i + 3 < path.length; i += 2) {
    total += Math.hypot(path[i + 2] - path[i], path[i + 3] - path[i + 1]);
  }
  return total;
}

/**
 * 同名桥可能有上下行两条折线。取最长的一条为基准，把端点相近的另一条
 * 反向对齐后做平均，得到桥轴中心线；只有单条时直接使用。
 */
export function bridgeCenterline(
  roads: readonly RoadFeature[],
  name: string,
): { start: Point2; end: Point2 } | null {
  const paths = roads
    .filter((road) => road.name === name && road.path.length >= 4)
    .map((road) => road.path);
  if (paths.length === 0) return null;

  const base = paths.reduce((best, path) => (pathLength(path) > pathLength(best) ? path : best));
  const baseStart: Point2 = { east: base[0], north: base[1] };
  const baseEnd: Point2 = {
    east: base[base.length - 2],
    north: base[base.length - 1],
  };

  const aligned: { start: Point2; end: Point2 }[] = [];
  for (const path of paths) {
    let start: Point2 = { east: path[0], north: path[1] };
    let end: Point2 = { east: path[path.length - 2], north: path[path.length - 1] };
    // 端点反了就翻转，保证所有折线同向
    if (distance(start, baseStart) > distance(end, baseStart)) {
      const swap = start;
      start = end;
      end = swap;
    }
    if (distance(start, baseStart) > 60 || distance(end, baseEnd) > 60) continue;
    aligned.push({ start, end });
  }
  if (aligned.length === 0) aligned.push({ start: baseStart, end: baseEnd });

  const start = aligned.reduce(
    (sum, item) => ({ east: sum.east + item.start.east, north: sum.north + item.start.north }),
    { east: 0, north: 0 },
  );
  const end = aligned.reduce(
    (sum, item) => ({ east: sum.east + item.end.east, north: sum.north + item.end.north }),
    { east: 0, north: 0 },
  );
  return {
    start: { east: start.east / aligned.length, north: start.north / aligned.length },
    end: { east: end.east / aligned.length, north: end.north / aligned.length },
  };
}

/** 桥面顶高程：保证水面净空，同时在东岸高地附近抬桥，避免桥面钻进山体 */
export function bridgeDeckTop(
  variant: BridgeVariant,
  start: Point2,
  end: Point2,
  heightAt: (x: number, z: number) => number,
): number {
  const clearance = variant === 'arch' ? 18 : variant === 'cable' ? 16 : 14;
  const endGround = Math.max(
    heightAt(start.east, -start.north),
    heightAt(end.east, -end.north),
  );
  return Math.max(WATER_LEVEL_M + clearance, endGround + 5);
}

function nearestBuildingId(
  buildings: readonly BuildingRecord[],
  east: number,
  north: number,
  radius: number,
): number | null {
  let bestId: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  buildings.forEach((record, id) => {
    if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) return;
    const value = Math.hypot(record.x - east, record.z + north);
    if (value < bestDistance) {
      bestDistance = value;
      bestId = id;
    }
  });
  return bestId !== null && bestDistance <= radius ? bestId : null;
}

function bridgeDefinition(
  roads: readonly RoadFeature[],
  heightAt: (x: number, z: number) => number,
  id: string,
  name: string,
  variant: BridgeVariant,
  width: number,
): LandmarkDefinition | null {
  const line = bridgeCenterline(roads, name);
  if (!line) return null;
  const length = distance(line.start, line.end);
  if (!Number.isFinite(length) || length < 40) return null;
  const dEast = line.end.east - line.start.east;
  const dNorth = line.end.north - line.start.north;
  return {
    id,
    kind: 'bridge',
    titleZh: name,
    east: (line.start.east + line.end.east) / 2,
    north: (line.start.north + line.end.north) / 2,
    yaw: Math.atan2(dNorth, dEast),
    length,
    width,
    variant,
    deckTopY: bridgeDeckTop(variant, line.start, line.end, heightAt),
    segment: {
      eastA: line.start.east,
      northA: line.start.north,
      eastB: line.end.east,
      northB: line.end.north,
    },
    placeholderBuildingId: null,
  };
}

/**
 * 两城地标清单：
 * - 株洲：神农塔（ENU 原点附近的地标建筑记录）+ 株洲大桥 + 天元大桥；
 * - 长沙：从现有 POI 中选橘子洲大桥（双曲拱）与杜甫江阁（仿唐楼阁）。
 */
export function buildLandmarkDefinitions(input: LandmarkBuildInput): LandmarkDefinition[] {
  const definitions: LandmarkDefinition[] = [];

  if (input.cityId === 'zhuzhou') {
    const record =
      input.landmarkBuildingId === null ? undefined : input.buildings[input.landmarkBuildingId];
    const east = record?.x ?? 0;
    const north = record ? -record.z : 0;
    definitions.push({
      id: 'zz-shennong-tower',
      kind: 'tower',
      titleZh: '神农塔',
      east,
      north,
      yaw: record?.rotation ?? 0,
      height: 293,
      placeholderBuildingId: input.landmarkBuildingId,
    });
    const zhu = bridgeDefinition(
      input.roads,
      input.heightAt,
      'zz-zhuzhou-bridge',
      '株洲大桥',
      'girder',
      20,
    );
    if (zhu) definitions.push(zhu);
    const tianyuan = bridgeDefinition(
      input.roads,
      input.heightAt,
      'zz-tianyuan-bridge',
      '天元大桥',
      'cable',
      28,
    );
    if (tianyuan) definitions.push(tianyuan);
    return definitions;
  }

  const entry = input.poiFile?.find((item) => item.id === 'cs-dufu-pavilion');
  if (entry) {
    const enu = input.frame.toEnu({ lon: entry.lon, lat: entry.lat });
    definitions.push({
      id: 'cs-dufu-pavilion',
      kind: 'pavilion',
      titleZh: entry.titleZh,
      east: enu.east,
      north: enu.north,
      // 主阁东西两面均为正面朝向：局部 X（面宽）转到南北向
      yaw: Math.PI / 2,
      height: 32,
      placeholderBuildingId: nearestBuildingId(input.buildings, enu.east, enu.north, 30),
    });
  }
  const juzizhou = bridgeDefinition(
    input.roads,
    input.heightAt,
    'cs-juzizhou-bridge',
    '橘子洲大桥',
    'arch',
    20,
  );
  if (juzizhou) definitions.push(juzizhou);
  return definitions;
}

/* ------------------------------------------------------------------ *
 * LOD 距离 / alpha（纯函数，便于单测）
 * ------------------------------------------------------------------ */

function distanceToSegment(
  east: number,
  north: number,
  ax: number,
  an: number,
  bx: number,
  bn: number,
): number {
  const dx = bx - ax;
  const dn = bn - an;
  const lengthSq = dx * dx + dn * dn;
  if (lengthSq < 1e-9) return Math.hypot(east - ax, north - an);
  const t = Math.max(0, Math.min(1, ((east - ax) * dx + (north - an) * dn) / lengthSq));
  return Math.hypot(east - (ax + dx * t), north - (an + dn * t));
}

/** 相机到地标的最短距离：桥取到桥轴线段，其余取到锚点 */
export function landmarkDistance(
  definition: LandmarkDefinition,
  cameraEast: number,
  cameraNorth: number,
): number {
  const segment = definition.segment;
  if (segment) {
    return distanceToSegment(
      cameraEast,
      cameraNorth,
      segment.eastA,
      segment.northA,
      segment.eastB,
      segment.northB,
    );
  }
  return Math.hypot(cameraEast - definition.east, cameraNorth - definition.north);
}

/**
 * 合并几何顶点下标 → 地标 id。
 * 拾取时先用索引缓冲把 faceIndex 换成顶点下标，再按地标的连续顶点区间反查。
 */
export function landmarkIdAtVertex(
  ranges: readonly Pick<LandmarkRange, 'id' | 'start' | 'count'>[],
  vertexIndex: number,
): string | null {
  if (!Number.isInteger(vertexIndex) || vertexIndex < 0) return null;
  for (const range of ranges) {
    if (vertexIndex >= range.start && vertexIndex < range.start + range.count) {
      return range.id;
    }
  }
  return null;
}

/** 展示标签名与地标名不一致时的别名（神农城标签对应神农塔） */
export const LANDMARK_LABEL_ALIASES: Readonly<Record<string, string>> = {
  神农城: 'zz-shennong-tower',
};

export interface LandmarkLabelPoint {
  name: string;
}

/**
 * 展示标签 → 地标：先按名称精确匹配（株洲大桥 / 杜甫江阁 等），
 * 名称不同时查别名（神农城 → 神农塔）。不做距离兜底，避免旁边的公园 / 邮局
 * 标签被误当成地标点击入口。
 */
export function resolveLandmarkForLabel(
  definitions: readonly LandmarkDefinition[],
  label: LandmarkLabelPoint,
): LandmarkDefinition | null {
  const exact = definitions.find((definition) => definition.titleZh === label.name);
  if (exact) return exact;
  const aliasId = LANDMARK_LABEL_ALIASES[label.name];
  if (!aliasId) return null;
  return definitions.find((definition) => definition.id === aliasId) ?? null;
}

/**
 * 聚焦目标高度：塔取 55% 塔高、楼阁取半高、桥取桥面上方 10m，
 * 让 600m 机位把塔身 / 桥面放在画面中心，而不是只看地基。
 */
export function landmarkFocusTargetY(
  definition: LandmarkDefinition,
  groundY: number,
): number {
  if (definition.kind === 'tower') {
    return groundY + (definition.height ?? 200) * 0.55;
  }
  if (definition.kind === 'pavilion') {
    return groundY + (definition.height ?? 32) * 0.5;
  }
  if (definition.kind === 'bridge') {
    return (definition.deckTopY ?? groundY + 15) + 10;
  }
  return groundY + 20;
}

/** 近档 alpha：与建筑 LOD 同一条 410–560m 曲线，64 档量化 */
export function landmarkAlpha(
  distance: number,
  nearDistanceMeters: number = BUILDING_LOD.nearDistanceMeters,
  enabled = true,
): number {
  if (!enabled) return 1;
  return quantizeBuildingAlpha(buildingNearAlpha(distance, nearDistanceMeters));
}

/**
 * 展示模式地标不透明度下限：全景 12km 处也要实体可见，
 * 不允许淡出成 0（占位体块随 alpha > 0.98 让位，不会和精模重复渲染）。
 */
export const LANDMARK_DISPLAY_MIN_ALPHA = 1;

/**
 * 按模式取地标 alpha：
 * - 展示模式：常驻 1，远档也能看见并参与拾取 / 悬停；
 * - 标准模式：沿用建筑近档曲线，保持原有「近档淡入、远档占位体块」行为。
 */
export function landmarkAlphaForMode(
  distance: number,
  nearDistanceMeters: number,
  enabled: boolean,
  displayActive: boolean,
): number {
  const alpha = landmarkAlpha(distance, nearDistanceMeters, enabled);
  return displayActive ? Math.max(alpha, LANDMARK_DISPLAY_MIN_ALPHA) : alpha;
}

/* ------------------------------------------------------------------ *
 * 几何构建
 * ------------------------------------------------------------------ */

type Vec3 = [number, number, number];

const COLOR_CACHE = new Map<number, Vec3>();

/** sRGB 8bit → 线性空间（three.js 顶点色口径） */
function linearColor(hex: number): Vec3 {
  const cached = COLOR_CACHE.get(hex);
  if (cached) return cached;
  const color = new THREE.Color(hex);
  const value: Vec3 = [color.r, color.g, color.b];
  COLOR_CACHE.set(hex, value);
  return value;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** 局部坐标累加器：所有面独立顶点，法线由三角面直接算，保证硬边 */
class Shell {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];

  private push(point: Vec3, normal: Vec3, color: Vec3): number {
    this.positions.push(point[0], point[1], point[2]);
    this.normals.push(normal[0], normal[1], normal[2]);
    this.colors.push(color[0], color[1], color[2], 0);
    return this.positions.length / 3 - 1;
  }

  tri(a: Vec3, b: Vec3, c: Vec3, hex: number): void {
    const c1: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const c2: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = normalize(cross(c1, c2));
    const color = linearColor(hex);
    const ia = this.push(a, normal, color);
    const ib = this.push(b, normal, color);
    const ic = this.push(c, normal, color);
    this.indices.push(ia, ib, ic);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, hex: number): void {
    const c1: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const c2: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = normalize(cross(c1, c2));
    const color = linearColor(hex);
    const ia = this.push(a, normal, color);
    const ib = this.push(b, normal, color);
    const ic = this.push(c, normal, color);
    const id = this.push(d, normal, color);
    this.indices.push(ia, ib, ic, ia, ic, id);
  }

  /** 轴对齐盒体（局部坐标） */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, hex: number): void {
    const x0 = cx - sx / 2;
    const x1 = cx + sx / 2;
    const y0 = cy - sy / 2;
    const y1 = cy + sy / 2;
    const z0 = cz - sz / 2;
    const z1 = cz + sz / 2;
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], hex); // +X
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], hex); // -X
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], hex); // +Y
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], hex); // -Y
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], hex); // +Z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], hex); // -Z
  }

  /** 绕 Y 的棱柱 / 圆台；segments=4 且 theta0=π/4 即正方形攒尖顶 */
  prism(
    cx: number,
    y0: number,
    cz: number,
    radiusBottom: number,
    radiusTop: number,
    height: number,
    segments: number,
    hex: number,
    theta0 = 0,
    caps = true,
  ): void {
    const top = y0 + height;
    const bottomRing: Vec3[] = [];
    const topRing: Vec3[] = [];
    for (let i = 0; i < segments; i += 1) {
      const angle = theta0 + (i / segments) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      bottomRing.push([cx + radiusBottom * cos, y0, cz + radiusBottom * sin]);
      topRing.push([cx + radiusTop * cos, top, cz + radiusTop * sin]);
    }
    for (let i = 0; i < segments; i += 1) {
      const next = (i + 1) % segments;
      this.quad(bottomRing[next], bottomRing[i], topRing[i], topRing[next], hex);
    }
    if (!caps) return;
    const color = linearColor(hex);
    const centerBottom = this.push([cx, y0, cz], [0, -1, 0], color);
    const centerTop = this.push([cx, top, cz], [0, 1, 0], color);
    for (let i = 0; i < segments; i += 1) {
      const next = (i + 1) % segments;
      const ib = this.push(bottomRing[i], [0, -1, 0], color);
      const nb = this.push(bottomRing[next], [0, -1, 0], color);
      this.indices.push(centerBottom, ib, nb);
      const it = this.push(topRing[i], [0, 1, 0], color);
      const nt = this.push(topRing[next], [0, 1, 0], color);
      this.indices.push(centerTop, nt, it);
    }
  }

  /** 任意方向梁：dir 为局部 +X，截面 width × height */
  beam(a: Vec3, b: Vec3, width: number, height: number, hex: number): void {
    const dir = normalize([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const ref: Vec3 = Math.abs(dir[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
    const right = normalize(cross(dir, ref));
    const up = normalize(cross(right, dir));
    const center: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const halfLength = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 2;
    const hx = width / 2;
    const hy = height / 2;
    const point = (lx: number, ly: number, lz: number): Vec3 => [
      center[0] + dir[0] * lx + up[0] * ly + right[0] * lz,
      center[1] + dir[1] * lx + up[1] * ly + right[1] * lz,
      center[2] + dir[2] * lx + up[2] * ly + right[2] * lz,
    ];
    const p000 = point(-halfLength, -hy, -hx);
    const p001 = point(-halfLength, -hy, hx);
    const p010 = point(-halfLength, hy, -hx);
    const p011 = point(-halfLength, hy, hx);
    const p100 = point(halfLength, -hy, -hx);
    const p101 = point(halfLength, -hy, hx);
    const p110 = point(halfLength, hy, -hx);
    const p111 = point(halfLength, hy, hx);
    this.quad(p101, p100, p110, p111, hex); // +X
    this.quad(p000, p001, p011, p010, hex); // -X
    this.quad(p010, p011, p111, p110, hex); // +Y
    this.quad(p000, p001, p101, p100, hex); // -Y
    this.quad(p001, p101, p111, p011, hex); // +Z
    this.quad(p100, p000, p010, p110, hex); // -Z
  }
}

const COLORS = {
  towerBody: 0xe8e4d8,
  towerBodyDark: 0xcfc8b6,
  towerEave: 0x7d8a8c,
  towerGlass: 0x6d9bb3,
  towerMetal: 0xb9b6ab,
  towerGold: 0xc9a45c,
  bridgeDeck: 0x5b6064,
  bridgeWalk: 0xc9c2b2,
  bridgeRail: 0xd9d3c4,
  bridgePier: 0xcac3b4,
  bridgeGirder: 0xb9b1a0,
  bridgeCable: 0xe3ded2,
  bridgeArch: 0xb4574a,
  pavilionWall: 0xefe8da,
  pavilionColumn: 0x943a31,
  pavilionRoof: 0x596863,
  pavilionRoofEdge: 0x6d7d76,
  pavilionStone: 0xb8b0a0,
  pavilionWindow: 0x5e4a3c,
};

/** 桥面 + 人行道 + 栏杆（三类桥共用） */
function buildDeck(shell: Shell, definition: LandmarkDefinition): void {
  const length = definition.length ?? 0;
  const width = definition.width ?? 20;
  const top = definition.deckTopY ?? WATER_LEVEL_M + 12;
  shell.box(0, top - 0.6, 0, length, 1.2, width, COLORS.bridgeDeck);
  shell.box(0, top + 0.06, 0, Math.max(4, length - 3), 0.12, Math.max(4, width - 4), COLORS.bridgeDeck);
  for (const side of [-1, 1]) {
    shell.box(0, top + 0.18, side * (width / 2 - 1.2), length, 0.3, 2.1, COLORS.bridgeWalk);
    // 防撞墙 + 三道栏杆
    shell.box(0, top + 0.5, side * (width / 2 - 0.3), length, 0.9, 0.4, COLORS.bridgeWalk);
    for (const railY of [1.15, 1.5, 1.85]) {
      shell.box(0, top + railY, side * (width / 2 - 0.3), length, 0.09, 0.09, COLORS.bridgeRail);
    }
  }
  // 栏杆立柱：每 16m 一组，近景有节奏、预算可控
  const posts = Math.max(2, Math.floor(length / 16));
  for (let i = 0; i <= posts; i += 1) {
    const x = -length / 2 + (length * i) / posts;
    for (const side of [-1, 1]) {
      shell.box(x, top + 1.15, side * (width / 2 - 0.3), 0.22, 1.3, 0.22, COLORS.bridgeRail);
    }
  }
}

function groundAtLocal(
  definition: LandmarkDefinition,
  heightAt: (x: number, z: number) => number,
  localX: number,
): number {
  const cos = Math.cos(definition.yaw);
  const sin = Math.sin(definition.yaw);
  return heightAt(
    definition.east + localX * cos,
    -(definition.north + localX * sin),
  );
}

/** 桥墩群：桥面以下按间距落墩，河床 / 岸坡都能接上 */
function buildPiers(
  shell: Shell,
  definition: LandmarkDefinition,
  heightAt: (x: number, z: number) => number,
  spacing: number,
): void {
  const length = definition.length ?? 0;
  const width = definition.width ?? 20;
  const deckBottom = (definition.deckTopY ?? WATER_LEVEL_M + 12) - 1.2;
  const count = Math.max(2, Math.floor(length / spacing));
  for (let i = 1; i < count; i += 1) {
    const x = -length / 2 + (length * i) / count;
    const ground = groundAtLocal(definition, heightAt, x);
    const columnHeight = Math.max(2, deckBottom - 1.2 - ground + 2);
    for (const side of [-1, 1]) {
      shell.prism(
        x,
        ground - 2,
        side * width * 0.28,
        1.25,
        1.25,
        columnHeight,
        8,
        COLORS.bridgePier,
      );
    }
    shell.box(x, deckBottom - 0.6, 0, 2.4, 1.6, width * 0.72, COLORS.bridgeGirder);
  }
  // 桥台
  for (const side of [-1, 1]) {
    const x = side * (length / 2 - 2);
    const ground = groundAtLocal(definition, heightAt, x);
    shell.box(x, (ground + deckBottom) / 2, 0, 4, Math.max(2, deckBottom - ground), width, COLORS.bridgePier);
  }
}

function buildGirderBridge(
  shell: Shell,
  definition: LandmarkDefinition,
  heightAt: (x: number, z: number) => number,
): void {
  buildDeck(shell, definition);
  const length = definition.length ?? 0;
  const width = definition.width ?? 20;
  const deckBottom = (definition.deckTopY ?? WATER_LEVEL_M + 12) - 1.2;
  // 双箱主梁
  for (const side of [-1, 1]) {
    shell.box(0, deckBottom - 1.1, side * width * 0.24, length, 2.2, 3.2, COLORS.bridgeGirder);
  }
  // 横隔梁
  const crossCount = Math.max(2, Math.floor(length / 30));
  for (let i = 0; i <= crossCount; i += 1) {
    const x = -length / 2 + (length * i) / crossCount;
    shell.box(x, deckBottom - 1.0, 0, 0.8, 1.4, width * 0.62, COLORS.bridgeGirder);
  }
  buildPiers(shell, definition, heightAt, 62);
}

function buildCableBridge(
  shell: Shell,
  definition: LandmarkDefinition,
  heightAt: (x: number, z: number) => number,
): void {
  buildDeck(shell, definition);
  const length = definition.length ?? 0;
  const width = definition.width ?? 28;
  const deckTop = definition.deckTopY ?? WATER_LEVEL_M + 16;
  const deckBottom = deckTop - 1.2;
  const towerHeight = 58;
  const towerXs = [-length * 0.28, 0, length * 0.28];
  const legZ = width * 0.3;

  for (const x of towerXs) {
    const ground = groundAtLocal(definition, heightAt, x);
    // 双柱 A 形塔：底部略外张，顶部收进
    for (const side of [-1, 1]) {
      shell.box(x, (deckTop + towerHeight) / 2, side * legZ, 5.2, towerHeight, 4.4, COLORS.bridgePier);
      shell.box(x, deckTop + towerHeight - 3, side * legZ * 0.82, 4.2, 3, 3.6, COLORS.bridgeGirder);
      // 塔墩到地面
      shell.prism(x, ground - 2, side * legZ, 2.1, 2.1, Math.max(2, deckBottom - ground + 2), 8, COLORS.bridgePier);
    }
    // 两道横梁把双柱连起来
    shell.box(x, deckTop + 22, 0, 3.6, 2.4, legZ * 2, COLORS.bridgeGirder);
    shell.box(x, deckTop + towerHeight - 4, 0, 3.2, 2.2, legZ * 1.65, COLORS.bridgeGirder);

    // 斜拉索：塔顶向两侧各 4 根，双索面
    for (const side of [-1, 1]) {
      for (let k = 1; k <= 4; k += 1) {
        const offset = (length / 3) * 0.34 * (k / 4);
        for (const direction of [-1, 1]) {
          const deckX = x + direction * offset;
          if (Math.abs(deckX) > length / 2 - 2) continue;
          shell.beam(
            [x, deckTop + towerHeight - 6, side * legZ],
            [deckX, deckTop + 1.2, side * (width / 2 - 1.4)],
            0.22,
            0.22,
            COLORS.bridgeCable,
          );
        }
      }
    }
  }
  buildPiers(shell, definition, heightAt, 78);
}

function buildArchBridge(
  shell: Shell,
  definition: LandmarkDefinition,
  heightAt: (x: number, z: number) => number,
): void {
  buildDeck(shell, definition);
  const length = definition.length ?? 0;
  const width = definition.width ?? 20;
  const deckTop = definition.deckTopY ?? WATER_LEVEL_M + 18;
  const deckBottom = deckTop - 1.2;
  const spans = 17;
  const span = length / spans;
  const rise = Math.max(9, Math.min(15, deckBottom - (WATER_LEVEL_M + 2)));
  const springY = deckBottom - rise;

  for (let i = 0; i < spans; i += 1) {
    const x0 = -length / 2 + span * i;
    for (const side of [-1, 1]) {
      const z = side * width * 0.36;
      const steps = 8;
      let previous: Vec3 = [x0, springY, z];
      for (let step = 1; step <= steps; step += 1) {
        const t = step / steps;
        const x = x0 + span * t;
        const y = springY + rise * (1 - (2 * t - 1) ** 2);
        const point: Vec3 = [x, y, z];
        shell.beam(previous, point, 1.25, 1.25, COLORS.bridgeArch);
        previous = point;
      }
      // 拱上立柱
      for (const t of [0.2, 0.4, 0.6, 0.8]) {
        const x = x0 + span * t;
        const y = springY + rise * (1 - (2 * t - 1) ** 2);
        shell.box(x, (y + deckBottom) / 2, z, 0.55, Math.max(0.6, deckBottom - y), 0.8, COLORS.bridgeGirder);
      }
    }
  }
  buildPiers(shell, definition, heightAt, span);
}

/** 神农塔：塔座大厅 + 三段塔身 + 塔檐 + 185m 观景层 + 上塔楼 + 塔刹天线 */
function buildShennongTower(shell: Shell, groundY: number): void {
  const base = groundY;
  // 塔座与两级台基
  shell.prism(0, base - 3, 0, 32, 32, 4, 24, COLORS.towerBodyDark);
  shell.prism(0, base + 1, 0, 27, 25, 12, 24, COLORS.towerBody);
  shell.prism(0, base + 13, 0, 25, 22, 8, 24, COLORS.towerBody);
  // 塔座檐口
  shell.prism(0, base + 21, 0, 24, 15, 3.2, 12, COLORS.towerEave);

  // 三段塔身：22 → 185m，逐段收分，接缝处外挑塔檐
  const sections: { y: number; height: number; rBottom: number; rTop: number }[] = [
    { y: 24.2, height: 46, rBottom: 15.5, rTop: 13.2 },
    { y: 70.2, height: 50, rBottom: 12.6, rTop: 10.4 },
    { y: 120.2, height: 64.8, rBottom: 9.9, rTop: 7.0 },
  ];
  for (const section of sections) {
    shell.prism(0, base + section.y, 0, section.rBottom, section.rTop, section.height, 12, COLORS.towerBody);
    // 塔檐：外挑后向上收的薄锥台
    shell.prism(
      0,
      base + section.y + section.height,
      0,
      section.rTop * 1.75,
      section.rTop * 1.28,
      3.0,
      12,
      COLORS.towerEave,
    );
    // 檐下一圈暗色结构带
    shell.prism(
      0,
      base + section.y + section.height - 1.2,
      0,
      section.rTop * 1.28,
      section.rTop * 1.28,
      1.2,
      12,
      COLORS.towerBodyDark,
    );
  }

  // 塔身水平分层：暗色结构环 + 三道观景玻璃带，近景能读出层数
  const bands: [number, number][] = [
    [36, 15.1],
    [52, 14.5],
    [84, 12.5],
    [102, 11.5],
    [134, 9.8],
    [150, 9.0],
    [168, 8.0],
  ];
  for (const [offset, radius] of bands) {
    shell.prism(0, base + offset - 0.45, 0, radius + 0.55, radius + 0.55, 0.9, 12, COLORS.towerBodyDark);
  }
  for (const [offset, radius] of [
    [92, 11.8],
    [138, 9.4],
    [176, 7.8],
  ] as const) {
    shell.prism(0, base + offset, 0, radius + 0.25, radius + 0.25, 2.2, 12, COLORS.towerGlass);
  }

  // 185m 观景层：结构楼板 + 玻璃幕 + 挑檐
  shell.prism(0, base + 185, 0, 13.5, 13.5, 2.2, 12, COLORS.towerBodyDark);
  shell.prism(0, base + 187.2, 0, 12.2, 12.2, 4.6, 12, COLORS.towerGlass);
  shell.prism(0, base + 191.8, 0, 14.8, 11.2, 3.2, 12, COLORS.towerEave);
  // 观景栏杆
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * Math.PI * 2;
    shell.box(Math.cos(angle) * 13, base + 189.8, Math.sin(angle) * 13, 0.32, 1.4, 0.32, COLORS.towerMetal);
  }

  // 上塔楼 195 → 222m
  shell.prism(0, base + 195, 0, 8.4, 7.2, 27, 12, COLORS.towerBody);
  shell.prism(0, base + 205, 0, 9.2, 9.2, 1.2, 12, COLORS.towerMetal);
  shell.prism(0, base + 222, 0, 10.4, 10.4, 1.8, 12, COLORS.towerBodyDark);
  shell.prism(0, base + 223.8, 0, 11.4, 7.6, 2.8, 12, COLORS.towerEave);

  // 天线段 / 塔刹：222 → 293m
  shell.prism(0, base + 226.6, 0, 4.2, 2.6, 22, 8, COLORS.towerMetal);
  for (const [offset, radius] of [
    [238, 5.4],
    [251, 4.2],
    [264, 3.2],
  ] as const) {
    shell.prism(0, base + offset, 0, radius, radius, 1.1, 8, COLORS.towerGold);
  }
  shell.prism(0, base + 248.6, 0, 2.5, 1.7, 30, 8, COLORS.towerMetal);
  // 刹尖
  shell.prism(0, base + 278.6, 0, 1.8, 0.18, 14.4, 8, COLORS.towerGold);
  shell.box(0, base + 292.2, 0, 0.5, 1.6, 0.5, COLORS.towerGold);
}

/** 杜甫江阁：台基 + 7 层仿唐楼阁（每层飞檐、红柱、栏杆）+ 宝顶 */
function buildPavilion(shell: Shell, groundY: number, height: number): void {
  const base = groundY;
  const floorHeight = 3.6;
  const floors = 7;
  const bodyHeight = 2.9;
  const roofHeight = 2.8;
  const baseTop = base + 2.8;
  // 台基与台阶
  shell.box(0, base + 1.4, 0, 34, 2.8, 26, COLORS.pavilionStone);
  shell.box(0, base + 0.9, -16.5, 12, 1.8, 6, COLORS.pavilionStone);

  for (let floor = 0; floor < floors; floor += 1) {
    const width = 24 - floor * 1.55;
    const depth = 19 - floor * 1.2;
    const y = baseTop + floor * floorHeight;
    // 墙身
    shell.box(0, y + bodyHeight / 2, 0, width, bodyHeight, depth, COLORS.pavilionWall);
    // 8 根红柱
    for (const sx of [-1, 0, 1]) {
      for (const sz of [-1, 1]) {
        if (sx === 0 && floor > 0) continue;
        shell.box(
          sx * (width / 2 - 0.7),
          y + bodyHeight / 2,
          sz * (depth / 2 - 0.7),
          0.5,
          bodyHeight,
          0.5,
          COLORS.pavilionColumn,
        );
      }
    }
    // 四面窗
    shell.box(0, y + 1.55, depth / 2 + 0.02, width * 0.62, 1.5, 0.16, COLORS.pavilionWindow);
    shell.box(0, y + 1.55, -depth / 2 - 0.02, width * 0.62, 1.5, 0.16, COLORS.pavilionWindow);
    shell.box(width / 2 + 0.02, y + 1.55, 0, 0.16, 1.5, depth * 0.5, COLORS.pavilionWindow);
    shell.box(-width / 2 - 0.02, y + 1.55, 0, 0.16, 1.5, depth * 0.5, COLORS.pavilionWindow);
    // 栏杆 / 平座
    shell.box(0, y + bodyHeight + 0.12, 0, width + 1.6, 0.24, depth + 1.6, COLORS.pavilionColumn);
    for (const side of [-1, 1]) {
      shell.box(0, y + bodyHeight + 0.6, side * (depth / 2 + 0.7), width + 1.2, 0.8, 0.14, COLORS.pavilionColumn);
      shell.box(side * (width / 2 + 0.7), y + bodyHeight + 0.6, 0, 0.14, 0.8, depth + 1.2, COLORS.pavilionColumn);
    }
    // 飞檐：下层大出檐 + 上层收分屋面
    shell.prism(0, y + bodyHeight + 0.2, 0, width * 0.9, width * 0.66, 1.0, 4, COLORS.pavilionRoofEdge, Math.PI / 4);
    shell.prism(0, y + bodyHeight + 1.2, 0, width * 0.68, width * 0.34, 1.6, 4, COLORS.pavilionRoof, Math.PI / 4);
  }

  // 宝顶：从末层屋面顶收到 32m
  const top = baseTop + (floors - 1) * floorHeight + bodyHeight + roofHeight;
  const finialHeight = Math.max(0.4, height - (top - base));
  shell.prism(0, top, 0, 1.7, 0.9, Math.min(1.0, finialHeight), 8, COLORS.towerGold);
  if (finialHeight > 1.0) {
    shell.prism(0, top + 1.0, 0, 0.9, 0.08, finialHeight - 1.0, 8, COLORS.towerGold);
  }
}

/** 把局部几何按 yaw 旋到世界坐标并追加到城市合并几何 */
function appendTransformed(
  target: Shell,
  source: Shell,
  definition: LandmarkDefinition,
): void {
  const cos = Math.cos(definition.yaw);
  const sin = Math.sin(definition.yaw);
  const baseVertex = target.positions.length / 3;
  for (let i = 0; i < source.positions.length; i += 3) {
    const x = source.positions[i];
    const y = source.positions[i + 1];
    const z = source.positions[i + 2];
    // 旋转前 (x,z) → 世界 (east + x cos + z sin, -north - x sin + z cos)
    target.positions.push(
      definition.east + x * cos + z * sin,
      y,
      -definition.north - x * sin + z * cos,
    );
    const nx = source.normals[i];
    const ny = source.normals[i + 1];
    const nz = source.normals[i + 2];
    target.normals.push(nx * cos + nz * sin, ny, -nx * sin + nz * cos);
    const colorOffset = (i / 3) * 4;
    target.colors.push(
      source.colors[colorOffset],
      source.colors[colorOffset + 1],
      source.colors[colorOffset + 2],
      source.colors[colorOffset + 3],
    );
  }
  for (const index of source.indices) target.indices.push(baseVertex + index);
}

/**
 * 构建同城全部地标：每个地标独立建局部几何，再合并成 1 个带 rgba 顶点色的几何。
 * 初始 alpha 全为 0，由场景 LOD 每帧写入。
 */
export function buildLandmarkGeometry(
  definitions: readonly LandmarkDefinition[],
  heightAt: (x: number, z: number) => number,
): LandmarkGeometryResult {
  const merged = new Shell();
  const ranges: LandmarkRange[] = [];

  for (const definition of definitions) {
    const shell = new Shell();
    if (definition.kind === 'tower') {
      buildShennongTower(shell, heightAt(definition.east, -definition.north));
    } else if (definition.kind === 'pavilion') {
      buildPavilion(
        shell,
        heightAt(definition.east, -definition.north),
        definition.height ?? 32,
      );
    } else if (definition.variant === 'cable') {
      buildCableBridge(shell, definition, heightAt);
    } else if (definition.variant === 'arch') {
      buildArchBridge(shell, definition, heightAt);
    } else {
      buildGirderBridge(shell, definition, heightAt);
    }
    if (shell.indices.length === 0) continue;

    const start = merged.positions.length / 3;
    const indexStart = merged.indices.length;
    appendTransformed(merged, shell, definition);
    ranges.push({
      id: definition.id,
      start,
      count: merged.positions.length / 3 - start,
      indexStart,
      indexCount: merged.indices.length - indexStart,
    });
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(merged.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(merged.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(merged.colors, 4));
  geometry.setIndex(merged.indices);
  geometry.computeBoundingSphere();

  return {
    geometry,
    ranges,
    vertices: merged.positions.length / 3,
    triangles: merged.indices.length / 3,
  };
}
