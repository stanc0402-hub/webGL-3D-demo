import { describe, expect, it } from 'vitest';
import {
  facadeColumn,
  facadeDistanceFade,
  facadeMoireFade,
  facadePatternWeight,
  facadeRow,
  floorLineMask,
  lowBandMask,
  podiumMask,
  shopWindowMask,
  windowMask,
  windowShade,
} from './facade';
import { FACADE } from './palette';

describe('窗格 UV：世界高度驱动', () => {
  it('楼层坐标随世界高度线性变化，高度翻倍层号也翻倍', () => {
    const row10 = facadeRow(10);
    const row20 = facadeRow(20);
    expect(row10).toBeCloseTo(10 / FACADE.floorHeight, 6);
    expect(row20).toBeCloseTo(row10 * 2, 6);
  });

  it('层号只取决于世界高度，与建筑自身高度无关（矮楼不压扁、高楼不拉伸）', () => {
    const worldY = 12.5;
    expect(facadeRow(worldY)).toBe(facadeRow(worldY));
    // 同一世界高度，无论所在楼是 8m 还是 80m，窗格线都对齐
    expect(facadeRow(worldY, FACADE.floorHeightLandmark)).toBeCloseTo(
      worldY / FACADE.floorHeightLandmark,
      6,
    );
  });

  it('横向列坐标按「窗宽 + 窗间墙」周期循环', () => {
    const period = FACADE.windowWidth + FACADE.pierWidth;
    expect(facadeColumn(period)).toBeCloseTo(1, 6);
    expect(facadeColumn(period * 2.5)).toBeCloseTo(2.5, 6);
  });

  it('非有限输入不产生 NaN', () => {
    expect(facadeRow(Number.NaN)).toBe(0);
    expect(facadeColumn(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('窗洞遮罩', () => {
  it('格中心是窗，格边缘是墙', () => {
    expect(windowMask(0.5, 0.5)).toBe(1);
    expect(windowMask(0.05, 0.5)).toBe(0);
    expect(windowMask(0.5, 0.05)).toBe(0);
    expect(windowMask(0.95, 0.95)).toBe(0);
  });

  it('窗洞宽度由配置驱动（左右各内缩 margin）', () => {
    expect(windowMask(FACADE.windowMargin - 0.01, 0.5)).toBe(0);
    expect(windowMask(FACADE.windowMargin + 0.01, 0.5)).toBe(1);
  });
});

describe('远景淡出与摩尔纹抑制', () => {
  it('近处完全不透明，远处完全纯色', () => {
    expect(facadeDistanceFade(0)).toBe(1);
    expect(facadeDistanceFade(FACADE.fadeStartMeters)).toBe(1);
    expect(facadeDistanceFade(FACADE.fadeEndMeters)).toBe(0);
    expect(facadeDistanceFade(5000)).toBe(0);
  });

  it('淡出是单调的，且中点约为 0.5', () => {
    let previous = 1;
    for (let d = 0; d <= 2000; d += 50) {
      const value = facadeDistanceFade(d);
      expect(value).toBeLessThanOrEqual(previous + 1e-9);
      previous = value;
    }
    const middle = (FACADE.fadeStartMeters + FACADE.fadeEndMeters) / 2;
    expect(facadeDistanceFade(middle)).toBeCloseTo(0.5, 3);
  });

  it('像素足迹越大窗格越淡，避免摩尔纹', () => {
    expect(facadeMoireFade(0)).toBe(1);
    expect(facadeMoireFade(FACADE.footprintStart)).toBe(1);
    expect(facadeMoireFade(FACADE.footprintEnd)).toBe(0);
    expect(facadeMoireFade(5)).toBe(0);
  });

  it('综合权重 = 距离淡出 × 摩尔纹淡出', () => {
    expect(facadePatternWeight(0, 0)).toBe(1);
    expect(facadePatternWeight(FACADE.fadeEndMeters, 0)).toBe(0);
    expect(facadePatternWeight(0, FACADE.footprintEnd)).toBe(0);
    const mid = facadePatternWeight(
      (FACADE.fadeStartMeters + FACADE.fadeEndMeters) / 2,
      (FACADE.footprintStart + FACADE.footprintEnd) / 2,
    );
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });
});

describe('low 档单层暗窗带', () => {
  it('层中间是暗带，层线附近没有', () => {
    expect(lowBandMask(0.4)).toBeGreaterThan(0.9);
    expect(lowBandMask(0.02)).toBe(0);
    expect(lowBandMask(0.95)).toBe(0);
  });
});

describe('裙房 / 楼层线 / 逐窗明暗', () => {
  it('裙房遮罩只在基座高度以下为 1，无裙房类型恒为 0', () => {
    expect(podiumMask(2, 6.6)).toBe(1);
    expect(podiumMask(6.6, 6.6)).toBe(0);
    expect(podiumMask(2, 0)).toBe(0);
  });

  it('楼层线在层边界处最重，层中间为 0', () => {
    expect(floorLineMask(0)).toBe(1);
    expect(floorLineMask(0.5)).toBe(0);
    expect(floorLineMask(0.995)).toBeGreaterThan(0.9);
  });

  it('店面玻璃比标准窗更宽（margin 更小）', () => {
    expect(shopWindowMask(0.08, 0.5, 0.06, 0.74)).toBe(1);
    expect(windowMask(0.08, 0.5)).toBe(0);
  });

  it('逐窗明暗随 cell 随机值单调，强度 0 时等于 1', () => {
    expect(windowShade(0, 1)).toBeCloseTo(0.86, 5);
    expect(windowShade(1, 1)).toBeCloseTo(1.14, 5);
    expect(windowShade(0, 0.5)).toBeCloseTo(0.93, 5);
    expect(windowShade(0.37, 0)).toBe(1);
    const low = windowShade(0.2, 0.6);
    const high = windowShade(0.8, 0.6);
    expect(high).toBeGreaterThan(low);
  });
});
