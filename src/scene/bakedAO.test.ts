import { describe, expect, it } from 'vitest';
import type { BakedAO } from '../assets/ao';
import { aoStrengthFor, createAOTexture, createAOUniforms, createWhiteAOTexture } from './bakedAO';
import { DISPLAY } from './palette';

function fakeAO(): BakedAO {
  return {
    gridSize: 2,
    minX: -2000,
    minZ: -2000,
    cellSize: 2000,
    buildingAO: new Float32Array([1, 0.8]),
    ground: new Float32Array([0, 0.5, 1, 0.25]),
    byteLength: 40,
  };
}

describe('烘焙 AO 强度开关', () => {
  it('展示模式才生效，标准模式 / 无资产 / ?ao=0 都恒为 0', () => {
    const ao = fakeAO();
    expect(aoStrengthFor(false, ao, true)).toBe(0);
    expect(aoStrengthFor(true, null, true)).toBe(0);
    expect(aoStrengthFor(true, ao, false)).toBe(0);
    expect(aoStrengthFor(true, ao, true)).toBe(DISPLAY.aoStrength);
    expect(DISPLAY.aoStrength).toBeGreaterThan(0);
  });
});

describe('烘焙 AO GPU 资源', () => {
  it('无 ao.bin 时用 1×1 白色兜底纹理，强度 0', () => {
    const uniforms = createAOUniforms(null);
    const image = uniforms.uAOTexture.value.image as {
      width: number;
      height: number;
      data: Uint8Array;
    };
    expect(uniforms.uAOStrength.value).toBe(0);
    expect(image.width).toBe(1);
    expect(image.height).toBe(1);
    expect(Array.from(image.data)).toEqual([255]);
    expect(uniforms.uAOMin.value.x).toBe(-2000);
    expect(uniforms.uAOScale.value.x).toBeCloseTo(1 / 4000, 8);
  });

  it('地面可见度 u8 纹理按 0..1 → 0..255 映射并夹取', () => {
    const texture = createAOTexture(fakeAO());
    const image = texture.image as { width: number; height: number; data: Uint8Array };
    expect(image.width).toBe(2);
    expect(image.height).toBe(2);
    // 行主序与 ao.bin 一致：0, 0.5, 1, 0.25
    expect(Array.from(image.data)).toEqual([0, 128, 255, 64]);
    expect((createWhiteAOTexture().image as { data: Uint8Array }).data[0]).toBe(255);
  });
});
