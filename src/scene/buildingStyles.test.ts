import { describe, expect, it } from 'vitest';
import {
  ARCHETYPE_RULES,
  buildingTint,
  classifyBuilding,
  shapeHash,
  styleIndexFor,
  type BuildingShape,
} from './buildingStyles';
import { BUILDING_STYLES } from './palette';

const shape = (width: number, depth: number, height: number, x = 0, z = 0): BuildingShape => ({
  x,
  z,
  width,
  depth,
  height,
});

describe('建筑原型判定', () => {
  it('厂房：矮且占地大', () => {
    expect(classifyBuilding(shape(70, 45, 9))).toBe('industrial');
    expect(classifyBuilding(shape(45, 30, ARCHETYPE_RULES.industrialMaxHeight))).toBe('industrial');
  });

  it('塔楼：够高或又细又高', () => {
    expect(classifyBuilding(shape(22, 22, 96))).toBe('tower');
    expect(classifyBuilding(shape(20, 18, 34))).toBe('tower');
    expect(classifyBuilding(shape(20, 18, 26))).not.toBe('tower');
  });

  it('板楼：长宽比大且足够长', () => {
    expect(classifyBuilding(shape(48, 16, 24))).toBe('slab');
    expect(classifyBuilding(shape(24, 20, 24))).toBe('block');
  });

  it('阈值边界不重叠：厂房优先于塔楼的矮宽组合', () => {
    expect(classifyBuilding(shape(60, 12, 12))).toBe('industrial');
  });
});

describe('批次分配', () => {
  it('批次号永远落在 8 个材质之内', () => {
    for (let i = 0; i < 200; i += 1) {
      const index = styleIndexFor(shape(12 + i, 10 + (i % 17), 6 + (i % 90), i * 3, -i * 5));
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(8);
      expect(index).toBeLessThan(BUILDING_STYLES.length);
    }
  });

  it('批次的原型与建筑原型一致（街区归入板楼）', () => {
    const cases = [shape(70, 45, 9), shape(22, 22, 96), shape(48, 16, 24), shape(24, 20, 24)];
    for (const item of cases) {
      const archetype = classifyBuilding(item);
      const expected = archetype === 'block' ? 'slab' : archetype;
      expect(BUILDING_STYLES[styleIndexFor(item)].archetype).toBe(expected);
    }
  });

  it('同一栋楼每次结果一致（确定性）', () => {
    const a = shape(31, 18, 27, 123.4, -56.7);
    expect(styleIndexFor(a)).toBe(styleIndexFor({ ...a }));
    expect(shapeHash(a)).toBe(shapeHash({ ...a }));
  });

  it('原型内的冷暖两档都会被用到', () => {
    const used = new Set<number>();
    for (let i = 0; i < 400; i += 1) {
      used.add(styleIndexFor(shape(48, 16, 24, i * 7.3, -i * 2.1)));
    }
    expect(used.size).toBe(2);
  });
});

describe('逐栋色调微差', () => {
  it('亮度在 0.94–1.04 之间且与哈希一致', () => {
    for (let i = 0; i < 100; i += 1) {
      const [r, g, b] = buildingTint(shape(20 + i, 18, 30, i * 1.7, i * -3.1));
      expect(g).toBeGreaterThanOrEqual(0.94);
      expect(g).toBeLessThanOrEqual(1.04);
      expect(r).toBeGreaterThan(0.85);
      expect(b).toBeGreaterThan(0.85);
    }
  });
});
