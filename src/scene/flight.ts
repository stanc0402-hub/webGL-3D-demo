/**
 * 「飞到 POI」的纯缓动逻辑（不依赖 three / DOM，可单测）。
 *
 * 相机与轨道目标点同时沿同一条 delta 平移，因此飞行过程中缩放距离、俯仰角保持不变；
 * 终点由调用方先做 ±1900m 边界夹取，保证落点始终在数据集内。
 */

/** 飞到 POI 的默认时长，毫秒 */
export const FLY_DURATION_MS = 600;

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface FlightPlan {
  fromTarget: Vec3Like;
  toTarget: Vec3Like;
  fromCamera: Vec3Like;
  toCamera: Vec3Like;
  startedAt: number;
  durationMs: number;
}

export interface FlightSample {
  target: Vec3Like;
  camera: Vec3Like;
  done: boolean;
}

/** 三次缓入缓出：t=0/1 时导数为 0，起停不顿挫 */
export function easeInOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  return clamped < 0.5
    ? 4 * clamped * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

/** 当前进度 [0,1]；时长非法时直接完成，避免除零卡死 */
export function flightProgress(now: number, plan: FlightPlan): number {
  const duration = plan.durationMs;
  if (!(duration > 0) || !Number.isFinite(duration)) return 1;
  const elapsed = now - plan.startedAt;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;
  return Math.min(1, elapsed / duration);
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** 按进度采样目标点与相机位置 */
export function flightSample(plan: FlightPlan, progress: number): FlightSample {
  const eased = easeInOutCubic(progress);
  return {
    target: {
      x: lerp(plan.fromTarget.x, plan.toTarget.x, eased),
      y: lerp(plan.fromTarget.y, plan.toTarget.y, eased),
      z: lerp(plan.fromTarget.z, plan.toTarget.z, eased),
    },
    camera: {
      x: lerp(plan.fromCamera.x, plan.toCamera.x, eased),
      y: lerp(plan.fromCamera.y, plan.toCamera.y, eased),
      z: lerp(plan.fromCamera.z, plan.toCamera.z, eased),
    },
    done: progress >= 1,
  };
}

/** 终点与目标点的三维偏差（米），冒烟断言 ≤5m */
export function flightError(target: Vec3Like, destination: Vec3Like): number {
  return Math.hypot(
    target.x - destination.x,
    target.y - destination.y,
    target.z - destination.z,
  );
}
