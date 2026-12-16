import {
  BUILDING_FLAGS,
  type BuildingRecord,
  type GeoJsonLayer,
  type ParkFeature,
  type RoadFeature,
} from '../assets/schema';
import type { LocalEnuFrame } from '../geo/enu';

/**
 * M1 第一批 POI 数据集。
 *
 * 数据来源只有三类，全部可追溯，不补充任何史实：
 * - 神农城：数据集 ENU 原点 + createScene 选出的地标建筑记录；
 * - 公园：parks.json 的环多边形（名称由构建脚本程序化生成，P01–P10）；
 * - 桥梁：roads.json 里 name 含「桥」且不是步行街的道路折线，取同名首个记录的中线点。
 *
 * 每个 POI 的经纬度由 ENU 反算，高程取自 DEM 双线性插值，因此卡片不需要额外数据表。
 */
export type PoiKind = 'landmark' | 'park' | 'bridge';

export interface Poi {
  id: string;
  kind: PoiKind;
  /** 中文标题 */
  titleZh: string;
  /** 英文标题 */
  titleEn: string;
  /** 正文：只描述数据形态，不复述未经核实的历史 / 景点信息 */
  body: string;
  /** 定位来源（数据文件 + 派生方式） */
  source: string;
  /** ENU 东向，米 */
  east: number;
  /** ENU 北向，米 */
  north: number;
  /** 由 ENU 反算的纬度 */
  lat: number;
  /** 由 ENU 反算的经度 */
  lon: number;
  /** DEM 高程，米 */
  elevation: number;
  /** 示意插画占位文案（没有真实图片） */
  illustrationLabel: string;
  /** 关联建筑在 buildings.bin 记录数组中的下标；120m 内无建筑时为 null */
  buildingId: number | null;
}

/** POI 与建筑的关联半径：超过这个距离就不做 3D 拾取联动，避免张冠李戴 */
export const POI_BUILDING_RADIUS_M = 120;

/** 所有 POI 共用的插画占位文案 */
export const POI_ILLUSTRATION_LABEL = 'AI 示意插画占位';

/** 已知桥名的英文标题；不在表内的桥名不硬翻，退化为 Bridge N */
const BRIDGE_TITLE_EN: Readonly<Record<string, string>> = {
  株洲大桥: 'Zhuzhou Bridge',
  天元大桥: 'Tianyuan Bridge',
};

/** 步行街名字也含「桥」，但不是桥梁，建库时排除 */
const BRIDGE_NAME_EXCLUDE = ['步行街', '商业街'];

export interface PoiBuildInput {
  parks: Pick<GeoJsonLayer<ParkFeature>, 'items'>;
  roads: Pick<GeoJsonLayer<RoadFeature>, 'items'>;
  buildings: readonly BuildingRecord[];
  frame: Pick<LocalEnuFrame, 'toGeo'>;
  /** 场景坐标（x=东，z=南）处的地形高程 */
  heightAt: (x: number, z: number) => number;
  /** createScene 选出的地标建筑下标；为空时神农城退回 ENU 原点 */
  landmarkBuildingId?: number | null;
}

function ringCentroid(ring: readonly number[]): { east: number; north: number } {
  let east = 0;
  let north = 0;
  let count = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    east += ring[i];
    north += ring[i + 1];
    count += 1;
  }
  return count === 0 ? { east: 0, north: 0 } : { east: east / count, north: north / count };
}

function pathMidpoint(path: readonly number[]): { east: number; north: number } | null {
  const count = Math.floor(path.length / 2);
  if (count === 0) return null;
  const index = Math.floor(count / 2);
  return { east: path[index * 2], north: path[index * 2 + 1] };
}

function isBridgeRoad(road: RoadFeature): boolean {
  if (!road.name || !road.name.includes('桥')) return false;
  return !BRIDGE_NAME_EXCLUDE.some((word) => road.name?.includes(word));
}

/** 最近的可见建筑（跳过地下结构），超出半径返回 null */
export function nearestBuilding(
  buildings: readonly BuildingRecord[],
  east: number,
  north: number,
  radius = POI_BUILDING_RADIUS_M,
): { id: number; distance: number } | null {
  let bestId = -1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let id = 0; id < buildings.length; id += 1) {
    const record = buildings[id];
    if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) continue;
    // 记录里的 z 是场景坐标（南为正），POI 用 ENU 北向，比较前先取反
    const distance = Math.hypot(record.x - east, record.z + north);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestId = id;
    }
  }

  if (bestId < 0 || bestDistance > radius) return null;
  return { id: bestId, distance: bestDistance };
}

function makePoi(
  input: PoiBuildInput,
  base: Omit<Poi, 'lat' | 'lon' | 'elevation' | 'illustrationLabel'>,
): Poi {
  const elevation = input.heightAt(base.east, -base.north);
  const geo = input.frame.toGeo({ east: base.east, north: base.north, up: elevation });
  return {
    ...base,
    lat: geo.lat,
    lon: geo.lon,
    elevation,
    illustrationLabel: POI_ILLUSTRATION_LABEL,
  };
}

function parkTitleEn(name: string, index: number): string {
  const match = /P(\d+)$/i.exec(name);
  return match ? `Procedural Park P${match[1]}` : `Park ${index + 1}`;
}

function bridgeTitleEn(name: string, index: number): string {
  return BRIDGE_TITLE_EN[name] ?? `Bridge ${index + 1}`;
}

/**
 * 从真实资产派生 POI 列表：神农城 → 10 个公园 → 数据里存在的桥（按名称去重）。
 * 桥梁名缺失时直接跳过，不造数据。
 */
export function buildPois(input: PoiBuildInput): Poi[] {
  const pois: Poi[] = [];

  // 神农城：位置取地标建筑（可点击、可飞达）；没有地标时退回 ENU 原点
  const landmarkBuildingId =
    input.landmarkBuildingId === null || input.landmarkBuildingId === undefined
      ? null
      : input.landmarkBuildingId;
  const landmarkRecord =
    landmarkBuildingId === null ? undefined : input.buildings[landmarkBuildingId];
  const landmarkEast = landmarkRecord?.x ?? 0;
  const landmarkNorth = landmarkRecord ? -landmarkRecord.z : 0;
  pois.push(
    makePoi(input, {
      id: 'landmark-shennongcheng',
      kind: 'landmark',
      titleZh: '神农城',
      titleEn: 'Shennong City',
      body:
        'M0 数据集的中心地标。场景中的塔体与周边体块是程序化占位几何，湖面边界取自 water.json 的「神农湖」；' +
        '本卡只说明数据来源，不复述未经核实的景点与历史信息。',
      source: landmarkBuildingId === null
        ? 'M0 数据集 ENU 原点（box_definition.json，27.8213698N / 113.1284767E）'
        : `M0 数据集 ENU 原点附近的地标建筑记录 #${landmarkBuildingId}（box_definition.json 原点 27.8213698N / 113.1284767E）`,
      east: landmarkEast,
      north: landmarkNorth,
      buildingId: landmarkBuildingId,
    }),
  );

  input.parks.items.forEach((park, index) => {
    const center = ringCentroid(park.ring ?? []);
    const nearest = nearestBuilding(input.buildings, center.east, center.north);
    const name = park.name ?? `程序化公园 P${String(index + 1).padStart(2, '0')}`;
    const vertices = Math.floor((park.ring?.length ?? 0) / 2);
    pois.push(
      makePoi(input, {
        id: `park-${index + 1}`,
        kind: 'park',
        titleZh: name,
        titleEn: parkTitleEn(name, index),
        body:
          `parks.json 中的公园边界环（${vertices} 个顶点，source=${park.source}）。` +
          '名称由构建脚本程序化生成，未使用真实公园名；本卡用于验证标签、拾取与卡片联动，不含开放时间 / 设施等史实信息。',
        source:
          `parks.json #${index + 1} · 环多边形质心` +
          (nearest
            ? ` · 关联建筑 #${nearest.id}（${nearest.distance.toFixed(0)}m）`
            : ` · ${POI_BUILDING_RADIUS_M}m 内无建筑，3D 拾取不关联`),
        east: center.east,
        north: center.north,
        buildingId: nearest?.id ?? null,
      }),
    );
  });

  // 桥：同名道路可能重复出现，取首个折线中点；没有桥名就跳过
  const seenBridges = new Set<string>();
  let bridgeIndex = 0;
  for (const road of input.roads.items) {
    if (!isBridgeRoad(road) || !road.name || seenBridges.has(road.name)) continue;
    const midpoint = pathMidpoint(road.path);
    if (!midpoint) continue;

    seenBridges.add(road.name);
    bridgeIndex += 1;
    const duplicateCount = input.roads.items.filter((item) => item.name === road.name).length;
    const nearest = nearestBuilding(input.buildings, midpoint.east, midpoint.north);
    pois.push(
      makePoi(input, {
        id: `bridge-${road.name}`,
        kind: 'bridge',
        titleZh: road.name,
        titleEn: bridgeTitleEn(road.name, bridgeIndex),
        body:
          `桥名与走向来自 roads.json 的道路折线（class=${road.class}，同名记录 ${duplicateCount} 条）。` +
          'M1 以道路线示意桥梁位置，未建模真实桥型、跨度或通航信息，卡片不含历史沿革。',
        source:
          `roads.json「${road.name}」折线中点` +
          (nearest
            ? ` · 关联建筑 #${nearest.id}（${nearest.distance.toFixed(0)}m）`
            : ` · ${POI_BUILDING_RADIUS_M}m 内无建筑，3D 拾取不关联`),
        east: midpoint.east,
        north: midpoint.north,
        buildingId: nearest?.id ?? null,
      }),
    );
  }

  return pois;
}

/** 建筑下标 → POI，供 3D 拾取反查；未关联建筑不在表内 */
export function buildPoiBuildingMap(pois: readonly Poi[]): Map<number, Poi> {
  const map = new Map<number, Poi>();
  for (const poi of pois) {
    if (poi.buildingId === null) continue;
    map.set(poi.buildingId, poi);
  }
  return map;
}

/** 单次拾取应开哪种卡：命中关联建筑返回 POI，否则返回 null（普通建筑卡） */
export function resolveBuildingCard(
  pois: readonly Poi[],
  buildingId: number,
): Poi | null {
  for (const poi of pois) {
    if (poi.buildingId === buildingId) return poi;
  }
  return null;
}
