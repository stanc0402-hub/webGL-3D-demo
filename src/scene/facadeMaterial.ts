import * as THREE from 'three';
import { FACADE_AO_GLSL } from './bakedAO';
import { FACADE, FACADE_EXTRAS, PALETTE, type BuildingStyle } from './palette';

/**
 * 建筑立面程序化窗格材质（v2：原型差异 + 裙房 + 楼层线 + 逐窗明暗）。
 *
 * 做法：保留 MeshStandardMaterial 的光照 / 阴影，用 onBeforeCompile 在
 * `<color_fragment>` 之后注入窗格计算，因此不需要整面贴图，也没有额外 draw call。
 *
 * - v（楼层）用「(世界高度 - 楼体基座高度) / 层高」：同一栋楼上下层对齐、首层落在地面，
 *   矮楼不会被压扁、高楼不会被拉伸；基座高度由实例属性 aBaseY 逐栋传入；
 * - u（横向）来自世界坐标沿立面切向的投影 / 横向窗格周期；
 * - 立面朝向用世界坐标的屏幕导数叉积得到，不依赖实例矩阵里拆出来的旋转；
 * - 裙房（底层 1–3 层）改用更宽更矮的店面玻璃，并把墙面压暗；
 * - 每层一条细楼层线、每窗一个明暗微差，让近景不是同一套贴图放大；
 * - 远景（距离）与摩尔纹（像素足迹）都用 smoothstep 淡出到纯色；
 * - low 档把 uWindowsEnabled 置 0，退化成「顶点色 + 每层一条暗窗带」，不重编译 shader。
 */

export interface FacadeMaterials {
  material: THREE.MeshStandardMaterial;
  uniforms: Record<string, THREE.IUniform>;
}

const VERTEX_DECL = /* glsl */ `
attribute float aBaseY;
attribute float aFade;
attribute float aAO;
varying vec3 vFacadeWorld;
varying float vFacadeBaseY;
varying float vFacadeFade;
varying float vAOAO;
`;

const VERTEX_BODY = /* glsl */ `
  vec4 facadeWorld = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    facadeWorld = instanceMatrix * facadeWorld;
  #endif
  vFacadeWorld = ( modelMatrix * facadeWorld ).xyz;
  vFacadeBaseY = aBaseY;
  vFacadeFade = aFade;
  vAOAO = aAO;
`;

const FRAGMENT_DECL = /* glsl */ `
varying vec3 vFacadeWorld;
varying float vFacadeBaseY;
varying float vFacadeFade;
varying float vAOAO;
uniform float uFloorHeight;
uniform float uWindowWidth;
uniform float uPierWidth;
uniform float uWindowHeightRatio;
uniform float uWindowMargin;
uniform float uLitRatio;
uniform vec3 uGlassColor;
uniform vec3 uGlassColor2;
uniform vec3 uLitColor;
uniform vec3 uRoofColor;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform float uFootprintStart;
uniform float uFootprintEnd;
uniform float uWindowsEnabled;
uniform float uLandmark;
uniform float uStyleSeed;
uniform float uPodiumHeight;
uniform float uPodiumMargin;
uniform float uPodiumHeightRatio;
uniform float uPodiumDarken;
uniform float uFloorLine;
uniform float uFloorLineWidth;
uniform float uPodiumLineWidth;
uniform float uWindowVariation;
uniform float uWindowDarkest;
uniform float uWindowBrightest;
`;

const FRAGMENT_BODY = /* glsl */ `
{
  // 建筑 LOD：近档瓦片在被远档完全覆盖后整片裁掉（逐顶点 / 逐实例 alpha）
  if ( vFacadeFade < 0.001 ) discard;
  // 立面朝向：世界坐标的屏幕导数叉积，屋顶面（|n.y| 接近 1）不画窗
  vec3 facadeN = normalize( cross( dFdx( vFacadeWorld ), dFdy( vFacadeWorld ) ) );
  float wallness = 1.0 - smoothstep( 0.35, 0.65, abs( facadeN.y ) );

  vec3 tangent = normalize( vec3( -facadeN.z, 0.0, facadeN.x ) + vec3( 1e-4, 0.0, 0.0 ) );
  float facadeU = dot( vFacadeWorld.xz, tangent.xz );

  // 相对本栋基座的高度：首层贴地，楼层线不会被地形高差推歪
  float localH = max( vFacadeWorld.y - vFacadeBaseY, 0.0 );
  float col = facadeU / ( uWindowWidth + uPierWidth );
  float row = localH / uFloorHeight;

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

  // 裙房：底层若干层用更宽更矮的店面玻璃，墙面压暗
  float podiumMask = ( 1.0 - smoothstep( uPodiumHeight - 0.35, uPodiumHeight, localH ) )
                   * step( 0.001, uPodiumHeight );
  float podiumHalf = ( 1.0 - uPodiumHeightRatio ) * 0.5;
  float shopX = smoothstep( uPodiumMargin - aa, uPodiumMargin + aa, local.x )
              * ( 1.0 - smoothstep( 1.0 - uPodiumMargin - aa, 1.0 - uPodiumMargin + aa, local.x ) );
  float shopY = smoothstep( podiumHalf - aa, podiumHalf + aa, local.y )
              * ( 1.0 - smoothstep( 1.0 - podiumHalf - aa, 1.0 - podiumHalf + aa, local.y ) );
  float shop = shopX * shopY * podiumMask * wallness;

  float distanceToCamera = length( cameraPosition - vFacadeWorld );
  float farFade = 1.0 - smoothstep( uFadeStart, uFadeEnd, distanceToCamera );
  float moireFade = 1.0 - smoothstep( uFootprintStart, uFootprintEnd, footprint );
  float fade = farFade * moireFade;

  // 逐窗明暗：同一批次里也有深浅差异（反光 / 室内 / 拉帘）
  float rndCell = fract( sin( dot( cell, vec2( 127.1, 311.7 ) ) + uStyleSeed ) * 43758.5453 );
  float rndLit = fract( sin( dot( cell + 11.0, vec2( 269.5, 183.3 ) ) + uStyleSeed * 1.7 ) * 43758.5453 );
  float lit = step( rndLit, uLitRatio );
  vec3 glassTint = mix( uGlassColor, uGlassColor2, rndCell );
  float shade = mix( 1.0, mix( uWindowDarkest, uWindowBrightest, rndCell ), uWindowVariation );
  vec3 glass = mix( glassTint, uLitColor, lit ) * shade;

  // 楼层线：每层一条细线；裙房顶再加一道稍重的檐口线
  float floorEdge = min( local.y, 1.0 - local.y );
  float lineMask = 1.0 - smoothstep( 0.0, uFloorLineWidth, floorEdge );
  float cornice = ( 1.0 - smoothstep( 0.0, uPodiumLineWidth, abs( localH - uPodiumHeight ) / max( uFloorHeight, 0.001 ) ) )
                * step( 0.001, uPodiumHeight );

  float band = smoothstep( 0.22, 0.26, local.y ) * ( 1.0 - smoothstep( 0.58, 0.62, local.y ) ) * wallness;

  // 屋顶：统一柔和灰米色，避免整栋同色
  diffuseColor.rgb = mix( diffuseColor.rgb, uRoofColor, 1.0 - wallness );
  // 裙房基座压暗
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * uPodiumDarken, podiumMask * wallness * 0.9 );
  // 楼层线 / 檐口线压暗（远景淡出时一起消失，避免远处出现条纹）
  diffuseColor.rgb *= 1.0 - uFloorLine * lineMask * wallness * fade * 0.6;
  diffuseColor.rgb *= 1.0 - 0.4 * cornice * wallness * fade;

  float windows = max( mask * ( 1.0 - podiumMask ), shop ) * fade * uWindowsEnabled;
  float bands = band * fade * ( 1.0 - uWindowsEnabled );
  diffuseColor.rgb = mix( diffuseColor.rgb, glass, windows );
  // low 档：不做逐窗，只用一条柔和的暗窗带保留楼层节奏（别压成黑白条纹）
  diffuseColor.rgb = mix( diffuseColor.rgb, uGlassColor * 0.9, bands * 0.5 );

  // 烘焙 AO：逐栋立面系数 + 近地面渐变，屋顶（wallness≈0）不受影响
  diffuseColor.rgb *= bakedFacadeAO( localH, wallness );
}
`;

export function createFacadeMaterials(options: {
  style: BuildingStyle;
  color?: number;
  landmark?: boolean;
}): FacadeMaterials {
  const { style } = options;
  const podiumHeight = style.podiumFloors * style.floorHeight;

  const uniforms: Record<string, THREE.IUniform> = {
    uFloorHeight: {
      value: options.landmark
        ? Math.max(style.floorHeight, FACADE.floorHeightLandmark)
        : style.floorHeight,
    },
    uWindowWidth: { value: style.windowWidth },
    uPierWidth: { value: style.pierWidth },
    uWindowHeightRatio: { value: style.windowHeightRatio },
    uWindowMargin: { value: style.windowMargin },
    uLitRatio: { value: options.landmark ? FACADE.litRatioLandmark : style.litRatio },
    uGlassColor: { value: new THREE.Color(style.glass) },
    uGlassColor2: { value: new THREE.Color(style.glass).offsetHSL(0.01, -0.02, 0.08) },
    uLitColor: { value: new THREE.Color(PALETTE.windowLit) },
    uRoofColor: { value: new THREE.Color(PALETTE.roof) },
    uFadeStart: { value: FACADE.fadeStartMeters },
    uFadeEnd: { value: FACADE.fadeEndMeters },
    uFootprintStart: { value: FACADE.footprintStart },
    uFootprintEnd: { value: FACADE.footprintEnd },
    uWindowsEnabled: { value: 1 },
    uLandmark: { value: options.landmark ? 1 : 0 },
    uStyleSeed: { value: options.landmark ? 4.2 : (style.id.length % 7) * 1.37 },
    uPodiumHeight: { value: podiumHeight },
    uPodiumMargin: { value: style.podiumMargin },
    uPodiumHeightRatio: { value: style.podiumHeightRatio },
    uPodiumDarken: { value: FACADE_EXTRAS.podiumDarken },
    uFloorLine: { value: style.floorLine },
    uFloorLineWidth: { value: FACADE_EXTRAS.floorLineWidth },
    uPodiumLineWidth: { value: FACADE_EXTRAS.podiumLineWidth },
    uWindowVariation: { value: style.windowVariation },
    uWindowDarkest: { value: FACADE_EXTRAS.windowDarkest },
    uWindowBrightest: { value: FACADE_EXTRAS.windowBrightest },
    // 烘焙 AO 强度：标准模式为 0，材质乘 1 保持原观感
    uAOStrength: { value: 0 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: options.color ?? style.color,
    roughness: 0.82,
    metalness: 0.04,
    // 顶点色负责「底暗顶亮」的体积感，实例色负责逐栋色调微差
    vertexColors: true,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_DECL}\n${FACADE_AO_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_BODY}`);
  };
  material.customProgramCacheKey = () => 'facade-v4';

  return { material, uniforms };
}
