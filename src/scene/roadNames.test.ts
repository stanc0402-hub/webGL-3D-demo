import { describe, expect, it } from 'vitest';
import { packAtlasSlots, type AtlasSlot } from './roadNames';
import {
  ROAD_NAME_LIFT_M,
  ROAD_NAME_SCREEN_CAP,
  ROAD_NAME_TOTAL_CAP,
  buildRoadNameGeometry,
  rankRoadNames,
  roadDirectionAngle,
  roadNameAlpha,
  samplePathMidpoint,
  selectRoadNameLabels,
  type AtlasItem,
  type ProjectedRoadName,
  type RoadNameLabel,
} from './roadNames';
import type { RoadFeature } from '../assets/schema';

function road(name: string, cls: string, path: number[]): RoadFeature {
  return { name, class: cls, path };
}

function label(id: string, weight: number, east: number, north = 0): RoadNameLabel {
  return {
    id,
    name: id,
    roadClass: weight >= 5 ? 'primary' : 'residential',
    weight,
    east,
    north,
    angle: 0,
    length: 100,
  };
}

describe('道路方向角', () => {
  it('东西向角度为 0，反向也翻回 0（文字不倒置）', () => {
    expect(roadDirectionAngle([0, 0, 100, 0])).toBeCloseTo(0, 12);
    expect(roadDirectionAngle([100, 0, 0, 0])).toBeCloseTo(0, 12);
  });

  it('南北向为 ±π/2', () => {
    expect(roadDirectionAngle([0, 0, 0, 100])).toBeCloseTo(-Math.PI / 2, 12);
    expect(roadDirectionAngle([0, 100, 0, 0])).toBeCloseTo(Math.PI / 2, 12);
  });

  it('斜向道路为 -π/4，且角度始终落在 [-π/2, π/2]', () => {
    expect(roadDirectionAngle([0, 0, 100, 100])).toBeCloseTo(-Math.PI / 4, 12);
    for (const path of [
      [0, 0, 100, 30],
      [0, 0, -100, 40],
      [0, 0, 20, -80],
    ]) {
      const angle = roadDirectionAngle(path);
      expect(angle).toBeGreaterThanOrEqual(-Math.PI / 2);
      expect(angle).toBeLessThanOrEqual(Math.PI / 2);
    }
  });

  it('折线按长度取中点，而不是顶点中点', () => {
    const midpoint = samplePathMidpoint([0, 0, 50, 0, 50, 100]);
    expect(midpoint?.east).toBeCloseTo(50, 9);
    expect(midpoint?.north).toBeCloseTo(25, 9);
    expect(midpoint?.dn).toBeCloseTo(100, 9);
  });
});

describe('路名总量与优先级', () => {
  it('同名道路去重，取最长的一条', () => {
    const labels = selectRoadNameLabels([
      road('海天路', 'primary', [0, 0, 10, 0]),
      road('海天路', 'primary', [0, 0, 1000, 0]),
      road('天台路', 'secondary', [0, 100, 100, 100]),
    ]);
    expect(labels.filter((item) => item.name === '海天路')).toHaveLength(1);
    expect(labels.find((item) => item.name === '海天路')?.east).toBeCloseTo(500, 6);
    expect(labels).toHaveLength(2);
  });

  it('总量上限 200，按等级权重截断，低等级先丢', () => {
    const roads: RoadFeature[] = [];
    for (let i = 0; i < 180; i += 1) {
      roads.push(road(`支路${i}`, 'residential', [i, 0, i + 10, 0]));
    }
    for (let i = 0; i < 40; i += 1) {
      roads.push(road(`主路${i}`, 'primary', [i, 100, i + 10, 100]));
    }
    const labels = selectRoadNameLabels(roads);
    expect(labels).toHaveLength(ROAD_NAME_TOTAL_CAP);
    const primary = labels.filter((item) => item.weight === 5);
    expect(primary).toHaveLength(40);
    // 200 条全部是主干路 + 前 160 条支路，剩下 20 条支路被截断
    expect(labels.filter((item) => item.weight === 0)).toHaveLength(160);
  });

  it('excludeNames 跳过与 POI 重名的道路', () => {
    const labels = selectRoadNameLabels(
      [road('株洲大桥', 'primary', [0, 0, 100, 0]), road('海天路', 'primary', [0, 0, 100, 0])],
      { excludeNames: ['株洲大桥'] },
    );
    expect(labels.map((item) => item.name)).toEqual(['海天路']);
  });
});

describe('单屏截断与重叠剔除', () => {
  const viewport = { width: 1600, height: 900, cameraEast: 0, cameraNorth: 0 };

  function projected(entries: { id: string; x: number; y: number }[]): Map<string, ProjectedRoadName> {
    const map = new Map<string, ProjectedRoadName>();
    for (const entry of entries) {
      map.set(entry.id, { x: entry.x, y: entry.y, visible: true, width: 40, height: 12 });
    }
    return map;
  }

  it('最多 60 条，等级高的优先', () => {
    const labels = Array.from({ length: 100 }, (_, index) =>
      label(`r${index}`, index < 10 ? 5 : 3, index * 6),
    );
    // 网格排布，保证 40×12 的屏幕框互不重叠
    const points = projected(
      labels.map((item, index) => ({
        id: item.id,
        x: 80 + (index % 25) * 60,
        y: 100 + Math.floor(index / 25) * 60,
      })),
    );
    const ranked = rankRoadNames(labels, points, viewport);
    expect(ranked).toHaveLength(ROAD_NAME_SCREEN_CAP);
    expect(ranked.slice(0, 10).every((item) => item.weight === 5)).toBe(true);
  });

  it('重叠时丢低优先级，保留高等级', () => {
    const high = label('high', 5, 0);
    const low = label('low', 3, 1);
    const map = projected([
      { id: 'high', x: 400, y: 300 },
      { id: 'low', x: 402, y: 301 },
    ]);
    const ranked = rankRoadNames([low, high], map, viewport);
    expect(ranked.map((item) => item.id)).toEqual(['high']);
  });

  it('屏幕外的标签不参与排序', () => {
    const near = label('near', 5, 0);
    const outside = label('outside', 5, 5000);
    const map = projected([
      { id: 'near', x: 400, y: 300 },
      { id: 'outside', x: 5000, y: 300 },
    ]);
    expect(rankRoadNames([near, outside], map, viewport).map((item) => item.id)).toEqual(['near']);
  });

  it('缩放淡入淡出：0.6 以下全隐，0.85 以上全显', () => {
    expect(roadNameAlpha(0.4)).toBe(0);
    expect(roadNameAlpha(0.6)).toBe(0);
    expect(roadNameAlpha(0.725)).toBeCloseTo(0.5, 6);
    expect(roadNameAlpha(0.85)).toBe(1);
    expect(roadNameAlpha(1.4)).toBe(1);
  });
});

describe('图集 UV 分配', () => {
  const items: AtlasItem[] = [
    { id: 'b', width: 200, height: 60 },
    { id: 'a', width: 100, height: 60 },
    { id: 'c', width: 300, height: 60 },
  ];

  it('同样输入永远得到同样 UV（确定性）', () => {
    expect(packAtlasSlots(items, 512, 512, 4)).toEqual(packAtlasSlots(items, 512, 512, 4));
  });

  it('槽位互不重叠且落在图集内', () => {
    const layout = packAtlasSlots(items, 512, 512, 4);
    for (const slot of layout.slots) {
      expect(slot.x).toBeGreaterThanOrEqual(0);
      expect(slot.y).toBeGreaterThanOrEqual(0);
      expect(slot.x + slot.width).toBeLessThanOrEqual(512);
      expect(slot.y + slot.height).toBeLessThanOrEqual(512);
      expect(slot.u0).toBeGreaterThanOrEqual(0);
      expect(slot.u1).toBeLessThanOrEqual(1);
      expect(slot.v0).toBeGreaterThan(slot.v1);
    }
    for (let i = 0; i < layout.slots.length; i += 1) {
      for (let j = i + 1; j < layout.slots.length; j += 1) {
        const a = layout.slots[i];
        const b = layout.slots[j];
        const overlap =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlap).toBe(false);
      }
    }
  });

  it('UV 与像素坐标一一对应', () => {
    const layout = packAtlasSlots([{ id: 'a', width: 100, height: 50 }], 512, 512, 4);
    const slot = layout.slots[0];
    expect(slot.u0).toBeCloseTo(slot.x / 512, 12);
    expect(slot.u1).toBeCloseTo((slot.x + slot.width) / 512, 12);
    expect(slot.v0).toBeCloseTo(1 - slot.y / 512, 12);
    // flipY：图片底部 v 更小
    expect(slot.v1).toBeCloseTo(1 - (slot.y + slot.height) / 512, 12);
  });

  it('放不下时抛错，而不是静默截断', () => {
    expect(() => packAtlasSlots([{ id: 'huge', width: 600, height: 60 }], 512, 512)).toThrow();
  });
});

describe('贴地几何', () => {
  const slots = new Map<string, AtlasSlot>([
    [
      'a',
      {
        id: 'a',
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        u0: 0,
        v0: 1,
        u1: 0.2,
        v1: 0.9,
      },
    ],
  ]);

  const labels: RoadNameLabel[] = [
    {
      id: 'a',
      name: '海天路',
      roadClass: 'primary',
      weight: 5,
      east: 10,
      north: 20,
      angle: 0,
      length: 100,
    },
  ];

  it('每个顶点都落在地形上方固定距离，不悬浮也不裁断', () => {
    const heightAt = (x: number, z: number): number => 55 + x * 0.01 + z * 0.02;
    const built = buildRoadNameGeometry(labels, slots, heightAt, { segments: 4 });
    const position = built.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      expect(y - heightAt(x, z)).toBeCloseTo(ROAD_NAME_LIFT_M, 5);
    }
    // 4 段 → 5×2 = 10 个顶点、8 个三角形
    expect(position.count).toBe(10);
    expect(built.triangleCount).toBe(8);
    expect(built.vertexCount).toBe(10);
  });

  it('文字沿道路方向铺开，横向宽度由图集长宽比决定', () => {
    const built = buildRoadNameGeometry(labels, slots, () => 0, {
      segments: 2,
      height: 4,
      lift: 1,
    });
    const position = built.geometry.getAttribute('position');
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < position.count; i += 1) {
      minX = Math.min(minX, position.getX(i));
      maxX = Math.max(maxX, position.getX(i));
      minZ = Math.min(minZ, position.getZ(i));
      maxZ = Math.max(maxZ, position.getZ(i));
    }
    // aspect = 2 → 世界宽度 8m；横向 4m
    expect(maxX - minX).toBeCloseTo(8, 6);
    expect(maxZ - minZ).toBeCloseTo(4, 6);
    // 中点对齐 (east, -north)
    expect((minX + maxX) / 2).toBeCloseTo(10, 6);
    expect((minZ + maxZ) / 2).toBeCloseTo(-20, 6);
  });

  it('alpha 初始为 0，顶点范围覆盖每条路名', () => {
    const built = buildRoadNameGeometry(labels, slots, () => 0);
    const color = built.geometry.getAttribute('color');
    expect(color.itemSize).toBe(4);
    for (let i = 0; i < color.count; i += 1) expect(color.getW(i)).toBe(0);
    expect(built.ranges.get('a')).toEqual({ vertexStart: 0, vertexCount: 10 });
  });
});
