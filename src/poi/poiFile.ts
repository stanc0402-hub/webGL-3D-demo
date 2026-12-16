import { BUILDING_FLAGS, type BuildingRecord } from '../assets/schema';
import type { LocalEnuFrame } from '../geo/enu';
import {
  POI_BUILDING_RADIUS_M,
  POI_ILLUSTRATION_LABEL,
  type Poi,
  type PoiKind,
} from './pois';

/** cities/<city>-pois.json 的条目：只放源数据里确实存在的信息 */
export interface PoiFileEntry {
  id: string;
  kind: PoiKind;
  titleZh: string;
  titleEn?: string;
  lon: number;
  lat: number;
  body?: string;
  source?: string;
}

const KIND_LABEL: Readonly<Record<PoiKind, string>> = {
  landmark: '地标',
  park: '公园',
  bridge: '桥梁',
};

/** 文件驱动的 POI：经纬度 → ENU，高程取 DEM，120m 内最近的建筑做拾取联动 */
export function buildPoisFromFile(
  entries: readonly PoiFileEntry[],
  frame: Pick<LocalEnuFrame, 'toEnu' | 'toGeo'>,
  heightAt: (x: number, z: number) => number,
  buildings: readonly BuildingRecord[],
): Poi[] {
  return entries.map((entry) => {
    if (!Number.isFinite(entry.lon) || !Number.isFinite(entry.lat)) {
      throw new Error(`POI ${entry.id} 经纬度非法`);
    }
    const enu = frame.toEnu({ lon: entry.lon, lat: entry.lat });
    const elevation = heightAt(enu.east, -enu.north);

    let bestId: number | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let id = 0; id < buildings.length; id += 1) {
      const record = buildings[id];
      if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) continue;
      const distance = Math.hypot(record.x - enu.east, record.z + enu.north);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestId = id;
      }
    }
    const buildingId =
      bestId !== null && bestDistance <= POI_BUILDING_RADIUS_M ? bestId : null;

    return {
      id: entry.id,
      kind: entry.kind,
      titleZh: entry.titleZh,
      titleEn: entry.titleEn ?? entry.titleZh,
      body:
        entry.body ??
        `OSM ${KIND_LABEL[entry.kind]}要素，名称与坐标均取自源数据，未补充史实信息。`,
      source: entry.source ?? 'OSM name 标签',
      east: enu.east,
      north: enu.north,
      lat: entry.lat,
      lon: entry.lon,
      elevation,
      illustrationLabel: POI_ILLUSTRATION_LABEL,
      buildingId,
    };
  });
}
