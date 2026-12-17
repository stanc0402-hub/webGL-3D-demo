import { describe, expect, it } from 'vitest';
import type { BuildingRecord, FootprintRecord } from '../assets/schema';
import {
  DSM_URBAN_OFFSET_M,
  buildBuildingFarGeometry,
  buildOsmGeometry,
  fitFootprint,
  fitHeights,
  fitRectangle,
  normalizeRingCw,
  signedArea2,
  skirtHeight,
  triangulateFootprint,
} from './footprints';

/** 10×10 方形，俯视顺时针（x/z 面积 < 0） */
const SQUARE = new Float32Array([0, 0, 0, 10, 10, 10, 10, 0]);

function record(overrides: Partial<BuildingRecord> = {}): BuildingRecord {
  return {
    x: 0,
    z: 0,
    width: 10,
    depth: 10,
    height: 20,
    rotation: 0,
    materialId: 0,
    flags: 0,
    ...overrides,
  };
}

function footprint(buildingId: number, vertices = SQUARE): FootprintRecord {
  return { buildingId, vertices, height: 20, materialId: 0, flags: 0 };
}

function triangleArea(
  points: readonly { x: number; z: number }[],
  a: number,
  b: number,
  c: number,
): number {
  const pa = points[a];
  const pb = points[b];
  const pc = points[c];
  return ((pb.x - pa.x) * (pc.z - pa.z) - (pb.z - pa.z) * (pc.x - pa.x)) / 2;
}

describe('footprint 三角化与绕向', () => {
  it('顺时针方形切成 2 个三角形，面积与绕向一致（屋顶法线 +Y）', () => {
    const ring = normalizeRingCw(SQUARE);
    const triangles = triangulateFootprint(SQUARE);
    expect(triangles).toHaveLength(6);
    let area = 0;
    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i];
      const b = triangles[i + 1];
      const c = triangles[i + 2];
      const triArea = triangleArea(ring, a, b, c);
      // 顺时针环：三角形有符号面积为负，对应法线 +Y
      expect(triArea).toBeLessThan(0);
      area += -triArea;
    }
    expect(area).toBeCloseTo(100, 6);
  });

  it('逆时针输入会先归一化，结果仍是 +Y', () => {
    const ccw = new Float32Array([0, 0, 10, 0, 10, 10, 0, 10]);
    const ring = normalizeRingCw(ccw);
    expect(signedArea2(ring)).toBeLessThan(0);
    const triangles = triangulateFootprint(ccw);
    expect(triangles).toHaveLength(6);
    for (let i = 0; i < triangles.length; i += 3) {
      expect(triangleArea(ring, triangles[i], triangles[i + 1], triangles[i + 2])).toBeLessThan(0);
    }
  });

  it('L 形凹多边形：n-2 个三角形，总面积不变', () => {
    // 俯视顺时针 L 形（面积 300）
    const l = new Float32Array([
      0, 0,
      0, 20,
      10, 20,
      10, 10,
      20, 10,
      20, 0,
    ]);
    const ring = normalizeRingCw(l);
    const triangles = triangulateFootprint(l);
    expect(triangles).toHaveLength((l.length / 2 - 2) * 3);
    let area = 0;
    for (let i = 0; i < triangles.length; i += 3) {
      area += -triangleArea(ring, triangles[i], triangles[i + 1], triangles[i + 2]);
    }
    expect(area).toBeCloseTo(300, 6);
  });

  it('闭合重复点会被去掉', () => {
    const closed = new Float32Array([0, 0, 0, 10, 10, 10, 10, 0, 0, 0]);
    expect(normalizeRingCw(closed)).toHaveLength(4);
    expect(triangulateFootprint(closed)).toHaveLength(6);
  });
});

describe('地形贴合与裙边', () => {
  it('裙边 = max(2m, 3×高差)，封顶 12m', () => {
    expect(skirtHeight(0)).toBe(2);
    expect(skirtHeight(0.4)).toBe(2);
    expect(skirtHeight(2)).toBe(6);
    expect(skirtHeight(10)).toBe(12);
  });

  it('基座取最低采样点，屋顶 = 地面 + 高度', () => {
    const fit = fitHeights([-5, -4, -4.5], 20);
    expect(fit.groundY).toBe(-5);
    expect(fit.reliefM).toBe(1);
    expect(fit.skirtM).toBe(3);
    expect(fit.baseY).toBe(-8);
    expect(fit.topY).toBe(15);
    expect(fit.gapM).toBe(0);
  });

  it('OSM footprint 采样顶点 + 中心，并做 3m DSM 修正', () => {
    const fit = fitFootprint(SQUARE, 0, 0, 20, () => 100);
    expect(fit.samples).toHaveLength(5);
    expect(fit.groundY).toBe(100 - DSM_URBAN_OFFSET_M);
    expect(fit.baseY).toBe(100 - DSM_URBAN_OFFSET_M - 2);
    expect(fit.topY).toBe(100 - DSM_URBAN_OFFSET_M + 20);
    expect(fit.gapM).toBe(0);
  });

  it('矩形四角 + 中心采样：坡地上高差与裙边同步增大', () => {
    // 东西向 0.1 的坡度：10m 宽 → 1m 高差
    const slope = (x: number) => 100 + x * 0.1;
    const fit = fitRectangle(record(), slope);
    expect(fit.samples).toHaveLength(5);
    expect(fit.reliefM).toBeCloseTo(1, 6);
    expect(fit.skirtM).toBeCloseTo(3, 6);
    // 四角最低高程 = 100 - 0.5，DSM 修正 3m，再向下裙边 3m
    expect(fit.baseY).toBeCloseTo(100 - 0.5 - DSM_URBAN_OFFSET_M - 3, 6);
  });

  it('旋转矩形仍取四角最值', () => {
    const flat = fitRectangle(record({ rotation: Math.PI / 4, width: 10, depth: 10 }), () => 80);
    expect(flat.reliefM).toBe(0);
    expect(flat.groundY).toBe(80 - DSM_URBAN_OFFSET_M);
  });
});

describe('OSM 合并几何与 faceIndex 映射', () => {
  const flat = () => 100;

  it('两栋方形 = 20 个三角形，三角形 → buildingId 一一对应', () => {
    const data = buildOsmGeometry(
      [footprint(0), footprint(1)],
      [record(), record({ x: 30 })],
      flat,
    );
    // 每栋：4 边 × 2 + 屋顶 2 = 10
    expect(data.stats.triangles).toBe(20);
    expect(data.triangleBuildingIds).toHaveLength(20);
    expect(data.indices).toHaveLength(60);
    expect([...data.triangleBuildingIds.slice(0, 10)]).toEqual(Array(10).fill(0));
    expect([...data.triangleBuildingIds.slice(10)]).toEqual(Array(10).fill(1));
    expect(data.stats.vertices).toBe(data.positions.length / 3);
    expect(data.vertexRanges.get(0)?.count).toBeGreaterThan(0);
  });

  it('墙体外法线水平、屋顶法线 +Y，索引不越界', () => {
    const data = buildOsmGeometry([footprint(0)], [record()], flat);
    let roof = 0;
    for (let i = 0; i < data.indices.length; i += 3) {
      expect(data.indices[i]).toBeLessThan(data.positions.length / 3);
      const normalIndex = data.indices[i];
      const ny = data.normals[normalIndex * 3 + 1];
      const nx = data.normals[normalIndex * 3];
      const nz = data.normals[normalIndex * 3 + 2];
      if (ny > 0.99) roof += 1;
      else {
        expect(Math.abs(ny)).toBeLessThan(1e-6);
        expect(Math.hypot(nx, nz)).toBeCloseTo(1, 5);
      }
    }
    expect(roof).toBe(2);
  });

  it('贴合后基座间隙 ≤0.2m，且基座不高于最低地面', () => {
    const bumpy = (x: number, z: number) => 100 + x * 0.2 + z * 0.1;
    const data = buildOsmGeometry([footprint(0)], [record()], bumpy);
    expect(data.stats.maxGapM).toBeLessThanOrEqual(0.2);
    for (let i = 0; i < data.baseYs.length; i += 1) {
      expect(data.baseYs[i]).toBeLessThanOrEqual(100 + 0.2 * 5 + 0.1 * 5 + 1e-3);
    }
  });

  it('坡度最大的建筑被标出来，冒烟截图用它定位', () => {
    const data = buildOsmGeometry(
      [footprint(0), footprint(1)],
      [record(), record({ x: 30 })],
      (x) => 100 + x * 0.05,
    );
    // 第二栋在 x=30，同样的坡度下采样高程更高，但高差由本地坡度决定；
    // 用不同的高度函数制造更陡的第二栋
    const steeper = buildOsmGeometry(
      [footprint(0), footprint(1)],
      [record(), record({ x: 30 })],
      (x) => 100 + x * (x > 20 ? 0.5 : 0.02),
    );
    expect(data.stats.slopeBuildingId).not.toBeNull();
    expect(steeper.stats.slopeBuildingId).toBe(1);
    expect(steeper.stats.slopeReliefM).toBeGreaterThan(data.stats.slopeReliefM);
  });
});

describe('建筑远档简化体块（LOD）', () => {
  /** 平地 100m，DSM 修正 3m → 地面 97m */
  const flat = () => 100;

  it('OSM footprint 用 AABB、程序化保留矩形：每栋 10 个三角形', () => {
    const footprints = new Map([[0, footprint(0)]]);
    const data = buildBuildingFarGeometry(
      [record(), record({ x: 100 })],
      footprints,
      flat,
      [0, 1],
    );

    expect(data.stats.osmBuildings).toBe(1);
    expect(data.stats.proceduralBuildings).toBe(1);
    expect(data.stats.buildings).toBe(2);
    expect(data.stats.triangles).toBe(20);
    expect(data.stats.vertices).toBe(40);
    expect(data.entries.map((entry) => entry.indexCount)).toEqual([30, 30]);
    expect(data.indices).toHaveLength(60);
  });

  it('高度不变：屋顶 = 地面 + 原始高度，基座不高于地面', () => {
    const data = buildBuildingFarGeometry(
      [record()],
      new Map([[0, footprint(0)]]),
      flat,
      [0],
    );
    const top = Math.max(...Array.from(data.positions).filter((_, index) => index % 3 === 1));
    const bottom = Math.min(...Array.from(data.positions).filter((_, index) => index % 3 === 1));
    expect(top).toBeCloseTo(100 - DSM_URBAN_OFFSET_M + 20, 6);
    expect(bottom).toBeLessThanOrEqual(100 - DSM_URBAN_OFFSET_M);
  });

  it('OSM AABB 覆盖原 footprint，程序化矩形保持尺寸与旋转', () => {
    const footprints = new Map([[0, footprint(0)]]);
    const data = buildBuildingFarGeometry(
      [record({ rotation: Math.PI / 4 }), record({ x: 100, width: 10, depth: 6, rotation: 0 })],
      footprints,
      flat,
      [0, 1],
    );

    // 第一栋（OSM）：footprint 是 (0,0)-(10,10)，AABB 世界范围 0..10
    const first = data.vertexRanges.get(0);
    expect(first).toBeTruthy();
    if (!first) return;
    const xs: number[] = [];
    const zs: number[] = [];
    for (let i = first.start; i < first.start + first.count; i += 1) {
      xs.push(data.positions[i * 3]);
      zs.push(data.positions[i * 3 + 2]);
    }
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(10, 6);
    expect(Math.min(...zs)).toBeCloseTo(0, 6);
    expect(Math.max(...zs)).toBeCloseTo(10, 6);

    // 第二栋（程序化）：10 × 6 的矩形，旋转 0 → 范围 95..105 / -3..3
    const second = data.vertexRanges.get(1);
    expect(second).toBeTruthy();
    if (!second) return;
    const sx: number[] = [];
    const sz: number[] = [];
    for (let i = second.start; i < second.start + second.count; i += 1) {
      sx.push(data.positions[i * 3]);
      sz.push(data.positions[i * 3 + 2]);
    }
    expect(Math.min(...sx)).toBeCloseTo(95, 6);
    expect(Math.max(...sx)).toBeCloseTo(105, 6);
    expect(Math.min(...sz)).toBeCloseTo(-3, 6);
    expect(Math.max(...sz)).toBeCloseTo(3, 6);

    // 旋转 45° 的 AABB 会把 10×10 撑到 ±7.07 —— 程序化保留旋转，不做 AABB 外扩
    const rotated = buildBuildingFarGeometry(
      [record({ rotation: Math.PI / 4 })],
      new Map(),
      flat,
      [0],
    );
    const rx: number[] = [];
    for (let i = 0; i < rotated.positions.length; i += 3) rx.push(rotated.positions[i]);
    expect(Math.max(...rx)).toBeCloseTo(Math.SQRT2 * 5, 6);
  });

  it('几何确定性：同输入两次生成逐字节一致', () => {
    const records = [record(), record({ x: 100, rotation: 0.3 })];
    const footprints = new Map([[0, footprint(0)]]);
    const a = buildBuildingFarGeometry(records, footprints, flat, [0, 1]);
    const b = buildBuildingFarGeometry(records, footprints, flat, [0, 1]);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.normals)).toEqual(Array.from(b.normals));
    expect(Array.from(a.colors)).toEqual(Array.from(b.colors));
    expect(Array.from(a.indices)).toEqual(Array.from(b.indices));
    expect(Array.from(a.triangleBuildingIds)).toEqual(Array.from(b.triangleBuildingIds));
  });

  it('远档 alpha 初始为 0（由 LOD 逐帧写入），索引区间按建筑连续', () => {
    const data = buildBuildingFarGeometry(
      [record(), record({ x: 100 })],
      new Map([[0, footprint(0)]]),
      flat,
      [0, 1],
    );
    for (let i = 3; i < data.colors.length; i += 4) expect(data.colors[i]).toBe(0);
    expect(data.entries[0].indexStart).toBe(0);
    expect(data.entries[1].indexStart).toBe(data.entries[0].indexCount);
    expect(data.entries[0].vertexStart + data.entries[0].vertexCount).toBe(
      data.entries[1].vertexStart,
    );
  });
});
