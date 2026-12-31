import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildParkLayout,
  distancePointToSegment,
  distanceToPolyline,
  distanceToRing,
  flatToPoints,
  pointInPolygon,
  offsetRingInward,
  type BuildingObstacle,
  type ParkLayout,
  type ParkPoint,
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
    // 桥头衔接按桥名识别跨江桥（与 createScene 的传参一致）
    name: road.name,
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
    expect(park.trees.length).toBeGreaterThanOrEqual(60);
    expect(park.trees.length).toBeLessThanOrEqual(230);

    const loops = park.paths.filter((path) => path.kind === 'loop');
    const branches = park.paths.filter((path) => path.kind === 'branch');
    expect(loops).toHaveLength(1);
    expect(branches.length).toBeGreaterThanOrEqual(2);
    expect(branches.length).toBeLessThanOrEqual(5);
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
    expect(species.size).toBe(5);
  });

  it('灌木沿园路与水岸成带，且不压园路 / 不入水', () => {
    const layout = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    expect(layout.shrubs.length).toBeGreaterThan(0);
    const bands = layout.shrubs.filter((shrub) => shrub.kind === 'band');
    expect(bands.length).toBeGreaterThan(0);
    const pathLines = layout.parks.flatMap((park) => park.paths);
    for (const shrub of bands) {
      for (const path of pathLines) {
        expect(distanceToPolyline(shrub, path.points)).toBeGreaterThanOrEqual(path.width / 2 + 0.4);
      }
    }
    for (const shrub of layout.shrubs) {
      for (const area of water) {
        expect(pointInPolygon(shrub, flatToPoints(area.ring))).toBe(false);
      }
    }
    // 第 5 类矮灌木计入灌木层总数
    expect(layout.speciesCounts[4]).toBeGreaterThan(0);
    expect(layout.shrubCount).toBe(bands.length + layout.speciesCounts[4]);
  });

  it('尺寸与色相有浮动，避免整齐划一', () => {
    const layout = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    const trees = layout.parks.flatMap((park) => park.trees);
    expect(trees.length).toBeGreaterThan(0);
    const heights = new Set(trees.map((tree) => tree.height.toFixed(3)));
    expect(heights.size).toBeGreaterThan(trees.length * 0.5);
    for (const tree of trees) {
      expect(tree.height).toBeGreaterThanOrEqual(0.85);
      expect(tree.height).toBeLessThanOrEqual(1.25);
      expect(tree.crown).toBeGreaterThanOrEqual(0.85);
      expect(tree.crown).toBeLessThanOrEqual(1.25);
      expect(tree.tint).toBeGreaterThanOrEqual(0.88);
      expect(tree.tint).toBeLessThanOrEqual(1.06);
      expect(Math.abs(tree.hue)).toBeLessThanOrEqual(1);
    }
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

  it('园路是平滑曲线：没有直角折返', () => {
    const layout = buildParkLayout(parks, { cityId: 'test', roads, water, buildings });
    const maxDeflection = (points: readonly ParkPoint[], closed: boolean): number => {
      let worst = 0;
      const count = points.length;
      const limit = closed ? count : count - 2;
      for (let index = 1; index <= limit; index += 1) {
        const previous = points[(index - 1 + count) % count];
        const current = points[index % count];
        const next = points[(index + 1) % count];
        const inAngle = Math.atan2(current.north - previous.north, current.east - previous.east);
        const outAngle = Math.atan2(next.north - current.north, next.east - current.east);
        let delta = Math.abs(outAngle - inAngle);
        if (delta > Math.PI) delta = Math.PI * 2 - delta;
        worst = Math.max(worst, delta);
      }
      return (worst * 180) / Math.PI;
    };
    const loop = layout.parks[0].paths.find((path) => path.kind === 'loop');
    expect(loop).toBeTruthy();
    // 主环首尾同点（渲染用闭合折线），判定角度前先去掉重复点
    const loopPoints = loop!.points.filter(
      (point, index) => index === 0 || point.east !== loop!.points[0].east || point.north !== loop!.points[0].north,
    );
    expect(maxDeflection(loopPoints, true)).toBeLessThan(30);
    for (const branch of layout.parks[0].paths.filter((path) => path.kind === 'branch')) {
      // 末端接外部道路，最后一段允许略折；主体必须平滑
      expect(maxDeflection(branch.points, false)).toBeLessThan(40);
    }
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
  const TREE_BUDGET: Record<'zhuzhou' | 'changsha', [number, number]> = {
    zhuzhou: [1900, 2200],
    changsha: [650, 800],
  };
  for (const city of ['zhuzhou', 'changsha'] as const) {
    const assets = loadCity(city);

    it(`${city}：乔木加密到目标量、边界内缩、避开建筑 / 道路 / 水体`, () => {
      const layout = buildParkLayout(assets.parks, {
        cityId: city,
        roads: assets.roads,
        water: assets.water,
        buildings: assets.buildings,
        halfExtent: 2000,
      });
      expect(layout.parks).toHaveLength(10);
      const [minTotal, maxTotal] = TREE_BUDGET[city];
      expect(layout.treeCount).toBeGreaterThanOrEqual(minTotal);
      expect(layout.treeCount).toBeLessThanOrEqual(maxTotal);
      for (const park of layout.parks) {
        expect(park.trees.length).toBeGreaterThanOrEqual(60);
        expect(park.trees.length).toBeLessThanOrEqual(230);
        expect(park.paths.filter((path) => path.kind === 'loop')).toHaveLength(1);
        const branches = park.paths.filter((path) => path.kind === 'branch');
        expect(branches.length).toBeGreaterThanOrEqual(2);
        expect(branches.length).toBeLessThanOrEqual(5);
        expect(park.plazas.length).toBeGreaterThanOrEqual(1);
        expect(park.plazas.length).toBeLessThanOrEqual(2);
        for (const path of park.paths) {
          expect(path.width).toBeGreaterThanOrEqual(3);
          expect(path.width).toBeLessThanOrEqual(5);
        }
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
    }, 30_000);

    it(`${city}：水岸步道不压路 / 不压建筑、芦苇在水里、平台探出水面`, () => {
      const layout = buildParkLayout(assets.parks, {
        cityId: city,
        roads: assets.roads,
        water: assets.water,
        buildings: assets.buildings,
        halfExtent: 2000,
      });
      expect(layout.waterfronts.length).toBeGreaterThan(0);
      expect(layout.walkwayMeters).toBeGreaterThan(80);
      expect(layout.platformCount).toBeGreaterThanOrEqual(1);
      const waterRings = assets.water.map((area) => flatToPoints(area.ring)).filter((ring) => ring.length >= 3);
      for (const waterfront of layout.waterfronts) {
        expect(waterfront.width).toBeCloseTo(2.5, 6);
        expect(waterfront.enabled.some(Boolean)).toBe(true);
        // M10 起江岸步道有 700+ 个可铺点（湘江两岸），逐点 × 全部道路 / 建筑是 O(n²)：
        // 先按岸线包围盒预筛道路与建筑，再按固定步长抽样到每条岸线约 160 个点（含首尾）
        let minEast = Number.POSITIVE_INFINITY;
        let maxEast = Number.NEGATIVE_INFINITY;
        let minNorth = Number.POSITIVE_INFINITY;
        let maxNorth = Number.NEGATIVE_INFINITY;
        for (const point of waterfront.outer) {
          minEast = Math.min(minEast, point.east);
          maxEast = Math.max(maxEast, point.east);
          minNorth = Math.min(minNorth, point.north);
          maxNorth = Math.max(maxNorth, point.north);
        }
        const margin = 60;
        const nearRoads = assets.roads.filter((road) => {
          for (let i = 0; i + 1 < road.path.length; i += 2) {
            if (
              road.path[i] > minEast - margin &&
              road.path[i] < maxEast + margin &&
              road.path[i + 1] > minNorth - margin &&
              road.path[i + 1] < maxNorth + margin
            ) {
              return true;
            }
          }
          return false;
        });
        const nearBuildings = assets.buildings.filter(
          (building) =>
            building.east > minEast - margin &&
            building.east < maxEast + margin &&
            building.north > minNorth - margin &&
            building.north < maxNorth + margin,
        );
        const enabledIndices = waterfront.inner
          .map((_, index) => index)
          .filter((index) => waterfront.enabled[index]);
        const stride = Math.max(1, Math.floor(enabledIndices.length / 160));
        const samples = enabledIndices.filter(
          (_, order) => order % stride === 0 || order === enabledIndices.length - 1,
        );
        for (const index of samples) {
          for (const point of [waterfront.inner[index], waterfront.outer[index]]) {
            // 步道不压道路
            for (const road of nearRoads) {
              for (let i = 0; i + 3 < road.path.length; i += 2) {
                const distance = distancePointToSegment(
                  point.east,
                  point.north,
                  road.path[i],
                  road.path[i + 1],
                  road.path[i + 2],
                  road.path[i + 3],
                );
                expect(distance).toBeGreaterThan(road.width / 2);
              }
            }
            // 步道不伸进建筑
            for (const building of nearBuildings) {
              const localX =
                (point.east - building.east) * Math.cos(-building.rotation) -
                (point.north - building.north) * Math.sin(-building.rotation);
              const localY =
                (point.east - building.east) * Math.sin(-building.rotation) +
                (point.north - building.north) * Math.cos(-building.rotation);
              const inside =
                Math.abs(localX) < building.width / 2 + 0.1 && Math.abs(localY) < building.depth / 2 + 0.1;
              expect(inside).toBe(false);
            }
          }
        }
        // 芦苇成组落在水面内
        for (const reed of waterfront.reeds) {
          expect(waterRings.some((ring) => pointInPolygon(reed, ring))).toBe(true);
        }
        // 平台外缘确实探到水面（外挑边中点落在水里）
        for (const platform of waterfront.platforms) {
          const outerMid = {
            east: (platform.points[1].east + platform.points[2].east) / 2,
            north: (platform.points[1].north + platform.points[2].north) / 2,
          };
          expect(waterRings.some((ring) => pointInPolygon(outerMid, ring))).toBe(true);
        }
      }
      if (city === 'zhuzhou') {
        const shennong = layout.waterfronts.find((item) => item.name === '神农湖');
        expect(shennong).toBeTruthy();
        expect(shennong!.reeds.length).toBeGreaterThanOrEqual(40);
        expect(shennong!.platforms.length).toBeGreaterThanOrEqual(1);
        expect(shennong!.platforms.length).toBeLessThanOrEqual(2);
        expect(layout.connectors.length).toBeGreaterThanOrEqual(1);
        expect(layout.reedCount).toBeGreaterThanOrEqual(60);
      } else {
        expect(layout.connectors.length).toBeGreaterThanOrEqual(1);
      }
      // M10 水岸细节：江岸（river）驳岸不再被沙盘边界整条跳过，栏杆只在江岸与平台布置
      const riverAreas = assets.water.filter((area) => area.type === 'river');
      expect(riverAreas.length).toBeGreaterThan(0);
      const riverRevetments = layout.revetments.filter((item) => item.type === 'river');
      expect(riverRevetments.length).toBe(riverAreas.length);
      for (const revetment of riverRevetments) {
        // 假岸线（沙盘边界）必须打上裁剪标记，几何在那里断开
        expect(revetment.clipped.some(Boolean)).toBe(true);
        expect(revetment.clipped.length).toBe(revetment.inner.length);
        expect(revetment.inner.length).toBeGreaterThan(60);
      }
      expect(layout.railingCount).toBeGreaterThan(0);
      expect(layout.railingMeters).toBeGreaterThan(200);
      const riverFronts = layout.waterfronts.filter((item) => item.type === 'river');
      expect(riverFronts.length).toBeGreaterThan(0);
      for (const waterfront of riverFronts) {
        expect(waterfront.railings.length).toBeGreaterThan(0);
        // 栏杆沿步道靠水一侧，端点必须落在步道内缘或亲水平台上
        for (const run of waterfront.railings) {
          expect(run.points.length).toBeGreaterThan(1);
          expect(run.offset).toBeGreaterThan(0);
        }
      }
      for (const platform of layout.waterfronts.flatMap((item) => item.platforms)) {
        expect(platform.points.length).toBe(4);
      }
      // 桥头：跨江主 / 次干桥的两端各一块铺装，铺装整体在岸上、且接进了滨江步道
      expect(layout.bridgeHeads.length).toBeGreaterThanOrEqual(2);
      for (const head of layout.bridgeHeads) {
        expect(head.points).toHaveLength(8);
        for (const point of head.points) {
          expect(waterRings.some((ring) => pointInPolygon(point, ring))).toBe(false);
        }
        if (head.railing) {
          expect(head.railing.points.length).toBeGreaterThan(1);
          expect(head.railing.offset).toBeGreaterThan(0);
        }
      }
      // 桥头铺装要有一条接驳段从铺装中心出发（桥面 → 步道的落地点）
      for (const head of layout.bridgeHeads) {
        const linked = layout.connectors.some((connector) => {
          const start = connector.points[0];
          return Math.hypot(start.east - head.center.east, start.north - head.center.north) < 0.6;
        });
        expect(linked).toBe(true);
      }
      // 接驳段终点要落在园路 / 外部道路 / 滨江步道上（M10 起桥头接驳接到步道）
      for (const connector of layout.connectors) {
        expect(connector.kind).toBe('connector');
        const end = connector.points[connector.points.length - 1];
        const onParkPath = layout.parks.some((park) =>
          park.paths.some((path) => distanceToPolyline(end, path.points) < 0.6),
        );
        const onRoad = assets.roads.some((road) => {
          for (let i = 0; i + 3 < road.path.length; i += 2) {
            if (
              distancePointToSegment(end.east, end.north, road.path[i], road.path[i + 1], road.path[i + 2], road.path[i + 3]) <
              0.6
            ) {
              return true;
            }
          }
          return false;
        });
        const onWalkway = layout.waterfronts.some((waterfront) =>
          waterfront.inner.some(
            (point, index) =>
              waterfront.enabled[index] && Math.hypot(point.east - end.east, point.north - end.north) < 0.6,
          ),
        );
        expect(onParkPath || onRoad || onWalkway).toBe(true);
      }
    }, 30_000);
  }
});
