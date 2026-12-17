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

vec3 waveNormal( vec2 p, float t ) {
  // 第一层：宏观长波
  float a1 = sin( dot( p, vec2( 0.048, 0.032 ) ) + t * 0.9 );
  float a2 = sin( dot( p, vec2( -0.021, 0.061 ) ) * 1.3 - t * 0.7 );
  // 第二层：细节短波
  float a3 = sin( dot( p, vec2( 0.17, -0.13 ) ) * 2.1 + t * 1.6 );
  vec2 grad =
    vec2( 0.048, 0.032 ) * cos( dot( p, vec2( 0.048, 0.032 ) ) + t * 0.9 ) * 0.55 +
    vec2( -0.021, 0.061 ) * cos( dot( p, vec2( -0.021, 0.061 ) ) * 1.3 - t * 0.7 ) * 0.52 +
    vec2( 0.17, -0.13 ) * cos( dot( p, vec2( 0.17, -0.13 ) ) * 2.1 + t * 1.6 ) * 0.16;
  return normalize( vec3( -grad.x, 1.0, -grad.y ) );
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
  vec3 normal = waveNormal( vWaterWorld.xz, uTime );
  // uSimplify 是连续系数（全景 1 / 近景 0），避免缩放时水面高光突然跳变
  float simplify = clamp( uSimplify, 0.0, 1.0 );
  normal = normalize( mix( normal, vec3( 0.0, 1.0, 0.0 ), simplify ) );

  float fresnel = pow( 1.0 - max( dot( normal, viewDir ), 0.0 ), 3.0 );
  vec3 color = mix( uDeepColor, uShallowColor, clamp( fresnel * 0.8 + 0.12, 0.0, 1.0 ) );

  vec3 halfDir = normalize( uSunDir + viewDir );
  float specular = pow( max( dot( normal, halfDir ), 0.0 ), 96.0 );
  float specularStrength = mix( 0.85, 0.25, simplify );
  color += vec3( 1.0, 0.97, 0.9 ) * specular * specularStrength;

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
