import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { WaterLayer } from '../assets/schema';
import type { PoiKind } from '../poi/pois';
import {
  DISPLAY_ICON_KINDS,
  DISPLAY_ICON_SVG,
  DISPLAY_KIND_LABEL,
  buildDisplayLabels,
  classifyDisplayKind,
  displayLabelBox,
  ringArea,
} from './displayLabels';

interface FixturePoi {
  id: string;
  kind: PoiKind;
  titleZh: string;
  east: number;
  north: number;
}

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;

/** 从真实资产读长沙 POI（经纬度不参与展示标签定位，这里用序号换算占位 ENU） */
function changshaPois(): FixturePoi[] {
  const raw = readJson<{ id: string; kind: PoiKind; titleZh: string }[]>(
    '../../public/assets/changsha/pois.json',
  );
  return raw.map((poi, index) => ({
    id: poi.id,
    kind: poi.kind,
    titleZh: poi.titleZh,
    east: -1600 + index * 220,
    north: -1200 + index * 170,
  }));
}

/** 株洲 POI 是运行时派生的：1 地标 + 10 公园 + 2 桥 */
function zhuzhouPois(): FixturePoi[] {
  const pois: FixturePoi[] = [
    { id: 'landmark-shennongcheng', kind: 'landmark', titleZh: '神农城', east: 0, north: 0 },
  ];
  for (let i = 1; i <= 10; i += 1) {
    pois.push({
      id: `park-${i}`,
      kind: 'park',
      titleZh: `程序化公园 P${String(i).padStart(2, '0')}`,
      east: -1500 + i * 280,
      north: 1200 - i * 210,
    });
  }
  pois.push(
    { id: 'bridge-株洲大桥', kind: 'bridge', titleZh: '株洲大桥', east: 420, north: -180 },
    { id: 'bridge-天元大桥', kind: 'bridge', titleZh: '天元大桥', east: -260, north: 640 },
  );
  return pois;
}

const water: Pick<WaterLayer, 'areas' | 'lines'> = {
  areas: [
    { name: '神农湖', type: 'lake', ring: [-1800, 400, -1500, 400, -1500, 0, -1800, 0] },
    { name: null, type: 'pond', ring: [-100, 100, -80, 100, -80, 80] },
    { name: '玉兰花溪', type: 'stream', ring: [600, 600, 900, 600, 900, 500, 600, 500] },
  ],
  lines: [
    { name: '湘江', type: 'river', path: [-2000, 700, -1700, 500, -1400, 300] },
    { name: '龙王港', type: 'river', path: [1200, -800, 1300, -700] },
  ],
};

describe('图标分类', () => {
  it('五类图标都有内联 SVG 与中文名', () => {
    expect(DISPLAY_ICON_KINDS).toHaveLength(5);
    for (const kind of DISPLAY_ICON_KINDS) {
      expect(DISPLAY_ICON_SVG[kind]).toContain('<svg');
      expect(DISPLAY_KIND_LABEL[kind].length).toBeGreaterThan(0);
    }
  });

  it('广场 / 水系按名称识别，其余沿用 POI 类型', () => {
    expect(classifyDisplayKind('park', '五一广场')).toBe('plaza');
    expect(classifyDisplayKind('park', '橘子洲风景名胜区')).toBe('water');
    expect(classifyDisplayKind('park', '湘江风光带')).toBe('water');
    expect(classifyDisplayKind('park', '桃子湖')).toBe('water');
    expect(classifyDisplayKind('landmark', '湘江中路')).toBe('landmark');
    expect(classifyDisplayKind('landmark', '橘子洲头主题邮局')).toBe('landmark');
    expect(classifyDisplayKind('bridge', '橘子洲大桥')).toBe('bridge');
  });

  it('鞋带公式算水面面积', () => {
    expect(ringArea([0, 0, 300, 0, 300, 200, 0, 200])).toBeCloseTo(60_000, 6);
  });
});

describe('展示标签清单', () => {
  it('株洲：13 个 POI + 1 个水系 = 14 个，不出现路名', () => {
    const labels = buildDisplayLabels(zhuzhouPois(), water);
    expect(labels).toHaveLength(14);
    expect(new Set(labels.map((label) => label.name)).size).toBe(labels.length);
    expect(labels.filter((label) => label.kind === 'bridge')).toHaveLength(2);
    expect(labels.some((label) => label.kind === 'water')).toBe(true);
    expect(labels.some((label) => label.name.includes('路'))).toBe(false);
  });

  it('长沙：路名条目略过，水系补齐到 14，广场 / 水系图标都出现', () => {
    const labels = buildDisplayLabels(changshaPois(), {
      areas: [
        { name: '湘江', type: 'river', ring: [-900, -900, 900, -900, 900, 900, -900, 900] },
        { name: '桃子湖', type: 'lake', ring: [200, 200, 400, 200, 400, 400, 200, 400] },
        { name: '咸嘉湖', type: 'lake', ring: [-2600, 200, -2400, 200, -2400, 400, -2600, 400] },
      ],
      lines: [],
    });
    expect(labels).toHaveLength(14);
    expect(labels.map((label) => label.kind)).toContain('plaza');
    expect(labels.map((label) => label.kind)).toContain('water');
    expect(labels.filter((label) => label.kind === 'plaza')).toHaveLength(2);
    // 路名条目不进入展示标签；框外的咸嘉湖不标注
    expect(labels.some((label) => label.name === '湘江中路')).toBe(false);
    expect(labels.some((label) => label.name === '咸嘉湖')).toBe(false);
  });

  it('上限 14：超出时截断，水系不重复标注', () => {
    const pois = Array.from({ length: 16 }, (_, index) => ({
      id: `poi-${index}`,
      kind: 'park' as PoiKind,
      titleZh: `测试公园 ${index}`,
      east: index * 100,
      north: 0,
    }));
    const labels = buildDisplayLabels(pois, water);
    expect(labels).toHaveLength(14);
    // 湘江与「湘江风光带」属于包含关系，不应重复
    const names = labels.map((label) => label.name);
    expect(names.filter((name) => name.includes('湘江')).length).toBeLessThanOrEqual(1);
  });

  it('胶囊尺寸按名称长度估算，图标占位更宽', () => {
    const short = displayLabelBox('神农城');
    const long = displayLabelBox('橘子洲风景名胜区');
    expect(long.width).toBeGreaterThan(short.width);
    expect(short.offsetY).toBeGreaterThan(short.height);
  });
});
