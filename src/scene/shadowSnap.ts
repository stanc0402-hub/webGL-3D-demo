/**
 * 阴影贴图 texel snapping（纯函数，可单测）。
 *
 * 方向光的阴影相机跟随视点移动时，如果直接跟着连续坐标走，每个 texel 覆盖的世界区域
 * 会在帧间漂移，阴影边缘出现蠕动（shadow shimmer）。做法是把阴影中心吸附到
 * 「光空间里 texel 尺寸的整数倍」上，这样阴影贴图采样点相对世界固定，只有整 texel 步进。
 */

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface ShadowSnapOptions {
  /** 阴影相机覆盖的世界宽度（米） */
  worldSize: number;
  /** 阴影贴图边长（px） */
  mapSize: number;
}

/** 单个 texel 对应的世界尺寸（米） */
export function texelWorldSize(options: ShadowSnapOptions): number {
  const { worldSize, mapSize } = options;
  if (!(worldSize > 0) || !(mapSize > 0)) return 1;
  return worldSize / mapSize;
}

function cross(a: Vec3Like, b: Vec3Like): Vec3Like {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function dot(a: Vec3Like, b: Vec3Like): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function scale(a: Vec3Like, k: number): Vec3Like {
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}

function normalize(a: Vec3Like): Vec3Like {
  const length = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / length, y: a.y / length, z: a.z / length };
}

/** 光空间基（right / up 正交，dir 为归一化光方向） */
export interface LightBasis {
  right: Vec3Like;
  up: Vec3Like;
  dir: Vec3Like;
}

/** 由光方向构造光空间基，吸附与测试共用 */
export function lightSpaceBasis(lightDirection: Vec3Like): LightBasis {
  const dir = normalize(lightDirection);
  let right = cross({ x: 0, y: 1, z: 0 }, dir);
  if (Math.hypot(right.x, right.y, right.z) < 1e-4) {
    right = cross({ x: 0, y: 0, z: 1 }, dir);
  }
  right = normalize(right);
  const up = normalize(cross(dir, right));
  return { right, up, dir };
}

/**
 * 把阴影中心吸附到光空间的 texel 网格上。
 * lightDirection 是「目标 → 光源」的方向（未归一化也可以）。
 * 注意：只吸附垂直于光方向的 right / up 分量，沿光方向的分量保持不变
 * （深度方向不对齐 texel 也不会导致阴影边缘漂移）。
 */
export function snapShadowCenter(
  target: Vec3Like,
  lightDirection: Vec3Like,
  texel: number,
): Vec3Like {
  if (!(texel > 0)) return { ...target };

  const { right, up } = lightSpaceBasis(lightDirection);
  const a = dot(target, right);
  const b = dot(target, up);
  const snappedA = Math.round(a / texel) * texel;
  const snappedB = Math.round(b / texel) * texel;

  const deltaA = scale(right, snappedA - a);
  const deltaB = scale(up, snappedB - b);
  return {
    x: target.x + deltaA.x + deltaB.x,
    y: target.y + deltaA.y + deltaB.y,
    z: target.z + deltaA.z + deltaB.z,
  };
}

/** 吸附后与光空间 texel 网格的残差（应 < 半个 texel） */
export function snapResidual(
  snapped: Vec3Like,
  lightDirection: Vec3Like,
  texel: number,
): number {
  const { right, up } = lightSpaceBasis(lightDirection);
  const a = dot(snapped, right) / texel;
  const b = dot(snapped, up) / texel;
  return Math.hypot(a - Math.round(a), b - Math.round(b));
}
