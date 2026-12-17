import * as THREE from 'three';
import type { BakedAO } from '../assets/ao';
import { DISPLAY } from './palette';

/**
 * 烘焙 AO 的 GPU 侧封装。
 *
 * AO 只从仓库已有资产（建筑 / DEM / 公园）离线烘焙到 `ao.bin`，运行时只做纹理与
 * 顶点属性采样：不增加 draw call、不做后处理、不改变几何。标准模式把
 * `uAOStrength` 置 0，乘 1 即完全保持原观感。
 */

/** 地面 AO 采样：世界 xz → 4km 方框 UV；边缘淡出避免板沿出现硬边 */
export const GROUND_AO_GLSL = /* glsl */ `
uniform sampler2D uAOTexture;
uniform float uAOStrength;
uniform vec2 uAOMin;
uniform vec2 uAOScale;

float bakedGroundAO( vec2 worldXZ ) {
  vec2 uv = ( worldXZ - uAOMin ) * uAOScale;
  float edge = smoothstep( 0.0, 0.012, min( min( uv.x, 1.0 - uv.x ), min( uv.y, 1.0 - uv.y ) ) );
  float ao = texture2D( uAOTexture, clamp( uv, vec2( 0.0 ), vec2( 1.0 ) ) ).r;
  return mix( 1.0, ao, uAOStrength * edge );
}
`;

/** 建筑立面 AO：逐栋遮蔽系数 + 从地面向上的柔和渐变，屋顶不受影响 */
export const FACADE_AO_GLSL = /* glsl */ `
uniform float uAOStrength;

float bakedFacadeAO( float localHeight, float wallness ) {
  float vertical = mix( 0.62, 1.0, smoothstep( 0.0, 16.0, localHeight ) );
  return mix( 1.0, mix( 1.0, vAOAO, wallness ) * vertical, uAOStrength * wallness );
}
`;

export interface AOUniforms {
  uAOTexture: THREE.IUniform<THREE.Texture>;
  uAOStrength: THREE.IUniform<number>;
  uAOMin: THREE.IUniform<THREE.Vector2>;
  uAOScale: THREE.IUniform<THREE.Vector2>;
}

/** 1×1 白色兜底纹理：没有 ao.bin 时强度为 0，乘 1 不影响既有观感 */
export function createWhiteAOTexture(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** ao.bin 的 u8 地面可见度 → 单通道浮点纹理（线性过滤，双线性插值免费获得柔和过渡） */
export function createAOTexture(ao: BakedAO): THREE.DataTexture {
  const data = new Uint8Array(ao.gridSize * ao.gridSize);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.round(Math.min(1, Math.max(0, ao.ground[i])) * 255);
  }
  const texture = new THREE.DataTexture(data, ao.gridSize, ao.gridSize, THREE.RedFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** AO 纹理 / 强度 uniform 的统一写入 */
export function createAOUniforms(ao: BakedAO | null): AOUniforms {
  return {
    uAOTexture: { value: ao ? createAOTexture(ao) : createWhiteAOTexture() },
    uAOStrength: { value: 0 },
    uAOMin: {
      value: new THREE.Vector2(ao ? ao.minX : -2000, ao ? ao.minZ : -2000),
    },
    uAOScale: {
      value: new THREE.Vector2(
        ao ? 1 / (ao.gridSize * ao.cellSize) : 1 / 4000,
        ao ? 1 / (ao.gridSize * ao.cellSize) : 1 / 4000,
      ),
    },
  };
}

/** 展示模式 / 标准模式的 AO 强度：标准模式恒为 0，保证既有观感不变 */
export function aoStrengthFor(displayActive: boolean, ao: BakedAO | null, enabled: boolean): number {
  if (!displayActive || !ao || !enabled) return 0;
  return DISPLAY.aoStrength;
}

/**
 * 切换数据集 / 关闭 AO 时重写 uniform：纹理与包围盒一起替换，旧纹理立即释放。
 * 所有引用同一组 IUniform 的材质（地形 / 公园 / 道具道路）会自动同步。
 */
export function applyAOToUniforms(uniforms: AOUniforms, ao: BakedAO | null): void {
  const previous = uniforms.uAOTexture.value;
  uniforms.uAOTexture.value = ao ? createAOTexture(ao) : createWhiteAOTexture();
  previous.dispose();
  uniforms.uAOMin.value.set(ao ? ao.minX : -2000, ao ? ao.minZ : -2000);
  const scale = ao ? 1 / (ao.gridSize * ao.cellSize) : 1 / 4000;
  uniforms.uAOScale.value.set(scale, scale);
}
