import { describe, expect, it } from 'vitest';
import type { BuildingRecord, RoadFeature } from '../assets/schema';
import { WATER_LEVEL_M } from './palette';
import {
  bridgeCenterline,
  buildLandmarkDefinitions,
  buildLandmarkGeometry,
  landmarkAlpha,
  landmarkAlphaForMode,
  landmarkDistance,
  landmarkFocusTargetY,
  landmarkIdAtVertex,
  resolveLandmarkForLabel,
  type LandmarkDefinition,
} from './landmarks';

const HEIGHT = 50;

function road(name: string, path: number[]): RoadFeature {
  return { name, class: 'primary', path };
}

function building(x: number, z: number, height = 20): BuildingRecord {
  return { x, z, width: 20, depth: 20, height, rotation: 0, materialId: 0, flags: 3 };
}

const zhuzhouRoads = [
  road('株洲大桥', [1452.8, 2000, 562.5, 1404.4]),
  road('株洲大桥', [569.1, 1393.8, 1474.7, 2000]),
  road('天元大桥', [955.2, 491.5, 1971.6, 476.2]),
  road('天元大桥', [1964.4, 490.9, 954.9, 503.8]),
];

describe('地标定义派生', () => {
  it('上下行双折线合并成桥轴中心线，端点取平均', () => {
    const line = bridgeCenterline(zhuzhouRoads, '株洲大桥');
    expect(line).not.toBeNull();
    expect(line!.start.east).toBeCloseTo((562.5 + 569.1) / 2, 3);
    expect(line!.start.north).toBeCloseTo((1404.4 + 1393.8) / 2, 3);
    expect(line!.end.east).toBeCloseTo((1452.8 + 1474.7) / 2, 3);
  });

  it('株洲得到神农塔 + 两座桥，塔高 293m，桥面高于水面', () => {
    const definitions = buildLandmarkDefinitions({
      cityId: 'zhuzhou',
      roads: zhuzhouRoads,
      buildings: [building(182.7, 152, 117)],
      poiFile: null,
      frame: { toEnu: () => ({ east: 0, north: 0, up: 0 }) },
      heightAt: () => HEIGHT,
      landmarkBuildingId: 0,
    });
    expect(definitions.map((item) => item.id)).toEqual([
      'zz-shennong-tower',
      'zz-zhuzhou-bridge',
      'zz-tianyuan-bridge',
    ]);
    expect(definitions[0].height).toBe(293);
    expect(definitions[0].placeholderBuildingId).toBe(0);
    for (const item of definitions.filter((definition) => definition.kind === 'bridge')) {
      expect(item.deckTopY!).toBeGreaterThan(WATER_LEVEL_M + 10);
      expect(item.segment).toBeDefined();
    }
  });

  it('长沙从 POI 文件选杜甫江阁，并把它最近的体块标为占位', () => {
    const definitions = buildLandmarkDefinitions({
      cityId: 'changsha',
      roads: [road('橘子洲大桥', [-1489.1, 376.8, -860, 350.4, -185, 321.5])],
      buildings: [building(-286.5, 831.5, 12), building(-286.5, 700, 24)],
      poiFile: [
        {
          id: 'cs-dufu-pavilion',
          kind: 'landmark',
          titleZh: '杜甫江阁',
          lon: 112.963047,
          lat: 28.188447,
        },
      ],
      frame: { toEnu: () => ({ east: -286.5, north: -838.9, up: 0 }) },
      heightAt: () => HEIGHT,
      landmarkBuildingId: null,
    });
    const pavilion = definitions.find((item) => item.id === 'cs-dufu-pavilion');
    expect(pavilion?.height).toBe(32);
    expect(pavilion?.placeholderBuildingId).toBe(0);
    expect(definitions.some((item) => item.id === 'cs-juzizhou-bridge')).toBe(true);
  });
});

describe('地标 LOD 与几何预算', () => {
  const definition: LandmarkDefinition = {
    id: 'bridge',
    kind: 'bridge',
    titleZh: '测试桥',
    east: 0,
    north: 0,
    yaw: 0,
    length: 400,
    width: 20,
    deckTopY: WATER_LEVEL_M + 14,
    variant: 'girder',
    segment: { eastA: -200, northA: 0, eastB: 200, northB: 0 },
  };

  it('长桥按到桥轴线的距离判定，不在端点外插值', () => {
    expect(landmarkDistance(definition, 0, 100)).toBeCloseTo(100, 6);
    expect(landmarkDistance(definition, 300, 0)).toBeCloseTo(100, 6);
    expect(landmarkDistance(definition, 0, 0)).toBeCloseTo(0, 6);
  });

  it('alpha 与建筑 LOD 同口径：近档 1、远档 0、64 档量化', () => {
    expect(landmarkAlpha(300)).toBe(1);
    expect(landmarkAlpha(700)).toBe(0);
    const mid = landmarkAlpha(485);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(mid).toBeCloseTo(Math.round(mid * 64) / 64, 8);
    expect(landmarkAlpha(700, 500, false)).toBe(1);
  });

  it('展示模式全景常驻不透明，标准模式仍按近档曲线淡出', () => {
    // 全景 12km：展示模式必须可见（不透明），标准模式保持 0
    expect(landmarkAlphaForMode(12000, 2400, true, true)).toBe(1);
    expect(landmarkAlphaForMode(12000, 2400, true, false)).toBe(0);
    // 近距离与过渡带：两种模式都不低于建筑 LOD 的原始 alpha
    expect(landmarkAlphaForMode(300, 500, true, true)).toBe(1);
    const mid = landmarkAlphaForMode(485, 500, true, true);
    expect(mid).toBe(1);
    expect(landmarkAlphaForMode(485, 500, true, false)).toBe(landmarkAlpha(485, 500));
  });

  it('两城精模三角形数均低于 30k，塔顶高程 = 地面 + 293m', () => {
    const zhuzhou = buildLandmarkDefinitions({
      cityId: 'zhuzhou',
      roads: zhuzhouRoads,
      buildings: [building(182.7, 152, 117)],
      poiFile: null,
      frame: { toEnu: () => ({ east: 0, north: 0, up: 0 }) },
      heightAt: () => HEIGHT,
      landmarkBuildingId: 0,
    });
    const changsha = buildLandmarkDefinitions({
      cityId: 'changsha',
      roads: [road('橘子洲大桥', [-1489.1, 376.8, -860, 350.4, -185, 321.5])],
      buildings: [building(-286.5, 831.5, 12)],
      poiFile: [
        {
          id: 'cs-dufu-pavilion',
          kind: 'landmark',
          titleZh: '杜甫江阁',
          lon: 112.963047,
          lat: 28.188447,
        },
      ],
      frame: { toEnu: () => ({ east: -286.5, north: -838.9, up: 0 }) },
      heightAt: () => HEIGHT,
      landmarkBuildingId: null,
    });

    for (const definitions of [zhuzhou, changsha]) {
      const built = buildLandmarkGeometry(definitions, () => HEIGHT);
      expect(built.triangles).toBeGreaterThan(1000);
      expect(built.triangles).toBeLessThan(30000);
      const range = built.ranges.find((item) => item.id.includes('shennong') || item.id.includes('pavilion'));
      expect(range).toBeDefined();
      const positions = built.geometry.getAttribute('position');
      let maxY = -Infinity;
      for (let i = range!.start; i < range!.start + range!.count; i += 1) {
        maxY = Math.max(maxY, positions.getY(i));
      }
      const expected = HEIGHT + (range!.id.includes('shennong') ? 293 : 32);
      expect(maxY).toBeCloseTo(expected, 1);
    }
  });
});

describe('地标面拾取与聚焦参数', () => {
  it('合并几何记录每段索引区间，faceIndex 换回顶点后能反查地标', () => {
    const definitions = buildLandmarkDefinitions({
      cityId: 'zhuzhou',
      roads: zhuzhouRoads,
      buildings: [building(182.7, 152, 117)],
      poiFile: null,
      frame: { toEnu: () => ({ east: 0, north: 0, up: 0 }) },
      heightAt: () => HEIGHT,
      landmarkBuildingId: 0,
    });
    const built = buildLandmarkGeometry(definitions, () => HEIGHT);
    const index = built.geometry.getIndex()!;
    expect(index).not.toBeNull();

    expect(built.ranges.length).toBe(3);
    for (const range of built.ranges) {
      expect(range.indexCount).toBeGreaterThan(0);
      expect(range.count).toBeGreaterThanOrEqual(range.indexCount / 3);
      // 区间首尾顶点都能反查到自己
      expect(landmarkIdAtVertex(built.ranges, range.start)).toBe(range.id);
      expect(landmarkIdAtVertex(built.ranges, range.start + range.count - 1)).toBe(range.id);
      // 索引区间里的顶点必须落在该地标的顶点区间内
      const firstVertex = index.getX(range.indexStart);
      expect(firstVertex).toBeGreaterThanOrEqual(range.start);
      expect(firstVertex).toBeLessThan(range.start + range.count);
    }

    expect(landmarkIdAtVertex(built.ranges, -1)).toBeNull();
    expect(landmarkIdAtVertex(built.ranges, Number.NaN)).toBeNull();
    expect(landmarkIdAtVertex(built.ranges, built.vertices)).toBeNull();
  });

  it('展示标签按名称 / 别名匹配到地标，不误匹配旁边的其它 POI', () => {
    const definitions = buildLandmarkDefinitions({
      cityId: 'zhuzhou',
      roads: zhuzhouRoads,
      buildings: [building(182.7, 152, 117)],
      poiFile: null,
      frame: { toEnu: () => ({ east: 0, north: 0, up: 0 }) },
      heightAt: () => HEIGHT,
      landmarkBuildingId: 0,
    });

    // 名称精确匹配
    expect(resolveLandmarkForLabel(definitions, { name: '株洲大桥' })?.id).toBe(
      'zz-zhuzhou-bridge',
    );
    expect(resolveLandmarkForLabel(definitions, { name: '天元大桥' })?.id).toBe(
      'zz-tianyuan-bridge',
    );
    // 「神农城」标签与神农塔名称不同，走别名
    expect(resolveLandmarkForLabel(definitions, { name: '神农城' })?.id).toBe(
      'zz-shennong-tower',
    );
    // 普通 POI 标签不可点击（即使位置就在地标旁边）
    expect(resolveLandmarkForLabel(definitions, { name: '某公园' })).toBeNull();
    expect(resolveLandmarkForLabel(definitions, { name: '神农湖' })).toBeNull();
  });

  it('聚焦目标高度：塔 55%、楼阁半高、桥面 +10m', () => {
    const definition: LandmarkDefinition = {
      id: 'tower',
      kind: 'tower',
      titleZh: '测试塔',
      east: 0,
      north: 0,
      yaw: 0,
      height: 293,
    };
    expect(landmarkFocusTargetY(definition, 50)).toBeCloseTo(50 + 293 * 0.55, 6);

    const pavilion: LandmarkDefinition = {
      ...definition,
      kind: 'pavilion',
      height: 32,
    };
    expect(landmarkFocusTargetY(pavilion, 20)).toBeCloseTo(36, 6);

    const bridge: LandmarkDefinition = {
      id: 'bridge',
      kind: 'bridge',
      titleZh: '测试桥',
      east: 0,
      north: 0,
      yaw: 0,
      deckTopY: 80,
    };
    expect(landmarkFocusTargetY(bridge, 10)).toBeCloseTo(90, 6);
  });
});
