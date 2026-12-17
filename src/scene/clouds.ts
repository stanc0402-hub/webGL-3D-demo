import * as THREE from 'three';
import { DISPLAY } from './palette';

/**
 * 展示模式的云：canvas 程序化生成柔软白色云朵贴图，10 组 billboard 绕板缘缓慢漂移，
 * 全部实例合并在 1 个 InstancedMesh 里（1 个 draw call），不依赖任何外部图片。
 */

export const CLOUD_FIELD = {
  /** 8–12 组，取 10 组 */
  count: 10,
  /** 离板中心的水平半径范围（米），板外沿半宽 2250 */
  minRadius: 2650,
  maxRadius: 3900,
  /** 云层高度范围（米，场景 y） */
  minY: 180,
  maxY: 720,
  /** 单朵云的宽度范围（米） */
  minScale: 520,
  maxScale: 1180,
  /** 漂移角速度（度/秒），绕板心缓慢转动 */
  minDriftDegPerSec: 0.25,
  maxDriftDegPerSec: 0.7,
  /** 上下浮动幅度（米） */
  bobMeters: 20,
} as const;

export interface CloudPlacement {
  /** 初始方位角（度） */
  angleDeg: number;
  radius: number;
  y: number;
  width: number;
  height: number;
  /** 漂移角速度（度/秒） */
  driftDegPerSec: number;
  /** 上下浮动相位 */
  bobPhase: number;
  /** 亮度微差 0..1，用于逐实例着色 */
  tint: number;
}

/** 确定性伪随机（mulberry32），保证每次布置一致、可单测 */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * t;
}

/** 绕板缘均匀分布云朵（带少量抖动），默认 10 组 */
export function cloudPlacements(count = CLOUD_FIELD.count): CloudPlacement[] {
  const safeCount = Math.max(1, Math.round(count));
  const random = seeded(0x5eed1234);
  const placements: CloudPlacement[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const baseAngle = (360 / safeCount) * i;
    const angleDeg = baseAngle + lerp(-9, 9, random());
    const radius = lerp(CLOUD_FIELD.minRadius, CLOUD_FIELD.maxRadius, random());
    const y = lerp(CLOUD_FIELD.minY, CLOUD_FIELD.maxY, random());
    const width = lerp(CLOUD_FIELD.minScale, CLOUD_FIELD.maxScale, random());
    const height = width * lerp(0.42, 0.58, random());
    const driftDegPerSec = lerp(
      CLOUD_FIELD.minDriftDegPerSec,
      CLOUD_FIELD.maxDriftDegPerSec,
      random(),
    );
    placements.push({
      angleDeg,
      radius,
      y,
      width,
      height,
      driftDegPerSec,
      bobPhase: random() * Math.PI * 2,
      tint: lerp(0.9, 1, random()),
    });
  }
  return placements;
}

/** 某时刻的云心坐标（x 东、z 南），纯函数便于单测漂移范围 */
export function cloudPositionAt(
  placement: CloudPlacement,
  timeSec: number,
): { x: number; y: number; z: number } {
  const angle = (placement.angleDeg + placement.driftDegPerSec * timeSec) * (Math.PI / 180);
  return {
    x: Math.cos(angle) * placement.radius,
    y: placement.y + Math.sin(placement.bobPhase + timeSec * 0.18) * CLOUD_FIELD.bobMeters,
    z: Math.sin(angle) * placement.radius,
  };
}

/** canvas 程序化云朵贴图：多个柔和径向渐变叠加成一团 */
export function createCloudTexture(size = 256): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    // 云团主体：左下到右上的几个大 blob，底部略压暗一点，避免纯白糊成一片
    const blobs: readonly [number, number, number, string][] = [
      [0.36, 0.58, 0.3, 'rgba(255,255,255,1)'],
      [0.54, 0.5, 0.34, 'rgba(255,255,255,1)'],
      [0.68, 0.58, 0.24, 'rgba(255,255,255,0.98)'],
      [0.25, 0.64, 0.2, 'rgba(255,255,255,0.94)'],
      [0.78, 0.66, 0.16, 'rgba(255,255,255,0.9)'],
      [0.47, 0.4, 0.22, 'rgba(255,255,255,0.96)'],
      [0.6, 0.7, 0.2, 'rgba(255,252,245,0.85)'],
      [0.4, 0.72, 0.18, 'rgba(255,250,240,0.8)'],
    ];
    for (const [cx, cy, radius, color] of blobs) {
      const gradient = ctx.createRadialGradient(
        cx * size,
        cy * size,
        size * radius * 0.12,
        cx * size,
        cy * size,
        size * radius,
      );
      gradient.addColorStop(0, color);
      gradient.addColorStop(0.54, color.replace(/[\d.]+\)$/, '0.72)'));
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(cx * size, cy * size, size * radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** 云层：1 个 InstancedMesh，逐帧更新 billboard 矩阵 */
export class CloudField {
  readonly mesh: THREE.InstancedMesh;
  readonly placements: readonly CloudPlacement[];
  private readonly dummy = new THREE.Object3D();
  private readonly tint = new THREE.Color();
  private readonly texture: THREE.CanvasTexture;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;

  constructor(count = CLOUD_FIELD.count) {
    this.placements = cloudPlacements(count);
    this.texture = createCloudTexture();
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      opacity: CLOUD_OPACITY,
      side: THREE.DoubleSide,
      toneMapped: false,
      color: 0xffffff,
    });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.placements.length);
    this.mesh.name = 'display-clouds';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.placements.forEach((placement, index) => {
      const value = placement.tint;
      this.mesh.setColorAt(
        index,
        this.tint.setRGB(value, value * 0.995, value * 0.975),
      );
    });
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  get count(): number {
    return this.placements.length;
  }

  /** 当前云层不透明度（0 = 已完全淡出，便于 HUD / 冒烟断言） */
  get opacity(): number {
    return this.material.opacity;
  }

  /**
   * 按展示缩放相位淡出：全景 1 → 近景 0。
   * 云层在板外缘 2.6–3.9km 处，推近后仍可能飘进画面，淡出后不再遮挡建筑。
   */
  setZoomFade(fade: number): void {
    const clamped = Number.isFinite(fade) ? Math.min(1, Math.max(0, fade)) : 0;
    this.material.opacity = CLOUD_OPACITY * clamped;
    this.mesh.visible = clamped > 0.01;
  }

  /** 每帧：位置漂移 + 朝向相机（billboard） */
  update(timeSec: number, camera: THREE.Camera): void {
    if (!this.mesh.visible) return;
    this.placements.forEach((placement, index) => {
      const position = cloudPositionAt(placement, timeSec);
      this.dummy.position.set(position.x, position.y, position.z);
      this.dummy.quaternion.copy(camera.quaternion);
      this.dummy.scale.set(placement.width, placement.height, 1);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(index, this.dummy.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.mesh.dispose();
  }
}

/** 展示模式云朵色（供材质 / 测试引用） */
export const CLOUD_COLOR = DISPLAY.cloud;

/** 全景时云层基础不透明度 */
export const CLOUD_OPACITY = 0.95;
