import * as THREE from 'three';
import { FACADE_AO_GLSL } from './bakedAO';
import {
  FACADE,
  FACADE_EXTRAS,
  FACADE_TYPES,
  PALETTE,
  ROOF_TYPES,
  type BuildingStyle,
} from './palette';

/**
 * 建筑立面程序化材质（v3：三类立面材质 + 三类屋顶材质）。
 *
 * 做法与 v2 一致：保留 MeshStandardMaterial 的光照 / 阴影 / 烘焙 AO，
 * 用 onBeforeCompile 在 `<color_fragment>` 之后注入窗格与材质计算，
 * 因此没有贴图、没有反射探针、也不额外增加 draw call。
 *
 * - `aFacadeType`（0 玻璃 / 1 石材涂料 / 2 砖混）逐实例或逐顶点传入：
 *   玻璃用更密的竖梃、更高的窗洞、冷色玻璃和边缘菲涅尔；
 *   石材墙面暖而哑、窗洞规整；砖混小窗洞 + 砖红墙 + 横向砖缝。
 * - `aRoofType`（0 混凝土 / 1 屋面绿化 / 2 金属）只作用于屋顶面
 *   （由法线 y 分量判定的 wallness = 0），低层少量绿化。
 * - 粗糙度 / 金属度在 material 的 roughnessmap / metalnessmap 之后改写，
 *   不新建材质、不新增 draw call。
 * - 远景与摩尔纹仍用 smoothstep 淡出到纯色，LOD 逐顶点 aFade 与 AO 逻辑不变。
 */

export interface FacadeMaterials {
  material: THREE.MeshStandardMaterial;
  uniforms: Record<string, THREE.IUniform>;
}

const VERTEX_DECL = /* glsl */ `
attribute float aBaseY;
attribute float aFade;
attribute float aAO;
attribute float aFacadeType;
attribute float aRoofType;
varying vec3 vFacadeWorld;
varying vec3 vFacadeNormal;
varying float vFacadeBaseY;
varying float vFacadeFade;
varying float vAOAO;
varying float vFacadeType;
varying float vRoofType;
varying float vWallness;
`;

const VERTEX_BODY = /* glsl */ `
  vec4 facadeWorld = vec4( transformed, 1.0 );
  vec3 facadeNormal = normal;
  #ifdef USE_INSTANCING
    facadeWorld = instanceMatrix * facadeWorld;
    facadeNormal = mat3( instanceMatrix ) * facadeNormal;
  #endif
  vFacadeWorld = ( modelMatrix * facadeWorld ).xyz;
  vFacadeNormal = normalize( mat3( modelMatrix ) * facadeNormal );
  // 屋顶面（|n.y|≈1）不画窗、改用屋顶材质；墙面 wallness≈1
  vWallness = 1.0 - smoothstep( 0.35, 0.65, abs( vFacadeNormal.y ) );
  vFacadeBaseY = aBaseY;
  vFacadeFade = aFade;
  vAOAO = aAO;
  vFacadeType = aFacadeType;
  vRoofType = aRoofType;
`;

const FRAGMENT_DECL = /* glsl */ `
varying vec3 vFacadeWorld;
varying vec3 vFacadeNormal;
varying float vFacadeBaseY;
varying float vFacadeFade;
varying float vAOAO;
varying float vFacadeType;
varying float vRoofType;
varying float vWallness;
uniform float uFloorHeight;
uniform float uLitRatio;
uniform vec3 uGlassColor;
uniform vec3 uLitColor;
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
/** 逐类立面参数：x 窗宽 y 窗间墙 z 窗高比 w 窗洞左右内缩 */
uniform vec4 uTypeCell[3];
/** 逐类立面外观：x 菲涅尔 y 竖梃 z 横向缝强度 w 备用 */
uniform vec4 uTypeLook[3];
/** 逐类立面表面：x 粗糙度 y 金属度 */
uniform vec2 uTypeSurface[3];
/** 逐类玻璃色 / 墙面基色乘子 */
uniform vec3 uTypeGlass[3];
uniform vec3 uTypeTint[3];
/** 逐类横向缝间距（米） */
uniform float uCourseSpacing[3];
/** 逐类屋顶：颜色 + (x 粗糙度, y 色斑强度) */
uniform vec3 uRoofColors[3];
uniform vec2 uRoofParams[3];
`;

const FRAGMENT_BODY = /* glsl */ `
{
  // 建筑 LOD：近档瓦片在被远档完全覆盖后整片裁掉（逐顶点 / 逐实例 alpha）
  if ( vFacadeFade < 0.001 ) discard;

  float parapet = step( 2.5, vFacadeType );
  float wallness = vWallness * ( 1.0 - parapet );
  int ft = clamp( int( vFacadeType + 0.5 ), 0, 2 );
  int rft = clamp( int( vRoofType + 0.5 ), 0, 2 );

  vec4 cellP = uTypeCell[ft];
  vec4 lookP = uTypeLook[ft];
  float winW = cellP.x;
  float pierW = cellP.y;
  float winHeightRatio = cellP.z;
  float winMargin = cellP.w;

  // 立面朝向由顶点法线给出；屋顶（wallness≈0）不参与窗格
  vec3 facadeN = vFacadeNormal;
  vec3 tangent = normalize( vec3( -facadeN.z, 0.0, facadeN.x ) + vec3( 1e-4, 0.0, 0.0 ) );
  float facadeU = dot( vFacadeWorld.xz, tangent.xz );

  // 相对本栋基座的高度：首层贴地，楼层线不会被地形高差推歪
  float localH = max( vFacadeWorld.y - vFacadeBaseY, 0.0 );
  float col = facadeU / max( winW + pierW, 0.05 );
  float row = localH / uFloorHeight;

  vec2 cell = vec2( floor( col ), floor( row ) );
  vec2 local = vec2( fract( col ), fract( row ) );

  // 像素在窗格坐标里的足迹：抗锯齿 + 摩尔纹淡出都用它
  float footprint = max( length( vec2( dFdx( col ), dFdy( row ) ) ), 1e-5 );
  float aa = clamp( footprint * 1.5, 0.002, 0.5 );

  float halfGapY = ( 1.0 - winHeightRatio ) * 0.5;
  float maskX = smoothstep( winMargin - aa, winMargin + aa, local.x )
             * ( 1.0 - smoothstep( 1.0 - winMargin - aa, 1.0 - winMargin + aa, local.x ) );
  float maskY = smoothstep( halfGapY - aa, halfGapY + aa, local.y )
             * ( 1.0 - smoothstep( 1.0 - halfGapY - aa, 1.0 - halfGapY + aa, local.y ) );
  float mask = maskX * maskY * wallness;

  // 裙房：底层若干层用更宽更矮的店面玻璃，墙面压暗；砖混不做裙房
  float podiumAllowed = 1.0 - step( 1.5, vFacadeType );
  float podiumMask = ( 1.0 - smoothstep( uPodiumHeight - 0.35, uPodiumHeight, localH ) )
                   * step( 0.001, uPodiumHeight ) * podiumAllowed;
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
  vec3 glassTint = uTypeGlass[ft] * ( 0.88 + 0.24 * rndCell );
  float shade = mix( 1.0, mix( uWindowDarkest, uWindowBrightest, rndCell ), uWindowVariation );
  vec3 glass = mix( glassTint, uLitColor, lit ) * shade;
  // 玻璃朝上反射天空：窗格内上亮下暗，幕墙更有体积感
  glass *= mix( 0.94, 0.9 + 0.22 * local.y, lookP.x );

  // 楼层线：每层一条细线；裙房顶再加一道稍重的檐口线
  float floorEdge = min( local.y, 1.0 - local.y );
  float lineMask = 1.0 - smoothstep( 0.0, uFloorLineWidth, floorEdge );
  float cornice = ( 1.0 - smoothstep( 0.0, uPodiumLineWidth, abs( localH - uPodiumHeight ) / max( uFloorHeight, 0.001 ) ) )
                * step( 0.001, uPodiumHeight ) * podiumAllowed;

  float band = smoothstep( 0.22, 0.26, local.y ) * ( 1.0 - smoothstep( 0.58, 0.62, local.y ) ) * wallness;

  // 墙面基色：按立面材质类型乘上冷暖 / 明度偏移（屋顶随后被屋顶色替换）
  diffuseColor.rgb *= mix( vec3( 1.0 ), uTypeTint[ft], wallness );

  // 屋顶材质：三类颜色 + 低频色斑（绿化最明显）
  float roofPatch = fract( sin( dot( floor( vFacadeWorld.xz * 0.45 ), vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
  float roofPatchWide = fract( sin( dot( floor( vFacadeWorld.xz * 0.11 ), vec2( 269.5, 183.3 ) ) ) * 43758.5453 );
  float roofVar = ( roofPatch - 0.5 ) * 0.6 + ( roofPatchWide - 0.5 ) * 0.4;
  vec3 roofColor = uRoofColors[rft] * ( 1.0 + uRoofParams[rft].y * roofVar );
  diffuseColor.rgb = mix( diffuseColor.rgb, roofColor, ( 1.0 - wallness ) * ( 1.0 - parapet ) );

  // 裙房基座压暗
  diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * uPodiumDarken, podiumMask * wallness * 0.9 );
  // 楼层线 / 檐口线压暗（远景淡出时一起消失，避免远处出现条纹）
  diffuseColor.rgb *= 1.0 - uFloorLine * lineMask * wallness * fade * 0.6;
  diffuseColor.rgb *= 1.0 - 0.4 * cornice * wallness * fade;

  // 竖梃：格内左右边缘一道暗线；玻璃最明显，石材几乎不可见
  float mullionLine = 1.0 - smoothstep( 0.0, 0.045, min( local.x, 1.0 - local.x ) );
  diffuseColor.rgb *= 1.0 - lookP.y * mullionLine * wallness * fade;

  // 横向砖缝 / 石材分缝：按像素在缝间距里的尺寸淡出，远处不产生摩尔纹
  float spacing = max( uCourseSpacing[ft], 0.05 );
  float coursePx = max( abs( dFdx( vFacadeWorld.y ) ), abs( dFdy( vFacadeWorld.y ) ) ) / spacing;
  float courseFade = 1.0 - smoothstep( 0.4, 0.9, coursePx );
  float courseCoord = fract( vFacadeWorld.y / spacing );
  float courseLine = 1.0 - smoothstep( 0.0, 0.16, min( courseCoord, 1.0 - courseCoord ) );
  diffuseColor.rgb *= 1.0 - lookP.z * courseLine * wallness * fade * courseFade;

  float windows = max( mask * ( 1.0 - podiumMask ), shop ) * fade * uWindowsEnabled;
  float bands = band * fade * ( 1.0 - uWindowsEnabled );
  diffuseColor.rgb = mix( diffuseColor.rgb, glass, windows );
  // low 档：不做逐窗，只用一条柔和的暗窗带保留楼层节奏（别压成黑白条纹）
  diffuseColor.rgb = mix( diffuseColor.rgb, uGlassColor * 0.9, bands * 0.5 );

  // 边缘菲涅尔：玻璃幕墙掠射角更亮更冷（无反射探针的近似）
  vec3 viewDir = normalize( cameraPosition - vFacadeWorld );
  float fresnel = pow( 1.0 - clamp( abs( dot( viewDir, facadeN ) ), 0.0, 1.0 ), 3.0 );
  diffuseColor.rgb += uTypeGlass[ft] * fresnel * lookP.x * wallness * fade * 0.35;

  // 烘焙 AO：逐栋立面系数 + 近地面渐变，屋顶（wallness≈0）不受影响
  diffuseColor.rgb *= bakedFacadeAO( localH, wallness );
}
`;

/** 把逐类材质参数摊平成 three.js 的 uniform 数组（vec4/vec2/vec3 都是扁平数） */
function facadeTypeUniforms(): {
  uTypeCell: THREE.IUniform<number[]>;
  uTypeLook: THREE.IUniform<number[]>;
  uTypeSurface: THREE.IUniform<number[]>;
  uTypeGlass: THREE.IUniform<number[]>;
  uTypeTint: THREE.IUniform<number[]>;
  uCourseSpacing: THREE.IUniform<number[]>;
  uRoofColors: THREE.IUniform<number[]>;
  uRoofParams: THREE.IUniform<number[]>;
} {
  const cell: number[] = [];
  const look: number[] = [];
  const surface: number[] = [];
  const glass: number[] = [];
  const tint: number[] = [];
  const spacing: number[] = [];
  for (const type of FACADE_TYPES) {
    cell.push(type.windowWidth, type.pierWidth, type.windowHeightRatio, type.windowMargin);
    look.push(type.fresnel, type.mullion, type.course, 0);
    surface.push(type.roughness, type.metalness);
    glass.push(...new THREE.Color(type.glass).toArray());
    tint.push(...type.wallTint);
    spacing.push(type.courseSpacing);
  }
  const roofColors: number[] = [];
  const roofParams: number[] = [];
  for (const roof of ROOF_TYPES) {
    roofColors.push(...new THREE.Color(roof.color).toArray());
    roofParams.push(roof.roughness, roof.patch);
  }
  return {
    uTypeCell: { value: cell },
    uTypeLook: { value: look },
    uTypeSurface: { value: surface },
    uTypeGlass: { value: glass },
    uTypeTint: { value: tint },
    uCourseSpacing: { value: spacing },
    uRoofColors: { value: roofColors },
    uRoofParams: { value: roofParams },
  };
}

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
    uLitRatio: { value: options.landmark ? FACADE.litRatioLandmark : style.litRatio },
    uGlassColor: { value: new THREE.Color(style.glass) },
    uLitColor: { value: new THREE.Color(PALETTE.windowLit) },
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
    ...facadeTypeUniforms(),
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
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_BODY}`)
      // 粗糙度 / 金属度按立面 / 屋顶材质改写（屋顶最哑，玻璃更光滑）
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
  int ftRough = clamp( int( vFacadeType + 0.5 ), 0, 2 );
  int rtRough = clamp( int( vRoofType + 0.5 ), 0, 2 );
  roughnessFactor = mix( uRoofParams[rtRough].x, uTypeSurface[ftRough].x, vWallness );`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
  int ftMetal = clamp( int( vFacadeType + 0.5 ), 0, 2 );
  metalnessFactor = mix( 0.02, uTypeSurface[ftMetal].y, vWallness );`,
      );
  };
  material.customProgramCacheKey = () => 'facade-v5';

  return { material, uniforms };
}
