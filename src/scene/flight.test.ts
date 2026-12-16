import { describe, expect, it } from 'vitest';
import {
  FLY_DURATION_MS,
  easeInOutCubic,
  flightError,
  flightProgress,
  flightSample,
  type FlightPlan,
} from './flight';

function plan(): FlightPlan {
  return {
    fromTarget: { x: 0, y: 55, z: 0 },
    toTarget: { x: 400, y: 70, z: -300 },
    fromCamera: { x: 620, y: 515, z: 760 },
    toCamera: { x: 1020, y: 530, z: 460 },
    startedAt: 1000,
    durationMs: FLY_DURATION_MS,
  };
}

describe('缓动函数', () => {
  it('起止点精确为 0 / 1，中点为 0.5', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 12);
  });

  it('越界与非法输入被夹到 [0,1]', () => {
    expect(easeInOutCubic(-1)).toBe(0);
    expect(easeInOutCubic(2)).toBe(1);
    expect(easeInOutCubic(Number.NaN)).toBe(0);
  });

  it('缓动单调递增', () => {
    let previous = -1;
    for (let i = 0; i <= 10; i += 1) {
      const value = easeInOutCubic(i / 10);
      expect(value).toBeGreaterThan(previous);
      previous = value;
    }
  });
});

describe('飞行进度', () => {
  it('600ms 内线性推进，结束后停在 1', () => {
    const p = plan();
    expect(flightProgress(1000, p)).toBe(0);
    expect(flightProgress(1300, p)).toBeCloseTo(0.5, 12);
    expect(flightProgress(1600, p)).toBe(1);
    expect(flightProgress(99999, p)).toBe(1);
  });

  it('时钟回退 / NaN 不产生负进度', () => {
    const p = plan();
    expect(flightProgress(900, p)).toBe(0);
    expect(flightProgress(Number.NaN, p)).toBe(0);
  });

  it('非法时长直接完成，不除零', () => {
    const p = { ...plan(), durationMs: 0 };
    expect(flightProgress(1000, p)).toBe(1);
  });
});

describe('飞行采样与终点误差', () => {
  it('t=0 保持原机位，t=1 精确到达目标', () => {
    const p = plan();
    const start = flightSample(p, 0);
    expect(start.target).toEqual(p.fromTarget);
    expect(start.camera).toEqual(p.fromCamera);
    expect(start.done).toBe(false);

    const end = flightSample(p, 1);
    expect(end.target).toEqual(p.toTarget);
    expect(end.camera).toEqual(p.toCamera);
    expect(end.done).toBe(true);
    expect(flightError(end.target, p.toTarget)).toBeLessThanOrEqual(5);
    expect(flightError(end.target, p.toTarget)).toBe(0);
  });

  it('中途相机与目标同步平移，缩放距离不变', () => {
    const p = plan();
    const mid = flightSample(p, 0.5);
    const before = Math.hypot(
      p.fromCamera.x - p.fromTarget.x,
      p.fromCamera.y - p.fromTarget.y,
      p.fromCamera.z - p.fromTarget.z,
    );
    const after = Math.hypot(
      mid.camera.x - mid.target.x,
      mid.camera.y - mid.target.y,
      mid.camera.z - mid.target.z,
    );
    expect(after).toBeCloseTo(before, 9);
  });

  it('终点误差函数对偏差点返回真实距离', () => {
    expect(flightError({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 })).toBe(5);
  });
});
