import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildParkLayout,
  distanceToPolyline,
  distanceToRing,
  pointInPolygon,
  offsetRingInward,
  type BuildingObstacle,
  type ParkLayout,
  type RoadObstacle,
  type WaterPolygon,
} from './parkLayout';

const ROOT = process.cwd();

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(join(ROOT, 'public/assets', path), 'utf8')) as T;
}

interface ParkFile {
  items: { name: string; ring: number[]; rings?: number[][] }[];
}
interface RoadFile {
  items: { name: string | null; class: string; path: number[] }[];
}
interface WaterFile {
  areas: { name: string | null; type: string; ring?: number[] }[];
}

const ROAD_WIDTH: Record<string, number> = {
  motorway: 40,
  trunk: 34,
  primary: 26,
  secondary: 20,
  tertiary: 16,
  residential: 9,
  service: 5,
  footway: 3,
  cycleway: 3,
  path: 3,
  track: 4,
};

function loadCity(city: string): {
  parks: ParkFile['items'];
  roads: RoadObstacle[];
  water: WaterPolygon[];
  buildings: BuildingObstacle[];
} {
  const parks = readJson<ParkFile>(`${city}/parks.json`).items;
  const roads = readJson<RoadFile>(`${city}/roads.json`).items.map((road) => ({
    path: road.path,
    width: ROAD_WIDTH[road.class] ?? 9,
    roadClass: road.class,
  }));
  const water = readJson<WaterFile>(`${city}/water.json`).areas
    .filter((area): area is { name: string | null; type: string; ring: number[] } => Array.isArray(area.ring))
    .map((area) => ({ ring: area.ring, name: area.name, type: area.type }));

  const buffer = readFileSync(join(ROOT, 'public/assets', city, 'buildings.bin'));
  const buildings: BuildingObstacle[] = [];
  for (let offset = 0; offset + 32 <= buffer.length; offset += 32) {
    buildings.push({
      east: buffer.readFloatLE(offset),
      north: -buffer.readFloatLE(offset + 4),
      width: buffer.readFloatLE(offset + 8),
      depth: buffer.readFloatLE(offset + 12),
      rotation: buffer.readFloatLE(offset + 20),
    });
  }
  return { parks, roads, water, buildings };
}

function square(size: number): number[] {
  const half = size / 2;
  return [-half, -half, half, -half, half, half, -half, half, -half, -half];
}

function checkTreesInsideParks(layout: ParkLayout): void {
  for (const park of layout.parks) {
    for (const tree of park.trees) {
      const point = { east: tree.east, north: tree.north };
      const ring = park.fragments[tree.fragment]?.ring;
      expect(ring).toBeTruthy();
      expect(pointInPolygon(point, ring)).toBe(true);
      expect(distanceToRing(point, ring)).toBeGreaterThanOrEqual(6.4);
    }
  }
}

describe('parkLayout：多边形内缩', () => {
  it('方形内缩 5m 后仍是简单多边形，四边各退 5m', () => {
    const ring = [
      { east: 0, north: 0 },
      { east: 100, north: 0 },
      { east: 100, north: 100 },
      { east: 0, north: 100 },
    ];
    const inset = offsetRingInward(ring, 5);
    expect(inset.length).toBe(4);
    expect(Math.min(...inset.map((point) => point.east))).toBeCloseTo(5, 6);
    expect(Math.max(...inset.map((point) => point.east))).toBeCloseTo(95, 6);
    expect(Math.min(...inset.map((point) => point.north))).toBeCloseTo(5, 6);
    expect(Math.max(...inset.map((point) => point.north))).toBeCloseTo(95, 6);
    expect(inset.every((point) => pointInPolygon(point, ring))).toBe(true);
  });

  it('凹多边形内缩不会自交（L 形）', () => {
    const ring = [
      { east: 0, north: 0 },
      { east: 100, north: 0 },
      { east: 100, north: 40 },
      { east: 40, north: 40 },
      { east: 40, north: 100 },
      { east: 0, north: 100 },
    ];
    const inset = offsetRingInward(ring, 6);
    expect(inset.length).toBeGreaterThanOrEqual(6);
    // 每个内缩点都必须落在原多边形内
    for (const point of inset) expect(pointInPolygon(point, ring)).toBe(true);
  });
});

describe('parkLayout：合成公园', () => {
  const parks = [{ name: '测试公园', ring: square(200) }];
  const roads: RoadObstacle[] = [
    { path: [105, -200, 105, 200], width: 16, roadClass: 'tertiary' },
    { path: [-200, 105, 200, 105], width: 16, roadClass: 'tertiary' },
  ];
  const water: WaterPolygon[] = [
    { name: '园内湖', type: 'lake', ring: [20, 20, 55, 20, 55, 50, 20, 50, 20, 20] },
  ];
  const waterPolygon = [
    { east: 20, north: 20 },
    { east: 55, north: 20 },
    { east: 55, north: 50 },
    { east: 20, north: 50 },
  ];
  const buildings: BuildingObstacle[] = [{ east: -30, north: -30, width: 14, depth: 10, rotation: 0.3 }];

  it('园路 / 广场 / 乔木数量与约束成立', () => {
    const layout = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    const park = layout.parks[0];
    expect(park.trees.length).toBeGreaterThanOrEqual(40);
    expect(park.trees.length).toBeLessThanOrEqual(150);

    const loops = park.paths.filter((path) => path.kind === 'loop');
    const branches = park.paths.filter((path) => path.kind === 'branch');
    expect(loops).toHaveLength(1);
    expect(branches.length).toBeGreaterThanOrEqual(2);
    expect(branches.length).toBeLessThanOrEqual(4);
    for (const path of park.paths) {
      expect(path.width).toBeGreaterThanOrEqual(3);
      expect(path.width).toBeLessThanOrEqual(5);
      for (const point of loops[0].points) {
        expect(pointInPolygon(point, park.fragments[0].ring)).toBe(true);
      }
    }
    // 至少一条支路接到外部道路中心线（接口对得上）
    const reachesRoad = branches.some((branch) =>
      branch.points.some((point) => Math.abs(point.east - 105) < 0.6),
    );
    expect(reachesRoad).toBe(true);

    expect(park.plazas.length).toBeGreaterThanOrEqual(1);
    expect(park.plazas.length).toBeLessThanOrEqual(2);

    for (const tree of park.trees) {
      const point = { east: tree.east, north: tree.north };
      expect(pointInPolygon(point, park.fragments[0].ring)).toBe(true);
      expect(distanceToRing(point, park.fragments[0].ring)).toBeGreaterThanOrEqual(6.4);
      // 不进水、不压建筑、不压园路
      expect(pointInPolygon(point, waterPolygon)).toBe(false);
      for (const path of park.paths) {
        expect(distanceToPolyline(point, path.points)).toBeGreaterThan(path.width / 2 + 1.3);
      }
      for (const plaza of park.plazas) {
        expect(Math.hypot(point.east - plaza.center.east, point.north - plaza.center.north)).toBeGreaterThan(
          plaza.radius + 1.9,
        );
      }
      const localX = (tree.east - buildings[0].east) * Math.cos(-buildings[0].rotation) -
        (tree.north - buildings[0].north) * Math.sin(-buildings[0].rotation);
      const localY = (tree.east - buildings[0].east) * Math.sin(-buildings[0].rotation) +
        (tree.north - buildings[0].north) * Math.cos(-buildings[0].rotation);
      const outside = Math.hypot(
        Math.max(0, Math.abs(localX) - buildings[0].width / 2),
        Math.max(0, Math.abs(localY) - buildings[0].depth / 2),
      );
      expect(outside).toBeGreaterThanOrEqual(2.1);
    }

    const species = new Set(park.trees.map((tree) => tree.species));
    expect(species.size).toBe(3);
  });

  it('固定种子：重复构建输出一致', () => {
    const first = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    const second = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    expect(second.signature).toBe(first.signature);
    expect(second.parks[0].trees).toEqual(first.parks[0].trees);
    expect(second.parks[0].paths).toEqual(first.parks[0].paths);
  });

  it('乔木成组分布，不是均匀撒点', () => {
    const layout = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    const trees = layout.parks[0].trees;
    const nearby = trees.filter((tree) =>
      trees.some(
        (other) =>
          other !== tree && Math.hypot(other.east - tree.east, other.north - tree.north) < 8.5,
      ),
    );
    expect(nearby.length / trees.length).toBeGreaterThan(0.45);
    // 至少有一个 20m 半径内 ≥4 棵的树簇
    expect(
      trees.some(
        (center) =>
          trees.filter(
            (tree) => Math.hypot(tree.east - center.east, tree.north - center.north) < 20,
          ).length >= 4,
      ),
    ).toBe(true);
  });

  it('园内水体生成连续驳岸（不跳过顶点、不切成直角）', () => {
    const layout = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    expect(layout.revetments).toHaveLength(1);
    const revetment = layout.revetments[0];
    expect(revetment.inner).toHaveLength(4);
    expect(revetment.outer).toHaveLength(4);
    for (let index = 0; index < revetment.inner.length; index += 1) {
      expect(revetment.inner[index]).toEqual({
        east: [20, 55, 55, 20][index],
        north: [20, 20, 50, 50][index],
      });
      const outer = revetment.outer[index];
      const inner = revetment.inner[index];
      expect(Math.hypot(outer.east - inner.east, outer.north - inner.north)).toBeCloseTo(4, 0);
    }
  });
});

describe('parkLayout：两城真实资产', () => {
  for (const city of ['zhuzhou', 'changsha'] as const) {
    const assets = loadCity(city);

    it(`${city}：每园 40–150 棵、边界内缩、避开建筑 / 道路 / 水体`, () => {
      const layout = buildParkLayout(assets.parks, {
        cityId: city,
        roads: assets.roads,
        water: assets.water,
        buildings: assets.buildings,
        halfExtent: 2000,
      });
      expect(layout.parks).toHaveLength(10);
      expect(layout.treeCount).toBeLessThanOrEqual(1500);
      for (const park of layout.parks) {
        expect(park.trees.length).toBeGreaterThanOrEqual(40);
        expect(park.trees.length).toBeLessThanOrEqual(150);
        expect(park.paths.filter((path) => path.kind === 'loop')).toHaveLength(1);
        const branches = park.paths.filter((path) => path.kind === 'branch');
        expect(branches.length).toBeGreaterThanOrEqual(2);
        expect(branches.length).toBeLessThanOrEqual(4);
        expect(park.plazas.length).toBeGreaterThanOrEqual(1);
        expect(park.plazas.length).toBeLessThanOrEqual(2);
      }
      checkTreesInsideParks(layout);
      // 两城都有水面驳岸；神农湖必须在内
      expect(layout.revetments.length).toBeGreaterThan(0);
      if (city === 'zhuzhou') {
        expect(layout.revetments.some((item) => item.name === '神农湖')).toBe(true);
      }
      const repeat = buildParkLayout(assets.parks, {
        cityId: city,
        roads: assets.roads,
        water: assets.water,
        buildings: assets.buildings,
        halfExtent: 2000,
      });
      expect(repeat.signature).toBe(layout.signature);
    });
  }
});
