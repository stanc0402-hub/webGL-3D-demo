/**
 * 相机边界（纯函数，可单测）。
 *
 * 数据集是 4×4km，以 ENU 原点为中心，即 x ∈ [-2000, 2000]、z ∈ [-2000, 2000]。
 * 平移与缩放都不允许越界，四周留 100m 余量，因此可用范围是 ±1900m。
 * 相机高度必须始终高于脚下地形，避免钻到地面以下。
 */

/** 4×4km 数据集半宽，米 */
export const WORLD_HALF_EXTENT_M = 2000;

/** 边界余量，米 */
export const BOUNDS_MARGIN_M = 100;

/** 相机可用半宽 = 2000 - 100 = 1900m */
export const CAMERA_LIMIT_M = WORLD_HALF_EXTENT_M - BOUNDS_MARGIN_M;

/** 相机离地最小净空，米 */
export const MIN_TERRAIN_CLEARANCE_M = 8;

/** 缩放距离范围，米 */
export const ZOOM_LIMITS = { min: 60, max: 3200 } as const;

export interface Vec2Like {
  x: number;
  z: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface ClampReport {
  /** 是否发生了水平方向夹取 */
  clampedHorizontal: boolean;
  /** 是否因为地形抬高了相机 */
  raisedFromTerrain: boolean;
  /** 夹取后相机到目标的距离 */
  distance: number;
}

/** 单个水平分量夹到 ±limit */
export function clampHorizontal(value: number, limit = CAMERA_LIMIT_M): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(limit, Math.max(-limit, value));
}

/** 缩放距离夹到 [min, max] */
export function clampDistance(
  distance: number,
  min: number = ZOOM_LIMITS.min,
  max: number = ZOOM_LIMITS.max,
): number {
  if (!Number.isFinite(distance)) return min;
  return Math.min(max, Math.max(min, distance));
}

/**
 * 把轨道控制器目标点夹进可用范围。
 * 返回是否发生夹取，便于判断“拖到边界”状态。
 */
export function clampTarget<T extends Vec2Like>(target: T, limit = CAMERA_LIMIT_M): boolean {
  const x = clampHorizontal(target.x, limit);
  const z = clampHorizontal(target.z, limit);
  const changed = x !== target.x || z !== target.z;
  target.x = x;
  target.z = z;
  return changed;
}

/** 相机水平位置夹取 */
export function clampCamera<T extends Vec2Like>(camera: T, limit = CAMERA_LIMIT_M): boolean {
  const x = clampHorizontal(camera.x, limit);
  const z = clampHorizontal(camera.z, limit);
  const changed = x !== camera.x || z !== camera.z;
  camera.x = x;
  camera.z = z;
  return changed;
}

/**
 * 完整约束：先夹目标与相机水平范围，再按缩放距离把相机拉回合理区间，
 * 最后保证相机不低于地形 + 净空。heightAt 用场景坐标（x=东, z=南）。
 *
 * 展示模式的机位在 4.5km 沙盘之外（相机水平坐标约 ±4km），
 * 因此通过 `skipHorizontal` 关掉 ±1900m 夹取，并用 `minDistance/maxDistance`
 * 替代标准的 60–3200m 缩放范围；其余逻辑保持一致。
 */
export function applyCameraConstraints(
  camera: Vec3Like,
  target: Vec3Like,
  heightAt: (x: number, z: number) => number,
  options: {
    limit?: number;
    clearance?: number;
    minDistance?: number;
    maxDistance?: number;
    /** 展示模式：不做 ±1900m 水平夹取 */
    skipHorizontal?: boolean;
  } = {},
): ClampReport {
  const limit = options.limit ?? CAMERA_LIMIT_M;
  const clearance = options.clearance ?? MIN_TERRAIN_CLEARANCE_M;
  const skipHorizontal = options.skipHorizontal ?? false;

  const clampedTarget = skipHorizontal ? false : clampTarget(target, limit);
  const clampedCamera = skipHorizontal ? false : clampCamera(camera, limit);

  const offsetX = camera.x - target.x;
  const offsetZ = camera.z - target.z;
  const offsetY = camera.y - target.y;
  const distance = Math.hypot(offsetX, offsetY, offsetZ);
  const limited = clampDistance(
    distance,
    options.minDistance ?? ZOOM_LIMITS.min,
    options.maxDistance ?? ZOOM_LIMITS.max,
  );

  if (distance > 1e-6 && Math.abs(limited - distance) > 1e-6) {
    const scale = limited / distance;
    camera.x = target.x + offsetX * scale;
    camera.y = target.y + offsetY * scale;
    camera.z = target.z + offsetZ * scale;
    // 缩放后水平方向可能再次越界，二次夹取
    if (!skipHorizontal) clampCamera(camera, limit);
  }

  const ground = heightAt(camera.x, camera.z) + clearance;
  let raised = false;
  if (!Number.isFinite(camera.y) || camera.y < ground) {
    camera.y = ground;
    raised = true;
  }

  return {
    clampedHorizontal: clampedTarget || clampedCamera,
    raisedFromTerrain: raised,
    distance: Math.hypot(camera.x - target.x, camera.y - target.y, camera.z - target.z),
  };
}
