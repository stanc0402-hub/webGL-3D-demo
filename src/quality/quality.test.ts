import { describe, expect, it } from 'vitest';
import {
  MAX_DEVICE_PIXEL_RATIO,
  QUALITY_PROFILES,
  detectDefaultTier,
  readTierFromSearch,
  resolveDpr,
  resolveInitialTier,
} from './quality';

describe('quality tier 读取入口', () => {
  it('三档 profile 都受 DPR <= 2 约束，且阴影/标签随档位递减', () => {
    expect(MAX_DEVICE_PIXEL_RATIO).toBe(2);

    for (const tier of ['high', 'mid', 'low'] as const) {
      const profile = QUALITY_PROFILES[tier];
      expect(profile.dprLimit).toBeLessThanOrEqual(2);
      expect(resolveDpr(tier, 3)).toBeLessThanOrEqual(2);
    }

    expect(QUALITY_PROFILES.high.shadowMapSize).toBeGreaterThan(QUALITY_PROFILES.mid.shadowMapSize);
    expect(QUALITY_PROFILES.mid.shadowMapSize).toBeGreaterThan(QUALITY_PROFILES.low.shadowMapSize);
    expect(QUALITY_PROFILES.high.labelMax).toBeGreaterThan(QUALITY_PROFILES.mid.labelMax);
    expect(QUALITY_PROFILES.mid.labelMax).toBeGreaterThan(QUALITY_PROFILES.low.labelMax);
    expect(QUALITY_PROFILES.high.demLevel).toBe('near');
    expect(QUALITY_PROFILES.low.demLevel).toBe('far');
  });

  it('DPR 取设备值与档位上限的较小值', () => {
    expect(resolveDpr('high', 3)).toBe(2);
    expect(resolveDpr('mid', 3)).toBe(1.5);
    expect(resolveDpr('low', 3)).toBe(1);
    expect(resolveDpr('high', 1)).toBe(1);
    expect(resolveDpr('high', Number.NaN)).toBe(1);
  });

  it('优先级：URL > localStorage > 设备探测', () => {
    const storage = { getItem: () => 'low' } as unknown as Pick<Storage, 'getItem'>;

    expect(resolveInitialTier({ search: '?quality=high', storage })).toBe('high');
    expect(resolveInitialTier({ search: '?quality=bogus', storage })).toBe('low');
    expect(resolveInitialTier({ search: '', storage: null, nav: { hardwareConcurrency: 16, deviceMemory: 16 } })).toBe('high');
    expect(readTierFromSearch('?foo=1&quality=mid')).toBe('mid');
  });

  it('设备探测覆盖低配 / 中配 / 高配', () => {
    expect(detectDefaultTier({ hardwareConcurrency: 2, deviceMemory: 4 })).toBe('low');
    expect(detectDefaultTier({ hardwareConcurrency: 6, deviceMemory: 8 })).toBe('mid');
    expect(detectDefaultTier({ hardwareConcurrency: 12, deviceMemory: 16 })).toBe('high');
  });
});
