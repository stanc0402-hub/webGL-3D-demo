import { describe, expect, it } from 'vitest';
import {
  DISPLAY_VIEW,
  DISPLAY_ZOOM,
  LANDMARK_FOCUS,
  boardCorners,
  clampDisplayOrbit,
  displayBuildingNearRadius,
  displayCloudFade,
  displayDetail,
  displayDistanceLimits,
  displayLabelFade,
  displayPose,
  displayTargetLift,
  displayViewDirection,
  fitDisplayDistance,
  focusEase,
  focusProgress,
  landmarkFocusCamera,
  landmarkFocusLimits,
  lerpPose,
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
  it('近景端放开到 500m，远景端仍是默认机位 ×1.24', () => {
    const base = displayPose(BASE).distance;
    const limits = displayDistanceLimits(base);
    expect(limits.min).toBe(DISPLAY_ZOOM.minDistanceMeters);
    expect(limits.min).toBeLessThan(1000);
    expect(limits.max).toBeCloseTo(base * DISPLAY_VIEW.maxDistanceFactor, 6);

    const near = clampDisplayOrbit(100, DISPLAY_VIEW.depressionDeg, base, -45, BASE.bottomY);
    expect(near.distance).toBeCloseTo(DISPLAY_ZOOM.minDistanceMeters, 6);
    expect(near.cameraAboveBottom).toBe(true);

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

describe('展示缩放相位', () => {
  const base = displayPose(BASE).distance;

  it('全景 detail=0，近景 detail=1，单调递增', () => {
    expect(displayDetail(base)).toBe(0);
    expect(displayDetail(DISPLAY_VIEW.farPlane)).toBe(0);
    expect(displayDetail(DISPLAY_ZOOM.minDistanceMeters)).toBe(1);
    expect(displayDetail(DISPLAY_ZOOM.detailEndMeters)).toBe(1);
    expect(displayDetail(Number.NaN)).toBe(0);

    let previous = -1;
    for (let distance = base; distance >= DISPLAY_ZOOM.minDistanceMeters; distance -= 250) {
      const detail = displayDetail(distance);
      expect(detail).toBeGreaterThanOrEqual(previous);
      previous = detail;
    }
  });

  it('云在近景完全淡出、标签在近景隐藏，全景都保持 1', () => {
    expect(displayCloudFade(0)).toBe(1);
    expect(displayLabelFade(0)).toBe(1);
    expect(displayCloudFade(1)).toBe(0);
    expect(displayLabelFade(1)).toBe(0);
    expect(displayCloudFade(0.4)).toBeGreaterThan(0);
    expect(displayLabelFade(0.4)).toBeGreaterThan(0);
  });

  it('目标点抬升：全景权重 0，推近到 40% 以内完全抬到地表', () => {
    expect(displayTargetLift(base, base)).toBe(0);
    expect(displayTargetLift(base, base * 1.2)).toBe(0);
    expect(displayTargetLift(base, base * 0.4)).toBe(1);
    expect(displayTargetLift(base, DISPLAY_ZOOM.minDistanceMeters)).toBe(1);
  });

  it('建筑 LOD 近档半径随视距放大，夹在 700–2400m', () => {
    expect(displayBuildingNearRadius(DISPLAY_ZOOM.minDistanceMeters)).toBeGreaterThan(600);
    // 500m 视距下画面高约 230m、宽约 370m，近档半径必须覆盖整个画面
    expect(displayBuildingNearRadius(DISPLAY_ZOOM.minDistanceMeters)).toBeGreaterThan(500);
    expect(displayBuildingNearRadius(10)).toBe(700);
    expect(displayBuildingNearRadius(10_000)).toBe(2400);
  });
});

describe('地标聚焦机位与动画', () => {
  it('参数：600m 机位、700ms、聚焦后夹在 300–1500m', () => {
    expect(LANDMARK_FOCUS.distanceMeters).toBe(600);
    expect(LANDMARK_FOCUS.durationMs).toBe(700);
    const limits = landmarkFocusLimits();
    expect(limits.minDistance).toBe(300);
    expect(limits.maxDistance).toBe(1500);
  });

  it('保持视线方向，把相机放到目标点外 600m', () => {
    const target = { x: 120, y: 180, z: -60 };
    const direction = { x: -3, y: 5, z: 4 };
    const { camera, distance } = landmarkFocusCamera(target, direction);
    expect(distance).toBe(600);

    const offset = {
      x: camera.x - target.x,
      y: camera.y - target.y,
      z: camera.z - target.z,
    };
    const length = Math.hypot(offset.x, offset.y, offset.z);
    expect(length).toBeCloseTo(600, 6);
    // 方向不变（仅归一化）
    const source = Math.hypot(direction.x, direction.y, direction.z);
    expect(offset.x / length).toBeCloseTo(direction.x / source, 6);
    expect(offset.y / length).toBeCloseTo(direction.y / source, 6);
    expect(offset.z / length).toBeCloseTo(direction.z / source, 6);
  });

  it('零方向退回默认展示视线，非法距离回退 600m', () => {
    const target = { x: 0, y: 100, z: 0 };
    const { camera, distance } = landmarkFocusCamera(target, { x: 0, y: 0, z: 0 }, Number.NaN);
    expect(distance).toBe(LANDMARK_FOCUS.distanceMeters);
    const direction = displayViewDirection();
    const offset = {
      x: camera.x - target.x,
      y: camera.y - target.y,
      z: camera.z - target.z,
    };
    expect(offset.x).toBeCloseTo(direction.x * 600, 6);
    expect(offset.y).toBeCloseTo(direction.y * 600, 6);
    expect(offset.z).toBeCloseTo(direction.z * 600, 6);
  });

  it('进度按时间线性推进并夹到 0–1，缓动两端速度为 0', () => {
    expect(focusProgress(1000, 1000, 700)).toBe(0);
    expect(focusProgress(1000, 1350, 700)).toBeCloseTo(0.5, 6);
    expect(focusProgress(1000, 2000, 700)).toBe(1);
    expect(focusProgress(Number.NaN, 2000, 700)).toBe(0);

    expect(focusEase(0)).toBe(0);
    expect(focusEase(0.5)).toBeCloseTo(0.5, 6);
    expect(focusEase(1)).toBe(1);
    // smoothstep：靠近两端的变化量小于中段
    expect(focusEase(0.1) - focusEase(0)).toBeLessThan(focusEase(0.55) - focusEase(0.45));
    expect(focusEase(1) - focusEase(0.9)).toBeLessThan(focusEase(0.55) - focusEase(0.45));
  });

  it('机位插值端点精确、中点取平均', () => {
    const from = { x: 0, y: 300, z: 0, targetX: 0, targetY: 0, targetZ: 0 };
    const to = { x: 600, y: 700, z: -400, targetX: 100, targetY: 160, targetZ: -40 };
    expect(lerpPose(from, to, 0)).toEqual(from);
    expect(lerpPose(from, to, 1)).toEqual(to);
    const middle = lerpPose(from, to, 0.5);
    expect(middle.x).toBeCloseTo(300, 6);
    expect(middle.y).toBeCloseTo(500, 6);
    expect(middle.targetY).toBeCloseTo(80, 6);
    // 越界 t 自动夹紧
    expect(lerpPose(from, to, 2)).toEqual(to);
  });
});
