import { describe, expect, it } from 'vitest';
import {
  LABEL_BUCKET,
  LABEL_CAP,
  LABEL_LAYER_KINDS,
  buildLabelSpecs,
  labelBox,
  labelOpacity,
  layerForPixelsPerMeter,
  rankLabels,
  rectsOverlap,
  type LabelSpec,
} from './labels';

function spec(
  id: string,
  kind: LabelSpec['kind'],
  east: number,
  north: number,
  rank = 0,
): LabelSpec {
  return {
    id,
    kind,
    name: id,
    east,
    north,
    bucket: LABEL_BUCKET[kind],
    rank,
  };
}

describe('标签分层（屏幕像素/米）', () => {
  it('远层只出地标，中层加公园，近层才出道路与片区', () => {
    expect(layerForPixelsPerMeter(0.1)).toBe('far');
    expect(layerForPixelsPerMeter(0.5)).toBe('mid');
    expect(layerForPixelsPerMeter(1.4)).toBe('near');
    expect(LABEL_LAYER_KINDS.far).toEqual(['landmark']);
    expect(LABEL_LAYER_KINDS.mid).toEqual(['landmark', 'park', 'bridge']);
    expect(LABEL_LAYER_KINDS.near).toContain('bridge');
    expect(LABEL_LAYER_KINDS.near).toContain('road');
    expect(LABEL_LAYER_KINDS.near).toContain('district');
  });

  it('非有限 ppm 视为远层', () => {
    expect(layerForPixelsPerMeter(Number.NaN)).toBe('far');
  });

  it('不在当前层的类型目标 opacity 为 0，用于淡出', () => {
    expect(labelOpacity('landmark', 'far')).toBe(1);
    expect(labelOpacity('park', 'far')).toBe(0);
    expect(labelOpacity('park', 'mid')).toBe(1);
    expect(labelOpacity('road', 'mid')).toBe(0);
    expect(labelOpacity('road', 'near')).toBe(1);
  });
});

describe('权重分桶 × 距离排序', () => {
  const specs: LabelSpec[] = [
    spec('landmark', 'landmark', 0, 0),
    spec('park-near', 'park', 200, 0),
    spec('park-far', 'park', 1800, 0),
    spec('district', 'district', 100, 0),
    spec('road-primary', 'road', 900, 0, 5),
    spec('road-tertiary', 'road', 100, 0, 3),
  ];

  it('远层只有地标', () => {
    const result = rankLabels(specs, 'far', 0, 0);
    expect(result.map((item) => item.id)).toEqual(['landmark']);
  });

  it('中层是地标 + 公园，且公园按距离近的先排', () => {
    const result = rankLabels(specs, 'mid', 0, 0);
    expect(result.map((item) => item.id)).toEqual(['landmark', 'park-near', 'park-far']);
  });

  it('近层包含全部类型，桶优先级 地标 > 公园 > 片区 > 道路', () => {
    const result = rankLabels(specs, 'near', 0, 0);
    expect(result.map((item) => item.id)).toEqual([
      'landmark',
      'park-near',
      'park-far',
      'district',
      'road-primary',
      'road-tertiary',
    ]);
  });

  it('同桶同等级时按距离升序', () => {
    const roads = [
      spec('road-b', 'road', 600, 0, 5),
      spec('road-a', 'road', 100, 0, 5),
    ];
    const result = rankLabels(roads, 'near', 0, 0);
    expect(result.map((item) => item.id)).toEqual(['road-a', 'road-b']);
  });

  it('超出同屏上限按优先级截断', () => {
    const many: LabelSpec[] = [];
    for (let i = 0; i < 50; i += 1) many.push(spec(`park-${i}`, 'park', i * 10, 0));
    const result = rankLabels(many, 'near', 0, 0, LABEL_CAP.default);
    expect(result.length).toBe(LABEL_CAP.default);
    // 距离最近的公园优先
    expect(result[0].id).toBe('park-0');
    expect(result[result.length - 1].id).toBe(`park-${LABEL_CAP.default - 1}`);
  });

  it('low 档上限 16（道路名移出 DOM 后收紧）', () => {
    const many: LabelSpec[] = [];
    for (let i = 0; i < 40; i += 1) many.push(spec(`park-${i}`, 'park', i * 10, 0));
    expect(rankLabels(many, 'near', 0, 0, LABEL_CAP.low).length).toBe(16);
  });

  it('道路单独限 20 条', () => {
    const many: LabelSpec[] = [spec('landmark', 'landmark', 0, 0)];
    for (let i = 0; i < 30; i += 1) {
      many.push(spec(`road-${i}`, 'road', i * 10, 0, 5));
    }
    const result = rankLabels(many, 'near', 0, 0, LABEL_CAP.default);
    const roads = result.filter((item) => item.kind === 'road');
    expect(roads.length).toBe(LABEL_CAP.road);
  });
});

describe('屏幕 AABB 碰撞剔除', () => {
  it('重叠矩形判为冲突', () => {
    const a = { x: 100, y: 100, width: 80, height: 20 };
    const b = { x: 130, y: 110, width: 80, height: 20 };
    expect(rectsOverlap(a, b)).toBe(true);
  });

  it('分离矩形不冲突', () => {
    const a = { x: 100, y: 100, width: 80, height: 20 };
    const b = { x: 100, y: 200, width: 80, height: 20 };
    expect(rectsOverlap(a, b)).toBe(false);
  });

  it('内边距内仍算冲突（2px）', () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    const b = { x: 11, y: 0, width: 10, height: 10 };
    expect(rectsOverlap(a, b)).toBe(true);
    const c = { x: 13, y: 0, width: 10, height: 10 };
    expect(rectsOverlap(a, c)).toBe(false);
  });

  it('胶囊尺寸随文字长度增长，且带引线偏移', () => {
    const short = labelBox('road', '天台路');
    const long = labelBox('road', '珠江南路延伸段');
    expect(long.width).toBeGreaterThan(short.width);
    expect(short.offsetY).toBeGreaterThan(0);
    expect(short.height).toBeGreaterThan(0);
  });
});

describe('标签数据派生', () => {
  const parks = Array.from({ length: 10 }, (_, i) => ({
    name: `公园 ${i + 1}`,
    type: 'park',
    source: 'procedural',
    ring: [0, 0, 100, 0, 100, 100, 0, 0],
  }));
  const roads = [
    { name: '海天路', class: 'primary', path: [0, 0, 100, 0] },
    { name: '天台路', class: 'secondary', path: [0, 100, 100, 100] },
    { name: '小路', class: 'footway', path: [0, 200, 100, 200] },
    { name: '海天路', class: 'primary', path: [0, 300, 100, 300] },
  ];
  const assets = {
    parks: { version: 1, units: 'm', frame: 'enu', items: parks },
    roads: { version: 1, units: 'm', frame: 'enu', items: roads },
  };

  it('DOM 标签只保留地标 + 10 个公园 + 片区，道路名不再生成', () => {
    const specs = buildLabelSpecs(assets);

    expect(specs.filter((item) => item.kind === 'landmark').length).toBe(1);
    expect(specs.filter((item) => item.kind === 'park').length).toBe(10);
    expect(specs.filter((item) => item.kind === 'district').length).toBeGreaterThanOrEqual(2);
    // 道路名已迁到贴地网格（roadNames.ts）
    expect(specs.filter((item) => item.kind === 'road')).toHaveLength(0);
    expect(specs).toHaveLength(14);
    expect(specs[0].detail?.titleEn).toBe('Shennong City');
  });

  it('传入 POI 时，地标 / 公园 / 桥梁标签带详情且不重复', () => {
    const poiBase = {
      lat: 27.8,
      lon: 113.1,
      elevation: 55,
      illustrationLabel: 'AI 示意插画占位',
      buildingId: null,
      source: '测试来源',
      body: '测试正文',
    };
    const pois = [
      {
        ...poiBase,
        id: 'landmark-shennongcheng',
        kind: 'landmark' as const,
        titleZh: '神农城',
        titleEn: 'Shennong City',
        east: 0,
        north: 0,
      },
      ...parks.map((park, index) => ({
        ...poiBase,
        id: `park-${index + 1}`,
        kind: 'park' as const,
        titleZh: park.name,
        titleEn: `Procedural Park P0${index + 1}`,
        east: 10,
        north: 10,
      })),
      {
        ...poiBase,
        id: 'bridge-株洲大桥',
        kind: 'bridge' as const,
        titleZh: '株洲大桥',
        titleEn: 'Zhuzhou Bridge',
        east: 300,
        north: 200,
      },
    ];

    const specs = buildLabelSpecs(assets, pois);
    expect(specs.filter((item) => item.kind === 'landmark')).toHaveLength(1);
    expect(specs.filter((item) => item.kind === 'park')).toHaveLength(10);
    expect(specs.filter((item) => item.kind === 'bridge')).toHaveLength(1);
    const bridge = specs.find((item) => item.kind === 'bridge');
    expect(bridge?.detail?.titleEn).toBe('Zhuzhou Bridge');
    expect(bridge?.bucket).toBe(LABEL_BUCKET.bridge);
    // 桥梁与公园同桶时桥梁排前面
    const near = rankLabels(specs, 'mid', 0, 0);
    expect(near.findIndex((item) => item.kind === 'bridge')).toBeLessThan(
      near.findIndex((item) => item.kind === 'park'),
    );
  });
});
