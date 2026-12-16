import * as THREE from 'three';
import { FACADE, PALETTE } from './palette';

/**
 * 建筑立面程序化窗格材质。
 *
 * 做法：保留 MeshStandardMaterial 的光照 / 阴影，用 onBeforeCompile 在
 * `<color_fragment>` 之后注入窗格计算，因此不需要整面贴图，也没有额外 draw call。
 *
 * - v（楼层）来自世界高度 / 层高：同一栋楼上下层对齐，矮楼不会被压扁、高楼不会被拉伸；
 * - u（横向）来自世界坐标沿立面切向的投影 / 横向窗格周期；
 * - 立面朝向用世界坐标的屏幕导数叉积得到，不依赖实例矩阵里拆出来的旋转；
 * - 远景（距离）与摩尔纹（像素足迹）都用 smoothstep 淡出到纯色；
 * - low 档把 uWindowsEnabled 置 0，退化成「顶点色 + 每层一条暗窗带」，不重编译 shader。
 */

export interface FacadeMaterials {
  material: THREE.MeshStandardMaterial;
  uniforms: Record<string, THREE.IUniform>;
}

const VERTEX_DECL = /* glsl */ `
varying vec3 vFacadeWorld;
`;

const VERTEX_BODY = /* glsl */ `
  vec4 facadeWorld = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    facadeWorld = instanceMatrix * facadeWorld;
  #endif
  vFacadeWorld = ( modelMatrix * facadeWorld ).xyz;
`;

const FRAGMENT_DECL = /* glsl */ `
varying vec3 vFacadeWorld;
uniform float uFloorHeight;
uniform float uWindowWidth;
uniform float uPierWidth;
uniform float uWindowHeightRatio;
uniform float uWindowMargin;
uniform float uLitRatio;
uniform vec3 uGlassColor;
uniform vec3 uLitColor;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform float uFootprintStart;
uniform float uFootprintEnd;
uniform float uWindowsEnabled;
uniform float uLandmark;
`;

const FRAGMENT_BODY = /* glsl */ `
{
  // 立面朝向：世界坐标的屏幕导数叉积，屋顶面（|n.y| 接近 1）不画窗
  vec3 facadeN = normalize( cross( dFdx( vFacadeWorld ), dFdy( vFacadeWorld ) ) );
  float wallness = 1.0 - smoothstep( 0.35, 0.65, abs( facadeN.y ) );

  vec3 tangent = normalize( vec3( -facadeN.z, 0.0, facadeN.x ) + vec3( 1e-4, 0.0, 0.0 ) );
  float facadeU = dot( vFacadeWorld.xz, tangent.xz );

  float col = facadeU / ( uWindowWidth + uPierWidth );
  float row = vFacadeWorld.y / uFloorHeight;

  vec2 cell = vec2( floor( col ), floor( row ) );
  vec2 local = vec2( fract( col ), fract( row ) );

  // 像素在窗格坐标里的足迹：抗锯齿 + 摩尔纹淡出都用它
  float footprint = max( length( vec2( dFdx( col ), dFdy( row ) ) ), 1e-5 );
  float aa = clamp( footprint * 1.5, 0.002, 0.5 );

  float halfGapY = ( 1.0 - uWindowHeightRatio ) * 0.5;
  float maskX = smoothstep( uWindowMargin - aa, uWindowMargin + aa, local.x )
             * ( 1.0 - smoothstep( 1.0 - uWindowMargin - aa, 1.0 - uWindowMargin + aa, local.x ) );
  float maskY = smoothstep( halfGapY - aa, halfGapY + aa, local.y )
             * ( 1.0 - smoothstep( 1.0 - halfGapY - aa, 1.0 - halfGapY + aa, local.y ) );
  float mask = maskX * maskY * wallness;

  float distanceToCamera = length( cameraPosition - vFacadeWorld );
  float farFade = 1.0 - smoothstep( uFadeStart, uFadeEnd, distanceToCamera );
  float moireFade = 1.0 - smoothstep( uFootprintStart, uFootprintEnd, footprint );
  float fade = farFade * moireFade;

  float band = smoothstep( 0.22, 0.26, local.y ) * ( 1.0 - smoothstep( 0.58, 0.62, local.y ) ) * wallness;

  float rnd = fract( sin( dot( cell, vec2( 127.1, 311.7 ) ) + uLandmark * 3.7 ) * 43758.5453 );
  float lit = step( rnd, uLitRatio );
  vec3 glass = mix( uGlassColor, uLitColor, lit );

  float windows = mask * fade * uWindowsEnabled;
  float bands = band * fade * ( 1.0 - uWindowsEnabled );
  diffuseColor.rgb = mix( diffuseColor.rgb, glass, windows );
  diffuseColor.rgb = mix( diffuseColor.rgb, uGlassColor * 0.62, bands * 0.85 );
}
`;

export function createFacadeMaterials(options: {
  color: number;
  landmark?: boolean;
  floorHeight?: number;
  litRatio?: number;
}): FacadeMaterials {
  const uniforms: Record<string, THREE.IUniform> = {
    uFloorHeight: {
      value: options.floorHeight ?? (options.landmark ? FACADE.floorHeightLandmark : FACADE.floorHeight),
    },
    uWindowWidth: { value: FACADE.windowWidth },
    uPierWidth: { value: FACADE.pierWidth },
    uWindowHeightRatio: { value: FACADE.windowHeightRatio },
    uWindowMargin: { value: FACADE.windowMargin },
    uLitRatio: {
      value: options.litRatio ?? (options.landmark ? FACADE.litRatioLandmark : FACADE.litRatio),
    },
    uGlassColor: { value: new THREE.Color(PALETTE.glass) },
    uLitColor: { value: new THREE.Color(PALETTE.windowLit) },
    uFadeStart: { value: FACADE.fadeStartMeters },
    uFadeEnd: { value: FACADE.fadeEndMeters },
    uFootprintStart: { value: FACADE.footprintStart },
    uFootprintEnd: { value: FACADE.footprintEnd },
    uWindowsEnabled: { value: 1 },
    uLandmark: { value: options.landmark ? 1 : 0 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: options.color,
    roughness: 0.82,
    metalness: 0.04,
    vertexColors: true,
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
  material.customProgramCacheKey = () => 'facade-v1';

  return { material, uniforms };
}
