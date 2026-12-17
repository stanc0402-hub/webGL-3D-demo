import { describe, expect, it } from 'vitest';
import {
  DISPLAY_VIEW,
  boardCorners,
  clampDisplayOrbit,
  displayPose,
  displayViewDirection,
  fitDisplayDistance,
  projectToNdc,
} from './displayCamera';

const BASE = {
  aspect: 1.6,
  halfExtent: 2250,
  topY: 110,
  bottomY: -200,
};

function cornerNdc(input: typeof BASE) {
  const pose = displayPose(input);
  const camera = { x: pose.x, y: pose.y, z: pose.z };
  const target = { x: 0, y: pose.targetY, z: 0 };
  return boardCorners(input.halfExtent, input.topY, input.bottomY).map((corner) =>
    projectToNdc(corner, camera, target, pose.fovDeg, input.aspect),
  );
}

describe('展示模式默认机位', () => {
  it('FOV 在 22–28°、俯角 38–45°、方位约 -30°', () => {
    expect(DISPLAY_VIEW.fovDeg).toBeGreaterThanOrEqual(22);
    expect(DISPLAY_VIEW.fovDeg).toBeLessThanOrEqual(28);
    expect(DISPLAY_VIEW.depressionDeg).toBeGreaterThanOrEqual(38);
    expect(DISPLAY_VIEW.depressionDeg).toBeLessThanOrEqual(45);
    expect(DISPLAY_VIEW.azimuthDeg).toBeLessThan(0);

    const direction = displayViewDirection();
    expect(direction.y).toBeGreaterThan(0);
    expect(direction.x).toBeLessThan(0);
    expect(direction.z).toBeGreaterThan(0);
  });
});

describe('整块 4.5km 沙盘入画', () => {
  it.each([1.2, 1.6, 2.2])('aspect=%s 时 8 个角点都在 NDC 边距内', (aspect) => {
    for (const ndc of cornerNdc({ ...BASE, aspect })) {
      expect(ndc.depth).toBeGreaterThan(0);
      expect(Math.abs(ndc.x)).toBeLessThanOrEqual(DISPLAY_VIEW.ndcMargin + 1e-6);
      expect(Math.abs(ndc.y)).toBeLessThanOrEqual(DISPLAY_VIEW.ndcMargin + 1e-6);
    }
  });

  it('竖屏（aspect=0.7）也能装下整块沙盘', () => {
    for (const ndc of cornerNdc({ ...BASE, aspect: 0.7 })) {
      expect(ndc.depth).toBeGreaterThan(0);
      expect(Math.abs(ndc.x)).toBeLessThanOrEqual(DISPLAY_VIEW.ndcMargin + 1e-6);
      expect(Math.abs(ndc.y)).toBeLessThanOrEqual(DISPLAY_VIEW.ndcMargin + 1e-6);
    }
  });

  it('画幅越窄，默认机位越远', () => {
    expect(fitDisplayDistance({ ...BASE, aspect: 1.2 })).toBeGreaterThan(
      fitDisplayDistance({ ...BASE, aspect: 2.2 }),
    );
  });

  it('相机高于地形顶面，也在板底之上', () => {
    const pose = displayPose(BASE);
    expect(pose.y).toBeGreaterThan(BASE.topY);
    expect(pose.y).toBeGreaterThan(BASE.bottomY + DISPLAY_VIEW.minCameraAboveBottomM);
    expect(pose.distance).toBeGreaterThan(3000);
    expect(pose.distance).toBeLessThan(DISPLAY_VIEW.farPlane);
  });
});

describe('旋转 / 缩放夹紧', () => {
  it('缩放过近 / 过远都被拉回小幅范围', () => {
    const base = displayPose(BASE).distance;
    const near = clampDisplayOrbit(100, DISPLAY_VIEW.depressionDeg, base, -45, BASE.bottomY);
    expect(near.distance).toBeCloseTo(base * DISPLAY_VIEW.minDistanceFactor, 6);

    const far = clampDisplayOrbit(99999, DISPLAY_VIEW.depressionDeg, base, -45, BASE.bottomY);
    expect(far.distance).toBeCloseTo(base * DISPLAY_VIEW.maxDistanceFactor, 6);
  });

  it('俯角夹在 32–52°，相机不会穿到板下', () => {
    const base = displayPose(BASE).distance;
    const low = clampDisplayOrbit(base, -10, base, -45, BASE.bottomY);
    expect(low.depressionDeg).toBe(DISPLAY_VIEW.minDepressionDeg);
    expect(low.cameraAboveBottom).toBe(true);

    const high = clampDisplayOrbit(base, 89, base, -45, BASE.bottomY);
    expect(high.depressionDeg).toBe(DISPLAY_VIEW.maxDepressionDeg);
    expect(high.cameraAboveBottom).toBe(true);
  });
});
