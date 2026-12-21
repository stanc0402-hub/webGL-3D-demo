/**
 * 展示模式相机（纯数学，可单测）。
 *
 * 目标：整块 4.5km 圆角沙盘入画，近正交（FOV 22–28°），俯角 38–45°、方位约 -30°。
 * 这里不依赖 THREE，只算「给定画幅比例下的机位与距离」，
 * 以及旋转 / 缩放时的夹紧范围，保证相机不会转到板下。
 */

/** 展示模式默认机位与边界 */
export const DISPLAY_VIEW = {
  /** 近正交视野：26° 落在 22–28° 区间内 */
  fovDeg: 26,
  /** 方位角：-30°（相机在西南侧俯看） */
  azimuthDeg: -30,
  /** 默认俯角（相机视线与水平面夹角） */
  depressionDeg: 42,
  /** 允许的小幅旋转范围（俯角），中心仍在 38–45° */
  minDepressionDeg: 32,
  maxDepressionDeg: 52,
  /** 远景端缩放上限：默认机位 ×1.24（保持原有全景构图） */
  maxDistanceFactor: 1.24,
  /** 角点必须落在 ±ndcMargin 内，四周留白 */
  ndcMargin: 0.95,
  /** 相机到板底的最小垂直净空（米），防止转到板下 */
  minCameraAboveBottomM: 120,
  /** 透视远平面（展示模式临时放大，退出时恢复） */
  farPlane: 30000,
} as const;

/**
 * 展示模式缩放区间与近景过渡（纯参数，可单测）。
 *
 * 远景端维持默认机位（4.5km 全景），近景端按建筑尺度放开到 500m：
 * 26° FOV 下画面高约 230m、宽约 370m，能看清单体建筑的体块、窗格与 AO。
 * 云、DOM 标签与方向光阴影都随距离收敛，避免贴到建筑前方遮挡。
 */
export const DISPLAY_ZOOM = {
  /** 近景端最小相机距离（米） */
  minDistanceMeters: 500,
  /** 近景细节相位：3200m 开始、1000m 完全进入近景 */
  detailStartMeters: 3200,
  detailEndMeters: 1000,
  /** 云朵淡出：detail 0.08 → 0.55 完全消失 */
  cloudFadeStart: 0.08,
  cloudFadeEnd: 0.55,
  /** DOM 标签淡出：detail 0.12 → 0.62 完全消失 */
  labelFadeStart: 0.12,
  labelFadeEnd: 0.62,
  /** 目标点抬升：缩放进度 q 在 [0, 0.55] 内从板下构图点抬到地表 */
  targetLiftEnd: 0.55,
  /** 方向光阴影开启距离（米），≥该值只保留板下接触阴影 */
  shadowStartMeters: 1600,
  /** 近景光照：方向光略增强、环境光略降，让体块阴影在特写下可读（全景仍用展示模式原值） */
  sunIntensityCloseup: 0.95,
  hemiIntensityCloseup: 1.95,
  /** 建筑 LOD 近档半径随视距放大：1.5× 距离，夹在 700–2400m */
  buildingNearFactor: 1.5,
  buildingNearMinM: 700,
  buildingNearMaxM: 2400,
} as const;

/**
 * 地标聚焦（展示模式）：点击地标后 700ms 推到 600m 机位，
 * 到达后仍可自由旋转 / 缩放，距离夹在 300–1500m。
 */
export const LANDMARK_FOCUS = {
  /** 聚焦机位到地标的距离，米 */
  distanceMeters: 600,
  /** 聚焦后的近景缩放下限，米 */
  minDistanceMeters: 300,
  /** 聚焦后的缩放上限，米 */
  maxDistanceMeters: 1500,
  /** 推近 / 退回动画时长，毫秒 */
  durationMs: 700,
} as const;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 相机 + 目标的完整机位采样（聚焦动画的插值单位） */
export interface PoseSample {
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

export interface DisplayPoseInput {
  /** 画幅比例 width / height */
  aspect: number;
  /** 沙盘外沿半宽（含圆角外扩），米 */
  halfExtent: number;
  /** 沙盘顶面最高点，米 */
  topY: number;
  /** 板底高程，米 */
  bottomY: number;
  fovDeg?: number;
  azimuthDeg?: number;
  depressionDeg?: number;
  ndcMargin?: number;
  /** 视线目标高度，缺省取板顶 / 板底的中点 */
  targetY?: number;
}

export interface DisplayPose {
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
  fovDeg: number;
}

const DEG = Math.PI / 180;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1);
}

/** 与 GLSL smoothstep 一致：value ≤ edge0 → 0，≥ edge1 → 1 */
export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge1 <= edge0) return value >= edge1 ? 1 : 0;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** 展示模式缩放夹紧区间：近景 500m，远景保持默认机位 ×1.24 */
export function displayDistanceLimits(baseDistance: number): { min: number; max: number } {
  const safeBase =
    Number.isFinite(baseDistance) && baseDistance > 0 ? baseDistance : DISPLAY_VIEW.farPlane;
  const min = Math.min(DISPLAY_ZOOM.minDistanceMeters, safeBase);
  const max = Math.max(min, safeBase * DISPLAY_VIEW.maxDistanceFactor);
  return { min, max };
}

/**
 * 近景细节相位：全景 0 → 1000m 及以内 1。
 * 窗格、阴影、云 / 标签淡出都以它为唯一驱动，保证缩放过程连续。
 */
export function displayDetail(distance: number): number {
  if (!Number.isFinite(distance)) return 0;
  return 1 - smoothstep(DISPLAY_ZOOM.detailEndMeters, DISPLAY_ZOOM.detailStartMeters, distance);
}

/** 云朵不透明度系数：近景归零，避免挡在建筑前 */
export function displayCloudFade(detail: number): number {
  return 1 - smoothstep(DISPLAY_ZOOM.cloudFadeStart, DISPLAY_ZOOM.cloudFadeEnd, detail);
}

/** DOM 标签不透明度系数：近景归零，给建筑细节让位 */
export function displayLabelFade(detail: number): number {
  return 1 - smoothstep(DISPLAY_ZOOM.labelFadeStart, DISPLAY_ZOOM.labelFadeEnd, detail);
}

/**
 * 构图目标点抬升权重：全景时沿用 displayPose 的垂直居中目标（在板下），
 * 推近过程中把目标抬到地表，否则 500m 处相机会看向地下。
 */
export function displayTargetLift(baseDistance: number, distance: number): number {
  const span = Math.max(1e-6, baseDistance - DISPLAY_ZOOM.minDistanceMeters);
  const progress = clamp01((baseDistance - distance) / span);
  return smoothstep(0, DISPLAY_ZOOM.targetLiftEnd, progress);
}

/** 建筑 LOD 近档半径：近景放大到 1.5× 视距，保证画面内都是近档 */
export function displayBuildingNearRadius(distance: number): number {
  if (!Number.isFinite(distance)) return DISPLAY_ZOOM.buildingNearMinM;
  return clamp(
    distance * DISPLAY_ZOOM.buildingNearFactor,
    DISPLAY_ZOOM.buildingNearMinM,
    DISPLAY_ZOOM.buildingNearMaxM,
  );
}

/** 相机相对目标的单位偏移方向（y 向上，x 东，z 南） */
export function displayViewDirection(
  azimuthDeg: number = DISPLAY_VIEW.azimuthDeg,
  depressionDeg: number = DISPLAY_VIEW.depressionDeg,
): Vec3 {
  const azimuth = azimuthDeg * DEG;
  const depression = depressionDeg * DEG;
  const horizontal = Math.cos(depression);
  return {
    x: Math.sin(azimuth) * horizontal,
    y: Math.sin(depression),
    z: Math.cos(azimuth) * horizontal,
  };
}

/* ------------------------------------------------------------------ *
 * 地标聚焦：机位、缩放夹紧与 700ms 缓动（纯函数，可单测）
 * ------------------------------------------------------------------ */

/** 聚焦后的缩放区间：300–1500m */
export function landmarkFocusLimits(): { minDistance: number; maxDistance: number } {
  return {
    minDistance: LANDMARK_FOCUS.minDistanceMeters,
    maxDistance: LANDMARK_FOCUS.maxDistanceMeters,
  };
}

/**
 * 聚焦机位：保持当前视线方向，把相机放到目标点外 `distanceMeters` 处。
 * direction 为「相机 − 目标」方向（无需预先归一化），零向量时退回默认展示视线。
 */
export function landmarkFocusCamera(
  target: Vec3,
  direction: Vec3,
  distanceMeters: number = LANDMARK_FOCUS.distanceMeters,
): { camera: Vec3; distance: number } {
  const safeDistance =
    Number.isFinite(distanceMeters) && distanceMeters > 0
      ? distanceMeters
      : LANDMARK_FOCUS.distanceMeters;
  const length = Math.hypot(direction.x, direction.y, direction.z);
  const unit =
    length > 1e-6
      ? { x: direction.x / length, y: direction.y / length, z: direction.z / length }
      : displayViewDirection();
  return {
    camera: {
      x: target.x + unit.x * safeDistance,
      y: target.y + unit.y * safeDistance,
      z: target.z + unit.z * safeDistance,
    },
    distance: safeDistance,
  };
}

/** 动画进度 0–1（基于时间戳，与帧率无关） */
export function focusProgress(startedAt: number, now: number, durationMs: number): number {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return 0;
  const duration = Number.isFinite(durationMs) ? Math.max(1, durationMs) : LANDMARK_FOCUS.durationMs;
  return clamp01((now - startedAt) / duration);
}

/** 缓动曲线：smoothstep，两端速度为 0，起步 / 收尾都不突兀 */
export function focusEase(progress: number): number {
  return smoothstep(0, 1, clamp01(progress));
}

/** 机位线性插值（相机与目标同时插值，用于聚焦 / 返回动画） */
export function lerpPose(from: PoseSample, to: PoseSample, t: number): PoseSample {
  const k = clamp01(Number.isFinite(t) ? t : 0);
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k,
    z: from.z + (to.z - from.z) * k,
    targetX: from.targetX + (to.targetX - from.targetX) * k,
    targetY: from.targetY + (to.targetY - from.targetY) * k,
    targetZ: from.targetZ + (to.targetZ - from.targetZ) * k,
  };
}

/** 世界点 → 相机 NDC（x/y ∈ [-1,1]，depth 为相机前方距离） */
export function projectToNdc(
  point: Vec3,
  camera: Vec3,
  target: Vec3,
  fovDeg: number,
  aspect: number,
): { x: number; y: number; depth: number } {
  const forward = {
    x: target.x - camera.x,
    y: target.y - camera.y,
    z: target.z - camera.z,
  };
  const length = Math.hypot(forward.x, forward.y, forward.z) || 1;
  forward.x /= length;
  forward.y /= length;
  forward.z /= length;

  // right = normalize(cross(forward, up))
  let right = { x: -forward.z, y: 0, z: forward.x };
  const rightLength = Math.hypot(right.x, right.y, right.z) || 1;
  right = { x: right.x / rightLength, y: 0, z: right.z / rightLength };
  // up = cross(right, forward)
  const up = {
    x: right.y * forward.z - right.z * forward.y,
    y: right.z * forward.x - right.x * forward.z,
    z: right.x * forward.y - right.y * forward.x,
  };

  const dx = point.x - camera.x;
  const dy = point.y - camera.y;
  const dz = point.z - camera.z;
  const depth = dx * forward.x + dy * forward.y + dz * forward.z;
  const viewX = dx * right.x + dy * right.y + dz * right.z;
  const viewY = dx * up.x + dy * up.y + dz * up.z;

  const tanVertical = Math.tan((fovDeg * DEG) / 2);
  const tanHorizontal = tanVertical * Math.max(0.2, aspect);
  return {
    x: viewX / Math.max(1e-6, depth * tanHorizontal),
    y: viewY / Math.max(1e-6, depth * tanVertical),
    depth,
  };
}

/** 沙盘包围盒 8 个角点（圆角在盒内，方盒包围是保守估计） */
export function boardCorners(halfExtent: number, topY: number, bottomY: number): Vec3[] {
  const corners: Vec3[] = [];
  for (const x of [-halfExtent, halfExtent]) {
    for (const z of [-halfExtent, halfExtent]) {
      corners.push({ x, y: topY, z }, { x, y: bottomY, z });
    }
  }
  return corners;
}

/** 给定机位下，所有角点是否都在 ±margin 内 */
export function poseFitsBoard(
  input: DisplayPoseInput,
  distance: number,
  margin: number,
): boolean {
  const fovDeg = input.fovDeg ?? DISPLAY_VIEW.fovDeg;
  const targetY = input.targetY ?? (input.topY + input.bottomY) / 2;
  const target: Vec3 = { x: 0, y: targetY, z: 0 };
  const direction = displayViewDirection(
    input.azimuthDeg ?? DISPLAY_VIEW.azimuthDeg,
    input.depressionDeg ?? DISPLAY_VIEW.depressionDeg,
  );
  const camera: Vec3 = {
    x: direction.x * distance,
    y: targetY + direction.y * distance,
    z: direction.z * distance,
  };
  const corners = boardCorners(input.halfExtent, input.topY, input.bottomY);
  return corners.every((point) => {
    const ndc = projectToNdc(point, camera, target, fovDeg, input.aspect);
    return ndc.depth > 0 && Math.abs(ndc.x) <= margin && Math.abs(ndc.y) <= margin;
  });
}

/**
 * 让整块沙盘入画的最小距离：在 [1000, 30000] 上二分，
 * 找到恰好满足角点 NDC 边距的距离（对画幅比例敏感）。
 */
export function fitDisplayDistance(input: DisplayPoseInput): number {
  const margin = input.ndcMargin ?? DISPLAY_VIEW.ndcMargin;
  let low = 1000;
  let high = 30000;
  if (!poseFitsBoard(input, high, margin)) return high;
  for (let i = 0; i < 48; i += 1) {
    const mid = (low + high) / 2;
    if (poseFitsBoard(input, mid, margin)) high = mid;
    else low = mid;
  }
  return high;
}

/** 默认机位：返回相机位置、目标点与距离（并把沙盘在画面里垂直居中） */
export function displayPose(input: DisplayPoseInput): DisplayPose {
  const fovDeg = input.fovDeg ?? DISPLAY_VIEW.fovDeg;
  const depressionDeg = input.depressionDeg ?? DISPLAY_VIEW.depressionDeg;
  const azimuthDeg = input.azimuthDeg ?? DISPLAY_VIEW.azimuthDeg;
  const margin = input.ndcMargin ?? DISPLAY_VIEW.ndcMargin;
  const direction = displayViewDirection(azimuthDeg, depressionDeg);
  const corners = boardCorners(input.halfExtent, input.topY, input.bottomY);

  let targetY = input.targetY ?? (input.topY + input.bottomY) / 2;
  let distance = fitDisplayDistance({ ...input, fovDeg });

  const sample = (camY: number, aimY: number) => {
    const camera = { x: direction.x * distance, y: camY, z: direction.z * distance };
    const target = { x: 0, y: aimY, z: 0 };
    return corners.map((corner) => projectToNdc(corner, camera, target, fovDeg, input.aspect));
  };

  // 迭代：先把超出边距的纵向跨度按比例拉远，再按角点 NDC 中点做垂直平移。
  // 平移量用数值斜率（相机与目标同时上移 1m 的 NDC 变化）计算，避免解析近似误差。
  // 外层再按实际最大 NDC 兜底放大距离，保证居中后的角点仍在边距内。
  for (let pass = 0; pass < 3; pass += 1) {
    for (let iteration = 0; iteration < 6; iteration += 1) {
      const cameraY = targetY + direction.y * distance;
      const ndc = sample(cameraY, targetY);
      const minY = Math.min(...ndc.map((item) => item.y));
      const maxY = Math.max(...ndc.map((item) => item.y));
      const halfSpan = (maxY - minY) / 2;
      if (halfSpan > margin) {
        distance *= (halfSpan / margin) * 1.0005;
        continue;
      }
      const centerY = (minY + maxY) / 2;
      if (Math.abs(centerY) < 1e-4) break;

      const shifted = sample(cameraY + 1, targetY + 1);
      const slope =
        shifted.reduce((sum, item, index) => sum + (item.y - ndc[index].y), 0) / shifted.length;
      if (Math.abs(slope) < 1e-9) break;
      targetY -= centerY / slope;
    }

    const finalNdc = sample(targetY + direction.y * distance, targetY);
    const maxAbs = Math.max(...finalNdc.map((item) => Math.max(Math.abs(item.x), Math.abs(item.y))));
    if (maxAbs <= margin) break;
    distance *= (maxAbs / margin) * 1.001;
  }

  return {
    x: direction.x * distance,
    y: targetY + direction.y * distance,
    z: direction.z * distance,
    targetX: 0,
    targetY,
    targetZ: 0,
    distance,
    fovDeg,
  };
}

/**
 * 旋转 / 缩放夹紧：俯角限制在小幅范围，距离近景 500m / 远景默认机位 ×1.24，
 * 且相机始终高于板底净空。
 */
export function clampDisplayOrbit(
  distance: number,
  depressionDeg: number,
  baseDistance: number,
  targetY: number,
  bottomY = -200,
): { distance: number; depressionDeg: number; cameraAboveBottom: boolean } {
  const limits = displayDistanceLimits(baseDistance);
  const clampedDistance = clamp(
    Number.isFinite(distance) ? distance : baseDistance,
    limits.min,
    limits.max,
  );
  const clampedDepression = clamp(
    Number.isFinite(depressionDeg) ? depressionDeg : DISPLAY_VIEW.depressionDeg,
    DISPLAY_VIEW.minDepressionDeg,
    DISPLAY_VIEW.maxDepressionDeg,
  );
  const cameraY = targetY + Math.sin(clampedDepression * DEG) * clampedDistance;
  return {
    distance: clampedDistance,
    depressionDeg: clampedDepression,
    cameraAboveBottom: cameraY > bottomY + DISPLAY_VIEW.minCameraAboveBottomM,
  };
}
