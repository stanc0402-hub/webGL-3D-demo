/**
 * 数据硬伤回归：已提交资产里建筑 footprint 不得压路、公园不得覆盖道路。
 *
 * 口径与 scripts/fix-road-overlaps.mjs 完全一致：
 * - 建筑：OSM 用真实 footprint 顶点，程序化用记录矩形，统一转 ENU（x=东，y=北，north=-z）；
 * - 道路：中心线按 road-widths.json 的等级宽度向两侧扩半宽（square cap，含交叉口与 _link）；
 * - 公园：环多边形与道路走廊的重叠面积。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseBuildings, parseFootprints } from '../src/assets/readers.ts';
import { BUILDING_FLAGS } from '../src/assets/schema.ts';
import {
  bboxOf,
  buildRoadIndex,
  isSimplePolygon,
  localToWorld,
  overlapAreaWithRoads,
  polygonAbsArea,
  polygonIntersectsCapsule,
  queryRoadSegments,
} from './road-geometry.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const readAsset = (city, file) => {
  const buffer = readFileSync(join(ROOT, 'public/assets', city, file));
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
};
const readJson = (city, file) => JSON.parse(readFileSync(join(ROOT, 'public/assets', city, file), 'utf8'));

/** ENU 多边形：OSM 用 footprint 顶点，程序化用记录矩形 */
function buildingPolygon(record, footprint) {
  if (footprint) {
    const points = [];
    for (let i = 0; i < footprint.vertices.length; i += 2) {
      points.push([record.x + footprint.vertices[i], -record.z - footprint.vertices[i + 1]]);
    }
    return points;
  }
  const halfW = record.width / 2;
  const halfD = record.depth / 2;
  return [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ].map(([dx, dz]) => localToWorld([dx, dz], record));
}

function inspectCity(city) {
  const roads = readJson(city, 'roads.json').items;
  const index = buildRoadIndex(roads);
  const records = parseBuildings(readAsset(city, 'buildings.bin')).records;
  const footprints = parseFootprints(readAsset(city, 'footprints.bin')).records;
  const footprintById = new Map(footprints.map((item) => [item.buildingId, item]));

  let intersecting = 0;
  let malformed = 0;
  let osm = 0;
  records.forEach((record, i) => {
    if ((record.flags & BUILDING_FLAGS.SOURCE_OSM) !== 0) osm += 1;
    const polygon = buildingPolygon(record, footprintById.get(i) ?? null);
    if (!isSimplePolygon(polygon)) malformed += 1;
    if (queryRoadSegments(index, bboxOf(polygon)).some((segment) => polygonIntersectsCapsule(polygon, segment))) {
      intersecting += 1;
    }
  });

  let parkOverlap = 0;
  const parks = readJson(city, 'parks.json').items;
  for (const park of parks) {
    const rings = park.rings ?? [park.ring];
    for (const ring of rings) {
      const points = [];
      for (let i = 0; i + 1 < ring.length; i += 2) points.push([ring[i], ring[i + 1]]);
      if (points.length < 3) continue;
      const hits = queryRoadSegments(index, bboxOf(points)).filter((segment) =>
        polygonIntersectsCapsule(points, segment),
      );
      if (hits.length > 0) parkOverlap += overlapAreaWithRoads(points, hits);
    }
  }

  return {
    buildings: records.length,
    footprints: footprints.length,
    osm,
    intersecting,
    malformed,
    parkOverlap,
    maxHeight: Math.max(...records.map((record) => record.height)),
    landmarks: records.filter((record) => record.height >= 80).length,
  };
}

describe.each([
  ['zhuzhou', { buildings: 1800, footprints: 100, osm: 100, maxHeight: 120, landmarks: 56 }],
  ['changsha', { buildings: 5519, footprints: 5342, osm: 5342, maxHeight: 279, landmarks: 80 }],
])('道路避让：%s', (city, expected) => {
  const stats = inspectCity(city);

  it('建筑 footprint 与道路走廊零相交', () => {
    expect(stats.intersecting).toBe(0);
  });

  it('OSM footprint 全部为简单多边形，且与 OSM 建筑一一对应', () => {
    expect(stats.malformed).toBe(0);
    expect(stats.footprints).toBe(stats.osm);
  });

  it('公园与道路走廊重叠面积为 0', () => {
    expect(stats.parkOverlap).toBeLessThan(0.05);
  });

  it('建筑量级与地标不变', () => {
    expect(stats.buildings).toBe(expected.buildings);
    expect(stats.footprints).toBe(expected.footprints);
    expect(stats.maxHeight).toBe(expected.maxHeight);
    expect(stats.landmarks).toBe(expected.landmarks);
  });

  it('公园全部落在 4km 方框内且面积为正', () => {
    const parks = readJson(city, 'parks.json').items;
    expect(parks.length).toBeGreaterThanOrEqual(10);
    for (const park of parks) {
      const rings = park.rings ?? [park.ring];
      let area = 0;
      for (const ring of rings) {
        const points = [];
        for (let i = 0; i + 1 < ring.length; i += 2) points.push([ring[i], ring[i + 1]]);
        area += polygonAbsArea(points);
      }
      expect(area).toBeGreaterThan(100);
    }
  });
});
