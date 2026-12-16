import { describe, expect, it } from 'vitest';
import type { TerrainField } from '../assets/terrain';
import { WATER_LEVEL_M } from './palette';
import {
  createHeightTexture,
  decodeHeight,
  isWaterVisible,
  shoreFoamFactor,
  waterDepth,
} from './water';

/** 构造一个最小 TerrainField 形状（只用到高度网格相关字段） */
function fakeField(heights: number[], nodes: number): TerrainField {
  return {
    nodesPerSide: nodes,
    spacing: 1000 / (nodes - 1),
    originEast: -500,
    originNorth: 500,
    heights: new Float32Array(heights),
    minHeight: Math.min(...heights),
    maxHeight: Math.max(...heights),
  } as unknown as TerrainField;
}

describe('水位与裁剪', () => {
  it('固定水位高于地形才绘制，低于地形不穿模', () => {
    expect(isWaterVisible(waterDepth(58.0, WATER_LEVEL_M))).toBe(true);
    expect(isWaterVisible(waterDepth(WATER_LEVEL_M, WATER_LEVEL_M))).toBe(false);
    expect(isWaterVisible(waterDepth(60.5, WATER_LEVEL_M))).toBe(false);
  });

  it('水位是固定高程，不随地形逐顶点变化', () => {
    expect(WATER_LEVEL_M).toBeGreaterThan(58);
    expect(waterDepth(58.6 - 0.5, WATER_LEVEL_M)).toBeCloseTo(0.5, 6);
  });

  it('岸线泡沫随水深衰减', () => {
    expect(shoreFoamFactor(0)).toBe(1);
    expect(shoreFoamFactor(0.6)).toBeCloseTo(0.5, 6);
    expect(shoreFoamFactor(1.2)).toBe(0);
    expect(shoreFoamFactor(5)).toBe(0);
  });
});

describe('高程图编码', () => {
  it('归一化高度能双向解码', () => {
    expect(decodeHeight(0, 26, 99)).toBeCloseTo(26, 6);
    expect(decodeHeight(1, 26, 99)).toBeCloseTo(99, 6);
    expect(decodeHeight(0.5, 26, 99)).toBeCloseTo(62.5, 6);
  });

  it('纹理尺寸与 DEM 节点数一致，最低/最高点映射到 0/255', () => {
    const nodes = 4;
    const heights = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
    const field = fakeField(heights, nodes);
    const height = createHeightTexture(field);

    expect(height.texture.image.width).toBe(nodes);
    expect(height.texture.image.height).toBe(nodes);
    expect(height.min).toBe(10);
    expect(height.max).toBe(160);
    expect(height.size).toBe(field.spacing * (nodes - 1));

    const data = height.texture.image.data as Uint8Array;
    expect(data[0]).toBe(0);
    expect(data[(heights.length - 1) * 4]).toBe(255);
    expect(height.originEast).toBe(-500);
    expect(height.originNorth).toBe(500);
  });
});
