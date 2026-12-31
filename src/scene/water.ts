import * as THREE from 'three';
import type { TerrainField } from '../assets/terrain';
import { PALETTE } from './palette';

/**
 * 水面材质：两层法线扰动（宏观波 + 细节波）、高光、菲涅尔染色、岸线泡沫。
 * 不做反射 / 折射：水面颜色全部由解析式得到，成本与三角形数无关。
 * 水位固定为 WATER_LEVEL_M，片元里用地形高度图裁剪（地形高于水位直接 discard），
 * 因此水面永远不会穿过地形。
 */

export interface HeightTexture {
  texture: THREE.DataTexture;
  min: number;
  max: number;
  originEast: number;
  originNorth: number;
  size: number;
}

/** 把 DEM 高程网格编码成 RGBA8 纹理（R 通道存归一化高度，线性过滤） */
export function createHeightTexture(field: TerrainField): HeightTexture {
  const nodes = field.nodesPerSide;
  const size = (nodes - 1) * field.spacing;
  const data = new Uint8Array(nodes * nodes * 4);
  const min = field.minHeight;
  const max = field.maxHeight;
  const span = Math.max(1e-3, max - min);

  for (let i = 0; i < nodes * nodes; i += 1) {
    const normalized = Math.round(((field.heights[i] - min) / span) * 255);
    const value = Math.max(0, Math.min(255, normalized));
    data[i * 4] = value;
    data[i * 4 + 1] = value;
    data[i * 4 + 2] = value;
    data[i * 4 + 3] = 255;
  }

  const texture = new THREE.DataTexture(data, nodes, nodes, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  return {
    texture,
    min,
    max,
    originEast: field.originEast,
    originNorth: field.originNorth,
    size,
  };
}

export interface WaterMaterial {
  material: THREE.ShaderMaterial;
  uniforms: Record<string, THREE.IUniform>;
}

/** 解码高度图采样值（与 shader 中一致） */
export function decodeHeight(encoded: number, min: number, max: number): number {
  return min + encoded * (max - min);
}

/** 水面到地形的高差（米），正值表示水在地形之上 */
export function waterDepth(terrainHeight: number, waterLevel: number): number {
  return waterLevel - terrainHeight;
}

/** 岸线泡沫强度：水深 0m 处为 1，超过 1.2m 完全消失 */
export function shoreFoamFactor(depth: number): number {
  return Math.max(0, Math.min(1, 1 - depth / 1.2));
}

/** 水面是否绘制：地形高于水位时裁掉，保证不穿模 */
export function isWaterVisible(depth: number): boolean {
  return depth > 0.02;
}

const VERTEX_SHADER = /* glsl */ `
varying vec3 vWaterWorld;
void main() {
  vec4 world = modelMatrix * vec4( position, 1.0 );
  vWaterWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uHeightMap;
uniform vec2 uMapOrigin;
uniform float uMapSize;
uniform float uHeightMin;
uniform float uHeightMax;
uniform float uWaterLevel;
uniform float uTime;
uniform float uSimplify;
uniform vec3 uSunDir;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uFoamColor;

varying vec3 vWaterWorld;

vec3 waveNormal( vec2 p, float t, float amplitude ) {
  // 三层：长涌浪（λ≈60m）/ 中波（λ≈18m）/ 细波纹（λ≈6m）。
  // 上一轮只有长波，近景是一条条几十米长的亮带；M10 加入更短的两层，
  // 水面读起来才是「轻微波纹」而不是斜条纹。
  vec2 k1 = vec2( 0.105, 0.072 );
  vec2 k2 = vec2( -0.23, 0.34 );
  vec2 k3 = vec2( 0.71, -0.55 );
  float p1 = dot( p, k1 ) + t * 0.8;
  float p2 = dot( p, k2 ) - t * 1.15;
  float p3 = dot( p, k3 ) + t * 1.9;
  vec2 grad = k1 * cos( p1 ) * 0.18 + k2 * cos( p2 ) * 0.2 + k3 * cos( p3 ) * 0.11;
  return normalize( vec3( -grad.x * amplitude, 1.0, -grad.y * amplitude ) );
}

void main() {
  // 地形高度图采样：v 坐标 = 北向 = -z
  vec2 uv = vec2(
    ( vWaterWorld.x - uMapOrigin.x ) / uMapSize,
    ( uMapOrigin.y + vWaterWorld.z ) / uMapSize
  );
  // 数据里的河湖多边形会超出 4km 方框（如湘江、咸嘉湖）：
  // 超出高度图范围直接裁掉，避免展示模式全览时水面悬空在沙盘外
  if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) discard;
  float encoded = texture2D( uHeightMap, uv ).r;
  float terrainHeight = uHeightMin + encoded * ( uHeightMax - uHeightMin );
  float depth = uWaterLevel - terrainHeight;

  // 地形高于水位：水面裁剪掉，绝不穿模
  if ( depth <= 0.02 ) discard;

  vec3 viewDir = normalize( cameraPosition - vWaterWorld );
  // uSimplify 是连续系数（全景 1 / 近景 0）：波纹只是变平，不归零，
  // 全景里保留 35% 的起伏，避免水面变成一面死平的镜子
  float simplify = clamp( uSimplify, 0.0, 1.0 );
  vec3 normal = waveNormal( vWaterWorld.xz, uTime, mix( 1.0, 0.35, simplify ) );
  normal = normalize( mix( normal, vec3( 0.0, 1.0, 0.0 ), simplify * 0.75 ) );

  // 颜色分层：近岸（<3.6m）浅、江心（>5m）深，与菲涅尔叠加
  float shallowBand = 1.0 - smoothstep( 0.3, 3.6, depth );
  vec3 depthColor = mix( uDeepColor, uShallowColor, shallowBand * 0.85 );
  vec3 shoreTint = mix( uShallowColor, uFoamColor, 0.26 );
  float fresnel = pow( 1.0 - max( dot( normal, viewDir ), 0.0 ), 3.0 );
  vec3 color = mix( depthColor, shoreTint, clamp( fresnel, 0.0, 1.0 ) * ( 0.3 + shallowBand * 0.45 ) );

  vec3 halfDir = normalize( uSunDir + viewDir );
  float specular = pow( max( dot( normal, halfDir ), 0.0 ), 96.0 );
  float specularStrength = mix( 0.42, 0.1, simplify );
  color += vec3( 1.0, 0.97, 0.9 ) * specular * specularStrength;

  // 细波纹的明暗呼吸：只在水面内部，近景可见，全景几乎看不见
  float sheen = sin( dot( vWaterWorld.xz, vec2( 0.62, 0.41 ) ) + uTime * 1.4 ) *
    sin( dot( vWaterWorld.xz, vec2( -0.37, 0.73 ) ) - uTime * 1.05 );
  color += vec3( 0.022 ) * sheen * ( 1.0 - simplify * 0.8 );

  float foam = ( 1.0 - smoothstep( 0.0, 1.2, depth ) ) * mix( 0.85, 0.45, simplify );
  color = mix( color, uFoamColor, foam );

  gl_FragColor = vec4( color, 1.0 );
  // ShaderMaterial 不走内置色彩空间 chunk，这里手动做线性 → sRGB
  gl_FragColor.rgb = pow( gl_FragColor.rgb, vec3( 1.0 / 2.2 ) );
}
`;

export function createWaterMaterial(
  height: HeightTexture,
  waterLevel: number,
  sunDirection: THREE.Vector3,
): WaterMaterial {
  const uniforms: Record<string, THREE.IUniform> = {
    uHeightMap: { value: height.texture },
    uMapOrigin: { value: new THREE.Vector2(height.originEast, height.originNorth) },
    uMapSize: { value: height.size },
    uHeightMin: { value: height.min },
    uHeightMax: { value: height.max },
    uWaterLevel: { value: waterLevel },
    uTime: { value: 0 },
    uSimplify: { value: 0 },
    uSunDir: { value: sunDirection.clone() },
    uDeepColor: { value: new THREE.Color(PALETTE.waterDeep) },
    uShallowColor: { value: new THREE.Color(PALETTE.water) },
    uFoamColor: { value: new THREE.Color(PALETTE.foam) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    side: THREE.DoubleSide,
  });

  return { material, uniforms };
}
