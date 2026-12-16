import { describe, expect, it } from 'vitest';
import {
  AdaptiveTierWatchdog,
  TIER_FRAME_BUDGET_MS,
  nextTierDown,
} from './watchdog';

/** 喂满一个窗口 */
function feed(watchdog: AdaptiveTierWatchdog, frameMs: number, count = 120): void {
  for (let i = 0; i < count; i += 1) watchdog.observe(frameMs, i * 16);
}

describe('预算阈值', () => {
  it('high 20ms / mid 25ms / low 33.3ms', () => {
    expect(TIER_FRAME_BUDGET_MS.high).toBe(20);
    expect(TIER_FRAME_BUDGET_MS.mid).toBe(25);
    expect(TIER_FRAME_BUDGET_MS.low).toBeCloseTo(33.33, 2);
  });

  it('只降不升：high → mid → low → null', () => {
    expect(nextTierDown('high')).toBe('mid');
    expect(nextTierDown('mid')).toBe('low');
    expect(nextTierDown('low')).toBeNull();
  });
});

describe('滚动窗口降档', () => {
  it('连续 3 个窗口超预算才降一档', () => {
    const watchdog = new AdaptiveTierWatchdog('high');
    feed(watchdog, 30);
    expect(watchdog.tier).toBe('high');
    expect(watchdog.windowsOverBudget).toBe(1);
    feed(watchdog, 30);
    expect(watchdog.tier).toBe('high');
    feed(watchdog, 30);
    expect(watchdog.tier).toBe('mid');
    expect(watchdog.windowP95).toBeCloseTo(30, 1);
  });

  it('中途有一个窗口达标就重置计数', () => {
    const watchdog = new AdaptiveTierWatchdog('high');
    feed(watchdog, 30);
    feed(watchdog, 30);
    feed(watchdog, 10);
    expect(watchdog.windowsOverBudget).toBe(0);
    feed(watchdog, 30);
    expect(watchdog.tier).toBe('high');
  });

  it('窗口没填满不降档', () => {
    const watchdog = new AdaptiveTierWatchdog('high');
    for (let i = 0; i < 119; i += 1) watchdog.observe(40, i * 16);
    expect(watchdog.tier).toBe('high');
    expect(watchdog.pendingSamples).toBe(119);
  });

  it('low 档是地板，继续超预算也不降', () => {
    const watchdog = new AdaptiveTierWatchdog('low');
    for (let i = 0; i < 5; i += 1) feed(watchdog, 60);
    expect(watchdog.tier).toBe('low');
    expect(watchdog.isAtFloor).toBe(true);
  });

  it('reset 后按新档位重新计窗口', () => {
    const watchdog = new AdaptiveTierWatchdog('high');
    feed(watchdog, 30);
    feed(watchdog, 30);
    watchdog.reset('mid');
    expect(watchdog.tier).toBe('mid');
    expect(watchdog.windowsOverBudget).toBe(0);
    expect(watchdog.pendingSamples).toBe(0);
    feed(watchdog, 22);
    expect(watchdog.tier).toBe('mid');
  });

  it('非法帧时间被忽略', () => {
    const watchdog = new AdaptiveTierWatchdog('high');
    watchdog.observe(Number.NaN, 0);
    watchdog.observe(0, 0);
    watchdog.observe(-5, 0);
    expect(watchdog.pendingSamples).toBe(0);
  });
});
