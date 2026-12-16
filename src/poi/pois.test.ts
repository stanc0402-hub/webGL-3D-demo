import { describe, expect, it } from 'vitest';
import { BUILDING_FLAGS, type BuildingRecord } from '../assets/schema';
import {
  POI_BUILDING_RADIUS_M,
  buildPoiBuildingMap,
  buildPois,
  nearestBuilding,
  resolveBuildingCard,
  type Poi,
} from './pois';

const HEIGHT = 55;

function building(x: number, z: number, flags = BUILDING_FLAGS.CAST_SHADOW): BuildingRecord {
  return { x, z, width: 12, depth: 10, height: 18, rotation: 0, materialId: 0, flags };
}

function park(name: string, east: number, north: number) {
  return {
    name,
    type: 'park',
    source: 'procedural',
    ring: [east - 10, north - 10, east + 10, north - 10, east + 10, north + 10, east - 10, north + 10],
  };
}

const frame = {
  toGeo: ({ east, north }: { east: number; north: number }) => ({
    lat: 27.8213698 + north / 111_320,
    lon: 113.1284767 + east / 98_000,
    height: 0,
  }),
};

describe('POI 数据集派生', () => {
  // 建筑记录 z 是场景坐标（南为正），POI 的 north 取反
  const buildings = [building(0, 0), building(100, -100), building(-500, 500)];
  const parks = Array.from({ length: 10 }, (_, index) =>
    park(`程序化公园 P${String(index + 1).padStart(2, '0')}`, index * 20, index * 20),
  );
  const roads = [
    { name: '株洲大桥', class: 'primary', path: [500, 400, 600, 400] },
    { name: '株洲大桥', class: 'primary', path: [500, 400, 600, 400] },
    { name: '天元大桥', class: 'secondary', path: [-400, 300, -300, 300] },
    { name: '徐家桥商业步行街', class: 'tertiary', path: [0, 0, 50, 0] },
    { name: '海天路', class: 'primary', path: [0, 100, 100, 100] },
  ];

  const pois = buildPois({
    parks: { items: parks },
    roads: { items: roads },
    buildings,
    frame,
    heightAt: () => HEIGHT,
    landmarkBuildingId: 0,
  });

  it('神农城 + 10 个公园 + 2 座桥，id 唯一', () => {
    expect(pois.filter((poi) => poi.kind === 'landmark')).toHaveLength(1);
    expect(pois.filter((poi) => poi.kind === 'park')).toHaveLength(10);
    // 同名桥去重、步行街排除
    expect(pois.filter((poi) => poi.kind === 'bridge').map((poi) => poi.titleZh)).toEqual([
      '株洲大桥',
      '天元大桥',
    ]);
    expect(new Set(pois.map((poi) => poi.id)).size).toBe(pois.length);
  });

  it('公园名直接取 parks.json，不造新名字', () => {
    const parksOut = pois.filter((poi) => poi.kind === 'park');
    expect(parksOut.map((poi) => poi.titleZh)).toEqual(parks.map((item) => item.name));
    expect(parksOut[0].titleEn).toBe('Procedural Park P01');
  });

  it('每个 POI 都有中英标题、正文、经纬度、DEM 高程、来源与插画占位', () => {
    for (const poi of pois) {
      expect(poi.titleZh.length).toBeGreaterThan(0);
      expect(poi.titleEn.length).toBeGreaterThan(0);
      expect(poi.body.length).toBeGreaterThan(0);
      expect(Number.isFinite(poi.lat)).toBe(true);
      expect(Number.isFinite(poi.lon)).toBe(true);
      expect(poi.elevation).toBe(HEIGHT);
      expect(poi.source).toMatch(/parks\.json|roads\.json|box_definition/);
      expect(poi.illustrationLabel).toBe('AI 示意插画占位');
    }
  });

  it('来源里写明派生方式，正文明确是程序化 / 示意数据', () => {
    const landmark = pois[0];
    expect(landmark.source).toContain('地标建筑记录 #0');
    expect(landmark.body).toContain('程序化占位');
    const parkPoi = pois.find((poi) => poi.kind === 'park');
    expect(parkPoi?.source).toContain('环多边形质心');
    expect(parkPoi?.body).toContain('程序化生成');
    const bridge = pois.find((poi) => poi.kind === 'bridge');
    expect(bridge?.source).toContain('折线中点');
    expect(bridge?.body).toContain('未建模真实桥型');
  });

  it('关联建筑只在半径内，超出则 buildingId 为 null', () => {
    for (const poi of pois) {
      if (poi.buildingId === null) continue;
      const record = buildings[poi.buildingId];
      expect(Math.hypot(record.x - poi.east, record.z + poi.north)).toBeLessThanOrEqual(
        POI_BUILDING_RADIUS_M,
      );
    }
  });

  it('数据里没有桥名时直接跳过，不补假数据', () => {
    const noBridge = buildPois({
      parks: { items: parks.slice(0, 1) },
      roads: { items: [{ name: '海天路', class: 'primary', path: [0, 0, 100, 0] }] },
      buildings,
      frame,
      heightAt: () => HEIGHT,
      landmarkBuildingId: 0,
    });
    expect(noBridge.filter((poi) => poi.kind === 'bridge')).toHaveLength(0);
    expect(noBridge).toHaveLength(2);
  });
});

describe('建筑 → POI 反查', () => {
  const buildings = [building(0, 0), building(100, -100), building(60, 0), building(900, -900)];
  const parks = [park('程序化公园 P01', 100, 100), park('程序化公园 P02', 60, 0)];
  const roads = [{ name: '株洲大桥', class: 'primary', path: [500, 0, 600, 0] }];
  const pois = buildPois({
    parks: { items: parks },
    roads: { items: roads },
    buildings,
    frame,
    heightAt: () => HEIGHT,
    landmarkBuildingId: 0,
  });

  it('关联表只收有 buildingId 的 POI', () => {
    const map = buildPoiBuildingMap(pois);
    for (const [buildingId, poi] of map) {
      expect(poi.buildingId).toBe(buildingId);
      expect(poi.kind === 'landmark' || poi.kind === 'park' || poi.kind === 'bridge').toBe(true);
    }
    expect(map.size).toBeGreaterThanOrEqual(2);
  });

  it('连续 20 次切换（POI / 普通建筑交替）不串卡', () => {
    const sequence = Array.from({ length: 20 }, (_, index) => (index % 2 === 0 ? 1 : 3));
    let last: Poi | null = null;
    for (const buildingId of sequence) {
      const resolved = resolveBuildingCard(pois, buildingId);
      if (buildingId === 1) {
        expect(resolved?.kind).toBe('park');
        expect(resolved?.titleZh).toBe('程序化公园 P01');
      } else {
        expect(resolved).toBeNull();
      }
      // 每次解析都独立于上一次结果
      if (last && resolved) expect(resolved.id).not.toBe(last.id);
      last = resolved;
    }
  });

  it('nearestBuilding 跳过地下结构', () => {
    const withUnderground = [
      building(0, 0, BUILDING_FLAGS.UNDERGROUND),
      building(40, 0),
    ];
    const nearest = nearestBuilding(withUnderground, 0, 0);
    expect(nearest?.id).toBe(1);
  });
});
