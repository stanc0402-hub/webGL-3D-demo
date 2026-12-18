import { describe, expect, it } from 'vitest';
import {
  ARCHETYPE_RULES,
  MATERIAL_ASSIGN,
  assignBuildingMaterials,
  buildingTint,
  classifyBuilding,
  facadeTypeFor,
  roofTypeFor,
  shapeHash,
  styleIndexFor,
  type BuildingShape,
} from './buildingStyles';
import { BUILDING_STYLES, FACADE_TYPE_IDS, FACADE_TYPES, ROOF_TYPE_IDS, ROOF_TYPES } from './palette';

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

describe('建筑材质分配（立面 + 屋顶）', () => {
  const withMaterial = (
    width: number,
    depth: number,
    height: number,
    x = 0,
    z = 0,
    materialId = 3,
  ) => ({ ...shape(width, depth, height, x, z), materialId });

  it('地标与 ≥60m 高楼恒为玻璃幕墙', () => {
    for (let i = 0; i < 80; i += 1) {
      const tall = withMaterial(24, 24, 60 + (i % 90), i * 37.3 - 900, i * -21.7 + 400);
      expect(facadeTypeFor(tall)).toBe('glass');
      expect(facadeTypeFor(tall, true)).toBe('glass');
    }
    expect(facadeTypeFor(withMaterial(18, 18, 12), true)).toBe('glass');
  });

  it('厂房恒为石材涂料，不会误判玻璃', () => {
    for (let i = 0; i < 40; i += 1) {
      expect(facadeTypeFor(withMaterial(70, 45, 9, i * 11.3, i * -7.9))).toBe('stone');
    }
  });

  it('住宅低层（老城）以砖混为主，商业核心低层不会大面积砖混', () => {
    let oldBrick = 0;
    let oldTotal = 0;
    let coreBrick = 0;
    let coreTotal = 0;
    for (let i = 0; i < 400; i += 1) {
      const old = withMaterial(16, 12, 9 + (i % 12), 900 + i * 3.7, -700 - i * 2.3, 1);
      const core = withMaterial(16, 12, 9 + (i % 12), (i % 30) * 12 - 180, ((i * 7) % 30) * 12 - 180, 0);
      const oldType = facadeTypeFor(old);
      const coreType = facadeTypeFor(core);
      expect(['brick', 'stone']).toContain(oldType);
      expect(['brick', 'stone']).toContain(coreType);
      if (oldType === 'brick') oldBrick += 1;
      oldTotal += 1;
      if (coreType === 'brick') coreBrick += 1;
      coreTotal += 1;
    }
    const oldRatio = oldBrick / oldTotal;
    const coreRatio = coreBrick / coreTotal;
    expect(oldRatio).toBeGreaterThan(MATERIAL_ASSIGN.brickChanceResidential * 0.8);
    expect(oldRatio).toBeLessThan(MATERIAL_ASSIGN.brickChanceResidential * 1.2);
    // 商业核心低层：仍有一点老城肌理，但明显少于住宅低层
    expect(coreRatio).toBeLessThan(MATERIAL_ASSIGN.brickChanceCore + 0.08);
  });

  it('42–60m 塔楼在高楼簇里以玻璃为主', () => {
    let glass = 0;
    const total = 300;
    for (let i = 0; i < total; i += 1) {
      // 分布在城市中心 900m 内，模拟 CBD 高楼簇
      const type = facadeTypeFor(withMaterial(20, 20, 42 + (i % 18), (i % 25) * 28 - 350, ((i * 3) % 25) * 28 - 350));
      if (type === 'glass') glass += 1;
      expect(['glass', 'stone']).toContain(type);
    }
    expect(glass / total).toBeGreaterThan(0.7);
  });

  it('同一栋楼每次分配结果一致（确定性）', () => {
    const samples = [
      withMaterial(20, 20, 96, 120, -340, 0),
      withMaterial(48, 16, 24, -820, 640, 1),
      withMaterial(16, 12, 9, 1100, -800, 1),
      withMaterial(70, 45, 9, 300, 300, 2),
    ];
    for (const sample of samples) {
      const first = assignBuildingMaterials(sample);
      const second = assignBuildingMaterials({ ...sample });
      expect(second).toEqual(first);
      expect(first.facadeIndex).toBe(FACADE_TYPE_IDS.indexOf(first.facade));
      expect(first.roofIndex).toBe(ROOF_TYPE_IDS.indexOf(first.roof));
    }
  });

  it('屋顶至少两类材质，绿化只落在低层 / 中层', () => {
    const roofs = new Set<string>();
    let green = 0;
    let total = 0;
    for (let i = 0; i < 400; i += 1) {
      const height = 8 + (i % 70);
      const item = withMaterial(20, 16, height, (i % 40) * 40 - 800, ((i * 5) % 40) * 40 - 800, i % 4);
      const assignment = assignBuildingMaterials(item);
      roofs.add(assignment.roof);
      if (assignment.roof === 'green') {
        green += 1;
        expect(height).toBeLessThanOrEqual(MATERIAL_ASSIGN.greenRoofMaxHeightM);
      }
      total += 1;
    }
    expect(roofs.size).toBeGreaterThanOrEqual(2);
    expect(roofs.has('concrete')).toBe(true);
    expect(green / total).toBeLessThan(0.3);
  });

  it('玻璃塔楼偏金属屋面，且三类屋顶编号都在材质表内', () => {
    const metalOrConcrete = new Set<string>();
    for (let i = 0; i < 60; i += 1) {
      const item = withMaterial(24, 24, 120, i * 13, i * -19);
      const facade = facadeTypeFor(item);
      expect(facade).toBe('glass');
      const roof = roofTypeFor(item, facade);
      expect(['metal', 'concrete']).toContain(roof);
      metalOrConcrete.add(roof);
      expect(ROOF_TYPE_IDS).toContain(roof);
    }
    expect(metalOrConcrete.size).toBe(2);
  });

  it('材质表参数符合三类立面的观感约定', () => {
    expect(FACADE_TYPES).toHaveLength(3);
    const glass = FACADE_TYPES[FACADE_TYPE_IDS.indexOf('glass')];
    const stone = FACADE_TYPES[FACADE_TYPE_IDS.indexOf('stone')];
    const brick = FACADE_TYPES[FACADE_TYPE_IDS.indexOf('brick')];
    // 玻璃竖梃更密（周期更短）、窗洞更高、更光滑；砖混窗洞最小、最粗糙
    expect(glass.windowWidth + glass.pierWidth).toBeLessThan(stone.windowWidth + stone.pierWidth);
    expect(glass.windowWidth + glass.pierWidth).toBeLessThan(brick.windowWidth + brick.pierWidth);
    expect(glass.windowHeightRatio).toBeGreaterThan(stone.windowHeightRatio);
    expect(glass.roughness).toBeLessThan(stone.roughness);
    expect(brick.roughness).toBeGreaterThan(stone.roughness);
    expect(glass.fresnel).toBeGreaterThan(stone.fresnel);
    // 砖混墙面明显偏暖（红通道 > 蓝通道）
    expect(brick.wallTint[0]).toBeGreaterThan(brick.wallTint[2]);
    expect(ROOF_TYPES.length).toBeGreaterThanOrEqual(2);
  });
});
