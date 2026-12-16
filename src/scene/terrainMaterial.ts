import * as THREE from 'three';
import type { TerrainField } from '../assets/terrain';
import { PALETTE, TERRAIN_SHADING } from './palette';

/**
 * 地形材质：按高程做三档低饱和绿 + 坡度明暗，同时保留 LOD 过渡用的逐顶点 alpha。
 * 颜色不是贴图，全部在 fragment 里按世界高度算，因此近/远两档网格颜色连续。
 */
export interface TerrainMaterial {
  material: THREE.MeshStandardMaterial;
  uniforms: Record<string, THREE.IUniform>;
}

const VERTEX_DECL = /* glsl */ `
varying vec3 vTerrainWorld;
varying float vTerrainUp;
`;

const VERTEX_BODY = /* glsl */ `
  vec4 terrainWorld = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    terrainWorld = instanceMatrix * terrainWorld;
  #endif
  vTerrainWorld = ( modelMatrix * terrainWorld ).xyz;
  vTerrainUp = normalize( normal ).y;
`;

const FRAGMENT_DECL = /* glsl */ `
varying vec3 vTerrainWorld;
varying float vTerrainUp;
uniform vec3 uTerrainLow;
uniform vec3 uTerrainMid;
uniform vec3 uTerrainHigh;
uniform float uBandLowY;
uniform float uBandMidY;
uniform float uBandHighY;
uniform float uSlopeFloor;
`;

const FRAGMENT_BODY = /* glsl */ `
{
  float h = vTerrainWorld.y;
  vec3 ramp = mix( uTerrainLow, uTerrainMid, smoothstep( uBandLowY, uBandMidY, h ) );
  ramp = mix( ramp, uTerrainHigh, smoothstep( uBandMidY, uBandHighY, h ) );
  float slopeShade = mix( uSlopeFloor, 1.0, clamp( vTerrainUp, 0.0, 1.0 ) );
  diffuseColor.rgb *= ramp * slopeShade;
}
`;

export function createTerrainMaterial(field: TerrainField): TerrainMaterial {
  const min = field.minHeight;
  const max = field.maxHeight;
  const span = Math.max(1, max - min);

  const uniforms: Record<string, THREE.IUniform> = {
    uTerrainLow: { value: new THREE.Color(PALETTE.terrainLow) },
    uTerrainMid: { value: new THREE.Color(PALETTE.terrainMid) },
    uTerrainHigh: { value: new THREE.Color(PALETTE.terrainHigh) },
    uBandLowY: { value: min + span * 0.16 },
    uBandMidY: { value: min + span * 0.52 },
    uBandHighY: { value: min + span * 0.84 },
    uSlopeFloor: { value: TERRAIN_SHADING.slopeFloor },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1,
    metalness: 0,
    vertexColors: true,
    transparent: true,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_DECL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_BODY}`);
  };
  material.customProgramCacheKey = () => 'terrain-ramp-v2';

  return { material, uniforms };
}
