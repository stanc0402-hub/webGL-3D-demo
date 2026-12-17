import { describe, expect, it } from 'vitest';
import { clipSegmentToBox } from './clip';

describe('折线裁剪到沙盘方框', () => {
  it('完全在框内的线段原样保留', () => {
    expect(clipSegmentToBox(-100, -100, 100, 100, 2000)).toEqual({
      ax: -100,
      az: -100,
      bx: 100,
      bz: 100,
    });
  });

  it('跨出边界的线段被裁到 ±half，方向保持不变', () => {
    const clipped = clipSegmentToBox(0, 0, 5000, 0, 2000);
    expect(clipped).not.toBeNull();
    expect(clipped!.ax).toBeCloseTo(0, 6);
    expect(clipped!.bx).toBeCloseTo(2000, 6);
    expect(clipped!.az).toBeCloseTo(0, 6);
    expect(clipped!.bz).toBeCloseTo(0, 6);
  });

  it('两端都在界外但穿过方框时保留内部段', () => {
    const clipped = clipSegmentToBox(-3000, 500, 3000, 500, 2000);
    expect(clipped).not.toBeNull();
    expect(clipped!.ax).toBeCloseTo(-2000, 6);
    expect(clipped!.bx).toBeCloseTo(2000, 6);
  });

  it('完全在界外的线段返回 null', () => {
    expect(clipSegmentToBox(2500, 0, 5000, 0, 2000)).toBeNull();
    expect(clipSegmentToBox(0, 2500, 0, 5000, 2000)).toBeNull();
  });
});
