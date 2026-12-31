import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildParkDetail } from './parkDetail';
import { buildParkLayout, type BuildingObstacle, type RoadObstacle, type WaterPolygon } from './parkLayout';

const ROOT = process.cwd();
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

function loadCity(city: string) {
  const parks = JSON.parse(readFileSync(join(ROOT, `public/assets/${city}/parks.json`), 'utf8')) as {
    items: { name: string; ring: number[]; rings?: number[][] }[];
  };
  const roadFile = JSON.parse(readFileSync(join(ROOT, `public/assets/${city}/roads.json`), 'utf8')) as {
    items: { name: string | null; class: string; path: number[] }[];
  };
  const roads: RoadObstacle[] = roadFile.items.map((road) => ({
    path: road.path,
    width: ROAD_WIDTH[road.class] ?? 9,
    roadClass: road.class,
    name: road.name,
  }));
  const waterFile = JSON.parse(readFileSync(join(ROOT, `public/assets/${city}/water.json`), 'utf8')) as {
    areas: { name: string | null; type: string; ring?: number[] }[];
  };
  const water: WaterPolygon[] = waterFile.areas
    .filter((area): area is { name: string | null; type: string; ring: number[] } => Array.isArray(area.ring))
    .map((area) => ({ ring: area.ring, name: area.name, type: area.type }));

  const buffer = readFileSync(join(ROOT, `public/assets/${city}/buildings.bin`));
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
  return { parks: parks.items, roads, water, buildings };
}

describe('parkDetail：两城公园几何', () => {
  for (const city of ['zhuzhou', 'changsha'] as const) {
    it(`${city}：≤165k 三角形、4 个乔木 + 1 个灌木 draw call、公园地面复用一个 draw call`, () => {
      const assets = loadCity(city);
      const layout = buildParkLayout(assets.parks, {
        cityId: city,
        roads: assets.roads,
        water: assets.water,
        buildings: assets.buildings,
        halfExtent: 2000,
      });
      const detail = buildParkDetail({ layout, display: false, heightAt: () => 0 });
      const treeRange = city === 'zhuzhou' ? [1900, 2200] : [650, 800];
      expect(detail.stats.trees).toBeGreaterThanOrEqual(treeRange[0]);
      expect(detail.stats.trees).toBeLessThanOrEqual(treeRange[1]);
      expect(detail.stats.treeSpecies).toBe(5);
      expect(detail.stats.speciesCounts).toHaveLength(5);
      expect(detail.stats.speciesCounts.every((count) => count > 0)).toBe(true);
      expect(detail.stats.treeDrawCalls).toBe(4);
      expect(detail.stats.shrubDrawCalls).toBe(1);
      expect(detail.stats.shrubs).toBeGreaterThan(100);
      expect(detail.stats.flatDrawCalls).toBe(0);
      expect(detail.stats.triangles).toBeLessThanOrEqual(165_000);
      expect(detail.stats.triangles).toBeGreaterThan(20_000);
      expect(detail.stats.walkways).toBeGreaterThan(0);
      expect(detail.stats.walkwayMeters).toBeGreaterThan(80);
      expect(detail.stats.platforms).toBeGreaterThanOrEqual(1);
      expect(detail.stats.reeds).toBeGreaterThan(0);
      expect(detail.stats.connectors).toBeGreaterThanOrEqual(1);
      expect(detail.treeBuckets.reduce((sum, bucket) => sum + bucket.length, 0) + detail.stats.speciesCounts[4]).toBe(
        detail.stats.trees,
      );
      expect(detail.shrubInstances.length).toBe(detail.stats.shrubs);
      expect(detail.stats.flatTriangles).toBeGreaterThan(0);
      expect(detail.stats.treeTriangles).toBeGreaterThan(0);
      expect(detail.stats.shrubTriangles).toBeGreaterThan(0);
      expect(detail.stats.flatTriangles + detail.stats.treeTriangles + detail.stats.shrubTriangles).toBe(
        detail.stats.triangles,
      );

      // 顶点色至少覆盖草坪 / 斑块 / 园路 / 铺装 / 驳岸等多档颜色
      const colors = detail.flatGeometry.getAttribute('color');
      const unique = new Set<string>();
      for (let index = 0; index < colors.count; index += 1) {
        unique.add(
          `${colors.getX(index).toFixed(3)},${colors.getY(index).toFixed(3)},${colors.getZ(index).toFixed(3)}`,
        );
      }
      expect(unique.size).toBeGreaterThanOrEqual(8);

      // 重复构建结果一致（顶点与统计逐项相同）
      const again = buildParkDetail({ layout, display: false, heightAt: () => 0 });
      expect(again.stats.signature).toBe(detail.stats.signature);
      const firstPositions = detail.flatGeometry.getAttribute('position').array as Float32Array;
      const secondPositions = again.flatGeometry.getAttribute('position').array as Float32Array;
      expect(secondPositions.length).toBe(firstPositions.length);
      for (let index = 0; index < firstPositions.length; index += 1) {
        if (firstPositions[index] !== secondPositions[index]) {
          throw new Error(`顶点 ${index} 不一致：${firstPositions[index]} vs ${secondPositions[index]}`);
        }
      }
      detail.flatGeometry.dispose();
      again.flatGeometry.dispose();
      for (const geometry of detail.treeGeometries) geometry.dispose();
      for (const geometry of again.treeGeometries) geometry.dispose();
      detail.shrubGeometry.dispose();
      again.shrubGeometry.dispose();
    });
  }
});
