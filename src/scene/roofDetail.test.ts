import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBuildings, parseFootprints } from '../assets/readers';
import type { BuildingRecord, FootprintRecord } from '../assets/schema';
import {
  buildOsmGeometry,
  distanceToRing,
  insetRing,
  insetRingOrScale,
  pointInRing,
  ringArea,
  simplifyRingConvex,
  signedArea2,
  type Point2,
} from './footprints';
import {
  ROOF_DETAIL,
  buildRoofEquipment,
  parapetSpecFor,
  roofRingFor,
} from './roofDetail';
import { sortBuildingRecordIds } from './buildingLod';

const ROOT = process.cwd();

function loadCity(city: string): {
  records: BuildingRecord[];
  footprints: Map<number, FootprintRecord>;
} {
  const buildings = parseBuildings(
    (() => {
      const buffer = readFileSync(join(ROOT, 'public/assets', city, 'buildings.bin'));
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    })(),
  );
  const footprintChunk = parseFootprints(
    (() => {
      const buffer = readFileSync(join(ROOT, 'public/assets', city, 'footprints.bin'));
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    })(),
  );
  return {
    records: buildings.records,
    footprints: new Map(footprintChunk.records.map((item) => [item.buildingId, item])),
  };
}

const flatGround = (): number => 0;

/** 俯视顺时针方形环 */
function square(size: number): Point2[] {
  return [
    { x: 0, z: 0 },
    { x: 0, z: size },
    { x: size, z: size },
    { x: size, z: 0 },
  ];
}

describe('roofDetail：女儿墙轮廓', () => {
  it('insetRing 对正方形内缩后面积变小且仍在原环内', () => {
    const ring = square(10);
    const inset = insetRing(ring, 1);
    expect(inset).not.toBeNull();
    const inner = inset as Point2[];
    expect(inner).toHaveLength(4);
    expect(ringArea(inner)).toBeCloseTo(64, 6);
    for (const point of inner) expect(pointInRing(point, ring)).toBe(true);
  });

  it('凹多边形斜接失败时可退回质心缩放，仍是合法的小环', () => {
    const lShape: Point2[] = [
      { x: 0, z: 0 },
      { x: 0, z: 20 },
      { x: 10, z: 20 },
      { x: 10, z: 10 },
      { x: 20, z: 10 },
      { x: 20, z: 0 },
    ];
    // 保证输入是俯视顺时针
    const ring = signedArea2(lShape) > 0 ? lShape.slice().reverse() : lShape;
    const outer = insetRingOrScale(ring, 0.5);
    expect(outer).not.toBeNull();
    const result = outer as Point2[];
    expect(result.length).toBeGreaterThanOrEqual(3);
    expect(ringArea(result)).toBeLessThan(ringArea(ring));
    expect(ringArea(result)).toBeGreaterThan(0);
  });

  it('simplifyRingConvex 只删除接近共线的凸角，并保留至少 4 个点', () => {
    const ring: Point2[] = [
      { x: 0, z: 0 },
      { x: 0, z: 10 },
      { x: 5.05, z: 10 }, // 几乎共线，可删
      { x: 10, z: 10 },
      { x: 10, z: 0 },
    ];
    const simplified = simplifyRingConvex(ring, 0.25);
    expect(simplified.length).toBe(4);
    expect(ringArea(simplified)).toBeCloseTo(100, 1);
    // 四点环不再简化
    expect(simplifyRingConvex(square(10), 0.25)).toHaveLength(4);
  });

  it('parapetSpecFor 落在需求区间内且确定', () => {
    const record: BuildingRecord = {
      x: 12.3,
      z: -45.6,
      width: 30,
      depth: 20,
      height: 48,
      rotation: 0.2,
      materialId: 0,
      flags: 0,
    };
    const first = parapetSpecFor(record);
    const second = parapetSpecFor(record);
    expect(first).toEqual(second);
    expect(first.setback).toBeGreaterThanOrEqual(ROOF_DETAIL.parapetSetbackMinM);
    expect(first.setback).toBeLessThanOrEqual(ROOF_DETAIL.parapetSetbackMaxM);
    expect(first.height).toBeGreaterThanOrEqual(ROOF_DETAIL.parapetHeightMinM);
    expect(first.height).toBeLessThanOrEqual(ROOF_DETAIL.parapetHeightMaxM);
    expect(first.thickness).toBeGreaterThanOrEqual(ROOF_DETAIL.parapetThicknessMinM);
    expect(first.thickness).toBeLessThanOrEqual(ROOF_DETAIL.parapetThicknessMaxM);
  });
});

describe('roofDetail：屋顶设备布局', () => {
  it('两城真实资产：只落在大屋顶 / 高层、避开绿化、1–3 件、离边 ≥1.5m', () => {
    for (const city of ['zhuzhou', 'changsha'] as const) {
      const { records, footprints } = loadCity(city);
      const build = buildRoofEquipment({
        records,
        footprints,
        heightAt: flatGround,
      });
      expect(build.stats.items).toBe(build.boxes.length + build.cylinders.length);
      expect(build.stats.buildings).toBeGreaterThan(0);
      expect(build.stats.items).toBeGreaterThanOrEqual(build.stats.buildings);
      expect(build.stats.items).toBeLessThanOrEqual(build.stats.buildings * ROOF_DETAIL.equipmentMaxItems);

      const byBuilding = new Map<number, (typeof build.boxes)[number][]>();
      for (const item of [...build.boxes, ...build.cylinders]) {
        const record = records[item.buildingId];
        expect(record.height).toBeGreaterThanOrEqual(ROOF_DETAIL.equipmentMinHeightM);
        const ring = roofRingFor(record, footprints.get(item.buildingId)) as Point2[];
        expect(ringArea(ring)).toBeGreaterThanOrEqual(ROOF_DETAIL.equipmentMinRoofAreaM2);
        // 设备中心离屋顶边缘 ≥1.5m（并已含设备外接半径）
        expect(
          distanceToRing({ x: item.east, z: -item.north }, ring),
        ).toBeGreaterThanOrEqual(ROOF_DETAIL.equipmentEdgeMarginM);
        expect(item.height).toBeGreaterThan(0);
        const list = byBuilding.get(item.buildingId) ?? [];
        list.push(item);
        byBuilding.set(item.buildingId, list);
      }
      // 每栋不超过 3 件、件与件不重叠
      for (const list of byBuilding.values()) {
        expect(list.length).toBeLessThanOrEqual(ROOF_DETAIL.equipmentMaxItems);
        for (let i = 0; i < list.length; i += 1) {
          for (let j = i + 1; j < list.length; j += 1) {
            const a = list[i];
            const b = list[j];
            const ra = Math.hypot(a.width, a.depth) / 2;
            const rb = Math.hypot(b.width, b.depth) / 2;
            expect(Math.hypot(a.east - b.east, a.north - b.north)).toBeGreaterThanOrEqual(
              ra + rb,
            );
          }
        }
      }
    }
  });

  it('固定种子：同城重复构建签名与坐标一致', () => {
    const { records, footprints } = loadCity('changsha');
    const first = buildRoofEquipment({ records, footprints, heightAt: flatGround });
    const second = buildRoofEquipment({ records, footprints, heightAt: flatGround });
    expect(second.stats.signature).toBe(first.stats.signature);
    expect(second.stats.items).toBe(first.stats.items);
    expect(second.boxes[0]).toEqual(first.boxes[0]);
    expect(second.cylinders[0]).toEqual(first.cylinders[0]);
  });

  it('设备三角形预算：单件方体 10 / 圆柱 18，批次 2', () => {
    expect(ROOF_DETAIL.boxTriangles).toBe(10);
    expect(ROOF_DETAIL.cylinderTriangles).toBe(18);
    expect(ROOF_DETAIL.equipmentBatches).toBe(2);
    expect(ROOF_DETAIL.equipmentHideDistanceM).toBe(1200);
    expect(ROOF_DETAIL.equipmentShowDistanceM).toBeLessThan(ROOF_DETAIL.equipmentHideDistanceM);
  });
});

describe('roofDetail：女儿墙并入近档几何', () => {
  it('株洲 / 长沙：每栋非地下建筑都生成女儿墙，顶点区间与瓦片排序连续', () => {
    for (const city of ['zhuzhou', 'changsha'] as const) {
      const { records, footprints } = loadCity(city);
      const orderedIds = sortBuildingRecordIds(records);
      const data = buildOsmGeometry(
        orderedIds.flatMap((id) => {
          const footprint = footprints.get(id);
          return footprint ? [footprint] : [];
        }),
        records,
        flatGround,
        undefined,
        { orderedIds, parapetSpec: parapetSpecFor },
      );
      const nonUnderground = orderedIds.length;
      expect(data.stats.parapetBuildings).toBeGreaterThan(nonUnderground * 0.95);
      // 每条边 4 个三角形（外立面 2 + 内倾压顶 2）
      expect(data.stats.parapetTriangles).toBeGreaterThan(data.stats.parapetBuildings * 4);
      // entries 覆盖全部建筑；同瓦片的顶点 / 索引区间连续
      expect(data.entries.length).toBe(nonUnderground);
      for (let i = 1; i < data.entries.length; i += 1) {
        expect(data.entries[i].vertexStart).toBe(
          data.entries[i - 1].vertexStart + data.entries[i - 1].vertexCount,
        );
        expect(data.entries[i].indexStart).toBe(
          data.entries[i - 1].indexStart + data.entries[i - 1].indexCount,
        );
      }
      // 女儿墙顶点用 aFacadeType=3 标记，shader 据此跳过窗格
      expect(data.facadeTypes.some((value) => value === 3)).toBe(true);
    }
  });
});
